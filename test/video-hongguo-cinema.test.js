/* 红果「点卡片直达全屏播放器」前端口径（js/video-ui.js + js/video.js）：
   - 各类红果卡片的 data-vd-card 口径（可播 → play；待上线 / 非红果 → detail）
   - 点 play 卡直达 /p/<id>/0，返回回到来源标签页；点 detail 仍进详情
   - 继续观看 data-vd-go 记录来源，返回回到推荐页
   - 详情页返回回到进入详情前的频道页；播放器 / 详情无来源（深链 / 刷新）时回最近浏览频道
   - 影院播放器控制层渲染、菜单/抽屉/锁屏优先被 closeTopLayer 消费
   - FM.video.interact 客户端入参透传
   跑法：node --test test/video-hongguo-cinema.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const UI_SRC = fs.readFileSync(path.join(ROOT, 'js/video-ui.js'), 'utf8');
const CLIENT_SRC = fs.readFileSync(path.join(ROOT, 'js/video.js'), 'utf8');

function makeEl(tag, registry) {
  const cls = new Set();
  const ls = Object.create(null);
  const methods = {
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); },
    removeAttribute(k) { if (k === 'src') this.src = ''; delete this.attrs[k]; },
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
    removeChild(c) {
      const i = this.children.indexOf(c);
      if (i >= 0) this.children.splice(i, 1);
      c.parentNode = null;
      return c;
    },
    insertAdjacentHTML() {},
    addEventListener(n, fn) { (ls[n] = ls[n] || []).push(fn); },
    removeEventListener(n, fn) { ls[n] = (ls[n] || []).filter(function (f) { return f !== fn; }); },
    dispatch(n, ev) { (ls[n] || []).slice().forEach(function (fn) { fn(ev || { type: n }); }); },
    querySelector(sel) {
      /* 同一父元素同一选择器返回同一节点（贴近真实 DOM：预拉/激活拿到的是同一个 video） */
      if (!this._qs) this._qs = Object.create(null);
      if (this._qs[sel]) return this._qs[sel];
      const c = makeEl('div', registry);
      c._sel = sel;
      this._qs[sel] = c;
      if (registry) registry.push(c);
      return c;
    },
    querySelectorAll() { return []; },
    closest() { return null; },
    contains() { return false; },
    scrollBy() {}, scrollTo() {}, focus() {}, blur() {}, click() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: 390, height: 844 }; },
    canPlayType() { return ''; },
    load() {},
    pause() { if (!this.paused) { this.paused = true; this.dispatch('pause'); } },
    play() { this.paused = false; this.dispatch('play'); return Promise.resolve(); },
    requestFullscreen() { this._fsCalled = true; return Promise.resolve(); }
  };
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    innerHTML: '', textContent: '', hidden: false, src: '',
    currentTime: 0, duration: 6, paused: true, ended: false, readyState: 4,
    playbackRate: 1, style: { setProperty() {} }, attrs: Object.create(null),
    children: [], parentNode: null, _sel: '',
    get className() { return Array.from(cls).join(' '); },
    set className(v) {
      cls.clear();
      String(v || '').split(/\s+/).filter(Boolean).forEach(function (x) { cls.add(x); });
    },
    classList: {
      add() { for (let i = 0; i < arguments.length; i++) cls.add(arguments[i]); },
      remove() { for (let i = 0; i < arguments.length; i++) cls.delete(arguments[i]); },
      toggle(n, force) {
        const on = force === undefined ? !cls.has(n) : !!force;
        if (on) cls.add(n); else cls.delete(n);
        return on;
      },
      contains(n) { return cls.has(n); }
    }
  };
  Object.keys(methods).forEach(function (k) { el[k] = methods[k]; });
  return el;
}

