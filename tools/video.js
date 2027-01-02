/* ── tools/video.js · 在线视频（MyDouyin sidecar + BFF）───────────────
 *
 * 形态：把 MyDouyin 的 mydouyin-web（纯 Go 网关，内嵌核心 API 与媒体代理）
 * 作为独立子进程（sidecar）跑在 127.0.0.1:<随机端口>，本模块负责：
 *   1. 找二进制、起停、探活、登录拿会话 Cookie（口令/Token 只留在本进程）；
 *   2. 把前端的 /api/video/<name> 映射到 sidecar 的 /api/v1/*；
 *   3. 媒体流与封面走一次性票据 / 路径白名单代理，不把 sidecar 地址与 Cookie 透给前端。
 *
 * 开关：online:video:enabled 默认关（'1' 才开）；online:video:modes 可选白名单。
 * 桌面本地（Electron IPC）与网页 / 安卓（serve.js 路由）共用这一份实现。 */
'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { Readable } = require('node:stream');

const KEY_ENABLED = 'online:video:enabled';
const KEY_MODES = 'online:video:modes';
const KEY_PROXY = 'online:video:proxy';

/* P1 白名单：无登录即可跑通、且实测可用的模式（bili / hongguo / live）。
   douyin、youtube、renren、tvbox 等随后按需放开；插件市场与 T3 引擎不在此列表。 */
const MODE_META = {
  bili:    { label: 'B 站',    desc: '热门 / 番剧 / 直播 / 搜索' },
  hongguo: { label: '红果短剧', desc: '短剧 / 漫剧，免登录' },
  live:    { label: '聚合直播', desc: '虎牙 / 斗鱼 / B 站 / 抖音' }
};
const KNOWN_MODES = Object.keys(MODE_META);
const DEFAULT_MODES = ['bili', 'hongguo', 'live'];
const MAX_TICKETS = 4000;
const TICKET_TTL = 6 * 3600 * 1000;
const MAX_SESSIONS = 500;
const SESSION_TTL = 6 * 3600 * 1000;
const HEALTH_TIMEOUT = 20000;
const LOGIN_TIMEOUT = 8000;
const UPSTREAM_TIMEOUT = 20000;
const PLAY_TIMEOUT = 45000;

/* ── 开关与配置（store 由调用方注入：fm.db settings 的 get/set） ── */
function enabledOf(store) {
  try { return !!(store && String(store.get(KEY_ENABLED, '0')) === '1'); } catch (e) { return false; }
}
function modesOf(store) {
  let raw = '';
  try { raw = String((store && store.get(KEY_MODES, '')) || ''); } catch (e) { raw = ''; }
  if (!raw) return DEFAULT_MODES.slice();
  let arr;
  try { arr = JSON.parse(raw); } catch (e) { arr = null; }
  if (!Array.isArray(arr)) return DEFAULT_MODES.slice();
  const out = arr.filter(function (m) { return KNOWN_MODES.indexOf(m) >= 0; });
  return out.length ? out : DEFAULT_MODES.slice();
}

/* 海外平台代理（TikTok / YouTube 等）：存 online:video:proxy，注入 MYDOUYIN_PROXY。
   sidecar 内部自带「国内直连、海外走代理」隔离，国内模式不受影响。 */
const PROXY_RE = /^(https?|socks5):\/\/\S+$/i;
function proxyOf(store) {
  let raw = '';
  try { raw = String((store && store.get(KEY_PROXY, '')) || '').trim(); } catch (e) { raw = ''; }
  return raw && raw.length <= 500 && PROXY_RE.test(raw) ? raw : '';
}

/* ── sidecar 进程状态（单进程内单例） ── */
const S = {
  proc: null,
  port: 0,
  base: '',
  password: '',
  cookie: '',
  root: '',
  dataDir: '',
  version: '',
  starting: null,
  stderrTail: ''
};

function resetState() {
  const dataDir = S.dataDir;
  if (S.proc) {
    const p = S.proc;
    S.proc = null;
    try { p.removeAllListeners('exit'); } catch (e) {}
    try { p.kill(); } catch (e) {}
  }
  removePidFile(dataDir);
  S.port = 0; S.base = ''; S.password = ''; S.cookie = ''; S.version = ''; S.starting = null;
}

