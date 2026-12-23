/* 云听（radio.cn）广播接入。
   元数据走本地代理：桌面端 main.js 的 fm:yt（IPC），网页/安卓壳 serve.js 的 /api/yt/*，
   签名统一在服务端做（见 tools/yt.js），前端不接触密钥。
   直播（m3u8）与回听（m4a）的媒体域都带 Access-Control-Allow-Origin:*，直连播放不过代理。
   央广 apppc.cnr.cn/national 同样开了 CORS，作为中央台的备选线路（与云听互备，有则用）。 */
(function () {
  const FM = window.FM;
  if (!FM) return;

  /* ── 元数据 ── */
  async function ytFetch(name, params) {
    /* 桌面端直连主进程（REMOTE 时桌面也只是个网页客户端，走服务器的 /api/yt） */
    if (window.fmNative && window.fmNative.isDesktop && window.fmNative.yt && !FM.fs.remote) {
      const r = await window.fmNative.yt(name, params || {});
      if (!r || !r.ok) throw new Error((r && r.error) || '云听接口失败');
      return r.data;
    }
    const qs = new URLSearchParams(params || {}).toString();
    const r = await FM.fs.apiFetch('/api/yt/' + name + (qs ? '?' + qs : ''));
    if (!r.ok) throw new Error('云听接口失败（HTTP ' + r.status + '）');
    const j = await r.json();
    if (!j || !j.ok) throw new Error((j && j.error) || '云听接口失败');
    return j.data;
  }

  /* 云听直播/回听流返回的 playUrl 是 http://，https 同样可用；
     页面在 https（远程/公网）下 http 媒体会被按混合内容拦掉，统一升到 https */
  function httpsUrl(u) {
    return /^http:\/\//i.test(String(u || '')) ? 'https://' + String(u).slice(7) : String(u || '');
  }

  function normStation(it) {
    const urls = [];
    /* playUrlMulti 实测是单个 URL 字符串（不是数组）；都兼容 */
    const multi = Array.isArray(it.playUrlMulti)
      ? it.playUrlMulti.map(function (m) { return m && (m.url || m.playUrl); })
      : [it.playUrlMulti];
    [it.playUrlLow, it.mp3PlayUrlLow, it.mp3PlayUrlHigh].concat(multi).forEach(function (u) {
      u = httpsUrl(u);
      if (u && urls.indexOf(u) < 0) urls.push(u);
    });
    return {
      id: String(it.contentId),
      title: String(it.title || ''),
      sub: String(it.subtitle || '').trim(),
      image: it.image || '',
      /* 聚合结果的来源省（单省列表接口不回带，只有 radioHot/radioCat 会补） */
      province: (it._provinceCode != null) ? String(it._provinceCode) : '',
      provinceName: String(it._provinceName || ''),
      ytUrls: urls
    };
  }

  /* 中央台（categoryId=0 + 空 provinceCode）或某省地方台 */
  async function stations(opts) {
    const o = opts || {};
    const list = await ytFetch('stations', {
      categoryId: o.categoryId == null ? 0 : o.categoryId,
      provinceCode: o.provinceCode || ''
    });
    return (list || []).map(normStation).filter(function (s) { return s.id && s.title; });
  }

  /* 跨省聚合：热播榜（热门=7）与分类榜（新闻=9 / 交通=15 / 音乐=5），服务端缓存 1h */
  async function radioHot() {
    const list = await ytFetch('radioHot', {});
    return (list || []).map(normStation).filter(function (s) { return s.id && s.title; });
  }
  async function radioCat(categoryId) {
    const list = await ytFetch('radioCat', { categoryId: categoryId });
    return (list || []).map(normStation).filter(function (s) { return s.id && s.title; });
  }

  function normProgram(it) {
    const start = Number(it.startTime) || 0;
    const end = Number(it.endTime) || 0;
    const urls = [it.playUrlLow, it.playUrlHigh].filter(Boolean);
    return {
      id: String(it.id || ''),
      name: String(it.programName || '').trim(),
      start: start,
      end: end,
      url: urls[0] || '',
      urls: urls,
      /* 节目封面与简介：切到回听时播放页拿它换图/补信息（接口没有就留空，前端退回台标） */
      image: String(it.image || it.imageLong || '').trim(),
      des: String(it.des || '').trim()
    };
  }

  /* 节目精简信息跟曲目走：底栏/播放页切节目时不用再查一次节目单 */
  function programMeta(p) {
    if (!p) return null;
    return {
      id: String(p.id || ''),
      name: String(p.name || ''),
      start: Number(p.start) || 0,
      end: Number(p.end) || 0,
      image: String(p.image || ''),
      des: String(p.des || '')
    };
  }

  /* 某台某天的节目单（含已播节目的回听地址）。date 形如 2026-12-22 */
  async function programs(broadcastId, date) {
    const list = await ytFetch('programs', { broadcastId: broadcastId, date: date });
    return (list || []).map(normProgram)
      .filter(function (p) { return p.name && p.end > p.start; })
      .sort(function (a, b) { return a.start - b.start; });
  }

  /* 网关不接受零参数 GET，随手带个空参 */
  async function provinces() { return await ytFetch('provinces', { provinceCode: '' }); }
  async function categories() { return await ytFetch('categories', { categoryId: '' }); }

  /* ── 备选线路：央广 apppc（仅中央台，按台名匹配；key 有时效，缓存 10 分钟） ── */
  let cnrMap = null;
  let cnrAt = 0;
  async function cnrFallback() {
    if (cnrMap && Date.now() - cnrAt < 10 * 60 * 1000) return cnrMap;
    const r = await fetch('https://apppc.cnr.cn/national');
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const m = Object.create(null);
    ((j && j.data && j.data.categories) || []).forEach(function (c) {
      (c.detail || []).forEach(function (it) {
        const name = String(it.name || '').trim();
        const urls = (it.other_info11 || []).map(function (o) { return o && httpsUrl(o.url); }).filter(Boolean);
        if (name && urls.length && !m[name]) m[name] = urls;
      });
    });
    cnrMap = m;
    cnrAt = Date.now();
    return m;
  }

  function matchCnr(map, title) {
    if (!title) return null;
    if (map[title]) return map[title];
    /* 「英语资讯广播」对「英语资讯广播 CGTN Radio」这类后缀差异做宽松匹配 */
    const keys = Object.keys(map);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (k.indexOf(title) === 0 || title.indexOf(k) === 0) return map[k];
    }
    return null;
  }

  /* 一个台的候选直播线路：云听各码率在前，央广公开直链兜底（取不到不阻塞） */
  async function resolveStream(st) {
    const urls = (st.ytUrls || []).slice();
    try {
      const alt = matchCnr(await cnrFallback(), st.title);
      if (alt) alt.forEach(function (u) { if (u && urls.indexOf(u) < 0) urls.push(u); });
    } catch (e) {}
    return urls;
  }

  /* ── 播放曲目构造：广播不是库内文件，player 对 track.radio 走专门分支 ── */
  /* 播放页/播放条要从曲目反查台信息（封面/副标题/节目单），把精简台信息挂在 track 上 */
  function stationMeta(st) {
    return {
      id: String(st.id || ''),
      title: String(st.title || ''),
      sub: String(st.sub || '').trim(),
      image: st.image || '',
      province: st.province || ''
    };
  }

  function liveTrack(st, urls, prog) {
    const meta = programMeta(prog);
    return {
      id: 'radio:' + st.id,
      kind: 'audio',
      radio: true,
      live: true,
      title: st.title,
      sub: st.sub || '',
      image: st.image || '',
      rel: '',
      ext: '',
      albumId: '',
      station: stationMeta(st),
      prog: meta,
      urls: urls && urls.length ? urls : st.ytUrls
    };
  }

  function backTrack(st, prog) {
    return {
      id: 'radio:' + st.id + ':' + prog.id,
      kind: 'audio',
      radio: true,
      live: false,
      title: prog.name,
      sub: st.title,
      /* 回听有节目封面就先用节目封面，没有回退台标；底栏与电台页保持同一张图 */
      image: prog.image || st.image || '',
      rel: '',
      ext: 'm4a',
      albumId: '',
      station: stationMeta(st),
      prog: programMeta(prog),
      duration: Math.max(0, Math.round((prog.end - prog.start) / 1000)),
      directUrl: prog.url,
      urls: prog.urls
    };
  }

  /* ── 最近收听：本地记一份电台级记录（最多 20 条，新的在前），弹层「最近收听」用 ── */
  function recent() {
    try { return FM.store.read('radioRecent') || []; } catch (e) { return []; }
  }
  function pushRecent(st, progName) {
    try {
      const list = recent().filter(function (r) { return r.id !== st.id; });
      list.unshift({ id: st.id, title: st.title, sub: progName || st.sub || '', image: st.image || '', province: st.province || '', t: Date.now() });
      FM.store.write('radioRecent', list.slice(0, 20));
    } catch (e) {}
  }

  /* ── 关注电台：本地记住（和最近收听同一层级，不依赖账号体系） ── */
  function follows() {
    try {
      const list = FM.store.read('radioFollows', []);
      return Array.isArray(list) ? list.map(String) : [];
    } catch (e) { return []; }
  }
  function isFollowed(id) { return follows().indexOf(String(id || '')) >= 0; }
  function toggleFollow(id) {
    const key = String(id || '');
    if (!key) return false;
    const list = follows();
    const at = list.indexOf(key);
    const next = at < 0;
    if (next) list.unshift(key); else list.splice(at, 1);
    try { FM.store.write('radioFollows', list); } catch (e) {}
    return next;
  }

  /* ── HLS 直播：Chromium/WebView 解不了 m3u8，用 hls.js 走 MSE；
        Safari 系原生能播就直接喂 src。多线路按顺序试，fatal 错误换下一条 ── */
  const hlsLive = (function () {
    let inst = null;
    let boundEl = null;   // 当前实例绑在哪个元素上（stopEl 按元素拆，别误拆另一个）
    let nativeOff = null; // 原生（Safari）路径挂在元素上的 error 监听清理
    let token = 0;        // 每次 attach/detach 自增：旧闭包的 fail/事件一律作废
    function detach(el) {
      /* 传了 el 就只在它正是绑定元素时拆 */
      if (el && boundEl && boundEl !== el) return;
      token++;
      if (nativeOff) { try { nativeOff(); } catch (e) {} nativeOff = null; }
      if (inst) { try { inst.destroy(); } catch (e) {} inst = null; }
      boundEl = null;
    }
    function attach(el, urls, onFatal) {
      detach();
      const my = token;
      boundEl = el;
      const list = (urls || []).filter(Boolean);
      if (!list.length) {
        boundEl = null;
        if (onFatal) onFatal(new Error('没有可用的直播线路'));
        return;
      }
      let idx = 0;
      function fail(err) {
        if (my !== token) return;
        idx++;
        if (idx >= list.length) {
          boundEl = null;
          if (onFatal) onFatal(err || new Error('直播线路全部不可用'));
          return;
        }
        start();
      }
      function start() {
        if (my !== token) return;
        const url = list[idx];
        const Hls = window.Hls;
        if (Hls && Hls.isSupported()) {
          const hls = new Hls({
            /* 直播：缓冲目标小一点，起播快；卡顿时由 hls 自己追帧 */
            maxBufferLength: 20,
            liveSyncDurationCount: 3,
            manifestLoadingMaxRetry: 2,
            levelLoadingMaxRetry: 2,
            fragLoadingMaxRetry: 2
          });
          inst = hls;
          /* 致命媒体错误最多救两次（换解码器再救一次），再失败就换线路/报错，
             不无限 recover 卡死在加载态 */
          let mediaRetry = 0;
          hls.on(Hls.Events.ERROR, function (e, data) {
            if (!data || !data.fatal || inst !== hls || my !== token) return;
            if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              if (mediaRetry === 0) { mediaRetry++; try { hls.recoverMediaError(); return; } catch (err) {} }
              else if (mediaRetry === 1) { mediaRetry++; try { hls.swapAudioCodec(); hls.recoverMediaError(); return; } catch (err) {} }
            }
            try { hls.destroy(); } catch (err) {}
            if (inst === hls) inst = null;
            fail(data.err || new Error('直播流错误'));
          });
          hls.loadSource(url);
          hls.attachMedia(el);
        } else if (el.canPlayType && el.canPlayType('application/vnd.apple.mpegurl')) {
          const onErr = function () {
            if (nativeOff) { try { nativeOff(); } catch (e) {} nativeOff = null; }
            fail(el.error);
          };
          nativeOff = function () { el.removeEventListener('error', onErr); };
          el.addEventListener('error', onErr);
          el.src = url;
          el.load();
        } else {
          fail(new Error('当前环境不支持 HLS 直播'));
        }
      }
      start();
    }
    return { attach, detach, get active() { return !!inst; } };
  })();

  FM.ytradio = { stations, radioHot, radioCat, programs, provinces, categories, resolveStream, liveTrack, backTrack, recent, pushRecent, follows, isFollowed, toggleFollow };
  FM.hlsLive = hlsLive;
})();
