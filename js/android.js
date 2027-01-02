/* ── android.js · 安卓壳桥接 ─────────────────────────────
 * 只在 APK 里启用（window.fmAndroid 由壳注入），桌面版与浏览器模式完全不进这里。
 * 壳里不搬音频：锁屏/通知栏/耳机键的指令回到网页，由 player.js 照常播放。
 */
(function (FM) {
  'use strict';

  const NATIVE = typeof window !== 'undefined' && window.fmAndroid;
  if (!NATIVE) return;

  let lastPush = 0;
  let queued = 0;
  let lastPushKey = '';   /* 上次推给壳里的内容指纹，回前台时用来跳过没变化的重推 */

  function albumOf(track) {
    try { return track && track.albumId ? FM.lib.album(track.albumId) : null; } catch (e) { return null; }
  }

  /* push() 实际会推给壳里的状态：原生在播而网页还没挂上这一集时以原生为准 */
  function effectiveState() {
    const p = FM.player;
    /* 切库过渡期网页刚 P.stop()，原生那边的状态快照可能还停在旧曲目（playing=true）。
       这段时间绝不能把它当成「原生在播」，否则通知栏/底栏会被旧库曲目顶回去。 */
    const switching = !!(FM.ui && typeof FM.ui.isLibSwitching === 'function' && FM.ui.isLibSwitching());
    const ns = nativeAudioState();
    /* 原生快照也带资源库归属：切库后旧库的迟到快照即使还标着 playing，
       也不能拿来当当前库的在播（两个库有同路径曲目时 id 还会撞） */
    const curLib = FM.lib && FM.lib.libId;
    const nsLib = ns && ns.libId;
    const sameLib = !nsLib || !curLib || String(nsLib) === String(curLib);
    const nativeOwns = !switching && sameLib && !p.nativeVideo && !!(ns && ns.playing &&
      !(p.loaded && p.current && p.current.id === ns.id));
    let t = p.current;
    if (nativeOwns && ns.id && (!t || t.id !== ns.id) && FM.lib && FM.lib.track) {
      t = FM.lib.track(ns.id) || t;
    }
    const a = albumOf(t);
    const q = p.queue || [];
    let idx = p.index;
    let len = q.length;
    if (nativeOwns) {
      /* 网页队列可能还停在旧状态：找到原生这条再算上下集，找不到就不提供切集 */
      const i = t ? q.findIndex(function (x) { return x && x.id === t.id; }) : -1;
      if (i >= 0) idx = i; else { idx = -1; len = 0; }
    }
    return {
      p: p, ns: ns, nativeOwns: nativeOwns, t: t, a: a,
      hasPrev: idx > 0,
      hasNext: idx >= 0 && len > 0 && idx < len - 1,
      playing: p.nativeVideo ? false : (nativeOwns ? true : !!p.playing)
    };
  }

  /* 通知栏 / 锁屏第二行（副标题）：在线音乐用歌手，喜马拉雅有声书用主播 / 专辑，其余沿用专辑名 */
  function trackSubOf(t, a) {
    if (t && t.music) return String(t.sub || '网易云音乐');
    if (t && t.yting) return String([t.artist, t.album].filter(Boolean).join(' · ') || t.sub || '云听有声书');
    if (t && t.xmly) return String(t.sub || t.album || '喜马拉雅有声书');
    return a ? a.title : '';
  }

  /* 和下面 push() 推的内容一一对应：标题 / 专辑 / 封面 / 能否上下一集 / 是否在播 */
  function keyOf(e) {
    return [
      e.t ? e.t.title : '',
      trackSubOf(e.t, e.a),
      /* 封面用同一套解析：电台是台标/节目图，不是专辑封面。
         这里必须和 push() 推给壳的地址同源，否则换台标时指纹不变、回前台的重推会被跳过 */
      coverFor(e.t, e.a),
      e.hasPrev ? 1 : 0,
      e.hasNext ? 1 : 0,
      e.playing ? 1 : 0
    ].join('\u0000');
  }
  function stateKey() { return keyOf(effectiveState()); }

  /* 封面地址多半是站内相对路径（/api/cover/…）：壳里是原生直连下载，<img> 那套同源逻辑不生效，
     先补成绝对地址，壳那边再去拿（会话 cookie 也在壳里，见 PlaybackService.loadArtwork） */
  function coverUrl(a) {
    const u = a && a.cover ? String(a.cover) : '';
    if (!u) return '';
    try { return new URL(u, location.href).href; } catch (e) { return u; }
  }

  /* 这一集在通知栏该显示哪张图。
     电台（track.radio）没有专辑：台标 / 当前节目图直接挂在 track.image 上，
     之前只认专辑封面，电台那一条推给壳的地址恒为空，通知栏只能显示应用图标。
     台标是 ytmedia.radio.cn 上的远端图（不在站内），壳里按普通 http 图去取。 */
  function coverFor(t, a) {
    if (t && t.radio) {
      /* new URL(x, base) 连协议相对的（//ytmedia.radio.cn/…）也会补上协议 */
      const img = String(t.image || '');
      if (img) return absolute(img);
      /* 回听节目没图时退回台标 */
      const st = t.station || null;
      if (st && st.image) return absolute(String(st.image));
      return '';
    }
    /* 在线音乐（网易云）没有专辑：封面直接挂在 track.image / pic 上，已是远端绝对地址。
       通知栏 / 锁屏 / 媒体会话只要缩略图，按 500y500 取，别让壳去下原图 */
    if (t && t.music) {
      const img = String(t.image || t.pic || '');
      if (!img) return '';
      return absolute(FM.online && FM.online.picFor ? FM.online.picFor(img, '500y500') : img);
    }
    /* 喜马拉雅有声书不在本地资源库里：封面挂在 track.image / cover 上（xmcdn 远端地址），
       不能回落到本地专辑封面——专辑 id 可能撞号，查不到专辑时地址是空的，通知栏只剩应用图标 */
    if (t && (t.xmly || t.yting)) {
      const img = String(t.image || t.pic || t.cover || '');
      return img ? absolute(img) : '';
    }
    return coverUrl(a);
  }

  /* 补成绝对地址：壳里是原生直连下载，<img> 那套同源逻辑不生效 */
  function absolute(u) {
    if (!u) return '';
    try { return new URL(u, location.href).href; } catch (e) { return u; }
  }

  /* 通知栏/锁屏要显示的位置：媒体真挂上了用实时值，否则用上次听到的进度。
     以前 push() 不推进度，冷启动后锁屏那条要等第一帧 timeupdate 才有位置 */
  function progressFor(t) {
    const p = FM.player;
    /* rearm/load 期间元素被重置：currentTime 变 0、duration 变 NaN。
       这时读实时值会把通知卡片刷成 0:00，退回已记录的进度。 */
    if (p.loaded && p.ready) {
      const el = p.media;
      return { p: (el && el.currentTime) || 0, d: (el && el.duration) || 0 };
    }
    let rec = null;
    try { rec = t ? FM.lib.progressOf(t.id) : null; } catch (e) {}
    if (rec && rec.p > 0) return { p: rec.p, d: rec.d || (t && t.duration) || 0 };
    return { p: 0, d: (t && t.duration) || 0 };
  }

  /* ── 原生 ↔ 网页状态对账 ──
     原生 ExoPlayer 自己会把进度落一份（音频后台/熄屏时 WebView 可能被节流或回收）。
     这里提供两件事：
       nativeAudioState()  读原生当前/最近一条的 { id, playing, pos, dur, t }
       syncNativeProgress() 把原生记录按时间戳合并进本地 DB（旧值不盖新值） */
  function nativeAudioState() {
    if (!FM.nativeAudio || !FM.nativeAudio.nativeState) return null;
    try { return FM.nativeAudio.nativeState(); } catch (e) { return null; }
  }
  function syncNativeProgress() {
    if (!FM.nativeAudio || !FM.nativeAudio.syncFromNative) return null;
    try { return FM.nativeAudio.syncFromNative(); } catch (e) { return null; }
  }

  /* 页面重载 / Activity 重建后，若原生其实还在播（同一个 AudioPlayer 单例），
     把网页播放器接回这一集，避免界面停在旧的暂停态与旧进度 */
  let nativeAdopted = false;
  function adoptNative() {
    /* 切库期间网页已经主动停播：此时读到原生旧状态（还没停干净）不能把旧曲目接回来，
       否则切过去底栏会显示上一个库正在播放的那一集，原生还会被重新拉起出声。 */
    if (FM.ui && typeof FM.ui.isLibSwitching === 'function' && FM.ui.isLibSwitching()) return false;
    const st = syncNativeProgress();
    if (nativeAdopted) return false;
    /* 原生没在播不算「已接管」：之后它从通知栏/耳机键开始播时还要能再接上 */
    if (!st || !st.playing) return false;
    if (st.libId && String(st.libId) !== String((FM.lib && FM.lib.libId) || '')) return false;
    const p = FM.player;
    if (!p) return false;
    const t = (FM.lib && FM.lib.track) ? FM.lib.track(st.id) : null;
    /* 库索引还没就绪（启动早期的异步阶段）：先不记待办，等 restoreLast 后再试 */
    if (!t) return false;
    try {
      p.playTrack(t);
    } catch (e) {
      nativeAdopted = false;
      return false;
    }
    nativeAdopted = true;
    return true;
  }

  function push() {
    /* 原生在播而网页还没挂上这一集（页面刚重载 / Activity 重建）：以原生为准，
       别把通知栏和锁屏刷成「已暂停 + 旧进度」 */
    const e = effectiveState();
    const t = e.t;
    const a = e.a;
    const key = keyOf(e);
    try {
      NATIVE.setTrack(t ? t.title : '', trackSubOf(t, a), coverFor(t, a));
      NATIVE.setNav(e.hasPrev, e.hasNext);
      NATIVE.setPlaying(e.playing);
      const pg = e.nativeOwns
        ? { p: (Number(e.ns.pos) || 0) / 1000, d: (Number(e.ns.dur) || 0) / 1000 }
        : progressFor(t);
      pushProgress(pg.p, pg.d, true);
      lastPushKey = key;   /* 桥断了就走不到这里：下次回前台还会补推一次 */
    } catch (err) {
      /* 桥断了不影响播放 */
    }
  }

  /* 状态变一次推一次；连播、切集这种连发场景节流到 0.9 秒 */
  function syncMedia(force) {
    const now = Date.now();
    if (!force && now - lastPush < 900) {
      if (!queued) queued = setTimeout(function () { queued = 0; syncMedia(true); }, 900);
      return;
    }
    lastPush = now;
    push();
  }

  /* ── 原生切歌提示（AudioNav）──
     网页队列 / 预取直链变化时把相邻曲目（已解析好的可播地址 + 通知栏元数据）推给壳：
     熄屏播完自动下一首、蓝牙上一首下一首由原生 ExoPlayer 直接切，不再绕回 WebView 取链。
     旧 APK 没有 setNavHints 桥方法（网页热更新、壳不更新），直接跳过。 */
  let lastNavKey = '';
  function navArg(t) {
    if (!t || !t.track) return ['', '', '', '', '', ''];
    const tr = t.track;
    const a = albumOf(tr);
    return [
      String(tr.id || ''),
      String(t.rel || ''),
      String(tr.title || ''),
      trackSubOf(tr, a),
      coverFor(tr, a),
      String((FM.lib && FM.lib.libId) || '')
    ];
  }
  function syncNeighbors(force) {
    if (typeof NATIVE.setNavHints !== 'function') return;
    const p = FM.player;
    if (!p || typeof p.navHints !== 'function') return;
    let h = null;
    try { h = p.navHints() || {}; } catch (e) { h = {}; }
    const sp = Number(h.speed) > 0 ? Number(h.speed) : 1;
    const a = navArg(h.prev);
    const b = navArg(h.next);
    const c = (h.auto && h.auto !== 'js') ? navArg(h.auto) : ['', '', '', '', '', ''];
    const key = JSON.stringify([sp, a, b, c]);
    if (!force && key === lastNavKey) return;
    lastNavKey = key;
    try {
      NATIVE.setNavHints(
        sp,
        a[0], a[1], a[2], a[3], a[4], a[5],
        b[0], b[1], b[2], b[3], b[4], b[5],
        c[0], c[1], c[2], c[3], c[4], c[5]
      );
    } catch (e) {}
  }

  /* 原生自己切了歌（播完自动下一首 / 蓝牙上一首下一首）：把网页播放器对齐到新曲目 */
  function onAudioAdvanced(cause, targetJson) {
    let target = null;
    try { target = targetJson ? JSON.parse(targetJson) : null; } catch (e) {}
    if (!target || !target.id) return;
    try {
      if (FM.player && typeof FM.player.nativeAdvanced === 'function') {
        FM.player.nativeAdvanced(target, cause || 'next');
      }
    } catch (e) {}
    try { syncNeighbors(true); } catch (e) {}
  }

  /* 通知栏 / 锁屏 / 耳机键 → 网页播放器
     play 要先等播放真正落地再同步：后台暂停很久后恢复，player.play() 会先重建
     音频管线（load）再起播，这期间 el.duration 是空的。以前立刻 syncMedia 会
     把通知卡片刷成 0:00，并且在没有声音时也显示成「正在播放」。 */
  function mediaAction(cmd) {
    const p = FM.player;
    if (cmd === 'play') {
      Promise.resolve(p.play()).then(function () { syncMedia(true); },
        function () { syncMedia(true); });
      return;
    }
    if (cmd === 'pause') p.pause();
    else if (cmd === 'next') p.next();
    else if (cmd === 'prev') p.prev();
    syncMedia(true);
  }

  /* 视频交给原生播放器：整条队列 + 起始位置 */
  function playVideo(opts) {
    try { NATIVE.playVideo(JSON.stringify(opts || {})); } catch (e) {}
  }

  /* 原生播放器回传事件 → 播放内核 */
  function onNativeVideo(type, json) {
    let data = null;
    try { data = json ? JSON.parse(json) : null; } catch (e) {}
    try { if (FM.player && FM.player.onNative) FM.player.onNative(type, data); } catch (e) {}
    /* 用户从原生视频播放页按返回退出：网页侧落到影视频道首页（旧 APK 不带 back 标记，保持原页面） */
    if (type === 'closed' && data && data.back && FM.ui && typeof FM.ui.videoBackHome === 'function') {
      try { FM.ui.videoBackHome(); } catch (e) {}
    }
  }

  /* ── 原生音频回推（壳里由 ExoPlayer 出声时走这三条）──
     垫片把这些信号翻译成 <audio> 的事件，播放内核不用区分声音是谁出的 */
  let lastNativeAutoAdoptId = '';
  function onAudioState(json) {
    try { if (FM.nativeAudio) FM.nativeAudio.onState(json); } catch (e) {}
    /* 页面就在前台时，原生也可能被通知栏/耳机键直接驱动起播：网页还没接管这一集就补一次 */
    let d = null;
    try { d = json ? JSON.parse(json) : null; } catch (e) {}
    if (!d || !d.playing) { lastNativeAutoAdoptId = ''; return; }
    /* 切库期间不做自动接管：这一秒内的原生回推很可能是刚停掉的旧库曲目 */
    if (FM.ui && typeof FM.ui.isLibSwitching === 'function' && FM.ui.isLibSwitching()) return;
    if (nativeAdopted || (FM.player && FM.player.nativeVideo)) return;
    const id = d.id ? String(d.id) : '';
    if (!id || id === lastNativeAutoAdoptId) return;
    if (FM.player && FM.player.loaded && FM.player.current && FM.player.current.id === id) return;
    lastNativeAutoAdoptId = id;
    setTimeout(function () {
      if (!nativeAdopted) { try { adoptNative(); } catch (e) {} }
    }, 0);
  }
  /* 壳里 onAudioEnded 带 id 参数：旧 APK 没带也能工作（pendingId 校验会跳过空 id） */
  function onAudioEnded(id) {
    try { if (FM.nativeAudio) FM.nativeAudio.onEnded(id); } catch (e) {}
  }
  function onAudioError(json) {
    try { if (FM.nativeAudio && FM.nativeAudio.onError) FM.nativeAudio.onError(json); } catch (e) {}
  }
  /* 换集时把「接下来是哪条」告诉垫片，原生回推靠它做归属校验 */
  FM.player.on('track', function (t) {
    try { if (FM.nativeAudio && FM.nativeAudio.setTrack) FM.nativeAudio.setTrack(t); } catch (e) {}
  });
  /* 队列 / 当前曲目 / 循环 / 倍速 / 预取直链变化 → 刷新原生切歌提示。
     睡眠定时的 sleep 事件每 500ms 报一次剩余时间：只在模式变化时刷新，别反复推。 */
  ['track', 'queue', 'loop', 'rate', 'navhint'].forEach(function (name) {
    FM.player.on(name, function () { syncNeighbors(false); });
  });
  let lastSleepMode = FM.player.sleepMode;
  FM.player.on('sleep', function (left, mode) {
    const m = (mode === undefined || mode === null) ? FM.player.sleepMode : mode;
    if (m === lastSleepMode) return;
    lastSleepMode = m;
    syncNeighbors(false);
  });
  FM.player.on('stop', function () { syncNeighbors(true); });

  /* 全屏：壳负责隐藏系统栏 + 横屏，网页只把画面铺满（WebView 的 requestFullscreen 不可靠） */
  function fullscreen(on) {
    const next = !!on;
    document.body.classList.toggle('app-fs', next);
    try { NATIVE.setFullscreen(next); } catch (e) {}
  }

  /* 播放详情页锁竖屏：只有音频那一页要禁横屏。
     视频走原生播放器、列表页/下载页都照旧跟随系统；
     旧 APK 没有这个桥方法（网页热更新、壳不更新），调用直接忽略 */
  function lockPortrait(on) {
    if (typeof NATIVE.lockPortrait !== 'function') return;
    try { NATIVE.lockPortrait(!!on); } catch (e) {}
  }

  /* 系统栏跟随页面底色：电台播放页 / 全屏播放页是深色的，浅色主题下把状态栏、导航栏
     也切成深色，否则浅色系统栏会夹着深色播放器（云听的全屏播放器同样用深色系统栏）。
     color 是页面底色（十六进制），不传就交回外观主题那套。
     旧 APK 没有这个桥方法（网页热更新、壳不更新），调用直接忽略 */
  function setDarkChrome(on, color) {
    if (typeof NATIVE.setDarkChrome !== 'function') return;
    try { NATIVE.setDarkChrome(!!on, color || null); } catch (e) {}
  }

  /* 曲目列表 → 壳里的下载队列。返回交给原生的条数；0 表示没提交（桌面/浏览器没这能力），
     真正入队几条由原生判定（已下载/已在队列的会跳过），结果由原生的 toast 告诉用户 */
  function download(list) {
    const items = (list || []).filter(function (t) { return t && t.rel; }).map(function (t) {
      const cut = t.rel.indexOf('/');
      return {
        libId: FM.lib.libId || '',
        libName: FM.fs.rootName || '',
        album: cut > 0 ? t.rel.slice(0, cut) : (FM.fs.rootName || '未分类单集'),
        rel: t.rel,
        title: t.title || t.name || '',
        ext: (t.ext || '').toLowerCase(),
        size: t.size || 0
      };
    });
    if (!items.length) return 0;
    try { NATIVE.downloadTracks(JSON.stringify(items)); } catch (e) { return 0; }
    return items.length;
  }

  /* 喜马拉雅有声书章节 → 壳里的下载队列（Dl 的 xmly 任务）。
     入参是单个描述符或数组；返回提交条数，0 表示旧壳没有该桥方法（调用方走浏览器兜底）。 */
  function downloadXmly(list) {
    if (typeof NATIVE.downloadXmly !== 'function') return 0;
    const arr = Array.isArray(list) ? list : (list ? [list] : []);
    const items = [];
    for (let i = 0; i < arr.length; i++) {
      const x = arr[i] || {};
      const tid = String(x.trackId != null ? x.trackId : (x.id != null ? x.id : '')).replace(/^xmly:/, '').trim();
      if (!/^[1-9][0-9]{0,18}$/.test(tid)) continue;
      items.push({
        trackId: tid,
        albumId: String(x.albumId || x.album || '').replace(/^xmly:/, '').trim(),
        quality: String(x.quality || ''),
        title: String(x.title || x.name || '').trim(),
        ext: String(x.ext || '').toLowerCase(),
        size: Number(x.size) || 0
      });
    }
    if (!items.length) return 0;
    try { NATIVE.downloadXmly(JSON.stringify(items)); } catch (e) { return 0; }
    return items.length;
  }

  /* ── 已下载清单 ─────────────────────────────────────────
   * 真实状态在壳里（Dl.snapshot），网页只持有一份 rel → 条目的字典：
   * 「下载管理」页列专辑、曲目行打已下载标记都靠它。
   */
  let dlMap = Object.create(null);

  function refreshDownloads() {
    let raw = '';
    try { raw = NATIVE.downloads() || ''; } catch (e) { return; }
    let list = [];
    try { list = JSON.parse(raw) || []; } catch (e) { return; }
    const next = Object.create(null);
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      if (it && it.rel) next[it.rel] = it;
    }
    dlMap = next;
  }

  /* 当前资源库能看到的下载条目。壳里的索引是「所有库」合在一起的，
     直接摊给界面会让侧栏的下载数、下载管理页把别的库也算进来。
     只留下载时记下的 libId 跟当前库一致的；libId 为空的条目是早期没有这个字段时下的，
     仍算本库，免得老下载凭空消失；库还没就位（libId 为空）时不过滤，避免把界面清空。 */
  function libDownloads() {
    const cur = FM.lib && FM.lib.libId;
    if (!cur) return dlMap;
    const out = Object.create(null);
    const keys = Object.keys(dlMap);
    for (let i = 0; i < keys.length; i++) {
      const it = dlMap[keys[i]];
      if (!it.libId || it.libId === cur) out[keys[i]] = it;
    }
    return out;
  }

  /* 只有真正下完的才算「已下载」；排队中/下载中在 dlMap 里也有条目 */
  function downloaded(rel) {
    const e = rel && dlMap[rel];
    if (!e) return false;
    /* 别的库有同名 rel 时这条不算本库的下载；喜马拉雅在线条目 libId='xmly' 不按本地库过滤 */
    if (e.libId && e.libId !== 'xmly' && FM.lib && FM.lib.libId && e.libId !== FM.lib.libId) return false;
    return e.state === 'done' || !e.state;
  }

  /* 喜马拉雅在线下载条目（rel = xmly:<trackId>）：trackId → 壳里的任务快照 */
  function xmlyDownloads() {
    refreshDownloads();
    const out = Object.create(null);
    const keys = Object.keys(dlMap);
    for (let i = 0; i < keys.length; i++) {
      const e = dlMap[keys[i]];
      if (!e || !e.rel || e.rel.indexOf('xmly:') !== 0) continue;
      out[e.rel.slice(5)] = e;
    }
    return out;
  }

  /* 已下载的在线有声书本机播放地址（未下完返回空，播放回退到在线取链） */
  function xmlyLocalUrl(trackId) {
    const tid = String(trackId == null ? '' : trackId).replace(/^xmly:/, '').trim();
    if (!tid) return '';
    refreshDownloads();
    const e = dlMap['xmly:' + tid];
    if (!e || !(e.state === 'done' || !e.state)) return '';
    return localUrl('xmly:' + tid);
  }

  /* 手机剩余空间（字节）；拿不到就返回 0，界面按「未知」处理 */
  function freeSpace() {
    try { return Number(NATIVE.freeSpace()) || 0; } catch (e) { return 0; }
  }

  /* 删掉一个已下载曲目：文件和索引在壳里，删完壳会推 onChange */
  function removeDownload(rel) {
    if (!rel || typeof NATIVE.removeDownload !== 'function') return false;
    try { NATIVE.removeDownload(rel); } catch (e) { return false; }
    delete dlMap[rel];
    return true;
  }

  /* 批量删：只有一次桥调用，壳里删完统一推一次 */
  function removeDownloads(rels) {
    const list = (rels || []).filter(Boolean);
    if (!list.length || typeof NATIVE.removeDownloads !== 'function') return false;
    try { NATIVE.removeDownloads(JSON.stringify(list)); } catch (e) { return false; }
    for (let i = 0; i < list.length; i++) delete dlMap[list[i]];
    return list.length;
  }

  /* 全部库的下载条目（存储管理统计 / 一键清空用）。
     壳里的索引本来就不分库，libDownloads() 是按当前库过滤过的，这里要全量 */
  function allDownloads() {
    const out = [];
    const keys = Object.keys(dlMap);
    for (let i = 0; i < keys.length; i++) out.push(dlMap[keys[i]]);
    return out;
  }

  /* 本机封面缓存（壳里 cacheDir/covers）：
     旧 APK 没有这两个桥方法（网页热更新、壳不更新），返回 -1 让界面降级成「不可用」 */
  function coverCacheSize() {
    try {
      return typeof NATIVE.coverCacheSize === 'function' ? (Number(NATIVE.coverCacheSize()) || 0) : -1;
    } catch (e) { return -1; }
  }

  /* 清空是异步的（壳里起线程删），释放了多少用界面统计到的上一个值显示 */
  function clearCoverCache() {
    if (typeof NATIVE.clearCoverCache !== 'function') return false;
    try { NATIVE.clearCoverCache(); return true; } catch (e) { return false; }
  }

  /* 壳在下载状态变化时回调：拉一次新清单，再让界面自己刷 */
  function onChange() {
    refreshDownloads();
    try { if (FM.ui && FM.ui.downloadsChanged) FM.ui.downloadsChanged(); } catch (e) {}
  }

  function $(id) { return document.getElementById(id); }

  /* 返回键：从最上层的浮层往下收，返回 true 表示这次返回被网页消化了。
     各层浮层的关闭方式不一样（遮罩认 mousedown、菜单和封面预览认 click、播放页和侧栏认状态），
     统一交给 FM.ui.closeTopLayer；关播放页后直接落频道首页（见 FM.ui.channelBack / closeTopLayer）。
     壳这边只负责全屏、搜索框和频道首页判定——返回 false 表示已在频道首页，由壳决定退后台 / 退出。 */
  function back() {
    if (document.body.classList.contains('app-fs')) { fullscreen(false); return true; }
    if (FM.ui && typeof FM.ui.closeTopLayer === 'function' && FM.ui.closeTopLayer()) return true;
    const input = $('searchInput');
    if (input && input.value) {
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }
    /* 在线音乐内部层级（歌单详情 / 搜索页签）先让界面自己退一层 */
    if (FM.ui && typeof FM.ui.onlineBack === 'function' && FM.ui.onlineBack()) return true;
    /* 频道子页（专辑/分类/电台播放页等）回所属频道首页；频道首页返回 false 交给壳 */
    if (FM.ui && typeof FM.ui.channelBack === 'function' && FM.ui.channelBack()) return true;
    return false;
  }

  /* 原生推来的下载进度/状态 → 更新弹窗与菜单项。网页还没就绪时推的那几条先存着，
     弹窗打开时会再用 updateState() 主动拉一次，不会漏状态。 */
  let lastUpdate = null;
  function onUpdateProgress(json) {
    let data = null;
    try { data = json ? JSON.parse(json) : null; } catch (e) {}
    if (!data || !data.state) return;
    lastUpdate = data;
    try { if (FM.ui && FM.ui.updateProgress) FM.ui.updateProgress(data); } catch (e) {}
  }

  FM.android = {
    native: true,
    canDownload: true,
    download,
    downloadXmly,
    xmlyDownloads,
    xmlyLocalUrl,
    downloads: function () { return libDownloads(); },
    downloaded,
    /* 已下载曲目的本机播放地址；旧 APK 没这个桥方法就返回空，播放回退到服务器 */
    localUrl: function (rel) { try { return NATIVE.localUrl(rel) || ''; } catch (e) { return ''; } },
    freeSpace,
    removeDownload,
    removeDownloads,
    /* 存储管理：全量下载清单 + 本机封面缓存 */
    allDownloads,
    coverCacheSize,
    clearCoverCache,
    /* 旧 APK 没这些桥方法（网页是热更新的，壳不是），界面上要说清楚 */
    get canRemove() { return typeof NATIVE.removeDownload === 'function'; },
    get canRemoveMany() { return typeof NATIVE.removeDownloads === 'function'; },
    get canManageCoverCache() { return typeof NATIVE.coverCacheSize === 'function'; },
    /* 旧壳没有 HLS 模块（audioHls 桥方法也不存在），广播直播需要新 APK */
    get canRadioHls() { return typeof NATIVE.audioHls === 'function'; },
    refreshDownloads,
    onChange,
    syncMedia,
    mediaAction,
    adoptNative,
    syncNativeProgress,
    onAudioState,
    onAudioEnded,
    onAudioError,
    onAudioAdvanced,
    onUpdateProgress,
    back,
    resetBackConfirm: function () {
      try { if (typeof NATIVE.resetBackConfirm === 'function') NATIVE.resetBackConfirm(); } catch (e) {}
    },
    fullscreen,
    lockPortrait,
    setDarkChrome,
    playVideo,
    onNativeVideo,
    /* 原生落盘的某条视频进度（毫秒 {p,d,t}）；旧 APK 没这桥方法返回空串 */
    videoProgress: function (id) {
      try {
        return typeof NATIVE.videoProgress === 'function' ? (NATIVE.videoProgress(String(id || '')) || '') : '';
      } catch (e) { return ''; }
    },
    get fullscreenOn() { return document.body.classList.contains('app-fs'); },
    openSettings: function () { try { NATIVE.openSettings(); } catch (e) {} },
    /* 外观设置是较新的原生桥：旧 APK 壳缺这个方法时不暴露入口，避免点了没反应 */
    get canAppearance() { return typeof NATIVE.openAppearance === 'function'; },
    openAppearance: function () { try { NATIVE.openAppearance(); } catch (e) {} },
    /* 退出登录：清壳里的会话 cookie/token 后回原生登录页。
       旧 APK 没这个桥方法（网页热更新、壳不更新），返回 false 让网页退回服务端登出 */
    logout: function () {
      if (typeof NATIVE.logout !== 'function') return false;
      try { NATIVE.logout(); return true; } catch (e) { return false; }
    },
    openDownloads: function () { try { NATIVE.openDownloads(); } catch (e) {} },
    base: function () { try { return NATIVE.baseUrl(); } catch (e) { return ''; } },
    version: function () { try { return NATIVE.version(); } catch (e) { return ''; } },

    /* ── 在线更新 ──
       下载/校验/安装都在壳里，网页只负责展示：进度靠原生回调 onUpdateProgress 推回来。
       旧 APK 没有这些桥方法（网页是热更新的，壳不是），canUpdate 用来降级提示。 */
    get canUpdate() { return typeof NATIVE.downloadApk === 'function'; },
    downloadApk: function (url, version, etag) {
      if (typeof NATIVE.downloadApk !== 'function') return false;
      try { NATIVE.downloadApk(url || '', version || '', etag || ''); } catch (e) { return false; }
      return true;
    },
    installApk: function () {
      if (typeof NATIVE.installApk !== 'function') return false;
      try { NATIVE.installApk(); } catch (e) { return false; }
      return true;
    },
    cancelUpdate: function () {
      try { if (typeof NATIVE.cancelDownload === 'function') NATIVE.cancelDownload(); } catch (e) {}
    },
    updateState: function () {
      try { return typeof NATIVE.updateState === 'function' ? (NATIVE.updateState() || '') : ''; } catch (e) { return ''; }
    },
    /* 不计费网络（Wi-Fi/以太网）：菜单查到新版时据此决定要不要静默预下载 */
    isWifi: function () {
      try { return typeof NATIVE.isWifi === 'function' ? !!NATIVE.isWifi() : false; } catch (e) { return false; }
    }
  };

  /* 原生视频播放页还在不在。旧 APK 没这个桥方法：一律当「还在」，
     调用方不用到处判断桥方法存不存在，行为也就退回改造前 */
  FM.android.videoAlive = function () {
    try {
      return typeof NATIVE.videoAlive === 'function' ? !!NATIVE.videoAlive() : true;
    } catch (e) {
      return true;
    }
  };

  /* 播放进度 → 锁屏/通知栏进度条（节流到 1s；seek 大跳变或切集后首帧立即推）。
     安卓原生播放时 PlaybackService 由原生 audioTick 每秒更新，网页这一路只在页面
     可见时补；藏到后台后停掉每秒 setProgress，少走一次跨 JNI。播放 / 暂停 / 切集等
     事件走 syncMedia 的 force=true，不会被隐藏态拦掉。 */
  let lastProgPush = 0;
  let lastPos = -1;
  let forceNextTime = false;
  function pushProgress(cur, dur, force) {
    const pos = Math.round((cur || 0) * 1000);
    const d = Math.round((dur || 0) * 1000);
    const now = Date.now();
    const jumped = lastPos >= 0 && Math.abs(pos - lastPos) > 2000;
    if (!force && !forceNextTime && !jumped && document.hidden) return;
    if (!force && !forceNextTime && !jumped && now - lastProgPush < 1000) return;
    forceNextTime = false;
    lastProgPush = now;
    lastPos = pos;
    try { NATIVE.setProgress(pos, d); } catch (e) {}
  }
  FM.player.on('time', function (cur, dur) { pushProgress(cur, dur, false); });
  /* 切集后第一帧带新时长，必须立即推，否则锁屏会短暂沿用上一集的时长 */
  FM.player.on('track', function () { forceNextTime = true; lastPos = -1; });

  /* 播放状态是唯一需要主动上报的东西：其余（切集、界面）都在网页里 */
  FM.player.on('state', function () { syncMedia(true); });
  FM.player.on('track', function () { syncMedia(true); });
  FM.player.on('stop', function () { syncMedia(true); });
  /* ── 手势收敛（壳内补刀）──
     网页层已经用 touch-action / user-select 把缩放和选字压住了，这里补原生路径拦不住的两处：
     1) 长按图片、链接时弹出的系统 contextmenu；
     2) iOS 那套 gesturestart（个别 WebView 也会派发，写上零成本）。
     输入控件与 .selectable 纯文字（库路径、服务器地址）一律放行，别把「长按复制」一起禁掉。 */
  const SELECTABLE = 'input,textarea,select,[contenteditable]:not([contenteditable="false"]),.selectable';
  function selectableAt(el) {
    return !!(el && el.nodeType === 1 && el.closest && el.closest(SELECTABLE));
  }
  document.addEventListener('contextmenu', function (e) {
    if (!selectableAt(e.target)) e.preventDefault();
  }, { passive: false });
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(function (type) {
    document.addEventListener(type, function (e) { e.preventDefault(); }, { passive: false });
  });

  /* 选字白名单 → 壳：壳里默认不建文本选择 ActionMode（MainActivity.NoSelectWeb），
     只在上面的两种情况放行。手指落下和焦点变化时各算一次；状态没变就不跨 JNI
     （老 APK 没这个方法，typeof 挡一下，此时壳里那条 startActionMode 覆写也不存在，互不影响；
     壳侧默认也是「允许」，所以没上报过的页面——比如不加载本脚本的登录页——保持原生行为）。 */
  let allowSelect = null;
  function reportSelect(on) {
    if (allowSelect === on) return;
    allowSelect = on;
    try { if (typeof NATIVE.setSelectAllowed === 'function') NATIVE.setSelectAllowed(on); } catch (e) {}
  }
  /* 手指落点优先：输入框失焦后如果还留着焦点，不能因此把整页选字放开 */
  document.addEventListener('touchstart', function (e) {
    reportSelect(selectableAt(e.target));
  }, { capture: true, passive: true });
  document.addEventListener('focusin', function (e) { reportSelect(selectableAt(e.target)); }, true);
  document.addEventListener('focusout', function () {
    /* 焦点已经移走，等一拍再看最终落点（从一个输入框直接点进另一个） */
    setTimeout(function () { reportSelect(selectableAt(document.activeElement)); }, 0);
  }, true);

  /* 回前台补一次状态。每次 syncMedia(true) 都是三次跨 JNI 调用，Java 侧每个还会重发
     一次通知栏，所以「秒切回来（瞄一眼通知）」这种内容没变就推的情况要省掉。
     但也不能无限省：Bridge.setPlaying 在播放时会顺带 PlaybackService.start()，这条推送
     同时是「服务被系统收掉后拉活」的心跳，离开够久就照旧推一次。
     注意只在「这一侧」去重：Java 的 PlaybackService.onCreate 靠 FM.android.syncMedia(true)
     强制重推来修首次推送丢失，那条路不能拦，所以 push() 本身不做去重。 */
  const HEARTBEAT_MS = 30000;
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    /* 后台期间原生可能播了很久、网页节流没跟上：先把原生进度并回来再补推 */
    try { syncNativeProgress(); } catch (e) {}
    try { if (FM.ui && FM.ui.refreshBarTime) FM.ui.refreshBarTime(); } catch (e) {}
    try { if (!nativeAdopted) adoptNative(); } catch (e) {}
    if (Date.now() - hiddenAt < HEARTBEAT_MS && stateKey() === lastPushKey) return;
    syncMedia(true);
  });

  /* 回前台自检：原生播放页已经不在了（被系统回收 / 被 MainActivity 清栈），
     网页却还停在「视频交给原生」，底栏播放键和封面就会全都没反应。
     这种把状态交回网页播放器；点播放会按队列和进度重新拉起原生播放页。
     （壳那边 onDestroy 会补一条 closed，这条只是兜住「JS 回调也丢了」的情况） */
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) return;
    if (!FM.player.nativeVideo) return;
    if (FM.android.videoAlive()) return;
    FM.player.onNative('closed', {});
  });

  /* 启动时先把原生落盘的进度合回本地（进程重启后 localStorage 可能落后很多） */
  try { syncNativeProgress(); } catch (e) {}

  /* 首帧之后补一次，让通知栏在没播放时也有正确的标题；
     补完再告诉壳「网页就绪」，壳会把「App 没起来时通知栏按下的播放/暂停」补执行
     （旧 APK 没这个方法，typeof 挡一下） */
  setTimeout(function () {
    try { if (!nativeAdopted) adoptNative(); } catch (e) {}
    syncMedia(true);
    try { if (typeof NATIVE.ready === 'function') NATIVE.ready(); } catch (e) {}
  }, 1200);
  /* 已下载清单在首帧前拉一次，曲目列表第一眼就带标记 */
  refreshDownloads();

  /* 启动时静默查一次更新：有新版本弹一次轻提示（同一版本只提示一次），
     Wi-Fi 下顺带把包预下载好。放 5 秒后再发，别跟首屏和播放队列抢带宽。 */
  setTimeout(function () {
    try { if (FM.ui && FM.ui.checkUpdate) FM.ui.checkUpdate({ notify: true }); } catch (e) {}
  }, 5000);
})(window.FM);
