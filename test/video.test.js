/* 在线视频 BFF（tools/video.js + serve.js /api/video/*）：
   1) 模块纯逻辑：默认关闭、模式白名单、二进制路径、媒体地址白名单；
   2) HTTP 路由：未登录 401、默认关闭时仅 status 可读、开关仅管理员可改、
      没有 sidecar 时给出可识别的错误码、媒体 / 封面代理的入参校验。
   不依赖真实 mydouyin-web 二进制（FM_VIDEO_BIN 指向不存在的文件）。
   跑法：node --test test/video.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const DB = require('../db');
const VIDEO = require('../tools/video');

const ROOT = path.resolve(__dirname, '..');

function memStore(init) {
  const d = Object.assign({}, init || {});
  return {
    get: function (k, def) { return d[k] === undefined ? def : d[k]; },
    set: function (k, v) { d[k] = v; },
    _d: d
  };
}
function freePort() {
  return new Promise(function (resolve, reject) {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', function () {
      const p = s.address().port;
      s.close(function () { resolve(p); });
    });
  });
}
function waitReady(base, ms) {
  const deadline = Date.now() + (ms || 8000);
  return (async function loop() {
    try {
      const r = await fetch(base + '/__auth');
      if (r.status) return true;
    } catch (e) {}
    if (Date.now() > deadline) throw new Error('serve.js 未能在超时内启动');
    await new Promise(function (r) { setTimeout(r, 100); });
    return loop();
  })();
}

test('video 模块：默认关闭、模式白名单、二进制路径与媒体地址白名单', function () {
  const st = memStore();
  assert.equal(VIDEO.enabledOf(st), false, '默认关闭');
  assert.equal(VIDEO.enabledOf(memStore({ 'online:video:enabled': '1' })), true);
  assert.deepStrictEqual(VIDEO.modesOf(st), ['bili', 'hongguo', 'live']);
  assert.deepStrictEqual(VIDEO.modesOf(memStore({ 'online:video:modes': '["bili","tvbox","nope"]' })), ['bili'], '未知模式被过滤');
  assert.deepStrictEqual(VIDEO.modesOf(memStore({ 'online:video:modes': 'not-json' })), ['bili', 'hongguo', 'live']);
  assert.deepStrictEqual(VIDEO.modesOf(memStore({ 'online:video:modes': '[]' })), ['bili', 'hongguo', 'live']);

  /* 海外代理：合法 scheme 才生效，非法一律视为未配置 */
  assert.equal(VIDEO.proxyOf(st), '', '默认无代理');
  assert.equal(VIDEO.proxyOf(memStore({ 'online:video:proxy': 'http://user:pass@1.2.3.4:8080' })), 'http://user:pass@1.2.3.4:8080');
  assert.equal(VIDEO.proxyOf(memStore({ 'online:video:proxy': 'socks5://10.0.0.1:1080' })), 'socks5://10.0.0.1:1080');
  assert.equal(VIDEO.proxyOf(memStore({ 'online:video:proxy': 'ftp://1.2.3.4' })), '', '非法 scheme 视为未配置');
  assert.equal(VIDEO.proxyOf(memStore({ 'online:video:proxy': '  http://1.2.3.4:8080  ' })), 'http://1.2.3.4:8080', '首尾空白被裁剪');
  assert.equal(VIDEO.proxyOf(memStore({ 'online:video:proxy': 'x'.repeat(501) })), '', '过长视为未配置');

  const p = VIDEO.binaryPath('/x');
  assert.match(p, /tools[\\/]bin[\\/]/);
  assert.equal(VIDEO.binaryPath('/x', { FM_VIDEO_BIN: '/custom/web' }), '/custom/web');

  assert.equal(VIDEO.mediaUrlAllowed('/media/s/abc/stream.m3u8'), true);
  assert.equal(VIDEO.mediaUrlAllowed('/transcode?src=' + encodeURIComponent('/media/s/abc/stream.mp4')), true);
  assert.equal(VIDEO.mediaUrlAllowed('http://127.0.0.1:1/admin'), false, '不能代理任意地址');
  assert.equal(VIDEO.mediaUrlAllowed('/transcode?src=' + encodeURIComponent('http://evil/x')), false, '转码只能指向 /media/');
  assert.equal(VIDEO.mediaUrlAllowed('/media/../api/v1/secret'), false, '路径穿越不允许');
});

