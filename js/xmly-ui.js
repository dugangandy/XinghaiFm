/* 喜马拉雅有声书频道页面（FM.xmlyUI）。
   路由前缀 #/audiobook/online：推荐 / 分类 / 榜单 / 搜索 / 专辑 / 我的 / 下载。
   只负责渲染与交互，所有网络请求走 FM.xmly（桌面 IPC / 网页 HTTP 双通道）。 */
(function () {
  'use strict';
  const FM = window.FM;
  if (!FM) return;

  const X = FM.xmly;
  const P = FM.player;
  const U = FM.util;

  /* ── 基础工具 ── */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function icon(name, cls) {
    return '<svg class="i' + (cls ? ' ' + cls : '') + '" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
  }
  function normId(v) { return String(v == null ? '' : v).trim().replace(/^(?:xmly|yting):/, ''); }
  function fmtDur(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    const mm = (m < 10 ? '0' : '') + m, ss = (r < 10 ? '0' : '') + r;
    return h > 0 ? h + ':' + mm + ':' + ss : m + ':' + ss;
  }
  function fmtCount(n) {
    const v = Number(n) || 0;
    if (v >= 100000000) return (v / 100000000).toFixed(1).replace(/\.0$/, '') + ' 亿';
    if (v >= 10000) return (v / 10000).toFixed(1).replace(/\.0$/, '') + ' 万';
    return String(Math.round(v));
  }
  function fmtDate(tsSec) {
    const ms = Number(tsSec) > 1e12 ? Number(tsSec) : Number(tsSec) * 1000;
    if (!ms || ms < 0) return '';
    const diff = Date.now() - ms;
    if (diff >= 0 && diff < 60000) return '刚刚';
    if (diff >= 0 && diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
    if (diff >= 0 && diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前';
    if (diff >= 0 && diff < 7 * 86400000) return Math.floor(diff / 86400000) + ' 天前';
    const d = new Date(ms);
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }
  function fmtMonthDay(ts) {
    const ms = Number(ts) > 1e12 ? Number(ts) : Number(ts) * 1000;
    if (!ms || ms < 0) return '';
    const d = new Date(ms);
    return ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }
  function fmtScoreLabel(score) {
    const v = Number(score) || 0;
    if (v >= 9) return '好评如潮';
    if (v >= 8) return '口碑不错';
    if (v >= 7) return '值得一听';
    return '评分';
  }
  function fmtCompact(n) { return fmtCount(n).replace(/\s+/g, ''); }
  function plainText(s) {
    return String(s == null ? '' : s).replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').trim();
  }
  function isPhone() {
    return !!(FM.ui && typeof FM.ui.isPhone === 'function' && FM.ui.isPhone());
  }
  /* 喜马拉雅账号是站点共享账号：登录 / 退出等账号操作仅管理员可见可操作 */
  function canLogin() {
    return !FM.fs || !FM.fs.serverReached || !!FM.fs.isAdmin;
  }
  function hashTo(h) { if (FM.ui && FM.ui.go) FM.ui.go(h); else location.hash = h; }
  function repaint(keepScroll) {
    const refs = FM.ui && FM.ui.refs;
    const sc = keepScroll && refs && refs.view ? refs.view.scrollTop : 0;
    if (FM.ui && FM.ui.renderMain) FM.ui.renderMain({ quiet: true });
    else if (FM.ui && FM.ui.route) FM.ui.route();
    if (keepScroll && refs && refs.view) refs.view.scrollTop = sc;
  }
  function meSearchFocused() {
    try {
      const ae = document.activeElement;
      return !!(ae && ae.matches && ae.matches('[data-xa-me-input]'));
    } catch (e) { return false; }
  }
  /* 我的页软刷新：搜索框聚焦时只重画页签面板，避免整页重绘导致输入丢焦点 / IME 中断 */
  function repaintMeSoft() {
    if (S.lastPage !== 'me') return;
    if (!meSearchFocused()) { repaint(true); return; }
    const refs = FM.ui && FM.ui.refs;
    const root = refs && refs.view;
    const panel = root && root.querySelector ? root.querySelector('[data-xa-me-panel]') : null;
    if (panel) panel.innerHTML = mePanelHtml(S.me.tab || 'upd');
  }
  function errMsg(e) {
    const code = (e && e.code) || '';
    if (code === 'login_required' || code === 'login_expired') return '登录已失效，请管理员重新登录';
    if (code === 'rate_limited') return (e && e.message) || '操作太频繁，请稍后再试';
    if (e && e.status === 429) return (e && e.message) || '操作太频繁，请稍后再试';
    if (e && e.message) return e.message;
    return '网络异常，请稍后重试';
  }
  function coverHtml(item, cls, opts) {
    const o = opts || {};
    const title = String((item && (item.title || item.albumTitle || item.album || o.title)) || '声');
    let cover = String((item && (item.cover || item.image || item.pic)) || o.cover || '');
    if (cover && /^http:\/\//i.test(cover)) cover = 'https://' + cover.slice(7);
    const seed = (function () {
      const s = String((item && (item.id || item.trackId || item.track || title)) || title);
      let h = 7;
      for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
      return h;
    })();
    let c1 = '#2b3a52', c2 = '#1a2436';
    try {
      if (U && U.coverColors) { const c = U.coverColors(seed); c1 = c[0]; c2 = c[1]; }
    } catch (e) {}
    const ch = (U && U.initials) ? U.initials(title, true) : title.slice(0, 1);
    const img = cover ? '<img loading="lazy" decoding="async" src="' + esc(cover) + '" alt="" onerror="this.remove()">' : '';
    return '<span class="xa-cov' + (cls ? ' ' + cls : '') + '" style="--c1:' + c1 + ';--c2:' + c2 + '">' + img + (img ? '' : esc(ch)) + '</span>';
  }

  /* ── 页面状态 ── */
  const S = {
    status: null, statusErr: '', statusLoading: false,
    home: null, homeLoading: false, homeErr: '', homePageId: 0, homeTabId: 0, homeExpanded: {},
    homeRank: null, homeRankLoading: false,
    cats: null, catsLoading: false, catsErr: '',
    catId: '', catMeta: '', catSort: 1, catAlbums: [], catTotal: 0, catHasMore: false, catPage: 1, catLoading: false, catErr: '',
    rankCat: 0, rankSub: 0, rankCats: null, rank: null, rankLoading: false, rankErr: '',
    hot: null, hotErr: '', hotLoading: false, hotSeq: 0,
    searchQ: '', searchKind: 'all', searchRes: null, searchErr: '', searchLoading: false, searchPage: 1, searchHasMore: false, searchSeq: 0,
    albumId: '', album: null, albumYt: false, albumErr: '', albumLoading: false, albumInfoLoading: false, progressShown: false,
    albumTracks: [], albumTotal: 0, albumHasMore: false, albumAsc: true, albumLoading: false, albumTrackErr: '', albumPage: 1, albumDescOpen: false, albumOpen: 0,
    albumTab: 'list', albumComments: null, albumCommentsErr: '', albumCommentsLoading: false, albumCommentsHasMore: false,
    albumCommentsPage: 1, albumCommentsTotal: 0, albumCommentsAvg: 0, albumCommentsScoreSum: 0, albumCommentsScoreCount: 0, albumCommentsSeq: 0,
    anchorFollowed: null, anchorSelf: false, albumFollowBusy: false,
    related: null, relatedErr: '', relatedLoading: false,
    me: { loaded: false, loading: false, err: '', profile: null, subs: null, likes: null, history: null,
      updates: null, updatesLoading: false, updatesErr: '', tab: 'upd',
      subsMore: false, likesMore: false, historyMore: false, subsPage: 1, likesPage: 1, historyPage: 1, moreLoading: false,
      histQ: '', histBusy: false, likeBusy: false },
    cloudHistory: null, cloudMore: false, cloudPage: 1,
    quota: null, quotaLoading: false, quotaErr: '', claiming: false, claimUncertain: false,
    continueAt: 0, continueLoading: false,
    multi: null,
    anchor: null,
    dls: null,
    lastPage: '', lastAlbumKey: '', albumEnterKey: '', albumEnterAt: 0, albumEnterPending: false, login: { modal: null, captcha: null, captchaId: '', cooldownUntil: 0, expiresAt: 0, challengeId: '', ticker: 0, busy: false, gt: null, gtReady: false, gtLoading: false },
    subscribed: {},
    ytEnabled: false, ytStatusLoaded: false, ytStatusLoading: false,
    ytFeatured: null, ytFeaturedErr: '', ytFeaturedLoading: false,
    ytContinueAt: 0, ytContinueLoading: false,
    ytChannels: null, ytChannelsErr: '', ytChannelsLoading: false,
    ytChanId: '', ytLayout: null, ytSeries: null,
    ytQ: '', ytResolveInput: '', ytResolveErr: '', ytResolveLoading: false, ytResolved: []
  };

  let homeSeq = 0;
  let rankSeq = 0;
  let quotaSeq = 0;
  let catSeq = 0;
  let updSeq = 0;
  let statusSeq = 0;
  let likesSeq = 0;
  let histSeq = 0;
  let avatarTriedFor = '';
  function resetXmlyData() {
    homeSeq++;
    rankSeq++;
    catSeq++;
    likesSeq++;
    S.home = null; S.homeErr = ''; S.homeLoading = false; S.homePageId = 0; S.homeTabId = 0; S.homeExpanded = {};
    S.homeRank = null; S.homeRankLoading = false;
    S.cats = null; S.catsErr = ''; S.catsLoading = false;
    S.catId = ''; S.catMeta = ''; S.catSort = 1;
    S.catAlbums = []; S.catTotal = 0; S.catHasMore = false; S.catPage = 1; S.catErr = ''; S.catLoading = false;
    S.rankCat = 0; S.rankSub = 0; S.rankCats = null; S.rank = null; S.rankErr = ''; S.rankLoading = false;
    S.searchRes = null; S.searchErr = ''; S.searchLoading = false; S.searchQ = '';
    S.searchKind = 'all'; S.searchPage = 1; S.searchHasMore = false; S.searchSeq++; S.hotSeq++;
    S.hot = null; S.hotErr = ''; S.hotLoading = false;
    S.album = null; S.albumYt = false; S.albumTracks = []; S.albumErr = ''; S.albumLoading = false; S.albumInfoLoading = false; S.albumTrackErr = ''; S.related = null; S.relatedErr = ''; S.progressShown = false;
    S.albumEnterKey = ''; S.albumEnterAt = 0; S.albumEnterPending = false;
    S.albumTab = 'list'; S.albumComments = null; S.albumCommentsErr = ''; S.albumCommentsLoading = false; S.albumCommentsHasMore = false;
    S.albumCommentsPage = 1; S.albumCommentsTotal = 0; S.albumCommentsAvg = 0; S.albumCommentsScoreSum = 0; S.albumCommentsScoreCount = 0; S.albumCommentsSeq++;
    S.anchorFollowed = null; S.anchorSelf = false; S.albumFollowBusy = false;
    S.me = { loaded: false, loading: false, err: '', profile: null, subs: null, likes: null, history: null,
      updates: null, updatesLoading: false, updatesErr: '', tab: S.me.tab || 'upd',
      subsMore: false, likesMore: false, historyMore: false, subsPage: 1, likesPage: 1, historyPage: 1, moreLoading: false,
      histQ: '', histBusy: false, likeBusy: false };
    updSeq++;
    S.anchor = null;
    histSeq++;
    S.cloudHistory = null; S.cloudMore = false; S.cloudPage = 1; S.continueAt = 0; S.continueLoading = false; S.subscribed = {};
    quotaSeq++;
    S.quota = null; S.quotaLoading = false; S.quotaErr = ''; S.claiming = false; S.claimUncertain = false;
    S.ytFeatured = null; S.ytFeaturedErr = ''; S.ytFeaturedLoading = false;
    S.ytContinueAt = 0; S.ytContinueLoading = false;
    S.ytChannels = null; S.ytChannelsErr = ''; S.ytChannelsLoading = false;
    S.ytChanId = ''; S.ytLayout = null; S.ytSeries = null;
    S.ytQ = ''; S.ytResolveInput = ''; S.ytResolveErr = ''; S.ytResolveLoading = false; S.ytResolved = [];
    avatarTriedFor = '';
  }

  /* 登录后 status 只有服务端凭据里的头像；凭据缺头像时补拉一次资料页，拿到后回填并重绘头部 */
  function refreshAvatar() {
    if (!X || typeof X.profile !== 'function') return;
    if (!(S.status && S.status.loggedIn)) return;
    const key = String(S.status.uid || '') + '|' + String(S.status.avatar || '');
    if (avatarTriedFor === key) return;
    avatarTriedFor = key;
    X.profile().then(function (p) {
      if (!p || !(S.status && S.status.loggedIn)) return;
      let changed = false;
      if (!S.status.avatar && p.avatar) { S.status.avatar = p.avatar; changed = true; }
      if (!S.status.nickname && p.nickname) { S.status.nickname = p.nickname; changed = true; }
      if (changed) repaint(true);
    }, function () {});
  }
  let ytStatusP = null;
  let ytStatusSeq = 0;
  function loadYtStatus(force) {
    if (!X || typeof X.ytingStatus !== 'function') return Promise.resolve(S.ytEnabled);
    if (S.ytStatusLoaded && !force) return Promise.resolve(S.ytEnabled);
    if (ytStatusP && !force) return ytStatusP;
    S.ytStatusLoading = true;
    const seq = ++ytStatusSeq;
    const p = X.ytingStatus().then(function (st) {
      if (seq !== ytStatusSeq) return S.ytEnabled;
      S.ytStatusLoading = false; S.ytStatusLoaded = true;
      if (ytStatusP === p) ytStatusP = null;
      S.ytEnabled = !!(st && st.enabled === true);
      return markYtStatus();
    }, function () {
      if (seq !== ytStatusSeq) return S.ytEnabled;
      S.ytStatusLoading = false; S.ytStatusLoaded = true;
      if (ytStatusP === p) ytStatusP = null;
      S.ytEnabled = false;
      return markYtStatus();
    });
    ytStatusP = p;
    return p;
  }
  /* 云听开关加载后重绘一次：本地有声书头部也要据此显示/隐藏「云听」页签 */
  function ensureYtStatus(force) {
    if (!X || typeof X.ytingStatus !== 'function') return;
    if (S.ytStatusLoaded && !force) return;
    loadYtStatus(force).then(function () { repaint(true); });
  }
  function getStatus(force) {
    if (!X) return Promise.resolve(null);
    const hasYt = typeof X.ytingStatus === 'function';
    if (S.status && !force && (!hasYt || S.ytStatusLoaded)) return Promise.resolve(S.status);
    if (S.status && !force) return loadYtStatus(false).then(function () { return S.status; });
    if (S.statusLoading && !force) return Promise.resolve(S.status);
    S.statusLoading = true;
    const seq = ++statusSeq;
    return X.status().then(function (st) {
      if (seq !== statusSeq) return S.status;
      S.status = st || { enabled: true, loggedIn: false };
      S.statusErr = ''; S.statusLoading = false;
      if (S.status.captcha && S.status.captcha.captcha_id) S.login.captchaId = S.status.captcha.captcha_id;
      if (S.status.loggedIn && !S.status.avatar) refreshAvatar();
      return loadYtStatus(force).then(function () { return S.status; });
    }, function (e) {
      if (seq !== statusSeq) return S.status;
      S.statusLoading = false;
      S.statusErr = errMsg(e);
      return loadYtStatus(force).then(function () { return null; });
    });
  }
  function isYtPage(page) {
    return page === 'yhome' || page === 'ycat' || page === 'yseries' || page === 'yalbum' || page === 'ysearch';
  }
  function repaintIfYt(keep) {
    if (isYtPage(S.lastPage)) repaint(keep);
  }
  /* 云听页面首次进入时补拉开关；已加载则不再触发，避免重绘循环 */
  function syncYtStatusForView() {
    if (!X || typeof X.ytingStatus !== 'function' || S.ytStatusLoaded) return;
    loadYtStatus(false).then(function () { repaintIfYt(true); }, function () { repaintIfYt(true); });
  }
  /* 喜马拉雅来源被管理员关闭：status.enabled === false。在线子页整页显示关闭态，不发起业务请求 */
  function xmlyOff() {
    return !!(S.status && S.status.enabled === false);
  }
  /* 直链进入在线子页时补拉一次 status：关闭态要能落到整页提示（不是接口错误页） */
  function ensureXmlyStatus() {
    if (!X || typeof X.status !== 'function' || S.status || S.statusLoading || S.statusErr) return;
    getStatus(false).then(function () { repaint(true); }, function () {});
  }
  /* 在线数据加载器统一等 status 就绪再发请求（关闭态不能先打业务接口再吃 403） */
  function waitXmlyStatus() {
    if (!X || typeof X.status !== 'function' || S.status) return false;
    ensureXmlyStatus();
    return true;
  }
  /* 设置页保存「有声书来源」开关后调用：清掉已加载的在线数据，强制重读两个来源开关并重绘当前页 */
  function refreshSourceStatus() {
    resetXmlyData();
    S.status = null; S.statusErr = ''; S.statusLoading = false;
    S.ytStatusLoaded = false; S.ytStatusLoading = false; S.ytEnabled = false;
    ytStatusP = null;
    ytStatusSeq++;
    let p;
    if (X && typeof X.status === 'function') {
      p = getStatus(true);
    } else if (X && typeof X.ytingStatus === 'function') {
      S.status = { enabled: true, loggedIn: false };
      p = loadYtStatus(true);
    } else {
      p = Promise.resolve(null);
    }
    const fin = function () {
      try { if (FM.ui && (FM.ui.renderMain || FM.ui.route)) repaint(true); } catch (e) {}
      return { xmly: !xmlyOff(), yting: !!S.ytEnabled };
    };
    return Promise.resolve(p).then(fin, fin);
  }

  /* ── 云听（第二来源）数据加载 ── */
  let ytFeatSeq = 0;
  let ytChanSeq = 0;
  let ytLayoutSeq = 0;
  /* 开关关闭时清掉已拉取的云听内存数据（并作废飞行中的请求），重新开启后重新拉取，不用旧数据渲染 */
  function markYtStatus() {
    if (!S.ytEnabled) {
      ytFeatSeq++; ytChanSeq++; ytLayoutSeq++;
      S.ytFeatured = null; S.ytFeaturedErr = ''; S.ytFeaturedLoading = false;
      S.ytChannels = null; S.ytChannelsErr = ''; S.ytChannelsLoading = false;
      S.ytLayout = null; S.ytSeries = null; S.ytContinueAt = 0;
    }
    return S.ytEnabled;
  }
  function ensureYtFeatured(force) {
    if (!X || typeof X.featured !== 'function') return;
    if (S.ytFeatured && !force) return;
    if (S.ytFeaturedLoading) return;
    S.ytFeaturedLoading = true; S.ytFeaturedErr = '';
    const seq = ++ytFeatSeq;
    X.featured({ refresh: !!force }).then(function (r) {
      if (seq !== ytFeatSeq) return;
      S.ytFeatured = (r && r.albums) || [];
      S.ytFeaturedLoading = false; S.ytFeaturedErr = '';
      if (S.lastPage === 'yhome' || S.lastPage === 'ysearch') repaint(true);
    }, function (e) {
      if (seq !== ytFeatSeq) return;
      S.ytFeaturedLoading = false; S.ytFeaturedErr = errMsg(e);
      if (S.lastPage === 'yhome' || S.lastPage === 'ysearch') repaint(true);
    });
  }
  function ensureYtContinue(force) {
    if (!X || S.ytContinueLoading) return;
    if (!force && S.ytContinueAt && Date.now() - S.ytContinueAt < 30000) return;
    S.ytContinueLoading = true;
    const done = function () {
      S.ytContinueLoading = false; S.ytContinueAt = Date.now();
      if (S.lastPage === 'yhome') repaint(true);
    };
    if (typeof X.loadProgress === 'function') X.loadProgress(false, 'yting').then(done, done);
    else done();
  }
  function ensureYtChannels(force) {
    if (!X || typeof X.channels !== 'function') return;
    if (S.ytChannels && !force) return;
    if (S.ytChannelsLoading) return;
    S.ytChannelsLoading = true; S.ytChannelsErr = '';
    const seq = ++ytChanSeq;
    X.channels({ refresh: !!force }).then(function (r) {
      if (seq !== ytChanSeq) return;
      S.ytChannels = (r && r.channels) || [];
      S.ytChannelsLoading = false; S.ytChannelsErr = '';
      if (!S.ytChanId && S.ytChannels.length) { S.ytChanId = String(S.ytChannels[0].id); S.ytLayout = null; }
      if (S.lastPage === 'ycat') repaint(true);
    }, function (e) {
      if (seq !== ytChanSeq) return;
      S.ytChannelsLoading = false; S.ytChannelsErr = errMsg(e);
      if (S.lastPage === 'ycat') repaint(true);
    });
  }
  function ensureYtLayout(force) {
    if (!X || typeof X.layout !== 'function' || !S.ytChanId) return;
    if (!force && S.ytLayout && S.ytLayout.menuId === S.ytChanId) return;
    if (S.ytLayout && S.ytLayout.loading && S.ytLayout.menuId === S.ytChanId) return;
    const menuId = S.ytChanId;
    S.ytLayout = { menuId: menuId, pageNo: 0, modules: [], total: 0, hasMore: false, loading: true, err: '', more: false };
    const seq = ++ytLayoutSeq;
    X.layout(menuId, { pageNo: 0, refresh: !!force }).then(function (r) {
      if (seq !== ytLayoutSeq || S.ytChanId !== menuId) return;
      S.ytLayout = {
        menuId: menuId, pageNo: Number(r && r.pageNo) || 0,
        modules: (r && r.modules) || [], total: Number(r && r.total) || 0,
        hasMore: !!(r && r.hasMore), loading: false, err: '', more: false
      };
      if (S.lastPage === 'ycat') repaint(true);
    }, function (e) {
      if (seq !== ytLayoutSeq || S.ytChanId !== menuId) return;
      S.ytLayout = { menuId: menuId, pageNo: 0, modules: [], total: 0, hasMore: false, loading: false, err: errMsg(e), more: false };
      if (S.lastPage === 'ycat') repaint(true);
    });
  }
  function loadYtLayoutMore() {
    const L = S.ytLayout;
    if (!X || !L || L.loading || L.more || !L.hasMore || L.menuId !== S.ytChanId) return;
    const menuId = L.menuId;
    const seq = ++ytLayoutSeq;
    const next = (Number(L.pageNo) || 0) + 1;
    S.ytLayout = Object.assign({}, L, { more: true });
    if (S.lastPage === 'ycat') repaint(true);
    X.layout(menuId, { pageNo: next }).then(function (r) {
      if (seq !== ytLayoutSeq || S.ytChanId !== menuId) return;
      const cur = (S.ytLayout && S.ytLayout.menuId === menuId) ? S.ytLayout : L;
      S.ytLayout = {
        menuId: menuId, pageNo: Number(r && r.pageNo) || next,
        modules: (cur.modules || []).concat((r && r.modules) || []),
        total: Number(r && r.total) || cur.total || 0,
        hasMore: !!(r && r.hasMore), loading: false, err: '', more: false
      };
      if (S.lastPage === 'ycat') repaint(true);
    }, function (e) {
      if (seq !== ytLayoutSeq || S.ytChanId !== menuId) return;
      const cur = (S.ytLayout && S.ytLayout.menuId === menuId) ? S.ytLayout : L;
      S.ytLayout = Object.assign({}, cur, { more: false });
      toast(errMsg(e), 'warn');
      if (S.lastPage === 'ycat') repaint(true);
    });
  }
  function newYtSeriesState(id, subjectId) {
    return {
      id: id, subjectId: subjectId || '', info: null, infoErr: '', infoLoading: false,
      subjects: null, subjectsErr: '', subjectsLoading: false,
      items: [], total: 0, hasMore: false, page: 1, itemsErr: '', itemsLoading: false
    };
  }
  function ensureYtSeries(id, subjectId) {
    if (!X || !id) return;
    if (!S.ytSeries || S.ytSeries.id !== id) S.ytSeries = newYtSeriesState(id, subjectId);
    const st = S.ytSeries;
    if (st.subjectId !== (subjectId || '')) {
      st.subjectId = subjectId || ''; st.items = []; st.total = 0; st.hasMore = false; st.page = 1; st.itemsErr = ''; st.itemsLoading = false;
    }
    if (!st.info && !st.infoLoading && !st.infoErr) {
      st.infoLoading = true;
      X.series(id).then(function (r) {
        if (S.ytSeries !== st) return;
        st.info = r || { id: id }; st.infoLoading = false; st.infoErr = '';
        if (S.lastPage === 'yseries') repaint(true);
      }, function (e) {
        if (S.ytSeries !== st) return;
        st.infoLoading = false; st.infoErr = errMsg(e);
        if (S.lastPage === 'yseries') repaint(true);
      });
    }
    if (!st.subjects && !st.subjectsLoading && !st.subjectsErr) {
      st.subjectsLoading = true;
      X.seriesSubjects(id).then(function (r) {
        if (S.ytSeries !== st) return;
        st.subjects = Array.isArray(r) ? r : []; st.subjectsLoading = false; st.subjectsErr = '';
        if (S.lastPage === 'yseries') repaint(true);
      }, function () {
        if (S.ytSeries !== st) return;
        /* 子分类失败不阻塞合集内专辑列表 */
        st.subjects = []; st.subjectsLoading = false; st.subjectsErr = '';
        if (S.lastPage === 'yseries') repaint(true);
      });
    }
    if (!st.items.length && !st.itemsLoading && !st.itemsErr) loadYtSeriesItems(st, false);
  }
  function loadYtSeriesItems(st, append) {
    if (!X || !st || st.itemsLoading) return;
    if (append && (!st.hasMore || st.items.length >= 300)) return;
    const page = append ? st.page + 1 : 1;
    const subjectId = st.subjectId;
    st.itemsLoading = true; st.itemsErr = '';
    if (append && S.lastPage === 'yseries') repaint(true);
    const p = { page: page };
    if (subjectId) p.firstSubjectId = subjectId;
    X.seriesItems(st.id, p).then(function (r) {
      if (S.ytSeries !== st || st.subjectId !== subjectId) return;
      const list = (r && r.items) || [];
      st.items = append ? st.items.concat(list) : list;
      st.page = page;
      st.total = Number(r && r.total) || st.items.length;
      st.hasMore = !!(r && r.hasMore) && st.items.length < 300;
      st.itemsLoading = false; st.itemsErr = '';
      if (S.lastPage === 'yseries') repaint(true);
    }, function (e) {
      if (S.ytSeries !== st || st.subjectId !== subjectId) return;
      st.itemsLoading = false;
      if (append && st.items.length) toast(errMsg(e), 'warn');
      else st.itemsErr = errMsg(e);
      if (S.lastPage === 'yseries') repaint(true);
    });
  }
  function doYtResolve() {
    if (!X || typeof X.resolveAlbum !== 'function' || S.ytResolveLoading) return;
    const input = String(S.ytResolveInput || '').trim();
    S.ytResolveErr = '';
    if (!input) {
      S.ytResolveErr = '请输入云听专辑 ID 或官方分享链接';
      if (S.lastPage === 'ysearch') repaint(true);
      return;
    }
    S.ytResolveLoading = true;
    if (S.lastPage === 'ysearch') repaint(true);
    X.resolveAlbum(input).then(function (r) {
      S.ytResolveLoading = false;
      const aid = r && (r.albumId || r.id);
      if (!aid) { S.ytResolveErr = '请输入云听专辑 ID 或官方分享链接'; if (S.lastPage === 'ysearch') repaint(true); return; }
      S.ytResolved = [r].concat((S.ytResolved || []).filter(function (x) { return String(x.albumId || x.id) !== String(aid); })).slice(0, 20);
      S.ytResolveInput = '';
      hashTo('#/audiobook/online/yting/album/' + encodeURIComponent(String(aid)));
    }, function (e) {
      S.ytResolveLoading = false;
      S.ytResolveErr = errMsg(e) || '请输入云听专辑 ID 或官方分享链接';
      if (S.lastPage === 'ysearch') repaint(true);
    });
  }
  const YT_OFFICIAL = 'https://www.radio.cn/';
  function openYtOfficial() {
    const url = YT_OFFICIAL;
    if (window.fmNative && typeof window.fmNative.openExternal === 'function') {
      try { window.fmNative.openExternal(url); return; } catch (e) {}
    }
    try { window.open(url, '_blank', 'noopener'); } catch (e) {}
  }

  /* ── 数据加载 ── */
  function ensureHome() {
    if (!X || S.home || S.homeLoading || S.homeErr) return;
    if (xmlyOff()) return;
    S.homeLoading = true; S.homeErr = '';
    const seq = ++homeSeq;
    const pageId = S.homePageId || 0;
    const tabId = S.homeTabId || 0;
    getStatus().then(function (st) {
      if (seq !== homeSeq) return;
      if (!st) { S.homeLoading = false; S.homeErr = S.statusErr || '网络异常，请稍后重试'; repaint(true); return; }
      ensureYtStatus();
      if (st.enabled === false) { S.homeLoading = false; repaint(true); return; }
      ensureCats();
      ensureContinue();
      return X.home({ pageId: pageId, tabId: tabId }).then(function (r) {
        if (seq !== homeSeq) return;
        const res = r || { channels: [], tabs: [], sections: [] };
        S.home = res;
        /* 首次加载后端会回填默认频道/子页签，同步到状态，避免再点当前频道重复请求 */
        if (!S.homePageId && res.pageId) S.homePageId = Number(res.pageId) || 0;
        if (!S.homeTabId && res.tabId) S.homeTabId = Number(res.tabId) || 0;
        S.homeLoading = false; S.homeErr = '';
        /* 榜单速览：失败不打断首页 */
        if (!S.homeRank && !S.homeRankLoading) {
          S.homeRankLoading = true;
          X.ranking({}).then(function (rr) {
            if (seq !== homeSeq) return;
            S.homeRank = rr; S.homeRankLoading = false;
            repaint(true);
          }, function () {
            if (seq !== homeSeq) return;
            S.homeRankLoading = false;
          });
        }
        repaint(true);
      }, function (e) {
        if (seq !== homeSeq) return;
        S.homeLoading = false; S.homeErr = errMsg(e);
        repaint(true);
      });
    });
  }
  function ensureCats() {
    if (!X || xmlyOff() || S.cats || S.catsLoading || S.catsErr) return;
    if (waitXmlyStatus()) return;
    S.catsLoading = true; S.catsErr = '';
    X.categories().then(function (r) {
      S.cats = Array.isArray(r) ? r : [];
      S.catsLoading = false; S.catsErr = '';
      if (!S.catId && S.cats.length) { S.catId = String(S.cats[0].id); }
      repaint(true);
    }, function (e) {
      S.catsLoading = false; S.catsErr = errMsg(e);
      repaint(true);
    });
  }
  function curGroup() {
    const cats = S.cats || [];
    return cats.filter(function (g) { return String(g.id) === String(S.catId); })[0] || null;
  }
  function curChannel() {
    const g = curGroup();
    if (!g || !S.catMeta) return null;
    return (g.channels || []).filter(function (c) { return String(c.metaId) === String(S.catMeta); })[0] || null;
  }
  function ensureContinue() {
    if (!X || xmlyOff() || S.continueLoading) return;
    if (waitXmlyStatus()) return;
    const now = Date.now();
    if (S.continueAt && now - S.continueAt < 30000) return;
    const seq = histSeq;
    S.continueLoading = true;
    X.loadProgress().then(function () {
      if (seq !== histSeq) return;
      if (S.status && S.status.loggedIn) {
        return X.history({ page: 1, pageSize: 20 }).then(function (r) {
          if (seq !== histSeq) return;
          S.cloudHistory = (r && r.items) || [];
          S.cloudMore = !!(r && r.hasMore);
          S.cloudPage = 1;
        }, function () {
          if (seq !== histSeq) return;
          if (!S.cloudHistory) { S.cloudHistory = []; S.cloudMore = false; }
        });
      }
    }).then(function () {
      if (seq !== histSeq) return;
      S.continueLoading = false; S.continueAt = Date.now();
      if (S.lastPage === 'me') repaintMeSoft();
      else if (S.lastPage === 'home') repaint(true);
    }, function () {
      if (seq !== histSeq) return;
      S.continueLoading = false;
      if (S.lastPage === 'me') repaintMeSoft();
      else if (S.lastPage === 'home') repaint(true);
    });
  }
  /* 听更新：聚合已订阅专辑的最新章节（个人数据，不缓存） */
  function loadUpdates(force) {
    if (!X || xmlyOff() || typeof X.updates !== 'function') return Promise.resolve(null);
    if (!(S.status && S.status.loggedIn)) return Promise.resolve(null);
    if (S.me.histBusy || S.me.updatesLoading) return Promise.resolve(null);
    if (S.me.updates && !force) return Promise.resolve(S.me.updates);
    const seq = ++updSeq;
    S.me.updatesLoading = true; S.me.updatesErr = '';
    return X.updates({ limit: 24 }).then(function (r) {
      if (seq !== updSeq) return null;
      S.me.updates = (r && r.items) || [];
      S.me.updatesLoading = false;
      if (S.lastPage === 'me') repaintMeSoft();
      return S.me.updates;
    }, function (e) {
      if (seq !== updSeq) return null;
      S.me.updatesLoading = false;
      S.me.updatesErr = errMsg(e);
      if (!S.me.updates) S.me.updates = [];
      if (S.lastPage === 'me') repaintMeSoft();
      return null;
    });
  }
  /* 我的页刷新：重拉本地进度 + 听更新 + 订阅第 1 页 + 云端历史第 1 页 + 收藏第 1 页 */
  function refreshHistory() {
    if (!X || S.me.histBusy) return Promise.resolve(null);
    const seq = ++histSeq;
    S.me.histBusy = true;
    if (S.lastPage === 'me') repaint(true);
    const finish = function () {
      if (seq !== histSeq) return;
      S.me.histBusy = false; S.me.moreLoading = false; S.continueLoading = false;
      S.continueAt = Date.now();
      if (S.lastPage === 'me') repaint(true);
    };
    const logged = !!(S.status && S.status.loggedIn);
    const tasks = [X.loadProgress ? X.loadProgress() : null];
    if (logged) {
      const lseq = ++likesSeq;
      tasks.push(
        X.history({ page: 1, pageSize: 20 }).then(function (r) {
          if (seq !== histSeq) return;
          S.cloudHistory = (r && r.items) || [];
          S.cloudMore = !!(r && r.hasMore);
          S.cloudPage = 1;
          S.me.history = S.cloudHistory; S.me.historyMore = S.cloudMore; S.me.historyPage = 1;
        }, function (e) { if (seq === histSeq) toast(errMsg(e), 'warn'); }),
        X.updates ? (function () {
          const us = ++updSeq;
          S.me.updatesLoading = false;
          return X.updates({ limit: 24 }).then(function (r) {
            if (seq !== histSeq || us !== updSeq) return;
            S.me.updates = (r && r.items) || [];
            S.me.updatesErr = '';
          }, function (e) {
            if (seq !== histSeq || us !== updSeq) return;
            S.me.updatesErr = errMsg(e);
            toast('刷新失败：' + errMsg(e), 'warn');
          });
        })() : null,
        X.subscriptions ? X.subscriptions({ page: 1, pageSize: 30 }).then(function (r) {
          if (seq !== histSeq) return;
          S.me.subs = (r && r.items) || []; S.me.subsMore = !!(r && r.hasMore); S.me.subsPage = 1;
          (S.me.subs || []).forEach(function (it) { if (it && it.album) S.subscribed[String(it.album.id)] = true; });
        }, function (e) { if (seq === histSeq) toast(errMsg(e), 'warn'); }) : null,
        X.likes ? X.likes({ page: 1, pageSize: 30 }).then(function (r) {
          if (seq !== histSeq || lseq !== likesSeq) return;
          S.me.likes = (r && r.items) || []; S.me.likesMore = !!(r && r.hasMore); S.me.likesPage = 1;
        }, function (e) { if (seq === histSeq) toast(errMsg(e), 'warn'); }) : null
      );
    }
    return Promise.all(tasks).then(finish, finish);
  }
  /* 历史页加载更多：续拉云端历史下一页并与已加载记录合并去重 */
  function loadMoreHistory() {
    if (!X || S.me.moreLoading || S.me.histBusy) return;
    if (!(S.status && S.status.loggedIn)) return;
    const seq = histSeq;
    const p = (Number(S.cloudPage) || 1) + 1;
    S.me.moreLoading = true;
    if (S.lastPage === 'me') repaint(true);
    X.history({ page: p, pageSize: 20 }).then(function (r) {
      if (seq !== histSeq) return;
      const seen = {};
      (S.cloudHistory || []).forEach(function (x) { if (x) seen[String(x.trackId)] = true; });
      const add = ((r && r.items) || []).filter(function (x) { return x && !seen[String(x.trackId)]; });
      S.cloudHistory = (S.cloudHistory || []).concat(add);
      S.cloudMore = !!(r && r.hasMore);
      S.cloudPage = p;
      S.me.moreLoading = false;
      if (S.lastPage === 'me') repaint(true);
    }, function (e) {
      if (seq !== histSeq) return;
      S.me.moreLoading = false;
      toast(errMsg(e), 'warn');
      if (S.lastPage === 'me') repaint(true);
    });
  }
  /* 收藏页刷新：重拉收藏第 1 页 */
  function refreshLikes() {
    if (!X || S.me.likeBusy) return Promise.resolve(null);
    if (!(S.status && S.status.loggedIn)) return Promise.resolve(null);
    const seq = ++likesSeq;
    S.me.likeBusy = true;
    repaintMeSoft();
    return X.likes({ page: 1, pageSize: 30 }).then(function (r) {
      if (seq !== likesSeq) return null;
      S.me.likes = (r && r.items) || [];
      S.me.likesMore = !!(r && r.hasMore);
      S.me.likesPage = 1;
      S.me.loaded = true;
      S.me.err = '';
      S.me.likeBusy = false;
      toast('已刷新收藏');
      repaintMeSoft();
      return S.me.likes;
    }, function (e) {
      if (seq !== likesSeq) return null;
      S.me.likeBusy = false;
      toast('刷新失败：' + errMsg(e), 'warn');
      repaintMeSoft();
      return null;
    });
  }
  function fmtQuota(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    return h + ' 小时 ' + m + ' 分 ' + r + ' 秒';
  }
  function quotaText() {
    if (S.quota && typeof S.quota.remainingSeconds === 'number') return fmtQuota(S.quota.remainingSeconds);
    if (S.quotaLoading) return '查询中…';
    if (S.quotaErr) return '未核验';
    return '未查询';
  }
  function loadQuota() {
    if (!X || xmlyOff() || typeof X.quota !== 'function') return Promise.resolve(null);
    if (S.quotaLoading) return Promise.resolve(null);
    if (!(S.status && S.status.loggedIn)) return Promise.resolve(null);
    const seq = ++quotaSeq;
    S.quotaLoading = true; S.quotaErr = '';
    return X.quota().then(function (q) {
      if (seq !== quotaSeq) return null;
      S.quotaLoading = false;
      S.quota = (q && typeof q === 'object' && typeof q.remainingSeconds === 'number') ? q : null;
      if (S.lastPage === 'me') repaint(true);
      return S.quota;
    }, function (e) {
      if (seq !== quotaSeq) return null;
      S.quotaLoading = false;
      if (e && (e.code === 'login_expired' || e.code === 'login_required')) {
        S.status.loggedIn = false;
        S.me.err = '登录已失效，请管理员重新登录';
        S.quota = null; S.quotaErr = '';
      } else {
        S.quotaErr = errMsg(e);
      }
      if (S.lastPage === 'me') repaint(true);
      return null;
    });
  }
  function claimQuota() {
    if (!X || typeof X.claim !== 'function' || S.claiming) return Promise.resolve(null);
    if (!(S.status && S.status.loggedIn)) return Promise.resolve(null);
    S.claiming = true; S.quotaErr = '';
    return X.claim().then(function (r) {
      S.claiming = false;
      quotaSeq++;
      S.quotaLoading = false;
      S.claimUncertain = false;
      const q = (r && r.quota && typeof r.quota === 'object' && typeof r.quota.remainingSeconds === 'number') ? r.quota : null;
      if (q) S.quota = q;
      const msg = '领取成功' + (q ? '，可用听时 ' + fmtQuota(q.remainingSeconds) : '');
      toast(msg, 'ok');
      if (S.lastPage === 'me') repaint(true);
      return q || r;
    }, function (e) {
      S.claiming = false;
      const code = (e && e.code) || '';
      let msg = errMsg(e);
      if (code === 'reward_rejected') msg = '领取未成功，请在喜马拉雅 App 检查';
      else if (code === 'uncertain') { msg = '请求结果未知，请先在喜马拉雅 App 核对，不要重复领取'; S.claimUncertain = true; }
      S.quotaErr = msg;
      toast(msg, 'warn');
      if (S.lastPage === 'me') repaint(true);
      return null;
    });
  }
  function loadCatalogue(append, refresh) {
    if (!X || xmlyOff() || (S.catLoading && !refresh)) return;
    if (waitXmlyStatus()) return;
    if (!S.catId) { ensureCats(); return; }
    if (append && !S.catHasMore) return;
    const page = append ? S.catPage + 1 : 1;
    const seq = ++catSeq;
    const gid = String(S.catId);
    const mid = String(S.catMeta || '');
    S.catLoading = true; S.catErr = '';
    const params = { sort: S.catSort, page: page, pageSize: 20, refresh: !!refresh };
    if (mid) params.metaId = mid; else params.groupId = gid;
    X.catalogue(params).then(function (r) {
      if (seq !== catSeq) return;
      const list = (r && r.albums) || [];
      S.catAlbums = append ? S.catAlbums.concat(list) : list;
      S.catPage = page; S.catTotal = (r && r.total) || S.catAlbums.length;
      S.catHasMore = !!(r && r.hasMore);
      S.catLoading = false; S.catErr = '';
      repaint(true);
    }, function (e) {
      if (seq !== catSeq) return;
      const msg = errMsg(e);
      S.catLoading = false;
      /* 已有列表时（加载更多 / 刷新失败）错误页会被列表取代，改用 toast 提示，不能静默失败 */
      if (S.catAlbums.length) { S.catErr = ''; toast(msg, 'warn'); }
      else S.catErr = msg;
      repaint(true);
    });
  }
  /* 刷新按钮：分组/子分类列表与当前列表一起绕过缓存重取，避免只刷新专辑而分类仍停在旧缓存 */
  function refreshCats() {
    if (!X || xmlyOff()) return;
    if (waitXmlyStatus()) return;
    const seq = ++catSeq;
    S.catLoading = true; S.catErr = '';
    X.categories({ refresh: true }).then(function (r) {
      if (seq !== catSeq) return;
      const cats = Array.isArray(r) && r.length ? r : (S.cats || []);
      S.cats = cats; S.catsErr = ''; S.catsLoading = false;
      /* 当前分组或子分类可能已下线：回退到默认分组/精选，并同步 hash，避免路由把旧 id 又写回状态 */
      let moved = false;
      const hasGroup = cats.some(function (g) { return String(g.id) === String(S.catId); });
      if (S.catId && !hasGroup) { S.catId = cats.length ? String(cats[0].id) : ''; S.catMeta = ''; moved = true; }
      if (S.catMeta) {
        const g = curGroup();
        const hasMeta = !!(g && (g.channels || []).some(function (c) { return String(c.metaId) === String(S.catMeta); }));
        if (!hasMeta) { S.catMeta = ''; moved = true; }
      }
      if (moved) {
        S.catLoading = false; S.catAlbums = []; S.catTotal = 0; S.catHasMore = false; S.catPage = 1; S.catErr = '';
        const h = S.catId ? '#/audiobook/online/cat/' + encodeURIComponent(S.catId) + (S.catMeta ? '/' + encodeURIComponent(S.catMeta) : '') : '#/audiobook/online/cat';
        if (String(location.hash || '') !== h) { hashTo(h); return; }
        repaint(true);
        return;
      }
      loadCatalogue(false, true);
    }, function (e) {
      if (seq !== catSeq) return;
      const msg = errMsg(e);
      S.catLoading = false;
      if (S.catAlbums.length) { toast(msg, 'warn'); repaint(true); }
      else { S.catErr = msg; repaint(true); }
    });
  }
  function ensureCatPage() {
    ensureCats();
    if (!S.cats) return;
    if (!S.catId && S.cats.length) S.catId = String(S.cats[0].id);
    if (!S.catAlbums.length && !S.catLoading && !S.catErr) loadCatalogue(false);
  }
  /* 榜单默认值：取接口给出的首个一级分类（线上为「全站」）及其首个子榜单，不在前端写死 id */
  function rankDefaults() {
    const cats = Array.isArray(S.rankCats) ? S.rankCats : [];
    const cat = cats[0] || null;
    const tab = cat && Array.isArray(cat.tabs) && cat.tabs[0] ? cat.tabs[0] : null;
    return { cat: cat ? (Number(cat.id) || 0) : 0, rankingId: tab ? (Number(tab.rankingId) || 0) : 0 };
  }
  /* 把路由/状态里的「可省略参数」解析成具体的一级分类与子榜单：
     未指定一级用默认分类；指定了一级但省略二级用该分类首个榜单；显式二级原样保留（交给后端校验） */
  function rankExpect() {
    const cats = Array.isArray(S.rankCats) ? S.rankCats : [];
    const wantCat = Number(S.rankCat) || 0;
    const wantSub = Number(S.rankSub) || 0;
    if (!wantCat) {
      const d = rankDefaults();
      return { cat: d.cat, rankingId: wantSub || d.rankingId };
    }
    if (wantSub) return { cat: wantCat, rankingId: wantSub };
    const cat = cats.filter(function (c) { return Number(c.id) === wantCat; })[0] || null;
    const first = cat && Array.isArray(cat.tabs) && cat.tabs[0] ? (Number(cat.tabs[0].rankingId) || 0) : 0;
    return { cat: wantCat, rankingId: first };
  }
  function rankHasCurrent() {
    const r = S.rank;
    if (!r) return false;
    const exp = rankExpect();
    if (exp.cat && Number(r.categoryId) !== exp.cat) return false;
    if (exp.rankingId && Number(r.rankingId) !== exp.rankingId) return false;
    return true;
  }
  function loadRanking(refresh) {
    if (!X || xmlyOff()) return;
    if (waitXmlyStatus()) return;
    const exp = rankExpect();
    const seq = ++rankSeq;
    S.rankLoading = true; S.rankErr = '';
    const params = { refresh: !!refresh };
    if (exp.cat) params.categoryId = exp.cat;
    if (exp.rankingId) params.rankingId = exp.rankingId;
    return X.ranking(params).then(function (r) {
      if (seq !== rankSeq) return;
      S.rank = r;
      if (r && Array.isArray(r.categories) && r.categories.length) S.rankCats = r.categories;
      S.rankLoading = false; S.rankErr = '';
      repaint(true);
    }, function (e) {
      if (seq !== rankSeq) return;
      S.rankLoading = false;
      const code = (e && e.code) || '';
      const msg = errMsg(e);
      /* 榜单或分类已下线：回退到当前一级分类的首个榜单（无分类时回默认），并同步 hash，
         避免「重试」按钮拿同一个失效 id 反复失败 */
      if (code === 'invalid_ranking_id' || code === 'invalid_ranking_category') {
        const cats = Array.isArray(S.rankCats) ? S.rankCats : [];
        const curCat = Number(S.rankCat) || 0;
        const curSub = Number(S.rankSub) || 0;
        let target = rankDefaults();
        if (code === 'invalid_ranking_category') {
          target = rankDefaults();
        } else if (cats.length) {
          const cat = cats.filter(function (c) { return Number(c.id) === curCat; })[0] || cats[0];
          const first = cat && Array.isArray(cat.tabs) && cat.tabs[0] ? (Number(cat.tabs[0].rankingId) || 0) : 0;
          target = { cat: Number(cat.id) || 0, rankingId: first };
        } else if (curCat) {
          /* 分类未知（首次加载就带失效 rankingId）：保留一级分类，交给后端回退到该分类首个榜单 */
          target = { cat: curCat, rankingId: 0 };
        }
        if (curCat !== target.cat || curSub !== target.rankingId) {
          S.rankCat = target.cat; S.rankSub = target.rankingId; S.rank = null; S.rankErr = '';
          const h = '#/audiobook/online/rank' + (target.cat ? '/' + encodeURIComponent(String(target.cat)) : '') +
            (target.rankingId ? '/' + encodeURIComponent(String(target.rankingId)) : '');
          if (String(location.hash || '') !== h) hashTo(h); else repaint(true);
          return;
        }
      }
      /* 已有当前榜单时（刷新失败）不把错误页盖上去，旧榜单保留并 toast 提示 */
      if (rankHasCurrent()) { S.rankErr = ''; toast(msg, 'warn'); }
      else S.rankErr = msg;
      repaint(true);
    });
  }
  function ensureRankPage() {
    if (!X || S.rankLoading || S.rankErr) return;
    if (!rankHasCurrent()) loadRanking();
  }
  function hotBoxHtml() {
    if (S.hotLoading && !S.hot) return '<div class="xa-sinline-loading"><span class="xa-spin" aria-hidden="true"></span><span>正在加载热搜…</span></div>';
    if (S.hotErr && !S.hot) return '<div class="xa-sinline-err"><span>热搜加载失败：' + esc(S.hotErr) + '</span>' +
      '<button type="button" class="xa-sinline-retry" data-xa="retry-hot">重试</button></div>';
    if (S.hot && S.hot.length) {
      return '<div class="xa-chips xa-hot-chips">' + S.hot.map(function (w) {
        return '<button type="button" class="xa-chip" data-xa="search-word" data-q="' + esc(w.word) + '">' + esc(w.displayWord || w.word) + '</button>';
      }).join('') + '</div>';
    }
    return '<div class="xa-sinline-empty">暂无热搜词</div>';
  }
  function paintHotBox() {
    const box = document.querySelector('.xa-view [data-xa-hot-box]');
    if (box) box.innerHTML = hotBoxHtml();
  }
  function loadHot() {
    if (!X || xmlyOff() || S.hot || S.hotLoading || S.hotErr) return;
    if (waitXmlyStatus()) return;
    const seq = ++S.hotSeq;
    S.hotLoading = true; S.hotErr = '';
    paintHotBox();
    X.hotwords().then(function (r) {
      if (seq !== S.hotSeq) return;
      S.hot = Array.isArray(r) ? r : [];
      S.hotLoading = false;
      paintHotBox();
    }, function (e) {
      if (seq !== S.hotSeq) return;
      S.hotLoading = false; S.hotErr = errMsg(e);
      paintHotBox();
    });
  }
  function dedupeById(list, key) {
    const seen = Object.create(null);
    const out = [];
    (list || []).forEach(function (x) {
      const id = String((x && (key === 'uid' ? x.uid : (x.id != null ? x.id : x.trackId))) || '');
      if (!id || seen[id]) return;
      seen[id] = 1;
      out.push(x);
    });
    return out;
  }
  function mergeSearch(prev, next) {
    if (!prev) return next;
    const out = Object.assign({}, next);
    [['albums', 'id'], ['tracks', 'id'], ['anchors', 'uid']].forEach(function (pair) {
      const k = pair[0], key = pair[1];
      if (Array.isArray(prev[k])) out[k] = dedupeById(prev[k].concat(Array.isArray(next[k]) ? next[k] : []), key);
    });
    return out;
  }
  function doSearch(page, append) {
    if (!X || xmlyOff()) return;
    if (waitXmlyStatus()) return;
    const q = String(S.searchQ || '').trim();
    if (!q) return;
    const kind = S.searchKind || 'all';
    const p = append ? (S.searchPage + 1) : 1;
    const seq = ++S.searchSeq;
    S.searchLoading = true; S.searchErr = '';
    if (!append) { S.searchRes = null; S.searchPage = 1; S.searchHasMore = false; }
    repaint(true);
    X.search(q, { kind: kind, page: p, pageSize: 20 }).then(function (r) {
      if (seq !== S.searchSeq) return;
      r = r || { kind: kind, albums: [], tracks: [], anchors: [], totals: {}, total: 0 };
      S.searchRes = mergeSearch(append ? S.searchRes : null, r);
      S.searchPage = p;
      const list = kind === 'album' ? (r.albums || []) : (kind === 'track' ? (r.tracks || []) : (kind === 'user' ? (r.anchors || []) : []));
      S.searchHasMore = kind !== 'all' && list.length >= 20;
      S.searchLoading = false; S.searchErr = '';
      if (S.lastPage === 'search') repaint(true);
    }, function (e) {
      if (seq !== S.searchSeq) return;
      const msg = errMsg(e);
      S.searchLoading = false;
      if (append && S.searchRes) { S.searchErr = ''; toast(msg, 'warn'); }
      else S.searchErr = msg;
      if (S.lastPage === 'search') repaint(true);
    });
  }
  function ensureAlbum(id, yt) {
    if (!X || !id) return;
    const isYt = !!yt;
    if (!isYt && xmlyOff()) return;
    if (!isYt && waitXmlyStatus()) return;
    if (S.albumId !== id || !!S.albumYt !== isYt) {
      S.albumId = id; S.albumYt = isYt; S.album = null; S.albumTracks = []; S.albumErr = ''; S.albumLoading = false;
      S.albumTrackErr = ''; S.albumHasMore = false; S.albumTotal = 0; S.albumPage = 1;
      S.albumDescOpen = false; S.related = null; S.relatedErr = ''; S.relatedLoading = false; S.albumOpen = 0;
      S.albumTab = 'list'; S.albumComments = null; S.albumCommentsErr = ''; S.albumCommentsLoading = false;
      S.albumCommentsHasMore = false; S.albumCommentsPage = 1; S.albumCommentsTotal = 0; S.albumCommentsAvg = 0; S.albumCommentsScoreSum = 0; S.albumCommentsScoreCount = 0; S.albumCommentsSeq++;
      S.anchorFollowed = null; S.anchorSelf = false; S.albumFollowBusy = false;
      if (S.multi) S.multi = null;
    }
    if (!S.progressShown) {
      S.progressShown = true;
      const lp = isYt ? X.loadProgress(false, 'yting') : X.loadProgress();
      lp.then(function () { if (S.lastPage === 'album' || S.lastPage === 'yalbum') repaint(true); }, function () {});
    }
    if (!S.album && !S.albumInfoLoading && !S.albumErr) {
      S.albumInfoLoading = true;
      X.album(id, isYt ? { source: 'yting' } : undefined).then(function (a) {
        S.album = a || { id: id };
        S.albumInfoLoading = false; S.albumErr = '';
        repaint(true);
        if (isYt) return;
        /* 关注态：等状态就绪（直链进入时 S.status 可能还没拿到），已登录且有主播 uid 时查一下（失败忽略，按钮仍可点击切换） */
        const an = S.album && S.album.anchor;
        const anUid = anchorIdOf((an && an.uid) || (S.album && S.album.uid));
        getStatus().then(function (st) {
          if (S.albumId !== id || !(st && st.loggedIn)) return;
          if (anUid) {
            X.anchorFollowState(anUid).then(function (r) {
              if (S.albumId !== id) return;
              S.anchorSelf = !!(r && r.self);
              S.anchorFollowed = !!(r && r.following);
              if (S.lastPage === 'album') repaint(true);
            }, function () {});
          }
          /* 订阅态：看订阅列表是否包含本专辑（失败忽略） */
          if (!Object.keys(S.subscribed).length) {
            X.subscriptions({ page: 1, pageSize: 50 }).then(function (r) {
              ((r && r.items) || []).forEach(function (it) { if (it && it.album) S.subscribed[String(it.album.id)] = true; });
              if (S.lastPage === 'album') repaint(true);
            }, function () {});
          }
        });
      }, function (e) {
        S.albumInfoLoading = false; S.albumErr = errMsg(e);
        repaint(true);
      });
    }
    if (!S.albumTracks.length && !S.albumLoading && !S.albumTrackErr) loadAlbumTracks(false, isYt);
    if (isYt) return;
    /* 找相似 / 评价按页签懒加载；专辑自带评分时不预取评价，仅缺评分时拉第一页补头部统计 */
    if (S.albumTab === 'similar' && !S.related && !S.relatedLoading && !S.relatedErr) {
      S.relatedLoading = true;
      X.related(id).then(function (r) {
        S.related = r || { recommendations: [], anchorAlbums: [] };
        S.relatedLoading = false;
        if (S.lastPage === 'album') repaint(true);
      }, function (e) {
        S.relatedLoading = false; S.relatedErr = errMsg(e);
        if (S.lastPage === 'album') repaint(true);
      });
    }
    if ((S.albumTab === 'comments' || (S.album && !(Number(S.album.score) > 0))) &&
        !S.albumComments && !S.albumCommentsLoading && !S.albumCommentsErr) loadAlbumComments(false);
  }
  function loadAlbumComments(append) {
    if (!X || !S.albumId || S.albumCommentsLoading) return;
    if (append && (!S.albumCommentsHasMore || (S.albumComments && S.albumComments.length >= 100))) return;
    const seq = S.albumCommentsSeq;
    const page = append ? S.albumCommentsPage + 1 : 1;
    S.albumCommentsLoading = true; S.albumCommentsErr = '';
    if (S.lastPage === 'album') repaint(true);
    X.albumComments(S.albumId, { page: page, pageSize: 10 }).then(function (r) {
      if (seq !== S.albumCommentsSeq) return;
      const list = (r && r.comments) || [];
      S.albumComments = append ? (S.albumComments || []).concat(list) : list;
      S.albumCommentsPage = page;
      const total = Number(r && (r.total != null ? r.total : r.totalCount)) || 0;
      S.albumCommentsTotal = total;
      if (!append) { S.albumCommentsScoreSum = 0; S.albumCommentsScoreCount = 0; }
      const rc = Number(r && r.scoreCount) || 0;
      const ra = Number(r && r.avgScore) || 0;
      if (rc > 0) { S.albumCommentsScoreSum += ra * rc; S.albumCommentsScoreCount += rc; }
      S.albumCommentsAvg = S.albumCommentsScoreCount > 0
        ? Math.round((S.albumCommentsScoreSum / S.albumCommentsScoreCount) * 10) / 10
        : 0;
      S.albumCommentsHasMore = !!(r && r.hasMore) && S.albumComments.length < 100;
      S.albumCommentsLoading = false; S.albumCommentsErr = '';
      if (S.lastPage === 'album') repaint(true);
    }, function (e) {
      if (seq !== S.albumCommentsSeq) return;
      S.albumCommentsLoading = false;
      if (append && S.albumComments) { S.albumCommentsErr = ''; toast(errMsg(e), 'warn'); }
      else S.albumCommentsErr = errMsg(e);
      if (S.lastPage === 'album') repaint(true);
    });
  }
  function loadAlbumTracks(append, yt) {
    if (!X || !S.albumId || S.albumLoading) return;
    const isYt = yt != null ? !!yt : !!S.albumYt;
    const cap = isYt ? 100 : 400;
    if (append && (!S.albumHasMore || S.albumTracks.length >= cap)) return;
    const page = append ? S.albumPage + 1 : 1;
    const pageSize = isYt ? 5 : 50;
    S.albumLoading = true; S.albumTrackErr = '';
    X.albumTracks(S.albumId, { asc: S.albumAsc, page: page, pageSize: pageSize, source: isYt ? 'yting' : 'xmly' }).then(function (r) {
      const list = (r && r.tracks) || [];
      S.albumTracks = append ? S.albumTracks.concat(list) : list;
      S.albumPage = page;
      S.albumTotal = (r && r.total) || S.albumTracks.length;
      S.albumHasMore = !!(r && r.hasMore) && list.length > 0 && S.albumTracks.length < cap;
      S.albumLoading = false; S.albumTrackErr = '';
      repaint(true);
    }, function (e) {
      S.albumLoading = false; S.albumTrackErr = errMsg(e);
      repaint(true);
    });
  }
  function loadMe(force) {
    if (!X || xmlyOff() || !S.status || !S.status.loggedIn) return;
    if (S.me.loading) return;
    if (S.me.loaded && !force) return;
    S.me.loading = true; S.me.err = '';
    const lseq = likesSeq;
    X.profile().then(function (p) {
      S.me.profile = p || {};
      /* 资料页拿到的头像/昵称同步给头部与「我的」 */
      if (S.status && S.status.loggedIn) {
        if (!S.status.avatar && S.me.profile.avatar) S.status.avatar = S.me.profile.avatar;
        if (!S.status.nickname && S.me.profile.nickname) S.status.nickname = S.me.profile.nickname;
      }
    }, function (e) {
      if (e && (e.code === 'login_expired' || e.code === 'login_required')) {
        S.me.err = '登录已失效，请管理员重新登录';
        S.status.loggedIn = false;
      } else { S.me.err = errMsg(e); }
    }).then(function () {
      return Promise.all([
        X.subscriptions({ page: 1, pageSize: 30 }).then(function (r) {
          S.me.subs = (r && r.items) || []; S.me.subsMore = !!(r && r.hasMore);
          S.me.subs.forEach(function (it) { if (it && it.album) S.subscribed[String(it.album.id)] = true; });
        }, function (e) { if (!S.me.subs) S.me.subs = []; if (!S.me.err) S.me.err = errMsg(e); }),
        X.likes({ page: 1, pageSize: 30 }).then(function (r) {
          if (lseq !== likesSeq) return;
          S.me.likes = (r && r.items) || []; S.me.likesMore = !!(r && r.hasMore);
        }, function (e) { if (!S.me.likes) S.me.likes = []; if (!S.me.err) S.me.err = errMsg(e); })
      ]);
    }).then(function () {
      S.me.loading = false; S.me.loaded = true;
      if (S.lastPage === 'me') repaintMeSoft();
    });
  }
  function loadMeMore(kind) {
    if (S.me.moreLoading) return;
    S.me.moreLoading = true;
    let fn;
    if (kind === 'subs') {
      const p = S.me.subsPage + 1;
      fn = X.subscriptions({ page: p, pageSize: 30 }).then(function (r) {
        const list = (r && r.items) || [];
        S.me.subs = (S.me.subs || []).concat(list);
        S.me.subsPage = p; S.me.subsMore = !!(r && r.hasMore);
        list.forEach(function (it) { if (it && it.album) S.subscribed[String(it.album.id)] = true; });
      });
    } else if (kind === 'likes') {
      const p = S.me.likesPage + 1;
      const lseq = likesSeq;
      fn = X.likes({ page: p, pageSize: 30 }).then(function (r) {
        if (lseq !== likesSeq) return;
        S.me.likes = (S.me.likes || []).concat((r && r.items) || []);
        S.me.likesPage = p; S.me.likesMore = !!(r && r.hasMore);
      });
    } else {
      const p = S.me.historyPage + 1;
      fn = X.history({ page: p, pageSize: 20 }).then(function (r) {
        S.me.history = (S.me.history || []).concat((r && r.items) || []);
        S.me.historyPage = p; S.me.historyMore = !!(r && r.hasMore);
      });
    }
    fn.then(function () { S.me.moreLoading = false; repaint(true); }, function (e) {
      S.me.moreLoading = false; toast(errMsg(e)); repaint(true);
    });
  }

  /* ── 播放 ── */
  function ytTrackBlocked(it) {
    return !!(it && it.source === 'yting' && (it.isPaid || it.free === false));
  }
  function playItems(items, idx) {
    if (!X || !Array.isArray(items) || !items.length) return;
    const picked = idx != null ? items[idx] : null;
    if (ytTrackBlocked(picked)) { toast('该内容为付费或 VIP 内容，请前往云听官方 App 收听', 'warn'); return; }
    /* 云听付费章节不进播放队列 */
    const safe = items.filter(function (it) { return !ytTrackBlocked(it); });
    if (!safe.length) { toast('没有可播放的免费章节', 'warn'); return; }
    const list = safe.map(function (it) { return X.buildTrack(it); }).filter(function (t) { return t.trackId; });
    if (!list.length) return;
    let wantIdx = safe.indexOf(picked);
    if (wantIdx < 0) wantIdx = Math.max(0, Math.min(list.length - 1, Number(idx) || 0));
    const want = list[wantIdx];
    const cur = P.current;
    const same = !!(cur && (cur.xmly || cur.yting) && String(cur.id) === String(want.id) && P.media && P.media.src && !P.media.error);
    if (same) { P.toggle(); return; }
    try { X.pushRecent(want); } catch (e) {}
    S.continueAt = 0;
    if (want.yting) S.ytContinueAt = 0;
    P.setQueue(list, wantIdx, { autoplay: true });
    syncPlaying();
    if (isPhone() && FM.ui.openSheet) { try { FM.ui.openSheet(); } catch (e) {} }
    setTimeout(function () { if (S.lastPage === 'home' || S.lastPage === 'album' || S.lastPage === 'yhome' || S.lastPage === 'yalbum' || S.lastPage === 'me' || S.lastPage === 'anchor') repaint(true); }, 600);
  }
  function openTrackMenu(t, list, fallbackAlbumId) {
    if (!t) return;
    if (ytTrackBlocked(t)) { toast('该内容为付费或 VIP 内容，请前往云听官方 App 收听', 'warn'); return; }
    const tid = normId(t.trackId != null ? t.trackId : t.id);
    const isYt = !!(t.yting || t.source === 'yting');
    const arr = Array.isArray(list) && list.length ? list.filter(function (x) { return !ytTrackBlocked(x); }) : [t];
    let idx = arr.indexOf(t);
    if (idx < 0) {
      idx = arr.findIndex(function (x) { return normId(x.trackId != null ? x.trackId : x.id) === tid; });
    }
    if (idx < 0) idx = 0;
    if (isYt) {
      openSheetMenu(t.title || '章节', [
        { label: '播放', icon: 'play', onClick: function () { playItems(arr, idx); } },
        { label: '下一首播放', icon: 'list', onClick: function () { P.playNext([X.buildTrack(t)]); toast('已设为下一首播放'); } },
        { label: '加入播放队列', icon: 'plus', onClick: function () { P.addToQueue([X.buildTrack(t)]); toast('已加入播放队列'); } }
      ]);
      return;
    }
    const liked = S.me.likes && S.me.likes.some(function (x) { return normId(x.trackId) === tid; });
    openSheetMenu(t.title || '章节', [
      { label: '播放', icon: 'play', onClick: function () { playItems(arr, idx); } },
      { label: '下一首播放', icon: 'list', onClick: function () { P.playNext([X.buildTrack(t)]); toast('已设为下一首播放'); } },
      { label: '加入播放队列', icon: 'plus', onClick: function () { P.addToQueue([X.buildTrack(t)]); toast('已加入播放队列'); } },
      { label: '下载这一集', icon: 'download', onClick: function () { downloadTracks([t]); } },
      { label: liked ? '取消收藏' : '收藏这一集', icon: liked ? 'heart-fill' : 'heart', onClick: function () {
        if (!S.status || !S.status.loggedIn) { if (canLogin()) openLoginModal(); else toast('由管理员统一登录后共享收藏'); return; }
        X.like(tid, t.albumId || fallbackAlbumId || '', !liked).then(function () {
          S.me.loaded = false; toast(liked ? '已取消收藏' : '已收藏'); repaint(true);
        }, function (e) { toast(errMsg(e), 'warn'); });
      } }
    ]);
  }
  function syncPlaying() {
    const refs = FM.ui && FM.ui.refs;
    const root = refs && refs.view && refs.view.querySelector ? refs.view : document;
    const cur = P.current;
    const curTid = (cur && (cur.xmly || cur.yting)) ? String(cur.trackId) : '';
    const curSrc = cur && cur.yting ? 'yting' : 'xmly';
    const playing = !!(cur && (cur.xmly || cur.yting) && P.playing);
    const isOn = function (el) {
      if (!curTid || String(el.getAttribute('data-xa-tid')) !== curTid) return false;
      const src = el.getAttribute('data-xa-src') || 'xmly';
      return src === curSrc;
    };
    Array.prototype.forEach.call(root.querySelectorAll('[data-xa-tid]'), function (el) {
      if (el.classList.contains('xa-ch')) return;
      const on = isOn(el);
      el.classList.toggle('on', !!on);
      const btn = el.querySelector('.xa-row-play');
      if (btn) btn.innerHTML = icon(on && playing ? 'pause' : 'play');
    });
    const chs = root.querySelectorAll('.xa-ch[data-xa-tid]');
    Array.prototype.forEach.call(chs, function (el) {
      const on = isOn(el);
      const idx = el.querySelector('.xa-ch-idx');
      if (!idx) return;
      if (on) {
        if (!idx.querySelector('.xa-eqbars')) idx.innerHTML = '<span class="xa-eqbars"><i></i><i></i><i></i></span>';
      } else if (idx.querySelector('.xa-eqbars')) {
        idx.textContent = el.getAttribute('data-xa-idx') || '';
      }
    });
  }
  let playerBound = false;
  function bindPlayer() {
    if (playerBound || !P || !P.on) return;
    playerBound = true;
    P.on('track', function () { setTimeout(syncPlaying, 0); });
    P.on('state', function () { syncPlaying(); });
  }

  /* ── 弹层（挂 body，路由切换时清掉） ── */
  function destroyGeetest() {
    const L = S.login;
    const gt = L.gt;
    L.gt = null; L.gtReady = false; L.gtLoading = false;
    if (gt && gt.destroy) { try { gt.destroy(); } catch (e) {} }
  }
  /* 安卓返回键：只收最上层的一个喜马拉雅浮层（多选抽屉 > 操作表 > 确认框 > 登录框），
     返回 true 表示这一下被浮层消化了；没有浮层返回 false，交给 ui.js 继续做页面返回 */
  function closeTopLayer() {
    if (S.multi) { S.multi = null; repaint(true); return true; }
    if (document.getElementById('xaPopRoot')) { removeEl('xaPopRoot'); return true; }
    const order = ['xaSheetRoot', 'xaConfirmRoot', 'xaLoginRoot'];
    for (let i = 0; i < order.length; i++) {
      const el = document.getElementById(order[i]);
      if (!el) continue;
      if (order[i] === 'xaLoginRoot') { removeEl('xaLoginRoot'); S.login.modal = null; }
      else if (el.parentNode) el.parentNode.removeChild(el);
      return true;
    }
    return false;
  }
  function closeLayers() {
    ['xaLoginRoot', 'xaConfirmRoot', 'xaSheetRoot', 'xaDrawerRoot', 'xaPopRoot'].forEach(function (id) {
      const el = document.getElementById(id);
      if (el && el.parentNode) el.parentNode.removeChild(el);
    });
    if (S.login.ticker) { clearInterval(S.login.ticker); S.login.ticker = 0; }
    destroyGeetest();
    S.login.captcha = null; S.login.challengeId = '';
    const w = document.getElementById('xaGtBox');
    if (w) w.innerHTML = '';
  }
  function removeEl(id) {
    const el = document.getElementById(id);
    if (el && el.parentNode) el.parentNode.removeChild(el);
    if (id === 'xaLoginRoot') {
      destroyGeetest();
      if (S.login.ticker) { clearInterval(S.login.ticker); S.login.ticker = 0; }
    }
  }
  function toast(msg, type) {
    if (FM.ui && FM.ui.toast) FM.ui.toast(msg, type);
  }
  function openConfirm(opt) {
    removeEl('xaConfirmRoot');
    const root = document.createElement('div');
    root.id = 'xaConfirmRoot';
    root.className = 'xa-mask';
    root.innerHTML = '<div class="xa-modal" role="dialog" aria-modal="true">' +
      '<div class="xa-modal-h"><b>' + esc(opt.title || '确认') + '</b></div>' +
      '<div class="xa-modal-note">' + esc(opt.message || '') + '</div>' +
      '<div class="xa-aacts" style="margin-top:16px">' +
        '<button type="button" class="xa-btn sec" data-xa-cf="cancel" style="flex:1">' + esc(opt.cancelText || '取消') + '</button>' +
        '<button type="button" class="xa-btn ' + (opt.danger ? 'danger' : 'pri') + '" data-xa-cf="ok" style="flex:1">' + esc(opt.okText || '确定') + '</button>' +
      '</div></div>';
    document.body.appendChild(root);
    return new Promise(function (resolve) {
      root.addEventListener('click', function (e) {
        const b = e.target.closest('[data-xa-cf]');
        if (!b && e.target !== root) return;
        const ok = !!b && b.getAttribute('data-xa-cf') === 'ok';
        removeEl('xaConfirmRoot');
        resolve(ok);
      });
    });
  }
  function openSheetMenu(title, items) {
    removeEl('xaSheetRoot');
    const root = document.createElement('div');
    root.id = 'xaSheetRoot';
    root.className = 'xa-sheet-mask';
    root.innerHTML = '<div class="xa-sheet" role="menu">' +
      (title ? '<h4>' + esc(title) + '</h4>' : '') +
      (items || []).map(function (it, i) {
        return '<button type="button" class="xa-sheet-item' + (it.danger ? ' danger' : '') + '" data-xa-sheet="' + i + '">' +
          (it.icon ? icon(it.icon) : '') + '<span>' + esc(it.label) + '</span></button>';
      }).join('') +
      '<button type="button" class="xa-sheet-cancel" data-xa-sheet="cancel">取消</button></div>';
    document.body.appendChild(root);
    root.addEventListener('click', function (e) {
      const b = e.target.closest('[data-xa-sheet]');
      if (!b) { if (e.target === root) removeEl('xaSheetRoot'); return; }
      const v = b.getAttribute('data-xa-sheet');
      removeEl('xaSheetRoot');
      if (v === 'cancel') return;
      const it = (items || [])[Number(v)];
      if (it && it.onClick) { try { it.onClick(); } catch (err) { toast((err && err.message) || '操作失败', 'warn'); } }
    });
  }

  /* 行内「更多」悬浮菜单：右侧纯文字卡片，点空白处收起（挂在 .xa-view 内，跟随主题令牌） */
  function openPopMenu(anchor, items) {
    removeEl('xaPopRoot');
    if (!anchor || !items || !items.length) return;
    const viewEl = anchor.closest('.xa-view') || document.body;
    const root = document.createElement('div');
    root.id = 'xaPopRoot';
    root.className = 'xa-pop-mask';
    root.innerHTML = '<div class="xa-pop-menu" role="menu" aria-label="更多操作">' + items.map(function (it, i) {
      return '<button type="button" role="menuitem" data-xa-pop="' + i + '"' + (it.disabled ? ' class="is-off" aria-disabled="true"' : '') + '>' + esc(it.label) + '</button>';
    }).join('') + '</div>';
    viewEl.appendChild(root);
    const menu = root.querySelector('.xa-pop-menu');
    const row = anchor.closest('.xa-lrow, .xa-hitem, .xa-uprow') || anchor;
    const vr = viewEl.getBoundingClientRect();
    const rr = row.getBoundingClientRect();
    const w = 156;
    const h = items.length * 44 + 8;
    const vw = window.innerWidth || 390, vh = window.innerHeight || 844;
    const minW = Math.min(vr.width || vw, vw);
    let left = minW - w - 8;
    if (left < 8) left = 8;
    let top = rr.top - vr.top + 48;
    if (rr.top + 48 + h > vh - 8 && rr.top - h > 8) top = rr.top - vr.top - h + 8;
    if (top < 8) top = 8;
    menu.style.left = Math.round(left) + 'px';
    menu.style.top = Math.round(top) + 'px';
    root.addEventListener('click', function (e) {
      const b = e.target.closest('[data-xa-pop]');
      if (!b || !root.contains(b)) { removeEl('xaPopRoot'); return; }
      if (b.classList.contains('is-off')) return;
      const it = items[Number(b.getAttribute('data-xa-pop'))];
      removeEl('xaPopRoot');
      if (it && it.onClick) { try { it.onClick(); } catch (err) { toast((err && err.message) || '操作失败', 'warn'); } }
    });
    root.addEventListener('contextmenu', function (e) { e.preventDefault(); removeEl('xaPopRoot'); });
    return root;
  }
  function toggleLikeTrack(t, tid, albumId, on, source) {
    if (!S.status || !S.status.loggedIn) { if (canLogin()) openLoginModal(); else toast('由管理员统一登录后共享收藏'); return; }
    X.like(tid, albumId, on).then(function () {
      if (on) {
        if (Array.isArray(S.me.likes) && !S.me.likes.some(function (x) { return normId(x.trackId) === tid; })) {
          S.me.likes = [Object.assign({}, t, { trackId: tid, albumId: albumId || (t && t.albumId) || '' })].concat(S.me.likes);
        }
        toast('已收藏');
      } else {
        if (Array.isArray(S.me.likes)) {
          S.me.likes = S.me.likes.filter(function (x) { return normId(x.trackId) !== tid; });
        }
        toast('已取消收藏');
      }
      if (S.lastPage === 'me') repaint(true);
    }, function (e) { toast(errMsg(e), 'warn'); });
  }
  /* 收藏 / 历史行尾菜单：播放 / 加入播放队列 / 下一集播放 / 下载 / 查看专辑 / 取消收藏（或收藏） */
  function openTrackPopMenu(anchor, t, list, fallbackAlbumId, source) {
    if (!t) return;
    const tid = normId(t.trackId != null ? t.trackId : t.id);
    const arr = Array.isArray(list) && list.length ? list : [t];
    let idx = arr.findIndex(function (x) { return normId(x.trackId != null ? x.trackId : x.id) === tid; });
    if (idx < 0) idx = 0;
    const albumId = normId(t.albumId || fallbackAlbumId || '');
    const liked = source === 'likes' || (Array.isArray(S.me.likes) && S.me.likes.some(function (x) { return normId(x.trackId) === tid; }));
    openPopMenu(anchor, [
      { label: '播放', onClick: function () { playItems(arr, idx); } },
      { label: '加入播放队列', onClick: function () { P.addToQueue([X.buildTrack(t)]); toast('已加入播放队列'); } },
      { label: '下一集播放', onClick: function () { P.playNext([X.buildTrack(t)]); toast('已设为下一集播放'); } },
      { label: '下载', onClick: function () { downloadTracks([t]); } },
      { label: '查看专辑', disabled: !albumId, onClick: function () { if (!albumId) return; hashTo('#/audiobook/online/album/' + encodeURIComponent(albumId)); } },
      { label: liked ? '取消收藏' : '收藏', onClick: function () { toggleLikeTrack(t, tid, albumId, !liked, source); } }
    ]);
  }

  /* ── 登录弹窗（短信 + 极验 v4，兜底导入凭据） ── */
  function loadGeetestScript() {
    return new Promise(function (resolve, reject) {
      if (window.initGeetest4) { resolve(window.initGeetest4); return; }
      let s = document.getElementById('xaGtScript');
      if (!s) {
        s = document.createElement('script');
        s.id = 'xaGtScript';
        s.src = 'https://static.geetest.com/v4/gt4.js';
        s.async = true;
        document.head.appendChild(s);
      }
      let done = false;
      const ok = function () {
        if (done) return; done = true;
        if (window.initGeetest4) resolve(window.initGeetest4);
        else reject(new Error('极验脚本不可用'));
      };
      /* 失败时把 script 标签摘掉：点重试时能重新拉一次，不会卡在已失败的旧标签上 */
      const bad = function () {
        if (done) return; done = true;
        try { if (s && s.parentNode) s.parentNode.removeChild(s); } catch (e) {}
        reject(new Error('加载极验脚本失败'));
      };
      s.addEventListener('load', ok);
      s.addEventListener('error', bad);
      setTimeout(function () { if (!done && window.initGeetest4) ok(); else if (!done) bad(); }, 8000);
    });
  }
  function loginMsg(modal, msg, cls) {
    const el = modal && modal.querySelector('.xa-login-msg');
    if (!el) return;
    el.textContent = msg || '';
    el.className = 'xa-msg xa-login-msg' + (cls ? ' ' + cls : '');
  }
  function loginBusy(modal, on) {
    S.login.busy = !!on;
    if (!modal) return;
    Array.prototype.forEach.call(modal.querySelectorAll('button'), function (b) {
      if (on) b.disabled = true;
    });
    paintLoginButtons(modal);
  }
  function paintLoginButtons(modal) {
    if (!modal) return;
    const L = S.login;
    const smsBtn = modal.querySelector('#xaSmsBtn');
    const codeBtn = modal.querySelector('#xaCodeBtn');
    const now = Date.now();
    if (L.busy) {
      Array.prototype.forEach.call(modal.querySelectorAll('button'), function (b) { b.disabled = true; });
      return;
    }
    Array.prototype.forEach.call(modal.querySelectorAll('button'), function (b) { b.disabled = false; });
    if (L.cooldownUntil > now) {
      const sec = Math.ceil((L.cooldownUntil - now) / 1000);
      if (smsBtn) { smsBtn.disabled = true; smsBtn.textContent = '重新发送 ' + sec + 's'; }
      if (codeBtn) { codeBtn.disabled = true; codeBtn.textContent = '重新发送 ' + sec + 's'; }
    } else {
      if (smsBtn) { smsBtn.disabled = !L.captcha; smsBtn.textContent = L.challengeId ? '重新发送' : '发送验证码'; }
      if (codeBtn) { codeBtn.disabled = false; codeBtn.textContent = '发送验证码'; }
    }
    const loginBtn = modal.querySelector('#xaLoginBtn');
    if (loginBtn) loginBtn.disabled = !(L.challengeId && L.expiresAt > now);
    const expEl = modal.querySelector('#xaExpire');
    if (expEl) {
      if (L.challengeId && L.expiresAt > now) {
        const s = Math.ceil((L.expiresAt - now) / 1000);
        expEl.textContent = '验证码 ' + Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2) + ' 后过期';
      } else expEl.textContent = '';
    }
  }
  function startLoginTicker() {
    const L = S.login;
    if (L.ticker) clearInterval(L.ticker);
    L.ticker = setInterval(function () {
      const modal = L.modal;
      if (!modal || !modal.isConnected) { clearInterval(L.ticker); L.ticker = 0; return; }
      paintLoginButtons(modal);
    }, 500);
  }
  function resetCaptchaUi(modal, text) {
    const L = S.login;
    L.captcha = null;
    const box = modal && modal.querySelector('#xaGtBox');
    if (box) box.innerHTML = '';
    const st = modal && modal.querySelector('#xaGeeState');
    if (st) { st.textContent = text || '未验证'; st.style.color = 'var(--xa-dim)'; }
    paintLoginButtons(modal);
  }
  function startGeetest(modal) {
    const box = modal.querySelector('#xaGtBox');
    const st = modal.querySelector('#xaGeeState');
    if (!box) return;
    const L = S.login;
    const cid = L.captchaId || (S.status && S.status.captcha && S.status.captcha.captcha_id) || '';
    if (!cid) { loginMsg(modal, '缺少安全验证配置，请使用导入登录凭据'); return; }
    loginMsg(modal, '');
    /* 已经初始化过（例如发完短信要再验证一次）：bind 模式下直接 showCaptcha 拉起验证框 */
    const showReady = function () {
      if (!L.gt || !L.gtReady) return false;
      try {
        if (L.captcha) {
          L.captcha = null;
          if (L.gt.reset) L.gt.reset();
          paintLoginButtons(modal);
        }
        L.gt.showCaptcha();
      } catch (e) { return false; }
      return true;
    };
    if (showReady()) {
      if (st) { st.textContent = '请完成验证'; st.style.color = 'var(--xa-dim)'; }
      box.innerHTML = '<span class="xa-sub">请在弹出的验证框内完成验证</span>';
      return;
    }
    if (L.gtLoading) return;
    /* 走到这里说明旧实例要么已销毁，要么 showCaptcha 失败：清干净再重新初始化 */
    if (L.gt) destroyGeetest();
    L.gtLoading = true;
    box.innerHTML = '<span class="xa-sub">正在加载安全验证…</span>';
    if (st) { st.textContent = '加载中'; st.style.color = 'var(--xa-dim)'; }
    let failed = false;
    let ready = false;
    const fail = function (msg, stateText) {
      if (failed) return;
      failed = true; ready = false;
      destroyGeetest();
      if (!modal.isConnected) return;
      if (st) { st.textContent = stateText || '不可用'; st.style.color = 'var(--xa-danger)'; }
      box.innerHTML = '<span class="xa-sub">' + esc(msg) + '，可重试或改用下方「导入登录凭据」</span>';
      loginMsg(modal, msg + '，请重试或使用下方「导入登录凭据」');
      openImportSection(modal);
    };
    loadGeetestScript().then(function (init) {
      if (!modal.isConnected) { L.gtLoading = false; return; }
      try {
        init({
          captchaId: cid,
          product: 'bind',
          language: 'zho',
          /* 页面可能是 http:// 或 Electron 的 fm://，固定 https 避免极验按非 https 协议拼错资源地址 */
          protocol: 'https://',
          onError: function (err) {
            const code = err && (err.code || err.error_code);
            fail('安全验证加载失败' + (code ? '（' + code + '）' : ''), '加载失败');
          },
          offlineCb: function () { fail('安全验证服务暂不可用', '服务不可用'); }
        }, function (captcha) {
          if (!modal.isConnected) { if (captcha && captcha.destroy) { try { captcha.destroy(); } catch (e) {} } return; }
          L.gt = captcha;   /* gtLoading 保持到 onReady / fail，期间重复点击不会再初始化一次 */
          captcha.onReady(function () {
            ready = true;
            L.gtReady = true; L.gtLoading = false;
            if (st) { st.textContent = '请完成验证'; st.style.color = 'var(--xa-dim)'; }
            box.innerHTML = '<span class="xa-sub">请在弹出的验证框内完成验证</span>';
            /* bind（隐藏按钮式）下 appendTo 无效，必须 onReady 后调用 showCaptcha 才会弹出验证框 */
            try { captcha.showCaptcha(); } catch (e) {}
          }).onSuccess(function () {
            let v = null;
            try { v = captcha.getValidate(); } catch (e) {}
            if (!v) { loginMsg(modal, '安全验证未返回结果，请重试'); return; }
            S.login.captcha = Object.assign({ captcha_id: cid }, v);
            if (st) { st.textContent = '已完成'; st.style.color = 'var(--xa-ok)'; }
            box.innerHTML = '';
            loginMsg(modal, '');
            paintLoginButtons(modal);
          }).onError(function () {
            fail('安全验证失败', '验证失败');
          }).onClose(function () {
            if (!S.login.captcha && st) st.textContent = '未验证';
          });
        });
      } catch (e) {
        fail('安全验证初始化失败', '不可用');
      }
    }, function () {
      L.gtLoading = false;
      fail('安全验证组件加载失败（可能离线）', '不可用');
    });
    /* 极验初始化偶尔既不回调也不报错：超时兜底，别让界面一直停在「加载中」 */
    setTimeout(function () {
      if (ready || failed || !modal.isConnected) return;
      fail('安全验证加载超时', '加载超时');
    }, 12000);
  }
  function openImportSection(modal) {
    const sec = modal && modal.querySelector('#xaImportSec');
    if (sec) sec.hidden = false;
  }
  function sendSms(modal) {
    const L = S.login;
    const phone = (modal.querySelector('#xaPhone').value || '').trim();
    if (!/^\+?[0-9]{6,18}$/.test(phone)) { loginMsg(modal, '请输入正确的手机号'); return; }
    if (!L.captcha) { loginMsg(modal, '请先完成安全验证'); return; }
    if (Date.now() < L.cooldownUntil) return;
    loginMsg(modal, '');
    loginBusy(modal, true);
    L.challengeId = '';
    X.loginSms(phone, L.captcha).then(function (r) {
      loginBusy(modal, false);
      L.challengeId = (r && r.challenge_id) || '';
      const cool = Number(r && r.retry_after_seconds) || 180;
      const exp = Number(r && r.expires_in_seconds) || 600;
      L.cooldownUntil = Date.now() + cool * 1000;
      L.expiresAt = Date.now() + exp * 1000;
      loginMsg(modal, '验证码已发送，请注意查收短信', 'ok');
      /* 一次安全验证只能发送一次：重置验证组件，冷却结束后重发需重新验证 */
      resetCaptchaUi(modal, '本次验证已使用');
      const code = modal.querySelector('#xaCode');
      if (code) { code.focus(); }
      paintLoginButtons(modal);
      startLoginTicker();
    }, function (e) {
      loginBusy(modal, false);
      loginMsg(modal, errMsg(e));
      if (e && (e.code === 'captcha_reused' || e.code === 'invalid_captcha')) resetCaptchaUi(modal, '请重新验证');
      paintLoginButtons(modal);
    });
  }
  function verifySms(modal) {
    const L = S.login;
    const code = (modal.querySelector('#xaCode').value || '').trim();
    if (!/^[0-9]{4,8}$/.test(code)) { loginMsg(modal, '请输入短信验证码'); return; }
    if (!L.challengeId) { loginMsg(modal, '请先获取短信验证码'); return; }
    if (L.expiresAt && Date.now() > L.expiresAt) { loginMsg(modal, '验证码已过期，请重新发送'); L.challengeId = ''; paintLoginButtons(modal); return; }
    loginMsg(modal, '');
    loginBusy(modal, true);
    X.loginVerify(L.challengeId, code).then(function (r) {
      loginBusy(modal, false);
      removeEl('xaLoginRoot'); L.modal = null;
      afterAuthChange(r && r.nickname);
    }, function (e) {
      loginBusy(modal, false);
      loginMsg(modal, errMsg(e));
      if (e && (e.code === 'challenge_expired' || e.code === 'too_many_attempts' || e.code === 'challenge_invalid')) {
        L.challengeId = ''; L.captcha = null;
        const box = modal.querySelector('#xaGtBox'); if (box) box.innerHTML = '';
        const st = modal.querySelector('#xaGeeState'); if (st) { st.textContent = '未验证'; st.style.color = 'var(--xa-dim)'; }
      }
      paintLoginButtons(modal);
    });
  }
  function importCreds(modal) {
    const cred = (modal.querySelector('#xaImportCred').value || '').trim();
    const dev = (modal.querySelector('#xaImportDev').value || '').trim();
    if (!cred) { loginMsg(modal, '请粘贴登录凭据（uid&token 或完整 Cookie）'); return; }
    loginMsg(modal, '');
    loginBusy(modal, true);
    X.importCred(cred, dev).then(function (r) {
      loginBusy(modal, false);
      removeEl('xaLoginRoot'); S.login.modal = null;
      afterAuthChange(r && r.nickname);
    }, function (e) {
      loginBusy(modal, false);
      loginMsg(modal, errMsg(e));
    });
  }
  function afterAuthChange(nick) {
    resetXmlyData();
    S.status = null;
    closeLayers();
    /* 清空后再拿一次状态并刷新当前页 */
    getStatus(true).then(function () {
      if (S.lastPage === 'me' || S.lastPage === 'album') repaint(false);
      else repaint(true);
      if (S.lastPage === 'me') ensureMeMaybe();
    });
    toast(nick ? ('已登录喜马拉雅：' + nick) : '已登录喜马拉雅');
  }
  function ensureMeMaybe() {
    if (S.status && S.status.loggedIn && S.lastPage === 'me' && !S.me.loaded && !S.me.loading) loadMe(false);
  }
  function openLoginModal() {
    /* 账号是站点共享账号：登录弹窗仅管理员可见可操作 */
    if (!canLogin()) { toast('只有管理员可以登录喜马拉雅'); return; }
    removeEl('xaLoginRoot');
    const L = S.login;
    destroyGeetest();
    L.captcha = null; L.challengeId = ''; L.cooldownUntil = 0; L.expiresAt = 0;
    getStatus().then(function () {
      const root = document.createElement('div');
      root.id = 'xaLoginRoot';
      root.className = 'xa-mask';
      root.innerHTML = '<div class="xa-modal" role="dialog" aria-modal="true" aria-label="登录喜马拉雅">' +
        '<div class="xa-modal-h"><b>登录喜马拉雅</b><button type="button" class="xa-iconbtn" data-xa-login="close" aria-label="关闭">' + icon('close') + '</button></div>' +
        '<div class="xa-modal-note">登录后全站共用该账号的订阅、历史与收听进度；仅管理员可操作。</div>' +
        '<div class="xa-field"><div class="xa-label">手机号</div>' +
          '<div class="xa-input"><input id="xaPhone" type="tel" inputmode="numeric" maxlength="18" autocomplete="tel" placeholder="输入喜马拉雅绑定手机号"></div></div>' +
        '<div class="xa-field"><div class="xa-label">安全验证 <span class="xa-sub" id="xaGeeState">未验证</span></div>' +
          '<div id="xaGtBox" class="xa-gee-box"></div>' +
          '<button type="button" class="xa-btn sec sm" data-xa-login="captcha" style="margin-top:8px;width:100%">' + icon('check') + '进行安全验证</button></div>' +
        '<div class="xa-field"><div class="xa-label">短信验证码 <span class="xa-sub" id="xaExpire"></span></div>' +
          '<div class="xa-input"><input id="xaCode" type="text" inputmode="numeric" maxlength="8" autocomplete="one-time-code" placeholder="输入短信验证码">' +
            '<button type="button" class="r" id="xaSmsBtn" data-xa-login="sms">发送验证码</button></div></div>' +
        '<div class="xa-msg xa-login-msg" role="status"></div>' +
        '<button type="button" class="xa-btn pri full" id="xaLoginBtn" data-xa-login="verify">登录</button>' +
        '<div class="xa-div">或</div>' +
        '<button type="button" class="xa-import" data-xa-login="toggle-import">导入登录凭据' + icon('down') + '</button>' +
        '<div id="xaImportSec" hidden>' +
          '<div class="xa-field"><div class="xa-label">登录凭据</div>' +
            '<div class="xa-input xa-textarea"><textarea id="xaImportCred" placeholder="粘贴 uid&token 或完整 Cookie（含 1&amp;_token 与 1&amp;_device）"></textarea></div></div>' +
          '<div class="xa-field"><div class="xa-label">设备 ID（可选）</div>' +
            '<div class="xa-input"><input id="xaImportDev" type="text" maxlength="128" placeholder="Cookie 里没有 1&_device 时填写"></div></div>' +
          '<button type="button" class="xa-btn sec" data-xa-login="import" style="margin-top:12px;width:100%">导入并验证</button>' +
        '</div>' +
        '<div class="xa-modal-foot">凭据仅加密保存在服务端，手机号不回显、不写日志。</div>' +
        '</div>';
      document.body.appendChild(root);
      L.modal = root;
      const modal = root.querySelector('.xa-modal');
      root.addEventListener('click', function (e) { if (e.target === root) { removeEl('xaLoginRoot'); L.modal = null; } });
      modal.addEventListener('click', function (e) {
        const b = e.target.closest('[data-xa-login]');
        if (!b) return;
        const act = b.getAttribute('data-xa-login');
        if (act === 'close') { removeEl('xaLoginRoot'); L.modal = null; }
        else if (act === 'captcha') startGeetest(modal);
        else if (act === 'sms') sendSms(modal);
        else if (act === 'verify') verifySms(modal);
        else if (act === 'toggle-import') { const s = modal.querySelector('#xaImportSec'); if (s) s.hidden = !s.hidden; }
        else if (act === 'import') importCreds(modal);
      });
      const phone = modal.querySelector('#xaPhone');
      if (phone) phone.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); startGeetest(modal); }
      });
      const code = modal.querySelector('#xaCode');
      if (code) code.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); verifySms(modal); }
      });
      paintLoginButtons(modal);
      if (S.status && S.status.loggedIn) {
        loginMsg(modal, '当前已登录，可重新登录替换账号', 'ok');
      }
    });
    return Promise.resolve();
  }

  /* ── 频道头部 ── */
  const XA_AVATAR_FALLBACK = 'assets/xmly/avatar-default.svg';
  /* 已登录且有头像时用用户头像（status 缺头像则回落资料页）；未登录 / 头像缺失时统一用兜底图 */
  function avatarSrcOf(st, profile) {
    if (!st || !st.loggedIn) return XA_AVATAR_FALLBACK;
    const avatar = st.avatar || (profile && profile.avatar) || '';
    return avatar || XA_AVATAR_FALLBACK;
  }
  function channelHead(mode, sub) {
    mode = mode === 'local' ? 'local' : (mode === 'yting' ? 'yting' : 'online');
    if (!S.ytStatusLoaded && X && typeof X.ytingStatus === 'function' && !S.ytStatusLoading) {
      setImmediateSafe(function () { ensureYtStatus(); });
    }
    if (mode !== 'yting' && !S.status && X && typeof X.status === 'function' && !S.statusLoading && !S.statusErr) {
      setImmediateSafe(function () { ensureXmlyStatus(); });
    }
    const isYt = mode === 'yting';
    /* 云听首页的调用方（加载态 / 关闭态 / 首页）不传 sub：默认按云听首页算，保证「精选」页签能命中选中态 */
    const page = pageOf(sub && sub.length ? sub : (isYt ? ['yting'] : []));
    const tabs = isYt ? [['', '精选'], ['cat', '分类']] : [['', '精选'], ['cat', '分类'], ['rank', '排行'], ['me', '我的']];
    const avatarSrc = avatarSrcOf(S.status, S.me && S.me.profile);
    /* 本地右上角直接复用首页品牌图标（.logo-mark 唱片星球简化版） */
    const tabHtml = tabs.map(function (t) {
      const on = isYt
        ? ((t[0] === '' && page === 'yhome') || (t[0] !== '' && page === 'y' + t[0]))
        : (mode === 'online' && ((t[0] === '' && page === 'home') || t[0] === page));
      return '<button type="button" class="' + (on ? 'on' : '') + '" data-xa="' + (isYt ? 'yt-tab' : 'tab') + '" data-to="' + t[0] + '">' + t[1] + '</button>';
    }).join('');
    const rightIcon = mode === 'online'
      ? '<button type="button" class="xa-ava" data-xa="tab" data-to="me" aria-label="我的" title="我的"><img src="' + esc(avatarSrc) + '" alt="" data-avatar-fallback="' + XA_AVATAR_FALLBACK + '"></button>'
      : (isYt ? '' : '<span class="xa-logo" role="img" aria-label="星海 FM" title="星海 FM"><img class="logo-mark" src="assets/logo-mark.svg" alt=""></span>');
    const headTabs = (mode === 'online' || isYt)
      ? '<nav class="xa-seg" aria-label="有声书频道">' + tabHtml + '</nav>' : '';
    const note = isYt
      ? (S.ytEnabled ? '免费内容 · 来自云听' : '云听内容已关闭')
      : (mode === 'online'
        ? (xmlyOff() ? '喜马拉雅内容已关闭' : '免费内容 · 来自喜马拉雅')
        : '本地文件 · 收藏与下载');
    const wrapOpen = '<div class="xa-view xa-view-embed">';
    return wrapOpen + '<div class="xa-head">' +
      /* 一级切换参考广播频道「中央台 / 地方台」：喜马拉雅 / 云听 / 本地有声书 */
      '<nav class="xa-scope" aria-label="有声书频道">' +
        ((!xmlyOff() || mode === 'online')
          ? '<button type="button" class="' + (mode === 'online' ? 'on' : '') + '" data-xa="lv1" data-to="online">喜马拉雅</button>' : '') +
        ((S.ytEnabled || isYt)
          ? '<button type="button" class="' + (isYt ? 'on' : '') + '" data-xa="lv1" data-to="yting">云听</button>' : '') +
        '<button type="button" class="' + (mode === 'local' ? 'on' : '') + '" data-xa="lv1" data-to="local">本地有声书</button>' +
      '</nav>' +
      '<span class="xa-head-note">' + note + '</span>' +
      '<span class="xa-hacts">' +
        '<button type="button" class="xa-ico" data-xa="open-search" aria-label="搜索" title="搜索">' + icon('search') + '</button>' +
        rightIcon +
      '</span>' +
    '</div>' +
    /* 二级页签（精选 / 分类 / 排行 / 我的）单独一行，不与一级来源页签并排 */
    headTabs +
    (mode === 'online' || isYt ? '<nav class="xa-mseg" aria-label="有声书频道">' + tabHtml + '</nav>' : '') +
    '</div>';
  }
  function subHead(title, right, opts) {
    const o = opts || {};
    return '<div class="xa-subhead">' +
      '<button type="button" class="xa-ico dark" data-xa="' + (o.backAct || 'back') + '" aria-label="返回" title="返回">' + icon('arr-back') + '</button>' +
      '<span class="xa-title">' + esc(title) + '</span>' +
      (right || '') +
      '</div>';
  }

  /* ── 通用片段 ── */
  function albumCardHtml(a, opts) {
    const o = opts || {};
    const id = String(a.id || '');
    return '<button type="button" class="xa-card" data-xa="' + (o.act || 'album') + '" data-id="' + esc(id) + '">' +
      coverHtml(a, '', { title: a.title || '' }) +
      '<span class="xa-name">' + esc(a.title || '') + '</span>' +
      '<span class="xa-meta">' + esc([a.artist, (a.total ? a.total + ' 集' : (a.playCount ? fmtCount(a.playCount) + ' 播放' : ''))].filter(Boolean).join(' · ')) + '</span>' +
    '</button>';
  }
  function albumRowHtml(a, opts) {
    const o = opts || {};
    const id = String(a.id || '');
    return '<button type="button" class="xa-row click" data-xa="album" data-id="' + esc(id) + '">' +
      (o.rank ? '<span class="xa-rank' + (o.rank <= 3 ? ' top' : '') + '">' + o.rank + '</span>' : '') +
      coverHtml(a, 's48', { title: a.title || '' }) +
      '<span class="xa-row-info"><span class="xa-row-t">' + esc(a.title || '') + '</span>' +
        '<span class="xa-row-s">' + esc([a.artist, a.total ? a.total + ' 集' : '', a.playCount ? fmtCount(a.playCount) + ' 次播放' : ''].filter(Boolean).join(' · ')) + '</span></span>' +
      '<span class="xa-row-r">' + icon('chevron') + '</span>' +
    '</button>';
  }
  function trackRowHtml(t, opts) {
    const o = opts || {};
    const tid = normId(t.trackId != null ? t.trackId : t.id);
    const dur = Number(t.duration) || 0;
    const extra = o.extra || '';
    const sub = [t.artist, t.albumTitle, dur ? fmtDur(dur) : ''].filter(Boolean).join(' · ');
    return '<div class="xa-row" data-xa-tid="' + esc(tid) + '">' +
      '<button type="button" class="xa-row click xa-row-main" data-xa="play-track" data-id="' + esc(tid) + '" data-album="' + esc(t.albumId || '') + '" style="flex:1;border:0;padding:0;background:none;text-align:left;display:flex;align-items:center;gap:12px;min-width:0">' +
        coverHtml(t, 's48', { title: t.title || '' }) +
        '<span class="xa-row-info"><span class="xa-row-t">' + esc(t.title || '') + '</span><span class="xa-row-s">' + esc(sub + (extra ? ' · ' + extra : '')) + '</span></span>' +
      '</button>' +
      '<span class="xa-row-r"><button type="button" class="xa-pbtn sm xa-row-play" data-xa="play-track" data-id="' + esc(tid) + '" data-album="' + esc(t.albumId || '') + '" aria-label="播放">' + icon('play') + '</button></span>' +
    '</div>';
  }
  function loadingHtml(text) {
    return '<div class="xa-loading"><span class="xa-spin" aria-hidden="true"></span><span>' + esc(text || '正在加载…') + '</span></div>';
  }
  function emptyHtml(iconName, title, desc, acts) {
    return '<div class="xa-empty">' + icon(iconName || 'headphones') + '<b>' + esc(title || '暂无内容') + '</b>' +
      (desc ? '<p>' + esc(desc) + '</p>' : '') +
      (acts ? '<div class="xa-empty-acts">' + acts + '</div>' : '') + '</div>';
  }
  function errStateHtml(e, retryAct) {
    return emptyHtml('refresh', '加载失败', e || '网络异常，请稍后重试',
      '<button type="button" class="xa-btn pri sm" data-xa="' + (retryAct || 'retry') + '">' + icon('refresh') + '重试</button>' +
      '<button type="button" class="xa-btn sec sm" data-xa="lv1" data-to="local">去本地资源库</button>');
  }
  function needLoginHint() {
    return '<div class="xa-empty">' + icon('users') + '<b>尚未登录喜马拉雅</b>' +
      '<p>' + (canLogin() ? '登录后可查看订阅、收藏与云端收听记录；账号全站共用。' : '由管理员统一登录，普通用户可浏览免费内容与本地资源库。') + '</p>' +
      (canLogin() ? '<div class="xa-empty-acts"><button type="button" class="xa-btn pri" data-xa="open-login">' + icon('key') + '登录喜马拉雅</button></div>' : '') +
      '</div>';
  }

  /* 继续收听：本地最近 + 本地进度 + 云端历史 */
  function continueItems() {
    const out = {};
    let recent = [];
    try { recent = X.recent ? X.recent() : []; } catch (e) { recent = []; }
    recent.forEach(function (r) {
      const tid = normId(r.trackId);
      if (!tid) return;
      const p = X.progressOf ? X.progressOf(tid) : null;
      out[tid] = {
        trackId: tid, albumId: normId(r.albumId), title: r.title || '未命名', artist: r.artist || '',
        albumTitle: r.album || '', cover: r.cover || '',
        duration: Number((p && p.d) || r.duration) || 0,
        position: p ? Number(p.p) || 0 : 0,
        done: !!(p && p.done), updatedAt: Number(r.at) || 0, trackIdText: ''
      };
    });
    (S.cloudHistory || []).forEach(function (h) {
      const tid = normId(h.trackId);
      if (!tid) return;
      const ms = (Number(h.updatedAt) || 0) * 1000;
      const cur = out[tid];
      if (cur && cur.updatedAt >= ms) return;
      out[tid] = {
        trackId: tid, albumId: normId(h.albumId), title: h.title || (cur && cur.title) || '未命名',
        artist: (cur && cur.artist) || '', albumTitle: h.albumTitle || (cur && cur.albumTitle) || '',
        cover: h.cover || (cur && cur.cover) || '',
        duration: Number(h.duration || (cur && cur.duration)) || 0,
        position: Number(h.position) || 0, done: false, updatedAt: ms
      };
    });
    return Object.keys(out).map(function (k) { return out[k]; })
      .sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
  }
  function continueCardHtml(it) {
    const pct = it.duration > 0 ? Math.max(0, Math.min(100, Math.round(it.position * 100 / it.duration))) : 0;
    const sub = it.done ? '已听完 · 共 ' + (it.duration ? fmtDur(it.duration) : '—')
      : (it.position > 0 ? '已听 ' + pct + '% · 上次听到 ' + fmtDur(it.position) : (it.artist || it.albumTitle || '喜马拉雅有声书'));
    return '<button type="button" class="xa-cont" data-xa="play-history" data-tid="' + esc(it.trackId) + '">' +
      coverHtml(it, 's48', { title: it.title }) +
      '<span class="xa-cont-info"><span class="xa-cont-t">' + esc(it.title) + '</span>' +
        '<span class="xa-cont-s">' + esc(sub) + '</span>' +
        '<span class="xa-bar"><i style="width:' + pct + '%"></i></span></span>' +
      '<span class="xa-pbtn sm" aria-hidden="true">' + icon('play') + '</span></button>';
  }

  /* ── 收听历史（我的-历史）：按自然日分组 + 本地搜索过滤 ── */
  function historyDayStart(d) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }
  function historyDayLabel(ms) {
    if (!ms) return '更早';
    const d = new Date(ms), now = new Date();
    const diff = Math.round((historyDayStart(now) - historyDayStart(d)) / 86400000);
    if (diff === 0) return '今天';
    if (diff === 1) return '昨天';
    return (d.getFullYear() === now.getFullYear() ? '' : d.getFullYear() + '年') + (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }
  function historyGroups(items, timeKey) {
    const field = timeKey || 'updatedAt';
    const out = [], map = {};
    (items || []).forEach(function (it) {
      const ms = Number(it[field]) || 0;
      let key = 'older';
      if (ms) {
        const d = new Date(ms);
        key = d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
      }
      let g = map[key];
      if (!g) { g = { key: key, label: historyDayLabel(ms), items: [] }; map[key] = g; out.push(g); }
      g.items.push(it);
    });
    return out;
  }
  function historyFiltered() {
    const all = continueItems();
    const q = String(S.me.histQ || '').trim().toLowerCase();
    if (!q) return all;
    return all.filter(function (it) {
      return [it.title, it.albumTitle, it.artist].join(' ').toLowerCase().indexOf(q) >= 0;
    });
  }
  function historyItemHtml(it) {
    const dur = Number(it.duration) || 0;
    let pos = Number(it.position) || 0;
    if (pos < 0) pos = 0;
    if (it.done && dur > 0) pos = dur;
    if (dur > 0 && pos > dur) pos = dur;
    const pct = dur > 0 ? Math.max(0, Math.min(100, Math.round(pos * 100 / dur))) : 0;
    const sub = it.albumTitle || it.artist || '';
    const prog = dur > 0 ? ('已听 ' + fmtDur(pos) + ' / ' + fmtDur(dur))
      : (pos > 0 ? '已听 ' + fmtDur(pos) : (it.done ? '已听完' : ''));
    return '<div class="xa-hitem" data-xa-tid="' + esc(it.trackId) + '">' +
      '<button type="button" class="xa-hmain" data-xa="play-history" data-tid="' + esc(it.trackId) + '">' +
        coverHtml(it, 's56', { title: it.title }) +
        '<span class="xa-hinfo">' +
          '<span class="xa-ht">' + esc(it.title || '未命名') + '</span>' +
          (sub ? '<span class="xa-hs">' + esc(sub) + '</span>' : '') +
          (prog ? '<span class="xa-hp">' + esc(prog) + '</span>' : '') +
          (dur > 0 ? '<span class="xa-hbar"><i style="width:' + pct + '%"></i></span>' : '') +
        '</span>' +
      '</button>' +
      '<button type="button" class="xa-hmore" data-xa="hist-menu" data-tid="' + esc(it.trackId) + '" aria-label="更多操作" title="更多操作">' + icon('more') + '</button>' +
    '</div>';
  }
  function historyListHtml() {
    const q = String(S.me.histQ || '').trim();
    const items = historyFiltered();
    if (!items.length) {
      if (S.me.loading || !S.me.loaded || S.continueLoading) return loadingHtml('正在加载收听记录…');
      if (q) return emptyHtml('search', '没有找到相关记录', '换个关键词试试，支持按标题与专辑名搜索。');
      return emptyHtml('clock', '还没有收听记录', '播放过的章节会出现在这里（本地与云端合并）。');
    }
    let html = historyGroups(items).map(function (g) {
      return '<section class="xa-hgroup"><h3 class="xa-hgh">' + esc(g.label) + '</h3>' +
        g.items.map(historyItemHtml).join('') + '</section>';
    }).join('');
    if (!q && S.cloudMore) html += moreBtnHtml('me-more-history', S.cloudMore, S.me.moreLoading);
    return html;
  }

  /* ── 收藏（我的-收藏）：本地搜索过滤 + 三行信息行 + 悬浮更多菜单 ── */
  function likesFiltered() {
    const all = Array.isArray(S.me.likes) ? S.me.likes : [];
    const q = String(S.me.histQ || '').trim().toLowerCase();
    if (!q) return all;
    return all.filter(function (t) {
      return [t.title, t.albumTitle, t.artist].join(' ').toLowerCase().indexOf(q) >= 0;
    });
  }
  function likesRowHtml(t) {
    const tid = normId(t.trackId != null ? t.trackId : t.id);
    const dur = Number(t.duration) || 0;
    return '<div class="xa-lrow" data-xa-tid="' + esc(tid) + '">' +
      '<button type="button" class="xa-lmain" data-xa="play-track" data-id="' + esc(tid) + '" data-album="' + esc(t.albumId || '') + '">' +
        coverHtml(t, 's56', { title: t.title || '' }) +
        '<span class="xa-linfo">' +
          '<span class="xa-lt">' + esc(t.title || '未命名') + '</span>' +
          (t.artist ? '<span class="xa-ls">' + esc(t.artist) + '</span>' : '') +
          (dur > 0 ? '<span class="xa-lm">' + esc(fmtDur(dur)) + '</span>' : '') +
        '</span>' +
      '</button>' +
      '<button type="button" class="xa-lmore" data-xa="like-menu" data-id="' + esc(tid) + '" aria-label="更多操作" title="更多操作">' + icon('more') + '</button>' +
    '</div>';
  }
  function likesListHtml() {
    const q = String(S.me.histQ || '').trim();
    const items = likesFiltered();
    if (!items.length) {
      if (S.me.loading || !S.me.loaded) return loadingHtml('正在加载收藏…');
      if (q) return emptyHtml('search', '没有找到相关收藏', '换个关键词试试，支持按标题、专辑与主播搜索。');
      return emptyHtml('heart', '还没有收藏的声音', '播放时点更多可以收藏喜欢的声音（需登录）。');
    }
    let html = '<div class="xa-llist">' + items.map(likesRowHtml).join('') + '</div>';
    if (!q) html += moreBtnHtml('me-more-likes', S.me.likesMore, S.me.moreLoading);
    return html;
  }

  /* 首页频道 pageTab 二级页签（参考 XMPlus：频道页有多个子页签时显示） */
  function homeTabsHtml(tabs, activeId) {
    if (!Array.isArray(tabs) || tabs.length < 2) return '';
    return '<div class="xa-tabs">' + tabs.map(function (t) {
      const on = String(t.id) === String(activeId);
      return '<button type="button" class="' + (on ? 'on' : '') + '" data-xa="home-tab" data-id="' + esc(t.id) + '">' + esc(t.title) + '</button>';
    }).join('') + '</div>';
  }

  /* ── 首页（精选） ── */
  function viewHome() {
    if (xmlyOff()) return xmlyDisabledHtml();
    if (S.statusErr && !S.status) {
      return channelHead('online') + errStateHtml(S.statusErr, 'retry-status');
    }
    if (!S.home && S.homeLoading) return channelHead('online') + loadingHtml('正在加载推荐内容…');
    if (!S.home && S.homeErr) return channelHead('online') + errStateHtml(S.homeErr, 'retry-home');
    if (!S.home) return channelHead('online') + loadingHtml('正在加载推荐内容…');
    const H = S.home;
    let body = '';
    const cont = continueItems();
    if (cont.length) {
      body += '<section class="xa-sec"><div class="xa-sech"><h2 class="xa-h">继续收听</h2>' +
        '<button type="button" class="xa-more" data-xa="goto" data-to="me">全部' + icon('chevron') + '</button></div>' +
        '<div class="xa-scroll">' + cont.slice(0, 12).map(continueCardHtml).join('') + '</div></section>';
    }
    /* 频道页签（喜马拉雅首页多个 subPage 时）+ 二级页签一起吸顶，切换分类后列表更新仍能直接看到导航 */
    let homeNav = '';
    if (H.channels && H.channels.length > 1) {
      homeNav += '<div class="xa-chips">' + H.channels.map(function (c) {
        return '<button type="button" class="xa-chip' + (String(c.pageId) === String(H.pageId) ? ' on' : '') + '" data-xa="home-page" data-id="' + esc(c.pageId) + '">' + esc(c.title || '推荐') + '</button>';
      }).join('') + '</div>';
    }
    homeNav += homeTabsHtml(H.tabs, H.tabId || S.homeTabId);
    if (homeNav) body += '<div class="xa-navpin xa-navpin-home">' + homeNav + '</div>';
    (H.sections || []).forEach(function (sec) {
      const albums = sec.albums || [];
      if (!albums.length) return;
      const key = String(sec.title || '') + '|' + (albums[0] ? albums[0].id : '');
      const expanded = !!S.homeExpanded[key];
      const limit = expanded ? albums.length : (isPhone() ? 6 : 12);
      const shown = albums.slice(0, limit);
      body += '<section class="xa-sec"><div class="xa-sech"><h2 class="xa-h">' + esc(sec.title || '推荐专辑') + '</h2>' +
        (albums.length > limit || expanded
          ? '<button type="button" class="xa-more" data-xa="home-expand" data-key="' + esc(key) + '">' + (expanded ? '收起' : '查看全部') + icon('chevron') + '</button>'
          : '') + '</div>' +
        '<div class="xa-grid">' + shown.map(function (a) { return albumCardHtml(a); }).join('') + '</div></section>';
    });
    if (S.homeRank && S.homeRank.albums && S.homeRank.albums.length) {
      body += '<section class="xa-sec"><div class="xa-sech"><h2 class="xa-h">' + esc(S.homeRank.title || '热播榜') + '</h2>' +
        '<button type="button" class="xa-more" data-xa="tab" data-to="rank">完整榜单' + icon('chevron') + '</button></div>' +
        '<div class="xa-list">' + S.homeRank.albums.slice(0, 5).map(function (a, i) { return albumRowHtml(a, { rank: i + 1 }); }).join('') + '</div></section>';
    }
    if (!(H.sections || []).length && !cont.length) {
      body = emptyHtml('headphones', '暂无推荐内容', '可以换个时间刷新，或去分类与排行看看。',
        '<button type="button" class="xa-btn pri sm" data-xa="retry-home">' + icon('refresh') + '刷新推荐</button>');
    }
    return channelHead('online') + body;
  }

  /* ── 分类 ── */
  function subChipsHtml(g) {
    if (!g) return '';
    /* 按 URL 里的 metaId 判断选中，不能只看 curChannel()：未知 metaId 时它返回 null，
       会把「精选」误高亮，而列表其实是该未知子分类的 */
    const picked = String(S.catMeta || '');
    return '<div class="xa-subchips">' +
      '<button type="button" class="xa-chip xa-chip-feat' + (!picked ? ' on' : '') + '" data-xa="cat-sub" data-id="">' +
        '<svg class="i xa-sp" aria-hidden="true"><use href="#i-sparkle"/></svg><span>精选</span></button>' +
      (g.channels || []).map(function (c) {
        return '<button type="button" class="xa-chip' + (picked && String(c.metaId) === picked ? ' on' : '') + '" data-xa="cat-sub" data-id="' + esc(c.metaId) + '">' + esc(c.title) + '</button>';
      }).join('') + '</div>';
  }
  function viewCat(sub) {
    if (xmlyOff()) return xmlyDisabledHtml();
    if (!S.cats && S.catsLoading) return channelHead('online', sub) + loadingHtml('正在加载分类…');
    if (!S.cats && S.catsErr) return channelHead('online', sub) + errStateHtml(S.catsErr, 'retry-cats');
    const cats = S.cats || [];
    if (!cats.length && !S.catsLoading) {
      return channelHead('online', sub) + emptyHtml('list', '暂无分类', '喜马拉雅分类暂时不可用，请稍后重试。',
        '<button type="button" class="xa-btn pri sm" data-xa="retry-cats">重试</button>');
    }
    const tabs = '<div class="xa-navpin"><div class="xa-ctabs">' + cats.map(function (c) {
      return '<button type="button" class="' + (String(c.id) === String(S.catId) ? 'on' : '') + '" data-xa="cat" data-id="' + esc(c.id) + '">' + esc(c.title) + '</button>';
    }).join('') + '</div></div>';
    const g = curGroup();
    const ch = curChannel();
    const gtitle = g ? (g.title + (ch ? ' · ' + ch.title : '')) : '分类';
    const ghead = '<div class="xa-ghead"><h2 class="xa-h">' + esc(gtitle) + '</h2>' +
      '<button type="button" class="xa-iconbtn" data-xa="cat-refresh" aria-label="刷新" title="刷新">' + icon('refresh') + '</button></div>';
    const chips = subChipsHtml(g);
    const sorts = [[1, '综合'], [2, '最新'], [3, '最多播放']];
    const toolbar = '<div class="xa-toolbar"><div class="xa-grow">' + sorts.map(function (s) {
      return '<button type="button" class="xa-fchip' + (Number(S.catSort) === s[0] ? ' on' : '') + '" data-xa="cat-sort" data-id="' + s[0] + '">' + s[1] + '</button>';
    }).join('') + '</div></div>';
    let content;
    if (S.catLoading && !S.catAlbums.length) content = loadingHtml('正在加载专辑…');
    else if (S.catErr && !S.catAlbums.length) content = errStateHtml(S.catErr, 'retry-cat');
    else if (!S.catAlbums.length) content = emptyHtml('headphones', '这个分类还没有专辑', '换一个分类或稍后再试。');
    else {
      const label = ch ? ch.title : (g ? g.title : '分类');
      content = '<div class="xa-count">' + esc(label) + ' · 共 ' + fmtCount(S.catTotal) + ' 部专辑</div>' +
        '<div class="xa-grid">' + S.catAlbums.map(function (a) { return albumCardHtml(a); }).join('') + '</div>' +
        (S.catHasMore
          ? '<button type="button" class="xa-btn sec" data-xa="cat-more" style="width:100%;margin-top:16px"' + (S.catLoading ? ' disabled' : '') + '>' + (S.catLoading ? '加载中…' : '加载更多') + '</button>'
          : (S.catAlbums.length > 12 ? '<div class="xa-count" style="text-align:center">已到最后一页</div>' : ''));
    }
    return channelHead('online', sub) + tabs + ghead + chips + toolbar + content;
  }

  /* ── 榜单 ── */
  function rankCardHtml(a, i) {
    const meta = [
      a.playCount ? fmtCount(a.playCount).replace(/\s+/g, '') + '播放' : '',
      a.total ? a.total + '集' : '',
      a.finished ? '完结' : ''
    ].filter(Boolean).join(' · ');
    return '<button type="button" class="xa-rcard' + (i < 3 ? ' top' : '') + '" data-xa="album" data-id="' + esc(a.id || '') + '">' +
      '<span class="xa-rno' + (i < 3 ? ' top' : '') + '">' + (i + 1) + '</span>' +
      coverHtml(a, 'r64', { title: a.title || '' }) +
      '<span class="xa-rcard-info">' +
        '<span class="xa-rtitle">' + esc(a.title || '') + '</span>' +
        (a.artist ? '<span class="xa-rauthor">' + esc(a.artist) + '</span>' : '') +
        (meta ? '<span class="xa-rstat">' + esc(meta) + '</span>' : '') +
      '</span>' +
    '</button>';
  }
  function viewRank(sub) {
    if (xmlyOff()) return xmlyDisabledHtml();
    const cats = Array.isArray(S.rankCats) ? S.rankCats : [];
    const exp = rankExpect();
    const curCat = exp.cat;
    const cat = cats.filter(function (c) { return Number(c.id) === curCat; })[0] || null;
    const subs = (cat && Array.isArray(cat.tabs)) ? cat.tabs : [];
    const curSub = exp.rankingId || (subs[0] ? Number(subs[0].rankingId) : 0);
    const tabs = cats.length
      ? '<div class="xa-navpin"><div class="xa-rtabs">' + cats.map(function (c) {
        const cid = Number(c.id) || 0;
        return '<button type="button" class="' + (cid === curCat ? 'on' : '') + '" data-xa="rank-cat" data-id="' + esc(cid) + '">' + esc(c.title || ('分类 ' + cid)) + '</button>';
      }).join('') + '</div></div>'
      : '';
    const subTabs = subs.length
      ? '<div class="xa-subchips xa-rsubs">' + subs.map(function (t) {
        const rid = Number(t.rankingId) || 0;
        return '<button type="button" class="xa-chip' + (rid === curSub ? ' on' : '') + '" data-xa="rank-sub" data-id="' + esc(rid) + '">' + esc(t.title) + '</button>';
      }).join('') + '</div>'
      : '';
    let content;
    const r = S.rank;
    if (rankHasCurrent()) {
      const albums = r.albums || [];
      const head = '<div class="xa-rhead"><h2 class="xa-h">' + esc(r.title || '热播榜') + '</h2>' +
        '<span class="xa-rmeta"><span>每天更新</span>' +
          '<button type="button" class="xa-iconbtn" data-xa="rank-refresh" aria-label="刷新" title="刷新">' + icon('refresh') + '</button></span></div>';
      content = head + (albums.length
        ? '<div class="xa-rlist">' + albums.map(function (a, i) { return rankCardHtml(a, i); }).join('') + '</div>'
        : emptyHtml('chart', '暂无内容', '换个分类或稍后再试。'));
    } else if (S.rankErr) content = errStateHtml(S.rankErr, 'retry-rank');
    else content = loadingHtml('正在加载榜单…');
    return channelHead('online', sub) + tabs + subTabs + content;
  }

  /* ── 搜索 ── */
  function searchTabsHtml(active) {
    const kinds = [['all', '全部'], ['album', '专辑'], ['track', '声音'], ['user', '主播']];
    return '<div class="xa-utabs xa-search-tabs" role="tablist">' + kinds.map(function (k) {
      const on = active === k[0];
      return '<button type="button" class="' + (on ? 'on' : '') + '" role="tab" aria-selected="' + (on ? 'true' : 'false') + '" data-xa="search-kind" data-id="' + k[0] + '">' + k[1] + '</button>';
    }).join('') + '</div>';
  }
  function searchHeadHtml() {
    return '<div class="xa-search-top">' +
      '<button type="button" class="xa-ico dark" data-xa="back" aria-label="返回" title="返回">' + icon('arr-back') + '</button>' +
      '<h1 class="xa-search-title">搜索</h1>' +
    '</div>' +
    '<form class="xa-search-bar" data-xa-form="search" role="search">' +
      '<button type="submit" class="xa-search-ico" aria-label="搜索" title="搜索">' + icon('search') + '</button>' +
      '<input type="search" name="q" value="' + esc(S.searchQ) + '" placeholder="搜索专辑、声音、主播" autocomplete="off" enterkeyhint="search">' +
      (S.searchQ ? '<button type="button" class="xa-search-clear" data-xa="search-clear" aria-label="清除" title="清除">' + icon('close') + '</button>' : '') +
    '</form>' + searchTabsHtml(S.searchKind || 'all');
  }
  function searchSecHead(title, moreKind) {
    return '<div class="xa-search-sech"><h2 class="xa-search-h">' + esc(title) + '</h2>' +
      (moreKind ? '<button type="button" class="xa-search-more" data-xa="search-kind" data-id="' + moreKind + '">更多' + icon('chevron') + '</button>' : '') +
    '</div>';
  }
  function searchAlbumCard(a) {
    const play = a.playCount ? fmtCount(a.playCount).replace(/\s+/g, '') : '';
    return '<button type="button" class="xa-scard" data-xa="album" data-id="' + esc(a.id || '') + '">' +
      '<span class="xa-scard-cov">' + coverHtml(a, '', { title: a.title || '' }) +
        (play ? '<span class="xa-scard-play">' + icon('play') + esc(play) + '</span>' : '') + '</span>' +
      '<span class="xa-scard-t">' + (a.isPaid ? '<span class="xa-scard-paid">付费</span>' : '') + esc(a.title || '') + '</span>' +
    '</button>';
  }
  function searchTrackRow(t) {
    const tid = normId(t.trackId != null ? t.trackId : t.id);
    const desc = t.albumTitle || t.artist || '';
    const dur = t.duration ? fmtDur(t.duration) : '';
    return '<div class="xa-srow" data-xa-tid="' + esc(tid) + '">' +
      '<button type="button" class="xa-srow-main" data-xa="play-track" data-id="' + esc(tid) + '" data-album="' + esc(t.albumId || '') + '">' +
        '<span class="xa-srow-t">' + esc(t.title || '') + '</span>' +
        '<span class="xa-srow-s"><span class="xa-srow-desc">' + esc(desc) + '</span>' +
          (dur ? '<span class="xa-srow-dur">' + esc(dur) + '</span>' : '') + '</span>' +
      '</button>' +
      '<button type="button" class="xa-smore" data-xa="track-menu" data-id="' + esc(tid) + '" aria-label="更多操作" title="更多操作">' + icon('more') + '</button>' +
    '</div>';
  }
  function searchAnchorRow(u) {
    const stat = [
      u.albumsCount ? u.albumsCount + ' 张专辑' : '',
      u.tracksCount ? u.tracksCount + ' 声音' : '',
      u.followersCount ? fmtCount(u.followersCount) + ' 粉丝' : ''
    ].filter(Boolean).join(' · ');
    return '<button type="button" class="xa-sanchor" data-xa="anchor" data-id="' + esc(u.uid || '') + '">' +
      coverHtml(u, 's48 round', { title: u.nickname || '主播', cover: u.avatar || '' }) +
      '<span class="xa-sanchor-info">' +
        '<span class="xa-sanchor-name"><b>' + esc(u.nickname || '主播') + '</b>' +
          (u.verified ? '<span class="xa-sverify">' + icon('check-circle') + '</span>' : '') + '</span>' +
        '<span class="xa-sanchor-stat">' + esc(stat) + '</span>' +
        (u.description ? '<span class="xa-sanchor-desc">' + esc(u.description) + '</span>' : '') +
      '</span>' +
      '<span class="xa-sanchor-arrow">' + icon('chevron') + '</span>' +
    '</button>';
  }
  function searchMoreBtn() {
    if (S.searchKind === 'all' || !S.searchHasMore) return '';
    return '<button type="button" class="xa-smore-btn" data-xa="search-more"' + (S.searchLoading ? ' disabled' : '') + '>' +
      (S.searchLoading ? '加载中…' : '加载更多') + icon('down') + '</button>';
  }
  function searchErrHtml(e) {
    return emptyHtml('refresh', '加载失败', e || '网络异常，请稍后重试',
      '<button type="button" class="xa-btn pri sm" data-xa="retry-search">重试</button>');
  }
  function moreBtnHtml(act, has, loading) {
    if (!has) return '';
    return '<button type="button" class="xa-btn sec" data-xa="' + act + '" style="width:100%;margin-top:16px"' + (loading ? ' disabled' : '') + '>' + (loading ? '加载中…' : '加载更多') + '</button>';
  }
  function searchResultsHtml() {
    const R = S.searchRes;
    if (S.searchLoading && !R) return loadingHtml('正在搜索…');
    if (S.searchErr && !R) return searchErrHtml(S.searchErr);
    if (!R) return '';
    if (S.searchKind === 'all') {
      const albums = (R.albums || []).slice(0, 6);
      const tracks = (R.tracks || []).slice(0, 5);
      const anchors = (R.anchors || []).slice(0, 5);
      let out = '';
      if (albums.length) out += '<section class="xa-search-sec">' + searchSecHead('专辑', 'album') +
        '<div class="xa-sgrid">' + albums.map(searchAlbumCard).join('') + '</div></section>';
      if (tracks.length) out += '<section class="xa-search-sec">' + searchSecHead('声音', 'track') +
        '<div class="xa-slist">' + tracks.map(searchTrackRow).join('') + '</div></section>';
      if (anchors.length) out += '<section class="xa-search-sec">' + searchSecHead('主播', 'user') +
        '<div class="xa-slist">' + anchors.map(searchAnchorRow).join('') + '</div></section>';
      if (!out) return emptyHtml('search', '没有找到相关内容', '换个关键词或减少字数再试试。');
      return out;
    }
    if (S.searchKind === 'album') {
      const list = R.albums || [];
      if (!list.length) return emptyHtml('search', '没有找到相关专辑', '换个关键词或减少字数再试试。');
      return '<section class="xa-search-sec">' + searchSecHead('专辑', '') +
        '<div class="xa-sgrid">' + list.map(searchAlbumCard).join('') + '</div>' + searchMoreBtn() + '</section>';
    }
    if (S.searchKind === 'track') {
      const list = R.tracks || [];
      if (!list.length) return emptyHtml('search', '没有找到相关声音', '换个关键词试试。');
      return '<section class="xa-search-sec">' + searchSecHead('声音', '') +
        '<div class="xa-slist">' + list.map(searchTrackRow).join('') + '</div>' + searchMoreBtn() + '</section>';
    }
    const list = R.anchors || [];
    if (!list.length) return emptyHtml('users', '没有找到相关主播', '换个关键词试试。');
    return '<section class="xa-search-sec">' + searchSecHead('主播', '') +
      '<div class="xa-slist">' + list.map(searchAnchorRow).join('') + '</div>' + searchMoreBtn() + '</section>';
  }
  function viewSearch(sub) {
    if (xmlyOff()) return xmlyDisabledHtml();
    const head = searchHeadHtml();
    if (!S.searchQ) {
      loadHot();
      const hist = (X && X.searchHistory) ? X.searchHistory() : [];
      let body = '';
      if (hist.length) {
        body += '<section class="xa-search-sec">' +
          '<div class="xa-search-sech"><h2 class="xa-search-h">搜索历史</h2>' +
            '<button type="button" class="xa-search-clearhis" data-xa="clear-history">' + icon('trash') + '清空</button></div>' +
          '<div class="xa-chips xa-hot-chips">' + hist.map(function (w) {
            return '<button type="button" class="xa-chip" data-xa="search-word" data-q="' + esc(w) + '">' + esc(w) + '</button>';
          }).join('') + '</div></section>';
      }
      body += '<section class="xa-search-sec">' + searchSecHead('热搜', '') +
        '<div data-xa-hot-box>' + hotBoxHtml() + '</div></section>';
      body += '<div class="xa-search-hint">搜索你想听的内容</div>';
      return head + body;
    }
    return head + searchResultsHtml();
  }

  /* ── 云听（第二来源）页面 ── */
  function ytErrHtml(e, retryAct) {
    return emptyHtml('refresh', '加载失败', e || '网络异常，请稍后重试',
      '<button type="button" class="xa-btn pri sm" data-xa="' + (retryAct || 'yt-retry-home') + '">' + icon('refresh') + '重试</button>' +
      '<button type="button" class="xa-btn sec sm" data-xa="lv1" data-to="local">去本地资源库</button>' +
      '<button type="button" class="xa-btn sec sm" data-xa="lv1" data-to="online">继续用喜马拉雅</button>');
  }
  function ytDisabledHtml() {
    const xmlyOn = !xmlyOff();
    return channelHead('yting') + emptyHtml('headphones', '云听内容已关闭',
      '管理员可在「设置 → 有声书来源」中开启云听；' + (xmlyOn ? '喜马拉雅与本地有声书不受影响。' : '本地有声书不受影响。'),
      '<button type="button" class="xa-btn sec" data-xa="lv1" data-to="local">去本地资源库</button>' +
      (xmlyOn ? '<button type="button" class="xa-btn pri" data-xa="lv1" data-to="online">继续用喜马拉雅</button>' : ''));
  }
  /* 喜马拉雅来源关闭态：与云听关闭态同一套版式，按云听开关给出口 */
  function xmlyDisabledHtml() {
    const ytOn = !!S.ytEnabled;
    return channelHead('online') + emptyHtml('headphones', '喜马拉雅内容已关闭',
      '管理员可在「设置 → 有声书来源」中重新开启；' + (ytOn ? '云听与本地有声书不受影响。' : '本地有声书不受影响。'),
      '<button type="button" class="xa-btn sec" data-xa="lv1" data-to="local">去本地资源库</button>' +
      (ytOn ? '<button type="button" class="xa-btn pri" data-xa="lv1" data-to="yting">继续用云听</button>' : '') +
      '<button type="button" class="xa-btn pri" data-xa="retry-status">重新检查</button>');
  }
  function ytSrcHtml() {
    return '<div class="yt-src"><span>内容来自云听，版权归原权利人所有</span>' +
      '<a href="' + YT_OFFICIAL + '" target="_blank" rel="noopener noreferrer" data-xa="yt-official">前往云听官方 App</a></div>';
  }
  function ytAlbumCardHtml(a) {
    const id = String(a.id || '');
    return '<button type="button" class="xa-card" data-xa="yt-album" data-id="' + esc(id) + '">' +
      coverHtml(a, '', { title: a.title || '' }) +
      '<span class="xa-name">' + esc(a.title || '') + '</span>' +
      '<span class="xa-meta">' + esc([a.artist, (a.total ? a.total + ' 集' : (a.playCount ? fmtCount(a.playCount) + ' 播放' : ''))].filter(Boolean).join(' · ')) + '</span>' +
    '</button>';
  }
  function ytSearchCard(a) {
    const play = a.playCount ? fmtCount(a.playCount).replace(/\s+/g, '') : '';
    return '<button type="button" class="xa-scard" data-xa="yt-album" data-id="' + esc(String(a.id || '')) + '">' +
      '<span class="xa-scard-cov">' + coverHtml(a, '', { title: a.title || '' }) +
        (play ? '<span class="xa-scard-play">' + icon('play') + esc(play) + '</span>' : '') + '</span>' +
      '<span class="xa-scard-t">' + (a.isPaid ? '<span class="xa-scard-paid">付费</span>' : '') + esc(a.title || '') + '</span>' +
    '</button>';
  }
  function ytHCard(it) {
    return '<button type="button" class="yt-alb" data-xa="yt-album" data-id="' + esc(String(it.id || '')) + '">' +
      coverHtml({ id: it.id, title: it.title, cover: it.image }, 'yt-alb-cov', { title: it.title || '' }) +
      '<span class="yt-alb-t">' + esc(it.title || '') + '</span>' +
      '<span class="yt-alb-s">' + esc(it.sub || '') + '</span>' +
      '<span class="yt-alb-m">' + esc([it.total ? it.total + ' 集' : '', it.playCount ? fmtCompact(it.playCount) + ' 播放' : ''].filter(Boolean).join(' · ')) + '</span>' +
    '</button>';
  }
  function ytGridCard(it) {
    if (it.kind === 'single') {
      const dur = Number(it.duration) || 0;
      return '<button type="button" class="xa-card" data-xa="yt-single" data-id="' + esc(String(it.id || '')) + '">' +
        coverHtml({ id: it.id, title: it.title, cover: it.image }, '', { title: it.title || '' }) +
        '<span class="xa-name">' + esc(it.title || '') + '</span>' +
        '<span class="xa-meta">' + esc([it.albumTitle || '', dur ? fmtDur(dur) : ''].filter(Boolean).join(' · ')) + '</span>' +
      '</button>';
    }
    return ytHCard(it);
  }
  function ytHEntry(it) {
    if (it.kind === 'single') {
      const dur = Number(it.duration) || 0;
      const sub = [it.albumTitle || '', dur ? fmtDur(dur) : ''].filter(Boolean).join(' · ');
      return '<button type="button" class="yt-hentry" data-xa="yt-single" data-id="' + esc(String(it.id || '')) + '">' +
        coverHtml({ id: it.id, title: it.title, cover: it.image }, 'yt-hentry-cov', { title: it.title || '' }) +
        '<span class="yt-hentry-info"><span class="yt-hentry-t">' + esc(it.title || '') + '</span>' +
          '<span class="yt-hentry-s">' + esc(sub) + '</span></span>' +
      '</button>';
    }
    const sub = it.sub || [it.total ? it.total + ' 集' : '', it.playCount ? fmtCompact(it.playCount) + ' 播放' : ''].filter(Boolean).join(' · ');
    return '<button type="button" class="yt-hentry" data-xa="yt-album" data-id="' + esc(String(it.id || '')) + '">' +
      coverHtml({ id: it.id, title: it.title, cover: it.image }, 'yt-hentry-cov', { title: it.title || '' }) +
      '<span class="yt-hentry-info"><span class="yt-hentry-t">' + esc(it.title || '') + '</span>' +
        '<span class="yt-hentry-s">' + esc(sub) + '</span></span>' +
    '</button>';
  }
  function ytCircleHtml(it) {
    const act = it.kind === 'series' ? 'yt-series' : (it.kind === 'single' ? 'yt-single' : 'yt-album');
    return '<button type="button" class="yt-circle" data-xa="' + act + '" data-id="' + esc(String(it.id || '')) + '">' +
      coverHtml({ id: it.id, title: it.title, cover: it.image }, 'yt-circle-cov', { title: it.title || '' }) +
      '<b>' + esc(it.title || '') + '</b></button>';
  }
  function ytModuleHtml(m) {
    if (!m || !Array.isArray(m.items) || !m.items.length) return '';
    const head = '<div class="yt-modhead"><h3>' + esc(m.title || '') + '</h3></div>';
    if (m.kind === 'circles') {
      return '<section class="yt-mod">' + head + '<div class="yt-circles">' + m.items.map(ytCircleHtml).join('') + '</div></section>';
    }
    if (m.kind === 'row1') {
      return '<section class="yt-mod">' + head + '<div class="yt-hrow">' + m.items.map(ytHEntry).join('') + '</div></section>';
    }
    if (m.kind === 'row2') {
      return '<section class="yt-mod">' + head + '<div class="yt-hrowgrid">' + m.items.map(ytHEntry).join('') + '</div></section>';
    }
    if (m.kind === 'banner') {
      const items = m.items.slice(0, 6);
      return '<section class="yt-mod">' + head + '<div class="yt-hrowgrid">' + items.map(ytHEntry).join('') + '</div></section>';
    }
    return '<section class="yt-mod">' + head + '<div class="yt-modgrid">' + m.items.map(ytGridCard).join('') + '</div></section>';
  }
  function ytContinueItems() {
    const out = [];
    let recent = [];
    try { recent = X.recent ? X.recent() : []; } catch (e) { recent = []; }
    recent.forEach(function (r) {
      if (!r || r.source !== 'yting') return;
      const tid = normId(r.trackId);
      if (!tid) return;
      const p = X.progressOf ? X.progressOf('yting:' + tid) : null;
      out.push({
        trackId: tid, albumId: normId(r.albumId), title: r.title || '未命名',
        artist: r.artist || '', albumTitle: r.album || '', cover: r.cover || '',
        duration: Number((p && p.d) || r.duration) || 0,
        position: p ? Number(p.p) || 0 : 0, done: !!(p && p.done),
        updatedAt: Number(r.at) || 0, source: 'yting'
      });
    });
    return out.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
  }
  function ytContinueCardHtml(it) {
    const pct = it.duration > 0 ? Math.max(0, Math.min(100, Math.round(it.position * 100 / it.duration))) : 0;
    const sub = it.done ? '已听完 · 共 ' + (it.duration ? fmtDur(it.duration) : '—')
      : (it.position > 0 ? '已听 ' + pct + '% · 上次听到 ' + fmtDur(it.position) : (it.artist || it.albumTitle || '云听有声书'));
    return '<button type="button" class="xa-cont" data-xa="yt-play-history" data-tid="' + esc(it.trackId) + '">' +
      coverHtml(it, 's48', { title: it.title }) +
      '<span class="xa-cont-info"><span class="xa-cont-t">' + esc(it.title) + '</span>' +
        '<span class="xa-cont-s">' + esc(sub) + '</span>' +
        '<span class="xa-bar"><i style="width:' + pct + '%"></i></span></span>' +
      '<span class="xa-pbtn sm" aria-hidden="true">' + icon('play') + '</span></button>';
  }
  function viewYtHome() {
    if (S.ytStatusLoaded && !S.ytEnabled) return ytDisabledHtml();
    if (!S.ytStatusLoaded && !S.ytEnabled) return channelHead('yting') + loadingHtml('正在检查云听来源…');
    let body = '';
    const cont = ytContinueItems();
    if (cont.length) {
      body += '<section class="xa-sec"><div class="xa-sech"><h2 class="xa-h">继续收听</h2></div>' +
        '<div class="xa-scroll">' + cont.slice(0, 12).map(ytContinueCardHtml).join('') + '</div></section>';
    }
    if (!S.ytFeatured && S.ytFeaturedLoading) body += loadingHtml('正在加载云听精选专辑…');
    else if (!S.ytFeatured && S.ytFeaturedErr) body += ytErrHtml(S.ytFeaturedErr, 'yt-retry-home');
    else if (!S.ytFeatured) body += loadingHtml('正在加载云听精选专辑…');
    else {
      const albums = S.ytFeatured || [];
      if (albums.length) {
        body += '<section class="xa-sec"><div class="xa-sech"><h2 class="xa-h">精选专辑</h2>' +
          '<button type="button" class="xa-more" data-xa="yt-featured-refresh" aria-label="刷新" title="刷新">' + icon('refresh') + '换一批</button></div>' +
          '<div class="xa-grid">' + albums.map(ytAlbumCardHtml).join('') + '</div></section>';
      } else if (!cont.length) {
        body += emptyHtml('headphones', '暂无云听精选内容', '管理员可在设置中配置精选专辑白名单，或稍后再试。',
          '<button type="button" class="xa-btn pri sm" data-xa="yt-retry-home">' + icon('refresh') + '重新加载</button>');
      }
    }
    return channelHead('yting') + body + ytSrcHtml();
  }
  function viewYtCat(sub) {
    if (S.ytStatusLoaded && !S.ytEnabled) return ytDisabledHtml();
    if (!S.ytChannels && S.ytChannelsLoading) return channelHead('yting', sub) + loadingHtml('正在加载云听频道…');
    if (!S.ytChannels && S.ytChannelsErr) return channelHead('yting', sub) + ytErrHtml(S.ytChannelsErr, 'yt-retry-cat');
    const chans = S.ytChannels || [];
    if (!chans.length) {
      return channelHead('yting', sub) + emptyHtml('list', '暂无云听频道', '频道列表暂时不可用，请稍后重试。',
        '<button type="button" class="xa-btn pri sm" data-xa="yt-retry-cat">重试</button>');
    }
    const cur = chans.filter(function (c) { return String(c.id) === String(S.ytChanId); })[0] || chans[0];
    const tabs = '<div class="yt-chans">' + chans.map(function (c) {
      const on = String(c.id) === String(cur.id);
      return '<button type="button" class="yt-chan' + (on ? ' on' : '') + '" data-xa="yt-chan" data-id="' + esc(String(c.id)) + '">' + esc(c.title || '') + '</button>';
    }).join('') + '</div>';
    const head = '<div class="yt-chhead"><h2>' + esc((cur.title || '频道') + '频道') + '</h2><span>按频道模块组织 · 实时布局</span></div>';
    let content;
    const L = S.ytLayout && S.ytLayout.menuId === S.ytChanId ? S.ytLayout : null;
    if (!L || (L.loading && !L.modules.length)) content = loadingHtml('正在加载频道内容…');
    else if (L.err && !L.modules.length) content = ytErrHtml(L.err, 'yt-retry-layout');
    else if (!L.modules.length) content = emptyHtml('list', '这个频道暂时没有内容', '换一个频道或稍后再试。');
    else {
      content = L.modules.map(ytModuleHtml).join('') +
        (L.hasMore
          ? '<button type="button" class="xa-btn sec" data-xa="yt-layout-more" style="width:100%;margin-top:16px"' + (L.more ? ' disabled' : '') + '>' + (L.more ? '加载中…' : '加载更多') + '</button>'
          : '');
    }
    return channelHead('yting', sub) + tabs + head + content + ytSrcHtml();
  }
  function viewYtSeries(sub) {
    if (S.ytStatusLoaded && !S.ytEnabled) return ytDisabledHtml();
    const st = S.ytSeries;
    const searchBtn = '<button type="button" class="xa-ico" data-xa="open-search" aria-label="搜索" title="搜索">' + icon('search') + '</button>';
    const title = (st && st.info && st.info.title) || '云听合集';
    if (!st || st.infoErr) {
      const stInfo = st ? st.infoLoading && !st.infoErr : true;
      const head = subHead('云听合集', searchBtn, { backAct: 'yt-back' }) +
        (stInfo ? loadingHtml('正在加载合集…') : ytErrHtml((st && st.infoErr) || '合集不存在或已下架', 'yt-retry-series'));
      return head + ytSrcHtml();
    }
    if (!st.info) return subHead('云听合集', searchBtn, { backAct: 'yt-back' }) + loadingHtml('正在加载合集…');
    const info = st.info;
    const subs = '<button type="button" class="xa-chip' + (!st.subjectId ? ' on' : '') + '" data-xa="yt-subject" data-id="">全部</button>' +
      (st.subjects || []).map(function (s) {
        return '<button type="button" class="xa-chip' + (String(st.subjectId) === String(s.id) ? ' on' : '') + '" data-xa="yt-subject" data-id="' + esc(String(s.id)) + '">' + esc(s.name || '') + '</button>';
      }).join('');
    const meta = '<span>合集' + (info.finished ? ' · 已完结' : '') + '</span>' +
      (info.listenCount ? '<span>播放 <b>' + esc(fmtCompact(info.listenCount)) + '</b></span>' : '') +
      (st.total ? '<span>共 <b>' + esc(fmtCompact(st.total)) + '</b> 部专辑</span>' : '');
    const hero = '<div class="yt-series-hero">' +
        ((info.coverBack || info.cover) ? '<img loading="lazy" decoding="async" src="' + esc(info.coverBack || info.cover) + '" alt="">' : '') +
        '<div class="yt-series-in"><div class="yt-series-n">' + esc(info.title || '云听合集') + '</div>' +
          '<div class="yt-series-meta">' + meta + '</div></div>' +
      '</div>';
    let content;
    if (st.itemsLoading && !st.items.length) content = loadingHtml('正在加载合集内专辑…');
    else if (st.itemsErr && !st.items.length) content = ytErrHtml(st.itemsErr, 'yt-retry-series-items');
    else if (!st.items.length) content = emptyHtml('headphones', '这个合集还没有专辑', '换一个子分类或稍后再试。');
    else {
      content = '<div class="yt-albgrid">' + st.items.map(function (a) {
        const sub2 = a.intro || '';
        const meta2 = [a.total ? a.total + ' 集' : '', a.playCount ? fmtCompact(a.playCount) + ' 播放' : ''].filter(Boolean).join(' · ');
        return '<button type="button" class="yt-alb" data-xa="yt-album" data-id="' + esc(String(a.id || '')) + '">' +
          coverHtml(a, 'yt-alb-cov', { title: a.title || '' }) +
          '<span class="yt-alb-t">' + esc(a.title || '') + '</span>' +
          (sub2 ? '<span class="yt-alb-s">' + esc(sub2) + '</span>' : '') +
          '<span class="yt-alb-m">' + esc(meta2) + '</span>' +
        '</button>';
      }).join('') + '</div>' +
        (st.hasMore
          ? '<button type="button" class="xa-btn sec" data-xa="yt-series-more" style="width:100%;margin-top:16px"' + (st.itemsLoading ? ' disabled' : '') + '>' + (st.itemsLoading ? '加载中…' : '加载更多') + '</button>'
          : '');
    }
    return subHead(title, searchBtn, { backAct: 'yt-back' }) + hero +
      '<div class="yt-subs">' + subs + '</div>' +
      '<div class="xa-sech" style="margin-top:14px"><h2 class="xa-h">合集内专辑</h2>' +
        (st.total ? '<span class="xa-sub">共 ' + esc(fmtCompact(st.total)) + ' 部</span>' : '') + '</div>' +
      content + ytSrcHtml();
  }
  function ytLoadedSectionHtml() {
    const q = String(S.ytQ || '').trim();
    const all = S.ytFeatured || [];
    const kw = q.toLowerCase();
    const list = kw ? all.filter(function (a) {
      return String(a.title || '').toLowerCase().indexOf(kw) >= 0 || String(a.artist || '').toLowerCase().indexOf(kw) >= 0;
    }) : all;
    let loaded;
    if (!S.ytFeatured && S.ytFeaturedLoading) loaded = loadingHtml('正在加载云听专辑…');
    else if (!S.ytFeatured && S.ytFeaturedErr) loaded = ytErrHtml(S.ytFeaturedErr, 'yt-retry-home');
    else if (!list.length) {
      loaded = emptyHtml('search', q ? '没有匹配的云听专辑' : '还没有已加载的云听专辑',
        q ? '只能按已加载的精选专辑名筛选；也可以粘贴云听专辑 ID 或官方分享链接解析打开。' : '先到精选页加载专辑，或直接粘贴专辑 ID 解析打开。');
    } else {
      loaded = '<div class="xa-sgrid">' + list.map(ytSearchCard).join('') + '</div>';
    }
    return '<div class="xa-search-sech"><h2 class="xa-search-h">已加载的云听专辑</h2><span class="xa-search-more">共 ' + list.length + ' 部</span></div>' + loaded;
  }
  function viewYtSearch(sub) {
    if (S.ytStatusLoaded && !S.ytEnabled) return ytDisabledHtml();
    const head = '<div class="xa-search-top">' +
      '<button type="button" class="xa-ico dark" data-xa="yt-back" aria-label="返回" title="返回">' + icon('arr-back') + '</button>' +
      '<h1 class="xa-search-title">云听专辑</h1>' +
    '</div>' +
    '<form class="xa-search-bar" data-xa-form="ytsearch" role="search">' +
      '<button type="submit" class="xa-search-ico" aria-label="搜索" title="搜索">' + icon('search') + '</button>' +
      '<input type="search" name="q" data-xa-yt-input value="' + esc(S.ytQ) + '" placeholder="按专辑名筛选或输入云听专辑 ID" autocomplete="off" enterkeyhint="search">' +
      '<button type="button" class="xa-search-clear" data-xa="yt-q-clear" aria-label="清除" title="清除">' + icon('close') + '</button>' +
    '</form>';
    const note = '<div class="yt-note" style="margin-top:12px"><b>云听暂不支持全站搜索</b>：只能按已加载的专辑名筛选，或粘贴云听专辑 ID / 官方链接解析打开。</div>';
    const idRow = '<section class="xa-search-sec">' +
      '<div class="xa-search-sech"><h2 class="xa-search-h">打开专辑 ID / 链接</h2></div>' +
      '<div class="yt-idrow">' +
        '<div class="yt-idin">' + icon('key') + '<input type="text" data-xa-yt-idin value="' + esc(S.ytResolveInput) + '" placeholder="专辑 ID（纯数字）或 radio.cn 官方链接" aria-label="云听专辑 ID 或官方链接" autocomplete="off" spellcheck="false"></div>' +
        '<button type="button" class="yt-idbtn" data-xa="yt-resolve"' + (S.ytResolveLoading ? ' disabled' : '') + '>' + (S.ytResolveLoading ? '解析中…' : '打开') + '</button>' +
      '</div>' +
      (S.ytResolveErr ? '<div class="xa-msg">' + esc(S.ytResolveErr) + '</div>' : '') +
      '<div class="yt-sub">仅接受纯数字专辑 ID 或 radio.cn 官方链接，非法内容会被拒绝；解析结果只在本次会话生效，不写入公共推荐。</div>' +
    '</section>';
    let resolved = '';
    if (S.ytResolved && S.ytResolved.length) {
      resolved = '<section class="xa-search-sec">' +
        '<div class="xa-search-sech"><h2 class="xa-search-h">本次会话已解析</h2><span class="xa-search-more">共 ' + S.ytResolved.length + ' 部</span></div>' +
        '<div class="xa-sgrid">' + S.ytResolved.map(ytSearchCard).join('') + '</div></section>';
    }
    /* 首次进入搜索页时精选还没拉取：先给加载态，避免闪现「还没有已加载的云听专辑」 */
    const pending = !S.ytFeatured && !S.ytFeaturedErr;
    const loadedSec = '<section class="xa-search-sec" data-xa-yt-loaded>' +
      (pending ? loadingHtml('正在加载云听专辑…') : ytLoadedSectionHtml()) + '</section>';
    return head + note + idRow + resolved + loadedSec;
  }
  function playYtSingle(id) {
    if (!X || !id) return;
    const cur = P.current;
    if (cur && cur.yting && String(cur.trackId) === String(id) && P.media && P.media.src && !P.media.error) { P.toggle(); return; }
    X.track(id, { source: 'yting' }).then(function (t) {
      if (!t) return;
      if (t.isPaid || t.free === false) { toast('该内容为付费或 VIP 内容，请前往云听官方 App 收听', 'warn'); return; }
      playItems([t], 0);
    }, function (e) { toast(errMsg(e), 'warn'); });
  }

  /* ── 专辑详情 ──
     ytPage 由路由传入（album=false / yalbum=true），不依赖上一张专辑残留的 S.albumYt；
     只展示当前 id + 来源对应的 S.album，换专辑时先出加载态，避免详情页短暂闪出上一张专辑。 */
  function viewAlbum(sub, id, ytPage) {
    const yt = typeof ytPage === 'boolean' ? ytPage : !!S.albumYt;
    const sameAlbum = !!S.album && String(S.albumId || '') === String(id) && !!S.albumYt === yt;
    const a = sameAlbum ? S.album : null;
    if (yt && S.ytStatusLoaded && !S.ytEnabled) {
      return subHead('云听专辑', '', { backAct: 'yt-back' }) + emptyHtml('headphones', '云听内容已关闭',
        '管理员可在「设置 → 有声书来源」中开启云听；本地有声书与喜马拉雅不受影响。',
        '<button type="button" class="xa-btn pri sm" data-xa="yt-retry-album">重试</button>' +
        '<button type="button" class="xa-btn sec sm" data-xa="lv1" data-to="local">去本地资源库</button>');
    }
    if (!yt && xmlyOff()) {
      return subHead('专辑详情', '', null) + emptyHtml('headphones', '喜马拉雅内容已关闭',
        '管理员可在「设置 → 有声书来源」中重新开启；本地有声书不受影响。',
        '<button type="button" class="xa-btn sec sm" data-xa="lv1" data-to="local">去本地资源库</button>' +
        '<button type="button" class="xa-btn pri sm" data-xa="retry-status">重新检查</button>');
    }
    const menuBtn = yt
      ? '<button type="button" class="xa-ico" data-xa="yt-album-menu" aria-label="更多" title="更多">' + icon('more') + '</button>'
      : '<button type="button" class="xa-ico" data-xa="album-menu" aria-label="更多" title="更多">' + icon('more') + '</button>';
    if (S.albumErr && !a) {
      return subHead(yt ? '云听专辑' : '专辑详情', yt ? '' : menuBtn, yt ? { backAct: 'yt-back' } : null) +
        (yt ? ytErrHtml(S.albumErr, 'retry-album') : errStateHtml(S.albumErr, 'retry-album'));
    }
    if (!a) return subHead(yt ? '云听专辑' : '专辑详情', yt ? '' : menuBtn, yt ? { backAct: 'yt-back' } : null) + loadingHtml(yt ? '正在加载云听专辑…' : '正在加载专辑…');
    const head = subHead(a.title || (yt ? '云听专辑' : '专辑详情'), menuBtn, yt ? { backAct: 'yt-back' } : null);
    const subscribed = !yt && !!S.subscribed[String(a.id || id)];
    const desc = plainText(a.intro || a.richIntro || '');
    const anchor = (a.anchor && typeof a.anchor === 'object') ? a.anchor : null;
    const anchorUid = yt ? '' : anchorIdOf((anchor && anchor.uid) || a.uid);
    const anchorName = (anchor && anchor.nickname) || a.artist || '';
    const anchorBio = anchor ? String(anchor.bio || anchor.intro || '').trim() : '';
    const anchorAva = anchor && anchor.avatar ? String(anchor.avatar) : '';
    const followed = S.anchorFollowed != null ? !!S.anchorFollowed : !!(anchor && anchor.followed);
    const showFollow = !yt && !!anchorUid && !S.anchorSelf;
    const total = Number(a.total || S.albumTotal || S.albumTracks.length) || 0;

    const anchorNameHtml = yt
      ? '<span class="xa-anchor-n">' + esc(anchorName || '云听') + '</span>'
      : (anchorUid
        ? '<button type="button" class="xa-anchor-name" data-xa="anchor" data-id="' + esc(anchorUid) + '">' + esc(anchorName || '喜马拉雅主播') + '</button>'
        : '<span class="xa-anchor-n">' + esc(anchorName || '喜马拉雅主播') + '</span>');
    const avaHtml = anchorUid || anchorAva
      ? '<span class="xa-anchor-ava">' +
          (anchorAva
            ? '<img loading="lazy" decoding="async" src="' + esc(anchorAva) + '" alt="" data-avatar-fallback="' + XA_AVATAR_FALLBACK + '">'
            : esc((anchorName || '主').slice(0, 1))) +
        '</span>'
      : '';
    const followBtn = showFollow
      ? '<button type="button" class="xa-follow' + (followed ? ' on' : '') + '" data-xa="album-anchor-follow" data-on="' + (followed ? '0' : '1') + '"' + (S.albumFollowBusy ? ' disabled' : '') + '>' +
          icon(followed ? 'check' : 'plus') + '<span>' + (followed ? '已关注' : '关注') + '</span></button>'
      : '';
    const tags = (a.tags || []).slice(0, 3);
    const tagsHtml = '<div class="xa-atags">' +
      tags.map(function (t) { return '<span class="xa-tag">' + esc(t) + '</span>'; }).join('') +
      (a.isPaid ? '<span class="xa-tag accent">付费内容</span>' : '<span class="xa-tag accent">免费内容</span>') +
      (subscribed ? '<span class="xa-tag">已订阅</span>' : '') +
    '</div>';
    const introHtml = desc
      ? '<div class="xa-intro' + (S.albumDescOpen ? ' open' : '') + '">' +
          '<div class="xa-adesc' + (S.albumDescOpen ? '' : ' clamp') + '">简介：' + esc(desc) + '</div>' +
          (desc.length > 60
            ? '<button type="button" class="xa-intro-more" data-xa="album-desc">' + icon(S.albumDescOpen ? 'up' : 'down') + (S.albumDescOpen ? '收起' : '查看完整简介') + '</button>'
            : '') +
        '</div>'
      : '';
    const dacts = yt
      ? '<div class="xa-dactions">' +
          '<button type="button" class="xa-dbtn pri" data-xa="album-play-all"' + (S.albumTracks.length ? '' : ' disabled') + '>' + icon('play') + '播放全部</button>' +
        '</div>'
      : '<div class="xa-dactions">' +
          '<button type="button" class="xa-dbtn pri" data-xa="album-play-all"' + (S.albumTracks.length ? '' : ' disabled') + '>' + icon('play') + '播放全部</button>' +
          '<button type="button" class="xa-dbtn sub' + (subscribed ? ' on' : '') + '" data-xa="album-sub">' + icon(subscribed ? 'check' : 'plus') + (subscribed ? '已订阅' : '订阅') + '</button>' +
          '<button type="button" class="xa-dbtn sec" data-xa="album-download-all"' + (S.albumTracks.length ? '' : ' disabled') + '>' + icon('download') + '下载</button>' +
          '<button type="button" class="xa-dbtn sec' + (S.multi ? ' on' : '') + '" data-xa="album-multi">' + icon('list') + '多选</button>' +
          '<button type="button" class="xa-dbtn ico" data-xa="album-menu" aria-label="更多" title="更多">' + icon('more') + '</button>' +
        '</div>';
    const crumb = '<div class="xa-crumb"><button type="button" data-xa="' + (yt ? 'yt-back' : 'back') + '">有声书</button><span>/</span><b>专辑详情</b></div>';
    const hero =
      '<div class="xa-ahero">' + coverHtml(a, 'a112', { title: a.title || '' }) +
        '<div class="xa-ahead">' +
          '<div class="xa-atitle">' + esc(a.title || '未命名专辑') + '</div>' +
          '<div class="xa-anchor">' + avaHtml + anchorNameHtml + followBtn + '</div>' +
          (anchorBio ? '<div class="xa-anchor-b">' + esc(anchorBio) + '</div>' : '') +
        '</div>' +
      '</div>';
    const details = '<div class="xa-aintro">' + tagsHtml + introHtml + dacts +
      (yt ? ytSrcHtml() : '') + '</div>';

    const score = Number(a.score) > 0 ? Number(a.score) : (S.albumCommentsAvg || 0);
    const scoreText = score > 0 ? (Math.round(score * 10) / 10 + '').replace(/\.0$/, '') : '暂无';
    const scoreSub = score > 0 ? fmtScoreLabel(score) : '评分';
    const statsHtml = yt
      ? '<div class="xa-astats">' +
          '<div class="xa-astat"><b>' + esc(a.playCount ? fmtCompact(a.playCount) : '0') + '</b><span>播放量</span></div>' +
          '<div class="xa-astat"><b>' + esc(fmtCompact(total) + '集') + '</b><span>' + esc(a.finished ? '已完结' : '连载中') + '</span></div>' +
          '<div class="xa-astat"><b>' + esc(a.isPaid ? '付费' : '免费') + '</b><span>内容类型</span></div>' +
        '</div>'
      : '<div class="xa-astats">' +
          '<div class="xa-astat"><b>' + esc(scoreText) + '</b><span>' + esc(scoreSub) + '</span></div>' +
          '<div class="xa-astat"><b>' + esc(a.subscribeCount ? fmtCompact(a.subscribeCount) : '0') + '</b><span>订阅</span></div>' +
          '<div class="xa-astat"><b>' + esc(a.playCount ? fmtCompact(a.playCount) : '0') + '</b><span>播放量</span></div>' +
          '<div class="xa-astat"><b>' + esc(fmtCompact(total) + '集') + '</b><span>' + esc(a.finished ? '已完结' : '连载中') + '</span></div>' +
        '</div>';

    const tab = yt ? 'list' : (S.albumTab || 'list');
    const tabsHtml = yt
      ? '<div class="xa-atabs" role="tablist">' +
          '<button type="button" role="tab" aria-selected="true" class="on" data-xa="album-tab" data-id="list">节目列表</button>' +
        '</div>'
      : '<div class="xa-atabs" role="tablist">' +
          '<button type="button" role="tab" aria-selected="' + (tab === 'list' ? 'true' : 'false') + '" class="' + (tab === 'list' ? 'on' : '') + '" data-xa="album-tab" data-id="list">节目列表</button>' +
          '<button type="button" role="tab" aria-selected="' + (tab === 'similar' ? 'true' : 'false') + '" class="' + (tab === 'similar' ? 'on' : '') + '" data-xa="album-tab" data-id="similar">找相似</button>' +
          '<button type="button" role="tab" aria-selected="' + (tab === 'comments' ? 'true' : 'false') + '" class="' + (tab === 'comments' ? 'on' : '') + '" data-xa="album-tab" data-id="comments">评价' +
            (S.albumCommentsTotal ? '<span class="xa-atab-c">' + esc(fmtCompact(S.albumCommentsTotal)) + '</span>' : '') +
          '</button>' +
        '</div>';

    let panelHtml = '';
    if (tab === 'similar') {
      const rel = S.related;
      if (!rel && S.relatedErr) panelHtml = errStateHtml(S.relatedErr, 'retry-related');
      else if (!rel) panelHtml = loadingHtml('正在加载相似专辑…');
      else {
        const recs = rel.recommendations || [];
        const others = rel.anchorAlbums || [];
        if (!recs.length && !others.length) panelHtml = emptyHtml('headphones', '暂无相似专辑', '暂时没有找到相关内容。');
        else {
          panelHtml = '<div class="xa-simlist">' +
            (recs.length ? '<div class="xa-sech"><b class="xa-h">收听本专辑的人也在听</b></div><div class="xa-list">' +
              recs.map(function (x) { return albumRowHtml(x); }).join('') + '</div>' : '') +
            (others.length ? '<div class="xa-sech' + (recs.length ? ' xa-simsub' : '') + '"><b class="xa-h">主播其他专辑</b></div><div class="xa-list">' +
              others.map(function (x) { return albumRowHtml(x); }).join('') + '</div>' : '') +
          '</div>';
        }
      }
    } else if (tab === 'comments') {
      const list = S.albumComments;
      if (!list && S.albumCommentsErr) panelHtml = errStateHtml(S.albumCommentsErr, 'retry-comments');
      else if (!list) panelHtml = loadingHtml('正在加载评价…');
      else if (!list.length) panelHtml = emptyHtml('star', '暂无评价', '这张专辑还没有用户评价。');
      else {
        const avgVal = Number(S.albumCommentsAvg) || 0;
        const avgText = avgVal > 0 ? (Math.round(avgVal * 10) / 10 + '').replace(/\.0$/, '') : '';
        const sumHtml = '<div class="xa-cm-sum">' +
          (avgText ? '<b>' + esc(avgText) + '</b><span>分</span>' : '') +
          '<span class="xa-cm-total">共 ' + esc(fmtCompact(S.albumCommentsTotal || list.length)) + ' 条评价</span>' +
        '</div>';
        const rows = list.map(function (c) {
          const ava = c.avatar
            ? '<img loading="lazy" decoding="async" src="' + esc(c.avatar) + '" alt="" data-avatar-fallback="' + XA_AVATAR_FALLBACK + '">'
            : esc(String(c.nickname || '听').slice(0, 1));
          const scoreTxt = Number(c.score) > 0 ? (Math.round(Number(c.score) * 10) / 10 + '').replace(/\.0$/, '') : '';
          return '<div class="xa-cm">' +
            '<div class="xa-cm-top">' +
              '<span class="xa-cm-ava">' + ava + '</span>' +
              '<span class="xa-cm-n">' + esc(c.nickname || '听友') + '</span>' +
              (scoreTxt ? '<span class="xa-cm-score">' + icon('star-fill') + esc(scoreTxt) + '</span>' : '') +
              (c.createdAt ? '<span class="xa-cm-d">' + esc(fmtDate(c.createdAt > 1e12 ? c.createdAt / 1000 : c.createdAt)) + '</span>' : '') +
            '</div>' +
            '<div class="xa-cm-c">' + esc(c.content || '') + '</div>' +
            (Number(c.likes) > 0 ? '<div class="xa-cm-f">' + icon('heart') + '<span>' + esc(fmtCompact(c.likes)) + '</span></div>' : '') +
          '</div>';
        }).join('');
        const more = S.albumCommentsHasMore
          ? '<button type="button" class="xa-btn sec xa-cm-more" data-xa="album-comments-more"' + (S.albumCommentsLoading ? ' disabled' : '') + '>' +
              (S.albumCommentsLoading ? '加载中…' : '加载更多评价') + '</button>'
          : '';
        panelHtml = '<div class="xa-cmpanel">' + sumHtml + '<div class="xa-cmlist">' + rows + '</div>' + more + '</div>';
      }
    } else {
      const ascLabel = S.albumAsc ? '从旧到新' : '从新到旧';
      const toolsHtml = '<div class="xa-atools">' +
        '<button type="button" class="xa-cnt-ico" data-xa="album-asc" aria-label="切换排序">' + icon('sort') + '<span>' + ascLabel + '</span></button>' +
        '<span class="xa-r">' +
          (yt ? '' : '<button type="button" class="xa-iconbtn xa-tool-m" data-xa="album-download-all" aria-label="下载全部" title="下载全部"' + (S.albumTracks.length ? '' : ' disabled') + '>' + icon('download') + '</button>') +
          (yt ? '' : '<button type="button" class="xa-iconbtn xa-tool-m' + (S.multi ? ' on' : '') + '" data-xa="album-multi" aria-label="多选" title="多选">' + icon('list') + '</button>') +
          '<span class="xa-total">共 ' + esc(fmtCompact(total)) + ' 集</span>' +
        '</span>' +
      '</div>' +
        (yt ? '<div class="yt-tip">' + icon('key') + '<span>云听付费内容仅置灰展示，请前往云听官方 App 收听；本页不提供下载</span></div>' : '');
      let tracksHtml;
      if (!S.albumTracks.length && S.albumLoading) tracksHtml = loadingHtml('正在加载章节…');
      else if (S.albumTrackErr && !S.albumTracks.length) tracksHtml = yt ? ytErrHtml(S.albumTrackErr, 'retry-tracks') : errStateHtml(S.albumTrackErr, 'retry-tracks');
      else if (!S.albumTracks.length) tracksHtml = emptyHtml('list', '暂无章节', '这张专辑暂时没有可播放的声音。');
      else {
        const cur = P.current;
        const curTid = (cur && (cur.xmly || cur.yting) && ((cur.yting ? 'yting' : 'xmly') === (yt ? 'yting' : 'xmly'))) ? String(cur.trackId) : '';
        tracksHtml = S.albumTracks.map(function (t, i) {
          const tid = normId(t.trackId != null ? t.trackId : t.id);
          const paid = yt && (t.isPaid || t.free === false);
          const on = !!curTid && curTid === tid;
          const idxNo = S.albumAsc ? (i + 1) : Math.max(1, (Number(S.albumTotal) || S.albumTracks.length) - i);
          const p = (X.progressOf && X.progressOf(yt ? ('yting:' + tid) : tid)) || null;
          const pct = (p && p.d > 0 && p.p > 0) ? Math.min(100, Math.round(p.p * 100 / p.d)) : 0;
          const done = !!(p && p.done);
          const date = fmtMonthDay(t.createdAt);
          const multiOn = !!(S.multi && S.multi.picked[tid]);
          const sep = '<span class="dot">·</span>';
          const subBits = [];
          if (t.duration) subBits.push('<span>' + fmtDur(t.duration) + '</span>');
          if (date) subBits.push('<span>' + esc(date) + '</span>');
          if (t.playCount) subBits.push('<span class="xa-ch-play">' + icon('play') + esc(fmtCompact(t.playCount)) + '</span>');
          subBits.push('<span>' + (paid || t.isPaid ? '付费' : '免费') + '</span>');
          if (!paid && done) subBits.push('<span class="xa-ch-prog">已听完</span>');
          else if (!paid && pct > 0) subBits.push('<span class="xa-ch-prog">已听 ' + pct + '%</span>');
          const attrs = paid
            ? 'data-xa-tid="' + esc(tid) + '"'
            : 'data-xa-tid="' + esc(tid) + '" data-xa-src="' + (yt ? 'yting' : 'xmly') + '" data-xa-idx="' + idxNo + '" data-xa="album-track" data-id="' + esc(tid) + '"';
          return '<div class="xa-ch' + (on ? ' on' : '') + (paid ? ' is-paid' : '') + '" ' + attrs + '>' +
            (S.multi
              ? '<span class="xa-ch-multi' + (multiOn ? ' on' : '') + '">' + icon('check') + '</span>'
              : '<span class="xa-ch-idx">' + (on ? '<span class="xa-eqbars"><i></i><i></i><i></i></span>' : idxNo) + '</span>') +
            '<span class="xa-ch-info"><span class="xa-ch-t">' + esc(t.title || ('第 ' + idxNo + ' 集')) + '</span>' +
              '<span class="xa-ch-s">' + subBits.join(sep) + '</span></span>' +
            '<span class="xa-ch-r">' +
              (paid ? '' : (done ? '<span class="ok" title="已听完">' + icon('check') + '</span>' : '') +
                (S.multi ? '' : '<button type="button" class="xa-iconbtn" data-xa="track-menu" data-id="' + esc(tid) + '" aria-label="更多操作" title="更多操作">' + icon('more') + '</button>')) +
            '</span>' +
          '</div>';
        }).join('') +
        (S.albumHasMore
          ? '<button type="button" class="xa-btn sec" data-xa="album-more" style="width:100%;margin-top:12px"' + (S.albumLoading ? ' disabled' : '') + '>' + (S.albumLoading ? '加载中…' : '加载更多章节') + '</button>'
          : '');
      }
      panelHtml = toolsHtml + tracksHtml;
    }

    const actbar = yt
      ? '<div class="xa-actbar">' +
          '<button type="button" class="xa-playbtn" data-xa="album-play-all"' + (S.albumTracks.length ? '' : ' disabled') + '>' + icon('play') + '播放全部</button>' +
        '</div>'
      : '<div class="xa-actbar">' +
          '<button type="button" class="xa-subbtn' + (subscribed ? ' on' : '') + '" data-xa="album-sub">' + icon(subscribed ? 'check' : 'plus') + (subscribed ? '已订阅' : '订阅') + '</button>' +
          '<button type="button" class="xa-playbtn" data-xa="album-play-all"' + (S.albumTracks.length ? '' : ' disabled') + '>' + icon('play') + '播放全部</button>' +
        '</div>';

    let multiHtml = '';
    if (!yt && S.multi) {
      const all = S.albumTracks.map(function (t) { return normId(t.trackId != null ? t.trackId : t.id); });
      const picked = Object.keys(S.multi.picked).filter(function (k) { return S.multi.picked[k]; });
      const allOn = all.length > 0 && all.every(function (id2) { return !!S.multi.picked[id2]; });
      multiHtml = '<div class="xa-drawer-mask"><div class="xa-drawer" role="dialog" aria-modal="true" aria-label="批量操作">' +
        '<div class="xa-drawer-top"><b>已选 ' + picked.length + ' 集</b>' +
          '<button type="button" class="xa-btn text" data-xa="multi-toggle-all" data-all="' + (allOn ? '0' : '1') + '">' + (allOn ? '取消全选' : '全选本页') + '</button></div>' +
        '<div class="xa-drawer-acts">' +
          '<button type="button" class="xa-btn sec" data-xa="multi-act" data-act="next">下一首播放</button>' +
          '<button type="button" class="xa-btn sec" data-xa="multi-act" data-act="queue">加入队列</button>' +
          '<button type="button" class="xa-btn sec" data-xa="multi-act" data-act="download">下载</button>' +
          '<button type="button" class="xa-btn sec" data-xa="multi-act" data-act="sub">订阅专辑</button>' +
          '<button type="button" class="xa-btn pri" data-xa="multi-close">完成</button>' +
        '</div></div></div>';
    }
    return head + '<div class="xa-album">' + crumb + hero + statsHtml + details + tabsHtml + '<div class="xa-panel">' + panelHtml + '</div></div>' + actbar + multiHtml;
  }

  /* ── 我的：统一搜索词（四个页签共用）+ 听更新 / 订阅 / 历史 / 收藏面板 ── */
  function meMatchText(parts) {
    const q = String(S.me.histQ || '').trim().toLowerCase();
    if (!q) return true;
    return parts.filter(Boolean).join(' ').toLowerCase().indexOf(q) >= 0;
  }
  function subsFiltered() {
    const all = Array.isArray(S.me.subs) ? S.me.subs : [];
    return all.filter(function (it) {
      const al = (it && it.album) || {};
      return meMatchText([al.title, al.artist, it && it.latestTitle]);
    });
  }
  function subsStripHtml() {
    const all = subsFiltered().filter(function (it) { return it && it.album && it.album.id; });
    if (!all.length) return '';
    return '<div class="xa-strip" aria-label="订阅专辑">' + all.slice(0, 15).map(function (it) {
      const al = it.album;
      const n = Number(it.unreadCount) || 0;
      return '<button type="button" class="xa-salb" data-xa="album" data-id="' + esc(al.id) + '" aria-label="' + esc(al.title || '') + '">' +
        '<span class="xa-scov">' + coverHtml(al, '', { title: al.title || '' }) +
          (n > 0 ? '<em class="xa-badge">' + esc(n > 99 ? '99+' : String(n)) + '</em>' : '') +
        '</span>' +
        '<span class="xa-name">' + esc(al.title || '') + '</span>' +
      '</button>';
    }).join('') + '</div>';
  }
  function updatesFiltered() {
    const all = Array.isArray(S.me.updates) ? S.me.updates : [];
    return all.filter(function (it) {
      return meMatchText([it.title, it.albumTitle, it.artist]);
    });
  }
  function updItemHtml(it) {
    const tid = normId(it.trackId || it.id);
    const dur = Number(it.duration) || 0;
    const sub = [it.albumTitle, it.artist].filter(Boolean).join(' · ');
    return '<div class="xa-uprow" data-xa-tid="' + esc(tid) + '">' +
      '<button type="button" class="xa-upmain" data-xa="play-update" data-tid="' + esc(tid) + '">' +
        coverHtml(it, 's56', { title: it.title || it.albumTitle || '' }) +
        '<span class="xa-upinfo">' +
          '<span class="xa-upt">' + esc(it.title || '未命名') + '</span>' +
          (sub ? '<span class="xa-ups">' + esc(sub) + '</span>' : '') +
          (dur > 0 ? '<span class="xa-upd">' + esc(fmtDur(dur)) + '</span>' : '') +
        '</span>' +
      '</button>' +
      '<button type="button" class="xa-upmore" data-xa="upd-menu" data-tid="' + esc(tid) + '" aria-label="更多操作" title="更多操作">' + icon('more') + '</button>' +
    '</div>';
  }
  function updatesListHtml() {
    const q = String(S.me.histQ || '').trim();
    const items = updatesFiltered();
    if (!items.length) {
      if (S.me.updatesLoading || S.me.loading || !S.me.loaded) return loadingHtml('正在加载听更新…');
      if (S.me.updatesErr) return errStateHtml(S.me.updatesErr, 'me-refresh');
      if (q) return emptyHtml('search', '没有找到相关更新', '换个关键词试试，支持按标题、专辑名与主播搜索。');
      return emptyHtml('headphones', '暂时没有更新', '订阅的专辑有新章节时会出现在这里。');
    }
    return historyGroups(items, 'createdAt').map(function (g) {
      return '<section class="xa-upgroup"><h3 class="xa-upday">' + esc(g.label) + '</h3>' +
        '<div class="xa-uplist">' + g.items.map(updItemHtml).join('') + '</div></section>';
    }).join('');
  }
  function subsListHtml() {
    const q = String(S.me.histQ || '').trim();
    const all = S.me.subs;
    if (!all && (S.me.loading || !S.me.loaded)) return loadingHtml('正在加载订阅…');
    if (!all || !all.length) return emptyHtml('star', '还没有订阅', '去频道里找一本喜欢的有声书订阅吧。');
    const items = subsFiltered();
    if (!items.length) return emptyHtml('search', '没有找到相关订阅', '换个关键词试试，支持按专辑名与主播搜索。');
    let html = '<div class="xa-list">' + items.map(function (it) {
      const al = it.album || {};
      return '<button type="button" class="xa-row click" data-xa="album" data-id="' + esc(al.id || '') + '">' +
        coverHtml(al, 's48', { title: al.title || '' }) +
        '<span class="xa-row-info"><span class="xa-row-t">' + esc(al.title || '') + '</span>' +
          '<span class="xa-row-s">' + esc([al.artist, it.latestTitle ? '最新：' + it.latestTitle : '', it.unreadCount ? it.unreadCount + ' 集未听' : ''].filter(Boolean).join(' · ')) + '</span></span>' +
        '<span class="xa-row-r">' + icon('chevron') + '</span></button>';
    }).join('') + '</div>';
    if (!q) html += moreBtnHtml('me-more-subs', S.me.subsMore, S.me.moreLoading);
    return html;
  }
  function mePanelHtml(tab) {
    if (tab === 'subs') return subsListHtml();
    if (tab === 'history') return historyListHtml();
    if (tab === 'likes') return likesListHtml();
    return subsStripHtml() + updatesListHtml();
  }

  /* ── 主播详情 ── */
  const ANCHOR_ORDERS = [['default', '默认'], ['latest', '最新'], ['oldest', '最早'], ['popular', '最多播放']];
  function anchorIdOf(v) {
    const s = normId(v);
    return /^[1-9][0-9]{0,18}$/.test(s) ? s : '';
  }
  function anchorShortAlbum(title) {
    const s = String(title || '').trim();
    if (!s) return '';
    return s.split(/[｜|]/)[0].trim() || s;
  }
  function newAnchorState(uid, prev) {
    const p = prev || {};
    const orders = p.orders || {};
    const keep = function (v) { return ANCHOR_ORDERS.some(function (o) { return o[0] === v; }) ? v : 'default'; };
    return {
      uid: uid,
      profile: null, profileErr: '', profileLoading: false, profileSeq: 0,
      follow: 'unknown', followErr: '', followLoading: false, followBusy: false, followSeq: 0,
      expanded: false,
      tab: p.tab === 'track' ? 'track' : 'album',
      orders: { album: keep(orders.album), track: keep(orders.track) },
      albums: [], albumTotal: 0, albumPage: 1, albumHasMore: false, albumLoading: false, albumErr: '', albumLoaded: false, albumSeq: 0,
      tracks: [], trackTotal: 0, trackPage: 1, trackHasMore: false, trackLoading: false, trackErr: '', trackLoaded: false, trackSeq: 0
    };
  }
  function repaintAnchor() {
    if (S.lastPage === 'anchor') repaint(true);
  }
  function anchorListKeys(kind) {
    return kind === 'track'
      ? { items: 'tracks', total: 'trackTotal', page: 'trackPage', hasMore: 'trackHasMore', loading: 'trackLoading', err: 'trackErr', loaded: 'trackLoaded', seq: 'trackSeq' }
      : { items: 'albums', total: 'albumTotal', page: 'albumPage', hasMore: 'albumHasMore', loading: 'albumLoading', err: 'albumErr', loaded: 'albumLoaded', seq: 'albumSeq' };
  }
  function ensureAnchor(id) {
    if (!X || !id || xmlyOff()) return;
    if (waitXmlyStatus()) return;
    if (!S.anchor || S.anchor.uid !== id) S.anchor = newAnchorState(id, S.anchor);
    const st = S.anchor;
    if (!st.profile && !st.profileLoading && !st.profileErr) loadAnchorProfile(false);
    if (st.tab !== 'track') ensureAnchorList('album');
    if (st.tab === 'track') ensureAnchorList('track');
    ensureAnchorFollow(false);
  }
  function loadAnchorProfile(force) {
    const st = S.anchor;
    if (!X || !st || !st.uid) return;
    if (!force && (st.profileLoading || st.profile || st.profileErr)) return;
    const seq = ++st.profileSeq;
    st.profileLoading = true;
    st.profileErr = '';
    const opts = force ? { refresh: true } : {};
    X.anchorProfile(st.uid, opts).then(function (r) {
      if (S.anchor !== st || seq !== st.profileSeq) return;
      st.profile = r || null;
      st.profileLoading = false;
      st.profileErr = '';
      repaintAnchor();
    }, function (e) {
      if (S.anchor !== st || seq !== st.profileSeq) return;
      st.profileLoading = false;
      if (st.profile) {
        if (force) toast(errMsg(e), 'warn');
      } else {
        st.profileErr = errMsg(e);
      }
      repaintAnchor();
    });
  }
  function ensureAnchorList(kind) {
    const st = S.anchor;
    if (!st || !st.uid) return;
    const k = anchorListKeys(kind === 'track' ? 'track' : 'album');
    if (st[k.loaded] || st[k.loading] || st[k.err]) return;
    anchorLoad(kind === 'track' ? 'track' : 'album', false, {});
  }
  function anchorLoad(kind, append, opts) {
    const st = S.anchor;
    if (!X || !st || !st.uid) return;
    const o = opts || {};
    const isTrack = kind === 'track';
    const k = anchorListKeys(isTrack ? 'track' : 'album');
    if (st[k.loading] && !o.force) return;
    if (append && !st[k.hasMore]) return;
    const page = append ? ((Number(st[k.page]) || 1) + 1) : 1;
    const order = (st.orders && st.orders[isTrack ? 'track' : 'album']) || 'default';
    const seq = ++st[k.seq];
    st[k.loading] = true;
    st[k.err] = '';
    if (!append && !o.keep) {
      st[k.items] = [];
      st[k.total] = 0;
      st[k.page] = 1;
      st[k.hasMore] = false;
      st[k.loaded] = false;
    }
    const params = { page: page, pageSize: isTrack ? 20 : 10, order: order };
    if (o.refresh) params.refresh = true;
    const req = isTrack ? X.anchorTracks(st.uid, params) : X.anchorAlbums(st.uid, params);
    req.then(function (r) {
      if (S.anchor !== st || seq !== st[k.seq]) return;
      const list = (r && r.items) || [];
      st[k.items] = append ? st[k.items].concat(list) : list;
      st[k.page] = page;
      st[k.total] = (r && r.total != null) ? (Number(r.total) || 0) : st[k.items].length;
      st[k.hasMore] = !!(r && r.hasMore);
      st[k.loading] = false;
      st[k.err] = '';
      st[k.loaded] = true;
      repaintAnchor();
    }, function (e) {
      if (S.anchor !== st || seq !== st[k.seq]) return;
      st[k.loading] = false;
      if (append || o.keep) toast(errMsg(e), 'warn');
      else {
        st[k.err] = errMsg(e);
        st[k.loaded] = false;
      }
      repaintAnchor();
    });
  }
  function anchorSetOrder(kind, order) {
    const st = S.anchor;
    if (!st) return;
    const key = kind === 'track' ? 'track' : 'album';
    if (!ANCHOR_ORDERS.some(function (o) { return o[0] === order; }) || st.orders[key] === order) return;
    st.orders[key] = order;
    const k = anchorListKeys(key);
    st[k.seq]++;
    st[k.loading] = false;
    st[k.err] = '';
    st[k.items] = [];
    st[k.total] = 0;
    st[k.page] = 1;
    st[k.hasMore] = false;
    st[k.loaded] = false;
    anchorLoad(key, false, {});
    repaintAnchor();
  }
  function anchorSetTab(tab) {
    const st = S.anchor;
    if (!st) return;
    const next = tab === 'track' ? 'track' : 'album';
    if (st.tab === next) return;
    st.tab = next;
    ensureAnchorList(next);
    repaintAnchor();
  }
  function ensureAnchorFollow(force) {
    const st = S.anchor;
    if (!st || !st.uid || !X || xmlyOff()) return;
    if (waitXmlyStatus()) return;
    const targetUid = st.uid;
    getStatus().then(function (status) {
      if (S.anchor !== st || st.uid !== targetUid) return;
      if (!status) {
        if (!force && st.follow === 'unknown') {
          st.follow = 'error';
          st.followErr = S.statusErr || '网络异常，请稍后重试';
          repaintAnchor();
        }
        return;
      }
      if (!status.loggedIn) {
        if (st.follow !== 'logged_out') {
          st.follow = 'logged_out';
          st.followErr = '';
          repaintAnchor();
        }
        return;
      }
      if (String(status.uid || '') === targetUid) {
        if (st.follow !== 'self') {
          st.follow = 'self';
          st.followErr = '';
          repaintAnchor();
        }
        return;
      }
      if (st.followLoading) return;
      if (!force && (st.follow === 'following' || st.follow === 'not_following' || st.follow === 'error' || st.follow === 'loading')) return;
      const prev = st.follow;
      const seq = ++st.followSeq;
      st.follow = 'loading';
      st.followLoading = true;
      st.followErr = '';
      X.anchorFollowState(targetUid).then(function (r) {
        if (S.anchor !== st || seq !== st.followSeq) return;
        st.followLoading = false;
        st.follow = (r && r.self) ? 'self' : ((r && r.following) ? 'following' : 'not_following');
        st.followErr = '';
        repaintAnchor();
      }, function (e) {
        if (S.anchor !== st || seq !== st.followSeq) return;
        st.followLoading = false;
        const code = (e && e.code) || '';
        if (code === 'login_required' || code === 'login_expired') {
          st.follow = 'logged_out';
          st.followErr = '';
        } else if (prev === 'following' || prev === 'not_following') {
          st.follow = prev;
          toast(errMsg(e), 'warn');
        } else {
          st.follow = 'error';
          st.followErr = errMsg(e);
          if (force) toast(errMsg(e), 'warn');
        }
        repaintAnchor();
      });
    });
  }
  function toggleAnchorFollow() {
    const st = S.anchor;
    if (!st || !st.uid) return;
    const logged = !!(S.status && S.status.loggedIn);
    if (!logged || st.follow === 'logged_out') {
      if (canLogin()) openLoginModal();
      else toast('由管理员统一登录后关注');
      return;
    }
    if (st.follow === 'self' || st.followBusy || st.followLoading) return;
    if (st.follow === 'error' || st.follow === 'unknown' || st.follow === 'loading') {
      /* 状态未知时先重查，避免已关注用户被误显示成「关注」重复写入 */
      ensureAnchorFollow(true);
      return;
    }
    const on = st.follow !== 'following';
    const wasFollowing = st.follow === 'following';
    const uid = st.uid;
    st.followBusy = true;
    repaintAnchor();
    X.anchorFollow(uid, on).then(function () {
      if (S.anchor !== st || st.uid !== uid) return;
      st.followBusy = false;
      st.follow = on ? 'following' : 'not_following';
      st.followErr = '';
      if (st.profile && typeof st.profile.fans === 'number') {
        if (on && !wasFollowing) st.profile.fans = Math.max(0, st.profile.fans + 1);
        else if (!on && wasFollowing) st.profile.fans = Math.max(0, st.profile.fans - 1);
      }
      toast(on ? ('已关注' + (st.profile && st.profile.nickname ? ' ' + st.profile.nickname : '')) : '已取消关注');
      repaintAnchor();
    }, function (e) {
      if (S.anchor !== st || st.uid !== uid) return;
      st.followBusy = false;
      const code = (e && e.code) || '';
      if (code === 'login_required' || code === 'login_expired') st.follow = 'logged_out';
      toast(errMsg(e), 'warn');
      repaintAnchor();
    });
  }
  function anchorRefresh() {
    const st = S.anchor;
    if (!st || !st.uid) return;
    loadAnchorProfile(true);
    anchorLoad(st.tab === 'track' ? 'track' : 'album', false, { force: true, refresh: true, keep: true });
    ensureAnchorFollow(true);
    toast('正在刷新主播资料');
  }
  function anchorFollowBtnHtml(st) {
    if (st.follow === 'self') return '';
    let cls = 'xa-an-follow';
    let label = '关注';
    let ico = 'plus';
    let disabled = false;
    let pressed = false;
    if (st.follow === 'following') { cls += ' on'; label = '已关注'; ico = 'check'; pressed = true; }
    else if (st.follow === 'logged_out') { cls += ' login'; label = '登录后关注'; ico = 'key'; }
    else if (st.follow === 'error') { cls += ' login'; label = '重试关注'; ico = 'refresh'; }
    else if (st.follow === 'loading' || st.follow === 'unknown' || st.followLoading || st.followBusy) {
      disabled = true;
      if (st.follow === 'loading' || st.follow === 'unknown') cls += ' pending';
    }
    return '<button type="button" class="' + cls + '" data-xa="anchor-follow" aria-pressed="' + (pressed ? 'true' : 'false') + '"' +
      (disabled ? ' disabled aria-disabled="true"' : '') + '>' + icon(ico) + '<span>' + esc(label) + '</span></button>';
  }
  function anchorProfileHtml(st) {
    const p = st.profile || {};
    const lines = [];
    if (p.verification) lines.push((p.verified ? '认证信息：' : '') + p.verification);
    if (p.intro) lines.push(p.intro);
    if (p.location) lines.push(p.location);
    const bio = lines.map(esc).join('<br>');
    const hasBio = !!bio;
    const showExpand = st.expanded || lines.join(' ').length > 60;
    const avatar = p.avatar || XA_AVATAR_FALLBACK;
    return '<section class="xa-an-profile" aria-label="主播资料">' +
      '<div class="xa-an-prof-top">' +
        '<span class="xa-an-ava"><img src="' + esc(avatar) + '" alt="" data-avatar-fallback="' + XA_AVATAR_FALLBACK + '"></span>' +
        '<div class="xa-an-pmain">' +
          '<div class="xa-an-pname">' + esc(p.nickname || '主播') + '</div>' +
          '<div class="xa-an-badges">' +
            (p.verified ? '<span class="xa-an-verified" title="已认证" aria-label="已认证">' + icon('check-circle') + '</span>' : '') +
            (p.level ? '<span class="xa-an-lv">Lv' + esc(String(p.level)) + '</span>' : '') +
          '</div>' +
          anchorFollowBtnHtml(st) +
        '</div>' +
      '</div>' +
      '<div class="xa-an-stats">' +
        '<span class="xa-an-stat"><b>' + esc(fmtCount(p.following)) + '</b><em>关注</em></span>' +
        '<span class="xa-an-stat"><b>' + esc(fmtCount(p.fans)) + '</b><em>粉丝</em></span>' +
      '</div>' +
      (hasBio
        ? '<div class="xa-an-bio-wrap">' +
            '<div class="xa-an-bio' + (st.expanded ? '' : ' clamp') + '">' + bio + '</div>' +
            (showExpand
              ? '<button type="button" class="xa-an-expand" data-xa="anchor-expand" aria-expanded="' + (st.expanded ? 'true' : 'false') + '">' +
                  (st.expanded ? '收起简介' : '展开简介') + icon('down') +
                '</button>'
              : '') +
          '</div>'
        : '') +
      '<div class="xa-an-divider"></div>' +
    '</section>';
  }
  function anchorTabsHtml(st) {
    const p = st.profile || {};
    const tabs = [
      { key: 'album', label: '专辑', count: p.albums != null ? p.albums : (st.albumLoaded ? st.albumTotal : null) },
      { key: 'track', label: '声音', count: p.tracks != null ? p.tracks : (st.trackLoaded ? st.trackTotal : null) }
    ];
    const order = (st.orders && st.orders[st.tab]) || 'default';
    return '<div class="xa-an-tabs-wrap">' +
      '<div class="xa-an-tabs" role="tablist" aria-label="主播作品">' +
        tabs.map(function (t) {
          const on = st.tab === t.key;
          return '<button type="button" role="tab" aria-selected="' + (on ? 'true' : 'false') + '" class="xa-an-tab' + (on ? ' on' : '') + '" data-xa="anchor-tab" data-tab="' + t.key + '">' +
            esc(t.label) + (t.count != null ? ' <span class="cnt">(' + esc(String(t.count)) + ')</span>' : '') + '</button>';
        }).join('') +
      '</div>' +
      '<div class="xa-an-orders" role="group" aria-label="排序">' +
        ANCHOR_ORDERS.map(function (o) {
          const on = order === o[0];
          return '<button type="button" class="xa-an-order' + (on ? ' on' : '') + '" data-xa="anchor-order" data-order="' + o[0] + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(o[1]) + '</button>';
        }).join('') +
      '</div>' +
    '</div>';
  }
  function anchorAlbumRowHtml(a) {
    const id = String(a.id || '');
    const desc = a.subTitle || a.intro || '暂无简介';
    return '<button type="button" class="xa-an-alb" data-xa="album" data-id="' + esc(id) + '">' +
      '<span class="xa-an-albcov" aria-hidden="true"><span class="xa-an-disc"></span>' + coverHtml(a, 'xa-an-acov', { title: a.title || '' }) + '</span>' +
      '<span class="xa-an-albinfo">' +
        '<span class="xa-an-albt">' + esc(a.title || '未命名专辑') + '</span>' +
        '<span class="xa-an-albd">' + esc(desc) + '</span>' +
        '<span class="xa-an-albm">' + icon('play') + '<span>' + esc(fmtCount(a.playCount || 0)) + '</span></span>' +
      '</span>' +
    '</button>';
  }
  function anchorTrackRowHtml(t) {
    const tid = normId(t.trackId != null ? t.trackId : t.id);
    const albumId = String(t.albumId || '');
    const sub = [anchorShortAlbum(t.albumTitle), fmtDur(t.duration), fmtCount(t.playCount || 0) + ' 次播放'].filter(Boolean).join(' · ');
    const cur = P.current;
    const curTid = (cur && cur.xmly) ? String(cur.trackId) : '';
    const on = !!(curTid && curTid === tid);
    const playing = !!(on && P.playing);
    return '<div class="xa-an-trk' + (on ? ' on' : '') + '" data-xa="anchor-track" data-id="' + esc(tid) + '" data-album="' + esc(albumId) + '" data-xa-tid="' + esc(tid) + '" role="button" tabindex="0">' +
      coverHtml(t, 'xa-an-tcov', { title: t.title || '' }) +
      '<span class="xa-an-tinfo">' +
        '<span class="xa-an-tt">' + esc(t.title || '未命名声音') + '</span>' +
        '<span class="xa-an-ts">' + esc(sub) + '</span>' +
      '</span>' +
      '<span class="xa-an-tacts">' +
        '<button type="button" class="xa-an-tbtn xa-an-play xa-row-play" data-xa="anchor-play" data-id="' + esc(tid) + '" aria-label="' + (playing ? '暂停' : '播放') + '" title="' + (playing ? '暂停' : '播放') + '">' + icon(playing ? 'pause' : 'play') + '</button>' +
        '<button type="button" class="xa-an-tbtn" data-xa="anchor-download" data-id="' + esc(tid) + '" aria-label="下载" title="下载">' + icon('download') + '</button>' +
      '</span>' +
    '</div>';
  }
  function anchorListHtml(st) {
    const isAlbum = st.tab !== 'track';
    const k = anchorListKeys(isAlbum ? 'album' : 'track');
    const items = st[k.items] || [];
    const loading = !!st[k.loading];
    const err = st[k.err] || '';
    if (!items.length && loading) return loadingHtml(isAlbum ? '正在加载专辑…' : '正在加载声音…');
    if (!items.length && err) {
      return emptyHtml('refresh', '加载失败', err,
        '<button type="button" class="xa-btn pri sm" data-xa="anchor-retry-list" data-kind="' + (isAlbum ? 'album' : 'track') + '">' + icon('refresh') + '重试</button>');
    }
    if (!items.length) {
      return emptyHtml(isAlbum ? 'headphones' : 'list', isAlbum ? '暂无专辑' : '暂无声音',
        isAlbum ? '这位主播还没有发布专辑。' : '这位主播还没有发布声音。');
    }
    let body = '<div class="xa-an-list" role="list">' + items.map(function (it) {
      return isAlbum ? anchorAlbumRowHtml(it) : anchorTrackRowHtml(it);
    }).join('') + '</div>';
    if (st[k.hasMore]) {
      body += '<button type="button" class="xa-an-more" data-xa="anchor-more"' + (loading ? ' disabled' : '') + '>' +
        (loading ? '加载中…' : ('加载更多' + (isAlbum ? '专辑' : '声音') + icon('down'))) + '</button>';
    } else {
      body += '<div class="xa-an-end">' + (isAlbum ? '已显示全部 ' + items.length + ' 张专辑' : '已显示全部 ' + items.length + ' 条声音') + '</div>';
    }
    return body;
  }
  function viewAnchor(id) {
    const head = subHead('主播', '<button type="button" class="xa-ico xa-an-ref" data-xa="anchor-refresh" aria-label="刷新" title="刷新">' + icon('refresh') + '</button>');
    if (xmlyOff()) {
      return head + emptyHtml('headphones', '喜马拉雅内容已关闭',
        '管理员可在「设置 → 有声书来源」中重新开启；本地有声书不受影响。',
        '<button type="button" class="xa-btn sec sm" data-xa="lv1" data-to="local">去本地资源库</button>' +
        '<button type="button" class="xa-btn pri sm" data-xa="retry-status">重新检查</button>');
    }
    const st = S.anchor;
    if (!st || st.uid !== id) return head + loadingHtml('正在加载主播…');
    let body;
    if (!st.profile && st.profileErr) {
      body = emptyHtml('refresh', '主播资料加载失败', st.profileErr,
        '<button type="button" class="xa-btn pri sm" data-xa="anchor-retry-profile">' + icon('refresh') + '重试</button>');
    } else if (!st.profile) {
      body = loadingHtml('正在加载主播资料…');
    } else {
      body = anchorProfileHtml(st) + anchorTabsHtml(st) + anchorListHtml(st);
    }
    return head + body;
  }

  /* ── 我的 ── */
  function viewMe(sub) {
    if (xmlyOff()) return xmlyDisabledHtml();
    const st = S.status;
    const logged = !!(st && st.loggedIn);
    ensureContinue();
    let body = '';
    if (!logged) {
      body = '<div class="xa-acc"><div class="xa-acc-top"><span class="xa-ava lg">' + icon('users') + '</span>' +
        '<div><div class="xa-acc-name">未登录</div><div class="xa-acc-uid">站点共享账号 · 由管理员统一登录</div></div></div>' +
        '<div class="xa-acc-note">' + (canLogin()
          ? '登录后可全站共用该账号的订阅、收藏与收听记录；仅管理员可操作。'
          : '由管理员统一登录，普通用户可浏览免费内容与本地资源库。') + '</div>' +
        /* 未登录时听时不可用（额度查的是共享账号），普通用户只看到状态 */
        '<div class="xa-quota"><span class="xa-quota-t">可用听时：<b>未登录</b></span></div>' +
        (canLogin() ? '<div class="xa-aacts" style="margin-top:12px"><button type="button" class="xa-btn pri" data-xa="open-login" style="flex:1">' + icon('key') + '登录喜马拉雅</button></div>' : '') +
      '</div>';
      if (S.me.err) body += '<div class="xa-msg">' + esc(S.me.err) + '</div>';
    } else {
      if (!S.me.loaded && !S.me.loading) loadMe(false);
      if (!S.quota && !S.quotaLoading && !S.quotaErr) loadQuota();
      const tab = S.me.tab || 'upd';
      if (tab === 'upd' && !S.me.updates && !S.me.updatesLoading && !S.me.histBusy) loadUpdates(false);
      const prof = S.me.profile || {};
      const nick = prof.nickname || st.nickname || '听书人';
      const uid = prof.uid || st.uid || '';
      const avatar = prof.avatar || st.avatar || '';
      body = '<div class="xa-acc"><div class="xa-acc-top">' +
        '<span class="xa-ava lg">' + (avatar ? '<img src="' + esc(avatar) + '" alt="">' : esc(nick.slice(0, 1) || '听')) + '</span>' +
        '<div class="xa-acc-meta"><div class="xa-acc-name">' + esc(nick) + '</div><div class="xa-acc-uid">UID ' + esc(uid || '—') + ' · 站点共享账号</div></div>' +
        (st.vip || prof.vip ? '<span class="xa-tag accent">VIP</span>' : '<span class="xa-tag">已登录</span>') +
      '</div>' +
      '<div class="xa-quota">' +
        '<span class="xa-quota-t">可用听时：<b>' + esc(quotaText()) + '</b></span>' +
        '<span class="xa-quota-acts">' +
          '<button type="button" class="xa-btn sec sm" data-xa="quota"' + (S.quotaLoading ? ' disabled' : '') + '>' + (S.quotaLoading ? '查询中…' : '查询听时') + '</button>' +
          '<button type="button" class="xa-btn pri sm" data-xa="claim"' + (S.claiming ? ' disabled' : '') + '>' + (S.claiming ? '领取中…' : '领取听时') + '</button>' +
        '</span>' +
      '</div>' +
      (S.quotaErr ? '<div class="xa-msg" style="margin-top:6px">' + esc(S.quotaErr) + '</div>' : '') +
      '</div>';
      if (S.me.err) body += '<div class="xa-msg">' + esc(S.me.err) + '</div>';
      const q = String(S.me.histQ || '');
      body += '<div class="xa-hsearch' + (q.trim() ? ' has-q' : '') + '" data-xa-me-search>' +
        '<div class="xa-hsbar">' +
          '<span class="xa-hsico">' + icon('search') + '</span>' +
          '<input type="search" class="xa-hsin" data-xa-me-input placeholder="搜索收听内容" value="' + esc(q) + '" aria-label="搜索收听内容" autocomplete="off" enterkeyhint="search">' +
          '<button type="button" class="xa-hsclear" data-xa="me-clear" aria-label="清空搜索" title="清空搜索">' + icon('close') + '</button>' +
        '</div>' +
          '<button type="button" class="xa-href' + (S.me.histBusy ? ' spin' : '') + '" data-xa="me-refresh" aria-label="刷新" title="刷新"' + (S.me.histBusy ? ' disabled' : '') + '>' + icon('refresh') + '</button>' +
      '</div>';
      const tabs = [['upd', '听更新'], ['subs', '订阅'], ['history', '历史'], ['likes', '收藏']];
      body += '<nav class="xa-metabs">' + tabs.map(function (t) {
        return '<button type="button" class="' + (tab === t[0] ? 'on' : '') + '" data-xa="me-tab" data-id="' + t[0] + '">' + t[1] + '</button>';
      }).join('') + '</nav>';
      body += '<div class="xa-me-panel" data-xa-me-panel>' + mePanelHtml(tab) + '</div>';
      body += '<div class="xa-linkrow" style="margin-top:8px">' + icon('download') + '<b>下载管理</b><em>' + dlsCount() + '</em>' +
        '<button type="button" class="xa-iconbtn" data-xa="goto" data-to="downloads" aria-label="进入下载管理">' + icon('chevron') + '</button></div>';
      body += '<div class="xa-linkrow">' + icon('folder') + '<b>本地资源库</b><em>查看本地有声书</em>' +
        '<button type="button" class="xa-iconbtn" data-xa="lv1" data-to="local" aria-label="去本地资源库">' + icon('chevron') + '</button></div>';
      body += '<div class="xa-linkrow">' + icon('headphones') + '<b>播放音质</b><em>' + esc(qualityLabel()) + '</em>' +
        '<button type="button" class="xa-iconbtn" data-xa="cycle-quality" aria-label="切换音质" title="切换音质">' + icon('refresh') + '</button></div>';
      if (canLogin()) {
        body += '<button type="button" class="xa-logout" data-xa="logout">退出登录</button>';
      }
      if (st && st.enabled === false) body += '<div class="xa-msg warn">在线有声书已被管理员关闭，仅本地资源库可用。</div>';
    }
    if (!logged) {
      /* 未登录也能管理本地数据与音质 */
      body += '<div class="xa-linkrow">' + icon('download') + '<b>下载管理</b><em>' + dlsCount() + '</em>' +
        '<button type="button" class="xa-iconbtn" data-xa="goto" data-to="downloads" aria-label="进入下载管理">' + icon('chevron') + '</button></div>';
      body += '<div class="xa-linkrow">' + icon('folder') + '<b>本地资源库</b><em>查看本地有声书</em>' +
        '<button type="button" class="xa-iconbtn" data-xa="lv1" data-to="local" aria-label="去本地资源库">' + icon('chevron') + '</button></div>';
      body += '<div class="xa-linkrow">' + icon('headphones') + '<b>播放音质</b><em>' + esc(qualityLabel()) + '</em>' +
        '<button type="button" class="xa-iconbtn" data-xa="cycle-quality" aria-label="切换音质" title="切换音质">' + icon('refresh') + '</button></div>';
    }
    return channelHead('online', sub) + body;
  }
  function qualityLabel() {
    const k = X && X.quality ? X.quality() : 'auto';
    const hit = ((X && X.QUALITIES) || []).filter(function (q) { return q.key === k; })[0];
    return hit ? (hit.label + ' · ' + hit.sub) : '自动';
  }
  function cycleQuality() {
    const list = (X && X.QUALITIES) || [];
    if (!list.length) return;
    const cur = X.quality();
    const i = Math.max(0, list.findIndex(function (q) { return q.key === cur; }));
    const next = list[(i + 1) % list.length];
    X.setQuality(next.key);
    toast('播放音质：' + next.label + '（' + next.sub + '）');
    repaint(true);
  }

  /* ── 下载管理 ── */
  function dls() {
    if (S.dls) return S.dls;
    let v = [];
    try { v = FM.store.read('xmly.dls', []); } catch (e) { v = []; }
    S.dls = Array.isArray(v) ? v : [];
    return S.dls;
  }
  function saveDls() {
    try { FM.store.write('xmly.dls', dls().slice(0, 100)); FM.store.touch('xmly.dls'); } catch (e) {}
  }
  function dlsCount() {
    const list = dls();
    if (!list.length) return '暂无';
    const n = list.filter(function (x) { return x.status === 'done' || x.status === 'started'; }).length;
    return n + ' 集';
  }
  function dlRecord(item, patch) {
    const list = dls();
    const tid = normId(item.trackId || item.id);
    let hit = list.filter(function (x) { return String(x.trackId) === tid; })[0];
    if (!hit) {
      hit = { trackId: tid, albumId: normId(item.albumId), title: item.title || '', artist: item.artist || '', cover: item.cover || '', at: Date.now(), status: 'pending' };
      list.unshift(hit);
    }
    Object.assign(hit, patch || {});
    hit.at = Date.now();
    saveDls();
    return hit;
  }
  async function downloadTracks(items) {
    if (!X || !items || !items.length) return;
    let okN = 0, failN = 0;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const tid = normId(it.trackId || it.id);
      if (!tid) continue;
      dlRecord(it, { status: 'pending' });
      if (S.lastPage === 'downloads') repaint(true);
      try {
        const r = await X.download(it);
        dlRecord(it, { status: 'done', filePath: (r && r.filePath) || '', started: !!(r && r.started), quality: (r && r.quality) || X.quality() });
        okN++;
      } catch (e) {
        dlRecord(it, { status: 'error', error: errMsg(e) });
        failN++;
        if (failN === 1) toast('下载失败：' + errMsg(e), 'warn');
      }
      if (S.lastPage === 'downloads') repaint(true);
    }
    if (okN) toast((failN ? '已开始下载 ' + okN + ' 集，' + failN + ' 集失败' : '已开始下载 ' + okN + ' 集') + '，可在下载管理查看');
    if (S.lastPage === 'album' || S.lastPage === 'me' || S.lastPage === 'anchor') repaint(true);
  }
  function nativeDls() {
    try {
      return (FM.android && typeof FM.android.xmlyDownloads === 'function') ? (FM.android.xmlyDownloads() || null) : null;
    } catch (e) { return null; }
  }
  function viewDownloads(sub) {
    const list = dls();
    const native = nativeDls();
    const head = subHead('下载管理',
      '<button type="button" class="xa-ico" data-xa="dl-clear" aria-label="清空记录" title="清空记录">' + icon('trash') + '</button>');
    let body = '<div class="xa-store"><div class="xa-store-top"><b>喜马拉雅下载记录</b><span class="xa-sub">' + list.length + ' 条</span></div>' +
      '<div class="xa-sub" style="margin-top:8px;line-height:1.6">桌面端保存到「下载/星海FM」；手机端由 App 下载队列处理，可在系统通知栏查看进度。音质：' + esc(qualityLabel()) + '</div></div>';
    if (!list.length) {
      body += emptyHtml('download', '还没有下载任务', '在专辑详情点「下载全部」，或多选章节后点「下载」。',
        '<button type="button" class="xa-btn pri sm" data-xa="lv1" data-to="online">去挑一本有声书</button>');
      return head + body;
    }
    body += '<div class="xa-list" style="margin-top:12px">' + list.map(function (t) {
      const nv = native && native[t.trackId];
      let st = '', tag = '', pct = -1;
      if (nv) {
        const nstate = nv.state || '';
        if (nstate === 'done') { st = '已下载到本机，可离线播放'; tag = '<span class="xa-tag accent">已下</span>'; }
        else if (nstate === 'error') { st = '下载失败，可移除记录后重试'; tag = '<span class="xa-tag warn">失败</span>'; }
        else {
          const tot = Number(nv.total) || Number(nv.size) || 0, ld = Number(nv.loaded) || 0;
          pct = tot > 0 ? Math.max(0, Math.min(100, Math.round(ld * 100 / tot))) : 0;
          st = nstate === 'queued' ? '排队中…' : ('下载中 ' + pct + '%');
          tag = '<span class="xa-tag">进行中</span>';
        }
      } else {
        st = t.status === 'error' ? '下载失败：' + (t.error || '请重试')
          : (t.started ? '已交给 App 下载队列' : (t.status === 'done' ? '已完成 · 保存到「下载/星海FM」' : '下载中…'));
        tag = t.status === 'error' ? '<span class="xa-tag warn">失败</span>' : (t.status === 'done' || t.started ? '<span class="xa-tag accent">已下</span>' : '<span class="xa-tag">进行中</span>');
      }
      return '<div class="xa-task"><div class="xa-task-top">' +
        coverHtml(t, 's40', { title: t.title }) +
        '<div class="xa-task-info"><div class="xa-task-t">' + esc(t.title || ('声音 ' + t.trackId)) + '</div>' +
          '<div class="xa-task-s">' + esc([t.artist, fmtDate(t.at / 1000)].filter(Boolean).join(' · ')) + '</div></div>' +
        tag +
      '</div>' + (pct >= 0 ? '<div class="xa-bar"><i style="width:' + pct + '%"></i></div>' : '') +
      '<div class="xa-task-foot"><span>' + esc(st) + '</span>' +
        '<button type="button" class="xa-btn text" data-xa="dl-remove" data-id="' + esc(t.trackId) + '">移除记录</button></div></div>';
    }).join('') + '</div>';
    return head + body;
  }

  /* 壳里下载队列变化（进度/完成/删除）→ 下载管理页原地重画；其它页面不管 */
  function downloadsChanged() {
    if (S.lastPage !== 'downloads') return;
    if (!location.hash || location.hash.indexOf('#/audiobook/online/downloads') !== 0) return;
    repaint(true);
  }

  /* ── 事件 ── */
  function pageOf(sub) {
    sub = sub || [];
    const p = sub[0] || '';
    if (p === 'yting') {
      const q = sub[1] || '';
      if (q === 'cat') return 'ycat';
      if (q === 'series') return 'yseries';
      if (q === 'album') return 'yalbum';
      if (q === 'search') return 'ysearch';
      return 'yhome';
    }
    if (p === 'cat') return 'cat';
    if (p === 'rank') return 'rank';
    if (p === 'search') return 'search';
    if (p === 'album') return 'album';
    if (p === 'anchor') return 'anchor';
    if (p === 'me') return 'me';
    if (p === 'downloads') return 'downloads';
    return 'home';
  }
  /* 专辑详情页进入过渡的判定（喜马拉雅 album / 云听 yalbum）：
     从别的页面或另一张专辑进入才算「进入」，数据回来后的重绘与页内换签不算。 */
  const ALBUM_ENTER_MS = 340;   /* 与 css/xmly.css 里 .xa-enter-album 的 0.34s 动画时长一致；过渡中重绘按已过时间续播 */
  function isAlbumPage(page) { return page === 'album' || page === 'yalbum'; }
  function albumKeyOf(page, sub) {
    sub = sub || [];
    if (page === 'album') return sub[1] ? String(sub[1]) : '';
    if (page === 'yalbum') return sub[2] ? String(sub[2]) : '';
    return '';
  }
  function albumEnterOf(page, sub, lastPage, lastAlbumKey) {
    if (!isAlbumPage(page)) return false;
    const key = albumKeyOf(page, sub);
    return !!key && (lastPage !== page || String(lastAlbumKey || '') !== key);
  }
  function showTabbar() {
    if (!location.hash || location.hash.indexOf('#/audiobook/online') !== 0) return false;
    let seg = [];
    try { seg = decodeURIComponent(location.hash.replace(/^#\/?/, '')).split('/').filter(Boolean); } catch (e) { return false; }
    const p = seg[2] || '';
    if (p === 'yting') {
      const q = seg[3] || '';
      return q === '' || q === 'cat';
    }
    return p === '' || p === 'cat' || p === 'rank' || p === 'me';
  }

  function bind(wrap, sub) {
    bindPlayer();
    const page = pageOf(sub);
    wrap.addEventListener('click', function (e) {
      const el = e.target.closest('[data-xa]');
      if (!el || !wrap.contains(el)) return;
      const act = el.getAttribute('data-xa');
      const id = el.getAttribute('data-id') || '';
      /* 播放按钮在行内部：优先处理 */
      if (act === 'lv1') {
        const to = el.getAttribute('data-to');
        hashTo(to === 'local' ? '#/audiobook' : (to === 'yting' ? '#/audiobook/online/yting' : '#/audiobook/online'));
        return;
      }
      if (act === 'yt-tab') {
        const to = el.getAttribute('data-to');
        hashTo('#/audiobook/online/yting' + (to ? '/' + to : ''));
        return;
      }
      if (act === 'yt-album') {
        if (!id) return;
        hashTo('#/audiobook/online/yting/album/' + encodeURIComponent(id));
        return;
      }
      if (act === 'yt-album-menu') {
        openSheetMenu('云听专辑', [
          { label: '刷新', icon: 'refresh', onClick: function () { S.album = null; S.albumErr = ''; S.albumInfoLoading = false; S.albumLoading = false; S.albumTracks = []; S.albumTrackErr = ''; S.albumHasMore = false; S.albumPage = 1; repaint(true); } },
          { label: '前往云听官方 App', icon: 'share-box', onClick: function () { openYtOfficial(); } }
        ]);
        return;
      }
      if (act === 'yt-chan') {
        if (!id || id === String(S.ytChanId)) return;
        ytLayoutSeq++;
        S.ytChanId = id; S.ytLayout = null;
        const h = '#/audiobook/online/yting/cat/' + encodeURIComponent(id);
        if (String(location.hash || '') !== h) hashTo(h); else repaint(true);
        return;
      }
      if (act === 'yt-layout-more') { loadYtLayoutMore(); return; }
      if (act === 'yt-series') {
        if (!id) return;
        hashTo('#/audiobook/online/yting/series/' + encodeURIComponent(id));
        return;
      }
      if (act === 'yt-subject') {
        const st = S.ytSeries;
        if (!st) return;
        const subj = id || '';
        if (String(st.subjectId || '') === String(subj)) return;
        st.subjectId = subj;
        st.items = []; st.total = 0; st.hasMore = false; st.page = 1; st.itemsErr = ''; st.itemsLoading = false;
        const h = '#/audiobook/online/yting/series/' + encodeURIComponent(st.id) + (subj ? '/' + encodeURIComponent(subj) : '');
        if (String(location.hash || '') !== h) hashTo(h); else repaint(true);
        return;
      }
      if (act === 'yt-series-more') {
        if (S.ytSeries) loadYtSeriesItems(S.ytSeries, true);
        return;
      }
      if (act === 'yt-single') { if (id) playYtSingle(id); return; }
      if (act === 'yt-play-history') {
        const tid = normId(el.getAttribute('data-tid') || id);
        const items = ytContinueItems();
        const it = items.filter(function (x) { return String(x.trackId) === tid; })[0];
        if (!it) return;
        const cur = P.current;
        if (cur && cur.yting && String(cur.trackId) === tid && P.media && P.media.src && !P.media.error) { P.toggle(); return; }
        playItems([it], 0);
        return;
      }
      if (act === 'yt-featured-refresh') {
        S.ytFeatured = null; S.ytFeaturedErr = ''; S.ytFeaturedLoading = false;
        ensureYtFeatured(true);
        repaintIfYt(true);
        return;
      }
      if (act === 'yt-retry-home' || act === 'yt-retry-cat') {
        /* 重试前重新探开关：开启/关闭在服务端改了（或上次加载失败）时，页面才能从禁用/错误态恢复 */
        const retryCat = act === 'yt-retry-cat';
        if (retryCat) {
          S.ytChannels = null; S.ytChannelsErr = ''; S.ytChannelsLoading = false;
          S.ytLayout = null;
        } else {
          S.ytFeatured = null; S.ytFeaturedErr = ''; S.ytFeaturedLoading = false;
        }
        loadYtStatus(true).then(function () {
          /* 重绘后由 view() 按当前页补拉对应数据（yhome→精选/继续，ycat→频道/布局） */
          repaint(true);
        });
        return;
      }
      if (act === 'yt-retry-layout') { ensureYtLayout(true); repaint(true); return; }
      if (act === 'yt-retry-album') {
        loadYtStatus(true).then(function () {
          if (S.ytEnabled) { S.album = null; S.albumErr = ''; S.albumInfoLoading = false; }
          repaint(true);
        });
        return;
      }
      if (act === 'yt-retry-series') {
        if (S.ytSeries) { S.ytSeries.info = null; S.ytSeries.infoErr = ''; S.ytSeries.infoLoading = false; }
        repaint(true);
        return;
      }
      if (act === 'yt-retry-series-items') {
        const st = S.ytSeries;
        if (st) { st.itemsErr = ''; st.itemsLoading = false; loadYtSeriesItems(st, false); }
        repaint(true);
        return;
      }
      if (act === 'yt-official') { e.preventDefault(); openYtOfficial(); return; }
      if (act === 'yt-resolve') { doYtResolve(); return; }
      if (act === 'yt-back') { hashTo('#/audiobook/online/yting'); return; }
      if (act === 'yt-q-clear') {
        S.ytQ = '';
        const inp = wrap.querySelector('[data-xa-yt-input]');
        if (inp) inp.value = '';
        const box = wrap.querySelector('[data-xa-yt-loaded]');
        if (box) { box.innerHTML = ytLoadedSectionHtml(); return; }
        repaint(true);
        return;
      }
      if (act === 'tab') {
        const to = el.getAttribute('data-to');
        hashTo('#/audiobook/online' + (to ? '/' + to : ''));
        return;
      }
      if (act === 'goto') {
        const to = el.getAttribute('data-to');
        hashTo('#/audiobook/online/' + to);
        return;
      }
      if (act === 'back') { hashTo('#/audiobook/online'); return; }
      if (act === 'open-search') { hashTo(page.charAt(0) === 'y' ? '#/audiobook/online/yting/search' : '#/audiobook/online/search'); return; }
      if (act === 'open-login') { if (!canLogin()) { toast('只有管理员可以登录喜马拉雅'); return; } openLoginModal(); return; }
      if (act === 'retry-status') {
        /* 重新检查：清掉错误态并强制重读两个来源开关（管理员可能在别处改过） */
        S.statusErr = '';
        refreshSourceStatus();
        return;
      }
      if (act === 'retry-home') { S.home = null; S.homeErr = ''; S.homeLoading = false; S.homeRank = null; S.homeRankLoading = false; repaint(true); return; }
      if (act === 'retry-cats') { S.cats = null; S.catsErr = ''; S.catsLoading = false; repaint(true); return; }
      if (act === 'retry-cat') { S.catErr = ''; loadCatalogue(false, true); return; }
      if (act === 'cat-refresh') { refreshCats(); return; }
      if (act === 'retry-rank') { S.rankErr = ''; loadRanking(); return; }
      if (act === 'rank-refresh') { loadRanking(true); return; }
      if (act === 'retry-search') { S.searchErr = ''; doSearch(1, false); return; }
      if (act === 'retry-hot') { S.hot = null; S.hotErr = ''; S.hotLoading = false; loadHot(); repaint(true); return; }
      if (act === 'retry-album') { S.albumErr = ''; S.albumInfoLoading = false; S.album = null; repaint(true); return; }
      if (act === 'retry-tracks') { S.albumTrackErr = ''; S.albumLoading = false; repaint(true); return; }
      if (act === 'retry-related') { S.related = null; S.relatedErr = ''; S.relatedLoading = false; repaint(true); return; }
      if (act === 'retry-comments') { S.albumComments = null; S.albumCommentsErr = ''; S.albumCommentsLoading = false; repaint(true); return; }
      if (act === 'home-expand') {
        const key = el.getAttribute('data-key') || '';
        S.homeExpanded[key] = !S.homeExpanded[key];
        repaint(true); return;
      }
      if (act === 'home-page') {
        const pid = Number(id) || 0;
        if (pid === Number(S.homePageId || 0) && S.home) return;
        S.homePageId = pid; S.homeTabId = 0; S.homeExpanded = {};
        S.home = null; S.homeErr = ''; S.homeLoading = false;
        repaint(false); return;
      }
      if (act === 'home-tab') {
        const tid = Number(id) || 0;
        if (tid === Number(S.homeTabId || 0) && S.home) return;
        S.homeTabId = tid; S.homeExpanded = {};
        S.home = null; S.homeErr = ''; S.homeLoading = false;
        repaint(false); return;
      }
      if (act === 'cat') {
        const cid = id || S.catId;
        if (String(cid) === String(S.catId) && !S.catMeta) return;
        catSeq++;
        S.catId = String(cid); S.catMeta = '';
        S.catAlbums = []; S.catTotal = 0; S.catHasMore = false; S.catPage = 1; S.catErr = ''; S.catLoading = false;
        hashTo('#/audiobook/online/cat/' + encodeURIComponent(cid));
        return;
      }
      if (act === 'cat-sub') {
        const mid = id || '';
        if (String(mid) === String(S.catMeta || '')) return;
        catSeq++;
        S.catMeta = mid;
        S.catAlbums = []; S.catTotal = 0; S.catHasMore = false; S.catPage = 1; S.catErr = ''; S.catLoading = false;
        const h = '#/audiobook/online/cat/' + encodeURIComponent(S.catId) + (mid ? '/' + encodeURIComponent(mid) : '');
        if (String(location.hash || '') !== h) hashTo(h); else repaint(true);
        return;
      }
      if (act === 'cat-sort') {
        const s = Number(id) || 1;
        if (s !== S.catSort) {
          catSeq++;
          S.catSort = s; S.catAlbums = []; S.catTotal = 0; S.catHasMore = false; S.catPage = 1; S.catErr = ''; S.catLoading = false;
          loadCatalogue(false);
        }
        return;
      }
      if (act === 'cat-more') { loadCatalogue(true); return; }
      if (act === 'rank-cat') {
        const cid = Number(id) || 0;
        if (!cid || cid === (rankExpect().cat || 0)) return;
        const cat = (S.rankCats || []).filter(function (c) { return Number(c.id) === cid; })[0];
        const first = cat && cat.tabs && cat.tabs[0] ? Number(cat.tabs[0].rankingId) : 0;
        hashTo('#/audiobook/online/rank/' + encodeURIComponent(String(cid)) + (first ? '/' + encodeURIComponent(String(first)) : ''));
        return;
      }
      if (act === 'rank-sub') {
        const rid = Number(id) || 0;
        if (!rid || rid === rankExpect().rankingId) return;
        const cid = rankExpect().cat || 0;
        hashTo('#/audiobook/online/rank' + (cid ? '/' + encodeURIComponent(String(cid)) : '') + '/' + encodeURIComponent(String(rid)));
        return;
      }
      if (act === 'search-word') {
        const q = el.getAttribute('data-q') || '';
        if (!q) return;
        S.searchQ = q; S.searchKind = 'all'; S.searchRes = null; S.searchPage = 1; S.searchHasMore = false; S.searchErr = ''; S.searchLoading = false;
        if (X.pushSearchHistory) X.pushSearchHistory(q);
        doSearch(1, false); return;
      }
      if (act === 'clear-history') {
        if (X.clearSearchHistory) X.clearSearchHistory();
        repaint(true); return;
      }
      if (act === 'search-clear') {
        S.searchSeq++;
        S.searchQ = ''; S.searchKind = 'all'; S.searchRes = null; S.searchPage = 1; S.searchHasMore = false; S.searchErr = ''; S.searchLoading = false;
        repaint(true);
        setImmediateSafe(function () {
          const inp = document.querySelector('.xa-search-bar input');
          if (inp) { try { inp.focus(); } catch (e) {} }
        });
        return;
      }
      if (act === 'search-kind') {
        const k = id || 'all';
        if (!S.searchQ) {
          if (k !== S.searchKind) { S.searchKind = k; repaint(true); }
          return;
        }
        if (k === S.searchKind) return;
        S.searchKind = k; S.searchRes = null; S.searchPage = 1; S.searchHasMore = false; S.searchErr = ''; S.searchLoading = false;
        doSearch(1, false);
        return;
      }
      if (act === 'search-more') {
        if (S.searchKind === 'all' || S.searchLoading) return;
        doSearch(S.searchPage + 1, true);
        return;
      }
      if (act === 'anchor') {
        if (!id) return;
        hashTo('#/audiobook/online/anchor/' + encodeURIComponent(id));
        return;
      }
      if (act === 'anchor-follow') { toggleAnchorFollow(); return; }
      if (act === 'anchor-tab') { anchorSetTab(el.getAttribute('data-tab')); return; }
      if (act === 'anchor-order') {
        if (!S.anchor) return;
        anchorSetOrder(S.anchor.tab, el.getAttribute('data-order'));
        return;
      }
      if (act === 'anchor-expand') {
        if (!S.anchor) return;
        S.anchor.expanded = !S.anchor.expanded;
        repaintAnchor();
        return;
      }
      if (act === 'anchor-more') {
        if (!S.anchor) return;
        anchorLoad(S.anchor.tab, true, {});
        return;
      }
      if (act === 'anchor-refresh') { anchorRefresh(); return; }
      if (act === 'anchor-retry-profile') {
        if (!S.anchor) return;
        S.anchor.profileErr = '';
        loadAnchorProfile(true);
        return;
      }
      if (act === 'anchor-retry-list') {
        if (!S.anchor) return;
        const kind = el.getAttribute('data-kind') === 'track' ? 'track' : 'album';
        const k = anchorListKeys(kind);
        S.anchor[k.err] = '';
        S.anchor[k.loaded] = false;
        anchorLoad(kind, false, { force: true });
        return;
      }
      if (act === 'anchor-play') {
        const st = S.anchor;
        if (!st || !Array.isArray(st.tracks) || !st.tracks.length) return;
        const idx = st.tracks.findIndex(function (t) { return normId(t.trackId != null ? t.trackId : t.id) === id; });
        if (idx < 0) return;
        playItems(st.tracks, idx);
        return;
      }
      if (act === 'anchor-download') {
        const st = S.anchor;
        if (!st || !Array.isArray(st.tracks)) return;
        const t = st.tracks.filter(function (x) { return normId(x.trackId != null ? x.trackId : x.id) === id; })[0];
        if (t) downloadTracks([t]);
        return;
      }
      if (act === 'anchor-track') {
        const albumId = el.getAttribute('data-album') || '';
        if (albumId) hashTo('#/audiobook/online/album/' + encodeURIComponent(albumId));
        return;
      }
      if (act === 'album') {
        if (!id) return;
        hashTo('#/audiobook/online/album/' + encodeURIComponent(id));
        return;
      }
      if (act === 'album-desc') { S.albumDescOpen = !S.albumDescOpen; repaint(true); return; }
      if (act === 'album-tab') {
        const t = id || 'list';
        if (t !== 'list' && t !== 'similar' && t !== 'comments') return;
        if (S.albumTab !== t) { S.albumTab = t; repaint(true); }
        return;
      }
      if (act === 'album-comments-more') { loadAlbumComments(true); return; }
      if (act === 'album-anchor-follow') {
        if (S.albumFollowBusy) return;
        if (!S.status || !S.status.loggedIn) {
          if (canLogin()) openLoginModal();
          else toast('由管理员统一登录后共享关注');
          return;
        }
        const an = S.album && S.album.anchor;
        const uid = anchorIdOf((an && an.uid) || (S.album && S.album.uid));
        if (!uid) { toast('缺少主播信息', 'warn'); return; }
        const wantOn = el.getAttribute('data-on') === '1';
        const aid = S.albumId;
        S.albumFollowBusy = true;
        repaint(true);
        X.anchorFollow(uid, wantOn).then(function () {
          if (S.albumId !== aid) return;
          S.albumFollowBusy = false;
          S.anchorFollowed = wantOn;
          S.anchorSelf = false;
          toast(wantOn ? '已关注' : '已取消关注');
          repaint(true);
        }, function (e) {
          if (S.albumId !== aid) return;
          S.albumFollowBusy = false;
          toast(errMsg(e), 'warn');
          repaint(true);
        });
        return;
      }
      if (act === 'album-asc') {
        S.albumAsc = !S.albumAsc; S.albumTracks = []; S.albumHasMore = false; S.albumPage = 1; S.albumTrackErr = ''; S.albumLoading = false;
        repaint(true); return;
      }
      if (act === 'album-more') { loadAlbumTracks(true); return; }
      if (act === 'album-menu') {
        openSheetMenu('专辑', [
          { label: '刷新', icon: 'refresh', onClick: function () { S.album = null; S.albumErr = ''; S.albumInfoLoading = false; S.albumLoading = false; S.albumTracks = []; S.albumTrackErr = ''; S.related = null; S.relatedErr = ''; S.relatedLoading = false; S.albumComments = null; S.albumCommentsErr = ''; S.albumCommentsLoading = false; S.albumCommentsHasMore = false; S.albumCommentsPage = 1; S.albumCommentsTotal = 0; S.albumCommentsAvg = 0; S.albumCommentsScoreSum = 0; S.albumCommentsScoreCount = 0; S.albumCommentsSeq++; S.anchorFollowed = null; S.anchorSelf = false; S.albumFollowBusy = false; repaint(true); } },
          { label: '下载全部章节', icon: 'download', onClick: function () { if (S.albumTracks.length) downloadTracks(S.albumTracks); else toast('章节还没加载好', 'warn'); } },
          { label: '多选章节', icon: 'list', onClick: function () { S.multi = { picked: {} }; repaint(true); } }
        ]);
        return;
      }
      if (act === 'album-sub') {
        if (!S.status || !S.status.loggedIn) {
          if (canLogin()) openLoginModal();
          else toast('由管理员统一登录后共享订阅');
          return;
        }
        const aid = String(S.albumId || (S.album && S.album.id) || '');
        const on = !S.subscribed[aid];
        X.subscribe(aid, on).then(function (r) {
          S.subscribed[aid] = !!on;
          S.me.loaded = false;
          toast(on ? (r && r.already ? '已订阅' : '已订阅') : '已取消订阅');
          repaint(true);
        }, function (e) { toast(errMsg(e), 'warn'); });
        return;
      }
      if (act === 'album-play-all') {
        if (!S.albumTracks.length) { toast('章节还没加载好', 'warn'); return; }
        if (S.multi) S.multi = null;
        playItems(S.albumTracks, 0);
        return;
      }
      if (act === 'album-download-all') {
        if (!S.albumTracks.length) { toast('章节还没加载好', 'warn'); return; }
        downloadTracks(S.albumTracks);
        return;
      }
      if (act === 'album-multi') {
        S.multi = S.multi ? null : { picked: {} };
        repaint(true); return;
      }
      if (act === 'album-track') {
        const tid = normId(id);
        if (S.multi) {
          if (S.multi.picked[tid]) delete S.multi.picked[tid]; else S.multi.picked[tid] = true;
          repaint(true); return;
        }
        const idx = S.albumTracks.findIndex(function (t) { return normId(t.trackId != null ? t.trackId : t.id) === tid; });
        playItems(S.albumTracks, idx < 0 ? 0 : idx);
        return;
      }
      if (act === 'track-menu') {
        const tid = normId(id);
        const list = page === 'search' ? ((S.searchRes && S.searchRes.tracks) || []) : (S.albumTracks || []);
        const t = list.filter(function (x) { return normId(x.trackId != null ? x.trackId : x.id) === tid; })[0];
        if (!t) return;
        openTrackMenu(t, list, page === 'search' ? '' : (S.albumId || ''));
        return;
      }
      if (act === 'multi-toggle-all') {
        if (!S.multi) return;
        const on = el.getAttribute('data-all') === '1';
        if (on) S.albumTracks.forEach(function (t) { S.multi.picked[normId(t.trackId != null ? t.trackId : t.id)] = true; });
        else S.multi.picked = {};
        repaint(true); return;
      }
      if (act === 'multi-close') { S.multi = null; repaint(true); return; }
      if (act === 'multi-act') {
        if (!S.multi) return;
        const picked = S.albumTracks.filter(function (t) { return !!S.multi.picked[normId(t.trackId != null ? t.trackId : t.id)]; });
        const how = el.getAttribute('data-act');
        if (!picked.length) { toast('请先勾选章节', 'warn'); return; }
        const tracks = picked.map(function (t) { return X.buildTrack(t); });
        if (how === 'next') { P.playNext(tracks); toast('已设为下一首播放（' + tracks.length + ' 集）'); S.multi = null; repaint(true); }
        else if (how === 'queue') { P.addToQueue(tracks); toast('已加入播放队列（' + tracks.length + ' 集）'); S.multi = null; repaint(true); }
        else if (how === 'download') { downloadTracks(picked); S.multi = null; repaint(true); }
        else if (how === 'sub') {
          if (!S.status || !S.status.loggedIn) { if (canLogin()) openLoginModal(); else toast('由管理员统一登录后共享订阅'); return; }
          const aid = String(S.albumId || '');
          X.subscribe(aid, true).then(function () { S.subscribed[aid] = true; S.me.loaded = false; toast('已订阅'); repaint(true); },
            function (e) { toast(errMsg(e), 'warn'); });
        }
        return;
      }
      if (act === 'play-track') {
        const tid = normId(id);
        const albumId = el.getAttribute('data-album') || '';
        const cur = P.current;
        if (cur && cur.xmly && String(cur.trackId) === tid && P.media && P.media.src && !P.media.error) { P.toggle(); return; }
        /* 当前结果里能凑一组队列就整组播 */
        const R = S.searchRes || {};
        let pool;
        if (page === 'me') {
          const tab = S.me.tab || 'upd';
          if (tab === 'history') pool = historyFiltered();
          else if (tab === 'upd') pool = updatesFiltered();
          else pool = likesFiltered();
        } else pool = (R.tracks || []).length ? R.tracks : ((S.me.likes || []).length ? S.me.likes : []);
        let hit = pool.filter(function (t) { return normId(t.trackId != null ? t.trackId : t.id) === tid; })[0];
        if (!hit) hit = { trackId: tid, albumId: albumId };
        const idx = pool.indexOf(hit);
        playItems(pool.length ? pool : [hit], idx < 0 ? 0 : idx);
        return;
      }
      if (act === 'play-history') {
        const tid = normId(el.getAttribute('data-tid') || id);
        const items = continueItems();
        const it = items.filter(function (x) { return String(x.trackId) === tid; })[0] || { trackId: tid };
        const cur = P.current;
        if (cur && cur.xmly && String(cur.trackId) === tid && P.media && P.media.src && !P.media.error) { P.toggle(); return; }
        playItems([it], 0);
        return;
      }
      if (act === 'play-update') {
        const tid = normId(el.getAttribute('data-tid') || id);
        const list = updatesFiltered();
        const idx = list.findIndex(function (x) { return normId(x.trackId != null ? x.trackId : x.id) === tid; });
        if (idx < 0) return;
        const cur = P.current;
        if (cur && cur.xmly && String(cur.trackId) === tid && P.media && P.media.src && !P.media.error) { P.toggle(); return; }
        playItems(list, idx);
        return;
      }
      if (act === 'upd-menu') {
        const tid = normId(el.getAttribute('data-tid') || id);
        const list = updatesFiltered();
        const hit = list.filter(function (x) { return normId(x.trackId != null ? x.trackId : x.id) === tid; })[0];
        if (!hit) return;
        openTrackPopMenu(el, hit, list, hit.albumId || '', 'updates');
        return;
      }
      if (act === 'me-tab') { S.me.tab = id || 'upd'; repaint(true); return; }
      if (act === 'hist-clear' || act === 'me-clear') {
        S.me.histQ = '';
        repaint(true);
        setImmediateSafe(function () {
          const inp = document.querySelector('.xa-hsin');
          if (inp) { try { inp.focus(); } catch (e) {} }
        });
        return;
      }
      if (act === 'hist-refresh' || act === 'me-refresh') { refreshHistory(); return; }
      if (act === 'hist-menu') {
        const tid = normId(el.getAttribute('data-tid') || id);
        const list = historyFiltered();
        const hit = list.filter(function (x) { return String(x.trackId) === tid; })[0];
        if (!hit) return;
        openTrackPopMenu(el, hit, list, hit.albumId || '', 'history');
        return;
      }
      if (act === 'like-menu') {
        const tid = normId(el.getAttribute('data-id') || el.getAttribute('data-tid') || id);
        const list = likesFiltered();
        const hit = list.filter(function (x) { return normId(x.trackId != null ? x.trackId : x.id) === tid; })[0];
        if (!hit) return;
        openTrackPopMenu(el, hit, list, hit.albumId || '', 'likes');
        return;
      }
      if (act === 'me-more-history') { loadMoreHistory(); return; }
      if (act === 'quota') { loadQuota(); repaint(true); return; }
      if (act === 'claim') {
        if (S.claimUncertain) {
          openConfirm({ title: '上次领取结果未知', message: '请先在喜马拉雅 App 核对是否已领取成功，确认后才会再次领取。', okText: '仍要领取', danger: true }).then(function (ok) {
            if (!ok) return;
            S.claimUncertain = false;
            claimQuota(); repaint(true);
          });
          return;
        }
        claimQuota(); repaint(true); return;
      }
      if (act === 'me-more-subs') { loadMeMore('subs'); return; }
      if (act === 'me-more-likes') { loadMeMore('likes'); return; }
      if (act === 'cycle-quality') { cycleQuality(); return; }
      if (act === 'logout') {
        if (!canLogin()) { toast('只有管理员可以退出喜马拉雅登录'); return; }
        openConfirm({ title: '退出喜马拉雅登录？', message: '全站共用该账号；退出后订阅、历史与收藏将不可用，本地资源库不受影响。', okText: '退出登录', danger: true }).then(function (ok) {
          if (!ok) return;
          X.logout().then(function () {
            resetXmlyData(); S.status = null;
            closeLayers();
            getStatus(true).then(function () { repaint(false); });
            toast('已退出喜马拉雅登录');
          }, function (e) { toast(errMsg(e), 'warn'); });
        });
        return;
      }
      if (act === 'dl-remove') {
        const tid = normId(id);
        if (FM.android && typeof FM.android.removeDownload === 'function') {
          try { FM.android.removeDownload('xmly:' + tid); } catch (e) {}
        }
        S.dls = dls().filter(function (x) { return String(x.trackId) !== tid; });
        saveDls(); repaint(true); return;
      }
      if (act === 'dl-clear') {
        openConfirm({ title: '清空下载记录？', message: '这里只清空应用内的下载记录，已保存到磁盘的音频文件不会删除。', okText: '清空', danger: true }).then(function (ok) {
          if (!ok) return;
          S.dls = []; saveDls(); repaint(true);
        });
        return;
      }
    });

    /* 声音行是 div[role=button]，补键盘激活（Enter / 空格） */
    wrap.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && e.target && e.target.matches && e.target.matches('[data-xa-yt-idin]')) {
        e.preventDefault();
        S.ytResolveInput = String(e.target.value || '');
        doYtResolve();
        return;
      }
      if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
      const el = e.target && e.target.closest ? e.target.closest('[data-xa="anchor-track"]') : null;
      if (!el || e.target !== el || !wrap.contains(el)) return;
      e.preventDefault();
      el.click();
    });

    wrap.addEventListener('input', function (e) {
      const yti = e.target && e.target.closest ? e.target.closest('[data-xa-yt-input],[data-xa-yt-idin]') : null;
      if (yti) {
        if (yti.hasAttribute('data-xa-yt-idin')) {
          S.ytResolveInput = String(yti.value || '');
          if (S.ytResolveErr) { S.ytResolveErr = ''; repaint(true); }
          return;
        }
        S.ytQ = String(yti.value || '');
        const box = wrap.querySelector('[data-xa-yt-loaded]');
        if (box) box.innerHTML = ytLoadedSectionHtml();
        return;
      }
      const inp = e.target && e.target.closest ? e.target.closest('[data-xa-me-input],[data-xa-hist-input]') : null;
      if (!inp) return;
      S.me.histQ = String(inp.value || '');
      const bar = inp.closest('.xa-hsearch') || inp.closest('.xa-lsearch');
      if (bar) bar.classList.toggle('has-q', !!S.me.histQ.trim());
      const panel = wrap.querySelector('[data-xa-me-panel]');
      if (panel) { panel.innerHTML = mePanelHtml(S.me.tab || 'upd'); return; }
      const list = wrap.querySelector('[data-xa-hist-list]');
      if (list) { list.innerHTML = historyListHtml(); return; }
      const lbox = wrap.querySelector('[data-xa-like-list]');
      if (lbox) lbox.innerHTML = likesListHtml();
    });

    wrap.addEventListener('submit', function (e) {
      const ytf = e.target.closest('[data-xa-form="ytsearch"]');
      if (ytf) {
        e.preventDefault();
        const yi = ytf.querySelector('input[name="q"]');
        S.ytQ = yi ? String(yi.value || '') : String(S.ytQ || '');
        const box = wrap.querySelector('[data-xa-yt-loaded]');
        if (box) box.innerHTML = ytLoadedSectionHtml(); else repaint(true);
        return;
      }
      const f = e.target.closest('[data-xa-form="search"]');
      if (!f) return;
      e.preventDefault();
      const inp = f.querySelector('input[name="q"]');
      const q = inp ? String(inp.value || '').trim() : '';
      if (!q) {
        S.searchSeq++;
        S.searchQ = ''; S.searchKind = 'all'; S.searchRes = null; S.searchPage = 1; S.searchHasMore = false; S.searchErr = ''; S.searchLoading = false;
        repaint(true); return;
      }
      S.searchQ = q; S.searchRes = null; S.searchPage = 1; S.searchHasMore = false; S.searchErr = ''; S.searchLoading = false;
      if (X.pushSearchHistory) X.pushSearchHistory(q);
      doSearch(1, false);
    });
  }

  /* 渲染入口：sub 为 #/audiobook/online 之后的路径段数组 */
  function view(sub) {
    sub = sub || [];
    const page = pageOf(sub);
    const albumKey = albumKeyOf(page, sub);
    const enterAlbum = albumEnterOf(page, sub, S.lastPage, S.lastAlbumKey);
    if (page !== 'album' && S.multi) S.multi = null;
    if (page !== 'rank') { rankSeq++; S.rankLoading = false; }
    const h = String(location.hash || '');
    if (h !== lastLayersHash) { lastLayersHash = h; closeLayers(); }
    const wrap = document.createElement('div');
    wrap.className = 'xa-view';
    wrap.setAttribute('data-xa-page', page);
    let html = '';
    try {
      if (!X) {
        html = '<div class="xa-empty"><b>在线有声书模块未加载</b></div>';
      } else if (page === 'home') {
        html = viewHome();
        ensureHome();
      } else if (page === 'cat') {
        const sid = sub[1] ? String(sub[1]) : '';
        const smid = sub[2] ? String(sub[2]) : '';
        if (sid && sid !== String(S.catId)) {
          catSeq++;
          S.catId = sid; S.catMeta = ''; S.catAlbums = []; S.catTotal = 0; S.catHasMore = false; S.catPage = 1; S.catErr = ''; S.catLoading = false;
        }
        if (smid !== String(S.catMeta || '')) {
          catSeq++;
          S.catMeta = smid; S.catAlbums = []; S.catTotal = 0; S.catHasMore = false; S.catPage = 1; S.catErr = ''; S.catLoading = false;
        }
        if (!S.cats && !S.catsErr) ensureCats();
        html = viewCat(sub);
        if (S.cats) setImmediateSafe(ensureCatPage);
      } else if (page === 'rank') {
        const rcat = sub[1] ? (Number(sub[1]) || 0) : 0;
        const rsub = sub[2] ? (Number(sub[2]) || 0) : 0;
        if (rcat !== (Number(S.rankCat) || 0) || rsub !== (Number(S.rankSub) || 0)) {
          rankSeq++;
          S.rankCat = rcat; S.rankSub = rsub;
          if (!rankHasCurrent()) S.rank = null;
          S.rankErr = ''; S.rankLoading = false;
        }
        html = viewRank(sub);
        setImmediateSafe(ensureRankPage);
      } else if (page === 'search') {
        html = viewSearch(sub);
        getStatus().then(function () {});
      } else if (page === 'yhome') {
        html = viewYtHome();
        syncYtStatusForView();
        if (S.ytStatusLoaded && S.ytEnabled) { ensureYtFeatured(); ensureYtContinue(); }
      } else if (page === 'ycat') {
        if (sub[2] && String(sub[2]) !== String(S.ytChanId)) {
          ytLayoutSeq++;
          S.ytChanId = String(sub[2]); S.ytLayout = null;
        }
        html = viewYtCat(sub);
        syncYtStatusForView();
        if (S.ytStatusLoaded && S.ytEnabled) {
          ensureYtChannels();
          if (S.ytChannels && S.ytChanId) setImmediateSafe(ensureYtLayout);
        }
      } else if (page === 'yseries') {
        const sid = normId(sub[2] || '');
        const subj = sub[3] ? String(sub[3]) : '';
        if (!sid) { html = subHead('云听合集', '', { backAct: 'yt-back' }) + emptyHtml('headphones', '缺少合集编号', '返回频道重新进入。'); }
        else {
          html = viewYtSeries(sub);
          syncYtStatusForView();
          if (S.ytStatusLoaded && S.ytEnabled) ensureYtSeries(sid, subj);
        }
      } else if (page === 'ysearch') {
        html = viewYtSearch(sub);
        syncYtStatusForView();
        if (S.ytStatusLoaded && S.ytEnabled) ensureYtFeatured();
      } else if (page === 'yalbum') {
        const aid = sub[2] ? String(sub[2]) : '';
        if (!aid) { html = subHead('云听专辑', '', { backAct: 'yt-back' }) + emptyHtml('headphones', '缺少专辑编号', '返回频道重新进入。'); }
        else {
          html = viewAlbum(sub, aid, true);
          syncYtStatusForView();
          if (S.ytStatusLoaded && S.ytEnabled) ensureAlbum(aid, true);
        }
      } else if (page === 'album') {
        const aid = sub[1] ? String(sub[1]) : '';
        if (!aid) { html = subHead('专辑详情') + emptyHtml('headphones', '缺少专辑编号', '返回频道重新进入。'); }
        else { html = viewAlbum(sub, aid, false); ensureAlbum(aid); }
      } else if (page === 'anchor') {
        const auid = anchorIdOf(sub[1]);
        if (!auid) { html = subHead('主播') + emptyHtml('users', '缺少主播编号', '返回上一页重新进入。'); }
        else { html = viewAnchor(auid); ensureAnchor(auid); }
      } else if (page === 'me') {
        const hadStatus = !!S.status;
        html = viewMe(sub);
        getStatus().then(function (st) {
          if (!st) return;
          if (!hadStatus) { repaint(true); return; }
          if (st.enabled === false) return;
          if (st.loggedIn && !S.me.loaded && !S.me.loading) loadMe(false);
          if (st.loggedIn) ensureContinue();
        });
      } else if (page === 'downloads') {
        html = viewDownloads(sub);
      } else {
        html = viewHome();
        ensureHome();
      }
      /* 在线子页（非云听）：直链进入时先探来源开关，关闭态整页提示而不是接口错误页 */
      if (page !== 'yhome' && page !== 'ycat' && page !== 'yseries' && page !== 'ysearch' && page !== 'yalbum' &&
          page !== 'downloads' && !xmlyOff()) {
        ensureXmlyStatus();
      }
    } catch (e) {
      html = emptyHtml('refresh', '页面渲染失败', (e && e.message) || '请重试',
        '<button type="button" class="xa-btn pri sm" data-xa="retry-home">重试</button>');
    }
    wrap.innerHTML = html;
    const hasAlbum = isAlbumPage(page) && html.indexOf('class="xa-album') >= 0;
    const enterKey = isAlbumPage(page) && albumKey ? page + ':' + albumKey : '';
    const enterAge = enterKey && S.albumEnterKey === enterKey && S.albumEnterAt ? (Date.now() - S.albumEnterAt) : -1;
    if (enterAlbum) {
      S.albumEnterKey = enterKey;
      S.albumEnterAt = Date.now();
      S.albumEnterPending = true;
    }
    const continuing = !enterAlbum && enterAge >= 0 && enterAge < ALBUM_ENTER_MS;
    if (enterAlbum || continuing) {
      wrap.classList.add('xa-enter-album');
      wrap.style.animation = 'none';   /* 接管全局 .view > * 的 viewIn，避免两层入场动画叠加 */
      if (continuing && enterAge > 0) wrap.style.setProperty('--xa-enter-delay', '-' + enterAge + 'ms');
      S.albumEnterPending = !hasAlbum;
    } else if (isAlbumPage(page) && albumKey && S.albumEnterPending && hasAlbum) {
      wrap.classList.add('xa-enter-content');
      S.albumEnterPending = false;
    }
    if (!isAlbumPage(page) || !albumKey) {
      S.albumEnterKey = '';
      S.albumEnterAt = 0;
      S.albumEnterPending = false;
    }
    S.lastPage = page;
    S.lastAlbumKey = albumKey;
    bind(wrap, sub);
    setTimeout(syncPlaying, 0);
    return wrap;
  }
  let lastLayersHash = '';
  function setImmediateSafe(fn) {
    Promise.resolve().then(function () {
      try { fn(); } catch (e) {}
    });
  }

  /* 本地资源库视图里的频道头部（.xa-view-embed）不在 xmly view 的 wrap 里，这里全局代理它的少量按钮 */
  function bindGlobal() {
    document.addEventListener('click', function (e) {
      const el = e.target.closest ? e.target.closest('[data-xa]') : null;
      if (!el) return;
      const embed = el.closest('.xa-view-embed');
      if (!embed || el.closest('.xa-view:not(.xa-view-embed)')) return;
      const act = el.getAttribute('data-xa');
      if (act === 'lv1') {
        const to = el.getAttribute('data-to');
        hashTo(to === 'local' ? '#/audiobook' : (to === 'yting' ? '#/audiobook/online/yting' : '#/audiobook/online'));
      } else if (act === 'yt-tab') {
        const to = el.getAttribute('data-to');
        hashTo('#/audiobook/online/yting' + (to ? '/' + to : ''));
      } else if (act === 'tab') {
        const to = el.getAttribute('data-to');
        hashTo('#/audiobook/online' + (to ? '/' + to : ''));
      } else if (act === 'open-search') {
        /* 本地有声书页的搜索按钮与在线共用同一颗：交给 ui.js 打开本地搜索页 */
        if (FM.ui && typeof FM.ui.openLocalAudiobookSearch === 'function') FM.ui.openLocalAudiobookSearch();
        else hashTo('#/audiobook/online/search');
      }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      const order = ['xaPopRoot', 'xaSheetRoot', 'xaConfirmRoot', 'xaLoginRoot'];
      for (let i = 0; i < order.length; i++) {
        const el = document.getElementById(order[i]);
        if (el) { removeEl(order[i]); if (order[i] === 'xaLoginRoot') S.login.modal = null; return; }
      }
    });
    /* 头像图片加载失败（404 / 跨协议 / 网络异常）时退回统一兜底图；
       CSP 禁止内联 onerror，这里用捕获阶段代理 img error。 */
    document.addEventListener('error', function (e) {
      const img = e.target;
      if (!img || img.tagName !== 'IMG') return;
      const fb = img.getAttribute('data-avatar-fallback');
      if (fb && img.getAttribute('src') !== fb) img.setAttribute('src', fb);
    }, true);
  }
  if (typeof document !== 'undefined' && document.addEventListener) bindGlobal();

  FM.xmlyUI = {
    view: view,
    channelHead: channelHead,
    closeTopLayer: closeTopLayer,
    closeLayers: closeLayers,
    showTabbar: showTabbar,
    openLogin: openLoginModal,
    openConfirm: openConfirm,
    openSheetMenu: openSheetMenu,
    downloadTracks: downloadTracks,
    resetData: resetXmlyData,
    downloadsChanged: downloadsChanged,
    refreshSources: refreshSourceStatus,
    _internals: {
      S: S, getStatus: getStatus, fmtDur: fmtDur, fmtCount: fmtCount, fmtDate: fmtDate, plainText: plainText,
      xmlyOff: xmlyOff, xmlyDisabledHtml: xmlyDisabledHtml, ytDisabledHtml: ytDisabledHtml,
      refreshSourceStatus: refreshSourceStatus, ensureXmlyStatus: ensureXmlyStatus,
      viewHome: viewHome, viewSearch: viewSearch, viewAlbum: viewAlbum, viewAnchor: viewAnchor,
      fmtQuota: fmtQuota, quotaText: quotaText, loadQuota: loadQuota, claimQuota: claimQuota,
      avatarSrcOf: avatarSrcOf, avatarFallback: XA_AVATAR_FALLBACK,
      continueItems: continueItems, historyDayLabel: historyDayLabel, historyGroups: historyGroups,
      historyFiltered: historyFiltered, historyItemHtml: historyItemHtml, historyListHtml: historyListHtml,
      refreshHistory: refreshHistory, loadMoreHistory: loadMoreHistory, viewMe: viewMe,
      loadUpdates: loadUpdates, updatesFiltered: updatesFiltered, updItemHtml: updItemHtml,
      updatesListHtml: updatesListHtml, subsStripHtml: subsStripHtml, subsFiltered: subsFiltered,
      mePanelHtml: mePanelHtml,
      likesFiltered: likesFiltered, likesRowHtml: likesRowHtml, likesListHtml: likesListHtml, refreshLikes: refreshLikes,
      openPopMenu: openPopMenu, openTrackPopMenu: openTrackPopMenu,
      pageOf: pageOf, startGeetest: startGeetest, homeTabsHtml: homeTabsHtml,
      albumKeyOf: albumKeyOf, albumEnterOf: albumEnterOf, isAlbumPage: isAlbumPage,
      anchorIdOf: anchorIdOf, anchorShortAlbum: anchorShortAlbum, newAnchorState: newAnchorState,
      anchorListKeys: anchorListKeys, anchorFollowBtnHtml: anchorFollowBtnHtml,
      anchorTabsHtml: anchorTabsHtml, anchorAlbumRowHtml: anchorAlbumRowHtml,
      anchorTrackRowHtml: anchorTrackRowHtml, ANCHOR_ORDERS: ANCHOR_ORDERS,
      loadRanking: loadRanking, ensureRankPage: ensureRankPage, viewRank: viewRank,
      rankDefaults: rankDefaults, rankExpect: rankExpect, rankHasCurrent: rankHasCurrent,
      viewCat: viewCat, loadCatalogue: loadCatalogue, refreshCats: refreshCats,
      ytContinueItems: ytContinueItems, ytLoadedSectionHtml: ytLoadedSectionHtml, ytTrackBlocked: ytTrackBlocked,
      viewYtHome: viewYtHome, viewYtCat: viewYtCat, viewYtSeries: viewYtSeries, viewYtSearch: viewYtSearch,
      ytAlbumCardHtml: ytAlbumCardHtml, ytModuleHtml: ytModuleHtml, ytSeriesState: newYtSeriesState,
      showTabbarFromHash: function (hash) {
        const old = location.hash;
        try { location.hash = hash; return showTabbar(); } finally { location.hash = old; }
      }
    }
  };
})(window);
