/* ── player.js · 播放内核 ─────────────────────────────── */
(function (FM) {
  'use strict';
  const U = FM.util;
  const RATES = [0.75, 1, 1.25, 1.5, 2, 3];

  /* 把倍速吸附到档位表里最接近的一档：旧版本存过 1.75x / 2.5x 这类已删掉的档 */
  function snapRate(r) {
    if (RATES.indexOf(r) >= 0) return r;
    return RATES.reduce(function (best, x) {
      return Math.abs(x - r) < Math.abs(best - r) ? x : best;
    }, RATES[0]);
  }
  const LOOPS = ['all', 'one', 'shuffle', 'off'];
  const LOOP_LABEL = { all: '列表循环', one: '单集循环', shuffle: '随机播放', off: '顺序播放' };
  /* off（顺序播放）不能复用 repeat：和列表循环同图标，用户看不出区别 */
  const LOOP_ICON = { all: 'repeat', one: 'repeat1', shuffle: 'shuffle', off: 'order' };

  /* 音频走独立的 <audio>：安卓 WebView 里那个 <video> 藏在 display:none 的播放页里，
     暂停后再换源经常起不来（要杀掉 App 才能恢复），桌面 Chrome 没这毛病。
     视频仍然用 <video>，media 指向「当前在用的那一个」。 */
  const videoEl = document.getElementById('media');
  /* 安卓壳里音频交给原生 ExoPlayer（FM.nativeAudio 垫片）：
     熄屏 / 后台时 WebView 的 <audio> 会被系统节流，连数据源都建不起来
     （readyState 恒 0、networkState 恒 3），play() 永远不 resolve，
     表现就是「通知栏点播放没声音、进度 0:00」。垫片接口与 <audio> 一致，
     下面这套播放逻辑照旧，只是声音改由原生出。 */
  const audioEl = (window.FM && FM.nativeAudio && FM.nativeAudio.element)
    ? FM.nativeAudio.element()
    : document.getElementById('mediaAudio');
  let media = videoEl;
  const ELS = [videoEl, audioEl].filter(Boolean);

  function stopEl(el) {
    try { el.pause(); } catch (e) {}
    /* HLS 直播挂在 MSE 上：先拆掉 hls 实例再清 src，否则 MediaSource 还占着元素。
       只拆绑定在这个元素上的实例（原生 Safari 路径没有实例，但监听也要清） */
    if (FM.hlsLive) { try { FM.hlsLive.detach(el); } catch (e) {} }
    try { el.removeAttribute('src'); el.load(); } catch (e) {}
  }
  function eachEl(fn) { ELS.forEach(function (el) { try { fn(el); } catch (e) {} }); }

  const ev = U.emitter();

  let queue = [];
  let index = -1;
  let cur = null;
  let objectUrl = null;
  let objectRevoke = null;
  /* 当前源是不是 MediaSource（客户端转码的 wma）：这种地址被元素 load 过一次之后
     就不能再 load 了，Chrome 直接判 MEDIA_ERR_SRC_NOT_SUPPORTED */
  let mediaMse = false;
  let kind = 'audio';          // 当前这一集是音频还是视频
  let loadToken = 0;
  /* 电台直播自动恢复：起播用的带 key 地址会过期，出错后重新取线路再重连。
     radioAutoRecover 只在「用户确实想让它播」时为 true，主动暂停/切换后不再自动拉起。 */
  let radioAutoRecover = false;
  let radioRetry = 0;
  let radioRetryTimer = 0;
  let radioStableTimer = 0;
  const RADIO_RETRY_DELAYS = [800, 2000, 4000];
  let saveAt = 0;
  let remoteSaveAt = 0;   // 上次把进度推给远程服务端的时间
  let xmlySyncAt = 0;     // 上次把喜马拉雅收听进度同步到云端的时间
  let mediaTrackId = null; // media 里实际装着的集；换集过渡期置空，避免把新集进度写成 0
  let savedSig = null;    // 上次落盘的内容指纹，同一位置不重复写
  let prepareCtrl = null; // 当前这次「等转码」的取消句柄，切集时 abort 掉
  let prepareRel = '';    // 正在等的是哪条文件：同一集重载时复用它，别杀刚转了一半的任务
  let pausedAt = 0;       // 上次暂停的时刻，用来判断恢复时要不要回退
  let pausedTrackId = null;
  /* 这次暂停发生时页面在不在前台：后台/失焦时的暂停基本都是被打断（来电、别的 App
     抢音频焦点、拔耳机、锁屏），不是用户在界面上按的，恢复时要重建音频输出（见 needsRearm） */
  let pausedAway = false;
  /* 安卓壳里恢复播放前把数据源重挂一次：WebView 长时间空闲后音频输出可能已经被系统拆掉，
     play() 照样推进进度却没有声音。这个阈值只留给桌面/浏览器——那边没这毛病，
     不必每次恢复都白拉一遍源；壳里按「是否被打断」判断，不看停了几秒 */
  const REARM_AFTER = 5 * 60 * 1000;
  /* 回到前台后的这段时间内恢复也算：坏掉的是音频输出，用户往往是先切回 App 再点播放键 */
  const REARM_GRACE = 2 * 60 * 1000;
  let rearming = false;   // 正在重挂数据源，别被并发的 play() 再来一次
  let loadingForRearm = false; // 仅屏蔽 load() 同步触发的内部 pause
  let playIntent = 0; // 显式暂停递增，用于废弃正在等待的恢复请求
  const NATIVE_OPEN_GAP = 2000;   // 拉起原生播放器的冷却，挡住双击/多入口重复拉起
  let nativeOpenAt = 0;
  let visibleAt = Date.now();
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) visibleAt = Date.now();
  });
  let sleepTimer = null;
  let sleepEnd = 0;
  let sleepMode = 0;        // 0 关闭 / 'time' 定时 / 'chapter' 本集播完
  let sleepTotal = 0;       // 定时总长（毫秒）
  let sleepLeft = 0;
  let fadeOn = false;       // 当前是否处于淡出（音量被临时压低）
  const SLEEP_FADE = 10000;       // 最后 10 秒淡出
  let artCache = new Map();
  let nativeVideo = false;    // 壳内视频交给原生播放器
  let nativePlaying = false;
  let nativeRemoteAt = 0;
  /* 播放页没打开时，视频只用 <audio> 放声音：画面看不见还让 Chromium 解码整幅画面，
     在没硬件加速的机器上很贵（收起播放页后 CPU 居高不下的原因）。 */
  let audioOnly = true;

  /* ── 心动模式队列尾部续播 ──
     只对心动会话生效：ui 通过 setQueue(..., { tail: fn }) 挂上取下一批的函数（返回 Promise<track[]>）。
     其余任何换队列 / 清空 / 停止都会把它摘掉，普通队列行为完全不变。
     取到的新批直接追加到队列尾；失败只通知一次（可手动重试），避免无限请求。 */
  const HEART_TAIL_AHEAD = 3;          // 顺序 / 列表循环：队列只剩最后 3 首时预取
  const HEART_TAIL_SHUFFLE_EVERY = 8;  // 随机：累计播满 8 首触发预取
  const HEART_TAIL_RETRY_MS = 20000;   // 失败 / 空批后的自动重试冷却
  let heartTail = null;

  function setHeartTail(fn) {
    if (typeof fn !== 'function') { clearHeartTail(); return; }
    if (heartTail && heartTail.fn === fn) return;
    const gen = heartTail ? heartTail.gen + 1 : 1;
    heartTail = {
      fn: fn, gen: gen, busy: false, promise: null, waiting: false,
      failedAt: 0, noMoreAt: 0, notified: false, played: 0
    };
  }
  function clearHeartTail() {
    if (heartTail) heartTail.gen++;
    heartTail = null;
  }
  /* 队列已经不含当前曲目（被整体换掉）时摘掉会话，避免把旧批次续进新队列 */
  function heartTailMatches() {
    if (!heartTail || !cur) return false;
    for (let i = 0; i < queue.length; i++) if (queue[i] && queue[i].id === cur.id) return true;
    return false;
  }
  function fetchHeartTail(force) {
    const h = heartTail;
    if (!h) return Promise.resolve(null);
    if (h.busy) return h.promise || Promise.resolve(null);
    const now = Date.now();
    if (!force && ((h.failedAt && now - h.failedAt < HEART_TAIL_RETRY_MS) ||
        (h.noMoreAt && now - h.noMoreAt < HEART_TAIL_RETRY_MS))) {
      return Promise.resolve(null);
    }
    h.busy = true;
    const gen = h.gen;
    h.promise = Promise.resolve().then(function () { return h.fn(); }).then(function (list) {
      if (heartTail !== h || h.gen !== gen) return null;
      h.busy = false; h.promise = null;
      const have = new Set(queue.map(function (t) { return t && t.id; }));
      const fresh = (Array.isArray(list) ? list : []).filter(function (t) {
        return t && t.id && !have.has(t.id);
      });
      if (!fresh.length) { h.noMoreAt = Date.now(); return null; }
      fresh.forEach(function (t) { queue.push(t); });
      h.failedAt = 0; h.noMoreAt = 0; h.notified = false; h.played = 0;
      ev.emit('queue', queue, index);
      return fresh;
    }, function (err) {
      if (heartTail !== h || h.gen !== gen) return null;
      h.busy = false; h.promise = null;
      h.failedAt = Date.now();
      if (!h.notified) { h.notified = true; ev.emit('tailerror', err); }
      return null;
    });
    return h.promise;
  }
  function maybeHeartTailPrefetch(track) {
    const h = heartTail;
    if (!h || !track || cur !== track) return;
    if (track.kind === 'video' || track.radio || !track.music) { clearHeartTail(); return; }
    if (!heartTailMatches()) { clearHeartTail(); return; }
    if (loop === 'one') return;                  // 单曲循环不预取；手动下一首越过末尾时再续
    if (loop === 'shuffle') {
      h.played++;
      if (h.played >= HEART_TAIL_SHUFFLE_EVERY) fetchHeartTail(false);
      return;
    }
    if (queue.length - 1 - index < HEART_TAIL_AHEAD) fetchHeartTail(false);
  }
  function heartTailAtEnd() {
    if (!heartTail || !cur || cur.radio || loop === 'shuffle') return false;
    if (!heartTailMatches()) { clearHeartTail(); return false; }
    return index + 1 >= queue.length;
  }
  /* 队列到末尾：等下一批（或立刻主动取一次），到了就接着播；失败已由 tailerror 通知过 */
  function waitHeartTail() {
    const h = heartTail;
    if (!h || h.waiting) return;
    h.waiting = true;
    const gen = h.gen, at = index, cid = cur ? cur.id : '';
    const p = h.busy ? (h.promise || Promise.resolve(null)) : fetchHeartTail(true);
    Promise.resolve(p).then(function () {
      if (heartTail !== h || h.gen !== gen) return;
      h.waiting = false;
      if (index !== at || (cur ? cur.id : '') !== cid) return;   // 等待期间用户已切歌
      if (index + 1 < queue.length) {
        const n = index + 1;
        load(queue[n], { autoplay: true, seek: 0, index: n, emitQueue: true });
        return;
      }
      ev.emit('end', cur);
    });
  }

  const st = FM.db.state();
  /* 账号级偏好（倍速 / 循环 / 自动回退）以数据库为准，本机只当缓存：
     离线首启动时 DB 还没拉到，先用上次缓存的 prefs */
  const prefCache = (FM.fs && FM.fs.prefsCache && FM.fs.prefsCache()) || {};
  let rate = snapRate(st.rate || prefCache.rate || 1);
  let volume = st.volume == null ? 1 : st.volume;      /* 音量是设备级，不跟账号走 */
  let loop = st.loop || prefCache.loop || 'all';
  let muted = false;
  /* 暂停多久之后恢复才回退：10 秒内基本是误触或短暂中断，退回去反而烦 */
  const AUTO_REWIND_AFTER = 10000;
  let autoRewind = st.autoRewind == null
    ? (prefCache.autoRewind == null ? 10 : (Number(prefCache.autoRewind) || 0))
    : (Number(st.autoRewind) || 0);
  let sleepAuto = st.sleepAuto || { on: false, from: '22:00', to: '07:00', minutes: 30 };

  function persistState(patch) {
    const s = FM.db.state();
    Object.assign(s, patch);
    FM.db.setState(s);
    FM.store.touch('state');
  }

  /* 账号级偏好：本地先落（乐观），再推给数据库；音量 / 睡眠定时是设备级，不进这里 */
  function pushPrefs(patch) {
    try { if (FM.fs && FM.fs.pushMeta) FM.fs.pushMeta({ prefs: patch }); } catch (e) {}
  }

  function setKind(next) {
    if (next === kind) return;
    kind = next;
    ev.emit('kind', kind);
  }

  function once(el, name, timeoutMs) {
    return new Promise(function (res, rej) {
      let done = false, timer = 0;
      function cleanup() {
        el.removeEventListener(name, on);
        el.removeEventListener('error', onErr);
        clearTimeout(timer);
      }
      function on() { if (done) return; done = true; cleanup(); res(); }
      /* 直链过期 / 403 时立刻报错，别让用户干等超时。
         网盘直链要 302 到 CDN，首包可能慢，兜底超时放宽到 15 秒。 */
      function onErr() {
        if (done) return;
        done = true; cleanup();
        const me = el.error || {};
        const code = Number(me.code) || 0;
        /* 4 = 编码/源不支持（视频常见于 H.265/HEVC）；2 = 网络中断（直链失效/上游拒绝）。
           原生音频垫片会带更具体的 message（网络失败 / 播放失败等），优先用它 */
        const msg = me.message || (code === 4
          ? '媒体源或编码不被浏览器支持（视频常见于 H.265），请转成 H.264 后再试'
          : (code === 2 ? '直链加载失败，请重新扫描后再试' : '媒体加载失败，请重试或重新扫描'));
        const err = new Error(msg);
        err.code = 'media';
        err.mediaCode = code;
        rej(err);
      }
      el.addEventListener(name, on);
      el.addEventListener('error', onErr);
      timer = setTimeout(function () { if (done) return; done = true; cleanup(); res(); }, timeoutMs || 15000);
    });
  }

  /* ── 媒体会话封面 ── */
  function artworkFor(album) {
    if (!album) return Promise.resolve(null);
    if (artCache.has(album.id)) return Promise.resolve(artCache.get(album.id));
    /* 抓到的专辑封面直接用，省掉现画一张渐变图 */
    if (album.cover) return Promise.resolve(album.cover);
    return new Promise(function (res) {
      try {
        const c = document.createElement('canvas');
        c.width = c.height = 512;
        const g = c.getContext('2d');
        const cc = U.coverColors(album.seed);
        const grd = g.createLinearGradient(0, 0, 512, 512);
        grd.addColorStop(0, cc[0]);
        grd.addColorStop(1, cc[1]);
        g.fillStyle = grd;
        g.fillRect(0, 0, 512, 512);
        g.fillStyle = 'rgba(255,255,255,.16)';
        g.beginPath(); g.arc(120, 90, 210, 0, Math.PI * 2); g.fill();
        g.fillStyle = 'rgba(255,255,255,.92)';
        g.font = '700 190px "PingFang SC","Microsoft YaHei",sans-serif';
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(U.initials(album.title), 256, 268);
        c.toBlob(function (b) {
          const url = b ? URL.createObjectURL(b) : null;
          if (url) artCache.set(album.id, url);
          res(url);
        }, 'image/png');
      } catch (e) { res(null); }
    });
  }

  /* ── MediaSession ── */
  async function updateSession(track) {
    if (!('mediaSession' in navigator)) return;
    const album = track ? FM.lib.album(track.albumId) : null;
    const isRadio = !!(track && track.radio);
    const isMusic = !!(track && track.music);
    const isXmly = !!(track && track.xmly);
    const isYting = !!(track && track.yting);
    const hasArt = isRadio || isMusic || isXmly || isYting;
    try {
      /* 广播/在线音乐没有本地专辑封面：直接用自带图片当 artwork；artist 用台名/歌手。
         在线音乐取 500y500 缩略图，避免媒体会话 / 锁屏拉几 MB 原图 */
      const rawArt = hasArt ? (track.image || null) : await artworkFor(album);
      const thumbed = !!(rawArt && isMusic && FM.online && FM.online.picFor);
      const art = thumbed ? FM.online.picFor(rawArt, '500y500') : rawArt;
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track ? track.title : '星海 FM',
        artist: isRadio ? (track.sub || '广播') : ((isXmly || isYting) ? (track.sub || '有声书') : (isMusic ? (track.sub || '音乐') : (album ? album.title : ''))),
        album: isYting ? (track.album || '云听有声书') : (isXmly ? (track.album || '喜马拉雅有声书') : (isMusic ? '网易云音乐' : (FM.lib.rootName || '本地资源库'))),
        artwork: art ? [{ src: art, sizes: thumbed ? '500x500' : '512x512', type: /\.png(?:[?#]|$)/i.test(art) ? 'image/png' : 'image/jpeg' }] : []
      });
    } catch (e) {}
  }

  function bindSession() {
    if (!('mediaSession' in navigator)) return;
    const set = function (action, fn) {
      try { navigator.mediaSession.setActionHandler(action, fn); } catch (e) {}
    };
    set('play', () => play());
    set('pause', () => pause());
    set('previoustrack', () => prev());
    set('nexttrack', () => next());
    set('seekbackward', d => seek(media.currentTime - (d.seekOffset || 15)));
    set('seekforward', d => seek(media.currentTime + (d.seekOffset || 15)));
    set('seekto', d => { if (d.seekTime != null) seek(d.seekTime); });
  }

  /* ── 载入音轨 ── */
  /* 源解析成功后才提交当前曲目切换：写 cur / 队列下标并派发 track / queue 事件。
     取源（在线歌曲取链、电台换线路、转码、重签票据）是可能耗时或失败的异步步骤；
     以前在 await 之前就改了 cur 并派发 track，后台节流或取源失败时界面和通知栏
     已切到新曲目，原生 ExoPlayer 却还在放旧曲目。现在旧曲目继续播到新源就绪。 */
  function commitTrack(track, o) {
    const opt = o || {};
    if (cur && cur.id !== track.id) saveProgress(true);
    if (radioStableTimer) { clearTimeout(radioStableTimer); radioStableTimer = 0; }
    if (!opt.radioRetry) {
      if (radioRetryTimer) { clearTimeout(radioRetryTimer); radioRetryTimer = 0; }
      radioRetry = 0;
      radioAutoRecover = false;
    }
    mediaTrackId = null;                                    // 过渡期的 pause/emptied 一律不算
    pausedAt = 0; pausedTrackId = null; pausedAway = false; // 换集不触发自动回退
    if (Array.isArray(opt.queue)) queue = opt.queue;
    if (typeof opt.index === 'number' && opt.index >= 0) index = opt.index;
    /* 心动续播钩子与队列一起提交：取源失败时旧队列保留旧钩子（新钩子不能提前挂到旧队列上） */
    if (opt.tail !== undefined) { if (opt.tail) setHeartTail(opt.tail); else clearHeartTail(); }
    if (opt.emitQueue) ev.emit('queue', queue, index);
    cur = track;
  }

  async function load(track, opts) {
    const o = opts || {};
    const my = ++loadToken;
    if (cur && cur.id !== track.id) saveProgress(true);   // 换集前先把旧集落盘
    /* 壳内视频：整条队列交给原生播放器，网页不碰 <video> */
    if (track.kind === 'video' && FM.android) {
      commitTrack(track, o);
      nativeVideo = true;
      nativePlaying = false;
      try { if (audioEl) stopEl(audioEl); } catch (e) {}
      setKind('video');
      ev.emit('track', track, { restored: !!o.restored });
      updateSession(track);
      /* 选集列表用整张专辑的视频集，保证条目完整（不受当前队列子集影响） */
      const albumAll = FM.lib.albumTracks(track.albumId).filter(function (t) { return t.kind === 'video'; });
      const listSrc = albumAll.length ? albumAll : (queue.length ? queue : [track]);
      let idx = listSrc.findIndex(function (t) { return t.id === track.id; });
      if (idx < 0) idx = 0;
      const list = listSrc.map(function (t) {
        const alb = FM.lib.album(t.albumId);
        return { rel: t.rel, id: t.id, title: t.title, sub: alb ? alb.title : '', libId: FM.lib.libId || '' };
      });
      /* 原生自己会给视频进度落盘；WebView 被节流/回收时网页本地可能落后，
         先把原生那份并进来（按时间戳比新旧），续播点和库里「已看」都用最新值 */
      mergeNativeVideoProgress(track.id);
      const p0 = FM.lib.progressOf(track.id);
      let start0 = o.seek;
      if (start0 == null && p0 && p0.p > 3 && (!p0.d || p0.p < p0.d - 8)) start0 = p0.p;
      FM.android.playVideo({
        list: list,
        index: idx,
        start: Math.max(0, Math.round((start0 || 0) * 1000)),
        autoplay: o.autoplay !== false
      });
      return;
    }
    nativeVideo = false;
    /* 切集就把上一次还在排队的转码取消掉：只让页面「不等了」不够，主进程/服务端
       那边还得停掉 ffmpeg，否则连点几集会在后台排一串没人要的转码，服务端还会
       把 HTTP 连接占满（同域只有 6 条，占满后连播放都会卡住）。
       同一集的重载（收起播放页转 audio、恢复进度）要复用同一个请求：
       杀掉了再重来，等于把刚转的那一半白白丢掉。 */
    const sameTc = !!prepareCtrl && prepareRel === track.rel;
    if (prepareCtrl && !sameTc) {
      try { prepareCtrl.abort(); } catch (e) {}
      prepareCtrl = null;
      prepareRel = '';
    }
    /* restored 决定界面要不要为视频自动展开播放页。setAudioOnly 触发的重载是
       在收起播放页时发生的，不能再让界面把它拉回来。 */
    /* 取直链 + 等 CDN 首包可能有 1~3 秒：先告诉界面进入加载态，别让点了像没反应 */
    ev.emit('loading', true);
    /* 明确不支持的格式（ape / wv）：直接给结论。别放它走到 <audio> 才报
       「播放失败」，更别去转码 —— 转一份要几十秒，等完还不如告诉用户换个文件。 */
    if (FM.media.unsupported(track.ext)) {
      const err = new Error('不支持的文件格式');
      err.code = 'unsupported';
      err.ext = String(track.ext || '').toLowerCase();
      ev.emit('loading', false);
      ev.emit('error', err);
      return;
    }
    let trialChanged = false;
    try {
      /* flv 交给后端先重封装成 mp4：首次要等一会儿，之后同一文件走缓存；
         传 { prepare:true } 是因为时长探测也会调 src()，
         不能让它顺手把整张专辑都转一遍。 */
      const needTc = !track.radio && !track.music && !track.xmly && !track.yting && FM.media.needsTranscode(track.ext);
      let s;
      if (needTc) {
        if (!sameTc) { prepareCtrl = new AbortController(); prepareRel = track.rel; }
        ev.emit('preparing', track);
      } else {
        /* 不需要转码的这一集要顺手把上一次的等待提示收掉：用户可能在上一次转码
           还没结束时就切到了 mp3 集，那层提示是 pointer-events:auto 的，留着会
           一直盖在界面上连点击都拦住（它的 finally 因为切集了不会执行）。 */
        ev.emit('preparing', null);
      }
      try {
        /* 广播曲目：直链已在 track 上（回听 m4a / 直播 m3u8 多线路），
           不走资源库取址与转码。cors 标记让跨域媒体声明 anonymous，频谱才有数据。
           直播恢复/重挂时先刷新线路：旧 URL 的 key 有有效期，重试旧地址只会继续 403 */
        if (track.radio) {
          let refreshed = false;
          /* 启动恢复出来的广播（直播 / 回听）：线路与回听地址都有时效，起播前先刷新一次，
             刷新失败仍退回快照里保存的旧地址再试 */
          if (track.__radioRefresh) {
            track.__radioRefresh = false;
            refreshed = true;
            try {
              if (track.live) {
                if (FM.ytradio && FM.ytradio.refreshLive) await FM.ytradio.refreshLive(track);
              } else if (FM.ytradio && FM.ytradio.refreshBack) {
                await FM.ytradio.refreshBack(track);
              }
            } catch (e) {}
            if (my !== loadToken) return;
          }
          let urls = (track.urls || []).slice();
          if (track.live && o.refresh && !refreshed && FM.ytradio && FM.ytradio.refreshLive) {
            try {
              const fresh = await FM.ytradio.refreshLive(track);
              if (my !== loadToken) return;
              if (fresh && fresh.length) urls = fresh;
            } catch (e) {}
          }
          if (my !== loadToken) return;
          s = {
            url: track.directUrl || urls[0] || '',
            revoke: null, cors: true, hls: !!track.live, urls: urls
          };
        } else if (track.music) {
          /* 在线音乐（网易云）：直链可能已在 track 上，也可能只有曲目号（队列里预生成的曲目）；
             缺直链、超过 10 分钟或重载刷新时现取一次（直链有时效），再免 CORS 直连。
             noCors 让播放器不声明 crossorigin，代价是频谱降级；空直链带回后端的
             中文提示（未登录提示联系管理员 / 需要会员），直接抛给界面 toast。 */
          let murl = track.directUrl || (track.urls && track.urls[0]) || '';
          const murlFresh = !!murl && track.urlAt && (Date.now() - track.urlAt < 10 * 60 * 1000);
          if ((!murl || o.refresh || !murlFresh) && FM.online && FM.online.songUrl && track.mid) {
            let r = null;
            try {
              r = await FM.online.songUrl(track.mid, { level: FM.online.quality ? FM.online.quality() : '' });
            } catch (e) {
              if (my !== loadToken) return;
              throw onlineErr((e && e.message) || '获取在线音乐播放地址失败');
            }
            if (my !== loadToken) return;
            if (r && r.url) {
              murl = r.url;
              track.directUrl = murl;
              track.urls = [murl];
              track.urlAt = Date.now();
              track.br = r.br || 0;
              track.level = r.level || '';
              const wasTrial = !!track.trial;
              track.trial = !!r.trial;
              if (track.trial && !wasTrial) trialChanged = true;
            } else if (r && r.message) {
              throw onlineErr(r.message);
            }
          }
          if (my !== loadToken) return;
          if (!murl) throw onlineErr('这首歌暂无可用音源');
          s = { url: murl, revoke: null, cors: false, noCors: true, urls: [murl] };
        } else if (track.xmly) {
          /* 喜马拉雅有声书：安卓端已下载到本机的优先离线播放；否则按需取签名直链（有过期时间，10 分钟内复用），失败抛中文提示 */
          const xlocal = (!o.xmlyRetry && FM.android && typeof FM.android.xmlyLocalUrl === 'function')
            ? String(FM.android.xmlyLocalUrl(track.trackId) || '') : '';
          let xurl = xlocal;
          if (!xurl) {
            xurl = track.directUrl || (track.urls && track.urls[0]) || '';
            const xFresh = !!xurl && track.urlAt && (Date.now() - track.urlAt < 10 * 60 * 1000);
            if ((!xurl || o.refresh || !xFresh) && FM.xmly && FM.xmly.songUrl && track.trackId) {
              let xr = null;
              try {
                xr = await FM.xmly.songUrl(track.trackId, { quality: FM.xmly.quality ? FM.xmly.quality() : 'auto' });
              } catch (e) {
                if (my !== loadToken) return;
                throw xmlyErr((e && e.message) || '获取有声书播放地址失败');
              }
              if (my !== loadToken) return;
              if (xr && xr.url) {
                xurl = xr.url;
                track.directUrl = xurl;
                track.urls = [xurl];
                track.urlAt = Date.now();
                track.quality = xr.quality || '';
              } else {
                throw xmlyErr('该声音暂无可用音频');
              }
            }
          }
          if (my !== loadToken) return;
          if (!xurl) throw xmlyErr('该声音暂无可用音频');
          s = { url: xurl, revoke: null, cors: false, noCors: true, urls: [xurl] };
        } else if (track.yting) {
          /* 云听有声书：按需现取直链（带时效，10 分钟内复用），失败抛中文提示；一期不开放离线下载 */
          let yurl = track.directUrl || (track.urls && track.urls[0]) || '';
          const yFresh = !!yurl && track.urlAt && (Date.now() - track.urlAt < 10 * 60 * 1000);
          if ((!yurl || o.refresh || !yFresh) && FM.xmly && FM.xmly.songUrl && track.trackId) {
            let yr = null;
            try {
              yr = await FM.xmly.songUrl(track.trackId, { quality: 'auto', source: 'yting' });
            } catch (e) {
              if (my !== loadToken) return;
              throw ytingErr((e && e.message) || '获取云听播放地址失败');
            }
            if (my !== loadToken) return;
            if (yr && yr.url) {
              yurl = yr.url;
              track.directUrl = yurl;
              track.urls = [yurl];
              track.urlAt = Date.now();
              track.quality = yr.quality || '';
            } else {
              throw ytingErr('该节目暂无可用音频');
            }
          }
          if (my !== loadToken) return;
          if (!yurl) throw ytingErr('该节目暂无可用音频');
          s = { url: yurl, revoke: null, cors: false, noCors: true, urls: [yurl] };
        } else {
          s = await FM.fs.src(track.rel, {
            prepare: true,
            signal: prepareCtrl ? prepareCtrl.signal : undefined,
            /* 客户端转码要几十秒：把进度喂给过渡层的百分比文案 */
            onProgress: function (p) {
              if (my !== loadToken) return;
              ev.emit('tcProgress', { pct: Math.round((Number(p) || 0) * 100), track: track });
            }
          });
        }
      } finally {
        /* 切集了就别再关别人的加载态：只有当前这次载入负责收尾 */
        if (needTc && my === loadToken) {
          ev.emit('preparing', null);
          prepareCtrl = null;
          prepareRel = '';
        }
      }
      if (my !== loadToken) { if (s && s.revoke) s.revoke(); return; }
      /* ── 源已就绪，才把新曲目提交给界面 / 通知栏 / 队列下标 ── */
      commitTrack(track, o);
      setKind(track.kind === 'video' ? 'video' : 'audio');
      ev.emit('track', track, { restored: !!o.restored });
      updateSession(track);
      if (trialChanged || track._trialPending) {
        track._trialPending = false;
        if (track.trial) ev.emit('trial', track);
      }
      /* 视频集在播放页收起时走 <audio>：同一个文件，只是不让它解码视频轨道。
         上面 emit('track') 之后界面可能自动展开播放页、把 audioOnly 改回来，所以这里再确认。 */
      const asAudio = audioOnly && track.kind === 'video';
      let want = (track.kind === 'video' && !asAudio) ? videoEl : audioEl;
      /* 无 CORS 头、又是跨源的源：网盘直链，以及本机 127.0.0.1 的已下载文件（APK）。
         这两种源播放时声明 crossorigin 会被浏览器按 CORS 校验拦掉（Chrome 报
         MEDIA_ERR_SRC_NOT_SUPPORTED），表现就是转圈几秒后「播放失败」。 */
      const noCors = !!s && (s.alist || s.local || s.noCors);
      /* 音频元素一旦被 viz 接进 WebAudio 就退不出来，播这类源只会静音：
         这种情况改用 <video> 播同一个文件，保留原生输出（频谱这部分降级）。 */
      if (noCors && want === audioEl && FM.viz && FM.viz.taken && FM.viz.taken(audioEl)) want = videoEl;
      const el = want;
      if (media !== el) { const prev = media; media = el; if (prev) stopEl(prev); }
      /* 同一个地址又来了（重复点同一集 / 恢复播放）：别再来一遍 src + load。
         普通 URL 会被打断重新缓冲；MediaSource 的地址更严重 —— 同一个 MediaSource
         二次 load 会被 Chrome 判 MEDIA_ERR_SRC_NOT_SUPPORTED。 */
      const reuse = !!(objectUrl && objectUrl === s.url && el === media &&
        el.readyState >= 1 && !el.error);
      if (!reuse && objectRevoke) { objectRevoke(); objectRevoke = null; }
      objectUrl = s.url;
      objectRevoke = s.revoke;
      mediaMse = !!(s.mse || s.hls);
      if (!reuse) {
        /* 远程库的媒体是跨源的：不声明 CORS，WebAudio 的 MediaElementSource 会把采样全输出 0（进度条走、没声音）。
           noCors 的源（网盘直链、本机已下载文件）上游/小服务都没有 ACAO 头，声明 anonymous
           会直接加载失败，这里强制不声明（null 是「移除属性」；空串反而是 anonymous）；
           同时打标记，viz 接手前会跳过这个元素。广播媒体域已确认 ACAO:*，走 s.cors 声明。 */
        if (noCors) {
          el.removeAttribute('crossorigin');
          el.dataset.fmNoCors = '1';
        } else {
          el.crossOrigin = (FM.fs.remote || s.cors) ? 'anonymous' : '';
          delete el.dataset.fmNoCors;
        }
        el.playbackRate = rate;
        el.volume = volume;
        el.muted = muted;
        if (s.hls && FM.hlsLive && !el.isNativeAudio) {
          /* 直播：m3u8 交给 hls.js 走 MSE，ytcastmp3 的 .mp3 直连由 hlsLive 走元素 src。
             多线路按序回退（含直连失败/超时），全灭由 onFatal 拒掉这次载入。
             不能用 once(loadedmetadata)：once 遇 element error 会提前 reject 并拆掉监听，
             直连 MP3 失败换到下一条 HLS 后即使成功也等不到 metadata，流程会卡死。
             起播后（settled）再遇 fatal：Promise 已 settle，rej 无效，得显式报错误，
             否则流断成静默停播 */
          let settled = false;
          await new Promise(function (res, rej) {
            const onMeta = function () {
              if (settled) return;
              settled = true;
              el.removeEventListener('loadedmetadata', onMeta);
              res();
            };
            el.addEventListener('loadedmetadata', onMeta);
            FM.hlsLive.attach(el, s.urls && s.urls.length ? s.urls : [objectUrl], function (err) {
              const e = err || new Error('该台暂不可播，请稍后再试');
              el.removeEventListener('loadedmetadata', onMeta);
              if (!settled) { rej(e); return; }
              if (my !== loadToken) return;
              /* 起播后流断了：先自动换新线路重连，重试用尽才报错停播 */
              if (isRadioLive(track)) {
                if (scheduleRadioRecover()) return;
                radioAutoRecover = false;
              }
              ev.emit('loading', false);
              ev.emit('error', e);
            });
          });
        } else if (s.hls && el.isNativeAudio) {
          /* 安卓壳里 audioEl 是原生 ExoPlayer 垫片（没有 MSE / HTMLMediaElement），
             hls.js 的 attachMedia 接不上去，永远不会起播。直播地址直接交给原生：
             m3u8 走 HLS（需壳带 media3-exoplayer-hls），ytcastmp3 的 .mp3 走 progressive，
             多线路按顺序试。旧 APK 没有 HLS 模块：跳过 m3u8 线路，直连 MP3 仍可尝试；
             只有 HLS 线路时给明确结论，别把 m3u8 丢进去等到超时。 */
          const list = (s.urls && s.urls.length) ? s.urls : [objectUrl];
          const canHls = !!(FM.android && FM.android.canRadioHls);
          let lastErr = null, tried = 0, skippedHls = false;
          for (let i = 0; i < list.length; i++) {
            if (my !== loadToken) return;
            const url = list[i];
            if (!isDirectRadioUrl(url) && !canHls) { skippedHls = true; continue; }
            tried++;
            try {
              el.src = url;
              el.load();
              /* 直播线路探测给短超时：一条不通尽快换下一条，别让用户干等 */
              await once(el, 'loadedmetadata', 7000);
              /* once() 超时会直接 resolve（不 reject）：原生这边 readyState 还是 0
                 说明这条路没起来，换下一条 */
              if (el.readyState >= 1) { lastErr = null; break; }
              lastErr = new Error('该台暂不可播，请稍后再试');
              lastErr.code = 'radio';
            } catch (err) { lastErr = err; }
          }
          /* 旧壳跳过过 HLS 线路且最终没播起来：优先给升级提示，别把 no-hls 被直连 MP3 的失败覆盖 */
          if (lastErr || !tried) {
            if (skippedHls && !canHls) {
              const err = new Error('当前 App 版本不支持电台直播，请更新 App 后再试');
              err.code = 'no-hls';
              throw err;
            }
            if (lastErr) throw lastErr;
          }
        } else {
          el.src = objectUrl;
          el.load();
          /* 客户端转码的 wma 走 MSE 边转边播：SourceBuffer 装不下整段，得让转码那边
             知道播放头在哪，才能只喂附近一段、把远处回收掉（见 js/wma.js 的 pump） */
          if (mediaMse && FM.wma && FM.wma.bind) FM.wma.bind(el, objectUrl);
          await once(el, 'loadedmetadata');
        }
        if (my !== loadToken) return;
      }
      ev.emit('loading', false);
      /* 扩展名说是视频、实际只有音轨（或者反过来）时以真实轨道为准。
         asAudio 时用的一定是 <audio>，videoWidth 恒为 0，别拿它把 kind 改掉。 */
      if (!asAudio) setKind(el.videoWidth > 0 ? 'video' : 'audio');
      const dur = isFinite(el.duration) ? el.duration : (track.duration || 0);
      if (dur > 0 && !track.music && !track.xmly && !track.yting) FM.lib.setDuration(track.id, dur);
      const p = track.music ? null : ((track.xmly || track.yting) ? ((FM.xmly && FM.xmly.progressOf) ? FM.xmly.progressOf(track.id) : null) : FM.lib.progressOf(track.id));
      let start = o.seek;
      if (start == null && p && p.p > 3 && (!p.d || p.p < p.d - 8)) start = p.p;
      /* 安卓原生已经在放这一集（页面重载/Activity 重建后接管）：原生位置才是活的，
         别拿本地/服务端稍旧的进度把正在走的位置往回拖 */
      const liveNative = !!(el.isNativeAudio && !el.paused);
      if (start && start > 0 && !liveNative && !track.live) {
        el.currentTime = dur ? Math.min(start, Math.max(0, dur - 1)) : start;
      }
      mediaTrackId = track.id;   // 位置已就位，从这里开始才允许落盘
      ev.emit('time', el.currentTime, dur);
      /* 自动重连途中用户按了暂停：别再抢着起播 */
      if (o.radioRetry && !radioAutoRecover) { ev.emit('loading', false); ev.emit('state', false); return; }
      if (o.autoplay) {
        armRecover(el, my);
        await play();
      } else ev.emit('state', false);
    } catch (e) {
      if (my !== loadToken) return;
      /* 取消（切集 / 收起播放页）不是播放失败，不弹提示 */
      if (e && e.code === 'aborted') { ev.emit('loading', false); return; }
      const sameCur = !!(cur && cur.id === track.id);
      /* 在线曲目取链失败：切到这一集之前旧曲目一直没停（cur 还是旧的），
         别再动旧曲目的媒体与状态，只把 loading 收掉并报错；若是当前这一集
         自身重载失败，才清掉元素上的旧源并把按钮态回到未播放 */
      if (e && (e.code === 'online' || e.code === 'xmly' || e.code === 'yting')) {
        if (sameCur) {
          try { if (media) stopEl(media); } catch (err) {}
          mediaTrackId = null;
          ev.emit('loading', false);
          ev.emit('state', false);
        } else {
          ev.emit('loading', false);
        }
        ev.emit('error', e);
        return;
      }
      /* 在线曲目直链加载/播放失败（CDN 403、签名过期等）：丢掉直链的「新鲜」标记，
         重新取一次新链再试；仍失败就给在线音乐专用提示，不透出「重新扫描」那类本地库文案 */
      if (track.music && e && e.code === 'media') {
        track.urlAt = 0;
        if (!o.onlineRetry) {
          load(track, {
            seek: o.seek, autoplay: o.autoplay, restored: !!o.restored,
            refresh: true, onlineRetry: true, queue: o.queue, index: o.index, emitQueue: o.emitQueue, tail: o.tail
          });
          return;
        }
        ev.emit('loading', false);
        ev.emit('state', false);
        ev.emit('error', onlineErr('在线音乐加载失败，可能直链已过期，请稍后重试'));
        return;
      }
      /* 喜马拉雅直链同理：CDN 403/签名过期时丢掉直链重取一次 */
      if (track.xmly && e && e.code === 'media') {
        track.urlAt = 0;
        if (!o.xmlyRetry) {
          load(track, {
            seek: o.seek, autoplay: o.autoplay, restored: !!o.restored,
            refresh: true, xmlyRetry: true, queue: o.queue, index: o.index, emitQueue: o.emitQueue, tail: o.tail
          });
          return;
        }
        ev.emit('loading', false);
        ev.emit('state', false);
        ev.emit('error', xmlyErr('有声书加载失败，可能直链已过期，请稍后重试'));
        return;
      }
      /* 云听直链同理：CDN 403/过期时丢掉直链重取一次 */
      if (track.yting && e && e.code === 'media') {
        track.urlAt = 0;
        if (!o.ytingRetry) {
          load(track, {
            seek: o.seek, autoplay: o.autoplay, restored: !!o.restored,
            refresh: true, ytingRetry: true, queue: o.queue, index: o.index, emitQueue: o.emitQueue, tail: o.tail
          });
          return;
        }
        ev.emit('loading', false);
        ev.emit('state', false);
        ev.emit('error', ytingErr('云听有声书加载失败，可能直链已过期，请稍后重试'));
        return;
      }
      /* 直播自动重连的这一次也失败了：继续退避重试，重试用尽再报错 */
      if (isRadioLive(track) && o.radioRetry) {
        if (scheduleRadioRecover()) return;
        radioAutoRecover = false;
      }
      ev.emit('loading', false);
      ev.emit('error', e);
    }
  }

  function isRadioLive(t) { return !!(t && t.radio && t.live); }
  function isDirectRadioUrl(u) { return /\.mp3(\?|$)/i.test(String(u || '')); }
  function onlineErr(msg) {
    const e = new Error(msg || '在线音乐播放失败');
    e.code = 'online';
    return e;
  }
  function xmlyErr(msg) {
    const e = new Error(msg || '有声书播放失败');
    e.code = 'xmly';
    return e;
  }
  function ytingErr(msg) {
    const e = new Error(msg || '云听有声书播放失败');
    e.code = 'yting';
    return e;
  }
  function trackProgressOf(t) {
    if (!t) return null;
    if (t.xmly || t.yting) return (FM.xmly && FM.xmly.progressOf) ? FM.xmly.progressOf(t.id) : null;
    return FM.lib.progressOf(t.id);
  }

  /* ── 下一首在线音乐直链预取 ──
     后台熄屏时网易云取链要在 WebView 里发网络请求，可能被系统节流几十秒；
     正在播这首（CPU / 网络都醒着）时先把下一首的直链取好，蓝牙/锁屏按下一首
     时直接有新鲜地址，load() 不必卡在 await 取链上，界面与原生 ExoPlayer 一起切。 */
  function storeOnlineUrl(track, r) {
    if (!track || !r || !r.url) return false;
    track.directUrl = r.url;
    track.urls = [r.url];
    track.urlAt = Date.now();
    track.br = r.br || 0;
    track.level = r.level || '';
    track.trial = !!r.trial;
    if (track.trial) track._trialPending = true;
    /* 下一首直链到手：把新的相邻曲目提示推给原生（熄屏 / 蓝牙切歌直接用） */
    try { ev.emit('navhint'); } catch (e) {}
    return true;
  }
  function prefetchNextOnline() {
    if (!FM.online || typeof FM.online.songUrl !== 'function') return;
    if (!cur || loop === 'one') return;
    const n = pickNext(true);
    if (n < 0) return;
    const t = queue[n];
    if (!t || t === cur || !t.music || !t.mid || t._prefetching) return;
    const murl = t.directUrl || (t.urls && t.urls[0]) || '';
    if (murl && t.urlAt && Date.now() - t.urlAt < 9 * 60 * 1000) return;
    t._prefetching = true;
    let p;
    try {
      p = FM.online.songUrl(t.mid, { level: FM.online.quality ? FM.online.quality() : '' });
    } catch (e) { t._prefetching = false; return; }
    Promise.resolve(p).then(function (r) {
      t._prefetching = false;
      storeOnlineUrl(t, r);
    }, function () { t._prefetching = false; });
  }

  /* 下一章有声书直链预取：熄屏/后台时尽量别等取链 */
  function storeXmlyUrl(track, r) {
    if (!track || !r || !r.url) return false;
    track.directUrl = r.url;
    track.urls = [r.url];
    track.urlAt = Date.now();
    track.quality = r.quality || '';
    try { ev.emit('navhint'); } catch (e) {}
    return true;
  }
  function prefetchNextXmly() {
    if (!FM.xmly || typeof FM.xmly.songUrl !== 'function') return;
    if (!cur || loop === 'one') return;
    const n = pickNext(true);
    if (n < 0) return;
    const t = queue[n];
    if (!t || t === cur || !(t.xmly || t.yting) || !t.trackId || t._prefetching) return;
    if (t.xmly && FM.android && typeof FM.android.xmlyLocalUrl === 'function' && FM.android.xmlyLocalUrl(t.trackId)) return;
    const xurl = t.directUrl || (t.urls && t.urls[0]) || '';
    if (xurl && t.urlAt && Date.now() - t.urlAt < 9 * 60 * 1000) return;
    t._prefetching = true;
    let p;
    try {
      p = t.yting
        ? FM.xmly.songUrl(t.trackId, { quality: 'auto', source: 'yting' })
        : FM.xmly.songUrl(t.trackId, { quality: FM.xmly.quality ? FM.xmly.quality() : 'auto' });
    } catch (e) { t._prefetching = false; return; }
    Promise.resolve(p).then(function (r) {
      t._prefetching = false;
      storeXmlyUrl(t, r);
    }, function () { t._prefetching = false; });
  }

  /* ── 原生切歌提示（AudioNav）──
     网页队列 / 预取直链变化时，把已解析好可播源的前一首、后一首与「播完自动续播」
     的目标推给原生。熄屏 / 后台 / 蓝牙按键时原生直接切 ExoPlayer 并刷通知栏，不再
     等 WebView 回环取链；原生切换后再用 nativeAdvanced() 通知网页对齐队列下标。 */
  const NAV_FRESH_MS = 10 * 60 * 1000;
  function navSource(t) {
    if (!t || t.radio || t.kind === 'video') return null;
    if (FM.fs && FM.fs.isAlist) return null;   // 网盘库要现取签名直链，交给网页处理
    if (t.music) {
      const u = t.directUrl || (t.urls && t.urls[0]) || '';
      if (!u || !t.urlAt || Date.now() - t.urlAt >= NAV_FRESH_MS) return null;
      return { track: t, rel: u };
    }
    if (t.xmly || t.yting) {
      if (t.xmly && FM.android && typeof FM.android.xmlyLocalUrl === 'function') {
        const lu = FM.android.xmlyLocalUrl(t.trackId);
        if (lu) return { track: t, rel: lu };
      }
      const u = t.directUrl || (t.urls && t.urls[0]) || '';
      if (!u || !t.urlAt || Date.now() - t.urlAt >= NAV_FRESH_MS) return null;
      return { track: t, rel: u };
    }
    if (!t.rel) return null;
    return { track: t, rel: t.rel };
  }

  /* 只读判断是否在心动队尾（不能在这里调 heartTailAtEnd：它会在队列未同步时把钩子清掉） */
  function navHeartAtEnd() {
    if (!heartTail || !cur || cur.radio || loop === 'shuffle') return false;
    if (!heartTailMatches()) return false;
    return index + 1 >= queue.length;
  }

  function navHints() {
    const out = { speed: rate, prev: null, next: null, auto: 'js' };
    if (!cur || !queue.length) return out;
    const ci = queue.indexOf(cur);
    if (ci < 0) return out;
    let ix = index;
    if (ix < 0 || ix >= queue.length || queue[ix] !== cur) ix = ci;
    if (cur.radio || cur.kind === 'video') return out;
    /* 上一首的目标与 stepPrev(false) 一致：首条时列表循环回绕，否则回到首条 */
    let pn = ix - 1;
    if (pn < 0) pn = loop === 'all' ? queue.length - 1 : 0;
    out.prev = navSource(queue[pn]);
    const tailEnd = navHeartAtEnd();
    /* 下一首与 next() 手动切歌一致（心动队尾要异步取批次，交回网页） */
    if (!tailEnd) {
      const nn = pickNext(true);
      if (nn >= 0) out.next = navSource(queue[nn]);
    }
    /* 播完自动续播：单曲循环 / 定时本集播完 / 心动队尾续批交给网页原始逻辑 */
    if (sleepMode !== 'chapter' && loop !== 'one' && !tailEnd) {
      const an = pickNext(true);
      if (an >= 0) {
        const src = navSource(queue[an]);
        if (src) out.auto = src;
      }
    }
    return out;
  }

  /* 原生已自己切到 target 对应的曲目（播完续下一首 / 蓝牙上一首下一首）：
     同步网页的当前曲目、队列下标与垫片归属，不重新触发 audioLoad。 */
  function nativeAdvanced(target, cause) {
    if (!target || !target.id) return false;
    const old = cur;
    if (old && old.id === target.id) {
      /* 同一条重播（单曲列表循环等）：仍按播完算一次已完成 */
      if (cause === 'ended') {
        saveProgress(true);
        if (!old.music && !old.xmly && !old.yting) {
          const d = old.duration || (media && isFinite(media.duration) ? media.duration : 0) || 0;
          FM.lib.setProgress(old.id, d, d, true);
        }
      }
      return true;
    }
    if (cause === 'ended') {
      saveProgress(true);
      if (old && !old.music && !old.xmly && !old.yting) {
        const d = old.duration || (media && isFinite(media.duration) ? media.duration : 0) || 0;
        FM.lib.setProgress(old.id, d, d, true);
      }
    } else if (old) {
      saveProgress(true);
    }
    let idx = -1;
    /* 队列里可能有重复曲目（同一首歌排了多次）：按切歌方向找最近的那一项 */
    if (cause === 'prev') {
      for (let i = index - 1; i >= 0; i--) {
        if (queue[i] && queue[i].id === target.id) { idx = i; break; }
      }
    } else {
      for (let i = index + 1; i < queue.length; i++) {
        if (queue[i] && queue[i].id === target.id) { idx = i; break; }
      }
    }
    if (idx < 0) idx = queue.findIndex(function (t) { return t && t.id === target.id; });
    let track = idx >= 0 ? queue[idx] : null;
    if (!track && FM.lib && FM.lib.track) track = FM.lib.track(target.id);
    if (!track && String(target.id).indexOf('music:netease:') === 0 && FM.online && FM.online.buildTrack) {
      track = FM.online.buildTrack({
        id: String(target.id).slice('music:netease:'.length),
        name: target.title || '',
        artist: [target.sub || ''],
        pic: target.cover || ''
      }, { url: target.rel || '' });
    }
    if (!track) {
      track = {
        id: target.id, title: target.title || '', sub: target.sub || '',
        image: target.cover || '', pic: target.cover || '', rel: target.rel || '',
        kind: 'audio', albumId: ''
      };
    }
    if (idx < 0) {
      queue.push(track);
      idx = queue.length - 1;
    }
    queueRestored = false;
    if (radioStableTimer) { clearTimeout(radioStableTimer); radioStableTimer = 0; }
    if (radioRetryTimer) { clearTimeout(radioRetryTimer); radioRetryTimer = 0; }
    radioRetry = 0;
    radioAutoRecover = false;
    pausedAt = 0; pausedTrackId = null; pausedAway = false;
    index = idx;
    cur = track;
    const rel = String(target.rel || track.rel || '');
    objectUrl = rel;
    objectRevoke = null;
    mediaMse = false;
    /* 先切垫片归属与源地址，原生状态回推才能被认到新曲目上 */
    try { if (FM.nativeAudio && FM.nativeAudio.setTrack) FM.nativeAudio.setTrack(track, rel); } catch (e) {}
    mediaTrackId = track.id;
    setKind(track.kind === 'video' ? 'video' : 'audio');
    ev.emit('loading', false);
    ev.emit('queue', queue, index);
    ev.emit('track', track, { restored: false });
    updateSession(track);
    ev.emit('time', 0, track.duration || 0);
    ev.emit('state', true);
    ev.emit('navhint');
    try { prefetchNextOnline(); } catch (e) {}
    try { prefetchNextXmly(); } catch (e) {}
    return true;
  }

  /* 电台直播已建立播放后断流/出错：重新取新线路并重连（指数退避，最多 3 次）。
     返回 false 表示不再重试（已暂停/已切集/次数用尽），由调用方走报错流程。 */
  function scheduleRadioRecover() {
    if (!isRadioLive(cur) || !radioAutoRecover) return false;
    if (radioRetryTimer) return true;
    if (radioRetry >= RADIO_RETRY_DELAYS.length) return false;
    const my = loadToken, id = cur.id;
    const delay = RADIO_RETRY_DELAYS[radioRetry++];
    radioRetryTimer = setTimeout(function () {
      radioRetryTimer = 0;
      if (my !== loadToken || !cur || cur.id !== id) return;
      const at = media.currentTime || 0;
      load(cur, { seek: at, autoplay: true, restored: true, refresh: true, radioRetry: true });
    }, delay);
    return true;
  }

  /* 稳定播满 5 秒就把重试计数清零：下次过了很久再断（比如 key 过期）仍能重新获得
     完整的重试机会；连续快速失败则不会无限重试。 */
  function markRadioStable() {
    if (radioStableTimer) clearTimeout(radioStableTimer);
    radioStableTimer = setTimeout(function () {
      radioStableTimer = 0;
      if (isRadioLive(cur) && media.src && !media.paused) radioRetry = 0;
    }, 5000);
  }

  function cancelRadioRetry() {
    if (radioRetryTimer) { clearTimeout(radioRetryTimer); radioRetryTimer = 0; }
    radioRetry = 0;
  }

  function clearRadioRecover() {
    cancelRadioRetry();
    if (radioStableTimer) { clearTimeout(radioStableTimer); radioStableTimer = 0; }
    radioAutoRecover = false;
  }

  /* 安卓 WebView 上偶发「换源后 play() 一直不落地」：进度不动、没有声音也不报错。
     2 秒还没起来就把数据源重挂一次，只试一次，正常播放时不会走到这里。 */
  function armRecover(el, my) {
    setTimeout(function () {
      if (my !== loadToken || !cur) return;
      if (!el.paused || el.error || el.readyState >= 2) return;
      /* MediaSource 的地址 load 一次就废了：这里重挂只会把刚建好的管线打坏，
         慢网络下还不如让它继续等（首块 0.6 秒，真卡住用户会自己重试） */
      if (mediaMse) return;
      try { el.load(); el.play(); } catch (e) {}
    }, 2000);
  }

  /* 播放页收起 / 展开时切换承载媒体。
     收起后换 <audio> 播同一个文件：Chromium 没有视频渲染目标就不会去解码画面，
     只剩音轨。位置和播放状态原样接过去，界面上看起来只是换了个标签。 */
  function setAudioOnly(on) {
    on = !!on;
    if (on === audioOnly) return;
    audioOnly = on;
    if (nativeVideo || !cur || cur.kind !== 'video' || !media.src) return;
    const pos = media.currentTime || 0;
    const wasPlaying = !media.paused;
    /* restored: true —— 这是同一集的重新载入，界面别把视频播放页又弹开 */
    load(cur, { seek: pos, autoplay: wasPlaying, restored: true });
  }

  /* ── 停止并清空（切换资源库时用） ── */
  function stop() {
    /* 作废还在取源中的切集：否则它稍后返回仍会把新源挂上并起播 */
    loadToken++;
    if (cur) saveProgress(true);
    /* 切库/清空时把还在排队的转码也撤掉：资源库都换了，转出来的文件没人要 */
    if (prepareCtrl) { try { prepareCtrl.abort(); } catch (e) {} prepareCtrl = null; prepareRel = ''; }
    mediaTrackId = null;
    pausedAt = 0; pausedTrackId = null; pausedAway = false;
    clearRadioRecover();
    clearHeartTail();
    clearSavedOther();
    eachEl(stopEl);
    queue = [];
    index = -1;
    cur = null;
    ev.emit('loading', false);
    ev.emit('stop');
    ev.emit('queue', queue, index);
  }

  /* ── 播放控制 ── */
  /* 被打断之后恢复播放：安卓壳里 Chromium 的音频输出可能已经被拆掉了，
     play() 照样落地、进度照走、通知栏也显示在播，但一点声音都没有。
     网页层拿不到「是否真的出声」（壳里 WebAudio 是禁用的），只能先重挂一次数据源，
     让解码/输出管线重建。
     返回 false = 这次别再由调用方起播：期间用户切了集 / 按了暂停，或者原地重挂失败、
     已经改成整条重新载入（load 自己会接着播）。 */
  async function rearm(el, my, at, intent) {
    const pos = el.currentTime || 0;
    const r0 = el.playbackRate;
    let ok = false;
    /* MediaSource 的地址 el.load() 之后就废了（Chrome 直接 error 4），只能整条
       重新载入：这时 FM.fs.src 会命中刚转好的整段缓存，秒开且能任意 seek */
    if (mediaMse) { reloadAt(pos); return false; }
    /* load() 触发的 pause 是异步派发的，只把标记包在 load() 这一行没用：
       事件会在下面 await 期间才到，被当成「用户暂停」并把这次恢复取消掉
       （表现就是锁屏后点播放没反应）。改成在整个等待窗口内屏蔽，
       窗口结束再复位——用户在这段时间真的按了暂停，由 intent 校验兜住。 */
    loadingForRearm = true;
    try {
      el.load();
      await once(el, 'loadedmetadata');
      ok = el.readyState >= 1;
    } catch (e) {
      ok = false;
    } finally {
      loadingForRearm = false;
    }
    /* 期间用户切了集 / 按了暂停：这次恢复作废，别再去拉源、也别硬起播 */
    if (intent !== playIntent || my !== loadToken || el !== media || pausedAt !== at) return false;
    /* 元数据没到（超时/源失效）：别拿着死管线硬起播，改成完整重载一次 ——
       顺便让 FM.fs.src 重新签一遍地址（后台停久了签名 URL 可能已经过期） */
    if (!ok) { reloadAt(pos); return false; }
    const d = el.duration;
    const to = (isFinite(d) && d > 0) ? Math.min(pos, Math.max(0, d - 0.5)) : pos;
    if (to > 0) { try { el.currentTime = to; } catch (e) {} }
    el.playbackRate = r0;
    ev.emit('time', el.currentTime, isFinite(d) ? d : 0);
    return true;
  }

  /* 原地重挂失败时的兜底：整条重新载入。会重新走一次 FM.fs.src（拿到新地址），
     位置沿用重挂前的那一处；restored: true 让界面别把视频播放页又弹开。
     电台直播要顺手刷新线路（旧 URL 的签名可能已经过期）。 */
  function reloadAt(pos) {
    if (!cur) return;
    load(cur, { seek: pos, autoplay: true, restored: true, refresh: isRadioLive(cur) || !!(cur && (cur.music || cur.xmly || cur.yting)) });
  }

  /* 播放服务被系统/省电策略掐掉后再恢复：<audio> 里的 src 还在，但元素已经
     掉到 NETWORK_NO_SOURCE，duration 也丢了。这种状态原地 load() 救不回来，
     必须整条重取一次源（新地址还会顺带续上后台期间可能过期的签名）。 */
  function deadSource() {
    return media.networkState === 3 || (media.readyState === 0 && !isFinite(media.duration));
  }

  /* 这次恢复要不要重挂数据源。判据是「这次暂停是不是被打断的」，不是「停了多久」：
     来电、别人放语音、拔耳机这类打断常常只有几秒到几十秒，用时间阈值只会把真正
     要修的情况挡在外面（短打断后恢复 = 进度在走、一点声音都没有）。
       页面还在后台时恢复：通知栏 / 锁屏 / 耳机键都在这个时候按下，一律重挂；
       暂停发生在后台或失焦时：系统打断，切回 App 再点播放键同样要重挂。
     桌面/浏览器没有这个毛病，仍按原来的长时间暂停判断，不白拉一遍源。 */
  function needsRearm() {
    if (rearming || !media.paused || !cur || pausedTrackId !== cur.id) return false;
    /* A notification play can wake a background WebView whose pause event was
       suspended. In that case pausedAt is still zero, so hidden Android playback
       must rearm the output pipeline even without a recorded pause timestamp. */
    if (window.fmAndroid && document.hidden) return true;
    if (!pausedAt) return false;
    if (window.fmAndroid && pausedAway) return true;
    if (Date.now() - pausedAt < REARM_AFTER) return false;
    return document.hidden || (Date.now() - visibleAt < REARM_GRACE);
  }

  /* 壳内视频：原生播放页已经不在了（被系统回收 / 被 MainActivity 清栈），
     网页这边却还停在「视频交给原生」，底栏播放键、封面点击就全都没反应。
     这种按当前队列和进度把原生播放页重新拉起来；页面还在（后台放着）就什么都不做。
     opts.autoplay：点播放键要接着播；点封面只是回到界面，别硬起播。 */
  function openNative(opts) {
    const o = opts || {};
    if (!FM.android || !cur || cur.kind !== 'video') return false;
    if (FM.android.videoAlive()) return false;
    /* 原生页从 startActivity 到 onCreate 登记 current 有几百毫秒空窗，双击/多入口
       会在这里各拉一次；singleTop 会让第二次走 onNewIntent 从头重播，先挡一下 */
    if (Date.now() - nativeOpenAt < NATIVE_OPEN_GAP) return false;
    nativeOpenAt = Date.now();
    nativeVideo = false;
    nativePlaying = false;
    ev.emit('state', false);
    load(cur, { autoplay: o.autoplay !== false });
    return true;
  }

  async function play() {
    if (!cur) return;
    if (nativeVideo) { openNative({ autoplay: true }); return; }
    /* 自动重连已经放弃后用户再次点播放：重新给一轮重试机会 */
    if (isRadioLive(cur) && !radioAutoRecover) radioRetry = 0;
    radioAutoRecover = isRadioLive(cur);
    /* 重挂还没结束又来一次 play：等这一次，别直接放弃（任务栏连点很常见，
       直接 return 会让通知卡片停在 0:00 且再也不会起播） */
    if (rearming) {
      const t0 = Date.now();
      while (rearming && Date.now() - t0 < 20000) {
        await new Promise(function (r) { setTimeout(r, 60); });
      }
      if (rearming) return;
    }
    const intent = playIntent;
    /* 取链失败（如在线曲目无音源）后 media 里可能还挂着上一首的地址：
       只清了 loading 没换源，这时直接 media.play() 会把上一首放出来。
       media 里装的不就是当前这一集时，整条重新载入一次 */
    if (!media.src || mediaTrackId !== cur.id) { await load(cur, { autoplay: true }); return; }
    /* 元素已经在后台掉线（NETWORK_NO_SOURCE / 元数据丢了）：原地 load() 用的是
       同一个旧地址，在熄屏休眠后网络刚恢复的窗口里还会失败。整条重新取一次源，
       顺便让 FM.fs.src 重新签地址，位置沿用当时听到的那一处。 */
    if (deadSource()) {
      const at = media.currentTime || 0;
      const saved = trackProgressOf(cur);
      reloadAt(at > 0 ? at : (saved && saved.p) || 0);
      return;
    }
    if (needsRearm()) {
      rearming = true;
      try {
        if (!(await rearm(media, loadToken, pausedAt, intent))) return;
      } finally {
        rearming = false;
      }
    }
    if (intent !== playIntent) return; // 等待期间用户按了暂停
    try {
      await media.play();
      prefetchNextOnline();
      prefetchNextXmly();
    } catch (e) {
      if (e && e.name !== 'AbortError') ev.emit('error', e);
    }
  }

  function pause() {
    playIntent++;
    radioAutoRecover = false;
    cancelRadioRetry();
    if (radioStableTimer) { clearTimeout(radioStableTimer); radioStableTimer = 0; }
    if (nativeVideo) return;
    if (media.src) media.pause();
  }

  function toggle() {
    if (!cur) return;
    if (nativeVideo) { openNative({ autoplay: true }); return; }
    if (media.paused) play(); else pause();
  }

  function seek(t) {
    if (nativeVideo) return;
    if (!media.src || !isFinite(media.duration)) return;
    media.currentTime = U.clamp(t, 0, media.duration || 0);
    ev.emit('time', media.currentTime, media.duration);
    saveProgress(true, false);   // 拖动后立刻落盘；远程仍按 10 秒节流，别按一下推一次
    pausedAt = 0; pausedTrackId = null; pausedAway = false;   // 用户自己选的位置，恢复时别再回退
  }

  function seekRatio(r) {
    if (!media.src || !isFinite(media.duration)) return;
    seek((media.duration || 0) * U.clamp(r, 0, 1));
  }

  function jumpBy(dt) { seek((media.currentTime || 0) + dt); }

  /* ── 当前队列持久化（按用户 + 库）──
     队列以前只在内存里，刷新 / 换设备就没了。现在变化 1 秒后推给数据库，
     启动时先按本机缓存撑起来，服务端下发后再校正。 */
  let queueSaveTimer = 0;
  let queueRestored = false;   /* 当前队列来自持久化，不是用户刚点的 */
  function saveQueueSoon() {
    clearTimeout(queueSaveTimer);
    queueSaveTimer = setTimeout(function () {
      if (!queue.length) return;
      /* 在线音乐队列不在资源库里：别把它的曲目号写进活动库的持久化队列（重启后也恢复不了，
         还会把原来的有声书队列顶掉） */
      if (queue.some(function (t) { return t && (t.music || t.xmly || t.yting); })) return;
      try {
        if (FM.fs && FM.fs.pushMeta) {
          FM.fs.pushMeta({ queue: { tracks: queue.map(function (t) { return t.id; }), position: index } });
        }
      } catch (e) {}
    }, 1000);
  }
  function restoreQueue(saved, opts) {
    const o = opts || {};
    if (!saved || !Array.isArray(saved.tracks) || !saved.tracks.length) return false;
    /* 正在放就别动；用户刚手动换过队列也保留（服务端下发的旧值不覆盖） */
    if (!media.paused && media.src) return false;
    if (queue.length && !o.force && !queueRestored) return false;
    const list = saved.tracks.map(function (id) { return FM.lib.track(id); }).filter(Boolean);
    if (!list.length) return false;
    const pos = Math.max(0, Math.min(list.length - 1, Number(saved.position) || 0));
    const same = queue.length === list.length && queue.every(function (t, i) { return t.id === list[i].id; });
    if (same && index === pos) return false;
    clearHeartTail();
    queue = list;
    index = pos;
    queueRestored = true;
    ev.emit('queue', queue, index);
    /* 底栏：还没有当前曲目时，用队列里那一集撑起来（不自动播放） */
    if (!cur) {
      cur = queue[index];
      setKind(cur.kind === 'video' ? 'video' : 'audio');
      ev.emit('track', cur, { restored: true });
      /* 没进度就什么都不发：发 0 会把别处刚画好的位置抹成 0:00 */
      const p = FM.lib.progressOf(cur.id);
      if (p && p.p > 0) ev.emit('time', p.p, cur.duration || p.d || 0);
      updateSession(cur);
    }
    return true;
  }

  /* 清空队列：正在放就先停，同时把数据库里那份也清掉（否则换设备又恢复旧队列）。
     「上次收听」一并清掉，不然下次启动 restoreLast 又会把整张专辑塞回来 */
  function clearQueue() {
    /* 无条件停：清空列表后底栏还留着上一集、点下一集又没反应，很容易以为坏了 */
    stop();
    queue = [];
    index = 0;
    queueRestored = false;
    ev.emit('queue', queue, 0);
    try {
      if (FM.fs && FM.fs.pushMeta) FM.fs.pushMeta({ queue: { tracks: [], position: 0 } });
      if (FM.fs && FM.fs.clearLastTrack) FM.fs.clearLastTrack();
    } catch (e) {}
  }

  /* 服务端 / 桌面下发的账号级偏好：只改运行时，不再回推（fs 已写本地 state） */
  function applyPrefs(prefs) {
    if (!prefs || typeof prefs !== 'object') return;
    if (prefs.rate != null) {
      rate = snapRate(prefs.rate);
      eachEl(function (el) {
        el.playbackRate = rate;
        el.preservesPitch = true;
        el.mozPreservesPitch = true;
        el.webkitPreservesPitch = true;
      });
      ev.emit('rate', rate);
    }
    if (prefs.loop != null && LOOP_LABEL[prefs.loop]) {
      loop = prefs.loop;
      ev.emit('loop', loop);
    }
    if (prefs.autoRewind != null) {
      autoRewind = Math.max(0, Math.round(Number(prefs.autoRewind) || 0));
      ev.emit('rewindset', autoRewind);
    }
  }

  /* 只换队列不重新载入当前曲目：电台页加载完节目单后，把「只有一台」的队列补成
     当天可播节目队列，正在播的直播/回听不受打扰 */
  function replaceQueue(list, i) {
    clearHeartTail();
    queue = (list || []).slice();
    index = Math.max(0, Math.min(queue.length - 1, Number(i) || 0));
    /* 队列补全用新构造的曲目对象替换队列项时，同步把 cur 指到同一个对象，
       否则 tick 更新的是旧对象、queue[index] 留着旧节目信息，切走再回来会显示过期数据 */
    if (cur && queue[index] && queue[index].id === cur.id) cur = queue[index];
    queueRestored = false;
    ev.emit('queue', queue, index);
  }

  function setQueue(list, i, opts) {
    queueRestored = false;      /* 用户主动排的队列：服务端下发不再覆盖 */
    const o = opts || {};
    const nextQueue = list.slice();
    const at = (typeof i === 'number' && i >= 0 && i < nextQueue.length) ? i : -1;
    /* 在同一队列里换曲（播放列表面板点行 / 上一首）默认沿用当前心动会话；显式传 tail:null 才摘掉 */
    const keepTail = o.tail !== undefined ? o.tail : ((cur && nextQueue.some(function (t) { return t && t.id === cur.id; })) ? (heartTail ? heartTail.fn : null) : null);
    if (o.silent) {
      /* 心动会话：只有显式带了 tail 取批函数才挂上，其它任何 setQueue 都会摘掉 */
      if (keepTail) setHeartTail(keepTail); else clearHeartTail();
      queue = nextQueue;
      index = i;
      cur = queue[index] || null;
      ev.emit('track', cur, { restored: true });
      updateSession(cur);
      ev.emit('time', 0, cur ? (cur.duration || 0) : 0);
      ev.emit('state', false);
      ev.emit('queue', queue, index);
      return;
    }
    /* 非静默：新队列与下标等新曲目取源成功后再提交（失败时旧队列 / 旧曲目原样保留）。
       心动 tail 也一样随队列提交，取源失败时不能提前挂到旧队列上 */
    if (at >= 0) {
      load(nextQueue[at], {
        autoplay: o.autoplay !== false,
        queue: nextQueue, index: at, emitQueue: true,
        tail: keepTail || null
      });
    } else {
      if (keepTail) setHeartTail(keepTail); else clearHeartTail();
      queue = nextQueue;
      index = i;
      ev.emit('queue', queue, index);
    }
  }

  function playAlbum(albumId, trackId) {
    const list = FM.lib.albumTracks(albumId);
    if (!list.length) return;
    let i = 0;
    if (trackId) i = Math.max(0, list.findIndex(t => t.id === trackId));
    setQueue(list, i, { autoplay: true });
  }

  function addToQueue(list) {
    if (!list || !list.length) return;
    if (!queue.length) { setQueue(list, 0, { autoplay: true }); return; }
    queueRestored = false;
    const have = new Set(queue.map(t => t.id));
    list.forEach(function (t) { if (!have.has(t.id)) { queue.push(t); have.add(t.id); } });
    ev.emit('queue', queue, index);
  }

  /* 「下一首播放」：插到当前曲目之后，已在队列里的跳过；空队列直接作为新队列从头播。
     返回实际插入的曲目（取源仍走下一首的 load，不在插入时切歌）。 */
  function playNext(list) {
    /* 传入列表自身可能带重复 id / 无 id 项：先去重过滤，空队列分支同样适用 */
    const add = [];
    const seen = new Set();
    (list || []).forEach(function (t) {
      if (!t || !t.id || seen.has(t.id)) return;
      seen.add(t.id);
      add.push(t);
    });
    if (!add.length) return [];
    if (!queue.length) {
      setQueue(add.slice(), 0, { autoplay: true });
      return add.slice();
    }
    queueRestored = false;
    const have = new Set(queue.map(t => t.id));
    const fresh = add.filter(t => !have.has(t.id));
    if (!fresh.length) return [];
    const at = cur ? queue.indexOf(cur) : -1;
    const base = at >= 0 ? at : Math.max(0, Math.min(queue.length - 1, index));
    queue.splice.apply(queue, [base + 1, 0].concat(fresh));
    ev.emit('queue', queue, index);
    return fresh;
  }

  function playTrack(track) {
    if (!track) return;
    if (cur && track.id === cur.id && media.src) { play(); return; }
    queueRestored = false;
    const qi = queue.findIndex(t => t.id === track.id);
    if (qi >= 0) {
      /* 队列内切歌（播放列表选歌 / 上一首等）沿用原队列的心动续播钩子 */
      load(queue[qi], { autoplay: true, index: qi, emitQueue: true, tail: heartTail ? heartTail.fn : null });
    } else {
      const list = (track.xmly || track.yting) ? [] : FM.lib.albumTracks(track.albumId);
      const i = Math.max(0, list.findIndex(t => t.id === track.id));
      setQueue(list.length ? list : [track], i, { autoplay: true });
    }
  }

  /* 「已听完」是既成事实，粘性：重播一集时进度回到开头，不能因此把它擦掉
     （否则听完后重听，列表里的「已听」标记和专辑已听集数都会掉）。
     只有右键「标记为未听」才清（lib.setProgress(..., false)）。 */
  function progressDone(id, p, d) {
    if (d > 0 && p / d > 0.965) return true;
    const prev = FM.lib.progressOf(id);
    return !!(prev && prev.done);
  }

  /* 落盘：播放中每 4 秒写本地一次，切集 / 暂停 / 拖动 / 进后台 / 退出时立即写。
     push=false 只写本地、远端仍走 15 秒节流（拖动用）。 */
  const REMOTE_PROGRESS_MS = 15000;
  function saveProgress(force, push) {
    if (!cur || !media.src || mediaTrackId !== cur.id) return;
    /* 直播没有进度概念：duration 是 Infinity，落盘没意义；在线音乐不在资源库里，也不写进度 */
    if (cur.live || cur.music) return;
    const now = Date.now();
    if (!force && now - saveAt < 4000) return;
    const d = isFinite(media.duration) ? media.duration : (cur.duration || 0);
    const p = media.currentTime || 0;
    const pushNow = push == null ? !!force : push;
    /* 云听在线章节：进度写 user_progress(lib_root='yting')，不进本地库；不同步云端历史 */
    if (cur.yting) {
      const prevY = trackProgressOf(cur);
      const doneY = (d > 0 && p / d > 0.965) || !!(prevY && prevY.done);
      const sigY = cur.id + '|' + Math.round(p * 10) + '|' + Math.round(d) + '|' + (doneY ? 1 : 0);
      if (sigY === savedSig) {
        /* 位置没变也不能吞掉强制补发：暂停 / 退出时要把 pending 立刻送出去 */
        if (pushNow && FM.xmly && FM.xmly.flushProgress) FM.xmly.flushProgress('yting');
        return;
      }
      savedSig = sigY;
      saveAt = now;
      if (FM.xmly && FM.xmly.saveProgress) FM.xmly.saveProgress('yting:' + (cur.trackId || cur.id), p, d, doneY, 'yting', pushNow);
      return;
    }
    /* 喜马拉雅在线章节：进度写 user_progress(lib_root='xmly')，不进本地库 */
    if (cur.xmly) {
      const prevX = trackProgressOf(cur);
      const doneX = (d > 0 && p / d > 0.965) || !!(prevX && prevX.done);
      const sigX = cur.id + '|' + Math.round(p * 10) + '|' + Math.round(d) + '|' + (doneX ? 1 : 0);
      if (sigX === savedSig) {
        if (pushNow && FM.xmly && FM.xmly.flushProgress) FM.xmly.flushProgress('xmly');
        return;
      }
      savedSig = sigX;
      saveAt = now;
      if (FM.xmly && FM.xmly.saveProgress) FM.xmly.saveProgress(cur.trackId || cur.id, p, d, doneX, undefined, pushNow);
      /* 云端收听记录：听完立即上报；听中每 60 秒节流上报一次，失败静默（未登录/离线不影响本地播放） */
      if (FM.xmly && typeof FM.xmly.historySync === 'function' && (doneX || p >= 5) && (doneX || now - xmlySyncAt > 60000)) {
        xmlySyncAt = now;
        try {
          Promise.resolve(FM.xmly.historySync(cur, doneX ? d : p, { endedAt: now })).catch(function () {});
        } catch (e) {}
      }
      return;
    }
    const done = progressDone(cur.id, p, d);
    /* 同一位置不重复写：next() 先落一次，load() 换集前还会再落一次 */
    const sig = cur.id + '|' + Math.round(p * 10) + '|' + Math.round(d) + '|' + (done ? 1 : 0);
    if (sig === savedSig) return;
    savedSig = sig;
    saveAt = now;
    FM.lib.setProgress(cur.id, p, d, done);
    if (FM.fs.canSyncMeta() && (pushNow || now - remoteSaveAt > REMOTE_PROGRESS_MS)) {
      remoteSaveAt = now;
      FM.fs.pushProgress({ id: cur.id, p: p, d: d, t: now, done: done });
    }
  }

  /* 把原生落盘的视频进度并进本地库（单位：原生毫秒 → 本地秒）。
     异常退出（WebView 被回收 / 划掉任务）时网页来不及写 localStorage，
     原生那份才是最新的；这里按时间戳比新旧，旧快照不会盖掉更新的记录。
     progressDone 的规则与 saveProgress 一致，避免把「已看完」标记弄掉。 */
  function mergeNativeVideoProgress(id) {
    if (!id) return;
    try {
      if (!FM.android || !FM.android.videoProgress) return;
      const raw = FM.android.videoProgress(id);
      if (!raw) return;
      const nv = JSON.parse(raw);
      const np = Math.max(0, (Number(nv.p) || 0) / 1000);
      const nd = Math.max(0, (Number(nv.d) || 0) / 1000);
      const nt = Number(nv.t) || 0;
      if (np <= 0 || !nt) return;
      const prev = FM.lib.progressOf(id);
      if (prev && nt <= (Number(prev.t) || 0)) return;   // 本地更新，保留本地
      const done = (nd > 0 && np / nd > 0.965) || !!(prev && prev.done);
      FM.lib.setProgress(id, np, nd, done, nt);
    } catch (e) {}
  }

  /* 自动回退：暂停超过 10 秒再继续时，退回设置的秒数，接上被打断的那句话 */
  function maybeAutoRewind() {
    if (!autoRewind || !pausedAt || !cur || pausedTrackId !== cur.id) return;
    const gap = Date.now() - pausedAt;
    pausedAt = 0; pausedTrackId = null;
    if (gap < AUTO_REWIND_AFTER) return;
    const t = media.currentTime || 0;
    const to = Math.max(0, t - autoRewind);
    if (t - to < 0.5) return;
    media.currentTime = to;
    ev.emit('time', to, media.duration || 0);
    ev.emit('rewind', t - to);
    saveProgress(true, false);
  }

  function setAutoRewind(sec) {
    autoRewind = Math.max(0, Math.round(Number(sec) || 0));
    persistState({ autoRewind });
    pushPrefs({ autoRewind });
    ev.emit('rewindset', autoRewind);
    return autoRewind;
  }

  /* 随机模式下把「这一首之后放哪首」先定下来：预取直链、原生切歌提示与实际 next()
     都取同一个选择，否则各算一次随机数会让预取/提示指向别的歌、熄屏下一首拿不到直链 */
  let shufflePending = null;
  function pickNext(auto) {
    if (!queue.length) return -1;
    /* 电台的节目队列按播出顺序走，随机模式不拆节目单 */
    if (loop === 'shuffle' && !(cur && cur.radio)) {
      if (queue.length === 1) return 0;
      const fromId = cur ? cur.id : '';
      if (shufflePending && shufflePending.fromId === fromId &&
          shufflePending.toIndex >= 0 && shufflePending.toIndex < queue.length &&
          shufflePending.toIndex !== index && queue[shufflePending.toIndex]) {
        return shufflePending.toIndex;
      }
      let n = index;
      while (n === index) n = Math.floor(Math.random() * queue.length);
      shufflePending = { fromId: fromId, toIndex: n };
      return n;
    }
    if (index + 1 < queue.length) return index + 1;
    if (auto && (loop === 'all')) return 0;
    return -1;
  }

  function next(auto) {
    queueRestored = false;
    saveProgress(true);
    /* 电台手动「下一档」不自动回绕，到最后一档就明确停住；播完自动续播仍按循环模式走 */
    if (auto === undefined && cur && cur.radio) auto = false;
    if (loop === 'one' && auto) {
      if (!media.src || !isFinite(media.duration)) return;
      media.currentTime = 0; play(); return;
    }
    /* 心动会话：批次尾巴接不上下一条时先等续播批次，不直接回绕到开头 */
    if (heartTailAtEnd()) { waitHeartTail(); return; }
    const n = pickNext(auto !== false);
    if (n < 0) {
      ev.emit('end', cur);
      return;
    }
    /* 下标 / 队列高亮 / 界面曲目都等新曲目取源成功后一起切换 */
    load(queue[n], { autoplay: true, seek: 0, index: n, emitQueue: true });
  }

  function stepPrev(force) {
    if (!queue.length) return false;
    const isRadio = !!(cur && cur.radio);
    /* 电台回听按「上一档节目」切，而不是回到本条开头；第一档就停住 */
    if (!force && !isRadio && media.currentTime > 5 && media.src) { seek(0); return false; }
    queueRestored = false;
    saveProgress(true);
    let n = index - 1;
    if (n < 0) {
      if (isRadio) { ev.emit('end', cur); return false; }
      n = loop === 'all' ? queue.length - 1 : 0;
    }
    load(queue[n], { autoplay: true, seek: 0, index: n, emitQueue: true });
    return true;
  }

  function prev() {
    stepPrev(false);
  }

  /* 手势/翻页语义的上一首：播放超过 5 秒也不回本条开头，直接切上一首；
     第一条只有列表循环才绕到末项，否则返回 false 不动。 */
  function prevTrack() {
    if (!cur || cur.radio) return false;
    if (!queue.length || index < 0 || index >= queue.length) return false;
    if (queue.length <= 1) return false;
    if (index === 0 && loop !== 'all') return false;
    return stepPrev(true);
  }

  /* ── 倍速 ── */
  function setRate(r) {
    rate = Math.round(U.clamp(r, 0.5, 3) * 100) / 100;
    eachEl(function (el) {
      el.playbackRate = rate;
      el.preservesPitch = true;
      el.mozPreservesPitch = true;
      el.webkitPreservesPitch = true;
    });
    persistState({ rate });
    pushPrefs({ rate });
    ev.emit('rate', rate);
  }

  function cycleRate(dir) {
    const i = RATES.indexOf(rate);
    /* 档位表缩过之后，老状态里可能存着 1.75x 这种不存在的档：从最接近的一档起步 */
    const near = RATES.findIndex(r => r >= rate);
    const base = i >= 0 ? i : (near < 0 ? RATES.length - 1 : near);
    const n = U.clamp(base + (dir || 1), 0, RATES.length - 1);
    setRate(RATES[n]);
    return rate;
  }

  /* ── 音量 ── */
  function setVolume(v) {
    volume = U.clamp(v, 0, 1);
    muted = volume === 0;
    eachEl(function (el) { el.volume = volume; el.muted = false; });
    persistState({ volume });
    ev.emit('volume', volume, muted);
  }

  function toggleMute() {
    const next = !(media.muted || media.volume === 0);
    eachEl(function (el) {
      el.muted = next;
      if (!next && el.volume === 0) el.volume = volume || 1;
    });
    muted = next;
    ev.emit('volume', media.muted ? 0 : media.volume, muted);
  }

  /* ── 画中画 ── */
  async function togglePip() {
    if (!media.videoWidth) return;
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await media.requestPictureInPicture();
    } catch (e) {
      ev.emit('error', new Error('画中画不可用：' + (e.message || '当前环境不支持')));
    }
  }

  /* ── 循环 ── */
  function cycleLoop() {
    loop = LOOPS[(LOOPS.indexOf(loop) + 1) % LOOPS.length];
    persistState({ loop });
    pushPrefs({ loop });
    ev.emit('loop', loop);
    return loop;
  }

  /* ── 定时关闭 ── */
  function stopSleepClock() {
    if (sleepTimer) { clearInterval(sleepTimer); sleepTimer = null; }
  }

  /* 淡出只动元素音量，不改用户的音量设置；恢复时按 volume 填回去 */
  function applyFade(ratio) {
    const r = Math.max(0, Math.min(1, ratio));
    fadeOn = r < 1;
    eachEl(function (el) { el.volume = volume * r; });
  }

  function restoreVolume() {
    if (!fadeOn) return;
    fadeOn = false;
    eachEl(function (el) { el.volume = volume; });
  }

  function sleepTick() {
    if (sleepMode !== 'time') return;
    sleepLeft = Math.max(0, sleepEnd - Date.now());
    applyFade(FM.sleep.fadeRatio(sleepLeft, SLEEP_FADE));
    if (sleepLeft <= 0) {
      stopSleepClock();
      restoreVolume();
      sleepMode = 0; sleepEnd = 0; sleepLeft = 0;
      pause();
      ev.emit('sleep', 0, 0);
      ev.emit('sleepend');
      return;
    }
    ev.emit('sleep', sleepLeft, 'time');
  }

  function setSleep(minutes) {
    stopSleepClock();
    restoreVolume();
    const m = Number(minutes) || 0;
    if (!m) {
      sleepMode = 0; sleepEnd = 0; sleepTotal = 0; sleepLeft = 0;
      ev.emit('sleep', 0, 0);
      return 0;
    }
    sleepMode = 'time';
    sleepTotal = m * 60000;
    sleepLeft = sleepTotal;
    sleepEnd = Date.now() + sleepTotal;
    sleepTimer = setInterval(sleepTick, 500);
    ev.emit('sleep', sleepLeft, sleepMode);
    return m;
  }

  /* 本集播完暂停：不设时间，靠 ended 兜住 */
  function setSleepChapter() {
    stopSleepClock();
    restoreVolume();
    sleepMode = 'chapter';
    sleepEnd = 0; sleepTotal = 0; sleepLeft = 0;
    ev.emit('sleep', 0, sleepMode);
    return 'chapter';
  }

  function pauseSleepClock() {
    if (sleepMode === 'time' && sleepTimer) {
      sleepLeft = Math.max(0, sleepEnd - Date.now());
      stopSleepClock();
    }
  }

  function resumeSleepClock() {
    if (sleepMode === 'time' && !sleepTimer && sleepLeft > 0) {
      sleepEnd = Date.now() + sleepLeft;
      sleepTimer = setInterval(sleepTick, 500);
    }
  }

  function endSleep() {
    stopSleepClock();
    restoreVolume();
    sleepMode = 0; sleepEnd = 0; sleepTotal = 0; sleepLeft = 0;
    ev.emit('sleep', 0, 0);
    ev.emit('sleepend');
  }

  /* 每晚在设定时间段内开始播放时，自动挂上定时 */
  function maybeAutoSleep() {
    const cfg = sleepAuto;
    if (!cfg || !cfg.on || sleepMode) return;
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    if (!FM.sleep.inRange(nowMin, FM.sleep.parseHM(cfg.from), FM.sleep.parseHM(cfg.to))) return;
    setSleep(cfg.minutes || 30);
    ev.emit('sleepauto', true);
  }

  function setAutoSleep(on, from, to, minutes) {
    sleepAuto = {
      on: !!on,
      from: from || sleepAuto.from || '22:00',
      to: to || sleepAuto.to || '07:00',
      minutes: minutes || sleepAuto.minutes || 30
    };
    persistState({ sleepAuto: sleepAuto });
    ev.emit('sleepauto', sleepAuto.on);
    if (sleepAuto.on && !media.paused) maybeAutoSleep();
    return sleepAuto;
  }

  /* ── 媒体事件：audio 与 video 各绑一套，只认当前在用的那个 ── */
  let tick = 0;
  ELS.forEach(function (el) {
    el.addEventListener('timeupdate', function () {
      if (el !== media) return;
      const d = isFinite(el.duration) ? el.duration : (cur ? cur.duration : 0);
      ev.emit('time', el.currentTime, d);
      /* 本集播完暂停：最后 10 秒跟着进度淡出 */
      if (sleepMode === 'chapter' && d > 0) {
        applyFade(FM.sleep.fadeRatio((d - el.currentTime) * 1000, SLEEP_FADE));
      }
      if (!el.paused) saveProgress(false);
    });
    el.addEventListener('play', function () {
      if (el !== media) return;
      restoreVolume();
      resumeSleepClock();
      maybeAutoSleep();
      maybeAutoRewind();
      if (isRadioLive(cur)) { radioAutoRecover = true; markRadioStable(); }
      ev.emit('state', true);
    });
    el.addEventListener('pause', function (e) {
      if (el !== media) return;
      restoreVolume();
      pauseSleepClock();
      /* load() 的同步 pause 只是重置媒体元素；真正的暂停事件才会使
         当前恢复请求失效。 */
      if (loadingForRearm) return;
      playIntent++;
      /* 暂停时页面已经不在前台（切后台 / 锁屏 / 来电盖上来）= 被打断，
         恢复时音频输出可能已经没了，要重挂数据源（见 needsRearm）。
         用户在界面上按的暂停有焦点，不会命中这条。 */
      pausedAway = document.hidden || !document.hasFocus();
      pausedAt = Date.now(); pausedTrackId = cur ? cur.id : null;
      /* 壳里从通知栏/耳机/系统打断触发的暂停不走网页 pause()：同样要取消直播自动重连。
         错误触发的 pause 带 data.error 标记，紧跟其后的 error 会接手重连逻辑 */
      if (isRadioLive(cur) && el.isNativeAudio && mediaTrackId === cur.id &&
          !(e && e.data && e.data.error)) {
        radioAutoRecover = false;
        cancelRadioRetry();
      }
      ev.emit('state', false);
      saveProgress(true);
    });
    el.addEventListener('ended', function () {
      if (el !== media) return;
      saveProgress(true);
      if (cur && !cur.music && !cur.xmly && !cur.yting) FM.lib.setProgress(cur.id, el.duration || cur.duration || 0, el.duration || cur.duration || 0, true);
      if (sleepMode === 'chapter') { endSleep(); return; }
      next(true);
    });
    el.addEventListener('error', function () {
      if (el !== media || !el.src) return;
      /* 在线曲目加载阶段的失败由 load() 的 catch 统一重试与提示，这里别重复弹 */
      if (cur && (cur.music || cur.xmly || cur.yting) && mediaTrackId !== cur.id) return;
      if (isRadioLive(cur)) {
        /* 载入阶段（含自动重连的探测）由 once()/load 的 catch 统一处理，别重复报错 */
        if (mediaTrackId !== cur.id) return;
        /* 已建立播放后断流：自动换新线路重连，重试用尽才报错停播 */
        if (scheduleRadioRecover()) return;
        radioAutoRecover = false;
      }
      /* 在线曲目播放中断（直链过期 / 网络断开）：清掉直链时效，下次播放自动重新取链 */
      if (cur && cur.music) {
        cur.urlAt = 0;
        ev.emit('loading', false);
        ev.emit('state', false);
        ev.emit('error', onlineErr('在线音乐播放中断，可能直链已过期，请重新播放'));
        return;
      }
      if (cur && cur.xmly) {
        cur.urlAt = 0;
        ev.emit('loading', false);
        ev.emit('state', false);
        ev.emit('error', xmlyErr('有声书播放中断，可能直链已过期，请重新播放'));
        return;
      }
      if (cur && cur.yting) {
        cur.urlAt = 0;
        ev.emit('loading', false);
        ev.emit('state', false);
        ev.emit('error', ytingErr('云听有声书播放中断，可能直链已过期，请重新播放'));
        return;
      }
      ev.emit('error', new Error('音频无法播放'));
    });
    el.addEventListener('ratechange', function () {
      if (el.playbackRate !== rate) el.playbackRate = rate;
    });
  });
  window.addEventListener('pagehide', function () { saveProgress(true); });
  window.addEventListener('beforeunload', function () { saveProgress(true); });
  /* 安卓壳切后台 / 锁屏时 pagehide 不一定触发，visibilitychange 更可靠 */
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') saveProgress(true);
  });

  /* 上次收听的那一集：优先按资源库取（lastTracks[libId]）。
     只存一份全局 lastTrackId 时，在 A 库听完切到 B 库再切回来，记的已经是 B 库那一集，
     A 库的底栏就恢复不出来了。全局那份只在按库表整体为空（老版本数据）时才兜底。

     这里只认「本用户自己」的记录：本机没有时由服务端按用户下发（fs.applyMeta 落到
     state.lastTracks）。不要退回去看 progress —— 进度是库属性（多用户共享），
     拿它当上次收听会让新登录的用户一进来就看到别人听过的节目。 */
  function lastTrackOf(libId) {
    const s = FM.db.state();
    const map = s.lastTracks || {};
    const byLib = libId ? map[libId] : '';
    let t = byLib ? FM.lib.track(byLib) : null;
    /* 只有「还停留在老版本、压根没有按库记录」时才用全局 lastTrackId 兜底。
       按库表已经存在、只是这个库还没有记录时，绝不能用全局那份——
       那是上一个库正在听的曲目，切到新库会把别人/上一个库的节目塞进底栏。 */
    if (!t && !Object.keys(map).length && s.lastTrackId) t = FM.lib.track(s.lastTrackId);
    return t || null;
  }

  /* ── 非资源库频道（在线音乐 / 喜马拉雅 / 云听 / 广播）的上次播放 ──
     这些曲目不在资源库里，rememberTrack 不写 lastTracks（那是库内曲目的记录）。
     以前只记库内曲目：听完在线音乐重开 App，底栏会去恢复当前活动库（比如「电影」库）
     上次的本地曲目，显示成完全不相干的内容。这里给它们单独存一份快照（不写服务端
     lastTrack，避免假 id 顶掉别的设备的上次收听），启动时优先按全局最近一次播放恢复。 */
  const LAST_OTHER_KEY = 'player.lastOther';
  const LAST_OTHER_QUEUE_MAX = 300;
  function isOtherTrack(t) {
    return !!(t && (t.radio || t.music || t.xmly || t.yting));
  }
  function clearSavedOther() {
    try { if (FM.store && FM.store.drop) FM.store.drop(LAST_OTHER_KEY); } catch (e) {}
  }
  /* 落盘用的曲目快照：在线音乐 / 有声书的签名直链带时效也不该长期留存在本机，
     去掉直链只留元数据，恢复后点播放时按 mid / trackId 重新取链；广播保留旧地址
     作为刷新失败时的兜底（直播 / 回听都会在起播前尝试刷新） */
  function snapOtherTrack(track) {
    let snap = null;
    try { snap = JSON.parse(JSON.stringify(track)); } catch (e) { snap = null; }
    if (!snap || !snap.id) return null;
    delete snap.__radioRefresh;
    if (snap.music || snap.xmly || snap.yting) {
      snap.directUrl = '';
      snap.urls = [];
      snap.urlAt = 0;
    }
    return snap;
  }
  function saveSavedOther(track, at) {
    if (!FM.store || !FM.store.write) return;
    const snap = snapOtherTrack(track);
    if (!snap) return;
    /* 同时记一份当前队列（同为非库频道时），恢复后上一首 / 下一首与播放列表仍完整 */
    let q = null;
    if (queue.length && queue.length <= LAST_OTHER_QUEUE_MAX && queue.every(isOtherTrack)) {
      const list = [];
      let ok = true;
      for (let i = 0; i < queue.length; i++) {
        const s = snapOtherTrack(queue[i]);
        if (!s) { ok = false; break; }
        list.push(s);
      }
      if (ok && list.length) {
        let qi = list.findIndex(function (x) { return x.id === snap.id; });
        if (qi < 0) { list.unshift(snap); qi = 0; }
        if (at != null && at >= 0 && at < list.length && list[at].id === snap.id) qi = at;
        q = { list: list, index: qi };
      }
    }
    try {
      FM.store.write(LAST_OTHER_KEY, { id: snap.id, track: snap, queue: q, at: Date.now() });
      if (FM.store.touch) FM.store.touch(LAST_OTHER_KEY);
    } catch (e) {}
  }
  /* 把上次播放的非库曲目放回播放器与底栏（不自动播放、不预载音频）。
     队列里同为非库频道的条目一起还原；广播恢复项标 __radioRefresh，
     用户点播放（或切到该条）时先刷新线路 / 回听地址（见 load() 的 radio 分支）。 */
  function restoreSavedOther() {
    let saved = null;
    try { saved = (FM.store && FM.store.read) ? FM.store.read(LAST_OTHER_KEY, null) : null; } catch (e) { saved = null; }
    if (!saved || !saved.track || !saved.track.id || !isOtherTrack(saved.track)) return false;
    let t = null, list = [];
    try { t = JSON.parse(JSON.stringify(saved.track)); } catch (e) { return false; }
    if (!t || !t.id) return false;
    if (saved.queue && Array.isArray(saved.queue.list)) {
      saved.queue.list.forEach(function (x) {
        if (!x || !x.id || !isOtherTrack(x)) return;
        let c = null;
        try { c = JSON.parse(JSON.stringify(x)); } catch (e) { c = null; }
        if (c) list.push(c);
      });
    }
    let i = list.findIndex(function (x) { return x.id === t.id; });
    if (i < 0) { list = [t]; i = 0; } else list[i] = t;
    list.forEach(function (x) { if (x.radio) x.__radioRefresh = true; });
    setKind('audio');
    queue = list;
    index = i;
    queueRestored = true;
    cur = list[i];
    ev.emit('track', cur, { restored: true });
    const p = trackProgressOf(cur);
    if (p && p.p > 0) ev.emit('time', p.p, cur.duration || p.d || 0);
    updateSession(cur);
    return true;
  }
  function hasSavedOther() {
    try {
      const saved = (FM.store && FM.store.read) ? FM.store.read(LAST_OTHER_KEY, null) : null;
      return !!(saved && saved.track && saved.track.id && isOtherTrack(saved.track));
    } catch (e) { return false; }
  }

  function restoreLast(globalLast) {
    if (globalLast && restoreSavedOther()) return true;
    const t = lastTrackOf(FM.lib.libId);
    if (!t) return false;
    setKind(t.kind === 'video' ? 'video' : 'audio');
    /* 已经有队列（持久化恢复出来的，可能是多张专辑拼的）且包含这一集：
       就沿用队列，别用「整张专辑」把它覆盖掉 */
    const list = (queue.length && queue.some(function (x) { return x.id === t.id; }))
      ? queue
      : FM.lib.albumTracks(t.albumId);
    const i = Math.max(0, list.findIndex(x => x.id === t.id));
    queueRestored = true;
    queue = list;
    index = i;
    cur = t;
    ev.emit('track', t, { restored: true });
    /* 底栏直接显示上次听到的位置（不自动播放，也不会自动 seek；
       用户点播放时 load() 自己会从 progress 接上）。
       拿不到进度就不发 time：发 0 会把底栏里已经画好的位置抹回 0:00，
       而进度的真正到货时间是异步的（服务端快照 / 原生回传），由 store / applyMeta
       回头喊 refreshBarTime 补画 */
    const p = FM.lib.progressOf(t.id);
    if (p && p.p > 0) ev.emit('time', p.p, t.duration || p.d || 0);
    updateSession(t);
    return true;
  }

  function rememberTrack(track, opt) {
    if (!track) return;
    const restored = !!(opt && opt.restored);
    /* 广播 / 在线音乐曲目不在资源库里（radio:* / music:* 查不到 track）：不能写
       lastTracks（会把上次听的本地书顶掉，还把这枚假 id 推到服务端），
       也不能不管——单独记一份快照，重开 App 时接着显示上次真正播放的内容。
       恢复出来的事件不重写快照，免得恢复过程本身改掉上次播放记录 */
    if (isOtherTrack(track)) {
      if (!restored) {
        const ci = queue.findIndex(function (x) { return x && x.id === track.id; });
        saveSavedOther(track, ci >= 0 ? ci : index);
      }
      return;
    }
    /* 播了库内曲目：全局「上次播放」改由 lastTracks 接管，清掉旧的非库快照。
       仅恢复显示（切库 / 队列还原）不算真正播放，别把别的频道上次播放抹掉 */
    if (!restored) clearSavedOther();
    const patch = { lastTrackId: track.id, lastAlbumId: track.albumId };
    /* 按库记一份：切库会清空播放器（stop），切回来时靠它把底栏放回来 */
    const libId = FM.lib.libId;
    if (libId) {
      const map = Object.assign({}, FM.db.state().lastTracks);
      map[libId] = track.id;
      patch.lastTracks = map;
    }
    persistState(patch);
    /* 也记到服务端（按用户，不跟库共享）：换设备 / 重装后还能恢复上次收听，
       而新用户那边是空的，不会凭空出现底栏 */
    try { if (FM.fs && FM.fs.pushMeta) FM.fs.pushMeta({ lastTrack: track.id }); } catch (e) {}
  }
  ev.on('track', rememberTrack);
  ev.on('track', function (t) { maybeHeartTailPrefetch(t); });
  /* 队列一变就攒着存（1 秒防抖）：切集 / 加队列 / 换专辑都会触发 */
  ev.on('queue', saveQueueSoon);
  ev.on('loop', () => {});
  setRate(rate);
  setVolume(volume);
  bindSession();
  /* 转码进度：主进程转 wma/flv 时推给页面（同一时间只有一个任务在转） */
  if (typeof window !== 'undefined' && window.fmNative && window.fmNative.onTc) {
    window.fmNative.onTc(function (info) { ev.emit('tcProgress', info); });
  }

  /* 原生视频播放器回传的事件（track/time/state/ended/closed） */
  function onNative(type, data) {
    data = data || {};
    if (type === 'track') {
      /* 原生在放 = 网页这边就该是「视频交给原生」。回前台自检可能把 nativeVideo 清过，
         播放页被重新拉起后靠这条恢复，否则网页以为自己在放，底栏状态全是错的 */
      nativeVideo = true;
      /* 原生列表索引可能和网页队列不同：按 id 对齐 */
      if (data.id) {
        const qi = queue.findIndex(function (t) { return t.id === data.id; });
        if (qi >= 0 && qi !== index) {
          index = qi; cur = queue[qi];
          ev.emit('track', cur, { restored: true });
          ev.emit('queue', queue, index);
        }
      }
    } else if (type === 'time') {
      nativePlaying = !!data.playing;
      const p = Number(data.cur) || 0;
      const d = Number(data.dur) || 0;
      if (data.id && d > 0) {
        const done = progressDone(data.id, p, d);
        FM.lib.setProgress(data.id, p, d, done);
        if (FM.fs.canSyncMeta()) {
          const now = Date.now();
          if (now - nativeRemoteAt > 10000) {
            nativeRemoteAt = now;
            FM.fs.pushProgress({ id: data.id, p: p, d: d, t: now, done: done });
          }
        }
      }
      ev.emit('time', p, d);
    } else if (type === 'state') {
      nativePlaying = !!data.playing;
      ev.emit('state', nativePlaying);
    } else if (type === 'ended') {
      ev.emit('end', cur);
    } else if (type === 'closed') {
      /* 关闭时把最终进度落盘（后台期间 JS 可能没执行，兜底） */
      const p = Number(data.cur) || 0;
      const d = Number(data.dur) || 0;
      if (data.id && d > 0) {
        const done = progressDone(data.id, p, d);
        FM.lib.setProgress(data.id, p, d, done);
        if (FM.fs.canSyncMeta()) FM.fs.pushProgress({ id: data.id, p: p, d: d, t: Date.now(), done: done });
        /* 退出即落盘到 localStorage：别等节流的下一次 flush，免得马上被杀进程时丢掉 */
        try { if (FM.store && FM.store.flush) FM.store.flush(); } catch (e) {}
      }
      nativeVideo = false;
      nativePlaying = false;
      if (data.id) {
        const qi = queue.findIndex(function (t) { return t.id === data.id; });
        if (qi >= 0) index = qi;
      }
      ev.emit('state', false);
    }
  }

  FM.player = {
    on: ev.on,
    play, pause, toggle, openNative, stop, seek, seekRatio, jumpBy,
    next, prev, prevTrack, setQueue, replaceQueue, playAlbum, playTrack, addToQueue, playNext,
    setHeartTail, clearHeartTail,
    navHints, nativeAdvanced,
    setRate, cycleRate, setVolume, toggleMute, cycleLoop, setSleep, setSleepChapter, setAutoSleep, togglePip,
    setAutoRewind,
    setAudioOnly,
    restoreLast, hasSavedOther, saveProgress, onNative,
    restoreQueue, applyPrefs, clearQueue, saveQueueSoon,
    artworkFor,
    get current() { return cur; },
    get queue() { return queue; },
    get index() { return index; },
    get kind() { return kind; },
    get playing() { return nativeVideo ? nativePlaying : (!media.paused && !!media.src); },
    /* 这一集是否已经真的挂在播放器里：刚启动 / 刚换库 / 换集过渡期为 false，
       界面据此决定「显示媒体实时位置」还是「上次听到的位置」 */
    get loaded() { return !!(media.src && cur && mediaTrackId === cur.id); },
    /* 媒体是否已就绪可读（rearm 期间被 load() 重置，duration 还是 NaN）。
       通知栏用它决定读实时进度还是回退到已记录的进度 */
    get ready() { return media.readyState >= 1 && isFinite(media.duration) && media.duration > 0; },
    get nativeVideo() { return nativeVideo; },
    get rate() { return rate; },
    get volume() { return media.muted ? 0 : media.volume; },
    get muted() { return media.muted; },
    get loop() { return loop; },
    /* 当前队列是不是心动会话（挂了续播取批钩子）：心动卡片 / 子页据此显示播放中状态 */
    get heartSession() { return !!heartTail; },
    get loopLabel() { return LOOP_LABEL[loop]; },
    get loopIcon() { return LOOP_ICON[loop]; },
    get sleepEnd() { return sleepEnd; },
    get sleepMode() { return sleepMode; },
    get sleepLeft() { return sleepLeft; },
    get sleepTotal() { return sleepTotal; },
    get autoSleep() { return sleepAuto; },
    get autoRewind() { return autoRewind; },
    get media() { return media; },
    RATES, LOOP_LABEL, LOOP_ICON
  };
})(window.FM);
