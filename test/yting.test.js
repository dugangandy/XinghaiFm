/* 云听门面（tools/yting.js）单测：签名向量、传输语义（重试/冷却/超时/大小上限/不重试）、
   缓存与 SWR、归一化（真实抓包 fixture）、专辑分页与 data:null、付费门禁、精选/频道/布局/合集、
   ID 解析、状态与脱敏日志。全部 mock fetch。
   跑法：node --test test/yting.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Y = require('../tools/yting');

const FIX = path.join(__dirname, 'fixtures', 'yting');
function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIX, name + '.json'), 'utf8'));
}
function memStore(pairs) {
  const data = Object.assign({}, pairs || {});
  return {
    data: data,
    get(k, d) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : d; },
    set(k, v) { data[k] = v; }
  };
}
function jsonRes(obj, status, headers) {
  const text = JSON.stringify(obj);
  const h = {};
  Object.keys(headers || {}).forEach(function (k) { h[k.toLowerCase()] = String(headers[k]); });
  return {
    status: status == null ? 200 : status,
    headers: { get(n) { return h[String(n).toLowerCase()] != null ? h[String(n).toLowerCase()] : null; } },
    async text() { return text; }
  };
}
function makeFetch(handler) {
  const calls = [];
  function fetchImpl(url, init) {
    calls.push({ url: String(url), method: (init && init.method) || 'GET', headers: Object.assign({}, (init && init.headers) || {}), body: init && init.body });
    return Promise.resolve(handler(String(url), init || {}, calls.length - 1));
  }
  fetchImpl.calls = calls;
  return fetchImpl;
}
const NOW = () => 1700000000000;
const noSleep = function () { return Promise.resolve(); };
function captureLogs(fn) {
  const logs = [];
  const orig = console.log;
  console.log = function () { logs.push(Array.prototype.join.call(arguments, ' ')); };
  return Promise.resolve().then(fn).then(function (v) {
    console.log = orig;
    return { value: v, logs: logs };
  }, function (e) {
    console.log = orig;
    throw e;
  });
}

test('签名：GET 参数按 key 升序、空值跳过、无参特殊拼法；POST 对原始 JSON 串签名；线上向量复核', function () {
  const ts = '1700000000000';
  assert.equal(Y.signGet({ b: '2', a: '1' }, ts, Y.GATEWAYS.cms.key), '14335EE60B9D7066867DE75375AC3FC2');
  assert.equal(Y.signGet({ a: '1', b: '', c: null, d: undefined }, ts, Y.GATEWAYS.cms.key), Y.signGet({ a: '1' }, ts, Y.GATEWAYS.cms.key), '空值不参与签名');
  assert.equal(Y.signGet({}, ts, Y.GATEWAYS.biz.key), '5FF2283FE5E0C05A79A7D439A5B838C0');
  assert.equal(Y.signGet(null, ts, Y.GATEWAYS.biz.key), '5FF2283FE5E0C05A79A7D439A5B838C0');
  assert.equal(Y.signGet({ id: '16256411037870' }, ts, Y.GATEWAYS.biz.key), '9FF46847F28794AC8F85A9DD92BFE0C5');
  assert.equal(Y.signRaw(JSON.stringify({ menuRegionList: [], regionCode: '420111', navigatorId: 1 }), ts, Y.GATEWAYS.publish.key), '40AAEF639D2B45AEAB53735B04710E33');
  assert.match(Y.signGet({ a: 1 }, ts, 'k'), /^[0-9A-F]{32}$/);
  assert.deepStrictEqual(Y._internals.normalizeParams({ b: 2, a: '1', z: '', y: null }), { a: '1', b: '2' });
});

test('传输：GET 拼接查询串 + timestamp/sign 只进请求头；POST 原始 JSON 串签名；网关与 key 覆盖', async function () {
  Y._internals.resetState();
  const store = memStore();
  const fetchImpl = makeFetch((url) => jsonRes({ code: 0, message: 'SUCCESS', data: { id: '16256411037870', albumName: 'x' } }));
  await Y.album(store, { albumId: '16256411037870' }, { fetchImpl, now: NOW, sleep: noSleep });
  const c = fetchImpl.calls[0];
  const u = new URL(c.url);
  assert.equal(u.origin + u.pathname, 'https://ytmsout.radio.cn/contentBiz/appAlbum/detail', '默认 gateway=cms → ytmsout');
  assert.equal(u.searchParams.get('id'), '16256411037870');
  assert.equal(u.searchParams.get('sign'), null, 'sign 不进 query');
  assert.equal(u.searchParams.get('timestamp'), null, 'timestamp 不进 query');
  assert.equal(c.headers.timestamp, '1700000000000');
  assert.equal(c.headers.sign, Y.signGet({ id: '16256411037870' }, '1700000000000', Y.GATEWAYS.biz.key));
  assert.equal(c.headers.platformCode, 'Xiaomi');
  assert.equal(c.headers.equipmentId, '0000');
  assert.equal(c.headers.productId, '1605403829833195520');

  /* gateway=biz 切到 ytmsotherout */
  Y._internals.resetState();
  const stBiz = memStore({ 'online:yting:gateway': 'biz' });
  const fBiz = makeFetch(() => jsonRes({ code: 0, data: { id: '16256411037870', albumName: 'x' } }));
  await Y.album(stBiz, { albumId: '16256411037870' }, { fetchImpl: fBiz, now: NOW, sleep: noSleep });
  assert.equal(new URL(fBiz.calls[0].url).origin, 'https://ytmsotherout.radio.cn');

  /* POST：/publish/* 走 publish 网关 */
  Y._internals.resetState();
  const f2 = makeFetch((url, init) => {
    if (url.indexOf('/publish/v1/menu/queryMenuLayerList') >= 0) return jsonRes(fixture('menu'));
    return jsonRes({ code: 0, data: { id: '16256411037870', albumName: 'x' } });
  });
  await Y.channels(store, { fetchImpl: f2, now: NOW, sleep: noSleep });
  const pc = f2.calls[0];
  assert.equal(pc.method, 'POST');
  assert.equal(pc.url, 'https://ytmsout.radio.cn/publish/v1/menu/queryMenuLayerList');
  assert.equal(pc.headers['Content-Type'], 'application/json');
  assert.equal(pc.headers.timestamp, '1700000000000');
  assert.equal(pc.headers.sign, Y.signRaw(pc.body, '1700000000000', Y.GATEWAYS.publish.key));
  assert.deepStrictEqual(JSON.parse(pc.body), { menuRegionList: [], regionCode: '420111', navigatorId: 1 });

  /* key 覆盖 */
  Y._internals.resetState();
  const st2 = memStore({ 'online:yting:key:biz': 'mykey', 'online:yting:gateway': 'biz' });
  const f3 = makeFetch(() => jsonRes({ code: 0, data: { id: '16256411037870', albumName: 'x' } }));
  await Y.album(st2, { albumId: '16256411037870' }, { fetchImpl: f3, now: NOW, sleep: noSleep });
  assert.equal(f3.calls[0].headers.sign, Y.signGet({ id: '16256411037870' }, '1700000000000', 'mykey'));
  assert.equal(Y._internals.buildUrl('https://a.radio.cn', '/x', { b: 2, a: 1 }).indexOf('a=1&b=2') > 0, true);
  assert.equal(Y.GATEWAYS.publish.origin, 'https://ytmsout.radio.cn');
});

