/* 原生切歌提示（AudioNav）与原生切歌后的网页对齐：
   - 网页把相邻曲目（含预取好的在线直链）推给原生，熄屏 / 蓝牙切歌时原生直接切
   - 原生切歌后 onAudioAdvanced 通知网页同步队列下标 / 当前曲目，不重新 audioLoad
   - 单曲循环 / 心动队尾等交给网页的特殊情况不推 autoNext
   用最小 fmAndroid 桩 + 原生垫片把 native-audio / player / android 跑起来。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const tick = (ms = 20) => new Promise(r => setTimeout(r, ms));

function emitter() {
  const m = new Map();
  return {
    on(n, fn) { (m.get(n) || (m.set(n, []), m.get(n))).push(fn); },
    off(n, fn) { const a = m.get(n) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); },
    emit(n, ...a) { (m.get(n) || []).slice().forEach(fn => fn(...a)); }
  };
}

function makeEnv() {
  const navCalls = [];
  const loads = [];
  const plays = [];
  const progressWrites = [];
  const onlineCalls = [];
  let songUrlHandler = () => Promise.resolve({ url: 'http://cdn/b.mp3' });
  const N = {
    curId: '', playing: false, loaded: false, pos: 0, dur: 0,
    audioLoad(json) {
      const o = JSON.parse(json);
      loads.push(o.id);
      this.curId = o.id;
      this.playing = false;
      this.loaded = false;
      this.pos = (Number(o.start) || 0) / 1000;
      this.dur = 0;
      setTimeout(() => {
        if (this.curId !== o.id) return;
        this.loaded = true;
        this.dur = 200;
        this.pushState();
      }, 5);
    },
    audioPlay() { plays.push(this.curId); this.playing = true; setTimeout(() => this.pushState(), 0); },
    audioPause() { this.playing = false; setTimeout(() => this.pushState(), 0); },
    audioStop() { this.curId = ''; this.playing = false; this.loaded = false; this.pushState(); },
    audioSeek(ms) { this.pos = (Number(ms) || 0) / 1000; },
    audioRate() {},
    audioState() { return JSON.stringify({ exists: false }); },
    setTrack() {}, setNav() {}, setPlaying() {}, setProgress() {},
    setNavHints(speed, p0, p1, p2, p3, p4, p5, n0, n1, n2, n3, n4, n5, a0, a1, a2, a3, a4, a5) {
      const pack = (id, rel, title, sub, cover, libId) => (id ? { id, rel, title, sub, cover, libId } : null);
      navCalls.push({
        speed,
        prev: pack(p0, p1, p2, p3, p4, p5),
        next: pack(n0, n1, n2, n3, n4, n5),
        auto: pack(a0, a1, a2, a3, a4, a5) || 'js'
      });
    },
    pushState() {
      const id = this.curId;
      if (FM.android && FM.android.onAudioState) {
        FM.android.onAudioState(JSON.stringify({
          id, playing: this.playing, pos: this.pos * 1000, dur: this.dur * 1000, ready: this.loaded
        }));
      }
    }
  };

  function makeEl() {
    const listeners = Object.create(null);
    return {
      src: '', currentTime: 0, duration: NaN, paused: true, readyState: 0, networkState: 0,
      playbackRate: 1, volume: 1, muted: false, videoWidth: 0, videoHeight: 0, error: null,
      crossOrigin: null, dataset: {},
      addEventListener(n, fn) { (listeners[n] = listeners[n] || []).push(fn); },
      removeEventListener(n, fn) { listeners[n] = (listeners[n] || []).filter(f => f !== fn); },
      emit(n, ev) { (listeners[n] || []).slice().forEach(fn => fn(ev || { type: n })); },
      removeAttribute(n) { if (String(n).toLowerCase() === 'src') { this.src = ''; this.readyState = 0; } },
      load() {}, play() { return Promise.resolve(); }, pause() {}
    };
  }
  const videoEl = makeEl();
  const progress = {};
  const appState = { volume: 1, rate: 1, loop: 'all' };
  const A = { id: 'A', albumId: 'alb', title: 'A', rel: 'a.mp3', duration: 200 };
  const B = { id: 'B', albumId: 'alb', title: 'B', rel: 'b.mp3', duration: 180 };
  const C = { id: 'C', albumId: 'alb', title: 'C', rel: 'c.mp3', duration: 240 };
  const M1 = { id: 'music:netease:1', mid: '1', music: true, kind: 'audio', title: 'M1', sub: 'S1', image: '', rel: '', directUrl: '', urls: [], urlAt: 0, duration: 200 };
  const M2 = { id: 'music:netease:2', mid: '2', music: true, kind: 'audio', title: 'M2', sub: 'S2', image: '', rel: '', directUrl: '', urls: [], urlAt: 0, duration: 200 };
  const tracks = { A, B, C, [M1.id]: M1, [M2.id]: M2 };

  const FM = {
    util: {
      emitter, clamp: (v, a, b) => Math.min(b, Math.max(a, v)),
      coverColors: () => ['#000', '#111'], initials: s => String(s || '').slice(0, 1)
    },
    db: { state: () => appState, setState(s) { Object.assign(appState, s); }, progress: () => progress, setProgress() {} },
    store: { touch() {}, flush() {} },
    media: { unsupported: () => false, needsTranscode: () => false, ALL: ['mp3'] },
    lib: {
      rootName: '库', libId: 'lib1',
      track: id => tracks[id] || null,
      album: id => ({ id, title: '专辑', seed: 'x' }),
      albumTracks: () => [A, B, C],
      progressOf: id => progress[id] || null,
      setProgress(id, p, d, done, at) {
        progressWrites.push({ id, p, d, done: !!done });
        progress[id] = { p, d, done: !!done, t: Number(at) || Date.now() };
      },
      setDuration() {}
    },
    fs: {
      remote: false, server: false, isAlist: false,
      canSyncMeta: () => false, pushProgress() {}, pushMeta() {},
      src(rel) { return Promise.resolve({ url: '/src/' + rel, revoke: null }); }
    },
    online: {
      quality: () => 'exhigh',
      picFor: u => u,
      songUrl(mid) {
        onlineCalls.push(mid);
        return Promise.resolve().then(() => songUrlHandler(mid));
      }
    },
    xmly: { quality: () => 'auto', progressOf() { return null; }, saveProgress() {}, historySync() { return Promise.resolve({}); } }
  };

  const document = {
    visibilityState: 'hidden', hidden: true, handlers: Object.create(null),
    getElementById(id) { return id === 'media' ? videoEl : null; },
    addEventListener(n, fn) { (this.handlers[n] = this.handlers[n] || []).push(fn); },
    removeEventListener() {}, hasFocus: () => false,
    body: { classList: { contains: () => false, toggle() {} } }, activeElement: null
  };
  let timerId = 1;
  const timers = new Map();
  function fastSetTimeout(fn, ms, ...args) {
    const n = Number(ms) || 0;
    /* 跳过 2 秒 armRecover / 15 秒 once 兜底等长定时器，避免测试被吊住 */
    if (n >= 1000) return 0;
    const id = timerId++;
    const t = setTimeout(() => { timers.delete(id); fn(...args); }, n);
    timers.set(id, t);
    return id;
  }
  function fastClearTimeout(id) { const t = timers.get(id); if (t) { clearTimeout(t); timers.delete(id); } }
  const windowObj = { FM, fmNative: null, fmAndroid: N, addEventListener() {}, removeEventListener() {} };
  const sandbox = {
    FM, document, console, setTimeout: fastSetTimeout, clearTimeout: fastClearTimeout,
    setInterval: () => 0, clearInterval() {}, Date, Math, Promise, Map, Set, JSON,
    Number, String, Object, Array, Error, isFinite, parseFloat, parseInt,
    window: windowObj, navigator: {}, location: { href: 'http://x/' }
  };
  windowObj.window = windowObj;
  sandbox.globalThis = sandbox;
  windowObj.FM = FM;
  for (const f of ['js/sleeptimer.js', 'js/native-audio.js', 'js/player.js', 'js/android.js']) {
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f });
  }
  const events = [];
  ['track', 'queue', 'state'].forEach(function (name) {
    FM.player.on(name, function (a, b) {
      if (name === 'state') events.push({ name, value: a });
      else if (name === 'queue') events.push({ name, index: b });
      else events.push({ name, id: a && a.id });
    });
  });
  return {
    FM, P: FM.player, N, navCalls, loads, plays, progressWrites, onlineCalls, events, tracks,
    setSongUrlHandler(fn) { songUrlHandler = fn; },
    reset() { navCalls.length = 0; loads.length = 0; plays.length = 0; events.length = 0; }
  };
}

