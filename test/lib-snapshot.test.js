/* FM.lib.view(libId)：跨库只读快照。
   浏览别的库时只从 index:<libId> 缓存还原一份只读模型，不改活动模型、不触发写库。
   跑法：node --test test */
'use strict';
const test = require('node:test');
const assert = require('node:assert');

global.window = global.window || {};
require('../js/util.js');
const FM = global.window.FM;
const U = FM.util;

const mem = {};
let metas = {};
const libCats = { libA: [], libB: [] };
const libIndexes = {};
let patches = [];
let progress = {};

FM.store = {
  read(k, d) { return k in mem ? mem[k] : d; },
  write(k, v) { mem[k] = v; },
  touch() {}
};
FM.db = {
  albumMeta() { return metas; },
  setAlbumMeta(m) { metas = m; },
  durations() { return {}; },
  progress() { return progress; },
  catsFor(id) { return id in libCats ? libCats[id] : null; },
  setCatsFor(id, list) { libCats[id] = list; },
  indexMode() { return 'flat'; },
  saveIndexNow() { return { ok: true, chars: 0 }; },
  index(id) { return libIndexes[id] || null; },
  touch() {}
};
FM.media = { kindOf: ext => (ext === 'mp4' ? 'video' : 'audio') };
FM.fs = {
  activeId: 'libA',
  libs() { return [{ id: 'libA', name: '有声书库', path: '/a' }, { id: 'libB', name: '电影库', path: '/b' }]; },
  active() { return this.libs()[0]; },
  favIds: new Set(),
  favTrackIds: new Set(),
  serverReached: false,
  isAdmin: true,
  pushMeta(p) { patches.push(p); }
};
require('../js/library.js');
const L = FM.lib;

function setLibs() {
  libIndexes.libA = {
    v: 1, root: '/a', rootName: '有声书库', scannedAt: 111,
    albums: [
      { id: 'a-book', key: '三体', dirName: '三体', title: '三体', origTitle: '三体', seed: 11, count: 1, size: 1024, duration: 0, addedAt: 1, tags: [] }
    ],
    tracks: [
      ['ta1', 'a-book', '三体/01.mp3', '01.mp3', 'mp3', 1024, 0, 0, 100]
    ]
  };
  libIndexes.libB = {
    v: 1, root: '/b', rootName: '电影库', scannedAt: 222,
    albums: [
      { id: 'b-movie', key: '流浪地球', dirName: '流浪地球', title: '流浪地球', origTitle: '流浪地球', seed: 21, count: 2, size: 4096, duration: 0, addedAt: 1, tags: ['科幻'] },
      { id: 'b-audio', key: '散集', dirName: '散集', title: '散集', origTitle: '散集', seed: 22, count: 1, size: 512, duration: 0, addedAt: 1, tags: [] }
    ],
    tracks: [
      ['tb1', 'b-movie', '流浪地球/01.mp4', '01.mp4', 'mp4', 2048, 0, 0, 300],
      ['tb2', 'b-movie', '流浪地球/02.mp4', '02.mp4', 'mp4', 2048, 0, 1, 320],
      ['tb3', 'b-audio', '散集/01.mp3', '01.mp3', 'mp3', 512, 0, 0, 60]
    ]
  };
  metas = {
    '/b|b-movie': { root: '/b', title: '流浪地球（导演剪辑版）', cats: ['c-sci'], pinned: true },
    '/b|b-audio': { root: '/b', hidden: true, cats: ['d-x'] }
  };
  libCats.libB = [
    { id: 'c-sci', name: '科幻', order: 2 },
    { id: 'c-other', name: '其他', order: 1 },
    { id: 'd-x', name: '目录X', order: 0 }
  ];
  mem['favs:libB'] = ['b-audio'];
  mem['favTracks:libB'] = ['tb1'];
  progress = { tb1: { p: 50, d: 300, t: 10 }, ta1: { p: 10, d: 100, t: 5 } };
}

test('活动库 / 空值返回 FM.lib 自己', () => {
  setLibs();
  L.restore('libA');
  assert.strictEqual(L.libId, 'libA');
  assert.strictEqual(L.view('libA'), L);
  assert.strictEqual(L.view(''), L);
  assert.strictEqual(L.view(null), L);
});

