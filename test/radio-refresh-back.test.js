/* 广播回听地址刷新（js/ytradio.js refreshBack）：
   按节目 id 去当天节目单取回听直链，写回 track 并更新节目标题 / 封面；
   匹配不到时返回空，由调用方保留旧地址兜底。不打真实网络。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');

const reqs = [];
let programsReply = [];
const fakeFM = {
  fs: {
    remote: false,
    apiFetch: async function (url) {
      reqs.push(url);
      return {
        ok: true, status: 200,
        json: async function () { return { ok: true, data: programsReply }; }
      };
    }
  },
  store: { read: function () { return null; }, write: function () {}, flush: function () {} }
};
global.window = { FM: fakeFM, Hls: undefined };
require('../js/ytradio.js');
const Y = fakeFM.ytradio;

test('refreshBack：按节目单刷新回听直链并更新曲目信息', async function () {
  const start = new Date(2026, 11, 30, 10, 0, 0).getTime();
  programsReply = [{
    id: 'p1', programName: '新节目名', startTime: start, endTime: start + 1800000,
    playUrlLow: 'http://a.example/back-low.m4a?key=new', playUrlHigh: 'http://a.example/back-high.m4a?key=new',
    image: 'http://img.example/cover.jpg'
  }];
  const track = {
    id: 'radio:s1:p1', radio: true, live: false, title: '旧标题',
    directUrl: 'http://a.example/old.m4a?key=expired', urls: ['http://a.example/old.m4a?key=expired'],
    station: { id: 's1', province: '420000' },
    prog: { id: 'p1', name: '旧标题', start: start, end: start + 1800000 }
  };
  const urls = await Y.refreshBack(track);
  assert.equal(reqs.length, 1);
  assert.ok(reqs[0].indexOf('/api/yt/programs?') === 0, '应请求节目单接口');
  assert.ok(reqs[0].indexOf('broadcastId=s1') >= 0);
  assert.ok(reqs[0].indexOf('date=2026-12-30') >= 0);
  assert.ok(urls.length >= 1);
  assert.equal(track.directUrl, 'https://a.example/back-low.m4a?key=new', '回听地址升 https 并写回');
  assert.deepEqual(track.urls, urls);
  assert.equal(track.title, '新节目名');
  assert.equal(track.prog.name, '新节目名');
  assert.equal(track.image, 'http://img.example/cover.jpg');
});

test('refreshBack：节目单里找不到对应节目时返回空且不改旧地址', async function () {
  programsReply = [{
    id: 'other', programName: '别的节目', startTime: Date.now() - 1000, endTime: Date.now() + 1000,
    playUrlLow: 'http://a.example/other.m4a'
  }];
  const track = {
    id: 'radio:s1:p1', radio: true, live: false, title: '回听',
    directUrl: 'http://a.example/old.m4a', urls: ['http://a.example/old.m4a'],
    station: { id: 's1' },
    prog: { id: 'p1', name: '回听', start: Date.now() - 3600000, end: Date.now() - 1800000 }
  };
  const urls = await Y.refreshBack(track);
  assert.deepEqual(urls, []);
  assert.equal(track.directUrl, 'http://a.example/old.m4a');
  assert.equal(track.urls[0], 'http://a.example/old.m4a');
});
