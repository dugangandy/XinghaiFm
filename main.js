/* ── main.js · Electron 主进程 ───────────────────────── */
/* 静音 node:sqlite 的 ExperimentalWarning（必须在 require db 之前） */
(function () {
  const orig = process.emitWarning;
  process.emitWarning = function (w, t) {
    const ty = typeof t === 'string' ? t : (t && t.type);
    if (ty === 'ExperimentalWarning' || /SQLite/i.test(String(w))) return;
    return orig.apply(process, arguments);
  };
})();
const { app, BrowserWindow, ipcMain, dialog, protocol, net, nativeTheme, Menu, shell, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const DB = require('./db');
const covers = require('./cover-fetch');
const TC = require('./transcode');
const { createWatcher } = require('./watch');
const YT = require('./tools/yt');
const GEO = require('./tools/geo');
const NETEASE = require('./tools/netease');
const XMLY = require('./tools/xmly');
const YTING = require('./tools/yting');
const VIDEO = require('./tools/video');

const ROOT = __dirname;
/* ape / wv / wma 能扫进来但 Chromium 解不了（点了明确提示不支持）；
   flv 容器认不全，播放前由 transcode.js 重封装成 mp4 */
const MEDIA = new Set([
  'm4a', 'm4b', 'mp3', 'aac', 'flac', 'wav', 'ogg', 'opus', 'wma', 'ape', 'wv',
  'mp4', 'm4v', 'mov', 'webm', 'ogv', 'flv'
]);
/* 递归深度上限。一次 walk 的结果要同时服务两种分组口径（「按目录分两级」开关只影响
   分组，不影响扫描缓存），所以留足余量：分类/专辑/子目录/CD1/… 里的音频都要能收到，
   再深的目录按同一张专辑归并，不会因为开关切换就要重新扫盘 */
const MAX_DEPTH = 6;
const SKIP = /^[._]|^(fm|dist|build|node_modules|\$RECYCLE\.BIN|System Volume Information)$/i;

let win = null;
let lastCfg = null;

/* ── 配置：存 SQLite，桌面端固定用 admin 用户 ── */
function getDb() {
  if (getDb._db) return getDb._db;
  const file = process.env.FM_DATA_FILE ? path.resolve(process.env.FM_DATA_FILE) : path.join(app.getPath('userData'), 'fm.db');
  const db = DB.open(file);
  DB.ensureSchema(db);
  if (DB.countUsers(db) === 0) {
    /* 首次启动：把旧的 config.json / .auth.json / remote.json 迁进来 */
    const s = DB.migrate(db, {
      authFile: process.env.FM_AUTH_FILE ? path.resolve(process.env.FM_AUTH_FILE) : path.join(__dirname, '.auth.json'),
      configFile: path.join(app.getPath('userData'), 'config.json'),
      remoteFile: path.join(app.getPath('userData'), 'remote.json')
    });
    if (s.generatedPassword) {
      console.log('[db] 已创建 admin，初始密码：' + s.generatedPassword + '（用 npm run init-db -- --set-password admin 修改）');
    }
  }
  getDb._db = db;
  return db;
}
function adminUid() {
  const u = DB.adminUser(getDb());
  return u ? u.id : DB.ADMIN_ID;
}

function newLibId() { return 'l' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

/* getConfig/saveConfig 保持原接口：IPC 里先 getConfig() 改对象，再 saveConfig() 落库。
   每次 getConfig 都从库里读，服务端改了库桌面端能立刻看到。 */
function getConfig() {
  const db = getDb();
  const uid = adminUid();
  const libs = DB.listLibs(db, uid).map(function (l) { return { id: l.id, name: l.name, path: l.path, addedAt: l.addedAt, watch: l.watch ? 1 : 0 }; });
  const a = DB.activeLib(db, uid);
  lastCfg = { libs: libs, active: a ? a.id : (libs[0] ? libs[0].id : null) };
  return lastCfg;
}

function saveConfig(cfg) {
  const c = cfg || lastCfg;
  if (!c) throw new Error('资源库配置保存失败：没有可保存的配置');
  try {
    DB.replaceLibs(getDb(), adminUid(), c.libs, c.active);
  } catch (e) {
    console.warn('[config] 写入失败', e);
    throw new Error('资源库配置保存失败，请稍后重试');
  }
  lastCfg = c;
}

/* ── 远程后端：本地 UI + 远端数据（存 SQLite 的 remote 表） ── */
function readRemote() {
  const r = DB.getRemote(getDb());
  if (r && r.base) return { base: String(r.base).replace(/\/+$/, ''), token: String(r.token || '') };
  return null;
}
function writeRemote(cfg) {
  try {
    if (!cfg || !cfg.base) { DB.setRemote(getDb(), null); return null; }
    const data = { base: String(cfg.base).replace(/\/+$/, ''), token: String(cfg.token || ''), uid: adminUid() };
    DB.setRemote(getDb(), data);
    return { base: data.base, token: data.token };
  } catch (e) { console.warn('[remote] 写入失败', e); return null; }
}

function activeLib() {
  const cfg = getConfig();
  return cfg.libs.find(l => l.id === cfg.active) || null;
}

function libView(l) {
  return {
    id: l.id, name: l.name, path: l.path, missing: !fs.existsSync(l.path),
    /* dirMode 是三档（flat / cat / auto）；dirGroup 是老字段，只为兼容旧版渲染层 */
    dirMode: DB.libDirMode(getDb(), l.path),
    dirGroup: DB.libDirGroup(getDb(), l.path),
    watch: !!l.watch
  };
}

/* ── 自定义协议：把静态资源当作 app 源，localStorage / Web Audio 才有正常 origin ── */
protocol.registerSchemesAsPrivileged([{
  scheme: 'fm',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: false }
}]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm'
};

/* ── 音频流：Range 直读磁盘，避免把整本有声书读进内存 ──
   挂在 fm://app 下而不是独立 host，保证与页面同源：
   跨源的话 Web Audio 的 createMediaElementSource 只能拿到静音波形。 */
const MEDIA_PREFIX = '__media';
const COVER_PREFIX = '__cover';
const TC_PREFIX = '__tc';
const COVER_DIR = '.fm-covers';
const META_FILE = '.fm-meta.json';
/* 本地海报文件（电影同目录 poster.jpg/folder.jpg…），放在 .fm-covers 之前兜底 */
const POSTER_EXT = { jpg: 1, jpeg: 1, png: 1, webp: 1 };
const MEDIA_MIME = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.m4b': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wma': 'audio/x-ms-wma',
  '.ape': 'audio/x-ape',
  '.wv': 'audio/x-wavpack',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.flv': 'video/x-flv'
};

/* 只支持单段 Range；多段请求当作整段返回，播放器不会走到那条路 */
function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start, end;
  if (m[1] === '') {
    const tail = parseInt(m[2], 10);
    if (!(tail > 0)) return null;
    start = Math.max(0, size - tail);
    end = size - 1;
  } else {
    start = parseInt(m[1], 10);
    end = m[2] === '' ? size - 1 : Math.min(parseInt(m[2], 10), size - 1);
  }
  if (start >= size || start > end) return 'unsatisfiable';
  return { start, end };
}

function mediaResponse(request, file, stat) {
  const size = stat.size;
  const headers = {
    'content-type': MEDIA_MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'accept-ranges': 'bytes',
    'cache-control': 'no-store'
  };
  const range = parseRange(request.headers.get('range'), size);
  const head = request.method === 'HEAD';

  if (range === 'unsatisfiable') {
    return new Response(null, {
      status: 416,
      headers: Object.assign({}, headers, { 'content-range': 'bytes */' + size })
    });
  }
  if (!range) {
    return new Response(head ? null : Readable.toWeb(fs.createReadStream(file)), {
      status: 200,
      headers: Object.assign({}, headers, { 'content-length': String(size) })
    });
  }
  return new Response(head ? null : Readable.toWeb(fs.createReadStream(file, { start: range.start, end: range.end })), {
    status: 206,
    headers: Object.assign({}, headers, {
      'content-length': String(range.end - range.start + 1),
      'content-range': 'bytes ' + range.start + '-' + range.end + '/' + size
    })
  });
}

async function serveMedia(request, rel) {
  if (!activeLib()) return new Response('no library', { status: 404 });
  let file;
  try { file = insideRoot(rel); } catch (e) { return new Response('forbidden', { status: 403 }); }
  let stat;
  try {
    stat = await fsp.stat(file);
    if (!stat.isFile()) return new Response('not found', { status: 404 });
  } catch (e) {
    return new Response('not found', { status: 404 });
  }
  return mediaResponse(request, file, stat);
}

/* ── 转码缓存：flv 转出来的 mp4 落在这里 ── */
function tcDir() {
  return path.join(app.getPath('userData'), 'tc');
}

/* 缓存文件名由 transcode.js 生成（40 位 sha1 + 目标扩展名），
   这里只认这个形状，天然挡住路径穿越；再在缓存目录内二次确认。 */
