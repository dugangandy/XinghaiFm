/* 云听音频反代 tools/yting-stream.js 单测（mock fetch / resolve）：
   trackId 校验、CDN 白名单（*.radio.cn）、Range/206 透传、403/404/410 重新解析一次、大小上限与超时。
   跑法：node --test test/yting-stream.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const S = require('../tools/yting-stream');

function upRes(status, body, headers, opts) {
  const o = opts || {};
  const h = {};
  Object.keys(headers || {}).forEach(function (k) { h[k.toLowerCase()] = String(headers[k]); });
  const buf = body == null ? null : (Buffer.isBuffer(body) ? body : Buffer.from(String(body)));
  const rs = new ReadableStream({
    start(controller) {
      if (!buf) return;
      controller.enqueue(buf);
      if (!o.keepOpen) controller.close();
    },
    cancel() { if (o.onCancel) o.onCancel(); }
  });
  return {
    status: status || 200,
    headers: { get(n) { const v = h[String(n).toLowerCase()]; return v == null ? null : v; } },
    body: rs
  };
}
function collect(stream) {
  return new Promise(function (res, rej) {
    const chunks = [];
    stream.on('data', function (c) { chunks.push(Buffer.from(c)); });
    stream.on('end', function () { res(Buffer.concat(chunks).toString('utf8')); });
    stream.on('error', rej);
  });
}

test('参数与白名单：非法 trackId 400；非 *.radio.cn 域名拒绝且不发请求', async function () {
  let resolveCalls = 0, fetchCalls = 0;
  const resolve = function () { resolveCalls++; return Promise.resolve({ url: 'https://ytmedia.radio.cn/1.mp3' }); };
  const fetchImpl = function () { fetchCalls++; return Promise.resolve(upRes(200, 'x')); };
  for (const tid of ['', '0', 'abc', '12a', '-1', 'yting:123', '12345678901234567890']) {
    const r = await S.openStream({ trackId: tid, fetchImpl: fetchImpl, resolve: resolve });
    assert.strictEqual(r.status, 400, tid + ' 应 400');
  }
  assert.strictEqual(resolveCalls, 0);
  assert.strictEqual(fetchCalls, 0);

  for (const u of ['https://evil.com/1.mp3', 'https://radio.cn.evil.com/1.mp3', 'ftp://ytmedia.radio.cn/1.mp3',
    'https://user:pass@ytmedia.radio.cn/1.mp3', 'https://a.xmcdn.com/x.mp3', 'not a url', '']) {
    const r = await S.openStream({ trackId: '123', fetchImpl: fetchImpl, resolve: function () { return Promise.resolve({ url: u }); } });
    assert.strictEqual(r.status, 502, u + ' 应拒绝');
    assert.strictEqual(r.error, '不受支持的音频来源');
  }
  assert.strictEqual(fetchCalls, 0, '白名单外不发上游请求');

  assert.strictEqual(S.isAllowedCdn('https://ytmedia.radio.cn/x.mp3'), true);
  assert.strictEqual(S.isAllowedCdn('http://radio.cn/x.mp3'), true);
  assert.strictEqual(S.isAllowedCdn('https://a.b.radio.cn/x.mp3'), true);
  assert.strictEqual(S.isAllowedCdn('https://radio.cn.cn/x.mp3'), false);
  assert.strictEqual(S.isAllowedCdn('https://10.0.0.1/x.mp3'), false);
  assert.strictEqual(S.isAllowedCdn('javascript:alert(1)'), false);
});

test('正常代理：只返回 200 流，透传响应头，补齐默认头', async function () {
  const calls = [];
  const resolveCalls = [];
  const r = await S.openStream({
    trackId: '1516832', quality: 'high',
    resolve: function (tid, q) { resolveCalls.push([tid, q]); return Promise.resolve({ url: 'https://ytmedia.radio.cn/a.mp3', quality: 'high', expiresAt: 0 }); },
    fetchImpl: function (url, init) { calls.push({ url: url, init: init }); return Promise.resolve(upRes(200, 'hello-audio', { 'Content-Type': 'audio/mpeg', 'Content-Length': '11', ETag: 'e1' })); }
  });
  assert.deepStrictEqual(resolveCalls, [['1516832', 'high']]);
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].url, 'https://ytmedia.radio.cn/a.mp3');
  assert.strictEqual(calls[0].init.redirect, 'manual');
  assert.ok(String(calls[0].init.headers['User-Agent']).length > 0);
  assert.strictEqual(calls[0].init.headers.Range, undefined);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers['content-type'], 'audio/mpeg');
  assert.strictEqual(r.headers['content-length'], '11');
  assert.strictEqual(r.headers.etag, 'e1');
  assert.strictEqual(r.headers['accept-ranges'], 'bytes');
  assert.strictEqual(r.headers['cache-control'], 'no-store');
  assert.strictEqual(r.headers['x-content-type-options'], 'nosniff');
  assert.strictEqual(r.url, 'https://ytmedia.radio.cn/a.mp3');
  assert.strictEqual(r.quality, 'high');
  assert.strictEqual(await collect(r.stream), 'hello-audio');

  /* 上游没给 content-type 时兜底 audio/mpeg */
  const r2 = await S.openStream({
    trackId: '123',
    resolve: function () { return Promise.resolve({ url: 'https://ytmedia.radio.cn/1.mp3' }); },
    fetchImpl: function () { return Promise.resolve(upRes(200, 'x', {})); }
  });
  assert.strictEqual(r2.headers['content-type'], 'audio/mpeg');
  await collect(r2.stream);
});

