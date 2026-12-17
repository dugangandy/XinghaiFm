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
  let srcUrl = '';

  /* 原生把播放状态推回来：更新影子状态并派发对应事件 */
  function onNativeState(json) {
    let d = null;
    try { d = JSON.parse(json); } catch (e) { return; }
    if (!d) return;
    const pos = (Number(d.pos) || 0) / 1000;
    const dur = (Number(d.dur) || 0) / 1000;
    const wasPlaying = st.playing;
    const wasLoaded = st.loaded;

    /* 只认当前这条的状态：切集过渡期旧曲目的回推不能污染新曲目 */
    if (d.id && pendingId && d.id !== pendingId) return;

    st.playing = !!d.playing;
    st.pos = pos;
    if (dur > 0) st.dur = dur;

    if (!wasLoaded && st.dur > 0) {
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
    /* 错误归属：原生 onError 已经带了 id，旧曲目的错误不能污染新曲目的状态 */
    if (d && d.id && pendingId && d.id !== pendingId) return;
    st.err = { code: 2, message: (d && d.msg) || '媒体加载失败，请重试或重新扫描' };
    st.playing = false;
    /* 先派发 pause：此时仍是 loaded 态，currentTime 还是出错前的位置，
       player.js 的 pause 处理会据此把进度落盘（saveProgress）。
       顺序不能反，否则下面置未加载后 currentTime 归 0，会把进度冲成 0。 */
    bus.emit('pause');
    /* 再标记「未加载」：让 player.js 的 deadSource() 命中
       （readyState=0 且 duration=NaN），下次点播放会走 reloadAt() 重新签名取源，
       而不是拿过期地址原地 ap.play() 空转。原生恢复后 onNativeState 会重新置 loaded */
    st.loaded = false;
    bus.emit('error');
  }

  function onNativeEnded(id) {
    /* 快切集时旧集的 ended 可能晚到：只让当前这条触发 ended，
       否则旧集播完会把新集跳到下一集 */
    if (id && pendingId && String(id) !== pendingId) return;
    st.playing = false;
    bus.emit('ended');
    bus.emit('pause');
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

    removeAttribute: function () {},
    setAttribute: function () {},
    load: function () {
      if (!srcUrl) return;
      /* 起播参数在 play() 里给；这里先把源交给原生（暂不播）。
         pendingId 由 FM.player 的 track 事件通过 setTrack() 同步设置，
         事件监听注册在 player.js 内，先于这里的 load() 触发 */
      try {
        NATIVE.audioLoad(JSON.stringify({
          id: pendingId,
          rel: srcUrl,
          start: Math.round(pendingStart * 1000),
          autoplay: pendingAutoplay,
          speed: st.rate
        }));
      } catch (e) {}
    },
    play: function () {
      pendingAutoplay = true;
      if (srcUrl) {
        try {
          NATIVE.audioLoad(JSON.stringify({
            id: pendingId,
            rel: srcUrl,
            start: Math.round(pendingStart * 1000),
            autoplay: true,
            speed: st.rate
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
    /* 换集时告诉垫片「接下来是哪一条」，原生回推靠它做归属校验 */
    setTrack: function (track) {
      if (!track) return;
      pendingId = String(track.id || '');
      pendingStart = 0;
    },
    setStart: function (sec) {
      pendingStart = Number(sec) || 0;
    },
    onState: onNativeState,
    onEnded: onNativeEnded,
    onError: onNativeError,
    /* 供界面读的只读快照 */
    snapshot: function () {
      return { id: st.id, playing: st.playing, pos: st.pos, dur: st.dur, loaded: st.loaded };
    }
  };
})(window.FM);
