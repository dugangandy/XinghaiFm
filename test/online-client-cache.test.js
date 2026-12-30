/* js/online.js 接入客户端缓存后的行为（配合 js/online-cache.js）：
   - 二次调用命中缓存、不重复请求
   - 动态数据（home/playlist）过期后重新请求并返回新值
   - refresh 绕过缓存重新请求并写回
   - url / status 永不缓存
   - 缓存 key 规范化（去 refresh、裸 id、trim）
   - logout / 扫码登录成功后清空缓存
   - 加载失败保留期内回退旧缓存
   用最小 FM.store / FM.fs 桩在 vm 里跑，内存缓存后端（沙箱无 indexedDB）。跑法：node --test test/online-client-cache.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CACHE_SRC = fs.readFileSync(path.join(ROOT, 'js/online-cache.js'), 'utf8');
const ONLINE_SRC = fs.readFileSync(path.join(ROOT, 'js/online.js'), 'utf8');

function fakeClock(start) {
  let t = start || 1700000000000;
  return {
    now: function () { return t; },
    advance: function (ms) { t += ms; }
  };
}

/* 让沙箱里的 Date.now()/new Date() 走可控时钟（用于按北京时间自然日分 key 的测试） */
function fakeDate(nowFn) {
  const RealDate = Date;
  function FakeDate() {
    if (!(this instanceof FakeDate)) return RealDate.apply(null, arguments);
    if (!arguments.length) return new RealDate(nowFn());
    return new RealDate(...arguments);
  }
  FakeDate.prototype = RealDate.prototype;
  FakeDate.now = function () { return nowFn(); };
  FakeDate.parse = RealDate.parse;
  FakeDate.UTC = RealDate.UTC;
  return FakeDate;
}

function makeEnv(nowFn) {
  const state = { calls: [], data: {}, fail: false };
  const store = {
    read: function (k, d) { return d; },
    write: function () {},
    touch: function () {}
  };
  const FM = {
    store: store,
    fs: {
      remote: true,
      apiFetch: async function (url, init) {
        state.calls.push({ url: url, method: (init && init.method) || 'GET' });
        if (state.fail) throw new Error('网络不可用');
        const pathname = url.split('?')[0];
        const fn = state.data[pathname];
        const val = fn ? fn(url) : { ok: true };
        return {
          ok: true, status: 200,
          json: async function () { return val; },
          text: async function () { return ''; }
        };
      }
    }
  };
  const sandbox = {
    FM: FM,
    window: { FM: FM, fmNative: null, document: { cookie: '' } },
    URLSearchParams: URLSearchParams,
    console: console
  };
  if (nowFn) sandbox.Date = fakeDate(nowFn);
  const ctx = vm.createContext(sandbox);
  vm.runInContext(CACHE_SRC, ctx, { filename: 'online-cache.js' });
  vm.runInContext(ONLINE_SRC, ctx, { filename: 'online.js' });
  const clock = fakeClock();
  FM.ocache._internals.setNow(clock.now);
  return { O: FM.online, OC: FM.ocache, state: state, clock: clock };
}

function hits(state, pathname) {
  return state.calls.filter(function (c) { return c.url.split('?')[0] === pathname; }).length;
}

test('二次调用命中缓存：home 不再重复请求，返回克隆互不污染', async function () {
  const env = makeEnv();
  let n = 0;
  env.state.data['/api/online/home'] = function () { n++; return { newsong: [{ name: '歌' + n }], hotSongs: [] }; };
  const a = await env.O.home();
  assert.equal(hits(env.state, '/api/online/home'), 1);
  assert.equal(a.newsong[0].name, '歌1');
  a.newsong[0].name = '被改掉';
  const b = await env.O.home();
  assert.equal(hits(env.state, '/api/online/home'), 1, '新鲜期内不应再次请求');
  assert.equal(b.newsong[0].name, '歌1', '缓存对象不被调用方污染');
});

test('动态数据过期后重新请求并返回新值（不返回旧榜单）', async function () {
  const env = makeEnv();
  let n = 0;
  env.state.data['/api/online/playlist'] = function () { n++; return { id: '42', tracks: [{ name: 'v' + n }] }; };
  const first = await env.O.playlist('42');
  assert.equal(first.tracks[0].name, 'v1');
  env.clock.advance(11 * 60 * 1000);   /* 超过 playlist 10 分钟新鲜期 */
  const second = await env.O.playlist('42');
  assert.equal(hits(env.state, '/api/online/playlist'), 2);
  assert.equal(second.tracks[0].name, 'v2', '过期后应等网络返回新内容');
});