test('传输：5xx/超时最多重试 2 次并退避；4xx 不重试；429 冷却与 Retry-After；冷却中直接 429', async function () {
  Y._internals.resetState();
  const store = memStore();
  let delays = [];
  const sleep = function (ms) { delays.push(ms); return Promise.resolve(); };
  const f500 = makeFetch(() => jsonRes({}, 500));
  await assert.rejects(Y.album(store, { albumId: '16256411037870' }, { fetchImpl: f500, now: NOW, sleep: sleep }),
    (e) => e.code === 'network' && e.status === 502);
  assert.equal(f500.calls.length, 3, '1 次 + 重试 2 次');
  assert.deepStrictEqual(delays, [1000, 2000]);

  /* 超时 */
  Y._internals.resetState();
  delays = [];
  const fTimeout = function () { return new Promise(function () {}); };
  await assert.rejects(Y.album(store, { albumId: '16256411037870' }, { fetchImpl: fTimeout, now: NOW, sleep: sleep, timeoutMs: 10 }),
    (e) => e.code === 'network' && e.status === 502);
  assert.equal(delays.length, 2);

  /* 401/403 不重试 */
  Y._internals.resetState();
  const f401 = makeFetch(() => jsonRes({}, 401));
  await assert.rejects(Y.album(store, { albumId: '16256411037870' }, { fetchImpl: f401, now: NOW, sleep: noSleep }),
    (e) => e.code === 'unauthorized' && e.status === 401);
  assert.equal(f401.calls.length, 1);
  const f403 = makeFetch(() => jsonRes({}, 403));
  await assert.rejects(Y.album(store, { albumId: '16256411037870' }, { fetchImpl: f403, now: NOW, sleep: noSleep }),
    (e) => e.code === 'permission_denied' && e.status === 403);
  assert.equal(f403.calls.length, 1);

  /* 重定向拒绝 */
  const f302 = makeFetch(() => jsonRes({}, 302, { location: 'https://evil.com/' }));
  await assert.rejects(Y.album(store, { albumId: '16256411037870' }, { fetchImpl: f302, now: NOW, sleep: noSleep }),
    (e) => e.code === 'rejected');
  assert.equal(f302.calls.length, 1);

  /* 429：遵守 Retry-After，冷却期内直接拒绝不再发请求 */
  Y._internals.resetState();
  const f429 = makeFetch(() => jsonRes({}, 429, { 'Retry-After': '7' }));
  await assert.rejects(Y.album(store, { albumId: '16256411037870' }, { fetchImpl: f429, now: NOW, sleep: noSleep }),
    (e) => e.code === 'rate_limited' && e.status === 429);
  assert.equal(f429.calls.length, 1, '429 带 Retry-After 时不再立刻重试');
  assert.ok(Y._internals.cooldowns.get('biz') >= NOW() + 7000);
  const f2 = makeFetch(() => jsonRes({}, 200));
  await assert.rejects(Y.album(store, { albumId: '16256411037870' }, { fetchImpl: f2, now: () => NOW() + 1000, sleep: noSleep }),
    (e) => e.code === 'rate_limited' && e.status === 429);
  assert.equal(f2.calls.length, 0, '冷却中不发上游请求');
  const st = Y.status(store, { now: () => NOW() + 1000 });
  assert.ok(st.cooldowns.biz >= 6);
  /* 冷却过期后恢复 */
  const f3 = makeFetch(() => jsonRes({ code: 0, data: { id: '16256411037870', albumName: '恢复' } }));
  const a = await Y.album(store, { albumId: '16256411037870' }, { fetchImpl: f3, now: () => NOW() + 8000, sleep: noSleep });
  assert.equal(a.title, '恢复');

  /* 业务码 401/1014/429 归一化 */
  Y._internals.resetState();
  const fApi401 = makeFetch(() => jsonRes({ code: 401, message: 'need login' }));
  await assert.rejects(Y.album(store, { albumId: '16256411037870' }, { fetchImpl: fApi401, now: NOW, sleep: noSleep }),
    (e) => e.code === 'unauthorized' && e.apiCode === '401');
  const fApiBad = makeFetch(() => jsonRes({ code: 5001, message: 'x' }));
  await assert.rejects(Y.album(store, { albumId: '16256411037870' }, { fetchImpl: fApiBad, now: NOW, sleep: noSleep }),
    (e) => e.code === 'rejected' && e.apiCode === '5001');
});

