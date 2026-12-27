/* 播放器切集一致性（蓝牙/锁屏切下一首不能「界面切了歌没切」）：
   - 取源（FM.fs.src / 在线取链）还没完成时，当前曲目、队列下标、track/queue 事件都不动，
     旧曲目继续播
   - 取源失败：旧曲目与界面保持原样，只收 loading 并报错
   - 取源期间又切了别的歌：先前那次迟到的结果作废
   - 在线音乐：播当前这首时预取下一首直链，切下一首不再临时取链
   用最小 window/document 桩把 player.js 跑起来，不碰真实 <audio>。 */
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

function defer() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function makeEnv() {
  const DUR = { '/src/a.mp3': 200, '/src/b.mp3': 180, '/src/c.mp3': 240, '/src/x.mp3': 100 };
  const bus = emitter();

  function makeEl() {
    const listeners = Object.create(null);
    const el = {
      src: '', currentTime: 0, duration: NaN, paused: true, readyState: 0, networkState: 0,
      playbackRate: 1, volume: 1, muted: false, videoWidth: 0, videoHeight: 0, error: null,
      crossOrigin: null, dataset: {},
      addEventListener(n, fn) { (listeners[n] = listeners[n] || []).push(fn); },
      removeEventListener(n, fn) { listeners[n] = (listeners[n] || []).filter(f => f !== fn); },
      emit(n, ev) { (listeners[n] || []).slice().forEach(fn => fn(ev || { type: n })); },
      removeAttribute(n) { if (String(n).toLowerCase() === 'src') { this.src = ''; this.readyState = 0; } },
      load() {
        const url = this.src;
        if (!url) return;
        this.readyState = 0;
        this.error = null;
        this.paused = true;
        Promise.resolve().then(() => {
          if (this.src !== url) return;
          this.readyState = 4;
          this.duration = DUR[url] || 180;
          this.networkState = 1;
          this.emit('loadedmetadata');
          this.emit('durationchange');
          this.emit('canplay');
        });
      },
      play() {
        this.paused = false;
        this.emit('play');
        return Promise.resolve();
      },
      pause() {
        if (this.paused) return;
        this.paused = true;
        this.emit('pause');
      }
    };
    return el;
  }

  const videoEl = makeEl();
  const audioEl = makeEl();
  const progress = {};
  const appState = { volume: 1, rate: 1, loop: 'all' };

  const A = { id: 'A', albumId: 'alb', title: 'A', rel: 'a.mp3', duration: 200 };
  const B = { id: 'B', albumId: 'alb', title: 'B', rel: 'b.mp3', duration: 180 };
  const C = { id: 'C', albumId: 'alb', title: 'C', rel: 'c.mp3', duration: 240 };
  const X = { id: 'X', albumId: 'alb', title: 'X', rel: 'x.mp3', duration: 100 };
  const tracks = { A, B, C, X };

  let srcHandler = function (rel) { return Promise.resolve({ url: '/src/' + rel, revoke: null }); };
  const srcCalls = [];
  const onlineCalls = [];
  let songUrlHandler = function () { return Promise.resolve({ url: 'http://cdn/x.mp3' }); };

  const FM = {
    util: {
      emitter, clamp: (v, a, b) => Math.min(b, Math.max(a, v)),
      coverColors: () => ['#000', '#111'], initials: s => String(s || '').slice(0, 1)
    },
    db: { state: () => appState, setState(s) { Object.assign(appState, s); }, progress: () => progress, setProgress() {} },
    store: { touch() {}, flush() {} },
    media: {
      unsupported: () => false,
      needsTranscode: () => false,
      ALL: ['mp3']
    },
    lib: {
      rootName: '库', libId: 'lib1',
      track: id => tracks[id] || null,
      album: id => ({ id, title: '专辑', seed: 'x' }),
      albumTracks: () => [A, B, C],
      progressOf: id => progress[id] || null,
      setProgress(id, p, d, done, at) { progress[id] = { p, d, done: !!done, t: Number(at) || Date.now() }; },
      setDuration() {}
    },
    fs: {
      remote: false, server: false,
      canSyncMeta: () => false, pushProgress() {}, pushMeta() {},
      src(rel, opts) {
        srcCalls.push({ rel, opts });
        return Promise.resolve().then(() => srcHandler(rel, opts));
      }
    },
    online: {
      quality: () => 'exhigh',
      songUrl(mid, opts) {
        onlineCalls.push({ mid, opts });
        return Promise.resolve().then(() => songUrlHandler(mid, opts));
      }
    }
  };

  const document = {
    visibilityState: 'visible', hidden: false, handlers: Object.create(null),
    getElementById(id) { if (id === 'media') return videoEl; if (id === 'mediaAudio') return audioEl; return null; },
    addEventListener(n, fn) { (this.handlers[n] = this.handlers[n] || []).push(fn); },
    removeEventListener() {},
    hasFocus: () => true
  };

  /* 跳过 15 秒 once 兜底和 2 秒 armRecover 这类长定时器，避免测试被吊住 */
  let timerId = 1;
  const timers = new Map();
  function fastSetTimeout(fn, ms, ...args) {
    if (Number(ms) >= 1000) return 0;
    const id = timerId++;
    const t = setTimeout(() => { timers.delete(id); fn(...args); }, Number(ms) || 0);
    timers.set(id, t);
    return id;
  }
  function fastClearTimeout(id) { const t = timers.get(id); if (t) { clearTimeout(t); timers.delete(id); } }

  const windowObj = {
    FM, fmNative: null,
    addEventListener() {}, removeEventListener() {}
  };
  const sandbox = {
    FM, document, console, setTimeout: fastSetTimeout, clearTimeout: fastClearTimeout,
    setInterval: () => 0, clearInterval: () => {}, Date, Math, Promise, Map, Set, JSON,
    Number, String, Object, Array, Error, isFinite, parseFloat, parseInt,
    window: windowObj, navigator: {}
  };
  windowObj.window = windowObj;
  sandbox.globalThis = sandbox;
  windowObj.FM = FM;

  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'js/sleeptimer.js'), 'utf8'), sandbox, { filename: 'sleeptimer.js' });
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'js/player.js'), 'utf8'), sandbox, { filename: 'player.js' });

  const events = [];
  ['track', 'queue', 'error', 'loading', 'state'].forEach(function (name) {
    FM.player.on(name, function (a) {
      if (name === 'track') events.push({ name, id: a && a.id });
      else if (name === 'queue') events.push({ name, index: arguments[1] });
      else if (name === 'loading') events.push({ name, on: !!a });
      else if (name === 'error') events.push({ name, code: a && a.code, message: a && a.message });
      else events.push({ name, value: a });
    });
  });

  return {
    FM, P: FM.player, events, progress, appState, audioEl, videoEl,
    srcCalls, onlineCalls,
    setSrcHandler(fn) { srcHandler = fn; },
    setSongUrlHandler(fn) { songUrlHandler = fn; },
    resetEvents() { events.length = 0; },
    tracks: { A, B, C, X }
  };
}