test('播放本地队列时把前一首 / 下一首 / 播完续播提示推给原生', async () => {
  const env = makeEnv();
  const { P, tracks } = env;
  P.setQueue([tracks.A, tracks.B, tracks.C], 0, { autoplay: true });
  await tick(60);
  assert.equal(P.current.id, 'A');
  assert.ok(env.navCalls.length >= 1, '应推送原生切歌提示');
  const last = env.navCalls[env.navCalls.length - 1];
  assert.equal(last.next.id, 'B', '下一首是 B');
  assert.equal(last.next.rel, 'b.mp3', '本地曲目给相对路径，原生自己解析');
  assert.equal(last.auto.id, 'B', '播完自动续播 B');
  assert.equal(last.prev.id, 'C', '列表循环首条的上一首回绕到末项');
  assert.equal(last.speed, 1);
});

test('在线曲目预取直链完成后刷新下一首 / 播完续播提示', async () => {
  const env = makeEnv();
  const { P, tracks } = env;
  const m1 = tracks['music:netease:1'];
  const m2 = tracks['music:netease:2'];
  env.setSongUrlHandler(mid => Promise.resolve({ url: mid === '2' ? 'http://cdn/m2.mp3' : 'http://cdn/m1.mp3' }));
  P.setQueue([m1, m2], 0, { autoplay: true });
  await tick(60);
  assert.equal(P.current.id, m1.id);
  assert.ok(env.onlineCalls.includes('2'), '播 m1 时预取 m2 直链');
  assert.ok(env.onlineCalls.includes('1'), '播放当前曲目本身也要取链');
  await tick(20);
  const last = env.navCalls[env.navCalls.length - 1];
  assert.equal(last.next.id, m2.id);
  assert.equal(last.next.rel, 'http://cdn/m2.mp3', '在线曲目给已预取好的直链，原生不必等 WebView 取链');
  assert.equal(last.auto.rel, 'http://cdn/m2.mp3');
});

