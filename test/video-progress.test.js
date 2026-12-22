/* 安卓原生视频播放器的进度保存与恢复：
   - 原生每秒回传 time、退出回传 closed，网页据此落盘（秒）
   - 再次打开同一视频时从上次进度续播
   - 原生自己落盘的进度（毫秒）在网页本地落后时（异常退出、WebView 被回收）能并进来续播
   用最小 DOM/FM 桩把 player.js 跑起来，不碰真实播放器。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function makeEl() {
  const listeners = Object.create(null);
  return {
    src: '', currentTime: 0, duration: 0, paused: true, readyState: 4,
    playbackRate: 1, volume: 1, muted: false, videoWidth: 0, crossOrigin: null,
    addEventListener(n, fn) { (listeners[n] = listeners[n] || []).push(fn); },
    removeEventListener(n, fn) { listeners[n] = (listeners[n] || []).filter(f => f !== fn); },
    dispatch(n) { (listeners[n] || []).slice().forEach(fn => fn({ type: n })); },
    removeAttribute() { this.src = ''; },
    load() { if (!this.paused) { this.paused = true; this.dispatch('pause'); } },
    play() { this.paused = false; this.dispatch('play'); return Promise.resolve(); },
    pause() { if (!this.paused) { this.paused = true; this.dispatch('pause'); } }
  };
}

function makeEnv() {
  const progress = {};          // 网页本地进度（秒）{id:{p,d,done,t}}
  const nativeProgress = {};    // 原生落盘进度（毫秒）{id:{p,d,t}}
  const appState = { volume: 1, rate: 1, loop: 'all' };
  let playVideoArgs = null;

  const tracks = {
    V: { id: 'V', albumId: 'alb', title: '视频一', rel: 'v.mp4', kind: 'video', duration: 600 },
    V2: { id: 'V2', albumId: 'alb', title: '视频二', rel: 'v2.mp4', kind: 'video', duration: 600 }
  };

  const emitter = () => {
    const m = new Map();
    return { on(n, fn) { (m.get(n) || m.set(n, []).get(n)).push(fn); }, emit(n, ...a) { (m.get(n) || []).forEach(f => f(...a)); } };
  };

  const FM = {
    util: { clamp: (v, a, b) => Math.min(b, Math.max(a, v)), emitter, coverColors: () => ['#000', '#111'], initials: s => String(s || '').slice(0, 1) },
    db: { state: () => appState, setState(s) { Object.assign(appState, s); }, progress: () => progress, setProgress() {} },
    store: { touch() {}, flush() {} },
    lib: {
      rootName: '库', libId: 'lib1', track: id => tracks[id], album: id => ({ id, title: '专辑', seed: 'x' }),
      albumTracks: () => [tracks.V, tracks.V2], progressOf: id => progress[id],
      setProgress(id, p, d, done, at) { progress[id] = { p: p, d: d, done: !!done, t: Number(at) || Date.now() }; },
      setDuration() {}
    },
    fs: { remote: false, server: false, src: async rel => ({ url: 'blob:' + rel }), pushProgress() {}, pushMeta() {}, canSyncMeta: () => false },
    android: {
      native: true,
      videoAlive: () => true,
      playVideo(opts) { playVideoArgs = opts; },
      /* 原生落盘进度桥：返回 JSON 字符串（毫秒），没有返回空串 */
      videoProgress(id) { const r = nativeProgress[id]; return r ? JSON.stringify(r) : ''; }
    }
  };

  const document = {
    visibilityState: 'visible', hidden: false, handlers: Object.create(null),
    getElementById: () => makeEl(),
    addEventListener(n, fn) { (this.handlers[n] = this.handlers[n] || []).push(fn); },
    removeEventListener() {}, dispatch(n) { (this.handlers[n] || []).slice().forEach(fn => fn({ type: n })); }
  };

  const sandbox = {
    FM, document, console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {}, Date, Math, Promise, Map, Set, JSON, Number, String, Object, Array, Error, isFinite, parseFloat, parseInt,
    window: { FM, addEventListener(n, fn) { (document.handlers[n] = document.handlers[n] || []).push(fn); }, removeEventListener() {} },
    navigator: {}, requestAnimationFrame: fn => setTimeout(fn, 16)
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'js/sleeptimer.js'), 'utf8'), sandbox, { filename: 'sleeptimer.js' });
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'js/player.js'), 'utf8'), sandbox, { filename: 'player.js' });

  return {
    P: FM.player, progress, nativeProgress, appState,
    getPlayVideo: () => playVideoArgs,
    resetPlayVideo: () => { playVideoArgs = null; }
  };
}