test('Range 透传：请求带 Range，206 的 Content-Range/Length 原样返回', async function () {
  const calls = [];
  const r = await S.openStream({
    trackId: '123', range: 'bytes=10-19',
    resolve: function () { return Promise.resolve({ url: 'https://ytmedia.radio.cn/1.mp3', quality: 'high' }); },
    fetchImpl: function (url, init) {
      calls.push(init.headers.Range);
      return Promise.resolve(upRes(206, Buffer.from('0123456789'), {
        'Content-Type': 'audio/mpeg', 'Content-Length': '10', 'Content-Range': 'bytes 10-19/100', 'Last-Modified': 'Mon'
      }));
    }
  });
  assert.strictEqual(calls[0], 'bytes=10-19');
  assert.strictEqual(r.status, 206);
  assert.strictEqual(r.headers['content-range'], 'bytes 10-19/100');
  assert.strictEqual(r.headers['content-length'], '10');
  assert.strictEqual(r.headers['last-modified'], 'Mon');
  assert.strictEqual(await collect(r.stream), '0123456789');
});

test('签名过期重签：403/404/410 重新解析一次新链接并重试成功，旧响应体被取消', async function () {
  for (const staleStatus of [403, 404, 410]) {
    let n = 0, cancelled = 0;
    const urls = [];
    const r = await S.openStream({
      trackId: '123',
      resolve: function () {
        n++;
        return Promise.resolve({ url: 'https://ytmedia.radio.cn/v' + n + '.mp3', quality: 'high' });
      },
      fetchImpl: function (url, init) {
        urls.push(url);
        if (urls.length === 1) return Promise.resolve(upRes(staleStatus, null, {}, { onCancel: function () { cancelled++; } }));
        return Promise.resolve(upRes(200, 'fresh-audio', { 'Content-Type': 'audio/mpeg' }));
      }
    });
    assert.strictEqual(n, 2, staleStatus + ' 应重新解析一次');
    assert.deepStrictEqual(urls, ['https://ytmedia.radio.cn/v1.mp3', 'https://ytmedia.radio.cn/v2.mp3']);
    assert.strictEqual(cancelled, 1, '旧响应体要取消');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.url, 'https://ytmedia.radio.cn/v2.mp3');
    assert.strictEqual(await collect(r.stream), 'fresh-audio');
  }
});

test('重签后仍失败或上游 5xx：报 502，不无限重试；416 透传', async function () {
  let n = 0;
  const r = await S.openStream({
    trackId: '123',
    resolve: function () { n++; return Promise.resolve({ url: 'https://ytmedia.radio.cn/v' + n + '.mp3' }); },
    fetchImpl: function () { return Promise.resolve(upRes(403, null, {}, {})); }
  });
  assert.strictEqual(n, 2);
  assert.strictEqual(r.status, 502);
  assert.strictEqual(r.error, '音频源获取失败（HTTP 403）');

  let r2resolve = 0, r2fetch = 0, cancelled = 0;
  const r2 = await S.openStream({
    trackId: '123',
    resolve: function () { r2resolve++; return Promise.resolve({ url: 'https://ytmedia.radio.cn/a.mp3' }); },
    fetchImpl: function () { r2fetch++; return Promise.resolve(upRes(503, null, {}, { onCancel: function () { cancelled++; } })); }
  });
  assert.strictEqual(r2resolve, 1, '5xx 不重签');
  assert.strictEqual(r2fetch, 1);
  assert.strictEqual(cancelled, 1);
  assert.strictEqual(r2.status, 502);
  assert.strictEqual(r2.error, '音频源获取失败（HTTP 503）');

  const r3 = await S.openStream({
    trackId: '123',
    resolve: function () { return Promise.resolve({ url: 'https://ytmedia.radio.cn/a.mp3' }); },
    fetchImpl: function () { return Promise.resolve(upRes(416, null, {}, {})); }
  });
  assert.strictEqual(r3.status, 416);
});

