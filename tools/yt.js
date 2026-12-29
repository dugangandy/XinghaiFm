'use strict';
/* ── yt.js · 云听 PC 门户微服务（ytmsout.radio.cn/web/*）访问层 ───────────────
 *
 * 供 serve.js（/api/yt/*）与 main.js（fm:yt IPC）共用的目录/节目单/回听数据源。
 * 接口为明文 JSON，但需要 timestamp + sign（MD5）。签名算法见云听
 * https://www.radio.cn/pc-portal/js/api.js（key 内嵌其中、公开），此处集中一处，
 * 云听更新 key 时只改这一个常量。
 *
 * 直播/回听流（ytlive / ytcast / ytrecordbroadcast CDN）带 Access-Control-Allow-Origin:*，
 * 前端可直接播（hls.js / <audio>），不必经本代理；本层只管带签名的元数据。
 */

const crypto = require('node:crypto');

const BASE = 'https://ytmsout.radio.cn';
/* 云听 H5/分享页线路接口：高品质主线路 playUrlHigh 只有这里返回（PC 列表接口没有） */
const H5_API = 'https://ytapi.radio.cn/ytsrv/srv/interactive/program/list';
/* 云听 api.js 内嵌的 sign key（公开可获取）。轮换时改这一处即可。 */
const SIGN_KEY = 'f0fc4c668392f9f9a447e48584c214ee';

/* 接口映射：name → 路径（全部 GET） */
const ENDPOINTS = {
  stations:   '/web/appBroadcast/list',       /* 电台列表：categoryId、provinceCode（空=中央/国家） */
  programs:   '/web/appProgram/listByDate',   /* 节目单+回听：broadcastId、date(yyyy-MM-dd) */
  provinces:  '/web/appProvince/list/all',
  categories: '/web/appCategory/list/all',
  listenback: '/web/appBroadcast/listenbackList',
};

function md5(s) { return crypto.createHash('md5').update(s, 'utf8').digest('hex').toUpperCase(); }

/* sign = MD5( 参数按 key 排序拼 a=b&c=d… + '&timestamp=' + ts + '&key=' + SIGN_KEY ).toUpperCase() */
function sign(params, ts) {
  let p = '';
  if (params && typeof params === 'object') {
    p = Object.keys(params).sort().map(function (k) { return k + '=' + params[k]; }).join('&');
  }
  return md5((params ? (p + '&') : '') + 'timestamp=' + ts + '&key=' + SIGN_KEY);
}

/* 内存缓存分两级：
   - 目录类（省份 / 分类）几乎不变，缓存久（1 小时），少打上游；
   - 电台列表 / 节目单 / 回听里带 playUrl 的 key 会轮换（实测 60~90 秒一轮），
     但实测旧 key 至少 20 分钟内仍能播，缓存 5 分钟是安全的折中：
     既保住「列表秒开」，又不至于让用户拿到一把快过期的钥匙。 */
const cache = new Map();
const TTL = 60 * 1000;
const TTL_CATALOG = 60 * 60 * 1000;
const TTL_LIST = 5 * 60 * 1000;
const TTL_BY_NAME = { provinces: TTL_CATALOG, categories: TTL_CATALOG };
/* stale-while-revalidate：缓存过期后一段时间内先返回旧值、后台静默刷新，避免首次请求卡在上游 */
const STALE_MIN = 5 * 60 * 1000;
function cacheGet(k) { const e = cache.get(k); if (e && e.t > Date.now()) return e.v; cache.delete(k); return undefined; }
/* 过期也能拿到（用于 SWR）：返回 { v, fresh } 或 null。
   allowStale=false 时过期即丢弃，带时效 key 的接口（节目单/回听/带 URL 的列表）不走 SWR。 */
