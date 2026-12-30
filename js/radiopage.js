/* ── radiopage.js · 电台播放页（#/radio/<id>）─────────────────────────────
 * 安卓壳 / 手机 WebView 的主场景：顶部导航（壳的顶栏）+ 电台信息 +
 * 进度/控制/音量/模式 + 节目单 + 底部固定播放条；桌面端为左播放器 / 右节目单两栏。
 *
 * 播放仍归 FM.player：本模块只负责「这一页的 DOM 跟随播放器」以及把当天节目
 * 排成可回听 / 直播的队列（上一档 / 下一档、底栏上一集 / 下一集都走同一队列）。
 * 所有状态变化由 ui.js 的播放器事件转发进来，页面不自己存一份播放态。 */
(function (FM) {
  'use strict';
  const U = FM.util, esc = U.escape, icon = U.icon, fmtT = U.fmtTime;
  const P = FM.player;

  const DAY_LABEL = ['今日节目', '昨日节目', '前日节目'];
  const DAY_TAG = ['今天', '昨天', '前天'];
  const PROG_TTL = 60 * 1000;
  const PROG_NO_TTL = 10 * 60 * 1000;  // 「没有节目单」这个判定的有效期（排播表可能稍后才上传）
  const mem = Object.create(null);       // 本次会话记住完整电台（含带时效的播放线路）
  const progCache = Object.create(null); // 节目单短缓存：stid|date -> { t, list }

  let ui = {
    go: function (hash) { location.hash = hash; },
    /* 电台播放页返回：交给主界面按「进入播放页前的广播页面」回去（全部电台 / 分类子页等） */
    back: function () { location.hash = '#/radio'; },
    toast: function () {},
    openMenu: null,
    sleepMenu: null,
    openModal: null,
    pushLayer: null,
    dropLayer: null,
    titleChanged: function () {}
  };
  let ctx = null;        // 当前挂载的电台播放页
  let autoId = '';       // 从电台列表点进来时要自动起播的电台
  let autoFresh = false; // 自动起播时是否强制重取线路（热播/分类榜来自 1h 缓存，playUrl key 可能过期）
  let playSeq = 0;       // 连点 / 连续切台时只让最后一次起播生效
  let switchModal = null; // 换台弹层（我的关注 / 最近收听）
  let pl = null;          // 全屏节目单页 { el, date, winStart, list, seq, dateModal, pushed }
  let plOpening = false;  // 正在探测「有没有节目单」，防止连点重复开页

  function configure(o) {
    if (!o) return;
    Object.keys(o).forEach(function (k) { if (typeof o[k] === 'function') ui[k] = o[k]; });
  }

  function $(sel) { return ctx && ctx.el ? ctx.el.querySelector(sel) : null; }
  function pad2(n) { return ('0' + n).slice(-2); }
  function fmtHM(ms) {
    const d = new Date(Number(ms) || 0);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function fmtHMS(ms) {
    const d = new Date(Number(ms) || 0);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }
  function dateStr(off) {
    const d = new Date(Date.now() - (off || 0) * 86400000);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function durText(ms) {
    const sec = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    if (sec <= 0) return '';
    if (sec < 60) return '不足 1 分钟';
    const m = Math.round(sec / 60);
    if (m < 60) return m + ' 分钟';
    const h = Math.floor(m / 60), r = m % 60;
    return h + ' 小时' + (r ? ' ' + r + ' 分钟' : '');
  }
  function rangeText(p) {
    if (!p || !(p.start > 0) || !(p.end > p.start)) return '';
    return fmtHM(p.start) + '-' + fmtHM(p.end);
  }
  function safeUrl(u) { return /^https?:\/\//i.test(String(u || '')) ? String(u) : ''; }
  function initialOf(st) {
    const s = String((st && st.title) || '台').trim();
    return s.slice(0, 2);
  }

  /* ── 电台元数据缓存：列表 / 最近收听 / 深链都从这里取 ── */
  function cleanMeta(st) {
    return {
      id: String(st.id || ''),
      title: String(st.title || ''),
      sub: String(st.sub || ''),
      image: String(st.image || ''),
      province: String(st.province || '')
    };
  }
  function knownAll() {
    let all = null;
    try { all = FM.store.read('radio.known', {}); } catch (e) {}
    return all && typeof all === 'object' ? all : {};
  }
  function remember(st) {
    if (!st || !st.id) return null;
    const id = String(st.id);
    const all = knownAll();
    const prev = mem[id] || all[id] || {};
    const merged = Object.assign({}, prev, st, { id: id });
    if ((!st.ytUrls || !st.ytUrls.length) && prev.ytUrls && prev.ytUrls.length) merged.ytUrls = prev.ytUrls.slice();
    mem[id] = merged;
    all[id] = cleanMeta(merged);
    const keys = Object.keys(all);
    if (keys.length > 80) keys.slice(0, keys.length - 80).forEach(function (k) { delete all[k]; });
    try { FM.store.write('radio.known', all); } catch (e) {}
    return merged;
  }
  function known(id) {
    const key = String(id || '');
    if (!key) return null;
    if (mem[key]) return mem[key];
    const all = knownAll();
    if (all[key]) { mem[key] = Object.assign({}, all[key]); return mem[key]; }
    const hit = FM.ytradio.recent().filter(function (r) { return String(r.id) === key; })[0];
    if (hit) { mem[key] = Object.assign({}, hit); return mem[key]; }
    return null;
  }
  async function findStation(id) {
    const key = String(id || '');
    const hit = known(key);
    if (hit) return hit;
    /* 先按 id 取单台（服务端命中缓存，毫秒级）；取不到再拉全国目录 */
    try {
      const one = await FM.ytradio.station(key, '');
      if (one) { remember(one); return known(key); }
    } catch (e) {}
    const list = await FM.ytradio.stations({ meta: true });
    (list || []).forEach(remember);
    return known(key);
  }

  /* ── 节目单 ── */
  async function fetchProgramsDate(stid, date, force) {
    const key = String(stid) + '|' + date;
    const c = progCache[key];
    if (!force && c && Date.now() - c.t < PROG_TTL) return c.list.slice();
    const list = await FM.ytradio.programs(String(stid), date);
    const arr = list || [];
    progCache[key] = { t: Date.now(), list: arr };
    return arr.slice();
  }
  async function fetchPrograms(stid, off, force) {
    return fetchProgramsDate(stid, dateStr(off), force);
  }
  /* 这个台到底有没有节目单：当天/当前页签已加载的数据 + 本会话缓存里任意一天非空。
     （节目单接口对没有排播的台返回空数组，不是报错）
     返回 'yes' | 'no' | 'unknown'：unknown = 还没取到数据，不能下结论 */
  function programsStatus(c) {
    if (!c) return 'no';
    if (c.today && c.today.length) return 'yes';
    if (c.list && c.list.length) return 'yes';
    const prefix = String(c.id) + '|';
    const keys = Object.keys(progCache);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i].indexOf(prefix) === 0 && progCache[keys[i]] && progCache[keys[i]].list.length) return 'yes';
    }
    /* 「没有节目单」的判定只在一段时间内有效：排播表可能稍后才上传，过期后重新探测 */
    if (c.progKnownAt && Date.now() - c.progKnownAt < PROG_NO_TTL) return 'no';
    return 'unknown';
  }
  /* 节目单页的日期页签覆盖 前天/昨天/今天/明天，所以「有没有」按这四天判断；
     任一天有内容就算有节目单（有些台只排了明天的表）。四天并发取，
     取不到（网络失败）时返回 unknown，让页面照常打开并给重试，不误判成「没有节目单」。 */
  async function probePrograms(c) {
    if (!c || c.dead) return 'unknown';
    const st = programsStatus(c);
    if (st !== 'unknown') return st;
    /* 连点「节目单」时只发一轮探测 */
    if (c.progProbe) return await c.progProbe;
    c.progProbe = (async function () {
      const dates = [dateStr(-1), dateStr(0), dateStr(1), dateStr(2)];
      const rs = await Promise.all(dates.map(function (d) {
        return fetchProgramsDate(c.id, d, false).then(
          function (arr) { return arr || []; },
          function () { return null; }   /* 取不到这一天的，null 表示失败 */
        );
      }));
      if (c.dead) return 'unknown';
      let ok = 0, has = false;
      for (let i = 0; i < rs.length; i++) {
        if (!rs[i]) continue;
        ok++;
        if (rs[i].length) has = true;
      }
      if (has) return 'yes';
      /* 四天都取到且都是空 → 这个台确实没有节目单；
         全都取不到（网络异常）→ 不能下结论，当作 unknown 让页面打开后给重试 */
      if (!ok) return 'unknown';
      c.progKnownAt = Date.now();
      return 'no';
    })();
    const out = await c.progProbe;
    c.progProbe = null;
    return out;
  }
  function onAirProgram(list, now) {
    if (!list) return null;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (now >= p.start && now < p.end) return p;
    }
    return null;
  }
  function nearestProgram(list, now) {
    if (!list || !list.length) return null;
    const on = onAirProgram(list, now);
    if (on) return on;
    for (let i = 0; i < list.length; i++) if (list[i].start > now) return list[i];
    return list[list.length - 1];
  }
  function stationOfTrack(t) {
    if (!t || !t.radio) return null;
    if (t.station && t.station.id) return t.station;
    const sid = String(t.id || '').replace(/^radio:/, '').split(':')[0];
    return {
      id: sid,
      title: t.live ? String(t.title || '') : String(t.sub || ''),
      sub: t.live ? String(t.sub || '') : '',
      image: t.image || '',
      province: ''
    };
  }
  function isActive(c) {
    const t = P.current;
    const st = stationOfTrack(t);
    return !!(st && st.id === c.id);
  }
  function indexOfId(list, id) {
    for (let i = 0; i < (list || []).length; i++) if (list[i].id === id) return i;
    return -1;
  }
  function liveIdOf(st) { return 'radio:' + String(st.id); }
  function backIdOf(st, p) { return 'radio:' + String(st.id) + ':' + String(p && p.id || ''); }
  /* 直播曲目的 sub 用当天节目单里的当前节目名（比列表接口的 subtitle 更跟得上换档），
     底栏副标题和电台页标题就来自同一份节目单 */
  function liveItem(st, urls, prog) {
    const t = FM.ytradio.liveTrack(st, urls, prog);
    if (prog && prog.name) t.sub = '正在直播：' + prog.name;
    return t;
  }

  /* 按播出顺序把一天的节目排成队列：可回听的过去节目 + 正在直播的当前节目（有线路时） */
  function buildQueue(c, list, now, targetId, extraTrack) {
    const st = c.station;
    const urls = c.liveUrls || [];
    const items = [];
    (list || []).forEach(function (p) {
      const onAir = now >= p.start && now < p.end;
      const past = p.end <= now;
      if (onAir) {
        if (urls.length) items.push(liveItem(st, urls, p));
      } else if (past && p.url) {
        items.push(FM.ytradio.backTrack(st, p));
      }
    });
    if (targetId && !items.some(function (t) { return t.id === targetId; })) {
      if (targetId === liveIdOf(st)) {
        const onAir = onAirProgram(list, now);
        items.push(liveItem(st, urls, extraTrack || onAir || null));
      } else if (extraTrack && extraTrack.id === targetId) {
        items.push(extraTrack);
      }
    }
    items.sort(function (a, b) {
      return ((a.prog && Number(a.prog.start)) || 0) - ((b.prog && Number(b.prog.start)) || 0);
    });
    return items;
  }

  /* 页面打开时，如果正在播的就是这个台，把「只有一台」的队列补成当天节目队列 */
  function attachCurrentToQueue(c) {
    if (!c || c.dead) return;
    const t = P.current;
    if (!t || !t.radio) return;
    const st = stationOfTrack(t);
    if (!st || String(st.id) !== c.id) return;
    if (!c.liveUrls || !c.liveUrls.length) {
      c.liveUrls = (t.live && t.urls && t.urls.length) ? t.urls.slice() : ((c.station.ytUrls || []).slice());
    }
    const now = Date.now();
    const targetId = t.id;
    let q, idx;
    if (t.live) {
      q = buildQueue(c, c.today, now, targetId, t);
      idx = indexOfId(q, targetId);
      if (idx < 0) { q = [t]; idx = 0; }
      /* 底栏副标题同步成节目单里的当前节目（列表接口的 subtitle 有时滞后一轮换档） */
      if (q[idx] && t.live) {
        if (q[idx].sub) t.sub = q[idx].sub;
        if (q[idx].prog) t.prog = q[idx].prog;
      }
    } else {
      const existing = P.queue || [];
      if (existing.length > 1 && indexOfId(existing, targetId) >= 0) {
        /* 弹层/回听入口已经排好的队列就别拆散 */
        const allSame = existing.every(function (x) {
          const s = stationOfTrack(x);
          return s && String(s.id) === c.id;
        });
        if (allSame) { sync(c); return; }
      }
      const extra = FM.ytradio.backTrack(c.station, t.prog || {
        id: String(t.id || '').split(':')[2] || 'p',
        name: t.title, start: 0, end: 0, image: t.image, url: t.directUrl || ''
      });
      q = buildQueue(c, c.today, now, targetId, extra);
      idx = indexOfId(q, targetId);
      if (idx < 0) { q = [extra]; idx = 0; }
    }
    if (idx < 0) return;
    const same = P.queue && P.queue.length === q.length && P.queue.every(function (x, i) { return x.id === q[i].id; }) && P.index === idx;
    if (!same) {
      P.replaceQueue(q, idx);
      /* 队列补全不改当前曲目对象，手动把底栏副标题刷一次（不触发重新载入） */
      if (t.live && FM.ui && typeof FM.ui.paintTrack === 'function') FM.ui.paintTrack(t);
    }
    sync(c);
  }

  /* ── 页面骨架 ── */
  function pageHtml(st) {
    const title = esc(st.title || '电台');
    return '' +
      '<div class="rpp-bg" aria-hidden="true"><i class="rpp-stars"></i><i class="rpp-glow g1"></i><i class="rpp-glow g2"></i><i class="rpp-glow g3"></i></div>' +
      '<div class="rpp-layout">' +
        '<section class="rpp-player" aria-label="电台播放">' +
          '<header class="rpp-topbar">' +
            '<button type="button" class="rpp-collapse" data-rpp="collapse" title="收起" aria-label="收起播放页">' + icon('chevron') + '</button>' +
            '<span class="rpp-onair"><span class="rpp-onair-ico" aria-hidden="true">' + icon('headphones') + '</span><span id="rppOnairText">在线电台</span></span>' +
          '</header>' +
          '<div class="rpp-stage">' +
            '<div class="rpp-cover-wrap">' +
              '<i class="rpp-cover-halo" aria-hidden="true"></i>' +
              '<div class="rpp-cover" id="rppCover"><img id="rppCoverImg" alt="" decoding="async" hidden><span class="rpp-cover-fb" id="rppCoverFb">' + esc(initialOf(st)) + '</span></div>' +
            '</div>' +
            '<div class="rpp-headline">' +
              '<h2 class="rpp-program" id="rppProgram">正在加载…</h2>' +
              '<div class="rpp-time" id="rppTime"></div>' +
              '<div class="rpp-stationrow">' +
                '<div class="rpp-stationbox">' +
                  '<h1 class="rpp-station" id="rppStation"><span id="rppStationName">' + title + '</span></h1>' +
                  '<div class="rpp-host" id="rppHost">' + icon('mic') + '<span id="rppHostText"></span></div>' +
                '</div>' +
              '</div>' +
              '<div class="rpp-tags" id="rppTags"></div>' +
            '</div>' +
          '</div>' +
          '<div class="rpp-progress" id="rppProgress">' +
            '<div class="rpp-progress-row">' +
              '<button type="button" class="rpp-skip" id="rppBack15" title="后退 15 秒" aria-label="后退 15 秒">' + icon('back') + '</button>' +
              '<div class="rpp-scrub live" id="rppScrub" role="slider" aria-label="播放进度" tabindex="0" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">' +
                '<div class="rpp-track" aria-hidden="true">' +
                  '<span class="rpp-wave-bg"><i></i></span>' +
                  '<span class="rpp-wave-fg"><i></i></span>' +
                  '<i class="rpp-knob"></i>' +
                '</div>' +
                '<div class="rpp-tip" id="rppTip">--:--</div>' +
              '</div>' +
              '<button type="button" class="rpp-skip" id="rppFwd30" title="前进 30 秒" aria-label="前进 30 秒">' + icon('fwd30') + '</button>' +
              '<div class="rpp-times"><span id="rppStart">--:--:--</span><span id="rppEnd">--:--:--</span></div>' +
            '</div>' +
          '</div>' +
          '<div class="rpp-controls">' +
            '<button type="button" class="rpp-ctl" id="rppItemMenu" data-rpp="item-menu" title="关注与更多" aria-label="关注与更多">' + icon('star-menu') + '</button>' +
            '<button type="button" class="rpp-ctl lg" id="rppPrev" title="上一档节目" aria-label="上一档节目">' + icon('rprev') + '</button>' +
            '<button type="button" class="rpp-play" id="rppPlay" title="播放 / 暂停" aria-label="播放">' + icon('play') + '</button>' +
            '<button type="button" class="rpp-ctl lg" id="rppNext" title="下一档节目" aria-label="下一档节目">' + icon('rnext') + '</button>' +
            '<button type="button" class="rpp-ctl" id="rppMore" title="播放设置" aria-label="播放设置">' + icon('gear-tile') + '</button>' +
          '</div>' +
          '<div class="rpp-actionbar">' +
            '<button type="button" class="rpp-act" data-rpp="programs">' + icon('calendar') + '<span>节目单</span></button>' +
            '<button type="button" class="rpp-act-center" data-rpp="follow" id="rppFollowMain" aria-pressed="false">' + icon('plus') + '<span>关注</span></button>' +
            '<button type="button" class="rpp-act" data-rpp="switch">' + icon('swap') + '<span>换台</span></button>' +
          '</div>' +
        '</section>' +
        '<section class="rpp-programs" id="rppPrograms" aria-label="节目列表">' +
          '<header class="rpp-proghead">' +
            '<div><div class="rpp-kicker">节目单</div><h2 id="rppProgTitle">今日节目</h2></div>' +
            '<div class="rpp-days" role="tablist" aria-label="选择日期">' +
              '<button type="button" class="rpp-day on" data-off="0" role="tab" aria-selected="true">今天</button>' +
              '<button type="button" class="rpp-day" data-off="1" role="tab" aria-selected="false">昨天</button>' +
              '<button type="button" class="rpp-day" data-off="2" role="tab" aria-selected="false">前天</button>' +
            '</div>' +
          '</header>' +
          '<div class="rpp-progsub" id="rppProgSub"></div>' +
          '<div class="rpp-proglist" id="rppProgList"><div class="rpp-loading"><i></i><span>正在加载节目单…</span></div></div>' +
        '</section>' +
      '</div>';
  }

  function missingHtml(id) {
    return '' +
      '<div class="rpp-bg" aria-hidden="true"><i class="rpp-stars"></i><i class="rpp-glow g1"></i><i class="rpp-glow g2"></i><i class="rpp-glow g3"></i></div>' +
      '<div class="rpp-missing">' +
        '<div class="rpp-missing-art">' + icon('radio') + '</div>' +
        '<h2>未找到这个电台</h2>' +
        '<p>电台可能已下线，或这个链接已经失效。</p>' +
        '<div class="rpp-missing-acts">' +
          '<button type="button" class="rpp-missing-btn primary" data-rpp="retry-station" data-id="' + esc(id) + '">重新加载</button>' +
          '<button type="button" class="rpp-missing-btn" data-rpp="back-list">返回广播</button>' +
        '</div>' +
      '</div>';
  }

  /* ── 图片：加载前隐藏、失败退回台标/首字，切换节目时做一次轻微的淡入 ── */
  function paintCover(url, isProgram, fallbackText) {
    const box = $('#rppCover'), img = $('#rppCoverImg'), fb = $('#rppCoverFb');
    if (!box || !img) return;
    const next = safeUrl(url);
    const changed = ctx.coverUrl !== next;
    ctx.coverUrl = next;
    box.classList.toggle('is-program', !!isProgram);
    if (fb) fb.textContent = fallbackText || '';
    if (!next) {
      img.hidden = true;
      img.onload = img.onerror = null;
      img.removeAttribute('src');
      box.classList.remove('has-img');
    } else {
      if (img.getAttribute('src') !== next) {
        img.hidden = true;
        img.onload = function () {
          if (!ctx || ctx.dead) return;
          if (img.getAttribute('src') !== next) return;
          img.hidden = false;
          box.classList.add('has-img');
        };
        img.onerror = function () {
          if (img.getAttribute('src') !== next) return;
          img.hidden = true;
          box.classList.remove('has-img');
        };
        img.src = next;
      } else if (img.complete && img.naturalWidth > 0) {
        img.hidden = false;
        box.classList.add('has-img');
      }
    }
    if (changed) {
      box.classList.remove('is-swap');
      void box.offsetWidth;
      box.classList.add('is-swap');
    }
  }
  /* ── 关注 / 音量 / 模式 / 定时（局部刷新） ── */
  function applyFollow() {
    if (!ctx) return;
    const on = FM.ytradio.isFollowed(ctx.id);
    const main = $('#rppFollowMain');
    if (main) {
      main.innerHTML = icon(on ? 'check' : 'plus') + '<span>' + (on ? '已关注' : '关注') + '</span>';
      main.classList.toggle('on', on);
      main.setAttribute('aria-pressed', on ? 'true' : 'false');
      main.title = on ? '已关注，点击取消' : '关注这个电台';
    }
  }

  function applyVolume(v, muted) {
    const vol = $('#rppVol');
    if (!vol) return;
    const n = Math.round((muted ? 0 : (Number(v) || 0)) * 100);
    vol.style.setProperty('--p', n + '%');
    vol.setAttribute('aria-valuenow', String(n));
    const num = $('#rppVolNum');
    if (num) num.textContent = String(n);
    const btn = $('#rppVolBtn');
    if (btn) {
      btn.innerHTML = icon(muted || n === 0 ? 'mute' : 'volume');
      btn.title = muted ? '取消静音' : '静音';
      btn.setAttribute('aria-label', btn.title);
    }
  }

  function applyLoop(l) {
    const btn = $('#rppMode');
    if (!btn) return;
    const ic = $('#rppModeIcon'), txt = $('#rppModeText');
    if (ic) ic.innerHTML = icon(P.loopIcon);
    if (txt) txt.textContent = P.loopLabel;
    btn.title = '播放模式：' + P.loopLabel + '（点击切换）';
    btn.classList.toggle('on', l !== 'all');
  }

  function applySleepTag(left, mode) {
    const tag = $('#rppTagSleep');
    if (!tag) return;
    tag.classList.toggle('on', !!mode);
    if (!mode) { tag.textContent = '定时'; tag.title = '定时关闭'; return; }
    const min = Math.max(1, Math.ceil((left || 0) / 60000));
    tag.textContent = '定时中';
    tag.title = mode === 'chapter' ? '本档播完暂停' : min + ' 分钟后关闭';
  }

  /* ── 播放音质偏好 / 排序 ── */
  function radioQuality() {
    try { return FM.store.read('radioQuality') === 'high' ? 'high' : 'std'; }
    catch (e) { return 'std'; }
  }
  function setRadioQuality(q) {
    try { FM.store.write('radioQuality', q === 'high' ? 'high' : 'std'); } catch (e) {}
  }
  /* 按音质偏好把候选线路排序：偏好的码率子集排前，其余保留原顺序，去重。
     按路径去重（忽略 ?key= 令牌）：同一路线的 H5 / PC 地址可能 key 不同。 */
  function orderUrlsByQuality(st, urls) {
    const list = (urls || []).slice();
    const pref = radioQuality();
    const first = ((pref === 'high' ? (st && st.hiUrls) : (st && st.loUrls)) || []).slice();
    if (!first.length) return list;
    const out = [], seen = Object.create(null);
    function base(u) { return String(u || '').split('#')[0].split('?')[0]; }
    function add(u) {
      if (!u) return;
      const b = base(u);
      if (b && seen[b]) return;
      if (b) seen[b] = 1;
      out.push(u);
    }
    first.forEach(add);
    list.forEach(add);
    return out;
  }

  /* ── 播放设置弹层：播放音质（高品质/标准）+ 定时关闭（关/30/60/90） ── */
  function openSettingsSheet() {
    if (!ui.openModal) return null;
    const wrap = U.el('div', { class: 'rpp-q' });
    function sleepSel() {
      if (P.sleepMode === 'time' && P.sleepTotal) {
        const m = Math.round(P.sleepTotal / 60000);
        if (m === 30 || m === 60 || m === 90) return String(m);
        return ''; /* 15/45 等非三档：不高亮任何档，避免误显示成「关」 */
      }
      if (P.sleepMode === 'chapter') return ''; /* 电台不提供「本集播完」，同样不高亮 */
      return '0';
    }
    function ticks() {
      return '<span class="rpp-q-ticks" aria-hidden="true"><i></i><i></i><i></i></span>';
    }
    function render() {
      const q = radioQuality();
      const s = sleepSel();
      const stops = [
        { v: '0', label: '关' }, { v: '30', label: '30' },
        { v: '60', label: '60' }, { v: '90', label: '90' }
      ];
      wrap.innerHTML =
        '<div class="rpp-sw-handle" aria-hidden="true"></div>' +
        '<div class="rpp-q-body">' +
          '<section class="rpp-q-sec"><h3 class="rpp-q-title">播放音质</h3>' +
            '<div class="rpp-q-seg q2" role="group" aria-label="播放音质">' +
              '<button type="button" class="rpp-q-opt' + (q === 'high' ? ' on' : '') + '" data-kind="quality" data-v="high" aria-pressed="' + (q === 'high') + '">高品质</button>' +
              '<button type="button" class="rpp-q-opt' + (q !== 'high' ? ' on' : '') + '" data-kind="quality" data-v="std" aria-pressed="' + (q !== 'high') + '">标准</button>' +
            '</div>' +
          '</section>' +
          '<section class="rpp-q-sec"><h3 class="rpp-q-title">定时关闭</h3>' +
            '<div class="rpp-q-ruler" role="group" aria-label="定时关闭">' +
              stops.map(function (it, i) {
                const on = s === it.v;
                return (i ? ticks() : '') +
                  '<button type="button" class="rpp-q-stop' + (on ? ' on' : '') + '" data-kind="sleep" data-v="' + it.v + '" aria-pressed="' + on + '">' + it.label + '</button>';
              }).join('') +
            '</div>' +
          '</section>' +
        '</div>';
    }
    render();
    const m = ui.openModal({ title: '', body: wrap, cls: 'rpp-q-modal', maskCls: 'rpp-switch-mask', actions: [] });
    wrap.addEventListener('click', function (e) {
      const qbtn = e.target.closest('.rpp-q-opt');
      if (qbtn) {
        const v = qbtn.dataset.v === 'high' ? 'high' : 'std';
        if (v !== radioQuality()) {
          setRadioQuality(v);
          /* 正在听本台直播：以新码率顺序重连（回听态不动） */
          const t = P.current;
          if (ctx && !ctx.dead && isActive(ctx) && t && t.radio && t.live) {
            playLive(ctx.station, { force: true, fresh: true });
          }
          const qt = $('#rppQualTag');
          if (qt) qt.textContent = v === 'high' ? '高品质' : '标准';
        }
        render();
        return;
      }
      const sbtn = e.target.closest('.rpp-q-stop');
      if (sbtn) {
        const n = Number(sbtn.dataset.v) || 0;
        P.setSleep(n);
        ui.toast(n ? '将在 ' + n + ' 分钟后暂停' : '已关闭定时');
        render();
      }
    });
    return m;
  }

  /* ── 星标菜单弹层：直播 / 回听两套操作（固定白底，对齐截图） ── */
  function progFavKey(sid, prog) {
    if (!prog) return '';
    const pid = String(prog.id || '').trim();
    if (pid) return String(sid) + ':' + pid;
    return String(sid) + ':' + String(prog.name || '') + ':' + String(Number(prog.start) || 0);
  }
  function progFavIds() {
    try {
      const list = FM.store.read('radioFavProgs', []);
      return Array.isArray(list) ? list.map(String) : [];
    } catch (e) { return []; }
  }
  function isProgFav(key) { return !!key && progFavIds().indexOf(key) >= 0; }
  function toggleProgFav(key) {
    if (!key) return false;
    const list = progFavIds();
    const at = list.indexOf(key);
    const next = at < 0;
    if (next) list.unshift(key); else list.splice(at, 1);
    try { FM.store.write('radioFavProgs', list); } catch (e) {}
    return next;
  }
  function ymdOf(ms) {
    const d = new Date(Number(ms) || 0);
    if (!(d.getTime() > 0)) return '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function imThumb(src, text) {
    const s = safeUrl(src);
    if (s) return '<img loading="lazy" src="' + esc(s) + '" alt="">';
    return '<span>' + esc(text || '') + '</span>';
  }
  function openItemMenu() {
    if (!ctx || ctx.dead || !ui.openModal) return null;
    const c = ctx;
    const t = P.current;
    const active = isActive(c) && t && t.radio;
    const isBack = !!(active && !t.live);
    const sid = String(c.id);
    const station = (isBack && t.station) ? t.station : c.station;
    const prog = isBack ? (t.prog || { id: '', name: t.title || '节目回听', start: 0, end: 0, image: '' }) : null;
    const wrap = U.el('div', { class: 'rpp-im' });

    function liveHead() {
      const st = c.station;
      const on = onAirProgram(c.today, Date.now());
      let progName = '';
      if (active && t && t.live) progName = (t.prog && t.prog.name) || '';
      if (!progName && on && on.name) progName = on.name;
      const sub = progName ? '正在直播：' + progName : '正在直播';
      return '<div class="rpp-im-thumb">' + imThumb(st.image, initialOf(st)) + '</div>' +
        '<div class="rpp-im-titles">' +
          '<div class="rpp-im-title">' + esc(st.title || '电台') + '</div>' +
          '<div class="rpp-im-sub">' + esc(sub) + '</div>' +
        '</div>';
    }
    function backHead() {
      const name = String(prog.name || t.title || '节目回听');
      const ymd = ymdOf(prog.start);
      const title = name + (ymd ? ' ' + ymd : '');
      const img = prog.image || (station && station.image) || '';
      return '<div class="rpp-im-thumb">' + imThumb(img, name.charAt(0)) + '</div>' +
        '<div class="rpp-im-titles">' +
          '<div class="rpp-im-title">' + esc(title) + '</div>' +
        '</div>';
    }
    function followRow() {
      const on = FM.ytradio.isFollowed(sid);
      return '<button type="button" class="rpp-im-row' + (on ? ' is-on' : '') + '" data-im="follow" aria-pressed="' + (on ? 'true' : 'false') + '">' +
        '<span class="rpp-im-ico">' + icon(on ? 'star-solid' : 'star-line') + '</span>' +
        '<span class="rpp-im-label">' + (on ? '已关注' : '关注') + '</span>' +
      '</button>';
    }
    function programsRow() {
      if (programsStatus(c) !== 'yes') return '';
      return '<button type="button" class="rpp-im-row" data-im="programs">' +
        '<span class="rpp-im-ico">' + icon('list') + '</span>' +
        '<span class="rpp-im-label">查看节目单</span>' +
      '</button>';
    }
    function stationRow() {
      const on = FM.ytradio.isFollowed(sid);
      const nm = (station && station.title) || '电台';
      return '<div class="rpp-im-row rpp-im-row-static">' +
        '<span class="rpp-im-ico">' + icon('radio') + '</span>' +
        '<span class="rpp-im-label rpp-im-label-ell">所属电台：' + esc(nm) + '</span>' +
        '<button type="button" class="rpp-im-pill' + (on ? ' on' : '') + '" data-im="station-follow" aria-pressed="' + (on ? 'true' : 'false') + '">' + (on ? '已关注' : '关注') + '</button>' +
      '</div>';
    }
    function favRow() {
      const key = progFavKey(sid, prog);
      const on = isProgFav(key);
      return '<button type="button" class="rpp-im-row' + (on ? ' is-on' : '') + '" data-im="fav" aria-pressed="' + (on ? 'true' : 'false') + '">' +
        '<span class="rpp-im-ico">' + icon(on ? 'star-solid' : 'star-line') + '</span>' +
        '<span class="rpp-im-label">' + (on ? '已收藏' : '收藏单集') + '</span>' +
      '</button>';
    }
    function render() {
      const body = isBack
        ? '<div class="rpp-im-head">' + backHead() + '</div>' +
          '<div class="rpp-im-list">' + stationRow() + favRow() + '</div>'
        : '<div class="rpp-im-head">' + liveHead() + '</div>' +
          '<div class="rpp-im-list">' + followRow() + programsRow() + '</div>';
      wrap.innerHTML =
        '<div class="rpp-im-handle" aria-hidden="true"></div>' +
        '<div class="rpp-im-scroll">' + body + '</div>' +
        '<button type="button" class="rpp-im-close" data-im="close">关闭</button>';
    }
    render();
    const m = ui.openModal({ title: '', body: wrap, cls: 'rpp-item-modal', maskCls: 'rpp-switch-mask', actions: [] });
    wrap.addEventListener('click', function (e) {
      const el = e.target.closest('[data-im]');
      if (!el) return;
      const act = el.dataset.im;
      if (act === 'close') { m.close(); return; }
      if (act === 'follow' || act === 'station-follow') {
        const on = FM.ytradio.toggleFollow(sid);
        applyFollow();
        ui.toast(on ? '已关注 ' + (station.title || '') : '已取消关注 ' + (station.title || ''));
        render();
        return;
      }
      if (act === 'programs') { m.close(); openProgramsPage(); return; }
      if (act === 'fav') {
        const on = toggleProgFav(progFavKey(sid, prog));
        ui.toast(on ? '已收藏单集' : '已取消收藏');
        render();
        return;
      }
    });
    return m;
  }

  /* ── 节目单渲染 ── */
  function rowHtml(p, i, now) {
    const onAir = now >= p.start && now < p.end;
    const past = p.end <= now;
    const playable = onAir || (past && !!p.url);
    const badge = onAir
      ? '<span class="rpp-prog-badge live"><i></i>直播中</span>'
      : (past
        ? (p.url ? '<span class="rpp-prog-badge back">回听</span>' : '<span class="rpp-prog-badge none">无回听</span>')
        : '<span class="rpp-prog-badge todo">未播</span>');
    const dur = durText(p.end - p.start);
    const meta = '<span>' + rangeText(p) + '</span>' + (dur ? '<i class="dot"></i><span class="dur">' + icon('clock') + esc(dur) + '</span>' : '');
    return '<button type="button" class="rpp-prog' + (onAir ? ' on-air' : '') + (past ? ' past' : ' future') + (playable ? '' : ' off') + '"' +
      ' data-i="' + i + '" data-pid="' + esc(p.id) + '"' + (playable ? '' : ' data-off="1" aria-disabled="true"') + '>' +
      '<span class="rpp-prog-eq" aria-hidden="true"><i></i><i></i><i></i></span>' +
      '<span class="rpp-prog-main">' +
        '<span class="rpp-prog-name">' + esc(p.name) + '</span>' +
        '<span class="rpp-prog-meta">' + meta + '</span>' +
      '</span>' +
      badge +
    '</button>';
  }

  function renderPrograms(c) {
    const host = c.el.querySelector('#rppProgList');
    const title = c.el.querySelector('#rppProgTitle');
    const sub = c.el.querySelector('#rppProgSub');
    if (!host) return;
    if (title) title.textContent = DAY_LABEL[c.dayOff] || '节目单';
    c.el.querySelectorAll('.rpp-day').forEach(function (b) {
      const on = Number(b.dataset.off) === c.dayOff;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    const now = Date.now();
    if (!c.list.length) {
      host.innerHTML = '<div class="rpp-empty">' + icon('calendar') + '<span>' + (DAY_TAG[c.dayOff] || '这一天') + '没有节目单</span></div>';
      if (sub) sub.textContent = '';
      return;
    }
    if (sub) {
      const onAir = c.dayOff === 0 ? onAirProgram(c.today, now) : null;
      sub.innerHTML = '<span>' + (DAY_TAG[c.dayOff] || '') + ' · 共 ' + c.list.length + ' 档</span>' +
        (onAir ? '<i class="dot"></i><span class="live">正在直播《' + esc(onAir.name) + '》</span>' : '');
    }
    host.innerHTML = c.list.map(function (p, i) { return rowHtml(p, i, now); }).join('');
    syncRows(c);
    /* 节目列表在卡片内自己滚：首屏（或换日期后）把正在直播 / 正在回听的那一行滚进列表可视区，
       不把整页滚走；列表末尾不补空位，避免当前节目在末尾时面板下方出现大片空白 */
    if (!c.rowsScrolled) {
      const row = host.querySelector('.rpp-prog.on-air, .rpp-prog.playing');
      if (row && host.scrollHeight > host.clientHeight + 4) {
        const top = row.getBoundingClientRect().top - host.getBoundingClientRect().top + host.scrollTop;
        host.scrollTop = Math.min(host.scrollHeight - host.clientHeight, Math.max(0, top - 6));
      } else {
        host.scrollTop = 0;
      }
      c.rowsScrolled = true;
    }
  }

  function syncRows(c) {
    if (!c || c.dead || !c.el) return;
    const t = P.current;
    const active = isActive(c);
    const now = Date.now();
    c.el.querySelectorAll('.rpp-prog').forEach(function (row) {
      const p = c.list[Number(row.dataset.i)];
      if (!p) return;
      const onAir = now >= p.start && now < p.end;
      const playing = !!(active && t && ((t.live && onAir) || (!t.live && t.prog && String(t.prog.id) === String(p.id))));
      row.classList.toggle('on-air', onAir);
      row.classList.toggle('playing', playing);
    });
  }

  function paintFollowStates() {
    applyFollow();
  }

  /* ── 进度条 ── */
  function paintProgress(c) {
    c = c || ctx;
    if (!c || c.dead) return;
    const scrub = $('#rppScrub'), tip = $('#rppTip'), startEl = $('#rppStart'), endEl = $('#rppEnd');
    const prog = $('#rppProgress');
    if (!scrub) return;
    /* 拖动中填充/时间由 preview() 接管，别让每秒的 tick / time 事件把手指位置覆盖回去 */
    if (scrub.classList.contains('dragging')) return;
    const t = P.current;
    const active = isActive(c);
    const isBack = !!(active && t && !t.live);
    if (prog) prog.classList.toggle('is-back', isBack);
    let pct = 0, tipText = '--:--', sTxt = '--:--:--', eTxt = '--:--:--';
    if (isBack) {
      const d = (P.loaded && P.media && isFinite(P.media.duration) && P.media.duration > 0) ? P.media.duration : 0;
      const dur = d || Number(t.duration) || (t.prog && t.prog.end > t.prog.start ? (t.prog.end - t.prog.start) / 1000 : 0) || 0;
      const pos = P.loaded ? clamp(Number(P.media.currentTime) || 0, 0, dur || Infinity) : 0;
      pct = dur > 0 ? clamp(pos / dur * 100, 0, 100) : 0;
      tipText = fmtT(pos);
      sTxt = fmtT(0);
      eTxt = dur > 0 ? fmtT(dur) : '--:--';
      scrub.classList.remove('live');
      scrub.classList.add('seekable');
    } else {
      scrub.classList.add('live');
      scrub.classList.remove('seekable');
      const now = Date.now();
      const onAir = onAirProgram(c.today, now);
      tipText = fmtHMS(now);
      if (onAir && onAir.end > onAir.start) {
        pct = clamp((now - onAir.start) / (onAir.end - onAir.start) * 100, 0, 100);
        sTxt = fmtHMS(onAir.start);
        eTxt = fmtHMS(onAir.end);
      } else if (!c.today || !c.today.length) {
        /* 无排播台：按合成全天 00:00-24:00 推进（进度随当天时刻，照云听） */
        const d0 = new Date(now);
        d0.setHours(0, 0, 0, 0);
        pct = clamp((now - d0.getTime()) / 86400000 * 100, 0, 100);
        sTxt = '00:00:00';
        eTxt = '24:00:00';
      } else {
        /* 有节目单但当前不在任何节目区间（空档）：保持原逻辑 */
        pct = 100;
        sTxt = '直播中';
        eTxt = '直播中';
      }
    }
    scrub.style.setProperty('--p', pct.toFixed(2) + '%');
    scrub.style.setProperty('--tipx', clamp(pct, 8, 92).toFixed(2) + '%');
    scrub.setAttribute('aria-valuenow', String(Math.round(pct)));
    scrub.setAttribute('aria-valuetext', tipText);
    if (tip) tip.textContent = tipText;
    if (startEl) startEl.textContent = sTxt;
    if (endEl) endEl.textContent = eTxt;
  }

  /* ── 主同步：把当前曲目 / 当天的直播节目映射到页面所有区块 ── */
  function sync(c) {
    c = c || ctx;
    if (!c || c.dead || !c.el) return;
    const st = c.station;
    const now = Date.now();
    const t = P.current;
    const active = isActive(c);
    const activeLive = !!(active && t && t.live);
    const activeBack = !!(active && t && !t.live);
    const onAir = onAirProgram(c.today, now);
    /* 不要在此处更新 c.onAirId：它由 tick 用于「换档」检测，
       若 sync 提前更新，恰逢换档时会让 tick 漏掉一次换档处理 */

    /* 当前展示的节目：回听中是正在回听的那一档，其余时候跟着当天节目单走 */
    const fallbackLive = activeLive ? {
      id: '', name: (t.prog && t.prog.name) || radioLiveSub(t), start: t.prog ? t.prog.start : 0, end: t.prog ? t.prog.end : 0,
      image: (t.prog && t.prog.image) || '', des: (t.prog && t.prog.des) || ''
    } : null;
    const nearest = nearestProgram(c.today, now);
    let shown, mode;
    if (activeBack) {
      shown = t.prog || { id: '', name: t.title || '节目回听', start: 0, end: 0, image: '', des: '' };
      mode = 'back';
    } else if (onAir) {
      shown = onAir;
      mode = 'live';
    } else if (fallbackLive) {
      shown = fallbackLive;
      mode = 'live';
    } else if (nearest && nearest.start > now) {
      shown = nearest;
      mode = 'upcoming';
    } else if (nearest) {
      shown = nearest;
      mode = 'idle';
    } else {
      /* 无排播台：仍按「正在直播」处理（时段 00:00-24:00，进度按全天时刻推进） */
      shown = { id: '', name: String(st.sub || '').replace(/^正在直播[：:]\s*/, '').trim(), start: 0, end: 0, image: '', des: '' };
      mode = 'live';
    }

    /* 电台名称 / 主播信息 */
    const nameEl = $('#rppStationName');
    if (nameEl) nameEl.textContent = st.title || '电台';
    const hostEl = $('#rppHostText');
    if (hostEl) {
      hostEl.textContent = (st.province ? '地方台官方主播' : '国家台官方主播') + ' · ' + (st.province ? '地方电台' : '24 小时直播');
    }

    /* 顶行状态 */
    const top = $('#rppOnairText');
    if (top) {
      top.textContent = mode === 'live' ? '正在直播' : mode === 'back' ? '节目回听' : mode === 'upcoming' ? '即将播出' : '在线电台';
    }

    /* 封面：回听优先节目图，其余用台标（直播/未播时台标就是设计稿里的大白圆） */
    const progCover = activeBack && safeUrl(shown.image) ? shown.image : '';
    const cover = progCover || safeUrl(st.image);
    paintCover(cover, !!progCover, initialOf(st));

    /* 节目名 / 时间 / 标签 */
    const progEl = $('#rppProgram');
    if (progEl) {
      const rawName = String(shown.name || '').trim();
      /* 接口对无排播的台会把 subtitle 返回成「暂无节目单」，回退文案「直播中」也不是节目名 */
      const nameMissing = !rawName || rawName === '直播中' || rawName === '正在直播' || /^暂无节目单/.test(rawName);
      const titleText = (mode === 'live' && nameMissing) ? '正在直播' : (rawName || '暂无节目');
      progEl.textContent = titleText;
      progEl.title = titleText === '正在直播' ? '' : rawName;
    }
    const timeEl = $('#rppTime');
    if (timeEl) {
      const range = rangeText(shown);
      /* 设计稿只显示播出时段（如 19:00-20:00），不带时长后缀；无节目时段才退回状态文案 */
      if (range) timeEl.textContent = range;
      else if (mode === 'live') timeEl.textContent = '00:00-24:00';
      else if (mode === 'back' && t && t.duration) timeEl.textContent = '节目回听 · ' + durText(t.duration * 1000);
      else timeEl.textContent = st.sub || '暂无节目单信息';
    }
    const tags = $('#rppTags');
    if (tags) {
      /* 回听时第一枚标签就是「回到直播」的入口——原来那块直播卡片删掉后，
         这是页面上唯一不用进「更多」菜单就能切回直播的地方 */
      const first = mode === 'live' ? '<span class="rpp-tag">直播</span>'
        : mode === 'back' ? '<button type="button" class="rpp-tag back rpp-tag-btn" data-rpp="back-live" title="回到直播">回到直播</button>'
          : mode === 'upcoming' ? '<span class="rpp-tag">即将播出</span>'
            : '<span class="rpp-tag">电台</span>';
      const qual = radioQuality() === 'high' ? '高品质' : '标准';
      tags.innerHTML = first + '<span class="rpp-tag" id="rppQualTag">' + qual + '</span>' +
        '<button type="button" class="rpp-tag rpp-tag-btn" id="rppTagSleep" data-rpp="sleep" title="定时关闭">定时</button>';
      applySleepTag(P.sleepLeft, P.sleepMode);
    }

    /* 播放 / 上下档状态 */
    paintControls(c);
    paintProgress(c);
    syncRows(c);
    applyFollow();
    applyVolume(P.volume, P.muted);
    applyLoop(P.loop);
  }

  function radioLiveSub(t) {
    const raw = String((t && t.sub) || '').trim();
    if (!raw) return '直播中';
    if (raw.indexOf('正在直播') === 0) return raw.replace(/^正在直播[：:]\s*/, '').trim() || '直播中';
    return raw;
  }

  function paintControls(c) {
    if (!c || c.dead) return;
    const t = P.current;
    const active = isActive(c);
    const playing = !!(active && P.playing);
    const playBtn = $('#rppPlay');
    if (playBtn) {
      playBtn.innerHTML = icon(playing ? 'pause' : 'play');
      playBtn.classList.toggle('playing', playing);
      playBtn.classList.toggle('is-loading', !!c.loading);
      playBtn.setAttribute('aria-label', playing ? '暂停' : '播放');
      playBtn.title = playing ? '暂停' : '播放';
    }
    /* 进度条波浪跟随播放态：暂停 / 未在播本台时静态 */
    const scrub = $('#rppScrub');
    if (scrub) scrub.classList.toggle('playing', playing);
    const prev = $('#rppPrev'), next = $('#rppNext');
    const canNav = active && t && t.radio;
    const hasPrev = !!(canNav && P.index > 0);
    const hasNext = !!(canNav && P.index < P.queue.length - 1);
    if (prev) {
      prev.disabled = !hasPrev;
      prev.title = hasPrev ? '上一档节目' : '已经是第一个节目';
      prev.setAttribute('aria-label', prev.title);
    }
    if (next) {
      next.disabled = !hasNext;
      next.title = hasNext ? '下一档节目' : '已经是最后一个节目';
      next.setAttribute('aria-label', next.title);
    }
  }

  /* ── 起播 / 切档 ── */
  async function playLive(st, opts) {
    const o = opts || {};
    if (!st || !st.id) return false;
    const seq = ++playSeq;
    const sid = String(st.id);
    const cur = P.current, m = P.media;
    /* 同台且媒体还在（在播 / 暂停 / 缓冲）：直接恢复；上次全线路失败时 src 已空，走下面重取 */
    if (!o.force && cur && cur.id === liveIdOf(st) && m && m.src && !m.error) {
      P.play();
      if (ctx && ctx.id === sid && !ctx.dead) {
        ctx.liveUrls = (cur.urls && cur.urls.length) ? cur.urls.slice() : ctx.liveUrls;
        attachCurrentToQueue(ctx);
      }
      return true;
    }
    let live = remember(st) || Object.assign({}, st, { id: sid });
    /* 开播前现取一次台信息，线路 key 过期时能换新的。
       列表页只存了元数据（没有直播 URL），所以这里必须拿到带 URL 的数据；
       走「单台」接口，服务端按 id 取，不用为了一台把整省列表重新拉一遍。 */
    if (o.fresh || !live.ytUrls || !live.ytUrls.length) {
      try {
        const one = await FM.ytradio.station(sid, live.province);
        if (one) {
          remember(one);
          const hit = known(sid);
          if (hit) {
            hit.province = hit.province || live.province || '';
            hit.sub = hit.sub || live.sub || '';
            hit.image = hit.image || live.image || '';
            live = hit;
          }
        }
      } catch (e) {
        /* 单台取不到就退回整省列表（中央台没有省份码，只能这么找） */
        try {
          const list = await FM.ytradio.stations(live.province ? { provinceCode: live.province } : {});
          (list || []).forEach(remember);
          const hit = known(sid);
          if (hit) live = hit;
        } catch (e2) {}
      }
    }
    if (seq !== playSeq) return false;
    let urls = [];
    try { urls = await FM.ytradio.resolveStream(live); } catch (e) { urls = []; }
    if (seq !== playSeq) return false;
    let allUrls = urls && urls.length ? urls.slice() : (live.ytUrls || []).slice();
    /* 刷新线路拿不到时用刚拿到的原线路兜底（refresh 失败不把可用线路丢掉） */
    if (!allUrls.length && st.ytUrls && st.ytUrls.length) allUrls = st.ytUrls.slice();
    /* 按「播放音质」偏好把首选码率排到前面（HLS/顺序试线路时优先命中） */
    allUrls = orderUrlsByQuality(live, allUrls);
    if (!allUrls.length) { ui.toast('该台暂不可播，请稍后再试', 'warn'); return false; }
    live.ytUrls = allUrls;
    remember(live);
    /* 最近收听记下当时在播的节目名（没有节目单就留空，弹层里显示「暂无节目单」） */
    const recCtx = (ctx && ctx.id === sid && !ctx.dead) ? ctx : null;
    const recProg = o.prog || (recCtx ? onAirProgram(recCtx.today, Date.now()) : null);
    FM.ytradio.pushRecent(live, recProg && recProg.name ? recProg.name : '');

    if (ctx && ctx.id === sid && !ctx.dead) {
      ctx.station = Object.assign({}, ctx.station, live, { province: live.province || ctx.station.province || '' });
      ctx.liveUrls = allUrls;
      const now = Date.now();
      const prog = o.prog || onAirProgram(ctx.today, now);
      const q = buildQueue(ctx, ctx.today, now, liveIdOf(ctx.station), liveItem(ctx.station, allUrls, prog));
      let idx = indexOfId(q, liveIdOf(ctx.station));
      if (idx < 0) {
        q.unshift(liveItem(ctx.station, allUrls, prog));
        idx = 0;
      }
      P.setQueue(q, idx, { autoplay: true });
      sync(ctx);
    } else {
      P.setQueue([liveItem(live, allUrls, o.prog || null)], 0, { autoplay: true });
    }
    return true;
  }

  function playBack(st, prog) {
    if (!prog || !prog.url) { ui.toast('该节目暂无回听', 'warn'); return false; }
    const sid = String(st.id || '');
    const entry = remember(st) || st;
    if (ctx && ctx.id === sid && !ctx.dead) {
      const now = Date.now();
      const targetId = backIdOf(ctx.station, prog);
      const extra = FM.ytradio.backTrack(ctx.station, prog);
      const lists = [ctx.dayOff === 0 ? ctx.today : (ctx.list || []), ctx.today];
      let q = null, idx = -1;
      for (let i = 0; i < lists.length && idx < 0; i++) {
        const list = lists[i];
        if (!list || !list.length) continue;
        const cand = buildQueue(ctx, list, now, targetId, extra);
        const at = indexOfId(cand, targetId);
        if (at >= 0) { q = cand; idx = at; }
      }
      if (idx < 0) { q = [extra]; idx = 0; }
      P.setQueue(q, idx, { autoplay: true });
      sync(ctx);
      return true;
    }
    P.setQueue([FM.ytradio.backTrack(entry, prog)], 0, { autoplay: true });
    return true;
  }

  /* 上一档 / 下一档：直接换队列下标，不触发 P.prev 的「回本条开头」、也不受随机模式影响 */
  function step(dir) {
    const t = P.current;
    if (!t || !t.radio) return false;
    const q = P.queue || [];
    const n = P.index + dir;
    if (n < 0) { ui.toast('已经是第一个节目', 'warn'); return false; }
    if (n >= q.length) { ui.toast('已经是最后一个节目', 'warn'); return false; }
    P.setQueue(q, n, { autoplay: true });
    return true;
  }

  /* 回听快退 15 秒 / 快进 30 秒：直播没有可拖的媒体时间轴，不响应 */
  function jumpRadioBy(dt) {
    if (!ctx || ctx.dead) return;
    const t = P.current;
    if (!isActive(ctx) || !t || !t.radio || t.live) return;
    if (!P.loaded || !P.media || !isFinite(P.media.duration)) return;
    P.jumpBy(dt);
    paintProgress(ctx);
  }

  function togglePlay() {
    if (!ctx || ctx.dead) return;
    const c = ctx;
    const active = isActive(c);
    const t = P.current;
    if (active && t) {
      if (P.media && P.media.src) {
        P.toggle();
      } else if (t.live) {
        playLive(c.station, { fresh: true });
      } else if (t.directUrl) {
        P.setQueue(P.queue && P.queue.length ? P.queue : [t], P.index, { autoplay: true });
      } else {
        playLive(c.station, {});
      }
      return;
    }
    /* 当前放的是别的台 / 有声书：点这个电台的播放键就从直播起播 */
    startLiveFromPage();
  }

  async function startLiveFromPage(opts) {
    if (!ctx || ctx.dead) return;
    const c = ctx;
    const o = opts || {};
    c.starting = true;
    c.loading = true;
    paintControls(c);
    try {
      await playLive(c.station, { fresh: !!o.fresh, prog: o.prog || null });
    } finally {
      if (ctx === c && !c.dead) {
        c.starting = false;
        c.loading = false;
        sync(c);
      }
    }
  }

  function playRow(p) {
    if (!ctx || ctx.dead || !p) return;
    const now = Date.now();
    const onAir = now >= p.start && now < p.end;
    if (onAir) { startLiveFromPage({ fresh: true, prog: p }); return; }
    if (p.end > now) { ui.toast('该节目尚未播出', 'warn'); return; }
    if (!p.url) { ui.toast('该节目暂无回听', 'warn'); return; }
    playBack(ctx.station, p);
  }

  /* ── 节目单加载 ── */
  async function loadDay(c, off, opts) {
    const o = opts || {};
    const seq = ++c.listSeq;
    const dayChanged = c.dayOff !== off;
    c.dayOff = off;
    if (dayChanged) c.rowsScrolled = false;
    const list = c.el.querySelector('#rppProgList');
    const title = c.el.querySelector('#rppProgTitle');
    if (title) title.textContent = DAY_LABEL[off] || '节目单';
    c.el.querySelectorAll('.rpp-day').forEach(function (b) {
      const on = Number(b.dataset.off) === off;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    const cached = progCache[String(c.id) + '|' + dateStr(off)];
    if (!cached && !o.keep && list) {
      list.innerHTML = '<div class="rpp-loading"><i></i><span>正在加载节目单…</span></div>';
    }
    let arr;
    try {
      arr = await fetchPrograms(c.id, off, !!o.force);
    } catch (e) {
      if (c.dead || seq !== c.listSeq) return;
      if (off === 0 && !c.today.length) c.today = [];
      if (list) {
        list.innerHTML = '<div class="rpp-empty err">' + icon('radio') + '<span>节目单加载失败：' + esc(e && e.message || '网络异常') + '</span>' +
          '<button type="button" class="rpp-retry" data-rpp="retry-list">重试</button></div>';
      }
      return;
    }
    if (c.dead || seq !== c.listSeq) return;
    c.list = arr.slice();
    if (off === 0) {
      c.today = arr.slice();
      c.dayStamp = dateStr(0);
      const oa0 = onAirProgram(c.today, Date.now());
      c.onAirId = oa0 ? oa0.id : '';
    }
    renderPrograms(c);
    if (off === 0 && !o.noAttach && !c.starting) attachCurrentToQueue(c);
    sync(c);
  }

  function tick() {
    const c = ctx;
    if (!c || c.dead) return;
    if (!c.el || !c.el.isConnected) return;
    const now = Date.now();
    plTick(now);
    if (c.dayStamp !== dateStr(0)) {
      /* 跨天：刷新节目单。停留在历史页签时也要把「今天」换成新的一天，
         否则直播识别 / 进度会沿用前一天的数据 */
      c.dayStamp = dateStr(0);
      if (c.dayOff !== 0) {
        fetchPrograms(c.id, 0, true).then(function (arr) {
          if (c.dead) return;
          c.today = (arr || []).slice();
          const oa = onAirProgram(c.today, Date.now());
          c.onAirId = oa ? oa.id : '';
          sync(c);
        }).catch(function () {});
      }
      loadDay(c, c.dayOff, { force: true, keep: true, noAttach: true });
      return;
    }
    const onAir = onAirProgram(c.today, now);
    const id = onAir ? onAir.id : '';
    if (id !== c.onAirId) {
      c.onAirId = id;
      /* 直播跨过节目边界：当前直播曲目的副标题/节目信息一起换代，底栏与播放页同时换新 */
      if (onAir && isActive(c) && P.current && P.current.live) {
        P.current.sub = '正在直播：' + onAir.name;
        P.current.prog = { id: onAir.id, name: onAir.name, start: onAir.start, end: onAir.end, image: onAir.image, des: onAir.des };
        if (FM.ui && typeof FM.ui.paintTrack === 'function') FM.ui.paintTrack(P.current);
      }
      if (c.dayOff === 0) renderPrograms(c);
      sync(c);
      return;
    }
    paintProgress(c);
  }

  /* ── 交互事件 ── */
  /* ── 换台弹层：我的关注 / 最近收听（设计稿：底部半屏面板） ── */
  function fmtDateTime(ts) {
    const d = new Date(Number(ts) || 0);
    if (!(d.getTime() > 0)) return '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function followSubText(st) {
    let s = String((st && st.sub) || '').trim();
    s = s.replace(/^正在直播[：:]\s*/, '').trim();
    return s || '正在直播';
  }
  function recentSubText(r) {
    let s = String((r && r.sub) || '').trim();
    s = s.replace(/^正在直播[：:]\s*/, '').trim();
    if (!s || s === '正在直播') return '暂无节目单';
    return '上次收听：' + s;
  }
  function switchThumb(item) {
    const src = safeUrl(item && item.image);
    if (src) return '<img loading="lazy" src="' + esc(src) + '" alt="">';
    return '<span>' + esc(initialOf(item)) + '</span>';
  }
  function openSwitchSheet() {
    if (!ctx || ctx.dead || !ui.openModal) return null;
    const wrap = U.el('div', { class: 'rpp-switch' });
    wrap.innerHTML =
      '<div class="rpp-sw-handle" aria-hidden="true"></div>' +
      '<div class="rpp-sw-head">' +
        '<div class="rpp-sw-tabs" role="tablist" aria-label="换台">' +
          '<button type="button" class="rpp-sw-tab on" data-sw="follows" role="tab" aria-selected="true">我的关注</button>' +
          '<button type="button" class="rpp-sw-tab" data-sw="recent" role="tab" aria-selected="false">最近收听</button>' +
        '</div>' +
        '<button type="button" class="rpp-sw-all" data-sw="all">查看全部</button>' +
      '</div>' +
      '<div class="rpp-sw-list" data-sw-list role="list"></div>';
    const m = ui.openModal({
      title: '', body: wrap, cls: 'rpp-switch-modal', maskCls: 'rpp-switch-mask', actions: [],
      onClose: function () { if (switchModal === m) switchModal = null; }
    });
    switchModal = m;
    const listEl = wrap.querySelector('[data-sw-list]');
    let tab = 'follows';
    let rows = [];
    let resolveTried = false;
    let resolving = false;

    function following() {
      const ids = FM.ytradio.follows();
      const out = [];
      const missing = [];
      ids.forEach(function (id) {
        const st = known(id);
        if (st) out.push(st); else missing.push(id);
      });
      if (missing.length && !resolveTried) {
        /* 关注只存了台号：本机缓存里没有的，拉一次全国目录补元数据
           （只要台名/台标，不要直播 URL —— 走 meta 模式） */
        resolveTried = true;
        resolving = true;
        FM.ytradio.stations({ meta: true }).then(function (list) {
          (list || []).forEach(remember);
          resolving = false;
          if (m.mask && m.mask.isConnected && tab === 'follows') paint();
        }).catch(function () { resolving = false; });
      }
      return out;
    }

    function rowHtml(item, kind) {
      let extra;
      if (kind === 'follows') {
        extra = '<span class="rpp-sw-sub">' + esc(followSubText(item)) + '</span>';
      } else {
        const time = fmtDateTime(item.t);
        extra = '<span class="rpp-sw-sub">' + esc(recentSubText(item)) + '</span>' +
          (time ? '<span class="rpp-sw-time">' + icon('clock') + '<span>收听时间：' + esc(time) + '</span></span>' : '');
      }
      return '<button type="button" class="rpp-sw-row" data-sw-st="' + esc(String(item.id || '')) + '" role="listitem">' +
        '<span class="rpp-sw-thumb">' + switchThumb(item) + '</span>' +
        '<span class="rpp-sw-info">' +
          '<span class="rpp-sw-name">' + esc(item.title || '电台') + '</span>' + extra +
        '</span>' +
      '</button>';
    }

    function paint() {
      wrap.querySelectorAll('.rpp-sw-tab').forEach(function (b) {
        const on = b.dataset.sw === tab;
        b.classList.toggle('on', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      listEl.setAttribute('data-tab', tab);
      rows = tab === 'follows' ? following() : (FM.ytradio.recent() || []);
      if (!rows.length) {
        const msg = tab === 'follows'
          ? (resolving ? '正在加载…' : '还没有关注的电台，在播放页点关注试试')
          : '还没有收听记录，点电台开始听广播';
        listEl.innerHTML = '<div class="rpp-sw-empty">' + msg + '</div>';
        return;
      }
      listEl.innerHTML = rows.map(function (it) { return rowHtml(it, tab); }).join('');
    }

    wrap.addEventListener('click', function (e) {
      const tabBtn = e.target.closest('.rpp-sw-tab');
      if (tabBtn) {
        const next = tabBtn.dataset.sw === 'recent' ? 'recent' : 'follows';
        if (next !== tab) { tab = next; paint(); }
        return;
      }
      if (e.target.closest('[data-sw="all"]')) {
        m.close();
        ui.go('#/radio');
        return;
      }
      const row = e.target.closest('.rpp-sw-row');
      if (!row) return;
      const id = String(row.dataset.swSt || '');
      const item = rows.filter(function (x) { return String(x.id) === id; })[0];
      m.close();
      if (!item || !ctx || ctx.dead) return;
      /* 点的就是当前这台：只收起弹层 */
      if (String(ctx.id) === id) return;
      openStation(item, { autoplay: true });
    });

    paint();
    return m;
  }

  /* ── 全屏节目单页 + 日期选择弹窗（设计稿：时间轴 + 年/月/日滚轮） ── */
  function parseYmd(s) {
    const a = String(s || '').split('-').map(Number);
    return new Date(a[0] || 1970, (a[1] || 1) - 1, a[2] || 1, 0, 0, 0, 0);
  }
  function ymdOf(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function addDaysYmd(s, n) {
    const d = parseYmd(s);
    d.setDate(d.getDate() + n);
    return ymdOf(d);
  }
  function dayLabel(s) {
    const t = dateStr(0);
    if (s === t) return '今天';
    if (s === addDaysYmd(t, 1)) return '明天';
    const d = parseYmd(s);
    return (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }
  function daysOfMonth(y, m) { return new Date(y, m, 0).getDate(); }
  function timeSlotIcon(h) {
    if (h >= 5 && h < 11) return 'car';
    if (h >= 11 && h < 14) return 'meal';
    if (h >= 17 && h < 20) return 'car';
    if (h >= 23 || h < 5) return 'moon';
    return 'clock';
  }

  function plItemHtml(p, i, now, isToday) {
    const onAir = isToday && now >= p.start && now < p.end;
    const past = p.end <= now;
    const future = p.start > now;
    const playable = onAir || (past && !!p.url);
    let badge = '预约';
    let cls = 'book';
    if (onAir) { badge = '直播中'; cls = 'live'; }
    else if (past) {
      if (p.url) { badge = '回听'; cls = 'back'; }
      else { badge = '无回听'; cls = 'none'; }
    }
    const h = new Date(Number(p.start) || 0).getHours();
    return '<div class="rpp-pl-item' + (onAir ? ' on-air' : '') + (past ? ' past' : '') + (future ? ' future' : '') + '">' +
      '<span class="rpp-pl-dot" aria-hidden="true"></span>' +
      '<div class="rpp-pl-time"><span class="rpp-pl-ico" aria-hidden="true">' + icon(timeSlotIcon(h)) + '</span>' +
        '<span>' + esc(fmtHM(p.start) + '-' + fmtHM(p.end)) + '</span></div>' +
      '<button type="button" class="rpp-pl-card' + (playable ? '' : ' off') + '" data-pl-i="' + i + '">' +
        '<span class="rpp-pl-cardmain">' +
          (onAir ? '<span class="rpp-pl-eq" aria-hidden="true"><i></i><i></i><i></i></span>' : '') +
          '<span class="rpp-pl-name">' + esc(p.name || '') + '</span>' +
        '</span>' +
        '<span class="rpp-pl-badge ' + cls + '">' + badge + '</span>' +
      '</button>' +
    '</div>';
  }

  function programsPageHtml(st) {
    const on = FM.ytradio.isFollowed(st.id);
    return '' +
      '<header class="rpp-pl-head">' +
        '<button type="button" class="rpp-pl-back" data-pl="back" aria-label="返回播放页">' + icon('chevron') + '</button>' +
        '<h1 class="rpp-pl-title">' + esc(st.title || '电台') + '</h1>' +
        '<button type="button" class="rpp-pl-follow' + (on ? ' on' : '') + '" data-pl="follow" aria-pressed="' + (on ? 'true' : 'false') + '">' + (on ? '已关注' : '关注') + '</button>' +
      '</header>' +
      '<div class="rpp-pl-tabs">' +
        '<div class="rpp-pl-tabrow" data-pl-tabs aria-label="选择日期"></div>' +
        '<button type="button" class="rpp-pl-arrow" data-pl="date" aria-label="日期选择">' + icon('chevron') + '</button>' +
      '</div>' +
      '<div class="rpp-pl-list" data-pl-list><div class="rpp-pl-loading"><i></i><span>正在加载节目单…</span></div></div>';
  }

  function renderProgramTabs() {
    if (!pl) return;
    const host = pl.el.querySelector('[data-pl-tabs]');
    if (!host) return;
    let html = '';
    for (let i = 0; i < 4; i++) {
      const d = addDaysYmd(pl.winStart, i);
      html += '<button type="button" class="rpp-pl-tab' + (d === pl.date ? ' on' : '') + '" data-pl-date="' + esc(d) + '">' + esc(dayLabel(d)) + '</button>';
    }
    host.innerHTML = html;
  }

  function renderProgramList(keepScroll) {
    if (!pl) return;
    const listEl = pl.el.querySelector('[data-pl-list]');
    if (!listEl) return;
    const now = Date.now();
    const isToday = pl.date === dateStr(0);
    if (!pl.list.length) {
      listEl.innerHTML = '<div class="rpp-pl-empty">' + icon('calendar') + '<span>' + esc(dayLabel(pl.date)) + '没有节目单</span></div>';
      return;
    }
    listEl.innerHTML = pl.list.map(function (p, i) { return plItemHtml(p, i, now, isToday); }).join('');
    /* 跨档期刷新时保留用户当前滚动位置，不重新定位到直播项 */
    if (typeof keepScroll === 'number') { listEl.scrollTop = keepScroll; return; }
    const active = listEl.querySelector('.rpp-pl-item.on-air');
    if (active) {
      setTimeout(function () {
        if (!pl || !active.isConnected) return;
        const top = active.getBoundingClientRect().top - listEl.getBoundingClientRect().top + listEl.scrollTop;
        listEl.scrollTop = Math.max(0, top - 10);
      }, 30);
    }
  }

  async function loadProgramsDate(date, force) {
    if (!pl) return;
    const p = pl;
    const seq = ++p.seq;
    p.date = date;
    p.list = [];
    renderProgramTabs();
    const listEl = p.el.querySelector('[data-pl-list]');
    if (listEl) listEl.innerHTML = '<div class="rpp-pl-loading"><i></i><span>正在加载节目单…</span></div>';
    let arr;
    try {
      arr = await fetchProgramsDate(p.c.id, date, !!force);
    } catch (e) {
      if (!pl || pl !== p || seq !== p.seq) return;
      if (listEl) {
        listEl.innerHTML = '<div class="rpp-pl-empty err">' + icon('calendar') +
          '<span>节目单加载失败：' + esc((e && e.message) || '网络异常') + '</span>' +
          '<button type="button" class="rpp-pl-retry" data-pl="retry">重试</button></div>';
      }
      return;
    }
    if (!pl || pl !== p || seq !== p.seq) return;
    p.list = arr || [];
    const oa = p.date === dateStr(0) ? onAirProgram(p.list, Date.now()) : null;
    p.onAirId = oa ? oa.id : '';
    renderProgramList();
  }

  /* 节目单页跟随播放页 tick：跨过节目边界或跨天时刷新直播/预约状态 */
  function plTick(now) {
    if (!pl || !pl.el || !pl.el.isConnected) return;
    if (pl.dayStamp !== dateStr(0)) {
      pl.dayStamp = dateStr(0);
      renderProgramTabs();
      loadProgramsDate(pl.date);
      return;
    }
    if (pl.date !== dateStr(0)) return;
    const oa = onAirProgram(pl.list, now);
    const id = oa ? oa.id : '';
    if (id === pl.onAirId) return;
    pl.onAirId = id;
    const listEl = pl.el.querySelector('[data-pl-list]');
    renderProgramList(listEl ? listEl.scrollTop : 0);
  }

  function closeProgramsPage() {
    if (!pl) return;
    const p = pl;
    pl = null;
    if (p.dateModal) { try { p.dateModal.close(); } catch (e) {} p.dateModal = null; }
    if (p.el && p.el.parentNode) p.el.parentNode.removeChild(p.el);
    if (p.pushed && ui.dropLayer) { try { ui.dropLayer(closeProgramsPage); } catch (e) {} }
  }

  async function openProgramsPage() {
    if (!ctx || ctx.dead || pl || plOpening) return;
    const c = ctx;
    /* 没有节目单的台直接提示，不打开节目单页 */
    let st = programsStatus(c);
    if (st === 'unknown') {
      plOpening = true;
      try { st = await probePrograms(c); } finally { plOpening = false; }
      if (!c || c.dead || ctx !== c || pl) return;
    }
    if (st === 'no') {
      ui.toast('没有节目单', 'warn');
      return;
    }
    const t = dateStr(0);
    const el = U.el('div', { class: 'rpp-pl' });
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', '节目单');
    el.innerHTML = programsPageHtml(c.station);
    pl = {
      el: el, c: c, date: t, winStart: addDaysYmd(t, -2), list: [], seq: 0,
      onAirId: '', dayStamp: t, dateModal: null, pushed: false
    };
    c.el.appendChild(el);
    el.addEventListener('click', onProgramsClick);
    if (ui.pushLayer) { ui.pushLayer(closeProgramsPage); pl.pushed = true; }
    renderProgramTabs();
    loadProgramsDate(t);
  }

  function onProgramsClick(e) {
    if (!pl) return;
    const el = pl.el;
    if (e.target.closest('[data-pl="back"]')) { closeProgramsPage(); return; }
    if (e.target.closest('[data-pl="follow"]')) {
      const on = FM.ytradio.toggleFollow(pl.c.id);
      const btn = el.querySelector('[data-pl="follow"]');
      if (btn) {
        btn.classList.toggle('on', on);
        btn.textContent = on ? '已关注' : '关注';
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      if (ctx && String(ctx.id) === String(pl.c.id)) applyFollow();
      ui.toast(on ? '已关注 ' + (pl.c.station.title || '') : '已取消关注 ' + (pl.c.station.title || ''));
      return;
    }
    if (e.target.closest('[data-pl="date"]')) { openDatePicker(); return; }
    if (e.target.closest('[data-pl="retry"]')) { loadProgramsDate(pl.date, true); return; }
    const tab = e.target.closest('[data-pl-date]');
    if (tab) {
      const d = tab.dataset.plDate;
      if (d && d !== pl.date) loadProgramsDate(d);
      return;
    }
    const card = e.target.closest('[data-pl-i]');
    if (!card) return;
    const p = pl.list[Number(card.dataset.plI)];
    if (!p) return;
    const now = Date.now();
    const onAir = pl.date === dateStr(0) && now >= p.start && now < p.end;
    const past = p.end <= now;
    if (!onAir && p.start > now) { ui.toast('该节目尚未播出', 'warn'); return; }
    if (!onAir && past && !p.url) { ui.toast('该节目暂无回听', 'warn'); return; }
    closeProgramsPage();
    if (!ctx || ctx.dead) return;
    playRow(p);
  }

  function openDatePicker() {
    if (!pl || !ui.openModal) return;
    const cur = parseYmd(pl.date);
    const sel = { y: cur.getFullYear(), m: cur.getMonth() + 1, d: cur.getDate() };
    const wrap = U.el('div', { class: 'rpp-dp' });
    wrap.innerHTML =
      '<div class="rpp-dp-head">' +
        '<span class="rpp-dp-title">日期选择</span>' +
        '<button type="button" class="rpp-dp-today" data-dp="today">回到今天</button>' +
      '</div>' +
      '<div class="rpp-dp-wheel">' +
        '<div class="rpp-dp-col" data-col="y"></div>' +
        '<div class="rpp-dp-col" data-col="m"></div>' +
        '<div class="rpp-dp-col" data-col="d"></div>' +
      '</div>' +
      '<div class="rpp-dp-foot">' +
        '<button type="button" class="rpp-dp-btn cancel" data-dp="cancel">取消</button>' +
        '<button type="button" class="rpp-dp-btn ok" data-dp="ok">确认</button>' +
      '</div>';
    let modal = null;
    modal = ui.openModal({
      title: '', body: wrap, cls: 'rpp-dp-modal', maskCls: 'rpp-dp-mask', actions: [],
      onClose: function () { if (pl && pl.dateModal === modal) pl.dateModal = null; }
    });
    if (pl) pl.dateModal = modal;

    const colY = wrap.querySelector('[data-col="y"]');
    const colM = wrap.querySelector('[data-col="m"]');
    let colD = wrap.querySelector('[data-col="d"]');

    function rowH(col) {
      const f = col.firstElementChild;
      return f ? (f.getBoundingClientRect().height || 40) : 40;
    }
    function selIdx(col) {
      if (!col || !col.children.length) return 0;
      return Math.max(0, Math.min(col.children.length - 1, Math.round(col.scrollTop / rowH(col))));
    }
    function buildCol(col, labels, selIndex, onChange) {
      col.innerHTML = labels.map(function (lb, i) {
        return '<div class="rpp-dp-item' + (i === selIndex ? ' on' : '') + '">' + esc(lb) + '</div>';
      }).join('');
      let curIdx = selIndex;
      let timer = 0;
      function mark(idx) {
        curIdx = idx;
        const kids = col.children;
        for (let i = 0; i < kids.length; i++) kids[i].classList.toggle('on', i === idx);
      }
      col.addEventListener('scroll', function () {
        if (timer) clearTimeout(timer);
        timer = setTimeout(function () {
          if (!col.isConnected) return;
          const idx = selIdx(col);
          if (idx !== curIdx) { mark(idx); if (onChange) onChange(idx); }
        }, 90);
      }, { passive: true });
      col.addEventListener('click', function (e) {
        const it = e.target.closest('.rpp-dp-item');
        if (!it) return;
        const idx = Array.prototype.indexOf.call(col.children, it);
        if (idx >= 0 && idx !== curIdx) {
          mark(idx);
          col.scrollTop = idx * rowH(col);
          if (onChange) onChange(idx);
        }
      });
      /* 同步定位到选中项（rowH 已触发布局）：避免 rAF 前点「确认」读到 scrollTop=0 */
      col.scrollTop = selIndex * rowH(col);
    }

    buildCol(colY, [sel.y + '年'], 0, null);
    const monthLabels = [];
    for (let m = 1; m <= 12; m++) monthLabels.push(m + '月');
    buildCol(colM, monthLabels, sel.m - 1, function (idx) {
      const m = idx + 1;
      if (m === sel.m) return;
      sel.m = m;
      rebuildDay();
    });
    function rebuildDay() {
      const n = daysOfMonth(sel.y, sel.m);
      if (sel.d > n) sel.d = n;
      const labels = [];
      for (let d = 1; d <= n; d++) labels.push(d + '日');
      /* 每次重建都换一个新节点，避免在同一节点上反复叠加 scroll/click 监听器 */
      const fresh = document.createElement('div');
      fresh.className = 'rpp-dp-col';
      fresh.setAttribute('data-col', 'd');
      if (colD && colD.parentNode) colD.parentNode.replaceChild(fresh, colD);
      colD = fresh;
      buildCol(colD, labels, sel.d - 1, function (idx) { sel.d = idx + 1; });
    }
    rebuildDay();

    function applyDate(date) {
      try { if (modal) modal.close(); } catch (e) {}
      if (!pl) return;
      /* 选中的日期放到标签行第三位，与默认「今天」窗口位置一致 */
      pl.winStart = addDaysYmd(date, -2);
      loadProgramsDate(date);
    }

    wrap.addEventListener('click', function (e) {
      if (e.target.closest('[data-dp="cancel"]')) { modal.close(); return; }
      if (e.target.closest('[data-dp="today"]')) { applyDate(dateStr(0)); return; }
      if (e.target.closest('[data-dp="ok"]')) {
        const y = sel.y;
        const m = selIdx(colM) + 1;
        const d = Math.min(selIdx(colD) + 1, daysOfMonth(y, m));
        applyDate(y + '-' + pad2(m) + '-' + pad2(d));
      }
    });
  }

  function bind(c, wrap) {
    wrap.addEventListener('click', function (e) {
      /* 点空白处收起音量/模式浮层 */
      if (c.el && !e.target.closest('.rpp-utility') && !e.target.closest('#rppMore')) c.el.classList.remove('show-utility');
      const dayBtn = e.target.closest('.rpp-day');
      if (dayBtn && wrap.contains(dayBtn)) {
        const off = Number(dayBtn.dataset.off) || 0;
        if (off === c.dayOff && c.list.length) return;
        loadDay(c, off, {});
        return;
      }
      const row = e.target.closest('.rpp-prog');
      if (row && wrap.contains(row)) {
        if (row.dataset.off) {
          const p = c.list[Number(row.dataset.i)];
          if (p) ui.toast(p.start > Date.now() ? '该节目尚未播出' : '该节目暂无回听', 'warn');
          return;
        }
        playRow(c.list[Number(row.dataset.i)]);
        return;
      }
      const act = e.target.closest('[data-rpp]');
      if (act && wrap.contains(act)) {
        const kind = act.dataset.rpp;
        if (kind === 'collapse') { ui.back(); return; }
        if (kind === 'item-menu') { openItemMenu(); return; }
        if (kind === 'follow') {
          const on = FM.ytradio.toggleFollow(c.id);
          applyFollow();
          ui.toast(on ? '已关注 ' + c.station.title : '已取消关注 ' + c.station.title);
          return;
        }
        if (kind === 'sleep') {
          openSettingsSheet();
          return;
        }
        if (kind === 'programs') {
          /* 全屏节目单页（设计稿：时间轴 + 日期选择），不再弹底部半屏节目单 */
          openProgramsPage();
          return;
        }
        if (kind === 'switch') { openSwitchSheet(); return; }
        /* 回听时标签行上的「回到直播」：直播卡片删掉后，这是页面上唯一一眼可见的切回直播入口 */
        if (kind === 'back-live') {
          if (ctx !== c || c.dead) return;
          startLiveFromPage({ fresh: true });
          return;
        }
        if (kind === 'back-list') { ui.back(); return; }
        if (kind === 'retry-list') { loadDay(c, c.dayOff, { force: true }); return; }
        if (kind === 'retry-station') {
          c.el.innerHTML = pageHtml(c.station);
          c.el.classList.remove('show-utility');
          c.coverUrl = '';
          c.rowsScrolled = false;
          /* 重建 DOM 后进度条 / 音量条是全新节点，必须重新挂事件 */
          bindControls(c, wrap);
          initPage(c).catch(function () {});
          return;
        }
      }
      if (e.target.closest('#rppPlay')) { togglePlay(); return; }
      if (e.target.closest('#rppBack15')) { jumpRadioBy(-15); return; }
      if (e.target.closest('#rppFwd30')) { jumpRadioBy(30); return; }
      if (e.target.closest('#rppPrev')) {
        if (!e.currentTarget.querySelector('#rppPrev').disabled) step(-1);
        return;
      }
      if (e.target.closest('#rppNext')) {
        if (!e.currentTarget.querySelector('#rppNext').disabled) step(1);
        return;
      }
      if (e.target.closest('#rppVolBtn')) { P.toggleMute(); return; }
      if (e.target.closest('#rppMode')) {
        P.cycleLoop();
        ui.toast('播放模式：' + P.loopLabel);
        return;
      }
      if (e.target.closest('#rppMore')) {
        openSettingsSheet();
        return;
      }
    });

    bindControls(c, wrap);
  }

  /* 进度条 / 音量条事件：单独抽出，缺失电台「重新加载」重建 DOM 后可重新挂上 */
  function bindControls(c, wrap) {
    /* 进度条：回听可拖，直播只读（点击给一句解释，不假装能拖直播） */
    const scrub = wrap.querySelector('#rppScrub');
    let dragging = false, lastLiveTip = 0;
    function ratioAt(clientX) {
      const r = scrub.getBoundingClientRect();
      return clamp((clientX - r.left) / Math.max(1, r.width), 0, 1);
    }
    function preview(r) {
      const t = P.current;
      if (!t || !t.radio || t.live) return;
      const dur = P.loaded && isFinite(P.media.duration) ? P.media.duration : (Number(t.duration) || 0);
      scrub.style.setProperty('--p', (r * 100).toFixed(2) + '%');
      scrub.style.setProperty('--tipx', clamp(r * 100, 8, 92).toFixed(2) + '%');
      const tip = wrap.querySelector('#rppTip');
      if (tip) tip.textContent = fmtT(dur * r);
    }
    function endDrag(e, commit) {
      if (!dragging) return;
      dragging = false;
      scrub.classList.remove('dragging');
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onCancel);
      if (!scrub.classList.contains('seekable')) return;
      if (commit && e) P.seekRatio(ratioAt(e.clientX));
      paintProgress(c);
    }
    function onUp(e) { endDrag(e, true); }
    function onCancel() { endDrag(null, false); }
    scrub.addEventListener('pointerdown', function (e) {
      if (!ctx || ctx !== c) return;
      if (!scrub.classList.contains('seekable')) {
        const now = Date.now();
        if (now - lastLiveTip > 1800) { lastLiveTip = now; ui.toast('直播节目按实际时间推进，可回听已播节目'); }
        return;
      }
      dragging = true;
      scrub.classList.add('dragging');
      try { scrub.setPointerCapture && scrub.setPointerCapture(e.pointerId); } catch (err) {}
      document.addEventListener('pointerup', onUp);
      document.addEventListener('pointercancel', onCancel);
      preview(ratioAt(e.clientX));
    });
    scrub.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      preview(ratioAt(e.clientX));
    });

    /* 音量条（本页已去掉音量控件，节点不存在时整块跳过） */
    const vol = wrap.querySelector('#rppVol');
    let volDragging = false;
    function volAt(clientX) {
      const r = vol.getBoundingClientRect();
      return clamp((clientX - r.left) / Math.max(1, r.width), 0, 1);
    }
    function volEnd() {
      if (!volDragging) return;
      volDragging = false;
      document.removeEventListener('pointerup', volEnd);
      document.removeEventListener('pointercancel', volEnd);
    }
    if (vol) {
      vol.addEventListener('pointerdown', function (e) {
        volDragging = true;
        try { vol.setPointerCapture && vol.setPointerCapture(e.pointerId); } catch (err) {}
        document.addEventListener('pointerup', volEnd);
        document.addEventListener('pointercancel', volEnd);
        P.setVolume(volAt(e.clientX));
      });
      vol.addEventListener('pointermove', function (e) {
        if (!volDragging) return;
        P.setVolume(volAt(e.clientX));
      });
      vol.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); P.setVolume(clamp(P.media.volume - 0.05, 0, 1)); }
        else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); P.setVolume(clamp(P.media.volume + 0.05, 0, 1)); }
        else if (e.key === 'm' || e.key === 'M') { e.preventDefault(); e.stopPropagation(); P.toggleMute(); }
      });
    }
    scrub.addEventListener('keydown', function (e) {
      if (!scrub.classList.contains('seekable')) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); P.jumpBy(-15); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); P.jumpBy(30); }
    });
  }

  function scrollToPrograms() {
    const c = ctx;
    if (!c || c.dead) return;
    const el = c.el.querySelector('#rppPrograms');
    if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* ── 初始化 / 卸载 ── */
  async function initPage(c) {
    if (!c || c.dead) return;
    c.coverUrl = '';
    c.loading = !!c.auto;
    let st = known(c.id);
    if (!st) {
      /* 深链 / 缓存被清：先查一次全国目录；查不到给明确的缺失页，不空转 */
      try { st = await findStation(c.id); } catch (e) { st = null; }
      if (c.dead) return;
      if (!st) {
        c.el.innerHTML = missingHtml(c.id);
        c.missing = true;
        return;
      }
    }
    c.station = remember(st) || st;
    ui.titleChanged(c.id, c.station.title || '电台');
    if (!c.liveUrls || !c.liveUrls.length) {
      const cur = P.current;
      if (cur && cur.live && cur.urls && cur.urls.length && stationOfTrack(cur) && String(stationOfTrack(cur).id) === c.id) {
        c.liveUrls = cur.urls.slice();
      } else if (c.station.ytUrls && c.station.ytUrls.length) {
        c.liveUrls = c.station.ytUrls.slice();
      } else {
        c.liveUrls = [];
      }
    }
    /* 先用已有信息铺一版，节目单到货再刷新；避免首屏空白 */
    const nameEl = c.el.querySelector('#rppStationName');
    if (nameEl) nameEl.textContent = c.station.title || '电台';
    paintFollowStates();
    applyVolume(P.volume, P.muted);
    applyLoop(P.loop);
    const auto = !!c.auto;
    const fresh = auto ? autoFresh : false;
    autoFresh = false;
    c.auto = false;
    await loadDay(c, c.dayOff, { noAttach: true });
    if (c.dead) return;
    if (auto) {
      await startLiveFromPage({ fresh: fresh });
    } else {
      attachCurrentToQueue(c);
      sync(c);
    }
    if (c.dead) return;
    if (!c.tick) c.tick = setInterval(tick, 1000);
  }

  function mount(stationId) {
    teardown();
    const id = String(stationId || '');
    const cached = known(id);
    const c = {
      id: id,
      dead: false,
      el: null,
      station: cached || { id: id, title: '电台', sub: '', image: '', province: '', ytUrls: [] },
      dayOff: 0,
      today: [],
      list: [],
      liveUrls: [],
      listSeq: 0,
      dayStamp: dateStr(0),
      tick: 0,
      auto: autoId === id,
      starting: false,
      loading: false,
      missing: false,
      coverUrl: '',
      onAirId: '',
      progKnownAt: 0,     // 最近一次确认「这个台没有节目单」的时刻
      rowsScrolled: false
    };
    if (autoId === id) autoId = '';
    ctx = c;
    const wrap = U.el('div', { class: 'rpp-page', 'data-rid': id });
    wrap.innerHTML = pageHtml(c.station);
    c.el = wrap;
    bind(c, wrap);
    /* 安卓壳沿用播放页的竖屏锁；离开页面（teardown）会放开 */
    if (FM.android && FM.android.lockPortrait) {
      try { FM.android.lockPortrait(true); } catch (e) {}
    }
    initPage(c).catch(function () {});
    return wrap;
  }

  function teardown() {
    const c = ctx;
    ctx = null;
    if (pl) closeProgramsPage();
    if (switchModal) { const sm = switchModal; switchModal = null; try { sm.close(); } catch (e) {} }
    if (!c) return;
    c.dead = true;
    if (c.tick) { clearInterval(c.tick); c.tick = 0; }
    if (FM.android && FM.android.lockPortrait) {
      try { FM.android.lockPortrait(false); } catch (e) {}
    }
  }

  /* ── 对外接口 ── */
  function stationHash(id) { return '#/radio/' + encodeURIComponent(String(id || '')); }
  function openStation(st, opts) {
    if (!st || !st.id) return;
    const o = opts || {};
    remember(st);
    /* 已经在同一台的播放页（例如从节目单弹层点选回听）：不重复导航，避免整页重渲染。
       放在设置 autoId 之前，避免同页调用把待自动起播的台号留在那里 */
    if (isMountedFor(st.id) && location.hash === stationHash(st.id)) return;
    if (o.autoplay) { autoId = String(st.id); autoFresh = !!o.fresh; }
    else if (!o.keepAuto) { autoId = ''; autoFresh = false; }
    ui.go(stationHash(st.id));
  }
  function titleFor(id) {
    if (ctx && ctx.id === String(id || '') && ctx.station && ctx.station.title) return ctx.station.title;
    const st = known(id);
    return st && st.title ? st.title : '电台';
  }
  function isMountedFor(id) { return !!(ctx && ctx.id === String(id || '') && !ctx.dead); }
  function activeStationId() { return (ctx && !ctx.dead) ? ctx.id : ''; }

  function syncTrack(t) {
    if (!ctx || ctx.dead) return;
    if (t && t.radio) remember(stationOfTrack(t) || {});
    sync(ctx);
  }
  function syncState() { if (ctx && !ctx.dead) { paintControls(ctx); syncRows(ctx); } }
  function syncTime() { paintProgress(); }
  function syncVolume(v, muted) { applyVolume(v, muted); }
  function syncLoop(l) { applyLoop(l); }
  function syncSleep(left, mode) { applySleepTag(left, mode); }
  function syncLoading(on) {
    if (!ctx || ctx.dead) return;
    ctx.loading = !!on;
    paintControls(ctx);
  }
  function stop() {
    if (!ctx || ctx.dead) return;
    ctx.starting = false;
    ctx.loading = false;
    sync(ctx);
  }

  FM.radiopage = {
    configure, mount, teardown, openStation, stationHash, titleFor,
    playLive, playBack, step, scrollToPrograms, openProgramsPage,
    syncTrack, syncState, syncTime, syncVolume, syncLoop, syncSleep, syncLoading, stop,
    stationOfTrack, isMountedFor, activeStationId,
    /* 节目单有无的判定（单测用） */
    programsStatus, probePrograms
  };
})(window.FM);