test('大小上限：Content-Length / Content-Range 总长超限直接 413；流式超限中断', async function () {
  let cancelled = 0;
  const r = await S.openStream({
    trackId: '123', maxBytes: 100,
    resolve: function () { return Promise.resolve({ url: 'https://ytmedia.radio.cn/big.mp3' }); },
    fetchImpl: function () { return Promise.resolve(upRes(200, null, { 'Content-Length': '101' }, { onCancel: function () { cancelled++; } })); }
  });
  assert.strictEqual(r.status, 413);
  assert.strictEqual(r.error, '音频文件超过大小上限');
  assert.strictEqual(cancelled, 1);

  const r2 = await S.openStream({
    trackId: '123', maxBytes: 100, range: 'bytes=0-9',
    resolve: function () { return Promise.resolve({ url: 'https://ytmedia.radio.cn/big.mp3' }); },
    fetchImpl: function () { return Promise.resolve(upRes(206, '0123456789', { 'Content-Length': '10', 'Content-Range': 'bytes 0-9/5000' })); }
  });
  assert.strictEqual(r2.status, 413, 'Content-Range 总长超限同样拒绝');

  /* 没有 Content-Length 的流：边读边累计，超过上限销毁流 */
  const r3 = await S.openStream({
    trackId: '123', maxBytes: 5,
    resolve: function () { return Promise.resolve({ url: 'https://ytmedia.radio.cn/chunked.mp3' }); },
    fetchImpl: function () { return Promise.resolve(upRes(200, '0123456789', { 'Content-Type': 'audio/mpeg' })); }
  });
  assert.strictEqual(r3.status, 200);
  await assert.rejects(collect(r3.stream), /音频文件超过大小上限/);

  /* 刚好等于上限放行 */
  const r4 = await S.openStream({
    trackId: '123', maxBytes: 5,
    resolve: function () { return Promise.resolve({ url: 'https://ytmedia.radio.cn/ok.mp3' }); },
    fetchImpl: function () { return Promise.resolve(upRes(200, '12345', { 'Content-Length': '5' })); }
  });
  assert.strictEqual(r4.status, 200);
  assert.strictEqual(await collect(r4.stream), '12345');
  assert.strictEqual(S.MAX_BYTES, 300 * 1024 * 1024);
});

test('超时 / 网络错误 / 解析失败：分别给出 504 / 502 / 透传上游错误（含 paid_content 403）', async function () {
  const r = await S.openStream({
    trackId: '123', timeoutMs: 30,
    resolve: function () { return Promise.resolve({ url: 'https://ytmedia.radio.cn/slow.mp3' }); },
    fetchImpl: function () { return new Promise(function () {}); }
  });
  assert.strictEqual(r.status, 504);
  assert.strictEqual(r.error, '音频源请求超时');

  const r2 = await S.openStream({
    trackId: '123',
    resolve: function () { return Promise.resolve({ url: 'https://ytmedia.radio.cn/a.mp3' }); },
    fetchImpl: function () { return Promise.reject(new Error('ECONNRESET')); }
  });
  assert.strictEqual(r2.status, 502);
  assert.strictEqual(r2.error, '音频源获取失败');

  const er = new Error('该内容为付费或 VIP 内容，暂不支持播放');
  er.status = 403;
  const r3 = await S.openStream({
    trackId: '123',
    resolve: function () { return Promise.reject(er); },
    fetchImpl: function () { throw new Error('不应被调用'); }
  });
  assert.strictEqual(r3.status, 403);
  assert.strictEqual(r3.error, '该内容为付费或 VIP 内容，暂不支持播放');

  /* 缺少注入依赖 */
  const r4 = await S.openStream({ trackId: '123' });
  assert.strictEqual(r4.status, 502);
  assert.strictEqual(r4.error, '音频代理不可用');
  assert.strictEqual(S._internals.parseTotalFromRange('bytes 0-9/1234'), 1234);
  assert.strictEqual(S._internals.parseTotalFromRange('bytes */1234'), 0);
});