/* ── 遗留 sidecar 回收 ──
 * 桌面主进程崩溃 / 被强杀时 will-quit 与 SIGINT 都不会跑，上一轮的 mydouyin-web 可能还活着。
 * 启动前按 sidecar.json 记录的 PID 检查：只有「PID 还活着 + 该端口能用当初的随机口令登录成功」
 * 才认定是上次遗留的同款 sidecar 并按 PID 结束，其它情况只删记录，不误杀别的进程。 */
function pidFile(dataDir) { return path.join(dataDir, 'sidecar.json'); }
function removePidFile(dataDir) {
  if (!dataDir) return;
  try { fs.unlinkSync(pidFile(dataDir)); } catch (e) {}
}
function writePidFile(dataDir, rec) {
  if (!dataDir) return;
  try { fs.writeFileSync(pidFile(dataDir), JSON.stringify(rec), { mode: 0o600 }); } catch (e) {}
}
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return !!(e && e.code === 'EPERM'); }
}
async function reapStale(dataDir, log) {
  let rec = null;
  try { rec = JSON.parse(await fsp.readFile(pidFile(dataDir), 'utf8')); } catch (e) { rec = null; }
  if (!rec || !Number.isInteger(rec.pid) || !Number.isInteger(rec.port) || !rec.password) {
    removePidFile(dataDir);
    return;
  }
  let ours = false;
  if (pidAlive(rec.pid)) {
    const base = 'http://127.0.0.1:' + rec.port;
    try {
      if (await healthOk(base)) { await login(base, String(rec.password)); ours = true; }
    } catch (e) { ours = false; }
  }
  if (ours) {
    try { process.kill(rec.pid, 'SIGTERM'); } catch (e) {}
    for (let i = 0; i < 10 && pidAlive(rec.pid); i++) await sleep(150);
    if (pidAlive(rec.pid)) { try { process.kill(rec.pid, 'SIGKILL'); } catch (e) {} }
    if (typeof log === 'function') log('[video] 回收上次遗留的 sidecar pid=' + rec.pid);
  }
  removePidFile(dataDir);
}

function binaryPath(root, env) {
  const e = env || process.env;
  if (e.FM_VIDEO_BIN) return e.FM_VIDEO_BIN;
  const name = process.platform === 'win32' ? 'mydouyin-web.exe' : 'mydouyin-web';
  return path.join(root, 'tools', 'bin', process.platform + '-' + process.arch, name);
}

function freePort() {
  return new Promise(function (resolve, reject) {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', function () {
      const p = srv.address().port;
      srv.close(function () { resolve(p); });
    });
  });
}

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

function err(status, code, message) {
  const e = new Error(message);
  e.status = status || 502;
  e.code = code || '';
  return e;
}

