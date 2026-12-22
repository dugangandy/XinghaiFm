/* /api/sub/* 与 /api/subs/config 的 HTTP 层回归：鉴权、库隔离、路径穿越、
   GBK→UTF-8、字幕不进扫描结果、票据 scope、未配置 Assrt 时优雅降级。
   跑法：node --test test/subs-route.test.js */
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
const ASSUBS = require('../tools/subs');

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

test('/api/sub/*：鉴权 / 发现 / 编码 / 穿越 / 配置 / 票据', async function (t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-subs-route-'));
  const dbFile = path.join(dir, 'fm.db');
  const authFile = path.join(dir, '.auth.json');
  const libDir = path.join(dir, 'media');
  fs.mkdirSync(libDir);
  fs.writeFileSync(path.join(libDir, 'Movie.one.mp4'), Buffer.from('fake-video'));
  fs.writeFileSync(path.join(libDir, 'Movie.one.zh.srt'), Buffer.from([0xC4, 0xE3, 0xBA, 0xC3, 0xD7, 0xD6, 0xC4, 0xBB])); // GBK: 你好字幕
  fs.writeFileSync(path.join(libDir, 'Movie.one.en.srt'), '1\n00:00:01,000 --> 00:00:02,000\nHello\n', 'utf8');
  fs.writeFileSync(path.join(libDir, 'Other.srt'), '1\n00:00:01,000 --> 00:00:02,000\nx\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'outside.srt'), 'secret', 'utf8');

  const db = DB.open(dbFile);
  DB.ensureSchema(db);
  const mk = function (name, role) {
    const pw = DB.makePassword('pw-' + name);
    return DB.addUser(db, { username: name, role: role, algo: pw.algo, iterations: pw.iterations, salt: pw.salt, hash: pw.hash });
  };
  const admin = mk('admin1', 'admin');
  mk('user1', 'user');
  DB.replaceLibs(db, admin.id, [{ id: 'l1', name: '电影', path: libDir, type: 'local' }], 'l1');
  db.close();

  const port = await freePort();
  const proc = spawn(process.execPath, [path.join(ROOT, 'tools', 'serve.js'), String(port), '--host', '127.0.0.1'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { FM_DATA_FILE: dbFile, FM_AUTH_FILE: authFile }),
    stdio: 'ignore'
  });
  const base = 'http://127.0.0.1:' + port;
  let noAuthProc = null;

  t.after(async function () {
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
  const adminToken = await login('admin1');
  const userToken = await login('user1');
  const auth = function (token) { return { authorization: 'Bearer ' + token }; };

  try {
    /* 1. 鉴权 */
    assert.equal((await fetch(base + '/api/sub/list?libId=l1&rel=Movie.one.mp4')).status, 401);
    assert.equal((await fetch(base + '/api/sub/auto', { method: 'POST', body: '{}' })).status, 401);

    /* 2. 同名发现 + 语言标签 + 未配置 Assrt */
    let r = await fetch(base + '/api/sub/list?libId=l1&rel=' + encodeURIComponent('Movie.one.mp4'), { headers: auth(adminToken) });
    assert.equal(r.status, 200);
    let out = await r.json();
    const names = out.subs.map(function (s) { return s.name; }).sort();
    assert.deepEqual(names, ['Movie.one.en.srt', 'Movie.one.zh.srt']);
    assert.equal(out.configured, false);
    const zh = out.subs.find(function (s) { return s.name === 'Movie.one.zh.srt'; });
    assert.equal(zh.lang, 'zh');
    assert.equal(zh.label, '中文');

    /* 3. 库隔离：没这个库的用户拿不到 */
    r = await fetch(base + '/api/sub/list?libId=l1&rel=' + encodeURIComponent('Movie.one.mp4'), { headers: auth(userToken) });
    assert.equal(r.status, 404);

    /* 4. 字幕文件：GBK 转 UTF-8 后下发 */
    r = await fetch(base + '/api/sub/file?libId=l1&rel=' + encodeURIComponent('Movie.one.zh.srt'), { headers: auth(adminToken) });
    assert.equal(r.status, 200);
    assert.ok(String(r.headers.get('content-type')).indexOf('charset=utf-8') >= 0);
    assert.equal(await r.text(), '你好字幕');

    /* 5. 路径穿越 / 非字幕扩展名被拒 */
    for (const bad of ['../outside.srt', '..%2Foutside.srt', '%2Fetc%2Fpasswd', 'a%5C..%5Coutside.srt']) {
      r = await fetch(base + '/api/sub/file?libId=l1&rel=' + bad, { headers: auth(adminToken) });
      assert.ok(r.status === 400 || r.status === 404, bad + ' 应被拒绝，实际 ' + r.status);
    }
    r = await fetch(base + '/api/sub/file?libId=l1&rel=' + encodeURIComponent('Movie.one.mp4'), { headers: auth(adminToken) });
    assert.equal(r.status, 404, '非字幕扩展名不应下发');

    /* 6. 扫描结果里不能出现字幕文件 */
    r = await fetch(base + '/api/scan?libId=l1&refresh=1', { headers: auth(adminToken) });
    assert.equal(r.status, 200);
    const scanText = await r.text();
    assert.ok(scanText.indexOf('Movie.one.mp4') >= 0);
    assert.equal(scanText.indexOf('.srt'), -1, '字幕文件不应混进扫描列表');

    /* 7. 未配置 Assrt 时自动下载优雅返回失败，不 5xx */
    r = await fetch(base + '/api/sub/auto?libId=l1', {
      method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, auth(adminToken)),
      body: JSON.stringify({ rel: 'Movie.one.mp4', langs: ['zh-Hans'] })
    });
    assert.equal(r.status, 200);
    out = await r.json();
    assert.equal(out.ok, false);
    assert.equal(out.code, 'ASSRT_UNCONFIGURED');

    /* 7b. 清除字幕缓存：只清当前影片，鉴权与路径校验齐全 */
    assert.equal((await fetch(base + '/api/sub/cache/clear', { method: 'POST', body: '{}' })).status, 401);
    const subsDir = path.join(dir, 'subs');
    await ASSUBS.putCached(subsDir, 'l1', 'Movie.one.mp4', { provider: 'assrt', providerId: '1', name: 'm.zh.srt', ext: 'srt', lang: 'zh-Hans', text: '中' });
    await ASSUBS.putCached(subsDir, 'l1', 'Movie.one.mp4', { provider: 'assrt', providerId: '1', name: 'm.en.srt', ext: 'srt', lang: 'en', text: 'en' });
    await ASSUBS.putCached(subsDir, 'l1', 'Other.mp4', { provider: 'assrt', providerId: '2', name: 'o.zh.srt', ext: 'srt', lang: 'zh-Hans', text: '别动我' });
    r = await fetch(base + '/api/sub/cache/clear?libId=l1', {
      method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, auth(adminToken)),
      body: JSON.stringify({ rel: 'Movie.one.mp4' })
    });
    assert.equal(r.status, 200);
    out = await r.json();
    assert.equal(out.ok, true);
    assert.equal(out.cleared, 2);
    assert.deepEqual(await ASSUBS.listCached(subsDir, 'l1', 'Movie.one.mp4'), []);
    assert.equal((await ASSUBS.listCached(subsDir, 'l1', 'Other.mp4')).length, 1, '其他影片的缓存不能被清');
    r = await fetch(base + '/api/sub/cache/clear?libId=l1', {
      method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, auth(adminToken)),
      body: JSON.stringify({ rel: '../outside.srt' })
    });
    assert.equal(r.status, 400, '路径穿越应被拒绝');

    /* 8. 字幕源配置：仅管理员、不回显 token、可清空 */
    assert.equal((await fetch(base + '/api/subs/config', { headers: auth(userToken) })).status, 403);
    assert.equal((await fetch(base + '/api/subs/config')).status, 401);
    r = await fetch(base + '/api/subs/config', { headers: auth(adminToken) });
    assert.deepEqual(await r.json(), { configured: false, provider: 'assrt' });
    r = await fetch(base + '/api/subs/config', {
      method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, auth(adminToken)),
      body: JSON.stringify({ token: 'tok-route-secret' })
    });
    assert.equal(r.status, 200);
    out = await r.json();
    assert.equal(out.configured, true);
    assert.equal(JSON.stringify(out).indexOf('tok-route-secret'), -1);
    r = await fetch(base + '/api/subs/config', { headers: auth(adminToken) });
    const cfgText = await r.text();
    assert.ok(cfgText.indexOf('tok-route-secret') < 0, 'GET 不能回显明文 token');
    assert.equal(JSON.parse(cfgText).configured, true);
    r = await fetch(base + '/api/subs/config', {
      method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, auth(adminToken)),
      body: JSON.stringify({ token: '' })
    });
    assert.equal((await r.json()).configured, false);

    /* 9. 票据 scope=sub：不带头也能拉字幕 */
    r = await fetch(base + '/api/ticket?scope=sub&libId=l1', { headers: auth(adminToken) });
    out = await r.json();
    assert.ok(out.t, '应签发 sub 票据');
    r = await fetch(base + '/api/sub/file?libId=l1&rel=' + encodeURIComponent('Movie.one.en.srt') + '&t=' + encodeURIComponent(out.t));
    assert.equal(r.status, 200);
    assert.ok((await r.text()).indexOf('Hello') >= 0);

    /* 10. --no-auth：配置接口关闭，本地字幕发现照常可用 */
    const port2 = await freePort();
    noAuthProc = spawn(process.execPath, [path.join(ROOT, 'tools', 'serve.js'), String(port2), '--host', '127.0.0.1', '--no-auth'], {
      cwd: ROOT,
      env: Object.assign({}, process.env, { FM_DATA_FILE: dbFile, FM_AUTH_FILE: authFile }),
      stdio: 'ignore'
    });
    const base2 = 'http://127.0.0.1:' + port2;
    await waitReady(base2);
    r = await fetch(base2 + '/api/subs/config');
    assert.equal(r.status, 403);
    r = await fetch(base2 + '/api/sub/list?libId=l1&rel=' + encodeURIComponent('Movie.one.mp4'));
    assert.equal(r.status, 200);
    assert.equal((await r.json()).subs.length, 2);
  } finally {
    if (proc && !proc.killed) proc.kill();
    if (noAuthProc && !noAuthProc.killed) noAuthProc.kill();
  }
});
