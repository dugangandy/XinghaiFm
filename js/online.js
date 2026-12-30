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
    rankings: { ipc: 'rankings', path: 'rankings', method: 'GET' },
    daily:    { ipc: 'daily',    path: 'daily',    method: 'GET' },
    heart:    { ipc: 'heart',    path: 'heart',    method: 'GET' },
    newsongs: { ipc: 'newsongs', path: 'newsongs', method: 'GET' },
    simi:     { ipc: 'simi',     path: 'simi',     method: 'GET' },
    playlists:{ ipc: 'playlists',path: 'playlists',method: 'GET' },
    square:   { ipc: 'square',   path: 'square',   method: 'GET' },
    squareCategory: { ipc: 'squareCategory', path: 'squareCategory', method: 'GET' },
    search:   { ipc: 'search',   path: 'search',   method: 'GET' },
    suggest:  { ipc: 'suggest',  path: 'suggest',  method: 'GET' },
    artistSongs: { ipc: 'artistSongs', path: 'artistSongs', method: 'GET' },
    artistList: { ipc: 'artistList', path: 'artistList', method: 'GET' },
    artistAlbums: { ipc: 'artistAlbums', path: 'artistAlbums', method: 'GET' },
    artistFollows: { ipc: 'artistFollows', path: 'artistFollows', method: 'GET' },
    artistFollow: { ipc: 'artistFollow', path: 'artistFollow', method: 'GET' },
    albumTracks: { ipc: 'albumTracks', path: 'albumTracks', method: 'GET' },
    playlist: { ipc: 'playlist', path: 'playlist', method: 'GET' },
    url:      { ipc: 'url',      path: 'url',      method: 'GET' },
    lyric:    { ipc: 'lyric',    path: 'lyric',    method: 'GET' },
    qrCreate: { ipc: 'qr',       path: 'qr',       method: 'POST' },
    qrCheck:  { ipc: 'qrCheck',  path: 'qr/check', method: 'GET' },
    logout:   { ipc: 'logout',   path: 'logout',   method: 'POST' }
  };

  /* ── 客户端元数据缓存策略 ──
     歌词 / 专辑曲目是稳定内容（swr：过期先出旧值、后台刷新）；
     歌单 / 榜单 / 首页 / 搜索 / 相似歌曲是动态数据（fresh：过期就走网络，失败才回退旧值），
     不把过期榜单当新内容展示；短 TTL 内跨刷新/重启仍秒出。
     不缓存：url（直链会过期）、status（登录态）、qr*、logout。 */
  const MIN = 60 * 1000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;
  const CACHE_POLICY = {
    /* 空歌词不缓存：上游偶发返回空行或新歌稍后才补歌词，缓存 7 天会让「暂无歌词」一直卡着 */
    lyric:       { mode: 'swr',   ttl: 7 * DAY,  keep: 30 * DAY, skip: isEmptyLyric },
    albumTracks: { mode: 'swr',   ttl: DAY,      keep: 30 * DAY },
    artistSongs: { mode: 'fresh', ttl: 6 * HOUR, keep: 7 * DAY },
    artistList:  { mode: 'fresh', ttl: 30 * MIN, keep: 3 * DAY },
    artistAlbums:{ mode: 'swr',   ttl: DAY,      keep: 30 * DAY },
    playlist:    { mode: 'fresh', ttl: 10 * MIN, keep: 7 * DAY },
    playlists:   { mode: 'fresh', ttl: 5 * MIN,  keep: 3 * DAY },
    square:      { mode: 'fresh', ttl: 5 * MIN,  keep: 3 * DAY, skip: isEmptySquare },
    squareCategory: { mode: 'fresh', ttl: 5 * MIN, keep: 3 * DAY, skip: isEmptySquareCategory },
    home:        { mode: 'fresh', ttl: 5 * MIN,  keep: 3 * DAY },
    rankings:    { mode: 'fresh', ttl: 5 * MIN,  keep: 3 * DAY, skip: isEmptyRankings },
    /* 每日推荐：按天更新（后端按北京时间自然日缓存），点击刷新走 refresh 穿透；
       vary 让缓存 key 随北京时间自然日变化，跨 0 点后必须重新拉取，不能拿昨天的缓存冒充今天 */
    daily:       { mode: 'fresh', ttl: 10 * MIN, keep: 2 * DAY, skip: isEmptyDaily, vary: bjtDay },
    /* 心动模式：后端按会话保存当前批次，不传 refresh 拿同一批（首页卡片封面与子页共用）；
       refresh 取下一批并覆盖缓存（换一批 / 队列尾部续播） */
    heart:       { mode: 'fresh', ttl: 10 * MIN, keep: 2 * HOUR, skip: isEmptyDaily },
    newsongs:    { mode: 'fresh', ttl: 10 * MIN, keep: 2 * DAY, skip: isEmptyDaily },
    simi:        { mode: 'fresh', ttl: 10 * MIN, keep: 3 * DAY },
    search:      { mode: 'fresh', ttl: 5 * MIN,  keep: DAY },
    suggest:     { mode: 'fresh', ttl: 5 * MIN,  keep: DAY }
  };

  function isEmptyLyric(v) {
    return !v || !Array.isArray(v.lines) || !v.lines.length;
  }
  function isEmptyRankings(v) {
    if (!v) return true;
    /* 部分榜单失败（failed 非空）不落缓存，下次进入自动重试失败的分组 */
    if (Array.isArray(v.failed) && v.failed.length) return true;
    return !(Array.isArray(v.official) && v.official.length) && !(Array.isArray(v.recommend) && v.recommend.length);
  }
  function isEmptyDaily(v) {
    return !Array.isArray(v) || !v.length;
  }
  function isEmptySquare(v) {
    if (!v) return true;
    const t = v.treasure || {};
    return !(Array.isArray(t.items) && t.items.length)
      && !(Array.isArray(v.expert) && v.expert.length)
      && !(Array.isArray(v.discover) && v.discover.length)
      && !(Array.isArray(v.guess) && v.guess.length);
  }
  function isEmptySquareCategory(v) {
    return !v || !Array.isArray(v.items) || !v.items.length;
  }
  /* 北京时间自然日（与 tools/netease.js 的 beijingDay 口径一致）：每日推荐在 0 点（UTC+8）切换 */
  function bjtDay() {
    return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  }

  /* 缓存 key = 方法名 + 规范化参数（去掉 refresh，id 走裸数字，值 trim 后按 key 排序） */
  function cacheKey(name, p) {
    const parts = Object.keys(p || {}).filter(function (k) {
      return k !== 'refresh' && p[k] != null && p[k] !== '';
    }).sort().map(function (k) {
      let v = p[k];
      if (k === 'id') v = normId(v);
      else if (typeof v === 'string') v = v.trim();
      return k + '=' + v;
    });
    return name + '?' + parts.join('&');
  }

  async function call(name, params) {
    const m = METHODS[name];
    if (!m) throw new Error('未知的在线音乐接口：' + name);
    const p = params || {};
    const policy = CACHE_POLICY[name];
    let out;
    if (policy && FM.ocache && FM.ocache.lookup) {
      const key = cacheKey(name, p) + (typeof policy.vary === 'function' ? '|' + policy.vary() : '');
      out = await FM.ocache.lookup(key, function () { return request(m, p); }, {
        mode: policy.mode,
        ttl: policy.ttl,
        keep: policy.keep,
        skip: policy.skip,
        refresh: p.refresh === '1' || p.refresh === true
      });
    } else {
      out = await request(m, p);
    }
    /* 网易云账号切换会影响可用曲目 / 登录态相关字段：登录成功（803）或退出后清掉元数据缓存 */
    if (name === 'logout' || (name === 'qrCheck' && out && (Number(out.code) === 803 || out.loggedIn))) {
      if (FM.ocache && FM.ocache.clear) { try { await FM.ocache.clear(); } catch (e) {} }
    }
    return out;
  }

  async function request(m, p) {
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

  /* ── 收藏（本机，按用户隔离；不写网易云账号，原因同搜索历史）── */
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
  /* 批量收藏 / 取消收藏（每日推荐「收藏全部」、多选批量收藏用）：一次写盘，不反复抖动 store */
  function setLikedMany(items, on) {
    const arr = Array.isArray(items) ? items : [];
    const map = {};
    arr.forEach(function (it) {
      const id = normId(it && it.id);
      if (id) map[id] = it;
    });
    const ids = Object.keys(map);
    if (!ids.length) return 0;
    let list = liked();
    let changed = 0;
    if (on) {
      const exist = {};
      list.forEach(function (x) { exist[normId(x.id)] = 1; });
      const fresh = [];
      ids.forEach(function (id) {
        if (exist[id]) return;
        const it = map[id] || {};
        const artists = Array.isArray(it.artist) ? it.artist : (it.artist ? [it.artist] : []);
        fresh.push({
          id: id,
          name: String(it.name || it.title || ''),
          artist: artists.map(String).filter(Boolean),
          album: String(it.album || ''),
          pic: normPic(it.pic || it.image || ''),
          duration: Number(it.duration || 0)
        });
        changed++;
      });
      if (!changed) return 0;
      list = fresh.concat(list).slice(0, LIKED_MAX);
    } else {
      const drop = {};
      ids.forEach(function (id) { drop[id] = 1; });
      const next = list.filter(function (x) { return !drop[normId(x.id)]; });
      changed = list.length - next.length;
      if (!changed) return 0;
      list = next;
    }
    FM.store.write('online.liked', list);
    FM.store.touch('online.liked');
    return changed;
  }

  /* ── 收藏歌手 / 专辑（本机，和收藏歌曲同层）── */
  function favList(key) {
    const v = FM.store.read(key, []);
    return Array.isArray(v) ? v.filter(function (x) { return x && String(x.id || '').trim(); }) : [];
  }
  function toggleFav(key, item) {
    const it = item || {};
    const id = String(it.id || '').trim();
    if (!id) return false;
    const list = favList(key);
    const idx = list.findIndex(function (x) { return String(x.id) === id; });
    let on;
    if (idx >= 0) {
      list.splice(idx, 1);
      on = false;
    } else {
      list.unshift({
        id: id,
        name: String(it.name || ''),
        alias: Array.isArray(it.alias) ? it.alias.map(String).filter(Boolean) : [],
        artist: String(it.artist || ''),
        pic: normPic(it.pic || ''),
        publishTime: Number(it.publishTime || 0),
        size: Number(it.size || 0),
        musicSize: Number(it.musicSize || 0),
        albumSize: Number(it.albumSize || 0)
      });
      on = true;
    }
    FM.store.write(key, list.slice(0, 200));
    FM.store.touch(key);
    return on;
  }
  function isFav(key, id) {
    const key2 = String(id || '').trim();
    return !!key2 && favList(key).some(function (x) { return String(x.id) === key2; });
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

  /* 网易云图片 CDN 原图很大（歌手图常见 5~10MB），列表缩略图直接拉原图会非常慢且反复重新下载。
     按显示尺寸拼 param=WxH 让 CDN 返回对应尺寸的缩略图；已带 param 的保持原样，非该 CDN 的地址不动。 */
  function picFor(u, size) {
    const s = normPic(u);
    if (!s) return '';
    const sz = String(size || '').trim();
    if (!sz || !/^https:\/\/p\d*\.music\.126\.net\//i.test(s)) return s;
    if (/[?&]param=/i.test(s)) return s;
    return s + (s.indexOf('?') >= 0 ? '&' : '?') + 'param=' + encodeURIComponent(sz);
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
    rankings: function (opts) { return call('rankings', { refresh: (opts && opts.refresh) ? '1' : '' }); },
    daily: function (opts) { return call('daily', { refresh: (opts && opts.refresh) ? '1' : '' }); },
    heart: function (opts) { return call('heart', { refresh: (opts && opts.refresh) ? '1' : '' }); },
    newsongs: function (opts) {
      const o = opts || {};
      return call('newsongs', { limit: o.limit || 50, refresh: o.refresh ? '1' : '' });
    },
    simi: function (id, opts) {
      const o = opts || {};
      return call('simi', { id: String(id || ''), limit: o.limit || 8 });
    },
    playlists: function (opts) {
      const o = opts || {};
      return call('playlists', { limit: o.limit || 30 });
    },
    square: function (opts) {
      const o = opts || {};
      return call('square', { refresh: o.refresh ? '1' : '' });
    },
    squareCategory: function (opts) {
      const o = opts || {};
      return call('squareCategory', {
        cat: o.cat || '全部',
        kind: o.kind || 'list',
        limit: o.limit || 30,
        offset: o.offset || 0,
        refresh: o.refresh ? '1' : ''
      });
    },
    search: function (kw, opts) {
      const o = opts || {};
      return call('search', { q: String(kw || '').trim(), page: o.page || 1, limit: o.limit || 50, type: o.type || 'song' });
    },
    suggest: function (kw, opts) {
      const o = opts || {};
      return call('suggest', { q: String(kw || '').trim(), limit: o.limit || 6 });
    },
    artistSongs: function (id, opts) {
      const o = opts || {};
      return call('artistSongs', { id: String(id || ''), limit: o.limit || 5, refresh: o.refresh ? '1' : '' });
    },
    artistList: function (opts) {
      const o = opts || {};
      return call('artistList', {
        area: o.area != null ? o.area : -1,
        type: o.type != null ? o.type : -1,
        initial: o.initial || '',
        limit: o.limit || 40,
        offset: o.offset || 0,
        refresh: o.refresh ? '1' : ''
      });
    },
    artistAlbums: function (id, opts) {
      const o = opts || {};
      return call('artistAlbums', { id: String(id || ''), limit: o.limit || 50, offset: o.offset || 0, refresh: o.refresh ? '1' : '' });
    },
    artistFollows: function (opts) {
      const o = opts || {};
      return call('artistFollows', { refresh: o.refresh ? '1' : '' });
    },
    artistFollow: function (id, follow) {
      return call('artistFollow', { id: String(id || ''), follow: follow ? 1 : 0 });
    },
    albumTracks: function (id) {


      return call('albumTracks', { id: String(id || '') });
    },
    /* 下载一首在线曲目：桌面本地保存到「下载/星海FM」，网页/安卓壳走 /api/online/download */
    download: async function (item, opts) {
      const it = item || {};
      const id = normId(it.id);
      if (!id) throw new Error('缺少歌曲 id');
      const level = (opts && opts.level) || quality();
      const name = String(it.name || it.title || '');
      const artist = Array.isArray(it.artist) ? it.artist.join(' / ') : String(it.artist || '');
      if (window.fmNative && window.fmNative.isDesktop && window.fmNative.online && !FM.fs.remote) {
        const r = await window.fmNative.online('download', { id: id, name: name, artist: artist, level: level });
        if (!r || !r.ok) throw new Error((r && r.error) || '下载失败');
        return r.data || {};
      }
      /* 非桌面端先探一次直链：试听片段 / 无音源当场报错，别等触发下载后才发现下回来的是错误文本 */
      const sr = await call('url', { id: id, level: level });
      if (!sr || !sr.url) throw new Error((sr && sr.message) || '这首歌暂无可用音源');
      if (sr.trial) throw new Error('这首歌仅提供试听片段，暂不支持下载');
      const m = /\.(mp3|flac|m4a|aac|ogg)(?:\?|$)/i.exec(String(sr.url || ''));
      const ext = m ? m[1].toLowerCase() : (level === 'lossless' ? 'flac' : 'mp3');
      const base = [String(artist).trim(), String(name).trim()].filter(Boolean).join(' - ') || ('在线歌曲-' + id);
      let safe = base.replace(/[\x00-\x1f<>:"/\\|?*]+/g, '_').replace(/[. ]+$/g, '').trim();
      if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(safe)) safe = '_' + safe;
      safe = safe.slice(0, 80).replace(/[. ]+$/g, '');
      if (!safe) safe = '在线歌曲-' + id;
      const fileName = safe + '.' + ext;
      const qs = new URLSearchParams({ id: id, name: name, artist: artist, level: level });
      const href = await FM.fs.signedUrl('/api/online/download?' + qs.toString());
      /* 安卓 WebView 没有下载监听器，a[download] 不会落盘：交给壳里的系统 DownloadManager */
      if (window.fmAndroid && typeof window.fmAndroid.downloadOnline === 'function') {
        const mime = ext === 'flac' ? 'audio/flac'
          : ((ext === 'm4a' || ext === 'aac') ? 'audio/mp4'
            : (ext === 'ogg' ? 'audio/ogg' : 'audio/mpeg'));
        const abs = new URL(href, location.href).href;
        if (!window.fmAndroid.downloadOnline(abs, fileName, mime)) throw new Error('无法发起系统下载');
        return { started: true };
      }
      const a = document.createElement('a');
      a.href = href;
      a.download = fileName;
      a.style.display = 'none';
      document.body.appendChild(a);
      try { a.click(); } finally { setTimeout(function () { try { a.remove(); } catch (e) {} }, 0); }
      return { started: true };
    },
    playlist: function (id) { return call('playlist', { id: String(id || '') }); },
    songUrl: function (id, opts) {
      const o = opts || {};
      const level = o.level || quality();
      return call('url', { id: String(id || ''), level: level });
    },
    lyric: function (id) { return call('lyric', { id: String(id || '') }); },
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
    setLikedMany: setLikedMany,
    recent: recent,
    pushRecent: pushRecent,
    likedArtists: function () { return favList('online.liked.artists'); },
    isArtistLiked: function (id) { return isFav('online.liked.artists', id); },
    toggleArtistLike: function (item) { return toggleFav('online.liked.artists', item); },
    likedAlbums: function () { return favList('online.liked.albums'); },
    isAlbumLiked: function (id) { return isFav('online.liked.albums', id); },
    toggleAlbumLike: function (item) { return toggleFav('online.liked.albums', item); },
    normId: normId,
    normPic: normPic,
    picFor: picFor,
    buildTrack: buildTrack,
    clearCache: function () {
      return (FM.ocache && FM.ocache.clear) ? FM.ocache.clear() : Promise.resolve();
    },
    cacheStats: function () {
      return (FM.ocache && FM.ocache.stats) ? FM.ocache.stats() : Promise.resolve({ count: 0, bytes: 0 });
    }
  };
})();
