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

test('setLikedMany：批量收藏带去重与已存在跳过，返回真实变更数', () => {
  const env = makeEnv();
  const items = [
    { id: 11, name: 'A', artist: ['x'], album: 'al', pic: 'http://p1.music.126.net/a.jpg', duration: 100 },
    { id: 'music:netease:22', name: 'B' },
    { id: '22', name: 'B2', artist: 'y' }   /* 带前缀与裸 id 归一后重复，以后者为准 */
  ];
  assert.equal(env.O.setLikedMany(items, true), 2);
  const list = env.O.liked();
  assert.equal(list.length, 2);
  assert.equal(env.O.isLiked('11'), true);
  assert.equal(env.O.isLiked('22'), true);
  assert.equal(list.find(function (x) { return x.id === '11'; }).pic, 'https://p1.music.126.net/a.jpg', 'http 封面归一成 https');
  assert.deepEqual(list.find(function (x) { return x.id === '22'; }).artist, ['y']);
  assert.equal(list.find(function (x) { return x.id === '22'; }).name, 'B2');
  assert.equal(env.O.setLikedMany(items, true), 0, '已收藏的再收藏不产生变更');
  assert.equal(env.O.liked().length, 2);
  assert.equal(env.O.setLikedMany([{ id: '11' }, { id: '999' }], false), 1, '取消只计实际移除的条目');
  assert.equal(env.O.isLiked('11'), false);
  assert.equal(env.O.isLiked('22'), true);
  assert.equal(env.O.setLikedMany([], true), 0);
  assert.equal(env.O.setLikedMany(null, false), 0);
});

test('setLikedMany：超过 300 首上限时截断，新收藏靠前、最早的收藏被挤出', () => {
  const env = makeEnv();
  assert.equal(env.O.setLikedMany([{ id: '1', name: '旧' }], true), 1);
  const many = [];
  for (let i = 2; i <= 305; i++) many.push({ id: String(i), name: 'N' + i });
  assert.equal(env.O.setLikedMany(many, true), 304);
  const list = env.O.liked();
  assert.equal(list.length, 300);
  assert.equal(list[0].id, '2', '新收藏排在前面');
  assert.equal(env.O.isLiked('1'), false, '超限后最早的收藏被挤出');
  assert.equal(env.O.isLiked('301'), true);
  assert.equal(env.O.isLiked('302'), false);
});

test('picFor：网易云 CDN 图片按显示尺寸拼 param，保留已有 param 与其他站点地址', () => {
  const env = makeEnv();
  const O = env.O;
  assert.equal(O.picFor('http://p4.music.126.net/a==/1.jpg', '200y200'), 'https://p4.music.126.net/a==/1.jpg?param=200y200');
  assert.equal(O.picFor('https://p4.music.126.net/a==/1.jpg', ''), 'https://p4.music.126.net/a==/1.jpg');
  assert.equal(O.picFor('https://p4.music.126.net/a==/1.jpg?param=100y100', '800y800'), 'https://p4.music.126.net/a==/1.jpg?param=100y100');
  assert.equal(O.picFor('https://p4.music.126.net/a==/1.jpg?x=1', '200y200'), 'https://p4.music.126.net/a==/1.jpg?x=1&param=200y200');
  assert.equal(O.picFor('https://example.com/a.jpg', '200y200'), 'https://example.com/a.jpg');
  assert.equal(O.picFor('', '200y200'), '');
});
