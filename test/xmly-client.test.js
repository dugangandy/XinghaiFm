/* 喜马拉雅传输层与登录会话（tools/xmly.js）单测：白名单、重定向、截断、429 冷却、
   重试不对称、错误映射、登录流程、凭据加密与状态脱敏。全部 mock fetch。
   跑法：node --test test/xmly-client.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const X = require('../tools/xmly');
const XC = require('../tools/xmly-crypto');

function memStore(init) {
  const data = Object.assign({}, init || {});
  return {
    data: data,
    get(k, d) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : d; },
    set(k, v) { data[k] = v; }
  };
}
function jsonRes(obj, status, headers) {
  const text = JSON.stringify(obj);
  const h = {};
  Object.keys(headers || {}).forEach(function (k) { h[k.toLowerCase()] = String(headers[k]); });
  return {
    status: status == null ? 200 : status,
    headers: { get(n) { return h[String(n).toLowerCase()] != null ? h[String(n).toLowerCase()] : null; } },
    async arrayBuffer() { return Buffer.from(text, 'utf8'); }
  };
}
function makeFetch(handler) {
  const calls = [];
  function fetchImpl(url, init) {
    calls.push({ url: String(url), method: (init && init.method) || 'GET', headers: (init && init.headers) || {}, body: init && init.body });
    const out = handler(String(url), init || {}, calls.length - 1);
    if (out instanceof Error) return Promise.reject(out);
    return Promise.resolve(out);
  }
  fetchImpl.calls = calls;
  return fetchImpl;
}
const ENV = { now: () => 1700000000000 };

test('白名单：未登记的端点直接拒绝，不发网络请求', async () => {
  const fetchImpl = makeFetch(() => { throw new Error('should not fetch'); });
  const store = memStore();
  await assert.rejects(X._internals.request(store, 'GET', 'mobile', '/evil/path', {}, { fetchImpl }), (e) => e.code === 'invalid_endpoint');
  await assert.rejects(X._internals.request(store, 'POST', 'mobile', '/mobile/v1/album/info', {}, { fetchImpl, now: ENV.now }), (e) => e.code === 'invalid_endpoint');
  await assert.rejects(X._internals.request(store, 'GET', 'mobile', '/mobile/v1/album/info', { account: true }, { fetchImpl, now: ENV.now }), (e) => e.code === 'login_required');
  assert.equal(fetchImpl.calls.length, 0);
  assert.equal(X._internals.isAllowed('mobile', 'GET', '/mobile/v1/album/info'), true);
  assert.equal(X._internals.isAllowed('mobile', 'POST', '/mobile/v1/album/info'), false);
  assert.equal(X._internals.isAllowed('search', 'GET', '/revision/rank/v3/element'), true);
  assert.equal(X._internals.isAllowed('pc', 'GET', '/simple-revision-for-pc/rank/v4/rankTabs'), true);
  assert.equal(X._internals.isAllowed('pc', 'GET', '/simple-revision-for-pc/rank/v4/element'), true);
  assert.equal(X._internals.isAllowed('pc', 'POST', '/simple-revision-for-pc/rank/v4/element'), false);
  assert.equal(X._internals.isAllowed('passport', 'GET', '/mobile/nonce/1'), false);
  X._internals.resetState();
});

test('请求成功与错误码映射：924 / 5 / 401 / HTTP 403 / 重定向', async () => {
  const store = memStore();
  X._internals.resetState();
  let next;
  const fetchImpl = makeFetch(() => next);
  const call = (path, opts) => X._internals.request(store, 'GET', 'mobile', path, Object.assign({ account: false }, opts || {}), { fetchImpl, now: ENV.now });

  next = jsonRes({ ret: 0, data: { ok: 1 } });
  const r = await call('/mobile/track/123');
  assert.equal(r.data.ok, 1);

  next = jsonRes({ ret: 924 });
  await assert.rejects(call('/mobile/track/123'), (e) => e.code === 'content_removed' && e.status === 404);
  next = jsonRes({ ret: 5 });
  await assert.rejects(call('/mobile/track/123'), (e) => e.code === 'permission_denied' && e.status === 403);
  next = jsonRes({ ret: 401 });
  await assert.rejects(call('/mobile/track/123'), (e) => e.code === 'login_required');
  next = jsonRes({}, 403);
  await assert.rejects(call('/mobile/track/123'), (e) => e.code === 'permission_denied');
  next = jsonRes({}, 302, { location: 'https://evil.example/' });
  await assert.rejects(call('/mobile/track/123'), (e) => e.code === 'rejected');
  next = jsonRes({ ret: 777, msg: 'x' });
  await assert.rejects(call('/mobile/track/123'), (e) => e.code === 'rejected' && e.apiCode === '777');
});

test('搜索 origin 成功码是 200；响应体是 JSON 字符串也能解析', async () => {
  X._internals.resetState();
  const store = memStore();
  const fetchImpl = makeFetch(() => jsonRes({ ret: 200, data: { categories: [] } }));
  const r = await X._internals.request(store, 'GET', 'search', '/revision/category/v2/allCategory', { account: false }, { fetchImpl, now: ENV.now });
  assert.equal(r.ret, 200);
  assert.ok(fetchImpl.calls[0].headers['Accept'] === 'application/json');
  assert.match(fetchImpl.calls[0].headers['User-Agent'], /^ting_3\.4\.10/);
  assert.equal(fetchImpl.calls[0].headers['Cookie'], undefined);
});

test('响应超过 2MiB 上限时拒绝（content-length 与流式读取）', async () => {
  X._internals.resetState();
  const store = memStore();
  const big = makeFetch(() => jsonRes({ ret: 0 }, 200, { 'content-length': String(3 * 1024 * 1024) }));
  await assert.rejects(
    X._internals.request(store, 'GET', 'mobile', '/mobile/track/1', { account: false }, { fetchImpl: big, now: ENV.now }),
    (e) => e.code === 'response_too_large'
  );
  const chunk = new Uint8Array(1024 * 1024);
  const streamRes = {
    status: 200,
    headers: { get() { return null; } },
    body: {
      getReader() {
        let n = 0;
        return {
          async read() {
            if (n++ >= 3) return { done: true };
            return { done: false, value: chunk };
          },
          async cancel() {}
        };
      }
    }
  };
  const s2 = makeFetch(() => streamRes);
  await assert.rejects(
    X._internals.request(store, 'GET', 'mobile', '/mobile/track/1', { account: false }, { fetchImpl: s2, now: ENV.now }),
    (e) => e.code === 'response_too_large'
  );
});

test('只读 429：写入冷却并按 Retry-After 等待后重试成功', async () => {
  X._internals.resetState();
  const store = memStore();
  const waits = [];
  let n = 0;
  const fetchImpl = makeFetch(() => {
    if (n++ === 0) return jsonRes({}, 429, { 'retry-after': '2' });
    return jsonRes({ ret: 0, ok: true });
  });
  let nowMs = 1700000000000;
  const r = await X._internals.request(store, 'GET', 'mobile', '/mobile/track/123', { account: false },
    { fetchImpl, now: () => nowMs, sleep: (ms) => { waits.push(ms); nowMs += ms; return Promise.resolve(); } });
  assert.equal(r.ok, true);
  assert.equal(fetchImpl.calls.length, 2);
  assert.ok(waits[0] >= 2000);
  assert.ok(X._internals.cooldowns.get('mobile') > 0);
});

test('只读 5xx：指数退避 1/2/4/8 秒，最多重试 4 次后报 network', async () => {
  X._internals.resetState();
  const store = memStore();
  const waits = [];
  const fetchImpl = makeFetch(() => jsonRes({}, 503));
  await assert.rejects(
    X._internals.request(store, 'GET', 'mobile', '/mobile/track/123', { account: false },
      { fetchImpl, now: ENV.now, sleep: (ms) => { waits.push(ms); return Promise.resolve(); } }),
    (e) => e.code === 'network' && e.status === 502
  );
  assert.equal(fetchImpl.calls.length, 5);
  assert.deepEqual(waits, [1000, 2000, 4000, 8000]);
});

test('写请求不重放：5xx / 网络错误都只发一次并报「结果未知」', async () => {
  X._internals.resetState();
  const store = memStore();
  // 准备登录态
  X._internals.saveCred(store, { uid: '123', token: 'tok', deviceId: 'dev-1' }, { now: () => 1, secret: 's' });
  const waits = [];
  const fetchImpl = makeFetch(() => jsonRes({}, 500));
  await assert.rejects(
    X._internals.request(store, 'POST', 'mobile', '/subscribe/album/subscribe/delete',
      { data: { albumId: '1' }, form: true, account: true },
      { fetchImpl, secret: 's', now: ENV.now, sleep: (ms) => { waits.push(ms); return Promise.resolve(); } }),
    (e) => e.code === 'uncertain' && /请求结果未知/.test(e.message)
  );
  assert.equal(fetchImpl.calls.length, 1);
  assert.deepEqual(waits, []);

  const net = makeFetch(() => new TypeError('fetch failed'));
  await assert.rejects(
    X._internals.request(store, 'POST', 'mobile', '/subscribe/album/subscribe/delete',
      { data: { albumId: '1' }, form: true, account: true }, { fetchImpl: net, secret: 's', now: ENV.now }),
    (e) => e.code === 'uncertain'
  );
  assert.equal(net.calls.length, 1);
});

test('签名请求：带 Cookie 与 x-tk，未登录拒绝', async () => {
  X._internals.resetState();
  const store = memStore();
  const fetchImpl = makeFetch(() => jsonRes({ ret: 0, data: 'x' }));
  await assert.rejects(
    X._internals.request(store, 'POST', 'mobile', '/fmobile-track/fmobile/track/v2/baseInfo',
      { data: { data: 'x' }, signed: true, account: true }, { fetchImpl, now: ENV.now }),
    (e) => e.code === 'login_required'
  );
  X._internals.saveCred(store, { uid: '987', token: 'tok-9', deviceId: 'dev-9' }, { now: () => 1, secret: 'sec' });
  await X._internals.request(store, 'POST', 'mobile', '/fmobile-track/fmobile/track/v2/baseInfo',
    { data: { data: 'x' }, signed: true, account: true }, { fetchImpl, secret: 'sec', now: ENV.now });
  const c = fetchImpl.calls[0];
  assert.match(c.headers['x-tk'], /^TAC/);
  assert.match(c.headers['Cookie'], /^1&_token=987&tok-9; 1&_device=android&dev-9&3\.4\.10;/);
  assert.equal(c.headers['Content-Type'], 'application/json');
});

test('登录流程：nonce → 短信发送（加密手机号+极验+签名）→ 验证 → 快速登录 → 保存加密凭据', async () => {
  X._internals.resetState();
  const store = memStore();
  let nowMs = 1700000000000;
  const seen = [];
  const fetchImpl = makeFetch((url, init) => {
    seen.push({ url, init });
    if (/\/mobile\/nonce\//.test(url)) return jsonRes({ nonce: 'nonce-' + seen.length });
    if (url.endsWith('/mobile/sms/v3/send')) return jsonRes({ ret: 0 });
    if (url.endsWith('/mobile/sms/v2/verify')) return jsonRes({ ret: 0, bizKey: 'biz-key-1' });
    if (url.endsWith('/mobile/login/quick/v2')) return jsonRes({ ret: 0, uid: '10086', token: 'TOKEN_abc-1' });
    if (url.indexOf('/fmobile-user/homePage/') >= 0) {
      return jsonRes({ ret: 0, uid: '10086', nickname: '听书人', mobileMiddleLogo: 'https://imagev2.xmcdn.com/avatar.jpg' });
    }
    throw new Error('unexpected ' + url);
  });
  const opts = { fetchImpl, now: () => nowMs, sleep: () => Promise.resolve(), secret: 'my-secret' };
  const captcha = {
    captcha_id: XC.CAPTCHA_ID, lot_number: 'lot-1', pass_token: 'pass-1',
    gen_time: '1700000000000', captcha_output: 'out-1'
  };
  const sent = await X.loginSms(store, { mobile: '13800138000', captcha }, opts);
  assert.match(sent.challenge_id, /^[A-Za-z0-9_-]+$/);
  assert.equal(sent.retry_after_seconds, 180);
  const sendReq = seen.find(function (s) { return s.url.endsWith('/mobile/sms/v3/send'); });
  assert.ok(sendReq);
  const body = JSON.parse(sendReq.init.body);
  assert.equal(body.sendType, '1');
  assert.equal(body.biz, '1');
  assert.match(body.nonce, /^nonce-/);
  assert.equal(Buffer.from(body.mobile, 'base64').length, 128);
  assert.deepEqual(Object.keys(JSON.parse(body.fdsOtp)).sort(), ['captcha_id', 'captcha_output', 'gen_time', 'lot_number', 'pass_token']);
  assert.match(body.signature, /^[0-9a-f]{40}$/);
  assert.match(sendReq.init.headers['Cookie'], /1&_device=android&[0-9a-f-]{36}&9\.5\.1/);
  assert.equal(sendReq.init.headers['Cookie2'], '$version=1');

  const out = await X.loginVerify(store, { challengeId: sent.challenge_id, code: '123456' }, opts);
  assert.equal(out.loggedIn, true);
  assert.equal(out.uid, '10086');
  assert.equal(out.nickname, '听书人');
  assert.equal(out.avatar, 'https://imagev2.xmcdn.com/avatar.jpg');
  const raw = store.get(X.KEY_AUTH, '');
  assert.ok(raw && raw.indexOf('TOKEN_abc') < 0, '凭据必须加密存储');
  const dec = X._internals.decryptCred('my-secret', raw);
  assert.equal(dec.uid, '10086');
  assert.equal(dec.token, 'TOKEN_abc-1');
  const homeGet = seen.find(function (s) { return s.url.indexOf('/fmobile-user/homePage/') >= 0; });
  assert.ok(homeGet, '登录后取资料');
  assert.match(homeGet.init.headers['Cookie'], /1&_token=10086&TOKEN_abc-1/, '取资料带刚登录的凭据');
  const st = X.status(store, { secret: 'my-secret', now: () => nowMs });
  assert.equal(st.loggedIn, true);
  assert.equal(st.avatar, 'https://imagev2.xmcdn.com/avatar.jpg');
  const dump = JSON.stringify(st);
  assert.ok(dump.indexOf('TOKEN_abc') < 0 && dump.indexOf('dev-') < 0 && dump.indexOf('13800138000') < 0);
  assert.equal(st.captcha.captcha_id, XC.CAPTCHA_ID);

  // 180 秒冷却
  await assert.rejects(X.loginSms(store, { mobile: '13800138000', captcha: Object.assign({}, captcha, { lot_number: 'lot-2' }) }, opts),
    (e) => e.code === 'sms_cooldown' && e.status === 429);
  // 同 lot 复用
  await assert.rejects(X.loginSms(store, { mobile: '13900139000', captcha: captcha }, opts),
    (e) => e.code === 'captcha_reused');
  // 非法手机号与极验字段
  await assert.rejects(X.loginSms(store, { mobile: 'abc', captcha: captcha }, opts), (e) => e.code === 'invalid_mobile');
  await assert.rejects(X.loginSms(store, { mobile: '13900139000', captcha: { captcha_id: XC.CAPTCHA_ID } }, opts), (e) => e.code === 'invalid_captcha');
});

test('登录挑战：过期、最大尝试次数、验证码格式', async () => {
  X._internals.resetState();
  const store = memStore();
  let nowMs = 1700000000000;
  let verifyCalls = 0;
  const fetchImpl = makeFetch((url) => {
    if (/\/mobile\/nonce\//.test(url)) return jsonRes({ nonce: 'n' + (++verifyCalls) });
    if (url.endsWith('/mobile/sms/v3/send')) return jsonRes({ ret: 0 });
    if (url.endsWith('/mobile/sms/v2/verify')) return jsonRes({ ret: 1001 });
    throw new Error('unexpected ' + url);
  });
  const opts = { fetchImpl, now: () => nowMs, sleep: () => Promise.resolve(), secret: 's' };
  const captcha = { captcha_id: XC.CAPTCHA_ID, lot_number: 'lot-x', pass_token: 'p', gen_time: '1', captcha_output: 'o' };
  const sent = await X.loginSms(store, { mobile: '13800138000', captcha }, opts);
  await assert.rejects(X.loginVerify(store, { challengeId: sent.challenge_id, code: '12' }, opts), (e) => e.code === 'invalid_code');
  await assert.rejects(X.loginVerify(store, { challengeId: 'bad id!', code: '1234' }, opts), (e) => e.code === 'challenge_invalid');
  for (let i = 0; i < 5; i++) {
    await assert.rejects(X.loginVerify(store, { challengeId: sent.challenge_id, code: '1234' }, opts), (e) => /_rejected$/.test(e.code));
  }
  await assert.rejects(X.loginVerify(store, { challengeId: sent.challenge_id, code: '1234' }, opts), (e) => e.code === 'too_many_attempts');
  // 过期
  nowMs += 200 * 1000;
  const s2 = await X.loginSms(store, { mobile: '13800138000', captcha: Object.assign({}, captcha, { lot_number: 'lot-y' }) }, opts);
  nowMs += 601 * 1000;
  await assert.rejects(X.loginVerify(store, { challengeId: s2.challenge_id, code: '1234' }, opts), (e) => e.code === 'challenge_expired');
});

test('导入凭据：格式校验与一次探测，401 拒绝', async () => {
  X._internals.resetState();
  const store = memStore();
  const fetchImpl = makeFetch((url) => {
    if (url.indexOf('/fsubscribe-web/subscribe/comprehensive/rank/') >= 0) return jsonRes({ ret: 0, data: { albumResults: [], hasMore: false } });
    if (url.indexOf('/fmobile-user/homePage/') >= 0) return jsonRes({ ret: 0, uid: '555', nickname: '导入用户' });
    throw new Error('unexpected ' + url);
  });
  await assert.rejects(X.importCred(store, { credential: 'bad', deviceId: 'dev-1' }, { fetchImpl, secret: 's', now: ENV.now }),
    (e) => e.code === 'invalid_credentials' && e.status === 400);
  const r = await X.importCred(store, { credential: '1&_token=555&tok-import; 1&_device=android&dev-2&3.4.10' },
    { fetchImpl, secret: 's', now: ENV.now });
  assert.equal(r.loggedIn, true);
  assert.equal(r.nickname, '导入用户');
  const probe = fetchImpl.calls[0];
  /* 取资料要带上导入凭据：匿名请求 homePage 会返回「请登录」，保存的头像为空 */
  const homeCall = fetchImpl.calls.filter((c) => c.url.indexOf('/fmobile-user/homePage/') >= 0)[0];
  assert.ok(homeCall && /1&_token=555&tok-import/.test(homeCall.headers['Cookie'] || ''), '取资料带凭据');
  assert.match(probe.headers['Cookie'], /1&_token=555&tok-import; 1&_device=android&dev-2&3\.4\.10/);

  const deny = makeFetch(() => jsonRes({}, 401));
  await assert.rejects(X.importCred(store, { credential: '555&tok2', deviceId: 'dev-3' }, { fetchImpl: deny, secret: 's', now: ENV.now }),
    (e) => e.code === 'invalid_credentials');
});