test('video 模块：未开启时拒绝调用，开启但没有 sidecar 时给出 no-sidecar', async function () {
  const st = memStore();
  const opts = { root: ROOT, dataDir: path.join(os.tmpdir(), 'fm-video-unit'), store: st, env: { FM_VIDEO_BIN: path.join(os.tmpdir(), 'no-such-mydouyin-web') } };
  await assert.rejects(function () { return VIDEO.call('feed', { mode: 'bili' }, opts); }, function (e) {
    return e.status === 403 && e.code === 'disabled';
  });
  await assert.rejects(function () { return VIDEO.call('history', { limit: 5 }, opts); }, function (e) {
    return e.status === 403 && e.code === 'disabled';
  }, 'history 同属冷却/关闭门禁：未开启时 403 disabled');
  assert.deepStrictEqual(await VIDEO.call('status', {}, opts), { enabled: false, ready: false, modes: [] });

  await VIDEO.call('setEnabled', { enabled: true }, opts);
  assert.equal(st.get(VIDEO.KEY_ENABLED), '1');
  await assert.rejects(function () { return VIDEO.call('setEnabled', { enabled: 'yes' }, opts); }, function (e) {
    return e.status === 400;
  });
  await assert.rejects(function () { return VIDEO.call('channels', { mode: 'tvbox' }, opts); }, function (e) {
    return e.status === 400 && e.code === 'bad-mode';
  });

  const s = await VIDEO.call('status', {}, opts);
  assert.equal(s.enabled, true);
  assert.equal(s.ready, false, '二进制不存在时应是未就绪而不是抛错');
  await assert.rejects(function () { return VIDEO.call('feed', { mode: 'bili' }, opts); }, function (e) {
    return e.status === 503 && e.code === 'no-sidecar';
  });
  await assert.rejects(function () { return VIDEO.openMedia('nope', ''); }, function (e) {
    return e.status === 404 && e.code === 'ticket';
  });
  await assert.rejects(function () { return VIDEO.openImage('https://evil.example/x'); }, function (e) {
    return e.status === 400 && e.code === 'bad-image';
  });
  VIDEO._reset();
});

test('video 模块：online:video:modes 白名单在动作层生效（channels/feed/play/search 都不能绕过）', async function () {
  const st = memStore({ 'online:video:enabled': '1', 'online:video:modes': '["bili"]' });
  const opts = { root: ROOT, dataDir: path.join(os.tmpdir(), 'fm-video-unit2'), store: st, env: { FM_VIDEO_BIN: path.join(os.tmpdir(), 'no-such-mydouyin-web') } };
  assert.deepStrictEqual(VIDEO.modesOf(st), ['bili']);
  const bad = function (e) { return e.status === 400 && e.code === 'bad-mode'; };
  await assert.rejects(function () { return VIDEO.call('feed', { mode: 'hongguo' }, opts); }, bad, '白名单外的 mode 不能取流');
  await assert.rejects(function () { return VIDEO.call('channels', { mode: 'live' }, opts); }, bad);
  await assert.rejects(function () { return VIDEO.call('play', { mode: 'live', id: 'huya:1' }, opts); }, bad, '白名单外的 mode 不能解析播放');
  await assert.rejects(function () { return VIDEO.call('interact', { mode: 'live', id: 'x', action: 'collect', on: true }, opts); }, bad, '白名单外的 mode 不能互动');
  assert.equal(VIDEO.alive(), false, 'bad-mode 不应拉起 sidecar');
  await assert.rejects(function () { return VIDEO.call('search', { q: 'x' }, opts); }, bad, 'search 必须指定白名单内的 mode');
  await assert.rejects(function () { return VIDEO.call('search', { q: 'x', mode: 'hongguo' }, opts); }, bad);
  /* race 期间若启动失败，status 也不应把白名单外的模式列出来 */
  const s = await VIDEO.call('status', {}, opts);
  assert.equal(s.enabled, true);
  assert.equal(s.ready, false);
  assert.deepStrictEqual((s.modes || []).map(function (m) { return m.id; }), ['bili']);
  /* 白名单内才进入启动流程（未装二进制 → 503 no-sidecar，而不是 400） */
  await assert.rejects(function () { return VIDEO.call('feed', { mode: 'bili' }, opts); }, function (e) {
    return e.status === 503 && e.code === 'no-sidecar';
  });
  /* history 是跨平台历史，不受 mode 白名单限制：直接进入启动流程（无二进制 → 503 no-sidecar） */
  await assert.rejects(function () { return VIDEO.call('history', { limit: 5 }, opts); }, function (e) {
    return e.status === 503 && e.code === 'no-sidecar';
  });
  VIDEO._reset();
});

