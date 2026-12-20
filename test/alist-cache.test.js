/* 直链短缓存：TTL 命中 / 过期回源 / 并发 single-flight / 失败不缓存 / 前缀清理。
   跑法：node --test test/alist-cache.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const A = require('../tools/alist');

const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

test('cachedLookup：TTL 内命中缓存，不再重复回源', async function () {
  A.clearRawCache();
  let calls = 0;
  const load = async function () { calls++; return { u: 'link-' + calls }; };
  const a = await A.cachedLookup('l1|a.mp4', load, 1000);
  const b = await A.cachedLookup('l1|a.mp4', load, 1000);
  assert.equal(calls, 1, '第二次应命中缓存');
  assert.deepEqual(a, b);
  assert.deepEqual(b, { u: 'link-1' });

  A.clearRawCache();
  const c = await A.cachedLookup('l1|a.mp4', load, 1000);
  assert.equal(calls, 2, '清理后应重新回源');
  assert.deepEqual(c, { u: 'link-2' });
});

test('cachedLookup：并发请求合并成一次回源（single-flight）', async function () {
  A.clearRawCache();
  let calls = 0;
  const load = async function () {
    calls++;
    await sleep(30);
    return { u: 'same' };
  };
  const out = await Promise.all([
    A.cachedLookup('l1|b.mp4', load, 1000),
    A.cachedLookup('l1|b.mp4', load, 1000),
    A.cachedLookup('l1|b.mp4', load, 1000)
  ]);
  assert.equal(calls, 1, '三个并发请求只应打一次上游');
  out.forEach(function (x) { assert.deepEqual(x, { u: 'same' }); });
});

test('cachedLookup：过期后重新回源', async function () {
  A.clearRawCache();
  let calls = 0;
  const load = async function () { calls++; return calls; };
  assert.equal(await A.cachedLookup('l1|c.mp4', load, 20), 1);
  assert.equal(await A.cachedLookup('l1|c.mp4', load, 20), 1);
  await sleep(40);
  assert.equal(await A.cachedLookup('l1|c.mp4', load, 20), 2);
  assert.equal(calls, 2);
});

test('cachedLookup：失败不缓存，也不把后续请求挂在坏 Promise 上', async function () {
  A.clearRawCache();
  let calls = 0;
  const bad = async function () { calls++; throw new Error('boom'); };
  await assert.rejects(function () { return A.cachedLookup('l1|d.mp4', bad, 1000); }, /boom/);
  const ok = async function () { calls++; return 'ok'; };
  assert.equal(await A.cachedLookup('l1|d.mp4', ok, 1000), 'ok');
  assert.equal(calls, 2, '失败后下一次应重新尝试');
});

test('clearRawCache：按前缀只清对应库的条目', async function () {
  A.clearRawCache();
  let n = 0;
  const mk = function () { const v = ++n; return async function () { return v; }; };
  assert.equal(await A.cachedLookup('l1|x.mp4', mk(), 1000), 1);
  assert.equal(await A.cachedLookup('l2|x.mp4', mk(), 1000), 2);
  A.clearRawCache('l1');
  assert.equal(await A.cachedLookup('l1|x.mp4', mk(), 1000), 3, 'l1 应被清掉');
  assert.equal(await A.cachedLookup('l2|x.mp4', mk(), 1000), 2, 'l2 不应受影响');
});
