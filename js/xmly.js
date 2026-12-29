/* 喜马拉雅有声书前端数据层（FM.xmly）。
   桌面本地走 main.js 的 fm:xmly（IPC），网页/安卓壳/桌面远程走 serve.js 的 /api/xmly/*。
   管理员登录后凭据只在服务端加密保存，全站共用；前端拿不到 token/deviceId/手机号。
   音频直链由 player.js 的 track.xmly 分支现取现播（免 CORS 直连 CDN）。 */
(function () {
  'use strict';
  const FM = window.FM;
  if (!FM) return;

  const QUALITIES = [
    { key: 'auto', label: '自动', sub: '最佳可用' },
    { key: 'm4a_128', label: '高清', sub: 'm4a 128k' },
    { key: 'm4a_64', label: '标准', sub: 'm4a 64k' },
    { key: 'mp3_64', label: '流畅', sub: 'mp3 64k' },
    { key: 'mp3_32', label: '省流', sub: 'mp3 32k' },
    { key: 'm4a_24', label: '极省', sub: 'm4a 24k' }
  ];
  const DEFAULT_QUALITY = 'auto';
  const HISTORY_MAX = 20;
  const RECENT_MAX = 30;
  const PROGRESS_MAX = 500;

  /* 前端方法名 → 桌面 IPC 名 / HTTP 路由与方法 */
  const METHODS = {
    status: { ipc: 'status', path: 'status', method: 'GET' },
    loginConfig: { ipc: 'loginConfig', path: 'login/config', method: 'GET' },
    loginSms: { ipc: 'loginSms', path: 'login/sms', method: 'POST', body: true },
    loginVerify: { ipc: 'loginVerify', path: 'login/verify', method: 'POST', body: true },
    importCred: { ipc: 'importCred', path: 'login/import', method: 'POST', body: true },
    logout: { ipc: 'logout', path: 'logout', method: 'POST' },
    quota: { ipc: 'quota', path: 'quota', method: 'GET' },
    claim: { ipc: 'claim', path: 'claim', method: 'POST', body: true },
    home: { ipc: 'home', path: 'home', method: 'GET' },
    categories: { ipc: 'categories', path: 'categories', method: 'GET' },
    catalogue: { ipc: 'catalogue', path: 'catalogue', method: 'GET' },
    ranking: { ipc: 'ranking', path: 'ranking', method: 'GET' },
    search: { ipc: 'search', path: 'search', method: 'GET' },
    hotwords: { ipc: 'hotwords', path: 'hotwords', method: 'GET' },
    album: { ipc: 'album', path: 'album', method: 'GET' },
    albumTracks: { ipc: 'albumTracks', path: 'albumTracks', method: 'GET' },
    albumComments: { ipc: 'albumComments', path: 'albumComments', method: 'GET' },
    track: { ipc: 'track', path: 'track', method: 'GET' },
    url: { ipc: 'url', path: 'url', method: 'GET' },
    downloadInfo: { ipc: 'downloadInfo', path: 'download-info', method: 'GET' },
    related: { ipc: 'related', path: 'related', method: 'GET' },
    profile: { ipc: 'profile', path: 'profile', method: 'GET' },
    subscriptions: { ipc: 'subscriptions', path: 'subscriptions', method: 'GET' },
    updates: { ipc: 'updates', path: 'updates', method: 'GET' },
    subscribe: { ipc: 'subscribe', path: 'subscribe', method: 'POST', body: true },
    likes: { ipc: 'likes', path: 'likes', method: 'GET' },
    like: { ipc: 'like', path: 'like', method: 'POST', body: true },
    history: { ipc: 'history', path: 'history', method: 'GET' },
    historySync: { ipc: 'historySync', path: 'history/sync', method: 'POST', body: true },
    anchorProfile: { ipc: 'anchorProfile', path: 'anchor/profile', method: 'GET' },
    anchorAlbums: { ipc: 'anchorAlbums', path: 'anchor/albums', method: 'GET' },
    anchorTracks: { ipc: 'anchorTracks', path: 'anchor/tracks', method: 'GET' },
    anchorFollowState: { ipc: 'anchorFollowState', path: 'anchor/follow-state', method: 'GET' },
    anchorFollow: { ipc: 'anchorFollow', path: 'anchor/follow', method: 'POST', body: true },
    progressGet: { ipc: 'progressGet', path: 'progress', method: 'GET' },
    progressPut: { ipc: 'progressPut', path: 'progress', method: 'POST', body: true }
  };

  /* 客户端元数据缓存策略：稳定内容 swr，动态内容 fresh，url/状态/个人数据不缓存 */
  const MIN = 60 * 1000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;
  const CACHE_POLICY = {
    home: { mode: 'fresh', ttl: 5 * MIN, keep: 3 * DAY, skip: isEmptyHome },
    categories: { mode: 'swr', ttl: 12 * HOUR, keep: 7 * DAY },
    catalogue: { mode: 'fresh', ttl: 10 * MIN, keep: 2 * DAY },
    ranking: { mode: 'fresh', ttl: 10 * MIN, keep: 2 * DAY },
    search: { mode: 'fresh', ttl: 5 * MIN, keep: DAY },
    hotwords: { mode: 'fresh', ttl: 10 * MIN, keep: DAY },
    album: { mode: 'swr', ttl: 30 * MIN, keep: 7 * DAY },
    albumTracks: { mode: 'swr', ttl: DAY, keep: 7 * DAY },
    albumComments: { mode: 'fresh', ttl: 10 * MIN, keep: 2 * DAY },
    track: { mode: 'swr', ttl: DAY, keep: 7 * DAY },
    related: { mode: 'swr', ttl: DAY, keep: 7 * DAY },
    anchorProfile: { mode: 'swr', ttl: 10 * MIN, keep: 2 * DAY },
    anchorAlbums: { mode: 'swr', ttl: 15 * MIN, keep: 7 * DAY },
    anchorTracks: { mode: 'swr', ttl: 10 * MIN, keep: 2 * DAY }
  };
  function isEmptyHome(v) {
    return !v || !Array.isArray(v.sections) || !v.sections.length;
  }

  function normId(v) {
    return String(v == null ? '' : v).trim().replace(/^xmly:/, '');
  }
  function cacheKey(name, p) {
    const parts = Object.keys(p || {}).filter(function (k) {
      return k !== 'refresh' && p[k] != null && p[k] !== '';
    }).sort().map(function (k) {
      let v = p[k];
      if (k === 'id' || k === 'trackId' || k === 'albumId' || k === 'uid') v = normId(v);
      else if (typeof v === 'string') v = v.trim();
      return k + '=' + v;
    });
    return 'xmly:' + name + '?' + parts.join('&');
  }

  function clearXmlyCache() {
    if (FM.ocache && FM.ocache.clear) { try { return Promise.resolve(FM.ocache.clear()); } catch (e) {} }
    return Promise.resolve();
  }

  async function call(name, params) {
    const m = METHODS[name];
    if (!m) throw new Error('未知的喜马拉雅接口：' + name);
    const p = params || {};
    const policy = CACHE_POLICY[name];
    let out;
    if (policy && FM.ocache && FM.ocache.lookup) {
      out = await FM.ocache.lookup(cacheKey(name, p), function () { return request(m, p); }, {
        mode: policy.mode,
        ttl: policy.ttl,
        keep: policy.keep,
        skip: policy.skip,
        refresh: p.refresh === '1' || p.refresh === true
      });
    } else {
      out = await request(m, p);
    }
    if (name === 'logout' || name === 'loginVerify' || name === 'importCred') {
      if (out && (out.loggedIn || name === 'logout')) clearXmlyCache();
    }
    return out;
  }

  async function request(m, p) {
    if (window.fmNative && window.fmNative.isDesktop && window.fmNative.xmly && !FM.fs.remote) {
      const r = await window.fmNative.xmly(m.ipc, p);
      if (!r || !r.ok) {
        const err = new Error((r && r.error) || '喜马拉雅接口失败');
        err.status = r && r.status;
        err.code = (r && r.code) || '';
        throw err;
      }
      return r.data;
    }
    const qs = new URLSearchParams();
    const url = '/api/xmly/' + m.path;
    const init = { method: m.method, cache: 'no-store' };
    if (m.method === 'GET') {
      Object.keys(p).forEach(function (k) {
        if (p[k] != null && p[k] !== '') qs.set(k, String(p[k]));
      });
    } else if (m.body) {
      init.headers = { 'content-type': 'application/json' };
      init.body = JSON.stringify(p);
    }
    const full = url + (qs.toString() ? '?' + qs.toString() : '');
    const r = await FM.fs.apiFetch(full, init);
    if (!r.ok) {
      let msg = '';
      try { msg = (await r.text()).trim(); } catch (e) {}
      const err = new Error(msg || ('喜马拉雅接口失败（HTTP ' + r.status + '）'));
      err.status = r.status;
      try { err.code = r.headers.get('x-xmly-code') || ''; } catch (e) {}
      throw err;
    }
    return r.json();
  }

  /* ── 本地偏好 ── */
  function quality() {
    const v = FM.store.read('xmly.quality', DEFAULT_QUALITY);
    return QUALITIES.some(function (x) { return x.key === v; }) ? v : DEFAULT_QUALITY;
  }
  function setQuality(v) {
    const key = QUALITIES.some(function (x) { return x.key === v; }) ? v : DEFAULT_QUALITY;
    FM.store.write('xmly.quality', key);
    FM.store.touch('xmly.quality');
    return key;
  }
  function searchHistory() {
    const v = FM.store.read('xmly.history', []);
    if (!Array.isArray(v)) return [];
    return v.filter(function (x) { return typeof x === 'string' && x.trim(); }).slice(0, HISTORY_MAX);
  }
  function pushSearchHistory(word) {
    const kw = String(word || '').trim();
    if (!kw) return;
    const list = searchHistory().filter(function (x) { return x !== kw; });
    list.unshift(kw);
    FM.store.write('xmly.history', list.slice(0, HISTORY_MAX));
    FM.store.touch('xmly.history');
  }
  function clearSearchHistory() {
    FM.store.write('xmly.history', []);
    FM.store.touch('xmly.history');
  }
  function recent() {
    const v = FM.store.read('xmly.recent', []);
    if (!Array.isArray(v)) return [];
    return v.filter(function (x) { return x && normId(x.trackId); });
  }
  function pushRecent(item) {
    const it = item || {};
    const tid = normId(it.trackId || it.id);
    if (!tid) return;
    const list = recent().filter(function (x) { return normId(x.trackId) !== tid; });
    list.unshift({
      trackId: tid,
      albumId: normId(it.albumId),
      title: String(it.title || ''),
      artist: String(it.artist || it.sub || ''),
      album: String(it.albumTitle || it.album || ''),
      cover: String(it.cover || it.image || ''),
      duration: Number(it.duration || 0),
      at: Date.now()
    });
    FM.store.write('xmly.recent', list.slice(0, RECENT_MAX));
    FM.store.touch('xmly.recent');
  }

  /* ── 曲目构造 ── */
  function buildTrack(item, opts) {
    const o = opts || {};
    const it = item || {};
    const tid = normId(it.trackId != null ? it.trackId : it.id);
    const cover = normPic(it.cover || it.image || '');
    const url = String(o.url || '');
    const dur = Number(it.duration || 0);
    return {
      id: 'xmly:' + tid,
      trackId: tid,
      kind: 'audio',
      xmly: true,
      source: 'xmly',
      title: String(it.title || it.name || ''),
      sub: String(it.artist || it.nickname || ''),
      artist: String(it.artist || it.nickname || ''),
      album: String(it.albumTitle || it.album || ''),
      albumId: normId(it.albumId),
      image: cover,
      pic: cover,
      cover: cover,
      rel: '',
      ext: 'm4a',
      urls: url ? [url] : [],
      directUrl: url,
      urlAt: url ? Date.now() : 0,
      duration: dur > 0 ? Math.round(dur) : 0,
      order: Number(it.orderNo || 0) || 0,
      isPaid: !!it.isPaid,
      quality: ''
    };
  }
  function normPic(u) {
    const s = String(u || '').trim();
    if (!s) return '';
    return /^http:\/\//i.test(s) ? 'https://' + s.slice(7) : s;
  }

  /* ── 本地进度（复用 user_progress，lib_root='xmly'，按用户隔离）── */
  let progMap = {};
  let progLoaded = false;
  let progLoading = null;
  let progPutTimer = 0;
  const progPending = {};

  async function loadProgress(force) {
    if (progLoaded && !force) return progMap;
    if (progLoading) return progLoading;
    progLoading = call('progressGet').then(function (r) {
      progMap = (r && r.items && typeof r.items === 'object') ? r.items : {};
      progLoaded = true;
      progLoading = null;
      return progMap;
    }, function () {
      progLoading = null;
      return progMap;
    });
    return progLoading;
  }
  function progressOf(trackId) {
    const key = normId(trackId);
    if (!key) return null;
    const hit = progMap['xmly:' + key] || progMap[key];
    return hit || null;
  }
  function saveProgress(trackId, p, d, done) {
    const key = normId(trackId);
    if (!key) return;
    const id = 'xmly:' + key;
    const rec = { p: Number(p) || 0, d: Number(d) || 0, done: !!done, t: Date.now() };
    const prev = progMap[id];
    if (prev && rec.t < prev.t && prev.t) return;
    progMap[id] = rec;
    progPending[id] = rec;
    const keys = Object.keys(progPending);
    if (keys.length > PROGRESS_MAX) delete progPending[keys[0]];
    clearTimeout(progPutTimer);
    progPutTimer = setTimeout(flushProgress, 1500);
  }
  async function flushProgress() {
    progPutTimer = 0;
    const items = {};
    Object.keys(progPending).forEach(function (k) { items[k] = progPending[k]; delete progPending[k]; });
    if (!Object.keys(items).length) return { ok: true, count: 0 };
    try {
      return await call('progressPut', { items: items });
    } catch (e) {
      /* 写失败放回待写队列，下次再试（不阻塞播放） */
      Object.keys(items).forEach(function (k) { if (!progPending[k]) progPending[k] = items[k]; });
      return { ok: false, error: (e && e.message) || '进度保存失败' };
    }
  }
  function progressPut(id, p, d, done, t) {
    return call('progressPut', { id: id, p: p, d: d, done: !!done, t: t || Date.now() });
  }

  function status() { return call('status'); }
  function quota() { return call('quota'); }
  function claim() { return call('claim'); }
  function home(opts) {
    const o = opts || {};
    const out = { refresh: o.refresh ? '1' : '' };
    if (o.pageId) out.pageId = o.pageId;
    if (o.tabId) out.tabId = o.tabId;
    return call('home', out);
  }
  /* 分类分组（含 channels 子分类）；v=2 与旧扁平分类缓存隔离 */
  function categories(opts) { return call('categories', { v: 2, refresh: opts && opts.refresh ? '1' : '' }); }
  /* 分类专辑：精选只传 groupId；子分类只传 metaId，两者互斥 */
  function catalogue(p) {
    const o = p || {};
    const out = { sort: o.sort || 1, page: o.page || 1, pageSize: o.pageSize || 20, refresh: o.refresh ? '1' : '', v: 2 };
    if (o.metaId) out.metaId = o.metaId;
    else out.groupId = o.groupId || o.categoryId || '';
    return call('catalogue', out);
  }
  /* 榜单：一级分类 categoryId + 二级子榜单 rankingId（PC v4）；v=3 与旧榜单缓存隔离 */
  function ranking(p) {
    const o = p || {};
    const out = { v: 3, refresh: o.refresh ? '1' : '' };
    if (o.categoryId) out.categoryId = o.categoryId;
    if (o.rankingId) out.rankingId = o.rankingId;
    return call('ranking', out);
  }
  function search(kw, p) {
    const o = p || {};
    return call('search', { q: String(kw || '').trim(), kind: o.kind || 'all', page: o.page || 1, pageSize: o.pageSize || 20, v: 2, refresh: o.refresh ? '1' : '' });
  }
  function hotwords(opts) { return call('hotwords', { v: 2, refresh: opts && opts.refresh ? '1' : '' }); }
  function album(id, opts) { return call('album', { albumId: normId(id), refresh: opts && opts.refresh ? '1' : '' }); }
  function albumTracks(id, p) {
    const o = p || {};
    const out = { albumId: normId(id), page: o.page || 1, pageSize: o.pageSize || 50, refresh: o.refresh ? '1' : '' };
    if (o.asc != null) out.asc = o.asc ? 1 : 0;
    return call('albumTracks', out);
  }
  function track(id, opts) { return call('track', { trackId: normId(id), refresh: opts && opts.refresh ? '1' : '' }); }
  function songUrl(id, p) {
    const o = p || {};
    return call('url', { trackId: normId(id), quality: o.quality || quality() });
  }
  function related(id, opts) { return call('related', { albumId: normId(id), v: 2, refresh: opts && opts.refresh ? '1' : '' }); }
  function albumComments(id, p) {
    const o = p || {};
    return call('albumComments', {
      albumId: normId(id), page: o.page || 1, pageSize: o.pageSize || 10,
      refresh: o.refresh ? '1' : ''
    });
  }
  function profile() { return call('profile'); }
  function subscriptions(p) {
    const o = p || {};
    return call('subscriptions', { page: o.page || 1, pageSize: o.pageSize || 30 });
  }
  function subscribe(albumId, on) { return call('subscribe', { albumId: normId(albumId), on: !!on }); }
  function updates(p) {
    const o = p || {};
    return call('updates', { limit: o.limit || 24 });
  }
  function likes(p) {
    const o = p || {};
    return call('likes', { page: o.page || 1, pageSize: o.pageSize || 30 });
  }
  function like(trackId, albumId, on) { return call('like', { trackId: normId(trackId), albumId: normId(albumId), on: !!on }); }
  function history(p) {
    const o = p || {};
    return call('history', { page: o.page || 1, pageSize: o.pageSize || 20 });
  }
  function historySync(track, position, opts) {
    const o = opts || {};
    if (!track || !track.xmly) return Promise.reject(new Error('只能同步喜马拉雅声音'));
    const endedAt = o.endedAt || Date.now();
    return call('historySync', {
      trackId: normId(track.trackId || track.id),
      albumId: normId(track.albumId),
      position: Math.max(0, Number(position) || 0),
      duration: Number(track.duration) || 0,
      startedAt: o.startedAt || (endedAt - 1000),
      endedAt: endedAt
    });
  }
  function downloadInfo(trackId, opts) {
    const o = opts || {};
    return call('downloadInfo', { trackId: normId(trackId), quality: o.quality || quality() });
  }
  function anchorProfile(uid, opts) {
    return call('anchorProfile', { uid: normId(uid), refresh: opts && opts.refresh ? '1' : '' });
  }
  function anchorAlbums(uid, p) {
    const o = p || {};
    return call('anchorAlbums', {
      uid: normId(uid), page: o.page || 1, pageSize: o.pageSize || 10,
      order: o.order || 'default', refresh: o.refresh ? '1' : ''
    });
  }
  function anchorTracks(uid, p) {
    const o = p || {};
    return call('anchorTracks', {
      uid: normId(uid), page: o.page || 1, pageSize: o.pageSize || 20,
      order: o.order || 'default', refresh: o.refresh ? '1' : ''
    });
  }
  function anchorFollowState(uid) { return call('anchorFollowState', { uid: normId(uid) }); }
  function anchorFollow(uid, on) { return call('anchorFollow', { uid: normId(uid), on: !!on }); }

  /* 下载一章：桌面本地走 IPC 保存到「下载/星海FM」；网页/安卓走 /api/xmly/stream */
  async function download(item, opts) {
    const it = item || {};
    const trackId = normId(it.trackId || it.id);
    if (!trackId) throw new Error('缺少声音 id');
    const q = (opts && opts.quality) || quality();
    const name = String(it.title || it.name || '');
    const artist = String(it.artist || it.sub || '');
    const albumId = normId(it.albumId);
    if (window.fmNative && window.fmNative.isDesktop && window.fmNative.xmly && !FM.fs.remote) {
      const r = await window.fmNative.xmly('download', { trackId: trackId, quality: q, name: name, artist: artist });
      if (!r || !r.ok) throw new Error((r && r.error) || '下载失败');
      return r.data || {};
    }
    const qs = new URLSearchParams({ trackId: trackId, quality: q });
    const href = await FM.fs.signedUrl('/api/xmly/stream?' + qs.toString());
    const base = [artist.trim(), name.trim()].filter(Boolean).join(' - ') || ('喜马拉雅-' + trackId);
    const safe = base.replace(/[\x00-\x1f<>:"/\\|?*]+/g, '_').replace(/[. ]+$/g, '').trim().slice(0, 80) || ('喜马拉雅-' + trackId);
    const ext = /^mp3/i.test(q) ? 'mp3' : 'm4a';
    const fileName = safe + '.' + ext;
    const xdesc = { trackId: trackId, albumId: albumId, quality: q, name: fileName, title: name, artist: artist, ext: ext };
    if (FM.android && typeof FM.android.downloadXmly === 'function' && FM.android.downloadXmly(xdesc) > 0) {
      return { started: true };
    }
    if (window.fmAndroid && typeof window.fmAndroid.downloadXmly === 'function') {
      try { window.fmAndroid.downloadXmly(JSON.stringify([xdesc])); } catch (e) {}
      return { started: true };
    }
    const a = document.createElement('a');
    a.href = href;
    a.download = fileName;
    a.style.display = 'none';
    document.body.appendChild(a);
    try { a.click(); } finally { setTimeout(function () { try { a.remove(); } catch (e) {} }, 0); }
    return { started: true };
  }

  FM.xmly = {
    QUALITIES, DEFAULT_QUALITY, METHODS, CACHE_POLICY, call, cacheKey,
    status, loginConfig: function () { return call('loginConfig'); },
    loginSms: function (mobile, captcha) { return call('loginSms', { mobile: String(mobile || '').trim(), captcha: captcha || {} }); },
    loginVerify: function (challengeId, code) { return call('loginVerify', { challengeId: challengeId, code: String(code || '').trim() }); },
    importCred: function (credential, deviceId) { return call('importCred', { credential: credential, deviceId: deviceId || '' }); },
    logout: function () { return call('logout'); },
    quota: quota, claim: claim,
    home, categories, catalogue, ranking, search, hotwords, album, albumTracks, albumComments, track, url: songUrl, songUrl, related,
    profile, subscriptions, subscribe, updates, likes, like, history, historySync, downloadInfo, download,
    anchorProfile, anchorAlbums, anchorTracks, anchorFollowState, anchorFollow,
    progressGet: function () { return call('progressGet'); },
    progressPut: progressPut,
    loadProgress: loadProgress,
    progressOf: progressOf,
    saveProgress: saveProgress,
    flushProgress: flushProgress,
    quality: quality, setQuality: setQuality,
    searchHistory: searchHistory, pushSearchHistory: pushSearchHistory, clearSearchHistory: clearSearchHistory,
    recent: recent, pushRecent: pushRecent,
    buildTrack: buildTrack, normId: normId, normPic: normPic,
    clearCache: clearXmlyCache,
    _internals: { METHODS, cacheKey, request, CACHE_POLICY, setProgMapForTest: function (m) { progMap = m || {}; progLoaded = true; } }
  };
})();