test('传输：响应上限 2MiB、非法 JSON、空响应、网络异常；日志不含 sign/timestamp/url', async function () {
  Y._internals.resetState();
  const store = memStore();
  const big = makeFetch(() => jsonRes({ code: 0, data: { pad: 'x'.repeat(2 * 1024 * 1024 + 10) } }));
  await assert.rejects(Y.album(store, { albumId: '16256411037870' }, { fetchImpl: big, now: NOW, sleep: noSleep }),
    (e) => e.code === 'response_too_large');
  const clBig = makeFetch(() => jsonRes({}, 200, { 'Content-Length': String(3 * 1024 * 1024) }));
  await assert.rejects(Y.album(store, { albumId: '16256411037870' }, { fetchImpl: clBig, now: NOW, sleep: noSleep }),
    (e) => e.code === 'response_too_large');
  const badJson = makeFetch(() => ({
    status: 200, headers: { get() { return null; } },
    async text() { return '<html>oops</html>'; }
  }));
  await assert.rejects(Y.album(store, { albumId: '16256411037870' }, { fetchImpl: badJson, now: NOW, sleep: noSleep }),
    (e) => e.code === 'invalid_json');
  const empty = makeFetch(() => ({ status: 200, headers: { get() { return null; } }, async text() { return ''; } }));
  await assert.rejects(Y.album(store, { albumId: '16256411037870' }, { fetchImpl: empty, now: NOW, sleep: noSleep }),
    (e) => e.code === 'invalid_json');
  const arrayJson = makeFetch(() => jsonRes([1, 2, 3]));
  await assert.rejects(Y.album(store, { albumId: '16256411037870' }, { fetchImpl: arrayJson, now: NOW, sleep: noSleep }),
    (e) => e.code === 'invalid_json');
  const netErr = makeFetch(() => Promise.reject(new Error('ECONNRESET')));
  await assert.rejects(Y.album(store, { albumId: '16256411037870' }, { fetchImpl: netErr, now: NOW, sleep: noSleep }),
    (e) => e.code === 'network');

  /* 日志脱敏：只含 [yting] op ok|fail code= latency= cache= */
  Y._internals.resetState();
  const okFetch = makeFetch(() => jsonRes(fixture('album')));
  const cap = await captureLogs(function () {
    return Y.album(store, { albumId: '16256411037870' }, { fetchImpl: okFetch, now: NOW, sleep: noSleep });
  });
  assert.ok(cap.logs.length >= 1);
  cap.logs.forEach(function (l) {
    assert.match(l, /^\[yting\] /);
    assert.ok(l.indexOf('sign') < 0 && l.indexOf('timestamp') < 0 && l.indexOf('http') < 0, '日志不泄露签名/时间戳/URL：' + l);
  });
  const failCap = await captureLogs(function () {
    return Y.album(store, { albumId: '999' }, { fetchImpl: makeFetch(() => jsonRes({ code: 0, data: null })), now: NOW, sleep: noSleep }).catch(function (e) { return e; });
  });
  assert.ok(failCap.logs.some(function (l) { return l.indexOf('fail code=not_found') >= 0; }));
});

test('缓存：命中不重复请求；refresh 绕过读并写回；SWR 过期先返回旧值后台刷新；url 只 30s 不 SWR', async function () {
  Y._internals.resetState();
  const store = memStore();
  let nowMs = NOW();
  let n = 0;
  const fetchImpl = makeFetch(() => {
    n++;
    return jsonRes({ code: 0, data: { id: '16256411037870', albumName: '专辑' + n } });
  });
  const o = { fetchImpl, now: () => nowMs, sleep: noSleep };
  const a1 = await Y.album(store, { albumId: '16256411037870' }, o);
  assert.equal(a1.title, '专辑1');
  const a2 = await Y.album(store, { albumId: '16256411037870' }, o);
  assert.equal(a2.title, '专辑1');
  assert.equal(fetchImpl.calls.length, 1, 'TTL 内命中缓存');
  const a3 = await Y.album(store, { albumId: '16256411037870' }, Object.assign({}, o, { skipCache: true }));
  assert.equal(a3.title, '专辑2');
  assert.equal(fetchImpl.calls.length, 2);

  /* SWR：过期但仍在 stale 窗口内，先返回旧值并后台刷新 */
  nowMs += Y.TTL.album + 1000;
  const a4 = await Y.album(store, { albumId: '16256411037870' }, o);
  assert.equal(a4.title, '专辑2', 'stale 先返回旧值');
  await new Promise(function (r) { setTimeout(r, 10); });
  const a5 = await Y.album(store, { albumId: '16256411037870' }, o);
  assert.equal(a5.title, '专辑3', '后台已刷新');

  /* 超过 stale 窗口则重新同步请求 */
  nowMs += Y.TTL.album + 6 * 60 * 1000;
  const a6 = await Y.album(store, { albumId: '16256411037870' }, o);
  assert.equal(a6.title, '专辑4');

  /* url：30s 短缓存，不 SWR */
  Y._internals.resetState();
  let urlN = 0;
  const single = fixture('single');
  const album = fixture('album');
  const fUrl = makeFetch((url) => {
    if (url.indexOf('/appAlbum/detail') >= 0) return jsonRes(album);
    urlN++;
    return jsonRes(single);
  });
  const uo = { fetchImpl: fUrl, now: () => nowMs, sleep: noSleep };
  const u1 = await Y.url(store, { trackId: '1516832' }, uo);
  assert.ok(u1.url.indexOf('https://ytmedia.radio.cn/') === 0);
  assert.equal(urlN, 1);
  await Y.url(store, { trackId: '1516832' }, uo);
  assert.equal(urlN, 1, '30s 内命中短缓存');
  nowMs += Y.TTL.url + 1000;
  await Y.url(store, { trackId: '1516832' }, uo);
  assert.equal(urlN, 2, '过期后重新解析');
});