async function healthOk(base) {
  try {
    const r = await fetch(base + '/healthz', { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return false;
    const j = await r.json();
    if (j && j.version) S.version = String(j.version);
    return !!(j && j.ok);
  } catch (e) { return false; }
}

async function login(base, password) {
  const r = await fetch(base + '/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: password }),
    signal: AbortSignal.timeout(LOGIN_TIMEOUT)
  });
  if (!r.ok) throw err(502, 'sidecar-login', '视频服务登录失败（HTTP ' + r.status + '）');
  let sc = '';
  try {
    if (typeof r.headers.getSetCookie === 'function') sc = (r.headers.getSetCookie() || []).join('; ');
    if (!sc) sc = r.headers.get('set-cookie') || '';
  } catch (e) {}
  const m = /(mydouyin_web=[^;,\s]+)/.exec(sc);
  if (!m) throw err(502, 'sidecar-login', '视频服务未返回会话');
  return m[1];
}

function start(opts) {
  const o = opts || {};
  if (S.cookie && S.proc && S.proc.exitCode == null) return Promise.resolve();
  if (S.starting) return S.starting;
  const root = o.root || path.resolve(__dirname, '..');
  const dataDir = o.dataDir || path.join(root, 'video-data');
  const bin = binaryPath(root, o.env);
  const log = typeof o.log === 'function' ? o.log : function () {};
  S.starting = (async function () {
    let st;
    try { st = await fsp.stat(bin); } catch (e) { st = null; }
    if (!st || !st.isFile()) {
      throw err(503, 'no-sidecar', '未安装视频组件（缺少 mydouyin-web，当前设备 ' + process.platform + '-' + process.arch + '；请在该设备运行 npm run sidecar）');
    }
    await fsp.mkdir(dataDir, { recursive: true });
    await reapStale(dataDir, log);
    const port = await freePort();
    const base = 'http://127.0.0.1:' + port;
    const password = crypto.randomBytes(18).toString('hex');
    const env = Object.assign({}, process.env, {
      MYDOUYIN_WEB_ADDR: '127.0.0.1:' + port,
      MYDOUYIN_WEB_PASSWORD: password,
      MYDOUYIN_DATA_DIR: dataDir,
      MYDOUYIN_WEB_TRANSCODE_H264: (o.env && o.env.FM_VIDEO_TRANSCODE) || process.env.FM_VIDEO_TRANSCODE || 'auto',
      TZ: process.env.TZ || 'Asia/Shanghai'
    });
    /* 不把本机的 MYDOUYIN_* 运行配置带给 sidecar：只认这里生成的端口/口令/数据目录 */
    delete env.MYDOUYIN_WEB_ALLOW_NO_PASSWORD;
    delete env.MYDOUYIN_PROXY;
    delete env.MYDOUYIN_SECRET_KEY;
    /* 管理员配置的海外代理（online:video:proxy）在此注入；为空则国内直连 */
    if (o.proxy) env.MYDOUYIN_PROXY = String(o.proxy);
    const proc = spawn(bin, [], {
      cwd: root,
      env: env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    S.proc = proc; S.root = root; S.dataDir = dataDir; S.stderrTail = '';
    proc.stdout.on('data', function () {});
    proc.stderr.on('data', function (d) {
      S.stderrTail = (S.stderrTail + String(d)).slice(-1200);
    });
    proc.on('exit', function () {
      if (S.proc === proc) {
        S.proc = null; S.base = ''; S.cookie = ''; S.port = 0; S.password = '';
        removePidFile(dataDir);
      }
    });
    let ok = false;
    const t0 = Date.now();
    while (Date.now() - t0 < HEALTH_TIMEOUT) {
      if (proc.exitCode != null) break;
      if (await healthOk(base)) { ok = true; break; }
      await sleep(250);
    }
    if (!ok) {
      try { proc.kill(); } catch (e) {}
      S.proc = null;
      log('[video] sidecar 启动失败: ' + (S.stderrTail || '无输出').slice(-300));
      throw err(503, 'sidecar-down', '视频服务启动失败');
    }
    let cookie = '';
    try {
      cookie = await login(base, password);
    } catch (e) {
      try { proc.kill(); } catch (e2) {}
      S.proc = null;
      throw err(503, 'sidecar-login', '视频服务登录失败');
    }
    S.port = port; S.base = base; S.password = password; S.cookie = cookie;
    writePidFile(dataDir, { pid: proc.pid, port: port, password: password, at: Date.now() });
    log('[video] sidecar 就绪 ' + base + ' version=' + (S.version || '?'));
  })();
  S.starting.finally(function () { S.starting = null; }).catch(function () {});
  return S.starting;
}

function stop() {
  resetState();
}

function alive() { return !!(S.base && S.cookie && S.proc && S.proc.exitCode == null); }

/* ── 媒体 / 封面的带外票据（前端只见随机 id，拿不到 sidecar 地址与 Cookie） ── */
const tickets = new Map();   // id -> { kind:'media', url, exp }
const sessions = new Map();  // sessionId -> { streamUrl, at }

function sweepTickets() {
  const now = Date.now();
  for (const [k, v] of tickets) {
    if (v.exp <= now) tickets.delete(k);
  }
  if (tickets.size <= MAX_TICKETS) return;
  const over = tickets.size - MAX_TICKETS;
  let n = 0;
  for (const k of tickets.keys()) {
    tickets.delete(k);
    if (++n >= over) break;
  }
}

function sweepSessions() {
  const now = Date.now();
  for (const [k, v] of sessions) {
    if (!v || v.at + SESSION_TTL <= now) sessions.delete(k);
  }
  if (sessions.size <= MAX_SESSIONS) return;
  const over = sessions.size - MAX_SESSIONS;
  let n = 0;
  for (const k of sessions.keys()) {
    sessions.delete(k);
    if (++n >= over) break;
  }
}

function issueTicket(url) {
  sweepTickets();
  const id = crypto.randomBytes(18).toString('hex');
  const s = String(url);
  let dir = '', file = '';
  if (s.indexOf('/transcode?') === 0) {
    /* 转码是单条流，没有子路径可分片 */
    file = 'stream.mp4';
  } else {
    let p = s.split('?')[0];
    const slash = p.lastIndexOf('/');
    dir = slash >= 0 ? p.slice(0, slash + 1) : '';
    file = slash >= 0 ? p.slice(slash + 1) : p;
  }
  tickets.set(id, { kind: 'media', url: s, dir: dir, file: file, exp: Date.now() + TICKET_TTL });
  return id;
}

function mediaUrlAllowed(u) {
  const s = String(u || '');
  const isMedia = function (x) {
    return /^\/media\/[A-Za-z0-9_\-./]+$/.test(x) && x.indexOf('//') < 0 && !/(^|\/)\.\.(\/|$)/.test(x);
  };
  if (isMedia(s)) return true;
  /* 转码入口只允许指向媒体代理本身，不能借它打任意地址 */
  if (s.indexOf('/transcode?src=') === 0) {
    let inner = '';
    try { inner = decodeURIComponent(s.slice('/transcode?src='.length)); } catch (e) { inner = ''; }
    return isMedia(inner);
  }
  return false;
}

async function upstream(pathname, init, timeoutMs) {
  if (!alive()) throw err(503, 'sidecar-down', '视频服务未就绪');
  const opts = init || {};
  const headers = Object.assign({ Cookie: S.cookie, Origin: S.base }, opts.headers || {});
  if (opts.body != null && !headers['content-type']) headers['content-type'] = 'application/json';
  let r;
  try {
    r = await fetch(S.base + pathname, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body != null ? (typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body)) : undefined,
      signal: AbortSignal.timeout(timeoutMs || UPSTREAM_TIMEOUT),
      redirect: 'manual'
    });
  } catch (e) {
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) throw err(504, 'upstream-timeout', '视频服务响应超时');
    throw err(502, 'upstream', '视频服务请求失败');
  }
  return r;
}

