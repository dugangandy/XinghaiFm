/* library.js 的 search / searchAll：只用最小桩，不依赖 DOM / 后端。
   覆盖：打分排序、跨库聚合、隐藏口径、scope 派生、缓存失效、脏索引容错。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');

global.window = global.window || {};
require('../js/util.js');
require('../js/pinyin-data.js');
require('../js/search.js');
const FM = global.window.FM;

const mem = {}, metas = {}, indexes = {};
FM.store = {
  read(k, d) { return k in mem ? mem[k] : d; },
  write(k, v) { mem[k] = v; },
  touch() {}
};
FM.db = {
  albumMeta() { return metas; },
  setAlbumMeta(m) {
    if (m === metas) return;         /* 真实实现是落盘；这里本来就是同一个对象 */
    Object.keys(metas).forEach(k => delete metas[k]);
    Object.assign(metas, m);
  },
  durations() { return {}; },
  progress() { return {}; },
  catsFor() { return []; },
  setCatsFor() {},
  indexMode() { return 'flat'; },
  saveIndexNow(id, idx) { indexes[id] = JSON.parse(JSON.stringify(idx)); return { ok: true, chars: 0 }; },
  index(id) { return indexes[id] || null; },
  touch() {}
};
/* 结果页按 音频 / 视频 分标签，限量也得按 kind 分开算：桩要能区分扩展名 */
FM.media = { kindOf: ext => (ext === 'mp4' || ext === 'mov' || ext === 'mkv' ? 'video' : 'audio') };
const libs = [
  { id: 'la', name: '库A' },
  { id: 'lb', name: '库B' },
  { id: 'lc', name: '库C' }
];
FM.fs = {
  activeId: 'la',
  libs() { return libs; },
  favIds: new Set(),
  favTrackIds: new Set(),
  serverReached: false,
  isAdmin: true,
  pushMeta() {}
};
require('../js/library.js');
const L = FM.lib;

function mkScan(libId, root, dirs) {
  const files = [];
  dirs.forEach(function (d) {
    d[1].forEach(function (n) {
      files.push({ rel: d[0] + '/' + n + '.mp3', name: n + '.mp3', ext: 'mp3', size: 100, mtime: 1, depth: 1 });
    });
  });
  return { libId, root, rootName: root, scannedAt: 1000, dirMode: 'flat', files };
}

const scanA = mkScan('la', '/libA', [['三体', ['01', '02']], ['平凡的世界', ['01']]]);
const scanB = mkScan('lb', '/libB', [['三体·全集', ['三体序曲', '02']], ['明朝那些事', ['01']]]);
L.build(scanA);
L.build(scanB);
L.build(scanA);          /* 切回 A，两个库的 index 缓存都在 */

test('search：全拼命中专辑，精确标题排在目录名命中之前', () => {
  const res = L.search('santi');
  assert.ok(res.albums.length >= 1);
  assert.equal(res.albums[0].title, '三体');
  assert.ok(L.search('pfdsj').albums.some(a => a.title === '平凡的世界'));
});

test('searchAll：当前库在前，其它库索引缓存也参与，未建索引的库单独提示', () => {
  const res = L.searchAll('santi');
  assert.ok(res.albums.length >= 2);
  assert.equal(res.albums[0].self, true);
  assert.equal(res.albums[0].libId, 'la');
  assert.ok(res.albums.some(r => r.libId === 'lb'), '库B 的专辑要出现');
  assert.deepEqual(res.pendingLibs.map(l => l.id), ['lc']);
  assert.equal(res.pendingLibs[0].missing, false);
});

test('跨库曲目与当前库同一套匹配：拼音也能搜到别的库里的单集', () => {
  const res = L.searchAll('三体序曲');
  assert.ok(res.tracks.some(r => r.libId === 'lb' && r.track.title === '三体序曲'));
  assert.ok(res.tracks.every(r => !/\.mp3$/.test(r.track.title)), '匹配的是去扩展名的标题');
  assert.ok(L.searchAll('santi').tracks.some(r => r.libId === 'lb' && r.track.title === '三体序曲'),
    '拼音查询也要能命中跨库单集');
});