test('切集取源未完成时不改界面/队列、旧曲目继续播；成功后一起切换', async () => {
  const env = makeEnv();
  const { P, tracks } = env;
  P.setQueue([tracks.A, tracks.B, tracks.C], 0, { autoplay: true });
  await tick(40);
  assert.equal(P.current.id, 'A');
  assert.equal(P.index, 0);
  assert.equal(P.loaded, true);
  assert.equal(P.playing, true);

  const d = defer();
  env.setSrcHandler(rel => (rel === 'b.mp3' ? d.promise : Promise.resolve({ url: '/src/' + rel, revoke: null })));
  env.resetEvents();
  P.next();
  await tick(20);
  /* 取源还挂着：界面状态与旧曲目都不能变 */
  assert.equal(P.current.id, 'A', '取源未完成时当前曲目不能变成 B');
  assert.equal(P.index, 0, '取源未完成时队列下标不能前进');
  assert.equal(env.audioEl.src, '/src/a.mp3', '旧源还在播');
  assert.equal(P.playing, true, '旧曲目应继续播放');
  assert.ok(!env.events.some(e => e.name === 'track' && e.id === 'B'), '取源未完成不能发 track(B)');
  assert.ok(!env.events.some(e => e.name === 'queue'), '取源未完成不能发 queue 下标变化');

  d.resolve({ url: '/src/b.mp3', revoke: null });
  await tick(40);
  assert.equal(P.current.id, 'B', '取源成功后切到 B');
  assert.equal(P.index, 1, '下标一起切到 1');
  assert.equal(env.audioEl.src, '/src/b.mp3');
  assert.equal(P.loaded, true);
  assert.equal(P.playing, true);
  const trackEv = env.events.filter(e => e.name === 'track');
  assert.deepEqual(trackEv.map(e => e.id), ['B'], '成功后只发一次 track(B)');
  const queueEv = env.events.filter(e => e.name === 'queue');
  assert.ok(queueEv.length >= 1 && queueEv[queueEv.length - 1].index === 1, 'queue 下标为 1');
});

