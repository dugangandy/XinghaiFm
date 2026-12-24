/* 云听电台高品质 / 标准音质线路对齐：
   - tools/yt.js 的 lines 伪接口（H5 playUrlHigh 高品质主线）：请求头/日期/字段归一/缓存/错误
   - js/ytradio.js 的 H5 合并与兜底（H5 失败不影响 PC 线路）+ resolveStream
   - hlsLive 对 .mp3 直连线路的起播与失败换线

   全部用 mock 网络 / fake 元素，不打真实网络。跑法：node --test test/radio-quality-lines.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');

const YT = require('../tools/yt');

function mockGlobalFetch(fn) {
  const orig = globalThis.fetch;
  globalThis.fetch = fn;
  return function () { globalThis.fetch = orig; };
}

test('ytGet(lines)：POST H5 接口、按 PC 字段名归一、5 分钟内命中缓存', async () => {
  let seen = null, calls = 0;
  const restore = mockGlobalFetch(async function (url, opts) {
    calls++;
    seen = { url: String(url), opts: opts };
    return {
      ok: true, status: 200,
      text: async () => JSON.stringify({
        code: 0,
        broadcastName: '中国之声',
        broadcastPlayUrl: 'http://ytlive.radio.cn/130/radios/10639/index_10639.m3u8?type=1&key=a',
        playUrlHigh: 'http://ytlive.radio.cn/131/radios/20639/index_20639.m3u8?type=1&key=b',
        broadcastPlayUrlMp3: 'http://ytcast2.radio.cn/110/radios/30639/index_30639.m3u8?type=1&key=c',
        broadcastPlayUrlHighMp3: 'http://ytcast2.radio.cn/110/radios/40639/index_40639.m3u8?type=1&key=d',
        con: [{ programName: '不应返回' }]
      })
    };
  });
  try {
    const id = 'lines-case-1';
    const a = await YT.ytGet('lines', { broadcastId: id });
    assert.equal(seen.url, 'https://ytapi.radio.cn/ytsrv/srv/interactive/program/list');
    assert.equal(seen.opts.method, 'POST');
    assert.equal(seen.opts.headers['Content-Type'], 'application/x-www-form-urlencoded');
    assert.equal(seen.opts.headers['Origin'], 'https://ytweb.radio.cn');
    assert.equal(seen.opts.headers['Referer'], 'https://ytweb.radio.cn/');
    assert.equal(seen.opts.headers.equipmentSource, 'WEB');
    assert.equal(seen.opts.headers.providerCode, '25010');
    assert.equal(seen.opts.headers.version, '4.0.0');
    assert.match(seen.opts.body, /^startdate=\d{4}-\d{2}-\d{2}&enddate=\d{4}-\d{2}-\d{2}&appKey=&broadCastId=lines-case-1&userId=$/);
    assert.deepEqual(a, {
      playUrlLow: 'http://ytlive.radio.cn/130/radios/10639/index_10639.m3u8?type=1&key=a',
      playUrlHigh: 'http://ytlive.radio.cn/131/radios/20639/index_20639.m3u8?type=1&key=b',
      mp3PlayUrlLow: 'http://ytcast2.radio.cn/110/radios/30639/index_30639.m3u8?type=1&key=c',
      mp3PlayUrlHigh: 'http://ytcast2.radio.cn/110/radios/40639/index_40639.m3u8?type=1&key=d'
    });
    const b = await YT.ytGet('lines', { broadcastId: id });
    assert.deepEqual(b, a);
    assert.equal(calls, 1, '同 broadcastId 第二次应命中缓存');
  } finally { restore(); }
});

test('ytGet(lines)：缺 broadcastId 400；上游异常/空线路 502', async () => {
  await assert.rejects(YT.ytGet('lines', {}), function (e) {
    assert.equal(e.status, 400);
    return true;
  });
  let restore = mockGlobalFetch(async function () {
    return { ok: false, status: 500, text: async () => 'boom' };
  });
  try {
    await assert.rejects(YT.ytGet('lines', { broadcastId: 'lines-case-2' }), function (e) {
      assert.equal(e.status, 502);
      return true;
    });
  } finally { restore(); }
  restore = mockGlobalFetch(async function () {
    return { ok: true, status: 200, text: async () => JSON.stringify({ code: 0, broadcastName: '空台' }) };
  });
  try {
    await assert.rejects(YT.ytGet('lines', { broadcastId: 'lines-case-3' }), function (e) {
      assert.equal(e.status, 502);
      return true;
    });
  } finally { restore(); }
});

test('ytGet(lines)：上游失败后短时负缓存，不反复打上游', async () => {
  let calls = 0;
  const restore = mockGlobalFetch(async function () {
    calls++;
    return { ok: false, status: 500, text: async () => 'boom' };
  });
  try {
    const id = 'lines-case-neg';
    await assert.rejects(YT.ytGet('lines', { broadcastId: id }), function (e) { return e.status === 502; });
    await assert.rejects(YT.ytGet('lines', { broadcastId: id }), function (e) { return e.status === 502; });
    assert.equal(calls, 1, '负缓存有效期内不再请求上游');
  } finally { restore(); }
});

/* ── 前端：js/ytradio.js ── */
let apiHandler = async function () { throw new Error('apiFetch not mocked'); };
const fakeFM = {
  fs: {
    remote: false,
    apiFetch: function (url) { return apiHandler(url); }
  },
  store: { read: function () { return null; }, write: function () {} }
};
global.window = { FM: fakeFM, Hls: undefined };
require('../js/ytradio.js');
const Y = fakeFM.ytradio;

