/* 安卓通知栏播放器小组件的封面传递：网页推给壳的封面地址对不对。
   重点是电台（radio:*）那一条：电台没有专辑，封面挂在 track.image 上，
   以前只认专辑封面 → 推给壳的地址恒为空 → 通知栏只能显示应用图标。
   用最小桩（window.fmAndroid + FM.player/FM.lib），不碰 DOM。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');

const pushed = [];
const fakeAndroid = {
  setTrack: function (title, sub, cover) { pushed.push({ title: title, sub: sub, cover: cover }); },
  setNav: function () {},
  setPlaying: function () {},
  setProgress: function () {},
  audioState: function () { return '{"exists":false}'; },
  audioLoad: function () {},
  audioPlay: function () {},
  audioPause: function () {},
  audioStop: function () {},
  audioRate: function () {},
  audioSeek: function () {}
};

/* document 只用到 addEventListener / removeEventListener */
global.document = {
  addEventListener: function () {},
  removeEventListener: function () {},
  body: { classList: { contains: function () { return false; }, toggle: function () {} } },
  activeElement: null
};
global.location = { href: 'http://192.168.1.8:8889/', protocol: 'http:' };
global.window = { fmAndroid: fakeAndroid, FM: {} };

const FM = (global.window.FM = global.window.FM || {});

/* 播放器桩：切这一集就能换 track */
let cur = null;
FM.player = {
  get current() { return cur; },
  queue: [],
  index: 0,
  playing: true,
  nativeVideo: false,
  loaded: false,
  ready: false,
  media: null,
  on: function () {},
  play: function () { return Promise.resolve(); },
  pause: function () {},
  next: function () {},
  prev: function () {}
};
/* 资源库桩：专辑封面挂在 album().cover 上 */
FM.lib = {
  libId: 'l1',
  album: function (id) {
    if (id === 'alb1') return { id: 'alb1', title: '三体', cover: '/api/cover/santi.jpg' };
    return null;
  },
  track: function () { return null; },
  progressOf: function () { return null; }
};
FM.ui = { isLibSwitching: function () { return false; } };
/* 网易云封面缩略图（真实实现见 online-track.test.js）：按显示尺寸拼 param */
FM.online = {
  picFor: function (u, size) {
    if (!u) return '';
    return u + (u.indexOf('?') >= 0 ? '&' : '?') + 'param=' + size;
  }
};

require('../js/android.js');

const STATION = 'https://ytmedia.radio.cn/CCYT%2F202302%2F09%2F16%2FooaRWbtET4tHDAMFR2023020916528.png';

test('专辑封面照旧推给壳', () => {
  pushed.length = 0;
  cur = { id: 't1', title: '三体', albumId: 'alb1' };
  FM.android.syncMedia(true);
  assert.equal(pushed.length, 1, '应推一次');
  assert.equal(pushed[0].cover, 'http://192.168.1.8:8889/api/cover/santi.jpg',
    '站内相对路径要补成绝对地址：' + pushed[0].cover);
});

test('电台台标推给壳：地址不能是空', () => {
  pushed.length = 0;
  cur = { id: 'radio:1', title: '中国之声', radio: true, image: STATION };
  FM.android.syncMedia(true);
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].cover, STATION, '电台的封面应是台标图：' + pushed[0].cover);
});

test('电台回听没节目图时退回台标', () => {
  pushed.length = 0;
  cur = { id: 'radio:1:9', title: '整点新闻', radio: true, image: '', station: { image: STATION } };
  FM.android.syncMedia(true);
  assert.equal(pushed[0].cover, STATION, '没节目图就用台标：' + pushed[0].cover);
});

test('电台协议相对地址补成 http', () => {
  pushed.length = 0;
  cur = { id: 'radio:2', title: '央广', radio: true, image: '//ytmedia.radio.cn/x.png' };
  FM.android.syncMedia(true);
  assert.equal(pushed[0].cover, 'http://ytmedia.radio.cn/x.png', '协议相对要补协议：' + pushed[0].cover);
});

test('没有任何封面时推空串（壳那边退回应用图标）', () => {
  pushed.length = 0;
  cur = { id: 'radio:3', title: '某台', radio: true, image: '' };
  FM.android.syncMedia(true);
  assert.equal(pushed[0].cover, '');
});

test('在线音乐：封面用歌曲图、副标题用歌手', () => {
  pushed.length = 0;
  cur = {
    id: 'music:netease:186016', title: '晴天', music: true, sub: '周杰伦',
    image: 'https://p1.music.126.net/x.jpg', albumId: ''
  };
  FM.android.syncMedia(true);
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].sub, '周杰伦');
  assert.equal(pushed[0].cover, 'https://p1.music.126.net/x.jpg?param=500y500', '通知栏取 500y500 缩略图，别下原图');
});

test('在线音乐没封面时推空串、副标题退回默认文案', () => {
  pushed.length = 0;
  cur = { id: 'music:netease:2', title: '无图歌', music: true, sub: '', image: '' };
  FM.android.syncMedia(true);
  assert.equal(pushed[0].cover, '');
  assert.equal(pushed[0].sub, '网易云音乐');
});

test('喜马拉雅有声书：封面用 track.image、副标题用主播', () => {
  pushed.length = 0;
  cur = {
    id: 'xmly:101', title: '第1集', xmly: true, sub: '主播小A', album: '某专辑',
    image: 'https://imagev2.xmcdn.com/group1/M00/01.jpg', albumId: ''
  };
  FM.android.syncMedia(true);
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].title, '第1集');
  assert.equal(pushed[0].sub, '主播小A');
  assert.equal(pushed[0].cover, 'https://imagev2.xmcdn.com/group1/M00/01.jpg');
});

test('喜马拉雅有声书没封面时不回落本地专辑（专辑 id 可能撞号）', () => {
  pushed.length = 0;
  /* 故意给一个本地存在的 albumId：有声书不该拿本地专辑封面顶替 */
  cur = { id: 'xmly:102', title: '无图集', xmly: true, sub: '', album: '', image: '', albumId: 'alb1' };
  FM.android.syncMedia(true);
  assert.equal(pushed[0].cover, '', '有声书没封面应推空串，由壳退回默认占位图');
  assert.equal(pushed[0].sub, '喜马拉雅有声书');
});

test('喜马拉雅有声书切章节：封面跟着换，副标题可回落到专辑名', () => {
  pushed.length = 0;
  cur = {
    id: 'xmly:201', title: '第2集', xmly: true, sub: '', album: '三体广播剧',
    image: 'https://imagev2.xmcdn.com/group2/M00/02.jpg'
  };
  FM.android.syncMedia(true);
  assert.equal(pushed[0].cover, 'https://imagev2.xmcdn.com/group2/M00/02.jpg');
  assert.equal(pushed[0].sub, '三体广播剧');
  /* 播放 / 暂停态变化时封面不变（同一首不该丢封面） */
  const wasPlaying = FM.player.playing;
  FM.player.playing = false;
  try {
    FM.android.syncMedia(true);
    assert.equal(pushed[1].cover, 'https://imagev2.xmcdn.com/group2/M00/02.jpg');
  } finally {
    FM.player.playing = wasPlaying;
  }
  /* 切下一章：封面换成新地址 */
  cur = {
    id: 'xmly:202', title: '第3集', xmly: true, sub: '', album: '三体广播剧',
    image: 'https://imagev2.xmcdn.com/group2/M00/03.jpg'
  };
  FM.android.syncMedia(true);
  assert.equal(pushed[2].cover, 'https://imagev2.xmcdn.com/group2/M00/03.jpg');
});