test('video 模块：interact 动作校验（关闭门禁 / 白名单 / 合法 action）', async function () {
  const opts = function (store) {
    return { root: ROOT, dataDir: path.join(os.tmpdir(), 'fm-video-unit-interact'), store: store, env: { FM_VIDEO_BIN: path.join(os.tmpdir(), 'no-such-mydouyin-web') } };
  };
  const st = memStore();
  await assert.rejects(function () { return VIDEO.call('interact', { mode: 'hongguo', id: 'x', action: 'collect', on: true }, opts(st)); }, function (e) {
    return e.status === 403 && e.code === 'disabled';
  });
  await VIDEO.call('setEnabled', { enabled: true }, opts(st));
  await assert.rejects(function () { return VIDEO.call('interact', { mode: 'nope', id: 'x', action: 'collect', on: true }, opts(st)); }, function (e) {
    return e.status === 400 && e.code === 'bad-mode';
  });
  for (const action of ['', 'share', 'comment', 'COLLECT']) {
    await assert.rejects(function () { return VIDEO.call('interact', { mode: 'hongguo', id: 'x', action: action, on: true }, opts(st)); }, function (e) {
      return e.status === 400 && e.code === 'bad-action';
    }, '不支持的互动 action: ' + action);
  }
  assert.equal(VIDEO.alive(), false, '入参校验阶段不应拉起 sidecar');
  await assert.rejects(function () { return VIDEO.call('interact', { mode: 'hongguo', id: 'x', action: 'collect', on: true }, opts(st)); }, function (e) {
    return e.status === 503 && e.code === 'no-sidecar';
  }, '合法参数才进入 upstream 调用');
  VIDEO._reset();
});

test('video 模块：setProxy 校验、保存与清除，改代理后 sidecar 重启', async function () {
  const st = memStore({ 'online:video:enabled': '1' });
  const opts = { root: ROOT, dataDir: path.join(os.tmpdir(), 'fm-video-unit3'), store: st, env: { FM_VIDEO_BIN: path.join(os.tmpdir(), 'no-such-mydouyin-web') } };

  let r;
  await assert.rejects(function () { return VIDEO.call('setProxy', { proxy: 'ftp://bad' }, opts); }, function (e) {
    return e.status === 400 && e.code === 'bad-request';
  });
  await assert.rejects(function () { return VIDEO.call('setProxy', { proxy: 'x'.repeat(501) }, opts); }, function (e) {
    return e.status === 400;
  });
  await assert.rejects(function () { return VIDEO.call('setProxy', { proxy: 42 }, opts); }, function (e) {
    return e.status === 400;
  });

  /* 无变化（空→空）直接返回，不写 store */
  r = await VIDEO.call('setProxy', { proxy: '' }, opts);
  assert.deepStrictEqual(r, { proxy: false });
  assert.equal(st.get(VIDEO.KEY_PROXY, ''), '');

  r = await VIDEO.call('setProxy', { proxy: 'http://user:pass@1.2.3.4:8080' }, opts);
  assert.deepStrictEqual(r, { proxy: true });
  assert.equal(st.get(VIDEO.KEY_PROXY), 'http://user:pass@1.2.3.4:8080');

  /* 重复设置同一地址：无变化不重启 */
  r = await VIDEO.call('setProxy', { proxy: '  http://user:pass@1.2.3.4:8080  ' }, opts);
  assert.deepStrictEqual(r, { proxy: true });

  /* status 暴露是否已配置（不回显地址） */
  const s = await VIDEO.call('status', {}, opts);
  assert.equal(s.enabled, true);
  assert.equal(s.proxyConfigured, true, 'status 应带 proxyConfigured 布尔');
  assert.equal(JSON.stringify(s).indexOf('user:pass'), -1, 'status 不得泄露代理凭据');

  /* 清除 */
  r = await VIDEO.call('setProxy', { proxy: '' }, opts);
  assert.deepStrictEqual(r, { proxy: false });
  assert.equal(st.get(VIDEO.KEY_PROXY), '');
  const s2 = await VIDEO.call('status', {}, opts);
  assert.equal(s2.proxyConfigured, false);
  VIDEO._reset();
});