test('切集取源失败：旧曲目继续播，界面不变，只报错', async () => {
  const env = makeEnv();
  const { P, tracks } = env;
  P.setQueue([tracks.A, tracks.B], 0, { autoplay: true });
  await tick(40);
  env.resetEvents();
  env.setSrcHandler(rel => (rel === 'b.mp3' ? Promise.reject(new Error('network down')) : Promise.resolve({ url: '/src/' + rel, revoke: null })));
  P.next();
  await tick(40);
  assert.equal(P.current.id, 'A', '失败后仍是旧曲目');
  assert.equal(P.index, 0, '失败后下标不动');
  assert.equal(env.audioEl.src, '/src/a.mp3', '旧源没被清掉');
  assert.equal(P.loaded, true, '旧曲目仍是已挂载');
  assert.equal(P.playing, true, '旧曲目继续播放（不因切集失败被停）');
  assert.ok(!env.events.some(e => e.name === 'track'), '失败不能发 track');
  assert.ok(env.events.some(e => e.name === 'error'), '失败要报错');
  const loads = env.events.filter(e => e.name === 'loading');
  assert.equal(loads[loads.length - 1].on, false, 'loading 要收掉');
});

test('取源期间又点了别的歌：先前那次迟到结果作废', async () => {
  const env = makeEnv();
  const { P, tracks } = env;
  P.setQueue([tracks.A, tracks.B], 0, { autoplay: true });
  await tick(40);
  const db = defer();
  const dc = defer();
  env.setSrcHandler(rel => {
    if (rel === 'b.mp3') return db.promise;
    if (rel === 'c.mp3') return dc.promise;
    return Promise.resolve({ url: '/src/' + rel, revoke: null });
  });
  P.next();
  await tick(10);
  P.setQueue([tracks.A, tracks.B, tracks.C], 2, { autoplay: true });
  await tick(10);
  db.resolve({ url: '/src/b.mp3', revoke: null });
  await tick(20);
  assert.equal(P.current.id, 'A', '被取代的 B 迟到返回不能提交');
  assert.equal(env.audioEl.src, '/src/a.mp3', '旧源仍在播');
  dc.resolve({ url: '/src/c.mp3', revoke: null });
  await tick(40);
  assert.equal(P.current.id, 'C', '最新的 C 取源成功后提交');
  assert.equal(P.index, 2);
  assert.equal(env.audioEl.src, '/src/c.mp3');
});

test('setQueue 取源失败时旧队列与旧曲目原样保留', async () => {
  const env = makeEnv();
  const { P, tracks } = env;
  P.setQueue([tracks.A], 0, { autoplay: true });
  await tick(40);
  env.setSrcHandler(rel => (rel === 'x.mp3' ? Promise.reject(new Error('bad source')) : Promise.resolve({ url: '/src/' + rel, revoke: null })));
  P.setQueue([tracks.X], 0, { autoplay: true });
  await tick(40);
  assert.equal(P.current.id, 'A');
  assert.equal(P.queue.length, 1);
  assert.equal(P.queue[0].id, 'A', '失败时旧队列不能被新队列覆盖');
  assert.equal(env.audioEl.src, '/src/a.mp3');
  assert.equal(P.playing, true);
});

