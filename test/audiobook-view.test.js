/* 本地有声书浏览态纯逻辑 js/audiobook-view.js（FM.audiobookView）：
   - 分组：「其他」映射、空分类过滤、顺序
   - 选中分组回落与续播点（未听完、>10 秒、不贴结尾、取最近）
   - 分类下继续收听专辑选择、分批加载
   跑法：node --test test/audiobook-view.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'js/audiobook-view.js'), 'utf8');

function load() {
  const FM = {};
  const sandbox = { FM: FM, window: { FM: FM } };
  vm.runInNewContext(SRC, sandbox, { filename: 'audiobook-view.js' });
  return FM.audiobookView;
}

test('groups：有专辑的分类按原顺序保留，空分类过滤，未分类 / 全部统一显示「其他」', function () {
  const V = load();
  const a = { id: 'a1' };
  const b = { id: 'b1' };
  const c = { id: 'c1' };
  const out = V.groups([
    { id: 'lit', name: '文学', albums: [a, b] },
    { id: 'empty', name: '空分类', albums: [] },
    { id: '__uncat', name: '未分类', albums: [c] },
    { id: 'hist', name: '历史' }
  ]);
  assert.deepEqual(out.map(function (g) { return [g.id, g.label, g.albums.length]; }), [
    ['lit', '文学', 2],
    ['__uncat', '其他', 1]
  ]);
  assert.deepEqual(V.groups([{ id: '__all', name: '全部专辑', albums: [a] }]).map(function (g) { return g.label; }), ['其他']);
  assert.deepEqual(V.groups(null), []);
  assert.deepEqual(V.groups([]), []);
});

test('pickGroup：命中返回对应分组，失配回落第一个，空列表返回 null', function () {
  const V = load();
  const g1 = { id: 'a', albums: [1] };
  const g2 = { id: 'b', albums: [2] };
  const list = [g1, g2];
  assert.equal(V.pickGroup(list, 'b'), g2);
  assert.equal(V.pickGroup(list, 'missing'), g1);
  assert.equal(V.pickGroup(list, ''), g1);
  assert.equal(V.pickGroup([], 'a'), null);
});

test('resumeEntry：听完 / 不足 10 秒 / 贴近结尾 / p.t 为 0 的都不算，取最近的未完记录', function () {
  const V = load();
  const tracks = ['t1', 't2', 't3', 't4', 't5', 't6'].map(function (id) { return { id: id, title: id }; });
  const p5 = { p: 30, d: 100, t: 200 };
  const pm = {
    t1: { p: 20, d: 100, t: 100 },
    t2: { p: 50, d: 100, t: 900, done: true },
    t3: { p: 5, d: 100, t: 800 },
    t4: { p: 95, d: 100, t: 700 },
    t5: p5,
    t6: { p: 40, d: 200, t: 0 }
  };
  const hit = V.resumeEntry(tracks, pm);
  assert.equal(hit.t.id, 't5');
  assert.equal(hit.p, p5, '返回原始进度记录');

  assert.equal(V.resumeEntry(tracks, { t1: { p: 40, d: 100, t: 0 } }), null, 'p.t 为 0 不参与');
  assert.equal(V.resumeEntry(tracks, {}), null);
  assert.equal(V.resumeEntry([], pm), null);
});

test('resumeEntry：缺少时长时只看已播秒数与时间，不按结尾截断', function () {
  const V = load();
  const tracks = [{ id: 'a' }, { id: 'b' }];
  const hit = V.resumeEntry(tracks, {
    a: { p: 12, t: 50 },
    b: { p: 18, t: 80 }
  });
  assert.equal(hit.t.id, 'b');
  assert.equal(hit.p.p, 18);
});

test('pickContinue：在分类专辑里选续播点最近活跃的一张，忽略没有在听记录的专辑', function () {
  const V = load();
  const albums = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const byAlbum = {
    a: [{ id: 'a1' }, { id: 'a2' }],
    b: [{ id: 'b1' }],
    c: [{ id: 'c1' }]
  };
  const pm = {
    a1: { p: 20, d: 100, t: 100 },
    a2: { p: 30, d: 100, t: 120 },
    b1: { p: 42, d: 100, t: 300 },
    c1: { p: 90, d: 100, t: 999, done: true }
  };
  const hit = V.pickContinue(albums, function (id) { return byAlbum[id]; }, pm);
  assert.equal(hit.a.id, 'b');
  assert.equal(hit.t.id, 'b1');
  assert.equal(hit.p, pm.b1);

  assert.equal(V.pickContinue(albums, function (id) { return byAlbum[id]; }, {}), null);
  assert.equal(V.pickContinue([], function () { return []; }, pm), null);
});

test('batch：返回当前批次与剩余数量，越界与空列表安全', function () {
  const V = load();
  const list = ['1', '2', '3', '4', '5'];
  assert.deepEqual(V.batch(list, 0, 2), { items: ['1', '2'], rest: 3 });
  assert.deepEqual(V.batch(list, 2, 2), { items: ['3', '4'], rest: 1 });
  assert.deepEqual(V.batch(list, 4, 2), { items: ['5'], rest: 0 });
  assert.deepEqual(V.batch(list, 99, 2), { items: [], rest: 0 });
  assert.deepEqual(V.batch([], 0, 10), { items: [], rest: 0 });
  assert.deepEqual(V.batch(list, 0, 0), { items: ['1'], rest: 4 }, '批次大小兜底为 1');
});
