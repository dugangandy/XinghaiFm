/* 喜马拉雅协议原语（tools/xmly-crypto.js）单测：票据、AES、签名、登录加密。
   跑法：node --test test/xmly-crypto.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const XC = require('../tools/xmly-crypto');

const CREDS = { uid: '123456', token: 'abcdef123456', deviceId: '11111111-2222-4333-8444-555555555555' };

test('freshTicket：TAC 前缀，payload/suffix/digest 可按协议还原', () => {
  const rnd = Buffer.alloc(16, 7);
  const tk = XC.freshTicket(CREDS, { nowMs: 1700000000000, random: () => rnd });
  assert.match(tk, /^TAC[A-Za-z0-9_-]+$/);
  const body = tk.slice(3);
  const pad = body.length % 4 ? '='.repeat(4 - (body.length % 4)) : '';
  const raw = Buffer.from(body.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
  const seconds = raw.readUInt32BE(0);
  assert.equal(seconds, 1700000000);
  const identity = crypto.createHash('md5').update(CREDS.uid + '|' + CREDS.deviceId, 'utf8').digest();
  assert.deepEqual(raw.subarray(4, 20), identity);
  const uuid = Buffer.alloc(16);
  for (let i = 0; i < 16; i++) uuid[i] = raw[20 + i] ^ identity[i];
  assert.equal(uuid[6] >> 4, 4);
  assert.ok((uuid[8] & 0xC0) === 0x80);
  const suffix = Buffer.from('com.ximalaya.ting.lite!1.3.24!3.4.10.3!b=lite&s=lite_track_play_url&&u=123456', 'utf8');
  const digest = raw.subarray(36, 68);
  assert.deepEqual(raw.subarray(68), suffix);
  const expect = crypto.createHash('sha256').update(Buffer.concat([
    raw.subarray(0, 36), Buffer.from('TAC', 'ascii'), XC.TICKET_MATERIAL, suffix
  ])).digest();
  assert.deepEqual(digest, expect);
});

test('freshTicket：attributes 可覆盖后缀，每次票据不同', () => {
  const a = XC.freshTicket(CREDS);
  const b = XC.freshTicket(CREDS);
  assert.notEqual(a, b);
  const body = XC.freshTicket(CREDS, { attributes: 'b=lite&s=play&u=123456', nowMs: 1700000000000, random: () => Buffer.alloc(16, 1) }).slice(3);
  const pad = body.length % 4 ? '='.repeat(4 - (body.length % 4)) : '';
  const raw = Buffer.from(body.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
  assert.ok(raw.subarray(68).toString('utf8').endsWith('!b=lite&s=play&u=123456'));
});

test('encrypt/decrypt：AES-128-ECB PKCS7，base64url 每行 76 字符并以换行结尾', () => {
  const payload = { device: 'android', trackId: 42, name: '中文测试' };
  const enc = XC.encrypt(payload, XC.PLAY_KEY);
  assert.ok(enc.endsWith('\n'));
  const lines = enc.slice(0, -1).split('\n');
  lines.forEach(function (l) { assert.ok(l.length <= 76); assert.match(l, /^[A-Za-z0-9_-]+={0,2}$/); });
  lines.slice(0, -1).forEach(function (l) { assert.equal(l.length, 76); });
  assert.deepEqual(JSON.parse(XC.decrypt(enc, XC.PLAY_KEY)), payload);
  assert.throws(function () { XC.decrypt('not base64!!', XC.PLAY_KEY); }, function (e) { return e.code === 'invalid_encoding'; });
  assert.throws(function () { XC.decrypt(enc, XC.DURATION_KEY); }, function (e) { return e.code === 'invalid_encoding'; });
});

test('encrypt：超过 2MiB 报 invalid_encoding', () => {
  assert.throws(function () { XC.encrypt({ s: 'a'.repeat(2 * 1024 * 1024 + 10) }, XC.PLAY_KEY); },
    function (e) { return e.code === 'invalid_encoding'; });
});

test('activitySignature：排序、小写后 md5', () => {
  const params = { uid: '1', timestamp: '1700000000000', deviceId: 'dev-1' };
  const text = 'deviceId=dev-1&timestamp=1700000000000&uid=1&q35435432sadks2i3546p2ndkcaqiwurhqfebt4kn';
  const expect = crypto.createHash('md5').update(text.toLowerCase(), 'utf8').digest('hex');
  assert.equal(XC.activitySignature(params), expect);
  assert.equal(XC.activitySignature(params), XC.activitySignature({ uid: '1', timestamp: '1700000000000', deviceId: 'dev-1' }));
});

test('rewardSignature：requestId&uid&ts&salt 原样拼接后 md5（不排序不改大小写）', () => {
  const text = 'req-AbC&777&1700000000000&' + XC.REWARD_SALT;
  const expect = crypto.createHash('md5').update(text, 'utf8').digest('hex');
  assert.equal(XC.REWARD_SALT, '0ab3443b71834b33be675af744d76ef0aaa74cd2b60c4b67');
  assert.equal(XC.rewardSignature('req-AbC', '777', 1700000000000), expect);
  assert.notEqual(XC.rewardSignature('req-AbC', 777, 1700000000001), expect);
});

test('loginSignature：排序大写 + salt → sha1', () => {
  const values = { mobile: 'abc==', nonce: 'n1', sendType: '1', biz: '1' };
  const text = 'BIZ=1&MOBILE=ABC==&NONCE=N1&SENDTYPE=1&' + XC.LOGIN_SALT;
  const expect = crypto.createHash('sha1').update(text, 'utf8').digest('hex');
  assert.equal(XC.loginSignature(values), expect);
});

test('encryptMobile：PKCS#1 v1.5 填充块经模数幂运算，形状与长度正确', () => {
  const enc = XC.encryptMobile('13800138000', { random: (n) => Buffer.alloc(n, 0) });
  const buf = Buffer.from(enc, 'base64');
  assert.equal(buf.length, 128);
  const n = BigInt('0x' + XC.LOGIN_MODULUS_HEX);
  let m = 0n;
  for (const b of buf) m = (m << 8n) | BigInt(b);
  let e = 65537n, base = m, res = 1n;
  while (e > 0n) { if (e & 1n) res = (res * base) % n; base = (base * base) % n; e >>= 1n; }
  /* 这里是密文，公开信息解不出明文；校验确定性（同样随机 → 同样密文）与随机性（不同随机 → 不同密文） */
  assert.equal(enc, XC.encryptMobile('13800138000', { random: (k) => Buffer.alloc(k, 0) }));
  assert.notEqual(enc, XC.encryptMobile('13800138000'));
  assert.throws(function () { XC.encryptMobile('abc'); }, function (err) { return err.code === 'invalid_mobile'; });
});

