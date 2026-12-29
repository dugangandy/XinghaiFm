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
  /* 从首页热听 / 分类、我的收藏 / 下载点进专辑：返回落来源频道首页 */
  assert.strictEqual(C.ofAlbum(Object.assign({}, shared, { origin: 'home' })), 'home');
  assert.strictEqual(C.ofAlbum(Object.assign({}, shared, { origin: 'me' })), 'me');
  /* 无来源（搜索 / 深链）时兜底有声书，不再误落影视 */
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
  /* 喜马拉雅在线曲目固定归有声书频道 */
  assert.strictEqual(C.ofTrack({ track: { xmly: true, kind: 'audio' }, view: 'music' }), 'audiobook');
  assert.strictEqual(C.ofTrack({ track: { xmly: true }, albumOrigin: 'home' }), 'audiobook');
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
  /* 专辑从首页 / 我的点进来播放：关播放页回同一个来源频道首页 */
  assert.strictEqual(C.ofTrack({ track: t, albumOrigin: 'home', view: 'album' }), 'home');
  assert.strictEqual(C.ofTrack({ track: t, albumOrigin: 'me', view: 'album' }), 'me');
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
  /* 分类页（含首页「更多」带 /audio 过滤的）归首页，返回落首页而不是有声书频道 */
  assert.strictEqual(C.ofView('cat', ''), 'home');
  /* 有声书频道的「查看全部」分类页归有声书频道 */
  assert.strictEqual(C.ofView('abcat', ''), 'audiobook');
  /* 喜马拉雅在线有声书视图归有声书频道 */
  assert.strictEqual(C.ofView('xmly', ''), 'audiobook');
  assert.strictEqual(C.ofView('hot', ''), 'home');
  ['fav', 'favTracks', 'continue', 'recent', 'stats', 'albumManage', 'downloads', 'dlAlbum', 'dlMore', 'dlRemove'].forEach(function (v) {
    assert.strictEqual(C.ofView(v, ''), 'me');
  });
  assert.strictEqual(C.ofView('unknown-view', ''), 'home');
});

test('backHash：喜马拉雅视图 / 曲目固定回喜马拉雅首页，不落本地有声书', function () {
  const C = load();
  /* 喜马拉雅页签任意子页（专辑详情、曲目列表、分类、搜索、排行、我的等）同一落点 */
  assert.strictEqual(C.backHash({ view: 'xmly' }), '#/audiobook/online');
  /* 即使传入所属频道是 audiobook，也不能落到本地有声书页 */
  assert.strictEqual(C.backHash({ view: 'xmly', channel: 'audiobook' }), '#/audiobook/online');
  /* 喜马拉雅曲目播放页：无论来源频道 / 路径，固定回喜马拉雅首页 */
  assert.strictEqual(C.backHash({ track: { xmly: true }, channel: 'audiobook' }), '#/audiobook/online');
  assert.strictEqual(C.backHash({ track: { xmly: true }, view: 'home' }), '#/audiobook/online');
  /* 其它视图仍按所属频道首页 */
  assert.strictEqual(C.backHash({ view: 'album', channel: 'audiobook' }), '#/audiobook');
  assert.strictEqual(C.backHash({ track: { music: true }, channel: 'music' }), '#/music');
  assert.strictEqual(C.backHash({}), '');
});

test('顶层频道轨迹：冷启动首条只记当前，频道切换记来源，回首页清空', function () {
  const C = load();
  const trail = [];
  /* 冷启动落在广播频道：不把默认首页当上一页 */
  C.trailPush(trail, 'radio', true);
  assert.deepStrictEqual(trail, ['radio']);
  assert.strictEqual(C.trailPrev(trail), '');
  /* 广播 → 音乐 → 返回上一频道 */
  C.trailPush(trail, 'music', false);
  assert.deepStrictEqual(trail, ['radio', 'music']);
  assert.strictEqual(C.trailPrev(trail), 'radio');
  trail.pop();
  assert.deepStrictEqual(trail, ['radio']);
  /* 重复进入同一频道不重复记 */
  C.trailPush(trail, 'radio', false);
  assert.deepStrictEqual(trail, ['radio']);
  /* 主动回首页清空轨迹，首页再按返回直接退出 */
  C.trailPush(trail, 'music', false);
  C.trailPush(trail, 'home', false);
  assert.deepStrictEqual(trail, ['home']);
  assert.strictEqual(C.trailPrev(trail), '');
});