function makeEnv(opts) {
  const o = opts || {};
  const docHandlers = Object.create(null);
  const winHandlers = Object.create(null);
  const created = [];
  const body = makeEl('body', created);
  const document = {
    body: body, hidden: false, fullscreenElement: null,
    addEventListener(n, fn) { (docHandlers[n] = docHandlers[n] || []).push(fn); },
    removeEventListener(n, fn) { docHandlers[n] = (docHandlers[n] || []).filter(function (f) { return f !== fn; }); },
    createElement(tag) { const el = makeEl(tag, created); created.push(el); return el; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    exitFullscreen() { return Promise.resolve(); }
  };
  const location = { hash: o.hash || '#/video/online/m/hongguo/c/rank', origin: 'http://127.0.0.1:8889', pathname: '/' };
  const history = {
    state: null,
    replaceState(s, t, h) { location.hash = String(h); }
  };
  const FM = {
    util: { escape: function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); } },
    store: {
      _d: Object.assign({ 'vd.lastPlatform': 'hongguo' }, o.store || {}),
      get(k, def) { return this._d[k] === undefined ? def : this._d[k]; },
      set(k, v) { this._d[k] = v; },
      read(k, def) { return this.get(k, def); },
      write(k, v) { this.set(k, v); },
      touch() {}, flush() {}
    },
    ui: { toast() {} },
    video: {
      channels: async function (mode) {
        return { channels: [
          { id: 'recommend', title: '刷剧', kind: 'short_feed' },
          { id: 'discover', title: '推荐', kind: 'grid' },
          { id: 'live_action', title: '真人剧', kind: 'grid' },
          { id: 'comic', title: '漫剧', kind: 'grid' },
          { id: 'category', title: '分类', kind: 'grid' },
          { id: 'rank', title: '榜单', kind: 'grid' },
          { id: 'new_releases', title: '上新', kind: 'grid' }
        ] };
      },
      feed: async function (mode, channel) {
        if (o.feedItems) return { items: o.feedItems.slice(), filters: [], nextCursor: '', hasMore: false };
        const normal = { id: 'd1', title: '可播短剧', cover: '/c1.jpg', score: '100万热度', subtitle: '第1集', isVertical: true };
        const soon = { id: 'd2', title: '待上线短剧', cover: '/c2.jpg', extra: { upcoming: true } };
        const items = channel === 'new_releases' ? [normal, soon] : [normal];
        return { items: items, filters: [], nextCursor: '', hasMore: false };
      },
      history: async function () { return { items: [] }; },
      play: async function (req) {
        o.playCalls.push(req);
        if (o.playImpl) return o.playImpl(req, o.playCalls.length);
        return Object.assign({
          sessionId: 'sess-1', source: req.mode, id: req.id, title: '可播短剧',
          subtitle: '第1集', author: '作者A', cover: '/c1.jpg', isVertical: true,
          durationSec: 6, streamUrl: '/media/s/1/stream.mp4', streamType: 'progressive',
          videoCodec: 'h264', currentEpisodeIndex: req.episodeIndex || 0,
          qualities: (o.qualities || [{ id: '智能', label: '智能 · 1080P', active: true }]).map(function (q) {
            return Object.assign({}, q, { active: q.id === (req.quality || '智能') });
          }),
          episodes: [{ index: 0, id: 'ep0', title: '第1集' }, { index: 1, id: 'ep1', title: '第2集' }],
          actions: { canCollect: true, collected: false, favoriteCount: 12, commentCount: 3 },
          danmaku: { supported: true }
        }, o.session || {});
      },
      transcode: async function () { return { streamUrl: '/transcode?src=x' }; },
      release: async function () { return { ok: true }; },
      progress: async function () { return { ok: true }; },
      interact: async function (req) {
        o.interactCalls.push(req);
        return { collected: !!req.on, favoriteCount: req.on ? 13 : 12 };
      },
      danmaku: async function () { return { items: [] }; },
      call: async function () { return {}; },
      imageUrl: function (p) { return p || ''; },
      streamUrl: function (p) { return p || ''; },
      isDesktopLocal: function () { return false; },
      isRemoteDesktop: function () { return false; }
    }
  };
  o.playCalls = o.playCalls || [];
  o.interactCalls = o.interactCalls || [];
  if (o.android) FM.android = o.android;
  const timeouts = [];
  const win = { FM: FM, innerWidth: 390, innerHeight: 844, addEventListener(n, fn) { (winHandlers[n] = winHandlers[n] || []).push(fn); }, removeEventListener() {} };
  const sandbox = {
    FM: FM, document: document, location: location, history: history,
    window: win,
    screen: { orientation: { lock() { return Promise.resolve(); }, unlock() {} } },
    navigator: { clipboard: { writeText() { return Promise.resolve(); } } },
    console: console, Date: Date, Math: Math, JSON: JSON,
    setTimeout: function (fn, ms) { timeouts.push({ fn: fn, ms: ms }); return timeouts.length; },
    clearTimeout: function () {},
    setInterval: function () { return 0; }, clearInterval: function () {},
    Promise: Promise, Map: Map, Set: Set, Number: Number, String: String,
    Object: Object, Array: Array, Error: Error, isFinite: isFinite, RegExp: RegExp,
    decodeURIComponent: decodeURIComponent, encodeURIComponent: encodeURIComponent,
    requestAnimationFrame: function (fn) { fn(); return 1; }
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(UI_SRC, sandbox, { filename: 'video-ui.js' });
  function click(a, b) {
    /* 兼容 env.click(attrs) 与旧写法 env.click(null, attrs) */
    const attrs = b || a || {};
    const el = makeEl('button');
    Object.keys(attrs).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    el.closest = function () { return makeEl('div'); };
    const ev = { target: { closest: function () { return el; } }, preventDefault() {} };
    (docHandlers.click || []).forEach(function (fn) { fn(ev); });
    return el;
  }
  function fireHash() {
    (winHandlers.hashchange || []).forEach(function (fn) { fn(); });
  }
  function fireWin(n, ev) {
    (winHandlers[n] || []).slice().forEach(function (fn) { fn(ev || { type: n }); });
  }
  function find(sel) {
    for (let i = 0; i < created.length; i++) {
      if (created[i]._sel === sel) return created[i];
    }
    return null;
  }
  return { FM: FM, location: location, created: created, body: body, click: click, fireHash: fireHash,
    fireWin: fireWin, win: win, playCalls: o.playCalls, interactCalls: o.interactCalls, timeouts: timeouts, find: find };
}

const settle = function () { return new Promise(function (r) { setTimeout(r, 15); }); };

function loadedHtml(env, needle) {
  const hit = env.created.find(function (e) { return typeof e.innerHTML === 'string' && e.innerHTML.indexOf(needle) >= 0; });
  return hit ? hit.innerHTML : '';
}

