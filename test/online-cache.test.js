/* 在线音乐客户端缓存模块 js/online-cache.js（FM.ocache）：
   - 新鲜命中返回克隆、不重复加载
   - swr 过期先返回旧值并后台刷新一次；fresh 过期必须等网络
   - fresh 加载失败才回退保留期内的旧值；refresh 绕过且失败抛错
   - 单飞合并、持久化跨内存失效、用户命名空间隔离、LRU 淘汰、超大条目不落盘
   用内存适配器 + 假时钟，不碰真实 IndexedDB / 网络。跑法：node --test test/online-cache.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'js/online-cache.js'), 'utf8');

function makeAdapter() {
  const map = new Map();
  const clone = function (v) { return JSON.parse(JSON.stringify(v)); };
  return {
    map: map,
    get: async function (k) { const r = map.get(k); return r ? clone(r) : null; },
    put: async function (rec) { map.set(rec.k, clone(rec)); },
    del: async function (k) { map.delete(k); },
    clear: async function () { map.clear(); },
    meta: async function () {
      return Array.from(map.values()).map(function (r) { return { k: r.k, at: r.at, bytes: r.bytes }; })
        .sort(function (a, b) { return a.at - b.at; });
    }
  };
}

function load(cookie) {
  const FM = {};
  const sandbox = {
    FM: FM,
    window: { FM: FM, document: { cookie: cookie || '' } },
    console: console,
    setTimeout: setTimeout
  };
  vm.runInNewContext(SRC, sandbox, { filename: 'online-cache.js' });
  return FM.ocache;
}

function fakeClock(start) {
  let t = start || 1000000;
  return {
    now: function () { return t; },
    advance: function (ms) { t += ms; }
  };
}

test('新鲜命中：返回克隆且不重复加载', async function () {
  const OC = load();
  const I = OC._internals;
  I.setBackend(makeAdapter());
  const clock = fakeClock(1000);
  I.setNow(clock.now);
  let calls = 0;
  const loadFn = async function () { calls++; return { list: [{ name: '晴天' }] }; };

  const a = await OC.lookup('home?x=1', loadFn, { mode: 'fresh', ttl: 1000, keep: 5000 });
  assert.equal(calls, 1);
  assert.equal(a.list[0].name, '晴天');
  a.list[0].name = '被调用方改掉';
  clock.advance(500);
  const b = await OC.lookup('home?x=1', loadFn, { mode: 'fresh', ttl: 1000, keep: 5000 });
  await I.waitIdle();
  assert.equal(calls, 1, '新鲜期内不应再次加载');
  assert.equal(b.list[0].name, '晴天', '返回克隆，缓存不被调用方污染');
});

test('swr 过期：先返回旧值，后台只刷新一次，刷新后读到新值', async function () {
  const OC = load();
  const I = OC._internals;
  I.setBackend(makeAdapter());
  const clock = fakeClock(10000);
  I.setNow(clock.now);
  let calls = 0;
  const loadFn = async function () { calls++; return { lines: [['v' + calls]] }; };

  const first = await OC.lookup('lyric?1', loadFn, { mode: 'swr', ttl: 1000, keep: 10000 });
  assert.equal(first.lines[0][0], 'v1');
  clock.advance(2000);   /* 超过 ttl，仍在 keep 内 */
  const stale = await OC.lookup('lyric?1', loadFn, { mode: 'swr', ttl: 1000, keep: 10000 });
  assert.equal(stale.lines[0][0], 'v1', '过期先返回旧值');
  /* 重复读不重复触发后台刷新（单飞） */
  const stale2 = await OC.lookup('lyric?1', loadFn, { mode: 'swr', ttl: 1000, keep: 10000 });
  assert.equal(stale2.lines[0][0], 'v1');
  await I.waitIdle();
  assert.equal(calls, 2, '后台只刷新一次');
  const fresh = await OC.lookup('lyric?1', loadFn, { mode: 'swr', ttl: 1000, keep: 10000 });
  assert.equal(fresh.lines[0][0], 'v2', '刷新后的缓存生效，且新鲜期内不再加载');
  assert.equal(calls, 2);
});