test('scope=cur 只返回当前库，且由全量缓存派生', () => {
  const res = L.searchAll('santi', { scope: 'cur' });
  assert.ok(res.albums.length >= 1);
  assert.ok(res.albums.every(r => r.self && r.libId === 'la'));
  assert.deepEqual(res.pendingLibs, []);
});

test('隐藏口径统一：默认排除隐藏专辑及其单集，showHidden 才出现', () => {
  const bIdx = indexes.lb;
  /* 索引是 v2 紧凑格式，曲目/专辑的字段要经过 indexAlbums 还原 */
  const bAlbum = L.indexAlbums(bIdx).find(a => a.title.indexOf('三体') >= 0);
  const key = bIdx.root + '|' + bAlbum.id;
  metas[key] = { root: bIdx.root, hidden: 1 };
  L.invalidateSearch();                /* 真实路径是 setMeta / refreshMeta / pullMeta */

  const hidden = L.searchAll('santi');
  assert.ok(!hidden.albums.some(r => r.libId === 'lb'), '隐藏专辑不该出现');
  const shown = L.searchAll('santi', { showHidden: true });
  assert.ok(shown.albums.some(r => r.libId === 'lb'), 'showHidden 打开后要能看到');

  const byTitle = L.searchAll('三体序曲');
  assert.ok(!byTitle.tracks.some(r => r.libId === 'lb'), '隐藏专辑的单集也不该被搜出来');
  assert.ok(L.searchAll('三体序曲', { showHidden: true }).tracks.some(r => r.libId === 'lb'));
  delete metas[key];
  L.invalidateSearch();
});

test('setMeta 自己就让缓存失效：当前库隐藏后搜不到，取消隐藏后恢复', () => {
  const a = L.albums().find(x => x.title === '三体');
  L.setMeta(a.id, { hidden: 1 });
  assert.ok(!L.searchAll('santi').albums.some(r => r.self && r.album.id === a.id));
  L.setMeta(a.id, { hidden: 0 });
  assert.ok(L.searchAll('santi').albums.some(r => r.self && r.album.id === a.id));
});

test('元数据变化：缓存失效后，跨库结果里的标题跟着改', () => {
  const bIdx = indexes.lb;
  const ming = L.indexAlbums(bIdx).find(a => a.title === '明朝那些事');
  const key = bIdx.root + '|' + ming.id;
  assert.ok(L.searchAll('明朝那些事').albums.some(r => r.libId === 'lb'));
  assert.equal(L.searchAll('改过的书名').albums.length, 0, '先把这个查询也放进缓存');

  metas[key] = { root: bIdx.root, title: '改过的书名' };
  assert.equal(L.searchAll('改过的书名').albums.length, 0, '缓存未失效时仍是旧结果');
  L.refreshMeta();                     /* 内部会 invalidateSearch */
  const hit = L.searchAll('改过的书名').albums.find(r => r.libId === 'lb');
  assert.ok(hit);
  assert.equal(hit.album.title, '改过的书名');

  delete metas[key];
  L.invalidateSearch();                /* 显式失效也要生效 */
  assert.ok(L.searchAll('明朝那些事').albums.some(r => r.libId === 'lb'));
});

test('老格式索引（v1，无版本号）仍按老字段解析', () => {
  /* 清单格式换过一版：v1 的曲目行带 name / ext，专辑是对象。升版后老缓存不能读废 */
  indexes.lv = {
    root: 'R:LV', rootName: '库V', scannedAt: 1, dirMode: 'flat',
    albums: [{
      id: 'av', key: '专辑V', path: '专辑V', dirCat: '', dirName: '专辑V',
      title: '银河帝国', origTitle: '银河帝国', tags: [], seed: 1, count: 1, size: 1, duration: 3, addedAt: 1
    }],
    tracks: [['tv', 'av', '专辑V/01 基地.mp3', '01 基地.mp3', 'mp3', 1, 1000, 0, 3]]
  };
  libs.push({ id: 'lv', name: '库V' });
  L.invalidateSearch();
  const hit = L.searchAll('基地').tracks.find(x => x.libId === 'lv');
  assert.ok(hit, '老格式的曲目要能被搜到');
  assert.equal(hit.track.name, '01 基地.mp3');
  assert.equal(hit.track.ext, 'mp3');
  assert.equal(hit.albumTitle, '银河帝国');
  libs.pop();
  delete indexes.lv;
  L.invalidateSearch();
});

