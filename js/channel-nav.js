/* 频道归属判定（纯函数，便于单测）：
   安卓返回手势 / 手机顶栏返回最终落到频道首页，这里集中回答“当前页面 / 曲目属于哪个频道”。
   多频道可能共用同一个资源库（默认单库时音乐 / 影视 / 有声书都固定到活动库），
   所以先看专辑内容与进入时的来源频道（频道 tab、首页热听/分类、我的收藏/下载等入口都算）；
   只有库 id 能唯一归属某个频道时才用库 id 判断。 */
(function (root) {
  'use strict';

  /* 喜马拉雅在线首页：有声书频道里的一级页签「喜马拉雅」的落地页，
     和本地有声书首页（#/audiobook）不是同一个页面 */
  const XMLY_HOME = '#/audiobook/online';
  /* 云听在线首页：有声书频道第三个来源页签「云听」的落地页（#/audiobook/online/yting[/子页]） */
  const YTING_HOME = '#/audiobook/online/yting';

  function homeHash(ch) {
    if (ch === 'music') return '#/music';
    if (ch === 'radio') return '#/radio';
    if (ch === 'video') return '#/video';
    if (ch === 'audiobook') return '#/audiobook';
    if (ch === 'me') return '#/me';
    return '#/';
  }

  /* 返回落点（纯函数）：喜马拉雅页签内的子页（专辑详情 / 曲目列表 / 搜索等）与
     喜马拉雅曲目的播放页，返回固定回喜马拉雅首页，不落有声书频道默认的本地页；
     只看当前视图 / 曲目，与进入路径（首页 / 搜索 / 分类 / 排行 / 我的 / 深链）无关。
     o: { view, track, channel } */
  function backHash(o) {
    o = o || {};
    const t = o.track;
    if ((t && t.yting) || o.source === 'yting') return YTING_HOME;
    if (o.view === 'xmly' || (t && t.xmly)) return XMLY_HOME;
    return o.channel ? homeHash(o.channel) : '';
  }

  function same(a, b) { return !!a && !!b && a === b; }

  /* 可以当“来源频道”的页面频道：频道 tab 与首页 / 我的（收藏、下载、热听等入口） */
  function isOrigin(o) {
    return o === 'music' || o === 'audiobook' || o === 'video' ||
      o === 'home' || o === 'me' || o === 'radio';
  }

  /* o: { album, libId, origin, videoLib, audioLib, musicLib, musicDefault } */
  function ofAlbum(o) {
    o = o || {};
    const a = o.album;
    if (a && a.count && (a.videoCount || 0) >= a.count) return 'video';
    const origin = o.origin;
    if (isOrigin(origin)) return origin;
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
    if (t.xmly || t.yting) return 'audiobook';
    if (t.kind === 'video') return 'video';
    if (t.music) return 'music';
    const origin = o.albumOrigin;
    if (isOrigin(origin)) return origin;
    if (o.view === 'music' || o.view === 'audiobook' || o.view === 'video') return o.view;
    if (o.isMusicTrack) return 'music';
    return 'audiobook';
  }

  /* 子页 → 频道；albumChannel 由调用方按专辑来源算好。
     分类页只从首页（分类/tab 行）进入，/audio 只是首页分类的音频过滤，不归有声书频道；
     有声书频道里的「查看全部」分类页（abcat）从有声书页进入，归有声书频道 */
  function ofView(v, albumChannel) {
    if (v === 'album') return albumChannel || 'home';
    if (v === 'cat') return 'home';
    if (v === 'abcat' || v === 'xmly') return 'audiobook';
    if (v === 'videoOnline') return 'video';
    if (v === 'hot') return 'home';
    if (v === 'fav' || v === 'favTracks' || v === 'continue' || v === 'recent' ||
        v === 'stats' || v === 'albumManage' || v === 'downloads' ||
        v === 'dlAlbum' || v === 'dlMore' || v === 'dlRemove') return 'me';
    if (v === 'home' || v === 'audiobook' || v === 'radio' || v === 'music' || v === 'video' || v === 'me' || v === 'videoOnline') return v === 'videoOnline' ? 'video' : v;
    return 'home';
  }

  /* 顶层频道轨迹：首页快捷入口 / 底部 tab 切换频道时记下来源。
     trailPush 首个路由只记当前频道（冷启动深链不把默认首页当上一页）；
     回到首页时清空轨迹，首页再按返回才退后台 / 退出；连续重复频道不重复记。 */
  const TRAIL_MAX = 12;
  function trailPush(trail, ch, first) {
    if (!Array.isArray(trail) || !ch) return trail;
    if (first) { trail.length = 0; trail.push(ch); return trail; }
    if (trail[trail.length - 1] === ch) return trail;
    if (ch === 'home') { trail.length = 0; trail.push('home'); return trail; }
    trail.push(ch);
    if (trail.length > TRAIL_MAX) trail.shift();
    return trail;
  }
  function trailPrev(trail) {
    return Array.isArray(trail) && trail.length > 1 ? trail[trail.length - 2] : '';
  }

  /* 音乐页签与来源偏好（music.mode）互转：「精选」承载本地音乐页面；
     其余页签（推荐 / 发现 / 榜单 / 歌手）都算在线音乐。旧值 local / 未设置都落到「精选」。 */
  function musicTabOfMode(mode) {
    return mode === 'online' ? 'recommend' : 'featured';
  }
  function musicModeOfTab(tab) {
    return tab === 'featured' ? 'local' : 'online';
  }

  /* 库的音乐分（0 = 不像音乐库，越小越优先）：与 tools/serve.js 的 musicRankOf 同一套规则。
     网页版 / 安卓的前端拿不到资源库路径（/api/libs 出于安全不下发 path），分不清
     「E:\Music」（音乐）和「喜马拉雅FM」（有声书），所以由服务端把 musicRank 一并下发；
     服务端给了就用服务端的，桌面端本来就有 path，按本地规则算。
     l: { id, name, path?, shared?, musicRank? } */
  function musicRankOf(l) {
    if (!l) return 0;
    const srv = Number(l.musicRank) || 0;
    if (srv) return srv;
    const p = String(l.path || '').replace(/\\/g, '/').replace(/\/+$/, '');
    const base = p.split('/').pop() || '';
    const name = String(l.name || '');
    const shared = !!l.shared;
    if (!shared && /^(music|音乐)$/i.test(base)) return 1;
    if (/^(music|音乐)$/i.test(base)) return 2;
    if (!shared && /音乐|music/i.test(name)) return 3;
    if (/音乐|music/i.test(name)) return 4;
    if (/(^|[\\\/])(music|音乐)([\\\/]|$)/i.test(p)) return 5;
    return 0;
  }
  /* 库里有没有像音乐库的：没有 = 用户没有本地音乐权限（「精选」页签要藏起来） */
  function hasMusicLib(libs) {
    const list = Array.isArray(libs) ? libs : [];
    for (let i = 0; i < list.length; i++) {
      if (musicRankOf(list[i])) return true;
    }
    return false;
  }

  root.FM = root.FM || {};
  root.FM.channelNav = {
    homeHash: homeHash,
    XMLY_HOME: XMLY_HOME,
    YTING_HOME: YTING_HOME,
    backHash: backHash,
    ofAlbum: ofAlbum,
    ofTrack: ofTrack,
    ofView: ofView,
    trailPush: trailPush,
    trailPrev: trailPrev,
    musicTabOfMode: musicTabOfMode,
    musicModeOfTab: musicModeOfTab,
    musicRankOf: musicRankOf,
    hasMusicLib: hasMusicLib
  };
})(window);