test('红果卡片口径：可播卡片直达 play，待上线与非红果走 detail', async function () {
  const env = makeEnv({ hash: '#/video/online/m/hongguo/c/category' });
  env.FM.videoUI.view(['m', 'hongguo', 'c', 'category']);
  await settle();
  const html = loadedHtml(env, 'vd-rec-pcard');
  assert.match(html, /data-vd-card="hongguo\|play\|d1"/, '分类页可播卡片应直达播放器');
  const env2 = makeEnv({ hash: '#/video/online/m/hongguo/c/new_releases' });
  env2.FM.videoUI.view(['m', 'hongguo', 'c', 'new_releases']);
  await settle();
  const nrHtml = env2.created.map(function (e) { return e.innerHTML || ''; }).join('');
  assert.match(nrHtml, /data-vd-card="hongguo\|play\|d1"/, '上新可播卡片直达播放器');
  assert.match(nrHtml, /data-vd-card="hongguo\|detail\|d2"/, '待上线卡片仍进详情');
  const env3 = makeEnv({ hash: '#/video/online/m/bili/c/hot' });
  env3.FM.videoUI.view(['m', 'bili', 'c', 'hot']);
  await settle();
  assert.match(loadedHtml(env3, 'vd-card'), /data-vd-card="bili\|detail\|d1"/, '非红果仍走详情');
});

test('点红果 play 卡直达 /p/<id>/0，返回回到来源标签页；detail 卡仍进详情', async function () {
  const env = makeEnv({ hash: '#/video/online/m/hongguo/c/rank' });
  env.click(null, { 'data-vd-card': 'hongguo|play|d1' });
  assert.equal(env.location.hash, '#/video/online/m/hongguo/p/d1/0', '不经过详情');
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  assert.ok(loadedHtml(env, 'vd-cin-load'), '应渲染全屏影院控制层');
  assert.equal(env.FM.videoUI.closeTopLayer(), true, '无浮层时返回应消费并退出');
  assert.equal(env.location.hash, '#/video/online/m/hongguo/c/rank', '返回来源页签');

  env.location.hash = '#/video/online/m/hongguo/c/category';
  env.fireHash();
  env.click(null, { 'data-vd-card': 'hongguo|detail|d2' });
  assert.equal(env.location.hash, '#/video/online/m/hongguo/d/d2', '待上线仍进详情');
});

test('继续观看 data-vd-go 进入播放器后，返回回到推荐页', async function () {
  const env = makeEnv({ hash: '#/video/online/m/hongguo/c/discover' });
  env.click(null, { 'data-vd-go': '#/video/online/m/hongguo/p/d1/0' });
  assert.equal(env.location.hash, '#/video/online/m/hongguo/p/d1/0');
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  assert.equal(env.FM.videoUI.closeTopLayer(), true);
  assert.equal(env.location.hash, '#/video/online/m/hongguo/c/discover');
});

test('详情页返回回到进入详情前的频道页（系统返回与页面返回按钮都不落默认频道 / 影视频道首页）', async function () {
  const env = makeEnv({ hash: '#/video/online/m/hongguo/c/category' });
  env.click(null, { 'data-vd-card': 'hongguo|detail|d2' });
  assert.equal(env.location.hash, '#/video/online/m/hongguo/d/d2');
  env.fireHash();
  env.FM.videoUI.view(['m', 'hongguo', 'd', 'd2']);
  await settle();
  assert.equal(env.FM.videoUI.closeTopLayer(), true, '系统返回应被详情页消费，交给 channelBack 会落 #/video');
  assert.equal(env.location.hash, '#/video/online/m/hongguo/c/category', '系统返回回来源频道页');

  const env2 = makeEnv({ hash: '#/video/online/m/hongguo/c/rank' });
  env2.click(null, { 'data-vd-card': 'hongguo|detail|d2' });
  env2.fireHash();
  env2.FM.videoUI.view(['m', 'hongguo', 'd', 'd2']);
  await settle();
  env2.click(null, { 'data-vd-back': '1' });
  assert.equal(env2.location.hash, '#/video/online/m/hongguo/c/rank', '详情页「返回」按钮回来源频道页');
});

test('播放器「选集 → 详情」后详情返回回到打开短剧的频道页，不落默认频道或影视频道首页', async function () {
  const env = makeEnv({ hash: '#/video/online/m/hongguo/c/rank' });
  env.click(null, { 'data-vd-card': 'hongguo|play|d1' });
  env.fireHash();
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  env.click(null, { 'data-vd-act': 'cinDetail' });
  assert.equal(env.location.hash, '#/video/online/m/hongguo/d/d1');
  env.fireHash();
  env.FM.videoUI.view(['m', 'hongguo', 'd', 'd1']);
  await settle();
  assert.equal(env.FM.videoUI.closeTopLayer(), true);
  assert.equal(env.location.hash, '#/video/online/m/hongguo/c/rank', '详情返回应回打开短剧的榜单页');
});

test('刷剧「选集 → 详情 → 播放」逐级返回：播放器回详情，详情回刷剧页', async function () {
  const env = makeEnv({ hash: '#/video/online/m/hongguo/c/recommend' });
  env.click(null, { 'data-vd-go': '#/video/online/m/hongguo/d/d1' });
  assert.equal(env.location.hash, '#/video/online/m/hongguo/d/d1');
  env.fireHash();
  env.FM.videoUI.view(['m', 'hongguo', 'd', 'd1']);
  await settle();
  env.click(null, { 'data-vd-ep': 'hongguo|d1|0|route-0' });
  assert.equal(env.location.hash, '#/video/online/m/hongguo/p/d1/0/route-0');
  env.fireHash();
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0', 'route-0']);
  await settle();
  assert.equal(env.FM.videoUI.closeTopLayer(), true);
  assert.equal(env.location.hash, '#/video/online/m/hongguo/d/d1', '播放器返回到打开它的详情页');
  env.fireHash();
  env.FM.videoUI.view(['m', 'hongguo', 'd', 'd1']);
  await settle();
  assert.equal(env.FM.videoUI.closeTopLayer(), true);
  assert.equal(env.location.hash, '#/video/online/m/hongguo/c/recommend', '详情返回到刷剧页');
});