test('refresh 绕过缓存重新请求并写回缓存', async function () {
  const env = makeEnv();
  let n = 0;
  env.state.data['/api/online/home'] = function () { n++; return { newsong: [{ name: '歌' + n }] }; };
  await env.O.home();
  const refreshed = await env.O.home({ refresh: true });
  assert.equal(hits(env.state, '/api/online/home'), 2);
  assert.equal(refreshed.newsong[0].name, '歌2');
  assert.ok(env.state.calls.some(function (c) { return c.url.indexOf('refresh=1') >= 0; }), 'refresh 仍透传给服务端跳缓存');
  const after = await env.O.home();
  assert.equal(hits(env.state, '/api/online/home'), 2);
  assert.equal(after.newsong[0].name, '歌2', 'refresh 结果写入缓存');
});

test('新歌速递缓存：同 limit 新鲜期内命中、refresh 穿透、limit 变化分 key', async function () {
  const env = makeEnv();
  let n = 0;
  env.state.data['/api/online/newsongs'] = function () { n++; return [{ id: 'n' + n, name: '新歌' + n }]; };
  const a = await env.O.newsongs();
  assert.equal(hits(env.state, '/api/online/newsongs'), 1);
  assert.match(env.state.calls[0].url, /limit=50/);
  assert.equal(a[0].name, '新歌1');
  const b = await env.O.newsongs();
  assert.equal(hits(env.state, '/api/online/newsongs'), 1, '新鲜期内不重复请求');
  assert.equal(b[0].name, '新歌1');
  const r = await env.O.newsongs({ refresh: true });
  assert.equal(hits(env.state, '/api/online/newsongs'), 2);
  assert.ok(env.state.calls.some(function (c) { return c.url.indexOf('refresh=1') >= 0; }));
  assert.equal(r[0].name, '新歌2');
  await env.O.newsongs({ limit: 30 });
  assert.equal(hits(env.state, '/api/online/newsongs'), 3, 'limit 不同使用不同缓存 key');
  env.clock.advance(11 * 60 * 1000);
  await env.O.newsongs();
  assert.equal(hits(env.state, '/api/online/newsongs'), 4, '超过 10 分钟新鲜期后重新请求');
});

test('url（直链）与 status（登录态）永不缓存', async function () {
  const env = makeEnv();
  env.state.data['/api/online/url'] = function () { return { url: 'https://cdn/x.m4a', br: 320000 }; };
  env.state.data['/api/online/status'] = function () { return { loggedIn: false }; };
  await env.O.songUrl('186016');
  await env.O.songUrl('186016');
  assert.equal(hits(env.state, '/api/online/url'), 2, '直链会过期，必须每次重新取');
  await env.O.status();
  await env.O.status();
  assert.equal(hits(env.state, '/api/online/status'), 2, '登录态不缓存');
});

test('缓存 key 规范化：裸 id 等价、参数字符串 trim、不同参数不串用', async function () {
  const env = makeEnv();
  env.state.data['/api/online/lyric'] = function () { return { lines: [[1, 'a']] }; };
  env.state.data['/api/online/search'] = function () { return { items: [], total: 0 }; };
  await env.O.lyric('555');
  await env.O.call('lyric', { id: 'music:netease:555' });
  assert.equal(hits(env.state, '/api/online/lyric'), 1, '带前缀的 track id 与裸 id 命中同一缓存');
  await env.O.lyric('666');
  assert.equal(hits(env.state, '/api/online/lyric'), 2, '不同 id 不串用');
  await env.O.call('search', { q: ' 晴天 ', page: 1, limit: 50, type: 'song' });
  await env.O.search('晴天', { page: 1, limit: 50 });
  assert.equal(hits(env.state, '/api/online/search'), 1, 'trim 后同参数命中缓存');
  await env.O.search('夜曲', { page: 1, limit: 50 });
  assert.equal(hits(env.state, '/api/online/search'), 2, '不同关键词不串用');
});

