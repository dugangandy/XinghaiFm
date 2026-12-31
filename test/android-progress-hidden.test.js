/* 安卓桥的进度回传：页面隐藏后不再每秒 NATIVE.setProgress，但播放 / 暂停 / 切集等
   事件（syncMedia 强制推送）仍照常更新锁屏。用最小桥桩，不碰真实 DOM。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');

const progress = [];
const fakeAndroid = {
  setTrack: function () {}, setNav: function () {}, setPlaying: function () {},
  setProgress: function (pos, dur) { progress.push({ pos: pos, dur: dur }); },
  audioState: function () { return '{"exists":false}'; },
  audioLoad: function () {}, audioPlay: function () {}, audioPause: function () {},
  audioStop: function () {}, audioRate: function () {}, audioSeek: function () {}
};

const listeners = {};
global.document = {
  hidden: false,
  addEventListener: function (type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
  removeEventListener: function () {},
  body: { classList: { contains: function () { return false; }, toggle: function () {} } },
  activeElement: null,
  hasFocus: function () { return true; }
};
global.location = { href: 'http://192.168.1.8:8889/', protocol: 'http:' };
global.window = { fmAndroid: fakeAndroid, FM: {} };
const FM = (global.window.FM = global.window.FM || {});

let cur = null;
const playerOn = {};
FM.player = {
  get current() { return cur; },
  queue: [], index: 0, playing: true, nativeVideo: false, loaded: false, ready: false, media: null,
  on: function (type, fn) { (playerOn[type] = playerOn[type] || []).push(fn); },
  play: function () { return Promise.resolve(); },
  pause: function () {}, next: function () {}, prev: function () {}
};
FM.lib = {
  libId: 'l1', album: function () { return null; }, track: function () { return null; },
  progressOf: function () { return null; }
};
FM.ui = { isLibSwitching: function () { return false; } };

require('../js/android.js');

function emitTime(pos, dur) {
  (playerOn.time || []).forEach(function (fn) { fn(pos, dur); });
}

test('页面可见时按秒回传；隐藏后普通 time 事件不再调 setProgress', function () {
  const realNow = Date.now;
  let now = 1000000;
  Date.now = function () { return now; };
  try {
    progress.length = 0;
    cur = { id: 't1', title: '三体', duration: 100 };
    global.document.hidden = false;
    now = 1001000;
    emitTime(1, 100);
    assert.strictEqual(progress.length, 1, '可见时正常回传');
    assert.strictEqual(progress[0].pos, 1000);

    now = 1004000;
    global.document.hidden = true;
    emitTime(2, 100);
    assert.strictEqual(progress.length, 1, '隐藏后每秒回传应停止');

    now = 1005000;
    global.document.hidden = false;
    emitTime(3, 100);
    assert.strictEqual(progress.length, 2, '回到可见后恢复');
    assert.strictEqual(progress[1].pos, 3000);
  } finally {
    Date.now = realNow;
    global.document.hidden = false;
  }
});

test('隐藏时 syncMedia 的强制推送仍生效（暂停 / 切集 / 状态变化不能丢）', function () {
  const realNow = Date.now;
  let now = 2000000;
  Date.now = function () { return now; };
  try {
    progress.length = 0;
    cur = { id: 't2', title: '黑暗森林', duration: 100 };
    global.document.hidden = true;
    now = 2001000;
    FM.android.syncMedia(true);
    assert.strictEqual(progress.length, 1, '强制状态同步不受隐藏影响');
    assert.strictEqual(progress[0].pos, 0, '无媒体进度时推 0，由原生 tick 接管实时位置');
    /* 紧接着再来一次强制同步：force 不受 1 秒节流限制，保证事件落地 */
    now = 2001100;
    FM.android.syncMedia(true);
    assert.strictEqual(progress.length, 2);
  } finally {
    Date.now = realNow;
    global.document.hidden = false;
  }
});
