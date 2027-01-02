/* ── js/video-ui.js · 在线视频频道页（#/video/online）───────────────
 * 路由：#/video/online                                → 来源列表
 *       #/video/online/m/<mode>[/c/<channel>]         → 频道流
 *       #/video/online/m/<mode>/d/<id>                → 详情 / 选集
 *       #/video/online/m/<mode>/p/<id>/<ep>[/<route>] → 播放
 * 页面只通过 FM.video 拿数据；播放复用浏览器 <video> / hls.js。 */
(function () {
  'use strict';
  const FM = window.FM;
  if (!FM) return;

  const HOME = '#/video/online';
  const PREFERRED = { bili: 'hot', hongguo: 'recommend', live: 'rec_huya' };
  /* 平台强调色（MyDouyin 深色态取值），注入 --vd-accent 驱动页签下划线 / 主按钮 */
  const ACCENT = { bili: '#FB7299', hongguo: '#FF4D3D', live: '#10B981', netdisk: '#0EA5E9' };
  /* 切换平台页的展示目录：与效果图 plan/video-online-mockup.html 一致。
     仅 KNOWN_MODES（B 站/红果/聚合直播）可能点亮；其余灰显占位——
     真实可用性以后端 status.modes 为准，这里只是「设计目标」展示。
     group/desc/proxy 供「设置 · 平台显隐与分组」页复用（文案对齐 MyDouyin 安卓端 modeTagline）。 */
  const PLATFORMS = [
    { id: 'douyin',  label: '抖音',    glyph: '♪', appGlyph: '♪', tag: 'login', group: '短视频', desc: '短视频、精选长视频与直播' },
    { id: 'tiktok',  label: 'TikTok',  glyph: 'T', appGlyph: '♪', tag: 'login', proxy: true, group: '短视频', desc: 'For You · 字幕译中 · 海外代理隔离' },
    { id: 'hongguo', label: '红果',    glyph: '果', appGlyph: '▶', grad: 'linear-gradient(135deg,#FF5A5F,#E23D2D)', group: '红果', desc: '免登录看真人短剧与漫剧' },
    { id: 'bili',    label: 'B 站',    glyph: 'B',  grad: 'linear-gradient(135deg,#FB7299,#D64371)', group: '视频社区', desc: 'App / 网页双推荐 · 分段弹幕' },
    { id: 'youtube', label: 'YouTube', glyph: '▶', tag: 'login', proxy: true, group: '视频社区', desc: '纯原生硬解 · 双语字幕与章节' },
    { id: 'renren',  label: '人人',    glyph: '人', appGlyph: 'R', tag: 'login', group: '影视剧集', desc: '美剧、韩剧、日剧、电影与动漫' },
    { id: 'tvbox',   label: '影视',    glyph: 'TV', tag: 'off', group: '影视剧集', desc: '订阅源、网盘与 M3U 直播' },
    { id: 'live',    label: '聚合直播', glyph: '((•))', grad: 'linear-gradient(135deg,#34D399,#059669)', group: '聚合直播', desc: '虎牙、斗鱼、B 站、抖音等聚合直播' }
  ];
  /* 本地电影库：作为「网盘」分类下的平台（不参与后端 modes；抽屉与设置页按分组展示） */
  const NETDISK = { id: 'netdisk', label: '本地电影库', glyph: '盘', grad: 'linear-gradient(135deg,#38BDF8,#0EA5E9)', group: '网盘', desc: '星海 FM 本地片库' };
  const GROUPS = ['短视频', '红果', '视频社区', '网盘', '影视剧集', '聚合直播'];
  const PREF_KEY = 'vd.platforms';
  /* 红果推荐页本地偏好与状态：
     vd.hgList = 海报/列表视图（跨红果频道共用，内存缓存避免 FM.store 1.5s 缓冲读回旧值）
     vd.favs = 本地收藏（{source,id,title,cover,at} 数组，最多 300 条）
     RESUME_DISMISS = 本次会话关闭过的「继续观看」卡（mode:id） */
  const HGLIST_KEY = 'vd.hgList';
  const FAV_KEY = 'vd.favs';
  const RESUME_DISMISS = Object.create(null);
  let hgListCache = null;
  let favCache = null;
  const HERO_LIMIT = 4;
  /* 红果「真人剧 / 漫剧」频道（sidecar 频道 id）：无 Hero/继续观看，直接「全部剧场」海报/列表 + 滚动续页；
     条目无 contentTypeLabel 时按频道兜底剧种，避免漫剧被误显示为真人剧 */
  const HG_THEATERS = { live_action: '真人剧', comic: '漫剧' };
  /* 红果「分类」频道：体裁筛选值 → 列表视图剧种胶囊兜底（category 条目无 contentTypeLabel） */
  const HG_GENRE_KIND = { short_play: '真人剧', comic_series: '漫剧', ai_series: 'AI剧' };
  /* 设置页小图标（内联 SVG，跟随 currentColor） */
  const IC = {
    back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
    gear: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3.1"/><path d="M19.2 14.6a1.6 1.6 0 0 0 .32 1.76l.06.06a1.9 1.9 0 1 1-2.7 2.7l-.06-.06a1.6 1.6 0 0 0-1.76-.32 1.6 1.6 0 0 0-.98 1.47V21a1.9 1.9 0 1 1-3.8 0v-.1a1.6 1.6 0 0 0-1.05-1.47 1.6 1.6 0 0 0-1.76.32l-.06.06a1.9 1.9 0 1 1-2.7-2.7l.06-.06a1.6 1.6 0 0 0 .32-1.76 1.6 1.6 0 0 0-1.47-.98H3a1.9 1.9 0 1 1 0-3.8h.1a1.6 1.6 0 0 0 1.47-1.05 1.6 1.6 0 0 0-.32-1.76l-.06-.06a1.9 1.9 0 1 1 2.7-2.7l.06.06a1.6 1.6 0 0 0 1.76.32H9a1.6 1.6 0 0 0 .98-1.47V3a1.9 1.9 0 1 1 3.8 0v.1a1.6 1.6 0 0 0 .98 1.47 1.6 1.6 0 0 0 1.76-.32l.06-.06a1.9 1.9 0 1 1 2.7 2.7l-.06.06a1.6 1.6 0 0 0-.32 1.76V9a1.6 1.6 0 0 0 1.47.98H21a1.9 1.9 0 1 1 0 3.8h-.1a1.6 1.6 0 0 0-1.47.98z"/></svg>',
    eye: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3l18 18M10.6 5.3A9.8 9.8 0 0 1 12 5c5 0 9 4.5 10 7-.4 1.1-1.3 2.5-2.6 3.8M6.6 6.6C4.5 8 3 10 2 12c1 2.5 5 7 10 7 1.5 0 2.9-.4 4.1-1M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>',
    globe: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.7 3.9 5.8 3.9 9s-1.3 6.3-3.9 9M12 3c-2.6 2.7-3.9 5.8-3.9 9s1.3 6.3 3.9 9"/></svg>',
    play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4l13 8-13 8z" fill="currentColor" stroke="none"/></svg>',
    pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14M16 5v14"/></svg>',
    list: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h10"/></svg>',
    grid: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6"/></svg>',
    star: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.2l2.7 5.6 6.1.8-4.5 4.2 1.2 6-5.5-3.1-5.5 3.1 1.2-6L3.2 9.6l6.1-.8z"/></svg>',
    chevR: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
    share: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 5l7 6-7 6v-4C7 13 4 15.5 3 19c0-6 3.5-9.5 10-10z"/></svg>',
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    chevD: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
    filter: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16l-6.2 7.4V19l-3.6 1.6v-8.2z"/></svg>',
    heart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5C7 16.6 3.5 13.4 3.5 9.6 3.5 7 5.5 5 8 5c1.6 0 3 .8 4 2.1C13 5.8 14.4 5 16 5c2.5 0 4.5 2 4.5 4.6 0 3.8-3.5 7-8.5 10.9z"/></svg>',
    pip: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"/><rect x="12" y="11" width="7" height="6" rx="1.5" fill="currentColor" stroke="none"/></svg>',
    lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10" width="14" height="10" rx="2.5"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>',
    comment: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a8 8 0 0 1-8 8H4l2.4-2.4A8 8 0 1 1 21 12z"/></svg>'
  };
  function allPlats() { return PLATFORMS.concat([NETDISK]); }
  /* 应用图标类名（MyDouyin 风格 squircle：奶油底/彩色渐变底 + 彩色符号） */
  const APPIC_CLS = { douyin: 'dy', tiktok: 'tt', hongguo: 'hg', bili: 'bb', youtube: 'yt', renren: 'rr', tvbox: 'tv', live: 'lv', netdisk: 'nd' };
  function platOf(id) { return allPlats().find(function (x) { return x.id === id; }) || null; }
  function appicHtml(p) {
    if (!p) return '';
    return '<span class="vd-appic ' + (APPIC_CLS[p.id] || '') + '">' + esc(p.appGlyph || p.glyph || String(p.label || '影').charAt(0)) + '</span>';
  }
  /* 首页/频道页左上角的平台胶囊：当前平台应用图标 + 下拉，点击呼出切换平台抽屉 */
  function platPill(mode, onDark) {
    const p = platOf(mode);
    return '<button type="button" class="vd-ppill' + (onDark ? ' ondark' : '') + '" data-vd-act="openPlat" data-vd-mode="' + esc(mode || '') + '" aria-label="切换平台" title="切换平台">' +
      appicHtml(p || { id: '', label: mode || '影', glyph: '影' }) +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>';
  }

  /* ── 切换平台底部抽屉（mockup video-online-switcher-dark：点左上角平台胶囊呼出） ── */
  function closePlatSheet() {
    ST.sheetTok++;
    const w = document.querySelector('[data-vd-sheet]');
    if (w && w.parentNode) w.parentNode.removeChild(w);
  }
  function sheetCardHtml(p, curMode, avail) {
    const isDisk = p.id === 'netdisk';
    const m = avail[p.id];
    const on = isDisk || !!m;
    const sel = on && p.id === curMode;
    const tag = !on && p.tag === 'off' ? '未开放' : '';
    const act = isDisk ? 'data-vd-go="#/video"'
      : (on ? 'data-vd-go="' + HOME + '/m/' + encodeURIComponent(p.id) + '"'
        : 'data-vd-act="locked"');
    const style = sel && ACCENT[p.id] ? ' style="--sel:' + ACCENT[p.id] + '"' : '';
    return '<button type="button" class="vd-mcard' + (on ? ' on' : ' off') + (sel ? ' sel' : '') + '" ' + act + style + '>' +
      appicHtml(p) + '<b>' + esc(p.label) + '</b>' +
      (tag ? '<i class="vd-mtag">' + tag + '</i>' : '') +
    '</button>';
  }
  function platSheetHtml(curMode, avail) {
    const prefs = readPrefs();
    const plats = allPlats().filter(function (p) { return platVisible(prefs, p.id); });
    const built = plats.filter(function (p) { return p.id !== 'netdisk'; });
    const disk = plats.filter(function (p) { return p.id === 'netdisk'; });
    return '<div class="vd-sheetwrap" data-vd-sheet="1">' +
      '<div class="vd-sheetdim" data-vd-act="closePlat"></div>' +
      '<div class="vd-sheet" role="dialog" aria-modal="true" aria-label="切换平台">' +
        '<div class="vd-sgrab"></div>' +
        '<div class="vd-shead"><h2>切换平台</h2><span class="vd-shint">长按拖动排序</span>' +
          '<button type="button" class="vd-sclose" data-vd-go="' + HOME + '/settings" aria-label="平台设置" title="平台设置">' + IC.gear + '</button>' +
          '<button type="button" class="vd-sclose" data-vd-act="closePlat" aria-label="关闭">' + IC.close + '</button></div>' +
        (built.length ? '<b class="vd-sglab">内置平台</b><div class="vd-sheetgrid">' + built.map(function (p) { return sheetCardHtml(p, curMode, avail); }).join('') + '</div>' : '') +
        (disk.length ? '<b class="vd-sglab">网盘</b><div class="vd-sheetgrid">' + disk.map(function (p) { return sheetCardHtml(p, curMode, avail); }).join('') + '</div>' : '') +
      '</div></div>';
  }
  function openPlatSheet(mode) {
    closePlatSheet();
    const tok = ++ST.sheetTok;
    const build = function (st) {
      /* 关闭/路由切换/重复打开都会递增 sheetTok：作废在途回调，避免残留或叠两层抽屉 */
      if (tok !== ST.sheetTok) return;
      const avail = {};
      ((st && st.modes) || []).forEach(function (m) { if (m && m.id) avail[m.id] = m; });
      const d = document.createElement('div');
      d.innerHTML = platSheetHtml(mode, avail);
      if (d.firstChild) document.body.appendChild(d.firstChild);
    };
    /* avail 取缓存 status（15s）；直开频道页时还没拉过就先异步取一次（失败按空处理） */
    if (ST.status) { build(ST.status); return; }
    loadStatus(false).then(build, function () { build(null); });
  }
  /* 平台显隐偏好（仅界面偏好，存 FM.store；不改后端白名单）：
     hidden = 被关掉的平台 id；defaultHide + known 快照 = 开启后版本新增的平台默认隐藏 */
  function readPrefs() {
    let p = null;
    try { p = (FM.store && FM.store.read) ? FM.store.read(PREF_KEY, null) : null; } catch (e) { p = null; }
    if (!p || typeof p !== 'object') p = {};
    return {
      hidden: Array.isArray(p.hidden) ? p.hidden.filter(function (x) { return typeof x === 'string'; }) : [],
      defaultHide: !!p.defaultHide,
      known: Array.isArray(p.known) ? p.known.filter(function (x) { return typeof x === 'string'; }) : null
    };
  }
  function writePrefs(p) {
    try { if (FM.store && FM.store.write) { FM.store.write(PREF_KEY, p); if (FM.store.touch) FM.store.touch(PREF_KEY); } } catch (e) {}
  }
  /* 上次使用的在线平台（首页直达用；本地电影库作为平台之一但不记入，避免首页与本地页来回跳） */
  const LAST_KEY = 'vd.lastPlatform';
  function readLastMode() {
    try { return (FM.store && FM.store.read) ? String(FM.store.read(LAST_KEY, '') || '') : ''; } catch (e) { return ''; }
  }
  function saveLastMode(mode) {
    if (!mode || !PLATFORMS.some(function (p) { return p.id === mode; })) return;
    if (readLastMode() === mode) return;
    try { if (FM.store && FM.store.write) { FM.store.write(LAST_KEY, mode); if (FM.store.touch) FM.store.touch(LAST_KEY); } } catch (e) {}
  }
  /* 红果最近浏览的频道页（mode|channel）：深链 / 刷新拿不到来源时，返回兜底回上次看的频道，
     而不是一律落默认「刷剧」；只作界面记忆，存 FM.store */
  const HG_CH_KEY = 'vd.hgChannel';
  function readHgChannel(mode) {
    let v = '';
    try { if (FM.store && typeof FM.store.read === 'function') v = String(FM.store.read(HG_CH_KEY, '') || ''); } catch (e) { v = ''; }
    const i = v.indexOf('|');
    return (i > 0 && v.slice(0, i) === mode) ? v.slice(i + 1) : '';
  }
  function saveHgChannel(mode, channel) {
    if (!mode || !channel) return;
    if (readHgChannel(mode) === channel) return;
    try { if (FM.store && typeof FM.store.write === 'function') { FM.store.write(HG_CH_KEY, mode + '|' + channel); if (FM.store.touch) FM.store.touch(HG_CH_KEY); } } catch (e) {}
  }
  function platVisible(p, id) {
    if (p.hidden.indexOf(id) >= 0) return false;
    if (p.defaultHide && p.known && p.known.indexOf(id) < 0) return false;
    return true;
  }
  function visibleCount(p) {
    return allPlats().filter(function (x) { return platVisible(p, x.id); }).length;
  }
  /* 返回 false 表示被「至少保留 1 个可见平台」拦下（不写盘） */
  function setPlatVisible(p, id, on) {
    const idx = p.hidden.indexOf(id);
    if (on) {
      if (idx >= 0) p.hidden.splice(idx, 1);
      if (p.defaultHide) { if (!Array.isArray(p.known)) p.known = []; if (p.known.indexOf(id) < 0) p.known.push(id); }
    } else {
      if (visibleCount(p) <= 1) return false;
      if (idx < 0) p.hidden.push(id);
    }
    return true;
  }
  function setDefaultHide(p, on) {
    if (on === !!p.defaultHide) return;
    if (on) {
      /* 开启时把当前全部平台记入 known 快照：之后版本新增的平台不在快照里 → 默认隐藏 */
      p.known = allPlats().map(function (x) { return x.id; });
      p.defaultHide = true;
    } else { p.defaultHide = false; }
  }
  const ST = {
    status: null, statusAt: 0,
    hls: null, video: null, timer: 0, session: null, report: null, homeTimer: 0,
    token: 0,
    sheetTok: 0,          /* 切换平台抽屉打开序号：关闭/清理时递增，作废在途的异步构建 */
    imm: null,           /* 刷剧沉浸流状态：{ io, feed, items, cursor, active, seq, rate, loading } */
    hg: null,            /* 固定顶栏频道外壳：{ root, tabsEl, body, mode, channel, channels, seq } */
    cin: null            /* 红果全屏播放器状态：{ root, video, prog, wrap, layer, mode, id, routeId, ep, ... } */
  };
  /* 播放页 / 详情页来源（红果点卡片/继续观看直达全屏播放器；返回回到来源标签页或详情）：
     playFromHash = 进入播放器前所在页面；detailFromHash = 进入详情前所在的频道页 */
  let playFromHash = '';
  let detailFromHash = '';

  function esc(s) {
    if (FM.util && FM.util.escape) return FM.util.escape(s);
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function go(h) { try { location.hash = h; } catch (e) {} }
  /* 默认频道重定向用 replace：不压栈，浏览器后退直接回来源页而不是在两页间来回跳 */
  function replaceHash(h) {
    try { location.replace(String(h).replace(/^#/, '#')); } catch (e) { go(h); }
  }
  function fmtDur(sec) {
    sec = Math.max(0, Math.round(Number(sec) || 0));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    const p = function (n) { return (n < 10 ? '0' : '') + n; };
    return h ? h + ':' + p(m) + ':' + p(s) : m + ':' + p(s);
  }
  function isHevc(codec) { return /^(hvc1|hev1|hevc|h\.?265|bytevc1)/i.test(String(codec || '')); }
  function canHevc() {
    try {
      const v = document.createElement('video');
      if (v.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"')) return true;
      return !!(window.MediaSource && MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.L93.B0"'));
    } catch (e) { return false; }
  }

  function isRemoteDesktop() { return !!(FM.video && FM.video.isRemoteDesktop && FM.video.isRemoteDesktop()); }

  /* 停掉当前播放（播放页 / 刷剧流共用）：先断 report 与 session 再清 video，避免补报 0 进度 */
  function stopMedia() {
    ST.report = null;
    if (ST.timer) { clearInterval(ST.timer); ST.timer = 0; }
    const session = ST.session;
    ST.session = null;
    if (ST.hls) { try { ST.hls.destroy(); } catch (e) {} ST.hls = null; }
    const video = ST.video;
    ST.video = null;
    if (video) {
      try { video._vdReport = null; } catch (e) {}
      try { video.pause(); video.removeAttribute('src'); video.load(); } catch (e) {}
    }
    if (session) { try { FM.video.release(session.sessionId); } catch (e) {} }
  }
  /* 退出刷剧沉浸流：断开观察器、释放预拉会话、退出清屏态（播放与外壳布局由 stopMedia / stopChannelShell 负责） */
  function stopImmersive() {
    const imm = ST.imm;
    ST.imm = null;
    if (imm && imm.io) { try { imm.io.disconnect(); } catch (e) {} }
    if (imm) immPreRelease(imm, []);
    try { document.body.classList.remove('vd-imm-clean'); } catch (e) {}
  }
  /* 拆除红果频道外壳（顶栏+内容区）并恢复页面布局类 */
  function stopChannelShell() {
    const hg = ST.hg;
    ST.hg = null;
    if (hg) hg.seq++;
    stopImmersive();
    try { document.body.classList.remove('vd-imm-route'); } catch (e) {}
  }
  /* 退出红果全屏播放器：拆状态、清理监听与弹层，恢复横屏/全屏（播放会话与 video 由 stopMedia 负责） */
  function stopCin() {
    const cin = ST.cin;
    ST.cin = null;
    if (!cin) return;
    cin.seq++;
    if (cin.pokeTimer) { clearTimeout(cin.pokeTimer); cin.pokeTimer = 0; }
    if (cin.onFs) { try { document.removeEventListener('fullscreenchange', cin.onFs); } catch (e) {} }
    if (cin.onResize) {
      try { window.removeEventListener('resize', cin.onResize); } catch (e) {}
      try { window.removeEventListener('orientationchange', cin.onResize); } catch (e) {}
    }
    if (cin.onOrient) { try { window.removeEventListener('orientationchange', cin.onOrient); } catch (e) {} }
    try { if (cin.dmClear) cin.dmClear(); } catch (e) {}
    /* 只在影院自己开了横屏全屏（cin.fsOn）时退出，别把别的页面（如音乐全屏）的 app-fs 误关 */
    if (cin.fsOn && FM.android && FM.android.fullscreenOn) { try { FM.android.fullscreen(false); } catch (e) {} }
    try { document.body.classList.remove('vd-cin-route'); } catch (e) {}
    try {
      if (document.fullscreenElement === cin.root && document.exitFullscreen) {
        const p = document.exitFullscreen();
        if (p && p.catch) p.catch(function () {});
      }
    } catch (e) {}
    try { if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock(); } catch (e) {}
  }
  /* ── 清理上一页的播放资源 ── */
  function cleanup() {
    closePlatSheet();
    if (ST.homeTimer) { clearTimeout(ST.homeTimer); ST.homeTimer = 0; }
    stopCin();
    stopChannelShell();
    stopMedia();
  }

  function parse(sub) {
    const s = sub || [];
    if (s[0] === 'settings') return { k: 'settings' };
    if (s[0] !== 'm' || !s[1]) return { k: 'home' };
    const mode = s[1];
    if (s[2] === 'd' && s[3]) return { k: 'detail', mode: mode, id: s[3] };
    if (s[2] === 'p' && s[3]) {
      return { k: 'play', mode: mode, id: s[3], ep: Math.max(0, Number(s[4]) || 0), routeId: s[5] || '' };
    }
    if (s[2] === 'c' && s[3]) return { k: 'feed', mode: mode, channel: s[3] };
    return { k: 'feed', mode: mode, channel: '' };
  }

  /* 频道头部不再画「本地影视 / 在线视频」来源页签（与 MyDouyin 对齐，入口见本地影视页标题行 .vd-entry） */

  function shell(inner) {
    return '<div class="vd-inner">' + inner + '</div>';
  }
  function msgBox(title, desc, extra) {
    return '<div class="vd-empty"><div class="vd-empty-t">' + esc(title) + '</div>' +
      '<p>' + esc(desc || '') + '</p>' + (extra || '') + '</div>';
  }

  async function loadStatus(force) {
    const now = Date.now();
    if (!force && ST.status && now - ST.statusAt < 15000) return ST.status;
    const s = await FM.video.status();
    ST.status = s; ST.statusAt = now;
    return s;
  }

  function cardHtml(mode, it) {
    const cover = FM.video.imageUrl(it.cover);
    const t = String(it.title || '');
    const sub = String(it.subtitle || it.author || '');
    const badge = it.isLive ? (it.badge || '直播中') : (it.badge || '');
    const kindClick = it.isLive ? 'play' : 'detail';
    return '<button type="button" class="vd-card' + (it.isVertical ? ' vert' : '') + '" data-vd-card="' + esc(mode) + '|' + kindClick + '|' + esc(it.id) + '">' +
      '<span class="vd-cover">' + (cover ? '<img loading="lazy" alt="" src="' + esc(cover) + '">' : '') +
        (badge ? '<em class="vd-badge">' + esc(badge) + '</em>' : '') +
        (it.isLive ? '<i class="vd-live">直播</i>' : (it.durationSec ? '<i class="vd-dur">' + esc(fmtDur(it.durationSec)) + '</i>' : '')) +
      '</span>' +
      '<span class="vd-title">' + esc(t) + '</span>' +
      (sub ? '<span class="vd-sub">' + esc(sub) + '</span>' : '') +
    '</button>';
  }

  /* ── 红果「推荐」(discover) 页：Hero + 继续观看 + 全部剧场（海报/列表） ── */
  function feedCursor(fd) {
    /* sidecar feed 翻页游标字段是 nextCursor；兼容旧契约里的 cursor */
    return String((fd && (fd.nextCursor || fd.cursor)) || '');
  }
  function fmtClock(sec) {
    sec = Math.max(0, Math.round(Number(sec) || 0));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    const p = function (n) { return (n < 10 ? '0' : '') + n; };
    return h ? h + ':' + p(m) + ':' + p(s) : p(m) + ':' + p(s);
  }
  function hgViewListPref() {
    if (hgListCache == null) {
      try { hgListCache = !!(FM.store && FM.store.read) && !!FM.store.read(HGLIST_KEY, false); } catch (e) { hgListCache = false; }
    }
    return !!hgListCache;
  }
  function hgSetViewList(on) {
    hgListCache = !!on;
    try { if (FM.store && FM.store.write) { FM.store.write(HGLIST_KEY, hgListCache); if (FM.store.touch) FM.store.touch(HGLIST_KEY); } } catch (e) {}
  }
  function favsOf() {
    if (favCache == null) {
      try {
        const a = (FM.store && FM.store.read) ? FM.store.read(FAV_KEY, []) : [];
        favCache = Array.isArray(a) ? a.filter(function (x) { return x && typeof x === 'object' && x.source && x.id != null; }) : [];
      } catch (e) { favCache = []; }
    }
    return favCache;
  }
  function favIs(source, id) {
    return favsOf().some(function (x) { return String(x.source) === String(source) && String(x.id) === String(id); });
  }
  function favToggle(source, id, title, cover) {
    const arr = favsOf();
    const idx = arr.findIndex(function (x) { return String(x.source) === String(source) && String(x.id) === String(id); });
    let on;
    if (idx >= 0) { arr.splice(idx, 1); on = false; }
    else {
      arr.unshift({ source: String(source), id: String(id), title: String(title || ''), cover: String(cover || ''), at: Date.now() });
      if (arr.length > 300) arr.length = 300;
      on = true;
    }
    try { if (FM.store && FM.store.write) { FM.store.write(FAV_KEY, arr); if (FM.store.touch) FM.store.touch(FAV_KEY); } } catch (e) {}
    return on;
  }
  function hgTitleOf(it) { return String((it && (it.title || it.subtitle)) || ''); }
  function hgContentType(it) {
    const e = (it && it.extra) || {};
    return String(e.contentTypeLabel || '').trim();
  }
  function hgIsComic(it, fallback) {
    const lab = hgContentType(it);
    if (lab) return lab.indexOf('漫') >= 0;
    if (fallback) return String(fallback).indexOf('漫') >= 0;
    return String((it && it.badge) || '').indexOf('漫剧') >= 0;
  }
  function hgKindOf(it, fallback) {
    const lab = hgContentType(it);
    if (lab) return lab;
    if (fallback) return fallback;
    return hgIsComic(it) ? '漫剧' : '真人剧';
  }
  function hgEpText(it) {
    const total = Number(it && it.totalEpisodes) || 0;
    const ep = Number(it && it.episode) || 0;
    if (total > 0 && ep > 0) return ep + '/' + total + '集';
    if (total > 0) return '全' + total + '集';
    if (it && it.badge && !it.score) return String(it.badge);
    return String((it && it.subtitle) || '');
  }
  function hgMetricText(it) {
    const s = String((it && it.score) || '').trim();
    if (!s) return '';
    const n = Number(s.replace(/分$/, ''));
    if (isFinite(n) && n > 0 && n <= 10) return '★ ' + s.replace(/分$/, '') + ' 分';
    return s;
  }
  function hgPmeta(it) {
    return [hgContentType(it), String((it && it.subtitle) || '').trim()].filter(Boolean).join(' · ');
  }
  /* 上新页未来日期会返回待上线卡（extra.reservationOnly / upcoming）：角标显示「待上线」、热度位显示预约数 */
  function hgUpcoming(it) {
    const e = (it && it.extra) || {};
    return !!(e.reservationOnly || e.upcoming);
  }
  /* 红果卡片点击口径：可直接播的条目进全屏播放器（不再先加载详情），待上线卡仍进详情 */
  function hgCardKind(mode, it) {
    return mode === 'hongguo' && !hgUpcoming(it) ? 'play' : 'detail';
  }
  function recHeroSlideHtml(mode, it, idx) {
    const id = String(it.id || '');
    const title = hgTitleOf(it);
    const cover = FM.video.imageUrl(it.cover);
    const source = String(it.source || mode);
    const on = favIs(source, id);
    const metric = hgMetricText(it);
    const meta = [metric, it.badge ? String(it.badge) : '', it.subtitle ? String(it.subtitle) : ''].filter(Boolean).join(' · ');
    const detailAttr = ' data-vd-card="' + esc(mode + '|detail|' + id) + '"';
    const playAttr = ' data-vd-card="' + esc(mode + '|play|' + id) + '"';
    /* 红果「待上线」卡没有可播内容，仍进详情；其余卡片点封面/标题都直接进全屏播放器 */
    const up = hgUpcoming(it);
    const artAttr = up ? detailAttr : playAttr;
    const actAttr = up ? detailAttr : playAttr;
    const fall = '<span class="vd-rec-hero-fall">' + esc(title.charAt(0) || '影') + '</span>';
    return '<div class="vd-rec-hero-slide" data-vd-rec-slide="' + idx + '">' +
      '<div class="vd-rec-hero-bg">' + (cover ? '<img alt="" loading="' + (idx < 2 ? 'eager' : 'lazy') + '" src="' + esc(cover) + '">' : '') + '</div>' +
      '<i class="vd-rec-hero-scrim"></i><i class="vd-rec-hero-fade"></i>' +
      '<div class="vd-rec-hero-in">' +
        '<button type="button" class="vd-rec-hero-art"' + artAttr + ' aria-label="' + (up ? '查看《' : '播放《') + esc(title) + '》">' + (cover ? '<img alt="" loading="' + (idx < 2 ? 'eager' : 'lazy') + '" src="' + esc(cover) + '">' : fall) + '</button>' +
        '<div class="vd-rec-hero-info">' +
          '<button type="button" class="vd-rec-hero-tx"' + artAttr + '>' +
            '<span class="vd-rec-hero-name">' + esc(title) + '</span>' +
            (meta ? '<span class="vd-rec-hero-meta">' + esc(meta) + '</span>' : '') +
          '</button>' +
          '<div class="vd-rec-hero-btns">' +
            '<button type="button" class="vd-rec-hero-star' + (on ? ' on' : '') + '" data-vd-act="hgFav" data-vd-fav="' + esc(source + ':' + id) + '" aria-pressed="' + (on ? 'true' : 'false') + '" aria-label="' + (on ? '取消收藏' : '加入收藏') + '" title="' + (on ? '取消收藏' : '加入收藏') + '">' +
              IC.star + '<span class="vd-rec-hero-btnlab">' + (on ? '已收藏' : '加入收藏') + '</span></button>' +
            '<button type="button" class="vd-rec-hero-play"' + actAttr + ' aria-label="播放《' + esc(title) + '》">' +
              IC.play + '<span class="vd-rec-hero-btnlab">立即播放</span></button>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>';
  }
  function recHeroHtml(mode, items) {
    if (!items.length) return '';
    const dots = items.length > 1
      ? '<div class="vd-rec-hero-dots">' + items.map(function (_, i) {
          return '<button type="button" class="vd-rec-dotbtn' + (i === 0 ? ' on' : '') + '" data-vd-act="hgDot" data-vd-idx="' + i + '" aria-label="切换到第 ' + (i + 1) + ' 个推荐"><i class="vd-rec-dot"></i></button>';
        }).join('') + '</div>'
      : '';
    return '<section class="vd-rec-hero" aria-label="推荐轮播">' +
      '<div class="vd-rec-hero-track" data-vd-rec-track>' + items.map(function (it, i) { return recHeroSlideHtml(mode, it, i); }).join('') + '</div>' +
      dots + '</section>';
  }
  function recResumeHtml(card) {
    const id = String(card.id || '');
    const ep = Math.max(0, Number(card.episode) || 0);
    const pos = Math.max(0, Number(card.progressSec) || 0);
    const dur = Math.max(0, Number(card.durationSec) || 0);
    const idx = ep > 0 ? ep - 1 : 0;
    const bits = ['继续观看'];
    if (ep > 0) bits.push('第 ' + ep + ' 集');
    if (ep > 0 || pos > 0) bits.push(fmtClock(pos));
    const title = String(card.title || card.subtitle || '继续观看');
    const cover = FM.video.imageUrl(card.cover);
    const frac = (dur > 0 && pos > 0) ? Math.min(1, Math.max(0.02, pos / dur)) : 0;
    return '<div class="vd-rec-resume" data-vd-resume-id="' + esc(id) + '">' +
      '<button type="button" class="vd-rec-resume-main" data-vd-go="' + esc(HOME + '/m/hongguo/p/' + encodeURIComponent(id) + '/' + idx) + '">' +
        '<span class="vd-rec-resume-cv">' + (cover ? '<img alt="" src="' + esc(cover) + '">' : '') + '</span>' +
        '<span class="vd-rec-resume-tx">' +
          '<span class="vd-rec-resume-eyebrow tnum">' + esc(bits.join(' · ')) + '</span>' +
          '<span class="vd-rec-resume-title">' + esc(title) + '</span>' +
        '</span>' +
        '<span class="vd-rec-resume-play">' + IC.play + '</span>' +
      '</button>' +
      '<button type="button" class="vd-rec-resume-x" data-vd-act="hgResumeClose" aria-label="关闭继续观看" title="关闭">' + IC.close + '</button>' +
      (frac ? '<i class="vd-rec-resume-bar"><b style="width:' + (frac * 100).toFixed(1) + '%"></b></i>' : '') +
    '</div>';
  }
  function recPosterCardHtml(mode, it) {
    const id = String(it.id || '');
    const title = hgTitleOf(it);
    const cover = FM.video.imageUrl(it.cover);
    const up = hgUpcoming(it);
    const ep = up ? '待上线' : hgEpText(it);
    const meta = hgPmeta(it);
    const metric = hgMetricText(it);
    return '<button type="button" class="vd-rec-pcard" data-vd-card="' + esc(mode + '|' + hgCardKind(mode, it) + '|' + id) + '">' +
      '<span class="vd-rec-pcover">' +
        (cover ? '<img loading="lazy" alt="" src="' + esc(cover) + '">' : '<span class="vd-rec-fall">' + esc(title.charAt(0) || '影') + '</span>') +
        (metric ? '<em class="vd-rec-ptop tnum">' + esc(metric) + '</em>' : '') +
        (ep ? '<em class="vd-rec-pbd' + (up ? ' soon' : '') + ' tnum">' + esc(ep) + '</em>' : '') +
      '</span>' +
      '<span class="vd-rec-ptitle">' + esc(title) + '</span>' +
      (meta ? '<span class="vd-rec-pmeta">' + esc(meta) + '</span>' : '') +
    '</button>';
  }
  function recRowCardHtml(mode, it, kindFallback) {
    const id = String(it.id || '');
    const title = hgTitleOf(it);
    const cover = FM.video.imageUrl(it.cover);
    /* kindFallback === '' 表示「未知体裁」（分类频道未选体裁）：无 contentTypeLabel 时不画胶囊，避免一律误标真人剧 */
    const lab = String(((it && it.extra) || {}).contentTypeLabel || '').trim();
    const unknown = kindFallback === '' && !lab;
    const kind = unknown ? '' : hgKindOf(it, kindFallback);
    const up = hgUpcoming(it);
    const ep = up ? '待上线' : hgEpText(it);
    const metric = hgMetricText(it);
    const sub = String(it.subtitle || '');
    return '<button type="button" class="vd-rec-lcard" data-vd-card="' + esc(mode + '|' + hgCardKind(mode, it) + '|' + id) + '">' +
      '<span class="vd-rec-lcover">' + (cover ? '<img loading="lazy" alt="" src="' + esc(cover) + '">' : '<span class="vd-rec-fall">' + esc(title.charAt(0) || '影') + '</span>') + '</span>' +
      '<span class="vd-rec-lmain">' +
        '<span class="vd-rec-ltitle">' + esc(title) + '</span>' +
        '<span class="vd-rec-lrow">' +
          (unknown ? '' : '<em class="vd-rec-kind' + (hgIsComic(it, kind) ? ' comic' : '') + '"><i></i>' + esc(kind) + '</em>') +
          (ep ? '<span class="vd-rec-lep' + (up ? ' soon' : '') + ' tnum">' + esc(ep) + '</span>' : '') +
          (metric ? '<span class="vd-rec-lscore tnum">' + esc(metric) + '</span>' : '') +
        '</span>' +
        (sub ? '<span class="vd-rec-lsub">' + esc(sub) + '</span>' : '') +
      '</span>' +
      '<span class="vd-rec-lchev">' + IC.chevR + '</span>' +
    '</button>';
  }
  function recCardsHtml(mode, items, listOn, kindFallback) {
    if (!items.length) return '';
    const fn = listOn ? recRowCardHtml : recPosterCardHtml;
    return items.map(function (it) { return fn(mode, it, kindFallback); }).join('');
  }
  function recToggleHtml(listOn) {
    return '<div class="vd-rec-toggle" role="group" aria-label="视图切换">' +
      '<button type="button" class="vd-rec-vchip' + (listOn ? '' : ' on') + '" data-vd-act="hgView" data-vd-view="poster" aria-pressed="' + (listOn ? 'false' : 'true') + '">' + IC.grid + '海报视图</button>' +
      '<button type="button" class="vd-rec-vchip' + (listOn ? ' on' : '') + '" data-vd-act="hgView" data-vd-view="list" aria-pressed="' + (listOn ? 'true' : 'false') + '">' + IC.list + '列表视图</button>' +
    '</div>';
  }
  function buildRecommendStage(hg, items, cursor) {
    const hero = items.slice(0, HERO_LIMIT);
    const rest = items.slice(HERO_LIMIT);
    const listOn = hgViewListPref();
    const st = document.createElement('div');
    st.className = 'vd-hgstage vd-rec';
    st.innerHTML =
      recHeroHtml(hg.mode, hero) +
      '<div class="vd-rec-resume-slot" data-vd-rec-resume></div>' +
      '<div class="vd-rec-sechead"><h2>全部剧场</h2>' + recToggleHtml(listOn) + '</div>' +
      '<div class="vd-rec-cards ' + (listOn ? 'vd-rec-plist' : 'vd-rec-pgrid') + '" data-vd-rec-cards>' + recCardsHtml(hg.mode, rest, listOn) + '</div>' +
      '<div class="vd-rec-more" data-vd-rec-more hidden>正在加载更多…</div>';
    return { st: st, hero: hero, rest: rest, cursor: cursor || '', listOn: listOn };
  }
  function wireRecHero(stage, rec) {
    const track = stage.querySelector('[data-vd-rec-track]');
    const dots = stage.querySelectorAll('.vd-rec-dotbtn');
    if (!track || dots.length < 2) return;
    let raf = 0;
    const paint = function () {
      raf = 0;
      if (!track.isConnected || !track.clientWidth) return;
      const idx = Math.round(track.scrollLeft / track.clientWidth);
      const cur = Math.max(0, Math.min(dots.length - 1, idx));
      for (let i = 0; i < dots.length; i++) dots[i].classList.toggle('on', i === cur);
    };
    track.addEventListener('scroll', function () {
      if (ST.hg && ST.hg.rec !== rec) return;
      if (!raf) raf = requestAnimationFrame(paint);
    }, { passive: true });
  }
  function loadRecHistory(hg, stage, rec, token, seq) {
    if (!FM.video.history) return;
    FM.video.history(30).then(function (res) {
      if (ST.hg !== hg || hg.rec !== rec || hg.seq !== seq || token !== ST.token) return;
      const list = (res && res.items) || [];
      const card = list.find(function (x) { return x && x.source === 'hongguo' && x.id != null; });
      if (!card) return;
      if (RESUME_DISMISS['hongguo:' + String(card.id)]) return;
      const slot = stage.querySelector('[data-vd-rec-resume]');
      if (!slot || !slot.isConnected) return;
      slot.innerHTML = recResumeHtml(card);
    }, function () {});
  }
  /* 红果卡片流逝页续取（推荐 / 真人剧 / 漫剧共用）：状态挂在 hg[key] 上，
     含 stage/cardsEl/moreEl/items/seen/cursor/loading/listOn；推荐另带 all（含 Hero）供收藏查找。 */
  function hgLoadMore(hg, key, token, seq) {
    const st = hg && hg[key];
    if (!st || st.loading || !st.cursor) return;
    st.loading = true;
    if (st.moreEl) st.moreEl.hidden = false;
    const cur = st.cursor;
    FM.video.feed(hg.mode, hg.channel, cur).then(function (fd) {
      if (ST.hg !== hg || hg[key] !== st || hg.seq !== seq || token !== ST.token) return;
      st.loading = false;
      if (st.moreEl) st.moreEl.hidden = true;
      const more = (fd && fd.items) || [];
      const nextCursor = feedCursor(fd);
      /* 游标不前进 / hasMore=false 就停，避免反复追加同一页 */
      st.cursor = nextCursor && nextCursor !== cur && !(fd && fd.hasMore === false) ? nextCursor : '';
      if (!more.length) { st.cursor = ''; return; }
      const fresh = [];
      more.forEach(function (it) {
        const id = String((it && it.id) || '');
        if (!id || st.seen.has(id)) return;
        st.seen.add(id);
        fresh.push(it);
      });
      if (!fresh.length) return;
      st.items = st.items.concat(fresh);
      if (st.all) st.all = st.all.concat(fresh);
      if (st.cardsEl) st.cardsEl.insertAdjacentHTML('beforeend', recCardsHtml(hg.mode, fresh, st.listOn, st.kind));
      hgFillMore(hg, key, token, seq);
    }).catch(function () {
      if (ST.hg === hg && hg[key] === st) {
        st.loading = false;
        if (st.moreEl) st.moreEl.hidden = true;
      }
    });
  }
  /* 内容撑不满一屏时 scroll 永远不触发，主动续页；首屏不足 6 条同 MyDouyin 规则 */
  function hgFillMore(hg, key, token, seq) {
    const st = hg && hg[key];
    if (!st || ST.hg !== hg || hg[key] !== st || hg.seq !== seq || token !== ST.token) return;
    if (st.loading || !st.cursor) return;
    if (st.items.length < 6 || (st.stage && st.stage.scrollHeight <= st.stage.clientHeight + 1)) hgLoadMore(hg, key, token, seq);
  }
  /* 滚到接近底部（含手机触摸惯性）再取下一页；挂载后先检查首屏是否需要补页 */
  function hgBindScroll(hg, key, token, seq) {
    const st = hg && hg[key];
    if (!st || !st.stage) return;
    st.stage.addEventListener('scroll', function () {
      if (ST.hg !== hg || hg[key] !== st || hg.seq !== seq || token !== ST.token) return;
      if (st.loading || !st.cursor) return;
      if (st.stage.scrollHeight - st.stage.scrollTop - st.stage.clientHeight < 320) hgLoadMore(hg, key, token, seq);
    }, { passive: true });
    hgFillMore(hg, key, token, seq);
  }
  function wireRecommend(hg, stage, sec, items, cursor, token, seq) {
    const rec = hg.rec = {
      stage: stage,
      hero: sec.hero.slice(),
      all: items.slice(),
      items: sec.rest.slice(),
      seen: new Set(items.map(function (x) { return String(x.id || ''); })),
      cursor: cursor || '',
      loading: false,
      listOn: !!sec.listOn,
      cardsEl: stage.querySelector('[data-vd-rec-cards]'),
      moreEl: stage.querySelector('[data-vd-rec-more]')
    };
    wireRecHero(stage, rec);
    loadRecHistory(hg, stage, rec, token, seq);
    /* 首屏移除 4 条 Hero 后「全部剧场」可能不足 6 张，或 Hero+卡片撑不满一屏时自动补页 */
    hgBindScroll(hg, 'rec', token, seq);
  }

  /* ── 红果「真人剧 / 漫剧」频道：全部剧场（海报/列表切换）+ 滚动到底自动续页 ──
     sidecar feed 实测：首屏 9 条、续页 6 条，nextCursor 翻页，hero/shelves 为空。
     与推荐页共用 vd.hgList 偏好；列表剧种按频道兜底（真人剧珊瑚 / 漫剧靛蓝）。 */
  function buildTheaterStage(hg, items, cursor, kindLabel) {
    const listOn = hgViewListPref();
    const st = document.createElement('div');
    st.className = 'vd-hgstage vd-rec vd-theater';
    st.innerHTML =
      '<div class="vd-rec-sechead"><h2>全部剧场</h2>' + recToggleHtml(listOn) + '</div>' +
      '<div class="vd-rec-cards ' + (listOn ? 'vd-rec-plist' : 'vd-rec-pgrid') + '" data-vd-rec-cards>' + recCardsHtml(hg.mode, items, listOn, kindLabel) + '</div>' +
      '<div class="vd-rec-more" data-vd-rec-more hidden>正在加载更多…</div>';
    return { st: st, items: items.slice(), cursor: cursor || '', listOn: listOn, kind: kindLabel || '' };
  }
  function wireTheater(hg, sec, items, cursor, token, seq) {
    hg.theater = {
      stage: sec.st,
      items: items.slice(),
      seen: new Set(items.map(function (x) { return String(x.id || ''); })),
      cursor: cursor || '',
      loading: false,
      listOn: !!sec.listOn,
      kind: sec.kind || '',
      cardsEl: sec.st.querySelector('[data-vd-rec-cards]'),
      moreEl: sec.st.querySelector('[data-vd-rec-more]')
    };
    /* 滚到底自动续页；首屏不足 6 条或桌面 6 列撑不满一屏时主动补页 */
    hgBindScroll(hg, 'theater', token, seq);
  }


  /* ── 红果「分类」(category)：筛选胶囊条 + 全部剧场（海报/列表）+ 滚动到底自动续页 ──
     sidecar feed 实测：首屏 18 条 + nextCursor/hasMore；filters 9 组（体裁/主题/设定/背景/推荐/类型/状态/受众/时间）。
     filter 传参为整体字符串「key=value&key2=value2」，空值/各组默认首项不发；切筛选重置列表/游标/去重集并带同一 filter 续页。
     category 条目无 contentTypeLabel：列表视图剧种胶囊按所选体裁兜底，未选体裁时隐藏胶囊。
     实测仅选主题（未选体裁）上游可能返回 0 条 → 空结果态显示已选条件 + 清除筛选 / 单项移除。 */
  function catFirstValue(g) {
    const o = g && g.options && g.options[0];
    return o && o.value != null ? String(o.value) : '';
  }
  function catGroupValue(cat, g) {
    const v = cat.sel[g.key];
    return v == null ? catFirstValue(g) : String(v);
  }
  function catActiveCount(cat) {
    let n = 0;
    (cat.filters || []).forEach(function (g) {
      if (!g) return;
      const v = catGroupValue(cat, g);
      if (v && v !== catFirstValue(g)) n++;
    });
    return n;
  }
  function catFilterQuery(cat) {
    const parts = [];
    (cat.filters || []).forEach(function (g) {
      if (!g) return;
      const v = catGroupValue(cat, g);
      if (v && v !== catFirstValue(g)) parts.push(encodeURIComponent(String(g.key)) + '=' + encodeURIComponent(v));
    });
    return parts.join('&');
  }
  function catKindFallback(cat) {
    const g = (cat.filters || []).find(function (x) { return x && x.key === 'genre'; });
    if (!g) return '';
    return HG_GENRE_KIND[catGroupValue(cat, g)] || '';
  }
  function catActiveTags(cat) {
    const tags = [];
    (cat.filters || []).forEach(function (g, gi) {
      if (!g) return;
      const cur = catGroupValue(cat, g);
      if (!cur || cur === catFirstValue(g)) return;
      const opt = (g.options || []).find(function (o) { return String(o && o.value != null ? o.value : '') === cur; });
      tags.push({ gi: gi, k: String(g.label || ''), v: String(opt ? opt.label : cur) });
    });
    return tags;
  }
  function catChipHtml(attrs, on, html) {
    return '<button type="button" class="vd-cat-chip' + (on ? ' on' : '') + '" ' + attrs + '>' + html + '</button>';
  }
  function catBarHtml(cat) {
    const groups = cat.filters || [];
    if (!groups.length) return '';
    const open = !!cat.open;
    const active = catActiveCount(cat);
    const collapsible = groups.length > 1;
    const count = open || !collapsible ? groups.length : 1;
    let html = '';
    for (let i = 0; i < count; i++) {
      const g = groups[i];
      if (!g) continue;
      let row = '';
      if (i === 0 && collapsible) {
        const label = open ? '收起' : (active > 0 ? '筛选 · ' + active : '筛选');
        row += catChipHtml('data-vd-act="hgCatToggle" aria-expanded="' + (open ? 'true' : 'false') + '"', open || active > 0,
          IC.chevD + '<span>' + esc(label) + '</span>');
      }
      (g.options || []).forEach(function (o, oi) {
        const val = o && o.value != null ? String(o.value) : '';
        const on = catGroupValue(cat, g) === val;
        row += catChipHtml('data-vd-act="hgCatOpt" data-vd-fg="' + i + '" data-vd-fo="' + oi + '" aria-pressed="' + (on ? 'true' : 'false') + '"', on,
          esc(o && o.label != null ? o.label : val));
      });
      html += '<div class="vd-cat-frow" role="group" aria-label="' + esc(String(g.label || '')) + '">' + row + '</div>';
    }
    return html;
  }
  function catEmptyHtml(cat) {
    if (cat.error) {
      return '<span class="vd-cat-eicon">' + IC.filter + '</span>' +
        '<h3>加载失败</h3><p>' + esc(cat.error) + '</p>' +
        '<button type="button" class="vd-cat-ebtn" data-vd-act="hgCatRetry">重试</button>';
    }
    const tags = catActiveTags(cat);
    if (!tags.length) {
      return '<span class="vd-cat-eicon">' + IC.filter + '</span>' +
        '<h3>这里没有内容</h3><p>稍后再试，或刷新页面重新加载</p>' +
        '<button type="button" class="vd-cat-ebtn" data-vd-act="hgCatRetry">重试</button>';
    }
    return '<span class="vd-cat-eicon">' + IC.filter + '</span>' +
      '<h3>没有找到符合条件的短剧</h3>' +
      '<p>当前筛选范围太窄，试试放宽条件，或清除后重新选择</p>' +
      '<div class="vd-cat-etags">' + tags.map(function (t) {
        return '<button type="button" class="vd-cat-etag" data-vd-act="hgCatTag" data-vd-fg="' + t.gi + '" aria-label="移除筛选 ' + esc(t.k + ' ' + t.v) + '"><b>' + esc(t.k) + '</b>· ' + esc(t.v) + IC.close + '</button>';
      }).join('') + '</div>' +
      '<button type="button" class="vd-cat-ebtn" data-vd-act="hgCatReset">清除筛选</button>';
  }
  function buildCategoryStage(hg, items, cursor, filters) {
    const listOn = hgViewListPref();
    const st = document.createElement('div');
    st.className = 'vd-hgstage vd-rec vd-theater vd-cat';
    st.innerHTML =
      '<div class="vd-cat-bar" data-vd-cat-bar></div>' +
      '<div class="vd-cat-loading" data-vd-cat-loading hidden><span class="vd-hgspin"></span><em>加载中…</em></div>' +
      '<div class="vd-rec-sechead" data-vd-cat-head hidden><h2>全部剧场</h2>' + recToggleHtml(listOn) + '</div>' +
      '<div class="vd-rec-cards" data-vd-rec-cards hidden></div>' +
      '<div class="vd-cat-empty" data-vd-cat-empty hidden></div>' +
      '<div class="vd-rec-more" data-vd-rec-more hidden>正在加载更多…</div>';
    return { st: st, items: (items || []).slice(), cursor: cursor || '', listOn: listOn, filters: Array.isArray(filters) ? filters.slice() : [] };
  }
  function paintCategoryBar(cat) {
    if (!cat || !cat.barEl) return;
    const prevRows = cat.barEl.querySelectorAll('.vd-cat-frow');
    const scrollLefts = [];
    for (let i = 0; i < prevRows.length; i++) scrollLefts.push(prevRows[i].scrollLeft);
    let focused = null;
    try {
      const a = document.activeElement;
      if (a && cat.barEl.contains(a)) {
        focused = { act: a.getAttribute('data-vd-act') || '', fg: a.getAttribute('data-vd-fg') || '', fo: a.getAttribute('data-vd-fo') || '' };
      }
    } catch (e) {}
    cat.barEl.innerHTML = catBarHtml(cat);
    const rows = cat.barEl.querySelectorAll('.vd-cat-frow');
    for (let i = 0; i < rows.length && i < scrollLefts.length; i++) {
      if (scrollLefts[i]) rows[i].scrollLeft = scrollLefts[i];
    }
    /* 重绘后把焦点还给刚操作过的胶囊，键盘操作不跳回页面顶部 */
    if (focused && focused.act) {
      let sel = '[data-vd-act="' + focused.act + '"]';
      if (focused.fg) sel += '[data-vd-fg="' + focused.fg + '"]';
      if (focused.fo) sel += '[data-vd-fo="' + focused.fo + '"]';
      try {
        const next = cat.barEl.querySelector(sel);
        if (next) next.focus({ preventScroll: true });
      } catch (e) {}
    }
  }
  function paintCategory(cat, paintBar) {
    if (!cat) return;
    if (paintBar) paintCategoryBar(cat);
    const empty = !cat.fetching && (!!cat.error || !cat.items.length);
    if (cat.headEl) cat.headEl.hidden = cat.fetching || !cat.items.length;
    if (cat.loadEl) cat.loadEl.hidden = !cat.fetching;
    if (cat.cardsEl) {
      cat.cardsEl.hidden = empty || cat.fetching || !cat.items.length;
      if (cat.cardsEl.hidden) {
        cat.cardsEl.innerHTML = '';
      } else {
        cat.cardsEl.className = 'vd-rec-cards ' + (cat.listOn ? 'vd-rec-plist' : 'vd-rec-pgrid');
        cat.cardsEl.innerHTML = recCardsHtml(cat.mode, cat.items, cat.listOn, catKindFallback(cat));
      }
    }
    if (cat.emptyEl) {
      cat.emptyEl.hidden = !empty;
      cat.emptyEl.innerHTML = empty ? catEmptyHtml(cat) : '';
    }
    if (cat.moreEl) cat.moreEl.hidden = !cat.loading;
  }
  function catDedupe(list, seen) {
    const out = [];
    (list || []).forEach(function (it) {
      const id = String((it && it.id) || '');
      if (!id || seen.has(id)) return;
      seen.add(id);
      out.push(it);
    });
    return out;
  }
  function loadCategoryMore(hg, cat, token, seq) {
    if (!cat || cat.fetching || cat.loading || !cat.cursor) return;
    const gen = cat.gen;
    cat.loading = true;
    if (cat.moreEl) cat.moreEl.hidden = false;
    const cur = cat.cursor;
    FM.video.feed(hg.mode, cat.channel, cur, catFilterQuery(cat)).then(function (fd) {
      if (ST.hg !== hg || hg.cat !== cat || hg.seq !== seq || token !== ST.token || cat.gen !== gen) return;
      cat.loading = false;
      if (cat.moreEl) cat.moreEl.hidden = true;
      const more = (fd && fd.items) || [];
      const nextCursor = feedCursor(fd);
      /* 游标不前进 / hasMore=false 就停，避免反复追加同一页 */
      cat.cursor = nextCursor && nextCursor !== cur && !(fd && fd.hasMore === false) ? nextCursor : '';
      if (!more.length) { cat.cursor = ''; return; }
      const fresh = catDedupe(more, cat.seen);
      if (!fresh.length) return;
      cat.items = cat.items.concat(fresh);
      if (cat.cardsEl) cat.cardsEl.insertAdjacentHTML('beforeend', recCardsHtml(cat.mode, fresh, cat.listOn, catKindFallback(cat)));
      catFill(hg, cat, token, seq);
    }).catch(function () {
      if (ST.hg === hg && hg.cat === cat && hg.seq === seq && token === ST.token && cat.gen === gen) {
        cat.loading = false;
        if (cat.moreEl) cat.moreEl.hidden = true;
      }
    });
  }
  /* 内容撑不满一屏（桌面 6 列 / 筛选后少量结果）时无法靠 scroll 触发续页，主动补页 */
  function catFill(hg, cat, token, seq) {
    if (ST.hg !== hg || hg.cat !== cat || hg.seq !== seq || token !== ST.token) return;
    if (cat.fetching || cat.loading || !cat.cursor) return;
    const st = cat.stage;
    if (cat.items.length < 6 || !st || st.scrollHeight <= st.clientHeight + 1) loadCategoryMore(hg, cat, token, seq);
  }
  function reloadCategory(hg, cat, token, seq) {
    if (!cat) return;
    const gen = ++cat.gen;
    cat.fetching = true;
    cat.loading = false;
    cat.error = '';
    cat.cursor = '';
    cat.items = [];
    cat.seen = new Set();
    if (cat.stage) { try { cat.stage.scrollTop = 0; } catch (e) {} }
    paintCategory(cat, true);
    const filter = catFilterQuery(cat);
    FM.video.feed(hg.mode, cat.channel, '', filter).then(function (fd) {
      if (ST.hg !== hg || hg.cat !== cat || hg.seq !== seq || token !== ST.token || cat.gen !== gen) return;
      cat.fetching = false;
      if (fd && Array.isArray(fd.filters) && fd.filters.length && !cat.filters.length) cat.filters = fd.filters.slice();
      const list = (fd && fd.items) || [];
      cat.seen = new Set();
      cat.items = catDedupe(list, cat.seen);
      const nextCursor = feedCursor(fd);
      cat.cursor = nextCursor && !(fd && fd.hasMore === false) ? nextCursor : '';
      paintCategory(cat, true);
      catFill(hg, cat, token, seq);
    }).catch(function (e) {
      if (ST.hg !== hg || hg.cat !== cat || hg.seq !== seq || token !== ST.token || cat.gen !== gen) return;
      cat.fetching = false;
      cat.error = (e && e.message) || '分类内容加载失败';
      paintCategory(cat, true);
    });
  }
  function wireCategory(hg, sec, items, cursor, filters, token, seq) {
    const stage = sec.st;
    const cat = hg.cat = {
      mode: hg.mode,
      channel: hg.channel,
      stage: stage,
      filters: (filters || []).slice(),
      sel: Object.create(null),
      open: false,
      items: items.slice(),
      seen: new Set(),
      cursor: cursor || '',
      loading: false,
      fetching: false,
      error: '',
      gen: 0,
      listOn: !!sec.listOn,
      barEl: stage.querySelector('[data-vd-cat-bar]'),
      loadEl: stage.querySelector('[data-vd-cat-loading]'),
      headEl: stage.querySelector('[data-vd-cat-head]'),
      cardsEl: stage.querySelector('[data-vd-rec-cards]'),
      emptyEl: stage.querySelector('[data-vd-cat-empty]'),
      moreEl: stage.querySelector('[data-vd-rec-more]')
    };
    cat.seen = new Set(cat.items.map(function (x) { return String(x.id || ''); }));
    paintCategory(cat, true);
    /* 滚到接近底部（含手机触摸惯性）再取下一页 */
    stage.addEventListener('scroll', function () {
      if (ST.hg !== hg || hg.cat !== cat || hg.seq !== seq || token !== ST.token) return;
      if (cat.fetching || cat.loading || !cat.cursor) return;
      if (stage.scrollHeight - stage.scrollTop - stage.clientHeight < 320) loadCategoryMore(hg, cat, token, seq);
    }, { passive: true });
    /* 首屏不足 6 条或内容撑不满一屏时主动补一页（与推荐 / 剧场 / 上新同一口径） */
    catFill(hg, cat, token, seq);
  }

  /* ── 红果「上新」(new_releases)：日期胶囊 + Top 10 热播榜 + 全部剧场（海报/列表）+ 滚动续页 ──
     sidecar feed 实测：首屏 15 条（未来日期 24 条）+ filters[0].key=date（15 天，默认当天）
     + nextCursor/hasMore；filter 形式 date=YYYYMMDD。
     Top 10 取首屏前 10 条（仅首屏决定，后续翻页不重排、不追加），并从「全部剧场」移除；
     首屏不足 11 条时不展示 Top 10，全部进「全部剧场」。 */
  function hgTodayYmd() {
    try { return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, ''); }
    catch (e) { return ''; }
  }
  function hgDateOptions(fd) {
    const fs = (fd && fd.filters) || [];
    const g = fs.find(function (x) { return x && x.key === 'date'; }) ||
      fs.find(function (x) { return x && Array.isArray(x.options) && x.options.length; });
    return (g && g.options) || [];
  }
  function nrDatesHtml(options, activeDay) {
    return options.map(function (o) {
      const v = String((o && o.value) || '');
      const on = v === activeDay;
      return '<button type="button" class="vd-nr-day' + (on ? ' on' : '') + '" data-vd-act="nrDate" data-vd-day="' + esc(v) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' +
        esc(String((o && o.label) || v)) + '</button>';
    }).join('');
  }
  function nrScrollDay(nr, smooth) {
    if (!nr || !nr.datesEl) return;
    const el = nr.datesEl.querySelector('.vd-nr-day.on');
    if (!el) return;
    const want = Math.max(0, el.offsetLeft - 16);
    if (Math.abs(nr.datesEl.scrollLeft - want) < 6) return;
    try { nr.datesEl.scrollTo({ left: want, behavior: smooth ? 'smooth' : 'auto' }); }
    catch (e) { nr.datesEl.scrollLeft = want; }
  }
  function recRankHtml(mode, top) {
    if (!top || !top.length) return '';
    return '<div class="vd-nr-rkhead"><h2>Top 10 热播榜</h2></div>' +
      '<div class="vd-nr-rkrail" role="group" aria-label="Top 10 热播榜">' + top.map(function (it, i) {
        const id = String((it && it.id) || '');
        const title = hgTitleOf(it);
        const cover = FM.video.imageUrl(it.cover);
        const metric = hgMetricText(it);
        const ten = i === 9 ? ' ten' : '';
        return '<button type="button" class="vd-nr-rk' + ten + '" data-vd-card="' + esc(mode + '|' + hgCardKind(mode, it) + '|' + id) + '" aria-label="第 ' + (i + 1) + ' 名 ' + esc(title) + '">' +
          '<b class="vd-nr-num tnum" aria-hidden="true">' + (i + 1) + '</b>' +
          '<span class="vd-nr-rkp">' +
            (cover ? '<img loading="lazy" alt="" src="' + esc(cover) + '">' : '<span class="vd-rec-fall">' + esc(title.charAt(0) || '影') + '</span>') +
            (metric ? '<em class="vd-nr-heat tnum">' + esc(metric) + '</em>' : '') +
          '</span>' +
        '</button>';
      }).join('') + '</div>';
  }
  function buildNewReleaseStage(hg, fd) {
    const options = hgDateOptions(fd);
    const today = hgTodayYmd();
    let day = '';
    if (options.length) {
      const hit = options.find(function (o) { return String((o && o.value) || '') === today; });
      day = String(((hit || options[0]) || {}).value || '');
    }
    const listOn = hgViewListPref();
    const st = document.createElement('div');
    st.className = 'vd-hgstage vd-rec vd-newrel';
    st.innerHTML =
      (options.length ? '<div class="vd-nr-dates" role="group" aria-label="日期筛选">' + nrDatesHtml(options, day) + '</div>' : '') +
      '<div class="vd-nr-top" data-vd-nr-top></div>' +
      '<div class="vd-rec-sechead"><h2>全部剧场</h2>' + recToggleHtml(listOn) + '</div>' +
      '<div class="vd-rec-cards ' + (listOn ? 'vd-rec-plist' : 'vd-rec-pgrid') + '" data-vd-rec-cards></div>' +
      '<div class="vd-rec-empty" data-vd-nr-empty hidden></div>' +
      '<div class="vd-rec-more" data-vd-rec-more hidden>正在加载更多…</div>';
    return { st: st, options: options, day: day, listOn: listOn };
  }
  function nrEmpty(nr, msg) {
    if (nr.emptyEl) {
      nr.emptyEl.textContent = msg || '';
      nr.emptyEl.hidden = !msg;
    }
    if (nr.cardsEl) nr.cardsEl.hidden = !!msg;
  }
  function nrDedupe(list, seen) {
    const out = [];
    (list || []).forEach(function (it) {
      const id = String((it && it.id) || '');
      if (!id || seen.has(id)) return;
      seen.add(id);
      out.push(it);
    });
    return out;
  }
  function paintNrFirst(hg, nr, fd) {
    nr.seen = new Set();
    const raw = nrDedupe((fd && fd.items) || [], nr.seen);
    const cur = feedCursor(fd);
    nr.cursor = !(fd && fd.hasMore === false) && cur ? cur : '';
    nr.top = raw.length > 10 ? raw.slice(0, 10) : [];
    nr.items = raw.length > 10 ? raw.slice(10) : raw.slice();
    if (nr.topEl) nr.topEl.innerHTML = recRankHtml(hg.mode, nr.top);
    if (nr.cardsEl) {
      nr.cardsEl.className = 'vd-rec-cards ' + (nr.listOn ? 'vd-rec-plist' : 'vd-rec-pgrid');
      nr.cardsEl.innerHTML = recCardsHtml(hg.mode, nr.items, nr.listOn);
    }
    nrEmpty(nr, nr.items.length ? '' : '这一天还没有上新');
    if (nr.moreEl) nr.moreEl.hidden = true;
    nr.loading = false;
  }
  function loadNewReleaseMore(hg, nr, token, seq) {
    if (!nr || nr.loading || !nr.cursor) return;
    nr.loading = true;
    const gen = nr.gen;
    const cur = nr.cursor;
    if (nr.moreEl) nr.moreEl.hidden = false;
    FM.video.feed(hg.mode, hg.channel, cur, nr.day ? 'date=' + nr.day : '').then(function (fd) {
      if (ST.hg !== hg || hg.newrel !== nr || hg.seq !== seq || token !== ST.token || nr.gen !== gen) return;
      nr.loading = false;
      if (nr.moreEl) nr.moreEl.hidden = true;
      const more = (fd && fd.items) || [];
      const nextCursor = feedCursor(fd);
      /* 游标不前进 / hasMore=false 就停，避免反复追加同一页 */
      nr.cursor = nextCursor && nextCursor !== cur && !(fd && fd.hasMore === false) ? nextCursor : '';
      if (!more.length) { nr.cursor = ''; return; }
      const fresh = nrDedupe(more, nr.seen);
      if (!fresh.length) return;
      nr.items = nr.items.concat(fresh);
      if (nr.cardsEl) {
        nrEmpty(nr, '');
        nr.cardsEl.insertAdjacentHTML('beforeend', recCardsHtml(hg.mode, fresh, nr.listOn));
      }
      /* 追加后仍撑不满一屏（桌面 6 列 / 少量结果）时继续续页，否则 scroll 永远不触发 */
      nrFillCheck(hg, nr, token, seq);
    }).catch(function () {
      if (ST.hg === hg && hg.newrel === nr && hg.seq === seq && nr.gen === gen) {
        nr.loading = false;
        if (nr.moreEl) nr.moreEl.hidden = true;
      }
    });
  }
  /* 内容撑不满一屏时无法靠 scroll 触发翻页，需主动续页；首屏除去 Top 10 后不足 6 张同 MyDouyin 规则 */
  function nrFillCheck(hg, nr, token, seq) {
    if (ST.hg !== hg || hg.newrel !== nr || hg.seq !== seq || token !== ST.token) return;
    if (nr.loading || !nr.cursor) return;
    const st = nr.stage;
    if (nr.items.length < 6 || !st || st.scrollHeight <= st.clientHeight + 1) loadNewReleaseMore(hg, nr, token, seq);
  }
  function selectNrDay(hg, nr, day, token, seq) {
    if (!nr || !day) return;
    const gen = ++nr.gen;
    nr.day = day;
    nr.failed = false;
    nr.loading = false;
    nr.cursor = '';
    nr.top = [];
    nr.items = [];
    nr.seen = new Set();
    if (nr.topEl) nr.topEl.innerHTML = '';
    if (nr.moreEl) nr.moreEl.hidden = true;
    if (nr.cardsEl) { nr.cardsEl.innerHTML = ''; nr.cardsEl.hidden = true; }
    nrEmpty(nr, '正在加载…');
    nr.stage.scrollTop = 0;
    FM.video.feed(hg.mode, hg.channel, '', 'date=' + day).then(function (fd) {
      if (ST.hg !== hg || hg.newrel !== nr || hg.seq !== seq || token !== ST.token || nr.gen !== gen) return;
      paintNrFirst(hg, nr, fd);
      nrFillCheck(hg, nr, token, seq);
    }).catch(function () {
      if (ST.hg !== hg || hg.newrel !== nr || hg.seq !== seq || token !== ST.token || nr.gen !== gen) return;
      nr.loading = false;
      nr.failed = true;
      nrEmpty(nr, '加载失败，请稍后重试');
    });
  }
  function wireNewReleases(hg, stage, sec, fd, token, seq) {
    const nr = hg.newrel = {
      stage: stage,
      datesEl: stage.querySelector('.vd-nr-dates'),
      topEl: stage.querySelector('[data-vd-nr-top]'),
      cardsEl: stage.querySelector('[data-vd-rec-cards]'),
      emptyEl: stage.querySelector('[data-vd-nr-empty]'),
      moreEl: stage.querySelector('[data-vd-rec-more]'),
      day: sec.day, listOn: !!sec.listOn,
      top: [], items: [], seen: new Set(),
      cursor: '', loading: false, failed: false, gen: 0
    };
    paintNrFirst(hg, nr, fd);
    nrScrollDay(nr, false);
    /* 滚到接近底部（含手机触摸惯性）再取下一页 */
    stage.addEventListener('scroll', function () {
      if (ST.hg !== hg || hg.newrel !== nr || hg.seq !== seq || token !== ST.token) return;
      if (nr.loading || !nr.cursor) return;
      if (stage.scrollHeight - stage.scrollTop - stage.clientHeight < 320) loadNewReleaseMore(hg, nr, token, seq);
    }, { passive: true });
    /* 首屏除去 Top 10 后不足 6 张或内容撑不满一屏（桌面 6 列）时主动补一页 */
    nrFillCheck(hg, nr, token, seq);
  }

  /* ── 红果「榜单」(rank) 频道：筛选（内容 + 榜单组）+ 完整榜单（海报/列表）+ 滚动到底自动续页 ──
     效果图 plan/video-hongguo-rank-mockup.html（对照 MyDouyin FilterChipBar / HongguoViewToggle）。
     sidecar feed 实测：filters = content(全部/系列剧/漫剧/真人剧/AI剧)
     + board(推荐榜/热播榜/臻果榜/预约榜/新剧榜/热搜榜/追更榜/必看榜/收藏榜)，首屏 10 条 +
     nextCursor/hasMore；条目 badge=TOP n、score=N万推荐、subtitle=全N集、extra.rating 可选。
     选筛选 = 带完整 filter JSON 重取首屏（清游标与 seen、回顶部），翻页沿用同一份 filter；
     游标不前进 / hasMore=false 即停。筛选展开态为页内临时状态，不落盘。 */
  function rankNormFilters(raw) {
    const out = [];
    (raw || []).forEach(function (g) {
      if (!g || !g.key || !Array.isArray(g.options)) return;
      const opts = [];
      g.options.forEach(function (o) {
        if (!o || o.value == null) return;
        opts.push({ value: String(o.value), label: String(o.label != null ? o.label : o.value) });
      });
      if (opts.length) out.push({ key: String(g.key), label: String(g.label || g.key), options: opts });
    });
    return out;
  }
  function rankDefaultSel(filters) {
    const sel = {};
    (filters || []).forEach(function (g) { sel[g.key] = g.options[0].value; });
    return sel;
  }
  function rankFilterBody(rk) {
    const out = {};
    ((rk && rk.filters) || []).forEach(function (g) {
      const v = rk.sel[g.key];
      if (v != null && v !== '') out[g.key] = v;
    });
    return Object.keys(out).length ? JSON.stringify(out) : '';
  }
  function rankFilterActive(rk) {
    let n = 0;
    ((rk && rk.filters) || []).forEach(function (g) {
      const def = g.options[0] ? g.options[0].value : '';
      const cur = rk.sel[g.key] != null ? rk.sel[g.key] : def;
      if (cur !== def) n++;
    });
    return n;
  }
  function rankFiltersHtml(rk) {
    const groups = rk.filters || [];
    if (!groups.length) return '';
    const shown = rk.expanded ? groups : groups.slice(0, 1);
    return shown.map(function (g, gi) {
      let chips = '';
      if (gi === 0 && groups.length > 1) {
        const active = rankFilterActive(rk);
        const label = rk.expanded ? '收起' : (active > 0 ? '筛选 · ' + active : '筛选');
        chips += '<button type="button" class="vd-rank-fchip vd-rank-ftoggle' + (rk.expanded ? ' on' : '') +
          '" data-vd-act="rankFilterToggle" aria-expanded="' + (rk.expanded ? 'true' : 'false') + '">' + esc(label) +
          '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>';
      }
      g.options.forEach(function (o) {
        const on = rk.sel[g.key] === o.value;
        chips += '<button type="button" class="vd-rank-fchip' + (on ? ' on' : '') + '" data-vd-act="rankFilter" data-vd-group="' +
          esc(g.key) + '" data-vd-val="' + esc(o.value) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(o.label) + '</button>';
      });
      return '<div class="vd-rank-frow" role="group" aria-label="' + esc(g.label) + '">' + chips + '</div>';
    }).join('');
  }
  function paintRankFilters(rk) {
    const el = rk && rk.filterEl;
    if (!el) return;
    const scrolls = [];
    const rows = el.querySelectorAll('.vd-rank-frow');
    for (let i = 0; i < rows.length; i++) scrolls.push(rows[i].scrollLeft);
    el.innerHTML = rankFiltersHtml(rk);
    const next = el.querySelectorAll('.vd-rank-frow');
    for (let i = 0; i < next.length; i++) {
      if (scrolls[i]) next[i].scrollLeft = scrolls[i];
    }
  }
  /* 筛选条重绘后把焦点还给新节点（键盘操作时不丢位置） */
  function focusRankFchip(rk, act, group, val) {
    const el = rk && rk.filterEl;
    if (!el) return;
    let target = null;
    if (act === 'rankFilterToggle') target = el.querySelector('[data-vd-act="rankFilterToggle"]');
    else {
      const btns = el.querySelectorAll('[data-vd-act="rankFilter"]');
      for (let i = 0; i < btns.length; i++) {
        if (btns[i].getAttribute('data-vd-group') === group && btns[i].getAttribute('data-vd-val') === val) { target = btns[i]; break; }
      }
    }
    if (!target) return;
    try { target.focus({ preventScroll: true }); } catch (e) { try { target.focus(); } catch (e2) {} }
  }
  function rankScoreParts(it) {
    const raw = String((it && it.score) || '').trim();
    const e = (it && it.extra) || {};
    let heat = '';
    let rating = String(e.rating || '').trim();
    if (raw) {
      const n = Number(raw.replace(/分$/, ''));
      if (isFinite(n) && n > 0 && n <= 10) { if (!rating) rating = raw.replace(/分$/, ''); }
      else heat = raw;
    }
    return { heat: heat, rating: rating };
  }
  function hgRankNo(it, fallback) {
    const m = /^TOP\s*(\d+)/i.exec(String((it && it.badge) || ''));
    if (m) return Number(m[1]);
    return Math.max(1, Number(fallback) || 1);
  }
  function rankPosterCardHtml(mode, it, no) {
    const id = String((it && it.id) || '');
    const title = hgTitleOf(it);
    const cover = FM.video.imageUrl(it.cover);
    const ep = hgEpText(it);
    const sp = rankScoreParts(it);
    const badges = (sp.heat ? '<em class="vd-rank-mtd tnum">' + esc(sp.heat) + '</em>' : '') +
      (sp.rating ? '<em class="vd-rank-mtd tnum">★ ' + esc(sp.rating) + ' 分</em>' : '');
    const meta = 'TOP ' + no + (ep ? ' · ' + ep : '');
    return '<button type="button" class="vd-rec-pcard vd-rank-pcard" data-vd-card="' + esc(mode + '|' + hgCardKind(mode, it) + '|' + id) + '">' +
      '<span class="vd-rec-pcover">' +
        (cover ? '<img loading="lazy" alt="" src="' + esc(cover) + '">' : '<span class="vd-rec-fall">' + esc(title.charAt(0) || '影') + '</span>') +
        (badges ? '<span class="vd-rank-metrics">' + badges + '</span>' : '') +
        (ep ? '<em class="vd-rec-pbd tnum">' + esc(ep) + '</em>' : '') +
      '</span>' +
      '<span class="vd-rec-ptitle">' + esc(title) + '</span>' +
      '<span class="vd-rec-pmeta tnum">' + esc(meta) + '</span>' +
    '</button>';
  }
  function rankRowCardHtml(mode, it, no) {
    const id = String((it && it.id) || '');
    const title = hgTitleOf(it);
    const cover = FM.video.imageUrl(it.cover);
    const ep = hgEpText(it);
    const sp = rankScoreParts(it);
    const metrics = (sp.heat ? '<span class="vd-rank-lheat tnum">' + esc(sp.heat) + '</span>' : '') +
      (sp.rating ? '<span class="vd-rank-lstar tnum">★ ' + esc(sp.rating) + ' 分</span>' : '');
    const rankCls = no <= 3 ? ' top' + no : '';
    return '<button type="button" class="vd-rank-lcard" data-vd-card="' + esc(mode + '|' + hgCardKind(mode, it) + '|' + id) + '">' +
      '<span class="vd-rank-lrank' + rankCls + ' tnum"><i>TOP</i><b>' + no + '</b></span>' +
      '<span class="vd-rec-lcover">' +
        (cover ? '<img loading="lazy" alt="" src="' + esc(cover) + '">' : '<span class="vd-rec-fall">' + esc(title.charAt(0) || '影') + '</span>') +
        (ep ? '<em class="vd-rank-lbd tnum">' + esc(ep) + '</em>' : '') +
      '</span>' +
      '<span class="vd-rec-lmain">' +
        '<span class="vd-rec-ltitle">' + esc(title) + '</span>' +
        (metrics ? '<span class="vd-rank-lrow">' + metrics + '</span>' : '') +
      '</span>' +
      '<span class="vd-rec-lchev">' + IC.chevR + '</span>' +
    '</button>';
  }
  function rankCardsHtml(mode, items, listOn, base) {
    if (!items.length) return '';
    const start = Number(base) || 0;
    return items.map(function (it, i) {
      const no = hgRankNo(it, start + i + 1);
      return listOn ? rankRowCardHtml(mode, it, no) : rankPosterCardHtml(mode, it, no);
    }).join('');
  }
  function buildRankStage(hg, items, cursor, filters, fd) {
    const listOn = hgViewListPref();
    const norm = rankNormFilters(filters);
    const st = document.createElement('div');
    st.className = 'vd-hgstage vd-rec vd-rank';
    const rk = {
      stage: st, items: (items || []).slice(), seen: new Set(), cursor: '', loading: false, reloading: false,
      listOn: listOn, filters: norm, sel: rankDefaultSel(norm), expanded: false, reqSeq: 0, emptyPages: 0,
      filterEl: null, cardsEl: null, statusEl: null, moreEl: null
    };
    rk.items.forEach(function (x) { const id = String((x && x.id) || ''); if (id) rk.seen.add(id); });
    rk.cursor = fd && fd.hasMore === false ? '' : (cursor || '');
    st.innerHTML =
      (norm.length ? '<div class="vd-rank-filters" data-vd-rank-filters>' + rankFiltersHtml(rk) + '</div>' : '') +
      '<div class="vd-rec-sechead"><h2>完整榜单</h2>' + recToggleHtml(listOn) + '</div>' +
      '<div class="vd-rec-cards ' + (listOn ? 'vd-rank-plist' : 'vd-rec-pgrid') + '" data-vd-rank-cards>' + rankCardsHtml(hg.mode, rk.items, listOn, 0) + '</div>' +
      '<div class="vd-rank-status" data-vd-rank-status' + (rk.items.length ? ' hidden' : '') + '>' +
        (rk.items.length ? '' : '<em>这个榜单暂时没有内容</em>') + '</div>' +
      '<div class="vd-rec-more" data-vd-rank-more hidden>正在加载更多…</div>';
    rk.filterEl = st.querySelector('[data-vd-rank-filters]');
    rk.cardsEl = st.querySelector('[data-vd-rank-cards]');
    rk.statusEl = st.querySelector('[data-vd-rank-status]');
    rk.moreEl = st.querySelector('[data-vd-rank-more]');
    return { st: st, rk: rk };
  }
  function loadRankMore(hg, rk, token, seq) {
    if (!rk || rk.loading || rk.reloading || !rk.cursor) return;
    const req = rk.reqSeq;
    const cur = rk.cursor;
    rk.loading = true;
    if (rk.moreEl) rk.moreEl.hidden = false;
    FM.video.feed(hg.mode, hg.channel, cur, rankFilterBody(rk)).then(function (fd) {
      if (ST.hg !== hg || hg.rank !== rk || hg.seq !== seq || token !== ST.token || rk.reqSeq !== req) return;
      rk.loading = false;
      if (rk.moreEl) rk.moreEl.hidden = true;
      const more = (fd && fd.items) || [];
      const nextCursor = feedCursor(fd);
      /* 游标不前进 / hasMore=false 就停，避免反复追加同一页 */
      rk.cursor = nextCursor && nextCursor !== cur && !(fd && fd.hasMore === false) ? nextCursor : '';
      if (!more.length) { rk.cursor = ''; return; }
      const base = rk.items.length;
      const fresh = [];
      more.forEach(function (it) {
        const id = String((it && it.id) || '');
        if (!id || rk.seen.has(id)) return;
        rk.seen.add(id);
        fresh.push(it);
      });
      if (!fresh.length) {
        /* 榜单实时变动时相邻页可能整页重叠：游标已前进就再取一页，最多连跳 2 页，避免停在重复页 */
        rk.emptyPages = (rk.emptyPages || 0) + 1;
        if (rk.cursor && rk.emptyPages < 3) loadRankMore(hg, rk, token, seq);
        return;
      }
      rk.emptyPages = 0;
      rk.items = rk.items.concat(fresh);
      if (rk.cardsEl) rk.cardsEl.insertAdjacentHTML('beforeend', rankCardsHtml(hg.mode, fresh, rk.listOn, base));
      rankFill(hg, rk, token, seq);
    }).catch(function () {
      if (ST.hg === hg && hg.rank === rk && hg.seq === seq && token === ST.token && rk.reqSeq === req) {
        rk.loading = false;
        if (rk.moreEl) rk.moreEl.hidden = true;
      }
    });
  }
  /* 首屏不足 6 条或内容撑不满一屏（桌面 6 列）时主动续页，否则 scroll 永远不会触发 */
  function rankFill(hg, rk, token, seq) {
    if (ST.hg !== hg || hg.rank !== rk || hg.seq !== seq || token !== ST.token) return;
    if (rk.loading || rk.reloading || !rk.cursor) return;
    if (rk.items.length < 6 || !rk.stage || rk.stage.scrollHeight <= rk.stage.clientHeight + 1) loadRankMore(hg, rk, token, seq);
  }
  function wireRank(hg, stage, rk, token, seq) {
    hg.rank = rk;
    stage.addEventListener('scroll', function () {
      if (ST.hg !== hg || hg.rank !== rk || hg.seq !== seq || token !== ST.token) return;
      if (rk.loading || rk.reloading || !rk.cursor) return;
      if (stage.scrollHeight - stage.scrollTop - stage.clientHeight < 320) loadRankMore(hg, rk, token, seq);
    }, { passive: true });
    rankFill(hg, rk, token, seq);
  }
  /* 选筛选 / 重试：保留 stage 与筛选条，只换榜单内容；reqSeq 作废旧筛选/旧翻页的在途回调 */
  function reloadRank(hg, rk, token) {
    if (!rk || !rk.stage || !rk.stage.isConnected) return;
    const seq = hg.seq;
    const req = ++rk.reqSeq;
    rk.loading = true;
    rk.reloading = true;
    rk.cursor = '';
    if (rk.moreEl) rk.moreEl.hidden = true;
    if (rk.cardsEl) rk.cardsEl.innerHTML = '';
    if (rk.statusEl) {
      rk.statusEl.hidden = false;
      rk.statusEl.innerHTML = '<span class="vd-hgspin" role="status" aria-label="加载中"></span><em>加载中…</em>';
    }
    rk.stage.scrollTop = 0;
    FM.video.feed(hg.mode, hg.channel, '', rankFilterBody(rk)).then(function (fd) {
      if (ST.hg !== hg || hg.rank !== rk || hg.seq !== seq || rk.reqSeq !== req || token !== ST.token) return;
      rk.loading = false;
      rk.reloading = false;
      const items = (fd && fd.items) || [];
      rk.items = items.slice();
      rk.seen = new Set();
      items.forEach(function (x) { const id = String((x && x.id) || ''); if (id) rk.seen.add(id); });
      const nextCursor = feedCursor(fd);
      rk.cursor = nextCursor && !(fd && fd.hasMore === false) ? nextCursor : '';
      rk.emptyPages = 0;
      if (rk.cardsEl) {
        rk.cardsEl.className = 'vd-rec-cards ' + (rk.listOn ? 'vd-rank-plist' : 'vd-rec-pgrid');
        rk.cardsEl.innerHTML = rankCardsHtml(hg.mode, rk.items, rk.listOn, 0);
      }
      if (rk.statusEl) {
        if (rk.items.length) rk.statusEl.hidden = true;
        else {
          rk.statusEl.hidden = false;
          rk.statusEl.innerHTML = '<em>这个榜单暂时没有内容</em>';
        }
      }
      rk.stage.scrollTop = 0;
      rankFill(hg, rk, token, seq);
    }).catch(function (e) {
      if (ST.hg !== hg || hg.rank !== rk || hg.seq !== seq || rk.reqSeq !== req || token !== ST.token) return;
      rk.loading = false;
      rk.reloading = false;
      rk.cursor = '';
      if (rk.statusEl) {
        rk.statusEl.hidden = false;
        rk.statusEl.innerHTML = '<em>加载失败：' + esc((e && e.message) || '频道流读取失败') + '</em>' +
          '<button type="button" class="vd-btn" data-vd-act="rankRetry">重试</button>';
      }
    });
  }

  /* ── 三个子页 ── */
  async function renderHome(box, token) {
    box.innerHTML = shell(msgBox('正在加载…', '读取可用来源'));
    const st = await loadStatus(true);
    if (token !== ST.token) return;
    if (st && st.enabled && !st.ready && st.starting) {
      box.innerHTML = shell(msgBox('正在启动视频组件…', '首次启动需要几秒，稍等片刻'));
      if (!ST.homeTimer) {
        ST.homeTimer = setTimeout(function () {
          ST.homeTimer = 0;
          if (token !== ST.token) return;
          ST.status = null;
          const page = box.closest('.vd-page');
          if (page) rerender(page, []);
        }, 1000);
      }
      return;
    }
    if (!st || !st.enabled) {
      const btn = '<div class="vd-actions"><button type="button" class="vd-btn" data-vd-act="enable">开启在线视频</button>' +
        '<span class="vd-hint">开启后才会启动视频组件；可由管理员在需要时关闭</span></div>';
      box.innerHTML = shell(msgBox('在线视频未开启', '默认关闭：开启后可从 B 站、红果短剧、聚合直播获取内容（由本机 MyDouyin 组件提供）。', btn));
      return;
    }
    if (!st.ready) {
      box.innerHTML = shell(msgBox('视频组件未就绪', (st.error || '在线视频组件未安装或启动失败') + '。桌面端请确认 tools/bin 下已放入 mydouyin-web；也可稍后重试。',
        '<div class="vd-actions"><button type="button" class="vd-btn" data-vd-act="retry">重试</button></div>'));
      return;
    }
    /* 统一从左上角平台胶囊切换平台（不再单独做「选择来源」网格页）：
       首页直达上次使用的平台（默认第一个可用平台），左上角胶囊呼出切换平台抽屉；本地电影库也是其中一个平台 */
    const modes = st.modes || [];
    if (!modes.length) {
      box.innerHTML = shell(msgBox('暂无可用来源', '当前白名单里没有可用模式，可到「平台设置」调整或在「切换平台」里打开本地电影库',
        '<div class="vd-actions"><button type="button" class="vd-btn" data-vd-go="' + HOME + '/settings">平台设置</button>' +
        '<button type="button" class="vd-btn" data-vd-go="#/video">本地电影库</button></div>'));
      return;
    }
    const avail = {};
    modes.forEach(function (m) { if (m && m.id) avail[m.id] = m; });
    const prefs = readPrefs();
    const lit = PLATFORMS.filter(function (p) { return platVisible(prefs, p.id) && !!avail[p.id]; });
    if (!lit.length) {
      if (platVisible(prefs, NETDISK.id)) { replaceHash('#/video'); return; }
      box.innerHTML = shell(msgBox('平台已全部隐藏', '到「平台设置」里重新显示需要的平台',
        '<div class="vd-actions"><button type="button" class="vd-btn" data-vd-go="' + HOME + '/settings">平台设置</button></div>'));
      return;
    }
    const last = readLastMode();
    const pick = lit.find(function (p) { return p.id === last; }) || lit[0];
    replaceHash(HOME + '/m/' + encodeURIComponent(pick.id));
  }

  /* 设置 · 平台显隐与分组（mockup 7b/7c，语义对齐 MyDouyin PhoneSettingsSubpages.kt） */
  function tagFor(p, m) {
    /* 不再显示「需登录」角标：仅未开放的平台保留角标 */
    if (m) return '';
    return p.tag === 'off' ? '未开放' : '';
  }
  async function renderSettings(box, token) {
    const prefs = readPrefs();
    let st = null;
    try { st = await loadStatus(false); } catch (e) { st = null; }
    if (token !== ST.token) return;
    const avail = {};
    ((st && st.modes) || []).forEach(function (m) { if (m && m.id) avail[m.id] = m; });
    const proxyOn = !!(st && st.proxyConfigured);
    const row = function (p) {
      const on = platVisible(prefs, p.id);
      const tag = tagFor(p, avail[p.id]);
      const tags = (p.proxy ? '<i class="vd-tag proxy">海外代理</i>' : '') +
        (tag ? '<i class="vd-tag state">' + esc(tag) + '</i>' : '');
      const mic = '<span class="vd-sic"' + (p.grad ? ' style="background:' + p.grad + '"' : '') + '>' + esc(p.glyph || p.label.charAt(0)) + '</span>';
      return '<button type="button" class="vd-srow' + (on ? '' : ' off') + '" role="switch" aria-checked="' + (on ? 'true' : 'false') + '" data-vd-sw="plat:' + esc(p.id) + '">' +
        mic + '<span class="vd-stx"><h3>' + esc(p.label) + tags + '</h3><p>' + esc(p.desc || '') + '</p></span>' +
        '<span class="vd-sw' + (on ? ' on' : '') + '"></span></button>';
    };
    const groupsHtml = GROUPS.map(function (g) {
      const list = allPlats().filter(function (p) { return p.group === g; });
      if (!list.length) return '';
      return '<b class="vd-sglab">' + esc(g) + '</b><div class="vd-sgroup">' + list.map(row).join('') + '</div>';
    }).join('');
    box.innerHTML = shell(
      '<div class="vd-set">' +
        '<div class="vd-sbar"><button type="button" class="vd-sback" data-vd-back="1" aria-label="返回">' + IC.back + '</button><h2>平台显隐与分组</h2></div>' +
        '<div class="vd-sbody">' +
          '<b class="vd-sglab">策略</b>' +
          '<div class="vd-sgroup">' +
            '<button type="button" class="vd-srow" role="switch" aria-checked="' + (prefs.defaultHide ? 'true' : 'false') + '" data-vd-sw="defaultHide">' +
              '<span class="vd-sic plain">' + IC.eye + '</span>' +
              '<span class="vd-stx"><h3>后续新增平台默认隐藏</h3><p>版本升级新增平台时保持现有桌面整洁</p></span>' +
              '<span class="vd-sw' + (prefs.defaultHide ? ' on' : '') + '"></span>' +
            '</button>' +
          '</div>' +
          '<p class="vd-snote">隐藏后的平台将从「切换平台」中移除，至少保留 1 个可见平台。</p>' +
          '<b class="vd-sglab">海外代理与网络</b>' +
          '<div class="vd-sgroup">' +
            '<div class="vd-srow static">' +
              '<span class="vd-sic" style="background:linear-gradient(135deg,#6366F1,#4F46E5)">' + IC.globe + '</span>' +
              '<span class="vd-stx"><h3>海外代理（YouTube / TikTok）</h3><p>' + (proxyOn ? '已配置 · 改动后下次播放生效' : '未配置 · 海外平台将直连') + '</p></span>' +
            '</div>' +
            '<div class="vd-srow static"><input id="vdProxyInput" class="vd-pinput" type="text" inputmode="url" autocomplete="off" spellcheck="false" placeholder="' +
              (proxyOn ? '已配置，输入新地址可替换，留空清除' : 'http:// 或 socks5:// 地址，留空清除') + '">' +
              '<button type="button" class="vd-psave" data-vd-act="saveProxy">保存</button></div>' +
          '</div>' +
          '<p class="vd-snote">代理只作用于海外平台。国内平台始终直连。</p>' +
          groupsHtml +
        '</div>' +
      '</div>'
    );
  }

  async function pickChannel(mode, channels) {
    const list = (channels || []).filter(function (c) { return c && c.id && c.id !== 'mine' && c.id !== 'dynamic'; });
    const pref = PREFERRED[mode];
    if (pref && list.some(function (c) { return c.id === pref; })) return pref;
    const grid = list.find(function (c) { return c.kind === 'grid'; });
    return (grid || list[0] || { id: '' }).id;
  }

  async function renderFeed(box, route, token) {
    const mode = route.mode;
    box.innerHTML = shell(msgBox('正在加载…', '读取频道流'));
    let channel = route.channel;
    try {
      const ch = await FM.video.channels(mode);
      if (token !== ST.token) return;
      const list = (ch && ch.channels) || [];
      if (!channel) channel = await pickChannel(mode, list);
      if (token !== ST.token) return;
      if (!channel) { box.innerHTML = shell(msgBox('没有可用频道', '该来源未返回频道')); return; }
      if (!route.channel) { replaceHash(HOME + '/m/' + encodeURIComponent(mode) + '/c/' + encodeURIComponent(channel)); return; }
      /* 红果（及任何带 short_feed 频道的模式）→ 固定顶栏页签外壳，切页签只在内容区过渡 */
      if (mode === 'hongguo' || list.some(function (c) { return c && c.kind === 'short_feed'; })) {
        const hg = buildHongguoShell(box, mode, channel, list);
        if (!hg) return;
        try { document.body.classList.add('vd-imm-route'); } catch (e) {}
        await loadHongguoChannel(hg, channel, 0);
        return;
      }
      const fd = await FM.video.feed(mode, channel, '');
      if (token !== ST.token) return;
      const items = (fd && fd.items) || [];
      const pills = list.map(function (c) {
        return '<button type="button" class="vd-pill' + (c.id === channel ? ' on' : '') + '" data-vd-go="' + HOME + '/m/' + encodeURIComponent(mode) + '/c/' + encodeURIComponent(c.id) + '">' + esc(c.title || c.id) + '</button>';
      }).join('');
      box.innerHTML = shell(
        '<div class="vd-toolbar">' + platPill(mode) + '<div class="vd-pills">' + pills + '</div></div>' +
        (items.length ? '<div class="vd-grid">' + items.map(function (it) { return cardHtml(mode, it); }).join('') + '</div>'
          : msgBox('这里没有内容', '换个频道或稍后再试'))
      );
    } catch (e) {
      if (token !== ST.token) return;
      box.innerHTML = shell(msgBox('加载失败', (e && e.message) || '频道流读取失败',
        '<div class="vd-actions"><button type="button" class="vd-btn" data-vd-act="retry">重试</button></div>'));
    }
  }

  /* ── 刷剧沉浸流（红果「刷剧」频道 kind=short_feed；视觉基准 mockup feed-dark）──
   * 全屏竖排 scroll-snap：每屏一张作品卡（纯黑底 + 视频层，不再用封面糊底/拉伸背景），当前屏自动解析并播放；
   * 翻到下一屏释放上一会话（沿用播放页的会话/上报/转码兜底约定）。 */
  function immDetailHash(mode, id) {
    return HOME + '/m/' + encodeURIComponent(mode) + '/d/' + encodeURIComponent(id);
  }
  function slideHtml(mode, it, idx) {
    const title = String(it.title || '');
    const sub = String(it.subtitle || '');
    const abs = String((it.extra && it.extra.abstract) || '');
    const total = Number(it.totalEpisodes) || 0;
    const detail = immDetailHash(mode, it.id);
    const avatar = String((it.author || title || '影').trim()).charAt(0) || '影';
    const epLabel = total > 1 ? ('选集(' + total + ')') : '选集';
    return '<section class="vd-slide" data-vd-slide="' + idx + '">' +
      /* 透明 poster：压掉 WebView 给空 <video> 画的默认「播放图标」占位，滑到前一帧前保持纯黑 */
      '<video class="vd-immvideo" playsinline webkit-playsinline preload="none" poster="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"></video>' +
      '<button type="button" class="vd-immplay" data-vd-act="immPlay" hidden aria-label="播放">' + IC.play + '</button>' +
      '<div class="vd-immmsg" hidden></div>' +
      '<div class="vd-immrail">' +
        '<button type="button" class="vd-immuser" data-vd-go="' + esc(detail) + '" aria-label="查看详情与选集"><span>' + esc(avatar) + '</span></button>' +
        '<button type="button" class="vd-rimmbtn" data-vd-go="' + esc(detail) + '">' + IC.list + '<em>' + esc(epLabel) + '</em></button>' +
        '<button type="button" class="vd-rimmbtn" data-vd-act="immShare">' + IC.share + '<em>分享</em></button>' +
      '</div>' +
      '<div class="vd-immcap">' +
        '<h1>' + esc(title) + '</h1>' +
        (sub ? '<div class="vd-immmeta">' + esc(sub) + '</div>' : '') +
        (abs ? '<p class="vd-immdesc">' + esc(abs) + '</p><button type="button" class="vd-immmore" data-vd-act="immMore">展开</button>' : '') +
      '</div>' +
      '<div class="vd-immprog"><div class="vd-track"><span class="vd-played"></span><span class="vd-dot"></span></div></div>' +
      '<div class="vd-immbar">' +
        '<button type="button" class="vi-b" data-vd-act="immPlay" aria-label="播放/暂停"><span class="ic-pause">' + IC.pause + '</span><span class="ic-play">' + IC.play + '</span></button>' +
        '<span class="vd-immsp"></span>' +
        '<button type="button" class="vi-b" data-vd-act="immRate"><em>倍速</em></button>' +
        '<button type="button" class="vi-b" data-vd-go="' + esc(detail) + '"><em>' + esc(epLabel) + '</em></button>' +
      '</div>' +
    '</section>';
  }
  function paintImmPlaying(imm) {
    if (!imm || !imm.root) return;
    const playing = !!(ST.video && !ST.video.paused && !ST.video.ended);
    imm.root.classList.toggle('is-playing', playing);
  }
  function immRateLabel(rate) { return !rate || rate === 1 ? '倍速' : (rate + '×'); }
  function showImmMsg(slide, text) {
    const msg = slide && slide.querySelector('.vd-immmsg');
    if (!msg) return;
    msg.hidden = false;
    msg.textContent = text;
  }
  function paintImmProgress(slide, video) {
    const prog = slide && slide.querySelector('.vd-immprog');
    if (!prog) return;
    const dur = (isFinite(video.duration) && video.duration > 0) ? video.duration : 0;
    const r = dur ? Math.min(1, Math.max(0, (video.currentTime || 0) / dur)) : 0;
    const played = prog.querySelector('.vd-played');
    const dot = prog.querySelector('.vd-dot');
    if (played) played.style.width = (r * 100) + '%';
    if (dot) dot.style.left = (r * 100) + '%';
  }
  /* 每屏 video 只绑一次监听：来回滑动不累积处理器；每次激活只更新 video._vdReport 绑定 */
  function bindSlideVideo(slide, video) {
    if (video._vdBound) return;
    video._vdBound = true;
    video.addEventListener('error', function () {
      if (ST.video === video) showImmMsg(slide, '此内容无法播放（编码或线路不支持）');
    });
    video.addEventListener('loadedmetadata', function () {
      const s = ST.session;
      if (ST.video !== video || !s) return;
      const pos = Number(s.resumePositionSec) || 0;
      if (!s.isLive && pos > 3 && isFinite(video.duration) && pos < video.duration - 2) {
        try { video.currentTime = pos; } catch (e) {}
      }
    });
    video.addEventListener('timeupdate', function () { if (ST.video === video) paintImmProgress(slide, video); });
    video.addEventListener('play', function () {
      if (ST.video !== video) return;
      const pb = slide.querySelector('.vd-immplay');
      if (pb) pb.hidden = true;
      paintImmPlaying(ST.imm);
    });
    video.addEventListener('pause', function () {
      if (ST.video !== video) return;
      paintImmPlaying(ST.imm);
      if (video.ended) return;
      if (typeof video._vdReport === 'function') video._vdReport(false);
      const pb = slide.querySelector('.vd-immplay');
      if (pb) pb.hidden = false;
    });
    video.addEventListener('ended', function () {
      if (ST.video !== video) return;
      if (typeof video._vdReport === 'function') video._vdReport(true);
      paintImmPlaying(ST.imm);
      const imm = ST.imm;
      if (!imm) return;
      const idx = Number(slide.getAttribute('data-vd-slide'));
      if (idx + 1 < imm.items.length) {
        const next = imm.feed.querySelector('.vd-slide[data-vd-slide="' + (idx + 1) + '"]');
        if (next) {
          try { imm.feed.scrollTo({ top: next.offsetTop, behavior: 'smooth' }); } catch (e) { imm.feed.scrollTop = next.offsetTop; }
        }
      }
    });
  }

  /* 预拉下一屏：把流先挂到它自己的 video 上但不播放，
     滑动过渡时直接显示下一屏视频首帧，不再是空 <video> 的占位图标；真正切到那屏时复用会话。 */
  function immPreRelease(imm, keep) {
    if (!imm || !imm.pre) return;
    Object.keys(imm.pre).forEach(function (k) {
      const i = Number(k);
      if (keep && keep.indexOf(i) >= 0) return;
      const p = imm.pre[k];
      delete imm.pre[k];
      if (!p) return;
      try { if (p.session) FM.video.release(p.session.sessionId); } catch (e) {}
      try { if (p.video && p.video !== (ST.video || null)) { p.video.removeAttribute('src'); p.video.load(); } } catch (e) {}
    });
  }
  function immPreload(imm, idx, token) {
    if (!imm || !imm.pre || idx < 0 || idx >= imm.items.length) return;
    if (idx === imm.active || imm.pre[idx] || imm.preBusy[idx]) return;
    const slide = imm.feed.querySelector('.vd-slide[data-vd-slide="' + idx + '"]');
    const it = imm.items[idx];
    if (!slide || !it) return;
    const video = slide.querySelector('.vd-immvideo');
    if (!video) return;
    bindSlideVideo(slide, video);
    imm.preBusy[idx] = true;
    const live = function () {
      return ST.imm === imm && ST.token === token && imm.active !== idx && Math.abs(idx - imm.active) <= 1;
    };
    (async function () {
      try {
        const session = await FM.video.play({ mode: imm.mode, id: it.id, routeId: 'route-0', episodeIndex: 0 });
        if (!live()) { try { FM.video.release(session.sessionId); } catch (e) {} return; }
        let stream = session.streamUrl;
        if (!session.isLive && session.streamType !== 'hls' && isHevc(session.videoCodec) && !canHevc()) {
          try {
            const tr = await FM.video.transcode(session.sessionId);
            if (tr && tr.streamUrl) stream = tr.streamUrl;
          } catch (e) {}
        }
        /* HLS / 直播不走预挂（HLS 需单独 hls.js 实例，直播不能挂预载 seek），等真正切到该屏再按正常路径挂流 */
        const isHls = session.streamType === 'hls' || /\.m3u8(\?|$)/i.test(String(stream || ''));
        if (!stream || isHls || session.isLive || !live() || imm.pre[idx]) {
          try { FM.video.release(session.sessionId); } catch (e) {}
          return;
        }
        imm.pre[idx] = { session: session, stream: stream, video: video };
        try {
          video.preload = 'auto';
          video.src = stream;
          /* 仅设 src 时浏览器不会解码首帧（滑过来仍是黑屏）：元数据到了轻 seek 一下强制出首帧；
             若这屏已被激活在播（paused=false）则不动播放进度 */
          const drawFirst = function () {
            try {
              video.removeEventListener('loadedmetadata', drawFirst);
              video.removeEventListener('loadeddata', drawFirst);
            } catch (e) {}
            if (!video.paused) return;
            try { video.currentTime = 0.05; } catch (e) {}
          };
          video.addEventListener('loadedmetadata', drawFirst);
          video.addEventListener('loadeddata', drawFirst);
        } catch (e) {}
      } catch (e) {
      } finally {
        delete imm.preBusy[idx];
      }
    })();
  }
  function immPrimeNeighbor(imm, idx, token) {
    if (!imm) return;
    immPreRelease(imm, [idx + 1]);
    immPreload(imm, idx + 1, token);
  }

  function activateSlide(feed, idx, token) {
    const imm = ST.imm;
    if (!imm || imm.active === idx) return;
    imm.active = idx;
    stopMedia();
    const slide = feed.querySelector('.vd-slide[data-vd-slide="' + idx + '"]');
    const it = imm.items[idx];
    if (!slide || !it) return;
    const video = slide.querySelector('.vd-immvideo');
    const msg = slide.querySelector('.vd-immmsg');
    const playBtn = slide.querySelector('.vd-immplay');
    const seq = ++imm.seq;
    msg.hidden = true;
    playBtn.hidden = true;
    const rateEm = slide.querySelector('[data-vd-act="immRate"] em');
    if (rateEm) rateEm.textContent = immRateLabel(imm.rate);
    bindSlideVideo(slide, video);
    const setMsg = function (text) {
      if (ST.imm !== imm || imm.seq !== seq) return;
      showImmMsg(slide, text);
    };
    const start = function (session, stream, mounted) {
      if (ST.imm !== imm || imm.seq !== seq || ST.token !== token) {
        try { FM.video.release(session.sessionId); } catch (e) {}
        return;
      }
      ST.session = session;
      ST.video = video;
      /* report 绑定本次的 video + session：切屏/离页后旧事件一律丢弃（与播放页同一约定） */
      const report = function (finished) {
        if (ST.video !== video || ST.session !== session) return;
        try { FM.video.progress(progressBody(session, video, finished)); } catch (e) {}
      };
      ST.report = report;
      video._vdReport = report;
      if (!mounted) {
        mountStream(video, session, stream, function () {
          if (ST.video === video && ST.imm === imm) showImmMsg(slide, '视频流加载失败，滑动看下一个');
        });
      }
      if (ST.timer) clearInterval(ST.timer);
      ST.timer = setInterval(function () { if (ST.video === video && !video.paused && !video.ended) report(false); }, 10000);
      try { video.playbackRate = imm.rate || 1; } catch (e) {}
      paintImmPlaying(imm);
      try {
        const pr = video.play();
        if (pr && pr.catch) pr.catch(function () { if (ST.video === video) { playBtn.hidden = false; paintImmPlaying(imm); } });
      } catch (e) { playBtn.hidden = false; }
      /* 当前屏开始播之后再预拉下一屏，避免抢占当前视频的带宽 */
      immPrimeNeighbor(imm, idx, token);
    };
    /* 预拉已就绪：直接复用会话和已挂好的首帧，不再请求一次 play */
    const pre = imm.pre && imm.pre[idx];
    if (pre) {
      delete imm.pre[idx];
      const usable = pre.video === video && pre.session && pre.stream && !video.error;
      if (usable) {
        try {
          video.preload = 'auto';
          if (video.getAttribute('src') !== pre.stream) video.src = pre.stream;
        } catch (e) {}
        start(pre.session, pre.stream, true);
        return;
      }
      try { FM.video.release(pre.session.sessionId); } catch (e) {}
      try { video.removeAttribute('src'); video.load(); } catch (e) {}
    }
    (async function () {
      try {
        const session = await FM.video.play({ mode: imm.mode, id: it.id, routeId: 'route-0', episodeIndex: 0 });
        if (ST.imm !== imm || imm.seq !== seq || ST.token !== token) { try { FM.video.release(session.sessionId); } catch (e) {} return; }
        ST.session = session;
        let stream = session.streamUrl;
        if (!session.isLive && session.streamType !== 'hls' && isHevc(session.videoCodec) && !canHevc()) {
          try {
            const tr = await FM.video.transcode(session.sessionId);
            if (tr && tr.streamUrl) stream = tr.streamUrl;
          } catch (e) {}
        }
        if (ST.imm !== imm || imm.seq !== seq || ST.token !== token) { try { FM.video.release(session.sessionId); } catch (e) {} return; }
        if (!stream) { try { FM.video.release(session.sessionId); } catch (e) {} setMsg('无法播放：没有拿到播放地址，滑动看下一个'); return; }
        start(session, stream, false);
      } catch (e) {
        setMsg((e && e.message) || '播放地址解析失败，滑动看下一个');
      }
    })();
  }

  function loadImmMore(imm, token) {
    if (!imm || imm.loading || !imm.cursor) return;
    imm.loading = true;
    FM.video.feed(imm.mode, imm.channel, imm.cursor).then(function (fd) {
      if (ST.imm !== imm || ST.token !== token) return;
      imm.loading = false;
      const more = (fd && fd.items) || [];
      const nextCursor = feedCursor(fd);
      /* 游标不前进就停，避免反复追加同一页 */
      imm.cursor = nextCursor === imm.cursor ? '' : nextCursor;
      if (!more.length) return;
      const start = imm.items.length;
      imm.feed.insertAdjacentHTML('beforeend', more.map(function (it, i) { return slideHtml(imm.mode, it, start + i); }).join(''));
      more.forEach(function (it) { imm.items.push(it); });
      const slides = imm.feed.querySelectorAll('.vd-slide');
      for (let i = start; i < slides.length; i++) { if (imm.io) imm.io.observe(slides[i]); }
      /* 新一页接上后，末尾那屏的下一屏也能提前拉到首帧 */
      if (imm.active >= 0) immPrimeNeighbor(imm, imm.active, token);
    }).catch(function () {
      if (ST.imm === imm) imm.loading = false;
    });
  }

  /* ── 固定顶栏频道页（红果 / 任何带 short_feed 的模式）──────────────
   * 所有频道（short_feed 沉浸流 / 其余网格）共用一个外壳：
   *   .vd-hg（全屏铺满，body.vd-imm-route）→ 顶栏 .vd-immhead（绝对定位，不重建）
   *   + .vd-hgbody 内容区（叠层 stage：旧 stage 退场 / 加载态 / 新 stage 入场）。
   * 页签切换由 route() 拦截转给 trySwitchFeed：外壳 DOM 不重建、页签条位置与滚动不重置。 */
  function hgStageClass(dir) {
    return dir > 0 ? 'vd-an-in-r' : (dir < 0 ? 'vd-an-in-l' : 'vd-an-in-f');
  }
  function retireStage(stage, dir) {
    if (!stage || !stage.parentNode) return;
    stage.classList.remove('vd-an-in-r', 'vd-an-in-l', 'vd-an-in-f');
    stage.classList.add(dir > 0 ? 'vd-an-out-l' : (dir < 0 ? 'vd-an-out-r' : 'vd-an-out-f'));
    stage.style.pointerEvents = 'none';
    let gone = false;
    const drop = function () {
      if (gone) return;
      gone = true;
      if (stage.parentNode) stage.parentNode.removeChild(stage);
    };
    stage.addEventListener('animationend', function (ev) { if (ev.target === stage) drop(); });
    setTimeout(drop, 300);
  }
  function hgTabsHtml(mode, channel, tabs) {
    return tabs.map(function (c) {
      const on = c.id === channel;
      return '<button type="button" class="vd-immtab' + (on ? ' on' : '') + '" role="tab" aria-selected="' + (on ? 'true' : 'false') +
        '" data-vd-go="' + HOME + '/m/' + encodeURIComponent(mode) + '/c/' + encodeURIComponent(c.id) + '" data-vd-chan="' + esc(c.id) + '">' +
        esc(c.title || c.id) + '</button>';
    }).join('');
  }
  function buildHongguoShell(box, mode, channel, channels) {
    /* kind=mine（追剧等登录态页）不进顶栏页签，与沉浸流页签/mockup 口径一致 */
    const tabs = (channels || []).filter(function (c) {
      return c && c.id && c.kind !== 'mine' && c.id !== 'mine' && c.id !== 'dynamic';
    });
    box.innerHTML = shell(
      '<div class="vd-hg" data-vd-hg="1">' +
        '<header class="vd-immhead vd-hghead">' +
          platPill(mode, true) +
          '<div class="vd-immtabs" role="tablist" aria-label="频道">' + hgTabsHtml(mode, channel, tabs) + '</div>' +
        '</header>' +
        '<div class="vd-hgbody"></div>' +
      '</div>'
    );
    const root = box.querySelector('.vd-hg');
    const tabsEl = box.querySelector('.vd-immtabs');
    const body = box.querySelector('.vd-hgbody');
    if (!root || !tabsEl || !body) return null;
    return (ST.hg = { root: root, tabsEl: tabsEl, body: body, mode: mode, channel: channel, channels: tabs, seq: 0 });
  }
  function paintHgTabs(hg, channel) {
    if (!hg || !hg.tabsEl) return;
    const els = hg.tabsEl.querySelectorAll('[data-vd-chan]');
    let target = null;
    for (let i = 0; i < els.length; i++) {
      const on = els[i].getAttribute('data-vd-chan') === channel;
      els[i].classList.toggle('on', on);
      els[i].setAttribute('aria-selected', on ? 'true' : 'false');
      if (on) target = els[i];
    }
    /* 选中项被挤出可视区（窄屏）时才横向滚出来；页签条本身位置不动 */
    if (!target) return;
    const tr = target.getBoundingClientRect();
    const er = hg.tabsEl.getBoundingClientRect();
    const want = tr.left < er.left ? tr.left - er.left - 8 : (tr.right > er.right ? tr.right - er.right + 8 : 0);
    if (!want) return;
    try { hg.tabsEl.scrollBy({ left: want, behavior: 'smooth' }); }
    catch (e) { hg.tabsEl.scrollLeft = Math.max(0, hg.tabsEl.scrollLeft + want); }
  }
  function buildGridStage(mode, items) {
    const st = document.createElement('div');
    st.className = 'vd-hgstage vd-hggrid' + (items.length ? '' : ' vd-hgempty');
    st.innerHTML = items.length
      ? '<div class="vd-grid">' + items.map(function (it) { return cardHtml(mode, it); }).join('') + '</div>'
      : msgBox('这里没有内容', '换个频道或稍后再试');
    return st;
  }
  function buildImmersiveStage(hg, items) {
    const st = document.createElement('div');
    st.className = 'vd-hgstage vd-imm';
    st.innerHTML = '<div class="vd-immfeed">' + items.map(function (it, i) { return slideHtml(hg.mode, it, i); }).join('') + '</div>';
    return st;
  }
  async function loadHongguoChannel(hg, channel, dir) {
    if (!hg) return;
    const token = ST.token;
    const seq = ++hg.seq;
    hg.channel = channel;
    saveHgChannel(hg.mode, channel);
    /* 切频道/重试即作废旧推荐页/榜单页/剧场页/上新页/分类页的滚动翻页与历史回填回调 */
    hg.rec = null;
    hg.rank = null;
    hg.theater = null;
    hg.newrel = null;
    hg.cat = null;
    try {
      const known = hg.channels.find(function (c) { return c.id === channel; }) || {};
      paintHgTabs(hg, channel);
      hg.root.classList.toggle('is-imm', known.kind === 'short_feed');
      /* 旧内容退场：先停旧沉浸流的观察器与播放会话，再让旧 stage 动画撤掉；
         上一次切换还没撤完的 stage 直接摘掉，避免快速连点时叠层 */
      stopImmersive();
      stopMedia();
      const olds = hg.body.querySelectorAll('.vd-hgstage');
      for (let i = 0; i < olds.length; i++) {
        const st = olds[i];
        if (st.classList.contains('vd-an-out-l') || st.classList.contains('vd-an-out-r') || st.classList.contains('vd-an-out-f')) {
          if (st.parentNode) st.parentNode.removeChild(st);
          continue;
        }
        retireStage(st, dir);
      }
      const loading = document.createElement('div');
      loading.className = 'vd-hgstage vd-hglastage ' + hgStageClass(dir);
      loading.innerHTML = '<div class="vd-hgload"><span class="vd-hgspin"></span><em>加载中…</em></div>';
      hg.body.appendChild(loading);
      const fd = await FM.video.feed(hg.mode, channel, '');
      if (ST.hg !== hg || seq !== hg.seq || token !== ST.token) return;
      const items = (fd && fd.items) || [];
      const cursor = feedCursor(fd);
      const immMode = known.kind === 'short_feed' && items.length > 0;
      const recMode = !immMode && hg.mode === 'hongguo' && channel === 'discover' && items.length > 0;
      const rankMode = !immMode && hg.mode === 'hongguo' && channel === 'rank';
      const newMode = !immMode && hg.mode === 'hongguo' && channel === 'new_releases';
      const catMode = !immMode && hg.mode === 'hongguo' && channel === 'category';
      const theaterKind = hg.mode === 'hongguo' ? (HG_THEATERS[channel] || '') : '';
      const theaterMode = !immMode && !recMode && !rankMode && !newMode && !catMode && !!theaterKind && items.length > 0;
      hg.root.classList.toggle('is-imm', immMode);
      retireStage(loading, 0);
      if (recMode) {
        const sec = buildRecommendStage(hg, items, cursor);
        const stage = sec.st;
        stage.classList.add(hgStageClass(dir));
        hg.body.appendChild(stage);
        wireRecommend(hg, stage, sec, items, cursor, token, seq);
      } else if (rankMode) {
        const sec = buildRankStage(hg, items, cursor, (fd && fd.filters) || [], fd);
        const stage = sec.st;
        stage.classList.add(hgStageClass(dir));
        hg.body.appendChild(stage);
        wireRank(hg, stage, sec.rk, token, seq);
      } else if (newMode) {
        const sec = buildNewReleaseStage(hg, fd);
        const stage = sec.st;
        stage.classList.add(hgStageClass(dir));
        hg.body.appendChild(stage);
        wireNewReleases(hg, stage, sec, fd, token, seq);
      } else if (catMode) {
        const filters = (fd && fd.filters) || [];
        const sec = buildCategoryStage(hg, items, cursor, filters);
        const stage = sec.st;
        stage.classList.add(hgStageClass(dir));
        hg.body.appendChild(stage);
        wireCategory(hg, sec, items, cursor, filters, token, seq);
      } else if (theaterMode) {
        const sec = buildTheaterStage(hg, items, cursor, theaterKind);
        const stage = sec.st;
        stage.classList.add(hgStageClass(dir));
        hg.body.appendChild(stage);
        wireTheater(hg, sec, items, cursor, token, seq);
      } else {
        const stage = immMode ? buildImmersiveStage(hg, items) : buildGridStage(hg.mode, items);
        stage.classList.add(hgStageClass(dir));
        hg.body.appendChild(stage);
        if (immMode) wireImmersiveFeed(stage, hg.mode, channel, items, cursor, token);
      }
    } catch (e) {
      if (ST.hg !== hg || seq !== hg.seq || token !== ST.token) return;
      const loading = hg.body.querySelector('.vd-hglastage');
      if (loading) retireStage(loading, 0);
      const st = document.createElement('div');
      st.className = 'vd-hgstage vd-hggrid ' + hgStageClass(dir);
      st.innerHTML = msgBox('加载失败', (e && e.message) || '频道流读取失败',
        '<div class="vd-actions"><button type="button" class="vd-btn" data-vd-act="hgRetry">重试</button></div>');
      hg.body.appendChild(st);
    }
  }
  /* 同一频道页内切页签：ui.js route() 在整页重建前调用；返回 true 表示已在原页内完成 */
  function trySwitchFeed(prevSub, nextSub) {
    const a = parse(prevSub), b = parse(nextSub);
    if (a.k !== 'feed' || b.k !== 'feed' || !a.mode || a.mode !== b.mode) return false;
    const hg = ST.hg;
    if (!hg || hg.mode !== a.mode || !hg.root || !document.body.contains(hg.root)) return false;
    if (!b.channel) return false;
    if (b.channel === hg.channel) return true;
    let oi = -1, ni = -1;
    for (let i = 0; i < hg.channels.length; i++) {
      if (hg.channels[i].id === hg.channel) oi = i;
      if (hg.channels[i].id === b.channel) ni = i;
    }
    const dir = oi >= 0 && ni >= 0 && ni !== oi ? (ni > oi ? 1 : -1) : 0;
    loadHongguoChannel(hg, b.channel, dir);
    return true;
  }

  /* 刷剧清屏态：body.vd-imm-clean 时只留视频，点一下切清屏、再点恢复全部界面 */
  function paintImmClean(imm) {
    if (!imm) return;
    const on = !!imm.clean;
    try { document.body.classList.toggle('vd-imm-clean', on); } catch (e) {}
    if (imm.root && imm.root.classList) imm.root.classList.toggle('is-clean', on);
  }
  /* 刷剧沉浸流（kind=short_feed）：内容区 stage 内铺竖排 scroll-snap 屏，激活那屏解析并播放。
     外壳（顶栏页签）不归本函数管：切换频道由 loadHongguoChannel 整体换 stage 并停旧播放。 */
  function wireImmersiveFeed(root, mode, channel, items, cursor, token) {
    const feed = root.querySelector('.vd-immfeed');
    if (!feed) return;
    const imm = ST.imm = {
      root: root, feed: feed, mode: mode, channel: channel, items: items.slice(),
      cursor: cursor || '', active: -1, seq: 0, rate: 1, loading: false, io: null, clean: false,
      pre: {}, preBusy: {}
    };
    try { document.body.classList.remove('vd-imm-clean'); } catch (e) {}

    /* 进度条：点击 / 拖动 seek 激活中的 slide（只响应 ST.video 所在那一屏）
       capture 挂在进度条自身而不是 feed：挂在 feed 上时 pointermove 的 target 会变成 feed，
       closest('.vd-immprog') 取不到，拖动就只剩按下那一下生效 */
    let dragProg = null;
    const seekAt = function (ev, prog) {
      const v = ST.video;
      if (!v || ST.imm !== imm || !prog) return;
      const slide = prog.closest('.vd-slide');
      if (!slide || slide.querySelector('video') !== v) return;
      if (!isFinite(v.duration) || v.duration <= 0) return;
      const r = prog.getBoundingClientRect();
      if (!r.width) return;
      const x = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
      try { v.currentTime = x * v.duration; } catch (e) {}
      paintImmProgress(slide, v);
    };
    feed.addEventListener('pointerdown', function (ev) {
      const t = ev.target && ev.target.closest ? ev.target.closest('.vd-immprog') : null;
      if (!t) return;
      dragProg = t;
      try { t.setPointerCapture(ev.pointerId); } catch (e) {}
      seekAt(ev, t);
      ev.preventDefault();
    });
    feed.addEventListener('pointermove', function (ev) { if (dragProg) seekAt(ev, dragProg); });
    const endDrag = function () { dragProg = null; };
    feed.addEventListener('pointerup', endDrag);
    feed.addEventListener('pointercancel', endDrag);
    /* 点画面空白处：清屏 / 恢复界面（只显示视频，再点恢复；播放暂停走底部控制条按钮） */
    feed.addEventListener('click', function (ev) {
      if (ST.imm !== imm) return;
      if (ev.target && ev.target.closest && ev.target.closest('[data-vd-go],[data-vd-act],.vd-immprog')) return;
      const slide = ev.target && ev.target.closest ? ev.target.closest('.vd-slide') : null;
      if (!slide) return;
      if (Number(slide.getAttribute('data-vd-slide')) !== imm.active) return;
      imm.clean = !imm.clean;
      paintImmClean(imm);
    });

    const onActive = function (idx) {
      if (ST.imm !== imm) return;
      if (idx !== imm.active) activateSlide(feed, idx, token);
    };
    if (typeof IntersectionObserver !== 'undefined') {
      imm.io = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting && en.intersectionRatio >= 0.55) {
            onActive(Number(en.target.getAttribute('data-vd-slide')));
          }
        });
      }, { root: feed, threshold: [0, 0.55, 1] });
      feed.querySelectorAll('.vd-slide').forEach(function (s) { imm.io.observe(s); });
    } else {
      activateSlide(feed, 0, token);
    }
    /* 滚动兜底（无 IO 时切屏）+ 翻页：接近末尾 2 屏时带 cursor 取下一页 */
    let raf = 0;
    feed.addEventListener('scroll', function () {
      if (ST.imm !== imm || raf) return;
      raf = requestAnimationFrame(function () {
        raf = 0;
        if (ST.imm !== imm) return;
        const h = feed.clientHeight || 1;
        const idx = Math.min(imm.items.length - 1, Math.max(0, Math.round(feed.scrollTop / h)));
        if (!imm.io) onActive(idx);
        if (imm.cursor && !imm.loading && idx >= imm.items.length - 2) loadImmMore(imm, token);
      });
    }, { passive: true });
    /* 兜底：首屏 IO 在部分环境不回调时启动第 1 屏 */
    setTimeout(function () {
      if (ST.imm === imm && imm.active < 0) activateSlide(feed, 0, token);
    }, 350);
  }

  async function renderDetail(box, route, token) {
    box.innerHTML = shell(msgBox('正在加载…', '读取详情'));
    try {
      const d = await FM.video.detail(route.mode, route.id);
      if (token !== ST.token) return;
      const card = (d && d.card) || {};
      const routes = (d && d.routes) || [];
      const route0 = routes[0] || { id: '', episodes: [] };
      const eps = route0.episodes || [];
      const cover = FM.video.imageUrl(card.cover);
      const epHtml = eps.length
        ? '<div class="vd-eps">' + eps.map(function (ep, i) {
            const idx = ep.index != null ? ep.index : i;
            return '<button type="button" class="vd-ep" data-vd-ep="' + esc(route.mode) + '|' + esc(route.id) + '|' + idx + '|' + esc(route0.id || '') + '">' +
              '<span>' + esc(ep.title || ('第 ' + (i + 1) + ' 集')) + '</span>' +
              (ep.durationSec ? '<em>' + esc(fmtDur(ep.durationSec)) + '</em>' : '') +
            '</button>';
          }).join('') + '</div>'
        : '';
      const firstIdx = eps.length ? (eps[0].index != null ? eps[0].index : 0) : 0;
      const playBtn = '<div class="vd-actions"><button type="button" class="vd-btn primary" data-vd-ep="' + esc(route.mode) + '|' + esc(route.id) + '|' + firstIdx + '|' + esc(route0.id || '') + '">播放' + (card.totalEpisodes > 1 ? '第 1 集' : '') + '</button></div>';
      const metaHtml = [card.subtitle, card.author].filter(Boolean).map(esc).join(' · ') +
        (card.score ? (card.subtitle || card.author ? ' · ' : '') + '<span class="vd-score">★ ' + esc(card.score) + '</span>' : '');
      box.innerHTML = shell(
        '<div class="vd-toolbar"><button type="button" class="vd-back" data-vd-back="1">返回</button></div>' +
        '<div class="vd-detail">' +
          (cover ? '<div class="vd-detail-cover"><img alt="" src="' + esc(cover) + '"></div>' : '') +
          '<div class="vd-detail-main">' +
            '<h2>' + esc(card.title || '') + '</h2>' +
            (metaHtml ? '<div class="vd-meta">' + metaHtml + '</div>' : '') +
            (d.description ? '<p class="vd-desc">' + esc(d.description) + '</p>' : '') +
            playBtn +
          '</div>' +
        '</div>' + epHtml
      );
    } catch (e) {
      if (token !== ST.token) return;
      box.innerHTML = shell(msgBox('加载失败', (e && e.message) || '详情读取失败',
        '<div class="vd-actions"><button type="button" class="vd-btn" data-vd-back="1">返回</button></div>'));
    }
  }

  function progressBody(session, video, finished, card) {
    const dur = isFinite(video.duration) ? video.duration : (session.durationSec || 0);
    const body = {
      mode: session.source, id: session.id, sessionId: session.sessionId,
      positionSec: Math.max(0, Math.floor(video.currentTime || 0)), durationSec: Math.max(0, Math.floor(dur || 0)),
      episodeIndex: session.currentEpisodeIndex || 0, ref: 0,
      finished: !!finished, flush: !!finished
    };
    if (card) body.card = card;
    return body;
  }

  function mountStream(video, session, streamUrl, onFatal) {
    const isHls = session.streamType === 'hls' || /\.m3u8(\?|$)/i.test(streamUrl);
    if (ST.hls) { try { ST.hls.destroy(); } catch (e) {} ST.hls = null; }
    try { video.removeAttribute('src'); } catch (e) {}
    if (!isHls) { video.src = streamUrl; return; }
    const Hls = window.Hls;
    if (Hls && Hls.isSupported() && !video.canPlayType('application/vnd.apple.mpegurl')) {
      const hls = new Hls({ enableWorker: false });
      ST.hls = hls;
      hls.on(Hls.Events.ERROR, function (ev, data) {
        if (data && data.fatal) {
          try { hls.destroy(); } catch (e) {}
          if (ST.hls === hls) ST.hls = null;
          if (typeof onFatal === 'function') onFatal();
        }
      });
      hls.loadSource(streamUrl);
      hls.attachMedia(video);
    } else {
      video.src = streamUrl;
    }
  }



  /* 从频道页 / 详情 / 继续观看点进播放器或详情时记下来源 hash：
     播放器返回回来源频道页或详情；详情返回回来源频道页。
     只在来源不是同类页时记一次，避免站内来回点时把来源覆盖成自己。 */
  function rememberPageSource(target) {
    const t = String(target || '');
    const cur = String(location.hash || '');
    if (/\/m\/[^/]+\/p\//.test(t)) {
      if (!/\/m\/[^/]+\/p\//.test(cur)) playFromHash = cur;
    } else if (/\/m\/[^/]+\/d\//.test(t)) {
      if (/^#\/video\/online\/m\/[^/]+\/c\//.test(cur)) detailFromHash = cur;
    }
  }
  /* 红果播放器按钮：菜单 / 抽屉 / 锁屏 / 横屏 / 弹幕 等 */
  function handleCinAct(act, el, page) {
    const cin = ST.cin;
    if (!cin) return;
    if (act === 'cinBack') { go(cinBackHash(cin)); return; }
    if (act === 'cinPlay') { cinTogglePlay(cin); return; }
    if (act === 'cinRetry') { cinRetry(cin); return; }
    if (act === 'cinLock') { cinSetLocked(cin, !cin.locked); return; }
    if (act === 'cinLand') { cinToggleLand(cin); return; }
    if (act === 'cinPip') { cinTogglePip(cin); return; }
    if (act === 'cinShare') { cinShare(cin); return; }
    if (act === 'cinCollect') { cinCollect(cin); return; }
    if (act === 'cinComments') {
      const s = ST.session || cin.session;
      const n = Number((s && s.actions && s.actions.commentCount) || 0);
      cinToast(n > 0 ? ('评论 ' + compactCount(n) + ' 条 · 暂未开放') : '评论功能暂未开放');
      return;
    }
    if (act === 'cinDm') { cinToggleDm(cin); return; }
    if (act === 'cinSettings') { cinOpenSheetKind(cin, 'settings'); return; }
    if (act === 'cinRot') { cinOpenSheetKind(cin, 'rot'); return; }
    if (act === 'cinQuality') { cinOpenQuality(cin); return; }
    if (act === 'cinRate') { cinOpenRate(cin); return; }
    if (act === 'cinEpList') { cinOpenSheetKind(cin, 'eps'); return; }
    if (act === 'cinDetail') {
      cinCloseSheet(cin);
      const mode = cin.mode || 'hongguo';
      /* 详情页的返回落点沿用播放器来源（打开短剧的频道页），不退回默认频道或影视频道首页 */
      detailFromHash = channelHashOf(mode, playFromHash) || channelHashOf(mode, detailFromHash) || hgChannelHash(mode);
      go(HOME + '/m/' + encodeURIComponent(mode) + '/d/' + encodeURIComponent(cin.id));
      return;
    }
    if (act === 'cinCloseMenu') { cinCloseMenu(cin); return; }
    if (act === 'cinCloseSheet') { cinCloseSheet(cin); return; }
    if (act === 'cinOpt') {
      const menu = cin.menu;
      if (!menu) return;
      const i = Number(el.getAttribute('data-vd-i'));
      const pick = menu.pick;
      cinCloseMenu(cin);
      if (typeof pick === 'function') pick(i);
      return;
    }
    if (act === 'cinEp') {
      const idx = Number(el.getAttribute('data-vd-idx'));
      if (isFinite(idx)) cinPlayEp(cin, idx);
      return;
    }
    if (act === 'cinRotPick') {
      cin.rot = Number(el.getAttribute('data-vd-rot')) || 0;
      cinApplyRot(cin);
      cinRefreshSheet(cin);
      return;
    }
    if (act === 'cinMirPick') {
      cin.mirror = el.getAttribute('data-vd-mir') === '1';
      cinApplyRot(cin);
      cinRefreshSheet(cin);
      return;
    }
    if (act === 'cinFit') {
      const f = el.getAttribute('data-vd-fit');
      cin.fit = f === 'cover' ? 'cover' : 'contain';
      cin.root.classList.toggle('fit-cover', cin.fit === 'cover');
      cinRefreshSheet(cin);
      return;
    }
    if (act === 'cinAuto') {
      cin.autoNext = el.getAttribute('data-vd-on') === '1';
      cinRefreshSheet(cin);
      return;
    }
  }

  /* ── 红果全屏播放器（#/video/online/m/hongguo/p/<id>/<ep>[/<route>]）──────────
   * 点红果任意剧集卡直达本页，不再经过详情（详情仅作为「选集 → 详情」的可选入口）。
   * 全屏铺满的常暗播放器（视觉基准 plan/video-online-play-landscape.png）：
   * 顶栏 返回/方向/PiP/横屏，右侧操作栏 追剧/评论/选集/分享，左下标题 + 元信息，
   * 细进度条 + 时间，底部控制条（播放暂停/锁屏/弹幕/设置/清晰度/倍速/第 N/M 集）。
   * 换集 / 换清晰度在同一实例内重取会话（不重建页面、不丢全屏）；进度上报沿用
   * 「report 绑定本次 video + session」约定；HEVC 走转码兜底。 */
  const CIN_RATES = [0.75, 1, 1.25, 1.5, 2];
  function compactCount(n) {
    n = Number(n) || 0;
    if (n >= 100000000) return (n / 100000000).toFixed(1).replace(/\.0$/, '') + '亿';
    if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, '') + '万';
    return String(n);
  }
  function cinToast(msg) { if (FM.ui && FM.ui.toast) { try { FM.ui.toast(msg); } catch (e) {} } }
  /* 某平台最近一次的频道页 hash：当前频道壳 → 上次浏览记录 → 默认频道 */
  function hgChannelHash(mode) {
    const m = mode || 'hongguo';
    let ch = '';
    if (ST.hg && ST.hg.mode === m && ST.hg.channel) ch = ST.hg.channel;
    if (!ch) ch = readHgChannel(m);
    if (!ch) ch = PREFERRED[m] || 'recommend';
    return HOME + '/m/' + encodeURIComponent(m) + '/c/' + encodeURIComponent(ch);
  }
  /* 来源频道页校验：只认同模式的 /c/<频道>，避免把别的平台页面当返回目标 */
  function channelHashOf(mode, h) {
    const s = String(h || '');
    const mm = s.match(/^#\/video\/online\/m\/([^/]+)\/c\//);
    if (!mm) return '';
    let m = '';
    try { m = decodeURIComponent(mm[1]); } catch (e) { m = mm[1]; }
    return m === (mode || 'hongguo') ? s : '';
  }
  /* 播放器返回目标：进入前的频道页 / 详情；深链或刷新没有来源时回最近浏览的频道页 */
  function cinBackHash(cin) {
    const mode = (cin && cin.mode) || 'hongguo';
    const from = String(playFromHash || '');
    if (from && /^#\/video\/online\/m\/[^/]+\/(c|d)\//.test(from)) return from;
    return hgChannelHash(mode);
  }
  /* 详情返回目标：进入详情前的频道页；没有来源时回最近浏览的频道页（不落影视频道首页） */
  function detailBackHash(route) {
    const mode = (route && route.mode) || 'hongguo';
    return channelHashOf(mode, detailFromHash) || hgChannelHash(mode);
  }
  function cinHtml() {
    return '<div class="vd-cin" data-vd-cin="1">' +
      '<div class="vd-cin-rotwrap"><video class="vd-cin-video" playsinline webkit-playsinline preload="metadata" poster="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"></video></div>' +
      '<div class="vd-cin-dm" aria-hidden="true"></div>' +
      '<div class="vd-cin-load" hidden><em>加载中…</em></div>' +
      '<button type="button" class="vd-cin-bigplay" data-vd-act="cinPlay" hidden aria-label="播放">' + IC.play + '</button>' +
      '<div class="vd-cin-err" hidden><p class="vd-cin-errtx"></p><div class="vd-cin-erra">' +
        '<button type="button" data-vd-act="cinRetry">重试</button>' +
        '<button type="button" data-vd-act="cinBack">返回</button></div></div>' +
      '<div class="vd-cin-chrome">' +
        '<header class="vd-cin-top">' +
          '<button type="button" class="vd-cin-pill vd-cin-back" data-vd-act="cinBack" aria-label="返回">' + IC.back + '<span>返回</span></button>' +
          '<span class="vd-cin-sp"></span>' +
          '<button type="button" class="vd-cin-pill" data-vd-act="cinRot" aria-label="画面方向">方向</button>' +
          '<button type="button" class="vd-cin-pill vd-cin-pip" data-vd-act="cinPip" aria-label="画中画">' + IC.pip + '</button>' +
          '<button type="button" class="vd-cin-pill vd-cin-land" data-vd-act="cinLand" aria-label="横屏">横屏</button>' +
        '</header>' +
        '<div class="vd-cin-rail">' +
          '<button type="button" class="vd-cin-rbtn" data-vd-act="cinCollect" aria-pressed="false" aria-label="追剧"><span class="vd-cin-ric fill">' + IC.heart + '</span><em class="tnum" data-vd-cin="favcount">追剧</em></button>' +
          '<button type="button" class="vd-cin-rbtn" data-vd-act="cinComments" aria-label="评论"><span class="vd-cin-ric fill">' + IC.comment + '</span><em class="tnum" data-vd-cin="cmtcount">评论</em></button>' +
          '<button type="button" class="vd-cin-rbtn" data-vd-act="cinEpList" data-vd-cin="railep" aria-label="选集"><span class="vd-cin-ric">' + IC.list + '</span><em>选集</em></button>' +
          '<button type="button" class="vd-cin-rbtn" data-vd-act="cinShare" aria-label="分享"><span class="vd-cin-ric">' + IC.share + '</span><em>分享</em></button>' +
        '</div>' +
        '<div class="vd-cin-cap">' +
          '<h1><button type="button" class="vd-cin-title" data-vd-act="cinEpList" data-vd-cin="title"></button></h1>' +
          '<div class="vd-cin-meta tnum"></div>' +
        '</div>' +
        '<div class="vd-cin-foot"><div class="vd-cin-footin">' +
          '<div class="vd-cin-timerow"><span class="vd-cin-time tnum">00:00 / 00:00</span></div>' +
          '<div class="vd-cin-prog" aria-label="播放进度"><div class="vd-cin-track"><span class="vd-cin-played"></span><span class="vd-cin-dot"></span></div></div>' +
          '<div class="vd-cin-bar">' +
            '<button type="button" class="vd-cin-b" data-vd-act="cinPlay" aria-label="播放/暂停"><span class="ic-pause">' + IC.pause + '</span><span class="ic-play">' + IC.play + '</span></button>' +
            '<button type="button" class="vd-cin-b" data-vd-act="cinLock" aria-label="锁定屏幕">' + IC.lock + '</button>' +
            '<span class="vd-cin-sp"></span>' +
            '<button type="button" class="vd-cin-b vd-cin-dmb" data-vd-act="cinDm" aria-label="弹幕" aria-pressed="false" hidden><em>弹</em></button>' +
            '<button type="button" class="vd-cin-b" data-vd-act="cinSettings" aria-label="播放设置">' + IC.gear + '</button>' +
            '<button type="button" class="vd-cin-b vd-cin-qb" data-vd-act="cinQuality" aria-label="清晰度" hidden><em data-vd-cin="q"></em></button>' +
            '<button type="button" class="vd-cin-b" data-vd-act="cinRate" aria-label="倍速"><em data-vd-cin="rate">倍速</em></button>' +
            '<button type="button" class="vd-cin-b vd-cin-epb" data-vd-act="cinEpList" aria-label="选集" hidden><em data-vd-cin="ep"></em></button>' +
          '</div>' +
        '</div></div>' +
      '</div>' +
      '<button type="button" class="vd-cin-unlock" data-vd-act="cinLock" hidden aria-label="解锁屏幕">' + IC.lock + '<span>已锁定 · 点击解锁</span></button>' +
      '<div class="vd-cin-layer"></div>' +
    '</div>';
  }
  function cinCurEpId(cin) {
    const eps = (cin && cin.episodes) || [];
    const ep = eps[cin ? cin.curEp : 0];
    return ep && ep.id ? String(ep.id) : '';
  }
  function cinQualityLabel(cin) {
    const s = ST.session || (cin && cin.session);
    const qs = (s && s.qualities) || [];
    const q = qs.find(function (x) { return x && x.id === cin.quality; }) || qs.find(function (x) { return x && x.active; }) || qs[0];
    if (!q) return '';
    const lab = String(q.label || q.id || '').trim();
    const tail = lab.split('·').pop().trim();
    return tail.replace(/(\d)p$/i, '$1P');
  }
  function cinCard(cin, session) {
    const eps = cin.episodes || [];
    const ep = eps[cin.curEp];
    const v = cin.video;
    return {
      source: session.source || cin.mode, id: session.id || cin.id,
      title: session.title || '', author: session.author || '', authorId: session.authorId || '',
      cover: session.cover || '', subtitle: session.subtitle || '', episode: cin.curEp + 1,
      totalEpisodes: eps.length || 1,
      durationSec: (v && isFinite(v.duration) && v.duration > 0) ? Math.floor(v.duration) : (Number(session.durationSec) || 0),
      progressSec: Math.floor((v && v.currentTime) || 0),
      isVertical: !!session.isVertical,
      episodeId: ep && ep.id ? String(ep.id) : ''
    };
  }
  function cinPaint(cin) {
    if (!cin || ST.cin !== cin) return;
    const root = cin.root, v = cin.video;
    const active = !!(ST.video === v && ST.session);
    const playing = !!(active && !v.paused && !v.ended);
    root.classList.toggle('is-playing', playing);
    root.classList.toggle('is-err', !!cin.err);
    root.classList.toggle('is-loading', !!cin.loading && !playing);
    const ld = root.querySelector('.vd-cin-load');
    if (ld) { ld.hidden = !cin.loading; const em = ld.querySelector('em'); if (em) em.textContent = cin.loadText || '加载中…'; }
    const er = root.querySelector('.vd-cin-err');
    if (er) { er.hidden = !cin.err; const tx = er.querySelector('.vd-cin-errtx'); if (tx) tx.textContent = cin.err || ''; }
    const bp = root.querySelector('.vd-cin-bigplay');
    if (bp) bp.hidden = !(active && !cin.err && !cin.loading && v.paused && !v.ended && v.readyState >= 1);
    root.classList.toggle('is-locked', !!cin.locked);
    const lockB = root.querySelector('.vd-cin-unlock');
    if (lockB) lockB.hidden = !cin.locked;
    const rateEm = root.querySelector('[data-vd-cin="rate"]');
    if (rateEm) rateEm.textContent = immRateLabel(cin.rate);
  }
  function cinPaintLand(cin) {
    if (!cin || ST.cin !== cin) return;
    const btn = cin.root.querySelector('.vd-cin-land');
    if (!btn) return;
    const on = FM.android ? !!FM.android.fullscreenOn : !!document.fullscreenElement;
    btn.textContent = on ? '竖屏' : '横屏';
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  function cinApplyRot(cin) {
    if (!cin || !cin.wrap) return;
    const w = cin.root.clientWidth || window.innerWidth || 1;
    const h = cin.root.clientHeight || window.innerHeight || 1;
    const swap = cin.rot === 90 || cin.rot === 270;
    cin.wrap.style.width = (swap ? h : w) + 'px';
    cin.wrap.style.height = (swap ? w : h) + 'px';
    cin.wrap.style.transform = 'translate(-50%, -50%) rotate(' + (Number(cin.rot) || 0) + 'deg) scaleX(' + (cin.mirror ? -1 : 1) + ')';
  }
  function cinPaintTime(cin, v, at, dur) {
    if (!cin || !v) return;
    const s = ST.session;
    const d = isFinite(dur) ? Number(dur) : (isFinite(v.duration) ? v.duration : ((s && s.durationSec) || 0));
    const t = typeof at === 'number' ? at : (v.currentTime || 0);
    const r = d > 0 ? Math.min(1, Math.max(0, t / d)) : 0;
    const played = cin.root.querySelector('.vd-cin-played');
    const dot = cin.root.querySelector('.vd-cin-dot');
    if (played) played.style.width = (r * 100) + '%';
    if (dot) dot.style.left = (r * 100) + '%';
    const tm = cin.root.querySelector('.vd-cin-time');
    if (tm) tm.textContent = fmtClock(t) + ' / ' + fmtClock(d);
  }
  function cinPaintActions(cin, s) {
    if (!cin || !s) return;
    const a = s.actions || {};
    const root = cin.root;
    const favBtn = root.querySelector('[data-vd-act="cinCollect"]');
    const favEm = root.querySelector('[data-vd-cin="favcount"]');
    if (favBtn) {
      favBtn.hidden = !a.canCollect && !(a.favoriteCount > 0);
      favBtn.classList.toggle('on', !!a.collected);
      favBtn.setAttribute('aria-pressed', a.collected ? 'true' : 'false');
      favBtn.setAttribute('aria-label', a.collected ? '取消追剧' : '追剧');
    }
    if (favEm) favEm.textContent = (a.favoriteCount > 0) ? compactCount(a.favoriteCount) : (a.collected ? '已追' : '追剧');
    const cmtEm = root.querySelector('[data-vd-cin="cmtcount"]');
    if (cmtEm) cmtEm.textContent = (a.commentCount > 0) ? compactCount(a.commentCount) : '评论';
  }
  function cinPaintSession(cin) {
    const s = ST.session;
    if (!cin || !s) return;
    const root = cin.root;
    const eps = cin.episodes || [];
    const total = eps.length;
    const titleEl = root.querySelector('[data-vd-cin="title"]');
    if (titleEl) titleEl.innerHTML = '<span>' + esc(s.title || '') + '</span>' + (total > 1 ? IC.chevR : '');
    const bits = [];
    if (s.subtitle) bits.push(String(s.subtitle));
    else if (total > 1) bits.push('第 ' + (cin.curEp + 1) + '/' + total + ' 集');
    const dram = s.drama || {};
    if (dram.score) bits.push(String(dram.score));
    if (s.author) bits.push(String(s.author));
    if (cin.trNote) bits.push(cin.trNote);
    const metaEl = root.querySelector('.vd-cin-meta');
    if (metaEl) metaEl.textContent = bits.join(' · ');
    const epb = root.querySelector('.vd-cin-epb');
    if (epb) { epb.hidden = !(total > 1); const em = epb.querySelector('[data-vd-cin="ep"]'); if (em) em.textContent = '第 ' + (cin.curEp + 1) + ' / ' + total + ' 集'; }
    const railEp = root.querySelector('[data-vd-cin="railep"]');
    if (railEp) railEp.style.display = total > 1 ? '' : 'none';
    const qb = root.querySelector('.vd-cin-qb');
    if (qb) { const ql = cinQualityLabel(cin); qb.hidden = !ql; const em = qb.querySelector('[data-vd-cin="q"]'); if (em) em.textContent = ql; }
    const dmb = root.querySelector('.vd-cin-dmb');
    if (dmb) {
      const on = !!(s.danmaku && s.danmaku.supported);
      dmb.hidden = !on;
      if (!on) cin.dmOn = false;
      dmb.classList.toggle('on', !!cin.dmOn);
      dmb.setAttribute('aria-pressed', cin.dmOn ? 'true' : 'false');
    }
    const live = !!s.isLive;
    const tr = root.querySelector('.vd-cin-timerow');
    if (tr) tr.hidden = live;
    const pr = root.querySelector('.vd-cin-prog');
    if (pr) pr.hidden = live;
    root.classList.toggle('fit-cover', cin.fit === 'cover');
    cinPaintActions(cin, s);
    cinApplyRot(cin);
    cinPaintLand(cin);
    cinPaint(cin);
    cinPaintTime(cin, cin.video);
  }
  function cinShowChrome(cin) {
    if (!cin) return;
    if (cin.pokeTimer) { clearTimeout(cin.pokeTimer); cin.pokeTimer = 0; }
    cin.clean = false;
    cin.root.classList.remove('ui-off');
  }
  function cinPoke(cin) {
    if (!cin || ST.cin !== cin || cin.locked) return;
    cinShowChrome(cin);
    cinPaintLand(cin);
    if (cin.sheet || cin.menu || cin.loading || cin.err) return;
    const v = ST.video;
    if (!v || v.paused || v.ended) return;
    if (cin.pokeTimer) clearTimeout(cin.pokeTimer);
    cin.pokeTimer = setTimeout(function () {
      cin.pokeTimer = 0;
      if (ST.cin !== cin || cin.locked || cin.sheet || cin.menu) return;
      const vv = ST.video;
      if (vv && !vv.paused && !vv.ended) cin.root.classList.add('ui-off');
    }, 4000);
  }
  function cinSetLoading(cin, on, text) {
    if (!cin) return;
    cin.loadText = text || '加载中…';
    if (!!cin.loading === !!on) { if (on) cinPaint(cin); return; }
    cin.loading = !!on;
    cinPaint(cin);
  }
  function cinFail(cin, msg) {
    if (!cin || ST.cin !== cin) return;
    cin.loading = false;
    cin.err = msg || '播放失败';
    cinPaint(cin);
    cinShowChrome(cin);
  }
  function cinCloseMenu(cin) {
    if (!cin || !cin.menu) return;
    const m = cin.menu;
    cin.menu = null;
    if (m.el && m.el.parentNode) m.el.parentNode.removeChild(m.el);
    cinPoke(cin);
  }
  function cinOpenMenu(cin, title, items, onPick) {
    if (!cin) return;
    cinCloseSheet(cin);
    cinCloseMenu(cin);
    const wrap = document.createElement('div');
    wrap.className = 'vd-cin-menus';
    wrap.innerHTML = '<div class="vd-cin-menudim" data-vd-act="cinCloseMenu"></div>' +
      '<div class="vd-cin-menu" role="menu" aria-label="' + esc(title) + '">' +
        '<div class="vd-cin-mtitle">' + esc(title) + '</div>' +
        (items || []).map(function (it, i) {
          return '<button type="button" class="vd-cin-mi' + (it.on ? ' on' : '') + '" role="menuitemradio" aria-checked="' + (it.on ? 'true' : 'false') + '" data-vd-act="cinOpt" data-vd-i="' + i + '">' + esc(it.label) + '</button>';
        }).join('') +
      '</div>';
    cin.layer.appendChild(wrap);
    cin.menu = { el: wrap, pick: onPick || function () {} };
    cinShowChrome(cin);
  }
  function cinCloseSheet(cin) {
    if (!cin || !cin.sheet) return;
    const s = cin.sheet;
    cin.sheet = null;
    if (s.el && s.el.parentNode) s.el.parentNode.removeChild(s.el);
    cinPoke(cin);
  }
  function cinSheetBody(cin, kind) {
    if (kind === 'eps') {
      const eps = cin.episodes || [];
      if (!eps.length) return '<p class="vd-cin-snote">本剧只有 1 集</p>';
      return '<div class="vd-cin-epgrid">' + eps.map(function (ep, i) {
        return '<button type="button" class="vd-cin-epi' + (i === cin.curEp ? ' on' : '') + '" data-vd-act="cinEp" data-vd-idx="' + i + '"' +
          (ep && ep.title ? ' title="' + esc(ep.title) + '"' : '') + '>' + (i + 1) + '</button>';
      }).join('') + '</div>';
    }
    if (kind === 'rot') {
      const rots = [[0, '默认方向'], [90, '顺时针 90°'], [180, '旋转 180°'], [270, '逆时针 90°']];
      return '<div class="vd-cin-sect">旋转画面</div><div class="vd-cin-chips">' + rots.map(function (r) {
        return '<button type="button" class="vd-cin-chip' + (Number(cin.rot) === r[0] ? ' on' : '') + '" data-vd-act="cinRotPick" data-vd-rot="' + r[0] + '">' + r[1] + '</button>';
      }).join('') + '</div>' +
      '<div class="vd-cin-sect">镜像</div><div class="vd-cin-chips">' + [[0, '不镜像'], [1, '水平镜像']].map(function (m) {
        return '<button type="button" class="vd-cin-chip' + ((cin.mirror ? 1 : 0) === m[0] ? ' on' : '') + '" data-vd-act="cinMirPick" data-vd-mir="' + m[0] + '">' + m[1] + '</button>';
      }).join('') + '</div>';
    }
    if (kind === 'settings') {
      return '<div class="vd-cin-sect">画面缩放</div><div class="vd-cin-chips">' +
        [['contain', '适应画面'], ['cover', '铺满裁切']].map(function (f) {
          return '<button type="button" class="vd-cin-chip' + (cin.fit === f[0] ? ' on' : '') + '" data-vd-act="cinFit" data-vd-fit="' + f[0] + '">' + f[1] + '</button>';
        }).join('') + '</div>' +
        '<div class="vd-cin-sect">自动连播下一集</div><div class="vd-cin-chips">' +
        [[1, '开'], [0, '关']].map(function (o) {
          return '<button type="button" class="vd-cin-chip' + ((cin.autoNext ? 1 : 0) === o[0] ? ' on' : '') + '" data-vd-act="cinAuto" data-vd-on="' + o[0] + '">' + o[1] + '</button>';
        }).join('') + '</div>' +
        (cin.trNote ? '<p class="vd-cin-snote">' + esc(cin.trNote) + '</p>' : '');
    }
    return '';
  }
  function cinRefreshSheet(cin) {
    if (!cin || !cin.sheet) return;
    const b = cin.sheet.el.querySelector('.vd-cin-sbody');
    if (b && cin.sheet.kind !== 'eps') b.innerHTML = cinSheetBody(cin, cin.sheet.kind);
  }
  function cinOpenSheetKind(cin, kind) {
    if (!cin) return;
    cinCloseMenu(cin);
    cinCloseSheet(cin);
    const titles = { eps: '选集 · 共 ' + ((cin.episodes || []).length || 1) + ' 集', rot: '画面方向', settings: '播放设置' };
    const wrap = document.createElement('div');
    wrap.className = 'vd-cin-sheetwrap';
    wrap.innerHTML = '<div class="vd-cin-sheetdim" data-vd-act="cinCloseSheet"></div>' +
      '<div class="vd-cin-sheet" role="dialog" aria-modal="true" aria-label="' + esc(titles[kind] || '') + '">' +
        '<div class="vd-cin-sgrab"></div>' +
        '<div class="vd-cin-shead"><h2>' + esc(titles[kind] || '') + '</h2>' +
          (kind === 'eps' ? '<button type="button" class="vd-cin-sbtn" data-vd-act="cinDetail">详情</button>' : '') +
          '<button type="button" class="vd-cin-sclose" data-vd-act="cinCloseSheet" aria-label="关闭">' + IC.close + '</button></div>' +
        '<div class="vd-cin-sbody">' + cinSheetBody(cin, kind) + '</div>' +
      '</div>';
    cin.layer.appendChild(wrap);
    cin.sheet = { el: wrap, kind: kind };
    cinShowChrome(cin);
    if (kind === 'eps') {
      const b = wrap.querySelector('.vd-cin-sbody');
      const curEl = wrap.querySelector('.vd-cin-epi.on');
      if (b && curEl) {
        /* offsetTop 相对 .vd-cin-sheet（含头部），减掉 body 自身偏移才是列表内位置；长列表开头不偏行 */
        const top = curEl.offsetTop - (b.offsetTop || 0);
        b.scrollTop = Math.max(0, top - b.clientHeight / 2);
      }
    }
  }
  function cinOpenQuality(cin) {
    const s = ST.session || cin.session;
    const qs = (s && s.qualities) || [];
    if (!qs.length) return;
    const items = qs.map(function (q) { return { label: String(q.label || q.id || ''), on: q.id === cin.quality }; });
    cinOpenMenu(cin, '清晰度', items, function (i) {
      const q = qs[i];
      if (!q || q.id === cin.quality) return;
      const v = ST.video;
      const at = (v && isFinite(v.duration) && v.duration > 0) ? v.currentTime : 0;
      cinLoad(cin, { episodeIndex: cin.curEp, episodeId: cinCurEpId(cin), quality: q.id, resumeAt: at });
    });
  }
  function cinOpenRate(cin) {
    const items = CIN_RATES.map(function (r) { return { label: r === 1 ? '1× · 原速' : (r + '×'), on: Math.abs((Number(cin.rate) || 1) - r) < 0.001 }; });
    cinOpenMenu(cin, '倍速', items, function (i) {
      const r = CIN_RATES[i];
      if (!r) return;
      cin.rate = r;
      if (ST.video) { try { ST.video.playbackRate = r; } catch (e) {} }
      cinPaint(cin);
      cinPoke(cin);
    });
  }
  function cinTogglePlay(cin) {
    if (!cin || ST.cin !== cin) return;
    if (cin.err) { cinRetry(cin); return; }
    const v = ST.video === cin.video ? cin.video : null;
    if (!v) {
      if (!cin.loading) cinLoad(cin, { episodeIndex: cin.curEp, episodeId: cinCurEpId(cin), quality: cin.quality || '' });
      return;
    }
    if (v.paused) {
      try { const p = v.play(); if (p && p.catch) p.catch(function () {}); } catch (e) {}
    } else v.pause();
  }
  function cinSetLocked(cin, on) {
    if (!cin) return;
    cin.locked = !!on;
    if (cin.locked) { cinCloseMenu(cin); cinCloseSheet(cin); }
    cinPaint(cin);
    if (!cin.locked) cinPoke(cin);
  }
  /* 横向短剧判定：能拿到视频实际宽高时以画面为准，否则用 session 的 isVertical / aspectRatio */
  function cinIsHorizontal(cin, s) {
    const v = cin && cin.video;
    if (v && v.videoWidth > 0 && v.videoHeight > 0) return v.videoWidth > v.videoHeight;
    if (!s) return false;
    if (typeof s.isVertical === 'boolean') return !s.isVertical;
    const ar = Number(s.aspectRatio);
    if (isFinite(ar) && ar > 0) return ar > 1.05;
    return false;
  }
  /* 自动进入横屏：安卓壳走原生全屏（壳里锁横屏+隐藏系统栏）；浏览器尝试全屏+锁屏方向，
     无用户手势被拒时静默保持竖屏（不弹提示，用户仍可手动点「横屏」） */
  function cinEnterLandscape(cin) {
    if (!cin || ST.cin !== cin) return;
    if (FM.android) {
      if (!FM.android.fullscreenOn) {
        cin.fsOn = true;
        try { FM.android.fullscreen(true); } catch (e) {}
      }
      cinPaintLand(cin);
      cinApplyRot(cin);
      /* 原生旋转到横屏后 WebView 视口尺寸延后稳定，补算一次画面容器尺寸 */
      setTimeout(function () { if (ST.cin === cin) { cinApplyRot(cin); cinPaintLand(cin); } }, 350);
      return;
    }
    if (document.fullscreenElement) return;
    const el = cin.root;
    const req = el.requestFullscreen || el.webkitRequestFullscreen;
    if (!req) return;
    try {
      const p = req.call(el);
      if (p && p.then) {
        p.then(function () {
          if (ST.cin !== cin) return;
          try {
            if (screen.orientation && screen.orientation.lock) {
              const lp = screen.orientation.lock('landscape');
              if (lp && lp.catch) lp.catch(function () {});
            }
          } catch (e) {}
          cinPaintLand(cin);
          cinApplyRot(cin);
          setTimeout(function () { if (ST.cin === cin) { cinApplyRot(cin); cinPaintLand(cin); } }, 350);
        }, function () {});
      }
    } catch (e) {}
  }
  function cinMaybeAutoLand(cin) {
    if (!cin || cin.autoLand || ST.cin !== cin) return;
    const s = ST.session || cin.session;
    if (!cinIsHorizontal(cin, s)) return;
    cin.autoLand = true;
    cinEnterLandscape(cin);
  }
  function cinToggleLand(cin) {
    if (!cin) return;
    cin.autoLand = true;   /* 用户手动切过横竖屏后，不再按内容自动切 */
    if (FM.android) {
      const on = !FM.android.fullscreenOn;
      cin.fsOn = on;
      try { FM.android.fullscreen(on); } catch (e) {}
      cinPaintLand(cin);
      cinApplyRot(cin);
      cinPoke(cin);
      setTimeout(function () { if (ST.cin === cin) { cinApplyRot(cin); cinPaintLand(cin); } }, 350);
      return;
    }
    if (document.fullscreenElement) {
      try { const p = document.exitFullscreen(); if (p && p.catch) p.catch(function () {}); } catch (e) {}
      try { if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock(); } catch (e) {}
      return;
    }
    const el = cin.root;
    const req = el.requestFullscreen || el.webkitRequestFullscreen;
    if (!req) { cinToast('当前环境无法进入横屏'); return; }
    try {
      const p = req.call(el);
      if (p && p.then) {
        p.then(function () {
          if (ST.cin !== cin) return;
          try {
            if (screen.orientation && screen.orientation.lock) {
              const lp = screen.orientation.lock('landscape');
              if (lp && lp.catch) lp.catch(function () {});
            }
          } catch (e) {}
          cinPaintLand(cin);
          cinApplyRot(cin);
          setTimeout(function () { if (ST.cin === cin) { cinApplyRot(cin); cinPaintLand(cin); } }, 350);
        }, function () { cinToast('当前环境无法进入全屏'); });
      }
    } catch (e) { cinToast('当前环境无法进入全屏'); }
  }
  function cinTogglePip(cin) {
    const v = cin && cin.video;
    if (!v || v.readyState < 1 || (!v.requestPictureInPicture && !v.webkitSetPresentationMode)) { cinToast('当前设备暂不支持画中画'); return; }
    try {
      if (document.pictureInPictureElement) {
        const p = document.exitPictureInPicture();
        if (p && p.catch) p.catch(function () {});
        return;
      }
      if (v.webkitPresentationMode === 'picture-in-picture' && v.webkitSetPresentationMode) {
        v.webkitSetPresentationMode('inline');
        return;
      }
      if (v.requestPictureInPicture) {
        const p = v.requestPictureInPicture();
        if (p && p.catch) p.catch(function () { cinToast('当前设备暂不支持画中画'); });
      } else if (v.webkitSetPresentationMode) {
        v.webkitSetPresentationMode('picture-in-picture');
      } else cinToast('当前设备暂不支持画中画');
    } catch (e) { cinToast('当前设备暂不支持画中画'); }
  }
  function cinShare(cin) {
    if (!cin) return;
    const url = location.origin + location.pathname + '#' + HOME + '/m/' + encodeURIComponent(cin.mode) + '/p/' + encodeURIComponent(cin.id) + '/' + (cin.curEp || 0) +
      (cin.routeId && cin.routeId !== 'route-0' ? '/' + encodeURIComponent(cin.routeId) : '');
    const done = function () { cinToast('链接已复制'); };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(done, function () { cinToast(url); });
      } else cinToast(url);
    } catch (e) {}
  }
  function cinCollect(cin) {
    if (!cin) return;
    const s = ST.session || cin.session;
    if (!s) return;
    const a = s.actions || {};
    if (!a.canCollect) { cinToast('当前内容不支持追剧'); return; }
    if (cin.colBusy) return;
    cin.colBusy = true;
    const eps = cin.episodes || [];
    const ep = eps[cin.curEp];
    const id = (cin.mode === 'hongguo' && ep && ep.id) ? (String(s.id || cin.id) + ':' + ep.id) : String(s.id || cin.id);
    const next = !a.collected;
    FM.video.interact({ mode: cin.mode, id: id, authorId: s.authorId || '', action: 'collect', on: next }).then(function (r) {
      cin.colBusy = false;
      if (ST.cin !== cin) return;
      const on = (r && typeof r.collected === 'boolean') ? r.collected : next;
      a.collected = on;
      if (r && r.favoriteCount != null) a.favoriteCount = Number(r.favoriteCount) || 0;
      else if (on) a.favoriteCount = (Number(a.favoriteCount) || 0) + 1;
      else if (a.favoriteCount > 0) a.favoriteCount = Number(a.favoriteCount) - 1;
      cinPaintActions(cin, s);
      cinToast(on ? '已加入追剧' : '已取消追剧');
    }, function (e) {
      cin.colBusy = false;
      cinToast((e && e.message) || '操作失败');
    });
  }
  function cinDmClear(cin) {
    const layer = cin && cin.root && cin.root.querySelector('.vd-cin-dm');
    if (!layer) return;
    if (layer.children && layer.children.length) {
      for (let i = 0; i < layer.children.length; i++) {
        const c = layer.children[i];
        if (c && c._vdDmTimer) { try { clearTimeout(c._vdDmTimer); } catch (e) {} c._vdDmTimer = 0; }
      }
    }
    layer.innerHTML = '';
  }
  function cinDmEmit(cin, it) {
    const layer = cin.root.querySelector('.vd-cin-dm');
    if (!layer) return;
    /* 低端安卓 WebView：并发弹幕节点封顶 60，超出先摘掉最旧的，避免几十条动画同时跑 */
    while (layer.children && layer.children.length >= 60) {
      const first = layer.children[0];
      if (!first) break;
      if (first._vdDmTimer) { try { clearTimeout(first._vdDmTimer); } catch (e) {} first._vdDmTimer = 0; }
      if (first.parentNode) first.parentNode.removeChild(first); else break;
    }
    const el = document.createElement('span');
    el.className = 'vd-cin-dmi';
    el.textContent = it.text;
    const lane = (cin.dmN = ((cin.dmN || 0) + 1) % 6);
    el.style.top = (4 + lane * 11) + '%';
    if (/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(String(it.color || ''))) el.style.color = it.color;
    el.style.animationDuration = (7 + Math.random() * 2).toFixed(1) + 's';
    layer.appendChild(el);
    el._vdDmTimer = setTimeout(function () {
      el._vdDmTimer = 0;
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 9500);
  }
  function cinDmLoad(cin, seq) {
    if (!cin || !cin.dmOn || cin.dmLoading || cin.dmItems) return;
    const s = ST.session || cin.session;
    if (!s || !(s.danmaku && s.danmaku.supported) || !FM.video.danmaku) return;
    cin.dmLoading = true;
    /* 请求序号：换集/关弹幕会作废在途请求，旧回调不能清掉新请求的 loading，也不能晚到写回旧弹幕 */
    const req = (cin.dmReq = (cin.dmReq || 0) + 1);
    const ep = cin.curEp;
    FM.video.danmaku(cin.mode, cin.id, ep, 0).then(function (res) {
      if (cin.dmReq === req) cin.dmLoading = false;
      if (ST.cin !== cin || cin.seq !== seq || cin.curEp !== ep || cin.dmReq !== req) return;
      const items = ((res && res.items) || []).filter(function (x) { return x && typeof x.text === 'string' && isFinite(x.timeSec); });
      items.sort(function (a, b) { return a.timeSec - b.timeSec; });
      cin.dmItems = items;
      cin.dmIdx = 0;
      cin.dmLast = 0;
      const v = ST.video;
      const t = (v && v.currentTime) || 0;
      cin.dmLast = t;
      while (cin.dmIdx < items.length && items[cin.dmIdx].timeSec < t) cin.dmIdx++;
    }, function () { if (cin.dmReq === req) cin.dmLoading = false; });
  }
  function cinDmTick(cin, v) {
    if (!cin.dmOn || !cin.dmItems || !cin.dmItems.length) return;
    const t = v.currentTime || 0;
    const items = cin.dmItems;
    if (t + 0.5 < (cin.dmLast || 0)) {
      cin.dmLast = t;
      cin.dmIdx = 0;
      while (cin.dmIdx < items.length && items[cin.dmIdx].timeSec < t) cin.dmIdx++;
      cinDmClear(cin);
    }
    while (cin.dmIdx < items.length && items[cin.dmIdx].timeSec <= t) cinDmEmit(cin, items[cin.dmIdx++]);
    cin.dmLast = t;
  }
  function cinToggleDm(cin) {
    if (!cin) return;
    const s = ST.session || cin.session;
    if (!s || !(s.danmaku && s.danmaku.supported)) { cinToast('当前内容不支持弹幕'); return; }
    cin.dmOn = !cin.dmOn;
    const b = cin.root.querySelector('.vd-cin-dmb');
    if (b) { b.setAttribute('aria-pressed', cin.dmOn ? 'true' : 'false'); b.classList.toggle('on', cin.dmOn); }
    if (cin.dmOn) cinDmLoad(cin, cin.seq);
    else {
      cin.dmItems = null; cin.dmIdx = 0; cin.dmLast = 0;
      cin.dmLoading = false;
      cin.dmReq = (cin.dmReq || 0) + 1;
      cinDmClear(cin);
    }
  }
  function cinRetry(cin) {
    if (!cin) return;
    cin.err = '';
    cinSetLoading(cin, true, '加载中…');
    cinLoad(cin, { episodeIndex: cin.curEp, episodeId: cinCurEpId(cin), quality: cin.quality || '' });
  }
  function cinPlayEp(cin, idx) {
    const eps = (cin && cin.episodes) || [];
    if (!cin || idx < 0 || idx >= eps.length) return;
    const ep = eps[idx];
    cinCloseMenu(cin);
    cinCloseSheet(cin);
    /* 先记下目标集数：加载在途时连续滑动才能按最新集数前进/回退，而不是重复请求旧一集 */
    cin.curEp = idx;
    cinLoad(cin, { episodeIndex: idx, episodeId: ep && ep.id ? String(ep.id) : '', quality: cin.quality || '' });
  }
  function cinNextEp(cin) {
    if (!cin) return;
    const eps = cin.episodes || [];
    if (cin.curEp + 1 < eps.length) { cinPlayEp(cin, cin.curEp + 1); return; }
    const s = ST.session;
    const nx = s && s.nextCard;
    if (nx && nx.id && String(nx.id) !== String(cin.id)) {
      const ep = Math.max(0, (Number(nx.episode) || 1) - 1);
      const rid = nx.routeId ? ('/' + encodeURIComponent(String(nx.routeId))) : '';
      go(HOME + '/m/' + encodeURIComponent(cin.mode) + '/p/' + encodeURIComponent(nx.id) + '/' + ep + rid);
    }
  }
  function cinPrevEp(cin) {
    if (!cin) return;
    if (cin.curEp > 0) { cinPlayEp(cin, cin.curEp - 1); return; }
    cinToast('已经是第一集');
  }
  function cinLoad(cin, o) {
    if (!cin) return;
    const seq = ++cin.seq;
    const token = ST.token;
    const opts = o || {};
    cin.err = '';
    cin.trNote = '';
    cin.dmItems = null;
    cin.dmIdx = 0;
    cin.dmLast = 0;
    /* 换集/切清晰度时作废旧弹幕请求并清掉 loading，否则新一集 cinDmLoad 会被旧请求的 loading 挡住 */
    cin.dmLoading = false;
    cin.dmReq = (cin.dmReq || 0) + 1;
    cinDmClear(cin);
    cinSetLoading(cin, true, '加载中…');
    cinShowChrome(cin);
    stopMedia();
    const req = {
      mode: cin.mode, id: cin.id, routeId: cin.routeId || 'route-0',
      episodeIndex: Math.max(0, Number(opts.episodeIndex) || 0)
    };
    if (opts.episodeId) req.episodeId = opts.episodeId;
    if (opts.quality) req.quality = opts.quality;
    return FM.video.play(req).then(function (session) {
      if (ST.cin !== cin || cin.seq !== seq || token !== ST.token) { try { FM.video.release(session.sessionId); } catch (e) {} return; }
      ST.session = session;
      let stream = session.streamUrl;
      let trNote = '';
      const hevcNeed = !session.isLive && session.streamType !== 'hls' && isHevc(session.videoCodec) && !canHevc();
      if (!hevcNeed || !stream) {
        return cinFinishLoad(cin, session, stream, trNote, opts, seq, token);
      }
      return FM.video.transcode(session.sessionId).then(function (tr) {
        if (ST.cin !== cin || cin.seq !== seq || token !== ST.token) return;
        if (tr && tr.streamUrl) { stream = tr.streamUrl; trNote = 'H.264 转码'; }
        return cinFinishLoad(cin, session, stream, trNote, opts, seq, token);
      }, function () {
        if (ST.cin !== cin || cin.seq !== seq || token !== ST.token) return;
        return cinFinishLoad(cin, session, stream, trNote, opts, seq, token);
      });
    }, function (e) {
      if (ST.cin !== cin || cin.seq !== seq || token !== ST.token) return;
      cinFail(cin, (e && e.message) || '播放地址解析失败');
    });
  }
  function cinFinishLoad(cin, session, stream, trNote, opts, seq, token) {
    if (ST.cin !== cin || cin.seq !== seq || token !== ST.token) return;
    if (!stream) { cinFail(cin, '没有拿到可用的播放地址'); return; }
    cin.session = session;
    cin.trNote = trNote || '';
    cin.episodes = Array.isArray(session.episodes) ? session.episodes : [];
    cin.curEp = (typeof session.currentEpisodeIndex === 'number' && session.currentEpisodeIndex >= 0) ? session.currentEpisodeIndex : (Math.max(0, Number(opts.episodeIndex) || 0));
    /* 集数写进 hash（replaceState 不触发重路由）：刷新 / 分享落在当前集，浏览器后退仍回来源标签页 */
    try {
      const nh = '#/video/online/m/' + encodeURIComponent(cin.mode) + '/p/' + encodeURIComponent(cin.id) + '/' + cin.curEp +
        (cin.routeId && cin.routeId !== 'route-0' ? '/' + encodeURIComponent(cin.routeId) : '');
      if (location.hash !== nh) history.replaceState(history.state, '', nh);
    } catch (e) {}
    const qs = session.qualities || [];
    const qa = qs.find(function (q) { return q && q.active; });
    cin.quality = qa ? qa.id : (opts.quality || (qs[0] && qs[0].id) || '');
    const video = cin.video;
    ST.video = video;
    const resume = (opts.resumeAt != null) ? Number(opts.resumeAt) || 0 : (Number(session.resumePositionSec) || 0);
    video._vdResume = resume;
    const report = function (finished) {
      if (ST.video !== video || ST.session !== session) return;
      try { FM.video.progress(progressBody(session, video, finished, cinCard(cin, session))); } catch (e) {}
    };
    ST.report = report;
    video._vdReport = report;
    mountStream(video, session, stream, function () {
      if (ST.cin === cin && ST.video === video) cinFail(cin, '视频流加载失败，请重试');
    });
    if (ST.timer) clearInterval(ST.timer);
    ST.timer = setInterval(function () { if (ST.video === video && !video.paused && !video.ended) report(false); }, 10000);
    try { video.playbackRate = Number(cin.rate) || 1; } catch (e) {}
    cinPaintSession(cin);
    cinMaybeAutoLand(cin);
    try {
      const pr = video.play();
      if (pr && pr.catch) pr.catch(function () { if (ST.cin === cin && ST.video === video) cinPaint(cin); });
    } catch (e) {}
    if (cin.dmOn) cinDmLoad(cin, seq);
  }
  function bindCinVideo(cin) {
    const v = cin.video;
    if (!v || v._vdCinBound) return;
    v._vdCinBound = true;
    const mine = function () { return ST.cin === cin && ST.video === v; };
    v.addEventListener('error', function () { if (mine()) cinFail(cin, '此内容无法播放（编码或线路不受支持）'); });
    v.addEventListener('loadedmetadata', function () {
      if (!mine()) return;
      const s = ST.session;
      if (!s || s.isLive) return;
      const pos = Number(v._vdResume) || 0;
      if (pos > 0 && isFinite(v.duration) && v.duration > 0 && pos < v.duration - 1) {
        try { v.currentTime = pos; } catch (e) {}
      }
      v._vdResume = 0;
      cinPaintTime(cin, v);
      cinMaybeAutoLand(cin);
    });
    v.addEventListener('durationchange', function () { if (mine()) cinPaintTime(cin, v); });
    v.addEventListener('timeupdate', function () {
      if (!mine()) return;
      if (!cin.dragging) cinPaintTime(cin, v);
      cinDmTick(cin, v);
    });
    v.addEventListener('play', function () {
      if (!mine()) return;
      cinSetLoading(cin, false);
      cinPaint(cin);
      /* 用户刚点了清屏后流才就绪开始播时，不要又把控件唤出来 */
      if (!cin.clean) cinPoke(cin);
    });
    v.addEventListener('playing', function () {
      if (!mine()) return;
      cinSetLoading(cin, false);
      cinPaint(cin);
    });
    v.addEventListener('canplay', function () {
      if (!mine()) return;
      if (cin.loading && !cin.err) { cinSetLoading(cin, false); cinPaint(cin); }
    });
    v.addEventListener('waiting', function () {
      if (!mine()) return;
      if (!v.paused && !v.ended) cinSetLoading(cin, true, '缓冲中…');
    });
    v.addEventListener('pause', function () {
      if (!mine()) return;
      cinPaint(cin);
      cinShowChrome(cin);
      if (v.ended) return;
      if (typeof v._vdReport === 'function') v._vdReport(false);
    });
    v.addEventListener('seeked', function () {
      if (!mine()) return;
      cinPaintTime(cin, v);
      /* 红果：seeked 立即上报一次（与 MyDouyin 播放器口径一致） */
      if (cin.mode === 'hongguo' && typeof v._vdReport === 'function') v._vdReport(true);
    });
    v.addEventListener('ended', function () {
      if (!mine()) return;
      if (typeof v._vdReport === 'function') v._vdReport(true);
      cinSetLoading(cin, false);
      cinPaint(cin);
      cinShowChrome(cin);
      if (cin.autoNext) cinNextEp(cin);
    });
  }
  function renderCinema(box, route, token) {
    box.innerHTML = shell(cinHtml());
    const root = box.querySelector('.vd-cin');
    if (!root) return;
    const video = root.querySelector('.vd-cin-video');
    const prog = root.querySelector('.vd-cin-prog');
    const cin = ST.cin = {
      root: root, video: video, prog: prog,
      wrap: root.querySelector('.vd-cin-rotwrap'),
      layer: root.querySelector('.vd-cin-layer'),
      mode: route.mode, id: route.id, routeId: route.routeId || 'route-0',
      ep: Math.max(0, Number(route.ep) || 0),
      session: null, episodes: [], curEp: Math.max(0, Number(route.ep) || 0),
      rate: 1, quality: '', rot: 0, mirror: false, fit: 'contain', autoNext: true,
      locked: false, seq: 0, menu: null, sheet: null,
      dmOn: false, dmItems: null, dmIdx: 0, dmLast: 0, dmLoading: false, dmReq: 0, dmN: 0,
      loading: true, loadText: '加载中…', err: '', trNote: '',
      pokeTimer: 0, dragging: false, colBusy: false, fsOn: false, autoLand: false, clean: false, swipeAt: 0,
      onFs: null, onResize: null, onOrient: null,
      dmClear: function () { cinDmClear(cin); }
    };
    try { document.body.classList.add('vd-cin-route'); } catch (e) {}
    if (FM.android) {
      if (FM.android.setDarkChrome) { try { FM.android.setDarkChrome(true, '#000000'); } catch (e) {} }
      const pb = root.querySelector('.vd-cin-pip');
      if (pb) pb.hidden = true;
    }
    /* 全屏 / 屏幕方向变化：重算旋转画面尺寸并刷新「横屏/竖屏」标签 */
    cin.onFs = function () { if (ST.cin === cin) { cinApplyRot(cin); cinPaintLand(cin); } };
    document.addEventListener('fullscreenchange', cin.onFs);
    cin.onResize = function () { if (ST.cin === cin) cinApplyRot(cin); };
    window.addEventListener('resize', cin.onResize);
    /* 横竖屏切换：安卓/浏览器旋转后视口尺寸延后稳定，先算一次再补算一次 */
    cin.onOrient = function () {
      if (ST.cin !== cin) return;
      cinApplyRot(cin);
      cinPaintLand(cin);
      setTimeout(function () { if (ST.cin === cin) { cinApplyRot(cin); cinPaintLand(cin); } }, 300);
    };
    window.addEventListener('orientationchange', cin.onOrient);
    bindCinVideo(cin);
    /* 点空白处：清屏（只留视频，隐藏全部控件）/ 再点还原界面；播放暂停走中央大播放键和底栏按钮。
       不在 pointerdown 里提前摘 ui-off，避免触屏首次点按被误判成「控件已显示」直接切走 */
    root.addEventListener('click', function (ev) {
      if (ST.cin !== cin) return;
      if (ev.target && ev.target.closest && ev.target.closest('[data-vd-act],[data-vd-go],[data-vd-card],.vd-cin-layer,.vd-cin-prog')) return;
      if (cin.locked) return;
      /* 上下滑动切集后的收尾 click 不当作清屏点击 */
      if (cin.swipeAt && Date.now() - cin.swipeAt < 350) return;
      if (root.classList.contains('ui-off')) { cinPoke(cin); return; }
      if (cin.pokeTimer) { clearTimeout(cin.pokeTimer); cin.pokeTimer = 0; }
      cin.clean = true;
      root.classList.add('ui-off');
    });
    /* 上下滑动切集：上滑下一集、下滑上一集；横向拖动 / 位移不足 / 按住过久都不触发 */
    let sw = null;
    root.addEventListener('pointerdown', function (ev) {
      sw = null;
      if (ST.cin !== cin || cin.locked) return;
      if (ev.target && ev.target.closest && ev.target.closest('.vd-cin-prog,[data-vd-act],[data-vd-go],[data-vd-card],.vd-cin-layer')) return;
      if (ev.isPrimary === false) return;
      if (ev.button != null && ev.button !== 0) return;
      sw = { id: ev.pointerId, x: Number(ev.clientX) || 0, y: Number(ev.clientY) || 0, t: Date.now() };
    });
    const endSwipe = function (ev) {
      if (!sw) return;
      const g = sw;
      sw = null;
      if (ST.cin !== cin || cin.locked) return;
      if (ev && ev.pointerId != null && g.id != null && ev.pointerId !== g.id) return;
      const dx = (Number(ev && ev.clientX) || 0) - g.x;
      const dy = (Number(ev && ev.clientY) || 0) - g.y;
      if (Date.now() - g.t > 1200) return;
      if (Math.abs(dy) < 60) return;
      if (Math.abs(dy) < Math.abs(dx) * 1.5) return;
      cin.swipeAt = Date.now();
      if (dy < 0) cinNextEp(cin); else cinPrevEp(cin);
    };
    root.addEventListener('pointerup', endSwipe);
    root.addEventListener('pointercancel', function () { sw = null; });
    root.addEventListener('pointermove', function (ev) {
      if (ST.cin !== cin || cin.locked || cin.clean) return;
      /* 只有鼠标移动才算「划过控件」：触屏 pointermove 不能提前唤出控件 */
      if (ev && ev.pointerType && ev.pointerType !== 'mouse') return;
      /* 用 cinPoke 而不是 cinShowChrome：需要顺带重排 4s 自动隐藏计时器 */
      cinPoke(cin);
    });
    /* 进度条：pointer capture 挂在进度条自身（与沉浸流同款，拖动才跟手） */
    if (prog) {
      let dragging = false;
      const seekAt = function (ev) {
        const v = ST.video;
        if (!v || ST.session !== cin.session) return;
        if (!isFinite(v.duration) || v.duration <= 0) return;
        const r = prog.getBoundingClientRect();
        if (!r.width) return;
        const x = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
        try { v.currentTime = x * v.duration; } catch (e) {}
        cinPaintTime(cin, v, x * v.duration, v.duration);
      };
      prog.addEventListener('pointerdown', function (ev) {
        if (ST.cin !== cin || cin.locked) return;
        const v = ST.video;
        if (!v || !isFinite(v.duration) || v.duration <= 0) return;
        dragging = true;
        cin.dragging = true;
        try { prog.setPointerCapture(ev.pointerId); } catch (e) {}
        cinShowChrome(cin);
        seekAt(ev);
        ev.preventDefault();
      });
      prog.addEventListener('pointermove', function (ev) { if (dragging) seekAt(ev); });
      const endDrag = function () {
        if (!dragging) return;
        dragging = false;
        cin.dragging = false;
        cinPoke(cin);
      };
      prog.addEventListener('pointerup', endDrag);
      prog.addEventListener('pointercancel', endDrag);
    }
    cinPaint(cin);
    return cinLoad(cin, { episodeIndex: cin.ep, episodeId: '', quality: '' });
  }
  /* 关闭红果播放器最上层浮层（菜单 / 底部抽屉 / 锁屏）；返回 true 表示已消费 */
  function closeCinTop() {
    const cin = ST.cin;
    if (!cin) return false;
    if (cin.menu) { cinCloseMenu(cin); return true; }
    if (cin.sheet) { cinCloseSheet(cin); return true; }
    if (cin.locked) { cinSetLocked(cin, false); return true; }
    return false;
  }
  function videoCloseTopLayer() {
    const cin = ST.cin;
    if (cin) {
      if (closeCinTop()) return true;
      go(cinBackHash(cin));
      return true;
    }
    /* 详情页（待上线卡片 / 刷剧「选集」/ 播放器「详情」进）：返回进入详情前的频道页，
       别落进 ui.js 的 channelBack 到影视频道首页 `#/video` */
    const h = String(location.hash || '');
    if (/^#\/video\/online(\/|$)/.test(h)) {
      const r = parse(currentSub());
      if (r.k === 'detail') { go(detailBackHash(r)); return true; }
    }
    return false;
  }

  async function renderPlay(box, route, token) {
    box.innerHTML = shell(msgBox('正在解析播放地址…', '通常 1~3 秒'));
    try {
      const session = await FM.video.play({
        mode: route.mode, id: route.id,
        /* 详情页把真实 routeId 带进 hash；直播 / 直接打开播放链接时沿用默认 route-0 */
        routeId: route.routeId || 'route-0', episodeIndex: route.ep
      });
      if (token !== ST.token) { try { FM.video.release(session.sessionId); } catch (e) {} return; }
      ST.session = session;
      let stream = session.streamUrl;
      let transcodeNote = '';
      if (!session.isLive && session.streamType !== 'hls' && isHevc(session.videoCodec) && !canHevc()) {
        try {
          const tr = await FM.video.transcode(session.sessionId);
          if (tr && tr.streamUrl) { stream = tr.streamUrl; transcodeNote = '当前设备不支持 HEVC，已切到 H.264 转码流（从 0 播放，不可拖动）'; }
        } catch (e) {}
      }
      if (token !== ST.token) return;
      if (!stream) { box.innerHTML = shell(msgBox('无法播放', '没有拿到可用的播放地址', '<div class="vd-actions"><button type="button" class="vd-btn" data-vd-back="1">返回</button></div>')); return; }
      box.innerHTML = shell(
        '<div class="vd-toolbar"><button type="button" class="vd-back" data-vd-back="1">返回</button>' +
          '<div class="vd-play-title">' + esc(session.title || '') + '</div></div>' +
        '<div class="vd-player-wrap"><video id="vdVideo" class="vd-video" controls autoplay playsinline preload="metadata"></video>' +
          '<div id="vdPlayErr" class="vd-play-err" hidden></div></div>' +
        '<div class="vd-meta">' + [session.author, transcodeNote].filter(Boolean).map(esc).join(' · ') + '</div>'
      );
      const video = document.getElementById('vdVideo');
      ST.video = video;
      const failBox = function (msg) {
        if (ST.video !== video) return;
        const errEl = document.getElementById('vdPlayErr');
        if (errEl) { errEl.hidden = false; errEl.textContent = msg; }
      };
      video.addEventListener('error', function () { failBox('此内容无法播放（编码或线路不受支持）'); });
      mountStream(video, session, stream, function () { failBox('视频流加载失败，请返回重试或换一个内容'); });
      video.addEventListener('loadedmetadata', function () {
        if (ST.video !== video) return;
        const pos = Number(session.resumePositionSec) || 0;
        if (!session.isLive && pos > 3 && isFinite(video.duration) && pos < video.duration - 2) {
          try { video.currentTime = pos; } catch (e) {}
        }
      });
      /* report 绑定本次的 video + session：旧页面残留的 pause / 定时器 / 切后台事件一律丢弃，
         不会把上一个视频的 currentTime 写给新会话 */
      const report = function (finished) {
        if (ST.video !== video || ST.session !== session) return;
        try { FM.video.progress(progressBody(session, video, finished)); } catch (e) {}
      };
      ST.report = report;
      video.addEventListener('pause', function () { if (!video.ended) report(false); });
      video.addEventListener('ended', function () { report(true); });
      if (ST.timer) clearInterval(ST.timer);
      ST.timer = setInterval(function () { if (ST.video === video && !video.paused && !video.ended) report(false); }, 10000);
    } catch (e) {
      if (token !== ST.token) return;
      box.innerHTML = shell(msgBox('无法播放', (e && e.message) || '播放地址解析失败',
        '<div class="vd-actions"><button type="button" class="vd-btn" data-vd-back="1">返回</button></div>'));
    }
  }

  /* 渲染入口：sub 为 #/video/online 之后的路径段数组 */
  function view(sub) {
    cleanup();
    const token = ++ST.token;
    const box = document.createElement('div');
    box.className = 'vd-page';
    if (isRemoteDesktop()) {
      box.innerHTML = '<div class="vd-body">' +
        shell(msgBox('在线视频需在本机访问', '当前桌面端连接的是远程后端，视频流与封面无法经远程代理播放。请在本机桌面端、浏览器或手机端打开在线视频。',
          '<div class="vd-actions"><button type="button" class="vd-btn" data-vd-go="#/video">返回本地影视</button></div>')) + '</div>';
      return box;
    }
    const route = parse(sub);
    if (route.mode) saveLastMode(route.mode);
    const accent = ACCENT[route.mode];
    if (accent) { try { box.style.setProperty('--vd-accent', accent); } catch (e) {} }
    box.innerHTML = '<div class="vd-body"></div>';
    const body = box.querySelector('.vd-body');
    if (route.k === 'home') renderHome(body, token);
    else if (route.k === 'settings') renderSettings(body, token);
    else if (route.k === 'feed') renderFeed(body, route, token);
    else if (route.k === 'detail') renderDetail(body, route, token);
    else if (route.mode === 'hongguo') renderCinema(body, route, token);
    else renderPlay(body, route, token);
    return box;
  }

  function rerender(oldRoot, sub) {
    const nv = view(sub);
    if (oldRoot && oldRoot.parentNode) oldRoot.parentNode.replaceChild(nv, oldRoot);
  }

  /* ── 全局事件委托（页面由 ui.js 重建，监听挂在 document 上不会丢） ── */
  function currentSub() {
    const raw = (location.hash || '').replace(/^#\/?/, '');
    try { return decodeURIComponent(raw).split('/').filter(Boolean).slice(2); } catch (e) { return []; }
  }
  document.addEventListener('click', function (ev) {
    const el = ev.target && ev.target.closest ? ev.target.closest('[data-vd-go],[data-vd-card],[data-vd-ep],[data-vd-back],[data-vd-act],[data-vd-sw]') : null;
    if (!el) return;
    if (el.hasAttribute('data-vd-go')) {
      ev.preventDefault();
      const target = String(el.getAttribute('data-vd-go') || '');
      rememberPageSource(target);
      go(target);
      return;
    }
    if (el.hasAttribute('data-vd-sw')) {
      ev.preventDefault();
      const key = el.getAttribute('data-vd-sw');
      const p = readPrefs();
      let ok = true;
      if (key === 'defaultHide') {
        setDefaultHide(p, !p.defaultHide);
      } else if (key.indexOf('plat:') === 0) {
        const id = key.slice(5);
        ok = setPlatVisible(p, id, !platVisible(p, id));
        if (!ok && FM.ui && FM.ui.toast) { try { FM.ui.toast('至少保留 1 个可见平台'); } catch (e2) {} return; }
      }
      if (ok) {
        writePrefs(p);
        rerender(el.closest('.vd-page'), currentSub());
      }
      return;
    }
    if (el.hasAttribute('data-vd-back')) {
      ev.preventDefault();
      const r = parse(currentSub());
      if (r.k === 'detail') { go(detailBackHash(r)); return; }
      if (r.k === 'play') {
        if (r.mode === 'hongguo') { go(cinBackHash(ST.cin)); return; }
        go(HOME + '/m/' + encodeURIComponent(r.mode) + '/d/' + encodeURIComponent(r.id));
        return;
      }
      go(HOME);
      return;
    }
    if (el.hasAttribute('data-vd-card')) {
      ev.preventDefault();
      const p = String(el.getAttribute('data-vd-card')).split('|');
      const mode = p[0], kind = p[1], id = p[2];
      const h = HOME + '/m/' + encodeURIComponent(mode) + '/' +
        (kind === 'play' ? 'p/' + encodeURIComponent(id) + '/0' : 'd/' + encodeURIComponent(id));
      rememberPageSource(h);
      go(h);
      return;
    }
    if (el.hasAttribute('data-vd-ep')) {
      ev.preventDefault();
      const p = String(el.getAttribute('data-vd-ep')).split('|');
      let h = HOME + '/m/' + encodeURIComponent(p[0]) + '/p/' + encodeURIComponent(p[1]) + '/' + encodeURIComponent(p[2] || '0');
      if (p[3]) h += '/' + encodeURIComponent(p[3]);
      rememberPageSource(h);
      go(h);
      return;
    }
    if (el.hasAttribute('data-vd-act')) {
      ev.preventDefault();
      const act = el.getAttribute('data-vd-act');
      const page = el.closest('.vd-page');
      if (act.indexOf('cin') === 0) { handleCinAct(act, el, page); return; }
      if (act === 'openPlat') {
        if (document.querySelector('[data-vd-sheet]')) { closePlatSheet(); return; }
        openPlatSheet(el.getAttribute('data-vd-mode') || '');
        return;
      }
      if (act === 'closePlat') { closePlatSheet(); return; }
      if (act === 'enable') {
        el.disabled = true;
        FM.video.call('setEnabled', { enabled: true }).then(function () {
          ST.status = null;
          rerender(page, []);
        }).catch(function (e) {
          el.disabled = false;
          const msg = (e && e.message) || '开启失败';
          const hint = page && page.querySelector('.vd-hint');
          if (hint) hint.textContent = msg;
          else if (FM.ui && FM.ui.toast) { try { FM.ui.toast(msg); } catch (e2) {} }
        });
      } else if (act === 'locked') {
        const msg = '该平台尚未开放';
        if (FM.ui && FM.ui.toast) { try { FM.ui.toast(msg); } catch (e2) {} }
      } else if (act === 'saveProxy') {
        const input = page && page.querySelector('#vdProxyInput');
        const val = String((input && input.value) || '').trim();
        el.disabled = true;
        FM.video.call('setProxy', { proxy: val }).then(function (res) {
          /* serve.js 直接回 status；桌面 IPC 只回 {proxy}，统一置空后由 renderSettings 重取 */
          if (res && typeof res === 'object' && res.modes) { ST.status = res; ST.statusAt = Date.now(); }
          else { ST.status = null; }
          if (FM.ui && FM.ui.toast) { try { FM.ui.toast(val ? '代理已保存，下次播放生效' : '代理已清除'); } catch (e2) {} }
          rerender(page, currentSub());
        }).catch(function (e) {
          el.disabled = false;
          const msg = (e && e.message) || '代理保存失败';
          if (FM.ui && FM.ui.toast) { try { FM.ui.toast(msg); } catch (e2) {} }
        });
      } else if (act === 'immPlay') {
        const v = ST.video;
        if (!v) return;
        if (v.paused) { try { const p = v.play(); if (p && p.catch) p.catch(function () {}); } catch (e) {} }
        else v.pause();
      } else if (act === 'immRate') {
        const imm = ST.imm;
        if (!imm) return;
        const rates = [1, 1.25, 1.5, 2];
        imm.rate = rates[(rates.indexOf(imm.rate) + 1) % rates.length];
        if (ST.video) { try { ST.video.playbackRate = imm.rate; } catch (e) {} }
        const label = immRateLabel(imm.rate);
        const ems = page ? page.querySelectorAll('[data-vd-act="immRate"] em') : [];
        for (let i = 0; i < ems.length; i++) ems[i].textContent = label;
      } else if (act === 'immShare') {
        const slide = el.closest('.vd-slide');
        const imm = ST.imm;
        let url = '';
        if (slide && imm) {
          const it = imm.items[Number(slide.getAttribute('data-vd-slide'))];
          if (it) url = location.origin + location.pathname + '#' + immDetailHash(imm.mode, it.id);
        }
        if (!url) return;
        const done = function () { if (FM.ui && FM.ui.toast) { try { FM.ui.toast('链接已复制'); } catch (e2) {} } };
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(url).then(done, function () {
              if (FM.ui && FM.ui.toast) { try { FM.ui.toast('复制失败：' + url); } catch (e2) {} }
            });
          } else if (FM.ui && FM.ui.toast) { try { FM.ui.toast(url); } catch (e2) {} }
        } catch (e) {}
      } else if (act === 'immMore') {
        const cap = el.closest('.vd-immcap');
        if (!cap) return;
        el.textContent = cap.classList.toggle('open') ? '收起' : '展开';
      } else if (act === 'hgDot') {
        const hg = ST.hg, rec = hg && hg.rec;
        if (!rec || !rec.stage) return;
        const track = rec.stage.querySelector('[data-vd-rec-track]');
        if (!track) return;
        const idx = Math.max(0, Math.min(track.children.length - 1, Number(el.getAttribute('data-vd-idx')) || 0));
        try { track.scrollTo({ left: idx * track.clientWidth, behavior: 'smooth' }); }
        catch (e) { track.scrollLeft = idx * track.clientWidth; }
      } else if (act === 'hgView') {
        const hg = ST.hg;
        const rec = hg && hg.rec;
        const box = rec || (hg && hg.rank) || (hg && hg.theater) || (hg && hg.newrel) || (hg && hg.cat);
        if (!box) return;
        const isRank = box === (hg && hg.rank);
        const isCat = box === (hg && hg.cat);
        const listOn = el.getAttribute('data-vd-view') === 'list';
        if (box.listOn === listOn) return;
        box.listOn = listOn;
        hgSetViewList(listOn);
        if (box.cardsEl && !(isRank && box.reloading)) {
          if (isRank) {
            box.cardsEl.className = 'vd-rec-cards ' + (listOn ? 'vd-rank-plist' : 'vd-rec-pgrid');
            box.cardsEl.innerHTML = rankCardsHtml(hg.mode, box.items, listOn, 0);
          } else {
            box.cardsEl.className = 'vd-rec-cards ' + (listOn ? 'vd-rec-plist' : 'vd-rec-pgrid');
            box.cardsEl.innerHTML = recCardsHtml(hg.mode, box.items, listOn, isCat ? catKindFallback(box) : box.kind);
          }
        }
        const tg = el.closest('.vd-rec-toggle');
        if (tg) {
          const chips = tg.querySelectorAll('[data-vd-act="hgView"]');
          for (let i = 0; i < chips.length; i++) {
            const on = (chips[i].getAttribute('data-vd-view') === 'list') === listOn;
            chips[i].classList.toggle('on', on);
            chips[i].setAttribute('aria-pressed', on ? 'true' : 'false');
          }
        }
      } else if (act === 'rankFilterToggle') {
        const hg = ST.hg, rk = hg && hg.rank;
        if (!rk || !el.closest('.vd-rank')) return;
        rk.expanded = !rk.expanded;
        paintRankFilters(rk);
        focusRankFchip(rk, 'rankFilterToggle');
      } else if (act === 'rankFilter') {
        const hg = ST.hg, rk = hg && hg.rank;
        if (!rk || !el.closest('.vd-rank')) return;
        const group = el.getAttribute('data-vd-group');
        const val = el.getAttribute('data-vd-val');
        if (!group || val == null || rk.sel[group] === val) return;
        rk.sel[group] = val;
        paintRankFilters(rk);
        focusRankFchip(rk, 'rankFilter', group, val);
        reloadRank(hg, rk, ST.token);
      } else if (act === 'rankRetry') {
        const hg = ST.hg, rk = hg && hg.rank;
        if (!rk) return;
        reloadRank(hg, rk, ST.token);
      } else if (act === 'nrDate') {
        const hg = ST.hg, nr = hg && hg.newrel;
        if (!nr || !nr.stage || !nr.stage.contains(el)) return;
        const day = String(el.getAttribute('data-vd-day') || '');
        if (!day || (day === nr.day && !nr.failed)) return;
        if (nr.datesEl) {
          const chips = nr.datesEl.querySelectorAll('.vd-nr-day');
          for (let i = 0; i < chips.length; i++) {
            const on = chips[i].getAttribute('data-vd-day') === day;
            chips[i].classList.toggle('on', on);
            chips[i].setAttribute('aria-pressed', on ? 'true' : 'false');
          }
        }
        nrScrollDay(nr, true);
        selectNrDay(hg, nr, day, ST.token, hg.seq);
      } else if (act === 'hgCatToggle') {
        const hg = ST.hg, cat = hg && hg.cat;
        if (!cat || !el.closest('.vd-cat')) return;
        cat.open = !cat.open;
        paintCategoryBar(cat);
      } else if (act === 'hgCatOpt') {
        const hg = ST.hg, cat = hg && hg.cat;
        if (!cat || !el.closest('.vd-cat')) return;
        const gi = Number(el.getAttribute('data-vd-fg'));
        const oi = Number(el.getAttribute('data-vd-fo'));
        const g = (cat.filters || [])[gi];
        const o = g && (g.options || [])[oi];
        if (!g || !o) return;
        const val = o.value != null ? String(o.value) : '';
        if (catGroupValue(cat, g) === val) return;
        if (val === catFirstValue(g)) delete cat.sel[g.key];
        else cat.sel[g.key] = val;
        reloadCategory(hg, cat, ST.token, hg.seq);
      } else if (act === 'hgCatTag') {
        const hg = ST.hg, cat = hg && hg.cat;
        if (!cat || !el.closest('.vd-cat')) return;
        const g = (cat.filters || [])[Number(el.getAttribute('data-vd-fg'))];
        if (!g) return;
        delete cat.sel[g.key];
        reloadCategory(hg, cat, ST.token, hg.seq);
      } else if (act === 'hgCatReset') {
        const hg = ST.hg, cat = hg && hg.cat;
        if (!cat) return;
        cat.sel = Object.create(null);
        reloadCategory(hg, cat, ST.token, hg.seq);
      } else if (act === 'hgCatRetry') {
        const hg = ST.hg, cat = hg && hg.cat;
        if (!cat) return;
        reloadCategory(hg, cat, ST.token, hg.seq);
      } else if (act === 'hgFav') {
        const fav = String(el.getAttribute('data-vd-fav') || '');
        const cut = fav.indexOf(':');
        if (cut <= 0) return;
        const source = fav.slice(0, cut), id = fav.slice(cut + 1);
        const hg = ST.hg, rec = hg && hg.rec;
        const it = rec && rec.all.find(function (x) { return String(x.id) === id; });
        const on = favToggle(source, id, it ? hgTitleOf(it) : '', it ? (it.cover || '') : '');
        if (page) {
          const btns = page.querySelectorAll('[data-vd-act="hgFav"]');
          for (let i = 0; i < btns.length; i++) {
            if (btns[i].getAttribute('data-vd-fav') !== fav) continue;
            btns[i].classList.toggle('on', on);
            btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
            const lab = on ? '取消收藏' : '加入收藏';
            btns[i].setAttribute('aria-label', lab);
            btns[i].setAttribute('title', lab);
            const sp = btns[i].querySelector('.vd-rec-hero-btnlab');
            if (sp) sp.textContent = on ? '已收藏' : '加入收藏';
          }
        }
        if (FM.ui && FM.ui.toast) { try { FM.ui.toast(on ? '已收藏' : '已取消收藏'); } catch (e2) {} }
      } else if (act === 'hgResumeClose') {
        const card = el.closest('.vd-rec-resume');
        const id = card && card.getAttribute('data-vd-resume-id');
        if (id) RESUME_DISMISS['hongguo:' + id] = true;
        if (card && card.parentNode) card.parentNode.removeChild(card);
      } else if (act === 'hgRetry') {
        const hg = ST.hg;
        if (hg && page && page.contains(hg.root)) loadHongguoChannel(hg, hg.channel, 0);
      } else if (act === 'retry') {
        ST.status = null;
        rerender(page, []);
      }
    }
  });

  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') {
      if (closeCinTop()) return;
      closePlatSheet();
    }
  });

  /* 切后台只挂一次：真正的上报由当前播放页设置的 ST.report 完成（切页后 ST.report 为空或已换人） */
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && typeof ST.report === 'function') {
      try { ST.report(false); } catch (e) {}
    }
  });
  /* 离开在线视频路由时兜底清理：作废在途异步渲染（token 递增），并清沉浸流与播放会话——
     否则在 feed / play 解析途中切走，回调仍会通过 token 校验，在已摘除的 DOM 上建沉浸流并后台出声 */
  window.addEventListener('hashchange', function () {
    const h = location.hash || '';
    if (!/^#\/video\/online(\/|$)/.test(h)) {
      ST.token++;
      cleanup();
      playFromHash = '';
      detailFromHash = '';
      return;
    }
    /* 回到频道标签页 / 平台首页 / 设置页时清掉播放与详情来源，避免下次从别处进入时返回到旧页面 */
    if (!/\/m\/[^/]+\/(p|d)\//.test(h)) { playFromHash = ''; detailFromHash = ''; }
  });

  FM.videoUI = { view: view, platPill: platPill, trySwitchFeed: trySwitchFeed, closeTopLayer: videoCloseTopLayer };
})();
