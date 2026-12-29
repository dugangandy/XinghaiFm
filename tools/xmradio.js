'use strict';
/* ── xmradio.js · 喜马拉雅补充台（云听没收录的地市台）───────────────────────
 *
 * 数据来源是 tools/build-xm-radio.js 产出的静态白名单（tools/data/xm-radio.json），
 * 不是运行时抓喜马拉雅目录：那套接口虽然不要登录，但属移动端私有接口、只靠
 * iPhone UA + Referer 当门槛，限流规则不明；目录一年也变不了几次，静态清单
 * 更稳、也便于人工复核（同名去重本来就有歧义，机器判不准）。
 *
 * 运行期只做两件事：
 *   1) byProvince(code, existing)：按省取补充台元数据，用同省云听台名做二次去重；
 *   2) station('xm:<id>')：向 live.ximalaya.com 取这一台的直播线路（带 5 分钟缓存）。
 *
 * 对外字段刻意与云听对齐（contentId/title/subtitle/image/playUrlLow…），
 * 这样 js/ytradio.js 的 normStation() 不用为补充台写第二套解析。
 */
const LIST = require('./data/xm-radio.json');

const LIVE = 'https://live.ximalaya.com/live-web/v1/radio';
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) ' +
  'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1';
const REFERER = 'https://m.ximalaya.com/radio/';
const PREFIX = 'xm:';
const TTL = 5 * 60 * 1000;        /* 线路地址不带时效参数，但仍定期重取，防止换流 */
const FAIL_TTL = 20 * 1000;       /* 失败短负缓存：避免连点/连切反复等满超时 */
const TIMEOUT = 8000;
const MAX_LIST = 400;

const byId = new Map();
const byProv = new Map();
(LIST || []).forEach(function (x) {
  if (!x || !x.id || !x.name) return;
  byId.set(String(x.id), x);
  const code = String(x.provinceCode || '');
  if (!code) return;                    /* 纯网络台（无省归属）不入表，也不会进任何省份页 */
  if (!byProv.has(code)) byProv.set(code, []);
  byProv.get(code).push(x);
});