function cachePeek(k, allowStale) {
  const e = cache.get(k);
  if (!e) return null;
  const now = Date.now();
  if (e.t > now) return { v: e.v, fresh: true };
  if (allowStale && e.staleT && e.staleT > now) return { v: e.v, fresh: false };
  cache.delete(k);
  return null;
}
function cacheSet(k, v, ttl) {
  const ms = ttl || TTL;
  const now = Date.now();
  cache.set(k, { v: v, t: now + ms, staleT: now + ms + Math.max(ms * 4, STALE_MIN) });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
}

/* ── 跨省聚合（热播榜 / 分类榜）：云听明文接口只能按省取列表，没有现成的跨省/榜单接口。
   这里把「热门(7)」「新闻(9)」「交通(15)」「音乐(5)」按省逐个取回、合并去重，结果缓存 1h。 */
const AGG_TTL = 60 * 60 * 1000;
const AGG_STALE = 24 * 60 * 60 * 1000;
const AGG_BATCH = 12;   /* 每批并发省份数：31 省从 6 批降到 3 批 */
const aggCache = new Map();
function aggPeek(k, allowStale) {
  const e = aggCache.get(k);
  if (!e) return null;
  const now = Date.now();
  if (e.t > now) return { v: e.v, fresh: true };
  if (allowStale && e.staleT && e.staleT > now) return { v: e.v, fresh: false };
  aggCache.delete(k);
  return null;
}
function aggSet(k, v) {
  const now = Date.now();
  aggCache.set(k, { v: v, t: now + AGG_TTL, staleT: now + AGG_TTL + AGG_STALE });
  if (aggCache.size > 50) aggCache.delete(aggCache.keys().next().value);
}

/* 纯函数：把多个省的电台数组合并，按 contentId 去重（先到先得，保留首个来源省），跳过无 id 的项 */
function mergeStations(lists) {
  const seen = new Set();
  const out = [];
  (lists || []).forEach(function (list) {
    (list || []).forEach(function (it) {
      if (!it) return;
      const id = (it.contentId == null) ? '' : String(it.contentId);
      if (!id || seen.has(id)) return;
      seen.add(id);
      out.push(it);
    });
  });
  return out;
}

const aggInflight = new Map();

/* 命中 1h 缓存直接返回；过期但在 stale 窗口内先返回旧榜、后台静默刷新；
   冷启动并发只跑一次聚合（in-flight 去重），避免同时打 31×N 次上游 */
function aggregateProvinces(categoryId, metaOnly) {
  const key = 'agg' + (metaOnly ? '|meta' : '') + '|' + categoryId;
  /* 只有 meta 榜走 SWR：非 meta 榜带时效直播 URL，过期必须同步重取 */
  const hit = aggPeek(key, metaOnly);
  if (hit && hit.fresh) return Promise.resolve(hit.v);
  if (hit) {
    if (!aggInflight.has(key)) refreshAggregate(key, categoryId, metaOnly, true, true).catch(function () {});
    return Promise.resolve(hit.v);
  }
  return refreshAggregate(key, categoryId, metaOnly, false, false);
}

function refreshAggregate(key, categoryId, metaOnly, force, keepOnPartial) {
  const pending = aggInflight.get(key);
  if (pending) return pending;
  const p = doAggregateProvinces(categoryId, metaOnly, force).then(function (res) {
    aggInflight.delete(key);
    const merged = res.merged;
    /* 一条都没取到（多为上游临时不可用）时不要缓存空结果，避免把空榜钉死 1h；
       已有旧榜时，只要有省份失败也不覆盖（残缺榜别把完整榜顶掉） */
    if (merged.length && !(keepOnPartial && res.failed > 0)) aggSet(key, merged);
    return merged;
  }, function (e) {
    aggInflight.delete(key);
    throw e;
  });
  aggInflight.set(key, p);
  return p;
}

