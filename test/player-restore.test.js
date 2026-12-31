/* 上次播放恢复：非资源库频道（在线音乐 / 有声书 / 广播）重开 App 后应接着显示
   上次播放的那一条，而不是当前活动资源库里的旧本地曲目（例如电影库）。
   跑法：node --test test/player-restore.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const tick = (ms = 25) => new Promise(r => setTimeout(r, ms));

function emitter() {
  const m = new Map();
  return {
    on(n, fn) { (m.get(n) || (m.set(n, []), m.get(n))).push(fn); },
    off(n, fn) { const a = m.get(n) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); },
    emit(n, ...a) { (m.get(n) || []).slice().forEach(fn => fn(...a)); }
  };
}

function makeStore(saved) {
  const mem = saved;
  return {
    saved: mem,
    read(k, def) { return k in mem ? mem[k] : def; },
    write(k, v) { mem[k] = v; },
    drop(k) { delete mem[k]; },
    touch() {},
    flush() {}
  };
}

function makeEnv(ctx) {
  const store = ctx.store || makeStore({});
  const onlineCalls = ctx.onlineCalls || [];
  const xmlyCalls = ctx.xmlyCalls || [];
  const radioCalls = ctx.radioCalls || { live: 0, back: 0 };
  ctx.onlineCalls = onlineCalls;
  ctx.xmlyCalls = xmlyCalls;
  ctx.radioCalls = radioCalls;
  const FM = {
    util: {
      emitter, clamp: (v, a, b) => Math.min(b, Math.max(a, v)),
      coverColors: () => ['#000', '#111'], initials: s => String(s || '').slice(0, 1)
    },
    db: { state: () => ctx.state, setState(s) { Object.assign(ctx.state, s); }, progress: () => ({}), setProgress() {} },
    store,
    media: { unsupported: () => false, needsTranscode: () => false, ALL: ['mp3'] },
    lib: {
      rootName: '库', get libId() { return ctx.libId; },
      track: id => ctx.tracks[id] || null,
      album: id => ({ id, title: '专辑', seed: 'x' }),
      albumTracks: () => ctx.libTracks || [],
      progressOf: id => (ctx.progress && ctx.progress[id]) || null,
      setProgress() {},
      setDuration() {}
    },
    fs: {
      remote: false, server: false, canSyncMeta: () => false,
      pushProgress() {}, pushMeta() {},
      src: () => Promise.resolve({ url: '/src/x.mp3', revoke: null })
    },
    online: {
      quality: () => 'exhigh',
      songUrl: (mid) => { onlineCalls.push(mid); return Promise.resolve({ url: 'http://cdn/m-' + mid + '.mp3' }); }
    },
    xmly: {
      quality: () => 'auto',
      songUrl: (tid) => { xmlyCalls.push(tid); return Promise.resolve({ url: 'http://cdn/x-' + tid + '.m4a' }); },
      progressOf: () => null, saveProgress() {}, historySync() {}
    },
    ytradio: {
      refreshLive(track) { radioCalls.live++; track.urls = ['http://fresh-live']; return Promise.resolve(track.urls); },
      refreshBack(track) { radioCalls.back++; track.urls = ['http://fresh-back']; track.directUrl = 'http://fresh-back'; return Promise.resolve(track.urls); }
    }
  };
  function makeEl() {
    const listeners = Object.create(null);
    const el = {
      src: '', currentTime: 0, duration: NaN, paused: true, readyState: 0, networkState: 0,
      playbackRate: 1, volume: 1, muted: false, videoWidth: 0, videoHeight: 0, error: null, crossOrigin: null, dataset: {},
      _emit(n, ev) { (listeners[n] || []).slice().forEach(fn => fn(ev || { type: n })); },
      addEventListener(n, fn) { (listeners[n] = listeners[n] || []).push(fn); },
      removeEventListener(n, fn) { listeners[n] = (listeners[n] || []).filter(f => f !== fn); },
      removeAttribute() { this.src = ''; },
      load() {
        const url = this.src;
        if (!url) return;
        Promise.resolve().then(() => {
          if (this.src !== url) return;
          this.readyState = 4;
          this.duration = 200;
          this._emit('loadedmetadata');
          this._emit('canplay');
        });
      },
      play() { this.paused = false; this._emit('play'); return Promise.resolve(); },
      pause() { if (this.paused) return; this.paused = true; this._emit('pause'); }
    };
    return el;
  }
  const videoEl = makeEl();
  const audioEl = makeEl();
  const document = {
    visibilityState: 'visible', hidden: false,
    getElementById: (id) => (id === 'mediaAudio' ? audioEl : videoEl),
    addEventListener() {}, removeEventListener() {}, hasFocus: () => true
  };
  const windowObj = { FM, fmNative: null, addEventListener() {}, removeEventListener() {} };
  const sandbox = {
    FM, document, console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, Date, Math, Promise, Map, Set, JSON,
    Number, String, Object, Array, Error, isFinite, parseFloat, parseInt, window: windowObj, navigator: {}
  };
  windowObj.window = windowObj;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'js/sleeptimer.js'), 'utf8'), sandbox, { filename: 'sleeptimer.js' });
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'js/player.js'), 'utf8'), sandbox, { filename: 'player.js' });
  return FM.player;
}
function mkEnv(ctx, store) {
  return makeEnv(Object.assign({}, ctx, { store: store || ctx.store }));
}

function baseCtx() {
  const local = { id: 'movie1', albumId: 'albM', title: '电影A', rel: 'm.mp4', kind: 'video' };
  return {
    state: { lastTracks: { libMovie: 'movie1' }, lastTrackId: 'movie1' },
    libId: 'libMovie', tracks: { movie1: local }, libTracks: [local], progress: {},
    onlineCalls: [], xmlyCalls: [], radioCalls: { live: 0, back: 0 }
  };
}

test('播过在线音乐后重开：底栏恢复在线音乐，直链不入库、点播放重新取链', async function () {
  const ctx = baseCtx();
  const store = makeStore({});
  const P = mkEnv(ctx, store);
  const song = {
    id: 'music:netease:123', mid: '123', kind: 'audio', music: true, title: '歌A', sub: '歌手', duration: 200,
    directUrl: 'http://cdn/old.mp3?key=expiring', urls: ['http://cdn/old.mp3?key=expiring'], urlAt: Date.now()
  };
  P.setQueue([song], 0, { autoplay: true });
  await tick();
  assert.equal(P.current.id, 'music:netease:123');
  const snap = store.saved['player.lastOther'];
  assert.ok(snap, '非库曲目要落一份上次播放快照');
  assert.equal(snap.track.directUrl, '', '签名直链不应长期留在本机快照里');
  assert.deepEqual(snap.track.urls, []);
  assert.equal(snap.track.mid, '123', '保留取链需要的元数据');

  /* 重开 App：新播放器实例 + 同一份本地存储，活动库仍是电影库 */
  const P2 = mkEnv(ctx, store);
  const calls2 = ctx.onlineCalls;
  assert.equal(P2.restoreLast(true), true);
  assert.equal(P2.current.id, 'music:netease:123');
  assert.equal(P2.current.title, '歌A');
  assert.equal(P2.loaded, false, '恢复不自动挂媒体');
  assert.equal(calls2.length, 0, '恢复本身不取链');

  P2.play();
  await tick();
  assert.deepEqual(calls2, ['123'], '点播放时按 mid 重新取链');
  assert.equal(P2.loaded, true);
});