test('album / albumTracks（真实 fixture）：字段归一化、分页 1-based→0-based、pageSize≤5、data:null 空页不重试、去重', async function () {
  Y._internals.resetState();
  const store = memStore();
  const albumFix = fixture('album');
  const tracksFix = fixture('tracks');
  let trackCalls = 0;
  const fetchImpl = makeFetch((url, init) => {
    if (url.indexOf('/contentBiz/appAlbum/detail') >= 0) return jsonRes(albumFix);
    if (url.indexOf('/contentBiz/appSingle/pageByAlbum') >= 0) {
      trackCalls++;
      const q = new URL(url).searchParams;
      const pageNo = Number(q.get('pageNo'));
      if (pageNo >= 3) return jsonRes({ code: 0, data: null });
      return jsonRes(tracksFix);
    }
    throw new Error('unexpected ' + url);
  });
  const o = { fetchImpl, now: NOW, sleep: noSleep };

  const a = await Y.album(store, { albumId: '16256411037870' }, o);
  assert.equal(a.id, '16256411037870');
  assert.equal(a.title, '易中天讲汉代风云人物');
  assert.equal(a.total, 12);
  assert.equal(a.isPaid, false);
  assert.equal(a.free, true);
  assert.equal(a.source, 'yting');
  assert.equal(a.shareUrl, 'https://ytweb.radio.cn/share/albumDetail?columnId=16256411037870');
  assert.ok(a.cover.indexOf('https://ytmedia.radio.cn/') === 0 || a.cover === '');
  assert.ok(a.anchor && a.anchor.nickname);
  assert.equal(a.feeType, 0);
  assert.equal(a.vipFlag, 0);

  const tr = await Y.albumTracks(store, { albumId: '16256411037870', page: 1, pageSize: 5 }, o);
  assert.equal(tr.page, 1);
  assert.equal(tr.pageSize, 5);
  assert.equal(tr.total, 12);
  assert.equal(tr.hasMore, true);
  assert.equal(tr.tracks.length, 5);
  const t0 = tr.tracks[0];
  assert.equal(t0.id, '1516832');
  assert.equal(t0.trackId, '1516832');
  assert.equal(t0.albumId, '16256411037870');
  assert.equal(t0.title, '韩信：身世有着怎样的谜团？');
  assert.equal(t0.duration, 2447);
  assert.equal(t0.isPaid, false);
  assert.equal(t0.free, true);
  assert.equal(t0.source, 'yting');
  assert.equal(t0.hasAudio, true);
  assert.ok(t0.cover.indexOf('https://ytmedia.radio.cn/') === 0 || t0.cover === '');
  const pq = new URL(fetchImpl.calls.filter(function (c) { return c.url.indexOf('pageByAlbum') >= 0; })[0].url).searchParams;
  assert.equal(pq.get('pageNo'), '0', '前端 1-based → 上游 0-based');
  assert.equal(pq.get('pageSize'), '5');
  assert.equal(pq.get('sortType'), '0');

  /* pageSize 超 5 夹紧到 5 */
  await Y.albumTracks(store, { albumId: '16256411037870', page: 2, pageSize: 99 }, o);
  const pq2 = new URL(fetchImpl.calls.filter(function (c) { return c.url.indexOf('pageByAlbum') >= 0; })[1].url).searchParams;
  assert.equal(pq2.get('pageSize'), '5');
  assert.equal(pq2.get('pageNo'), '1');

  /* 超过末页 data:null → 空页，不抛错、不重试 */
  const before = trackCalls;
  const end = await Y.albumTracks(store, { albumId: '16256411037870', page: 9, pageSize: 5 }, o);
  assert.equal(end.tracks.length, 0);
  assert.equal(end.hasMore, false);
  assert.equal(trackCalls, before + 1, 'data:null 不重试');

  /* 降序 sortType=1 */
  await Y.albumTracks(store, { albumId: '16256411037870', page: 1, pageSize: 5, asc: false }, o);
  const pq3 = new URL(fetchImpl.calls.filter(function (c) { return c.url.indexOf('pageByAlbum') >= 0; }).slice(-1)[0].url).searchParams;
  assert.equal(pq3.get('sortType'), '1');

  /* 非法参数 */
  await assert.rejects(Y.album(store, { albumId: 'abc' }, o), (e) => e.code === 'invalid_id' && e.status === 400);
  await assert.rejects(Y.albumTracks(store, { albumId: '16256411037870', page: 0 }, o), (e) => e.code === 'invalid_page' && e.status === 400);
  await assert.rejects(Y.albumTracks(store, { albumId: '16256411037870', page: 1001 }, o), (e) => e.code === 'invalid_page');

  /* 专辑不存在 */
  await assert.rejects(Y.album(store, { albumId: '16256411037899' }, {
    fetchImpl: makeFetch(() => jsonRes({ code: 0, data: null })), now: NOW, sleep: noSleep
  }), (e) => e.code === 'not_found' && e.status === 404);
});

test('track：单集详情归一化，albumId 存在时回填专辑标题/付费状态', async function () {
  Y._internals.resetState();
  const store = memStore();
  const albumFix = fixture('album');
  const singleFix = fixture('single');
  const fetchImpl = makeFetch((url) => {
    if (url.indexOf('/contentBiz/appSingle/detail/') >= 0) return jsonRes(singleFix);
    if (url.indexOf('/contentBiz/appAlbum/detail') >= 0) return jsonRes(albumFix);
    throw new Error('unexpected ' + url);
  });
  const t = await Y.track(store, { trackId: '1516832' }, { fetchImpl, now: NOW, sleep: noSleep });
  assert.equal(t.id, '1516832');
  assert.equal(t.albumId, '16256411037870');
  assert.equal(t.title, '韩信：身世有着怎样的谜团？');
  assert.equal(t.duration, 2447);
  assert.equal(t.albumTitle, '易中天讲汉代风云人物');
  assert.equal(t.isPaid, false);
  assert.equal(t.hasAudio, true);
  assert.equal(t.source, 'yting');

  /* 单集请求失败 → 404 / 非法 id → 400 */
  await assert.rejects(Y.track(store, { trackId: '1516833' }, {
    fetchImpl: makeFetch(() => jsonRes({ code: 0, data: null })), now: NOW, sleep: noSleep
  }), (e) => e.code === 'not_found' && e.status === 404);
  await assert.rejects(Y.track(store, { trackId: '0' }, { fetchImpl, now: NOW, sleep: noSleep }), (e) => e.code === 'invalid_id' && e.status === 400);
});