async function upstreamJson(pathname, init, timeoutMs) {
  const r = await upstream(pathname, init, timeoutMs);
  const text = await r.text();
  if (!r.ok) {
    /* sidecar 的 401 是「平台未登录/签名失效」，不能原样回给前端（星海 FM 把 401 当会话失效） */
    const st = r.status === 401 ? 403 : (r.status >= 400 && r.status < 600 ? r.status : 502);
    const code = r.headers.get('x-video-code') || (st === 403 ? 'need-login' : 'upstream');
    let msg = '';
    try { const j = JSON.parse(text); msg = j && (j.error || j.message || j.msg) || ''; } catch (e) { msg = text; }
    msg = String(msg || '').replace(/\s+/g, ' ').trim().slice(0, 160);
    throw err(st, code, msg || ('视频服务返回 ' + r.status));
  }
  if (!text) return {};
  try { return JSON.parse(text); } catch (e) { throw err(502, 'upstream', '视频服务返回格式异常'); }
}

/* 把上游媒体 / 图片 URL 换成票据：只换本服务签发的回环地址，外站地址原样保留 */
function normalizeSession(data, mode) {
  const out = Object.assign({}, data || {});
  if (typeof out.streamUrl === 'string' && mediaUrlAllowed(out.streamUrl)) {
    const sid = String(out.sessionId || '');
    if (sid) { sweepSessions(); sessions.set(sid, { streamUrl: out.streamUrl, at: Date.now() }); }
    out.streamTicket = issueTicket(out.streamUrl);
  } else {
    out.streamTicket = '';
  }
  /* sidecar 的内部地址不外泄；封面统一是 /api/v1/image?... 相对路径，前端经 /api/video/image 取 */
  delete out.streamUrl;
  delete out.endpoint;
  delete out.wsEndpoint;
  return out;
}