async function doAggregateProvinces(categoryId, metaOnly, force) {
  const provs = await ytGet('provinces', { provinceCode: '' });
  const provList = (Array.isArray(provs) ? provs : []).filter(function (p) {
    if (!p) return false;
    const code = (p.provinceCode != null) ? p.provinceCode : p.code;
    return code != null && String(code) !== '' && String(code) !== '0';
  }).map(function (p) {
    return {
      code: String((p.provinceCode != null) ? p.provinceCode : p.code),
      name: String(p.provinceName || p.name || '')
    };
  });
  const lists = [];
  let failed = 0;
  /* 并发受限（每批 AGG_BATCH 省），失败省忽略、返回部分结果并记录失败数 */
  for (let i = 0; i < provList.length; i += AGG_BATCH) {
    const batch = provList.slice(i, i + AGG_BATCH);
    const res = await Promise.all(batch.map(function (p) {
      const sp = { categoryId: String(categoryId), provinceCode: p.code };
      if (metaOnly) sp._meta = '1';
      if (force) sp._fresh = '1';
      return ytGet('stations', sp).then(function (arr) {
        return (Array.isArray(arr) ? arr : []).map(function (s) {
          return Object.assign({}, s, { _provinceCode: p.code, _provinceName: p.name });
        });
      }, function () { failed++; return []; });
    }));
    res.forEach(function (r) { lists.push(r); });
  }
  return { merged: mergeStations(lists), failed: failed };
}

/* ── 单台线路缓存 ──
   列表页只要元数据，起播才要带 key 的直播 URL。
   拉整省列表时顺手把每台的线路按 contentId 存下来，
   起播时直接按 id 取 —— 不用为了一个台再拉一遍整省（实测 1.2s）。 */
const stationCache = new Map();
const STATION_TTL = 5 * 60 * 1000;

function stationUrlsOf(it) {
  const urls = [];
  [it.playUrlLow, it.mp3PlayUrlLow, it.mp3PlayUrlHigh].forEach(function (u) {
    if (u && urls.indexOf(u) < 0) urls.push(u);
  });
  const multi = Array.isArray(it.playUrlMulti)
    ? it.playUrlMulti.map(function (m) { return m && (m.url || m.playUrl); })
    : [it.playUrlMulti];
  multi.forEach(function (u) { if (u && urls.indexOf(u) < 0) urls.push(u); });
  return urls;
}

/* 把一份电台列表灌进单台缓存 */
function fillStationCache(list) {
  if (!Array.isArray(list)) return;
  const now = Date.now();
  list.forEach(function (it) {
    if (!it || it.contentId == null) return;
    stationCache.set(String(it.contentId), { v: it, t: now + STATION_TTL });
  });
  if (stationCache.size > 2000) {
    const keys = stationCache.keys();
    for (let i = 0; i < 500; i++) {
      const k = keys.next();
      if (k.done) break;
      stationCache.delete(k.value);
    }
  }
}

/* 取单台：缓存命中直接给；否则按省拉一次列表再挑出这一台 */
async function getStation(id, provinceCode) {
  const key = String(id || '');
  if (!key) { const e = new Error('缺少 id'); e.status = 400; throw e; }
  const hit = stationCache.get(key);
  if (hit && hit.t > Date.now()) return hit.v;
  const list = await ytGet('stations', {
    categoryId: '0',
    provinceCode: provinceCode || '',
    _fresh: '1'
  });
  fillStationCache(list);
  const found = stationCache.get(key);
  if (found) return found.v;
  const e = new Error('没找到这个电台'); e.status = 404; throw e;
}

/* ── 控制参数 ──
   这些只对本地缓存有意义，不能发给上游（上游会因未知参数验签失败）。
   _meta=1  ：只取电台元数据，不带直播 URL —— 列表页用，可以缓存很久；
   _fresh=1 ：强制绕过缓存重取上游（起播换线路时用）；
   _extra=1 ：在该省列表末尾追加「喜马拉雅补充台」（见 xmradio.js），只给省份页用，
              榜单聚合与「全部电台」都不带，避免污染热播榜和搜索。 */
const CTRL_PARAMS = { _meta: 1, _fresh: 1, _extra: 1 };

