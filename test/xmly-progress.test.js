/* 喜马拉雅有声书本地进度（user_progress，lib_root='xmly'）：
   1) DB helper：按用户/库隔离、时间戳防旧写回、删除墓碑；
   2) HTTP 路由 GET/POST /api/xmly/progress：鉴权、参数校验、按用户隔离、写入限流。
   跑法：node --test test/xmly-progress.test.js */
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
const XKEY = DB.libRootKey('xmly');

function fresh() {
  const db = DB.open(':memory:');
  DB.ensureSchema(db);
  return db;
}
function mkUser(db, name, role) {
  /* 用默认迭代轮数：serve 登录时会自动升级低轮数密码（并让刚签发的旧 token 作废） */
  const pw = DB.makePassword('pw-' + name);
  return DB.addUser(db, { username: name, role: role || 'user', algo: pw.algo, iterations: pw.iterations, salt: pw.salt, hash: pw.hash });
}

test('DB 进度 helper：lib_root=xmly 与本地库隔离、按用户隔离、字段归一化', function () {
  const db = fresh();
  const u1 = mkUser(db, 'u1');
  const u2 = mkUser(db, 'u2');
  assert.strictEqual(XKEY, 'xmly', 'xmly 不是绝对路径，键即 xmly');

  DB.userProgressWrite(db, u1.id, XKEY, {
    'xmly:100': { p: 30.5, d: 120, done: false, t: 1000 },
    'xmly:200': { p: 120, d: 120, done: true, t: 2000 }
  });
  const m1 = DB.userProgressMap(db, u1.id, XKEY);
  assert.deepStrictEqual(Object.keys(m1).sort(), ['xmly:100', 'xmly:200']);
  assert.deepStrictEqual(m1['xmly:100'], { p: 30.5, d: 120, done: false, t: 1000 });
  assert.strictEqual(m1['xmly:200'].done, true);

  /* 其他库、其他用户互不可见 */
  DB.userProgressWrite(db, u1.id, DB.libRootKey('/media/libA'), { 'xmly:100': { p: 99, d: 120, done: true, t: 3000 } });
  assert.strictEqual(DB.userProgressMap(db, u1.id, XKEY)['xmly:100'].p, 30.5);
  assert.strictEqual(DB.userProgressMap(db, u2.id, XKEY)['xmly:100'], undefined);
  assert.strictEqual(DB.userProgressMap(db, '', XKEY)['xmly:100'], undefined);

  /* 非法补丁不抛错 */
  assert.strictEqual(DB.userProgressWrite(db, u1.id, XKEY, null), 0);
  assert.strictEqual(DB.userProgressWrite(db, '', XKEY, { 'xmly:1': { p: 1, t: 1 } }), 0);
  /* 空字符串 / 空 id 跳过 */
  DB.userProgressWrite(db, u1.id, XKEY, { '': { p: 1, t: 1 } });
  db.close();
});

test('DB 进度 helper：时间戳防旧写回，同时间戳允许覆盖', function () {
  const db = fresh();
  const u = mkUser(db, 'u1');
  DB.userProgressWrite(db, u.id, XKEY, { 'xmly:100': { p: 50, d: 100, done: false, t: 2000 } });
  /* 旧写入被挡 */
  DB.userProgressWrite(db, u.id, XKEY, { 'xmly:100': { p: 10, d: 100, done: false, t: 1500 } });
  assert.strictEqual(DB.userProgressMap(db, u.id, XKEY)['xmly:100'].p, 50);
  /* 新写入生效 */
  DB.userProgressWrite(db, u.id, XKEY, { 'xmly:100': { p: 80, d: 100, done: true, t: 3000 } });
  const rec = DB.userProgressMap(db, u.id, XKEY)['xmly:100'];
  assert.strictEqual(rec.p, 80);
  assert.strictEqual(rec.done, true);
  /* 同时间戳（如同一毫秒的听完标记）允许 */
  DB.userProgressWrite(db, u.id, XKEY, { 'xmly:100': { p: 100, d: 100, done: true, t: 3000 } });
  assert.strictEqual(DB.userProgressMap(db, u.id, XKEY)['xmly:100'].p, 100);
  db.close();
});

test('DB 进度 helper：删除墓碑隐藏记录、挡住旧进度、更新的进度可恢复', function () {
  const db = fresh();
  const u = mkUser(db, 'u1');
  DB.userProgressWrite(db, u.id, XKEY, { 'xmly:100': { p: 20, d: 100, done: false, t: 2000 } });
  DB.userProgressWrite(db, u.id, XKEY, { 'xmly:100': { del: true, t: 5000 } });
  assert.strictEqual(DB.userProgressMap(db, u.id, XKEY)['xmly:100'], undefined, '墓碑不出现在进度里');
  const del = DB.userProgressDeleted(db, u.id, XKEY);
  assert.strictEqual(del['xmly:100'], 5000);
  /* 旧于墓碑的进度不能把记录写回来 */
  DB.userProgressWrite(db, u.id, XKEY, { 'xmly:100': { p: 30, d: 100, done: false, t: 4000 } });
  assert.strictEqual(DB.userProgressMap(db, u.id, XKEY)['xmly:100'], undefined);
  /* 晚于墓碑的新进度恢复记录 */
  DB.userProgressWrite(db, u.id, XKEY, { 'xmly:100': { p: 60, d: 100, done: false, t: 6000 } });
  assert.strictEqual(DB.userProgressMap(db, u.id, XKEY)['xmly:100'].p, 60);
  assert.strictEqual(DB.userProgressDeleted(db, u.id, XKEY)['xmly:100'], undefined);
  db.close();
});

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