/* ── 统一动作入口：前端 / IPC 都只调这里 ── */
async function call(name, params, opts) {
  const o = opts || {};
  const store = o.store;
  const P = params || {};
  const nm = String(name || '');
  const mode = String(P.mode || P.source || '');
  /* 所有动作都以 store 里的模式白名单为准（online:video:modes），不只是前端可见性 */
  const allowedModes = function () { return modesOf(store); };
  const needMode = function () {
    if (KNOWN_MODES.indexOf(mode) < 0 || allowedModes().indexOf(mode) < 0) throw err(400, 'bad-mode', '不支持的视频来源');
    return mode;
  };
  const searchMode = function () {
    const sm = String(P.mode || '');
    if (!sm || KNOWN_MODES.indexOf(sm) < 0 || allowedModes().indexOf(sm) < 0) throw err(400, 'bad-mode', '请指定可用的视频来源');
    return sm;
  };
  const qs = function (obj) {
    const q = new URLSearchParams();
    Object.keys(obj).forEach(function (k) {
      if (obj[k] != null && obj[k] !== '') q.set(k, String(obj[k]));
    });
    const s = q.toString();
    return s ? '?' + s : '';
  };

  if (nm === 'status') {
    if (!enabledOf(store)) return { enabled: false, ready: false, modes: [] };
    const proxyConfigured = !!proxyOf(store);
    const list = modesOf(store).map(function (id) {
      return { id: id, label: MODE_META[id].label, desc: MODE_META[id].desc };
    });
    let failed = null;
    const sp = start({ root: o.root, dataDir: o.dataDir, env: o.env, proxy: proxyOf(store), log: o.log });
    const first = await Promise.race([
      sp.then(function () { return 'ok'; }, function (e) { failed = e; return 'fail'; }),
      sleep(1200).then(function () { return 'pending'; })
    ]);
    /* 冷启动可能要几秒：先回 starting，让前端轮询，不把首次 status 卡满 HEALTH_TIMEOUT */
    if (first === 'pending') return { enabled: true, ready: false, starting: true, proxyConfigured: proxyConfigured, modes: list };
    if (first === 'fail') return { enabled: true, ready: false, proxyConfigured: proxyConfigured, modes: list, error: (failed && failed.message) || '视频服务未就绪' };
    try {
      const j = await upstreamJson('/api/v1/modes');
      const upstream = (j && j.modes) || [];
      const have = {};
      upstream.forEach(function (m) { if (m && m.id) have[m.id] = m; });
      const modes = list.filter(function (m) { return have[m.id]; }).map(function (m) {
        const u = have[m.id];
        return { id: m.id, label: u.label || m.label, desc: m.desc, signedIn: !!u.signedIn, needsLogin: !!u.needsLogin };
      });
      return { enabled: true, ready: true, version: S.version || '', proxyConfigured: proxyConfigured, modes: modes };
    } catch (e) {
      return { enabled: true, ready: false, proxyConfigured: proxyConfigured, modes: list, error: (e && e.message) || '视频服务未就绪' };
    }
  }

  /* 开关本身：桌面本地由主进程 IPC 直接调用（本机管理员），网页 / 远程由 serve.js 先校验管理员再转进来 */
  if (nm === 'setEnabled') {
    if (typeof P.enabled !== 'boolean') throw err(400, 'bad-request', 'enabled 必须为布尔值');
    if (!store || typeof store.set !== 'function') throw err(500, 'no-store', '设置存储不可用');
    store.set(KEY_ENABLED, P.enabled ? '1' : '0');
    return { enabled: enabledOf(store) };
  }

  /* 海外代理（TikTok / YouTube 等）：仅管理员（serve.js 层校验）；空串清除；改完重启 sidecar 生效 */
  if (nm === 'setProxy') {
    if (!store || typeof store.set !== 'function') throw err(500, 'no-store', '设置存储不可用');
    const v = String(P.proxy == null ? '' : P.proxy).trim();
    if (v.length > 500) throw err(400, 'bad-request', '代理地址过长');
    if (v && !PROXY_RE.test(v)) throw err(400, 'bad-request', '代理地址需以 http(s):// 或 socks5:// 开头');
    if (!!v === !!proxyOf(store)) return { proxy: !!v };
    store.set(KEY_PROXY, v);
    if (S.proc || S.starting) stop(); /* 下一次动作会用新代理重新拉起 sidecar */
    return { proxy: !!v };
  }

  if (!enabledOf(store)) throw err(403, 'disabled', '在线视频已关闭');
  /* 先校验来源再决定要不要拉起 sidecar：不合法参数不该把组件启动起来 */
  if (['channels', 'feed', 'detail', 'play', 'interact', 'danmaku'].indexOf(nm) >= 0) needMode();
  if (nm === 'search') searchMode();
  if (nm === 'interact') {
    const action = String(P.action || '');
    if (action !== 'like' && action !== 'collect' && action !== 'follow') throw err(400, 'bad-action', '不支持的互动类型');
  }

  try {
    await start({ root: o.root, dataDir: o.dataDir, env: o.env, proxy: proxyOf(store), log: o.log });
  } catch (e) {
    throw err((e && e.status) || 503, (e && e.code) || 'sidecar-down', (e && e.message) || '视频服务未就绪');
  }

  switch (nm) {
    case 'channels': {
      needMode();
      return upstreamJson('/api/v1/modes/' + encodeURIComponent(mode) + '/channels');
    }
    case 'feed': {
      needMode();
      return upstreamJson('/api/v1/modes/' + encodeURIComponent(mode) + '/feed' + qs({
        channel: P.channel, cursor: P.cursor, filter: P.filter
      }));
    }
    case 'detail': {
      needMode();
      const extra = P.extra == null ? '' : (typeof P.extra === 'string' ? P.extra : JSON.stringify(P.extra));
      return upstreamJson('/api/v1/modes/' + encodeURIComponent(mode) + '/detail' + qs({
        id: P.id, siteKey: P.siteKey, extra: extra
      }));
    }
    case 'play': {
      needMode();
      const body = { source: mode, id: String(P.id == null ? '' : P.id) };
      if (P.extra != null) body.extra = P.extra;
      if (P.routeId != null) body.routeId = P.routeId;
      if (P.episodeIndex != null) body.episodeIndex = Number(P.episodeIndex) || 0;
      if (P.episodeId != null) body.episodeId = P.episodeId;
      if (P.quality != null) body.quality = P.quality;
      const data = await upstreamJson('/api/v1/play', { method: 'POST', body: body }, PLAY_TIMEOUT);
      return normalizeSession(data, mode);
    }
    case 'transcode': {
      const sid = String(P.sessionId || '');
      const rec = sessions.get(sid);
      if (rec && rec.at + SESSION_TTL <= Date.now()) { sessions.delete(sid); }
      if (!rec || rec.at + SESSION_TTL <= Date.now() || !mediaUrlAllowed(rec.streamUrl)) throw err(404, 'session', '播放会话已失效，请重新打开');
      return { streamTicket: issueTicket('/transcode?src=' + encodeURIComponent(rec.streamUrl)) };
    }
    case 'release': {
      const sid = String(P.sessionId || '');
      if (!/^[A-Za-z0-9_-]+$/.test(sid)) throw err(400, 'bad-session', '会话参数错误');
      sessions.delete(sid);
      try { await upstream('/api/v1/play/' + encodeURIComponent(sid), { method: 'DELETE' }, 5000); } catch (e) {}
      return { ok: true };
    }
    case 'progress': {
      const body = {
        source: mode, id: String(P.id == null ? '' : P.id), sessionId: String(P.sessionId || ''),
        positionSec: Number(P.positionSec) || 0, durationSec: Number(P.durationSec) || 0,
        episodeIndex: Number(P.episodeIndex) || 0, ref: P.ref == null ? 0 : P.ref
      };
      if (P.finished != null) body.finished = !!P.finished;
      if (P.flush != null) body.flush = !!P.flush;
      if (P.card) body.card = P.card;
      await upstream('/api/v1/play/progress', { method: 'POST', body: body }, 8000);
      return { ok: true };
    }
    case 'interact': {
      return upstreamJson('/api/v1/play/interact', {
        method: 'POST',
        body: { source: mode, id: String(P.id == null ? '' : P.id), authorId: String(P.authorId || ''), action: String(P.action || ''), on: !!P.on }
      }, 8000);
    }
    case 'search': {
      return upstreamJson('/api/v1/search' + qs({ q: P.q, mode: searchMode(), cursor: P.cursor }));
    }
    /* 跨平台历史（继续观看）：只读 sidecar hub.json 合并结果；不绑定 mode 白名单，
       前端按 source 过滤。limit 限制 1~200，默认 30。 */
    case 'history': {
      const limit = Math.max(1, Math.min(200, Number(P.limit) || 30));
      return upstreamJson('/api/v1/hub/history' + qs({ limit: limit }));
    }
    case 'danmaku': {
      needMode();
      return upstreamJson('/api/v1/danmaku' + qs({ source: mode, id: P.id, ep: P.episodeIndex || 0, seg: P.seg || 0 }));
    }
    default:
      throw err(404, 'unknown-action', '未知的视频接口');
  }
}