test('fresh 过期：必须等网络返回新值，不返回旧值', async function () {
  const OC = load();
  const I = OC._internals;
  I.setBackend(makeAdapter());
  const clock = fakeClock(20000);
  I.setNow(clock.now);
  let calls = 0;
  const loadFn = async function () { calls++; return { hot: calls }; };

  const first = await OC.lookup('playlist?1', loadFn, { mode: 'fresh', ttl: 1000, keep: 100000 });
  assert.equal(first.hot, 1);
  clock.advance(1500);
  const second = await OC.lookup('playlist?1', loadFn, { mode: 'fresh', ttl: 1000, keep: 100000 });
  assert.equal(calls, 2);
  assert.equal(second.hot, 2, '动态数据过期后应返回新值而不是旧榜单');
});

test('fresh 加载失败：保留期内回退旧值；refresh 失败仍抛错', async function () {
  const OC = load();
  const I = OC._internals;
  I.setBackend(makeAdapter());
  const clock = fakeClock(30000);
  I.setNow(clock.now);
  let fail = false;
  const loadFn = async function () {
    if (fail) throw new Error('网络不可用');
    return { v: 1 };
  };

  await OC.lookup('home?1', loadFn, { mode: 'fresh', ttl: 1000, keep: 100000 });
  clock.advance(1500);
  fail = true;
  const fallback = await OC.lookup('home?1', loadFn, { mode: 'fresh', ttl: 1000, keep: 100000 });
  assert.equal(fallback.v, 1, '加载失败时保留期内的旧缓存兜底');
  await assert.rejects(
    OC.lookup('home?1', loadFn, { mode: 'fresh', ttl: 1000, keep: 100000, refresh: true }),
    /网络不可用/,
    '手动刷新必须把错误抛给调用方'
  );
  /* 超过保留期后加载失败不再回退 */
  const far = fakeClock(clock.now() + 200000);
  I.setNow(far.now);
  await assert.rejects(OC.lookup('home?1', loadFn, { mode: 'fresh', ttl: 1000, keep: 100000 }), /网络不可用/);
});

test('refresh 成功：绕过读取并覆盖缓存', async function () {
  const OC = load();
  const I = OC._internals;
  I.setBackend(makeAdapter());
  const clock = fakeClock(40000);
  I.setNow(clock.now);
  let calls = 0;
  const loadFn = async function () { calls++; return { v: calls }; };

  await OC.lookup('home?r', loadFn, { mode: 'fresh', ttl: 100000, keep: 200000 });
  const refreshed = await OC.lookup('home?r', loadFn, { mode: 'fresh', ttl: 100000, keep: 200000, refresh: true });
  assert.equal(calls, 2);
  assert.equal(refreshed.v, 2);
  const after = await OC.lookup('home?r', loadFn, { mode: 'fresh', ttl: 100000, keep: 200000 });
  assert.equal(after.v, 2, 'refresh 结果写回缓存');
  assert.equal(calls, 2);
});

test('单飞：同 key 并发加载只发一次，各自拿到独立克隆', async function () {
  const OC = load();
  const I = OC._internals;
  I.setBackend(makeAdapter());
  I.setNow(fakeClock(50000).now);
  let calls = 0;
  let release = null;
  const loadFn = function () {
    calls++;
    return new Promise(function (res) { release = res; });
  };
  const p1 = OC.lookup('search?q=a', loadFn, { mode: 'fresh', ttl: 1000, keep: 5000 });
  const p2 = OC.lookup('search?q=a', loadFn, { mode: 'fresh', ttl: 1000, keep: 5000 });
  await new Promise(function (res) { setTimeout(res, 0); });   /* 等 readEntry 的异步存储读取走完 */
  assert.equal(calls, 1, '并发只加载一次');
  release({ list: [1] });
  const r1 = await p1;
  const r2 = await p2;
  r1.list.push(2);
  assert.deepEqual(r2.list, [1], '并发结果互不污染');
  await I.waitIdle();
});