test('在线音乐重开恢复完整播放队列与当前位置，上一首下一首仍可用', async function () {
  const ctx = baseCtx();
  const store = makeStore({});
  const P = mkEnv(ctx, store);
  const songs = ['a', 'b', 'c'].map(function (mid) {
    return { id: 'music:netease:' + mid, mid: mid, kind: 'audio', music: true, title: '歌' + mid, duration: 180 };
  });
  P.setQueue(songs, 1, { autoplay: true });
  await tick();
  const snap = store.saved['player.lastOther'];
  assert.equal(snap.queue.list.length, 3);
  assert.equal(snap.queue.index, 1);

  const P2 = mkEnv(ctx, store);
  assert.equal(P2.restoreLast(true), true);
  assert.equal(P2.current.id, 'music:netease:b');
  assert.deepEqual(P2.queue.map(function (x) { return x.id; }), ['music:netease:a', 'music:netease:b', 'music:netease:c']);
  assert.equal(P2.index, 1);
  P2.next();
  await tick();
  assert.equal(P2.current.id, 'music:netease:c');
  assert.equal(P2.index, 2);
});

test('混合了本地曲目的队列不整体持久化，恢复时至少保留当前非库曲目', async function () {
  const ctx = baseCtx();
  const store = makeStore({});
  const P = mkEnv(ctx, store);
  const song = { id: 'music:netease:123', mid: '123', kind: 'audio', music: true, title: '歌A' };
  const local = ctx.libTracks[0];
  P.setQueue([song, local], 0, { autoplay: true });
  await tick();
  assert.equal(P.current.id, 'music:netease:123');
  const snap = store.saved['player.lastOther'];
  assert.equal(snap.queue, null, '混合了本地曲目的队列不整份落盘');
  const P2 = mkEnv(ctx, store);
  assert.equal(P2.restoreLast(true), true);
  assert.equal(P2.current.id, 'music:netease:123');
  assert.equal(P2.queue.length, 1);
});