/* ── 媒体 / 封面代理 ── */
function upstreamHeaders(r) {
  const h = {};
  ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag'].forEach(function (k) {
    const v = r.headers.get(k);
    if (v) h[k] = v;
  });
  h['cache-control'] = 'no-store';
  return h;
}

/* 票据 id + 可选子路径（HLS 的 playlist 用 .../stream.m3u8，分片用 .../seg_0.m4s）→ sidecar 媒体地址 */
function resolveTicketTarget(t, rel) {
  let r = String(rel || '').replace(/^\/+|\/+$/g, '');
  if (!r) return { rel: '', target: t.url };
  if (!/^[A-Za-z0-9_\-./]+$/.test(r) || r.indexOf('..') >= 0 || r.indexOf('//') >= 0) {
    throw err(400, 'bad-media', '媒体路径不合法');
  }
  if (!t.dir) {
    if (r === t.file) return { rel: r, target: t.url };
    throw err(404, 'media', '媒体不存在');
  }
  if (r === t.file) return { rel: r, target: t.url };
  return { rel: r, target: t.dir + r };
}

/* 把 HLS 清单里指向本 sidecar 媒体目录的地址改成 BFF 自己的路径，让分片请求也经过本服务。
   prefixBase 是分片 URL 的前缀：HTTP 走 /api/video/stream/，Electron 协议走 fm://app/vstream/。 */
