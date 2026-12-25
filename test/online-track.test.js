/* js/online.js 的最近播放 / 喜欢 id 归一化：
   buildTrack 产出的播放队列 track.id 带 music:netease: 前缀，而收藏 / 相似歌曲接口 / 网易云接口都只认裸数字 id。
   pushRecent / toggleLike 必须把前缀剥掉，否则 onlineEnsureRecs 拿带前缀的 id 调 simi 会被后端 400 拒绝。
   用最小 FM.store 桩在 vm 里跑 js/online.js。跑法：node --test test/online-track.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function makeEnv(seed) {
  const data = Object.assign({}, seed || {});
  const store = {
    read(k, d) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : d; },
    write(k, v) { data[k] = v; },
    touch() {}
  };
  const FM = {
    store: store,
    fs: { remote: true, apiFetch: async function () { throw new Error('unexpected network'); } }
  };
  const sandbox = { FM: FM, window: { FM: FM, fmNative: null }, URLSearchParams: URLSearchParams, console: console };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'js/online.js'), 'utf8'), sandbox, { filename: 'online.js' });
  return { O: FM.online, data: data };
}

test('pushRecent：buildTrack 的带前缀 id 存成裸数字，重复播放去重', () => {
  const env = makeEnv();
  const track = env.O.buildTrack({ id: 3474556028, name: '年上男', artist: ['A'], duration: 1000 });
  assert.equal(track.id, 'music:netease:3474556028');
  env.O.pushRecent(track);
  assert.equal(env.O.recent().length, 1);
  assert.equal(env.O.recent()[0].id, '3474556028');
  assert.match(env.O.recent()[0].id, /^\d+$/, '种子 id 必须是 simi 接口接受的裸数字');
  env.O.pushRecent(env.O.buildTrack({ id: 3474556028, name: '年上男' }));
  assert.equal(env.O.recent().length, 1);
  env.O.pushRecent(env.O.buildTrack({ id: 222, name: '下一首' }));
  assert.deepEqual(env.O.recent().map(function (x) { return x.id; }), ['222', '3474556028']);
});

test('pushRecent：只有前缀没有 mid 也能归一化，旧数据里的前缀条目会被去重替换', () => {
  const env = makeEnv({ 'online.recent': [{ id: 'music:netease:88', name: '旧记录' }] });
  env.O.pushRecent({ id: 'music:netease:88', name: '新记录' });
  const list = env.O.recent();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, '88');
  assert.equal(list[0].name, '新记录');
  env.O.pushRecent({ id: '' });
  assert.equal(env.O.recent().length, 1);
});

test('toggleLike：喜欢与取消都按裸数字 id 匹配，带前缀查询也命中', () => {
  const env = makeEnv();
  const track = env.O.buildTrack({ id: 555, name: '收藏曲', artist: ['B'], duration: 2000 });
  assert.equal(env.O.toggleLike(track), true);
  assert.equal(env.O.liked().length, 1);
  assert.equal(env.O.liked()[0].id, '555');
  assert.equal(env.O.isLiked('555'), true);
  assert.equal(env.O.isLiked('music:netease:555'), true);
  assert.equal(env.O.toggleLike({ id: '555' }), false);
  assert.equal(env.O.liked().length, 0);
  assert.equal(env.O.isLiked('555'), false);
});
