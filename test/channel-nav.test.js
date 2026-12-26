/* 频道归属判定 js/channel-nav.js（FM.channelNav）：
   - 频道首页 hash 映射
   - 专辑：纯视频 → 影视；有来源频道时按来源；库共用时不再误判影视/音乐
   - 曲目：来源专辑 > 当前频道 > 唯一音乐库；在线/视频/电台优先
   - 子页视图 → 频道
   跑法：node --test test/channel-nav.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'js/channel-nav.js'), 'utf8');

function load() {
  const FM = {};
  const sandbox = { FM: FM, window: { FM: FM } };
  vm.runInNewContext(SRC, sandbox, { filename: 'channel-nav.js' });
  return FM.channelNav;
}

test('homeHash：各频道落地页', function () {
  const C = load();
  assert.strictEqual(C.homeHash('music'), '#/music');
  assert.strictEqual(C.homeHash('radio'), '#/radio');
  assert.strictEqual(C.homeHash('video'), '#/video');
  assert.strictEqual(C.homeHash('audiobook'), '#/audiobook');
  assert.strictEqual(C.homeHash('me'), '#/me');
  assert.strictEqual(C.homeHash('home'), '#/');
  assert.strictEqual(C.homeHash(''), '#/');
});

test('ofAlbum：纯视频专辑归影视', function () {
  const C = load();
  const album = { count: 3, videoCount: 3 };
  assert.strictEqual(C.ofAlbum({ album: album, libId: 'lib1', origin: 'audiobook' }), 'video');
});

test('ofAlbum：默认单库共用时不被影视库 id 误判，按进入来源落频道', function () {
  const C = load();
  const album = { count: 5, videoCount: 0 };
  const shared = { album: album, libId: 'lib1', videoLib: 'lib1', audioLib: 'lib1', musicLib: 'lib1' };
  assert.strictEqual(C.ofAlbum(Object.assign({}, shared, { origin: 'audiobook' })), 'audiobook');
  assert.strictEqual(C.ofAlbum(Object.assign({}, shared, { origin: 'music' })), 'music');
  /* 无来源（首页 / 搜索 / 深链）时兜底有声书，不再误落影视 */
  assert.strictEqual(C.ofAlbum(shared), 'audiobook');
});

test('ofAlbum：来源优先级与唯一库兜底', function () {
  const C = load();
  const album = { count: 4, videoCount: 0 };
  assert.strictEqual(C.ofAlbum({
    album: album, libId: 'm', origin: '', videoLib: 'v', audioLib: 'a', musicLib: 'm'
  }), 'music');
  assert.strictEqual(C.ofAlbum({
    album: album, libId: 'v', origin: '', videoLib: 'v', audioLib: 'a', musicLib: 'm'
  }), 'video');
  assert.strictEqual(C.ofAlbum({
    album: album, libId: 'a', origin: '', videoLib: 'v', audioLib: 'a', musicLib: 'm'
  }), 'audiobook');
  /* 音乐来源库偏好：tab 未固定时用默认音乐库 */
  assert.strictEqual(C.ofAlbum({
    album: album, libId: 'md', origin: '', videoLib: 'v', audioLib: 'a', musicLib: '', musicDefault: 'md'
  }), 'music');
});

test('ofTrack：在线 / 视频 / 电台 / 空曲目', function () {
  const C = load();
  assert.strictEqual(C.ofTrack({ track: null }), '');
  assert.strictEqual(C.ofTrack({ track: { radio: true } }), 'radio');
  assert.strictEqual(C.ofTrack({ track: { kind: 'video', albumId: 'a1' }, albumOrigin: 'audiobook' }), 'video');
  assert.strictEqual(C.ofTrack({ track: { music: true }, albumOrigin: 'audiobook' }), 'music');
});

test('ofTrack：本地音频按专辑来源 / 当前频道判定，不被共用库的 music 标记带偏', function () {
  const C = load();
  const t = { kind: 'audio', albumId: 'a1' };
  assert.strictEqual(C.ofTrack({ track: t, albumOrigin: 'audiobook', view: 'music' }), 'audiobook');
  assert.strictEqual(C.ofTrack({ track: t, albumOrigin: 'music', view: 'audiobook' }), 'music');
  assert.strictEqual(C.ofTrack({ track: t, view: 'audiobook' }), 'audiobook');
  assert.strictEqual(C.ofTrack({ track: t, view: 'music' }), 'music');
  /* 不在频道页（下载 / 收藏等）时，只有唯一音乐库才认 music 标记 */
  assert.strictEqual(C.ofTrack({ track: t, view: 'downloads', isMusicTrack: false }), 'audiobook');
  assert.strictEqual(C.ofTrack({ track: t, view: 'downloads', isMusicTrack: true }), 'music');
});

test('musicTabOfMode / musicModeOfTab：精选=本地音乐，其余页签=在线音乐', function () {
  const C = load();
  assert.strictEqual(C.musicTabOfMode('online'), 'recommend');
  assert.strictEqual(C.musicTabOfMode('local'), 'featured');
  assert.strictEqual(C.musicTabOfMode(''), 'featured');
  assert.strictEqual(C.musicModeOfTab('featured'), 'local');
  ['recommend', 'discover', 'charts', 'artists'].forEach(function (t) {
    assert.strictEqual(C.musicModeOfTab(t), 'online');
  });
});

test('ofView：顶层 tab 与各子页归属', function () {
  const C = load();
  ['home', 'audiobook', 'radio', 'music', 'video', 'me'].forEach(function (v) {
    assert.strictEqual(C.ofView(v, ''), v);
  });
  assert.strictEqual(C.ofView('album', 'music'), 'music');
  assert.strictEqual(C.ofView('album', ''), 'home');
  assert.strictEqual(C.ofView('cat', '', 'audio'), 'audiobook');
  assert.strictEqual(C.ofView('cat', '', ''), 'home');
  assert.strictEqual(C.ofView('hot', ''), 'home');
  ['fav', 'favTracks', 'continue', 'recent', 'stats', 'albumManage', 'downloads', 'dlAlbum', 'dlMore', 'dlRemove'].forEach(function (v) {
    assert.strictEqual(C.ofView(v, ''), 'me');
  });
  assert.strictEqual(C.ofView('unknown-view', ''), 'home');
});