test('深链 / 刷新进入播放器或详情：返回回最近浏览的红果频道，而不是一律默认刷剧', async function () {
  const feedEnv = makeEnv({ hash: '#/video/online/m/hongguo/c/rank' });
  feedEnv.FM.videoUI.view(['m', 'hongguo', 'c', 'rank']);
  await settle();
  assert.equal(feedEnv.FM.store.get('vd.hgChannel', ''), 'hongguo|rank', '浏览频道页时记住最近频道');

  const env = makeEnv({ hash: '#/video/online/m/hongguo/p/d1/0', store: { 'vd.hgChannel': 'hongguo|rank' } });
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  assert.equal(env.FM.videoUI.closeTopLayer(), true);
  assert.equal(env.location.hash, '#/video/online/m/hongguo/c/rank', '播放器无来源时回最近浏览的频道页');

  const env2 = makeEnv({ hash: '#/video/online/m/hongguo/d/d2', store: { 'vd.hgChannel': 'hongguo|rank' } });
  env2.FM.videoUI.view(['m', 'hongguo', 'd', 'd2']);
  await settle();
  assert.equal(env2.FM.videoUI.closeTopLayer(), true);
  assert.equal(env2.location.hash, '#/video/online/m/hongguo/c/rank', '详情无来源时回最近浏览的频道页');
});

test('影院浮层优先被 closeTopLayer 关闭（菜单/抽屉/锁屏），不直接退出播放器', async function () {
  const env = makeEnv({ hash: '#/video/online/m/hongguo/p/d1/0' });
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  env.click(null, { 'data-vd-act': 'cinSettings' });
  assert.ok(env.created.some(function (e) { return e.className === 'vd-cin-sheetwrap'; }), '应打开播放设置抽屉');
  assert.equal(env.FM.videoUI.closeTopLayer(), true);
  assert.equal(env.location.hash, '#/video/online/m/hongguo/p/d1/0', '关闭抽屉不跳走');

  env.click(null, { 'data-vd-act': 'cinLock' });
  assert.equal(env.FM.videoUI.closeTopLayer(), true, '锁屏态先解锁');
  assert.equal(env.location.hash, '#/video/online/m/hongguo/p/d1/0');
});

test('影院追剧收藏：红果 id 拼 <剧集id>:<分集id> 并透传服务端返回计数', async function () {
  const env = makeEnv({ hash: '#/video/online/m/hongguo/p/d1/0' });
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  env.click(null, { 'data-vd-act': 'cinCollect' });
  await settle();
  assert.equal(env.interactCalls.length, 1);
  assert.deepEqual(env.interactCalls[0], { mode: 'hongguo', id: 'd1:ep0', authorId: '', action: 'collect', on: true });
});