async function serveTc(request, name) {
  if (!TC.NAME_RE.test(name)) return new Response('not found', { status: 404 });
  const file = path.join(tcDir(), name);
  if (path.dirname(path.normalize(file)) !== path.normalize(tcDir())) return new Response('forbidden', { status: 403 });
  let stat;
  try {
    stat = await fsp.stat(file);
    if (!stat.isFile()) return new Response('not found', { status: 404 });
  } catch (e) {
    return new Response('not found', { status: 404 });
  }
  return mediaResponse(request, file, stat);
}

/* ── 专辑封面：直接从 .fm-covers 里读，不需要 Range ──
   libId 由 URL 的 ?lib= 带上：封面文件名是「目录哈希-内容哈希」，
   早期数据只有目录哈希 —— 两个库有同名目录时 URL 会撞在一起，
   浏览器缓存（24h）下就会把 A 库的图显示到 B 库头上。 */
async function serveCover(name, libId) {
  const cfg = getConfig();
  const lib = (libId && cfg.libs.find(l => l.id === libId)) || activeLib();
  if (!lib || !name) return new Response('not found', { status: 404 });
  /* 本地海报：fm://app/__cover/@local/<相对路径>?lib=<库>，直接从影片同目录读图（只认图片扩展名） */
  if (name.indexOf('@local/') === 0) {
    const rel = name.slice('@local/'.length);
    if (lib.type === 'alist' || !POSTER_EXT[path.extname(rel).slice(1).toLowerCase()]) return new Response('not found', { status: 404 });
    let pfile;
    try { pfile = insideRoot(rel, lib); } catch (e) { return new Response('forbidden', { status: 403 }); }
    try {
      const data = await fsp.readFile(pfile);
      return new Response(data, {
        status: 200,
        headers: { 'content-type': MIME[path.extname(pfile).toLowerCase()] || 'image/jpeg', 'cache-control': 'max-age=300' }
      });
    } catch (e) { return new Response('not found', { status: 404 }); }
  }
  let file;
  try { file = insideRoot(COVER_DIR + '/' + name, lib); } catch (e) { return new Response('forbidden', { status: 403 }); }
  try {
    const data = await fsp.readFile(file);
    return new Response(data, {
      status: 200,
      headers: {
        'content-type': MIME[path.extname(file).toLowerCase()] || 'image/jpeg',
        'cache-control': 'max-age=86400'
      }
    });
  } catch (e) {
    return new Response('not found', { status: 404 });
  }
}

/* 喜马拉雅补充台直播直连（桌面端 hls.js）：喜马拉雅清单域只放行 Origin=https://www.ximalaya.com，
   桌面渲染进程从 fm://app 直连会被 403。这里在请求头把 Origin/Referer 改写成 ximalaya 官方站，
   再把响应的 ACAO 改成 *（去掉 credentials），让渲染进程的跨源 XHR 通过——与云听直连走同一条已验证的路径。 */
const XM_ORIGIN_RULE = { urls: ['https://*.ximalaya.com/*'] };
function installXmStreamHeaders(ses) {
  try {
    ses.webRequest.onBeforeSendHeaders(XM_ORIGIN_RULE, function (details, cb) {
      const h = details.requestHeaders || {};
      h['Origin'] = 'https://www.ximalaya.com';
      h['Referer'] = 'https://www.ximalaya.com/';
      cb({ requestHeaders: h });
    });
    ses.webRequest.onHeadersReceived(XM_ORIGIN_RULE, function (details, cb) {
      const h = details.responseHeaders || {};
      h['Access-Control-Allow-Origin'] = ['*'];
      delete h['Access-Control-Allow-Credentials'];
      cb({ responseHeaders: h });
    });
  } catch (e) { console.warn('[xm] 直连请求头改写安装失败：' + (e && e.message)); }
}

function registerProtocol() {
  protocol.handle('fm', async function (request) {
    const u = new URL(request.url);
    /* 逐段解码，避免 %2F 重新变成路径分隔符 */
    const segs = u.pathname.split('/').filter(Boolean).map(function (s) {
      try { return decodeURIComponent(s); } catch (e) { return s; }
    });
    if (segs[0] === 'vstream') {
      /* fm://app/vstream/<ticket>/<file|子路径>；也兼容 fm://app/vstream?id=<ticket> */
      return VIDEO.protocolMedia(u.searchParams.get('id') || segs[1] || '', segs.slice(2).join('/'), request.headers.get('range') || '');
    }
    if (segs[0] === 'vimage') return VIDEO.protocolImage(u.searchParams.get('p') || '', request.headers.get('range') || '');
    if (segs[0] === MEDIA_PREFIX) return serveMedia(request, segs.slice(1).join('/'));
    if (segs[0] === COVER_PREFIX) return serveCover(segs.slice(1).join('/'), u.searchParams.get('lib') || '');
    if (segs[0] === TC_PREFIX) return serveTc(request, segs.slice(1).join('/'));

    const target = path.normalize(path.join(ROOT, '/' + (segs.length ? segs.join('/') : 'index.html')));
    /* 必须带分隔符，否则同名兄弟目录（fm-xxx）也能通过前缀匹配 */
    if (!target.startsWith(ROOT + path.sep)) return new Response('forbidden', { status: 403 });
    try {
      const data = await fsp.readFile(target);
      return new Response(data, {
        status: 200,
        headers: { 'content-type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream' }
      });
    } catch (e) {
      return new Response('not found', { status: 404 });
    }
  });
}

/* ── 扫描 ──
 * 结果按库目录缓存到 fm.db（settings 键 scan:<库目录>）：一台机器扫过一次之后，
 * 重启 App、切库、换个用户在网页端登录都直接读这份，不再各自重扫整库。
 * 只有「重新扫描」（refresh=true）才真走盘。 */
const scanMem = new Map();   // settings 反序列化后的结果，省掉每次请求的 JSON.parse

function scanKey(root) { return 'scan:' + DB.libRootKey(root); }

/* 内存层用 settings 里的小时间戳（scan:<库>:at）校验：serve.js 和桌面主进程共用同一个 fm.db，
   另一端重新扫描后这里也能跟上，不会抱着常驻内存里的旧结果直到重启 */
function readScanCache(root) {
  const k = scanKey(root);
  let stamp = '';
  try { stamp = DB.getSetting(getDb(), k + ':at', ''); } catch (e) { return null; }
  const mem = scanMem.get(k);
  if (mem && stamp && String(mem.scannedAt) === stamp) return mem;
  let raw = '';
  try { raw = DB.getSetting(getDb(), k, ''); } catch (e) { return null; }
  if (!raw) { scanMem.delete(k); return null; }
  try {
    const data = JSON.parse(raw);
    if (!data || !Array.isArray(data.files)) return null;
    scanMem.set(k, data);
    return data;
  } catch (e) { return null; }
}

function writeScanCache(root, data) {
  const k = scanKey(root);
  const at = data.scannedAt || Date.now();
  try {
    /* 新旧守卫：两次扫描交错时，别让先开始那次（较旧）的快照把新快照盖回去 */
    const prev = Number(DB.getSetting(getDb(), k + ':at', '0')) || 0;
    if (prev > at) return;
    DB.setSetting(getDb(), k, JSON.stringify(data));
    DB.setSetting(getDb(), k + ':at', String(at));
  } catch (e) { console.warn('[scan] 写缓存失败', e.message); }
  scanMem.set(k, data);
}

function dropScanCache(root) {
  const k = scanKey(root);
  scanMem.delete(k);
  try { DB.setSetting(getDb(), k, ''); DB.setSetting(getDb(), k + ':at', ''); } catch (e) {}
}

/* 同一库同一时刻只跑一个 walk（重复点「重新扫描」不会叠出多路 stat）。
   卡死的 walk（移动硬盘拔了、网络盘掉线）超过 SCAN_STALE_MS 就放弃重来，
   否则手动重扫也会永远挂在那一个 Promise 上 */
const scanInflight = new Map();
const SCAN_STALE_MS = 5 * 60 * 1000;