test('持久化：内存清空后从存储读回；用户命名空间隔离', async function () {
  const OC = load('fm_uid=alice');
  const I = OC._internals;
  const adapter = makeAdapter();
  I.setBackend(adapter);
  I.setNs('alice');
  const clock = fakeClock(60000);
  I.setNow(clock.now);

  await OC.lookup('lyric?42', async function () { return { lines: [['a']] }; }, { mode: 'swr', ttl: 100000, keep: 200000 });
  await I.waitIdle();
  assert.equal(adapter.map.size, 1, '已写入持久层');
  assert.ok(Array.from(adapter.map.keys())[0].indexOf('alice|') === 0, 'key 带 fm 用户名前缀');

  /* 模拟重启：只清内存，保留存储 */
  I.clearMem();
  let calls = 0;
  const back = await OC.lookup('lyric?42', async function () { calls++; return { lines: [['b']] }; }, { mode: 'swr', ttl: 100000, keep: 200000 });
  assert.equal(calls, 0, '从持久层命中，不重新加载');
  assert.deepEqual(back.lines, [['a']]);

  /* 换个 fm 用户：读不到 alice 的缓存 */
  I.clearMem();
  I.setNs('bob');
  const other = await OC.lookup('lyric?42', async function () { calls++; return { lines: [['c']] }; }, { mode: 'swr', ttl: 100000, keep: 200000 });
  assert.equal(calls, 1, '别的命名空间应视为未命中');
  assert.deepEqual(other.lines, [['c']]);
  await I.waitIdle();
});

test('LRU 淘汰与超大条目：超出条数上限淘汰最久写入的；超大值只留内存', async function () {
  const OC = load();
  const I = OC._internals;
  const adapter = makeAdapter();
  I.setBackend(adapter);
  const clock = fakeClock(70000);
  I.setNow(clock.now);

  for (let i = 0; i < 405; i++) {
    clock.advance(1);
    await OC.put('k' + i, { i: i }, { ttl: 100000, keep: 200000 });
  }
  await I.waitIdle();
  const keys = Array.from(adapter.map.keys());
  assert.ok(keys.length <= 400, '持久层条数不超过上限，实际 ' + keys.length);
  assert.ok(!adapter.map.has('k0'), '最旧写入的条目被淘汰');
  assert.ok(adapter.map.has('k404'), '最新写入的保留');

  const before = adapter.map.size;
  const big = { s: 'x'.repeat(1100000) };   /* JSON 约 2.2MB 字符，超 2MB 单条上限 */
  await OC.put('big', big, { ttl: 100000, keep: 200000 });
  await I.waitIdle();
  assert.equal(adapter.map.size, before, '超大条目不落盘');
  const got = await OC.get('big');
  assert.equal(got.s.length, 1100000, '仍可在内存命中');

  const st = await OC.stats();
  assert.ok(st.count > 0 && st.bytes > 0, 'stats 返回条数与估算体积');
});

test('clear 与 stats：清空内存和持久层', async function () {
  const OC = load();
  const I = OC._internals;
  const adapter = makeAdapter();
  I.setBackend(adapter);
  I.setNow(fakeClock(80000).now);
  await OC.put('a', { v: 1 }, { ttl: 1000, keep: 2000 });
  await I.waitIdle();
  assert.equal((await OC.stats()).count, 1);
  await OC.clear();
  assert.equal(adapter.map.size, 0);
  assert.equal(await OC.get('a'), null);
  assert.deepEqual(await OC.stats(), { count: 0, bytes: 0 });
});