/* 与插件 index.js 的 normName 一致：去台名后缀与标点，用于「同名以云听为准」 */
function norm(name) {
  let s = String(name == null ? '' : name);
  try { s = s.normalize('NFKC'); } catch (e) { /* 老引擎 */ }
  s = s.toLowerCase().replace(/(人民广播电台|广播电台|交通广播电台|电视台|广播|电台|频率|频道|之声)/g, '');
  return s.replace(/[\s\-—_·（）()【】\[\].,，。!！?？:：'"“”]/g, '');
}

function httpsUrl(u) {
  const s = String(u || '');
  return /^http:\/\//i.test(s) ? 'https://' + s.slice(7) : s;
}

/* 同源播放列表代理路径（serve.js / main.js 各实现一份）：
   喜马拉雅直播清单域只放行 Origin=https://www.ximalaya.com，浏览器里带别的 Origin 直连会 403；
   代理在服务端/主进程取清单（不带 Origin，200），分片本身在 CDN 且 ACAO:* 可直连。 */
function proxyPath(id, q) { return '/api/xm/playlist/' + id + '/' + q + '.m3u8'; }

/* 白名单条目 → 云听形状的电台对象（列表页只要元数据，不带直播 URL） */
function metaOf(x) {
  return {
    contentId: PREFIX + x.id,
    title: x.name,
    subtitle: '',
    image: x.cover || '',
    categoryName: x.category || ''
  };
}

/* 按省取补充台；existing 传同省已取到的云听列表，用于按台名二次去重
   （云听补齐了这个台之后，白名单不必重跑也不会重复出现） */
function byProvince(code, existing) {
  const list = byProv.get(String(code || '')) || [];
  if (!list.length) return [];
  const seen = new Set();
  (existing || []).forEach(function (it) {
    const n = norm(it && it.title);
    if (n && n.length >= 2) seen.add(n);
  });
  const out = [];
  for (let i = 0; i < list.length && out.length < MAX_LIST; i++) {
    const n = norm(list[i].name);
    if (n && n.length >= 2) {
      if (seen.has(n)) continue;
      seen.add(n);
    }
    out.push(metaOf(list[i]));
  }
  return out;
}

const cache = new Map();
const fail = new Map();
const inflight = new Map();

async function fetchLive(id) {
  const res = await fetch(LIVE + '?radioId=' + encodeURIComponent(id), {
    signal: AbortSignal.timeout(TIMEOUT),
    headers: { 'User-Agent': UA, Referer: REFERER, Accept: 'application/json' }
  });
  if (!res.ok) throw new Error('喜马拉雅 HTTP ' + res.status);
  const j = await res.json();
  if (!j || (typeof j.ret !== 'undefined' && Number(j.ret) !== 0) || !j.data) {
    throw new Error('喜马拉雅接口 ' + ((j && j.msg) || '返回异常'));
  }
  return j.data;
}

/* 单台取流：返回云听形状的完整电台对象（含 playUrlLow=64k / mp3PlayUrlLow=24k）。
   喜马拉雅只有 24k / 64k 两档；aac* 是裸 ADTS 分片的 HLS，hls.js 按 packed audio 解。 */
async function station(id) {
  const raw = String(id == null ? '' : id);
  const sid = raw.indexOf(PREFIX) === 0 ? raw.slice(PREFIX.length) : raw;
  if (!/^\d+$/.test(sid)) { const e = new Error('补充台 id 不合法'); e.status = 400; throw e; }
  const hit = cache.get(sid);
  if (hit && hit.t > Date.now()) return hit.v;
  const bad = fail.get(sid);
  if (bad && bad.t > Date.now()) { const e = new Error(bad.msg || '喜马拉雅接口暂不可用'); e.status = 502; throw e; }
  if (fail.has(sid)) fail.delete(sid);
  const pending = inflight.get(sid);
  if (pending) return pending;

  const p = fetchLive(sid).then(function (d) {
    inflight.delete(sid);
    const ent = byId.get(sid) || {};
    const pu = d.playUrl || {};
    const raw64 = httpsUrl(pu.aac64 || pu.ts64 || '');
    const raw24 = httpsUrl(pu.aac24 || pu.ts24 || '');
    const hi = raw64 || raw24;   /* 高品质主线优先 64k，没有就退 24k */
    const lo = raw24;
    if (!hi) { const e = new Error('该台暂无可用线路'); e.status = 502; throw e; }
    const v = {
      contentId: PREFIX + sid,
      title: String(d.name || ent.name || ''),
      subtitle: d.programName ? ('正在直播：' + d.programName) : '',
      image: httpsUrl(d.coverLarge || d.coverSmall || ent.cover || ''),
      /* 给浏览器的是同源代理地址（直连会被 403），安卓 ExoPlayer 由前端换成原始直链 */
      playUrlLow: proxyPath(sid, raw64 ? '64' : '24'),
      mp3PlayUrlLow: (lo && lo !== hi) ? proxyPath(sid, '24') : '',
      mp3PlayUrlHigh: '',
      playUrlMulti: '',
      /* 原始清单地址：代理取清单、安卓原生播放都用它（不下发给普通列表，仅单台详情返回） */
      _rawHigh: hi,
      _rawLow: lo || hi
    };
    cache.set(sid, { v: v, t: Date.now() + TTL });
    if (cache.size > 200) cache.delete(cache.keys().next().value);
    return v;
  }, function (e) {
    inflight.delete(sid);
    if (e && !e.status) e.status = 502;   /* 上游异常统一按 502 上报 */
    fail.set(sid, { t: Date.now() + FAIL_TTL, msg: (e && e.message) || '' });
    if (fail.size > 200) fail.delete(fail.keys().next().value);
    throw e;
  });
  inflight.set(sid, p);
  return p;
}

/* 取某台某档（64/24）的原始清单地址，供同源代理 /api/xm/playlist 转发用。
   复用 station() 的 5 分钟缓存，不额外打喜马拉雅。 */
async function playlistUrl(id, q) {
  const raw = String(id == null ? '' : id);
  const sid = raw.indexOf(PREFIX) === 0 ? raw.slice(PREFIX.length) : raw;
  if (!/^\d+$/.test(sid)) { const e = new Error('补充台 id 不合法'); e.status = 400; throw e; }
  const v = await station(sid);
  return q === '24' ? (v._rawLow || v._rawHigh) : (v._rawHigh || v._rawLow);
}

module.exports = { byProvince: byProvince, station: station, playlistUrl: playlistUrl, norm: norm, PREFIX: PREFIX, LIST: LIST };
