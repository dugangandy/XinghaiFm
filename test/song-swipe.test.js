/* 音乐全屏播放器滑动切歌纯规则 js/song-swipe.js（FM.songSwipe）：
   - 列表循环首尾回绕、单曲循环/不循环边界、随机模式占位、心动队尾续批
   - 混合队列/单曲/空队列不切
   - 松手判定与阻尼复用发现页阈值
   跑法：node --test test/song-swipe.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DISCOVER = fs.readFileSync(path.join(ROOT, 'js/discover-player.js'), 'utf8');
const SRC = fs.readFileSync(path.join(ROOT, 'js/song-swipe.js'), 'utf8');

function load() {
  const FM = {};
  const sandbox = { FM: FM, window: { FM: FM }, globalThis: {}, Number: Number, Math: Math, isFinite: isFinite };
  vm.runInNewContext(DISCOVER, sandbox, { filename: 'discover-player.js' });
  vm.runInNewContext(SRC, sandbox, { filename: 'song-swipe.js' });
  return { S: FM.songSwipe, D: FM.discoverPlayer };
}

function music(id) { return { id: id, music: true }; }
function book(id) { return { id: id, title: id }; }

test('列表循环：中间位置上下都有已知邻页', function () {
  const { S } = load();
  const q = [music('a'), music('b'), music('c')];
  const p = S.plan({ queue: q, index: 1, loop: 'all' });
  assert.equal(p.ok, true);
  assert.equal(p.prev.kind, 'known');
  assert.equal(p.prev.track.id, 'a');
  assert.equal(p.next.kind, 'known');
  assert.equal(p.next.track.id, 'c');
});

test('列表循环：第一首下滑绕到末项，末项上滑绕回首项', function () {
  const { S } = load();
  const q = [music('a'), music('b'), music('c')];
  const p0 = S.plan({ queue: q, index: 0, loop: 'all' });
  assert.equal(p0.prev.ok, true);
  assert.equal(p0.prev.track.id, 'c');
  const p2 = S.plan({ queue: q, index: 2, loop: 'all' });
  assert.equal(p2.next.ok, true);
  assert.equal(p2.next.track.id, 'a');
});

test('不循环：首尾越界', function () {
  const { S } = load();
  const q = [music('a'), music('b')];
  const p0 = S.plan({ queue: q, index: 0, loop: 'one' });
  assert.equal(p0.prev.ok, false);
  assert.equal(p0.prev.kind, 'edge');
  const p1 = S.plan({ queue: q, index: 1, loop: 'one' });
  assert.equal(p1.next.ok, false);
  assert.equal(p1.next.kind, 'edge');
});

test('随机模式：下一首可切但未知，上一首仍按队列顺序', function () {
  const { S } = load();
  const q = [music('a'), music('b'), music('c')];
  const p = S.plan({ queue: q, index: 1, loop: 'shuffle' });
  assert.equal(p.next.ok, true);
  assert.equal(p.next.kind, 'wait');
  assert.equal(p.next.track, undefined);
  assert.equal(p.prev.ok, true);
  assert.equal(p.prev.track.id, 'a');
});

test('心动队尾：可上滑等续批（占位页）；无续批则越界', function () {
  const { S } = load();
  const q = [music('a'), music('b')];
  const tail = S.plan({ queue: q, index: 1, loop: 'one', heartSession: true });
  assert.equal(tail.next.ok, true);
  assert.equal(tail.next.kind, 'wait');
  const noTail = S.plan({ queue: q, index: 1, loop: 'one', heartSession: false });
  assert.equal(noTail.next.ok, false);
  assert.equal(noTail.next.kind, 'edge');
});

test('单曲队列 / 空队列 / 下标越界：不切', function () {
  const { S } = load();
  const one = S.plan({ queue: [music('a')], index: 0, loop: 'all' });
  assert.equal(one.prev.ok, false);
  assert.equal(one.next.ok, false);
  assert.equal(S.plan({ queue: [], index: 0 }).ok, false);
  assert.equal(S.plan({ queue: [music('a'), music('b')], index: 5 }).ok, false);
});

test('混合队列：相邻项不是音乐时 blocked，不跨模式切', function () {
  const { S } = load();
  const q = [music('a'), book('b'), music('c')];
  assert.equal(S.plan({ queue: q, index: 0, loop: 'all' }).next.kind, 'blocked');
  assert.equal(S.plan({ queue: q, index: 2, loop: 'all' }).prev.kind, 'blocked');
  assert.equal(S.plan({ queue: q, index: 1, loop: 'all' }).ok, false, '当前曲不是音乐不启用');
  assert.equal(S.plan({ queue: q, index: 0, loop: 'all' }).next.ok, false);
});

test('当前曲不在队列或非音乐：plan 失败，decide 返回 none', function () {
  const { S } = load();
  const q = [music('a')];
  const bad = S.plan({ queue: q, index: 0, isMusic: () => false });
  assert.equal(bad.ok, false);
  const dec = S.decide({ dy: -300, dt: 100, H: 800, plan: bad });
  assert.equal(dec.action, 'none');
});

test('松手判定沿用发现页阈值：过位移/过速度翻页，否则回弹', function () {
  const { S } = load();
  const q = [music('a'), music('b'), music('c')];
  const p = S.plan({ queue: q, index: 1, loop: 'all' });
  assert.equal(S.decide({ dy: -400, dt: 300, H: 800, plan: p }).action, 'next');
  assert.equal(S.decide({ dy: 400, dt: 300, H: 800, plan: p }).action, 'prev');
  assert.equal(S.decide({ dy: -80, dt: 100, H: 800, plan: p }).action, 'next', '快速一甩');
  assert.equal(S.decide({ dy: -100, dt: 900, H: 800, plan: p }).action, 'snap');
  assert.equal(S.decide({ dy: -3, dt: 10, H: 800, plan: p }).action, 'snap', '轻点不切');
});

test('单边可切：不可切方向的滑动仍判越界', function () {
  const { S } = load();
  const q = [music('a'), music('b')];
  const p = S.plan({ queue: q, index: 0, loop: 'one' });
  assert.equal(S.decide({ dy: 400, dt: 100, H: 800, plan: p }).action, 'edge');
  assert.equal(S.decide({ dy: -400, dt: 100, H: 800, plan: p }).action, 'next');
});

test('越界拖动按 0.35 阻尼，越界不可切时减速', function () {
  const { S } = load();
  const q = [music('a'), music('b'), music('c')];
  const mid = S.plan({ queue: q, index: 1, loop: 'all' });
  assert.equal(S.rubber({ dy: 100, plan: mid }), 100);
  assert.equal(S.rubber({ dy: -50, plan: mid }), -50);
  const first = S.plan({ queue: q, index: 0, loop: 'one' });
  assert.equal(S.rubber({ dy: 100, plan: first }), 35);
  assert.equal(S.rubber({ dy: -50, plan: first }), -50, '可切方向 1:1 跟手');
});
