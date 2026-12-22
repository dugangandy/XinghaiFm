/* 云听元数据访问层（tools/yt.js）：sign 生成、未知接口拦截、mock fetch 下的
   数据解析 / 60s 缓存 / 错误码与坏响应处理。不打真实网络。
   跑法：node --test test/yt.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');

const YT = require('../tools/yt');

function md5up(s) { return crypto.createHash('md5').update(s, 'utf8').digest('hex').toUpperCase(); }

test('ENDPOINTS：五个接口都在 /web/ 下', () => {
  ['stations', 'programs', 'provinces', 'categories', 'listenback'].forEach(function (n) {
    assert.ok(YT.ENDPOINTS[n], '缺接口 ' + n);
    assert.ok(YT.ENDPOINTS[n].indexOf('/web/') === 0, n + ' 路径不对');
  });
});

test('sign：按 key 排序 + timestamp + key，大写 MD5', () => {
  const ts = 1797900000000;
  const params = { broadcastId: '640', date: '2026-12-22' };
  const expect = md5up('broadcastId=640&date=2026-12-22&timestamp=' + ts + '&key=' + YT.SIGN_KEY);
  assert.equal(YT.sign(params, ts), expect);
  /* 参数顺序不影响签名 */
  assert.equal(YT.sign({ date: '2026-12-22', broadcastId: '640' }, ts), expect);
  /* 换时间戳变签名 */
  assert.notEqual(YT.sign(params, ts + 1), expect);
  /* 32 位大写十六进制 */
  assert.match(YT.sign(params, ts), /^[0-9A-F]{32}$/);
});

test('ytGet：未知接口直接 400，不发请求', async () => {
  await assert.rejects(YT.ytGet('hack', {}), function (e) {
    assert.equal(e.status, 400);
    return true;
  });
});

function mockFetch(fn) {
  const orig = globalThis.fetch;
  globalThis.fetch = fn;
  return function () { globalThis.fetch = orig; };
}

test('ytGet：解析 data、验签头齐全、60s 内命中缓存', async () => {
  let calls = 0;
  let seen = null;
  const restore = mockFetch(async function (url, opts) {
    calls++;
    seen = { url: url, headers: opts.headers };
    return { status: 200, text: async function () { return JSON.stringify({ code: 0, data: [{ contentId: '639' }] }); } };
  });
  try {
    const a = await YT.ytGet('stations', { categoryId: '0', provinceCode: '', _t: Date.now() });
    assert.deepEqual(a, [{ contentId: '639' }]);
    assert.ok(seen.url.indexOf(YT.BASE + '/web/appBroadcast/list') === 0);
    ['timestamp', 'sign', 'equipmentId', 'platformCode'].forEach(function (h) {
      assert.ok(seen.headers[h], '缺请求头 ' + h);
    });
    assert.match(seen.headers.sign, /^[0-9A-F]{32}$/);
    /* 同参数第二次走缓存，不再发请求 */
    const params = { categoryId: '0', provinceCode: '', _t2: 'cache-probe' };
    await YT.ytGet('stations', params);
    await YT.ytGet('stations', params);
    assert.equal(calls, 2, '同参数应命中缓存，只发一次请求');
  } finally { restore(); }
});

test('ytGet：业务错误码与坏 JSON 都抛 502', async () => {
  let restore = mockFetch(async function () {
    return { status: 200, text: async function () { return JSON.stringify({ code: 5001, message: '验签错误' }); } };
  });
  try {
    await assert.rejects(YT.ytGet('programs', { broadcastId: '1', date: '2026-12-22', _t: 'e1' }), function (e) {
      assert.equal(e.status, 502);
      assert.equal(e.message, '验签错误');
      return true;
    });
  } finally { restore(); }

  restore = mockFetch(async function () {
    return { status: 502, text: async function () { return '<html>bad gateway</html>'; } };
  });
  try {
    await assert.rejects(YT.ytGet('programs', { broadcastId: '1', date: '2026-12-22', _t: 'e2' }), function (e) {
      assert.equal(e.status, 502);
      assert.ok(/解析失败/.test(e.message));
      return true;
    });
  } finally { restore(); }
});
