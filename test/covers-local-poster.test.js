/* covers.js 的本地海报兜底：.fm-covers 没有条目时用 album.localPoster；
   支持桌面端 fm:// 地址、服务端 /api/cover/@local/ 地址（带库），跨库只读也能用。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');

global.window = global.window || {};
const FM = (global.window.FM = global.window.FM || {});

const albums = [
  { id: 'a1', dirName: '流浪地球2 (2023)', key: '科幻/流浪地球2 (2023)', seed: 1, localPoster: '科幻/流浪地球2 (2023)/poster.jpg' },
  { id: 'a2', dirName: '沙丘 (2021)', key: '科幻/沙丘 (2021)', seed: 2, localPoster: '科幻/沙丘 (2021)/沙丘.jpg' },
  { id: 'a3', dirName: '无封面 (2020)', key: '科幻/无封面 (2020)', seed: 3 }
];
const INDEXES = {
  movie: { '沙丘 (2021)': { file: 'dune.jpg' } },
  lb: {}
};
FM.fs = {
  activeId: 'movie',
  native: false,
  server: true,
  remote: false,
  async apiFetch(url) {
    const m = /libId=([^&]+)/.exec(url || '');
    const id = m ? decodeURIComponent(m[1]) : 'movie';
    return { ok: true, async json() { return INDEXES[id] || {}; } };
  },
  async signedUrl(p, libId) { return p + (p.indexOf('?') >= 0 ? '&' : '?') + 'libId=' + encodeURIComponent(libId === undefined ? 'movie' : libId); }
};
FM.lib = {
  albums: () => albums,
  view(id) { return { albums: () => (id === 'lb' ? [{ id: 'b1', dirName: '龙猫 (1988)', key: '动画/龙猫 (1988)', localPoster: '动画/龙猫 (1988)/folder.jpg' }] : []) }; }
};

require('../js/covers.js');
const C = FM.covers;

test('本地海报：无 .fm-covers 条目时用同目录海报；有索引封面时索引优先', async () => {
  await C.load();
  C.apply();
  assert.ok(albums[0].cover && albums[0].cover.indexOf('/api/cover/@local/') === 0, '应回退到本地海报：' + albums[0].cover);
  assert.ok(albums[0].cover.indexOf('%E6%B5%81%E6%B5%AA%E5%9C%B0%E7%90%832%20(2023)/poster.jpg') >= 0, '相对路径逐段 URL 编码');
  assert.ok(albums[0].cover.indexOf('libId=movie') >= 0, '地址必须带库');
  assert.ok(albums[1].cover && albums[1].cover.indexOf('/api/cover/dune.jpg') === 0, '.fm-covers 里的封面优先于同目录海报');
  assert.equal(albums[2].cover, null, '两者都没有就保持 null（界面退回首字渐变）');
});

test('本地海报：跨库只读的专辑同样能命中', async () => {
  const ok = await C.ensureLib('lb');
  assert.equal(ok, true);
  const url = C.forAlbum({ dirName: '龙猫 (1988)', localPoster: '动画/龙猫 (1988)/folder.jpg' }, 'lb');
  assert.ok(url && url.indexOf('/api/cover/@local/') === 0, '应拿到本地海报地址：' + url);
  assert.ok(url.indexOf('libId=lb') >= 0, '地址必须带 B 库');
  assert.equal(C.forAlbum({ dirName: '无封面 (2020)' }, 'lb'), null);
});

test('本地海报：桌面端拼 fm://app/__cover/@local 地址（同步生效）', () => {
  FM.fs.native = true;
  FM.fs.server = false;
  const url = C.forAlbum({ dirName: 'x', localPoster: '科幻/沙丘 (2021)/沙丘.jpg' }, 'lb');
  assert.equal(url, 'fm://app/__cover/@local/%E7%A7%91%E5%B9%BB/%E6%B2%99%E4%B8%98%20(2021)/%E6%B2%99%E4%B8%98.jpg?lib=lb');
  FM.fs.native = false;
  FM.fs.server = true;
});