test('logout 成功后清空缓存', async function () {
  const env = makeEnv();
  env.state.data['/api/online/lyric'] = function () { return { lines: [['a']] }; };
  await env.O.lyric('9');
  await env.O.lyric('9');
  assert.equal(hits(env.state, '/api/online/lyric'), 1);
  await env.O.logout();
  await env.O.lyric('9');
  assert.equal(hits(env.state, '/api/online/lyric'), 2, '退出后缓存被清，需重新请求');
});

test('扫码登录成功（803）后清空缓存', async function () {
  const env = makeEnv();
  env.state.data['/api/online/lyric'] = function () { return { lines: [['a']] }; };
  env.state.data['/api/online/qr/check'] = function () {
    return { code: 803, message: '登录成功', loggedIn: true, nickname: 'N' };
  };
  await env.O.lyric('7');
  await env.O.lyric('7');
  assert.equal(hits(env.state, '/api/online/lyric'), 1);
  await env.O.qrCheck('k1');
  await env.O.lyric('7');
  assert.equal(hits(env.state, '/api/online/lyric'), 2, '登录成功后缓存被清');
});

test('稳定数据（lyric）swr：过期先返回旧值并后台刷新，下一次读到新值', async function () {
  const env = makeEnv();
  let n = 0;
  env.state.data['/api/online/lyric'] = function () { n++; return { lines: [[n, 'line']] }; };
  const first = await env.O.lyric('1');
  assert.equal(first.lines[0][0], 1);
  env.clock.advance(8 * 24 * 60 * 60 * 1000);   /* 超过 lyric 7 天新鲜期，仍在一个月保留期内 */
  const stale = await env.O.lyric('1');
  assert.equal(stale.lines[0][0], 1, '过期先返回旧歌词，不阻塞');
  await env.OC._internals.waitIdle();
  assert.equal(hits(env.state, '/api/online/lyric'), 2, '后台刷新一次');
  const fresh = await env.O.lyric('1');
  assert.equal(fresh.lines[0][0], 2, '后台刷新结果已写回缓存');
  assert.equal(hits(env.state, '/api/online/lyric'), 2);
});

test('加载失败：保留期内回退旧缓存；refresh 失败抛错', async function () {
  const env = makeEnv();
  env.state.data['/api/online/home'] = function () { return { newsong: [{ name: '旧首页' }] }; };
  await env.O.home();
  env.clock.advance(6 * 60 * 1000);   /* 超过 5 分钟新鲜期，仍在 3 天保留期 */
  env.state.fail = true;
  const fallback = await env.O.home();
  assert.equal(hits(env.state, '/api/online/home'), 2, '过期后确实尝试了网络');
  assert.equal(fallback.newsong[0].name, '旧首页', '网络失败回退旧缓存');
  await assert.rejects(env.O.home({ refresh: true }), /网络不可用/, '手动刷新失败要让调用方感知');
});

test('空歌词不缓存：偶发空结果不卡住 7 天，有歌词后正常缓存', async function () {
  const env = makeEnv();
  let mode = 'empty';
  env.state.data['/api/online/lyric'] = function () {
    return mode === 'empty' ? { lines: [] } : { lines: [[1, '有歌词了']] };
  };
  const a = await env.O.lyric('123');
  assert.deepEqual(a.lines, []);
  const b = await env.O.lyric('123');
  assert.equal(hits(env.state, '/api/online/lyric'), 2, '空歌词不写缓存，下次重新请求');
  assert.deepEqual(b.lines, []);
  mode = 'ok';
  const c = await env.O.lyric('123');
  assert.equal(c.lines[0][1], '有歌词了');
  const d = await env.O.lyric('123');
  assert.equal(hits(env.state, '/api/online/lyric'), 3, '有歌词后命中缓存');
  assert.equal(d.lines[0][1], '有歌词了');
});

