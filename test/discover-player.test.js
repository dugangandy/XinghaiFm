/* 发现页沉浸播放器纯决策 js/discover-player.js（FM.discoverPlayer）：
   - 上滑下一首 / 下滑上一首
   - 位移 ≥ 0.4 屏 或 速度 ≥ 0.3px/ms 才切页，否则回弹
   - 首条下滑 / 无 tail 的末条上滑 → 越界提示；有 tail 的末条上滑 → next（等续批）
   - 越界拖动橡胶带阻尼
   跑法：node --test test/discover-player.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'js/discover-player.js'), 'utf8');

function load() {
  const FM = {};
  const sandbox = { FM: FM, window: { FM: FM }, globalThis: {}, Number: Number, Math: Math, isFinite: isFinite };
  vm.runInNewContext(SRC, sandbox, { filename: 'discover-player.js' });
  return FM.discoverPlayer;
}

test('上滑（dy<0）超阈值 → 下一首', function () {
  const D = load();
  const r = D.decide({ dy: -400, dt: 250, H: 800, index: 0, len: 5, hasTail: false });
  assert.strictEqual(r.action, 'next');
  assert.strictEqual(r.dir, 1);
});

test('下滑（dy>0）超阈值 → 上一首', function () {
  const D = load();
  const r = D.decide({ dy: 400, dt: 250, H: 800, index: 2, len: 5, hasTail: false });
  assert.strictEqual(r.action, 'prev');
  assert.strictEqual(r.dir, -1);
});

test('位移不足但速度快（一甩）也切页', function () {
  const D = load();
  /* 位移 80px（< 320），但 80/100ms = 0.8px/ms >= 0.3 */
  const r = D.decide({ dy: -80, dt: 100, H: 800, index: 0, len: 5, hasTail: false });
  assert.strictEqual(r.action, 'next');
});

test('位移与速度都不够 → 回弹', function () {
  const D = load();
  const r = D.decide({ dy: -100, dt: 900, H: 800, index: 0, len: 5, hasTail: false });
  assert.strictEqual(r.action, 'snap');
  assert.strictEqual(r.dir, 0);
});

test('轻点（< 8px）不切歌', function () {
  const D = load();
  assert.strictEqual(D.decide({ dy: -3, dt: 10, H: 800, index: 0, len: 5, hasTail: true }).action, 'snap');
});

test('第一条下滑 → 越界提示（edge first）', function () {
  const D = load();
  const r = D.decide({ dy: 500, dt: 200, H: 800, index: 0, len: 5, hasTail: false });
  assert.strictEqual(r.action, 'edge');
  assert.strictEqual(r.why, 'first');
});

test('末条上滑：有 tail → next（等续批），无 tail → 越界提示', function () {
  const D = load();
  const tail = D.decide({ dy: -500, dt: 200, H: 800, index: 4, len: 5, hasTail: true });
  assert.strictEqual(tail.action, 'next');
  assert.strictEqual(tail.why, 'tail');
  const noTail = D.decide({ dy: -500, dt: 200, H: 800, index: 4, len: 5, hasTail: false });
  assert.strictEqual(noTail.action, 'edge');
  assert.strictEqual(noTail.why, 'last');
});

test('空列表不动作', function () {
  const D = load();
  assert.strictEqual(D.decide({ dy: -500, dt: 100, H: 800, index: 0, len: 0, hasTail: false }).action, 'none');
});

test('越界拖动按 0.35 阻尼，其它区间跟手 1:1', function () {
  const D = load();
  assert.strictEqual(D.rubber({ dy: 100, index: 0, len: 5, hasTail: false }), 35);
  assert.strictEqual(D.rubber({ dy: -100, index: 0, len: 5, hasTail: false }), -100);
  assert.strictEqual(D.rubber({ dy: -100, index: 4, len: 5, hasTail: false }), -35);
  assert.strictEqual(D.rubber({ dy: -100, index: 4, len: 5, hasTail: true }), -100);
});