test('url / resolveStreamUrl：音质阶梯 high→low→source、付费专辑整张拒绝且不返回直链、非 radio.cn 拒绝', async function () {
  Y._internals.resetState();
  const store = memStore();
  const albumFix = fixture('album');
  const singleFix = fixture('single');
  const fetchImpl = makeFetch((url) => {
    if (url.indexOf('/contentBiz/appSingle/detail/') >= 0) return jsonRes(singleFix);
    if (url.indexOf('/contentBiz/appAlbum/detail') >= 0) return jsonRes(albumFix);
    throw new Error('unexpected ' + url);
  });
  const o = { fetchImpl, now: NOW, sleep: noSleep };
  const auto = await Y.url(store, { trackId: '1516832' }, o);
  assert.equal(auto.quality, 'high');
  assert.ok(/h\.mp3$/.test(auto.url), '默认取 high');
  assert.equal(auto.track.id, '1516832');
  assert.equal(auto.expiresAt, 0);

  Y._internals.resetState();
  const low = await Y.url(memStore(), { trackId: '1516832', quality: 'low' }, o);
  assert.equal(low.quality, 'low');
  assert.ok(/l\.mp3$/.test(low.url));
  Y._internals.resetState();
  const srcq = await Y.url(memStore(), { trackId: '1516832', quality: 'source' }, o);
  assert.equal(srcq.quality, 'source');
  assert.ok(!/[hl]\.mp3$/.test(srcq.url));
  Y._internals.resetState();
  await assert.rejects(Y.url(memStore(), { trackId: '1516832', quality: 'bogus' }, o), (e) => e.code === 'invalid_quality' && e.status === 400);

  /* 付费专辑（feeType>0 或 vipFlag>0）：整张专辑所有单集都拒绝，即使单集本身带 playUrl */
  for (const patch of [{ feeType: 1 }, { vipFlag: 1 }]) {
    Y._internals.resetState();
    const paidAlbum = JSON.parse(JSON.stringify(albumFix));
    Object.assign(paidAlbum.data, patch);
    const fp = makeFetch((url) => {
      if (url.indexOf('/contentBiz/appSingle/detail/') >= 0) return jsonRes(singleFix);
      if (url.indexOf('/contentBiz/appAlbum/detail') >= 0) return jsonRes(paidAlbum);
      throw new Error('unexpected ' + url);
    });
    const pa = await Y.album(memStore(), { albumId: '16256411037870' }, { fetchImpl: fp, now: NOW, sleep: noSleep });
    assert.equal(pa.isPaid, true);
    assert.equal(pa.free, false);
    await assert.rejects(Y.url(memStore(), { trackId: '1516832' }, { fetchImpl: fp, now: NOW, sleep: noSleep }),
      (e) => e.code === 'paid_content' && e.status === 403);
  }

  /* 单集详情无 playUrl 时：付费拒绝在专辑级先触发；无专辑 id 时用 auditionFlag/price 兜底 */
  Y._internals.resetState();
  const noAlbumSingle = JSON.parse(JSON.stringify(singleFix));
  delete noAlbumSingle.data.albumId;
  noAlbumSingle.data.price = 5;
  const fn = makeFetch(() => jsonRes(noAlbumSingle));
  await assert.rejects(Y.url(memStore(), { trackId: '1516832' }, { fetchImpl: fn, now: NOW, sleep: noSleep }),
    (e) => e.code === 'paid_content' && e.status === 403);

  /* 非 *.radio.cn 域名被 mediaUrlOf 清掉 → no_audio */
  Y._internals.resetState();
  const evilSingle = JSON.parse(JSON.stringify(singleFix));
  evilSingle.data.playUrlHigh = 'https://evil.example.com/a.mp3';
  evilSingle.data.playUrlLow = 'https://evil.example.com/b.mp3';
  evilSingle.data.playUrlSource = 'https://evil.example.com/c.mp3';
  const fe = makeFetch((url) => {
    if (url.indexOf('/contentBiz/appSingle/detail/') >= 0) return jsonRes(evilSingle);
    return jsonRes(albumFix);
  });
  await assert.rejects(Y.url(memStore(), { trackId: '1516832' }, { fetchImpl: fe, now: NOW, sleep: noSleep }),
    (e) => e.code === 'no_audio' && e.status === 404);

  /* 覆盖：playUrlHigh 非法时回退 playUrlLow */
  Y._internals.resetState();
  const mixed = JSON.parse(JSON.stringify(singleFix));
  mixed.data.playUrlHigh = 'javascript:alert(1)';
  const fm = makeFetch((url) => {
    if (url.indexOf('/contentBiz/appSingle/detail/') >= 0) return jsonRes(mixed);
    return jsonRes(albumFix);
  });
  const picked = await Y.resolveStreamUrl(memStore(), { trackId: '1516832' }, { fetchImpl: fm, now: NOW, sleep: noSleep });
  assert.equal(picked.quality, 'low');
  assert.equal(Y.isAllowedMediaUrl('https://ytmedia.radio.cn/a.mp3').length > 0, true);
  assert.equal(Y.isAllowedMediaUrl('http://ytmedia.radio.cn/a.mp3').indexOf('https://') === 0, true, 'http 升级 https');
  assert.equal(Y.isAllowedMediaUrl('https://evil.com/a.mp3'), '');
  assert.equal(Y.isAllowedMediaUrl('https://radio.cn.evil.com/a.mp3'), '');
  assert.equal(Y.isAllowedMediaUrl('https://user:pass@ytmedia.radio.cn/a.mp3'), '');
  assert.equal(Y.isAllowedMediaUrl('https://ytmedia.radio.cn:8443/a.mp3'), '');
});

