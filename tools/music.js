'use strict';
/* ── music.js · GD音乐台（music-api.gdstudio.xyz）访问层 ────────────────────
 *
 * 供 serve.js（/api/music/*）与 main.js（fm:music IPC）共用。
 * 接口为明文 GET、无需签名：types=search / url / pic / lyric。
 * 音乐数据来自 GD音乐台 (music.gdstudio.xyz)，CC BY-NC 4.0（非商用、需注明出处）。
 *
 * 限流约 5 分钟 50~60 次请求：search / pic / lyric 做内存短缓存，url 不缓存（直链有时效）。
 */

const BASE = 'https://music-api.gdstudio.xyz/api.php';
const ATTRIBUTION = 'GD音乐台 (music.gdstudio.xyz)';
const ALLOWED = { search: 1, url: 1, pic: 1, lyric: 1 };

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

  let res;
  try {
    res = await fetch(BASE + '?' + q, {
      signal: AbortSignal.timeout(8000),
      headers: {
        'Accept': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        'Referer': 'https://music.gdstudio.xyz/'
      }
    });
  } catch (e) {
    const err = new Error('音乐接口请求超时或网络不可用');
    err.status = 502;
    throw err;
  }
  if (res.status === 429 || res.status === 403) {
    const e = new Error('音乐接口限流或受限，请稍后再试 (HTTP ' + res.status + ')');
    e.status = 429;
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

  if (cacheable) cacheSet(key, data, type === 'search' ? TTL_SEARCH : TTL_LONG);
  return data;
}

module.exports = { musicGet, BASE, ATTRIBUTION };
