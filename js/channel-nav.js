/* 频道归属判定（纯函数，便于单测）：
   安卓返回手势 / 手机顶栏返回最终落到频道首页，这里集中回答“当前页面 / 曲目属于哪个频道”。
   多频道可能共用同一个资源库（默认单库时音乐 / 影视 / 有声书都固定到活动库），
   所以先看专辑内容与进入时的来源频道；只有库 id 能唯一归属某个频道时才用库 id 判断。 */
(function (root) {
  'use strict';

  function homeHash(ch) {
    if (ch === 'music') return '#/music';
    if (ch === 'radio') return '#/radio';
    if (ch === 'video') return '#/video';
    if (ch === 'audiobook') return '#/audiobook';
    if (ch === 'me') return '#/me';
    return '#/';
  }

  function same(a, b) { return !!a && !!b && a === b; }

  /* o: { album, libId, origin, videoLib, audioLib, musicLib, musicDefault } */
  function ofAlbum(o) {
    o = o || {};
    const a = o.album;
    if (a && a.count && (a.videoCount || 0) >= a.count) return 'video';
    const origin = o.origin;
    if (origin === 'music' || origin === 'audiobook' || origin === 'video') return origin;
    const libId = o.libId || '';
    const v = o.videoLib || '';
    const au = o.audioLib || '';
    const m = o.musicLib || o.musicDefault || '';
    if (libId && m && libId === m && !same(m, v) && !same(m, au)) return 'music';
    if (libId && v && libId === v && !same(v, m) && !same(v, au)) return 'video';
    if (libId && au && libId === au) return 'audiobook';
    return 'audiobook';
  }

  /* o: { track, albumOrigin, view, isMusicTrack } */
  function ofTrack(o) {
    o = o || {};
    const t = o.track;
    if (!t) return '';
    if (t.radio) return 'radio';
    if (t.kind === 'video') return 'video';
    if (t.music) return 'music';
    const origin = o.albumOrigin;
    if (origin === 'music' || origin === 'audiobook' || origin === 'video') return origin;
    if (o.view === 'music' || o.view === 'audiobook' || o.view === 'video') return o.view;
    if (o.isMusicTrack) return 'music';
    return 'audiobook';
  }

  /* 子页 → 频道；albumChannel 由调用方按专辑来源算好 */
  function ofView(v, albumChannel, catKind) {
    if (v === 'album') return albumChannel || 'home';
    if (v === 'cat') return catKind === 'audio' ? 'audiobook' : 'home';
    if (v === 'hot') return 'home';
    if (v === 'fav' || v === 'favTracks' || v === 'continue' || v === 'recent' ||
        v === 'stats' || v === 'albumManage' || v === 'downloads' ||
        v === 'dlAlbum' || v === 'dlMore' || v === 'dlRemove') return 'me';
    if (v === 'home' || v === 'audiobook' || v === 'radio' || v === 'music' || v === 'video' || v === 'me') return v;
    return 'home';
  }

  /* 音乐页签与来源偏好（music.mode）互转：「精选」承载本地音乐页面；
     其余页签（推荐 / 发现 / 榜单 / 歌手）都算在线音乐。旧值 local / 未设置都落到「精选」。 */
  function musicTabOfMode(mode) {
    return mode === 'online' ? 'recommend' : 'featured';
  }
  function musicModeOfTab(tab) {
    return tab === 'featured' ? 'local' : 'online';
  }

  root.FM = root.FM || {};
  root.FM.channelNav = {
    homeHash: homeHash,
    ofAlbum: ofAlbum,
    ofTrack: ofTrack,
    ofView: ofView,
    musicTabOfMode: musicTabOfMode,
    musicModeOfTab: musicModeOfTab
  };
})(window);
