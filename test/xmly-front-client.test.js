/* 喜马拉雅前端数据层 js/xmly.js 单测（vm 沙箱 + 桩）：
   双通道（桌面 IPC / 网页 HTTP）与错误码、缓存 key 与策略、buildTrack、
   本地偏好/搜索历史/最近收听上限、进度加载与防旧写回/合并落盘/失败重放、下载三端分支。
   跑法：node --test test/xmly-front-client.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'js/xmly.js'), 'utf8');
const tick = (ms = 10) => new Promise(r => setTimeout(r, ms));

function jsonRes(obj, status, code) {
  return {
    ok: (status || 200) < 400,
    status: status || 200,
    headers: { get(k) { const n = String(k).toLowerCase(); return (n === 'x-xmly-code' || n === 'x-yting-code') ? (code || null) : null; } },
    json() { return Promise.resolve(obj); },
    text() { return Promise.resolve(typeof obj === 'string' ? obj : JSON.stringify(obj)); }
  };
}

function load(opts) {
  const o = opts || {};
  const storeData = {};
  const httpCalls = [];
  const ipcCalls = [];
  const ocacheKeys = [];
  const signed = [];
  const anchors = [];
  let cleared = 0;
  const FM = {
    store: {
      read(k, d) { return Object.prototype.hasOwnProperty.call(storeData, k) ? storeData[k] : d; },
      write(k, v) { storeData[k] = v; },
      touch() {}
    },
    ocache: {
      lookup(key, fn, opt) { ocacheKeys.push({ key: key, opt: opt || {} }); return Promise.resolve().then(fn); },
      clear() { cleared++; return Promise.resolve(); }
    },
    fs: {
      remote: false,
      apiFetch(url, init) {
        const rec = { url: String(url), method: (init && init.method) || 'GET', body: init && init.body };
        httpCalls.push(rec);
        return Promise.resolve().then(() => (o.handler ? o.handler(rec, httpCalls.length - 1) : jsonRes({ ok: true, url: rec.url })));
      },
      signedUrl(p) { signed.push(p); return Promise.resolve('http://127.0.0.1/signed' + p); }
    }
  };
  const win = { FM: FM, fmNative: o.fmNative || null, fmAndroid: o.fmAndroid || null };
  win.window = win;
  /* 假定时器：便于验证 1500ms 合并落盘，也不拖慢测试进程 */
  const timers = new Map();
  let tid = 1;
  const sandbox = {
    FM: FM, window: win, URLSearchParams: URLSearchParams, URL: URL,
    document: {
      createElement(tag) {
        const a = { tag: tag, href: '', download: '', style: {}, clicked: false, removed: false, click() { this.clicked = true; }, remove() { this.removed = true; } };
        anchors.push(a);
        return a;
      },
      body: { appendChild() {} }
    },
    setTimeout(fn, ms) { const id = tid++; timers.set(id, { fn: fn, ms: ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    Promise: Promise, Date: Date, Math: Math, Number: Number, String: String,
    Object: Object, Array: Array, JSON: JSON, Error: Error, console: console
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(SRC, sandbox, { filename: 'xmly.js' });
  return {
    X: FM.xmly, FM: FM, win: win, storeData: storeData, httpCalls: httpCalls, ipcCalls: ipcCalls,
    ocacheKeys: ocacheKeys, signed: signed, anchors: anchors, timers: timers,
    cleared: () => cleared,
    setHandler(fn) { o.handler = fn; },
    runTimers() { const list = Array.from(timers.entries()); timers.clear(); list.forEach(function (x) { x[1].fn(); }); }
  };
}

test('双通道：网页走 HTTP，桌面走 IPC，错误保留 status/code/message', async () => {
  const env = load();
  const r = await env.X.status();
  assert.strictEqual(r.ok, true);
  assert.strictEqual(env.httpCalls[0].url, '/api/xmly/status');
  assert.strictEqual(env.httpCalls[0].method, 'GET');

  /* 参数序列化：GET 拼查询串并跳过空值；POST 发 JSON body */
  await env.X.home({ pageId: 2 });
  assert.strictEqual(env.httpCalls[1].url, '/api/xmly/home?pageId=2');
  await env.X.album('xmly:123');
  assert.strictEqual(env.httpCalls[2].url, '/api/xmly/album?albumId=123');
  await env.X.subscribe(55, true);
  assert.strictEqual(env.httpCalls[3].url, '/api/xmly/subscribe');
  assert.strictEqual(env.httpCalls[3].method, 'POST');
  assert.deepStrictEqual(JSON.parse(env.httpCalls[3].body), { albumId: '55', on: true });

  /* HTTP 错误：纯文本消息 + x-xmly-code 头 */
  env.setHandler(() => jsonRes('登录已失效，请管理员重新登录', 401, 'login_expired'));
  await assert.rejects(env.X.profile(), function (e) {
    return e.status === 401 && e.code === 'login_expired' && e.message === '登录已失效，请管理员重新登录';
  });

  /* 桌面 IPC */
  env.win.fmNative = {
    isDesktop: true,
    xmly(name, params) {
      env.ipcCalls.push({ name: name, params: params });
      if (name === 'search') return Promise.resolve({ ok: false, error: '关键词太短', status: 400, code: 'invalid_search' });
      return Promise.resolve({ ok: true, data: { from: 'ipc', name: name } });
    }
  };
  const before = env.httpCalls.length;
  const ipcRes = await env.X.status();
  assert.strictEqual(ipcRes.from, 'ipc');
  assert.strictEqual(env.httpCalls.length, before, '桌面本地不发起 HTTP');
  assert.strictEqual(env.ipcCalls[0].name, 'status');
  await assert.rejects(env.X.search('a'), function (e) {
    return e.code === 'invalid_search' && e.status === 400 && e.message === '关键词太短';
  });
  /* 桌面远程模式（连另一台服务端）仍走 HTTP */
  env.FM.fs.remote = true;
  env.setHandler(() => jsonRes({ ok: true, remote: true }));
  await env.X.status();
  assert.strictEqual(env.httpCalls.length, before + 1);
});

test('缓存：稳定内容经 ocache（key 规范化），动态内容 fresh，refresh 透传，登录/退出清缓存', async () => {
  const env = load();
  await env.X.album('xmly:55');
  let last = env.ocacheKeys[env.ocacheKeys.length - 1];
  assert.strictEqual(last.key, 'xmly:album?albumId=55');
  assert.strictEqual(last.opt.mode, 'swr');
  assert.ok(last.opt.ttl > 0);
  assert.strictEqual(last.opt.refresh, false);

  await env.X.albumTracks(55, { page: 2, asc: true });
  last = env.ocacheKeys[env.ocacheKeys.length - 1];
  assert.strictEqual(last.key, 'xmly:albumTracks?albumId=55&asc=1&page=2&pageSize=50');
  assert.strictEqual(last.opt.mode, 'swr');

  await env.X.home();
  last = env.ocacheKeys[env.ocacheKeys.length - 1];
  assert.strictEqual(last.key, 'xmly:home?');
  assert.strictEqual(last.opt.mode, 'fresh');

  await env.X.home({ refresh: true, pageId: 3 });
  last = env.ocacheKeys[env.ocacheKeys.length - 1];
  assert.strictEqual(last.key, 'xmly:home?pageId=3');
  assert.strictEqual(last.opt.refresh, true);
  await env.X.home({ pageId: 2, tabId: 9 });
  assert.strictEqual(env.httpCalls[env.httpCalls.length - 1].url, '/api/xmly/home?pageId=2&tabId=9');
  last = env.ocacheKeys[env.ocacheKeys.length - 1];
  assert.strictEqual(last.key, 'xmly:home?pageId=2&tabId=9');

  /* 个人数据/状态不进 ocache */
  const keysBefore = env.ocacheKeys.length;
  await env.X.subscriptions({ page: 1 });
  await env.X.profile();
  assert.strictEqual(env.ocacheKeys.length, keysBefore);
  assert.ok(env.httpCalls.some(c => c.url === '/api/xmly/subscriptions?page=1&pageSize=30'));

  /* 登录成功 / 退出清缓存；登录失败不清 */
  env.setHandler(() => jsonRes({ ok: true, loggedIn: true, uid: 1 }));
  await env.X.loginVerify('c1', '123456');
  assert.strictEqual(env.cleared(), 1);
  env.setHandler(() => jsonRes({ ok: true }));
  await env.X.logout();
  assert.strictEqual(env.cleared(), 2);
});

test('buildTrack：字段归一化、封面升级 https、直链缓存', function () {
  const env = load();
  const t = env.X.buildTrack({
    trackId: 100, title: '第一章', artist: '主播', albumTitle: '一本书', albumId: 'xmly:88',
    cover: 'http://imagev2.xmcdn.com/a.jpg', duration: 125.4, orderNo: 3, isPaid: false
  });
  assert.strictEqual(t.id, 'xmly:100');
  assert.strictEqual(t.trackId, '100');
  assert.strictEqual(t.kind, 'audio');
  assert.strictEqual(t.xmly, true);
  assert.strictEqual(t.source, 'xmly');
  assert.strictEqual(t.albumId, '88');
  assert.strictEqual(t.cover, 'https://imagev2.xmcdn.com/a.jpg');
  assert.strictEqual(t.image, t.cover);
  assert.strictEqual(t.pic, t.cover);
  assert.strictEqual(t.duration, 125);
  assert.strictEqual(t.order, 3);
  assert.strictEqual(t.ext, 'm4a');
  assert.deepStrictEqual(Array.from(t.urls), []);
  assert.strictEqual(t.directUrl, '');
  assert.strictEqual(t.urlAt, 0);

  const t2 = env.X.buildTrack({ id: 'xmly:200', title: '带链', album: '旧字段', artist: '主播B', duration: 0 }, { url: 'https://cdn.x/200.m4a' });
  assert.strictEqual(t2.id, 'xmly:200');
  assert.strictEqual(t2.trackId, '200');
  assert.strictEqual(t2.album, '旧字段');
  assert.strictEqual(t2.artist, '主播B');
  assert.deepStrictEqual(Array.from(t2.urls), ['https://cdn.x/200.m4a']);
  assert.strictEqual(t2.directUrl, 'https://cdn.x/200.m4a');
  assert.ok(t2.urlAt > 0);
  assert.strictEqual(t2.duration, 0);
});

test('偏好/搜索历史/最近收听：去重、上限与非法值兜底', async function () {
  const env = load();
  assert.strictEqual(env.X.quality(), 'auto');
  assert.strictEqual(env.X.setQuality('m4a_64'), 'm4a_64');
  assert.strictEqual(env.X.quality(), 'm4a_64');
  assert.strictEqual(env.X.setQuality('bogus'), 'auto');
  assert.strictEqual(env.X.quality(), 'auto');

  for (let i = 1; i <= 25; i++) env.X.pushSearchHistory('词' + i);
  env.X.pushSearchHistory('词5');
  env.X.pushSearchHistory('   ');
  let hist = Array.from(env.X.searchHistory());
  assert.strictEqual(hist.length, 20, '搜索历史上限 20');
  assert.strictEqual(hist[0], '词5', '重复词提到最前');
  assert.strictEqual(hist.filter(x => x === '词5').length, 1);
  env.X.clearSearchHistory();
  assert.strictEqual(Array.from(env.X.searchHistory()).length, 0);

  for (let i = 1; i <= 35; i++) {
    env.X.pushRecent({ trackId: i, albumId: 9, title: 'T' + i, artist: 'A', albumTitle: 'Alb', cover: 'http://x/c.jpg', duration: 10 });
  }
  env.X.pushRecent({ trackId: 'xmly:5', albumId: 'xmly:9', title: 'T5新', sub: 'B', album: 'Alb2', image: 'https://x/c2.jpg' });
  env.X.pushRecent({ trackId: '' });
  const recent = Array.from(env.X.recent());
  assert.strictEqual(recent.length, 30, '最近收听上限 30');
  assert.strictEqual(recent[0].trackId, '5', 'xmly: 前缀归一化，并提到最前');
  assert.strictEqual(recent[0].title, 'T5新');
  assert.strictEqual(recent[0].artist, 'B');
  assert.strictEqual(recent[0].album, 'Alb2');
  assert.strictEqual(recent.filter(x => x.trackId === '5').length, 1, '同一声音不重复');
});

test('本地进度：加载、xmly: 前缀双查、防旧写回、1500ms 合并落盘、失败放回重试', async function () {
  const env = load();
  const posts = [];
  env.setHandler((rec) => {
    if (rec.url === '/api/xmly/progress') {
      if (rec.method === 'POST') { posts.push(JSON.parse(rec.body)); return jsonRes({ ok: true, count: 1 }); }
      return jsonRes({ items: { 'xmly:100': { p: 40, d: 100, done: false, t: 1000 } } });
    }
    return jsonRes({ ok: true });
  });
  await env.X.loadProgress();
  assert.strictEqual(env.X.progressOf(100).p, 40);
  assert.strictEqual(env.X.progressOf('xmly:100').d, 100);
  assert.strictEqual(env.X.progressOf('999'), null);

  /* 时间戳更旧的进度不覆盖（直接调用内部映射注入一条更新时间在未来的记录） */
  env.X._internals.setProgMapForTest({ 'xmly:200': { p: 10, d: 100, done: false, t: Date.now() + 60000 } });
  env.X.saveProgress(200, 50, 100, false);
  assert.strictEqual(env.X.progressOf(200).p, 10, '旧的写入被丢弃');
  assert.strictEqual(env.timers.size, 0, '没有待落盘内容不排定时器');

  /* 连续两次保存只排一个 1500ms 定时器，落盘取最新值 */
  env.X._internals.setProgMapForTest({});
  env.X.saveProgress(300, 5, 100, false);
  env.X.saveProgress(300, 9, 100, false);
  assert.strictEqual(env.timers.size, 1);
  assert.strictEqual(Array.from(env.timers.values())[0].ms, 1500);
  env.runTimers();
  await tick(20);
  assert.strictEqual(posts.length, 1);
  assert.deepStrictEqual(Object.keys(posts[0].items), ['xmly:300']);
  assert.strictEqual(posts[0].items['xmly:300'].p, 9);
  assert.strictEqual(posts[0].items['xmly:300'].d, 100);

  /* 落盘失败：内容放回待写队列，下次重试成功 */
  env.setHandler((rec) => {
    if (rec.url === '/api/xmly/progress' && rec.method === 'POST') {
      const b = JSON.parse(rec.body);
      posts.push(b);
      if (posts.length === 2) return jsonRes('服务器忙', 500);
      return jsonRes({ ok: true, count: Object.keys(b.items).length });
    }
    return jsonRes({ ok: true });
  });
  env.X.saveProgress(400, 33, 120, true);
  const r1 = await env.X.flushProgress();
  assert.strictEqual(r1.ok, false, '第一次落盘失败');
  const r2 = await env.X.flushProgress();
  assert.strictEqual(r2.ok, true, '重试成功');
  assert.strictEqual(r2.count, 1);
  assert.deepStrictEqual(Object.keys(posts[2].items), ['xmly:400']);
  assert.strictEqual(posts[2].items['xmly:400'].done, true);
  assert.strictEqual(posts[2].items['xmly:400'].p, 33);

  /* 没有任何待写数据时直接返回，不发请求 */
  const before = env.httpCalls.length;
  const r3 = await env.X.flushProgress();
  assert.strictEqual(r3.count, 0);
  assert.strictEqual(env.httpCalls.length, before);
});

test('下载：桌面 IPC / 安卓桥 / 浏览器直链三条路径', async function () {
  const env = load();
  env.X.setQuality('m4a_64');

  /* 桌面：走 IPC download，返回保存结果 */
  const dlCalls = [];
  env.win.fmNative = {
    isDesktop: true,
    xmly(name, params) {
      if (name === 'download') { dlCalls.push(params); return Promise.resolve({ ok: true, data: { filePath: '/d/a.m4a', name: 'a.m4a', quality: 'm4a_64' } }); }
      return Promise.resolve({ ok: true, data: {} });
    }
  };
  const rd = await env.X.download({ trackId: 'xmly:1001', title: '第一章', artist: '主播', albumId: '88' });
  assert.strictEqual(rd.filePath, '/d/a.m4a');
  assert.deepStrictEqual(Object.assign({}, dlCalls[0]), { trackId: '1001', quality: 'm4a_64', name: '第一章', artist: '主播' });
  assert.strictEqual(env.signed.length, 0);

  /* 安卓：带签名的 /api/xmly/stream 交给原生下载桥 */
  env.win.fmNative = null;
  const androidCalls = [];
  env.win.fmAndroid = { downloadXmly(json) { androidCalls.push(JSON.parse(json)); } };
  const ra = await env.X.download({ trackId: 'xmly:1001', title: '第一章', artist: '主播', albumId: '88' });
  assert.strictEqual(ra.started, true);
  assert.strictEqual(env.signed[0], '/api/xmly/stream?trackId=1001&quality=m4a_64');
  assert.strictEqual(androidCalls.length, 1);
  assert.strictEqual(androidCalls[0].length, 1);
  assert.deepStrictEqual(androidCalls[0][0], {
    trackId: '1001', albumId: '88', quality: 'm4a_64', name: '主播 - 第一章.m4a', title: '第一章', artist: '主播', ext: 'm4a'
  });

  /* 浏览器：a[download] 触发直链下载 */
  env.win.fmAndroid = null;
  const rb = await env.X.download({ trackId: 'xmly:1002', title: '第二章', artist: '主播' });
  assert.strictEqual(rb.started, true);
  assert.strictEqual(env.anchors.length, 1);
  assert.strictEqual(env.anchors[0].href, 'http://127.0.0.1/signed/api/xmly/stream?trackId=1002&quality=m4a_64');
  assert.strictEqual(env.anchors[0].download, '主播 - 第二章.m4a');
  assert.strictEqual(env.anchors[0].clicked, true);

  /* 下载信息 */
  env.setHandler((rec) => {
    if (rec.url === '/api/xmly/download-info?trackId=1001&quality=m4a_64') {
      return jsonRes({ trackId: 1001, quality: 'm4a_64', ext: 'm4a', fileName: '第一章.m4a', track: { trackId: 1001, title: '第一章' } });
    }
    return jsonRes('unexpected ' + rec.url, 404);
  });
  const info = await env.X.downloadInfo('xmly:1001', { quality: 'm4a_64' });
  assert.strictEqual(info.trackId, 1001);
  assert.strictEqual(info.quality, 'm4a_64');
  assert.strictEqual(info.fileName, '第一章.m4a');
  assert.strictEqual(info.ext, 'm4a');
  assert.strictEqual(info.track.title, '第一章');

  await assert.rejects(env.X.download({}), /缺少声音 id/);
});

test('登录接口：入参规整与挑战码返回', async function () {
  const env = load();
  env.setHandler((rec) => {
    if (rec.url === '/api/xmly/login/sms') return jsonRes({ challenge_id: 'cid-1', retry_after_seconds: 180, expires_in_seconds: 600 });
    if (rec.url === '/api/xmly/login/verify') return jsonRes({ loggedIn: true, uid: 7, nickname: '听友' });
    return jsonRes({ ok: true });
  });
  const s = await env.X.loginSms(' 13800000000 ', { captcha_id: 'x', lot_number: 'l', pass_token: 'p', gen_time: 'g', captcha_output: 'o' });
  assert.strictEqual(s.challenge_id, 'cid-1');
  assert.deepStrictEqual(JSON.parse(env.httpCalls[0].body), {
    mobile: '13800000000',
    captcha: { captcha_id: 'x', lot_number: 'l', pass_token: 'p', gen_time: 'g', captcha_output: 'o' }
  });
  const v = await env.X.loginVerify('cid-1', ' 123456 ');
  assert.strictEqual(v.loggedIn, true);
  assert.deepStrictEqual(JSON.parse(env.httpCalls[1].body), { challengeId: 'cid-1', code: '123456' });
});

test('听时接口：quota 走 GET 不缓存，claim 走 POST 不缓存，桌面走 IPC', async function () {
  const env = load();
  env.setHandler((rec) => {
    if (rec.url === '/api/xmly/quota') return jsonRes({ remainingSeconds: 3605, newDevice: false, checkedAt: 1 });
    if (rec.url === '/api/xmly/claim') return jsonRes({ ok: true, quota: { remainingSeconds: 7210, newDevice: false, checkedAt: 2 } });
    return jsonRes('unexpected ' + rec.url, 404);
  });
  const q = await env.X.quota();
  assert.strictEqual(q.remainingSeconds, 3605);
  assert.strictEqual(env.httpCalls[0].url, '/api/xmly/quota');
  assert.strictEqual(env.httpCalls[0].method, 'GET');
  assert.strictEqual(env.ocacheKeys.length, 0, '听时不走客户端元数据缓存');
  const c = await env.X.claim();
  assert.strictEqual(c.quota.remainingSeconds, 7210);
  assert.strictEqual(env.httpCalls[1].url, '/api/xmly/claim');
  assert.strictEqual(env.httpCalls[1].method, 'POST');
  assert.strictEqual(env.ocacheKeys.length, 0);

  env.win.fmNative = {
    isDesktop: true,
    xmly(name, params) {
      env.ipcCalls.push({ name: name, params: params });
      if (name === 'claim') return Promise.resolve({ ok: false, error: '领取未成功', status: 400, code: 'reward_rejected' });
      return Promise.resolve({ ok: true, data: { remainingSeconds: 100, newDevice: true, checkedAt: 3 } });
    }
  };
  const before = env.httpCalls.length;
  const iq = await env.X.quota();
  assert.strictEqual(iq.newDevice, true);
  await assert.rejects(env.X.claim(), function (e) { return e.code === 'reward_rejected' && e.status === 400; });
  assert.strictEqual(env.ipcCalls[0].name, 'quota');
  assert.strictEqual(env.ipcCalls[1].name, 'claim');
  assert.strictEqual(env.httpCalls.length, before);
});

test('云听来源：ytingStatus / featured / album 走 /api/yting/*，x-yting-code 错误透传，桌面走 fmNative.yting', async function () {
  const env = load();
  env.setHandler((rec) => {
    if (rec.url === '/api/yting/status') return jsonRes({ enabled: true, source: 'yting' });
    if (rec.url === '/api/yting/featured') return jsonRes({ albums: [{ id: '16256411037870', title: '精选' }], total: 1 });
    if (rec.url === '/api/yting/album?albumId=16256411037870') return jsonRes({ id: '16256411037870', title: '汉'.repeat(1) });
    if (rec.url === '/api/yting/channels') return jsonRes({ channels: [] });
    if (rec.url === '/api/yting/url?trackId=1516832&quality=auto') return jsonRes({ url: 'https://ytmedia.radio.cn/a.mp3', quality: 'high' });
    if (rec.url.indexOf('/api/yting/search') === 0) return jsonRes('云听拒绝了请求（错误码 500）', 502, 'rejected');
    return jsonRes({ ok: true, url: rec.url });
  });

  const st = await env.X.ytingStatus();
  assert.strictEqual(st.enabled, true);
  assert.strictEqual(env.httpCalls[0].url, '/api/yting/status');

  const f = await env.X.featured();
  assert.strictEqual(f.albums[0].id, '16256411037870');
  assert.strictEqual(env.httpCalls[1].url, '/api/yting/featured');
  let last = env.ocacheKeys[env.ocacheKeys.length - 1];
  assert.strictEqual(last.key, 'yting:featured?');
  assert.strictEqual(last.opt.mode, 'swr');

  /* 显式 source:'yting' 与 setSource 都会切到 /api/yting/* 并共用 yting: 缓存前缀 */
  const a = await env.X.album('yting:16256411037870', { source: 'yting' });
  assert.strictEqual(a.id, '16256411037870');
  assert.strictEqual(env.httpCalls[2].url, '/api/yting/album?albumId=16256411037870');
  last = env.ocacheKeys[env.ocacheKeys.length - 1];
  assert.strictEqual(last.key, 'yting:album?albumId=16256411037870');

  env.X.setSource('yting');
  assert.strictEqual(env.X.source(), 'yting');
  await env.X.album('yting:16256411037870');
  last = env.ocacheKeys[env.ocacheKeys.length - 1];
  assert.strictEqual(last.key, 'yting:album?albumId=16256411037870', '同一缓存键');
  const ch = await env.X.channels();
  assert.deepStrictEqual(ch.channels, []);
  assert.strictEqual(env.httpCalls[env.httpCalls.length - 1].url, '/api/yting/channels');
  env.X.setSource('xmly');
  assert.strictEqual(env.X.source(), 'xmly');

  /* 云听直链：带 source 或 yting: 前缀才走 /api/yting/url */
  const u = await env.X.songUrl('1516832', { source: 'yting' });
  assert.strictEqual(u.url, 'https://ytmedia.radio.cn/a.mp3');
  assert.strictEqual(env.httpCalls[env.httpCalls.length - 1].url, '/api/yting/url?trackId=1516832&quality=auto');
  await env.X.songUrl('yting:1516832');
  assert.strictEqual(env.httpCalls[env.httpCalls.length - 1].url, '/api/yting/url?trackId=1516832&quality=auto');

  /* 未带来源时 album 仍走 /api/xmly */
  await env.X.album('xmly:55');
  assert.strictEqual(env.httpCalls[env.httpCalls.length - 1].url, '/api/xmly/album?albumId=55');

  /* 错误码 x-yting-code 透传；ytingStatus 失败时回落 {enabled:false,error:true} */
  await assert.rejects(env.X.search('x', { source: 'yting' }), function (e) {
    return e.status === 502 && e.code === 'rejected';
  });
  env.setHandler(() => jsonRes('云听内容已关闭', 403, 'disabled'));
  const off = await env.X.ytingStatus();
  assert.strictEqual(off.enabled, false);
  assert.strictEqual(off.error, true);

  /* 桌面 IPC：走 fmNative.yting；失败保留 status/code */
  env.win.fmNative = {
    isDesktop: true,
    yting(name, params) {
      env.ipcCalls.push({ name: name, params: params });
      if (name === 'search') return Promise.resolve({ ok: false, error: '云听拒绝了请求', status: 400, code: 'invalid_album_id' });
      return Promise.resolve({ ok: true, data: { enabled: true, source: 'yting', from: 'ipc' } });
    }
  };
  const before = env.httpCalls.length;
  const ipcSt = await env.X.ytingStatus();
  assert.strictEqual(ipcSt.from, 'ipc');
  assert.strictEqual(env.httpCalls.length, before, '桌面本地不发起 HTTP');
  assert.strictEqual(env.ipcCalls[0].name, 'status');
  await assert.rejects(env.X.search('x', { source: 'yting' }), function (e) {
    return e.code === 'invalid_album_id' && e.status === 400 && e.message === '云听拒绝了请求';
  });
});

test('云听：buildTrack yting 标记、pushRecent 与喜马拉雅分离、进度独立库(yting: 前缀)与拒绝下载', async function () {
  const env = load();
  const t = env.X.buildTrack({ id: '1516832', title: '韩信', artist: '易中天', albumId: '16256411037870', albumTitle: '汉代风云人物', cover: 'http://ytmedia.radio.cn/c.png', duration: 2447.6, isPaid: false, free: true, source: 'yting' });
  assert.strictEqual(t.id, 'yting:1516832');
  assert.strictEqual(t.trackId, '1516832');
  assert.strictEqual(t.yting, true);
  assert.strictEqual(t.xmly, false);
  assert.strictEqual(t.source, 'yting');
  assert.strictEqual(t.ext, 'mp3');
  assert.strictEqual(t.free, true);
  assert.strictEqual(t.cover, 'https://ytmedia.radio.cn/c.png');
  assert.strictEqual(t.duration, 2448);
  assert.strictEqual(t.ytingId, '1516832');
  const paid = env.X.buildTrack({ id: '9', title: '付费', source: 'yting', isPaid: true, free: true });
  assert.strictEqual(paid.free, false);
  const built2 = env.X.buildTrack({ id: '1516832', title: 'x' }, { source: 'yting' });
  assert.strictEqual(built2.id, 'yting:1516832');
  assert.strictEqual(built2.yting, true);

  /* pushRecent：同数字 id 的 xmly / yting 互不覆盖，各自去重；yting 条目带 source:'yting' */
  env.X.pushRecent({ trackId: '100', albumId: '9', title: '喜' });
  env.X.pushRecent({ trackId: '100', albumId: '16256411037870', title: '云', source: 'yting', cover: 'https://ytmedia.radio.cn/c.png', duration: 60 });
  env.X.pushRecent({ trackId: 'yting:100', albumId: '16256411037870', title: '云2', source: 'yting' });
  let rec = Array.from(env.X.recent());
  assert.strictEqual(rec.length, 2, '同 id 不同来源各留一条，yting 同 id 去重');
  const ytRec = rec.filter(function (x) { return x.source === 'yting'; });
  assert.strictEqual(ytRec.length, 1);
  assert.strictEqual(ytRec[0].title, '云2');
  assert.strictEqual(rec.filter(function (x) { return x.title === '喜'; })[0].source, 'xmly');

  /* 进度：yting 独立 loadProgress / POST 走 /api/yting/progress，键带 yting: 前缀，与 xmly 互不可见 */
  const posts = [];
  env.setHandler((rec2) => {
    if (rec2.url === '/api/yting/progress') {
      if (rec2.method === 'POST') { posts.push(JSON.parse(rec2.body)); return jsonRes({ ok: true, count: 1 }); }
      return jsonRes({ items: { 'yting:100': { p: 30, d: 100, done: false, t: 500 } } });
    }
    if (rec2.url === '/api/xmly/progress') {
      if (rec2.method === 'POST') { posts.push(JSON.parse(rec2.body)); return jsonRes({ ok: true, count: 1 }); }
      return jsonRes({ items: { 'xmly:100': { p: 70, d: 100, done: false, t: 500 } } });
    }
    return jsonRes({ ok: true });
  });
  await env.X.loadProgress(false, 'yting');
  await env.X.loadProgress();
  assert.strictEqual(env.X.progressOf('yting:100').p, 30);
  assert.strictEqual(env.X.progressOf(100).p, 70, '未带前缀走 xmly 库');
  assert.strictEqual(env.X.progressOf(999, 'yting'), null);
  assert.deepStrictEqual(Object.keys(env.X.progressEntries('yting')), ['yting:100']);
  assert.deepStrictEqual(Object.keys(env.X.progressEntries()), ['xmly:100']);

  env.X.saveProgress('yting:100', 55, 100, false, 'yting');
  assert.strictEqual(env.timers.size, 1);
  env.runTimers();
  await tick(20);
  assert.strictEqual(posts.length, 1);
  assert.deepStrictEqual(Object.keys(posts[0].items), ['yting:100']);
  assert.strictEqual(posts[0].items['yting:100'].p, 55);

  /* 带 yting: 前缀即使不传 src 也写 yting 库 */
  env.X.saveProgress('yting:101', 12, 50, true);
  env.runTimers();
  await tick(20);
  assert.strictEqual(posts.length, 2);
  assert.deepStrictEqual(Object.keys(posts[1].items), ['yting:101']);
  assert.strictEqual(posts[1].items['yting:101'].done, true);

  /* 下载：云听内容直接拒绝（桌面/安卓/浏览器都不触发） */
  const anchorsBefore = env.anchors.length;
  for (const item of [
    { trackId: 'yting:100', title: 'a' },
    { trackId: '100', title: 'b', yting: true },
    { trackId: '100', title: 'c', source: 'yting' }
  ]) {
    await assert.rejects(env.X.download(item), /不支持下载/);
  }
  assert.strictEqual(env.anchors.length, anchorsBefore);
});

test('有声书来源开关：sources / setSources 走 /api/audiobook/sources（桌面走 fmNative.xmly），错误透传', async function () {
  const env = load();
  env.setHandler((rec) => {
    if (rec.url === '/api/audiobook/sources' && rec.method === 'GET') return jsonRes({ xmly: true, yting: true });
    if (rec.url === '/api/audiobook/sources' && rec.method === 'POST') {
      const b = JSON.parse(rec.body || '{}');
      if (b.xmly === false) return jsonRes('只有管理员可以配置有声书来源', 403);
      return jsonRes({ xmly: true, yting: false });
    }
    return jsonRes('403 只有管理员可以配置有声书来源', 403);
  });
  const s = await env.X.sources();
  assert.deepStrictEqual(s, { xmly: true, yting: true });
  assert.strictEqual(env.httpCalls[0].url, '/api/audiobook/sources');
  assert.strictEqual(env.httpCalls[0].method, 'GET');
  const s2 = await env.X.setSources({ yting: false });
  assert.deepStrictEqual(s2, { xmly: true, yting: false });
  assert.strictEqual(env.httpCalls[1].url, '/api/audiobook/sources');
  assert.strictEqual(env.httpCalls[1].method, 'POST');
  assert.deepStrictEqual(JSON.parse(env.httpCalls[1].body), { yting: false });

  /* 非管理员：保留 status 与中文文案 */
  await assert.rejects(env.X.setSources({ xmly: false }), function (e) {
    return e.status === 403 && /只有管理员可以配置有声书来源/.test(e.message);
  });

  /* 桌面本地：走 fmNative.xmly('sources' / 'setSources')，不发起 HTTP */
  const ipc = [];
  env.win.fmNative = {
    isDesktop: true,
    xmly(name, params) {
      ipc.push({ name: name, params: params });
      if (name === 'sources') return Promise.resolve({ ok: true, data: { xmly: true, yting: false } });
      if (name === 'setSources') return Promise.resolve({ ok: true, data: { xmly: true, yting: true } });
      return Promise.resolve({ ok: false, error: '喜马拉雅内容已关闭', status: 403, code: 'disabled' });
    }
  };
  const before = env.httpCalls.length;
  assert.deepStrictEqual(await env.X.sources(), { xmly: true, yting: false });
  assert.deepStrictEqual(await env.X.setSources({ yting: true }), { xmly: true, yting: true });
  assert.strictEqual(env.httpCalls.length, before, '桌面本地不发起 HTTP');
  assert.strictEqual(ipc[0].name, 'sources');
  assert.strictEqual(ipc[1].name, 'setSources');
  assert.deepStrictEqual(ipc[1].params, { yting: true });
  env.win.fmNative = {
    isDesktop: true,
    xmly() { return Promise.resolve({ ok: false, error: '喜马拉雅内容已关闭', status: 403, code: 'disabled' }); }
  };
  await assert.rejects(env.X.sources(), function (e) { return e.status === 403 && e.message === '喜马拉雅内容已关闭'; });
});