test('退出登录清凭据；enabled 开关默认开、可关', async () => {
  X._internals.resetState();
  const store = memStore();
  X._internals.saveCred(store, { uid: '1', token: 't', deviceId: 'd' }, { now: () => 1, secret: 's' });
  assert.equal(X.status(store, { secret: 's' }).loggedIn, true);
  store.set(X.KEY_ENABLED, '0');
  assert.equal(X.status(store, { secret: 's' }).enabled, false);
  await X.logout(store, { secret: 's' });
  assert.equal(X.status(store, { secret: 's' }).loggedIn, false);
});

test('凭据加解密：密文与 alist 同格式（v1/iv/tag/data），错误密钥或坏数据返回 null', () => {
  const enc = X._internals.encryptCred('k1', { a: 1, b: '中文' });
  const j = JSON.parse(enc);
  assert.equal(j.v, 1);
  assert.deepEqual(X._internals.decryptCred('k1', enc), { a: 1, b: '中文' });
  assert.equal(X._internals.decryptCred('k2', enc), null);
  assert.equal(X._internals.decryptCred('k1', 'garbage'), null);
});

test('公共读接口凭据失效时自动匿名回退', async () => {
  X._internals.resetState();
  const store = memStore();
  X._internals.saveCred(store, { uid: '1', token: 'bad', deviceId: 'd' }, { now: () => 1, secret: 's' });
  let n = 0;
  const fetchImpl = makeFetch(() => {
    n++;
    if (n === 1) return jsonRes({}, 401);
    return jsonRes({ ret: 0, data: { albumId: 1, title: 'x' } });
  });
  const r = await X._internals.request(store, 'GET', 'mobile', '/mobile/v1/album/info',
    { query: { albumId: '1' }, account: 'auto' },
    { fetchImpl, secret: 's', now: ENV.now, sleep: () => Promise.resolve() });
  assert.equal(r.data.title, 'x');
  assert.equal(fetchImpl.calls.length, 2);
  assert.equal(fetchImpl.calls[1].headers['Cookie'], undefined);
});
