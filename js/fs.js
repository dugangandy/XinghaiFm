/* ── fs.js · 资源库与扫描 ─────────────────────────────── *
 *
 * 「资源库」= 一个目录。桌面版把库列表交给主进程（config.json），
 * 网页版把库列表存 localStorage、目录句柄存 IndexedDB；同一时刻只有一个当前库，
 * 扫描、取文件、封面都只作用于当前库。
 */
(function (FM) {
  'use strict';
  const U = FM.util;

  const NATIVE = !!(typeof window !== 'undefined' && window.fmNative && window.fmNative.isDesktop);
  /* 安卓壳：没有 showDirectoryPicker，也没有本地目录，只能走服务端 */
  const APP = !!(typeof window !== 'undefined' && window.fmAndroid);
  const MEDIA = FM.media.ALL;
  /* 与主进程 / serve.js 保持一致：分类/专辑/子目录/… 里的音频都要收进来 */
  const MAX_DEPTH = 6;
  const SKIP = /^[._]|^(fm|\$RECYCLE\.BIN|System Volume Information|node_modules)$/i;

  let libs = [];               // [{ id, name, path, missing, fixed, temp }]
  let activeId = null;
  let activeLib = null;
  let mode = 'none';           // 'desktop' | 'handle' | 'files' | 'server' | 'none'
  let rootHandle = null;
  let fileMap = new Map();     // relPath -> File（files 模式）
  let granted = false;
  let serverMode = false;      // 由 tools/serve.js 的 config.json 库列表提供的服务器模式
  let serverVersion = '';      // 服务端 package.json 的版本号（浏览器直连时用来显示）
  let userRole = '';           // 服务端多用户下当前登录用户的角色（admin / user）
  let myUid = '';              // 当前登录用户 id（用户管理页用来禁用「操作自己」的按钮）
  let noAuth = false;          // 服务端以 --no-auth 免密启动：没有真实身份，隐藏用户管理
  let watchSupported = true;   // 主机是否有可用的目录监听（chokidar）；纯网页本地为 false
  let serverReached = false;   // 同源探测时走到了 serve.js 的 /api/config（说明是服务端会话，与是否已有资源库无关）
  let favSet = new Set();      // 当前用户 + 当前库的收藏专辑 id
  let trackFavSet = new Set(); // 当前用户 + 当前库的收藏曲目 id
  let favLibId = '';           // favSet 属于哪个库（拉取失败时判断要不要清空）

  /* 桌面端连远程后端：本地 UI 不变，数据通路全部走远端 API。
     有 REMOTE 时 NATIVE 只代表"跑在 Electron 里"，不再代表"用本地文件"。 */
  const REMOTE = NATIVE && window.fmNative.remote && window.fmNative.remote.base
    ? window.fmNative.remote : null;
  const API_BASE = REMOTE ? REMOTE.base : '';
  /* 会变：服务端在响应头里下发续期后的新 token（见 adoptToken） */
  let API_TOKEN = REMOTE ? REMOTE.token : '';
  const DESKTOP_FS = NATIVE && !REMOTE;   // 真的在读写本机目录

  /* ── 远程链路状态：断线自动探测，恢复后通知界面刷新 ── */
  const LINK_RETRY = [3000, 6000, 9000, 15000, 30000];   // 退避：封顶 30 秒
  let linkState = 'unknown';    // unknown | online | offline | auth
  let linkTimer = 0;
  let linkTries = 0;
  let linkBusy = false;
  const linkSubs = [];

  function onLink(fn) {
    linkSubs.push(fn);
    if (REMOTE) { try { fn(linkState, null); } catch (e) {} }
  }
  function setLink(next) {
    if (linkState === next) return;
    const prev = linkState;
    linkState = next;
    linkSubs.forEach(function (fn) { try { fn(next, prev); } catch (e) {} });
  }
  function markOnline() {
    if (!REMOTE) return;
    linkTries = 0;
    clearTimeout(linkTimer);
    if (linkState === 'offline' || linkState === 'auth') {
      ticketCache = Object.create(null);   // 重连后票据可能已过期，下次取媒体重新换
      setLink('online');
    } else if (linkState === 'unknown') {
      setLink('online');
    }
  }
  function goOffline() {
    if (!REMOTE || linkState === 'offline' || linkState === 'auth') return;
    setLink('offline');
    scheduleProbe(0);
  }
  function scheduleProbe(delay) {
    if (!REMOTE) return;
    clearTimeout(linkTimer);
    const wait = delay == null ? LINK_RETRY[Math.min(linkTries, LINK_RETRY.length - 1)] : delay;
    linkTimer = setTimeout(probe, wait);
  }
  async function probe() {
    if (!REMOTE || linkBusy) return;
    linkBusy = true;
    let ok = false;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(function () { ctrl.abort(); }, 5000);
      const r = await fetch(API_BASE + '/api/config', {
        cache: 'no-store', signal: ctrl.signal,
        headers: API_TOKEN ? { Authorization: 'Bearer ' + API_TOKEN } : {}
      });
      clearTimeout(t);
      adoptToken(r);
      if (r.ok) { ok = true; }
      else if (r.status === 401) { setLink('auth'); return; }   // 授权失效：别无限重试，让用户重连
    } catch (e) {
      /* 网络还没通 */
    } finally {
      linkBusy = false;
    }
    if (ok) { markOnline(); return; }
    linkTries++;
    setLink('offline');
    scheduleProbe();
  }

  let authWarned = false;
  function notifyRemoteAuth() {
    if (authWarned) return;
    authWarned = true;
    if (FM.ui && FM.ui.toast) FM.ui.toast('远程服务器未授权，请在资源库菜单里重新连接', 'warn');
  }

  /* 滑动续期的新 token 走响应头：存回 fm.db，下次启动 / 重载页面还用这份 */
  function adoptToken(r) {
    if (!REMOTE || !r || !r.headers) return;
    let t = '';
    try { t = r.headers.get('x-fm-token') || ''; } catch (e) { return; }
    if (!t || t === API_TOKEN) return;
    API_TOKEN = t;
    try {
      if (window.fmNative && window.fmNative.setRemote) {
        window.fmNative.setRemote({ base: API_BASE, token: t });
      }
    } catch (e) {}
  }

  /* 会话失效（401）：浏览器/APK 直接回登录页；桌面远程走下面的 REMOTE 分支做重连提示 */
  let loginRedirecting = false;
  function goLogin() {
    if (loginRedirecting) return;
    if (typeof location === 'undefined') return;
    if (location.protocol !== 'http:' && location.protocol !== 'https:') return;
    if (location.pathname.indexOf('/__auth') === 0) return;
    loginRedirecting = true;
    const next = location.pathname + location.search + location.hash;
    location.href = '/__auth?next=' + encodeURIComponent(next || '/');
  }

  function apiFetch(path, opts) {
    const o = Object.assign({}, opts || {});
    const headers = Object.assign({}, o.headers || {});
    if (API_TOKEN) headers.Authorization = 'Bearer ' + API_TOKEN;
    /* 带上当前库：服务端读接口据此定位到本客户端的库，不再依赖「按用户的活动库」，
       避免同一账号多设备/多会话时互相串库 */
    /* 显式指定的库优先：封面写入这类操作要落到「发起时」那个库，
       不能因为请求还在飞的时候切了库，就写到新库去 */
    if (activeId && headers['x-fm-lib'] === undefined) headers['x-fm-lib'] = activeId;
    o.headers = headers;
    return fetch(API_BASE + path, o).then(function (r) {
      if (!REMOTE) {
        /* 会话过期或账号被禁用：401 统一回登录页，别停在「无资源库/离线」的假象里 */
        if (r.status === 401) goLogin();
        return r;
      }
      adoptToken(r);
      if (r.ok) markOnline();
      else if (r.status === 401) { notifyRemoteAuth(); setLink('auth'); }
      else if (r.status >= 500) goOffline();
      return r;
    }, function (e) {
      /* 主动取消（切集时 abort）不是断网，别把连接状态改成 offline */
      if (e && e.name === 'AbortError') throw e;
      goOffline();
      throw new Error(U.NET_FAIL);
    });
  }

  /* <audio>/<img> 带不了请求头：能靠 cookie 的就靠 cookie（浏览器/APK，URL 上不挂票据），
     桌面端（fm://app + Bearer，没有 cookie）才换一张短期票据挂 query */
  let ticketCache = Object.create(null);     // scope -> { t, exp }
  async function signedUrl(path, libId, opts) {
    /* 封面/媒体的 <img>/<audio> 带不了请求头：把库挂在 query 上，服务端据此定位。
       libId 不给就用当前库；跨库搜索要按别的库取封面，见 covers.js 的 ensureLib */
    let p = path;
    const o = opts || {};
    const lib = libId === undefined ? activeId : libId;
    if (lib) p += (p.indexOf('?') >= 0 ? '&' : '?') + 'libId=' + encodeURIComponent(lib);
    if (!REMOTE) return p;
    const scope = o.scope || (p.indexOf('/api/cover/') === 0 ? 'cover' : 'media');
    /* Alist 票据绑定 libId + rel：每集一张，不能按 scope 共用缓存 */
    const cacheKey = scope === 'alist'
      ? 'alist|' + encodeURIComponent(lib || '') + '|' + encodeURIComponent(o.rel || '')
      : scope;
    const now = Math.floor(Date.now() / 1000);
    let c = ticketCache[cacheKey];
    /* 票据按用途分开取：封面 10 分钟一轮，媒体要顶住单集时长，不能共用一份 */
    if (!c || (c.t && c.exp - now < 60)) {
      let q = '/api/ticket?scope=' + scope;
      if (scope === 'alist') {
        q += '&libId=' + encodeURIComponent(lib || '') + '&rel=' + encodeURIComponent(o.rel || '');
      }
      const r = await apiFetch(q, { cache: 'no-store' });
      if (!r.ok) throw new Error(r.status === 401 ? '登录已过期，请重新登录' : U.NET_FAIL);
      c = ticketCache[cacheKey] = await r.json();
      /* 每集一张 alist 票据，长播会一直堆；超上限按插入顺序丢最旧的 */
      const keys = Object.keys(ticketCache);
      if (keys.length > 64) delete ticketCache[keys[0]];
    }
    if (!c.t) return API_BASE + p;      // cookie 模式：同源请求自带会话 cookie
    return API_BASE + p + (p.indexOf('?') >= 0 ? '&' : '?') + 't=' + encodeURIComponent(c.t);
  }

  /* ── IndexedDB：仅存目录 handle ── */
  function idb() {
    return new Promise(function (res, rej) {
      let req;
      try { req = indexedDB.open('fm-store', 1); } catch (e) { return rej(e); }
      req.onupgradeneeded = () => { try { req.result.createObjectStore('kv'); } catch (e) {} };
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
  }

  async function idbSet(key, val) {
    try {
      const db = await idb();
      await new Promise((res, rej) => {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(val, key);
        tx.oncomplete = res; tx.onerror = () => rej(tx.error);
      });
      db.close();
      return true;
    } catch (e) { return false; }
  }

  async function idbGet(key) {
    try {
      const db = await idb();
      const val = await new Promise((res, rej) => {
        const tx = db.transaction('kv', 'readonly');
        const r = tx.objectStore('kv').get(key);
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      db.close();
      return val;
    } catch (e) { return null; }
  }

  async function idbDel(key) {
    try {
      const db = await idb();
      await new Promise((res) => {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').delete(key);
        tx.oncomplete = res; tx.onerror = res;
      });
      db.close();
    } catch (e) {}
  }

  /* ── 权限 ── */
  async function verify(handle) {
    if (!handle || !handle.queryPermission) return false;
    const opts = { mode: 'read' };
    if ((await handle.queryPermission(opts)) === 'granted') return true;
    return false;
  }

  async function requestAccess(handle) {
    if (!handle || !handle.requestPermission) return false;
    try {
      return (await handle.requestPermission({ mode: 'read' })) === 'granted';
    } catch (e) { return false; }
  }

  /* ── 选择目录 ── */
  function supportsPicker() {
    return typeof window.showDirectoryPicker === 'function' && window.isSecureContext;
  }

  function pickViaInput() {
    return new Promise(function (res, rej) {
      const input = document.getElementById('dirInput');
      let done = false;
      /* 取消选择框时 Chrome / Safari 只触发 cancel、不触发 change；
         不一起监听的话这个 Promise 会永远挂着，添加资源库的流程就卡在那儿了。 */
      const finish = function (fn, v) {
        if (done) return;
        done = true;
        input.removeEventListener('change', onChange);
        input.removeEventListener('cancel', onCancel);
        fn(v);
      };
      const onChange = function () {
        if (!input.files || !input.files.length) return finish(rej, new Error('cancelled'));
        finish(res, Array.from(input.files));
        input.value = '';
      };
      const onCancel = function () { finish(rej, new Error('cancelled')); };
      input.addEventListener('change', onChange);
      input.addEventListener('cancel', onCancel);
      input.click();
    });
  }

  /* 同源探测：serve.js 的 /api/config 只在「读到 libs」时才回 server:true；
     但即便该用户还没加任何资源库，只要走到了这个接口，就说明是服务端会话（需要登录/登出）。
     所以这里额外记 serverReached，专用于判断「是不是连到了服务端」，和 server（是否有库）解耦。 */
  async function detectServer() {
    try {
      const res = await apiFetch('/api/config', { cache: 'no-store' });
      if (!res.ok) { serverReached = false; return null; }
      const j = await res.json();
      serverReached = true;
      /* auth=false 是 --no-auth 免密模式：前端据此隐藏用户管理入口 */
      if (j) {
        noAuth = j.auth === false;
        /* 主机没装 chokidar / 打包漏了依赖时会下发 false：前端据此隐藏监听开关 */
        watchSupported = j.watchAvailable !== false;
        /* 角色与「有没有资源库」无关：server:false（该用户还没加库 / 库都失效）时
           同样要拿到，否则管理员会被当成普通用户，看不到服务器设置这些入口 */
        try {
          const meR = await apiFetch('/api/me', { cache: 'no-store' });
          if (meR.ok) {
            const m = await meR.json();
            userRole = m.role || '';
            myUid = m.uid || '';
          } else {
            /* 会话失效：别留着上一次的角色继续放开管理入口 */
            userRole = '';
            myUid = '';
          }
        } catch (e) {}
      }
      return j && j.server ? j : null;
    } catch (e) { serverReached = false; return null; }
  }

  /* ── 当前库 ── */
  function syncActive() {
    activeLib = libs.find(l => l.id === activeId) || null;
    if (!activeLib) {
      mode = 'none'; granted = false; rootHandle = null; fileMap = new Map();
    }
  }

  function applyMode() {
    if (!activeLib) return;
    if (DESKTOP_FS) { mode = 'desktop'; granted = true; }
    else if (serverMode) { mode = 'server'; granted = true; }
    else if (activeLib.temp) { mode = 'files'; granted = true; }
    else { mode = 'handle'; }
  }

  /* 目录结构三档：
       flat 默认（每个文件夹 = 一张专辑）
       cat  二级目录（一级 = 分类，二级 = 专辑）
       auto 自动检测（一级 = 分类，专辑层按目录内容判断）
     老版本只存布尔 dirGroup：true 折算成 cat，false 折算成 flat。
     dirGroup 继续同步写回，老渲染层读到的还是对的。 */
  const DIR_MODES = ['flat', 'cat', 'auto'];
  function normDirMode(v) { return DIR_MODES.indexOf(v) >= 0 ? v : 'flat'; }
  /* prev：本地已知的同 id 库。老服务端不下发 dirMode，只有布尔 dirGroup——
     它的 dirGroup 认不出 auto（会把 auto 读成 false），拿它覆盖会把界面上的
     「自动」冲回「默认」。所以服务端没说清时，优先保留本地记得的值 */
  function libFromView(l, prev) {
    const known = l.dirMode === 'cat' || l.dirMode === 'auto' || l.dirMode === 'flat';
    const dirMode = known
      ? l.dirMode
      : (prev && prev.dirMode ? prev.dirMode : (l.dirGroup ? 'cat' : 'flat'));
    /* 其余字段（temp / fixed …）原样带着：纯网页的临时目录靠 temp 走 files 模式 */
    return Object.assign({}, l, {
      id: l.id, name: l.name, path: l.path || '', missing: !!l.missing, fixed: !!l.fixed, shared: !!l.shared,
      dirMode: dirMode, dirGroup: dirMode !== 'flat', watch: !!l.watch,
      /* 服务端给的音乐库打分（0 = 不像音乐库）：服务端知道真实路径，前端拿不到 path 时靠它认音乐库 */
      musicRank: Number(l.musicRank) || 0
    });
  }
  function prevLib(id) { return libs.find(function (x) { return x.id === id; }) || null; }
  function readWebLibs() {
    const v = FM.store.read('libs', []);
    return Array.isArray(v) ? v.filter(l => l && l.id).map(libFromView) : [];
  }

  function writeWebLibs(list) {
    FM.store.write('libs', list);
    FM.store.touch('libs');
  }

  async function load() {
    if (DESKTOP_FS) {
      const res = await window.fmNative.libs();
      /* 老 preload 没有 setLibWatch；主进程没装 chokidar 时 watchAvailable=false */
      watchSupported = typeof window.fmNative.setLibWatch === 'function' && res.watchAvailable !== false;
      libs = (res.libs || []).map(function (l) { return libFromView(l, prevLib(l.id)); });
      activeId = res.active;
    } else {
      const srv = await detectServer();
      if (REMOTE && !srv) {
        /* 配了远端却连不上：明说，别让人以为书丢了（未授权时上面的提示已经说过一次） */
        if (!authWarned && FM.ui && FM.ui.toast) FM.ui.toast(U.NET_FAIL, 'warn');
        goOffline();      // 进重试循环，服务器回来会自动恢复
      }
      if (srv) {
        serverMode = true;
        watchSupported = srv.watchAvailable !== false;
        serverVersion = srv.version || '';
        /* 角色已在 detectServer() 里取过（与有没有库解耦），这里不再重复请求 */
        if (srv.multi) {
          try {
            const r = await apiFetch('/api/libs', { cache: 'no-store' });
            const data = await r.json();
            libs = (data.libs || []).map(function (l) { return libFromView(l, prevLib(l.id)); });
            activeId = data.active;
          } catch (e) {
            libs = [];
            activeId = null;
          }
        }
        if (!libs.length) {
          libs = [libFromView({
            id: 'server', name: srv.rootName || '远程资源库', path: '', missing: false, fixed: true,
            dirMode: srv.dirMode, dirGroup: srv.dirGroup
          })];
          activeId = 'server';
        }
      } else if (APP) {
        /* 壳里连不上服务端时别退到选目录模式：那条路在 WebView 里根本走不通 */
        libs = [];
        activeId = null;
        watchSupported = false;
      } else {
        /* 纯网页本地目录：没有主机侧监听 */
        watchSupported = false;
        libs = readWebLibs();
        activeId = FM.store.read('activeLib', null);
        if (!libs.some(l => l.id === activeId)) activeId = libs[0] ? libs[0].id : null;
        if (activeId) {
          const h = await idbGet('handle:' + activeId);
          if (h) { rootHandle = h; granted = await verify(h); }
          else {
            /* 浏览器把目录句柄清掉了（清过浏览数据？）：库留在列表里但标成不可用，
               界面上给「重新添加资源库」，不至于变成点一下就报错的幽灵条目 */
            const l = libs.find(x => x.id === activeId);
            if (l) l.missing = true;
            rootHandle = null;
            granted = false;
          }
        }
      }
    }
    syncActive();
    applyMode();
    await loadFavs(activeId);
    /* 恢复索引是在收藏之前渲染的：拿到的收藏要贴回去再刷一遍，否则首屏心是空的 */
    if (FM.lib && FM.lib.applyFavs && FM.lib.albums().length) {
      FM.lib.applyFavs(favSet);
      if (FM.lib.applyTrackFavs) FM.lib.applyTrackFavs(trackFavSet);
      if (FM.ui && FM.ui.renderAll) FM.ui.renderAll({ quiet: true });
    }
    /* 资源库已经被删掉的待发改动永远发不出去（服务端会一直 404），顺手清掉 */
    const pend = pendingAll();
    let pendDirty = false;
    Object.keys(pend).forEach(function (id) {
      if (!libs.some(function (l) { return l.id === id; })) { delete pend[id]; pendDirty = true; }
    });
    if (pendDirty) { FM.store.write(PENDING_KEY, pend); FM.store.flush(); }
    return { libs: libs.slice(), active: activeId, missing: !!(activeLib && activeLib.missing) };
  }

  async function add(preset) {
    if (DESKTOP_FS) {
      const res = await window.fmNative.addLib(preset);
      if (!res) { const err = new Error('cancelled'); err.name = 'AbortError'; throw err; }
      const list = await window.fmNative.libs();
      libs = list.libs;
      activeId = list.active;
      syncActive();
      applyMode();
      return activeLib;
    }
    if (APP) throw new Error('请先在电脑端添加资源库');
    if (serverMode) {
      const p = String(preset || '').trim();
      if (!p) throw new Error('服务器模式需要填入服务器上的目录路径');
      return libMutate('add', { path: p });
    }
    if (!supportsPicker()) return adoptFiles(await pickViaInput());

    let handle;
    try {
      handle = await window.showDirectoryPicker({ id: 'fm-lib', mode: 'read', startIn: 'downloads' });
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      return adoptFiles(await pickViaInput());
    }
    const id = 'l' + Date.now().toString(36);
    await idbSet('handle:' + id, handle);
    const list = readWebLibs();
    list.push({ id: id, name: handle.name, path: handle.name });
    writeWebLibs(list);
    libs = list;
    activeId = id;
    rootHandle = handle;
    granted = true;
    FM.store.write('activeLib', id);
    FM.store.touch('activeLib');
    syncActive();
    applyMode();
    return activeLib;
  }

  /* 重新拉一次库列表（服务器模式下桌面端可能刚加了库），返回列表是否变了 */
  async function refreshLibs() {
    if (!serverMode) return false;
    let data = null;
    try {
      const r = await apiFetch('/api/libs', { cache: 'no-store' });
      if (!r.ok) return false;
      data = await r.json();
    } catch (e) { return false; }
    const next = (data.libs || []).map(function (l) { return libFromView(l, prevLib(l.id)); });
    const same = next.length === libs.length && next.every(function (l, i) {
      const o = libs[i];
      return o && o.id === l.id && o.name === l.name && o.missing === l.missing && o.dirMode === l.dirMode;
    });
    libs = next;
    if (!libs.some(l => l.id === activeId)) activeId = data.active;
    syncActive();
    applyMode();
    return !same;
  }

  /* 服务器模式：让服务端改桌面端的 config.json，然后刷新本地列表 */
  async function libMutate(action, extra) {
    const r = await apiFetch('/api/lib', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(Object.assign({ action: action }, extra || {}))
    });
    if (!r.ok) throw new Error((await r.text()) || '资源库操作失败');
    const data = await r.json();
    libs = (data.libs || []).map(function (l) { return libFromView(l, prevLib(l.id)); });
    activeId = data.active;
    syncActive();
    applyMode();
    return activeLib;
  }

  /* 共享：把某个库指派给所有人或指定用户（仅服务端多用户的管理员用） */
  async function share(id, targetAll, userIds) {
    return libMutate('share', { id: id, targetAll: !!targetAll, userIds: userIds || [] });
  }

  /* ── 用户管理（仅服务端管理员；接口侧同样校验 admin） ── */
  async function listUsers() {
    const r = await apiFetch('/api/users', { cache: 'no-store' });
    if (!r.ok) throw new Error((await r.text()) || '读取用户失败');
    return r.json();
  }
  async function userMutate(action, extra) {
    const r = await apiFetch('/api/users', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(Object.assign({ action: action }, extra || {}))
    });
    if (!r.ok) throw new Error((await r.text()) || '用户操作失败');
    return r.json();
  }
  async function createUser(username, password, libIds) {
    return userMutate('create', { username: username, password: password, libIds: libIds || [] });
  }
  async function setUserDisabled(id, disabled) {
    return userMutate('setDisabled', { id: id, disabled: !!disabled });
  }
  async function resetUserPassword(id, password) {
    return userMutate('resetPassword', { id: id, password: password });
  }
  async function deleteUser(id) {
    return userMutate('delete', { id: id });
  }

  /* 「目录结构」三档（flat / cat / auto）
     桌面走 IPC 写 fm.db，服务端走 /api/libdirgroup，纯网页存本地库条目 */
  async function setDirMode(id, mode) {
    const val = normDirMode(mode);
    const lib = libs.find(l => l.id === id) || activeLib;
    if (DESKTOP_FS) {
      /* 老客户端没有这条通道：invoke 会报 "No handler registered"，这里先说人话 */
      if (typeof window.fmNative.setLibDirMode !== 'function') {
        throw new Error('客户端版本过旧：请完全退出并重新打开星海 FM');
      }
      const r = await window.fmNative.setLibDirMode(id, val);
      if (r !== val) throw new Error('目录结构未写入（资源库可能已被移除）');
    } else if (serverMode) {
      const r = await apiFetch('/api/libdirgroup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: id, mode: val })
      });
      if (!r.ok) {
        const txt = String((await r.text()) || '').trim();
        /* 404 = 服务端还没这条路由（进程是旧代码），说清楚要重启哪一边，别把 "not found" 甩给用户 */
        if (r.status === 404) throw new Error('服务端版本过旧：请重启运行中的 tools/serve.js 后再试');
        if (r.status === 401) throw new Error('登录已过期，请重新登录后再试');
        if (r.status === 403) throw new Error('没有权限修改这个资源库的分组方式');
        throw new Error(txt.slice(0, 80) || '设置失败');
      }
      /* 旧服务端只认布尔 on：它会照常回 200，但 mode 被丢掉、存成了「默认」。
         界面于是先显示「自动」，20 秒后又被 /api/libs 冲回「默认」。
         所以必须确认它回了 dirMode，没回就是旧进程，直接说清楚要重启 */
      let saved = null;
      try { saved = await r.json(); } catch (e) {}
      if (!saved || typeof saved.dirMode !== 'string') {
        throw new Error('服务端版本过旧：请重启运行中的 tools/serve.js 后再试');
      }
    } else {
      const list = readWebLibs();
      const l = list.find(x => x.id === id);
      if (l) { l.dirMode = val; l.dirGroup = val !== 'flat'; writeWebLibs(list); }
    }
    if (lib) { lib.dirMode = val; lib.dirGroup = val !== 'flat'; }
    return val;
  }

  /* 老接口：布尔版（true = 二级目录，false = 默认） */
  function setDirGroup(id, on) { return setDirMode(id, on ? 'cat' : 'flat'); }

  /* 「目录自动监听」开关（主机侧用 chokidar）：
     桌面走 IPC，服务端走 /api/libwatch，纯网页本地目录没有后端监听。 */
  async function setWatch(id, on) {
    const next = !!on;
    /* 纯网页本地目录没有主机侧监听：别写一个不会生效的 localStorage 状态 */
    if (!DESKTOP_FS && !serverMode) {
      throw new Error('当前模式不支持目录自动监听（需要桌面端或服务端资源库）');
    }
    if (!watchSupported) {
      throw new Error('当前主机没有启用目录监听（缺少 chokidar 或版本过旧）');
    }
    const lib = libs.find(l => l.id === id) || null;
    if (DESKTOP_FS) {
      if (typeof window.fmNative.setLibWatch !== 'function') {
        throw new Error('客户端版本过旧：请完全退出并重新打开星海 FM');
      }
      const r = await window.fmNative.setLibWatch(id, next);
      if (r !== next) throw new Error('目录自动监听未写入（资源库可能已被移除）');
    } else if (serverMode) {
      const r = await apiFetch('/api/libwatch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: id, on: next })
      });
      if (!r.ok) {
        const txt = String((await r.text()) || '').trim();
        if (r.status === 404) throw new Error('服务端版本过旧：请重启运行中的 tools/serve.js 后再试');
        if (r.status === 401) throw new Error('登录已过期，请重新登录后再试');
        if (r.status === 403) throw new Error('没有权限修改这个资源库的目录监听');
        throw new Error(txt.slice(0, 80) || '设置失败');
      }
      /* 旧服务端会 200 但丢掉字段：确认它回了一个布尔值，否则按旧进程处理 */
      let saved = null;
      try { saved = await r.json(); } catch (e) {}
      if (!saved || typeof saved.watch !== 'boolean') {
        throw new Error('服务端版本过旧：请重启运行中的 tools/serve.js 后再试');
      }
    }
    if (lib) lib.watch = next;
    return next;
  }

  async function activate(id) {
    const lib = libs.find(l => l.id === id);
    if (!lib) throw new Error('资源库不存在');
    if (id === activeId && activeLib) return activeLib;

    if (DESKTOP_FS) {
      if (lib.missing) throw new Error('资源库目录不存在：' + lib.name);
      if (!(await window.fmNative.activate(id))) throw new Error('切换资源库失败');
    } else if (serverMode) {
      if (lib.missing) throw new Error('资源库目录不存在：' + lib.name);
      const r = await apiFetch('/api/activate?id=' + encodeURIComponent(id), { cache: 'no-store' });
      if (!r.ok) throw new Error('切换资源库失败');
      const data = await r.json();
      libs = (data.libs || []).map(function (l) { return libFromView(l, prevLib(l.id)); });
      activeId = data.active;
    } else {
      if (lib.temp) throw new Error('当前是临时目录，不支持切换');
      const h = await idbGet('handle:' + id);
      if (!h) throw new Error('目录授权已失效，请重新添加这个资源库');
      const ok = (await verify(h)) || (await requestAccess(h));
      if (!ok) throw new Error('目录授权被拒绝');
      rootHandle = h;
      FM.store.write('activeLib', id);
      FM.store.touch('activeLib');
    }

    activeId = id;
    granted = true;
    syncActive();
    applyMode();
    await loadFavs(id);
    if (FM.lib && FM.lib.applyFavs) FM.lib.applyFavs(favSet);
    if (FM.lib && FM.lib.applyTrackFavs) FM.lib.applyTrackFavs(trackFavSet);
    return activeLib;
  }

  async function remove(id) {
    FM.db.dropIndex(id);
    FM.db.dropCats(id);
    if (DESKTOP_FS) {
      const res = await window.fmNative.removeLib(id);
      const list = await window.fmNative.libs();
      libs = list.libs;
      activeId = res.active;
    } else if (serverMode) {
      return libMutate('remove', { id: id });
    } else if (libs.some(l => l.temp)) {
      throw new Error('临时资源库不能移除');
    } else {
      const list = readWebLibs().filter(l => l.id !== id);
      writeWebLibs(list);
      await idbDel('handle:' + id);
      libs = list;
      if (activeId === id) {
        activeId = list[0] ? list[0].id : null;
        rootHandle = null;
      }
    }
    FM.db.dropIndex(id);
    FM.db.dropCats(id);
    syncActive();
    if (!activeLib) return null;
    applyMode();
    if (DESKTOP_FS || serverMode) {
      granted = true;
    } else if (!rootHandle) {
      /* 移走当前库后要顺手接上下一个库的句柄，否则切过去没权限 */
      const h = await idbGet('handle:' + activeId);
      if (h) { rootHandle = h; granted = await verify(h); }
      else granted = false;
    }
    return activeLib;
  }

  async function rename(id, name) {
    const clean = String(name || '').trim().slice(0, 40);
    if (!clean) return activeLib;
    if (DESKTOP_FS) {
      const v = await window.fmNative.renameLib(id, clean);
      if (v) {
        const i = libs.findIndex(l => l.id === id);
        if (i >= 0) libs[i] = Object.assign({}, libs[i], v);
      }
    } else if (serverMode) {
      await libMutate('rename', { id: id, name: clean });
    } else {
      const list = readWebLibs();
      const l = list.find(x => x.id === id);
      if (l) { l.name = clean; writeWebLibs(list); libs = list; }
    }
    syncActive();
    return activeLib;
  }

  /* ── 库元数据（分类 / 专辑整理 / 进度 / 时长）：真数据在 fm.db ──
     桌面本地库走 IPC（本机数据库），浏览器 / APK / 桌面远程走 /api/meta，
     纯网页本地目录没有后端，继续只存本地缓存（不参与同步）。 */
  const META_DEBOUNCE = 900;   // 攒 900ms 再发：连续拖动归类/连续上报进度合成一次
  let metaQueue = null;        // 待发增量 { libId, cats?, albumMeta?, progress?, durations? }
  let metaTimer = 0;
  let metaSending = false;
  let metaRetry = 0;

  /* ── 待发队列：写不进数据库的改动别丢 ──
     以前 flushMeta 重试一次失败就把这一批丢掉，下一次 pullMeta 又拿服务端的旧值
     覆盖本地，断网期间的分类/整理等于白做（只有一条 toast 提示）。
     现在按落库失败的那一批按库存进 localStorage，等网络回来再补发：
       · 分类 / 整理 / 时长是 upsert，重复发不会写坏
       · 删除分类是幂等 delete
       · 进度按时间戳合并，旧记录不会把新进度往回调
       · 进度删除墓碑同样带时刻（只删不晚于删除时刻的记录），晚到的旧墓碑不会删掉之后新听的进度
     所以补发是安全的，不需要顺序保证。 */
  const PENDING_KEY = 'metaPending';

  function pendingAll() {
    const v = FM.store.read(PENDING_KEY, {});
    return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
  }
  /* 本库还没发出去的进度改动（含删除墓碑）：拉回快照时用来挡住旧进度回灌 */
  function pendingProgressFor(libId) {
    const out = [];
    if (!libId) return out;
    const all = pendingAll();
    if (all[libId] && all[libId].progress) out.push(all[libId].progress);
    if (metaQueue && metaQueue.libId === libId && metaQueue.progress) out.push(metaQueue.progress);
    return out;
  }
  /* 待发 patch 是纯数据（数字 / 字符串 / 数组 / 对象），JSON 往返克隆够用：
     合并时会就地改对象，不能直接动 store 缓存里那一份 */
  function clonePatch(p) {
    try { return JSON.parse(JSON.stringify(p)); } catch (e) { return {}; }
  }
  function pendingSave(libId, patch) {
    if (!libId || !patch) return;
    const all = pendingAll();
    all[libId] = mergePatch(all[libId] || { libId: libId }, patch);
    FM.store.write(PENDING_KEY, all);
    FM.store.flush();          /* 用户可能马上退出 App，不能等 1.5 秒的定时 flush */
  }
  function pendingDrop(libId) {
    if (!libId) return;
    const all = pendingAll();
    if (!all[libId]) return;
    delete all[libId];
    FM.store.write(PENDING_KEY, all);
    FM.store.flush();
  }

  function metaChannel() {
    if (DESKTOP_FS) return 'ipc';
    return serverMode ? 'http' : 'local';
  }

  /* 有没有可写的后端：桌面本地库（IPC）和服务器模式（HTTP）都能写，
     纯网页本地目录只能存本地缓存，不用白跑一趟 */
  function canSyncMeta() { return metaChannel() !== 'local'; }

  /* 比「有没有变化」用的归一化：座位顺序/多余字段（addedAt、root、auto）不算变化，
     否则每次回前台都会白重绘一遍，列表滚动位置还会被重置 */
  function normCats(list) {
    return JSON.stringify((list || []).map(function (c) { return [c.id, c.name || '', c.color || '', Number(c.order) || 0]; }));
  }
  function normAlbum(m) {
    return JSON.stringify([(m && m.cats) || [], (m && m.title) || '', m && m.pinned ? 1 : 0, m && m.hidden ? 1 : 0]);
  }
  function normAlbumOf(map, prefix) {
    const out = [];
    Object.keys(map || {}).forEach(function (k) {
      if (prefix && k.indexOf(prefix) !== 0) return;
      out.push([k, normAlbum(map[k])]);
    });
    out.sort();
    return JSON.stringify(out);
  }

  /* 把快照灌进本地缓存（界面全读缓存，改这里就够了）。
     专辑整理按当前库整段替换：库里删掉的条目（取消归类）本地也要跟着消失。 */
  function applyMeta(data) {
    if (!data || data.empty) return false;
    let touched = false;
    if (data.catsManual !== undefined && activeId) {
      const manualKey = 'catsManual:' + activeId;
      const manual = !!FM.store.read(manualKey, false);
      const incoming = !!data.catsManual;
      if (incoming !== manual) {
        FM.store.write(manualKey, incoming);
        FM.store.touch(manualKey);
        touched = true;
      }
    }
    if (Array.isArray(data.cats) && Number(data.v) >= 2 && activeId) {
      if (normCats(FM.db.catsFor(activeId)) !== normCats(data.cats)) {
        FM.db.setCatsFor(activeId, data.cats);
        FM.store.touch('cats:' + activeId);
        touched = true;
      }
    }
    /* rootKey 还没定下来（服务端下发的库信息不带 path，本地又没有索引缓存）时，用快照里
       的 data.root 兜底：build() 随后会把 rootKey 设成 /api/scan 返回的同一个库路径。
       以前这里直接跳过整段 albumMeta，紧接着 build() 给新专辑补归类时把服务端的
       pinned / hidden / title 一起写成空值——置顶后重进一次就"还原"了。 */
    const metaMount = FM.lib.rootKey || String(data.root || '');
    if (data.albumMeta && typeof data.albumMeta === 'object' && metaMount) {
      /* 用本地库的 rootKey 做前缀，而不是服务端返回的 data.root 原串：
         两套路径字符串若归一化不一致（大小写 / 尾斜杠 / 分隔符），按 data.root 前缀匹配会
         整段重建，本地缓存里还可能留下两份键让 library 读到旧数据。这里把入站条目统一
         重新挂到本地 rootKey 下（album id 不变），彻底解耦两边的路径表示。 */
      const prefix = metaMount + '|';
      const metas = FM.db.albumMeta();
      const incoming = {};
      Object.keys(data.albumMeta).forEach(function (k) {
        const cut = k.indexOf('|');
        if (cut < 0) return;
        /* 入站条目是服务端快照（不含 root），重新挂到本地 rootKey 时把 root 也补上，
           否则 library.build() 用「meta.root === rootKey」判断归属会得到 false，
           重扫时把 cats/pinned/hidden/title 全清掉（restore() 用宽松判断才没暴露） */
        incoming[prefix + k.slice(cut + 1)] = Object.assign({ root: metaMount }, data.albumMeta[k]);
      });
      if (normAlbumOf(metas, prefix) !== normAlbumOf(incoming, prefix)) {
        Object.keys(metas).forEach(function (k) { if (k.indexOf(prefix) === 0) delete metas[k]; });
        Object.keys(incoming).forEach(function (k) { metas[k] = incoming[k]; });
        FM.db.setAlbumMeta(metas);
        FM.store.touch('albumMeta');
        /* 跨库搜索缓存里含有标题 / 隐藏状态，服务端快照变了要立刻失效 */
        if (FM.lib && FM.lib.invalidateSearch) FM.lib.invalidateSearch();
        touched = true;
      }
    }
    if (data.durations && typeof data.durations === 'object') {
      const durs = FM.db.durations();
      let ch = 0;
      Object.keys(data.durations).forEach(function (k) {
        const v = Number(data.durations[k]) || 0;
        if (v > 0 && durs[k] !== v) { durs[k] = v; ch++; }
      });
      if (ch) { FM.db.setDurations(durs); FM.store.touch('durations'); touched = true; }
    }
    /* 删除墓碑：别的端删掉的历史，本机缓存里不晚于删除时刻的记录跟着清掉
       （本机在删除之后重新听过、t 更新的记录保留） */
    if (data.progressDeleted && typeof data.progressDeleted === 'object') {
      const prog = FM.db.progress();
      let ch = 0;
      Object.keys(data.progressDeleted).forEach(function (k) {
        const dt = Number(data.progressDeleted[k]) || 0;
        /* 本地进度按「libId\u0001trackId」复合键存，服务端下发的是裸 trackId，换算到当前库 */
        const ck = activeId ? activeId + '\u0001' + k : k;
        const a = prog[ck];
        if (a && (Number(a.t) || 0) <= dt) { delete prog[ck]; ch++; }
        /* 顺手清掉同名裸键老数据 */
        if (prog[k] && (Number(prog[k].t) || 0) <= dt) { delete prog[k]; ch++; }
      });
      if (ch) {
        FM.db.setProgress(prog);
        FM.store.touch('progress');
        touched = true;
        try { if (FM.ui && FM.ui.refreshBarTime) FM.ui.refreshBarTime(); } catch (e) {}
      }
    }
    if (data.progress && typeof data.progress === 'object') {
      const prog = FM.db.progress();
      const pend = pendingProgressFor(activeId);
      let ch = 0;
      Object.keys(data.progress).forEach(function (k) {
        const b = data.progress[k];
        if (!b) return;
        /* 本机还有没发出去的删除墓碑：别把服务端还没处理掉的旧进度灌回来 */
        for (let i = 0; i < pend.length; i++) {
          const q = pend[i][k];
          if (q && q.del && (Number(q.t) || 0) >= (Number(b.t) || 0)) return;
        }
        /* 服务端下发裸 trackId，落到当前库的复合键；裸键老数据（若有）并进来并迁走 */
        const ck = activeId ? activeId + '\u0001' + k : k;
        const legacy = ck !== k ? prog[k] : null;
        let a = prog[ck];
        if (legacy && (!a || (Number(legacy.t) || 0) > (Number(a.t) || 0))) { prog[ck] = legacy; a = legacy; ch++; }
        if (ck !== k && legacy) { delete prog[k]; ch++; }
        if (!a || (Number(b.t) || 0) > (Number(a.t) || 0)) { prog[ck] = b; ch++; }
      });
      if (ch) {
        FM.db.setProgress(prog);
        FM.store.touch('progress');
        touched = true;
        /* 进度是启动之后才到货的（本地缓存没这份、服务端快照里才有）：底栏首帧
           已经画成 0:00 了，这里补画一次。只动时间那一块，不碰封面/标题 */
        try { if (FM.ui && FM.ui.refreshBarTime) FM.ui.refreshBarTime(); } catch (e) {}
      }
    }
    /* 目录分类黑名单：以前只在本地，别的端删掉的自动分类会在这儿重新长回来。
       取并集（本地刚删的还没推出去时不能被服务端那份盖掉），不触发重绘 */
    if (Array.isArray(data.dirCatDropped) && activeId) {
      const k = 'dirCatDropped:' + activeId;
      const mine = FM.store.read(k, []);
      const set = new Set(Array.isArray(mine) ? mine : []);
      let ch = false;
      data.dirCatDropped.forEach(function (n) { if (n && !set.has(n)) { set.add(n); ch = true; } });
      if (ch) { FM.store.write(k, Array.from(set).slice(-200)); FM.store.touch(k); }
    }
    /* 上次收听那一集：服务端按用户记着，换设备 / 重装后能带回来。
       只在本机这个库没有记录时才采用，免得把刚切的一集盖回旧的；
       新用户服务端是空的，这里什么都不做，底栏也就不会凭空出现。
       注意 progress 不参与这个判断：它是库属性，别人听过的也在里面 */
    if (data.lastTrack !== undefined && activeId) {
      const st = FM.db.state();
      const map = Object.assign({}, st.lastTracks);
      if (!data.lastTrack) {
        /* 别的端清空了队列，上次收听也一起清了：本地跟着清，别再恢复底栏 */
        if (map[activeId]) {
          delete map[activeId];
          const next = Object.assign({}, st, { lastTracks: map });
          if (next.lastTrackId && !Object.keys(map).length) delete next.lastTrackId;
          FM.db.setState(next);
          FM.store.touch('state');
        }
      } else if (!map[activeId]) {
        const next = Object.assign({}, st, { lastTrackId: data.lastTrack, lastTracks: map });
        map[activeId] = data.lastTrack;
        FM.db.setState(next);
        FM.store.touch('state');
      }
    }
    /* 当前播放队列：服务端 / 桌面下发后交给播放内核还原（不自动播放），并缓存一份 */
    if (data.queue && typeof data.queue === 'object' && activeId) {
      const q = {
        tracks: Array.isArray(data.queue.tracks) ? data.queue.tracks : [],
        position: Number(data.queue.position) || 0
      };
      FM.store.write('queue:' + activeId, q);
      FM.store.touch('queue:' + activeId);
      try {
        if (FM.player && FM.player.restoreQueue) FM.player.restoreQueue(q);
      } catch (e) { console.warn('[queue] 恢复失败', e); }
    }
    /* 账号级偏好：写回本地缓存并驱动播放内核 / 界面 */
    if (data.prefs && typeof data.prefs === 'object') applyPrefs(data.prefs);
    return touched;
  }

  async function pullMeta() {
    const ch = metaChannel();
    if (ch === 'local') return false;
    const wantId = activeId;
    let data = null;
    try {
      if (ch === 'ipc') {
        /* 老版本 preload 没有 meta：别把桌面端搞崩，退回只读文件快照 */
        if (!window.fmNative.meta) return false;
        data = await window.fmNative.meta(activeId);
      } else {
        const r = await apiFetch('/api/meta', { cache: 'no-store' });
        if (!r.ok) return false;
        data = await r.json();
      }
    } catch (e) { return false; }
    /* 拉取期间切了库：这份快照属于旧库，不能写进新库的本地缓存 */
    if (activeId !== wantId) return false;
    return applyMeta(data);
  }

  function mergePatch(base, add) {
    if (!add) return base;
    if (add.cats) base.cats = add.cats;
    if (add.catsDeleted) {
      const cur = base.catsDeleted || (base.catsDeleted = []);
      add.catsDeleted.forEach(function (id) { if (id && cur.indexOf(id) < 0) cur.push(id); });
    }
    if (add.albumMeta) Object.assign(base.albumMeta || (base.albumMeta = {}), add.albumMeta);
    if (add.progress) Object.assign(base.progress || (base.progress = {}), add.progress);
    if (add.durations) Object.assign(base.durations || (base.durations = {}), add.durations);
    /* 目录分类黑名单是整份名单，后推的覆盖先推的（都是本地当前完整列表） */
    if (add.dirCatDropped) base.dirCatDropped = add.dirCatDropped;
    if (add.catsManual !== undefined) base.catsManual = add.catsManual;
    /* 上次收听那一集：按用户存（服务端 settings），不跟库共享。
       空串是有效值（清空队列时用来把服务端那条也清掉），不能用真值判断 */
    if (add.lastTrack !== undefined) base.lastTrack = add.lastTrack;
    /* 当前队列整份覆盖（永远推本地完整队列）；偏好按字段合并 */
    if (add.queue) base.queue = add.queue;
    if (add.prefs) base.prefs = Object.assign(base.prefs || {}, add.prefs);
    return base;
  }

  /* 账号级偏好：这些字段跟人走（换设备一致），音量 / 睡眠定时是设备级不在此列 */
  const PREFS_KEYS = ['rate', 'loop', 'autoRewind', 'sortDesc', 'showHidden'];
  function pickPrefs(src) {
    const out = {};
    if (!src || typeof src !== 'object') return out;
    PREFS_KEYS.forEach(function (k) {
      if (src[k] !== undefined && src[k] !== null) out[k] = src[k];
    });
    return out;
  }
  /* 队列 / 偏好的本机缓存：纯本地目录模式是唯一来源，服务端模式是离线兜底 */
  function queueCache() {
    if (!activeId) return null;
    const v = FM.store.read('queue:' + activeId, null);
    return (v && typeof v === 'object' && Array.isArray(v.tracks)) ? v : null;
  }
  function prefsCache() {
    const v = FM.store.read('prefs', null);
    return (v && typeof v === 'object' && !Array.isArray(v)) ? v : null;
  }
  /* 服务端 / 桌面下发的偏好是权威：写回本地 state（缓存），再让播放内核与界面跟上 */
  function applyPrefs(prefs) {
    const picked = pickPrefs(prefs);
    if (!Object.keys(picked).length) return;
    FM.store.write('prefs', Object.assign({}, prefsCache() || {}, picked));
    FM.store.touch('prefs');
    const next = Object.assign({}, FM.db.state());
    let ch = false;
    Object.keys(picked).forEach(function (k) {
      if (next[k] === picked[k]) return;
      next[k] = picked[k]; ch = true;
    });
    if (!ch) return;
    FM.db.setState(next);
    FM.store.touch('state');
    try { if (FM.player && FM.player.applyPrefs) FM.player.applyPrefs(picked); } catch (e) {}
    try { if (FM.ui && FM.ui.applyPrefs) FM.ui.applyPrefs(); } catch (e) {}
  }

  /* 清空队列时连「上次收听」一起清：否则下次启动 restoreLast 会把整张专辑
     又塞回队列，用户会觉得清空没生效 */
  function clearLastTrack() {
    const st = FM.db.state();
    const next = Object.assign({}, st);
    delete next.lastTrackId;
    if (activeId && next.lastTracks) {
      const map = Object.assign({}, next.lastTracks);
      delete map[activeId];
      next.lastTracks = map;
    }
    FM.db.setState(next);
    FM.store.touch('state');
    pushMeta({ lastTrack: '' });
  }

  /* 增量写回：本地缓存先改（乐观 UI），这里只负责把变化推给数据库 */
  function pushMeta(patch) {
    if (!patch || !activeId) return false;
    if (metaChannel() === 'local') {
      /* 纯网页「选本地目录」模式没有数据库：队列 / 偏好只能留在本机。
         store 的命名空间按账号隔离（fm:v1:<uid>:*），不会串到别的账号 */
      if (patch.queue) {
        FM.store.write('queue:' + activeId, patch.queue);
        FM.store.touch('queue:' + activeId);
      }
      if (patch.prefs) {
        const cur = FM.store.read('prefs', {});
        FM.store.write('prefs', Object.assign(cur && typeof cur === 'object' ? cur : {}, patch.prefs));
        FM.store.touch('prefs');
      }
      return false;
    }
    /* 队列里如果还是另一个库的改动，先存成那个库的待发，别往它身上并——
       否则切库后在新库做的分类会被以旧库的 libId 写进旧库 */
    if (metaQueue && metaQueue.libId !== activeId) {
      pendingSave(metaQueue.libId, metaQueue);
      metaQueue = null;
      metaRetry = 0;
    }
    /* 这个库之前有没发出去的改动：一起带上补发。
       mergePatch 会就地改 base，pending 那份是 store 缓存对象，先克隆再合 */
    const stale = pendingAll()[activeId];
    const merged = stale ? mergePatch(clonePatch(stale), patch) : patch;
    metaQueue = mergePatch(metaQueue || { libId: activeId }, merged);
    clearTimeout(metaTimer);
    metaTimer = setTimeout(flushMeta, META_DEBOUNCE);
    return true;
  }

  /* 把当前库没发出去的改动立刻补发一次（启动、回前台、切库后调）。
     返回 Promise：调用方要"先补发再拉快照"时必须能等它。 */
  function flushPending() {
    if (metaChannel() === 'local') return Promise.resolve(false);
    /* 内存队列可能属于切走前的旧库：先落成那个库的待发，别挡住当前库补发 */
    if (metaQueue && metaQueue.libId !== activeId) {
      pendingSave(metaQueue.libId, metaQueue);
      metaQueue = null;
      metaRetry = 0;
    }
    if (!activeId || metaSending || metaQueue) return Promise.resolve(false);
    const patch = pendingAll()[activeId];
    if (!patch) return Promise.resolve(false);
    metaQueue = mergePatch({ libId: activeId }, clonePatch(patch));
    clearTimeout(metaTimer);
    return flushMeta();
  }

  /* 数据库每包最多收 500 条（db.js 的 META_LIMIT），超出的会被静默截断：
     大库第一次落库要拆包，否则只有前 500 个专辑的归类能存下来，重开就丢。
     进度 / 时长同理：一次清空历史可能带上千条删除墓碑，不拆包只删前 500 条，
     剩下的下次拉快照又「复活」。三类 map 各自按批切，合并进同一轮分批发送。 */
  const META_BATCH = 400;
  function chunkMap(map, size) {
    if (!map) return [];
    const keys = Object.keys(map);
    if (keys.length <= size) return [map];
    const out = [];
    for (let i = 0; i < keys.length; i += size) {
      const one = {};
      keys.slice(i, i + size).forEach(function (k) { one[k] = map[k]; });
      out.push(one);
    }
    return out;
  }
  function splitPatch(patch) {
    const albumChunks = chunkMap(patch.albumMeta, META_BATCH);
    const progChunks = chunkMap(patch.progress, META_BATCH);
    const durChunks = chunkMap(patch.durations, META_BATCH);
    const n = Math.max(albumChunks.length, progChunks.length, durChunks.length, 1);
    const out = [];
    for (let i = 0; i < n; i++) {
      const one = { libId: patch.libId };
      /* 分类 / 队列 / 偏好等标量字段只在第一批带，后面各批只负责 map 分片 */
      if (i === 0) {
        if (patch.cats) one.cats = patch.cats;
        if (patch.catsDeleted) one.catsDeleted = patch.catsDeleted;
        if (patch.dirCatDropped) one.dirCatDropped = patch.dirCatDropped;
        if (patch.catsManual !== undefined) one.catsManual = patch.catsManual;
        if (patch.lastTrack !== undefined) one.lastTrack = patch.lastTrack;
        if (patch.queue) one.queue = patch.queue;
        if (patch.prefs) one.prefs = patch.prefs;
      }
      if (albumChunks[i]) one.albumMeta = albumChunks[i];
      if (progChunks[i]) one.progress = progChunks[i];
      if (durChunks[i]) one.durations = durChunks[i];
      out.push(one);
    }
    return out;
  }

  async function flushMeta() {
    if (!metaQueue) return false;
    /* 上一发还在飞：稍后再发，别把这一批直接丢掉 */
    if (metaSending) {
      clearTimeout(metaTimer);
      metaTimer = setTimeout(flushMeta, 300);
      return false;
    }
    const patch = metaQueue;
    metaQueue = null;
    metaSending = true;
    let ok = true;
    try {
      const ch = metaChannel();
      const parts = splitPatch(patch);
      const t0 = Date.now();       // 节流窗口起点（见下面的 12 批 / 秒）
      for (let i = 0; i < parts.length; i++) {
        const one = parts[i];
        let sent = false;
        if (ch === 'ipc') {
          sent = !!(await window.fmNative.metaPatch(one.libId, one));
        } else if (ch === 'http') {
          const r = await apiFetch('/api/meta', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(one)
          });
          /* 响应体必须读掉：不消费的话这条连接一直占着，进度每 10 秒一条，很快把同域 6 条连接占满 */
          try { await r.text(); } catch (e) {}
          sent = r.ok;
        }
        if (!sent) { ok = false; break; }
        /* 拆包节流：服务端给 meta 写入的额度是「1 秒 20 次」，这里按每秒 12 批自限。
           小批量只等基础间隔不被拖慢，大批量则在第 12、24… 批把这一秒补齐，绝不撞限额 */
        if (parts.length > 1 && i < parts.length - 1) {
          let wait = 60;
          if ((i + 1) % 12 === 0) wait = Math.max(wait, 1000 - (Date.now() - t0));
          await new Promise(function (res) { setTimeout(res, wait); });
        }
      }
    } catch (e) { ok = false; }
    metaSending = false;
    if (ok) {
      metaRetry = 0;
      /* 这一批进了库，这个库的待发队列可以清掉（发出去的本来就是它 + 队列合并后的内容） */
      pendingDrop(patch.libId);
      /* 分批期间可能又攒了新改动：补排一次，别等下一次用户操作 */
      if (metaQueue) { clearTimeout(metaTimer); metaTimer = setTimeout(flushMeta, 200); }
      return true;
    }
    /* 失败重排一次；再失败就进待发队列，等联网后补发（以前是直接丢弃，
       下次 pullMeta 又拿服务端旧值覆盖本地，断网期间的整理等于白做） */
    if (metaRetry < 1) {
      metaRetry++;
      /* 队列已被另一个库占用时，本次失败的直接进它自己的待发队列，不能混并 */
      if (metaQueue && metaQueue.libId !== patch.libId) pendingSave(patch.libId, patch);
      else metaQueue = mergePatch(patch, metaQueue);
      clearTimeout(metaTimer);
      metaTimer = setTimeout(flushMeta, 2000);
    } else {
      metaRetry = 0;
      pendingSave(patch.libId, patch);
      console.warn('[meta] 写入失败，已排入待发队列');
      /* 进度也走这个通道：只含进度时别报成「整理」，免得用户误以为分类丢了 */
      try {
        if (FM.ui && FM.ui.toast) {
          const onlyProgress = !patch.cats && !patch.albumMeta && !patch.catsDeleted;
          FM.ui.toast(onlyProgress ? '播放进度没保存上，联网后会自动补发' : '整理没保存上，联网后会自动补发', 'warn');
        }
      } catch (e) {}
    }
    return false;
  }

  /* 进度上报：仍然每 10 秒一次，只是改走 meta 的增量通道 */
  function pushProgress(rec) {
    if (!rec || !rec.id) return false;
    const one = {};
    one[rec.id] = { p: rec.p, d: rec.d, t: rec.t, done: !!rec.done };
    return pushMeta({ progress: one });
  }

  /* 别的库的进度墓碑上报：本地已经改好，这里把它挂到「那个库」的待发队列。
     进那个库时 switchLib 会先 flushPending 补发；期间该库的 applyMeta 会用 pendingProgressFor
     挡住旧值回灌，所以删除不会在下次进库时「复活」。活动库 / 未知库走普通 pushMeta。 */
  function syncProgressLib(libId, progressMap) {
    if (!libId || !progressMap) return false;
    if (!activeId || libId === activeId) return pushMeta({ progress: progressMap });
    pendingSave(libId, { libId: libId, progress: progressMap });
    return true;
  }

  /* ── 收听时长统计的客户端桥接：desktop→IPC、server→HTTP、local→state 降级 ── */
  function localListenStore() {
    const st = FM.db.state();
    if (!st.listen) st.listen = {};
    return st.listen;
  }
  /* 统一返回契约：四个方法一律 { ok, ... }。统计引擎靠 ok 判断能否扣减未落库余额，
     失败时必须显式 ok:false（不能抛、更不能返回假成功），否则那段收听秒数会被静默丢掉。 */
  async function listenAdd(day, deltaSecs, hour, catId) {
    if (metaChannel() === 'local') {
      if (deltaSecs <= 0) return { ok: true, local: true };
      try {
        const L = localListenStore();
        const row = L[day] || { secs: 0, byHour: new Array(24).fill(0), byCat: {} };
        row.secs = (row.secs || 0) + deltaSecs;
        row.byHour[hour] = (row.byHour[hour] || 0) + deltaSecs;
        const cat = catId ? String(catId) : '__none__';
        row.byCat[cat] = (row.byCat[cat] || 0) + deltaSecs;
        L[day] = row;
        const st = FM.db.state(); st.listen = L; FM.db.setState(st); FM.store.touch('state');
        return { ok: true, local: true };
      } catch (e) { return { ok: false }; }
    }
    if (DESKTOP_FS) {
      try { const r = await window.fmNative.listenAdd(day, deltaSecs, hour, catId); return r || { ok: false }; }
      catch (e) { return { ok: false }; }
    }
    try {
      const r = await apiFetch('/api/listen/add', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ day: day, deltaSecs: deltaSecs, hour: hour, catId: catId })
      });
      if (!r.ok) return { ok: false };       /* 429 / 5xx：保留余额等重试 */
      const j = await r.json();
      return { ok: !j || j.ok !== false };
    } catch (e) { return { ok: false }; }
  }
  async function listenQuery(fromDay, toDay) {
    if (metaChannel() === 'local') {
      try {
        const L = localListenStore();
        const rows = [];
        Object.keys(L).forEach(function (d) {
          if (d >= (fromDay || '0000-01-01') && d <= (toDay || '9999-12-31')) {
            const r = L[d];
            rows.push({ day: d, secs: r.secs || 0, byHour: r.byHour || new Array(24).fill(0), byCat: r.byCat || {} });
          }
        });
        rows.sort(function (a, b) { return a.day < b.day ? -1 : 1; });
        return { ok: true, rows: rows };
      } catch (e) { return { ok: false, rows: [] }; }
    }
    if (DESKTOP_FS) {
      try { const r = await window.fmNative.listenQuery(fromDay, toDay); return r || { ok: false, rows: [] }; }
      catch (e) { return { ok: false, rows: [] }; }
    }
    try {
      const r = await apiFetch('/api/listen/query?from=' + encodeURIComponent(fromDay) + '&to=' + encodeURIComponent(toDay), { cache: 'no-store' });
      if (!r.ok) return { ok: false, rows: [] };
      const j = await r.json();
      return { ok: !j || j.ok !== false, rows: (j && j.rows) || [] };
    } catch (e) { return { ok: false, rows: [] }; }
  }
  /* 专辑 Top5 榜：与 listenAdd 同一套三通道。local 降级写在 state.listenAlbum（键 'libRoot|albumId'），
     纯本地网页拿不到「库 id → 目录键」的稳定映射，榜单直接按 albumId 合并全部记录。 */
  function localAlbumStore() {
    const st = FM.db.state();
    if (!st.listenAlbum) st.listenAlbum = {};
    return st.listenAlbum;
  }
  async function listenAlbumAdd(items) {
    if (!Array.isArray(items) || !items.length) return { ok: true, count: 0 };
    if (metaChannel() === 'local') {
      if (!FM.db || !FM.db.state) return { ok: false, count: 0 };
      try {
        const L = localAlbumStore();
        let n = 0;
        items.forEach(function (it) {
          if (!it || !it.albumId) return;
          const s = Number(it.deltaSecs);
          if (!(s > 0)) return;
          const root = String(it.libRoot || '');
          const k = root + '|' + it.albumId;
          const row = L[k] || { libRoot: root, libId: '', albumId: String(it.albumId), title: '', secs: 0 };
          row.secs = (Number(row.secs) || 0) + s;
          if (it.libId) row.libId = String(it.libId);
          if (it.title) row.title = String(it.title).slice(0, 80);
          L[k] = row;
          n++;
        });
        const st = FM.db.state(); st.listenAlbum = L; FM.db.setState(st); FM.store.touch('state');
        return { ok: true, count: n, local: true };
      } catch (e) { return { ok: false, count: 0 }; }
    }
    if (DESKTOP_FS) {
      try { const r = await window.fmNative.listenAlbumAdd(items); return r || { ok: false, count: 0 }; }
      catch (e) { return { ok: false, count: 0 }; }
    }
    try {
      const r = await apiFetch('/api/listen/album/add', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ items: items })
      });
      if (!r.ok) return { ok: false, count: 0 };      /* 429 / 5xx：保留余额等重试 */
      const j = await r.json();
      return { ok: !j || j.ok !== false, count: (j && j.count) || 0 };
    } catch (e) { return { ok: false, count: 0 }; }
  }
  async function listenAlbumTop(libId, limit) {
    const n = Math.max(1, Math.min(20, Math.floor(Number(limit)) || 5));
    if (metaChannel() === 'local') {
      if (!FM.db || !FM.db.state) return { ok: false, rows: [] };
      try {
        const L = localAlbumStore();
        /* 纯本地网页拿不到「库 id → 绝对路径」的映射，但写入时用的正是 FM.lib.rootKey，
           所以「当前库」按它过滤；拿不到根键时退化成全库，宁可范围宽也别显示成空榜 */
        const scopeRoot = (libId && FM.lib) ? String(FM.lib.rootKey || '') : '';
        const map = {};
        Object.keys(L).forEach(function (k) {
          const r = L[k];
          if (!r || !r.albumId) return;
          if (scopeRoot && String(r.libRoot || '') !== scopeRoot) return;
          const m = map[r.albumId] || { albumId: r.albumId, libRoot: r.libRoot || '', title: '', secs: 0 };
          m.secs += Number(r.secs) || 0;
          if (r.title) m.title = r.title;
          map[r.albumId] = m;
        });
        const rows = Object.keys(map).map(function (k) { return map[k]; })
          .sort(function (a, b) { return b.secs - a.secs; }).slice(0, n);
        return { ok: true, rows: rows };
      } catch (e) { return { ok: false, rows: [] }; }
    }
    if (DESKTOP_FS) {
      try { const r = await window.fmNative.listenAlbumTop(libId || null, n); return r || { ok: false, rows: [] }; }
      catch (e) { return { ok: false, rows: [] }; }
    }
    try {
      const q = '/api/listen/album/top?limit=' + n + (libId ? '&libId=' + encodeURIComponent(libId) : '');
      /* 全库查询必须显式把 x-fm-lib 置空：apiFetch 会自动补上当前库 id，
         服务端又把请求头当 libId 用，于是「全库」Tab 实际只统计当前库 */
      const r = await apiFetch(q, { cache: 'no-store', headers: { 'x-fm-lib': '' } });
      if (!r.ok) return { ok: false, rows: [] };
      const j = await r.json();
      return { ok: !j || j.ok !== false, rows: (j && j.rows) || [] };
    } catch (e) { return { ok: false, rows: [] }; }
  }
  /* ── 收藏：跟用户绑定，存数据库 ──
     桌面端走 IPC（本机 fm.db），服务端/远程走 /api/favs，网页本地库退回 localStorage。
     每个库一份，localStorage 里按 favs:<libId> / favTracks:<libId> 镜像一份缓存：
     跨库只读快照（library.js）、「我的收藏」聚合都靠这份同步读。 */
  function localFavs(id) {
    const a = FM.store.read('favs:' + id, []);
    const t = FM.store.read('favTracks:' + id, []);
    return {
      albums: new Set((Array.isArray(a) ? a : []).map(String)),
      tracks: new Set((Array.isArray(t) ? t : []).map(String))
    };
  }
  function sameFavList(cur, next) {
    if (!Array.isArray(cur) || cur.length !== next.length) return false;
    for (let i = 0; i < cur.length; i++) if (String(cur[i]) !== String(next[i])) return false;
    return true;
  }
  function mirrorFavs(id, albums, tracks) {
    try {
      const a = Array.from(albums || []);
      const t = Array.from(tracks || []);
      const sameA = sameFavList(FM.store.read('favs:' + id, []), a);
      const sameT = sameFavList(FM.store.read('favTracks:' + id, []), t);
      if (sameA && sameT) return;
      if (!sameA) {
        FM.store.write('favs:' + id, a);
        if (FM.store.touch) FM.store.touch('favs:' + id);
      }
      if (!sameT) {
        FM.store.write('favTracks:' + id, t);
        if (FM.store.touch) FM.store.touch('favTracks:' + id);
      }
    } catch (e) {}
  }
  async function fetchLibFavs(id) {
    const albums = new Set();
    const tracks = new Set();
    if (DESKTOP_FS) {
      (await window.fmNative.favs(id) || []).forEach(x => albums.add(String(x)));
      /* 旧版 preload 没有 favTracks：别让曲目收藏把专辑收藏一起带崩 */
      if (window.fmNative.favTracks) {
        (await window.fmNative.favTracks(id) || []).forEach(x => tracks.add(String(x)));
      }
    } else if (serverMode) {
      const r = await apiFetch('/api/favs?libId=' + encodeURIComponent(id), { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const d = await r.json();
      (d.ids || []).forEach(x => albums.add(String(x)));
      (d.trackIds || []).forEach(x => tracks.add(String(x)));
    } else {
      const v = FM.store.read('favs:' + id, []);
      (Array.isArray(v) ? v : []).forEach(x => albums.add(String(x)));
      const tv = FM.store.read('favTracks:' + id, []);
      (Array.isArray(tv) ? tv : []).forEach(x => tracks.add(String(x)));
    }
    return { albums: albums, tracks: tracks };
  }
  async function loadFavs(libId) {
    const id = libId || activeId;
    if (!id) { favSet = new Set(); trackFavSet = new Set(); favLibId = ''; return favSet; }
    try {
      const d = await fetchLibFavs(id);
      favSet = d.albums;
      trackFavSet = d.tracks;
      favLibId = id;
      mirrorFavs(id, favSet, trackFavSet);
      return favSet;
    } catch (e) {
      console.warn('[favs] 读取失败', e);
      /* 拉失败不清空：弱网下别让收藏看起来“丢了”；但换库失败不能留着上一个库的 */
      if (favLibId !== id) { favSet = new Set(); trackFavSet = new Set(); favLibId = ''; }
      return favSet;
    }
  }

  /* 其它库的收藏也拉一份进本地镜像：浏览别的库时心形标记、「我的收藏」里的跨库专辑都靠它。
     只读不碰活动库的 favSet；返回是否有变化，供界面决定是否重绘。 */
  let otherFavsJob = null;
  const favWriteGen = Object.create(null);
  function refreshOtherLibFavs() {
    if (otherFavsJob) return otherFavsJob;
    const ids = libs.filter(function (l) { return l.id !== activeId && !l.missing; }).map(function (l) { return l.id; });
    if (!ids.length) return Promise.resolve(false);
    otherFavsJob = (async function () {
      let changed = false;
      const sig = function (s) {
        return JSON.stringify(Array.from(s.albums).sort()) + '|' + JSON.stringify(Array.from(s.tracks).sort());
      };
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i];
        const gen = favWriteGen[id] || 0;
        const before = localFavs(id);
        try {
          const d = await fetchLibFavs(id);
          /* 拉取期间这个库发生了收藏写入：以本地乐观镜像为准，别用旧的服务端结果盖掉 */
          if ((favWriteGen[id] || 0) !== gen) continue;
          if (sig(before) !== sig(d)) changed = true;
          mirrorFavs(id, d.albums, d.tracks);
        } catch (e) { /* 单个库失败不影响其它库 */ }
      }
      return changed;
    })().finally(function () { otherFavsJob = null; });
    return otherFavsJob;
  }

  /* 活动库的 favSet 以加载成功为准；如果 loadFavs 之前失败过（favLibId 未对上），
     基准退回本地镜像，避免用空集合覆盖掉镜像里原有的收藏 */
  function favBefore(id, isActive) {
    if (isActive && favLibId === id) {
      return { albums: new Set(favSet), tracks: new Set(trackFavSet) };
    }
    const local = localFavs(id);
    if (isActive) {
      favSet = new Set(local.albums);
      trackFavSet = new Set(local.tracks);
    }
    return local;
  }

  async function setFav(albumId, on, libId) {
    const id = libId || activeId, a = String(albumId || '');
    if (!id || !a) return false;
    const next = !!on;
    const isActive = id === activeId;
    const before = favBefore(id, isActive);
    const albumsNow = new Set(before.albums);
    if (next) albumsNow.add(a); else albumsNow.delete(a);
    if (isActive) { if (next) favSet.add(a); else favSet.delete(a); }
    favWriteGen[id] = (favWriteGen[id] || 0) + 1;
    mirrorFavs(id, albumsNow, before.tracks);
    try {
      if (DESKTOP_FS) {
        const ok = await window.fmNative.setFav(id, a, next);
        if (ok === false) throw new Error('写入失败');
      } else if (serverMode) {
        const r = await apiFetch('/api/favs', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ libId: id, albumId: a, fav: next })
        });
        const txt = await r.text();
        if (!r.ok) throw new Error(txt || 'HTTP ' + r.status);
      }
      return true;
    } catch (e) {
      if (isActive) { if (next) favSet.delete(a); else favSet.add(a); }
      mirrorFavs(id, before.albums, before.tracks);
      console.warn('[favs] 写入失败', e);
      return false;
    }
  }

  async function setFavTrack(trackId, on, libId) {
    const id = libId || activeId, t = String(trackId || '');
    if (!id || !t) return false;
    const next = !!on;
    const isActive = id === activeId;
    const before = favBefore(id, isActive);
    const tracksNow = new Set(before.tracks);
    if (next) tracksNow.add(t); else tracksNow.delete(t);
    if (isActive) { if (next) trackFavSet.add(t); else trackFavSet.delete(t); }
    favWriteGen[id] = (favWriteGen[id] || 0) + 1;
    mirrorFavs(id, before.albums, tracksNow);
    try {
      if (DESKTOP_FS) {
        const ok = await window.fmNative.setFavTrack(id, t, next);
        if (ok === false) throw new Error('写入失败');
      } else if (serverMode) {
        const r = await apiFetch('/api/favs', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ libId: id, trackId: t, fav: next })
        });
        const txt = await r.text();
        if (!r.ok) throw new Error(txt || 'HTTP ' + r.status);
      }
      return true;
    } catch (e) {
      if (isActive) { if (next) trackFavSet.delete(t); else trackFavSet.add(t); }
      mirrorFavs(id, before.albums, before.tracks);
      console.warn('[favs] 曲目收藏写入失败', e);
      return false;
    }
  }

  async function openLib(id) {
    if (!DESKTOP_FS) return false;
    try { return await window.fmNative.openLib(id || activeId); } catch (e) { return false; }
  }

  async function relocate(id) {
    if (!DESKTOP_FS) throw new Error('当前模式不支持重新定位');
    const v = await window.fmNative.relocate(id);
    if (!v) return null;
    const i = libs.findIndex(l => l.id === id);
    if (i >= 0) libs[i] = Object.assign({}, libs[i], v);
    syncActive();
    return v;
  }

  function adoptFiles(files) {
    fileMap = new Map();
    let top = '';
    files.forEach(function (f) {
      const p = (f.webkitRelativePath || f.name).replace(/\\/g, '/');
      const segs = p.split('/');
      if (!top) top = segs[0];
      const rel = segs.slice(1).join('/') || f.name;
      fileMap.set(rel, f);
    });
    const name = top || '临时目录';
    libs = [{ id: 'tmp', name: name, path: name, missing: false, temp: true }];
    activeId = 'tmp';
    syncActive();
    mode = 'files';
    granted = true;
    return activeLib;
  }

  async function grant() {
    if (DESKTOP_FS) return true;
    if (serverMode) return true;
    if (!rootHandle) return false;
    granted = await requestAccess(rootHandle);
    return granted;
  }

  /* ── 本地海报（与 cover-fetch.js 的 pickPosters 同口径；浏览器里不能 require）── */
  const POSTER_EXT = { jpg: 1, jpeg: 1, png: 1, webp: 1 };
  const POSTER_RANK = { poster: 1, folder: 2, cover: 3, movie: 4, thumb: 5 };
  const VIDEO_LIKE = /^(mp4|m4v|mov|webm|ogv|flv|mkv|avi|ts|m2ts|wmv|rmvb)$/i;
  /* 与 cover-fetch.js 的 pickPosters 同口径：返回目录海报 + 视频同名海报（键是视频相对路径） */
  function pickPosters(imgs, media) {
    const stemsByDir = new Map();
    const videosByDir = new Map();
    (media || []).forEach(function (m) {
      const rel = String((m && m.rel) || '');
      const cut = rel.lastIndexOf('/');
      if (cut <= 0) return;
      const ext = String((m && m.ext) || '').toLowerCase();
      if (!VIDEO_LIKE.test(ext)) return;
      const name = rel.slice(cut + 1);
      const dot = name.lastIndexOf('.');
      const stem = (dot > 0 ? name.slice(0, dot) : name).trim().toLowerCase();
      const dir = rel.slice(0, cut);
      let set = stemsByDir.get(dir);
      if (!set) { set = new Set(); stemsByDir.set(dir, set); }
      set.add(stem);
      let vmap = videosByDir.get(dir);
      if (!vmap) { vmap = new Map(); videosByDir.set(dir, vmap); }
      let arr = vmap.get(stem);
      if (!arr) { arr = []; vmap.set(stem, arr); }
      arr.push(rel);
    });
    const best = new Map();
    const trackBest = new Map();
    (imgs || []).forEach(function (it) {
      const rel = String((it && it.rel) || '');
      const cut = rel.lastIndexOf('/');
      if (cut <= 0) return;
      const dir = rel.slice(0, cut);
      if (!stemsByDir.has(dir)) return;
      const name = String((it && it.name) || rel.slice(cut + 1));
      const dot = name.lastIndexOf('.');
      const ext = (dot < 0 ? '' : name.slice(dot + 1)).toLowerCase();
      if (!POSTER_EXT[ext]) return;
      const base = (dot > 0 ? name.slice(0, dot) : name).trim().toLowerCase();
      const sameVideos = videosByDir.get(dir) && videosByDir.get(dir).get(base);
      if (sameVideos) {
        sameVideos.forEach(function (vrel) {
          const curT = trackBest.get(vrel);
          if (!curT || rel < curT) trackBest.set(vrel, rel);
        });
      }
      let rank = POSTER_RANK[base] || 0;
      if (!rank && stemsByDir.get(dir).has(base)) rank = 6;
      if (!rank) return;
      const cur = best.get(dir);
      if (!cur || rank < cur.rank || (rank === cur.rank && rel < cur.rel)) best.set(dir, { rank: rank, rel: rel });
    });
    const out = {};
    best.forEach(function (v, d) { out[d] = v.rel; });
    trackBest.forEach(function (rel, vrel) { out[vrel] = rel; });
    return out;
  }

  /* ── 扫描 ── */
  async function walkHandle(dir, prefix, depth, out, onProgress, imgs) {
    for await (const entry of dir.entries()) {
      const name = entry[0], handle = entry[1];
      if (SKIP.test(name)) continue;
      const rel = prefix ? prefix + '/' + name : name;
      if (handle.kind === 'directory') {
        if (depth < MAX_DEPTH) await walkHandle(handle, rel, depth + 1, out, onProgress, imgs);
      } else {
        const dot = name.lastIndexOf('.');
        const ext = dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
        if (!MEDIA[ext]) {
          if (imgs && POSTER_EXT[ext]) imgs.push({ rel: rel, name: name, ext: ext });
          continue;
        }
        out.push({ rel, name, ext, handle, depth, size: 0, mtime: 0 });
        if (onProgress && out.length % 80 === 0) onProgress({ phase: 'list', count: out.length });
      }
    }
  }

  async function walkFiles(files, onProgress, imgs) {
    const out = [];
    files.forEach(function (f) {
      const p = (f.webkitRelativePath || f.name).replace(/\\/g, '/');
      const segs = p.split('/');
      const rel = segs.slice(1).join('/') || f.name;
      const name = segs[segs.length - 1];
      const dot = name.lastIndexOf('.');
      const ext = dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
      if (!MEDIA[ext]) {
        if (imgs && POSTER_EXT[ext]) imgs.push({ rel: rel, name: name, ext: ext });
        return;
      }
      out.push({ rel, name, ext, depth: segs.length - 1, size: f.size, mtime: f.lastModified, file: f });
    });
    if (onProgress) onProgress({ phase: 'list', count: out.length });
    return out;
  }

  async function resolveSizes(items, onProgress) {
    const total = items.length;
    let cursor = 0, done = 0;
    const CONC = 12;
    async function worker() {
      while (cursor < total) {
        const item = items[cursor++];
        if (item.handle) {
          try {
            const f = await item.handle.getFile();
            item.size = f.size;
            item.mtime = f.lastModified;
          } catch (e) { item.size = 0; }
        }
        done++;
        if (onProgress && done % 60 === 0) onProgress({ phase: 'size', done, total });
      }
    }
    const workers = [];
    for (let i = 0; i < Math.min(CONC, total); i++) workers.push(worker());
    await Promise.all(workers);
    if (onProgress) onProgress({ phase: 'size', done: total, total });
  }

  /* opts.refresh=true 表示跳过服务端/主进程的扫描缓存，真的重扫一遍（只给「重新扫描」用） */
  async function scan(onProgress, opts) {
    if (!activeLib) throw new Error('尚未选择资源库');
    const libId = activeId;
    const refresh = !!(opts && opts.refresh);

    /* 服务器模式：目录在跑服务的那台机器上，问它要列表 */
    if (mode === 'server') {
      const res = await apiFetch('/api/scan' + (refresh ? '?refresh=1' : ''), { cache: 'no-store' });
      if (!res.ok) throw new Error(U.NET_FAIL);
      const data = await res.json();
      if (onProgress) onProgress({ phase: 'size', done: data.files.length, total: data.files.length });
      /* root 用服务端回的真实路径：albumMeta 的键是「<路径>|<专辑id>」，和桌面端要对得上。
         scannedAt 也要带上：它是「谁、什么时候扫的」那个时间戳，客户端拿它和服务端的
         /api/scan/at 比，不能换成客户端本地时间（两边时钟一歪就永远比不对） */
      /* 老服务端不返回这两个字段：留 undefined，别当成「明确的一层口径」，
         否则 build 会以为分组方式变了，把两层时代建的分类归属当成旧数据清掉。
         老服务端只给布尔 dirGroup 时认不出 auto，本地是 auto 就别被它的 false 冲掉 */
      const dirMode = (data.dirMode === undefined && data.dirGroup === undefined) ? undefined
        : (data.dirMode !== undefined ? normDirMode(data.dirMode)
          : (activeLib.dirMode === 'auto' ? 'auto' : normDirMode(data.dirGroup ? 'cat' : 'flat')));
      if (dirMode !== undefined) { activeLib.dirMode = dirMode; activeLib.dirGroup = dirMode !== 'flat'; }
      /* stale：服务端等满扫描等待上限还没扫完，先把上次的缓存给我们看，
         它那边还在后台接着扫，扫完落盘后 scannedAt 会变，下次能同步到。
         failed：后台那次已经失败（不是超时），界面要明确告诉用户「这是旧结果」。 */
      return {
        libId, rootName: data.rootName || activeLib.name, root: data.root || 'server', mode,
        files: data.files, posters: data.posters || {}, scannedAt: Number(data.scannedAt) || 0, dirMode,
        dirGroup: dirMode === undefined ? undefined : dirMode !== 'flat',
        stale: !!data.stale,
        failed: !!data.failed,
        error: data.error || ''
      };
    }

    /* 桌面模式：交给主进程读盘，速度更快且无授权问题 */
    if (mode === 'desktop') {
      if (onProgress) onProgress({ phase: 'list', count: 0 });
      const res = await window.fmNative.scan(refresh);
      if (onProgress) onProgress({ phase: 'size', done: res.files.length, total: res.files.length });
      /* 同上：老主进程/preload 没有这个字段时保留 undefined；只有布尔时别把本地的 auto 冲掉 */
      const dirMode = (res.dirMode === undefined && res.dirGroup === undefined) ? undefined
        : (res.dirMode !== undefined ? normDirMode(res.dirMode)
          : (activeLib.dirMode === 'auto' ? 'auto' : normDirMode(res.dirGroup ? 'cat' : 'flat')));
      if (dirMode !== undefined) { activeLib.dirMode = dirMode; activeLib.dirGroup = dirMode !== 'flat'; }
      return {
        libId, rootName: res.rootName || activeLib.name, root: res.root, mode,
        files: res.files, posters: res.posters || {}, scannedAt: Number(res.scannedAt) || 0, dirMode,
        dirGroup: dirMode === undefined ? undefined : dirMode !== 'flat',
        stale: !!res.stale
      };
    }

    let items;
    const imgs = [];
    if (mode === 'handle') {
      items = [];
      await walkHandle(rootHandle, '', 1, items, onProgress, imgs);
    } else {
      items = await walkFiles(Array.from(fileMap.values()), onProgress, imgs);
    }
    if (onProgress) onProgress({ phase: 'size', done: 0, total: items.length });
    await resolveSizes(items, onProgress);
    return {
      libId,
      rootName: activeLib.name,
      root: activeLib.path || activeLib.name,
      mode,
      dirMode: normDirMode(activeLib.dirMode),
      dirGroup: !!activeLib.dirGroup,
      files: items.map(function (it) {
        return { rel: it.rel, name: it.name, ext: it.ext, size: it.size, mtime: it.mtime, depth: it.depth };
      }),
      posters: pickPosters(imgs, items)
    };
  }

  /* 服务端扫描缓存的时间戳（只有一行 settings，很便宜）。
     手机端没有「重新扫描」入口，靠它判断主机上是不是有人扫过更新的结果 */
  async function scanStamp() {
    if (mode !== 'server') return 0;
    try {
      const res = await apiFetch('/api/scan/at', { cache: 'no-store' });
      if (!res.ok) return 0;
      const j = await res.json();
      return Number(j && j.scannedAt) || 0;
    } catch (e) { return 0; }
  }

  /* 网盘扫描进度（服务端模式）：/api/scan 是长请求，这里并发轮询进度。
     拿不到就返回 null，调用方静默降级，别让进度接口影响扫描本身。 */
  async function scanProgress(libId) {
    if (mode !== 'server') return null;
    try {
      const q = libId ? '?libId=' + encodeURIComponent(libId) : '';
      const res = await apiFetch('/api/scan/progress' + q, { cache: 'no-store' });
      if (!res.ok) return null;
      return await res.json();
    } catch (e) { return null; }
  }

  /* ── 取文件 ── */
  /* 桌面模式：直接给 fm:// 流式地址，由主进程按 Range 读盘，不整本读进内存 */
  function mediaUrl(rel) {
    return 'fm://app/__media/' + rel.split('/').map(encodeURIComponent).join('/');
  }

  function extOf(rel) {
    const s = String(rel || '');
    const dot = s.lastIndexOf('.');
    return dot < 0 ? '' : s.slice(dot + 1).toLowerCase();
  }

  /* 转码失败要能被界面区分开：带 code 的 Error
     （no-ffmpeg / ffmpeg-failed / bad-format / busy / no-encoder / aborted） */
  function tcError(code, message) {
    const e = new Error(message || '转换失败');
    e.code = code || 'ffmpeg-failed';
    return e;
  }

  /* ── 转码：Chromium 解不了的格式先转成 mp3 / mp4 再播 ──
     只有桌面本地库（IPC）和服务器模式（HTTP）能转，纯浏览器本地目录没有 ffmpeg。
     成功返回 { url, ext, cached }，不需要转码时返回 null。
     opts.signal 用来取消：用户切到别的集时，上一个文件就别再转了。 */
  let tcSeq = 0;

  /* 主进程（IPC）/ 服务端（HTTP）的 ffmpeg 转码：产物是带索引的真文件，播放器拿到的
     就是普通 mp3/mp4 地址，拖动、倍速、续播、时长探测全走通用逻辑。 */
  async function hostPrepare(rel, opts) {
    const signal = opts && opts.signal;
    if (mode === 'desktop' && window.fmNative && window.fmNative.prepare) {
      /* IPC 本身没法取消，只能带个 id 过去：切集时再发一条 cancel 让主进程停掉 ffmpeg */
      const id = 'tc' + (++tcSeq);
      const onAbort = function () {
        if (window.fmNative.cancelPrepare) window.fmNative.cancelPrepare(id);
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      let r;
      try {
        r = await window.fmNative.prepare(rel, id);
      } finally {
        if (signal) signal.removeEventListener('abort', onAbort);
      }
      if (signal && signal.aborted) throw tcError('aborted');
      if (!r) throw tcError('ffmpeg-failed');
      if (r.error) throw tcError(r.error, r.message);
      return r;
    }
    if (mode === 'server') {
      let res;
      try {
        res = await apiFetch('/api/prepare', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ rel: rel }),
          signal: signal
        });
      } catch (e) {
        /* fetch 的取消会抛 AbortError，统一换成带 code 的 tcError，上层不用关心细节 */
        if (e && e.name === 'AbortError') throw tcError('aborted');
        throw e;
      }
      if (!res.ok) {
        let txt = '';
        try { txt = (await res.text()).trim(); } catch (e) {}
        let structured = null;
        try { structured = JSON.parse(txt); } catch (e) {}
        const alistError = structured && structured.error;
        /* /api/prepare 的网盘取链失败是结构化错误；404 也可能表示扫描快照已过期。
           这类错误不能退到浏览器 WASM：Worker 仍要 fetch 同一条无 CORS 直链。 */
        if (alistError && alistError.code) {
          throw tcError('alist-failed', alistError.message || '网盘播放失败');
        }
        /* 501 = 服务器上没装 ffmpeg；429 = 切集太快被限流（一秒 5 次）。
           这两种都不是「文件坏了」，文案要分开，别让用户去查文件 */
        if (res.status === 429) throw tcError('busy', txt);
        throw tcError(res.status === 501 ? 'no-ffmpeg' : (/^(ffmpeg-failed|bad-format)$/.test(txt) ? txt : 'ffmpeg-failed'), txt);
      }
      const data = await res.json();
      /* <audio>/<video> 带不了请求头：桌面远程模式要靠票据挂在 query 上 */
      return { url: await signedUrl(data.url), ext: data.ext, cached: !!data.cached };
    }
    throw tcError('no-encoder');
  }

  /* 浏览器里解（目前只有 wma：WASM 解码 + MP3 编码 + MSE 边转边播，见 js/wma.js）。
     首块不到一秒就能出声，代价是 MSE 那套限制都得自己兜（配额、seek、时间轴）。 */
  async function clientPrepare(rel, opts) {
    const signal = opts && opts.signal;
    try {
      /* 先拿原始源：本地 Blob URL 没有 Content-Range，必须把 File 元信息传给 Worker。 */
      const source = await src(rel, { raw: true });
      return await FM.wma.ensure(rel, {
        source: source,
        version: source && source.version,
        signal: signal,
        onProgress: opts && opts.onProgress
      });
    } catch (e) {
      if (e && e.code === 'aborted') throw e;
      console.warn('[wma] 浏览器内转码失败：' + ((e && e.message) || e));
      throw tcError('client-tc-failed',
        '这个文件浏览器转不了（' + ((e && e.message) || '未知原因') + '）');
    }
  }

  async function prepare(rel, opts) {
    if (!FM.media.needsTranscode(extOf(rel))) return null;
    const signal = opts && opts.signal;
    if (signal && signal.aborted) throw tcError('aborted');

    const ext = extOf(rel);
    const clientOk = !!(FM.wma && FM.media.clientTranscode && FM.media.clientTranscode(ext));
    const isAlist = mode === 'server' && !!(activeLib && activeLib.type === 'alist');
    /* 网盘直链通常没有 ACAO。浏览器 Worker 的 fetch 会在重定向后被 CORS
       拦截，所以服务端转码失败时不能再退到客户端 WASM。 */
    const clientFallback = clientOk && !isAlist;
    const hostOk = (mode === 'desktop' && window.fmNative && window.fmNative.prepare) || mode === 'server';

    /* 优先 ffmpeg：原生编码比浏览器里跑 WASM 快一个数量级，产物还是带索引的真文件，
       拖动/续播/时长都不用特殊照顾。只有这台机器上没有 ffmpeg（或它压根转不动这个
       文件）时，才退到浏览器内解码 —— 纯浏览器目录（files / handle）没有 ffmpeg，
       直接从下面那条路走。 */
    if (hostOk) {
      try {
        return await hostPrepare(rel, opts);
      } catch (e) {
        const code = (e && e.code) || '';
        /* 取消 / 服务端忙 / 网盘取链失败：换条路重来一遍只会更糟，原样往上抛 */
        if (code === 'aborted' || code === 'busy' || code === 'alist-failed' || !clientFallback) throw e;
        console.warn('[wma] ffmpeg 这条路走不通（' + code + '：' + ((e && e.message) || e) +
          '），改用浏览器内 WASM：' + rel);
      }
    }
    if (clientFallback) return clientPrepare(rel, opts);
    /* 走到这里说明确实需要转码，但既没有 ffmpeg 也没有客户端方案。
       给个能指向出路的错误，别让它一路走到 <audio> 才报「播放失败」。 */
    throw tcError('no-encoder');
  }

  /* ── 时长：只读文件头，不转码（转码格式的曲目靠它拿时长）── */
  async function duration(rel) {
    try {
      if (mode === 'desktop' && window.fmNative && window.fmNative.probeDur) {
        return Number(await window.fmNative.probeDur(rel)) || 0;
      }
      if (mode === 'server') {
        const r = await apiFetch('/api/duration?rel=' + encodeURIComponent(rel), { cache: 'no-store' });
        if (!r.ok) return 0;
        const j = await r.json();
        return Number(j && j.d) || 0;
      }
    } catch (e) {}
    return 0;
  }

  async function src(rel, opts) {
    const isAlist = mode === 'server' && !!(activeLib && activeLib.type === 'alist');
    /* 需要转码的格式只在显式要求时才转：ui.js 的时长探测也会调 src()，
       默认转码会让「打开一张 wma 专辑」并发转几十集。
       网盘库也能转：服务端拿 AList 直链直接喂 ffmpeg（见 serve.js 的 /api/prepare），
       没有 ffmpeg 时再退到浏览器内 WASM。 */
    if (opts && opts.prepare) {
      const tc = await prepare(rel, { signal: opts.signal, onProgress: opts.onProgress });
      /* mse 标记要透传：MediaSource 的地址不能被元素二次 load，播放器得区别对待 */
      if (tc && tc.url) return { url: tc.url, revoke: null, transcoded: true, mse: !!tc.mse };
    }
    /* 安卓壳：已下载的曲目优先播本机 127.0.0.1 文件，不直连服务器、不耗流量。
       local 标记给播放器用：这个地址相对页面是跨源的，且小服务不返回 ACAO，
       播放时不能声明 crossorigin，否则浏览器按 CORS 校验直接拒掉。 */
    if (APP && FM.android && FM.android.downloaded && FM.android.downloaded(rel)) {
      const local = FM.android.localUrl ? FM.android.localUrl(rel) : '';
      if (local) return { url: local, revoke: null, local: true };
    }
    if (isAlist) {
      const ext = extOf(rel);
      /* 真正没有解码路径的格式（ape / wv）：点播前给结论，别发起直链。
         需要转码的（wma / flv）上面已经走完 prepare 了，走到这里说明本来是直链就能播的格式。 */
      if (FM.media && FM.media.unsupported(ext)) {
        const err = new Error('不支持的文件格式');
        err.code = 'unsupported';
        err.ext = ext;
        throw err;
      }
      const q = '/api/alist/raw?rel=' + encodeURIComponent(rel);
      return { url: await signedUrl(q, activeId, { scope: 'alist', rel: rel }), revoke: null, alist: true };
    }
    if (mode === 'server') return { url: await signedUrl('/api/media/' + rel.split('/').map(encodeURIComponent).join('/')), revoke: null };
    if (mode === 'desktop') return { url: mediaUrl(rel), revoke: null };
    const file = await getFile(rel);
    const url = URL.createObjectURL(file);
    return {
      url: url,
      size: Number(file.size) || 0,
      version: String(Number(file.size) || 0) + '|' + String(Number(file.lastModified) || 0),
      revoke: function () { URL.revokeObjectURL(url); }
    };
  }

  async function getFile(rel) {
    if (mode === 'files') {
      const f = fileMap.get(rel);
      if (!f) throw new Error('文件已不在目录中：' + rel);
      return f;
    }
    if (!rootHandle) throw new Error('资源库未授权');
    if (!granted) {
      const ok = await grant();
      if (!ok) throw new Error('目录授权已失效，请重新添加这个资源库');
    }
    const segs = rel.split('/');
    try {
      let dir = rootHandle;
      for (let i = 0; i < segs.length - 1; i++) dir = await dir.getDirectoryHandle(segs[i]);
      const fh = await dir.getFileHandle(segs[segs.length - 1]);
      return await fh.getFile();
    } catch (e) {
      throw new Error('读取失败，文件可能已被移动：' + rel);
    }
  }

  FM.fs = {
    load, add, activate, remove, rename, relocate, openLib, pullMeta, pushMeta, flushMeta, flushPending, canSyncMeta, pushProgress, syncProgressLib, refreshLibs,
    listenAdd, listenQuery, listenAlbumAdd, listenAlbumTop,
    queueCache, prefsCache, applyPrefs, pickPrefs, PREFS_KEYS, clearLastTrack,
    setDirGroup, setDirMode, setWatch, share,
    get watchSupported() { return watchSupported; },
    /* 当前库是不是网盘库：前端据此跳过「批量探时长」这类会重复换直链的操作 */
    get isAlist() { return mode === 'server' && !!(activeLib && activeLib.type === 'alist'); },
    listUsers, createUser, setUserDisabled, resetUserPassword, deleteUser,
    loadFavs, setFav, setFavTrack, refreshOtherLibFavs,
    scan, scanStamp, scanProgress, getFile, src, prepare, duration, grant, adoptFiles, supportsPicker,
    apiFetch, signedUrl,
    libs: () => libs.slice(),
    active: () => activeLib,
    get activeId() { return activeId; },
    get native() { return DESKTOP_FS; },
    get desktop() { return NATIVE; },
    get remote() { return REMOTE; },
    get link() { return linkState; },
    onLink,
    get server() { return serverMode; },
    get serverReached() { return serverReached; },
    get role() { return userRole; },
    get uid() { return myUid; },
    get noAuth() { return noAuth; },
    get isAdmin() { return userRole === 'admin'; },
    get favIds() { return favSet; },
    get favTrackIds() { return trackFavSet; },
    get version() { return serverVersion; },
    get mode() { return mode; },
    get rootName() { return activeLib ? activeLib.name : ''; },
    get granted() { return granted; },
    get hasSource() { return !!activeLib; }
  };
})(window.FM);
