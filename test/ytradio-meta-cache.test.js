/* 前端 meta 列表会话缓存（js/ytradio.js）：
   - 同参数二次调用不重复请求，返回克隆互不污染
   - fresh 强刷后用新结果覆盖缓存
   不打真实网络。跑法：node --test test/ytradio-meta-cache.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');

let calls = 0;
const fakeFM = {
  fs: {
    remote: false,
    apiFetch: async function (url) {
      if (url.indexOf('/api/yt/stations?') !== 0) throw new Error('unexpected ' + url);
      calls++;
      return {
        ok: true, status: 200,
        json: async function () {
          return { ok: true, data: [{
            contentId: 'cache-1', title: '台-v' + calls, image: '',
            playUrlLow: 'http://ytcast/x.m3u8?key=' + calls
          }] };
        }
      };
    }
  },
  store: { read: function () { return null; }, write: function () {} }
};
global.window = { FM: fakeFM, Hls: undefined };
require('../js/ytradio.js');
const Y = fakeFM.ytradio;

test('stations(meta)：二次调用命中缓存，且返回克隆互不污染', async function () {
  const a = await Y.stations({ meta: true });
  assert.equal(calls, 1);
  assert.equal(a[0].title, '台-v1');
  a[0].title = '被调用方改掉';
  a[0].province = '420000';
  const b = await Y.stations({ meta: true });
  assert.equal(calls, 1, '同参数不应再次请求');
  assert.equal(b[0].title, '台-v1', '缓存对象不能被调用方污染');
  assert.equal(b[0].province, '', '克隆后 province 互不影响');
});

test('stations(meta + fresh)：强刷结果覆盖缓存，后续读到新值', async function () {
  const fresh = await Y.stations({ meta: true, fresh: true });
  assert.equal(fresh[0].title, '台-v2', 'fresh 应重新请求');
  assert.equal(calls, 2);
  const again = await Y.stations({ meta: true });
  assert.equal(again[0].title, '台-v2', 'fresh 结果写完缓存，后续不再读旧值');
  assert.equal(calls, 2);
});