function jsonRes(data) {
  return { ok: true, status: 200, json: async () => ({ ok: true, data: data }) };
}

test('station()：H5 高品质主线排在 hiUrls 首位，PC 线路兜底；lo 仍是标准线', async () => {
  const pc = {
    contentId: '639', title: '中国之声',
    playUrlLow: 'http://ytlive.radio.cn/130/radios/10639/index_10639.m3u8?type=1&key=pc1',
    mp3PlayUrlLow: 'http://ytcast2.radio.cn/110/radios/30639/index_30639.m3u8?type=1&key=pc2',
    mp3PlayUrlHigh: 'http://ytcast2.radio.cn/110/radios/40639/index_40639.m3u8?type=1&key=pc3',
    playUrlMulti: 'http://ytcast2.radio.cn/110/radios/40639/index_40639.m3u8?type=1&key=pc4'
  };
  const h5 = {
    playUrlLow: 'http://ytlive.radio.cn/130/radios/10639/index_10639.m3u8?type=1&key=h1',
    playUrlHigh: 'http://ytlive.radio.cn/131/radios/20639/index_20639.m3u8?type=1&key=h2',
    mp3PlayUrlLow: 'http://ytcast2.radio.cn/110/radios/30639/index_30639.m3u8?type=1&key=h3',
    mp3PlayUrlHigh: 'http://ytcast2.radio.cn/110/radios/40639/index_40639.m3u8?type=1&key=h4'
  };
  apiHandler = async function (url) {
    if (url.indexOf('/api/yt/station?') === 0) return jsonRes(pc);
    if (url.indexOf('/api/yt/lines?') === 0) return jsonRes(h5);
    throw new Error('unexpected ' + url);
  };
  const s = await Y.station('639', '');
  assert.ok(s.hiUrls[0].indexOf('ytlive.radio.cn/131/radios/20639/') > 0, 'H5 高品质主线应排第一');
  assert.equal(s.hiUrls.length, 2, '同路径的 H5 / PC 线路按路径去重');
  assert.ok(s.hiUrls[1].indexOf('ytcast2.radio.cn/110/radios/40639/') > 0, 'H5 高品质备线在第二位');
  assert.ok(s.hiUrls[1].indexOf('key=h4') > 0, '同路径保留 H5 版本（优先）');
  assert.equal(s.loUrls.length, 2, '标准线路同路径去重');
  assert.ok(s.loUrls[0].indexOf('ytlive.radio.cn/130/radios/10639/') > 0);
  assert.ok(s.loUrls[1].indexOf('ytcast2.radio.cn/110/radios/30639/') > 0);
  assert.equal(s.ytUrls.length, 4, 'lo + hi 共四条');
  /* https 升级 */
  assert.ok(s.hiUrls[0].indexOf('https://') === 0);
});

test('station()：H5 lines 失败/超时不影响 PC 线路（兜底）', async () => {
  const pc = {
    contentId: '692', title: '环球资讯广播',
    playUrlLow: 'http://ytlive.radio.cn/130/radios/10692/index_10692.m3u8?type=1&key=a',
    mp3PlayUrlLow: 'http://ytcast2.radio.cn/110/radios/30692/index_30692.m3u8?type=1&key=b',
    mp3PlayUrlHigh: 'http://ytcast2.radio.cn/110/radios/40692/index_40692.m3u8?type=1&key=c',
    playUrlMulti: 'http://ytcast2.radio.cn/110/radios/60692/index_60692.m3u8?type=1&key=d'
  };
  apiHandler = async function (url) {
    if (url.indexOf('/api/yt/station?') === 0) return jsonRes(pc);
    if (url.indexOf('/api/yt/lines?') === 0) throw new Error('系统繁忙');
    throw new Error('unexpected ' + url);
  };
  const s = await Y.station('692', '');
  assert.ok(s, 'H5 失败时 station 仍要返回');
  assert.ok(s.hiUrls[0].indexOf('/radios/40692/') > 0);
  assert.ok(s.hiUrls.indexOf('https://ytcast2.radio.cn/110/radios/60692/index_60692.m3u8?type=1&key=d') >= 0, '多路线作为高品质末位兜底');
  assert.ok(s.loUrls[0].indexOf('/radios/10692/') > 0);
  assert.equal(Y.mergeH5Lines(s, null), s, 'mergeH5Lines 对空入参不改变线路');
});