const tick = (ms = 30) => new Promise(r => setTimeout(r, ms));

test('time 事件（秒）落盘，位置与时长正确', () => {
  const env = makeEnv();
  env.P.onNative('time', { id: 'V', index: 0, total: 2, title: '视频一', cur: 42.5, dur: 600, playing: true });
  assert.ok(env.progress.V, '应写入进度');
  assert.ok(Math.abs(env.progress.V.p - 42.5) < 0.01, '位置应为 42.5 秒，实际 ' + env.progress.V.p);
  assert.ok(Math.abs(env.progress.V.d - 600) < 0.01, '时长应为 600 秒');
  assert.equal(env.progress.V.done, false, '未看完不标记 done');
});

test('closed 事件落盘最终位置', () => {
  const env = makeEnv();
  env.P.onNative('closed', { id: 'V', index: 0, total: 2, title: '视频一', cur: 123.4, dur: 600 });
  assert.ok(env.progress.V, '应写入进度');
  assert.ok(Math.abs(env.progress.V.p - 123.4) < 0.01, '退出位置应为 123.4 秒，实际 ' + env.progress.V.p);
});

test('再次打开同一视频从上次进度续播（毫秒传给原生）', async () => {
  const env = makeEnv();
  env.progress.V = { p: 123.4, d: 600, done: false, t: Date.now() };
  env.P.playTrack({ id: 'V', albumId: 'alb', title: '视频一', rel: 'v.mp4', kind: 'video', duration: 600 });
  await tick(20);
  const args = env.getPlayVideo();
  assert.ok(args, '应调用原生 playVideo');
  assert.equal(args.start, 123400, 'start 应为 123400ms，实际 ' + (args && args.start));
});

test('接近结尾（离结尾<8s）不续播，从头开始', async () => {
  const env = makeEnv();
  env.progress.V = { p: 595, d: 600, done: false, t: Date.now() };
  env.P.playTrack({ id: 'V', albumId: 'alb', title: '视频一', rel: 'v.mp4', kind: 'video', duration: 600 });
  await tick(20);
  assert.equal(env.getPlayVideo().start, 0, '离结尾太近应从头播');
});

test('异常退出后靠原生落盘进度续播（网页本地落后）', async () => {
  const env = makeEnv();
  const now = Date.now();
  // 网页本地只到 10 秒（WebView 被回收前没来得及落盘最终位置）
  env.progress.V = { p: 10, d: 600, done: false, t: now - 60000 };
  // 原生自己落了 200 秒，时间更新
  env.nativeProgress.V = { p: 200000, d: 600000, t: now };
  env.P.playTrack({ id: 'V', albumId: 'alb', title: '视频一', rel: 'v.mp4', kind: 'video', duration: 600 });
  await tick(20);
  assert.equal(env.getPlayVideo().start, 200000, '应并进原生的 200 秒并续播，实际 ' + env.getPlayVideo().start);
  // 本地库也应被原生进度补齐（秒）
  assert.ok(env.progress.V && Math.abs(env.progress.V.p - 200) < 0.5, '本地进度应更新到 200 秒');
});

test('原生进度比本地旧时不覆盖本地', async () => {
  const env = makeEnv();
  const now = Date.now();
  env.progress.V = { p: 150, d: 600, done: false, t: now };
  env.nativeProgress.V = { p: 50000, d: 600000, t: now - 30000 };
  env.P.playTrack({ id: 'V', albumId: 'alb', title: '视频一', rel: 'v.mp4', kind: 'video', duration: 600 });
  await tick(20);
  assert.equal(env.getPlayVideo().start, 150000, '应保留本地更新的 150 秒，实际 ' + env.getPlayVideo().start);
});