test('外库快照：按 index 缓存还原专辑 / 曲目 / videoCount / 改名 / 隐藏 / 收藏 / 分类', () => {
  setLibs();
  L.restore('libA');
  const before = { albums: L.albums().map(a => a.id), tracks: L.tracks().map(t => t.id), patches: patches.length };

  const B = L.view('libB');
  assert.ok(B);
  assert.notStrictEqual(B, L);
  assert.strictEqual(B.readonly, true);
  assert.strictEqual(B.libId, 'libB');
  assert.strictEqual(B.rootName, '电影库');

  /* videoCount 由曲目 kind 汇总 */
  const movie = B.album('b-movie');
  assert.strictEqual(movie.videoCount, 2);
  assert.strictEqual(movie.title, '流浪地球（导演剪辑版）');
  assert.strictEqual(movie.pinned, true);
  assert.deepStrictEqual(movie.cats, ['c-sci']);
  assert.deepStrictEqual(movie.tags, ['科幻']);
  const audio = B.album('b-audio');
  assert.strictEqual(audio.videoCount, 0);
  assert.strictEqual(audio.hidden, true);
  assert.strictEqual(audio.fav, true);

  /* 已隐藏默认不列，showHidden 才出现；置顶排前 */
  assert.deepStrictEqual(B.allAlbums().map(a => a.id), ['b-movie']);
  assert.deepStrictEqual(B.allAlbums({ showHidden: true }).map(a => a.id), ['b-movie', 'b-audio']);

  /* 曲目顺序 / 类型 / 收藏标记 */
  const list = B.albumTracks('b-movie');
  assert.deepStrictEqual(list.map(t => t.id), ['tb1', 'tb2']);
  assert.strictEqual(list[0].kind, 'video');
  assert.strictEqual(list[0].rel, '流浪地球/01.mp4');
  assert.strictEqual(list[0].name, '01.mp4');
  assert.strictEqual(list[0].fav, true);
  assert.strictEqual(B.track('tb2').fav, false);

  /* 分类顺序 + 平铺模式滤掉目录分类（d 前缀） */
  assert.deepStrictEqual(B.cats().map(c => c.id), ['c-sci', 'c-other']);

  /* 专辑统计用全局进度表（同活动库口径） */
  const st = B.albumStat(movie);
  assert.strictEqual(st.count, 2);
  assert.strictEqual(st.dur, 620);
  assert.strictEqual(st.pct, 8);   /* 50 / 620 ≈ 8% */

  /* 活动模型完全没被碰过，也没有任何 pushMeta */
  assert.deepStrictEqual(L.albums().map(a => a.id), before.albums);
  assert.deepStrictEqual(L.tracks().map(t => t.id), before.tracks);
  assert.strictEqual(L.album('b-movie'), null);
  assert.strictEqual(L.track('tb1'), null);
  assert.strictEqual(patches.length, before.patches);
});

test('快照不暴露写接口', () => {
  setLibs();
  L.restore('libA');
  const B = L.view('libB');
  ['setProgress', 'setDuration', 'pushMeta', 'setMeta', 'recomputeAlbum', 'applyFavs', 'addCat', 'saveIndex', 'build', 'clear'].forEach(k => {
    assert.strictEqual(typeof B[k], 'undefined', k + ' 不应出现在只读快照上');
  });
});

test('缓存：同库同索引复用对象；元数据 / 收藏 / 索引变化或活动库重建后重算', () => {
  setLibs();
  L.restore('libA');
  const b1 = L.view('libB');
  assert.strictEqual(L.view('libB'), b1);
  /* 只改该库元数据（标题），不 bump scannedAt → 快照必须重建 */
  metas['/b|b-movie'].title = '新标题';
  const b2 = L.view('libB');
  assert.notStrictEqual(b2, b1);
  assert.strictEqual(L.view('libB'), b2);
  assert.strictEqual(b2.album('b-movie').title, '新标题');
  /* 只改收藏（不触碰索引 / 元数据）→ 快照必须重建 */
  mem['favs:libB'] = ['b-audio', 'b-movie'];
  mem['favTracks:libB'] = ['tb1', 'tb2'];
  const b3 = L.view('libB');
  assert.notStrictEqual(b3, b2);
  assert.strictEqual(b3.album('b-movie').fav, true);
  assert.strictEqual(b3.track('tb2').fav, true);
  /* 索引本身更新（scannedAt / 曲目变化）→ 重建 */
  libIndexes.libB.scannedAt = 333;
  libIndexes.libB.tracks.push(['tb4', 'b-movie', '流浪地球/03.mp4', '03.mp4', 'mp4', 1, 0, 2, 60]);
  const b4 = L.view('libB');
  assert.notStrictEqual(b4, b3);
  assert.ok(b4.track('tb4'));
  assert.strictEqual(b4.album('b-movie').videoCount, 3);
  /* 活动库重建（切回再进）→ 快照作废 */
  L.restore('libA');
  assert.notStrictEqual(L.view('libB'), b4);
});

test('没有索引缓存 / 空专辑的库返回 null', () => {
  setLibs();
  L.restore('libA');
  assert.strictEqual(L.view('libC'), null);
  assert.strictEqual(L.view('libB'), L.view('libB'));
  libIndexes.libEmpty = { v: 1, root: '/e', rootName: '空库', scannedAt: 1, albums: [], tracks: [] };
  assert.strictEqual(L.view('libEmpty'), null);
});

test('多个外库快照各自缓存，不互相顶掉', () => {
  setLibs();
  libIndexes.libC = {
    v: 1, root: '/c', rootName: '播客库', scannedAt: 333,
    albums: [
      { id: 'c-pod', key: '播客', dirName: '播客', title: '播客', origTitle: '播客', seed: 31, count: 1, size: 100, duration: 0, addedAt: 1, tags: [] }
    ],
    tracks: [
      ['tc1', 'c-pod', '播客/01.mp3', '01.mp3', 'mp3', 100, 0, 0, 30]
    ]
  };
  L.restore('libA');
  const b1 = L.view('libB');
  const c1 = L.view('libC');
  assert.strictEqual(L.view('libB'), b1);
  assert.strictEqual(L.view('libC'), c1);
  assert.strictEqual(b1.album('c-pod'), null);
  assert.strictEqual(c1.album('b-movie'), null);
});