test('内存字节上限：超出后按最久未用淘汰，大歌单不会无限常驻', async function () {
  const OC = load();
  const I = OC._internals;
  I.setBackend(null);   /* 仅内存，便于直接观察淘汰 */
  I.setLimits({ memBytes: 1000, memEntries: 100 });
  I.setNow(fakeClock(90000).now);
  const val = function (tag) { return { tag: tag, pad: 'x'.repeat(200) }; };   /* 单条约 440 字节 */
  await OC.put('a', val('a'), { ttl: 100000, keep: 200000 });
  await OC.put('b', val('b'), { ttl: 100000, keep: 200000 });
  assert.equal((await OC.get('a')).tag, 'a');   /* 读 a：a 变成最近使用 */
  await OC.put('c', val('c'), { ttl: 100000, keep: 200000 });   /* 超字节上限 */
  assert.equal(await OC.get('b'), null, '最久未用的内存条目被淘汰');
  assert.equal((await OC.get('a')).tag, 'a', '刚读过的 a 保留');
  assert.equal((await OC.get('c')).tag, 'c');
  assert.equal(I.mem.size, 2);
});

test('skip：命中条件的结果不写缓存（空歌词不卡住）', async function () {
  const OC = load();
  const I = OC._internals;
  const adapter = makeAdapter();
  I.setBackend(adapter);
  I.setNow(fakeClock(95000).now);
  let calls = 0;
  const empty = async function () { calls++; return { lines: [] }; };
  const skip = function (v) { return !v || !Array.isArray(v.lines) || !v.lines.length; };
  await OC.lookup('lyric?empty', empty, { mode: 'swr', ttl: 100000, keep: 200000, skip: skip });
  await OC.lookup('lyric?empty', empty, { mode: 'swr', ttl: 100000, keep: 200000, skip: skip });
  await I.waitIdle();
  assert.equal(calls, 2, '空结果每次重新请求，不缓存');
  assert.equal(adapter.map.size, 0, '空结果不落盘');
  assert.equal(I.mem.size, 0, '空结果不驻留内存');
  /* 有歌词后正常缓存 */
  const good = async function () { calls++; return { lines: [[1, 'a']] }; };
  await OC.lookup('lyric?empty', good, { mode: 'swr', ttl: 100000, keep: 200000, skip: skip });
  const again = await OC.lookup('lyric?empty', good, { mode: 'swr', ttl: 100000, keep: 200000, skip: skip });
  assert.equal(calls, 3);
  assert.deepEqual(again.lines, [[1, 'a']]);
});

test('命名空间隔离：stats 只统计当前用户，clear 只清当前用户', async function () {
  const OC = load();
  const I = OC._internals;
  const adapter = makeAdapter();
  I.setBackend(adapter);
  I.setNow(fakeClock(100000).now);
  I.setNs('alice');
  await OC.put('k', { who: 'alice' }, { ttl: 100000, keep: 200000 });
  await I.waitIdle();
  I.clearMem();
  I.setNs('bob');
  await OC.put('k', { who: 'bob' }, { ttl: 100000, keep: 200000 });
  await I.waitIdle();
  assert.equal(adapter.map.size, 2);
  assert.equal((await OC.stats()).count, 1, 'bob 只看到自己那一条');
  await OC.clear();
  assert.equal((await OC.stats()).count, 0);
  assert.equal(adapter.map.size, 1, 'alice 的缓存还在');
  I.setNs('alice');
  assert.deepEqual(await OC.get('k'), { who: 'alice' });
});

test('持久层 LRU：本会话读过的旧条目不会被当成最旧淘汰', async function () {
  const OC = load();
  const I = OC._internals;
  const adapter = makeAdapter();
  I.setBackend(adapter);
  I.setLimits({ entries: 2, memEntries: 10, total: 10 * 1024 * 1024 });
  const clock = fakeClock(120000);
  I.setNow(clock.now);
  await OC.put('a', { v: 'a' }, { ttl: 100000, keep: 200000 }); clock.advance(10);
  await OC.put('b', { v: 'b' }, { ttl: 100000, keep: 200000 }); clock.advance(10);
  await I.waitIdle();
  clock.advance(1000);
  assert.equal((await OC.get('a')).v, 'a');   /* 读 a：内存 at 更新 */
  clock.advance(10);
  await OC.put('c', { v: 'c' }, { ttl: 100000, keep: 200000 });   /* 第 3 条，超条数上限 */
  await I.waitIdle();
  assert.deepEqual(Array.from(adapter.map.keys()).sort(), ['a', 'c'], 'b 最久未用被淘汰，刚读过的 a 保留');
});
