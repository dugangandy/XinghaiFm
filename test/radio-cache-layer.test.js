/* 云听取数层的缓存与控制参数（tools/yt.js）：
   - _meta=1：只返回元数据（不带直播 URL），且能缓存很久
   - _fresh=1：绕过缓存重取上游
   - 控制参数不能发给上游（上游会因未知参数验签失败）
   - 单台查询：命中单台缓存，不重新拉整省

   全部用 mock fetch，不打真实网络。跑法：node --test test/radio-cache-layer.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');

const YT = require('../tools/yt');

function mockFetch(fn) {
  const orig = globalThis.fetch;
  globalThis.fetch = fn;
  return function () { globalThis.fetch = orig; };
}

function stationResp(n, id) {
  return {
    status: 200,
    text: async function () {
      return JSON.stringify({ code: 0, data: [{
        contentId: id || '3371',
        title: '黄石交通广播',
        subtitle: '暂无节目单',
        image: 'https://ytmedia.radio.cn/a.jpg',
        playUrlLow: 'http://ytcast.radio.cn/129/radios/13432/index.m3u8?type=1&key=aaa',
        mp3PlayUrlLow: 'http://ytcastmp3.radio.cn/129/stream.mp3?type=1&key=bbb'
      }] });
    }
  };
}

/* yt.js 的缓存是模块级的（进程内共享），各用例必须用不同的省份码 /
   电台 id，否则前一个用例的缓存会让后一个用例走不到它想走的分支。 */
let seq = 0;
function uniqProv() { return '4200' + (10 + (seq++)); }
function uniqId() { return 'st' + (1000 + (seq++)); }

test('_meta=1：返回的条目不带直播 URL', async () => {
  let seenUrl = '';
  const restore = mockFetch(async function (url) {
    seenUrl = String(url);
    return stationResp();
  });
  try {
    const list = await YT.ytGet('stations', { categoryId: '0', provinceCode: uniqProv(), _meta: '1' });
    assert.equal(list.length, 1);
    assert.equal(list[0].title, '黄石交通广播');
    assert.equal(list[0].contentId, '3371');
    assert.equal(list[0].playUrlLow, undefined, '元数据里不应有直播 URL');
    assert.equal(list[0].mp3PlayUrlLow, undefined, '元数据里不应有 mp3 直播 URL');
    assert.ok(list[0].image, '台标要留着');
  } finally { restore(); }
});

test('控制参数 _meta 不发给上游（否则上游验签失败）', async () => {
  let seenUrl = '';
  const restore = mockFetch(async function (url) {
    seenUrl = String(url);
    return stationResp();
  });
  try {
    await YT.ytGet('stations', { categoryId: '0', provinceCode: uniqProv(), _meta: '1' });
    assert.ok(seenUrl, '应该真的发了一次请求');
    assert.ok(seenUrl.indexOf('_meta') < 0, '_meta 不能出现在上游 URL 里：' + seenUrl);
    assert.ok(seenUrl.indexOf('provinceCode=') >= 0, '业务参数要照常发');
  } finally { restore(); }
});

test('_fresh=1：绕过缓存重新请求上游', async () => {
  let calls = 0;
  const restore = mockFetch(async function () {
    calls++;
    return stationResp();
  });
  try {
    const p = { categoryId: '0', provinceCode: uniqProv() };
    await YT.ytGet('stations', p);
    const after = calls;
    await YT.ytGet('stations', p);
    assert.equal(calls, after, '同参数第二次应命中缓存');
    await YT.ytGet('stations', Object.assign({ _fresh: '1' }, p));
    assert.equal(calls, after + 1, '_fresh 应强制重新请求');
  } finally { restore(); }
});

test('单台查询：命中单台缓存，不重新拉整省', async () => {
  let listCalls = 0;
  const id = uniqId();
  const restore = mockFetch(async function (url) {
    if (String(url).indexOf('/web/appBroadcast/list') >= 0) { listCalls++; return stationResp(0, id); }
    return { status: 404, text: async () => 'not found' };
  });
  try {
    /* 先拉一次列表，顺带把这一台灌进单台缓存 */
    await YT.ytGet('stations', { categoryId: '0', provinceCode: uniqProv() });
    assert.equal(listCalls, 1);
    const one = await YT.ytGet('station', { id: id, provinceCode: '' });
    assert.equal(one.title, '黄石交通广播');
    assert.ok(one.playUrlLow, '单台必须带直播 URL');
    assert.equal(listCalls, 1, '命中单台缓存时不该再拉整省');
  } finally { restore(); }
});

test('单台查询：单台没命中才去拉整省', async () => {
  let listCalls = 0;
  const restore = mockFetch(async function (url) {
    if (String(url).indexOf('/web/appBroadcast/list') >= 0) {
      listCalls++;
      return { status: 200, text: async () => JSON.stringify({ code: 0, data: [{ contentId: 'other', title: '别的台' }] }) };
    }
    return { status: 404, text: async () => 'not found' };
  });
  try {
    await assert.rejects(YT.ytGet('station', { id: uniqId(), provinceCode: '' }), function (e) {
      assert.equal(e.status, 404);
      return true;
    });
    assert.ok(listCalls >= 1, '取不到时该回退去拉整省');
  } finally { restore(); }
});

test('stripUrls：只去掉直播 URL 字段，其余保留', () => {
  const out = YT.stripUrls({
    contentId: '1', title: '台', subtitle: 's', image: 'i',
    playUrlLow: 'a', mp3PlayUrlLow: 'b', mp3PlayUrlHigh: 'c', playUrlMulti: 'd',
    other: 'keep'
  });
  assert.deepEqual(Object.keys(out).sort(), ['contentId', 'image', 'other', 'subtitle', 'title']);
});

test('stationUrlsOf：收齐一条台的各条直播线路', () => {
  const urls = YT.stationUrlsOf({
    playUrlLow: 'a', mp3PlayUrlLow: 'b', mp3PlayUrlHigh: 'c',
    playUrlMulti: [{ url: 'd' }]
  });
  assert.deepEqual(urls.sort(), ['a', 'b', 'c', 'd']);
  /* 重复的只留一份 */
  const dup = YT.stationUrlsOf({ playUrlLow: 'a', mp3PlayUrlLow: 'a' });
  assert.deepEqual(dup, ['a']);
});
