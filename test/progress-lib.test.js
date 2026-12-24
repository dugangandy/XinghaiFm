/* js/library.js 的「按库分开存」进度模型。
   trackId 只在库内唯一（由库内相对路径派生，两库同路径会撞名），进度必须按 libId 分开，
   否则同名的两库曲目会互相覆盖、历史里合并成一条。这里覆盖核心读写 + 跨库 entries 还原。
   跑法：node --test test */
'use strict';
const test = require('node:test');
const assert = require('node:assert');

global.window = global.window || {};
require('../js/util.js');
const FM = global.window.FM;

/* v2 索引缓存：一个专辑，若干曲目（与 library.saveIndex 落盘格式一致） */
function v2Cache(albumId, title, seed, trackIds) {
  return {
    v: 2, rootName: '', root: '/x', scannedAt: 1,
    dirs: [''],
    albums: [[albumId, '__root__', '', '', title, '', seed, trackIds.length, 0, 0, 0, []]],
    tracks: trackIds.map(function (tid, i) { return [tid, 0, tid + '.mp3', 1000, 0, i + 1, 100]; })
  };
}

/* 两个库 A / B，曲目 id 有交集（'same'）用来验证撞名不再互相覆盖 */
const CACHE_A = v2Cache('albumA', 'A专辑', 111, ['same', 'leg', 'onlya']);
const CACHE_B = v2Cache('albumB', 'B专辑', 222, ['same', 'onlyb']);

let pstore = {};                 /* 单例的本地进度表（复合键） */
let metaStore = {};              /* albumMeta（root|albumId → {title,...}） */
const pushed = [];               /* 活动库上报的 patch */
const synced = [];               /* 别的库上报的 [libId, map] */

FM.db = {
  progress: () => pstore,
  setProgress: v => { pstore = v; },
  touch() {},
  index: id => (id === 'A' ? CACHE_A : id === 'B' ? CACHE_B : null),
  albumMeta: () => metaStore,
  durations: () => ({})
};
FM.fs = {
  libs: () => [{ id: 'A' }, { id: 'B' }],
  active: () => ({ id: 'A', name: 'A', path: '/A' }),
  pushMeta: patch => { pushed.push(patch); return true; },
  syncProgressLib: (lib, map) => { synced.push([lib, map]); return true; }
};
FM.store = { read: (k, d) => (d === undefined ? null : d), write() {}, touch() {} };
FM.media = { kindOf: ext => (/^(mp3|m4a|aac|flac|wav|ogg|opus|wma)$/.test(String(ext)) ? 'audio' : 'video') };

require('../js/library.js');
const L = FM.lib;
L.prime('A');                    /* 活动库设为 A */

function reset() { pstore = {}; metaStore = {}; pushed.length = 0; synced.length = 0; }

test('撞名不再互相覆盖：同一 trackId 在两个库各存各的', () => {
  reset();
  L.setProgress('same', 30, 100, false, 1000);        /* 活动库 A */
  L.setProgress('same', 60, 100, false, 1001, 'B');   /* 显式写到 B */
  assert.equal(L.progressOf('same').p, 30, '默认读活动库 A');
  assert.equal(L.progressOf('same', 'B').p, 60, '指定 B 读到 B 的记录');
  assert.ok(pstore['A\u0001same'] && pstore['B\u0001same'], '两个库各有一条复合键记录');
  assert.equal(pstore['same'], undefined, '不应再有裸键');
});

test('progressEntries：同名曲目在历史里各自成条、各自还原到所属库', () => {
  reset();
  L.setProgress('same', 30, 100, false, 1000);
  L.setProgress('same', 60, 100, false, 1001, 'B');
  const rows = L.progressEntries().filter(e => e.trackId === 'same');
  assert.equal(rows.length, 2, '同名曲目应拆成两条，而非合并成一条');
  assert.deepEqual(rows.map(e => e.libId).sort(), ['A', 'B']);
  rows.forEach(e => {
    assert.equal(e.track.id, 'same');
    assert.ok(e.album, '应带出所属专辑，历史行才能显示专辑名/封面');
  });
  const a = rows.find(e => e.libId === 'A');
  const b = rows.find(e => e.libId === 'B');
  assert.equal(a.rec.p, 30);
  assert.equal(b.rec.p, 60);
  assert.equal(a.album.title, 'A专辑');
  assert.equal(b.album.title, 'B专辑');
});

test('别的库独有的曲目也能在历史里还原（活动库没有它）', () => {
  reset();
  L.setProgress('onlyb', 12, 50, false, 5, 'B');
  const e = L.progressEntries().find(x => x.trackId === 'onlyb');
  assert.ok(e);
  assert.equal(e.libId, 'B');
  assert.equal(e.track.id, 'onlyb');
  assert.ok(e.album);
});

test('裸键老数据：读时兜底，写入时迁移到复合键并清掉裸键', () => {
  reset();
  pstore['leg'] = { p: 5, d: 10, t: 1 };
  assert.equal(L.progressOf('leg').p, 5, '老数据裸键可读');
  L.setProgress('leg', 7, 10, false, 2);
  assert.ok(pstore['A\u0001leg'], '应迁移到活动库复合键');
  assert.equal(pstore['leg'], undefined, '裸键应被清掉，避免历史重复');
  assert.equal(L.progressOf('leg').p, 7);
});

test('删除只影响指定库：删除活动库的记录不误伤别的库', () => {
  reset();
  L.setProgress('same', 30, 100, false, 1);
  L.setProgress('same', 60, 100, false, 2, 'B');
  assert.ok(L.removeProgress('same'));                 /* 默认活动库 A */
  assert.equal(L.progressOf('same'), null, 'A 的记录已删');
  assert.equal(L.progressOf('same', 'B').p, 60, 'B 的记录不能连带删掉');
  assert.ok(pushed.some(p => p.progress && p.progress['same']), '活动库应收到删除墓碑');
});

test('删除别的库的记录：本地删掉并给那个库推墓碑', () => {
  reset();
  L.setProgress('onlyb', 12, 50, false, 5, 'B');
  assert.ok(L.removeProgress('onlyb', 'B'));
  assert.equal(L.progressOf('onlyb', 'B'), null);
  assert.ok(synced.some(s => s[0] === 'B' && s[1] && s[1]['onlyb']), '应把墓碑推到 B 库');
});

test('progressForLib：只返回该库的裸键视图（给统计/继续收听用）', () => {
  reset();
  L.setProgress('onlya', 9, 20, false, 3);      /* 活动库 A */
  L.setProgress('onlyb', 4, 20, false, 4, 'B'); /* B 库 */
  assert.equal(L.progressForLib()['onlya'].p, 9);
  assert.equal(L.progressForLib()['onlyb'], undefined, 'A 的视图不含 B 的曲目');
  assert.equal(L.progressForLib('B')['onlyb'].p, 4);
  assert.equal(L.progressForLib('B')['onlya'], undefined);
});

test('别库专辑名以用户整理过的 albumMeta 标题为准（P3）', () => {
  reset();
  metaStore['/x|albumB'] = { title: 'B改名专辑' };
  L.setProgress('onlyb', 12, 50, false, 5, 'B');
  const e = L.progressEntries().find(x => x.trackId === 'onlyb');
  assert.ok(e && e.album);
  assert.equal(e.album.title, 'B改名专辑', '应用整理后的标题，而不是索引原名');
  assert.equal(e.album.id, 'albumB');
});
