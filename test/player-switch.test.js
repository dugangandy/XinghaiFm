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
        if (this.__failUrls && this.__failUrls[url]) {
          this.readyState = 0;
          this.error = { code: 2 };
          Promise.resolve().then(() => { if (this.src === url) this.emit('error', { type: 'error' }); });
          return;
        }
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
  const xmlyCalls = [];
  let xmlyUrlHandler = function (tid) {
    return Promise.resolve({ url: 'https://cdn.xmcdn.com/' + tid + '.m4a', quality: 'm4a_64' });
  };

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
    },
    xmly: {
      quality: () => 'auto',
      songUrl(tid, opts) {
        xmlyCalls.push({ tid, opts });
        return Promise.resolve().then(() => xmlyUrlHandler(tid, opts));
      },
      progressOf() { return null; },
      saveProgress() {},
      historySync() { return Promise.resolve({ ok: true }); }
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
    srcCalls, onlineCalls, xmlyCalls,
    setSrcHandler(fn) { srcHandler = fn; },
    setSongUrlHandler(fn) { songUrlHandler = fn; },
    setXmlyUrlHandler(fn) { xmlyUrlHandler = fn; },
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

test('心动会话：队列尾部预取下一批并续播，普通队列结尾行为不变', async () => {
  const env = makeEnv();
  const { P, tracks } = env;
  const mk = (n) => ({ id: 'music:h' + n, music: true, mid: 'h' + n, title: '心动' + n, sub: '歌手', image: '' });
  const H1 = mk(1), H2 = mk(2), H3 = mk(3), H4 = mk(4), H5 = mk(5);
  env.setSongUrlHandler(mid => Promise.resolve({ url: 'http://cdn/' + mid + '.mp3', br: 320000, level: 'exhigh' }));

  /* 普通队列：没挂 tail，不预取、结尾仍按 list-loop 回绕 */
  P.setQueue([tracks.A, tracks.B, tracks.C], 0, { autoplay: true });
  await tick(40);
  assert.equal(P.heartSession, false);
  P.next();
  await tick(40);
  P.next();
  await tick(40);
  assert.equal(P.current.id, 'C');
  P.next();
  await tick(40);
  assert.equal(P.current.id, 'A', '普通队列结尾仍按 list-loop 回绕到开头');

  let tailCalls = 0;
  const d = defer();
  P.setQueue([H1, H2, H3], 0, {
    autoplay: true,
    tail: function () { tailCalls++; return d.promise; }
  });
  await tick(50);
  assert.equal(P.current.id, 'music:h1');
  assert.equal(P.heartSession, true);
  assert.equal(tailCalls, 1, '队列只剩最后 3 首时预取下一批');

  P.next();
  await tick(50);
  P.next();
  await tick(50);
  assert.equal(P.current.id, 'music:h3');
  assert.equal(P.index, 2);
  assert.equal(tailCalls, 1, '批次还没回来时后续预取复用同一个请求');
  P.next();                       /* 末尾手动下一首：等下一批，不回绕到开头 */
  await tick(20);
  assert.equal(P.current.id, 'music:h3', '下一批未到时不回绕');
  d.resolve([H4, H5]);
  await tick(60);
  assert.equal(P.current.id, 'music:h4');
  assert.equal(P.index, 3);
  assert.deepEqual(P.queue.map(t => t.id), ['music:h1', 'music:h2', 'music:h3', 'music:h4', 'music:h5']);

  /* 换成普通队列：心动会话立即摘掉 */
  P.setQueue([tracks.A], 0, { autoplay: true });
  await tick(40);
  assert.equal(P.heartSession, false);
});

test('心动会话：续播取批失败只通知一次，手动下一首可重试', async () => {
  const env = makeEnv();
  const { P } = env;
  const mk = (n) => ({ id: 'music:f' + n, music: true, mid: 'f' + n, title: '心动' + n, sub: '歌手', image: '' });
  const H1 = mk(1), H2 = mk(2), H3 = mk(3), H4 = mk(4), H5 = mk(5), H6 = mk(6), H7 = mk(7);
  env.setSongUrlHandler(mid => Promise.resolve({ url: 'http://cdn/' + mid + '.mp3', br: 320000, level: 'exhigh' }));
  const errors = [];
  let ends = 0;
  P.on('tailerror', e => errors.push(e));
  P.on('end', () => { ends++; });
  let calls = 0, ok = false;
  P.setQueue([H1, H2, H3], 0, {
    autoplay: true,
    tail: function () {
      calls++;
      return ok ? Promise.resolve([H4, H5, H6, H7]) : Promise.reject(new Error('心动模式暂时没有更多歌曲，请稍后再试'));
    }
  });
  await tick(60);
  assert.equal(calls, 1, '尾部只剩 3 首时触发预取');
  assert.equal(errors.length, 1, '预取失败通知一次');

  P.next();
  await tick(50);
  P.next();
  await tick(50);
  assert.equal(P.current.id, 'music:f3');
  assert.equal(calls, 1, '失败后的冷却期内自动预取不重复请求');
  P.next();                       /* 末尾手动下一首：立刻重试一次，仍失败则不再重复通知、停在末尾 */
  await tick(60);
  assert.equal(calls, 2);
  assert.equal(errors.length, 1, '同一轮失败只通知一次，不刷屏');
  assert.equal(ends, 1, '取批失败后派发 end 停止');
  assert.equal(P.current.id, 'music:f3');

  ok = true;                      /* 用户再点下一首：成功续上下一批 */
  P.next();
  await tick(60);
  assert.equal(calls, 3, '新批还剩 3 首以上时不立刻再取');
  assert.equal(P.current.id, 'music:f4');
  assert.equal(P.index, 3);
  assert.deepEqual(P.queue.map(t => t.id), ['music:f1', 'music:f2', 'music:f3', 'music:f4', 'music:f5', 'music:f6', 'music:f7']);
});

test('心动会话：setQueue 取源失败不把新 tail 挂到旧队列上', async () => {
  const env = makeEnv();
  const { P, tracks } = env;
  const mk = (n) => ({ id: 'music:g' + n, music: true, mid: 'g' + n, title: '心动' + n, sub: '歌手', image: '' });
  const G1 = mk(1), G2 = mk(2);
  env.setSongUrlHandler(mid => Promise.resolve({ url: 'http://cdn/' + mid + '.mp3', br: 320000, level: 'exhigh' }));
  P.setQueue([tracks.A, tracks.B], 0, { autoplay: true });
  await tick(40);
  assert.equal(P.current.id, 'A');
  assert.equal(P.heartSession, false);

  /* 心动整批起播时取直链失败：旧本地队列原样保留，也不该被挂上心动续播钩子 */
  let tailCalls = 0;
  env.setSongUrlHandler(mid => Promise.reject(new Error('url fail')));
  P.setQueue([G1, G2], 0, { autoplay: true, tail: function () { tailCalls++; return Promise.resolve([]); } });
  await tick(50);
  assert.equal(P.current.id, 'A', '取源失败旧曲目不变');
  assert.equal(P.index, 0, '取源失败旧下标不变');
  assert.deepEqual(P.queue.map(t => t.id), ['A', 'B'], '取源失败旧队列不变');
  assert.equal(P.heartSession, false, '新心动钩子不能提前挂到旧队列上');

  /* 旧队列播到末尾仍按普通队列回绕，不会去取心动下一批 */
  P.next();
  await tick(40);
  assert.equal(P.current.id, 'B');
  P.next();
  await tick(40);
  assert.equal(P.current.id, 'A', '旧队列结尾照常回绕');
  assert.equal(tailCalls, 0, '旧队列不能触发心动取批');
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

test('有声书：按需取签名直链播放，并预取下一章', async () => {
  const env = makeEnv();
  const { P } = env;
  const X1 = { id: 'xmly:1001', trackId: '1001', kind: 'audio', xmly: true, title: '第一章', duration: 120 };
  const X2 = { id: 'xmly:1002', trackId: '1002', kind: 'audio', xmly: true, title: '第二章', duration: 130 };
  P.setQueue([X1, X2], 0, { autoplay: true });
  await tick(60);
  assert.equal(P.current.id, 'xmly:1001');
  assert.equal(env.audioEl.src, 'https://cdn.xmcdn.com/1001.m4a');
  assert.equal(P.playing, true);
  assert.equal(X1.directUrl, 'https://cdn.xmcdn.com/1001.m4a', '直链缓存在曲目上');
  assert.equal(X1.quality, 'm4a_64');
  assert.ok(env.xmlyCalls.some(c => c.tid === '1001'));
  assert.ok(env.xmlyCalls.some(c => c.tid === '1002'), '起播后应预取下一章直链');
  assert.equal(X2.directUrl, 'https://cdn.xmcdn.com/1002.m4a');
  const before = env.xmlyCalls.filter(c => c.tid === '1002').length;
  P.next();
  await tick(40);
  assert.equal(P.current.id, 'xmly:1002');
  assert.equal(env.audioEl.src, 'https://cdn.xmcdn.com/1002.m4a');
  assert.equal(env.xmlyCalls.filter(c => c.tid === '1002').length, before, '已预取的下一章不再重复取链');
});

test('有声书取链失败：旧曲目保持，报 xmly 错误并收 loading', async () => {
  const env = makeEnv();
  const { P, tracks } = env;
  P.setQueue([tracks.A], 0, { autoplay: true });
  await tick(40);
  const X1 = { id: 'xmly:1001', trackId: '1001', kind: 'audio', xmly: true, title: '第一章', duration: 120 };
  env.setXmlyUrlHandler(() => Promise.reject(new Error('该声音暂无可用音频')));
  env.resetEvents();
  P.setQueue([tracks.A, X1], 1, { autoplay: true });
  await tick(40);
  assert.equal(P.current.id, 'A', '取链失败仍是旧曲目');
  assert.equal(env.audioEl.src, '/src/a.mp3', '旧源没被清掉');
  assert.equal(P.playing, true, '旧曲目继续播放');
  assert.ok(!env.events.some(e => e.name === 'track' && e.id === 'xmly:1001'));
  const errEv = env.events.find(e => e.name === 'error');
  assert.ok(errEv, '要报错');
  assert.equal(errEv.code, 'xmly');
  assert.equal(errEv.message, '该声音暂无可用音频');
  const loads = env.events.filter(e => e.name === 'loading');
  assert.equal(loads[loads.length - 1].on, false, 'loading 要收掉');
});

test('有声书直链加载失败（403/过期）：丢弃直链重取一次后恢复', async () => {
  const env = makeEnv();
  const { P } = env;
  const X1 = { id: 'xmly:1001', trackId: '1001', kind: 'audio', xmly: true, title: '第一章', duration: 120 };
  let n = 0;
  env.setXmlyUrlHandler(() => {
    n++;
    return Promise.resolve({ url: n === 1 ? 'https://cdn/bad.m4a' : 'https://cdn/good.m4a', quality: 'm4a_64' });
  });
  env.audioEl.__failUrls = { 'https://cdn/bad.m4a': true };
  P.setQueue([X1], 0, { autoplay: true });
  await tick(80);
  assert.equal(n, 2, '媒体错误后应重取一次直链');
  assert.equal(env.audioEl.src, 'https://cdn/good.m4a');
  assert.equal(P.playing, true);
  assert.equal(X1.directUrl, 'https://cdn/good.m4a');
  assert.ok(!env.events.some(e => e.name === 'error' && e.code === 'xmly'));
});

test('有声书直链重取后仍失败：给出中文提示并停播', async () => {
  const env = makeEnv();
  const { P } = env;
  const X1 = { id: 'xmly:1001', trackId: '1001', kind: 'audio', xmly: true, title: '第一章', duration: 120 };
  let n = 0;
  env.setXmlyUrlHandler(() => { n++; return Promise.resolve({ url: 'https://cdn/bad.m4a', quality: 'm4a_64' }); });
  env.audioEl.__failUrls = { 'https://cdn/bad.m4a': true };
  P.setQueue([X1], 0, { autoplay: true });
  await tick(100);
  assert.equal(n, 2, '只重取一次，不无限重试');
  const errEv = env.events.find(e => e.name === 'error' && e.code === 'xmly');
  assert.ok(errEv, '应报 xmly 错误');
  assert.equal(errEv.message, '有声书加载失败，可能直链已过期，请稍后重试');
  assert.equal(P.playing, false);
});

test('prevTrack：播放超过 5 秒仍直接切上一首，不回本条开头', async () => {
  const env = makeEnv();
  const { P, tracks } = env;
  P.setQueue([tracks.A, tracks.B, tracks.C], 1, { autoplay: true });
  await tick(40);
  env.audioEl.currentTime = 30;
  const ok = P.prevTrack();
  assert.equal(ok, true);
  await tick(40);
  assert.equal(P.current.id, 'A', '直接切到上一首');
  assert.equal(P.index, 0);
  assert.equal(env.audioEl.src, '/src/a.mp3');
});

test('prevTrack：第一条且非列表循环 / 单曲队列返回 false，不重载', async () => {
  const env = makeEnv();
  const { P, tracks } = env;
  P.applyPrefs({ loop: 'one' });
  P.setQueue([tracks.A, tracks.B], 0, { autoplay: true });
  await tick(40);
  env.resetEvents();
  assert.equal(P.prevTrack(), false);
  await tick(20);
  assert.equal(P.current.id, 'A');
  assert.ok(!env.events.some(e => e.name === 'queue'), '不能偷偷重载当前曲');

  P.applyPrefs({ loop: 'all' });
  P.setQueue([tracks.A], 0, { autoplay: true });
  await tick(40);
  assert.equal(P.prevTrack(), false, '单曲队列不重载');
});

test('prevTrack：列表循环第一条绕到末项', async () => {
  const env = makeEnv();
  const { P, tracks } = env;
  P.setQueue([tracks.A, tracks.B, tracks.C], 0, { autoplay: true });
  await tick(40);
  env.audioEl.currentTime = 30;
  assert.equal(P.prevTrack(), true);
  await tick(40);
  assert.equal(P.current.id, 'C');
  assert.equal(P.index, 2);
});

test('prev() 原语义不变：播放超过 5 秒先回到本条开头', async () => {
  const env = makeEnv();
  const { P, tracks } = env;
  P.setQueue([tracks.A, tracks.B], 1, { autoplay: true });
  await tick(40);
  env.audioEl.currentTime = 30;
  env.resetEvents();
  P.prev();
  await tick(20);
  assert.equal(P.current.id, 'B', '仍停在当前曲');
  assert.equal(P.index, 1);
  assert.ok(!env.events.some(e => e.name === 'track'));
  assert.ok(env.audioEl.currentTime < 5, '回到开头');
});