test('每日推荐缓存按北京时间自然日分 key：跨 0 点后不复用昨天的缓存', async function () {
  let now = Date.UTC(2026, 0, 1, 15, 57, 0);   /* 北京时间 1 月 1 日 23:57 */
  const env = makeEnv(function () { return now; });
  let n = 0;
  env.state.data['/api/online/daily'] = function () { n++; return [{ id: 100 + n, name: '今日' + n }]; };
  const a = await env.O.daily();
  assert.equal(a[0].name, '今日1');
  assert.equal(hits(env.state, '/api/online/daily'), 1);
  const b = await env.O.daily();
  assert.equal(b[0].name, '今日1');
  assert.equal(hits(env.state, '/api/online/daily'), 1, '同一天新鲜期内命中缓存');
  now += 6 * 60 * 1000;   /* 北京时间 1 月 2 日 00:03：仍在 10 分钟新鲜期内，但已跨自然日 */
  const c = await env.O.daily();
  assert.equal(hits(env.state, '/api/online/daily'), 2, '跨天后 key 变化，必须重新拉取');
  assert.equal(c[0].name, '今日2');
  const d = await env.O.daily({ refresh: true });
  assert.equal(hits(env.state, '/api/online/daily'), 3, '刷新仍穿透缓存');
  assert.equal(d[0].name, '今日3');
});

test('心动模式：不传 refresh 命中同一批缓存，refresh 穿透请求下一批', async function () {
  const env = makeEnv();
  let n = 0;
  env.state.data['/api/online/heart'] = function () { n++; return [{ id: 10 + n, name: '心动' + n }]; };
  const a = await env.O.heart();
  assert.equal(a[0].name, '心动1');
  assert.equal(hits(env.state, '/api/online/heart'), 1);
  const again = await env.O.heart();
  assert.equal(again[0].name, '心动1');
  assert.equal(hits(env.state, '/api/online/heart'), 1, '同一批缓存供首页卡片与子页共用');
  const b = await env.O.heart({ refresh: true });
  assert.equal(b[0].name, '心动2');
  assert.equal(hits(env.state, '/api/online/heart'), 2);
  const last = env.state.calls[env.state.calls.length - 1];
  assert.match(last.url, /refresh=1/);
  const c = await env.O.heart();
  assert.equal(c[0].name, '心动2', 'refresh 结果写回缓存');
  assert.equal(hits(env.state, '/api/online/heart'), 2);
});

test('排行榜：5 分钟 fresh 缓存，过期重新拉取，空目录不落缓存', async function () {
  const env = makeEnv();
  let n = 0;
  env.state.data['/api/online/rankings'] = function () {
    n++;
    return { recommend: [{ key: 'rap', id: '991319590' }], official: [{ key: 'hot', id: '3778678', tracks: [] }], genre: [], global: [], failed: [] };
  };
  const a = await env.O.rankings();
  assert.equal(a.official[0].key, 'hot');
  assert.equal(hits(env.state, '/api/online/rankings'), 1);
  await env.O.rankings();
  assert.equal(hits(env.state, '/api/online/rankings'), 1, '新鲜期内命中缓存');
  env.clock.advance(4 * 60 * 1000);
  await env.O.rankings();
  assert.equal(hits(env.state, '/api/online/rankings'), 1);
  env.clock.advance(2 * 60 * 1000);
  await env.O.rankings();
  assert.equal(hits(env.state, '/api/online/rankings'), 2, '过期后重新请求，不返回旧榜');
  const b = await env.O.rankings({ refresh: true });
  assert.equal(hits(env.state, '/api/online/rankings'), 3, 'refresh 穿透缓存');
  assert.equal(b.recommend[0].key, 'rap');

  env.state.data['/api/online/rankings'] = function () { return { recommend: [], official: [], genre: [], global: [], failed: ['official'] }; };
  env.clock.advance(10 * 60 * 1000);
  const empty = await env.O.rankings({ refresh: true });
  assert.deepEqual(empty.failed, ['official']);
  const before = hits(env.state, '/api/online/rankings');
  await env.O.rankings();
  assert.equal(hits(env.state, '/api/online/rankings'), before + 1, '全空的排行榜结果不落缓存');

  env.state.data['/api/online/rankings'] = function () {
    return { recommend: [{ key: 'rap', id: '991319590' }], official: [{ key: 'hot', id: '3778678' }], genre: [], global: [], failed: ['official'] };
  };
  const partial = await env.O.rankings({ refresh: true });
  assert.equal(partial.official[0].key, 'hot');
  assert.deepEqual(partial.failed, ['official']);
  const beforePartial = hits(env.state, '/api/online/rankings');
  await env.O.rankings();
  assert.equal(hits(env.state, '/api/online/rankings'), beforePartial + 1, '部分失败的排行榜结果不落缓存，下次重试');
});