async function walkAndCache(root) {
  const out = [];
  /* 先把文件收集起来，readdir 走完再统一 stat：stat 是逐个系统调用，串行做在
     NAS / 移动硬盘 / 机械盘上能把整库扫描拖到分钟级，8 路并发快一个数量级，
     又不至于把磁盘打满（网络盘再大会退化成排队，不会更慢） */
  const pending = [];
  const images = [];
  const STAT_CONC = 8;
  let rootOk = true;          // 根目录这一层 readdir 是否成功（下面据此决定能不能落盘）
  async function walk(dir, prefix, depth) {
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); }
    catch (e) { if (depth === 1) rootOk = false; return; }
    for (const entry of entries) {
      if (SKIP.test(entry.name)) continue;
      const rel = prefix ? prefix + '/' + entry.name : entry.name;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < MAX_DEPTH) await walk(abs, rel, depth + 1);
      } else if (entry.isFile()) {
        const dot = entry.name.lastIndexOf('.');
        const ext = dot < 0 ? '' : entry.name.slice(dot + 1).toLowerCase();
        if (!MEDIA.has(ext)) {
          /* 海报图片（poster.jpg / folder.jpg / 与视频同名）不进媒体列表，单独收集 */
          if (POSTER_EXT[ext]) images.push({ rel, name: entry.name, ext });
          continue;
        }
        pending.push({ rel, name: entry.name, ext, depth, abs, size: 0, mtime: 0 });
      }
    }
  }
  await walk(root, '', 1);
  for (let i = 0; i < pending.length; i += STAT_CONC) {
    await Promise.all(pending.slice(i, i + STAT_CONC).map(async function (it) {
      let st = null;
      try { st = await fsp.stat(it.abs); } catch (e) {}
      it.size = st ? st.size : 0;
      it.mtime = st ? st.mtimeMs : 0;
    }));
  }
  pending.forEach(function (it) {
    out.push({ rel: it.rel, name: it.name, ext: it.ext, size: it.size, mtime: it.mtime, depth: it.depth });
  });
  const data = { rootName: path.basename(root), root: root, scannedAt: Date.now(), files: out, posters: covers.pickPosters(images, out) };
  /* 根目录自己读不出来（NAS 关机、外接盘拔掉、SMB 会话断了）：readdir 出错在上面是静默
     return 的，照旧落盘就成了「0 条」的新缓存，界面上整个库瞬间变空。这里保留上次结果、
     不写盘，等目录回来再扫。 */
  if (!rootOk) {
    const prev = readScanCache(root);
    console.log('[scan] 根目录不可用，保留上次缓存：' + root);
    if (prev) return Object.assign({}, prev, { stale: true, missing: true });
    return Object.assign({}, data, { missing: true });   // 没有旧缓存可留，也不落盘
  }
  writeScanCache(root, data);
  return data;
}

/* 等同一库那次 walk 最多等这么久：移动硬盘/网络盘卡住时不能让请求一直挂着，
   超时先把旧缓存回给界面，后台那次 walk 跑完仍然会落盘。
   第一次扫大库（几万文件、外接盘）两分钟也未必够，120 秒是个折中：
   超过就先用旧数据顶上，扫描不会白跑 */
const SCAN_WAIT_MS = 120000;

function withTimeout(p, ms) {
  return new Promise(function (resolve, reject) {
    const t = setTimeout(function () {
      const e = new Error('扫描超时'); e.code = 'ETIMEDOUT'; reject(e);
    }, ms);
    p.then(function (v) { clearTimeout(t); resolve(v); }, function (e) { clearTimeout(t); reject(e); });
  });
}

async function scanFolder(root, opts) {
  const o = opts || {};
  const cached = readScanCache(root);
  if (!o.refresh && cached) return cached;
  const k = scanKey(root);
  let rec = scanInflight.get(k);
  if (rec && Date.now() - rec.at > SCAN_STALE_MS) {
    console.warn('[scan] 上一次扫描卡住超过 5 分钟，丢弃重来');
    scanInflight.delete(k);
    rec = null;
  }
  if (!rec) {
    const entry = { at: Date.now(), p: null };
    entry.p = walkAndCache(root).finally(function () {
      /* 只清自己这一条：被判定卡死而替换掉的旧 walk 结束时不能把新的删掉 */
      if (scanInflight.get(k) === entry) scanInflight.delete(k);
    });
    scanInflight.set(k, entry);
    rec = entry;
  }
  try {
    return await withTimeout(rec.p, SCAN_WAIT_MS);
  } catch (err) {
    if (cached) {
      console.warn('[scan] 扫描超过 ' + Math.round(SCAN_WAIT_MS / 1000) + ' 秒，先回上次结果；后台扫完会自动落盘');
      /* stale：前端据此提示「还在后台扫」，别让人以为已经扫完了 */
      return Object.assign({}, cached, { stale: true });
    }
    /* 连旧缓存都没有（第一次扫这么大的库）：不能说「扫描失败」，
       后台那次 walk 还在跑，扫完会落盘，再扫一次就读到了。
       真正的走盘错误（目录被删、权限不足）照原样抛出去 */
    if (err && err.code === 'ETIMEDOUT') {
      const e2 = new Error('库太大，第一次扫描还没跑完；它会在后台继续，稍后再点「重新扫描」就能看到结果');
      e2.code = 'ESCANNING';
      throw e2;
    }
    throw err;
  }
}

/* ── 目录自动监听（chokidar）──
   只对用户在库设置里打开的库生效；命中变化后防抖触发 scanFolder(refresh)，
   复用上面的 scanInflight 互斥与扫描缓存写入，扫描逻辑本身不变。 */
const libWatcher = createWatcher({
  scan: function (root) { return scanFolder(root, { refresh: true }); }
});
function syncWatchers() {
  try {
    const cfg = getConfig();
    libWatcher.setRoots(cfg.libs.map(function (l) {
      return { id: l.id, path: l.path, watch: !!l.watch };
    }));
  } catch (e) {
    console.warn('[watch] 同步监听失败：' + ((e && e.message) || e));
  }
}
let watchTick = 0;   /* 60 秒对账定时器（另一个进程改 watch 时也能跟上） */

function insideRoot(rel, libIn) {
  const lib = libIn || activeLib();
  if (!lib) throw new Error('尚未选择资源库');
  const target = path.normalize(path.join(lib.path, rel));
  const base = path.normalize(lib.path + path.sep);
  if (!target.startsWith(base)) throw new Error('路径越界');
  return target;
}

/* ── 资源库元数据：桌面端写、服务端读、手机端的进度再合并回来 ── */
function knownLibPath(p) {
  if (!p) return null;
  const target = path.resolve(String(p)).toLowerCase();
  const lib = getConfig().libs.find(l => path.resolve(l.path).toLowerCase() === target);
  return lib ? lib.path : null;
}

async function statOrNull(file) {
  try { return await fsp.stat(file); } catch (e) { return null; }
}
function stampOf(st) { return st ? st.mtimeMs + ':' + st.size : '0'; }

/* 进度按时间戳逐条合并：谁更新听谁的，不会把手机刚听的记录冲掉。
   删除墓碑 { del: true, t } 只删不晚于删除时刻的记录，别端之后新听的保留；
   null 是旧协议的墓碑，按无条件删除处理。导出的文件里不保留墓碑本身。 */
function mergeMeta(cur, incoming) {
  const out = Object.assign({}, incoming || {});
  const a = (cur && cur.progress) || {};
  const b = out.progress || {};
  const merged = Object.assign({}, a);
  Object.keys(b).forEach(function (k) {
    const y = b[k];
    const x = a[k];
    if (y === null || (y && y.del)) {
      const dt = y === null ? Infinity : (Number(y.t) || 0);
      if (!x || (Number(x.t) || 0) <= dt) delete merged[k];
      return;
    }
    if (!y) return;
    if (!x || (Number(y.t) || 0) >= (Number(x.t) || 0)) merged[k] = y;
  });
  out.progress = merged;
  out.updatedAt = Date.now();
  return out;
}

/* ── 界面特效档位 ──
   默认走精简档。这里踩过一次坑：老 Intel Mac 上 gpu_compositing 依然报 enabled，
   但 90px 模糊 + 混合模式 + 毛玻璃一开，CPU 立刻翻倍 —— 从 Chromium 的任何接口
   都分不清「没有硬件加速」和「有加速但显卡扛不住」，前者还能靠 glRenderer 里的
   warp/swiftshader 认出来，后者完全看不出来。
   所以默认取安全档，想要全特效启动前设 FM_FX=full。 */
let gpuAccel = false;

function resolveFx() {
  const fx = String(process.env.FM_FX || '').toLowerCase();
  if (fx === 'full') return true;
  return false;
}

/* 只打日志，不参与决策：真出问题时能一眼看出跑的是哪条渲染路径 */
function logGpuInfo() {
  let done = false;
  function dump() {
    if (done) return;
    done = true;
    app.getGPUInfo('complete').then(function (info) {
      const s = app.getGPUFeatureStatus() || {};
      const aux = info.auxAttributes || {};
      console.log('[gpu] 合成=' + s.gpu_compositing +
        ' 光栅=' + s.rasterization +
        ' 渲染器=' + (aux.glRenderer || '?') +
        ' 特效档位=' + (gpuAccel ? 'full' : 'light'));
    }).catch(function () {});
  }
  app.once('gpu-info-update', dump);
  setTimeout(dump, 1500);
}