test('在线队列末首列表循环：播完续播回绕到首曲且带已解析直链', async () => {
  const env = makeEnv();
  const { P, tracks } = env;
  const m1 = tracks['music:netease:1'];
  const m2 = tracks['music:netease:2'];
  env.setSongUrlHandler(mid => Promise.resolve({ url: 'http://cdn/m' + mid + '.mp3' }));
  P.setQueue([m1, m2], 0, { autoplay: true });
  await tick(60);
  P.next();
  await tick(60);
  assert.equal(P.current.id, m2.id);
  const last = env.navCalls[env.navCalls.length - 1];
  assert.equal(last.auto.id, m1.id, '末首列表循环播完回到首曲');
  assert.equal(last.auto.rel, 'http://cdn/m1.mp3', '首首已有直链，可直接带给原生');
  assert.equal(last.next.id, m1.id);
  assert.equal(last.prev.id, m1.id);
});

test('随机播放：预取、原生提示与实际下一首取同一随机目标（带直链）', async () => {
  const env = makeEnv();
  const { P, tracks } = env;
  const m1 = tracks['music:netease:1'];
  const m2 = tracks['music:netease:2'];
  const m3 = { id: 'music:netease:3', mid: '3', music: true, kind: 'audio', title: 'M3', sub: 'S3', image: '', rel: '', directUrl: '', urls: [], urlAt: 0, duration: 200 };
  env.setSongUrlHandler(mid => Promise.resolve({ url: 'http://cdn/m' + mid + '.mp3' }));
  P.applyPrefs({ loop: 'shuffle' });
  P.setQueue([m1, m2, m3], 0, { autoplay: true });
  await tick(60);
  await tick(20);
  const last = env.navCalls[env.navCalls.length - 1];
  assert.ok(last.next && last.next.id, '随机模式也要推下一首提示');
  assert.equal(last.next.rel, 'http://cdn/m' + last.next.id.slice('music:netease:'.length) + '.mp3', '提示里的直链必须是已预取的那首');
  assert.ok(env.onlineCalls.includes(last.next.id.slice('music:netease:'.length)), '预取了同一首的直链');
  const want = last.next.id;
  P.next();
  await tick(60);
  assert.equal(P.current.id, want, '网页 next() 与预取 / 原生提示取同一随机目标');
});

test('单曲循环不推 auto，交给网页处理', async () => {
  const env = makeEnv();
  const { P, tracks } = env;
  P.setQueue([tracks.A, tracks.B], 0, { autoplay: true });
  await tick(60);
  P.applyPrefs({ loop: 'one' });
  await tick(10);
  const last = env.navCalls[env.navCalls.length - 1];
  assert.equal(last.auto, 'js', '单曲循环播完由网页重播当前曲');
  assert.equal(last.next.id, 'B', '手动下一首仍可直接切');
});

