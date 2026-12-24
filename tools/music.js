'use strict';
/* ── music.js · GD音乐台（music-api.gdstudio.xyz）访问层 ────────────────────
 *
 * 供 serve.js（/api/music/*）与 main.js（fm:music IPC）共用。
 * 接口为明文 GET、无需签名：types=search / url / pic / lyric。
 * 音乐数据来自 GD音乐台 (music.gdstudio.xyz)，CC BY-NC 4.0（非商用、需注明出处）。
 *
 * 限流约 5 分钟 50~60 次请求：search / pic / lyric 做内存短缓存，url 不缓存（直链有时效）。
 * 上游偶发维护/节点故障（如 Cloudflare 521）：默认节点失败时自动切备用节点（同 Solara 文档），
 * 失败节点冷却 30 秒内后置；可用环境变量 FM_MUSIC_API_BASE（逗号分隔）覆盖节点列表。
 */

const ATTRIBUTION = 'GD音乐台 (music.gdstudio.xyz)';
const ALLOWED = { search: 1, url: 1, pic: 1, lyric: 1 };
const DEFAULT_BASE = 'https://music-api.gdstudio.xyz/api.php';

const BASES = (function () {
  const env = String(process.env.FM_MUSIC_API_BASE || process.env.MUSIC_API_BASE || '').trim();
  const list = env.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  return list.length ? list : [
    DEFAULT_BASE,
    'https://music-api-cn.gdstudio.xyz/api.php',  /* 国内节点 */
    'https://music-api-hk.gdstudio.xyz/api.php'   /* 香港节点 */
  ];
})();
const HOST_COOLDOWN = 30 * 1000;
const deadUntil = new Map();

const cache = new Map();
const TTL_SEARCH = 2 * 60 * 1000;      /* 结果 2 分钟：防抖/反复搜索少打上游 */
const TTL_LONG = 24 * 60 * 60 * 1000;  /* 封面/歌词很久不变 */

function cacheGet(k) {
  const e = cache.get(k);
  if (e && e.t > Date.now()) return e.v;
  if (e) cache.delete(k);
  return undefined;
}
function cacheSet(k, v, ttl) {
  if (cache.size > 200) cache.delete(cache.keys().next().value);
  cache.set(k, { v: v, t: Date.now() + ttl });
}

/* 单节点请求：校验状态码、解析 JSON；可切换的错误带 retry=true */
async function fetchFrom(base, q, type) {
  let res;
  try {
    res = await fetch(base + '?' + q, {
      signal: AbortSignal.timeout(6000),
      headers: {
        'Accept': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        'Referer': 'https://music.gdstudio.xyz/'
      }
    });
  } catch (e) {
    const err = new Error('音乐接口请求超时或网络不可用');
    err.status = 502;
    err.retry = true;
    throw err;
  }
  if (res.status === 429 || res.status === 403) {
    const e = new Error('音乐接口限流或受限，请稍后再试 (HTTP ' + res.status + ')');
    e.status = 429;
    e.retry = true;
    throw e;
  }
  if (res.status >= 500) {
    /* Cloudflare 521/522/523 等：上游源站不可用，重试同一节点没意义，交给下一个节点 */
    const e = new Error('音乐服务暂时不可用（上游异常 HTTP ' + res.status + '）');
    e.status = 503;
    e.upstreamStatus = res.status;
    e.retry = true;
    throw e;
  }
  if (!res.ok) {
    const e = new Error('音乐接口响应异常 (HTTP ' + res.status + ')');
    e.status = 502;
    throw e;
  }
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch (e) {
    const err = new Error('音乐接口返回无法解析');
    err.status = 502;
    err.retry = true;
    throw err;
  }
  if (type === 'search') {
    if (data && !Array.isArray(data) && (data.error || data.msg || data.message)) {
      const e = new Error(String(data.error || data.msg || data.message));
      e.status = 502;
      throw e;
    }
    if (!Array.isArray(data)) data = [];
  }
  return data;
}

/* name: 'search' | 'url' | 'pic' | 'lyric'；params: 透传上游（source/name/pages/count/id/br/size...） */
async function musicGet(name, params) {
  const type = String(name || '');
  if (!ALLOWED[type]) {
    const e = new Error('未知音乐接口: ' + type);
    e.status = 400;
    throw e;
  }
  const p = params || {};
  const up = {};
  Object.keys(p).forEach(function (k) {
    if (k === 'types') return;
    if (p[k] == null || p[k] === '') return;
    up[k] = p[k];
  });
  if (type === 'search' && !up.name) {
    const e = new Error('缺少搜索关键词');
    e.status = 400;
    throw e;
  }
  if ((type === 'url' || type === 'pic' || type === 'lyric') && !up.id) {
    const e = new Error('缺少 id');
    e.status = 400;
    throw e;
  }

  const q = ['types=' + encodeURIComponent(type)]
    .concat(Object.keys(up).map(function (k) {
      return encodeURIComponent(k) + '=' + encodeURIComponent(up[k]);
    }))
    .join('&');
  const key = type + '|' + q;
  const cacheable = type !== 'url';
  if (cacheable) {
    const hit = cacheGet(key);
    if (hit !== undefined) return hit;
  }

  /* 未被冷却的节点优先，冷却中的排后面兜底（万一全部失败仍可再试一次） */
  const now = Date.now();
  const alive = [], cold = [];
  BASES.forEach(function (b) { ((deadUntil.get(b) || 0) > now ? cold : alive).push(b); });
  const order = alive.concat(cold);

  let lastErr = null;
  let upstreamStatus = 0;
  for (let i = 0; i < order.length; i++) {
    const base = order[i];
    try {
      const data = await fetchFrom(base, q, type);
      deadUntil.delete(base);
      if (cacheable) cacheSet(key, data, type === 'search' ? TTL_SEARCH : TTL_LONG);
      return data;
    } catch (e) {
      lastErr = e;
      if (e && e.upstreamStatus) upstreamStatus = e.upstreamStatus;
      if (e && e.retry) {
        deadUntil.set(base, Date.now() + HOST_COOLDOWN);
        continue;
      }
      throw e;
    }
  }
  if (lastErr && lastErr.status === 429) throw lastErr;
  const e = new Error('音乐服务暂时不可用，请稍后再试' +
    (upstreamStatus ? '（GD音乐台上游异常 HTTP ' + upstreamStatus + '）' : ''));
  e.status = 503;
  e.retry = true;
  throw e;
}

module.exports = { musicGet, BASE: BASES[0], ATTRIBUTION };