test('顶层频道轨迹：首页 → 广播 → 返回首页', function () {
  const C = load();
  const trail = [];
  C.trailPush(trail, 'home', true);
  C.trailPush(trail, 'radio', false);
  assert.deepStrictEqual(trail, ['home', 'radio']);
  assert.strictEqual(C.trailPrev(trail), 'home');
  trail.pop();
  assert.deepStrictEqual(trail, ['home']);
  assert.strictEqual(C.trailPrev(trail), '');
  /* 轨迹长度上限：不会无限增长 */
  for (let i = 0; i < 20; i++) C.trailPush(trail, i % 2 ? 'radio' : 'video', false);
  assert.ok(trail.length <= 12);
});

test('音乐库识别：路径末级叫 Music / 音乐 优先，其次库名含音乐', function () {
  const C = load();
  /* 本地库、末级目录正好叫 Music：最高优先级 */
  assert.strictEqual(C.musicRankOf({ id: 'a', name: '音乐世界', path: 'E://Music', shared: false }), 1);
  assert.strictEqual(C.musicRankOf({ id: 'b', name: '随便', path: '/data/音乐', shared: false }), 1);
  /* 共享副本的末级目录同样算音乐库，但次一档 */
  assert.strictEqual(C.musicRankOf({ id: 'c', name: '随便', path: 'E://Music', shared: true }), 2);
  /* 拿不到路径时只能按库名认 */
  assert.strictEqual(C.musicRankOf({ id: 'd', name: '我的音乐', path: '', shared: false }), 3);
  assert.strictEqual(C.musicRankOf({ id: 'e', name: '我的音乐', path: '', shared: true }), 4);
  /* 有声书库不算音乐库 */
  assert.strictEqual(C.musicRankOf({ id: 'f', name: '喜马拉雅FM', path: 'E://迅雷下载//output', shared: true }), 0);
  assert.strictEqual(C.musicRankOf({ id: 'g', name: '学习资料', path: 'E://学习资料', shared: false }), 0);
});

test('音乐库识别：服务端下发的 musicRank 优先于本地推断', function () {
  const C = load();
  /* 前端拿不到 path，服务端说它是音乐库（末级目录 Music）→ 认 */
  assert.strictEqual(C.musicRankOf({ id: 'a', name: '音乐世界', path: '', shared: true, musicRank: 2 }), 2);
  /* 服务端说不是音乐库（0），本地也没路径 → 不认 */
  assert.strictEqual(C.musicRankOf({ id: 'b', name: '喜马拉雅FM', path: '', shared: true, musicRank: 0 }), 0);
});

test('hasMusicLib：没有音乐库 = 没有本地音乐权限', function () {
  const C = load();
  assert.strictEqual(C.hasMusicLib([]), false);
  assert.strictEqual(C.hasMusicLib([{ id: 'a', name: '喜马拉雅FM', path: '', shared: true }]), false);
  assert.strictEqual(C.hasMusicLib([
    { id: 'a', name: '喜马拉雅FM', path: '', shared: true },
    { id: 'b', name: '我的音乐', path: '', shared: true, musicRank: 3 }
  ]), true);
});

test('云听：YTING_HOME / ofTrack 归有声书 / backHash 回云听首页', function () {
  const C = load();
  assert.strictEqual(C.YTING_HOME, '#/audiobook/online/yting');
  assert.strictEqual(C.XMLY_HOME, '#/audiobook/online');
  assert.strictEqual(C.ofView('xmly', ''), 'audiobook');
  assert.strictEqual(C.ofTrack({ track: { yting: true, kind: 'audio' }, view: 'music' }), 'audiobook');
  assert.strictEqual(C.backHash({ track: { yting: true }, channel: 'audiobook' }), '#/audiobook/online/yting');
  assert.strictEqual(C.backHash({ track: { yting: true }, view: 'home' }), '#/audiobook/online/yting');
  assert.strictEqual(C.backHash({ source: 'yting', view: 'xmly' }), '#/audiobook/online/yting');
  assert.strictEqual(C.backHash({ view: 'xmly' }), '#/audiobook/online');
});