/* ── IPC ── */
function bindIpc() {
  /* 远程配置：preload 启动时同步取一次，连接/断开后由页面 reload 生效 */
  ipcMain.on('fm:remote', function (e) { e.returnValue = readRemote(); });
  /* 硬件加速开关：preload 同步取一次，页面据此加 html.hw */
  ipcMain.on('fm:gpu', function (e) { e.returnValue = gpuAccel; });
  /* 应用版本号：渲染进程在左侧 logo 旁显示 */
  ipcMain.on('fm:version', function (e) { e.returnValue = app.getVersion(); });
  ipcMain.handle('fm:setRemote', function (e, cfg) { return writeRemote(cfg); });

  ipcMain.handle('fm:libs', function () {
    const cfg = getConfig();
    return { active: cfg.active, libs: cfg.libs.map(libView), watchAvailable: libWatcher.available };
  });

  /* preset 有值时跳过系统选目录框（自动化测试用） */
  ipcMain.handle('fm:addLib', async function (e, preset) {
    let dir = typeof preset === 'string' && preset ? preset : '';
    if (!dir) {
      const res = await dialog.showOpenDialog(win, {
        title: '添加资源库',
        buttonLabel: '添加此文件夹',
        properties: ['openDirectory', 'dontAddToRecent']
      });
      if (res.canceled || !res.filePaths.length) return null;
      dir = res.filePaths[0];
    }
    if (!fs.existsSync(dir)) throw new Error('资源库目录不存在');
    const cfg = getConfig();
    const key = path.resolve(dir).toLowerCase();
    const exist = cfg.libs.find(l => path.resolve(l.path).toLowerCase() === key);
    if (exist) {
      cfg.active = exist.id;
      saveConfig();
      return { lib: libView(exist), existing: true };
    }
    const lib = { id: newLibId(), name: path.basename(dir) || '资源库', path: dir, addedAt: Date.now() };
    cfg.libs.push(lib);
    cfg.active = lib.id;
    saveConfig();
    syncWatchers();
    return { lib: libView(lib), existing: false };
  });

  ipcMain.handle('fm:activate', function (e, id) {
    const cfg = getConfig();
    const lib = cfg.libs.find(l => l.id === id);
    if (!lib) return false;
    cfg.active = lib.id;
    saveConfig();
    return true;
  });

  ipcMain.handle('fm:renameLib', function (e, id, name) {
    const cfg = getConfig();
    const lib = cfg.libs.find(l => l.id === id);
    if (!lib) return null;
    const clean = String(name || '').trim().slice(0, 40);
    if (clean) lib.name = clean;
    saveConfig();
    return libView(lib);
  });

  ipcMain.handle('fm:relocate', async function (e, id) {
    const cfg = getConfig();
    const lib = cfg.libs.find(l => l.id === id);
    if (!lib) return null;
    const res = await dialog.showOpenDialog(win, {
      title: '重新定位「' + lib.name + '」',
      buttonLabel: '使用此文件夹',
      properties: ['openDirectory', 'dontAddToRecent']
    });
    if (res.canceled || !res.filePaths.length) return null;
    const oldPath = lib.path;
    lib.path = res.filePaths[0];
    /* 选目录期间可能有其它 IPC 刷新 lastCfg，必须保存这次修改的配置对象 */
    saveConfig(cfg);
    /* 旧路径的扫描缓存已经没用了，清掉（几 MB 的孤儿行），新路径第一次进库会重新扫 */
    if (oldPath && path.resolve(oldPath) !== path.resolve(lib.path)) dropScanCache(oldPath);
    /* 监听的是目录：重新定位后要按新路径重挂 */
    syncWatchers();
    return libView(lib);
  });

  ipcMain.handle('fm:removeLib', function (e, id) {
    const cfg = getConfig();
    const i = cfg.libs.findIndex(l => l.id === id);
    if (i < 0) return { active: cfg.active };
    const gone = cfg.libs[i];
    cfg.libs.splice(i, 1);
    if (cfg.active === id) cfg.active = cfg.libs[0] ? cfg.libs[0].id : null;
    saveConfig();
    DB.clearFavs(getDb(), adminUid(), id);
    /* 元数据按库目录存：库被移除时顺手清掉，别留孤儿行 */
    try { DB.clearLibMeta(getDb(), gone.path); } catch (err) {}
    /* 扫描缓存也一起清掉，重新加回来时按新内容扫 */
    dropScanCache(gone.path);
    /* 库没了就别再监听它的目录 */
    syncWatchers();
    return { active: cfg.active };
  });

  /* refresh=true 只有前端「重新扫描」会传；平时读 fm.db 里的扫描缓存 */
  ipcMain.handle('fm:scan', async function (e, refresh) {
    const lib = activeLib();
    if (!lib) throw new Error('尚未选择资源库');
    if (!fs.existsSync(lib.path)) throw new Error('资源库目录不存在：' + lib.name);
    /* 封面不再扫描时自动拉取：交给用户在网页里手动编辑（上传/抓取/删除）。
       扫描结果里不再带 coversPending，界面不会去轮询不存在的后台抓取。 */
    const scan = await scanFolder(lib.path, { refresh: !!refresh });
    /* 目录结构跟着扫描结果一起下发：渲染层不用再单独取一次。
       拷贝后补字段，扫描缓存里的对象保持不变 */
    return Object.assign({}, scan, {
      dirMode: DB.libDirMode(getDb(), lib.path),
      dirGroup: DB.libDirGroup(getDb(), lib.path)
    });
  });

  /* 「目录结构」三档开关：只改元数据，不动扫描缓存。
     id 必须精确命中，找不到就返回 'flat'——别回退到当前库，否则传错 id 会悄悄改掉另一个库 */
  ipcMain.handle('fm:setLibDirMode', function (e, id, mode) {
    const lib = getConfig().libs.find(l => l.id === id);
    if (!lib) return 'flat';
    return DB.setLibDirMode(getDb(), lib.path, mode);
  });

  /* 老通道：布尔版（false=默认，true=二级目录）。新版渲染层走 fm:setLibDirMode */
  ipcMain.handle('fm:setLibDirGroup', function (e, id, on) {
    const lib = getConfig().libs.find(l => l.id === id);
    if (!lib) return false;
    return DB.setLibDirGroup(getDb(), lib.path, !!on);
  });

  /* 目录自动监听开关：只改 fm.db 的库记录并即时启停 chokidar */
  ipcMain.handle('fm:setLibWatch', function (e, id, on) {
    const lib = getConfig().libs.find(l => l.id === id);
    if (!lib) return false;
    const v = DB.setLibWatch(getDb(), id, !!on);
    if (v === null) return false;
    lib.watch = v ? 1 : 0;
    syncWatchers();
    return !!v;
  });

  /* ── 网页手动编辑封面：搜索候选 / 保存 / 删除，三者都走 .fm-covers/ ── */
  ipcMain.handle('fm:searchCover', async function (e, title, opts) {
    const lib = activeLib();
    if (!lib) return [];
    const o = (opts && typeof opts === 'object') ? opts : {};
    const limit = Math.max(1, Math.min(24, Number(o.limit) || 8));
    try {
      return await covers.searchCandidates(title, limit, { page: o.page, limit: limit, seed: o.seed, kind: o.kind, dirName: o.dirName });
    } catch (err) { return []; }
  });
  /* libId 由渲染层带上：封面写入可能跨过切库那一刻，不能按「主进程当前库」定位，
     否则会把这一库的封面写进另一个库的同名目录 */
  ipcMain.handle('fm:saveCover', async function (e, dirName, payload, libId) {
    const lib = (libId && getConfig().libs.find(l => l.id === libId)) || activeLib();
    if (!lib || !dirName) return null;
    try {
      const entry = await covers.saveCoverForDir(lib.path, dirName, payload || {});
      if (win && !win.isDestroyed()) win.webContents.send('fm:covers', { libId: lib.id, added: 1 });
      return entry;
    } catch (err) {
      /* 原因带回渲染进程：权限类错误（EACCES）只说一句「本地写入失败」没法排查 */
      const reason = (err && err.message) || '未知错误';
      console.warn('[cover] 保存失败：' + reason);
      return { error: reason };
    }
  });
  ipcMain.handle('fm:deleteCover', async function (e, dirName, libId) {
    const lib = (libId && getConfig().libs.find(l => l.id === libId)) || activeLib();
    if (!lib || !dirName) return false;
    try {
      await covers.removeCover(lib.path, dirName);
      if (win && !win.isDestroyed()) win.webContents.send('fm:covers', { libId: lib.id, added: 0 });
      return true;
    } catch (err) { return false; }
  });

  ipcMain.handle('fm:covers', function (e, libId) {
    /* 读索引同样按调用方指定的库：切库瞬间的读要落到发起时那个库 */
    const lib = (libId && getConfig().libs.find(l => l.id === libId)) || activeLib();
    if (!lib) return null;
    try {
      const raw = fs.readFileSync(path.join(lib.path, COVER_DIR, 'covers.json'), 'utf8');
      return JSON.parse(raw);
    } catch (e) { return null; }
  });

  /* 导出快照：真数据在 fm.db，这里只是把当前状态写一份 .fm-meta.json 方便排查/回滚 */
  ipcMain.handle('fm:saveMeta', async function (e, libPath, json) {
    const root = knownLibPath(libPath);
    if (!root) return false;
    const file = path.join(root, META_FILE);
    try {
      const incoming = JSON.parse(String(json || '{}')) || {};
      /* 老版本的另一端可能还在写这个文件：写前确认这期间没人动过，动过就重来（乐观并发，最多 3 次） */
      for (let attempt = 0; attempt < 3; attempt++) {
        const before = await statOrNull(file);
        let cur = null;
        try { cur = JSON.parse(await fsp.readFile(file, 'utf8')); } catch (e2) {}
        const out = mergeMeta(cur, incoming);
        const after = await statOrNull(file);
        if (stampOf(before) !== stampOf(after) && attempt < 2) continue;
        const tmp = file + '.' + process.pid + '.tmp';
        await fsp.writeFile(tmp, JSON.stringify(out));
        await fsp.rename(tmp, file);
        return true;
      }
      return false;
    } catch (err) {
      console.warn('[meta] 写入失败', err.message);
      return false;
    }
  });

  /* 旧接口：只读 .fm-meta.json（现在它是导出快照，界面不再从这儿取数据） */
  ipcMain.handle('fm:loadMeta', async function (e, libPath) {
    const root = knownLibPath(libPath);
    if (!root) return null;
    try {
      const data = JSON.parse(await fsp.readFile(path.join(root, META_FILE), 'utf8'));
      return {
        progress: data.progress || {},
        durations: data.durations || {},
        updatedAt: data.updatedAt || 0
      };
    } catch (err) { return null; }
  });

  /* ── 库元数据（分类 / 专辑整理 / 进度 / 时长）──
     住 SQLite，和网页端、手机端共用同一份；按库目录共享，不区分用户。
     升级后第一次读某个库时，把 .fm-meta.json 里的旧数据搬进库（每库一次，失败不影响读） */
  ipcMain.handle('fm:meta', function (e, libId) {
    const cfg = getConfig();
    const id = libId || cfg.active;
    const lib = id ? cfg.libs.find(l => l.id === id) : null;
    if (!lib) return null;
    try { DB.migrateLegacyMeta(getDb(), lib.path, lib.path); } catch (err) { console.warn('[meta] 迁移失败', err.message); }
    /* 桌面是单用户：收听类数据（进度 / 队列 / 偏好）挂在固定 admin 账号下，
       和 favs 用的是同一个 uid，换设备搬到服务端也认得出是同一个人 */
    return DB.metaSnapshot(getDb(), lib.path, adminUid());
  });
  ipcMain.handle('fm:metaPatch', function (e, libId, patch) {
    const cfg = getConfig();
    const id = libId || cfg.active;
    const lib = id ? cfg.libs.find(l => l.id === id) : null;
    if (!lib) return null;
    try { return DB.metaApply(getDb(), lib.path, patch || {}, adminUid()); }
    catch (err) { console.warn('[meta] 写入失败', err.message); return null; }
  });

  /* 收藏：跟用户绑定，落 SQLite（桌面端固定 admin 用户） */
  ipcMain.handle('fm:favs', function (e, libId) {
    const cfg = getConfig();
    const id = libId || cfg.active;
    if (!id) return [];
    return DB.listFavs(getDb(), adminUid(), id);
  });
  ipcMain.handle('fm:setFav', function (e, libId, albumId, on) {
    const id = libId || (activeLib() && activeLib().id);
    if (!id || !albumId) return false;
    return DB.setFav(getDb(), adminUid(), id, albumId, !!on);
  });
  ipcMain.handle('fm:favTracks', function (e, libId) {
    const cfg = getConfig();
    const id = libId || cfg.active;
    if (!id) return [];
    return DB.listFavTracks(getDb(), adminUid(), id);
  });
  ipcMain.handle('fm:setFavTrack', function (e, libId, trackId, on) {
    const id = libId || (activeLib() && activeLib().id);
    if (!id || !trackId) return false;
    return DB.setFavTrack(getDb(), adminUid(), id, trackId, !!on);
  });

  /* ── 收听时长统计：桌面端单用户挂在固定 admin 账号下（服务端由会话决定 uid） ── */
  ipcMain.handle('fm:listenAdd', function (e, day, deltaSecs, hour, catId) {
    try { DB.listenStatsAdd(getDb(), adminUid(), String(day || ''), Number(deltaSecs) || 0, Number(hour) || 0, catId); return { ok: true }; }
    catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
  });
  ipcMain.handle('fm:listenQuery', function (e, fromDay, toDay) {
    try { return { ok: true, rows: DB.listenStatsQuery(getDb(), adminUid(), String(fromDay || ''), String(toDay || '')) }; }
    catch (err) { return { ok: false, rows: [] }; }
  });
  /* 专辑 Top5 榜：口径与服务端 /api/listen/album/* 一致，libId 缺省用当前库 */
  ipcMain.handle('fm:listenAlbumAdd', function (e, items) {
    try {
      const cfg = getConfig();
      const byId = {};
      (cfg.libs || []).forEach(function (l) { byId[l.id] = l.path; });
      /* 库 id 能反查就换成当前路径：客户端缓存里可能是搬目录之前的旧 root */
      const fixed = (Array.isArray(items) ? items : []).map(function (it) {
        if (!it || typeof it !== 'object') return it;
        const p = byId[String(it.libId || '')];
        return p ? Object.assign({}, it, { libRoot: p }) : it;
      });
      return { ok: true, count: DB.albumListenAdd(getDb(), adminUid(), fixed) };
    } catch (err) { return { ok: false, count: 0, error: String((err && err.message) || err) }; }
  });
  ipcMain.handle('fm:listenAlbumTop', function (e, libId, limit) {
    try {
      const cfg = getConfig();
      /* null = 全库（前端「全库」标签显式传 null），只有没传（undefined）才回落到当前库：
         否则桌面端的「全库」会被当成当前库，和服务端 /api/listen/album/top 口径不一致 */
      const id = libId === undefined ? cfg.active : libId;
      const lib = id ? (cfg.libs || []).find(function (l) { return l.id === id; }) : null;
      /* 传了库就用这个库的目录过滤，没传就是全库合并 */
      const rows = DB.albumListenTop(getDb(), adminUid(), lib ? lib.path : '', limit);
      /* 补 libId：统计页的跨库条目要靠它读别的库的封面索引 */
      const byRoot = new Map();
      (cfg.libs || []).forEach(function (l) {
        const key = DB.libRootKey(l.path);
        if (key && !byRoot.has(key)) byRoot.set(key, l.id);
      });
      rows.forEach(function (r) { r.libId = byRoot.get(String(r.libRoot || '')) || ''; });
      return { ok: true, rows: rows };
    } catch (err) { return { ok: false, rows: [] }; }
  });

  /* ── 转码：Chromium 认不全的 flv 先重封装成 mp4 再播（ape / wv / wma 前端直接提示不支持） ──
     返回 { url, ext, cached } 或 { error, message }。前端拿到 url 直接当媒体源用；
     进度通过 'fm:tc' 推给页面（同一时间只会有一个任务在转，串行限流在 transcode.js 里）。 */
  /* 页面切走时按 id 取消：光让页面「不等了」没用，主进程得把排队中/正在转的任务停掉，
     否则连点几集就会在后台排一长串没人要的转码，CPU 一直烧着 */
  const tcCancels = new Map();   // id -> AbortController
  ipcMain.on('fm:tcCancel', function (e, id) {
    const c = tcCancels.get(String(id || ''));
    if (c) { try { c.abort(); } catch (err) {} }
  });

  ipcMain.handle('fm:prepare', async function (e, rel, id) {
    const name = String(rel || '');
    const key = String(id || '');
    const ctrl = new AbortController();
    if (key) tcCancels.set(key, ctrl);
    try {
      const file = insideRoot(name);
      const stat = await fsp.stat(file);
      if (!stat.isFile()) throw new Error('文件不存在');
      const r = await TC.prepare({
        file: file,
        rel: name,
        stat: stat,
        cacheDir: tcDir(),
        signal: ctrl.signal,
        onProgress: function (pct) {
          if (win && !win.isDestroyed()) win.webContents.send('fm:tc', { rel: name, pct: pct });
        }
      });
      return { url: 'fm://app/' + TC_PREFIX + '/' + path.basename(r.file), ext: r.ext, cached: r.cached };
    } catch (err) {
      /* 取消是正常路径（用户切集了），不刷告警 */
      if (err && err.code === 'aborted') return { error: 'aborted' };
      console.warn('[tc] 准备失败 ' + name + '：' + (err && err.message));
      return { error: (err && err.code) || 'ffmpeg-failed', message: (err && err.message) || '转换失败' };
    } finally {
      if (key) tcCancels.delete(key);
    }
  });

  /* 时长探测：只读文件头（ffmpeg -i），不触发转码。转码格式的曲目靠它拿时长 */
  ipcMain.handle('fm:probeDur', async function (e, rel) {
    try {
      return await TC.probeDuration(insideRoot(String(rel || '')));
    } catch (err) { return 0; }
  });

  /* 在文件管理器里定位某一集 */
  ipcMain.handle('fm:reveal', function (e, rel) {
    try { shell.showItemInFolder(insideRoot(String(rel))); } catch (err) {}
  });

  /* 在系统文件管理器里打开某个资源库的目录（方便往里丢新书） */
  ipcMain.handle('fm:openLib', function (e, id) {
    const cfg = getConfig();
    const lib = cfg.libs.find(l => l.id === id);
    if (!lib) return false;
    shell.openPath(lib.path);
    return true;
  });

  /* 云听元数据代理：主进程代签名请求（网页端走 tools/serve.js 的 /api/yt/*） */
  ipcMain.handle('fm:yt', async function (e, name, params) {
    try {
      return { ok: true, data: await YT.ytGet(String(name), params || {}) };
    } catch (err) {
      return { ok: false, error: (err && err.message) || '云听接口失败' };
    }
  });

  /* 下载文件名清洗：去掉 Windows 非法字符 / 控制字符 / 结尾点与空格，避开保留设备名 */
  function safeFileBase(raw, fallback) {
    let s = String(raw == null ? '' : raw)
      .replace(/[\x00-\x1f<>:"/\\|?*]+/g, '_')
      .replace(/[. ]+$/g, '')
      .trim();
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(s)) s = '_' + s;
    s = s.slice(0, 80).replace(/[. ]+$/g, '');
    return s || fallback;
  }

  /* 在线曲目下载到本机「下载/星海FM」目录：取直链 → 流式写文件，同名自动加序号 */
  async function onlineDownload(store, P) {
    const id = String(P.id || '').trim();
    if (!id) throw new Error('缺少歌曲 id');
    const level = String(P.level || '');
    const r = await NETEASE.songUrl(store, id, level);
    if (!r || !r.url) throw new Error((r && r.message) || '这首歌暂无可用音源');
    /* 非会员/无版权时拿到的只是 30 秒试听片段，别当整首保存 */
    if (r.trial) throw new Error('这首歌仅提供试听片段，暂不支持下载');
    const resp = await fetch(r.url, { signal: AbortSignal.timeout(120000) });
    if (!resp.ok || !resp.body) throw new Error('音源下载失败（HTTP ' + resp.status + '）');
    const m = /\.(mp3|flac|m4a|aac|ogg)(?:\?|$)/i.exec(r.url);
    const ext = m ? m[1].toLowerCase() : (level === 'lossless' ? 'flac' : 'mp3');
    const base = [String(P.artist || '').trim(), String(P.name || '').trim()].filter(Boolean).join(' - ') || ('在线歌曲-' + id);
    const safe = safeFileBase(base, '在线歌曲-' + id);
    const dir = path.join(app.getPath('downloads'), '星海FM');
    await fsp.mkdir(dir, { recursive: true });
    /* 用 wx 独占创建占住文件名，避免两个同名下载并发互相覆盖 */
    let file = '';
    let fh = null;
    for (let n = 0; n < 100 && !fh; n++) {
      const cand = path.join(dir, safe + (n ? ' (' + n + ')' : '') + '.' + ext);
      try {
        fh = await fsp.open(cand, 'wx');
        file = cand;
      } catch (e) {
        if (!e || e.code !== 'EEXIST') throw e;
      }
    }
    if (!fh) throw new Error('同名文件过多，无法保存');
    try {
      await pipeline(Readable.fromWeb(resp.body), fh.createWriteStream());
    } catch (e) {
      try { await fh.close(); } catch (e2) {}
      try { await fsp.unlink(file); } catch (e3) {}
      throw e;
    }
    const st = await fsp.stat(file).catch(function () { return null; });
    if (!st || !st.size) {
      try { await fsp.unlink(file); } catch (e) {}
      throw new Error('音源文件为空');
    }
    return { filePath: file, name: path.basename(file), level: String(r.level || level || '') };
  }

  /* 在线音乐（网易云）：桌面本地模式走主进程（网页/远程走 tools/serve.js 的 /api/online/*）。
     桌面端固定 admin 用户，扫码登录的 Cookie 存本机 fm.db，桌面与本地服务共用。 */
  ipcMain.handle('fm:online', async function (e, name, params) {
    const store = {
      get: function (k, d) { try { return DB.getSetting(getDb(), k, d); } catch (err) { return d; } },
      set: function (k, v) { try { DB.setSetting(getDb(), k, v); } catch (err) {} }
    };
    const P = params || {};
    try {
      let data;
      switch (String(name)) {
        case 'status': data = await NETEASE.status(store); break;
        case 'home': data = await NETEASE.home(store, { skipCache: !!P.refresh }); break;
        case 'rankings': data = await NETEASE.rankings(store, { skipCache: !!P.refresh }); break;
        case 'daily': data = await NETEASE.daily(store, { skipCache: !!P.refresh }); break;
        case 'heart': data = await NETEASE.heart(store, { skipCache: !!P.refresh }); break;
        case 'newsongs': data = await NETEASE.newsongs(store, { skipCache: !!P.refresh, limit: Number(P.limit) || 50 }); break;
        case 'simi': data = await NETEASE.simi(store, String(P.id || ''), Number(P.limit) || 8); break;
        case 'playlists': data = await NETEASE.playlists(store, Number(P.limit) || 30); break;
        case 'square': data = await NETEASE.playlistSquare(store, { skipCache: !!P.refresh }); break;
        case 'squareCategory': data = await NETEASE.squareCategory(store, {
          cat: P.cat, kind: P.kind, limit: Number(P.limit) || 30, offset: Number(P.offset) || 0
        }, { skipCache: !!P.refresh }); break;
        case 'search': data = await NETEASE.search(store, String(P.q || P.kw || ''), Number(P.page) || 1, Number(P.limit) || 50, { type: String(P.type || 'song') }); break;
        case 'suggest': data = await NETEASE.suggest(store, String(P.q || ''), { limit: Number(P.limit) || 6 }); break;
        case 'artistSongs': data = await NETEASE.artistSongs(store, String(P.id || ''), Number(P.limit) || 5, { skipCache: !!P.refresh }); break;
        case 'artistList': data = await NETEASE.artistList(store, { area: P.area, type: P.type, initial: P.initial, limit: P.limit, offset: P.offset, skipCache: !!P.refresh }); break;
        case 'artistAlbums': data = await NETEASE.artistAlbums(store, String(P.id || ''), { limit: P.limit, offset: P.offset, skipCache: !!P.refresh }); break;
        case 'artistFollows': data = await NETEASE.artistFollows(store, { skipCache: !!P.refresh }); break;
        case 'artistFollow': data = await NETEASE.setArtistFollow(store, String(P.id || ''), Number(P.follow) === 1); break;
        case 'albumTracks': data = await NETEASE.albumTracks(store, String(P.id || '')); break;
        case 'download': data = await onlineDownload(store, P); break;


        case 'playlist': data = await NETEASE.playlist(store, String(P.id || '')); break;
        case 'url': data = await NETEASE.songUrl(store, String(P.id || ''), String(P.level || '')); break;
        case 'lyric': data = await NETEASE.lyric(store, String(P.id || '')); break;
        case 'qr': data = await NETEASE.qrCreate(store); break;
        case 'qrCheck': data = await NETEASE.qrCheck(store, String(P.key || '')); break;
        case 'logout': await NETEASE.logout(store); data = { loggedIn: false }; break;
        default: return { ok: false, error: '未知的在线音乐接口：' + name, status: 404 };
      }
      return { ok: true, data: data };
    } catch (err) {
      return { ok: false, error: (err && err.message) || '网易云接口失败', status: (err && err.status) || 502 };
    }
  });

  /* 喜马拉雅有声书章节下载到本机「下载/星海FM」：现取签名直链 → 流式写文件，同名自动加序号 */
  async function xmlyDownload(store, P, opts) {
    const trackId = String(P.trackId != null ? P.trackId : P.id || '').trim();
    if (!/^[1-9][0-9]{0,18}$/.test(trackId)) throw new Error('缺少声音 id');
    const quality = String(P.quality || 'auto');
    const r = await XMLY.resolveStreamUrl(store, { trackId: trackId, quality: quality }, opts);
    const tr = (r && r.track) || {};
    const resp = await fetch(r.url, { signal: AbortSignal.timeout(120000), headers: { 'User-Agent': 'ting_3.4.10.3(Android,30)' } });
    if (!resp.ok || !resp.body) throw new Error('音频下载失败（HTTP ' + resp.status + '）');
    const m = /\.(m4a|mp3|aac|flac)(?:\?|$)/i.exec(r.url);
    const ext = m ? m[1].toLowerCase() : (/^m4a/.test(r.quality) ? 'm4a' : 'mp3');
    const base = [String(P.artist || tr.artist || '').trim(), String(P.name || tr.title || '').trim()]
      .filter(Boolean).join(' - ') || ('喜马拉雅-' + trackId);
    const safe = safeFileBase(base, '喜马拉雅-' + trackId);
    const dir = path.join(app.getPath('downloads'), '星海FM');
    await fsp.mkdir(dir, { recursive: true });
    let file = '';
    let fh = null;
    for (let n = 0; n < 100 && !fh; n++) {
      const cand = path.join(dir, safe + (n ? ' (' + n + ')' : '') + '.' + ext);
      try {
        fh = await fsp.open(cand, 'wx');
        file = cand;
      } catch (e) {
        if (!e || e.code !== 'EEXIST') throw e;
      }
    }
    if (!fh) throw new Error('同名文件过多，无法保存');
    try {
      await pipeline(Readable.fromWeb(resp.body), fh.createWriteStream());
    } catch (e) {
      try { await fh.close(); } catch (e2) {}
      try { await fsp.unlink(file); } catch (e3) {}
      throw e;
    }
    const st = await fsp.stat(file).catch(function () { return null; });
    if (!st || !st.size) {
      try { await fsp.unlink(file); } catch (e) {}
      throw new Error('音频文件为空');
    }
    return { filePath: file, name: path.basename(file), quality: r.quality || quality };
  }

  /* 喜马拉雅有声书：桌面本地模式走主进程（网页/远程走 tools/serve.js 的 /api/xmly/*）。
     管理员登录一次，站点共享账号；凭据加密存本机 fm.db。 */
  ipcMain.handle('fm:xmly', async function (e, name, params) {
    const db = getDb();
    const store = {
      get: function (k, d) { try { return DB.getSetting(db, k, d); } catch (err) { return d; } },
      set: function (k, v) { try { DB.setSetting(db, k, v); } catch (err) {} }
    };
    const P = params || {};
    const ropts = { secret: DB.secret(db), skipCache: !!P.refresh };
    const nm = String(name);
    try {
      if (nm === 'sources') {
        return { ok: true, data: { xmly: XMLY.enabledOf(store), yting: YTING.enabledOf(store) } };
      }
      if (nm === 'setSources') {
        const patch = {};
        if (Object.prototype.hasOwnProperty.call(P, 'xmly')) {
          if (typeof P.xmly !== 'boolean') return { ok: false, error: 'xmly 必须为布尔值', status: 400 };
          patch.xmly = P.xmly;
        }
        if (Object.prototype.hasOwnProperty.call(P, 'yting')) {
          if (typeof P.yting !== 'boolean') return { ok: false, error: 'yting 必须为布尔值', status: 400 };
          patch.yting = P.yting;
        }
        if (!Object.keys(patch).length) return { ok: false, error: '缺少要修改的来源开关', status: 400 };
        if ('xmly' in patch) store.set(XMLY.KEY_ENABLED, patch.xmly ? '1' : '0');
        if ('yting' in patch) store.set(YTING.KEY_ENABLED, patch.yting ? '1' : '0');
        return { ok: true, data: { xmly: XMLY.enabledOf(store), yting: YTING.enabledOf(store) } };
      }
      if (nm !== 'status' && !XMLY.enabledOf(store)) return { ok: false, error: '喜马拉雅内容已关闭', status: 403, code: 'disabled' };
      let data;
      switch (nm) {
        case 'status': data = XMLY.status(store, ropts); break;
        case 'loginConfig': data = XMLY.loginConfig(); break;
        case 'loginSms': data = await XMLY.loginSms(store, { mobile: P.mobile, captcha: P.captcha }, ropts); break;
        case 'loginVerify': data = await XMLY.loginVerify(store, { challengeId: P.challengeId, code: P.code }, ropts); break;
        case 'importCred': data = await XMLY.importCred(store, { credential: P.credential, deviceId: P.deviceId }, ropts); break;
        case 'logout': data = await XMLY.logout(store, ropts); break;
        case 'quota': data = await XMLY.quota(store, ropts); break;
        case 'claim': data = await XMLY.claim(store, ropts); break;
        case 'home': data = await XMLY.home(store, Object.assign({}, ropts, P.pageId ? { pageId: Number(P.pageId) } : null, P.tabId ? { tabId: Number(P.tabId) } : null)); break;
        case 'categories': data = await XMLY.categories(store, ropts); break;
        case 'catalogue': data = await XMLY.catalogue(store, { groupId: P.groupId, metaId: P.metaId, categoryId: P.categoryId, sort: P.sort, page: P.page, pageSize: P.pageSize }, ropts); break;
        case 'ranking': data = await XMLY.ranking(store, { categoryId: P.categoryId, rankingId: P.rankingId }, ropts); break;
        case 'search': data = await XMLY.search(store, { q: P.q || P.kw, kind: P.kind || P.type, page: P.page, pageSize: P.pageSize }, ropts); break;
        case 'hotwords': data = await XMLY.hotwords(store, ropts); break;
        case 'album': data = await XMLY.album(store, { albumId: P.albumId }, ropts); break;
        case 'albumTracks': data = await XMLY.albumTracks(store, { albumId: P.albumId, page: P.page, pageSize: P.pageSize, asc: P.asc }, ropts); break;
        case 'albumComments': data = await XMLY.albumComments(store, { albumId: P.albumId, page: P.page, pageSize: P.pageSize }, ropts); break;
        case 'track': data = await XMLY.track(store, { trackId: P.trackId || P.id }, ropts); break;
        case 'url': data = await XMLY.url(store, { trackId: P.trackId || P.id, quality: P.quality }, ropts); break;
        case 'downloadInfo': data = await XMLY.downloadInfo(store, { trackId: P.trackId || P.id, quality: P.quality }, ropts); break;
        case 'related': data = await XMLY.related(store, { albumId: P.albumId }, ropts); break;
        case 'profile': data = await XMLY.profile(store, ropts); break;
        case 'subscriptions': data = await XMLY.subscriptions(store, { page: P.page, pageSize: P.pageSize }, ropts); break;
        case 'anchorProfile': data = await XMLY.anchorProfile(store, { uid: P.uid || P.id }, ropts); break;
        case 'anchorAlbums': data = await XMLY.anchorAlbums(store, { uid: P.uid || P.id, page: P.page, pageSize: P.pageSize, order: P.order }, ropts); break;
        case 'anchorTracks': data = await XMLY.anchorTracks(store, { uid: P.uid || P.id, page: P.page, pageSize: P.pageSize, order: P.order }, ropts); break;
        case 'anchorFollowState': data = await XMLY.anchorFollowState(store, { uid: P.uid || P.id }, ropts); break;
        case 'anchorFollow': data = await XMLY.anchorFollow(store, { uid: P.uid || P.id, on: P.on }, ropts); break;
        case 'updates': data = await XMLY.updates(store, { limit: P.limit }, ropts); break;
        case 'subscribe': data = await XMLY.subscribe(store, { albumId: P.albumId, on: P.on }, ropts); break;
        case 'likes': data = await XMLY.likes(store, { page: P.page, pageSize: P.pageSize }, ropts); break;
        case 'like': data = await XMLY.like(store, { trackId: P.trackId, albumId: P.albumId, on: P.on }, ropts); break;
        case 'history': data = await XMLY.history(store, { page: P.page, pageSize: P.pageSize }, ropts); break;
        case 'historySync': data = await XMLY.historySync(store, P, ropts); break;
        case 'progressGet': data = { items: DB.userProgressMap(db, adminUid(), DB.libRootKey('xmly')) }; break;
        case 'progressPut': {
          const patch = {};
          const rec = P || {};
          if (rec.items && typeof rec.items === 'object') {
            Object.keys(rec.items).slice(0, 200).forEach(function (id) {
              const b = rec.items[id];
              if (b && typeof b === 'object' && /^xmly:[0-9]+$/.test(id)) {
                patch[id] = { p: Number(b.p) || 0, d: Number(b.d) || 0, done: !!b.done, t: Number(b.t) || Date.now() };
              }
            });
          } else if (rec.id) {
            const tid = String(rec.id);
            if (!/^xmly:[0-9]+$/.test(tid)) return { ok: false, error: '声音 id 不合法', status: 400 };
            patch[tid] = { p: Number(rec.p) || 0, d: Number(rec.d) || 0, done: !!rec.done, t: Number(rec.t) || Date.now() };
          }
          data = { ok: true, count: Object.keys(patch).length ? DB.userProgressWrite(db, adminUid(), DB.libRootKey('xmly'), patch) : 0 };
          break;
        }
        case 'download': data = await xmlyDownload(store, P, ropts); break;
        default: return { ok: false, error: '未知的喜马拉雅接口：' + name, status: 404 };
      }
      return { ok: true, data: data };
    } catch (err) {
      return { ok: false, error: (err && err.message) || '喜马拉雅接口失败', status: (err && err.status) || 502, code: (err && err.code) || '' };
    }
  });

  /* 在线视频（MyDouyin sidecar + BFF）：桌面本地走主进程（网页/远程走 tools/serve.js 的 /api/video/*）。
     默认关闭（online:video:enabled=1 才开）；sidecar 地址 / 口令 / 平台登录态只留在主进程。 */
  ipcMain.handle('fm:video', async function (e, name, params) {
    const db = getDb();
    const store = {
      get: function (k, d) { try { return DB.getSetting(db, k, d); } catch (err) { return d; } },
      set: function (k, v) { try { DB.setSetting(db, k, v); } catch (err) {} }
    };
    const dbFile = process.env.FM_DATA_FILE ? path.resolve(process.env.FM_DATA_FILE) : path.join(app.getPath('userData'), 'fm.db');
    const opts = {
      root: ROOT,
      dataDir: process.env.FM_VIDEO_DIR || path.join(path.dirname(dbFile), 'video'),
      store: store,
      log: function (m) { console.log(m); }
    };
    try {
      return { ok: true, data: await VIDEO.call(String(name), params || {}, opts) };
    } catch (err) {
      return { ok: false, error: (err && err.message) || '在线视频接口失败', status: (err && err.status) || 502, code: (err && err.code) || '' };
    }
  });

  /* 云听点播专辑 / 有声书：桌面本地走主进程（网页/远程走 tools/serve.js 的 /api/yting/*）。
     只读、匿名可用；开关 online:yting:enabled 默认开启（设置 → 有声书来源可关），status 可读，其余禁用。 */
  /* 外部链接（云听官方 App 入口等）：只放行 radio.cn 的 https 链接，其余一律拒绝 */
  ipcMain.handle('fm:openExternal', async function (e, url) {
    const u = String(url || '').trim();
    if (!/^https:\/\/([a-z0-9-]+\.)*radio\.cn(\/|$)/i.test(u)) return { ok: false, error: '只允许打开云听官方链接' };
    try { await shell.openExternal(u); return { ok: true }; } catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
  });
  ipcMain.handle('fm:yting', async function (e, name, params) {
    const db = getDb();
    const store = {
      get: function (k, d) { try { return DB.getSetting(db, k, d); } catch (err) { return d; } },
      set: function (k, v) { try { DB.setSetting(db, k, v); } catch (err) {} }
    };
    const P = params || {};
    const ropts = { skipCache: !!P.refresh };
    try {
      if (String(name) === 'status') {
        const ys = YTING.status(store, ropts);
        const adm = (function () { try { const u = DB.getUser(db, adminUid()); return !!(u && u.role === 'admin'); } catch (err) { return false; } })();
        const pub = { enabled: ys.enabled, source: ys.source, gateway: ys.gateway, legacy: ys.legacy, featuredCount: ys.featuredCount };
        if (adm) { pub.counters = ys.counters; pub.cooldowns = ys.cooldowns; pub.cacheSize = ys.cacheSize; }
        return { ok: true, data: pub };
      }
      if (!YTING.enabledOf(store)) return { ok: false, error: '云听内容已关闭', status: 403, code: 'disabled' };
      let data;
      switch (String(name)) {
        case 'featured': data = await YTING.featured(store, ropts); break;
        case 'channels': data = await YTING.channels(store, ropts); break;
        case 'layout': data = await YTING.layout(store, { menuId: P.menuId, pageNo: P.pageNo }, ropts); break;
        case 'series': data = await YTING.series(store, { seriesId: P.seriesId || P.id }, ropts); break;
        case 'seriesSubjects': data = await YTING.seriesSubjects(store, { seriesId: P.seriesId || P.id }, ropts); break;
        case 'seriesItems': data = await YTING.seriesItems(store, { seriesId: P.seriesId || P.id, page: P.page, firstSubjectId: P.firstSubjectId }, ropts); break;
        case 'album': data = await YTING.album(store, { albumId: P.albumId }, ropts); break;
        case 'albumTracks': data = await YTING.albumTracks(store, { albumId: P.albumId, page: P.page, pageSize: P.pageSize, asc: P.asc }, ropts); break;
        case 'track': data = await YTING.track(store, { trackId: P.trackId || P.id }, ropts); break;
        case 'url':
        case 'resolve': data = await YTING.url(store, { trackId: P.trackId || P.id, quality: P.quality }, ropts); break;
        case 'search': data = await YTING.searchAlbums(store, { q: P.q || P.kw }, ropts); break;
        case 'resolveAlbum': data = await YTING.resolveAlbum(store, { input: P.input || P.q }, ropts); break;
        case 'probe': data = await YTING.probe(store, ropts); break;
        case 'progressGet': data = { items: DB.userProgressMap(db, adminUid(), DB.libRootKey('yting')) }; break;
        case 'progressPut': {
          const patch = {};
          const rec = P || {};
          const progRe = /^yting:[0-9]+$/;
          if (rec.items && typeof rec.items === 'object') {
            Object.keys(rec.items).slice(0, 200).forEach(function (id) {
              const b = rec.items[id];
              if (b && typeof b === 'object' && progRe.test(id)) {
                patch[id] = { p: Number(b.p) || 0, d: Number(b.d) || 0, done: !!b.done, t: Number(b.t) || Date.now() };
              }
            });
          } else if (rec.id) {
            const tid = String(rec.id);
            if (!progRe.test(tid)) return { ok: false, error: '声音 id 不合法', status: 400 };
            const p2 = Number(rec.p);
            if (!isFinite(p2) || p2 < 0) return { ok: false, error: '进度数值不合法', status: 400 };
            patch[tid] = { p: p2, d: Number(rec.d) || 0, done: !!rec.done, t: Number(rec.t) || Date.now() };
          }
          data = { ok: true, count: Object.keys(patch).length ? DB.userProgressWrite(db, adminUid(), DB.libRootKey('yting'), patch) : 0 };
          break;
        }
        default: return { ok: false, error: '未知的云听接口：' + name, status: 404 };
      }
      return { ok: true, data: data };
    } catch (err) {
      return { ok: false, error: (err && err.message) || '云听接口失败', status: (err && err.status) || 502, code: (err && err.code) || '' };
    }
  });

  /* 所在省份：桌面端按本机出口 IP 定位（网页端走 /api/geo/province） */
  ipcMain.handle('fm:geo', async function () {
    try {
      const at = await GEO.locateProvince('');
      const prov = at.ok ? { code: at.code, name: at.name } : GEO.DEFAULT_PROVINCE;
      return {
        ok: true,
        data: {
          code: prov.code,
          name: prov.name,
          city: at.city || '',
          located: !!at.ok,
          /* 桌面端按本机出口 IP 定位，位置就是这台机器所在的位置，可信 */
          tunneled: false,
          error: at.ok ? '' : (at.error || '')
        }
      };
    } catch (err) {
      return {
        ok: true,
        data: {
          code: GEO.DEFAULT_PROVINCE.code,
          name: GEO.DEFAULT_PROVINCE.name,
          city: '', located: false, tunneled: false, error: (err && err.message) || '定位失败'
        }
      };
    }
  });
}

/* ── 菜单 ──
   Windows 上不需要菜单栏；macOS 得留一个，否则 Cmd+Q / Cmd+W / 复制粘贴都没了 */
function setupMenu() {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' }
  ]));
}

