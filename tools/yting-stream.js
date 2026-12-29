/* 云听点播音频反代（/api/yting/stream）：把 CDN 直链转成同源 HTTP 流，供网页 <audio> / 安卓壳使用。
   - 校验 trackId 为数字；解析出的直链必须落在 *.radio.cn 白名单内
   - 透传 Range，上游返回 206 时透传 Content-Range/Content-Length
   - 上游 403/404/410（签名过期）时重新解析一次直链再试，仍失败报 502
   - 限制单个文件大小（默认 300MB，含 Content-Length / Content-Range 总长 / 流式累计）与请求超时
   不直接暴露给客户端任意 URL，只接受 trackId/quality；fetchImpl / resolve 可注入以便测试。 */
'use strict';
const { Readable, Transform } = require('node:stream');

const MAX_BYTES = 300 * 1024 * 1024;
const TIMEOUT_MS = 120000;
const UA = 'Mozilla/5.0 (Linux; Android 12)';
const TRACK_RE = /^[1-9][0-9]{0,18}$/;

function isAllowedCdn(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    const h = u.hostname.toLowerCase();
    return h === 'radio.cn' || h.endsWith('.radio.cn');
  } catch (e) { return false; }
}

/* 单次上游请求：带超时（AbortController + 竞速定时器），超时/中止统一报 timeout */
async function fetchUp(fetchImpl, url, headers, timeoutMs) {
  let ctl = null;
  try { if (typeof AbortController === 'function') ctl = new AbortController(); } catch (e) {}
  let timer = null;
  const timeout = new Promise(function (_, rej) {
    timer = setTimeout(function () {
      if (ctl) { try { ctl.abort(); } catch (e) {} }
      const er = new Error('请求超时');
      er.timeout = true;
      rej(er);
    }, timeoutMs);
  });
  const init = { headers: headers, redirect: 'manual' };
  if (ctl) init.signal = ctl.signal;
  const run = Promise.resolve().then(function () { return fetchImpl(url, init); }).catch(function (e) {
    if (e && (e.timeout || e.name === 'AbortError')) { const er = new Error('请求超时'); er.timeout = true; throw er; }
    throw e;
  });
  try {
    return await Promise.race([run, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function cancelBody(res) {
  try { if (res && res.body && typeof res.body.cancel === 'function') await res.body.cancel(); } catch (e) {}
  try { if (res && res.body && typeof res.body.destroy === 'function') res.body.destroy(); } catch (e) {}
}

/* 流式大小上限：上游没给 Content-Length（chunked）时靠这里兜底 */
function capStream(webBody, maxBytes) {
  const src = Readable.fromWeb(webBody);
  let got = 0;
  const lim = new Transform({
    transform(chunk, enc, cb) {
      got += chunk.length;
      if (got > maxBytes) {
        const er = new Error('音频文件超过大小上限');
        er.code = 'too_large';
        cb(er);
        return;
      }
      cb(null, chunk);
    }
  });
  src.on('error', function (e) { lim.destroy(e); });
  lim.on('error', function () { try { src.destroy(); } catch (e) {} });
  src.pipe(lim);
  return lim;
}

function parseTotalFromRange(v) {
  const m = /bytes\s+\d+-\d+\/(\d+)/i.exec(String(v || ''));
  return m ? Number(m[1]) : 0;
}

/* 打开一条反代流。成功返回 { status, headers, stream, quality, url, expiresAt }；
   失败返回 { status, error }（error 为纯文本中文）。 */
async function openStream(opt) {
  const o = opt || {};
  const trackId = String(o.trackId == null ? '' : o.trackId).trim();
  if (!TRACK_RE.test(trackId)) return { status: 400, error: '声音 id 不合法' };
  const quality = String(o.quality || 'auto');
  const fetchImpl = o.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!fetchImpl || typeof o.resolve !== 'function') return { status: 502, error: '音频代理不可用' };
  const maxBytes = Number(o.maxBytes) > 0 ? Number(o.maxBytes) : MAX_BYTES;
  const timeoutMs = Number(o.timeoutMs) > 0 ? Number(o.timeoutMs) : TIMEOUT_MS;
  const range = o.range ? String(o.range) : '';

  let rinfo = null;
  let up = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      rinfo = await o.resolve(trackId, quality);
    } catch (e) {
      return { status: (e && e.status) || 502, error: (e && e.message) || '音频源解析失败' };
    }
    const url = rinfo && rinfo.url;
    if (!isAllowedCdn(url)) return { status: 502, error: '不受支持的音频来源' };
    const h = { 'User-Agent': UA };
    if (range) h.Range = range;
    try {
      up = await fetchUp(fetchImpl, url, h, timeoutMs);
    } catch (e) {
      if (e && e.timeout) return { status: 504, error: '音频源请求超时' };
      return { status: 502, error: '音频源获取失败' };
    }
    if (attempt === 0 && up && (up.status === 403 || up.status === 404 || up.status === 410)) {
      await cancelBody(up);
      up = null;
      rinfo = null;
      continue;
    }
    break;
  }
  if (!up) return { status: 502, error: '音频源获取失败' };
  if (up.status !== 200 && up.status !== 206) {
    await cancelBody(up);
    const st = up.status === 416 ? 416 : 502;
    return { status: st, error: '音频源获取失败（HTTP ' + up.status + '）' };
  }
  if (!up.body) return { status: 502, error: '音频源获取失败（空响应）' };

  let hget = function () { return null; };
  try { hget = function (k) { return up.headers && up.headers.get ? up.headers.get(k) : null; }; } catch (e) {}
  const clRaw = Number(hget('content-length') || 0);
  const total = parseTotalFromRange(hget('content-range')) || clRaw;
  if (total && total > maxBytes) {
    await cancelBody(up);
    return { status: 413, error: '音频文件超过大小上限' };
  }

  const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'accept-ranges': 'bytes' };
  ['content-type', 'content-length', 'content-range', 'etag', 'last-modified'].forEach(function (k) {
    const v = hget(k);
    if (v) headers[k] = v;
  });
  if (!headers['content-type']) headers['content-type'] = 'audio/mpeg';

  let stream;
  try {
    stream = capStream(up.body, maxBytes);
  } catch (e) {
    await cancelBody(up);
    return { status: 502, error: '音频源获取失败' };
  }
  return {
    status: up.status,
    headers: headers,
    stream: stream,
    quality: (rinfo && rinfo.quality) || quality,
    url: rinfo && rinfo.url,
    expiresAt: (rinfo && rinfo.expiresAt) || 0
  };
}

module.exports = { openStream, isAllowedCdn, MAX_BYTES, TIMEOUT_MS, _internals: { fetchUp, capStream, parseTotalFromRange } };
