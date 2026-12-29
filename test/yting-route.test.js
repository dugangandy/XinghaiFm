/* 云听 HTTP 路由（/api/yting/*）与本地进度（user_progress，lib_root='yting'）：
   1) DB helper：yting 库与本地/喜马拉雅库隔离、按用户隔离；
   2) 路由：默认关闭（status 可读、其余 403 disabled）、开启后参数校验/错误码透传/管理员探针、
      progress 读写校验与限流。
   跑法：node --test test/yting-route.test.js */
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
const YKEY = DB.libRootKey('yting');

function fresh() {
  const db = DB.open(':memory:');
  DB.ensureSchema(db);
  return db;
}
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

test('DB 进度 helper：lib_root=yting 与本地/xmly 库隔离、按用户隔离', function () {
  const db = fresh();
  const u1 = mkUser(db, 'u1');
  const u2 = mkUser(db, 'u2');
  assert.strictEqual(YKEY, 'yting');
  assert.notStrictEqual(YKEY, DB.libRootKey('xmly'));

  DB.userProgressWrite(db, u1.id, YKEY, {
    'yting:1516832': { p: 30.5, d: 120, done: false, t: 1000 },
    'yting:1516833': { p: 120, d: 120, done: true, t: 2000 }
  });
  const m1 = DB.userProgressMap(db, u1.id, YKEY);
  assert.deepStrictEqual(Object.keys(m1).sort(), ['yting:1516832', 'yting:1516833']);
  assert.deepStrictEqual(m1['yting:1516832'], { p: 30.5, d: 120, done: false, t: 1000 });

  DB.userProgressWrite(db, u1.id, DB.libRootKey('xmly'), { 'yting:1516832': { p: 99, d: 120, done: true, t: 3000 } });
  assert.strictEqual(DB.userProgressMap(db, u1.id, YKEY)['yting:1516832'].p, 30.5, 'xmly 库写入不影响 yting');
  assert.strictEqual(DB.userProgressMap(db, u1.id, DB.libRootKey('xmly'))['yting:1516832'].p, 99);
  assert.strictEqual(DB.userProgressMap(db, u2.id, YKEY)['yting:1516832'], undefined);
  db.close();
});

