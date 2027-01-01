/* 微信小程序「业务域名」校验文件的路由回归：
   根路径 /xxx.txt 必须免登录返回 200 纯文本（小程序后台校验时没有 Cookie），
   缺失的 404、非 GET 的 405，且不能成为绕过登录的口子（其它路径仍 302 去 /__auth）。
   跑法：node --test test/wx-verify.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const DB = require('../db');
const { wxVerifyName } = require('../tools/safe');

const ROOT = path.resolve(__dirname, '..');

test('wxVerifyName：只认根路径下的单层 *.txt', () => {
  assert.equal(wxVerifyName('/MP_verify_abc123.txt'), 'MP_verify_abc123.txt');
  assert.equal(wxVerifyName('/a_b-c.txt'), 'a_b-c.txt');
  ['/wx-verify/MP_verify_a.txt', '/MP_verify_a.txt/x', '/', '/.txt', '/.hidden.txt',
    '/a..b.txt', '/a.TXT', '/sub/x.txt', '/x.txt.bak', '', null].forEach(function (bad) {
    assert.equal(wxVerifyName(bad), '', String(bad) + ' 应被拒');
  });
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

test('校验文件免登录可取，其它请求仍被登录闸门拦住', async function (t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-wxverify-'));
  const dbFile = path.join(dir, 'fm.db');
  const vdir = path.join(dir, 'wx-verify');
  fs.mkdirSync(vdir);
  const name = 'MP_verify_test1234567890';
  fs.writeFileSync(path.join(vdir, name + '.txt'), 'abc123verify');
  fs.writeFileSync(path.join(vdir, 'private.md'), 'no');

  const db = DB.open(dbFile);
  DB.ensureSchema(db);
  const pw = DB.makePassword('pw-admin');
  DB.addUser(db, { username: 'admin', role: 'admin', algo: pw.algo, iterations: pw.iterations, salt: pw.salt, hash: pw.hash });
  db.close();

  const port = await freePort();
  const proc = spawn(process.execPath, [path.join(ROOT, 'tools', 'serve.js'), String(port), '--host', '127.0.0.1'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      FM_DATA_FILE: dbFile,
      FM_AUTH_FILE: path.join(dir, '.auth.json'),
      FM_WX_VERIFY_DIR: vdir
    }),
    stdio: 'ignore'
  });
  const base = 'http://127.0.0.1:' + port;
  t.after(function () {
    if (proc && !proc.killed) proc.kill();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  });
  await waitReady(base);

  const r = await fetch(base + '/' + name + '.txt');
  assert.equal(r.status, 200, '根路径校验文件应免登录返回 200');
  assert.match(r.headers.get('content-type') || '', /text\/plain/);
  assert.equal(await r.text(), 'abc123verify');

  assert.equal((await fetch(base + '/MP_verify_missing.txt')).status, 404, '不存在的校验文件应 404');
  assert.equal((await fetch(base + '/' + name + '.txt', { method: 'POST' })).status, 405, '非 GET 应 405');

  const priv = await fetch(base + '/wx-verify/private.md', { redirect: 'manual' });
  assert.equal(priv.status, 302, '校验目录里的非 txt 文件不能被免登录读到');
  const home = await fetch(base + '/', { redirect: 'manual' });
  assert.equal(home.status, 302, '首页仍需登录');
  assert.match(home.headers.get('location') || '', /^\/__auth\?next=/);
});