test('/api/video：未登录 401、默认关闭、仅管理员可开关、无 sidecar 时的错误码、代理入参校验', async function (t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-video-route-'));
  const dbFile = path.join(dir, 'fm.db');
  const authFile = path.join(dir, '.auth.json');
  const db = DB.open(dbFile);
  DB.ensureSchema(db);
  for (const pair of [['admin1', 'admin'], ['user1', 'user']]) {
    const pw = DB.makePassword('pw-' + pair[0]);
    DB.addUser(db, { username: pair[0], role: pair[1], algo: pw.algo, iterations: pw.iterations, salt: pw.salt, hash: pw.hash });
  }
  db.close();

  const port = await freePort();
  const proc = spawn(process.execPath, [path.join(ROOT, 'tools', 'serve.js'), String(port), '--host', '127.0.0.1'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      FM_DATA_FILE: dbFile, FM_AUTH_FILE: authFile,
      FM_VIDEO_BIN: path.join(dir, 'no-such-mydouyin-web'),
      FM_VIDEO_DIR: path.join(dir, 'video')
    }),
    stdio: 'ignore'
  });
  const base = 'http://127.0.0.1:' + port;
  t.after(function () {
    if (proc && !proc.killed) proc.kill();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  });
  await waitReady(base);
  async function login(name) {
    const r = await fetch(base + '/api/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: name, password: 'pw-' + name })
    });
    assert.equal(r.status, 200, '登录应成功：' + name);
    return (await r.json()).token;
  }
  const admin = await login('admin1');
  const user = await login('user1');
  const H = function (tok) { return { authorization: 'Bearer ' + tok, 'content-type': 'application/json' }; };
  const post = function (name, tok, body) {
    return fetch(base + '/api/video/' + name, { method: 'POST', headers: H(tok), body: JSON.stringify(body || {}) });
  };

  /* 1. 未登录一律 401 */
  let r = await fetch(base + '/api/video/status');
  assert.equal(r.status, 401);
  r = await fetch(base + '/api/video/stream?id=abc');
  assert.equal(r.status, 401, '媒体代理也要求站点会话');

  /* 2. 默认关闭：status 可读且为关，其余 403 disabled */
  r = await fetch(base + '/api/video/status', { headers: H(admin) });
  assert.equal(r.status, 200);
  assert.deepStrictEqual(await r.json(), { enabled: false, ready: false, modes: [] });
  r = await post('feed', user, { mode: 'bili' });
  assert.equal(r.status, 403);
  assert.equal(r.headers.get('x-video-code'), 'disabled');
  r = await fetch(base + '/api/video/stream?id=abc', { headers: H(user) });
  assert.equal(r.status, 403);
  assert.equal(r.headers.get('x-video-code'), 'disabled');
  r = await fetch(base + '/api/video/image?p=' + encodeURIComponent('/api/v1/image?x=1'), { headers: H(user) });
  assert.equal(r.status, 403);

  /* 3. 开关只给管理员；非管理员 403 */
  r = await post('setEnabled', user, { enabled: true });
  assert.equal(r.status, 403);
  r = await post('setEnabled', admin, { enabled: 'yes' });
  assert.equal(r.status, 400);
  r = await post('setEnabled', admin, { enabled: true });
  assert.equal(r.status, 200);
  let st = await r.json();
  assert.equal(st.enabled, true);
  assert.equal(st.ready, false, '二进制不存在时不应报告就绪');
  assert.ok(st.modes.length >= 3, '仍返回白名单来源');

  /* 4. 开启但没有 sidecar：403/503 + 可识别 code，不会变成 401（避免前端误判 FM 会话失效） */
  r = await post('feed', user, { mode: 'bili' });
  assert.equal(r.status, 503);
  assert.equal(r.headers.get('x-video-code'), 'no-sidecar');
  r = await post('feed', user, { mode: 'tvbox' });
  assert.equal(r.status, 400);
  assert.equal(r.headers.get('x-video-code'), 'bad-mode');

  /* 4b. 模式白名单（online:video:modes）在 HTTP 层同样生效：只留 bili 后，hongguo 与无 mode 的搜索都被拒 */
  const dbm = DB.open(dbFile);
  DB.setSetting(dbm, 'online:video:modes', '["bili"]');
  dbm.close();
  r = await post('feed', user, { mode: 'hongguo' });
  assert.equal(r.status, 400);
  assert.equal(r.headers.get('x-video-code'), 'bad-mode');
  r = await post('search', user, { q: 'test' });
  assert.equal(r.status, 400);
  assert.equal(r.headers.get('x-video-code'), 'bad-mode');
  r = await post('search', user, { q: 'test', mode: 'hongguo' });
  assert.equal(r.status, 400);
  r = await post('feed', user, { mode: 'bili' });
  assert.equal(r.status, 503, '白名单内仍进入启动流程（无二进制 → 503）');
  assert.equal(r.headers.get('x-video-code'), 'no-sidecar');

  /* 5. 媒体 / 封面代理入参校验 */
  r = await fetch(base + '/api/video/stream?id=no-such-ticket', { headers: H(user) });
  assert.equal(r.status, 404);
  assert.equal(r.headers.get('x-video-code'), 'ticket');
  r = await fetch(base + '/api/video/image?p=' + encodeURIComponent('https://evil.example/a.jpg'), { headers: H(user) });
  assert.equal(r.status, 400);
  assert.equal(r.headers.get('x-video-code'), 'bad-image');

  /* 6. 再关回去，再开回来（1 秒窗口内 5 次以内的开关请求都应成功） */
  r = await post('setEnabled', admin, { enabled: false });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).enabled, false);
  r = await post('setEnabled', admin, { enabled: true });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).enabled, true);

  /* 7. 代理配置：仅管理员；非法 scheme 400；成功后 status 带 proxyConfigured 且不回显地址；清除恢复 */
  r = await post('setProxy', user, { proxy: 'http://1.2.3.4:8080' });
  assert.equal(r.status, 403);
  assert.equal(r.headers.get('x-video-code'), 'forbidden');
  r = await post('setProxy', admin, { proxy: 'ftp://bad' });
  assert.equal(r.status, 400);
  r = await post('setProxy', admin, { proxy: 'http://user:pass@1.2.3.4:8080' });
  assert.equal(r.status, 200);
  let pj = await r.json();
  assert.equal(pj.proxyConfigured, true);
  assert.equal(JSON.stringify(pj).indexOf('user:pass'), -1, 'HTTP 响应不得泄露代理凭据');
  r = await post('setProxy', admin, { proxy: '' });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).proxyConfigured, false);
  r = await fetch(base + '/api/video/setProxy', { headers: H(admin) });
  assert.equal(r.status, 405, 'setProxy 仅接受 POST');
});
