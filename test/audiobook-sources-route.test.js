/* 有声书来源开关（/api/audiobook/sources）HTTP 层回归：
   默认两个来源都开、管理员闸门（非管理员 403 / 未登录 401 / --no-auth 403）、
   GET/POST 校验、写入 settings 表并立即作用于 /api/xmly/* 与 /api/yting/*（403 disabled）。
   跑法：node --test test/audiobook-sources-route.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const DB = require('../db');

const ROOT = path.resolve(__dirname, '..');

function mkUser(db, name, role) {
  const pw = DB.makePassword('pw-' + name);
  return DB.addUser(db, { username: name, role: role || 'user', algo: pw.algo, iterations: pw.iterations, salt: pw.salt, hash: pw.hash });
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

test('/api/audiobook/sources：默认开启、管理员闸门、参数校验、即时生效', async function (t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-ab-sources-'));
  const dbFile = path.join(dir, 'fm.db');
  const authFile = path.join(dir, '.auth.json');
  const db = DB.open(dbFile);
  DB.ensureSchema(db);
  mkUser(db, 'admin1', 'admin');
  mkUser(db, 'user1', 'user');
  db.close();

  const port = await freePort();
  const proc = spawn(process.execPath, [path.join(ROOT, 'tools', 'serve.js'), String(port), '--host', '127.0.0.1'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { FM_DATA_FILE: dbFile, FM_AUTH_FILE: authFile }),
    stdio: 'ignore'
  });
  const base = 'http://127.0.0.1:' + port;
  let noAuthProc = null;
  t.after(function () {
    if (proc && !proc.killed) proc.kill();
    if (noAuthProc && !noAuthProc.killed) noAuthProc.kill();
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
  const ah = function (tok) { return { authorization: 'Bearer ' + tok, 'content-type': 'application/json' }; };
  /* 写限流 5 次/秒（scope=sources）：测试里连续发 POST 时先让一让 */
  const postSrc = async function (tok, body) {
    await new Promise(function (r) { setTimeout(r, 260); });
    return fetch(base + '/api/audiobook/sources', { method: 'POST', headers: ah(tok), body: body });
  };
  const readSetting = function (key) {
    const d = DB.open(dbFile);
    try { return DB.getSetting(d, key, undefined); } finally { d.close(); }
  };

  /* 1. 未登录 / 普通用户被拒 */
  assert.equal((await fetch(base + '/api/audiobook/sources')).status, 401, '未登录 401');
  let r = await fetch(base + '/api/audiobook/sources', { headers: ah(user) });
  assert.equal(r.status, 403, '普通用户 403');
  assert.match(await r.text(), /只有管理员可以配置有声书来源/);
  r = await fetch(base + '/api/audiobook/sources', {
    method: 'POST', headers: ah(user), body: JSON.stringify({ yting: false })
  });
  assert.equal(r.status, 403, '普通用户不能改');

  /* 2. 管理员读取：默认都开启 */
  r = await fetch(base + '/api/audiobook/sources', { headers: ah(admin) });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { xmly: true, yting: true });
  /* 来源 status 也默认开启 */
  let xst = await (await fetch(base + '/api/xmly/status', { headers: ah(admin) })).json();
  assert.equal(xst.enabled, true);
  let yst = await (await fetch(base + '/api/yting/status', { headers: ah(admin) })).json();
  assert.equal(yst.enabled, true);

  /* 3. 参数校验 */
  for (const bad of ['not json', '[]', '', '{}', '{"xmly":"no"}', '{"yting":1}', '{"xmly":true,"yting":"false"}']) {
    r = await postSrc(admin, bad);
    assert.equal(r.status, 400, '非法请求体应 400：' + bad);
  }
  r = await fetch(base + '/api/audiobook/sources', { method: 'PUT', headers: ah(admin), body: JSON.stringify({ xmly: false }) });
  assert.equal(r.status, 405, '非 GET/POST 应 405');

  /* 4. 关闭云听：只改 yting，喜马拉雅保持开启；settings 表落值；/api/yting/* 立即 403 disabled */
  r = await postSrc(admin, JSON.stringify({ yting: false }));
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { xmly: true, yting: false });
  assert.equal(readSetting('online:yting:enabled'), '0');
  assert.equal(readSetting('online:xmly:enabled'), undefined, '未改的来源不写 settings');
  yst = await (await fetch(base + '/api/yting/status', { headers: ah(admin) })).json();
  assert.equal(yst.enabled, false);
  r = await fetch(base + '/api/yting/album?albumId=16256411037870', { headers: ah(admin) });
  assert.equal(r.status, 403);
  assert.equal(r.headers.get('x-yting-code'), 'disabled');
  /* 喜马拉雅不受影响 */
  xst = await (await fetch(base + '/api/xmly/status', { headers: ah(admin) })).json();
  assert.equal(xst.enabled, true);

  /* 5. 再关闭喜马拉雅：两个来源都关；/api/xmly/* 403 disabled，status 仍可读 */
  r = await postSrc(admin, JSON.stringify({ xmly: false, yting: false }));
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { xmly: false, yting: false });
  assert.equal(readSetting('online:xmly:enabled'), '0');
  xst = await (await fetch(base + '/api/xmly/status', { headers: ah(admin) })).json();
  assert.equal(xst.enabled, false);
  r = await fetch(base + '/api/xmly/categories', { headers: ah(admin) });
  assert.equal(r.status, 403);
  assert.equal(r.headers.get('x-xmly-code'), 'disabled');
  assert.match(await r.text(), /喜马拉雅内容已关闭/);

  /* 6. 重新全部开启 */
  r = await postSrc(admin, JSON.stringify({ xmly: true, yting: true }));
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { xmly: true, yting: true });
  assert.equal(readSetting('online:xmly:enabled'), '1');
  assert.equal(readSetting('online:yting:enabled'), '1');
  xst = await (await fetch(base + '/api/xmly/status', { headers: ah(admin) })).json();
  assert.equal(xst.enabled, true);
  yst = await (await fetch(base + '/api/yting/status', { headers: ah(admin) })).json();
  assert.equal(yst.enabled, true);

  /* 7. --no-auth：开关接口关闭 */
  const port2 = await freePort();
  noAuthProc = spawn(process.execPath, [path.join(ROOT, 'tools', 'serve.js'), String(port2), '--host', '127.0.0.1', '--no-auth'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { FM_DATA_FILE: dbFile, FM_AUTH_FILE: authFile }),
    stdio: 'ignore'
  });
  const base2 = 'http://127.0.0.1:' + port2;
  await waitReady(base2);
  r = await fetch(base2 + '/api/audiobook/sources');
  assert.equal(r.status, 403);
  assert.match(await r.text(), /--no-auth/);
});