test('FM.video.interact：客户端把互动入参透传到 /api/video/interact', async function () {
  const calls = [];
  const FM = {
    video: null,
    fs: {
      remote: false,
      apiFetch: async function (url, init) {
        calls.push({ url: url, body: JSON.parse(init.body) });
        return { ok: true, status: 200, json: async function () { return { collected: true }; } };
      }
    }
  };
  const win = { FM: FM, innerWidth: 390, innerHeight: 844 };
  vm.runInNewContext(CLIENT_SRC, {
    FM: FM, window: win, location: { origin: 'http://127.0.0.1', pathname: '/' },
    navigator: {}, console: console, Promise: Promise, Object: Object, String: String,
    setTimeout: function () { return 0; }, clearTimeout: function () {}
  }, { filename: 'video.js' });
  assert.equal(typeof FM.video.interact, 'function', '应导出 interact');
  const r = await FM.video.interact({ mode: 'hongguo', id: 'd1:ep0', authorId: 'a1', action: 'collect', on: true });
  assert.deepEqual(r, { collected: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/video/interact');
  assert.deepEqual(calls[0].body, { mode: 'hongguo', id: 'd1:ep0', authorId: 'a1', action: 'collect', on: true });
});

test('播放失败后点播放按钮走 cinRetry 重新取流，而不是对坏源重复 play()', async function () {
  const opts = {
    hash: '#/video/online/m/hongguo/p/d1/0',
    playImpl: function (req, n) {
      if (n === 1) { const e = new Error('播放地址解析失败'); e.status = 502; throw e; }
      return {
        sessionId: 'sess-2', source: req.mode, id: req.id, title: '可播短剧',
        durationSec: 6, streamUrl: '/media/s/1/stream.mp4', streamType: 'progressive',
        videoCodec: 'h264', currentEpisodeIndex: 0, qualities: [], episodes: [], actions: {}
      };
    }
  };
  const env = makeEnv(opts);
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  assert.ok(loadedHtml(env, 'vd-cin-errtx'), '首次失败应显示错误框');
  assert.equal(env.playCalls.length, 1);
  env.click(null, { 'data-vd-act': 'cinPlay' });
  await settle();
  assert.equal(env.playCalls.length, 2, '点播放应重新调用 play() 取流');
});

test('换集保留用户选定的清晰度', async function () {
  const env = makeEnv({
    hash: '#/video/online/m/hongguo/p/d1/0',
    qualities: [
      { id: '智能', label: '智能 · 1080P', active: true },
      { id: '720p', label: '720p', active: false }
    ]
  });
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  env.click(null, { 'data-vd-act': 'cinQuality' });
  env.click(null, { 'data-vd-act': 'cinOpt', 'data-vd-i': '1' });
  await settle();
  assert.equal(env.playCalls[env.playCalls.length - 1].quality, '720p');
  env.click(null, { 'data-vd-act': 'cinEpList' });
  env.click(null, { 'data-vd-act': 'cinEp', 'data-vd-idx': '1' });
  await settle();
  const last = env.playCalls[env.playCalls.length - 1];
  assert.equal(last.episodeIndex, 1, '应切到第 2 集');
  assert.equal(last.quality, '720p', '换集应保留已选清晰度');
});

test('最后一集播完自动连播 nextCard（带上卡片自己的 routeId）', async function () {
  const env = makeEnv({
    hash: '#/video/online/m/hongguo/p/d1/0',
    session: {
      episodes: [{ index: 0, id: 'ep0', title: '第1集' }],
      nextCard: { id: 'd3', episode: 2, routeId: 'route-1' }
    }
  });
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  const video = env.find('.vd-cin-video');
  assert.ok(video, '应渲染 video');
  video.dispatch('ended');
  assert.equal(env.location.hash, '#/video/online/m/hongguo/p/d3/1/route-1');
});

test('loadedmetadata 时按 resumePositionSec 续播并清掉一次性续播标记', async function () {
  const env = makeEnv({
    hash: '#/video/online/m/hongguo/p/d1/0',
    session: { resumePositionSec: 3 }
  });
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  const video = env.find('.vd-cin-video');
  video.duration = 10;
  video.dispatch('loadedmetadata');
  assert.equal(video.currentTime, 3, '应定位到续播点');
  assert.equal(video._vdResume, 0, '续播只生效一次');
});

test('video error 事件进入错误态，点播放走重试重新取流', async function () {
  const env = makeEnv({ hash: '#/video/online/m/hongguo/p/d1/0' });
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  const root = env.find('.vd-cin');
  const video = env.find('.vd-cin-video');
  video.dispatch('error');
  assert.equal(root.classList.contains('is-err'), true, 'error 事件应显示错误态');
  assert.equal(env.playCalls.length, 1);
  env.click({ 'data-vd-act': 'cinPlay' });
  await settle();
  assert.equal(env.playCalls.length, 2, '点播放应重试取流');
});

test('播放页点一下清屏只留视频、再点还原，不切换播放/暂停；鼠标划过重排自动隐藏计时器', async function () {
  const env = makeEnv({ hash: '#/video/online/m/hongguo/p/d1/0' });
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  const root = env.find('.vd-cin');
  const video = env.find('.vd-cin-video');
  assert.equal(video.paused, false, '加载后应在播放');

  /* 鼠标移动：唤出控件并重排 4s 自动隐藏计时器 */
  root.dispatch('pointermove', { pointerType: 'mouse' });
  assert.equal(root.classList.contains('ui-off'), false, '鼠标划过应唤出控件');
  assert.equal(env.timeouts[env.timeouts.length - 1].ms, 4000, '应重排 4s 自动隐藏计时器');

  const tap = { target: { closest: function () { return null; } } };
  /* 控件可见时点一下：清屏（只留视频），不暂停 */
  root.dispatch('click', tap);
  assert.equal(root.classList.contains('ui-off'), true, '点一下应清屏');
  assert.equal(video.paused, false, '点一下不应暂停播放');

  /* 清屏态下鼠标划过 / 触屏移动都不还原，要再点一下 */
  root.dispatch('pointermove', { pointerType: 'mouse' });
  assert.equal(root.classList.contains('ui-off'), true, '清屏态鼠标划过不还原');
  root.dispatch('pointermove', { pointerType: 'touch' });
  assert.equal(root.classList.contains('ui-off'), true, '触屏移动不还原');

  /* 再点一下：还原界面，仍不切换播放/暂停 */
  root.dispatch('click', tap);
  assert.equal(root.classList.contains('ui-off'), false, '再点一下应还原界面');
  assert.equal(video.paused, false, '还原不应暂停');
  /* 还原后自动隐藏计时重新生效 */
  assert.equal(env.timeouts[env.timeouts.length - 1].ms, 4000, '还原后重排自动隐藏计时器');
});

test('暂停时点画面同样只清屏/还原不改播放状态，锁屏态点画面不响应', async function () {
  const env = makeEnv({ hash: '#/video/online/m/hongguo/p/d1/0' });
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  const root = env.find('.vd-cin');
  const video = env.find('.vd-cin-video');
  const tap = { target: { closest: function () { return null; } } };
  /* 用底栏播放键暂停，再点画面：只清屏，不切播放 */
  env.click({ 'data-vd-act': 'cinPlay' });
  assert.equal(video.paused, true, '底栏按钮应能暂停');
  root.dispatch('click', tap);
  assert.equal(root.classList.contains('ui-off'), true, '暂停时点一下也清屏');
  assert.equal(video.paused, true, '清屏不改变暂停状态');
  root.dispatch('click', tap);
  assert.equal(root.classList.contains('ui-off'), false, '再点还原界面');
  assert.equal(video.paused, true, '还原不改变暂停状态');
  /* 锁屏态：点画面不响应（要先点解锁） */
  env.click({ 'data-vd-act': 'cinLock' });
  assert.equal(root.classList.contains('is-locked'), true, '应进入锁屏态');
  root.dispatch('click', tap);
  assert.equal(root.classList.contains('ui-off'), false, '锁屏态点画面不清屏');
});

test('弹幕请求在途时换集：旧响应不阻塞新一集弹幕加载', async function () {
  let resolveOld = null;
  const dmCalls = [];
  const env = makeEnv({ hash: '#/video/online/m/hongguo/p/d1/0' });
  env.FM.video.danmaku = function (mode, id, ep) {
    dmCalls.push(ep);
    if (ep === 0) return new Promise(function (res) { resolveOld = res; });
    return Promise.resolve({ items: [{ text: '新一集弹幕', timeSec: 1 }] });
  };
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  env.click({ 'data-vd-act': 'cinDm' });
  await settle();
  assert.deepEqual(dmCalls, [0], '第 1 集弹幕请求在途');
  env.click({ 'data-vd-act': 'cinEpList' });
  env.click({ 'data-vd-act': 'cinEp', 'data-vd-idx': '1' });
  await settle();
  assert.deepEqual(dmCalls, [0, 1], '换集后应发起第 2 集弹幕请求（不被旧 loading 挡住）');
  if (resolveOld) resolveOld({ items: [{ text: '旧一集弹幕', timeSec: 1 }] });
  await settle();
});

test('竖屏播放背景纯黑：不再渲染封面糊底与渐变遮罩', async function () {
  const env = makeEnv({ hash: '#/video/online/m/hongguo/p/d1/0' });
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  const all = env.created.map(function (e) { return e.innerHTML || ''; }).join('');
  assert.equal(all.indexOf('vd-cin-bg') >= 0, false, '不应再有封面糊底节点');
  assert.equal(all.indexOf('vd-cin-scrim') >= 0, false, '不应再有封面渐变遮罩');
  assert.ok(env.find('.vd-cin-video'), 'video 正常渲染');
});

test('横向短剧在安卓壳默认自动进入横屏，离开播放器恢复竖屏', async function () {
  const fsCalls = [];
  let fsOn = false;
  const android = {
    get fullscreenOn() { return fsOn; },
    fullscreen(on) { fsCalls.push(!!on); fsOn = !!on; },
    setDarkChrome() {}
  };
  const env = makeEnv({
    hash: '#/video/online/m/hongguo/p/d1/0',
    android: android,
    session: { isVertical: false, aspectRatio: 1.7778 }
  });
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  assert.deepEqual(fsCalls, [true], '横向短剧应自动进入横屏全屏');
  assert.equal(fsOn, true);
  /* 离开播放器：stopCin 退出横屏全屏恢复竖屏 */
  env.FM.videoUI.view(['m', 'hongguo', 'c', 'rank']);
  await settle();
  assert.deepEqual(fsCalls, [true, false], '离开播放器应退出横屏恢复竖屏');
});

test('竖向短剧不自动横屏（安卓壳）', async function () {
  const fsCalls = [];
  const android = {
    get fullscreenOn() { return false; },
    fullscreen(on) { fsCalls.push(!!on); },
    setDarkChrome() {}
  };
  const env = makeEnv({ hash: '#/video/online/m/hongguo/p/d1/0', android: android });
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  assert.deepEqual(fsCalls, [], '竖向短剧保持竖屏');
});

test('横向短剧在浏览器自动尝试全屏，竖向短剧不请求全屏', async function () {
  const env = makeEnv({ hash: '#/video/online/m/hongguo/p/d1/0', session: { isVertical: false } });
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  assert.equal(env.find('.vd-cin')._fsCalled, true, '横向短剧应自动请求全屏');

  const env2 = makeEnv({ hash: '#/video/online/m/hongguo/p/d1/0' });
  env2.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  assert.equal(env2.find('.vd-cin')._fsCalled, undefined, '竖向短剧不应自动请求全屏');
});

test('orientationchange 后重新适配画面容器尺寸', async function () {
  const env = makeEnv({ hash: '#/video/online/m/hongguo/p/d1/0' });
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  const wrap = env.find('.vd-cin-rotwrap');
  env.win.innerWidth = 844;
  env.win.innerHeight = 390;
  env.fireWin('orientationchange');
  assert.equal(wrap.style.width, '844px', '横屏后宽度按新视口算');
  assert.equal(wrap.style.height, '390px', '横屏后高度按新视口算');
});

test('刷剧沉浸流每屏只用纯黑底 + 视频，不再渲染封面糊底拉伸图', async function () {
  const env = makeEnv({ hash: '#/video/online/m/hongguo/c/recommend' });
  env.FM.videoUI.view(['m', 'hongguo', 'c', 'recommend']);
  await settle();
  const html = loadedHtml(env, 'vd-slide');
  assert.ok(html, '应渲染刷剧 slide');
  assert.match(html, /class="vd-immvideo"/, 'slide 里保留视频层');
  assert.equal(html.indexOf('vd-slidebg') >= 0, false, '不应再有封面糊底节点');
  assert.equal(html.indexOf('/c1.jpg') >= 0, false, 'slide 不应再引用封面图做背景');
});

test('刷剧点击画面清屏只留视频，再点恢复界面；离开刷剧页会退出清屏态', async function () {
  const env = makeEnv({ hash: '#/video/online/m/hongguo/c/recommend' });
  env.FM.videoUI.view(['m', 'hongguo', 'c', 'recommend']);
  await settle();
  const feed = env.find('.vd-immfeed');
  assert.ok(feed, '应渲染刷剧 feed');
  const slide = { getAttribute: function () { return '0'; } };
  const ev = { target: { closest: function (sel) { return sel === '.vd-slide' ? slide : null; } } };
  feed.dispatch('click', ev);
  assert.equal(env.body.classList.contains('vd-imm-clean'), true, '点一次进入清屏态');
  feed.dispatch('click', ev);
  assert.equal(env.body.classList.contains('vd-imm-clean'), false, '再点恢复显示');
  feed.dispatch('click', ev);
  assert.equal(env.body.classList.contains('vd-imm-clean'), true);
  env.FM.videoUI.view(['m', 'hongguo', 'c', 'rank']);
  await settle();
  assert.equal(env.body.classList.contains('vd-imm-clean'), false, '离开刷剧页应清掉清屏态');
});

test('session 缺方向字段时按视频实际宽高判定横屏并自动横屏', async function () {
  const fsCalls = [];
  const android = {
    get fullscreenOn() { return false; },
    fullscreen(on) { fsCalls.push(!!on); },
    setDarkChrome() {}
  };
  const env = makeEnv({
    hash: '#/video/online/m/hongguo/p/d1/0',
    android: android,
    session: { isVertical: undefined, aspectRatio: undefined }
  });
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  assert.deepEqual(fsCalls, [], '元数据未到前不抢跑');
  const video = env.find('.vd-cin-video');
  video.videoWidth = 1280;
  video.videoHeight = 720;
  video.dispatch('loadedmetadata');
  assert.deepEqual(fsCalls, [true], '视频实际为横向 → 自动横屏');
});

test('刷剧预拉下一屏并挂首帧；滑到下一屏复用预拉会话，不重复取流', async function () {
  const items = [
    { id: 'a1', title: '第一屏', cover: '/c1.jpg', isVertical: false },
    { id: 'a2', title: '第二屏', cover: '/c2.jpg', isVertical: false }
  ];
  const env = makeEnv({ hash: '#/video/online/m/hongguo/c/recommend', feedItems: items });
  env.FM.videoUI.view(['m', 'hongguo', 'c', 'recommend']);
  await settle();
  await settle();
  assert.deepEqual(env.playCalls.map(function (r) { return r.id; }), ['a1', 'a2'], '当前屏开播后再预拉下一屏');
  const videos = env.created.filter(function (e) { return e._sel === '.vd-immvideo'; });
  assert.ok(videos.length >= 2, '两屏都有 video');
  assert.equal(videos[1].preload, 'auto', '下一屏视频预载首帧');
  assert.match(String(videos[1].src), /\/media\/s\/1\/stream\.mp4/, '下一屏 video 已挂上流');
  /* 元数据到达后轻 seek 一下，浏览器才会把首帧画出来 */
  videos[1].dispatch('loadedmetadata');
  assert.equal(videos[1].currentTime, 0.05, '预拉首帧：元数据到达后轻 seek 出首帧');
  /* 滑到下一屏：复用预拉会话，不再多发一次 play */
  const feed = env.find('.vd-immfeed');
  feed.clientHeight = 844;
  feed.scrollTop = 844;
  feed.dispatch('scroll');
  await settle();
  assert.deepEqual(env.playCalls.map(function (r) { return r.id; }), ['a1', 'a2'], '复用预拉会话不重复取流');
  const html = loadedHtml(env, 'vd-slide');
  assert.match(html, /poster="data:image\/gif;base64,/, 'video 带透明 poster 压掉默认播放图标占位');
});

test('下一屏是直播时不预挂视频，等真正切过去再走正常挂流', async function () {
  const items = [
    { id: 'a1', title: '第一屏', cover: '/c1.jpg', isVertical: true },
    { id: 'a2', title: '直播屏', cover: '/c2.jpg', isVertical: true }
  ];
  const env = makeEnv({
    hash: '#/video/online/m/hongguo/c/recommend',
    feedItems: items,
    session: { isLive: false }
  });
  const basePlay = env.FM.video.play;
  env.FM.video.play = async function (req) {
    const s = await basePlay(req);
    if (req.id === 'a2') s.isLive = true;
    return s;
  };
  env.FM.videoUI.view(['m', 'hongguo', 'c', 'recommend']);
  await settle();
  await settle();
  assert.deepEqual(env.playCalls.map(function (r) { return r.id; }), ['a1', 'a2'], '仍会取下一屏的会话用于判定');
  const videos = env.created.filter(function (e) { return e._sel === '.vd-immvideo'; });
  assert.ok(videos.length >= 2);
  assert.equal(videos[1].src || '', '', '直播不预挂 src');
});

function swipeCin(env, x1, y1, x2, y2, target) {
  const root = env.find('.vd-cin');
  root.dispatch('pointerdown', { pointerId: 1, isPrimary: true, clientX: x1, clientY: y1, target: target || { closest: function () { return null; } } });
  root.dispatch('pointerup', { pointerId: 1, clientX: x2, clientY: y2 });
}

test('全屏播放器上下滑动切换下一集/上一集，横向或位移不足不触发', async function () {
  const env = makeEnv({
    hash: '#/video/online/m/hongguo/p/d1/0',
    session: {
      episodes: [
        { index: 0, id: 'ep0', title: '第1集' },
        { index: 1, id: 'ep1', title: '第2集' },
        { index: 2, id: 'ep2', title: '第3集' }
      ]
    }
  });
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  assert.equal(env.playCalls.length, 1);
  /* 横向拖动、竖向位移不足都不切集 */
  swipeCin(env, 100, 400, 240, 380);
  swipeCin(env, 100, 400, 105, 360);
  await settle();
  assert.equal(env.playCalls.length, 1, '横向/小位移不切集');
  /* 上滑 → 下一集 */
  swipeCin(env, 200, 600, 200, 480);
  await settle();
  assert.equal(env.playCalls.length, 2);
  assert.equal(env.playCalls[1].episodeIndex, 1, '上滑应切到第 2 集');
  /* 下滑 → 上一集 */
  swipeCin(env, 200, 400, 200, 520);
  await settle();
  assert.equal(env.playCalls.length, 3);
  assert.equal(env.playCalls[2].episodeIndex, 0, '下滑应切回第 1 集');
  /* 第一集继续下滑：不重复取流，提示已在第一集 */
  const toasts = [];
  env.FM.ui.toast = function (m) { toasts.push(m); };
  swipeCin(env, 200, 400, 200, 520);
  await settle();
  assert.equal(env.playCalls.length, 3, '第一集下滑不再切集');
  assert.deepEqual(toasts, ['已经是第一集']);
  /* 进度条上的竖向拖动不当作切集 */
  const progTarget = { closest: function (sel) { return sel.indexOf('.vd-cin-prog') >= 0 ? {} : null; } };
  swipeCin(env, 200, 600, 200, 480, progTarget);
  await settle();
  assert.equal(env.playCalls.length, 3, '进度条拖动不切集');
});

test('滑动切集的收尾点击不误触发清屏；清屏态下上下滑动同样能切集', async function () {
  const env = makeEnv({
    hash: '#/video/online/m/hongguo/p/d1/0',
    session: {
      episodes: [
        { index: 0, id: 'ep0', title: '第1集' },
        { index: 1, id: 'ep1', title: '第2集' }
      ]
    }
  });
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  const root = env.find('.vd-cin');
  const tap = { target: { closest: function () { return null; } } };
  root.dispatch('click', tap);
  assert.equal(root.classList.contains('ui-off'), true, '点一下先进入清屏态');
  /* 清屏态上滑 → 切下一集，并自动恢复控件 */
  swipeCin(env, 200, 600, 200, 480);
  /* 紧跟着的收尾 click 不能又把界面切回清屏态 */
  root.dispatch('click', tap);
  assert.equal(root.classList.contains('ui-off'), false, '滑动后的收尾点击不触发清屏');
  await settle();
  assert.equal(env.playCalls[env.playCalls.length - 1].episodeIndex, 1, '清屏态上滑仍切下一集');
  assert.equal(root.classList.contains('ui-off'), false, '换集加载时恢复控件');
});

test('最后一集上滑切到下一部剧（nextCard，带上 routeId）', async function () {
  const env = makeEnv({
    hash: '#/video/online/m/hongguo/p/d1/0',
    session: {
      episodes: [{ index: 0, id: 'ep0', title: '第1集' }],
      nextCard: { id: 'd3', episode: 2, routeId: 'route-1' }
    }
  });
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  swipeCin(env, 200, 600, 200, 480);
  assert.equal(env.location.hash, '#/video/online/m/hongguo/p/d3/1/route-1');
});

test('换集加载在途时连续滑动按最新集数切换，旧请求被丢弃', async function () {
  const env = makeEnv({
    hash: '#/video/online/m/hongguo/p/d1/0',
    session: {
      episodes: [
        { index: 0, id: 'ep0', title: '第1集' },
        { index: 1, id: 'ep1', title: '第2集' },
        { index: 2, id: 'ep2', title: '第3集' },
        { index: 3, id: 'ep3', title: '第4集' }
      ]
    }
  });
  const basePlay = env.FM.video.play;
  const pending = [];
  env.FM.video.play = function (req) {
    const p = basePlay(req);
    if (req.episodeIndex === 0) return p;
    return new Promise(function (res, rej) {
      pending.push({ idx: req.episodeIndex, done: false, go: function () { this.done = true; p.then(res, rej); } });
    });
  };
  env.FM.videoUI.view(['m', 'hongguo', 'p', 'd1', '0']);
  await settle();
  /* 上滑：第 2 集请求挂起中 */
  swipeCin(env, 200, 600, 200, 480);
  assert.equal(env.playCalls[env.playCalls.length - 1].episodeIndex, 1);
  /* 加载未完成再上滑：按目标集数直接前进到第 3 集，不重复请求第 2 集 */
  swipeCin(env, 200, 600, 200, 480);
  assert.equal(env.playCalls[env.playCalls.length - 1].episodeIndex, 2, '加载中再上滑应前进到下一集');
  assert.equal(env.playCalls.length, 3, '不应重复请求同一集');
  /* 仍在加载中下滑：回退到第 2 集 */
  swipeCin(env, 200, 400, 200, 520);
  assert.equal(env.playCalls[env.playCalls.length - 1].episodeIndex, 1, '加载中下滑应回退到上一集');
  assert.equal(env.playCalls.length, 4);
  /* 旧的第 2 集请求晚到被丢弃，最新第 2 集请求生效 */
  pending.filter(function (x) { return x.idx === 1; })[0].go();
  await settle();
  pending.filter(function (x) { return x.idx === 1; }).slice(-1)[0].go();
  await settle();
  assert.equal(env.location.hash, '#/video/online/m/hongguo/p/d1/1', '以最新请求的集数落定');
});