test('/api/yting：默认开启、关闭时仅 status 可读；开启后参数校验、错误码头、探针限管理员、progress 读写', async function (t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-yting-route-'));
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
  const ah = function (tok) { return { authorization: 'Bearer ' + tok, 'content-type': 'application/json' }; };

  /* 1. 未登录：所有 /api/* 统一 401（站点会话前置）；登录后 status 默认开启 */
  let r = await fetch(base + '/api/yting/status');
  assert.equal(r.status, 401, '未登录应 401');
  r = await fetch(base + '/api/yting/album?albumId=16256411037870');
  assert.equal(r.status, 401, '未登录应 401');
  r = await fetch(base + '/api/yting/status', { headers: ah(admin) });
  assert.equal(r.status, 200, 'status 始终可读');
  let st = await r.json();
  assert.equal(st.enabled, true, '云听默认开启');
  assert.equal(st.source, 'yting');

  /* 2. 关闭开关（直接写 settings 表，serve 进程读同一 db）：其余路由 403 disabled、status 仍可读 */
  const db2 = DB.open(dbFile);
  DB.setSetting(db2, 'online:yting:enabled', '0');
  db2.close();
  st = await (await fetch(base + '/api/yting/status', { headers: ah(admin) })).json();
  assert.equal(st.enabled, false);
  r = await fetch(base + '/api/yting/album?albumId=16256411037870', { headers: ah(admin) });
  assert.equal(r.status, 403);
  assert.equal(r.headers.get('x-yting-code'), 'disabled');
  assert.match(await r.text(), /云听内容已关闭/);
  r = await fetch(base + '/api/yting/progress', { headers: ah(admin) });
  assert.equal(r.status, 403);
  assert.equal(r.headers.get('x-yting-code'), 'disabled');

  /* 3. 重新开启开关 */
  const db3 = DB.open(dbFile);
  DB.setSetting(db3, 'online:yting:enabled', '1');
  db3.close();
  st = await (await fetch(base + '/api/yting/status', { headers: ah(admin) })).json();
  assert.equal(st.enabled, true);

  /* 4. 参数校验错误：400 + x-yting-code */
  r = await fetch(base + '/api/yting/album?albumId=abc', { headers: ah(admin) });
  assert.equal(r.status, 400);
  assert.equal(r.headers.get('x-yting-code'), 'invalid_id');
  assert.match(await r.text(), /不合法/);
  r = await fetch(base + '/api/yting/albumTracks?albumId=16256411037870&page=0', { headers: ah(admin) });
  assert.equal(r.status, 400);
  assert.equal(r.headers.get('x-yting-code'), 'invalid_page');
  r = await fetch(base + '/api/yting/resolveAlbum?input=not-an-id', { headers: ah(admin) });
  assert.equal(r.status, 400);
  assert.equal(r.headers.get('x-yting-code'), 'invalid_album_id');
  assert.equal(await r.text(), '请输入云听专辑 ID 或官方分享链接');
  r = await fetch(base + '/api/yting/nope', { headers: ah(admin) });
  assert.equal(r.status, 404);
  r = await fetch(base + '/api/yting/stream?trackId=abc', { headers: ah(admin) });
  assert.equal(r.status, 400);

  /* 5. 探针：仅管理员（普通用户 403，不触达上游） */
  r = await fetch(base + '/api/yting/probe', { headers: ah(user) });
  assert.equal(r.status, 403);
  assert.equal(await r.text(), '只有管理员可以诊断云听接口');

  /* 6. 未知 name 管理员同样 404 */
  r = await fetch(base + '/api/yting/nope', { headers: ah(user) });
  assert.equal(r.status, 404);

  /* 7. progress：初始为空；写入只接受 yting:<数字>；按用户隔离 */
  r = await fetch(base + '/api/yting/progress', { headers: ah(admin) });
  assert.equal(r.status, 200);
  assert.deepStrictEqual(await r.json(), { items: {} });
  r = await fetch(base + '/api/yting/progress', {
    method: 'POST', headers: ah(admin),
    body: JSON.stringify({ items: { 'yting:1516832': { p: 42, d: 120, done: false, t: 5000 }, 'xmly:100': { p: 1, t: 1 }, 'bad-id': { p: 1, t: 1 } } })
  });
  assert.equal(r.status, 200);
  assert.deepStrictEqual(await r.json(), { ok: true, count: 1 });
  let out = await (await fetch(base + '/api/yting/progress', { headers: ah(admin) })).json();
  assert.strictEqual(out.items['yting:1516832'].p, 42);
  assert.strictEqual(out.items['xmly:100'], undefined, '非 yting 键被忽略');
  /* 喜马拉雅进度库不受影响 */
  out = await (await fetch(base + '/api/xmly/progress', { headers: ah(admin) })).json();
  assert.deepStrictEqual(out.items, {});

  /* 单条写入：旧时间戳不覆盖；非法 id / 负进度 400 */
  r = await fetch(base + '/api/yting/progress', {
    method: 'POST', headers: ah(admin), body: JSON.stringify({ id: 'yting:1516832', p: 5, d: 120, t: 1000 })
  });
  assert.equal(r.status, 200);
  out = await (await fetch(base + '/api/yting/progress', { headers: ah(admin) })).json();
  assert.strictEqual(out.items['yting:1516832'].p, 42, '旧时间戳不覆盖');
  r = await fetch(base + '/api/yting/progress', {
    method: 'POST', headers: ah(admin), body: JSON.stringify({ id: 'xmly:100', p: 1 })
  });
  assert.equal(r.status, 400);
  assert.equal(await r.text(), '声音 id 不合法');
  r = await fetch(base + '/api/yting/progress', {
    method: 'POST', headers: ah(admin), body: JSON.stringify({ id: 'yting:1516833', p: -5 })
  });
  assert.equal(r.status, 400);
  assert.equal(await r.text(), 'bad progress');

  /* 用户隔离 */
  out = await (await fetch(base + '/api/yting/progress', { headers: ah(user) })).json();
  assert.deepStrictEqual(out.items, {});

  /* 8. 写入限流：1 秒内最多 10 次，并发 18 次必有 429 */
  const burst = await Promise.all(Array.from({ length: 18 }, function (_, i) {
    return fetch(base + '/api/yting/progress', {
      method: 'POST', headers: ah(admin),
      body: JSON.stringify({ id: 'yting:' + (200 + i), p: 1, d: 10, t: 9000 + i })
    });
  }));
  const codes = burst.map(function (x) { return x.status; });
  assert.ok(codes.some(function (c) { return c === 429; }), '超限应返回 429，实际：' + codes.join(','));
  assert.ok(codes.some(function (c) { return c === 200; }), '限额内应成功');
});