test('clearCache / cacheStats', async function () {
  const env = makeEnv();
  env.state.data['/api/online/lyric'] = function () { return { lines: [['a']] }; };
  await env.O.lyric('3');
  const st = await env.O.cacheStats();
  assert.equal(st.count, 1);
  assert.ok(st.bytes > 0);
  await env.O.clearCache();
  assert.equal((await env.O.cacheStats()).count, 0);
  await env.O.lyric('3');
  assert.equal(hits(env.state, '/api/online/lyric'), 2);
});

test('热门歌单：square / squareCategory 5 分钟 fresh 缓存、refresh 穿透、空结果不落缓存', async function () {
  const env = makeEnv();
  env.state.data['/api/online/square'] = function () {
    return {
      treasure: { loggedIn: true, nickname: 'N', items: [{ id: '1', name: '宝藏' }] },
      hotTags: ['华语'], expert: [{ id: '2' }], discover: [{ id: '3' }], guess: [{ id: '4' }], failed: []
    };
  };
  const a = await env.O.square();
  assert.equal(a.treasure.items[0].name, '宝藏');
  assert.equal(hits(env.state, '/api/online/square'), 1);
  await env.O.square();
  assert.equal(hits(env.state, '/api/online/square'), 1, 'fresh 期内命中缓存');
  await env.O.square({ refresh: true });
  assert.equal(hits(env.state, '/api/online/square'), 2, 'refresh 穿透缓存');
  assert.ok(env.state.calls.some(function (c) { return c.url.indexOf('/api/online/square?refresh=1') >= 0; }));
  env.clock.advance(6 * 60 * 1000);
  await env.O.square();
  assert.equal(hits(env.state, '/api/online/square'), 3, '超过 5 分钟重新请求');

  /* 全部区块为空的结果不落缓存 */
  env.state.data['/api/online/square'] = function () {
    return { treasure: { loggedIn: false, items: [] }, hotTags: [], expert: [], discover: [], guess: [], failed: [] };
  };
  env.clock.advance(6 * 60 * 1000);
  await env.O.square();
  const before = hits(env.state, '/api/online/square');
  await env.O.square();
  assert.equal(hits(env.state, '/api/online/square'), before + 1, '空总览不落缓存');

  /* 分类：参数进 key、分页不串用、空列表不落缓存 */
  let n = 0;
  env.state.data['/api/online/squareCategory'] = function () { n++; return { items: [{ id: 'p' + n, name: '歌单' + n }], total: 40, more: true }; };
  const c1 = await env.O.squareCategory({ cat: '华语', kind: 'list', limit: 24, offset: 0 });
  assert.equal(c1.items[0].name, '歌单1');
  assert.equal(hits(env.state, '/api/online/squareCategory'), 1);
  await env.O.squareCategory({ cat: '华语', kind: 'list', limit: 24, offset: 0 });
  assert.equal(hits(env.state, '/api/online/squareCategory'), 1, '同参数命中缓存');
  const c2 = await env.O.squareCategory({ cat: '华语', kind: 'list', limit: 24, offset: 24 });
  assert.equal(c2.items[0].name, '歌单2');
  assert.equal(hits(env.state, '/api/online/squareCategory'), 2, 'offset 不同分 key');
  const hq = await env.O.squareCategory({ cat: '全部', kind: 'highquality', limit: 24, offset: 0 });
  assert.equal(hq.items[0].name, '歌单3');
  assert.ok(env.state.calls.some(function (c) { return c.url.indexOf('kind=highquality') >= 0; }));
  await env.O.squareCategory({ cat: '华语', kind: 'list', limit: 24, offset: 0, refresh: true });
  assert.equal(hits(env.state, '/api/online/squareCategory'), 4, '分类 refresh 穿透缓存且刷新已缓存的 offset');

  env.state.data['/api/online/squareCategory'] = function () { return { items: [], total: 0, more: false }; };
  env.clock.advance(6 * 60 * 1000);
  await env.O.squareCategory({ cat: '摇滚', kind: 'list', limit: 24, offset: 0 });
  const beforeEmpty = hits(env.state, '/api/online/squareCategory');
  await env.O.squareCategory({ cat: '摇滚', kind: 'list', limit: 24, offset: 0 });
  assert.equal(hits(env.state, '/api/online/squareCategory'), beforeEmpty + 1, '空分类不落缓存');
});