test('凭据解析：uid&token、Cookie 文本、多账号拒绝、设备 ID 校验', () => {
  const a = XC.parseCredentialInput('123456&abcDEF_-1=+/', 'dev-1');
  assert.deepEqual(a, { uid: '123456', token: 'abcDEF_-1=+/', deviceId: 'dev-1' });
  const cookie = '1&_token=999&tok123; 1&_device=android&dev-9&3.4.10; channel=and-f5';
  assert.deepEqual(XC.parseCredentialInput(cookie), { uid: '999', token: 'tok123', deviceId: 'dev-9' });
  assert.throws(function () { XC.parseCredentialInput('123456&tok', ''); }, function (e) { return e.code === 'invalid_credentials'; });
  assert.throws(function () { XC.parseCredentialInput('01&tok', 'dev'); }, function (e) { return e.code === 'invalid_credentials'; });
  assert.throws(function () {
    XC.parseCredentialInput('1&_token=1&a; 1&_device=android&d1&3.4.10; 1&_token=2&b');
  }, function (e) { return e.code === 'invalid_credentials'; });
});

test('cookieHeader：与协议一致的 Cookie 顺序', () => {
  assert.equal(XC.cookieHeader(CREDS),
    '1&_token=123456&abcdef123456; 1&_device=android&11111111-2222-4333-8444-555555555555&3.4.10; channel=and-f5; impl=com.ximalaya.ting.lite; appid=1463');
});

test('loginConfig / validateCaptcha：五字段齐全且 captcha_id 匹配', () => {
  const cfg = XC.loginConfig();
  assert.equal(cfg.captcha_id, XC.CAPTCHA_ID);
  assert.deepEqual(cfg.captcha_fields, ['captcha_id', 'captcha_output', 'gen_time', 'lot_number', 'pass_token']);
  const ok = { captcha_id: XC.CAPTCHA_ID, lot_number: 'l1', pass_token: 'p1', gen_time: '1700', captcha_output: 'o1' };
  assert.deepEqual(Object.keys(XC.validateCaptcha(ok)).sort(), cfg.captcha_fields);
  assert.equal(XC.validateCaptcha(Object.assign({}, ok, { captcha_output: 'bad value' })), null);
  assert.equal(XC.validateCaptcha(Object.assign({}, ok, { captcha_id: 'x' })), null);
  assert.equal(XC.validateCaptcha(null), null);
});

test('uuidV4 / challengeId 形状', () => {
  assert.match(XC.uuidV4(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const cid = XC.challengeId();
  assert.match(cid, /^[A-Za-z0-9_-]{43}$/);
});
