/* 广播跨省聚合的纯合并函数（tools/yt.js 的 mergeStations）：多省电台合并去重。
   不打真实网络。跑法：node --test test/radio-agg.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');

const YT = require('../tools/yt');

test('mergeStations：多省数组合并，按 contentId 去重（先到先得）', () => {
  const anhui = [{ contentId: '1', title: '合肥台', _provinceName: '安徽' }, { contentId: '2', title: '安徽交通广播', _provinceName: '安徽' }];
  const beijing = [{ contentId: '2', title: '重复的安徽交通广播', _provinceName: '北京' }, { contentId: '3', title: '北京交通广播', _provinceName: '北京' }];
  const out = YT.mergeStations([anhui, beijing]);
  assert.equal(out.length, 3);
  assert.deepEqual(out.map(s => s.contentId), ['1', '2', '3']);
  /* 重复 id 保留首次出现的省 */
  assert.equal(out[1]._provinceName, '安徽');
});

test('mergeStations：跳过无 contentId / 空项，容忍空数组与非数组入参', () => {
  const list = [
    null,
    undefined,
    { contentId: '', title: '空 id' },
    { title: '缺 id' },
    { contentId: '9', title: '正常' }
  ];
  const out = YT.mergeStations([list, null, undefined, []]);
  assert.equal(out.length, 1);
  assert.equal(out[0].contentId, '9');
  assert.deepEqual(YT.mergeStations([]), []);
  assert.deepEqual(YT.mergeStations(null), []);
  assert.deepEqual(YT.mergeStations(undefined), []);
});

test('mergeStations：数字 id 按字符串去重', () => {
  const out = YT.mergeStations([
    [{ contentId: 639, title: 'A' }],
    [{ contentId: '639', title: 'B' }]
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].title, 'A');
});

function mockFetch(fn) {
  const orig = globalThis.fetch;
  globalThis.fetch = fn;
  return function () { globalThis.fetch = orig; };
}

test('aggregate：并发冷请求只跑一次聚合（in-flight 去重）', async () => {
  let provCalls = 0;
  let stationCalls = 0;
  const restore = mockFetch(async function (url) {
    const u = String(url);
    if (u.indexOf('/web/appProvince/list/all') >= 0) {
      provCalls++;
      return { status: 200, text: async () => JSON.stringify({ code: 0, data: [
        { provinceCode: 110000, provinceName: '北京' },
        { provinceCode: 340000, provinceName: '安徽' }
      ] }) };
    }
    if (u.indexOf('/web/appBroadcast/list') >= 0) {
      stationCalls++;
      const m = /provinceCode=(\d+)/.exec(u);
      const code = m ? m[1] : '';
      return { status: 200, text: async () => JSON.stringify({ code: 0, data: [
        { contentId: 'k' + code, title: '台' + code, subtitle: '', image: '', playUrlLow: '' }
      ] }) };
    }
    return { status: 404, text: async () => 'not found' };
  });
  try {
    const cat = '77771';
    const [a, b] = await Promise.all([
      YT.ytGet('radioCat', { categoryId: cat }),
      YT.ytGet('radioCat', { categoryId: cat })
    ]);
    assert.equal(provCalls, 1, '省份接口只请求一次');
    assert.equal(stationCalls, 2, '两省各一次，并发不应翻倍');
    assert.equal(a.length, 2);
    assert.equal(b.length, 2);
    assert.equal(a[0]._provinceName, '北京');
    assert.equal(a[0]._provinceCode, '110000');
  } finally { restore(); }
});

test('aggregate：全部上游失败时不缓存空结果，恢复后可重试', async () => {
  const cat = '77772';
  let failStations = true;
  const restore = mockFetch(async function (url) {
    const u = String(url);
    if (u.indexOf('/web/appProvince/list/all') >= 0) {
      return { status: 200, text: async () => JSON.stringify({ code: 0, data: [
        { provinceCode: 110000, provinceName: '北京' }
      ] }) };
    }
    if (u.indexOf('/web/appBroadcast/list') >= 0) {
      if (failStations) {
        return { status: 200, text: async () => JSON.stringify({ code: 5001, message: '上游繁忙' }) };
      }
      return { status: 200, text: async () => JSON.stringify({ code: 0, data: [
        { contentId: 'z1', title: '恢复台', subtitle: '', image: '', playUrlLow: '' }
      ] }) };
    }
    return { status: 404, text: async () => 'not found' };
  });
  try {
    const first = await YT.ytGet('radioCat', { categoryId: cat });
    assert.equal(first.length, 0, '首次全部失败返回空，但不缓存');
    failStations = false;
    const second = await YT.ytGet('radioCat', { categoryId: cat });
    assert.equal(second.length, 1, '上游恢复后再次请求可拿到数据');
    assert.equal(second[0].title, '恢复台');
  } finally { restore(); }
});
