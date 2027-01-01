/* 登录页回归：CSP 内联脚本哈希、错误回显转义、退出登录清本机记住密码的跳转。
   跑法：node --test test/login-page.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const DB = require('../db');

const ROOT = path.resolve(__dirname, '..');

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

test('登录页：CSP 哈希匹配内联脚本，错误回显转义，退出登录带 out=1', async function (t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-login-'));
  const dbFile = path.join(dir, 'fm.db');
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
      FM_AUTH_FILE: path.join(dir, '.auth.json')
    }),
    stdio: 'ignore'
  });
  const base = 'http://127.0.0.1:' + port;
  t.after(function () {
    if (proc && !proc.killed) proc.kill();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  });
  await waitReady(base);

  const r = await fetch(base + '/__auth');
  assert.equal(r.status, 200);
  const html = await r.text();
  const csp = r.headers.get('content-security-policy') || '';
  const m = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, '登录页应包含内联脚本');
  assert.doesNotThrow(function () { new Function(m[1]); }, '内联脚本语法必须合法');
  const hash = crypto.createHash('sha256').update(m[1]).digest('base64');
  assert.ok(csp.indexOf("'sha256-" + hash + "'") >= 0, 'CSP 应放行登录页脚本的 sha256 哈希');
  const scriptSrc = (csp.split(';').find(function (s) { return /script-src/.test(s); }) || '').trim();
  assert.ok(scriptSrc.indexOf('unsafe-inline') < 0, 'script-src 不应放行 unsafe-inline');
  assert.match(html, /<meta name="viewport"/, '移动端需要 viewport');
  assert.match(html, /id="rm"[^>]*>记住密码/, '应提供记住密码勾选');

  /* 错误登录：用户名原样回显但必须转义，错误提示在页面内 */
  const bad = '<b>"x';
  const post = await fetch(base + '/__auth', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ user: bad, pw: 'wrong-password', next: '/' }).toString()
  });
  assert.equal(post.status, 401);
  const errHtml = await post.text();
  assert.ok(errHtml.indexOf('用户名或密码不正确') >= 0);
  assert.ok(errHtml.indexOf(bad) < 0, '用户名必须经过 HTML 转义');
  assert.ok(errHtml.indexOf('value="&lt;b&gt;&quot;x"') >= 0, '错误页应回填转义后的用户名');

  /* 退出登录：清 cookie 后跳带 out=1 的登录页（前端据此清掉本机记住的密码） */
  const out = await fetch(base + '/__auth/logout', { redirect: 'manual' });
  assert.equal(out.status, 302);
  assert.equal(out.headers.get('location'), '/__auth?out=1');
});