test('featured：白名单顺序、并发池、单个失败跳过；白名单可配置、去重/非法清洗', async function () {
  Y._internals.resetState();
  const store = memStore({ 'online:yting:albums': '111,222,bad,111,333' });
  let active = 0, maxActive = 0;
  const fetchImpl = makeFetch((url) => {
    const id = new URL(url).searchParams.get('id');
    active++;
    maxActive = Math.max(maxActive, active);
    return new Promise(function (resolve) {
      setTimeout(function () {
        active--;
        if (id === '222') { resolve(jsonRes({}, 500)); return; }
        resolve(jsonRes({ code: 0, data: { id: id, albumName: 'A' + id, feeType: 0, vipFlag: 0 } }));
      }, 2);
    });
  });
  const r = await Y.featured(store, { fetchImpl, now: NOW, sleep: noSleep, timeoutMs: 1000 });
  const ids = r.albums.map(function (a) { return a.id; });
  assert.deepEqual(ids.slice().sort(), ['111', '333'], '失败项跳过，非法项丢弃，重复项去重');
  assert.equal(r.total, 2);
  assert.ok(maxActive <= 4, '并发池 ≤ 4，实际 ' + maxActive);

  /* 默认白名单全是合法数字且至少 10 个 */
  assert.ok(Y.DEFAULT_FEATURED.length >= 10);
  assert.ok(Y.DEFAULT_FEATURED.every(function (x) { return /^[1-9][0-9]{0,18}$/.test(x); }));
  /* 配置为空串 → 0 个 */
  const st2 = memStore({ 'online:yting:albums': ' , , ' });
  const r2 = await Y.featured(st2, { fetchImpl: makeFetch(() => jsonRes({ code: 0, data: {} })), now: NOW, sleep: noSleep });
  assert.equal(r2.albums.length, 0);
});

test('channels（真实 menu fixture）：只取 menuType 1/7，排除推荐/中国之声/经济之声/交通广播，按 sortNo 排序、去重', async function () {
  Y._internals.resetState();
  const store = memStore();
  const fetchImpl = makeFetch(() => jsonRes(fixture('menu')));
  const r = await Y.channels(store, { fetchImpl, now: NOW, sleep: noSleep });
  const names = r.channels.map(function (c) { return c.title; });
  assert.ok(r.channels.length > 10);
  assert.equal(names.indexOf('推荐'), -1);
  assert.equal(names.indexOf('中国之声'), -1);
  assert.equal(names.indexOf('经济之声'), -1);
  assert.equal(names.indexOf('交通广播'), -1);
  assert.equal(names.indexOf('会员'), -1, 'menuType=2 不取');
  assert.equal(names.indexOf('资讯'), -1, 'menuType=3 不取');
  assert.equal(names.indexOf('党建'), -1, 'menuType=22 不取');
  assert.ok(names.indexOf('历史') >= 0);
  assert.ok(names.indexOf('云听中国') >= 0, 'menuType=7 保留');
  assert.equal(r.regionCode, '420111');
  const hist = r.channels.filter(function (c) { return c.title === '历史'; })[0];
  assert.equal(hist.id, '1625337162234990592');
  assert.equal(hist.menuType, 1);
  /* 按 sortNo 升序（缺 sortNo 视为 0，排最前） */
  for (let i = 1; i < r.channels.length; i++) assert.ok(r.channels[i - 1].sortNo <= r.channels[i].sortNo);
  /* 去重 */
  const seen = {};
  r.channels.forEach(function (c) { assert.ok(!seen[c.id]); seen[c.id] = 1; });
});

test('layout（真实 fixture）：styleCode 归类、actionType 1/3/177 归一化、cap 截断、空模块丢弃、hasMore', async function () {
  Y._internals.resetState();
  const store = memStore();
  const fetchImpl = makeFetch(() => jsonRes(fixture('layout')));
  const r = await Y.layout(store, { menuId: '1625337162234990592', pageNo: 0 }, { fetchImpl, now: NOW, sleep: noSleep });
  assert.equal(r.menuId, '1625337162234990592');
  assert.equal(r.pageNo, 0);
  assert.equal(r.total, 10);
  assert.equal(r.hasMore, true);
  const kinds = r.modules.map(function (m) { return m.kind; });
  assert.ok(kinds.indexOf('circles') >= 0, 'func_circle → circles');
  assert.ok(kinds.indexOf('row1') >= 0, 'Horse-Race-Lamp → row1');
  assert.ok(kinds.indexOf('row2') >= 0, '2rNc → row2');
  assert.ok(kinds.indexOf('banner') >= 0);
  r.modules.forEach(function (m) {
    const cap = m.kind === 'circles' ? 12 : (m.kind === 'banner' ? 6 : (m.kind === 'row1' ? 8 : 12));
    assert.ok(m.items.length >= 1 && m.items.length <= cap, m.title + ' 数量在 cap 内');
    assert.ok(m.title.length > 0);
  });
  const circles = r.modules.filter(function (m) { return m.kind === 'circles'; })[0];
  assert.equal(circles.items[0].kind, 'series');
  assert.equal(circles.items[0].actionType, 177);
  const row1 = r.modules.filter(function (m) { return m.kind === 'row1'; })[0];
  assert.equal(row1.items[0].kind, 'single');
  assert.equal(row1.items[0].actionType, 3);
  const grid = r.modules.filter(function (m) { return m.kind === 'grid' && m.items[0].kind === 'album'; })[0];
  assert.ok(grid);
  const row2 = r.modules.filter(function (m) { return m.kind === 'row2'; })[0];
  assert.equal(row2.items[0].kind, 'album');
  assert.equal(row2.items.length, 12, 'row2 被截断到 12（原始 30+）');

  /* 非法菜单/页码 */
  await assert.rejects(Y.layout(store, { menuId: 'x' }, { fetchImpl, now: NOW, sleep: noSleep }), (e) => e.code === 'invalid_id' && e.status === 400);
  await assert.rejects(Y.layout(store, { menuId: '123', pageNo: -1 }, { fetchImpl, now: NOW, sleep: noSleep }), (e) => e.code === 'invalid_page' && e.status === 400);
  await assert.rejects(Y.layout(store, { menuId: '123', pageNo: 21 }, { fetchImpl, now: NOW, sleep: noSleep }), (e) => e.code === 'invalid_page' && e.status === 400);

  /* 空模块（全是 link / 无条目）被丢弃 */
  Y._internals.resetState();
  const emptyRes = { code: 0, data: { totalNum: 1, totalPage: 1, pageNo: 0, data: [
    { id: 'm1', plateVo: { title: '空', styleCode: 'Nr3c', plateContentList: [{ actionType: 14, contentId: '1', title: '外链' }] } }
  ] } };
  const r2 = await Y.layout(memStore(), { menuId: '123', pageNo: 0 }, { fetchImpl: makeFetch(() => jsonRes(emptyRes)), now: NOW, sleep: noSleep });
  assert.deepEqual(r2.modules, []);
  assert.equal(r2.hasMore, false);
  assert.equal(Y._internals.layoutKindOf('YT7_00_36-slide1r_func_circle_card'), 'circles');
  assert.equal(Y._internals.layoutKindOf('V7_00_13-Horse-Race-Lamp-card'), 'row1');
  assert.equal(Y._internals.layoutKindOf('x_image_mini'), 'row1');
  assert.equal(Y._internals.layoutKindOf('a-3r1c'), 'gridAlb');
  assert.equal(Y._internals.layoutKindOf('a-1rNc'), 'gridAlb');
  assert.equal(Y._internals.layoutKindOf('banner_card'), 'banner');
  assert.equal(Y._internals.layoutKindOf('unknown'), 'grid');
});