test('在线音乐：播当前曲目时预取下一首直链，切下一首不再临时取链', async () => {
  const env = makeEnv();
  const { P, tracks } = env;
  const M1 = { id: 'music:1', music: true, mid: '1', title: '歌1', sub: '歌手', image: '' };
  const M2 = { id: 'music:2', music: true, mid: '2', title: '歌2', sub: '歌手', image: '' };
  env.setSongUrlHandler(mid => Promise.resolve({ url: 'http://cdn/' + mid + '.mp3', br: 320000, level: 'exhigh', trial: mid === '2' }));
  P.setQueue([M1, M2], 0, { autoplay: true });
  await tick(50);
  assert.equal(P.current.id, 'music:1');
  assert.equal(P.playing, true);
  /* 播起来后应已后台预取 M2 的直链 */
  assert.equal(env.onlineCalls.length, 2, '当前曲目取链 1 次 + 预取下一首 1 次');
  assert.equal(env.onlineCalls[1].mid, '2');
  assert.equal(M2.directUrl, 'http://cdn/2.mp3', '下一首直链已预存');
  assert.ok(M2.urlAt > 0, '记录新鲜时间');
  assert.equal(M2._trialPending, true, '试听标记等真正切过去再展示');

  const trialEvents = [];
  P.on('trial', t => trialEvents.push(t.id));
  P.next();
  await tick(50);
  assert.equal(env.onlineCalls.length, 2, '已预取过则切歌不再请求直链');
  assert.equal(P.current.id, 'music:2', '同步切到下一首');
  assert.equal(P.index, 1);
  assert.equal(env.audioEl.src, 'http://cdn/2.mp3');
  assert.deepEqual(trialEvents, ['music:2'], '切过去时才派发 trial');
  assert.equal(M2._trialPending, false);
});

test('下一首播放：插到当前曲目之后，已在队列的跳过，不打断当前播放', async () => {
  const env = makeEnv();
  const { P, tracks } = env;
  P.setQueue([tracks.A, tracks.B], 0, { autoplay: true });
  await tick(40);
  env.resetEvents();
  const added = P.playNext([tracks.B, tracks.X]);
  assert.deepEqual(added.map(t => t.id), ['X'], '已在队列的 B 跳过，只插入 X');
  assert.deepEqual(P.queue.map(t => t.id), ['A', 'X', 'B'], 'X 紧跟在当前曲目 A 之后');
  assert.equal(P.index, 0, '当前下标不变');
  assert.equal(P.current.id, 'A', '当前曲目不变');
  assert.equal(P.playing, true, '当前播放不被打断');
  assert.ok(env.events.some(e => e.name === 'queue'), '队列变化要派发 queue 事件');
  assert.ok(!env.events.some(e => e.name === 'track'), '插入下一首不立即切歌');
  assert.deepEqual(P.playNext([tracks.A, tracks.B, tracks.X]), [], '全部已在队列时返回空');
  assert.deepEqual(P.queue.map(t => t.id), ['A', 'X', 'B'], '重复插入不改变队列');
});

test('下一首播放：队列为空时直接作为新队列从头播放', async () => {
  const env = makeEnv();
  const { P, tracks } = env;
  const added = P.playNext([tracks.B, tracks.C]);
  assert.deepEqual(added.map(t => t.id), ['B', 'C']);
  await tick(40);
  assert.deepEqual(P.queue.map(t => t.id), ['B', 'C']);
  assert.equal(P.current.id, 'B');
  assert.equal(P.index, 0);
  assert.equal(P.playing, true);
});

test('下一首播放：传入列表里的重复 id 与无 id 项被去重 / 丢弃', async () => {
  const env = makeEnv();
  const { P, tracks } = env;
  const noId = { title: '无 id' };
  const added = P.playNext([tracks.B, tracks.B, noId, tracks.C, tracks.C]);
  assert.deepEqual(added.map(t => t.id), ['B', 'C'], '空队列分支也先去重过滤');
  await tick(40);
  assert.deepEqual(P.queue.map(t => t.id), ['B', 'C']);

  P.setQueue([tracks.A, tracks.B], 0, { autoplay: true });
  await tick(40);
  const added2 = P.playNext([tracks.X, tracks.X, noId, tracks.B]);
  assert.deepEqual(added2.map(t => t.id), ['X'], '非空队列：入参重复的 X 只插一次，无 id 丢弃，已在队列的 B 跳过');
  assert.deepEqual(P.queue.map(t => t.id), ['A', 'X', 'B']);
});