/* 拆出控制参数，剩下的才是真正发给上游的业务参数 */
function splitCtrl(params) {
  const out = {};
  const ctrl = {};
  const p = params || {};
  Object.keys(p).forEach(function (k) {
    if (CTRL_PARAMS[k]) ctrl[k] = p[k];
    else out[k] = p[k];
  });
  return { ctrl: ctrl, upstream: out };
}

/* 电台元数据（列表页要的那几项）：去掉 playUrl 系列 */
function stripUrls(it) {
  const out = {};
  Object.keys(it || {}).forEach(function (k) {
    if (/^(playUrl|mp3PlayUrl)/.test(k)) return;
    out[k] = it[k];
  });
  return out;
}

/* ── H5 线路（伪接口 lines）：只取四条直播线路，按 PC 字段名归一 ──
   PC 的 /web/appBroadcast/list 只返回 playUrlLow / mp3PlayUrlLow / mp3PlayUrlHigh / playUrlMulti，
   高品质主线 playUrlHigh（ytlive/131/2xxxx，.aac 132k）只在 H5 接口里；
   这里补上它，供前端把高品质主线路排到 PC 高品质备线之前。 */
const linesInflight = new Map();
/* H5 接口偶发「系统繁忙」/超时时记一笔短负缓存，避免每次起播都等满超时 */
const LINES_FAIL_TTL = 20 * 1000;
const linesFail = new Map();
function ymdLocal(d) {
  const x = d || new Date();
  return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
}
async function fetchLines(id) {
  const today = ymdLocal();
  const body = 'startdate=' + today + '&enddate=' + today + '&appKey=&broadCastId=' + encodeURIComponent(id) + '&userId=';
  const res = await fetch(H5_API, {
    method: 'POST',
    /* 线路只是增强项：PC 线路随时可兜底，超时压到 3 秒，避免 H5 挂起拖慢起播 */
    signal: AbortSignal.timeout(3000),
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Origin': 'https://ytweb.radio.cn',
      'Referer': 'https://ytweb.radio.cn/',
      'equipmentSource': 'WEB',
      'providerCode': '25010',
      'version': '4.0.0',
    },
    body: body,
  });
  const text = await res.text();
  let j = null;
  try { j = JSON.parse(text); } catch (e) {}
  if (!j || res.ok === false) {
    const e = new Error('云听线路响应异常 (HTTP ' + (res.status || '?') + ')');
    e.status = 502; throw e;
  }
  if (typeof j.code !== 'undefined' && Number(j.code) !== 0
      && !j.broadcastPlayUrl && !j.playUrlHigh) {
    const e = new Error(j.message || ('云听线路接口错误 code=' + j.code));
    e.status = 502; throw e;
  }
  const out = {
    playUrlLow: String(j.broadcastPlayUrl || ''),
    playUrlHigh: String(j.playUrlHigh || j.broadcastPlayUrlHigh || ''),
    mp3PlayUrlLow: String(j.broadcastPlayUrlMp3 || ''),
    mp3PlayUrlHigh: String(j.broadcastPlayUrlHighMp3 || ''),
  };
  if (!out.playUrlLow && !out.playUrlHigh && !out.mp3PlayUrlLow && !out.mp3PlayUrlHigh) {
    const e = new Error('云听线路接口未返回可用线路');
    e.status = 502; throw e;
  }
  return out;
}
function getLines(id, fresh) {
  const key = 'lines|' + ymdLocal() + '|' + id;
  if (!fresh) {
    const hit = cacheGet(key);
    if (hit !== undefined) return Promise.resolve(hit);
    const bad = linesFail.get(key);
    if (bad && bad.t > Date.now()) {
      const e = new Error(bad.msg || '云听线路接口暂不可用');
      e.status = 502;
      return Promise.reject(e);
    }
    if (bad) linesFail.delete(key);
  }
  const pending = linesInflight.get(key);
  if (pending) return pending;
  const p = fetchLines(id).then(function (v) {
    linesInflight.delete(key);
    linesFail.delete(key);
    cacheSet(key, v, TTL_LIST);
    return v;
  }, function (e) {
    linesInflight.delete(key);
    linesFail.set(key, { t: Date.now() + LINES_FAIL_TTL, msg: (e && e.message) || '' });
    if (linesFail.size > 100) linesFail.delete(linesFail.keys().next().value);
    throw e;
  });
  linesInflight.set(key, p);
  return p;
}