test('脏索引行不抛错，也不会污染结果', () => {
  indexes.lb.tracks.push(['t-dirty', 999, undefined, undefined]);   /* v2：专辑下标越界 + 缺字段 */
  L.invalidateSearch();
  assert.doesNotThrow(() => L.searchAll('01'));
  indexes.lb.tracks.pop();
});

test('跨库单集限量按音频 / 视频分别算，视频多的库不会把音频挤空', () => {
  /* 老实现是音频 + 视频共用一个 60 条配额：视频排在前面时，音频标签永远是空的 */
  const tracks = [];
  for (let i = 1; i <= 80; i++) {
    const n = String(i).padStart(2, '0');
    tracks.push(['zv' + n, 'az', '合集/合集 视频' + n + '.mp4', '合集 视频' + n + '.mp4', 'mp4', 1, 1000, i, 3]);
    tracks.push(['za' + n, 'az', '合集/合集 音频' + n + '.mp3', '合集 音频' + n + '.mp3', 'mp3', 1, 1000, i + 100, 3]);
  }
  indexes.lz = {
    root: 'R:LZ', rootName: '库Z', scannedAt: 1, dirMode: 'flat',
    albums: [{
      id: 'az', key: '合集', path: '合集', dirCat: '', dirName: '合集',
      title: '合集专辑', origTitle: '合集专辑', tags: [], seed: 1,
      count: tracks.length, size: 1, duration: 3, addedAt: 1
    }],
    tracks
  };
  libs.push({ id: 'lz', name: '库Z' });
  L.invalidateSearch();

  const mine = L.searchAll('合集').tracks.filter(r => r.libId === 'lz');
  assert.equal(mine.filter(r => r.track.kind === 'video').length, 60, '视频各留 60 条');
  assert.equal(mine.filter(r => r.track.kind === 'audio').length, 60, '音频也各留 60 条');

  libs.pop();
  delete indexes.lz;
  L.invalidateSearch();
});

test('当前库搜索同样按 kind 分别限量：音频 / 视频都不被对方挤掉', () => {
  const files = [];
  for (let i = 1; i <= 320; i++) {
    const n = String(i).padStart(3, '0');
    files.push({ rel: '混排/vol 视频' + n + '.mp4', name: 'vol 视频' + n + '.mp4', ext: 'mp4', size: 1, mtime: 1, depth: 1 });
    files.push({ rel: '混排/vol 音频' + n + '.mp3', name: 'vol 音频' + n + '.mp3', ext: 'mp3', size: 1, mtime: 1, depth: 1 });
  }
  L.build({ libId: 'lz2', root: '/libZ2', rootName: 'libZ2', scannedAt: 1, dirMode: 'flat', files });
  L.invalidateSearch();

  const res = L.search('vol');
  assert.equal(res.tracks.filter(t => t.kind === 'video').length, 300, '视频上限 300');
  assert.equal(res.tracks.filter(t => t.kind === 'audio').length, 300, '音频上限 300');

  L.build(scanA);          /* 把当前库还回去，别影响后续用例 */
  L.invalidateSearch();
});