/* ── 窗口 ── */
function createWindow() {
  win = new BrowserWindow({
    width: 1340,
    height: 880,
    minWidth: 980,
    minHeight: 640,
    show: false,
    backgroundColor: '#05070e',
    title: '星海 FM',
    autoHideMenuBar: true,
    icon: path.join(ROOT, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(ROOT, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false
    }
  });

  win.loadURL('fm://app/index.html');
  /* 不等 ready-to-show：立刻把纯色窗口亮出来，页面首帧（启动画面）一到就盖在上面。
     打包后 Chromium 起窗要 1-2 秒，空等这段时间屏幕上什么都没有。 */
  win.show();

  win.webContents.setWindowOpenHandler(function () { return { action: 'deny' }; });
  win.webContents.on('will-navigate', function (e, url) {
    if (!url.startsWith('fm://app/')) e.preventDefault();
  });

  if (process.env.FM_DEV) win.webContents.openDevTools({ mode: 'detach' });
  win.on('closed', function () { win = null; });
}

/* ── 生命周期 ── */
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', function () {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });

  app.whenReady().then(function () {
    nativeTheme.themeSource = 'dark';
    /* 必须在 createWindow 之前算好：preload 会在窗口创建时同步读它 */
    gpuAccel = resolveFx();
    logGpuInfo();
    setupMenu();
    registerProtocol();
    installXmStreamHeaders(session.defaultSession);
    bindIpc();
    getConfig();          // 老的 { root } 配置在这里就地升级
    syncWatchers();       // 给已开启自动监听的库挂上 chokidar
    /* serve.js 可能也在跑并改过 watch：60 秒对一次账，顺带兜住漏掉的库增删 */
    watchTick = setInterval(syncWatchers, 60000);
    if (watchTick.unref) watchTick.unref();
    createWindow();
    /* 转码依赖系统 ffmpeg：启动时把结果打在控制台，找不到时至少留下排查线索
       （macOS 从 Finder 启动的 app，PATH 往往只有 /usr/bin:/bin） */
    if (!TC.findFfmpeg()) {
      console.warn('[tc] 未找到 ffmpeg：flv 将无法播放');
      console.warn('     安装：macOS「brew install ffmpeg」，或启动前设置 FM_FFMPEG 指向它');
      console.warn(TC.explain());
    }
    /* 转码缓存清理放到启动稳定之后：翻目录不该跟首屏抢 IO */
    setTimeout(function () {
      TC.sweep(tcDir(), TC.DEFAULT_MAX).catch(function () {});
    }, 8000);
    /* 云听目录/榜单后台预热：重启后首次打开电台列表不用现等聚合 */
    setTimeout(function () {
      try { YT.warmup().catch(function () {}); } catch (e) {}
    }, 1500);

    app.on('activate', function () {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', function () {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('will-quit', function () {
    if (watchTick) { clearInterval(watchTick); watchTick = 0; }
    try { VIDEO.stop(); } catch (e) {}
    try { libWatcher.stopAll(); } catch (e) {}
  });
}
