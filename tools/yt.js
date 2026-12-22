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

/* 短 TTL 内存缓存：目录类数据基本不变，节目单/回听含时效 URL，短缓存即可 */
const cache = new Map();
const TTL = 60 * 1000;
function cacheGet(k) { const e = cache.get(k); if (e && e.t > Date.now()) return e.v; cache.delete(k); return undefined; }
function cacheSet(k, v) {
  cache.set(k, { v: v, t: Date.now() + TTL });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
}

async function ytGet(name, params) {
  const path = ENDPOINTS[name];
  if (!path) { const e = new Error('未知云听接口: ' + name); e.status = 400; throw e; }
  const cacheKey = name + '|' + JSON.stringify(params || {});
  const hit = cacheGet(cacheKey);
  if (hit !== undefined) return hit;
  const ts = Date.now();
  const q = params && Object.keys(params).length
    ? Object.keys(params).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]); }).join('&')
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
      'sign': sign(params, ts),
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
  cacheSet(cacheKey, data);
  return data;
}

module.exports = { ytGet, sign, ENDPOINTS, BASE, SIGN_KEY };