test('当前库的库名用资源库的重命名，而不是扫描目录名', () => {
  /* 真实 fs 有 active()；这里临时补上，模拟「库目录叫 /libA、界面上改名成迅雷下载」。
     只认 rootName 的老实现会让结果页一直显示目录名，改名后也不刷新 */
  L.build(scanA);
  L.invalidateSearch();
  FM.fs.active = () => ({ id: 'la', name: '迅雷下载' });

  const res = L.searchAll('santi');
  assert.equal(res.self.name, '迅雷下载');
  assert.equal(res.albums.find(r => r.self).libName, '迅雷下载', '专辑条目的 libName 也要跟着用显示名');
  assert.equal(L.searchAll('01').tracks.find(r => r.self).libName, '迅雷下载');
  assert.equal(L.searchAll('').self.name, '迅雷下载', '空查询的兜底结构同一口径');

  /* 再改一次名：缓存键带了显示名，不 invalidate 也要立刻反映 */
  FM.fs.active = () => ({ id: 'la', name: '迅雷下载 2' });
  assert.equal(L.searchAll('santi').self.name, '迅雷下载 2');

  /* 没有 active() 的老调用方（别的入口 / 单测桩）：退回索引里的目录名，不抛错 */
  delete FM.fs.active;
  assert.equal(L.searchAll('santi').self.name, '/libA');
});

test('searchMusic：只出音频，纯视频目录与视频曲目不出现', () => {
  const files = [
    { rel: '晴天合集/晴天.mp3', name: '晴天.mp3', ext: 'mp3', size: 100, mtime: 1, depth: 1 },
    { rel: '晴天合集/晴天 MV.mp4', name: '晴天 MV.mp4', ext: 'mp4', size: 100, mtime: 1, depth: 1 },
    { rel: '纯视频/片段.mp4', name: '片段.mp4', ext: 'mp4', size: 100, mtime: 1, depth: 1 }
  ];
  L.build({ libId: 'lmu', root: '/libU', rootName: 'libU', scannedAt: 1, dirMode: 'flat', files });

  const res = L.searchMusic(L, '晴天');
  assert.equal(res.albumCount, 1);
  assert.equal(res.albums[0].title, '晴天合集');
  assert.equal(res.trackCount, 1, '视频曲目不能算进音频结果');
  assert.ok(res.tracks.every(t => t.kind !== 'video'));

  assert.equal(L.searchMusic(L, '纯视频').albumCount, 0, '纯视频目录不该作为专辑命中');
  assert.equal(L.searchMusic(L, '纯视频').trackCount, 0);
  assert.equal(L.searchMusic(L, '片段').trackCount, 0);

  L.build(scanA);
  delete indexes.lmu;
  L.invalidateSearch();
});

test('searchMusic：隐藏口径一致，跨库只读快照同样可搜', () => {
  const files = [
    { rel: '晴天合集/晴天.mp3', name: '晴天.mp3', ext: 'mp3', size: 100, mtime: 1, depth: 1 },
    { rel: '晴天合集/晴天 MV.mp4', name: '晴天 MV.mp4', ext: 'mp4', size: 100, mtime: 1, depth: 1 }
  ];
  L.build({ libId: 'lmu', root: '/libU', rootName: 'libU', scannedAt: 1, dirMode: 'flat', files });
  const album = L.albums().find(a => a.title === '晴天合集');
  const mk = L.rootKey + '|' + album.id;

  L.setMeta(album.id, { hidden: 1 });
  assert.equal(L.searchMusic(L, '晴天').albumCount, 0, '隐藏专辑默认不出现');
  assert.equal(L.searchMusic(L, '晴天').trackCount, 0, '隐藏专辑的曲目也不该出现');
  const shown = L.searchMusic(L, '晴天', { showHidden: true });
  assert.equal(shown.albumCount, 1);
  assert.equal(shown.trackCount, 1);
  L.setMeta(album.id, { hidden: 0 });
  delete metas[mk];

  L.build(scanA);
  const snap = L.view('lmu');
  assert.ok(snap && snap.readonly, '切到别的库后 lmu 应以只读快照参与音乐搜索');
  const sres = L.searchMusic(snap, '晴天');
  assert.equal(sres.albumCount, 1);
  assert.equal(sres.trackCount, 1);
  assert.equal(sres.albums[0].title, '晴天合集');

  delete indexes.lmu;
  L.build(scanA);
  L.invalidateSearch();
});