async function ytGet(name, params) {
  /* 伪接口：跨省聚合（详见上方 aggregateProvinces），不是云听真实路径 */
  if (name === 'radioHot') return aggregateProvinces('7', !!splitCtrl(params).ctrl._meta);
  if (name === 'radioCat') {
    const cid = (params && params.categoryId != null) ? String(params.categoryId) : '';
    if (!cid) { const e = new Error('缺少 categoryId'); e.status = 400; throw e; }
    return aggregateProvinces(cid, !!splitCtrl(params).ctrl._meta);
  }
  /* 单台：按 id 取带线路的完整数据（列表页只存元数据时，起播靠它拿 URL） */
  if (name === 'station') {
    const id = params && params.id != null ? String(params.id) : '';
    const pc = params && params.provinceCode ? String(params.provinceCode) : '';
    return await getStation(id, pc);
  }
  /* 高品质主线（H5 接口）：失败由前端兜底回退 PC 线路，不影响元数据 */
  if (name === 'lines') {
    const sp = splitCtrl(params || {});
    const id = (sp.upstream && sp.upstream.broadcastId != null) ? String(sp.upstream.broadcastId) : '';
    if (!id) { const e = new Error('缺少 broadcastId'); e.status = 400; throw e; }
    return await getLines(id, !!sp.ctrl._fresh);
  }
  /* 补充台（喜马拉雅，云听未收录的地市台）：白名单元数据 / 单台取流，详见 xmradio.js */
  if (name === 'xmExtra') {
    return require('./xmradio').byProvince((params && params.provinceCode) || '');
  }
  if (name === 'xmStation') {
    return await require('./xmradio').station((params && params.id) || '');
  }
  const path = ENDPOINTS[name];
  if (!path) { const e = new Error('未知云听接口: ' + name); e.status = 400; throw e; }
  const sp = splitCtrl(params);
  const up = sp.upstream;
  const metaOnly = !!sp.ctrl._meta && name === 'stations';
  const fresh = !!sp.ctrl._fresh;
  /* 元数据缓存单独一层：键里带 meta 标记，不会和带 URL 的列表互相污染 */
  const cacheKey = name + (metaOnly ? '|meta' : '') + '|' + JSON.stringify(up);
  if (!fresh) {
    /* 只有不带时效 key 的元数据/目录接口走 SWR；节目单/回听/带 URL 列表过期同步重取 */
    const allowStale = metaOnly || name === 'provinces' || name === 'categories';
    const peek = cachePeek(cacheKey, allowStale);
    if (peek) {
      /* 过期但还在 stale 窗口：先返回旧数据，后台静默刷新 */
      if (!peek.fresh) loadUpstream(name, up, metaOnly).catch(function () {});
      return withExtras(processUpstream(peek.v, metaOnly), name, sp.ctrl, up);
    }
  }
  const data = await loadUpstream(name, up, metaOnly);
  return withExtras(processUpstream(data, metaOnly), name, sp.ctrl, up);
}

/* 省份页专用的「末尾追加补充台」：只在 stations + _extra + 具体省码时生效。
   追加前用同省云听台名再过滤一次，云听以后补上这个台也不会出现重复；
   concat 产生新数组，不会改动缓存里的那份。 */
function withExtras(out, name, ctrl, up) {
  if (name !== 'stations' || !ctrl || !ctrl._extra) return out;
  if (!Array.isArray(out)) return out;
  const code = up && up.provinceCode != null ? String(up.provinceCode) : '';
  if (!code || code === '0') return out;
  try {
    return out.concat(require('./xmradio').byProvince(code, out));
  } catch (e) {
    /* 补充台是增强项：白名单缺失/损坏都不能影响云听列表 */
    return out;
  }
}