test('广播 / 喜马拉雅 / 云听同样能恢复；切换资源库时仍按目标库恢复本地记录', async function () {
  const cases = [
    { id: 'radio:r1', kind: 'audio', radio: true, live: true, title: '台A', station: { id: 'r1', source: 'yt' }, urls: ['http://u'] },
    { id: 'xmly:9', trackId: '9', kind: 'audio', xmly: true, title: '书A' },
    { id: 'yting:8', trackId: '8', kind: 'audio', yting: true, title: '云听A' }
  ];
  for (const t of cases) {
    const ctx = baseCtx();
    const store = makeStore({});
    const P = mkEnv(ctx, store);
    P.setQueue([t], 0, { autoplay: true });
    await tick();
    const saved0 = JSON.parse(JSON.stringify(store.saved));
    const P2 = mkEnv(ctx, store);
    assert.equal(P2.restoreLast(false), true, '切库路径不抢全局快照');
    assert.equal(P2.current.id, 'movie1', '切库时按目标库恢复本地记录');
    const P3 = mkEnv(ctx, makeStore(saved0));
    assert.equal(P3.restoreLast(true), true);
    assert.equal(P3.current.id, t.id);
    /* 切库 / 本地队列先恢复后，全局恢复仍能换回真正的非库上次播放 */
    assert.equal(P2.restoreLast(true), true);
    assert.equal(P2.current.id, t.id);
  }
});

test('恢复的广播直播：点播放前先刷新直播线路', async function () {
  const ctx = baseCtx();
  const store = makeStore({});
  const P = mkEnv(ctx, store);
  const live = { id: 'radio:r1', kind: 'audio', radio: true, live: true, title: '台A', station: { id: 'r1', source: 'yt' }, urls: ['http://old-live'] };
  P.setQueue([live], 0, { autoplay: true });
  await tick();
  const P2 = mkEnv(ctx, store);
  const rc = ctx.radioCalls;
  assert.equal(P2.restoreLast(true), true);
  assert.equal(P2.current.__radioRefresh, true);
  P2.play();
  await tick();
  assert.equal(rc.live, 1, '起播前刷新直播线路');
  assert.deepEqual(P2.current.urls, ['http://fresh-live']);
  assert.equal(P2.loaded, true);
});

test('恢复的广播回听：快照保留旧地址兜底，点播放前按节目单刷新回听地址', async function () {
  const ctx = baseCtx();
  const store = makeStore({});
  const P = mkEnv(ctx, store);
  const start = Date.now() - 3600000;
  const back = {
    id: 'radio:r1:p1', kind: 'audio', radio: true, live: false, title: '回听A', station: { id: 'r1', source: 'yt' },
    prog: { id: 'p1', name: '回听A', start: start, end: start + 1800000 },
    directUrl: 'http://old-back', urls: ['http://old-back']
  };
  P.setQueue([back], 0, { autoplay: true });
  await tick();
  const snap = store.saved['player.lastOther'];
  assert.deepEqual(snap.track.urls, ['http://old-back'], '广播保留旧地址作为刷新失败兜底');
  const P2 = mkEnv(ctx, store);
  const rc = ctx.radioCalls;
  assert.equal(P2.restoreLast(true), true);
  assert.equal(P2.current.__radioRefresh, true);
  P2.play();
  await tick();
  assert.equal(rc.back, 1, '起播前刷新回听地址');
  assert.deepEqual(P2.current.urls, ['http://fresh-back']);
  assert.equal(P2.current.directUrl, 'http://fresh-back');
  assert.equal(P2.loaded, true);
});

test('播回本地库曲目后清掉非库快照，重开按库内上次收听恢复', async function () {
  const ctx = baseCtx();
  const store = makeStore({});
  const P = mkEnv(ctx, store);
  P.setQueue([{ id: 'music:netease:123', mid: '123', music: true, title: '歌A' }], 0, { autoplay: true });
  await tick();
  P.setQueue(ctx.libTracks, 0, { autoplay: true });
  await tick();
  assert.equal(store.saved['player.lastOther'], undefined);
  const P2 = mkEnv(ctx, store);
  assert.equal(P2.restoreLast(true), true);
  assert.equal(P2.current.id, 'movie1');
});

test('停播（切库 / 清空队列）清掉全局快照，不再把旧频道带回来', async function () {
  const ctx = baseCtx();
  const store = makeStore({});
  const P = mkEnv(ctx, store);
  P.setQueue([{ id: 'music:netease:123', mid: '123', music: true, title: '歌A' }], 0, { autoplay: true });
  await tick();
  P.stop();
  assert.equal(store.saved['player.lastOther'], undefined);
});