function rewritePlaylist(text, t, id, prefixBase) {
  const prefix = (prefixBase || '/api/video/stream/') + id + '/';
  const mapUrl = function (u) {
    if (t.dir && u.indexOf(t.dir) === 0) return prefix + u.slice(t.dir.length);
    return u;
  };
  return text.split('\n').map(function (line) {
    const raw = line.trim();
    if (!raw) return line;
    if (raw.charAt(0) === '#') {
      return line.replace(/URI="([^"]+)"/g, function (m, u) { return 'URI="' + mapUrl(u) + '"'; });
    }
    return mapUrl(raw);
  }).join('\n');
}

async function openMedia(id, rel, range, prefixBase) {
  const t = tickets.get(String(id || ''));
  if (!t || t.exp <= Date.now() || t.kind !== 'media') throw err(404, 'ticket', '播放地址已失效');
  const resolved = resolveTicketTarget(t, rel);
  if (!alive()) throw err(503, 'sidecar-down', '视频服务未就绪');
  const headers = { Cookie: S.cookie, Origin: S.base };
  if (range) headers.Range = range;
  let r;
  try {
    r = await fetch(S.base + resolved.target, { headers: headers, redirect: 'manual' });
  } catch (e) {
    throw err(502, 'media', '媒体加载失败');
  }
  if (!r.ok && r.status !== 206) {
    throw err(r.status === 404 ? 404 : 502, 'media', '媒体加载失败（HTTP ' + r.status + '）');
  }
  const h = upstreamHeaders(r);
  const ct = String(h['content-type'] || '').toLowerCase();
  const isList = ct.indexOf('mpegurl') >= 0 || /\.m3u8$/i.test(resolved.target.split('?')[0]);
  if (isList && r.status === 200 && resolved.rel === t.file) {
    let text = '';
    try { text = await r.text(); } catch (e) { throw err(502, 'media', '媒体清单读取失败'); }
    const buf = Buffer.from(rewritePlaylist(text, t, id, prefixBase), 'utf8');
    h['content-length'] = String(buf.length);
    delete h['content-range'];
    return { status: 200, headers: h, body: null, buffer: buf };
  }
  return { status: r.status, headers: h, body: r.body, buffer: null };
}