function processUpstream(data, metaOnly) {
  return (metaOnly && Array.isArray(data)) ? data.map(stripUrls) : data;
}

function storeUpstream(name, up, data, metaOnly) {
  const fullKey = name + '|' + JSON.stringify(up);
  if (metaOnly && Array.isArray(data)) {
    /* 顺手把带 URL 的那份也缓存上（键不同，互不污染）：
       用户点开某个台要起播时，正好命中这份缓存，不用再打一次上游。 */
    cacheSet(name + '|meta|' + JSON.stringify(up), data, TTL_CATALOG);
    cacheSet(fullKey, data, TTL_LIST);
    return;
  }
  cacheSet(name + (metaOnly ? '|meta' : '') + '|' + JSON.stringify(up), data,
    metaOnly ? TTL_LIST : (TTL_BY_NAME[name] || TTL_LIST));
}

/* 同一组上游参数并发只发一次（含后台刷新与前台请求共用）。
   加入的请求若带了 meta 需求，记进 entry，回包时两套缓存键一起写。 */
const regInflight = new Map();
function loadUpstream(name, up, metaOnly) {
  const key = name + '|' + JSON.stringify(up);
  const pending = regInflight.get(key);
  if (pending) {
    if (metaOnly) pending.metaOnly = true;
    return pending.promise;
  }
  const entry = { metaOnly: !!metaOnly, promise: null };
  entry.promise = fetchUpstream(name, up).then(function (data) {
    regInflight.delete(key);
    storeUpstream(name, up, data, entry.metaOnly);
    return data;
  }, function (e) {
    regInflight.delete(key);
    throw e;
  });
  regInflight.set(key, entry);
  return entry.promise;
}

async function fetchUpstream(name, up) {
  const path = ENDPOINTS[name];
  const ts = Date.now();
  const q = Object.keys(up).length
    ? Object.keys(up).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(up[k]); }).join('&')
    : '';
  const url = BASE + path + (q ? '?' + q : '');
  const res = await fetch(url, {
    /* 上游挂起时别让请求一直吊着（超时按 502 处理） */
    signal: AbortSignal.timeout(8000),
    headers: {
      'Content-Type': 'application/json',
      'equipmentId': '0000',
      'platformCode': 'WEB',
      'timestamp': String(ts),
      'sign': sign(up, ts),
    },
  });
  const text = await res.text();
  let j = null;
  try { j = JSON.parse(text); } catch (e) {}
  if (!j) { const e = new Error('云听响应解析失败 (HTTP ' + res.status + ')'); e.status = 502; throw e; }
  if (typeof j.code !== 'undefined' && Number(j.code) !== 0) {
    const e = new Error(j.message || ('云听接口错误 code=' + j.code));
    e.status = 502; throw e;
  }
  const data = (typeof j.data !== 'undefined') ? j.data : j;
  if (name === 'stations' && Array.isArray(data)) fillStationCache(data);
  return data;
}

/* 服务启动后后台预热：全国目录 + 热播榜 + 三个分类榜。
   顺序执行避免瞬间打爆上游；结果进缓存，首屏 / 首次切 tab 不用现算。 */
let warmed = false;
async function warmup() {
  if (warmed) return;
  warmed = true;
  let ok = 0;
  try { await ytGet('stations', { categoryId: '0', provinceCode: '', _meta: '1' }); ok++; } catch (e) {}
  try { await ytGet('radioHot', { _meta: '1' }); ok++; } catch (e) {}
  const cats = ['9', '15', '5'];
  for (let i = 0; i < cats.length; i++) {
    try { await ytGet('radioCat', { categoryId: cats[i], _meta: '1' }); ok++; } catch (e) {}
  }
  /* 全部失败（多为启动时网络瞬断）：允许下次调用重试 */
  if (!ok) warmed = false;
}

module.exports = {
  ytGet, sign, mergeStations, ENDPOINTS, BASE, SIGN_KEY,
  stripUrls, stationUrlsOf, fillStationCache, warmup
};
