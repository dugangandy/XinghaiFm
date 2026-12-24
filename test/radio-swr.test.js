/* SWR / 聚合刷新边界（tools/yt.js）：
   - meta 目录类过期后先返回旧值并后台刷新一次
   - 带时效 key 的接口（节目单）不走 SWR，过期同步重取
   - 已有旧榜时，后台刷新有省份失败不覆盖完整榜
   全部用 mock fetch + 假时钟，不打真实网络。跑法：node --test test/radio-swr.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');

const YT = require('../tools/yt');

function mockFetch(fn) {
  const orig = globalThis.fetch;
  globalThis.fetch = fn;
  return function () { globalThis.fetch = orig; };
}
function withFakeNow(fn) {
  const realNow = Date.now;
  let now = realNow();
  Date.now = function () { return now; };
  return Promise.resolve()
    .then(function () { return fn({ advance: function (ms) { now += ms; } }); })
    .finally(function () { Date.now = realNow; });
}
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms || 10); }); }

test('SWR：meta 电台列表过期先返回旧值，后台只刷新一次', async function () {
  let calls = 0;
  const restore = mockFetch(async function () {
    calls++;
    return {
      status: 200,
      text: async function () {
        return JSON.stringify({ code: 0, data: [{
          contentId: 's1', title: '台-v' + calls, image: '',
          playUrlLow: 'http://ytcast/live.m3u8?key=' + calls
        }] });
      }
    };
  });
  try {
    await withFakeNow(async function (clock) {
      const p = { categoryId: '0', provinceCode: '999801', _meta: '1' };
      const first = await YT.ytGet('stations', p);
      assert.equal(first[0].title, '台-v1');
      assert.equal(first[0].playUrlLow, undefined, 'meta 结果不带直播 URL');
      assert.equal(calls, 1);

      clock.advance(60 * 60 * 1000 + 1);   // 超过目录 1h TTL，仍在 stale 窗口
      const [a, b] = await Promise.all([
        YT.ytGet('stations', p),
        YT.ytGet('stations', p)
      ]);
      assert.equal(a[0].title, '台-v1', '过期后先返回旧数据');
      assert.equal(b[0].title, '台-v1');
      await sleep(20);
      assert.equal(calls, 2, '并发两次只触发一次后台刷新');

      const fresh = await YT.ytGet('stations', p);
      assert.equal(fresh[0].title, '台-v2', '下次请求拿到刷新后的数据');
      assert.equal(fresh[0].playUrlLow, undefined, '刷新后仍返回 meta');
    });
  } finally { restore(); }
});

test('SWR：节目单带时效 key，过期必须同步重取而不是返回旧值', async function () {
  let calls = 0;
  const restore = mockFetch(async function () {
    calls++;
    return {
      status: 200,
      text: async function () {
        return JSON.stringify({ code: 0, data: [{
          id: 'p' + calls, programName: '节目' + calls,
          startTime: 1, endTime: 2,
          playUrlLow: 'http://ytrecord/ep' + calls + '.m4a?key=' + calls
        }] });
      }
    };
  });
  try {
    await withFakeNow(async function (clock) {
      const p = { broadcastId: 'bid-swr-1', date: '2026-12-24' };
      const a = await YT.ytGet('programs', p);
      assert.equal(a[0].playUrlLow, 'http://ytrecord/ep1.m4a?key=1');
      assert.equal(calls, 1);
      clock.advance(5 * 60 * 1000 + 1);    // 超过 5min TTL，但远在旧值 stale 窗口内
      const b = await YT.ytGet('programs', p);
      assert.equal(calls, 2, '节目单过期应同步请求上游');
      assert.equal(b[0].playUrlLow, 'http://ytrecord/ep2.m4a?key=2', '不能返回过期 key 的旧节目单');
    });
  } finally { restore(); }
});

test('聚合 SWR：已有旧榜时，后台刷新有省份失败不覆盖完整榜', async function () {
  const cat = '88881';
  let failOne = false;
  const restore = mockFetch(async function (url) {
    const u = String(url);
    if (u.indexOf('/web/appProvince/list/all') >= 0) {
      return { status: 200, text: async function () {
        return JSON.stringify({ code: 0, data: [
          { provinceCode: 110000, provinceName: '北京' },
          { provinceCode: 340000, provinceName: '安徽' }
        ] });
      } };
    }
    if (u.indexOf('/web/appBroadcast/list') >= 0) {
      if (failOne && /provinceCode=110000/.test(u)) {
        return { status: 200, text: async function () { return JSON.stringify({ code: 5001, message: '上游繁忙' }); } };
      }
      const m = /categoryId=(\d+)/.exec(u);
      const p = /provinceCode=(\d+)/.exec(u);
      return { status: 200, text: async function () {
        return JSON.stringify({ code: 0, data: [{
          contentId: 'c' + (m ? m[1] : '') + '-' + (p ? p[1] : ''),
          title: '台-' + (p ? p[1] : ''), image: '', playUrlLow: ''
        }] });
      } };
    }
    return { status: 404, text: async function () { return 'not found'; } };
  });
  try {
    await withFakeNow(async function (clock) {
      const p = { categoryId: cat, _meta: '1' };
      const first = await YT.ytGet('radioCat', p);
      assert.equal(first.length, 2, '冷启动两省各一台');

      clock.advance(60 * 60 * 1000 + 1);   // 榜单过期，进入 stale 窗口
      failOne = true;
      const stale = await YT.ytGet('radioCat', p);
      assert.equal(stale.length, 2, '过期先返回旧完整榜');
      await sleep(30);                     // 等后台刷新跑完（一省失败 → 只聚合到 1 台）
      const after = await YT.ytGet('radioCat', p);
      assert.equal(after.length, 2, '残缺结果不能覆盖旧完整榜');
      assert.equal(after[0]._provinceName, '北京');
      await sleep(30);
    });
  } finally { restore(); }
});