test('/api/xmly/progress：鉴权、校验、按用户隔离与写入限流；喜马拉雅凭据缺失不回 401', async function (t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-xmly-progress-'));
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

  /* 1. 未登录拒绝 */
  assert.equal((await fetch(base + '/api/xmly/progress')).status, 401);
  /* 2. 初始为空 */
  let r = await fetch(base + '/api/xmly/progress', { headers: ah(admin) });
  assert.equal(r.status, 200);
  assert.deepStrictEqual(await r.json(), { items: {} });

  /* 3. 批量写入 + 读取 */
  r = await fetch(base + '/api/xmly/progress', {
    method: 'POST', headers: ah(admin),
    body: JSON.stringify({ items: { 'xmly:100': { p: 42, d: 120, done: false, t: 5000 }, 'bad-id': { p: 1, t: 1 } } })
  });
  assert.equal(r.status, 200);
  assert.deepStrictEqual(await r.json(), { ok: true, count: 1 });
  r = await fetch(base + '/api/xmly/progress', { headers: ah(admin) });
  let out = await r.json();
  assert.strictEqual(out.items['xmly:100'].p, 42);
  assert.strictEqual(out.items['xmly:100'].d, 120);

  /* 4. 单条写入：旧时间戳不覆盖，非法 id 400 */
  r = await fetch(base + '/api/xmly/progress', {
    method: 'POST', headers: ah(admin),
    body: JSON.stringify({ id: 'xmly:100', p: 5, d: 120, t: 1000 })
  });
  assert.equal(r.status, 200);
  out = await (await fetch(base + '/api/xmly/progress', { headers: ah(admin) })).json();
  assert.strictEqual(out.items['xmly:100'].p, 42, '旧时间戳不覆盖');
  r = await fetch(base + '/api/xmly/progress', {
    method: 'POST', headers: ah(admin), body: JSON.stringify({ id: 'not-valid', p: 1 })
  });
  assert.equal(r.status, 400);
  r = await fetch(base + '/api/xmly/progress', {
    method: 'POST', headers: ah(admin), body: JSON.stringify({ id: 'xmly:101', p: -5 })
  });
  assert.equal(r.status, 400);

  /* 5. 用户隔离：普通用户看不到管理员的进度 */
  out = await (await fetch(base + '/api/xmly/progress', { headers: ah(user) })).json();
  assert.deepStrictEqual(out.items, {});

  /* 6. 写入限流：1 秒内最多 10 次，并发打 18 次必有 429 */
  const burst = await Promise.all(Array.from({ length: 18 }, function (_, i) {
    return fetch(base + '/api/xmly/progress', {
      method: 'POST', headers: ah(admin),
      body: JSON.stringify({ id: 'xmly:' + (200 + i), p: 1, d: 10, t: 9000 + i })
    });
  }));
  const codes = burst.map(x => x.status);
  assert.ok(codes.some(c => c === 429), '超限应返回 429，实际：' + codes.join(','));
  assert.ok(codes.some(c => c === 200), '限额内应成功');

  /* 7. 未登录喜马拉雅时的凭据错误不能回 401：前端 apiFetch 会把 401 当成星海 FM 会话失效跳登录页。
        返回 403 + x-xmly-code，前端据此显示「请先登录喜马拉雅」/打开喜马拉雅登录弹窗。 */
  r = await fetch(base + '/api/xmly/profile', { headers: ah(admin) });
  assert.equal(r.status, 403, '未登录喜马拉雅应 403 而不是 401');
  assert.equal(r.headers.get('x-xmly-code'), 'login_required');
  assert.match(await r.text(), /喜马拉雅/);
  r = await fetch(base + '/api/xmly/history/sync', {
    method: 'POST', headers: ah(admin),
    body: JSON.stringify({ trackId: '100', albumId: '9', position: 10, duration: 100 })
  });
  assert.equal(r.status, 403, '播放中同步收听历史也不能回 401');
  assert.equal(r.headers.get('x-xmly-code'), 'login_required');
});

test('/api/xmly 权限：登录/退出仅管理员，领取听时全站已登录用户可用', async function (t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-xmly-role-'));
  const dbFile = path.join(dir, 'fm.db');
  const authFile = path.join(dir, '.auth.json');
  const db = DB.open(dbFile);
  DB.ensureSchema(db);
  mkUser(db, 'admin2', 'admin');
  mkUser(db, 'user2', 'user');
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
  const admin = await login('admin2');
  const user = await login('user2');
  const ah = function (tok) { return { authorization: 'Bearer ' + tok, 'content-type': 'application/json' }; };

  /* 1. 登录 / 退出仍限管理员 */
  let r = await fetch(base + '/api/xmly/login/import', {
    method: 'POST', headers: ah(user), body: JSON.stringify({ credential: 'x' })
  });
  assert.equal(r.status, 403, '普通用户不能登录喜马拉雅');
  r = await fetch(base + '/api/xmly/logout', { method: 'POST', headers: ah(user) });
  assert.equal(r.status, 403, '普通用户不能退出喜马拉雅');

  /* 2. 领取听时不再限管理员：普通用户能走到业务逻辑（未登录喜马拉雅时回 403 login_required，
        而不是权限文案「只有管理员可以领取听时」） */
  r = await fetch(base + '/api/xmly/claim', { method: 'POST', headers: ah(user) });
  const body = await r.text();
  assert.notEqual(body, '只有管理员可以领取听时', '普通用户不应再被权限挡在 claim 之外');
  assert.equal(r.headers.get('x-xmly-code'), 'login_required', '403 应来自喜马拉雅未登录而非权限');

  /* 3. 管理员同样可领取（权限层不误伤） */
  r = await fetch(base + '/api/xmly/claim', { method: 'POST', headers: ah(admin) });
  assert.notEqual(await r.text(), '只有管理员可以领取听时');
});
