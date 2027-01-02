/* native-audio.js 的原生回推过滤：只认当前这条曲目，stop / 切库清空后迟到的
   回推不能复活旧曲目或污染新曲目。用最小 window.fmAndroid 桩，不碰 DOM。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');

const fakeAndroid = {
  audioLoad: function () {},
  audioPlay: function () {},
  audioPause: function () {},
  audioStop: function () {},
  audioRate: function () {},
  audioSeek: function () {},
  audioState: function () { return '{"exists":false}'; }
};
global.window = { fmAndroid: fakeAndroid, FM: {} };
require('../js/native-audio.js');

const FM = global.window.FM;
const NA = FM.nativeAudio;
const el = NA.element();

function listen(types) {
  const got = [];
  const offs = types.map(function (t) {
    const fn = function () { got.push(t); };
    el.addEventListener(t, fn);
    return function () { el.removeEventListener(t, fn); };
  });
  return {
    got: got,
    close: function () { offs.forEach(function (f) { f(); }); }
  };
}
function reset() {
  el.pause();
  el.removeAttribute('src');
  el.load();
}
function startTrack(id) {
  NA.setTrack({ id: id });
  el.src = '/media/' + id + '.mp3';
  el.load();
}

test('停止清空后迟到的 playing=true 回推不复活旧曲目', function () {
  reset();
  startTrack('old');
  reset();
  const ev = listen(['play', 'playing', 'loadedmetadata', 'timeupdate']);
  NA.onState(JSON.stringify({ id: 'old', playing: true, pos: 5000, dur: 60000 }));
  ev.close();
  assert.deepStrictEqual(ev.got, []);
  const s = NA.snapshot();
  assert.equal(s.id, '');
  assert.equal(s.playing, false);
  assert.equal(s.loaded, false);
  assert.equal(s.pos, 0);
});

test('停止清空后迟到的 error / ended 被忽略', function () {
  reset();
  startTrack('old');
  reset();
  const ev = listen(['error', 'ended', 'pause']);
  NA.onError(JSON.stringify({ id: 'old', msg: 'boom' }));
  NA.onEnded('old');
  NA.onEnded();
  ev.close();
  assert.deepStrictEqual(ev.got, []);
  assert.equal(NA.snapshot().playing, false);
});

test('旧 id 的 state / error / ended 不污染新曲目', function () {
  reset();
  startTrack('new1');
  NA.onState(JSON.stringify({ id: 'new1', playing: true, pos: 2000, dur: 10000 }));
  assert.equal(NA.snapshot().playing, true);
  assert.equal(NA.snapshot().loaded, true);

  const ev = listen(['error', 'ended', 'pause', 'loadedmetadata', 'timeupdate']);
  NA.onState(JSON.stringify({ id: 'old', playing: false, pos: 0, dur: 0 }));
  NA.onError(JSON.stringify({ id: 'old', msg: 'late' }));
  NA.onEnded('old');
  ev.close();
  assert.deepStrictEqual(ev.got, []);
  const s = NA.snapshot();
  assert.equal(s.id, 'new1');
  assert.equal(s.playing, true);
  assert.equal(s.pos, 2);
});

test('pendingId 为空时带 id 的回推也被丢弃', function () {
  reset();
  el.src = '/media/ghost.mp3';
  const ev = listen(['play', 'playing', 'loadedmetadata']);
  NA.onState(JSON.stringify({ id: 'ghost', playing: true, pos: 1000, dur: 5000 }));
  ev.close();
  assert.deepStrictEqual(ev.got, []);
  assert.equal(NA.snapshot().id, '');
  assert.equal(NA.snapshot().playing, false);
});

test('新曲挂上后，原生迟到的空 id 停止回推不冲掉新曲状态', function () {
  reset();
  startTrack('new2');
  NA.onState(JSON.stringify({ id: 'new2', playing: true, pos: 3000, dur: 12000 }));
  assert.equal(NA.snapshot().playing, true);
  assert.equal(NA.snapshot().loaded, true);

  const ev = listen(['pause', 'timeupdate', 'play']);
  NA.onState(JSON.stringify({ id: '', playing: false, pos: 0, dur: 0 }));
  ev.close();
  assert.deepStrictEqual(ev.got, []);
  const s = NA.snapshot();
  assert.equal(s.id, 'new2');
  assert.equal(s.playing, true);
  assert.equal(s.pos, 3);
});

test('旧 APK 没带 id 字段的回推仍按旧行为放行', function () {
  reset();
  startTrack('legacy');
  NA.onState(JSON.stringify({ playing: true, pos: 500, dur: 3000 }));
  const s = NA.snapshot();
  assert.equal(s.playing, true);
  assert.equal(s.loaded, true);
  assert.equal(s.pos, 0.5);
});

test('在线音乐（music:*）的原生进度不并进资源库、不上报', function () {
  let wrote = 0;
  FM.lib = {
    progressOf: function () { return null; },
    setProgress: function () { wrote++; }
  };
  FM.fs = {
    canSyncMeta: function () { return true; },
    pushProgress: function () { wrote++; }
  };
  const d = NA.syncFromNative({ id: 'music:netease:123', pos: 5000, dur: 200000, t: Date.now() });
  assert.equal(d.id, 'music:netease:123');
  assert.equal(wrote, 0);
  delete FM.lib;
  delete FM.fs;
});

test('原生自己切歌：setTrack(track, rel) 切归属与源地址，等原生回推重建元数据', function () {
  reset();
  startTrack('old');
  NA.onState(JSON.stringify({ id: 'old', playing: true, pos: 5000, dur: 60000 }));
  const ev = listen(['loadedmetadata', 'timeupdate', 'error', 'ended']);
  NA.setTrack({ id: 'new' }, '/media/new.mp3');
  assert.equal(NA.snapshot().id, 'new', '归属已切到新曲');
  assert.equal(el.src, '/media/new.mp3', '源地址同步成新曲');
  assert.equal(NA.snapshot().loaded, false, '旧曲的时长 / 位置清掉，等原生回推');
  assert.equal(NA.snapshot().playing, true, '原生切歌都是 autoplay，先占播放态');
  NA.onState(JSON.stringify({ id: 'old', playing: true, pos: 60000, dur: 60000 }));
  assert.deepStrictEqual(ev.got, [], '旧曲迟到的状态被过滤');
  NA.onState(JSON.stringify({ id: 'new', playing: true, pos: 500, dur: 180000 }));
  assert.ok(ev.got.includes('loadedmetadata'), '新曲回推后重新派发 loadedmetadata');
  assert.equal(NA.snapshot().dur, 180);
  ev.close();
});
