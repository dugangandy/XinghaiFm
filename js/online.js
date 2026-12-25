/* 在线音乐（网易云）前端接入。
   元数据与登录态走本地代理：桌面本地走 main.js 的 fm:online（IPC），
   网页 / 安卓壳 / 桌面远程走 serve.js 的 /api/online/*（自动带会话 cookie 或 Bearer）。
   管理员扫码登录后 Cookie 只存在服务端 fm.db，全站用户共用；前端永远拿不到 Cookie。
   音频直链由前端直连播放（player.js 的 track.music 分支，免 CORS 声明）。 */
(function () {
  'use strict';
  const FM = window.FM;
  if (!FM) return;

  const QUALITIES = [
    { key: 'standard', label: '标准', sub: '128k' },
    { key: 'higher', label: '较高', sub: '192k' },
    { key: 'exhigh', label: '极高', sub: '320k' },
    { key: 'lossless', label: '无损', sub: 'FLAC' }
  ];
  const DEFAULT_QUALITY = 'exhigh';
  const RECOMMEND_WORDS = ['晴天', '夜曲', '七里香', '稻香', '告白气球', '起风了', '大鱼', '孤勇者', '平凡之路', '光年之外'];
  const HISTORY_MAX = 20;
  const LIKED_MAX = 300;
  const RECENT_MAX = 20;

  /* 前端方法名 → 桌面 IPC 名 / HTTP 路由与方法 */
  const METHODS = {
    status:   { ipc: 'status',   path: 'status',   method: 'GET' },
    home:     { ipc: 'home',     path: 'home',     method: 'GET' },
    simi:     { ipc: 'simi',     path: 'simi',     method: 'GET' },
    playlists:{ ipc: 'playlists',path: 'playlists',method: 'GET' },
    search:   { ipc: 'search',   path: 'search',   method: 'GET' },
    playlist: { ipc: 'playlist', path: 'playlist', method: 'GET' },
    url:      { ipc: 'url',      path: 'url',      method: 'GET' },
    qrCreate: { ipc: 'qr',       path: 'qr',       method: 'POST' },
    qrCheck:  { ipc: 'qrCheck',  path: 'qr/check', method: 'GET' },
    logout:   { ipc: 'logout',   path: 'logout',   method: 'POST' }
  };

  async function call(name, params) {
    const m = METHODS[name];
    if (!m) throw new Error('未知的在线音乐接口：' + name);
    const p = params || {};
    /* 桌面本地直连主进程；REMOTE 时桌面也只是个网页客户端，走服务器 /api/online */
    if (window.fmNative && window.fmNative.isDesktop && window.fmNative.online && !FM.fs.remote) {
      const r = await window.fmNative.online(m.ipc, p);
      if (!r || !r.ok) {
        const err = new Error((r && r.error) || '网易云接口失败');
        err.status = r && r.status;
        throw err;
      }
      return r.data;
    }
    const qs = new URLSearchParams();
    if (m.method === 'GET') {
      Object.keys(p).forEach(function (k) {
        if (p[k] != null && p[k] !== '') qs.set(k, String(p[k]));
      });
    }
    const query = qs.toString();
    const url = '/api/online/' + m.path + (query ? '?' + query : '');
    const r = await FM.fs.apiFetch(url, { method: m.method, cache: 'no-store' });
    if (!r.ok) {
      let msg = '';
      try { msg = (await r.text()).trim(); } catch (e) {}
      const err = new Error(msg || ('网易云接口失败（HTTP ' + r.status + '）'));
      err.status = r.status;
      throw err;
    }
    return r.json();
  }

  /* ── 本地偏好（FM.store 按用户隔离）── */
  function quality() {
    const v = FM.store.read('online.quality', DEFAULT_QUALITY);
    return QUALITIES.some(function (x) { return x.key === v; }) ? v : DEFAULT_QUALITY;
  }
  function setQuality(v) {
    const key = QUALITIES.some(function (x) { return x.key === v; }) ? v : DEFAULT_QUALITY;
    FM.store.write('online.quality', key);
    FM.store.touch('online.quality');
    return key;
  }
  function history() {
    const v = FM.store.read('online.history', []);
    if (!Array.isArray(v)) return [];
    return v.filter(function (x) { return typeof x === 'string' && x.trim(); }).slice(0, HISTORY_MAX);
  }
  function pushHistory(word) {
    const kw = String(word || '').trim();
    if (!kw) return;
    const list = history().filter(function (x) { return x !== kw; });
    list.unshift(kw);
    FM.store.write('online.history', list.slice(0, HISTORY_MAX));
    FM.store.touch('online.history');
  }
  function clearHistory() {
    FM.store.write('online.history', []);
    FM.store.touch('online.history');
  }

  /* 曲目 id 归一化：接口 / 收藏 / 相似歌曲接口用裸数字 id，播放队列的 track.id 带 music:netease: 前缀 */
  function normId(v) {
    return String(v == null ? '' : v).trim().replace(/^music:netease:/, '');
  }

  /* ── 喜欢（本机收藏，按用户隔离；不写网易云账号，原因同搜索历史）── */
  function liked() {
    const v = FM.store.read('online.liked', []);
    if (!Array.isArray(v)) return [];
    return v.filter(function (x) { return x && normId(x.id); });
  }
  function isLiked(id) {
    const key = normId(id);
    if (!key) return false;
    return liked().some(function (x) { return normId(x.id) === key; });
  }
  function toggleLike(item) {
    const it = item || {};
    const id = normId(it.mid != null && String(it.mid).trim() ? it.mid : it.id);
    if (!id) return false;
    const list = liked();
    const idx = list.findIndex(function (x) { return normId(x.id) === id; });
    let on;
    if (idx >= 0) {
      list.splice(idx, 1);
      on = false;
    } else {
      const artists = Array.isArray(it.artist) ? it.artist : (it.artist ? [it.artist] : []);
      list.unshift({
        id: id,
        name: String(it.name || it.title || ''),
        artist: artists.map(String).filter(Boolean),
        album: String(it.album || ''),
        pic: normPic(it.pic || it.image || ''),
        duration: Number(it.duration || 0)
      });
      on = true;
    }
    FM.store.write('online.liked', list.slice(0, LIKED_MAX));
    FM.store.touch('online.liked');
    return on;
  }

  /* ── 最近播放的在线曲目（猜你喜欢的种子；只记最近 20 首，存本机）── */
  function recent() {
    const v = FM.store.read('online.recent', []);
    if (!Array.isArray(v)) return [];
    return v.filter(function (x) { return x && normId(x.id); });
  }
  function pushRecent(item) {
    const it = item || {};
    const id = normId(it.mid != null && String(it.mid).trim() ? it.mid : it.id);
    if (!id) return;
    const artists = Array.isArray(it.artist) ? it.artist : (it.artist ? [it.artist] : []);
    const latest = recent().filter(function (x) { return normId(x.id) !== id; });
    latest.unshift({
      id: id,
      name: String(it.name || it.title || ''),
      artist: artists.map(String).filter(Boolean),
      album: String(it.album || ''),
      pic: normPic(it.pic || it.image || ''),
      duration: Number(it.duration || 0)
    });
    FM.store.write('online.recent', latest.slice(0, RECENT_MAX));
    FM.store.touch('online.recent');
  }

  /* ── 曲目构造 ── */
  function normPic(u) {
    const s = String(u || '').trim();
    if (!s) return '';
    return /^http:\/\//i.test(s) ? 'https://' + s.slice(7) : s;
  }

  /* 后端曲目：{ id, name, artist:[], album, pic, duration(ms), fee }
     在线曲目不参与本地库逻辑：albumId 为空、rel 为空、id 带 music:netease: 前缀 */
  function buildTrack(item, opts) {
    const o = opts || {};
    const it = item || {};
    const mid = String(it.id != null ? it.id : (it.mid != null ? it.mid : ''));
    const pic = normPic(it.pic || it.image || '');
    const url = String(o.url || '');
    const artists = Array.isArray(it.artist) ? it.artist : (it.artists || []);
    const durMs = Number(it.duration || 0);
    return {
      id: 'music:netease:' + mid,
      mid: mid,
      kind: 'audio',
      music: true,
      title: String(it.name || it.title || ''),
      sub: artists.map(String).filter(Boolean).join(' / '),
      album: String(it.album || ''),
      image: pic,
      pic: pic,
      rel: '',
      ext: 'm4a',
      albumId: '',
      directUrl: url,
      urls: url ? [url] : [],
      urlAt: url ? Date.now() : 0,
      source: 'netease',
      duration: durMs > 0 ? Math.round(durMs / 1000) : 0,
      trial: false,
      level: '',
      fee: Number(it.fee || 0),
      order: 0
    };
  }

  FM.online = {
    QUALITIES,
    DEFAULT_QUALITY,
    RECOMMEND_WORDS,
    call,
    status: function () { return call('status'); },
    home: function (opts) { return call('home', { refresh: (opts && opts.refresh) ? '1' : '' }); },
    simi: function (id, opts) {
      const o = opts || {};
      return call('simi', { id: String(id || ''), limit: o.limit || 8 });
    },
    playlists: function (opts) {
      const o = opts || {};
      return call('playlists', { limit: o.limit || 30 });
    },
    search: function (kw, opts) {
      const o = opts || {};
      return call('search', { q: String(kw || '').trim(), page: o.page || 1, limit: o.limit || 50 });
    },
    playlist: function (id) { return call('playlist', { id: String(id || '') }); },
    songUrl: function (id, opts) {
      const o = opts || {};
      const level = o.level || quality();
      return call('url', { id: String(id || ''), level: level });
    },
    qrCreate: function () { return call('qrCreate'); },
    qrCheck: function (key) { return call('qrCheck', { key: String(key || '') }); },
    logout: function () { return call('logout'); },
    quality: quality,
    setQuality: setQuality,
    history: history,
    pushHistory: pushHistory,
    clearHistory: clearHistory,
    liked: liked,
    isLiked: isLiked,
    toggleLike: toggleLike,
    recent: recent,
    pushRecent: pushRecent,
    normId: normId,
    normPic: normPic,
    buildTrack: buildTrack
  };
})();
