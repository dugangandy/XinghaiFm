/* ── native-audio.js · 原生音频垫片（仅在安卓壳里启用）────────────
 *
 * 为什么需要它：
 * 熄屏 / 进后台后，WebView 的渲染进程会被系统节流。此时 <audio> 连数据源都建不起来
 * （实测 readyState 恒 0、networkState 恒 3，loadedmetadata / error 都不触发），
 * play() 永远不 resolve。表现就是「通知栏点播放没声音、进度 0:00，点开界面才恢复」。
 *
 * 做法：用一个「长得像 HTMLMediaElement」的对象顶替页面里的 <audio>，
 * 声音由原生 ExoPlayer 出，状态由原生回推。player.js 那套逻辑一行不用改，
 * 因为它看到的仍然是一个标准的 media 元素。
 *
 * 只在 window.fmAndroid 存在时启用；桌面 / 浏览器继续用真的 <audio>。
 */
(function (FM) {
  'use strict';

  const NATIVE = typeof window !== 'undefined' && window.fmAndroid;
  if (!NATIVE || typeof NATIVE.audioLoad !== 'function') return;

  /* 极简事件总线：只需要 addEventListener / removeEventListener / emit */
  function emitter() {
    const map = Object.create(null);
    return {
      on: function (type, fn) {
        (map[type] || (map[type] = [])).push(fn);
      },
      off: function (type, fn) {
        const a = map[type];
        if (!a) return;
        const i = a.indexOf(fn);
        if (i >= 0) a.splice(i, 1);
      },
      emit: function (type, a, b) {
        const list = map[type];
        if (!list) return;
        /* 复制一份再遍历：监听器里可能自己摘掉自己 */
        list.slice().forEach(function (fn) {
          try { fn({ type: type, target: shim, data: a, detail: b }); } catch (e) {}
        });
      }
    };
  }

  const bus = emitter();

  /* 当前状态：全部由原生推上来，网页不自己猜 */
  const st = {
    id: '',
    playing: false,
    pos: 0,          // 秒
    dur: 0,          // 秒
    rate: 1,
    volume: 1,
    muted: false,
    loaded: false,   // 元数据到了没有
    err: null
  };

  let pendingAutoplay = false;
  let pendingStart = 0;
  let pendingId = '';
  let pendingLive = false;   // 直播（无固定时长）：原生 ready 就算元数据到了，不能等 dur > 0
  let pendingRadio = false;  // 电台曲目：原生侧据此不在自动重连时误弹「播放失败」
  let srcUrl = '';

  /* 原生回推的归属校验：带 id 字段的必须正好是当前这条（空串也算——原生刚 stop 的
     迟到回推 id 为空，不能拿它把刚换上的新曲目状态冲掉）；旧 APK 的回推没带 id 字段，
     保留旧行为放行。没有源（已 stop）的回推由调用处的 !srcUrl 挡住。 */
  function foreignPush(d) {
    if (!d || !Object.prototype.hasOwnProperty.call(d, 'id')) return false;
    return String(d.id || '') !== pendingId;
  }

  /* 原生把播放状态推回来：更新影子状态并派发对应事件 */
  function onNativeState(json) {
    let d = null;
    try { d = JSON.parse(json); } catch (e) { return; }
    if (!d) return;
    const pos = (Number(d.pos) || 0) / 1000;
    const dur = (Number(d.dur) || 0) / 1000;
    /* 已经 stop/清空（没有当前源）：原生延迟回推的旧曲目状态一律不认。
       切库时 P.stop() 只是把「停」的指令丢给原生主线程，主线程处理完之前可能还有
       一帧旧曲目 playing=true 的回推；认了它就会把旧曲目重新画回底栏、甚至重新起播。 */
    if (!srcUrl) return;
    const wasPlaying = st.playing;
    const wasLoaded = st.loaded;

    /* 只认当前这条的状态：切集过渡期旧曲目的回推不能污染新曲目 */
    if (foreignPush(d)) return;

    st.id = d.id ? String(d.id) : '';
    st.playing = !!d.playing;
    /* 原生侧自己停了（通知栏/耳机暂停、来电抢焦点、播完）：下次 load() 不能再
       按旧的自动播放意图起播。后台暂停走的是原生，不经过 shim.pause() */
    if (!st.playing) pendingAutoplay = false;
    st.pos = pos;
    if (dur > 0) st.dur = dur;

    if (!wasLoaded && (st.dur > 0 || (pendingLive && d && d.ready))) {
      st.loaded = true;
      bus.emit('loadedmetadata');
      bus.emit('durationchange');
      bus.emit('canplay');
    }
    if (st.loaded) {
      bus.emit('timeupdate');
      if (wasPlaying !== st.playing) {
        bus.emit(st.playing ? 'play' : 'pause');
        bus.emit(st.playing ? 'playing' : 'waiting');
      }
    }
  }

  /* 原生错误回推：player.js 的 once() 靠 'error' 事件立即 reject，
     不然只能等 15 秒兜底超时。错误对象对齐 MediaError 的 code 字段（2 = 网络） */
  function onNativeError(json) {
    let d = null;
    try { d = json ? JSON.parse(json) : null; } catch (e) {}
    /* 已 stop / 无当前源时的迟到错误不属于任何一集，别弹「播放失败」 */
    if (!srcUrl) return;
    /* 错误归属：原生 onError 已经带了 id，旧曲目的错误不能污染新曲目的状态 */
    if (foreignPush(d)) return;
    st.err = { code: 2, message: (d && d.msg) || '媒体加载失败，请重试或重新扫描' };
    st.playing = false;
    /* 先派发 pause：此时仍是 loaded 态，currentTime 还是出错前的位置，
       player.js 的 pause 处理会据此把进度落盘（saveProgress）。
       顺序不能反，否则下面置未加载后 currentTime 归 0，会把进度冲成 0。
       带上 error 标记：这不是用户暂停，播放内核不能据此取消电台直播自动重连 */
    bus.emit('pause', { error: true });
    /* 再标记「未加载」：让 player.js 的 deadSource() 命中
       （readyState=0 且 duration=NaN），下次点播放会走 reloadAt() 重新签名取源，
       而不是拿过期地址原地 ap.play() 空转。原生恢复后 onNativeState 会重新置 loaded */
    st.loaded = false;
    bus.emit('error');
  }

  function onNativeEnded(id) {
    /* 已经 stop / 换库清空：旧集迟到的 ended 不能再触发「下一集」 */
    if (!srcUrl) return;
    /* 快切集时旧集的 ended 可能晚到：只让当前这条触发 ended，
       否则旧集播完会把新集跳到下一集 */
    if (id && String(id) !== pendingId) return;
    st.playing = false;
    bus.emit('ended');
    bus.emit('pause');
  }

  /* ── 原生持久化进度 → 本地 DB ──
     后台/熄屏时 WebView 被节流甚至被回收，进度上报可能停更很久；ExoPlayer 那边
     自己把位置落了一份（见 AudioPlayer.persistNow / audioState）。回到前台或重新
     打开页面时用它补回落后的进度。按时间戳合并：旧的原生快照不会盖掉新写的记录。 */
  function nativeState() {
    if (typeof NATIVE.audioState !== 'function') return null;
    try {
      const d = JSON.parse(NATIVE.audioState() || 'null');
      return (d && d.id) ? d : null;
    } catch (e) { return null; }
  }

  function syncFromNative(state) {
    const d = state || nativeState();
    if (!d || !d.id) return null;
    const id = String(d.id);
    /* 在线音乐（music:*）不在资源库里：原生也会为它落盘进度，但不能把这种假 id
       写进本地库进度或推到服务端 meta，否则活动库会攒一堆听不到的脏记录 */
    if (id.indexOf('music:') === 0) return d;
    /* 原生记录带资源库上下文：切库后别把别的库的曲目进度并进当前库 / 推到当前库的 meta。
       老记录没有 libId 时无法校验，按旧行为兼容 */
    const curLib = (FM.lib && FM.lib.libId) || '';
    const dLib = d.libId ? String(d.libId) : '';
    if (dLib && dLib !== curLib) return d;
    const p = Math.max(0, (Number(d.pos) || 0) / 1000);
    const dur = Math.max(0, (Number(d.dur) || 0) / 1000);
    /* 正在播放的快照位置是实时的，可以用当前时刻当时间戳；暂停/落盘记录只能用
       原始落盘时刻，否则很久以前的暂停会被当成刚发生的新进度盖掉别处 */
    const rawT = Number(d.t) || 0;
    const t = d.playing ? Math.max(rawT, Date.now()) : rawT;
    /* 没有落盘时间戳（刚切源还没 seek）不参与合并，不能拿「现在」冒充新进度 */
    if (!t) return d;
    let prev = null;
    try { prev = (FM.lib && FM.lib.progressOf) ? FM.lib.progressOf(id) : null; } catch (e) {}
    /* 本地（网页或别的设备同步来的）已经更新：不要拿旧快照往回盖 */
    if (prev && t <= (Number(prev.t) || 0)) return d;
    const done = (dur > 0 && p / dur > 0.965) || !!(prev && prev.done);
    try {
      if (FM.lib && FM.lib.setProgress) FM.lib.setProgress(id, p, dur, done, t);
    } catch (e) {}
    try {
      if (FM.fs && FM.fs.canSyncMeta && FM.fs.canSyncMeta() && FM.fs.pushProgress) {
        FM.fs.pushProgress({ id: id, p: p, d: dur, t: t, done: done });
      }
    } catch (e) {}
    return d;
  }

  /* 影子元素：接口对齐 HTMLMediaElement 的常用子集 */
  const shim = {
    /* 标记位：别的模块靠它判断「这台媒体不能用 WebAudio 接」 */
    dataset: {},
    isNativeAudio: true,

    get src() { return srcUrl; },
    set src(v) {
      srcUrl = String(v || '');
      st.loaded = false;
      st.err = null;
      /* 换源必须清掉上一条的时长/位置：否则新集首帧原生若 dur=0，
         onNativeState 里 `if (dur > 0)` 不更新，会用上一条的旧时长误发
         loadedmetadata，导致续播位置被旧时长裁剪、界面显示错时长 */
      st.dur = 0;
      st.pos = 0;
      /* 与真实 <audio> 对齐：换源要派发 emptied + loadstart。
         player.js 的换集过渡判断（mediaTrackId = null）靠这两个事件 */
      bus.emit('emptied');
      bus.emit('loadstart');
    },
    get currentSrc() { return srcUrl; },

    get currentTime() { return st.loaded ? st.pos : 0; },
    set currentTime(v) {
      const t = Number(v);
      if (!isFinite(t) || t < 0) return;
      st.pos = t;
      try { NATIVE.audioSeek(t * 1000); } catch (e) {}
    },

    get duration() { return st.loaded ? st.dur : NaN; },
    get paused() { return !st.playing; },
    get ended() { return false; },
    get readyState() { return st.loaded ? 4 : 0; },
    get networkState() { return st.loaded ? 1 : 0; },
    get error() { return st.err; },

    get volume() { return st.volume; },
    set volume(v) {
      st.volume = Math.max(0, Math.min(1, Number(v) || 0));
      /* 原生播放器音量不跟网页走：手机音量键才是真的，这里只记着给界面显示 */
    },
    get muted() { return st.muted; },
    set muted(v) { st.muted = !!v; },

    get playbackRate() { return st.rate; },
    set playbackRate(v) {
      const r = Number(v);
      if (!isFinite(r) || r <= 0) return;
      st.rate = r;
      try { NATIVE.audioRate(r); } catch (e) {}
    },

    /* video 专用属性：音频垫片恒为 0，player.js 靠它判断「其实是音频」 */
    videoWidth: 0,
    videoHeight: 0,

    removeAttribute: function (name) {
      /* 只处理 src：stopEl() 用 removeAttribute('src') 清媒体，真实 <audio> 会把源清掉，
         以前这里是空操作，原生里旧曲目一直挂着，切库/清队列后还能被通知栏误播 */
      if (String(name || '').toLowerCase() !== 'src') return;
      srcUrl = '';
      st.id = '';
      st.loaded = false;
      st.playing = false;
      st.pos = 0;
      st.dur = 0;
      st.err = null;
      pendingAutoplay = false;
      /* 当前曲目已作废：清掉「接下来是哪条」的归属，之后原生再回推旧 id 会被直接丢掉 */
      pendingId = '';
      pendingStart = 0;
      pendingLive = false;
      pendingRadio = false;
      try { if (NATIVE.audioStop) NATIVE.audioStop(); } catch (e) {}
      bus.emit('emptied');
    },
    setAttribute: function () {},
    load: function () {
      if (!srcUrl) return;
      /* 与真实 <audio> 对齐：load() 只是重新装载，不起播（起播由 play() 负责）。
         重置 loaded 让原生下一次回推重新派发 loadedmetadata —— rearm() 靠它等重挂完成，
         不重置会一直等到 once() 的 15 秒兜底超时。 */
      st.loaded = false;
      st.err = null;
      st.playing = false;
      st.pos = 0;
      st.dur = 0;
      try {
        NATIVE.audioLoad(JSON.stringify({
          id: pendingId,
          rel: srcUrl,
          start: Math.round(pendingStart * 1000),
          autoplay: false,
          live: pendingLive,
          radio: pendingRadio,
          speed: st.rate,
          libId: (FM.lib && FM.lib.libId) || ''
        }));
      } catch (e) {}
    },
    play: function () {
      pendingAutoplay = true;
      /* 源已经由 load() 交给原生了，这里只要让 ExoPlayer 开始/继续播。
         走 audioPlay 不再重发 audioLoad：重发会带上 start=pendingStart（常为 0），
         也会把同一集重置回旧位置。旧 APK 没有 audioPlay 时退回 audioLoad */
      if (typeof NATIVE.audioPlay === 'function') {
        try { NATIVE.audioPlay(); } catch (e) {}
      } else if (srcUrl) {
        try {
          NATIVE.audioLoad(JSON.stringify({
            id: pendingId,
            rel: srcUrl,
            start: 0,
            autoplay: true,
            live: pendingLive,
            radio: pendingRadio,
            speed: st.rate,
            libId: (FM.lib && FM.lib.libId) || ''
          }));
        } catch (e) {}
      }
      return Promise.resolve();
    },
    pause: function () {
      pendingAutoplay = false;
      try { NATIVE.audioPause(); } catch (e) {}
    },
    addEventListener: function (type, fn) { bus.on(type, fn); },
    removeEventListener: function (type, fn) { bus.off(type, fn); },
    /* 老代码可能直接赋 onxxx */
    onloadedmetadata: null,
    onerror: null,
    onended: null
  };

  /* 暴露给 player.js：拿它顶替 <audio> 元素 */
  FM.nativeAudio = {
    element: function () { return shim; },
    /* 换集时告诉垫片「接下来是哪一条」，原生回推靠它做归属校验。
       原生自己切歌（熄屏播完续下一首 / 蓝牙上一首下一首）时带 rel：垫片先切到
       新曲目的归属与源地址，清掉旧曲的 loaded / 时长 / 位置，等原生状态回推重建。 */
    setTrack: function (track, rel) {
      if (!track) return;
      pendingId = String(track.id || '');
      pendingStart = 0;
      pendingLive = !!track.live;
      pendingRadio = !!track.radio;
      if (rel !== undefined) {
        srcUrl = String(rel || '');
        st.id = pendingId;
        /* 原生切歌都是 autoplay，先按播放态占位：避免 track 事件里的 syncMedia
           把通知栏刷成暂停，随后原生状态回推会校正位置 / 时长 */
        st.playing = !!srcUrl;
        st.loaded = false;
        st.pos = 0;
        st.dur = 0;
        st.err = null;
      }
    },
    setStart: function (sec) {
      pendingStart = Number(sec) || 0;
    },
    onState: onNativeState,
    onEnded: onNativeEnded,
    onError: onNativeError,
    nativeState: nativeState,
    syncFromNative: syncFromNative,
    /* 供界面读的只读快照 */
    snapshot: function () {
      return { id: st.id, playing: st.playing, pos: st.pos, dur: st.dur, loaded: st.loaded };
    }
  };
})(window.FM);
