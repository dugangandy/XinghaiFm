/* /api/libs 的音乐库标记（musicRank）回归：
   前端拿不到资源库路径，普通用户能不能用「精选」（本地音乐）全靠这个标记。
   跑法：node --test test/lib-music-rank.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const DB = require('../db');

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
  }());
}

test('/api/libs 下发 musicRank：音乐库有标记，普通库为 0，共享副本继承源库', async function (t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-lib-rank-'));
  const dbFile = path.join(dir, 'fm.db');
  const authFile = path.join(dir, '.auth.json');
  const musicDir = path.join(dir, 'Music');
  const bookDir = path.join(dir, 'Books');
  fs.mkdirSync(musicDir, { recursive: true });
  fs.mkdirSync(bookDir, { recursive: true });

  const db = DB.open(dbFile);
  DB.ensureSchema(db);
  const mk = function (name, role) {
    const pw = DB.makePassword('pw-' + name);
    DB.addUser(db, { username: name, role: role, algo: pw.algo, iterations: pw.iterations, salt: pw.salt, hash: pw.hash });
  };
  mk('admin1', 'admin');
  mk('user1', 'user');
  const adminId = DB.findUser(db, 'admin1').id;
  const userId = DB.findUser(db, 'user1').id;
  /* 管理员名下两个库：末级目录叫 Music 的音乐库，和别的目录的有声书库 */
  DB.replaceLibs(db, adminId, [
    { id: 'lib_music', name: '我的音乐', path: musicDir },
    { id: 'lib_book', name: '有声书库', path: bookDir }
  ], 'lib_music');
  /* 只把音乐库共享给普通用户：普通用户拿不到有声书库 */
  DB.setLibShare(db, 'lib_music', false, [userId]);
  DB.syncUserSharedLibs(db, userId);
  db.close();

  const port = await freePort();
  const proc = spawn(process.execPath, [path.join(ROOT, 'tools', 'serve.js'), String(port), '--host', '127.0.0.1'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { FM_DATA_FILE: dbFile, FM_AUTH_FILE: authFile }),
    stdio: 'ignore'
  });
  const base = 'http://127.0.0.1:' + port;
  t.after(async function () {
    if (proc && !proc.killed) proc.kill();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  });

  try {
    await waitReady(base);
    async function login(name) {
      const r = await fetch(base + '/api/login', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: name, password: 'pw-' + name })
      });
      assert.equal(r.status, 200, '登录应成功：' + name);
      return (await r.json()).token;
    }
    async function libsOf(token) {
      const r = await fetch(base + '/api/libs', { headers: { authorization: 'Bearer ' + token } });
      assert.equal(r.status, 200);
      return (await r.json()).libs;
    }

    const adminToken = await login('admin1');
    const userToken = await login('user1');

    const adminLibs = await libsOf(adminToken);
    const music = adminLibs.filter(function (l) { return l.id === 'lib_music'; })[0];
    const book = adminLibs.filter(function (l) { return l.id === 'lib_book'; })[0];
    assert.ok(music, '管理员应能看到音乐库');
    assert.ok(book, '管理员应能看到有声书库');
    assert.ok(music.musicRank > 0, '音乐库应有 musicRank，实际 ' + music.musicRank);
    assert.equal(book.musicRank, 0, '有声书库 musicRank 应为 0');
    /* 不下发真实路径（安全），前端只能靠 musicRank 认音乐库 */
    assert.equal(music.path, undefined, '库列表不应下发 path');

    const userLibs = await libsOf(userToken);
    const shared = userLibs.filter(function (l) { return l.shared_id || l.shared; })[0];
    assert.ok(shared, '普通用户应看到共享来的只读副本');
    assert.ok(shared.musicRank > 0, '共享副本应继承源库的音乐库标记，实际 ' + shared.musicRank);
    /* 共享副本只有音乐库：前端据此显示「精选」页签 */
    const userHasMusic = userLibs.some(function (l) { return l.musicRank > 0; });
    assert.equal(userHasMusic, true, '普通用户应能认出音乐库');
  } finally {
    if (proc && !proc.killed) proc.kill();
  }
});
