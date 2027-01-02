/* ── ui.js · 界面渲染与交互 ───────────────────────────── */
(function (FM) {
  'use strict';
  const U = FM.util, L = FM.lib, P = FM.player, ABV = FM.audiobookView;
  const esc = U.escape, icon = U.icon, fmtT = U.fmtTime, fmtS = U.fmtSize, fmtD = U.fmtDur;

  const state = { view: 'home', cat: null, catKind: '', albumId: null, albumLib: '', radioId: '', q: '', qScope: 'all', qTab: 'album', detailQ: '', sortDesc: false, showHidden: false, page: 0, trackShown: 0, qMore: false, gridShown: 0, musicSearch: false, musicInput: '', musicQ: '', abInput: '', abQ: '', abSearchOpen: false, abTab: '', vlTab: '', vlTabKey: '', vlTabUser: false, vlSearchOpen: false, vlInput: '', vlQ: '' };
  const PAGE = 30;            // 专辑声音列表每页集数（手机端滚动加载也拿它当批大小）
  const SEARCH_ALBUMS = 24;   // 搜索结果首屏最多画多少张卡片（点「显示更多」才展开）
  const SEARCH_TRACKS = 40;   // 搜索结果首屏最多画多少行单集（音频 / 视频各自算）
  const GRID_BATCH = 60;      // 专辑网格每批画多少张卡（一次画几百张要几百毫秒）
  const TRACK_END = '已经到底啦~';   // 手机端滚动加载到底时的收尾文案
  let refs = {};
  let dragId = null;
  let catDragId = null;
  let queueOpen = false;
  let scrubbing = false;
  let menuEl = null;
  let menuOff = null;
  /* 浮层登记表：弹窗、抽屉这类挂在 modalRoot 上的层，打开时把自己的 close 压进来，
     关闭时摘掉。返回键从栈顶收，既不用按 DOM 猜顺序，也不用合成 mousedown。 */
  const layerStack = [];
  function pushLayer(close) { layerStack.push(close); }
  function dropLayer(close) {
    const i = layerStack.indexOf(close);
    if (i >= 0) layerStack.splice(i, 1);
  }
  let gridTail = null;        // 还没画出来的专辑（滚动加载用）
  let trackTail = null;       // 手机端还没画出来的曲目（滚动加载用）
  let abcatTail = null;       // 有声书分类全部页还没画出来的行（滚动加载用）
  let abcatRowOpts = null;    // 分类全部页行渲染上下文（分区 / 浏览库）
  let gridOpts = null;        // 当前网格的渲染上下文（跨库浏览时带 browseLib，追加批次沿用）
  let trackOpts = null;       // 当前曲目列表的渲染上下文（同上）
  let searchTail = null;      // 搜索结果当前标签下、还没画出来的条目（滚动加载用）
  let localSearchTimer = 0;   // 本地音乐搜索输入防抖
  let abSearchTimer = 0;      // 本地有声书搜索输入防抖
  let abContLiveAt = 0;       // 本地有声书「继续收听」进度条实时刷新节流
  let vlSearchTabs = null;    // 本地电影库页内搜索期间复用的页签数据（避免每次输入重建）
  let vlContLiveAt = 0;       // 本地电影库「继续观看」进度条实时刷新节流
  let searchTotal = 0;        // 当前标签的命中总数（副标题「当前显示 x / y」用）
  let searchCountOn = false;  // 命中超过首屏预算时才显示上面那个计数
  let statsViewTeardown = null;   // 统计页的实时订阅与定时器，换页时必须显式清掉
  let albumViewTeardown = null;   // 专辑管理页的批量抓取任务，换页 / 换库时必须停掉
  const RP = FM.radiopage;        // 电台播放页（js/radiopage.js），状态由本文件的播放器事件转发
  /* 批量补封面的任务状态：只在本次会话内有效，不落盘。
     rows 以专辑 id 为键（渲染时按 albumId 合并），离开页面再回来还能看到上次的抓取结果 */
  let coverJob = null;
  let amListScroll = 0;           // 专辑管理列表内部滚动位置（保存 / 停止后重绘别跳回顶部）
  let amScrollPage = -1;          // 上面那个滚动位置属于第几页：翻页后要回顶部

  const CAT_COLORS = ['#22d3ee', '#a855f7', '#f472b6', '#34d399', '#fbbf24', '#ff8a65', '#60a5fa', '#c084fc'];

  function $(id) { return document.getElementById(id); }

  /* 页内「← 返回」那一行：手机断点（≤760px，含安卓壳）不再画——
     它跟着内容滚走，长列表要滚回顶部才点得到，还白占一行高度。
     手机改由顶栏左侧那颗常驻的返回箭头承担（见 paintTopbar / goBack）。
     桌面端与 761px 以上保持原样。用函数而不是加载期常量：横竖屏、分屏改宽度后要跟着变。 */
  const APP = !!(FM.android && FM.android.native);
  function inlineBack() { return !APP && !isPhone(); }
  function backBtn(act) { return inlineBack() ? '<button class="link-btn" data-act="' + (act || 'back') + '">← 返回</button>' : ''; }
  function backSpare() { return inlineBack() ? '<span class="dl-page-spare"></span>' : ''; }

  function backHead(actions, backAct) {
    if (!inlineBack()) return '';
    return '<div class="view-head" style="padding:10px 2px 0">' + backBtn(backAct) +
      (actions ? '<div class="head-actions">' + actions + '</div>' : '') + '</div>';
  }

  /* ── 初始化 ── */
  function init() {
    refs = {
      view: $('view'), nav: $('nav'), catList: $('catList'), libStat: $('libStat'),
      topbar: $('topbar'), sidebar: $('sidebar'), drawerMask: $('drawerMask'), btnMenu: $('btnMenu'), brand: $('brand'), brandVer: $('brandVer'),
      tbBrand: $('tbBrand'), tbBack: $('tbBack'), tbTitle: $('tbTitle'), btnSettings: $('btnSettings'),
      libSwitch: $('libSwitch'), libName: $('libName'), libPath: $('libPath'), libBadge: $('libBadge'),
      btnAddCat: $('btnAddCat'),
      searchInput: $('searchInput'), searchClear: $('searchClear'),
      searchWrap: $('searchWrap'), searchPop: $('searchPop'),
      scanState: $('scanState'), scanStateText: $('scanStateText'),
      linkState: $('linkState'), linkStateText: $('linkStateText'),
      playerbar: $('playerbar'), pbCover: $('pbCover'), pbTitle: $('pbTitle'), pbSub: $('pbSub'), pbTime: $('pbTime'), pbFav: $('pbFav'), pbKind: $('pbKind'), pbLive: $('pbLive'),
      pbRadioBadge: $('pbRadioBadge'),
      pbQueue: $('pbQueue'), locateFab: $('locateFab'),
      btnPrev: $('btnPrev'), btnPlay: $('btnPlay'), btnNext: $('btnNext'),
      btnBack15: $('btnBack15'), btnFwd15: $('btnFwd15'),
      pbCur: $('pbCur'), pbDur: $('pbDur'), pbScrub: $('pbScrub'), pbTip: $('pbTip'),
      pbProgress: $('pbProgress'), pbProgressTip: $('pbProgressTip'),
      btnRate: $('btnRate'), btnLoop: $('btnLoop'), btnVol: $('btnVol'), volScrub: $('volScrub'), btnExpand: $('btnExpand'),
      volNum: $('volNum'), vVolNum: $('vVolNum'), btnLogout: $('btnLogout'),
      sheet: $('sheet'), sheetArt: $('sheetArt'), sheetArtImg: $('sheetArtImg'), btnCollapse: $('btnCollapse'),
      sheetCover: $('sheetCover'), sheetDisc: $('sheetDisc'), shTitle: $('shTitle'), shSub: $('shSub'),
      shSubText: $('shSubText'), shFavTag: $('shFavTag'), shTrialTag: $('shTrialTag'),
      shCur: $('shCur'), shDur: $('shDur'), shScrub: $('shScrub'), shTip: $('shTip'),
      shPlay: $('shPlay'), shPrev: $('shPrev'), shNext: $('shNext'), shBack: $('shBack'), shFwd: $('shFwd'),
      shRate: $('shRate'), shSleep: $('shSleep'), shLoop: $('shLoop'), shFav: $('shFav'),
      /* 移动端专属：操作行 + 控制行队列/定时 + 底部专辑卡 */
      shmDownload: $('shmDownload'), shmRate: $('shmRate'), shmFav: $('shmFav'), shmMore: $('shmMore'), shmLoop: $('shmLoop'),
      shmQueue: $('shmQueue'), shmSleep: $('shmSleep'),
      shAlbumCard: $('shAlbumCard'), shAlbumCover: $('shAlbumCover'),
      shAlbumTitle: $('shAlbumTitle'), shAlbumSub: $('shAlbumSub'), shAlbumFav: $('shAlbumFav'),
      /* 音乐播放页专属（在线 / 本地）：标签 / 歌词 / 操作行 / 面板 */
      mpFrame: $('mpFrame'), mpPager: $('mpPager'), mpArt: $('mpArt'),
      mpSearchBtn: $('mpSearchBtn'), mpTags: $('mpTags'), mpCredit: $('mpCredit'),
      mpLyric: $('mpLyric'), mpLyricCur: $('mpLyricCur'), mpLyricNext: $('mpLyricNext'),
      mpActions: $('mpActions'), mpLike: $('mpLike'), mpDownload: $('mpDownload'), mpMore: $('mpMore'),
      mpLoop: $('mpLoop'), mpQueue: $('mpQueue'),
      /* 音乐播放页全屏歌词页 */
      mpLrcView: $('mpLrcView'), mpLrcTitle: $('mpLrcTitle'), mpLrcArtist: $('mpLrcArtist'), mpLrcList: $('mpLrcList'),
      mpLrcCover: $('mpLrcCover'), mpLrcSetBtn: $('mpLrcSetBtn'),
      mpLrcCur: $('mpLrcCur'), mpLrcDur: $('mpLrcDur'), mpLrcScrub: $('mpLrcScrub'),
      mpLrcLike: $('mpLrcLike'), mpLrcBack: $('mpLrcBack'), mpLrcPlay: $('mpLrcPlay'), mpLrcNext: $('mpLrcNext'),
      /* 喜马拉雅播放页（XMPlus 版式，仅 #sheet.is-xmly 显示） */
      xpRoot: $('xpRoot'), xpCollapse: $('xpCollapse'), xpTitle: $('xpTitle'), xpTitlePop: $('xpTitlePop'), xpTitleFull: $('xpTitleFull'),
      xpAlbum: $('xpAlbum'), xpAlbumText: $('xpAlbumText'),
      xpAvaImg: $('xpAvaImg'), xpAnchorName: $('xpAnchorName'), xpAnchor: $('xpAnchor'), xpCov: $('xpCov'), xpCovImg: $('xpCovImg'), xpCovChar: $('xpCovChar'),
      xpPrev: $('xpPrev'), xpBack: $('xpBack'), xpPlay: $('xpPlay'), xpFwd: $('xpFwd'), xpNext: $('xpNext'),
      xpScrub: $('xpScrub'), xpTip: $('xpTip'), xpCur: $('xpCur'), xpDur: $('xpDur'),
      xpRate: $('xpRate'), xpSleep: $('xpSleep'), xpLoop: $('xpLoop'), xpQueue: $('xpQueue'), xpMore: $('xpMore'),
      mpScrim: $('mpScrim'), mpPanel: $('mpPanel'), mpQueueCount: $('mpQueueCount'), mpLibTab: $('mpLibTab'),
      mpPanelClose: $('mpPanelClose'), mpSearchInput: $('mpSearchInput'), mpSearchClear: $('mpSearchClear'), mpChips: $('mpChips'),
      mpPanelBody: $('mpPanelBody'), mpTrackList: $('mpTrackList'), mpEmpty: $('mpEmpty'), mpEmptyTitle: $('mpEmptyTitle'),
      mpEmptyDesc: $('mpEmptyDesc'), mpEmptyAction: $('mpEmptyAction'), mpFootInfo: $('mpFootInfo'), mpClearQueue: $('mpClearQueue'),
      media: $('media'), vStage: $('vStage'), vUi: $('vUi'), vTitle: $('vTitle'), vSub: $('vSub'),
      vScrub: $('vScrub'), vTip: $('vTip'), vCur: $('vCur'), vDur: $('vDur'),
      vPlay: $('vPlay'), vPrev: $('vPrev'), vNext: $('vNext'), vRate: $('vRate'),
      vVol: $('vVol'), vVolScrub: $('vVolScrub'), vPip: $('vPip'), vCinema: $('vCinema'), vFull: $('vFull'),
      vCollapse: $('vCollapse'), vQueue: $('vQueue'), vBigPlay: $('vBigPlay'), vLoading: $('vLoading'),
      queuePanel: $('queuePanel'), sheetQueue: $('sheetQueue'), btnSheetQueue: $('btnSheetQueue'),
      btnQueueClose: $('btnQueueClose'), btnQueueClear: $('btnQueueClear'), queueCount: $('queueCount'),
      modalRoot: $('modalRoot'), toastRoot: $('toastRoot'), tabbar: $('tabbar'),
      main: $('main'), libLoading: $('libLoading'), libLoadingName: $('libLoadingName'), libLoadingHint: $('libLoadingHint'),
      scanMask: $('scanMask'), scanMaskName: $('scanMaskName'), scanMaskHint: $('scanMaskHint'),
      tcLoading: $('tcLoading'), tcName: $('tcName'), tcHint: $('tcHint')
    };
    state.sortDesc = !!FM.db.state().sortDesc;
    state.showHidden = !!FM.db.state().showHidden;
    if (FM.store.read('sideCollapsed', false)) $('app').classList.add('side-collapsed');
    setMenuState();
    if (refs.tabbar) {
      refs.tabbar.addEventListener('click', function (e) {
        const b = e.target.closest('[data-tab]');
        if (b) switchToTab(b.dataset.tab);
      });
    }

    /* 远程模式：断线提示 + 恢复后补刷；未授权时点提示条重连 */
    if (FM.fs.remote) {
      FM.fs.onLink(handleLink);
      if (refs.linkState) {
        refs.linkState.addEventListener('click', function () {
          if (FM.fs.link === 'auth' && FM.fs.desktop) openRemoteDialog();
        });
      }
    }

    /* 电台播放页（js/radiopage.js）用到的主界面能力：导航、提示、菜单、顶栏标题回写 */
    if (RP) {
      RP.configure({
        go: go,
        back: goBack,
        toast: toast,
        openMenu: openMenu,
        sleepMenu: sleepMenu,
        openModal: openModal,
        pushLayer: pushLayer,
        dropLayer: dropLayer,
        titleChanged: function (id, title) {
          if (state.view === 'radio' && state.radioId === id && !state.q && refs.tbTitle) refs.tbTitle.textContent = title || '电台';
        }
      });
    }
    bindChrome();
    bindView();
    bindPlayer();
    bindVideo();
    bindKeys();
    bindScrubs();
    window.addEventListener('hashchange', route);
    initChannelTrail();

    syncMode();
    renderNav();
    renderCats();
    renderStat();
    /* 冷启动直接落在深链（#/me、#/video 等）时先把路由解析掉：库还没恢复完也不能把状态丢回首页，
       后续库就绪时 renderAll 会按已解析好的 state.view 画出来 */
    const deepLink = location.hash && location.hash !== '#' && location.hash !== '#/';
    if (L.albums().length || deepLink) { route(); } else { renderWelcome(); routeStarted = true; }
    /* 上面 renderWelcome 那条路不走 renderMain，顶栏态在这里兜一次 */
    paintTopbar();
    paintSearchHint();
  }

  /* ── 远程链路提示：断线挂个条，恢复后自动补刷 ── */
  function paintLink(state) {
    const el = refs.linkState, txt = refs.linkStateText;
    if (!el) return;
    if (!FM.fs.remote || !state || state === 'online' || state === 'unknown') { el.hidden = true; return; }
    el.hidden = false;
    const auth = state === 'auth';
    el.classList.toggle('auth', auth);
    txt.textContent = auth ? '远程未授权，点此重连' : '离线，正在重连…';
    el.title = auth ? 'token 可能已失效，重新输入口令' : '网络断开，正在自动重试';
  }

  function handleLink(next, prev) {
    paintLink(next);
    renderStat();          // 侧栏徽标的小圆点跟着在线/离线变色
    if (next !== 'online' || (prev !== 'offline' && prev !== 'auth')) return;
    /* 恢复：本地还有库就补刷一次；一条库都没有说明开机就没连上，直接重载走完整启动。
       上次扫描成功（有缓存）就不重扫，断线前的内容照样能用 */
    if (!FM.fs.libs().length) { location.reload(); return; }
    toast('已重新连接');
    if (needRescan(FM.fs.activeId)) autoRescan(true);
    renderAll();
  }

  /* ── 通用 UI ── */
  /* ── 下载（只有 APK 有原生下载队列，桌面/浏览器里菜单项和按钮都不出现） ── */
  function canDownload() { return !!(FM.android && FM.android.canDownload); }

  function downloadTracks(list) {
    if (!canDownload()) return;
    if (!list || !list.length) { toast('没有可下载的内容', 'warn'); return; }
    if (!FM.android.download(list)) toast('没排上队，稍后再试', 'warn');
  }

  /* rel → 已下载条目，只有 APK 有；桌面/浏览器拿到空表 */
  function dlMap() {
    return (FM.android && FM.android.downloads) ? FM.android.downloads() : {};
  }

  function dlCount() { return Object.keys(dlMap()).length; }

  /* 某专辑里「已经下完」的曲目（播放/删除只认这些） */
  function dlTracks(albumId) {
    const map = dlMap();
    return L.albumTracks(albumId).filter(function (t) {
      const e = map[t.rel];
      return !!e && (e.state === 'done' || !e.state);
    });
  }

  /* 某专辑里所有有条目的曲目：完成 + 排队 + 下载中 + 失败 */
  function dlAll(albumId) {
    const map = dlMap();
    return L.albumTracks(albumId).filter(function (t) { return !!map[t.rel]; });
  }

  function dlPct(e) {
    if (!e) return 0;
    const total = e.total || e.size || 0;
    if (!total) return 0;
    return Math.max(0, Math.min(100, Math.floor((e.loaded || 0) * 100 / total)));
  }

  /* 行尾的状态文案：下载中 42% / 排队中 / 下载失败 / 空（已完成） */
  function dlStateText(e) {
    if (!e || e.state === 'done' || !e.state) return '';
    if (e.state === 'error') return '下载失败';
    if (e.state === 'queued') return '排队中';
    return '下载中 ' + dlPct(e) + '%';
  }

  /* 一组条目的汇总：完成多少、还有几个在跑 */
  function dlSummary(list) {
    const map = dlMap();
    let done = 0, doneSize = 0, active = 0, loaded = 0, total = 0, bad = 0;
    list.forEach(function (t) {
      const e = map[t.rel];
      if (!e) return;
      if (e.state === 'done' || !e.state) { done++; doneSize += e.size || t.size || 0; return; }
      if (e.state === 'error') { bad++; return; }
      active++;
      loaded += e.loaded || 0;
      total += e.total || e.size || t.size || 0;
    });
    return { done: done, size: doneSize, active: active, bad: bad, pct: total > 0 ? Math.floor(loaded * 100 / total) : 0 };
  }

  /* 播放队列只放已下载的曲目 */
  function playDlTracks(albumId, trackId) {
    const list = dlTracks(albumId);
    if (!list.length) { toast('这张专辑还没有下载内容', 'warn'); return; }
    let i = 0;
    if (trackId) i = Math.max(0, list.findIndex(function (t) { return t.id === trackId; }));
    P.setQueue(list, i, { autoplay: true });
  }

  /* 曲名前的已下载图标 */
  function dlFlag(t) {
    if (!t || !FM.android || !FM.android.downloaded || !FM.android.downloaded(t.rel)) return '';
    return '<span class="tk-dl" title="已下载">' + icon('download') + '</span>';
  }

  /* 壳推来「下载有变化」：下载页原地改数字，其它页面只补标记，别打断滚动 */
  /* 只有「有哪些条目」变了才整页重画（新入队 / 删除）；下载中→完成这种状态变化
     一秒来好几次，整页重画会把列表刷得一直闪、滚动也跟着跳回顶部，所以只就地改文案 */
  let dlSig = null;
  function dlKeysSignature() {
    return Object.keys(dlMap()).sort().join('|');
  }

  function inDlView() {
    return state.view === 'downloads' || state.view.indexOf('dl') === 0;
  }

  function downloadsChanged() {
    /* 喜马拉雅下载管理页单独订阅壳里的在线任务进度/状态变化 */
    try { if (FM.xmlyUI && typeof FM.xmlyUI.downloadsChanged === 'function') FM.xmlyUI.downloadsChanged(); } catch (e) {}
    const sig = dlKeysSignature();
    const changed = sig !== dlSig;
    dlSig = sig;
    if (inDlView()) {
      if (changed) {
        /* 条目真变了才重建；内外两层滚动位置都要保住，别让正在看的那一段跳回顶部 */
        const top = refs.view.scrollTop;
        const sc = refs.view.querySelector('.dl-scroll');
        const inner = sc ? sc.scrollTop : 0;
        renderMain({ quiet: true });
        refs.view.scrollTop = top;
        const sc2 = refs.view.querySelector('.dl-scroll');
        if (sc2) sc2.scrollTop = inner;
        renderNav();
      } else {
        patchDlProgress();
      }
      return;
    }
    if (!changed) return;
    syncDownloadFlags();
    renderNav();
  }

  /* 原地刷新下载页：进度、状态、汇总数字都在原节点上改，整页不重建 */
  function patchDlProgress() {
    const v = refs.view;
    const map = dlMap();
    /* 状态文案：下载中 42% / 排队中 / 下载失败，做完就空 */
    U.$$('.dl-state', v).forEach(function (el) {
      const e = map[el.dataset.rel];
      const txt = dlStateText(e);
      if (el.textContent !== txt) el.textContent = txt;
      el.classList.toggle('bad', !!(e && e.state === 'error'));
    });
    /* 下载详情的曲目行：下完的那一集要能点了，大小也是下完才有 */
    if (state.view === 'dlAlbum') {
      U.$$('.dl-track[data-id]', v).forEach(function (li) {
        const t = L.track(li.dataset.id);
        if (!t) return;
        const e = map[t.rel] || {};
        li.dataset.act = (!e.state || e.state === 'done') ? 'row-play-dl' : 'dl-wait';
        setNodeHtml(li.querySelector('.dl-tk-meta'), dlTrackMetaHtml(t, e));
      });
    }
    /* 下载管理的专辑行：大小 / 集数 / 下载中 3 集 · 41% */
    U.$$('.dl-meta[data-album]', v).forEach(function (el) {
      const a = L.album(el.dataset.album);
      if (a) setNodeHtml(el, dlAlbumMetaHtml(dlSummary(dlAll(a.id)), a));
    });
    /* 抬头汇总 */
    if (state.view === 'downloads') {
      const groups = dlGroups();
      const sub = v.querySelector('.dl-sub');
      if (sub) sub.textContent = dlPageSubText(groups);
      const used = v.querySelector('.dl-used');
      if (used) used.textContent = '已占用 ' + fmtS(dlUsedSize(groups));
    }
    if (state.view === 'dlAlbum' && state.albumId) {
      const a = L.album(state.albumId);
      if (!a) return;
      const hero = v.querySelector('.dl-hero-sub');
      if (hero) hero.textContent = dlHeroSubText(dlTracks(a.id).length, a.count, dlSummary(dlAll(a.id)));
      const tc = v.querySelector('.dl-tool-count');
      if (tc) tc.textContent = dlToolCountText(a.id);
    }
  }

  /* 内容没变就别动节点，别每秒重建一遍 */
  function setNodeHtml(el, html) {
    if (el && el.innerHTML !== html) el.innerHTML = html;
  }

  function syncDownloadFlags() {
    const map = dlMap();
    U.$$('.track[data-id], .hist-row[data-id]', refs.view).forEach(function (li) {
      if (li.dataset.lib) return;     /* 跨库条目按 id 查活动库会串，不补标记 */
      const t = L.track(li.dataset.id);
      const host = li.querySelector('.tk-title-row') || li.querySelector('.hr-title-row');
      if (!t || !host) return;
      const cur = host.querySelector('.tk-dl');
      const on = !!(map[t.rel]);
      if (on && !cur) host.insertAdjacentHTML('afterbegin', dlFlag(t));
      else if (!on && cur) cur.remove();
    });
  }

  /* key：同槽位只留一条（切库成功的提示被缓存警告顶掉，别两条并排挂着）；
     action：带按钮的提示，按钮自己打开 pointer-events（root 是 none） */
  const toastSlots = Object.create(null);

  function dismissToast(node) {
    if (!node || !node.parentNode) return;
    node.classList.add('out');
    setTimeout(function () { if (node.parentNode) node.remove(); }, 300);
  }

  function toast(msg, type, opts) {
    const o = opts || {};
    if (o.key && toastSlots[o.key]) { dismissToast(toastSlots[o.key]); delete toastSlots[o.key]; }
    const parts = [
      U.el('span', { html: icon(type === 'warn' ? 'moon' : 'check') }),
      U.el('span', { class: 'toast-txt', text: msg })
    ];
    let node = null;
    if (o.action) {
      parts.push(U.el('button', {
        class: 'toast-act', type: 'button', text: o.action.label,
        onclick: function () {
          dismissToast(node);
          if (o.key && toastSlots[o.key] === node) delete toastSlots[o.key];
          try { o.action.onPick(); } catch (e) { console.warn('[ui] toast 操作失败', e); }
        }
      }));
    }
    node = U.el('div', { class: 'toast' + (type ? ' ' + type : ''), role: 'status' }, parts);
    refs.toastRoot.appendChild(node);
    if (o.key) toastSlots[o.key] = node;
    setTimeout(function () {
      if (o.key && toastSlots[o.key] === node) delete toastSlots[o.key];
      dismissToast(node);
    }, o.ms || 2400);
  }

  /* ── 本地缓存写不进去 ──
     只弹一条，绝对不能跟「已切换到」并排：切库提示还在屏幕上就把它顶掉，
     换成一句说得清后果的合并文案。onBroken 每次启动只回调一次（store.js）。 */
  const TOAST_SWITCH = 'lib-switch';
  const TOAST_CACHE = 'cache-broken';

  function fmtFreed(bytes) {
    const kb = (bytes || 0) / 1024;
    return kb >= 1024 ? (kb / 1024).toFixed(1) + ' MB' : Math.max(1, Math.round(kb)) + ' KB';
  }

  /* 清理入口：清掉索引缓存后探一次写入，成功才敢说「好了」 */
  function clearLocalCache() {
    let r = { count: 0, bytes: 0 };
    try { r = FM.store.clearIndexCache(); } catch (e) { console.warn('[ui] 清理索引缓存失败', e); }
    const ok = FM.store.probe();
    if (ok) FM.store.resetBroken();
    if (ok) {
      toast(r.count
        ? '已清除 ' + r.count + ' 个资源库的索引缓存（约 ' + fmtFreed(r.bytes) + '），下次打开资源库时将重新扫描'
        : '索引缓存已清除', null, { key: TOAST_CACHE, ms: 4200 });
    } else {
      toast(r.count
        ? '已清除 ' + r.count + ' 个资源库的索引缓存，但仍无法写入，请检查设备剩余存储'
        : '索引缓存已清除，但仍无法写入，请检查设备剩余存储', 'warn', { key: TOAST_CACHE, ms: 6000 });
    }
    return ok;
  }

  /* 设置菜单里的「存储管理」：本机会占空间的东西按类型分开管
     —— 资源库索引 / 封面缓存 / 下载数据 / 在线音乐缓存。
     索引清了只是下次重开库时重扫；封面、下载与在线音乐缓存清了要重新联网拉取，所以这几类都走二次确认。 */
  function openStorageManager() {
    const TABS = [
      { id: 'index', label: '资源库索引' },
      { id: 'cover', label: '封面缓存' },
      { id: 'dl', label: '下载数据' },
      { id: 'online', label: '在线音乐' }
    ];
    const tabBar = U.el('div', { class: 'store-tabs' });
    const host = U.el('div', { class: 'store-host' });
    const panes = {};
    const tabBtns = {};

    function select(id) {
      if (!panes[id]) return;
      Object.keys(panes).forEach(function (k) { panes[k].node.hidden = k !== id; });
      Object.keys(tabBtns).forEach(function (k) { tabBtns[k].classList.toggle('on', k === id); });
      panes[id].paint();
    }

    /* ── 页一：资源库索引（原「缓存管理」的内容）──
       逐库列出索引缓存的大小 / 更新时间 / 规模，单库可清，也能一键全清。
       清的都是可重建的扫描结果，用户数据不在里面。 */
    function indexPane() {
      const sum = U.el('p', { class: 'cache-sum' });
      const list = U.el('div', { class: 'cache-list' });
      const clearBtn = U.el('button', { class: 'btn store-clear', type: 'button', text: '清除全部索引' });
      const node = U.el('div', { class: 'store-pane' }, [
        sum,
        list,
        U.el('div', { class: 'store-foot' }, [clearBtn]),
        U.el('p', { class: 'confirm-note', text: '索引缓存只是扫描结果，清除后下次打开资源库会重新扫描；分类、播放进度、收藏与设置不受影响。' })
      ]);
      clearBtn.onclick = function () { clearAll(); };

      function fmtAt(ts) {
        if (!ts) return '';
        const d = new Date(ts);
        const p = function (n) { return (n < 10 ? '0' : '') + n; };
        return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
          p(d.getHours()) + ':' + p(d.getMinutes());
      }

      /* 缓存的目录口径：写的是这份索引按什么结构扫的，不是当前的设置项 */
      const DIR_TEXT = { flat: '平铺结构', cat: '二级目录', auto: '自动检测' };

      function fmtNum(n) {
        return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
      }

      /* 按资源库归并：同一个库可能同时留着本命名空间和无前缀孤儿两份索引，算一行 */
      function groups() {
        let items = [];
        try { items = FM.store.indexCacheItems() || []; } catch (e) {}
        const map = new Map();
        items.forEach(function (it) {
          const id = it.libId || '';
          if (!map.has(id)) map.set(id, []);
          map.get(id).push(it);
        });
        const out = [];
        (FM.fs.libs() || []).forEach(function (l) {
          out.push({
            name: l.name || '未命名资源库', id: l.id,
            cur: l.id === FM.fs.activeId,
            items: map.get(l.id) || [], real: true
          });
          map.delete(l.id);
        });
        /* 库已经移除、或者登录前留下的无前缀孤儿：也要能看见、能清掉 */
        map.forEach(function (its, id) {
          out.push({
            name: id ? '已移除的资源库' : '旧版本索引', id: id, cur: false,
            title: id ? '库 id：' + id : '登录前遗留的无前缀索引',
            items: its, real: false
          });
        });
        return out;
      }

      /* 一行里要看得清三件事：这是哪个库（当前库带标记）、占多少空间、这份索引上次扫出什么 */
      function paint() {
        const gs = groups();
        let total = 0, cached = 0, libs = 0;
        list.textContent = '';
        gs.forEach(function (g) {
          const bytes = g.items.reduce(function (n, it) { return n + it.bytes; }, 0);
          /* 同一个库有新旧两份时，详情取最新的那份，体积算总和 */
          const primary = g.items.slice().sort(function (a, b) { return b.scannedAt - a.scannedAt; })[0] || null;
          total += bytes;
          if (g.real) { libs++; if (primary) cached++; }

          const head = U.el('div', { class: 'cache-head' }, [
            U.el('span', { class: 'cache-lib', text: g.name, title: g.title || g.name })
          ]);
          if (g.cur) head.appendChild(U.el('span', { class: 'cache-tag', text: '当前' }));
          head.appendChild(U.el('span', {
            class: 'cache-size' + (primary ? '' : ' none'),
            text: primary ? fmtFreed(bytes) : '无缓存'
          }));

          const main = U.el('div', { class: 'cache-main' }, [head]);
          const meta = U.el('div', { class: 'cache-meta' });
          if (!primary) {
            meta.appendChild(U.el('span', { class: 'cache-hint', text: '打开这个库时会重新扫描' }));
          } else if (!primary.ok) {
            meta.appendChild(U.el('span', { class: 'cache-chip warn', text: '索引结构无法识别，建议清除' }));
          } else {
            if (primary.scannedAt) {
              /* 相对时间更好懂，精确到分钟的时间挂 title：排查「怎么还是旧的」时才需要 */
              meta.appendChild(U.el('span', {
                class: 'cache-chip',
                text: U.fmtAgo(primary.scannedAt) + '更新',
                title: '上次扫描：' + fmtAt(primary.scannedAt)
              }));
            }
            if (primary.albums || primary.tracks) {
              meta.appendChild(U.el('span', { class: 'cache-chip', text: fmtNum(primary.albums) + ' 张专辑' }));
              meta.appendChild(U.el('span', { class: 'cache-chip', text: fmtNum(primary.tracks) + ' 集' }));
            }
            if (DIR_TEXT[primary.dirMode]) {
              meta.appendChild(U.el('span', { class: 'cache-chip', text: DIR_TEXT[primary.dirMode] }));
            }
            /* 新旧两份并存时体积比预期大，点明一下，别让人以为统计错了 */
            if (g.items.length > 1) meta.appendChild(U.el('span', { class: 'cache-chip warn', text: '含旧版遗留索引' }));
            if (!meta.childNodes.length) meta.appendChild(U.el('span', { class: 'cache-hint', text: '无索引详情' }));
          }
          main.appendChild(meta);

          const row = U.el('div', { class: 'cache-row' + (primary ? '' : ' is-empty') }, [main]);
          if (primary) {
            row.appendChild(U.el('button', {
              class: 'btn cache-btn', type: 'button', text: '清除',
              onclick: function () { clearList(g.items, '「' + g.name + '」的索引缓存'); }
            }));
          }
          list.appendChild(row);
        });
        sum.textContent = libs
          ? '共 ' + libs + ' 个资源库 · ' + cached + ' 个已缓存 · 占用 ' + (total ? fmtFreed(total) : '0 KB')
          : '还没有资源库';
      }

      /* 清完探一次写入：探不通说明不是这份缓存导致的（磁盘满 / 隐私模式），别给用户假希望 */
      function clearList(items, label) {
        let freed = 0;
        items.forEach(function (it) {
          try { freed += FM.store.clearIndexCacheItem(it.full) || 0; } catch (e) { console.warn('[ui] 清理索引缓存失败', e); }
        });
        const ok = FM.store.probe();
        if (ok) FM.store.resetBroken();
        const done = '已清除' + label + (freed ? '（约 ' + fmtFreed(freed) + '）' : '');
        if (ok) toast(done + '，下次打开资源库时将重新扫描', null, { key: TOAST_CACHE, ms: 4200 });
        else toast(done + '，但仍无法写入，请检查设备剩余存储', 'warn', { key: TOAST_CACHE, ms: 6000 });
        paint();
      }

      function clearAll() {
        const all = [];
        let bytes = 0, count = 0;
        groups().forEach(function (g) {
          if (!g.items.length) return;
          count++;
          g.items.forEach(function (it) { bytes += it.bytes; all.push(it); });
        });
        if (!all.length) { toast('暂无可清理的索引缓存'); return; }
        confirmModal({
          title: '清除全部索引缓存？',
          message: '将删除 ' + count + ' 个资源库的索引缓存（约 ' + fmtFreed(bytes) + '）。',
          note: '分类、播放进度、收藏与设置不受影响；下次打开资源库时将重新扫描。',
          icon: 'broom', okText: '全部清除', danger: true
        }).then(function (ok) {
          if (ok) clearList(all, '全部 ' + count + ' 个资源库的索引缓存');
        });
      }

      paint();
      return { node: node, paint: paint };
    }

    /* ── 页二：封面缓存 ──
       App 里 <img> 的封面（本地资源库 /api/cover/ 与在线音乐 p*.music.126.net 图片）由壳缓存到 cacheDir/covers（见 Covers.kt）。
       网页端 / 桌面端的封面在服务端或库目录里，或用浏览器自带缓存，不占这里统计的本机缓存空间。 */
    function coverPane() {
      const sizeEl = U.el('span', { class: 'cache-size' });
      const head = U.el('div', { class: 'cache-head' }, [
        U.el('span', { class: 'cache-lib', text: '本机封面缓存' }),
        sizeEl
      ]);
      const meta = U.el('div', { class: 'cache-meta' });
      const btn = U.el('button', { class: 'btn cache-btn', type: 'button', text: '一键清除' });
      const row = U.el('div', { class: 'cache-row' }, [
        U.el('div', { class: 'cache-main' }, [head, meta]),
        btn
      ]);
      const node = U.el('div', { class: 'store-pane' }, [
        row,
        U.el('p', { class: 'confirm-note', text: '封面（含在线音乐的网易云封面）显示过一次就会缓存在本机，清掉后重新显示时会再下载一次；资源库里的封面文件不受影响。' })
      ]);
      const can = !!(FM.android && FM.android.native && FM.android.canManageCoverCache);
      /* 上一次 paint 统计到的体积：壳里异步删文件，成功后没法回传释放量，
         只能拿这个值来显示「已清除约 X」 */
      let lastBytes = 0;

      function paint() {
        meta.textContent = '';
        const bytes = can ? FM.android.coverCacheSize() : -1;
        lastBytes = bytes > 0 ? bytes : 0;
        sizeEl.textContent = bytes >= 0 ? fmtS(bytes) : '不可用';
        sizeEl.classList.toggle('none', !(bytes > 0));
        if (!can) {
          meta.appendChild(U.el('span', { class: 'cache-hint', text: '只统计本机 App 的缓存；网页端和桌面端的封面由服务端或浏览器缓存，不占本机空间' }));
        } else if (bytes > 0) {
          meta.appendChild(U.el('span', { class: 'cache-chip', text: '显示过就不再重复下载' }));
        } else {
          meta.appendChild(U.el('span', { class: 'cache-hint', text: '还没有封面缓存' }));
        }
        btn.disabled = !can || !(bytes > 0);
      }

      btn.onclick = function () {
        if (btn.disabled) return;
        confirmModal({
          title: '清除封面缓存？',
          message: '将清空本机缓存的封面图片' + (lastBytes > 0 ? '（约 ' + fmtS(lastBytes) + '）' : '') + '。',
          note: '之后显示封面会重新下载一次（每张几十 KB）；播放进度、收藏与设置不受影响。',
          icon: 'broom', okText: '清除', danger: true
        }).then(function (ok) {
          if (!ok) return;
          const freed = lastBytes;
          /* 删除是壳里另起线程做的，先把按钮按住，等它删完再重新统计 */
          btn.disabled = true;
          sizeEl.textContent = '清理中…';
          sizeEl.classList.remove('none');
          lastBytes = 0;
          if (!FM.android.clearCoverCache()) { paint(); return; }
          /* 上万张封面时删一轮可能要几秒：数字还没归零就再等一轮，最多跟 4 次 */
          let tries = 0;
          (function refresh() {
            paint();
            if (can && lastBytes > 0 && ++tries < 4) { setTimeout(refresh, 700); return; }
            toast(freed > 0 ? '已清除封面缓存（约 ' + fmtS(freed) + '）' : '封面缓存已清除',
              null, { key: TOAST_CACHE, ms: 3200 });
          })();
        });
      };
      return { node: node, paint: paint };
    }

    /* ── 页三：下载数据 ──
       离线下载只有 App 有，清单在壳里（Dl.snapshot），网页只按快照统计。
       一键清除复用已有的 removeDownloads 桥：它会把排队中 / 下载中 / 已完成的一起收拾掉。 */
    function dlPane() {
      const sizeEl = U.el('span', { class: 'cache-size' });
      const head = U.el('div', { class: 'cache-head' }, [
        U.el('span', { class: 'cache-lib', text: '本机下载数据' }),
        sizeEl
      ]);
      const meta = U.el('div', { class: 'cache-meta' });
      const btn = U.el('button', { class: 'btn cache-btn', type: 'button', text: '一键清除' });
      const row = U.el('div', { class: 'cache-row' }, [
        U.el('div', { class: 'cache-main' }, [head, meta]),
        btn
      ]);
      const node = U.el('div', { class: 'store-pane' }, [
        row,
        U.el('p', { class: 'confirm-note', text: '下载内容存在手机本地，清掉后这些曲目要联网播放，想离线听需重新下载。' })
      ]);
      const can = !!(FM.android && FM.android.native && FM.android.canRemoveMany);

      /* 壳里的清单是懒加载的：每次统计前先拉一次，避免显示上次的数字 */
      function items() {
        if (!can) return [];
        try { FM.android.refreshDownloads(); } catch (e) {}
        const all = FM.android.allDownloads ? (FM.android.allDownloads() || []) : [];
        return all.filter(function (it) { return it && it.rel; });
      }

      function isDone(it) { return it.state === 'done' || !it.state; }

      /* 已完成算整个文件（size），未完成算已经下到的字节（loaded）：
         未完成条目也有 .part 占着空间，只统计 done 会显示偏小 */
      function bytesOf(all) {
        return all.reduce(function (n, it) {
          return n + (isDone(it) ? (it.size || 0) : (it.loaded || 0));
        }, 0);
      }

      function paint() {
        const all = items();
        const done = all.filter(isDone);
        const bytes = can ? bytesOf(all) : 0;
        meta.textContent = '';
        sizeEl.textContent = can ? fmtS(bytes) : '不可用';
        sizeEl.classList.toggle('none', !(bytes > 0));
        if (!can) {
          meta.appendChild(U.el('span', { class: 'cache-hint', text: '离线下载只在 App 里；当前环境没有可清理的下载数据' }));
        } else if (!all.length) {
          meta.appendChild(U.el('span', { class: 'cache-hint', text: '还没有下载内容' }));
        } else {
          meta.appendChild(U.el('span', { class: 'cache-chip', text: done.length + ' 集已下载' }));
          if (all.length > done.length) {
            meta.appendChild(U.el('span', { class: 'cache-chip', text: '另有 ' + (all.length - done.length) + ' 个未完成' }));
          }
        }
        btn.disabled = !can || !all.length;
      }

      btn.onclick = function () {
        if (btn.disabled) return;
        const all = items();
        const bytes = bytesOf(all);
        confirmModal({
          title: '清除全部下载？',
          message: '将删除本机 ' + all.length + ' 个下载条目' + (bytes ? '（约 ' + fmtS(bytes) + '）' : '') + '。',
          note: '删除后这些曲目需要联网播放，想离线听要重新下载；收藏、播放进度与设置不受影响。',
          icon: 'trash', okText: '全部删除', danger: true
        }).then(function (ok) {
          if (!ok) return;
          const n = FM.android.removeDownloads(all.map(function (it) { return it.rel; }));
          /* dlMap 已就地删掉，先重绘一次把按钮按住，别让人在删文件期间又点一次；
             壳里删完文件还会推 onChange，700ms 后按真实快照再对一遍数字 */
          paint();
          setTimeout(function () {
            paint();
            toast(n ? '已清除 ' + n + ' 个下载' : '下载数据已清除', null, { key: TOAST_CACHE, ms: 3200 });
          }, 700);
        });
      };
      return { node: node, paint: paint };
    }

    /* ── 页四：在线音乐缓存 ──
       在线音乐（网易云）的歌词、歌手、专辑、歌单、搜索等元数据缓存在本机 IndexedDB（见 js/online-cache.js）。
       封面图片走「封面缓存」页；这里只清元数据。 */
    function onlinePane() {
      const sizeEl = U.el('span', { class: 'cache-size' });
      const head = U.el('div', { class: 'cache-head' }, [
        U.el('span', { class: 'cache-lib', text: '本机在线音乐缓存' }),
        sizeEl
      ]);
      const meta = U.el('div', { class: 'cache-meta' });
      const btn = U.el('button', { class: 'btn cache-btn', type: 'button', text: '一键清除' });
      const row = U.el('div', { class: 'cache-row' }, [
        U.el('div', { class: 'cache-main' }, [head, meta]),
        btn
      ]);
      const node = U.el('div', { class: 'store-pane' }, [
        row,
        U.el('p', { class: 'confirm-note', text: '缓存的是歌词、歌手、专辑、歌单与搜索等在线元数据（封面图片另见「封面缓存」）；清掉后下一次打开在线页面会重新联网拉取。' })
      ]);
      const can = !!(FM.online && FM.online.cacheStats && FM.online.clearCache);
      let last = { count: 0, bytes: 0 };
      let seq = 0;

      function paint() {
        meta.textContent = '';
        if (!can) {
          sizeEl.textContent = '不可用';
          sizeEl.classList.add('none');
          meta.appendChild(U.el('span', { class: 'cache-hint', text: '当前环境不支持在线音乐缓存' }));
          btn.disabled = true;
          return;
        }
        const my = ++seq;
        sizeEl.textContent = '统计中…';
        sizeEl.classList.remove('none');
        btn.disabled = true;
        FM.online.cacheStats().then(function (st) {
          if (my !== seq) return;
          last = { count: Number(st && st.count) || 0, bytes: Number(st && st.bytes) || 0 };
          meta.textContent = '';
          sizeEl.textContent = last.bytes > 0 ? fmtS(last.bytes) : '0 KB';
          sizeEl.classList.toggle('none', !(last.bytes > 0));
          if (!last.count) {
            meta.appendChild(U.el('span', { class: 'cache-hint', text: '还没有在线音乐缓存' }));
          } else {
            meta.appendChild(U.el('span', { class: 'cache-chip', text: last.count + ' 条元数据' }));
            meta.appendChild(U.el('span', { class: 'cache-chip', text: '超出上限自动淘汰最久未用' }));
          }
          btn.disabled = !last.count;
        }).catch(function () {
          if (my !== seq) return;
          sizeEl.textContent = '不可用';
          sizeEl.classList.add('none');
          meta.textContent = '';
          meta.appendChild(U.el('span', { class: 'cache-hint', text: '读取缓存统计失败' }));
          btn.disabled = true;
        });
      }

      btn.onclick = function () {
        if (btn.disabled) return;
        const freed = last.bytes;
        confirmModal({
          title: '清除在线音乐缓存？',
          message: '将清空本机缓存的在线音乐元数据' + (last.count ? '（' + last.count + ' 条' + (freed > 0 ? '，约 ' + fmtS(freed) : '') + '）' : '') + '。',
          note: '清掉后，下次打开在线音乐页、切歌取歌词会重新联网拉取；收藏、搜索历史与播放进度不受影响。',
          icon: 'broom', okText: '清除', danger: true
        }).then(function (ok) {
          if (!ok) return;
          btn.disabled = true;
          sizeEl.textContent = '清理中…';
          sizeEl.classList.remove('none');
          FM.online.clearCache().then(function () {
            last = { count: 0, bytes: 0 };
            paint();
            toast(freed > 0 ? '已清除在线音乐缓存（约 ' + fmtS(freed) + '）' : '在线音乐缓存已清除', null, { key: TOAST_CACHE, ms: 3200 });
          }).catch(function () {
            paint();
            toast('清除在线音乐缓存失败，请稍后重试', 'warn', { key: TOAST_CACHE, ms: 4000 });
          });
        });
      };
      return { node: node, paint: paint };
    }

    TABS.forEach(function (t) {
      const b = U.el('button', { class: 'store-tab', type: 'button', text: t.label });
      b.onclick = function () { select(t.id); };
      tabBtns[t.id] = b;
      tabBar.appendChild(b);
    });
    panes.index = indexPane();
    panes.cover = coverPane();
    panes.dl = dlPane();
    panes.online = onlinePane();
    Object.keys(panes).forEach(function (k) { host.appendChild(panes[k].node); });

    openModal({
      title: '存储管理',
      cls: 'cache-modal',
      body: U.el('div', { class: 'store-mgr' }, [tabBar, host]),
      actions: [{ label: '完成', cls: 'btn-primary' }]
    });
    select('index');
  }

  function cacheBroken() {
    const lib = FM.fs && FM.fs.active ? FM.fs.active() : null;
    /* 切库提示还挂着：把它顶掉，用合并文案，别让用户同时看到成功和失败 */
    const switching = !!toastSlots[TOAST_SWITCH] && !!(lib && lib.name);
    if (toastSlots[TOAST_SWITCH]) { dismissToast(toastSlots[TOAST_SWITCH]); delete toastSlots[TOAST_SWITCH]; }
    toast(switching
      ? '已切换到「' + lib.name + '」，但索引缓存无法写入，本次改动不会保存'
      : '索引缓存已满或不可用，改动可能无法保存',
      'warn',
      { key: TOAST_CACHE, ms: 7000, action: { label: '清除索引缓存', onPick: clearLocalCache } });
  }

  /* 分类与专辑整理（归类/置顶/重命名/隐藏）已改为写 fm.db：桌面走 IPC、网页和手机走 /api/meta，
     三端都能改，不再有读端拦截，所以下面的动作直接执行。 */

  function closeMenu() {
    if (menuOff) { menuOff(); menuOff = null; }
    if (menuEl) { menuEl.remove(); menuEl = null; }
  }

  function openMenu(anchor, items, opts) {
    const o = opts || {};
    closeMenu();
    /* 全屏播放页内的菜单（音质/更多）保持深色：加 menu-sheet，内容页弹窗规则不匹配 */
    const inSheet = !!(anchor && anchor.closest && anchor.closest('#sheet'));
    /* 有声书播放页（本地 / 喜马拉雅）里的菜单跟播放页同一套 XMPlus 配色 */
    const sheetTone = inSheet
      ? (refs.sheet.classList.contains('is-xmly') ? ' menu-xmly'
        : (refs.sheet.classList.contains('is-book') ? ' menu-book' : ''))
      : '';
    const el = U.el('div', { class: 'menu-pop' + (inSheet ? ' menu-sheet' : '') + sheetTone + (o.cls ? ' ' + o.cls : '') });
    items.forEach(function (it) {
      if (it.sep) { el.appendChild(U.el('div', { class: 'menu-sep' })); return; }
      /* head：一小段分组标题（比如「目录结构」）；sub：主标题下面那行弱化的括号说明；
         rightText：同一行右侧的小字（如更新的版本号），不占第二行 */
      if (it.head) { el.appendChild(U.el('div', { class: 'menu-head', text: it.head })); return; }
      /* 开关项：点一下切换并更新右侧「开启/关闭」，菜单不关，方便连着改两项 */
      if (it.toggle) {
        const b = U.el('button', { class: 'menu-item menu-item-toggle', type: 'button' });
        if (it.key) b.setAttribute('data-key', it.key);
        if (it.abSrc) b.setAttribute('data-ab-src', it.abSrc);
        const paint = function () {
          const on = !!it.checked();
          b.innerHTML = (o.noIcon ? '' : icon('chevron')) +
            '<span>' + esc(it.label) + '</span>' +
            '<span class="menu-right menu-tail">' + (on ? '开启' : '关闭') + '</span>';
        };
        b.addEventListener('click', function (e) {
          e.stopPropagation();
          const next = !it.checked();
          if (typeof it.setChecked === 'function') it.setChecked(next);
          paint();
        });
        paint();
        el.appendChild(b);
        return;
      }
      const b = U.el('button', { class: 'menu-item' + (it.danger ? ' danger' : '') + (it.sub ? ' tall' : '') + (it.cls ? ' ' + it.cls : '') });
      b.innerHTML = (o.noIcon ? '' : icon(it.icon || 'chevron')) +
        (it.sub
          ? '<span class="menu-main"><span class="menu-label">' + esc(it.label) + '</span>' +
            '<span class="menu-sub">（' + esc(it.sub) + '）</span></span>'
          : '<span>' + esc(it.label) + '</span>') +
        (it.right ? '<span class="menu-right">' + icon(it.right) + '</span>' : '') +
        (it.rightText != null ? '<span class="menu-right menu-tail">' + esc(it.rightText) + '</span>' : '');
      b.addEventListener('click', function () { closeMenu(); it.onClick && it.onClick(); });
      el.appendChild(b);
    });
    document.body.appendChild(el);
    const r = anchor.getBoundingClientRect();
    const mw = el.offsetWidth, mh = el.offsetHeight;
    let left = Math.min(r.left, window.innerWidth - mw - 12);
    let top = r.bottom + 6;
    if (top + mh > window.innerHeight - 12) top = Math.max(12, r.top - mh - 6);
    el.style.left = Math.max(12, left) + 'px';
    el.style.top = top + 'px';
    menuEl = el;
    const onDocClick = function (ev) {
      if (!el.contains(ev.target)) closeMenu();
    };
    /* 延后一拍绑定，避免打开菜单的那次点击立刻把它关掉 */
    setTimeout(function () {
      if (menuEl !== el) return;
      document.addEventListener('click', onDocClick);
      menuOff = function () { document.removeEventListener('click', onDocClick); };
    }, 0);
    return el;
  }

  let mxModalSeq = 0;
  function openModal(opt) {
    const cls = String(opt.cls || '');
    /* 广播页与广播专用弹层保持旧弹窗：不加新类，DOM / 关闭行为也不动 */
    const legacyModal = opt.legacy === true ||
      /(^|\s)(rpp-|radio-sheet-)/.test(cls) ||
      state.view === 'radio' ||
      /^#\/radio(?:\/|$)/.test(location.hash || '');
    const modern = !legacyModal;
    const mask = U.el('div', { class: 'modal-mask' + (modern ? ' mx-mask' : '') + (opt.maskCls ? ' ' + opt.maskCls : '') });
    const box = U.el('div', { class: 'modal' + (modern ? ' mx-modal' : '') + (opt.cls ? ' ' + opt.cls : '') });
    const head = U.el('div', { class: 'modal-head' });
    head.appendChild(U.el('h3', { text: opt.title || '' }));
    const x = U.el('button', { class: 'icon-btn', html: icon('close') });
    if (modern) { x.setAttribute('aria-label', '关闭'); x.title = '关闭'; }
    x.onclick = close;
    head.appendChild(x);
    const body = U.el('div', { class: 'modal-body' });
    if (typeof opt.body === 'string') body.innerHTML = opt.body; else if (opt.body) body.appendChild(opt.body);
    const foot = U.el('div', { class: 'modal-foot' });
    const acts = opt.actions || [];
    acts.forEach(function (a) {
      const b = U.el('button', { class: 'btn ' + (a.cls || ''), text: a.label });
      b.onclick = function () { if (a.onClick) { if (a.onClick() === false) return; } close(); };
      foot.appendChild(b);
    });
    if (modern) {
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-modal', 'true');
      box.tabIndex = -1;
      if (opt.title) {
        const hid = 'mx-modal-title-' + (++mxModalSeq);
        head.querySelector('h3').id = hid;
        box.setAttribute('aria-labelledby', hid);
      } else {
        box.setAttribute('aria-label', opt.label || '对话框');
      }
    }
    if (opt.head !== false) box.appendChild(head);
    box.appendChild(body);
    /* footer 始终保留：软件更新等弹窗会先 actions: [] 打开、再动态往里塞按钮；空 footer 由 CSS 隐藏 */
    box.appendChild(foot);
    mask.appendChild(box);
    mask.addEventListener('mousedown', function (e) { if (e.target === mask) close(); });
    if (modern) {
      /* 键盘焦点留在弹窗内：Tab / Shift+Tab 在首尾可聚焦元素间循环 */
      box.addEventListener('keydown', function (e) {
        if (e.key !== 'Tab') return;
        const list = Array.prototype.slice.call(box.querySelectorAll(
          'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'
        )).filter(function (el) { return el.getClientRects().length > 0; });
        if (!list.length) { e.preventDefault(); try { box.focus({ preventScroll: true }); } catch (err) {} return; }
        const first = list[0], last = list[list.length - 1], active = document.activeElement;
        if (!box.contains(active)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); return; }
        if (e.shiftKey) {
          if (active === first || active === box) { e.preventDefault(); last.focus(); }
        } else if (active === last) { e.preventDefault(); first.focus(); }
      });
    }
    const prevFocus = modern ? document.activeElement : null;
    refs.modalRoot.appendChild(mask);
    function close() {
      if (!mask.isConnected) return;
      dropLayer(close);
      mask.remove();
      if (modern && prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') {
        try { prevFocus.focus({ preventScroll: true }); } catch (e) {}
      }
      if (opt.onClose) opt.onClose();
    }
    pushLayer(close);
    setTimeout(function () {
      /* 滑杆（range）不抢自动焦点：键盘焦点留在弹窗上，避免一打开就出现一圈焦点框 */
      const inp = body.querySelector('input:not([type="range"])');
      if (inp) { inp.focus(); inp.select && inp.select(); }
      else if (modern) { try { box.focus({ preventScroll: true }); } catch (e) {} }
    }, 60);
    return { close, body, box, mask };
  }

  /* 应用内确认框——系统 confirm 的样式和应用完全不搭，统一走这里 */
  function confirmModal(opt) {
    opt = opt || {};
    const body = U.el('div', { class: 'confirm' });
    body.appendChild(U.el('span', {
      class: 'confirm-ico' + (opt.danger ? ' danger' : ''),
      html: icon(opt.icon || (opt.danger ? 'trash' : 'moon'))
    }));
    const txt = U.el('div', { class: 'confirm-txt' });
    txt.appendChild(U.el('p', { class: 'confirm-msg', text: opt.message || '' }));
    if (opt.note) txt.appendChild(U.el('p', { class: 'confirm-note', text: opt.note }));
    body.appendChild(txt);

    return new Promise(function (resolve) {
      let settled = false;
      function done(v) { if (settled) return; settled = true; resolve(v); }
      openModal({
        title: opt.title || '请确认',
        body: body,
        actions: [
          { label: opt.cancelText || '取消', cls: 'btn-ghost', onClick: function () { done(false); } },
          { label: opt.okText || '确定', cls: opt.danger ? 'danger' : 'btn-primary', onClick: function () { done(true); } }
        ],
        onClose: function () { done(false); }
      });
    });
  }

  /* ── 导航 ── */
  /* 导航唯一数据源：桌面侧栏和手机首页的快捷入口都吃这一份，避免两套计数逻辑漂移。
     手机端快捷入口不显示数量，opts.count === false 时跳过那几次 progress() 全遍历 */
  function navItems(opts) {
    const withCount = !(opts && opts.count === false);
    const all = L.albums();
    const favCount = withCount ? favCountAll() : 0;
    const items = [
      { key: 'home', hash: '#/', label: '首页', icon: 'home', count: withCount ? all.filter(a => !a.hidden).length : 0 },
      { key: 'continue', hash: '#/continue', label: '继续收听', icon: 'clock', count: withCount ? continueList(999).length : 0 },
      { key: 'recent', hash: '#/recent', label: '最近播放', icon: 'headphones', count: withCount ? recentList(999).length : 0 },
      { key: 'fav', hash: '#/fav', label: '我的收藏', icon: 'heart', count: favCount },
      { key: 'stats', hash: '#/stats', label: '收听统计', icon: 'chart' }
    ];
    /* 下载管理只存在于 APK：和「我的收藏」一样是个网页视图 */
    if (canDownload()) items.push({ key: 'downloads', hash: '#/downloads', label: '下载管理', icon: 'download', count: withCount ? dlCount() : 0 });
    return items;
  }

  /* ── 底部五栏 / 主入口 ──
     手机底部 tab 栏与桌面侧栏主入口共用这一份，数组顺序即展示顺序 */
  const TOP_TABS = [
    { key: 'home',      hash: '#/',          label: '首页',   icon: 'home' },
    { key: 'audiobook', hash: '#/audiobook', label: '有声书', icon: 'headphones' },
    { key: 'radio',     hash: '#/radio',     label: '广播',   icon: 'radio' },
    { key: 'music',     hash: '#/music',     label: '音乐',   icon: 'music' },
    { key: 'video',     hash: '#/video',     label: '影视',   icon: 'video' },
    { key: 'me',        hash: '#/me',        label: '我的',   icon: 'users' }
  ];
  function tabItems() { return TOP_TABS; }
  function isTopTab(v) { return TOP_TABS.some(function (t) { return t.key === v; }); }
  function libByName(name) {
    const l = FM.fs.libs().find(function (x) { return x.name === name; });
    return l ? l.id : '';
  }

  /* 手机底部 tab 栏：只在 5 个顶层视图显示，子页 / 搜索 / 详情页隐藏（对齐云听）；
     「我的」也走这条全局底栏，与播放条上下叠放的规则和其它顶层页完全一致 */
  function paintTabbar() {
    const dvOpen = onlineDiscoverPlayerActive();
    document.body.classList.toggle('dv-open', dvOpen);
    const xmlyTabs = state.view === 'xmly' && !!(FM.xmlyUI && FM.xmlyUI.showTabbar && FM.xmlyUI.showTabbar());
    const videoTabs = state.view === 'videoOnline';
    const show = isPhone() && (isTopTab(state.view) || xmlyTabs || videoTabs) && !state.q && !(state.view === 'radio' && state.radioId) &&
      !(state.view === 'music' && (onlineState.dailyOpen || onlineState.artistOpen || onlineState.plazaOpen || onlineState.recOpen || onlineDiscoverPlayerActive()));
    if (!refs.tabbar) { document.body.classList.remove('has-tabbar'); return; }
    document.body.classList.toggle('has-tabbar', show);
    if (show) {
      refs.tabbar.innerHTML = TOP_TABS.map(function (t) {
        const on = state.view === t.key || (state.view === 'xmly' && t.key === 'audiobook') || (state.view === 'videoOnline' && t.key === 'video');
        /* 描边 + 填充两枚图标都画出来，激活时换成填充：
           只靠颜色区分选中态，低亮度或色弱用户分不出来（见评审报告的图标一节） */
        return '<button class="tb-item' + (on ? ' on' : '') + '"' + (on ? ' aria-current="page"' : '') + ' data-tab="' + t.key + '">' +
          icon(t.icon, 'tb-ic') + icon(t.icon + '-fill', 'tb-ic tb-ic-fill') +
          '<span>' + t.label + '</span></button>';
      }).join('');
    }
    refs.tabbar.hidden = !show;
  }

  /* ── 浏览库（browse lib）──
     「有声书 / 影视 / 音乐」各有固定的来源库（tabLib.<key>），与活动库（FM.fs.activeId /
     FM.lib 实时模型）解耦：切活动库不改写它，首页也因此不会跟着活动库整体换内容。
     浏览别的库时用 FM.lib.view() 的只读快照渲染；只有点播放才通过 switchLib 真正切库。 */
  function validLib(id) {
    if (!id) return null;
    const libs = FM.fs.libs() || [];
    for (let i = 0; i < libs.length; i++) if (libs[i].id === id && !libs[i].missing) return libs[i];
    return null;
  }
  /* 库还在列表里就算存在，missing（目录暂时不可用）也保留：来源不能因此悄悄换成活动库 */
  function findLib(id) {
    if (!id) return null;
    const libs = FM.fs.libs() || [];
    for (let i = 0; i < libs.length; i++) if (libs[i].id === id) return libs[i];
    return null;
  }
  function tabBrowseLibId(key) {
    if (key !== 'audiobook' && key !== 'video' && key !== 'music') return '';
    const mem = FM.store.read('tabLib.' + key, '');
    if (findLib(mem)) return mem;
    /* 记住的库已被删除：清掉脏记忆，等 pinTabLibs 重新固定 */
    if (mem) { FM.store.write('tabLib.' + key, ''); FM.store.touch('tabLib.' + key); }
    return '';
  }
  /* 库的音乐分（0 = 不像音乐库，越小越优先）：规则在 js/channel-nav.js 的 FM.channelNav.musicRankOf
     （与 tools/serve.js 的 musicRankOf 同一套）。服务端能看到真实路径，会把 musicRank 一并下发；
     网页版 / 安卓普通用户前端拿不到 path，只能靠它认音乐库。 */
  function musicRankOf(l) {
    return FM.channelNav.musicRankOf(l);
  }
  /* 音乐 tab 的默认来源库：按优先级取最高分的库——末级目录正好叫 Music / 音乐 的本地库优先
     （避免误选「音乐世界」这类名字带音乐的共享库），其次按库名含音乐 / Music，最后按路径带 Music 目录；
     同档里本地库排在 shared 库前面 */
  function findMusicLibId() {
    const libs = (FM.fs && FM.fs.libs) ? FM.fs.libs() : [];
    if (!libs.length) return '';
    let best = null, bestRank = 0;
    libs.forEach(function (l) {
      const r = musicRankOf(l);
      if (r && (!best || r < bestRank)) { best = l; bestRank = r; }
    });
    return best ? best.id : '';
  }
  /* 用户有没有可浏览的本地音乐库：没有就藏起「精选」页签（本地音乐）并给出提示。
     判据是「存在一个像音乐库的库」，不是「当前固定的 tabLib.music 指向哪个库」——
     后者被活动库兜底过，会把有声书库误当成音乐库。 */
  function musicLibAvailable() {
    return FM.channelNav.hasMusicLib((FM.fs && FM.fs.libs) ? FM.fs.libs() : []);
  }
  /* 专辑详情 / 播放器文案用哪套口径：浏览或播放的是音乐来源库 → 「音乐 / 首」，否则「有声书 / 集」 */
  function isMusicLib(id) {
    const mid = tabBrowseLibId('music');
    return !!mid && !!id && id === mid;
  }
  /* 首次固定三个来源库；只在键为空或库已删除时写默认，已有来源一律不动。
     不能在 switchLib 里调用，否则切活动库又会把首页内容带跑。
     音乐是例外：没有音乐库时不许拿活动库兜底（旧版本会把有声书库兜成音乐来源库，
     结果「精选」页列出有声书专辑）；有音乐库但固定的那库不像音乐库时，重新匹配一次。 */
  function pinTabLibs() {
    const libs = (FM.fs && FM.fs.libs) ? FM.fs.libs() : [];
    if (!libs.length) return;
    ['audiobook', 'video', 'music'].forEach(function (key) {
      const mem = FM.store.read('tabLib.' + key, '');
      if (key === 'music') {
        const def = findMusicLibId();
        if (!def) {
          /* 没有音乐库：清掉可能指错的记忆，别让有声书库顶着「音乐来源库」的名头 */
          if (mem) { FM.store.write('tabLib.music', ''); FM.store.touch('tabLib.music'); }
          return;
        }
        /* 已固定的那库不像音乐库（旧版本按活动库兜底留下的）：重新指向真正的音乐库 */
        if (mem && mem !== def && !musicRankOf(findLib(mem))) {
          FM.store.write('tabLib.music', def);
          FM.store.touch('tabLib.music');
        }
        if (!mem) {
          FM.store.write('tabLib.music', def);
          FM.store.touch('tabLib.music');
        }
        return;
      }
      if (findLib(mem)) return;
      let def = '';
      if (key === 'video') {
        const movie = libByName('电影');
        if (findLib(movie)) def = movie;
      }
      if (!def) def = FM.fs.activeId || (libs[0] && libs[0].id) || '';
      if (!def) return;
      FM.store.write('tabLib.' + key, def);
      FM.store.touch('tabLib.' + key);
    });
  }
  /* tab 视图当前解析出的浏览库：{ key, libId, foreign, model, lib }；foreign 时 model 是只读快照，没缓存为 null */
  function kindBrowse(kind) {
    const key = kind === 'video' ? 'video' : (kind === 'music' ? 'music' : 'audiobook');
    /* 音乐：没有音乐库就别拿活动库兜底（那是有声书库，列出来是错的）。
       返回 model = null，各处按「没有音乐库」处理 */
    if (key === 'music' && !musicLibAvailable()) {
      return { key: key, libId: '', foreign: false, model: null, lib: null };
    }
    const want = tabBrowseLibId(key);
    const active = FM.fs.activeId || '';
    const libId = want || active;
    const foreign = !!libId && libId !== active;
    return { key: key, libId: libId, foreign: foreign, model: foreign ? FM.lib.view(libId) : L, lib: findLib(libId) };
  }
  function browseName(B) {
    return (B && ((B.lib && B.lib.name) || (B.model && B.model.rootName))) || '资源库';
  }
  /* 专辑详情用哪个库的模型：hash 带了 /album/<id>/<libId> 且不是活动库 → 只读快照（不切库）。
     missing：'' 正常 / 'noindex' 该库本机没有索引 / 'gone' 库已删除或目录丢失 */
  function albumBrowse() {
    const bid = state.albumLib || '';
    const active = FM.fs.activeId || '';
    if (!bid || bid === active) return { libId: active, foreign: false, model: L, lib: validLib(active), missing: '' };
    const lib = validLib(bid);
    if (!lib) return { libId: bid, foreign: true, model: null, lib: null, missing: 'gone' };
    const model = FM.lib.view(bid);
    if (!model) return { libId: bid, foreign: true, model: null, lib: lib, missing: 'noindex' };
    return { libId: bid, foreign: true, model: model, lib: lib, missing: '' };
  }

  /* 点底部栏：只切视图。有声书 / 影视用各自的浏览库，不再自动 switchLib —— 那会 P.stop() 把正在听/看的打断 */
  function switchToTab(key) {
    if (navLocked()) { toast(NAV_LOCK_TIP); return; }
    const t = TOP_TABS.filter(function (x) { return x.key === key; })[0];
    if (t) go(t.hash);
  }

  /* ── 频道首页（安卓返回手势 / 手机顶栏返回的落点）──
     音乐 / 广播 / 有声书 / 影视 各自以底部 tab 为频道首页；
     从播放页或频道内子页返回时直接落到所属频道首页，不再沿历史栈退到上一个子页或别的频道。
     已经站在频道首页时返回 false，让安卓壳决定退后台 / 退出（见 js/android.js / MainActivity）。 */
  /* 打开专辑时记下来源频道：默认单库时音乐 / 有声书 / 影视 tab 共用同一个资源库，
     只凭库 id 分不出频道，见 js/channel-nav.js ofAlbum */
  const albumChannelById = Object.create(null);
  /* hash 路径（去掉 #/），畸形转义不抛错，启动与路由共用 */
  function hashPath() {
    const raw = (location.hash || '').replace(/^#\/?/, '');
    try { return decodeURIComponent(raw); } catch (e) { return raw; }
  }
  /* 顶层频道轨迹：频道首页按返回时先回上一个频道（见 channelBack / FM.channelNav.trailPush） */
  const channelTrail = [];
  /* 是否已经走过一次路由：冷启动直达深链（如 #/album/x）时没有“上一页”，不能拿初始 state.view 当来源频道 */
  let routeStarted = false;
  /* 分类全部页是否由站内点进来：冷启动深链 / 刷新后桌面返回不能 history.back()（会离开应用） */
  let abcatFromApp = false;
  /* 广播：进入电台播放页前所在的广播页面（#/radio、全部电台 #/radio/browse、分类子页等），
     播放页按返回时落回这里，见 channelBack */
  let radioReturnHash = '';
  /* 启动时按当前 hash 预置轨迹：走欢迎页（库还没恢复、没调 route）时也先记好首页，
     否则第一次点进音乐 / 广播频道，轨迹里只有频道自己，返回会直接退出 App */
  function initChannelTrail() {
    channelTrail.length = 0;
    const h0 = hashPath();
    const seg0 = h0.split('/').filter(Boolean);
    const top = !seg0.length ? 'home' : seg0[0];
    if (top === 'home' || top === 'audiobook' || top === 'radio' || top === 'music' || top === 'video' || top === 'me') {
      channelTrail.push(top);
    }
  }
  function channelHomeHash(ch) { return FM.channelNav.homeHash(ch); }
  function channelOfTrack(t) {
    if (!t) return '';
    const origin = t.albumId
      ? (albumChannelById[t.albumId] || (state.view === 'album' && state.albumId === t.albumId ? channelOfAlbum() : ''))
      : (state.view === 'album' ? channelOfAlbum() : '');
    /* 共用库时 mpIsMusicTrack 会把有声书也当音乐，只有音乐 / 有声书库不同（能唯一判定）才用它兜底 */
    let musicTrack = false;
    if (!t.radio && t.kind !== 'video' && !t.music) {
      const mLib = tabBrowseLibId('music') || findMusicLibId();
      const aLib = tabBrowseLibId('audiobook');
      if (mLib && mLib !== aLib) musicTrack = mpIsMusicTrack(t);
    }
    return FM.channelNav.ofTrack({
      track: t, albumOrigin: origin, view: state.view, isMusicTrack: musicTrack
    });
  }
  function channelOfAlbum() {
    let a = null;
    try {
      const B = albumBrowse();
      if (B && B.model) a = B.model.album(state.albumId);
      if (!a) a = L.album(state.albumId);
    } catch (e) {}
    return FM.channelNav.ofAlbum({
      album: a,
      libId: state.albumLib || FM.fs.activeId || '',
      origin: albumChannelById[state.albumId] || '',
      videoLib: tabBrowseLibId('video'),
      audioLib: tabBrowseLibId('audiobook'),
      musicLib: tabBrowseLibId('music'),
      musicDefault: findMusicLibId()
    });
  }
  function channelOfView() {
    return FM.channelNav.ofView(state.view, state.view === 'album' ? channelOfAlbum() : '');
  }
  function atChannelHome(ch) {
    if (state.q) return false;
    if (ch === 'music') {
      return state.view === 'music' && location.hash === '#/music' &&
        !state.musicSearch && onlineState.tab !== 'search' && !onlineState.playlistId && !onlineState.dailyOpen && !onlineState.plazaOpen && !onlineState.recOpen;
    }
    if (ch === 'radio') return state.view === 'radio' && !state.radioId;
    if (ch === 'home') return state.view === 'home' && (!location.hash || location.hash === '#/');
    if (ch === 'audiobook') return (state.view === 'audiobook' && location.hash === channelHomeHash(ch) && !state.abSearchOpen && !state.abInput && !state.abQ) || atXmlyHome();
    return state.view === ch && location.hash === channelHomeHash(ch);
  }
  /* 是否已在喜马拉雅首页（#/audiobook/online）：只有真正停在首页才算，
     子页 / 搜索态 / 本地有声书页都不算，返回时这些位置要回喜马拉雅首页而不是本地有声书 */
  function atXmlyHome() {
    if (state.q || state.view !== 'xmly') return false;
    const home = FM.channelNav.backHash({ view: 'xmly' });
    return location.hash === home || location.hash === home + '/';
  }
  /* 云听首页（#/audiobook/online/yting）：子页与喜马拉雅首页不算 */
  function atYtingHome() {
    if (state.q || state.view !== 'xmly') return false;
    const home = FM.channelNav.backHash({ view: 'xmly', source: 'yting' });
    return location.hash === home || location.hash === home + '/';
  }
  /* 音乐频道回首页时把本地搜索 / 在线搜索 / 歌单详情这类内部层收掉；
     mode 传入时切到与当前播放曲目一致的页签（在线歌回「推荐」，本地歌回「精选」），
     未传入时保留当前页签 */
  function resetMusicChannel(mode) {
    if (localSearchTimer) { clearTimeout(localSearchTimer); localSearchTimer = 0; }
    state.musicSearch = false;
    state.musicInput = '';
    state.musicQ = '';
    if (onlineState.searchTimer) { clearTimeout(onlineState.searchTimer); onlineState.searchTimer = 0; }
    if (onlineState.suggestTimer) { clearTimeout(onlineState.suggestTimer); onlineState.suggestTimer = 0; }
    /* 在途搜索 / 联想作废，避免回首页后旧结果回写或再进搜索页看到残留查询 */
    onlineState.searchSeq++;
    onlineState.suggestSeq++;
    onlineState.searchInput = '';
    onlineState.suggestQ = '';
    onlineState.suggestItems = [];
    onlineClearSearchState();
    onlineResetSearchView();
    onlineState.tab = 'discover';
    if (mode === 'online' || mode === 'local') {
      onlineState.navTab = FM.channelNav.musicTabOfMode(mode);
      saveMusicSource(onlineState.navTab);
    }
    /* 没有本地音乐库时「精选」页签不存在：落到「推荐」，别停在一个看不见的页签上 */
    if (onlineState.navTab === 'featured' && !musicLibAvailable()) {
      onlineState.navTab = 'recommend';
      saveMusicSource('recommend');
    }
    onlineState.playlistId = '';
    onlineState.playlist = null;
    onlineState.playlistError = '';
    onlineState.playlistSeq++;
    onlineState.dailyOpen = false;
    onlineState.subKind = '';
    onlineState.dailyFocusSel = '';
    onlineState.dailySel = false;
    onlineState.dailyPicked = {};
    onlineDailyMultiHide();
    onlineState.dailyAutoPlay = false;
    onlineState.dailyWantId = '';
    onlineState.dailyWantOpen = false;
    dvLeave();
    onlineState.artistOpen = false;
    onlineState.artistId = '';
    onlineState.artist = null;
    onlineState.artistFav = false;
    onlineState.artistFromTab = false;
    onlineState.chartOpen = false;
    onlineState.chartId = '';
    onlineState.chartKey = '';
    onlineState.chartGroup = '';
    onlineState.chartMeta = null;
    onlineState.chartDetail = null;
    onlineState.chartError = '';
    onlineState.chartLoading = false;
    onlineState.chartSeq++;
    onlineState.chartFocusPending = false;
    onlineState.chartFocusSel = '';
    onlineState.rankRailScroll = 0;
    onlineState.artistFollow = { ids: {}, at: 0, loading: false, busy: {}, seq: 0, error: '' };
    onlineSyncArtistChrome();
    onlineSyncDailyChrome();
    onlineSyncChartChrome();
    onlineResetPlaza();
    onlineResetRec();
    onlineState.suggestOpen = false;
    onlineState.suggestIndex = -1;
  }
  /* 回指定首页 hash：替换当前历史记录而不是 push，避免返回后历史栈里还留着刚才的子页 */
  function goHashHome(home) {
    if (!home) return false;
    if (navLocked()) { toast(NAV_LOCK_TIP); return true; }
    if (location.hash === home) { route(); return true; }
    try { history.replaceState(null, '', home); route(); }
    catch (e) { location.hash = home; }
    return true;
  }
  function goChannelHome(ch, opts) {
    if (!ch) return false;
    if (navLocked()) { toast(NAV_LOCK_TIP); return true; }
    if (ch === 'music') resetMusicChannel(opts && opts.musicMode);
    return goHashHome(channelHomeHash(ch));
  }
  /* 安卓系统返回键的频道收口（js/android.js 调）：播放页 / 子页回所属频道首页；
     已在频道首页返回 false，让壳走退后台 / 退出 */
  function channelBack() {
    if (navLocked()) { toast(NAV_LOCK_TIP); return true; }
    if (state.q) { route(); return true; }
    if (state.view === 'music' && onlineDiscoverPlayerActive()) { setOnlineNav('recommend'); return true; }
    /* 广播电台播放页：先回进入播放页的那个广播页面（全部电台 / 分类子页 / 列表页签），
       不要一律落到 #/radio 的默认页签，那样从「全部电台」进来会被甩回「地方台」 */
    if (state.view === 'radio' && state.radioId && !RADIO_SUB_TITLES[state.radioId] && radioReturnHash) {
      return goHashHome(radioReturnHash);
    }
    /* 本地有声书页内搜索：先收起搜索页回到分类浏览，别直接退频道 */
    if (state.view === 'audiobook' && state.abSearchOpen) { closeAbSearch(); return true; }
    /* 喜马拉雅/云听页签内的子页（专辑详情 / 曲目列表等）返回固定回各自来源首页，
       不按所属「有声书」频道落到本地有声书页；判定只看当前视图，不受进入路径影响 */
    if (state.view === 'xmly' && !atXmlyHome() && !atYtingHome()) {
      const curHash = String(location.hash || '');
      if (curHash === '#/audiobook/online/yting' || curHash.indexOf('#/audiobook/online/yting/') === 0) {
        return goHashHome((FM.channelNav && FM.channelNav.YTING_HOME) || '#/audiobook/online/yting');
      }
      return goHashHome(FM.channelNav.backHash({ view: state.view }));
    }
    const ch = channelOfView();
    if (!ch) return false;
    if (atChannelHome(ch)) {
      /* 频道首页按返回：站内还有上一个频道（首页快捷入口 / 底栏切过来）就先回那里；
         没有更早的站内页面时，非首页频道回首页，只有站内首页才返回 false 交给壳退后台 / 退出 */
      const prev = FM.channelNav.trailPrev(channelTrail);
      if (prev && prev !== ch) {
        channelTrail.pop();
        return goChannelHome(prev);
      }
      if (ch !== 'home') return goChannelHome('home');
      return false;
    }
    return goChannelHome(ch);
  }
  /* 原生视频播放页按返回退出后落到影视频道首页（新 APK 的 closed 事件带 back 标记） */
  function videoBackHome() {
    /* navLocked 时交给 goChannelHome 提示并吃掉这次返回（和 channelBack 一致），
       不要静默 return false（closed 回调不看返回值，会停在原页面无反馈） */
    if (atChannelHome('video')) return false;
    return goChannelHome('video');
  }

  /* 在 tab 页头手动选浏览库：只改这个 tab 显示哪个库，不切活动库、不断播 */
  function pickTabLib(key) {
    openLibSwitch(null, { browse: key });
  }

  function renderNav() {
    /* 手机上侧栏整块不出现（导航改为底部 tab 栏），这里省掉一次 progress() 全遍历 */
    if (isPhone()) { refs.nav.innerHTML = ''; return; }
    function navBtn(it, sub) {
      const on = (state.view === it.key
        || (it.key === 'home' && state.view === 'hot')   /* 热听榜单是首页快捷入口的子页 */
        || (it.key === 'audiobook' && (state.view === 'abcat' || state.view === 'xmly'))   /* 有声书分类全部页 / 喜马拉雅在线仍属于有声书频道 */
        || (it.key === 'video' && state.view === 'videoOnline')   /* 在线视频仍属于影视频道 */
        || (it.key === 'downloads' && state.view.indexOf('dl') === 0)   /* dlAlbum / dlRemove */
        || (it.key === 'fav' && state.view === 'favTracks')) && !state.q;
      return '<button class="nav-item' + (sub ? ' sub' : '') + (on ? ' active' : '') + '" data-hash="' + it.hash + '">' +
        icon(it.icon) + '<span>' + it.label + '</span>' +
        (it.count ? '<span class="count">' + it.count + '</span>' : '') + '</button>';
    }
    /* 主入口：首页 / 有声书 / 广播 / 影视 / 我的 */
    let html = tabItems().map(function (it) { return navBtn(it, false); }).join('');
    /* 「更多」分组：原来的继续收听 / 最近播放 / 我的收藏 / 收听统计 / 下载 保留在桌面侧栏 */
    const sec = navItems().filter(function (it) { return it.key !== 'home'; });
    if (sec.length) {
      html += '<div class="nav-group">更多</div>' + sec.map(function (it) { return navBtn(it, true); }).join('');
    }
    /* 「设置」分组：只放一个「专辑管理」，需要能写 .fm-covers/ 且是管理员；
       普通网页用户看不到入口，也就不必在页面里再挡一次 */
    if (canManageLib() && (FM.fs.native || FM.fs.server)) {
      const on = state.view === 'albumManage' && !state.q;
      html += '<div class="nav-group">设置</div>' +
        '<button class="nav-item sub' + (on ? ' active' : '') + '" data-hash="#/settings/albums">' +
        icon('image') + '<span>专辑管理</span></button>';
    }
    refs.nav.innerHTML = html;
  }

  function renderCats() {
    /* 没有加载资源库前，整块「分类」区域都不显示 */
    const lib = FM.fs.active();
    const section = refs.catList && refs.catList.closest('.side-section');
    if (section) section.hidden = !lib;
    const canEdit = canManageLib();
    if (refs.btnAddCat) refs.btnAddCat.hidden = !canEdit;   /* 网页端普通用户不能新建分类 */
    if (!lib) return;
    const cats = L.cats();
    if (!cats.length) {
      /* 分类按资源库独立：非喜马拉雅库本来就是空的 */
      refs.catList.innerHTML = '<div class="cat-empty">' + (canEdit ? '还没有分类，点右上角 + 新建' : '还没有分类') + '</div>';
      return;
    }
    const canReorder = canEdit && !navLocked() && !isMobileDevice();
    refs.catList.innerHTML = cats.map(function (c) {
      const on = state.view === 'cat' && state.cat === c.id;
      return '<div class="cat-item' + (on ? ' active' : '') + '" data-cat="' + c.id + '"' +
        (canReorder ? ' draggable="true"' : '') + ' style="--cc:' + c.color + '">' +
        '<i class="bullet"></i><span class="cat-name">' + esc(c.name) + '</span>' +
        '<span class="count">' + L.catCount(c.id) + '</span>' +
        (canEdit ? '<button class="cat-edit" data-act="edit-cat" data-id="' + c.id + '">' + icon('edit') + '</button>' : '') + '</div>';
    }).join('');
  }

  function renderStat() {
    const lib = FM.fs.active();
    const list = FM.fs.libs();
    if (refs.libName) refs.libName.textContent = lib ? lib.name : '选择资源库';
    if (refs.libPath) {
      refs.libPath.textContent = !lib
        ? '点这里添加资源库'
        : (lib.missing ? '资源库目录不存在，点这里处理'
          : (FM.fs.remote
            ? '远程 · ' + (list.length > 1 ? list.length + ' 个资源库' : remoteHost())
            : (list.length > 1 ? list.length + ' 个资源库' : '点击管理资源库')));
    }
    if (refs.libBadge) refs.libBadge.textContent = lib ? (lib.name.slice(0, 1) || '库') : '库';
    if (refs.libSwitch) {
      const link = FM.fs.remote ? FM.fs.link : '';
      refs.libSwitch.classList.toggle('missing', !!(lib && lib.missing));
      refs.libSwitch.classList.toggle('remote', !!FM.fs.remote);
      refs.libSwitch.classList.toggle('link-warn', link === 'offline' || link === 'auth');
    }

    if (lib && lib.missing) {
      refs.libStat.textContent = '资源库目录不存在';
      return;
    }
    if (!L.albums().length) {
      /* 没有选中任何资源库时不再显示「尚未载入资源库」这一行占位（卡片里已有「选择资源库 / 点这里添加资源库」） */
      if (lib) {
        refs.libStat.textContent = '这个资源库里还没有音频';
        if (refs.libStat) refs.libStat.hidden = false;
      } else if (refs.libStat) {
        refs.libStat.hidden = true;
      }
      return;
    }
    const s = L.stats();
    refs.libStat.innerHTML = s.albums + ' 个专辑 · ' + s.tracks + ' 集 · ' + fmtS(s.size);
    if (refs.libStat) refs.libStat.hidden = false;
  }

  /* 远程服务器去掉协议头的显示名，例如 192.168.1.8:8080 */
  function remoteHost() {
    const r = FM.fs.remote;
    return r ? String(r.base || '').replace(/^https?:\/\//, '') : '';
  }

  function setScanBusy(busy, text) {
    refs.scanState.hidden = !busy;
    if (!text) return;
    refs.scanStateText.textContent = text;
    /* 切库过渡层盖住了顶栏，进度要同步显示在过渡层里 */
    if (refs.libLoadingHint && refs.libLoading && refs.libLoading.classList.contains('show')) {
      refs.libLoadingHint.textContent = text;
    }
    /* 扫描遮罩同样盖住了顶栏 */
    if (refs.scanMaskHint && refs.scanMask && refs.scanMask.classList.contains('show')) {
      refs.scanMaskHint.textContent = text;
    }
  }

  /* ── 扫描遮罩 ──
     整库扫描要递归 readdir + stat，NAS / 机械盘上几十秒都正常。这期间切库、重复点扫描
     都会把结果互相覆盖，所以在整屏铺一层遮罩把点击全拦掉（含左侧资源库按钮）。
     只有「会锁导航」的扫描才上遮罩，后台静默同步（runScan 的 background）不打扰用户。 */
  let scanMaskTimer = 0;
  /* 淡入的 rAF 是延迟一帧才加 .show：首次访问时 /api/scan 有服务端缓存，整条扫描链路
     可能在一帧内跑完，hide 先于 rAF 执行——旧的 rAF 回调稍后会把 .show 加回去（那时
     hidden 还没被 300ms 定时器置上），遮罩就永久盖在屏上，只能刷新。所以 hide 必须
     取消挂着的 rAF，rAF 回调再校验世代号，双保险防串场。 */
  let scanMaskRaf = 0;
  let scanMaskSeq = 0;
  function showScanMask() {
    const mask = refs.scanMask;
    if (!mask) return;
    clearTimeout(scanMaskTimer);
    const gen = ++scanMaskSeq;
    const lib = FM.fs.active();
    if (refs.scanMaskName) refs.scanMaskName.textContent = lib ? lib.name : '资源库';
    if (refs.scanMaskHint) refs.scanMaskHint.textContent = '正在扫描资源库…';
    mask.hidden = false;
    /* 先上屏再挂 show，淡入过渡才有起点 */
    if (!mask.classList.contains('show')) {
      cancelAnimationFrame(scanMaskRaf);
      scanMaskRaf = requestAnimationFrame(function () {
        if (gen === scanMaskSeq && !mask.hidden) mask.classList.add('show');
      });
    }
  }
  function hideScanMask() {
    const mask = refs.scanMask;
    if (!mask) return;
    clearTimeout(scanMaskTimer);
    cancelAnimationFrame(scanMaskRaf);
    scanMaskSeq++;
    mask.classList.remove('show');
    scanMaskTimer = setTimeout(function () {
      if (!mask.classList.contains('show')) mask.hidden = true;
    }, 300);
  }

  /* ── 导航锁：整库扫描 / 切库加载期间不让切专辑、分类 ──
     扫到一半跳走只会看到空列表，还会把半成品渲染出去。
     后台静默同步不占锁（见 runScan 的 background 参数），免得定时器到点时打断用户 */
  let navLock = 0;
  const NAV_LOCK_TIP = '正在扫描资源库，完成后再切换专辑和分类';
  function lockNav() { navLock++; }
  function unlockNav() { if (navLock > 0) navLock--; }
  function navLocked() { return navLock > 0; }

  /* ── 搜索建议浮层 ──
     空输入给最近搜索，有输入给跨库实时命中；键盘 ↑/↓ 选、↵ 执行、Esc 收起。
     条目点击用 mousedown 阻止默认，避免 input 先失焦把面板关掉。 */
  let popItems = [];
  let popIdx = -1;
  let popSig = '';
  let popQuery = null;
  let popStale = false;

  function popClose() {
    if (!refs.searchPop) return;
    refs.searchPop.hidden = true;
    refs.searchPop.innerHTML = '';
    refs.searchPop.classList.remove('stale');
    refs.searchInput.setAttribute('aria-expanded', 'false');
    refs.searchInput.removeAttribute('aria-activedescendant');
    popItems = [];
    popIdx = -1;
    popSig = '';
    popQuery = null;
    popStale = false;
  }

  /* 输入到防抖重绘之间这 160ms，面板里还是上一次的结果：先标脏，
     这段时间不响应点击/方向键，回车也强制按输入框当前值提交，避免打开旧专辑 */
  function popInvalidate() {
    popStale = true;
    popSig = '';
    popItems = [];
    popIdx = -1;
    if (refs.searchPop) refs.searchPop.classList.add('stale');
    refs.searchInput.removeAttribute('aria-activedescendant');
  }

  /* 快速搜索只出专辑：单集（音频 / 视频）留到结果页的标签里看，
     浮层保持「一眼扫完」的密度。末尾固定一条「查看全部结果」入口 */
  function popSuggestHtml(q) {
    const res = L.searchAll(q, { scope: 'all', showHidden: state.showHidden });
    const albums = res.albums.slice(0, 6);
    const n = searchCounts(res);
    let html = '';
    albums.forEach(function (r) {
      const a = r.album;
      const initial = U.initials(a.title, true);
      /* 和结果页同一份口径：当前库用 a.cover，别的库现查；都没有才用首字 */
      const cover = a.cover || (r.self || !FM.covers ? null : FM.covers.forAlbum(a, r.libId));
      html += '<div class="sp-item" role="option" aria-selected="false" data-sp="album" data-id="' + esc(a.id) + '"' +
        (r.self ? '' : ' data-lib="' + esc(r.libId) + '"') + '>' +
        (cover
          ? '<span class="sp-art" style="' + U.coverVars(a.seed) + '"><img class="cover-img" loading="lazy" decoding="async" src="' + esc(cover) + '" alt=""></span>'
          : '<span class="sp-art" style="' + U.coverVars(a.seed) + '"><span class="card-char' + (initial.length > 2 ? ' word' : '') + '">' + esc(initial) + '</span></span>') +
        '<span class="sp-body"><span class="sp-title">' + esc(a.title) + '</span>' +
        '<span class="sp-sub">' + (r.self ? '' : esc(r.libName) + ' · ') + (a.count || 0) + ' 集</span></span>' +
        (r.self ? '' : '<span class="sp-badge">' + esc(r.libName) + '</span>') +
        '</div>';
    });
    if (!albums.length) {
      html += '<div class="sp-empty">没有匹配的专辑，按 ↵ 查看全部结果</div>';
      return html;
    }
    html += '<div class="sp-item sp-all" role="option" aria-selected="false" data-sp="all"><span class="sp-body">' +
      '<span class="sp-title">查看全部结果</span><span class="sp-sub">专辑 ' + n.album +
      ' · 音频 ' + n.audio + ' · 视频 ' + n.video + '</span></span>' +
      '<span class="sp-hint">↵</span></div>';
    return html;
  }

  function popHistoryHtml(list) {
    let html = '<div class="sp-head"><span>最近搜索</span>' +
      (list.length ? '<button class="sp-clear" data-sp="clear">清空</button>' : '') + '</div>';
    if (!list.length) {
      html += '<div class="sp-empty">试试拼音或首字母：<b>santi</b>、<b>st</b> 都能找到《三体》</div>';
      return html;
    }
    list.forEach(function (x) {
      html += '<div class="sp-item" role="option" aria-selected="false" data-sp="history" data-q="' + esc(x.q) + '">' +
        '<span class="sp-art sp-art-ic">' + icon('clock') + '</span>' +
        '<span class="sp-body"><span class="sp-title">' + esc(x.q) + '</span></span>' +
        '<span class="sp-hint">↵</span></div>';
    });
    return html;
  }

  /* 同样的内容不重复重建：清空按钮里 focus() 与显式重绘会连着调两次 */
  function popPaint() {
    if (!refs.searchPop || !refs.searchInput) return;
    const q = String(refs.searchInput.value || '').trim();
    const hist = q ? null : FM.search.history.list();
    const sig = q ? 'q:' + q : 'h:' + hist.map(function (x) { return x.q; }).join('\u0001');
    /* 内容没变就不重建：保留 popIdx，连按方向键才能一路往下走 */
    if (!refs.searchPop.hidden && sig === popSig && !popStale) return;
    refs.searchPop.innerHTML = q ? popSuggestHtml(q) : popHistoryHtml(hist);
    popItems = U.$$('.sp-item', refs.searchPop);
    popItems.forEach(function (el, i) { el.id = 'sp-opt-' + i; });
    popIdx = -1;
    refs.searchPop.hidden = false;
    refs.searchPop.classList.remove('stale');
    refs.searchInput.setAttribute('aria-expanded', 'true');
    refs.searchInput.removeAttribute('aria-activedescendant');
    popSig = sig;
    popQuery = q;
    popStale = false;
  }

  function popSelect(i) {
    if (!popItems.length) return;
    popIdx = Math.max(-1, Math.min(popItems.length - 1, i));
    popItems.forEach(function (el, k) {
      el.classList.toggle('on', k === popIdx);
      el.setAttribute('aria-selected', k === popIdx ? 'true' : 'false');
    });
    if (popIdx >= 0) {
      refs.searchInput.setAttribute('aria-activedescendant', popItems[popIdx].id);
      /* 只滚浮层自己，scrollIntoView 会连带把整页也滚了 */
      const el = popItems[popIdx], box = refs.searchPop;
      if (el.offsetTop < box.scrollTop) box.scrollTop = Math.max(0, el.offsetTop - 4);
      else if (el.offsetTop + el.offsetHeight > box.scrollTop + box.clientHeight) {
        box.scrollTop = el.offsetTop + el.offsetHeight - box.clientHeight + 4;
      }
    } else {
      refs.searchInput.removeAttribute('aria-activedescendant');
    }
  }

  /* 搜索框占位：不再写死「搜索专辑、演播者或单集…」，改显最近一次搜索词。
     手机顶栏右边只剩百来像素，固定长文案会把输入框占满；有历史时点开搜索浮层也是同一份列表。
     只改 placeholder、不预填输入框，点进去直接打字就覆盖掉；没历史时退回「搜索」 */
  function paintSearchHint() {
    if (!refs || !refs.searchInput) return;
    const list = FM.search && FM.search.history ? FM.search.history.list() : [];
    const last = list.length ? String(list[0].q || '') : '';
    refs.searchInput.placeholder = last || '搜索';
  }

  function submitSearch(q) {
    const v = String(q || '').trim();
    popClose();
    if (!v) return;
    refs.searchInput.value = v;
    refs.searchClear.hidden = false;
    FM.search.history.push(v);
    paintSearchHint();
    state.q = v;
    state.qMore = false;
    /* 默认落在「专辑」：下拉框里点的那张专辑就是用户的第一意图；
       专辑零命中时才自动落到第一个有命中的标签 */
    state.qTab = 'album';
    resolveSearchTab(v, state.qScope === 'cur' ? 'cur' : 'all');
    renderMain();
  }

  function popAct(el) {
    if (!el || popStale) return;      /* 防抖还没重绘：旧条目一律不响应 */
    const kind = el.dataset.sp;
    if (kind === 'clear') { FM.search.history.clear(); paintSearchHint(); popPaint(); return; }
    if (kind === 'history') { submitSearch(el.dataset.q); return; }
    if (kind === 'all') { submitSearch(refs.searchInput.value); return; }
    if (kind === 'album') {
      const q = refs.searchInput.value.trim();
      if (q) FM.search.history.push(q);
      popClose();
      openAlbumIn(el.dataset.lib, el.dataset.id);
    }
  }

  /* ── 路由 ── */
  function go(hash) {
    if (navLocked()) { toast(NAV_LOCK_TIP); return; }
    if (location.hash === hash) route();
    else location.hash = hash;
  }

  /* ── 手机顶栏：子页显示返回箭头、首页显示品牌 ──
     顶栏是 .main 的 flex 项，不随内容滚动，长列表滚到深处照样点得到；
     手机断点已经把页内「← 返回」那行收掉了（见 inlineBack），这里是唯一的返回入口 */
  function isSubPage() { return !isTopTab(state.view) || !!(state.view === 'radio' && state.radioId) || !!state.q; }

  /* 手机端个别子页把顶栏腾出来：只留返回箭头 + 页面标题。
     统计页用不到站内搜索，设置也是低频入口，让位后标题和触控区都宽松；
     以后要加类似页面，往这张表里补一行即可 */
  const PHONE_TOPBAR = {
    stats: { title: '收听统计', search: false, settings: false }
  };

  /* 系统栏跟随页面底色（仅安卓壳）：电台播放页和全屏播放页都是深色页面，
     浅色主题下如果状态栏 / 导航栏还是浅色，就会出现浅色系统栏夹着深色播放器。
     页面配色一行不动（和云听一致：App 浅色、播放器深色），只让系统栏跟着当前页面走。
     桌面 / 浏览器没有这个桥，这里直接空转。 */
  var CHROME_DARK = { radio: '#020b1f', sheet: '#05070e' };
  function syncChrome() {
    if (!FM.android || !FM.android.setDarkChrome) return;
    var radio = document.body.classList.contains('radio-route');
    var sheetOpen = document.body.classList.contains('sheet-open') && !!refs.sheet;
    /* 有声书两种播放页在浅色主题下是真浅色页面，系统栏跟着走浅色；
       其余播放页（音乐 / 电台 / 影视）始终深色 */
    var bookTone = sheetOpen && (refs.sheet.classList.contains('is-book') || refs.sheet.classList.contains('is-xmly'));
    var light = document.documentElement.classList.contains('fm-light');
    var sheet = sheetOpen && !(bookTone && light);
    /* 红果全屏影院播放器是纯黑页面：主题事件 / 重渲染触发的 syncChrome 不能把系统栏切回浅色 */
    var cin = document.body.classList.contains('vd-cin-route');
    FM.android.setDarkChrome(radio || sheet || cin, radio ? CHROME_DARK.radio : (cin ? '#000000' : CHROME_DARK.sheet));
  }

  function paintTopbar() {
    if (!refs || !refs.tbBack) return;
    const meMode = state.view === 'me' && !state.q;
    document.body.classList.toggle('me-route', meMode);
    /* 电台播放页：手机端顶栏只留返回 + 电台名，底栏/顶栏融入设计稿的深海军蓝。
       地方台子页（本地台/新闻台/交通台/音乐台/全部地方台）走普通子页顶栏（返回 + 标题），不算电台播放页 */
    const radioSubTitle = (state.view === 'radio' && RADIO_SUB_TITLES[state.radioId]) ? RADIO_SUB_TITLES[state.radioId] : '';
    const radioStation = state.view === 'radio' && !!state.radioId && !radioSubTitle && !state.q;
    document.body.classList.toggle('radio-route', radioStation);
    /* 广播列表页：顶栏不显示品牌 logo 与搜索框，让「中央台 / 地方台」成为页面最顶部的入口 */
    const radioList = state.view === 'radio' && !state.radioId && !state.q;
    document.body.classList.toggle('radio-list-route', radioList);
    /* 广播列表页 + 分类子页（本地台/新闻台/交通台/音乐台/全部地方台）：浅色主题统一铺干净底色，不含全屏播放器 */
    const radioContent = state.view === 'radio' && !state.q && !radioStation;
    document.body.classList.toggle('radio-content-route', radioContent);
    /* 音乐频道：本地音乐 / 在线音乐入口与右上角搜索自成一行（手机端据此收起顶栏，见 mobile.css） */
    document.body.classList.toggle('music-route', state.view === 'music' && !state.q);
    /* 有声书分类全部页：手机端顶栏只留返回箭头 + 居中分类名（见 mobile.css） */
    const abcatRoute = state.view === 'abcat' && !state.q;
    document.body.classList.toggle('abcat-route', abcatRoute);
    /* 喜马拉雅在线频道：自带频道头部，手机端收起壳层顶栏（见 css/xmly.css） */
    document.body.classList.toggle('xmly-route', state.view === 'xmly' && !state.q);
    /* 影视频道（本地影视 / 在线视频）：页面自带头部，手机端收起壳层顶栏（见 mobile.css，来源页签已去掉） */
    document.body.classList.toggle('vd-route', (state.view === 'videoOnline' || state.view === 'video') && !state.q);
    /* 主播详情页：整页铺暖色底（沿用全屏播放器 #9C4324 色系，见 css/xmly.css） */
    const xmlyAnchor = state.view === 'xmly' && !state.q && !!state.xmlySub && state.xmlySub[0] === 'anchor';
    document.body.classList.toggle('xmly-anchor-route', xmlyAnchor);
    /* 本地有声书：页面自带频道标签，搜索从头部按钮进入；手机端收起壳层顶栏（去掉左上角 logo），桌面端隐藏顶栏搜索 */
    const abLocalRoute = state.view === 'audiobook' && !state.q;
    document.body.classList.toggle('ab-local-route', abLocalRoute);
    /* 内容页（有声书 / 影视 / 首页 / 专辑 / 分类 / 收藏 / 下载 / 列表及搜索态）：统一走 --cat-* 设计令牌；
       我的、电台、收听统计、专辑管理保持各自原有视觉 */
    const catalogContent = !!state.q ||
      (state.view !== 'me' && state.view !== 'radio' && state.view !== 'stats' && state.view !== 'albumManage');
    document.body.classList.toggle('catalog-route', catalogContent);
    const sub = isPhone() && isSubPage();
    refs.tbBack.hidden = !sub;
    if (refs.tbBrand) refs.tbBrand.hidden = sub;
    /* 手机端设置全部收进「我的」tab：顶栏齿轮隐藏（手机端仅「我的」免显示）；
       桌面端保留齿轮，两边共用 settingsGroups()，权限与显隐口径一致 */
    if (refs.btnSettings) refs.btnSettings.hidden = isPhone();
    /* 搜索态下一律按常规顶栏走：搜索框必须还在 */
    const cfg = (isPhone() && !state.q)
      ? (radioStation ? { title: RP ? RP.titleFor(state.radioId) : '电台', search: false, settings: false }
        : radioSubTitle ? { title: radioSubTitle, search: false, settings: false }
        : abcatRoute ? { title: abcatTitle(), search: false, settings: false }
        : PHONE_TOPBAR[state.view])
      : null;
    if (refs.topbar) {
      refs.topbar.classList.toggle('tb-no-search', !!(cfg && cfg.search === false));
      refs.topbar.classList.toggle('tb-no-settings', !!(cfg && cfg.settings === false));
    }
    if (refs.tbTitle) {
      refs.tbTitle.hidden = !cfg;
      refs.tbTitle.textContent = cfg ? cfg.title : '';
    }
    /* 电台播放页是深色页面：系统栏跟着它走 */
    syncChrome();
  }

  /* 顶栏返回：先退出搜索态——搜索结果不换 hash，直接 history.back() 会离开当前页；
     再退站内历史；最后兜底回首页（WebView 冷启动直接落在深链时 history.length 为 1）。
     两处判断与 js/android.js 的系统返回键同序，硬件返回和这颗箭头走起来观感一致 */
  function goBack() {
    if (navLocked()) { toast(NAV_LOCK_TIP); return; }
    if (state.q) { route(); return; }
    if (onlineBack()) return;
    if (channelBack()) return;
    go('#/');
  }

  /* 安卓系统返回键的频道收口（保留旧导出名，js/android.js 现在直接调 channelBack） */
  function backFallback() {
    return channelBack();
  }

  function route() {
    const prevView = state.view;
    const prevVideoSub = state.view === 'videoOnline' && Array.isArray(state.videoSub) ? state.videoSub.slice() : null;
    const firstRoute = !routeStarted;
    const prevAlbumChannel = prevView === 'album' && state.albumId ? channelOfAlbum() : '';
    routeStarted = true;
    /* 站内换页了：壳里「再按一次返回」的计时清零，别拿旧的一次当第二次 */
    if (FM.android && FM.android.resetBackConfirm) FM.android.resetBackConfirm();
    /* 手势返回 / 前进键切页时收起「更多」这类浮层，别让它盖在新页面上 */
    closeMenu();
    popClose();
    /* 喜马拉雅在线弹层（登录 / 操作表 / 多选）挂在 body 上，换页一起收掉 */
    if (FM.xmlyUI && FM.xmlyUI.closeLayers) { try { FM.xmlyUI.closeLayers(); } catch (e) {} }
    /* 在线搜索操作表挂在 body 的 portal 上，硬切 hash 时也要一起收掉 */
    if (onlineState.songSheetId || document.getElementById('osSheetRoot')) {
      onlineState.songSheetId = '';
      onlinePaintSheet();
    }
    /* 每日推荐多选抽屉同样挂在 body 的 portal 上 */
    if (onlineState.dailySel || document.getElementById('odMultiRoot')) {
      onlineState.dailySel = false;
      onlineState.dailyPicked = {};
      onlineDailyMultiHide();
    }
    const h = hashPath();
    const seg = h.split('/').filter(Boolean);
    state.q = '';
    state.qTab = 'album';
    if (localSearchTimer) { clearTimeout(localSearchTimer); localSearchTimer = 0; }
    state.musicSearch = false;
    state.musicInput = '';
    state.musicQ = '';
    resetAbSearch();
    resetVlSearch();
    state.radioId = '';
    state.catKind = '';
    state.albumLib = '';
    state.xmlySub = null;
    state.videoSub = null;
    refs.searchInput.value = '';
    refs.searchClear.hidden = true;
    /* 顺带刷一下占位：从搜索结果点进专辑时会 push 一条历史，回来后提示词要跟着换 */
    paintSearchHint();
    if (!seg.length) { state.view = 'home'; }
    else if (seg[0] === 'album') {
      state.view = 'album';
      state.albumId = seg[1];
      /* 跨库浏览的专辑带库 id（#/album/<id>/<libId>）：浏览别的库不切活动库、不断播；
         没带就是活动库的专辑（老链接 / 搜索结果切换后进入） */
      state.albumLib = seg[2] || '';
    }
    else if (seg[0] === 'cat') { state.view = 'cat'; state.cat = seg[1]; state.catKind = seg[2] || ''; }
    /* 有声书频道的「查看全部」分类页：带浏览库口径，返回落有声书频道首页 */
    else if (seg[0] === 'audiobook' && seg[1] === 'cat' && seg[2]) { state.view = 'abcat'; state.cat = seg[2]; }
    /* 有声书频道下的喜马拉雅在线：#/audiobook/online[/推荐|分类|榜单|搜索|专辑|我的|下载] */
    else if (seg[0] === 'audiobook' && seg[1] === 'online') { state.view = 'xmly'; state.xmlySub = seg.slice(2); }
    /* 影视频道下的在线视频：#/video/online[/m/<mode>[/c/<频道>|/d/<id>|/p/<id>/<集>]] */
    else if (seg[0] === 'video' && seg[1] === 'online') { state.view = 'videoOnline'; state.videoSub = seg.slice(2); }
    else if (seg[0] === 'downloads' && seg[2] === 'more') { state.view = 'dlMore'; state.albumId = seg[1]; }
    else if (seg[0] === 'downloads' && seg[2] === 'remove') { state.view = 'dlRemove'; state.albumId = seg[1]; }
    else if (seg[0] === 'downloads' && seg[1]) { state.view = 'dlAlbum'; state.albumId = seg[1]; }
    else if (seg[0] === 'fav' && seg[1] === 'tracks') { state.view = 'favTracks'; }
    else if (seg[0] === 'settings' && seg[1] === 'albums') { state.view = 'albumManage'; }
    else if (seg[0] === 'radio' && seg[1]) { state.view = 'radio'; state.radioId = seg[1]; }
    else { state.view = seg[0]; }
    /* 分类全部页：只有站内从别的页面点进来才保留历史返回；冷启动深链 / 刷新按回频道首页处理 */
    if (state.view === 'abcat' && prevView !== 'abcat') abcatFromApp = !firstRoute;
    /* 点进专辑时记下来源频道，供返回落频道首页用：频道 tab、首页热听/分类、我的收藏/下载等
       都算来源（见 FM.channelNav.ofView）；搜索浮层打开的专辑按搜索发起时所在的页面算（state.view
       仍是浮层下面的页面），冷启动深链没有上一页；专辑内再跳到另一个专辑继承当前专辑来源 */
    if (state.view === 'album' && state.albumId && !firstRoute) {
      if (prevView === 'album') {
        if (prevAlbumChannel) albumChannelById[state.albumId] = prevAlbumChannel;
      } else if (prevView) {
        albumChannelById[state.albumId] = FM.channelNav.ofView(prevView, '');
      }
    }
    /* 顶层频道轨迹：记录频道之间的跳转，频道首页返回时回上一个频道（如首页 → 广播 → 返回首页）；
       启动时的初始轨迹由 initChannelTrail 预置，这里不再用“首条路由”判断，避免走欢迎页启动时漏记首页 */
    if (isTopTab(state.view)) FM.channelNav.trailPush(channelTrail, state.view);
    /* 广播：记下播放页的来源页面。列表页 / 子页（中央台·地方台 / 全部电台 / 分类）都记，
       电台播放页沿用上一条；离开广播频道就清掉，从别处点电台仍按老规则回 #/radio */
    if (state.view === 'radio') {
      if (!state.radioId || RADIO_SUB_TITLES[state.radioId]) radioReturnHash = location.hash || '#/radio';
    } else {
      radioReturnHash = '';
    }
    if (state.view === 'dlRemove') state.dlSel = {};
    if (state.view === 'dlMore') state.dlMoreSel = {};
    if (state.view.indexOf('dl') === 0 || state.view === 'downloads') {
      if (FM.android && FM.android.refreshDownloads) FM.android.refreshDownloads();
    }
    state.detailQ = '';
    state.page = 0;
    state.trackShown = PAGE;        // 手机端回到「只画第一批」
    state.gridShown = GRID_BATCH;   // 换页回到「只画第一批」
    gridTail = null;
    trackTail = null;
    abcatTail = null;
    abcatRowOpts = null;
    if (bootVisible()) { bootPending = true; return; }   // 启动遮罩还在：等撤遮罩前再画
    /* 在线视频：同模式切频道在原页内完成（顶栏/页签不重建，仅内容区过渡），不整页重画 */
    if (prevVideoSub && state.view === 'videoOnline' && FM.videoUI && FM.videoUI.trySwitchFeed &&
        FM.videoUI.trySwitchFeed(prevVideoSub, state.videoSub || [])) {
      return;
    }
    renderMain();
    renderNav();
    renderCats();
    refs.view.scrollTop = 0;
    /* 刚按最新清单画好，别让半秒后的推送再重建一遍 */
    if (inDlView()) dlSig = dlKeysSignature();
  }

  /* 批量页列表在 .dl-scroll 里自己滚：重画后把内外两处 scrollTop 都还原，避免勾选一下跳回顶部 */
  function renderMainKeepScroll() {
    const sc = refs.view.querySelector('.dl-scroll');
    const inner = sc ? sc.scrollTop : 0;
    const outer = refs.view.scrollTop;
    renderMain({ quiet: true });   // 勾选不该让整页再播一遍入场动画
    refs.view.scrollTop = outer;
    const sc2 = refs.view.querySelector('.dl-scroll');
    if (sc2) sc2.scrollTop = inner;
  }

  function renderMain(opts) {
    const quiet = !!(opts && opts.quiet);
    /* 顶栏态跟视图走：这里覆盖所有视图与搜索态（含下面 renderWelcome 的早返回路径） */
    paintTopbar();
    paintTabbar();
    try { pinTabLibs(); } catch (e) {}
    const v = refs.view;
    /* 统计页有 tick 订阅和 30 秒定时器：必须在清空 DOM 前停掉，
       否则离开后仍会后台查库、写已卸载节点，反复进出还会叠加多个定时器 */
    if (statsViewTeardown) { try { statsViewTeardown(); } catch (e) {} statsViewTeardown = null; }
    if (albumViewTeardown) { try { albumViewTeardown(); } catch (e) {} albumViewTeardown = null; }
    /* 电台播放页：停掉每秒进度定时器并放开安卓竖屏锁，再拆 DOM */
    if (RP) { try { RP.teardown(); } catch (e) {} }
    /* 大图预览挂在 body 上，换页 / 刷新时必须手动收掉 */
    closeCoverViewer();
    v.innerHTML = '';
    gridTail = null;
    trackTail = null;
    abcatTail = null;
    abcatRowOpts = null;
    searchTail = null;
    /* 批量下载/删除页：让页面铺满（没有播放条时不留底部空档） */
    /* 空库兜底按「当前视图实际用的模型」判断：跨库浏览时快照里可能有内容，活动库空也不能把页面判成欢迎页；
       跨库浏览遇到无缓存 / 库已丢由 viewKind / viewAlbum 自己给说明页 */
    const kindB0 = (state.view === 'audiobook' || state.view === 'video' || state.view === 'music' || state.view === 'abcat') ? kindBrowse(state.view) : null;
    const albumB0 = state.view === 'album' ? albumBrowse() : null;
    const foreignView0 = !!((kindB0 && kindB0.foreign) || (albumB0 && albumB0.foreign));
    const viewAlbums = kindB0 ? (kindB0.model ? kindB0.model.albums() : null)
      : (albumB0 ? (albumB0.model ? albumB0.model.albums() : null) : L.albums());
    if (state.view === 'home' && !state.q) {
      /* 首页不再看活动库是否为空：完全没有任何资源库才走欢迎页，其余交给 viewHome 显示来源区块 / 占位 */
      if (!(FM.fs.libs() || []).length) { v.classList.remove('dl-view'); renderWelcome(); return; }
    } else if (state.view !== 'home' && !foreignView0 && viewAlbums && !viewAlbums.length && state.view !== 'stats' && state.view !== 'me' && state.view !== 'radio' && state.view !== 'music' && state.view !== 'xmly' && state.view !== 'video' && state.view !== 'videoOnline') {
      v.classList.remove('dl-view'); renderWelcome(); return;
    }
    v.classList.toggle('dl-view', state.view === 'dlMore' || state.view === 'dlRemove');
    /* 专辑管理：页面撑满、列表自己滚，底部操作条不浮在内容上 */
    v.classList.toggle('am-view', state.view === 'albumManage' && !state.q);
    let node;
    if (state.q) node = viewSearch(state.q);
    else if (state.view === 'album') node = viewAlbum(state.albumId);
    else if (state.view === 'cat') node = viewCat(state.cat);
    else if (state.view === 'fav') node = viewFav();
    else if (state.view === 'favTracks') node = viewFavTracks();
    else if (state.view === 'downloads') node = viewDownloads();
    else if (state.view === 'dlAlbum') node = viewDlAlbum(state.albumId);
    else if (state.view === 'dlRemove') node = viewDlRemove(state.albumId);
    else if (state.view === 'dlMore') node = viewDlMore(state.albumId);
    else if (state.view === 'continue') node = viewContinue();
    else if (state.view === 'recent') node = viewRecent();
    else if (state.view === 'stats') node = viewStats();
    else if (state.view === 'albumManage') node = viewAlbumManage();
    else if (state.view === 'audiobook') node = viewKind('audio');
    else if (state.view === 'abcat') node = viewAudiobookCat();
    else if (state.view === 'xmly') node = (FM.xmlyUI && FM.xmlyUI.view) ? FM.xmlyUI.view(state.xmlySub || []) : viewHome();
    else if (state.view === 'videoOnline') node = (FM.videoUI && FM.videoUI.view) ? FM.videoUI.view(state.videoSub || []) : viewKind('video');
    else if (state.view === 'video') node = viewKind('video');
    else if (state.view === 'radio') node = renderRadioRoute(state.radioId);
    else if (state.view === 'music') node = viewKind('music');
    else if (state.view === 'hot') node = viewHot();
    else if (state.view === 'me') node = viewMe();
    else node = viewHome();
    if (node) {
      /* 后台静默刷新：别让整页再播一遍入场动画，看起来像"跳"了一下 */
      if (quiet) node.style.animation = 'none';
      v.appendChild(node);
    }
    observeCards(v, quiet);
    applyPlayingState(v);
    syncLocateFab();
    centerActiveTab();
    /* 跨库浏览（浏览的不是活动库）：别的库的封面索引按需读一次，读到之前卡片只有首字渐变，
       读完后补一次静默重绘。搜索 / 热听榜单 / 收藏都已这么处理，这里补上「有声书 / 影视」tab
       以及从它们进入的专辑详情这条路径 —— 否则切到非活动库时（换用户登录后最常见，
       因为新账号的活动库与 tab 记住/默认的浏览库往往不是同一个）整页封面都出不来。 */
    const foreignB = (kindB0 && kindB0.foreign && kindB0.model) ? kindB0
      : (albumB0 && albumB0.foreign && albumB0.model) ? albumB0 : null;
    if (foreignB && FM.covers && FM.covers.ensureLib) {
      const wantLib = foreignB.libId, wantView = state.view, wantAlbum = state.albumId;
      FM.covers.ensureLib(wantLib).then(function (ok) {
        if (!ok) return;                                          /* 没读到新东西：不重绘，免得打断滚动 */
        if (state.view !== wantView || state.albumId !== wantAlbum) return;  /* 期间换了页面 */
        if ((FM.fs.activeId || '') === wantLib) return;           /* 期间这个库变成活动库了，走 a.cover */
        renderMain({ quiet: true });
      }).catch(function () {});
    }
    if (state.view === 'home' && !state.q && FM.covers && FM.covers.ensureLib) {
      const seenLib = {};
      [homeSource('audiobook'), homeSource('video')].forEach(function (s) {
        if (!s.foreign || !s.libId || !s.model || seenLib[s.libId]) return;
        seenLib[s.libId] = 1;
        const wantLib = s.libId;
        FM.covers.ensureLib(wantLib).then(function (ok) {
          if (!ok) return;
          if (state.view !== 'home' || state.q) return;
          if ((FM.fs.activeId || '') === wantLib) return;
          renderMain({ quiet: true });
        }).catch(function () {});
      });
    }
    if (state.view === 'album' && !state.q && state.albumId) {
      /* 跨库浏览的专辑不探时长：probeDurations 会写 FM.lib.setDuration 并 pushMeta，只能落在活动库 */
      const ab = albumBrowse();
      if (ab.model && !ab.foreign) probeDurations(ab.model.albumTracks(state.albumId));
      else probeToken++;
    } else {
      probeToken++;
    }
  }

  /* ── 专辑卡片 ── */
  function initialOf(a) { return U.initials(a.title, true); }
  function albumType(a, music) { return music ? '音乐' : (a.videoCount ? '视频' : '本地有声书'); }

  /* 卡片只留封面 + 标题：集数 / 大小 / 进度等信息在专辑详情页展示（hero-meta），
     列表页少一层文字更干净，也省掉每张卡的 albumStat 计算 */
  /* opts.libId / opts.libName：跨库搜索结果。卡片带 data-lib，点击时先切库再进专辑；
     别的库的封面从各自那份索引里现查（FM.covers.forAlbum），查不到才退回首字渐变 */
  /* 「精选」本地音乐页卡片：版面对齐发现页歌单卡（封面 + 单行标题 + 歌曲数 + 右下独立播放键），
     不显示右上角心形收藏角标。保留 .card / .card-cover / .card-body 钩子以复用点击、播放态与追加批次 */
  function localAlbumCard(a, opts) {
    const o = opts || {};
    const browseLib = o.browseLib || '';
    const foreign = !!o.libId && !o.self;
    const initial = initialOf(a);
    const coverLib = browseLib || o.libId;
    const cover = a.cover || ((foreign || browseLib) && FM.covers ? FM.covers.forAlbum(a, coverLib) : null);
    const art = (cover ? '<img class="cover-img" loading="lazy" decoding="async" src="' + esc(cover) + '" alt="">' : '') +
      '<span class="card-char' + (initial.length > 2 ? ' word' : '') + '">' + esc(initial) + '</span>';
    const libAttr = foreign ? ' data-lib="' + esc(o.libId) + '"' : '';
    const browseAttr = browseLib ? ' data-browse="' + esc(browseLib) + '"' : '';
    const playAttr = foreign ? libAttr : (browseLib ? ' data-lib="' + esc(browseLib) + '"' : '');
    const count = Math.max(0, (a.count || 0) - (a.videoCount || 0));
    return '<article class="card ml-card' + (a.hidden ? ' is-hidden' : '') + '" data-id="' + a.id + '"' + libAttr + browseAttr + ' draggable="' + (foreign || browseLib ? 'false' : 'true') + '" style="' +
      U.coverVars(a.seed) + '">' +
      '<button type="button" class="ml-open" aria-label="打开专辑：' + esc(a.title || '') + '"></button>' +
      '<div class="card-cover ml-cov' + (cover ? ' has-photo' : '') + '">' +
        art +
        (a.hidden ? '<span class="card-hidden" title="已隐藏">' + icon('eye-off') + '</span>' : '') +
        '<button type="button" class="ml-play" data-act="play-album" data-id="' + a.id + '"' + playAttr + ' title="播放全部" aria-label="播放专辑：' + esc(a.title || '') + '">' + icon('play') + '</button>' +
      '</div>' +
      '<div class="card-body ml-body">' +
        '<h3 class="card-title ml-name" title="' + esc(a.title || '') + '">' + esc(a.title || '') + '</h3>' +
        '<span class="ml-sub">' + icon('music') + count + ' 首</span>' +
      '</div>' +
    '</article>';
  }

  function albumCard(a, opts) {
    const o = opts || {};
    if (o.variant === 'local') return localAlbumCard(a, o);
    const browseLib = o.browseLib || '';    /* 跨库浏览：卡片本体只进只读详情，播放键才切库 */
    const foreign = !!o.libId && !o.self;
    const initial = initialOf(a);
    /* 别的库的专辑对象来自 index:<libId> 缓存，没有 cover 字段：按 libId 现查一份
       （covers.js 里按库存了索引，索引还没读到时返回 null，读完会补一次静默重绘） */
    const coverLib = browseLib || o.libId;
    const cover = a.cover || ((foreign || browseLib) && FM.covers ? FM.covers.forAlbum(a, coverLib) : null);
    const art = cover
      ? '<img class="cover-img" loading="lazy" decoding="async" src="' + esc(cover) + '" alt="">'
      : '<div class="rings"><i></i><i></i><i></i></div><span class="card-char' + (initial.length > 2 ? ' word' : '') + '">' + esc(initial) + '</span>';
    const libAttr = foreign ? ' data-lib="' + esc(o.libId) + '"' : '';
    const browseAttr = browseLib ? ' data-browse="' + esc(browseLib) + '"' : '';
    /* 播放键的 data-lib：跨库搜索卡带在卡片上；跨库浏览卡只带在播放键上（卡片点击不切库） */
    const playAttr = foreign ? libAttr : (browseLib ? ' data-lib="' + esc(browseLib) + '"' : '');
    return '<article class="card' + (a.fav ? ' fav' : '') + (a.hidden ? ' is-hidden' : '') + '" data-id="' + a.id + '"' + libAttr + browseAttr + ' draggable="' + (foreign || browseLib ? 'false' : 'true') + '" style="' +
      U.coverVars(a.seed) + '">' +
      '<div class="card-cover' + (cover ? ' has-photo' : '') + '">' +
        art +
        /* 打开「显示已隐藏」后隐藏专辑是混排在网格里的，靠这个角标区分，否则和普通专辑一模一样 */
        (a.hidden ? '<span class="card-hidden" title="已隐藏">' + icon('eye-off') + '</span>' : '') +
        (a.fav && !o.hideFav ? '<span class="card-fav" title="已收藏">' + icon('heart-fill') + '</span>' : '') +
        (!o.hideLib && (foreign || browseLib || o.showLib) && o.libName ? '<span class="card-lib" title="所属资源库">' + esc(o.libName) + '</span>' : '') +
        '<button class="card-play" data-act="play-album" data-id="' + a.id + '"' + playAttr + ' title="播放全部">' + icon('play') + '</button>' +
      '</div>' +
      '<div class="card-body">' +
        '<h3 class="card-title" title="' + esc(a.title) + '">' + esc(a.title) + '</h3>' +
      '</div>' +
    '</article>';
  }

  function gridHtml(list, opts) {
    gridOpts = opts || null;
    if (!list.length) {
      gridTail = null;
      return '<div class="empty"><div class="empty-art">' + icon('folder') + '</div>' +
        '<h3>这里还没有专辑</h3><p>换个分类看看，或把专辑卡片拖到左侧分类里。</p></div>';
    }
    /* 首屏只画前 gridShown 张，剩下的滚到底（或点按钮）再追加，避免一次解析几百张卡 */
    const shown = Math.min(list.length, state.gridShown || GRID_BATCH);
    gridTail = list.length > shown ? list : null;
    const gridCls = 'grid' + (gridOpts && gridOpts.variant === 'local' ? ' ml-grid' : '');
    return '<div class="' + gridCls + '">' + list.slice(0, shown).map(function (a) { return albumCard(a, gridOpts); }).join('') + '</div>' +
      (gridTail ? moreHtml(list.length - shown) : '');
  }

  function moreHtml(rest) {
    return '<div class="grid-more"><button class="btn" data-act="grid-more">加载更多（还有 ' + rest + ' 个）</button></div>';
  }

  /* 追加下一批：只往现有 .grid 里塞新卡，不重建已经画好的那些 */
  function appendGridBatch() {
    if (!gridTail) return;
    const host = refs.view.querySelector('.grid');
    if (!host) { gridTail = null; return; }
    const shown = host.children.length;
    const next = gridTail.slice(shown, shown + GRID_BATCH);
    if (!next.length) { gridTail = null; paintMoreLabel(); return; }
    const tmp = document.createElement('div');
    tmp.innerHTML = next.map(function (a) { return albumCard(a, gridOpts); }).join('');
    const frag = document.createDocumentFragment();
    while (tmp.firstChild) frag.appendChild(tmp.firstChild);
    host.appendChild(frag);
    state.gridShown = shown + next.length;
    observeCards(host, true);       // 追加的不播交错淡入，直接落终态
    applyPlayingState(host);
    paintMoreLabel();
  }

  function paintMoreLabel() {
    const box = refs.view.querySelector('.grid-more');
    if (!box) return;
    const rest = gridTail ? Math.max(0, gridTail.length - state.gridShown) : 0;
    if (!rest) { box.remove(); return; }
    const btn = box.querySelector('button');
    if (btn) btn.textContent = '加载更多（还有 ' + rest + ' 个）';
  }

  /* 滚到接近底部就自动加载下一批（手机上不必手动点）：专辑网格、手机端曲目列表共用 */
  let moreTick = 0;
  function maybeLoadMore() {
    if (moreTick) return;
    function searchHas() { return !!(searchTail && searchTail.items.length); }
    if (!gridTail && !trackTail && !abcatTail && !searchHas()) return;
    const v = refs.view;
    if (v.scrollTop + v.clientHeight < v.scrollHeight - 900) return;
    moreTick = requestAnimationFrame(function () {
      moreTick = 0;
      if (gridTail) appendGridBatch();
      if (trackTail) appendTrackBatch();
      if (abcatTail) appendAbcatRows();
      if (searchHas()) appendSearchBatch();
      /* 一批不够铺满（或机型很矮）时接着往下补，不然不会再触发 scroll 就卡住了 */
      if (gridTail || trackTail || abcatTail || searchHas()) maybeLoadMore();
    });
  }

  /* ── 各个视图 ── */
  /* 展示用的库名：优先用资源库的显示名（重命名后跟着变），退回扫描到的目录名 */
  function libLabel() {
    const lib = FM.fs.active();
    return (lib && lib.name) || L.rootName || '本地资源库';
  }

  /* 已隐藏的专辑数：页头的「已隐藏 N」和手机 tab 行的角标共用一份口径 */
  function hiddenAlbumCount() {
    const all = L.albums();
    let n = 0;
    for (let i = 0; i < all.length; i++) if (all[i].hidden) n++;
    return n;
  }

  /* ── 手机端首页工具区：分类 tab 行 + 快捷入口 ── */
  /* 单行分类 tab：全部 → 各分类 →（选中时）编辑 → + 新建。横向滑动，不折行 */
  function mobileCatTabs(activeId) {
    const tabs = [{ id: '', label: '全部' }].concat(L.cats().map(function (c) {
      return { id: c.id, label: c.name };
    }));
    const btns = tabs.map(function (t) {
      const on = (t.id || '') === (activeId || '');
      return '<button class="m-tab' + (on ? ' on' : '') + '" data-act="tab-cat" data-id="' + esc(t.id || '') + '">' +
        esc(t.label) + '</button>';
    }).join('');
    /* 手机上 .head-actions 被隐藏，分类的编辑入口挪到 tab 行里，紧跟「+」前面。
       网页端普通用户只读：不给编辑 / 新建入口 */
    const canEdit = canManageLib();
    const edit = (canEdit && activeId)
      ? '<button class="m-tabs-btn" data-act="edit-cat" data-id="' + esc(activeId) + '" title="编辑这个分类">' + icon('edit') + '</button>'
      : '';
    const add = canEdit
      ? '<button class="m-tabs-btn m-tabs-add" data-act="edit-cat" title="新建分类">' + icon('plus') + '</button>'
      : '';
    /* 已隐藏专辑的入口：手机上页头整行不渲染，只能放这条常驻的 tab 行里，
       放在最右（编辑 / + 之后）并带数量角标，滚到哪儿都点得到 */
    const hiddenN = hiddenAlbumCount();
    const hiddenBtn = hiddenN
      ? '<button class="m-tabs-btn m-tabs-hidden' + (state.showHidden ? ' on' : '') + '" data-act="toggle-hidden" title="' +
        (state.showHidden ? '收起已隐藏的专辑' : '显示 ' + hiddenN + ' 个已隐藏专辑') + '">' +
        icon('eye-off') + '<i class="m-tabs-badge">' + hiddenN + '</i></button>'
      : '';
    return '<div class="m-tabs">' +
      '<div class="m-tabs-scroll" id="mTabsScroll">' + btns + '</div>' +
      edit + add + hiddenBtn +
      '</div>';
  }

  /* 选中的 tab 可能在横向滚动条外：画完把它滚到可视区中间 */
  function centerActiveTab() {
    const box = refs.view.querySelector('.m-tabs-scroll');
    const on = box && box.querySelector('.m-tab.on');
    if (!box || !on) return;
    box.scrollLeft = Math.max(0, on.offsetLeft - box.clientWidth / 2 + on.offsetWidth / 2);
  }

  /* ── 首页：快捷入口 + 来源库分类 ──────────────────────
     顶部五宫格，图标是 assets/home 下的 3D 质感 SVG；
     下方每个分类一块卡片：有声书每块露一行 3 张，影视露两行 6 张。
     「换一换」只轮换本块的起始位置，不重绘整页；「更多」进分类页看全部。
     没有分类的库（如平铺音乐库）回退成「全部专辑」一块，照常可以换一换。 */
  /* 首页快捷入口：命名跟底部五栏完全一致（有声书 / 广播 / 音乐 / 影视），
     同一个入口两套名字（听广播 / 广播）会让人以为是两个东西 */
  const HOME_QUICK = [
    { key: 'hot',       label: '热听榜', img: 'assets/home/quick-hot.svg' },
    { key: 'audiobook', label: '有声书', img: 'assets/home/quick-audiobook.svg' },
    { key: 'radio',     label: '广播',   img: 'assets/home/quick-radio.svg' },
    { key: 'music',     label: '音乐',   img: 'assets/home/quick-music.svg' },
    { key: 'movie',     label: '影视',   img: 'assets/home/quick-movie.svg' }
  ];
  const HOME_SHUF = {};             // 来源库 id|sectionId -> 该块「换一换」的起始下标
  let homeScanPromise = null;       // 首页自动补扫只跑一份，避免重复渲染时并发扫描
  const homeScanFailed = {};        // libId -> 扫描失败信息（失败后显示重试，不再自动重试）
  const homeScanTried = {};         // libId -> 本次会话已补扫过（空库不反复扫）
  const homeScanForced = {};        // libId -> 用户点了重试，即使有旧索引也再扫一次

  const HOME_COLS_MIN = 3;          // 手机/窄屏固定每行 3 个
  const HOME_COLS_MAX = 8;          // 桌面宽屏最多每行 8 个
  const HOME_CARD_MIN = 150;        // 桌面每张专辑卡的目标最小宽度（px）
  const HOME_GRID_GAP = 14;         // 与 .home-sec-grid 列间距保持一致
  const HOME_MAX_W = 1360;          // 与 .home-page / .ab-page max-width 保持一致
  let homeColsNow = 0;              // 当前首页实际列数，宽度变化时用来判断是否需要重画
  /* 首页 / 有声书专辑列数：手机固定 3 列；桌面按主内容区实际可用宽度增加列数，4～8 列自适应。
     pad 是卡片容器左右内边距之和：首页分类卡片各 14px（默认 28），有声书无卡片容器传 0 */
  function homeCols(pad) {
    if (isPhone()) return HOME_COLS_MIN;
    let avail = 0;
    try {
      const v = refs && refs.view;
      if (v) {
        const cs = getComputedStyle(v);
        avail = v.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
      }
    } catch (e) {}
    if (!avail) {
      /* 初始化早期拿不到 .view 宽度时的兜底：桌面侧栏 264 + 左右内边距 30 */
      avail = window.innerWidth - (window.innerWidth >= 980 ? 264 + 60 : 32);
    }
    const contentW = Math.min(avail, HOME_MAX_W) - (pad === undefined ? 28 : pad);
    const cols = Math.floor((contentW + HOME_GRID_GAP) / (HOME_CARD_MIN + HOME_GRID_GAP));
    return Math.max(HOME_COLS_MIN, Math.min(HOME_COLS_MAX, cols || HOME_COLS_MIN));
  }
  /* 宽度跨过列数阈值（窗口缩放 / 桌面侧栏折叠）时，按新列数静默重排首页 / 有声书页 */
  function homeColsSync() {
    if ((state.view !== 'home' && state.view !== 'audiobook') || state.q) return;
    const cols = state.view === 'audiobook' ? homeCols(0) : homeCols();
    if (cols === homeColsNow) return;
    homeColsNow = cols;
    const top = refs && refs.view ? refs.view.scrollTop : 0;
    renderMain({ quiet: true });
    if (refs && refs.view) refs.view.scrollTop = top;
  }
  function homeSecRows(sec) { return sec && sec.id === '__video' ? 2 : 1; }
  /* 每块露 rows 行；「换一换」按整行步进，不足一行时有几张放几张 */
  function homeBatch(len, rows) {
    if (!len) return 0;
    return Math.min(len, homeCols() * (rows || 1));
  }
  function homeSecKey(id, libId) { return (libId || '') + '|' + id; }

  /* 首页的两个固定来源：有声书 / 影视。来源库来自 tabLib，不再看活动库 */
  function homeSource(key) {
    const libId = tabBrowseLibId(key);
    const active = FM.fs.activeId || '';
    const lib = findLib(libId);
    const foreign = !!libId && libId !== active;
    let model = null;
    if (libId) model = foreign ? FM.lib.view(libId) : L;
    return {
      key: key, libId: libId, lib: lib, foreign: foreign,
      model: model || null,
      missing: !!(lib && lib.missing),
      libName: (lib && lib.name) || (model && model.rootName) || '资源库'
    };
  }
  /* 没有索引，或索引存在但没有专辑，都算待补扫 */
  function homeNeedsScan(src) {
    if (!src || !src.libId || !src.lib || src.missing) return false;
    if (homeScanForced[src.libId]) return true;
    if (src.model && src.model.albums && src.model.albums().length) return false;
    const idx = FM.db.index(src.libId);
    if (idx && idx.albums && idx.albums.length) return false;
    return true;
  }
  function homeShouldAutoScan(src) {
    return homeNeedsScan(src) && !homeScanFailedNow(src) && !homeScanTried[src.libId];
  }
  function homeHiddenCount(srcs) {
    const seen = {};
    let n = 0;
    (srcs || []).forEach(function (s) {
      if (!s || !s.model || !s.libId || seen[s.libId]) return;
      seen[s.libId] = 1;
      const list = s.model.albums ? s.model.albums() : [];
      for (let i = 0; i < list.length; i++) if (list[i].hidden) n++;
    });
    return n;
  }
  /* 自动补扫要临时切活动库：正在播放时不切，避免打断播放或把进度写错库；
     只是暂停/载入了上次曲目可以扫，但扫描期间锁住播放条，防止中途点播放串库 */
  function homeCanAutoScan() {
    if (FM.fs.mode !== 'server' && FM.fs.mode !== 'desktop') return false;
    if (P.current && P.playing) return false;
    if (navLocked()) return false;
    return true;
  }
  function homeScanFailedNow(src) {
    return !!(src && src.libId && homeScanFailed[src.libId]);
  }
  function homeScanPendingNow(src) {
    if (!homeNeedsScan(src)) return false;
    if (homeScanPromise) return true;
    if (homeScanFailedNow(src) || homeScanTried[src.libId]) return false;
    return homeCanAutoScan();
  }
  /* 首页缺索引时自动补扫：复用现有扫描链路，临时 activate → runScan → 恢复原活动库，
     全程不调 switchLib、不整页重绘。完成后由调用方静默重渲染替换骨架屏。 */
  function ensureHomeSources() {
    if (homeScanPromise) return homeScanPromise;
    if (!homeCanAutoScan()) {
      /* 渲染时以为能自动扫（骨架屏已出），真正启动时被播放/锁导航挡住：补一次重绘换成占位 */
      setTimeout(function () {
        if (state.view === 'home' && !state.q && !homeScanPromise) renderMain({ quiet: true });
      }, 0);
      return Promise.resolve(false);
    }
    const srcs = [homeSource('audiobook'), homeSource('video')];
    const ids = [];
    srcs.forEach(function (s) {
      if (homeShouldAutoScan(s) && ids.indexOf(s.libId) < 0) ids.push(s.libId);
    });
    if (!ids.length) return Promise.resolve(false);
    const orig = FM.fs.activeId || '';
    let locked = false;
    if (!navLocked()) { lockNav(); locked = true; }
    document.body.classList.add('home-scanning');
    homeScanPromise = (async function () {
      let changed = false;
      try {
        for (let i = 0; i < ids.length; i++) {
          const id = ids[i];
          try {
            homeScanTried[id] = 1;
            if (FM.fs.activeId !== id) await FM.fs.activate(id);
            /* runScan 直接进 L.build，必须先把库上下文切到目标库，否则元数据键会按上一个库的 root 处理 */
            try { L.prime(id); } catch (e) {}
            const res = await runScan({ silent: true, quiet: true, background: true, deferRender: true, detail: true, libId: id });
            if (res && res.ok && !res.failed && !res.stale && FM.db.index(id)) {
              changed = true;
              delete homeScanFailed[id];
            } else {
              homeScanFailed[id] = (res && res.error) || (res && res.stale ? '扫描仍在后台继续' : '扫描失败');
            }
          } catch (e) {
            homeScanFailed[id] = (e && e.message) || '扫描失败';
          } finally {
            delete homeScanForced[id];
          }
        }
      } finally {
        if (orig && FM.fs.activeId !== orig) {
          try {
            await FM.fs.activate(orig);
            await enterLib({ deferRender: true });
          } catch (e) {}
        }
        if (locked) unlockNav();
        document.body.classList.remove('home-scanning');
        homeScanPromise = null;
      }
      return changed;
    })();
    homeScanPromise.then(function () {
      if (state.view === 'home' && !state.q) renderMain({ quiet: true });
    }, function () {
      if (state.view === 'home' && !state.q) renderMain({ quiet: true });
    });
    return homeScanPromise;
  }

  function homeSections(model, libId, allKinds) {
    const M = model || L;
    /* 首页只取音频专辑（影视统一走末尾入口卡）；分类页的「全部 / 未分类」仍要包含视频 */
    const all = M.allAlbums({ showHidden: state.showHidden }).filter(function (a) { return allKinds || !a.videoCount; });
    const cats = M.cats ? M.cats() : [];
    const out = [];
    const used = {};
    cats.forEach(function (c) {
      const list = all.filter(function (a) { return (a.cats || []).indexOf(c.id) >= 0; });
      if (!list.length) return;
      used[c.id] = true;
      out.push({ id: c.id, name: c.name, albums: list });
    });
    const rest = all.filter(function (a) {
      return !(a.cats || []).some(function (id) { return !!used[id]; });
    });
    if (!cats.length) {
      if (all.length) out.push({ id: '__all', name: '全部专辑', albums: all });
    } else if (rest.length) {
      const whole = !out.length;
      out.push({ id: whole ? '__all' : '__uncat', name: whole ? '全部专辑' : '未分类', albums: rest });
    }
    return { all: all, secs: out, libId: libId || '' };
  }

  function homeOrdered(sec, libId) {
    const len = sec.albums.length;
    if (!len) return [];
    const batch = homeBatch(len, homeSecRows(sec));
    const off = ((Number(HOME_SHUF[homeSecKey(sec.id, libId)]) || 0) % len + len) % len;
    const out = [];
    for (let i = 0; i < batch; i++) out.push(sec.albums[(off + i) % len]);
    return out;
  }
  function homeCardOpts(src) {
    /* 首页封面只保留封面 / 标题 / 播放：不显示来源库角标与收藏标记；libId 仍保留，跨库点击照常切库 */
    return {
      hideLib: true,
      hideFav: true,
      libName: (src && src.libName) || '',
      libId: (src && src.foreign) ? src.libId : ''
    };
  }
  function homeAlbumsHtml(sec, src) {
    const o = homeCardOpts(src);
    return homeOrdered(sec, src && src.libId).map(function (a) { return albumCard(a, o); }).join('');
  }
  function homeQuickHtml() {
    return '<section class="home-quick" aria-label="快捷入口">' + HOME_QUICK.map(function (q) {
      return '<button type="button" class="home-quick-item" data-act="quick" data-quick="' + q.key + '">' +
        '<span class="home-quick-ic"><img src="' + q.img + '" alt="" draggable="false"></span>' +
        '<span class="home-quick-label">' + esc(q.label) + '</span></button>';
    }).join('') + '</section>';
  }

  /* 人气电台：固定这 6 个中央台（顺序按截图），台名/台标/当前节目取云听中央台列表。
     列表是 meta 数据不带线路，点进播放页时传 fresh 重取带时效的直播地址。 */
  const HOME_RADIO_IDS = ['639', '640', '641', '653', '692', '654'];
  function homeRadioSkelHtml() {
    let html = '';
    for (let i = 0; i < HOME_RADIO_IDS.length; i++) {
      html += '<div class="home-radio-item home-radio-skel" aria-hidden="true">' +
        '<span class="home-radio-logo"><span class="radio-skel-block home-radio-skel-logo"></span></span>' +
        '<span class="home-radio-txt">' +
          '<span class="radio-skel-block home-radio-skel-name"></span>' +
          '<span class="radio-skel-block home-radio-skel-sub"></span>' +
        '</span>' +
      '</div>';
    }
    return html;
  }
  function homeRadioItemHtml(st, i) {
    return '<button type="button" class="home-radio-item" data-i="' + i + '">' +
      '<span class="home-radio-logo">' +
        (st.image ? '<img loading="lazy" src="' + esc(st.image) + '" alt="">' : icon('radio')) +
      '</span>' +
      '<span class="home-radio-txt">' +
        '<span class="home-radio-name">' + esc(st.title) + '</span>' +
        '<span class="home-radio-sub">' + esc(radioSubText(st)) + '</span>' +
      '</span>' +
    '</button>';
  }
  function homeRadioHtml() {
    return '<section class="home-radio" aria-label="人气电台">' +
      '<header class="home-sec-head">' +
        '<h2 class="home-sec-title">人气电台</h2>' +
        '<button type="button" class="home-sec-more" data-act="home-radio-more" aria-label="查看全部中央台">更多' + icon('chevron') + '</button>' +
      '</header>' +
      '<div class="home-radio-grid">' + homeRadioSkelHtml() + '</div>' +
    '</section>';
  }
  async function loadHomeRadio(wrap) {
    const sec = wrap.querySelector('.home-radio');
    const grid = sec && sec.querySelector('.home-radio-grid');
    if (!grid) return;
    let all;
    try { all = await FM.ytradio.stations({ meta: true }); }
    catch (e) {
      if (wrap.isConnected && sec.isConnected) sec.remove();
      return;
    }
    if (!wrap.isConnected) return;
    const byId = {};
    (all || []).forEach(function (st) { if (st && st.id) byId[String(st.id)] = st; });
    const list = HOME_RADIO_IDS.map(function (id) { return byId[id]; }).filter(function (st) { return !!st; });
    if (!list.length) { sec.remove(); return; }
    grid.innerHTML = list.map(homeRadioItemHtml).join('');
    grid.onclick = function (e) {
      const item = e.target.closest('.home-radio-item');
      if (!item) return;
      const st = list[Number(item.dataset.i)];
      if (!st) return;
      RP.openStation(st, { autoplay: true, fresh: true });
    };
  }
  function homeSkelHtml(title, rows) {
    let cards = '';
    const n = homeCols() * (rows || 1);
    for (let i = 0; i < n; i++) {
      cards += '<div class="home-skel-card" aria-hidden="true">' +
        '<span class="radio-skel-block home-skel-cover"></span>' +
        '<span class="radio-skel-block home-skel-name"></span></div>';
    }
    const lead = title
      ? '<h2 class="home-sec-title">' + esc(title) + '</h2>' +
        '<span class="radio-skel-block home-skel-sub"></span>' +
        '<span class="radio-skel-block home-skel-btn"></span>'
      : '<span class="radio-skel-block home-skel-title"></span>' +
        '<span class="radio-skel-block home-skel-btn"></span>';
    return '<section class="home-sec home-skel" aria-hidden="true">' +
      '<header class="home-sec-head"><div class="home-sec-lead">' + lead + '</div>' +
        '<span class="radio-skel-block home-skel-btn home-skel-more"></span></header>' +
      '<div class="home-sec-grid">' + cards + '</div></section>';
  }
  function homeNoticeHtml(text, libId, act, label) {
    return '<div class="home-notice"><span>' + esc(text) + '</span>' +
      (act ? '<button type="button" class="chip home-notice-btn" data-act="' + act + '" data-lib="' + esc(libId || '') + '">' + esc(label) + '</button>' : '') +
      '</div>';
  }
  function homeMovieSection(inner) {
    return '<section class="home-sec home-movie-sec">' +
      '<header class="home-sec-head"><div class="home-sec-lead">' +
        '<h2 class="home-sec-title">影视</h2></div></header>' + inner + '</section>';
  }
  function homeVideoSec(src) {
    if (!src || !src.model) return null;
    const vids = src.model.allAlbums({ showHidden: state.showHidden }).filter(function (a) { return a.videoCount > 0; });
    if (!vids.length) return null;
    return {
      id: '__video', name: '影视',
      moreLabel: '查看全部',
      albums: vids
    };
  }
  function homeAudioHtml(src) {
    if (!src.libId) return homeNoticeHtml('还没有可用的有声书库');
    if (src.missing) return homeNoticeHtml('「' + src.libName + '」当前不可用');
    if (homeScanFailedNow(src)) return homeNoticeHtml('「' + src.libName + '」扫描失败', src.libId, 'home-retry', '重试');
    if (homeScanPendingNow(src)) return homeSkelHtml();
    if (homeNeedsScan(src) && !homeScanTried[src.libId]) return homeNoticeHtml('「' + src.libName + '」在本机还没有索引', src.libId, 'home-scan', '切换并扫描');
    if (!src.model) return homeNoticeHtml('「' + src.libName + '」里还没有有声书');
    const info = homeSections(src.model, src.libId);
    if (!info.secs.length) {
      let hidden = 0;
      (src.model.albums ? src.model.albums() : []).forEach(function (a) { if (a.hidden) hidden++; });
      return homeNoticeHtml(hidden && !state.showHidden
        ? '「' + src.libName + '」的专辑都已隐藏，点上方按钮显示'
        : '「' + src.libName + '」里还没有有声书');
    }
    return info.secs.map(function (sec) { return homeSecHtml(sec, src); }).join('');
  }
  function homeMovieHtml(src) {
    if (!src.libId) return homeMovieSection(homeNoticeHtml('还没有可用的影视库'));
    if (src.missing) return homeMovieSection(homeNoticeHtml('「' + src.libName + '」当前不可用'));
    if (homeScanFailedNow(src)) return homeMovieSection(homeNoticeHtml('「' + src.libName + '」扫描失败', src.libId, 'home-retry', '重试'));
    if (homeScanPendingNow(src)) return homeSkelHtml('影视', 2);
    if (homeNeedsScan(src) && !homeScanTried[src.libId]) return homeMovieSection(homeNoticeHtml('「' + src.libName + '」在本机还没有索引', src.libId, 'home-scan', '切换并扫描'));
    if (!src.model) return homeMovieSection(homeNoticeHtml('「' + src.libName + '」里还没有影视'));
    const sec = homeVideoSec(src);
    if (!sec) return homeMovieSection(homeNoticeHtml('「' + src.libName + '」里还没有影视'));
    return homeSecHtml(sec, src);
  }
  function homeSecHtml(sec, src) {
    const sub = sec.sub ? '<span class="home-sec-sub" title="' + esc(sec.sub) + '">' + esc(sec.sub) + '</span>' : '';
    const moreLabel = sec.moreLabel || '更多';
    return '<section class="home-sec" data-sec="' + esc(sec.id) + '" data-src-lib="' + esc(src.libId) + '">' +
      '<header class="home-sec-head">' +
        '<div class="home-sec-lead">' +
          '<h2 class="home-sec-title">' + esc(sec.name) + '</h2>' + sub +
          '<button type="button" class="home-sec-refresh" data-act="home-shuffle" data-sec="' + esc(sec.id) + '" data-lib="' + esc(src.libId) + '" title="换一批专辑">' +
            icon('refresh') + '<span>换一换</span></button>' +
        '</div>' +
        '<button type="button" class="home-sec-more" data-act="home-more" data-id="' + esc(sec.id) + '" data-lib="' + esc(src.libId) + '" aria-label="查看' + esc(sec.name) + '全部专辑">' + esc(moreLabel) + icon('chevron') + '</button>' +
      '</header>' +
      '<div class="home-sec-grid">' + homeAlbumsHtml(sec, src) + '</div>' +
    '</section>';
  }

  /* 「换一换」只重建这一块的网格，页面滚动位置不动 */
  function shuffleHomeSection(btn) {
    const secId = btn.dataset.sec;
    const libId = btn.dataset.lib || '';
    const src = homeSource(secId === '__video' ? 'video' : 'audiobook');
    if (!src.model || (libId && src.libId !== libId)) return;
    const sec = secId === '__video'
      ? homeVideoSec(src)
      : homeSections(src.model, src.libId).secs.filter(function (s) { return s.id === secId; })[0];
    if (!sec) return;
    const len = sec.albums.length;
    if (!len) return;
    const batch = homeBatch(len, homeSecRows(sec));
    const step = len > batch ? batch : 1;
    const key = homeSecKey(secId, src.libId);
    HOME_SHUF[key] = ((Number(HOME_SHUF[key]) || 0) + step) % len;
    const secEl = btn.closest('.home-sec');
    const grid = secEl && secEl.querySelector('.home-sec-grid');
    if (!grid) return;
    grid.innerHTML = homeAlbumsHtml(sec, src);
    grid.classList.remove('home-swap');
    void grid.offsetWidth;
    grid.classList.add('home-swap');
    observeCards(grid, true);
    applyPlayingState(grid);
    const ic = btn.querySelector('.i');
    if (ic) { ic.style.animation = 'none'; void ic.offsetWidth; ic.style.animation = 'homeSpin .46s var(--ease)'; }
  }

  function viewHome() {
    const audio = homeSource('audiobook');
    const video = homeSource('video');
    const hiddenN = homeHiddenCount([audio, video]);
    const cols = homeCols();
    homeColsNow = cols;
    const wrap = U.el('div', { class: 'home-page' });
    wrap.style.setProperty('--home-cols', String(cols));
    const hiddenChip = hiddenN
      ? '<button type="button" class="chip home-hidden-chip' + (state.showHidden ? ' on' : '') + '" data-act="toggle-hidden" title="' +
        (state.showHidden ? '收起已隐藏的专辑' : '显示 ' + hiddenN + ' 个已隐藏专辑') + '">' +
        icon('eye-off') + '<span>已隐藏 <b>' + hiddenN + '</b>' + (state.showHidden ? ' · 显示中' : '') + '</span></button>'
      : '';
    wrap.innerHTML = homeQuickHtml() + homeRadioHtml() +
      '<div class="home-body">' +
        (hiddenChip ? '<div class="home-hidden-row">' + hiddenChip + '</div>' : '') +
        homeAudioHtml(audio) +
        homeMovieHtml(video) +
      '</div>';
    loadHomeRadio(wrap);
    if ((homeShouldAutoScan(audio) || homeShouldAutoScan(video)) && homeCanAutoScan()) {
      setTimeout(function () { ensureHomeSources(); }, 0);
    }
    return wrap;
  }

  /* ── 热听榜单：按专辑累计收听时长排序 ──────────────────────
     首页快捷入口点进来；数据复用收听统计的专辑榜，默认全库，可切当前库。
     别的库的专辑从本地索引缓存还原封面 / 标题，点击会先切库再进专辑。 */
  function hotNormRoot(s) { return String(s || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase(); }
  function hotForeignAlbum(libId, albumId) {
    if (!libId || !FM.db || !FM.lib || !FM.lib.indexAlbums) return null;
    try {
      const idx = FM.db.index(libId);
      if (!idx) return null;
      const list = FM.lib.indexAlbums(idx) || [];
      for (let i = 0; i < list.length; i++) if (list[i] && list[i].id === albumId) return list[i];
    } catch (e) {}
    return null;
  }
  function hotRowInfo(r) {
    const active = FM.fs.activeId || '';
    const libs = FM.fs.libs() || [];
    let libId = r.libId || '';
    if (!libId && r.libRoot && FM.lib.rootKey) {
      const root = hotNormRoot(r.libRoot);
      const hit = libs.filter(function (l) { return hotNormRoot(l.path) === root; })[0];
      if (hit) libId = hit.id;
    }
    const here = hotNormRoot(FM.lib.rootKey || '');
    const same = libId ? libId === active : (!r.libRoot || !here || hotNormRoot(r.libRoot) === here);
    let a = same ? L.album(r.albumId) : null;
    let foreign = null;
    if (!a && libId && !same) { foreign = hotForeignAlbum(libId, r.albumId); a = foreign; }
    const lib = libs.filter(function (l) { return l.id === libId; })[0] || null;
    const title = (a && a.title) || r.title || '未命名专辑';
    let cover = a && a.cover;
    if (!cover && foreign && FM.covers) cover = FM.covers.forAlbum(foreign, libId);
    const bits = [];
    if (same && a && a.cats && a.cats.length) {
      const c = L.cats().filter(function (x) { return x.id === a.cats[0]; })[0];
      if (c) bits.push(c.name);
    }
    if (a && a.count) bits.push(a.count + ' 集');
    if (!same && lib) bits.push(lib.name || '其他资源库');
    return { libId: libId, same: same, album: a, title: title, cover: cover, bits: bits, canOpen: !!a && (same || !!libId) };
  }
  function viewHot() {
    const wrap = U.el('div', { class: 'hot-page' });
    wrap.innerHTML =
      '<div class="view-head hot-head"><div>' +
        '<div class="page-title">热听榜单<span class="accent"> · </span><span class="hot-title-sub">专辑</span></div>' +
        '<div class="page-sub">按累计收听时长排序，看看大家最近都在听什么</div></div>' +
        '<div class="seg seg-sm hot-seg">' +
          '<button class="seg-btn active" data-scope="cur">当前库</button>' +
          '<button class="seg-btn" data-scope="all">全库</button>' +
        '</div>' +
      '</div>' +
      '<section class="stats-top hot-board">' +
        '<div class="top-list" data-hot-list><div class="top-empty">正在加载榜单…</div></div>' +
        '<div class="top-foot">只统计历史累计收听时长；点击条目可直接进入专辑。</div>' +
      '</section>';
    const listEl = wrap.querySelector('[data-hot-list]');
    /* 默认看当前库：别的库未进过时本地没有索引，全库里的跨库条目会缺标题/封面；
       全库仍可切，缓存过的库会正常补全。 */
    let scope = 'cur';
    let seq = 0;

    function paint(rows) {
      if (!rows.length) {
        listEl.innerHTML = '<div class="top-empty">' + (scope === 'cur' ? '当前资源库还没有专辑收听记录' : '还没有专辑收听数据，听过的专辑会出现在这里') + '</div>';
        return;
      }
      const peak = Math.max.apply(null, rows.map(function (r) { return r.secs; }).concat([1]));
      listEl.innerHTML = rows.map(function (r, i) {
        const info = hotRowInfo(r);
        const initial = U.initials(info.title, true);
        const seed = (info.album && Number(info.album.seed)) || U.hash(r.albumId);
        const art = info.cover
          ? '<img class="cover-img" loading="lazy" decoding="async" src="' + esc(info.cover) + '" alt="">'
          : '<span class="top-rings"><i></i><i></i><i></i></span>' +
            '<span class="top-char' + (initial.length > 2 ? ' word' : '') + '">' + esc(initial) + '</span>';
        const pct = Math.max(2, Math.round((r.secs / peak) * 100));
        return '<div class="top-row' + (i === 0 ? ' lead' : '') + '" data-id="' + esc(r.albumId) + '"' +
          (info.canOpen ? ' data-open="1"' : '') + (info.libId ? ' data-lib="' + esc(info.libId) + '"' : '') + '>' +
          '<span class="top-rank r' + (i + 1) + '">' + (i + 1) + '</span>' +
          '<span class="top-cover" style="' + U.coverVars(seed) + '">' + art + '</span>' +
          '<span class="top-meta"><span class="top-name" title="' + esc(info.title) + '">' + esc(info.title) + '</span>' +
            (info.bits.length ? '<span class="top-desc">' + esc(info.bits.join(' · ')) + '</span>' : '') + '</span>' +
          '<b class="top-val">' + esc(FM.stats.fmt(r.secs)) + '</b>' +
          '<i class="top-bar" style="width:' + pct + '%"></i>' +
        '</div>';
      }).join('');
      listEl.classList.remove('fade-in');
      void listEl.offsetWidth;
      listEl.classList.add('fade-in');
    }

    function load() {
      const cur = scope;
      const my = ++seq;
      listEl.innerHTML = '<div class="top-empty">正在加载榜单…</div>';
      Promise.resolve()
        .then(function () { return FM.stats.flush(); })
        .then(function () { return FM.stats.albumTop(cur === 'cur' ? (FM.fs.activeId || null) : null, 30); })
        .then(function (res) {
          if (!wrap.isConnected || my !== seq) return;
          if (!res || res.ok === false) { listEl.innerHTML = '<div class="top-empty top-fail">榜单暂时加载不出来，稍后再试</div>'; return; }
          const rows = res.rows || [];
          paint(rows);
          /* 跨库条目第一次只有首字渐变：索引缓存读到后补一次封面重绘 */
          if (cur === 'all' && FM.covers && FM.covers.ensureLib) {
            const ids = {};
            rows.forEach(function (r) { if (r.libId && r.libId !== FM.fs.activeId) ids[r.libId] = 1; });
            const keys = Object.keys(ids);
            if (keys.length) {
              Promise.all(keys.map(function (id) { return FM.covers.ensureLib(id); })).then(function (rs) {
                if (rs.indexOf(true) < 0 || !wrap.isConnected || my !== seq) return;
                paint(rows);
              }).catch(function () {});
            }
          }
        })
        .catch(function () {
          if (!wrap.isConnected || my !== seq) return;
          listEl.innerHTML = '<div class="top-empty top-fail">榜单暂时加载不出来，稍后再试</div>';
        });
    }

    wrap.querySelectorAll('.hot-seg .seg-btn').forEach(function (b) {
      b.onclick = function () {
        if (b.dataset.scope === scope) return;
        scope = b.dataset.scope;
        wrap.querySelectorAll('.hot-seg .seg-btn').forEach(function (x) { x.classList.toggle('active', x.dataset.scope === scope); });
        load();
      };
    });
    listEl.addEventListener('click', function (e) {
      const row = e.target.closest('.top-row[data-open="1"]');
      if (!row) return;
      const id = row.dataset.id;
      if (row.dataset.lib && row.dataset.lib !== FM.fs.activeId) openAlbumIn(row.dataset.lib, id);
      else go('#/album/' + id);
    });
    load();
    return wrap;
  }

  /* ── 「我的」：独立页 ──
     整页只在 #/me 生效（body.me-route 隐藏原侧栏 / 顶栏，底部沿用全局播放条与底部五栏），
     结构：左上角设置按钮 + 账户卡（累计收听时长）、标签页（历史 / 关注 / 下载 / 收藏）、
     底部迷你播放条与广播等顶层视图一致。设置项与顶栏设置菜单共用 settingsGroups()。 */

  /* 有声书来源开关（喜马拉雅 / 云听）：站点级设置，默认都开启，仅管理员可改
     （桌面本地单机固定视为管理员；服务端 = 管理员 + 非免密，与字幕源同一道闸门）。
     缓存最近一次读取结果供设置页开关行同步渲染，保存后通知 xmly-ui 即时刷新。 */
  const abSrc = { loaded: false, loading: null, xmly: true, yting: true };
  function canConfigAbSources() {
    if (!FM.xmly || typeof FM.xmly.sources !== 'function' || typeof FM.xmly.setSources !== 'function') return false;
    if (FM.fs.desktop && !FM.fs.remote) return true;
    return !!(FM.fs.serverReached && FM.fs.isAdmin && !FM.fs.noAuth);
  }
  function paintAbSourceRows() {
    if (typeof document === 'undefined' || !document.querySelectorAll) return;
    const rows = document.querySelectorAll('.mp-settings button.mp-row[data-ab-src]');
    Array.prototype.forEach.call(rows, function (b) {
      const on = b.getAttribute('data-ab-src') === 'xmly' ? abSrc.xmly : abSrc.yting;
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      const sw = b.querySelector('.mp-switch');
      if (sw) sw.classList.toggle('on', on);
    });
    const items = document.querySelectorAll('.menu-pop button.menu-item-toggle[data-ab-src]');
    Array.prototype.forEach.call(items, function (b) {
      const on = b.getAttribute('data-ab-src') === 'xmly' ? abSrc.xmly : abSrc.yting;
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      const tail = b.querySelector('.menu-tail');
      if (tail) tail.textContent = on ? '开启' : '关闭';
    });
  }
  function loadAbSources(force) {
    if (!FM.xmly || typeof FM.xmly.sources !== 'function') return Promise.resolve(null);
    if (abSrc.loaded && !force) return Promise.resolve({ xmly: abSrc.xmly, yting: abSrc.yting });
    if (abSrc.loading && !force) return abSrc.loading;
    const p = FM.xmly.sources().then(function (r) {
      if (abSrc.loading === p) abSrc.loading = null;
      if (r && typeof r === 'object') {
        abSrc.xmly = r.xmly !== false;
        abSrc.yting = r.yting !== false;
        abSrc.loaded = true;
      }
      paintAbSourceRows();
      return { xmly: abSrc.xmly, yting: abSrc.yting };
    }, function () {
      if (abSrc.loading === p) abSrc.loading = null;
      return null;
    });
    abSrc.loading = p;
    return p;
  }
  function setAbSource(kind, on) {
    const key = kind === 'xmly' ? 'xmly' : 'yting';
    const label = key === 'xmly' ? '喜马拉雅' : '云听';
    const prev = abSrc[key];
    abSrc[key] = !!on;
    paintAbSourceRows();
    const patch = {};
    patch[key] = !!on;
    return FM.xmly.setSources(patch).then(function (r) {
      if (r && typeof r === 'object') {
        abSrc.xmly = r.xmly !== false;
        abSrc.yting = r.yting !== false;
        abSrc.loaded = true;
      }
      paintAbSourceRows();
      try { if (FM.xmlyUI && typeof FM.xmlyUI.refreshSources === 'function') FM.xmlyUI.refreshSources(); } catch (e) {}
      toast(label + (on ? '已开启' : '已关闭'), 'ok');
    }, function (e) {
      abSrc[key] = prev;
      paintAbSourceRows();
      toast((e && e.message) || '保存失败，请稍后重试', 'warn');
    });
  }

  /* 设置项唯一数据源：桌面设置抽屉与安卓「我的」设置页共用，权限 / 显隐口径只写一处 */
  function settingsGroups() {
    /* 外观是每个人自己的显示偏好，不跟管理员权限绑定；旧 APK 壳没有原生桥时不显示入口 */
    const general = [];
    if (FM.android && FM.android.canAppearance) {
      general.push({
        key: 'appearance', label: '外观设置', icon: 'settings',
        onClick: function () { FM.android.openAppearance(); }
      });
    }
    const resource = [];
    if (canManageLib()) {
      resource.push({ key: 'libs', label: '资源库设置', icon: 'library', sub: '添加 / 重命名 / 重新定位 / 移除', onClick: openLibDrawer });
    }
    if (canManageUsers()) {
      resource.push({ key: 'users', label: '用户管理', icon: 'users', sub: '服务端多用户', onClick: openUserDrawer });
    }
    /* 目录结构只在桌面端改（canEditGroup 判定），dirModeItems 自带分组标题 */
    const curLib = FM.fs.active();
    if (curLib && canEditGroup()) {
      dirModeItems(curLib, function () { renderAll({ quiet: true }); }).forEach(function (it) {
        if (it.head) {
          resource.push({ head: it.head });
        } else {
          resource.push({
            key: 'dirMode', label: it.label, icon: it.icon || 'folder', sub: it.sub || '',
            right: it.right === 'check' ? 'check' : '', onClick: it.onClick
          });
        }
      });
    }
    /* 服务器设置属于主机级配置，只有管理员可见；外观（浅色 / 深色主题）在安卓壳里切换 */
    if (canManageLib()) {
      if (FM.fs.desktop) {
        resource.push({
          key: 'remote', label: FM.fs.remote ? '远程服务器设置' : '连接远程服务器',
          icon: 'server', onClick: openRemoteDialog
        });
      } else if (FM.android) {
        resource.push({ key: 'server', label: '服务器设置', icon: 'server', onClick: function () { FM.android.openSettings(); } });
      }
    }
    /* 字幕源和 Alist 配置同一道闸门：服务端管理员 + 非免密。手机 / 网页都能配 */
    if (canConfigAlist()) {
      resource.push({ key: 'subs', label: '字幕源设置', icon: 'settings', onClick: openSubsConfigDialog });
    }

    const maintenance = [
      { key: 'storage', label: '存储管理', icon: 'broom', sub: '索引 / 封面 / 下载数据', onClick: openStorageManager }
    ];
    if (FM.android && FM.android.native) {
      maintenance.push({
        key: 'update', label: '软件更新', icon: 'update', cls: 'upd-item', rightText: updMenuTail(),
        updTail: true, onClick: onUpdateMenu
      });
    }

    const ver = appVersion();
    const other = [
      /* 收听统计是整页视图，在「我的」页归入「我的内容」，顶栏菜单里仍保留入口 */
      { key: 'stats', label: '收听统计', icon: 'chart', onClick: function () { go('#/stats'); } },
      { key: 'about', label: '关于', icon: 'headphones', rightText: ver ? 'v' + ver : '', onClick: openAbout }
    ];
    /* 退出登录：安卓壳走原生桥（清会话回登录页），浏览器直连走服务端登出。
       单独成组，方便「我的」设置页把它渲染成底部红色整行，顶栏菜单仍按普通项展示 */
    const session = [];
    if (FM.android || (!FM.fs.desktop && FM.fs.serverReached)) {
      session.push({
        key: 'logout', label: '退出登录', icon: 'logout', danger: true,
        onClick: function () {
          /* 旧 APK 没有 logout 桥：退回服务端登出，WebView 会显示登录页 */
          if (!(FM.android && FM.android.logout && FM.android.logout())) {
            location.href = '/__auth/logout';
          }
        }
      });
    }

    const music = [
      { key: 'online', label: '在线音乐设置', icon: 'music', sub: '网易云账号 / 播放音质', onClick: openOnlineSettings }
    ];
    /* 广播来源：云听默认开、喜马拉雅默认关（补全云听未收录的地市台，按需开启） */
    /* 在广播页从顶栏齿轮切了来源：就地重画当前列表；
       电台播放页（#/radio/<id>）不重挂载，免得打断正在播的电台 */
    const refreshRadioIfOpen = function () {
      if (state.view !== 'radio') return;
      const sub = String(state.radioId || '');
      if (sub && !/^(local|news|traffic|music|browse)$/.test(sub)) return;
      try { renderMain(); } catch (e) {}
    };
    const radio = [
      {
        key: 'srcYt', label: '云听', sub: '中央台 / 热播榜 / 地方台', toggle: true,
        checked: function () { return FM.ytradio.sourceOn('yt'); },
        setChecked: function (v) { FM.ytradio.setSource('yt', v); refreshRadioIfOpen(); }
      },
      {
        key: 'srcXm', label: '喜马拉雅', sub: '补全云听未收录的地市台', toggle: true,
        checked: function () { return FM.ytradio.sourceOn('xm'); },
        setChecked: function (v) { FM.ytradio.setSource('xm', v); refreshRadioIfOpen(); }
      }
    ];
    /* 有声书来源：站点级开关（默认都开），仅管理员可见可改 */
    const bookSources = [];
    if (canConfigAbSources()) {
      loadAbSources(true);
      bookSources.push(
        {
          key: 'abSrcXm', abSrc: 'xmly', label: '喜马拉雅', sub: '免费内容 · 在线有声书', toggle: true,
          checked: function () { return abSrc.xmly; },
          setChecked: function (v) { setAbSource('xmly', v); }
        },
        {
          key: 'abSrcYt', abSrc: 'yting', label: '云听', sub: '点播专辑 · 精选 / 分类', toggle: true,
          checked: function () { return abSrc.yting; },
          setChecked: function (v) { setAbSource('yting', v); }
        }
      );
    }
    return [
      { id: 'general', title: '通用', items: general },
      { id: 'music', title: '音乐', items: music },
      { id: 'radio', title: '广播来源', items: radio },
      { id: 'booksrc', title: '有声书来源', items: bookSources },
      { id: 'resource', title: '资源管理', items: resource },
      { id: 'maintenance', title: '维护', items: maintenance },
      { id: 'other', title: '关于', items: other },
      { id: 'session', title: '', items: session }
    ].filter(function (g) { return g.items.length; });
  }

  /* ── 设置页分组（「我的」/ 安卓的设置页与桌面设置抽屉共用）：settingsGroups() 是唯一数据源，
       这里按 iOS 分组卡片重排 ── */
  const SET_ROW_LOOK = {
    appearance: { icon: 'moon', tone: 'purple' },
    online: { icon: 'music', tone: 'pink' },
    srcYt: { icon: 'radio', tone: 'orange' },
    srcXm: { icon: 'headphones', tone: 'red' },
    abSrcXm: { icon: 'headphones', tone: 'red' },
    abSrcYt: { icon: 'radio', tone: 'orange' },
    libs: { icon: 'library', tone: 'blue' },
    remote: { icon: 'server', tone: 'teal' },
    server: { icon: 'server', tone: 'teal' },
    subs: { icon: 'video', tone: 'indigo' },
    users: { icon: 'users', tone: 'indigo' },
    storage: { icon: 'broom', tone: 'orange' },
    update: { icon: 'update', tone: 'green' },
    stats: { icon: 'chart', tone: 'blue' },
    about: { icon: 'headphones', tone: 'gray' }
  };
  function settingsRowLook(it) {
    if (it.key === 'dirMode') return { icon: it.icon || 'folder', tone: 'gray' };
    return SET_ROW_LOOK[it.key] || { icon: it.icon || 'settings', tone: 'gray' };
  }
  function settingsPageSections() {
    const groups = settingsGroups();
    const itemsOf = function (id) {
      const g = groups.filter(function (x) { return x.id === id; })[0];
      return g ? g.items : [];
    };
    const used = [];
    const mark = function (arr) {
      (arr || []).forEach(function (it) { if (it) used.push(it); });
      return arr || [];
    };
    const general = mark(itemsOf('general'));
    const music = mark(itemsOf('music'));
    const radio = mark(itemsOf('radio'));
    const bookSources = mark(itemsOf('booksrc'));
    const maintenance = mark(itemsOf('maintenance'));
    const other = mark(itemsOf('other'));
    const session = mark(itemsOf('session'));
    const resourceAll = itemsOf('resource');

    /* 从「资源管理」里拆出来的项：字幕源进内容与来源 · 影视，用户管理与服务器设置进系统管理 */
    const takeByKey = function (list, key) {
      const out = list.filter(function (it) { return !it.head && it.key === key; });
      mark(out);
      return out;
    };
    const subsRows = takeByKey(resourceAll, 'subs');
    const usersRows = takeByKey(resourceAll, 'users');
    const serverRows = resourceAll.filter(function (it) {
      return !it.head && (it.key === 'remote' || it.key === 'server');
    });
    mark(serverRows);

    /* 内容与来源：子标题固定顺序 有声书 → 广播 → 音乐 → 影视，空子标题整段不渲染 */
    const contentRows = [];
    [
      { title: '有声书', items: bookSources },
      { title: '广播', items: radio },
      { title: '音乐', items: music },
      { title: '影视', items: subsRows }
    ].forEach(function (sg) {
      if (!sg.items || !sg.items.length) return;
      contentRows.push({ subhead: sg.title });
      sg.items.forEach(function (it) { contentRows.push(it); });
    });

    /* 资源管理：安卓端不显示资源库设置与目录结构（仍保留服务器设置） */
    const resourceRows = [];
    resourceAll.forEach(function (it) {
      if (used.indexOf(it) >= 0) return;
      used.push(it);
      if (it.head) {
        if (!FM.android) resourceRows.push({ subhead: it.head });
        return;
      }
      if (FM.android && (it.key === 'libs' || it.key === 'dirMode')) return;
      resourceRows.push(it);
    });
    /* 兜底：未归类的新增设置项追加到资源管理，避免以后漏显 */
    groups.forEach(function (g) {
      g.items.forEach(function (it) {
        if (used.indexOf(it) >= 0) return;
        used.push(it);
        if (it.head) resourceRows.push({ subhead: it.head });
        else resourceRows.push(it);
      });
    });

    /* 系统管理：服务器设置 / 连接远程服务器（仅管理员）、用户管理、存储管理、软件更新 */
    const systemRows = serverRows.concat(usersRows).concat(maintenance);

    return [
      { id: 'general', title: '通用', items: general },
      { id: 'content', title: '内容与来源', items: contentRows },
      { id: 'resource', title: '资源管理', items: resourceRows },
      { id: 'system', title: '系统管理', items: systemRows },
      { id: 'about', title: '关于', items: other },
      { id: 'session', title: '', items: session }
    ].filter(function (s) { return s.items.length; });
  }

  function settingsRow(it) {
    const look = settingsRowLook(it);
    const ico = '<span class="mp-row-ico tone-' + look.tone + '" aria-hidden="true">' + icon(look.icon) + '</span>';
    /* 开关行：点整行切换，右侧画一个滑动开关 */
    if (it.toggle) {
      const b = U.el('button', { class: 'mp-row', type: 'button', role: 'switch' });
      if (it.key) b.setAttribute('data-key', it.key);
      if (it.abSrc) b.setAttribute('data-ab-src', it.abSrc);
      b.innerHTML = ico + '<span class="mp-row-txt"><b>' + esc(it.label) + '</b>' + (it.sub ? '<small>' + esc(it.sub) + '</small>' : '') + '</span>';
      const sw = U.el('span', { class: 'mp-switch' });
      b.appendChild(sw);
      const paint = function () {
        const on = !!it.checked();
        b.setAttribute('aria-checked', on ? 'true' : 'false');
        sw.classList.toggle('on', on);
      };
      b.addEventListener('click', function () {
        const next = !it.checked();
        if (typeof it.setChecked === 'function') it.setChecked(next);
        paint();
      });
      paint();
      return b;
    }
    const b = U.el('button', { class: 'mp-row' + (it.danger ? ' danger' : ''), type: 'button' });
    const isChoice = it.key === 'dirMode';
    let right = '';
    if (it.right === 'check') {
      right = '<span class="mp-row-check" aria-hidden="true">' + icon('check') + '</span>';
    } else if (!isChoice) {
      if (it.rightText != null || it.updTail) {
        right += '<span class="mp-row-tail"' + (it.updTail ? ' data-upd-tail' : '') + '>' + esc(it.rightText || '') + '</span>';
      }
      right += '<span class="mp-row-arrow" aria-hidden="true">' + icon('chevron') + '</span>';
    }
    if (isChoice) {
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', it.right === 'check' ? 'true' : 'false');
    }
    b.innerHTML = ico + '<span class="mp-row-txt"><b>' + esc(it.label) + '</b>' + (it.sub ? '<small>' + esc(it.sub) + '</small>' : '') + '</span>' + right;
    b.addEventListener('click', function () { if (typeof it.onClick === 'function') it.onClick(); });
    return b;
  }

  /* 设置页内容：手机 / 安卓的外壳设置页与桌面顶栏齿轮抽屉共用同一份 DOM 与样式 */
  function buildSettingsPage(runSetting) {
    const body = U.el('div', { class: 'mp-settings' });
    const afterClose = function (it) {
      return Object.assign({}, it, { onClick: function () { runSetting(it); } });
    };
    settingsPageSections().forEach(function (sec) {
      const secEl = U.el('section', { class: 'mp-sec' + (sec.id === 'session' ? ' mp-sec-session' : '') });
      if (sec.title) {
        secEl.setAttribute('aria-label', sec.title);
        secEl.appendChild(U.el('h2', { class: 'mp-sec-title', text: sec.title }));
      }
      const card = U.el('div', { class: 'mp-card' });
      sec.items.forEach(function (it) {
        if (sec.id === 'session') {
          const b = U.el('button', { class: 'mp-logout', type: 'button', text: it.label });
          b.addEventListener('click', function () { runSetting(it); });
          card.appendChild(b);
          return;
        }
        if (it.subhead) {
          card.appendChild(U.el('div', { class: 'mp-subhead', text: it.subhead }));
          return;
        }
        card.appendChild(settingsRow(it.onClick ? afterClose(it) : it));
      });
      secEl.appendChild(card);
      body.appendChild(secEl);
    });
    return body;
  }

  /* 设置：安卓 / 手机「我的」页左上角齿轮打开的设置页（弹窗 / 全屏） */
  function openMeSettings() {
    let m = null;
    /* 点具体设置项前先收起设置页，后续弹窗 / 抽屉不再叠在它上面 */
    const runSetting = function (it) {
      if (m) { const cur = m; m = null; cur.close(); }
      if (typeof it.onClick === 'function') it.onClick();
    };
    const body = buildSettingsPage(runSetting);
    m = openModal({ title: '设置', body: body, cls: 'me-settings-modal', maskCls: 'me-settings-mask', actions: [] });
    /* 设置页左上角返回：换图标但仍是同一颗关闭按钮 */
    const backBtn = m.box.querySelector('.modal-head .icon-btn');
    if (backBtn) {
      backBtn.innerHTML = icon('chevron');
      backBtn.classList.add('me-settings-back');
      backBtn.setAttribute('aria-label', '返回');
      backBtn.title = '返回';
    }
    /* 与顶栏齿轮同一口径：打开时静默查一次更新，回来刷新「软件更新」右侧小字 */
    if (FM.android && FM.android.native && FM.android.canUpdate) {
      checkUpdate({}).then(updPaintMenu);
    }
    return m;
  }

  let meTab = 'history';

  function meStationMap() {
    const map = {};
    try {
      const all = FM.store.read('radio.known', {}) || {};
      Object.keys(all).forEach(function (k) { map[k] = all[k]; });
    } catch (e) {}
    (FM.ytradio.recent() || []).forEach(function (r) { if (r && r.id && !map[r.id]) map[r.id] = r; });
    return map;
  }
  function meInitial(title) {
    return String(title || '台').trim().slice(0, 2);
  }
  function meListenText(sec) {
    sec = Math.round(Number(sec) || 0);
    if (sec < 60) return sec > 0 ? sec + '秒' : '0分';
    return (FM.stats && FM.stats.fmt) ? FM.stats.fmt(sec) : (Math.floor(sec / 60) + '分');
  }
  function meTodayStr() {
    const d = new Date();
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }
  function meEmpty(iconName, title, text) {
    return '<div class="mp-empty"><span class="mp-empty-ic">' + icon(iconName) + '</span>' +
      '<b>' + esc(title) + '</b><p>' + esc(text) + '</p></div>';
  }

  function viewMe() {
    const wrap = U.el('div', { class: 'mp-page' });
    const lib = FM.fs.active();
    const role = FM.fs.isAdmin ? '管理员'
      : (FM.fs.desktop ? '本地用户' : (FM.fs.noAuth ? '免密用户' : '普通用户'));
    const name = FM.fs.desktop ? '本地用户' : role;
    const badge = lib ? lib.name : '未选择资源库';
    const tabs = [
      { key: 'history', label: '历史' },
      { key: 'follows', label: '关注' }
    ];
    tabs.push({ key: 'fav', label: '收藏' });
    if (canDownload()) tabs.push({ key: 'downloads', label: '下载' });
    if (!tabs.some(function (t) { return t.key === meTab; })) meTab = 'history';

    wrap.innerHTML =
      '<div class="mp-layout">' +
        '<aside class="mp-side">' +
          '<header class="mp-header">' +
            '<div class="mp-appbar">' +
              '<button type="button" class="mp-icon-btn" data-me="settings" aria-label="设置" title="设置">' + icon('settings') + '</button>' +
            '</div>' +
            '<button type="button" class="mp-profile" data-me="stats" title="收听统计">' +
              '<span class="mp-avatar">' + icon('users') + '</span>' +
              '<span class="mp-account-txt">' +
                '<span class="mp-account-name"><b>' + esc(name) + '</b><span class="mp-role" title="' + esc(badge) + '">' + esc(badge) + '</span></span>' +
                '<small class="mp-listen">' + icon('headphones') + '<span data-me-total>累计收听 --</span></small>' +
              '</span>' +
              '<span class="mp-row-arrow">' + icon('chevron') + '</span>' +
            '</button>' +
          '</header>' +
        '</aside>' +
        '<div class="mp-content">' +
          '<nav class="mp-tabs" role="tablist" aria-label="我的内容">' +
            tabs.map(function (t) {
              const on = t.key === meTab;
              return '<button type="button" class="mp-tab' + (on ? ' is-active' : '') + '" data-mtab="' + t.key + '"' +
                ' role="tab" aria-selected="' + (on ? 'true' : 'false') + '">' + esc(t.label) + '</button>';
            }).join('') +
          '</nav>' +
          '<main class="mp-body"><div class="mp-panel" data-mpanel role="tabpanel"></div></main>' +
        '</div>' +
      '</div>';

    const panelEl = wrap.querySelector('[data-mpanel]');
    let histForeignLibs = [];     /* 本次历史里出现的「别库」id，用于按需加载封面索引后补一次重绘 */
    let followsLoading = false;
    let followsTried = false;
    const followsResolved = {};
    let followsList = [];

    function mePad2(n) { return ('0' + n).slice(-2); }
    function meYmd(d) {
      return d.getFullYear() + '-' + mePad2(d.getMonth() + 1) + '-' + mePad2(d.getDate());
    }
    function meDateTime(ts) {
      const d = new Date(Number(ts) || 0);
      if (!(d.getTime() > 0)) return '';
      return meYmd(d) + ' ' + mePad2(d.getHours()) + ':' + mePad2(d.getMinutes());
    }
    function meDayKey(ts) {
      const d = new Date(Number(ts) || 0);
      return d.getTime() > 0 ? meYmd(d) : '0000-00-00';
    }
    function meDayLabel(key) {
      if (key === '0000-00-00') return '更早';
      const now = new Date();
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const yday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
      if (key === meYmd(today)) return '今天';
      if (key === meYmd(yday)) return '昨天';
      const a = key.split('-');
      const d = new Date(Number(a[0]), Number(a[1]) - 1, Number(a[2]));
      if (d.getFullYear() === now.getFullYear()) return (d.getMonth() + 1) + '月' + d.getDate() + '日';
      return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日';
    }
    function meRadioProgram(r) {
      let s = String((r && r.sub) || '').trim();
      s = s.replace(/^正在直播[：:]\s*/, '').trim();
      if (!s || s === '直播中' || s === '暂无节目单' || /^暂无节目单/.test(s)) return '暂无节目单';
      return s;
    }
    function meDelBtn(kind, id, off, lib) {
      const tip = off ? '正在播放，暂不能移除' : '删除播放记录';
      return '<button type="button" class="mh-del' + (off ? ' is-off' : '') + '" data-mh-del="' + kind + '" data-id="' + esc(String(id || '')) + '"' +
        (lib ? ' data-lib="' + esc(String(lib)) + '"' : '') +
        (off ? ' disabled aria-disabled="true"' : '') +
        ' title="' + tip + '" aria-label="' + tip + '">' + icon('trash') + '</button>';
    }
    function mhRadioRow(r) {
      const id = String(r && r.id || '');
      const title = (r && r.title) || '电台';
      const rawImg = String((r && r.image) || '');
      const src = /^(https?:|data:image\/)/i.test(rawImg) ? rawImg : '';
      const art = src
        ? '<img class="mh-img" loading="lazy" decoding="async" src="' + esc(src) + '" alt="">'
        : '<span class="mh-char' + (title.length > 2 ? ' word' : '') + '">' + esc(meInitial(title)) + '</span>';
      const time = meDateTime(r && r.t);
      const prog = meRadioProgram(r);
      const progLine = prog === '暂无节目单' ? prog : '收听节目《' + prog + '》';
      return '<div class="mh-row">' +
        '<button type="button" class="mh-main" data-mh-radio="' + esc(id) + '">' +
          '<span class="mh-thumb mh-radio-thumb"><span class="mh-badge">广播</span>' + art + '</span>' +
          '<span class="mh-meta">' +
            '<span class="mh-title" title="' + esc(title) + '">' + esc(title) + '</span>' +
            '<span class="mh-sub">' + esc(progLine) + '</span>' +
            '<span class="mh-line"><span class="mh-time">收听时间：' + esc(time || '—') + '</span></span>' +
          '</span>' +
        '</button>' +
        meDelBtn('radio', id) +
      '</div>';
    }
    /* 有声书 / 影视历史行：专辑名、节目名、时间进度 + 已听百分比。
       it.album / it.libId 由 meHistoryGroups 跨库还原带过来；别的库的曲目拿不到活动库内存专辑，
       用 libId 现查封面，点播放 / 删除时也靠它定位到那个库。 */
    function mhTrackRow(it) {
      const t = it.track, p = it.prog;
      const alb = it.album || L.album(t.albumId);
      const libId = it.libId || '';
      const foreign = !!(libId && libId !== L.libId);
      let cover = (alb && alb.cover) || '';
      if (!cover && foreign && alb && FM.covers && FM.covers.forAlbum) {
        try { cover = FM.covers.forAlbum(alb, libId) || ''; } catch (e) {}
      }
      const seedStyle = (alb && alb.seed != null) ? ' style="' + U.coverVars(alb.seed) + '"' : '';
      const mainTitle = (alb && alb.title) || t.title || '未知专辑';
      const subTitle = alb ? (t.title && t.title !== mainTitle ? t.title : '') : (t.kind === 'video' ? '视频' : '');
      const initial = U.initials(mainTitle, true);
      const isIco = !cover && t.kind === 'video' && !alb;
      const art = cover
        ? '<img class="mh-img" loading="lazy" decoding="async" src="' + esc(cover) + '" alt="">'
        : (isIco ? icon('video') : '<span class="mh-char' + (initial.length > 2 ? ' word' : '') + '">' + esc(initial) + '</span>');
      const dur = t.duration || (p && p.d) || 0;
      const rawPos = Number(p && p.p) || 0;
      const pos = dur > 0 ? Math.max(0, Math.min(rawPos, dur)) : Math.max(0, rawPos);
      const done = !!(p && p.done);
      const pct = done ? 100 : (dur > 0 ? Math.min(100, Math.round(pos / dur * 100)) : 0);
      const timeTxt = dur > 0 ? fmtT(done ? dur : pos) + '/' + fmtT(dur) : (pos > 0 ? fmtT(pos) : '');
      const pctTxt = done ? '已听完' : (pct > 0 ? '已听' + pct + '%' : '');
      /* 正在播放的这一集不给删：播放器每几秒会把进度写回来，删了也会马上复活 */
      const isCur = !!(P.current && P.current.id === t.id);
      return '<div class="mh-row">' +
        '<button type="button" class="mh-main" data-mh-track="' + esc(String(t.id)) + '"' + (alb ? '' : ' data-album="' + esc(String(t.albumId || '')) + '"') + (foreign ? ' data-lib="' + esc(String(libId)) + '"' : '') + '>' +
          '<span class="mh-thumb' + (cover ? ' has-photo' : '') + (isIco ? ' is-ico' : '') + '"' + seedStyle + '>' + art + '</span>' +
          '<span class="mh-meta">' +
            '<span class="mh-title" title="' + esc(mainTitle) + '">' + esc(mainTitle) + '</span>' +
            '<span class="mh-sub"' + (subTitle ? ' title="' + esc(subTitle) + '"' : '') + '>' + esc(subTitle) + '</span>' +
            '<span class="mh-line">' +
              (timeTxt ? '<span class="mh-time">' + icon('clock') + '<span>' + esc(timeTxt) + '</span></span>' : '') +
              (pctTxt ? '<span class="mh-pct">' + esc(pctTxt) + '</span>' : '') +
            '</span>' +
          '</span>' +
        '</button>' +
        meDelBtn('track', t.id, isCur, foreign ? libId : '') +
      '</div>';
    }
    /* 播放历史：电台最近收听 + 本机播放进度按时间倒序合并，按自然日分组 */
    function meHistoryGroups() {
      const items = [];
      /* progress 现按「libId\ttrackId」复合键跨库分开存，progressEntries 会把每条还原成所属库的
         曲目对象；同名两库的曲目各自成条，不再合并 / 丢行。 */
      (L.progressEntries ? L.progressEntries() : []).forEach(function (e) {
        const p = e.rec;
        if (!p || !e.track) return;
        items.push({ kind: 'track', at: Number(p.t) || 0, track: e.track, album: e.album, libId: e.libId || '', prog: p });
      });
      (FM.ytradio.recent() || []).forEach(function (r) {
        if (!r || !r.id) return;
        items.push({ kind: 'radio', at: Number(r.t) || 0, rec: r });
      });
      items.sort(function (a, b) { return b.at - a.at; });
      const groups = [];
      const map = {};
      const fLibs = [];
      items.slice(0, 120).forEach(function (it) {
        if (it.kind === 'track' && it.libId && it.libId !== L.libId && fLibs.indexOf(it.libId) < 0) fLibs.push(it.libId);
        const key = meDayKey(it.at);
        if (!map[key]) { map[key] = { key: key, label: meDayLabel(key), items: [] }; groups.push(map[key]); }
        map[key].items.push(it);
      });
      histForeignLibs = fLibs;
      return groups;
    }

    function panelHistory() {
      const groups = meHistoryGroups();
      if (!groups.length) return meEmpty('headphones', '还没有播放记录', '播放过的电台和单集会记录在这里。');
      return '<div class="mp-panel-head mh-head">' +
          '<span class="mh-tab on">播放历史</span>' +
          '<button type="button" class="mh-clear" data-mh-clear>清空</button>' +
        '</div>' +
        '<div class="mh-list">' + groups.map(function (g) {
          return '<section class="mh-group">' +
            '<h3 class="mh-date">' + esc(g.label) + '</h3>' +
            g.items.map(function (it) {
              return it.kind === 'radio' ? mhRadioRow(it.rec) : mhTrackRow(it);
            }).join('') +
          '</section>';
        }).join('') + '</div>';
    }

    function meStationSkeleton() {
      return '<div class="mp-radio mp-radio-skel" aria-hidden="true">' +
        '<span class="mp-radio-thumb"></span>' +
        '<span class="mp-radio-body"><span class="mp-skel-line"></span><span class="mp-skel-line short"></span></span>' +
      '</div>';
    }

    function panelFollows() {
      const ids = FM.ytradio.follows();
      if (!ids.length) return meEmpty('radio', '还没有关注的电台', '在电台播放页点「关注」，就会出现在这里。');
      const map = meStationMap();
      Object.keys(followsResolved).forEach(function (k) { if (!map[k]) map[k] = followsResolved[k]; });
      const missing = ids.filter(function (id) { return !map[id]; });
      if (missing.length && !followsTried) {
        followsTried = true;
        followsLoading = true;
        /* 关注只存了台号：本机缓存里没有的，拉一次全国目录补元数据（同换台弹层）
           只需要台名/台标/副标题这些，不要直播 URL —— 走 meta 模式更快。
           喜马拉雅补充台（xm: 前缀）不在云听目录里，单独按单台取元数据。 */
        const xmMissing = missing.filter(function (id) { return String(id).indexOf('xm:') === 0; });
        const pYt = FM.ytradio.stations({ meta: true }).catch(function () { return []; });
        const pXm = Promise.all(xmMissing.map(function (id) {
          return FM.ytradio.station(id).catch(function () { return null; });
        }));
        Promise.all([pYt, pXm]).then(function (res) {
          const all = FM.store.read('radio.known', {}) || {};
          const put = function (s) {
            if (!s || !s.id) return;
            followsResolved[s.id] = s;
            all[s.id] = { id: String(s.id), title: String(s.title || ''), sub: String(s.sub || ''), image: String(s.image || ''), province: String(s.province || '') };
          };
          (res[0] || []).forEach(put);
          (res[1] || []).forEach(put);
          try { FM.store.write('radio.known', all); } catch (e) {}
          followsLoading = false;
          if (wrap.isConnected && meTab === 'follows') paintPanel();
        }).catch(function () {
          followsLoading = false;
          if (wrap.isConnected && meTab === 'follows') paintPanel();
        });
      }
      followsList = ids.map(function (id) { return map[id] || { id: id, title: '', sub: '', image: '' }; });
      const rows = followsList.map(function (st) {
        if (!st.title && followsLoading) return meStationSkeleton();
        const title = st.title || ('电台 ' + st.id);
        const sub = st.title ? radioSubText(st) : '台信息暂不可用';
        const src = /^https?:\/\//i.test(String(st.image || '')) ? String(st.image) : '';
        return '<button type="button" class="mp-radio" data-me-radio="' + esc(String(st.id || '')) + '"' +
            (st.title ? '' : ' disabled') + '>' +
          '<span class="mp-radio-thumb">' +
            (src ? '<img loading="lazy" src="' + esc(src) + '" alt="">' : '<span>' + esc(meInitial(title)) + '</span>') +
          '</span>' +
          '<span class="mp-radio-body">' +
            '<span class="mp-radio-name">' + esc(title) + '</span>' +
            (sub ? '<span class="mp-radio-sub">' + esc(sub) + '</span>' : '') +
          '</span>' +
          '<span class="mp-row-arrow">' + icon('chevron') + '</span>' +
        '</button>';
      }).join('');
      return '<div class="mp-panel-head"><span>关注的电台 · ' + ids.length + ' 个</span>' +
          '<button type="button" class="mp-link" data-me-nav="#/radio">去广播</button></div>' +
        '<div class="mp-list"><div class="mp-radio-list">' + rows + '</div></div>';
    }

    function panelDownloads() {
      const albums = dlGroups();
      if (!albums.length) return meEmpty('download', '还没有下载', '在专辑菜单点「下载全部」，下完的内容会出现在这里。');
      return '<div class="mp-panel-head"><span>' + esc(dlPageSubText(albums)) + '</span>' +
          '<button type="button" class="mp-link" data-me-nav="#/downloads">下载管理</button></div>' +
        '<div class="mp-list"><div class="dl-list">' + albums.map(dlAlbumRow).join('') + '</div></div>';
    }

    function panelFav() {
      const albums = favAlbumEntries();
      const tracks = favTrackEntries();
      if (!albums.length && !tracks.length) return meEmpty('heart', '还没有收藏', '在专辑卡片或播放页点收藏，就会出现在这里。');
      return '<div class="mp-panel-head"><span>' + albums.length + ' 个专辑 · ' + tracks.length + ' 条声音</span></div>' +
        '<div class="mp-list"><div class="fav-list">' + (tracks.length ? favSoundsRow(tracks) : '') + albums.map(favAlbumRow).join('') + '</div></div>';
    }

    function paintPanel() {
      wrap.querySelectorAll('[data-mtab]').forEach(function (b) {
        const on = b.dataset.mtab === meTab;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      panelEl.setAttribute('data-panel', meTab);
      if (meTab === 'history') panelEl.innerHTML = panelHistory();
      else if (meTab === 'follows') panelEl.innerHTML = panelFollows();
      else if (meTab === 'downloads') panelEl.innerHTML = panelDownloads();
      else panelEl.innerHTML = panelFav();
      if (meTab === 'history') ensureHistoryCovers();
    }
    /* 别库历史行的封面：封面索引按库按需加载，forAlbum 没加载到会返回 null（行里只剩首字渐变）。
       渲染后拉一次该库封面索引，刚读到新东西就重绘面板；ensureLib 对已加载 / 在途 / 失败都返回 false，
       所以重绘后不会再次触发，不会循环。 */
    function ensureHistoryCovers() {
      const cov = FM.covers;
      if (!cov || !cov.ensureLib || !histForeignLibs.length) return;
      Promise.all(histForeignLibs.map(function (lid) {
        return cov.ensureLib(lid).catch(function () { return false; });
      })).then(function (res) {
        if (!res.some(Boolean)) return;
        if (!wrap.isConnected || meTab !== 'history') return;
        paintPanel();
      });
    }

    wrap.addEventListener('click', function (e) {
      if (e.target.closest('[data-me="settings"]')) { openMeSettings(); return; }
      if (e.target.closest('[data-me="stats"]')) { go('#/stats'); return; }
      const delBtn = e.target.closest('[data-mh-del]');
      if (delBtn) {
        e.preventDefault();
        e.stopPropagation();
        if (delBtn.disabled) return;
        const kind = delBtn.dataset.mhDel;
        const id = String(delBtn.dataset.id || '');
        const lib = delBtn.dataset.lib || '';
        if (kind === 'radio') FM.ytradio.removeRecent(id);
        else if (id) L.removeProgress(id, lib || undefined);   /* 别库的历史行带 data-lib，删那个库的记录 */
        paintPanel();
        return;
      }
      const clearBtn = e.target.closest('[data-mh-clear]');
      if (clearBtn) {
        e.preventDefault();
        e.stopPropagation();
        /* 正在播放的那一集保留：播放器每几秒会把进度写回来，清掉也只会马上复活 */
        const curId = (P.current && P.current.id && L.progressOf(P.current.id)) ? P.current.id : '';
        confirmModal({
          title: '清空播放历史？',
          message: '电台收听记录和有声书 / 影视的播放进度都会一并清除。',
          note: curId ? '正在播放的节目会保留在历史里，此操作不可撤销。' : '此操作不可撤销。',
          danger: true, okText: '清空'
        }).then(function (ok) {
          if (!ok || !wrap.isConnected) return;
          L.clearProgress(curId);
          FM.ytradio.clearRecent();
          paintPanel();
          toast(curId ? '已清空播放历史（正在播放的节目保留）' : '已清空播放历史');
        });
        return;
      }
      const histTrack = e.target.closest('[data-mh-track]');
      if (histTrack) {
        const id = histTrack.dataset.mhTrack;
        const libId = histTrack.dataset.lib;
        /* 别的资源库的条目：先切库再播（file URL 按活动库根解析，不切库会放错文件）。
           keepRoute 让「我的」页留在原地，切库后历史列表重新跨库解析，列表不散。 */
        if (libId) { playTrackIn(libId, id, true, { keepRoute: true }); return; }
        const t = L.track(id);
        if (!t) return;
        P.playTrack(t);
        if (isPhone() && t.kind !== 'video') openSheet();
        return;
      }
      const histRadio = e.target.closest('[data-mh-radio]');
      if (histRadio) {
        const id = String(histRadio.dataset.mhRadio || '');
        const st = (FM.ytradio.recent() || []).filter(function (x) { return String(x && x.id) === id; })[0];
        if (st && RP) RP.openStation(st, { autoplay: true });
        return;
      }
      const tabBtn = e.target.closest('[data-mtab]');
      if (tabBtn) {
        const next = tabBtn.dataset.mtab;
        if (next && next !== meTab) {
          meTab = next;
          paintPanel();
        }
        return;
      }
      const navBtn = e.target.closest('[data-me-nav]');
      if (navBtn) {
        const hash = navBtn.dataset.meNav;
        if (hash) go(hash);
        return;
      }
      const radioBtn = e.target.closest('[data-me-radio]');
      if (radioBtn && !radioBtn.disabled) {
        const id = String(radioBtn.dataset.meRadio || '');
        const st = followsList.filter(function (x) { return String(x.id) === id; })[0];
        if (st && st.title) RP.openStation(st, { autoplay: true });
      }
    });

    /* 累计收听时长：全部日期求和，今天用内存里的实时值（服务端库里那行可能还没落盘） */
    (function paintTotal() {
      const el = wrap.querySelector('[data-me-total]');
      if (!el) return;
      if (!FM.stats || !FM.stats.range) { el.textContent = '累计收听 0分'; return; }
      Promise.resolve(FM.stats.range('0000-01-01', '9999-12-31')).then(function (rows) {
        if (!wrap.isConnected) return;
        let total = 0, todayRow = 0;
        const today = meTodayStr();
        (rows || []).forEach(function (r) {
          const secs = Number(r && r.secs) || 0;
          if (r && r.day === today) todayRow = secs; else total += secs;
        });
        let live = 0;
        try { live = FM.stats.today ? (FM.stats.today().secs || 0) : 0; } catch (e) {}
        total += Math.max(todayRow, live);
        el.textContent = '累计收听 ' + meListenText(total);
      }).catch(function () {
        if (wrap.isConnected) el.textContent = '累计收听 0分';
      });
    })();

    paintPanel();
    return wrap;
  }

  /* ── 在线音乐（网易云）：音乐 Tab 的「在线音乐」模式 ─────────────────
     管理员扫码登录一次，Cookie 存在服务端，全站用户共用（见 js/online.js / tools/netease.js）。
     页面参考 jianyin：发现（今日推荐 / 热歌推荐 / 推荐歌单 + 歌单详情）、搜索（胶囊输入框 +
     实时搜索 + 历史/推荐 chips + 结果行）、扫码登录、退出确认、音乐设置。 */
  const onlineState = {
    wrap: null,             /* 当前在线视图根节点：首次绘制时还没挂进 #view，不能靠 querySelector 找 */
    tab: 'discover',        /* discover | search */
    navTab: 'recommend',    /* recommend | discover | charts | artists | featured（精选=本地音乐） */
    navTabReady: false,     /* 首次进入音乐频道时按 music.mode 恢复上次来源页签 */
    status: null,
    statusAt: 0,
    statusLoading: false,
    home: null,
    homeAt: 0,
    homeLoading: false,
    homeError: '',
    discover: null,         /* 发现页：更多推荐歌单（playlists 接口） */
    discoverAt: 0,
    discoverLoading: false,
    discoverError: '',
    /* 发现页 · 整页沉浸单曲播放器（手机/平板）：曲目来自心动模式批次，上下滑切歌 */
    discoverTracks: null,
    discoverTracksAt: 0,
    dvLoading: false,
    dvError: '',
    dvEnterDir: 0,          /* 切歌后新页进场方向：1 上滑下一首 / -1 下滑上一首 */
    dvSlideAt: 0,           /* 整页滑出动画开始时刻（ms），新曲提交后等它走完再落页 */
    dvSwitching: false,     /* 取源切换中：手势与按钮短暂锁 */
    dvSwTimer: 0,
    dvBound: false,         /* 播放事件绑定只挂一次 */
    /* 排行榜页：分组元数据 + 官方榜 Top3（rankings 接口）；完整曲目在详情/播放时按需取 */
    rankings: null,
    rankingsAt: 0,
    rankingsLoading: false,
    rankingsError: '',
    rankingsMore: false,    /* 曲风榜「更多」展开状态 */
    rankRailScroll: 0,      /* 榜单推荐横滑位置：进详情/重绘后恢复 */
    /* 榜单详情子页（排行榜页签内）：同每日推荐一样是独立子页，不走 playlistId */
    chartOpen: false,
    chartId: '',
    chartKey: '',
    chartGroup: '',
    chartMeta: null,
    chartDetail: null,
    chartLoading: false,
    chartError: '',
    chartSeq: 0,
    chartHomeScroll: 0,
    chartFocusPending: false,
    chartFocusSel: '',
    /* 热门歌单子页（首页「推荐歌单」入口）：总览 + 分类结果两层，歌单详情复用 playlistId */
    plazaOpen: false,
    plaza: null,
    plazaAt: 0,
    plazaLoading: false,
    plazaError: '',
    plazaSeq: 0,
    plazaCat: '',
    plazaCatName: '',
    plazaCatValue: '',
    plazaCatKind: 'list',
    plazaCatItems: null,
    plazaCatLoading: false,
    plazaCatError: '',
    plazaCatMore: false,
    plazaCatOffset: 0,
    plazaCatSeq: 0,
    plazaHomeScroll: 0,
    plazaFocusSel: '',
    plazaFocusPending: false,
    /* 推荐歌单子页（首页「推荐歌单」瓷贴 / 区块「全部歌单」入口）：
       独立子页，复用 discover 数据（playlists 接口 30 个），不再复用「发现」页签 */
    recOpen: false,
    recHomeScroll: 0,
    recFocusSel: '',
    recFocusPending: false,
    recs: { done: false, loading: false, stale: false, items: [], seedId: '', seedName: '', cursor: 0 },
    searchInput: '',
    searchQ: '',
    searchItems: [],
    searchTotal: 0,
    searchLoading: false,
    searchError: '',
    searchSeq: 0,
    searchTimer: 0,
    /* 新版搜索结果：歌曲 / 歌手 / 专辑三类分开存，标签切换不丢各自数据 */
    searchRes: { songs: { items: [], total: 0 }, artists: { items: [], total: 0 }, albums: { items: [], total: 0 } },
    searchTab: 'songs',
    searchSort: { songs: 'hot', artists: 'hot', albums: 'hot' },
    searchPlay: [],          /* 当前「歌曲」标签排序后的播放队列 */
    searchPlayArtists: [],
    searchPlayAlbums: [],
    /* 输入联想 */
    suggestOpen: false,
    suggestQ: '',
    suggestItems: [],
    suggestIndex: -1,
    suggestSeq: 0,
    suggestTimer: 0,
    /* 下载按钮状态：songId → 'busy' | 'done' */
    dlState: {},
    /* 手机端更多操作表：当前歌曲 id（空 = 关闭） */
    songSheetId: '',
    playlistId: '',
    playlist: null,
    playlistLoading: false,
    playlistError: '',
    playlistSeq: 0,
    /* 每日推荐子页（在线「推荐」页签下）：独立子页，不走歌单详情 */
    dailyOpen: false,          /* 独立子页打开中（每日推荐 / 新歌速递共用同一套版式与交互） */
    subKind: '',               /* 子页类型：'daily' 每日推荐 | 'newsong' 新歌速递 */
    daily: null,               /* 今日推荐曲目（接口原始项：{ id, name, artist[], album, pic, duration, fee }） */
    dailyAt: 0,
    dailyDay: '',              /* daily 对应的北京时间自然日（跨 0 点后重进自动重拉） */
    dailyLoading: false,
    dailyError: '',
    dailyHomeLoading: false,   /* 首页每日推荐大卡静默补封面（拉今日推荐第 1 首） */
    dailyHomeRetryAt: 0,       /* 静默失败后的短暂退避（1 分钟），避免失败一次锁 10 分钟 */
    nsList: null,              /* 新歌速递曲目（结构同 daily） */
    nsAt: 0,
    nsLoading: false,
    nsError: '',
    heartList: null,           /* 心动模式曲目（结构同 daily；后端按会话保存当前批次） */
    heartAt: 0,
    heartLoading: false,
    heartError: '',
    heartHome: null,           /* 首页心动卡片封面来源：最近一次心动批次（子页或首页静默拉取） */
    heartHomeAt: 0,
    heartHomeLoading: false,
    heartHomeRetryAt: 0,       /* 首页心动卡片静默失败后的短暂退避（1 分钟），避免失败一次锁 10 分钟 */
    dailySel: false,           /* 多选抽屉打开中（portal #odMultiRoot） */
    dailyPicked: {},           /* 多选：已选歌曲 id → 1 */
    dailyDlBusy: false,        /* 多选批量下载进行中 */
    dailyHomeScroll: 0,        /* 打开前的首页滚动位置，返回时恢复 */
    dailyFocusHome: false,     /* 是从首页 Hero 入口进来的：关闭时把焦点还给入口按钮 */
    dailyFocusSel: '',         /* 关闭时把焦点还给入口的选择器（Hero / 新歌速递入口等） */
    dailyFocusPending: false,  /* 首屏重绘期间把焦点维持在返回按钮上 */
    odFocusSel: '',            /* 子页重绘后要补回焦点的按钮选择器（刷新 / 重试等被重绘换掉的按钮） */
    dailyAutoPlay: false,      /* 打开子页后自动播第一首（列表到达后执行一次；登录后重拉成功也算） */
    dailyWantId: '',           /* 刚点中、还在取源的曲目 id：先把那一行高亮出来，取源成功/失败后清掉 */
    dailyWantOpen: false,      /* 取源中的那一行又被点了一次：等取源成功（track 事件）再展开全屏播放器 */
    /* 歌手页 / 歌手详情页（首页瓷贴「热门歌手」进入的子页；「歌手」页签内联同一套列表） */
    artistOpen: false,         /* 歌手子页打开中（列表 / 详情） */
    artistId: '',              /* 空 = 歌手列表；非空 = 歌手详情 */
    artist: null,              /* 当前歌手 { id, name, pic, alias, musicSize, albumSize } */
    artistTab: 'music',        /* music | album */
    artistFav: false,          /* 列表页切到「我收藏的」 */
    artistFromTab: false,      /* 详情是从「歌手」页签点进来的：返回时回页签而不是子页列表 */
    artistFilter: { area: -1, type: -1 },
    artistHomeScroll: 0,
    artistListScroll: 0,
    artistFocusSel: '',
    artistFocusPending: false,
    artistListState: { items: [], more: false, loading: false, error: '', at: 0, seq: 0 },
    artistDetailState: { hot: [], albums: [], loading: false, hotError: '', albumsError: '', albumKind: 'all', albumSort: 'time' },
    /* 网易云已关注歌手（列表 / 详情页关注按钮同步网易云账号）：ids 为 id → 1，busy 为提交中的 id */
    artistFollow: { ids: {}, at: 0, loading: false, busy: {}, seq: 0, error: '' }
  };

  /* 音乐来源偏好（music.mode）：local ↔ 精选，online ↔ 其余在线页签；
     首次进入音乐频道时据此恢复上次来源，旧版本默认 local 的用户落到「精选」 */
  function musicLocalTab() {
    return (onlineState.navTab || 'recommend') === 'featured';
  }
  function saveMusicSource(tab) {
    const want = FM.channelNav.musicModeOfTab(tab);
    if (FM.store.read('music.mode', 'local') !== want) {
      FM.store.write('music.mode', want);
      FM.store.touch('music.mode');
    }
  }
  /* 顶栏搜索胶囊：「精选」页签开关本地搜索，其余在线页签进入在线搜索页；正在搜索时再点一次收起 */
  function toggleMusicSearch() {
    if (state.view !== 'music') return;
    if (musicLocalTab()) {
      if (state.musicSearch) closeLocalMusicSearch();
      else openLocalMusicSearch();
      return;
    }
    if (onlineState.tab === 'search') onlineBack();
    else openOnlineSearch();
  }
  function openOnlineSearch() {
    const wrap = onlineRoot();
    if (!wrap) return;
    if (onlineState.artistOpen) {
      onlineState.artistOpen = false;
      onlineState.artistId = '';
      onlineState.artist = null;
      onlineState.artistFav = false;
      onlineState.artistFromTab = false;
      onlineSyncArtistChrome();
    }
    if (onlineState.searchTimer) { clearTimeout(onlineState.searchTimer); onlineState.searchTimer = 0; }
    if (onlineState.suggestTimer) { clearTimeout(onlineState.suggestTimer); onlineState.suggestTimer = 0; }
    onlineState.tab = 'search';
    onlineState.dailyOpen = false;
    onlineState.subKind = '';
    onlineState.dailyFocusSel = '';
    onlineState.dailySel = false;
    onlineState.dailyPicked = {};
    onlineDailyMultiHide();
    onlineState.dailyAutoPlay = false;
    onlineState.dailyWantId = '';
    onlineState.dailyWantOpen = false;
    dvLeave();
    onlineSyncDailyChrome();
    onlineResetPlaza();
    onlineResetRec();
    onlineState.suggestOpen = false;
    onlineState.suggestIndex = -1;
    onlineState.songSheetId = '';
    onlineRenderBody(true);
    paintOnlineHead();
    if (String(onlineState.searchInput || '').trim() !== onlineState.searchQ) {
      onlineDoSearch(onlineState.searchInput, { history: false });
    }
    const inp = wrap.querySelector('[data-ol-search-input]');
    if (inp && !isPhone()) { try { inp.focus(); } catch (e) {} }
  }

  /* ── 本地音乐搜索：只搜当前音乐来源库（kindBrowse('music')），只出音频 ── */
  const MUSIC_SEARCH_ALBUM_CAP = 24;
  const MUSIC_SEARCH_TRACK_CAP = 40;

  function openLocalMusicSearch() {
    if (state.view !== 'music' || !musicLocalTab()) return;
    /* 没有音乐库权限：直接说明，别把人带进搜不出东西的搜索页 */
    if (!musicLibAvailable()) {
      toast('暂无本地音乐库权限，请联系管理员', 'warn');
      return;
    }
    /* 来源库还没有索引时，留在空态页（页面上有「切到该库并扫描」），别把人带进搜不出东西的搜索页 */
    const B = kindBrowse('music');
    if (!B || !B.model) {
      toast('当前音乐来源库还没有索引，请先切到该库扫描', 'warn');
      return;
    }
    state.musicSearch = true;
    state.musicInput = '';
    state.musicQ = '';
    onlineRenderBody(true);
    if (refs.view) refs.view.scrollTop = 0;
    const inp = refs.view && refs.view.querySelector('[data-ml-search-input]');
    if (inp && !isPhone()) { try { inp.focus(); } catch (e) {} }
  }
  function closeLocalMusicSearch() {
    if (localSearchTimer) { clearTimeout(localSearchTimer); localSearchTimer = 0; }
    state.musicSearch = false;
    state.musicInput = '';
    state.musicQ = '';
    if (state.view !== 'music' || !musicLocalTab()) return;
    onlineRenderBody(true);
    if (refs.view) refs.view.scrollTop = 0;
  }
  function localAlbumResultHtml(a, B) {
    const cover = a.cover || ((B.foreign && FM.covers) ? FM.covers.forAlbum(a, B.libId) : '');
    const initial = U.initials(a.title || '', true);
    const art = (cover ? '<img loading="lazy" decoding="async" src="' + esc(cover) + '" alt="">' : '') + esc(initial);
    const n = Math.max(0, (a.count || 0) - (a.videoCount || 0));
    const seedStyle = a.seed != null ? ' style="' + U.coverVars(a.seed) + '"' : '';
    return '<button type="button" class="ml-album-res-card" data-mres-album="' + esc(a.id) + '" title="' + esc(a.title || '') + '">' +
      '<span class="ml-album-res-cover' + (cover ? ' has-photo' : '') + '"' + seedStyle + '>' + art + '</span>' +
      '<span class="ml-album-res-meta">' +
        '<span class="ml-album-res-name">' + esc(a.title || '') + '</span>' +
        '<span class="ml-album-res-sub">' + n + ' 首</span>' +
      '</span>' +
    '</button>';
  }
  function localTrackResultHtml(t, B) {
    const album = B.model.album(t.albumId);
    const albumTitle = album ? (album.title || '') : '';
    const cover = (album && album.cover) || ((B.foreign && FM.covers && album) ? FM.covers.forAlbum(album, B.libId) : '');
    const initial = U.initials(albumTitle || t.title || '', true);
    const art = (cover ? '<img loading="lazy" decoding="async" src="' + esc(cover) + '" alt="">' : '') + esc(initial);
    const dur = t.duration || (B.foreign ? 0 : ((L.progressOf(t.id) || {}).d || 0));
    const seedStyle = (album && album.seed != null) ? ' style="' + U.coverVars(album.seed) + '"' : '';
    const libAttr = B.foreign ? ' data-lib="' + esc(B.libId) + '"' : '';
    return '<button type="button" class="ol-row" data-mres-track="' + esc(t.id) + '"' + libAttr + ' title="' + esc(t.title || '') + '">' +
      '<span class="ol-row-bar" aria-hidden="true"></span>' +
      '<span class="ol-cover' + (cover ? ' has-photo' : '') + '"' + seedStyle + '>' + art + '</span>' +
      '<span class="ol-meta">' +
        '<span class="ol-title-line"><span class="ol-name">' + esc(t.title || '') + '</span></span>' +
        '<span class="ol-sub">' + esc(albumTitle) + '</span>' +
      '</span>' +
      (dur ? '<span class="ol-dur tnum">' + fmtT(dur) + '</span>' : '') +
    '</button>';
  }
  function localMusicSearch(B, q) {
    const model = B && B.model;
    if (!model) return { albums: [], tracks: [], albumCount: 0, trackCount: 0 };
    const res = FM.lib.searchMusic(model, q, { showHidden: !!state.showHidden });
    return {
      albums: res.albums.slice(0, MUSIC_SEARCH_ALBUM_CAP),
      albumCount: res.albumCount,
      tracks: res.tracks.slice(0, MUSIC_SEARCH_TRACK_CAP),
      trackCount: res.trackCount
    };
  }
  function localSearchSuggestHtml() {
    const hist = (FM.search && FM.search.history) ? FM.search.history.list() : [];
    let html = '<div class="ol-suggest">';
    if (hist.length) {
      html += '<div class="ol-sug-head"><b>搜索历史</b><button type="button" class="link-btn" data-ml-clear-history="1">清空</button></div>' +
        '<div class="ol-chips">' + hist.map(function (x) {
          return '<button type="button" class="ol-chip" data-ml-word="' + esc(x.q) + '">' + esc(x.q) + '</button>';
        }).join('') + '</div>';
    }
    html += '<div class="ol-sug-head"><b>搜索本地音乐</b></div>' +
      '<div class="ml-tip">输入歌名或专辑名，支持拼音和首字母（如 ye、yh）</div></div>';
    return html;
  }
  function localSearchResultsHtml(B) {
    const q = String(state.musicQ || '').trim();
    if (!q) return localSearchSuggestHtml();
    const browse = B || kindBrowse('music');
    if (!browse || !browse.model) return '<div class="ol-state"><span>当前音乐来源库还没有索引</span></div>';
    const res = localMusicSearch(browse, q);
    if (!res.albumCount && !res.trackCount) {
      return '<div class="ol-state"><span>没有找到相关歌曲或专辑，换个关键词试试</span></div>';
    }
    const parts = [];
    if (res.albumCount) parts.push(res.albumCount + ' 张专辑');
    if (res.trackCount) parts.push(res.trackCount + ' 首歌曲');
    const truncated = res.albumCount > res.albums.length || res.trackCount > res.tracks.length;
    let html = '<div class="ol-result-head">找到 ' + esc(parts.join(' · ')) + (truncated ? ' · 仅显示部分结果' : '') + '</div>';
    if (res.albums.length) {
      html += '<div class="ml-res-label">专辑</div><div class="ml-album-res">' +
        res.albums.map(function (a) { return localAlbumResultHtml(a, browse); }).join('') + '</div>';
    }
    if (res.tracks.length) {
      html += '<div class="ml-res-label">歌曲</div><div class="ol-list">' +
        res.tracks.map(function (t) { return localTrackResultHtml(t, browse); }).join('') + '</div>';
    }
    return html;
  }
  function localMusicSearchPageHtml(B) {
    return '<div class="ol-search-page ml-search-page">' +
      '<div class="ol-search-row">' +
        '<div class="ol-search-box">' +
          '<span class="ol-search-ic" aria-hidden="true">' + icon('search') + '</span>' +
          '<input class="ol-search-input" data-ml-search-input type="text" placeholder="搜索本地音乐" autocomplete="off" spellcheck="false" value="' + esc(state.musicInput) + '" aria-label="搜索本地音乐">' +
          '<button type="button" class="ol-search-send" data-ml-send="1" title="搜索" aria-label="搜索">' + icon('send') + '</button>' +
        '</div>' +
        '<button type="button" class="ol-search-cancel" data-ml-cancel="1">取消</button>' +
      '</div>' +
      '<div class="ol-search-results" data-ml-results>' + localSearchResultsHtml(B) + '</div>' +
    '</div>';
  }
  function paintLocalMusicSearch() {
    if (state.view !== 'music' || !musicLocalTab() || !state.musicSearch) return;
    const host = refs.view && refs.view.querySelector('[data-ml-results]');
    if (!host) return;
    host.innerHTML = localSearchResultsHtml(kindBrowse('music'));
    syncOnlineRows(host);
  }
  function submitLocalMusicSearch(q) {
    if (localSearchTimer) { clearTimeout(localSearchTimer); localSearchTimer = 0; }
    const raw = q === undefined ? state.musicInput : q;
    const kw = String(raw || '').trim();
    const changed = state.musicQ !== kw;
    state.musicInput = kw;
    state.musicQ = kw;
    const inp = refs.view && refs.view.querySelector('[data-ml-search-input]');
    if (inp && inp.value !== kw) inp.value = kw;
    if (kw) { FM.search.history.push(kw); paintSearchHint(); }
    /* 防抖已按同一关键词画过结果时不用再搜一遍 */
    if (changed) paintLocalMusicSearch();
  }
  function scheduleLocalSearch() {
    if (localSearchTimer) { clearTimeout(localSearchTimer); localSearchTimer = 0; }
    const kw = String(state.musicInput || '').trim();
    if (!kw) {
      state.musicQ = '';
      paintLocalMusicSearch();
      return;
    }
    localSearchTimer = setTimeout(function () {
      localSearchTimer = 0;
      state.musicQ = String(state.musicInput || '').trim();
      paintLocalMusicSearch();
    }, 180);
  }
  function bindLocalMusicSearch(wrap) {
    wrap.addEventListener('click', function (e) {
      if (e.target.closest('[data-ml-cancel]')) { closeLocalMusicSearch(); return; }
      if (e.target.closest('[data-ml-send]')) { submitLocalMusicSearch(); return; }
      if (e.target.closest('[data-ml-clear-history]')) { FM.search.history.clear(); paintSearchHint(); paintLocalMusicSearch(); return; }
      const word = e.target.closest('[data-ml-word]');
      if (word) {
        const w = word.dataset.mlWord || '';
        state.musicInput = w;
        const inp = wrap.querySelector('[data-ml-search-input]');
        if (inp) inp.value = w;
        submitLocalMusicSearch(w);
        return;
      }
      const alb = e.target.closest('[data-mres-album]');
      if (alb) {
        if (state.musicQ) { FM.search.history.push(state.musicQ); paintSearchHint(); }
        const id = alb.dataset.mresAlbum;
        if (!id) return;
        const B = kindBrowse('music');
        if (B && B.foreign && B.libId) go('#/album/' + id + '/' + encodeURIComponent(B.libId));
        else go('#/album/' + id);
        return;
      }
      const tr = e.target.closest('[data-mres-track]');
      if (tr) {
        if (state.musicQ) { FM.search.history.push(state.musicQ); paintSearchHint(); }
        const id = tr.dataset.mresTrack;
        if (!id) return;
        const B = kindBrowse('music');
        if (B && B.foreign && B.libId) playTrackIn(B.libId, id, true, { keepRoute: true });
        else playTrackIn(FM.fs.activeId, id, true, null);
      }
    });
    wrap.addEventListener('input', function (e) {
      if (!e.target.matches || !e.target.matches('[data-ml-search-input]')) return;
      state.musicInput = e.target.value;
      scheduleLocalSearch();
    });
    wrap.addEventListener('keydown', function (e) {
      if (e.target.matches && e.target.matches('[data-ml-search-input]') && e.key === 'Enter') {
        /* 中文输入法选字时的回车只是上屏，不触发搜索 */
        if (e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        submitLocalMusicSearch();
      }
    });
  }

  /* 管理员判定：桌面本地单机固定视为管理员；网页 / APK / 桌面远程看服务端角色 */
  function onlineCanManage() {
    if (FM.fs.desktop && !FM.fs.remote) return true;
    return !!FM.fs.isAdmin;
  }

  function onlineFmtCount(n) {
    n = Number(n) || 0;
    if (n >= 100000000) return (n / 100000000).toFixed(1).replace(/\.0$/, '') + '亿';
    if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, '') + '万';
    return String(n);
  }
  function onlineFmtDur(ms) {
    const s = Math.round((Number(ms) || 0) / 1000);
    return s > 0 ? fmtT(s) : '';
  }
  function onlineSeed(str) {
    let h = 0;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
    return h;
  }
  function onlineCoverHtml(item, cls, size) {
    const sz = size || (cls === 'ol-hero-cover' ? '400y400' : '160y160');
    const pic = FM.online.picFor((item && (item.pic || item.image)) || '', sz);
    const name = (item && (item.name || item.title)) || '音';
    if (pic) {
      return '<span class="' + cls + ' has-photo"><img loading="lazy" decoding="async" src="' + esc(pic) + '" alt=""></span>';
    }
    const c = U.coverColors(onlineSeed(name));
    return '<span class="' + cls + '" style="--c1:' + c[0] + ';--c2:' + c[1] + '">' + esc(U.initials(name, true)) + '</span>';
  }

  function onlineRowHtml(item, idx, listKey) {
    const name = String(item.name || '');
    const artists = (item.artist || []).join(' / ');
    const sub = [artists, String(item.album || '')].filter(Boolean).join(' · ');
    return '<button type="button" class="ol-row" data-ol-row="' + listKey + '" data-ol-idx="' + idx + '" data-ol-id="music:netease:' + esc(String(item.id)) + '">' +
      '<span class="ol-row-bar" aria-hidden="true"></span>' +
      onlineCoverHtml(item, 'ol-cover') +
      '<span class="ol-meta">' +
        '<span class="ol-title-line"><span class="ol-name" title="' + esc(name) + '">' + esc(name) + '</span>' +
          '<span class="ol-badge trial ol-trial" hidden>试听</span></span>' +
        '<span class="ol-sub" title="' + esc(sub) + '">' + esc(sub || '未知歌手') + '</span>' +
      '</span>' +
      (item.duration ? '<span class="ol-dur tnum">' + onlineFmtDur(item.duration) + '</span>' : '') +
    '</button>';
  }

  /* ── 在线音乐首页（参照酷我首页改版）────────────────────────────────
     顶栏：推荐 / 发现 / 榜单 / 歌手 + 搜索胶囊 + 本地音乐 + 账号 + 账号状态；
     推荐页：Hero（每日推荐大卡 + 8 枚瓷贴）→ 新歌速递 → 推荐歌单 → 排行榜 → 猜你喜欢 →
     热门歌手 / 新碟上架。手机单列 + 横滑货架，桌面 1200 宽 6 列网格 + 分栏；
     发现 / 榜单 / 歌手是同页签子页，数据来自 home() 一次聚合与 playlists / simi 接口。 */
  const OH_TILES = [
    { key: 'newsong', label: '新歌速递', ic: 'music', cls: 'oh-t1' },
    { key: 'charts', label: '热门排行榜', ic: 'chart', cls: 'oh-t2' },
    { key: 'discover', label: '推荐歌单', ic: 'playlist', cls: 'oh-t3' },
    { key: 'artists', label: '热门歌手', ic: 'mic', cls: 'oh-t4' },
    { key: 'albums', label: '新碟上架', ic: 'star', cls: 'oh-t5' },
    { key: 'recs', label: '猜你喜欢', ic: 'heart', cls: 'oh-t6' },
    { key: 'all', label: '全部歌单', ic: 'library', cls: 'oh-t7' },
    { key: 'roam', label: '私人漫游', ic: 'shuffle', cls: 'oh-t8' }
  ];
  const OH_CHART_ICON = {
    hot: ['oh-ic-hot', 'chart'],
    surge: ['oh-ic-surge', 'chart'],
    fresh: ['oh-ic-fresh', 'star']
  };

  function ohDateParts() {
    const d = new Date();
    const mon = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][d.getMonth()] || '';
    const day = d.getDate();
    return { day: (day < 10 ? '0' : '') + day, mon: mon };
  }

  /* 封面：有图用图，图裂时靠 error 委托去掉 has-photo 露出兜底渐变 + 首字；无图按名称散列到 10 套渐变 */
  function ohCoverHtml(item, cls, size) {
    const sz = size || (cls === 'oh-c-xs' ? '120y120'
      : cls === 'oh-c-sm' ? '160y160'
      : (cls === 'oh-c-artist' || cls === 'oa-avatar') ? '200y200'
      : cls === 'oh-c-grid' ? '400y400'
      : '200y200');
    const pic = FM.online.picFor((item && (item.pic || item.image)) || '', sz);
    const name = String((item && (item.name || item.title)) || '音');
    const c = cls ? ' ' + cls : '';
    const seed = ' oa' + (onlineSeed(name) % 10);
    const initial = '<b>' + esc(U.initials(name, true)) + '</b>';
    if (pic) return '<span class="oh-cover' + seed + c + ' has-photo"><img loading="lazy" decoding="async" src="' + esc(pic) + '" alt="">' + initial + '</span>';
    return '<span class="oh-cover' + seed + c + '">' + initial + '</span>';
  }

  function ohHead(title, sub, actionHtml) {
    return '<div class="oh-sec-head"><h2>' + esc(title) + (sub ? '<em>' + esc(sub) + '</em>' : '') + '</h2>' + (actionHtml || '') + '</div>';
  }
  function ohMore(text, attr) {
    return '<button type="button" class="oh-more"' + (attr || '') + '>' + esc(text) + icon('chevron') + '</button>';
  }
  function ohLikeBtn(item) {
    const id = String(item && item.id != null ? item.id : '');
    const on = !!id && FM.online.isLiked(id);
    return '<button type="button" class="oh-like' + (on ? ' liked' : '') + '" data-oh-like="' + esc(id) + '" aria-pressed="' + (on ? 'true' : 'false') + '" aria-label="' + (on ? '取消收藏' : '收藏') + '">' +
      icon(on ? 'heart-fill' : 'heart') + '</button>';
  }
  function ohFailHtml(text) {
    return '<div class="oh-empty err"><span>' + esc(text || '加载失败') + '</span><button type="button" class="oh-retry" data-ol-retry="home">重试</button></div>';
  }

  function ohTilesHtml() {
    return OH_TILES.map(function (t) {
      return '<button type="button" class="oh-tile ' + t.cls + '" data-oh-tile="' + t.key + '">' +
        '<span class="oh-tile-t">' + t.label + '</span>' + icon(t.ic, 'oh-tile-ic') + '</button>';
    }).join('');
  }

  /* 首页心动模式卡：封面取心动批次第 1 首（子页 / 首页静默拉取共用同一批）；
     没有数据（未登录 / 空 / 加载中）时用莓色渐变兜底；右下角播放 / 暂停图标与每日推荐一致 */
  function ohHeartCardHtml() {
    const list = (Array.isArray(onlineState.heartList) && onlineState.heartList.length)
      ? onlineState.heartList
      : ((Array.isArray(onlineState.heartHome) && onlineState.heartHome.length) ? onlineState.heartHome : []);
    const first = list[0] || null;
    const pic = first ? FM.online.picFor(first.pic || '', '400y400') : '';
    const playing = onlineHeartPlaying();
    const art = '<span class="hm-card-cover' + (pic ? ' has-photo' : '') + '">' +
        '<svg viewBox="0 0 160 200" preserveAspectRatio="xMidYMid slice" aria-hidden="true">' +
          '<circle cx="118" cy="46" r="30" fill="#FFB7A8" opacity=".4"/>' +
          '<circle cx="118" cy="46" r="48" fill="none" stroke="#FFE0DA" stroke-width="1" opacity=".28"/>' +
          '<path d="M0 148 34 114 60 136 88 102 116 128 140 112 160 130V200H0Z" fill="#2B0715" opacity=".5"/>' +
          '<path d="M0 176 42 152 74 170 106 148 138 168 160 156V200H0Z" fill="#1E040E" opacity=".62"/>' +
        '</svg>' +
        (pic ? '<img loading="lazy" decoding="async" src="' + esc(pic) + '" alt="">' : '') +
      '</span>';
    return '<div class="oh-hero-card hm-card' + (playing ? ' is-playing' : '') + '" data-oh-card="heart">' +
        '<button type="button" class="oh-hero-main" data-oh-tile="heart" aria-label="心动模式：查看心动模式">' +
          art +
          '<span class="hm-card-tint" aria-hidden="true"></span>' +
          '<span class="hm-badge" aria-hidden="true">' + odSvg('activity') + '连续推荐</span>' +
          '<span class="hm-txt"><b>心动模式</b><em>越听越懂你 · 自动续播</em></span>' +
        '</button>' +
        '<button type="button" class="oh-hero-play hm-play" data-oh-hero-play="heart" aria-label="' + (playing ? '暂停心动模式' : '播放心动模式') + '" aria-pressed="' + (playing ? 'true' : 'false') + '">' + icon(playing ? 'pause' : 'play') + '</button>' +
      '</div>';
  }

  /* 首页每日推荐大卡封面来源：今日推荐第 1 首（只有当天列表才算；隔天旧列表等静默刷新后再上封面） */
  function onlineDailyCoverFirst() {
    const list = Array.isArray(onlineState.daily) ? onlineState.daily : [];
    return (list.length && onlineState.dailyDay === odBjtDay()) ? list[0] : null;
  }
  function ohHeroHtml() {
    const dt = ohDateParts();
    const first = onlineDailyCoverFirst();
    const pic = first ? FM.online.picFor(first.pic || '', '400y400') : '';
    const dailyPlaying = onlineDailyPlaying();
    const cover = '<span class="oh-hero-cover' + (pic ? ' has-photo' : '') + '">' +
        '<svg class="oh-hero-art" viewBox="0 0 300 220" preserveAspectRatio="xMidYMid slice" aria-hidden="true">' +
          '<circle cx="190" cy="58" r="40" fill="#FFD98A" opacity=".55"/>' +
          '<circle cx="190" cy="58" r="60" fill="none" stroke="#FFE3B0" stroke-width="1.2" opacity=".28"/>' +
          '<path d="M0 162 52 118 96 150 148 102 198 144 248 112 300 148V220H0Z" fill="#2A0E0C" opacity=".42"/>' +
          '<path d="M0 194 66 162 120 184 174 154 240 182 300 164V220H0Z" fill="#1B0806" opacity=".62"/>' +
        '</svg>' +
        (pic ? '<img loading="lazy" decoding="async" src="' + esc(pic) + '" alt="">' : '') +
      '</span>' +
      '<span class="oh-hero-tint" aria-hidden="true"></span>';
    return '<section class="oh-hero" aria-label="今日推荐与快捷入口">' +
      '<div class="oh-hero-card' + (dailyPlaying ? ' is-playing' : '') + '" data-oh-card="hero">' +
        '<button type="button" class="oh-hero-main" data-oh-tile="hero" aria-label="每日推荐：查看今日推荐">' +
          cover +
          '<span class="oh-date"><b>' + dt.day + '</b><i>' + dt.mon + '</i></span>' +
          '<span class="oh-hero-txt"><b>每日推荐</b><em>按你的口味 · 每日更新</em></span>' +
        '</button>' +
        '<button type="button" class="oh-hero-play" data-oh-hero-play="daily" aria-label="' + (dailyPlaying ? '暂停今日推荐' : '播放今日推荐') + '" aria-pressed="' + (dailyPlaying ? 'true' : 'false') + '">' + icon(dailyPlaying ? 'pause' : 'play') + '</button>' +
      '</div>' +
      ohHeartCardHtml() +
      '<div class="oh-tiles" role="group" aria-label="快捷入口">' + ohTilesHtml() + '</div>' +
    '</section>';
  }

  /* 单曲行（手机新歌速递、手机/桌面猜你喜欢）：外层只做容器，主按钮与收藏按钮平级，避免 role=button 里嵌 button */
  function ohRowHtml(item, idx, src) {
    const mid = String(item.id || '');
    const sub = (item.artist || []).join(' / ') + (item.album ? ' · ' + item.album : '');
    return '<div class="oh-row" data-oh-track data-ol-id="music:netease:' + esc(mid) + '">' +
      '<button type="button" class="oh-row-main" data-oh-play="' + src + '" data-oh-idx="' + idx + '" aria-label="播放：' + esc((item.name || '') + (sub ? ' - ' + sub : '')) + '">' +
        '<span class="oh-row-cov">' + ohCoverHtml(item, 'oh-c-sm') +
          '<span class="oh-eq" aria-hidden="true"><i></i><i></i><i></i></span></span>' +
        '<span class="oh-row-meta"><b class="oh-name">' + esc(item.name || '') + '</b>' +
          '<em class="oh-sub">' + esc(sub || '未知歌手') + '<span class="oh-row-state"> · 播放中</span></em></span>' +
      '</button>' +
      ohLikeBtn(item) +
    '</div>';
  }

  /* 单曲卡（桌面新歌速递 / 新碟上架） */
  function ohTrackCard(item, idx, src) {
    const mid = String(item.id || '');
    return '<div class="oh-track" role="button" tabindex="0" data-oh-play="' + src + '" data-oh-idx="' + idx + '" data-oh-track data-ol-id="music:netease:' + esc(mid) + '">' +
      '<span class="oh-track-cov">' + ohCoverHtml(item, 'oh-c-grid') +
        '<span class="oh-card-play" aria-hidden="true">' + icon('play') + '</span>' +
        '<span class="oh-eq oh-eq-card" aria-hidden="true"><i></i><i></i><i></i></span></span>' +
      '<b class="oh-card-name">' + esc(item.name || '') + '</b>' +
      '<em class="oh-card-artist">' + esc((item.artist || []).join(' / ') || '未知歌手') + '</em>' +
    '</div>';
  }

  /* 歌单卡：整卡打开歌单用覆盖式主按钮（视觉内容 pointer-events:none），播放按钮独立平级，避免嵌套交互元素 */
  function ohPlCard(pl) {
    const id = String(pl.id || '');
    return '<div class="oh-pl">' +
      '<button type="button" class="oh-pl-open" data-ol-playlist="' + esc(id) + '" aria-label="打开歌单：' + esc(pl.name || '') + '"></button>' +
      '<span class="oh-pl-cov">' + ohCoverHtml(pl, 'oh-c-grid') +
        '<button type="button" class="oh-pl-play" data-oh-plplay="' + esc(id) + '" aria-label="播放歌单：' + esc(pl.name || '') + '">' + icon('play') + '</button></span>' +
      '<b class="oh-pl-name">' + esc(pl.name || '') + '</b>' +
      '<span class="oh-pl-count">' + icon('play') + esc(onlineFmtCount(pl.playCount)) + ' 播放</span>' +
    '</div>';
  }

  function ohChartCard(c, full) {
    const list = (c.tracks || []).slice(0, full ? 10 : 3);
    const rows = list.map(function (t, i) {
      const mid = String(t.id || '');
      return '<div class="oh-crow" role="button" tabindex="0" data-oh-play="chart" data-oh-key="' + esc(c.key || '') + '" data-oh-idx="' + i + '" data-oh-track data-ol-id="music:netease:' + esc(mid) + '">' +
        '<span class="oh-rank r' + (i + 1) + '">' + (i + 1) + '</span>' +
        '<span class="oh-crow-cov">' + ohCoverHtml(t, 'oh-c-xs') + '</span>' +
        '<span class="oh-crow-meta"><b>' + esc(t.name || '') + '</b><em>' + esc((t.artist || []).join(' / ') || '未知歌手') + '</em></span>' +
      '</div>';
    }).join('');
    const em = OH_CHART_ICON[c.key] || OH_CHART_ICON.hot;
    return '<div class="oh-chart' + (full ? ' is-full' : '') + '">' +
      '<div class="oh-chart-head">' +
        '<span class="oh-chart-ico ' + em[0] + '">' + icon(em[1]) + '</span>' +
        '<span class="oh-chart-name"><b>' + esc(c.name || '') + '</b><em>' + esc(c.sub || '') + '</em></span>' +
        '<button type="button" class="oh-round-play" data-oh-play="chart" data-oh-key="' + esc(c.key || '') + '" data-oh-idx="0" aria-label="播放' + esc(c.name || '') + '">' + icon('play') + '</button>' +
      '</div>' +
      '<div class="oh-crows">' + rows + '</div>' +
    '</div>';
  }

  function ohArtistHtml(a) {
    return '<button type="button" class="oh-artist" data-oh-search="' + esc(a.name || '') + '" title="搜索歌手：' + esc(a.name || '') + '">' +
      ohCoverHtml(a, 'oh-c-artist') + '<b>' + esc(a.name || '') + '</b></button>';
  }
  function ohAlbumHtml(a) {
    return '<button type="button" class="oh-alb" data-oh-search="' + esc(a.name || '') + '" title="搜索专辑：' + esc(a.name || '') + '">' +
      ohCoverHtml(a, 'oh-c-grid') + '<b>' + esc(a.name || '') + '</b><em>' + esc(a.artist || '') + '</em></button>';
  }

  /* 猜你喜欢：有本机最近播放在线曲目 → 相似歌曲池（最多 12 首，每次展示 4 首，可换一批）；
     无种子或接口失败 → home.hotSongs 里剔除新歌速递后的池子。cursor 在池子里轮转。 */
  function ohRecsView() {
    const H = onlineState.home || {};
    const R = onlineState.recs || {};
    let pool = [];
    let seedName = '';
    let personal = false;
    if (R.items && R.items.length) {
      pool = R.items;
      seedName = R.seedName || '';
      personal = true;
    } else {
      const seen = {};
      (H.newsong || []).forEach(function (x) { seen[String(x.id)] = 1; });
      pool = (H.hotSongs || []).filter(function (x) { return !seen[String(x.id)]; });
      if (!pool.length) pool = (H.hotSongs || []).slice();
    }
    const items = [];
    if (pool.length) {
      const size = Math.min(4, pool.length);
      const start = (((R.cursor || 0) % pool.length) + pool.length) % pool.length;
      for (let i = 0; i < size; i++) items.push(pool[(start + i) % pool.length]);
    }
    return {
      items: items,
      personal: personal,
      seedName: seedName,
      subHtml: seedName
        ? '根据你最近播放的 <b>《' + esc(seedName) + '》</b> 推荐'
        : '大家都在听 · 热门推荐'
    };
  }

  function ohRecsSection(view) {
    if (!view.items.length) return '';
    const rows = view.items.map(function (s, i) { return ohRowHtml(s, i, 'recs'); }).join('');
    /* 兜底池（未拿到相似歌曲）时不给「换一批」，方案 §5.7 */
    const rotate = view.personal ? '<button type="button" class="oh-more" data-oh-recs-rotate>' + icon('refresh') + '换一批</button>' : '';
    return '<section class="oh-sec" id="ol-sec-recs">' +
      ohHead('猜你喜欢', '', rotate) +
      '<p class="oh-recs-sub">' + view.subHtml + '</p>' +
      '<div class="oh-recs">' + rows + '</div>' +
    '</section>';
  }
  function ohArtistsSection(H) {
    const list = (H.artists || []).slice(0, 6);
    if (!list.length) return '';
    return '<section class="oh-sec" id="ol-sec-artists">' + ohHead('热门歌手', '', ohMore('更多', ' data-ol-nav="artists"')) +
      '<div class="oh-artists">' + list.map(ohArtistHtml).join('') + '</div></section>';
  }
  function ohAlbumsSection(H) {
    const list = (H.albums || []).slice(0, 6);
    if (!list.length) return '';
    return '<section class="oh-sec" id="ol-sec-albums">' + ohHead('新碟上架', '', ohMore('更多', ' data-ol-nav="artists"')) +
      '<div class="oh-albgrid">' + list.map(ohAlbumHtml).join('') + '</div></section>';
  }
  function ohNewsSection(H) {
    const list = H.newsong || [];
    const failed = (H.failed || []).indexOf('newsong') >= 0;
    const head = ohHead('新歌速递', '今日上新', ohMore('更多', ' data-oh-newsongs'));
    if (!list.length) {
      return '<section class="oh-sec" id="ol-sec-newsong">' + head +
        (failed ? ohFailHtml('新歌加载失败') : '<div class="oh-empty">暂无新歌，去排行榜看看</div>') + '</section>';
    }
    return '<section class="oh-sec" id="ol-sec-newsong">' + head +
      '<div class="oh-list oh-only-m">' + list.slice(0, 5).map(function (s, i) { return ohRowHtml(s, i, 'newsong'); }).join('') + '</div>' +
      '<div class="oh-grid6 oh-only-d">' + list.slice(0, 6).map(function (s, i) { return ohTrackCard(s, i, 'newsong'); }).join('') + '</div>' +
    '</section>';
  }
  function ohPlaylistSection(H) {
    const list = (H.playlists || []).slice(0, 6);
    const head = ohHead('推荐歌单', '根据你的口味', ohMore('全部歌单', ' data-oh-recs-open'));
    if (!list.length) {
      if ((H.failed || []).indexOf('playlists') < 0) return '';
      return '<section class="oh-sec">' + head + ohFailHtml('推荐歌单加载失败') + '</section>';
    }
    return '<section class="oh-sec">' + head + '<div class="oh-plgrid">' + list.map(ohPlCard).join('') + '</div></section>';
  }
  function ohChartsSection(H) {
    const charts = H.charts || [];
    const partial = charts.length > 0 && (H.failed || []).indexOf('charts') >= 0;
    const head = ohHead('排行榜', '实时热度', ohMore('完整排行榜', ' data-ol-nav="charts"'));
    if (!charts.length) {
      if ((H.failed || []).indexOf('charts') < 0) return '';
      return '<section class="oh-sec">' + head + ohFailHtml('排行榜加载失败') + '</section>';
    }
    return '<section class="oh-sec">' + head +
      (partial ? '<div class="oh-note">部分排行榜加载失败，已显示可用的排行榜</div>' : '') +
      '<div class="oh-charts">' + charts.map(function (c) { return ohChartCard(c, false); }).join('') + '</div></section>';
  }

  function ohSkelHtml() {
    let tiles = '';
    for (let i = 0; i < 4; i++) tiles += '<i class="oh-sk oh-sk-tile"></i>';
    let rows = '';
    for (let i = 0; i < 4; i++) rows += '<div class="oh-sk-row"><i class="oh-sk oh-sk-cov"></i><span class="oh-sk-lines"><i class="oh-sk oh-sk-l1"></i><i class="oh-sk oh-sk-l2"></i></span></div>';
    return '<div class="oh-home oh-skel" aria-label="正在加载推荐内容">' +
      '<div class="oh-sk-hero"><i class="oh-sk oh-sk-hero-card"></i><i class="oh-sk oh-sk-hero-card hm"></i><div class="oh-sk-tiles">' + tiles + '</div></div>' +
      '<div class="oh-sk-rows">' + rows + '</div>' +
    '</div>';
  }

  function onlineHomeHtml() {
    const H = onlineState.home;
    if (onlineState.homeLoading && !H) return ohSkelHtml();
    if (onlineState.homeError && !H) {
      return '<div class="ol-state err"><span>加载失败：' + esc(onlineState.homeError) + '</span>' +
        '<button type="button" class="btn ol-retry" data-ol-retry="home">重试</button></div>';
    }
    if (!H) return ohSkelHtml();
    const recsView = ohRecsView();
    const recsSec = ohRecsSection(recsView);
    const artistsSec = ohArtistsSection(H);
    const lower = (recsSec || artistsSec) ? '<div class="oh-lower">' + recsSec + artistsSec + '</div>' : '';
    return '<div class="oh-home">' +
      ohHeroHtml() +
      ohNewsSection(H) +
      ohPlaylistSection(H) +
      ohChartsSection(H) +
      lower +
      ohAlbumsSection(H) +
    '</div>';
  }

  /* 发现：全部推荐歌单（playlists 接口 30 个；接口失败时回退首页 12 个里的前 6 个不重复） */
  function onlineDiscoverPageHtml() {
    const list = (onlineState.discover && onlineState.discover.length) ? onlineState.discover : ((onlineState.home && onlineState.home.playlists) || []);
    if (onlineState.discoverLoading && !list.length) {
      return '<div class="ol-state"><i class="ol-spin" aria-hidden="true"></i><span>正在加载歌单…</span></div>';
    }
    if (!list.length) {
      if (onlineState.discoverError) {
        return '<div class="ol-state err"><span>加载失败：' + esc(onlineState.discoverError) + '</span>' +
          '<button type="button" class="btn ol-retry" data-ol-retry="discover">重试</button></div>';
      }
      return '<div class="ol-state"><span>暂无可推荐的歌单</span></div>';
    }
    return '<div class="oh-page">' +
      '<div class="oh-discgrid">' + list.map(ohPlCard).join('') + '</div>' +
      (onlineState.discoverError ? '<div class="oh-note">更多歌单加载失败，已显示首页推荐</div>' : '') +
    '</div>';
  }

  /* ── 推荐歌单子页（首页「推荐歌单」瓷贴 / 推荐歌单区块「全部歌单」入口）──
     独立子页：自带叠层顶栏（隐藏 .oh-head），不再复用「发现」页签（手机上是沉浸播放器）。
     数据与「发现」页同源，存 onlineState.discover；歌单详情复用 playlistId */
  function onlineRecListHtml() {
    const list = (onlineState.discover && onlineState.discover.length) ? onlineState.discover : ((onlineState.home && onlineState.home.playlists) || []);
    if (onlineState.discoverLoading && !list.length) {
      return '<div class="ol-state"><i class="ol-spin" aria-hidden="true"></i><span>正在加载歌单…</span></div>';
    }
    if (!list.length) {
      if (onlineState.discoverError) {
        return '<div class="ol-state err"><span>加载失败：' + esc(onlineState.discoverError) + '</span>' +
          '<button type="button" class="btn ol-retry" data-ol-retry="discover">重试</button></div>';
      }
      return '<div class="ol-state"><span>暂无可推荐的歌单</span></div>';
    }
    return '<div class="oh-discgrid">' + list.map(ohPlCard).join('') + '</div>' +
      (onlineState.discoverError ? '<div class="oh-note">更多歌单加载失败，已显示首页推荐</div>' : '');
  }
  function onlineRecPageHtml() {
    return '<div class="ps-wrap">' +
      '<header class="ps-top" data-rl-top>' +
        '<button type="button" class="ps-top-back" data-rl-back aria-label="返回">' + icon('chevron') + '</button>' +
        '<h1 class="ps-top-title">推荐歌单</h1>' +
        '<span class="ps-top-r"><button type="button" class="ps-top-btn" data-rl-refresh aria-label="换一批" title="换一批">' + icon('refresh') + '</button></span>' +
      '</header>' +
      '<div class="ps-page">' + onlineRecListHtml() + '</div>' +
    '</div>';
  }
  function onlineSyncRecChrome() {
    const wrap = onlineRoot();
    if (wrap) wrap.classList.toggle('is-rec', !!onlineState.recOpen);
    paintTabbar();
  }
  function onlineSyncRecTop() {
    const wrap = onlineRoot();
    const top = wrap && wrap.querySelector('.ps-top');
    if (top && refs.view) top.classList.toggle('solid', refs.view.scrollTop > 8);
  }
  function onlineRecTakeFocus(body) {
    if (!onlineState.recFocusPending || !body) return;
    const ae = document.activeElement;
    const lost = !ae || ae === document.body;
    const onBack = !!(ae && ae.classList && ae.classList.contains('ps-top-back'));
    if (!lost && !onBack && body.contains(ae)) return;
    const back = body.querySelector('[data-rl-back]');
    if (back) { try { back.focus({ preventScroll: true }); } catch (e) {} }
    onlineState.recFocusPending = false;
  }
  function onlineResetRec() {
    onlineState.recOpen = false;
    onlineState.recHomeScroll = 0;
    onlineState.recFocusSel = '';
    onlineState.recFocusPending = false;
    onlineSyncRecChrome();
  }
  function onlineOpenRecList() {
    if (state.view !== 'music' || onlineState.recOpen) return;
    closeMenu();
    dvResetSwitch();
    onlineState.recHomeScroll = refs.view ? refs.view.scrollTop : 0;
    let focusSel = '';
    const ae = document.activeElement;
    if (ae && ae.closest && ae.closest('[data-oh-tile="discover"]')) focusSel = '[data-oh-tile="discover"]';
    else if (ae && ae.closest && ae.closest('[data-oh-recs-open]')) focusSel = '[data-oh-recs-open]';
    onlineState.recFocusSel = focusSel;
    onlineState.recOpen = true;
    onlineState.recFocusPending = true;
    onlineSyncRecChrome();
    const fresh = onlineState.discover && (Date.now() - (onlineState.discoverAt || 0)) < 5 * 60 * 1000;
    if (fresh || onlineState.discoverLoading) {
      onlineRenderBody(true);
      if (fresh) onlineState.recFocusPending = false;
    } else {
      onlineLoadDiscover(false);
    }
    odSetScroll(0);
  }
  function onlineCloseRecList() {
    if (!onlineState.recOpen) return false;
    const scroll = onlineState.recHomeScroll || 0;
    const focusSel = onlineState.recFocusSel || '';
    onlineResetRec();
    closeMenu();
    onlineRenderBody(true);
    paintOnlineHead();
    odSetScroll(scroll);
    if (focusSel) {
      const root = onlineRoot();
      const target = root && root.querySelector(focusSel);
      if (target) { try { target.focus({ preventScroll: true }); } catch (e) {} }
    }
    return true;
  }

  /* ── 排行榜页：榜单推荐横滑 + 官方榜 Top3 + 曲风/全球宫格 ──
     数据：rankings 接口（分组元数据 + 官方榜 Top3），详情/播放才按需取完整曲目 */
  const RK_GROUPS = ['recommend', 'official', 'genre', 'global'];

  function rkTheme(v) {
    const s = String(v || '').replace(/[^a-z0-9-]/gi, '');
    return s || 'rap';
  }
  function rkGroupList(group, R) {
    const src = R || onlineState.rankings || {};
    return (RK_GROUPS.indexOf(group) >= 0 && Array.isArray(src[group])) ? src[group] : [];
  }
  function rkFind(group, key) {
    const k = String(key || '');
    return rkGroupList(group).filter(function (x) { return String(x.key || '') === k; })[0] || null;
  }
  function rkPlayIcon() {
    return '<svg viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><path d="M2.5 1.2v9.6L11 6 2.5 1.2Z"/></svg>';
  }
  function rkCardHtml(c, group, cls) {
    const key = String(c.key || '');
    const id = String(c.id || '');
    const nm = String(c.name || c.short || '');
    const openAttr = esc(group + ':' + key);
    return '<div class="' + cls + ' rk-g-' + rkTheme(c.theme) + '">' +
      '<button type="button" class="rk-open" data-rk-open="' + openAttr + '" aria-label="查看' + esc(nm) + '">' + esc(c.short || nm) + '</button>' +
      '<button type="button" class="rk-play" data-oh-play="rank-direct" data-rk-id="' + esc(id) + '" data-oh-idx="0" aria-label="播放' + esc(nm) + '">' + rkPlayIcon() + '</button>' +
    '</div>';
  }
  function rkSecHeadHtml(title, withIcon, extra) {
    return '<div class="rk-sec-h">' +
      (withIcon ? '<span class="rk-sec-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19V9"></path><path d="M10 19V5"></path><path d="M16 19v-7"></path><path d="M22 19V8"></path></svg></span>' : '') +
      '<h2>' + esc(title) + '</h2>' + (extra || '') +
    '</div>';
  }
  function rkOfficialCardHtml(c) {
    const list = (Array.isArray(c.tracks) ? c.tracks : []).slice(0, 3);
    const nm = String(c.name || c.short || '');
    const key = String(c.key || '');
    const openAttr = esc('official:' + key);
    const rows = list.map(function (t, i) {
      const mid = String(t.id || '');
      const artists = (t.artist || []).join(' / ') || '未知歌手';
      return '<button type="button" class="rk-row" data-oh-play="rank-official" data-rk-key="' + esc(key) + '" data-oh-idx="' + i + '" data-oh-track data-ol-id="music:netease:' + esc(mid) + '" aria-label="播放：' + esc((t.name || '') + ' - ' + artists) + '">' +
        '<span class="rk-rank rk-r' + (i + 1) + '">' + (i + 1) + '</span>' +
        '<span class="rk-row-t"><b>' + esc(t.name || '') + '</b><em> - ' + esc(artists) + '</em></span>' +
      '</button>';
    }).join('');
    const first = list[0] || { name: nm };
    return '<article class="rk-off">' +
      '<div class="rk-off-h">' +
        '<button type="button" class="rk-off-title" data-rk-open="' + openAttr + '" aria-label="查看' + esc(nm) + '"><h3>' + esc(c.short || nm) + '</h3></button>' +
        '<div class="rk-off-meta">' +
          '<span class="rk-off-sub">' + esc(c.sub || '') + '</span>' +
          '<button type="button" class="rk-round" data-oh-play="rank-direct" data-rk-id="' + esc(c.id || '') + '" aria-label="播放' + esc(nm) + '">' + icon('play') + '</button>' +
        '</div>' +
      '</div>' +
      '<div class="rk-off-body">' +
        '<button type="button" class="rk-off-art" data-rk-open="' + openAttr + '" tabindex="-1" aria-hidden="true">' + ohCoverHtml(first, 'rk-off-cov') + '</button>' +
        '<div class="rk-off-rows">' + rows + '</div>' +
      '</div>' +
    '</article>';
  }
  function onlineChartsPageHtml() {
    const R = onlineState.rankings;
    if (!R) {
      if (onlineState.rankingsError) {
        return '<div class="ol-state err"><span>排行榜加载失败：' + esc(onlineState.rankingsError) + '</span>' +
          '<button type="button" class="btn ol-retry" data-ol-retry="rankings">重试</button></div>';
      }
      return '<div class="ol-state"><i class="ol-spin" aria-hidden="true"></i><span>正在加载排行榜…</span></div>';
    }
    const rec = rkGroupList('recommend', R);
    const off = rkGroupList('official', R);
    const genre = rkGroupList('genre', R);
    const global = rkGroupList('global', R);
    const offFailed = (R.failed || []).indexOf('official') >= 0;
    if (!rec.length && !off.length && !genre.length && !global.length) {
      return '<div class="ol-state err"><span>暂无排行榜数据</span>' +
        '<button type="button" class="btn ol-retry" data-ol-retry="rankings">重试</button></div>';
    }
    let html = '<div class="rk-page">';
    if (rec.length) {
      html += '<section class="rk-sec">' + rkSecHeadHtml('榜单推荐') +
        '<div class="rk-recs" aria-label="榜单推荐，可左右滑动">' + rec.map(function (c) { return rkCardHtml(c, 'recommend', 'rk-rec'); }).join('') + '</div>' +
      '</section>';
    }
    if (off.length || offFailed) {
      let offBody = '';
      if (off.length) offBody += '<div class="rk-off-list">' + off.map(rkOfficialCardHtml).join('') + '</div>';
      if (offFailed) offBody += '<div class="rk-fail"><span>' + (off.length ? '部分排行榜加载失败，已显示可用的排行榜' : '官方榜加载失败') + '</span><button type="button" class="btn ol-retry" data-ol-retry="rankings">重试</button></div>';
      html += '<section class="rk-sec">' + rkSecHeadHtml('官方榜', true) + offBody + '</section>';
    }
    if (genre.length) {
      const more = onlineState.rankingsMore;
      const moreBtn = genre.length > 6
        ? '<button type="button" class="rk-more" data-rk-more aria-expanded="' + (more ? 'true' : 'false') + '" aria-controls="rkGenreGrid">' + (more ? '收起' : '更多') +
            '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4.2 2.4 3.6 3.6-3.6 3.6"></path></svg></button>'
        : '';
      html += '<section class="rk-sec">' + rkSecHeadHtml('曲风榜', false, moreBtn) +
        '<div class="rk-grid' + (more ? ' is-more' : '') + '" id="rkGenreGrid">' +
          genre.map(function (c, i) { return rkCardHtml(c, 'genre', 'rk-tile' + (i >= 6 ? ' rk-tile-extra' : '')); }).join('') +
        '</div>' +
      '</section>';
    }
    if (global.length) {
      html += '<section class="rk-sec">' + rkSecHeadHtml('全球榜') +
        '<div class="rk-grid">' +
          global.map(function (c) { return rkCardHtml(c, 'global', 'rk-tile rk-tile-gl'); }).join('') +
        '</div>' +
      '</section>';
    }
    return html + '</div>';
  }

  function cdFmtDate(ms) {
    const n = Number(ms) || 0;
    if (!n) return '';
    /* 接口时间戳按北京时间展示，不随设备时区漂移（跨零点差一天） */
    const d = new Date(n + 8 * 3600 * 1000);
    if (!isFinite(d.getTime())) return '';
    return (d.getUTCMonth() + 1) + '月' + d.getUTCDate() + '日';
  }
  function cdFmtTotalDur(tracks) {
    let ms = 0;
    (tracks || []).forEach(function (t) { ms += Number(t.duration || 0) || 0; });
    const min = Math.round(ms / 60000);
    if (min <= 0) return '';
    if (min < 60) return min + ' 分钟';
    const h = Math.floor(min / 60);
    const m = min % 60;
    return h + ' 小时' + (m ? ' ' + m + ' 分' : '');
  }
  function cdStatHtml(kind, value, label) {
    const svgs = {
      share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V4"></path><path d="m7.5 8.5 4.5-4.5 4.5 4.5"></path><path d="M5 14v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4"></path></svg>',
      comment: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 13a7 7 0 0 1-7 7H6l-3 2 1.5-4.5A8 8 0 1 1 20 13Z"></path></svg>',
      save: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="4"></rect><path d="M12 8v8M8 12h8"></path></svg>'
    };
    return '<div class="cd-stat" aria-label="' + label + ' ' + value + '">' + (svgs[kind] || '') + '<span>' + esc(value) + '</span></div>';
  }
  function cdStackHtml(tracks, title) {
    const pick = function (i) { return tracks[i] || { name: title || '榜' }; };
    return '<div class="cd-stack" aria-hidden="true">' +
      '<span class="cd-st l">' + ohCoverHtml(pick(1), 'cd-st-cov') + '</span>' +
      '<span class="cd-st r">' + ohCoverHtml(pick(2), 'cd-st-cov') + '</span>' +
      '<span class="cd-st main">' + ohCoverHtml(pick(0), 'cd-st-cov') + '</span>' +
    '</div>';
  }
  function cdHeroHtml(meta, pl) {
    const tracks = (pl && Array.isArray(pl.tracks)) ? pl.tracks : [];
    const title = (pl && pl.name) || meta.name || meta.short || '排行榜';
    const bits = ['<span class="cd-src-ic" aria-hidden="true">' + icon('music') + '</span><span>' + esc((pl && pl.creator) || '网易云音乐') + '</span>'];
    if (pl && Number(pl.playCount) > 0) bits.push('<i>·</i><span>' + esc(onlineFmtCount(pl.playCount)) + ' 次播放</span>');
    const dt = pl ? cdFmtDate(pl.updateTime) : '';
    if (dt) bits.push('<i>·</i><span>最近更新 ' + esc(dt) + '</span>');
    let stats = '';
    if (pl) {
      const pills = [];
      if (Number(pl.shareCount) > 0) pills.push(cdStatHtml('share', String(Math.round(pl.shareCount)), '分享'));
      if (Number(pl.commentCount) > 0) pills.push(cdStatHtml('comment', String(Math.round(pl.commentCount)), '评论'));
      if (Number(pl.subscribedCount) > 0) pills.push(cdStatHtml('save', onlineFmtCount(pl.subscribedCount), '收藏'));
      if (pills.length) stats = '<div class="cd-stats">' + pills.join('') + '</div>';
    }
    return '<header class="cd-hero">' +
      '<div class="cd-top">' +
        '<button type="button" class="cd-back" data-cd-back aria-label="返回排行榜">' + icon('chevron') + '</button>' +
        '<span class="cd-top-label">排行榜</span>' +
      '</div>' +
      cdStackHtml(tracks, title) +
      '<h1 class="cd-name">' + esc(title) + '</h1>' +
      '<div class="cd-meta">' + bits.join('') + '</div>' +
      stats +
    '</header>';
  }
  function cdAllLiked(tracks) {
    return tracks.length > 0 && tracks.every(function (t) { return FM.online.isLiked(t.id); });
  }
  function cdActionsHtml(tracks) {
    const count = tracks.length;
    const disabled = !count;
    const all = cdAllLiked(tracks);
    const dur = cdFmtTotalDur(tracks);
    const sub = count ? (count + ' 首' + (dur ? ' · ' + dur : '')) : '暂无歌曲';
    return '<div class="cd-actions">' +
      '<button type="button" class="cd-playall" data-oh-play="rank-detail" data-oh-idx="0"' + (disabled ? ' disabled' : '') + ' aria-label="播放全部' + (count ? ' ' + count + ' 首' : '') + '">' + icon('play') + '</button>' +
      '<div class="cd-act-txt"><b>播放全部</b><em>' + esc(sub) + '</em></div>' +
      '<button type="button" class="cd-act cd-likeall' + (all ? ' on' : '') + '" data-cd-likeall' + (disabled ? ' disabled' : '') + ' aria-label="' + (all ? '取消收藏全部' : '收藏全部') + '" aria-pressed="' + (all ? 'true' : 'false') + '" title="' + (all ? '取消收藏全部' : '收藏全部') + '">' + icon(all ? 'heart-fill' : 'heart') + '</button>' +
      '<button type="button" class="cd-act" data-cd-queueall' + (disabled ? ' disabled' : '') + ' aria-label="全部加入播放队列" title="全部加入播放队列">' + icon('queue-add') + '</button>' +
    '</div>';
  }
  function cdRowsHtml(tracks) {
    return tracks.map(function (t, i) {
      const mid = String(t.id || '');
      const artists = (t.artist || []).join(' / ') || '未知歌手';
      const album = String(t.album || '');
      const sub = artists + (album ? ' - ' + album : '');
      const top = i < 3;
      const rankCls = top ? ' rk-r' + (i + 1) : '';
      return '<div class="cd-row' + (top ? ' top' : '') + '" role="listitem" data-oh-track data-ol-id="music:netease:' + esc(mid) + '">' +
        '<button type="button" class="cd-row-main" data-oh-play="rank-detail" data-oh-idx="' + i + '" aria-label="播放：' + esc((t.name || '') + ' - ' + sub) + '">' +
          '<span class="cd-idx"><span class="cd-idx-n' + rankCls + '">' + (i + 1) + '</span><span class="cd-eq" aria-hidden="true"><i></i><i></i><i></i></span></span>' +
          '<span class="cd-cov-wrap">' + ohCoverHtml(t, 'cd-track-cov') + '</span>' +
          '<span class="cd-m"><b>' + esc(t.name || '') + '</b><em>' + esc(sub) + '</em></span>' +
        '</button>' +
        '<button type="button" class="cd-row-more" data-cd-more="' + i + '" aria-label="更多操作：' + esc(t.name || '') + '" title="更多操作">' + icon('more') + '</button>' +
      '</div>';
    }).join('');
  }
  function onlineChartPageHtml() {
    const meta = onlineState.chartMeta || {};
    const pl = (onlineState.chartDetail && String(onlineState.chartDetail.id) === String(onlineState.chartId)) ? onlineState.chartDetail : null;
    let sheet = '';
    if (!pl) {
      if (onlineState.chartError) {
        sheet = '<div class="ol-state err"><span>榜单加载失败：' + esc(onlineState.chartError) + '</span>' +
          '<button type="button" class="btn ol-retry" data-ol-retry="chart">重试</button></div>';
      } else {
        sheet = '<div class="ol-state"><i class="ol-spin" aria-hidden="true"></i><span>正在加载' + esc(meta.short || meta.name || '排行榜') + '…</span></div>';
      }
    } else {
      const tracks = Array.isArray(pl.tracks) ? pl.tracks : [];
      if (!tracks.length) sheet = '<div class="ol-state"><span>这个榜暂时没有歌曲</span></div>';
      else sheet = cdActionsHtml(tracks) + '<div class="cd-list" role="list" aria-label="榜单曲目">' + cdRowsHtml(tracks) + '</div>';
    }
    return '<div class="cd-page theme-' + rkTheme(meta.theme) + '">' + cdHeroHtml(meta, pl) +
      '<section class="cd-sheet" aria-label="榜单歌曲">' + sheet + '</section></div>';
  }

  /* ══════════════════════════════════════════════════════════
     歌手页 / 歌手详情页（设计见 plan/artist-page-mockup.html）
     入口：首页瓷贴「热门歌手」打开独立子页；「歌手」页签内联同一套列表
     数据：artist/list（地区/类型）→ artist/top/song（热门 50 首）+ artist/albums（专辑）
     ══════════════════════════════════════════════════════════ */
  const OA_AREAS = [[-1, '全部'], [7, '华语'], [96, '欧美'], [8, '日本'], [16, '韩国']];
  const OA_TYPES = [[-1, '全部'], [1, '男'], [2, '女'], [3, '组合']];
  const OA_KINDS = [['all', '全部'], ['album', '专辑'], ['single', '单曲'], ['ep', 'EP'], ['other', '其他']];

  function oaEmptyDetail() {
    return { hot: [], albums: [], loading: false, hotError: '', albumsError: '', albumKind: 'all', albumSort: 'time' };
  }
  function oaFmtTotal(ms) {
    const total = Number(ms) || 0;
    if (!total) return '';
    const m = Math.max(1, Math.round(total / 60000));
    const h = Math.floor(m / 60), mm = m % 60;
    if (h) return h + ' 小时' + (mm ? ' ' + mm + ' 分钟' : '');
    return mm + ' 分钟';
  }
  function oaPad2(n) { return (n < 10 ? '0' : '') + n; }
  function oaDate(ts) {
    const t = Number(ts) || 0;
    if (!t) return '';
    const d = new Date(t);
    return d.getFullYear() + '-' + oaPad2(d.getMonth() + 1) + '-' + oaPad2(d.getDate());
  }
  function oaAlbumKind(a) {
    const n = Number((a && a.size) || 0);
    if (n <= 0) return 'other';
    if (n <= 2) return 'single';
    if (n <= 6) return 'ep';
    return 'album';
  }
  function oaKindLabel(k) {
    const hit = OA_KINDS.filter(function (o) { return o[0] === k; })[0];
    return hit ? hit[1] : '';
  }
  function oaAlias(a) {
    const v = a && a.alias;
    if (Array.isArray(v)) return v.map(String).filter(Boolean).join(' / ');
    return String(v || '');
  }
  function oaCounts(a) {
    const songs = Number((a && (a.musicSize || a.songs)) || 0);
    const albums = Number((a && (a.albumSize || a.albums)) || 0);
    return (songs || albums) ? '单曲 <b>' + onlineFmtCount(songs) + '</b><i>·</i>专辑 <b>' + onlineFmtCount(albums) + '</b>' : '';
  }

  function oaChips(kind, opts, cur) {
    return opts.map(function (o) {
      const on = Number(o[0]) === Number(cur);
      return '<button type="button" class="oa-chip' + (on ? ' on' : '') + '" data-oa-' + kind + '="' + o[0] + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(o[1]) + '</button>';
    }).join('');
  }

  function oaTopHtml(overlay) {
    const detail = !!onlineState.artistId;
    const title = detail
      ? String((onlineState.artist && onlineState.artist.name) || '歌手')
      : (onlineState.artistFav ? '我收藏的' : '歌手');
    const right = detail
      ? '<button type="button" class="oa-tb" data-oa-search aria-label="搜索该歌手">' + icon('search') + '</button>' +
        '<button type="button" class="oa-tb" data-oa-more aria-label="更多操作" aria-haspopup="menu">' + icon('more') + '</button>'
      : '<button type="button" class="oa-tb" data-oa-search aria-label="搜索歌手">' + icon('search') + '</button>';
    return '<header class="oa-top ' + (overlay ? 'is-over' : 'always') + '" data-oa-top>' +
      '<button type="button" class="oa-tb oa-back" data-oa-back aria-label="返回">' + icon('chevron') + '</button>' +
      '<span class="oa-top-title">' + esc(title) + '</span>' +
      '<span class="oa-top-r">' + right + '</span>' +
    '</header>';
  }

  function oaIsFollowed(id) {
    const key = String(id || '');
    return !!(key && onlineState.artistFollow && onlineState.artistFollow.ids && onlineState.artistFollow.ids[key]);
  }
  function oaFollowInner(on, busy) {
    const label = busy ? '处理中…' : (on ? '已关注' : '关注');
    return icon(on ? 'check' : 'plus') + '<span>' + label + '</span>';
  }
  function oaFollowBtnHtml(a) {
    const id = String(a.id || '');
    const nm = String(a.name || '');
    const on = oaIsFollowed(id);
    const busy = !!onlineState.artistFollow.busy[id];
    return '<button type="button" class="oa-follow-btn' + (on ? ' on' : '') + '" data-oa-follow-list="' + esc(id) + '" data-oa-name="' + esc(nm) + '" aria-pressed="' + (on ? 'true' : 'false') + '" aria-label="' + (on ? '取消关注 ' : '关注 ') + esc(nm) + '" title="' + (on ? '已关注，点击取消关注' : '关注该歌手') + '"' + (busy ? ' disabled' : '') + '>' +
      oaFollowInner(on, busy) +
    '</button>';
  }
  function oaPaintFollowState() {
    const wrap = onlineRoot();
    if (!wrap) return;
    const st = onlineState.artistFollow || {};
    const ids = st.ids || {};
    const busy = st.busy || {};
    U.$$('[data-oa-follow-list]', wrap).forEach(function (btn) {
      const id = btn.getAttribute('data-oa-follow-list') || '';
      const on = !!ids[id];
      const bz = !!busy[id];
      const nm = btn.getAttribute('data-oa-name') || '';
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.disabled = bz;
      btn.innerHTML = oaFollowInner(on, bz);
      btn.setAttribute('aria-label', (on ? '取消关注 ' : '关注 ') + nm);
      btn.title = on ? '已关注，点击取消关注' : '关注该歌手';
    });
    const det = wrap.querySelector('[data-oa-follow]');
    if (det) {
      const id = String(onlineState.artistId || '');
      const on = !!ids[id];
      const bz = !!busy[id];
      det.classList.toggle('on', on);
      det.setAttribute('aria-pressed', on ? 'true' : 'false');
      det.disabled = bz;
      det.innerHTML = (on ? icon('check') : '') + '<span>' + (bz ? '处理中…' : (on ? '已关注' : '关注')) + '</span>';
    }
  }
  async function onlineLoadArtistFollows(opts) {
    const st = onlineState.artistFollow;
    const force = !!(opts && opts.force);
    if (st.loading) return;
    if (!force && st.at && (Date.now() - st.at) < 5 * 60 * 1000) return;
    const seq = ++st.seq;
    st.loading = true;
    let val = null;
    let err = null;
    try {
      val = await FM.online.artistFollows({ refresh: force });
    } catch (e) {
      err = e;
    }
    if (seq === st.seq) {
      if (val) {
        const map = {};
        ((val && val.ids) || []).forEach(function (id) { map[String(id)] = 1; });
        st.ids = map;
        st.error = '';
      } else {
        st.error = (err && err.message) || '关注信息加载失败';
      }
      st.at = Date.now();
      st.loading = false;
    }
    oaPaintFollowState();
  }
  async function oaToggleFollow(id, name) {
    const key = String(id || '');
    if (!key) return;
    const st = onlineState.artistFollow;
    if (st.busy[key]) return;
    const next = !oaIsFollowed(key);
    st.busy[key] = 1;
    oaPaintFollowState();
    try {
      await FM.online.artistFollow(key, next);
      if (next) st.ids[key] = 1; else delete st.ids[key];
      st.seq++;
      st.loading = false;
      st.at = Date.now();
      st.error = '';
      toast(next ? '已关注' + (name ? ' ' + name : '') : '已取消关注' + (name ? ' ' + name : ''));
    } catch (e) {
      toast((e && e.message) || (next ? '关注失败' : '取消关注失败'));
    }
    delete st.busy[key];
    oaPaintFollowState();
  }

  function oaArtistRowHtml(a) {
    const id = String(a.id || '');
    const alias = oaAlias(a);
    const counts = oaCounts(a);
    return '<div class="oa-row" role="listitem" data-oa-row="' + esc(id) + '">' +
      '<button type="button" class="oa-row-main" data-oa-open="' + esc(id) + '" aria-label="查看歌手：' + esc(a.name || '') + '">' +
        ohCoverHtml(a, 'oa-avatar') +
        '<span class="oa-info">' +
          '<span class="oa-name"><b>' + esc(a.name || '') + '</b>' + (alias ? '<em>(' + esc(alias) + ')</em>' : '') + '</span>' +
          '<span class="oa-stats">' + (counts || '网易云歌手') + '</span>' +
        '</span>' +
      '</button>' +
      oaFollowBtnHtml(a) +
    '</div>';
  }

  function oaArtistListBody() {
    const fav = !!onlineState.artistFav;
    const st = onlineState.artistListState;
    const items = fav ? FM.online.likedArtists() : (st.items || []);
    let listHtml;
    if (fav) {
      listHtml = items.length
        ? '<div class="oa-list" role="list" aria-label="我收藏的歌手">' + items.map(oaArtistRowHtml).join('') + '</div>'
        : '<div class="ol-state"><span>还没有收藏的歌手，去热门歌手看看</span></div>';
    } else if (st.loading && !items.length) {
      listHtml = '<div class="ol-state"><i class="ol-spin" aria-hidden="true"></i><span>正在加载歌手…</span></div>';
    } else if (st.error && !items.length) {
      listHtml = '<div class="ol-state err"><span>加载失败：' + esc(st.error) + '</span><button type="button" class="btn ol-retry" data-oa-retry="list">重试</button></div>';
    } else if (!items.length) {
      listHtml = '<div class="ol-state"><span>当前筛选下暂无歌手</span></div>';
    } else {
      listHtml = '<div class="oa-list" role="list" aria-label="热门歌手">' + items.map(oaArtistRowHtml).join('') + '</div>';
    }
    const filters = fav ? '' :
      '<div class="oa-filters">' +
        '<div class="oa-chips" role="group" aria-label="地区">' + oaChips('area', OA_AREAS, onlineState.artistFilter.area) + '</div>' +
        '<div class="oa-chips" role="group" aria-label="类型">' + oaChips('type', OA_TYPES, onlineState.artistFilter.type) + '</div>' +
      '</div>';
    return '<div class="oa-fav-row">' +
        '<button type="button" class="oa-fav-link" data-oa-fav aria-label="' + (fav ? '返回热门歌手' : '查看我收藏的歌手') + '">' +
          (fav ? '‹ 返回热门歌手' : '我收藏的' + icon('chevron')) +
        '</button>' +
      '</div>' +
      filters +
      '<div class="oa-sec-head"><h2>' + (fav ? '我收藏的歌手' : '热门') + '</h2></div>' +
      listHtml +
      (fav || !items.length ? '' : (st.more
        ? '<div class="oa-end oa-more-wrap"><button type="button" class="btn oa-more-btn" data-oa-more-list' + (st.loading ? ' disabled' : '') + '>' + (st.loading ? '正在加载…' : '加载更多歌手') + '</button></div>'
        : '<div class="oa-end">已展示 ' + items.length + ' 位歌手</div>'));
  }

  function oaSongRowHtml(item, i) {
    const id = String(item.id != null ? item.id : '');
    const liked = !!id && FM.online.isLiked(id);
    const album = String(item.album || '');
    const tag = Number(item.fee) === 1 ? '<i class="oa-tag vip">VIP</i>' : '';
    return '<div class="oa-song" role="listitem" data-oa-track data-ol-id="music:netease:' + esc(id) + '">' +
      '<span class="oa-rank" aria-hidden="true">' + (i + 1) + '</span>' +
      '<button type="button" class="oa-song-main" data-oa-playsong="' + i + '" aria-label="播放：' + esc(item.name || '') + '">' +
        '<span class="oa-song-cov">' + ohCoverHtml(item) + '</span>' +
        '<span class="oa-song-meta">' +
          '<span class="oa-song-t"><b>' + esc(item.name || '') + '</b>' + tag + '</span>' +
          '<span class="oa-song-s">' + (album ? '专辑《' + esc(album) + '》' : '') + '</span>' +
        '</span>' +
      '</button>' +
      '<button type="button" class="oa-song-btn like' + (liked ? ' on' : '') + '" data-oa-like="' + esc(id) + '" aria-label="' + (liked ? '取消收藏' : '收藏') + '" aria-pressed="' + (liked ? 'true' : 'false') + '">' + icon(liked ? 'heart-fill' : 'heart') + '</button>' +
      '<button type="button" class="oa-song-btn more" data-oa-more-song="' + i + '" aria-label="更多操作：' + esc(item.name || '') + '" title="更多操作">' + icon('more') + '</button>' +
    '</div>';
  }

  function oaMusicTabHtml() {
    const st = onlineState.artistDetailState;
    const hot = st.hot || [];
    const total = hot.reduce(function (acc, x) { return acc + Number(x.duration || 0); }, 0);
    const sub = hot.length
      ? hot.length + ' 首' + (total ? ' · ' + oaFmtTotal(total) : '')
      : (st.loading ? '正在加载热门歌曲…' : '暂无热门歌曲');
    const head = '<div class="oa-playhead">' +
        '<button type="button" class="oa-playall" data-oa-playhot aria-label="播放热门歌曲"' + (hot.length ? '' : ' disabled') + '>' + icon('play') + '</button>' +
        '<div class="oa-playhead-txt"><b>播放热门歌曲</b><em>' + esc(sub) + '</em></div>' +
      '</div>';
    let listHtml;
    if (st.loading && !hot.length) {
      listHtml = '<div class="ol-state"><i class="ol-spin" aria-hidden="true"></i><span>正在加载热门歌曲…</span></div>';
    } else if (st.hotError && !hot.length) {
      listHtml = '<div class="ol-state err"><span>' + esc(st.hotError) + '</span><button type="button" class="btn ol-retry" data-oa-retry="detail">重试</button></div>';
    } else if (!hot.length) {
      listHtml = '<div class="ol-state"><span>这位歌手暂时没有可播放的热门歌曲</span></div>';
    } else {
      listHtml = '<div class="oa-songs" role="list" aria-label="热门歌曲">' + hot.map(oaSongRowHtml).join('') + '</div>' +
        '<div class="oa-end">已展示全部 ' + hot.length + ' 首</div>';
    }
    return head + listHtml;
  }

  function oaAlbumRowHtml(a) {
    const kind = oaAlbumKind(a);
    const size = Number(a.size || 0);
    const date = oaDate(a.publishTime);
    return '<div class="oa-album" role="listitem">' +
      '<button type="button" class="oa-album-main" data-oa-album="' + esc(a.id || '') + '" aria-label="播放专辑：' + esc(a.name || '') + '">' +
        '<span class="oa-album-cov" aria-hidden="true"><i class="oa-disc"></i>' + ohCoverHtml(a) + '</span>' +
        '<span class="oa-album-info">' +
          '<span class="oa-album-t"><b>' + esc(a.name || '') + '</b><i class="oa-atag">' + esc(oaKindLabel(kind)) + '</i></span>' +
          '<span class="oa-album-s">' + (size ? '<span class="tnum">' + size + '</span> 首' : '—') + (date ? '<span class="sep">·</span><span class="tnum">' + esc(date) + '</span>' : '') + '</span>' +
        '</span>' +
      '</button>' +
    '</div>';
  }

  function oaAlbumTabHtml() {
    const st = onlineState.artistDetailState;
    const all = st.albums || [];
    const kind = st.albumKind || 'all';
    const list = all.filter(function (a) { return kind === 'all' || oaAlbumKind(a) === kind; });
    const sorted = list.slice().sort(function (a, b) {
      if (st.albumSort === 'name') return String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hans-CN');
      return Number(b.publishTime || 0) - Number(a.publishTime || 0);
    });
    const chips = '<div class="oa-kinds"><div class="oa-chips" role="group" aria-label="作品类型">' +
        OA_KINDS.map(function (o) {
          const on = o[0] === kind;
          return '<button type="button" class="oa-chip' + (on ? ' on' : '') + '" data-oa-kind="' + o[0] + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(o[1]) + '</button>';
        }).join('') +
      '</div></div>';
    const sortbar = '<div class="oa-sortbar">' +
        '<span class="oa-sort">' + (st.albumSort === 'name' ? '按名称排序' : '按时间排序') + ' <b>' + list.length + '</b></span>' +
        '<button type="button" class="oa-sort-btn" data-oa-sort aria-label="切换排序：按时间 / 按名称" title="切换排序">' +
          '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.6 19V5.4m0 0L5.2 8.8m3.4-3.4 3.4 3.4M15.4 5v13.6m0 0 3.4-3.4m-3.4 3.4-3.4-3.4"/></svg>' +
        '</button>' +
      '</div>';
    let listHtml;
    if (st.loading && !all.length) {
      listHtml = '<div class="ol-state"><i class="ol-spin" aria-hidden="true"></i><span>正在加载专辑…</span></div>';
    } else if (st.albumsError && !all.length) {
      listHtml = '<div class="ol-state err"><span>' + esc(st.albumsError) + '</span><button type="button" class="btn ol-retry" data-oa-retry="detail">重试</button></div>';
    } else if (!all.length) {
      listHtml = '<div class="ol-state"><span>这位歌手暂时没有收录专辑</span></div>';
    } else if (!sorted.length) {
      listHtml = '<div class="ol-state"><span>该分类下暂无作品</span></div>';
    } else {
      listHtml = '<div class="oa-albums" role="list" aria-label="专辑列表">' + sorted.map(oaAlbumRowHtml).join('') + '</div>' +
        '<div class="oa-end">已展示 ' + sorted.length + ' 张作品</div>';
    }
    return chips + sortbar + listHtml;
  }

  function oaDetailHtml() {
    const a = onlineState.artist || {};
    const st = onlineState.artistDetailState;
    const followed = !!a.id && oaIsFollowed(a.id);
    const followBusy = !!a.id && !!onlineState.artistFollow.busy[String(a.id)];
    const name = String(a.name || '歌手');
    const pic = FM.online.picFor(a.pic || '', '800y800');
    const seed = 'oa' + (onlineSeed(name) % 10);
    const counts = oaCounts(a);
    const alias = oaAlias(a);
    const meta = counts ? counts : (alias ? esc(alias) : '网易云歌手');
    const hero = '<section class="oa-hero ' + seed + (pic ? ' has-photo' : '') + '" aria-label="' + esc(name) + '">' +
        (pic ? '<img class="oa-hero-img" src="' + esc(pic) + '" alt="" referrerpolicy="no-referrer">' : '') +
        '<span class="oa-hero-init" aria-hidden="true">' + esc(U.initials(name, true)) + '</span>' +
        '<div class="oa-hero-body">' +
          '<h1>' + esc(name) + '</h1>' +
          '<span class="oa-hero-meta">' + meta + '</span>' +
          '<div class="oa-acts">' +
            '<button type="button" class="oa-act' + (followed ? ' on' : '') + '" data-oa-follow aria-pressed="' + (followed ? 'true' : 'false') + '"' + (followBusy ? ' disabled' : '') + '>' + (followed ? icon('check') : '') + '<span>' + (followBusy ? '处理中…' : (followed ? '已关注' : '关注')) + '</span></button>' +
            '<button type="button" class="oa-act" data-oa-playhot' + (st.hot.length ? '' : ' disabled') + '>播放热门</button>' +
          '</div>' +
        '</div>' +
      '</section>';
    const tabs = '<div class="oa-tabs" role="tablist" aria-label="歌手内容">' +
        '<button type="button" class="oa-tab' + (onlineState.artistTab === 'music' ? ' on' : '') + '" role="tab" aria-selected="' + (onlineState.artistTab === 'music' ? 'true' : 'false') + '" data-oa-tab="music">音乐</button>' +
        '<button type="button" class="oa-tab' + (onlineState.artistTab === 'album' ? ' on' : '') + '" role="tab" aria-selected="' + (onlineState.artistTab === 'album' ? 'true' : 'false') + '" data-oa-tab="album">专辑</button>' +
      '</div>';
    const body = onlineState.artistTab === 'album' ? oaAlbumTabHtml() : oaMusicTabHtml();
    return oaTopHtml(true) +
      '<div class="oa-detail">' + hero +
        '<section class="oa-sheet" aria-label="歌手作品">' + tabs + body + '</section>' +
      '</div>';
  }

  function onlineArtistPageHtml() {
    return onlineState.artistId ? oaDetailHtml() : oaTopHtml(false) + '<div class="oa-page">' + oaArtistListBody() + '</div>';
  }

  /* 「歌手」页签内联版：不重复画顶栏（页签顶栏还在），只出筛选 + 列表 */
  function onlineArtistsPageHtml() {
    return '<div class="oa-page oa-page-inline">' + oaArtistListBody() + '</div>';
  }

  /* ── 歌手页：数据与开关 ── */
  function oaPageVisible() {
    if (state.view !== 'music') return false;
    if (onlineState.artistOpen) return true;
    return (onlineState.navTab || '') === 'artists' && onlineState.tab === 'discover' && !onlineState.playlistId && !onlineState.dailyOpen;
  }
  function oaTakeFocus(body) {
    if (!onlineState.artistFocusPending) return;
    onlineState.artistFocusPending = false;
    if (!body) return;
    const back = body.querySelector('[data-oa-back]');
    if (back) { try { back.focus({ preventScroll: true }); } catch (e) {} }
  }
  function onlineSyncArtistChrome() {
    const wrap = onlineRoot();
    if (wrap) wrap.classList.toggle('is-artist', !!onlineState.artistOpen);
    paintTabbar();
  }
  function onlineSyncArtistTop() {
    const wrap = onlineRoot();
    const top = wrap && wrap.querySelector('.oa-top');
    if (!top || !refs.view) return;
    if (top.classList.contains('always')) return;
    top.classList.toggle('solid', refs.view.scrollTop > 260);
  }
  function oaRenderKeepScroll() {
    if (state.view !== 'music') return;
    const top = refs.view ? refs.view.scrollTop : 0;
    onlineRenderBody(true);
    odSetScroll(top);
    onlineSyncArtistTop();
  }

  async function onlineLoadArtistList(opts) {
    const st = onlineState.artistListState;
    const o = opts || {};
    const append = !!o.append;
    if (!append) onlineLoadArtistFollows({});
    const seq = ++st.seq;
    st.loading = true;
    if (!append) {
      st.error = '';
      if (o.resetScroll) { st.items = []; st.more = false; }
    }
    if (!st.items.length) {
      onlineRenderBody(true);
      if (o.resetScroll) odSetScroll(0);
    }
    try {
      const r = await FM.online.artistList({
        area: onlineState.artistFilter.area,
        type: onlineState.artistFilter.type,
        limit: append ? 40 : 60,
        offset: append ? st.items.length : 0,
        refresh: !!o.force
      });
      if (seq !== st.seq) return;
      const items = (r && r.items) || [];
      if (append) {
        const seen = {};
        st.items.forEach(function (x) { seen[String(x.id)] = 1; });
        st.items = st.items.concat(items.filter(function (x) { return !seen[String(x.id)]; }));
      } else {
        st.items = items;
      }
      st.more = !!(r && r.more) && items.length > 0;
      st.at = Date.now();
    } catch (e) {
      if (seq !== st.seq) return;
      if (append) { st.more = false; toast('加载失败：' + ((e && e.message) || '网络异常')); }
      else st.error = (e && e.message) || '网络异常';
    }
    if (seq !== st.seq) return;
    st.loading = false;
    if (oaPageVisible() && !onlineState.artistId && !onlineState.artistFav) {
      const top = refs.view ? refs.view.scrollTop : 0;
      onlineRenderBody(true);
      odSetScroll(o.resetScroll ? 0 : top);
      oaMaybeLoadMore();
    }
  }

  function oaListOnScreen() {
    if (state.view !== 'music' || onlineState.artistId || onlineState.artistFav) return false;
    if (onlineState.artistOpen) return true;
    return (onlineState.navTab || '') === 'artists' && onlineState.tab === 'discover' && !onlineState.playlistId && !onlineState.dailyOpen;
  }
  function oaMaybeLoadMore() {
    const st = onlineState.artistListState;
    if (!st.more || st.loading || st.error || !oaListOnScreen()) return;
    const v = refs.view;
    if (!v || v.scrollTop + v.clientHeight < v.scrollHeight - 700) return;
    onlineLoadArtistList({ append: true });
  }

  async function onlineLoadArtistDetail(opts) {
    const id = onlineState.artistId;
    if (!id) return;
    const st = onlineState.artistDetailState;
    if (st.loading) return;
    st.loading = true;
    st.hotError = '';
    st.albumsError = '';
    if (!st.hot.length || !st.albums.length) onlineRenderBody(true);
    const force = !!(opts && opts.force);
    const results = await Promise.allSettled([
      FM.online.artistSongs(id, { limit: 50, refresh: force }),
      FM.online.artistAlbums(id, { limit: 100, offset: 0, refresh: force })
    ]);
    if (onlineState.artistId !== id) return;
    if (results[0].status === 'fulfilled') st.hot = (results[0].value && results[0].value.items) || [];
    else st.hotError = (results[0].reason && results[0].reason.message) || '热门歌曲加载失败';
    if (results[1].status === 'fulfilled') st.albums = (results[1].value && results[1].value.items) || [];
    else st.albumsError = (results[1].reason && results[1].reason.message) || '专辑加载失败';
    st.loading = false;
    if (onlineState.artistOpen && onlineState.artistId === id) {
      const top = refs.view ? refs.view.scrollTop : 0;
      onlineRenderBody(true);
      odSetScroll(top);
      onlineSyncArtistTop();
    }
    if (opts && opts.force && (st.hot.length || st.albums.length)) toast('歌手作品已刷新');
  }

  function onlineOpenArtistList() {
    if (state.view !== 'music') return;
    closeMenu();
    onlineState.artistHomeScroll = refs.view ? refs.view.scrollTop : 0;
    onlineState.artistListScroll = 0;
    onlineState.artistOpen = true;
    onlineState.artistId = '';
    onlineState.artist = null;
    onlineState.artistFav = false;
    onlineState.artistTab = 'music';
    onlineState.artistFocusSel = '[data-oh-tile="artists"]';
    onlineState.artistFocusPending = true;
    onlineSyncArtistChrome();
    onlineRenderBody(true);
    odSetScroll(0);
    onlineLoadArtistFollows({});
    const st = onlineState.artistListState;
    const stale = !st.at || (Date.now() - st.at) > 10 * 60 * 1000;
    if (!st.items.length || stale) onlineLoadArtistList({});
    else onlineTakeFocus(onlineRoot() && onlineRoot().querySelector('[data-obody]'));
  }

  function oaFindArtist(id) {
    const key = String(id || '');
    const pools = [onlineState.artistListState.items || [], FM.online.likedArtists(), (onlineState.home && onlineState.home.artists) || [], onlineState.artist ? [onlineState.artist] : []];
    for (let i = 0; i < pools.length; i++) {
      const hit = pools[i].filter(function (x) { return x && String(x.id) === key; })[0];
      if (hit) return hit;
    }
    return { id: key, name: '' };
  }

  function onlineOpenArtistDetail(id) {
    const key = String(id || '');
    if (!key) return;
    const a = oaFindArtist(key);
    const fromTab = !onlineState.artistOpen;
    const top = refs.view ? refs.view.scrollTop : 0;
    onlineState.artistFromTab = fromTab;
    if (fromTab) onlineState.artistHomeScroll = top;
    else onlineState.artistListScroll = top;
    onlineState.artistOpen = true;
    onlineState.artistId = key;
    onlineState.artist = a;
    onlineState.artistTab = 'music';
    onlineState.artistDetailState = oaEmptyDetail();
    onlineState.artistFocusPending = true;
    onlineSyncArtistChrome();
    onlineRenderBody(true);
    odSetScroll(0);
    onlineLoadArtistFollows({});
    onlineLoadArtistDetail({});
  }

  function onlineCloseArtist() {
    if (!onlineState.artistOpen) return false;
    if (onlineState.artistId) {
      const fromTab = !!onlineState.artistFromTab;
      onlineState.artistId = '';
      onlineState.artist = null;
      onlineState.artistTab = 'music';
      onlineState.artistDetailState = oaEmptyDetail();
      onlineState.artistFromTab = false;
      if (fromTab) {
        onlineState.artistOpen = false;
        onlineSyncArtistChrome();
        onlineRenderBody(true);
        paintOnlineHead();
        odSetScroll(onlineState.artistHomeScroll || 0);
        return true;
      }
      onlineRenderBody(true);
      odSetScroll(onlineState.artistListScroll || 0);
      onlineSyncArtistTop();
      return true;
    }
    onlineState.artistOpen = false;
    onlineState.artistFav = false;
    onlineState.artistFromTab = false;
    onlineSyncArtistChrome();
    onlineRenderBody(true);
    paintOnlineHead();
    odSetScroll(onlineState.artistHomeScroll || 0);
    const sel = onlineState.artistFocusSel;
    if (sel) {
      const root = onlineRoot();
      const target = root && root.querySelector(sel);
      if (target) { try { target.focus({ preventScroll: true }); } catch (e) {} }
    }
    onlineState.artistFocusSel = '';
    return true;
  }

  function oaSearchArtist(name) {
    const kw = String(name || '').trim();
    onlineState.searchInput = kw;
    openOnlineSearch();
    if (kw) FM.online.pushHistory(kw);
  }

  function oaArtistMenu(anchor) {
    const a = onlineState.artist || {};
    const followed = !!a.id && oaIsFollowed(a.id);
    openMenu(anchor, [
      { label: followed ? '取消关注' : '关注歌手', icon: followed ? 'heart-fill' : 'heart', onClick: function () {
        oaToggleFollow(a.id, a.name || '');
      } },
      { label: '搜索该歌手', icon: 'search', onClick: function () { oaSearchArtist(a.name); } }
    ]);
  }

  function oaSongMenu(anchor, idx) {
    const st = onlineState.artistDetailState;
    const it = (st.hot || [])[idx];
    if (!it) return;
    const liked = FM.online.isLiked(it.id);
    openMenu(anchor, [
      { label: '播放', icon: 'play', onClick: function () { playOnlineItems(st.hot, idx); } },
      { label: '加入播放队列', icon: 'queue-add', onClick: function () { onlineAddTrackToQueue(it); } },
      { label: liked ? '取消收藏' : '收藏', icon: liked ? 'heart-fill' : 'heart', onClick: function () {
        const on = FM.online.toggleLike(it);
        oaRenderKeepScroll();
        toast(on ? '已收藏' : '已取消收藏');
      } }
    ]);
  }


  /* 顶栏：5 个内容页签（推荐 / 发现 / 榜单 / 歌手 / 精选）+ 搜索胶囊（手机第二行）+ 账号
     「精选」页签展示本地音乐页面，不再单独提供本地音乐按钮。
     没有本地音乐库（没权限）的账号不显示「精选」页签——本地音乐对他是空的。 */
  function onlineSearchPillHtml(local) {
    if (local) {
      return icon('search') + '<em>搜索本地音乐、专辑或歌曲</em>';
    }
    const hot = (FM.online.RECOMMEND_WORDS || [])[0] || '晴天';
    return icon('search') + '<b>' + esc(hot) + '</b><i></i><em>为你推荐 · 热门搜索</em>';
  }
  /* 音乐页签列表：没有音乐库时去掉「精选」（本地音乐） */
  function onlineNavTabs() {
    const tabs = [['recommend', '推荐'], ['discover', '发现'], ['charts', '排行榜'], ['artists', '歌手']];
    if (musicLibAvailable()) tabs.push(['featured', '精选']);
    return tabs;
  }
  /* 没有本地音乐库时的提示条：告诉用户「精选」为什么不见了、怎么开通 */
  function onlineNoMusicNoticeHtml() {
    if (musicLibAvailable()) return '';
    return '<div class="oh-nomusic" role="status">' +
      icon('music') +
      '<span>本地音乐暂无权限，「精选」已隐藏。如需开通请联系管理员。</span>' +
    '</div>';
  }
  function onlineHeadHtml(searching) {
    const tab = onlineState.navTab || 'recommend';
    const local = tab === 'featured';
    const tabs = onlineNavTabs().map(function (t) {
      const on = tab === t[0];
      return '<button type="button" class="oh-tab' + (on ? ' on' : '') + '" role="tab" aria-selected="' + (on ? 'true' : 'false') + '" data-ol-nav="' + t[0] + '">' + t[1] + '</button>';
    }).join('');
    return '<div class="oh-head' + (searching ? ' is-searching' : '') + '"><div class="oh-head-in">' +
      '<nav class="oh-tabs" role="tablist" aria-label="音乐频道">' + tabs + '</nav>' +
      '<button type="button" class="oh-search" data-ol-open-search data-search-mode="' + (local ? 'local' : 'online') + '" aria-label="' + (local ? '搜索本地音乐' : '搜索在线音乐') + '">' +
        onlineSearchPillHtml(local) +
      '</button>' +
      '<div class="oh-head-r">' +
        '<div class="ol-account" data-oa></div>' +
      '</div>' +
    '</div></div>';
  }

  /* 顶栏是否处于搜索态：在线搜索页或「精选」页签的本地搜索 */
  function musicHeaderSearching() {
    return onlineState.tab === 'search' || (musicLocalTab() && !!state.musicSearch);
  }

  function paintOnlineHead() {
    const wrap = onlineRoot();
    if (!wrap) return;
    const local = musicLocalTab();
    const head = wrap.querySelector('.oh-head');
    if (head) head.classList.toggle('is-searching', musicHeaderSearching());
    const search = wrap.querySelector('.oh-search');
    if (search) {
      const mode = local ? 'local' : 'online';
      if (search.dataset.searchMode !== mode) {
        search.dataset.searchMode = mode;
        search.setAttribute('aria-label', local ? '搜索本地音乐' : '搜索在线音乐');
        search.innerHTML = onlineSearchPillHtml(local);
        if (local) stopHotWordRotate(wrap);
        else startHotWordRotate(wrap);
      }
    }
    U.$$('.oh-tab', wrap).forEach(function (b) {
      const on = b.dataset.olNav === onlineState.navTab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }

  /* 搜索胶囊热词每 4 秒轮播一个（「精选」页签不轮播；视图卸载后自动停表） */
  let hotWordTimer = 0;
  let hotWordWrap = null;
  function stopHotWordRotate(wrap) {
    if (!hotWordTimer) return;
    if (wrap && hotWordWrap !== wrap) return;
    clearInterval(hotWordTimer);
    hotWordTimer = 0;
    hotWordWrap = null;
  }
  function startHotWordRotate(wrap) {
    const words = (FM.online.RECOMMEND_WORDS || []).filter(Boolean);
    if (!wrap || words.length < 2) return;
    stopHotWordRotate();
    if (musicLocalTab()) return;
    let i = 0;
    hotWordWrap = wrap;
    hotWordTimer = setInterval(function () {
      if (!wrap.isConnected || musicLocalTab()) { stopHotWordRotate(wrap); return; }
      const b = wrap.querySelector('.oh-search b');
      if (!b) return;
      i = (i + 1) % words.length;
      b.textContent = words[i];
    }, 4000);
  }

  function setOnlineNav(tab) {
    const next = ['recommend', 'discover', 'charts', 'artists', 'featured'].indexOf(tab) >= 0 ? tab : 'recommend';
    /* 没有本地音乐库时「精选」页签不存在：点不进来，直接落回「推荐」 */
    if (next === 'featured' && !musicLibAvailable()) {
      toast('暂无本地音乐库权限，请联系管理员', 'warn');
      if (onlineState.navTab === 'featured') { setOnlineNav('recommend'); return; }
      return;
    }
    const localSearchOn = !!state.musicSearch || !!state.musicInput || !!state.musicQ;
    const wasDaily = !!onlineState.dailyOpen;
    const wasChart = !!onlineState.chartOpen;
    /* 本地搜索态下再点「精选」也算变化：收起搜索回到专辑网格；详情子页开着时再点当前页签则退回页签顶部 */
    const changed = onlineState.navTab !== next || onlineState.tab !== 'discover' || !!onlineState.playlistId || wasDaily || wasChart || !!onlineState.plazaOpen || !!onlineState.recOpen || localSearchOn;
    if (!changed) return;
    if (onlineState.searchTimer) { clearTimeout(onlineState.searchTimer); onlineState.searchTimer = 0; }
    if (localSearchOn) {
      if (localSearchTimer) { clearTimeout(localSearchTimer); localSearchTimer = 0; }
      state.musicSearch = false;
      state.musicInput = '';
      state.musicQ = '';
    }
    if (next !== 'featured') {
      gridTail = null;
      state.gridShown = GRID_BATCH;
    }
    onlineState.tab = 'discover';
    onlineState.navTab = next;
    saveMusicSource(next);
    onlineState.playlistId = '';
    onlineState.playlist = null;
    onlineState.playlistError = '';
    onlineState.playlistSeq++;
    onlineState.dailyOpen = false;
    onlineState.subKind = '';
    onlineState.dailyFocusSel = '';
    onlineState.dailySel = false;
    onlineState.dailyPicked = {};
    onlineDailyMultiHide();
    onlineState.dailyAutoPlay = false;
    onlineState.dailyWantId = '';
    onlineState.dailyWantOpen = false;
    dvLeave();
    onlineState.artistOpen = false;
    onlineState.artistId = '';
    onlineState.artist = null;
    onlineState.artistFav = false;
    onlineState.artistFromTab = false;
    onlineState.chartOpen = false;
    onlineState.chartId = '';
    onlineState.chartKey = '';
    onlineState.chartGroup = '';
    onlineState.chartMeta = null;
    onlineState.chartDetail = null;
    onlineState.chartError = '';
    onlineState.chartLoading = false;
    onlineState.chartSeq++;
    onlineState.chartFocusPending = false;
    onlineState.chartFocusSel = '';
    onlineState.artistFollow = { ids: {}, at: 0, loading: false, busy: {}, seq: 0, error: '' };
    onlineSyncArtistChrome();
    onlineSyncDailyChrome();
    onlineSyncChartChrome();
    onlineResetPlaza();
    onlineResetRec();
    onlineRenderBody(true);
    if (next !== 'charts') onlineState.rankRailScroll = 0;
    if (refs.view) refs.view.scrollTop = 0;
    if (next === 'featured') return;
    if (!onlineState.home && !onlineState.homeLoading) onlineLoadHome(false);
    if (next === 'discover') onlineLoadDiscover(false);
    if (next === 'charts') onlineLoadRankings(false);
    if (next === 'recommend') onlineKickRecs();
    if (next === 'artists') onlineLoadArtistList({});
  }

  /* 猜你喜欢：加载/刷新相似歌曲池。保留旧池直到新池回来（不闪空）。
     失败不置 done，留 stale 让下次渲染再试（网络恢复后无需重进页面）。 */
  async function onlineEnsureRecs() {
    const R = onlineState.recs;
    if (!R || R.loading) return;
    if (R.done && !R.stale) return;
    const rec = (FM.online.recent ? FM.online.recent() : [])[0];
    const seedId = rec && rec.id != null ? String(rec.id).replace(/^music:netease:/, '').trim() : '';
    if (!seedId) {
      R.done = true;
      R.stale = false;
      return;
    }
    /* 种子没变就别再拉一遍相似歌曲（连续播放同一批歌只触发一次） */
    if (R.seedId && seedId === R.seedId && R.items && R.items.length) {
      R.done = true;
      R.stale = false;
      return;
    }
    R.loading = true;
    let updated = false;
    let failed = false;
    try {
      const items = await FM.online.simi(seedId, { limit: 12 });
      if (Array.isArray(items) && items.length) {
        R.items = items;
        R.seedId = seedId;
        R.seedName = String(rec.name || '');
        updated = true;
      } else if (!R.items.length) {
        R.seedId = '';
        R.seedName = '';
      }
    } catch (e) {
      /* 接口失败保留旧池；没有旧池就继续用 hotSongs 兜底 */
      failed = true;
    }
    R.loading = false;
    if (failed) {
      R.done = false;
      R.stale = true;
    } else {
      R.done = true;
      R.stale = false;
    }
    if (updated) R.cursor = 0;
    if (updated && state.view === 'music' && onlineState.tab === 'discover' && !onlineState.playlistId && !onlineState.dailyOpen && !onlineState.plazaOpen && !onlineState.recOpen && onlineState.navTab === 'recommend') {
      /* 只替换猜你喜欢这一块，避免整页重绘打断浏览位置 */
      const wrap = onlineRoot();
      const sec = wrap && wrap.querySelector('#ol-sec-recs');
      const html = ohRecsSection(ohRecsView());
      if (sec && html) {
        sec.outerHTML = html;
        syncOnlineRows(wrap);
      } else {
        onlineRenderBody(true);
      }
    }
  }
  function onlineKickRecs() {
    const R = onlineState.recs;
    if (!R || R.loading) return;
    if (onlineState.tab !== 'discover' || onlineState.playlistId || onlineState.dailyOpen || onlineState.plazaOpen || onlineState.recOpen || onlineState.navTab !== 'recommend' || !onlineState.home) return;
    if (R.done && !R.stale) return;
    onlineEnsureRecs();
  }
  function onlineRotateRecs() {
    const R = onlineState.recs;
    if (!R) return;
    R.cursor = (R.cursor || 0) + 4;
    /* 只重绘猜你喜欢这一块，避免整页重绘导致封面闪动 / 滚动与焦点丢失 */
    const wrap = onlineRoot();
    const sec = wrap && wrap.querySelector('#ol-sec-recs');
    const view = ohRecsView();
    if (sec) {
      const rows = sec.querySelector('.oh-recs');
      const sub = sec.querySelector('.oh-recs-sub');
      if (rows && view.items.length) {
        rows.innerHTML = view.items.map(function (s, i) { return ohRowHtml(s, i, 'recs'); }).join('');
        if (sub) sub.innerHTML = view.subHtml;
        syncOnlineRows(sec);
        return;
      }
    }
    onlineRenderBody(true);
  }

  /* 发现页：更多推荐歌单（失败回退首页歌单） */
  async function onlineLoadDiscover(force) {
    /* 手机/平板：发现页是整页沉浸播放器，数据走心动模式批次 */
    if (onlineDiscoverPlayerActive()) return onlineLoadDiscoverPlayer(force);
    if (onlineState.discoverLoading) return;
    if (!force && onlineState.discover && Date.now() - onlineState.discoverAt < 5 * 60 * 1000) return;
    onlineState.discoverLoading = true;
    onlineState.discoverError = '';
    const paint = function () {
      if (state.view !== 'music' || onlineState.tab !== 'discover' || onlineState.playlistId || onlineState.plazaOpen) return;
      if (onlineState.navTab === 'discover' || onlineState.recOpen) onlineRenderBody(true);
    };
    paint();
    try {
      const arr = await FM.online.playlists({ limit: 30 });
      onlineState.discover = Array.isArray(arr) ? arr : [];
      onlineState.discoverAt = Date.now();
    } catch (e) {
      onlineState.discoverError = (e && e.message) || '网络异常';
    } finally {
      onlineState.discoverLoading = false;
      paint();
    }
  }

  /* ════════════════════════════════════════════════════════════
   * 发现页 · 整页沉浸单曲播放器（手机 / 平板）
   * 整页滑动 + 固定控件浮层：每首歌是一整屏 .dv-ghost.is-music 完整页
   * （模糊背景 + 封面 + 信息 + 收藏行 + 进度行，与 #sheet.is-music 复用
   *  css/player-music.css 样式）；上滑=下一首 / 下滑=上一首时整页一起滑动，
   * 只有顶部操作按钮（收起 / 搜索）与进度条以下的播放控制按钮固定不动
   * （.dv-top-fixed / .dv-bot-fixed 浮层，只固定按钮，不锁死顶部/底部区域）。
   * 歌词 / 播放列表 / 搜索 / 更多直接复用音乐播放器自己的能力。
   * 数据：心动模式 heart 批次（整批入队 + tail 自动续批）
   * ════════════════════════════════════════════════════════════ */
  let dvTimeRaf = 0;
  let dvDrag = null;
  let dvWinBound = false;
  let dvPagerAbort = null;
  let dvPagerEnd = null;
  let dvLoadTimer = 0;
  let dvOverlayKind = '';
  let dvSheetObs = null;
  let dvSlideTimer = 0;
  let dvWheelAcc = 0;
  let dvWheelAt = 0;
  let dvWheelLock = 0;
  const DV_SLIDE_MS = 300;   /* 整页滑出动画时长（与 dvCommitDir 的 transition 保持一致） */
  const dvLrcCache = new Map();   /* mid -> { state: 'loading' | '' | 'empty', lines: [[秒, 文本], ...] } */

  /* ── 桌面端滚轮切歌（发现页 / 音乐全屏播放器共用） ──
     桌面（含 Electron）用鼠标滚轮上下滚动切上一首/下一首；手机 / 平板触屏仍用整页滑动。
     阈值：滚轮一格（Chrome ≈100px）即切；Firefox deltaMode=1 按行换算成像素。 */
  const WHEEL_SWITCH_MIN = 36;      /* 累计 deltaY 达到该值触发一次切歌 */
  const WHEEL_SWITCH_GAP = 260;     /* 两次滚轮间隔超过该时长就重新累计，慢速零星滚动不叠加 */
  const WHEEL_SWITCH_COOLDOWN = 380; /* 切歌后冷却，避免触控板惯性连切多首 */
  function wheelPixels(e) {
    const d = Number(e && e.deltaY) || 0;
    if (!d) return 0;
    if (e.deltaMode === 1) return d * 32;
    if (e.deltaMode === 2) return d * 400;
    return d;
  }
  /* 桌面鼠标「拖动 ≠ 轻点」：鼠标拖拽不再翻页后，松手时浏览器仍会补发一次 click，
     会被「点歌曲页开歌词 / 浮层」的委托误当轻点；按下后位移超过阈值就在捕获阶段吞掉这次 click */
  const DRAG_CLICK_MIN = 6;
  function bindDragClickGuard(el) {
    if (!el || el.__dragClickGuard) return;
    el.__dragClickGuard = true;
    let pid = 0, sx = 0, sy = 0, dragged = false;
    el.addEventListener('pointerdown', function (e) {
      if (e.pointerType !== 'mouse' || e.button !== 0) { pid = 0; dragged = false; return; }
      pid = e.pointerId; sx = e.clientX; sy = e.clientY; dragged = false;
    });
    el.addEventListener('pointermove', function (e) {
      if (!pid || e.pointerId !== pid || dragged) return;
      if (Math.abs(e.clientX - sx) > DRAG_CLICK_MIN || Math.abs(e.clientY - sy) > DRAG_CLICK_MIN) dragged = true;
    });
    el.addEventListener('pointercancel', function () { pid = 0; dragged = false; });
    el.addEventListener('click', function (e) {
      const block = dragged;
      pid = 0; dragged = false;
      if (!block) return;
      e.preventDefault();
      e.stopPropagation();
    }, true);
  }

  /* 发现页沉浸播放器是否当前可见（手机 / 平板 / 桌面统一启用：发现页签 = 心动模式全屏播放页） */
  function onlineDiscoverPlayerActive() {
    return state.view === 'music' && onlineState.tab === 'discover' &&
      onlineState.navTab === 'discover' && !onlineState.playlistId &&
      !onlineState.dailyOpen && !onlineState.artistOpen && !onlineState.chartOpen &&
      !onlineState.plazaOpen && !onlineState.recOpen && !musicLocalTab();
  }
  /* 播放列表：当前播的是在线音乐且队列里有歌就用真实队列（心动会话 / 从播放列表选歌都一致），
     否则用已取到的心动批次 */
  function dvList() {
    /* 队列就是真相：当前播在线音乐或挂着心动会话时一律用真实队列（清空队列时由 queue 事件把
       discoverTracks 同步置空，这里自然落到空态） */
    if (P.queue && P.queue.length && ((P.current && P.current.music) || P.heartSession)) return P.queue;
    return onlineState.discoverTracks || [];
  }
  function dvCurIndex() {
    const list = dvList();
    if (!list.length) return -1;
    const cur = P.current;
    if (cur && cur.music) {
      for (let i = 0; i < list.length; i++) if (list[i].id === cur.id) return i;
    }
    if (list === P.queue && P.index >= 0 && P.index < list.length) return P.index;
    return 0;
  }
  function dvCurrentTrack() {
    const list = dvList();
    const i = dvCurIndex();
    return i >= 0 ? list[i] : null;
  }
  function dvPagerEl() {
    const wrap = onlineRoot();
    return wrap ? wrap.querySelector('[data-dv-pager]') : null;
  }
  /* dvPagerEl 可能落在根节点（.dv-root）、pager 自身或其祖先上：当前页在它的子树里 */
  function dvCurPage() {
    const pager = dvPagerEl();
    const page = pager && pager.querySelector ? pager.querySelector('.dv-ghost[data-slot="cur"]') : null;
    return page || null;
  }
  /* 整页歌曲内容（模糊背景 + 封面 / 标题 / 专辑或歌词 + 收藏行 + 进度行）：
     整页随 .dv-pager 上下滑动切换；顶部操作按钮与底部播放控制是外壳上的固定浮层，不随页滑动 */
  function dvGhostHtml(t, slot) {
    if (!t) return '';
    const title = String(t.title || '未知歌曲');
    const sub = String(t.sub || '网易云音乐');
    const rawPic = t.image || t.pic || '';
    const pic = rawPic ? FM.online.picFor(rawPic, '500y500') : '';
    const seed = onlineSeed(title);
    const c = U.coverColors(seed);
    const char = U.initials(title);
    const tags = [];
    if (Number(t.fee) === 1) tags.push('<span class="mp-tag is-vip">VIP</span>');
    if (t.trial) tags.push('<span class="mp-tag is-vip">试听</span>');
    const ql = mpQualityInfo().label;
    if (ql) tags.push('<span class="mp-tag">' + esc(ql) + '</span>');
    const creditTxt = t.album ? ('专辑：' + t.album) : '来源：网易云音乐';
    let liked = false;
    try { liked = !!(t.mid && FM.online.isLiked(t.mid)); } catch (e) {}
    const isCur = slot === 'cur';
    /* 播放态只挂在当前页：邻页是静止快照，不显示暂停图标 / playing 态 */
    const playing = isCur && !!P.playing;
    const imgAttrs = ' alt="" referrerpolicy="no-referrer" draggable="false"';
    const coverImg = pic ? '<img class="cover-img" src="' + esc(pic) + '"' + imgAttrs + '>' : '';
    /* 整页氛围背景：模糊封面（500y500，与播放页同一份缓存）+ 渐变兜底；随页面一起滑动 */
    let bg = 'linear-gradient(160deg,' + c[0] + ',' + c[1] + ')';
    if (pic) bg = 'url("' + String(pic).replace(/["\\\n\r]/g, '') + '"), ' + bg;
    return '<section class="dv-ghost is-music dv-song' + (playing ? ' playing' : '') + '" data-slot="' + slot + '"' +
      ' data-mid="' + esc(String(t.mid || '')) + '"' + (isCur ? '' : ' inert aria-hidden="true"') + '>' +
      '<div class="sheet-art" aria-hidden="true" style="background-image:' + esc(bg) + '"></div>' +
      '<div class="sheet-art-veil" aria-hidden="true"></div>' +
      '<div class="sheet-inner">' +
        '<div class="sheet-stage">' +
          '<div class="sheet-cover' + (pic ? ' has-photo' : '') + '" style="--c1:' + c[0] + ';--c2:' + c[1] + '">' +
            coverImg +
            '<span class="sc-char">' + esc(char) + '</span>' +
            '<i class="sc-ring"></i>' +
          '</div>' +
        '</div>' +
        '<div class="dv-song-info">' +
          '<div class="sheet-meta">' +
            '<h2 class="mp-title">' + esc(title) + '</h2>' +
            '<p class="mp-sub"><span class="mp-subtext">' + esc(sub) + '</span><span class="mp-tags">' + tags.join('') + '</span></p>' +
          '</div>' +
          '<div class="mp-credit">' + esc(creditTxt) + '</div>' +
          '<button type="button" class="mp-lyric" data-dv-act="lyrics" hidden title="查看歌词页">' +
            '<span class="mp-lrc-cur"></span><span class="mp-lrc-next" hidden></span>' +
          '</button>' +
        '</div>' +
        '<div class="mp-actions">' +
          '<button type="button" class="mp-act-btn' + (liked ? ' liked' : '') + '" data-dv-act="like" title="' + (liked ? '取消收藏' : '收藏') + '" aria-label="' + (liked ? '取消收藏' : '收藏') + '" aria-pressed="' + (liked ? 'true' : 'false') + '">' + icon(liked ? 'heart-fill' : 'heart') + '</button>' +
          '<button type="button" class="mp-act-btn" data-dv-act="download" title="下载" aria-label="下载" hidden>' + icon('download') + '</button>' +
          '<button type="button" class="mp-act-btn" data-dv-act="more" title="歌曲信息" aria-label="歌曲信息">' + icon('more') + '</button>' +
        '</div>' +
        '<div class="sheet-scrub-row">' +
          '<span class="tnum mp-cur">0:00</span>' +
          '<div class="scrub big mp-scrub" role="slider" aria-label="播放进度" tabindex="0">' +
            '<div class="scrub-track"><div class="scrub-buf"></div><div class="scrub-fill"></div><div class="scrub-thumb"></div></div>' +
            '<div class="scrub-tip">0:00</div>' +
          '</div>' +
          '<span class="tnum mp-dur">0:00</span>' +
        '</div>' +
      '</div>' +
    '</section>';
  }
  function dvPagerInner() {
    const list = dvList();
    const i = dvCurIndex();
    if (i < 0) return '';
    return dvGhostHtml(list[i - 1], 'prev') + dvGhostHtml(list[i], 'cur') + dvGhostHtml(list[i + 1], 'next');
  }
  /* 固定浮层 · 顶部操作按钮（收起 / 搜索）：只固定按钮本身，不随页面滑动 */
  function dvTopHtml() {
    return '<header class="sheet-top dv-top-fixed">' +
      '<button type="button" class="icon-btn mp-collapse" data-dv-act="collapse" title="收起" aria-label="收起">' + icon('down') + '</button>' +
      '<button type="button" class="icon-btn mp-only mp-search" data-dv-act="search" title="搜索歌曲" aria-label="搜索歌曲">' + icon('search') + '</button>' +
    '</header>';
  }
  /* 桌面 ≥1024 的右侧常驻播放列表（默认展开，可折叠）；窄屏交给底部抽屉。
     折叠状态持久化到 store，跨会话记住 */
  let dvSideCollapsed = null;
  function dvSideIsCollapsed() {
    if (dvSideCollapsed == null) {
      try { dvSideCollapsed = !!FM.store.read('dvSideCollapsed', false); } catch (e) { dvSideCollapsed = false; }
    }
    return !!dvSideCollapsed;
  }
  function dvToggleSide() {
    dvSideCollapsed = !dvSideIsCollapsed();
    try { FM.store.write('dvSideCollapsed', dvSideCollapsed); } catch (e) {}
    dvPaintSide(false);
  }
  function dvSideQueueIdx(i) {
    const list = dvList();
    const t = list[i];
    if (!t) return -1;
    const q = P.queue || [];
    if (list === q) return (i >= 0 && i < q.length && q[i] === t) ? i : -1;
    for (let j = 0; j < q.length; j++) if (q[j].id === t.id) return j;
    return -1;
  }
  /* 侧栏（桌面右侧播放列表）：折叠态类名 + 按钮文案 + 列表行（复用队列行渲染，行内点击走 mpPlayQueueIdx / mpRemoveQueueIdx） */
  function dvPaintSide(forceRows) {
    const root = dvRootEl();
    if (!root) return;
    const col = dvSideIsCollapsed();
    root.classList.toggle('is-side-collapsed', col);
    const label = col ? '展开播放列表' : '折叠播放列表';
    const qbtn = root.querySelector('[data-dv-act="queue"]');
    if (qbtn) { qbtn.title = label; qbtn.setAttribute('aria-label', label); }
    const side = root.querySelector('.dv-side');
    if (!side) return;
    const tog = side.querySelector('[data-dv-act="side-toggle"]');
    if (tog) { tog.title = label; tog.setAttribute('aria-label', label); }
    const list = dvList();
    const cnt = side.querySelector('[data-dv-side-count]');
    if (cnt) cnt.textContent = String(list.length);
    const box = side.querySelector('[data-dv-side-list]');
    if (!box) return;
    /* 侧栏仅桌面显示，窄屏不渲染行（省开销）；跨 1024 断点由 resize 的 dvPaintSide(false) 补行 */
    if (mpOverlayLayout()) return;
    if (!forceRows && box.childElementCount) return;
    box.innerHTML = list.length
      ? list.map(function (t, i) {
          return mpRowHtml(t, { kind: 'queue', idx: i, on: !!(P.current && P.current.music && P.current.id === t.id) });
        }).join('')
      : '<div class="dv-side-empty">播放列表为空</div>';
    requestAnimationFrame(function () {
      if (!box.isConnected) return;
      const row = box.querySelector('.mp-song.on');
      if (!row) return;
      const r = row.getBoundingClientRect();
      const br = box.getBoundingClientRect();
      if (r.top < br.top) box.scrollTop -= (br.top - r.top) + 8;
      else if (r.bottom > br.bottom) box.scrollTop += (r.bottom - br.bottom) + 8;
    });
  }
  function dvSideHtml() {
    const list = dvList();
    if (!list.length) return '';
    const label = dvSideIsCollapsed() ? '展开播放列表' : '折叠播放列表';
    return '<aside class="dv-side" data-dv-side aria-label="播放列表">' +
      '<header class="dv-side-head">' +
        '<h2 class="dv-side-title">播放列表<span class="dv-side-count" data-dv-side-count>' + list.length + '</span></h2>' +
        '<button type="button" class="icon-btn dv-side-toggle" data-dv-act="side-toggle" title="' + label + '" aria-label="' + label + '">' + icon('chevron') + '</button>' +
      '</header>' +
      '<div class="dv-side-list" data-dv-side-list></div>' +
    '</aside>';
  }
  /* 固定浮层 · 底部播放控制按钮（进度条以下）：不随页面滑动 */
  function dvBottomHtml() {
    const t = dvCurrentTrack();
    if (!t) return '';
    const playing = !!P.playing;
    const loopOn = P.loop !== 'all';
    return '<div class="dv-bot-fixed">' +
        '<div class="sheet-controls">' +
          '<button type="button" class="icon-btn mp-only mp-loop-btn' + (loopOn ? ' on' : '') + '" data-dv-act="loop" title="播放模式：' + esc(P.loopLabel) + '" aria-label="播放模式：' + esc(P.loopLabel) + '">' + icon(P.loopIcon) + '</button>' +
          '<button type="button" class="icon-btn big mp-prev" data-dv-act="prev" title="上一首" aria-label="上一首">' + icon('prev') + '</button>' +
          '<button type="button" class="play-btn huge mp-play' + (playing ? ' is-playing' : '') + '" data-dv-act="play" title="' + (playing ? '暂停' : '播放') + '" aria-label="' + (playing ? '暂停' : '播放') + '">' + icon(playing ? 'pause' : 'play') + '</button>' +
          '<button type="button" class="icon-btn big mp-next" data-dv-act="next" title="下一首" aria-label="下一首">' + icon('next') + '</button>' +
          '<button type="button" class="icon-btn mp-only mp-q-btn" data-dv-act="queue" title="播放列表" aria-label="打开播放列表">' + icon('list') + '</button>' +
        '</div>' +
      '</div>';
  }
  function onlineDiscoverPlayerHtml() {
    const list = dvList();
    const loading = !list.length && (!!onlineState.dvLoading || (!onlineState.dvError && onlineState.discoverTracks == null));
    const empty = !list.length && !loading;
    const err = onlineState.dvError || '';
    const cleared = !list.length && !loading && !err && Array.isArray(onlineState.discoverTracks) && !onlineState.discoverTracks.length;
    const stateHtml = loading
      ? '<span class="dv-spin"></span><span>正在准备心动推荐…</span>'
      : (cleared
        ? '<span>播放列表已清空</span><button type="button" class="dv-retry" data-dv-reload>重新加载心动推荐</button>'
        : '<span>' + esc(err || '还没有可播放的心动歌曲') + '</span><button type="button" class="dv-retry" data-dv-retry>重试</button>');
    return '<div class="dv-root is-music' + (loading ? ' is-loading' : '') + (empty ? ' is-empty' : '') + (dvSideIsCollapsed() ? ' is-side-collapsed' : '') + '" id="dvRoot" data-mid="' + esc(String((dvCurrentTrack() || {}).mid || '')) + '">' +
      '<div class="dv-pager" data-dv-pager>' + (list.length ? dvPagerInner() : '') + '</div>' +
      (list.length ? dvTopHtml() + dvBottomHtml() + dvSideHtml() : '') +
      '<div class="dv-wait" aria-hidden="true"><span class="dv-spin"></span><span>正在加载下一首…</span></div>' +
      '<div class="dv-state">' + stateHtml + '</div>' +
    '</div>';
  }

  /* ── 歌词：按 mid 取 LRC 并缓存；当前页随时定位当前行 / 下一行，相邻页也给首两句 ── */
  function dvFetchLyric(t) {
    if (!t || !t.mid) return null;
    const mid = String(t.mid);
    let e = dvLrcCache.get(mid);
    if (e) return e;
    e = { state: 'loading', lines: [] };
    dvLrcCache.set(mid, e);
    if (dvLrcCache.size > 48) {
      const oldest = dvLrcCache.keys().next().value;
      if (oldest !== mid) dvLrcCache.delete(oldest);
    }
    Promise.resolve(FM.online && FM.online.lyric ? FM.online.lyric(mid) : { lines: [] }).then(function (r) {
      e.lines = (r && Array.isArray(r.lines)) ? r.lines : [];
      e.state = e.lines.length ? '' : 'empty';
      dvAfterLyric(mid);
    }).catch(function () {
      e.lines = [];
      e.state = 'empty';
      dvAfterLyric(mid);
    });
    return e;
  }
  function dvApplyLyricToPage(page, pos) {
    if (!page) return;
    const mid = page.dataset.mid || '';
    const e = mid ? dvLrcCache.get(mid) : null;
    const lyr = page.querySelector('.mp-lyric');
    const cred = page.querySelector('.mp-credit');
    const curEl = page.querySelector('.mp-lrc-cur');
    const nextEl = page.querySelector('.mp-lrc-next');
    const has = !!(e && e.state === '' && e.lines && e.lines.length);
    if (lyr) lyr.hidden = !has;
    if (cred) cred.hidden = has || !(cred.textContent || '');
    if (!has || !curEl || !nextEl) return;
    const lines = e.lines;
    const isCur = page.getAttribute('data-slot') === 'cur';
    if (isCur) {
      const sec = Math.max(0, Number(pos) || 0);
      let idx = -1;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i][0] > sec + 0.25) break;
        idx = i;
      }
      const cur = idx >= 0 ? (lines[idx][1] || '') : '';
      const nxt = idx >= 0
        ? (lines[idx + 1] ? (lines[idx + 1][1] || '') : '')
        : (lines[0] ? (lines[0][1] || '') : '');
      curEl.textContent = cur;
      nextEl.textContent = nxt;
      nextEl.hidden = !nxt;
    } else {
      curEl.textContent = lines[0] ? (lines[0][1] || '') : '';
      const nxt = lines[1] ? (lines[1][1] || '') : '';
      nextEl.textContent = nxt;
      nextEl.hidden = !nxt;
    }
  }
  function dvAfterLyric(mid) {
    const pager = dvPagerEl();
    if (!pager) return;
    const pages = pager.querySelectorAll('.dv-ghost');
    const pos = (P.media && P.media.currentTime) || 0;
    for (let i = 0; i < pages.length; i++) {
      if (String(pages[i].dataset.mid || '') !== String(mid)) continue;
      dvApplyLyricToPage(pages[i], pos);
    }
  }
  function dvSyncLyricsOnPager() {
    const pager = dvPagerEl();
    if (!pager) return;
    const pos = (P.media && P.media.currentTime) || 0;
    pager.querySelectorAll('.dv-ghost').forEach(function (page) {
      const e = dvLrcCache.get(String(page.dataset.mid || ''));
      if (e) dvApplyLyricToPage(page, pos);
    });
  }
  function dvPrefetchLyrics() {
    const list = dvList();
    const i = dvCurIndex();
    if (i < 0) return;
    [list[i - 1], list[i], list[i + 1]].forEach(function (t) { if (t) dvFetchLyric(t); });
  }

  /* ── 时间 / 播放态 / 播放模式 / 收藏 / 加载态（全部画在固定外壳上）── */
  function dvRootEl() {
    const wrap = onlineRoot();
    return wrap ? wrap.querySelector('.dv-root') : null;
  }
  function dvPaintTime() {
    if (dvTimeRaf) return;
    dvTimeRaf = requestAnimationFrame(function () {
      dvTimeRaf = 0;
      dvPaintTimeNow();
    });
  }
  function dvPaintTimeNow() {
    if (scrubbing) return;
    const page = dvCurPage();
    const t = dvCurrentTrack();
    if (!page || !t) return;
    const dur = (P.media && isFinite(P.media.duration) && P.media.duration > 0) ? P.media.duration : (Number(t.duration) || 0);
    const pos = (P.media && P.media.currentTime) || 0;
    const pct = dur > 0 ? Math.max(0, Math.min(100, pos / dur * 100)) : 0;
    const tc = page.querySelector('.mp-cur'); if (tc) tc.textContent = fmtT(pos);
    const td = page.querySelector('.mp-dur'); if (td) td.textContent = fmtT(dur);
    const sc = page.querySelector('.mp-scrub'); if (sc) sc.style.setProperty('--p', pct + '%');
    dvApplyLyricToPage(page, pos);
  }
  function dvPaintState() {
    const root = dvRootEl();
    if (!root) return;
    const on = !!P.playing;
    const play = root.querySelector('.mp-play');
    if (play) {
      play.innerHTML = icon(on ? 'pause' : 'play');
      play.classList.toggle('is-playing', on);
      play.title = on ? '暂停' : '播放';
      play.setAttribute('aria-label', on ? '暂停' : '播放');
    }
    root.classList.toggle('playing', on);
    const page = dvCurPage();
    if (page) page.classList.toggle('playing', on);
  }
  function dvPaintLoop() {
    const root = dvRootEl();
    const btn = root && root.querySelector('[data-dv-act="loop"]');
    if (!btn) return;
    btn.innerHTML = icon(P.loopIcon);
    btn.classList.toggle('on', P.loop !== 'all');
    btn.title = '播放模式：' + P.loopLabel;
    btn.setAttribute('aria-label', '播放模式：' + P.loopLabel);
  }
  function dvPaintLike() {
    const pager = dvPagerEl();
    if (!pager) return;
    pager.querySelectorAll('.dv-ghost').forEach(function (page) {
      const mid = page.dataset.mid || '';
      const btn = page.querySelector('[data-dv-act="like"]');
      if (!btn || !mid) return;
      let on = false;
      try { on = !!FM.online.isLiked(mid); } catch (e) {}
      btn.classList.toggle('liked', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.title = on ? '取消收藏' : '收藏';
      btn.setAttribute('aria-label', btn.title);
      btn.innerHTML = icon(on ? 'heart-fill' : 'heart');
    });
  }
  function dvPaintLoading(on) {
    if (dvLoadTimer) { clearTimeout(dvLoadTimer); dvLoadTimer = 0; }
    const apply = function (add) {
      const root = dvRootEl();
      const b = root && root.querySelector('.mp-play');
      if (b) b.classList.toggle('is-loading', !!add);
    };
    if (on) {
      dvLoadTimer = setTimeout(function () { apply(true); dvLoadTimer = 0; }, 250);
      return;
    }
    apply(false);
  }
  function dvSetWaiting(on) {
    const wrap = onlineRoot();
    const root = wrap && wrap.querySelector('.dv-root');
    if (root) root.classList.toggle('is-waiting', !!on);
  }
  function dvSnapTo(offset, ms) {
    const pager = dvPagerEl();
    if (!pager) return;
    pager.style.transition = 'transform ' + (ms || 240) + 'ms cubic-bezier(.22,.9,.24,1)';
    pager.style.transform = 'translateY(' + offset + 'px)';
  }
  /* 切换锁 / 取批失败的收口：清定时器 + 撤进行中态 + 等续批提示 */
  function dvResetSwitch() {
    if (onlineState.dvSwTimer) { clearTimeout(onlineState.dvSwTimer); onlineState.dvSwTimer = 0; }
    if (dvSlideTimer) { clearTimeout(dvSlideTimer); dvSlideTimer = 0; }
    onlineState.dvSwitching = false;
    onlineState.dvEnterDir = 0;
    onlineState.dvSlideAt = 0;
    dvSetWaiting(false);
  }
  function dvSwTimerStart() {
    if (onlineState.dvSwTimer) clearTimeout(onlineState.dvSwTimer);
    onlineState.dvSwTimer = setTimeout(function () {
      onlineState.dvSwTimer = 0;
      dvResetSwitch();
      dvRebuildPager();
    }, 10000);
  }
  /* 离开发现页 / 打开子页 / 切页签：先收掉可能开着的音乐播放器浮层（歌词 / 播放列表）再复位手势 */
  function dvLeave() {
    if (dvOverlayKind) dvEndSheetOverlay();
    if (refs.sheet && refs.sheet.classList.contains('open')) { try { closeSheet(); } catch (e) {} }
    dvDrag = null;
    dvResetSwitch();
  }
  /* 切歌失败（取源失败 / 续批失败 / 队尾等空）：回弹到当前曲目并恢复手势 */
  function dvFailBack() {
    const was = onlineState.dvSwitching;
    const pending = !!dvSlideTimer;
    dvResetSwitch();
    if (pending) {
      /* 新曲已提交、只是等滑出动画收尾时出错：直接落到新页，别回弹到旧页上 */
      dvRebuildPager();
    } else {
      const pager = dvPagerEl();
      if (pager && (was || (pager.style.transform && pager.style.transform !== 'translateY(0px)'))) dvSnapTo(0, 260);
    }
    dvPaintLoading(false);
  }

  /* 固定浮层（顶部操作按钮 / 底部播放控制）叠在整页之上：把二者高度写进 CSS 变量，
     页面内容只在二者之间的可视区里排版，避免被固定控件遮挡；--dv-page-h 用于封面按剩余高度收缩 */
  function dvSyncChromeSize() {
    const root = dvRootEl();
    if (!root) return;
    const top = root.querySelector('.dv-top-fixed');
    const bot = root.querySelector('.dv-bot-fixed');
    const th = top ? (top.offsetHeight || 0) : 0;
    const bh = bot ? (bot.offsetHeight || 0) : 0;
    root.style.setProperty('--dv-top-h', th + 'px');
    root.style.setProperty('--dv-bot-h', bh + 'px');
    const total = root.clientHeight || 0;
    if (total > 0) root.style.setProperty('--dv-page-h', Math.max(0, total - th - bh) + 'px');
  }

  function dvRebuildPager() {
    const pager = dvPagerEl();
    if (!pager) return;
    dvDrag = null;
    if (dvLoadTimer) { clearTimeout(dvLoadTimer); dvLoadTimer = 0; }
    pager.style.transition = 'none';
    pager.style.transform = '';
    pager.innerHTML = dvPagerInner();
    const root = dvRootEl();
    if (root) root.setAttribute('data-mid', String((dvCurrentTrack() || {}).mid || ''));
    dvSyncChromeSize();
    dvSetWaiting(false);
    dvBindScrubIn(pager);
    dvPrefetchLyrics();
    dvSyncLyricsOnPager();
    if (dvTimeRaf) { cancelAnimationFrame(dvTimeRaf); dvTimeRaf = 0; }
    dvPaintTimeNow();
    dvPaintState();
    dvPaintLoop();
    dvPaintLike();
    dvPaintSide(true);
  }

  /* 提交切歌：相邻页已在 pager 里就整页续滑过去（拖动 / 按钮都是酷我式整页位移），
     队尾等心动续批时先滑出、显示加载提示，新曲到了再落到新页 */
  function dvCommitDir(dir) {
    if (onlineState.dvSwitching) return;
    const list = dvList();
    const i = dvCurIndex();
    if (!list.length || i < 0) return;
    const D = FM.discoverPlayer;
    const dec = D ? D.decide({ dy: dir > 0 ? -100 : 100, dt: 1, H: 1000, index: i, len: list.length, hasTail: !!P.heartSession })
      : { action: dir > 0 ? (i < list.length - 1 ? 'next' : (P.heartSession ? 'next' : 'edge')) : (i > 0 ? 'prev' : 'edge') };
    if (dec.action === 'edge') { toast(dir > 0 ? '已经是最后一首' : '已经是第一首'); return; }
    /* 随机模式「下一首」由播放器随机取，和当前渲染的邻页不是同一首：不滑向邻页，直接切歌落新页 */
    if (dir > 0 && P.loop === 'shuffle') {
      onlineState.dvSwitching = true;
      dvSwTimerStart();
      P.next();
      return;
    }
    const pager = dvPagerEl();
    const H = pager ? (pager.clientHeight || window.innerHeight || 800) : (window.innerHeight || 800);
    const target = dir > 0 ? list[i + 1] : list[i - 1];
    onlineState.dvEnterDir = dir;
    onlineState.dvSlideAt = performance.now();
    onlineState.dvSwitching = true;
    dvSwTimerStart();
    if (pager) {
      pager.style.transition = 'transform ' + DV_SLIDE_MS + 'ms cubic-bezier(.22,.9,.24,1)';
      pager.style.transform = 'translateY(' + (dir > 0 ? -H : H) + 'px)';
    }
    if (!target) dvSetWaiting(true);
    if (dir > 0) P.next(); else P.playTrack(list[i - 1]);
  }

  function dvEnsureBindings() {
    if (onlineState.dvBound) return;
    onlineState.dvBound = true;
    P.on('track', function () {
      if (!onlineDiscoverPlayerActive()) return;
      const dir = onlineState.dvEnterDir;
      if (onlineState.dvSwitching && dir) {
        /* 等整页滑出动画走完再换成新页：滑到视口里的就是新页的邻页，换页时画面无缝接上；
           取源慢时滑出早已结束，立即落页 */
        const wait = Math.max(0, DV_SLIDE_MS - (performance.now() - (onlineState.dvSlideAt || 0)));
        if (onlineState.dvSwTimer) { clearTimeout(onlineState.dvSwTimer); onlineState.dvSwTimer = 0; }
        if (dvSlideTimer) clearTimeout(dvSlideTimer);
        dvSlideTimer = setTimeout(function () {
          dvSlideTimer = 0;
          if (!onlineDiscoverPlayerActive()) { dvResetSwitch(); return; }
          dvResetSwitch();
          dvRebuildPager();
        }, wait);
        return;
      }
      dvResetSwitch();
      dvRebuildPager();
    });
    P.on('queue', function () {
      if (!onlineDiscoverPlayerActive()) return;
      /* 切歌途中（含队尾等续批）：不动 pager，等 track 事件落到新页 */
      if (onlineState.dvSwitching) return;
      /* 播放列表被清空：丢弃旧心动批次、回到「已清空」空态（可重新加载），别让幽灵页继续显示刚清掉的歌 */
      if (!P.queue.length && !P.current) {
        onlineState.discoverTracks = [];
        onlineState.discoverTracksAt = 0;
        onlineState.dvError = '';
        if (onlineDiscoverPlayerActive()) onlineRenderBody(true);
        return;
      }
      dvRebuildPager();
    });
    P.on('state', function () {
      if (onlineDiscoverPlayerActive()) dvPaintState();
    });
    P.on('time', function () {
      if (onlineDiscoverPlayerActive()) dvPaintTime();
    });
    P.on('loop', function () {
      if (onlineDiscoverPlayerActive()) dvPaintLoop();
    });
    P.on('loading', function (on) {
      if (onlineDiscoverPlayerActive()) dvPaintLoading(on);
    });
    P.on('error', function (e) {
      if (!onlineDiscoverPlayerActive()) return;
      if (e && e.code === 'aborted') return;
      dvFailBack();
    });
    P.on('tailerror', function () {
      if (onlineDiscoverPlayerActive()) dvFailBack();
    });
    /* 队尾等续批落空（waitHeartTail 只 emit end，没有 track/error）：也要解开切换锁并回弹 */
    P.on('end', function () {
      if (onlineDiscoverPlayerActive()) dvFailBack();
    });
  }

  async function onlineLoadDiscoverPlayer(force) {
    if (onlineState.dvLoading) return;
    if (!force && onlineState.discoverTracks && Date.now() - (onlineState.discoverTracksAt || 0) < 5 * 60 * 1000) {
      dvMaybeAutoplay();
      return;
    }
    onlineState.dvLoading = true;
    onlineState.dvError = '';
    if (onlineDiscoverPlayerActive()) onlineRenderBody(true);
    try {
      /* 模型层无缓存时是否刷新由调用方决定；重试（[data-dv-retry]）不应推进后端心动游标 */
      const items = await FM.online.heart({ refresh: !!force });
      const list = (Array.isArray(items) ? items : []).map(function (it) { return FM.online.buildTrack(it); })
        .filter(function (t) { return t && t.mid; });
      if (list.length) {
        onlineState.discoverTracks = list;
        onlineState.discoverTracksAt = Date.now();
        onlineState.dvError = '';
      } else if (!(onlineState.discoverTracks && onlineState.discoverTracks.length)) {
        onlineState.dvError = '心动模式暂时没有歌曲，请稍后再试';
      } else if (force) {
        toast('刷新心动推荐失败，已显示上次内容', 'warn');
      }
    } catch (e) {
      const msg = (e && e.message) || '网络异常';
      if (force && onlineState.discoverTracks && onlineState.discoverTracks.length) toast('刷新心动推荐失败：' + msg, 'warn');
      else onlineState.dvError = msg;
    } finally {
      onlineState.dvLoading = false;
      if (onlineDiscoverPlayerActive()) onlineRenderBody(true);
      dvMaybeAutoplay();
    }
  }
  /* 进入发现播放器：已有心动会话直接沿用真实队列（并回写 discoverTracks），没有才整批入队自动播 */
  function dvMaybeAutoplay() {
    if (!onlineDiscoverPlayerActive()) return;
    if (P.heartSession && P.queue && P.queue.length) {
      /* 已有会话仍在新批次里：保留（暂停就保持暂停），不打断当前曲目；队列就是真相，避免跨批串歌 */
      onlineState.discoverTracks = P.queue.slice();
      onlineState.discoverTracksAt = onlineState.discoverTracksAt || Date.now();
      return;
    }
    const list = onlineState.discoverTracks || [];
    if (!list.length) return;
    try { FM.online.pushRecent(list[0]); } catch (e) {}
    P.setQueue(list.slice(), 0, { autoplay: true, tail: onlineHeartTail() });
  }
  /* 发现播放器数据 / 会话灯位的复位（换账号、退出登录、跨断点切换用） */
  function onlineResetDiscoverPlayer() {
    onlineState.discoverTracks = null;
    onlineState.discoverTracksAt = 0;
    onlineState.dvLoading = false;
    onlineState.dvError = '';
    dvLrcCache.clear();
    dvDrag = null;
    dvEndSheetOverlay();
    dvResetSwitch();
  }
  /* 发现播放器的 DOM / chrome 需要在窗口尺寸变化后重建（重测 --dv-top-h / --dv-bot-h / --dv-page-h） */
  function refreshDiscoverBreakpoint() {
    if (state.view !== 'music') return;
    onlineSyncDailyChrome();
    if (onlineDiscoverPlayerActive() || onlineState.navTab === 'discover') {
      onlineRenderBody(true);
      if (onlineDiscoverPlayerActive() && !(onlineState.discoverTracks && onlineState.discoverTracks.length) && !onlineState.dvLoading) {
        onlineLoadDiscover(false);
      }
    }
  }

  /* ── 复用音乐播放器的浮层：歌词页 / 播放列表 / 搜索都在 #sheet.is-music 里 ──
     静默打开（同画面不重复播移入动画），浮层收起后自动收起 #sheet 回到发现页 */
  function dvOpenSheetQuiet() {
    const sheet = refs.sheet;
    if (!sheet) return;
    sheet.style.transition = 'none';
    openSheet();
    void sheet.offsetWidth;
    sheet.style.transition = '';
  }
  function dvEndSheetOverlay() {
    dvOverlayKind = '';
    if (dvSheetObs) { try { dvSheetObs.disconnect(); } catch (e) {} dvSheetObs = null; }
  }
  function dvWatchSheetOverlay(kind) {
    dvEndSheetOverlay();
    dvOverlayKind = kind;
    if (!refs.sheet || typeof MutationObserver !== 'function') return;
    dvSheetObs = new MutationObserver(function () {
      if (!dvOverlayKind) return;
      const cls = refs.sheet.classList;
      if (!cls.contains('open')) { dvEndSheetOverlay(); return; }
      const still = dvOverlayKind === 'lyrics' ? cls.contains('mp-lrc-open') : cls.contains('mp-open');
      if (still) return;
      dvEndSheetOverlay();
      try { closeSheet(); } catch (e) {}
    });
    dvSheetObs.observe(refs.sheet, { attributes: true, attributeFilter: ['class'] });
  }
  function dvOpenSheetOverlay(kind) {
    const t = P.current;
    if (!t || !mpIsMusicTrack(t)) return;
    dvResetSwitch();
    dvDrag = null;
    dvOpenSheetQuiet();
    if (kind === 'lyrics') {
      if (mpPanelOpen) mpSetPanelOpen(false);
      mpOpenLyrics();
      dvWatchSheetOverlay('lyrics');
      return;
    }
    if (kind === 'queue') {
      /* 桌面 ≥1024 的播放列表已常驻右侧侧栏（dvSideHtml），不再走底部抽屉；窄屏保留抽屉 */
      if (!mpOverlayLayout()) { closeSheet(); dvToggleSide(); return; }
      mpSetPanelOpen(true);
      mpSetTab('queue');
      dvWatchSheetOverlay('panel');
      return;
    }
    if (kind === 'search') {
      if (!mpOverlayLayout()) { closeSheet(); openOnlineSearch(); return; }
      mpOpenSearch();
      dvWatchSheetOverlay('panel');
    }
  }
  function dvOpenQueue() {
    if (!mpOverlayLayout()) { dvToggleSide(); return; }
    dvOpenSheetOverlay('queue');
  }
  function dvOpenLyrics() { dvOpenSheetOverlay('lyrics'); }

  /* 手势：上下拖动整页跟手 + 松手按位移/速度吸附翻页，边界橡胶带阻尼（判定在 js/discover-player.js）；
     拖动时相邻曲目的完整页（含背景）跟手滑入，整体就是整页滑动，只有顶部操作按钮与底部播放控制固定不动 */
  function dvBindPager(pager) {
    pager.addEventListener('dragstart', function (e) { e.preventDefault(); });
    /* 指针丢失兜底：系统手势 / 切窗口 / 来电等导致 pointerup 收不到时，别让 dvDrag 永久卡住后续滑动 */
    let stuckTimer = 0;
    function clearStuck() { if (stuckTimer) { clearTimeout(stuckTimer); stuckTimer = 0; } }
    function abort() {
      clearStuck();
      const st = dvDrag;
      if (!st) return;
      dvDrag = null;
      if (st.lock === 1) dvSnapTo(0, 220);
    }
    pager.addEventListener('pointerdown', function (e) {
      /* 桌面端鼠标不做拖拽翻页（改用滚轮，见下方 wheel）；触屏 / 手写笔保留整页滑动 */
      if (e.pointerType === 'mouse' && (e.button !== 0 || !isMobileDevice())) return;
      if (dvDrag || onlineState.dvSwitching) return;
      /* 进度条有自己的拖动逻辑，不让它触发翻页 */
      if (e.target && e.target.closest && e.target.closest('.mp-scrub')) return;
      /* 不在这里 setPointerCapture：那会把按钮的 click 吞掉。先只记起点，
         方向锁确认是纵向翻页后再捕获（轻点按钮仍然是 click） */
      dvDrag = { y: e.clientY, x: e.clientX, t: performance.now(), dy: 0, lock: 0, id: e.pointerId };
      clearStuck();
      stuckTimer = setTimeout(abort, 8000);
    });
    pager.addEventListener('pointermove', function (e) {
      const st = dvDrag;
      if (!st || e.pointerId !== st.id) return;
      const dy = e.clientY - st.y;
      const dx = e.clientX - st.x;
      if (st.lock === 0) {
        /* 方向锁：纵向为主才认翻页，横向直接放弃本次手势 */
        if (Math.abs(dy) > Math.abs(dx) * 1.15 && Math.abs(dy) > 6) {
          st.lock = 1;
          pager.style.transition = 'none';
          try { pager.setPointerCapture && pager.setPointerCapture(st.id); } catch (err) {}
        } else if (Math.abs(dx) > 10) st.lock = -1;
      }
      if (st.lock !== 1) return;
      st.dy = dy;
      const D = FM.discoverPlayer;
      const i = dvCurIndex();
      const list = dvList();
      const offset = D ? D.rubber({ dy: dy, index: i, len: list.length, hasTail: !!P.heartSession }) : dy;
      pager.style.transform = 'translateY(' + offset + 'px)';
    });
    function end() {
      clearStuck();
      const st = dvDrag;
      if (!st) return;
      dvDrag = null;
      if (st.lock !== 1) return;
      const dy = st.dy || 0;
      const dt = Math.max(1, performance.now() - st.t);
      const H = pager.clientHeight || window.innerHeight || 800;
      const D = FM.discoverPlayer;
      const i = dvCurIndex();
      const list = dvList();
      const dec = D ? D.decide({ dy: dy, dt: dt, H: H, index: i, len: list.length, hasTail: !!P.heartSession })
        : { action: 'snap', dir: 0 };
      if (dec.action === 'snap' || dec.action === 'none') { dvSnapTo(0, 220); return; }
      if (dec.action === 'edge') { dvSnapTo(0, 220); toast(dec.dir > 0 ? '已经是最后一首' : '已经是第一首'); return; }
      dvCommitDir(dec.dir);
    }
    pager.addEventListener('pointerup', function (e) {
      if (dvDrag && e.pointerId !== dvDrag.id) return;
      end();
    });
    pager.addEventListener('pointercancel', function (e) {
      const st = dvDrag;
      if (!st || e.pointerId !== st.id) return;
      clearStuck();
      dvDrag = null;
      if (st.lock === 1) dvSnapTo(0, 220);
    });
    /* 桌面端（鼠标 / 触控板）：滚轮向下 = 下一首，向上 = 上一首；dvCommitDir 自带在途锁与边界提示 */
    pager.addEventListener('wheel', function (e) {
      if (isMobileDevice() || !onlineDiscoverPlayerActive()) return;
      /* 进度条自带拖动 / 键盘逻辑，不让滚轮触发翻页 */
      if (e.target && e.target.closest && e.target.closest('.mp-scrub')) return;
      e.preventDefault();
      const px = wheelPixels(e);
      if (!px) return;
      const now = performance.now();
      if (now - dvWheelAt > WHEEL_SWITCH_GAP) dvWheelAcc = 0;
      dvWheelAt = now;
      if (dvDrag || onlineState.dvSwitching || now < dvWheelLock) return;
      dvWheelAcc += px;
      if (Math.abs(dvWheelAcc) < WHEEL_SWITCH_MIN) return;
      const dir = dvWheelAcc > 0 ? 1 : -1;
      dvWheelAcc = 0;
      dvWheelLock = now + WHEEL_SWITCH_COOLDOWN;
      dvCommitDir(dir);
    }, { passive: false });
    /* 当前绑定对应的收尾函数：整页重绘会换掉 pager 元素，重新绑定后这里指向最新闭包 */
    dvPagerAbort = abort;
    dvPagerEnd = end;
    /* 窗口失焦 / 在页面外松手：window 级兜底监听全局只挂一次，避免每次重建 body 都累积监听 */
    if (!dvWinBound) {
      dvWinBound = true;
      window.addEventListener('blur', function () { if (dvPagerAbort) dvPagerAbort(); });
      window.addEventListener('pointerup', function (e) {
        if (dvDrag && e.pointerId === dvDrag.id && dvPagerEnd) dvPagerEnd();
      });
    }
  }
  function dvBindScrubIn(container) {
    if (!container) return;
    const page = container.querySelector('.dv-ghost[data-slot="cur"]') || container;
    const scrub = page.querySelector('.mp-scrub');
    if (scrub && !scrub.__dvScrub) {
      scrub.__dvScrub = true;
      setupScrub(scrub, { seek: function (r) { P.seekRatio(r); }, preview: null });
    }
  }
  function dvAttach(container) {
    if (!container) return;
    if (!container.__dvClick) {
      container.__dvClick = true;
      bindDragClickGuard(container);
      container.addEventListener('click', dvOnClick);
      container.addEventListener('error', dvOnImgError, true);
    }
    const pager = container.querySelector('[data-dv-pager]');
    if (pager && !pager.__dvPtr) { pager.__dvPtr = true; dvBindPager(pager); }
    dvDrag = null;
    if (dvLoadTimer) { clearTimeout(dvLoadTimer); dvLoadTimer = 0; }
    dvBindScrubIn(pager || container);
    dvSyncChromeSize();
    dvPrefetchLyrics();
    dvSyncLyricsOnPager();
    if (dvTimeRaf) { cancelAnimationFrame(dvTimeRaf); dvTimeRaf = 0; }
    dvPaintTimeNow();
    dvPaintState();
    dvPaintLoop();
    dvPaintLike();
    dvPaintSide(false);
  }
  function dvOnImgError(e) {
    const img = e.target;
    if (!img || img.tagName !== 'IMG') return;
    const cov = img.closest && img.closest('.sheet-cover.has-photo');
    if (cov) cov.classList.remove('has-photo');
  }
  function dvLike() {
    const t = P.current;
    if (!t || !mpIsMusicTrack(t)) return;
    mpLikeCurrent();   /* mpPaintLike 会回调 dvPaintLike 同步外壳上的收藏按钮 */
  }
  function dvOnClick(e) {
    if (!onlineDiscoverPlayerActive()) return;
    const tgt = e.target;
    if (!tgt || !tgt.closest) return;
    if (tgt.closest('[data-dv-reload]')) {
      /* 清空播放列表后的空态：重新取一批心动推荐并起播 */
      onlineState.discoverTracks = null;
      onlineState.discoverTracksAt = 0;
      onlineState.dvError = '';
      onlineRenderBody(true);
      onlineLoadDiscoverPlayer(false);
      return;
    }
    if (tgt.closest('[data-dv-retry]')) { onlineLoadDiscoverPlayer(false); return; }
    const actEl = tgt.closest('[data-dv-act]');
    if (actEl) {
      const act = actEl.getAttribute('data-dv-act');
      if (act === 'collapse') { setOnlineNav('recommend'); return; }
      if (act === 'search') { dvOpenSheetOverlay('search'); return; }
      if (act === 'play') { P.toggle(); return; }
      if (act === 'prev') { dvCommitDir(-1); return; }
      if (act === 'next') { dvCommitDir(1); return; }
      if (act === 'loop') { P.cycleLoop(); toast('播放模式：' + P.loopLabel); return; }
      if (act === 'like') { dvLike(); return; }
      if (act === 'more') { mpOpenMore(); return; }
      if (act === 'queue') { dvOpenQueue(); return; }
      if (act === 'side-toggle') { dvToggleSide(); return; }
      if (act === 'lyrics') { dvOpenLyrics(); return; }
      return;
    }
    /* 右侧播放列表行：播放走真实队列索引，移除走队列移除（都触发 queue/track 事件同步 pager 与侧栏） */
    if (tgt.closest('.dv-side')) {
      const rm = tgt.closest('[data-mp-remove]');
      if (rm) {
        const qi = dvSideQueueIdx(parseInt(rm.dataset.mpRemove, 10));
        if (qi >= 0) mpRemoveQueueIdx(qi);
        return;
      }
      const pl = tgt.closest('[data-mp-play]');
      if (pl) {
        const qi = dvSideQueueIdx(parseInt(pl.dataset.mpPlay, 10));
        if (qi >= 0) mpPlayQueueIdx(qi);
        return;
      }
      return;
    }
    /* 歌曲页（封面 / 歌曲信息 / 专辑行 / 歌词预览）点开歌词页；收藏行与进度行不参与点击开歌词 */
    const page = tgt.closest('.dv-ghost[data-slot="cur"]');
    if (!page) return;
    if (tgt.closest('button, a, input, select, textarea, [role="button"], [tabindex], [contenteditable="true"]')) return;
    if (tgt.closest('.mp-actions, .sheet-scrub-row')) return;
    const inner = page.querySelector('.sheet-inner');
    if (!inner || !inner.contains(tgt)) return;
    dvOpenLyrics();
  }


  /* 排行榜页：分组元数据 + 官方榜 Top3（5 分钟内存缓存，与客户端 fresh 缓存对齐）。失败保留旧数据 */
  function rkHasData(v) {
    if (!v) return false;
    return RK_GROUPS.some(function (g) { return Array.isArray(v[g]) && v[g].length > 0; });
  }
  function rkFailed(v) {
    return !!(v && Array.isArray(v.failed) && v.failed.length);
  }
  function rkOnChartsPage() {
    return state.view === 'music' && onlineState.tab === 'discover' && !onlineState.playlistId
      && !onlineState.dailyOpen && !onlineState.artistOpen && !onlineState.chartOpen && onlineState.navTab === 'charts';
  }
  async function onlineLoadRankings(force) {
    if (onlineState.rankingsLoading) return;
    if (!force && onlineState.rankings && Date.now() - onlineState.rankingsAt < 5 * 60 * 1000) return;
    onlineState.rankingsLoading = true;
    onlineState.rankingsError = '';
    if (rkOnChartsPage() && !onlineState.rankings) onlineRenderBody(true);
    try {
      const val = await FM.online.rankings({ refresh: !!force });
      if (rkHasData(val)) {
        onlineState.rankings = val;
        /* 部分分组失败时不置新鲜期：下次进入排行榜页会重新拉失败的榜 */
        onlineState.rankingsAt = rkFailed(val) ? 0 : Date.now();
        onlineState.rankingsError = '';
      } else if (!onlineState.rankings) {
        onlineState.rankingsError = '暂无排行榜数据';
      } else {
        toast('刷新排行榜失败，已显示上次内容', 'warn');
      }
    } catch (e) {
      const msg = (e && e.message) || '网络异常';
      if (onlineState.rankings) toast('刷新排行榜失败：' + msg, 'warn');
      else onlineState.rankingsError = msg;
    } finally {
      onlineState.rankingsLoading = false;
      if (rkOnChartsPage()) onlineRenderBodyKeepScroll(true);
    }
  }

  /* 榜单详情子页：按榜单 id 拉完整歌单（playlist 接口带缓存），打开子页时调 */
  function onlineChartTracks() {
    const pl = onlineState.chartDetail;
    if (!pl || String(pl.id) !== String(onlineState.chartId)) return [];
    return Array.isArray(pl.tracks) ? pl.tracks : [];
  }
  async function onlineLoadChart(id, force) {
    const cid = String(id || '');
    if (!cid) return;
    if (!force && onlineState.chartDetail && String(onlineState.chartDetail.id) === cid) return;
    const my = onlineState.chartSeq;
    onlineState.chartLoading = true;
    onlineState.chartError = '';
    if (state.view === 'music' && onlineState.chartOpen && String(onlineState.chartId) === cid) onlineRenderBody(true);
    try {
      const pl = await FM.online.playlist(cid);
      if (my !== onlineState.chartSeq || !onlineState.chartOpen || String(onlineState.chartId) !== cid) return;
      if (pl) onlineState.chartDetail = pl;
      else onlineState.chartError = '榜单数据为空';
    } catch (e) {
      if (my !== onlineState.chartSeq || !onlineState.chartOpen || String(onlineState.chartId) !== cid) return;
      onlineState.chartError = (e && e.message) || '网络异常';
    } finally {
      if (my === onlineState.chartSeq) {
        onlineState.chartLoading = false;
        if (state.view === 'music' && onlineState.chartOpen && String(onlineState.chartId) === cid) onlineRenderBodyKeepScroll(true);
      }
    }
  }
  function onlineOpenChart(group, key) {
    if (state.view !== 'music') return;
    const g = RK_GROUPS.indexOf(group) >= 0 ? group : '';
    const meta = g ? rkFind(g, key) : null;
    if (!meta || !meta.id) return;
    closeMenu();
    dvLeave();
    /* 记住入口控件：返回排行榜后把焦点还回去（卡片可键盘操作） */
    let focusSel = '';
    const ae = document.activeElement;
    if (ae && ae.closest && ae.closest('[data-rk-open]')) focusSel = '[data-rk-open="' + (g + ':' + String(key)).replace(/["\\]/g, '\\$&') + '"]';
    onlineState.chartHomeScroll = refs.view ? refs.view.scrollTop : 0;
    onlineState.chartOpen = true;
    onlineState.chartId = String(meta.id);
    onlineState.chartKey = String(key || '');
    onlineState.chartGroup = g;
    onlineState.chartMeta = meta;
    onlineState.chartDetail = null;
    onlineState.chartError = '';
    onlineState.chartSeq++;
    onlineState.chartFocusSel = focusSel;
    onlineState.chartFocusPending = true;
    onlineState.odFocusSel = '';
    onlineSyncChartChrome();
    onlineRenderBody(true);
    odSetScroll(0);
    onlineLoadChart(onlineState.chartId, false);
  }
  /* 打开子页会替换 DOM：焦点掉到 body 时补回返回按钮，绑在 .online-view 上的 Escape 才能继续生效；
     用户已经点/移到别处时别抢焦点 */
  function onlineChartTakeFocus(body) {
    if (!onlineState.chartFocusPending || !body) return;
    const ae = document.activeElement;
    const lost = !ae || ae === document.body;
    const onBack = !!(ae && ae.classList && ae.classList.contains('cd-back'));
    if (!lost && !onBack && body.contains(ae)) return;
    const back = body.querySelector('[data-cd-back]');
    if (back) {
      try { back.focus({ preventScroll: true }); } catch (e) {}
      onlineState.chartFocusPending = false;
    }
  }
  function onlineCloseChart() {
    if (!onlineState.chartOpen) return false;
    const focusSel = onlineState.chartFocusSel || '';
    onlineState.chartOpen = false;
    onlineState.chartId = '';
    onlineState.chartKey = '';
    onlineState.chartGroup = '';
    onlineState.chartMeta = null;
    onlineState.chartDetail = null;
    onlineState.chartError = '';
    onlineState.chartLoading = false;
    onlineState.chartSeq++;
    onlineState.chartFocusPending = false;
    onlineState.chartFocusSel = '';
    onlineState.odFocusSel = '';
    closeMenu();
    onlineSyncChartChrome();
    onlineRenderBody(true);
    paintOnlineHead();
    odSetScroll(onlineState.chartHomeScroll || 0);
    if (focusSel) {
      const root = onlineRoot();
      const target = root && root.querySelector(focusSel);
      if (target) { try { target.focus({ preventScroll: true }); } catch (e) {} }
    }
    return true;
  }
  /* ══════════════════════════════════════════════════════════
     热门歌单子页（首页「全部歌单」瓷贴入口，设计见 plan/playlist-square-mockup.html）
     数据：FM.online.square() → { treasure, hotTags, expert, discover, guess, failed }
          FM.online.squareCategory({ cat, kind, limit, offset }) → { items, total, more }
     两层：plazaCat 为空 = 总览（宝藏歌单 / 热门分类 / 今日达人推荐 / 音乐新发现 / 这些歌单你一定在找）
          plazaCat 非空 = 分类结果列表
     歌单详情复用 playlistId（渲染优先级高于 plazaOpen）
     ══════════════════════════════════════════════════════════ */
  const PLAZA_CAT_LIMIT = 24;
  /* 顶部分类 Tab = 推荐（总览） + 官方/精品 + 接口返回的热门分类；热门分类不做写死兜底，
     接口失败时只保留固定项，总览里给出重试入口 */
  const PLAZA_FIXED_TABS = ['官方', '精品'];
  function plazaTagList() {
    const d = onlineState.plaza || {};
    const raw = Array.isArray(d.hotTags) ? d.hotTags : [];
    const out = [];
    const seen = {};
    function add(v) {
      const s = String(v || '').trim();
      if (!s || s === '推荐' || seen[s]) return;
      seen[s] = 1;
      out.push(s);
    }
    PLAZA_FIXED_TABS.forEach(add);
    raw.forEach(add);
    return out;
  }
  function plazaTabList() {
    return ['推荐'].concat(plazaTagList());
  }

  function onlineSyncPlazaChrome() {
    const wrap = onlineRoot();
    if (wrap) wrap.classList.toggle('is-plaza', !!onlineState.plazaOpen);
    paintTabbar();
  }
  function onlineSyncPlazaTop() {
    const wrap = onlineRoot();
    const top = wrap && wrap.querySelector('.ps-top');
    if (top && refs.view) top.classList.toggle('solid', refs.view.scrollTop > 8);
  }
  function onlinePlazaTakeFocus(body) {
    if (!onlineState.plazaFocusPending || !body) return;
    const ae = document.activeElement;
    const lost = !ae || ae === document.body;
    const onBack = !!(ae && ae.classList && ae.classList.contains('ps-top-back'));
    if (!lost && !onBack && body.contains(ae)) return;
    const back = body.querySelector('[data-ps-back]');
    if (back) { try { back.focus({ preventScroll: true }); } catch (e) {} }
    onlineState.plazaFocusPending = false;
  }
  function onlineResetPlaza() {
    onlineState.plazaOpen = false;
    onlineState.plazaCat = '';
    onlineState.plazaCatName = '';
    onlineState.plazaCatValue = '';
    onlineState.plazaCatKind = 'list';
    onlineState.plazaCatItems = null;
    onlineState.plazaCatError = '';
    onlineState.plazaCatLoading = false;
    onlineState.plazaCatMore = false;
    onlineState.plazaCatOffset = 0;
    onlineState.plazaLoading = false;
    onlineState.plazaSeq++;
    onlineState.plazaCatSeq++;
    onlineState.plazaFocusPending = false;
    onlineState.plazaFocusSel = '';
    onlineSyncPlazaChrome();
  }

  function onlineOpenPlaza() {
    if (state.view !== 'music' || onlineState.plazaOpen) return;
    closeMenu();
    dvLeave();
    onlineState.plazaHomeScroll = refs.view ? refs.view.scrollTop : 0;
    let focusSel = '';
    const ae = document.activeElement;
    if (ae && ae.closest && ae.closest('[data-oh-tile="all"]')) focusSel = '[data-oh-tile="all"]';
    onlineState.plazaFocusSel = focusSel;
    onlineState.plazaOpen = true;
    onlineState.plazaCat = '';
    onlineState.plazaCatName = '';
    onlineState.plazaCatItems = null;
    onlineState.plazaCatError = '';
    onlineState.plazaCatLoading = false;
    onlineState.plazaCatSeq++;
    onlineState.plazaFocusPending = true;
    onlineSyncPlazaChrome();
    onlineRenderBody(true);
    odSetScroll(0);
    const fresh = onlineState.plaza && (Date.now() - (onlineState.plazaAt || 0)) < 5 * 60 * 1000;
    if (fresh) onlineState.plazaFocusPending = false;
    else onlineLoadPlaza(false);
  }
  function onlineClosePlaza() {
    if (!onlineState.plazaOpen) return false;
    const focusSel = onlineState.plazaFocusSel || '';
    onlineResetPlaza();
    closeMenu();
    onlineRenderBody(true);
    paintOnlineHead();
    odSetScroll(onlineState.plazaHomeScroll || 0);
    if (focusSel) {
      const root = onlineRoot();
      const target = root && root.querySelector(focusSel);
      if (target) { try { target.focus({ preventScroll: true }); } catch (e) {} }
    }
    return true;
  }
  async function onlineLoadPlaza(force) {
    if (onlineState.plazaLoading) return;
    onlineState.plazaLoading = true;
    onlineState.plazaError = '';
    const seq = ++onlineState.plazaSeq;
    if (onlineState.plazaOpen && !onlineState.plazaCat) onlineRenderBody(true);
    try {
      const d = await FM.online.square({ refresh: !!force });
      if (seq !== onlineState.plazaSeq) return;
      onlineState.plaza = d || { treasure: {}, hotTags: [], expert: [], discover: [], guess: [], failed: [] };
      onlineState.plazaAt = Date.now();
    } catch (e) {
      if (seq !== onlineState.plazaSeq) return;
      onlineState.plazaError = (e && e.message) || '网络异常';
      if (onlineState.plaza) toast('刷新热门歌单失败：' + onlineState.plazaError, 'warn');
    } finally {
      if (seq === onlineState.plazaSeq) {
        onlineState.plazaLoading = false;
        if (onlineState.plazaOpen && !onlineState.plazaCat) { onlineRenderBody(true); onlineSyncPlazaTop(); }
      }
    }
  }
  function plazaCatMeta(name) {
    const nm = String(name || '').trim();
    if (nm === '精品') return { name: '精品', kind: 'highquality', value: '全部' };
    return { name: nm, kind: 'list', value: nm };
  }
  /* 分类结果层清空回到总览：总览下的顶部分类 Tab 高亮「推荐」 */
  function onlinePlazaClearCat() {
    onlineState.plazaCat = '';
    onlineState.plazaCatName = '';
    onlineState.plazaCatValue = '';
    onlineState.plazaCatKind = 'list';
    onlineState.plazaCatItems = null;
    onlineState.plazaCatError = '';
    onlineState.plazaCatLoading = false;
    onlineState.plazaCatMore = false;
    onlineState.plazaCatOffset = 0;
    onlineState.plazaCatSeq++;
  }
  /* 顶部分类 Tab 切换：推荐 = 总览（plazaCat 为空）；其它分类 = 分类结果页。
     已在推荐 Tab 时再点「推荐」不改状态（刷新总览走右上角刷新按钮） */
  function onlinePlazaSetTab(name) {
    const nm = String(name || '').trim() || '推荐';
    if (nm === '推荐') {
      if (!onlineState.plazaCat) return;
      onlinePlazaClearCat();
      onlineRenderBody(true);
      odSetScroll(0);
      return;
    }
    onlineOpenPlazaCat(nm);
  }
  function onlineOpenPlazaCat(name) {
    const meta = plazaCatMeta(name);
    if (!meta.name) return;
    onlineState.plazaCat = meta.name;
    onlineState.plazaCatName = meta.name;
    onlineState.plazaCatValue = meta.value;
    onlineState.plazaCatKind = meta.kind;
    onlineState.plazaCatItems = null;
    onlineState.plazaCatError = '';
    onlineState.plazaCatLoading = false;
    onlineState.plazaCatMore = false;
    onlineState.plazaCatOffset = 0;
    onlineState.plazaCatSeq++;
    odSetScroll(0);
    onlineLoadPlazaCat(false);
  }
  function onlinePlazaBackCat() {
    if (!onlineState.plazaCat) return false;
    onlinePlazaClearCat();
    onlineRenderBody(true);
    odSetScroll(0);
    return true;
  }
  async function onlineLoadPlazaCat(more, force) {
    if (!onlineState.plazaCat || onlineState.plazaCatLoading) return;
    const kind = onlineState.plazaCatKind || 'list';
    const cat = onlineState.plazaCatValue || onlineState.plazaCatName || '全部';
    const offset = more ? (onlineState.plazaCatOffset || 0) : 0;
    const seq = ++onlineState.plazaCatSeq;
    onlineState.plazaCatLoading = true;
    onlineState.plazaCatError = '';
    if (onlineState.plazaOpen) onlineRenderBody(true);
    try {
      const d = await FM.online.squareCategory({ cat: cat, kind: kind, limit: PLAZA_CAT_LIMIT, offset: offset, refresh: !!force });
      if (seq !== onlineState.plazaCatSeq) return;
      const items = (d && d.items) || [];
      onlineState.plazaCatItems = more ? (onlineState.plazaCatItems || []).concat(items) : items;
      onlineState.plazaCatMore = !!(d && d.more);
      onlineState.plazaCatOffset = offset + items.length;
    } catch (e) {
      if (seq !== onlineState.plazaCatSeq) return;
      onlineState.plazaCatError = (e && e.message) || '网络异常';
      if (more) toast('加载更多失败：' + onlineState.plazaCatError, 'warn');
    } finally {
      if (seq === onlineState.plazaCatSeq) {
        onlineState.plazaCatLoading = false;
        if (onlineState.plazaOpen && onlineState.plazaCat) onlineRenderBody(true);
      }
    }
  }

  function plazaCardHtml(it) {
    const id = String((it && it.id) || '');
    const name = String((it && it.name) || '');
    return '<button type="button" class="ps-card" data-ol-playlist="' + esc(id) + '" aria-label="打开歌单：' + esc(name) + '">' +
      '<span class="ps-cov">' + onlineCoverHtml(it, 'ps-cov-img', '240y240') +
        '<span class="ps-count">' + icon('headphones') + '<span>' + esc(onlineFmtCount(it && it.playCount)) + '</span></span>' +
      '</span>' +
      '<b class="ps-name">' + esc(name) + '</b>' +
    '</button>';
  }
  function plazaRailHtml(list) {
    return '<div class="ps-rail">' + (list || []).map(plazaCardHtml).join('') + '</div>';
  }
  function plazaSectionHtml(title, body, action) {
    return '<section class="ps-section"><div class="ps-sec-head"><h2>' + esc(title) + '</h2>' +
      (action || '') + '</div>' + body + '</section>';
  }
  /* 热门分类网格：只管热门分类（不含官方/精品/推荐，这两项走顶部 Tab 入口） */
  function plazaCatList() {
    return plazaTagList().filter(function (t) { return PLAZA_FIXED_TABS.indexOf(t) < 0; });
  }
  function plazaGuestHtml(expired) {
    const admin = onlineCanManage();
    const btn = admin ? '<button type="button" class="ps-guest-btn" data-ol-qr="1">去登录</button>' : '';
    const tip = expired
      ? '<b>网易云登录已失效，请重新扫码登录</b><em>重新登录后自动同步你的宝藏歌单</em>'
      : '<b>登录网易云，查看你的宝藏歌单</b><em>按你的口味每日更新，登录后自动同步</em>';
    return '<div class="ps-guest">' +
      '<span class="ps-guest-ic">' + icon('netease') + '</span>' +
      '<span class="ps-guest-txt">' + tip + '</span>' +
      btn +
    '</div>';
  }
  function plazaSkeletonHtml(n) {
    let s = '';
    for (let i = 0; i < n; i++) s += '<div class="ps-card ps-skel" aria-hidden="true"><span class="ps-cov"></span><span class="ps-skel-line"></span></div>';
    return '<div class="ps-grid-3">' + s + '</div>';
  }
  function plazaOverviewBodyHtml() {
    const d = onlineState.plaza;
    const loading = onlineState.plazaLoading;
    if (!d) {
      if (onlineState.plazaError) {
        return '<div class="ps-page"><div class="ol-state err"><span>热门歌单加载失败：' + esc(onlineState.plazaError) + '</span>' +
          '<button type="button" class="btn ol-retry" data-ps-retry="plaza">重试</button></div></div>';
      }
      return '<div class="ps-page">' + (loading ? plazaSkeletonHtml(6) : '<div class="ol-state"><span>暂无数据</span></div>') + '</div>';
    }
    const t = d.treasure || {};
    let treasureBody;
    if (!t.loggedIn) treasureBody = plazaGuestHtml(!!t.error);
    else if (Array.isArray(t.items) && t.items.length) treasureBody = '<div class="ps-grid-3">' + t.items.map(plazaCardHtml).join('') + '</div>';
    else if (t.error) treasureBody = '<div class="ps-note">' + esc(t.error) + '</div>';
    else treasureBody = '<div class="ps-note">登录后同步你的宝藏歌单</div>';
    const title = t.loggedIn ? (String(t.nickname || '我') + '的宝藏歌单') : '宝藏歌单';

    const cats = plazaCatList();
    let catBody;
    if (cats.length) {
      catBody = '<div class="ps-cats">' + cats.map(function (c) {
        return '<button type="button" class="ps-cat" data-ps-cat="' + esc(c) + '">' + esc(c) + '</button>';
      }).join('') + '</div>';
    } else if ((d.failed || []).indexOf('hotTags') >= 0 && !loading) {
      catBody = '<div class="ps-note">热门分类加载失败' +
        '<button type="button" class="btn ol-retry" data-ps-retry="plaza">重试</button></div>';
    } else {
      catBody = '<div class="ps-note">暂无热门分类</div>';
    }

    let html = '<section class="ps-treasure"><div class="ps-treasure-head">' +
        '<button type="button" class="ps-refresh" data-ps-refresh aria-label="换一批">' + icon('refresh') + '</button>' +
        '<h2>' + esc(title) + '</h2></div>' + treasureBody + '</section>';
    html += plazaSectionHtml('热门分类', catBody);
    if (Array.isArray(d.expert) && d.expert.length) html += plazaSectionHtml('今日达人推荐', plazaRailHtml(d.expert));
    if (Array.isArray(d.discover) && d.discover.length) html += plazaSectionHtml('音乐新发现', plazaRailHtml(d.discover));
    if (Array.isArray(d.guess) && d.guess.length) html += plazaSectionHtml('这些歌单，你一定在找', '<div class="ps-grid-6">' + d.guess.map(plazaCardHtml).join('') + '</div>');
    if (loading) html += '<div class="ps-loading"><i class="ol-spin" aria-hidden="true"></i><span>正在刷新…</span></div>';
    return '<div class="ps-page">' + html + '</div>';
  }
  function plazaCatBodyHtml() {
    const items = onlineState.plazaCatItems;
    const loading = onlineState.plazaCatLoading;
    const err = onlineState.plazaCatError;
    let inner;
    if (!items && loading) inner = plazaSkeletonHtml(6);
    else if (!items && err) {
      inner = '<div class="ol-state err"><span>加载失败：' + esc(err) + '</span>' +
        '<button type="button" class="btn ol-retry" data-ps-retry="cat">重试</button></div>';
    } else if (!items || !items.length) {
      inner = '<div class="ol-state"><span>这个分类暂时没有歌单</span></div>';
    } else {
      inner = '<div class="ps-grid-6">' + items.map(plazaCardHtml).join('') + '</div>';
      if (loading) inner += '<div class="ps-loading"><i class="ol-spin" aria-hidden="true"></i><span>加载中…</span></div>';
      else if (onlineState.plazaCatMore) inner += '<div class="ps-more-row"><button type="button" class="ps-load-more" data-ps-cat-more="1">加载更多</button></div>';
    }
    return '<div class="ps-page">' + inner + '</div>';
  }
  function plazaTabsHtml() {
    const cur = onlineState.plazaCat ? (onlineState.plazaCatName || '') : '推荐';
    return '<nav class="ps-tabs" data-ps-tabs aria-label="歌单分类">' + plazaTabList().map(function (t) {
      const on = t === cur ? ' is-on' : '';
      return '<button type="button" class="ps-tab' + on + '" data-ps-tab="' + esc(t) + '" aria-pressed="' + (t === cur ? 'true' : 'false') + '">' + esc(t) + '</button>';
    }).join('') + '</nav>';
  }
  function onlinePlazaPageHtml() {
    const inCat = !!onlineState.plazaCat;
    const title = inCat ? (onlineState.plazaCatName || '热门歌单') : '热门歌单';
    const top = '<header class="ps-top" data-ps-top>' +
      '<button type="button" class="ps-top-back" data-ps-back aria-label="返回">' + icon('chevron') + '</button>' +
      '<h1 class="ps-top-title">' + esc(title) + '</h1>' +
      '<span class="ps-top-r"><button type="button" class="ps-top-btn" data-ps-refresh aria-label="换一批">' + icon('refresh') + '</button></span>' +
    '</header>';
    const tabs = plazaTabsHtml();
    const body = inCat ? plazaCatBodyHtml() : plazaOverviewBodyHtml();
    return '<div class="ps-wrap">' + top + tabs + body + '</div>';
  }

  /* ── 榜单详情：批量收藏 / 全部入队 / 行菜单（与每日推荐口径一致） ── */
  function onlineChartLikeAll() {
    const tracks = onlineChartTracks();
    if (!tracks.length) return;
    const wasAll = cdAllLiked(tracks);
    const changed = FM.online.setLikedMany(tracks, !wasAll);
    onlineRenderBodyKeepScroll(true);
    if (wasAll) toast(changed ? '已取消收藏全部' : '收藏里本来就没有这些歌曲');
    else if (!changed) toast('这些歌曲已在收藏中');
    else toast(changed === tracks.length ? '已收藏全部 ' + tracks.length + ' 首' : '已收藏 ' + changed + ' 首');
  }
  function onlineChartAddAll() {
    const tracks = onlineChartTracks();
    if (!tracks.length) return;
    const nm = (onlineState.chartMeta && (onlineState.chartMeta.short || onlineState.chartMeta.name)) || '榜单';
    const have = new Set((P.queue || []).map(function (x) { return x.id; }));
    const add = tracks.filter(function (t) { return !have.has(t.id); });
    if (!add.length) { toast(nm + '已全部在播放队列中'); return; }
    P.addToQueue(add);
    syncOnlineRows(refs.view || document);
    toast('已加入播放队列（' + add.length + ' 首）');
  }
  /* 单曲收藏变化后同步「收藏全部」按钮状态，不整页重绘（保住焦点与滚动） */
  function onlineChartPaintLikeAll() {
    const wrap = onlineRoot();
    if (!wrap) return;
    const tracks = onlineChartTracks();
    const lb = wrap.querySelector('[data-cd-likeall]');
    if (!lb) return;
    const all = cdAllLiked(tracks);
    const disabled = !tracks.length;
    lb.disabled = disabled;
    lb.classList.toggle('on', all);
    lb.setAttribute('aria-pressed', all ? 'true' : 'false');
    lb.setAttribute('aria-label', all ? '取消收藏全部' : '收藏全部');
    lb.title = all ? '取消收藏全部' : '收藏全部';
    lb.innerHTML = icon(all ? 'heart-fill' : 'heart');
  }
  function onlineChartRowMenu(anchor, idx) {
    const tracks = onlineChartTracks();
    const it = tracks[idx];
    if (!it) return;
    const liked = FM.online.isLiked(it.id);
    openMenu(anchor, [
      { label: '播放', icon: 'play', onClick: function () { playOnlineItems(tracks, idx); } },
      { label: '加入播放队列', icon: 'queue-add', onClick: function () { onlineAddTrackToQueue(it); } },
      { label: liked ? '取消收藏' : '收藏', icon: liked ? 'heart-fill' : 'heart', onClick: function () {
        const on = FM.online.toggleLike(it);
        onlineChartPaintLikeAll();
        toast(on ? '已收藏' : '已取消收藏');
      } }
    ]);
  }

  /* 首页点歌：按来源取队列（新歌 / 猜你喜欢当前展示的 4 首 / 榜单） */
  function ohFindItem(mid) {
    const id = String(mid == null ? '' : mid);
    if (!id) return null;
    const H = onlineState.home || {};
    const pools = [
      H.newsong || [],
      H.hotSongs || [],
      (H.charts || []).reduce(function (a, c) { return a.concat(c.tracks || []); }, []),
      (onlineState.recs && onlineState.recs.items) || [],
      onlineState.searchItems || []
    ];
    for (let i = 0; i < pools.length; i++) {
      const arr = pools[i];
      for (let j = 0; j < arr.length; j++) {
        if (arr[j] && String(arr[j].id) === id) return arr[j];
      }
    }
    return null;
  }
  function ohMixList() {
    const H = onlineState.home || {};
    /* 每日推荐 / 私人漫游：优先用网易云每日推荐歌曲接口；失败或未返回时回退首页混编 */
    if (Array.isArray(H.dailySongs) && H.dailySongs.length) return H.dailySongs.slice();
    const seen = {};
    const out = [];
    function add(arr) {
      (arr || []).forEach(function (x) {
        const k = x && x.id != null ? String(x.id) : '';
        if (k && !seen[k]) { seen[k] = 1; out.push(x); }
      });
    }
    add(H.newsong);
    add(H.hotSongs);
    (H.charts || []).forEach(function (c) { add((c.tracks || []).slice(0, 5)); });
    return out;
  }
  function onlinePlayMix(shuffle) {
    const list = ohMixList();
    if (!list.length) { toast('推荐内容还在加载，请稍候', 'warn'); return; }
    if (shuffle) {
      for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = list[i]; list[i] = list[j]; list[j] = tmp;
      }
    }
    playOnlineItems(list, 0);
  }
  function onlinePlayFrom(el) {
    const src = el.dataset.ohPlay || '';
    const idx = Number(el.dataset.ohIdx) || 0;
    const H = onlineState.home || {};
    if (src === 'newsong') { playOnlineItems(H.newsong || [], idx); return; }
    if (src === 'recs') { playOnlineItems(ohRecsView().items, idx); return; }
    if (src === 'chart') {
      const key = el.dataset.ohKey || '';
      const c = (H.charts || []).filter(function (x) { return x.key === key; })[0];
      if (c) playOnlineItems(c.tracks || [], idx);
      return;
    }
    /* 排行榜页：推荐/曲风/全球卡片直接按榜单 id 拉完整曲目播；官方榜行播 Top3 预览里的那一首；详情页播整榜 */
    if (src === 'rank-direct') {
      const rkId = el.dataset.rkId || '';
      if (rkId) onlinePlayPlaylist(rkId, 0);
      return;
    }
    if (src === 'rank-official') {
      const c = rkFind('official', el.dataset.rkKey || '');
      if (!c) return;
      const tracks = Array.isArray(c.tracks) ? c.tracks : [];
      if (tracks.length) playOnlineItems(tracks, idx);
      else onlinePlayPlaylist(c.id, 0);
      return;
    }
    if (src === 'rank-detail') {
      const tracks = onlineChartTracks();
      if (tracks.length) playOnlineItems(tracks, idx);
    }
  }
  async function onlinePlayPlaylist(id, start) {
    if (!id) return;
    try {
      const pl = await FM.online.playlist(id);
      if (pl && pl.tracks && pl.tracks.length) playOnlineItems(pl.tracks, Math.max(0, Number(start) || 0));
      else toast('这个歌单里还没有歌曲', 'warn');
    } catch (e) {
      toast('播放歌单失败：' + ((e && e.message) || '网络异常'), 'warn');
    }
  }
  function ohScrollTo(id) {
    const wrap = onlineRoot();
    const el = wrap && wrap.querySelector('#' + id);
    if (!el) return;
    try { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { try { el.scrollIntoView(); } catch (e2) {} }
  }
  function onlineTile(key) {
    if (key === 'hero') { onlineOpenDaily(); return; }
    if (key === 'heart') { onlineOpenHeart(); return; }
    if (key === 'roam') { onlinePlayMix(true); return; }
    if (key === 'charts') { setOnlineNav('charts'); return; }
    if (key === 'discover') { onlineOpenRecList(); return; }
    if (key === 'all') { onlineOpenPlaza(); return; }
    if (key === 'artists') { onlineOpenArtistList(); return; }
    if (key === 'recs') { onlineRotateRecs(); ohScrollTo('ol-sec-recs'); return; }
    if (key === 'newsong') { onlineOpenNewsongs(); return; }
    if (key === 'albums') { ohScrollTo('ol-sec-albums'); }
  }

  /* ══════════════════════════════════════════════════════════
     每日推荐子页（版式见 plan/daily-recommend-mockup.html）
     数据：FM.online.daily() → 网易云每日推荐歌曲（管理员登录后的 Cookie，全站共享）
     结构：叠层顶栏 + 暖色 Hero（右上光盘内嵌今日第 1 首封面）+ 操作行 + 更新信息条
           + 30 首列表（播放态均衡器 / 加入队列 / 收藏 / 更多）+ 多选批量条
     ══════════════════════════════════════════════════════════ */
  const OD_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const OD_DOTS = '<i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i>'.repeat(4);

  function odDateParts() {
    /* 封面日期与曲目口径保持一致：都按北京时间（UTC+8）取，非东八区设备上也不会差一天 */
    const d = new Date(Date.now() + 8 * 3600 * 1000);
    return { day: String(d.getUTCDate()), mon: OD_MONTHS[d.getUTCMonth()] || '' };
  }
  /* 与 tools/netease.js 的 beijingDay 对齐：每日推荐按北京时间 0 点更新 */
  function odBjtDay() {
    return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  }
  /* 自绘图标：图片里需要的「队列全部 / 收藏全部 / 清单多选 / 闪光」在全局 sprite 里没有对应造型 */
  function odSvg(name) {
    const open = '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
    if (name === 'queue-all') return open + '<path d="M4 6h9M4 12h7M4 18h5"/><path d="M18.5 12.5v7M15 16h7"/></svg>';
    if (name === 'like-all') return open + '<path d="M10.5 19.2C7.8 17.3 4 14.5 4 10.8 4 8.6 5.7 7 7.8 7c1.4 0 2.6.7 3.4 1.8.8-1.1 2-1.8 3.4-1.8 2.1 0 3.8 1.6 3.8 3.8 0 3.7-3.8 6.5-7.9 8.4Z"/><path d="M19.5 1.5v5M17 4h5"/></svg>';
    if (name === 'like-all-fill') return open + '<path d="M10.5 19.2C7.8 17.3 4 14.5 4 10.8 4 8.6 5.7 7 7.8 7c1.4 0 2.6.7 3.4 1.8.8-1.1 2-1.8 3.4-1.8 2.1 0 3.8 1.6 3.8 3.8 0 3.7-3.8 6.5-7.9 8.4Z" fill="currentColor" stroke="none"/><path d="M19.5 1.5v5M17 4h5"/></svg>';
    if (name === 'checklist') return open + '<path d="m4 6.6 1.5 1.5L8 5.4M4 12l1.5 1.5L8 10.8M4 17.4 5.5 18.9 8 16.2M11.5 6.6h8.5M11.5 12h8.5M11.5 17.4h8.5"/></svg>';
    if (name === 'sparkle') return open + '<path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="m19 15 .9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z"/></svg>';
    /* 多选抽屉底栏：添加到（圆角方框 + 加号）/ 下载（圆圈 + 下箭头）/ 下一首播放（播放三角 + 加号） */
    if (name === 'add-to') return open + '<rect x="4" y="4" width="16" height="16" rx="4.6"/><path d="M12 8.5v7M8.5 12h7"/></svg>';
    if (name === 'dl-circle') return open + '<circle cx="12" cy="12" r="8.6"/><path d="M12 7.6v8.2m0 0 2.9-2.9M12 15.8l-2.9-2.9"/></svg>';
    if (name === 'play-next') return open + '<path d="M5.4 5.3v13.4l10.7-6.7z"/><path d="M19 14.6v5.4M16.3 17.3h5.4"/></svg>';
    if (name === 'activity') return open + '<path d="M2.5 12h4l2-6 4 13 2.5-7h6.5"/></svg>';
    return '';
  }
  function odLeadInner(added) {
    return '<span class="od-circ">' + icon(added ? 'check' : 'plus') + '</span>';
  }

  /* Hero 背景：暖粉底 + 左侧柔光 + 朝右下倾斜的内卡片外框（水平错切，底边保持水平） */
  function odHeroBg() {
    /* preserveAspectRatio=none：窄屏 374×224 保持设计稿比例；桌面宽幅时把倾斜内卡片横向铺开，避免默认 slice 只裁出两条斜线 */
    return '<svg class="od-hero-bg" viewBox="0 0 374 224" preserveAspectRatio="none" aria-hidden="true">' +
      '<defs>' +
        '<linearGradient id="odhbg" x1="0" y1="0" x2=".5" y2="1"><stop offset="0" stop-color="#FBE8E1"/><stop offset=".28" stop-color="#F7C2B8"/><stop offset=".56" stop-color="#F4AEA3"/><stop offset=".82" stop-color="#F7D0C8"/><stop offset="1" stop-color="#FAE2DB"/></linearGradient>' +
        '<radialGradient id="odhleft" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#F09790" stop-opacity=".9"/><stop offset=".62" stop-color="#F2A59C" stop-opacity=".38"/><stop offset="1" stop-color="#F3AEA5" stop-opacity="0"/></radialGradient>' +
        '<radialGradient id="odhcream" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#FFF6F0" stop-opacity=".8"/><stop offset="1" stop-color="#FFF6F0" stop-opacity="0"/></radialGradient>' +
        '<linearGradient id="odhtint" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFF4EF" stop-opacity=".32"/><stop offset=".5" stop-color="#FFFFFF" stop-opacity=".08"/><stop offset="1" stop-color="#FFEBD6" stop-opacity=".34"/></linearGradient>' +
        '<clipPath id="odhtilt"><rect x="83" y="-30" width="269" height="252" rx="26"/></clipPath>' +
      '</defs>' +
      '<rect width="374" height="224" fill="url(#odhbg)"/>' +
      '<circle cx="20" cy="96" r="112" fill="url(#odhleft)"/>' +
      '<circle cx="42" cy="10" r="92" fill="url(#odhcream)" opacity=".8"/>' +
      '<g transform="matrix(1 0 0.0699 1 0 0)">' +
        '<rect x="83" y="-30" width="269" height="252" rx="26" fill="url(#odhtint)"/>' +
        '<g clip-path="url(#odhtilt)" fill="none" stroke="#FFF" stroke-opacity=".16" stroke-width="1.2">' +
          '<path d="M40 260 320-10"/><path d="M90 280 370 10"/><path d="M150 292 410 44"/>' +
        '</g>' +
        '<rect x="83" y="-30" width="269" height="252" rx="26" fill="none" stroke="#FFF" stroke-opacity=".7" stroke-width="1.3"/>' +
      '</g>' +
    '</svg>';
  }

  /* Hero 光盘：234px 暖色渐变光环，中央留给圆形封面（封面取今日第 1 首） */
  function odHeroHalo() {
    return '<svg viewBox="0 0 234 234" aria-hidden="true" focusable="false">' +
      '<defs>' +
        '<clipPath id="odhhalo"><circle cx="117" cy="117" r="117"/></clipPath>' +
        '<linearGradient id="odhbase" x1="0" y1=".05" x2=".95" y2=".95"><stop offset="0" stop-color="#F9A29B"/><stop offset=".34" stop-color="#F5858B"/><stop offset=".66" stop-color="#F15A83"/><stop offset="1" stop-color="#ED4378"/></linearGradient>' +
        '<radialGradient id="odhgold" cx=".78" cy=".13" r=".64"><stop offset="0" stop-color="#FDE9AE"/><stop offset=".22" stop-color="#F9D083"/><stop offset=".44" stop-color="#F6B56F"/><stop offset=".64" stop-color="#F59A7C" stop-opacity=".55"/><stop offset="1" stop-color="#F5858B" stop-opacity="0"/></radialGradient>' +
        '<radialGradient id="odhlight" cx=".36" cy=".04" r=".46"><stop offset="0" stop-color="#FFE0DA" stop-opacity=".72"/><stop offset=".5" stop-color="#FFD6D1" stop-opacity=".22"/><stop offset="1" stop-color="#FFD6D1" stop-opacity="0"/></radialGradient>' +
        '<radialGradient id="odhrose" cx=".55" cy="1" r=".56"><stop offset="0" stop-color="#E92B6E" stop-opacity=".72"/><stop offset=".55" stop-color="#ED457A" stop-opacity=".25"/><stop offset="1" stop-color="#ED457A" stop-opacity="0"/></radialGradient>' +
        '<radialGradient id="odhbokeh" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#FFD6DE" stop-opacity=".7"/><stop offset="1" stop-color="#FFD6DE" stop-opacity="0"/></radialGradient>' +
        '<linearGradient id="odhfade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FADFD8" stop-opacity="0"/><stop offset="1" stop-color="#FAE4DD" stop-opacity=".94"/></linearGradient>' +
      '</defs>' +
      '<g clip-path="url(#odhhalo)">' +
        '<rect width="234" height="234" fill="url(#odhbase)"/>' +
        '<rect width="234" height="234" fill="url(#odhgold)"/>' +
        '<rect width="234" height="234" fill="url(#odhlight)"/>' +
        '<rect width="234" height="234" fill="url(#odhrose)"/>' +
        '<circle cx="86" cy="34" r="36" fill="url(#odhbokeh)" opacity=".42"/>' +
        '<circle cx="186" cy="146" r="26" fill="url(#odhbokeh)" opacity=".55"/>' +
        '<circle cx="42" cy="116" r="30" fill="#FFD8D2" opacity=".1"/>' +
        '<circle cx="117" cy="117" r="116" fill="none" stroke="#FFF" stroke-opacity=".14" stroke-width="1.2"/>' +
        '<rect x="0" y="184" width="234" height="50" fill="url(#odhfade)"/>' +
      '</g>' +
    '</svg>';
  }

  function odCoverInner(item, fallback) {
    if (!item) return '<span class="oh-cover oa6"><b>' + fallback + '</b></span>';
    const pic = FM.online.picFor(item.pic || '', '500y500');
    const name = String(item.name || fallback);
    const seed = ' oa' + (onlineSeed(name) % 10);
    const initial = '<b>' + esc(U.initials(name, true)) + '</b>';
    return pic
      ? '<span class="oh-cover' + seed + ' has-photo"><img src="' + esc(pic) + '" alt="">' + initial + '</span>'
      : '<span class="oh-cover' + seed + '">' + initial + '</span>';
  }
  function odHeroCoverHtml(item) {
    return '<span class="od-hero-cover">' + odCoverInner(item, '日') + '</span>';
  }
  /* 新歌速递 Hero：暖橙渐变 + 右侧倾斜封套与黑胶，圆心嵌第 1 首封面 */
  function nsHeroBg() {
    return '<svg class="ns-hero-bg" viewBox="0 0 374 224" preserveAspectRatio="xMidYMid slice" aria-hidden="true">' +
      '<defs>' +
        '<linearGradient id="nshbg" x1="0" y1="0" x2=".72" y2="1"><stop offset="0" stop-color="#FFD5A6"/><stop offset=".32" stop-color="#FFB679"/><stop offset=".62" stop-color="#FF9652"/><stop offset=".84" stop-color="#FF813F"/><stop offset="1" stop-color="#FFA25B"/></linearGradient>' +
        '<radialGradient id="nshleft" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#FF7A3A" stop-opacity=".62"/><stop offset=".62" stop-color="#FF8A45" stop-opacity=".26"/><stop offset="1" stop-color="#FF9A55" stop-opacity="0"/></radialGradient>' +
        '<radialGradient id="nshcream" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#FFF2D8" stop-opacity=".58"/><stop offset="1" stop-color="#FFF2D8" stop-opacity="0"/></radialGradient>' +
      '</defs>' +
      '<rect width="374" height="224" fill="url(#nshbg)"/>' +
      '<circle cx="30" cy="112" r="132" fill="url(#nshleft)"/>' +
      '<circle cx="46" cy="8" r="96" fill="url(#nshcream)"/>' +
      '<path d="M-24 206 178-14h58L18 228H-24Z" fill="#FFF" opacity=".07"/>' +
      '<path d="M92 228 290 12" fill="none" stroke="#FFF" stroke-opacity=".13" stroke-width="1.2"/>' +
      '<g fill="#FFF3DC" opacity=".72">' +
        '<path d="M132 26c.8 5.4 2.6 7.2 8 8-5.4.8-7.2 2.6-8 8-.8-5.4-2.6-7.2-8-8 5.4-.8 7.2-2.6 8-8Z"/>' +
        '<path d="M104 184c.6 4.2 2 5.6 6.2 6.2-4.2.6-5.6 2-6.2 6.2-.6-4.2-2-5.6-6.2-6.2 4.2-.6 5.6-2 6.2-6.2Z" opacity=".7"/>' +
        '<circle cx="152" cy="54" r="1.5"/><circle cx="122" cy="164" r="1.2" opacity=".8"/><circle cx="142" cy="198" r="1.4" opacity=".65"/>' +
      '</g>' +
      '<path d="M-8 178c22-12 44-12 66 0" fill="none" stroke="#FFF" stroke-opacity=".18" stroke-width="1.2"/>' +
      '<path d="M-14 194c28-14 54-14 82 0" fill="none" stroke="#FFF" stroke-opacity=".11" stroke-width="1.2"/>' +
    '</svg>';
  }
  function nsHeroHtml(first, dt) {
    return '<section class="od-hero ns-hero" aria-label="新歌速递">' +
        nsHeroBg() +
        '<div class="ns-sleeve" aria-hidden="true">' +
          '<span class="ns-sleeve-dots">' + OD_DOTS + '</span>' +
          '<div class="ns-vinyl">' +
            '<span class="ns-cover">' + odCoverInner(first, '新') + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="od-hero-copy">' +
          '<h1>新歌<span>速递</span></h1>' +
          '<div class="od-hero-date"><b>' + esc(dt.day) + '</b><i>/</i><em>' + esc(dt.mon) + '</em></div>' +
        '</div>' +
        '<div class="od-hero-mark" aria-hidden="true"><b>星海 FM</b><em>NEW SONGS</em></div>' +
      '</section>';
  }
  /* 心动模式 Hero：莓红渐变 + 右侧光盘光环，圆心嵌第 1 首心动曲目封面 */
  function hmHeroBg() {
    return '<svg class="hm-hero-bg" viewBox="0 0 374 224" preserveAspectRatio="none" aria-hidden="true">' +
      '<defs>' +
        '<linearGradient id="hmhbg" x1="0" y1="0" x2=".6" y2="1"><stop offset="0" stop-color="#3E0B1E"/><stop offset=".5" stop-color="#7E2244"/><stop offset=".82" stop-color="#C24E6E"/><stop offset="1" stop-color="#E98087"/></linearGradient>' +
        '<radialGradient id="hmhgl" cx=".82" cy=".14" r=".72"><stop offset="0" stop-color="#FFC0A6" stop-opacity=".55"/><stop offset=".5" stop-color="#E86A8A" stop-opacity=".18"/><stop offset="1" stop-color="#E86A8A" stop-opacity="0"/></radialGradient>' +
        '<radialGradient id="hmhgl2" cx=".08" cy=".96" r=".72"><stop offset="0" stop-color="#FF9D86" stop-opacity=".34"/><stop offset="1" stop-color="#FF9D86" stop-opacity="0"/></radialGradient>' +
      '</defs>' +
      '<rect width="374" height="224" fill="url(#hmhbg)"/>' +
      '<rect width="374" height="224" fill="url(#hmhgl)"/>' +
      '<rect width="374" height="224" fill="url(#hmhgl2)"/>' +
      '<g fill="none" stroke="#fff" stroke-opacity=".07" stroke-width="1.2"><path d="M0 182C90 152 150 192 240 162s100-8 134 8"/><path d="M0 202C90 172 150 212 240 182s100-8 134 8"/></g>' +
    '</svg>';
  }
  function hmHeroHalo() {
    return '<svg viewBox="0 0 236 236" aria-hidden="true">' +
      '<defs><radialGradient id="hmhhalo" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#FFD9CB" stop-opacity=".26"/><stop offset=".7" stop-color="#E86A8A" stop-opacity=".12"/><stop offset="1" stop-color="#E86A8A" stop-opacity="0"/></radialGradient></defs>' +
      '<circle cx="118" cy="118" r="118" fill="url(#hmhhalo)"/>' +
      '<g fill="none" stroke="#fff" stroke-opacity=".15"><circle cx="118" cy="118" r="112"/><circle cx="118" cy="118" r="94"/></g>' +
      '<g fill="none" stroke="#FFE0D2" stroke-opacity=".5" stroke-width="1.6" stroke-linecap="round"><path d="M4 118h34l10-24 14 46 9-32 8 10h156"/></g>' +
      '<g fill="#FFE3D6"><circle cx="118" cy="118" r="3"/><circle cx="6" cy="118" r="2"/><circle cx="229" cy="118" r="2"/></g>' +
    '</svg>';
  }
  function hmHeroHtml(first) {
    return '<section class="od-hero hm-hero" aria-label="心动模式">' +
        hmHeroBg() +
        '<div class="hm-hero-art">' +
          '<span class="hm-hero-halo" aria-hidden="true">' + hmHeroHalo() + '</span>' +
          '<span class="hm-hero-cover">' + odCoverInner(first, '心') + '</span>' +
        '</div>' +
        '<div class="od-hero-copy hm-hero-copy">' +
          '<h1>心动模式</h1>' +
          '<div class="kicker">' + odSvg('activity') + 'HEART MODE</div>' +
          '<div class="hm-hero-line">' + icon('heart-fill') + '<span>以你的喜欢为种子 · 越听越合拍</span></div>' +
        '</div>' +
        '<div class="od-hero-mark" aria-hidden="true"><b>星海 FM</b><em>HEART MODE</em></div>' +
      '</section>';
  }
  const OD_NEWSONG_FRESH_MS = 10 * 60 * 1000;

  /* 子页数据按当前类型取：dailyOpen 是总开关，subKind 区分每日推荐 / 新歌速递 / 心动模式 */
  function onlineSubKind() {
    if (!onlineState.dailyOpen) return '';
    if (onlineState.subKind === 'newsong') return 'newsong';
    if (onlineState.subKind === 'heart') return 'heart';
    return 'daily';
  }
  function onlineSubIsNewsong() {
    return onlineSubKind() === 'newsong';
  }
  function onlineSubIsHeart() {
    return onlineSubKind() === 'heart';
  }
  function onlineSubLabel() {
    const k = onlineSubKind();
    return k === 'newsong' ? '新歌速递' : (k === 'heart' ? '心动模式' : '今日推荐');
  }
  /* 当前正在播的是不是心动会话（队列挂着续播钩子且处于播放态） */
  function onlineHeartPlaying() {
    return !!(P.heartSession && P.playing);
  }
  /* 今日推荐正在播放：当前曲目属于当天每日推荐列表且在播（用于首页每日推荐大卡图标） */
  function onlineDailyCurrentTrack() {
    const cur = P.current;
    if (!cur || !cur.music || !cur.mid) return null;
    const list = (Array.isArray(onlineState.daily) && onlineState.dailyDay === odBjtDay()) ? onlineState.daily : [];
    if (!list.length) return null;
    const mid = String(cur.mid);
    return list.some(function (it) { return String(it.id) === mid; }) ? cur : null;
  }
  function onlineDailyPlaying() {
    return !!onlineDailyCurrentTrack() && !!P.playing;
  }
  /* 心动会话暂停中（续播钩子还在，只是没在播）：主按钮应续播，不能从头重排 */
  function onlineHeartPaused() {
    return !!(P.heartSession && !P.playing);
  }
  function onlineSubItems() {
    const k = onlineSubKind();
    return (k === 'newsong' ? onlineState.nsList : (k === 'heart' ? onlineState.heartList : onlineState.daily)) || [];
  }
  function onlineSubLoading() {
    const k = onlineSubKind();
    return k === 'newsong' ? !!onlineState.nsLoading : (k === 'heart' ? !!onlineState.heartLoading : !!onlineState.dailyLoading);
  }
  function onlineSubError() {
    const k = onlineSubKind();
    return k === 'newsong' ? (onlineState.nsError || '') : (k === 'heart' ? (onlineState.heartError || '') : (onlineState.dailyError || ''));
  }

  function onlineDailyTracks() {
    return onlineSubItems().map(function (it) { return FM.online.buildTrack(it); })
      .filter(function (t) { return t.mid; });
  }
  function onlineDailyAllLiked() {
    const list = onlineSubItems();
    return list.length > 0 && list.every(function (it) { return FM.online.isLiked(it.id); });
  }
  function onlineDailyPickedItems() {
    const picked = onlineState.dailyPicked || {};
    return onlineSubItems().filter(function (it) { return picked[String(it.id)]; });
  }

  /* 心动模式续播取批：refresh 让后端按游标续下一批（与「换一批」共用同一套轮转） */
  async function onlineHeartNextBatch() {
    const items = await FM.online.heart({ refresh: true });
    const list = Array.isArray(items) ? items : [];
    if (!list.length) throw new Error('心动模式暂时没有更多歌曲，请稍后再试');
    return list.map(function (it) { return FM.online.buildTrack(it); })
      .filter(function (t) { return t.mid; });
  }
  function onlineHeartTail() {
    return function () { return onlineHeartNextBatch(); };
  }

  async function onlineLoadDaily(force) {
    const kind = onlineSubKind() || 'daily';
    const isNs = kind === 'newsong';
    const isHeart = kind === 'heart';
    const busyKey = isNs ? 'nsLoading' : (isHeart ? 'heartLoading' : 'dailyLoading');
    const errKey = isNs ? 'nsError' : (isHeart ? 'heartError' : 'dailyError');
    if (onlineState[busyKey]) return;
    onlineState[busyKey] = true;
    onlineState[errKey] = '';
    const hadList = !!(onlineSubItems().length);
    if (state.view === 'music' && onlineState.dailyOpen) {
      if (!hadList) onlineRenderBody(true);
      else onlineDailySyncBusy();
    }
    let ok = false;
    try {
      const items = isNs ? await FM.online.newsongs({ refresh: !!force })
        : (isHeart ? await FM.online.heart({ refresh: !!force }) : await FM.online.daily({ refresh: !!force }));
      const list = Array.isArray(items) ? items : [];
      if (list.length) {
        if (isNs) {
          onlineState.nsList = list;
          onlineState.nsAt = Date.now();
          /* 与推荐页「新歌速递」区块同源：子页拿到 / 刷新到新列表后同步首页内存数据，并清掉客户端 home 缓存，
             避免回到推荐页时仍显示旧的 6 首或与子页列表不一致 */
          if (onlineState.home) onlineState.home.newsong = list.slice(0, 8);
          if (FM.ocache && FM.ocache.del) { try { FM.ocache.del('home?').catch(function () {}); } catch (e) {} }
        } else if (isHeart) {
          onlineState.heartList = list;
          onlineState.heartAt = Date.now();
          onlineState.heartHome = list;
          onlineState.heartHomeAt = Date.now();
          onlineState.heartHomeRetryAt = 0;
        } else {
          onlineState.daily = list;
          onlineState.dailyAt = Date.now();
          onlineState.dailyDay = odBjtDay();
        }
        ok = true;
        const picked = onlineState.dailyPicked || {};
        const keep = {};
        list.forEach(function (it) { const id = String(it.id || ''); if (id && picked[id]) keep[id] = 1; });
        onlineState.dailyPicked = keep;
      } else {
        onlineState[errKey] = isNs ? '新歌速递暂时还没有歌曲，稍后再试'
          : (isHeart ? '心动模式暂时还没有歌曲，稍后再试' : '今日推荐暂时还没有歌曲，稍后再来看看');
      }
    } catch (e) {
      const msg = (e && e.message) || '网络异常';
      onlineState[errKey] = msg;
      const have = isNs ? !!(onlineState.nsList && onlineState.nsList.length)
        : (isHeart ? !!(onlineState.heartList && onlineState.heartList.length) : !!(onlineState.daily && onlineState.daily.length));
      if (have && state.view === 'music' && onlineState.dailyOpen && onlineSubKind() === kind) {
        toast((isNs ? '刷新新歌速递失败：' : (isHeart ? '换一批失败：' : '刷新每日推荐失败：')) + msg, 'warn');
      }
    }
    onlineState[busyKey] = false;
    if (state.view === 'music' && onlineState.dailyOpen && onlineSubKind() === kind) {
      onlineRenderBodyKeepScroll(true);
      onlineState.dailyFocusPending = false;
      if (force && ok) toast(isNs ? '新歌速递已刷新' : (isHeart ? '心动模式已换一批' : '今日推荐已刷新'));
      onlineDailyAutoPlay();
    }
  }
  /* 已有列表时刷新不整页重绘（保焦点/滚动），只把信息条上的刷新按钮切到忙碌态 */
  function onlineDailySyncBusy() {
    const wrap = onlineRoot();
    const b = wrap && wrap.querySelector('[data-od-refresh]');
    if (!b) return;
    const busy = onlineSubLoading();
    b.disabled = busy;
    b.classList.toggle('is-busy', busy);
  }

  function onlineSyncDailyChrome() {
    const wrap = onlineRoot();
    if (wrap) {
      const kind = onlineState.dailyOpen ? onlineSubKind() : '';
      wrap.classList.toggle('is-daily', kind === 'daily');
      wrap.classList.toggle('is-ns', kind === 'newsong');
      wrap.classList.toggle('is-heart', kind === 'heart');
      wrap.classList.toggle('is-discover-player', onlineDiscoverPlayerActive());
    }
    paintTabbar();
  }
  function onlineSyncChartChrome() {
    const wrap = onlineRoot();
    if (wrap) wrap.classList.toggle('is-chart', !!onlineState.chartOpen);
  }
  function onlineSyncDailyTop() {
    const wrap = onlineRoot();
    const top = wrap && wrap.querySelector('.od-top');
    if (top && refs.view) top.classList.toggle('solid', refs.view.scrollTop > 140);
  }
  /* 打开子页的首次加载要重绘两次（先骨架再列表）：DOM 被换掉后把焦点补回返回按钮，
     用户已经点/移到别处时别抢焦点 */
  function onlineDailyTakeFocus(body) {
    if (!onlineState.dailyFocusPending || !body) return;
    /* 多选抽屉开着时焦点在抽屉里（刷新列表会保留），别抢回页面的返回键 */
    if (onlineState.dailySel) return;
    const ae = document.activeElement;
    const lost = !ae || ae === document.body;
    const onBack = !!(ae && ae.classList && ae.classList.contains('od-top-back'));
    if (!lost && !onBack && body.contains(ae)) return;
    const back = body.querySelector('[data-od-back]');
    if (back) { try { back.focus({ preventScroll: true }); } catch (e) {} }
  }
  /* 子页重绘会换掉当前聚焦的按钮（刷新 / 重试）：记住它的选择器，重绘后把焦点补回去，
     否则焦点掉到 body，绑在 .online-view 上的 Escape 等键盘操作就收不到了 */
  function onlineBodyFocusSel(body) {
    const ae = document.activeElement;
    if (!ae || !ae.closest || !body || !body.contains(ae)) return '';
    const sels = ['[data-od-back]', '[data-od-refresh]', '[data-od-retry]', '[data-od-playall]', '[data-od-topmore]', '[data-oa-back]', '[data-oa-retry]', '[data-cd-back]', '[data-cd-likeall]', '[data-cd-queueall]', '[data-ps-back]', '[data-ps-refresh]', '[data-ps-cat-more]', '[data-rl-back]', '[data-rl-refresh]'];
    for (let i = 0; i < sels.length; i++) if (ae.closest(sels[i])) return sels[i];
    const rkVals = ['data-rk-open', 'data-cd-more', 'data-ol-retry'];
    for (let j = 0; j < rkVals.length; j++) {
      const hit = ae.closest('[' + rkVals[j] + ']');
      if (hit) return '[' + rkVals[j] + '="' + String(hit.getAttribute(rkVals[j]) || '').replace(/["\\]/g, '\\$&') + '"]';
    }
    if (ae.closest('[data-rk-more]')) return '[data-rk-more]';
    return '';
  }
  function onlineRestoreBodyFocus(body) {
    const sel = onlineState.odFocusSel || '';
    if (!sel || !body) return;
    const ae = document.activeElement;
    if (ae && ae !== document.body && body.contains(ae)) { onlineState.odFocusSel = ''; return; }
    const target = body.querySelector(sel);
    if (target && !target.disabled) {
      try { target.focus({ preventScroll: true }); } catch (e) {}
      onlineState.odFocusSel = '';
      return;
    }
    /* 目标按钮已被重绘换掉（如错误态点重试后进入加载态/成功态）：焦点掉到 body 时补回当前子页的返回按钮，
       否则键盘事件落不到 .online-view 上，Escape 会失效 */
    if (!ae || ae === document.body) {
      let fb = null;
      if (onlineState.chartOpen) fb = body.querySelector('[data-cd-back]');
      else if (onlineState.dailyOpen) fb = body.querySelector('[data-od-back]');
      else if (onlineState.artistOpen) fb = body.querySelector('[data-oa-back]');
      else if (onlineState.plazaOpen) fb = body.querySelector('[data-ps-back]');
      else if (onlineState.recOpen) fb = body.querySelector('[data-rl-back]');
      if (fb) {
        try { fb.focus({ preventScroll: true }); } catch (e) {}
        onlineState.odFocusSel = '';
      }
    }
  }
  function odSetScroll(top) {
    if (!refs.view) return;
    /* #view 上挂了 scroll-behavior:smooth：程序化复位/恢复必须瞬时，否则动画期间读到旧滚动位置会把偏移写回去 */
    const y = Math.max(0, Number(top) || 0);
    try { refs.view.scrollTo({ top: y, left: 0, behavior: 'instant' }); }
    catch (e) { refs.view.scrollTop = y; }
  }
  function onlineRenderBodyKeepScroll(force) {
    const top = refs.view ? refs.view.scrollTop : 0;
    onlineRenderBody(force);
    odSetScroll(top);
    onlineSyncDailyTop();
  }

  function onlineOpenSub(kind) {
    if (state.view !== 'music' || onlineState.dailyOpen) return;
    const k = kind === 'newsong' ? 'newsong' : (kind === 'heart' ? 'heart' : 'daily');
    closeMenu();
    onlineState.dailyHomeScroll = refs.view ? refs.view.scrollTop : 0;
    const ae = document.activeElement;
    let focusSel = '';
    if (ae && ae.closest) {
      if (ae.closest('[data-oh-tile="hero"]')) focusSel = '[data-oh-tile="hero"]';
      else if (ae.closest('[data-oh-tile="newsong"]')) focusSel = '[data-oh-tile="newsong"]';
      else if (ae.closest('[data-oh-tile="heart"]')) focusSel = '[data-oh-tile="heart"]';
      else if (ae.closest('[data-oh-newsongs]')) focusSel = '[data-oh-newsongs]';
    }
    onlineState.dailyFocusSel = focusSel;
    onlineState.dailyFocusHome = focusSel === '[data-oh-tile="hero"]';
    onlineState.odFocusSel = '';
    onlineState.subKind = k;
    onlineState.dailyOpen = true;
    onlineState.dailySel = false;
    onlineState.dailyPicked = {};
    onlineDailyMultiHide();
    onlineState.dailyAutoPlay = true;
    onlineState.dailyWantId = '';
    onlineState.dailyWantOpen = false;
    let needLoad;
    if (k === 'newsong') {
      const stale = Date.now() - (onlineState.nsAt || 0) > OD_NEWSONG_FRESH_MS;
      needLoad = (!Array.isArray(onlineState.nsList) || stale) && !onlineState.nsLoading;
    } else if (k === 'heart') {
      const stale = Date.now() - (onlineState.heartAt || 0) > OD_NEWSONG_FRESH_MS;
      needLoad = (!Array.isArray(onlineState.heartList) || stale) && !onlineState.heartLoading;
    } else {
      const stale = onlineState.dailyDay !== odBjtDay();
      needLoad = (!Array.isArray(onlineState.daily) || stale) && !onlineState.dailyLoading;
    }
    onlineState.dailyFocusPending = true;
    onlineSyncDailyChrome();
    onlineRenderBody(true);
    if (!needLoad) onlineState.dailyFocusPending = false;
    odSetScroll(0);
    if (needLoad) onlineLoadDaily(false);
    else onlineDailyAutoPlay();
  }
  function onlineOpenDaily() {
    onlineOpenSub('daily');
  }
  function onlineOpenNewsongs() {
    onlineOpenSub('newsong');
  }
  function onlineOpenHeart() {
    onlineOpenSub('heart');
  }

  function onlineCloseDaily() {
    if (!onlineState.dailyOpen) return false;
    const focusSel = onlineState.dailyFocusSel || '';
    onlineState.dailyOpen = false;
    onlineState.subKind = '';
    onlineState.dailyFocusPending = false;
    onlineState.dailyAutoPlay = false;
    onlineState.dailyWantId = '';
    onlineState.dailyWantOpen = false;
    onlineState.dailyFocusSel = '';
    onlineState.dailyFocusHome = false;
    onlineState.odFocusSel = '';
    onlineCloseDailyMulti(false);
    closeMenu();
    onlineSyncDailyChrome();
    onlineRenderBody(true);
    paintOnlineHead();
    odSetScroll(onlineState.dailyHomeScroll || 0);
    if (focusSel) {
      const root = onlineRoot();
      const target = root && root.querySelector(focusSel);
      if (target) { try { target.focus({ preventScroll: true }); } catch (e) {} }
    }
    return true;
  }

  /* ── 每日推荐：行内交互 ── */
  /* 当前曲目是否就是这首（还要确认 media 上挂的正是它的直链：取源失败 / 切歌途中不算） */
  function onlineDailyIsCurrent(track) {
    const cur = P.current;
    const want = track || {};
    if (!cur || !cur.music || !cur.mid || !want.mid) return false;
    if (String(cur.mid) !== String(want.mid)) return false;
    const curUrl = (cur.directUrl || (cur.urls && cur.urls[0])) || '';
    return !!(P.media && P.media.src && curUrl && P.media.src === curUrl && !P.media.error);
  }
  /* 打开子页后默认播第一首（等列表到达才执行；首次失败 / 未登录后重拉成功也补上） */
  function onlineDailyAutoPlay() {
    if (!onlineState.dailyAutoPlay) return;
    if (state.view !== 'music' || !onlineState.dailyOpen) { onlineState.dailyAutoPlay = false; return; }
    if (onlineSubLoading()) return;
    const list = onlineSubItems();
    if (!list.length) return;
    onlineState.dailyAutoPlay = false;
    if (onlineSubIsHeart()) {
      /* 心动会话已经在播（从子页退出再进来）：不重排队列，暂停中就续播；否则整批从第 1 首起播 */
      if (P.heartSession) { if (!P.playing) P.toggle(); return; }
      onlineHeartPlayAt(0);
      return;
    }
    onlineDailyPlayOne(list[0], { auto: true });
  }
  /* 每日推荐 / 新歌速递只播当前点的那一首：其余歌曲不自动进队列，手动点行首加号 / 全部加入才入队；
     已手动加入队列的曲目保留（这首歌不在队列里就追加到末尾再播） */
  function onlineDailyPlayOne(item, opts) {
    const o = opts || {};
    const want = FM.online.buildTrack(item || {});
    if (!want.mid) return;
    if (onlineDailyIsCurrent(want)) {
      /* 已经在播这首：自动播放不重取源（暂停了就续播） */
      if (o.auto && !P.playing) P.toggle();
      return;
    }
    try { FM.online.pushRecent(want); } catch (e) {}
    const R = onlineState.recs;
    if (R && String(want.mid || '') !== String(R.seedId || '')) { R.stale = true; onlineKickRecs(); }
    const queue = (P.queue || []).slice();
    let at = queue.findIndex(function (x) { return x && x.id === want.id; });
    if (at < 0) { queue.push(want); at = queue.length - 1; }
    /* 取源要等接口，先把这一行切到播放态，track 事件回来再按真实状态刷新 */
    onlineState.dailyWantId = want.id;
    onlineState.dailyWantOpen = false;
    syncOnlineRows(refs.view || document);
    P.setQueue(queue, at, { autoplay: true, tail: null });
  }
  /* 心动模式：整批排进队列并从指定行起播，队列尾部挂上自动续播取批钩子 */
  function onlineHeartPlayTracks(tracks, idx) {
    if (!tracks || !tracks.length) return;
    const at = Math.max(0, Math.min(tracks.length - 1, Number(idx) || 0));
    const first = tracks[at];
    try { FM.online.pushRecent(first); } catch (e) {}
    const R = onlineState.recs;
    if (R && String(first.mid || '') !== String(R.seedId || '')) { R.stale = true; onlineKickRecs(); }
    onlineState.dailyWantOpen = false;
    onlineState.dailyWantId = onlineDailyIsCurrent(first) ? '' : first.id;
    syncOnlineRows(refs.view || document);
    P.setQueue(tracks, at, { autoplay: true, tail: onlineHeartTail() });
  }
  function onlineHeartPlayAt(idx) {
    onlineHeartPlayTracks(onlineDailyTracks(), idx);
  }
  /* 首页两张 hero 大卡右下角的播放 / 暂停：直接原地起播 / 暂停，不跳子页 */
  let heroHeartBusy = false;

  function onlineHeroHeartClick() {
    if (P.heartSession) { P.toggle(); onlineSyncHeroCards(); return; }
    if (heroHeartBusy) return;
    const start = function (list) {
      heroHeartBusy = true;
      const tracks = (Array.isArray(list) ? list : []).map(function (it) { return FM.online.buildTrack(it); })
        .filter(function (t) { return t.mid; });
      if (!tracks.length) { heroHeartBusy = false; toast('心动模式暂时没有歌曲，请稍后再试', 'warn'); return; }
      onlineHeartPlayTracks(tracks, 0);
      onlineSyncHeroCards();
    };
    if (Array.isArray(onlineState.heartList) && onlineState.heartList.length) { start(onlineState.heartList); return; }
    if (Array.isArray(onlineState.heartHome) && onlineState.heartHome.length) { start(onlineState.heartHome); return; }
    heroHeartBusy = true;
    FM.online.heart({}).then(function (items) {
      heroHeartBusy = false;
      const list = Array.isArray(items) ? items : [];
      if (!list.length) { toast('心动模式暂时没有歌曲，请稍后再试', 'warn'); return; }
      onlineState.heartList = list;
      onlineState.heartAt = Date.now();
      onlineState.heartHome = list;
      onlineState.heartHomeAt = Date.now();
      onlineState.heartHomeRetryAt = 0;
      onlinePaintHeartCard();
      if (onlineState.dailyOpen) { onlineSyncHeroCards(); return; }
      start(list);
    }, function (e) {
      heroHeartBusy = false;
      toast('心动模式暂时无法播放：' + ((e && e.message) || '网络异常'), 'warn');
    });
  }
  let heroDailyBusy = false;

  function onlineHeroDailyClick() {
    const list = (Array.isArray(onlineState.daily) && onlineState.dailyDay === odBjtDay()) ? onlineState.daily : [];
    const cur = onlineDailyCurrentTrack();
    if (cur) {
      const it = list.filter(function (x) { return String(x.id) === String(cur.mid); })[0];
      if (it && onlineDailyIsCurrent(FM.online.buildTrack(it))) { P.toggle(); onlineSyncHeroCards(); return; }
      if (it) {
        if (onlineState.dailyWantId) return;
        onlineDailyPlayOne(it);
        onlineSyncHeroCards();
        return;
      }
    }
    if (onlineState.dailyWantId) return;
    if (list.length) { onlineDailyPlayOne(list[0]); onlineSyncHeroCards(); return; }
    if (heroDailyBusy) return;
    heroDailyBusy = true;
    FM.online.daily({}).then(function (items) {
      heroDailyBusy = false;
      const arr = Array.isArray(items) ? items : [];
      if (!arr.length) { toast('今日推荐暂时没有歌曲，请稍后再试', 'warn'); return; }
      onlineState.daily = arr;
      onlineState.dailyAt = Date.now();
      onlineState.dailyDay = odBjtDay();
      onlineState.dailyError = '';
      onlineState.dailyHomeRetryAt = 0;
      onlinePaintDailyCard();
      if (onlineState.dailyOpen) { onlineSyncHeroCards(); return; }
      onlineDailyPlayOne(arr[0]);
      onlineSyncHeroCards();
    }, function (e) {
      heroDailyBusy = false;
      toast('今日推荐暂时无法播放：' + ((e && e.message) || '网络异常'), 'warn');
    });
  }
  /* 全部播放：明确把整批排进队列并从头播；仍留在列表页，不自动展开播放页。
     心动模式下若正在播放，此按钮充当暂停 / 继续（opts.auto 来自进页自动播放，不触发暂停） */
  function onlineDailyPlayAll(opts) {
    const o = opts || {};
    if (onlineSubIsHeart() && !o.auto && P.heartSession) { P.toggle(); return; }
    const tracks = onlineDailyTracks();
    if (!tracks.length) return;
    if (onlineSubIsHeart()) { onlineHeartPlayAt(0); return; }
    const first = tracks[0];
    try { FM.online.pushRecent(first); } catch (e) {}
    const R = onlineState.recs;
    if (R && String(first.mid || '') !== String(R.seedId || '')) { R.stale = true; onlineKickRecs(); }
    onlineState.dailyWantOpen = false;
    onlineState.dailyWantId = onlineDailyIsCurrent(first) ? '' : first.id;
    syncOnlineRows(refs.view || document);
    P.setQueue(tracks, 0, { autoplay: true, tail: null });
  }
  /* 行点击：第一次点击这一首（播放 + 高亮）；再点已高亮的当前歌曲进全屏播放器。
     取源要等接口，这期间行已经高亮：再点同一首不重复触发加载，只记下「取源成功后展开播放器」；
     当前曲目媒体已失效（media.error / 直链没挂上）不算「在播」，继续走重播重取源 */
  function onlineDailyRowClick(idx) {
    const items = onlineSubItems();
    const it = items[idx];
    if (!it) return;
    const want = FM.online.buildTrack(it);
    if (!want.mid) return;
    if (onlineDailyIsCurrent(want)) { openSheet(); return; }
    if (onlineState.dailyWantId === want.id) { onlineState.dailyWantOpen = true; return; }
    if (onlineSubIsHeart()) { onlineHeartPlayAt(idx); return; }
    onlineDailyPlayOne(it);
  }
  function onlineAddTrackToQueue(item) {
    const t = FM.online.buildTrack(item || {});
    if (!t.mid) return;
    const have = new Set((P.queue || []).map(function (x) { return x.id; }));
    if (have.has(t.id)) { toast('已在播放队列中'); return; }
    P.addToQueue([t]);
    syncOnlineRows(refs.view || document);
    toast('已加入播放队列');
  }
  function onlineDailyAddAll() {
    const tracks = onlineDailyTracks();
    if (!tracks.length) return;
    const have = new Set((P.queue || []).map(function (x) { return x.id; }));
    const add = tracks.filter(function (t) { return !have.has(t.id); });
    if (!add.length) { toast(onlineSubLabel() + '已全部在播放队列中'); return; }
    P.addToQueue(add);
    syncOnlineRows(refs.view || document);
    toast('已加入播放队列（' + add.length + ' 首）');
  }
  function onlineDailyLikeAll() {
    const items = onlineSubItems();
    if (!items.length) return;
    const nm = onlineSubLabel();
    const wasAll = items.every(function (it) { return FM.online.isLiked(it.id); });
    const changed = FM.online.setLikedMany(items, !wasAll);
    onlineDailyPaintLikes();
    if (wasAll) toast(changed ? '已取消收藏全部' : '收藏里本来就没有' + nm);
    else if (!changed) toast(nm + '已在收藏中');
    else toast(changed === items.length ? '已收藏全部 ' + items.length + ' 首' : '已收藏 ' + changed + ' 首');
  }
  function onlineDailyPaintLikes() {
    const wrap = onlineRoot();
    const list = onlineSubItems();
    const all = list.length > 0 && list.every(function (it) { return FM.online.isLiked(it.id); });
    if (!wrap) return;
    U.$$('[data-od-like]', wrap).forEach(function (b) {
      const id = b.dataset.odLike || '';
      const on = !!id && FM.online.isLiked(id);
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.setAttribute('aria-label', on ? '取消收藏' : '收藏');
      b.innerHTML = icon(on ? 'heart-fill' : 'heart');
    });
    const lb = wrap.querySelector('[data-od-likeall]');
    if (lb) {
      lb.classList.toggle('on', all);
      lb.setAttribute('aria-pressed', all ? 'true' : 'false');
      lb.setAttribute('aria-label', all ? '取消收藏全部' : '收藏全部');
      lb.title = all ? '取消收藏全部' : '收藏全部';
      lb.innerHTML = odSvg(all ? 'like-all-fill' : 'like-all');
    }
  }

  function onlineDailyPick(id) {
    const key = String(id || '');
    if (!key) return;
    const picked = onlineState.dailyPicked || (onlineState.dailyPicked = {});
    if (picked[key]) delete picked[key]; else picked[key] = 1;
    onlineDailySyncSel();
  }
  function onlineDailyPickAll() {
    const items = onlineSubItems();
    const picked = onlineState.dailyPicked || {};
    const all = items.length > 0 && items.every(function (it) { return picked[String(it.id)]; });
    const next = {};
    if (!all) items.forEach(function (it) { next[String(it.id)] = 1; });
    onlineState.dailyPicked = next;
    onlineDailySyncSel();
  }
  /* ── 每日推荐：多选抽屉（portal 到 body 的 #odMultiRoot，样式见 css/online.css 的 .odm-*）
     设计稿：plan/daily-multi-mockup.html；顶栏 全选 / 多选 / 关闭，底栏 添加到 / 下载 / 下一首播放 ── */
  /* 抽屉是挂在 body 上的模态层：背后的 .app 置 inert / aria-hidden，读屏和 Tab 都串不回去；
     toast / modal / 菜单都在 body 直属层，不受影响 */
  function onlineDailyBgLock(on) {
    const app = document.getElementById('app');
    if (!app) return;
    if (on) {
      app.setAttribute('inert', '');
      app.setAttribute('aria-hidden', 'true');
    } else {
      app.removeAttribute('inert');
      app.removeAttribute('aria-hidden');
    }
  }
  function onlineDailyMultiHide() {
    const host = document.getElementById('odMultiRoot');
    if (host) host.innerHTML = '';
    onlineDailyBgLock(false);
  }
  function onlineDailySyncSel() {
    const host = document.getElementById('odMultiRoot');
    if (!host) return;
    const activeEl = document.activeElement;
    const activeInHost = !!(activeEl && activeEl !== host && host.contains(activeEl));
    const items = onlineSubItems();
    const picked = onlineState.dailyPicked || {};
    const count = items.filter(function (it) { return picked[String(it.id)]; }).length;
    U.$$('[data-odm-pick]', host).forEach(function (b) {
      const on = !!picked[b.dataset.odmPick || ''];
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.setAttribute('aria-label', (on ? '取消选择' : '选择') + '：' + (b.dataset.odmName || ''));
    });
    const title = host.querySelector('[data-odm-title]');
    if (title) title.innerHTML = count ? '已选 <b>' + count + '</b>' : '多选';
    const live = host.querySelector('[data-odm-live]');
    if (live) live.textContent = count ? '已选 ' + count + ' 首' : '未选择歌曲';
    const allBtn = host.querySelector('[data-odm-all]');
    if (allBtn) {
      const all = items.length > 0 && count === items.length;
      allBtn.textContent = all ? '取消全选' : '全选';
      allBtn.disabled = !items.length;
    }
    const busy = !!onlineState.dailyDlBusy;
    U.$$('[data-odm-act]', host).forEach(function (b) {
      const dl = (b.dataset.odmAct || '') === 'download';
      b.disabled = dl ? (!count || busy) : !count;
      if (!dl) return;
      b.classList.toggle('is-busy', busy);
      b.setAttribute('aria-label', busy ? '正在下载所选歌曲' : '下载所选歌曲');
      const lb = b.querySelector('[data-odm-dllabel]');
      if (lb) lb.textContent = busy ? '下载中…' : '下载';
    });
    /* 焦点所在的按钮被禁用（下载一开始就会）时浏览器会把焦点丢到 body，Esc / Tab 就再也到不了抽屉：
       退回聚焦 sheet 容器（tabindex=-1），键盘仍留在模态里 */
    if (activeInHost && activeEl && activeEl.isConnected && activeEl.disabled) {
      const sheet = host.querySelector('.odm-sheet');
      if (sheet) { try { sheet.focus({ preventScroll: true }); } catch (e) {} }
    }
  }
  function odMultiRowHtml(item) {
    const id = String(item.id != null ? item.id : '');
    const name = String(item.name || '');
    const artist = Array.isArray(item.artist) ? item.artist.join(' / ') : String(item.artist || '');
    const sub = artist + (item.album ? ' - ' + item.album : '');
    const tagVip = Number(item.fee) === 1 ? '<i class="od-tag vip">VIP</i>' : '';
    return '<button type="button" class="odm-row" data-odm-pick="' + esc(id) + '" data-odm-name="' + esc(name) + '" aria-pressed="false" aria-label="选择：' + esc(name) + '">' +
      '<span class="odm-check" aria-hidden="true">' + icon('check') + '</span>' +
      '<span class="odm-meta">' +
        '<b class="odm-t">' + esc(name) + '</b>' +
        '<span class="odm-sub">' + tagVip + '<span class="odm-art">' + esc(sub || '未知歌手') + '</span></span>' +
      '</span>' +
    '</button>';
  }
  function onlineDailyFocusAct(kind) {
    const host = document.getElementById('odMultiRoot');
    if (!host) return;
    const b = host.querySelector('[data-odm-act="' + kind + '"]');
    if (b && !b.disabled) { try { b.focus({ preventScroll: true }); } catch (e) {} return; }
    const sheet = host.querySelector('.odm-sheet');
    if (sheet) { try { sheet.focus({ preventScroll: true }); } catch (e) {} }
  }
  /* 抽屉与「添加到」菜单共用的键盘处理：Esc 逐层收（先菜单后抽屉），Tab 把菜单项并进焦点圈 */
  function onlineDailyMultiKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (menuEl) { closeMenu(); onlineDailyFocusAct('add'); return; }
      onlineCloseDailyMulti(true);
      return;
    }
    if (e.key !== 'Tab') { e.stopPropagation(); return; }
    const host = document.getElementById('odMultiRoot');
    const sheet = host && host.querySelector('.odm-sheet');
    if (!host || !sheet) return;
    let list = U.$$('button:not([disabled])', sheet);
    if (menuEl) {
      const mItems = U.$$('button:not([disabled])', menuEl);
      const anchor = host.querySelector('[data-odm-act="add"]');
      const ai = anchor ? list.indexOf(anchor) : -1;
      /* 菜单项紧跟触发它的“添加到”按钮：开着菜单按 Tab 先进入菜单，而不是跳去下载 / 下一首 */
      if (ai >= 0) list = list.slice(0, ai + 1).concat(mItems, list.slice(ai + 1));
      else list = list.concat(mItems);
    }
    e.preventDefault();
    if (!list.length) return;
    const active = document.activeElement;
    const i = list.indexOf(active);
    const next = i >= 0
      ? list[(i + (e.shiftKey ? list.length - 1 : 1)) % list.length]
      : (e.shiftKey ? list[list.length - 1] : list[0]);
    if (next) next.focus();
  }
  function onlineDailyMultiHost() {
    let host = document.getElementById('odMultiRoot');
    if (host) return host;
    host = document.createElement('div');
    host.id = 'odMultiRoot';
    host.className = 'odm-root';
    /* 挂到 body：.app 自带 z-index:2 会形成层叠上下文，放在里面会被播放条 / 底栏压住 */
    document.body.appendChild(host);
    host.addEventListener('click', function (e) {
      if (e.target.closest('[data-odm-scrim]') || e.target.closest('[data-odm-close]')) { onlineCloseDailyMulti(true); return; }
      if (e.target.closest('[data-odm-all]')) { onlineDailyPickAll(); return; }
      const pick = e.target.closest('[data-odm-pick]');
      if (pick) { onlineDailyPick(pick.dataset.odmPick || ''); return; }
      const act = e.target.closest('[data-odm-act]');
      if (act) { onlineDailyMultiAct(act.dataset.odmAct || '', act); return; }
    });
    host.addEventListener('keydown', onlineDailyMultiKey);
    return host;
  }
  function onlinePaintDailyMulti() {
    const items = onlineSubItems();
    const nm = onlineSubLabel();
    if (!onlineState.dailySel) { onlineDailyMultiHide(); return; }
    if (state.view !== 'music' || !onlineState.dailyOpen || !items.length) {
      /* 状态已不可见：把 dailySel / 已选 / 菜单 / 触发按钮一起复位，别留下“看不见但还勾着”的残留 */
      onlineCloseDailyMulti(false);
      return;
    }
    const host = onlineDailyMultiHost();
    const oldList = host.querySelector('.odm-list');
    const keepTop = oldList ? oldList.scrollTop : 0;
    /* 整块重绘（打开 / 刷新列表后）会把焦点和滚动都冲掉：按稳定特征记下，画完放回去 */
    const active = document.activeElement;
    const hadFocus = !!(active && host.contains(active));
    let focusSel = '';
    if (active && host.contains(active) && active.getAttribute) {
      const q = function (v) { return window.CSS && CSS.escape ? CSS.escape(v) : String(v).replace(/["\\]/g, '\\$&'); };
      if (active.hasAttribute('data-odm-pick')) focusSel = '[data-odm-pick="' + q(active.getAttribute('data-odm-pick') || '') + '"]';
      else if (active.hasAttribute('data-odm-all')) focusSel = '[data-odm-all]';
      else if (active.hasAttribute('data-odm-close')) focusSel = '[data-odm-close]';
      else if (active.hasAttribute('data-odm-act')) focusSel = '[data-odm-act="' + q(active.getAttribute('data-odm-act') || '') + '"]';
    }
    host.innerHTML =
      '<div class="odm-scrim" data-odm-scrim></div>' +
      '<section class="odm-sheet" role="dialog" aria-modal="true" aria-label="多选' + nm + '歌曲" tabindex="-1">' +
        '<header class="odm-head">' +
          '<button type="button" class="odm-headbtn" data-odm-all>全选</button>' +
          '<h2 class="odm-title" aria-hidden="true"><span data-odm-title>多选</span></h2>' +
          '<button type="button" class="odm-headbtn" data-odm-close>关闭</button>' +
        '</header>' +
        '<div class="odm-list" aria-label="' + nm + '歌曲">' + items.map(function (it) { return odMultiRowHtml(it); }).join('') + '</div>' +
        '<footer class="odm-foot" role="group" aria-label="批量操作">' +
          '<button type="button" class="odm-actbtn" data-odm-act="add" aria-label="添加到" disabled><span class="odm-act-ic" aria-hidden="true">' + odSvg('add-to') + '</span><span>添加到</span></button>' +
          '<button type="button" class="odm-actbtn" data-odm-act="download" aria-label="下载所选歌曲" disabled><span class="odm-act-ic" aria-hidden="true">' + odSvg('dl-circle') + '<i class="odm-spin"></i></span><span data-odm-dllabel>下载</span></button>' +
          '<button type="button" class="odm-actbtn" data-odm-act="next" aria-label="下一首播放" disabled><span class="odm-act-ic" aria-hidden="true">' + odSvg('play-next') + '</span><span>下一首播放</span></button>' +
        '</footer>' +
        '<span class="odm-sr" data-odm-live aria-live="polite"></span>' +
      '</section>';
    onlineDailySyncSel();
    const newList = host.querySelector('.odm-list');
    if (newList) newList.scrollTop = keepTop;
    let restored = false;
    if (focusSel) {
      const target = host.querySelector(focusSel);
      if (target && !target.disabled) {
        try { target.focus({ preventScroll: true }); restored = true; } catch (e) {}
      }
    }
    /* 原焦点控件还在但已不可用（或只剩 sheet 本身）：退回聚焦 sheet，键盘别落到 body */
    if (hadFocus && !restored) {
      const sheet = host.querySelector('.odm-sheet');
      if (sheet) { try { sheet.focus({ preventScroll: true }); } catch (e) {} }
    }
  }
  function onlineOpenDailyMulti() {
    if (onlineState.dailySel) return;
    const items = onlineSubItems();
    if (!items.length) return;
    closeMenu();
    onlineState.dailySel = true;
    onlineState.dailyPicked = {};
    const wrap = onlineRoot();
    const trigger = wrap && wrap.querySelector('[data-od-multi]');
    if (trigger) {
      trigger.classList.add('is-on');
      trigger.setAttribute('aria-expanded', 'true');
    }
    onlinePaintDailyMulti();
    if (!onlineState.dailySel) return;
    const close = document.querySelector('#odMultiRoot [data-odm-close]');
    if (close) { try { close.focus({ preventScroll: true }); } catch (e) {} }
    onlineDailyBgLock(true);
  }
  function onlineCloseDailyMulti(restoreFocus) {
    const was = !!onlineState.dailySel;
    onlineState.dailySel = false;
    onlineState.dailyPicked = {};
    onlineDailyMultiHide();
    closeMenu();
    const wrap = onlineRoot();
    const trigger = wrap && wrap.querySelector('[data-od-multi]');
    if (trigger) {
      trigger.classList.remove('is-on');
      trigger.setAttribute('aria-expanded', 'false');
    }
    if (was && restoreFocus && trigger) { try { trigger.focus({ preventScroll: true }); } catch (e) {} }
    return was;
  }
  function onlineDailyMultiAct(kind, anchor) {
    const items = onlineDailyPickedItems();
    if (!items.length) { toast('请先选择歌曲', 'warn'); return; }
    if (kind === 'download') { onlineDailyDownloadSel(items); return; }
    if (kind === 'next') { onlineDailyPlayNextSel(items); return; }
    if (kind === 'add') {
      const allLiked = items.every(function (it) { return FM.online.isLiked(it.id); });
      const refocus = function () { onlineDailyFocusAct('add'); };
      const menu = openMenu(anchor, [
        { label: '加入播放队列', icon: 'queue-add', onClick: function () { onlineDailyQueueSel(items); refocus(); } },
        { label: allLiked ? '取消收藏所选' : '收藏所选', icon: allLiked ? 'heart-fill' : 'heart', onClick: function () { onlineDailyLikeSel(items); refocus(); } }
      ]);
      /* 菜单挂在 body 上不在抽屉里：单独挂同一套键盘处理，Tab 才能进菜单、Esc 才能逐层收 */
      if (menu) menu.addEventListener('keydown', onlineDailyMultiKey);
    }
  }
  function onlineDailyQueueSel(items) {
    const tracks = (items || []).map(function (it) { return FM.online.buildTrack(it); }).filter(function (t) { return t.mid; });
    const have = new Set((P.queue || []).map(function (x) { return x.id; }));
    const add = tracks.filter(function (t) { return !have.has(t.id); });
    if (!add.length) { toast('所选歌曲都已在播放队列中'); return; }
    P.addToQueue(add);
    syncOnlineRows(refs.view || document);
    toast('已加入播放队列（' + add.length + ' 首）');
  }
  function onlineDailyLikeSel(items) {
    const allLiked = items.every(function (it) { return FM.online.isLiked(it.id); });
    const on = !allLiked;
    const changed = FM.online.setLikedMany(items, on);
    onlineDailyPaintLikes();
    if (on) toast(changed === items.length ? '已收藏 ' + items.length + ' 首' : (changed ? '已收藏 ' + changed + ' 首' : '所选歌曲已在收藏中'));
    else toast(changed ? '已取消收藏 ' + changed + ' 首' : '所选歌曲本来就没有收藏');
  }
  function onlineDailyPlayNextSel(items) {
    const tracks = (items || []).map(function (it) { return FM.online.buildTrack(it); }).filter(function (t) { return t.mid; });
    if (!tracks.length) return;
    /* 与 playNext 的空队列判定保持一致：队列里有歌但还没起播（P.current 为空）时也是插入、不自动开播 */
    const idle = !(P.queue && P.queue.length);
    const added = P.playNext(tracks);
    syncOnlineRows(refs.view || document);
    if (idle) toast('已开始播放所选歌曲（' + added.length + ' 首）');
    else if (!added.length) toast('所选歌曲都已在播放队列中');
    else if (added.length < tracks.length) toast('已加入下一首播放（' + added.length + ' 首，' + (tracks.length - added.length) + ' 首已在队列）');
    else toast('已加入下一首播放（' + added.length + ' 首）');
  }
  async function onlineDailyDownloadSel(items) {
    if (onlineState.dailyDlBusy) return;
    const dl = onlineState.dlState || (onlineState.dlState = {});
    const todo = (items || []).filter(function (it) {
      const id = String(it.id || '');
      return id && dl[id] !== 'done' && dl[id] !== 'busy';
    });
    if (!todo.length) { toast('所选歌曲已下载过或正在下载中'); return; }
    onlineState.dailyDlBusy = true;
    /* 先把本轮要下的都标 busy：首帧重绘就是「下载中…」，不会先闪一下可按的下载 */
    todo.forEach(function (it) { const id = String(it.id || ''); if (id) dl[id] = 'busy'; });
    onlineDailySyncSel();
    let ok = 0, fail = 0, saved = 0, lastErr = '';
    try {
      for (let i = 0; i < todo.length; i++) {
        const it = todo[i];
        const id = String(it.id || '');
        dl[id] = 'busy';
        try {
          const res = await FM.online.download(it, { level: FM.online.quality() });
          dl[id] = 'done';
          ok++;
          if (res && res.filePath) saved++;
        } catch (e) {
          delete dl[id];
          fail++;
          lastErr = (e && e.message) || '网络异常';
        }
        onlineDailySyncSel();
      }
    } catch (e) {
      if (fail === 0) fail++;
      if (!lastErr) lastErr = (e && e.message) || '网络异常';
    } finally {
      /* 无论中途出什么岔子都要解锁按钮并清掉残留的 busy，别让抽屉卡在「下载中…」 */
      todo.forEach(function (it) {
        const id = String(it.id || '');
        if (dl[id] === 'busy') delete dl[id];
      });
      onlineState.dailyDlBusy = false;
      onlineDailySyncSel();
    }
    if (!ok) toast('下载失败：' + lastErr, 'warn');
    else if (saved === ok && !fail) toast('已保存 ' + ok + ' 首到「下载/星海FM」');
    else if (!fail) toast('已开始下载 ' + ok + ' 首');
    else toast('已下载 ' + ok + ' 首，' + fail + ' 首失败' + (lastErr ? '：' + lastErr : ''), 'warn');
  }

  function onlineDailyRowMenu(anchor, idx) {
    const items = onlineSubItems();
    const it = items[idx];
    if (!it) return;
    const id = String(it.id || '');
    const liked = FM.online.isLiked(id);
    openMenu(anchor, [
      { label: '播放', icon: 'play', onClick: function () { onlineDailyRowClick(idx); } },
      { label: '加入播放队列', icon: 'queue-add', onClick: function () { onlineAddTrackToQueue(it); } },
      { label: liked ? '取消收藏' : '收藏', icon: liked ? 'heart-fill' : 'heart', onClick: function () {
        const on = FM.online.toggleLike(it);
        onlineDailyPaintLikes();
        toast(on ? '已收藏' : '已取消收藏');
      } }
    ]);
  }
  function onlineDailyMenu(anchor) {
    const items = onlineSubItems();
    if (!items.length) return;
    const all = onlineDailyAllLiked();
    openMenu(anchor, [
      { label: '全部播放', icon: 'play', onClick: onlineDailyPlayAll },
      { label: '全部加入播放队列', icon: 'queue-add', onClick: onlineDailyAddAll },
      { label: all ? '取消收藏全部' : '收藏全部', icon: all ? 'heart-fill' : 'heart', onClick: onlineDailyLikeAll },
      { sep: true },
      { label: onlineSubIsNewsong() ? '刷新新歌速递' : (onlineSubIsHeart() ? '换一批心动歌曲' : '刷新今日推荐'), icon: 'refresh', onClick: function () { onlineLoadDaily(true); } }
    ]);
  }

  /* ── 每日推荐：模板 ── */
  function odActionsHtml(list, sel, loading) {
    const count = list.length;
    const disabled = !count || loading;
    const all = onlineDailyAllLiked();
    const isHeart = onlineSubIsHeart();
    const heartOn = isHeart && onlineHeartPlaying();
    const heartPaused = isHeart && onlineHeartPaused();
    const playAria = heartOn ? '暂停心动模式' : (heartPaused ? '继续播放心动模式' : '全部播放');
    const playTxt = heartOn ? '心动播放中' : (heartPaused ? '继续播放' : '全部播放');
    return '<div class="od-actions">' +
      '<button type="button" class="od-playall' + (heartOn ? ' is-heart-play' : '') + '" data-od-playall' + (disabled ? ' disabled' : '') + ' aria-label="' + playAria + (count ? ' ' + count + ' 首' : '') + '">' +
        '<span class="od-pa-btn" aria-hidden="true">' + icon(heartOn ? 'pause' : 'play') + '</span>' +
        '<span class="od-pa-txt"><b>' + playTxt + '</b>' + (count ? '<em>' + count + '</em>' : '') + '</span>' +
      '</button>' +
      '<div class="od-act-group" role="group" aria-label="批量操作">' +
        '<button type="button" class="od-act-btn" data-od-queueall' + (disabled ? ' disabled' : '') + ' aria-label="全部加入播放队列" title="全部加入播放队列">' + odSvg('queue-all') + '</button>' +
        '<button type="button" class="od-act-btn' + (all ? ' on' : '') + '" data-od-likeall' + (disabled ? ' disabled' : '') + ' aria-label="' + (all ? '取消收藏全部' : '收藏全部') + '" aria-pressed="' + (all ? 'true' : 'false') + '" title="' + (all ? '取消收藏全部' : '收藏全部') + '">' + odSvg(all ? 'like-all-fill' : 'like-all') + '</button>' +
        '<button type="button" class="od-act-btn' + (sel ? ' is-on' : '') + '" data-od-multi' + (disabled ? ' disabled' : '') + ' aria-label="多选" aria-haspopup="dialog" aria-expanded="' + (sel ? 'true' : 'false') + '" title="多选">' + odSvg('checklist') + '</button>' +
      '</div>' +
    '</div>';
  }
  function odNoticeHtml(count, loading) {
    const isNs = onlineSubIsNewsong();
    const isHeart = onlineSubIsHeart();
    let txt;
    if (isHeart) {
      txt = count ? '<b>自动续播中</b> · 这一批听完，马上续上下一批'
        : (loading ? '自动续播 · 正在为你准备心动模式…' : '自动续播 · 每一批听完自动续上下一批');
    } else {
      txt = isNs
        ? (count ? '每日更新 · 已收录 <b>' + count + '</b> 首近期新歌'
          : (loading ? '每日更新 · 正在整理近期新歌…' : '每日更新 · 暂无近期新歌'))
        : (count
          ? '每天 0 点更新 · 为你挑出 <b>' + count + '</b> 首好歌'
          : (loading ? '每天 0 点更新 · 为你挑出 <b>30</b> 首好歌' : '每天 0 点更新 · 为你挑选今日好歌'));
    }
    const actLabel = isHeart ? '换一批' : '刷新';
    const actIcon = isHeart ? icon('refresh') : icon('chevron');
    const actAria = isNs ? '刷新新歌速递' : (isHeart ? '换一批心动歌曲' : '刷新今日推荐');
    return '<div class="od-notice">' +
      '<span class="od-notice-ic" aria-hidden="true">' + (isHeart ? odSvg('activity') : odSvg('sparkle')) + '</span>' +
      '<span class="od-notice-txt">' + txt + '</span>' +
      '<button type="button" class="od-notice-act' + (loading ? ' is-busy' : '') + '" data-od-refresh' + (loading ? ' disabled' : '') + ' aria-label="' + actAria + '">' + actLabel + actIcon + '</button>' +
    '</div>';
  }
  function odRowHtml(item, i, qids) {
    const id = String(item.id != null ? item.id : '');
    const liked = !!id && FM.online.isLiked(id);
    const added = !!qids && qids.has('music:netease:' + id);
    const artist = Array.isArray(item.artist) ? item.artist.join(' / ') : String(item.artist || '');
    const sub = artist + (item.album ? ' · ' + item.album : '');
    const tagVip = Number(item.fee) === 1 ? '<i class="od-tag vip">VIP</i>' : '';
    const tagTry = '<i class="od-tag try" data-od-trial hidden>试听</i>';
    const lead = '<button type="button" class="od-lead-btn' + (added ? ' on' : '') + '" data-od-add="' + i + '" aria-label="' + (added ? '已在播放队列' : '加入播放队列') + '" aria-pressed="' + (added ? 'true' : 'false') + '" title="' + (added ? '已在播放队列' : '加入播放队列') + '">' + odLeadInner(added) + '</button>' +
        '<span class="od-eq" aria-hidden="true"><i></i><i></i><i></i></span>';
    return '<div class="od-row" role="listitem" data-od-track data-ol-id="music:netease:' + esc(id) + '">' +
      '<span class="od-lead">' + lead + '</span>' +
      '<button type="button" class="od-row-main" data-od-play="' + i + '" aria-label="播放：' + esc((item.name || '') + (sub ? ' - ' + sub : '')) + '">' +
        '<span class="od-cov">' + ohCoverHtml(item, 'od-c-cov') + '</span>' +
        '<span class="od-meta">' +
          '<b class="od-t">' + esc(item.name || '') + '</b>' +
          '<span class="od-subline">' + tagVip + tagTry + '<span class="od-art">' + esc(sub || '未知歌手') + '</span></span>' +
        '</span>' +
      '</button>' +
      '<button type="button" class="od-row-btn like' + (liked ? ' on' : '') + '" data-od-like="' + esc(id) + '" aria-label="' + (liked ? '取消收藏' : '收藏') + '" aria-pressed="' + (liked ? 'true' : 'false') + '">' + icon(liked ? 'heart-fill' : 'heart') + '</button>' +
      '<button type="button" class="od-row-btn more" data-od-more="' + i + '" aria-label="更多操作：' + esc(item.name || '') + '" title="更多操作">' + icon('more') + '</button>' +
    '</div>';
  }

  function onlineDailyHtml() {
    const isNs = onlineSubIsNewsong();
    const isHeart = onlineSubIsHeart();
    const raw = isNs ? onlineState.nsList : (isHeart ? onlineState.heartList : onlineState.daily);
    const list = Array.isArray(raw) ? raw : [];
    const loading = onlineSubLoading();
    const err = onlineSubError() || '';
    const sel = !!onlineState.dailySel && list.length > 0;
    const first = list[0] || null;
    const dt = odDateParts();
    const count = list.length;
    const qids = new Set((P.queue || []).map(function (x) { return x.id; }));
    const nm = onlineSubLabel();
    let content = '';
    if (loading && !list.length) {
      content = '<div class="ol-state od-state"><i class="ol-spin" aria-hidden="true"></i><span>' +
        (isNs ? '正在为你准备最新新歌…' : (isHeart ? '正在为你准备心动模式…' : '正在为你准备今日推荐…')) + '</span></div>';
    } else if (err && !list.length) {
      content = '<div class="ol-state err od-state"><span>' + esc(err) + '</span>' +
        '<button type="button" class="btn ol-retry" data-od-retry>重试</button></div>';
    } else if (!list.length) {
      content = '<div class="ol-state od-state"><span>' +
        (isNs ? '新歌速递暂时还没有歌曲，稍后再试试' : (isHeart ? '心动模式暂时还没有歌曲，稍后再试试' : '今日推荐暂时还没有歌曲，稍后再来看看')) + '</span></div>';
    } else {
      content = '<div class="od-list" role="list" aria-label="' + nm + '的 ' + list.length + ' 首歌曲">' +
          list.map(function (it, i) { return odRowHtml(it, i, qids); }).join('') +
        '</div>' +
        (isHeart
          ? '<div class="od-end">下一批已经<b>自动在路上</b></div>'
          : '<div class="od-end">已展示全部 ' + list.length + ' 首 · ' + (isNs ? '每日更新' : '每日 0 点更新') + '</div>');
    }
    const hero = isNs ? nsHeroHtml(first, dt)
      : (isHeart ? hmHeroHtml(first)
        : '<section class="od-hero" aria-label="每日推荐">' +
          odHeroBg() +
          '<span class="od-hero-halo" aria-hidden="true">' + odHeroHalo() + '</span>' +
          odHeroCoverHtml(first) +
          '<div class="od-hero-copy">' +
            '<h1>每日<span>推荐</span></h1>' +
            '<div class="od-hero-date"><b>' + esc(dt.day) + '</b><i>/</i><em>' + esc(dt.mon) + '</em></div>' +
          '</div>' +
          '<span class="od-hero-dots" aria-hidden="true">' + OD_DOTS + '</span>' +
          '<div class="od-hero-mark" aria-hidden="true"><b>星海 FM</b><em>MUSIC DAILY</em></div>' +
        '</section>');
    return '<header class="od-top">' +
        '<button type="button" class="od-top-btn od-top-back" data-od-back aria-label="返回音乐首页">' + icon('chevron') + '</button>' +
        '<span class="od-top-title" aria-hidden="true">' + nm + '</span>' +
        '<button type="button" class="od-top-btn" data-od-topmore aria-label="更多操作" aria-haspopup="menu">' + icon('more') + '</button>' +
      '</header>' +
      '<div class="od-page' + (loading ? ' is-loading' : '') + '">' +
        hero +
        odActionsHtml(list, sel, loading) +
        odNoticeHtml(count, loading) +
        content +
      '</div>';
  }

  function onlinePlaylistDetailHtml() {
    if (onlineState.playlistLoading && !onlineState.playlist) {
      return '<div class="ol-detail"><button type="button" class="link-btn ol-back" data-ol-back="1">← 返回</button>' +
        '<div class="ol-state"><i class="ol-spin" aria-hidden="true"></i><span>正在加载歌单…</span></div></div>';
    }
    if (onlineState.playlistError && !onlineState.playlist) {
      return '<div class="ol-detail"><button type="button" class="link-btn ol-back" data-ol-back="1">← 返回</button>' +
        '<div class="ol-state err"><span>加载失败：' + esc(onlineState.playlistError) + '</span>' +
        '<button type="button" class="btn ol-retry" data-ol-retry="playlist">重试</button></div></div>';
    }
    const pl = onlineState.playlist;
    if (!pl) {
      return '<div class="ol-detail"><button type="button" class="link-btn ol-back" data-ol-back="1">← 返回</button>' +
        '<div class="ol-state"><i class="ol-spin" aria-hidden="true"></i><span>正在加载歌单…</span></div></div>';
    }
    const tracks = pl.tracks || [];
    return '<div class="ol-detail">' +
      '<button type="button" class="link-btn ol-back" data-ol-back="1">← 返回</button>' +
      '<div class="ol-pl-hero">' + onlineCoverHtml(pl, 'ol-hero-cover') +
        '<div class="ol-pl-info">' +
          '<div class="ol-kicker">歌单</div>' +
          '<h2 class="ol-pl-title" title="' + esc(pl.name) + '">' + esc(pl.name) + '</h2>' +
          '<div class="ol-pl-meta">' + tracks.length + ' 首歌曲 · ' + esc(onlineFmtCount(pl.playCount)) + ' 播放</div>' +
          '<div class="ol-pl-actions"><button type="button" class="btn btn-primary ol-playall" data-ol-playall="1"' + (tracks.length ? '' : ' disabled') + '>' + icon('play') + '<span>播放全部</span></button></div>' +
        '</div>' +
      '</div>' +
      (tracks.length
        ? '<div class="ol-list ol-detail-list">' + tracks.map(function (it, i) { return onlineRowHtml(it, i, 'playlist'); }).join('') + '</div>'
        : '<div class="ol-state"><span>这个歌单里还没有歌曲</span></div>') +
    '</div>';
  }

  /* ── 在线搜索（新版）：歌曲 / 歌手 / 专辑 + 联想 + 筛选排序 ──────────
     设计见 plan/online-search-mockup.html；数据全部来自网易云接口：
     搜索三类结果并行拉取，按标签分别保存，切换标签不丢各自数据。 */
  const OS_TABS = [
    { key: 'songs', label: '歌曲' },
    { key: 'artists', label: '歌手' },
    { key: 'albums', label: '专辑' }
  ];
  const OS_SORT = {
    songs: [['hot', '热度'], ['new', '最新']],
    artists: [['hot', '热度'], ['music', '单曲数']],
    albums: [['hot', '热度'], ['new', '最新']]
  };
  const OS_SUG_TYPE = { song: '歌曲', artist: '歌手', album: '专辑' };
  const OS_EMPTY_TAB = function () {
    return { items: [], total: 0, error: '' };
  };
  const OS_EMPTY_RES = function () {
    return { songs: OS_EMPTY_TAB(), artists: OS_EMPTY_TAB(), albums: OS_EMPTY_TAB() };
  };

  function osEscRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function osHighlight(text, raw) {
    const tokens = String(raw || '').trim().split(/\s+/).filter(Boolean).map(osEscRe);
    if (!tokens.length) return esc(text);
    const re = new RegExp('(' + tokens.join('|') + ')', 'gi');
    return String(text).split(re).map(function (part, i) {
      return i % 2 ? '<mark>' + esc(part) + '</mark>' : esc(part);
    }).join('');
  }
  function osYear(ts) {
    const t = Number(ts) || 0;
    return t ? new Date(t).getFullYear() : '';
  }
  function osCoverHtml(item, cls) {
    const pic = FM.online.picFor((item && (item.pic || item.image)) || '', '300y300');
    const name = String((item && (item.name || item.title)) || '音');
    const c = U.coverColors(onlineSeed(name));
    const img = pic ? '<img loading="lazy" decoding="async" src="' + esc(pic) + '" alt="" referrerpolicy="no-referrer">' : '';
    return '<span class="os-cover os-' + (onlineSeed(name) % 10) + (pic ? ' has-photo' : '') + (cls ? ' ' + cls : '') +
      '" style="--c1:' + c[0] + ';--c2:' + c[1] + '"><b>' + esc(U.initials(name, true)) + '</b>' + img + '</span>';
  }

  function osSearchRes(kind) {
    return (onlineState.searchRes && onlineState.searchRes[kind]) || { items: [], total: 0, error: '' };
  }

  /* ── 三类结果视图（排序后的列表，同时记下播放队列）── */
  function osSongsView() {
    let list = (osSearchRes('songs').items || []).slice();
    if (onlineState.searchSort.songs === 'new') {
      list = list.slice().sort(function (a, b) { return (Number(b.publishTime) || 0) - (Number(a.publishTime) || 0); });
    }
    onlineState.searchPlay = list;
    return list;
  }
  function osArtistsView() {
    let list = (osSearchRes('artists').items || []).slice();
    if (onlineState.searchSort.artists === 'music') {
      list.sort(function (a, b) { return (Number(b.musicSize) || 0) - (Number(a.musicSize) || 0); });
    }
    onlineState.searchPlayArtists = list;
    return list;
  }
  function osAlbumsView() {
    let list = (osSearchRes('albums').items || []).slice();
    if (onlineState.searchSort.albums === 'new') {
      list = list.slice().sort(function (a, b) { return (Number(b.publishTime) || 0) - (Number(a.publishTime) || 0); });
    }
    onlineState.searchPlayAlbums = list;
    return list;
  }

  /* ── 行 / 卡片 HTML ── */
  function osSongRowHtml(s, i) {
    const id = String(s.id || '');
    const cur = P.current;
    const on = !!(cur && cur.music && cur.mid && String(cur.mid) === id);
    const playing = on && P.playing;
    const liked = !!id && FM.online.isLiked(id);
    const dl = onlineState.dlState[id] || '';
    const artists = Array.isArray(s.artist) ? s.artist.join(' / ') : String(s.artist || '');
    const sub = [artists, String(s.album || '')].filter(Boolean).join(' · ');
    const dur = onlineFmtDur(s.duration);
    return '<div class="os-song' + (on ? ' playing' : '') + (on && !P.playing ? ' paused' : '') + '" data-ol-row="search" data-ol-idx="' + i + '"' +
        ' data-ol-id="music:netease:' + esc(id) + '">' +
      osCoverHtml(s, 'os-song-cover') +
      '<div class="os-song-main">' +
        '<div class="os-song-title-line">' +
          '<span class="os-eq" aria-hidden="true"><i></i><i></i><i></i></span>' +
          '<span class="os-song-title" title="' + esc(s.name) + '">' + esc(s.name) + '</span>' +
          '<span class="os-trial ol-trial" hidden>试听</span>' +
        '</div>' +
        '<div class="os-song-sub" title="' + esc(sub) + '">' + esc(sub || '未知歌手') + '</div>' +
      '</div>' +
      (dur ? '<span class="os-song-dur tnum">' + esc(dur) + '</span>' : '') +
      '<div class="os-song-acts">' +
        '<button type="button" class="os-ibtn os-play" data-os-play="1" data-idx="' + i + '" aria-label="' + (playing ? '暂停试听' : '播放试听') + '：' + esc(s.name) + '" title="' + (playing ? '暂停试听' : '播放试听') + '">' + icon(playing ? 'pause' : 'play') + '</button>' +
        '<button type="button" class="os-ibtn os-extra os-fav' + (liked ? ' on' : '') + '" data-os-fav-song="1" data-idx="' + i + '" aria-pressed="' + (liked ? 'true' : 'false') + '" aria-label="' + (liked ? '取消收藏' : '收藏') + '：' + esc(s.name) + '" title="' + (liked ? '取消收藏' : '收藏') + '">' + icon(liked ? 'heart-fill' : 'heart') + '</button>' +
        '<button type="button" class="os-ibtn os-extra os-dl' + (dl ? ' on' : '') + '" data-os-dl="1" data-idx="' + i + '"' + (dl === 'busy' ? ' disabled' : '') + ' aria-label="' + (dl === 'done' ? '已下载' : (dl === 'busy' ? '下载中' : '下载')) + '：' + esc(s.name) + '" title="' + (dl === 'done' ? '已下载' : (dl === 'busy' ? '下载中…' : '下载')) + '">' + (dl === 'busy' ? '<i class="os-spin" aria-hidden="true"></i>' : icon(dl === 'done' ? 'check' : 'download')) + '</button>' +
        '<button type="button" class="os-ibtn os-more" data-os-more="' + esc(id) + '" aria-label="更多操作：' + esc(s.name) + '" title="更多操作">' + icon('more') + '</button>' +
      '</div>' +
    '</div>';
  }

  function osArtistCardHtml(a) {
    const id = String(a.id || '');
    const liked = !!id && FM.online.isArtistLiked(id);
    const alias = Array.isArray(a.alias) ? a.alias.filter(Boolean).slice(0, 2).join(' / ') : String(a.alias || '');
    return '<article class="os-artist">' +
      osCoverHtml(a, 'os-avatar') +
      '<div class="os-artist-main">' +
        '<div class="os-artist-name"><b title="' + esc(a.name) + '">' + esc(a.name) + '</b>' + (alias ? '<em title="' + esc(alias) + '">' + esc(alias) + '</em>' : '') + '</div>' +
        '<div class="os-artist-stats">单曲 ' + esc(onlineFmtCount(a.musicSize)) + ' · 专辑 ' + esc(onlineFmtCount(a.albumSize)) + '</div>' +
      '</div>' +
      '<div class="os-artist-acts">' +
        '<button type="button" class="os-ibtn os-fav' + (liked ? ' on' : '') + '" data-os-fav-artist="1" data-id="' + esc(id) + '" aria-pressed="' + (liked ? 'true' : 'false') + '" aria-label="' + (liked ? '取消收藏歌手' : '收藏歌手') + '：' + esc(a.name) + '" title="' + (liked ? '取消收藏' : '收藏') + '">' + icon(liked ? 'heart-fill' : 'heart') + '</button>' +
        '<button type="button" class="os-ibtn os-round" data-os-play-artist="1" data-id="' + esc(id) + '" data-name="' + esc(a.name) + '" aria-label="播放 ' + esc(a.name) + ' 的热门歌曲" title="播放热门">' + icon('play') + '</button>' +
      '</div>' +
    '</article>';
  }

  function osAlbumCardHtml(b) {
    const id = String(b.id || '');
    const liked = !!id && FM.online.isAlbumLiked(id);
    const year = osYear(b.publishTime);
    const meta = [String(b.artist || ''), year ? String(year) : ''].filter(Boolean).join(' · ');
    return '<article class="os-album" data-os-album-id="' + esc(id) + '">' +
      '<div class="os-album-cover">' +
        osCoverHtml(b) +
        '<div class="os-album-ov">' +
          '<button type="button" class="os-ovbtn' + (liked ? ' on' : '') + '" data-os-fav-album="1" data-id="' + esc(id) + '" aria-pressed="' + (liked ? 'true' : 'false') + '" aria-label="' + (liked ? '取消收藏专辑' : '收藏专辑') + '：' + esc(b.name) + '" title="' + (liked ? '取消收藏' : '收藏') + '">' + icon(liked ? 'heart-fill' : 'heart') + '</button>' +
          '<button type="button" class="os-ovbtn os-ovplay" data-os-play-album="1" data-id="' + esc(id) + '" aria-label="播放专辑：' + esc(b.name) + '" title="播放专辑">' + icon('play') + '</button>' +
        '</div>' +
      '</div>' +
      '<div class="os-album-info">' +
        '<div class="os-album-name" title="' + esc(b.name) + '">' + esc(b.name) + '</div>' +
        '<div class="os-album-meta">' + esc(meta || '未知歌手') + '</div>' +
        (Number(b.size) > 0 ? '<div class="os-album-sub">' + esc(String(b.size)) + ' 首</div>' : '') +
      '</div>' +
    '</article>';
  }

  /* ── 空输入：历史 + 热门 ── */
  function osHomeHtml() {
    const hist = FM.online.history();
    const hot = (FM.online.RECOMMEND_WORDS || []).slice(0, 10);
    const histHtml = hist.length
      ? '<div class="os-chips">' + hist.map(function (w) {
          return '<button type="button" class="os-chip" data-os-word="' + esc(w) + '">' + esc(w) + '</button>';
        }).join('') + '</div>'
      : '<div class="os-hist-none">还没有搜索记录，试一个下面的热门词。</div>';
    const hotHtml = hot.length
      ? '<div class="os-hot-list">' + hot.map(function (w, i) {
          return '<button type="button" class="os-hot' + (i < 3 ? ' top' : '') + '" data-os-word="' + esc(w) + '">' +
            '<span class="os-hot-rank">' + (i < 9 ? '0' : '') + (i + 1) + '</span>' +
            '<span class="os-hot-word">' + esc(w) + '</span>' +
            (i === 0 ? '<span class="os-hot-tag">热</span>' : '') +
          '</button>';
        }).join('') + '</div>'
      : '';
    return '<div class="os-home">' +
      '<section><div class="os-block-head"><h2 class="os-block-title">搜索历史</h2>' +
        (hist.length ? '<button type="button" class="os-block-link" data-os-clear-history="1">清空</button>' : '') +
      '</div>' + histHtml + '</section>' +
      (hotHtml ? '<section><div class="os-block-head"><h2 class="os-block-title">热门搜索 <small>大家正在搜</small></h2></div>' + hotHtml + '</section>' : '') +
    '</div>';
  }

  function osSkeletonHtml() {
    let rows = '';
    for (let i = 0; i < 5; i++) {
      rows += '<div class="os-sk-row"><span class="os-sk os-sk-cov"></span><span class="os-sk-lines"><span class="os-sk os-sk-l1"></span><span class="os-sk os-sk-l2"></span></span><span class="os-sk os-sk-dur"></span></div>';
    }
    return '<div class="os-results os-skeleton" aria-label="正在搜索">' +
      '<div class="os-sk-tabs"><span class="os-sk"></span><span class="os-sk"></span><span class="os-sk"></span></div>' +
      '<div class="os-sk-note">正在搜索…</div>' +
      '<div class="os-sk-list">' + rows + '</div>' +
    '</div>';
  }

  function osGlobalEmptyHtml() {
    return '<div class="os-empty">' +
      '<span class="os-empty-ic">' + icon('empty-box') + '</span>' +
      '<b>没有找到与「' + esc(onlineState.searchQ) + '」相关的结果</b>' +
      '<p>试试更短的关键词，或者从热门搜索里挑一个。</p>' +
      '<div class="os-empty-acts"><button type="button" class="os-btn primary" data-os-clear="1">清空关键词</button></div>' +
    '</div>';
  }

  function osTabEmptyHtml(kind) {
    const label = (OS_TABS.filter(function (t) { return t.key === kind; })[0] || {}).label || '结果';
    const title = '没有找到相关' + label;
    const desc = '换个更短的关键词，或者看看其他分类的结果。';
    const R = onlineState.searchRes;
    let acts = '';
    OS_TABS.forEach(function (t) {
      if (t.key === kind) return;
      const n = (R[t.key] && R[t.key].total) || (R[t.key] && R[t.key].items.length) || 0;
      if (n > 0) acts += '<button type="button" class="os-btn" data-os-tab="' + t.key + '">看' + t.label + '（' + onlineFmtCount(n) + '）</button>';
    });
    acts += '<button type="button" class="os-btn ghost" data-os-clear="1">换个关键词</button>';
    return '<div class="os-empty">' +
      '<span class="os-empty-ic">' + icon('empty-box') + '</span>' +
      '<b>' + esc(title) + '</b><p>' + esc(desc) + '</p>' +
      '<div class="os-empty-acts">' + acts + '</div>' +
    '</div>';
  }

  function osTabErrorHtml(msg) {
    return '<div class="ol-state err"><span>加载失败：' + esc(msg || '网络异常') + '</span>' +
      '<button type="button" class="btn ol-retry" data-ol-retry="search">重试</button></div>';
  }

  function onlineSearchResultsHtml() {
    if (!onlineState.searchQ) return osHomeHtml();
    const s = osSearchRes('songs'), a = osSearchRes('artists'), al = osSearchRes('albums');
    const anyItems = s.items.length || a.items.length || al.items.length;
    const anyErr = s.error || a.error || al.error;
    if (onlineState.searchLoading && !anyItems) return osSkeletonHtml();
    if (onlineState.searchError && !anyItems) {
      return '<div class="ol-state err"><span>搜索失败：' + esc(onlineState.searchError) + '</span>' +
        '<button type="button" class="btn ol-retry" data-ol-retry="search">重试</button></div>';
    }
    if (!anyItems && anyErr) return osTabErrorHtml(anyErr);
    if (!anyItems) return osGlobalEmptyHtml();

    let tab = onlineState.searchTab;
    if (!OS_TABS.some(function (t) { return t.key === tab; })) tab = 'songs';
    const tabsHtml = OS_TABS.map(function (t) {
      const res = osSearchRes(t.key);
      const failed = !!(res.error && !res.items.length);
      const n = Number(res.total) || res.items.length || 0;
      const on = t.key === tab;
      return '<button type="button" class="os-rtab' + (on ? ' on' : '') + '" role="tab" aria-selected="' + (on ? 'true' : 'false') + '" data-os-tab="' + t.key + '">' +
        esc(t.label) + '<span class="os-cnt">' + esc(failed ? '—' : onlineFmtCount(n)) + '</span></button>';
    }).join('');
    const sortDefs = OS_SORT[tab] || OS_SORT.songs;
    const curSort = onlineState.searchSort[tab] || 'hot';
    const sortHtml = '<span class="os-sort-label">排序</span>' + sortDefs.map(function (def) {
      const on = curSort === def[0];
      return '<button type="button" class="os-sort-btn' + (on ? ' on' : '') + '" data-os-sort="' + def[0] + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(def[1]) + '</button>';
    }).join('');

    let content = '';
    if (tab === 'songs') {
      const res = osSearchRes('songs');
      const list = osSongsView();
      content = res.error && !res.items.length ? osTabErrorHtml(res.error)
        : (list.length
          ? '<div class="os-song-list">' + list.map(function (it, i) { return osSongRowHtml(it, i); }).join('') + '</div>'
          : osTabEmptyHtml('songs'));
    } else if (tab === 'artists') {
      const res = osSearchRes('artists');
      const list = osArtistsView();
      content = res.error && !res.items.length ? osTabErrorHtml(res.error)
        : (list.length
          ? '<div class="os-artist-grid">' + list.map(osArtistCardHtml).join('') + '</div>'
          : osTabEmptyHtml('artists'));
    } else {
      const res = osSearchRes('albums');
      const list = osAlbumsView();
      content = res.error && !res.items.length ? osTabErrorHtml(res.error)
        : (list.length
          ? '<div class="os-album-grid">' + list.map(osAlbumCardHtml).join('') + '</div>'
          : osTabEmptyHtml('albums'));
    }
    return '<div class="os-results">' +
      '<div class="os-result-head">' +
        '<div class="os-rtabs" role="tablist" aria-label="搜索结果分类">' + tabsHtml + '</div>' +
        '<div class="os-sort">' + sortHtml + '</div>' +
      '</div>' +
      (onlineState.searchLoading ? '<div class="os-loading-note">正在刷新结果…</div>' : '') +
      '<div class="os-tab-body" role="tabpanel">' + content + '</div>' +
    '</div>';
  }

  /* ── 搜索联想面板 ── */
  function osSuggestHtml() {
    const q = String(onlineState.searchInput || '').trim();
    const items = onlineState.suggestItems || [];
    let html = '<button type="button" class="os-sug-all' + (onlineState.suggestIndex === 0 ? ' sel' : '') + '" role="option" aria-selected="' + (onlineState.suggestIndex === 0 ? 'true' : 'false') + '" data-os-sug-all="1">' +
      icon('search') + '<span>搜索 “<b>' + osHighlight(q, q) + '</b>” 的全部结果</span>' + icon('chevron') + '</button>';
    if (items.length) {
      html += '<div class="os-sug-sep"></div>' + items.map(function (s, i) {
        const sel = onlineState.suggestIndex === i + 1;
        const type = OS_SUG_TYPE[s.type] || '歌曲';
        return '<button type="button" class="os-sug-item' + (sel ? ' sel' : '') + '" role="option" aria-selected="' + (sel ? 'true' : 'false') + '" data-os-sug="' + esc(s.text) + '">' +
          '<span class="os-sug-type' + (s.type === 'song' ? ' song' : '') + '">' + esc(type) + '</span>' +
          '<span class="os-sug-text">' + osHighlight(s.text, q) + '</span>' +
          '<span class="os-sug-go">' + icon('chevron') + '</span></button>';
      }).join('');
    } else {
      html += '<div class="os-sug-empty">按 Enter 直接搜索「' + esc(q) + '」</div>';
    }
    html += '<div class="os-sug-foot"><span><kbd>↑</kbd><kbd>↓</kbd> 选择</span><span><kbd>Enter</kbd> 搜索</span><span><kbd>Esc</kbd> 关闭</span></div>';
    return html;
  }
  function onlinePaintSuggest() {
    const wrap = onlineRoot();
    if (!wrap) return;
    const pop = wrap.querySelector('[data-os-suggest]');
    const inp = wrap.querySelector('[data-ol-search-input]');
    if (!pop || !inp) return;
    const q = String(onlineState.searchInput || '').trim();
    const open = onlineState.suggestOpen && !!q;
    const field = pop.closest('.os-search-field');
    if (field) field.classList.toggle('open', open);
    pop.hidden = !open;
    inp.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (!open) { pop.innerHTML = ''; return; }
    pop.innerHTML = osSuggestHtml();
    const sel = pop.querySelector('.sel');
    if (sel && sel.scrollIntoView) { try { sel.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
  }
  function onlineCloseSuggest() {
    onlineState.suggestOpen = false;
    onlineState.suggestIndex = -1;
    onlinePaintSuggest();
  }
  function onlineSyncSearchChrome() {
    const wrap = onlineRoot();
    if (!wrap) return;
    const inp = wrap.querySelector('[data-ol-search-input]');
    const val = inp ? inp.value : String(onlineState.searchInput || '');
    const clr = wrap.querySelector('[data-os-clear]');
    if (clr) clr.hidden = !val;
    const send = wrap.querySelector('[data-os-send]');
    if (send) send.classList.toggle('is-empty', !String(val || '').trim());
  }
  async function onlineFetchSuggest(kw) {
    const q = String(kw || '').trim();
    if (!q) {
      onlineState.suggestItems = [];
      onlineState.suggestQ = '';
      onlineState.suggestIndex = -1;
      onlineState.suggestOpen = false;
      onlinePaintSuggest();
      return;
    }
    onlineState.suggestOpen = true;
    if (onlineState.suggestQ !== q) {
      onlineState.suggestItems = [];
      onlineState.suggestQ = q;
      onlineState.suggestIndex = -1;
      onlinePaintSuggest();
    }
    const seq = ++onlineState.suggestSeq;
    try {
      const r = await FM.online.suggest(q, { limit: 6 });
      if (seq !== onlineState.suggestSeq) return;
      if (String(onlineState.searchInput || '').trim() !== q) return;
      onlineState.suggestItems = (r && r.items) || [];
      onlinePaintSuggest();
    } catch (e) {
      if (seq !== onlineState.suggestSeq) return;
      onlineState.suggestItems = [];
      onlinePaintSuggest();
    }
  }
  function onlineScheduleSuggest() {
    if (onlineState.suggestTimer) { clearTimeout(onlineState.suggestTimer); onlineState.suggestTimer = 0; }
    const q = String(onlineState.searchInput || '').trim();
    if (!q) {
      onlineState.suggestItems = [];
      onlineState.suggestQ = '';
      onlineState.suggestIndex = -1;
      onlineState.suggestOpen = false;
      onlineState.suggestSeq++;
      onlinePaintSuggest();
      return;
    }
    onlineState.suggestTimer = setTimeout(function () {
      onlineState.suggestTimer = 0;
      onlineFetchSuggest(onlineState.searchInput);
    }, 160);
  }

  /* ── 手机端操作表（歌曲的收藏 / 下载收在这里）── */
  function osFindSearchSong(id) {
    const key = String(id || '');
    if (!key) return null;
    const pools = [onlineState.searchRes.songs.items || [], onlineState.searchPlay || [], onlineState.searchItems || []];
    for (let i = 0; i < pools.length; i++) {
      for (let j = 0; j < pools[i].length; j++) {
        if (pools[i][j] && String(pools[i][j].id) === key) return pools[i][j];
      }
    }
    return null;
  }
  function osSongSheetHtml() {
    const id = onlineState.songSheetId;
    if (!id) return '';
    const s = osFindSearchSong(id);
    if (!s) return '';
    const liked = FM.online.isLiked(id);
    const dl = onlineState.dlState[id] || '';
    const cur = P.current;
    const on = !!(cur && cur.music && cur.mid && String(cur.mid) === id);
    const playing = on && P.playing;
    const artists = Array.isArray(s.artist) ? s.artist.join(' / ') : String(s.artist || '');
    return '<div class="os-sheet-mask" data-os-sheet-close="1"></div>' +
      '<div class="os-sheet" role="dialog" aria-modal="true" tabindex="-1" aria-label="操作：' + esc(s.name) + '">' +
        '<div class="os-sheet-head"><div class="os-sheet-info"><b>' + esc(s.name) + '</b><span>' + esc(artists || '未知歌手') + '</span></div>' +
          '<button type="button" class="os-ibtn os-sheet-x" data-os-sheet-close="1" aria-label="关闭">' + icon('close') + '</button></div>' +
        '<div class="os-sheet-acts">' +
          '<button type="button" class="os-sheet-btn" data-os-sheet-act="play">' + icon(playing ? 'pause' : 'play') + '<span>' + (playing ? '暂停试听' : '播放试听') + '</span></button>' +
          '<button type="button" class="os-sheet-btn' + (liked ? ' on' : '') + '" data-os-sheet-act="fav">' + icon(liked ? 'heart-fill' : 'heart') + '<span>' + (liked ? '取消收藏' : '收藏') + '</span></button>' +
          '<button type="button" class="os-sheet-btn' + (dl ? ' on' : '') + '" data-os-sheet-act="dl"' + (dl === 'busy' ? ' disabled' : '') + '>' + (dl === 'busy' ? '<i class="os-spin" aria-hidden="true"></i>' : icon(dl === 'done' ? 'check' : 'download')) + '<span>' + (dl === 'done' ? '已下载' : (dl === 'busy' ? '下载中…' : '下载')) + '</span></button>' +
        '</div>' +
      '</div>';
  }
  function osSheetPortalEl() {
    let el = document.getElementById('osSheetRoot');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'osSheetRoot';
    el.className = 'os-sheet-portal';
    /* 挂到 body：.app 自带 z-index:2 会形成层叠上下文，放在里面会被底栏 / 播放条压住 */
    document.body.appendChild(el);
    el.addEventListener('click', function (e) {
      if (e.target.closest('[data-os-sheet-close]')) { onlineCloseSheet(); return; }
      const btn = e.target.closest('[data-os-sheet-act]');
      if (!btn) return;
      const sid = onlineState.songSheetId;
      const song = osFindSearchSong(sid);
      if (!song) { onlineCloseSheet(); return; }
      const act = btn.dataset.osSheetAct || '';
      if (act === 'play') {
        onlineCloseSheet();
        const idx = (onlineState.searchPlay || []).findIndex(function (x) { return String(x.id) === String(sid); });
        if (idx >= 0) playOnlineItems(onlineState.searchPlay, idx);
        else playOnlineItems([song], 0);
      } else if (act === 'fav') {
        const on = FM.online.toggleLike(song);
        toast(on ? '已收藏' : '已取消收藏');
        onlinePaintResults();
      } else if (act === 'dl') {
        onlineStartDownload(song);
      }
    });
    el.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); onlineCloseSheet(); return; }
      /* 操作表是 aria-modal，Tab 焦点圈在表内，别跑到被遮罩的背景上 */
      if (e.key !== 'Tab') return;
      const sheet = el.querySelector('.os-sheet');
      if (!sheet) return;
      const list = U.$$('button:not([disabled])', sheet);
      if (!list.length) { e.preventDefault(); return; }
      const first = list[0], last = list[list.length - 1];
      const active = document.activeElement;
      if (e.shiftKey) {
        if (active === first || !sheet.contains(active)) { e.preventDefault(); last.focus(); }
      } else if (active === last || !sheet.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    });
    return el;
  }
  function onlinePaintSheet() {
    const wrap = onlineRoot();
    const host = osSheetPortalEl();
    const page = wrap && wrap.querySelector('.os-search-page');
    if (!page) onlineState.songSheetId = '';
    if (!onlineState.songSheetId || !page) { host.innerHTML = ''; return; }
    /* 整块重建会丢焦点：记住当前操作按钮，画完再放回去（下载中按钮会被禁用，退到表容器） */
    let focusAct = '';
    let focusPanel = false;
    const active = document.activeElement;
    const panel = host.querySelector('.os-sheet');
    if (panel && active && panel.contains(active)) {
      const btn = active.closest ? active.closest('[data-os-sheet-act]') : null;
      if (btn) focusAct = btn.dataset.osSheetAct || '';
      else focusPanel = true;
    }
    host.innerHTML = osSongSheetHtml();
    if (focusAct) {
      const target = host.querySelector('[data-os-sheet-act="' + focusAct + '"]');
      const panel2 = host.querySelector('.os-sheet');
      if (target && !target.disabled) { try { target.focus({ preventScroll: true }); } catch (e) {} }
      else if (panel2) { try { panel2.focus({ preventScroll: true }); } catch (e) {} }
    } else if (focusPanel) {
      const panel2 = host.querySelector('.os-sheet');
      if (panel2) { try { panel2.focus({ preventScroll: true }); } catch (e) {} }
    }
  }
  function onlineOpenSongSheet(id) {
    onlineState.songSheetId = String(id || '');
    onlineCloseSuggest();
    onlinePaintSheet();
    const x = osSheetPortalEl().querySelector('.os-sheet-x');
    if (x) { try { x.focus(); } catch (e) {} }
  }
  function onlineCloseSheet() {
    if (!onlineState.songSheetId) return;
    const id = onlineState.songSheetId;
    onlineState.songSheetId = '';
    onlinePaintSheet();
    const wrap = onlineRoot();
    const back = wrap && wrap.querySelector('[data-os-more="' + (window.CSS && CSS.escape ? CSS.escape(id) : id) + '"]');
    if (back) { try { back.focus(); } catch (e) {} }
  }

  async function onlineStartDownload(item) {
    const it = item || {};
    const id = String(it.id || '');
    if (!id) return;
    const cur = onlineState.dlState[id] || '';
    if (cur === 'busy' || cur === 'done') return;
    onlineState.dlState[id] = 'busy';
    onlinePaintResults();
    try {
      const res = await FM.online.download(it, { level: FM.online.quality() });
      onlineState.dlState[id] = 'done';
      toast(res && res.filePath ? '已保存到「下载/星海FM」' : '已开始下载：' + (it.name || ''));
    } catch (e) {
      delete onlineState.dlState[id];
      toast('下载失败：' + ((e && e.message) || '网络异常'), 'warn');
    } finally {
      onlinePaintResults();
    }
  }

  function onlineSearchPageHtml() {
    return '<div class="os-search-page">' +
      '<div class="os-search-zone">' +
        '<div class="os-search-row">' +
          '<div class="os-search-field">' +
            '<div class="os-search-box">' +
              '<span class="os-search-ic" aria-hidden="true">' + icon('search') + '</span>' +
              '<input class="os-search-input" data-ol-search-input type="text" placeholder="搜索歌曲、歌手、专辑" autocomplete="off" spellcheck="false" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="osSuggestPop" aria-label="搜索歌曲、歌手、专辑" value="' + esc(onlineState.searchInput) + '">' +
              '<button type="button" class="os-search-clear" data-os-clear="1" aria-label="清空搜索" title="清空" hidden>' + icon('close') + '</button>' +
              '<button type="button" class="os-search-send" data-os-send="1" aria-label="搜索" title="搜索">' + icon('send') + '</button>' +
            '</div>' +
            '<div class="os-suggest" id="osSuggestPop" data-os-suggest role="listbox" aria-label="搜索建议" hidden></div>' +
          '</div>' +
          '<button type="button" class="os-search-cancel" data-ol-cancel="1">取消</button>' +
        '</div>' +
      '</div>' +
      '<div class="os-results-host" data-ol-results>' + onlineSearchResultsHtml() + '</div>' +
    '</div>';
  }

  /* 音乐视图根节点：只在音乐 Tab 下有效（含「精选」本地音乐页签）；viewOnlineMusic 创建时就写入，
     首次渲染（还没 append 进 #view）也能直接操作自己的 DOM */
  function onlineRoot() {
    if (state.view !== 'music') return null;
    return onlineState.wrap;
  }

  /* 音乐页内部返回（Android 实体返回键 / 顶栏返回箭头共用）：
     本地音乐搜索 → 精选页；在线搜索 → 打开搜索前的内容（歌单详情或发现）；歌单详情 → 发现。
     返回 true 表示这次返回已被音乐页消费，外层别再退路由 */
  function onlineBack() {
    if (state.q || state.view !== 'music') return false;
    if (onlineState.artistOpen) return onlineCloseArtist();
    if (onlineState.dailyOpen) return onlineCloseDaily();
    if (onlineState.chartOpen) return onlineCloseChart();
    /* 发现页沉浸播放器：返回先回「推荐」页签，别直接退出频道 */
    if (onlineDiscoverPlayerActive()) { setOnlineNav('recommend'); return true; }
    if (musicLocalTab() && state.musicSearch) {
      closeLocalMusicSearch();
      return true;
    }
    if (onlineState.tab === 'search') {
      if (onlineState.searchTimer) { clearTimeout(onlineState.searchTimer); onlineState.searchTimer = 0; }
      if (onlineState.suggestTimer) { clearTimeout(onlineState.suggestTimer); onlineState.suggestTimer = 0; }
      onlineState.suggestOpen = false;
      onlineState.suggestIndex = -1;
      onlineState.songSheetId = '';
      onlineState.tab = 'discover';
      onlineRenderBody(true);
      paintOnlineHead();
      if (!onlineState.playlistId && !onlineState.home && !onlineState.homeLoading) onlineLoadHome(false);
      onlineKickRecs();
      return true;
    }
    if (onlineState.playlistId) {
      onlineState.playlistId = '';
      onlineState.playlist = null;
      onlineState.playlistError = '';
      onlineState.playlistSeq++;
      onlineRenderBody(true);
      paintOnlineHead();
      /* 从热门歌单进的详情：退回原层（分类结果或总览），别落到发现首页 */
      if (onlineState.plazaOpen) { onlineSyncPlazaTop(); return true; }
      if (onlineState.recOpen) { onlineSyncRecTop(); return true; }
      if (!onlineState.home && !onlineState.homeLoading) onlineLoadHome(false);
      onlineKickRecs();
      return true;
    }
    if (onlineState.plazaOpen) {
      if (onlineState.plazaCat) return onlinePlazaBackCat();
      return onlineClosePlaza();
    }
    if (onlineState.recOpen) return onlineCloseRecList();
    return false;
  }

  function onlineRenderAccount() {
    const wrap = onlineRoot();
    if (!wrap) return;
    const els = U.$$('[data-oa]', wrap);
    if (!els.length) return;
    const st = onlineState.status;
    const admin = onlineCanManage();
    let html = '';
    if (!st) {
      html = '<span class="ol-acct-txt muted">正在读取…</span>';
    } else if (st.loggedIn) {
      const nick = st.nickname || '网易云用户';
      const tip = '已登录：' + esc(nick);
      const avUrl = FM.online && FM.online.picFor ? FM.online.picFor(st.avatar || '', '120y120') : (st.avatar || '');
      const av = avUrl
        ? '<span class="ol-acct-av has-photo" role="img" aria-label="' + tip + '" title="' + tip + '"><img src="' + esc(avUrl) + '" alt="" referrerpolicy="no-referrer"></span>'
        : '<span class="ol-acct-av" role="img" aria-label="' + tip + '" title="' + tip + '">' + icon('netease') + '</span>';
      html = av + '<span class="ol-acct-txt" title="' + tip + '"><b>' + esc(nick) + '</b></span>' +
        (Number(st.vipType) > 0 ? '<span class="ol-vip" title="黑胶会员">VIP</span>' : '');
    } else if (admin) {
      html = '<button type="button" class="ol-login-btn" data-ol-qr="1">扫码登录</button>';
    } else {
      html = '<span class="ol-acct-txt muted" title="等管理员登录网易云后可用更多">未登录</span>';
    }
    els.forEach(function (el) {
      el.innerHTML = html;
      /* 头像图加载失败（外链失效 / 网络异常）时回退成图标，别留个空白圆 */
      const img = el.querySelector('.ol-acct-av img');
      if (img) {
        const fallback = function () {
          const av = img.closest('.ol-acct-av');
          if (!av) return;
          av.classList.remove('has-photo');
          av.innerHTML = icon('netease');
        };
        img.addEventListener('error', fallback);
        /* 缓存里已是失败状态的图不会再触发 error，赋值后立即补一次检查 */
        if (img.complete && img.naturalWidth === 0) fallback();
      }
    });
  }

  /* 重绘结果区会整块替换 DOM，键盘焦点会掉回 body：按稳定特征记下当前控件，画完再聚焦 */
  function osFocusSelector(el) {
    if (!el || !el.getAttribute) return '';
    const q = function (v) { return window.CSS && CSS.escape ? CSS.escape(v) : String(v).replace(/["\\]/g, '\\$&'); };
    const idx = el.getAttribute('data-idx');
    if (idx != null) {
      const attrs = ['data-os-play', 'data-os-fav-song', 'data-os-dl'];
      for (let i = 0; i < attrs.length; i++) {
        if (el.hasAttribute(attrs[i])) return '[' + attrs[i] + '][data-idx="' + q(idx) + '"]';
      }
    }
    const list = ['data-os-more', 'data-os-tab', 'data-os-sort', 'data-os-word'];
    for (let i = 0; i < list.length; i++) {
      if (el.hasAttribute(list[i])) return '[' + list[i] + '="' + q(el.getAttribute(list[i]) || '') + '"]';
    }
    return '';
  }

  function onlinePaintResults() {
    const root = onlineRoot();
    const host = root && root.querySelector('[data-ol-results]');
    if (!host) return;
    let focusSel = '';
    const active = document.activeElement;
    if (active && host.contains(active) && active.closest) {
      const ctl = active.closest('button, [data-os-more]');
      if (ctl && host.contains(ctl)) focusSel = osFocusSelector(ctl);
      else if (active.hasAttribute && active.hasAttribute('data-os-tab')) focusSel = osFocusSelector(active);
    }
    host.innerHTML = onlineSearchResultsHtml();
    syncOnlineRows(host);
    onlineSyncSearchChrome();
    onlinePaintSuggest();
    onlinePaintSheet();
    if (focusSel) {
      let target = host.querySelector(focusSel);
      if (target && target.disabled) {
        const row = target.closest('.os-song');
        target = (row && row.querySelector('[data-os-play]')) || null;
      }
      if (target) { try { target.focus({ preventScroll: true }); } catch (e) {} }
    }
  }

  /* 「精选」页签 = 本地音乐页面：搜索态出本地搜索页，否则列出当前音乐来源库的专辑 */
  function localMusicAlbums(B) {
    if (!B || !B.model || !B.model.allAlbums) return [];
    return B.model.allAlbums({ showHidden: state.showHidden }).filter(function (a) {
      /* 音乐页只列含音频曲目的专辑（纯视频文件夹如「10 MP4」不出现） */
      return ((a.count || 0) - (a.videoCount || 0)) > 0;
    });
  }
  function localMusicBodyHtml() {
    const B = kindBrowse('music');
    const name = browseName(B);
    const foreign = !!(B && B.foreign);
    const browseAttr = (foreign && B.libId) ? ' data-browse="' + esc(B.libId) + '"' : '';
    /* 没有音乐库权限：说明白，别把有声书库当音乐库列出来 */
    if (!musicLibAvailable()) {
      return '<div class="oh-page ml-local-page"><div class="empty"><div class="empty-art">' + icon('music') + '</div>' +
        '<h3>暂无权限</h3>' +
        '<p>你还没有本地音乐库的访问权限，请联系管理员开通。</p>' +
      '</div></div>';
    }
    if (state.musicSearch) {
      return '<div class="oh-page ml-local-page"' + browseAttr + '>' + localMusicSearchPageHtml(B) + '</div>';
    }
    if (!B || !B.model) {
      /* 当前音乐来源库在本机还没有索引缓存（从没打开过 / 缓存被清）：给说明和出口 */
      return '<div class="oh-page ml-local-page"><div class="empty"><div class="empty-art">' + icon('music') + '</div>' +
        '<h3>「' + esc(name) + '」在本机还没有索引</h3>' +
        '<p>切到这个资源库扫描一次后，就能在这里浏览它（切换会停止当前播放）。</p>' +
        '<div class="empty-actions"><button class="btn btn-primary browse-scan">切到该库并扫描</button></div>' +
      '</div></div>';
    }
    const list = localMusicAlbums(B);
    if (!list.length) {
      const emptyHead = foreign ? '「' + esc(name) + '」里没有歌曲' : '这里还没有歌曲';
      return '<div class="oh-page ml-local-page"' + browseAttr + '>' +
        '<div class="empty"><div class="empty-art">' + icon('music') + '</div>' +
          '<h3>' + emptyHead + '</h3><p>当前音乐来源库没有歌曲。</p></div>' +
      '</div>';
    }
    return '<div class="oh-page ml-local-page"' + browseAttr + '>' +
      gridHtml(list, { browseLib: foreign ? B.libId : '', hideLib: true, variant: 'local' }) +
    '</div>';
  }

  function onlineRenderBody(force) {
    const wrap = onlineRoot();
    if (!wrap) return;
    paintOnlineHead();
    const body = wrap.querySelector('[data-obody]');
    if (!body) return;
    /* 排行榜页重绘前记下「榜单推荐」横滑位置，重绘后恢复（进详情返回、刷新重绘都会换 DOM） */
    const railNow = body.querySelector('.rk-recs');
    if (railNow) onlineState.rankRailScroll = railNow.scrollLeft || 0;
    onlineState.odFocusSel = onlineBodyFocusSel(body) || onlineState.odFocusSel;
    if (onlineState.tab === 'search') {
      onlineDailyMultiHide();
      const hasPage = !!body.querySelector('.os-search-page');
      if (!hasPage || force) body.innerHTML = onlineSearchPageHtml();
      else onlinePaintResults();
      const inp = body.querySelector('[data-ol-search-input]');
      if (inp && document.activeElement !== inp) inp.value = onlineState.searchInput;
      syncOnlineRows(body);
      onlineSyncSearchChrome();
      onlinePaintSuggest();
      onlinePaintSheet();
      return;
    }
    /* 「精选」页签：本地音乐页面（专辑网格 / 本地搜索），不参与在线数据重绘 */
    if (musicLocalTab()) {
      onlineDailyMultiHide();
      body.innerHTML = localMusicBodyHtml();
      const B = kindBrowse('music');
      if (B && !B.model) {
        const scan0 = body.querySelector('.browse-scan');
        if (scan0) scan0.onclick = function () { switchLib(B.libId, { keepRoute: true }); };
      }
      observeCards(body, true);
      applyPlayingState(body);
      return;
    }
    if (onlineState.artistOpen) {
      body.innerHTML = onlineArtistPageHtml();
      syncOnlineRows(body);
      onlineSyncArtistTop();
      oaTakeFocus(body);
      onlineRestoreBodyFocus(body);
      return;
    }
    if (onlineState.dailyOpen) {
      /* 每日推荐独立子页：不挂 playlistId，避免返回时被歌单详情分支吞掉 */
      body.innerHTML = onlineDailyHtml();
      syncOnlineRows(body);
      onlinePaintSheet();
      onlineSyncDailyTop();
      onlineDailyTakeFocus(body);
      onlineRestoreBodyFocus(body);
      /* 多选抽屉开着时（刷新列表 / 登录态变化后重绘子页）把抽屉列表同步成最新曲目 */
      if (onlineState.dailySel) onlinePaintDailyMulti();
      else onlineDailyMultiHide();
      return;
    }
    if (onlineState.chartOpen) {
      /* 榜单详情独立子页：不挂 playlistId，避免返回时被歌单详情分支吞掉 */
      onlineDailyMultiHide();
      body.innerHTML = onlineChartPageHtml();
      syncOnlineRows(body);
      onlinePaintSheet();
      onlineChartTakeFocus(body);
      onlineRestoreBodyFocus(body);
      return;
    }
    /* 热门歌单子页：歌单详情由下方 playlistId 分支接管（优先级更高） */
    if (onlineState.plazaOpen && !onlineState.playlistId) {
      onlineDailyMultiHide();
      body.innerHTML = onlinePlazaPageHtml();
      syncOnlineRows(body);
      onlinePaintSheet();
      onlineSyncPlazaTop();
      onlinePlazaTakeFocus(body);
      onlineRestoreBodyFocus(body);
      return;
    }
    /* 推荐歌单子页：歌单详情同样由 playlistId 分支接管 */
    if (onlineState.recOpen && !onlineState.playlistId) {
      onlineDailyMultiHide();
      body.innerHTML = onlineRecPageHtml();
      syncOnlineRows(body);
      onlinePaintSheet();
      onlineSyncRecTop();
      onlineRecTakeFocus(body);
      onlineRestoreBodyFocus(body);
      return;
    }
    onlineDailyMultiHide();
    /* 手机 / 平板 / 桌面：发现页是心动模式整页沉浸单曲播放器 */
    if (onlineDiscoverPlayerActive()) {
      dvEnsureBindings();
      body.innerHTML = onlineDiscoverPlayerHtml();
      dvAttach(body);
      return;
    }
    if (onlineState.playlistId) {
      body.innerHTML = onlinePlaylistDetailHtml();
    } else {
      const nav = onlineState.navTab || 'recommend';
      if (nav === 'discover') body.innerHTML = onlineDiscoverPageHtml();
      else if (nav === 'charts') {
        body.innerHTML = onlineChartsPageHtml();
        const rail = body.querySelector('.rk-recs');
        const left = Number(onlineState.rankRailScroll) || 0;
        if (rail && left > 0) rail.scrollLeft = left;
      }
      else if (nav === 'artists') body.innerHTML = onlineArtistsPageHtml();
      else { body.innerHTML = onlineHomeHtml(); onlineLoadHeartHome(); onlineLoadDailyHome(); }
    }
    /* 没有本地音乐库时给一条常驻说明：为什么没有「精选」页签、怎么开通 */
    const notice = onlineNoMusicNoticeHtml();
    if (notice) {
      const holder = body.querySelector('[data-obody-inner]') || body;
      holder.insertAdjacentHTML('afterbegin', notice);
    }
    syncOnlineRows(body);
    onlinePaintSheet();
    onlineKickRecs();
  }

  function onlinePaintAll(forceBody) {
    onlineRenderAccount();
    onlineRenderBody(forceBody);
  }

  let onlineStatusSeq = 0;
  let onlineStatusInflight = null;
  async function onlineLoadStatus(force) {
    const now = Date.now();
    if (!force && onlineState.status && now - onlineState.statusAt < 30 * 1000) return onlineState.status;
    if (onlineStatusInflight) {
      if (!force) return onlineStatusInflight;
      /* 强制刷新（扫码成功 / 退出后）：等在途的那次结束再重新拉一遍，
         别把登录前发出的旧结果当成最新状态写回去；期间又有新请求就继续等 */
      try { await onlineStatusInflight; } catch (e) {}
      if (onlineStatusInflight) return onlineLoadStatus(force);
    }
    const my = ++onlineStatusSeq;
    onlineState.statusLoading = true;
    onlineRenderAccount();
    const p = (async function () {
      try {
        const st = await FM.online.status();
        if (my !== onlineStatusSeq) return onlineState.status;
        onlineState.status = st || { loggedIn: false, nickname: '', avatar: '', vipType: 0 };
        onlineState.statusAt = Date.now();
      } catch (e) {
        if (my !== onlineStatusSeq) return onlineState.status;
        if (!onlineState.status) {
          onlineState.status = { loggedIn: false, nickname: '', avatar: '', vipType: 0, error: (e && e.message) || '' };
        }
      } finally {
        if (my === onlineStatusSeq) {
          onlineState.statusLoading = false;
          onlineStatusInflight = null;
          onlineRenderAccount();
        }
      }
      return onlineState.status;
    })();
    onlineStatusInflight = p;
    return p;
  }

  async function onlineLoadHome(force) {
    if (onlineState.homeLoading) return;
    if (!force && onlineState.home && Date.now() - onlineState.homeAt < 60 * 1000) return;
    onlineState.homeLoading = true;
    onlineState.homeError = '';
    if (state.view === 'music' && onlineState.tab === 'discover' && !onlineState.playlistId && !onlineState.plazaOpen && !onlineState.recOpen && onlineState.navTab !== 'featured') onlineRenderBody(true);
    try {
      const H = await FM.online.home({ refresh: !!force });
      onlineState.home = H || { newsong: [], hotSongs: [], playlists: [], dailySongs: [], failed: [] };
      onlineState.homeAt = Date.now();
    } catch (e) {
      const msg = (e && e.message) || '网络异常';
      onlineState.homeError = msg;
      if (onlineState.home) toast('刷新推荐失败：' + msg, 'warn');
    } finally {
      onlineState.homeLoading = false;
      if (state.view === 'music' && onlineState.tab === 'discover' && !onlineState.playlistId && !onlineState.plazaOpen && !onlineState.recOpen && onlineState.navTab !== 'featured') onlineRenderBody(true);
    }
  }

  /* 首页每日推荐卡片：静默取今日推荐第 1 首补封面（与子页共用同一份列表与缓存）。
     未登录 / 无数据 / 接口失败都不打扰用户，卡片保持暖色插画兜底；
     子页已经拉到当天列表时直接用 onlineState.daily，不重复请求 */
  function onlineLoadDailyHome() {
    if (state.view !== 'music' || musicLocalTab() || onlineState.dailyOpen || onlineState.plazaOpen || onlineState.recOpen) return;
    if (onlineState.playlistId || (onlineState.navTab || 'recommend') !== 'recommend') return;
    if (onlineState.tab !== 'discover') return;
    if (Array.isArray(onlineState.daily) && onlineState.daily.length && onlineState.dailyDay === odBjtDay()) return;
    if (onlineState.dailyHomeLoading || onlineState.dailyLoading) return;
    if (Date.now() < (onlineState.dailyHomeRetryAt || 0)) return;
    onlineState.dailyHomeLoading = true;
    FM.online.daily({}).then(function (items) {
      onlineState.dailyHomeLoading = false;
      onlineState.dailyHomeRetryAt = 0;
      const list = Array.isArray(items) ? items : [];
      if (!list.length) return;
      onlineState.daily = list;
      onlineState.dailyAt = Date.now();
      onlineState.dailyDay = odBjtDay();
      onlinePaintDailyCard();
    }, function () {
      onlineState.dailyHomeLoading = false;
      /* 静默失败（未登录 / 网络抖动）只短暂退避 1 分钟，重绘时还能再试 */
      onlineState.dailyHomeRetryAt = Date.now() + 60 * 1000;
    });
  }
  function onlinePaintDailyCard() {
    const wrap = onlineRoot();
    const card = wrap && wrap.querySelector('.oh-hero [data-oh-tile="hero"]');
    if (!card) return;
    onlineSyncHeroCards();
    const cov = card.querySelector('.oh-hero-cover');
    if (!cov) return;
    const first = onlineDailyCoverFirst();
    const pic = first ? FM.online.picFor(first.pic || '', '400y400') : '';
    if (!pic) return;
    const cur = cov.querySelector('img');
    if (cur && cur.getAttribute('src') === pic) return;
    if (cur) cur.remove();
    /* 保留兜底 SVG 在图片下层：图片加载失败去掉 has-photo 后还能露出插画 */
    cov.insertAdjacentHTML('beforeend', '<img loading="lazy" decoding="async" src="' + esc(pic) + '" alt="">');
    cov.classList.add('has-photo');
  }
  /* 首页心动卡片：静默取当前批次第 1 首（后端会话缓存 10 分钟，与子页共用同一批）。
     未登录 / 无数据 / 接口失败都不打扰用户，卡片保持莓色渐变兜底；
     心动子页已经拉到列表时直接用 heartList，不再重复请求 */
  /* 心动模式内存状态复位（登录态变化 / 换账号时用） */
  function onlineResetHeartState() {
    onlineState.heartList = null;
    onlineState.heartAt = 0;
    onlineState.heartError = '';
    onlineState.heartLoading = false;
    onlineState.heartHome = null;
    onlineState.heartHomeAt = 0;
    onlineState.heartHomeLoading = false;
    onlineState.heartHomeRetryAt = 0;
    /* 发现播放器的复用批次 / 歌词也跟账号走：换号或退出时一起清 */
    onlineResetDiscoverPlayer();
  }
  /* 每日推荐内存状态复位（登录态变化 / 换账号时用）：首页大卡封面与子页列表一起清掉 */
  function onlineResetDailyState() {
    onlineState.daily = null;
    onlineState.dailyAt = 0;
    onlineState.dailyDay = '';
    onlineState.dailyError = '';
    onlineState.dailyLoading = false;
    onlineState.dailyHomeLoading = false;
    onlineState.dailyHomeRetryAt = 0;
  }
  function onlineLoadHeartHome() {
    if (state.view !== 'music' || musicLocalTab() || onlineState.dailyOpen || onlineState.plazaOpen || onlineState.recOpen || onlineState.tab !== 'discover') return;
    if (onlineState.playlistId || (onlineState.navTab || 'recommend') !== 'recommend') return;
    if (Array.isArray(onlineState.heartList) && onlineState.heartList.length) return;
    if (onlineState.heartHomeLoading) return;
    if (Date.now() < (onlineState.heartHomeRetryAt || 0)) return;
    if (Date.now() - (onlineState.heartHomeAt || 0) < OD_NEWSONG_FRESH_MS) return;
    onlineState.heartHomeLoading = true;
    FM.online.heart({}).then(function (items) {
      onlineState.heartHomeLoading = false;
      onlineState.heartHomeRetryAt = 0;
      const list = Array.isArray(items) ? items : [];
      if (!list.length) return;
      onlineState.heartHome = list;
      onlineState.heartHomeAt = Date.now();
      onlinePaintHeartCard();
    }, function () {
      onlineState.heartHomeLoading = false;
      /* 静默失败（未登录 / 网络抖动）只短暂退避 1 分钟，重绘时还能再试，不像成功那样锁 10 分钟 */
      onlineState.heartHomeRetryAt = Date.now() + 60 * 1000;
    });
  }
  function onlineHeartCoverFirst() {
    const list = (Array.isArray(onlineState.heartList) && onlineState.heartList.length)
      ? onlineState.heartList
      : ((Array.isArray(onlineState.heartHome) && onlineState.heartHome.length) ? onlineState.heartHome : []);
    return list[0] || null;
  }
  function onlinePaintHeartCard() {
    const wrap = onlineRoot();
    const card = wrap && wrap.querySelector('.oh-hero [data-oh-tile="heart"]');
    if (!card) return;
    const cov = card.querySelector('.hm-card-cover');
    if (!cov) return;
    const first = onlineHeartCoverFirst();
    const pic = first ? FM.online.picFor(first.pic || '', '400y400') : '';
    if (!pic) return;
    const cur = cov.querySelector('img');
    if (cur && cur.getAttribute('src') === pic) return;
    if (cur) cur.remove();
    /* 保留兜底 SVG 在图片下层：图片加载失败去掉 has-photo 后还能露出插画 */
    cov.insertAdjacentHTML('beforeend', '<img loading="lazy" decoding="async" src="' + esc(pic) + '" alt="">');
    cov.classList.add('has-photo');
  }
  /* 心动播放态同步：首页心动 / 每日推荐两张卡片的播放暂停图标 + 子页「心动播放中 / 全部播放」按钮 */
  function onlineSyncHeroCards() {
    const wrap = onlineRoot();
    if (!wrap) return;
    const on = onlineHeartPlaying();
    const card = wrap.querySelector('.oh-hero [data-oh-card="heart"]');
    if (card) {
      if (card.classList.contains('is-playing') !== on) {
        card.classList.toggle('is-playing', on);
        const play = card.querySelector('[data-oh-hero-play="heart"]');
        if (play) play.innerHTML = icon(on ? 'pause' : 'play');
      }
      const play = card.querySelector('[data-oh-hero-play="heart"]');
      if (play) {
        play.setAttribute('aria-pressed', on ? 'true' : 'false');
        play.setAttribute('aria-label', on ? '暂停心动模式' : (onlineHeartPaused() ? '继续播放心动模式' : '播放心动模式'));
      }
    }
    const dcard = wrap.querySelector('.oh-hero [data-oh-card="hero"]');
    if (dcard) {
      const don = onlineDailyPlaying();
      if (dcard.classList.contains('is-playing') !== don) {
        dcard.classList.toggle('is-playing', don);
        const play = dcard.querySelector('[data-oh-hero-play="daily"]');
        if (play) play.innerHTML = icon(don ? 'pause' : 'play');
      }
      const play = dcard.querySelector('[data-oh-hero-play="daily"]');
      if (play) {
        play.setAttribute('aria-pressed', don ? 'true' : 'false');
        play.setAttribute('aria-label', don ? '暂停今日推荐' : '播放今日推荐');
      }
    }
    if (onlineState.dailyOpen && onlineSubIsHeart()) {
      const btn = wrap.querySelector('.od-playall');
      if (btn && !btn.disabled) {
        const count = onlineSubItems().length;
        const paused = onlineHeartPaused();
        btn.classList.toggle('is-heart-play', on);
        btn.setAttribute('aria-label', (on ? '暂停心动模式' : (paused ? '继续播放心动模式' : '全部播放')) + (count ? ' ' + count + ' 首' : ''));
        const pa = btn.querySelector('.od-pa-btn');
        if (pa) pa.innerHTML = icon(on ? 'pause' : 'play');
        const txt = btn.querySelector('.od-pa-txt b');
        if (txt) txt.textContent = on ? '心动播放中' : (paused ? '继续播放' : '全部播放');
      }
    }
  }

  async function onlineLoadPlaylist(pid, force) {
    const id = String(pid || '');
    if (!id) return;
    if (onlineState.playlistLoading && onlineState.playlistId === id && !force) return;
    onlineState.playlistId = id;
    onlineState.playlistLoading = true;
    onlineState.playlistError = '';
    if (!force) onlineState.playlist = null;
    const seq = ++onlineState.playlistSeq;
    if (state.view === 'music' && onlineState.tab === 'discover' && onlineState.navTab !== 'featured') onlineRenderBody(true);
    if (refs.view) refs.view.scrollTop = 0;
    try {
      const pl = await FM.online.playlist(id);
      if (seq !== onlineState.playlistSeq) return;
      onlineState.playlist = pl;
    } catch (e) {
      if (seq !== onlineState.playlistSeq) return;
      onlineState.playlistError = (e && e.message) || '网络异常';
    } finally {
      if (seq === onlineState.playlistSeq) {
        onlineState.playlistLoading = false;
        if (state.view === 'music' && onlineState.tab === 'discover' && onlineState.navTab !== 'featured' && onlineState.playlistId === id) {
          onlineRenderBody(true);
        }
      }
    }
  }

  function onlineClearSearchState() {
    onlineState.searchQ = '';
    onlineState.searchItems = [];
    onlineState.searchTotal = 0;
    onlineState.searchError = '';
    onlineState.searchLoading = false;
    onlineState.searchRes = OS_EMPTY_RES();
    onlineState.searchPlay = [];
    onlineState.searchPlayArtists = [];
    onlineState.searchPlayAlbums = [];
    onlineState.songSheetId = '';
  }
  /* 新关键词：筛选 / 排序 / 标签回到默认；同一关键词重试保留用户当前选择。
     边打边搜（keepTab）时保留当前所在分类，别把正在看歌手/专辑的人弹回歌曲 */
  function onlineResetSearchView(opts) {
    if (!(opts && opts.keepTab)) onlineState.searchTab = 'songs';
    onlineState.searchSort = { songs: 'hot', artists: 'hot', albums: 'hot' };
    onlineState.songSheetId = '';
  }

  async function onlineDoSearch(q, opts) {
    const o = opts || {};
    const kw = String(q || '').trim();
    if (onlineState.searchTimer) { clearTimeout(onlineState.searchTimer); onlineState.searchTimer = 0; }
    onlineState.searchInput = kw;
    /* 防抖触发的实时搜索不回写输入框：否则用户刚敲的空格会被 trim 掉，没法输入「歌手 歌名」 */
    if (!o.typing) {
      const inp = refs.view && refs.view.querySelector('.online-view [data-ol-search-input]');
      if (inp && inp.value !== kw) inp.value = kw;
    }
    if (o.history) { onlineCloseSuggest(); onlineState.suggestIndex = -1; }
    if (!kw) {
      onlineClearSearchState();
      onlineState.searchSeq++;
      onlineState.suggestItems = [];
      onlineState.suggestOpen = false;
      onlineState.suggestQ = '';
      onlineState.suggestIndex = -1;
      onlineResetSearchView();
      onlinePaintResults();
      return;
    }
    if (o.history) FM.online.pushHistory(kw);
    const prevQ = onlineState.searchQ;
    const changed = kw !== prevQ;
    const seq = ++onlineState.searchSeq;
    onlineState.searchQ = kw;
    onlineState.searchLoading = true;
    onlineState.searchError = '';
    if (changed) onlineResetSearchView({ keepTab: !!o.typing });
    /* 边打边搜时保留上一批结果，等新结果回来再替换，避免每敲一个字整页闪成骨架 */
    const hadOld = !!(osSearchRes('songs').items.length || osSearchRes('artists').items.length || osSearchRes('albums').items.length);
    if (!(o.typing && changed && hadOld)) {
      onlineState.searchRes = OS_EMPTY_RES();
      onlineState.searchItems = [];
      onlineState.searchTotal = 0;
      onlineState.searchPlay = [];
    }
    onlinePaintResults();

    function settle(p) {
      return p.then(function (r) { return { ok: true, r: r || {} }; }, function (e) { return { ok: false, e: e }; });
    }
    const [rs, ra, rb] = await Promise.all([
      settle(FM.online.search(kw, { page: 1, limit: 50, type: 'song' })),
      settle(FM.online.search(kw, { page: 1, limit: 12, type: 'artist' })),
      settle(FM.online.search(kw, { page: 1, limit: 24, type: 'album' }))
    ]);
    if (seq !== onlineState.searchSeq) return;
    let errors = 0;
    function pack(res) {
      if (!res.ok) {
        errors++;
        return { items: [], total: 0, error: (res.e && res.e.message) || '网络异常' };
      }
      const items = (res.r && res.r.items) || [];
      return { items: items, total: Number(res.r && res.r.total) || items.length, error: '' };
    }
    const songs = pack(rs), artists = pack(ra), albums = pack(rb);
    if (errors >= 3) {
      const msg = (rs.e && rs.e.message) || (ra.e && ra.e.message) || (rb.e && rb.e.message) || '网络异常';
      onlineClearSearchState();
      onlineState.searchQ = kw;
      onlineState.searchError = msg;
    } else {
      onlineState.searchRes = { songs: songs, artists: artists, albums: albums };
      onlineState.searchItems = songs.items;
      onlineState.searchTotal = songs.total;
    }
    onlineState.searchLoading = false;
    if (state.view === 'music' && onlineState.tab === 'search') onlinePaintResults();
  }

  function onlineScheduleSearch() {
    if (onlineState.searchTimer) { clearTimeout(onlineState.searchTimer); onlineState.searchTimer = 0; }
    const kw = String(onlineState.searchInput || '').trim();
    if (!kw) {
      onlineClearSearchState();
      onlineResetSearchView();
      onlineState.searchSeq++;
      onlinePaintResults();
      return;
    }
    onlineState.searchTimer = setTimeout(function () {
      onlineState.searchTimer = 0;
      onlineDoSearch(onlineState.searchInput, { history: false, typing: true });
    }, 400);
  }

  function playOnlineItems(items, idx) {
    const list = (items || []).map(function (it) { return FM.online.buildTrack(it); }).filter(function (t) { return t.mid; });
    if (!list.length) return;
    const i = Math.max(0, Math.min(list.length - 1, Number(idx) || 0));
    const want = list[i];
    /* 只有「当前曲目 + 音频确实挂的是这首歌的直链（且没出错）」才当暂停/继续切换；
       上一次取链失败时 media.src 可能还是上一首的地址，不能误判成同曲在播 */
    const cur = P.current;
    const curUrl = (cur && (cur.directUrl || (cur.urls && cur.urls[0]))) || '';
    const same = !!(cur && cur.music && want.mid && cur.mid === want.mid && P.media && P.media.src &&
      curUrl && P.media.src === curUrl && !P.media.error);
    if (same) { P.toggle(); return; }
    try { FM.online.pushRecent(want); } catch (e) {}
    const R = onlineState.recs;
    if (R && String(want.mid || '') !== String(R.seedId || '')) { R.stale = true; onlineKickRecs(); }
    P.setQueue(list, i, { autoplay: true });
    if (isPhone()) openSheet();
    syncOnlineRows(refs.view || document);
  }

  /* 歌手卡「播放热门」/ 专辑卡「播放专辑」：按需拉一次曲目再进队列 */
  async function onlinePlayArtist(id, name) {
    if (!id) return;
    try {
      const r = await FM.online.artistSongs(id, { limit: 10 });
      const list = (r && r.items) || (Array.isArray(r) ? r : []);
      if (!list.length) { toast('「' + (name || '这位歌手') + '」暂无可播放的热门歌曲', 'warn'); return; }
      playOnlineItems(list, 0);
    } catch (e) {
      toast('加载歌手歌曲失败：' + ((e && e.message) || '网络异常'), 'warn');
    }
  }
  async function onlinePlayAlbum(id) {
    if (!id) return;
    try {
      const r = await FM.online.albumTracks(id);
      const tracks = (r && r.tracks) || [];
      if (!tracks.length) { toast('这张专辑暂无可播放的歌曲', 'warn'); return; }
      playOnlineItems(tracks, 0);
    } catch (e) {
      toast('加载专辑曲目失败：' + ((e && e.message) || '网络异常'), 'warn');
    }
  }

  /* 在线 / 本地搜索结果行高亮：只在各自行内按 id 同步，不碰本地库行 */
  function syncOnlineRows(root) {
    const host = root || document;
    if (!host || !host.querySelectorAll) return;
    const cur = P.current;
    const rows = U.$$('[data-ol-row]', host);
    rows.forEach(function (row) {
      const on = !!(cur && cur.music && row.dataset.olId === cur.id);
      row.classList.toggle('playing', on);
      row.classList.toggle('paused', on && !P.playing);
      const trial = row.querySelector('.ol-trial');
      if (trial) trial.hidden = !(on && cur && cur.trial);
      const pbtn = row.querySelector('[data-os-play]');
      if (pbtn) {
        const isPlaying = on && P.playing;
        pbtn.innerHTML = icon(isPlaying ? 'pause' : 'play');
        const tname = (row.querySelector('.os-song-title') || {}).textContent || '';
        pbtn.setAttribute('aria-label', (isPlaying ? '暂停试听' : '播放试听') + '：' + tname);
        pbtn.title = isPlaying ? '暂停试听' : '播放试听';
      }
      if (on) row.setAttribute('aria-current', 'true'); else row.removeAttribute('aria-current');
    });
    /* 新版搜索页操作表挂载在 body 的 portal 里，不在 host 子树内，需要单独同步播放按钮 */
    const sheetPlay = document.querySelector('#osSheetRoot [data-os-sheet-act="play"]');
    if (sheetPlay) {
      const sid = onlineState.songSheetId || '';
      const on = !!(cur && cur.music && cur.mid && String(cur.mid) === sid);
      const isPlaying = on && P.playing;
      const label = isPlaying ? '暂停试听' : '播放试听';
      sheetPlay.innerHTML = icon(isPlaying ? 'pause' : 'play') + '<span>' + label + '</span>';
      sheetPlay.setAttribute('aria-label', label);
    }
    /* 本地音乐搜索结果行：跨库结果按 id 会撞车，带 data-lib 的行不标播放态 */
    U.$$('[data-mres-track]', host).forEach(function (row) {
      const on = !!(!row.dataset.lib && cur && !cur.music && !cur.radio && row.dataset.mresTrack === cur.id);
      row.classList.toggle('playing', on);
      row.classList.toggle('paused', on && !P.playing);
      if (on) row.setAttribute('aria-current', 'true'); else row.removeAttribute('aria-current');
    });
    /* 在线首页新版行 / 曲目卡 / 榜单行：封面均衡器 + 播放中状态 */
    U.$$('[data-oh-track]', host).forEach(function (row) {
      const on = !!(cur && cur.music && row.dataset.olId === cur.id);
      row.classList.toggle('playing', on);
      row.classList.toggle('paused', on && !P.playing);
      if (on) row.setAttribute('aria-current', 'true'); else row.removeAttribute('aria-current');
    });
    /* 歌手详情的热门歌曲行 */
    U.$$('[data-oa-track]', host).forEach(function (row) {
      const on = !!(cur && cur.music && row.dataset.olId === cur.id);
      row.classList.toggle('playing', on);
      row.classList.toggle('paused', on && !P.playing);
      if (on) row.setAttribute('aria-current', 'true'); else row.removeAttribute('aria-current');
    });
    /* 每日推荐行：lead 位切均衡器 / 已入队勾选，试听标签仅在当前播放且接口判定试听时露出 */
    const qids = new Set((P.queue || []).map(function (x) { return x.id; }));
    const wantId = onlineState.dailyWantId || '';
    U.$$('[data-od-track]', host).forEach(function (row) {
      const curOn = !!(cur && cur.music && row.dataset.olId === cur.id);
      /* 刚点中、还在取源的曲目先顶上来高亮（旧播放行让位），track / error 事件回来再按真实状态刷 */
      const wantOn = !!wantId && row.dataset.olId === wantId;
      const on = wantOn || (!wantId && curOn);
      row.classList.toggle('playing', on);
      row.classList.toggle('paused', on && (wantOn || !P.playing));
      const trial = row.querySelector('[data-od-trial]');
      if (trial) trial.hidden = !(curOn && cur && cur.trial);
      if (on) row.setAttribute('aria-current', 'true'); else row.removeAttribute('aria-current');
      const addBtn = row.querySelector('[data-od-add]');
      if (addBtn) {
        const added = qids.has(row.dataset.olId);
        if (addBtn.classList.contains('on') !== added) {
          addBtn.classList.toggle('on', added);
          addBtn.setAttribute('aria-pressed', added ? 'true' : 'false');
          addBtn.setAttribute('aria-label', added ? '已在播放队列' : '加入播放队列');
          addBtn.title = added ? '已在播放队列' : '加入播放队列';
          addBtn.innerHTML = odLeadInner(added);
        }
      }
    });
    onlineSyncHeroCards();
  }

  /* 登录态变化后（扫码成功 / 退出）：重绘账号并让发现页按新会话重新拉推荐 */
  function onlineReloadAfterAuthChange() {
    if (state.view !== 'music') return;
    if (musicLocalTab()) { onlineRenderAccount(); return; }
    /* 网易云账号换了：每日推荐与心动模式都跟着账号走，清掉内存里的旧列表/错误，页面开着就重新拉；
       新歌速递是公共新歌榜，不跟账号走，只重绘账号区 */
    /* 旧账号的心动队列还在播的话摘掉续播钩子：否则旧队列尾巴会把新账号批次续进去 */
    if (P.heartSession) { try { P.clearHeartTail(); } catch (e) {} }
    if (onlineState.dailyOpen) {
      if (onlineState.subKind === 'newsong') {
        onlineRenderAccount();
        return;
      }
      if (onlineState.subKind === 'heart') {
        onlineResetHeartState();
        onlineResetDailyState();
        onlineState.dailySel = false;
        onlineState.dailyPicked = {};
        onlineState.dailyWantId = '';
        onlineState.dailyWantOpen = false;
        onlineDailyMultiHide();
        onlineState.dailyAutoPlay = true;   /* 换账号后重拉成功：从新账号第 1 批起播 */
        onlineRenderAccount();
        onlineLoadDaily(false);
        return;
      }
      onlineResetHeartState();
      onlineResetDailyState();
      onlineState.dailySel = false;
      onlineState.dailyPicked = {};
      onlineState.dailyWantId = '';
      onlineState.dailyWantOpen = false;
      onlineDailyMultiHide();
      onlineRenderAccount();
      onlineLoadDaily(false);
      return;
    }
    onlineResetHeartState();
    onlineResetDailyState();
    onlineState.artistFollow = { ids: {}, at: 0, loading: false, busy: {}, seq: 0, error: '' };
    /* 热门歌单：宝藏歌单跟账号走，清掉旧总览和分类结果；页面开着就原地重拉 */
    onlineState.plaza = null;
    onlineState.plazaAt = 0;
    onlineState.plazaError = '';
    onlineState.plazaLoading = false;
    onlineState.plazaSeq++;
    onlineState.plazaCatItems = null;
    onlineState.plazaCatError = '';
    onlineState.plazaCatLoading = false;
    onlineState.plazaCatSeq++;
    if (onlineState.plazaOpen) {
      if (onlineState.plazaCat) onlinePlazaClearCat();
      onlineRenderAccount();
      onlineLoadPlaza(false);
      return;
    }
    if (oaPageVisible()) onlineLoadArtistFollows({ force: true });
    onlinePaintAll(false);
    if (onlineState.tab === 'discover' && !onlineState.playlistId && !onlineState.home && !onlineState.homeLoading) {
      onlineLoadHome(false);
    }
  }

  function openOnlineQr() {
    let stopped = false;
    let timer = 0;
    let seq = 0;
    let key = '';
    let done = false;
    let fails = 0;
    const body = U.el('div', { class: 'ol-qr' });
    body.innerHTML =
      '<div class="ol-qr-box" data-oqr-box><i class="ol-spin" aria-hidden="true"></i></div>' +
      '<div class="ol-qr-tip">打开网易云音乐 App，扫一扫登录</div>' +
      '<div class="ol-qr-status" data-oqr-status>正在获取二维码…</div>' +
      '<button type="button" class="btn ol-qr-refresh" data-oqr-refresh hidden>刷新二维码</button>';
    let m = null;
    function stop() {
      stopped = true;
      if (timer) { clearTimeout(timer); timer = 0; }
    }
    function setStatus(text, kind) {
      const el = body.querySelector('[data-oqr-status]');
      if (!el) return;
      el.textContent = text;
      el.className = 'ol-qr-status' + (kind ? ' ' + kind : '');
    }
    function setRefresh(on) {
      const b = body.querySelector('[data-oqr-refresh]');
      if (b) b.hidden = !on;
    }
    function schedule(my) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(function () { timer = 0; poll(my); }, 2000);
    }
    async function poll(my) {
      if (stopped || done || my !== seq || !key) return;
      try {
        const r = await FM.online.qrCheck(key);
        if (stopped || done || my !== seq) return;
        const code = Number(r && r.code);
        if (code === 803) {
          done = true;
          stop();
          setStatus('登录成功', 'ok');
          const nick = (r && r.nickname) || '';
          const av = (r && r.avatar) || '';
          onlineState.status = { loggedIn: true, nickname: nick, avatar: av, vipType: Number(r && r.vipType) || 0 };
          onlineState.statusAt = Date.now();
          onlineState.home = null;
          onlineState.homeAt = 0;
          if (m && m.mask.isConnected) m.close();
          toast('已登录' + (nick ? '：' + nick : '网易云'));
          onlineLoadStatus(true).then(function () {
            onlineReloadAfterAuthChange();
            /* 803 没带回头像（或刚登录时上游资料还没同步）时补拉一次，别让顶栏一直停在默认图标 */
            if (onlineState.status && onlineState.status.loggedIn && !onlineState.status.avatar) {
              setTimeout(function () {
                if (!onlineState.status || !onlineState.status.loggedIn || onlineState.status.avatar) return;
                onlineLoadStatus(true).then(onlineReloadAfterAuthChange);
              }, 1500);
            }
          });
          return;
        }
        if (code === 800) {
          key = '';
          setStatus((r && r.message) || '二维码已过期，请点击刷新', 'err');
          setRefresh(true);
          return;
        }
        /* 非 801/802 的异常码别再按 2 秒无限轮询：停下来让用户刷新 */
        if (code !== 801 && code !== 802) {
          key = '';
          setStatus((r && r.message) || '二维码状态异常，请点击刷新', 'err');
          setRefresh(true);
          return;
        }
        fails = 0;
        setStatus((r && r.message) || (code === 802 ? '已扫码，请在手机上确认' : '等待扫码'), code === 802 ? 'scanned' : '');
        schedule(my);
      } catch (e) {
        if (stopped || done || my !== seq) return;
        fails++;
        /* 连续失败 3 次就停：别在服务不可用时无限轮询 */
        if (fails >= 3) {
          key = '';
          setStatus((e && e.message) || '查询登录状态失败，请点击刷新二维码', 'err');
          setRefresh(true);
          return;
        }
        setStatus((e && e.message) || '查询登录状态失败', 'err');
        schedule(my);
      }
    }
    async function create() {
      const my = ++seq;
      key = '';
      done = false;
      fails = 0;
      setRefresh(false);
      setStatus('正在获取二维码…', '');
      const box = body.querySelector('[data-oqr-box]');
      if (box) box.innerHTML = '<i class="ol-spin" aria-hidden="true"></i>';
      try {
        const r = await FM.online.qrCreate();
        if (stopped || my !== seq) return;
        if (!r || !r.key) throw new Error('获取网易云登录二维码失败');
        key = String(r.key);
        if (box) box.innerHTML = r.svg || '';
        setStatus('等待扫码', '');
        schedule(my);
      } catch (e) {
        if (stopped || my !== seq) return;
        setStatus((e && e.message) || '获取二维码失败', 'err');
        setRefresh(true);
      }
    }
    body.addEventListener('click', function (e) {
      if (e.target.closest('[data-oqr-refresh]')) create();
    });
    m = openModal({
      title: '登录网易云音乐',
      cls: 'ol-qr-modal',
      body: body,
      actions: [{ label: '关闭', cls: 'btn-ghost' }],
      onClose: stop
    });
    create();
  }

  function openOnlineLogout() {
    confirmModal({
      title: '网易云账号',
      message: '确定要退出网易云登录吗？',
      icon: 'logout',
      danger: true,
      okText: '退出',
      cancelText: '取消'
    }).then(function (ok) {
      if (!ok) return;
      FM.online.logout().then(function () {
        toast('已退出网易云登录');
        onlineState.status = { loggedIn: false, nickname: '', avatar: '', vipType: 0 };
        onlineState.statusAt = Date.now();
        onlineState.home = null;
        onlineState.homeAt = 0;
        onlineReloadAfterAuthChange();
      }).catch(function (e) {
        toast((e && e.message) || '退出失败，请稍后重试', 'warn');
      });
    });
  }

  function openOnlineSettings() {
    const body = U.el('div', { class: 'ol-settings' });
    let m = null;
    function paint() {
      const st = onlineState.status;
      const admin = onlineCanManage();
      let acct = '';
      if (!st) {
        acct = '<div class="ol-set-acct"><span class="ol-set-av">' + icon('music') + '</span>' +
          '<div class="ol-set-acct-txt"><b>' + (onlineState.statusLoading ? '正在读取账号…' : '未登录网易云') + '</b></div></div>';
      } else if (st.loggedIn) {
        const avUrl = FM.online && FM.online.picFor ? FM.online.picFor(st.avatar || '', '120y120') : (st.avatar || '');
        const av = avUrl ? '<img src="' + esc(avUrl) + '" alt="" referrerpolicy="no-referrer">' : icon('netease');
        acct = '<div class="ol-set-acct"><span class="ol-set-av' + (avUrl ? ' has-photo' : '') + '">' + av + '</span>' +
          '<div class="ol-set-acct-txt"><b>' + esc(st.nickname || '网易云用户') + '</b>' +
          '<small>' + (Number(st.vipType) > 0 ? '黑胶会员' : '已登录网易云') + (admin ? '' : ' · 由管理员维护') + '</small></div>' +
          (admin ? '<button type="button" class="btn ol-btn-danger" data-ol-logout="1">退出登录</button>' : '') +
          '</div>';
      } else {
        acct = '<div class="ol-set-acct"><span class="ol-set-av">' + icon('music') + '</span>' +
          '<div class="ol-set-acct-txt"><b>未登录网易云</b>' +
          '<small>' + (admin ? '扫码登录后全站用户可听 VIP / 更高音质曲目' : '需管理员登录网易云') + '</small></div>' +
          (admin ? '<button type="button" class="btn btn-primary ol-btn-login" data-ol-qr="1">扫码登录</button>' : '') +
          '</div>';
      }
      const cur = FM.online.quality();
      const radios = FM.online.QUALITIES.map(function (q) {
        const on = q.key === cur;
        return '<button type="button" class="ol-q-row' + (on ? ' on' : '') + '" data-ol-quality="' + q.key + '" role="radio" aria-checked="' + (on ? 'true' : 'false') + '">' +
          '<span class="ol-q-txt"><b>' + esc(q.label) + '</b><small>' + esc(q.sub) + '</small></span>' +
          '<span class="ol-radio" aria-hidden="true">' + (on ? '<i></i>' : '') + '</span>' +
        '</button>';
      }).join('');
      body.innerHTML =
        '<section class="ol-set-sec"><h4>网易云账号</h4>' + acct + '</section>' +
        '<section class="ol-set-sec"><h4>播放音质</h4>' +
          '<div class="ol-q-list" role="radiogroup" aria-label="播放音质">' + radios + '</div>' +
          '<p class="ol-set-note">高音质需登录网易云账号，部分歌曲可能因版权或会员限制而降级</p></section>' +
        '<section class="ol-set-sec"><h4>说明</h4>' +
          '<p class="ol-set-note">全站共用一个网易云登录会话，Cookie 只保存在服务端；非官方接口可能随时变化。</p></section>';
      const img = body.querySelector('.ol-set-av img');
      if (img) {
        const fallback = function () {
          const av = img.closest('.ol-set-av');
          if (!av) return;
          av.classList.remove('has-photo');
          av.innerHTML = icon('netease');
        };
        img.addEventListener('error', fallback);
        if (img.complete && img.naturalWidth === 0) fallback();
      }
    }
    body.addEventListener('click', function (e) {
      const qbtn = e.target.closest('[data-ol-quality]');
      if (qbtn) {
        const key = FM.online.setQuality(qbtn.dataset.olQuality);
        paint();
        const q = FM.online.QUALITIES.filter(function (x) { return x.key === key; })[0];
        toast('播放音质：' + (q ? q.label : key));
        return;
      }
      if (e.target.closest('[data-ol-qr]')) {
        if (m && m.mask.isConnected) m.close();
        openOnlineQr();
        return;
      }
      if (e.target.closest('[data-ol-logout]')) {
        if (m && m.mask.isConnected) m.close();
        openOnlineLogout();
      }
    });
    m = openModal({ title: '在线音乐设置', cls: 'ol-settings-modal', body: body, actions: [{ label: '完成', cls: 'btn-primary' }] });
    onlineLoadStatus(false).then(function () { if (body.isConnected) paint(); });
    paint();
  }

  function viewOnlineMusic() {
    /* 首次进入按 music.mode 恢复上次来源：旧版本默认 local（本地音乐页），对应现在的「精选」页签 */
    if (!onlineState.navTabReady) {
      onlineState.navTabReady = true;
      onlineState.navTab = FM.channelNav.musicTabOfMode(FM.store.read('music.mode', 'local'));
    }
    /* 没有本地音乐库的账号没有「精选」页签：别把人落在一个不存在的页签上
       （权限是共享出来的，可能这次进来才拿到，也可能刚被收回，所以每次进频道都查一次） */
    if (onlineState.navTab === 'featured' && !musicLibAvailable()) {
      onlineState.navTab = 'recommend';
      saveMusicSource('recommend');
      toast('暂无本地音乐库权限，请联系管理员', 'warn');
    }
    const wrap = U.el('div', { class: 'online-view' });
    onlineState.wrap = wrap;
    wrap.innerHTML =
      onlineHeadHtml(musicHeaderSearching()) +
      '<div class="online-body" data-obody></div>';
    if (onlineState.dailyOpen) wrap.classList.add(onlineState.subKind === 'newsong' ? 'is-ns' : (onlineState.subKind === 'heart' ? 'is-heart' : 'is-daily'));
    if (onlineState.artistOpen) wrap.classList.add('is-artist');
    if (onlineState.chartOpen) wrap.classList.add('is-chart');
    if (onlineState.plazaOpen) wrap.classList.add('is-plaza');
    if (onlineState.recOpen) wrap.classList.add('is-rec');
    if (onlineDiscoverPlayerActive()) wrap.classList.add('is-discover-player');

    /* 封面图加载失败：error 不冒泡，用捕获阶段统一去掉 .has-photo，露出渐变 + 首字兜底 */
    wrap.addEventListener('error', function (e) {
      const img = e.target;
      if (!img || img.tagName !== 'IMG') return;
      const cov = img.closest && img.closest('.oh-cover.has-photo, .os-cover.has-photo, .ml-cov.has-photo, .ml-album-res-cover.has-photo, .ol-cover.has-photo, .hm-card-cover.has-photo, .oh-hero-cover.has-photo, .ps-cov-img.has-photo');
      if (cov) cov.classList.remove('has-photo');
    }, true);

    wrap.addEventListener('click', function (e) {
      if (e.target.closest('[data-ol-cancel]')) { onlineBack(); return; }
      /* ── 歌手页 / 歌手详情页 ── */
      const oaRetry = e.target.closest('[data-oa-retry]');
      if (oaRetry) {
        onlineState.odFocusSel = '[data-oa-retry]';
        if (oaRetry.dataset.oaRetry === 'list') onlineLoadArtistList({ force: true });
        else onlineLoadArtistDetail({ force: true });
        return;
      }
      if (e.target.closest('[data-oa-more-list]')) { onlineLoadArtistList({ append: true }); return; }
      if (e.target.closest('[data-oa-back]')) { onlineCloseArtist(); return; }
      if (e.target.closest('[data-oa-search]')) {
        oaSearchArtist(onlineState.artistId ? ((onlineState.artist && onlineState.artist.name) || '') : '');
        return;
      }
      const oaMore = e.target.closest('[data-oa-more]');
      if (oaMore) { oaArtistMenu(oaMore); return; }
      if (e.target.closest('[data-oa-fav]')) {
        onlineState.artistFav = !onlineState.artistFav;
        if (onlineState.artistFav && !FM.online.likedArtists().length) toast('还没有收藏的歌手，先关注喜欢的歌手吧');
        onlineRenderBody(true);
        odSetScroll(0);
        return;
      }
      const oaArea = e.target.closest('[data-oa-area]');
      if (oaArea) {
        onlineState.artistFilter.area = Number(oaArea.dataset.oaArea);
        onlineLoadArtistList({ resetScroll: true, force: true });
        return;
      }
      const oaType = e.target.closest('[data-oa-type]');
      if (oaType) {
        onlineState.artistFilter.type = Number(oaType.dataset.oaType);
        onlineLoadArtistList({ resetScroll: true, force: true });
        return;
      }
      const oaFollowList = e.target.closest('[data-oa-follow-list]');
      if (oaFollowList) { oaToggleFollow(oaFollowList.dataset.oaFollowList, oaFollowList.dataset.oaName || ''); return; }
      const oaOpenBtn = e.target.closest('[data-oa-open]');
      if (oaOpenBtn) { onlineOpenArtistDetail(oaOpenBtn.dataset.oaOpen); return; }
      const oaTab = e.target.closest('[data-oa-tab]');
      if (oaTab) {
        const t = oaTab.dataset.oaTab === 'album' ? 'album' : 'music';
        if (onlineState.artistTab !== t) { onlineState.artistTab = t; oaRenderKeepScroll(); }
        return;
      }
      if (e.target.closest('[data-oa-follow]')) {
        const a = onlineState.artist || {};
        if (a.id) oaToggleFollow(a.id, a.name || '');
        return;
      }
      if (e.target.closest('[data-oa-playhot]')) {
        const st = onlineState.artistDetailState;
        if (st.hot.length) playOnlineItems(st.hot, 0);
        return;
      }
      const oaPlaySong = e.target.closest('[data-oa-playsong]');
      if (oaPlaySong) {
        const st = onlineState.artistDetailState;
        playOnlineItems(st.hot, Number(oaPlaySong.dataset.oaPlaysong) || 0);
        return;
      }
      const oaLikeBtn = e.target.closest('[data-oa-like]');
      if (oaLikeBtn) {
        const id = oaLikeBtn.dataset.oaLike;
        const it = (onlineState.artistDetailState.hot || []).filter(function (x) { return String(x.id) === String(id); })[0] || { id: id };
        const on = FM.online.toggleLike(it);
        oaRenderKeepScroll();
        toast(on ? '已收藏' : '已取消收藏');
        return;
      }
      const oaMoreSong = e.target.closest('[data-oa-more-song]');
      if (oaMoreSong) { oaSongMenu(oaMoreSong, Number(oaMoreSong.dataset.oaMoreSong) || 0); return; }
      const oaKindBtn = e.target.closest('[data-oa-kind]');
      if (oaKindBtn) { onlineState.artistDetailState.albumKind = oaKindBtn.dataset.oaKind || 'all'; oaRenderKeepScroll(); return; }
      if (e.target.closest('[data-oa-sort]')) {
        const st = onlineState.artistDetailState;
        st.albumSort = st.albumSort === 'time' ? 'name' : 'time';
        oaRenderKeepScroll();
        return;
      }
      const oaAlbumBtn = e.target.closest('[data-oa-album]');
      if (oaAlbumBtn) { onlinePlayAlbum(oaAlbumBtn.dataset.oaAlbum); return; }

      /* ── 推荐歌单子页：返回 / 换一批 ── */
      if (e.target.closest('[data-rl-back]')) { onlineCloseRecList(); return; }
      if (e.target.closest('[data-rl-refresh]')) { onlineLoadDiscover(true); return; }

      /* ── 热门歌单子页：返回 / 刷新 / 分类 / 加载更多 / 重试 ── */
      if (e.target.closest('[data-ps-back]')) {
        if (onlineState.plazaCat) onlinePlazaBackCat();
        else onlineClosePlaza();
        return;
      }
      if (e.target.closest('[data-ps-refresh]')) {
        if (onlineState.plazaCat) onlineLoadPlazaCat(false, true);
        else onlineLoadPlaza(true);
        return;
      }
      const psTab = e.target.closest('[data-ps-tab]');
      if (psTab) { onlinePlazaSetTab(psTab.dataset.psTab || ''); return; }
      const psCat = e.target.closest('[data-ps-cat]');
      if (psCat) { onlineOpenPlazaCat(psCat.dataset.psCat || ''); return; }
      if (e.target.closest('[data-ps-cat-more]')) { onlineLoadPlazaCat(true); return; }
      const psRetry = e.target.closest('[data-ps-retry]');
      if (psRetry) {
        if (psRetry.dataset.psRetry === 'cat') onlineLoadPlazaCat(false, true);
        else onlineLoadPlaza(true);
        return;
      }

      /* ── 排行榜：榜单详情子页 / 曲风展开 / 批量操作 ── */
      if (e.target.closest('[data-cd-back]')) { onlineCloseChart(); return; }
      const rkOpen = e.target.closest('[data-rk-open]');
      if (rkOpen) {
        const v = String(rkOpen.dataset.rkOpen || '');
        const cut = v.indexOf(':');
        if (cut > 0) onlineOpenChart(v.slice(0, cut), v.slice(cut + 1));
        return;
      }
      if (e.target.closest('[data-rk-more]')) {
        onlineState.rankingsMore = !onlineState.rankingsMore;
        onlineState.odFocusSel = '[data-rk-more]';
        onlineRenderBodyKeepScroll(true);
        const moreBtn = wrap.querySelector('[data-rk-more]');
        if (moreBtn) { try { moreBtn.focus({ preventScroll: true }); } catch (err) {} }
        return;
      }
      if (e.target.closest('[data-cd-likeall]')) { onlineChartLikeAll(); return; }
      if (e.target.closest('[data-cd-queueall]')) { onlineChartAddAll(); return; }
      const cdMore = e.target.closest('[data-cd-more]');
      if (cdMore) { onlineChartRowMenu(cdMore, Number(cdMore.dataset.cdMore) || 0); return; }

      const retry = e.target.closest('[data-ol-retry]');
      if (retry) {
        const kind = retry.dataset.olRetry;
        if (kind === 'home') onlineLoadHome(true);
        else if (kind === 'discover') onlineLoadDiscover(true);
        else if (kind === 'rankings') onlineLoadRankings(true);
        else if (kind === 'chart') onlineLoadChart(onlineState.chartId, true);
        else if (kind === 'search') onlineDoSearch(onlineState.searchQ || onlineState.searchInput, { history: false });
        else if (kind === 'playlist') onlineLoadPlaylist(onlineState.playlistId, true);
        return;
      }
      if (e.target.closest('[data-ol-back]')) {
        onlineState.playlistId = '';
        onlineState.playlist = null;
        onlineState.playlistError = '';
        onlineState.playlistSeq++;
        onlineRenderBody(true);
        if (!onlineState.home && !onlineState.homeLoading) onlineLoadHome(false);
        return;
      }
      /* ── 每日推荐子页：返回 / 批量 / 多选 / 行内操作 ── */
      if (onlineState.dailyOpen) {
        if (e.target.closest('[data-od-back]')) { onlineCloseDaily(); return; }
        const odTopMore = e.target.closest('[data-od-topmore]');
        if (odTopMore) { onlineDailyMenu(odTopMore); return; }
        if (e.target.closest('[data-od-retry]')) { onlineState.odFocusSel = '[data-od-retry]'; onlineLoadDaily(false); return; }
        if (e.target.closest('[data-od-refresh]')) { onlineState.odFocusSel = '[data-od-refresh]'; onlineLoadDaily(true); return; }
        const odItems = onlineSubItems();
        if (e.target.closest('[data-od-playall]')) { onlineDailyPlayAll(); return; }
        if (e.target.closest('[data-od-queueall]')) { onlineDailyAddAll(); return; }
        if (e.target.closest('[data-od-likeall]')) { onlineDailyLikeAll(); return; }
        if (e.target.closest('[data-od-multi]')) { onlineOpenDailyMulti(); return; }
        const odAdd = e.target.closest('[data-od-add]');
        if (odAdd) {
          const it = odItems[Number(odAdd.dataset.odAdd)];
          if (it) onlineAddTrackToQueue(it);
          return;
        }
        const odLike = e.target.closest('[data-od-like]');
        if (odLike) {
          const oid = odLike.dataset.odLike || '';
          const it = odItems.filter(function (x) { return String(x.id) === oid; })[0] || { id: oid };
          const on = FM.online.toggleLike(it);
          onlineDailyPaintLikes();
          toast(on ? '已收藏' : '已取消收藏');
          return;
        }
        const odMore = e.target.closest('[data-od-more]');
        if (odMore) { onlineDailyRowMenu(odMore, Number(odMore.dataset.odMore) || 0); return; }
        const odPlay = e.target.closest('[data-od-play]');
        if (odPlay) { onlineDailyRowClick(Number(odPlay.dataset.odPlay) || 0); return; }
      }

      /* ── 新版在线搜索页：联想 / 标签 / 排序 / 筛选 / 收藏 / 下载 / 操作表 ── */
      if (onlineState.suggestOpen && !e.target.closest('.os-search-field')) onlineCloseSuggest();
      const osSugAll = e.target.closest('[data-os-sug-all]');
      if (osSugAll) {
        const inp0 = wrap.querySelector('[data-ol-search-input]');
        const q0 = String(inp0 ? inp0.value : onlineState.searchInput || '').trim();
        onlineCloseSuggest();
        onlineDoSearch(q0, { history: true });
        return;
      }
      const osSug = e.target.closest('[data-os-sug]');
      if (osSug) {
        const w = osSug.dataset.osSug || '';
        onlineState.searchInput = w;
        const inp0 = wrap.querySelector('[data-ol-search-input]');
        if (inp0) inp0.value = w;
        onlineCloseSuggest();
        onlineDoSearch(w, { history: true });
        return;
      }
      const osClear = e.target.closest('[data-os-clear]');
      if (osClear) {
        if (onlineState.searchTimer) { clearTimeout(onlineState.searchTimer); onlineState.searchTimer = 0; }
        if (onlineState.suggestTimer) { clearTimeout(onlineState.suggestTimer); onlineState.suggestTimer = 0; }
        onlineState.searchInput = '';
        onlineState.suggestItems = [];
        onlineState.suggestQ = '';
        onlineState.suggestIndex = -1;
        onlineState.suggestOpen = false;
        onlineState.suggestSeq++;
        const inp0 = wrap.querySelector('[data-ol-search-input]');
        if (inp0) inp0.value = '';
        onlineClearSearchState();
        onlineResetSearchView();
        onlineState.searchSeq++;
        onlinePaintResults();
        if (inp0) { try { inp0.focus(); } catch (err) {} }
        return;
      }
      const osWord = e.target.closest('[data-os-word]');
      if (osWord) {
        const w = osWord.dataset.osWord || '';
        onlineState.searchInput = w;
        const inp0 = wrap.querySelector('[data-ol-search-input]');
        if (inp0) inp0.value = w;
        onlineCloseSuggest();
        onlineDoSearch(w, { history: true });
        return;
      }
      if (e.target.closest('[data-os-clear-history]')) {
        FM.online.clearHistory();
        onlinePaintResults();
        return;
      }
      if (e.target.closest('[data-os-send]')) {
        const inp0 = wrap.querySelector('[data-ol-search-input]');
        onlineCloseSuggest();
        onlineDoSearch(inp0 ? inp0.value : onlineState.searchInput, { history: true });
        return;
      }
      const osTab = e.target.closest('[data-os-tab]');
      if (osTab) {
        const k = osTab.dataset.osTab || 'songs';
        if (OS_TABS.some(function (t) { return t.key === k; })) {
          onlineState.searchTab = k;
          onlinePaintResults();
        }
        return;
      }
      const osSort = e.target.closest('[data-os-sort]');
      if (osSort) {
        const tab = onlineState.searchTab || 'songs';
        const v = osSort.dataset.osSort || 'hot';
        if ((OS_SORT[tab] || []).some(function (d) { return d[0] === v; })) {
          onlineState.searchSort[tab] = v;
          onlinePaintResults();
        }
        return;
      }
      const osPlay = e.target.closest('[data-os-play]');
      if (osPlay) {
        playOnlineItems(onlineState.searchPlay, Number(osPlay.dataset.idx) || 0);
        return;
      }
      const osFavSong = e.target.closest('[data-os-fav-song]');
      if (osFavSong) {
        const it = onlineState.searchPlay[Number(osFavSong.dataset.idx) || 0];
        if (it) {
          const on = FM.online.toggleLike(it);
          toast(on ? '已收藏' : '已取消收藏');
          onlinePaintResults();
        }
        return;
      }
      const osDl = e.target.closest('[data-os-dl]');
      if (osDl) {
        const it = onlineState.searchPlay[Number(osDl.dataset.idx) || 0];
        if (it) onlineStartDownload(it);
        return;
      }
      const osMore = e.target.closest('[data-os-more]');
      if (osMore) { onlineOpenSongSheet(osMore.dataset.osMore || ''); return; }
      const osFavArtist = e.target.closest('[data-os-fav-artist]');
      if (osFavArtist) {
        const id = osFavArtist.dataset.id || '';
        const a = (onlineState.searchPlayArtists || []).filter(function (x) { return String(x.id) === id; })[0] ||
          ((onlineState.searchRes.artists || {}).items || []).filter(function (x) { return String(x.id) === id; })[0] || { id: id };
        const on = FM.online.toggleArtistLike(a);
        toast(on ? '已收藏歌手' : '已取消收藏歌手');
        onlinePaintResults();
        return;
      }
      const osPlayArtist = e.target.closest('[data-os-play-artist]');
      if (osPlayArtist) {
        onlinePlayArtist(osPlayArtist.dataset.id || '', osPlayArtist.dataset.name || '');
        return;
      }
      const osFavAlbum = e.target.closest('[data-os-fav-album]');
      if (osFavAlbum) {
        const id = osFavAlbum.dataset.id || '';
        const a = (onlineState.searchPlayAlbums || []).filter(function (x) { return String(x.id) === id; })[0] ||
          ((onlineState.searchRes.albums || {}).items || []).filter(function (x) { return String(x.id) === id; })[0] || { id: id };
        const on = FM.online.toggleAlbumLike(a);
        toast(on ? '已收藏专辑' : '已取消收藏专辑');
        onlinePaintResults();
        return;
      }
      const osPlayAlbum = e.target.closest('[data-os-play-album]');
      if (osPlayAlbum) {
        onlinePlayAlbum(osPlayAlbum.dataset.id || '');
        return;
      }
      /* 收藏心形：独立按钮，先于所在行处理，只切收藏不触发起播 */
      const like = e.target.closest('[data-oh-like]');
      if (like) {
        const id = like.dataset.ohLike || '';
        const item = ohFindItem(id) || { id: id };
        const on = FM.online.toggleLike(item);
        U.$$('[data-oh-like]', wrap).forEach(function (b) {
          if (b.dataset.ohLike !== id) return;
          b.classList.toggle('liked', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
          b.setAttribute('aria-label', on ? '取消收藏' : '收藏');
          b.innerHTML = icon(on ? 'heart-fill' : 'heart');
        });
        toast(on ? '已收藏' : '已取消收藏');
        return;
      }
      const plplay = e.target.closest('[data-oh-plplay]');
      if (plplay) {
        onlinePlayPlaylist(plplay.dataset.ohPlplay || '');
        return;
      }
      const playBtn = e.target.closest('[data-oh-play]');
      if (playBtn) { onlinePlayFrom(playBtn); return; }
      if (e.target.closest('[data-oh-recs-rotate]')) { onlineRotateRecs(); return; }
      const sbtn = e.target.closest('[data-oh-search]');
      if (sbtn) {
        const kw = sbtn.dataset.ohSearch || '';
        onlineState.searchInput = kw;
        openOnlineSearch();
        if (kw) FM.online.pushHistory(kw);
        return;
      }
      if (e.target.closest('[data-oh-newsongs]')) { onlineOpenNewsongs(); return; }
      if (e.target.closest('[data-oh-recs-open]')) { onlineOpenRecList(); return; }
      const heroPlayBtn = e.target.closest('[data-oh-hero-play]');
      if (heroPlayBtn) {
        const hk = heroPlayBtn.dataset.ohHeroPlay || '';
        if (hk === 'heart') { onlineHeroHeartClick(); return; }
        if (hk === 'daily') { onlineHeroDailyClick(); return; }
        return;
      }
      const tile = e.target.closest('[data-oh-tile]');
      if (tile) { onlineTile(tile.dataset.ohTile || ''); return; }
      if (e.target.closest('[data-ol-open-search]')) { toggleMusicSearch(); return; }
      const navBtn = e.target.closest('[data-ol-nav]');
      if (navBtn) { setOnlineNav(navBtn.dataset.olNav || 'recommend'); return; }
      if (e.target.closest('[data-ol-playall]')) {
        if (onlineState.playlist) playOnlineItems(onlineState.playlist.tracks, 0);
        return;
      }
      const pcard = e.target.closest('[data-ol-playlist]');
      if (pcard) {
        if (pcard.dataset.olPlaylist) onlineLoadPlaylist(pcard.dataset.olPlaylist, false);
        return;
      }
      const row = e.target.closest('[data-ol-row]');
      if (row) {
        const kind = row.dataset.olRow;
        const idx = Number(row.dataset.olIdx) || 0;
        if (kind === 'search') playOnlineItems(onlineState.searchPlay && onlineState.searchPlay.length ? onlineState.searchPlay : onlineState.searchItems, idx);
        else if (kind === 'playlist' && onlineState.playlist) playOnlineItems(onlineState.playlist.tracks, idx);
        return;
      }
      const wordBtn = e.target.closest('[data-ol-word]');
      if (wordBtn) {
        const w = wordBtn.dataset.olWord || '';
        onlineState.searchInput = w;
        const inp = wrap.querySelector('[data-ol-search-input]');
        if (inp) inp.value = w;
        onlineDoSearch(w, { history: true });
        return;
      }
      if (e.target.closest('[data-ol-clear-history]')) {
        FM.online.clearHistory();
        onlinePaintResults();
        return;
      }
      if (e.target.closest('[data-ol-send]')) {
        const inp = wrap.querySelector('[data-ol-search-input]');
        onlineDoSearch(inp ? inp.value : onlineState.searchInput, { history: true });
        return;
      }
      if (e.target.closest('[data-ol-qr]')) { openOnlineQr(); return; }
    });
    wrap.addEventListener('pointerdown', function (e) {
      if (!e.target || !e.target.matches || !e.target.matches('[data-ol-search-input]')) return;
      onlineState.suggestArmed = true;
      /* 输入框已经聚焦时不会再有 focusin（如 Esc 收起联想后再点输入框）：这里直接展开 */
      if (document.activeElement !== e.target) return;
      onlineState.suggestArmed = false;
      const q = String(e.target.value || '').trim();
      if (!q) return;
      onlineState.suggestOpen = true;
      onlineState.suggestIndex = -1;
      onlinePaintSuggest();
      if (onlineState.suggestQ !== q) onlineFetchSuggest(q);
    });
    function osInputChanged(e) {
      onlineState.searchInput = e.target.value;
      onlineSyncSearchChrome();
      onlineScheduleSearch();
      onlineScheduleSuggest();
    }
    wrap.addEventListener('input', function (e) {
      if (!e.target.matches || !e.target.matches('[data-ol-search-input]')) return;
      /* 输入法组合期间不搜：半截拼音会触发联想/搜索请求并闪动，等 compositionend 按最终文字处理 */
      if (e.isComposing || e.keyCode === 229) return;
      osInputChanged(e);
    });
    wrap.addEventListener('compositionend', function (e) {
      if (!e.target.matches || !e.target.matches('[data-ol-search-input]')) return;
      osInputChanged(e);
    });
    wrap.addEventListener('focusin', function (e) {
      if (!e.target.matches || !e.target.matches('[data-ol-search-input]')) return;
      /* 只响应用户主动点进搜索框；打开搜索页时的自动聚焦不弹联想 */
      if (!onlineState.suggestArmed) return;
      onlineState.suggestArmed = false;
      const q = String(e.target.value || '').trim();
      if (!q) return;
      onlineState.suggestOpen = true;
      onlineState.suggestIndex = -1;
      onlinePaintSuggest();
      if (onlineState.suggestQ !== q) onlineFetchSuggest(q);
    });
    wrap.addEventListener('keydown', function (e) {
      if (e.target.matches && e.target.matches('[data-ol-search-input]')) {
        /* 中文输入法选字期间不响应方向键 / 回车，避免拿半截拼音去搜 */
        if (e.isComposing || e.keyCode === 229) return;
        const open = onlineState.suggestOpen && !!String(e.target.value || '').trim();
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          if (!open) return;
          e.preventDefault();
          const total = (onlineState.suggestItems || []).length + 1;
          let idx = onlineState.suggestIndex;
          if (e.key === 'ArrowDown') idx = idx < 0 ? 0 : (idx + 1) % total;
          else idx = idx < 0 ? total - 1 : (idx - 1 + total) % total;
          onlineState.suggestIndex = idx;
          onlinePaintSuggest();
          return;
        }
        if (e.key === 'Enter') {
          e.preventDefault();
          if (open && onlineState.suggestIndex > 0) {
            const s = onlineState.suggestItems[onlineState.suggestIndex - 1];
            if (s && s.text) {
              onlineState.searchInput = s.text;
              e.target.value = s.text;
              onlineCloseSuggest();
              onlineDoSearch(s.text, { history: true });
              return;
            }
          }
          onlineCloseSuggest();
          onlineDoSearch(e.target.value, { history: true });
        } else if (e.key === 'Escape') {
          e.preventDefault();
          if (open) { onlineCloseSuggest(); return; }
          onlineBack();
        }
        return;
      }
      if (e.key === 'Escape' && onlineState.songSheetId) { e.preventDefault(); onlineCloseSheet(); return; }
      if (e.key === 'Escape' && onlineState.artistOpen) {
        e.preventDefault();
        if (menuEl) { closeMenu(); return; }
        onlineCloseArtist();
        return;
      }
      if (e.key === 'Escape' && onlineState.dailyOpen) {
        e.preventDefault();
        /* 菜单挂在 body 的全局层上：先收菜单，再多选抽屉，最后才退出子页 */
        if (menuEl) { closeMenu(); return; }
        if (onlineState.dailySel) { onlineCloseDailyMulti(false); return; }
        onlineCloseDaily();
        return;
      }
      if (e.key === 'Escape' && onlineState.chartOpen) {
        e.preventDefault();
        if (menuEl) { closeMenu(); return; }
        onlineCloseChart();
        return;
      }
      if (e.key === 'Escape' && onlineState.plazaOpen) {
        e.preventDefault();
        if (menuEl) { closeMenu(); return; }
        if (onlineState.plazaCat) onlinePlazaBackCat();
        else onlineClosePlaza();
        return;
      }
      if (e.key === 'Escape' && onlineState.recOpen) {
        e.preventDefault();
        if (menuEl) { closeMenu(); return; }
        onlineCloseRecList();
        return;
      }
      if (e.key === 'Escape' && (onlineState.tab === 'search' || (musicLocalTab() && state.musicSearch))) { e.preventDefault(); onlineBack(); return; }
      const tab = e.target.closest && e.target.closest('.oh-tab');
      if (tab && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        const all = U.$$('.oh-tab', wrap);
        const i = all.indexOf(tab);
        if (i >= 0 && all.length) {
          e.preventDefault();
          const next = all[(i + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length];
          if (next) { next.focus(); setOnlineNav(next.dataset.olNav || 'recommend'); }
        }
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        const el = e.target.closest && e.target.closest('[data-oh-play],[data-ol-playlist]');
        if (el && el.tagName !== 'BUTTON' && !(e.target.closest && e.target.closest('button'))) {
          e.preventDefault();
          el.click();
        }
      }
    });

    onlinePaintAll(true);
    bindLocalMusicSearch(wrap);
    startHotWordRotate(wrap);
    /* 每次进入都按 30 秒节流刷新一次账号态：管理员在别处登录/退出后，这里的头像与按钮不能一直停在旧状态 */
    onlineLoadStatus(false).then(function () { if (wrap.isConnected) onlineRenderAccount(); });
    if (onlineState.tab === 'discover' && !musicLocalTab()) {
      if (onlineState.dailyOpen) {
        if (onlineState.subKind === 'newsong') {
          const stale = Date.now() - (onlineState.nsAt || 0) > OD_NEWSONG_FRESH_MS;
          if ((!Array.isArray(onlineState.nsList) || stale) && !onlineState.nsLoading) onlineLoadDaily(false);
        } else {
          const stale = onlineState.dailyDay !== odBjtDay();
          if ((!Array.isArray(onlineState.daily) || stale) && !onlineState.dailyLoading) onlineLoadDaily(false);
        }
      } else if (onlineState.chartOpen) {
        if (onlineState.chartId && !onlineState.chartDetail && !onlineState.chartLoading && !onlineState.chartError) onlineLoadChart(onlineState.chartId, false);
      } else if (onlineState.playlistId) {
        if (!onlineState.playlist && !onlineState.playlistLoading && !onlineState.playlistError) onlineLoadPlaylist(onlineState.playlistId, false);
      } else {
        if (!onlineState.home && !onlineState.homeLoading) onlineLoadHome(false);
        if (onlineState.recOpen) onlineLoadDiscover(false);
        if (onlineState.navTab === 'discover') onlineLoadDiscover(false);
        if (onlineState.navTab === 'charts') onlineLoadRankings(false);
        if (onlineState.navTab === 'artists') onlineLoadArtistList({});
        onlineKickRecs();
      }
    }
    syncOnlineRows(wrap);
    return wrap;
  }

  /* ── 有声书频道：无页头，按分类分组（与首页同一套分组），每块露 2 行 + 「查看全部」 ──
     数据口径与首页一致：来源库来自 tabLib，别的库走只读快照；跨库只读时卡片只进只读详情、播放键才切库。 */
  function audiobookInfo() {
    const B = kindBrowse('audio');
    if (!B.model) return { B: B, info: null };
    return { B: B, info: homeSections(B.model, B.libId) };
  }
  /* 「查看全部」分类页的数据：沿用首页分组里的命名分类 / 未分类 / 全部专辑 */
  function audiobookCatInfo() {
    const k = audiobookInfo();
    const id = state.cat || '';
    k.sec = k.info ? (k.info.secs.filter(function (s) { return s.id === id; })[0] || null) : null;
    return k;
  }
  /* 手机端顶栏标题：分类全部页的分类名 */
  function abcatTitle() {
    const k = audiobookCatInfo();
    return (k.sec && k.sec.name) || '有声书';
  }
  function abNoIndexHtml(B, iconName) {
    return '<div class="empty"><div class="empty-art">' + icon(iconName || 'headphones') + '</div>' +
      '<h3>「' + esc(browseName(B)) + '」在本机还没有索引</h3>' +
      '<p>切到这个资源库扫描一次后，就能在这里浏览它（切换会停止当前播放）。</p>' +
      '<div class="empty-actions"><button class="btn btn-primary browse-scan">切到该库并扫描</button></div>' +
      '</div>';
  }
  function bindAbScan(wrap, B) {
    const scan0 = wrap.querySelector('.browse-scan');
    if (scan0) scan0.onclick = function () { switchLib(B.libId, { keepRoute: true }); };
  }

  /* ── 本地电影库（影视频道 · 本地电影库平台）───────────────────
   * 参照红果平台页（plan/video-local-mockup.html）：
   *   · 顶部平台胶囊 + 分类/目录页签 + 搜索；页签下划线选中态
   *   · 库按分类/二级目录分组时页签取「有影片的分类」；平铺库取「专辑目录」名
   *   · 不属于任何分类/目录的影片（根目录散落文件）收进固定最后一个「更多」
   *   · 点击页签只切选中态与下方影片网格，不跳路由、不重建页签行
   * 其它库（跨库只读快照）不显示「继续观看」（进度只属于活动库），播放动作仍只读。 */
  function vlActiveLibId(B) { return B.foreign ? (B.libId || '') : (FM.fs.activeId || ''); }
  function vlPrepare(B) {
    const key = (B.foreign ? 'f:' : 'a:') + vlActiveLibId(B) + '|' + (B.model && B.model.dirMode ? B.model.dirMode() : '') +
      '|' + (state.showHidden ? '1' : '0');
    if (state.vlTabKey !== key) {
      state.vlTabKey = key;
      state.vlTab = '';
      state.vlTabUser = false;
      state.vlSearchOpen = false;
      state.vlInput = '';
      state.vlQ = '';
      vlSearchTabs = null;
    }
    const tabs = vlTabsOf(B);
    /* 只有用户点过的页签才沿用；首次进入 / 换库 / 刷新时若分类还没加载完只剩「更多」，
       不能把它记成默认选中，等分类到达后仍要落到第一个页签 */
    let sel = state.vlTabUser ? tabs.find(function (g) { return g.id === state.vlTab; }) : null;
    if (!sel) {
      sel = tabs[0] || null;
      state.vlTabUser = false;
    }
    if (sel) state.vlTab = sel.id;
    return { tabs: tabs, sel: sel };
  }
  /* 把专辑里的视频轨摊平成「影片」条目：单视频专辑用专辑名（支持改名）；连续剧/合集用每集文件名 */
  const VL_EP_MARK = /(S\d{1,2}\s*E\d{1,3})|(^|[^\dA-Za-z])(?:EP|E)\d{1,3}(?![\dA-Za-z])|第\s*\d+\s*[集话期回]|(^|[^0-9])\d{1,3}\s*[集话](?![0-9])/i;
  /* 剧集/合集判定：专辑里多条视频轨且文件名大多是剧集编号（S01E01 / E01 / EP01 / 第N集…）。
     影视页据此区分「剧集专辑」（点卡片进详情选集）和「散装影片库」（点卡片直接播这一部），
     避免「10 MP4」这种一个目录 98 个互不相关 MV 的库里，每张卡片点进去都是 98 首的大专辑。 */
  function vlSeriesVideos(tracks) {
    const vids = (tracks || []).filter(function (t) { return t && t.kind === 'video'; });
    if (vids.length < 2) return false;
    let marked = 0;
    vids.forEach(function (t) {
      if (VL_EP_MARK.test(String(t.name || t.title || ''))) marked++;
    });
    return marked >= 2 && marked >= vids.length * 0.6;
  }
  function vlSeriesAlbum(a) {
    if (!a) return false;
    return vlSeriesVideos(L.albumTracks(a.id));
  }
  /* 散装影片库（多视频且非剧集专辑）：这里的「专辑」其实是一级分类/目录，封面属于整个目录，
     片名也还是带年份与英文名的原始文件名；卡片展示要按每部影片单独处理。
     片名清洗与封面刮削共用 js/movie-title.js，避免两端口径漂移。 */
  function vlCleanMovieTitle(name) {
    const s = String(name || '');
    if (FM.movieTitle && FM.movieTitle.movieTitleOf) return FM.movieTitle.movieTitleOf(s);
    return s;
  }
  function vlMovieOf(album, track, loose) {
    const one = (album.videoCount || 0) === 1;
    let title;
    if (one) {
      const base = album.title || track.title || album.dirName || '';
      /* 手工改过名的专辑保留用户标题；只有目录名自动解析出来的才清洗 */
      const manual = !!(album.title && album.origTitle && album.title !== album.origTitle);
      title = manual ? base : (vlCleanMovieTitle(base) || base);
    } else if (loose) {
      title = vlCleanMovieTitle(track.title || track.name || '') || track.title || '';
    } else {
      title = track.title || album.title || '';
    }
    return {
      aid: album.id,
      tid: track.id,
      album: album,
      track: track,
      loose: !!loose,
      title: title,
      dur: Number(track.duration) || 0,
      size: Number(track.size) || 0
    };
  }
  function vlMoviesOfAlbums(M, albums) {
    const out = [];
    (albums || []).forEach(function (a) {
      const tracks = M.albumTracks(a.id) || [];
      const loose = (a.videoCount || 0) > 1 && !vlSeriesVideos(tracks);
      tracks.forEach(function (t) {
        if (t && t.kind === 'video') out.push(vlMovieOf(a, t, loose));
      });
    });
    return out;
  }
  function vlTabsOf(B) {
    const M = B.model;
    if (!M) return [];
    const all = M.allAlbums({ showHidden: state.showHidden }).filter(function (a) { return (a.videoCount || 0) > 0; });
    const out = [];
    const grouped = !!(M.isDirGroup && M.isDirGroup());
    if (grouped) {
      /* 分类/二级目录 / 自动检测：页签 = 有影片的分类（顺序沿用分类表） */
      const cats = (M.cats ? M.cats() : []) || [];
      const inCat = function (a, id) { return Array.isArray(a.cats) && a.cats.indexOf(id) >= 0; };
      const matched = new Set();
      cats.forEach(function (c) {
        const albums = all.filter(function (a) { return inCat(a, c.id); });
        const movies = vlMoviesOfAlbums(M, albums);
        if (!movies.length) return;
        albums.forEach(function (a) { matched.add(a.id); });
        out.push({ id: c.id, label: c.name || '未命名分类', movies: movies });
      });
      /* 不属于任何分类的专辑（含根目录散落影片）→ 更多 */
      const restAlbums = all.filter(function (a) { return !matched.has(a.id); });
      const rest = vlMoviesOfAlbums(M, restAlbums);
      if (rest.length) out.push({ id: '__more', label: '更多', movies: rest, more: true });
      return out;
    }
    /* 平铺库（一层文件夹 = 一张专辑）：页签 = 专辑目录名，点击展示该目录下的影片 */
    all.forEach(function (a) {
      if (a.key === '__root__') return;
      const movies = vlMoviesOfAlbums(M, [a]);
      if (movies.length) out.push({ id: a.id, label: a.title || a.dirName || a.key || '未命名', movies: movies, album: a });
    });
    /* 没有目录的影片：直接放在电影库根目录的文件（__root__ 专辑）→ 更多 */
    const rootAlbums = all.filter(function (a) { return a.key === '__root__'; });
    const rootMovies = vlMoviesOfAlbums(M, rootAlbums);
    if (rootMovies.length) out.push({ id: '__more', label: '更多', movies: rootMovies, more: true });
    return out;
  }
  function vlProgressMap(B) { return B.foreign ? {} : (L.progressForLib() || {}); }
  function vlProgressPct(p) {
    if (!p || p.done) return 0;
    const d = Number(p.d) || 0;
    const pos = Number(p.p) || 0;
    if (d <= 0 || pos < 10) return 0;
    return Math.max(1, Math.min(99, Math.round(pos * 100 / d)));
  }
  function vlContinueOf(sel, B, pm) {
    if (!sel || B.foreign || !ABV) return null;
    let best = null;
    sel.movies.forEach(function (m) {
      const e = ABV.resumeEntry([m.track], pm);
      if (!e) return;
      if (!best || (Number(e.p.t) || 0) > (Number(best.p.t) || 0)) best = { m: m, t: e.t, p: e.p };
    });
    return best;
  }
  function vlShortDur(sec) {
    /* 海报角标：>=1h 显示 H:MM（与效果图一致），不足 1h 显示 M:SS */
    if (!sec || sec <= 0) return '';
    const n = Math.round(sec);
    const h = Math.floor(n / 3600);
    const m = Math.floor((n % 3600) / 60);
    const s = n % 60;
    const pad = function (x) { return (x < 10 ? '0' : '') + x; };
    return h > 0 ? h + ':' + pad(m) : m + ':' + pad(s);
  }
  function vlHeadHtml(tabs, sel, pill) {
    return '<div class="vl-head">' +
      '<div class="vl-head-l">' + pill +
        '<nav class="vl-tabs" role="tablist" aria-label="本地电影库页签">' +
          tabs.map(function (g) {
            const on = !!sel && g.id === sel.id;
            return '<button type="button" class="vl-tab' + (on ? ' on' : '') + '" role="tab" aria-selected="' + (on ? 'true' : 'false') + '" tabindex="' + (on ? '0' : '-1') + '" data-act="vl-tab" data-id="' + esc(g.id) + '">' + esc(g.label) + '</button>';
          }).join('') +
        '</nav>' +
      '</div>' +
      '<button type="button" class="vl-search-btn" data-act="vl-search-open" aria-label="搜索本地电影库" title="搜索">' + icon('search') + '</button>' +
    '</div>';
  }
  function vlCoverOf(a, B, coverLib) {
    return a.cover || ((B.foreign || coverLib) && FM.covers ? FM.covers.forAlbum(a, coverLib) : null);
  }
  /* 卡片/继续观看取图：散装影片库的专辑封面只是目录级配图，多部影片不能共用同一张；
     优先用该影片同目录同名的本地海报（track.poster），没有再用片名首字 + 文件路径取色兜底 */
  function vlPosterOf(m, B, coverLib) {
    if (!m.loose) return vlCoverOf(m.album, B, coverLib);
    const rel = m.track && m.track.poster;
    if (!rel || !FM.covers || !FM.covers.localPosterUrl) return null;
    const libId = coverLib || (FM.fs.activeId || '');
    return FM.covers.localPosterUrl(rel, libId);
  }
  /* 合集/剧集（一张专辑多部影片）没有单独封面时，兜底用每部片名首字 + 按文件路径取色，
     避免同一张专辑下所有电影都显示同一个字、同一个渐变 */
  function vlInitialOf(text) {
    /* 先剥掉前导书名号 / 括号 / 标点，避免兜底大字显示成「《」或「【」 */
    const s = String(text || '').trim().replace(/^[\s《》〈〉【】\[\]（）()「」『』“”"'·・丨—–\-:：.,，、!！?？~～]+/, '');
    if (!s) return '影';
    const c = s.charAt(0);
    if (/[\u4e00-\u9fff]/.test(c)) return c;
    const w = (s.match(/[A-Za-z0-9]+/) || [''])[0];
    return w ? w.slice(0, 4) : c;
  }
  function vlFallbackOf(m) {
    const a = m.album, t = m.track;
    const multi = (a.videoCount || 0) !== 1;
    return {
      initial: multi ? vlInitialOf(m.title || t.title || '') : initialOf(a),
      seed: multi ? U.hash(t.rel || t.id || '') : a.seed
    };
  }
  function vlContinueHtml(it, B) {
    if (!it) return '';
    const m = it.m, a = m.album, t = m.track, p = it.p || {};
    const coverLib = B.foreign ? B.libId : '';
    const cover = vlPosterOf(m, B, coverLib);
    const fb = vlFallbackOf(m);
    const initial = fb.initial;
    const here = !!(P.current && P.current.id === t.id && P.media && P.media.src);
    const playing = here && P.playing;
    const dur = Number(p.d) || m.dur || 0;
    const pos = Math.max(0, Number(p.p) || 0);
    const pct = dur > 0 ? Math.max(1, Math.min(100, Math.round(pos * 100 / dur))) : 0;
    const prog = dur > 0 ? '已看 ' + fmtT(pos) + ' / ' + fmtT(dur) : (pos > 0 ? '已看 ' + fmtT(pos) : '');
    const bg = cover
      ? '<img class="vl-cont-bg" loading="eager" decoding="async" src="' + esc(cover) + '" alt="">'
      : '<span class="vl-cont-bg vl-cont-fallback" style="' + U.coverVars(fb.seed) + '"><span class="card-char' + (initial.length > 2 ? ' word' : '') + '">' + esc(initial) + '</span></span>';
    return '<button type="button" class="vl-cont" data-act="vl-continue" data-aid="' + esc(a.id) + '" data-tid="' + esc(t.id) + '" aria-label="继续观看：' + esc(m.title) + (prog ? '，' + esc(prog) : '') + '">' +
      bg + '<span class="vl-cont-shade"></span>' +
      '<span class="vl-cont-in">' +
        '<span class="vl-cont-k">' + icon('clock') + '继续观看</span>' +
        '<span class="vl-cont-t">' + esc(m.title) + '</span>' +
        (prog ? '<span class="vl-cont-m tnum">' + esc(prog) + '</span>' : '') +
        (pct > 0 ? '<span class="vl-cont-bar"><i style="width:' + pct + '%"></i></span>' : '') +
      '</span>' +
      '<span class="vl-cont-play">' + icon(playing ? 'pause' : 'play', playing ? '' : 'vl-ico-play') + '</span>' +
    '</button>';
  }
  /* 继续观看卡片实时同步：播放/暂停图标、已看时间与进度条（播放器 track/state/time 事件调用） */
  function vlContPaint(btn) {
    const cur = P.current;
    const here = !!(cur && !(btn.closest && btn.closest('[data-browse]')) && btn.dataset.tid === cur.id && P.media && P.media.src);
    const playing = here && P.playing;
    btn.classList.toggle('playing', playing);
    const ico = btn.querySelector('.vl-cont-play');
    if (ico) ico.innerHTML = icon(playing ? 'pause' : 'play', playing ? '' : 'vl-ico-play');
    if (!here) return;
    const pos = Math.max(0, Number(P.media && P.media.currentTime) || 0);
    let dur = Number(P.media && P.media.duration);
    if (!isFinite(dur) || dur <= 0) dur = Number(cur.duration) || 0;
    if (!isFinite(dur) || dur <= 0) return;
    const m = btn.querySelector('.vl-cont-m');
    if (m) m.textContent = '已看 ' + fmtT(pos) + ' / ' + fmtT(dur);
    const bar = btn.querySelector('.vl-cont-bar i');
    if (bar) bar.style.width = Math.max(1, Math.min(100, Math.round(pos * 100 / dur))) + '%';
  }
  function paintVlCont() {
    if (state.view !== 'video' || state.q) return;
    const host = refs.view && refs.view.querySelector('[data-vl-cont]');
    const btn = host && host.querySelector('.vl-cont');
    if (btn) vlContPaint(btn);
  }
  function vlCardHtml(m, B, pm) {
    const a = m.album, t = m.track;
    const coverLib = B.foreign ? B.libId : '';
    const cover = vlPosterOf(m, B, coverLib);
    const fb = vlFallbackOf(m);
    const initial = fb.initial;
    const p = pm ? pm[t.id] : null;
    const pct = vlProgressPct(p);
    const art = cover
      ? '<img class="cover-img vl-cover-img" loading="lazy" decoding="async" src="' + esc(cover) + '" alt="">'
      : '<span class="vl-cover-fallback" style="' + U.coverVars(fb.seed) + '"><span class="card-char' + (initial.length > 2 ? ' word' : '') + '">' + esc(initial) + '</span></span>';
    const dur = vlShortDur(m.dur);
    const meta = [];
    if (m.size > 0) meta.push(fmtS(m.size));
    const metaHtml = meta.length || pct > 0
      ? '<span class="vl-meta tnum">' + meta.map(esc).join('<i> · </i>') + (pct > 0 ? '<em class="vl-seen">已看 ' + pct + '%</em>' : '') + '</span>'
      : '';
    return '<button type="button" class="vl-card" data-act="vl-open" data-aid="' + esc(a.id) + '" data-tid="' + esc(t.id) + '" aria-label="' + esc(m.title) + '">' +
      '<span class="vl-poster">' + art +
        (dur ? '<em class="vl-dur tnum">' + esc(dur) + '</em>' : '') +
        (pct > 0 ? '<span class="vl-pbar"><i style="width:' + pct + '%"></i></span>' : '') +
      '</span>' +
      '<span class="vl-name">' + esc(m.title) + '</span>' +
      metaHtml +
    '</button>';
  }
  function vlBodyHtml(sel, B, pm) {
    pm = pm || vlProgressMap(B);
    const cont = vlContinueOf(sel, B, pm);
    const head = sel.more
      ? '<div class="vl-secrow"><b>未归入目录的影片</b><span class="tnum">共 ' + sel.movies.length + ' 部</span></div>' +
        '<div class="vl-hint">' + icon('folder') + '<span>直接放在电影库根目录、不属于任何目录的影片会收在这里</span></div>'
      : '<div class="vl-secrow"><b>全部影片</b><span class="tnum">共 ' + sel.movies.length + ' 部</span></div>';
    return (cont ? '<div class="vl-cont-wrap" data-vl-cont>' + vlContinueHtml(cont, B) + '</div>' : '') +
      head + '<div class="vl-grid">' + sel.movies.map(function (m) { return vlCardHtml(m, B, pm); }).join('') + '</div>';
  }
  /* 切页签：只改选中态与下方内容（不重建页签行，横向滚动位置/焦点保留） */
  function vlTabSwitch(id) {
    const B = kindBrowse('video');
    if (!B.model) return;
    const tabs = vlTabsOf(B);
    const sel = tabs.find(function (g) { return g.id === id; });
    if (!sel) return;
    state.vlTab = sel.id;
    state.vlTabUser = true;
    state.vlSearchOpen = false;
    const page = refs.view && refs.view.querySelector('.vl-page');
    if (!page) return;
    U.$$('.vl-tab', page).forEach(function (btn) {
      const on = btn.dataset.id === sel.id;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      btn.tabIndex = on ? 0 : -1;
    });
    const body = page.querySelector('[data-vl-body]');
    if (body) {
      body.innerHTML = vlBodyHtml(sel, B, vlProgressMap(B));
      applyPlayingState(body);
    }
    const onEl = page.querySelector('.vl-tab.on');
    const sc = page.querySelector('.vl-tabs');
    if (onEl && sc) {
      const want = onEl.offsetLeft - (sc.clientWidth - onEl.offsetWidth) / 2;
      sc.scrollLeft = Math.max(0, want);
    }
    if (refs.view) refs.view.scrollTop = 0;
  }
  function resetVlSearch() {
    state.vlSearchOpen = false;
    state.vlInput = '';
    state.vlQ = '';
    vlSearchTabs = null;
  }
  function openVlSearch() {
    resetVlSearch();
    state.vlSearchOpen = true;
    renderMain({ quiet: true });
    if (refs.view) refs.view.scrollTop = 0;
    setTimeout(function () {
      const inp = refs.view && refs.view.querySelector('[data-vl-search-input]');
      if (inp) { try { inp.focus(); } catch (e) {} }
    }, 30);
  }
  function closeVlSearch() {
    resetVlSearch();
    renderMain({ quiet: true });
    if (refs.view) refs.view.scrollTop = 0;
  }
  function vlSearchHits(tabs, q) {
    const seen = new Set();
    const hits = [];
    const needle = String(q || '').trim().toLowerCase();
    if (!needle) return hits;
    (tabs || []).forEach(function (g) {
      (g.movies || []).forEach(function (m) {
        const key = m.aid + '|' + m.tid;
        if (seen.has(key)) return;
        seen.add(key);
        const hay = ((m.title || '') + ' ' + (m.album.title || '') + ' ' + (m.track.title || '') + ' ' + (m.album.dirName || '')).toLowerCase();
        if (hay.indexOf(needle) >= 0) hits.push(m);
      });
    });
    return hits;
  }
  function vlSearchResultsHtml(tabs, B, q) {
    const query = String(q || '').trim();
    if (!query) {
      return '<div class="empty"><div class="empty-art">' + icon('search') + '</div>' +
        '<h3>搜索本地电影库</h3><p>输入片名，在当前电影库里查找电影。</p></div>';
    }
    const hits = vlSearchHits(tabs, query);
    if (!hits.length) {
      return '<div class="empty"><div class="empty-art">' + icon('search') + '</div>' +
        '<h3>没有找到「' + esc(query) + '」</h3><p>换个关键词再试试。</p></div>';
    }
    const pm = vlProgressMap(B);
    return '<div class="vl-secrow"><b>搜索结果</b><span class="tnum">共 ' + hits.length + ' 部</span></div>' +
      '<div class="vl-grid">' + hits.map(function (m) { return vlCardHtml(m, B, pm); }).join('') + '</div>';
  }
  function vlPaintSearchResults() {
    const B = kindBrowse('video');
    const box = refs.view && refs.view.querySelector('[data-vl-results]');
    if (!box || !B.model) return;
    box.innerHTML = vlSearchResultsHtml(vlSearchTabs || vlTabsOf(B), B, state.vlQ);
  }
  function cancelVlSearch() { closeVlSearch(); }

  function viewVideoLocal() {
    const B = kindBrowse('video');
    const name = browseName(B);
    const wrap = U.el('div');
    if (B.foreign && B.libId) wrap.dataset.browse = B.libId;
    /* 平台胶囊放左上角：点击打开切换平台抽屉（本地电影库是网盘分类下的平台之一） */
    const pill = (FM.videoUI && FM.videoUI.platPill) ? FM.videoUI.platPill('netdisk') : '';
    const srTitle = '<h1 class="vl-sr">影视 · 本地电影库</h1>';
    if (!B.model) {
      wrap.innerHTML = '<div class="vl-page">' + srTitle + '<div class="vl-head"><div class="vl-head-l">' + pill + '</div></div>' +
        abNoIndexHtml(B, 'video') + '</div>';
      bindAbScan(wrap, B);
      return wrap;
    }
    const ready = vlPrepare(B);
    const tabs = ready.tabs, sel = ready.sel;
    if (!tabs.length || !sel) {
      const emptyHead = B.foreign ? '「' + esc(name) + '」里没有影视' : '这里还没有影视';
      wrap.innerHTML = '<div class="vl-page">' + srTitle + '<div class="vl-head"><div class="vl-head-l">' + pill + '</div></div>' +
        '<div class="empty"><div class="empty-art">' + icon('video') + '</div>' +
        '<h3>' + emptyHead + '</h3><p>当前影视来源库没有视频文件。</p></div></div>';
      return wrap;
    }
    if (state.vlSearchOpen) {
      /* 搜索期间页签数据不变：记下来，输入框每次变化只按关键词过滤，不重建分类/目录页签 */
      vlSearchTabs = tabs;
      wrap.innerHTML = '<div class="vl-page">' + srTitle +
        '<div class="vl-head"><div class="vl-head-l">' + pill + '</div></div>' +
        '<form class="vl-search" data-vl-search-form role="search">' +
          '<div class="vl-search-box">' +
            '<span class="vl-search-ic" aria-hidden="true">' + icon('search') + '</span>' +
            '<input type="text" data-vl-search-input value="' + esc(state.vlInput) + '" placeholder="搜索本地电影（仅当前电影库）" autocomplete="off" spellcheck="false" enterkeyhint="search" aria-label="搜索本地电影">' +
            '<button type="button" class="vl-search-clear" data-act="vl-search-clear" aria-label="清空搜索"' + (state.vlInput ? '' : ' hidden') + '>' + icon('close') + '</button>' +
          '</div>' +
          '<button type="button" class="vl-search-cancel" data-act="vl-search-cancel">取消</button>' +
        '</form>' +
        '<div class="vl-body" data-vl-results>' + vlSearchResultsHtml(tabs, B, state.vlQ) + '</div>' +
      '</div>';
      return wrap;
    }
    wrap.innerHTML = '<div class="vl-page">' + srTitle + vlHeadHtml(tabs, sel, pill) +
      '<div class="vl-body" data-vl-body>' + vlBodyHtml(sel, B, vlProgressMap(B)) + '</div>' +
    '</div>';
    return wrap;
  }

  /* ── 影视：按固定来源库渲染（别的库走只读快照，不切活动库、不断播） ── */
  function viewKind(kind) {
    if (kind === 'music') return viewOnlineMusic();
    if (kind === 'audio') return viewAudiobook();
    return viewVideoLocal();
  }

  /* ── 本地有声书页内搜索：只搜当前有声书来源库（B.model），不跨库 ── */
  const AB_SEARCH_ALBUM_CAP = 24;
  const AB_SEARCH_TRACK_CAP = 40;
  function resetAbSearch() {
    if (abSearchTimer) { clearTimeout(abSearchTimer); abSearchTimer = 0; }
    state.abInput = '';
    state.abQ = '';
    state.abSearchOpen = false;
  }
  function abSearchIdleHtml(B) {
    return '<div class="empty"><div class="empty-art">' + icon('search') + '</div>' +
      '<h3>搜索本地有声书</h3><p>在「' + esc(browseName(B)) + '」中搜索专辑或单集，输入关键词即可匹配。</p></div>';
  }
  /* 搜索页与普通浏览共用的结果区内容，避免两处分支不同步 */
  function abResultsInnerHtml(k) {
    const B = k.B;
    const q = String(state.abQ || '').trim();
    if (state.abSearchOpen) return q ? abSearchResultsHtml(B) : abSearchIdleHtml(B);
    return k.info ? abBodyHtml(k.info, B) : abNoIndexHtml(B);
  }
  function abSearchPageHtml(k) {
    return '<div class="ab-search ab-search-on">' +
      '<form class="ab-search-box" data-ab-search-form role="search">' +
        '<span class="ab-search-ic" aria-hidden="true">' + icon('search') + '</span>' +
        '<input type="text" data-ab-search-input value="' + esc(state.abInput) + '" placeholder="搜索本地有声书（仅当前资源库）" autocomplete="off" spellcheck="false" enterkeyhint="search" aria-label="搜索本地有声书">' +
        '<button type="button" class="ab-search-clear" data-act="ab-search-clear" aria-label="清空搜索" title="清空搜索"' + (state.abInput ? '' : ' hidden') + '>' + icon('close') + '</button>' +
      '</form>' +
      '<button type="button" class="ab-search-cancel" data-act="ab-search-cancel">取消</button>' +
    '</div>' +
    '<div data-ab-results>' + abResultsInnerHtml(k) + '</div>';
  }
  /* ── 本地有声书浏览态：顶部分类标签 + 分类继续收听 + 该分类专辑（分批） ── */
  function abGroups(info) {
    return ABV ? ABV.groups(info && info.secs) : [];
  }
  function abActiveGroup(groups) {
    const g = ABV ? ABV.pickGroup(groups, state.abTab) : null;
    if (g) state.abTab = g.id;
    return g;
  }
  /* 分类下最近在听的专辑：与专辑详情页「继续播放」同一判定（ABV.resumeEntry） */
  function abContinueOf(albums) {
    if (!ABV) return null;
    return ABV.pickContinue(albums, function (id) { return L.albumTracks(id); }, L.progressForLib());
  }
  function abCardOpts(B) { return { hideLib: true, hideFav: true, browseLib: B.foreign ? B.libId : '' }; }
  function abCardsHtml(list, B) {
    const opts = abCardOpts(B);
    return (list || []).map(function (a) { return albumCard(a, opts); }).join('');
  }
  function abContinueView(it, live) {
    const a = it.a, t = it.t, p = it.p || {};
    const here = !!(P.current && P.current.albumId === a.id && P.media && P.media.src);
    const playing = here && P.playing;
    const dur = live && live.dur > 0 ? live.dur : (Number(p.d) || 0);
    const pos = live ? Math.max(0, Number(live.pos) || 0) : (Number(p.p) || 0);
    const pct = dur > 0 ? Math.max(0, Math.min(100, Math.round(pos * 100 / dur))) : 0;
    const prog = dur > 0 ? '已听 ' + fmtT(pos) + ' / ' + fmtT(dur) : (pos > 0 ? '已听 ' + fmtT(pos) : '');
    const label = playing ? '暂停播放' : '继续播放';
    const aria = label + '：' + (a.title || '') + (t.title ? '，' + t.title : '') + (prog ? '，' + prog : '');
    return { playing: playing, label: label, aria: aria, pct: pct, prog: prog, hasProg: dur > 0 || pos > 0 };
  }
  function abContinueHtml(it) {
    const a = it.a, t = it.t;
    const v = abContinueView(it, null);
    const initial = initialOf(a);
    const art = a.cover
      ? '<img class="cover-img" loading="lazy" decoding="async" src="' + esc(a.cover) + '" alt="">'
      : '<span class="rings"><i></i><i></i><i></i></span><span class="card-char' + (initial.length > 2 ? ' word' : '') + '">' + esc(initial) + '</span>';
    return '<button type="button" class="ab-continue" data-act="ab-continue" data-id="' + esc(a.id) + '" data-tid="' + esc(t.id) + '" aria-label="' + esc(v.aria) + '">' +
      '<span class="card-cover ab-cont-cov' + (a.cover ? ' has-photo' : '') + '" style="' + U.coverVars(a.seed) + '">' + art + '</span>' +
      '<span class="ab-cont-in">' +
        '<span class="ab-cont-k">' + icon('clock') + '继续收听</span>' +
        '<span class="ab-cont-t">' + esc(a.title || '') + '</span>' +
        '<span class="ab-cont-e">' + esc(t.title || '') + '</span>' +
        (v.hasProg ? '<span class="ab-cont-p"><span class="ab-cont-bar"><i style="width:' + v.pct + '%"></i></span><span class="ab-cont-time">' + esc(v.prog) + '</span></span>' : '') +
      '</span>' +
      '<span class="ab-cont-btn">' + icon(v.playing ? 'pause' : 'play') + '<em>' + v.label + '</em></span>' +
    '</button>';
  }
  /* 同一张专辑的卡片原地刷新：只改按钮图标/文案、aria-label 与进度，不替换外层按钮（保留键盘焦点） */
  function abContinuePatch(btn, it) {
    const v = abContinueView(it, null);
    btn.setAttribute('aria-label', v.aria);
    const act = btn.querySelector('.ab-cont-btn');
    if (act) act.innerHTML = icon(v.playing ? 'pause' : 'play') + '<em>' + v.label + '</em>';
    const row = btn.querySelector('.ab-cont-p');
    if (row && v.hasProg) {
      const bar = row.querySelector('.ab-cont-bar i');
      const time = row.querySelector('.ab-cont-time');
      if (bar) bar.style.width = v.pct + '%';
      if (time) time.textContent = v.prog;
      return true;
    }
    return !row && !v.hasProg;   /* 结构没变（一直无进度行）才原地刷；否则重建整卡 */
  }
  function abContinueInner(sel, B) {
    if (!sel || !sel.albums || !B || B.foreign) return '';   /* 只读浏览别的库不借用当前库的播放进度 */
    const it = abContinueOf(sel.albums);
    return it ? abContinueHtml(it) : '';
  }
  function abTabsHtml(groups, sel) {
    return '<div class="ab-tabs" role="tablist" aria-label="有声书分类">' +
      groups.map(function (g) {
        const on = !!sel && g.id === sel.id;
        return '<button type="button" class="ab-tab' + (on ? ' on' : '') + '" role="tab" aria-selected="' + (on ? 'true' : 'false') + '" tabindex="' + (on ? '0' : '-1') + '" data-act="ab-tab" data-id="' + esc(g.id) + '">' + esc(g.label) + '</button>';
      }).join('') +
    '</div>';
  }
  function abGridPartHtml(sel, B) {
    const pg = ABV.batch(sel.albums, 0, GRID_BATCH);
    return '<div class="ab-grid">' + abCardsHtml(pg.items, B) + '</div>' +
      (pg.rest > 0 ? '<div class="grid-more" data-ab-more><button type="button" class="btn" data-act="ab-more">加载更多（还有 ' + pg.rest + ' 个）</button></div>' : '');
  }
  function abBodyHtml(info, B) {
    const cols = homeCols(0);
    homeColsNow = cols;
    const groups = abGroups(info);
    const sel = abActiveGroup(groups);
    if (!groups.length || !sel) {
      return '<div class="empty"><div class="empty-art">' + icon('headphones') + '</div>' +
        '<h3>这里还没有有声书</h3><p>把有声书专辑放进资源库后重新扫描，就会出现在这里。</p></div>';
    }
    return '<div class="ab-page ab-local-page" style="--ab-cols:' + cols + '">' +
      abTabsHtml(groups, sel) +
      '<div data-ab-cont>' + abContinueInner(sel, B) + '</div>' +
      '<div class="ab-grid-wrap">' + abGridPartHtml(sel, B) + '</div>' +
    '</div>';
  }
  /* 切分类只改选中态 / 继续收听 / 网格；标签行 DOM 不重建，横向滚动位置和焦点都保留 */
  function abTabSwitch(id) {
    state.abTab = id;
    const k = audiobookInfo();
    const sel = abActiveGroup(abGroups(k.info));
    const page = refs.view && refs.view.querySelector('.ab-local-page');
    if (!sel || !page) { paintAbSearch(); return; }
    U.$$('.ab-tab', page).forEach(function (btn) {
      const on = btn.dataset.id === sel.id;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      btn.tabIndex = on ? 0 : -1;
    });
    const ch = page.querySelector('[data-ab-cont]');
    if (ch) ch.innerHTML = abContinueInner(sel, k.B);
    const gw = page.querySelector('.ab-grid-wrap');
    if (gw) {
      gw.innerHTML = abGridPartHtml(sel, k.B);
      observeCards(gw, true);
      applyPlayingState(gw);
    }
    if (refs.view) refs.view.scrollTop = 0;
  }
  /* 大分类「加载更多」：续取下一批卡片追加到现有网格，不重建已画好的 */
  function appendAbMore() {
    const wrap = refs.view && refs.view.querySelector('.ab-grid-wrap');
    const host = wrap && wrap.querySelector('.ab-grid');
    if (!host) return;
    const k = audiobookInfo();
    const sel = abActiveGroup(abGroups(k.info));
    if (!sel) return;
    const pg = ABV.batch(sel.albums, host.children.length, GRID_BATCH);
    if (!pg.items.length) return;
    host.insertAdjacentHTML('beforeend', abCardsHtml(pg.items, k.B));
    const more = wrap.querySelector('[data-ab-more]');
    if (more) {
      const btn = more.querySelector('button');
      if (pg.rest > 0 && btn) btn.textContent = '加载更多（还有 ' + pg.rest + ' 个）';
      else more.remove();
    }
    observeCards(host, true);
    applyPlayingState(host);
  }
  /* 播放中每秒刷新进度：只有卡片正好对应当前播放的那一集，才用播放器的实时时间 */
  function abContinueLivePaint(host) {
    const btn = host && host.querySelector('.ab-continue');
    if (!btn || !P.current || !P.media || !P.media.src) return;
    if (btn.dataset.tid !== String(P.current.id)) return;
    const row = btn.querySelector('.ab-cont-p');
    if (!row) return;
    const dur = Number(P.media.duration) > 0 ? Number(P.media.duration) : 0;
    const pos = Math.max(0, Number(P.media.currentTime) || 0);
    if (dur <= 0) return;
    const pct = Math.max(0, Math.min(100, Math.round(pos * 100 / dur)));
    const bar = row.querySelector('.ab-cont-bar i');
    const time = row.querySelector('.ab-cont-time');
    if (bar) bar.style.width = pct + '%';
    if (time) time.textContent = '已听 ' + fmtT(pos) + ' / ' + fmtT(dur);
  }
  /* 播放状态 / 换集 / 进度刷新：只刷新继续收听卡片，不重绘整页；同一专辑走原地更新 */
  function paintAbContinue(live) {
    if (state.view !== 'audiobook' || state.q || state.abSearchOpen) return;
    const host = refs.view && refs.view.querySelector('[data-ab-cont]');
    if (!host) return;
    if (live) { abContinueLivePaint(host); return; }
    const k = audiobookInfo();
    const sel = abActiveGroup(abGroups(k.info));
    const it = sel && k.B && !k.B.foreign ? abContinueOf(sel.albums) : null;
    if (!it) { if (host.firstChild) host.innerHTML = ''; return; }
    const cur = host.querySelector('.ab-continue');
    if (cur && cur.dataset.id === String(it.a.id)) {
      if (abContinuePatch(cur, it)) { abContinueLivePaint(host); return; }
    }
    host.innerHTML = abContinueHtml(it);
    abContinueLivePaint(host);
  }
  function abSearchResultsHtml(B) {
    const q = String(state.abQ || '').trim();
    const cols = homeCols(0);
    homeColsNow = cols;
    if (!B || !B.model) {
      return '<div class="empty"><div class="empty-art">' + icon('search') + '</div>' +
        '<h3>当前有声书资源库还没有索引</h3><p>先切到该库扫描一次，再来搜索。</p></div>';
    }
    const raw = FM.lib.searchMusic(B.model, q, { showHidden: !!state.showHidden });
    const albums = raw.albums.slice(0, AB_SEARCH_ALBUM_CAP);
    const tracks = raw.tracks.slice(0, AB_SEARCH_TRACK_CAP);
    if (!raw.albumCount && !raw.trackCount) {
      return '<div class="empty"><div class="empty-art">' + icon('search') + '</div>' +
        '<h3>没有找到相关内容</h3><p>在「' + esc(browseName(B)) + '」里没有匹配的专辑或单集，换个关键词试试。</p></div>';
    }
    const parts = [];
    if (raw.albumCount) parts.push(raw.albumCount + ' 个专辑');
    if (raw.trackCount) parts.push(raw.trackCount + ' 集');
    const truncated = raw.albumCount > albums.length || raw.trackCount > tracks.length;
    const cardOpts = { hideLib: true, hideFav: true, browseLib: B.foreign ? B.libId : '' };
    let html = '<div class="ab-page ab-search-page" style="--ab-cols:' + cols + '">' +
      '<div class="ab-search-meta">在「' + esc(browseName(B)) + '」找到 ' + esc(parts.join(' · ')) +
        (truncated ? ' · 仅显示部分结果' : '') + '</div>';
    if (albums.length) {
      html += '<section class="ab-sec"><header class="ab-sec-head">' +
        '<h2 class="ab-sec-title">专辑<span class="ab-search-n">' + raw.albumCount + '</span></h2></header>' +
        '<div class="ab-grid">' + albums.map(function (a) { return albumCard(a, cardOpts); }).join('') + '</div></section>';
    }
    if (tracks.length) {
      html += '<section class="ab-sec"><header class="ab-sec-head">' +
        '<h2 class="ab-sec-title">单集<span class="ab-search-n">' + raw.trackCount + '</span></h2></header>' +
        '<div class="hist-list">' + tracks.map(function (t) {
          const alb = B.model.album ? B.model.album(t.albumId) : null;
          const opts = B.foreign
            ? { foreign: true, libId: B.libId, self: false, album: alb, albumTitle: alb ? alb.title : '' }
            : { album: alb };
          return flatTrack(t, opts);
        }).join('') + '</div></section>';
    }
    html += '</div>';
    return html;
  }
  function paintAbSearch() {
    if (state.view !== 'audiobook' || state.q) return;
    const host = refs.view && refs.view.querySelector('[data-ab-results]');
    if (!host) return;
    const k = audiobookInfo();
    host.innerHTML = abResultsInnerHtml(k);
    observeCards(host, true);
    applyPlayingState(host);
  }
  function scheduleAbSearch() {
    if (abSearchTimer) { clearTimeout(abSearchTimer); abSearchTimer = 0; }
    const kw = String(state.abInput || '').trim();
    if (!kw) {
      state.abQ = '';
      paintAbSearch();
      return;
    }
    abSearchTimer = setTimeout(function () {
      abSearchTimer = 0;
      if (state.view !== 'audiobook' || state.q) return;
      state.abQ = String(state.abInput || '').trim();
      paintAbSearch();
    }, 180);
  }
  function submitAbSearch() {
    if (abSearchTimer) { clearTimeout(abSearchTimer); abSearchTimer = 0; }
    const q = String(state.abInput || '').trim();
    state.abQ = q;
    if (q) { FM.search.history.push(q); paintSearchHint(); }
    paintAbSearch();
  }
  function clearAbSearch() {
    if (abSearchTimer) { clearTimeout(abSearchTimer); abSearchTimer = 0; }
    state.abInput = '';
    state.abQ = '';
    const inp = refs.view && refs.view.querySelector('[data-ab-search-input]');
    if (inp) { inp.value = ''; try { inp.focus(); } catch (e) {} }
    const clear = refs.view && refs.view.querySelector('[data-act="ab-search-clear"]');
    if (clear) clear.hidden = true;
    paintAbSearch();
  }
  /* 头部搜索按钮（在线 / 本地共用）：本地视图打开页内搜索页，再点一次或取消回到分类浏览 */
  function openAbSearch() {
    if (state.view !== 'audiobook' || state.q) return;
    if (state.abSearchOpen) { closeAbSearch(); return; }
    const k = audiobookInfo();
    if (!k.info) { toast('当前有声书来源库还没有索引，请先切到该库扫描', 'warn'); return; }
    if (abSearchTimer) { clearTimeout(abSearchTimer); abSearchTimer = 0; }
    state.abSearchOpen = true;
    state.abInput = '';
    state.abQ = '';
    renderMain({ quiet: true });
    if (refs.view) refs.view.scrollTop = 0;
    const inp = refs.view && refs.view.querySelector('[data-ab-search-input]');
    if (inp && !isPhone()) { try { inp.focus(); } catch (e) {} }
  }
  function closeAbSearch() {
    if (abSearchTimer) { clearTimeout(abSearchTimer); abSearchTimer = 0; }
    state.abSearchOpen = false;
    state.abInput = '';
    state.abQ = '';
    if (state.view !== 'audiobook' || state.q) return;
    renderMain({ quiet: true });
    if (refs.view) refs.view.scrollTop = 0;
  }

  function viewAudiobook() {
    const k = audiobookInfo();
    const B = k.B;
    const wrap = U.el('div');
    if (B.foreign && B.libId) wrap.dataset.browse = B.libId;
    const xhead = (FM.xmlyUI && FM.xmlyUI.channelHead) ? FM.xmlyUI.channelHead('local') : '';
    if (!k.info) {
      wrap.innerHTML = xhead + abNoIndexHtml(B);
      bindAbScan(wrap, B);
      return wrap;
    }
    const info = k.info;
    /* 头部搜索按钮进入页内搜索页（不常驻搜索栏）：搜索页独立于分类空态 */
    if (state.abSearchOpen) {
      wrap.innerHTML = xhead + abSearchPageHtml(k);
      return wrap;
    }
    if (!info.secs.length) {
      wrap.innerHTML = xhead + '<div class="empty"><div class="empty-art">' + icon('headphones') + '</div>' +
        '<h3>' + esc(B.foreign ? '「' + browseName(B) + '」里没有有声书' : '这里还没有有声书') + '</h3>' +
        '<p>把有声书专辑放进资源库后重新扫描，就会出现在这里。</p></div>';
      return wrap;
    }
    wrap.innerHTML = xhead + '<div data-ab-results>' + abBodyHtml(info, B) + '</div>';
    return wrap;
  }

  function abcatPills(a, sec) {
    const out = [];
    if (sec && sec.id !== '__all' && sec.name) out.push({ t: sec.name, on: true });
    const tags = a.tags || [];
    for (let i = 0; i < tags.length && out.length < 3; i++) {
      const t = tags[i];
      if (!t) continue;
      if (out.some(function (x) { return x.t === t; })) continue;
      out.push({ t: t, on: false });
    }
    return out.map(function (x) {
      return '<span class="abcat-pill' + (x.on ? ' on' : '') + '">' + esc(x.t) + '</span>';
    }).join('');
  }
  function abcatMeta(a) {
    const bits = [];
    if (a.count) bits.push(a.count + ' 集');
    if (a.duration > 0) bits.push(fmtD(a.duration));
    return bits.join(' · ');
  }
  function abcatRowHtml(a, sec, browseLib) {
    const initial = initialOf(a);
    const cover = a.cover || (browseLib && FM.covers ? FM.covers.forAlbum(a, browseLib) : null);
    const art = cover
      ? '<img class="cover-img" loading="lazy" decoding="async" src="' + esc(cover) + '" alt="">'
      : '<div class="rings"><i></i><i></i><i></i></div><span class="card-char' + (initial.length > 2 ? ' word' : '') + '">' + esc(initial) + '</span>';
    const pills = abcatPills(a, sec);
    const meta = abcatMeta(a);
    const metaHtml = (pills || meta)
      ? '<span class="abcat-meta">' +
          (pills ? '<span class="abcat-tags">' + pills + '</span>' : '') +
          (meta ? '<span class="abcat-num">' + meta + '</span>' : '') +
        '</span>'
      : '';
    return '<button type="button" class="abcat-row" data-act="open-album" data-id="' + esc(a.id) + '"' +
      (browseLib ? ' data-browse="' + esc(browseLib) + '"' : '') + '>' +
      '<span class="card-cover abcat-cov' + (cover ? ' has-photo' : '') + (a.hidden ? ' is-hidden' : '') + '" style="' + U.coverVars(a.seed) + '">' + art +
        (a.hidden ? '<span class="card-hidden" title="已隐藏">' + icon('eye-off') + '</span>' : '') +
      '</span>' +
      '<span class="abcat-info">' +
        '<span class="abcat-name">' + esc(a.title || '') + '</span>' +
        metaHtml +
      '</span>' +
    '</button>';
  }
  function abcatHeadHtml(title, count) {
    return '<div class="abcat-head">' +
      '<button type="button" class="abcat-back" data-act="abcat-back" aria-label="返回" title="返回">' + icon('chevron') + '</button>' +
      '<h2 class="abcat-title">' + esc(title || '有声书') + '</h2>' +
      (count ? '<span class="abcat-count">' + count + ' 个专辑</span>' : '') +
    '</div>';
  }
  function abcatMoreHtml(rest) {
    return '<div class="grid-more abcat-more"><button type="button" class="btn" data-act="abcat-more-rows">加载更多（还有 ' + rest + ' 个）</button></div>';
  }
  function paintAbcatMoreLabel() {
    const box = refs.view.querySelector('.abcat-more');
    if (!box) return;
    const host = refs.view.querySelector('.abcat-list');
    const rest = (abcatTail && host) ? Math.max(0, abcatTail.length - host.children.length) : 0;
    if (!rest) { box.remove(); return; }
    const btn = box.querySelector('button');
    if (btn) btn.textContent = '加载更多（还有 ' + rest + ' 个）';
  }
  /* 分类全部页分批追加：只往现有 .abcat-list 里塞新行，不重建已经画好的那些 */
  function appendAbcatRows() {
    if (!abcatTail || !abcatRowOpts || state.view !== 'abcat') return;
    const host = refs.view.querySelector('.abcat-list');
    if (!host) { abcatTail = null; return; }
    const shown = host.children.length;
    const next = abcatTail.slice(shown, shown + GRID_BATCH);
    if (!next.length) { abcatTail = null; paintAbcatMoreLabel(); return; }
    const tmp = document.createElement('div');
    tmp.innerHTML = next.map(function (a) {
      return abcatRowHtml(a, abcatRowOpts.sec, abcatRowOpts.browseLib);
    }).join('');
    const frag = document.createDocumentFragment();
    while (tmp.firstChild) frag.appendChild(tmp.firstChild);
    host.appendChild(frag);
    state.gridShown = shown + next.length;
    if (shown + next.length >= abcatTail.length) abcatTail = null;
    paintAbcatMoreLabel();
  }

  function viewAudiobookCat() {
    const k = audiobookCatInfo();
    const B = k.B;
    const sec = k.sec;
    const wrap = U.el('div');
    if (B.foreign && B.libId) wrap.dataset.browse = B.libId;
    let body;
    if (!k.info) {
      body = abNoIndexHtml(B);
      abcatTail = null;
      abcatRowOpts = null;
    } else if (!sec || !sec.albums.length) {
      body = '<div class="empty"><div class="empty-art">' + icon('headphones') + '</div>' +
        '<h3>这个分类里还没有专辑</h3><p>可能分类已被删除，或专辑都移走了。</p></div>';
      abcatTail = null;
      abcatRowOpts = null;
    } else {
      const browseLib = B.foreign ? B.libId : '';
      const rows = sec.albums;
      const shown = Math.min(rows.length, state.gridShown || GRID_BATCH);
      state.gridShown = shown;
      abcatRowOpts = { sec: sec, browseLib: browseLib };
      abcatTail = rows.length > shown ? rows : null;
      body = '<div class="abcat-list">' +
        rows.slice(0, shown).map(function (a) { return abcatRowHtml(a, sec, browseLib); }).join('') +
        '</div>' +
        (abcatTail ? abcatMoreHtml(rows.length - shown) : '');
    }
    wrap.innerHTML = '<div class="abcat-wrap">' +
      abcatHeadHtml(sec ? sec.name : '有声书', sec ? sec.albums.length : 0) +
      body + '</div>';
    bindAbScan(wrap, B);
    return wrap;
  }

  /* ── 广播（云听在线电台）──
     目录/节目单/回听经本地代理取云听元数据；直播线路 = 云听各码率 + 央广公开直链（互备）。
     布局：中央台/地方台分段，电台列表（台标 + 台名 + 当前节目）竖向滚动；
     点电台直接起播并展开全屏播放页（复用有声书那套），播放页/底栏的列表键打开节目单与回听 */
  function fmtHM(ms) {
    const d = new Date(Number(ms) || 0);
    return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  }
  function dateStr(off) {
    const d = new Date(Date.now() - (off || 0) * 86400000);
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }
  function radioPlayingId() {
    const c = FM.player.current;
    return (c && c.radio) ? c.id : '';
  }
  /* 列表副标题：接口给的 subtitle 是「正在直播：节目名」，列表里只留节目名，干净些 */
  function radioSubText(st) {
    const raw = String((st && st.sub) || '').trim();
    /* 补充台（喜马拉雅）没有节目单数据，别写「暂无节目单」误导成台里没排播 */
    if (!raw) return (st && st.source === 'xm') ? '喜马拉雅直播 · 64k' : '暂无节目单';
    if (raw.indexOf('正在直播') === 0) {
      return raw.replace(/^正在直播[：:]\s*/, '').trim() || '正在直播';
    }
    return raw;
  }
  /* 播放条/播放页副标题：跟列表同一套文案，直播兜底「直播中」 */
  function radioLiveSub(t) {
    const raw = String((t && t.sub) || '').trim();
    if (!raw) return '直播中';
    if (raw.indexOf('正在直播') === 0) {
      return raw.replace(/^正在直播[：:]\s*/, '').trim() || '直播中';
    }
    return raw;
  }
  /* 手机端电台底栏文案：徽标 + 标题（节目名）+ 副标题（台名 + 时段），
     与有声书 / 影视 / 音乐共用同一套标题-副标题结构。
     没有排播（没有有效节目或时段）时标题回退台名、副标题显示「正在直播」。 */
  function radioBarInfo(t) {
    const st = (t && t.station) || {};
    const station = String(st.title || (t && t.title) || '').trim();
    function cleanName(s) {
      s = String(s || '').trim();
      if (!s || s === '直播中' || s === '正在直播' || /^暂无节目单/.test(s)) return '';
      return s.replace(/^正在直播[：:]\s*/, '').trim();
    }
    const prog = t && t.prog;
    const name = cleanName(prog && prog.name);
    const start = Number(prog && prog.start) || 0;
    const end = Number(prog && prog.end) || 0;
    const range = (start > 0 && end > start) ? (fmtHM(start) + '-' + fmtHM(end)) : '';
    if (t && t.live) {
      if (name && range) return { back: false, title: name, station: station, time: range };
      return { back: false, title: station || '正在直播', station: '', time: '正在直播' };
    }
    return {
      back: true,
      title: name || cleanName(t && t.title) || '节目回听',
      station: station,
      time: range
    };
  }
  /* 从当前广播曲目取台信息：播放页里的「节目单/回听」入口要用 */
  function radioStationOf(t) {
    if (!t || !t.radio) return null;
    if (t.station && t.station.id) return t.station;
    return {
      id: String(t.id || '').replace(/^radio:/, '').split(':')[0],
      title: t.live ? t.title : (t.sub || ''),
      sub: t.live ? (t.sub || '') : '',
      image: t.image || '',
      province: ''
    };
  }

  /* 广播起播统一走电台播放页模块（js/radiopage.js）：直播线路 / 当天节目队列 / 回听切档都在那边。
     旧弹层里的点选（最近收听、节目单）仍从这两个入口走，播起来后直接进电台播放页，不再展开通用播放页 */
  function playRadioLive(st, opts) {
    return Promise.resolve(RP.playLive(st, {})).then(function (ok) {
      if (ok && opts && opts.open) RP.openStation(st, { autoplay: false });
      return ok;
    });
  }
  function playRadioBack(st, prog, opts) {
    const ok = RP.playBack(st, prog);
    if (ok && opts && opts.open) RP.openStation(st, { autoplay: false });
    return ok;
  }
  /* 底栏 / 播放页的上一集·下一集：电台按节目队列切档，有声书保持原逻辑 */
  function stepPrevNext(dir) {
    /* 滑动切歌正在提交（滑动动画 / 等新曲取源）：忽略外部上一首·下一首，避免一次滑动跨过两首 */
    if (mpSwipeSwitching) return;
    const t = P.current;
    if (t && t.radio && RP) { RP.step(dir); return; }
    if (dir < 0) P.prev(); else P.next();
  }
  /* 直播/回听一切换，就把列表里的「正在播放」高亮挪到新台（注册一次，视图不在时查询为空）。
     高亮按电台 ID 算：回听曲目 id 带节目号，和列表行的 radio:<台号> 不能直接比 */
  FM.player.on('track', function () {
    const st = radioStationOf(FM.player.current);
    const sid = st ? String(st.id) : '';
    document.querySelectorAll('.radio-row').forEach(function (row) {
      row.classList.toggle('playing', !!sid && row.dataset.rsid === sid);
    });
  });

  /* 底部「播放列表」弹层：今天的节目单 + 最近收听，样式对齐云听的底部抽屉 */
  function openRadioSheet(st) {
    const body = U.el('div', { class: 'radio-sheet' });
    body.innerHTML =
      '<div class="rs-grab" aria-hidden="true"></div>' +
      '<div class="rs-tabs" role="tablist">' +
        '<button type="button" class="rs-tab on" data-tab="list" role="tab" aria-selected="true">播放列表</button>' +
        '<button type="button" class="rs-tab" data-tab="recent" role="tab" aria-selected="false">最近收听</button>' +
      '</div>' +
      '<div class="rs-body radio-sheet-body" role="tabpanel"></div>';
    const m = openModal({ head: false, body: body, cls: 'radio-sheet-modal', maskCls: 'radio-sheet-mask', actions: [] });
    const listEl = body.querySelector('.radio-sheet-body');
    let curList = [];
    let token = 0;

    function progRow(p, i, now) {
      const onAir = now >= p.start && now < p.end;
      const past = p.end <= now;
      const playable = onAir || (past && !!p.url);
      const range = fmtHM(p.start) + '至' + fmtHM(p.end);
      let sub;
      if (onAir) {
        sub = '<span class="rs-live">直播中</span><span class="rs-time">' + esc(range) + '</span>';
      } else if (past) {
        sub = (p.url ? '<span class="rs-tag">回听</span>' : '<span class="rs-tag off">无回听</span>') +
          '<span class="rs-time">' + esc(range) + '</span>';
      } else {
        sub = '<span class="rs-time">' + esc(range) + '</span>';
      }
      const num = onAir ? '<span class="rs-eq" aria-hidden="true"><i></i><i></i><i></i></span>' : String(i + 1);
      return '<button type="button" class="rs-row' + (onAir ? ' on-air' : '') + (past && !onAir ? ' past' : '') +
        (playable ? '' : ' off') + '" data-i="' + i + '"' + (playable ? '' : ' disabled') + '>' +
        '<span class="rs-num">' + num + '</span>' +
        '<span class="rs-main">' +
          '<span class="rs-name">' + esc(p.name || '') + '</span>' +
          '<span class="rs-sub">' + sub + '</span>' +
        '</span>' +
      '</button>';
    }

    async function loadList() {
      const my = ++token;
      listEl.innerHTML = '<div class="rs-state"><i class="rs-spin" aria-hidden="true"></i><span>正在加载节目单…</span></div>';
      try { curList = await FM.ytradio.programs(st.id, dateStr(0)); }
      catch (e) {
        curList = [];
        if (!m.mask.isConnected || my !== token) return;
        listEl.innerHTML = '<div class="rs-state err"><span>节目单加载失败：' + esc(e.message || '网络异常') + '</span>' +
          '<button type="button" class="rs-retry">重试</button></div>';
        return;
      }
      if (!m.mask.isConnected || my !== token) return;
      if (!curList.length) {
        listEl.innerHTML = '<div class="rs-empty">' + icon('empty-box') + '<span>暂无节目单</span></div>';
        return;
      }
      const now = Date.now();
      listEl.innerHTML = curList.map(function (p, i) { return progRow(p, i, now); }).join('');
      const rows = listEl.querySelectorAll('.rs-row');
      let focus = listEl.querySelector('.rs-row.on-air');
      if (!focus) {
        /* 没有正在直播的节目（空档或当天已播完）：优先停在最近的下一档，全播完则停在最后一条 */
        for (let i = 0; i < rows.length; i++) {
          if (!rows[i].classList.contains('past')) { focus = rows[i]; break; }
        }
        if (!focus && rows.length) focus = rows[rows.length - 1];
      }
      if (focus && focus.scrollIntoView) focus.scrollIntoView({ block: 'center' });
    }

    function loadRecent() {
      ++token;
      const rs = FM.ytradio.recent();
      if (!rs.length) {
        listEl.innerHTML = '<div class="rs-state"><span>还没有收听记录，点电台开始听广播</span></div>';
        return;
      }
      listEl.innerHTML = rs.map(function (r, i) {
        const sub = String(r.sub || '').trim().replace(/^正在直播[：:]\s*/, '') || '正在直播';
        const logo = r.image
          ? '<span class="rs-logo"><img loading="lazy" src="' + esc(r.image) + '" alt=""></span>'
          : '<span class="rs-logo"><b>' + esc(String(r.title || '台').slice(0, 1)) + '</b></span>';
        return '<button type="button" class="rs-row rs-recent" data-i="' + i + '">' +
          logo +
          '<span class="rs-main">' +
            '<span class="rs-name">' + esc(r.title || '电台') + '</span>' +
            '<span class="rs-sub"><span class="rs-tag">直播</span><span class="rs-recent-sub">' + esc(sub) + '</span></span>' +
          '</span>' +
        '</button>';
      }).join('');
    }

    body.addEventListener('click', function (e) {
      const tabBtn = e.target.closest('.rs-tab');
      if (tabBtn) {
        body.querySelectorAll('.rs-tab').forEach(function (b) {
          b.classList.toggle('on', b === tabBtn);
          b.setAttribute('aria-selected', b === tabBtn ? 'true' : 'false');
        });
        if (tabBtn.dataset.tab === 'list') loadList(); else loadRecent();
        return;
      }
      if (e.target.closest('.rs-retry')) { loadList(); return; }
      const row = e.target.closest('.rs-row');
      if (!row || row.disabled || row.classList.contains('loading')) return;
      if (row.classList.contains('rs-recent')) {
        const r = FM.ytradio.recent()[Number(row.dataset.i)];
        if (!r) return;
        row.classList.add('loading');
        /* 最近收听只存台号/省份：线路现取在 playRadioLive 里做（key 有时效），
           取不到就靠央广备选线路兜底；取到并起播后再收弹层，失败保留弹层 */
        Promise.resolve(playRadioLive(
          { id: r.id, title: r.title, sub: r.sub || '', image: r.image || '', province: r.province || '', ytUrls: [] },
          { open: true }
        )).then(function (ok) {
          row.classList.remove('loading');
          if (ok) m.close();
        }, function () { row.classList.remove('loading'); });
        return;
      }
      const p = curList[Number(row.dataset.i)];
      if (!p) return;
      const now = Date.now();
      const onAir = now >= p.start && now < p.end;
      row.classList.add('loading');
      Promise.resolve(onAir ? playRadioLive(st, { open: true }) : playRadioBack(st, p, { open: true }))
        .then(function (ok) {
          row.classList.remove('loading');
          if (ok) m.close();
        }, function () { row.classList.remove('loading'); });
    });

    loadList();
    return m;
  }

  /* 广播正在播时，底栏 / 播放页的「列表」键打开该台节目单（节目单 / 最近收听 / 回听）；
     有声书仍走播放队列 */
  function openProgramSheetOfCurrent() {
    const st = radioStationOf(FM.player.current);
    if (!st) return false;
    /* 已经在这个台的播放页：桌面端直接滚到右栏节目单；手机端页面不内嵌长列表，改用节目单弹层 */
    if (RP && RP.isMountedFor(st.id) && state.view === 'radio' && state.radioId === String(st.id)) {
      if (window.innerWidth >= 980) RP.scrollToPrograms();
      else if (RP.openProgramsPage) RP.openProgramsPage();
      else openRadioSheet(st);
      return true;
    }
    openRadioSheet(st);
    return true;
  }

  /* ── 地方台重构（参考云听）：分类图标行 + 热播榜首页 + 分类/本地/全部地方台子页 ── */
  /* 子路由保留字（与电台数字 id 不冲突）：#/radio/local|news|traffic|music|browse */
  const RADIO_SUB_TITLES = { local: '本地台', news: '新闻台', traffic: '交通台', music: '音乐台', browse: '全部地方台' };
  const RADIO_CATS = [
    { key: 'local', label: '本地台', ic: 'cat-local', bg: '#fdf2d0' },
    { key: 'news', label: '新闻台', ic: 'cat-news', bg: '#fdefe2' },
    { key: 'traffic', label: '交通台', ic: 'cat-traffic', bg: '#e9fbee' },
    { key: 'music', label: '音乐台', ic: 'cat-music', bg: '#d9eefd' },
    { key: 'browse', label: '全部电台', ic: 'cat-radio', bg: '#fceee9' }
  ];
  /* 省份 → 拼音首字母（固定 31 省，全部地方台浏览页分组用） */
  const PROV_INITIAL = {
    '安徽': 'A', '北京': 'B', '重庆': 'C', '福建': 'F', '甘肃': 'G', '广东': 'G', '广西': 'G', '贵州': 'G',
    '海南': 'H', '河北': 'H', '河南': 'H', '黑龙江': 'H', '湖北': 'H', '湖南': 'H', '吉林': 'J', '江苏': 'J',
    '江西': 'J', '辽宁': 'L', '内蒙古': 'M', '宁夏': 'N', '青海': 'Q', '山东': 'S', '山西': 'S', '陕西': 'S',
    '上海': 'S', '四川': 'S', '天津': 'T', '西藏': 'X', '新疆': 'X', '新疆兵团': 'X', '云南': 'Y', '浙江': 'Z'
  };
  /* ── 本地台选省 ──
     口径：
       1) 用户在「全部地方台」里手动选过 → 用用户选的（显式选择优先）；
       2) 否则用 IP 定位到的省；
       3) 定位不到 → 湖北省（约定好的默认值）。
     定位结果落盘，下次进页面不用再等定位接口。 */
  const RADIO_LOCAL_FALLBACK = { code: '420000', name: '湖北' };

  /* 用户手动选的省（空 = 没选过，走定位）。
     用独立的键 radio.localPick，不复用旧的 radio.localProv：
     旧键在「全部地方台」页打开时会被自动写入，等于没选也变成了「选过」，
     那样定位就永远不生效了。 */
  function radioLocalOverride() {
    const code = String(FM.store.read('radio.localPick') || '');
    if (!code) return null;
    return { code: code, name: String(FM.store.read('radio.localPickName') || '') };
  }
  function radioSetLocal(code, name) {
    try {
      FM.store.write('radio.localPick', String(code || ''));
      FM.store.write('radio.localPickName', String(name || ''));
    } catch (e) {}
  }
  /* 清除手动选择，回到「跟随定位」 */
  function radioClearLocal() {
    try {
      FM.store.write('radio.localPick', '');
      FM.store.write('radio.localPickName', '');
    } catch (e) {}
  }

  /* 定位到的省：内存缓存 → 本地落盘 → 调定位接口 */
  let radioGeoCache = null;
  /* 同步读已保存的定位结果（不触发网络请求），给列表页先用已知省份立即请求 */
  function radioSavedGeo() {
    try {
      const g = FM.store.read('radio.geoProv', null);
      if (g && g.code && g.name) return { code: String(g.code), name: String(g.name) };
    } catch (e) {}
    return null;
  }
  async function radioGeoProv() {
    if (radioGeoCache) return radioGeoCache;
    const saved = radioSavedGeo();
    if (saved) {
      radioGeoCache = saved;
      return saved;
    }
    const at = await FM.ytradio.locateProvince();
    const out = {
      code: at.code || RADIO_LOCAL_FALLBACK.code,
      name: at.name || RADIO_LOCAL_FALLBACK.name
    };
    radioGeoCache = out;
    try { FM.store.write('radio.geoProv', out); } catch (e) {}
    return out;
  }
  /* 本地台当前该加载哪一省 */
  async function radioResolveLocal() {
    const ov = radioLocalOverride();
    if (ov) return ov;
    return await radioGeoProv();
  }

  /* 同步读（给不需要等待的场合用）：已定位就用定位值，否则给默认省 */
  function radioLocalProv() {
    const ov = radioLocalOverride();
    if (ov) return ov.code;
    try {
      const g = FM.store.read('radio.geoProv', null);
      if (g && g.code) return String(g.code);
    } catch (e) {}
    return RADIO_LOCAL_FALLBACK.code;
  }
  function radioLocalName() {
    const ov = radioLocalOverride();
    if (ov) return ov.name;
    try {
      const g = FM.store.read('radio.geoProv', null);
      if (g && g.name) return String(g.name);
    } catch (e) {}
    return RADIO_LOCAL_FALLBACK.name;
  }

  function provInitial(name) { return PROV_INITIAL[String(name || '')] || '#'; }

  let radioProvCache = null;
  async function radioProvinces() {
    if (radioProvCache) return radioProvCache;
    const raw = await FM.ytradio.provinces();
    radioProvCache = (Array.isArray(raw) ? raw : []).map(function (p) {
      if (!p) return null;
      const code = String(p.provinceCode != null ? p.provinceCode : (p.code || ''));
      const name = String(p.provinceName || p.name || '');
      return code && code !== '0' && name ? { code: code, name: name, letter: provInitial(name) } : null;
    }).filter(Boolean).sort(function (a, b) {
      if (a.letter !== b.letter) return a.letter < b.letter ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh-Hans-CN');
    });
    return radioProvCache;
  }

  /* 电台列表加载占位：骨架行，和真实行同结构同高度，数据回来直接替换，不显示加载文字 */
  function radioSkeletonHtml(n) {
    let html = '';
    for (let i = 0; i < (n || 8); i++) {
      html += '<div class="radio-row radio-skel-row" aria-hidden="true">' +
        '<span class="radio-skel-block radio-skel-img"></span>' +
        '<span class="radio-row-meta">' +
          '<span class="radio-skel-block radio-skel-name"></span>' +
          '<span class="radio-skel-block radio-skel-sub"></span>' +
        '</span>' +
      '</div>';
    }
    return html;
  }
  function radioRowHtml(st, i, playingId) {
    /* 补充台要标来源：同一列表里混着云听与喜马拉雅，不标用户分不清音质差异 */
    const srcTag = st.source === 'xm' ? '<span class="radio-tag xm">喜马拉雅</span>' : '';
    return '<button type="button" class="radio-row' + (String(playingId) === String(st.id) ? ' playing' : '') + '"' +
      ' data-i="' + i + '" data-rid="radio:' + esc(st.id) + '" data-rsid="' + esc(st.id) + '">' +
      '<span class="radio-row-img">' +
        (st.image ? '<img loading="lazy" src="' + esc(st.image) + '" alt="">' : icon('radio')) + '</span>' +
      '<span class="radio-row-meta">' +
        '<span class="radio-row-name">' + esc(st.title) + srcTag + '</span>' +
        '<span class="radio-row-sub">' + esc(radioSubText(st)) + '</span>' +
      '</span>' +
      '<span class="radio-row-live">' + icon('radio') + '直播中</span>' +
    '</button>';
  }
  /* fresh=true 时开播前强制重取一次线路（热播/分类榜来自 1h 聚合缓存，playUrl 的 key 可能过期）。
     大列表（如新闻榜 400 条）分批 append，避免弱 WebView 一帧解析过多节点卡顿 */
  const RADIO_ROW_CHUNK = 80;
  function bindRadioRows(listEl, list, fresh) {
    let shown = 0;
    listEl.onclick = function (e) {
      const row = e.target.closest('.radio-row');
      if (!row) return;
      const st = list[Number(row.dataset.i)];
      if (!st) return;
      RP.openStation(st, { autoplay: true, fresh: !!fresh });
    };
    if (!list.length) { listEl.innerHTML = ''; return; }
    (function appendChunk() {
      if (!listEl.isConnected) return;
      const playing = (radioStationOf(FM.player.current) || {}).id || '';
      const end = Math.min(list.length, shown + RADIO_ROW_CHUNK);
      let html = '';
      for (let i = shown; i < end; i++) html += radioRowHtml(list[i], i, playing);
      if (shown === 0) listEl.innerHTML = html;
      else listEl.insertAdjacentHTML('beforeend', html);
      shown = end;
      if (shown < list.length) setTimeout(appendChunk, 0);
    })();
  }
  function radioErrHtml(msg, retryLabel) {
    return '<div class="radio-loading">' + esc(msg) + ' <button class="chip r-retry">' + esc(retryLabel || '重试') + '</button></div>';
  }
  function wireRetry(rootEl, fn) {
    const r = rootEl.querySelector('.r-retry');
    if (r) r.onclick = fn;
  }
  /* 来源被关掉时的列表占位（设置 → 广播来源） */
  function radioSrcOffHtml() {
    const yt = FM.ytradio.sourceOn('yt'), xm = FM.ytradio.sourceOn('xm');
    const msg = (!yt && !xm) ? '广播来源已在设置中关闭（设置 → 广播来源）'
      : '云听来源已在设置中关闭（设置 → 广播来源）';
    return '<div class="radio-loading">' + esc(msg) + '</div>';
  }
  /* 子页外壳：桌面端显示页内「返回 + 标题」，手机端由壳层顶栏承担（见 paintTopbar），CSS 隐藏 .radio-subhead */
  function radioSubWrap(title) {
    const wrap = U.el('div', { class: 'radio-view radio-subview' });
    wrap.innerHTML =
      '<div class="radio-subhead">' +
        '<button type="button" class="radio-back" aria-label="返回">' + icon('chevron') + '</button>' +
        '<h2 class="radio-subtitle">' + esc(title) + '</h2>' +
      '</div>' +
      '<div class="radio-list">' + radioSkeletonHtml() + '</div>';
    const back = wrap.querySelector('.radio-back');
    if (back) back.onclick = function () { goBack(); };
    return wrap;
  }

  function viewRadio() {
    const wrap = U.el('div', { class: 'radio-view' });
    let scope = FM.store.read('radio.scope') || 'national';
    wrap.innerHTML =
      '<div class="radio-toolbar">' +
        '<div class="radio-tabs">' +
          '<button class="r-scope" data-scope="national">中央台</button>' +
          '<button class="r-scope" data-scope="local">地方台</button>' +
        '</div>' +
      '</div>' +
      '<div class="radio-panel"></div>';
    const panelEl = wrap.querySelector('.radio-panel');
    let loadSeq = 0;

    function paintTabs() {
      wrap.querySelectorAll('.r-scope').forEach(function (b) {
        b.classList.toggle('on', b.dataset.scope === scope);
      });
    }
    function catsHtml() {
      return '<div class="radio-cats">' + RADIO_CATS.map(function (it) {
        return '<button type="button" class="radio-cat-item" data-cat="' + it.key + '" style="--bg:' + it.bg + '">' +
          '<span class="radio-cat-ic">' + icon(it.ic) + '</span>' +
          '<span class="radio-cat-label">' + esc(it.label) + '</span></button>';
      }).join('') + '</div>';
    }

    async function load() {
      const seq = ++loadSeq;
      if (scope === 'national') {
        panelEl.innerHTML = '<div class="radio-list-head">全部电台</div>' +
          '<div class="radio-list">' + radioSkeletonHtml() + '</div>';
        const listEl = panelEl.querySelector('.radio-list');
        if (!FM.ytradio.sourceOn('yt')) { listEl.innerHTML = radioSrcOffHtml(); return; }
        let list;
        try { list = await FM.ytradio.stations({ meta: true }); }
        catch (e) {
          if (!wrap.isConnected || seq !== loadSeq) return;
          listEl.innerHTML = radioErrHtml('电台列表加载失败：' + (e.message || ''), '重试');
          wireRetry(listEl, load);
          return;
        }
        if (!wrap.isConnected || seq !== loadSeq) return;
        if (!list.length) { listEl.innerHTML = '<div class="radio-loading">暂时没有电台</div>'; return; }
        bindRadioRows(listEl, list, true);
        return;
      }
      /* 地方台首页：分类图标行 + 热播电台榜 */
      panelEl.innerHTML = catsHtml() +
        '<div class="radio-hot-head">热播电台榜</div>' +
        '<div class="radio-list">' + radioSkeletonHtml() + '</div>';
      panelEl.querySelectorAll('.radio-cat-item').forEach(function (b) {
        b.onclick = function () { go('#/radio/' + b.dataset.cat); };
      });
      const listEl = panelEl.querySelector('.radio-list');
      if (!FM.ytradio.sourceOn('yt')) { listEl.innerHTML = radioSrcOffHtml(); return; }
      let list;
      try { list = await FM.ytradio.radioHot({ meta: true }); }
      catch (e) {
        if (!wrap.isConnected || seq !== loadSeq) return;
        listEl.innerHTML = radioErrHtml('热播榜加载失败：' + (e.message || ''), '重试');
        wireRetry(listEl, load);
        return;
      }
      if (!wrap.isConnected || seq !== loadSeq) return;
      if (!list.length) { listEl.innerHTML = '<div class="radio-loading">暂无热播电台</div>'; return; }
      bindRadioRows(listEl, list, true);
    }

    wrap.querySelectorAll('.r-scope').forEach(function (b) {
      b.onclick = function () {
        if (b.dataset.scope === scope) return;
        scope = b.dataset.scope;
        FM.store.write('radio.scope', scope);
        paintTabs();
        load();
      };
    });
    paintTabs();
    load();
    return wrap;
  }

  function viewRadioCategory(title, categoryId) {
    const wrap = radioSubWrap(title);
    const listEl = wrap.querySelector('.radio-list');
    (async function () {
      if (!FM.ytradio.sourceOn('yt')) { listEl.innerHTML = radioSrcOffHtml(); return; }
      let list;
      try { list = await FM.ytradio.radioCat(categoryId, { meta: true }); }
      catch (e) {
        if (!wrap.isConnected) return;
        listEl.innerHTML = radioErrHtml((title || '电台') + '加载失败：' + (e.message || ''), '重试');
        wireRetry(listEl, function () { route(); });
        return;
      }
      if (!wrap.isConnected) return;
      if (!list.length) { listEl.innerHTML = '<div class="radio-loading">这个分类暂时没有电台</div>'; return; }
      bindRadioRows(listEl, list, true);
    })();
    return wrap;
  }

  function viewRadioLocal() {
    const wrap = radioSubWrap('本地台');
    const listEl = wrap.querySelector('.radio-list');
    let seq = 0;
    let loadedProv = '';

    async function load(at) {
      const my = ++seq;
      const prov = at.code;
      const pname = at.name;
      loadedProv = prov;
      const head = wrap.querySelector('.radio-subtitle');
      if (head) head.textContent = '本地台' + (pname ? ' · ' + pname : '');
      if (!FM.ytradio.sourceOn('yt') && !FM.ytradio.sourceOn('xm')) { listEl.innerHTML = radioSrcOffHtml(); return; }
      let list;
      /* 只取元数据（不带直播 URL）：服务端可缓存 1 小时，本地台打开快得多；
         起播时再单独取一次带 URL 的完整数据。 */
      try { list = await FM.ytradio.stations({ provinceCode: prov, meta: true, extra: true }); }
      catch (e) {
        if (!wrap.isConnected || my !== seq) return;
        listEl.innerHTML = radioErrHtml('本地台加载失败：' + (e.message || ''), '重试');
        wireRetry(listEl, function () { route(); });
        return;
      }
      if (!wrap.isConnected || my !== seq) return;
      list.forEach(function (st) { st.province = prov; });
      if (!list.length) {
        listEl.innerHTML = '<div class="radio-loading">' + esc(pname || '本地') + '暂时没有电台，可去「全部电台」切换省份</div>';
        return;
      }
      bindRadioRows(listEl, list, true);
    }

    (async function () {
      /* 先定省：用户选过用用户的，其次已存定位；
         都没有时最多等定位 1.5s，超时先用默认省把列表画出来，定位回来再校正，
         不再让外部 IP 定位接口（最坏 2×6s 超时）卡住整个列表。 */
      const ov = radioLocalOverride();
      if (ov) { await load(ov); return; }
      const saved = radioSavedGeo();
      if (saved) { await load(saved); return; }
      const geoP = radioResolveLocal();
      let geoTimer = 0;
      const at = await Promise.race([
        geoP,
        new Promise(function (resolve) {
          geoTimer = setTimeout(function () { resolve(null); }, 1500);
        })
      ]);
      if (geoTimer) clearTimeout(geoTimer);
      if (!wrap.isConnected) return;
      if (at) { await load(at); return; }
      await load(RADIO_LOCAL_FALLBACK);
      geoP.then(function (d) {
        if (!wrap.isConnected || radioLocalOverride()) return;
        if (!d || !d.code || d.code === loadedProv) return;
        radioGeoCache = null;
        route();
      }, function () {});
    })();

    /* 后台直连定位校准出更准的省份时，重画这一页 */
    FM.ytradio.setGeoCalibratedHandler(function (d) {
      if (!wrap.isConnected) return;
      if (radioLocalOverride()) return;        /* 用户手动选过就别改了 */
      if (!d || d.code === loadedProv) return;
      radioGeoCache = null;
      route();
    });
    return wrap;
  }

  /* 全部地方台浏览：左侧省份分组列表（A-Z 字母头），右侧选中省的电台；城市分组接口不提供，按约定省略 */
  function viewLocalBrowse() {
    const wrap = U.el('div', { class: 'radio-view radio-subview radio-browse' });
    wrap.innerHTML =
      '<div class="radio-subhead">' +
        '<button type="button" class="radio-back" aria-label="返回">' + icon('chevron') + '</button>' +
        '<h2 class="radio-subtitle">全部地方台</h2>' +
      '</div>' +
      '<div class="radio-browse-search">' +
        '<span class="radio-browse-ic">' + icon('search') + '</span>' +
        '<input class="radio-browse-input" type="search" placeholder="搜索省份" aria-label="搜索省份">' +
      '</div>' +
      '<div class="radio-browse-body">' +
        '<div class="radio-prov-list"><div class="radio-loading">正在加载…</div></div>' +
        '<div class="radio-prov-panel"><div class="radio-loading">选择省份查看电台</div></div>' +
      '</div>';
    const back = wrap.querySelector('.radio-back');
    if (back) back.onclick = function () { goBack(); };
    const provListEl = wrap.querySelector('.radio-prov-list');
    const panelEl = wrap.querySelector('.radio-prov-panel');
    const searchEl = wrap.querySelector('.radio-browse-input');
    let provs = [];
    let activeCode = radioLocalProv();
    let filter = '';
    let listSeq = 0;
    let pickedByUser = false;
    /* 「跟随定位」入口：本地台默认按所在省加载，手动选过别的省后可以一键改回来。
       按钮先按已知/默认省画出来，定位结果回来再更新文案，不阻塞右侧电台列表。 */
    const autoBtn = U.el('button', { class: 'radio-prov-auto', type: 'button' });
    autoBtn.onclick = function () {
      radioClearLocal();
      pickedByUser = false;
      if (!wrap.isConnected) return;
      const geo = radioSavedGeo() || RADIO_LOCAL_FALLBACK;
      loadProv(geo.code, geo.name, false);
    };

    function renderProvList() {
      const list = provs.filter(function (p) { return !filter || p.name.indexOf(filter) >= 0; });
      if (!list.length) {
        provListEl.innerHTML = '<div class="radio-browse-empty">没有匹配的省份</div>';
        return;
      }
      let html = '';
      let last = '';
      list.forEach(function (p) {
        if (p.letter !== last) { last = p.letter; html += '<div class="radio-prov-letter">' + esc(p.letter) + '</div>'; }
        html += '<button type="button" class="radio-prov-item' + (p.code === activeCode ? ' on' : '') + '"' +
          ' data-code="' + esc(p.code) + '" data-name="' + esc(p.name) + '">' + esc(p.name) + '</button>';
      });
      provListEl.innerHTML = html;
    }

    /* 只切换选中态，不重画整个省份列表（重画会把左栏滚动位置弹回顶部） */
    function markActive(code) {
      provListEl.querySelectorAll('.radio-prov-item').forEach(function (b) {
        b.classList.toggle('on', b.dataset.code === code);
      });
    }

    async function loadProv(code, name, byUser) {
      activeCode = code;
      /* 只有用户点选才算「手动指定」；进页面时的自动定位不算，
         否则用户只是看了一眼「全部地方台」，就把本地台的定位改掉了 */
      if (byUser) radioSetLocal(code, name);
      markActive(code);
      const s = ++listSeq;
      /* 切换省份后右侧回到顶部，从第一条电台开始展示 */
      panelEl.scrollTop = 0;
      panelEl.innerHTML = '<div class="radio-group-head">' + esc(name) + '</div>' +
        '<div class="radio-list">' + radioSkeletonHtml(6) + '</div>';
      let list;
      try { list = await FM.ytradio.stations({ provinceCode: code, meta: true, extra: true }); }
      catch (e) {
        if (!wrap.isConnected || s !== listSeq) return;
        panelEl.innerHTML = radioErrHtml('电台加载失败：' + (e.message || ''), '重试');
        wireRetry(panelEl, function () { loadProv(code, name); });
        return;
      }
      if (!wrap.isConnected || s !== listSeq) return;
      list.forEach(function (st) { st.province = code; });
      panelEl.innerHTML = '<div class="radio-group-head">' + esc(name) + '</div>' +
        '<div class="radio-list"></div>';
      const le = panelEl.querySelector('.radio-list');
      if (!list.length) { le.innerHTML = '<div class="radio-loading">这个省份暂时没有电台</div>'; return; }
      panelEl.scrollTop = 0;
      bindRadioRows(le, list, false);
    }

    provListEl.onclick = function (e) {
      const b = e.target.closest('.radio-prov-item');
      if (!b) return;
      pickedByUser = true;
      loadProv(b.dataset.code, b.dataset.name, true);
    };
    if (searchEl) searchEl.oninput = function () { filter = searchEl.value.trim(); renderProvList(); };

    (async function () {
      if (!FM.ytradio.sourceOn('yt') && !FM.ytradio.sourceOn('xm')) {
        provListEl.innerHTML = '<div class="radio-browse-empty">广播来源已关闭</div>';
        panelEl.innerHTML = radioSrcOffHtml();
        return;
      }
      try { provs = await radioProvinces(); }
      catch (e) {
        if (!wrap.isConnected) return;
        provListEl.innerHTML = radioErrHtml('省份加载失败', '重试');
        wireRetry(provListEl, function () { route(); });
        return;
      }
      if (!wrap.isConnected) return;
      renderProvList();
      const geoNow = radioSavedGeo() || RADIO_LOCAL_FALLBACK;
      autoBtn.textContent = '跟随定位 · ' + geoNow.name;
      provListEl.insertBefore(autoBtn, provListEl.firstChild);
      const hit = provs.filter(function (p) { return p.code === activeCode; })[0] || provs[0];
      if (hit) loadProv(hit.code, hit.name, false);
      /* 定位放后台：回来后再更新按钮文案；用户没手动点过省份且当前不是定位省时切过去 */
      radioGeoProv().then(function (geo) {
        if (!wrap.isConnected || !geo) return;
        autoBtn.textContent = '跟随定位 · ' + geo.name;
        if (pickedByUser || radioLocalOverride()) return;
        if (geo.code === activeCode) return;
        const h = provs.filter(function (p) { return p.code === geo.code; })[0];
        if (h) loadProv(h.code, h.name, false);
      }, function () {});
    })();
    return wrap;
  }

  /* 广播路由分发：#/radio 列表；保留字进入子页；其余按电台 id 打开播放页 */
  function renderRadioRoute(rid) {
    const id = String(rid || '');
    if (!id) return viewRadio();
    if (id === 'local') return viewRadioLocal();
    if (id === 'news') return viewRadioCategory('新闻台', 9);
    if (id === 'traffic') return viewRadioCategory('交通台', 15);
    if (id === 'music') return viewRadioCategory('音乐台', 5);
    if (id === 'browse') return viewLocalBrowse();
    return RP.mount(id);
  }

  function viewGridPage(title, sub, list) {
    const wrap = U.el('div');
    wrap.innerHTML = '<div class="view-head"><div>' +
      '<div class="page-title">' + esc(title) + '</div>' +
      '<div class="page-sub">' + esc(sub) + '</div></div></div>' +
      (list.length ? gridHtml(list) : '<div class="empty"><div class="empty-art">' + icon('heart') + '</div>' +
        '<h3>还是空的</h3><p>在专辑卡片右上角或详情页点收藏，就会出现在这里。</p></div>');
    return wrap;
  }

  /* ── 我的收藏：移动端用列表行（我收藏的声音 + 专辑），桌面仍用卡片 ── */
  function isNarrow() {
    try { return window.matchMedia('(max-width:979.98px)').matches; } catch (e) { return false; }
  }

  /* 手机断点：跟 css/mobile.css 里 #sheet 的布局断点一致。点节目行直接进详情页只在这个宽度下做 */
  function isPhone() {
    try { return window.matchMedia('(max-width:760px)').matches; } catch (e) { return false; }
  }

  /* 移动端 = 安卓壳或手机浏览器。按「设备」判断而不是窗口宽度——
     桌面浏览器窗口拉窄了也照样算桌面端 */
  function isMobileDevice() {
    if (FM.android) return true;
    if (FM.fs.desktop) return false;
    return /Android|iPhone|iPod|iPad|Mobile/i.test(navigator.userAgent || '');
  }
  /* 「按专辑 / 按分类」这种改整库结构的操作只在桌面端给：
     手机上一来一行小按钮容易误触，二来改完整库重扫较重，等回桌面端再改更稳 */
  function canEditGroup() {
    return !isMobileDevice();
  }
  /* 网页端（连服务端、多用户）下只有管理员能管理资源库；普通用户禁用「资源库设置」页面。
     以「连到了服务端」（serverReached）判定网页端，而不是 server（有资源库）——没有资源库的服务端用户同样算网页端。
     桌面端 / 纯浏览器本地目录没有角色概念，始终放行。 */
  function canManageLib() {
    return !(FM.fs.serverReached && !FM.fs.isAdmin);
  }
  /* 用户管理只属于「服务端 + 管理员 + 非免密」：桌面端单用户，--no-auth 没有真实身份 */
  function canManageUsers() {
    return !FM.fs.desktop && FM.fs.serverReached && !FM.fs.noAuth && !!FM.fs.isAdmin;
  }
  /* /api/alist/config 是 admin-only 且 --no-auth 下关闭；桌面本地库不接网盘 */
  function canConfigAlist() {
    return !!(FM.fs.serverReached && FM.fs.isAdmin && !FM.fs.noAuth);
  }

  /* 收藏页布局随宽度切换：跨过断点时重画一次（窗口拉宽回桌面卡片） */
  let favNarrow = isNarrow();
  /* 手机断点也记一份：跨过 760 时首页/分类页的结构（tab 行、快捷入口）要换一套 */
  let phoneWide = isPhone();
  window.addEventListener('resize', U.debounce(function () {
    if (!refs || !refs.view) return;
    const now = isNarrow();
    if (now !== favNarrow) {
      favNarrow = now;
      if (state.view === 'fav') renderMain({ quiet: true });
      refreshDiscoverBreakpoint();
    }
    const nowPhone = isPhone();
    if (nowPhone !== phoneWide) {
      phoneWide = nowPhone;
      /* 红果影院播放器 / 刷剧沉浸流是自适应的全屏播放页：横竖屏切换时不能整页重画，
         否则重画触发 stopCin 退出横屏 → 自动横屏 → 又跨断点重画，来回跳竖屏横屏；
         这两处的尺寸由播放器自己的 resize / orientationchange 监听处理 */
      const inFullPlayer = document.body.classList.contains('vd-cin-route') ||
        !!(refs.view.querySelector && refs.view.querySelector('.vd-immfeed'));
      if (!inFullPlayer) {
        /* 跨 760px（手机上主要是横竖屏切换）：首页/分类的 tab 与快捷入口、子页的页内返回行
           都换了一套结构，整页重画一次；顶栏箭头/品牌也跟着切 */
        renderNav();
        renderMain({ quiet: true });
      }
    }
    if (onlineDiscoverPlayerActive()) { dvSyncChromeSize(); dvPaintSide(false); }
    homeColsSync();
  }, 200));

  /* 收藏按资源库存：聚合活动库 + 本机有索引缓存的外库，收藏页 / 「我的」收藏都按这份来 */
  function favModels() {
    const active = FM.fs.activeId || '';
    const out = [];
    const seen = new Set();
    if (active && L.albums().length) {
      seen.add(active);
      out.push({ libId: active, model: L, foreign: false, lib: validLib(active) });
    }
    (FM.fs.libs() || []).forEach(function (l) {
      if (!l || !l.id || l.id === active || l.missing || seen.has(l.id)) return;
      const m = FM.lib.view(l.id);
      if (!m) return;
      seen.add(l.id);
      out.push({ libId: l.id, model: m, foreign: true, lib: l });
    });
    return out;
  }
  function favAlbumEntries() {
    const out = [];
    favModels().forEach(function (x) {
      x.model.allAlbums({ fav: true, showHidden: state.showHidden }).forEach(function (a) {
        out.push({
          album: a, libId: x.libId, model: x.model, foreign: x.foreign,
          libName: (x.lib && x.lib.name) || x.model.rootName || ''
        });
      });
    });
    return out;
  }
  /* 收藏的曲目：每个库内按收藏时间倒序（最后一条最新） */
  function favTrackEntries() {
    const out = [];
    favModels().forEach(function (x) {
      let ids = [];
      if (x.foreign) {
        const raw = FM.store.read('favTracks:' + x.libId, []);
        ids = Array.isArray(raw) ? raw.map(String) : [];
      } else {
        ids = FM.fs.favTrackIds ? Array.from(FM.fs.favTrackIds) : [];
      }
      ids.slice().reverse().forEach(function (id) {
        const t = x.model.track(id);
        if (t) out.push({
          track: t, libId: x.libId, model: x.model, foreign: x.foreign,
          libName: (x.lib && x.lib.name) || x.model.rootName || ''
        });
      });
    });
    return out;
  }
  function favTrackList() {
    return favTrackEntries().filter(function (e) { return !e.foreign; }).map(function (e) { return e.track; });
  }

  /* 侧栏收藏计数：只读内存模型 + 本地镜像/元数据，不为了一个数字把所有外库的快照都构造一遍 */
  function favCountAll() {
    let n = 0;
    const active = FM.fs.activeId || '';
    if (active) n += L.albums().filter(function (a) { return a.fav && !a.hidden; }).length;
    let tracks = FM.fs.favTrackIds ? FM.fs.favTrackIds.size : 0;
    const metas = FM.db && FM.db.albumMeta ? FM.db.albumMeta() : {};
    (FM.fs.libs() || []).forEach(function (l) {
      if (!l || !l.id || l.id === active || l.missing) return;
      const idx = FM.db && FM.db.index ? FM.db.index(l.id) : null;
      if (!idx || !Array.isArray(idx.albums) || !idx.albums.length) return;
      const root = String(idx.root || idx.rootName || '');
      const ids = FM.store.read('favs:' + l.id, []);
      if (Array.isArray(ids)) {
        ids.forEach(function (id) {
          const m = root ? (metas[root + '|' + id] || null) : null;
          const own = !m || !m.root || m.root === root;
          if (own && !(m && m.hidden)) n++;
        });
      }
      const tids = FM.store.read('favTracks:' + l.id, []);
      if (Array.isArray(tids)) tracks += tids.length;
    });
    return n + tracks;
  }

  /* 我收藏的声音：一条汇总入口，封面用最近收藏那集的专辑封面 + 心形角标 */
  function favSoundsRow(entries) {
    const top = entries[0];
    const a = top ? top.model.album(top.track.albumId) : null;
    const cover = a ? (a.cover || (top.foreign && FM.covers ? FM.covers.forAlbum(a, top.libId) : null)) : null;
    const art = cover ? '<img class="cover-img" loading="lazy" decoding="async" src="' + esc(cover) + '" alt="">' : '';
    return '<div class="fav-row fav-sounds" data-act="open-fav-tracks">' +
      '<span class="fav-thumb"' + (a ? ' style="' + U.coverVars(a.seed) + '"' : '') + '>' +
        art + '<span class="fav-star">' + icon('heart-fill') + '</span>' +
      '</span>' +
      '<span class="fav-body">' +
        '<span class="fav-title">我收藏的声音</span>' +
        '<span class="fav-sub">' + esc(top ? top.track.title : '') + '</span>' +
        '<span class="fav-meta">' + entries.length + ' 条声音</span>' +
      '</span>' +
      '<span class="fav-chev">' + icon('chevron') + '</span>' +
    '</div>';
  }

  function favAlbumRow(entry) {
    const a = entry.album, model = entry.model;
    const st = model.albumStat(a);
    const cover = a.cover || (entry.foreign && FM.covers ? FM.covers.forAlbum(a, entry.libId) : null);
    const art = cover
      ? '<img class="cover-img" loading="lazy" decoding="async" src="' + esc(cover) + '" alt="">'
      : '<span class="fav-char' + (initialOf(a).length > 2 ? ' word' : '') + '">' + esc(initialOf(a)) + '</span>';
    const p = lastPlayed(model.albumTracks(a.id));
    return '<div class="fav-row" data-act="open-album" data-id="' + a.id + '"' +
        (entry.foreign ? ' data-browse="' + esc(entry.libId) + '"' : '') + '>' +
      '<span class="fav-thumb" style="' + U.coverVars(a.seed) + '">' + art + '</span>' +
      '<span class="fav-body">' +
        '<span class="fav-title">' + esc(a.title) + '</span>' +
        (p ? '<span class="fav-sub">继续听：' + esc(p.title) + '</span>' : '') +
        '<span class="fav-meta">共 ' + a.count + ' 集 · 已听 ' + st.doneCount + ' 集' +
          (entry.foreign && entry.libName ? ' · ' + esc(entry.libName) : '') + '</span>' +
      '</span>' +
      '<button class="fav-more" data-act="more-album" data-id="' + a.id + '" title="更多">' + icon('more') + '</button>' +
    '</div>';
  }

  function viewFav() {
    const entries = favAlbumEntries();
    const tracks = favTrackEntries();
    const empty = '<div class="empty"><div class="empty-art">' + icon('heart') + '</div><h3>还是空的</h3><p>在专辑卡片或播放页点收藏，就会出现在这里。</p></div>';
    const wrap = U.el('div');
    if (!isNarrow()) {
      const cards = entries.map(function (e) {
        return albumCard(e.album, e.foreign ? { browseLib: e.libId, libName: e.libName } : null);
      }).join('');
      wrap.innerHTML = '<div class="view-head"><div><div class="page-title">我的收藏</div>' +
        '<div class="page-sub">' + entries.length + ' 个专辑' + (tracks.length ? ' · ' + tracks.length + ' 条声音' : '') + '</div></div></div>' +
        (tracks.length ? favSoundsRow(tracks) : '') +
        (entries.length ? '<div class="grid">' + cards + '</div>' : '') +
        (!entries.length && !tracks.length ? empty : '');
      return wrap;
    }
    wrap.innerHTML = '<div class="view-head"><div><div class="page-title">我的收藏</div>' +
      '<div class="page-sub">' + entries.length + ' 个专辑 · ' + tracks.length + ' 条声音</div></div></div>' +
      (!entries.length && !tracks.length ? empty
        : '<div class="fav-list">' + (tracks.length ? favSoundsRow(tracks) : '') + entries.map(favAlbumRow).join('') + '</div>');
    return wrap;
  }

  function viewFavTracks() {
    const entries = favTrackEntries();
    const activeEntries = entries.filter(function (e) { return !e.foreign; });
    const mixed = activeEntries.length > 0 && activeEntries.length < entries.length;
    const playLabel = mixed ? '播放当前库' : '播放全部';
    const wrap = U.el('div');
    wrap.innerHTML = backHead(activeEntries.length ? '<button class="btn btn-ghost" data-act="play-fav-tracks">' + icon('play') + playLabel + '</button>' : '') +
      '<div class="view-head"><div><div class="page-title">我收藏的声音</div>' +
      '<div class="page-sub">' + entries.length + ' 条' +
        (mixed ? ' · 当前库 ' + activeEntries.length + ' 条' : '') + '</div></div></div>' +
      (entries.length ? '<div class="hist-list">' + entries.map(function (e) {
        if (!e.foreign) return flatTrack(e.track);
        const alb = e.model.album(e.track.albumId);
        return flatTrack(e.track, { libId: e.libId, foreign: true, libName: e.libName, albumTitle: alb ? alb.title : '', album: alb });
      }).join('') + '</div>'
        : '<div class="empty"><div class="empty-art">' + icon('heart') + '</div><h3>还没有收藏的声音</h3><p>在播放页点心形，收藏的内容会出现在这里。</p></div>');
    return wrap;
  }

  function viewCat(catId) {
    /* 「全部专辑 / 未分类」是首页给无分类库准备的虚拟分区，不是可编辑的真实分类 */
    const special = catId === '__all' || catId === '__uncat';
    const audioOnly = state.catKind === 'audio';
    let cat, list;
    if (special) {
      const sec = homeSections(L, FM.fs.activeId, !audioOnly).secs.filter(function (s) { return s.id === catId; })[0];
      if (!sec) return viewHome();
      cat = { id: catId, name: sec.name, color: catId === '__all' ? '#22d3ee' : '#7a869e' };
      list = sec.albums;
    } else {
      cat = L.cats().find(c => c.id === catId);
      if (!cat) return viewHome();   /* 分类已不存在（被删 / 切了模式）：回到「全部」 */
      list = L.allAlbums({ cat: catId, showHidden: state.showHidden });
      if (audioOnly) list = list.filter(function (a) { return !a.videoCount; });
    }
    const wrap = U.el('div');
    /* 手机端把分类 tab 行带进分类页，点别的 tab 就地换页，不用先退回首页 */
    wrap.innerHTML = (isPhone() ? mobileCatTabs(special ? '' : catId) : '') +
      '<div class="view-head"><div>' +
      '<div class="page-title"><i style="display:inline-block;width:10px;height:10px;border-radius:50%;background:' + cat.color + '"></i>' + esc(cat.name) + '</div>' +
      '<div class="page-sub">' + list.length + ' 个专辑</div></div>' +
      (canManageLib() && !special ? '<div class="head-actions"><button class="btn btn-ghost" data-act="edit-cat" data-id="' + cat.id + '">' + icon('edit') + '编辑分类</button></div>' : '') + '</div>' +
      (list.length ? gridHtml(list) : '<div class="empty"><div class="empty-art">' + icon('grid') + '</div>' +
        '<h3>这个分类还没有专辑</h3><p>把首页的专辑卡片拖到这里，或点开专辑详情页右上角「更多」里的「归类…」。</p></div>');
    return wrap;
  }

  /* ── 下载页的文案 ──
   * 静态渲染和原地刷新共用一份，别写两套：下载中一秒变好几次，只有文案是同一个来源
   * 才不会出现「刚下完的集还写着下载中」这种错位。
   */
  /* 有下载记录的专辑（正在下的也算，别等下完才出现） */
  function dlGroups() {
    return L.allAlbums({ showHidden: state.showHidden }).map(function (a) {
      const tracks = dlAll(a.id);
      return { album: a, tracks: tracks, sum: dlSummary(tracks) };
    }).filter(function (x) { return x.tracks.length > 0; });
  }

  function dlPageSubText(groups) {
    let count = 0, running = 0;
    groups.forEach(function (x) { count += x.sum.done; running += x.sum.active; });
    return groups.length + ' 个专辑 · ' + count + ' 集' + (running ? ' · 下载中 ' + running : '');
  }

  function dlUsedSize(groups) {
    return groups.reduce(function (n, x) { return n + x.sum.size; }, 0);
  }

  function dlLiveHtml(s, albumId) {
    if (!s.active && !s.bad) return '';
    return '<span class="dl-live" data-album="' + albumId + '">' +
      (s.active ? '下载中 ' + s.active + ' 集 · ' + s.pct + '%' : '有 ' + s.bad + ' 集失败') + '</span>';
  }

  function dlAlbumMetaHtml(s, a) {
    return '<span>' + icon('folder') + fmtS(s.size) + '</span>' +
      '<span>' + icon('headphones') + s.done + ' 集' + (s.done < a.count ? '（共 ' + a.count + '）' : '') + '</span>' +
      dlLiveHtml(s, a.id);
  }

  function dlHeroSubText(doneCount, total, sum) {
    return '已下载 ' + doneCount + ' 条 / 共 ' + total + ' 条' +
      (sum.size ? ' · ' + fmtS(sum.size) : '') +
      (sum.active ? ' · 下载中 ' + sum.active + ' 条 ' + sum.pct + '%' : '');
  }

  function dlToolCountText(id) {
    const mine = dlAll(id);
    return dlSummary(mine).active ? dlTracks(id).length + ' / ' + mine.length + ' 集' : mine.length + ' 集';
  }

  function dlTrackMetaHtml(t, it) {
    const p = L.progressOf(t.id);
    const dur = t.duration || (p && p.d) || 0;
    const pct = p && dur ? Math.min(100, Math.round((p.p || 0) / dur * 100)) : 0;
    return '<span>' + icon('clock') + (dur ? fmtT(dur) : '—') + '</span>' +
      '<span>' + icon('folder') + fmtS(it.size || t.size) + '</span>' +
      (pct > 0 && !(p && p.done) ? '<span class="dl-pct">已播 ' + pct + '%</span>' : '') +
      '<span class="dl-state' + (it.state === 'error' ? ' bad' : '') + '" data-rel="' + esc(t.rel) + '">' + dlStateText(it) + '</span>';
  }

  /* 下载管理：占了多少 / 还剩多少 + 有下载内容的专辑列表（至少下一集才算） */
  function viewDownloads() {
    const albums = dlGroups();
    const used = dlUsedSize(albums);
    const free = (FM.android && FM.android.freeSpace) ? FM.android.freeSpace() : 0;

    const wrap = U.el('div');
    wrap.innerHTML = '<div class="view-head"><div>' +
      '<div class="page-title">下载管理</div>' +
      '<div class="page-sub dl-sub">' + dlPageSubText(albums) + '</div></div>' +
      '<div class="head-actions"><button class="btn btn-ghost" data-act="open-downloads">' + icon('download') + '管理 / 删除</button></div></div>' +
      (albums.length ? '<div class="dl-sum">' +
          '<b class="dl-used">已占用 ' + fmtS(used) + '</b>' +
          '<span>/ 可用 ' + (free > 0 ? fmtS(free) : '未知') + '</span>' +
        '</div>' +
        '<div class="dl-list">' + albums.map(dlAlbumRow).join('') + '</div>'
        : '<div class="empty"><div class="empty-art">' + icon('download') + '</div><h3>还没有下载</h3>' +
          '<p>在专辑菜单点「下载全部」，或单集菜单点「下载」，下完的内容会出现在这里。</p></div>');
    return wrap;
  }

  /* 下载管理的「更多」只给两件事：播放、删掉这张的下载 */
  function dlAlbumMenu(id, anchor) {
    const a = L.album(id);
    if (!a) return;
    /* 排队中和在途的也算：删了要连下载一起停掉，不能只删已完成的那几个 */
    const mine = dlAll(id);
    const doneCount = dlTracks(id).length;
    openMenu(anchor, [
      { label: '播放全部', icon: 'play', onClick: function () { go('#/downloads/' + id); playDlTracks(id); } },
      { sep: true },
      {
        label: '删除', icon: 'trash', danger: true, onClick: function () {
          if (!mine.length) { toast('这张专辑没有下载内容', 'warn'); return; }
          confirmModal({
            title: '删除这张专辑的下载？',
            message: '「' + a.title + '」的 ' + mine.length + ' 集下载会停掉' +
              (doneCount ? '，已下的 ' + doneCount + ' 集文件从手机里删掉' : '') + '。',
            note: '想再听可以重新下载，播放记录不受影响。',
            danger: true, okText: '删除'
          }).then(function (ok) {
            if (!ok) return;
            if (!(FM.android && FM.android.canRemoveMany)) { toast('App 版本太旧，更新 APK 后才能删除', 'warn'); return; }
            if (!FM.android.removeDownloads(mine.map(function (t) { return t.rel; }))) { toast('删除失败，重试一次', 'warn'); return; }
            toast('已删除 ' + mine.length + ' 集');
            downloadsChanged();
          });
        }
      }
    ]);
  }

  /* 下载管理里的一行：封面 + 专辑名 + 大小/集数 + 更多 */
  function dlAlbumRow(x) {
    const a = x.album;
    const art = a.cover
      ? '<img src="' + esc(a.cover) + '" alt="">'
      : '<span class="dl-char' + (initialOf(a).length > 2 ? ' word' : '') + '">' + esc(initialOf(a)) + '</span>';
    return '<div class="dl-item" data-act="open-dl-album" data-id="' + a.id + '">' +
      '<span class="dl-cover" style="' + U.coverVars(a.seed) + '">' + art + '</span>' +
      '<span class="dl-body">' +
        '<span class="dl-title" title="' + esc(a.title) + '">' + esc(a.title) + '</span>' +
        '<span class="dl-meta" data-album="' + a.id + '">' + dlAlbumMetaHtml(x.sum, a) + '</span>' +
      '</span>' +
      '<button class="dl-more" data-act="dl-menu" data-id="' + a.id + '" title="更多">' + icon('more') + '</button>' +
    '</div>';
  }

  /* 下载详情：只列这张专辑里下过的曲目 */
  function viewDlAlbum(id) {
    const a = L.album(id);
    if (!a) return viewGridPage('专辑不存在', '可能已被移除，请重新扫描资源库', L.albums());
    /* 排队和正在下的也列出来，用户能看到队列在动 */
    const mine = dlAll(id);
    const done = dlTracks(id);
    const sum = dlSummary(mine);
    const missing = Math.max(0, a.count - mine.length);
    const last = lastPlayed(done);
    const wrap = U.el('div');
    wrap.innerHTML =
      backHead('<button class="btn btn-ghost" data-act="open-downloads">' + icon('download') + '下载任务</button>') +
      '<div class="dl-hero">' +
        '<span class="dl-cover lg" style="' + U.coverVars(a.seed) + '">' + coverArt(a) + '</span>' +
        '<div class="dl-hero-body">' +
          '<div class="dl-hero-title">' + esc(a.title) + '</div>' +
          '<div class="dl-hero-sub">' + dlHeroSubText(done.length, a.count, sum) + '</div>' +
        '</div>' +
        (missing > 0 ? '<button class="btn btn-primary dl-hero-btn" data-act="dl-more-page" data-id="' + a.id + '">下载更多</button>' : '') +
      '</div>' +
      '<div class="dl-tools">' +
        '<button class="dl-tool" data-act="dl-batch" data-id="' + a.id + '">' + icon('trash') + '批量删除</button>' +
        '<button class="dl-tool" data-act="play-dl" data-id="' + a.id + '">' + icon('play') + '播放全部</button>' +
        '<span class="dl-tool-count">' + dlToolCountText(a.id) + '</span>' +
      '</div>' +
      (last ? '<div class="dl-resume" data-act="row-play-dl" data-id="' + last.id + '">' + icon('play') + '继续播放：' + esc(last.title) + '</div>' : '') +
      (mine.length
        ? '<div class="dl-tracks">' + mine.map(dlRow).join('') + '</div>'
        : '<div class="empty"><div class="empty-art">' + icon('download') + '</div><h3>这一集都没下</h3>' +
          '<p>点上面「下载更多」把整张下下来。</p></div>');
    return wrap;
  }

  /* 封面：有图用图，没图用首字 */
  function coverArt(a) {
    return a.cover
      ? '<img src="' + esc(a.cover) + '" alt="">'
      : '<span class="dl-char' + (initialOf(a).length > 2 ? ' word' : '') + '">' + esc(initialOf(a)) + '</span>';
  }

  /* 最近在听、还没听完的那一集 */
  function lastPlayed(list) {
    let pick = null, at = 0;
    list.forEach(function (t) {
      const p = L.progressOf(t.id);
      if (!p || p.done || !p.t) return;
      if (p.t > at) { at = p.t; pick = t; }
    });
    return pick;
  }

  /* 下载详情的曲目行：序号 + 标题 + 时长/大小/进度，右侧删除 */
  function dlRow(t) {
    const it = dlMap()[t.rel] || {};
    const p = L.progressOf(t.id);
    const playing = P.current && P.current.id === t.id;
    /* 还没下完的不能点播：本地没文件，硬播会跳到别的集 */
    const ready = !it.state || it.state === 'done';
    return '<li class="track dl-track' + (playing ? ' playing' : '') + '" data-id="' + t.id +
      '" data-act="' + (ready ? 'row-play-dl' : 'dl-wait') + '">' +
      '<span class="dl-idx">' + (t.order + 1) + '</span>' +
      '<div class="dl-tk">' +
        '<div class="dl-tk-title">' + esc(t.title) + (p && p.done ? '<span class="tk-flag">已听</span>' : '') + '</div>' +
        '<div class="dl-tk-meta">' + dlTrackMetaHtml(t, it) + '</div>' +
      '</div>' +
      '<button class="dl-del" data-act="dl-remove" data-id="' + t.id + '" title="删除下载">' + icon('trash') + '</button>' +
    '</li>';
  }

  /* 批量下载页：按 20 集分组，组可一键下，也可勾选后底部一次下 */
  function viewDlMore(id) {
    const a = L.album(id);
    if (!a) return viewGridPage('专辑不存在', '可能已被移除，请重新扫描资源库', L.albums());
    const map = dlMap();
    const pend = L.albumTracks(id).filter(function (t) { return !map[t.rel]; });
    const sel = state.dlMoreSel || {};
    const picked = pend.filter(function (t) { return !!sel[t.id]; });
    const need = picked.reduce(function (n, t) { return n + (t.size || 0); }, 0);
    const free = (FM.android && FM.android.freeSpace) ? FM.android.freeSpace() : 0;
    const allOn = pend.length > 0 && picked.length === pend.length;
    const tight = need > 0 && free > 0 && need > free;

    /* 20 集一组，组头带总大小和一键下载 */
    const groups = [];
    for (let i = 0; i < pend.length; i += 20) groups.push(pend.slice(i, i + 20));

    const filterHtml = pend.length
      ? '<div class="dl-filter">' +
          '<span>未下载 ' + pend.length + ' 集</span>' +
          '<button class="dl-chip' + (allOn ? ' on' : '') + '" data-act="dl-more-all">' + (allOn ? '取消全选' : '全选') + '</button>' +
        '</div>'
      : '';
    const groupsHtml = groups.map(dlGroup).join('');
    const barHtml = pend.length
      ? '<div class="dl-bar dl-bar-col">' +
          '<div class="dl-bar-row">' +
            '<button class="dl-bar-btn" data-act="dl-mine">我的下载</button>' +
            '<button class="dl-bar-btn primary" data-act="dl-more-go" data-id="' + a.id + '"' + (picked.length ? '' : ' disabled') + '>选集下载' +
              (picked.length ? '（' + picked.length + '）' : '') + '</button>' +
          '</div>' +
          '<div class="dl-bar-note">预计占用 ' + fmtS(need) + ' 空间 / 剩余 ' + (free > 0 ? fmtS(free) : '未知') + ' 可用</div>' +
        '</div>'
      : '';

    const wrap = U.el('div', { class: 'dl-page' });
    wrap.innerHTML =
      '<div class="dl-page-head">' + backBtn() +
        '<span class="dl-page-title">批量下载</span>' + backSpare() + '</div>' +
      (tight ? '<div class="dl-warn">手机空间可能不够，建议少选几集。</div>' : '') +
      (pend.length
        ? filterHtml + '<div class="dl-scroll">' + groupsHtml + '</div>' + barHtml
        : '<div class="dl-scroll"><div class="empty"><div class="empty-art">' + icon('download') + '</div><h3>已经全下完了</h3>' +
          '<p>这张专辑没有待下载的集。</p></div></div>');
    return wrap;
  }

  /* 一组（20 集）：组头 + 曲目行 */
  function dlGroup(list) {
    const size = list.reduce(function (n, t) { return n + (t.size || 0); }, 0);
    const ids = list.map(function (t) { return t.id; }).join(',');
    const sel = state.dlMoreSel || {};
    const label = '第 ' + (list[0].order + 1) + ' 集 - 第 ' + (list[list.length - 1].order + 1) + ' 集';
    return '<div class="dl-group">' +
      '<div class="dl-group-head">' +
        '<span class="dl-group-name">' + label + '</span>' +
        '<span class="dl-group-size">' + icon('folder') + fmtS(size) + '</span>' +
        '<button class="dl-group-go" data-act="dl-more-group" data-ids="' + ids + '" title="下载这一组">' + icon('download') + '</button>' +
      '</div>' +
      list.map(function (t) { return dlSelRow(t, !!sel[t.id], 'dl-more-toggle'); }).join('') +
    '</div>';
  }

  /* 批量删除页：勾选 → 底部删除 */
  function viewDlRemove(id) {
    const a = L.album(id);
    if (!a) return viewGridPage('专辑不存在', '可能已被移除，请重新扫描资源库', L.albums());
    const map = dlMap();
    const mine = L.albumTracks(id).filter(function (t) { return !!map[t.rel]; });
    const sel = state.dlSel || {};
    const size = mine.reduce(function (n, t) {
      const it = map[t.rel];
      return n + ((it && it.size) || t.size || 0);
    }, 0);
    const free = (FM.android && FM.android.freeSpace) ? FM.android.freeSpace() : 0;
    const picked = mine.filter(function (t) { return !!sel[t.id]; });
    const doneList = mine.filter(function (t) { const p = L.progressOf(t.id); return !!(p && p.done); });
    const allOn = mine.length > 0 && picked.length === mine.length;
    const doneOn = doneList.length > 0 && doneList.every(function (t) { return !!sel[t.id]; });
    const wrap = U.el('div', { class: 'dl-page' });
    wrap.innerHTML =
      '<div class="dl-page-head">' + backBtn() +
        '<span class="dl-page-title">批量删除</span>' + backSpare() + '</div>' +
      '<div class="dl-sum"><b>已占用 ' + fmtS(size) + '</b><span>/ 可用 ' + (free > 0 ? fmtS(free) : '未知') + '</span></div>' +
      '<div class="dl-sel-head">' +
        '<button class="dl-ck-item" data-act="dl-sel-all">' + ck(allOn) + '全选</button>' +
        '<button class="dl-ck-item" data-act="dl-sel-done">' + ck(doneOn) + '选择已听完</button>' +
      '</div>' +
      '<div class="dl-scroll"><div class="dl-tracks">' + mine.map(function (t) { return dlSelRow(t, !!sel[t.id]); }).join('') + '</div></div>' +
      '<div class="dl-bar">' +
        '<button class="dl-bar-btn" data-act="back">取消</button>' +
        '<button class="dl-bar-btn danger" data-act="dl-del-selected" data-id="' + a.id + '"' + (picked.length ? '' : ' disabled') + '>删除' +
          (picked.length ? '（' + picked.length + '）' : '') + '</button>' +
      '</div>';
    return wrap;
  }

  function ck(on) { return '<span class="dl-ck' + (on ? ' on' : '') + '">' + (on ? icon('check') : '') + '</span>'; }

  function dlSelRow(t, on, act) {
    const it = dlMap()[t.rel] || {};
    const p = L.progressOf(t.id);
    const dur = t.duration || (p && p.d) || 0;
    const pct = p && dur ? Math.min(100, Math.round((p.p || 0) / dur * 100)) : 0;
    const playing = P.current && P.current.id === t.id;
    return '<li class="track dl-track dl-sel' + (playing ? ' playing' : '') + (on ? ' on' : '') + '" data-id="' + t.id + '" data-act="' + (act || 'dl-toggle') + '">' +
      ck(on) +
      '<span class="dl-idx">' + (t.order + 1) + '</span>' +
      '<div class="dl-tk">' +
        '<div class="dl-tk-title">' + esc(t.title) + '</div>' +
        '<div class="dl-tk-meta">' +
          '<span>' + icon('clock') + (dur ? fmtT(dur) : '—') + '</span>' +
          '<span>' + icon('folder') + fmtS(it.size || t.size) + '</span>' +
          (pct > 0 ? '<span class="dl-pct">已播 ' + pct + '%</span>' : '') +
          '<span class="dl-state' + (it.state === 'error' ? ' bad' : '') + '" data-rel="' + esc(t.rel) + '">' + dlStateText(it) + '</span>' +
        '</div>' +
      '</div>' +
    '</li>';
  }

  function viewContinue() {
    const list = continueList(60);
    const wrap = U.el('div');
    wrap.innerHTML = '<div class="view-head"><div><div class="page-title">继续收听</div>' +
      '<div class="page-sub">没听完的内容都在这儿，点一下接着放</div></div></div>' +
      (list.length ? '<div class="hist-list">' + list.map(t => flatTrack(t)).join('') + '</div>'
        : '<div class="empty"><div class="empty-art">' + icon('clock') + '</div><h3>没有未听完的内容</h3><p>去首页挑一个专辑开始吧。</p></div>');
    return wrap;
  }

  function viewRecent() {
    const list = recentList(80);
    const wrap = U.el('div');
    wrap.innerHTML = '<div class="view-head"><div><div class="page-title">最近播放</div>' +
      '<div class="page-sub">按时间倒序</div></div></div>' +
      (list.length ? '<div class="hist-list">' + list.map(t => flatTrack(t)).join('') + '</div>'
        : '<div class="empty"><div class="empty-art">' + icon('headphones') + '</div><h3>还没有播放记录</h3><p>播放过的单集会记录在这里。</p></div>');
    return wrap;
  }

  /* ── 搜索结果：标签页 + 按资源库分组 ──
     三种类型各占一个标签（专辑 / 音频 / 视频），三个标签内部都按资源库分组：
     当前库排最前，其它库跟上。所有匹配都是跨库的，点其它库的条目会先切库再打开
     （见 openAlbumIn / playTrackIn）。 */
  const SEARCH_TABS = [
    { key: 'album', field: 'albums', label: '专辑', unit: '个专辑' },
    { key: 'audio', field: 'audio', label: '音频', unit: '条音频' },
    { key: 'video', field: 'video', label: '视频', unit: '个视频' }
  ];
  const TAB_EMPTY = {
    album: ['没有找到相关专辑', '换个关键词，或试试拼音 / 首字母：santi、st 也能找到《三体》。'],
    audio: ['没有找到相关音频', '这个关键词只命中了专辑或视频，切到上方其它标签看看。'],
    video: ['没有找到相关视频', '这个关键词只命中了专辑或音频，切到上方其它标签看看。']
  };

  /* 单集按扩展名分音频 / 视频：kind 由 library.js 的 rowTrack 统一补齐，缺失时按音频算 */
  function tabOfTrack(t) { return t && t.kind === 'video' ? 'video' : 'audio'; }
  function tabField(tab) { return tab === 'audio' ? 'audio' : (tab === 'video' ? 'video' : 'albums'); }

  function searchCounts(res) {
    const c = { album: res.albums.length, audio: 0, video: 0 };
    res.tracks.forEach(function (r) { c[tabOfTrack(r.track)]++; });
    return c;
  }

  /* 换关键词 / 换资源库范围后：当前标签还有命中就留着（用户正顺着这一栏看），
     没了才落到第一个有命中的标签 */
  function resolveSearchTab(q, scope) {
    const res = L.searchAll(q, { scope: scope === 'cur' ? 'cur' : 'all', showHidden: state.showHidden });
    const c = searchCounts(res);
    if (c[state.qTab]) return;
    state.qTab = c.album ? 'album' : (c.audio ? 'audio' : (c.video ? 'video' : 'album'));
  }

  /* 按资源库分桶：专辑 / 音频 / 视频各一栏，标签切换时只取自己那栏 */
  function searchGroups(res) {
    const map = new Map();
    const list = [];
    function bucket(libId, libName, self) {
      let g = map.get(libId);
      if (!g) {
        g = { libId: libId, libName: libName, self: !!self, albums: [], audio: [], video: [] };
        map.set(libId, g);
        list.push(g);
      }
      return g;
    }
    res.albums.forEach(function (r) { bucket(r.libId, r.libName, r.self).albums.push(r); });
    res.tracks.forEach(function (r) {
      bucket(r.libId, r.libName, r.self)[tabOfTrack(r.track)].push(r);
    });
    return list;
  }

  /* 首屏预算按库均分：每个有命中的库先保底几张，剩下的再按相关度补，
     避免当前库命中多时把其它资源库全挤到「显示更多」后面 */
  function quotaFor(groups, field, budget) {
    const q = new Map();
    const hitGroups = groups.filter(function (g) { return g[field].length; });
    if (budget === Infinity) {
      hitGroups.forEach(function (g) { q.set(g.libId, g[field].length); });
      return q;
    }
    let left = budget;
    const base = Math.max(1, Math.min(4, Math.floor(budget / Math.max(1, hitGroups.length))));
    hitGroups.forEach(function (g) {
      const n = Math.min(base, g[field].length, Math.max(0, left));
      q.set(g.libId, n);
      left -= n;
    });
    hitGroups.forEach(function (g) {
      if (left <= 0) return;
      const extra = Math.min(left, g[field].length - q.get(g.libId));
      q.set(g.libId, q.get(g.libId) + extra);
      left -= extra;
    });
    return q;
  }

  /* 标签条 + 资源库筛选：宽屏同一行，窄屏由 CSS 折行 */
  function searchBarHtml(counts, tab, scope) {
    const tabs = SEARCH_TABS.map(function (t) {
      const n = counts[t.key];
      return '<button class="search-tab' + (t.key === tab ? ' on' : '') + (n ? '' : ' is-empty') +
        '" role="tab" aria-selected="' + (t.key === tab ? 'true' : 'false') + '"' +
        ' data-act="q-tab" data-tab="' + t.key + '">' + t.label + '<b>' + n + '</b></button>';
    }).join('');
    return '<div class="search-bar">' +
      '<div class="search-tabs" role="tablist">' + tabs + '</div>' +
      '<div class="search-scope">' +
        '<button class="chip' + (scope === 'all' ? ' on' : '') + '" data-act="q-scope" data-scope="all">全部资源库</button>' +
        '<button class="chip' + (scope === 'cur' ? ' on' : '') + '" data-act="q-scope" data-scope="cur">当前资源库</button>' +
      '</div></div>';
  }

  /* 一个资源库一节：库名 +「当前」徽标 + 本库命中数 */
  function searchSectionHead(libName, self, total) {
    return '<div class="section-head"><div class="section-title">' + esc(libName || '资源库') +
      (self ? '<span class="section-lib">当前</span>' : '') +
      '<span class="section-n">' + total + '</span></div></div>';
  }

  function searchRowHtml(r, kind, g) {
    if (kind === 'album') {
      return albumCard(r.album, { libId: g.libId, libName: g.libName, self: g.self });
    }
    /* 组标题已经写了库名，行里不再重复（libName 传空）；foreign 仍按 !self 传：
       跨库行的进度 / 下载标记 / 更多菜单要屏蔽掉 */
    return flatTrack(r.track, {
      foreign: !r.self, libId: r.self ? '' : g.libId, self: r.self, albumTitle: r.albumTitle
    });
  }

  function searchSectionHtml(g, kind, items) {
    if (!items.length) return '';
    const cls = kind === 'album' ? 'grid' : 'hist-list';
    return '<div class="search-sec">' + searchSectionHead(g.libName, g.self, g[tabField(kind)].length) +
      '<div class="' + cls + '" data-lib="' + esc(g.libId) + '">' +
      items.map(function (r) { return searchRowHtml(r, kind, g); }).join('') + '</div></div>';
  }

  function viewSearch(q) {
    const scope = state.qScope === 'cur' ? 'cur' : 'all';
    const res = L.searchAll(q, { scope: scope, showHidden: state.showHidden });
    const counts = searchCounts(res);
    /* 空标签是允许停留的（用户自己点进去的，给该标签自己的空态）；
       只有取值非法时才兜回专辑，别把用户的点击静默改掉 */
    const kind = state.qTab === 'audio' || state.qTab === 'video' ? state.qTab : 'album';
    state.qTab = kind;
    const field = tabField(kind);
    const groups = searchGroups(res);
    /* 别的库的封面索引按需读：读到之前那几张卡片只有首字渐变，读完后补一次静默重绘。
       同一个库一个会话只读一次，之后都是同步查表 */
    const needCovers = groups
      .filter(function (g) { return !g.self && g.albums.length; })
      .map(function (g) { return g.libId; });
    if (needCovers.length && FM.covers) {
      Promise.all(needCovers.map(function (id) { return FM.covers.ensureLib(id); })).then(function (rs) {
        if (rs.indexOf(true) < 0) return;       /* 没读到新东西：不重绘，免得打断滚动 */
        if (state.q !== q) return;              /* 已经换了关键词 / 退出搜索 */
        renderMain({ quiet: true });
        /* 建议浮层里也有封面，一起补画（输入中浮层通常正开着） */
        if (refs.searchPop && !refs.searchPop.hidden) { popInvalidate(); popPaint(); }
      }).catch(function () {});
    }
    const budget = state.qMore ? Infinity : (kind === 'album' ? SEARCH_ALBUMS : SEARCH_TRACKS);
    const quota = quotaFor(groups, field, budget);
    const tail = [];
    let shown = 0;
    const body = groups.map(function (g) {
      const items = g[field].slice(0, quota.get(g.libId) || 0);
      shown += items.length;
      g[field].slice(items.length).forEach(function (r) {
        tail.push({ r: r, libId: g.libId, libName: g.libName, self: g.self, n: g[field].length });
      });
      return searchSectionHtml(g, kind, items);
    }).join('');

    const hit = counts[kind];
    searchTail = tail.length ? { kind: kind, items: tail } : null;
    /* 副标题里的「当前显示 x / y 条」：命中超过首屏预算才显示，
       展开到底之后继续显示满额，别让数字在半路消失 */
    searchTotal = hit;
    searchCountOn = hit > (kind === 'album' ? SEARCH_ALBUMS : SEARCH_TRACKS);
    const more = searchTail
      ? '<div id="searchMore" class="search-more"><button class="btn" data-act="search-more">显示更多 · 还有 ' +
        tail.length + ' 条</button></div>'
      : '';
    const pending = (scope === 'cur' || !res.pendingLibs.length) ? '' :
      '<div class="search-pending">' + res.pendingLibs.map(function (l) {
        return '<div class="search-pending-row">' + icon('library') + '<b>' + esc(l.name) + '</b><span>' +
          (l.missing ? '目录不可用，请先重新定位' : '未建立索引，切过去一次即可搜索') + '</span></div>';
      }).join('') + '</div>';
    const libTotal = (FM.fs.libs() || []).length;
    const others = SEARCH_TABS
      .filter(function (t) { return t.key !== kind && counts[t.key]; })
      .map(function (t) { return t.label + ' ' + counts[t.key]; }).join(' · ');
    const emptyText = TAB_EMPTY[kind];
    const empty = hit ? '' :
      '<div class="empty"><div class="empty-art">' + icon(kind === 'album' ? 'search' : 'headphones') + '</div>' +
      '<h3>' + emptyText[0] + '</h3><p>' + emptyText[1] + '</p>' +
      (others ? '<p class="search-others">其它标签里还有命中：' + others + '</p>' : '') + '</div>';

    const wrap = U.el('div');
    wrap.innerHTML = '<div class="view-head"><div><div class="page-title">搜索 “' + esc(q) + '”</div>' +
      '<div class="page-sub">' + SEARCH_TABS.map(function (t) { return counts[t.key] + ' ' + t.unit; }).join(' · ') +
      (scope === 'all' && libTotal > 1 ? ' · 搜索 ' + libTotal + ' 个资源库' : '') +
      '<span id="searchCount">' + (searchCountOn ? '（当前显示 ' + shown + ' / ' + hit + ' 条）' : '') + '</span>' +
      '</div></div></div>' +
      searchBarHtml(counts, kind, scope) +
      '<div class="search-results">' + body + more + empty + '</div>' +
      pending;
    return wrap;
  }

  /* 搜索结果滚到底追加下一批：按 data-lib 把卡片 / 单集塞回各自的分组容器，
     不重建已画好的部分，也不一次把几百条全铺出来 */
  function findSearchHost(cls, libId) {
    return U.$$('.' + cls, refs.view).find(function (el) { return el.dataset.lib === libId; });
  }

  /* 首屏预算按库均分时，库多的情况下排在后面的库可能一条都没画出来：
     追加时补建这一组的标题与容器，别让条目静默消失 */
  function ensureSearchHost(x, kind) {
    const cls = kind === 'album' ? 'grid' : 'hist-list';
    const found = findSearchHost(cls, x.libId);
    if (found) return found;
    const host = refs.view.querySelector('.search-results');
    if (!host) return null;
    const sec = document.createElement('div');
    sec.className = 'search-sec';
    sec.innerHTML = searchSectionHead(x.libName, x.self, x.n || 0) +
      '<div class="' + cls + '" data-lib="' + esc(x.libId) + '"></div>';
    const more = host.querySelector('#searchMore');
    if (more) host.insertBefore(sec, more); else host.appendChild(sec);
    return sec.querySelector('.' + cls);
  }

  function paintSearchMore() {
    const rest = searchTail ? searchTail.items.length : 0;
    const box = refs.view.querySelector('#searchMore');
    if (!rest && box) box.remove();
    const btn = box && box.querySelector('button');
    if (btn && rest) btn.textContent = '显示更多 · 还有 ' + rest + ' 条';
    const cnt = refs.view.querySelector('#searchCount');
    if (!cnt) return;
    if (!searchCountOn || !searchTotal) { cnt.textContent = ''; return; }
    cnt.textContent = '（当前显示 ' + (searchTotal - rest) + ' / ' + searchTotal + ' 条）';
  }

  function appendSearchBatch() {
    if (!searchTail || !searchTail.items.length) return;
    const kind = searchTail.kind;
    const batch = searchTail.items.splice(0, kind === 'album' ? SEARCH_ALBUMS : SEARCH_TRACKS);
    const byLib = new Map();
    batch.forEach(function (x) {
      if (!byLib.has(x.libId)) byLib.set(x.libId, []);
      byLib.get(x.libId).push(x);
    });
    byLib.forEach(function (list) {
      const host = ensureSearchHost(list[0], kind);
      if (!host) return;
      host.insertAdjacentHTML('beforeend', list.map(function (x) {
        return searchRowHtml(x.r, kind, x);
      }).join(''));
      if (kind === 'album') observeCards(host, true);
      applyPlayingState(host);
    });
    if (!searchTail.items.length) searchTail = null;
    paintSearchMore();
  }

  /* ── 专辑详情 ── */
  function viewAlbum(id) {
    const B = albumBrowse();
    if (B.foreign && !B.model) {
      /* 跨库浏览但该库在本机没索引缓存 / 库已不可用：给说明页，不回落活动库（专辑 id 可能跨库撞名） */
      const name = browseName(B);
      const gone = B.missing === 'gone';
      const wrap = U.el('div');
      wrap.innerHTML = '<div class="view-head"><div>' +
          '<div class="page-title">专辑</div>' +
          '<div class="page-sub">' + esc(name) + '</div>' +
        '</div></div>' +
        '<div class="empty"><div class="empty-art">' + icon('folder') + '</div>' +
          '<h3>' + (gone ? '「' + esc(name) + '」已不可用' : '「' + esc(name) + '」在本机还没有索引') + '</h3>' +
          '<p>' + (gone ? '这个资源库已被移除，或目录不存在。' : '切到这个资源库扫描一次后，就能在这里浏览它的专辑（切换会停止当前播放）。') + '</p>' +
          (gone ? '' : '<div class="empty-actions"><button class="btn btn-primary browse-scan">切到该库并扫描</button></div>') +
        '</div>';
      if (B.libId) wrap.dataset.browse = B.libId;
      const scan = wrap.querySelector('.browse-scan');
      if (scan) scan.onclick = function () { switchLib(B.libId); };
      return wrap;
    }
    const M = B.model || L;
    const a = M.album(id);
    if (!a) {
      if (!B.foreign) return viewGridPage('专辑不存在', '可能已被移除，请重新扫描资源库', M.albums());
      /* 跨库浏览时不能回落成活动库的网格：专辑 id 只由库内相对路径派生，两库可能撞名；
         这里给只读说明页，避免把外库专辑当活动库渲染 / 播放 */
      const name = browseName(B);
      const wrap = U.el('div');
      if (B.libId) wrap.dataset.browse = B.libId;
      wrap.innerHTML = '<div class="view-head"><div>' +
          '<div class="page-title">专辑</div>' +
          '<div class="page-sub">' + esc(name) + '</div>' +
        '</div></div>' +
        '<div class="empty"><div class="empty-art">' + icon('folder') + '</div>' +
          '<h3>「' + esc(name) + '」里找不到这张专辑</h3>' +
          '<p>可能已被移出资源库或改名，返回列表重新选择即可；当前播放不会被打断。</p>' +
          '<div class="empty-actions"><button class="btn btn-primary" data-act="channel-back">返回上一页</button></div>' +
        '</div>';
      return wrap;
    }
    const foreign = B.foreign;
    const music = isMusicLib(B.libId);
    const unit = music ? '首' : '集';
    const st = foreign ? null : M.albumStat(a);
    const filtered = albumTracksFiltered(a, M);
    const trackHtml = trackListHtml(filtered, B);
    /* 「按分类」分组下，一级文件夹自己会做成一张散集专辑（path 不带 /）。
       它的标题就是分类名，再挂一个同名分类 tag 等于自己标自己，纯噪音——
       这类专辑不显示 tag；二级专辑才挂分类 tag。跨库浏览读不到活动库的分类名，也不挂 */
    const topCatAlbum = M.dirMode() === 'cat' && !!a.dirCat && String(a.path || '').indexOf('/') < 0;
    const cats = (topCatAlbum || foreign) ? [] : M.cats().filter(c => a.cats.indexOf(c.id) >= 0);
    const catTags = cats.map(c => '<span class="tag cat">' + esc(c.name) + '</span>').join('');
    const tagHtml = topCatAlbum ? '' : (a.tags || []).map(t => '<span class="tag">' + esc(t) + '</span>').join('');
    const heroTags = (catTags + tagHtml)
      ? '<div class="hero-tags">' + catTags + tagHtml + '</div>' : '';
    const done = !foreign && a.count > 0 && st.doneCount >= a.count;
    const libAttr = foreign ? ' data-lib="' + esc(B.libId) + '"' : '';
    const playNow = foreign ? { icon: 'play', text: '播放全部' } : albumPlayLabel(a);
    const cover = a.cover || ((foreign || (B.libId && B.libId !== FM.fs.activeId)) && FM.covers
      ? FM.covers.forAlbum(a, B.libId) : null);
    const metaHtml = foreign
      ? '<span>' + a.count + ' ' + unit + '</span><span class="dot"></span><span>' + fmtS(a.size) + '</span>'
      : '<span>' + a.count + ' ' + unit + '</span><span class="dot"></span><span>' + fmtS(a.size) + '</span>' +
        (st.dur ? '<span class="dot"></span><span>' + fmtD(st.dur) + '</span>' : '') +
        '<span class="dot"></span><span>已听 ' + st.pct + '%</span>' +
        (done ? '<span class="dot"></span><span class="hero-done">已听完</span>' : '');

    const wrap = U.el('div');
    wrap.innerHTML =
      backHead('', 'album-back') +
      '<section class="album-hero" style="' + U.coverVars(a.seed) + '">' +
        '<div class="hero-cover' + (cover ? ' has-photo' : '') + '">' +
          (cover ? '<img class="cover-img" loading="lazy" decoding="async" src="' + esc(cover) + '" alt="">' : '<span class="card-char' + (initialOf(a).length > 2 ? ' word' : '') + '">' + esc(initialOf(a)) + '</span>') +
        '</div>' +
        '<div class="hero-info">' +
          '<div class="hero-heading">' +
            '<div class="hero-kicker">' + albumType(a, music) + '</div>' +
            '<h1 class="hero-title" title="' + esc(a.title) + '">' + esc(a.title) + '</h1>' +
            heroTags +
          '</div>' +
          '<div class="hero-meta">' + metaHtml + '</div>' +
          '<div class="hero-actions">' +
            '<button class="btn btn-primary" data-act="album-play" data-id="' + a.id + '"' + libAttr + '>' + icon(playNow.icon) + playNow.text + '</button>' +
            (foreign ? '' :
              '<button class="btn hero-queue" data-act="queue-album" data-id="' + a.id + '">' + icon('list') + '加入队列</button>') +
            '<button class="btn' + (a.fav ? ' danger' : '') + '" data-act="fav" data-id="' + a.id + '"' + libAttr + '>' + icon(a.fav ? 'heart-fill' : 'heart') + (a.fav ? '已收藏' : '收藏') + '</button>' +
            (foreign ? '' : '<button class="btn" data-act="more-album" data-id="' + a.id + '">' + icon('more') + '更多</button>') +
          '</div>' +
        '</div>' +
      '</section>' +
      '<div class="track-toolbar">' +
        '<div class="tk-search">' + icon('search') + '<input id="tkSearch" placeholder="在本专辑中搜索…" value="' + esc(state.detailQ) + '"></div>' +
        '<button class="chip" data-act="sort">' + icon('sort') + (state.sortDesc ? '倒序' : '正序') + '</button>' +
        '<span class="tk-count">' + filtered.length + ' / ' + a.count + ' ' + unit + '</span>' +
      '</div>' +
      '<div class="track-list" id="trackList">' + trackHtml + '</div>' +
      '<div id="trackPager">' + pagerHtml(filtered.length, unit) + '</div>' +
      /* 手机端没有分页条，列表底部挂一条收尾提示，滚到底再填文案 */
      (isPhone() ? '<div class="track-end" id="trackEnd">' + (trackTail ? '' : TRACK_END) + '</div>' : '');

    if (foreign && B.libId) wrap.dataset.browse = B.libId;
    return wrap;
  }

  function sortedTracks(a, M) {
    const model = M || L;
    const list = model.albumTracks(a.id).slice();
    if (state.sortDesc) list.reverse();
    return list;
  }

  function albumTracksFiltered(a, M) {
    const list = sortedTracks(a, M);
    if (!state.detailQ) return list;
    /* 与全站搜索同一套匹配：拼音 / 首字母在专辑内也生效 */
    return list.filter(t => FM.search.matchText(t.title, state.detailQ));
  }

  /* 分页：页码越界时自动收敛，避免筛选后停在不存在的页 */
  function pageSlice(list) {
    const pages = Math.max(1, Math.ceil(list.length / PAGE));
    state.page = Math.min(Math.max(0, state.page), pages - 1);
    const from = state.page * PAGE;
    return { items: list.slice(from, from + PAGE), from: from, pages: pages };
  }

  /* 「加入队列」用：在专辑详情页只排当前这一页（手机端没有「页」，按已经滚出来的那些集），
     其它地方退回整张 */
  function currentQueueTracks(id) {
    const a = L.album(id);
    if (!a) return [];
    if (state.view === 'album' && state.albumId === id) {
      const list = albumTracksFiltered(a);
      return isPhone() ? list.slice(0, state.trackShown || PAGE) : pageSlice(list).items;
    }
    return L.albumTracks(id);
  }

  /* 页码窗口：总页数少就全列；否则「首页 + 当前页附近 5 个 + 末页」，缺的用 null 顶上（画成省略号） */
  function pageSeq(page, pages) {
    const WIN = 5;
    const out = [];
    if (pages <= WIN + 2) {
      for (let i = 0; i < pages; i++) out.push(i);
      return out;
    }
    let lo = page - 2, hi = page + 2;
    if (lo < 0) { lo = 0; hi = WIN - 1; }
    if (hi > pages - 1) { hi = pages - 1; lo = pages - WIN; }
    if (lo > 0) {
      out.push(0);
      if (lo === 2) out.push(1);      /* 只差一个页码时补上，别用省略号占位 */
      else if (lo > 2) out.push(null);
    }
    for (let i = lo; i <= hi; i++) out.push(i);
    if (hi < pages - 1) {
      if (hi === pages - 2) out.push(pages - 1);
      else { out.push(null); out.push(pages - 1); }
    }
    return out;
  }

  /* 分页条：网页/桌面版按喜马拉雅那套排 —— 上一页、首页、省略号、当前页附近、
     末页、下一页，右侧跟一个「输入页码 / 跳转」。手机端不出分页条，改滚动加载 */
  function pagerHtml(total, unit) {
    if (isPhone()) return '';
    const pages = Math.max(1, Math.ceil(total / PAGE));
    if (pages <= 1) return '';
    const page = state.page;
    const u = unit || '集';

    const from = page * PAGE + 1;
    const to = Math.min(total, (page + 1) * PAGE);

    /* 先排 token（箭头/页码/省略号），再按相邻关系给同一段里的按钮打圆角，缺口处自然断开 */
    const seq = [{ arrow: 'prev', n: page - 1, off: page === 0 }];
    pageSeq(page, pages).forEach(function (n) { seq.push(n === null ? { gap: true } : { n: n }); });
    seq.push({ arrow: 'next', n: page + 1, off: page === pages - 1 });

    const html = seq.map(function (tk, i) {
      if (tk.gap) return '<span class="pg-gap">···</span>';
      const prev = seq[i - 1], next = seq[i + 1];
      const cls = ['page-btn'];
      if (tk.arrow) cls.push('arrow', tk.arrow);
      if (!tk.arrow && tk.n === page) cls.push('on');
      if (!prev || prev.gap) cls.push('r1');
      if (!next || next.gap) cls.push('r2');
      const label = tk.arrow === 'prev' ? '上一页' : tk.arrow === 'next' ? '下一页' : '第 ' + (tk.n + 1) + ' 页';
      return '<button class="' + cls.join(' ') + '" data-act="page" data-page="' + tk.n + '"' +
        (tk.off ? ' disabled' : '') + (cls.indexOf('on') >= 0 ? ' aria-current="page"' : '') +
        ' aria-label="' + label + '">' +
        (tk.arrow ? icon('chevron') : (tk.n + 1)) + '</button>';
    }).join('');

    return '<div class="track-pager pg-bar">' +
      '<span class="pg-info">第 ' + from + '–' + to + ' ' + u + ' · 共 ' + total + ' ' + u + '</span>' +
      '<div class="pg-ctl">' + html + '</div>' +
      '<div class="pg-jump">' +
        '<input id="pageJump" type="text" inputmode="numeric" autocomplete="off" placeholder="请输入页码" aria-label="跳转到指定页">' +
        '<button data-act="page-jump">跳转</button>' +
      '</div>' +
    '</div>';
  }

  /* 曲目列表的首屏内容：桌面按页切，手机先画一批、剩下的留在 trackTail 里等滚动加载 */
  function trackListHtml(list, B) {
    trackOpts = B || null;
    if (!isPhone()) {
      trackTail = null;
      return pageSlice(list).items.map(t => trackRow(t, trackOpts)).join('');
    }
    const shown = Math.min(list.length, state.trackShown || PAGE);
    trackTail = list.length > shown ? list : null;
    return list.slice(0, shown).map(t => trackRow(t, trackOpts)).join('');
  }

  /* 手机端滚到底：往现有列表里追加下一批，画完最后一批就把「已经到底啦~」挂上 */
  function appendTrackBatch() {
    const host = document.getElementById('trackList');
    if (!host) { trackTail = null; return; }   /* 已经换了页面：清掉尾巴，别让滚动加载空转 */
    if (!trackTail) return;
    const shown = host.children.length;
    const next = trackTail.slice(shown, shown + PAGE);
    if (next.length) {
      const tmp = document.createElement('div');
      tmp.innerHTML = next.map(t => trackRow(t, trackOpts)).join('');
      const frag = document.createDocumentFragment();
      while (tmp.firstChild) frag.appendChild(tmp.firstChild);
      host.appendChild(frag);
      applyPlayingState(host);
      state.trackShown = shown + next.length;
    }
    if (shown + next.length >= trackTail.length) trackTail = null;
    paintTrackEnd();
  }

  /* 列表底部的收尾提示：还有没画出来的就留空（空元素在 css 里不占位） */
  function paintTrackEnd() {
    const el = document.getElementById('trackEnd');
    if (el) el.textContent = trackTail ? '' : TRACK_END;
  }

  /* 翻页统一入口：页码在这里收敛到有效范围，翻完把视口滚回列表顶部 */
  function gotoPage(n) {
    const B = albumBrowse();
    const a = B.model && B.model.album(state.albumId);
    if (!a) return;
    const pages = Math.max(1, Math.ceil(albumTracksFiltered(a, B.model).length / PAGE));
    const p = Math.min(Math.max(0, isNaN(n) ? 0 : n), pages - 1);
    if (p === state.page) return;
    state.page = p;
    renderMain();
    /* 滚到工具栏（sticky），避免首行被它盖住 */
    const anchor = refs.view.querySelector('.track-toolbar') || document.getElementById('trackList');
    if (anchor && anchor.scrollIntoView) anchor.scrollIntoView({ block: 'start' });
  }

  /* 专辑详情页的「定位当前播放」键：底栏正在放这张专辑的某一集时才浮出来。
     暂停也留着 —— 回来接着听时更需要知道听到哪了 */
  function syncLocateFab() {
    const btn = refs.locateFab;
    if (!btn) return;
    const t = P.current;
    btn.hidden = !(t && !state.q && state.view === 'album' && state.albumId && t.albumId === state.albumId
      && !albumBrowse().foreign);   /* 跨库浏览的专辑是只读快照，当前播放不在里面，定位键没意义 */
  }

  /* 定位到当前播放这一集：先在列表里找到它的下标，把还没画出来的那页/那批补上，
     再滚到那一行（桌面按页、手机按已滚出来的批次；被专辑内搜索筛掉时先清搜索） */
  function locateCurrent() {
    const t = P.current;
    if (!t) return;
    const B = albumBrowse();
    /* 跨库浏览的专辑是别的库的只读快照，当前播放一定不在里面（专辑 / 曲目 id 跨库可能撞名） */
    if (!B.model || B.foreign) return;
    const a = B.model.album(t.albumId);
    if (!a) return;
    let list = albumTracksFiltered(a, B.model);
    let idx = list.findIndex(function (x) { return x.id === t.id; });
    let needRender = false;
    if (idx < 0) {
      if (!state.detailQ) { toast('当前播放不在这张专辑的节目里'); return; }
      state.detailQ = '';
      state.page = 0;
      state.trackShown = 0;
      list = albumTracksFiltered(a, B.model);
      idx = list.findIndex(function (x) { return x.id === t.id; });
      if (idx < 0) { toast('当前播放不在这张专辑的节目里'); return; }
      needRender = true;
    }
    if (isPhone()) {
      const need = Math.min(list.length, (Math.floor(idx / PAGE) + 1) * PAGE);
      if (need > (state.trackShown || PAGE)) { state.trackShown = need; needRender = true; }
    } else {
      const page = Math.floor(idx / PAGE);
      if (page !== state.page) { state.page = page; needRender = true; }
    }
    if (needRender) renderMain();
    const rows = U.$$('#trackList .track');
    const row = rows.filter(function (el) { return el.dataset.id === t.id; })[0];
    if (!row) return;
    row.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  /* 专辑详情的曲目行：两行（标题 / 时长），不放播放按钮 —— 点整行就播（见 onViewClick 的 .track 分支）。
     第二行：没听过的只显示时长；听过一部分的显示「已听位置 / 时长」，一眼能看出听到哪了；
     听完的「已听」跟在时长后面，标题那行只留视频这类内容标记。 */
  function trackRow(t, B) {
    /* B.foreign：跨库只读浏览的行——不读活动库的进度 / 下载 / 播放态（同 rel 同 id 会撞名），
       行与播放键带 data-lib，点击走 playTrackIn（先切库再播）；更多菜单隐藏 */
    const foreign = !!(B && B.foreign);
    const p = foreign ? null : L.progressOf(t.id);
    const playing = !foreign && P.current && P.current.id === t.id;
    const dur = t.duration || (p && p.d) || 0;
    const flag = p && p.done ? '<span class="tk-flag">已听</span>' : '';
    const vid = t.kind === 'video' ? '<span class="tk-flag vid">' + icon('video') + '视频</span>' : '';
    /* 和以前一样只在「听过一点、又没听完」时显示进度；5 秒以内当作没听过 */
    const pos = (!p || !p.done) && foreign === false && p && p.p > 5 && dur ? Math.min(p.p, dur) : 0;
    /* 时长单独包一层 .tk-dur：后台探到时长后 probeDurations 按这个类就地刷新，
       滚动加载出来的行也能更新，不会一直显示「—」 */
    const sub = pos ? '<span class="tk-cur">' + fmtT(pos) + '</span> / <span class="tk-dur">' + fmtT(dur) + '</span>'
      : '<span class="tk-dur">' + (dur ? fmtT(dur) : '—') + '</span>';
    const libAttr = foreign ? ' data-lib="' + esc(B.libId) + '"' : '';
    return '<li class="track' + (playing ? ' playing' : '') + '" data-id="' + t.id + '" data-album="' + t.albumId + '"' + libAttr + '>' +
      '<span class="tk-idx">' + (t.order + 1) + '</span>' +
      '<span class="tk-eq"><i></i><i></i><i></i></span>' +
      '<div class="tk-main tk-col">' +
        '<span class="tk-title-row">' + (foreign ? '' : dlFlag(t)) + vid + '<span class="tk-name" title="' + esc(t.title) + '">' + esc(t.title) + '</span></span>' +
        '<span class="tk-sub">' + icon('clock') + sub + flag + '</span>' +
      '</div>' +
      (foreign ? '' : '<button class="tk-more" data-act="more-track" data-id="' + t.id + '">' + icon('more') + '</button>') +
    '</li>';
  }

  /* opts.foreign：别的资源库的搜索结果。进度 / 下载标记 / 更多菜单都按 track id 查当前库，
     跨库时 id 可能撞上（rel 相同就同 id），一律不显示这些状态，避免张冠李戴 */
  /* 最近播放 / 继续收听 / 我收藏的声音 / 搜索结果音频 / 我的-历史 共用的声音行：
     布局参照广播电台列表（缩略图 + 主副两行 + 尾部操作），类名 .hist-row 与 .q-item 同构 */
  function flatTrack(t, opts) {
    const o = opts || {};
    const foreign = !!o.foreign;
    const a = foreign ? null : L.album(t.albumId);
    const alb = o.album || a;
    const p = foreign ? null : L.progressOf(t.id);
    const dur = t.duration || (p && p.d) || 0;
    const playing = !foreign && P.current && P.current.id === t.id;
    const pct = p && dur ? Math.min(100, Math.round((p.p || 0) / dur * 100)) : 0;
    const albumTitle = o.albumTitle || (alb ? alb.title : '');
    let cover = (alb && alb.cover) || '';
    if (!cover && alb && foreign && FM.covers && o.libId) cover = FM.covers.forAlbum(alb, o.libId) || '';
    const seedStyle = (alb && alb.seed != null) ? ' style="' + U.coverVars(alb.seed) + '"' : '';
    const initial = U.initials(albumTitle || t.title || '', true);
    const isIco = !cover && t.kind === 'video' && !alb;
    const art = cover
      ? '<img class="cover-img" loading="lazy" decoding="async" src="' + esc(cover) + '" alt="">'
      : (isIco ? icon('video') : '<span class="hr-char' + (initial.length > 2 ? ' word' : '') + '">' + esc(initial) + '</span>');
    const vid = t.kind === 'video' ? '<span class="tk-flag vid">' + icon('video') + '视频</span>' : '';
    const sub = albumTitle +
      (foreign && o.libName ? ' · ' + o.libName : '') +
      (!foreign && p && p.t ? ' · ' + U.fmtAgo(p.t) : '');
    const libAttr = (o.libId && !o.self) ? ' data-lib="' + esc(o.libId) + '"' : '';
    const rowUnit = isMusicLib(o.libId || FM.fs.activeId) ? '首' : '集';
    return '<div class="hist-row' + (playing ? ' playing' : '') + '" data-id="' + t.id + '" data-album="' + t.albumId + '"' + libAttr + '>' +
      '<span class="hr-thumb' + (cover ? ' has-photo' : '') + (isIco ? ' is-ico' : '') + '"' + seedStyle + '>' + art + '</span>' +
      '<div class="hr-meta">' +
        '<span class="hr-title-row">' + (foreign ? '' : dlFlag(t)) + vid + '<span class="hr-name" title="' + esc(t.title) + '">' + esc(t.title) + '</span></span>' +
        '<span class="hr-sub">' + esc(sub) + '</span>' +
      '</div>' +
      '<div class="hr-tail">' +
        (pct ? '<span class="hr-pct">' + pct + '%</span>' : '') +
        (dur ? '<span class="hr-dur">' + fmtT(dur) + '</span>' : '') +
        '<button class="hr-play" data-act="row-play" data-id="' + t.id + '"' + libAttr + ' title="' + (playing && P.playing ? '暂停' : '播放这一' + rowUnit) + '">' +
          icon(playing && P.playing ? 'pause' : 'play') + '</button>' +
        (foreign ? '' : '<button class="hr-more" data-act="more-track" data-id="' + t.id + '" title="更多">' + icon('more') + '</button>') +
      '</div>' +
    '</div>';
  }

  /* ── 时长探测（后台低并发） ──
     复用一个 <audio>/<video>：每集新建媒体元素，手机上光是初始化就要几十毫秒
     （实测 15 集就让主线程忙了 4 秒多），串行复用一个元素便宜得多。
     探不到时长的集记在 __noDur 上，同一会话不再重试（以前失败不记账，翻页/排序会重新探一遍）。 */
  let probeToken = 0;
  let probeAudio = null;
  let probeVideo = null;

  function readDuration(url, isVideo) {
    const el = isVideo
      ? (probeVideo || (probeVideo = document.createElement('video')))
      : (probeAudio || (probeAudio = document.createElement('audio')));
    return new Promise(function (res) {
      let done = false;
      let timer = 0;
      const finish = function (v) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        el.onloadedmetadata = null;
        el.onerror = null;
        try { el.removeAttribute('src'); el.load(); } catch (e) {}
        res(v);
      };
      timer = setTimeout(function () { finish(0); }, 8000);
      el.preload = 'metadata';
      el.muted = true;
      el.onloadedmetadata = function () { finish(isFinite(el.duration) ? el.duration : 0); };
      el.onerror = function () { finish(0); };
      el.src = url;
      try { el.load(); } catch (e) {}
    });
  }

  async function probeDurations(list) {
    const token = ++probeToken;
    if (!FM.fs.hasSource) return;
    /* 网盘库：探一次时长就要换一次直链 + 拉一次元数据，500 集会打爆上游限流，
       还会和正在播的那一集抢连接。时长等真正播放时由 loadedmetadata 写回。 */
    if (FM.fs.isAlist) return;
    const pool = list.filter(t => !t.duration && !t.__noDur).slice(0, 500);
    if (!pool.length) return;
    /* 屏幕上正在显示的那一页先探，用户先看到的那几行先有时长 */
    const visible = new Set();
    U.$$('.track', refs.view || document).forEach(function (row) { visible.add(row.dataset.id); });
    pool.sort(function (a, b) { return (visible.has(b) ? 1 : 0) - (visible.has(a) ? 1 : 0); });
    const applyDur = function (t, dur) {
      if (!(dur > 0)) return false;
      L.setDuration(t.id, dur);
      const cell = document.querySelector('.track[data-id="' + t.id + '"] .tk-dur');
      if (cell) cell.textContent = U.fmtTime(dur);
      return true;
    };
    for (let i = 0; i < pool.length; i++) {
      const t = pool[i];
      if (token !== probeToken) return;
      try {
        /* 需要转码或干脆不支持的格式（flv / ape / wv / wma）只让后端读文件头取时长：
           走 src() 会触发转码、或者拿到一个根本放不出来的 blob。ape/wv/wma 虽然不能播，
           时长照样能从文件头读出来，列表里不至于全是 --:--。
           读不到就记 __noDur（本次会话不再试）：否则没装 ffmpeg 的机器上
           每进一次专辑页都要白发几十个 HTTP/IPC 请求 */
        if (FM.media.needsTranscode(t.ext) || FM.media.unsupported(t.ext)) {
          const d = await FM.fs.duration(t.rel);
          if (token !== probeToken) return;
          if (!applyDur(t, d)) t.__noDur = true;
          continue;
        }
        const s = await FM.fs.src(t.rel);
        const dur = await readDuration(s.url, t.kind === 'video');
        if (s.revoke) s.revoke();
        if (token !== probeToken) return;
        if (!applyDur(t, dur)) t.__noDur = true;
      } catch (e) {
        t.__noDur = true;
      }
    }
  }

  /* ── 列表工具 ── */
  /* 专辑里最近一次没听完的那集及其进度记录；没有就返回 null。
     all 可传入已取好的 progressForLib()，避免按专辑反复重建同一张进度表。 */
  function resumeEntryOf(albumId, all) {
    return ABV ? ABV.resumeEntry(L.albumTracks(albumId), all || L.progressForLib()) : null;
  }

  /* 专辑的续播点：这张专辑里最近一次没听完的那集；没有就从头开始 */
  function resumeTrackOf(albumId) {
    const e = resumeEntryOf(albumId);
    return e ? e.t : null;
  }

  function playAlbumResume(albumId) {
    const list = L.albumTracks(albumId);
    if (!list.length) return;
    const t = resumeTrackOf(albumId);
    const i = t ? Math.max(0, list.findIndex(function (x) { return x.id === t.id; })) : 0;
    P.setQueue(list, i, { autoplay: true });
  }

  /* 详情页主按钮：这张专辑正在放就显示暂停，否则按有没有听过显示继续播放 / 播放全部 */
  function albumPlayLabel(a) {
    /* 原生视频播放器有自己的控件，网页这边不给“暂停”态，避免点了没反应 */
    const here = P.current && P.current.albumId === a.id && !P.nativeVideo;
    const playing = here && P.playing;
    const started = L.albumStat(a).started > 0;
    return { icon: playing ? 'pause' : 'play', text: playing ? '暂停播放' : (here || started ? '继续播放' : '播放全部') };
  }

  function syncAlbumPlayBtn() {
    const btn = document.querySelector('#view [data-act="album-play"]');
    if (!btn || btn.dataset.lib) return;   /* 跨库浏览的主按钮（data-lib）归只读快照，不按活动库改文案 */
    const a = L.album(btn.dataset.id);
    if (!a) return;
    const l = albumPlayLabel(a);
    btn.innerHTML = icon(l.icon) + l.text;
  }

  function continueList(limit) {
    const all = L.progressForLib();
    const out = [];
    Object.keys(all).forEach(function (id) {
      const p = all[id];
      const t = L.track(id);
      if (!t || !p) return;
      if (p.done) return;
      if (!p.p || p.p < 10) return;
      if (p.d && p.p >= p.d - 12) return;
      out.push(t);
      out[out.length - 1].__t = p.t || 0;
    });
    out.sort((x, y) => y.__t - x.__t);
    return out.slice(0, limit);
  }

  function recentList(limit) {
    const all = L.progressForLib();
    const rows = [];
    Object.keys(all).forEach(function (id) {
      const p = all[id];
      const t = L.track(id);
      if (!t || !p) return;
      rows.push({ t: t, at: p.t || 0 });
    });
    rows.sort((x, y) => y.at - x.at);
    return rows.slice(0, limit).map(r => r.t);
  }

  /* ── 收听统计 ─────────────────────────────────────────── */
  function viewStats() {
    const wrap = U.el('div'); wrap.className = 'stats-view';
    let mode = 'day';
    let lastData = null;                 /* 最近一次 summary，liveTick 用它替换今日值 */
    let axisTop = 900;                   /* 纵轴顶端秒数：柱高按它归一，刻度也按它画 */
    let detailKeys = '';                 /* 明细表的行结构，结构没变就只改数字 */
    let detailOpen = false;              /* 明细默认折叠，展开后才生成表格 */
    let resyncing = false;               /* 今日档跨小时重绘中，避免每秒重复触发 */
    let liveTimer = null, unsub = null, alive = true;

    wrap.innerHTML =
      '<div class="stats-head">' +
        '<h1 class="stats-title">收听统计</h1>' +
        '<div class="seg" id="statsSeg">' +
          '<button class="seg-btn active" data-mode="day">今日</button>' +
          '<button class="seg-btn" data-mode="yday">昨天</button>' +
          '<button class="seg-btn" data-mode="d7">7 天</button>' +
          '<button class="seg-btn" data-mode="d30">30 天</button>' +
        '</div>' +
      '</div>' +
      '<section class="stats-hero">' +
        '<div class="hero-top"><div class="hero-label">收听时长 · <b id="scopeLabel">今日</b></div></div>' +
        '<div class="hero-num"><span class="val" id="durBig">0</span><span class="hero-unit" id="durUnit">分钟</span></div>' +
        '<div class="hero-sub" id="durSub">今天还没开始收听</div>' +
        '<div class="stats-chart">' +
          '<div class="chart-y" id="durY" aria-hidden="true"></div>' +
          '<div class="chart-plot">' +
            '<div class="chart-grid" id="durGrid" aria-hidden="true"></div>' +
            '<div class="hero-bars" id="durBars" aria-hidden="true"></div>' +
          '</div>' +
        '</div>' +
        '<div class="hero-foot">' +
          '<span id="rangeText">今天 · 0–23 时</span>' +
          '<span>共 <b id="countNum">0</b> <span id="countUnit">小时</span>有记录</span>' +
        '</div>' +
      '</section>' +
      '<section class="stats-detail" id="detailCard">' +
        '<button class="detail-head" id="detailToggle" type="button" aria-expanded="false" aria-controls="detailBody">' +
          '<span class="detail-title">明细数据</span>' +
          '<span class="detail-sub" id="detailSub"></span>' +
          '<span class="detail-caret" aria-hidden="true"></span>' +
        '</button>' +
        '<div class="detail-body" id="detailBody" hidden>' +
          '<div class="detail-list" id="detailList"></div>' +
        '</div>' +
      '</section>' +
      '<section class="stats-top">' +
        '<div class="top-head">' +
          '<div class="top-heading">' +
            '<h2 class="top-title">专辑 Top5</h2>' +
            '<span class="top-sub">历史累计</span>' +
          '</div>' +
          '<div class="seg seg-sm" id="topSeg">' +
            '<button class="seg-btn active" data-scope="all">全库</button>' +
            '<button class="seg-btn" data-scope="lib">当前库</button>' +
          '</div>' +
        '</div>' +
        '<div class="top-list" id="topList"></div>' +
        '<div class="top-foot">只统计历史累计收听时长，不随上方时间档变化</div>' +
      '</section>';

    const $ = function (id) { return wrap.querySelector('#' + id); };
    function hm(n) { return (n < 10 ? '0' : '') + n; }

    /* 明细折叠：默认收起，点开时先用手上的 summary 秒开，再取一次最新数据覆盖 */
    $('detailToggle').onclick = function () {
      detailOpen = !detailOpen;
      $('detailCard').classList.toggle('open', detailOpen);
      $('detailToggle').setAttribute('aria-expanded', detailOpen ? 'true' : 'false');
      $('detailBody').hidden = !detailOpen;
      if (!detailOpen) { detailKeys = ''; return; }
      if (lastData) renderDetail(lastData);
      const m = mode;
      FM.stats.summary(m).then(function (d) {
        if (!alive || !detailOpen || m !== mode || !d) return;
        renderDetail(d);
      }).catch(function () { });
    };

    /* 标签：今日/昨天档 0/6/12/18/23 时（今日额外标当前小时）；7 天每根日期；30 天每 5 天一个 */
    function labelsOf(bars, ti) {
      return bars.map(function (b, i) {
        if (mode === 'day' || mode === 'yday') {
          if (mode === 'day' && i === ti) return '现在';
          if (i % 6 === 0 || i === 23) return i + '时';
          return '';
        }
        if (i === ti) return '今天';
        if (mode === 'd30' && (bars.length - 1 - i) % 5 !== 0) return '';
        const d = new Date(String(b.day).replace(/-/g, '/'));
        return (d.getMonth() + 1) + '/' + d.getDate();
      });
    }

    /* 纵轴刻度：把峰值往上取到「整」时长，均分 4 格；候选步长都能整除成好看的分钟数 */
    const STEPS = [60, 120, 180, 300, 600, 900, 1200, 1800, 2700, 3600, 5400, 7200, 10800, 14400, 21600, 28800, 43200, 64800, 86400];
    function axisFor(maxSec) {
      const need = Math.max(maxSec, 60) / 4;
      for (let i = 0; i < STEPS.length; i++) if (STEPS[i] >= need) return STEPS[i] * 4;
      return STEPS[STEPS.length - 1] * 4;
    }
    function tickText(sec) {
      if (sec <= 0) return '0';
      if (sec < 3600) return Math.round(sec / 60) + '分';
      const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
      return m ? h + '小时' + m + '分' : h + '小时';
    }
    function drawAxis() {
      let y = '', g = '';
      for (let i = 0; i <= 4; i++) {
        y += '<span class="chart-tick" style="bottom:' + (i * 25) + '%">' + tickText(axisTop * i / 4) + '</span>';
        g += '<i class="chart-line' + (i === 0 ? ' base' : '') + '" style="bottom:' + (i * 25) + '%"></i>';
      }
      $('durY').innerHTML = y;
      $('durGrid').innerHTML = g;
    }

    /* 柱高按纵轴顶端归一；0 值不留桩，免得看着像「听过一点」。
       一条记录都没有时给 1 小时的固定刻度，别显示一条 0–4 分的怪轴 */
    function drawBars(bars, ti, labs) {
      const peak = Math.max.apply(null, bars.map(function (b) { return b.secs; }).concat([0]));
      axisTop = peak > 0 ? axisFor(peak) : 3600;
      drawAxis();
      const c = $('durBars');
      c.classList.toggle('dense', bars.length > 12);
      c.innerHTML = bars.map(function (b, i) {
        const h = b.secs > 0 ? Math.max(1.5, (b.secs / axisTop) * 100) : 0;
        return '<div class="hbar' + (i === ti ? ' on' : '') + '">' +
          '<div class="hbar-track"><div class="hbar-fill' + (b.secs > 0 ? '' : ' z') + '" style="height:' + h + '%">' +
          (i === ti ? '<span class="hbar-dot"></span>' : '') +
          '</div></div>' +
          '<div class="hbar-lab">' + labs[i] + '</div></div>';
      }).join('');
    }

    function scopeName(m) {
      if (m === 'day') return '今日';
      if (m === 'yday') return '昨天';
      return m === 'd7' ? '近 7 天' : '近 30 天';
    }
    function dayLabel(s) {
      const d = new Date(String(s).replace(/-/g, '/'));
      return (d.getMonth() + 1) + '月' + d.getDate() + '日';
    }

    function showDuration(total) {
      const big = $('durBig');
      if (total >= 3600) { big.textContent = (total / 3600).toFixed(1); $('durUnit').textContent = '小时'; }
      else { big.textContent = String(Math.floor(total / 60)); $('durUnit').textContent = '分钟'; }
      const empty = mode === 'day' ? '今天还没开始收听'
        : (mode === 'yday' ? '昨天没有收听记录'
          : (mode === 'd7' ? '最近 7 天还没开始收听' : '最近 30 天还没开始收听'));
      $('durSub').textContent = total > 0 ? scopeName(mode) + '已收听 ' + FM.stats.fmt(total) : empty;
    }

    /* ── 明细数据：今日按时段，7/30 天按天；只列有记录的，新的在前 ── */
    const WD = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    function peakHour(byHour) {
      if (!byHour || !byHour.length) return -1;
      let bi = -1, bv = 0;
      for (let i = 0; i < 24; i++) {
        const v = Number(byHour[i]) || 0;
        if (v > bv) { bv = v; bi = i; }
      }
      return bi;
    }
    function rowsOf(data) {
      const out = [];
      const hourly = data.mode === 'day' || data.mode === 'yday';
      data.bars.forEach(function (b) {
        if (!(b.secs > 0)) return;
        if (hourly) {
          /* 单个小时桶最多 60 分钟：超了就是多设备重叠，标出来便于核对 */
          out.push({
            key: hm(b.hour) + ':00–' + hm(b.hour + 1) + ':00',
            secs: b.secs, warn: b.secs > 3600, tip: b.secs > 3600 ? '超 60 分' : ''
          });
          return;
        }
        const d = new Date(String(b.day).replace(/-/g, '/'));
        const ph = peakHour(b.byHour);
        out.push({
          key: (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + WD[d.getDay()],
          secs: b.secs, warn: false,
          tip: ph >= 0 ? '峰值 ' + hm(ph) + ':00' : ''
        });
      });
      return out.reverse();
    }
    /* 折叠头右侧那行小字：收起时也要显示（不然看不出有没有数据） */
    function detailSummary(data) {
      const n = data.bars.filter(function (b) { return b.secs > 0; }).length;
      if (!n) return '';
      const hourly = data.mode === 'day' || data.mode === 'yday';
      return scopeName(data.mode) + ' · ' + n + (hourly ? ' 个时段' : ' 天有记录');
    }
    function renderDetail(data) {
      const rows = rowsOf(data);
      detailKeys = rows.map(function (r) { return r.key; }).join('|');
      $('detailSub').textContent = detailSummary(data);
      const peak = Math.max.apply(null, rows.map(function (r) { return r.secs; }).concat([1]));
      $('detailList').innerHTML = rows.length ? rows.map(function (r) {
        return '<div class="drow' + (r.warn ? ' warn' : '') + '">' +
          '<span class="d-k">' + r.key + (r.tip ? '<em>' + r.tip + '</em>' : '') + '</span>' +
          '<span class="d-bar"><i style="width:' + Math.max(2, (r.secs / peak) * 100) + '%"></i></span>' +
          '<b class="d-v">' + FM.stats.fmt(r.secs) + '</b>' +
          '</div>';
      }).join('') : '<div class="d-empty">这个区间还没有记录</div>';
    }
    /* 结构没变时只改数字，避免每秒重建 DOM */
    function patchDetail(data) {
      const rows = rowsOf(data);
      const peak = Math.max.apply(null, rows.map(function (r) { return r.secs; }).concat([1]));
      const nodes = wrap.querySelectorAll('#detailList .drow');
      for (let i = 0; i < nodes.length && i < rows.length; i++) {
        const v = nodes[i].querySelector('.d-v');
        if (v) v.textContent = FM.stats.fmt(rows[i].secs);
        const bar = nodes[i].querySelector('.d-bar i');
        if (bar) bar.style.width = Math.max(2, (rows[i].secs / peak) * 100) + '%';
      }
    }

    function paint(data) {
      lastData = data;
      const hourly = data.mode === 'day' || data.mode === 'yday';
      $('scopeLabel').textContent = scopeName(mode);
      showDuration(data.total);
      drawBars(data.bars, data.todayIndex, labelsOf(data.bars, data.todayIndex));
      $('rangeText').textContent = hourly
        ? (data.mode === 'day' ? '今天 · 0–23 时' : '昨天 · 0–23 时')
        : dayLabel(data.from) + ' – ' + dayLabel(data.to);
      $('countNum').textContent = data.bars.filter(function (b) { return b.secs > 0; }).length;
      $('countUnit').textContent = hourly ? '小时' : '天';
      /* 明细默认收起：收起时只更新头部那行小字，不建表；展开时才生成/刷新 */
      $('detailSub').textContent = detailSummary(data);
      if (detailOpen) renderDetail(data);
      else detailKeys = '';
    }

    /* ── 专辑 Top5 榜 ──
       口径是历史累计（不受上面的今日 / 7 天 / 30 天影响），所以单独取数：
       进页与 30 秒定时各查一次，播放中不跟着 tick 重排 DOM。 */
    let topScope = 'all';
    let topSeq = 0;
    let topLoadedScope = '';     /* 哪个维度已经成功加载过：失败时据此决定保留旧列表还是给提示 */

    function hasLib() { return !!(FM.fs && FM.fs.activeId); }
    function curRoot() { return (FM.lib && FM.lib.rootKey) || ''; }
    /* 库根键归一：服务端落库时已经统一过大小写和斜杠，客户端这里只做比较用 */
    function normRoot(s) { return String(s || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase(); }

    /* 跨库榜单行：服务端/主进程已经补了 libId；旧版本再从库列表按目录反查兜底 */
    function libIdOfRow(r) {
      if (r.libId) return String(r.libId);
      if (!FM.fs || !FM.fs.libs) return '';
      const key = normRoot(r.libRoot);
      if (!key) return '';
      const hit = (FM.fs.libs() || []).find(function (l) { return normRoot(l.path) === key; });
      return hit ? hit.id : '';
    }

    /* 别的库的专辑不在内存模型里：从该库的本地索引缓存按 albumId 还原目录名。
       covers.js 的 forAlbum 靠 dirName / key 匹配，只有 title 是匹配不到精确条目的 */
    function foreignAlbum(libId, albumId) {
      if (!libId || !FM.db || !FM.db.index || !FM.lib || !FM.lib.indexAlbums) return null;
      try {
        const idx = FM.db.index(libId);
        if (!idx) return null;
        const list = FM.lib.indexAlbums(idx) || [];
        for (let i = 0; i < list.length; i++) if (list[i] && list[i].id === albumId) return list[i];
      } catch (e) {}
      return null;
    }

    function topCatName(a) {
      if (!a || !Array.isArray(a.cats) || !a.cats.length) return '';
      const list = (FM.lib && FM.lib.cats) ? FM.lib.cats() : [];
      const hit = list.find(function (c) { return String(c.id) === String(a.cats[0]); });
      return hit ? hit.name : '';
    }

    function renderTop(rows) {
      const box = $('topList');
      if (!rows.length) {
        box.innerHTML = '<div class="top-empty">' +
          (topScope === 'lib'
            ? (hasLib() ? '当前资源库暂无收听记录' : '请先进入一个资源库')
            : '还没有专辑收听数据，本功能从当前版本开始累计') +
          '</div>';
        return;
      }
      const peak = Math.max.apply(null, rows.map(function (r) { return r.secs; }).concat([1]));
      const here = normRoot(curRoot());
      box.innerHTML = rows.map(function (r, i) {
        /* albumId 是目录路径哈希：两个库里同名目录会撞成同一个 id，
           所以先按 libRoot 判断是不是当前库，再决定能不能用内存里的专辑对象
           （跨库行用当前库的同名对象会拿错标题和封面） */
        const sameLib = !r.libRoot || !here || normRoot(r.libRoot) === here;
        const a = (sameLib && FM.lib) ? FM.lib.album(r.albumId) : null;
        const title = (a && a.title) || r.title || '未命名专辑';
        const initial = initialOf(a || { title: title });
        /* 跨库封面：该库索引缓存里有对应专辑就按目录名查；没有就退回标题快照做相似匹配 */
        let cover = a && a.cover;
        if (!cover && !sameLib && FM.covers) {
          const lid = libIdOfRow(r);
          if (lid) cover = FM.covers.forAlbum(foreignAlbum(lid, r.albumId) || { dirName: r.title || '' }, lid);
        }
        const art = cover
          ? '<img class="cover-img" loading="lazy" decoding="async" src="' + esc(cover) + '" alt="">'
          : '<span class="top-rings"><i></i><i></i><i></i></span>' +
            '<span class="top-char' + (initial.length > 2 ? ' word' : '') + '">' + esc(initial) + '</span>';
        const open = !!a && sameLib;
        const bits = [];
        const cn = topCatName(a);
        if (cn) bits.push(cn);
        if (a && a.count) bits.push(a.count + ' 集');
        if (!sameLib) bits.push('其他资源库');
        /* 跨库专辑没有内存对象：用 id 哈希当种子，保证同一条目每次颜色一致（coverVars 只吃数字） */
        const seed = (a && Number(a.seed)) || U.hash(r.albumId);
        const pct = Math.max(2, Math.round((r.secs / peak) * 100));
        return '<div class="top-row' + (i === 0 ? ' lead' : '') + '"' +
          ' data-id="' + esc(r.albumId) + '"' + (open ? ' data-open="1"' : '') + '>' +
          '<span class="top-rank r' + (i + 1) + '">' + (i + 1) + '</span>' +
          '<span class="top-cover" style="' + U.coverVars(seed) + '">' + art + '</span>' +
          '<span class="top-meta"><span class="top-name" title="' + esc(title) + '">' + esc(title) + '</span>' +
            (bits.length ? '<span class="top-desc">' + esc(bits.join(' · ')) + '</span>' : '') + '</span>' +
          '<b class="top-val">' + esc(FM.stats.fmt(r.secs)) + '</b>' +
          '<i class="top-bar" style="width:' + pct + '%"></i>' +
          '</div>';
      }).join('');
      /* 换维度时整组淡入上浮：只动列表，不重绘整页 */
      box.classList.remove('fade-in');
      void box.offsetWidth;
      box.classList.add('fade-in');
    }

    function renderTopError(msg) {
      $('topList').innerHTML = '<div class="top-empty top-fail">' + esc(msg) + '</div>';
    }

    function refreshTop() {
      const scope = topScope;
      const libId = scope === 'lib' ? ((FM.fs && FM.fs.activeId) || null) : null;
      if (scope === 'lib' && !libId) { topLoadedScope = ''; renderTop([]); return; }
      const seq = ++topSeq;
      /* 失败（断网 / 403 / 限流）不能显示成「还没有数据」：这个维度有过成功结果就保留旧列表 */
      const fail = function () {
        if (!alive || seq !== topSeq || scope !== topScope) return;
        if (topLoadedScope !== scope) renderTopError('榜单暂时加载不出来，稍后会自动重试');
      };
      Promise.resolve()
        /* 先把未落库的秒数冲出去，刚听完的专辑才可能出现在榜单里 */
        .then(function () { return FM.stats.flush(); })
        .then(function () { return FM.stats.albumTop(libId, 5); })
        .then(function (res) {
          /* 切维度期间返回的旧结果直接丢弃 */
          if (!alive || seq !== topSeq || scope !== topScope) return;
          if (!res || res.ok === false) { fail(); return; }
          topLoadedScope = scope;
          const rows = res.rows || [];
          renderTop(rows);
          warmTopCovers(rows, seq, scope);
        })
        .catch(fail);
    }

    /* 别的库的封面索引按需读一次：读到之前跨库条目只有首字渐变，读完后补一次静默重绘。
       同一个库一个会话只读一次，之后都是同步查表（和搜索页同一套机制） */
    function warmTopCovers(rows, seq, scope) {
      if (!FM.covers || !FM.covers.ensureLib) return;
      const hereKey = normRoot(curRoot());
      const ids = [];
      rows.forEach(function (r) {
        if (!r.libRoot || normRoot(r.libRoot) === hereKey) return;
        const id = libIdOfRow(r);
        if (id && id !== (FM.fs && FM.fs.activeId) && ids.indexOf(id) < 0) ids.push(id);
      });
      if (!ids.length) return;
      Promise.all(ids.map(function (id) { return FM.covers.ensureLib(id); })).then(function (rs) {
        if (rs.indexOf(true) < 0) return;         /* 没有新读到：不重绘，免得闪一下 */
        if (!alive || seq !== topSeq || scope !== topScope) return;
        renderTop(rows);
      }).catch(function () {});
    }

    async function refreshDuration(m) {
      let data = null;
      try { data = await FM.stats.summary(m); } catch (e) { data = null; }
      /* 请求期间切了档位就作废，避免用旧数据覆盖新档位 */
      if (!alive || !data || m !== mode) return;
      paint(data);
    }

    function setMode(m) {
      mode = m;
      /* 限定在时间档那组：页面上还有榜单的「全库 / 当前库」分段控件，
         全量遍历会把它的高亮一起清掉 */
      wrap.querySelectorAll('#statsSeg .seg-btn').forEach(function (x) { x.classList.toggle('active', x.dataset.mode === m); });
      refreshDuration(m);
    }

    /* 打开统计页 / 30 秒定时：先等基线刷新完，再取数重绘，避免首屏显示 0 或旧值 */
    async function refreshAll() {
      try { await FM.stats.refresh(); } catch (e) {}
      if (!alive) return;
      refreshDuration(mode);
      refreshTop();
    }

    /* 实时：只用内存里的今日数据，不触发后端请求。
       今日档的一根柱是「这一个小时」，7/30 天档最后一根才是「今天全天」——
       两者别混用，否则播放中当前小时会显示成全天总量（时长看着严重偏高）。 */
    function liveTick() {
      if (!alive || !lastData) return;
      if (mode === 'yday') return;          /* 昨天的数据已经定死，没有实时值 */
      const live = FM.stats.today();
      const nowH = new Date().getHours();

      /* 今日档跨小时：高亮该挪到新的一格，整组重绘一次 */
      if (mode === 'day' && lastData.todayIndex !== nowH) {
        if (!resyncing) {
          resyncing = true;
          refreshDuration('day').then(function () { resyncing = false; });
        }
        return;
      }

      const tSec = mode === 'day' ? (live.byHour[nowH] || 0) : live.secs;
      const ti = lastData.todayIndex;
      const bars = lastData.bars.map(function (b, i) { return i === ti ? tSec : b.secs; });
      const total = bars.reduce(function (a, v) { return a + v; }, 0);
      lastData.total = total;
      lastData.todaySec = live.secs;
      showDuration(total);

      /* 今日值顶破纵轴顶端就整组重画（刻度得跟着变），否则只改柱高 */
      if (tSec > axisTop) {
        drawBars(lastData.bars.map(function (b, i) { return Object.assign({}, b, { secs: bars[i] }); }),
          ti, labelsOf(lastData.bars, ti));
      } else {
        const nodes = wrap.querySelectorAll('.hbar');
        for (let i = 0; i < nodes.length; i++) {
          const f = nodes[i].querySelector('.hbar-fill');
          if (!f) continue;
          f.classList.toggle('z', !(bars[i] > 0));
          f.style.height = (bars[i] > 0 ? Math.max(1.5, Math.min(100, (bars[i] / axisTop) * 100)) : 0) + '%';
        }
      }

      /* 明细跟着走：把今日那根换成实时值。收起时只刷新头部那行小字，不建表 */
      const data = Object.assign({}, lastData, {
        bars: lastData.bars.map(function (b, i) { return Object.assign({}, b, { secs: bars[i] }); })
      });
      $('detailSub').textContent = detailSummary(data);
      if (!detailOpen) return;
      if (rowsOf(data).map(function (r) { return r.key; }).join('|') === detailKeys) patchDetail(data);
      else renderDetail(data);
    }

    /* 事件绑定 */
    $('statsSeg').onclick = function (e) { const b = e.target.closest('.seg-btn'); if (b) setMode(b.dataset.mode); };
    $('topSeg').onclick = function (e) {
      const b = e.target.closest('.seg-btn');
      if (!b || b.disabled || b.dataset.scope === topScope) return;
      /* 不在渲染时禁死按钮：进页那一刻库可能还没加载完，禁用了就再也不会恢复 */
      if (b.dataset.scope === 'lib' && !hasLib()) { toast('请先进入一个资源库', 'warn'); return; }
      topScope = b.dataset.scope;
      wrap.querySelectorAll('#topSeg .seg-btn').forEach(function (x) {
        x.classList.toggle('active', x.dataset.scope === topScope);
      });
      refreshTop();
    };
    /* 只有当前库里存在的专辑才能跳详情；跨库条目只展示 */
    $('topList').onclick = function (e) {
      const row = e.target.closest('.top-row');
      if (!row || row.dataset.open !== '1') return;
      go('#/album/' + row.dataset.id);
    };

    /* 初次填充：等基线刷新完成后统一重绘，避免首屏显示 0 或旧值 */
    refreshAll();

    /* 实时刷新：播放中随 tick 更新时长与当前柱；每 30 秒重新取数一次 */
    unsub = FM.stats.on('tick', liveTick);
    liveTimer = setInterval(refreshAll, 30000);

    /* 显式卸载：renderMain 换页前会调用，不依赖「下一次 tick」才清理 */
    statsViewTeardown = function () {
      alive = false;
      if (unsub) { unsub(); unsub = null; }
      if (liveTimer) { clearInterval(liveTimer); liveTimer = null; }
    };

    return wrap;
  }

  /* ── 欢迎页 ── */
  function renderWelcome() {
    /* 「我的」不依赖资源库：直链 #/me 且还没库时也照常画独立页，不落回选库引导 */
    if (state.view === 'me' && !state.q) { renderMain(); return; }
    const v = refs.view;
    const srv = !!FM.fs.server;
    const secure = FM.fs.supportsPicker();
    const app = !srv && !!FM.android;      /* 安卓壳里但没读到库 */
    const web = !!FM.fs.serverReached && !FM.android && !FM.fs.desktop;  /* 连到服务端但还没资源库（网页端） */
    /* 四种空状态：远端有库 / 壳里读不到库 / 网页端连到服务端但没库 / 本机浏览器还没选目录 */
    let text, steps, actions;
    if (srv) {
      text = FM.android
        ? '远端模式：资源库由主机上的目录「' + esc(FM.fs.rootName || '远程资源库') + '」提供。<br>加书请在主机上放进这个目录并重新扫描，手机这边会自动同步。'
        : (canManageLib()
          ? '远端模式：资源库由主机上的目录「' + esc(FM.fs.rootName || '远程资源库') + '」提供。<br>加书请在主机上放进这个目录，再点下面的重新扫描。'
          : '远端模式：资源库由主机上的目录「' + esc(FM.fs.rootName || '远程资源库') + '」提供。<br>加书请在主机上放进这个目录，内容更新后会在你下次打开时自动同步。');
      steps = FM.android
        ? '<span class="step"><b>1</b>主机放入音频</span>' +
          '<span class="step"><b>2</b>主机重新扫描</span>' +
          '<span class="step"><b>3</b>手机自动同步</span>'
        : '<span class="step"><b>1</b>主机放入音频</span>' +
          '<span class="step"><b>2</b>重新扫描</span>' +
          '<span class="step"><b>3</b>分类、倍速、播放</span>';
      /* 手机端的扫描入口在顶栏设置里（「重新扫描」）；这里只留重试（连不上主机时用）。
         网页端普通用户禁用扫描（只读）。 */
      actions = FM.android
        ? '<button class="btn" data-act="retry" style="height:44px;padding:0 22px">' + icon('refresh') + '重试连接</button>'
        : (canManageLib()
          ? '<button class="btn btn-primary" data-act="rescan" style="height:44px;padding:0 26px">' + icon('refresh') + '重新扫描</button>'
          : '');
    } else if (app) {
      text = '还没读到电脑上的资源库。<br>先在电脑端添加一个有声书目录，或确认服务是否在运行。';
      steps = '<span class="step"><b>1</b>电脑上运行服务</span>' +
        '<span class="step"><b>2</b>添加资源库</span>' +
        '<span class="step"><b>3</b>手机自动读到</span>';
      actions = '<button class="btn btn-primary" data-act="retry" style="height:44px;padding:0 26px">' + icon('refresh') + '重试连接</button>' +
        /* 服务器地址同样只对管理员开放；连不上服务端无法判定角色时保留恢复入口 */
        (canManageLib()
          ? '<button class="btn" data-act="app-settings" style="height:44px;padding:0 20px">' + icon('edit') + '服务器地址</button>'
          : '');
    } else if (web) {
      /* 连到服务端但还没资源库：管理员可以给服务器指定目录，普通用户只能等管理员加 */
      if (FM.fs.isAdmin) {
        text = '还没有资源库。点下面的「添加资源库」，在运行服务的那台机器上指定一个存放音频的目录。';
        steps = '<span class="step"><b>1</b>指定服务器目录</span>' +
          '<span class="step"><b>2</b>自动扫描</span>' +
          '<span class="step"><b>3</b>分类、倍速、播放</span>';
        actions = '<button class="btn btn-primary" data-act="scan" style="height:44px;padding:0 26px">' + icon('folder') + '添加资源库</button>';
      } else {
        text = '还没有资源库，请联系管理员添加。';
        steps = '';
        actions = '';
      }
    } else {
      text = '选择一个存放有声书的文件夹，星海 FM 会自动扫描并整理成专辑。';
      steps = '<span class="step"><b>1</b>选择文件夹</span>' +
        '<span class="step"><b>2</b>自动扫描</span>' +
        '<span class="step"><b>3</b>分类、倍速、播放</span>';
      actions = '<button class="btn btn-primary" data-act="scan" style="height:44px;padding:0 26px">' + icon('folder') + '添加资源库</button>';
    }
    v.innerHTML = '<div class="welcome">' +
      '<div class="welcome-orbit"><i></i><i></i><i></i><div class="core">' + icon('headphones') + '</div></div>' +
      '<h1>让本地的声音<em>活起来</em></h1>' +
      '<p>' + text + '</p>' +
      '<div class="steps">' + steps + '</div>' +
      '<div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center;margin-top:6px">' + actions + '</div>' +
      (!srv && !app && !secure ? '<div class="notice" style="max-width:520px;text-align:left">' + icon('moon') +
        '<div>当前以 file:// 方式打开，浏览器会禁用目录记忆功能，每次打开都需要重新选择文件夹。<br>而且这种模式的资源库列表只存在这个页面自己的存储里，和桌面版 / 网址访问用的不是同一份。<br>想让它们统一，用 <b>启动.bat</b>（localhost）或桌面版打开。</div></div>' : '') +
    '</div>';
  }

  /* ── 事件绑定 ── */
  function bindChrome() {
    /* 壳里切浅色 / 深色：有声书播放页的系统栏跟着页面明暗切换 */
    document.addEventListener('fm-theme', syncChrome);
    function goHome() { go('#/'); closeDrawer(); }
    refs.brand.addEventListener('click', goHome);
    refs.brand.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goHome(); }
    });
    /* 手机顶栏：子页左侧是返回箭头，首页左侧是品牌（看/切资源库），右侧设置菜单。
       箭头是原生 <button>，Enter/Space 自带激活，别再手写 keydown（否则会走两遍） */
    if (refs.tbBack) refs.tbBack.addEventListener('click', goBack);
    if (refs.tbBrand) {
      refs.tbBrand.addEventListener('click', openLibSwitch);
      refs.tbBrand.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openLibSwitch(); }
      });
    }
    if (refs.btnSettings) refs.btnSettings.addEventListener('click', openSettingsDrawer);
    refs.libSwitch.addEventListener('click', function () { openLibMenu(refs.libSwitch); });
    if (refs.btnLogout) {
      refs.btnLogout.addEventListener('click', function () { location.href = '/__auth/logout'; });
    }
    refs.btnAddCat.addEventListener('click', function () { editCat(null); });
    refs.btnMenu.addEventListener('click', function () {
      /* 窄屏：侧栏是抽屉，开/关；宽屏：整列折叠，状态记到本地 */
      if (window.matchMedia('(max-width:979.98px)').matches) {
        if (refs.sidebar.classList.contains('open')) closeDrawer();
        else {
          refs.sidebar.classList.add('open');
          refs.drawerMask.classList.add('show');
          setMenuState();
        }
        return;
      }
      const app = $('app');
      const next = !app.classList.contains('side-collapsed');
      app.classList.toggle('side-collapsed', next);
      FM.store.write('sideCollapsed', next);
      setMenuState();
      /* 侧栏折叠/展开只改主区域宽度，不触发 window resize；等过渡结束后按新宽度重排首页 */
      setTimeout(homeColsSync, 420);
    });
    refs.drawerMask.addEventListener('click', function () { closeDrawer(); });
    /* 从窄屏拖宽时把抽屉状态收干净，否则遮罩会留在上面挡住点击 */
    window.matchMedia('(max-width:979.98px)').addEventListener('change', function (e) {
      if (!e.matches) closeDrawer();
    });
    refs.nav.addEventListener('click', function (e) {
      const btn = e.target.closest('[data-hash]');
      if (btn) go(btn.dataset.hash);
      closeDrawer();
    });
    refs.catList.addEventListener('click', function (e) {
      if (catDragId) return;
      const edit = e.target.closest('[data-act="edit-cat"]');
      if (edit) { editCat(edit.dataset.id); return; }
      const item = e.target.closest('.cat-item');
      if (item) { go('#/cat/' + item.dataset.cat); closeDrawer(); }
    });

    refs.catList.addEventListener('dragstart', function (e) {
      const item = e.target.closest('.cat-item');
      if (!item || !canManageLib() || navLocked() || isMobileDevice()) { e.preventDefault(); return; }
      catDragId = item.dataset.cat;
      item.classList.add('dragging');
      try {
        e.dataTransfer.setData('application/x-fm-cat', catDragId);
        e.dataTransfer.effectAllowed = 'move';
      } catch (err) {}
    });
    refs.catList.addEventListener('dragend', function () {
      catDragId = null;
      U.$$('.cat-item').forEach(function (item) {
        item.classList.remove('dragging', 'drop-before', 'drop-after');
      });
    });

    /* 分类排序与专辑归类使用不同的数据类型，避免拖拽目标混淆 */
    refs.catList.addEventListener('dragover', function (e) {
      const item = e.target.closest('.cat-item');
      if (!item) return;
      if (catDragId && catDragId !== item.dataset.cat) {
        e.preventDefault();
        const rect = item.getBoundingClientRect();
        item.classList.toggle('drop-before', e.clientY < rect.top + rect.height / 2);
        item.classList.toggle('drop-after', e.clientY >= rect.top + rect.height / 2);
        return;
      }
      if (!catDragId && dragId) {
        e.preventDefault();
        item.classList.add('drop-target');
      }
    });
    refs.catList.addEventListener('dragleave', function (e) {
      const item = e.target.closest('.cat-item');
      if (item && !item.contains(e.relatedTarget)) item.classList.remove('drop-target', 'drop-before', 'drop-after');
    });
    refs.catList.addEventListener('drop', function (e) {
      const item = e.target.closest('.cat-item');
      if (!item) return;
      const type = e.dataTransfer.types && Array.from(e.dataTransfer.types);
      if (catDragId || (type && type.indexOf('application/x-fm-cat') >= 0)) {
        e.preventDefault();
        const source = catDragId || e.dataTransfer.getData('application/x-fm-cat');
        const ids = L.cats().map(function (c) { return c.id; });
        const from = ids.indexOf(source), target = ids.indexOf(item.dataset.cat);
        if (from >= 0 && target >= 0 && from !== target) {
          const rect = item.getBoundingClientRect();
          const insertAfter = e.clientY >= rect.top + rect.height / 2;
          ids.splice(from, 1);
          ids.splice(target + (insertAfter ? 1 : 0) - (from < target ? 1 : 0), 0, source);
          if (L.reorderCats(ids)) { renderCats(); renderMain(); }
        }
        U.$$('.cat-item').forEach(function (el) { el.classList.remove('drop-before', 'drop-after'); });
        return;
      }
      e.preventDefault();
      item.classList.remove('drop-target');
      const id = e.dataTransfer.getData('text/plain') || dragId;
      if (id) { assignCat(id, item.dataset.cat, true); }
    });

    /* 非防抖：面板立刻标脏。防抖重绘前这段时间里，点击 / 回车都不许命中旧条目 */
    refs.searchInput.addEventListener('input', function () {
      if (!refs.searchPop.hidden) popInvalidate();
    });
    refs.searchInput.addEventListener('input', U.debounce(function () {
      const q = refs.searchInput.value.trim();
      refs.searchClear.hidden = !q;
      state.q = q;
      state.qMore = false;      /* 换了关键词就回到「只显示首屏」，别把上次的展开状态带过来 */
      /* 当前标签没命中了就自动换到有命中的那一栏，别让用户对着空列表继续打字 */
      if (q) {
        resolveSearchTab(q, state.qScope === 'cur' ? 'cur' : 'all');
        renderMain();
        popPaint();
      }
      else { route(); popPaint(); }   /* route 会关浮层，清空后重新给最近搜索 */
    }, 160));

    /* 聚焦即给建议：空输入看历史，有输入看实时命中 */
    refs.searchInput.addEventListener('focus', function () { popPaint(); });
    refs.searchInput.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        popPaint();                  /* 内容变了就按输入框当前值重绘，别在旧结果上移动光标 */
        if (refs.searchPop.hidden || !popItems.length) return;
        e.preventDefault();
        popSelect(popIdx + (e.key === 'ArrowDown' ? 1 : -1));
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        const v = refs.searchInput.value;
        /* 面板标脏 / 内容与生成面板时不一致：一律按当前输入提交搜索 */
        if (!popStale && popQuery === v.trim() && popIdx >= 0 && popItems[popIdx]) popAct(popItems[popIdx]);
        else submitSearch(v);
        return;
      }
      if (e.key === 'Escape' && !refs.searchPop.hidden) {
        /* 第一下只收浮层，第二下交给全局的「Esc 失焦」 */
        e.stopPropagation();
        popClose();
      }
    });
    /* mousedown 先拦下默认行为：否则 input 先失焦，click 还没到面板就被关掉了 */
    refs.searchPop.addEventListener('mousedown', function (e) { e.preventDefault(); });
    refs.searchPop.addEventListener('click', function (e) {
      const el = e.target.closest('[data-sp]');
      if (el) popAct(el);
    });
    document.addEventListener('mousedown', function (e) {
      if (!refs.searchPop || refs.searchPop.hidden) return;
      if (refs.searchWrap && refs.searchWrap.contains(e.target)) return;
      popClose();
    });

    refs.searchClear.addEventListener('click', function () {
      refs.searchInput.value = '';
      refs.searchClear.hidden = true;
      state.q = '';
      state.qMore = false;
      route();
      refs.searchInput.focus();   /* 清空后停在搜索框上，方便接着输入 */
      popPaint();
    });

    refs.view.addEventListener('scroll', function () {
      refs.topbar.classList.toggle('scrolled', refs.view.scrollTop > 8);
      if (onlineState.dailyOpen) onlineSyncDailyTop();
      if (onlineState.artistOpen) onlineSyncArtistTop();
      if (onlineState.plazaOpen) onlineSyncPlazaTop();
      if (onlineState.recOpen) onlineSyncRecTop();
      oaMaybeLoadMore();
      maybeLoadMore();
    });
  }

  function closeDrawer() {
    refs.sidebar.classList.remove('open');
    refs.drawerMask.classList.remove('show');
    setMenuState();
  }

  /* 菜单按钮的展开态：窄屏看抽屉，宽屏看折叠 */
  function setMenuState() {
    const narrow = window.matchMedia('(max-width:979.98px)').matches;
    const open = narrow
      ? refs.sidebar.classList.contains('open')
      : !$('app').classList.contains('side-collapsed');
    refs.btnMenu.setAttribute('aria-expanded', String(open));
    refs.btnMenu.title = narrow ? '打开菜单' : (open ? '收起侧栏' : '展开侧栏');
  }

  function bindView() {
    refs.view.addEventListener('click', onViewClick);
    refs.view.addEventListener('input', function (e) {
      if (e.target.matches && e.target.matches('[data-ab-search-input]')) {
        state.abInput = e.target.value;
        const clear = refs.view.querySelector('[data-act="ab-search-clear"]');
        if (clear) clear.hidden = !state.abInput;
        scheduleAbSearch();
        return;
      }
      if (e.target.matches && e.target.matches('[data-vl-search-input]')) {
        state.vlInput = e.target.value;
        const clear = refs.view.querySelector('[data-act="vl-search-clear"]');
        if (clear) clear.hidden = !state.vlInput;
        state.vlQ = state.vlInput.trim();
        vlPaintSearchResults();
        return;
      }
      if (e.target.id === 'tkSearch') {
        state.detailQ = e.target.value.trim();
        state.page = 0;
        state.trackShown = PAGE;      /* 换了关键词就从第一批重新滚 */
        const B = albumBrowse();
        const a = B.model && B.model.album(state.albumId);
        if (!a) return;
        const filtered = albumTracksFiltered(a, B.model);
        const box = document.getElementById('trackList');
        if (box) {
          box.innerHTML = trackListHtml(filtered, B);
          applyPlayingState(box);
          paintTrackEnd();
        }
        const unit = isMusicLib(B.libId) ? '首' : '集';
        const pager = document.getElementById('trackPager');
        if (pager) pager.innerHTML = pagerHtml(filtered.length, unit);
        const count = refs.view.querySelector('.tk-count');
        if (count) count.textContent = filtered.length + ' / ' + a.count + ' ' + unit;
      }
    });
    refs.view.addEventListener('submit', function (e) {
      if (e.target.matches && e.target.matches('[data-ab-search-form]')) {
        e.preventDefault();
        submitAbSearch();
      }
      if (e.target.matches && e.target.matches('[data-vl-search-form]')) {
        e.preventDefault();
        const inp = e.target.querySelector('[data-vl-search-input]');
        state.vlInput = inp ? inp.value : state.vlInput;
        state.vlQ = String(state.vlInput || '').trim();
        vlPaintSearchResults();
      }
    });
    /* 跳转框里按回车等于点「跳转」；本地有声书搜索框回车立即提交 */
    refs.view.addEventListener('keydown', function (e) {
      if (e.target.matches && e.target.matches('[data-ab-search-input]')) {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') { e.preventDefault(); submitAbSearch(); }
        return;
      }
      if (e.target.matches && e.target.matches('[data-vl-search-input]')) {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          state.vlQ = String(e.target.value || '').trim();
          vlPaintSearchResults();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          closeVlSearch();
        }
        return;
      }
      const abTab = e.target.closest && e.target.closest('.ab-tab');
      if (abTab) {
        const tabs = U.$$('.ab-tab', abTab.closest('.ab-tabs') || refs.view);
        const i = tabs.indexOf(abTab);
        let n = -1;
        if (e.key === 'ArrowRight') n = (i + 1) % tabs.length;
        else if (e.key === 'ArrowLeft') n = (i - 1 + tabs.length) % tabs.length;
        else if (e.key === 'Home') n = 0;
        else if (e.key === 'End') n = tabs.length - 1;
        if (n >= 0 && tabs[n] && tabs[n] !== abTab) {
          e.preventDefault();
          tabs[n].focus();
          tabs[n].click();
        }
        return;
      }
      const vlTab = e.target.closest && e.target.closest('.vl-tab');
      if (vlTab) {
        const tabs = U.$$('.vl-tab', vlTab.closest('.vl-tabs') || refs.view);
        const i = tabs.indexOf(vlTab);
        let n = -1;
        if (e.key === 'ArrowRight') n = (i + 1) % tabs.length;
        else if (e.key === 'ArrowLeft') n = (i - 1 + tabs.length) % tabs.length;
        else if (e.key === 'Home') n = 0;
        else if (e.key === 'End') n = tabs.length - 1;
        if (n >= 0 && tabs[n] && tabs[n] !== vlTab) {
          e.preventDefault();
          tabs[n].focus();
          tabs[n].click();
        }
        return;
      }
      if (e.target.id === 'pageJump' && e.key === 'Enter') {
        e.preventDefault();
        const btn = refs.view.querySelector('[data-act="page-jump"]');
        if (btn) btn.click();
      }
    });
    refs.view.addEventListener('pointermove', function (e) {
      const card = e.target.closest('.card');
      if (!card) return;
      const r = card.getBoundingClientRect();
      card.style.setProperty('--mx', (e.clientX - r.left) + 'px');
      card.style.setProperty('--my', (e.clientY - r.top) + 'px');
    });
    refs.view.addEventListener('dragstart', function (e) {
      const card = e.target.closest('.card');
      if (!card) return;
      dragId = card.dataset.id;
      try { e.dataTransfer.setData('text/plain', dragId); e.dataTransfer.effectAllowed = 'move'; } catch (err) {}
      card.classList.add('dragging');
    });
    refs.view.addEventListener('dragend', function (e) {
      const card = e.target.closest('.card');
      if (card) card.classList.remove('dragging');
      dragId = null;
      U.$$('.cat-item.drop-target').forEach(x => x.classList.remove('drop-target'));
    });
  }

  function onViewClick(e) {
    /* 首页自动补扫期间临时切库：页面内所有操作都停掉，避免点卡片/快捷入口串库 */
    if (document.body.classList.contains('home-scanning')) return;
    const actEl = e.target.closest('[data-act]');
    if (actEl) {
      const act = actEl.dataset.act;
      const id = actEl.dataset.id;
      switch (act) {
        case 'album-play': {
          /* 跨库浏览的专辑：先切到浏览库（停掉旧播放）再按整张专辑起播；
             浏览页本身（hash 指向的 tab / 专辑）切过来就是实时模型，留在原地不回首页 */
          if (actEl.dataset.lib) {
            playAlbumIn(actEl.dataset.lib, id, actEl.closest('[data-browse]') ? { keepRoute: true } : null);
            break;
          }
          const a = L.album(id);
          if (!a) break;
          if (P.current && P.current.albumId === id && !P.nativeVideo) P.toggle();
          else playAlbumResume(id);
          break;
        }
        case 'play-album': {
          /* 下载管理里点卡片播放：进下载详情页，队列只放已下载的 */
          if (state.view === 'downloads' || state.view === 'dlAlbum') { go('#/downloads/' + id); playDlTracks(id); break; }
          if (state.q) FM.search.history.push(state.q);
          if (state.abQ) FM.search.history.push(state.abQ);
          if (actEl.dataset.lib) {
            playAlbumIn(actEl.dataset.lib, id, actEl.closest('[data-browse]') ? { keepRoute: true } : null);
            break;
          }
          P.playAlbum(id); break;
        }
        case 'open-dl-album': if (id) go('#/downloads/' + id); break;
        case 'open-fav-tracks': go('#/fav/tracks'); break;
        case 'play-fav-tracks': { const list = favTrackList(); if (list.length) P.setQueue(list, 0, { autoplay: true }); break; }
        case 'dl-menu': dlAlbumMenu(id, actEl); break;
        case 'play-dl': playDlTracks(id); break;
        case 'row-play-dl': {
          const t = L.track(id);
          if (!t) break;
          if (P.current && P.current.id === id && P.media.src) P.toggle();
          else playDlTracks(t.albumId, id);
          /* 手机端点下载好的这一集，同样直接进详情页 */
          if (isPhone() && t.kind !== 'video') openSheet();
          break;
        }
        case 'dl-wait': toast('这集还在下载，下完才能播', 'warn'); break;
        case 'dl-batch': if (id) { state.dlSel = {}; go('#/downloads/' + id + '/remove'); } break;
        case 'dl-more-page': if (id) { state.dlMoreSel = {}; go('#/downloads/' + id + '/more'); } break;
        case 'dl-mine': go('#/downloads'); break;
        case 'dl-more-group': {
          const list = (actEl.dataset.ids || '').split(',').map(function (x) { return L.track(x); })
            .filter(function (t) { return t && !dlMap()[t.rel]; });
          if (!list.length) { toast('这一组已经下过了', 'warn'); break; }
          if (!(FM.android && FM.android.download && FM.android.download(list))) { toast('没排上队，稍后再试', 'warn'); break; }
          break;
        }
        case 'dl-more-toggle': {
          if (!state.dlMoreSel) state.dlMoreSel = {};
          if (state.dlMoreSel[id]) delete state.dlMoreSel[id]; else state.dlMoreSel[id] = true;
          renderMainKeepScroll();
          break;
        }
        case 'dl-more-all': {
          const sel = state.dlMoreSel || (state.dlMoreSel = {});
          const pend = L.albumTracks(state.albumId).filter(function (t) { return !dlMap()[t.rel]; });
          const all = pend.length > 0 && pend.every(function (t) { return !!sel[t.id]; });
          pend.forEach(function (t) { if (all) delete sel[t.id]; else sel[t.id] = true; });
          renderMainKeepScroll();
          break;
        }
        case 'dl-more-go': {
          const sel = state.dlMoreSel || {};
          const picked = L.albumTracks(id).filter(function (t) { return !!sel[t.id] && !dlMap()[t.rel]; });
          if (!picked.length) break;
          if (!(FM.android && FM.android.download && FM.android.download(picked))) { toast('没排上队，稍后再试', 'warn'); break; }
          /* 入队结果（含移动网络确认）由原生 toast，这里只负责回列表 */
          state.dlMoreSel = {};
          go('#/downloads/' + id);
          break;
        }
        case 'dl-toggle': {
          if (!state.dlSel) state.dlSel = {};
          if (state.dlSel[id]) delete state.dlSel[id]; else state.dlSel[id] = true;
          renderMainKeepScroll();
          break;
        }
        case 'dl-sel-all':
        case 'dl-sel-done': {
          const sel = state.dlSel || (state.dlSel = {});
          const pool = dlAll(state.albumId);
          const keep = act === 'dl-sel-done'
            ? pool.filter(function (t) { const p = L.progressOf(t.id); return !!(p && p.done); })
            : pool;
          const all = keep.length > 0 && keep.every(function (t) { return !!sel[t.id]; });
          keep.forEach(function (t) { if (all) delete sel[t.id]; else sel[t.id] = true; });
          renderMainKeepScroll();
          break;
        }
        case 'dl-del-selected': {
          const sel = state.dlSel || {};
          const rels = dlAll(state.albumId).filter(function (t) { return !!sel[t.id]; }).map(function (t) { return t.rel; });
          if (!rels.length) break;
          confirmModal({
            title: '删除 ' + rels.length + ' 集下载？',
            message: '这些文件会从手机里删掉。',
            note: '想再听可以重新下载，播放记录不受影响。',
            danger: true, okText: '删除'
          }).then(function (ok) {
            if (!ok) return;
            if (!(FM.android && FM.android.canRemoveMany)) { toast('App 版本太旧，更新 APK 后才能批量删除', 'warn'); return; }
            if (!FM.android.removeDownloads(rels)) { toast('删除失败，重试一次', 'warn'); return; }
            state.dlSel = {};
            toast('已删除 ' + rels.length + ' 集');
            go('#/downloads/' + id);
          });
          break;
        }
        case 'dl-remove': {
          const t = L.track(id);
          if (!t) break;
          confirmModal({
            title: '删除下载？',
            message: '「' + t.title + '」会从手机里删掉。',
            note: '想再听可以重新下载，播放记录不受影响。',
            danger: true, okText: '删除'
          }).then(function (ok) {
            if (!ok) return;
            if (!(FM.android && FM.android.canRemove)) { toast('App 版本太旧，更新 APK 后才能删除', 'warn'); return; }
            if (!FM.android.removeDownload(t.rel)) {
              toast('删除失败，去「管理 / 删除」里试试', 'warn');
              return;
            }
            toast('已删除下载');
            downloadsChanged();
          });
          break;
        }
        case 'queue-album': { const list = currentQueueTracks(id); if (!list.length) break; P.addToQueue(list); toast('已加入播放队列（' + list.length + (isMusicLib(FM.fs.activeId) ? ' 首' : ' 集') + '）'); break; }
        case 'fav': toggleFavorite(id, actEl.dataset.lib || ''); break;
        case 'assign': assignModal(id); break;
        case 'more-album': albumMenu(id, actEl); break;
        case 'more-track': trackMenu(id, actEl); break;
        case 'edit-cat': editCat(id); break;
        /* 专辑管理：一键抓取 / 停止 / 选候选 / 清空 / 批量保存 */
        case 'cover-fetch': startCoverFetch(); break;
        case 'cover-stop': stopCoverFetch(); break;
        case 'cover-pick': pickCoverCand(id, Number(actEl.dataset.c)); break;
        case 'cover-zoom': openCoverViewer(id, Number(actEl.dataset.c)); break;
        case 'cover-page': setCoverPage(Number(actEl.dataset.p)); break;
        case 'cover-clear': clearCoverPicks(); break;
        case 'cover-save': saveCoverPicks(); break;
        case 'tab-cat': if (id) go('#/cat/' + id + (state.catKind ? '/' + state.catKind : '')); else go('#/'); break;
        case 'quick': {
          const q = actEl.dataset.quick;
          if (q === 'hot') go('#/hot');
          else if (q === 'audiobook') switchToTab('audiobook');
          else if (q === 'radio') switchToTab('radio');
          else if (q === 'music') switchToTab('music');
          else if (q === 'movie') switchToTab('video');
          break;
        }
        case 'home-more':
          if (id === '__video') openLibRoute(actEl.dataset.lib, '#/video');
          else if (id) openLibRoute(actEl.dataset.lib, '#/cat/' + id + '/audio');
          break;
        case 'ab-tab':
          abTabSwitch(id);
          break;
        /* 本地电影库（顶部分类/目录页签 + 继续观看 + 影片网格） */
        case 'vl-tab':
          vlTabSwitch(id);
          break;
        case 'vl-open': {
          const aid = actEl.dataset.aid;
          if (!aid) break;
          const host = actEl.closest('[data-browse]');
          /* 本库浏览 + 多视频非剧集专辑（MV/散装影片目录）：卡片直接播这一部，
             别把用户带进「整目录 98 首」的大专辑；剧集专辑仍进详情选集 */
          const album0 = !host && L.album(aid);
          if (album0 && (album0.videoCount || 0) > 1 && !vlSeriesAlbum(album0)) {
            P.playAlbum(aid, actEl.dataset.tid);
            break;
          }
          if (host && host.dataset.browse) go('#/album/' + aid + '/' + encodeURIComponent(host.dataset.browse));
          else go('#/album/' + aid);
          break;
        }
        case 'vl-continue': {
          const aid = actEl.dataset.aid, tid = actEl.dataset.tid;
          const t = L.track(tid), a = L.album(aid);
          if (!t || !a) break;
          if (P.current && P.current.id === tid && P.media && P.media.src) { P.toggle(); break; }
          P.playAlbum(aid, tid);
          break;
        }
        case 'vl-search-open': openVlSearch(); break;
        case 'vl-search-clear': {
          state.vlInput = '';
          state.vlQ = '';
          const inp = refs.view && refs.view.querySelector('[data-vl-search-input]');
          if (inp) { inp.value = ''; try { inp.focus(); } catch (e) {} }
          const clear = refs.view && refs.view.querySelector('[data-act="vl-search-clear"]');
          if (clear) clear.hidden = true;
          vlPaintSearchResults();
          break;
        }
        case 'vl-search-cancel': cancelVlSearch(); break;
        case 'ab-more':
          appendAbMore();
          break;
        case 'ab-continue': {
          const a = L.album(id);
          if (!a) break;
          if (P.current && P.current.albumId === id && P.media && P.media.src) P.toggle();
          else playAlbumResume(id);
          break;
        }
        case 'ab-search-clear': clearAbSearch(); break;
        case 'ab-search-cancel': closeAbSearch(); break;
        case 'home-retry': {
          const lid = actEl.dataset.lib || '';
          if (lid) { delete homeScanFailed[lid]; delete homeScanTried[lid]; homeScanForced[lid] = 1; }
          ensureHomeSources();
          renderMain({ quiet: true });
          break;
        }
        case 'home-scan': {
          const lid = actEl.dataset.lib || '';
          if (!lid) break;
          delete homeScanFailed[lid];
          delete homeScanTried[lid];
          if (lid === FM.fs.activeId) {
            if (!canManageLib()) { toast('只有管理员可以扫描资源库', 'warn'); break; }
            if (navLocked()) break;
            runScan({ libId: lid }).catch(function (e) { toast((e && e.message) || '扫描失败', 'warn'); });
          } else switchLib(lid);
          break;
        }
        case 'home-radio-more':
          if (navLocked()) { toast(NAV_LOCK_TIP); break; }
          FM.store.write('radio.scope', 'national');
          switchToTab('radio');
          break;
        case 'home-shuffle': shuffleHomeSection(actEl); break;
        case 'nav': if (actEl.dataset.hash) go(actEl.dataset.hash); break;
        case 'open-downloads': if (FM.android) FM.android.openDownloads(); break;
        /* 桌面端页内返回保持浏览器后退；手机 / 壳内走频道收口，和硬件返回键一致 */
        case 'channel-back': if (inlineBack()) history.back(); else goBack(); break;
        /* 有声书分类全部页返回：站内从有声书点进来才后退，冷启动深链 / 刷新回有声书首页，别离开应用 */
        case 'abcat-back':
          if (navLocked()) { toast(NAV_LOCK_TIP); break; }
          if (inlineBack() && abcatFromApp) history.back();
          else goChannelHome('audiobook');
          break;
        case 'back': history.back(); break;
        /* 专辑详情返回：桌面页内返回也走频道收口，按来源频道回首页（如本地有声书专辑回 #/audiobook），
           不依赖 history 上一个入口，和手机 / 壳内返回行为一致 */
        case 'album-back': goBack(); break;
        case 'resume': { const t = L.track(id); if (t) P.playTrack(t); break; }
        case 'open-album':
          if (!id) break;
          if (state.q) FM.search.history.push(state.q);
          if (state.abQ) FM.search.history.push(state.abQ);
          if (actEl.dataset.browse) go('#/album/' + id + '/' + encodeURIComponent(actEl.dataset.browse));
          else if (actEl.dataset.lib) openAlbumIn(actEl.dataset.lib, id);
          else go('#/album/' + id);
          break;
        case 'row-play': {
          if (state.q) FM.search.history.push(state.q);
          if (state.abQ) FM.search.history.push(state.abQ);
          if (actEl.dataset.lib) {
            playTrackIn(actEl.dataset.lib, id, false, actEl.closest('[data-browse]') ? { keepRoute: true } : null);
            break;
          }
          const t = L.track(id);
          if (!t) break;
          if (P.current && P.current.id === id && P.media.src) P.toggle();
          else P.playTrack(t);
          break;
        }
        case 'sort': state.sortDesc = !state.sortDesc; state.page = 0; state.trackShown = PAGE; FM.db.setState(Object.assign(FM.db.state(), { sortDesc: state.sortDesc })); FM.store.touch('state'); FM.fs.pushMeta({ prefs: { sortDesc: state.sortDesc } }); renderMain(); break;
        case 'page': {
          const p = parseInt(actEl.dataset.page, 10);
          if (!isNaN(p)) gotoPage(p);
          break;
        }
        case 'page-jump': {
          const box = refs.view.querySelector('#pageJump');
          const p = parseInt(box ? box.value : '', 10);
          if (box) box.value = '';
          if (isNaN(p)) toast('请输入页码', 'warn');
          else gotoPage(p - 1);          /* 用户输入的是 1 起的页码 */
          break;
        }
        case 'search-more': state.qMore = true; renderMain(); break;
        case 'q-tab': {
          const tab = actEl.dataset.tab;
          if (tab !== 'album' && tab !== 'audio' && tab !== 'video') break;
          if (tab === state.qTab) break;
          state.qTab = tab;
          state.qMore = false;       /* 换标签回到「只显示首屏」，免得一进来就是几百条 */
          renderMain();
          refs.view.scrollTop = 0;
          break;
        }
        case 'q-scope': {
          state.qScope = actEl.dataset.scope === 'cur' ? 'cur' : 'all';
          state.qMore = false;
          /* 只看当前库时这一栏可能一条命中都没有：自动落到有命中的标签 */
          if (state.q) resolveSearchTab(state.q, state.qScope);
          renderMain();
          break;
        }
        case 'grid-more': appendGridBatch(); break;
        case 'abcat-more-rows': appendAbcatRows(); break;
        case 'scan': addLibFlow(); break;
        case 'rescan': doScan(); break;
        case 'retry': location.reload(); break;
        case 'app-settings': if (FM.android && canManageLib()) FM.android.openSettings(); break;
        case 'lib-menu': openLibMenu(actEl); break;
        case 'relocate-lib': relocateFlow(FM.fs.active(), null); break;
        case 'toggle-hidden': state.showHidden = !state.showHidden; FM.db.setState(Object.assign(FM.db.state(), { showHidden: state.showHidden })); FM.store.touch('state'); FM.fs.pushMeta({ prefs: { showHidden: state.showHidden } }); renderAll(); break;
        default: break;
      }
      return;
    }
    const card = e.target.closest('.card');
    if (card) {
      if (state.q) FM.search.history.push(state.q);
      if (state.abQ) FM.search.history.push(state.abQ);
      if (card.dataset.lib) { openAlbumIn(card.dataset.lib, card.dataset.id); return; }
      /* 跨库只读浏览：卡片本体只是进只读详情（切不切库、播不播由详情里的播放键决定），不在这里切库 */
      const host = card.closest('[data-browse]');
      if (host && host.dataset.browse) { go('#/album/' + card.dataset.id + '/' + encodeURIComponent(host.dataset.browse)); return; }
      go((state.view === 'downloads' ? '#/downloads/' : '#/album/') + card.dataset.id);
      return;
    }
    const tr = e.target.closest('.track, .hist-row');
    if (tr) {
      if (state.q) FM.search.history.push(state.q);
      if (state.abQ) FM.search.history.push(state.abQ);
      if (tr.dataset.lib) {
        playTrackIn(tr.dataset.lib, tr.dataset.id, true, tr.closest('[data-browse]') ? { keepRoute: true } : null);
        return;
      }
      const t = L.track(tr.dataset.id);
      if (!t) return;
      P.playTrack(t);
      /* 手机上点节目（单集）行 = 进这一集的详情页（全屏播放页），跟喜马拉雅一致；
         宽屏保持原来的「点了就播、不打断浏览」。视频集在壳内由原生播放器接管，这里不展开 */
      if (isPhone() && t.kind !== 'video') openSheet();
    }
  }

  function applyPlayingState(root) {
    const cur = P.current;
    U.$$('.track, .hist-row', root || document).forEach(function (row) {
      /* 跨库结果按 id 判断会撞车（同 rel 同 id），那些行的状态一律不标 */
      const on = !row.dataset.lib && cur && row.dataset.id === cur.id;
      row.classList.toggle('playing', !!on);
      row.classList.toggle('paused', !!on && !P.playing);
      const btn = row.querySelector('.tk-play, .hr-play');
      if (btn) {
        btn.innerHTML = icon(on && P.playing ? 'pause' : 'play');
        const host = row.closest('[data-browse]');
        const libId = row.dataset.lib || (host && host.dataset.browse) || FM.fs.activeId;
        btn.title = on && P.playing ? '暂停' : '播放这一' + (isMusicLib(libId) ? '首' : '集');
      }
    });
    U.$$('.card', root || document).forEach(function (card) {
      /* 跨库只读浏览的卡片不带 data-lib（卡片点击只是进详情），按外层浏览标记排除，免得同 id 误亮播放态 */
      const foreign = !!(card.dataset.lib || (card.closest && card.closest('[data-browse]')));
      card.classList.toggle('playing', !!(cur && !foreign && cur.albumId === card.dataset.id));
    });
    U.$$('.vl-cont', root || document).forEach(vlContPaint);
    syncOnlineRows(root || document);
  }

  /* 卡片入场：全站共用一个 observer（以前每次渲染都新建一个、观察一整屏卡片，
     冷启动 trace 里光是 computeIntersections 就跑了 200 多次） */
  let cardIO = null;
  function cardObserver() {
    if (cardIO) return cardIO;
    cardIO = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting) { en.target.classList.add('in'); cardIO.unobserve(en.target); }
      });
    }, { root: refs.view, rootMargin: '0px 0px -30px 0px' });
    return cardIO;
  }

  function observeCards(root, instant) {
    const cards = U.$$('.card', root);
    if (!cards.length) return;
    if (instant) {
      /* 静默刷新/追加：直接落在终态，不走交错淡入 */
      cards.forEach(function (c) { c.style.transitionDelay = '0ms'; c.classList.add('in'); });
      return;
    }
    if (!('IntersectionObserver' in window)) { cards.forEach(c => c.classList.add('in')); return; }
    const io = cardObserver();
    io.disconnect();        // 上一屏的卡片已经全部换掉，别让它们继续挂在 observer 上
    cards.forEach(function (c, i) {
      c.style.transitionDelay = Math.min(i, 10) * 22 + 'ms';
      io.observe(c);
    });
  }

  /* ── 菜单 ── */
  function albumMenu(id, anchor) {
    /* 跨库只读浏览里的专辑：只能播放（会切库）/ 收藏（写它自己的库）/ 查看只读详情，编辑类操作一律不给 */
    const host = anchor && anchor.closest ? anchor.closest('[data-browse]') : null;
    const browseId = host && host.dataset.browse;
    if (browseId && browseId !== FM.fs.activeId) {
      const bm = FM.lib.view(browseId);
      const fa = bm && bm.album(id);
      if (!fa) return;
      openMenu(anchor, [
        { label: '播放全部', icon: 'play', onClick: () => playAlbumIn(browseId, id) },
        { label: fa.fav ? '取消收藏' : '收藏专辑', icon: 'heart', onClick: () => toggleFavorite(id, browseId) },
        { label: '查看专辑', icon: 'list', onClick: () => go('#/album/' + id + '/' + encodeURIComponent(browseId)) }
      ]);
      return;
    }
    const a = L.album(id);
    if (!a) return;
    /* 编辑资源库（分类、整理、封面）网页端只给管理员；桌面 / 自有服务端没有多用户概念，始终放行 */
    const canAssign = canManageLib();                             // 归类…
    const canModify = canManageLib();                             // 置顶 / 重命名 / 隐藏
    const canEditCover = canManageLib() && (FM.fs.native || FM.fs.server);  // 编辑封面（需要能写 .fm-covers/）
    /* 在专辑详情页点「更多」时，加入队列只排当前页；从卡片菜单进来才整张 */
    const queueTracks = currentQueueTracks(id);
    const unit = isMusicLib(FM.fs.activeId) ? '首' : '集';
    const items = [
      { label: '播放全部', icon: 'play', onClick: () => P.playAlbum(id) },
      { label: '加入队列（' + queueTracks.length + ' ' + unit + '）', icon: 'list', onClick: () => { P.addToQueue(queueTracks); toast('已加入播放队列（' + queueTracks.length + ' ' + unit + '）'); } }
    ];
    if (canDownload()) items.push({ label: '批量下载', icon: 'download', onClick: () => go('#/downloads/' + id + '/more') });
    items.push({ sep: true });
    items.push({ label: a.fav ? '取消收藏' : '收藏专辑', icon: 'heart', onClick: () => toggleFavorite(id) });
    if (canModify) items.push({ label: a.pinned ? '取消置顶' : '置顶专辑', icon: 'up', onClick: () => { L.setMeta(id, { pinned: !a.pinned }); renderAll(); } });
    if (canAssign) items.push({ label: '归类…', icon: 'folder', onClick: () => assignModal(id) });
    if (canModify) items.push({ label: '重命名…', icon: 'edit', onClick: () => renameAlbum(id) });
    if (canEditCover) items.push({ label: '编辑封面…', icon: 'image', onClick: () => coverEditModal(id) });
    items.push({ sep: true });
    if (canModify) items.push({ label: a.hidden ? '取消隐藏' : '隐藏专辑', icon: 'close', danger: !a.hidden, onClick: () => { const next = !a.hidden; L.setMeta(id, { hidden: next }); toast(next ? '已隐藏，可在首页底部找回' : '已取消隐藏'); renderAll(); } });
    if (window.fmNative && window.fmNative.isDesktop) {
      items.push({ sep: true },
        { label: '在文件夹中显示', icon: 'folder', onClick: () => { const t = L.albumTracks(id)[0]; nativeReveal(t && t.rel); } });
    }
    /* 去掉过滤后可能残留的首尾 / 连续分隔线 */
    const cleaned = [];
    items.forEach(function (it) {
      const prev = cleaned[cleaned.length - 1];
      if (it.sep && (!prev || prev.sep)) return;
      cleaned.push(it);
    });
    if (cleaned.length && cleaned[cleaned.length - 1].sep) cleaned.pop();
    openMenu(anchor, cleaned);
  }

  function nativeReveal(rel) {
    if (window.fmNative && window.fmNative.isDesktop && rel) window.fmNative.reveal(rel);
  }

  /* 标记已听 / 未听：本地进度落盘 + 远程上报，列表徽标与专辑已听统计随重绘更新；
     喜马拉雅曲目进度走 FM.xmly（lib_root='xmly'，不进本地库） */
  function toggleListened(t) {
    if (!t) return;
    if (t.xmly || t.yting) {
      if (!FM.xmly || typeof FM.xmly.saveProgress !== 'function') return;
      const p = FM.xmly.progressOf ? FM.xmly.progressOf(t.id) : null;
      const dur = t.duration || (p && p.d) || 0;
      const done = !(p && p.done);
      FM.xmly.saveProgress(t.trackId || t.id, done ? dur : 0, dur, done, t.yting ? 'yting' : 'xmly');
      if (FM.xmly.flushProgress) { try { FM.xmly.flushProgress(t.yting ? 'yting' : 'xmly'); } catch (e) {} }
      toast(done ? '已标记为已听' : '已标记为未听');
      if (P.current && P.current.id === t.id) paintTrack(P.current);
      return;
    }
    const p = L.progressOf(t.id);
    const dur = t.duration || (p && p.d) || 0;
    const done = !(p && p.done);
    const rec = { id: t.id, p: done ? dur : 0, d: dur, t: Date.now(), done: done };
    L.setProgress(rec.id, rec.p, rec.d, rec.done);
    if (FM.fs.canSyncMeta()) FM.fs.pushProgress(rec);
    toast(done ? '已标记为已听' : '已标记为未听');
    renderMain();
    if (P.current && P.current.id === t.id) paintTrack(P.current);
  }

  function trackMenu(id, anchor) {
    const t = L.track(id);
    if (!t) return;
    const p = L.progressOf(id);
    const unit = isMusicLib(FM.fs.activeId) ? '首' : '集';
    const items = [
      { label: '从这' + unit + '开始播放', icon: 'play', onClick: () => P.playTrack(t) },
      { label: '加入队列', icon: 'list', onClick: () => { P.addToQueue([t]); toast('已加入播放队列'); } },
      { label: (t.fav ? '取消收藏这一' : '收藏这一') + unit, icon: 'heart', onClick: () => toggleTrackFav(id) },
      { sep: true },
      { label: p && p.done ? '标记为未听' : '标记为已听', icon: p && p.done ? 'undo' : 'check-circle', onClick: () => toggleListened(t) }
    ];
    if (canDownload()) items.splice(2, 0, { label: '下载', icon: 'download', onClick: () => downloadTracks([t]) });
    if (window.fmNative && window.fmNative.isDesktop) {
      items.push({ sep: true });
      items.push({ label: '在文件夹中显示', icon: 'folder', onClick: () => nativeReveal(t.rel) });
    }
    openMenu(anchor, items);
  }

  /* ── 编辑封面：上传 / 自动获取 / 删除，点「保存」才写进 .fm-covers/ ── */
  function coverEditModal(id) {
    const a = L.album(id);
    if (!a) return;
    if (!canManageLib()) { toast('只有管理员可以编辑封面', 'warn'); return; }
    if (!(FM.fs.native || FM.fs.server)) { toast('本地文件夹模式不支持改封面', 'warn'); return; }

    let pending = null;      // { kind:'upload', dataUrl } 或 { kind:'xmly', url, albumId, title }
    let deleteMode = false;
    let delBtn = null, saveBtn = null;
    /* 搜索结果分页：自动获取=第 0 屏；加载更多 page+1；换一换用新 seed 让后端打散同分档 */
    const PAGE_SIZE = 8;
    let page = 0, seed = 0, searching = false, lastKw = '';
    /* 视频专辑走豆瓣电影刮削（片名+年份），其它专辑仍走书封/课程/喜马拉雅 */
    const isVideoAlbum = (a.videoCount || 0) > 0;
    const searchOpts = { kind: isVideoAlbum ? 'video' : '', dirName: isVideoAlbum ? (a.dirName || a.key || a.title || '') : '' };
    /* 上游每次翻页都会重新抓取，结果会漂移；按 url 去重，避免同一张图重复出现在两屏里 */
    const shownUrls = new Set();

    const preview = U.el('img', { class: 'cover-img', referrerpolicy: 'no-referrer', style: { display: a.cover ? 'block' : 'none' } });
    if (a.cover) preview.src = a.cover;
    const previewBox = U.el('div', { class: 'cover-edit-preview' }, [preview]);
    /* 没搜过之前不占位，免得弹窗一打开就是一块 64px 的空白 */
    const candsBox = U.el('div', { class: 'cover-edit-cands', style: { display: 'none' } });
    const hint = U.el('p', { class: 'cover-edit-hint', text: '点「保存」才会写入资源库的 .fm-covers/，不会自动生效。' });

    const fileInput = U.el('input', { type: 'file', accept: 'image/*', style: { display: 'none' } });
    fileInput.addEventListener('change', function () {
      const f = fileInput.files && fileInput.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = function () {
        pending = { kind: 'upload', dataUrl: String(reader.result) };
        deleteMode = false;
        preview.src = pending.dataUrl;
        preview.style.display = 'block';
        updateActions();
      };
      reader.readAsDataURL(f);
    });

    const uploadBtn = U.el('button', { class: 'btn btn-ghost', text: '上传本地图片', onclick: function () { fileInput.click(); } });
    /* 关键词输入框：默认专辑名，可改成更准的搜索词 */
    const kwInput = U.el('input', { class: 'input', type: 'text', placeholder: '搜索关键词（默认专辑名）', value: a.title || '' });
    const autoBtn = U.el('button', { class: 'btn btn-ghost', text: '自动获取' });
    const shuffleBtn = U.el('button', { class: 'btn btn-ghost', text: '换一换', title: '用同一个关键词重新搜，换一批结果' });
    const moreBtn = U.el('button', { class: 'btn btn-ghost', text: '加载更多' });
    const moreBox = U.el('div', { class: 'cover-edit-more', style: { display: 'none' } }, [shuffleBtn, moreBtn]);

    async function searchCover(opt) {
      if (searching) return;
      const o = opt || {};
      const append = !!o.append;
      /* 加载更多必须沿用上一屏的关键词：用户可能改了输入框但还没点搜索，
         否则会把「新词的第 2 页」拼到「旧词的列表」后面 */
      const kw = (append && lastKw) ? lastKw : ((kwInput.value || '').trim() || a.title);
      lastKw = kw;
      /* 加载更多 → 下一页；其它 → 回到第 0 屏（换一换会带新 seed） */
      if (append) page += 1;
      else { page = 0; seed = o.shuffle ? (Date.now() % 2147483647) : 0; }
      searching = true;
      autoBtn.disabled = true;
      autoBtn.textContent = append ? '加载中…' : '搜索中…';
      shuffleBtn.disabled = true;
      moreBtn.disabled = true;
      let list = [];
      try { list = await FM.covers.search(kw, Object.assign({ page: page, seed: seed, limit: PAGE_SIZE }, searchOpts)); } catch (e) {}
      searching = false;
      autoBtn.disabled = false;
      autoBtn.textContent = '自动获取';
      shuffleBtn.disabled = false;
      moreBtn.disabled = false;
      const added = renderCands(list || [], append);
      /* 拿到满满一屏「且真加进去了新图」才算还有下一页，否则按钮会一直点空 */
      const hasMore = !!(list && list.length >= PAGE_SIZE && added > 0);
      moreBtn.textContent = hasMore ? '加载更多' : '没有更多了';
      moreBtn.disabled = !hasMore;
      moreBox.style.display = candsBox.childElementCount ? '' : 'none';
      if (!append && (!list || !list.length)) {
        const why = (FM.covers && FM.covers.searchError) ? '：' + FM.covers.searchError : '';
        toast('没搜到匹配的封面' + why + '。换个关键词再试；若一直空，确认服务端/应用已重启', 'warn');
      }
    }
    autoBtn.addEventListener('click', function () { searchCover(); });
    shuffleBtn.addEventListener('click', function () { searchCover({ shuffle: true }); });
    moreBtn.addEventListener('click', function () { searchCover({ append: true }); });
    kwInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); searchCover(); }
    });

    function renderCands(list, append) {
      if (!append) { candsBox.innerHTML = ''; shownUrls.clear(); }
      let added = 0;
      list.forEach(function (c) {
        if (!c || !c.url || shownUrls.has(c.url)) return;
        shownUrls.add(c.url);
        added++;
        /* 缩略图下面带标题，一眼能看出这张图对应哪张专辑 */
        /* 豆瓣图床不带 Referer 会 418：这类候选不写 no-referrer，让浏览器带上页面来源；
           其它图床（喜马/百度/帆书）反而怕外站 Referer，维持 no-referrer */
        const needReferer = /doubanio\.com/.test(c.url);
        const imgAttrs = { src: c.url, alt: '' };
        if (!needReferer) imgAttrs.referrerpolicy = 'no-referrer';
        const cell = U.el('div', { class: 'cover-cand', title: c.title || '' }, [
          U.el('div', { class: 'cover-cand-pic' }, [
            U.el('img', imgAttrs)
          ]),
          U.el('span', { class: 'cover-cand-src', text: coverSrcLabel(c.source) }),
          U.el('div', { class: 'cover-cand-title', text: c.title || '' })
        ]);
        cell.addEventListener('click', function () {
          pending = { kind: c.source || 'xmly', url: c.url, albumId: c.id, title: c.title, source: c.source || 'xmly' };
          deleteMode = false;
          if (needReferer) preview.removeAttribute('referrerpolicy');
          else preview.setAttribute('referrerpolicy', 'no-referrer');
          preview.src = c.url;
          preview.style.display = 'block';
          const prev = candsBox.querySelector('.cover-cand.active');
          if (prev) prev.classList.remove('active');
          cell.classList.add('active');
          updateActions();
        });
        candsBox.appendChild(cell);
      });
      if (candsBox.childElementCount) candsBox.style.display = '';
      return added;
    }

    const body = U.el('div', { class: 'cover-edit' }, [
      U.el('div', { class: 'cover-edit-main' }, [
        previewBox,
        U.el('div', { class: 'cover-edit-side' }, [
          kwInput,
          U.el('div', { class: 'cover-edit-tools' }, [uploadBtn, autoBtn]),
          candsBox
        ])
      ]),
      moreBox,
      hint
    ]);

    function updateActions() {
      if (!delBtn) return;
      delBtn.textContent = deleteMode ? '取消删除' : '删除封面';
      delBtn.classList.toggle('danger', deleteMode);
      saveBtn.disabled = !pending && !deleteMode;
    }

    async function doSave() {
      const res = await FM.covers.save(a, pending);
      if (res && res.ok) { toast('封面已保存'); renderAll(); if (P.current) paintTrack(P.current); }
      else toast('保存失败：' + (res && res.reason ? res.reason : '未知原因'), 'warn');
    }
    async function doDelete() {
      const res = await FM.covers.remove(a);
      if (res && res.ok) { toast('封面已删除'); renderAll(); if (P.current) paintTrack(P.current); }
      else toast('删除失败：' + (res && res.reason ? res.reason : '未知原因'), 'warn');
    }

    const m = openModal({
      title: '编辑封面',
      cls: 'cover-edit-modal',
      body: body,
      actions: [
        {
          label: '删除封面', cls: 'btn-ghost', onClick: function () {
            deleteMode = !deleteMode;
            if (deleteMode) {
              pending = null;
              preview.setAttribute('referrerpolicy', 'no-referrer');
              preview.src = a.cover || '';
              preview.style.display = a.cover ? 'block' : 'none';
              /* 预览已经退回原封面，候选图上的选中框也得去掉，否则看起来像还选了新图 */
              const on = candsBox.querySelector('.cover-cand.active');
              if (on) on.classList.remove('active');
            }
            updateActions();
            return false;
          }
        },
        { label: '取消', cls: 'btn-ghost' },
        {
          label: '保存', cls: 'btn-primary', onClick: function () {
            if (deleteMode) { doDelete(); return; }
            if (pending) { doSave(); return; }
            toast('先选一张封面，或点「删除封面」', 'warn');
            return false;
          }
        }
      ],
      onClose: function () { fileInput.value = ''; }
    });

    const btns = m.box.querySelectorAll('.modal-foot button');
    delBtn = btns[0]; saveBtn = btns[2];
    updateActions();
  }

  /* ── 专辑管理：批量补封面 ──────────────────────────────────────
   * 只处理「当前资源库里还没有封面」的专辑。一键抓取时：
   *   - 帆书官方 / 喜马拉雅候选相似度 ≥ AUTO_COVER_SCORE：直接写入（几乎同名才敢自动替换）
   *   - 其余：把候选图摆出来，用户点选后点「保存」才批量写入
   * 未选择的专辑一张都不写，这是需求的硬约束。
   * 搜索复用 FM.covers.search（网页端 /api/covers/search、桌面端 IPC），
   * 写入走 FM.covers.saveOne / saveMany —— 后者批量期间只刷新一次索引。 */
  const COVER_SRC_LABEL = { fanshu: '帆书', douban: '豆瓣', xmly: '喜马', geekbang: '极客', baidu: '百度', douban_movie: '豆瓣电影' };
  function coverSrcLabel(src) { return COVER_SRC_LABEL[src] || '喜马'; }

  const AUTO_COVER_SCORE = 0.9;    /* 自动替换阈值：宁缺勿滥，只信几乎完全同名的帆书/喜马拉雅结果 */
  const COVER_WORKERS = 3;         /* 并发数：喜马拉雅对高频请求敏感，3 路够快也不容易被拦 */
  const COVER_PICK_MAX = 6;        /* 每行最多摆几张候选 */
  const COVER_PAGE_SIZE = 20;      /* 每页 20 条；一键抓取只处理当前页，避免一口气打几百个请求 */

  function coverAlbumList() {
    return L.allAlbums({ showHidden: true }).slice();
  }

  function newCoverJob() {
    return {
      libId: FM.fs.activeId || '', rows: [], page: 0,
      running: false, cancel: false, done: 0, total: 0,
      saving: false, saveText: ''
    };
  }

  function coverPageCount(job) {
    return Math.max(1, Math.ceil(job.rows.length / COVER_PAGE_SIZE));
  }

  /* 当前页要渲染 / 要抓取的那 20 条 */
  function pagedRows(job) {
    const start = job.page * COVER_PAGE_SIZE;
    return job.rows.slice(start, start + COVER_PAGE_SIZE);
  }

  function clampCoverPage(job) {
    const max = coverPageCount(job) - 1;
    if (job.page > max) job.page = max;
    if (job.page < 0) job.page = 0;
  }

  /* 把最新专辑清单并进任务：新出现的缺封面专辑补成 pending，
     已经有封面的（包括刚抓完 / 刚保存的）一律移出列表 —— 页面只显示缺封面的专辑 */
  function syncCoverJob(job) {
    const byId = new Map(job.rows.map(function (r) { return [r.albumId, r]; }));
    const next = [];
    coverAlbumList().forEach(function (a) {
      if (a.cover) return;
      const old = byId.get(a.id);
      if (old) {
        old.title = a.title;
        old.dirName = a.dirName || a.key;
        old.hidden = !!a.hidden;
        next.push(old);
      } else {
        next.push({
          albumId: a.id, dirName: a.dirName || a.key, title: a.title, hidden: !!a.hidden,
          status: 'pending', cands: [], picked: -1, score: '', error: '', saved: false
        });
      }
    });
    job.rows = next;
    if (job.done > job.rows.length) job.done = job.rows.length;
    return job;
  }

  function amCounts(job) {
    const c = { auto: 0, pick: 0, none: 0, fail: 0, picked: 0 };
    job.rows.forEach(function (r) {
      if (r.status === 'auto') c.auto++;
      else if (r.status === 'pick') { c.pick++; if (r.picked >= 0) c.picked++; }
      else if (r.status === 'none') c.none++;
      else if (r.status === 'failed') c.fail++;
    });
    return c;
  }

  function coverProgressText(job) {
    if (job.saveText) return job.saveText;
    if (job.running) return '正在抓取 ' + job.done + ' / ' + job.total;
    if (job.done && job.total) return '已处理 ' + job.done + ' / ' + job.total;
    return '尚未开始';
  }

  /* 按钮上的紧凑进度：窄屏按钮宽度有限，用「正在保存 3 / 12」会被挤断 */
  function coverSaveBtnText(job) {
    const m = /(\d+)\s*\/\s*(\d+)/.exec(job.saveText || '');
    return m ? '保存中 ' + m[1] + '/' + m[2] : '保存中…';
  }

  function coverBadge(r) {
    if (r.status === 'auto') return '<span class="am-badge ok">已自动替换</span>';
    if (r.status === 'searching') return '<span class="am-badge busy"><i class="am-dot"></i>搜索中…</span>';
    if (r.status === 'pick') return '<span class="am-badge warn">' + (r.picked >= 0 ? '已选择' : '待选择') + '</span>';
    if (r.status === 'failed') return '<span class="am-badge bad">抓取失败</span>';
    if (r.status === 'none') return '<span class="am-badge mute">未找到</span>';
    return '<span class="am-badge mute">待抓取</span>';
  }

  function coverRowSub(r) {
    if (r.status === 'auto' && r.score) return '相似度 ' + r.score + ' · 已写入 .fm-covers/';
    if (r.status === 'none') return '没搜到相似封面，可稍后重试';
    if (r.status === 'failed') return r.error || '抓取失败，可重试';
    if (r.status === 'searching') return '正在搜索候选封面…';
    /* 选了候选但写入失败：状态仍是「待选择」，原因得在这里说出来 */
    if (r.pickError) return r.pickError;
    return (r.dirName || '') + (r.hidden ? ' · 已隐藏' : '');
  }

  function coverRowHtml(r) {
    const a = L.album(r.albumId);
    /* 预览优先：点了候选就先把行缩略图换成那张，用户能立刻确认选的是哪张；
       没选或取消时 preview 为空，再回退到已有封面 / 占位 */
    const url = r.preview || (a && a.cover) || '';
    const thumb = url
      ? '<div class="am-thumb"><img src="' + esc(url) + '" alt="" referrerpolicy="no-referrer" loading="lazy"></div>'
      : '<div class="am-thumb is-empty">' + icon('image') + '</div>';
    let extra = '';
    if (r.status === 'searching') {
      extra = '<div class="am-cands">' + '<i class="am-sk"></i><i class="am-sk"></i><i class="am-sk"></i>' + '</div>';
    } else if (r.status === 'pick' && r.cands.length) {
      extra = '<div class="am-cands">' + r.cands.map(function (c, i) {
        const src = coverSrcLabel(c.source);
        /* 卡片本身点一下是选中；右下角的放大镜单独打开大图，用来确认这张到底合不合适 */
        return '<div class="am-cand' + (r.picked === i ? ' on' : '') + '"' +
          ' data-act="cover-pick" data-id="' + esc(r.albumId) + '" data-c="' + i + '"' +
          ' role="button" tabindex="0" title="' + esc(c.title || '') + '">' +
          '<span class="am-cand-pic">' +
            '<img src="' + esc(c.url) + '" alt="" referrerpolicy="no-referrer" loading="lazy"><em>' + src + '</em>' +
            '<button class="am-cand-zoom" data-act="cover-zoom" data-id="' + esc(r.albumId) +
              '" data-c="' + i + '" title="放大查看" aria-label="放大查看">' + icon('search') + '</button>' +
          '</span>' +
          (c.score ? '<span class="am-cand-score">' + Number(c.score).toFixed(2) + '</span>' : '') +
          '</div>';
      }).join('') + '</div>';
    }
    /* 副标题会省略：失败原因（例如 EACCES 的完整说明）挂到 title 上，悬停能看全 */
    const sub = coverRowSub(r);
    return '<div class="am-row" data-row="' + esc(r.albumId) + '" data-status="' + r.status + '">' +
      thumb +
      '<div class="am-info"><b>' + esc(r.title) + '</b><span title="' + esc(sub) + '">' + esc(sub) + '</span></div>' +
      coverBadge(r) + extra + '</div>';
  }

  function paintCoverRow(row) {
    const page = refs.view.querySelector('.am-page');
    if (!page) return;
    const el = page.querySelector('[data-row="' + row.albumId + '"]');
    if (!el) return;
    const tmp = document.createElement('div');
    tmp.innerHTML = coverRowHtml(row);
    el.replaceWith(tmp.firstElementChild);
  }

  function paintCoverStat() {
    const job = coverJob;
    if (!job) return;
    const page = refs.view.querySelector('.am-page');
    if (!page) return;
    const c = amCounts(job);
    const set = function (k, v) {
      const el = page.querySelector('[data-am="' + k + '"]');
      if (el) el.textContent = String(v);
    };
    set('auto', c.auto); set('pick', c.pick); set('none', c.none); set('fail', c.fail); set('picked', c.picked);
    const total = job.total || 1;
    const fill = page.querySelector('[data-am="fill"]');
    if (fill) fill.style.width = Math.round(Math.min(1, job.done / total) * 100) + '%';
    const txt = page.querySelector('[data-am="text"]');
    if (txt) txt.textContent = coverProgressText(job);
    const saveBtn = page.querySelector('[data-act="cover-save"]');
    if (saveBtn) {
      saveBtn.disabled = !c.picked || job.running || job.saving;
      /* 保存中锁住按钮并显示进度：写入是逐张进行的，连点会重复提交同一批 */
      saveBtn.classList.toggle('is-busy', job.saving);
      saveBtn.textContent = job.saving
        ? coverSaveBtnText(job)
        : '保存 ' + c.picked + ' 张封面';
    }
    const clearBtn = page.querySelector('[data-act="cover-clear"]');
    if (clearBtn) clearBtn.disabled = !c.picked || job.saving;
  }

  async function fetchCoverForRow(job, row) {
    if (job.cancel) return;
    const a = L.album(row.albumId);
    if (!a) { row.status = 'failed'; row.error = '专辑已不在资源库里'; paintCoverRow(row); return; }
    row.status = 'searching';
    paintCoverRow(row);
    let list = [];
    const isVideoAlbum = (a.videoCount || 0) > 0;
    try {
      list = await FM.covers.search(a.title || row.title, {
        limit: COVER_PICK_MAX, page: 0,
        kind: isVideoAlbum ? 'video' : '', dirName: a.dirName || a.key || row.dirName || ''
      });
    } catch (e) { list = []; }
    if (job.cancel) { row.status = 'pending'; paintCoverRow(row); return; }
    const cands = (list || []).filter(function (c) { return c && c.url; });
    /* 允许自动写入的来源：帆书官方、喜马拉雅、豆瓣电影（电影按片名+年份匹配，分数已含年份校验）；
       极客/豆瓣读书/百度是按词搜出来的图，标题对不上不能信 */
    const autoSrc = { fanshu: 1, xmly: 1, douban_movie: 1 };
    const best = cands.filter(function (c) {
      return autoSrc[c.source] && Number(c.score) >= AUTO_COVER_SCORE;
    }).sort(function (x, y) {
      /* 同分时官方优先：樊登/帆书库要的就是官方那张 */
      return (y.source === 'fanshu' ? 1 : 0) - (x.source === 'fanshu' ? 1 : 0)
        || (Number(y.score) || 0) - (Number(x.score) || 0);
    })[0];
    if (best) {
      const res = await FM.covers.saveOne(a, {
        kind: best.source, url: best.url, albumId: best.id, title: best.title, source: best.source
      });
      if (res.ok) {
        row.status = 'auto';
        row.saved = true;
        row.score = Number(best.score).toFixed(2);
        row.preview = best.url;
      } else {
        row.status = 'failed';
        row.error = res.reason || '写入失败';
      }
    } else if (cands.length) {
      row.status = 'pick';
      row.cands = cands.slice(0, COVER_PICK_MAX);
      row.picked = -1;
    } else if (FM.covers.searchError) {
      row.status = 'failed';
      row.error = FM.covers.searchError;
    } else {
      row.status = 'none';
    }
    job.done++;
    paintCoverRow(row);
    paintCoverStat();
  }

  async function runCoverWorkers(job, todo) {
    let cursor = 0;
    async function worker() {
      for (;;) {
        if (job.cancel) return;
        const row = todo[cursor++];
        if (!row) return;
        await fetchCoverForRow(job, row);
      }
    }
    const workers = [];
    for (let i = 0; i < Math.min(COVER_WORKERS, todo.length); i++) workers.push(worker());
    await Promise.all(workers);
    job.running = false;
    if (job.cancel) return;
    /* 抓取期间自动写入的那批，到这里一次性重读索引（省掉几十次 load） */
    try { await FM.covers.reload(); } catch (e) {}
    renderAll({ quiet: true });
    const c = amCounts(job);
    toast('抓取完成：自动替换 ' + c.auto + ' 张，待选 ' + c.pick + ' 张' +
      (c.none ? '，未找到 ' + c.none + ' 张' : '') + (c.fail ? '，失败 ' + c.fail + ' 张' : ''));
  }

  function startCoverFetch() {
    const job = coverJob;
    if (!job || job.running || job.saving) return;
    /* 只抓当前页：几百张一起打会把喜马拉雅惹毛，用户也等不起 */
    const todo = pagedRows(job).filter(function (r) { return r.status === 'pending' || r.status === 'failed'; });
    if (!todo.length) { toast('本页没有待抓取的专辑'); return; }
    job.running = true;
    job.cancel = false;
    job.done = 0;
    job.total = todo.length;
    job.saveText = '';
    todo.forEach(function (r) { r.status = 'pending'; r.error = ''; r.cands = []; r.picked = -1; r.preview = ''; });
    renderMain({ quiet: true });
    runCoverWorkers(job, todo).catch(function (e) {
      console.warn('[cover] 批量抓取中断', e);
      const j = coverJob;
      if (!j) return;
      j.running = false;
      j.rows.forEach(function (r) { if (r.status === 'searching') r.status = 'pending'; });
      renderAll({ quiet: true });
      toast('抓取中断，可再点一次重试', 'warn');
    });
  }

  function setCoverPage(p) {
    const job = coverJob;
    if (!job || job.running || job.saving) return;
    const max = coverPageCount(job) - 1;
    const next = Math.min(Math.max(0, Number(p) || 0), max);
    if (next === job.page) return;
    job.page = next;
    /* 每页的抓取是独立批次：翻页后进度从「尚未开始」重新计 */
    job.done = 0;
    job.total = 0;
    job.saveText = '';
    renderMain({ quiet: true });
  }

  function stopCoverFetch() {
    const job = coverJob;
    if (!job || !job.running) return;
    job.cancel = true;
    job.running = false;
    /* 正在搜的那几行不会再回来（worker 看到 cancel 就退出），复位成待抓取，下次能接着跑 */
    job.rows.forEach(function (r) { if (r.status === 'searching') r.status = 'pending'; });
    renderMain({ quiet: true });
    toast('已停止抓取，已自动替换的封面已写入');
  }

  function pickCoverCand(albumId, idx) {
    const job = coverJob;
    if (!job || job.saving) return;
    const row = job.rows.find(function (r) { return r.albumId === albumId; });
    if (!row || row.saved || row.status !== 'pick' || !row.cands[idx]) return;
    row.picked = row.picked === idx ? -1 : idx;
    row.pickError = '';        /* 重选后旧的失败原因就过期了 */
    /* 同步行缩略图：选中就预览这张，取消就退回占位/原封面 */
    row.preview = row.picked >= 0 ? (row.cands[row.picked].url || '') : '';
    paintCoverRow(row);
    paintCoverStat();
  }

  function clearCoverPicks() {
    const job = coverJob;
    if (!job) return;
    job.rows.forEach(function (r) {
      if (r.saved) return;
      r.picked = -1;
      r.preview = '';
    });
    renderMain({ quiet: true });
  }

  /* ── 候选图放大：72px 缩略图看不出画质和字，点右下角放大镜看 600×600 原图 ──
     挂到 body 上（不在 #view 里），所以换页时必须显式关掉，否则会留在屏幕上。
     ← → 换同一行的下一张，Esc / 点空白处关闭。 */
  let coverViewerEl = null;
  let coverViewerKey = null;

  function closeCoverViewer() {
    if (coverViewerKey) { document.removeEventListener('keydown', coverViewerKey); coverViewerKey = null; }
    if (coverViewerEl) { coverViewerEl.remove(); coverViewerEl = null; }
  }

  function openCoverViewer(albumId, idx) {
    const job = coverJob;
    const row = job && job.rows.find(function (r) { return r.albumId === albumId; });
    if (!row || !row.cands || !row.cands.length) return;
    closeCoverViewer();
    const cands = row.cands;
    let cur = Math.max(0, Math.min(cands.length - 1, Number(idx) || 0));

    const mask = U.el('div', { class: 'cv-mask' });
    mask.innerHTML =
      '<div class="cv-box">' +
        '<button class="cv-x" data-cv="close" aria-label="关闭">' + icon('close') + '</button>' +
        '<img class="cv-img" alt="" referrerpolicy="no-referrer">' +
        '<div class="cv-foot">' +
          '<span class="cv-title"></span><span class="cv-src"></span><span class="cv-spare"></span>' +
          '<button class="btn btn-ghost" data-cv="prev">上一张</button>' +
          '<button class="btn btn-ghost" data-cv="next">下一张</button>' +
          '<button class="btn btn-primary" data-cv="close">关闭</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(mask);
    coverViewerEl = mask;

    const img = mask.querySelector('.cv-img');
    const titleEl = mask.querySelector('.cv-title');
    const srcEl = mask.querySelector('.cv-src');
    const prevBtn = mask.querySelector('[data-cv="prev"]');
    const nextBtn = mask.querySelector('[data-cv="next"]');

    function paint() {
      const c = cands[cur] || {};
      img.src = c.url || '';
      titleEl.textContent = c.title || row.title || '';
      srcEl.textContent = coverSrcLabel(c.source) +
        (c.score ? ' · ' + Number(c.score).toFixed(2) : '');
      prevBtn.disabled = cur <= 0;
      nextBtn.disabled = cur >= cands.length - 1;
      mask.querySelector('.cv-box').classList.toggle('single', cands.length <= 1);
    }
    paint();

    mask.addEventListener('click', function (e) {
      const hit = e.target.closest('[data-cv]');
      if (hit) {
        const act = hit.dataset.cv;
        if (act === 'prev' && cur > 0) { cur--; paint(); }
        else if (act === 'next' && cur < cands.length - 1) { cur++; paint(); }
        else if (act === 'close') closeCoverViewer();
        return;
      }
      if (e.target === mask) closeCoverViewer();
    });

    coverViewerKey = function (e) {
      if (e.key === 'Escape') { e.preventDefault(); closeCoverViewer(); }
      else if (e.key === 'ArrowLeft' && cur > 0) { e.preventDefault(); cur--; paint(); }
      else if (e.key === 'ArrowRight' && cur < cands.length - 1) { e.preventDefault(); cur++; paint(); }
    };
    document.addEventListener('keydown', coverViewerKey);
  }

  async function saveCoverPicks() {
    const job = coverJob;
    /* saving：上一次点下的写入还没结束，再点一次就是重复提交同一批 */
    if (!job || job.running || job.saving) return;
    const picked = job.rows.filter(function (r) {
      return r.status === 'pick' && r.picked >= 0 && r.cands[r.picked] && !r.saved;
    });
    if (!picked.length) { toast('先点选要用的候选封面', 'warn'); return; }
    const items = [];
    picked.forEach(function (r) {
      const a = L.album(r.albumId);
      if (!a) return;
      const c = r.cands[r.picked];
      items.push({
        row: r, album: a,
        payload: { kind: c.source || 'xmly', url: c.url, albumId: c.id, title: c.title, source: c.source || 'xmly' }
      });
    });
    if (!items.length) { toast('这些专辑已不在资源库里了', 'warn'); return; }
    job.saving = true;
    job.saveText = '正在保存 0 / ' + items.length;
    renderMain({ quiet: true });
    let res = null;
    try {
      res = await FM.covers.saveMany(items, function (ok, fail, i, total) {
        if (!coverJob) return;
        coverJob.saveText = '正在保存 ' + i + ' / ' + total;
        paintCoverStat();
      });
    } catch (e) {
      console.warn('[cover] 批量保存中断', e);
      toast('保存中断：' + ((e && e.message) || '未知原因'), 'warn');
    } finally {
      /* 成功失败都要解锁，否则按钮会一直停在「正在保存…」 */
      if (coverJob) { coverJob.saving = false; coverJob.saveText = ''; }
    }
    if (!res) { renderMain({ quiet: true }); return; }
    const failed = res.failed || [];
    const failReason = new Map(failed.map(function (f) { return [f.album && f.album.id, f.reason || '']; }));
    items.forEach(function (it) {
      if (failReason.has(it.album.id)) {
        /* 原因留在行副标题里：只写「保存失败」等于没说，权限问题得让用户看到路径和 EACCES */
        it.row.pickError = '保存失败：' + (failReason.get(it.album.id) || '未知原因');
        return;
      }
      it.row.status = 'auto';
      it.row.picked = -1;
      it.row.pickError = '';
    });
    renderAll({ quiet: true });
    const failN = failed.length;
    const why = failN ? String(failed[0].reason || '') : '';
    toast(failN
      ? ('已保存 ' + res.ok + ' 张，' + failN + ' 张失败' + (why ? '：' + (why.length > 60 ? why.slice(0, 60) + '…' : why) : ''))
      : ('已保存 ' + res.ok + ' 张封面'),
      failN ? 'warn' : undefined);
  }

  function viewAlbumManage() {
    const wrap = U.el('div', { class: 'am-page' });

    if (!canManageLib()) {
      wrap.innerHTML = '<div class="am-head"><h1 class="am-title">专辑管理</h1></div>' +
        '<div class="am-empty">' + icon('eye-off') + '<h3>只有管理员可以管理封面</h3>' +
        '<p>当前账号是只读的，补封面请让管理员在主机上操作。</p>' +
        '<button class="btn btn-primary" data-act="channel-back">返回</button></div>';
      return wrap;
    }
    if (!(FM.fs.native || FM.fs.server)) {
      wrap.innerHTML = '<div class="am-head"><h1 class="am-title">专辑管理</h1></div>' +
        '<div class="am-empty">' + icon('image') + '<h3>当前模式不支持写入封面</h3>' +
        '<p>纯浏览器打开本地目录时没有写盘权限，请在桌面端或连到服务端后使用。</p></div>';
      return wrap;
    }

    if (!coverJob || coverJob.libId !== (FM.fs.activeId || '')) {
      coverJob = newCoverJob();
      amListScroll = 0;
      amScrollPage = -1;
    }
    /* 上一次被中断（切页 / 停止）时可能有行停在「搜索中」，这里复位，否则它会一直转圈 */
    if (!coverJob.running) {
      coverJob.rows.forEach(function (r) { if (r.status === 'searching') r.status = 'pending'; });
      syncCoverJob(coverJob);      /* 已经补上封面的专辑在这里移出列表 */
      clampCoverPage(coverJob);    /* 行数变少后页码可能越界 */
    }
    const job = coverJob;
    /* 换页 / 换库时就地取消；同一个库重绘（保存后刷新）要继续跑。
       顺手把 running 和「搜索中」行复位：worker 要等当前这张搜完才退出，
       不先复位的话切回来会看到按钮还写着「停止」、行一直转圈 */
    albumViewTeardown = function () {
      /* 记下列表内部滚动位置：保存 / 停止后重绘时还原，别让用户重新找刚才那一行 */
      const sc = refs.view.querySelector('.am-list');
      if (sc) amListScroll = sc.scrollTop;
      if (!coverJob) return;
      if (state.view !== 'albumManage' || coverJob.libId !== (FM.fs.activeId || '')) {
        coverJob.cancel = true;
        coverJob.running = false;
        coverJob.rows.forEach(function (r) { if (r.status === 'searching') r.status = 'pending'; });
      }
    };

    const c = amCounts(job);
    const pageRows = pagedRows(job);
    const pages = coverPageCount(job);
    /* 本页没有待抓取的行（都已出候选/未找到）就把主按钮置灰，免得点了只弹一句「本页没有待抓取」 */
    const todoN = pageRows.filter(function (r) {
      return r.status === 'pending' || r.status === 'failed';
    }).length;
    const pager = pages > 1
      ? '<span class="am-pager">' +
          '<button class="am-pager-btn prev" data-act="cover-page" data-p="' + (job.page - 1) + '"' +
            ((job.page <= 0 || job.running || job.saving) ? ' disabled' : '') + ' aria-label="上一页">' + icon('chevron') + '</button>' +
          '<b>' + (job.page + 1) + '</b><i>/</i>' + pages +
          '<button class="am-pager-btn" data-act="cover-page" data-p="' + (job.page + 1) + '"' +
            ((job.page >= pages - 1 || job.running || job.saving) ? ' disabled' : '') + ' aria-label="下一页">' + icon('chevron') + '</button>' +
        '</span>'
      : '';
    const head =
      '<div class="am-head">' +
        '<div class="am-head-txt">' +
          '<h1 class="am-title">专辑管理</h1>' +
          '<p class="am-desc">这里只列还没有封面的专辑，每页 ' + COVER_PAGE_SIZE +
            ' 条。一键抓取只处理当前页：帆书官方/喜马拉雅相似度 ≥ ' + AUTO_COVER_SCORE +
            ' 的自动写入（视频专辑改按豆瓣电影片名+年份匹配），其余挑一张再保存，未选中的不会写入。</p>' +
        '</div>' +
        '<button class="btn ' + (job.running ? 'btn-ghost am-stop' : 'btn-primary') + '"' +
          ' data-act="' + (job.running ? 'cover-stop' : 'cover-fetch') + '"' +
          ((todoN || job.running) ? '' : ' disabled') + '>' +
          icon(job.running ? 'close' : 'wand') + (job.running ? '停止' : '一键抓取本页') + '</button>' +
      '</div>';

    if (!job.rows.length) {
      wrap.innerHTML = head + '<div class="am-empty">' + icon('check') + '<h3>所有专辑都有封面了</h3>' +
        '<p>新专辑加进资源库后，这里会自动出现待补清单。</p></div>';
      return wrap;
    }

    const stat =
      '<div class="am-stat">' +
        '<div class="am-nums">' +
          '<span><b data-am="total">' + job.rows.length + '</b> 张缺封面</span>' +
          '<span class="ok">已替换 <b data-am="auto">' + c.auto + '</b></span>' +
          '<span class="warn">待选 <b data-am="pick">' + c.pick + '</b></span>' +
          '<span class="mute">未找到 <b data-am="none">' + c.none + '</b></span>' +
          (c.fail ? '<span class="bad">失败 <b data-am="fail">' + c.fail + '</b></span>' : '') +
          pager +
        '</div>' +
        '<div class="am-track"><i data-am="fill" style="width:' +
          Math.round(Math.min(1, job.done / (job.total || 1)) * 100) + '%"></i></div>' +
        '<div class="am-prog" data-am="text">' + esc(coverProgressText(job)) + '</div>' +
      '</div>';

    const bar =
      '<div class="am-bar">' +
        '<span class="am-picked">已选 <b data-am="picked">' + c.picked + '</b> 张</span>' +
        '<button class="btn btn-ghost" data-act="cover-clear"' + (c.picked ? '' : ' disabled') + '>清空选择</button>' +
        '<span class="am-note">未选择的专辑不会写入</span>' +
        '<button class="btn btn-primary' + (job.saving ? ' is-busy' : '') + '" data-act="cover-save"' +
          ((c.picked && !job.running && !job.saving) ? '' : ' disabled') + '>' +
          (job.saving ? esc(coverSaveBtnText(job)) : '保存 ' + c.picked + ' 张封面') + '</button>' +
      '</div>';

    wrap.innerHTML = head + stat + '<div class="am-list">' + pageRows.map(coverRowHtml).join('') + '</div>' + bar;
    const listEl = wrap.querySelector('.am-list');
    if (listEl) {
      /* 翻页时回到顶部；同一页重绘（保存 / 停止）才还原滚动位置 */
      if (amScrollPage !== job.page) { amListScroll = 0; amScrollPage = job.page; }
      if (amListScroll) listEl.scrollTop = amListScroll;
    }
    return wrap;
  }

  function renameAlbum(id) {
    const a = L.album(id);
    if (!a) return;
    if (!canManageLib()) { toast('只有管理员可以重命名专辑', 'warn'); return; }
    const input = U.el('input', { class: 'input', value: a.title });
    const box = U.el('div', { class: 'field' }, [U.el('label', { text: '显示名称' }), input]);
    const m = openModal({
      title: '重命名专辑', body: box,
      actions: [
        { label: '取消', cls: 'btn-ghost' },
        {
          label: '保存', cls: 'btn-primary', onClick: function () {
            const v = input.value.trim();
            if (!v) { toast('名称不能为空', 'warn'); return false; }
            L.setMeta(id, { title: v });
            renderAll();
            toast('已重命名');
          }
        }
      ]
    });
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { m.box.querySelector('.btn-primary').click(); } });
  }

  function assignModal(id) {
    const a = L.album(id);
    if (!a) return;
    if (!canManageLib()) { toast('只有管理员可以归类', 'warn'); return; }
    const body = U.el('div');
    function draw() {
      const cats = L.cats();
      const cur = L.album(id);
      body.innerHTML = cats.map(function (c) {
        const on = cur.cats.indexOf(c.id) >= 0;
        return '<div class="cat-pick' + (on ? ' on' : '') + '" data-cat="' + c.id + '">' +
          '<span class="box">' + icon('check') + '</span>' +
          '<i style="width:8px;height:8px;border-radius:50%;background:' + c.color + '"></i>' +
          '<span>' + esc(c.name) + '</span><span class="count">' + L.catCount(c.id) + '</span></div>';
      }).join('') + '<button class="btn btn-ghost" data-new="1" style="margin-top:4px">' + icon('plus') + '新建分类</button>';
    }
    draw();
    body.addEventListener('click', function (e) {
      const pick = e.target.closest('.cat-pick');
      if (pick) {
        const catId = pick.dataset.cat;
        const cur = L.album(id);
        const cats = cur.cats.slice();
        const i = cats.indexOf(catId);
        if (i >= 0) cats.splice(i, 1); else cats.push(catId);
        L.setMeta(id, { cats: cats });
        pick.classList.toggle('on');
        renderCats(); renderNav();
        return;
      }
      if (e.target.closest('[data-new]')) {
        const inp = U.el('input', { class: 'input', placeholder: '例如：历史军事' });
        const nb = U.el('div', {}, [U.el('div', { class: 'field' }, [U.el('label', { text: '分类名称' }), inp])]);
        const m2 = openModal({
          title: '新建分类',
          body: nb,
          actions: [
            { label: '取消', cls: 'btn-ghost' },
            {
              label: '创建', cls: 'btn-primary', onClick: function () {
                const v = inp.value.trim();
                if (!v) { toast('请输入分类名称', 'warn'); return false; }
                L.addCat(v, CAT_COLORS[Math.floor(Math.random() * CAT_COLORS.length)]);
                draw(); renderCats();
              }
            }
          ]
        });
        inp.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') m2.box.querySelector('.btn-primary').click(); });
      }
    });
    openModal({
      title: '归类：' + a.title, body: body,
      actions: [{ label: '完成', cls: 'btn-primary', onClick: () => { renderAll(); } }]
    });
  }

  function assignCat(albumId, catId, additive) {
    const a = L.album(albumId);
    if (!a) return;
    if (!canManageLib()) { toast('只有管理员可以归类', 'warn'); return; }
    if (a.cats.indexOf(catId) >= 0) { toast('该专辑已在此分类中'); return; }
    L.setMeta(albumId, { cats: a.cats.concat([catId]) });
    const cat = L.cats().find(c => c.id === catId);
    toast('已归入「' + (cat ? cat.name : '分类') + '」');
    renderCats(); renderNav(); renderMain();
  }

  function editCat(catId) {
    if (!canManageLib()) { toast('只有管理员可以管理分类', 'warn'); return; }
    const isNew = !catId;
    const cat = isNew ? { name: '', color: CAT_COLORS[0] } : L.cats().find(c => c.id === catId);
    if (!cat) return;
    let color = cat.color;
    const input = U.el('input', { class: 'input', value: cat.name, placeholder: '例如：历史军事' });
    const sw = U.el('div', { class: 'swatches' });
    CAT_COLORS.forEach(function (c) {
      const b = U.el('button', { class: 'swatch' + (c === color ? ' on' : ''), style: { background: c } });
      b.onclick = function () {
        color = c;
        U.$$('.swatch', sw).forEach(x => x.classList.remove('on'));
        b.classList.add('on');
      };
      sw.appendChild(b);
    });
    const body = U.el('div', {}, [
      U.el('div', { class: 'field' }, [U.el('label', { text: '分类名称' }), input]),
      U.el('div', { class: 'field' }, [U.el('label', { text: '标识颜色' }), sw])
    ]);
    const actions = [{ label: '取消', cls: 'btn-ghost' }];
    if (!isNew) {
      actions.push({
        label: '删除', cls: 'danger', onClick: function () {
          confirmModal({
            title: '删除分类',
            danger: true,
            message: '删除分类「' + cat.name + '」？',
            note: '分类里的专辑不会被删除，仍然留在资源库里。',
            okText: '删除'
          }).then(function (ok) {
            if (!ok) return;
            L.removeCat(catId);
            toast('分类已删除');
            m.close();
            /* 正在看这个分类：删掉后它已不存在，回到「全部」，别停在「分类不存在」页 */
            if (state.view === 'cat' && state.cat === catId) {
              state.cat = null;
              go('#/');
            } else {
              renderAll();
            }
          });
          return false;
        }
      });
    }
    actions.push({
      label: isNew ? '创建' : '保存', cls: 'btn-primary', onClick: function () {
        const v = input.value.trim();
        if (!v) { toast('请输入分类名称', 'warn'); return false; }
        if (isNew) { L.addCat(v, color); toast('分类已创建'); }
        else { L.updateCat(catId, { name: v, color: color }); toast('分类已更新'); }
        renderAll();
      }
    });
    const m = openModal({ title: isNew ? '新建分类' : '编辑分类', body: body, actions: actions });
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') m.box.querySelector('.btn-primary').click(); });
  }

  /* ── 播放器 UI ── */
  function paintCover(el, album, track) {
    if (!el) return;
    const seed = album ? album.seed : 0;
    const char = album ? U.initials(album.title) : U.initials(track ? track.title : '声');
    if (el.classList.contains('sheet-cover')) {
      const c = el.querySelector('.sc-char');
      if (c) c.textContent = char;
      /* 无封面的黑胶只画盘面，盘心不写首字 */
      if (refs.sheet) refs.sheet.classList.toggle('no-cover', !(album && album.cover));
    } else {
      const sp = el.querySelector('span');
      if (sp) sp.textContent = char;
    }
    if (album && album.seed != null) {
      const c = U.coverColors(seed);
      el.style.setProperty('--c1', c[0]);
      el.style.setProperty('--c2', c[1]);
      if (refs.sheetDisc) { refs.sheetDisc.style.setProperty('--c1', c[0]); refs.sheetDisc.style.setProperty('--c2', c[1]); }
    }
    paintPhoto(el, album && album.cover);
  }

  /* 有抓到的封面就贴图，没有就退回渐变+首字 */
  function paintPhoto(el, url) {
    let img = el.querySelector('img.cover-img');
    if (url) {
      if (!img) {
        img = document.createElement('img');
        img.className = 'cover-img';
        img.alt = '';
        el.insertBefore(img, el.firstChild);
      }
      if (img.getAttribute('src') !== url) img.src = url;
      el.classList.add('has-photo');
    } else if (img) {
      img.remove();
      el.classList.remove('has-photo');
    }
  }

  /* ── 视频模式（B 站式浮层控件） ── */
  let cinema = false;
  let vcTimer = 0;

  function videoSub(a, t) {
    const ext = String(t.ext || '').toUpperCase();
    if (P.kind !== 'video') return (a ? a.title : '') + ' · ' + ext;
    const m = P.media;
    const res = m.videoWidth ? ' · ' + m.videoWidth + '×' + m.videoHeight : '';
    return (a ? a.title : '') + res;
  }

  function wakeUi() {
    if (!refs.vStage) return;
    refs.vStage.classList.add('vc-visible');
    clearTimeout(vcTimer);
    if (P.playing) {
      vcTimer = setTimeout(function () { refs.vStage.classList.remove('vc-visible'); }, 2600);
    }
  }

  function hideUiNow() {
    clearTimeout(vcTimer);
    if (refs.vStage) refs.vStage.classList.remove('vc-visible');
  }

  function setCinema(on) {
    cinema = !!on && P.kind === 'video';
    refs.sheet.classList.toggle('cinema', cinema);
    document.body.classList.toggle('cinema', cinema);
    wakeUi();
  }

  function toggleFull() {
    /* 壳里走原生全屏（隐藏系统栏 + 横屏），WebView 的 requestFullscreen 经常直接失败 */
    if (FM.android) { FM.android.fullscreen(!FM.android.fullscreenOn); return; }
    if (document.fullscreenElement) { document.exitFullscreen(); return; }
    const p = document.documentElement.requestFullscreen();
    if (p && p.catch) p.catch(function () { toast('当前环境无法进入全屏', 'warn'); });
  }

  function paintBuffer() {
    const m = P.media;
    const d = m.duration;
    const b = m.buffered;
    if (!d || !isFinite(d) || !b || !b.length) return;
    const end = b.end(b.length - 1) || 0;
    refs.vScrub.style.setProperty('--buf', Math.min(100, end / d * 100) + '%');
  }

  /* 当前这一集在音频/视频之间切换时，整页布局跟着换 */
  function applyKind(kind) {
    const isVideo = kind === 'video';
    refs.sheet.classList.toggle('is-video', isVideo);
    refs.vStage.classList.toggle('vhidden', !isVideo);
    if (refs.pbKind) refs.pbKind.hidden = !isVideo;
    /* 竖屏锁只跟「播放页开着 + 当前是音频」有关：切到视频就放开，视频由原生播放器管横竖 */
    if (FM.android && FM.android.lockPortrait) {
      FM.android.lockPortrait(!isVideo && refs.sheet.classList.contains('open'));
    }
    if (isVideo) {
      FM.viz.stop();
      wakeUi();
    } else {
      if (FM.android && FM.android.fullscreenOn) FM.android.fullscreen(false);
      setCinema(false);
      hideUiNow();
      if (queueOpen) toggleQueue();
      if (P.playing && refs.sheet.classList.contains('open') && sheetAllowsViz()) {
        FM.viz.attach();
        FM.viz.resume();
        FM.viz.start();
      }
    }
  }

  function bindVideo() {
    if (!refs.vStage || !refs.media) return;
    /* 壳里没有系统画中画支持：隐藏按钮，避免点击报错 */
    if (FM.android && refs.vPip) refs.vPip.style.display = 'none';
    refs.vStage.addEventListener('pointermove', wakeUi);
    refs.vStage.addEventListener('pointerdown', wakeUi);
    refs.vStage.addEventListener('pointerleave', function () { if (P.playing) hideUiNow(); });

    /* 单击播/暂停，双击切影院：用延时避免双击时连播两次 */
    let clickTimer = 0;
    refs.media.addEventListener('click', function () {
      clearTimeout(clickTimer);
      clickTimer = setTimeout(function () { P.toggle(); }, 190);
    });
    refs.media.addEventListener('dblclick', function () {
      clearTimeout(clickTimer);
      setCinema(!cinema);
    });
    refs.vBigPlay.addEventListener('click', function () { P.toggle(); });

    refs.vPlay.addEventListener('click', function () { P.toggle(); });
    refs.vPrev.addEventListener('click', function () { P.prev(); });
    refs.vNext.addEventListener('click', function () { P.next(); });
    refs.vVol.addEventListener('click', function () { P.toggleMute(); });
    refs.vRate.addEventListener('click', function (e) { rateMenu(e.currentTarget); });
    refs.vPip.addEventListener('click', function () { P.togglePip(); });
    refs.vCinema.addEventListener('click', function () { setCinema(!cinema); });
    refs.vFull.addEventListener('click', toggleFull);
    refs.vCollapse.addEventListener('click', closeSheet);
    refs.vQueue.addEventListener('click', toggleQueue);

    refs.media.addEventListener('progress', paintBuffer);
    refs.media.addEventListener('waiting', function () { if (P.kind === 'video') refs.vLoading.hidden = false; });
    refs.media.addEventListener('playing', function () { refs.vLoading.hidden = true; });
    refs.media.addEventListener('canplay', function () { refs.vLoading.hidden = true; });
    refs.media.addEventListener('loadedmetadata', function () {
      if (P.kind === 'video' && P.current) paintTrack(P.current);
    });
  }

  /* 播放条显隐统一入口：body 挂 has-player，批量页据此让出/收回底部空间 */
  function setPlayerbarVisible(on) {
    refs.playerbar.hidden = !on;
    document.body.classList.toggle('has-player', !!on);
  }

  /* 把这个库「上次听到的那一集」放回底栏（不自动播放）。
     启动和切换资源库两条路都走它：切库时 P.stop() 会清空当前曲目，
     以前切回来就再也不恢复，底栏一直是空的，看着像播放器丢了。
     幂等：已有当前曲目（用户正在听 / 刚点了播放）就不覆盖。 */
  function restorePlayerBar(globalLast) {
    if (P.current) {
      /* 启动补恢复：服务端快照 / 本地队列先撑起来的本地曲目还没真正挂上媒体，
         而全局上次播放其实是别的频道（在线音乐 / 有声书 / 广播）→ 换回真正的那条。
         已挂媒体（用户正在听 / 刚点了播放）的不动 */
      const cur = P.current;
      const curLocal = !(cur.radio || cur.music || cur.xmly || cur.yting);
      if (globalLast && !P.loaded && curLocal && P.hasSavedOther && P.hasSavedOther()) {
        try { if (P.restoreLast(true)) return true; } catch (e) { console.warn('[ui] 恢复上次播放失败', e); }
      }
      /* 底栏已经有这一集了（启动时按本机缓存先恢复的那次）：服务端按用户下发的进度
         可能刚到，这里补画一次。只补「还没挂媒体」的情况，正在放的不动，
         免得把实时位置改回去 */
      if (!P.loaded) refreshBarTime();
      return false;
    }
    try {
      /* 不要再手动 paintTrack：restoreLast 会 emit 'track'，界面自己画；
         多补一次反而把底栏里刚恢复出来的进度（paintTime 0）又抹成 0:00。
         globalLast：启动恢复时优先接着显示上次真正播放的频道（在线音乐 / 有声书 /
         广播），别拿当前活动库的旧本地曲目顶替；切库时按目标库自己的上次收听恢复 */
      if (P.restoreLast(!!globalLast)) return true;
    } catch (e) { console.warn('[ui] 恢复上次播放失败', e); }
    return false;
  }

  /* 只刷「心」相关的节点：播放条/全屏页的收藏键、专辑的「已收藏」tag、底部专辑卡的心。
     切收藏绝不能走整个 paintTrack —— 那里会重画封面/标题/进度整块，看着像被刷了一遍。 */
  function paintFavState(t) {
    if (!t) return;
    /* 在线音乐 / 喜马拉雅在线不在本地资源库里：隐藏播放条/播放页的心、收藏与更多 */
    const hideFav = !!t.music || !!t.xmly || !!t.yting;
    if (refs.pbFav) refs.pbFav.hidden = hideFav;
    if (refs.shFav) refs.shFav.hidden = hideFav;
    if (refs.shmFav) refs.shmFav.hidden = hideFav;
    if (refs.shmMore) refs.shmMore.hidden = hideFav;
    /* 收藏态以库里那份为准：播放队列可能还攥着重新扫描前的旧对象，只读 t.fav 会点了不刷新 */
    const fresh = L.track(t.id) || t;
    if (fresh !== t) t.fav = fresh.fav;
    const fav = !!fresh.fav;
    refs.pbFav.classList.toggle('on', fav);
    refs.pbFav.innerHTML = icon(fav ? 'heart-fill' : 'heart');
    refs.shFav.classList.toggle('on', fav);
    refs.shFav.innerHTML = icon(fav ? 'heart-fill' : 'heart') + '<span>' + (fav ? '已收藏' : '收藏') + '</span>';
    if (refs.shmFav) {
      refs.shmFav.classList.toggle('on', fav);
      refs.shmFav.innerHTML = icon(fav ? 'heart-fill' : 'heart');
    }
    const a = L.album(t.albumId);
    const albumFav = !!(a && a.fav);
    if (refs.shFavTag) refs.shFavTag.hidden = !albumFav;
    if (refs.shAlbumFav) {
      refs.shAlbumFav.classList.toggle('on', albumFav);
      refs.shAlbumFav.innerHTML = icon(albumFav ? 'heart-fill' : 'heart');
      refs.shAlbumFav.title = albumFav ? '已收藏，点击取消' : '收藏专辑';
    }
    mpPaintLike(t);
  }

  /* 底栏 / 详情页 / 视频页的时间：媒体真挂上了用实时位置（音频、网页视频、壳内视频
     都由播放内核回答），否则用上次听到的位置。以前进度被无脑刷成 0:00，
     启动后的任何一次重绘（补封面、换封面、重扫）都会把恢复出来的位置抹掉 */
  function paintTrackTime(t) {
    const p = ((t.xmly || t.yting) && FM.xmly && FM.xmly.progressOf) ? FM.xmly.progressOf(t.id) : L.progressOf(t.id);
    if (p && p.d && !t.duration) { t.duration = p.d; }
    const dur = t.duration || (p && p.d) || 0;
    let pos = 0;
    if (P.loaded && P.current && P.current.id === t.id) {
      pos = (P.media && P.media.currentTime) || 0;
    } else if (p && p.p > 0) {
      /* done 只是「已听完」的统计标记，不代表位置要归零：listen() 恢复播放位置时
         也不看它（见 player.load），这里跟着显示才对得上，否则点播放从中间续、
         底栏却写着 0:00 */
      pos = dur > 0 ? Math.min(p.p, dur) : p.p;
    }
    paintTime(pos, dur);
    return dur;
  }

  /* 只把「进度」这一块重画一次（不碰封面/标题/播放态，不会闪）。
     进度是异步到货的：本地缓存、服务端快照、原生播放器回传都可能晚于首帧，
     谁把它们写进 db 谁就喊一嗓子，别让底栏一直停在 0:00 */
  function refreshBarTime() {
    if (!P.current) return;
    paintTrackTime(P.current);
  }

  /* 底栏这一集没有时长时补探一次（同一集只试一次，探不到记 __noDur）。
     复用列表那套 readDuration，不新建常驻媒体元素 */
  let barProbeId = '';
  async function probeBarDuration(t) {
    if (!t || t.duration || t.__noDur || barProbeId === t.id || !FM.fs.hasSource) return;
    /* 网盘库不为底栏时长单独换一次直链：播放时拿到 metadata 会写回时长 */
    if (FM.fs.isAlist) return;
    barProbeId = t.id;
    try {
      let dur = 0;
      if (FM.media.needsTranscode(t.ext) || FM.media.unsupported(t.ext)) {
        dur = await FM.fs.duration(t.rel);
      } else {
        const s = await FM.fs.src(t.rel);
        dur = await readDuration(s.url, t.kind === 'video');
        if (s.revoke) s.revoke();
      }
      if (!(dur > 0)) { t.__noDur = true; return; }
      L.setDuration(t.id, dur);
      t.duration = dur;
      /* 期间的进度/位置可能变了：按当前状态重画一次（正在放的不碰） */
      if (!P.loaded && P.current && P.current.id === t.id) paintTrackTime(t);
    } catch (e) {
      t.__noDur = true;
    }
  }

  /* 底栏副标题按资源类型生成：有声书 / 本地音乐展示专辑 + 集数（首），
     影视单部影片写「电影」（片名与标题不同时补上专辑名）、多集影视展示专辑 + 集数，
     在线音乐用歌手。广播不进这里，它的标题 / 副标题由 radioBarInfo 按节目单生成。 */
  function barSubtitleOf(t, a, isMusic, music) {
    if (t && t.yting) return [t.artist, t.album].filter(Boolean).join(' · ') || '云听有声书';
    if (t && t.xmly) return [t.artist, t.album].filter(Boolean).join(' · ') || '喜马拉雅有声书';
    if (isMusic) return t.sub || '网易云音乐';
    const order = Number(t.order);
    const no = Number.isFinite(order) ? '第 ' + (order + 1) + ' ' : '';
    const alb = a && a.title ? String(a.title) : '';
    if (t.kind === 'video') {
      if (a && (a.count || 0) > 1 && no) return (alb ? alb + ' · ' : '') + no + '集';
      if (alb && alb !== t.title) return '电影 · ' + alb;
      return '电影';
    }
    return alb ? alb + (no ? ' · ' + no + (music ? '首' : '集') : '') : '';
  }

  function paintTrack(t) {
    if (!t) return;
    const a = L.album(t.albumId);
    const isRadio = !!t.radio;
    const isMusic = !!t.music;
    const isVideoTrack = t.kind === 'video';
    const isLiveRadio = isRadio && !!t.live;
    const music = isMusicLib(FM.fs.activeId);
    const mpMusic = mpIsMusicTrack(t);
    /* 有声书两种播放页：喜马拉雅 / 云听（共用 XMPlus 版式）/ 本地有声书（布局不动，只换配色） */
    const isXmlyTrack = !!(t.xmly || t.yting);
    const isBookTrack = !isRadio && !isMusic && !isVideoTrack && !mpMusic && !isXmlyTrack;
    if (refs.sheet) {
      refs.sheet.classList.toggle('is-radio', isRadio);
      refs.sheet.classList.toggle('is-radio-live', isLiveRadio);
      refs.sheet.classList.toggle('is-music', mpMusic);
      refs.sheet.classList.toggle('is-xmly', isXmlyTrack);
      refs.sheet.classList.toggle('is-book', isBookTrack);
    }
    if (refs.playerbar) refs.playerbar.classList.toggle('is-video', isVideoTrack);
    /* 广播没有播放队列概念，切过来时把之前有声书打开的队列面板收掉 */
    if (isRadio && queueOpen) toggleQueue();
    setPlayerbarVisible(true);

    /* 广播曲目不在资源库里：副标题用台名/当前节目 + 回听标记（直播的 subtitle 自带
       「正在直播：…」，展示时去掉前缀只留节目名），封面直接用台标图 */
    const radioSub = t.radio
      ? (t.live ? radioLiveSub(t) : ((t.sub ? t.sub + ' · ' : '') + '回听'))
      : '';
    /* 统一底栏信息块：电台与点播共用标题行 + 副标题行。
       标题行 = 徽标 + 主标题；副标题行 = 副标题 + 时间 */
    const ri = isRadio ? radioBarInfo(t) : null;
    const barTitle = ri ? (ri.title || '') : (t.title || '');
    const barSub = ri ? (ri.station || '') : barSubtitleOf(t, a, isMusic, music);
    refs.pbTitle.textContent = barTitle;
    refs.pbSub.textContent = barSub;
    refs.pbSub.hidden = !barSub;
    if (ri) {
      /* 电台第二行时间是节目时段，paintTime 不会再覆盖它 */
      refs.pbTime.textContent = ri.time || '';
      refs.pbTime.hidden = !ri.time;
      if (refs.pbLive) refs.pbLive.hidden = !isLiveRadio;
      if (refs.pbRadioBadge) refs.pbRadioBadge.hidden = !ri.back;
    } else {
      refs.pbTime.hidden = false;
      if (refs.pbLive) refs.pbLive.hidden = true;
      if (refs.pbRadioBadge) refs.pbRadioBadge.hidden = true;
    }
    paintCover(refs.pbCover, a, t);
    paintCover(refs.sheetCover, a, t);
    if ((t.radio || t.music || t.xmly || t.yting) && (t.image || t.cover)) {
      const rawPic = t.image || t.cover;
      /* 在线音乐：底栏 / 播放页 / 页面氛围图各取对应尺寸缩略图，避免直接拉几 MB 的网易云原图 */
      paintPhoto(refs.pbCover, t.music ? FM.online.picFor(rawPic, '160y160') : rawPic);
      paintPhoto(refs.sheetCover, t.music ? FM.online.picFor(rawPic, '500y500') : rawPic);
      if (refs.sheet) refs.sheet.classList.remove('no-cover');
    }
    /* 换台/换封面时让圆盘从头转：paintPhoto 复用同一个 img，不重置会接着上一张图的角度转 */
    if (refs.pbCover) {
      const discKey = isRadio
        ? (String((t.station && t.station.id) || '') + '|' + String(t.image || ''))
        : ((t.xmly || t.yting) ? ((t.yting ? 'y|' : 'x|') + String(t.id || '') + '|' + String(t.image || t.cover || ''))
          : isMusic ? ('m|' + String(t.id || '') + '|' + String(t.image || ''))
          : ('t|' + String(t.id || '') + '|' + String((a && a.cover) || '')));
      if (refs.pbCover.dataset.discKey !== discKey) {
        refs.pbCover.dataset.discKey = discKey;
        const disc = refs.pbCover.querySelector('.cover-img');
        if (disc) {
          disc.style.animation = 'none';
          void disc.offsetWidth;
          disc.style.animation = '';
        }
      }
    }
    paintSheetArt(a, t);
    refs.shTitle.textContent = t.title;
    const shSub = t.radio
      ? radioSub
      : ((t.xmly || t.yting) ? ([t.artist, t.album].filter(Boolean).join(' · ') || (t.yting ? '云听有声书' : '喜马拉雅有声书'))
        : (isMusic ? (t.sub || '网易云音乐')
          : (a ? a.title : '') + ' · ' + (t.ext || '').toUpperCase()));
    if (refs.shSubText) refs.shSubText.textContent = shSub;
    else refs.shSub.textContent = shSub;
    if (refs.shTrialTag) refs.shTrialTag.hidden = !(isMusic && t.trial);
    refs.vTitle.textContent = t.title;
    refs.vSub.textContent = videoSub(a, t);
    if (refs.pbKind) refs.pbKind.hidden = P.kind !== 'video';
    /* 广播的列表键打开节目单/回听，不是播放队列 */
    const listTitle = isRadio ? '节目单' : '播放队列';
    /* 点播：音频（有声书/音乐）走播放列表弹层，影视仍是播放队列面板 */
    if (refs.pbQueue) refs.pbQueue.title = isRadio ? '节目单' : (isVideoTrack ? '播放队列' : '播放列表');
    if (refs.pbQueue) refs.pbQueue.innerHTML = icon(isRadio ? 'playlist' : 'list');
    if (refs.btnSheetQueue) refs.btnSheetQueue.title = listTitle;
    if (refs.shmQueue) refs.shmQueue.title = listTitle;
    /* 收藏态（单集心 + 专辑「已收藏」tag + 卡片上的心） */
    paintFavState(t);
    paintAlbumCard(a, t, !!(a && a.fav));
    /* 广播 / 在线音乐曲目不在资源库里，不能「下载」 */
    if (refs.shmDownload) refs.shmDownload.hidden = !canDownload() || !!t.radio || isMusic || !!t.xmly || !!t.yting;
    /* 喜马拉雅播放页（XMPlus 版式）：标题 / 专辑 / 主播 / 封面 */
    if (isXmlyTrack) paintXp(t);
    /* 音乐播放页（在线 / 本地）：模式标签、标签行、操作行、来源说明与列表面板 */
    mpOnTrackPaint(t, mpMusic);
    const dur = paintTrackTime(t);
    /* 这一集从来没有时长（没播过、列表页也没探过）：单独补探一次，
       否则底栏总时长会一直停在 0:00。广播自带时长/直播无时长、在线音乐自带时长，别去资源库探 */
    if (!(dur > 0) && !t.radio && !isMusic && !t.xmly && !t.yting) probeBarDuration(t);
    applyPlayingState();
    renderNav();
  }

  /* 专辑卡第三行：分类 + 曲目数，两枚小胶囊（没归过类就用目录名解析出的标签兜底） */
  function albumCardMeta(a, music) {
    const cats = L.cats().filter(function (c) { return (a.cats || []).indexOf(c.id) >= 0; })
      .map(function (c) { return c.name; });
    const tags = (a.tags && a.tags.length) ? a.tags : [];
    const kind = cats.length ? cats.join(' / ') : (tags.length ? tags.join(' / ') : albumType(a, music));
    const count = a.count ? (a.videoCount === a.count ? a.count + ' 视频' : a.count + (music ? ' 首' : ' 集')) : '';
    const pills = [];
    if (kind) pills.push('<span class="ac-pill">' + esc(kind) + '</span>');
    if (count) pills.push('<span class="ac-pill">' + esc(count) + '</span>');
    return { html: pills.join(''), text: [kind, count].filter(Boolean).join(' · ') };
  }

  /* 移动端底部专辑卡：封面 + 专辑名（最多两行）+ 分类/集数胶囊 + 专辑收藏态，整卡可点进详情 */
  function paintAlbumCard(a, t, fav) {
    const card = refs.shAlbumCard;
    if (!card) return;
    card.hidden = !a;
    if (!a) return;
    paintCover(refs.shAlbumCover, a, t);
    refs.shAlbumTitle.textContent = a.title || '';
    refs.shAlbumTitle.title = a.title || '';
    const meta = albumCardMeta(a, isMusicLib(FM.fs.activeId));
    refs.shAlbumSub.innerHTML = meta.html;
    refs.shAlbumSub.title = meta.text;
    if (refs.shAlbumFav) {
      refs.shAlbumFav.classList.toggle('on', !!fav);
      refs.shAlbumFav.innerHTML = icon(fav ? 'heart-fill' : 'heart');
      refs.shAlbumFav.title = fav ? '已收藏，点击取消' : '收藏专辑';
    }
  }

  /* 沉浸式渐变封面：有封面就整幅铺顶（再向下渐隐），没有用专辑配色兜底。
     广播用台标图当封面（移动端播放页顶部那张大图） */
  function paintSheetArt(album, track) {
    const el = refs.sheetArt;
    if (!el) return;
    const radio = !!(track && track.radio);
    const direct = !!(track && (track.radio || track.music || track.xmly || track.yting));
    let seed = album && album.seed != null ? album.seed : 0;
    if (!album && direct) {
      /* 用台名/歌名散列一个种子，不同电台/歌曲的兜底渐变不重样 */
      const s = String(track.title || '');
      for (let i = 0; i < s.length; i++) seed = (seed * 31 + s.charCodeAt(i)) % 360;
    }
    const c = U.coverColors(seed);
    const bgGrad = 'linear-gradient(160deg,' + c[0] + ',' + c[1] + ')';
    el.style.backgroundImage = bgGrad;
    /* 与播放页封面同尺寸，浏览器 / 安卓 Covers 缓存可直接复用同一份图 */
    const cover = (album && album.cover) || (direct ? (track.music ? FM.online.picFor(track.image || '', '500y500') : track.image) : '') || '';
    /* 音乐播放页整页滑动：当前页自带模糊背景（邻页在快照里内联）；根节点 #sheetArt 继续做歌词页 / 兜底背景 */
    const art = refs.mpArt;
    if (art) {
      if (track && mpIsMusicTrack(track)) {
        art.style.backgroundImage = cover
          ? 'url("' + String(cover).replace(/["\\\n\r]/g, '') + '"), ' + bgGrad
          : bgGrad;
      } else {
        art.style.backgroundImage = '';
      }
    }
    const img = refs.sheetArtImg;
    if (!img) return;
    if (cover) {
      img.onerror = function () { img.style.display = 'none'; };
      if (img.getAttribute('src') !== cover) img.src = cover;
      img.style.display = 'block';
    } else {
      img.onerror = null;
      img.removeAttribute('src');
      img.style.display = 'none';
    }
  }

  /* ── 喜马拉雅播放页（XMPlus 版式，仅 #sheet.is-xmly 可见）──
     标题 / 专辑（点开专辑详情）/ 主播（头像 + 名称）/ 封面。
     主播头像与昵称从专辑详情里取（与专辑页同一份缓存，不额外打接口）；
     切集时用序号兜住晚到的响应，避免把上一集的头像画到新一集上。 */
  let xpAnchorSeq = 0;
  let xpAnchorFor = '';
  let xpAnchorUid = '';
  /* 标题最多两行；被截断时点标题弹出完整标题卡片（不挤动封面 / 控制区），
     短标题不截断则不响应点击，避免无意义地弹窗 */
  let xpTitleRaf = 0;
  function xpTitleIsCut() {
    const el = refs.xpTitle;
    if (!el) return false;
    return el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
  }
  function xpCloseTitlePop() {
    if (!refs.xpTitlePop || refs.xpTitlePop.hidden) return;
    const focusInside = refs.xpTitlePop.contains(document.activeElement);
    refs.xpTitlePop.hidden = true;
    const main = refs.xpRoot && refs.xpRoot.querySelector('.xp-main');
    if (main) main.inert = false;
    if (focusInside && refs.xpTitle) {
      try { refs.xpTitle.focus({ preventScroll: true }); } catch (e) {}
    }
  }
  function xpSyncTitleState() {
    xpTitleRaf = 0;
    const el = refs.xpTitle;
    if (!el) return;
    const cut = xpTitleIsCut();
    el.classList.toggle('is-cut', cut);
    if (cut) {
      el.setAttribute('role', 'button');
      el.setAttribute('tabindex', '0');
    } else {
      el.removeAttribute('role');
      el.removeAttribute('tabindex');
      xpCloseTitlePop();
    }
  }
  function xpScheduleTitleSync() {
    if (xpTitleRaf) return;
    xpTitleRaf = requestAnimationFrame(xpSyncTitleState);
  }
  function xpOpenTitlePop() {
    const el = refs.xpTitle;
    if (!el || !refs.xpTitlePop || !refs.xpTitleFull || !xpTitleIsCut()) return;
    const t = P.current;
    refs.xpTitleFull.textContent = (t && t.title) || el.textContent || '';
    refs.xpTitlePop.hidden = false;
    const main = refs.xpRoot && refs.xpRoot.querySelector('.xp-main');
    if (main) main.inert = true;
    const card = refs.xpTitlePop.querySelector('.xp-titlepop-card');
    if (card) {
      card.setAttribute('tabindex', '-1');
      try { card.focus({ preventScroll: true }); } catch (e) {}
    }
  }
  function xpSetAnchor(anchor, artist) {
    const a = anchor || {};
    const name = a.nickname || artist || '';
    if (refs.xpAnchorName) refs.xpAnchorName.textContent = name || '喜马拉雅主播';
    xpAnchorUid = String(a.uid || '');
    if (refs.xpAnchor) {
      const ok = !!xpAnchorUid;
      refs.xpAnchor.disabled = !ok;
      refs.xpAnchor.title = ok ? '查看主播详情' : '';
      refs.xpAnchor.setAttribute('aria-label', ok ? '查看主播详情' : '主播');
    }
    if (refs.xpAvaImg) {
      const url = String(a.avatar || '');
      const fb = 'assets/xmly/avatar-default.svg';
      refs.xpAvaImg.onerror = function () { refs.xpAvaImg.onerror = null; if (refs.xpAvaImg.getAttribute('src') !== fb) refs.xpAvaImg.setAttribute('src', fb); };
      refs.xpAvaImg.src = url || fb;
    }
  }
  function xpLookupAnchor(t) {
    const aid = t && t.albumId ? String(t.albumId) : '';
    const key = aid || String(t.id || '');
    if (xpAnchorFor === key) return;
    xpAnchorFor = key;
    const seq = ++xpAnchorSeq;
    xpSetAnchor(null, t.artist || '');
    if (!aid || !FM.xmly || typeof FM.xmly.album !== 'function') return;
    const yt = !!t.yting;
    Promise.resolve(FM.xmly.album(aid, { source: yt ? 'yting' : 'xmly' })).then(function (a) {
      if (seq !== xpAnchorSeq) return;
      const cur = P.current;
      if (!cur || !(cur.xmly || cur.yting) || (cur.albumId ? String(cur.albumId) : String(cur.id || '')) !== key) return;
      xpSetAnchor((a && a.anchor) || null, cur.artist || (a && a.artist) || '');
    }, function () { /* 取不到就保留主播名 / 兜底头像；下次重画时再试 */ if (seq === xpAnchorSeq) xpAnchorFor = ''; });
  }
  function paintXp(t) {
    if (!t || !refs.xpRoot) return;
    xpCloseTitlePop();
    if (refs.xpTitleFull) refs.xpTitleFull.textContent = '';
    if (refs.xpTitle) {
      refs.xpTitle.textContent = t.title || '—';
      refs.xpTitle.title = t.title || '';
      refs.xpTitle.classList.remove('is-cut');
    }
    const alb = String(t.album || '').trim();
    const albumTxt = alb || '喜马拉雅有声书';
    if (refs.xpAlbumText) refs.xpAlbumText.textContent = albumTxt;
    if (refs.xpAlbum) {
      const canOpen = !!t.albumId;
      refs.xpAlbum.title = canOpen ? (albumTxt + ' · 查看专辑详情') : albumTxt;
      refs.xpAlbum.setAttribute('aria-label', canOpen ? ('查看专辑详情：' + albumTxt) : albumTxt);
      refs.xpAlbum.disabled = !canOpen;
      refs.xpAlbum.hidden = !canOpen && !alb;
    }
    xpScheduleTitleSync();
    xpLookupAnchor(t);
    /* 封面：有图贴图，没图用标题散列出的底色 + 首字（与专辑卡兜底同一套配色） */
    const cover = String(t.image || t.pic || t.cover || '');
    let seed = 0;
    const s = String(t.title || '');
    for (let i = 0; i < s.length; i++) seed = (seed * 31 + s.charCodeAt(i)) % 360;
    const c = U.coverColors(seed);
    if (refs.xpCov) {
      refs.xpCov.style.setProperty('--c1', c[0]);
      refs.xpCov.style.setProperty('--c2', c[1]);
      refs.xpCov.classList.toggle('has-photo', !!cover);
    }
    if (refs.xpCovChar) refs.xpCovChar.textContent = U.initials(t.title || '声');
    const img = refs.xpCovImg;
    if (img) {
      if (cover) {
        img.hidden = false;
        img.onerror = function () { img.hidden = true; img.removeAttribute('src'); if (refs.xpCov) refs.xpCov.classList.remove('has-photo'); };
        if (img.getAttribute('src') !== cover) img.src = cover;
      } else {
        img.hidden = true;
        img.onerror = null;
        img.removeAttribute('src');
      }
    }
  }
  /* 打开专辑详情：先收起播放页再跳，否则详情页被播放页盖着（喜马拉雅专辑路由） */
  function openXpAlbum() {
    const t = P.current;
    if (!t || !(t.xmly || t.yting) || !t.albumId) return;
    closeSheet();
    go((t.yting ? '#/audiobook/online/yting/album/' : '#/audiobook/online/album/') + encodeURIComponent(String(t.albumId)));
  }
  /* 打开主播详情：同样先收起播放页 */
  function openXpAnchor() {
    if (!xpAnchorUid) return;
    closeSheet();
    go('#/audiobook/online/anchor/' + encodeURIComponent(xpAnchorUid));
  }

  function paintTime(cur, dur) {
    if (scrubbing) return;
    /* 电台播放页的进度条：直播按节目时段推算，回听按真实播放位置 */
    if (RP) RP.syncTime(cur, dur);
    /* 直播没有总时长：时间位统一显示「直播中」，别出现 0:15/0:00 这种怪读数。
       电台第二行已经是节目时段（由 paintTrack 写入），不要在这里改成节目名或覆盖时段 */
    if (P.current && P.current.live) {
      refs.pbCur.textContent = '';
      refs.pbDur.textContent = '';
      if (!P.current.radio) refs.pbTime.textContent = '直播中';
      refs.shCur.textContent = '';
      refs.shDur.textContent = '';
      refs.vCur.textContent = '';
      refs.vDur.textContent = '';
      refs.pbScrub.style.setProperty('--p', '0%');
      refs.pbProgress.style.setProperty('--p', '0%');
      refs.shScrub.style.setProperty('--p', '0%');
      refs.vScrub.style.setProperty('--p', '0%');
      if (refs.xpScrub) refs.xpScrub.style.setProperty('--p', '0%');
      if (refs.xpCur) refs.xpCur.textContent = '';
      if (refs.xpDur) refs.xpDur.textContent = '';
      if (refs.mpLrcCur) refs.mpLrcCur.textContent = '';
      if (refs.mpLrcDur) refs.mpLrcDur.textContent = '';
      if (refs.mpLrcScrub) refs.mpLrcScrub.style.setProperty('--p', '0%');
      paintBuffer();
      return;
    }
    refs.pbCur.textContent = fmtT(cur);
    refs.pbDur.textContent = fmtT(dur);
    /* 手机端播放条第二行时间：电台有节目时段时保留时段，没有时补上回放进度；
       点播（音乐 / 有声书 / 影视）显示当前/总时长，统一跟在副标题后面 */
    if (!P.current || !P.current.radio || refs.pbTime.hidden) {
      refs.pbTime.textContent = fmtT(cur) + '/' + fmtT(dur);
      refs.pbTime.hidden = false;
    }
    refs.shCur.textContent = fmtT(cur);
    refs.shDur.textContent = fmtT(dur);
    refs.vCur.textContent = fmtT(cur);
    refs.vDur.textContent = fmtT(dur);
    const pct = dur > 0 ? (cur / dur * 100) : 0;
    refs.pbScrub.style.setProperty('--p', pct + '%');
    refs.pbProgress.style.setProperty('--p', pct + '%');
    refs.shScrub.style.setProperty('--p', pct + '%');
    refs.vScrub.style.setProperty('--p', pct + '%');
    if (refs.xpCur) refs.xpCur.textContent = fmtT(cur);
    if (refs.xpDur) refs.xpDur.textContent = fmtT(dur);
    if (refs.xpScrub) refs.xpScrub.style.setProperty('--p', pct + '%');
    if (refs.mpLrcCur) refs.mpLrcCur.textContent = fmtT(cur);
    if (refs.mpLrcDur) refs.mpLrcDur.textContent = fmtT(dur);
    if (refs.mpLrcScrub) refs.mpLrcScrub.style.setProperty('--p', pct + '%');
    paintBuffer();
  }

  /* 取直链 / 等首包时的加载过渡：250ms 后才亮，快速加载不闪一下。
     这段等待在网盘库最明显（换链 + 302 + CDN 首包），之前界面完全没有反馈。 */
  let loadTimer = 0;
  function paintLoading(on) {
    if (RP) RP.syncLoading(on);
    if (loadTimer) { clearTimeout(loadTimer); loadTimer = 0; }
    if (on) {
      loadTimer = setTimeout(function () {
        loadTimer = 0;
        refs.sheet.classList.add('is-loading');
        refs.btnPlay.classList.add('is-loading');
        refs.shPlay.classList.add('is-loading');
        if (refs.xpPlay) refs.xpPlay.classList.add('is-loading');
        refs.vPlay.classList.add('is-loading');
        refs.vBigPlay.classList.add('is-loading');
        if (P.kind === 'video') refs.vLoading.hidden = false;
      }, 250);
      return;
    }
    refs.sheet.classList.remove('is-loading');
    refs.btnPlay.classList.remove('is-loading');
    refs.shPlay.classList.remove('is-loading');
    if (refs.xpPlay) refs.xpPlay.classList.remove('is-loading');
    refs.vPlay.classList.remove('is-loading');
    refs.vBigPlay.classList.remove('is-loading');
    /* 不判 kind：切集瞬间 P.kind 可能还是旧值，残留的转圈层会盖在新画面上 */
    refs.vLoading.hidden = !!P.playing || !P.media.src;
  }

  function paintState(playing) {
    const ic = icon(playing ? 'pause' : 'play');
    const isVideo = P.kind === 'video';
    refs.btnPlay.innerHTML = ic;
    refs.shPlay.innerHTML = ic;
    refs.shPlay.classList.toggle('is-playing', playing);
    if (refs.xpPlay) refs.xpPlay.innerHTML = ic;
    if (refs.mpLrcPlay) refs.mpLrcPlay.innerHTML = ic;
    refs.vPlay.innerHTML = ic;
    refs.vBigPlay.innerHTML = ic;
    refs.sheet.classList.toggle('playing', playing);
    refs.pbCover.classList.toggle('spin', playing);
    refs.vStage.classList.toggle('is-paused', !playing);
    applyPlayingState();

    /* 只要音频上下文建过就得保持 running，否则视频声音会走静音图；
       有声书播放页（本地 / 喜马拉雅）不接频谱，别把音频绕进 WebAudio */
    const vizOn = sheetAllowsViz();
    if (playing && vizOn) { FM.viz.attach(); FM.viz.resume(); }
    if (playing && !isVideo && vizOn && refs.sheet.classList.contains('open')) FM.viz.start();
    else FM.viz.stop();

    if (isVideo) {
      wakeUi();
      refs.vLoading.hidden = playing || !P.media.src;
    }
    if (RP) RP.syncState(playing);
  }

  function paintRate(r) {
    const txt = (Math.round(r * 100) / 100) + 'x';
    refs.btnRate.textContent = txt;
    refs.vRate.textContent = txt;
    const b = refs.shRate.querySelector('b');
    if (b) b.textContent = txt;
    if (refs.shmRate) {
      refs.shmRate.textContent = txt;
      refs.shmRate.classList.toggle('on', r !== 1);
    }
    if (refs.xpRate) {
      refs.xpRate.classList.toggle('on', r !== 1);
      refs.xpRate.title = '倍速 ' + fmtRate(r);
    }
    refs.btnRate.classList.toggle('on', r !== 1);
    refs.vRate.classList.toggle('on', r !== 1);
  }

  function paintVolume(v, muted) {
    const n = Math.round((muted ? 0 : v) * 100);
    const ic = icon(muted || v === 0 ? 'mute' : 'volume');
    refs.volScrub.style.setProperty('--p', n + '%');
    refs.vVolScrub.style.setProperty('--p', n + '%');
    if (refs.volNum) refs.volNum.textContent = n;
    if (refs.vVolNum) refs.vVolNum.textContent = n;
    refs.btnVol.innerHTML = ic;
    refs.vVol.innerHTML = ic;
    if (RP) RP.syncVolume(v, muted);
  }

  function paintLoop(l) {
    /* 喜马拉雅播放页底部五项只有两三个字的宽度：用短标签，具体模式看 toast / title */
    const XP_LOOP_TEXT = { all: '循环', one: '单集', shuffle: '随机', off: '顺序' };
    refs.btnLoop.innerHTML = icon(P.loopIcon);
    refs.btnLoop.classList.toggle('on', l !== 'all');
    refs.shLoop.innerHTML = icon(P.loopIcon) + '<span>' + P.loopLabel + '</span>';
    if (refs.shmLoop) {
      refs.shmLoop.innerHTML = icon(P.loopIcon);
      refs.shmLoop.classList.toggle('on', l !== 'all');
      refs.shmLoop.title = '播放模式：' + P.loopLabel;
    }
    if (refs.mpLoop) {
      refs.mpLoop.innerHTML = icon(P.loopIcon);
      refs.mpLoop.classList.toggle('on', l !== 'all');
      refs.mpLoop.title = '播放模式：' + P.loopLabel;
      refs.mpLoop.setAttribute('aria-label', '播放模式：' + P.loopLabel);
    }
    if (refs.xpLoop) {
      refs.xpLoop.innerHTML = icon(P.loopIcon) + '<em>' + (XP_LOOP_TEXT[l] || '顺序') + '</em>';
      refs.xpLoop.classList.toggle('on', l !== 'all');
      refs.xpLoop.title = '播放模式：' + P.loopLabel;
      refs.xpLoop.setAttribute('aria-label', '播放模式：' + P.loopLabel);
    }
    if (RP) RP.syncLoop(l);
  }

  function paintSleep(left, mode) {
    if (RP) RP.syncSleep(left || 0, mode || 0);
    const label = refs.shSleep.querySelector('span');
    const mBtn = refs.shmSleep;
    const xBtn = refs.xpSleep;
    if (!mode) {
      refs.shSleep.classList.remove('on');
      if (label) label.textContent = '定时关闭';
      if (mBtn) { mBtn.classList.remove('on'); mBtn.title = '定时关闭'; }
      if (xBtn) { xBtn.classList.remove('on'); xBtn.title = '定时关闭'; }
      return;
    }
    refs.shSleep.classList.add('on');
    const min = Math.max(1, Math.ceil((left || 0) / 60000));
    const txt = mode === 'chapter' ? '本集播完暂停' : min + ' 分钟后关闭';
    if (mBtn) { mBtn.classList.add('on'); mBtn.title = txt; }
    if (xBtn) { xBtn.classList.add('on'); xBtn.title = txt; }
    if (label) label.textContent = txt;
  }

  /* ── 音乐播放页（在线音乐 / 本地音乐）──────────────────────────────
     只在 #sheet.is-music 下生效：模式由当前曲目决定（在线曲目 → 在线音乐，
     音乐来源库里的本地音频 → 本地音乐）。切模式时把当前队列存进 mpSaved[旧模式]，
     再把目标模式上次的队列换回播放器（暂停态、不预载音频）。播放队列仍以
     FM.player 为准，面板只做展示、搜索筛选与增删。 */
  const MP_LIB_RENDER_CAP = 300;
  let mpPanelOpen = false;
  let mpTab = 'queue';
  let mpQ = '';
  let mpFilter = 'all';
  let mpLibView = [];          // 当前曲库列表（行上的 data-mp-play 指向这里）
  let mpLibItems = [];         // 在线搜索结果（已 buildTrack）
  let mpLibLoading = false;
  let mpLibError = '';
  let mpLibSeq = 0;
  let mpOnlineQ = '';
  let mpOnlineTimer = 0;
  let mpHomeWait = false;
  let mpSaved = null;          // { online:{list,index,curId}, local:{...} }，落在 mp.queues
  let mpSaveTimer = 0;
  let mpLastMode = '';
  let mpLrcMid = '';           // 当前已加载歌词的曲目 id（在线 mid）
  let mpLrcLines = [];         // [[秒, 文本], ...]
  let mpLrcIdx = -1;           // 当前高亮行
  let mpLrcSeq = 0;
  let mpLrcOpen = false;       // 全屏歌词页是否展开（#sheet.mp-lrc-open）
  let mpLrcState = '';         // '' 已就绪 / 'loading' 加载中 / 'empty' 暂无歌词
  let mpLrcNotice = '';        // 暂无歌词时的补充说明
  let mpLrcPure = false;       // 在线取词成功但无歌词（纯音乐）：歌词区显示「纯音乐，请欣赏」
  /* 歌词页显示偏好：字体 / 模糊 / 字号 / 对齐（存 FM.store 的 mp.lrcPrefs） */
  let mpLrcPrefs = { font: 'default', blur: true, size: 1, align: 'left' };
  let mpLrcPrefsKey = '';      // 上次落到 #mpLrcView 的偏好指纹（值没变就不重复写属性）
  let mpLrcSetModal = null;    // 歌词设置抽屉（openModal 返回句柄）
  let mpLrcRaf = 0;            // 歌词页自动滚动的 rAF 句柄
  let mpLrcLineEls = null;     // 歌词行节点缓存（O(1) 更新高亮 / 远行）
  let mpLrcLastIdx = -2;       // 上一次画进 DOM 的高亮下标
  let mpLrcPendingScroll = false;

  function mpQualityInfo() {
    const key = (FM.online && FM.online.quality) ? FM.online.quality() : 'exhigh';
    const list = (FM.online && FM.online.QUALITIES) || [];
    for (let i = 0; i < list.length; i++) if (list[i].key === key) return list[i];
    return { key: 'exhigh', label: '极高', sub: '320k' };
  }
  /* 本地音频格式标签：无损格式补上「无损」，其余原样显示扩展名 */
  function mpExtLabel(ext) {
    const up = String(ext || '').toUpperCase();
    if (!up) return '';
    return /^(flac|wav|ape|alac|aiff?|dsf|dff)$/i.test(up) ? up + ' 无损' : up;
  }

  /* 哪些曲目算「音乐播放页」：在线音乐（t.music）或音乐来源库里的本地音频 */
  function mpIsMusicTrack(t) {
    if (!t || t.radio) return false;
    if (t.music) return true;
    if (t.kind !== 'audio' || !t.albumId) return false;
    return isMusicLib(FM.fs.activeId) && !!L.album(t.albumId);
  }
  function mpModeOf(t) { return (t && t.music) ? 'online' : 'local'; }
  function mpCurMode() {
    const t = P.current;
    if (t && mpIsMusicTrack(t)) { mpLastMode = mpModeOf(t); return mpLastMode; }
    if (mpLastMode) return mpLastMode;
    return FM.channelNav.musicModeOfTab(onlineState.navTab);
  }
  function mpOverlayLayout() {
    try { return !window.matchMedia('(min-width: 1024px)').matches; } catch (e) { return window.innerWidth < 1024; }
  }

  /* ── 每种模式的队列记忆 ── */
  function mpSlimTrack(t) {
    if (!t) return null;
    if (!t.music) return String(t.id || '');
    return {
      id: t.id, mid: t.mid, kind: 'audio', music: true, source: t.source || 'netease',
      title: t.title || '', sub: t.sub || '', album: t.album || '',
      image: t.image || t.pic || '', pic: t.pic || t.image || '',
      duration: Number(t.duration) || 0, fee: Number(t.fee) || 0, trial: !!t.trial,
      level: t.level || '', br: t.br || 0, ext: 'm4a', albumId: '', rel: '', order: 0,
      directUrl: t.directUrl || '', urls: t.urls || (t.directUrl ? [t.directUrl] : []),
      urlAt: t.urlAt || 0
    };
  }
  function mpWriteSavedNow() {
    const out = {};
    ['online', 'local'].forEach(function (k) {
      const s = mpSaved && mpSaved[k];
      if (s && s.list && s.list.length) out[k] = { index: s.index || 0, curId: s.curId || '', list: s.list.slice(0, 300) };
    });
    try { FM.store.write('mp.queues', out); FM.store.touch('mp.queues'); } catch (e) {}
  }
  function mpLoadSavedQueues() {
    mpSaved = { online: null, local: null };
    let v = null;
    try { v = FM.store.read('mp.queues', null); } catch (e) {}
    if (!v || typeof v !== 'object') return;
    ['online', 'local'].forEach(function (k) {
      const s = v[k];
      if (!s || !Array.isArray(s.list) || !s.list.length) return;
      mpSaved[k] = { list: s.list.slice(0, 300), index: Math.max(0, Number(s.index) || 0), curId: String(s.curId || '') };
    });
  }
  function mpSyncSaved() {
    const t = P.current;
    if (!t || !mpIsMusicTrack(t) || !P.queue.length) return;
    if (!mpSaved) mpSaved = { online: null, local: null };
    const mode = mpModeOf(t);
    mpSaved[mode] = {
      list: P.queue.map(mpSlimTrack).filter(Boolean),
      index: Math.max(0, Math.min(P.queue.length - 1, Number(P.index) || 0)),
      curId: String(t.id || '')
    };
    if (mpSaveTimer) clearTimeout(mpSaveTimer);
    mpSaveTimer = setTimeout(function () { mpSaveTimer = 0; mpWriteSavedNow(); }, 300);
  }
  function mpRestoreSaved(mode) {
    const s = mpSaved && mpSaved[mode];
    if (!s || !Array.isArray(s.list) || !s.list.length) return { list: [], index: 0 };
    const list = [];
    s.list.forEach(function (x) {
      if (typeof x === 'string') {
        const lt = L.track(x);
        if (lt && lt.kind === 'audio') list.push(lt);
        return;
      }
      if (x && x.music && x.mid) list.push(mpSlimTrack(x));
    });
    let idx = -1;
    if (s.curId) idx = list.findIndex(function (t) { return String(t.id) === s.curId; });
    if (idx < 0) idx = Math.max(0, Math.min(list.length - 1, Number(s.index) || 0));
    return { list: list, index: list.length ? idx : 0 };
  }

  /* ── 曲库来源 ── */
  function mpLocalBrowse() { return kindBrowse('music'); }
  function mpLocalTracks(B) {
    const model = B && B.model;
    if (!model || !model.tracks) return [];
    const showHidden = !!state.showHidden;
    const hidden = new Set();
    if (!showHidden && model.allAlbums) {
      const vis = new Set();
      model.allAlbums({ showHidden: false }).forEach(function (a) { vis.add(a.id); });
      model.allAlbums({ showHidden: true }).forEach(function (a) { if (!vis.has(a.id)) hidden.add(a.id); });
    }
    return model.tracks().filter(function (t) {
      if (!t || t.kind !== 'audio' || !t.title) return false;
      if (hidden.has(t.albumId)) return false;
      return true;
    });
  }
  function mpOnlineHomeTracks() {
    const H = onlineState.home;
    if (!H) return [];
    const out = [];
    const seen = new Set();
    ['hotSongs', 'newsong'].forEach(function (k) {
      (Array.isArray(H[k]) ? H[k] : []).forEach(function (it) {
        const id = String((it && it.id) || '');
        if (!id || seen.has(id)) return;
        seen.add(id);
        const t = FM.online.buildTrack(it);
        if (t.mid) out.push(t);
      });
    });
    return out;
  }
  function mpEnsureHome() {
    if (onlineState.home || mpHomeWait) return;
    /* 音乐频道正在拉首页时等它拉完，别重复发一次 */
    if (onlineState.homeLoading) {
      mpHomeWait = true;
      setTimeout(function () {
        mpHomeWait = false;
        if (!onlineState.home) { mpEnsureHome(); return; }
        mpRenderPanelIfMusic('online');
      }, 400);
      return;
    }
    mpHomeWait = true;
    mpLibError = '';
    FM.online.home().then(function (H) {
      onlineState.home = H || { newsong: [], hotSongs: [], playlists: [], dailySongs: [], failed: [] };
      onlineState.homeAt = Date.now();
      mpHomeWait = false;
      mpRenderPanelIfMusic('online');
    }).catch(function (e) {
      mpHomeWait = false;
      mpLibError = (e && e.message) || '网络异常';
      mpRenderPanelIfMusic('online');
    });
  }
  function mpDoOnlineSearch(q) {
    if (mpOnlineTimer) { clearTimeout(mpOnlineTimer); mpOnlineTimer = 0; }
    const kw = String(q || '').trim();
    const seq = ++mpLibSeq;
    mpOnlineQ = kw;
    if (!kw) {
      mpLibLoading = false; mpLibError = ''; mpLibItems = [];
      mpRenderPanelIfMusic('online');
      return;
    }
    mpLibLoading = true; mpLibError = '';
    mpRenderPanelIfMusic('online');
    FM.online.search(kw, { page: 1, limit: 50 }).then(function (r) {
      if (seq !== mpLibSeq) return;
      const items = (r && Array.isArray(r.items)) ? r.items : [];
      mpLibItems = items.map(function (it) { return FM.online.buildTrack(it); }).filter(function (t) { return t.mid; });
      mpLibLoading = false;
      mpRenderPanelIfMusic('online');
    }).catch(function (e) {
      if (seq !== mpLibSeq) return;
      mpLibLoading = false;
      mpLibError = (e && e.message) || '网络异常';
      mpLibItems = [];
      mpRenderPanelIfMusic('online');
    });
  }
  function mpRenderPanelIfMusic(mode) {
    if (!refs.sheet || !refs.sheet.classList.contains('is-music')) return;
    if (mode && mpCurMode() !== mode) return;
    mpRenderPanel();
  }

  /* ── 舞台绘制 ── */
  function mpPaintLike(t) {
    /* 发现页复用同一个 #sheet 浮层（歌词页 / 收藏按钮）：真实播放页重绘时同步幽灵页收藏态 */
    if (onlineDiscoverPlayerActive()) dvPaintLike();
    const btns = [refs.mpLike, refs.mpLrcLike].filter(Boolean);
    if (!btns.length) return;
    if (!t || !mpIsMusicTrack(t)) { btns.forEach(function (b) { b.classList.remove('liked'); }); return; }
    let on;
    if (t.music) on = !!(t.mid && FM.online.isLiked(t.mid));
    else { const fresh = L.track(t.id) || t; on = !!fresh.fav; }
    btns.forEach(function (btn) {
      btn.classList.toggle('liked', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.title = on ? '取消收藏' : '收藏';
      btn.setAttribute('aria-label', btn.title);
      btn.innerHTML = icon(on ? 'heart-fill' : 'heart');
    });
  }
  function mpPaintTags(t) {
    const el = refs.mpTags;
    if (!el) return;
    if (!t || !mpIsMusicTrack(t)) { el.innerHTML = ''; return; }
    const tags = [];
    if (t.music) {
      if (Number(t.fee) === 1) tags.push({ text: 'VIP', cls: ' is-vip' });
      if (t.trial) tags.push({ text: '试听', cls: ' is-vip' });
      tags.push({ text: mpQualityInfo().label, cls: '' });
    } else {
      tags.push({ text: '本地', cls: '' });
      const ext = mpExtLabel(t.ext);
      if (ext) tags.push({ text: ext, cls: '' });
      const fresh = L.track(t.id) || t;
      if (fresh.fav) tags.push({ text: '已收藏', cls: '' });
    }
    el.innerHTML = tags.map(function (x) { return '<span class="mp-tag' + x.cls + '">' + esc(x.text) + '</span>'; }).join('');
  }
  function mpPaintCredit(t) {
    const el = refs.mpCredit;
    if (!el) return;
    let txt = '';
    if (t && mpIsMusicTrack(t)) {
      if (t.music) txt = t.album ? ('专辑：' + t.album) : '来源：网易云音乐';
      else {
        const a = t.albumId ? (L.album(t.albumId) || null) : null;
        const alb = a && a.title ? a.title : '';
        txt = alb ? ('专辑：' + alb) : ('文件：' + (t.name || t.rel || t.title || ''));
      }
    }
    el.textContent = txt;
    mpSyncLyricPreview();
  }
  /* ── 歌词：在线曲目按 mid 拉 LRC，播放页预览当前行 + 下一行，点开全屏歌词页 ── */
  /* 播放页歌词区：有歌词时显示双行预览；无歌词时用专辑信息行兜底 */
  function mpSyncLyricPreview() {
    const t = P.current;
    const music = !!(t && mpIsMusicTrack(t));
    const hasLrc = music && mpLrcState === '' && mpLrcLines.length > 0;
    if (refs.mpLyric) refs.mpLyric.hidden = !hasLrc;
    if (refs.mpCredit) {
      const credit = refs.mpCredit.textContent || '';
      refs.mpCredit.hidden = !(music && !hasLrc && !!credit);
    }
  }
  function mpSyncLyricPreviewText() {
    if (!refs.mpLyric || !mpLrcLines.length) return;
    /* 首句时间戳之前不提前显示首句：当前行留空，下一行给首句 */
    const cur = mpLrcIdx >= 0 ? (mpLrcLines[mpLrcIdx][1] || '') : '';
    const next = mpLrcIdx >= 0
      ? (mpLrcLines[mpLrcIdx + 1] ? (mpLrcLines[mpLrcIdx + 1][1] || '') : '')
      : (mpLrcLines[0] ? (mpLrcLines[0][1] || '') : '');
    if (refs.mpLyricCur) refs.mpLyricCur.textContent = cur;
    if (refs.mpLyricNext) {
      refs.mpLyricNext.textContent = next;
      refs.mpLyricNext.hidden = !next;
    }
  }
  /* 歌词页偏好：从 FM.store 读 / 写，默认 {font:'default', blur:true, size:1, align:'left'} */
  function mpLrcReadPrefs() {
    let v = null;
    try { v = FM.store.read('mp.lrcPrefs', null); } catch (e) {}
    const out = { font: 'default', blur: true, size: 1, align: 'left' };
    if (v && typeof v === 'object') {
      if (v.font === 'serif' || v.font === 'default') out.font = v.font;
      if (typeof v.blur === 'boolean') out.blur = v.blur;
      if (isFinite(Number(v.size))) out.size = Math.max(0.85, Math.min(1.3, Number(v.size)));
      if (v.align === 'left' || v.align === 'center' || v.align === 'right') out.align = v.align;
    }
    return out;
  }
  function mpLrcSavePrefs() {
    try { FM.store.write('mp.lrcPrefs', mpLrcPrefs); FM.store.touch('mp.lrcPrefs'); } catch (e) {}
  }
  /* 把偏好落到歌词页根节点（只改属性 / CSS 变量，不重绘列表）；
     值没变就不写，滑杆高频 input 时少碰 DOM 属性与本地存储 */
  function mpLrcApplyPrefs() {
    const view = refs.mpLrcView;
    if (!view) return;
    const key = mpLrcPrefs.font + '|' + (mpLrcPrefs.blur ? 'on' : 'off') + '|' + mpLrcPrefs.align + '|' + mpLrcPrefs.size.toFixed(2);
    if (key === mpLrcPrefsKey) return;
    mpLrcPrefsKey = key;
    view.setAttribute('data-lrc-font', mpLrcPrefs.font);
    view.setAttribute('data-lrc-blur', mpLrcPrefs.blur ? 'on' : 'off');
    view.setAttribute('data-lrc-align', mpLrcPrefs.align);
    view.style.setProperty('--lrc-size', String(mpLrcPrefs.size));
  }
  /* 全屏歌词页的上下留白：首末行都能滚到可视区正中 */
  function mpLrcPad() {
    const list = refs.mpLrcList;
    if (!list) return;
    const h = list.clientHeight;
    if (h > 0) list.style.setProperty('--lrc-pad', Math.max(32, Math.round(h / 2 - 24)) + 'px');
  }
  /* 全屏歌词页：重建标题 / 封面 / 歌词行 / 空态 */
  function mpRenderLrcPage() {
    const list = refs.mpLrcList;
    if (!list) return;
    const t = P.current;
    const music = !!(t && mpIsMusicTrack(t));
    if (refs.mpLrcTitle) refs.mpLrcTitle.textContent = (music && t.title) || '—';
    if (refs.mpLrcArtist) {
      let sub = '';
      if (music) {
        if (t.music) sub = t.sub || '网易云音乐';
        else { const a = t.albumId ? (L.album(t.albumId) || null) : null; sub = (a && a.title) || '本地音乐'; }
      }
      refs.mpLrcArtist.textContent = sub || '—';
    }
    if (refs.mpLrcCover) {
      const cov = refs.mpLrcCover;
      const pic = music ? mpTrackCover(t) : '';
      const a = (music && !t.music && t.albumId) ? (L.album(t.albumId) || null) : null;
      const seed = (a && a.seed != null) ? a.seed : (t ? onlineSeed(t.title || '') : 0);
      const c = U.coverColors(seed);
      cov.style.setProperty('--c1', c[0]);
      cov.style.setProperty('--c2', c[1]);
      const ch = cov.querySelector('.sc-char');
      if (ch) ch.textContent = U.initials((music && t.title) || '声');
      if (pic) {
        let img = cov.querySelector('img.cover-img');
        if (!img) { img = document.createElement('img'); img.className = 'cover-img'; img.alt = ''; cov.insertBefore(img, cov.firstChild); }
        if (img.getAttribute('src') !== pic) img.src = pic;
        cov.classList.add('has-photo');
      } else {
        const img = cov.querySelector('img.cover-img');
        if (img) img.remove();
        cov.classList.remove('has-photo');
      }
    }
    if (!music || mpLrcState !== '' || !mpLrcLines.length) {
      let html;
      if (mpLrcState !== 'loading' && mpLrcPure) {
        /* 纯音乐（无歌词）：按网易云样式显示单行提示，复用歌词行高亮样式 */
        html = '<div class="mp-lrc-line on">纯音乐，请欣赏</div>';
      } else {
        const strong = mpLrcState === 'loading' ? '正在加载歌词…' : '暂无歌词';
        const note = mpLrcState === 'loading' ? '马上就好' : (mpLrcNotice || '暂未获取到歌词');
        html = '<div class="mp-lrc-empty"><strong>' + esc(strong) + '</strong><span>' + esc(note) + '</span></div>';
      }
      list.innerHTML = html;
      mpLrcLineEls = null;
      mpLrcLastIdx = -2;
    } else {
      /* 首句之前（mpLrcIdx < 0）所有行都是远行：没有「当前行」，全行 far */
      list.innerHTML = mpLrcLines.map(function (line, i) {
        let cls = '';
        if (i === mpLrcIdx) cls = ' on';
        else {
          if (mpLrcIdx >= 0 && i < mpLrcIdx) cls += ' past';
          if (mpLrcIdx < 0 || Math.abs(i - mpLrcIdx) > 2) cls += ' far';
        }
        return '<button type="button" class="mp-lrc-line' + cls + '" data-mp-lrc-seek="' + line[0] + '">' + esc(line[1]) + '</button>';
      }).join('');
      mpLrcLineEls = list.children;
      mpLrcLastIdx = mpLrcIdx;
    }
    mpLrcApplyPrefs();
    mpLrcPad();
    mpSyncLrcPage(true);
  }
  /* 全屏歌词页：只同步高亮 / 远近行的 class 与居中滚动。
     行节点数组缓存 + 只动「旧当前行 / 新当前行」±2 范围内外的 class；
     从首句前（prev < 0）进入或跨 > 8 行（点行 seek）时整表重刷一次；
     滚动目标用 offsetTop 算（不读布局），自动滚动瞬移（不做 smooth 长动画）。 */
  function mpSyncLrcPage(scroll) {
    const list = refs.mpLrcList;
    if (!list || mpLrcState !== '' || !mpLrcLines.length) return;
    const kids = mpLrcLineEls || (mpLrcLineEls = list.children);
    const n = kids.length;
    if (!n || !kids[0] || !kids[0].hasAttribute || !kids[0].hasAttribute('data-mp-lrc-seek')) return;
    const idx = mpLrcIdx;
    if (idx !== mpLrcLastIdx) {
      const prev = mpLrcLastIdx;
      const prevValid = prev >= 0;
      const idxValid = idx >= 0;
      const full = !prevValid || !idxValid || Math.abs(idx - prev) > 8;
      const from = full ? 0 : Math.max(0, Math.min(prev, idx) - 2);
      const to = full ? n - 1 : Math.min(n - 1, Math.max(prev, idx) + 2);
      for (let i = from; i <= to; i++) {
        const el = kids[i];
        el.classList.toggle('on', i === idx);
        el.classList.toggle('past', idxValid && i < idx);
        el.classList.toggle('far', !idxValid || Math.abs(i - idx) > 2);
      }
      mpLrcLastIdx = idx;
    }
    if (!scroll || idx < 0) return;
    mpLrcPendingScroll = true;
    if (mpLrcRaf) return;
    mpLrcRaf = requestAnimationFrame(function () {
      mpLrcRaf = 0;
      if (!mpLrcPendingScroll) return;
      mpLrcPendingScroll = false;
      const cur = mpLrcLineEls && mpLrcLineEls[mpLrcIdx];
      if (!cur || !list.isConnected) return;
      const top = Math.max(0, cur.offsetTop - list.clientHeight / 2 + cur.offsetHeight / 2);
      list.scrollTop = top;
    });
  }
  function mpPaintLyric(time) {
    if (!mpLrcLines.length) return;
    const sec = Math.max(0, Number(time) || 0);
    let idx = -1;
    for (let i = 0; i < mpLrcLines.length; i++) {
      if (mpLrcLines[i][0] > sec + 0.25) break;
      idx = i;
    }
    if (idx !== mpLrcIdx) {
      mpLrcIdx = idx;
      mpSyncLyricPreviewText();
      if (mpLrcOpen) mpSyncLrcPage(true);
    }
  }
  function mpOpenLyrics() {
    const t = P.current;
    if (!t || !mpIsMusicTrack(t)) return;
    const from = document.activeElement;
    if (refs.sheet && refs.sheet.classList.contains('mp-open')) mpSetPanelOpen(false);
    mpSwipeReset(false);
    mpLrcOpen = true;
    if (refs.sheet) refs.sheet.classList.add('mp-lrc-open');
    if (refs.mpLrcPlay) refs.mpLrcPlay.innerHTML = icon(P.playing ? 'pause' : 'play');
    mpRenderLrcPage();
    /* 从封面/歌词预览进来（键盘回车）时把焦点带进歌词页，别留在被隐藏的按钮上 */
    if (refs.mpLrcBack && from && (from === refs.sheetCover || from === refs.mpLyric)) {
      try { refs.mpLrcBack.focus({ preventScroll: true }); } catch (e) {}
    }
    if (refs.mpLrcScrub) {
      const dur = (P.media && isFinite(P.media.duration)) ? P.media.duration : (Number(t.duration) || 0);
      const cur = P.media ? P.media.currentTime : 0;
      if (refs.mpLrcCur) refs.mpLrcCur.textContent = fmtT(cur);
      if (refs.mpLrcDur) refs.mpLrcDur.textContent = fmtT(dur);
      const pct = dur > 0 ? (cur / dur * 100) : 0;
      refs.mpLrcScrub.style.setProperty('--p', pct + '%');
    }
  }
  function mpCloseLyrics() {
    if (!mpLrcOpen && !(refs.sheet && refs.sheet.classList.contains('mp-lrc-open'))) return;
    mpLrcOpen = false;
    if (mpLrcSetModal) { try { mpLrcSetModal.close(); } catch (e) {} mpLrcSetModal = null; }
    if (refs.sheet) refs.sheet.classList.remove('mp-lrc-open');
    mpSyncFrameH();
    /* 焦点原本在歌词页里：收起后还给封面/歌词预览，避免停在已隐藏的节点上 */
    if (refs.mpLrcView && refs.mpLrcView.contains(document.activeElement)) {
      const back = (refs.mpLyric && !refs.mpLyric.hidden) ? refs.mpLyric : refs.sheetCover;
      if (back) { try { back.focus({ preventScroll: true }); } catch (e) {} }
    }
  }
  /* 歌词设置抽屉：字体（默认 / 衬线≈腾讯体）、歌词模糊、字号、歌词位置、复制歌词。
     挂在 #modalRoot 的底部抽屉里（与「更多」同构），不放进 .app 内，避免被底栏压住。 */
  function mpCopyLyricText() {
    const lines = mpLrcLines || [];
    if (!lines.length) { toast('暂无歌词可复制'); return; }
    const txt = lines.map(function (l) { return l[1] || ''; }).filter(Boolean).join('\n');
    const fallback = function () {
      try {
        const ta = document.createElement('textarea');
        ta.value = txt;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        toast(ok ? '歌词已复制' : '复制失败，请手动选择歌词');
      } catch (e) { toast('复制失败，请手动选择歌词'); }
    };
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(txt).then(function () { toast('歌词已复制'); }, fallback);
        return;
      }
    } catch (e) {}
    fallback();
  }
  function mpOpenLrcSettings() {
    if (mpLrcSetModal) return;
    const body = U.el('div', { class: 'mp-lrcset' });
    const fonts = [['default', '默认'], ['serif', '腾讯体']];
    body.innerHTML =
      '<div class="mp-lrcset-head"><h2 class="mp-lrcset-title" id="mpLrcSetTitle">歌词设置</h2>' +
        '<button type="button" class="mp-lrcset-close" data-lrcset-close title="关闭" aria-label="关闭">' + icon('close') + '</button></div>' +
      '<div class="mp-lrcset-fonts" role="group" aria-label="歌词字体">' +
        fonts.map(function (f) {
          return '<button type="button" class="mp-lrcset-font' + (f[0] === 'serif' ? ' is-serif' : '') +
            (mpLrcPrefs.font === f[0] ? ' on' : '') + '" data-lrc-font-opt="' + f[0] + '" aria-pressed="' + (mpLrcPrefs.font === f[0] ? 'true' : 'false') + '">' + f[1] + '</button>';
        }).join('') +
      '</div>' +
      '<div class="mp-lrcset-row"><span class="mp-lrcset-label">歌词模糊</span>' +
        '<button type="button" class="mp-lrcset-switch' + (mpLrcPrefs.blur ? ' on' : '') + '" data-lrc-blur-switch role="switch" aria-checked="' + (mpLrcPrefs.blur ? 'true' : 'false') + '" aria-label="歌词模糊"></button></div>' +
      '<div class="mp-lrcset-row mp-lrcset-size-row"><span class="mp-lrcset-label">字号</span>' +
        '<button type="button" class="mp-lrcset-size-btn" data-lrc-size-step="-0.05" aria-label="减小字号">A-</button>' +
        '<input type="range" class="mp-lrcset-range" data-lrc-size-range aria-label="字号" min="0.85" max="1.3" step="0.05" value="' + mpLrcPrefs.size.toFixed(2) + '">' +
        '<button type="button" class="mp-lrcset-size-btn" data-lrc-size-step="0.05" aria-label="增大字号">A+</button></div>' +
      '<div class="mp-lrcset-row"><span class="mp-lrcset-label">歌词位置</span>' +
        '<div class="mp-lrcset-aligns" role="group" aria-label="歌词位置">' +
          [['left', '左对齐'], ['center', '居中'], ['right', '右对齐']].map(function (it) {
            return '<button type="button" class="mp-lrcset-align' + (mpLrcPrefs.align === it[0] ? ' on' : '') + '" data-lrc-align-opt="' + it[0] + '" aria-pressed="' + (mpLrcPrefs.align === it[0] ? 'true' : 'false') + '">' + it[1] + '</button>';
          }).join('') +
        '</div></div>' +
      '<button type="button" class="mp-lrcset-copy" data-lrc-copy>复制歌词</button>';
    const m = openModal({
      head: false, body: body, cls: 'radio-sheet-modal mp-lrcset-modal',
      maskCls: 'radio-sheet-mask mp-lrcset-mask', actions: [],
      label: '歌词设置',
      onClose: function () { mpLrcSetModal = null; }
    });
    mpLrcSetModal = m;
    function paintOpts() {
      body.querySelectorAll('[data-lrc-font-opt]').forEach(function (b) {
        const on = b.getAttribute('data-lrc-font-opt') === mpLrcPrefs.font;
        b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      body.querySelectorAll('[data-lrc-blur-switch]').forEach(function (b) {
        b.classList.toggle('on', mpLrcPrefs.blur); b.setAttribute('aria-checked', mpLrcPrefs.blur ? 'true' : 'false');
      });
      body.querySelectorAll('[data-lrc-align-opt]').forEach(function (b) {
        const on = b.getAttribute('data-lrc-align-opt') === mpLrcPrefs.align;
        b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      const r = body.querySelector('[data-lrc-size-range]');
      if (r && Math.abs(Number(r.value) - mpLrcPrefs.size) > 0.001) r.value = mpLrcPrefs.size.toFixed(2);
    }
    function setSize(v) {
      const num = Number(v);
      if (!isFinite(num)) return;
      v = Math.max(0.85, Math.min(1.3, Math.round(num * 20) / 20));
      if (Math.abs(v - mpLrcPrefs.size) < 0.001) return;
      mpLrcPrefs.size = v;
      mpLrcApplyPrefs();
      mpLrcSavePrefs();
      paintOpts();
    }
    body.addEventListener('click', function (e) {
      if (e.target.closest('[data-lrcset-close]')) { m.close(); return; }
      const fb = e.target.closest('[data-lrc-font-opt]');
      if (fb) {
        const nf = fb.getAttribute('data-lrc-font-opt') === 'serif' ? 'serif' : 'default';
        if (nf !== mpLrcPrefs.font) { mpLrcPrefs.font = nf; mpLrcApplyPrefs(); mpLrcSavePrefs(); paintOpts(); }
        return;
      }
      if (e.target.closest('[data-lrc-blur-switch]')) {
        mpLrcPrefs.blur = !mpLrcPrefs.blur;
        mpLrcApplyPrefs(); mpLrcSavePrefs(); paintOpts();
        return;
      }
      const sb = e.target.closest('[data-lrc-size-step]');
      if (sb) { setSize(mpLrcPrefs.size + Number(sb.getAttribute('data-lrc-size-step'))); return; }
      const ab = e.target.closest('[data-lrc-align-opt]');
      if (ab) {
        const v = ab.getAttribute('data-lrc-align-opt');
        if ((v === 'left' || v === 'center' || v === 'right') && v !== mpLrcPrefs.align) {
          mpLrcPrefs.align = v;
          mpLrcApplyPrefs(); mpLrcSavePrefs(); paintOpts();
        }
        return;
      }
      if (e.target.closest('[data-lrc-copy]')) { mpCopyLyricText(); return; }
    });
    const range = body.querySelector('[data-lrc-size-range]');
    if (range) {
      range.addEventListener('input', function () { setSize(range.value); });
    }
    paintOpts();
  }
  function mpLoadLyric(t) {
    const btn = refs.mpLyric;
    if (!btn) return;
    const music = !!(t && mpIsMusicTrack(t));
    if (!music) {
      mpLrcMid = '';
      mpLrcSeq++;
      mpLrcLines = [];
      mpLrcIdx = -1;
      mpLrcState = '';
      mpLrcNotice = '';
      mpLrcPure = false;
      mpSyncLyricPreview();
      mpRenderLrcPage();
      return;
    }
    const mid = (t.music && t.mid) ? String(t.mid) : '';
    if (!mid) {
      mpLrcMid = '';
      mpLrcSeq++;
      mpLrcLines = [];
      mpLrcIdx = -1;
      mpLrcState = 'empty';
      mpLrcNotice = '本地音频暂未提供歌词';
      mpLrcPure = false;
      mpSyncLyricPreview();
      mpRenderLrcPage();
      return;
    }
    /* 同一首重绘（补封面、切收藏等会再调 paintTrack）：保留已加载歌词，不重置也不重复请求 */
    if (mpLrcMid === mid) return;
    mpLrcMid = mid;
    mpLrcLines = [];
    mpLrcIdx = -1;
    mpLrcState = 'loading';
    mpLrcNotice = '';
    mpLrcPure = false;
    mpSyncLyricPreview();
    mpRenderLrcPage();
    const seq = ++mpLrcSeq;
    if (!FM.online || !FM.online.lyric) {
      mpLrcState = 'empty';
      mpLrcNotice = '暂未获取到歌词';
      mpLrcPure = false;
      mpSyncLyricPreview();
      mpRenderLrcPage();
      return;
    }
    FM.online.lyric(mid).then(function (r) {
      if (seq !== mpLrcSeq) return;
      mpLrcLines = (r && Array.isArray(r.lines)) ? r.lines : [];
      mpLrcIdx = -1;
      if (!mpLrcLines.length) {
        mpLrcState = 'empty';
        mpLrcNotice = '';
        mpLrcPure = true;
        mpSyncLyricPreview();
        mpRenderLrcPage();
        return;
      }
      mpLrcState = '';
      mpLrcNotice = '';
      mpLrcPure = false;
      mpSyncLyricPreview();
      mpSyncLyricPreviewText();
      mpPaintLyric(P.media ? P.media.currentTime : 0);
      mpRenderLrcPage();
    }).catch(function () {
      if (seq !== mpLrcSeq) return;
      mpLrcLines = [];
      mpLrcMid = '';
      mpLrcState = 'empty';
      mpLrcNotice = '暂未获取到歌词';
      mpLrcPure = false;
      mpSyncLyricPreview();
      mpRenderLrcPage();
    });
  }
  function mpPaintDownload(t) {
    const btn = refs.mpDownload;
    if (!btn) return;
    if (t && t.music) { btn.hidden = true; return; }
    btn.hidden = !(t && mpIsMusicTrack(t));
    btn.innerHTML = icon('check');
    btn.classList.add('done');
    btn.title = '本地文件已在设备上，无需下载';
    btn.setAttribute('aria-label', btn.title);
  }
  function mpOnTrackPaint(t, isMusicTrack) {
    /* 只在真正换歌 / 切到非音乐时收掉歌词设置抽屉；同一首的重绘（收藏、封面、标记已听等）别打断用户调设置 */
    const nextMid = (t && isMusicTrack && t.music && t.mid) ? String(t.mid) : '';
    if (mpLrcSetModal && (!isMusicTrack || nextMid !== mpLrcMid)) { try { mpLrcSetModal.close(); } catch (e) {} mpLrcSetModal = null; }
    if (refs.sheet && !isMusicTrack) {
      refs.sheet.classList.remove('mp-open', 'mp-lrc-open');
      mpPanelOpen = false;
      mpLrcOpen = false;
    }
    if (!isMusicTrack) {
      if (refs.sheetCover) {
        refs.sheetCover.title = '';
        refs.sheetCover.removeAttribute('role');
        refs.sheetCover.removeAttribute('tabindex');
        refs.sheetCover.removeAttribute('aria-label');
      }
      if (refs.mpCredit) refs.mpCredit.hidden = true;
      if (refs.mpLyric) refs.mpLyric.hidden = true;
      if (refs.mpTags) refs.mpTags.innerHTML = '';
      mpLoadLyric(null);
      return;
    }
    mpLastMode = mpModeOf(t);
    /* 本地音乐：副标题用专辑名（库里没有歌手信息），格式等信息放在标签行 */
    if (!t.music) {
      const a = t.albumId ? (L.album(t.albumId) || null) : null;
      const sub = (a && a.title) || '本地音乐';
      if (refs.shSubText) refs.shSubText.textContent = sub;
      else if (refs.shSub) refs.shSub.textContent = sub;
    }
    /* 封面点击进歌词页（键盘也能进） */
    if (refs.sheetCover) {
      refs.sheetCover.title = '查看歌词页';
      refs.sheetCover.setAttribute('role', 'button');
      refs.sheetCover.setAttribute('tabindex', '0');
      refs.sheetCover.setAttribute('aria-label', '查看歌词页');
    }
    mpPaintTags(t);
    mpPaintCredit(t);
    mpLoadLyric(t);
    mpPaintDownload(t);
    mpPaintLike(t);
    mpRenderPanel();
  }
  function mpOnQueueChange() {
    mpSyncSaved();
    if (refs.sheet && refs.sheet.classList.contains('is-music')) mpRenderPanel();
  }

  /* ── 音乐全屏播放器 · 上下滑动切歌（整页滑动 + 固定控件浮层，复刻发现页播放器）────
     一页 = 整屏（模糊背景 + 封面 + 信息 + 收藏行 + 进度行），随 .mp-pager 整页滑动；
     顶栏按钮与底部播放控制是固定浮层。当前页 .mp-slide[data-mp-slot="cur"] 仍是
     index.html 里的真实节点；上一首 / 下一首只渲染只读快照。阈值与阻尼复用发现页
     FM.discoverPlayer，队列/循环/心动队尾判断在 js/song-swipe.js。 */
  const MP_SWIPE_MS = 300;
  const MP_SWIPE_WAIT_MS = 10000;
  let mpSwipeDrag = null;
  let mpSwipeSwitching = false;
  let mpSwipeDir = 0;
  let mpSwipeSlid = false;
  let mpSwipeAt = 0;
  let mpSwipeWaitTimer = 0;
  let mpSwipeSlideTimer = 0;
  let mpSwipeSnapTimer = 0;
  let mpSwipeStuckTimer = 0;
  let mpWinBound = false;
  let mpSwipeGhostDirty = false;
  let mpSwipeLrcDirty = false;
  /* 拖拽松手后浏览器可能还会补发一次 click（桌面鼠标必发），
     不拦掉会被「点击封面/信息区进歌词页」的委托当成轻点，切完歌顺手弹出歌词页 */
  let mpSwipeClickBlock = false;
  let mpSwipeClickTimer = 0;
  let mpWheelAcc = 0;
  let mpWheelAt = 0;
  let mpWheelLock = 0;
  const mpGhostLrc = new Map();
  function mpClearClickBlock() {
    mpSwipeClickBlock = false;
    if (mpSwipeClickTimer) { clearTimeout(mpSwipeClickTimer); mpSwipeClickTimer = 0; }
  }
  function mpBlockNextClick() {
    mpClearClickBlock();
    mpSwipeClickBlock = true;
    mpSwipeClickTimer = setTimeout(function () {
      mpSwipeClickTimer = 0;
      mpSwipeClickBlock = false;
    }, 450);
  }

  function mpSwipeReady() {
    const s = refs.sheet;
    if (!s || !s.classList.contains('open') || !s.classList.contains('is-music')) return false;
    if (s.classList.contains('mp-open') || s.classList.contains('queue-open') ||
      s.classList.contains('queue-solo') || s.classList.contains('mp-lrc-open')) return false;
    return !!(P.current && mpIsMusicTrack(P.current) && refs.mpPager);
  }
  /* 固定浮层（顶部按钮 / 底部播放控制）叠在整页之上：把二者高度写进 CSS 变量，
     页面内容只在二者之间的可视区排版；--mp-page-h 用于封面按剩余高度收缩 */
  function mpSyncFrameH() {
    const s = refs.sheet;
    if (!s || !s.classList.contains('is-music')) return;
    const top = s.querySelector('.sheet-top');
    const bot = s.querySelector('.mp-bot-fixed');
    const th = top ? (top.offsetHeight || 0) : 0;
    const bh = bot ? (bot.offsetHeight || 0) : 0;
    s.style.setProperty('--mp-top-h', th + 'px');
    s.style.setProperty('--mp-bot-h', bh + 'px');
    const inner = s.querySelector('.sheet-inner');
    const total = inner ? (inner.clientHeight || 0) : ((refs.mpFrame && refs.mpFrame.clientHeight) || 0);
    if (total > 0) s.style.setProperty('--mp-page-h', Math.max(0, total - th - bh) + 'px');
  }
  function mpSwipePlanFor() {
    const S = FM.songSwipe;
    if (!S || !P.current || !mpIsMusicTrack(P.current)) return null;
    const q = P.queue || [];
    let idx = P.index;
    if (!(q[idx] && q[idx].id === P.current.id)) {
      idx = -1;
      for (let i = 0; i < q.length; i++) if (q[i] && q[i].id === P.current.id) { idx = i; break; }
    }
    return S.plan({
      queue: q, index: idx, loop: P.loop,
      heartSession: !!P.heartSession, isMusic: mpIsMusicTrack
    });
  }
  function mpClearSwipeTimers() {
    if (mpSwipeWaitTimer) { clearTimeout(mpSwipeWaitTimer); mpSwipeWaitTimer = 0; }
    if (mpSwipeSlideTimer) { clearTimeout(mpSwipeSlideTimer); mpSwipeSlideTimer = 0; }
    if (mpSwipeSnapTimer) { clearTimeout(mpSwipeSnapTimer); mpSwipeSnapTimer = 0; }
    if (mpSwipeStuckTimer) { clearTimeout(mpSwipeStuckTimer); mpSwipeStuckTimer = 0; }
  }
  function mpClearStuck() {
    if (mpSwipeStuckTimer) { clearTimeout(mpSwipeStuckTimer); mpSwipeStuckTimer = 0; }
  }
  /* 指针丢失兜底：系统手势 / 切窗口 / 来电等导致 pointerup 收不到时，别让拖拽态卡住后续滑动 */
  function mpSwipeAbortDrag() {
    mpClearStuck();
    const st = mpSwipeDrag;
    if (!st) return;
    mpSwipeDrag = null;
    if (st.lock === 1) {
      mpSwipeSnap(220);
      mpAfterSwipeSettled();
    }
  }
  function mpSwipeSnap(ms) {
    const pager = refs.mpPager;
    if (!pager) return;
    pager.style.transition = 'transform ' + (ms || 220) + 'ms cubic-bezier(.22,.9,.24,1)';
    pager.style.transform = 'translateY(0px)';
  }
  function mpSwipeReset(removeGhosts) {
    mpClearSwipeTimers();
    const pager = refs.mpPager;
    if (mpSwipeDrag && pager) {
      try { pager.releasePointerCapture && pager.releasePointerCapture(mpSwipeDrag.id); } catch (e) {}
    }
    mpSwipeDrag = null;
    mpSwipeSwitching = false;
    mpSwipeDir = 0;
    mpSwipeSlid = false;
    mpSwipeGhostDirty = false;
    mpSwipeLrcDirty = false;
    mpClearClickBlock();
    if (pager) {
      pager.style.transition = 'none';
      pager.style.transform = 'translateY(0px)';
      if (removeGhosts) {
        pager.querySelectorAll('.mp-slide:not([data-mp-slot="cur"])').forEach(function (n) { n.remove(); });
      }
    }
  }

  /* 邻页歌词：给只读快照显示首两句，和真实页的歌词预览保持同一形态 */
  function mpGhostLrcEntry(t) {
    if (!t || !t.music || !t.mid) return null;
    const mid = String(t.mid);
    let e = mpGhostLrc.get(mid);
    if (e) return e;
    e = { state: 'loading', lines: [] };
    mpGhostLrc.set(mid, e);
    if (mpGhostLrc.size > 24) {
      const oldest = mpGhostLrc.keys().next().value;
      if (oldest !== mid) mpGhostLrc.delete(oldest);
    }
    Promise.resolve(FM.online && FM.online.lyric ? FM.online.lyric(mid) : { lines: [] })
      .then(function (r) {
        e.lines = (r && Array.isArray(r.lines)) ? r.lines : [];
        e.state = e.lines.length ? '' : 'empty';
      })
      .catch(function () { e.lines = []; e.state = 'empty'; })
      .then(function () {
        if (mpSwipeDrag || mpSwipeSwitching) { mpSwipeLrcDirty = true; return; }
        mpApplyGhostLrc(mid);
      });
    return e;
  }
  function mpApplyGhostLrc(mid) {
    const pager = refs.mpPager;
    const e = mid ? mpGhostLrc.get(mid) : null;
    if (!pager || !e) return;
    const lines = e.lines || [];
    const has = e.state === '' && lines.length > 0;
    pager.querySelectorAll('.mp-slide:not([data-mp-slot="cur"])').forEach(function (page) {
      if ((page.getAttribute('data-mid') || '') !== mid) return;
      const lyr = page.querySelector('.mp-lyric');
      const cred = page.querySelector('.mp-credit');
      if (lyr) {
        lyr.hidden = !has;
        if (has) {
          const c = lyr.querySelector('.mp-lrc-cur');
          const n = lyr.querySelector('.mp-lrc-next');
          if (c) c.textContent = (lines[0] && lines[0][1]) || '';
          const nt = (lines[1] && lines[1][1]) || '';
          if (n) { n.textContent = nt; n.hidden = !nt; }
        }
      }
      if (cred) cred.hidden = has || !(cred.textContent || '');
    });
  }
  function mpFlushGhostLrc() {
    if (!mpSwipeLrcDirty) return;
    mpSwipeLrcDirty = false;
    const pager = refs.mpPager;
    if (!pager) return;
    const seen = Object.create(null);
    pager.querySelectorAll('.mp-slide:not([data-mp-slot="cur"])[data-mid]').forEach(function (page) {
      const mid = page.getAttribute('data-mid') || '';
      if (!mid || seen[mid]) return;
      seen[mid] = 1;
      mpApplyGhostLrc(mid);
    });
  }
  function mpAfterSwipeSettled() {
    mpFlushGhostLrc();
    if (mpSwipeGhostDirty && !mpSwipeDrag && !mpSwipeSwitching) {
      mpSwipeGhostDirty = false;
      mpRebuildGhosts();
    }
  }

  function mpGhostModel(t) {
    const title = String(t.title || '未知歌曲');
    let sub = '';
    let pic = '';
    /* 封面渐变色只在真实页会设 --c1/--c2 时才带（paintCover 只在本地专辑有 seed 时设） */
    let colors = null;
    /* 整页背景渐变色：与 paintSheetArt 一致（在线按歌名散列，本地用专辑 seed） */
    let artSeed = 0;
    let char = '';
    let credit = '';
    let mid = '';
    let liked = false;
    const isLocal = !t.music;
    const tags = [];
    if (t.music) {
      mid = t.mid ? String(t.mid) : '';
      sub = t.sub || '网易云音乐';
      const rawPic = t.image || t.pic || '';
      pic = rawPic ? FM.online.picFor(rawPic, '500y500') : '';
      artSeed = onlineSeed(title);
      char = U.initials(title);
      if (Number(t.fee) === 1) tags.push({ text: 'VIP', cls: ' is-vip' });
      if (t.trial) tags.push({ text: '试听', cls: ' is-vip' });
      tags.push({ text: mpQualityInfo().label, cls: '' });
      credit = t.album ? ('专辑：' + t.album) : '来源：网易云音乐';
      try { liked = !!(t.mid && FM.online.isLiked(t.mid)); } catch (e) {}
    } else {
      const a = t.albumId ? (L.album(t.albumId) || null) : null;
      sub = (a && a.title) || '本地音乐';
      pic = (a && a.cover) || '';
      if (a && a.seed != null) { colors = U.coverColors(a.seed); artSeed = a.seed; }
      char = a ? U.initials(a.title) : U.initials(title);
      tags.push({ text: '本地', cls: '' });
      const ext = mpExtLabel(t.ext);
      if (ext) tags.push({ text: ext, cls: '' });
      const fresh = L.track(t.id) || t;
      if (fresh.fav) { tags.push({ text: '已收藏', cls: '' }); liked = true; }
      const alb = a && a.title ? a.title : '';
      credit = alb ? ('专辑：' + alb) : ('文件：' + (t.name || t.rel || t.title || ''));
    }
    const artColors = U.coverColors(artSeed);
    /* 邻页快照的进度行：总时长能给就给真实值（与真实页同一口径，秒） */
    const dur = Number(t.duration) || 0;
    const durTxt = dur > 0 ? fmtT(dur) : '0:00';
    const tagsHtml = tags.map(function (x) { return '<span class="mp-tag' + x.cls + '">' + esc(x.text) + '</span>'; }).join('');
    return {
      title: title, sub: sub, pic: pic, c: colors, artC: artColors, char: char,
      tagsHtml: tagsHtml, credit: credit, mid: mid, liked: liked, isLocal: isLocal, durTxt: durTxt
    };
  }
  function mpGhostHtml(t, slot) {
    if (!t) return '';
    const m = mpGhostModel(t);
    const e = t.music ? mpGhostLrcEntry(t) : null;
    const has = !!(e && e.state === '' && e.lines && e.lines.length);
    const l0 = has && e.lines[0] ? (e.lines[0][1] || '') : '';
    const l1 = has && e.lines[1] ? (e.lines[1][1] || '') : '';
    const img = m.pic
      ? '<img class="cover-img" src="' + esc(m.pic) + '" alt="" referrerpolicy="no-referrer" draggable="false">'
      : '';
    const coverCls = 'sheet-cover' + (m.pic ? ' has-photo' : '');
    const coverStyle = m.c ? ' style="--c1:' + esc(m.c[0]) + ';--c2:' + esc(m.c[1]) + '"' : '';
    /* 整页模糊背景：封面 + 主色渐变兜底（与发现页快照同一形态，随整页一起滑动） */
    let bg = 'linear-gradient(160deg,' + m.artC[0] + ',' + m.artC[1] + ')';
    if (m.pic) bg = 'url("' + String(m.pic).replace(/["\\\n\r]/g, '') + '"), ' + bg;
    const likeBtn = '<button type="button" class="mp-act-btn' + (m.liked ? ' liked' : '') + '" title="' + (m.liked ? '取消收藏' : '收藏') + '" aria-label="' + (m.liked ? '取消收藏' : '收藏') + '" aria-pressed="' + (m.liked ? 'true' : 'false') + '">' + icon(m.liked ? 'heart-fill' : 'heart') + '</button>';
    const dlBtn = m.isLocal
      ? '<button type="button" class="mp-act-btn done" title="本地文件已在设备上，无需下载" aria-label="本地文件已在设备上，无需下载">' + icon('check') + '</button>'
      : '';
    const moreBtn = '<button type="button" class="mp-act-btn" title="歌曲信息" aria-label="歌曲信息">' + icon('more') + '</button>';
    return '<div class="mp-slide" data-mp-slot="' + slot + '" data-mid="' + esc(m.mid) + '" inert aria-hidden="true">' +
      '<div class="sheet-art" aria-hidden="true" style="background-image:' + esc(bg) + '"></div>' +
      '<div class="sheet-art-veil" aria-hidden="true"></div>' +
      '<div class="mp-slide-page">' +
        '<div class="sheet-stage">' +
          '<div class="' + coverCls + '"' + coverStyle + '>' +
            img + '<span class="sc-char">' + esc(m.char) + '</span><i class="sc-ring"></i>' +
          '</div>' +
        '</div>' +
        '<div class="mp-slide-info">' +
          '<div class="sheet-meta">' +
            '<h2 class="mp-title">' + esc(m.title) + '</h2>' +
            '<p class="mp-sub"><span class="mp-subtext">' + esc(m.sub) + '</span><span class="mp-tags">' + m.tagsHtml + '</span></p>' +
          '</div>' +
          '<div class="mp-credit"' + (has ? ' hidden' : '') + '>' + esc(m.credit) + '</div>' +
          '<div class="mp-lyric"' + (has ? '' : ' hidden') + '>' +
            '<span class="mp-lrc-cur">' + esc(l0) + '</span>' +
            '<span class="mp-lrc-next"' + (l1 ? '' : ' hidden') + '>' + esc(l1) + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="mp-actions">' + likeBtn + dlBtn + moreBtn + '</div>' +
        '<div class="sheet-scrub-row">' +
          '<span class="tnum mp-cur">0:00</span>' +
          '<div class="scrub big mp-scrub" role="slider" aria-label="播放进度" tabindex="0">' +
            '<div class="scrub-track"><div class="scrub-buf"></div><div class="scrub-fill"></div><div class="scrub-thumb"></div></div>' +
            '<div class="scrub-tip">0:00</div>' +
          '</div>' +
          '<span class="tnum mp-dur">' + esc(m.durTxt) + '</span>' +
        '</div>' +
      '</div>' +
    '</div>';
  }
  function mpWaitHtml(slot) {
    return '<div class="mp-slide is-wait" data-mp-slot="' + slot + '" inert aria-hidden="true">' +
      '<span class="mp-wait-spin"></span><span>正在加载下一首…</span></div>';
  }
  /* 只在音乐页打开时渲染邻页；离开音乐/收起播放页后清掉，避免被非音乐排版当成内容 */
  function mpRebuildGhosts() {
    const pager = refs.mpPager;
    const s = refs.sheet;
    if (!pager) return;
    if (mpSwipeDrag || mpSwipeSwitching) { mpSwipeGhostDirty = true; return; }
    pager.querySelectorAll('.mp-slide:not([data-mp-slot="cur"])').forEach(function (n) { n.remove(); });
    if (!s || !s.classList.contains('open') || !s.classList.contains('is-music')) return;
    const cur = pager.querySelector('.mp-slide[data-mp-slot="cur"]');
    const plan = mpSwipePlanFor();
    if (!cur || !plan || !plan.ok) return;
    const prevHtml = plan.prev.ok && plan.prev.kind === 'known' ? mpGhostHtml(plan.prev.track, 'prev') : '';
    let nextHtml = '';
    if (plan.next.ok) nextHtml = plan.next.kind === 'known' ? mpGhostHtml(plan.next.track, 'next') : (plan.next.kind === 'wait' ? mpWaitHtml('next') : '');
    if (prevHtml) cur.insertAdjacentHTML('beforebegin', prevHtml);
    if (nextHtml) cur.insertAdjacentHTML('afterend', nextHtml);
  }

  function mpSwipeCommit(dir, plan) {
    if (mpSwipeSwitching) return;
    const side = dir > 0 ? plan.next : plan.prev;
    if (!side || !side.ok) return;
    const pager = refs.mpPager;
    if (!pager) return;
    const H = pager.clientHeight || window.innerHeight || 800;
    const target = pager.querySelector('.mp-slide[data-mp-slot="' + (dir > 0 ? 'next' : 'prev') + '"]');
    mpClearSwipeTimers();
    mpSwipeSwitching = true;
    mpSwipeDir = dir;
    mpSwipeSlid = !!target;
    mpSwipeAt = performance.now();
    if (target) {
      pager.style.transition = 'transform ' + MP_SWIPE_MS + 'ms cubic-bezier(.22,.9,.24,1)';
      pager.style.transform = 'translateY(' + (dir > 0 ? -H : H) + 'px)';
    } else {
      pager.style.transition = 'none';
      pager.style.transform = 'translateY(0px)';
    }
    mpSwipeWaitTimer = setTimeout(function () {
      mpSwipeWaitTimer = 0;
      mpSwipeFail();
    }, MP_SWIPE_WAIT_MS);
    if (dir > 0) {
      P.next();
    } else {
      const ok = (typeof P.prevTrack === 'function') ? P.prevTrack() : false;
      if (!ok) mpSwipeFail();
    }
  }
  function mpSwipeFail() {
    if (!mpSwipeSwitching) return;
    mpClearSwipeTimers();
    mpSwipeSwitching = false;
    mpSwipeDir = 0;
    mpSwipeSlid = false;
    mpSwipeSnap(260);
    mpSwipeSnapTimer = setTimeout(function () {
      mpSwipeSnapTimer = 0;
      mpAfterSwipeSettled();
    }, 280);
  }
  function mpSwipeFinishTrack() {
    const wait = mpSwipeSlid ? Math.max(0, MP_SWIPE_MS - (performance.now() - (mpSwipeAt || 0))) : 0;
    if (mpSwipeWaitTimer) { clearTimeout(mpSwipeWaitTimer); mpSwipeWaitTimer = 0; }
    if (mpSwipeSlideTimer) { clearTimeout(mpSwipeSlideTimer); mpSwipeSlideTimer = 0; }
    const done = function () {
      mpSwipeSlideTimer = 0;
      mpSwipeSwitching = false;
      mpSwipeDir = 0;
      mpSwipeSlid = false;
      const pager = refs.mpPager;
      if (pager) {
        pager.style.transition = 'none';
        pager.style.transform = 'translateY(0px)';
      }
      mpSyncFrameH();
      mpSwipeGhostDirty = false;
      mpRebuildGhosts();
      mpAfterSwipeSettled();
    };
    if (wait > 0) mpSwipeSlideTimer = setTimeout(done, wait);
    else done();
  }
  function mpSwipeOnTrack() {
    const s = refs.sheet;
    if (mpSwipeSwitching) {
      if (!s || !s.classList.contains('is-music') || !P.current || !mpIsMusicTrack(P.current)) {
        mpSwipeReset(true);
        return;
      }
      mpSwipeFinishTrack();
      return;
    }
    if (!s || !s.classList.contains('open') || !s.classList.contains('is-music')) {
      mpSwipeReset(true);
      return;
    }
    if (mpSwipeDrag) {
      const pager = refs.mpPager;
      if (pager) { try { pager.releasePointerCapture && pager.releasePointerCapture(mpSwipeDrag.id); } catch (e) {} }
      mpSwipeDrag = null;
      mpSwipeSnap(180);
      mpSwipeGhostDirty = true;
    }
    mpSyncFrameH();
    mpRebuildGhosts();
    mpAfterSwipeSettled();
  }
  function mpSwipeOnQueue() {
    if (mpSwipeSwitching || mpSwipeDrag) { mpSwipeGhostDirty = true; return; }
    const q = P.queue || [];
    /* 切歌提交时 queue 先于 track 派发（此时下标已是新曲、当前曲还是旧的）：等 track 再重建 */
    if (P.current && q[P.index] && q[P.index].id !== P.current.id) return;
    mpRebuildGhosts();
  }
  function mpSwipeOnPointerEnd(e) {
    const st = mpSwipeDrag;
    if (!st) return;
    if (e && e.pointerId !== st.id) return;
    mpSwipeDrag = null;
    mpClearStuck();
    if (st.lock !== 1) { mpAfterSwipeSettled(); return; }
    mpBlockNextClick();
    const plan = mpSwipePlanFor() || st.plan;
    const dy = st.dy || 0;
    const dt = Math.max(1, performance.now() - st.t);
    const pager = refs.mpPager;
    const H = (pager && pager.clientHeight) || window.innerHeight || 800;
    const S = FM.songSwipe;
    const dec = S ? S.decide({ dy: dy, dt: dt, H: H, plan: plan }) : { action: 'none', dir: 0 };
    if (dec.action === 'snap' || dec.action === 'none') { mpSwipeSnap(220); mpAfterSwipeSettled(); return; }
    if (dec.action === 'edge') {
      mpSwipeSnap(220);
      const side = dec.dir > 0 ? (plan && plan.next) : (plan && plan.prev);
      if (side && side.kind === 'edge') toast(dec.dir > 0 ? '已经是最后一首' : '已经是第一首');
      mpAfterSwipeSettled();
      return;
    }
    mpSwipeCommit(dec.dir, plan);
  }
  function mpBindSwipe() {
    const pager = refs.mpPager;
    if (!pager || pager.__mpSwipeBound) return;
    pager.__mpSwipeBound = true;
    bindDragClickGuard(refs.sheet);
    pager.addEventListener('dragstart', function (e) { e.preventDefault(); });
    /* 捕获阶段拦掉拖拽收尾的 click：不能再冒泡到封面 / 播放页的轻点委托 */
    pager.addEventListener('click', function (e) {
      if (!mpSwipeClickBlock) return;
      mpClearClickBlock();
      e.preventDefault();
      e.stopPropagation();
    }, true);
    pager.addEventListener('pointerdown', function (e) {
      if (!mpSwipeReady()) return;
      /* 桌面端鼠标不做拖拽翻页（改用滚轮，见下方 wheel）；触屏 / 手写笔保留整页滑动 */
      if (e.pointerType === 'mouse' && (e.button !== 0 || !isMobileDevice())) return;
      if (mpSwipeDrag || mpSwipeSwitching) return;
      /* 进度条有自己的拖动逻辑，不让它触发翻页 */
      if (e.target && e.target.closest && e.target.closest('.mp-scrub')) return;
      mpClearClickBlock();
      const plan = mpSwipePlanFor();
      if (!plan || !plan.ok) return;
      /* 不在这里捕获指针：轻点封面 / 歌词 / 收藏等按钮仍要能触发 click，方向锁确认纵向后再捕获 */
      mpSwipeDrag = { y: e.clientY, x: e.clientX, t: performance.now(), dy: 0, lock: 0, id: e.pointerId, plan: plan };
      mpClearStuck();
      mpSwipeStuckTimer = setTimeout(mpSwipeAbortDrag, 8000);
    });
    pager.addEventListener('pointermove', function (e) {
      const st = mpSwipeDrag;
      if (!st || e.pointerId !== st.id) return;
      if (!mpSwipeReady()) {
        mpClearStuck();
        mpSwipeDrag = null;
        mpSwipeSnap(160);
        mpAfterSwipeSettled();
        return;
      }
      const dy = e.clientY - st.y;
      const dx = e.clientX - st.x;
      if (st.lock === 0) {
        if (Math.abs(dy) > Math.abs(dx) * 1.15 && Math.abs(dy) > 6) {
          st.lock = 1;
          pager.style.transition = 'none';
          try { pager.setPointerCapture && pager.setPointerCapture(st.id); } catch (err) {}
        } else if (Math.abs(dx) > 10) {
          st.lock = -1;
        }
      }
      if (st.lock !== 1) return;
      st.dy = dy;
      const S = FM.songSwipe;
      const offset = S ? S.rubber({ dy: dy, plan: st.plan }) : dy;
      pager.style.transform = 'translateY(' + offset + 'px)';
    });
    pager.addEventListener('pointerup', mpSwipeOnPointerEnd);
    pager.addEventListener('pointercancel', function (e) {
      const st = mpSwipeDrag;
      if (!st || e.pointerId !== st.id) return;
      mpClearStuck();
      mpSwipeDrag = null;
      if (st.lock === 1) mpSwipeSnap(220);
      mpAfterSwipeSettled();
    });
    /* 捕获丢失只认 pager 自己的：触摸在子元素上按下时浏览器会先给子元素隐式捕获，
       方向锁后 pager.setPointerCapture 抢走捕获会先派发一次从子元素冒泡上来的
       lostpointercapture（target 是子元素），那正是正常接管，不能当成手势中断 */
    pager.addEventListener('lostpointercapture', function (e) {
      if (e.target !== pager) return;
      if (mpSwipeDrag && mpSwipeDrag.lock === 1) {
        mpClearStuck();
        mpSwipeDrag = null;
        mpSwipeSnap(220);
        mpAfterSwipeSettled();
      }
    });
    /* 桌面端（鼠标 / 触控板）：滚轮向下 = 下一首，向上 = 上一首；
       能否切 / 邻页 / 边界提示都复用 mpSwipePlanFor，和滑动同一套判定 */
    pager.addEventListener('wheel', function (e) {
      if (isMobileDevice() || !mpSwipeReady()) return;
      /* 进度条自带拖动 / 键盘逻辑，不让滚轮触发翻页 */
      if (e.target && e.target.closest && e.target.closest('.mp-scrub')) return;
      e.preventDefault();
      const px = wheelPixels(e);
      if (!px) return;
      const now = performance.now();
      if (now - mpWheelAt > WHEEL_SWITCH_GAP) mpWheelAcc = 0;
      mpWheelAt = now;
      if (mpSwipeDrag || mpSwipeSwitching || now < mpWheelLock) return;
      mpWheelAcc += px;
      if (Math.abs(mpWheelAcc) < WHEEL_SWITCH_MIN) return;
      const dir = mpWheelAcc > 0 ? 1 : -1;
      mpWheelAcc = 0;
      const plan = mpSwipePlanFor();
      if (!plan || !plan.ok) return;
      const side = dir > 0 ? plan.next : plan.prev;
      if (!side || !side.ok) {
        if (side && side.kind === 'edge') toast(dir > 0 ? '已经是最后一首' : '已经是第一首');
        return;
      }
      mpWheelLock = now + WHEEL_SWITCH_COOLDOWN;
      mpSwipeCommit(dir, plan);
    }, { passive: false });
    /* 窗口失焦 / 在页面外松手：window 级兜底监听全局只挂一次 */
    if (!mpWinBound) {
      mpWinBound = true;
      window.addEventListener('blur', function () { mpSwipeAbortDrag(); });
      window.addEventListener('pointerup', function (e) {
        if (mpSwipeDrag && e.pointerId === mpSwipeDrag.id) mpSwipeOnPointerEnd(e);
      });
    }
  }
  function mpBindSwipeEvents() {
    P.on('track', function () { mpSwipeOnTrack(); });
    P.on('queue', function () { mpSwipeOnQueue(); });
    P.on('loop', function () { if (mpSwipeSwitching || mpSwipeDrag) { mpSwipeGhostDirty = true; return; } mpRebuildGhosts(); });
    P.on('error', function (e) {
      if (e && e.code === 'aborted') return;
      if (mpSwipeSwitching) mpSwipeFail();
    });
    P.on('end', function () { if (mpSwipeSwitching) mpSwipeFail(); });
    window.addEventListener('resize', U.debounce(function () {
      const s = refs.sheet;
      if (!s || !s.classList.contains('open') || !s.classList.contains('is-music')) return;
      mpSwipeReset(false);
      mpSyncFrameH();
    }, 120));
  }

  /* ── 面板 ── */
  function mpSetPanelOpen(open) {
    /* 面板只挂在音乐播放页里：播放页没开着就不算打开（底栏/快捷键都可能先触发面板） */
    const sheetOpen = !!(refs.sheet && refs.sheet.classList.contains('open'));
    mpPanelOpen = !!open && mpOverlayLayout() && sheetOpen;
    if (mpPanelOpen) mpCloseLyrics();
    if (refs.sheet) refs.sheet.classList.toggle('mp-open', mpPanelOpen);
    if (mpPanelOpen) { mpSwipeReset(false); mpRenderPanel(); }
  }
  function mpOpenSearch() {
    if (mpOverlayLayout() && refs.sheet && refs.sheet.classList.contains('open')) mpCloseLyrics();
    mpTab = 'library';
    mpQ = '';
    mpFilter = 'all';
    if (refs.mpSearchInput) refs.mpSearchInput.value = '';
    if (mpCurMode() === 'online' && !onlineState.home && !mpLibError) mpEnsureHome();
    if (mpOverlayLayout() && refs.sheet && refs.sheet.classList.contains('open')) {
      mpPanelOpen = true;
      refs.sheet.classList.add('mp-open');
      mpSwipeReset(false);
    }
    mpRenderPanel();
    setTimeout(function () {
      const inp = refs.mpSearchInput;
      if (!inp) return;
      const visible = !mpOverlayLayout() || mpPanelOpen;
      if (visible) { try { inp.focus(); } catch (e) {} }
    }, 120);
  }
  function mpScrollQueueCurrent() {
    requestAnimationFrame(function () {
      const body = refs.mpPanelBody;
      const row = refs.mpTrackList && refs.mpTrackList.querySelector('.mp-song.on');
      if (!body || !row) return;
      const r = row.getBoundingClientRect();
      const br = body.getBoundingClientRect();
      if (r.top < br.top) body.scrollTop -= (br.top - r.top) + 8;
      else if (r.bottom > br.bottom) body.scrollTop += (r.bottom - br.bottom) + 8;
    });
  }
  function mpSetTab(tab) {
    if (tab !== 'library' && tab !== 'queue') return;
    mpTab = tab;
    mpQ = '';
    mpFilter = 'all';
    if (refs.mpSearchInput) refs.mpSearchInput.value = '';
    if (tab === 'queue') { mpOnlineQ = ''; mpLibItems = []; mpLibError = ''; mpLibSeq++; mpLibLoading = false; }
    if (tab === 'library' && mpCurMode() === 'online' && !onlineState.home && !mpLibError) mpEnsureHome();
    mpRenderPanel();
    if (tab === 'queue') mpScrollQueueCurrent();
  }
  function mpChipsFor(mode) {
    if (mode === 'online') {
      return [
        { key: 'all', label: '全部' },
        { key: 'like', label: '已收藏' },
        { key: 'vip', label: 'VIP' }
      ];
    }
    return [
      { key: 'all', label: '全部' },
      { key: 'lossless', label: '无损' },
      { key: 'mp3', label: 'MP3' },
      { key: 'fav', label: '已收藏' }
    ];
  }
  function mpTrackPassChip(t, mode, chip) {
    if (!t) return false;
    if (chip === 'all') return true;
    if (chip === 'like') return !!(mode === 'online' && t.mid && FM.online.isLiked(t.mid));
    if (chip === 'vip') return Number(t.fee) === 1;
    if (chip === 'lossless') return /^(flac|wav|ape|alac|aiff?|dsf|dff)$/i.test(String(t.ext || ''));
    if (chip === 'mp3') return String(t.ext || '').toLowerCase() === 'mp3';
    if (chip === 'fav') return !!(((L.track(t.id) || t).fav));
    return true;
  }
  function mpTrackMatchQ(t, q) {
    if (!q) return true;
    const hay = [t.title, t.sub, t.album, t.name, t.rel].filter(Boolean).join(' ').toLowerCase();
    return hay.indexOf(q) >= 0;
  }
  function mpTrackCover(t) {
    if (!t) return '';
    if (t.music) return FM.online.picFor(t.image || t.pic || '', '160y160');
    const a = t.albumId ? (L.album(t.albumId) || null) : null;
    if (!a) return '';
    if (a.cover) return a.cover;
    try {
      const B = mpLocalBrowse();
      if (B && B.foreign && FM.covers && FM.covers.forAlbum) return FM.covers.forAlbum(a, B.libId) || '';
    } catch (e) {}
    return '';
  }
  function mpRowSub(t) {
    if (t.music) return [t.sub, t.album].filter(Boolean).join(' · ') || '网易云音乐';
    const a = t.albumId ? (L.album(t.albumId) || null) : null;
    const ext = String(t.ext || '').toUpperCase();
    return [a && a.title ? a.title : '本地音乐', ext].filter(Boolean).join(' · ');
  }
  function mpRowHtml(t, o) {
    const isQueue = o.kind === 'queue';
    const cover = mpTrackCover(t);
    let seedStyle = '';
    if (!cover) {
      const a = (!t.music && t.albumId) ? (L.album(t.albumId) || null) : null;
      const seed = (a && a.seed != null) ? a.seed : onlineSeed(t.title || '');
      const c = U.coverColors(seed);
      seedStyle = ' style="--c1:' + c[0] + ';--c2:' + c[1] + '"';
    }
    const glyph = U.initials(t.title || '', true);
    const thumb = '<span class="mp-thumb' + (cover ? '' : ' no-photo') + '"' + seedStyle + '>' +
      (cover ? '<img loading="lazy" decoding="async" src="' + esc(cover) + '" alt="">' : esc(glyph || '♪')) + '</span>';
    const title = esc(t.title || '');
    const sub = mpRowSub(t);
    const dur = t.duration ? fmtT(t.duration) : '';
    const act = isQueue
      ? '<button type="button" class="mp-row-act remove" data-mp-remove="' + o.idx + '" title="移出播放列表" aria-label="移出播放列表">' + icon('close') + '</button>'
      : '<button type="button" class="mp-row-act add' + (o.inQueue ? ' in-list' : '') + '" data-mp-add="' + o.idx + '" title="' + (o.inQueue ? '已在播放列表中' : '加入播放列表') + '" aria-label="' + (o.inQueue ? '已在播放列表中' : '加入播放列表') + '">' + icon(o.inQueue ? 'check' : 'plus') + '</button>';
    return '<div class="mp-song' + (o.on ? ' on' : '') + '" data-mp-row="' + (isQueue ? 'queue' : 'lib') + '">' +
      '<button type="button" class="mp-row-main" data-mp-play="' + o.idx + '" aria-label="播放 ' + title + '">' +
        thumb +
        '<span class="mp-row-text">' +
          '<span class="mp-row-title"><span class="t">' + title + '</span>' +
            (o.on ? '<span class="mp-eq" aria-hidden="true"><i></i><i></i><i></i></span>' : '') +
          '</span>' +
          '<span class="mp-row-sub">' + esc(sub) + '</span>' +
        '</span>' +
      '</button>' +
      (dur ? '<span class="mp-row-dur">' + dur + '</span>' : '') +
      act +
    '</div>';
  }
  function mpRenderPanel() {
    if (!refs.sheet || !refs.mpPanel || !refs.sheet.classList.contains('is-music')) return;
    const mode = mpCurMode();
    const online = mode === 'online';
    const queue = P.queue || [];
    U.$$('.mp-ptab', refs.mpPanel).forEach(function (b) {
      b.setAttribute('aria-selected', b.dataset.mpTab === mpTab ? 'true' : 'false');
    });
    if (refs.mpQueueCount) refs.mpQueueCount.textContent = String(queue.length);
    if (refs.mpLibTab) refs.mpLibTab.textContent = online ? '在线曲库' : '本地曲库';
    if (refs.mpSearchInput) {
      const inp = refs.mpSearchInput;
      const ph = mpTab === 'queue' ? '搜索播放列表中的歌曲'
        : (online ? '搜索在线歌曲、歌手或专辑' : '搜索本地歌曲或专辑');
      if (inp.placeholder !== ph) inp.placeholder = ph;
      if (inp.value !== mpQ) inp.value = mpQ;
    }
    if (refs.mpSearchClear) refs.mpSearchClear.hidden = !mpQ;
    const chipDefs = mpChipsFor(mode);
    if (!chipDefs.some(function (c) { return c.key === mpFilter; })) mpFilter = 'all';
    if (refs.mpChips) refs.mpChips.innerHTML = chipDefs.map(function (c) {
      return '<button type="button" class="mp-chip" data-mp-filter="' + c.key + '" aria-pressed="' + (c.key === mpFilter ? 'true' : 'false') + '">' + esc(c.label) + '</button>';
    }).join('');

    const qLow = String(mpQ || '').trim().toLowerCase();
    let rows = [];
    let empty = null;
    let foot = '';
    let canClear = false;
    mpLibView = [];

    if (mpTab === 'queue') {
      queue.forEach(function (qt, i) {
        if (mpFilter !== 'all' && !mpTrackPassChip(qt, mode, mpFilter)) return;
        if (qLow && !mpTrackMatchQ(qt, qLow)) return;
        rows.push(mpRowHtml(qt, { kind: 'queue', idx: i, on: i === P.index }));
      });
      const totalDur = queue.reduce(function (s, x) { return s + (Number(x.duration) || 0); }, 0);
      foot = queue.length
        ? ((rows.length < queue.length && (qLow || mpFilter !== 'all'))
          ? ('匹配 ' + rows.length + ' 首 / 共 ' + queue.length + ' 首')
          : ('共 ' + queue.length + ' 首')) + (totalDur ? ' · 总时长 ' + fmtT(totalDur) : '')
        : '播放列表为空';
      canClear = queue.length > 0;
      if (!rows.length) {
        if (!queue.length) {
          empty = { title: '播放列表为空', desc: online ? '从在线曲库添加歌曲后即可开始播放' : '从本地曲库添加歌曲后即可开始播放', act: 'library', label: '去曲库添加' };
        } else {
          empty = { title: '没有符合条件的歌曲', desc: '换个关键词，或清空当前搜索与筛选条件', act: 'reset', label: '清空搜索与筛选' };
        }
      }
    } else if (online) {
      let all = [];
      let loading = false;
      let err = '';
      let filtered = false;
      if (mpQ) {
        filtered = true;
        if (mpOnlineQ !== mpQ && !mpLibLoading && !mpOnlineTimer) {
          const kw = mpQ;
          mpLibLoading = true; mpLibError = '';
          setTimeout(function () { if (mpQ === kw) mpDoOnlineSearch(kw); else mpRenderPanelIfMusic('online'); }, 0);
        }
        loading = mpLibLoading || mpOnlineQ !== mpQ;
        err = mpLibError;
        all = mpOnlineQ === mpQ ? mpLibItems.slice() : [];
      } else {
        if (!onlineState.home && !onlineState.homeLoading && !mpLibError && !mpHomeWait) mpEnsureHome();
        loading = (!onlineState.home && !mpLibError && !(onlineState.homeError && !onlineState.homeLoading)) || (!!onlineState.homeLoading && !onlineState.home);
        err = mpLibError || (!onlineState.home ? (onlineState.homeError || '') : '');
        all = mpOnlineHomeTracks();
      }
      const totalAll = all.length;
      const matched = all.filter(function (t) { return mpTrackPassChip(t, mode, mpFilter); });
      const shown = matched.slice(0, MP_LIB_RENDER_CAP);
      mpLibView = shown;
      rows = shown.map(function (t, i) {
        return mpRowHtml(t, { kind: 'lib', idx: i, on: !!(P.current && P.current.id === t.id), inQueue: queue.some(function (x) { return x.id === t.id; }) });
      });
      if (!rows.length) {
        if (loading) empty = { title: '正在加载在线曲库…', desc: mpQ ? '正在搜索「' + mpQ + '」' : '马上就好', act: '', label: '' };
        else if (err) empty = { title: '在线曲库加载失败', desc: err, act: 'retry', label: '重试' };
        else if (filtered || mpFilter !== 'all') empty = { title: '没有符合条件的歌曲', desc: '换个关键词，或清空当前搜索与筛选条件', act: 'reset', label: '清空搜索与筛选' };
        else empty = { title: '在线曲库暂时没有歌曲', desc: '稍后重试，或直接搜索你想听的歌', act: 'retry', label: '刷新' };
      }
      foot = loading ? '正在加载…'
        : (mpQ ? ('在线搜索' + (err ? '失败' : ' · 找到 ' + totalAll + ' 首')) : ('在线曲库 · 共 ' + totalAll + ' 首')) +
          (((filtered || mpFilter !== 'all') && !loading && !err) ? ' · 匹配 ' + matched.length + ' 首' : '') +
          (matched.length > shown.length ? ' · 仅显示前 ' + MP_LIB_RENDER_CAP + ' 首' : '');
      canClear = false;
    } else {
      const B = mpLocalBrowse();
      const model = B && B.model;
      const missing = !model;
      let all = [];
      let filtered = false;
      if (!missing) {
        if (qLow) {
          filtered = true;
          const res = FM.lib.searchMusic(model, mpQ, { showHidden: !!state.showHidden });
          all = (res.tracks || []).filter(function (t) { return t && t.kind === 'audio'; });
        } else {
          all = mpLocalTracks(B);
        }
      }
      const totalAll = all.length;
      const matched = all.filter(function (t) { return mpTrackPassChip(t, mode, mpFilter); });
      const shown = matched.slice(0, MP_LIB_RENDER_CAP);
      mpLibView = shown;
      rows = shown.map(function (t, i) {
        return mpRowHtml(t, { kind: 'lib', idx: i, on: !!(P.current && P.current.id === t.id), inQueue: queue.some(function (x) { return x.id === t.id; }) });
      });
      if (!rows.length) {
        if (!musicLibAvailable()) empty = { title: '暂无权限', desc: '你还没有本地音乐库的访问权限，请联系管理员开通', act: '', label: '' };
        else if (missing) empty = { title: '当前音乐来源库还没有索引', desc: '切到该库扫描一次后，就能在这里选歌', act: '', label: '' };
        else if (filtered || mpFilter !== 'all') empty = { title: '没有符合条件的歌曲', desc: '换个关键词，或清空当前搜索与筛选条件', act: 'reset', label: '清空搜索与筛选' };
        else empty = { title: '本地曲库还没有歌曲', desc: '把音乐文件放进音乐来源库后重新扫描即可', act: '', label: '' };
      }
      foot = !musicLibAvailable() ? '本地曲库不可用'
        : missing ? '本地曲库不可用'
        : '本地曲库 · 共 ' + totalAll + ' 首' +
          ((filtered || mpFilter !== 'all') ? ' · 匹配 ' + matched.length + ' 首' : '') +
          (matched.length > shown.length ? ' · 仅显示前 ' + MP_LIB_RENDER_CAP + ' 首' : '');
      canClear = false;
    }

    if (refs.mpTrackList) {
      refs.mpTrackList.innerHTML = rows.join('');
      refs.mpTrackList.hidden = !rows.length;
    }
    if (refs.mpEmpty) {
      refs.mpEmpty.hidden = !!rows.length;
      if (!rows.length && empty) {
        if (refs.mpEmptyTitle) refs.mpEmptyTitle.textContent = empty.title || '';
        if (refs.mpEmptyDesc) refs.mpEmptyDesc.textContent = empty.desc || '';
        if (refs.mpEmptyAction) {
          refs.mpEmptyAction.hidden = !empty.label;
          refs.mpEmptyAction.textContent = empty.label || '';
          refs.mpEmptyAction.dataset.mpAct = empty.act || '';
        }
      }
    }
    if (refs.mpFootInfo) refs.mpFootInfo.textContent = foot;
    if (refs.mpClearQueue) refs.mpClearQueue.hidden = !canClear;
  }

  /* ── 面板操作 ── */
  function mpPlayQueueIdx(i) {
    if (!(i >= 0 && i < P.queue.length)) return;
    P.setQueue(P.queue, i, { autoplay: true });
  }
  function mpRemoveQueueIdx(i) {
    const q = P.queue.slice();
    if (!(i >= 0 && i < q.length)) return;
    const removed = q[i];
    if (q.length <= 1) {
      P.clearQueue();
      toast('已移出播放列表');
      return;
    }
    const wasPlaying = P.playing;
    const curIdx = P.index;
    if (i === curIdx) {
      q.splice(i, 1);
      const ni = Math.min(i, q.length - 1);
      if (wasPlaying) P.setQueue(q, ni, { autoplay: true });
      else P.setQueue(q, ni, { silent: true });
    } else {
      q.splice(i, 1);
      P.replaceQueue(q, i < curIdx ? curIdx - 1 : curIdx);
    }
    toast('已移出播放列表' + (removed && removed.title ? '：' + removed.title : ''));
    mpRenderPanelIfMusic();
  }
  function mpAddLibTrack(idx) {
    const t = mpLibView[idx];
    if (!t) return;
    if (!t.music) {
      const B = mpLocalBrowse();
      if (B && B.foreign) { toast('这首歌在「' + browseName(B) + '」里，切到该库后才能加入列表', 'warn'); return; }
    }
    const lt = t.music ? t : (L.track(t.id) || t);
    if (P.queue.some(function (x) { return x.id === lt.id; })) { toast('已在播放列表中'); return; }
    if (!P.queue.length) {
      P.setQueue([lt], 0, { autoplay: false });
    } else {
      P.addToQueue([lt]);
    }
    toast('已加入播放列表：' + (lt.title || ''));
    mpRenderPanelIfMusic();
  }
  function mpPlayLibTrack(t) {
    if (!t) return;
    if (!t.music) {
      const B = mpLocalBrowse();
      if (B && B.foreign) { playTrackIn(B.libId, t.id, false, null); return; }
    }
    const lt = t.music ? t : (L.track(t.id) || t);
    if (t.music) {
      try { FM.online.pushRecent(lt); } catch (e) {}
      const R = onlineState.recs;
      if (R && String(lt.mid || '') !== String(R.seedId || '')) { R.stale = true; onlineKickRecs(); }
    }
    const q = P.queue;
    const i = q.findIndex(function (x) { return x.id === lt.id; });
    if (i < 0) {
      const list = q.concat([lt]);
      P.setQueue(list, list.length - 1, { autoplay: true });
    } else {
      const cur = P.current;
      const same = !!(cur && cur.id === lt.id && P.loaded && P.media && P.media.src && !P.media.error);
      if (same) P.toggle();
      else P.setQueue(q, i, { autoplay: true });
    }
    syncOnlineRows(refs.view || document);
    if (mpOverlayLayout()) mpSetPanelOpen(false);
  }
  function mpLikeCurrent() {
    const t = P.current;
    if (!t || !mpIsMusicTrack(t)) return;
    if (t.music) {
      const on = FM.online.toggleLike({
        id: t.mid, name: t.title, artist: t.sub ? String(t.sub).split(' / ') : [],
        album: t.album, pic: t.pic || t.image, duration: Math.round((Number(t.duration) || 0) * 1000)
      });
      toast(on ? '已收藏' : '已取消收藏');
      mpPaintLike(t);
      mpRenderPanelIfMusic();
    } else {
      toggleTrackFav(t.id);
      mpPaintLike(t);
      mpPaintTags(t);
      mpRenderPanelIfMusic();
    }
    if (!mpSwipeDrag && !mpSwipeSwitching) mpRebuildGhosts();
  }
  function mpClearQueueConfirm() {
    const n = (P.queue || []).length;
    if (!n) return;
    const mode = mpCurMode();
    confirmModal({
      title: '清空播放列表？',
      message: '将移除「' + (mode === 'online' ? '在线音乐' : '本地音乐') + '」播放列表中的 ' + n + ' 首歌曲' +
        (mode === 'local' ? '，不会删除设备上的本地文件' : '') + '。',
      note: '此操作不可撤销。',
      icon: 'trash', okText: '清空列表', danger: true
    }).then(function (ok) {
      if (!ok) return;
      const m = mpCurMode();
      if (mpSaved && mpSaved[m]) {
        mpSaved[m] = null;
        if (mpSaveTimer) { clearTimeout(mpSaveTimer); mpSaveTimer = 0; }
        mpWriteSavedNow();
      }
      P.clearQueue();
      toast('播放列表已清空');
    });
  }
  /* 倍速标签：1 倍显示「正常」，其余沿用 1.25x 这类写法 */
  function mpRateLabel(r) { return Math.abs(r - 1) < 0.001 ? '正常' : fmtRate(r); }
  /* 音乐播放页「更多」：底部抽屉（对齐 plan/kuwo-player-mockup.html），只放项目已有能力 */
  function mpOpenMore() {
    const t = P.current;
    if (!t || !mpIsMusicTrack(t)) return;
    const online = !!t.music;
    const a = t.albumId ? (L.album(t.albumId) || null) : null;
    const ext = String(t.ext || '').toUpperCase();
    const quality = online ? mpQualityInfo().label : (mpExtLabel(ext) || '—');
    const artist = online ? (t.sub || '—') : '—';
    const album = online ? (t.album || '—') : ((a && a.title) || '—');
    const body = U.el('div', { class: 'mp-more-sheet' });
    body.innerHTML =
      '<div class="mp-more-head">' +
        '<h2 class="mp-more-title">' + esc(t.title || '') + '</h2>' +
        '<button type="button" class="mp-more-close" data-mp-more-close title="关闭" aria-label="关闭">' + icon('close') + '</button>' +
      '</div>' +
      '<div class="mp-more-quick">' +
        '<button type="button" class="mp-more-quick-item" data-mp-more-act="queue" title="加入播放队列">' +
          '<span class="mp-more-quick-ico">' + icon('queue-add') + '</span><span>加入队列</span>' +
        '</button>' +
        '<button type="button" class="mp-more-quick-item" data-mp-more-act="sleep" title="定时关闭">' +
          '<span class="mp-more-quick-ico">' + icon('moon') + '</span><span>定时关闭</span>' +
        '</button>' +
      '</div>' +
      '<div class="mp-more-info">' +
        '<div class="mp-more-row"><span class="mp-more-ico">' + icon('user') + '</span><span class="mp-more-label">歌手：</span><span class="mp-more-val">' + esc(artist) + '</span></div>' +
        '<div class="mp-more-row"><span class="mp-more-ico">' + icon('disc') + '</span><span class="mp-more-label">专辑：</span><span class="mp-more-val">' + esc(album) + '</span></div>' +
        '<div class="mp-more-row"><span class="mp-more-ico">' + icon('wave') + '</span><span class="mp-more-label">音质：</span><span class="mp-more-val">' + esc(quality) + '</span></div>' +
        '<button type="button" class="mp-more-row mp-more-speed" data-mp-more-act="speed" title="切换倍速">' +
          '<span class="mp-more-ring">' + esc(mpRateLabel(P.rate)) + '</span><span class="mp-more-label">倍速</span>' +
        '</button>' +
      '</div>' +
      '<button type="button" class="mp-more-close-btn" data-mp-more-close>关闭</button>';
    let offRate = null;
    function paintSpeed() {
      const ring = body.querySelector('.mp-more-ring');
      const row = body.querySelector('.mp-more-speed');
      if (ring) ring.textContent = mpRateLabel(P.rate);
      if (row) row.classList.toggle('is-active', Math.abs(P.rate - 1) >= 0.001);
    }
    const m = openModal({
      head: false, body: body, cls: 'radio-sheet-modal mp-more-modal',
      maskCls: 'radio-sheet-mask mp-more-mask', actions: [],
      onClose: function () { if (offRate) { offRate(); offRate = null; } }
    });
    offRate = P.on('rate', paintSpeed);
    paintSpeed();
    body.addEventListener('click', function (e) {
      if (e.target.closest('[data-mp-more-close]')) { m.close(); return; }
      const act = e.target.closest('[data-mp-more-act]');
      if (!act) return;
      const kind = act.dataset.mpMoreAct;
      if (kind === 'queue') {
        const cur = P.current;
        if (!cur) return;
        if ((P.queue || []).some(function (x) { return x.id === cur.id; })) { toast('已在播放列表中'); return; }
        P.addToQueue([cur]);
        toast('已加入播放队列');
        return;
      }
      if (kind === 'sleep') { sleepMenu(act); return; }
      if (kind === 'speed') {
        const idx = P.RATES.findIndex(function (x) { return Math.abs(x - P.rate) < 0.001; });
        const next = P.RATES[(idx + 1) % P.RATES.length];
        P.setRate(next);
      }
    });
  }
  function mpAfterOpen() {
    if (!refs.sheet || !refs.sheet.classList.contains('is-music')) return;
    mpRenderPanel();
    mpBindSwipe();
    mpSwipeReset(false);
    mpSyncFrameH();
    mpRebuildGhosts();
  }
  function mpResetFilters() {
    mpQ = '';
    mpFilter = 'all';
    mpOnlineQ = '';
    mpLibItems = [];
    mpLibError = '';
    mpLibSeq++;
    mpLibLoading = false;
    if (mpOnlineTimer) { clearTimeout(mpOnlineTimer); mpOnlineTimer = 0; }
    if (refs.mpSearchInput) refs.mpSearchInput.value = '';
  }
  function mpBind() {
    mpLoadSavedQueues();
    mpLrcPrefs = mpLrcReadPrefs();
    mpLrcApplyPrefs();
    if (refs.mpLyric) refs.mpLyric.addEventListener('click', mpOpenLyrics);
    /* 收藏行以上的整块区域都可点进歌词页：顶栏空白、封面、歌曲信息、专辑行 / 歌词预览；
       按钮、可交互控件与收藏行（含）以下不抢点击，面板 / 遮罩也不在内 */
    if (refs.sheet) {
      refs.sheet.addEventListener('click', function (e) {
        if (!refs.sheet.classList.contains('open') || !refs.sheet.classList.contains('is-music')) return;
        if (refs.sheet.classList.contains('mp-lrc-open')) return;
        const inner = refs.sheet.querySelector('.sheet-inner');
        if (!inner || !inner.contains(e.target)) return;
        if (e.target.closest('button, a, input, select, textarea, [role="button"], [tabindex], [contenteditable="true"]')) return;
        const actions = refs.mpActions;
        if (!actions) return;
        const rect = actions.getBoundingClientRect();
        if (!rect.height || e.clientY >= rect.top) return;
        const t = P.current;
        if (!t || !mpIsMusicTrack(t)) return;
        mpOpenLyrics();
      });
    }
    if (refs.sheetCover) {
      refs.sheetCover.addEventListener('click', function () {
        if (!refs.sheet || !refs.sheet.classList.contains('is-music')) return;
        mpOpenLyrics();
      });
      refs.sheetCover.addEventListener('keydown', function (e) {
        if (!refs.sheet || !refs.sheet.classList.contains('is-music')) return;
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); mpOpenLyrics(); }
      });
    }
    /* 全屏歌词页：点行跳转 / 收藏 / 返回封面 / 播放暂停 / 下一首 */
    if (refs.mpLrcList) {
      refs.mpLrcList.addEventListener('click', function (e) {
        const line = e.target.closest('[data-mp-lrc-seek]');
        if (!line) return;
        const sec = Number(line.dataset.mpLrcSeek);
        if (isFinite(sec)) P.seek(sec);
      });
    }
    if (refs.mpLrcLike) refs.mpLrcLike.addEventListener('click', mpLikeCurrent);
    if (refs.mpLrcBack) refs.mpLrcBack.addEventListener('click', mpCloseLyrics);
    if (refs.mpLrcPlay) refs.mpLrcPlay.addEventListener('click', function () { P.toggle(); });
    if (refs.mpLrcNext) refs.mpLrcNext.addEventListener('click', function () { stepPrevNext(1); });
    /* 旋转屏幕 / 尺寸变化时重算歌词页上下留白，让当前行仍能落在正中 */
    window.addEventListener('resize', function () {
      if (!mpLrcOpen) return;
      mpLrcPad();
      mpSyncLrcPage(true);
    });
    if (refs.mpSearchBtn) refs.mpSearchBtn.addEventListener('click', mpOpenSearch);
    if (refs.mpLrcSetBtn) refs.mpLrcSetBtn.addEventListener('click', mpOpenLrcSettings);
    if (refs.mpLike) refs.mpLike.addEventListener('click', mpLikeCurrent);
    if (refs.mpDownload) {
      refs.mpDownload.addEventListener('click', function () {
        const t = P.current;
        if (!t) return;
        toast(t.music ? '在线音乐暂不支持下载' : '本地文件已存在，无需下载');
      });
    }
    if (refs.mpMore) refs.mpMore.addEventListener('click', mpOpenMore);
    if (refs.mpLoop) refs.mpLoop.addEventListener('click', function () { P.cycleLoop(); toast('播放模式：' + P.loopLabel); });
    if (refs.mpQueue) {
      refs.mpQueue.addEventListener('click', function () {
        if (mpOverlayLayout()) {
          if (mpPanelOpen && mpTab === 'queue') { mpSetPanelOpen(false); return; }
          /* 先把面板打开，mpSetTab 里的定位滚动才量得到可见布局；
             队列和曲库各管各的搜索词，换页时 mpSetTab 会清掉旧的 */
          mpSetPanelOpen(true);
          mpSetTab('queue');
          return;
        }
        mpSetTab('queue');
      });
    }
    if (refs.mpPanelClose) refs.mpPanelClose.addEventListener('click', function () { mpSetPanelOpen(false); });
    if (refs.mpScrim) refs.mpScrim.addEventListener('click', function () { mpSetPanelOpen(false); });
    if (refs.mpPanel) {
      refs.mpPanel.addEventListener('click', function (e) {
        const tab = e.target.closest('[data-mp-tab]');
        if (tab) { mpSetTab(tab.dataset.mpTab); return; }
        const chip = e.target.closest('[data-mp-filter]');
        if (chip) { mpFilter = chip.dataset.mpFilter || 'all'; mpRenderPanel(); return; }
        const remove = e.target.closest('[data-mp-remove]');
        if (remove) { mpRemoveQueueIdx(parseInt(remove.dataset.mpRemove, 10)); return; }
        const add = e.target.closest('[data-mp-add]');
        if (add) { mpAddLibTrack(parseInt(add.dataset.mpAdd, 10)); return; }
        const play = e.target.closest('[data-mp-play]');
        if (play) {
          const i = parseInt(play.dataset.mpPlay, 10);
          if (isNaN(i)) return;
          const row = play.closest('[data-mp-row]');
          if (row && row.dataset.mpRow === 'queue') mpPlayQueueIdx(i);
          else mpPlayLibTrack(mpLibView[i]);
        }
      });
    }
    if (refs.mpClearQueue) refs.mpClearQueue.addEventListener('click', mpClearQueueConfirm);
    if (refs.mpEmptyAction) {
      refs.mpEmptyAction.addEventListener('click', function () {
        const act = refs.mpEmptyAction.dataset.mpAct || '';
        if (act === 'library') { mpSetTab('library'); return; }
        if (act === 'retry') {
          mpLibError = '';
          mpLibItems = [];
          mpOnlineQ = '';
          if (mpQ) mpDoOnlineSearch(mpQ);
          else {
            if (!onlineState.home) mpEnsureHome();
            mpRenderPanel();
          }
          return;
        }
        mpResetFilters();
        mpRenderPanel();
        if (refs.mpSearchInput && (!mpOverlayLayout() || mpPanelOpen)) { try { refs.mpSearchInput.focus(); } catch (e) {} }
      });
    }
    if (refs.mpSearchInput) {
      refs.mpSearchInput.addEventListener('input', function () {
        mpQ = String(refs.mpSearchInput.value || '');
        if (refs.mpSearchClear) refs.mpSearchClear.hidden = !mpQ;
        if (mpTab === 'library' && mpCurMode() === 'online') {
          if (mpOnlineTimer) { clearTimeout(mpOnlineTimer); mpOnlineTimer = 0; }
          if (!mpQ.trim()) { mpDoOnlineSearch(''); return; }
          mpLibLoading = true; mpLibError = '';
          mpRenderPanel();
          mpOnlineTimer = setTimeout(function () { mpOnlineTimer = 0; mpDoOnlineSearch(mpQ); }, 350);
          return;
        }
        mpRenderPanel();
      });
      refs.mpSearchInput.addEventListener('keydown', function (e) {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        /* 有搜索词时 Esc 先清搜索；已经是空输入就直接收起面板（不用再按一次） */
        if (!refs.mpSearchInput.value) {
          e.preventDefault();
          try { refs.mpSearchInput.blur(); } catch (err) {}
          mpSetPanelOpen(false);
          return;
        }
        const wasOnline = mpTab === 'library' && mpCurMode() === 'online';
        refs.mpSearchInput.value = '';
        mpQ = '';
        mpOnlineQ = '';
        if (mpOnlineTimer) { clearTimeout(mpOnlineTimer); mpOnlineTimer = 0; }
        if (wasOnline) { mpDoOnlineSearch(''); return; }
        mpRenderPanel();
      });
    }
    if (refs.mpSearchClear) {
      refs.mpSearchClear.addEventListener('click', function () {
        mpQ = '';
        if (refs.mpSearchInput) refs.mpSearchInput.value = '';
        if (mpOnlineTimer) { clearTimeout(mpOnlineTimer); mpOnlineTimer = 0; }
        if (mpTab === 'library' && mpCurMode() === 'online') { mpDoOnlineSearch(''); return; }
        mpRenderPanel();
        if (refs.mpSearchInput) { try { refs.mpSearchInput.focus(); } catch (e) {} }
      });
    }
    mpBindSwipe();
    mpBindSwipeEvents();
  }

  function bindPlayer() {
    P.on('track', function (t, opt) {
      heroHeartBusy = false;
      paintTrack(t);
      mpSyncSaved();
      /* 在线曲目切歌要等取源成功才派发 track：调用方紧跟在 setQueue 后的那次
         syncOnlineRows 还看到旧曲目，这里补刷一次列表的播放态高亮；
         每日推荐里取源中的临时高亮（dailyWantId）这时交还给真实播放态 */
      const wantOpen = !!(onlineState.dailyWantId && onlineState.dailyWantOpen && t && t.id === onlineState.dailyWantId);
      onlineState.dailyWantId = '';
      onlineState.dailyWantOpen = false;
      syncOnlineRows(refs.view || document);
      /* 取源中又点了一次高亮行：等曲目真正提交后再展开全屏播放器 */
      if (wantOpen) openSheet();
      if (RP) RP.syncTrack(t);
      syncAlbumPlayBtn();
      syncLocateFab();
      paintAbContinue();
      paintVlCont();
      /* 用户主动点开视频集才展开播放页；启动恢复上次进度不弹。
         视频直接看画面：不自动弹选集列表，若之前开着（从音频队列过来）则关掉。 */
      if (t.kind === 'video' && !(opt && opt.restored)) {
        if (FM.android) return;   /* 壳内视频交给原生播放器，不展开网页播放页 */
        openSheet();
        if (queueOpen) toggleQueue();
      }
    });
    P.on('kind', applyKind);
    P.on('state', function (playing) { paintState(playing); syncAlbumPlayBtn(); syncLocateFab(); onlineSyncHeroCards(); paintAbContinue(); paintVlCont(); });
    P.on('time', paintTime);
    P.on('time', function () {
      if (refs.sheet && refs.sheet.classList.contains('is-music')) mpPaintLyric(P.media ? P.media.currentTime : 0);
      const nowT = Date.now();
      if (nowT - abContLiveAt >= 1000) { abContLiveAt = nowT; paintAbContinue(true); }
      if (nowT - vlContLiveAt >= 1000) { vlContLiveAt = nowT; paintVlCont(); }
    });
    P.on('rate', paintRate);
    P.on('volume', paintVolume);
    P.on('loop', paintLoop);
    P.on('sleep', paintSleep);
    /* 取直链 / 等首包的过渡：按钮转圈 + 封面呼吸，避免「点了没反应」 */
    P.on('loading', function (on) {
      paintLoading(on);
      if (!on) heroHeartBusy = false;
      /* 取源被静默取消（被新一次加载覆盖 / abort）不会走 track / error：
         加载态一收就撤掉每日推荐的临时高亮与待打开标记，避免高亮卡在没在播的行上 */
      if (!on && onlineState.dailyWantId) {
        onlineState.dailyWantId = '';
        onlineState.dailyWantOpen = false;
        if (onlineState.dailyOpen) syncOnlineRows(refs.view || document);
      }
    });
    /* flv 首次播放要先重封装：盖一层过渡层，转完自动收 */
    P.on('preparing', function (track) { if (track) showTc(track.title); else hideTc(); });
    P.on('tcProgress', function (info) { if (info && info.pct) setTcPct(info.pct); });
    /* 只有确实断网才用统一网络文案；本地文件损坏/编码问题不要误报成断网 */
    P.on('error', function (e) {
      heroHeartBusy = false;
      const m = (e && e.message) ? String(e.message) : '';
      const code = e && e.code;
      hideTc();
      /* 取消是主动行为（切集 / 收起播放页），不是播放故障 */
      if (code === 'aborted') return;
      /* 每日推荐里点的曲目取源失败：撤掉临时高亮，回到真实播放行 */
      if (onlineState.dailyWantId) {
        onlineState.dailyWantId = '';
        onlineState.dailyWantOpen = false;
        if (onlineState.dailyOpen) syncOnlineRows(refs.view || document);
      }
      /* 媒体加载失败：文案由 player 按 el.error.code 区分（编码不支持 / 直链失效） */
      if (code === 'media') { toast(m || '媒体加载失败，请重试或重新扫描', 'warn'); return; }
      /* 明确不支持的格式（ape / wv）：没有解码路径，直接告诉用户换文件 */
      if (code === 'unsupported') {
        const ext = (e && e.ext) ? String(e.ext).toUpperCase() : '';
        toast('不支持' + (ext ? ' ' + ext + ' ' : '该') + '格式，请先转成 mp3 再放进资源库', 'warn');
        return;
      }
      /* 旧安卓壳没有 HLS 模块：直接提示升级 App */
      if (code === 'no-hls') { toast(m || '当前 App 版本不支持电台直播，请更新 App 后再试', 'warn'); return; }
      /* 广播直播线路都不可用 */
      if (code === 'radio') { toast(m || '该台暂不可播，请稍后再试', 'warn'); return; }
      /* 在线音乐：后端给的中文结论（未登录 / 需要会员 / 接口异常）原样提示 */
      if (code === 'online') { toast(m || '在线音乐播放失败，请稍后重试', 'warn'); return; }
      /* 转码相关：格式本身没错，缺的是 ffmpeg 或文件坏了，给的提示要有指向性 */
      if (code === 'no-ffmpeg') {
        if (!ffmpegWarned) {
          ffmpegWarned = true;
          toast('该格式需要 ffmpeg 转换：安装 ffmpeg 或设置 FM_FFMPEG 后重启', 'warn');
        }
        return;
      }
      if (code === 'busy') { toast('服务端正忙，请稍后重试', 'warn'); return; }
      if (code === 'no-encoder') { toast('该格式需要转换成 mp3/mp4 才能播，请用桌面端或服务器模式', 'warn'); return; }
      /* 网盘库取直链/转码失败（未配置、凭据失效、文件不在扫描结果里）：
         服务端给的原话就是结论，别吞成「播放失败」 */
      if (code === 'alist-failed' || code === 'alist-unsupported') {
        toast(m || '网盘播放失败，请检查连接设置后重试', 'warn');
        return;
      }
      if (code === 'ffmpeg-failed' || code === 'bad-format') { toast('转换失败，文件可能已损坏', 'warn'); return; }
      /* 浏览器内 WASM 转码失败（没有 ffmpeg 时的兜底那条路）：把具体原因带出来，
         否则用户只看到「播放失败」，分不清是超时、卡住还是文件不对 */
      if (code === 'client-tc-failed') { toast(m || '这个文件转不了，请先转成 mp3', 'warn'); return; }
      const offline = (typeof navigator !== 'undefined' && navigator.onLine === false) ||
        (FM.fs && FM.fs.link === 'offline');
      if (m === U.NET_FAIL || offline) toast(U.NET_FAIL, 'warn');
      else if (m === '登录已过期，请重新登录') toast(m, 'warn');
      else toast('播放失败，请稍后重试', 'warn');
    });
    P.on('sleepend', function () { toast('定时关闭已生效'); });
    P.on('rewind', function (sec) { toast('已回退 ' + Math.round(sec) + ' 秒'); });
    /* 在线曲目取到直链后才确定是不是试听片段：补画试听角标与行内标记 */
    P.on('trial', function (t) {
      if (!t || !P.current || P.current.id !== t.id) return;
      if (refs.shTrialTag) refs.shTrialTag.hidden = !t.trial;
      mpPaintTags(t);
      syncOnlineRows(refs.view || document);
    });
    P.on('queue', function () { if (queueOpen) renderQueue(); mpOnQueueChange(); if (onlineState.dailyOpen) syncOnlineRows(refs.view || document); onlineSyncHeroCards(); });
    /* 心动模式自动续播取批失败：player 每次失败只通知一次，用户手动下一首可重试 */
    P.on('tailerror', function (e) {
      const msg = (e && e.message) || '请稍后再试';
      toast(msg.indexOf('心动模式') >= 0 ? msg : '心动模式续播失败：' + msg, 'warn');
    });
    /* 切资源库时播放器被清空：播放条收起、播放页关掉 */
    P.on('stop', function () {
      onlineState.dailyWantId = '';
      onlineState.dailyWantOpen = false;
      syncAlbumPlayBtn();
      hideTc();                 /* 切库时停在转码过渡层上会像卡死 */
      if (refs.sheet.classList.contains('open')) closeSheet();
      setCinema(false);
      setPlayerbarVisible(false);
      syncLocateFab();
      refs.pbTitle.textContent = '—';
      refs.pbSub.textContent = '选择一集开始收听';
      refs.pbSub.hidden = false;
      refs.pbTime.textContent = '0:00/0:00';
      refs.pbTime.hidden = false;
      refs.pbKind.hidden = true;
      if (refs.pbLive) refs.pbLive.hidden = true;
      if (refs.pbRadioBadge) refs.pbRadioBadge.hidden = true;
      if (refs.playerbar) refs.playerbar.classList.remove('is-video');
      if (refs.pbQueue) refs.pbQueue.innerHTML = icon('list');
      if (RP) RP.stop();
      paintState(false);
      FM.viz.stop();
      applyPlayingState();
    });

    refs.btnPlay.addEventListener('click', function () { P.toggle(); });
    refs.shPlay.addEventListener('click', function () { P.toggle(); });
    refs.btnPrev.addEventListener('click', function () { stepPrevNext(-1); });
    refs.btnNext.addEventListener('click', function () { stepPrevNext(1); });
    refs.btnBack15.addEventListener('click', function () { P.jumpBy(-15); });
    refs.btnFwd15.addEventListener('click', function () { P.jumpBy(15); });
    refs.shPrev.addEventListener('click', function () { stepPrevNext(-1); });
    refs.shNext.addEventListener('click', function () { stepPrevNext(1); });
    refs.shBack.addEventListener('click', function () { P.jumpBy(-15); });
    refs.shFwd.addEventListener('click', function () { P.jumpBy(15); });
    refs.btnVol.addEventListener('click', function () { P.toggleMute(); });
    refs.btnLoop.addEventListener('click', function () { P.cycleLoop(); toast('播放模式：' + P.loopLabel); });
    if (refs.locateFab) refs.locateFab.addEventListener('click', locateCurrent);

    /* 播放条左侧整块（封面+标题+副标题）点击展开播放详情页；收藏键除外 */
    const pbLeft = refs.playerbar.querySelector('.pb-left');
    if (pbLeft) {
      pbLeft.addEventListener('click', function (e) {
        if (e.target.closest('#pbFav')) return;
        if (!P.current) return;
        /* 壳内视频没有网页播放页可展开：点封面/标题 = 把原生播放器叫回来。
           只是回到界面，别把暂停中的视频硬起播（接着播是播放键的事） */
        if (FM.android && P.current.kind === 'video') {
          if (P.openNative) P.openNative({ autoplay: false });
          return;
        }
        /* 广播：进该台的独立播放页，正在播的回听/直播状态原样带过去 */
        if (openCurrentRadioPage('top')) return;
        openSheet();
        /* 从播放条展开详情页时接着播，别一进去是暂停态 */
        if (!P.playing) P.toggle();
      });
    }

    refs.pbFav.addEventListener('click', toggleFavOfCurrent);
    refs.shFav.addEventListener('click', toggleFavOfCurrent);
    refs.shLoop.addEventListener('click', function () { P.cycleLoop(); toast('播放模式：' + P.loopLabel); });

    refs.btnExpand.addEventListener('click', function () {
      if (openCurrentRadioPage('top')) return;
      openSheet();
    });
    refs.btnCollapse.addEventListener('click', closeSheet);
    refs.btnSheetQueue.addEventListener('click', function () {
      if (openProgramSheetOfCurrent()) return;
      toggleQueue();
    });
    refs.btnQueueClose.addEventListener('click', toggleQueue);
    /* 清空队列：同时把数据库里那份清掉，换设备不会再恢复旧队列 */
    if (refs.btnQueueClear) {
      refs.btnQueueClear.addEventListener('click', function () {
        P.clearQueue();
        renderQueue();
        toast('已清空播放队列');
      });
    }
    /* 手机端播放条上的队列键：队列面板挂在播放页里，先确保播放页打开。
       壳内视频没有网页播放页（画面在原生播放器里），改用「只托队列」的那层容器，
       否则这个键点了毫无反应 */
    refs.pbQueue.addEventListener('click', function () {
      if (FM.android && P.kind === 'video') { openQueueSolo(); return; }
      /* 广播：列表键看该台节目单/回听，不弹只有一个台的播放队列 */
      if (openProgramSheetOfCurrent()) return;
      /* 有声书 / 音乐：和电台一样用独立弹层显示播放列表，不展开全屏播放页 */
      if (P.kind !== 'video') { openQueueSheet(); return; }
      /* 影视保持原来的全屏播放页 + 队列面板 */
      if (!refs.sheet.classList.contains('open')) openSheet();
      if (refs.sheet.classList.contains('open') && !queueOpen) toggleQueue();
    });
    /* 「只托队列」时点面板外的空白处收起：这时整层就只是块遮罩，不做反应很怪 */
    refs.sheet.addEventListener('click', function (e) {
      if (!refs.sheet.classList.contains('queue-solo')) return;
      if (!queueOpen || e.target.closest('#queuePanel')) return;
      toggleQueue();
    });

    refs.btnRate.addEventListener('click', function (e) { rateMenu(e.currentTarget); });
    refs.shRate.addEventListener('click', function (e) { rateMenu(e.currentTarget); });
    refs.shSleep.addEventListener('click', function (e) { sleepMenu(e.currentTarget); });

    /* 移动端播放页专属：操作行（下载/倍速/收藏/更多）+ 控制行（队列/定时）+ 底部专辑卡 */
    refs.shmQueue.addEventListener('click', function () {
      if (openProgramSheetOfCurrent()) return;
      toggleQueue();
    });
    refs.shmSleep.addEventListener('click', function (e) { sleepMenu(e.currentTarget); });
    refs.shmRate.addEventListener('click', function (e) { rateMenu(e.currentTarget); });
    refs.shmFav.addEventListener('click', toggleFavOfCurrent);
    refs.shmLoop.addEventListener('click', function () { P.cycleLoop(); toast('播放模式：' + P.loopLabel); });
    /* 下载整张专辑：进「批量下载」勾选页，比无提示地丢进队列清楚 */
    refs.shmDownload.addEventListener('click', function () {
      const t = P.current;
      if (!t || !t.albumId) return;
      closeSheet();
      go('#/downloads/' + t.albumId + '/more');
    });
    refs.shmMore.addEventListener('click', function (e) { moreMenu(e.currentTarget); });

    refs.shAlbumFav.addEventListener('click', function (e) {
      e.stopPropagation();          /* 别冒泡到卡片，否则一边收藏一边跳走 */
      if (P.current) toggleFavorite(P.current.albumId);
    });

    /* 喜马拉雅播放页（XMPlus 版式）：收起 / 专辑 / ±15 / 播放 / 切集 / 底部五项 */
    if (refs.xpRoot) {
      refs.xpCollapse.addEventListener('click', closeSheet);
      if (refs.xpTitle) {
        refs.xpTitle.addEventListener('click', xpOpenTitlePop);
        refs.xpTitle.addEventListener('keydown', function (e) {
          if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
          if (!xpTitleIsCut()) return;
          e.preventDefault();
          e.stopPropagation();     /* 空格默认会触发全局播放/暂停，标题上只用来展开完整标题 */
          xpOpenTitlePop();
        });
      }
      if (refs.xpTitlePop) refs.xpTitlePop.addEventListener('click', xpCloseTitlePop);
      window.addEventListener('resize', xpScheduleTitleSync);
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(xpScheduleTitleSync);
      refs.xpAlbum.addEventListener('click', openXpAlbum);
      if (refs.xpAnchor) refs.xpAnchor.addEventListener('click', openXpAnchor);
      refs.xpPlay.addEventListener('click', function () { P.toggle(); });
      refs.xpPrev.addEventListener('click', function () { stepPrevNext(-1); });
      refs.xpNext.addEventListener('click', function () { stepPrevNext(1); });
      refs.xpBack.addEventListener('click', function () { P.jumpBy(-15); });
      refs.xpFwd.addEventListener('click', function () { P.jumpBy(15); });
      refs.xpRate.addEventListener('click', function (e) { rateMenu(e.currentTarget); });
      refs.xpSleep.addEventListener('click', function (e) { sleepMenu(e.currentTarget); });
      refs.xpLoop.addEventListener('click', function () { P.cycleLoop(); toast('播放模式：' + P.loopLabel); });
      refs.xpQueue.addEventListener('click', function () { toggleQueue(); });
      refs.xpMore.addEventListener('click', function (e) { moreMenu(e.currentTarget); });
    }
    refs.shAlbumCard.addEventListener('click', openAlbumOfCurrent);
    refs.shAlbumCard.addEventListener('keydown', function (e) {
      if (e.target.closest('#shAlbumFav')) return;   /* 焦点在心形上时别把回车/空格抢走 */
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openAlbumOfCurrent(); }
    });

    mpBind();

    paintRate(P.rate);
    paintVolume(P.volume, P.muted);
    paintLoop(P.loop);
    paintSleep(0);
    if (P.current) paintTrack(P.current);
  }

  /* 专辑收藏态的局部刷新：只改跟这张专辑有关的节点（卡片角标、详情页按钮、播放页 tag / 专辑卡）。
     以前这里是整页 renderAll，收藏一下列表闪一遍、滚动位置也会被顶回去。 */
  function paintAlbumFav(albumId, libId) {
    const active = FM.fs.activeId || '';
    const targetLib = libId || active;
    const model = targetLib === active ? L : (FM.lib.view(targetLib) || L);
    const a = model.album(albumId);
    if (!a) return;
    const on = !!a.fav;
    U.$$('.card').forEach(function (card) {
      if (card.dataset.id !== albumId) return;
      const host = card.closest('[data-browse]');
      const cardLib = card.dataset.browse || card.dataset.lib || (host && host.dataset.browse) || active;
      if (cardLib !== targetLib) return;
      card.classList.toggle('fav', on);
      const cover = card.querySelector('.card-cover');
      const badge = card.querySelector('.card-fav');
      if (on && cover && !badge && !card.closest('.home-page')) {
        const sp = document.createElement('span');
        sp.className = 'card-fav';
        sp.title = '已收藏';
        sp.innerHTML = icon('heart-fill');
        cover.appendChild(sp);
      } else if (!on && badge) {
        badge.remove();
      }
    });
    /* 专辑详情页那一排按钮里的「收藏 / 已收藏」 */
    U.$$('[data-act="fav"]').forEach(function (btn) {
      if (btn.dataset.id !== albumId) return;
      if ((btn.dataset.lib || active) !== targetLib) return;
      btn.classList.toggle('danger', on);
      btn.innerHTML = icon(on ? 'heart-fill' : 'heart') + (on ? '已收藏' : '收藏');
    });
  }

  /* 收藏变动后的收尾：侧栏计数、收藏页成员、播放条与播放页的心。
     只有「按收藏筛出来的页面」才需要真的重画，其余全靠局部更新 */
  function afterFavChange(albumId, trackId, libId) {
    renderNav();
    if (state.view === 'fav' || state.view === 'favTracks' || (state.view === 'me' && meTab === 'fav')) renderMainKeepScroll();
    const cur = P.current;
    /* 只刷心，不碰封面/进度/时长：整条 paintTrack 会把进度条归零重画 */
    if (cur && (!libId || libId === FM.fs.activeId) && ((albumId && cur.albumId === albumId) || (trackId && cur.id === trackId))) paintFavState(cur);
  }

  /* 进库后把其它库的收藏从后端同步到本地镜像（跨库浏览的心形、「我的收藏」聚合要用）；
     真有变化才重绘，避免每次进库无意义闪一下 */
  let otherFavsSeq = 0;
  function syncOtherLibFavs() {
    if (!FM.fs.refreshOtherLibFavs) return;
    const seq = ++otherFavsSeq;
    FM.fs.refreshOtherLibFavs().then(function (changed) {
      if (!changed || seq !== otherFavsSeq) return;
      if (state.view === 'fav' || state.view === 'favTracks' || state.view === 'me' ||
          state.view === 'audiobook' || state.view === 'video' || state.view === 'album') {
        renderMainKeepScroll();
      }
      renderNav();
    }).catch(function () {});
  }

  /* 收藏：跟数据库/用户走，先乐观更新，写失败再回滚；同专辑在途时忽略连点。
     跨库只读浏览里的专辑按它所在库读写，别记到活动库头上 */
  const favPending = new Set();
  function favTarget(libId) {
    const active = FM.fs.activeId || '';
    const id = libId || active;
    if (!id) return null;
    if (id === active) return { libId: active, model: L };
    const m = FM.lib.view(id);
    return m ? { libId: id, model: m } : null;
  }
  function toggleFavorite(albumId, libId) {
    const t = favTarget(libId);
    const a = t && t.model.album(albumId);
    if (!a) return;
    const pkey = t.libId + '\u0001' + albumId;
    if (favPending.has(pkey)) return;
    const next = !a.fav;
    favPending.add(pkey);
    a.fav = next;
    /* 先发起写入：本地镜像同步更新后，心形 / 侧栏计数 / 收藏页重绘才读得到新状态 */
    const done = FM.fs.setFav(albumId, next, t.libId);
    toast(next ? '已加入收藏' : '已取消收藏');
    paintAlbumFav(albumId, t.libId);
    afterFavChange(albumId, null, t.libId);
    done.then(function (ok) {
      if (ok) return;
      a.fav = !next;
      toast('收藏失败，请稍后重试', 'warn');
      paintAlbumFav(albumId, t.libId);
      afterFavChange(albumId, null, t.libId);
    }).catch(function () {}).then(function () { favPending.delete(pkey); });
  }

  /* 播放器手里的曲目可能是重新扫描前的旧对象：一起改掉，播放条/播放页才不会各说各话 */
  function syncTrackFav(trackId, fav) {
    if (P.current && P.current.id === trackId) P.current.fav = fav;
    P.queue.forEach(function (q) { if (q.id === trackId) q.fav = fav; });
  }

  /* 播放条/全屏页的心：收藏的是「这一集」，不是专辑 */
  const trackFavPending = new Set();
  function toggleTrackFav(trackId) {
    const t = L.track(trackId);
    if (!t || trackFavPending.has(trackId)) return;
    const next = !t.fav;
    trackFavPending.add(trackId);
    t.fav = next;
    syncTrackFav(trackId, next);
    toast(next ? '已收藏这一' + (isMusicLib(FM.fs.activeId) ? '首' : '集') : '已取消收藏');
    /* 先发起写入：favTrackIds 在调用瞬间就同步更新了，侧栏「我的收藏」计数才对得上 */
    const done = FM.fs.setFavTrack(trackId, next);
    afterFavChange(null, trackId);
    done.then(function (ok) {
      if (ok) return;
      t.fav = !next;
      syncTrackFav(trackId, !next);
      toast('收藏失败，请稍后重试', 'warn');
      afterFavChange(null, trackId);
    }).catch(function () {}).then(function () { trackFavPending.delete(trackId); });
  }

  function toggleFavOfCurrent() {
    const t = P.current;
    if (!t) return;
    toggleTrackFav(t.id);
  }

  /* 档位显示：整数补一位小数，1 → 1.0x、1.25 → 1.25x */
  function fmtRate(r) { return (r % 1 === 0 ? r.toFixed(1) : String(r)) + 'x'; }

  /* 倍速菜单：只列档位，当前档高亮打勾（参考 B 站的紧凑弹出层） */
  function rateMenu(anchor) {
    const items = P.RATES.map(function (r) {
      const on = Math.abs(r - P.rate) < 0.001;
      return {
        label: fmtRate(r),
        cls: on ? 'active' : '',
        right: on ? 'check' : '',
        onClick: function () { if (on) return; P.setRate(r); toast('倍速 ' + fmtRate(r)); }
      };
    });
    openMenu(anchor, items, { cls: 'menu-rate', noIcon: true });
  }

  function sleepMenu(anchor) {
    const opts = [15, 30, 45, 60, 90];
    const auto = P.autoSleep || {};
    /* 电台播放（直播/回听）没有「本集播完」语义，不提供该档 */
    const isRadio = !!(P.current && P.current.radio);
    const items = opts.map(function (m) {
      return {
        label: m + ' 分钟后暂停', icon: 'moon',
        onClick: function () { P.setSleep(m); toast('将在 ' + m + ' 分钟后暂停'); }
      };
    });
    items.push({ sep: true });
    if (!isRadio) {
      items.push({
        label: '本集播完暂停', icon: 'moon',
        cls: P.sleepMode === 'chapter' ? 'active' : '',
        right: P.sleepMode === 'chapter' ? 'check' : '',
        onClick: function () { P.setSleepChapter(); toast('本集播完后暂停'); }
      });
    }
    items.push({
      label: (auto.on ? '关闭' : '开启') + '每晚 ' + (auto.from || '22:00') + '–' + (auto.to || '07:00') + ' 自动定时',
      icon: 'clock',
      onClick: function () {
        const on = !auto.on;
        P.setAutoSleep(on);
        toast(on ? '夜间时段播放时自动定时 30 分钟' : '已关闭自动定时');
      }
    });
    items.push({ sep: true });
    items.push({ label: '关闭定时', icon: 'close', onClick: function () { P.setSleep(0); toast('已关闭定时'); } });
    openMenu(anchor, items);
  }

  /* 播放页「更多」：播放模式已挪到操作行，这里留加入队列 + 标记已听/未听；
     喜马拉雅在线曲目不在本地库，多一项「下载这一集」（壳内可下载时才有） */
  function moreMenu(anchor) {
    const t = P.current;
    if (!t) return;
    const p = (t.xmly || t.yting) ? (FM.xmly && FM.xmly.progressOf ? FM.xmly.progressOf(t.id) : null) : L.progressOf(t.id);
    const items = [
      {
        label: '加入队列', icon: 'list',
        onClick: function () {
          if (!t) return;
          P.addToQueue([t]);
          toast('已加入播放队列');
        }
      }
    ];
    if (t.xmly && !t.yting && canDownload() && FM.xmlyUI && typeof FM.xmlyUI.downloadTracks === 'function') {
      items.push({ label: '下载这一集', icon: 'download', onClick: function () { FM.xmlyUI.downloadTracks([t]); } });
    }
    items.push({ sep: true });
    items.push({ label: p && p.done ? '标记为未听' : '标记为已听', icon: p && p.done ? 'undo' : 'check-circle', onClick: function () { toggleListened(t); } });
    openMenu(anchor, items);
  }

  /* 底部专辑卡：收起播放页再跳专辑详情，否则详情页被播放页盖着 */
  function openAlbumOfCurrent() {
    const t = P.current;
    if (!t || !t.albumId) return;
    closeSheet();
    go('#/album/' + t.albumId);
  }

  /* 当前曲目是广播时：底栏左侧 / 展开键 / F 键都进该台的独立播放页，不再弹通用播放页。
     已经在这个台的页面上就按 where 定位（top 回顶部，programs 滚到节目单），不重复渲染 */
  function openCurrentRadioPage(where) {
    const t = P.current;
    if (!t || !t.radio || !RP) return false;
    const st = radioStationOf(t);
    if (!st || !st.id) return false;
    if (state.view === 'radio' && state.radioId === String(st.id) && !state.q) {
      if (where === 'top' && refs.view && refs.view.scrollTo) refs.view.scrollTo({ top: 0, behavior: 'smooth' });
      else if (where === 'programs') RP.scrollToPrograms();
      return true;
    }
    RP.openStation(st, { autoplay: false });
    return true;
  }

  function openSheet() {
    /* 广播不走通用全屏播放页：统一进电台独立播放页 */
    if (P.current && P.current.radio && openCurrentRadioPage()) return;
    /* 壳内视频由原生播放器负责，网页这层没有画面可展开：
       再打开只会得到一个空的黑页面，返回后还停在暂停态 */
    if (FM.android && P.kind === 'video') return;
    /* 播放页要出画面了，把媒体从 <audio> 换回 <video> */
    P.setAudioOnly(false);
    refs.sheet.classList.add('open');
    refs.sheet.setAttribute('aria-hidden', 'false');
    /* 盖住背景时把背景动画层停掉：它们每帧都在重算，会把视频拖到几帧 */
    document.body.classList.add('sheet-open');
    syncChrome();
    if (P.kind === 'video') { wakeUi(); return; }
    /* 音频播放详情页在壳里锁竖屏：这一页布局只按竖屏排，横过来会挤成一团 */
    if (FM.android && FM.android.lockPortrait) FM.android.lockPortrait(true);
    /* 有声书播放页（本地 / 喜马拉雅）不铺频谱：页面里没有可视化画布 */
    if (FM.viz && sheetAllowsViz()) {
      FM.viz.attach();
      FM.viz.resume();
      FM.viz.start();
    }
    if (refs.sheet.classList.contains('is-music')) mpAfterOpen();
    /* 播放页显示后才能量出标题是否被截断（隐藏时尺寸为 0） */
    if (refs.xpRoot) xpScheduleTitleSync();
  }

  /* 当前播放页是否启用频谱画布：喜马拉雅 / 本地有声书两套页面都没有它 */
  function sheetAllowsViz() {
    return !!refs.sheet && !refs.sheet.classList.contains('is-book') && !refs.sheet.classList.contains('is-xmly');
  }

  /* 壳内视频：画面归原生播放器，网页这层没有播放页可展开，
     但底栏那个「播放列表」还得能用。单独把 sheet 拉起来当容器，
     只留队列面板（样式见 .sheet.queue-solo），点条目照常切集 */
  function openQueueSolo() {
    refs.sheet.classList.add('open', 'queue-solo');
    refs.sheet.setAttribute('aria-hidden', 'false');
    document.body.classList.add('sheet-open');
    syncChrome();
    if (!queueOpen) toggleQueue();
  }

  /* 播放列表弹层（有声书 / 音乐）：和电台节目单弹层共用同一套底部抽屉容器、
     遮罩与层级（openModal 负责点击遮罩 / 返回键收起），只从迷你播放栏的列表键触发，
     不再先展开全屏播放页或把队列面板内嵌进去 */
  function openQueueSheet() {
    const body = U.el('div', { class: 'radio-sheet queue-sheet' });
    body.innerHTML =
      '<div class="rs-grab" aria-hidden="true"></div>' +
      '<div class="rs-tabs queue-sheet-head">' +
        '<h2 class="rs-tab on">播放列表</h2>' +
        '<span class="qs-count" aria-live="polite"></span>' +
      '</div>' +
      '<div class="rs-body queue-sheet-body"></div>';
    const listEl = body.querySelector('.queue-sheet-body');
    const countEl = body.querySelector('.qs-count');
    let offTrack = null;
    let offQueue = null;
    let renderRaf = 0;
    let scrollCurrent = false;

    function rowHtml(t, i, on) {
      const a = t.albumId ? L.album(t.albumId) : null;
      const cover = a ? a.cover : (t.music ? FM.online.picFor(t.image || t.pic || '', '160y160') : '');
      const seedStyle = (a && a.seed != null) ? ' style="' + U.coverVars(a.seed) + '"' : '';
      const initial = U.initials(a ? a.title : (t.title || ''), true);
      let art;
      if (cover) art = '<img class="qs-img" loading="lazy" decoding="async" src="' + esc(cover) + '" alt="">';
      else if (t.radio) art = icon('radio');
      else if (t.kind === 'video') art = icon('video');
      else if (t.music && !t.title) art = icon('music');
      else art = '<span class="qs-char' + (initial.length > 2 ? ' word' : '') + '">' + esc(initial) + '</span>';
      const isIco = !cover && (t.radio || t.kind === 'video');
      let subline;
      if (a) subline = a.title || '';
      else if (t.radio) subline = t.sub ? radioSubText({ sub: t.sub }) : '电台';
      else if (t.music) subline = [t.sub, t.album].filter(Boolean).join(' · ') || '网易云音乐';
      else if (t.kind === 'video') subline = '视频';
      else subline = '';
      const durTxt = t.duration ? fmtT(t.duration) : '';
      return '<button type="button" class="rs-row qs-row' + (on ? ' on-air' : '') + '" data-qs-i="' + i + '">' +
        '<span class="qs-thumb' + (cover ? ' has-photo' : '') + (isIco ? ' is-ico' : '') + '"' + seedStyle + '>' + art + '</span>' +
        '<span class="rs-main">' +
          '<span class="rs-name">' + esc(t.title || '—') + '</span>' +
          (subline ? '<span class="rs-sub"><span class="rs-recent-sub">' + esc(subline) + '</span></span>' : '') +
        '</span>' +
        '<span class="qs-tail">' +
          (on
            ? '<span class="rs-eq" aria-hidden="true"><i></i><i></i><i></i></span><span class="qs-now">正在播放</span>'
            : (durTxt ? '<span class="qs-dur">' + durTxt + '</span>' : '')) +
        '</span>' +
      '</button>';
    }
    function scrollToCurrent() {
      const on = listEl.querySelector('.rs-row.on-air');
      if (on && on.scrollIntoView) on.scrollIntoView({ block: 'center' });
    }
    function render(opts) {
      const o = opts || {};
      const q = P.queue || [];
      const keepTop = o.keepScroll ? listEl.scrollTop : 0;
      if (countEl) countEl.textContent = q.length ? ((P.index + 1) + ' / ' + q.length) : '';
      if (!q.length) {
        listEl.innerHTML = '<div class="rs-state"><span>播放列表为空</span></div>';
        return;
      }
      listEl.innerHTML = q.map(function (t, i) { return rowHtml(t, i, i === P.index); }).join('');
      if (o.keepScroll) listEl.scrollTop = keepTop;
      if (o.focus) scrollToCurrent();
    }
    /* 切歌和队列更新常在同一拍里接连触发：合并到一帧里只重绘一次；
       切歌后把新的当前项滚回视野，单纯队列变化则保留原滚动位置 */
    function scheduleRender(focus) {
      if (focus) scrollCurrent = true;
      if (renderRaf) return;
      renderRaf = requestAnimationFrame(function () {
        renderRaf = 0;
        const focusNow = scrollCurrent;
        scrollCurrent = false;
        if (m.mask.isConnected) render({ keepScroll: !focusNow, focus: focusNow });
      });
    }

    const m = openModal({
      head: false, body: body, cls: 'radio-sheet-modal queue-sheet-modal',
      maskCls: 'radio-sheet-mask', actions: [],
      onClose: function () {
        if (renderRaf) { cancelAnimationFrame(renderRaf); renderRaf = 0; }
        if (offTrack) { offTrack(); offTrack = null; }
        if (offQueue) { offQueue(); offQueue = null; }
      }
    });
    render();
    /* 正在播的那一行滚到可见区域中间，和电台节目单弹层定位当前节目一致 */
    requestAnimationFrame(function () { if (m.mask.isConnected) scrollToCurrent(); });
    /* 弹层开着时自动切下一首 / 队列变化，同步高亮与计数 */
    offTrack = P.on('track', function () { scheduleRender(true); });
    offQueue = P.on('queue', function () { scheduleRender(false); });

    body.addEventListener('click', function (e) {
      const row = e.target.closest('[data-qs-i]');
      if (!row) return;
      const i = parseInt(row.dataset.qsI, 10);
      const q = P.queue || [];
      if (isNaN(i) || i < 0 || i >= q.length) return;
      /* 先收起弹层并解绑监听，再切歌：避免 setQueue 同步触发的 track/queue
         把列表重绘一遍后才关闭，也避免重绘把被点的行节点换掉 */
      m.close();
      P.setQueue(q, i, { autoplay: true });
    });
    return m;
  }

  function closeSheet() {
    if (FM.android && FM.android.fullscreenOn) FM.android.fullscreen(false);
    /* 收起播放页就放开方向锁，列表页照旧跟随系统重力感应 */
    if (FM.android && FM.android.lockPortrait) FM.android.lockPortrait(false);
    setCinema(false);
    hideUiNow();
    /* 先摘掉「只托队列」的标记：下面的 toggleQueue 会回头调 closeSheet，不摘会互相递归 */
    refs.sheet.classList.remove('queue-solo');
    refs.sheet.classList.remove('open');
    refs.sheet.classList.remove('mp-open');
    refs.sheet.classList.remove('mp-lrc-open');
    if (mpLrcSetModal) { try { mpLrcSetModal.close(); } catch (e) {} mpLrcSetModal = null; }
    mpSwipeReset(true);
    if (dvOverlayKind) dvEndSheetOverlay();
    dvDrag = null;
    xpCloseTitlePop();
    mpPanelOpen = false;
    mpLrcOpen = false;
    refs.sheet.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('sheet-open');
    syncChrome();
    if (queueOpen) toggleQueue();
    FM.viz.stop();
    /* 画面看不见了：换成 <audio> 继续放声音，别再解码视频轨道 */
    P.setAudioOnly(true);
    /* audio 元素一旦被 WebAudio 接管过，上下文处于挂起状态就没声音了 */
    FM.viz.resume();
  }

  function toggleQueue() {
    queueOpen = !queueOpen;
    refs.queuePanel.hidden = !queueOpen;
    refs.queuePanel.classList.toggle('open', queueOpen);
    refs.sheet.classList.toggle('queue-open', queueOpen);
    if (queueOpen) { mpSwipeReset(false); renderQueue(); }
    /* 面板收起后别再留一层空的播放页：只有「只托队列」那种才需要连容器一起收 */
    else if (refs.sheet.classList.contains('queue-solo')) closeSheet();
  }

  function renderQueue() {
    const q = P.queue;
    const head = refs.queuePanel.querySelector('.queue-head strong');
    if (head) head.textContent = P.kind === 'video' ? '选集' : '播放队列';
    refs.queueCount.textContent = q.length ? (P.index + 1) + ' / ' + q.length : '空';
    refs.sheetQueue.innerHTML = q.map(function (t, i) {
      const on = i === P.index;
      const a = t.albumId ? L.album(t.albumId) : null;
      const cover = a ? a.cover : (t.music ? FM.online.picFor(t.image || t.pic || '', '160y160') : '');
      const seedStyle = (a && a.seed != null) ? ' style="' + U.coverVars(a.seed) + '"' : '';
      const initial = U.initials(a ? a.title : (t.title || ''), true);
      const art = cover
        ? '<img class="cover-img" loading="lazy" decoding="async" src="' + esc(cover) + '" alt="">'
        : (t.radio ? icon('radio')
          : (t.kind === 'video' ? icon('video')
            : (t.music && !t.title ? icon('music')
              : '<span class="q-char' + (initial.length > 2 ? ' word' : '') + '">' + esc(initial) + '</span>')));
      const isIco = !cover && (t.radio || t.kind === 'video');
      const albumTitle = a ? a.title
        : (t.radio ? (t.sub ? radioSubText({ sub: t.sub }) : '电台')
          : (t.music ? (t.sub || '网易云音乐')
            : (t.kind === 'video' ? '视频' : '')));
      const durTxt = t.duration ? fmtT(t.duration) : '';
      const subline = [albumTitle, durTxt].filter(Boolean).join(' · ');
      const vid = t.kind === 'video' ? '<span class="tk-flag vid">' + icon('video') + '视频</span>' : '';
      return '<div class="q-item' + (on ? ' on' : '') + '" data-qi="' + i + '">' +
        '<span class="q-thumb' + (cover ? ' has-photo' : '') + (isIco ? ' is-ico' : '') + '"' + seedStyle + '>' + art + '</span>' +
        '<div class="q-meta">' +
          '<span class="q-line">' + vid + '<span class="q-name" title="' + esc(t.title) + '">' + esc(t.title) + '</span></span>' +
          (subline ? '<span class="q-subline">' + esc(subline) + '</span>' : '') +
        '</div>' +
        '<span class="q-tail">' +
          (on
            ? '<span class="q-eq" aria-hidden="true"><i></i><i></i><i></i></span><span class="q-now">正在播放</span>'
            : (durTxt ? '<span class="q-dur">' + durTxt + '</span>' : '')) +
        '</span>' +
      '</div>';
    }).join('') || '<div class="empty" style="padding:40px 10px"><p>队列为空</p></div>';
  }

  refsQueueClick();
  function refsQueueClick() {
    document.addEventListener('click', function (e) {
      const item = e.target.closest('.q-item');
      if (!item) return;
      const i = parseInt(item.dataset.qi, 10);
      if (isNaN(i)) return;
      P.setQueue(P.queue, i, { autoplay: true });
      /* 「只托队列」那层选完就收：壳内视频接下来由原生播放器接管 */
      if (refs.sheet.classList.contains('queue-solo')) closeSheet();
    });
  }

  /* ── 进度条拖动 ── */
  function bindScrubs() {
    /* 窄屏顶部细进度线：self 表示容器本身就是轨道 */
    setupScrub(refs.pbProgress, {
      self: true,
      seek: r => P.seekRatio(r),
      preview: (r, text) => { refs.pbProgressTip.textContent = text; refs.pbProgressTip.style.setProperty('--tipx', (r * 100) + '%'); }
    });
    setupScrub(refs.pbScrub, {
      seek: r => P.seekRatio(r),
      preview: (r, text) => { refs.pbTip.textContent = text; refs.pbTip.style.setProperty('--tipx', (r * 100) + '%'); }
    });
    setupScrub(refs.shScrub, {
      seek: r => P.seekRatio(r),
      preview: (r, text) => { refs.shTip.textContent = text; refs.shTip.style.setProperty('--tipx', (r * 100) + '%'); }
    });
    setupScrub(refs.xpScrub, {
      seek: r => P.seekRatio(r),
      preview: (r, text) => { refs.xpTip.textContent = text; refs.xpTip.style.setProperty('--tipx', (r * 100) + '%'); }
    });
    setupScrub(refs.mpLrcScrub, {
      seek: r => P.seekRatio(r),
      preview: null
    });
    setupScrub(refs.volScrub, {
      vertical: true, self: true, holder: '.vol-wrap',
      seek: r => P.setVolume(r),
      preview: null,
      live: r => P.setVolume(r)
    });
    setupScrub(refs.vScrub, {
      seek: r => P.seekRatio(r),
      preview: (r, text) => { refs.vTip.textContent = text; refs.vTip.style.setProperty('--tipx', (r * 100) + '%'); }
    });
    setupScrub(refs.vVolScrub, {
      vertical: true, self: true, holder: '.vol-wrap',
      seek: r => P.setVolume(r),
      preview: null,
      live: r => P.setVolume(r)
    });
  }

  function setupScrub(root, opt) {
    if (!root) return;
    /* self：容器本身就是轨道（竖向音量条）；vertical：按 Y 取比例，底大顶小 */
    const track = opt.self ? root : root.querySelector('.scrub-track');
    const holder = opt.holder ? root.closest(opt.holder) : null;
    let dragging = false;
    function ratioAt(e) {
      const r = track.getBoundingClientRect();
      if (opt.vertical) return U.clamp(1 - (e.clientY - r.top) / Math.max(1, r.height), 0, 1);
      return U.clamp((e.clientX - r.left) / Math.max(1, r.width), 0, 1);
    }
    function apply(r) {
      root.style.setProperty('--p', (r * 100) + '%');
      if (opt.preview) {
        const d = P.media.duration || 0;
        opt.preview(r, d ? fmtT(d * r) : '--:--');
      }
    }
    /* 收尾统一走这里：鼠标在轨道外抬起、或指针捕获失败时也要能复位，
       否则 dragging/scrubbing 会卡在 true（进度时间不再刷新） */
    function endDrag(e, commit) {
      if (!dragging) return;
      dragging = false;
      scrubbing = false;
      root.classList.remove('dragging');
      if (holder) holder.classList.remove('dragging');
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onCancel);
      if (!commit) return;
      const r = ratioAt(e);
      opt.seek && opt.seek(r);
      if (opt.live) opt.live(r);
    }
    function onUp(e) { endDrag(e, true); }
    function onCancel() { endDrag(null, false); }

    root.addEventListener('pointerdown', function (e) {
      dragging = true;
      scrubbing = true;
      root.classList.add('dragging');
      if (holder) holder.classList.add('dragging');      /* 竖向音量：拖动时弹层别收起来 */
      /* 捕获只是"锦上添花"：拿不到也不影响，收尾靠 document 上的监听 */
      try { root.setPointerCapture && root.setPointerCapture(e.pointerId); } catch (err) {}
      document.addEventListener('pointerup', onUp);
      document.addEventListener('pointercancel', onCancel);
      const r = ratioAt(e);
      apply(r);
      if (opt.live) opt.live(r);
    });
    root.addEventListener('pointermove', function (e) {
      const r = ratioAt(e);
      if (dragging) { apply(r); if (opt.live) opt.live(r); }
      else if (opt.preview) opt.preview(r, (P.media.duration ? fmtT(P.media.duration * r) : '--:--'));
    });
  }

  /* ── 键盘 ── */
  function bindKeys() {
    document.addEventListener('keydown', function (e) {
      const tag = (document.activeElement || {}).tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') {
        if (e.key === 'Escape') {
          if (state.view === 'audiobook' && state.abSearchOpen) { e.preventDefault(); closeAbSearch(); return; }
          document.activeElement.blur();
          /* 弹层里没有文本输入框、只有 range 等控件时（如歌词设置字号滑杆），
             Esc 仍按层关闭，不止是 blur：先收最上层弹层 */
          if (layerStack.length) { e.preventDefault(); layerStack[layerStack.length - 1](); }
        }
        return;
      }
      /* 多选抽屉内的按键由抽屉自己处理（空格激活按钮、方向键滚列表）；挂在 body 的「添加到」菜单也不吃全局快捷键 */
      if (e.target && e.target.closest && (e.target.closest('#odMultiRoot') || (onlineState.dailySel && e.target.closest('.menu-pop')))) return;
      /* 首页自动补扫期间临时切库：播放快捷键全部停用，避免暂停中的曲目被播放/切集到别的库 */
      if (document.body.classList.contains('home-scanning')) return;
      /* 完整标题卡片打开时：Esc 关闭，其余按键一律吞掉，避免空格 / 方向键误触播放操作 */
      if (refs.xpTitlePop && !refs.xpTitlePop.hidden) {
        if (e.key === 'Escape') { e.preventDefault(); xpCloseTitlePop(); }
        else if (e.key === 'Tab') e.preventDefault();
        return;
      }
      /* 「我的」页也显示底部迷你播放条，播放快捷键与其它顶层页保持一致 */
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (P.kind === 'video') wakeUi();
      /* 直播没有进度/快进/倍速概念；电台的上一档/下一档仍可用 N/P 或 Shift+←/→ 切节目队列 */
      const live = !!(P.current && P.current.live);
      const radio = !!(P.current && P.current.radio);
      switch (e.key) {
        case ' ':
          e.preventDefault(); P.toggle(); break;
        case 'ArrowLeft':
          if (e.shiftKey) { stepPrevNext(-1); break; }
          if (live) break;
          e.preventDefault(); P.jumpBy(-15);
          break;
        case 'ArrowRight':
          if (e.shiftKey) { stepPrevNext(1); break; }
          if (live) break;
          e.preventDefault(); P.jumpBy(15);
          break;
        case 'ArrowUp':
          e.preventDefault(); P.setVolume(Math.min(1, P.media.volume + 0.05)); break;
        case 'ArrowDown':
          e.preventDefault(); P.setVolume(Math.max(0, P.media.volume - 0.05)); break;
        case 'n': case 'N': if (!live || radio) stepPrevNext(1); break;
        case 'p': case 'P': if (!live || radio) stepPrevNext(-1); break;
        case 'm': case 'M': P.toggleMute(); break;
        case 'f': case 'F':
          if (radio) { openCurrentRadioPage('top'); break; }
          refs.sheet.classList.contains('open') ? closeSheet() : openSheet(); break;
        case '[': if (!live) { P.cycleRate(-1); toast('倍速 ' + P.rate + 'x'); } break;
        case ']': if (!live) { P.cycleRate(1); toast('倍速 ' + P.rate + 'x'); } break;
        case 'Escape':
          if (layerStack.length) { e.preventDefault(); layerStack[layerStack.length - 1](); break; }
          /* 多选抽屉开着、焦点却漏到 body（按钮被禁用等）时也要能逐层收起：先菜单再抽屉 */
          if (onlineState.dailySel) {
            e.preventDefault();
            if (menuEl) { closeMenu(); onlineDailyFocusAct('add'); break; }
            onlineCloseDailyMulti(true);
            break;
          }
          if (refs.sheet.classList.contains('open') && refs.sheet.classList.contains('is-music') && mpLrcOpen) {
            e.preventDefault(); mpCloseLyrics(); break;
          }
          if (refs.sheet.classList.contains('open') && refs.sheet.classList.contains('is-music') && mpPanelOpen) {
            e.preventDefault(); mpSetPanelOpen(false); break;
          }
          if (cinema) { setCinema(false); break; }
          if (refs.sheet.classList.contains('open')) closeSheet();
          closeMenu(); closeDrawer();
          break;
        case '/':
          e.preventDefault();
          if (state.view === 'audiobook' && !state.q) {
            if (!state.abSearchOpen) { openAbSearch(); break; }
            const abInp = refs.view && refs.view.querySelector('[data-ab-search-input]');
            if (abInp) { abInp.focus(); break; }
          }
          refs.searchInput.focus(); break;
        default: break;
      }
    });
  }

  /* 连接远程后端：口令换 token 写进 remote.json，重载后数据通路切到远端（本地库不动） */
  function openRemoteDialog() {
    const cur = FM.fs.remote;
    const base = U.el('input', { class: 'input', value: cur ? cur.base : '', placeholder: 'http://服务器地址:8080', spellcheck: false });
    const user = U.el('input', { class: 'input', value: 'admin', placeholder: '用户名', autocomplete: 'username', spellcheck: false });
    const pw = U.el('input', { class: 'input', type: 'password', placeholder: '密码（服务器没设密码就留空）', autocomplete: 'current-password' });
    const err = U.el('small', { class: 'drawer-sub', style: { color: '#ff8a65' } });
    const body = U.el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } }, [
      U.el('p', { style: { fontSize: '12px', color: 'var(--dim)', lineHeight: '1.9' },
        text: '服务器上 node tools/serve.js 8080 启动（默认读桌面端的库列表，支持多个目录）。书和音频都留在服务器上，本机只缓存索引。' }),
      base, user, pw,
      U.el('small', { class: 'drawer-sub', text: '连接成功后会重载界面。' }),
      err
    ]);
    openModal({
      title: cur ? '远程服务器设置' : '连接远程服务器',
      body: body,
      actions: (cur ? [{
        label: '断开连接', cls: 'btn-ghost',
        onClick: async function () { await window.fmNative.setRemote(null); location.reload(); return false; }
      }] : []).concat([{
        label: '连接', cls: 'btn-primary',
        onClick: function () { connect(); return false; }
      }])
    });

    async function connect() {
      const b = base.value.trim().replace(/\/+$/, '');
      if (!b) { err.textContent = '先填服务器地址'; return; }
      err.textContent = '连接中…';
      try {
        const r = await fetch(b + '/api/login', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username: (user.value || 'admin').trim(), password: pw.value })
        });
        if (!r.ok) throw new Error(r.status === 401 ? '用户名或密码不正确' : '服务器返回 ' + r.status);
        const data = await r.json();
        await window.fmNative.setRemote({ base: b, token: data.token || '' });
        location.reload();
      } catch (e) {
        err.textContent = (e && e.message === '用户名或密码不正确') ? e.message : U.NET_FAIL;
      }
    }
  }

  /* ── 资源库 ── */
  function sortedLibs(list) {
    return (list || []).slice().sort(function (a, b) {
      return U.naturalCompare(a.name || '', b.name || '') || U.naturalCompare(a.id || '', b.id || '');
    });
  }

  function openLibMenu(anchor) {
    const list = sortedLibs(FM.fs.libs());
    const items = list.map(function (l) {
      const on = l.id === FM.fs.activeId;
      return {
        label: l.name + (l.missing ? '（不可用）' : ''),
        icon: on ? 'check' : (l.missing ? 'moon' : 'folder'),
        cls: on ? 'cur' : '',
        onClick: function () { switchLib(l.id); }
      };
    });
    if (list.length) items.push({ sep: true });
    if (canManageLib()) items.push({ label: '资源库设置…', icon: 'edit', onClick: openLibDrawer });
    if (canManageUsers()) items.push({ label: '用户管理', icon: 'users', onClick: openUserDrawer });
    /* 服务器设置属于主机级配置，只有管理员能看到（同 openSettingsDrawer 的口径） */
    if (canManageLib()) {
      if (FM.android) {
        items.push({ label: '服务器地址…', icon: 'server', onClick: function () { FM.android.openSettings(); } });
      }
      if (FM.fs.desktop) {
        items.push({ label: FM.fs.remote ? '远程服务器设置…' : '连接远程服务器…', icon: 'server', onClick: openRemoteDialog });
      }
    }
    openMenu(anchor, items);
  }

  /* 字幕源（Assrt）配置：仅服务端管理员，token 只写不读，接口只回 configured */
  function openSubsConfigDialog() {
    if (!canConfigAlist()) { toast('只有服务端管理员可以配置字幕源', 'warn'); return; }
    const token = U.el('input', { class: 'input', type: 'password', placeholder: 'Assrt API Token（留空保存 = 清除）', autocomplete: 'off', spellcheck: false });
    const state = U.el('small', { class: 'drawer-sub', text: '读取中…' });
    const err = U.el('small', { class: 'drawer-sub' });
    const body = U.el('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } }, [
      U.el('div', { class: 'field' }, [U.el('label', { text: 'Assrt Token' }), token]),
      U.el('small', { class: 'drawer-sub', text: '在 assrt.net 账号里生成 API Token。只加密保存在服务端，页面不再回显；配置后播放器找不到本地字幕时会自动按片名搜索下载，也可在播放器里手动搜索。' }),
      state, err
    ]);
    async function save() {
      err.textContent = '';
      try {
        const r = await FM.fs.apiFetch('/api/subs/config', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token: token.value.trim() })
        });
        if (!r.ok) { err.textContent = r.status === 403 ? '当前账号无权配置字幕源' : '保存失败（' + r.status + '）'; return false; }
        const j = await r.json();
        state.textContent = j.configured ? '字幕源已配置（Assrt）' : '字幕源未配置';
        token.value = '';
        err.textContent = j.configured ? '已保存' : '已清除';
        toast(j.configured ? '字幕源已保存' : '字幕源已清除', 'ok');
        return false;
      } catch (e) { err.textContent = U.NET_FAIL; return false; }
    }
    openModal({
      title: '字幕源设置',
      body: body,
      actions: [
        { label: '取消', cls: 'btn-ghost' },
        { label: '保存', cls: 'btn-primary', onClick: save }
      ]
    });
    (async function () {
      try {
        const r = await FM.fs.apiFetch('/api/subs/config', { cache: 'no-store' });
        if (!r.ok) { state.textContent = r.status === 403 ? '当前账号无权配置字幕源' : '读取配置失败（' + r.status + '）'; return; }
        const j = await r.json();
        state.textContent = j.configured ? '字幕源已配置（Assrt）' : '字幕源未配置';
      } catch (e) { state.textContent = U.NET_FAIL; }
    })();
  }

  /* ── 设置（顶栏齿轮，桌面端保留）──
     桌面端齿轮打开右侧设置抽屉（宽 420px、全高，点遮罩 / × / Esc 关闭），
     内容复用安卓设置页的 settingsPageSections() 与 settingsRow()；
     手机端顶栏齿轮隐藏，所有设置入口统一收进「我的」页。
     权限 / 显隐口径都来自 settingsGroups()，只维护一处 */
  function openSettingsDrawer() {
    closeMenu();
    const mask = U.el('div', { class: 'settings-drawer-mask' });
    const panel = U.el('div', { class: 'settings-drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': '设置' });
    panel.tabIndex = -1;
    let closed = false;
    const prevFocus = document.activeElement;

    const head = U.el('div', { class: 'settings-drawer-head' });
    head.appendChild(U.el('h2', { class: 'settings-drawer-title', text: '设置' }));
    const x = U.el('button', { class: 'icon-btn', type: 'button', title: '关闭', 'aria-label': '关闭', html: icon('close') });
    x.onclick = function () { close(); };
    head.appendChild(x);

    /* 点具体设置项前先收起抽屉，后续弹窗 / 抽屉不再叠在它上面（与安卓设置页同一口径） */
    const runSetting = function (it) {
      close();
      if (typeof it.onClick === 'function') it.onClick();
    };
    const body = U.el('div', { class: 'settings-drawer-body' }, [buildSettingsPage(runSetting)]);
    panel.append(head, body);
    refs.modalRoot.append(mask, panel);

    /* 键盘焦点留在抽屉内：Tab / Shift+Tab 在首尾可聚焦元素间循环（同 openModal） */
    panel.addEventListener('keydown', function (e) {
      if (e.key !== 'Tab') return;
      const list = Array.prototype.slice.call(panel.querySelectorAll(
        'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'
      )).filter(function (el) { return el.getClientRects().length > 0; });
      if (!list.length) { e.preventDefault(); try { panel.focus({ preventScroll: true }); } catch (err) {} return; }
      const first = list[0], last = list[list.length - 1], active = document.activeElement;
      if (!panel.contains(active)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); return; }
      if (e.shiftKey) {
        if (active === first || active === panel) { e.preventDefault(); last.focus(); }
      } else if (active === last) { e.preventDefault(); first.focus(); }
    });

    /* ESC 关抽屉，但别把上面叠着的确认框一起关掉 */
    function onKey(e) {
      if (e.key !== 'Escape' || closed) return;
      if (refs.modalRoot.querySelector('.modal-mask')) return;
      close();
    }
    function close() {
      if (closed) return;
      closed = true;
      dropLayer(close);
      document.removeEventListener('keydown', onKey);
      mask.classList.remove('show');
      panel.classList.remove('open');
      setTimeout(function () { mask.remove(); panel.remove(); }, 300);
      /* 焦点还给打开抽屉的齿轮（键盘用户不会掉到 body） */
      if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') {
        try { prevFocus.focus({ preventScroll: true }); } catch (e) {}
      }
    }
    pushLayer(close);
    mask.addEventListener('mousedown', function (e) { if (e.target === mask) close(); });
    document.addEventListener('keydown', onKey);
    requestAnimationFrame(function () {
      if (closed) return;
      mask.classList.add('show');
      panel.classList.add('open');
      try { panel.focus({ preventScroll: true }); } catch (e) {}
    });
    /* 与安卓设置页同一口径：打开时静默查一次更新，回来刷新「软件更新」右侧小字 */
    if (FM.android && FM.android.native && FM.android.canUpdate) {
      checkUpdate({}).then(updPaintMenu);
    }
    return { close: close, panel: panel };
  }

  /* ── 在线更新（只有 APK 有）─────────────────────────────
     更新源就是手机连的这台服务器：/api/app/version 扫 out/ 下最新的 APK。
     展开设置菜单静默问一次，有新版本把版本号写在菜单项上；不计费网络下顺手预下载，
     点开弹窗时可能已经是「安装」。下载/校验/安装都在壳里，网页只管展示与文案。 */
  const upd = {
    info: null,      /* /api/app/version 的结果 */
    at: 0,           /* 上次查询时间：60 秒内复用，别每次开菜单都请求 */
    fetching: null,  /* 进行中的请求（连点菜单不重复发） */
    state: null,     /* 原生下载状态（updateState / onUpdateProgress） */
    dialog: null     /* 打开着的更新弹窗 */
  };

  function updCode(v) {
    const p = String(v || '').split('.');
    return (parseInt(p[0], 10) || 0) * 10000 + (parseInt(p[1], 10) || 0) * 100 + (parseInt(p[2], 10) || 0);
  }

  /* 服务端版本必须严格大于当前壳版本才算更新：
     低版本装不上去（INSTALL_FAILED_VERSION_DOWNGRADE），别去撞那个错 */
  function updHasNew() {
    const s = upd.info;
    if (!s || !s.has || !s.code) return false;
    const cur = updCode(appVersion());
    return cur > 0 && s.code > cur;
  }

  function updPct(st) {
    const total = st && st.total > 0 ? st.total : 0;
    if (!total) return 0;
    return Math.max(0, Math.min(100, Math.floor((st.loaded || 0) * 100 / total)));
  }

  /* 进度里的小数位有意义（4.6 MB 和 5 MB 差别不小），fmtSize 只给整数就用这套 */
  function updSize(n) {
    if (!n) return '—';
    const mb = n / 1048576;
    if (mb >= 1) return mb.toFixed(1) + ' MB';
    return Math.max(1, Math.round(n / 1024)) + ' KB';
  }

  /* 菜单项右侧那行小字：版本号 / 下载中 / 待安装，单行显示不折行 */
  function updMenuTail() {
    if (!FM.android.canUpdate) return '需手动安装';
    const s = upd.info, st = upd.state;
    const fresh = updHasNew();
    if (fresh && st && st.version === s.version) {
      if (st.state === 'downloading') return '下载中 ' + updPct(st) + '%';
      if (st.state === 'ready' || st.state === 'installing' || st.state === 'need_permission') return '待安装';
    }
    if (fresh) return '可更新 v' + s.version;
    /* 服务端没放包时也归到「已是最新」：对使用者而言结论一致，不必区分内情 */
    if (s) return '已是最新';
    return '';
  }

  function updPaintMenu() {
    const tailText = updMenuTail();
    /* 设置抽屉（桌面）与「我的」页里的软件更新行都用同一个状态文案 */
    document.querySelectorAll('[data-upd-tail]').forEach(function (n) { n.textContent = tailText; });
  }

  function updFetch(force) {
    if (!(FM.android && FM.android.canUpdate)) return Promise.resolve(null);
    const now = Date.now();
    if (!force && upd.info && now - upd.at < 60000) return Promise.resolve(upd.info);
    if (upd.fetching) return upd.fetching;
    upd.fetching = fetch('/api/app/version', { credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) { upd.info = d || null; upd.at = Date.now(); return upd.info; })
      .catch(function () { return upd.info; })
      .then(function (d) { upd.fetching = null; return d; });
    return upd.fetching;
  }

  /* 静默预下载：查到新版且在不计费网络（Wi-Fi / 以太网）上就先下好。
     失败不打扰用户，状态留在壳里，点开弹窗看得见、可重试。 */
  function updPreDownload(s) {
    if (!s || !s.has) return;
    const st = upd.state;
    /* 下载中/已下好就别重复起任务；失败的也静默留着，等用户点重试 */
    if (st && st.version === s.version && st.state !== 'idle') return;
    let wifi = false;
    try { wifi = !!FM.android.isWifi(); } catch (e) {}
    if (!wifi) return;
    FM.android.downloadApk(s.url, s.version, s.etag || '');
  }

  /* 原生状态 → 网页。下载中每 300ms 一条，弹窗和菜单项跟着刷 */
  function updateProgress(data) {
    if (!data || !data.state) return;
    upd.state = data;
    updPaintMenu();
    if (upd.dialog) upd.dialog.paint();
  }

  function updPullState() {
    try {
      const raw = FM.android.updateState();
      const d = raw ? JSON.parse(raw) : null;
      if (d && d.state) upd.state = d;
    } catch (e) {}
  }

  /* 启动 / 展开菜单共用：查到新版可选弹一次轻提示（同一版本只提示一次） */
  function checkUpdate(opts) {
    const o = opts || {};
    if (!(FM.android && FM.android.canUpdate)) return Promise.resolve(null);
    return updFetch(!!o.force).then(function (s) {
      updPullState();
      if (!updHasNew()) return s;
      updPreDownload(s);
      if (o.notify) {
        try {
          if (localStorage.getItem('fm_upd_notified') === s.version) return s;
          localStorage.setItem('fm_upd_notified', s.version);
        } catch (e) {}
        /* 轻提示直接给出更新入口，不必让用户再找设置菜单 */
        toast('发现新版本 v' + s.version, null, {
          ms: 5000,
          action: { label: '更新', onPick: openUpdateDialog }
        });
      }
      return s;
    });
  }

  function toastLatest(s) {
    if (s == null) { toast('暂时无法检查更新，请检查网络后重试', 'warn'); return; }
    toast('已是最新版本 v' + appVersion());
  }

  /* 点菜单项：手动检查总是回源（服务器上刚放了新包也能立刻看到），
     但本地服务器通常几十毫秒就回来——先弹「检查中」再关掉会闪一下，
     所以给 300ms 宽限：结果先到就只弹 toast（或只弹下载框），不闪。 */
  function onUpdateMenu() {
    if (!FM.android.canUpdate) {
      toast('当前版本不支持在线更新，请手动安装最新版本', 'warn');
      return;
    }
    /* 缓存里已经有新版：不用再等，直接弹（里面能看进度/直接安装） */
    if (upd.info && upd.at && Date.now() - upd.at < 60000 && updHasNew()) {
      openUpdateDialog();
      return;
    }
    let timer = setTimeout(function () {
      timer = null;
      openUpdateDialog();      /* 慢到这么久还没结果：先给个「正在检查」的框 */
    }, 300);
    updFetch(true).then(function (s) {
      if (timer) { clearTimeout(timer); timer = null; }
      updPullState();
      if (updHasNew()) { openUpdateDialog(); return; }
      if (upd.dialog) return;  /* 检查框已经弹出来了：让它自己的收尾逻辑处理 */
      toastLatest(s);
    });
  }

  /* 原因码保持与安卓壳上报的一致（旧壳也会带 checksum / bad_apk），
     只是把语义重叠的两条合并成同一句，不让用户看到两种"校验失败" */
  const UPD_REASON = {
    network: '下载失败，请检查网络后重试',
    space: '存储空间不足，请清理后重试',
    checksum: '安装包校验未通过，请重新下载',
    auth: '登录已过期，请重新登录',
    bad: '服务器上的安装包暂不可用，请稍后重试',
    bad_apk: '安装包校验未通过，请重新下载',
    signature: '安装包签名与当前 App 不一致，请卸载后重装',
    io: '安装包无法打开，请重新下载'
  };

  /* ── 更新弹窗：检查中 / 下载中 / 待安装 / 需要权限 / 失败 都在同一个框里换按钮 ── */
  function openUpdateDialog() {
    if (upd.dialog) { upd.dialog.paint(); return; }
    const current = appVersion();
    const body = U.el('div', { class: 'upd-box' });
    const verBox = U.el('div', { class: 'upd-ver' });
    const sizeBox = U.el('span', { class: 'upd-size' });
    const bar = U.el('i');
    const left = U.el('span');
    const right = U.el('span');
    const note = U.el('p', { class: 'upd-note', text: '' });
    body.appendChild(U.el('div', { class: 'upd-head' }, [verBox, sizeBox]));
    body.appendChild(U.el('div', { class: 'upd-track' }, [bar]));
    body.appendChild(U.el('div', { class: 'upd-meta' }, [left, right]));
    body.appendChild(note);

    const modal = openModal({
      title: '软件更新',
      body: body,
      actions: [],
      onClose: function () { if (upd.dialog && upd.dialog.mask === modal.mask) upd.dialog = null; }
    });
    const foot = modal.box.querySelector('.modal-foot');

    function setActions(list) {
      foot.innerHTML = '';
      list.forEach(function (a) {
        const b = U.el('button', { class: 'btn ' + (a.cls || ''), text: a.label });
        b.onclick = function () {
          let keep = false;
          if (a.onClick) keep = a.onClick() === false;
          if (!keep) modal.close();
        };
        foot.appendChild(b);
      });
    }

    function phaseOf() {
      const s = upd.info || {}, st = upd.state || {};
      /* 服务端明确回了「没有包」也算查完，别一直停在「正在检查」 */
      if (!s.version) return s.has === false ? 'latest' : 'checking';
      if (!updHasNew()) return 'latest';
      if (!st.version || st.version !== s.version) return 'idle';
      const k = st.state;
      if (k === 'downloading') return 'download';
      if (k === 'ready' || k === 'installing') return 'ready';
      if (k === 'need_permission') return 'need';
      if (k === 'failed') return 'error';
      return 'idle';
    }

    function startDownload() {
      const s = upd.info;
      if (!s || !s.version) return false;
      FM.android.downloadApk(s.url, s.version, s.etag || '');
      paint();
      return false;
    }

    function paint() {
      const s = upd.info || {}, st = upd.state || {};
      const phase = phaseOf();
      const total = phase === 'checking' ? 0 : ((st.version === s.version && st.total > 0) ? st.total : (s.size || 0));
      const loaded = phase === 'ready' ? total : (st.version === s.version ? (st.loaded || 0) : 0);
      const pct = phase === 'ready' ? 100 : updPct(st);

      verBox.innerHTML = s.version
        ? '<b>v' + esc(s.version) + '</b><span>当前 v' + esc(current) + '</span>'
        : '<b>正在检查…</b><span>当前 v' + esc(current) + '</span>';
      sizeBox.textContent = total > 0 ? updSize(total) : '';
      bar.style.width = (phase === 'checking' ? 0 : Math.max(phase === 'ready' ? 100 : pct, phase === 'download' ? 2 : 0)) + '%';

      note.textContent = '';
      if (phase === 'checking') { left.textContent = '正在检查更新…'; right.textContent = ''; }
      else if (phase === 'latest') {
        left.textContent = '已是最新版本 v' + current;
        right.textContent = '';
      }
      else if (phase === 'download') {
        left.textContent = '下载中 ' + pct + '%';
        right.textContent = updSize(loaded) + ' / ' + updSize(total);
      } else if (phase === 'ready') {
        left.textContent = st.state === 'installing' ? '已交由系统安装' : '安装包已就绪，安装后将覆盖当前版本';
        right.textContent = updSize(total);
        if (st.state !== 'installing') note.textContent = '安装完成后将自动重启 App';
      } else if (phase === 'need') {
        left.textContent = '需允许安装未知应用';
        right.textContent = '';
        note.textContent = '授权后返回本页，再次点击安装';
      } else if (phase === 'error') {
        left.textContent = UPD_REASON[st.reason] || '下载失败，请重新下载';
        right.textContent = '';
      } else {
        left.textContent = '可下载';
        right.textContent = total > 0 ? updSize(total) : '';
      }

      const acts = [];
      if (phase === 'latest') acts.push({ label: '关闭', cls: 'btn-primary' });
      else if (phase === 'download') acts.push({ label: '取消', onClick: function () { FM.android.cancelUpdate(); } });
      else if (phase === 'idle') acts.push({ label: '下载', cls: 'btn-primary', onClick: startDownload });
      else if (phase === 'ready') {
        if (st.state === 'installing') {
          acts.push({ label: '关闭' });
        } else {
          acts.push({ label: '稍后安装' });
          acts.push({ label: '安装', cls: 'btn-primary', onClick: function () { FM.android.installApk(); return false; } });
        }
      } else if (phase === 'need') {
        acts.push({ label: '关闭' });
        acts.push({ label: '去开启权限', cls: 'btn-primary', onClick: function () { FM.android.installApk(); return false; } });
      } else if (phase === 'error') {
        acts.push({ label: '关闭' });
        acts.push({ label: '重试', cls: 'btn-primary', onClick: startDownload });
      }
      setActions(acts);
    }

    upd.dialog = { mask: modal.mask, paint: paint };

    /* 已有结果就直接按状态画；没有则强制查一次（缓存可能已经过期） */
    updPullState();
    paint();
    if (!upd.info || !updHasNew()) {
      checkUpdate({ force: true }).then(function (s) {
        if (!modal.mask.isConnected) return;
        if (!updHasNew()) {
          /* 不自动关窗：网络慢时「弹一下就消失」很跳，留着给用户看一眼结论 */
          if (!s) {
            left.textContent = '暂时无法检查更新，请检查网络后重试';
            right.textContent = '';
            bar.style.width = '0';
            note.textContent = '';
            setActions([{ label: '关闭', cls: 'btn-primary' }]);
            return;
          }
          paint();
          return;
        }
        updPullState();
        paint();
        const st = upd.state || {};
        if (st.version !== s.version || st.state === 'idle') startDownload();
        else if (st.state === 'failed') startDownload();   /* 上次失败的，点开就续传 */
      });
    } else {
      const st = upd.state || {};
      if (st.version !== upd.info.version || st.state === 'idle') startDownload();
    }
  }

  /* 版本号来源三端不同：Electron 读 app 版本，APK 读壳版本，浏览器读服务端 package.json */
  function appVersion() {
    if (window.fmNative && window.fmNative.version) return String(window.fmNative.version);
    if (FM.android && FM.android.native) { try { return String(FM.android.version() || ''); } catch (e) {} }
    if (FM.fs.server) return String(FM.fs.version || '');
    return '';
  }

  function openAbout() {
    const s = L.stats();
    const lib = FM.fs.active();
    const v = appVersion();
    /* 手机上不显示「运行形态」：App / 移动网页一眼可辨，这行只在桌面端用来区分本地与远程 */
    const form = isPhone() ? ''
      : ((FM.android && FM.android.native) ? '安卓 App'
        : (FM.fs.desktop ? '桌面版'
          : (FM.fs.server ? '网页版 · 直连服务器' : '网页版 · 本地目录')));
    const libText = !lib ? '未选择'
      : (lib.name + (FM.fs.remote ? ' · 远程 ' + remoteHost() : ''));
    /* 「资源库」那行可能带服务器地址 / 库路径，版本号也可能要报给作者：
       手机上只有标了 .selectable 的文字还能长按选中复制（其余界面文字禁选） */
    const body = U.el('div', { class: 'about' });
    body.innerHTML =
      '<div class="about-head">' +
        '<img class="logo-mark about-mark" src="assets/logo-mark.svg" alt="">' +
        '<div class="about-name"><b>星海 FM</b><small>你的私人资源库</small></div>' +
        (v ? '<span class="about-ver selectable">v' + esc(v) + '</span>' : '') +
      '</div>' +
      '<div class="about-rows">' +
        (form ? '<div class="about-row"><span>运行形态</span><b>' + esc(form) + '</b></div>' : '') +
        '<div class="about-row"><span>资源库</span><b class="selectable">' + esc(libText) + '</b></div>' +
        '<div class="about-row"><span>内容</span><b>' + s.albums + ' 个专辑 · ' + s.tracks + ' 集 · ' + fmtS(s.size) + '</b></div>' +
      '</div>' +
      '<p class="about-note">全部音频都留在你自己的磁盘或服务器上，星海 FM 不会上传任何内容。</p>';
    openModal({
      title: '关于',
      body: body,
      actions: [{ label: '关闭', cls: 'btn-primary' }]
    });
  }

  /* 资源库行的两段副文案：路径（远程库不暴露真实路径）与规模（专辑/集/占用）。
     选择弹窗和资源库设置抽屉共用，口径才不会漂。
     网盘库不再印「网盘目录 …」：库名后面已经有「网盘」胶囊，副标题只留规模 */
  function libPathText(l) {
    return (l.fixed || FM.fs.remote) ? '远程资源库' : String(l.path || '').replace(/\\/g, '/');
  }

  function libScaleText(l) {
    if (l.missing) return '';
    /* 当前库用内存里的索引（口径与其它页面一致），其它库读 localStorage 里按库缓存的索引快照；
       从没打开过的库没有缓存，就不显示这一行 */
    if (l.id === FM.fs.activeId && L.albums().length) {
      const s = L.stats();
      return s.albums + ' 个专辑 · ' + s.tracks + ' 集 · ' + fmtS(s.size);
    }
    const idx = FM.db.index(l.id);
    if (!idx || !idx.albums || !idx.albums.length) return '';
    let size = 0;
    FM.lib.indexAlbums(idx).forEach(function (a) { size += a.size || 0; });
    const tracks = (idx.tracks || []).length;
    return idx.albums.length + ' 个专辑' + (tracks ? ' · ' + tracks + ' 集' : '') + (size ? ' · ' + fmtS(size) : '');
  }

  /* 资源库单选行：选中态 / 缺失态 / 规模行都在这里画，弹窗与抽屉复用。
     库路径是纯文字信息，手机上要能长按复制，所以单独标 .selectable（其余界面文字禁选）。
     网盘库：类型胶囊跟在库名后面，不印路径行（网盘目录对用户没意义） */
  function libRowHtml(l) {
    const cur = l.id === FM.fs.activeId;
    const scale = libScaleText(l);
    const isAlist = l.type === 'alist';
    return '<span class="lib-ico">' + icon(l.missing ? 'moon' : ((l.fixed || FM.fs.remote) ? 'library' : 'folder')) + '</span>' +
      '<div class="lib-info"><div class="lib-name"><b>' + esc(l.name) + '</b>' +
      (isAlist ? '<span class="lib-share">网盘</span>' : '') + '</div>' +
      (isAlist ? '' : '<small class="selectable">' + esc(libPathText(l)) + '</small>') +
      (scale ? '<span class="lib-stats">' + esc(scale) + '</span>' : '') +
      (l.missing ? '<em>' + (isAlist ? '网盘连接未配置，请先编辑网盘连接' : '资源库目录不存在，需要重新定位') + '</em>' : '') + '</div>' +
      (l.shared ? '<span class="lib-share">共享</span>' : '') +
      (cur ? '<span class="lib-cur">当前</span>' : '');
  }

  /* 换个资源库：手机首页点 logo 弹出，居中显示当前库 + 其余可选库 */
  function openLibSwitch(onPick, opts) {
    /* opts.browse = 'audiobook' | 'video' | 'music'：浏览库模式——只改该 tab 显示哪个库，不切活动库、不断播；
       其余调用方（选择资源库的真切换入口）保持原行为：先 switchLib 再回调 */
    const browseKey = (opts && opts.browse) || '';
    const curId = browseKey ? (tabBrowseLibId(browseKey) || FM.fs.activeId) : FM.fs.activeId;
    const list = FM.fs.libs();
    const body = U.el('div', { class: 'lib-pick' });
    if (!list.length) {
      body.innerHTML = canManageLib()
        ? '<div class="lib-empty">还没有资源库。点下面的「管理资源库」添加一个放音频的文件夹。</div>'
        : '<div class="lib-empty">还没有资源库，请联系管理员添加。</div>';
      openModal({
        title: '选择资源库',
        body: body,
        actions: (canManageLib()
          ? [{ label: '管理资源库', cls: 'btn-ghost', onClick: function () { openLibDrawer(); } }]
          : []).concat([{ label: '关闭', cls: 'btn-primary' }])
      });
      return;
    }
    const ordered = sortedLibs(list);
    body.innerHTML = '<p class="lib-pick-tip">' + (browseKey
      ? '点一个资源库在本页浏览，不会打断当前播放；点播放时才切到该库'
      : '点其它资源库即可切换') +
      (FM.fs.remote ? '（远程模式，无法在手机上修改资源库）' : '') + '</p>' +
      ordered.map(function (l) {
        return '<div class="lib-row' + (l.id === curId ? ' current' : '') + (l.missing ? ' missing' : '') +
          '" data-lib="' + esc(l.id) + '">' + libRowHtml(l) + '</div>';
      }).join('');
    const m = openModal({
      title: '选择资源库',
      body: body,
      actions: (canManageLib()
        ? [{ label: '管理资源库', cls: 'btn-ghost', onClick: function () { openLibDrawer(); } }]
        : []).concat([{ label: '关闭', cls: 'btn-primary' }])
    });
    body.addEventListener('click', function (e) {
      const row = e.target.closest('.lib-row');
      if (!row) return;
      const id = row.dataset.lib;
      if (!id) return;
      if (!browseKey && id === FM.fs.activeId) return;
      const l = list.filter(function (x) { return x.id === id; })[0];
      if (!l) return;
      if (l.missing) { toast('资源库目录不存在，请先在「管理资源库」里重新定位', 'warn'); return; }
      m.close();
      if (browseKey) {
        FM.store.write('tabLib.' + browseKey, id);
        if (typeof onPick === 'function') { try { onPick(id); } catch (e) {} }
        renderMain();
        return;
      }
      switchLib(id);
      if (typeof onPick === 'function') { try { onPick(id); } catch (e) {} }
    });
  }

  /* 资源库设置：右侧抽屉，不遮住主界面，切库的上下文还在 */
  function openLibDrawer() {
    /* 网页端普通用户：禁用资源库设置页（服务端已对写操作做管理员校验，这里前端再拦一道） */
    if (!canManageLib()) { toast('只有管理员可以管理资源库', 'warn'); return; }
    const list_ = U.el('div', { class: 'lib-list' });
    const mask = U.el('div', { class: 'lib-drawer-mask' });
    const panel = U.el('div', { class: 'lib-drawer' });
    let closed = false;

    const head = U.el('div', { class: 'lib-drawer-head' });
    const titleBox = U.el('div', { class: 'lib-drawer-title' }, [U.el('h3', { text: '资源库设置' })]);
    const x = U.el('button', { class: 'icon-btn', title: '关闭', html: icon('close') });
    x.onclick = function () { close(); };
    head.append(titleBox, x);

    /* 提示区只在真有内容时（远程只读等）才占位，平时不显示 */
    const tips = U.el('div', { class: 'lib-drawer-tips' });
    /* 扫描入口收进资源库设置：只有当前库存在时才需要，扫描前会二次确认 */
    const scanBox = U.el('div', { class: 'lib-scan-box' });
    if (FM.fs.hasSource) {
      const scanBtn = U.el('button', { class: 'lib-scan-btn', type: 'button' });
      scanBtn.innerHTML = icon('refresh') +
        '<span class="lib-scan-txt"><b>重新扫描当前资源库</b>' +
        '<small>仅当资源库里的文件有变化时才需要重新扫描</small></span>';
      scanBtn.addEventListener('click', function () { doScan({ onStart: close }); });
      scanBox.appendChild(scanBtn);
    }
    const body = U.el('div', { class: 'lib-drawer-body' }, [tips, list_, scanBox]);

    const foot = U.el('div', { class: 'lib-drawer-foot' });
    /* 单目录模式、或服务端没开 --allow-lib-edit 时，列表是只读的，不给「添加」 */
    const canAdd = !FM.fs.server || FM.fs.libs().some(function (l) { return !l.fixed; });
    if (FM.fs.remote && !canAdd) {
      tips.appendChild(U.el('div', {
        class: 'lib-drawer-tip',
        text: '无法修改远程资源库。如需修改本地资源库，请先断开远程连接。'
      }));
    }
    /* 移动端不给「添加资源库」：要选主机目录，手机上误触成本高，等回桌面端再加 */
    if (canAdd && !isMobileDevice()) {
      const add = U.el('button', { class: 'btn', html: icon('plus') + '<span>添加资源库</span>' });
      add.onclick = function () { close(); addLibFlow(); };
      foot.appendChild(add);
    }
    /* 网盘库走 /api/alist/config（只改 fm.db，不挂主机目录），不受 --allow-lib-edit 限制 */
    if (canConfigAlist()) {
      const addNet = U.el('button', { class: 'btn btn-ghost', html: icon('plus') + '<span>添加网盘库</span>' });
      addNet.onclick = function () { openAlistConfigDialog(null, draw); };
      foot.appendChild(addNet);
    }
    /* 远端设置入口在资源库菜单里（「远程服务器设置…」），抽屉底部不再重复放一个 */
    const done = U.el('button', { class: 'btn btn-primary', text: '完成' });
    done.onclick = function () { close(); };
    foot.appendChild(done);

    panel.append(head, body, foot);
    refs.modalRoot.append(mask, panel);

    /* ESC 关抽屉，但别把上面叠着的确认框一起关掉 */
    function onKey(e) {
      if (e.key !== 'Escape' || closed) return;
      if (refs.modalRoot.querySelector('.modal-mask')) return;
      close();
    }
    function close() {
      if (closed) return;
      closed = true;
      dropLayer(close);     /* 节点还要留 380ms 播收起动画，但逻辑上已经关了 */
      document.removeEventListener('keydown', onKey);
      mask.classList.remove('show');
      panel.classList.remove('open');
      setTimeout(function () { mask.remove(); panel.remove(); }, 380);
    }
    pushLayer(close);
    mask.addEventListener('mousedown', function (e) { if (e.target === mask) close(); });
    document.addEventListener('keydown', onKey);
    requestAnimationFrame(function () {
      if (closed) return;
      mask.classList.add('show');
      panel.classList.add('open');
    });

    const handle = { close: close, panel: panel };

    function draw() {
      const list = sortedLibs(FM.fs.libs());
      list_.innerHTML = '';
      if (!list.length) {
        list_.innerHTML = '<div class="lib-empty">还没有资源库。添加一个放音频 / 视频的文件夹就能开始。</div>';
        return;
      }
      list.forEach(function (l) {
        const cur = l.id === FM.fs.activeId;
        const row = U.el('div', { class: 'lib-row' + (cur ? ' current' : '') + (l.missing ? ' missing' : '') });
        /* 分组口径按钮：文字写「当前是什么」而不是「点了会变成什么」，
           默认的平铺库显示「一层」，避免被误读成已经启用两层分组。
           只写 fm.db 的元数据、不碰主机目录，所以 fixed 库也允许点 */
        const lm = libDirMode(l);
        const lt = DIR_MODE_LABEL[lm];
        const modeTitle = '目录结构：' + lt[0] + '（' + lt[1] + '）。点击切换';
        /* 目录自动监听：桌面本地库走「更多」菜单；手机 / 网页端（fixed 库）在行上直接给按钮，
           否则默认没开 --allow-lib-edit 时那个菜单根本不出现，用户就没法打开监听。
           网盘库是虚拟目录，主机侧没法 chokidar，行上不给这个胶囊 */
        const showWatchBtn = l.type !== 'alist' && FM.fs.watchSupported && (FM.fs.native || FM.fs.server) &&
          canManageLib() && !l.shared && (FM.android || l.fixed);
        const watchTitle = '目录自动监听：' + (l.watch ? '已开启' : '已关闭') + '。点击' + (l.watch ? '关闭' : '开启');
        row.innerHTML = libRowHtml(l) +
          (canEditGroup()
            ? '<button class="lib-mode' + (lm !== 'flat' ? ' on' : '') + '" type="button" title="' + esc(modeTitle) + '">' +
              esc(lt[0]) + '</button>'
            : '') +
          (showWatchBtn
            ? '<button class="lib-mode lib-watch' + (l.watch ? ' on' : '') + '" type="button" title="' + esc(watchTitle) + '">' +
              (l.watch ? '监听中' : '监听关') + '</button>'
            : '') +
          (l.fixed ? '' : '<button class="icon-btn lib-more" title="更多">' + icon('more') + '</button>');
        const mode = row.querySelector('.lib-mode:not(.lib-watch)');
        if (mode) mode.addEventListener('click', function (e) {
          e.stopPropagation();
          openMenu(e.currentTarget, dirModeItems(l, draw));
        });
        const wbtn = row.querySelector('.lib-watch');
        if (wbtn) wbtn.addEventListener('click', function (e) {
          e.stopPropagation();
          toggleWatchFlow(l, draw);
        });
        const more = row.querySelector('.lib-more');
        if (more) more.addEventListener('click', function (e) { e.stopPropagation(); libRowMenu(e.currentTarget, l, draw, handle); });
        row.addEventListener('click', function (e) {
          if (e.target.closest('.lib-more') || e.target.closest('.lib-mode') || cur) return;
          if (l.missing) {
            toast(l.type === 'alist' ? '网盘连接未配置，请先在「更多」里编辑网盘连接' : '资源库目录不存在，请先重新定位', 'warn');
            return;
          }
          close();
          switchLib(l.id);
        });
        list_.appendChild(row);
      });
    }

    draw();
    return handle;
  }

  function libRowMenu(anchor, l, redraw, modal) {
    const items = [];
    if (l.id !== FM.fs.activeId) {
      items.push({
        label: '切换到此资源库', icon: 'check',
        onClick: function () { if (modal) modal.close(); switchLib(l.id); }
      });
    }
    items.push({ label: '重命名', icon: 'edit', onClick: function () { renameLibFlow(l, redraw); } });
    if (l.type === 'alist' && canConfigAlist() && !l.shared) {
      items.push({ label: '编辑网盘连接…', icon: 'refresh', onClick: function () { openAlistConfigDialog(l, redraw); } });
    }
    if (FM.fs.native) {
      items.push({ label: '重新定位…', icon: 'folder', onClick: function () { relocateFlow(l, redraw); } });
      items.push({ label: '在文件夹中打开', icon: 'folder', onClick: function () { FM.fs.openLib(l.id); } });
    }
    /* 目录自动监听：默认关，按库手动打开；共享来的只读副本不让它替源库做主。
       纯网页本地目录没有主机侧监听，网盘库是虚拟目录也没有，都不给入口 */
    if (l.type !== 'alist' && FM.fs.watchSupported && (FM.fs.native || FM.fs.server) && canManageLib() && !l.fixed) {
      items.push({
        label: l.watch ? '关闭目录自动监听' : '开启目录自动监听',
        icon: l.watch ? 'check' : 'refresh',
        onClick: function () { toggleWatchFlow(l, redraw); }
      });
    }
    /* 共享：仅服务端多用户的管理员、且是自己名下可编辑的库才能指派给别人 */
    if (FM.fs.isAdmin && FM.fs.server && !FM.fs.noAuth && !l.fixed) {
      items.push({ label: '共享资源库', icon: 'share', onClick: function () { openShareDialog(l, redraw); } });
    }
    items.push({ sep: true });
    items.push({
      label: '移除资源库', icon: 'trash', danger: true,
      onClick: function () { removeLibFlow(l, redraw); }
    });
    /* 目录结构三档插在「移除」前面，单独一段标题，不容易误点到下面的红色按钮 */
    if (canEditGroup()) {
      const modeItems = dirModeItems(l, redraw);
      const at = items.length - 2;      // 指向「移除」前面那道分隔线
      items.splice(at, 0, { sep: true });
      items.splice.apply(items, [at + 1, 0].concat(modeItems));
    }
    openMenu(anchor, items);
  }

  /* ── Alist/OpenList 网盘库配置 ──
     凭据只提交给服务端加密落库，界面永不回填密码 / Token；编辑时留空即「不修改」。
     连接测试走只读的 /api/alist/test，保存走 PUT /api/alist/config。 */
  function openAlistConfigDialog(lib, redraw) {
    if (!canConfigAlist()) { toast('只有服务端管理员可以配置网盘库', 'warn'); return; }
    const id = lib ? lib.id : '';
    const editing = !!id;
    const name = U.el('input', { class: 'input', value: lib ? lib.name : '', placeholder: '例如：夸克网盘TV' });
    const host = U.el('input', { class: 'input', placeholder: 'http://服务器地址:5244', spellcheck: false });
    const base = U.el('input', { class: 'input', value: (lib && lib.basePath) || '/', placeholder: '/音乐/有声书', spellcheck: false });
    const username = U.el('input', { class: 'input', placeholder: 'OpenList 用户名', autocomplete: 'off', spellcheck: false });
    const keep = editing ? '留空表示不修改' : '';
    const pw = U.el('input', { class: 'input', type: 'password', placeholder: keep || '密码（与 Token 二选一）', autocomplete: 'new-password' });
    const token = U.el('input', { class: 'input', type: 'password', placeholder: keep || '长期 Token（可选，优先于密码）', autocomplete: 'off' });
    const dirPw = U.el('input', { class: 'input', type: 'password', placeholder: keep || '加密目录密码（可选）', autocomplete: 'off' });
    /* 留空 = 用内置白名单（已知驱动 CDN，如 *.quark.cn）。测试连接会把探测到的
       真实域名填进来，管理员不用自己猜；保存后白名单变更要刷新页面才进 CSP。 */
    const cdn = U.el('input', { class: 'input', value: '', placeholder: '留空使用内置白名单（如 *.quark.cn），逗号分隔', spellcheck: false });
    let cdnInit = '';
    const err = U.el('small', { class: 'drawer-sub', style: { color: '#ff8a65' } });
    const field = function (label, input) {
      return U.el('div', { class: 'field' }, [U.el('label', { text: label }), input]);
    };
    const body = U.el('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } }, [
      field('资源库名称', name), field('OpenList 地址', host), field('网盘根目录', base),
      field('用户名', username), field('密码', pw), field('Token', token),
      field('目录密码', dirPw), field('CDN 白名单', cdn),
      U.el('small', { class: 'drawer-sub', text: '直链由服务端换取后 302 给播放器，媒体字节不经过 fm；改动会立即清掉旧扫描缓存，白名单要在刷新页面后才对播放生效。' }),
      err
    ]);
    const say = function (text, ok) {
      err.textContent = text;
      err.style.color = ok ? 'var(--dim)' : '#ff8a65';
    };
    function form() {
      return {
        libId: id, name: name.value.trim(),
        host: host.value.trim().replace(/\/+$/, ''),
        username: username.value.trim(),
        password: pw.value, token: token.value, dirPassword: dirPw.value,
        base: base.value.trim() || '/',
        cdn: cdn.value.split(/[,，\s]+/).map(function (s) { return s.trim(); }).filter(Boolean)
      };
    }
    async function errText(r) {
      let t = '';
      try { t = await r.text(); } catch (e) {}
      try {
        const j = JSON.parse(t);
        return (j.error && (j.error.message || j.error.code)) || j.reason || t;
      } catch (e) { return t; }
    }
    const post = function (url, method, payload) {
      return FM.fs.apiFetch(url, {
        method: method, headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload)
      });
    };

    const actions = [{ label: '取消', cls: 'btn-ghost' }];
    if (editing) actions.push({
      label: '清除凭据', cls: 'btn-ghost',
      onClick: function () {
        confirmModal({ title: '清除网盘凭据', message: '清除后该库将无法扫描和播放，确定继续？', danger: true })
          .then(function (ok) { if (ok) clear(); });
        return false;
      }
    });
    actions.push({ label: '测试连接', cls: 'btn-ghost', onClick: function () { testConn(); return false; } });
    actions.push({ label: '保存', cls: 'btn-primary', onClick: function () { save(); return false; } });
    const m = openModal({ title: editing ? '网盘连接 · ' + lib.name : '添加网盘库', body: body, actions: actions });

    if (editing) {
      (async function () {
        try {
          const r = await FM.fs.apiFetch('/api/alist/config?libId=' + encodeURIComponent(id), { cache: 'no-store' });
          if (!r.ok) {
            say(r.status === 404 ? '服务端版本过低，请升级后重试' : '读取配置失败（' + r.status + '）');
            return;
          }
          const c = await r.json();
          name.value = c.name || name.value;
          host.value = c.host || '';
          username.value = c.username || '';
          base.value = c.base || '/';
          cdn.value = (c.cdnHosts || []).join(', ');
          cdnInit = cdn.value.trim();
          say(c.hasCredential ? '' : '该库没有可用凭据，请重新输入密码或 Token', !!c.hasCredential);
        } catch (e) { say(U.NET_FAIL); }
      })();
    }

    async function testConn() {
      const f = form();
      if (!f.host) { say('先填 OpenList 地址'); return; }
      if (!f.password && !f.token) { say('测试连接需要重新输入密码或 Token（保存时可留空）'); return; }
      say('正在测试连接…');
      try {
        const r = await post('/api/alist/test', 'POST', f);
        const j = await r.json().catch(function () { return {}; });
        if (!r.ok) { say((j.error && (j.error.message || j.error.code)) || ('连接失败（' + r.status + '）')); return; }
        const bits = [j.serverTitle || 'OpenList'];
        (j.storages || []).forEach(function (s) { bits.push(s.mount + '（' + s.driver + '）'); });
        if (j.rangeOk === false) bits.push('上游不支持 Range');
        if (j.corsOk === false) bits.push('上游无 CORS 头（播放器已按无 CORS 处理）');
        if (!cdn.value.trim() && j.cdnSuggest && j.cdnSuggest.length) cdn.value = j.cdnSuggest.join(', ');
        say('连接正常：' + bits.join(' · '), true);
      } catch (e) { say(U.NET_FAIL); }
    }

    async function save() {
      const f = form();
      if (!f.host) { say('先填 OpenList 地址'); return; }
      if (!editing && !f.password && !f.token) { say('请填密码或 Token'); return; }
      say('正在保存…');
      try {
        const r = await post('/api/alist/config', 'PUT', f);
        if (!r.ok) { say((await errText(r)) || ('保存失败（' + r.status + '）')); return; }
        const j = await r.json().catch(function () { return {}; });
        await FM.fs.refreshLibs();
        if (redraw) redraw();
        m.close();
        const cdnNote = cdn.value.trim() !== cdnInit ? '，刷新页面后新白名单生效' : '';
        toast((editing ? '网盘连接已更新' : '已添加网盘库「' + ((j.view && j.view.name) || f.name) + '」，请重新扫描') + cdnNote);
      } catch (e) { say(U.NET_FAIL); }
    }

    async function clear() {
      try {
        const r = await FM.fs.apiFetch('/api/alist/config?libId=' + encodeURIComponent(id), { method: 'DELETE' });
        if (!r.ok) { say((await errText(r)) || ('清除失败（' + r.status + '）')); return; }
        await FM.fs.refreshLibs();
        if (redraw) redraw();
        m.close();
        toast('已清除网盘凭据');
      } catch (e) { say(U.NET_FAIL); }
    }
  }

  /* ── 共享资源库：把当前库指派给「所有人」或「指定用户」 ──
     顶部只读展示库信息（和资源库设置页一致），下方选范围；选「指定用户」才展开多选。 */
  function openShareDialog(l, redraw) {
    /* 没共享过时默认「所有人」（与原型一致），共享过的按已有配置回填 */
    const cur = l.shares || { targetAll: true, targets: [] };
    const body = U.el('div', { class: 'share-dialog' });
    const info = U.el('div', { class: 'lib-row share-lib' });
    info.innerHTML = libRowHtml(l);
    body.appendChild(info);

    const scope = U.el('div', { class: 'share-scope' });
    scope.innerHTML =
      '<label class="share-opt"><input type="radio" name="share-scope" value="all"' + (cur.targetAll ? ' checked' : '') + '><span>所有人</span></label>' +
      '<label class="share-opt"><input type="radio" name="share-scope" value="users"' + (cur.targetAll ? '' : ' checked') + '><span>指定用户</span></label>';
    body.appendChild(scope);

    const usersBox = U.el('div', { class: 'share-users' + (cur.targetAll ? '' : ' show') });
    const search = U.el('input', { class: 'share-search', placeholder: '搜索用户…' });
    const tools = U.el('div', { class: 'share-tools' });
    tools.innerHTML = '<a data-act="all">全选</a><a data-act="none">清空</a>';
    const userList = U.el('div', { class: 'share-user-list' });
    usersBox.append(search, tools, userList);
    body.appendChild(usersBox);

    scope.addEventListener('change', function () {
      const all = (scope.querySelector('input[value="all"]') || {}).checked;
      usersBox.classList.toggle('show', !all);
    });
    search.addEventListener('input', function () {
      const q = String(search.value || '').trim().toLowerCase();
      userList.querySelectorAll('.share-user').forEach(function (row) {
        row.style.display = row.textContent.toLowerCase().indexOf(q) >= 0 ? '' : 'none';
      });
    });
    tools.addEventListener('click', function (e) {
      const a = e.target.closest('a');
      if (!a) return;
      const on = a.dataset.act === 'all';
      userList.querySelectorAll('input[type="checkbox"]').forEach(function (c) { c.checked = on; });
    });

    const m = openModal({
      title: '共享资源库',
      body: body,
      actions: [
        { label: '取消', cls: 'btn-ghost' },
        {
          label: '保存', cls: 'btn-primary',
          onClick: function () {
            const targetAll = !!(scope.querySelector('input[value="all"]') || {}).checked;
            const ids = [];
            userList.querySelectorAll('input[type="checkbox"]').forEach(function (c) { if (c.checked) ids.push(c.value); });
            if (!targetAll && !ids.length) { toast('请至少选择一个用户', 'warn'); return false; }
            FM.fs.share(l.id, targetAll, ids).then(function () {
              toast(targetAll ? '已共享给所有人' : '已共享给 ' + ids.length + ' 位用户');
              if (redraw) redraw();
              m.close();
            }, function (e) { toast((e && e.message) || '共享失败', 'warn'); });
            return false;      /* 不自动关，等请求回来再关 */
          }
        }
      ]
    });

    (async function () {
      let users = [];
      try {
        const r = await FM.fs.apiFetch('/api/users', { cache: 'no-store' });
        if (r.ok) users = await r.json();
      } catch (e) {}
      /* 已禁用账号不参与指派：即使勾上也登录不了 */
      users = (users || []).filter(function (u) { return !u.disabled; });
      const pre = cur.targets || [];
      userList.innerHTML = users.map(function (u) {
        const on = pre.indexOf(u.id) >= 0;
        return '<label class="share-user"><input type="checkbox" value="' + esc(u.id) + '"' + (on ? ' checked' : '') + '>' +
          '<span>' + esc(u.username) + (u.role === 'admin' ? '<i class="share-role">管理员</i>' : '') + '</span></label>';
      }).join('') || '<div class="share-empty">没有可选的用户</div>';
    })();
  }

  /* ── 用户管理：仅服务端管理员 ──
     列表 + 新增 + 启用/禁用 + 重置密码 + 删除；禁用与删除都要勾选「我已了解」二次确认。 */
  /* 账号规则（与 db.js 的 usernameError / passwordError 保持同一口径） */
  const USERNAME_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
  function usernameError(name) {
    const s = String(name || '');
    if (!s) return '请填写用户名';
    if (!USERNAME_RE.test(s)) return '用户名需字母开头，只能含字母、数字、_ . -，不含空格';
    return '';
  }
  function passwordError(username, password) {
    const p = String(password || '');
    if (p.length < 8) return '密码至少 8 位';
    if (p.length > 128) return '密码最多 128 位';
    if (/^\d+$/.test(p)) return '密码不能是纯数字';
    if (!/\S/.test(p)) return '密码不能全是空白字符';
    const u = String(username || '');
    if (u && p.toLowerCase() === u.toLowerCase()) return '密码不能和用户名相同';
    return '';
  }
  function passwordStrength(pw) {
    const p = String(pw || '');
    if (!p) return { pct: 0, label: '', cls: '' };
    let score = 0;
    if (p.length >= 8) score++;
    if (p.length >= 12) score++;
    if (/[a-z]/.test(p) && /[A-Z]/.test(p)) score++;
    if (/\d/.test(p)) score++;
    if (/[^A-Za-z0-9]/.test(p)) score++;
    let label = '弱', cls = 'weak';
    if (score >= 4) { label = '强'; cls = 'strong'; }
    else if (score >= 2) { label = '中'; cls = 'mid'; }
    /* 纯数字一律按弱处理 */
    if (/^\d+$/.test(p)) { label = '弱'; cls = 'weak'; }
    return { pct: cls === 'strong' ? 100 : (cls === 'mid' ? 66 : 33), label: label, cls: cls };
  }
  const PW_HINT = '至少 8 位，不能是纯数字，不能与用户名相同';
  /* 密码输入框 + 强度条 + 提示；usernameInput 用来实时提示「不能和用户名相同」 */
  function makePasswordField(placeholder, usernameInput) {
    const input = U.el('input', {
      class: 'share-search', type: 'password', placeholder: placeholder,
      autocomplete: 'new-password', 'aria-label': placeholder
    });
    const meter = U.el('div', { class: 'pw-meter' });
    meter.innerHTML = '<i></i>';
    const tip = U.el('div', { class: 'pw-tip', text: PW_HINT });
    function refresh() {
      const pw = String(input.value || '');
      const uname = usernameInput ? String(usernameInput.value || '').trim() : '';
      const fill = meter.querySelector('i');
      if (uname && pw && pw.toLowerCase() === uname.toLowerCase()) {
        if (fill) fill.style.width = '33%';
        meter.className = 'pw-meter weak';
        tip.textContent = '密码不能和用户名相同';
        return;
      }
      if (/^\d+$/.test(pw)) {
        if (fill) fill.style.width = '33%';
        meter.className = 'pw-meter weak';
        tip.textContent = '密码不能是纯数字';
        return;
      }
      const s = passwordStrength(pw);
      if (fill) fill.style.width = s.pct + '%';
      meter.className = 'pw-meter' + (s.cls ? ' ' + s.cls : '');
      tip.textContent = pw ? ('密码强度：' + s.label) : PW_HINT;
    }
    input.addEventListener('input', refresh);
    if (usernameInput) usernameInput.addEventListener('input', refresh);
    refresh();
    return { input: input, meter: meter, tip: tip, refresh: refresh };
  }

  function fmtWhen(iso) {
    if (!iso) return '从未登录';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  /* 「我已了解」勾选式确认框：未勾选时确认按钮禁用 */
  function confirmWithCheckbox(opt) {
    opt = opt || {};
    const body = U.el('div', { class: 'confirm confirm-check' });
    body.appendChild(U.el('span', {
      class: 'confirm-ico' + (opt.danger ? ' danger' : ''),
      html: icon(opt.icon || (opt.danger ? 'trash' : 'moon'))
    }));
    const txt = U.el('div', { class: 'confirm-txt' });
    txt.appendChild(U.el('p', { class: 'confirm-msg', text: opt.message || '' }));
    if (opt.note) txt.appendChild(U.el('p', { class: 'confirm-note', text: opt.note }));
    body.appendChild(txt);
    const ack = U.el('label', { class: 'confirm-ack' });
    const cb = U.el('input', { type: 'checkbox' });
    ack.append(cb, U.el('span', { text: opt.ack || '我已了解' }));
    body.appendChild(ack);

    return new Promise(function (resolve) {
      let settled = false;
      function done(v) { if (settled) return; settled = true; resolve(v); }
      const m = openModal({
        title: opt.title || '请确认',
        body: body,
        actions: [
          { label: opt.cancelText || '取消', cls: 'btn-ghost', onClick: function () { done(false); } },
          {
            label: opt.okText || '确定', cls: opt.danger ? 'danger' : 'btn-primary',
            onClick: function () { if (!cb.checked) return false; done(true); }
          }
        ],
        onClose: function () { done(false); }
      });
      const ok = m.box.querySelector('.modal-foot .btn:last-child');
      if (ok) {
        ok.disabled = true;
        cb.addEventListener('change', function () { ok.disabled = !cb.checked; });
      }
    });
  }

  /* 新增用户：用户名 / 密码 / 确认密码 + 可访问资源库多选（复用共享机制） */
  function openCreateUserDialog(onDone) {
    const body = U.el('div', { class: 'user-form' });
    const userIn = U.el('input', { class: 'share-search', placeholder: '用户名', autocomplete: 'off', 'aria-label': '用户名' });
    const uHint = U.el('div', { class: 'pw-tip', text: '字母开头，不含空格，区分大小写' });
    const pwField = makePasswordField('密码（至少 8 位）', userIn);
    const pw2In = U.el('input', { class: 'share-search', type: 'password', placeholder: '再次输入密码', autocomplete: 'new-password', 'aria-label': '再次输入密码' });
    body.append(userIn, uHint, pwField.input, pwField.meter, pwField.tip, pw2In);

    const libs = FM.fs.libs().filter(function (l) { return !l.shared; });
    const libWrap = U.el('div', { class: 'user-lib-box' });
    libWrap.innerHTML = '<div class="user-label">可访问的资源库</div>';
    const libList = U.el('div', { class: 'user-lib-list' });
    if (libs.length) {
      libList.innerHTML = libs.map(function (l) {
        return '<label class="user-lib"><input type="checkbox" value="' + esc(l.id) + '">' +
          '<span>' + esc(l.name) + '<i>只读</i></span></label>';
      }).join('');
    } else {
      libList.innerHTML = '<div class="share-empty">暂无可指派的资源库</div>';
    }
    libWrap.appendChild(libList);
    body.appendChild(libWrap);

    const m = openModal({
      title: '新增用户',
      body: body,
      actions: [
        { label: '取消', cls: 'btn-ghost' },
        {
          label: '创建', cls: 'btn-primary',
          onClick: function () {
            const username = String(userIn.value || '').trim();
            const pw = String(pwField.input.value || '');
            const uErr = usernameError(username);
            if (uErr) { toast(uErr, 'warn'); return false; }
            const pErr = passwordError(username, pw);
            if (pErr) { toast(pErr, 'warn'); return false; }
            if (pw !== String(pw2In.value || '')) { toast('两次输入的密码不一致', 'warn'); return false; }
            const ids = [];
            libList.querySelectorAll('input[type="checkbox"]').forEach(function (c) { if (c.checked) ids.push(c.value); });
            const ok = m.box.querySelector('.modal-foot .btn:last-child');
            if (ok) ok.disabled = true;      /* 防重复提交 */
            FM.fs.createUser(username, pw, ids).then(function (res) {
              toast('已新增用户「' + username + '」');
              if (onDone) onDone(res);
              m.close();
            }, function (e) {
              if (ok) ok.disabled = false;
              toast((e && e.message) || '新增用户失败', 'warn');
            });
            return false;      /* 等请求回来再关 */
          }
        }
      ]
    });
  }

  /* 重置密码：管理员给某个用户设新密码；旧会话会被 token_version 自增踢下线 */
  function openResetPasswordDialog(u, onDone) {
    const body = U.el('div', { class: 'user-form' });
    body.appendChild(U.el('div', { class: 'user-label', text: '为「' + u.username + '」设置新密码' }));
    body.appendChild(U.el('div', { class: 'confirm-note', text: '重置后该用户所有已登录会话将立即失效。' }));
    const pwField = makePasswordField('新密码（至少 8 位）', null);
    const pw2In = U.el('input', { class: 'share-search', type: 'password', placeholder: '再次输入新密码', autocomplete: 'new-password', 'aria-label': '再次输入新密码' });
    body.append(pwField.input, pwField.meter, pwField.tip, pw2In);

    const m = openModal({
      title: '重置密码',
      body: body,
      actions: [
        { label: '取消', cls: 'btn-ghost' },
        {
          label: '重置', cls: 'btn-primary',
          onClick: function () {
            const pw = String(pwField.input.value || '');
            const pErr = passwordError(u.username, pw);
            if (pErr) { toast(pErr, 'warn'); return false; }
            if (pw !== String(pw2In.value || '')) { toast('两次输入的密码不一致', 'warn'); return false; }
            const ok = m.box.querySelector('.modal-foot .btn:last-child');
            if (ok) ok.disabled = true;
            FM.fs.resetUserPassword(u.id, pw).then(function (res) {
              toast('已重置「' + u.username + '」的密码');
              if (onDone) onDone(res);
              m.close();
            }, function (e) {
              if (ok) ok.disabled = false;
              toast((e && e.message) || '重置密码失败', 'warn');
            });
            return false;
          }
        }
      ]
    });
  }

  function openUserDrawer() {
    if (!canManageUsers()) { toast('只有管理员可以管理用户', 'warn'); return; }
    const list_ = U.el('div', { class: 'user-list' });
    const mask = U.el('div', { class: 'lib-drawer-mask' });
    const panel = U.el('div', { class: 'lib-drawer user-drawer' });
    let closed = false;

    const head = U.el('div', { class: 'lib-drawer-head' });
    const titleBox = U.el('div', { class: 'lib-drawer-title' });
    titleBox.append(U.el('h3', { text: '用户管理' }), U.el('div', { class: 'user-count', text: '加载中…' }));
    const x = U.el('button', { class: 'icon-btn', title: '关闭', html: icon('close') });
    x.onclick = function () { close(); };
    head.append(titleBox, x);

    const body = U.el('div', { class: 'lib-drawer-body' }, [list_]);
    const foot = U.el('div', { class: 'lib-drawer-foot' });
    const add = U.el('button', { class: 'btn btn-primary', html: icon('plus') + '<span>新增用户</span>' });
    add.onclick = function () { openCreateUserDialog(apply); };
    const done = U.el('button', { class: 'btn', text: '完成' });
    done.onclick = function () { close(); };
    foot.append(add, done);

    panel.append(head, body, foot);
    refs.modalRoot.append(mask, panel);

    function onKey(e) {
      if (e.key !== 'Escape' || closed) return;
      if (refs.modalRoot.querySelector('.modal-mask')) return;
      close();
    }
    function close() {
      if (closed) return;
      closed = true;
      dropLayer(close);     /* 节点还要留 380ms 播收起动画，但逻辑上已经关了 */
      document.removeEventListener('keydown', onKey);
      mask.classList.remove('show');
      panel.classList.remove('open');
      setTimeout(function () { mask.remove(); panel.remove(); }, 380);
    }
    pushLayer(close);
    mask.addEventListener('mousedown', function (e) { if (e.target === mask) close(); });
    document.addEventListener('keydown', onKey);
    requestAnimationFrame(function () {
      if (closed) return;
      mask.classList.add('show');
      panel.classList.add('open');
    });

    function apply(res) {
      if (res && Array.isArray(res.users)) draw(res.users);
      else refresh();
    }

    async function refresh() {
      list_.innerHTML = '<div class="user-loading">加载中…</div>';
      try { draw(await FM.fs.listUsers()); }
      catch (e) { list_.innerHTML = '<div class="lib-empty">' + esc((e && e.message) || '读取用户失败') + '</div>'; }
    }

    function draw(users) {
      const sub = titleBox.querySelector('.user-count');
      if (sub) sub.textContent = users.length + ' 个账号';
      list_.innerHTML = '';
      if (!users.length) {
        list_.innerHTML = '<div class="lib-empty">还没有用户，点下方「新增用户」。</div>';
        return;
      }
      const enabledAdmins = users.filter(function (u) { return u.role === 'admin' && !u.disabled; }).length;
      users.forEach(function (u) {
        const self = u.id === FM.fs.uid;
        const lastAdmin = u.role === 'admin' && !u.disabled && enabledAdmins <= 1;
        const row = U.el('div', { class: 'user-row' + (u.disabled ? ' off' : '') });
        row.innerHTML =
          '<span class="user-avatar">' + esc((u.username || '?').slice(0, 1).toUpperCase()) + '</span>' +
          '<div class="user-info"><b>' + esc(u.username) + '</b>' +
            '<small>' + esc(fmtWhen(u.lastLoginAt)) + '</small></div>' +
          '<span class="user-role' + (u.role === 'admin' ? ' admin' : '') + '">' + (u.role === 'admin' ? '管理员' : '普通') + '</span>' +
          '<span class="user-state' + (u.disabled ? ' off' : '') + '">' + (u.disabled ? '已禁用' : '已启用') + '</span>';
        const ops = U.el('div', { class: 'user-ops' });
        const toggle = U.el('button', {
          class: 'user-op' + (u.disabled ? '' : ' warn'),
          text: u.disabled ? '启用' : '禁用'
        });
        if (self || (!u.disabled && lastAdmin)) {
          toggle.disabled = true;
          toggle.title = self ? '不能修改自己的账号状态' : '不能禁用最后一个管理员';
        }
        toggle.onclick = function () {
          if (u.disabled) {
            toggle.disabled = true;
            FM.fs.setUserDisabled(u.id, false).then(function (res) {
              toast('已启用「' + u.username + '」'); apply(res);
            }, function (e) { toggle.disabled = false; toast((e && e.message) || '操作失败', 'warn'); });
            return;
          }
          confirmWithCheckbox({
            title: '禁用用户', danger: true, okText: '禁用',
            icon: 'moon',
            message: '确定禁用「' + u.username + '」吗？',
            note: '禁用后该用户会立即退出登录，且无法再次登录；之后可以随时重新启用。'
          }).then(function (ok) {
            if (!ok) return;
            toggle.disabled = true;
            FM.fs.setUserDisabled(u.id, true).then(function (res) {
              toast('已禁用「' + u.username + '」'); apply(res);
            }, function (e) { toggle.disabled = false; toast((e && e.message) || '操作失败', 'warn'); });
          });
        };
        const key = U.el('button', { class: 'icon-btn user-key', title: '重置密码', html: icon('key') });
        key.onclick = function () { openResetPasswordDialog(u, apply); };
        ops.append(key, toggle);

        const del = U.el('button', { class: 'icon-btn user-del', title: '删除用户', html: icon('trash') });
        if (self || (!u.disabled && lastAdmin)) {
          del.disabled = true;
          del.title = self ? '不能删除自己' : '不能删除最后一个管理员';
        }
        del.onclick = function () {
          confirmWithCheckbox({
            title: '删除用户', danger: true, okText: '删除',
            icon: 'trash',
            message: '确定删除「' + u.username + '」吗？',
            note: '将永久删除该账号及其资源库、收藏与共享关系，无法恢复。'
          }).then(function (ok) {
            if (!ok) return;
            del.disabled = true;
            FM.fs.deleteUser(u.id).then(function (res) {
              toast('已删除「' + u.username + '」'); apply(res);
            }, function (e) { del.disabled = false; toast((e && e.message) || '删除失败', 'warn'); });
          });
        };
        ops.appendChild(del);
        row.appendChild(ops);
        list_.appendChild(row);
      });
    }

    refresh();
  }

  /* ── 目录结构三档：默认 / 二级目录 / 自动检测 ──
     只改分组口径，扫描缓存里的文件列表与口径无关，所以静默重扫一遍（读缓存、不走盘）就够。
     手机端不给入口（见 canEditGroup）：改口径会影响所有端看到的专辑数。 */
  const DIR_MODE_LABEL = {
    flat: ['默认', '每个文件夹是专辑', 'folder'],
    cat: ['二级目录', '一级文件夹是分类，二级是专辑', 'grid'],
    auto: ['自动检测', '自动识别分类和专辑', 'wand']
  };
  function libDirMode(l) {
    const m = l && l.dirMode;
    if (m === 'cat' || m === 'auto' || m === 'flat') return m;
    return l && l.dirGroup ? 'cat' : 'flat';
  }
  /* 菜单项：标题「目录结构」+ 三档，主标题加粗、括号说明弱化，当前档打勾 */
  function dirModeItems(l, after) {
    const cur = libDirMode(l);
    const items = [{ head: '目录结构' }];
    ['flat', 'cat', 'auto'].forEach(function (m) {
      const t = DIR_MODE_LABEL[m];
      items.push({
        label: t[0], sub: t[1], icon: t[2],
        right: cur === m ? 'check' : '',
        onClick: function () { if (cur !== m) setLibDirModeFlow(l, m, after); }
      });
    });
    return items;
  }
  async function setLibDirModeFlow(l, mode, after) {
    if (navLocked()) { toast('正在扫描资源库，请稍候'); return; }
    try {
      const val = await FM.fs.setDirMode(l.id, mode);
      l.dirMode = val;
      l.dirGroup = val !== 'flat';
      const t = DIR_MODE_LABEL[val] || DIR_MODE_LABEL.flat;
      toast('目录结构：' + t[0] + '（' + t[1] + '）');
      if (FM.fs.activeId === l.id) await runScan({ silent: true });
      else renderAll({ quiet: true });
      if (after) after();
    } catch (e) {
      toast(e.message || '切换失败', 'warn');
    }
  }

  /* 目录自动监听开关：开启后主机用 chokidar 盯住这个库，新增/删除音频会自动重扫 */
  async function toggleWatchFlow(l, after) {
    if (navLocked()) { toast('正在扫描资源库，请稍候'); return; }
    const next = !l.watch;
    try {
      await FM.fs.setWatch(l.id, next);
      toast(next ? '已开启目录自动监听' : '已关闭目录自动监听');
      if (after) after();
    } catch (e) {
      toast(e.message || '设置失败', 'warn');
    }
  }

  function renameLibFlow(l, after) {
    const input = U.el('input', { class: 'input', value: l.name, placeholder: '资源库名称' });
    const body = U.el('div', {}, [U.el('div', { class: 'field' }, [U.el('label', { text: '显示名称' }), input])]);
    openModal({
      title: '重命名资源库',
      body: body,
      actions: [
        { label: '取消', cls: 'btn-ghost' },
        {
          label: '保存', cls: 'btn-primary',
          onClick: function () {
            const v = input.value.trim();
            if (!v) { toast('名称不能为空', 'warn'); return false; }
            FM.fs.rename(l.id, v).then(function () {
              toast('已重命名');
              renderStat();
              if (after) after();
            }).catch(function (e) {
              toast(e.message || '重命名失败', 'warn');
            });
          }
        }
      ]
    });
  }

  /* ── 切库门控（移除 / 重定位 / 加库 / 切库共用）──
     Android 的原生音频状态回推是异步的，从停播到出库完成的这段窗口里不能拿旧状态去
     「接管播放」，否则会把上一个库正在播的曲目接回来（底栏串台 + 旧音频重新出声）。
     用计数而不是布尔：万一有流程重叠/嵌套，先结束的那条不能把还在进行中的门控提前解掉。 */
  let libSwitchDepth = 0;
  function holdLibSwitch() { libSwitchDepth++; }
  function releaseLibSwitch() { if (libSwitchDepth > 0) libSwitchDepth--; }

  async function removeLibFlow(l, after) {
    const ok = await confirmModal({
      title: '移除资源库',
      danger: true,
      icon: 'trash',
      message: '移除资源库「' + l.name + '」？',
      note: '文件夹和里面的文件不会被删除，分类和收藏也保留在本机。',
      okText: '移除'
    });
    if (!ok) return;
    try {
      holdLibSwitch();
      const wasActive = l.id === FM.fs.activeId;
      if (wasActive) P.stop();
      const next = await FM.fs.remove(l.id);
      if (wasActive) {
        resetView();
        if (next) await enterLib({ force: true, deferRender: true });
        else L.clear();
      }
      renderAll();
      if (wasActive && !next) renderWelcome();
      toast('已移除资源库');
      if (after) after();
    } catch (e) {
      toast(e.message || '移除失败', 'warn');
    } finally {
      releaseLibSwitch();
    }
  }

  async function relocateFlow(l, after) {
    if (!l || !FM.fs.native) { toast('当前模式不支持重新定位', 'warn'); return; }
    try {
      holdLibSwitch();
      const wasActive = l.id === FM.fs.activeId;
      const v = await FM.fs.relocate(l.id);
      if (!v) return;
      toast('已重新定位到 ' + v.path);
      if (wasActive) {
        resetView();
        await enterLib({ force: true, deferRender: true });
      }
      renderAll();
      if (after) after();
    } catch (e) {
      toast(e.message || '重新定位失败', 'warn');
    } finally {
      releaseLibSwitch();
    }
  }

  function addLibFlow() {
    /* 网页端普通用户：禁用「添加资源库」（服务端已对写操作做管理员校验，这里前端再拦一道） */
    if (!canManageLib()) { toast('只有管理员可以添加资源库', 'warn'); return; }
    /* 连到服务端一律用「填路径」的方式添加——浏览器弹不出服务器那边的目录选择框 */
    if (FM.fs.serverReached) { addLibByPath(); return; }
    runAddLib('');
  }

  /* 服务器模式：浏览器弹不出对方的目录选择框，改成让人填路径 */
  function addLibByPath() {
    const input = U.el('input', { class: 'input', placeholder: '例如 E:/学习资料/喜马拉雅mp3' });
    /* 添加时就能把目录结构定好：层级深的库（作者/系列/专辑）不用再回头找开关。
       手机上不给改，这个下拉也就不显示 */
    const sel = U.el('select', { class: 'input lib-dirmode-opt' });
    ['flat', 'cat', 'auto'].forEach(function (m) {
      const t = DIR_MODE_LABEL[m];
      const o = U.el('option', { text: t[0] + '（' + t[1] + '）' });
      o.value = m;
      sel.appendChild(o);
    });
    const opt = U.el('div', { class: 'field' }, [U.el('label', { text: '目录结构' }), sel]);
    const fields = [U.el('div', { class: 'field' }, [U.el('label', { text: '服务器上的目录' }), input])];
    if (canEditGroup()) fields.push(opt);
    const body = U.el('div', {}, fields);
    body.insertAdjacentHTML('beforeend',
      '<div style="font-size:11.5px;color:var(--dim);line-height:1.6">填运行服务的那台机器上的绝对路径——浏览器这边选不了对方的文件夹。' +
      '加完会写进那台机器的 config.json，桌面版下次刷新也能看到。</div>');
    openModal({
      title: '添加资源库',
      body: body,
      actions: [
        { label: '取消', cls: 'btn-ghost' },
        {
          label: '添加', cls: 'btn-primary', onClick: function () {
            const v = input.value.trim();
            if (!v) { toast('请输入目录路径', 'warn'); return false; }
            runAddLib(v, sel.value || 'flat');
          }
        }
      ]
    });
  }

  async function runAddLib(path, dirMode) {
    try {
      setScanBusy(true, '添加资源库…');
      holdLibSwitch();
      const lib = await FM.fs.add(path || undefined);
      if (!lib) return;
      /* 口径只写元数据，失败不该拦住添加流程 */
      const m = libDirMode({ dirMode: dirMode });
      if (m !== 'flat') { try { await FM.fs.setDirMode(lib.id, m); lib.dirMode = m; lib.dirGroup = true; } catch (e) {} }
      P.stop();
      resetView();
      await enterLib({ force: true, deferRender: true });
      renderAll();
      toast('已添加资源库「' + lib.name + '」' + (m === 'flat' ? '' : '（目录结构：' + DIR_MODE_LABEL[m][0] + '）'));
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      toast(e.message || '添加资源库失败', 'warn');
    } finally {
      releaseLibSwitch();
      setScanBusy(false);
    }
  }

  /* ── 切库过渡：盖一层加载层，内容淡出→切换→淡回 ── */
  const LIB_SWITCH_MIN = 620;   // 过渡至少停留这么久，缓存命中时也不会一闪而过
  let libSwitchSeq = 0;
  let libHideTimer = 0;

  function beginLibSwitch(name) {
    const seq = ++libSwitchSeq;
    clearTimeout(libHideTimer);
    if (!refs.libLoading || !refs.main) return seq;
    refs.libLoadingName.textContent = name || '资源库';
    if (refs.libLoadingHint) refs.libLoadingHint.textContent = '正在载入…';
    refs.libLoading.hidden = false;
    /* 先上屏再挂 show，样式过渡才有起点 */
    requestAnimationFrame(function () {
      if (seq !== libSwitchSeq) return;
      refs.libLoading.classList.add('show');
      refs.main.classList.add('lib-switching');
    });
    return seq;
  }

  function endLibSwitch(seq, started) {
    if (seq !== libSwitchSeq || !refs.libLoading || !refs.main) return Promise.resolve();
    const wait = Math.max(0, LIB_SWITCH_MIN - (Date.now() - started));
    return new Promise(function (resolve) {
      setTimeout(function () {
        if (seq !== libSwitchSeq) { resolve(); return; }
        refs.libLoading.classList.remove('show');
        refs.main.classList.remove('lib-switching');
        libHideTimer = setTimeout(function () {
          if (!refs.libLoading.classList.contains('show')) refs.libLoading.hidden = true;
        }, 420);
        resolve();
      }, wait);
    });
  }

  /* ── 转码过渡层：flv 首次播放要先重封装成 mp4 ──
     转码在后台跑（主进程/服务端），这里只负责「让人知道为什么还没出声」。
     百分比来自主进程推的 fm:tc；拿不到百分比时停在「正在转换，请稍候…」。 */
  let tcHideTimer = 0;
  let ffmpegWarned = false;

  function showTc(name) {
    if (!refs.tcLoading) return;
    clearTimeout(tcHideTimer);
    if (refs.tcName) refs.tcName.textContent = name || '正在准备';
    if (refs.tcHint) refs.tcHint.textContent = '正在转换，请稍候…';
    refs.tcLoading.hidden = false;
    /* 先上屏再挂 show，样式过渡才有起点 */
    requestAnimationFrame(function () { if (refs.tcLoading) refs.tcLoading.classList.add('show'); });
  }

  function setTcPct(pct) {
    if (!refs.tcLoading || !refs.tcHint || !refs.tcLoading.classList.contains('show')) return;
    const n = Math.max(1, Math.min(99, Math.round(Number(pct) || 0)));
    refs.tcHint.textContent = '正在转换 ' + n + '%';
  }

  function hideTc() {
    if (!refs.tcLoading) return;
    clearTimeout(tcHideTimer);
    refs.tcLoading.classList.remove('show');
    tcHideTimer = setTimeout(function () {
      if (refs.tcLoading && !refs.tcLoading.classList.contains('show')) refs.tcLoading.hidden = true;
    }, 420);
  }

  async function switchLib(id, opts) {
    if (!id || id === FM.fs.activeId) return;
    /* opts.keepRoute：从跨库只读浏览里点播时用。当前 hash 描述的就是目标库的内容
       （tab 页或 #/album/<id>/<libId>），切过来以后同一页面就是实时模型，留在原地别弹回首页 */
    const keepRoute = !!(opts && opts.keepRoute);
    /* 扫描期间不切库：这份扫描结果会被作废，界面上还会再叠一层加载。遮罩已经挡住点击，
       这里兜住键盘 / 代码路径（跨库跳转、搜索命中另一库等） */
    if (navLocked()) { toast(NAV_LOCK_TIP); return; }
    const lib = FM.fs.libs().find(l => l.id === id);
    if (!lib) return;
    if (lib.missing) {
      toast(lib.type === 'alist'
        ? '「' + lib.name + '」网盘连接未配置，请先在「更多」里编辑网盘连接'
        : '「' + lib.name + '」资源库目录不存在，请先重新定位', 'warn');
      openLibDrawer();
      return;
    }
    const seq = beginLibSwitch(lib.name);
    const started = Date.now();
    setScanBusy(true, '切换资源库…');
    try {
      holdLibSwitch();
      /* 先停播再切通道：activate() 之后 activeId 立刻变成新库，
         而 stop() 里的 saveProgress 是按「当前库」上报的，
         曲目 id 又只由库内相对路径派生 —— 两库有同名目录时，旧库这一集的位置会写进新库 */
      P.stop();
      await FM.fs.activate(id);
      /* 这个库断网期间没写进库的改动，切过来先补发，再进库拉快照（反了会被旧值盖回去） */
      try { await FM.fs.flushPending(); } catch (e) {}
      if (keepRoute) {
        /* 清掉搜索 / 列表内搜索 / 翻页这类临时态，但不动 view / albumId / albumLib / 导航栈 */
        state.q = '';
        resetAbSearch();
        state.detailQ = '';
        state.page = 0;
        state.trackShown = PAGE;
        if (refs.searchInput) refs.searchInput.value = '';
        if (refs.searchClear) refs.searchClear.hidden = true;
      } else resetView();
      /* 服务端模式：切库时强制从服务端扫描缓存重建，不用手机本地索引——
         本地索引一旦串过库，切过去会一直显示错的专辑列表；服务端缓存读取很快，不重扫盘。
         桌面本地库仍用本地缓存秒切。
         deferRender：进库过程中先别整页重绘，统一在下面 renderAll 一次，避免切库时连画两遍。 */
      await enterLib(FM.fs.server ? { force: true, deferRender: true } : { deferRender: true });
      /* 切库会 P.stop() 清空播放器：先把上次听到的那集放回底栏（不自动播放），
         再整页重绘一次，底栏和列表的播放标记一次画好，不来回刷两遍 */
      restorePlayerBar();
      /* 手动切到这个库并完成进库/扫描：清掉首页补扫失败标记，避免首页继续显示失败占位 */
      try { delete homeScanFailed[id]; } catch (e) {}
      /* 切活动库不再改写 tabLib：首页与两个频道的来源库是固定的，不能跟着切库跑 */
      renderAll();
      await endLibSwitch(seq, started);
      /* 占一个槽位：这条还挂着的时候缓存写失败，会把它换成合并文案（见 cacheBroken） */
      toast('已切换到「' + lib.name + '」', null, { key: TOAST_SWITCH });
    } catch (e) {
      await endLibSwitch(seq, started);
      toast(e.message || '切换资源库失败', 'warn');
    } finally {
      releaseLibSwitch();
      setScanBusy(false);
    }
  }

  /* ── 跨库跳转 ──
     搜索结果里其它库的专辑 / 单集：先切库（复用现有过渡层与 navLock），切完再打开。
     切库期间连点会重复触发，用 libNavBusy 挡住；切库失败时保持原页面不动。 */
  let libNavBusy = false;
  /* 首页的分类「更多」/ 影视入口：先切到来源库，再进目标页 */
  async function openLibRoute(libId2, hash) {
    if (!hash) return;
    if (!libId2 || libId2 === FM.fs.activeId) { go(hash); return; }
    if (libNavBusy) return;
    libNavBusy = true;
    try {
      await switchLib(libId2);
      if (FM.fs.activeId === libId2) go(hash);
    } finally { libNavBusy = false; }
  }
  async function openAlbumIn(libId2, albumId) {
    if (!albumId) return;
    if (!libId2 || libId2 === FM.fs.activeId) { go('#/album/' + albumId); return; }
    if (libNavBusy) return;
    libNavBusy = true;
    try {
      await switchLib(libId2);
      if (FM.fs.activeId !== libId2) return;
      if (!L.album(albumId)) { toast('这张专辑在新资源库里找不到了', 'warn'); return; }
      go('#/album/' + albumId);
    } finally { libNavBusy = false; }
  }

  async function playAlbumIn(libId2, albumId, opts) {
    if (!albumId) return;
    if (!libId2 || libId2 === FM.fs.activeId) { P.playAlbum(albumId); return; }
    if (libNavBusy) return;
    libNavBusy = true;
    try {
      await switchLib(libId2, opts);
      if (FM.fs.activeId !== libId2) return;
      if (!L.album(albumId)) { toast('这张专辑在新资源库里找不到了', 'warn'); return; }
      P.playAlbum(albumId);
    } finally { libNavBusy = false; }
  }

  async function playTrackIn(libId2, trackId, fromSearch, opts) {
    if (!trackId) return;
    if (!libId2 || libId2 === FM.fs.activeId) {
      const t = L.track(trackId);
      if (!t) return;
      if (P.current && P.current.id === trackId && P.media.src) P.toggle();
      else P.playTrack(t);
      if (fromSearch && isPhone() && t.kind !== 'video') openSheet();
      return;
    }
    if (libNavBusy) return;
    libNavBusy = true;
    try {
      await switchLib(libId2, opts);
      if (FM.fs.activeId !== libId2) return;
      const t = L.track(trackId);
      if (!t) { toast('这一集在新资源库里找不到了', 'warn'); return; }
      P.playTrack(t);
      if (fromSearch && isPhone() && t.kind !== 'video') openSheet();
    } finally { libNavBusy = false; }
  }

  /* ── 扫描节流 ──
     切库、重启 App 一律用缓存（index:<libId>）直接出内容，本次会话内不再自动扫盘：
     全量扫描要递归 readdir 并对每个文件 stat，在 NAS/机械盘上要几秒到几十秒。
     外部新增/删除的音频不会自动出现，由用户点「重新扫描」强制刷新（见 doScan）。
     只有连缓存都没有（新加的库、缓存被清）时才自动扫一次，否则界面是空的。 */
  const scannedThisRun = new Set();
  function needRescan(id) {
    if (!id) return false;
    if (scannedThisRun.has(id)) return false;
    const c = FM.db.index(id);
    return !(c && c.albums && c.albums.length);
  }

  /* 服务端模式：别人（桌面 / 网页 / 主机自动监听）扫完写进服务端缓存后，把那份索引静默同步过来。
     全程 refresh=false，只是在服务端读缓存，不会触发走盘。
     调用时机：启动 / 回前台 / 切库 / 重连，以及前台每 60 秒的周期检查（js/app.js）。
     需要立刻刷新时也可以用顶栏设置里的「重新扫描」手动触发一次主机重扫。
     gap 是两次机会性检查之间的最小间隔：切库 / 启动用默认 30 秒，回前台用 5 分钟
     （回前台那几百毫秒是 WebView 重新出图的窗口，别在那儿做下载 + 解析 + 重绘的重活）。 */
  let stampCheckedAt = 0;
  let stampCheckedLib = '';
  async function syncScanIfNewer(gap) {
    if (!FM.fs.server || !FM.fs.activeId) return false;
    /* 手动扫描在跑的时候别插一脚 */
    if (navLocked()) return false;
    const id = FM.fs.activeId;
    /* 刚切到另一个库：节流按库各算各的，不能被上一个库刚做过的检查挡住，
       否则切过去会先显示旧缓存，要等下一轮定时检查才更新 */
    if (stampCheckedLib !== id) { stampCheckedLib = id; stampCheckedAt = 0; }
    const now = Date.now();
    if (now - stampCheckedAt < (Number(gap) || 30000)) return false;
    stampCheckedAt = now;
    /* 口径变了（别的设备改了「目录结构」）就立刻按新口径重算一遍，不必等服务端重扫 */
    const cached = FM.db.index(id);
    const cachedMode = cached ? (cached.dirMode === undefined ? (cached.dirGroup ? 'cat' : 'flat') : cached.dirMode) : 'flat';
    if (cached && cachedMode !== libDirMode(FM.fs.active())) {
      try { return await runScan({ silent: true, quiet: true, libId: id, background: true }); } catch (e) { return false; }
    }
    let at = 0;
    try { at = await FM.fs.scanStamp(); } catch (e) { return false; }
    /* 服务端那份比本地索引新才同步；期间切了库就作废。
       两边比的是「扫描方写的时间戳」（L.build 取 scan.scannedAt），不是本地时钟 */
    if (!at || at <= FM.lib.scannedAt || id !== FM.fs.activeId) return false;
    /* quiet：同步缓存不该弹「正在扫描资源库…」 */
    try { return await runScan({ silent: true, quiet: true, libId: id, background: true }); } catch (e) { return false; }
  }

  /* 进入当前库：有缓存直接秒出，不再后台补扫 */
  async function enterLib(opts) {
    const o = opts || {};
    /* deferRender：调用方（切库 / 添加库）会在进库完成后自己统一 renderAll 一次，
       这里就不再中途整页重绘，减少切库时连画两遍造成的卡顿 */
    const defer = !!o.deferRender;
    const id = FM.fs.activeId;
    if (!id) { L.clear(); if (!defer) { renderAll(); renderWelcome(); } return; }
    /* 先把库模块的上下文切到当前库：pullMeta 的 applyMeta 用 rootKey 当前缀，
       不能等后面的 restore 才切，否则整理会写到上一个库的键下 */
    try { L.prime(id); } catch (e) {}
    /* 先把库里的元数据（分类 / 整理 / 进度）拉下来，分类才带得出来：桌面走 IPC、网页和手机走接口 */
    if (FM.fs.canSyncMeta()) { try { await FM.fs.pullMeta(); } catch (e) {} }
    const cached = o.force ? null : FM.db.index(id);
    /* 目录结构跟缓存对不上（另一台设备改过）：这份缓存是按旧口径算的，
       直接 restore 会显示错的专辑数，重扫一遍（读宿主扫描缓存，不走盘） */
    const cachedMode = cached && (cached.dirMode === undefined ? (cached.dirGroup ? 'cat' : 'flat') : cached.dirMode);
    if (cached && cached.albums && cached.albums.length && cachedMode !== libDirMode(FM.fs.active())) {
      await runScan({ silent: true, libId: id, deferRender: defer });
      syncOtherLibFavs();
      return;
    }
    if (cached && cached.albums && cached.albums.length) {
      try { await FM.covers.load(); } catch (e) {}
      /* 拉封面期间已经切走了：这份索引属于旧库，再 restore + 渲染就会串到新库头上 */
      if (id !== FM.fs.activeId) return;
      L.restore(id);
      FM.store.write('lastLib', id);
      FM.store.touch('lastLib');
      if (!defer) renderAll();
      syncOtherLibFavs();
      /* 切库后顺手把这库的元数据落一份，远程那边才有东西可读 */
      if (FM.app && FM.app.scheduleMetaWrite) FM.app.scheduleMetaWrite(1500, true);
      /* 只有这库完全没有缓存时才补扫；期间已经切走就不扫了 */
      if (needRescan(id)) setTimeout(function () { if (id === FM.fs.activeId) autoRescan(true); }, 1200);
      /* 主机那边可能刚扫过：顺手问一下时间戳，有更新的就静默同步（不触发扫描） */
      else syncScanIfNewer();
      return;
    }
    await runScan({ silent: true, deferRender: defer });
    syncOtherLibFavs();
  }

  function resetView() {
    state.view = 'home'; state.cat = null; state.albumId = null;
    state.q = ''; resetAbSearch(); state.detailQ = ''; state.page = 0; state.trackShown = PAGE;
    if (refs.searchInput) refs.searchInput.value = '';
    if (refs.searchClear) refs.searchClear.hidden = true;
    if (location.hash && location.hash !== '#/' && location.hash !== '') location.hash = '#/';
    else route();
  }

  function renderBrokenLib() {
    const lib = FM.fs.active();
    /* 当前库不可用时别留着上一个库的内容，免得侧栏统计对不上 */
    L.clear();
    renderNav(); renderCats(); renderStat();
    const native = FM.fs.native;
    const why = native
      ? '资源库目录不在了，可能被重命名、移动，或者磁盘没接上。<br>重新定位到新位置就行，分类和收藏都不会丢。'
      : '浏览器里的目录授权丢了（清理过浏览数据？）。<br>重新添加这个资源库就行，分类和收藏还在。';
    const fix = native
      ? '<button class="btn btn-primary" data-act="relocate-lib" style="height:44px;padding:0 24px">' + icon('folder') + '重新定位</button>'
      : '<button class="btn btn-primary" data-act="scan" style="height:44px;padding:0 24px">' + icon('folder') + '重新添加资源库</button>';
    refs.view.innerHTML = '<div class="welcome">' +
      '<div class="welcome-orbit"><i></i><i></i><i></i><div class="core">' + icon('folder') + '</div></div>' +
      '<h1>资源库<em>找不到</em>了</h1>' +
      '<p>「' + esc(lib ? lib.name : '当前资源库') + '」的' + why + '</p>' +
      '<div style="display:flex;gap:10px;margin-top:6px">' +
        fix +
        '<button class="btn btn-ghost" data-act="lib-menu" style="height:44px;padding:0 24px">' + icon('list') + '切换资源库</button>' +
      '</div></div>';
  }

  /* ── 扫描 ── */
  /* 手动扫描只允许一个在跑：连点会把整库 readdir + stat 叠成好几份，进度条也会互相掐 */
  let doScanBusy = false;
  async function doScan(opts) {
    const o = opts || {};
    /* 没有资源库时「扫描」其实是引导去添加：普通用户这里也要拦（不能添加） */
    if (!FM.fs.hasSource) {
      if (!canManageLib()) { toast('只有管理员可以添加资源库', 'warn'); return; }
      addLibFlow(); return;
    }
    /* 网页端普通用户：禁用整库扫描（扫描是主机操作，普通用户只读） */
    if (!canManageLib()) { toast('只有管理员可以扫描资源库', 'warn'); return; }
    if (doScanBusy || navLocked()) { toast('正在扫描资源库，请稍候'); return; }
    doScanBusy = true;
    try {
      /* 整库走盘很慢，手动扫描必须二次确认；只有文件有变化时才需要重扫 */
      const ok = await confirmModal({
        title: '重新扫描资源库？',
        message: '扫描会重新读取主机上的全部资源库目录，文件较多时耗时较长。',
        note: '只有资源库里的文件有变化（新增、删除或移动）时才需要重新扫描；没有变化时不必重复扫描。',
        icon: 'refresh',
        okText: '开始扫描'
      });
      if (!ok) return;
      if (typeof o.onStart === 'function') { try { o.onStart(); } catch (e) {} }
      setScanBusy(true, '准备中…');
      if (FM.fs.canSyncMeta()) { try { await FM.fs.pullMeta(); } catch (e) {} }
      if (!FM.fs.granted) {
        const ok = await FM.fs.grant();
        if (!ok) throw new Error('目录授权被拒绝');
      }
      await runScan();
    } catch (e) {
      toast(e.message || '扫描失败', 'warn');
    } finally {
      doScanBusy = false;
      setScanBusy(false);
    }
  }

  /* 内容指纹：专辑集合、集数、时长、体积、分类、收藏，任一变化才算更新 */
  function libSignature() {
    /* 分类也算进指纹：远程只改了分类名/颜色时，专辑指纹不变也要重绘 */
    const catsSig = L.cats().map(function (c) { return [c.id, c.name, c.color, c.order].join(':'); }).join('|');
    return catsSig + '#' + L.albums().map(function (a) {
      return [a.id, a.count, a.duration, a.size, a.fav ? 1 : 0, a.hidden ? 1 : 0, (a.cats || []).join('+')].join(',');
    }).join('|');
  }

  let scanSeq = 0;
  /* stale 结果等后台扫完再读一次：一分钟一次，最多十次（覆盖服务端 10 分钟等待上限）。
     stale 只是「先给你旧的结果」，服务端/主进程那次 walk 还在跑，落盘后时间戳会变，
     所以判据用 scannedAt 有没有前进，而不是这次读到的数据看起来新不新
     （重试读的是缓存，缓存没更新时它照样能读出来，「不 stale」不等于「扫完了」） */
  let staleRetry = 0;
  function retryAfterStale(libId) {
    const my = ++staleRetry;
    const baseAt = FM.lib.scannedAt;
    let tries = 0;
    const timer = setInterval(async function () {
      if (my !== staleRetry || libId !== FM.fs.activeId || ++tries > 10) { clearInterval(timer); return; }
      if (navLocked()) return;
      /* refresh 不带：只读服务端/主进程的扫描缓存，不走盘 */
      try { await runScan({ silent: true, quiet: true, libId, background: true }); } catch (e) {}
      if (FM.lib.scannedAt > baseAt) clearInterval(timer);
    }, 60000);
  }

  async function runScan(opts) {
    const o = opts || {};
    const libId = o.libId || FM.fs.activeId;
    if (!libId || libId !== FM.fs.activeId) return false;
    /* quiet：只是后台同步一下缓存（比如回前台问时间戳），不弹扫描指示条，
       否则顶栏会闪一行「正在扫描资源库…」，用户以为在扫盘 */
    const showBusy = !o.quiet;
    /* 收藏可能在别的端刚改过：扫描前重拉一次，别让界面停在旧状态 */
    try { await FM.fs.loadFavs(libId); } catch (e) {}
    const my = ++scanSeq;
    /* 手动扫描 / 切库后的首次扫描会锁导航；后台静默同步不锁。
       locked 单独记一份：加锁后中途出错也只释放自己这一把 */
    const wantLock = !o.background;
    let locked = false;
    let progressTimer = 0;
    try {
      if (wantLock) { lockNav(); locked = true; showScanMask(); }
      /* 网盘库逐层列目录很慢：扫描期间并发轮询进度，用户能看出还在动 */
      const scanLib = FM.fs.libs().find(function (x) { return x.id === libId; });
      if (showBusy && FM.fs.server && scanLib && scanLib.type === 'alist') {
        setScanBusy(true, '正在扫描网盘，大库可能需要几分钟…');
        progressTimer = setInterval(function () {
          FM.fs.scanProgress(libId).then(function (p) {
            if (!p || !p.running) return;
            const tip = '网盘扫描中：' + (p.dirs || 0) + ' 个目录 · ' + (p.files || 0) + ' 个文件';
            setScanBusy(true, tip);
            if (refs.scanMaskHint) refs.scanMaskHint.textContent = tip;
          });
        }, 2000);
      } else if (showBusy) {
        setScanBusy(true, '正在扫描资源库…');
      }
      /* 只有手动「重新扫描」才让服务端/主进程真的走盘；静默补扫一律读它们的扫描缓存 */
      const scan = await FM.fs.scan(function (p) {
        const tip = p.phase === 'list'
          ? '发现 ' + p.count + ' 个音频…'
          : '读取文件信息 ' + p.done + ' / ' + p.total;
        if (showBusy) setScanBusy(true, tip);
        /* 静默扫描不弹顶栏提示，但遮罩在自己显示，进度照样要动 */
        else if (wantLock && refs.scanMaskHint) refs.scanMaskHint.textContent = tip;
      }, { refresh: !o.silent });
      /* 扫描期间切了库：这份结果属于上一个库，直接丢掉，别把界面串了 */
      if (libId !== FM.fs.activeId) return false;
      /* 换库或刚抓完封面时，索引会变，重新读一遍 */
      try { await FM.covers.load(); } catch (e) {}
      if (libId !== FM.fs.activeId) return false;
      /* 静默补扫先记内容指纹：扫完一模一样就不重绘，页面不会无端跳一下 */
      const before = o.silent ? libSignature() : '';
      L.build(scan);
      /* 这次会话已经完整扫过这个库了，后面切回来直接用缓存 */
      scannedThisRun.add(libId);
      if (FM.fs.activeId) {
        FM.store.write('lastLib', FM.fs.activeId);
        FM.store.touch('lastLib');
      }
      if (!o.deferRender) {
        if (!o.silent) renderAll();
        else if (libSignature() !== before) renderAll({ quiet: true });
      }
      if (scan.failed) {
        /* 后台那次扫描已经失败（不是超时）：不能把旧结果当成「扫描完成」 */
        if (!o.silent) toast('扫描失败（' + (scan.error || '网盘异常') + '），先显示上次的结果，请稍后重试', 'warn');
      } else if (scan.stale) {
        /* 服务端等满等待上限还没扫完，先给上次的结果；它还在后台接着扫，
           扫完会落盘，所以隔一分钟后重试读缓存，拿到新内容就自动换上去 */
        if (!o.silent) toast('库太大，扫描还在后台继续，先显示上次的结果', 'warn');
        retryAfterStale(libId);
      } else if (!o.silent) {
        toast('资源库已更新：' + L.albums().length + ' 个专辑 · ' + L.tracks().length + ' 集');
      }
      /* 服务端扫完也会在后台补封面，隔一会儿读一次索引，拿到新图就重绘 */
      if (FM.fs.server && scan.coversPending) watchCovers(libId);
      /* 手动/切库扫描成功时清掉首页补扫失败标记，避免首页继续显示失败占位 */
      if (!scan.failed && !scan.stale) { try { delete homeScanFailed[libId]; } catch (e) {} }
      return o.detail ? { ok: true, failed: !!scan.failed, stale: !!scan.stale, error: scan.error || '' } : true;
    } finally {
      if (progressTimer) { clearInterval(progressTimer); progressTimer = 0; }
      if (locked) unlockNav();
      /* 只有最新那次扫描能收起进度，旧扫描收尾不许关掉新扫描的提示；
         quiet 的那次本来就没弹，别去关别人正在显示的进度 */
      if (showBusy && my === scanSeq) setScanBusy(false);
      if (wantLock) hideScanMask();
    }
  }

  /* 等后台封面任务：每 15 秒看一次索引，数量变了才重绘，最多看 5 分钟 */
  let coverWatch = 0;
  function watchCovers(libId) {
    const my = ++coverWatch;
    let tries = 0;
    let last = FM.covers.count;
    const timer = setInterval(async function () {
      if (my !== coverWatch || libId !== FM.fs.activeId || ++tries > 20) { clearInterval(timer); return; }
      try {
        const n = await FM.covers.load();
        if (n && n !== last) {
          last = n;
          FM.covers.apply();
          renderAll({ quiet: true });
          if (FM.player.current) paintTrack(FM.player.current);
        }
      } catch (e) {}
    }, 15000);
  }

  async function autoRescan(silent) {
    if (!FM.fs.granted || !FM.fs.hasSource) return;
    /* 已经在扫了就别再排一次：叠着扫会互相覆盖结果 */
    if (navLocked()) return;
    const libId = FM.fs.activeId;
    try {
      /* 带上发起时的库 id：定时器到点时如果已经切走了，这次补扫直接作废 */
      await runScan({ silent: true, libId, background: true });
    } catch (e) {
      console.warn('[scan] 自动扫描失败', e);
      if (!silent) toast(U.NET_FAIL, 'warn');
    }
  }

  function syncMode() {
    document.body.classList.toggle('is-server', !!FM.fs.server);
    /* 退出登录只对浏览器直连服务器有意义：Electron 界面没有登录态。
       用 serverReached（是否连到服务端）而不是 server（是否有资源库）——没加库的网页用户也要能登出 */
    if (refs.btnLogout) {
      refs.btnLogout.hidden = !(!!FM.fs.serverReached && !FM.fs.desktop && !FM.android);
    }
    paintVersion();
  }

  /* 左侧 logo 旁显示当前程序版本：Electron 读 app 版本，APK 读壳版本，浏览器读服务端 package.json */
  function paintVersion() {
    const el = refs.brandVer;
    if (!el) return;
    const v = appVersion();
    el.textContent = v ? 'v' + v : '';
    el.hidden = !v;
  }

  /* 启动遮罩还盖着的时候不必真画：那几次整页重建用户一帧都看不见，
     攒到遮罩撤掉之前统一画一次（冷启动本来会重建 3 次，现在 1 次） */
  let bootPending = false;
  function bootVisible() {
    const b = document.getElementById('boot');
    return !!(b && !b.classList.contains('hide'));
  }

  function renderAll(opts) {
    if (bootVisible()) { bootPending = true; return; }
    bootPending = false;
    popSig = '';          /* 库数据可能刚变过，建议面板下次重绘别复用旧 DOM */
    syncMode();
    renderNav();
    renderCats();
    renderStat();
    renderMain(opts);
  }

  /* 账号级偏好从数据库回来（换设备 / 另一端刚改过）：跟着刷新排序与隐藏开关 */
  function applyPrefs() {
    state.sortDesc = !!FM.db.state().sortDesc;
    state.showHidden = !!FM.db.state().showHidden;
    if (FM.lib && FM.lib.albums().length) renderAll({ quiet: true });
  }

  /* 由 app.js 在撤遮罩前调用：把启动期间攒下的那一次渲染补上 */
  function flushBootRender() {
    if (!bootPending) return;
    bootPending = false;
    syncMode();
    renderNav();
    renderCats();
    renderStat();
    renderMain();
  }

  /* 返回键 / 手势的统一收口：从最上层浮层往下收，返回 true 表示这一下被界面吃掉了。
     弹窗和抽屉按打开顺序登记在 layerStack 里，直接调自己的 close()，不靠合成事件猜；
     菜单、封面预览、播放页这些各只有一处，按层级从高到低单独收。 */
  function closeTopLayer() {
    if (!refs.modalRoot) return false;   /* 还没 init 完，壳里按了返回 */
    if (refs.xpTitlePop && !refs.xpTitlePop.hidden) { xpCloseTitlePop(); return true; }
    if (coverViewerEl) { closeCoverViewer(); return true; }
    if (menuEl) { closeMenu(); return true; }
    if (layerStack.length) { layerStack[layerStack.length - 1](); return true; }
    /* 红果全屏播放器（在线视频直达播放）：层级 80 低于弹窗/菜单/抽屉，先收完上面那些再轮到它；
       它自己的菜单/抽屉/锁屏都没开时，返回回到来源标签页 */
    if (FM.videoUI && typeof FM.videoUI.closeTopLayer === 'function' && FM.videoUI.closeTopLayer()) return true;
    /* 喜马拉雅弹层（多选抽屉 / 操作表 / 确认框 / 登录框）挂在 body 上：安卓返回先收它们，别直接退页 */
    if (FM.xmlyUI && typeof FM.xmlyUI.closeTopLayer === 'function' && FM.xmlyUI.closeTopLayer()) return true;
    /* 每日推荐多选抽屉（portal 到 body）优先收掉，再管返回子页 */
    if (onlineState.dailySel) { onlineCloseDailyMulti(false); return true; }
    /* 在线搜索的手机端操作表挂在 body 的 portal 里，不在 queue/sheet 体系内，返回键要先单独收掉它 */
    if (onlineState.songSheetId) { onlineCloseSheet(); return true; }
    if (onlineState.artistOpen) { onlineCloseArtist(); return true; }
    if (refs.sheet.classList.contains('open') && refs.sheet.classList.contains('is-music') && mpLrcOpen) { mpCloseLyrics(); return true; }
    if (refs.sheet.classList.contains('open') && refs.sheet.classList.contains('is-music') && mpPanelOpen) { mpSetPanelOpen(false); return true; }

    if (queueOpen) { toggleQueue(); return true; }
    if (refs.sheet.classList.contains('open')) {
      const solo = refs.sheet.classList.contains('queue-solo');
      const t = P.current;
      closeSheet();
      /* 安卓返回关播放页：直接落到曲目所属的频道首页，而不是身后的专辑详情 / 搜索结果；
         从每日推荐子页打开的播放页则留在每日推荐（子页还在身后，不重置频道、不丢列表与滚动位置）；
         喜马拉雅曲目固定回喜马拉雅首页，不落本地有声书页 */
      if (!solo && !(state.view === 'music' && (onlineState.dailyOpen || onlineState.plazaOpen || onlineState.recOpen))) {
        const home = FM.channelNav.backHash({ track: t });
        if (home) {
          const curHash = String(location.hash || '');
          const atHome = (t && t.yting)
            ? (curHash === home || curHash === home + '/')
            : atXmlyHome();
          if (!atHome) goHashHome(home);
        } else {
          const ch = channelOfTrack(t);
          if (ch === 'music') goChannelHome('music', { musicMode: (t && t.music) ? 'online' : 'local' });
          else if (ch === 'radio' && radioReturnHash && location.hash !== radioReturnHash) goHashHome(radioReturnHash);
          else if (ch && !atChannelHome(ch)) goChannelHome(ch);
        }
      }
      return true;
    }
    if (refs.sidebar.classList.contains('open')) { closeDrawer(); return true; }
    if (refs.searchPop && !refs.searchPop.hidden) { popClose(); return true; }
    return false;
  }

  FM.ui = {
    init, renderAll, flushBootRender, paintTrack, syncMode, downloadsChanged,
    closeTopLayer,
    backFallback,
    channelBack,
    openLocalAudiobookSearch: openAbSearch,
    closeLocalAudiobookSearch: closeAbSearch,
    videoBackHome,
    onlineBack,
    autoRescan, runScan, enterLib, switchLib, addLibFlow, needRescan, syncScanIfNewer,
    isLibSwitching: function () { return libSwitchDepth > 0; },
    openLibMenu, openLibDrawer, renderStat, renderWelcome, renderBrokenLib,
    restorePlayerBar, refreshBarTime, applyPrefs,
    toast, cacheBroken, clearLocalCache, openSheet, closeSheet,
    go: go, renderMain: function (o) { renderMain(o || {}); }, isPhone: isPhone,
    checkUpdate, updateProgress,
    get refs() { return refs; }
  };
})(window.FM);