test('原生播完自动切下一首：同步当前曲目 / 下标 / 提示，不重新 audioLoad', async () => {
  const env = makeEnv();
  const { P, tracks } = env;
  P.setQueue([tracks.A, tracks.B, tracks.C], 0, { autoplay: true });
  await tick(60);
  env.reset();
  env.progressWrites.length = 0;
  env.N.curId = 'B';
  env.N.playing = true;
  env.N.loaded = true;
  env.N.dur = 180;
  env.N.pos = 0;
  env.FM.android.onAudioAdvanced('ended', JSON.stringify({
    id: 'B', rel: 'b.mp3', title: 'B', sub: '专辑', cover: '', libId: 'lib1'
  }));
  await tick(30);
  assert.equal(P.current.id, 'B', '网页当前曲目对齐到原生新曲');
  assert.equal(P.index, 1, '队列下标一起对齐');
  assert.equal(P.playing, true);
  assert.equal(env.loads.length, 0, '原生已经切好源，网页不能重新 audioLoad');
  const evTrack = env.events.filter(e => e.name === 'track');
  assert.ok(evTrack.some(e => e.id === 'B'), '派发 track(B) 更新界面 / 通知栏');
  const evQueue = env.events.filter(e => e.name === 'queue');
  assert.ok(evQueue.some(e => e.index === 1));
  assert.ok(env.progressWrites.some(w => w.id === 'A' && w.done), '播完的旧曲标记为已听完');
  /* 垫片归属切到新曲后，原生回推的状态能落到新曲上 */
  env.N.pushState();
  assert.equal(env.FM.nativeAudio.snapshot().id, 'B');
  assert.equal(env.FM.nativeAudio.snapshot().loaded, true);
  const last = env.navCalls[env.navCalls.length - 1];
  assert.equal(last.prev.id, 'A', '原生切歌后上一首是新曲的前一首');
  assert.equal(last.next.id, 'C', '网页已补推新的下一首提示');
  assert.equal(last.auto.id, 'C');
});

test('原生蓝牙下一首 / 上一首：网页对齐后继续 next/prev 用新下标', async () => {
  const env = makeEnv();
  const { P, tracks } = env;
  P.setQueue([tracks.A, tracks.B, tracks.C], 0, { autoplay: true });
  await tick(60);
  env.reset();
  env.FM.android.onAudioAdvanced('next', JSON.stringify({ id: 'B', rel: 'b.mp3', title: 'B', sub: '', cover: '', libId: 'lib1' }));
  await tick(20);
  assert.equal(P.current.id, 'B');
  assert.equal(P.index, 1);
  P.next();
  await tick(60);
  assert.equal(P.current.id, 'C', '对齐后手动下一首应是 C');
  assert.equal(P.index, 2);
  assert.ok(env.loads.includes('C'), '网页主动切歌仍走正常 audioLoad');
});

test('原生切到队列里找不到的在线曲目时用提示元数据补建曲目并对齐', async () => {
  const env = makeEnv();
  const { P, tracks } = env;
  P.setQueue([tracks.A, tracks.B], 0, { autoplay: true });
  await tick(60);
  env.FM.android.onAudioAdvanced('next', JSON.stringify({
    id: 'music:netease:9', rel: 'http://cdn/m9.mp3', title: '新歌', sub: '歌手', cover: 'http://img/9.jpg', libId: ''
  }));
  await tick(20);
  assert.equal(P.current.id, 'music:netease:9');
  assert.equal(P.current.title, '新歌');
  assert.equal(P.queue[P.queue.length - 1].id, 'music:netease:9');
  assert.equal(P.index, P.queue.length - 1);
});

test('无提示时回退原行为：原生 onAudioEnded 触发网页 next 加载下一首', async () => {
  const env = makeEnv();
  const { P, tracks } = env;
  P.setQueue([tracks.A, tracks.B], 0, { autoplay: true });
  await tick(60);
  env.reset();
  env.N.curId = 'A';
  env.N.playing = false;
  env.N.pushState();
  env.FM.android.onAudioEnded('A');
  await tick(60);
  assert.equal(P.current.id, 'B', '回退路径照旧由网页切到下一首');
  assert.ok(env.loads.includes('B'));
});