test('series / seriesSubjects / seriesItems：归一化、0-based 分页、子分类校验、data:null 空页、只保留 actionType=1', async function () {
  Y._internals.resetState();
  const store = memStore();
  const fetchImpl = makeFetch((url) => {
    if (url.indexOf('/series/series/detail') >= 0) {
      return jsonRes({ code: 0, data: { id: '1999440972735467520', name: '先秦诸子', desSimple: '简介', image: 'https://ytmedia.radio.cn/c.png', imageBack: 'https://ytmedia.radio.cn/b.png', listenCount: 12345, endFlag: 1, shareUrl: 'https://ytweb.radio.cn/share/series?seriesId=1' } });
    }
    if (url.indexOf('/series/seriesSubject/getSubjectListBySeriesId') >= 0) {
      return jsonRes({ code: 0, data: [
        { id: '11', name: '孔子', sort: 2, level: 1 },
        { id: '12', name: '孟子', sort: 1, level: 1 },
        { id: '13', name: '  ', sort: 3 }
      ] });
    }
    if (url.indexOf('/series/seriesSubjectContent/querySubjectContentPage') >= 0) return jsonRes({ code: 0, data: null });
    throw new Error('unexpected ' + url);
  });
  const o = { fetchImpl, now: NOW, sleep: noSleep };
  const s = await Y.series(store, { seriesId: '1999440972735467520' }, o);
  assert.equal(s.title, '先秦诸子');
  assert.equal(s.coverBack, 'https://ytmedia.radio.cn/b.png');
  assert.equal(s.listenCount, 12345);
  assert.equal(s.finished, true);
  assert.equal(s.source, 'yting');
  const subs = await Y.seriesSubjects(store, { seriesId: '1999440972735467520' }, o);
  assert.equal(subs.length, 2, '空名称子分类被丢弃');
  assert.deepEqual(subs.map(function (x) { return x.name; }), ['孔子', '孟子']);

  /* data:null → 空页 */
  const empty = await Y.seriesItems(store, { seriesId: '1999440972735467520', page: 1 }, o);
  assert.deepEqual(empty.items, []);
  assert.equal(empty.hasMore, false);
  assert.equal(empty.total, 0);
  const body = JSON.parse(fetchImpl.calls.filter(function (c) { return c.url.indexOf('querySubjectContentPage') >= 0; })[0].body);
  assert.deepEqual(body, { seriesId: '1999440972735467520', pageNo: 0 }, '前端 1-based → 上游 0-based');

  /* 正常页：只保留 actionType=1，去重，hasMore 计算 */
  Y._internals.resetState();
  const f2 = makeFetch((url) => {
    if (url.indexOf('querySubjectContentPage') >= 0) {
      return jsonRes({ code: 0, data: { pageNo: 0, pageSize: 20, totalNum: 45, totalPage: 3, data: [
        { actionType: 1, contentId: '16256411037870', title: '专辑A', secondTitle: '简介A', image: 'http://ytmedia.radio.cn/a.png', singleCount: 12, listenCount: 99 },
        { actionType: 1, contentId: '16256411037870', title: '重复' },
        { actionType: 3, contentId: '1516832', title: '单集忽略' },
        { actionType: 177, contentId: '999', title: '合集忽略' },
        { actionType: 1, contentId: 'abc', title: '非法 id' }
      ] } });
    }
    if (url.indexOf('getSubjectListBySeriesId') >= 0) return jsonRes({ code: 0, data: [] });
    if (url.indexOf('/series/series/detail') >= 0) return jsonRes({ code: 0, data: { id: '1', name: 'S' } });
    throw new Error('unexpected ' + url);
  });
  const it = await Y.seriesItems(store, { seriesId: '1', page: 1, firstSubjectId: '12' }, { fetchImpl: f2, now: NOW, sleep: noSleep });
  assert.equal(it.items.length, 1);
  assert.equal(it.items[0].id, '16256411037870');
  assert.equal(it.items[0].cover, 'https://ytmedia.radio.cn/a.png', '封面 http 升级 https');
  assert.equal(it.items[0].total, 12);
  assert.equal(it.items[0].source, 'yting');
  assert.equal(it.items[0].free, true);
  assert.equal(it.total, 45);
  assert.equal(it.hasMore, true);
  assert.equal(it.pageSize, 20);
  const body2 = JSON.parse(f2.calls.filter(function (c) { return c.url.indexOf('querySubjectContentPage') >= 0; })[0].body);
  assert.deepEqual(body2, { seriesId: '1', pageNo: 0, firstSubjectId: '12' });

  await assert.rejects(Y.seriesItems(store, { seriesId: '1', firstSubjectId: 'bad' }, o), (e) => e.code === 'invalid_id' && e.status === 400);
  await assert.rejects(Y.series(store, { seriesId: 'x' }, o), (e) => e.code === 'invalid_id' && e.status === 400);
  await assert.rejects(Y.series(store, { seriesId: '1' }, {
    fetchImpl: makeFetch(() => jsonRes({ code: 0, data: null })), now: NOW, sleep: noSleep
  }), (e) => e.code === 'not_found' && e.status === 404);
});