test('resolveStream()：lo -> hi 去重合并，末尾追加央广备选', async () => {
  const restore = mockGlobalFetch(async function () {
    return { ok: true, status: 200, json: async () => ({ data: { categories: [] } }) };
  });
  try {
    const st = {
      id: '639', title: '中国之声',
      loUrls: ['https://std.example/a.m3u8?k=1'],
      hiUrls: ['https://hi.example/h.aac?k=2', 'https://hi.example/h.mp3?k=3'],
      ytUrls: ['https://std.example/a.m3u8?k=1', 'https://hi.example/h.aac?k=2']
    };
    const urls = await Y.resolveStream(st);
    assert.deepEqual(urls, ['https://std.example/a.m3u8?k=1', 'https://hi.example/h.aac?k=2', 'https://hi.example/h.mp3?k=3']);
  } finally { restore(); }
});

function fakeAudioEl(opts) {
  const o = opts || {};
  const ls = {};
  return {
    src: '', error: null,
    addEventListener: function (type, fn) { (ls[type] = ls[type] || []).push(fn); },
    removeEventListener: function (type, fn) { ls[type] = (ls[type] || []).filter(function (f) { return f !== fn; }); },
    emit: function (type) { (ls[type] || []).slice().forEach(function (fn) { fn({ type: type }); }); },
    listenerCount: function (type) { return (ls[type] || []).length; },
    load: function () {},
    canPlayType: function (mime) { return (o.hls && /mpegurl/i.test(mime)) ? 'maybe' : ''; }
  };
}

test('hlsLive.attach：直连 MP3 可起播，起播成功后不再接管 error', function () {
  const el = fakeAudioEl();
  let fatal = 0;
  fakeFM.hlsLive.attach(el, ['https://ytcastmp3.radio.cn/77/stream_21364.mp3?type=1&key=x'], function () { fatal++; });
  assert.equal(el.src, 'https://ytcastmp3.radio.cn/77/stream_21364.mp3?type=1&key=x');
  el.emit('loadedmetadata');
  assert.equal(fatal, 0);
  assert.equal(el.listenerCount('error'), 0, '起播成功应撤掉初始 error 监听，断流交给播放器自动恢复');
  el.emit('error');
  assert.equal(fatal, 0);
  fakeFM.hlsLive.detach(el);
});

test('hlsLive.attach：直连 MP3 失败自动换下一条（MP3 -> HLS -> 全灭报错）', function () {
  const el = fakeAudioEl({ hls: true });
  let fatal = 0;
  const list = [
    'https://ytcastmp3.radio.cn/77/stream_21364.mp3?type=1&key=a',
    'https://ytlive.radio.cn/131/radios/20639/index_20639.m3u8?type=1&key=b'
  ];
  fakeFM.hlsLive.attach(el, list, function () { fatal++; });
  assert.ok(el.src.indexOf('/stream_21364.mp3') > 0);
  el.error = new Error('404');
  el.emit('error');
  assert.equal(fatal, 0, '第一条直连失败应换下一条');
  assert.ok(el.src.indexOf('/20639/index_20639.m3u8') > 0, '应换到 HLS 线路');
  el.emit('error');
  assert.equal(fatal, 1, '全部线路失败才 onFatal');
  fakeFM.hlsLive.detach(el);
});

test('hlsLive.attach：HLS 挂起超时自动换下一条', function () {
  const el = fakeAudioEl({ hls: true });
  let fatal = 0;
  const realSet = global.setTimeout, realClear = global.clearTimeout;
  let guard = null;
  global.setTimeout = function (fn, ms) {
    if (ms === 12000 && !guard) { guard = fn; return { guard: true }; }
    return realSet(fn, ms);
  };
  global.clearTimeout = function (id) {
    if (id && id.guard) return;
    return realClear(id);
  };
  const list = [
    'https://ytlive.radio.cn/131/radios/20639/index_20639.m3u8?type=1&key=a',
    'https://ytcastmp3.radio.cn/77/stream_21364.mp3?type=1&key=b'
  ];
  try {
    fakeFM.hlsLive.attach(el, list, function () { fatal++; });
    assert.ok(el.src.indexOf('/20639/index_20639.m3u8') > 0);
    assert.ok(guard, 'HLS 起播应挂超时守卫');
    guard();
    assert.equal(fatal, 0, 'HLS 超时应换线而不是直接放弃');
    assert.ok(el.src.indexOf('/stream_21364.mp3') > 0, '应换到直连 MP3 线路');
  } finally {
    global.setTimeout = realSet;
    global.clearTimeout = realClear;
    fakeFM.hlsLive.detach(el);
  }
});

test('hlsLive.attach：detach 后旧回调作废，不再触发 onFatal', function () {
  const el = fakeAudioEl();
  let fatal = 0;
  fakeFM.hlsLive.attach(el, ['https://ytcastmp3.radio.cn/77/stream_21364.mp3?type=1&key=a'], function () { fatal++; });
  fakeFM.hlsLive.detach(el);
  el.emit('error');
  assert.equal(fatal, 0);
  assert.equal(el.listenerCount('error'), 0);
});
