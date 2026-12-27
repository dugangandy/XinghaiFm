/* 有声音频频道页面（js/xmly-ui.js）纯函数单测：
   时长/计数/日期格式化、富文本转纯文本、路由页判定、底部 tabbar 显示判定、
   继续收听合并（本地最近+进度 与 云端历史），以及频道头部（一级切换）。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'js/xmly-ui.js'), 'utf8');

function load(opts) {
  const o = opts || {};
  const FM = {
    xmly: {
      recent: function () { return o.recent || []; },
      progressOf: function (tid) { return (o.progress || {})[String(tid)] || null; }
    },
    player: {},
    util: {},
    ui: {},
    fs: {}
  };
  const sandbox = {
    FM: FM,
    location: { hash: '' },
    document: { addEventListener: function () {}, getElementById: function () { return null; } },
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    setInterval: setInterval,
    clearInterval: clearInterval
  };
  sandbox.window = sandbox;
  vm.runInNewContext(SRC, sandbox, { filename: 'xmly-ui.js' });
  return FM.xmlyUI;
}

test('fmtDur：秒转 m:ss / h:mm:ss，非法值归零', function () {
  const U = load()._internals;
  assert.strictEqual(U.fmtDur(0), '0:00');
  assert.strictEqual(U.fmtDur(65), '1:05');
  assert.strictEqual(U.fmtDur(3600), '1:00:00');
  assert.strictEqual(U.fmtDur(3661), '1:01:01');
  assert.strictEqual(U.fmtDur(-5), '0:00');
  assert.strictEqual(U.fmtDur(null), '0:00');
  assert.strictEqual(U.fmtDur('abc'), '0:00');
});

test('fmtCount：万 / 亿 缩写与整数原样', function () {
  const U = load()._internals;
  assert.strictEqual(U.fmtCount(0), '0');
  assert.strictEqual(U.fmtCount(999), '999');
  assert.strictEqual(U.fmtCount(12345), '1.2 万');
  assert.strictEqual(U.fmtCount(10000), '1 万');
  assert.strictEqual(U.fmtCount(100000000), '1 亿');
  assert.strictEqual(U.fmtCount(250000000), '2.5 亿');
  assert.strictEqual(U.fmtCount(null), '0');
});

test('fmtDate：秒/毫秒都接受，近期显示相对时间，久远显示日期，0 返回空', function () {
  const U = load()._internals;
  const now = Date.now();
  assert.strictEqual(U.fmtDate(0), '');
  assert.strictEqual(U.fmtDate(-1), '');
  assert.strictEqual(U.fmtDate(now / 1000), '刚刚');
  assert.strictEqual(U.fmtDate(now - 5 * 60000), '5 分钟前');
  assert.strictEqual(U.fmtDate(now - 3 * 3600000), '3 小时前');
  assert.strictEqual(U.fmtDate(now - 2 * 86400000), '2 天前');
  const old = new Date(2024, 0, 5, 12, 0, 0).getTime();
  assert.strictEqual(U.fmtDate(old / 1000), '2024-01-05');
  assert.strictEqual(U.fmtDate(old), '2024-01-05');
});

test('plainText：去标签、<br> 转换行、还原常见实体', function () {
  const U = load()._internals;
  assert.strictEqual(U.plainText('<p>你好<br/>世界</p><b>!</b>'), '你好\n世界!');
  assert.strictEqual(U.plainText('a&amp;b&lt;c&gt;d&quot;e&nbsp;f'), 'a&b<c>d"e f');
  assert.strictEqual(U.plainText(null), '');
  assert.strictEqual(U.plainText('  <span>x</span>  '), 'x');
});

test('pageOf：子路由判定', function () {
  const U = load()._internals;
  assert.strictEqual(U.pageOf([]), 'home');
  assert.strictEqual(U.pageOf(null), 'home');
  assert.strictEqual(U.pageOf(['cat', '3']), 'cat');
  assert.strictEqual(U.pageOf(['rank', '2']), 'rank');
  assert.strictEqual(U.pageOf(['search']), 'search');
  assert.strictEqual(U.pageOf(['album', '123']), 'album');
  assert.strictEqual(U.pageOf(['me']), 'me');
  assert.strictEqual(U.pageOf(['downloads']), 'downloads');
  assert.strictEqual(U.pageOf(['nope']), 'home');
});

test('showTabbar：仅在线首页/分类/榜单/我的显示底栏，子页与本地/其他频道隐藏', function () {
  const UI = load();
  const f = UI._internals.showTabbarFromHash;
  assert.strictEqual(f('#/audiobook/online'), true);
  assert.strictEqual(f('#/audiobook/online/cat/3'), true);
  assert.strictEqual(f('#/audiobook/online/rank'), true);
  assert.strictEqual(f('#/audiobook/online/rank/2'), true);
  assert.strictEqual(f('#/audiobook/online/me'), true);
  assert.strictEqual(f('#/audiobook/online/search'), false);
  assert.strictEqual(f('#/audiobook/online/album/123'), false);
  assert.strictEqual(f('#/audiobook/online/downloads'), false);
  assert.strictEqual(f('#/audiobook'), false);
  assert.strictEqual(f('#/music'), false);
  assert.strictEqual(f(''), false);
});

test('channelHead：一级切换参考广播频道（喜马拉雅 / 本地有声书）；在线显示站内页签', function () {
  const UI = load();
  const on = UI.channelHead('online');
  assert.ok(on.indexOf('class="xa-scope"') >= 0, '一级切换使用广播同款页签');
  assert.ok(on.indexOf('>喜马拉雅<') >= 0);
  assert.ok(on.indexOf('>本地有声书<') >= 0);
  assert.ok(on.indexOf('data-xa="lv1" data-to="online"') >= 0);
  assert.ok(on.indexOf('data-xa="lv1" data-to="local"') >= 0);
  assert.ok(on.indexOf('data-xa="tab" data-to="cat"') >= 0);
  assert.ok(on.indexOf('data-xa="open-search"') >= 0);
  assert.ok(on.indexOf('data-xa="tab" data-to="me"') >= 0);
  const off = UI.channelHead('online', ['search']);
  assert.ok(off.indexOf('data-xa="open-search"') >= 0);
  const local = UI.channelHead('local');
  assert.ok(local.indexOf('>本地有声书<') >= 0);
  assert.strictEqual(local.indexOf('data-xa="open-search"'), -1);
  assert.strictEqual(local.indexOf('class="xa-seg"'), -1);
});

test('continueItems：本地最近与进度、云端历史合并，新者优先、按时间倒序', function () {
  const recent = [
    { trackId: 111, albumId: 9, title: 'A', artist: '主播A', album: '专辑A', at: 2000000000000, duration: 100 },
    { trackId: 'xmly:333', albumId: 7, title: 'C', at: 2000000001000, duration: 60 }
  ];
  const progress = { 111: { p: 30, d: 100, done: false }, 333: { p: 60, d: 60, done: true } };
  const UI = load({ recent: recent, progress: progress });
  const S = UI._internals.S;
  S.cloudHistory = [
    { trackId: '111', albumId: 9, title: '', albumTitle: '专辑A', duration: 100, position: 80, updatedAt: 2000000005 },
    { trackId: '222', albumId: 8, title: 'B', albumTitle: '专辑B', cover: 'https://c/b.jpg', duration: 200, position: 50, updatedAt: 2000000002 }
  ];
  const list = UI._internals.continueItems();
  assert.deepStrictEqual(Array.from(list, function (x) { return x.trackId; }), ['111', '222', '333']);
  assert.strictEqual(list[0].position, 80, '云端更新则覆盖本地进度');
  assert.strictEqual(list[0].title, 'A', '云端无标题时沿用本地标题');
  assert.strictEqual(list[0].artist, '主播A');
  assert.strictEqual(list[1].albumTitle, '专辑B');
  assert.strictEqual(list[1].updatedAt, 2000000002000);
  assert.strictEqual(list[2].albumId, '7', 'xmly: 前缀 id 归一化');
  assert.strictEqual(list[2].done, true);
  assert.strictEqual(list[2].position, 60);
});

test('continueItems：本地时间晚于云端时保留本地，云端不覆盖', function () {
  const recent = [{ trackId: 111, title: 'A', at: 3000, duration: 100 }];
  const progress = { 111: { p: 20, d: 100 } };
  const UI = load({ recent: recent, progress: progress });
  UI._internals.S.cloudHistory = [{ trackId: '111', title: '旧', position: 90, updatedAt: 1 }];
  const list = UI._internals.continueItems();
  assert.strictEqual(list.length, 1);
  assert.strictEqual(list[0].title, 'A');
  assert.strictEqual(list[0].position, 20);
  assert.strictEqual(list[0].updatedAt, 3000);
});