async function openImage(p, range) {
  const s = String(p || '');
  /* 只允许代理 sidecar 的图片接口，且必须是它自己的相对路径 */
  if (s.indexOf('/api/v1/image?') !== 0) throw err(400, 'bad-image', '图片地址不合法');
  if (!alive()) throw err(503, 'sidecar-down', '视频服务未就绪');
  const headers = { Cookie: S.cookie, Origin: S.base };
  if (range) headers.Range = range;
  const r = await fetch(S.base + s, { headers: headers, redirect: 'manual' });
  if (!r.ok) throw err(404, 'image', '封面加载失败');
  return { status: r.status, headers: upstreamHeaders(r), body: r.body };
}

function webHeaders(h, extra) {
  return Object.assign({}, h, extra || {});
}

/* Electron fm:// 协议：直接返回标准 Response（渲染进程 <video>/<img> 用） */
async function protocolMedia(id, rel, range) {
  try {
    const m = await openMedia(id, rel || '', range || '', 'fm://app/vstream/');
    return new Response(m.buffer || m.body, { status: m.status, headers: webHeaders(m.headers) });
  } catch (e) {
    return new Response('media error', { status: (e && e.status) || 502, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }
}
async function protocolImage(p, range) {
  try {
    const m = await openImage(p, range || '');
    return new Response(m.body, { status: m.status, headers: webHeaders(m.headers) });
  } catch (e) {
    return new Response('image error', { status: (e && e.status) || 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }
}

/* serve.js 用：把媒体 / 封面流写进 Node http 响应（rel 为 HLS 子路径，可空） */
async function pipeTo(res, kind, arg, req, extraHeaders, rel) {
  let m;
  try {
    m = kind === 'image' ? await openImage(arg, req.headers.range || '') : await openMedia(arg, rel || '', req.headers.range || '');
  } catch (e) {
    const st = (e && e.status) || 502;
    res.writeHead(st, Object.assign({ 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-video-code': (e && e.code) || 'media' }, extraHeaders || {}));
    res.end((e && e.message) || '媒体加载失败');
    return;
  }
  res.writeHead(m.status, Object.assign({}, m.headers, extraHeaders || {}));
  if (req.method === 'HEAD') {
    /* HEAD 不带响应体：把上游流取消掉，别让回环连接悬着 */
    try { if (m.body && typeof m.body.cancel === 'function') m.body.cancel().catch(function () {}); } catch (e) {}
    res.end(); return;
  }
  if (m.buffer) { res.end(m.buffer); return; }
  if (!m.body) { res.end(); return; }
  const stream = Readable.fromWeb(m.body);
  stream.on('error', function () { try { res.destroy(); } catch (e) {} });
  res.on('close', function () { try { stream.destroy(); } catch (e) {} });
  stream.pipe(res);
}

module.exports = {
  KEY_ENABLED, KEY_MODES, KEY_PROXY,
  MODE_META, KNOWN_MODES, DEFAULT_MODES,
  enabledOf, modesOf, proxyOf, binaryPath,
  start, stop, alive, call,
  openMedia, openImage, pipeTo, protocolMedia, protocolImage,
  mediaUrlAllowed,
  /* 测试用：重置单例状态与票据 */
  _reset: function () { resetState(); tickets.clear(); sessions.clear(); },
  _state: S
};
