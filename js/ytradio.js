/* 云听（radio.cn）广播接入。
   元数据走本地代理：桌面端 main.js 的 fm:yt（IPC），网页/安卓壳 serve.js 的 /api/yt/*，
   签名统一在服务端做（见 tools/yt.js），前端不接触密钥。
   直播（m3u8）与回听（m4a）的媒体域都带 Access-Control-Allow-Origin:*，直连播放不过代理。
   央广 apppc.cnr.cn/national 同样开了 CORS，作为中央台的备选线路（与云听互备，有则用）。 */
(function () {
  const FM = window.FM;
  if (!FM) return;

  /* ── 广播来源开关（设置页「广播来源」读写，本地偏好）──
     云听：中央台 / 热播榜 / 分类 / 地方台目录，默认开；
     喜马拉雅：补全云听未收录的地市台，默认关。 */
  function sourceOn(name) {
    try {
      if (name === 'xm') return FM.store.read('radio.srcXm', false) === true;
      return FM.store.read('radio.srcYt', true) !== false;
    } catch (e) { return name !== 'xm'; }
  }
  function setSource(name, on) {
    const key = name === 'xm' ? 'radio.srcXm' : 'radio.srcYt';
    try { FM.store.write(key, !!on); FM.store.flush(); } catch (e) {}
    /* 代次 +1 让在途的列表请求结果作废（不再写回缓存），并整份清空缓存 */
    try { metaGen++; metaCache.clear(); metaInflight.clear(); } catch (e) {}
    return sourceOn(name);
  }

  /* ── 元数据 ── */
  async function ytFetch(name, params) {
    /* 桌面端直连主进程（REMOTE 时桌面也只是个网页客户端，走服务器的 /api/yt） */
    if (window.fmNative && window.fmNative.isDesktop && window.fmNative.yt && !FM.fs.remote) {
      const r = await window.fmNative.yt(name, params || {});
      if (!r || !r.ok) throw new Error((r && r.error) || '云听接口失败');
      return r.data;
    }
    const qs = new URLSearchParams(params || {}).toString();
    const r = await FM.fs.apiFetch('/api/yt/' + name + (qs ? '?' + qs : ''));
    if (!r.ok) throw new Error('云听接口失败（HTTP ' + r.status + '）');
    const j = await r.json();
    if (!j || !j.ok) throw new Error((j && j.error) || '云听接口失败');
    return j.data;
  }

  /* 云听直播/回听流返回的 playUrl 是 http://，https 同样可用；
     页面在 https（远程/公网）下 http 媒体会被按混合内容拦掉，统一升到 https */
  function httpsUrl(u) {
    return /^http:\/\//i.test(String(u || '')) ? 'https://' + String(u).slice(7) : String(u || '');
  }

  /* 线路数组归一：升 https、去空，按路径（忽略 query 里的时效令牌）去重并保留首次顺序。
     H5 与 PC 会返回同一路径、不同 key/time 的两条 URL，按整串去重会留成重复线路。 */
  function urlBase(u) { return String(u || '').split('#')[0].split('?')[0]; }
  function uniqUrls(arr) {
    const out = [], seen = Object.create(null);
    (arr || []).forEach(function (u) {
      u = httpsUrl(u);
      if (!u) return;
      const b = urlBase(u);
      if (b && !seen[b]) { seen[b] = 1; out.push(u); }
    });
    return out;
  }

  /* 直连 MP3（ytcastmp3.../stream_xxx.mp3）不能交给 hls.js，播放器按后缀走 <audio> */
  function isDirectUrl(u) { return /\.mp3(\?|$)/i.test(String(u || '')); }

  /* 相对地址补绝对：安卓原生 ExoPlayer 不接受相对 URL；fm://app 下补成 fm://app/... */
  function toAbs(u) {
    const s = String(u || '');
    if (!s) return s;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || s.indexOf('//') === 0) return s;
    try { return new URL(s, location.href).href; } catch (e) { return s; }
  }

  /* 给喜马拉雅补充台的代理地址签名：远程桌面把相对地址换成带 ?t= 的绝对地址，
     本地/浏览器保持相对（走同源 cookie），最后统一补绝对，hls.js 与 ExoPlayer 都能用。 */
  async function signXm(s) {
    const sign = function (u) {
      if (!u) return Promise.resolve(u);
      return Promise.resolve(FM.fs.signedUrl(u, null)).catch(function () { return u; }).then(toAbs);
    };
    async function map(arr) {
      const out = [];
      for (let i = 0; i < (arr || []).length; i++) out.push(await sign(arr[i]));
      return out;
    }
    s.loUrls = await map(s.loUrls);
    s.hiUrls = await map(s.hiUrls);
    s.ytUrls = await map(s.ytUrls);
  }

  function normStation(it) {
    /* playUrlMulti 实测是单个 URL 字符串（不是数组）；都兼容 */
    const multi = Array.isArray(it.playUrlMulti)
      ? it.playUrlMulti.map(function (m) { return m && (m.url || m.playUrl); })
      : [it.playUrlMulti];
    /* 按云听线路语义分组：标准 = playUrlLow + mp3PlayUrlLow；
       高品质 = mp3PlayUrlHigh + playUrlMulti（多路作为高品质末位兜底）。
       H5 接口独有的 playUrlHigh 高品质主线由 mergeH5Lines 补到 hiUrls 最前面。 */
    const lo = uniqUrls([it.playUrlLow, it.mp3PlayUrlLow]);
    const hi = uniqUrls([it.mp3PlayUrlHigh].concat(multi));
    const urls = uniqUrls(lo.concat(hi));
    /* 云听对无排播的台会把 subtitle 返回成「暂无节目单」，不是真实节目名，归一成空 */
    const sub0 = String(it.subtitle || '').trim();
    return {
      id: String(it.contentId),
      /* 来源：云听(yting) / 喜马拉雅补充台(xm)。列表角标与「跳过央广兜底」都靠它 */
      source: /^xm:/.test(String(it.contentId || '')) ? 'xm' : 'yt',
      title: String(it.title || ''),
      sub: /^暂无节目单/.test(sub0) ? '' : sub0,
      image: it.image || '',
      /* 聚合结果的来源省（单省列表接口不回带，只有 radioHot/radioCat 会补） */
      province: (it._provinceCode != null) ? String(it._provinceCode) : '',
      provinceName: String(it._provinceName || ''),
      ytUrls: urls,
      hiUrls: hi,
      loUrls: lo
    };
  }

  /* 把 H5 接口的线路并入 PC 路线：高品质主线路（playUrlHigh）优先于 PC 高品质备线，
     标准线同理；H5 缺字段或整段为 null 时保留 PC 线路不动。 */
  function mergeH5Lines(s, h5) {
    if (!s || !h5) return s;
    const h5Lo = uniqUrls([h5.playUrlLow, h5.mp3PlayUrlLow]);
    const h5Hi = uniqUrls([h5.playUrlHigh, h5.mp3PlayUrlHigh]);
    if (!h5Lo.length && !h5Hi.length) return s;
    s.loUrls = uniqUrls(h5Lo.concat(s.loUrls || []));
    s.hiUrls = uniqUrls(h5Hi.concat(s.hiUrls || []));
    s.ytUrls = uniqUrls(s.loUrls.concat(s.hiUrls));
    return s;
  }

  /* ── 列表会话缓存 ──
     列表页只取元数据（meta）：内存里留 5 分钟，来回切「中央台 / 地方台」和子页
     不用每次重新请求；返回克隆，调用方改写 province 等字段不会污染缓存。 */
  const META_TTL = 5 * 60 * 1000;
  const metaCache = new Map();
  const metaInflight = new Map();
  /* 来源开关切换时自增：切换前发出的列表请求回来后代次不匹配，不写回缓存 */
  let metaGen = 0;
  function cloneStations(list) {
    return (list || []).map(function (s) {
      return Object.assign({}, s, {
        ytUrls: (s.ytUrls || []).slice(),
        hiUrls: (s.hiUrls || []).slice(),
        loUrls: (s.loUrls || []).slice()
      });
    });
  }
  function metaPut(key, v) {
    metaCache.set(key, { v: v, t: Date.now() + META_TTL });
    if (metaCache.size > 200) metaCache.delete(metaCache.keys().next().value);
  }
  function metaMemo(key, load, clone) {
    const hit = metaCache.get(key);
    if (hit && hit.t > Date.now()) return Promise.resolve(clone(hit.v));
    const pending = metaInflight.get(key);
    if (pending) return pending.then(clone);
    const gen = metaGen;
    const p = load().then(function (v) {
      if (metaInflight.get(key) === p) metaInflight.delete(key);
      /* 请求途中来源被切了：旧来源的数据不能写回缓存 */
      if (gen === metaGen) metaPut(key, v);
      return v;
    }, function (e) {
      if (metaInflight.get(key) === p) metaInflight.delete(key);
      throw e;
    });
    metaInflight.set(key, p);
    return p.then(clone);
  }

  /* 中央台（categoryId=0 + 空 provinceCode）或某省地方台。
     meta=true 时只取元数据（不带直播 URL）：列表页用，服务端可缓存 1 小时，
     列表打开快得多；起播时再用 fresh 取带 URL 的完整数据。 */
  async function stations(opts) {
    const o = opts || {};
    const ytOn = sourceOn('yt');
    const xmOn = sourceOn('xm');
    /* 云听关闭：只有明确要省份补充台且喜马拉雅开着时，单取该省喜马拉雅补充台 */
    if (!ytOn) {
      if (o.extra && xmOn && o.provinceCode) {
        const xload = async function () {
          const list = await ytFetch('xmExtra', { provinceCode: o.provinceCode });
          return (list || []).map(normStation).filter(function (s) { return s.id && s.title; });
        };
        if (!o.meta) return xload();
        return metaMemo('xmOnly|' + o.provinceCode, xload, cloneStations);
      }
      return [];
    }
    const params = {
      categoryId: o.categoryId == null ? 0 : o.categoryId,
      provinceCode: o.provinceCode || ''
    };
    if (o.meta) params._meta = '1';
    /* 省份页要「云听台 + 喜马拉雅补充台」拼在一起的列表；榜单与全部电台不带这个参数 */
    if (o.extra && xmOn) params._extra = '1';
    /* 缓存键不带 _fresh：强刷结果要写回同一份 meta 缓存 */
    const key = 'stations|' + JSON.stringify(params);
    if (o.fresh) params._fresh = '1';
    const load = async function () {
      const list = await ytFetch('stations', params);
      return (list || []).map(normStation).filter(function (s) { return s.id && s.title; });
    };
    if (!o.meta) return load();
    if (o.fresh) {
      /* 强制刷新：用最新结果覆盖缓存，避免后续读到旧 meta */
      metaInflight.delete(key);
      return load().then(function (v) { metaPut(key, v); return cloneStations(v); });
    }
    return metaMemo(key, load, cloneStations);
  }

  /* 单台：起播时按 id 取带直播 URL 的完整数据。
     服务端按 contentId 命中缓存，取不到才回退去拉整省列表 ——
     比前端拉整省快得多（省列表实测 1.2s，单台命中是毫秒级）。
     同时并行取 H5 的 playUrlHigh 高品质主线；H5 失败只降级为 PC 线路，不阻断起播。 */
  async function station(id, provinceCode) {
    const sid = String(id || '');
    /* 喜马拉雅补充台：单台详情由服务端向喜马拉雅取，没有 H5 高品质主线可并 */
    if (sid.indexOf('xm:') === 0) {
      if (!sourceOn('xm')) { const e = new Error('已在设置中关闭喜马拉雅来源'); e.code = 'src-off'; throw e; }
      const it = await ytFetch('xmStation', { id: sid });
      if (!it) return null;
      const s = normStation(it);
      /* 直连 vs 代理：桌面端（含远程）由主进程改写请求头直连原始清单；安卓壳原生 ExoPlayer
         不发 Origin，也直连原始清单；只有纯浏览器（serve.js 页面）走同源代理，避开 Origin 403。 */
      const direct = !!((window.fmNative && window.fmNative.isDesktop) || (FM.android && FM.android.canRadioHls));
      if (direct) {
        s.loUrls = uniqUrls([it._rawHigh, it._rawLow]);
        s.hiUrls = [];
        s.ytUrls = s.loUrls.slice();
      } else if (FM.fs && FM.fs.signedUrl) {
        await signXm(s);
      } else {
        s.loUrls = s.loUrls.map(toAbs); s.hiUrls = s.hiUrls.map(toAbs); s.ytUrls = s.ytUrls.map(toAbs);
      }
      return s;
    }
    if (!sourceOn('yt')) { const e = new Error('已在设置中关闭云听来源'); e.code = 'src-off'; throw e; }
    const [it, h5] = await Promise.all([
      ytFetch('station', { id: sid, provinceCode: provinceCode || '' }),
      ytFetch('lines', { broadcastId: sid }).catch(function () { return null; })
    ]);
    if (!it) return null;
    const s = normStation(it);
    mergeH5Lines(s, h5);
    return s.id ? s : null;
  }

  /* 跨省聚合：热播榜（热门=7）与分类榜（新闻=9 / 交通=15 / 音乐=5），服务端缓存 1h。
     meta=true 只取元数据：榜单页不需要直播 URL，响应小一大截、也能缓存更久。 */
  async function radioHot(opts) {
    if (!sourceOn('yt')) return [];
    const p = {};
    if (opts && opts.meta) p._meta = '1';
    const load = async function () {
      const list = await ytFetch('radioHot', p);
      return (list || []).map(normStation).filter(function (s) { return s.id && s.title; });
    };
    if (!(opts && opts.meta)) return load();
    return metaMemo('radioHot|meta', load, cloneStations);
  }
  async function radioCat(categoryId, opts) {
    if (!sourceOn('yt')) return [];
    const p = { categoryId: categoryId };
    if (opts && opts.meta) p._meta = '1';
    const load = async function () {
      const list = await ytFetch('radioCat', p);
      return (list || []).map(normStation).filter(function (s) { return s.id && s.title; });
    };
    if (!(opts && opts.meta)) return load();
    return metaMemo('radioCat|meta|' + String(categoryId), load, cloneStations);
  }

  function normProgram(it) {
    const start = Number(it.startTime) || 0;
    const end = Number(it.endTime) || 0;
    const urls = [it.playUrlLow, it.playUrlHigh].filter(Boolean);
    return {
      id: String(it.id || ''),
      name: String(it.programName || '').trim(),
      start: start,
      end: end,
      url: urls[0] || '',
      urls: urls,
      /* 节目封面与简介：切到回听时播放页拿它换图/补信息（接口没有就留空，前端退回台标） */
      image: String(it.image || it.imageLong || '').trim(),
      des: String(it.des || '').trim()
    };
  }

  /* 节目精简信息跟曲目走：底栏/播放页切节目时不用再查一次节目单 */
  function programMeta(p) {
    if (!p) return null;
    return {
      id: String(p.id || ''),
      name: String(p.name || ''),
      start: Number(p.start) || 0,
      end: Number(p.end) || 0,
      image: String(p.image || ''),
      des: String(p.des || '')
    };
  }

  /* 某台某天的节目单（含已播节目的回听地址）。date 形如 2026-12-22 */
  async function programs(broadcastId, date) {
    /* 补充台（喜马拉雅）没有节目单与回听，直接回空，别拿 xm: id 去问云听 */
    if (String(broadcastId || '').indexOf('xm:') === 0) return [];
    if (!sourceOn('yt')) return [];
    const list = await ytFetch('programs', { broadcastId: broadcastId, date: date });
    return (list || []).map(normProgram)
      .filter(function (p) { return p.name && p.end > p.start; })
      .sort(function (a, b) { return a.start - b.start; });
  }

  /* 网关不接受零参数 GET，随手带个空参 */
  async function provinces() {
    /* 云听关闭：省份目录改用本地静态表（31 省），不再请求 radio.cn；
       喜马拉雅补充台仍按省取用得到（省码就是国标码） */
    if (!sourceOn('yt')) {
      if (!sourceOn('xm')) return [];
      return Object.keys(GEO_PROV_CODES).map(function (name) {
        return { provinceCode: GEO_PROV_CODES[name], provinceName: name };
      });
    }
    return await ytFetch('provinces', { provinceCode: '' });
  }
  async function categories() {
    if (!sourceOn('yt')) return [];
    return await ytFetch('categories', { categoryId: '' });
  }

  /* ── 所在省份：本地台默认加载用户所在省的电台 ──
     定位不到就回落湖北省。

     两条通路：
     1) 服务端 /api/geo/province：服务端按访问者 IP 定位（快，首屏就用它）；
     2) 浏览器直连定位服务：按这台设备自己的出口 IP 定位。
        经 SSH 隧道访问远程后端时，服务端只看到隧道 IP（127.0.0.1），
        那种情况下只有直连才准 —— 但它慢（实测部分环境要 10 秒），
        所以只在服务端说「这是隧道来的」时后台跑，不阻塞首屏。 */
  const GEO_FALLBACK = { code: '420000', name: '湖北', city: '', located: false };

  /* 定位校准回调：后台直连定位拿到更准的省份时通知页面刷新列表 */
  let onGeoCalibrated = null;
  function setGeoCalibratedHandler(fn) { onGeoCalibrated = fn; }

  /* 直连定位服务：都返回中文省名 + ACAO:*，浏览器可直接 fetch */
  const GEO_SERVICES = [
    { url: 'https://ipwho.is/?lang=zh-CN', pick: function (j) { return { region: j && j.region, city: j && j.city }; } },
    { url: 'https://api.ip.sb/geoip', pick: function (j) { return { region: j && j.region, city: j && j.city }; } }
  ];

  /* 省名 → 省份码。服务端有完整表，这里只需要一份精简的常见省映射；
     对不上的少数名交给服务端处理；「新疆兵团」也列在这里（云听关闭时省份目录要用它）。 */
  const GEO_PROV_CODES = {
    '安徽': '340000', '北京': '110000', '重庆': '500000', '福建': '350000', '甘肃': '620000',
    '广东': '440000', '广西': '450000', '贵州': '520000', '海南': '460000', '河北': '130000',
    '河南': '410000', '黑龙江': '230000', '湖北': '420000', '湖南': '430000', '吉林': '220000',
    '江苏': '320000', '江西': '360000', '辽宁': '210000', '内蒙古': '150000', '宁夏': '640000',
    '青海': '630000', '山东': '370000', '山西': '140000', '陕西': '610000', '上海': '310000',
    '四川': '510000', '天津': '120000', '西藏': '540000', '新疆': '650000', '新疆兵团': '660000',
    '云南': '530000', '浙江': '330000'
  };
  /* 去掉「省 / 市 / 自治区 / 特别行政区」等后缀 */
  function normProvName(s) {
    let t = String(s == null ? '' : s).trim();
    if (!t) return '';
    t = t.replace(/(维吾尔|壮族|回族|特别行政)?(自治区|特别行政区)$/, '');
    return t.replace(/(省|市)$/, '');
  }

  async function locateByBrowser() {
    for (let i = 0; i < GEO_SERVICES.length; i++) {
      const ctl = new AbortController();
      const timer = setTimeout(function () { ctl.abort(); }, 5000);
      try {
        const res = await fetch(GEO_SERVICES[i].url, {
          signal: ctl.signal,
          cache: 'no-store',
          headers: { 'Accept-Language': 'zh-CN,zh;q=0.9' }
        });
        if (!res.ok) continue;
        const j = await res.json();
        const p = GEO_SERVICES[i].pick(j);
        const name = normProvName(p && p.region);
        const code = GEO_PROV_CODES[name];
        if (!code) continue;
        return { code: code, name: name, city: String((p && p.city) || ''), located: true };
      } catch (e) {
        /* 换下一个源 */
      } finally {
        /* 超时器必须等整个响应体读完再清：
           提前 clearTimeout 会让 abort 提前触发，把还在解析的请求打断。 */
        clearTimeout(timer);
      }
    }
    return null;
  }

  /* 服务端定位：正常通路 */
  async function locateByServer() {
    try {
      const res = await FM.fs.apiFetch('/api/geo/province', { cache: 'no-store' });
      if (!res.ok) return null;
      const j = await res.json();
      if (!j || !j.ok || !j.data || !j.data.code) return null;
      return Object.assign({}, GEO_FALLBACK, j.data);
    } catch (e) { return null; }
  }

  /* 桌面端 IPC：主进程按本机出口 IP 定位 */
  async function locateByDesktop() {
    try {
      if (!(window.fmNative && window.fmNative.isDesktop && window.fmNative.geo)) return null;
      const r = await window.fmNative.geo();
      if (!r || !r.ok || !r.data || !r.data.code) return null;
      return Object.assign({}, GEO_FALLBACK, r.data);
    } catch (e) { return null; }
  }

  async function locateProvince() {
    /* 桌面端按本机算，位置最准，直接用 */
    const desk = await locateByDesktop();
    if (desk) return desk;
    const srv = await locateByServer();
    if (srv) {
      /* 经隧道/代理进来的，服务端看到的是隧道 IP —— 后台用浏览器直连校准，
         不阻塞这一次的结果（首屏先用服务端的，拿到更准的再刷新列表）。 */
      if (srv.tunneled) {
        locateByBrowser().then(function (d) {
          if (!d) return;
          try { FM.store.write('radio.geoProv', { code: d.code, name: d.name }); } catch (e) {}
          /* 通知页面：省份变了，让本地台列表重新加载 */
          try { if (typeof onGeoCalibrated === 'function') onGeoCalibrated(d); } catch (e) {}
        });
      }
      return srv;
    }
    const direct = await locateByBrowser();
    if (direct) return Object.assign({}, GEO_FALLBACK, direct);
    /* 定位失败不是错误：按约定回落湖北 */
    return Object.assign({}, GEO_FALLBACK);
  }

  /* ── 备选线路：央广 apppc（仅中央台，按台名匹配；key 有时效，缓存 10 分钟） ── */
  let cnrMap = null;
  let cnrAt = 0;
  async function cnrFallback() {
    if (cnrMap && Date.now() - cnrAt < 10 * 60 * 1000) return cnrMap;
    const r = await fetch('https://apppc.cnr.cn/national');
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const m = Object.create(null);
    ((j && j.data && j.data.categories) || []).forEach(function (c) {
      (c.detail || []).forEach(function (it) {
        const name = String(it.name || '').trim();
        const urls = (it.other_info11 || []).map(function (o) { return o && httpsUrl(o.url); }).filter(Boolean);
        if (name && urls.length && !m[name]) m[name] = urls;
      });
    });
    cnrMap = m;
    cnrAt = Date.now();
    return m;
  }

  function matchCnr(map, title) {
    if (!title) return null;
    if (map[title]) return map[title];
    /* 「英语资讯广播」对「英语资讯广播 CGTN Radio」这类后缀差异做宽松匹配 */
    const keys = Object.keys(map);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (k.indexOf(title) === 0 || title.indexOf(k) === 0) return map[k];
    }
    return null;
  }

  /* 一个台的候选直播线路：标准/高品质（lo -> hi）在前，央广公开直链兜底（取不到不阻塞） */
  async function resolveStream(st) {
    const src = st || {};
    const urls = uniqUrls([].concat(src.loUrls || [], src.hiUrls || [], src.ytUrls || []));
    /* 补充台（喜马拉雅）没有云听/央广对应台，别拿台名去匹配央广备线 */
    if (src.source === 'xm') return urls;
    try {
      const alt = matchCnr(await cnrFallback(), st.title);
      if (alt) alt.forEach(function (u) { if (u && urls.indexOf(u) < 0) urls.push(u); });
    } catch (e) {}
    return urls;
  }

  /* 保持原来的线路顺序（音质偏好排序在 radiopage，这里只把新地址按旧地址的
     路径位置摆回去；旧列表里没有的新线路追加在后面） */
  function orderLike(fresh, old) {
    function base(u) { return String(u || '').split('?')[0]; }
    const pool = (fresh || []).slice();
    const out = [];
    (old || []).forEach(function (u) {
      const b = base(u);
      for (let i = 0; i < pool.length; i++) {
        if (base(pool[i]) === b) { out.push(pool.splice(i, 1)[0]); break; }
      }
    });
    return out.concat(pool);
  }

  /* 直播线路刷新：起播时的 playUrl 带时效 key，播放中会过期（HLS 清单轮询一直用
     同一个 URL，过期后 CDN 返回 403）。播放器在重连前调这里重新取一次单台线路，
     新地址写回 track.urls，后续继续复用这组最新线路。 */
  async function refreshLive(track) {
    if (!track || !track.radio || !track.live) return [];
    const st = track.station || {};
    const sid = String(st.id || String(track.id || '').replace(/^radio:/, '').split(':')[0]);
    if (!sid) return [];
    let one = null;
    try { one = await station(sid, st.province || ''); } catch (e) {}
    if (!one) return [];
    let urls = [];
    try { urls = await resolveStream(one); } catch (e) {}
    if (!urls || !urls.length) urls = (one.ytUrls || []).slice();
    const ordered = orderLike(urls, track.urls || []);
    if (!ordered.length) return [];
    track.urls = ordered.slice();
    track.station = Object.assign({}, st, stationMeta(one), { ytUrls: ordered.slice() });
    return ordered;
  }

  /* 回听地址刷新：节目单接口给的回听 m4a 直链同样带时效。恢复上次收听的「回听」条目
     或重试过期地址时，按节目 id 去当天节目单里重新取一次地址，写回 track.urls /
     directUrl；取不到就返回空，由调用方决定是否退回快照里的旧地址。 */
  function dayKeyOf(ms) {
    const d = new Date(Number(ms) || Date.now());
    const p2 = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
  }
  function findProg(list, id) {
    return (list || []).filter(function (p) { return String(p && p.id) === String(id); })[0] || null;
  }
  async function refreshBack(track) {
    if (!track || !track.radio || track.live) return [];
    const st = track.station || {};
    const sid = String(st.id || String(track.id || '').replace(/^radio:/, '').split(':')[0]);
    const pid = String((track.prog && track.prog.id) || String(track.id || '').split(':')[2] || '');
    if (!sid || !pid) return [];
    const start = Number(track.prog && track.prog.start) || 0;
    let day = dayKeyOf(start || Date.now());
    let list = [];
    try { list = await programs(sid, day); } catch (e) { list = []; }
    let hit = findProg(list, pid);
    /* 跨零点 / 时区导致日期偏差：再用今天找一次 */
    if (!hit && start) {
      const today = dayKeyOf(Date.now());
      if (today !== day) {
        try { list = await programs(sid, today); } catch (e) { list = []; }
        hit = findProg(list, pid);
      }
    }
    if (!hit) return [];
    const urls = uniqUrls((hit.urls && hit.urls.length) ? hit.urls : (hit.url ? [hit.url] : []));
    if (!urls.length) return [];
    track.directUrl = urls[0];
    track.urls = urls;
    track.prog = programMeta(hit);
    if (hit.name) track.title = hit.name;
    if (hit.image) track.image = hit.image;
    return urls;
  }

  /* ── 播放曲目构造：广播不是库内文件，player 对 track.radio 走专门分支 ── */
  /* 播放页/播放条要从曲目反查台信息（封面/副标题/节目单），把精简台信息挂在 track 上 */
  function stationMeta(st) {
    return {
      id: String(st.id || ''),
      source: st.source || 'yt',
      title: String(st.title || ''),
      sub: String(st.sub || '').trim(),
      image: st.image || '',
      province: st.province || ''
    };
  }

  function liveTrack(st, urls, prog) {
    const meta = programMeta(prog);
    return {
      id: 'radio:' + st.id,
      kind: 'audio',
      radio: true,
      live: true,
      title: st.title,
      sub: st.sub || '',
      image: st.image || '',
      rel: '',
      ext: '',
      albumId: '',
      station: stationMeta(st),
      prog: meta,
      urls: urls && urls.length ? urls : st.ytUrls
    };
  }

  function backTrack(st, prog) {
    return {
      id: 'radio:' + st.id + ':' + prog.id,
      kind: 'audio',
      radio: true,
      live: false,
      title: prog.name,
      sub: st.title,
      /* 回听有节目封面就先用节目封面，没有回退台标；底栏与电台页保持同一张图 */
      image: prog.image || st.image || '',
      rel: '',
      ext: 'm4a',
      albumId: '',
      station: stationMeta(st),
      prog: programMeta(prog),
      duration: Math.max(0, Math.round((prog.end - prog.start) / 1000)),
      directUrl: prog.url,
      urls: prog.urls
    };
  }

  /* ── 最近收听：本地记一份电台级记录（最多 20 条，新的在前），弹层「最近收听」用 ── */
  /* 原始存储（不按来源过滤）：增删改用它，避免来源关闭时误删用户数据 */
  function recentRaw() {
    try { return FM.store.read('radioRecent') || []; } catch (e) { return []; }
  }
  /* 对外列表按当前来源开关过滤：关闭某来源后其条目先隐藏，重新开启还在 */
  function recent() {
    const ytOn = sourceOn('yt'), xmOn = sourceOn('xm');
    return recentRaw().filter(function (r) {
      const isXm = String(r && r.id != null ? r.id : '').indexOf('xm:') === 0;
      return isXm ? xmOn : ytOn;
    });
  }
  function pushRecent(st, progName) {
    try {
      const list = recentRaw().filter(function (r) { return r.id !== st.id; });
      list.unshift({ id: st.id, title: st.title, sub: progName || st.sub || '', image: st.image || '', province: st.province || '', t: Date.now() });
      FM.store.write('radioRecent', list.slice(0, 20));
    } catch (e) {}
  }
  function removeRecent(id) {
    const key = String(id || '');
    if (!key) return false;
    try {
      const list = recentRaw();
      const next = list.filter(function (r) { return String(r && r.id) !== key; });
      if (next.length === list.length) return false;
      FM.store.write('radioRecent', next);
      /* 立即落盘：删除是用户明确动作，不能等 1.5 秒定时 flush 时进程被杀就白删 */
      try { FM.store.flush(); } catch (e) {}
      return true;
    } catch (e) { return false; }
  }
  function clearRecent() {
    try {
      FM.store.write('radioRecent', []);
      try { FM.store.flush(); } catch (e) {}
    } catch (e) {}
  }

  /* ── 关注电台：本地记住（和最近收听同一层级，不依赖账号体系） ── */
  function followsRaw() {
    try {
      const list = FM.store.read('radioFollows', []);
      return Array.isArray(list) ? list.map(String) : [];
    } catch (e) { return []; }
  }
  /* 对外列表按来源开关过滤（同 recent），增删改一律用 followsRaw */
  function follows() {
    const ytOn = sourceOn('yt'), xmOn = sourceOn('xm');
    return followsRaw().filter(function (id) {
      return (id.indexOf('xm:') === 0) ? xmOn : ytOn;
    });
  }
  function isFollowed(id) { return follows().indexOf(String(id || '')) >= 0; }
  function toggleFollow(id) {
    const key = String(id || '');
    if (!key) return false;
    const list = followsRaw();
    const at = list.indexOf(key);
    const next = at < 0;
    if (next) list.unshift(key); else list.splice(at, 1);
    try { FM.store.write('radioFollows', list); } catch (e) {}
    return next;
  }

  /* ── 直播线路：m3u8 走 hls.js / Safari 原生；ytcastmp3 的 .mp3 直连走元素 src。
       多线路按顺序试，单条起播失败（含 8 秒超时）换下一条，全灭由 onFatal 报错。
       直连 MP3 起播成功后不再由本模块接管 error：断流交给播放器自动恢复（刷新令牌重连），
       避免和播放器的全局 error 监听双重触发。 ── */
  const hlsLive = (function () {
    let inst = null;
    let boundEl = null;   // 当前实例绑在哪个元素上（stopEl 按元素拆，别误拆另一个）
    let nativeOff = null; // 原生（Safari）路径挂在元素上的 error 监听清理
    let directOff = null; // 直连 MP3 初始探测（loadedmetadata / error / 超时）清理
    let hlsGuardOff = null; // HLS 线路起播超时守卫（挂起不报错时兜底换线）
    let token = 0;        // 每次 attach/detach 自增：旧闭包的 fail/事件一律作废
    function clearLineGuards() {
      if (directOff) { try { directOff(); } catch (e) {} directOff = null; }
      if (hlsGuardOff) { try { hlsGuardOff(); } catch (e) {} hlsGuardOff = null; }
      if (nativeOff) { try { nativeOff(); } catch (e) {} nativeOff = null; }
    }
    function detach(el) {
      /* 传了 el 就只在它正是绑定元素时拆 */
      if (el && boundEl && boundEl !== el) return;
      token++;
      clearLineGuards();
      if (inst) { try { inst.destroy(); } catch (e) {} inst = null; }
      boundEl = null;
    }
    function attach(el, urls, onFatal) {
      detach();
      const my = token;
      boundEl = el;
      const list = (urls || []).filter(Boolean);
      if (!list.length) {
        boundEl = null;
        if (onFatal) onFatal(new Error('没有可用的直播线路'));
        return;
      }
      let idx = 0;
      function fail(err) {
        if (my !== token) return;
        idx++;
        if (idx >= list.length) {
          clearLineGuards();
          boundEl = null;
          if (onFatal) onFatal(err || new Error('直播线路全部不可用'));
          return;
        }
        start();
      }
      /* HLS 线路的起播守卫：列表/分片请求挂起且不触发 fatal 时，12 秒后主动换下一条，
         避免播放器外层等待 loadedmetadata 的 Promise 永远不结算。 */
      function armHlsGuard() {
        let done = false, timer = 0;
        const cleanup = function () {
          if (timer) { clearTimeout(timer); timer = 0; }
          el.removeEventListener('loadedmetadata', onMeta);
          if (hlsGuardOff === cleanup) hlsGuardOff = null;
        };
        const onMeta = function () {
          if (done) return;
          done = true;
          cleanup();
        };
        const onTimeout = function () {
          if (done) return;
          done = true;
          cleanup();
          if (inst) { try { inst.destroy(); } catch (e) {} inst = null; }
          if (nativeOff) { try { nativeOff(); } catch (e) {} nativeOff = null; }
          fail(new Error('直播线路加载超时'));
        };
        hlsGuardOff = cleanup;
        el.addEventListener('loadedmetadata', onMeta);
        timer = setTimeout(onTimeout, 12000);
      }
      function start() {
        if (my !== token) return;
        clearLineGuards();
        const url = list[idx];
        if (isDirectUrl(url)) {
          let done = false, timer = 0;
          const cleanup = function () {
            if (timer) { clearTimeout(timer); timer = 0; }
            el.removeEventListener('loadedmetadata', onMeta);
            el.removeEventListener('error', onErr);
            if (directOff === cleanup) directOff = null;
          };
          const onMeta = function () {
            if (done) return;
            done = true;
            cleanup();
          };
          const onErr = function () {
            if (done) return;
            done = true;
            cleanup();
            fail(el.error || new Error('直播线路加载失败'));
          };
          directOff = cleanup;
          el.addEventListener('loadedmetadata', onMeta);
          el.addEventListener('error', onErr);
          timer = setTimeout(function () {
            if (done) return;
            done = true;
            cleanup();
            fail(new Error('直播线路加载超时'));
          }, 8000);
          el.src = url;
          el.load();
          return;
        }
        armHlsGuard();
        const Hls = window.Hls;
        if (Hls && Hls.isSupported()) {
          const hls = new Hls({
            /* 直播：缓冲目标小一点，起播快；卡顿时由 hls 自己追帧 */
            maxBufferLength: 20,
            liveSyncDurationCount: 3,
            manifestLoadingMaxRetry: 2,
            levelLoadingMaxRetry: 2,
            fragLoadingMaxRetry: 2
          });
          inst = hls;
          /* 致命媒体错误最多救两次（换解码器再救一次），再失败就换线路/报错，
             不无限 recover 卡死在加载态 */
          let mediaRetry = 0;
          hls.on(Hls.Events.ERROR, function (e, data) {
            if (!data || !data.fatal || inst !== hls || my !== token) return;
            if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              if (mediaRetry === 0) { mediaRetry++; try { hls.recoverMediaError(); return; } catch (err) {} }
              else if (mediaRetry === 1) { mediaRetry++; try { hls.swapAudioCodec(); hls.recoverMediaError(); return; } catch (err) {} }
            }
            try { hls.destroy(); } catch (err) {}
            if (inst === hls) inst = null;
            fail(data.err || new Error('直播流错误'));
          });
          hls.loadSource(url);
          hls.attachMedia(el);
        } else if (el.canPlayType && el.canPlayType('application/vnd.apple.mpegurl')) {
          const onErr = function () {
            if (nativeOff) { try { nativeOff(); } catch (e) {} nativeOff = null; }
            fail(el.error);
          };
          nativeOff = function () { el.removeEventListener('error', onErr); };
          el.addEventListener('error', onErr);
          el.src = url;
          el.load();
        } else {
          fail(new Error('当前环境不支持 HLS 直播'));
        }
      }
      start();
    }
    return { attach, detach, get active() { return !!inst; } };
  })();

  FM.ytradio = { stations, station, radioHot, radioCat, programs, provinces, categories, locateProvince, setGeoCalibratedHandler, resolveStream, refreshLive, refreshBack, mergeH5Lines, liveTrack, backTrack, recent, pushRecent, removeRecent, clearRecent, follows, isFollowed, toggleFollow, sourceOn, setSource };
  FM.hlsLive = hlsLive;
})();