test('albumIdFromInput / resolveAlbum / searchAlbums：白名单解析、非法文案、精选名筛选', async function () {
  assert.equal(Y.albumIdFromInput('16256411037870'), '16256411037870');
  assert.equal(Y.albumIdFromInput(' yting:16256411037870 '), '16256411037870');
  assert.equal(Y.albumIdFromInput('https://ytweb.radio.cn/share/albumPlay?correlateId=1516838&columnId=16256411037870&appUuid=x'), '16256411037870');
  assert.equal(Y.albumIdFromInput('https://www.radio.cn/x?columnid=123'), '123');
  assert.equal(Y.albumIdFromInput('http://radio.cn/?columnId=456'), '456');
  for (const bad of ['', '0', 'abc', '12a', '12345678901234567890', 'https://evil.com/?columnId=1',
    'https://ytweb.radio.cn.evil.com/?columnId=1', 'javascript:alert(1)', 'https://ytweb.radio.cn/share', 'yting:', null, undefined]) {
    assert.equal(Y.albumIdFromInput(bad), '', bad + ' 应拒绝');
  }

  Y._internals.resetState();
  const store = memStore({ 'online:yting:albums': '101,202' });
  const fetchImpl = makeFetch((url) => {
    const id = new URL(url).searchParams.get('id');
    const name = id === '101' ? '易中天讲汉代风云人物' : '另一本历史书';
    return jsonRes({ code: 0, data: { id: id, albumName: name, ownerNickName: id === '101' ? '易中天' : '作者乙', feeType: 0, vipFlag: 0 } });
  });
  const o = { fetchImpl, now: NOW, sleep: noSleep };
  await assert.rejects(Y.resolveAlbum(store, { input: 'not-an-id' }, o),
    (e) => e.code === 'invalid_album_id' && e.status === 400 && e.message === '请输入云听专辑 ID 或官方分享链接');
  const r = await Y.resolveAlbum(store, { input: 'https://ytweb.radio.cn/share/albumDetail?columnId=101' }, o);
  assert.equal(r.albumId, '101');
  assert.equal(r.title, '易中天讲汉代风云人物');

  const all = await Y.searchAlbums(store, { q: '历史' }, o);
  assert.equal(all.total, 1);
  assert.equal(all.albums[0].id, '202');
  const byArtist = await Y.searchAlbums(store, { q: '易中天' }, o);
  assert.equal(byArtist.albums[0].id, '101');
  const none = await Y.searchAlbums(store, { q: '不存在' }, o);
  assert.equal(none.total, 0);
  assert.deepEqual(await Y.searchAlbums(store, { q: '   ' }, o), { albums: [], total: 0 });
});

test('status / probe / 开关与配置读取：默认开启、开关值兼容、legacy/gateway 字段', async function () {
  Y._internals.resetState();
  const onDef = Y.status(memStore(), { now: NOW });
  assert.equal(onDef.enabled, true, '默认开启');
  assert.equal(onDef.source, 'yting');
  assert.equal(onDef.gateway, 'cms');
  assert.equal(onDef.legacy, false);
  assert.equal(onDef.featuredCount, Y.DEFAULT_FEATURED.length);
  for (const v of ['1', 1, true, 'true', 'on', '', 'no', undefined]) assert.equal(Y.enabledOf(memStore({ 'online:yting:enabled': v })), true, String(v));
  for (const off of ['0', 0, false, 'false', 'off']) assert.equal(Y.enabledOf(memStore({ 'online:yting:enabled': off })), false, String(off));
  const st = memStore({ 'online:yting:enabled': '1', 'online:yting:gateway': 'biz', 'online:yting:legacy': '1', 'online:yting:albums': '1,2,3' });
  const s2 = Y.status(st, { now: NOW });
  assert.equal(s2.enabled, true);
  assert.equal(s2.gateway, 'biz');
  assert.equal(s2.legacy, true);
  assert.equal(s2.featuredCount, 3);
  assert.equal(Y.gatewayOf(memStore({ 'online:yting:gateway': 'AUTO' })), 'auto');
  assert.equal(Y.gatewayOf(memStore({ 'online:yting:gateway': 'weird' })), 'cms');

  /* probe：成功/失败都返回结构，不抛出 */
  const okProbe = await Y.probe(st, { fetchImpl: makeFetch((url) => jsonRes(url.indexOf('/appAlbum/detail') >= 0 ? fixture('album') : { code: 0 })), now: NOW, sleep: noSleep });
  assert.equal(okProbe.ok, true);
  assert.equal(okProbe.album.id, '16256411037870');
  assert.equal(okProbe.album.isPaid, false);
  assert.equal(okProbe.enabled, true);
  Y._internals.resetState();
  const badProbe = await Y.probe(memStore(), { fetchImpl: makeFetch(() => jsonRes({}, 500)), now: NOW, sleep: noSleep });
  assert.equal(badProbe.ok, false);
  assert.ok(badProbe.error.length > 0);
  assert.equal(badProbe.enabled, true, 'probe 的 enabled 也跟默认开启');
  const offProbe = await Y.probe(memStore({ 'online:yting:enabled': '0' }), { fetchImpl: makeFetch(() => jsonRes({}, 500)), now: NOW, sleep: noSleep });
  assert.equal(offProbe.enabled, false);
});

test('inflight 去重：同一请求并发只打一次上游；不同请求互不影响', async function () {
  Y._internals.resetState();
  const store = memStore();
  let n = 0;
  const fetchImpl = makeFetch(() => {
    n++;
    return new Promise(function (resolve) {
      setTimeout(function () { resolve(jsonRes({ code: 0, data: { id: '16256411037870', albumName: '并发' } })); }, 5);
    });
  });
  const o = { fetchImpl, now: NOW, sleep: noSleep };
  const [a, b, c] = await Promise.all([
    Y.album(store, { albumId: '16256411037870' }, o),
    Y.album(store, { albumId: '16256411037870' }, o),
    Y.album(store, { albumId: '16256411037870' }, o)
  ]);
  assert.equal(n, 1, '同 key 并发合并');
  assert.equal(a.title, '并发');
  assert.deepStrictEqual(a, b);
  assert.deepStrictEqual(b, c);
});
