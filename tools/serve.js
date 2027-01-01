#!/usr/bin/env node
/* ── serve.js · 本地/远程用的静态 + 媒体服务器 ───────────────────────
 *
 *   node tools/init-db.js                           # 首次：初始化数据库（迁移旧配置 / 生成 admin）
 *   node tools/serve.js 8080                        # 只发前端
 *   node tools/serve.js 8080 --config /srv/fm/config.json   # 指定另一份库列表
 *
 * 有 .auth.json 就要先登录：GET /__auth 出表单，POST 校验后种 HMAC 签名的会话
 * cookie。口令不写在 URL 里，auth.json 里只有 pbkdf2 哈希。
 *
 * 服务器模式接口（前端 js/fs.js 检测到 /api/config 会切过去）：
 *   GET  /api/config            { server, rootName, multi }
 *   GET  /api/libs              资源库列表 { active, libs }
 *   GET  /api/activate?id=      切换当前资源库
 *   GET  /api/meta              当前库的元数据快照（分类 / 专辑整理 / 进度 / 时长，来自 fm.db）
 *   POST /api/meta              增量写回元数据（网页端、手机端也能改分类）
 *   POST /api/progress          手机端回传播放进度，按时间戳合并进 fm.db
 *   GET  /api/scan[?refresh=1] 目录列表（和主进程扫描结果同构；默认读 fm.db 里的扫描缓存）
 *   GET  /api/scan/at          扫描缓存的时间戳（客户端据此判断要不要同步别人的扫描结果）
 *   GET  /api/covers            封面索引（.fm-covers/covers.json）
 *   GET  /api/cover/<file>      封面图片
 *   GET  /api/media/<rel>       音频流，支持 Range（拖动进度条）
 *   POST /api/prepare           把 flv 重封装成 mp4 / wma 转成 mp3（本地库与网盘库都支持）
 *   GET  /api/tc/<file>         转码缓存流，支持 Range
 *   GET  /api/duration?rel=     只读文件头取时长（不转码）
 *
 * 资源库来源：config.json 的 libs 数组（--config 可指定另一份）
 * （--config 可指定路径，默认 %APPDATA%\星海FM\config.json）。
 */
'use strict';
/* 静音 node:sqlite 的 ExperimentalWarning（必须在 require 之前挂上） */
(function () {
  const orig = process.emitWarning;
  process.emitWarning = function (w, t) {
    const ty = typeof t === 'string' ? t : (t && t.type);
    if (ty === 'ExperimentalWarning' || /SQLite/i.test(String(w))) return;
    return orig.apply(process, arguments);
  };
})();

const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const os = require('node:os');

const APP_ROOT = path.resolve(__dirname, '..');
const covers = require('../cover-fetch');
/* 和桌面端主进程共用同一套转码逻辑：flv → mp4（ape/wv/wma 直接提示不支持） */
const TC = require('../transcode');
/* 登录页的转义与站内跳转校验：单独成模块，方便单测 */
const { escHtml, safeNext, isStaticRel, cacheControlFor, wxVerifyName } = require('./safe');
/* 目录自动监听：和桌面主进程共用同一份实现 */
const { createWatcher } = require('../watch');
/* Alist/OpenList 网盘对接：只做元数据与直链解析，不代理媒体字节 */
const ALIST = require('./alist');
/* 字幕：同名发现 / 编码转换 / Assrt 在线源 / 服务端缓存 */
const ASSUBS = require('./subs');
/* 云听广播：中央台/地方台目录、节目单、回听（明文 JSON + 公开 sign） */
const YT = require('./yt');
const XM = require('./xmradio');

const GEO = require('./geo');
/* 在线音乐（网易云）：管理员扫码登录，Cookie 存 fm.db，全站用户共用 */
const NETEASE = require('./netease');
/* 喜马拉雅有声书：管理员登录，账号站点共享，凭据加密存 fm.db */
const XMLY = require('./xmly');
/* 喜马拉雅音频反代：CDN 白名单 / Range 透传 / 过期重签一次 / 大小与超时限制 */
const XSTREAM = require('./xmly-stream');
/* 云听点播专辑 / 有声书：只读接口 + 多网关签名（默认开启，online:yting:enabled=0 可关闭） */
const YTING = require('./yting');
/* 云听点播音频反代：*.radio.cn 白名单 / Range 透传 / 过期重解一次 / 大小与超时限制 */
const YSTREAM = require('./yting-stream');
/* 在线视频（MyDouyin sidecar + BFF）：/api/video/*，默认关闭（online:video:enabled=1 才开） */
const VIDEO = require('./video');
/* 版本号：打包前已把 package.json 的 version 自增，这里读出来给远程页面显示 */
const APP_VERSION = (function () {
  try { return String(JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8')).version || ''); }
  catch (e) { return ''; }
})();
const COVER_DIR = '.fm-covers';
/* 本地海报文件（电影同目录 poster.jpg/folder.jpg…），/api/cover/@local/ 从库根直读 */
const POSTER_EXT = new Set(['jpg', 'jpeg', 'png', 'webp']);
/* 口令文件可重定向（测试/多实例用），默认项目根目录 */
const AUTH_FILE = process.env.FM_AUTH_FILE ? path.resolve(process.env.FM_AUTH_FILE) : path.join(APP_ROOT, '.auth.json');
/* 微信小程序「业务域名」校验文件目录：小程序后台下载的 MP_verify_xxx.txt 放这里，
   由下面的根路径路由免登录暴露（测试可用 FM_WX_VERIFY_DIR 重定向） */
const WX_VERIFY_DIR = process.env.FM_WX_VERIFY_DIR ? path.resolve(process.env.FM_WX_VERIFY_DIR) : path.join(APP_ROOT, 'wx-verify');
const MEDIA_EXT = new Set([
  'm4a', 'm4b', 'mp3', 'aac', 'flac', 'wav', 'ogg', 'opus', 'wma', 'ape', 'wv',
  'mp4', 'm4v', 'mov', 'webm', 'ogv', 'flv'
]);
/* 同上（main.js）：扫描结果按库缓存、与分组开关无关，深度留足余量 */
const MAX_DEPTH = 6;
const SKIP_DIR = /^[._]|^(fm|dist|build|node_modules|[$]RECYCLE[.]BIN|System Volume Information)$/i;
const SESSION_COOKIE = 'fm_sess';
const SESSION_IDLE = 7 * 24 * 3600;   // 多久不用就失效（滑动）
const SESSION_ABS = 30 * 24 * 3600;   // 从首次登录算起的硬上限
const REISSUE_AFTER = 6 * 3600;       // 活跃时最快 6h 重签一次 cookie
const ITERATIONS = 600000;            // 新口令的 pbkdf2 轮数

let port = 8080;
let host = '127.0.0.1';
let CONFIG_FILE = '';         // 旧 config.json 路径（仅作迁移来源）
let ALLOW_LIB_EDIT = false;   // 是否允许远程增删资源库（默认关，显式 --allow-lib-edit 才开）
let NO_AUTH = false;
let CLI = null;               // 一次性用户管理命令：{ action, name, pw }
(function parse() {
  const a = process.argv.slice(2);
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x === '--config') CONFIG_FILE = path.resolve(a[++i] || '');
    else if (x === '--allow-lib-edit') ALLOW_LIB_EDIT = true;
    else if (x === '--host') host = a[++i] || host;
    else if (x === '--no-auth') NO_AUTH = true;
    else if (x === '--add-user') { CLI = { action: 'add', name: a[++i] || '', pw: '' }; if (a[i + 1] && a[i + 1][0] !== '-') CLI.pw = a[++i]; }
    else if (x === '--set-password') { CLI = { action: 'setpw', name: a[++i] || '', pw: '' }; if (a[i + 1] && a[i + 1][0] !== '-') CLI.pw = a[++i]; }
    else if (x === '--check-password') { CLI = { action: 'check', name: a[++i] || '', pw: '' }; if (a[i + 1] && a[i + 1][0] !== '-') CLI.pw = a[++i]; }
    else if (x === '--list-users') { CLI = { action: 'list', name: '', pw: '' }; }
    else if (x === '--remove-user') { CLI = { action: 'remove', name: a[++i] || '', pw: '' }; }
    else if (/^[0-9]+$/.test(x)) port = Number(x);
  }
})();

/* ── 资源库 ─────────────────────────────────────────────
 * 读 config.json（默认桌面端的，可用 --config 指定），拿到库列表；
 * 读不到或 libs 为空 → 没有库，前端退回「自己选目录」模式
 */
/* ── 数据库：users / libs / remote / settings ── */
const DB = require('../db');

function desktopDataDir() {
  const home = process.env.HOME || process.env.USERPROFILE || '';
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), '星海FM');
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', '星海FM');
  return path.join(home, '.config', '星海FM');
}
function desktopConfigPath() { return path.join(desktopDataDir(), 'config.json'); }

function dataFilePath() {
  if (process.env.FM_DATA_FILE) return path.resolve(process.env.FM_DATA_FILE);
  return path.join(desktopDataDir(), 'fm.db');
}
const db = DB.open(dataFilePath());
DB.ensureSchema(db);

/* 首次运行：用户表为空但存在旧文件 → 自动迁移，升级无感 */
(function autoMigrate() {
  if (DB.countUsers(db) > 0) return;
  const legacyCfg = CONFIG_FILE || desktopConfigPath();
  const summary = DB.migrate(db, {
    authFile: AUTH_FILE,
    configFile: legacyCfg,
    remoteFile: path.join(path.dirname(legacyCfg), 'remote.json')
  });
  if (summary.user) console.log('[db] 已迁移旧配置：用户 ' + summary.user + '，资源库 ' + summary.libs + ' 个');
})();

const MULTI = true;   // 每个用户都可以有多个资源库

/* 读库前先同步「别人共享给我的库」：物化成只读副本，后面的读路径就无需再关心共享 */
function userLibs(uid) { DB.syncUserSharedLibs(db, uid); return DB.listLibs(db, uid); }
function userActiveLib(uid) { DB.syncUserSharedLibs(db, uid); return DB.activeLib(db, uid); }
function userActiveRoot(uid) { const l = userActiveLib(uid); return l ? l.path : ''; }
/* 解析本次请求针对哪个库：优先显式 libId（query 或 x-fm-lib 头），必须命中该用户名下的库；
   没给才回退到当前活动库。这样同一账号多设备/多会话同时用时，读接口不会互相串库。 */
function reqLib(uid, req, u) {
  let id = '';
  try { id = (u && u.searchParams.get('libId')) || String((req && req.headers['x-fm-lib']) || ''); } catch (e) { id = ''; }
  if (id) return userLibs(uid).find(function (l) { return l.id === id; }) || null;
  return userActiveLib(uid);
}
/* 共享副本（id = sh<源库id><uid>）的配置与封面都挂在源库 id 下。
   不这样归一，副本永远读不到 alist:<源id>:*，表现为「未配置」、扫描/播放全 502。 */
function alistOwnerId(lib) {
  return String((lib && (lib.shared_id || lib.id)) || '');
}
/* 音乐库识别（0 = 不像音乐库）：与前端 findMusicLibId 同一套打分。
   /api/libs 出于安全不下发 path，前端只看得到库名，分不清「E:\Music」（音乐）
   和「喜马拉雅FM」（有声书），所以由服务端给出这个标记：
   普通用户的精选页签能不能显示、能不能浏览本地音乐，全靠它。 */
function musicRankOf(l) {
  const p = String((l && l.path) || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const base = p.split('/').pop() || '';
  const name = String((l && l.name) || '');
  const shared = !!(l && l.shared_id);
  if (!shared && /^(music|音乐)$/i.test(base)) return 1;
  if (/^(music|音乐)$/i.test(base)) return 2;
  if (!shared && /音乐|music/i.test(name)) return 3;
  if (/音乐|music/i.test(name)) return 4;
  if (/(^|[\\\/])(music|音乐)([\\\/]|$)/i.test(p)) return 5;
  return 0;
}
/* fixed = 前端不给改（没开 --allow-lib-edit，或者是别人共享来的只读库） */
function libView(l) {
  const type = l.type === 'alist' ? 'alist' : 'local';
  /* 网盘库不以本地路径判存在：没配置连接凭据才算 missing */
  const missing = type === 'alist'
    ? !DB.getSetting(db, 'alist:' + alistOwnerId(l) + ':cred', '')
    : !fs.existsSync(l.path);
  const out = {
    id: l.id, name: l.name,
    missing: missing,
    fixed: !ALLOW_LIB_EDIT || !!l.shared_id,
    shared: !!l.shared_id,
    /* 目录结构三档：flat / cat / auto；dirGroup 是老字段，只为兼容旧客户端 */
    dirMode: DB.libDirMode(db, l.path),
    dirGroup: DB.libDirGroup(db, l.path),
    watch: !!l.watch,
    type: type,
    basePath: l.basePath || '/',
    /* 音乐库打分（0 = 不像音乐库）：前端据此判断本地音乐（精选）可不可用。
       共享副本沿用源库路径，打分与源库一致 */
    musicRank: musicRankOf(l)
  };
  /* 只回布尔，不泄露 host / 凭据；本地库目录暂时不可用不代表「未配置」，所以只给网盘库 */
  if (type === 'alist') out.configured = !missing;
  return out;
}

/* 封面读写分离：Alist 库绝不写网盘（那是虚拟路径，也不该往共享盘塞辅助文件），
   统一落到服务端本地数据目录 covers/alist/<源库id>/；本地库仍是 <root>/.fm-covers。 */
function coverDirForLib(lib) {
  if (!lib || !lib.path) return null;
  if (lib.type !== 'alist') return path.join(path.resolve(lib.path), COVER_DIR);
  const id = alistOwnerId(lib);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null;   /* 拼目录前先锁死 libId */
  return path.join(path.dirname(dataFilePath()), 'covers', 'alist', id);
}

/* 配置接口只认自己名下、非共享副本的网盘库：共享用户不能看 host / 凭据 */
function alistOwnLib(uid, id) {
  const l = DB.getLib(db, uid, id);
  return (l && !l.shared_id && l.type === 'alist') ? l : null;
}

/* 保存前的输入校验。真正的 SSRF/DNS pin 在 tools/alist.js 的出站请求里再做一次，
   这里只把明显非法的配置挡在落库之前。 */
function normalizeAlistHost(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s || s.length > 300) return null;
  let u;
  try { u = new URL(s); } catch (e) { return null; }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password || u.search || u.hash) return null;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host || /(^localhost$)|(\.local$)|(\.internal$)|(\.localhost$)/i.test(host)) return null;
  /* isBlockedIp 还会按 fc/fd/fe80 前缀判断 IPv6 内网；只对 IP 调用，
     否则 fc2.com / fdic.gov 这类域名会被误拒（真正的域名校验在 resolvePublicTarget） */
  if (net.isIP(host) && ALIST.isBlockedIp(host)) return null;
  /* 允许部署在子路径下（requestJson 是 base + /api/... 拼接），但段名必须干净 */
  const segs = u.pathname.split('/').filter(Boolean);
  if (segs.some(function (x) { return !/^[A-Za-z0-9._~-]+$/.test(x) || x === '.' || x === '..'; })) return null;
  return s;
}
function normalizeAlistBase(raw) {
  let s = String(raw == null ? '' : raw).trim();
  if (!s) return '/';
  if (s.length > 512 || s[0] !== '/' || s.indexOf('\\') >= 0 || s.indexOf('//') >= 0 || s.indexOf('\0') >= 0) return null;
  const parts = s.split('/');
  if (parts.some(function (x, i) { return i > 0 && (x === '.' || x === '..' || /[\x00-\x1f]/.test(x)); })) return null;
  return s.replace(/\/+$/, '') || '/';
}
function normalizeAlistCdn(raw) {
  if (raw === undefined || raw === null) return ALIST.DEFAULT_CDN.slice();
  if (!Array.isArray(raw) || raw.length > 20) return null;
  const out = [];
  for (const x of raw) {
    const s = String(x || '').trim().toLowerCase();
    if (!s || s.length > 128 || !/^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s)) return null;
    if (out.indexOf(s) < 0) out.push(s);
  }
  return out.length ? out : ALIST.DEFAULT_CDN.slice();
}

/* 库列表响应：管理员看自己可编辑的库时附带共享配置（供弹窗预填） */
function libsView(uid, isAdmin) {
  return userLibs(uid).map(function (l) {
    const v = libView(l);
    if (isAdmin && !l.shared_id) v.shares = DB.listShares(db, l.id) || { targetAll: false, targets: [] };
    return v;
  });
}
/* 用户列表（用户管理页 / 共享弹窗共用；只有管理员接口会返回） */
function usersView() {
  return DB.listUsers(db).map(function (x) {
    return {
      id: x.id, username: x.username, role: x.role,
      disabled: !!x.disabled, createdAt: x.createdAt, lastLoginAt: x.lastLoginAt
    };
  });
}

/* ── 库元数据（分类 / 专辑整理 / 进度 / 时长）──
 * 住 fm.db，和桌面端共用同一份：一次事务只写变化的部分，不再有「谁把谁覆盖」的问题。
 * 库目录 .fm-meta.json 降级为导出快照（桌面端写，这里不读）。 */
function ensureMetaMigrated(lib) {
  if (!lib || !lib.path) return;
  try { DB.migrateLegacyMeta(db, lib.path, lib.path); }
  catch (e) { console.log('[meta] 迁移旧数据失败：' + e.message); }
}

/* ── 改资源库（加 / 改名 / 移除）：改数据库里该用户的库列表 ──
 * 服务跑在自己机器上，浏览器那边没法弹系统目录框，所以「添加」用路径输入。 */
function newLibId() { return 'l' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

function mutateLibs(uid, body) {
  /* 整份替换会删后插：把 type/basePath 带上，避免改名/切库时把网盘库抹成本地库 */
  const libs = DB.listLibs(db, uid).map(function (l) {
    return { id: l.id, name: l.name, path: l.path, addedAt: l.addedAt, watch: l.watch, type: l.type, basePath: l.basePath };
  });
  const act = String(body.action || '');

  if (act === 'add') {
    const raw = String(body.path || '').trim();
    if (!raw) return { code: 400, msg: '缺少目录路径' };
    const abs = path.resolve(raw);
    /* 挡一下「把整个盘加成资源库」这种最糟的用法 */
    if (path.parse(abs).root === abs) return { code: 400, msg: '不能直接添加磁盘根目录，请选具体文件夹' };
    let st = null;
    try { st = fs.statSync(abs); } catch (e) {}
    if (!st || !st.isDirectory()) return { code: 400, msg: '目录不存在：' + raw };
    const key = abs.toLowerCase();
    let lib = libs.find(l => path.resolve(l.path).toLowerCase() === key);
    if (!lib) {
      lib = { id: newLibId(), name: String(body.name || '').trim() || path.basename(abs) || '资源库', path: abs, addedAt: Date.now() };
      libs.push(lib);
      console.log('[lib] 远程添加资源库：' + lib.name + ' → ' + abs);
    }
    DB.replaceLibs(db, uid, libs, lib.id);
    return { code: 200 };
  }

  const id = String(body.id || '');
  const lib = libs.find(l => l.id === id);
  if (!lib) return { code: 400, msg: '资源库不存在' };
  const cur = DB.activeLib(db, uid);
  let active = cur ? cur.id : null;

  if (act === 'rename') {
    const name = String(body.name || '').trim().slice(0, 40);
    if (!name) return { code: 400, msg: '名称不能为空' };
    lib.name = name;
  } else if (act === 'remove') {
    DB.clearFavs(db, uid, id);
    /* 元数据、扫描缓存都按库目录存：库移除时顺手清掉，别留孤儿行 */
    if (lib.path) { try { DB.clearLibMeta(db, lib.path); } catch (e) {} }
    dropScanCache(lib.path);
    scanProgress.delete(lib.path);
    /* 网盘库：连带清加密凭据与服务端本地封面目录。
       共享副本的 shared_id 没被带进 libs 映射，这里回查一次，别让收件人删副本时清掉源库配置 */
    const realLib = DB.getLib(db, uid, id);
    if (lib.type === 'alist' && realLib && !realLib.shared_id) {
      const oldCfg = ALIST.readConfig(db, id);
      ALIST.deleteConfig(db, id);
      invalidateAlistConfig('', oldCfg && oldCfg.host);
      const cd = coverDirForLib(realLib);
      if (cd) { try { fs.rmSync(cd, { recursive: true, force: true }); } catch (e) {} }
    }
    /* 源库被删：连带撤掉共享关系和别人手里的只读副本 */
    DB.removeLibShare(db, id);
    libs.splice(libs.findIndex(l => l.id === id), 1);
    if (active === id) active = libs[0] ? libs[0].id : null;
    console.log('[lib] 远程移除资源库：' + lib.name);
  } else {
    return { code: 400, msg: 'unknown action' };
  }
  DB.replaceLibs(db, uid, libs, active);
  /* 库被移除 / 目录变更：让 watcher 跟着增删（新加的库默认 watch=0，不会自己开监听） */
  syncWatchers();
  return { code: 200 };
}

/* 写接口限流：同一 IP 每秒最多 5 次 */
const writeHits = new Map();
function writeAllowed(ip, limit, scope) {
  const now = Date.now();
  /* 按用途分开计数：收藏连点不该把进度上报/资源库操作的额度吃掉 */
  const key = ip + '|' + (scope || '');
  const rec = writeHits.get(key) || { n: 0, since: now };
  if (now - rec.since > 1000) { rec.n = 0; rec.since = now; }
  rec.n++;
  writeHits.set(key, rec);
  /* 超量时按时间清旧数据；不能直接 clear()——那样刷一批 key 就能把别人的计数也清零 */
  if (writeHits.size > 512) {
    for (const [k, v] of writeHits) if (now - v.since > 60000) writeHits.delete(k);
  }
  return rec.n <= (limit || 5);
}

/* ── 用户与会话（多用户，token 带 uid） ── */
function verifyPassword(username, password) {
  const u = DB.findUser(db, username);
  return !!u && DB.checkPassword(u, password);
}
/* 登录成功后，如果旧轮数偏低，用同一口令重算（换 salt/hash，不动 secret） */
function upgradeHash(user, password) {
  if (user && user.iterations < ITERATIONS) DB.setUserPassword(db, user.id, password);
}
/* 用户不存在时也走一次等量的 PBKDF2，避免通过响应时间枚举账号。
   用异步版 crypto.pbkdf2，避免随机用户名批量登录把事件循环同步卡死；登录入口另有限流。 */
const DUMMY_SALT = Buffer.alloc(16, 0x5a);
async function loginPasswordOk(user, pw) {
  if (user) return DB.checkPassword(user, pw);
  await new Promise(function (resolve) {
    crypto.pbkdf2(String(pw), DUMMY_SALT, ITERATIONS, 32, 'sha256', function () { resolve(); });
  });
  return false;
}
function sign(payload, secret) {
  return crypto.createHmac('sha256', Buffer.from(secret, 'base64')).update(payload).digest('base64url');
}
/* token = iat.abs.uid.ver.sig，iat 随活跃滑动，abs 是硬上限，ver 是用户 token 版本 */
function makeToken(iat, abs, uid, ver) {
  const payload = iat + '.' + abs + '.' + uid + '.' + (Number(ver) || 0);
  return payload + '.' + sign(payload, DB.secret(db));
}
function readSession(token) {
  if (!token) return null;
  const parts = String(token).split('.');
  if (parts.length !== 5) return null;
  const iat = parseInt(parts[0], 10);
  const abs = parseInt(parts[1], 10);
  const uid = parts[2];
  const ver = parseInt(parts[3], 10);
  if (!(iat > 0) || !(abs > 0) || !uid || !(ver >= 0)) return null;
  const want = Buffer.from(sign(iat + '.' + abs + '.' + uid + '.' + ver, DB.secret(db)));
  const got = Buffer.from(parts[4]);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  const now = Math.floor(Date.now() / 1000);
  if (now > abs) return null;
  if (now - iat > SESSION_IDLE) return null;
  const u = DB.getUser(db, uid);
  if (!u) return null;
  /* 账号被禁用：已签发的 token 一律不认（配合禁用时 token_version 自增，双重保险） */
  if (u.disabled) return null;
  /* 改过密码（token_version 变了）→ 旧 token 作废 */
  if ((Number(u.token_version) || 0) !== ver) return null;
  return { iat: iat, abs: abs, uid: uid, ver: ver, username: u.username, role: u.role };
}
/* 短期票据：带 uid，只能读该用户自己的库（<audio>/<img> 带不了请求头）。
   按用途分范围、不同寿命：封面图 10 分钟就够；媒体要覆盖单集时长——整本一个文件的有声书
   可能一两个小时，签太短会让中途拖动进度条直接 403。 */
const TICKET_TTL = { cover: 10 * 60, media: 2 * 3600, alist: 2 * 3600, sub: 2 * 3600 };
function makeTicket(uid, scope, ver) {
  const exp = Math.floor(Date.now() / 1000) + (TICKET_TTL[scope] || TICKET_TTL.media);
  const payload = 't.' + exp + '.' + uid + '.' + scope + '.' + (Number(ver) || 0);
  return payload + '.' + sign(payload, DB.secret(db));
}
function readTicket(t, scope) {
  if (!t) return null;
  const parts = String(t).split('.');
  if (parts.length !== 6 || parts[0] !== 't') return null;
  const exp = parseInt(parts[1], 10);
  const uid = parts[2];
  const ver = parseInt(parts[4], 10);
  if (!(exp > 0) || !uid || !(ver >= 0)) return null;
  /* 票据分范围：封面票不能拿来读媒体，反之亦然 */
  if (parts[3] !== scope) return null;
  const payload = 't.' + exp + '.' + uid + '.' + scope + '.' + ver;
  const want = Buffer.from(sign(payload, DB.secret(db)));
  const got = Buffer.from(parts[5]);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  if (Math.floor(Date.now() / 1000) > exp) return null;
  const u = DB.getUser(db, uid);
  if (!u) return null;
  /* 账号被禁用：媒体/封面票据立即作废 */
  if (u.disabled) return null;
  /* 改过密码（token_version 变了）→ 旧票据也立即作废，不用等它自然过期 */
  if ((Number(u.token_version) || 0) !== ver) return null;
  return { uid: uid, exp: exp, scope: scope };
}
/* Alist 直链票据：除 uid/exp/ver 外再绑定 libId + rel，一张票只能换一集。
   rel 含中文/斜杠/点，不能塞进点分段的旧票据格式，用 base64url(JSON) + HMAC。 */
function makeAlistTicket(uid, libId, rel, ver) {
  const exp = Math.floor(Date.now() / 1000) + TICKET_TTL.alist;
  const payload = Buffer.from(JSON.stringify({
    v: 1, uid: String(uid || ''), exp: exp,
    libId: String(libId || ''), rel: String(rel || ''), ver: Number(ver) || 0
  }), 'utf8').toString('base64url');
  return payload + '.' + sign(payload, DB.secret(db));
}
function readAlistTicket(t, libId, rel) {
  if (!t) return null;
  const parts = String(t).split('.');
  if (parts.length !== 2) return null;
  const want = Buffer.from(sign(parts[0], DB.secret(db)));
  const got = Buffer.from(parts[1]);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  let j = null;
  try { j = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')); } catch (e) { return null; }
  if (!j || j.v !== 1 || j.libId !== String(libId || '') || j.rel !== String(rel || '')) return null;
  if (Math.floor(Date.now() / 1000) > j.exp) return null;
  const u = DB.getUser(db, j.uid);
  if (!u || u.disabled || (Number(u.token_version) || 0) !== (Number(j.ver) || 0)) return null;
  return { uid: j.uid, exp: j.exp, scope: 'alist' };
}

function bearerOf(req) {
  const h = req.headers.authorization || '';
  return h.indexOf('Bearer ') === 0 ? h.slice(7).trim() : '';
}

function sessionCookie(value) {
  return SESSION_COOKIE + '=' + encodeURIComponent(value) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + SESSION_IDLE;
}
/* 非 HttpOnly：前端据此把 localStorage 按用户隔离（同一浏览器多人不串数据） */
function uidCookie(uid) {
  return 'fm_uid=' + encodeURIComponent(uid) + '; Path=/; SameSite=Lax; Max-Age=' + SESSION_IDLE;
}

/* 同一用户名 10 分钟内错 5 次，锁 10 分钟。
   键里不放 IP：经 SSH 隧道进来的请求 remoteAddress 全是 127.0.0.1，
   带上 IP 等于所有人共享一个计数，一个人输错几次就把别人（尤其 admin）一起锁死。 */
const FAIL_WINDOW = 600000;
const FAIL_LIMIT = 5;
const FAIL_MAX = 4096;        /* 上限：防止有人拿随机用户名把 Map 刷爆 */
const fails = new Map();
function failKey(username) { return String(username || '').trim().toLowerCase(); }
function lockedFor(key) {
  const rec = fails.get(key);
  if (!rec) return 0;
  const now = Date.now();
  if (rec.until > now) return Math.ceil((rec.until - now) / 1000);
  /* 锁过期、统计窗口也过了：校验时顺手删掉，别让 Map 只长不缩 */
  if (now - rec.since > FAIL_WINDOW) fails.delete(key);
  return 0;
}
function pruneFails(now) {
  for (const [k, v] of fails) {
    if (v.until < now && now - v.since > FAIL_WINDOW) fails.delete(k);
  }
  /* 极端情况（随机用户名刷锁）：按插入顺序丢掉最早的一批 */
  if (fails.size > FAIL_MAX) {
    let n = fails.size - FAIL_MAX;
    for (const k of fails.keys()) { if (n-- <= 0) break; fails.delete(k); }
  }
}
function noteFail(key) {
  const now = Date.now();
  const rec = fails.get(key) || { count: 0, since: now, until: 0 };
  if (now - rec.since > FAIL_WINDOW) { rec.count = 0; rec.since = now; }
  rec.count++;
  if (rec.count >= FAIL_LIMIT) { rec.until = now + FAIL_WINDOW; rec.count = 0; rec.since = now; }
  fails.set(key, rec);
  if (fails.size > 256) pruneFails(now);
}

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
  '.wasm': 'application/wasm',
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
  '.flv': 'video/x-flv',
  '.apk': 'application/vnd.android.package-archive'
};

/* gzip：只压文本类，压过的结果按内容哈希缓存，重复请求不再压一遍 */
const gzCache = new Map();
const reqOf = new WeakMap();

function wantsGzip(req) {
  return !!req && /gzip/.test(String(req.headers['accept-encoding'] || ''));
}
/* 大包异步压缩：gzipSync 会把事件循环整段占住（整库清单 2~3MB 要几百毫秒），
 * 这期间正在传输的视频流一字节都发不出去，播放端就卡住等数据。 */
function gzipAsync(buf) {
  return new Promise(function (resolve, reject) {
    zlib.gzip(buf, { level: 6 }, function (e, out) { if (e) reject(e); else resolve(out); });
  });
}
function gzipOf(buf) {
  const key = crypto.createHash('sha1').update(buf).digest('base64');
  const hit = gzCache.get(key);
  if (hit) return hit;
  const out = zlib.gzipSync(buf, { level: 9 });
  if (gzCache.size > 48) gzCache.delete(gzCache.keys().next().value);
  gzCache.set(key, out);
  return out;
}

/* 页面侧的安全策略：脚本/样式只认同源（页面里没有内联脚本），
   图片额外放行 data/blob 与封面候选的外链，媒体放行 blob 和 APK 里的本机 127.0.0.1

   云听广播（radio.cn）需要额外放行：
   - connect-src：直播 m3u8 由 hls.js 用 XHR 拉播放列表和分片，
     央广备选线路 apppc.cnr.cn 也是页面里直接 fetch 的；
   - media-src：<audio>/<video> 直挂的 mp3 直播流（安卓原生播放器走这条路）。
   这两处不放行的话，网页端的电台直播会被 CSP 直接拦掉（只有报错，没有声音）。 */
const YT_MEDIA_HOSTS = [
  'ytlive.radio.cn', 'ytcast.radio.cn', 'ytcast2.radio.cn',
  'ytcastmp3.radio.cn', 'ytcastmp32.radio.cn',
  'iovliveplay.radio.cn', 'livenew.lyg1.com',
  'apppc.cnr.cn',
  /* 云听点播 CDN（有声书音频 / 封面直链）：media-src 直连兜底，常规走 /api/yting/stream 同源反代 */
  'ytmedia.radio.cn'
];
/* IP 定位服务：页面直连这些服务按「这台设备的出口 IP」定位所在省。
   经 SSH 隧道访问远程后端时，服务端只看到隧道 IP，定位不到真实用户，
   所以浏览器直连是首选通路（见 js/ytradio.js 的 locateProvince）。 */
const GEO_HOSTS = ['ipwho.is', 'api.ip.sb'];
const YT_CSP_EXTRA = YT_MEDIA_HOSTS.map(function (h) {
  return 'https://' + h + ' http://' + h;
}).join(' ') + ' ' + GEO_HOSTS.map(function (h) {
  return 'https://' + h;
}).join(' ');
/* 网易云在线音乐直链落在 m*.music.126.net 等 CDN 节点：必须进 media-src，
   否则 Electron / 网页端的 <audio> 会被 CSP 直接拦掉，报「直链已过期」；
   安卓原生 ExoPlayer 不经 WebView CSP，所以不受影响。 */
const NETEASE_MEDIA_CSP = ['*.music.126.net', 'music.126.net', '*.music.163.com'].map(function (h) {
  return 'https://' + h + ' http://' + h;
}).join(' ');
const MEDIA_CSP_EXTRA = YT_CSP_EXTRA + ' ' + NETEASE_MEDIA_CSP;
/* 喜马拉雅登录用极验 v4（gt4.js）：脚本/样式/验证弹层/接口都在 geetest.com 子域，
   不放行的话页面会报「无法加载安全验证」（只有导入凭据兜底可用）。 */
const GEETEST_CSP = 'https://*.geetest.com https://geetest.com https://*.geevisit.com https://*.gsensebot.com';
/* 登录页内联脚本要按 sha256 追加到 script-src 后面：前缀单独成常量，
   CSP 构造与 cspForLogin 共用，避免两边写法漂移导致替换落空 */
const SCRIPT_SRC_PREFIX = "script-src 'self' 'wasm-unsafe-eval' ";

const CSP = [
  "default-src 'self'",
  /* wasm-unsafe-eval：客户端转码要编译 wma/ogg 的 WebAssembly 模块。
     只放开 wasm，不动 'unsafe-eval' 本身。 */
  SCRIPT_SRC_PREFIX + GEETEST_CSP,
  "style-src 'self' 'unsafe-inline' " + GEETEST_CSP,
  "img-src 'self' data: blob: https: http:",
  "media-src 'self' blob: data: http://127.0.0.1:* " + MEDIA_CSP_EXTRA,
  "connect-src 'self' http://127.0.0.1:* " + YT_CSP_EXTRA + ' ' + GEETEST_CSP,
  /* 极验 v4 的验证框是 gcaptcha4.geetest.com 的 iframe */
  "frame-src 'self' blob: " + GEETEST_CSP,
  /* hls.js 的 transmux worker 是从 blob: 建的，worker-src 不放行 blob 会把它降级成
     主线程转封装（能播，但更吃 CPU）。放行 blob: 即可，不放宽到任意源。 */
  "worker-src 'self' blob:",
  "font-src 'self' " + GEETEST_CSP,
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'"
].join('; ');

/* Alist 直链是跨源媒体（OpenList 自身 /p/… 或 *.drive.quark.cn），
   固定 CSP 的 media-src 会把它拦掉。只把管理员已配置的 host 与 CDN 域名
   追加进 media-src，不放宽到任意 http(s)；配置变更后最多 60s 生效。 */
let alistCsp = { at: 0, extra: '' };
function alistCspExtra() {
  if (Date.now() - alistCsp.at < 60000) return alistCsp.extra;
  const set = new Set();
  /* 内置白名单（已知驱动 CDN，如 *.quark.cn）永远生效：老库存的还是旧默认域名，
     服务商换了 CDN 之后只合并配置就会漏掉，播放被 media-src 直接拦掉。 */
  ALIST.DEFAULT_CDN.forEach(function (pat) {
    set.add('https://' + pat);
    set.add('http://' + pat);
  });
  try {
    const rows = db.prepare("SELECT key, value FROM settings WHERE key LIKE 'alist:%:host' OR key LIKE 'alist:%:cdn'").all();
    rows.forEach(function (r) {
      const v = String(r.value || '').trim();
      if (!v) return;
      if (/:host$/.test(r.key)) {
        try { set.add(new URL(v).origin); } catch (e) {}
      } else if (/:cdn$/.test(r.key)) {
        let arr = [];
        try { arr = JSON.parse(v); } catch (e) {}
        (arr || []).forEach(function (p) {
          const s = String(p || '').trim();
          if (!s) return;
          set.add('https://' + s);
          set.add('http://' + s);
        });
      }
    });
  } catch (e) {}
  alistCsp = { at: Date.now(), extra: Array.from(set).join(' ') };
  return alistCsp.extra;
}
function cspFor() {
  const extra = alistCspExtra();
  if (!extra) return CSP;
  /* 注意：media-src 后面还跟着云听与网易云域名（MEDIA_CSP_EXTRA），
     替换时要把整段一起换掉，别把它们挤掉 */
  return CSP.replace("media-src 'self' blob: data: http://127.0.0.1:* " + MEDIA_CSP_EXTRA,
    "media-src 'self' blob: data: http://127.0.0.1:* " + MEDIA_CSP_EXTRA + ' ' + extra);
}

/* 配置 / host / CDN 变更后：内存 token、扫描快照、CSP 白名单立即失效，
   不用等 alistCspExtra() 的 60s 缓存到期（设计 §8.1 / T12）。 */
function invalidateAlistConfig(root, host) {
  /* 只清这个 host 的 token：改一个库不该把其它库的会话一起踢掉 */
  ALIST.clearTokenCache(host);
  /* 换 host / 凭据后旧直链可能还留在短缓存里，直接清空最稳妥（配置变更很少） */
  ALIST.clearRawCache();
  if (root) dropScanCache(root);
  alistCsp = { at: 0, extra: '' };
}

/* 登录类请求体上限。这两个入口未认证可达，其它接口都有自己的上限，
   这里不设的话，公网上一个超大 body 就能把进程内存吃光。 */
const MAX_LOGIN_BODY = 64 * 1024;
/* 读完返回字符串；超限返回 null（调用方直接断开连接，别再继续收） */
async function readBody(req, limit) {
  let body = '';
  try {
    for await (const chunk of req) {
      body += chunk;
      if (body.length > limit) {
        /* 必须直接销毁 socket：for-await 的 return 只会 destroy 请求流，
           而 IncomingMessage.destroy() 不关 socket，剩下的 body 会继续进来，
           连接和内存都挂着不释放。 */
        try { req.socket.destroy(); } catch (e) {}
        return null;
      }
    }
  } catch (e) {
    return null;
  }
  return body;
}

function send(res, code, body, headers) {
  const h = Object.assign({
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',     /* 媒体票据在 query 里，别随 Referer 漏出去 */
    'x-frame-options': 'DENY',
    'content-security-policy': cspFor()
  }, headers || {});
  const type = String(h['content-type'] || '');
  const buf = Buffer.isBuffer(body) ? body : (typeof body === 'string' ? Buffer.from(body) : null);
  const canZip = buf && buf.length > 1024 && !h['content-encoding'] &&
    /text|json|javascript|css|svg/.test(type) && wantsGzip(reqOf.get(res));
  if (canZip) {
    /* 压缩成功之后才写头：先 writeHead 的话，头里已经声明 content-encoding: gzip，
       压缩失败再发原始 buf，客户端会收到解不出来的响应（Node 也不允许写完头再改）。 */
    const zh = Object.assign({}, h, { 'content-encoding': 'gzip', 'vary': 'Accept-Encoding' });
    /* 小包同步压（1ms 级）+ 缓存；大包（整库清单动辄几 MB）必须异步，
       否则压缩的几百毫秒里视频流发不出去，播放端就卡住等 */
    if (buf.length <= 64 * 1024) {
      const out = gzipOf(buf);
      zh['content-length'] = String(out.length);
      res.writeHead(code, zh);
      return res.end(out);
    }
    const t0g = Date.now();
    gzipAsync(buf).then(function (out) {
      const ms = Date.now() - t0g;
      if (ms > 200 || DEBUG_REQ) console.log('[gzip] ' + (buf.length >> 10) + 'KB → ' + (out.length >> 10) + 'KB，' + ms + 'ms');
      if (res.writableEnded || res.destroyed) return;
      zh['content-length'] = String(out.length);
      res.writeHead(code, zh);
      res.end(out);
    }, function (e) {
      /* 还没写头，可以干净地退回明文 */
      console.warn('[gzip] 压缩失败，改发明文：' + (e && e.message));
      if (res.writableEnded || res.destroyed) return;
      if (h['content-length'] == null) h['content-length'] = String(buf.length);
      res.writeHead(code, h);
      res.end(buf);
    });
    return;
  }
  if (buf && h['content-length'] == null) h['content-length'] = String(buf.length);
  res.writeHead(code, h);
  res.end(body);
}
function json(res, obj) {
  send(res, 200, JSON.stringify(obj), { 'content-type': 'application/json; charset=utf-8' });
}
function inside(base, rel) {
  const p = path.normalize(path.join(base, rel));
  if (!p.startsWith(path.normalize(base + path.sep))) throw new Error('越界');
  return p;
}
function cookieOf(req, name) {
  const raw = req.headers.cookie || '';
  const hit = raw.split(';').map(function (s) { return s.trim(); }).find(function (s) { return s.indexOf(name + '=') === 0; });
  if (!hit) return '';
  try { return decodeURIComponent(hit.slice(name.length + 1)); } catch (e) { return ''; }
}

/* 登录页内联 favicon：直接读 assets/favicon.svg（与 index.html 同源，改图标只需改那一份）。
   登录页在鉴权之前返回、不引用任何静态资源，所以这里做 data URI；读不到就退回空 data:。 */
let _favUri = '';
function faviconUri() {
  if (_favUri) return _favUri;
  try {
    const svg = fs.readFileSync(path.join(APP_ROOT, 'assets', 'favicon.svg'), 'utf8').replace(/\s+/g, ' ').trim();
    _favUri = 'data:image/svg+xml,' + encodeURIComponent(svg);
  } catch (e) { _favUri = 'data:,'; }
  return _favUri;
}

/* 登录页：不引用任何静态资源（鉴权前返回），样式与脚本全部内联。
   移动端优先：视口自适应、16px 输入框避免 iOS 聚焦放大、safe-area 留白。
   记住密码只写本机 localStorage（简单编码，不是加密）；退出登录（?out=1）与取消勾选都会清掉。 */
const LOGIN_SCRIPT = [
  '(function(){',
  'var KEY="fm_login_rm",K="xhfm2026";',
  'if(/[?&]out=1(?:&|$)/.test(location.search)){try{localStorage.removeItem(KEY)}catch(e){}try{history.replaceState(null,"",location.pathname)}catch(e){}return}',
  'var u=document.getElementById("u"),p=document.getElementById("p"),rm=document.getElementById("rm"),f=document.getElementById("f"),go=document.getElementById("go"),eye=document.getElementById("eye"),eyeOn=document.getElementById("eyeOn"),eyeOff=document.getElementById("eyeOff");',
  'function enc(s){try{var b=new TextEncoder().encode(s),o="",i;for(i=0;i<b.length;i++)o+=String.fromCharCode(b[i]^K.charCodeAt(i%K.length));return btoa(o)}catch(e){return ""}}',
  'function dec(t){try{var r=atob(t),b=new Uint8Array(r.length),i;for(i=0;i<r.length;i++)b[i]=r.charCodeAt(i)^K.charCodeAt(i%K.length);return new TextDecoder().decode(b)}catch(e){return ""}}',
  'function fill(){try{var raw=localStorage.getItem(KEY);if(!raw)return;var o=JSON.parse(raw)||{};if(!u.value&&o.u)u.value=o.u;if(!p.value&&o.p)p.value=dec(o.p);if(o.u||o.p)rm.checked=true}catch(e){}}',
  'function scheduleFill(){setTimeout(fill,0)}',
  'if(document.readyState==="complete")scheduleFill();else window.addEventListener("load",scheduleFill);',
  'window.addEventListener("pageshow",scheduleFill);',
  'rm.addEventListener("click",function(){if(!rm.checked){try{localStorage.removeItem(KEY)}catch(e){}}});',
  'f.addEventListener("submit",function(){try{if(rm.checked)localStorage.setItem(KEY,JSON.stringify({u:u.value.trim(),p:enc(p.value)}));else localStorage.removeItem(KEY)}catch(e){}go.disabled=true;go.textContent="登录中…"});',
  'eye.addEventListener("click",function(){var show=p.type==="password";p.type=show?"text":"password";eye.setAttribute("aria-label",show?"隐藏密码":"显示密码");eye.setAttribute("aria-pressed",show?"true":"false");eyeOn.hidden=show;eyeOff.hidden=!show});',
  '})();'
].join('');
/* 登录页内联脚本保持常量：CSP 的 script-src 只放行它的 sha256 哈希，不开 'unsafe-inline' */
const LOGIN_SCRIPT_HASH = crypto.createHash('sha256').update(LOGIN_SCRIPT).digest('base64');
function cspForLogin() {
  const csp = cspFor();
  if (csp.indexOf(SCRIPT_SRC_PREFIX) < 0) throw new Error('CSP 的 script-src 结构与预期不一致，无法放行登录页脚本');
  return csp.replace(SCRIPT_SRC_PREFIX, SCRIPT_SRC_PREFIX + "'sha256-" + LOGIN_SCRIPT_HASH + "' ");
}
function sendLogin(res, code, err, next, username) {
  return send(res, code, loginPage(err, next, username), {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': cspForLogin()
  });
}
function loginPage(err, next, username) {
  const style = [
    '*{box-sizing:border-box}',
    '[hidden]{display:none!important}',
    'body{margin:0;min-height:100vh;min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:24px 20px;background:#060810;background-image:radial-gradient(720px 420px at 12% -8%,rgba(99,102,241,.30),transparent 62%),radial-gradient(620px 420px at 100% 108%,rgba(34,211,238,.16),transparent 60%);color:#e9eefb;font:15px/1.6 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}',
    '.card{width:100%;max-width:380px;padding:34px 30px 28px;border-radius:24px;background:rgba(15,19,34,.72);border:1px solid rgba(255,255,255,.08);box-shadow:0 24px 60px rgba(0,0,0,.45);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px)}',
    '.brand{display:flex;flex-direction:column;align-items:center;text-align:center;margin-bottom:26px}',
    '.logo{width:60px;height:60px;border-radius:16px;box-shadow:0 8px 24px rgba(99,102,241,.35)}',
    'h1{margin:14px 0 4px;font-size:22px;font-weight:700;letter-spacing:.04em}',
    '.sub{margin:0;font-size:13px;color:#8b93a8}',
    '.field{position:relative}',
    '.field+.field{margin-top:12px}',
    '.field>svg{position:absolute;left:15px;top:50%;width:18px;height:18px;transform:translateY(-50%);color:#7d879e;pointer-events:none}',
    '.field input{width:100%;height:50px;padding:0 46px 0 44px;border-radius:14px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.05);color:#eef2ff;font-family:inherit;font-size:16px;outline:none;transition:border-color .18s,background .18s,box-shadow .18s}',
    '.field input::placeholder{color:#6f7890}',
    '.field input:focus{border-color:#22d3ee;background:rgba(34,211,238,.06);box-shadow:0 0 0 3px rgba(34,211,238,.16)}',
    '.field input:-webkit-autofill{-webkit-text-fill-color:#eef2ff;-webkit-box-shadow:0 0 0 1000px #12172a inset}',
    '.eye{position:absolute;right:5px;top:50%;transform:translateY(-50%);width:42px;height:42px;display:grid;place-items:center;padding:0;border:0;border-radius:10px;background:none;color:#7d879e;cursor:pointer}',
    '.eye:active{background:rgba(255,255,255,.06)}',
    '.eye svg{width:19px;height:19px}',
    '.rm-row{display:flex;align-items:center;justify-content:space-between;margin:6px 2px 0;min-height:44px}',
    '.rm{display:inline-flex;align-items:center;font-size:13px;color:#a7b0c4;cursor:pointer;user-select:none;-webkit-user-select:none}',
    '.rm input{width:17px;height:17px;margin:0 8px 0 0;accent-color:#22d3ee;cursor:pointer}',
    '.rm-hint{font-size:11.5px;color:#5c657b}',
    '.err{margin:0 0 14px;padding:10px 12px;border-radius:12px;background:rgba(248,113,113,.12);border:1px solid rgba(248,113,113,.28);color:#fca5a5;font-size:13px;line-height:1.5}',
    '.go{width:100%;height:50px;margin-top:16px;border:0;border-radius:14px;background:linear-gradient(120deg,#22d3ee,#6366f1);color:#04070d;font-family:inherit;font-size:16px;font-weight:700;letter-spacing:.08em;cursor:pointer;box-shadow:0 10px 24px rgba(34,211,238,.22),0 4px 12px rgba(99,102,241,.25);transition:transform .12s,opacity .18s}',
    '.go:active{transform:scale(.985)}',
    '.go:disabled{opacity:.65;cursor:default;transform:none}',
    '.foot{margin:20px 0 0;text-align:center;font-size:11.5px;letter-spacing:.18em;color:#5c657b}',
    '@media (max-width:420px){.card{padding:0 2px;background:none;border:0;box-shadow:none;backdrop-filter:none;-webkit-backdrop-filter:none}.brand{margin-bottom:30px}.logo{width:68px;height:68px;border-radius:18px}h1{font-size:24px}}',
    '@supports(padding:max(0px)){body{padding:max(24px,env(safe-area-inset-top)) 20px max(24px,env(safe-area-inset-bottom))}}'
  ].join('');
  const ico = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
  const fav = faviconUri();
  const favImg = fav !== 'data:,' ? '<img class="logo" src="' + fav + '" alt="">' : '';
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">' +
    '<meta name="theme-color" content="#060810">' +
    '<link rel="icon" href="' + fav + '"><title>登录 · 星海 FM</title>' +
    '<style>' + style + '</style></head><body>' +
    '<main class="card">' +
      '<div class="brand">' +
        favImg +
        '<h1>星海 FM</h1><p class="sub">登录后进入你的媒体库</p>' +
      '</div>' +
      '<form method="post" action="/__auth" id="f">' +
        '<input type="hidden" name="next" value="' + escHtml(safeNext(next)) + '">' +
        (err ? '<div class="err" role="alert">' + escHtml(err) + '</div>' : '') +
        '<div class="field">' +
          '<svg ' + ico + '><circle cx="12" cy="8" r="4"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/></svg>' +
          '<input id="u" type="text" name="user" placeholder="用户名" value="' + escHtml(username || '') + '" autocomplete="username" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="next" aria-label="用户名" required autofocus>' +
        '</div>' +
        '<div class="field">' +
          '<svg ' + ico + '><rect x="5" y="11" width="14" height="10" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>' +
          '<input id="p" type="password" name="pw" placeholder="密码" autocomplete="current-password" enterkeyhint="go" aria-label="密码" required>' +
          '<button type="button" class="eye" id="eye" aria-label="显示密码" aria-pressed="false">' +
            '<svg id="eyeOn" ' + ico + '><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/></svg>' +
            '<svg id="eyeOff" ' + ico + ' hidden><path d="M3 3l18 18"/><path d="M10.6 6.1A10 10 0 0 1 12 6c6 0 9.5 6 9.5 6a17 17 0 0 1-3.1 3.9M6.4 7.3A17 17 0 0 0 2.5 12s3.5 6 9.5 6c1.5 0 2.9-.4 4.1-1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>' +
          '</button>' +
        '</div>' +
        '<div class="rm-row"><label class="rm"><input type="checkbox" id="rm">记住密码</label><span class="rm-hint">仅保存在本机</span></div>' +
        '<button class="go" type="submit" id="go">登录</button>' +
      '</form>' +
      '<p class="foot">星海 FM · 本地有声书</p>' +
    '</main>' +
    '<script>' + LOGIN_SCRIPT + '</script></body></html>';
}

/* ── 扫描结果缓存 ──
 * 整库扫描要递归 readdir + 每个文件 stat（实测 2~3 秒，NAS 上几十秒）。以前只有 5 秒内存缓存，
 * 手机扫完、桌面进来、网页刷新、换个用户登录，每台设备每个账号都要各自重扫一遍。
 * 现在扫完就落到 fm.db 的 settings（键 scan:<库目录>，按目录共享，不区分用户），
 * 之后所有请求默认直接读缓存；只有前端点「重新扫描」才带 refresh=1 真的走盘。 */
const scanCache = new Map();   // settings 的反序列化结果，省掉每次请求的 JSON.parse

function scanKey(root) { return 'scan:' + DB.libRootKey(root); }

/* 内存层用 settings 里的小时间戳（scan:<库>:at）校验：桌面主进程和这里共用同一个 fm.db，
   一端重新扫描后，另一端的常驻内存缓存也要能跟上，否则会一直返回旧结果直到重启进程 */
function readScanCache(root) {
  const k = scanKey(root);
  let stamp = '';
  try { stamp = DB.getSetting(db, k + ':at', ''); } catch (e) { return null; }
  const mem = scanCache.get(k);
  if (mem && stamp && String(mem.scannedAt) === stamp) return mem;
  let raw = '';
  try { raw = DB.getSetting(db, k, ''); } catch (e) { return null; }
  if (!raw) { scanCache.delete(k); return null; }
  try {
    const data = JSON.parse(raw);
    if (!data || !Array.isArray(data.files)) return null;
    scanCache.set(k, data);
    return data;
  } catch (e) { return null; }
}

function writeScanCache(root, data) {
  const k = scanKey(root);
  const at = data.scannedAt || Date.now();
  try {
    /* 新旧守卫：两次扫描交错时（A 先开始、B 后开始但先扫完），别让 A 的旧快照把 B 的新快照盖回去 */
    const prev = Number(DB.getSetting(db, k + ':at', '0')) || 0;
    if (prev > at) return;
    DB.setSetting(db, k, JSON.stringify(data));
    DB.setSetting(db, k + ':at', String(at));
  } catch (e) { console.log('[scan] 写缓存失败：' + e.message); }
  scanCache.set(k, data);
}

/* 同一库同一时刻只允许一个 walk 在跑：多人同时点「重新扫描」时，后来的请求挂到同一个 Promise 上，
   不会在主机上叠出好几路 readdir + stat */
const scanInflight = new Map();

/* 库里移除后把它的扫描缓存一起清掉，别在 settings 里留几 MB 的孤儿行 */
function dropScanCache(root) {
  if (!root) return;
  const k = scanKey(root);
  scanCache.delete(k);
  try { DB.setSetting(db, k, ''); DB.setSetting(db, k + ':at', ''); } catch (e) {}
}

async function walkAndCache(root) {
  const out = [];
  /* 同 main.js：先收集文件，再 8 路并发 stat，别一个文件一个 stat 串着等 */
  const pending = [];
  const images = [];
  const STAT_CONC = 8;
  let rootOk = true;          // 根目录这一层 readdir 是否成功（下面据此决定能不能落盘）
  async function walk(dir, prefix, depth) {
    let list;
    try { list = await fsp.readdir(dir, { withFileTypes: true }); }
    catch (e) { if (depth === 1) rootOk = false; return; }
    for (const ent of list) {
      if (SKIP_DIR.test(ent.name)) continue;
      const rel = prefix ? prefix + '/' + ent.name : ent.name;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (depth < MAX_DEPTH) await walk(abs, rel, depth + 1);
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).slice(1).toLowerCase();
        if (!MEDIA_EXT.has(ext)) {
          if (POSTER_EXT.has(ext)) images.push({ rel, name: ent.name, ext });
          continue;
        }
        pending.push({ rel, name: ent.name, ext, depth, abs, size: 0, mtime: 0 });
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

/* 网盘库：递归调 /api/fs/list，产出与本地扫描同结构的快照。
   root 用 libs.path（alist:<libId>），所以缓存键 / 元数据键与本地库天然隔离。
   失败时不写缓存，交给 scanFolder 回退到旧快照（stale）。 */
async function alistWalkAndCache(lib, onProgress) {
  /* 共享副本用源库 id 取凭据，否则副本永远报未配置 */
  const cfg = ALIST.readConfig(db, alistOwnerId(lib));
  if (!cfg) throw ALIST.alistError('ALIST_UNCONFIGURED', '网盘库未配置连接', 502);
  const data = await ALIST.scanFolderAlist(lib, cfg, {
    mediaExt: MEDIA_EXT, skipDir: SKIP_DIR,
    /* 网盘目录层级比本地深：至少放到 8 层，向上一层一层的「分类/年份/专辑/CD」 */
    maxDepth: Math.max(Number(MAX_DEPTH) || 6, 8),
    onProgress: onProgress
  });
  writeScanCache(lib.path, data);
  return data;
}

/* 播放取链：校验 rel 在扫描快照内 → 用服务端 token 换 raw_url。
   浏览器拿到的只有 raw_url 里的临时 sign，不接触 OpenList 凭据。
   顺带把 size/mtime 带回来：转码缓存 key 要它，直链里的临时签名不能进 key。 */
async function alistResolve(lib, rel) {
  const cfg = ALIST.readConfig(db, alistOwnerId(lib));
  if (!cfg) throw ALIST.alistError('ALIST_UNCONFIGURED', '网盘库未配置连接', 502);
  const safe = ALIST.normalizeRel(rel);
  const snap = readScanCache(lib.path);
  /* 快照缺失也要拒绝：只靠 normalizeRel 挡不干净，否则未扫描 / 缓存被清时
     可以拿任意网盘路径让服务端换直链（绕过「必须在扫描结果中」） */
  const entry = snap && Array.isArray(snap.files)
    ? snap.files.find(function (f) { return f.rel === safe; })
    : null;
  if (!entry) throw ALIST.alistError('NOT_FOUND', '文件不在扫描结果中，请先扫描资源库', 404);
  const base = String(cfg.base || lib.basePath || '/');
  /* 按「库 + rel」缓存换链结果：起播的并发 Range、拖动进度条的重发都不再每次都打
     OpenList /api/fs/get；只看净结果，别把整份 data 留在内存里 */
  const cacheKey = alistOwnerId(lib) + '|' + safe;
  const r = await ALIST.cachedLookup(cacheKey, function () {
    return ALIST.withToken(cfg, {}, function (token) {
      return ALIST.getFile(cfg, token, ALIST.joinPath(base, safe), {});
    }).then(function (file) {
      return { rawUrl: file.rawUrl, size: Number(file.size) || 0 };
    });
  });
  return {
    url: r.rawUrl,
    size: Number(r.size) || Number(entry.size) || 0,
    mtime: Number(entry.mtime) || 0
  };
}
async function alistRawUrl(lib, rel) {
  const r = await alistResolve(lib, rel);
  return r.url;
}
const ALIST_ERR_TEXT = {
  ALIST_UNCONFIGURED: '网盘库未配置连接',
  ALIST_UNREACHABLE: '网盘暂时不可用',
  ALIST_AUTH_FAILED: '网盘凭据已失效',
  ALIST_TIMEOUT: '网盘响应超时',
  BAD_ENCODING: '网盘路径编码异常',
  NOT_FOUND: '文件不在扫描结果中，请重新扫描',
  NO_DIRECT_LINK: '上游未返回直链',
  BAD_RAW_HOST: '直链域名不在白名单',
  BAD_PATH: '文件路径非法'
};
function sendAlistError(res, e) {
  const code = (e && e.code) || 'ALIST_UNREACHABLE';
  console.warn('[alist] ' + code);
  return send(res, (e && e.status) || 502,
    JSON.stringify({ error: { code: code, message: ALIST_ERR_TEXT[code] || '网盘播放失败' } }),
    { 'content-type': 'application/json; charset=utf-8' });
}

/* 等别人那次 walk 最多等这么久：NAS 掉线、目录卡死时不能让后来的请求一起挂死。
   超时先把手里的旧缓存回给客户端，后台那次 walk 跑完仍然会落盘。
   10 分钟：网盘库逐层列目录很慢，几万文件扫半小时也正常；前端会轮询
   /api/scan/progress 显示进度，用户不会以为卡死。 */
const SCAN_WAIT_MS = 600000;

function withTimeout(p, ms) {
  return new Promise(function (resolve, reject) {
    const t = setTimeout(function () {
      const e = new Error('扫描超时'); e.code = 'ETIMEDOUT'; reject(e);
    }, ms);
    p.then(function (v) { clearTimeout(t); resolve(v); }, function (e) { clearTimeout(t); reject(e); });
  });
}

/* 卡死的 walk（磁盘拔了、SMB 会话挂了）超过这个时间就放弃，重新起一次，
   否则手动「重新扫描」也会永远挂在那个永远不结束的 Promise 上 */
const SCAN_STALE_MS = 5 * 60 * 1000;

/* 网盘扫描进度：/api/scan 是一次长请求，前端并发轮询这个内存表画进度。
   每个库一条；扫描结束后只把 running 置 false，保留最后一次数字。 */
const scanProgress = new Map();
function setScanProgress(root, patch) {
  const cur = scanProgress.get(root) || { running: false, dirs: 0, files: 0, startedAt: 0, at: 0 };
  scanProgress.set(root, Object.assign(cur, patch, { at: Date.now() }));
}
function readScanProgress(root) {
  return scanProgress.get(root) || { running: false, dirs: 0, files: 0, startedAt: 0, at: 0 };
}

/* opts.refresh = true 时跳过缓存重新走盘（前端「重新扫描」） */
async function scanFolder(root, opts) {
  const o = opts || {};
  const cached = readScanCache(root);
  if (!o.refresh && cached) return cached;
  const k = scanKey(root);
  const isAlist = !!(o.lib && o.lib.type === 'alist');
  let rec = scanInflight.get(k);
  if (rec && Date.now() - rec.at > SCAN_STALE_MS) {
    console.log('[scan] 上一次扫描卡住超过 5 分钟，丢弃重来');
    scanInflight.delete(k);
    rec = null;
  }
  if (!rec) {
    const entry = { at: Date.now(), p: null };
    const walker = isAlist
      ? alistWalkAndCache(o.lib, function (p) {
        setScanProgress(root, { running: true, dirs: p.dirs, files: p.files });
      })
      : walkAndCache(root);
    entry.p = walker.then(function (data) {
      setScanProgress(root, { running: false, dirs: data.dirs || 0, files: (data.files || []).length });
      return data;
    }, function (err) {
      const cur = readScanProgress(root);
      setScanProgress(root, { running: false, dirs: cur.dirs, files: cur.files });
      throw err;
    }).finally(function () {
      /* 只清自己这一条：被判定卡死而替换掉的旧 walk 结束时不能把新的删掉 */
      if (scanInflight.get(k) === entry) scanInflight.delete(k);
    });
    scanInflight.set(k, entry);
    if (isAlist) setScanProgress(root, { running: true, dirs: 0, files: 0, startedAt: Date.now() });
    rec = entry;
  }
  try {
    return await withTimeout(rec.p, SCAN_WAIT_MS);
  } catch (err) {
    const timedOut = !!(err && err.code === 'ETIMEDOUT');
    /* 超时 / 这次 walk 失败：有旧缓存就先给旧的，别让请求一直挂着。
       失败要单独标出来：后台已经挂了，界面不能把它当成「扫描完成」。 */
    if (cached) {
      console.log('[scan] ' + (timedOut
        ? '扫描超过 ' + Math.round(SCAN_WAIT_MS / 1000) + ' 秒，先回上次结果；后台扫完会自动落盘'
        : '扫描失败（' + ((err && err.code) || (err && err.message) || 'unknown') + '），先回上次结果'));
      return Object.assign({}, cached, {
        stale: true,
        failed: !timedOut,
        error: timedOut ? '' : String((err && err.code) || 'SCAN_FAILED')
      });
    }
    if (timedOut) {
      /* 连缓存都没有（第一次扫这么大的库）：不能说「扫描失败」，
         后台那次 walk 还在跑，扫完会落盘，再问一次就读到了 */
      const e2 = new Error('库太大，第一次扫描还没跑完；它会在后台继续，稍后再点「重新扫描」就能看到结果');
      e2.code = 'ESCANNING';
      throw e2;
    }
    throw err;
  }
}

/* ── 目录自动监听（chokidar）──
   只监听用户在库设置里打开的库（watch=1），命中变化后防抖 + 最短间隔节流重扫，
   推进扫描缓存时间戳；手机端前台每 60 秒检查一次（js/app.js），无需 SSE。 */
const libWatcher = createWatcher({
  scan: function (root) { return scanFolder(root, { refresh: true }); }
});
function syncWatchers() {
  try {
    libWatcher.setRoots(DB.listWatchLibs(db).map(function (l) {
      return { id: l.id, path: l.path, watch: 1 };
    }));
  } catch (e) {
    console.warn('[watch] 同步监听失败：' + ((e && e.message) || e));
  }
}
let watchTick = 0;   /* 60 秒对账定时器（桌面 App 改 watch 时也能跟上） */

function parseRange(header, size) {
  const m = /^bytes=([0-9]*)-([0-9]*)$/.exec(String(header || '').trim());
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
  if (start >= size || start > end) return 'bad';
  return { start: start, end: end };
}

async function serveMedia(req, res, rel, root) {
  /* 只放媒体文件：这个接口能顺着资源库根目录读任意路径，
     不挡扩展名就等于「登录后可以读整台机器的任意文件」（config.json、id_rsa……） */
  const ext = path.extname(rel).slice(1).toLowerCase();
  if (!MEDIA_EXT.has(ext)) return send(res, 404, 'not found');

  let file;
  try { file = inside(root, rel); } catch (e) { return send(res, 403, 'forbidden'); }
  let st;
  try { st = await fsp.stat(file); } catch (e) { return send(res, 404, 'not found'); }
  if (!st.isFile()) return send(res, 404, 'not found');

  res.__media = true;
  sendRangeFile(req, res, file, st);
}

/* 媒体与转码缓存共用：Range 直读 + 禁浏览器磁盘缓存。
   之前试过 private, max-age=3600 想让 seek 复用已下载区间，结果 Chrome 会把缓冲到的
   每一段都写进自己的磁盘缓存（实测播 15 秒写 22MB），盘一慢或被杀软扫一遍，
   视频就「播几秒开始转圈」。局域网/本机重新拉一遍本来就是毫秒级，换来的风险不值当。 */
function sendRangeFile(req, res, file, st, extra) {
  res.__media = true;
  const h = extra || {};
  const head = Object.assign({
    'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'accept-ranges': 'bytes',
    'cache-control': 'no-store'
  }, h);
  let range = parseRange(req.headers.range, st.size);
  /* If-Range：客户端断点续传时会带上拿到的 ETag。文件被换过（ETag 对不上）
     就不能再续，否则两段不同版本的字节会拼成一个坏包——整包重发。 */
  const ifRange = String(req.headers['if-range'] || '');
  if (range && ifRange && ifRange !== String(head.etag || '')) range = null;
  if (range === 'bad') return send(res, 416, null, Object.assign({}, head, { 'content-range': 'bytes */' + st.size }));
  if (!range) {
    res.writeHead(200, Object.assign({}, head, { 'content-length': st.size }));
    return pipeFile(file, res);
  }
  res.writeHead(206, Object.assign({}, head, {
    'content-length': range.end - range.start + 1,
    'content-range': 'bytes ' + range.start + '-' + range.end + '/' + st.size
  }));
  pipeFile(file, res, { start: range.start, end: range.end });
}

/* ── 转码缓存：flv 转出来的 mp4 放在数据库旁边 ── */
function tcDir() {
  return path.join(path.dirname(dataFilePath()), 'tc');
}

/* 只认 transcode.js 生成的 40 位 sha1 + 目标扩展名，再在缓存目录内二次确认 */
async function serveTc(req, res, name) {
  if (!TC.NAME_RE.test(name)) return send(res, 404, 'not found');
  const file = path.join(tcDir(), name);
  if (path.dirname(path.normalize(file)) !== path.normalize(tcDir())) return send(res, 403, 'forbidden');
  let st;
  try { st = await fsp.stat(file); } catch (e) { return send(res, 404, 'not found'); }
  if (!st.isFile()) return send(res, 404, 'not found');
  sendRangeFile(req, res, file, st);
}

/* ── 字幕：服务端缓存与路由辅助 ───────────────────────────────
 * 缓存目录和 tc/ 一样放在数据库旁边（fm.db 同级 subs/），不往用户媒体目录写东西。
 * 字幕文件不进扫描结果（MEDIA_EXT 里没有 srt/ass），只有播放时按需列同目录。 */
function subsDir() {
  return path.join(path.dirname(dataFilePath()), 'subs');
}

/* 字幕相对路径只允许普通段：不接受绝对路径、..、空段、NUL */
function cleanSubRel(v) {
  const rel = String(v || '').replace(/\\/g, '/').replace(/^(\.\/)+/, '');
  if (!rel || rel.length > 1000 || rel.indexOf('\0') >= 0 || rel.startsWith('/')) throw new Error('bad rel');
  const segs = rel.split('/');
  if (segs.some(function (s) { return !s || s === '.' || s === '..'; })) throw new Error('bad rel');
  return rel;
}

function subFileUrl(libId, rel) {
  return '/api/sub/file?libId=' + encodeURIComponent(libId || '') + '&rel=' + encodeURIComponent(rel);
}

function subCacheJson(libId, c) {
  return {
    id: 'cache:' + c.file, name: c.name, ext: c.ext, lang: c.lang || '',
    label: c.label || ASSUBS.labelFor(c.lang), source: 'cache', provider: c.provider || '',
    providerId: String(c.providerId || ''),
    url: '/api/sub/file?libId=' + encodeURIComponent(libId || '') + '&src=cache&f=' + encodeURIComponent(c.file)
  };
}

function subLabelDesc(f) {
  return {
    id: 'local:' + f.rel, name: f.name, ext: f.ext, lang: f.lang || '',
    label: f.label || ASSUBS.labelFor(f.lang), source: 'local',
    forced: !!f.forced, default: !!f.default, url: subFileUrl(f.libId, f.rel)
  };
}

function sendSubFile(res, name, text) {
  const ext = ASSUBS.extOf(name);
  const ct = ext === 'vtt' ? 'text/vtt; charset=utf-8'
    : ((ext === 'ass' || ext === 'ssa') ? 'text/x-ssa; charset=utf-8' : 'application/x-subrip; charset=utf-8');
  return send(res, 200, String(text || ''), { 'content-type': ct, 'cache-control': 'no-store' });
}

function subFail(res, e) {
  const code = (e && e.code) || 'SUB_ERROR';
  const status = (e && e.status) || 502;
  const msg = (e && e.message) || '字幕服务暂不可用';
  return send(res, status, JSON.stringify({ error: { code: code, message: msg } }),
    { 'content-type': 'application/json; charset=utf-8' });
}

/* 网盘库字幕目录列表：60 秒缓存，避免同目录连播每集都打一次网盘 API */
const alistSubDirCache = new Map();
/* 同一条视频的自动下载请求只跑一份，并发进来一起等结果，别重复消耗字幕源配额 */
const subAutoInflight = new Map();
async function alistSubNames(lib, dirRel) {
  const cfg = ALIST.readConfig(db, alistOwnerId(lib));
  if (!cfg) return [];
  const base = String(cfg.base || lib.basePath || '/');
  const dirPath = ALIST.joinPath(base, dirRel === '.' ? '' : dirRel);
  const ck = alistOwnerId(lib) + '|' + dirPath;
  const hit = alistSubDirCache.get(ck);
  if (hit && Date.now() - hit.at < 60000) return hit.names;
  const r = await ALIST.withToken(cfg, {}, function (token) { return ALIST.listDir(cfg, token, dirPath, {}); });
  const names = (r.items || []).filter(function (x) { return x && !x.is_dir && x.name; }).map(function (x) { return String(x.name); });
  alistSubDirCache.set(ck, { at: Date.now(), names: names });
  if (alistSubDirCache.size > 128) {
    const now = Date.now();
    for (const [k, v] of alistSubDirCache) if (now - v.at > 60000) alistSubDirCache.delete(k);
  }
  return names;
}

/* 同目录同名发现：本地库读盘，网盘库列目录 */
async function discoverLocalSubs(lib, dirRel, videoName) {
  const names = [];
  if (lib.type === 'alist') {
    try { (await alistSubNames(lib, dirRel)).forEach(function (n) { names.push(n); }); } catch (e) {}
  } else {
    try {
      const dirAbs = dirRel === '.' ? path.normalize(lib.path) : inside(lib.path, dirRel);
      const ents = await fsp.readdir(dirAbs, { withFileTypes: true });
      ents.forEach(function (x) { if (x.isFile()) names.push(x.name); });
    } catch (e) {}
  }
  return ASSUBS.findLocalSubs(names, videoName).map(function (f) {
    return Object.assign({ libId: lib.id, rel: (dirRel === '.' ? '' : dirRel + '/') + f.name }, f);
  });
}

/* 缓存目录里的文件读取（路径二次确认只在 subs/ 下） */
function subCachePath(file) {
  if (!/^[a-f0-9]{40}\.(srt|ass|ssa|vtt)$/.test(String(file || ''))) return '';
  const dir = subsDir();
  const full = path.join(dir, file);
  if (path.dirname(path.normalize(full)) !== path.normalize(dir)) return '';
  return full;
}

/* ── 安卓在线更新：扫描 out/ 下的 APK ─────────────────────────
 * 手机连的就是这台机器，没必要再引第三方更新服务：npm run dist:apk 的产物留在 out/，
 * 这里按版本号挑最新的那个发出去。文件名白名单同时用于版本发现和下载，
 * 避免有人顺着 out/ 读别的文件。
 * 约定：构建脚本先写 .part 再改名（见 tools/build-apk.js），所以扫到的一定是完整包；
 * 这里再按体积兜一道，半截文件不会当成新版本推给手机。 */
const APP_UPDATE_DIR = path.join(APP_ROOT, 'out');
const APK_NAME_RE = /^XinghaiFM-(\d+\.\d+\.\d+)(?:-(debug|release))?\.apk$/;
const APK_MIN_SIZE = 100 * 1024;

/* 与 android/app/build.gradle.kts 的 versionCode 公式保持一致 */
function versionCodeOf(v) {
  const p = String(v).split('.');
  return (parseInt(p[0], 10) || 0) * 10000 + (parseInt(p[1], 10) || 0) * 100 + (parseInt(p[2], 10) || 0);
}

/* 取版本号最大的包（同版本 release 优先）；out/ 不存在或没有可用包时返回 null */
async function latestApk() {
  let names;
  try { names = await fsp.readdir(APP_UPDATE_DIR); } catch (e) { return null; }
  const list = [];
  for (let i = 0; i < names.length; i++) {
    const m = APK_NAME_RE.exec(names[i]);
    if (m) list.push({ name: names[i], version: m[1], code: versionCodeOf(m[1]), release: m[2] === 'release' ? 1 : 0 });
  }
  list.sort(function (a, b) { return (b.code - a.code) || (b.release - a.release); });
  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    let st;
    try { st = await fsp.stat(path.join(APP_UPDATE_DIR, it.name)); } catch (e) { continue; }
    if (!st.isFile() || st.size < APK_MIN_SIZE) continue;
    const mtime = Math.round(st.mtimeMs);
    return {
      name: it.name, version: it.version, code: it.code,
      size: st.size, mtime: mtime,
      /* 强 ETag：断点续传的 If-Range 比对用，弱校验不能用于范围请求 */
      etag: '"' + st.size + '-' + mtime + '"'
    };
  }
  return null;
}

/* 读文件并把内容写到响应里。
 * 关键点：浏览器（尤其拖进度条时）会中断前一个 Range 请求，pipe 不会自动停掉读流，
 * 于是那条流会一路读到文件尾——几次 seek 就叠出好几条全量读，磁盘/CPU 一满，播放就开始顿。 */
function pipeFile(file, res, opts) {
  const stream = opts ? fs.createReadStream(file, opts) : fs.createReadStream(file);
  const t0p = Date.now();
  let bytes = 0;
  stream.on('data', function (c) { bytes += c.length; });
  const kill = () => { try { stream.destroy(); } catch (e) {} };
  res.on('close', function () {
    kill();
    /* 媒体流的「总时长」就是一直传到浏览器不再要为止，所以记吞吐、不记耗时；
       0 字节说明请求一进来就断了（多半是客户端取消，不必紧张） */
    if (DEBUG_REQ) {
      const ms = Math.max(1, Date.now() - t0p);
      console.log('[media] 发 ' + (bytes / 1048576).toFixed(1) + 'MB / ' + ms + 'ms（' +
        (bytes / 1048576 / (ms / 1000)).toFixed(1) + 'MB/s，起 ' + (opts ? opts.start : 0) + '）');
    }
  });
  res.on('error', kill);
  /* 读流一失败就静默 destroy，前端只会看到「空响应 / 播放失败」。
     macOS 上 launchd 拉起的进程读网络卷常被 TCC 挡成 EPERM：能 stat 到大小，一读就报
     Operation not permitted，补一句日志才好定位。 */
  stream.on('error', (e) => {
    const code = (e && e.code) || '';
    console.log('[media] 读取失败 ' + file + ' · ' + (code || e));
    if (code === 'EPERM' || code === 'EACCES') {
      console.log('  ↑ 权限不足：若是 NAS/网络卷，多半是运行服务的进程没有「完全磁盘访问权限」');
    }
    try { res.destroy(); } catch (err) {}
  });
  stream.pipe(res);
}

/* ── 一次性：设置 / 校验口令 ── */
/* 管道和交互都能用：行先到就先缓存，问到的时候再取 */
const stdinLines = [];
const stdinWaiters = [];
const stdinRL = require("node:readline").createInterface({ input: process.stdin, output: process.stdout });
stdinRL.on("line", function (line) {
  const w = stdinWaiters.shift();
  if (w) w(line); else stdinLines.push(line);
});
function ask(question) {
  process.stdout.write(question);
  if (stdinLines.length) return Promise.resolve(stdinLines.shift());
  return new Promise(function (resolve) { stdinWaiters.push(resolve); });
}
if (CLI) {
  (async function () {
    const act = CLI.action;
    if (act === 'list') {
      const us = DB.listUsers(db);
      if (!us.length) console.log('（没有用户）');
      us.forEach(function (u) { console.log('  ' + (u.role === 'admin' ? '*' : ' ') + ' ' + u.username + '  [' + u.role + ']'); });
      process.exit(0);
    }
    if (act === 'add') {
      if (!CLI.name) { console.error('用法：--add-user <name> [口令]'); process.exit(1); }
      const uErr = DB.usernameError(CLI.name);
      if (uErr) { console.error(uErr); process.exit(1); }
      if (DB.findUser(db, CLI.name)) { console.error('用户已存在：' + CLI.name); process.exit(1); }
      let pw = CLI.pw;
      if (!pw) { pw = await ask('设置密码（会显示在屏幕上）：'); const again = await ask('再输入一次确认：'); if (pw !== again) { console.error('两次输入不一致'); process.exit(1); } }
      const pErr = DB.passwordError(CLI.name, pw);
      if (pErr) { console.error(pErr); process.exit(1); }
      const u = DB.addUser(db, { username: CLI.name, role: 'user', password: pw });
      console.log('✓ 已添加用户：' + u.username);
      process.exit(0);
    }
    if (act === 'remove') {
      const u = DB.findUser(db, CLI.name);
      if (!u) { console.error('用户不存在：' + CLI.name); process.exit(1); }
      DB.removeUser(db, u.id);
      console.log('✓ 已删除用户：' + u.username);
      process.exit(0);
    }
    const u = DB.findUser(db, CLI.name);
    if (!u) { console.error('用户不存在：' + CLI.name); process.exit(1); }
    let pw = CLI.pw;
    if (act === 'check') {
      if (!pw) pw = await ask('输入要校验的密码：');
      const ok = DB.checkPassword(u, pw);
      console.log(ok ? '✓ 密码正确' : '✗ 密码不正确');
      process.exit(ok ? 0 : 1);
    }
    if (act === 'setpw') {
      if (!pw) { pw = await ask('设置新密码（会显示在屏幕上）：'); const again = await ask('再输入一次确认：'); if (pw !== again) { console.error('两次输入不一致'); process.exit(1); } }
      const pErr = DB.passwordError(u.username, pw);
      if (pErr) { console.error(pErr); process.exit(1); }
      DB.setUserPassword(db, u.id, pw);
      console.log('✓ 已修改密码：' + u.username);
      process.exit(0);
    }
    process.exit(0);
  })();
  return;                     // 命令行模式下不要继续起服务
}
if (DB.countUsers(db) === 0) {
  console.error([
    '还没有任何用户：',
    '  node tools/init-db.js                      # 迁移旧配置 / 生成 admin',
    '  node tools/serve.js --add-user 用户名 密码   # 或直接加用户',
    ''
  ].join(String.fromCharCode(10)));
  process.exit(1);
}

/* css/js 的内容指纹：只有这些文件变了才变，用作 index.html 里 ?v= 的版本号，
   免得改完样式还要用户手动清 WebView 缓存才看得到 */
async function assetsVersion() {
  const h = crypto.createHash('sha1');
  for (const dir of ['css', 'js']) {
    const names = (await fsp.readdir(path.join(APP_ROOT, dir))).sort();
    for (const n of names) {
      if (!/\.(css|js)$/i.test(n)) continue;
      h.update(n).update(await fsp.readFile(path.join(APP_ROOT, dir, n)));
    }
  }
  return h.digest('hex').slice(0, 8);
}

/* ── 诊断：正常不吭声，出问题时能有据可查 ────────────────────────
 * 1) 事件循环停顿：Node 被同步操作卡住时，视频流也会跟着断，一眼能看出来
 * 2) 慢请求：超过 3 秒的请求打一行（含媒体 Range）
 * 3) FM_DEBUG=1：把媒体/进度这类关键请求逐条打出来，用来对时间线
 */
const DEBUG_REQ = /^(1|true|yes)$/i.test(String(process.env.FM_DEBUG || ''));
let lastTick = Date.now();
setInterval(function () {
  const now = Date.now();
  const lag = now - lastTick - 1000;
  lastTick = now;
  if (lag > 300) console.log('[lag] 事件循环停顿 ' + lag + 'ms');
}, 1000).unref();

async function handleRequest(req, res) {
  let u;
  try { u = new URL(req.url, 'http://localhost'); } catch (e) { return send(res, 400, 'bad request'); }
  let p;
  try { p = decodeURIComponent(u.pathname); } catch (e) { return send(res, 400, 'bad request'); }
  const ip = (req.socket.remoteAddress || '').replace('::ffff:', '');
  reqOf.set(res, req);
  const t0 = Date.now();
  res.on('close', function () {
    if (res.__media) return;                 /* 媒体流自己记（它的总时长=传输时长，不是耗时） */
    const ms = Date.now() - t0;
    const label = req.method + ' ' + u.pathname;
    if (ms > 3000) console.log('[slow] ' + label + ' ' + res.statusCode + ' ' + ms + 'ms');
    else if (DEBUG_REQ && /^\/api\/(media|progress|meta|scan|ticket|covers)/.test(u.pathname)) {
      console.log('[req] ' + label + ' ' + res.statusCode + ' ' + ms + 'ms' + (req.headers.range ? ' range=' + req.headers.range : ''));
    }
  });

  /* 跨源只放行桌面端（fm://app，靠 Bearer 不带 cookie）；同源请求本来就不需要 ACAO */
  const origin = String(req.headers.origin || '');
  if (origin === 'fm://app') {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Fm-Lib');
    /* 滑动续期的新 token 走响应头下发，跨源时得显式放行，否则桌面端读不到 */
    res.setHeader('Access-Control-Expose-Headers', 'x-fm-token');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  }
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  /* 桌面端登录：用户名 + 密码换长期 token */
  if (p === '/api/login' && req.method === 'POST') {
    const body = await readBody(req, MAX_LOGIN_BODY);
    if (body === null) { req.destroy(); return; }
    let username = '', pw = '';
    try { const j = JSON.parse(body || '{}'); username = j.username || j.user || ''; pw = j.password || ''; } catch (e) {}
    if (!writeAllowed(ip, 3, 'login')) return send(res, 429, '尝试过多，请稍后再试');
    const key = failKey(username);
    const lock = lockedFor(key);
    if (lock) return send(res, 429, '尝试过多，请 ' + lock + ' 秒后再试');
    if (NO_AUTH) { const fu = DB.getUser(db, DB.firstUserId(db) || ''); const t0 = Math.floor(Date.now() / 1000); return json(res, { token: fu ? makeToken(t0, t0 + SESSION_ABS, fu.id, fu.token_version) : '' }); }
    const user = DB.findUser(db, username);
    if (!(await loginPasswordOk(user, pw))) { noteFail(key); return send(res, 401, '用户名或密码不正确'); }
    /* 密码正确但账号被禁用：明确提示；提示放在密码校验之后，避免账号枚举 */
    if (user.disabled) return send(res, 403, '账号已被禁用');
    fails.delete(key);
    upgradeHash(user, pw);
    DB.touchLogin(db, user.id);
    res.appendHeader('set-cookie', uidCookie(user.id));
    const nowSec = Math.floor(Date.now() / 1000);
    return json(res, { token: makeToken(nowSec, nowSec + SESSION_ABS, user.id, user.token_version), uid: user.id, username: user.username });
  }

  if (!NO_AUTH && p === '/__auth') {
    if (req.method === 'POST') {
      const body = await readBody(req, MAX_LOGIN_BODY);
      if (body === null) { req.destroy(); return; }
      const form = new URLSearchParams(body);
      const username = form.get('user') || '';
      const pw = form.get('pw') || '';
      const next = safeNext(form.get('next'));
      if (!writeAllowed(ip, 3, 'login')) return sendLogin(res, 429, '尝试过多，请稍后再试', next, username);
      const key = failKey(username);
      const lock = lockedFor(key);
      if (lock) return sendLogin(res, 429, '尝试过多，请 ' + lock + ' 秒后再试', next, username);
      const user = DB.findUser(db, username);
      if (!(await loginPasswordOk(user, pw))) {
        noteFail(key);
        return sendLogin(res, 401, '用户名或密码不正确', next, username);
      }
      if (user.disabled) return sendLogin(res, 403, '账号已被禁用', next, username);
      fails.delete(key);
      upgradeHash(user, pw);
      DB.touchLogin(db, user.id);
      const nowSec = Math.floor(Date.now() / 1000);
      res.writeHead(302, {
        'set-cookie': [sessionCookie(makeToken(nowSec, nowSec + SESSION_ABS, user.id, user.token_version)), uidCookie(user.id)],
        'location': next
      });
      return res.end();
    }
    return sendLogin(res, 200, '', u.searchParams.get('next'), '');
  }
  /* 退出登录：清 cookie 后回登录页；--no-auth 时没有登录页，直接回首页 */
  if (p === '/__auth/logout') {
    res.writeHead(302, { 'set-cookie': [SESSION_COOKIE + '=; Path=/; Max-Age=0', 'fm_uid=; Path=/; Max-Age=0'], 'location': NO_AUTH ? '/' : '/__auth?out=1' });
    return res.end();
  }

  /* 微信小程序「业务域名」校验文件：https://<域名>/<name>.txt 必须免登录拿得到（GET 200 纯文本），
     放行在会话校验之前，文件来自 <root>/wx-verify/。只认单层字母数字文件名，不会读到别处 */
  const wxName = wxVerifyName(p);
  if (wxName) {
    if (req.method !== 'GET') return send(res, 405, 'method not allowed');
    let buf = null;
    try { buf = await fsp.readFile(path.join(WX_VERIFY_DIR, wxName)); } catch (e) {}
    if (!buf) return send(res, 404, 'not found');
    return send(res, 200, buf, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-cache' });
  }

  /* 会话来源：浏览器 cookie，或桌面端的 Authorization: Bearer；媒体/封面在没有会话时才用 ?t= 票据 */
  let sess = null, ticket = null, viaCookie = false;
  if (!NO_AUTH) {
    const ck = readSession(cookieOf(req, SESSION_COOKIE));
    sess = ck || readSession(bearerOf(req));
    viaCookie = !!ck;
    if (!sess) {
      /* 转码缓存也是媒体，用同一张 media 票据（<audio>/<video> 带不了 Authorization 头） */
      const scope = (p.indexOf('/api/media/') === 0 || p.indexOf('/api/tc/') === 0 || p === '/api/online/download' || p === '/api/xmly/stream' || p === '/api/yting/stream' || p.indexOf('/api/xm/playlist/') === 0)
        ? 'media'
        : (p.indexOf('/api/cover/') === 0 ? 'cover'
          : (p === '/api/alist/raw' ? 'alist'
            : ((p === '/api/sub/file' || p.indexOf('/api/sub/file/') === 0) ? 'sub' : '')));
      if (scope === 'alist') {
        /* Alist 票据额外绑定 libId + rel：一张票只能换一集 */
        ticket = readAlistTicket(u.searchParams.get('t'), u.searchParams.get('libId'), u.searchParams.get('rel'));
      } else if (scope) ticket = readTicket(u.searchParams.get('t'), scope);
    }
  }
  /* --no-auth：免密，但必须有用户（取第一个用户） */
  const uid = NO_AUTH ? DB.firstUserId(db) : (sess ? sess.uid : (ticket ? ticket.uid : null));
  if (!uid) {
    if (p.indexOf('/api/') === 0) return send(res, 401, 'unauthorized');
    res.writeHead(302, { 'location': '/__auth?next=' + encodeURIComponent(req.url || '/') });
    return res.end();
  }
  /* 让前端能同步拿到当前用户（用于本地缓存命名空间），no-auth 也补一份 */
  if (cookieOf(req, 'fm_uid') !== uid) { try { res.appendHeader('set-cookie', uidCookie(uid)); } catch (e) {} }
  /* 滑动续期：活跃就往后推，但不超过首次登录算起的硬上限。
     cookie 用 Set-Cookie；桌面端走 Bearer 拿不到 cookie，得在响应头里下发新 token，
     否则 iat 永远停在登录那一刻，7 天后天天用也会被踢下线。 */
  if (sess) {
    const tick = Math.floor(Date.now() / 1000);
    if (tick - sess.iat > REISSUE_AFTER) {
      const fresh = makeToken(tick, sess.abs, sess.uid, sess.ver);
      if (viaCookie) res.appendHeader('set-cookie', sessionCookie(fresh));
      else {
        res.setHeader('x-fm-token', fresh);
        res.setHeader('access-control-expose-headers', 'x-fm-token');
      }
    }
  }

  const me = DB.getUser(db, uid);
  if (p === '/api/me') {
    return json(res, { uid: uid, username: me ? me.username : '', role: me ? me.role : '' });
  }
  if (p === '/api/ticket') {
    /* 浏览器/APK 有会话 cookie：<audio>/<img> 同源请求会自带 cookie，URL 里不必挂票据；
       只有桌面端（fm://app + Bearer，没有 cookie）才需要换票据 */
    if (NO_AUTH || viaCookie) return json(res, { t: '', exp: 0, cookie: true });
    const want = u.searchParams.get('scope');
    const scope = want === 'cover' ? 'cover' : (want === 'alist' ? 'alist' : (want === 'sub' ? 'sub' : 'media'));
    const exp = Math.floor(Date.now() / 1000) + TICKET_TTL[scope];
    if (scope === 'alist') {
      const t = makeAlistTicket(uid, u.searchParams.get('libId'), u.searchParams.get('rel'), me ? me.token_version : 0);
      return json(res, { t: t, exp: exp, scope: scope });
    }
    return json(res, { t: makeTicket(uid, scope, me ? me.token_version : 0), exp: exp, scope: scope });
  }
  if (p === '/api/users') {
    /* 用户管理：仅管理员可见 / 可改；--no-auth 免密模式下没有真实身份，直接关掉 */
    if (NO_AUTH) return send(res, 403, '--no-auth 免密模式不支持用户管理');
    if (!me || me.role !== 'admin') return send(res, 403, '只有管理员可以管理用户');
    if (req.method === 'GET') return json(res, usersView());
    if (req.method !== 'POST') return send(res, 405, 'GET/POST only');
    if (!writeAllowed(ip)) return send(res, 429, 'too many writes');
    const body = await readBody(req, 8192);
    if (body === null) { req.destroy(); return; }
    let payload = null;
    try { payload = JSON.parse(body); } catch (e) { return send(res, 400, 'bad json'); }
    const act = String((payload && payload.action) || '');

    /* 新增用户：role 固定为普通用户（admin 只由初始化创建，避免界面上提权） */
    if (act === 'create') {
      const username = String((payload && payload.username) || '').trim();
      const password = String((payload && payload.password) || '');
      const libIds = Array.isArray(payload && payload.libIds) ? payload.libIds : [];
      const uErr = DB.usernameError(username);
      if (uErr) return send(res, 400, uErr);
      const pErr = DB.passwordError(username, password);
      if (pErr) return send(res, 400, pErr);
      if (DB.findUser(db, username)) return send(res, 409, '用户名已存在');
      let user = null;
      try { user = DB.addUser(db, { username: username, role: 'user', password: password }); }
      catch (e) {
        const msg = String((e && e.message) || '');
        /* findUser 与 addUser 之间不是原子的：并发建号会命中唯一约束，按重名处理 */
        if (/UNIQUE|constraint/i.test(msg)) return send(res, 409, '用户名已存在');
        return send(res, 400, '新增用户失败：' + (msg || '未知错误'));
      }
      /* 新建时可直接指定可访问的资源库：复用共享机制，给新用户物化只读副本。
         指派失败时把刚建的用户回滚，避免只建了半个账号。 */
      try {
        libIds.forEach(function (libId) {
          const lib = DB.getLib(db, uid, String(libId || ''));
          if (!lib || lib.shared_id) return;      /* 只允许指派当前管理员名下可编辑的库 */
          DB.addLibShareTarget(db, lib.id, user.id);
        });
        DB.syncUserSharedLibs(db, user.id);
      } catch (e) {
        console.log('[user] 建号后指派资源库失败，回滚用户「' + username + '」：' + ((e && e.message) || e));
        try { DB.removeUser(db, user.id); } catch (e2) { console.log('[user] 回滚失败：' + ((e2 && e2.message) || e2)); }
        return send(res, 500, '新增用户失败：指派资源库时出错');
      }
      console.log('[user] 新增「' + username + '」' + (libIds.length ? '，指派 ' + libIds.length + ' 个库' : ''));
      return json(res, { ok: true, users: usersView() });
    }

    /* 重置密码：走 DB.setUserPassword，token_version 自增，该用户所有旧会话/票据立即失效 */
    if (act === 'resetPassword') {
      const id = String((payload && payload.id) || '');
      const password = String((payload && payload.password) || '');
      const target = DB.getUser(db, id);
      if (!target) return send(res, 404, '用户不存在');
      const pErr = DB.passwordError(target.username, password);
      if (pErr) return send(res, 400, pErr);
      DB.setUserPassword(db, id, password);
      console.log('[user] 重置密码「' + target.username + '」');
      return json(res, { ok: true, users: usersView() });
    }

    /* 启用 / 禁用：禁用后 token_version 自增，已登录会话与票据立即失效 */
    if (act === 'setDisabled') {
      const id = String((payload && payload.id) || '');
      const disabled = !!(payload && payload.disabled);
      const target = DB.getUser(db, id);
      if (!target) return send(res, 404, '用户不存在');
      if (id === uid) return send(res, 400, '不能修改当前登录管理员自己的状态');
      if (disabled && !target.disabled && target.role === 'admin' && DB.countEnabledAdmins(db) <= 1) {
        return send(res, 400, '不能禁用最后一个可用管理员');
      }
      DB.setUserDisabled(db, id, disabled);
      console.log('[user] ' + (disabled ? '禁用' : '启用') + '「' + target.username + '」');
      return json(res, { ok: true, users: usersView() });
    }

    /* 删除：级联清理该用户的资源库、收藏与共享关系 */
    if (act === 'delete') {
      const id = String((payload && payload.id) || '');
      const target = DB.getUser(db, id);
      if (!target) return send(res, 404, '用户不存在');
      if (id === uid) return send(res, 400, '不能删除当前登录管理员自己');
      if (!target.disabled && target.role === 'admin' && DB.countEnabledAdmins(db) <= 1) {
        return send(res, 400, '不能删除最后一个可用管理员');
      }
      DB.removeUser(db, id);
      /* 被删用户的库不再监听：立即对账一次，停掉对应 watcher */
      syncWatchers();
      console.log('[user] 删除「' + target.username + '」');
      return json(res, { ok: true, users: usersView() });
    }

    return send(res, 400, 'unknown action');
  }
  /* Alist/OpenList 连接测试：只读（登录/列目录/取直链），不落库、不写网盘 */
  if (p === '/api/alist/test' && req.method === 'POST') {
    if (NO_AUTH) return send(res, 403, '--no-auth 免密模式不支持 Alist 配置');
    if (!me || me.role !== 'admin') return send(res, 403, '只有管理员可以配置 Alist');
    if (!writeAllowed(ip, 5, 'alist')) return send(res, 429, 'too many writes');
    const body = await readBody(req, 8192);
    if (body === null) { req.destroy(); return; }
    let payload = null;
    try { payload = JSON.parse(body); } catch (e) { return send(res, 400, 'bad json'); }
    const cfg = {
      host: String((payload && payload.host) || '').trim().replace(/\/+$/, ''),
      username: String((payload && payload.username) || ''),
      password: String((payload && payload.password) || ''),
      token: String((payload && payload.token) || ''),
      dirPassword: String((payload && payload.dirPassword) || ''),
      base: String((payload && payload.base) || '/'),
      cdn: normalizeAlistCdn(payload && payload.cdn) || ALIST.DEFAULT_CDN.slice()
    };
    if (!cfg.host) return send(res, 400, 'bad host');
    try {
      const out = await ALIST.probe(cfg);
      return json(res, out);
    } catch (e) {
      /* 日志只记错误码，绝不打印 token / sign / 密码 */
      return sendAlistError(res, e);
    }
  }
  /* 播放取链：服务端用 token 换 raw_url 再 302，媒体字节不经过 fm */
  if (p === '/api/alist/raw') {
    const lib = reqLib(uid, req, u);
    if (!lib || lib.type !== 'alist') return send(res, 404, 'not found');
    try {
      const raw = await alistRawUrl(lib, u.searchParams.get('rel') || '');
      return send(res, 302, '', { location: raw, 'cache-control': 'no-store' });
    } catch (e) { return sendAlistError(res, e); }
  }
  /* Alist/OpenList 连接配置：admin-only。凭据只进加密 settings，
     响应永远不回传 password/token 明文或密文，只给布尔与类型。 */
  if (p === '/api/alist/config') {
    if (NO_AUTH) return send(res, 403, '--no-auth 免密模式不支持 Alist 配置');
    if (!me || me.role !== 'admin') return send(res, 403, '只有管理员可以配置 Alist');
    const qId = String(u.searchParams.get('libId') || '');

    if (req.method === 'GET') {
      const l = alistOwnLib(uid, qId);
      if (!l) return send(res, 403, '网盘库不存在或不可查看');
      const pre = 'alist:' + l.id + ':';
      const cfg = ALIST.readConfig(db, l.id);
      let cdnHosts = ALIST.effectiveCdn([]);
      try {
        cdnHosts = ALIST.effectiveCdn(JSON.parse(DB.getSetting(db, pre + 'cdn', '[]') || '[]'));
      } catch (e) {}
      const credType = cfg ? (cfg.token ? 'token' : (cfg.password ? 'password' : '')) : '';
      return json(res, {
        id: l.id, name: l.name, type: 'alist', basePath: l.basePath || '/',
        host: String(DB.getSetting(db, pre + 'host', '') || ''),
        username: String(DB.getSetting(db, pre + 'user', '') || ''),
        base: String(DB.getSetting(db, pre + 'base', '/') || '/'),
        hasCredential: !!credType, credentialType: credType, configured: !!credType,
        cdnHosts: cdnHosts,
        /* 是否已连通由 /api/alist/test 现场探测，这里不缓存一个可能过期的结论 */
        status: { ok: !!credType, lastCheckAt: 0 }
      });
    }

    if (req.method === 'DELETE') {
      if (!writeAllowed(ip, 5, 'alist')) return send(res, 429, 'too many writes');
      const l = alistOwnLib(uid, qId);
      if (!l) return send(res, 403, '网盘库不存在或不可编辑');
      /* 只清凭据：库行保留，libView 会转成 missing，等管理员重新配置 */
      const oldCfg = ALIST.readConfig(db, l.id);
      ALIST.deleteConfig(db, l.id);
      invalidateAlistConfig(l.path, oldCfg && oldCfg.host);
      return json(res, { ok: true, view: libView(DB.getLib(db, uid, l.id)) });
    }

    if (req.method !== 'PUT') return send(res, 405, 'GET / PUT / DELETE only');
    if (!writeAllowed(ip, 5, 'alist')) return send(res, 429, 'too many writes');
    const bodyText = await readBody(req, 8192);
    if (bodyText === null) { req.destroy(); return; }
    let b = null;
    try { b = JSON.parse(bodyText); } catch (e) { return send(res, 400, 'bad json'); }
    if (!b || typeof b !== 'object') return send(res, 400, 'bad json');

    const id = String(b.libId || '').trim();
    const lib = id ? alistOwnLib(uid, id) : null;
    if (id && !lib) return send(res, 403, '网盘库不存在或不可编辑');
    const host = normalizeAlistHost(b.host);
    const base = normalizeAlistBase(b.base);
    const cdn = normalizeAlistCdn(b.cdn);
    if (!host) return send(res, 400, 'bad host');
    if (base === null) return send(res, 400, 'bad base');
    if (cdn === null) return send(res, 400, 'bad cdn');

    const old = lib ? ALIST.readConfig(db, lib.id) : null;
    /* 显式填了哪一侧就切到该模式，并清掉另一侧的旧值：否则 token 模式改密码后
       login() 仍优先用旧 token，新密码永远不生效。两侧都留空 = 沿用原值。 */
    const rawPw = String(b.password || '');
    const rawTk = String(b.token || '');
    const oldPw = old ? String(old.password || '') : '';
    const oldTk = old ? String(old.token || '') : '';
    const cfg = {
      host: host,
      username: b.username !== undefined ? String(b.username || '') : (old ? old.username : ''),
      password: rawPw || (rawTk ? '' : oldPw),
      token: rawTk || (rawPw ? '' : oldTk),
      dirPassword: String(b.dirPassword || '') || (old ? String(old.dirPassword || '') : ''),
      base: base, cdn: cdn
    };
    if (!cfg.token && !(cfg.username && cfg.password)) return send(res, 400, '缺少凭据：请填用户名密码或 token');

    const name = String(b.name || '').trim().slice(0, 40) || (lib ? lib.name : '网盘资源库');
    const libId = lib ? lib.id : newLibId();
    if (lib) {
      /* 定点更新：不删表重插，避免并发写互相覆盖，也不动共享副本的活动标记 */
      DB.setLibMeta(db, uid, libId, { name: name, path: 'alist:' + libId, type: 'alist', basePath: base, watch: 0 });
    } else {
      /* 只有新建才整份替换；共享副本非本人所有，不能当自己的库重插一遍 */
      const libs = DB.listLibs(db, uid).filter(function (l) { return !l.shared_id; }).map(function (l) {
        return { id: l.id, name: l.name, path: l.path, addedAt: l.addedAt, watch: l.watch, type: l.type, basePath: l.basePath };
      });
      libs.push({ id: libId, name: name, path: 'alist:' + libId, addedAt: Date.now(), watch: 0, type: 'alist', basePath: base });
      DB.replaceLibs(db, uid, libs, libId);
    }
    ALIST.saveConfig(db, libId, cfg);
    /* host 换了的话，旧 host 的内存 token 也要一起清 */
    if (old && old.host && old.host !== host) ALIST.clearTokenCache(old.host);
    invalidateAlistConfig('alist:' + libId, host);
    syncWatchers();
    console.log('[alist] ' + (lib ? '更新' : '新增') + '网盘库：' + name);
    return json(res, { ok: true, view: libView(DB.getLib(db, uid, libId)) });
  }
  if (p === '/api/config') {
    const libs = userLibs(uid);
    const lib = reqLib(uid, req, u);
    return json(res, {
      server: libs.length > 0, rootName: lib ? lib.name : '', multi: MULTI, libEdit: ALLOW_LIB_EDIT,
      /* auth=false 表示服务端跑在 --no-auth 免密模式：前端据此隐藏用户管理等需要真身份的功能 */
      auth: !NO_AUTH,
      /* 主机是否真的能监听（没装 chokidar 时前端隐藏开关，避免假成功） */
      watchAvailable: libWatcher.available,
      version: APP_VERSION, dirMode: lib ? DB.libDirMode(db, lib.path) : 'flat',
      dirGroup: lib ? DB.libDirGroup(db, lib.path) : false
    });
  }
  if (p === '/api/libs') {
    const a = userActiveLib(uid);
    return json(res, { active: a ? a.id : null, multi: MULTI, libs: libsView(uid, me && me.role === 'admin') });
  }
  if (p === '/api/activate') {
    const id = u.searchParams.get('id') || '';
    if (!DB.setActiveLib(db, uid, id)) return send(res, 400, 'unknown lib');
    const a = userActiveLib(uid);
    return json(res, { active: a ? a.id : null, libs: libsView(uid, me && me.role === 'admin') });
  }
  if (p === '/api/meta') {
    const lib = userActiveLib(uid);
    /* GET：整份快照（分类 / 专辑整理 / 进度 / 时长），字段和老的 .fm-meta.json 对齐 */
    if (req.method === 'GET') {
      const glib = reqLib(uid, req, u);
      if (!glib) return json(res, { empty: true });
      ensureMetaMigrated(glib);
      /* lastTrack 是「这个用户在这个库」的最后收听，不算库属性：
         新用户登录时它是空的，前端就不会凭空显示底栏 */
      return json(res, Object.assign(DB.metaSnapshot(db, glib.path, uid), {
        lastTrack: DB.userLastTrack(db, uid, glib.id)
      }));
    }
    if (req.method !== 'POST') return send(res, 405, 'GET or POST only');
    /* 单独一档额度：拖拽归类 + 进度上报同时来的时候，别互相把额度吃掉 */
    if (!writeAllowed(ip, 20, 'meta')) return send(res, 429, 'too many writes');
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 512 * 1024) return send(res, 413, 'too large');
    }
    let patch = null;
    try { patch = JSON.parse(body); } catch (e) { return send(res, 400, 'bad json'); }
    if (!patch || typeof patch !== 'object') return send(res, 400, 'bad json');
    /* 分类与专辑整理是整库共享的编辑操作：普通用户只能写自己的进度/时长，不能改归类 */
    if (!me || me.role !== 'admin') {
      if (patch.cats !== undefined || patch.catsDeleted !== undefined || patch.albumMeta !== undefined ||
          patch.dirCatDropped !== undefined || patch.catsManual !== undefined) {
        return send(res, 403, '只有管理员可以编辑分类与整理');
      }
    }
    /* 只认自己名下的库：带了 libId 就必须精确命中，找不到直接报错——
       不能回退到当前活动库，否则客户端传错/过期的 libId 会把整理写进另一个库 */
    let target;
    if (patch.libId) {
      target = userLibs(uid).find(function (l) { return l.id === patch.libId; });
      if (!target) return send(res, 404, 'unknown lib');
    } else {
      target = lib;
    }
    if (!target) return send(res, 404, 'no library');
    ensureMetaMigrated(target);
    try {
      /* uid：进度 / 队列 / 偏好按用户存；分类整理照旧按库共享 */
      const counts = DB.metaApply(db, target.path, patch, uid);
      /* 「上次收听」按用户存（不是库属性），普通用户也能写自己的；
         传空串表示「清空」（清空播放队列时会连它一起清） */
      if (typeof patch.lastTrack === 'string') {
        if (patch.lastTrack) DB.setUserLastTrack(db, uid, target.id, patch.lastTrack);
        else DB.clearUserLastTrack(db, uid, target.id);
      }
      return json(res, { ok: true, counts: counts });
    }
    catch (e) { console.log('[meta] 写入失败：' + e.message); return send(res, 500, 'write failed'); }
  }
  if (p === '/api/progress') {
    if (req.method !== 'POST') return send(res, 405, 'POST only');
    if (!writeAllowed(ip, 10, 'progress')) return send(res, 429, 'too many writes');
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 4096) return send(res, 413, 'too large');
    }
    let rec = null;
    try { rec = JSON.parse(body); } catch (e) { return send(res, 400, 'bad json'); }
    if (!rec || !rec.id) return send(res, 400, 'missing id');
    /* 同上：带了 libId 必须精确命中，别把进度写进另一个库 */
    let lib;
    if (rec.libId) {
      lib = userLibs(uid).find(function (l) { return l.id === rec.libId; });
      if (!lib) return send(res, 404, 'unknown lib');
    } else {
      lib = userActiveLib(uid);
    }
    const p2 = Number(rec.p), d2 = Number(rec.d);
    if (!isFinite(p2) || p2 < 0) return send(res, 400, 'bad progress');
    if (!lib) return send(res, 404, 'no library');
    /* 只是往库里 upsert 一行，几毫秒就完事，不用再攒批写文件 */
    const one = {};
    one[String(rec.id)] = {
      p: Math.round(p2 * 100) / 100,
      d: isFinite(d2) && d2 > 0 ? Math.round(d2 * 100) / 100 : 0,
      t: Number(rec.t) || Date.now(),
      done: !!rec.done
    };
    try {
      ensureMetaMigrated(lib);
      DB.metaApply(db, lib.path, { progress: one }, uid);
    } catch (e) {
      console.log('[progress] 写入失败：' + e.message);
      return send(res, 500, 'write failed');
    }
    return json(res, { ok: true });
  }
  if (p === '/api/listen/add') {
    if (req.method !== 'POST') return send(res, 405, 'POST only');
    if (!writeAllowed(ip, 30, 'listen')) return send(res, 429, 'too many writes');
    let body = '';
    for await (const chunk of req) { body += chunk; if (body.length > 1024) return send(res, 413, 'too large'); }
    let rec = null;
    try { rec = JSON.parse(body); } catch (e) { return send(res, 400, 'bad json'); }
    const day = String((rec && rec.day) || '');
    const delta = Number(rec && rec.deltaSecs);
    const hour = Number(rec && rec.hour);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return send(res, 400, 'bad day');
    if (!isFinite(delta) || delta <= 0 || delta > 86400) return send(res, 400, 'bad delta');
    if (!isFinite(hour) || hour < 0 || hour > 23) return send(res, 400, 'bad hour');
    const cat = rec && rec.catId ? String(rec.catId) : '__none__';
    try { DB.listenStatsAdd(db, uid, day, delta, hour, cat); }
    catch (e) { console.log('[listen] 写入失败：' + e.message); return send(res, 500, 'write failed'); }
    return json(res, { ok: true });
  }
  if (p === '/api/listen/query') {
    if (req.method !== 'GET') return send(res, 405, 'GET only');
    const from = String(u.searchParams.get('from') || '0000-01-01');
    const to = String(u.searchParams.get('to') || '9999-12-31');
    try { return json(res, { ok: true, rows: DB.listenStatsQuery(db, uid, from, to) }); }
    catch (e) { console.warn('[listen] 查询失败：' + e.message); return json(res, { ok: false, rows: [] }); }
  }
  /* 专辑 Top5 榜：写入与查询。和 /api/listen/add 分开——那边一条秒级数据只带分类，
     这边要带「哪张专辑 + 哪个库」，且一次 flush 批量提交（最长 20 条一个请求）。 */
  if (p === '/api/listen/album/add') {
    if (req.method !== 'POST') return send(res, 405, 'POST only');
    /* 独立额度：主时长每轮可能发十几条（按 day|hour|cat 分桶），别和它抢同一个计数 */
    if (!writeAllowed(ip, 30, 'listenAlbum')) return send(res, 429, 'too many writes');
    let body = '';
    for await (const chunk of req) { body += chunk; if (body.length > 16384) return send(res, 413, 'too large'); }
    let rec = null;
    try { rec = JSON.parse(body); } catch (e) { return send(res, 400, 'bad json'); }
    if (!rec || !Array.isArray(rec.items)) return send(res, 400, 'bad items');
    /* 库归属按三档解析，越靠前越可信：
         ① libId 反查 —— 客户端传的 libRoot 可能来自本地索引缓存，库搬过目录就对不上了；
         ② 客户端上报的 libRoot，必须命中该用户名下的库；
         ③ 都认不出时落到当前活动库 —— 宁可归错库，也别把这段收听时长静默丢掉。 */
    const libs = userLibs(uid);            /* 顺带把「别人共享给我的库」物化一次 */
    const byId = {};
    const mine = new Set();
    libs.forEach(function (l) {
      byId[l.id] = l.path;
      mine.add(DB.libRootKey(l.path));
    });
    const activeId = (DB.activeLib(db, uid) || {}).id;
    const active = libs.find(function (l) { return l.id === activeId; }) || libs[0];
    const activeKey = active ? DB.libRootKey(active.path) : '';
    const clean = [];
    rec.items.slice(0, 20).forEach(function (it) {
      if (!it || typeof it !== 'object') return;
      const albumId = String(it.albumId || '');
      /* U.uid('a', key) 的形态：字母 a + base36 哈希 */
      if (!/^a[0-9a-z]{1,40}$/.test(albumId)) return;
      const delta = Number(it.deltaSecs);
      if (!isFinite(delta) || delta <= 0 || delta > 3600) return;
      let root = '';
      const lid = String(it.libId || '');
      if (lid && byId[lid]) root = byId[lid];
      else {
        const claimed = DB.libRootKey(it.libRoot);
        if (claimed && mine.has(claimed)) root = claimed;
      }
      if (!root) root = activeKey;
      if (!root) return;
      clean.push({
        albumId: albumId, libRoot: DB.libRootKey(root),
        title: String(it.title || '').slice(0, 80), deltaSecs: delta
      });
    });
    /* 一条都不合法时回 ok:true：客户端据此扣减余额，否则会一直重试同一批脏数据 */
    if (!clean.length) return json(res, { ok: true, count: 0 });
    try { return json(res, { ok: true, count: DB.albumListenAdd(db, uid, clean) }); }
    catch (e) { console.log('[listen] 专辑写入失败：' + e.message); return json(res, { ok: false, count: 0 }); }
  }
  if (p === '/api/listen/album/top') {
    if (req.method !== 'GET') return send(res, 405, 'GET only');
    const limit = Number(u.searchParams.get('limit')) || 5;
    /* 带 libId（query 或 x-fm-lib 头）就只统计那个库；不带 = 全库合并 */
    const libId = String(u.searchParams.get('libId') || req.headers['x-fm-lib'] || '');
    let root = '';
    if (libId) {
      const lib = userLibs(uid).find(function (l) { return l.id === libId; });
      if (!lib) return send(res, 403, 'unknown lib');
      root = lib.path;
    }
    try {
      const rows = DB.albumListenTop(db, uid, root, limit);
      /* 补 libId：前端要靠它去读「别的资源库」的封面索引。
         /api/libs 出于安全不下发 path，前端没法自己从 libRoot 反查库 id */
      const byRoot = new Map();
      userLibs(uid).forEach(function (l) {
        const key = DB.libRootKey(l.path);
        if (key && !byRoot.has(key)) byRoot.set(key, l.id);
      });
      rows.forEach(function (r) { r.libId = byRoot.get(String(r.libRoot || '')) || ''; });
      return json(res, { ok: true, rows: rows });
    } catch (e) { console.warn('[listen] 榜查询失败：' + e.message); return json(res, { ok: false, rows: [] }); }
  }
  if (p === '/api/favs') {
    const own = function (id) { return userLibs(uid).some(function (l) { return l.id === id; }); };
    if (req.method === 'GET') {
      const libId = u.searchParams.get('libId') || (userActiveLib(uid) || {}).id;
      if (!libId) return json(res, { ids: [] });
      const lib = userLibs(uid).find(function (l) { return l.id === libId; });
      if (!lib) return send(res, 403, 'unknown lib');
      return json(res, { libId: libId, ids: DB.listFavs(db, uid, libId), trackIds: DB.listFavTracks(db, uid, libId) });
    }
    if (req.method !== 'POST') return send(res, 405, 'GET/POST only');
    /* 连续收藏专辑是正常操作，给比进度上报更宽的额度 */
    if (!writeAllowed(ip, 20, 'fav')) return send(res, 429, 'too many writes');
    let body = '';
    for await (const chunk of req) { body += chunk; if (body.length > 1024) return send(res, 413, 'too large'); }
    let rec = null;
    try { rec = JSON.parse(body); } catch (e) { return send(res, 400, 'bad json'); }
    const libId = String((rec && rec.libId) || (userActiveLib(uid) || {}).id || '');
    const albumId = String((rec && rec.albumId) || '');
    const trackId = String((rec && rec.trackId) || '');
    if (!libId || (!albumId && !trackId) || albumId.length > 64 || trackId.length > 64) return send(res, 400, 'bad fav');
    if (!own(libId)) return send(res, 403, 'unknown lib');
    if (trackId) DB.setFavTrack(db, uid, libId, trackId, !!(rec && rec.fav));
    else DB.setFav(db, uid, libId, albumId, !!(rec && rec.fav));
    return json(res, { ok: true, fav: !!(rec && rec.fav) });
  }
  if (p === '/api/lib') {
    if (req.method !== 'POST') return send(res, 405, 'POST only');
    /* 多用户时只有管理员能改资源库：add 接受任意绝对路径，不能让普通用户随便挂服务器目录 */
    if (MULTI && (!me || me.role !== 'admin')) return send(res, 403, '只有管理员能修改资源库');
    if (!writeAllowed(ip)) return send(res, 429, 'too many writes');
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 8192) return send(res, 413, 'too large');
    }
    let payload = null;
    try { payload = JSON.parse(body); } catch (e) { return send(res, 400, 'bad json'); }
    const act = String((payload && payload.action) || '');
    /* 共享：把自己名下可编辑的库指派给「所有人 / 指定用户」。
       只写共享关系、不碰主机目录，所以不受 --allow-lib-edit 限制。 */
    if (act === 'share') {
      const libId = String((payload && payload.id) || '');
      const lib = DB.getLib(db, uid, libId);
      if (!lib || lib.shared_id) return send(res, 400, '资源库不存在');
      const targetAll = !!(payload && payload.targetAll);
      /* 去掉自己（源库所有者不需要「共享给自己」）并去重 */
      const userIds = ((payload && Array.isArray(payload.userIds)) ? payload.userIds : [])
        .filter(function (x) { return typeof x === 'string' && x && x !== uid; })
        .filter(function (x, i, arr) { return arr.indexOf(x) === i; });
      DB.setLibShare(db, libId, targetAll, userIds);
      DB.syncUserSharedLibs(db, uid);
      console.log('[lib] 共享「' + lib.name + '」→ ' + (targetAll ? '所有人' : userIds.length + ' 位用户'));
      const a = userActiveLib(uid);
      return json(res, { active: a ? a.id : null, multi: MULTI, libs: libsView(uid, true) });
    }
    if (!ALLOW_LIB_EDIT) return send(res, 403, '服务端未开启资源库编辑（启动时加 --allow-lib-edit）');
    const r = mutateLibs(uid, payload || {});
    if (r.code !== 200) return send(res, r.code, r.msg);
    const a = userActiveLib(uid);
    return json(res, { active: a ? a.id : null, multi: MULTI, libs: libsView(uid, me && me.role === 'admin') });
  }
  /* 「目录结构」三档开关：只改 fm.db 里的一条元数据，不碰主机目录，
     所以不受 --allow-lib-edit 限制；登录用户只能改自己名下的库。
     body 用 mode（flat/cat/auto）；老客户端传 on 布尔，照旧按 二级/默认 处理 */
  if (p === '/api/libdirgroup') {
    if (req.method !== 'POST') return send(res, 405, 'POST only');
    if (!me || me.role !== 'admin') return send(res, 403, '只有管理员可以修改目录结构');
    if (!writeAllowed(ip)) return send(res, 429, 'too many writes');
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 1024) return send(res, 413, 'too large');
    }
    let payload = null;
    try { payload = JSON.parse(body); } catch (e) { return send(res, 400, 'bad json'); }
    const id = String((payload && payload.id) || '');
    const lib = userLibs(uid).find(function (l) { return l.id === id; });
    if (!lib) return send(res, 403, 'unknown lib');
    const mode = payload && payload.mode !== undefined
      ? DB.setLibDirMode(db, lib.path, payload.mode)
      : DB.setLibDirMode(db, lib.path, (payload && payload.on) ? 'cat' : 'flat');
    return json(res, { ok: true, id: lib.id, dirMode: mode, dirGroup: mode !== 'flat' });
  }
  /* 「目录自动监听」开关：只改 fm.db 的库记录并启停主机上的 chokidar，
     不碰主机目录，所以和 /api/libdirgroup 一样不受 --allow-lib-edit 限制。
     只允许管理员改自己名下可编辑的库；共享副本是只读的，不能替源库做主。 */
  if (p === '/api/libwatch') {
    if (req.method !== 'POST') return send(res, 405, 'POST only');
    if (!me || me.role !== 'admin') return send(res, 403, '只有管理员可以修改目录自动监听');
    if (!writeAllowed(ip)) return send(res, 429, 'too many writes');
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 1024) return send(res, 413, 'too large');
    }
    let payload = null;
    try { payload = JSON.parse(body); } catch (e) { return send(res, 400, 'bad json'); }
    const id = String((payload && payload.id) || '');
    const lib = userLibs(uid).find(function (l) { return l.id === id; });
    if (!lib || lib.shared_id) return send(res, 403, 'unknown lib');
    const on = payload && payload.on !== undefined ? !!payload.on : !!payload.watch;
    const v = DB.setLibWatch(db, lib.id, on);
    if (v === null) return send(res, 403, 'unknown lib');
    syncWatchers();
    return json(res, { ok: true, id: lib.id, watch: !!v });
  }
  /* 只回扫描缓存的时间戳（一行 settings，几毫秒）：客户端靠它判断
     「主机上是不是有人扫过更新的」，有就静默重新读 /api/scan 的缓存。
     手机端调用时机：启动 / 回前台 / 切库 / 重连，以及前台每 60 秒一次周期检查 */
  if (p === '/api/scan/at') {
    const lib = reqLib(uid, req, u);
    if (!lib) return json(res, { scannedAt: 0 });
    const root = lib.path;
    let at = 0;
    try { at = Number(DB.getSetting(db, scanKey(root) + ':at', '0')) || 0; } catch (e) {}
    return json(res, { scannedAt: at });
  }
  /* 网盘扫描进度：前端在 /api/scan 长请求期间并发轮询这个接口。
     本地库不会写进度，返回 running:false 即可，前端也不会轮询。 */
  if (p === '/api/scan/progress') {
    const lib = reqLib(uid, req, u);
    if (!lib) return send(res, 404, 'server mode off');
    return json(res, readScanProgress(lib.path));
  }
  if (p === '/api/scan') {
    const lib = reqLib(uid, req, u);
    if (!lib) return send(res, 404, 'server mode off');
    const root = lib.path;
    try {
      /* refresh=1 只有前端「重新扫描」会带；平时一律读缓存，别让每台设备每个用户各扫一遍 */
      const refresh = u.searchParams.get('refresh') === '1';
      /* 拷一份再往上加字段：缓存里的对象别被改动 */
      /* 传 lib 让 scanFolder 按库类型分派：alist 库走 /api/fs/list，不碰本地磁盘 */
      const data = Object.assign({}, await scanFolder(root, { refresh: refresh, lib: lib }));
      data.libId = lib.id;
      /* 目录结构跟着扫描结果一起下发，前端不用再单独取一次 */
      data.dirMode = DB.libDirMode(db, root);
      data.dirGroup = DB.libDirGroup(db, root);
      /* 封面不再扫描时自动拉取：交给用户在网页「编辑封面」里手动上传/抓取/删除 */
      return json(res, data);
    } catch (e) {
      /* 别把 e.message 原样回给客户端：里面常带磁盘绝对路径 */
      const code = (e && e.code) || '';
      console.log('[scan] 扫描失败：' + (code || e.message));
      if (code.indexOf('ALIST_') === 0 || code === 'BAD_ENCODING' || code === 'NOT_FOUND') {
        const msg = {
          ALIST_UNCONFIGURED: '网盘库未配置连接',
          ALIST_UNREACHABLE: '网盘暂时不可用',
          ALIST_AUTH_FAILED: '网盘凭据已失效',
          ALIST_TIMEOUT: '网盘响应超时',
          ALIST_SCAN_TOO_BIG: '网盘目录过大，请缩小库根路径',
          BAD_ENCODING: '网盘路径编码异常',
          NOT_FOUND: '网盘目录不存在'
        }[code] || '网盘扫描失败';
        return send(res, (e && e.status) || 502,
          JSON.stringify({ error: { code: code, message: msg } }),
          { 'content-type': 'application/json; charset=utf-8' });
      }
      return send(res, 500, 'scan failed');
    }
  }
  if (p === '/api/covers') {
    const lib = reqLib(uid, req, u);
    if (!lib) return send(res, 404, 'server mode off');
    const coverDir = coverDirForLib(lib);
    if (!coverDir) return json(res, {});
    try { return json(res, JSON.parse(await fsp.readFile(path.join(coverDir, 'covers.json'), 'utf8'))); }
    catch (e) { return json(res, {}); }
  }
  if (p.indexOf('/api/cover/') === 0) {
    const lib = reqLib(uid, req, u);
    if (!lib) return send(res, 404, 'server mode off');
    const sub = p.slice('/api/cover/'.length);
    /* 本地海报：/api/cover/@local/<相对路径>，直接从影片同目录读图（只认图片扩展名、仅本地库） */
    if (sub.indexOf('@local/') === 0) {
      const rel = sub.slice('@local/'.length);
      const ext = path.extname(rel).slice(1).toLowerCase();
      if (lib.type === 'alist' || !POSTER_EXT.has(ext)) return send(res, 404, 'not found');
      let pfile;
      try { pfile = inside(lib.path, rel); } catch (e) { return send(res, 403, 'forbidden'); }
      try {
        const buf = await fsp.readFile(pfile);
        return send(res, 200, buf, { 'content-type': MIME[path.extname(pfile).toLowerCase()] || 'image/jpeg', 'cache-control': 'max-age=300' });
      } catch (e) { return send(res, 404, 'not found'); }
    }
    const coverDir = coverDirForLib(lib);
    if (!coverDir) return send(res, 404, 'not found');
    try {
      const file = inside(coverDir, sub);
      const buf = await fsp.readFile(file);
      return send(res, 200, buf, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'image/jpeg', 'cache-control': 'max-age=86400' });
    } catch (e) { return send(res, 404, 'not found'); }
  }
  /* 手动编辑封面：搜索候选 / 保存 / 删除（前端编辑封面弹窗调用，点保存才落到磁盘） */
  if (p === '/api/covers/search') {
    const lib = reqLib(uid, req, u);
    if (!lib) return send(res, 404, 'server mode off');
    const root = lib.path;
    if (!me || me.role !== 'admin') return send(res, 403, '只有管理员可以编辑封面');
    /* page 从 0 开始翻页；seed 非 0 表示「换一换」，后端会把同分档的候选打散 */
    const page = Math.max(0, Math.min(20, parseInt(u.searchParams.get('page') || '0', 10) || 0));
    const limit = Math.max(1, Math.min(24, parseInt(u.searchParams.get('limit') || '8', 10) || 8));
    const seed = Math.abs(parseInt(u.searchParams.get('seed') || '0', 10) || 0);
    const kind = u.searchParams.get('kind') === 'video' ? 'video' : '';
    const dirName = u.searchParams.get('dir') || '';
    try { return json(res, await covers.searchCandidates(u.searchParams.get('q') || '', limit, { page: page, limit: limit, seed: seed, kind: kind, dirName: dirName })); }
    catch (e) { return json(res, []); }
  }
  if (p === '/api/cover' && req.method === 'POST') {
    const lib = reqLib(uid, req, u);
    if (!lib) return send(res, 404, 'server mode off');
    const coverDir = coverDirForLib(lib);
    if (!coverDir) return send(res, 400, 'bad lib');
    if (!me || me.role !== 'admin') return send(res, 403, '只有管理员可以编辑封面');
    if (!writeAllowed(ip, 10, 'cover')) return send(res, 429, 'too many writes');
    /* 上传的图片走 dataUrl，2MB 的图 base64 之后约 2.8MB，留点余量卡在 4MB */
    const MAX_COVER_BODY = 4 * 1024 * 1024;
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > MAX_COVER_BODY) return send(res, 413, 'too large');
    }
    let payload;
    try { payload = JSON.parse(body); } catch (e) { return send(res, 400, 'bad json'); }
    if (!payload || !payload.dirName) return send(res, 400, 'missing dirName');
    try {
      /* coverDir 由服务端决定并放在最后：客户端不能在 payload 里塞一个自己的路径 */
      const opt = Object.assign({}, payload.payload || {}, { coverDir: coverDir });
      const entry = await covers.saveCoverForDir(lib.path, payload.dirName, opt);
      return json(res, { ok: true, entry: entry });
    } catch (e) {
      /* 把原因回传给界面：权限类错误（EACCES）光看「保存失败」根本没法排查 */
      const reason = (e && e.message) || '未知错误';
      console.log('[cover] 保存失败：' + reason);
      return send(res, 500, JSON.stringify({ ok: false, reason: reason }),
        { 'content-type': 'application/json; charset=utf-8' });
    }
  }
  if (p === '/api/cover' && req.method === 'DELETE') {
    const lib = reqLib(uid, req, u);
    if (!lib) return send(res, 404, 'server mode off');
    const coverDir = coverDirForLib(lib);
    if (!coverDir) return send(res, 400, 'bad lib');
    if (!me || me.role !== 'admin') return send(res, 403, '只有管理员可以编辑封面');
    let dir = u.searchParams.get('dir') || '';
    if (!dir && req.method === 'POST') {
      let b2 = '';
      for await (const chunk of req) {
        b2 += chunk;
        if (b2.length > 4096) return send(res, 413, 'too large');
      }
      try { dir = (JSON.parse(b2) || {}).dirName || ''; } catch (e) {}
    }
    if (!dir) return send(res, 400, 'missing dir');
    await covers.removeCover(lib.path, dir, { coverDir: coverDir });
    return json(res, { ok: true });
  }

  /* ── 字幕：同名发现 / 服务端缓存 / Assrt 在线获取 ──────────────
     list/file 给播放器按需调用（不经过扫描快照，字幕永远不混进曲目列表）；
     search/download/auto 给播放器面板和自动下载用。 */
  if (p === '/api/sub/list') {
    const lib = reqLib(uid, req, u);
    if (!lib) return send(res, 404, 'server mode off');
    let rel;
    try { rel = cleanSubRel(u.searchParams.get('rel')); } catch (e) { return send(res, 400, 'bad rel'); }
    const videoName = path.posix.basename(rel);
    const dirRel = path.posix.dirname(rel);
    const out = [];
    try {
      const cached = await ASSUBS.listCached(subsDir(), lib.id, rel);
      cached.forEach(function (c) { out.push(subCacheJson(lib.id, c)); });
    } catch (e) {}
    try {
      (await discoverLocalSubs(lib, dirRel, videoName)).forEach(function (f) { out.push(subLabelDesc(f)); });
    } catch (e) {}
    const langs = String(u.searchParams.get('langs') || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    out.sort(function (a, b) {
      return ASSUBS.langRank(a.lang, langs) - ASSUBS.langRank(b.lang, langs) ||
        (a.source === 'local' ? 0 : 1) - (b.source === 'local' ? 0 : 1);
    });
    return json(res, { subs: out, configured: ASSUBS.assrtConfigured(db) });
  }

  if (p === '/api/sub/file') {
    const lib = reqLib(uid, req, u);
    if (!lib) return send(res, 404, 'server mode off');
    const src = String(u.searchParams.get('src') || '');
    if (src === 'cache') {
      const full = subCachePath(u.searchParams.get('f'));
      if (!full) return send(res, 404, 'not found');
      let text;
      try { text = await fsp.readFile(full, 'utf8'); } catch (e) { return send(res, 404, 'not found'); }
      return sendSubFile(res, full, text);
    }
    let rel;
    try { rel = cleanSubRel(u.searchParams.get('rel')); } catch (e) { return send(res, 400, 'bad rel'); }
    const ext = ASSUBS.extOf(rel);
    if (!ASSUBS.SUB_EXT.has(ext)) return send(res, 404, 'not found');
    if (lib.type === 'alist') {
      try {
        const cfg = ALIST.readConfig(db, alistOwnerId(lib));
        if (!cfg) return send(res, 502, 'alist not configured');
        const base = String(cfg.base || lib.basePath || '/');
        const safe = ALIST.normalizeRel(rel);
        const r = await ALIST.withToken(cfg, {}, function (token) {
          return ALIST.getFile(cfg, token, ALIST.joinPath(base, safe), {});
        });
        const data = await ASSUBS.fetchBinary(r.rawUrl, { maxBytes: ASSUBS.MAX_SUB_BYTES, timeout: 10000 });
        return sendSubFile(res, rel, ASSUBS.decodeSubText(data).text);
      } catch (e) {
        return send(res, (e && e.status) || 502, 'subtitle fetch failed');
      }
    }
    let full;
    try { full = inside(lib.path, rel); } catch (e) { return send(res, 403, 'forbidden'); }
    let st;
    try { st = await fsp.stat(full); } catch (e) { return send(res, 404, 'not found'); }
    if (!st.isFile()) return send(res, 404, 'not found');
    if (st.size > ASSUBS.MAX_SUB_BYTES) return send(res, 413, 'too large');
    let data;
    try { data = await fsp.readFile(full); } catch (e) { return send(res, 404, 'not found'); }
    return sendSubFile(res, rel, ASSUBS.decodeSubText(data).text);
  }

  /* 清掉当前视频的字幕下载缓存：只动 <dataDir>/subs 里这条视频的条目，本地 sidecar 字幕不碰。
     清完客户端可重新搜索/自动下载，不会再拿到旧的那条错版字幕。 */
  if (p === '/api/sub/cache/clear') {
    if (req.method !== 'POST') return send(res, 405, 'POST only');
    const body = await readBody(req, 16 * 1024);
    if (body === null) { req.destroy(); return; }
    let b;
    try { b = JSON.parse(body || '{}') || {}; } catch (e) { return send(res, 400, 'bad json'); }
    if (!writeAllowed(ip, 5, 'sub')) return send(res, 429, 'too many requests');
    const lib = reqLib(uid, req, u);
    if (!lib) return send(res, 404, 'server mode off');
    let rel;
    try { rel = cleanSubRel(b.rel); } catch (e) { return send(res, 400, 'bad rel'); }
    let cleared = 0;
    try { cleared = await ASSUBS.clearCached(subsDir(), lib.id, rel); } catch (e) {}
    return json(res, { ok: true, cleared: cleared });
  }

  if (p === '/api/sub/search' || p === '/api/sub/download' || p === '/api/sub/auto') {
    if (req.method !== 'POST') return send(res, 405, 'POST only');
    const body = await readBody(req, 16 * 1024);
    if (body === null) { req.destroy(); return; }
    let b;
    try { b = JSON.parse(body || '{}') || {}; } catch (e) { return send(res, 400, 'bad json'); }
    if (!writeAllowed(ip, 5, 'sub')) return send(res, 429, 'too many requests');
    const lib = reqLib(uid, req, u);
    if (!lib) return send(res, 404, 'server mode off');
    let rel = '';
    if (b.rel != null) {
      try { rel = cleanSubRel(b.rel); } catch (e) { return send(res, 400, 'bad rel'); }
    }
    const cfg = ASSUBS.readAssrtConfig(db);
    const langs = Array.isArray(b.langs) && b.langs.length
      ? b.langs.map(String).slice(0, 4) : ASSUBS.DEFAULT_LANGS;

    if (p === '/api/sub/search') {
      if (!cfg.token) return json(res, { configured: false, results: [] });
      if (!ASSUBS.allowRate('search:' + uid, 1200, 20, 10 * 60e3)) {
        return subFail(res, ASSUBS.subError('SUB_RATE', '字幕搜索太频繁，请稍后再试', 429));
      }
      const q = String(b.q || ASSUBS.guessQuery(rel)).trim();
      try {
        const raw = await ASSUBS.assrtSearch(cfg, { q: q, langs: langs, isFile: false });
        const enriched = await ASSUBS.assrtEnrichResults(cfg, raw, 8, { concurrency: 2, timeoutMs: 2500 });
        const ranked = ASSUBS.relevanceResults(enriched).slice(0, 12);
        return json(res, {
          configured: true,
          results: ranked.map(function (c) {
            return {
              id: c.id, provider: c.provider, title: c.title, filename: c.filename || '',
              lang: c.lang || '', langs: Array.isArray(c.langs) ? c.langs : (c.lang ? [c.lang] : []),
              label: c.label || ASSUBS.labelFor(c.lang),
              format: c.format || '', source: c.source || '',
              downloads: c.downloads || 0, score: c.score || 0
            };
          })
        });
      } catch (e) { return subFail(res, e); }
    }

    if (p === '/api/sub/download') {
      if (!rel) return send(res, 400, 'missing rel');
      if (!cfg.token) return subFail(res, ASSUBS.subError('ASSRT_UNCONFIGURED', '未配置字幕源', 400));
      if (!ASSUBS.allowRate('fetch:' + uid, 800, 30, 10 * 60e3)) {
        return subFail(res, ASSUBS.subError('SUB_RATE', '字幕下载太频繁，请稍后再试', 429));
      }
      try {
        const prov = ASSUBS.getProvider(b.provider || 'assrt');
        if (!prov) return subFail(res, ASSUBS.subError('SUB_PROVIDER', '不支持的字幕源', 400));
        const dual = b.dual === true && typeof prov.fetchBilingual === 'function';
        const gotList = dual
          ? await prov.fetchBilingual(cfg, { id: b.id, langs: langs, query: rel })
          : [await prov.fetch(cfg, { id: b.id, langs: langs, query: rel })];
        const recs = [];
        for (const got of gotList) recs.push(await ASSUBS.putCached(subsDir(), lib.id, rel, got));
        recs.sort(function (a, b2) { return ASSUBS.langRank(a.lang, langs) - ASSUBS.langRank(b2.lang, langs); });
        const out = { ok: true, sub: subCacheJson(lib.id, recs[0]) };
        if (b.dual === true) out.subs = recs.map(function (rec) { return subCacheJson(lib.id, rec); });
        return json(res, out);
      } catch (e) { return subFail(res, e); }
    }

    /* /api/sub/auto：先看该视频已缓存，没有就用片名搜索并自动挑最匹配的一条下载；
       b.dual=true（中英双语模式）时一次把中英两种语言都备齐。
       缓存的语言和本次请求不一致时（如已有中文但要切英文）不能直接返回旧缓存，要按语言补下载。 */
    if (!rel) return send(res, 400, 'missing rel');
    const dual = b.dual === true;
    const familyOf = ASSUBS.langFamily;
    const wantFamily = familyOf(langs[0] || 'zh-Hans');
    const sortRecs = function (arr) {
      return arr.slice().sort(function (a, b2) {
        return ASSUBS.langRank(a.lang, langs) - ASSUBS.langRank(b2.lang, langs) ||
          (Number(b2.fetchedAt) || 0) - (Number(a.fetchedAt) || 0);
      });
    };
    const satisfied = function (arr) {
      if (dual) {
        /* 双语必须同一条目出一对（providerId 相同）才算配齐：
           旧缓存的中文配新下载的英文多半是不同版本，时间轴对不上 */
        return arr.some(function (x) {
          return familyOf(x.lang) === 'zh' &&
            arr.some(function (y) { return familyOf(y.lang) === 'en' && y.providerId && y.providerId === x.providerId; });
        });
      }
      return arr.some(function (x) { return familyOf(x.lang) === wantFamily; });
    };
    const autoResult = function (arr, cached) {
      const sorted = sortRecs(arr);
      const out = { ok: true, cached: !!cached, sub: subCacheJson(lib.id, sorted[0]) };
      if (dual) {
        /* 双语只回同一条目配成的一对，别把不同版本的缓存都塞给客户端混着选 */
        let pair = null;
        for (const z of sorted) {
          if (familyOf(z.lang) !== 'zh') continue;
          const e = sorted.find(function (y) { return familyOf(y.lang) === 'en' && y.providerId && y.providerId === z.providerId; });
          if (e) { pair = [z, e]; break; }
        }
        const list = pair || sorted.slice(0, 1);
        out.subs = list.map(function (x) { return subCacheJson(lib.id, x); });
        out.sub = subCacheJson(lib.id, list[0]);
      }
      return out;
    };
    let cached = [];
    try { cached = await ASSUBS.listCached(subsDir(), lib.id, rel); } catch (e) {}
    if (!b.force && cached.length && satisfied(cached)) return json(res, autoResult(cached, true));
    if (!cfg.token) {
      if (!b.force && cached.length) return json(res, autoResult(cached, true));
      return json(res, { ok: false, code: 'ASSRT_UNCONFIGURED', message: '未配置字幕源' });
    }
    if (!ASSUBS.allowRate('auto:' + uid, 1200, 20, 10 * 60e3)) {
      return json(res, { ok: false, code: 'SUB_RATE', message: '字幕搜索太频繁，请稍后再试' });
    }
    const key = ASSUBS.cacheKey(lib.id, rel) + '|' + (dual ? 'both' : wantFamily);
    let task = subAutoInflight.get(key);
    if (!task) {
      task = (async function () {
        const q = ASSUBS.guessQuery(String(b.title || '').trim() || rel) || ASSUBS.guessQuery(rel);
        const raw = await ASSUBS.assrtSearch(cfg, { q: q, langs: langs, isFile: true });
        const ranked = ASSUBS.rankCandidates(raw, langs, q);
        if (!ranked.length) throw ASSUBS.subError('ASSRT_NOT_FOUND', '没有找到匹配的字幕', 404);
        let lastErr = null;
        const found = [];
        const pool = function () {
          const all = cached.concat(found);
          return all.filter(function (x, i) { return all.findIndex(function (y) { return y.file === x.file; }) === i; });
        };
        for (const c of ranked.slice(0, dual ? 4 : 3)) {
          try {
            const prov = ASSUBS.getProvider(c.provider || 'assrt');
            if (!prov) continue;
            const gotList = dual && typeof prov.fetchBilingual === 'function'
              ? await prov.fetchBilingual(cfg, { id: c.id, langs: langs, query: rel })
              : [await prov.fetch(cfg, { id: c.id, langs: langs, query: rel })];
            for (const got of gotList) {
              const rec = await ASSUBS.putCached(subsDir(), lib.id, rel, got);
              if (!found.some(function (x) { return x.file === rec.file; })) found.push(rec);
            }
            if (satisfied(pool())) break;
          } catch (e) { lastErr = e; }
        }
        const all = pool();
        if (satisfied(all)) return autoResult(all, found.length === 0);
        if (found.length) return autoResult(all, false);
        if (all.length) return autoResult(all, true);
        throw lastErr || ASSUBS.subError('ASSRT_NOT_FOUND', '没有找到匹配的字幕', 404);
      })();
      task = task.finally(function () { subAutoInflight.delete(key); });
      subAutoInflight.set(key, task);
    }
    try {
      return json(res, await task);
    } catch (e) {
      return json(res, { ok: false, code: (e && e.code) || 'SUB_ERROR', message: (e && e.message) || '字幕获取失败' });
    }
  }

  /* 字幕源配置（Assrt token）：和 /api/alist/config 同一套管理员闸门，永不回显凭据 */
  if (p === '/api/subs/config') {
    if (NO_AUTH) return send(res, 403, '--no-auth 免密模式不支持字幕源配置');
    if (!me || me.role !== 'admin') return send(res, 403, '只有管理员可以配置字幕源');
    if (req.method === 'GET') {
      return json(res, { configured: ASSUBS.assrtConfigured(db), provider: 'assrt' });
    }
    if (req.method !== 'POST') return send(res, 405, 'GET or POST only');
    if (!writeAllowed(ip, 5, 'subs')) return send(res, 429, 'too many requests');
    const body = await readBody(req, 8 * 1024);
    if (body === null) { req.destroy(); return; }
    let b;
    try { b = JSON.parse(body || '{}') || {}; } catch (e) { return send(res, 400, 'bad json'); }
    try {
      const r = ASSUBS.saveAssrtConfig(db, b.token || '');
      return json(res, { configured: r.configured, provider: 'assrt' });
    } catch (e) { return send(res, 400, (e && e.message) || 'bad token'); }
  }

  /* 有声书来源开关（喜马拉雅 / 云听）：站点级 settings，默认都开启；和字幕源同一套管理员闸门 */
  if (p === '/api/audiobook/sources') {
    if (NO_AUTH) return send(res, 403, '--no-auth 免密模式不支持修改有声书来源');
    if (!me || me.role !== 'admin') return send(res, 403, '只有管理员可以配置有声书来源');
    const srcStore = {
      get: function (k, d) { try { return DB.getSetting(db, k, d); } catch (e) { return d; } },
      set: function (k, v) { try { DB.setSetting(db, k, v); } catch (e) {} }
    };
    const readSources = function () {
      return { xmly: XMLY.enabledOf(srcStore), yting: YTING.enabledOf(srcStore) };
    };
    if (req.method === 'GET') return json(res, readSources());
    if (req.method !== 'POST') return send(res, 405, 'GET or POST only');
    if (!writeAllowed(ip, 5, 'sources')) return send(res, 429, 'too many requests');
    const body = await readBody(req, 8 * 1024);
    if (body === null) { req.destroy(); return; }
    let b = null;
    try { b = JSON.parse(body || '{}'); } catch (e) { return send(res, 400, 'bad json'); }
    if (!b || typeof b !== 'object' || Array.isArray(b)) return send(res, 400, 'bad json');
    const hasX = Object.prototype.hasOwnProperty.call(b, 'xmly');
    const hasY = Object.prototype.hasOwnProperty.call(b, 'yting');
    if (!hasX && !hasY) return send(res, 400, '缺少要修改的来源开关');
    if (hasX && typeof b.xmly !== 'boolean') return send(res, 400, 'xmly 必须为布尔值');
    if (hasY && typeof b.yting !== 'boolean') return send(res, 400, 'yting 必须为布尔值');
    if (hasX) srcStore.set(XMLY.KEY_ENABLED, b.xmly ? '1' : '0');
    if (hasY) srcStore.set(YTING.KEY_ENABLED, b.yting ? '1' : '0');
    return json(res, readSources());
  }

  if (p.indexOf('/api/media/') === 0) {
    const lib = reqLib(uid, req, u);
    if (!lib) return send(res, 404, 'server mode off');
    const rel = p.slice('/api/media/'.length);
    /* 旧客户端 / 桌面端仍打 /api/media：就地解析直链 302，media 票据无需换 scope */
    if (lib.type === 'alist') {
      try {
        const raw = await alistRawUrl(lib, rel);
        return send(res, 302, '', { location: raw, 'cache-control': 'no-store' });
      } catch (e) { return sendAlistError(res, e); }
    }
    return serveMedia(req, res, rel, lib.path);
  }

  /* ── 转码：Chromium 认不全的 flv 容器先重封装成 mp4、wma 转成 mp3 再播 ──
     转换是 CPU 活，长视频可能要几十秒，所以先让前端拿一个「准备好了」的应答，
     再自己去 /api/tc/<name> 拉流；请求期间保持连接，前端只显示「正在转换」。
     网盘库没有本地文件：用 AList 换到的直链直接喂 ffmpeg（顺序读流，不用先落临时文件），
     缓存 key 取扫描快照里的 size/mtime，同一集反复播才会命中同一个产物。 */
  if (p === '/api/prepare') {
    if (req.method !== 'POST') return send(res, 405, 'POST only');
    const lib = reqLib(uid, req, u);
    if (!lib) return send(res, 404, 'server mode off');
    const root = lib.path;
    if (!writeAllowed(ip, 5, 'tc')) return send(res, 429, 'too many requests');
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 8192) return send(res, 413, 'too large');
    }
    let rel = '';
    try { rel = String((JSON.parse(body) || {}).rel || ''); } catch (e) { return send(res, 400, 'bad json'); }
    if (!rel) return send(res, 400, 'missing rel');
    const ext = path.extname(rel).slice(1).toLowerCase();
    if (!TC.needs(ext) || !MEDIA_EXT.has(ext)) return send(res, 400, 'bad format');
    let input = '';   // 交给 ffmpeg 的输入：本地路径 / 网盘直链
    let st = null;
    let cacheKey = '';
    if (lib.type === 'alist') {
      let hit;
      try { hit = await alistResolve(lib, rel); } catch (e) { return sendAlistError(res, e); }
      input = hit.url;
      st = { size: hit.size, mtimeMs: hit.mtime };
      cacheKey = 'alist:' + alistOwnerId(lib) + '|' + rel;
    } else {
      try { input = inside(root, rel); } catch (e) { return send(res, 403, 'forbidden'); }
      try { st = await fsp.stat(input); } catch (e) { return send(res, 404, 'not found'); }
      if (!st.isFile()) return send(res, 404, 'not found');
    }
    /* 客户端切走了就没人要这个文件：连接一断就把请求当成取消信号，转码内核会把
       排队中/正在跑的任务一起停掉。不这么做的话，一个 40 集的 flv 专辑连点几集，
       会排出一长串没人要的转码任务，还白占 HTTP 连接（同域只有 6 条）。 */
    const ctrl = new AbortController();
    /* 盯 res 的 close：req 的 'close' 在请求体读完时就会触发一次（Node 16 起语义变了），
       而那时我们才刚开始 await，注册上去已经错过；res 在响应结束前不会 close，
       客户端中途断开必然触发它。 */
    const onGone = function () { if (!res.writableEnded) ctrl.abort(); };
    res.on('close', onGone);
    try {
      const r = await TC.prepare({
        input: input, rel: rel, stat: st, cacheKey: cacheKey,
        cacheDir: tcDir(), signal: ctrl.signal
      });
      return json(res, { url: '/api/tc/' + path.basename(r.file), ext: r.ext, cached: r.cached });
    } catch (err) {
      /* 连接已经断了（或者就是被我们取消的）：没人在等这个响应 */
      if (!err || err.code === 'aborted' || res.destroyed || res.writableEnded) return;
      console.log('[tc] 准备失败 ' + rel + '：' + err.message);
      /* 501 让前端能一眼区分「服务器没装 ffmpeg」和「文件转不动」 */
      return send(res, err.code === 'no-ffmpeg' ? 501 : 500, err.code || 'ffmpeg-failed');
    } finally {
      res.off('close', onGone);
    }
  }

  if (p.indexOf('/api/tc/') === 0) return serveTc(req, res, p.slice('/api/tc/'.length));

  /* 时长探测：只读文件头不转码，前端给 wma/flv 这类曲目算时长用。
     网盘库同样能探：直链丢给 ffmpeg 读头部（不会把整集拉下来），
     缓存按库+rel 记，避免每次刷新都把整张专辑重新探一遍。 */
  if (p === '/api/duration') {
    const lib = reqLib(uid, req, u);
    if (!lib) return send(res, 404, 'server mode off');
    const root = lib.path;
    const rel = u.searchParams.get('rel') || '';
    if (!rel) return send(res, 400, 'missing rel');
    if (lib.type === 'alist') {
      try {
        const hit = await alistResolve(lib, rel);
        /* 直链签名会变化，但文件版本由扫描快照的 size/mtime 标识。
           把版本放进缓存键，避免同一路径替换文件后 10 分钟内仍显示旧时长。 */
        const version = String(hit.size || 0) + '|' + String(hit.mtime || 0);
        return json(res, {
          d: await TC.probeDuration(hit.url, 'alist:' + alistOwnerId(lib) + '|' + rel + '|' + version)
        });
      } catch (e) {
        /* 取链失败（未配置/凭据失效/不在快照里）不当作错误：前端只是没时长显示 */
        return json(res, { d: 0 });
      }
    }
    let file;
    try { file = inside(root, rel); } catch (e) { return send(res, 403, 'forbidden'); }
    return json(res, { d: await TC.probeDuration(file) });
  }

  /* 安卓在线更新：壳拿版本号跟自己的 versionCode 比，有新版本再来下载 */
  if (p === '/api/app/version') {
    const apk = await latestApk();
    if (!apk) return json(res, { has: false, version: '', code: 0, url: '' });
    return json(res, {
      has: true,
      version: apk.version,
      code: apk.code,
      name: apk.name,
      size: apk.size,
      mtime: apk.mtime,
      etag: apk.etag,
      url: '/api/app/download?f=' + encodeURIComponent(apk.name)
    });
  }

  /* APK 下载：文件名走白名单正则，路径再 inside 一次，避免拼出 out/ 之外的路径。
     走 sendRangeFile（Range/206）：弱网断了壳里能接着下，不用整包重来。 */
  if (p === '/api/app/download') {
    const f = u.searchParams.get('f') || '';
    if (!APK_NAME_RE.test(f)) return send(res, 404, 'not found');
    let file;
    try { file = inside(APP_UPDATE_DIR, f); } catch (e) { return send(res, 403, 'forbidden'); }
    let st;
    try { st = await fsp.stat(file); } catch (e) { return send(res, 404, 'not found'); }
    if (!st.isFile()) return send(res, 404, 'not found');
    return sendRangeFile(req, res, file, st, {
      'etag': '"' + st.size + '-' + Math.round(st.mtimeMs) + '"',
      'last-modified': new Date(st.mtimeMs).toUTCString(),
      'content-disposition': 'attachment; filename="' + f + '"'
    });
  }

  /* ── 在线音乐（/api/online/<name>）：网易云 eapi 代理，Cookie 只在服务端使用 ──
     读接口（status/home/search/playlist/url）所有已登录用户可用；
     登录相关（qr / qr/check / logout）只有管理员能调，管理员扫码一次全站共享。
     响应原样回 JSON；错误回纯文本中文，前端直接展示。 */
  if (p.indexOf('/api/online/') === 0) {
    const sub = p.slice('/api/online/'.length);
    const store = {
      get: function (k, d) { try { return DB.getSetting(db, k, d); } catch (e) { return d; } },
      set: function (k, v) { try { DB.setSetting(db, k, v); } catch (e) {} }
    };
    const adminOnly = function (msg) {
      if (!me || me.role !== 'admin') { send(res, 403, msg, { 'content-type': 'text/plain; charset=utf-8' }); return false; }
      return true;
    };
    try {
      if (sub === 'status') return json(res, await NETEASE.status(store));
      if (sub === 'home') return json(res, await NETEASE.home(store, { skipCache: u.searchParams.get('refresh') === '1' }));
      if (sub === 'rankings') return json(res, await NETEASE.rankings(store, { skipCache: u.searchParams.get('refresh') === '1' }));
      if (sub === 'daily') return json(res, await NETEASE.daily(store, { skipCache: u.searchParams.get('refresh') === '1' }));
      if (sub === 'heart') return json(res, await NETEASE.heart(store, { skipCache: u.searchParams.get('refresh') === '1' }));
      if (sub === 'newsongs') {
        return json(res, await NETEASE.newsongs(store, {
          skipCache: u.searchParams.get('refresh') === '1',
          limit: Number(u.searchParams.get('limit')) || 50
        }));
      }
      if (sub === 'simi') return json(res, await NETEASE.simi(store, u.searchParams.get('id') || '', Number(u.searchParams.get('limit')) || 8));
      if (sub === 'playlists') return json(res, await NETEASE.playlists(store, Number(u.searchParams.get('limit')) || 30));
      if (sub === 'square') {
        return json(res, await NETEASE.playlistSquare(store, { skipCache: u.searchParams.get('refresh') === '1' }));
      }
      if (sub === 'squareCategory') {
        return json(res, await NETEASE.squareCategory(store, {
          cat: u.searchParams.get('cat') || '全部',
          kind: u.searchParams.get('kind') || 'list',
          limit: Number(u.searchParams.get('limit')) || 30,
          offset: Number(u.searchParams.get('offset')) || 0
        }, { skipCache: u.searchParams.get('refresh') === '1' }));
      }
      if (sub === 'search') {
        return json(res, await NETEASE.search(
          store,
          u.searchParams.get('q') || u.searchParams.get('kw') || '',
          Number(u.searchParams.get('page')) || 1,
          Number(u.searchParams.get('limit')) || 50,
          { type: u.searchParams.get('type') || 'song' }
        ));
      }
      if (sub === 'suggest') {
        return json(res, await NETEASE.suggest(store, u.searchParams.get('q') || '', { limit: Number(u.searchParams.get('limit')) || 6 }));
      }
      if (sub === 'artistSongs') {
        return json(res, await NETEASE.artistSongs(store, u.searchParams.get('id') || '', Number(u.searchParams.get('limit')) || 5, { skipCache: u.searchParams.get('refresh') === '1' }));
      }
      if (sub === 'artistList') {
        return json(res, await NETEASE.artistList(store, {
          area: u.searchParams.get('area'),
          type: u.searchParams.get('type'),
          initial: u.searchParams.get('initial'),
          limit: Number(u.searchParams.get('limit')) || 40,
          offset: Number(u.searchParams.get('offset')) || 0,
          skipCache: u.searchParams.get('refresh') === '1'
        }));
      }
      if (sub === 'artistAlbums') {
        return json(res, await NETEASE.artistAlbums(store, u.searchParams.get('id') || '', {
          limit: Number(u.searchParams.get('limit')) || 50,
          offset: Number(u.searchParams.get('offset')) || 0,
          skipCache: u.searchParams.get('refresh') === '1'
        }));
      }
      if (sub === 'artistFollows') {
        return json(res, await NETEASE.artistFollows(store, { skipCache: u.searchParams.get('refresh') === '1' }));
      }
      if (sub === 'artistFollow') {
        return json(res, await NETEASE.setArtistFollow(store, u.searchParams.get('id') || '', u.searchParams.get('follow') === '1'));
      }
      if (sub === 'albumTracks') {


        return json(res, await NETEASE.albumTracks(store, u.searchParams.get('id') || ''));
      }
      if (sub === 'download') {
        const id = u.searchParams.get('id') || '';
        if (!/^\d+$/.test(id)) return send(res, 400, '歌曲 id 不合法', { 'content-type': 'text/plain; charset=utf-8' });
        const level = u.searchParams.get('level') || '';
        const r = await NETEASE.songUrl(store, id, level);
        if (!r || !r.url) return send(res, 404, (r && r.message) || '暂无可用音源', { 'content-type': 'text/plain; charset=utf-8' });
        if (r.trial) return send(res, 403, '这首歌仅提供试听片段，暂不支持下载', { 'content-type': 'text/plain; charset=utf-8' });
        const up = await fetch(r.url, { signal: AbortSignal.timeout(120000) });
        if (!up.ok || !up.body) return send(res, 502, '音源下载失败（HTTP ' + up.status + '）', { 'content-type': 'text/plain; charset=utf-8' });
        const m = /\.(mp3|flac|m4a|aac|ogg)(?:\?|$)/i.exec(r.url);
        const ext = m ? m[1].toLowerCase() : (level === 'lossless' ? 'flac' : 'mp3');
        const base = [u.searchParams.get('artist') || '', u.searchParams.get('name') || '']
          .map(function (s) { return s.trim(); }).filter(Boolean).join(' - ') || ('在线歌曲-' + id);
        /* 文件名清洗：Windows 非法字符 / 控制字符 / 结尾点与空格 / 保留设备名 */
        let safe = base.replace(/[\x00-\x1f<>:"/\\|?*]+/g, '_').replace(/[. ]+$/g, '').trim();
        if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(safe)) safe = '_' + safe;
        safe = safe.slice(0, 80).replace(/[. ]+$/g, '');
        if (!safe) safe = '在线歌曲-' + id;
        const ascii = 'online-' + id + '.' + ext;
        /* RFC 5987 ext-value 的 attr-char 不含 ' ( ) *，encodeURIComponent 不转义它们 */
        const fnStar = encodeURIComponent(safe + '.' + ext).replace(/['()*]/g, function (c) {
          return '%' + c.charCodeAt(0).toString(16).toUpperCase();
        });
        const { Readable } = require('node:stream');
        res.writeHead(200, {
          'content-type': ext === 'flac' ? 'audio/flac' : (ext === 'm4a' || ext === 'aac' ? 'audio/mp4' : (ext === 'ogg' ? 'audio/ogg' : 'audio/mpeg')),
          'content-disposition': "attachment; filename=\"" + ascii + "\"; filename*=UTF-8''" + fnStar,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff'
        });
        const stream = Readable.fromWeb(up.body);
        stream.on('error', function () { try { res.destroy(); } catch (e) {} });
        res.on('close', function () { try { stream.destroy(); } catch (e) {} });
        stream.pipe(res);
        return;
      }
      if (sub === 'playlist') return json(res, await NETEASE.playlist(store, u.searchParams.get('id') || ''));
      if (sub === 'url') {
        return json(res, await NETEASE.songUrl(store, u.searchParams.get('id') || '', u.searchParams.get('level') || ''));
      }
      if (sub === 'lyric') return json(res, await NETEASE.lyric(store, u.searchParams.get('id') || ''));
      if (sub === 'qr') {
        if (req.method !== 'POST') return send(res, 405, 'method not allowed', { 'content-type': 'text/plain; charset=utf-8' });
        if (!adminOnly('只有管理员可以登录网易云')) return;
        return json(res, await NETEASE.qrCreate(store));
      }
      if (sub === 'qr/check') {
        if (!adminOnly('只有管理员可以登录网易云')) return;
        return json(res, await NETEASE.qrCheck(store, u.searchParams.get('key') || ''));
      }
      if (sub === 'logout') {
        if (req.method !== 'POST') return send(res, 405, 'method not allowed', { 'content-type': 'text/plain; charset=utf-8' });
        if (!adminOnly('只有管理员可以退出网易云')) return;
        await NETEASE.logout(store);
        return json(res, { loggedIn: false });
      }
      return send(res, 404, 'not found', { 'content-type': 'text/plain; charset=utf-8' });
    } catch (e) {
      console.warn('[online] ' + sub + ' 失败：' + (e && e.message));
      return send(res, (e && e.status) || 502, (e && e.message) || '网易云接口失败', { 'content-type': 'text/plain; charset=utf-8' });
    }
  }

  /* ── 在线视频（/api/video/<name>）：MyDouyin sidecar + BFF 适配层。
     默认关闭（online:video:enabled=1 才开）；status 始终可读，其余全部 403 disabled。
     读接口所有已登录用户可用；媒体 / 封面走 /api/video/stream、/api/video/image 同源代理，
     sidecar 的地址、口令与平台登录态只留在服务端。 ── */
  if (p.indexOf('/api/video/') === 0) {
    const vsub = p.slice('/api/video/'.length);
    const vstore = {
      get: function (k, d) { try { return DB.getSetting(db, k, d); } catch (e) { return d; } },
      set: function (k, v) { try { DB.setSetting(db, k, v); } catch (e) {} }
    };
    const vopts = {
      root: APP_ROOT,
      dataDir: process.env.FM_VIDEO_DIR || path.join(path.dirname(dataFilePath()), 'video'),
      store: vstore,
      log: function (m) { console.log(m); }
    };
    const textH = { 'content-type': 'text/plain; charset=utf-8' };
    /* status 用 GET（旧前端）或 POST（统一走 FM.video.call）都能读，且始终可读 */
    if (vsub === 'status' && (req.method === 'GET' || req.method === 'POST')) return json(res, await VIDEO.call('status', {}, vopts));
    if (vsub === 'setEnabled') {
      if (req.method !== 'POST') return send(res, 405, 'method not allowed', textH);
      if (NO_AUTH) return send(res, 403, '--no-auth 免密模式不支持修改在线视频开关', textH);
      if (!me || me.role !== 'admin') return send(res, 403, '只有管理员可以配置在线视频', Object.assign({}, textH, { 'x-video-code': 'forbidden' }));
      if (!writeAllowed(ip, 5, 'video-enabled')) return send(res, 429, 'too many requests', textH);
      const vb = await readBody(req, 4096);
      if (vb === null) { req.destroy(); return; }
      let j = null;
      try { j = JSON.parse(vb || '{}'); } catch (e) { return send(res, 400, '请求格式错误', textH); }
      if (!j || typeof j.enabled !== 'boolean') return send(res, 400, 'enabled 必须为布尔值', textH);
      try {
        await VIDEO.call('setEnabled', { enabled: j.enabled }, vopts);
        return json(res, await VIDEO.call('status', {}, vopts));
      } catch (e) {
        return send(res, Number(e && e.status) || 500, (e && e.message) || '在线视频开关保存失败', Object.assign({}, textH, { 'x-video-code': (e && e.code) || '' }));
      }
    }
    /* 海外平台代理（TikTok / YouTube 等）：仅管理员，凭据只存 fm.db，响应只回是否已配置 */
    if (vsub === 'setProxy') {
      if (req.method !== 'POST') return send(res, 405, 'method not allowed', textH);
      if (NO_AUTH) return send(res, 403, '--no-auth 免密模式不支持配置在线视频代理', textH);
      if (!me || me.role !== 'admin') return send(res, 403, '只有管理员可以配置在线视频', Object.assign({}, textH, { 'x-video-code': 'forbidden' }));
      if (!writeAllowed(ip, 5, 'video-proxy')) return send(res, 429, 'too many requests', textH);
      const pb = await readBody(req, 4096);
      if (pb === null) { req.destroy(); return; }
      let pj = null;
      try { pj = JSON.parse(pb || '{}'); } catch (e) { return send(res, 400, '请求格式错误', textH); }
      if (!pj || typeof pj.proxy !== 'string') return send(res, 400, 'proxy 必须为字符串（空串清除）', textH);
      try {
        await VIDEO.call('setProxy', { proxy: pj.proxy }, vopts);
        return json(res, await VIDEO.call('status', {}, vopts));
      } catch (e) {
        return send(res, Number(e && e.status) || 500, (e && e.message) || '在线视频代理保存失败', Object.assign({}, textH, { 'x-video-code': (e && e.code) || '' }));
      }
    }
    if ((vsub === 'stream' || vsub.indexOf('stream/') === 0) && (req.method === 'GET' || req.method === 'HEAD')) {
      if (!VIDEO.enabledOf(vstore)) return send(res, 403, '在线视频已关闭', Object.assign({}, textH, { 'x-video-code': 'disabled' }));
      let vid = '', vrel = '';
      if (vsub === 'stream') {
        vid = u.searchParams.get('id') || '';
      } else {
        /* HLS 子路径：/api/video/stream/<ticket>/stream.m3u8 与 .../seg_0.m4s */
        const parts = vsub.slice('stream/'.length).split('/');
        vid = parts.shift() || '';
        vrel = parts.join('/');
      }
      return VIDEO.pipeTo(res, 'media', vid, req, {}, vrel);
    }
    if (vsub === 'image' && (req.method === 'GET' || req.method === 'HEAD')) {
      if (!VIDEO.enabledOf(vstore)) return send(res, 403, '在线视频已关闭', Object.assign({}, textH, { 'x-video-code': 'disabled' }));
      return VIDEO.pipeTo(res, 'image', u.searchParams.get('p') || '', req, {});
    }
    if (req.method !== 'POST') return send(res, 405, 'method not allowed', textH);
    if (!VIDEO.enabledOf(vstore)) return send(res, 403, '在线视频已关闭', Object.assign({}, textH, { 'x-video-code': 'disabled' }));
    let vbody = {};
    try {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 131072) return send(res, 413, '请求体过大', textH);
      }
      if (raw) {
        const j = JSON.parse(raw);
        if (!j || typeof j !== 'object' || Array.isArray(j)) return send(res, 400, '请求格式错误', textH);
        vbody = j;
      }
    } catch (e) { return send(res, 400, '请求格式错误', textH); }
    try {
      return json(res, await VIDEO.call(vsub, vbody, vopts));
    } catch (e) {
      const st = Number(e && e.status) || 502;
      return send(res, st, (e && e.message) || '在线视频接口失败', Object.assign({}, textH, { 'x-video-code': (e && e.code) || '' }));
    }
  }

  /* ── 喜马拉雅有声书（/api/xmly/<name>）：逆向移动端协议，凭据只在服务端使用 ──
     读接口所有已登录用户可用；登录/导入/退出仅管理员。写接口走 writeAllowed 限流。
     错误回纯文本中文，并带 x-xmly-code 头（前端按 code 区分冷却/凭据失效等）。 */
  if (p.indexOf('/api/xmly/') === 0) {
    const sub = p.slice('/api/xmly/'.length);
    const xstore = {
      get: function (k, d) { try { return DB.getSetting(db, k, d); } catch (e) { return d; } },
      set: function (k, v) { try { DB.setSetting(db, k, v); } catch (e) {} }
    };
    const xopts = {
      secret: DB.secret(db),
      fetchImpl: fetch,
      skipCache: u.searchParams.get('refresh') === '1'
    };
    const textH = { 'content-type': 'text/plain; charset=utf-8' };
    const xadmin = function (msg) {
      if (!me || me.role !== 'admin') { send(res, 403, msg, textH); return false; }
      return true;
    };
    const readJson = async function (max) {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > (max || 65536)) { const er = new Error('请求体过大'); er.status = 413; throw er; }
      }
      if (!body) return {};
      try {
        const j = JSON.parse(body);
        return j && typeof j === 'object' ? j : {};
      } catch (e) { const er = new Error('请求格式错误'); er.status = 400; throw er; }
    };
    /* 喜马拉雅账号未登录/失效也会抛 401，但不能原样回给前端：apiFetch 把所有 401
       当成星海 FM 会话失效直接跳 /__auth 登录页（同网易云的处理）。这里统一转 403，
       具体原因仍由 x-xmly-code 头带给前端。 */
    const xstatus = function (st) {
      const n = Number(st) || 502;
      return n === 401 ? 403 : n;
    };
    /* 单一入口校验来源开关：status 始终可读（前端据此隐藏来源页签），其余全部 403 disabled */
    if (sub === 'status') return json(res, XMLY.status(xstore, xopts));
    if (!XMLY.enabledOf(xstore)) {
      return send(res, 403, '喜马拉雅内容已关闭', Object.assign({}, textH, { 'x-xmly-code': 'disabled' }));
    }
    try {
      const qp = function (k, d) {
        const v = u.searchParams.get(k);
        return v == null || v === '' ? (d == null ? '' : d) : v;
      };
      if (sub === 'stream') {
        if (req.method !== 'GET') return send(res, 405, 'method not allowed', textH);
        const out = await XSTREAM.openStream({
          trackId: qp('trackId') || qp('id'),
          quality: String(qp('quality', 'auto')),
          range: req.headers.range || '',
          fetchImpl: fetch,
          resolve: function (trackId, quality) {
            return XMLY.resolveStreamUrl(xstore, { trackId: trackId, quality: quality }, xopts);
          }
        });
        if (out.error) return send(res, xstatus(out.status), out.error, textH);
        res.writeHead(out.status, out.headers);
        const stream = out.stream;
        stream.on('error', function () { try { res.destroy(); } catch (e) {} });
        res.on('close', function () { try { stream.destroy(); } catch (e) {} });
        stream.pipe(res);
        return;
      }
      if (sub === 'download-info') {
        return json(res, await XMLY.downloadInfo(xstore, { trackId: qp('trackId') || qp('id'), quality: qp('quality', 'auto') }, xopts));
      }
      if (sub === 'quota') {
        if (req.method !== 'GET') return send(res, 405, 'GET only', textH);
        return json(res, await XMLY.quota(xstore, xopts));
      }
      if (sub === 'login/config') return json(res, XMLY.loginConfig());
      if (sub === 'home') return json(res, await XMLY.home(xstore, { pageId: qp('pageId', ''), tabId: qp('tabId', '') }, xopts));
      if (sub === 'categories') return json(res, await XMLY.categories(xstore, xopts));
      if (sub === 'catalogue') {
        return json(res, await XMLY.catalogue(xstore, {
          groupId: qp('groupId'), metaId: qp('metaId'), categoryId: qp('categoryId'),
          sort: qp('sort', 1), page: qp('page', 1), pageSize: qp('pageSize', 20)
        }, xopts));
      }
      if (sub === 'ranking') return json(res, await XMLY.ranking(xstore, { categoryId: qp('categoryId', 0), rankingId: qp('rankingId', 0) }, xopts));
      if (sub === 'search') {
        return json(res, await XMLY.search(xstore, {
          q: qp('q') || qp('kw'), kind: qp('kind') || qp('type', 'all'), page: qp('page', 1), pageSize: qp('pageSize', 20)
        }, xopts));
      }
      if (sub === 'hotwords') return json(res, await XMLY.hotwords(xstore, xopts));
      if (sub === 'album') return json(res, await XMLY.album(xstore, { albumId: qp('albumId') }, xopts));
      if (sub === 'albumTracks') {
        const ascRaw = u.searchParams.get('asc');
        return json(res, await XMLY.albumTracks(xstore, {
          albumId: qp('albumId'), page: qp('page', 1), pageSize: qp('pageSize', 50),
          asc: ascRaw == null || ascRaw === '' ? undefined : !(ascRaw === '0' || ascRaw === 'false')
        }, xopts));
      }
      if (sub === 'albumComments') return json(res, await XMLY.albumComments(xstore, { albumId: qp('albumId'), page: qp('page', 1), pageSize: qp('pageSize', 10) }, xopts));
      if (sub === 'track') return json(res, await XMLY.track(xstore, { trackId: qp('trackId') || qp('id') }, xopts));
      if (sub === 'url') return json(res, await XMLY.url(xstore, { trackId: qp('trackId') || qp('id'), quality: qp('quality', 'auto') }, xopts));
      if (sub === 'related') return json(res, await XMLY.related(xstore, { albumId: qp('albumId') }, xopts));
      if (sub === 'profile') return json(res, await XMLY.profile(xstore, xopts));
      if (sub === 'subscriptions') return json(res, await XMLY.subscriptions(xstore, { page: qp('page', 1), pageSize: qp('pageSize', 30) }, xopts));
      if (sub === 'anchor/profile') return json(res, await XMLY.anchorProfile(xstore, { uid: qp('uid') || qp('id') }, xopts));
      if (sub === 'anchor/albums') {
        return json(res, await XMLY.anchorAlbums(xstore, {
          uid: qp('uid') || qp('id'), page: qp('page', 1), pageSize: qp('pageSize', 10), order: qp('order', 'default')
        }, xopts));
      }
      if (sub === 'anchor/tracks') {
        return json(res, await XMLY.anchorTracks(xstore, {
          uid: qp('uid') || qp('id'), page: qp('page', 1), pageSize: qp('pageSize', 20), order: qp('order', 'default')
        }, xopts));
      }
      if (sub === 'anchor/follow-state') return json(res, await XMLY.anchorFollowState(xstore, { uid: qp('uid') || qp('id') }, xopts));
      if (sub === 'updates') return json(res, await XMLY.updates(xstore, { limit: qp('limit', 30) }, xopts));
      if (sub === 'likes') return json(res, await XMLY.likes(xstore, { page: qp('page', 1), pageSize: qp('pageSize', 30) }, xopts));
      if (sub === 'history') return json(res, await XMLY.history(xstore, { page: qp('page', 1), pageSize: qp('pageSize', 20) }, xopts));
      if (sub === 'progress') {
        if (req.method === 'GET') return json(res, { items: DB.userProgressMap(db, uid, DB.libRootKey('xmly')) });
        if (req.method !== 'POST') return send(res, 405, 'GET/POST only', textH);
        if (!writeAllowed(ip, 10, 'xmly-progress')) return send(res, 429, '写得太频繁，请稍后再试', textH);
        const rec = await readJson(65536);
        const patch = {};
        if (rec.items && typeof rec.items === 'object') {
          Object.keys(rec.items).slice(0, 200).forEach(function (id) {
            const b = rec.items[id];
            if (b && typeof b === 'object' && /^xmly:[0-9]+$/.test(id)) {
              patch[id] = { p: Number(b.p) || 0, d: Number(b.d) || 0, done: !!b.done, t: Number(b.t) || Date.now() };
            }
          });
        } else if (rec.id) {
          const tid = String(rec.id);
          if (!/^xmly:[0-9]+$/.test(tid)) return send(res, 400, '声音 id 不合法', textH);
          const p2 = Number(rec.p);
          if (!isFinite(p2) || p2 < 0) return send(res, 400, 'bad progress', textH);
          patch[tid] = { p: p2, d: Number(rec.d) || 0, done: !!rec.done, t: Number(rec.t) || Date.now() };
        }
        if (!Object.keys(patch).length) return json(res, { ok: true, count: 0 });
        const n = DB.userProgressWrite(db, uid, DB.libRootKey('xmly'), patch);
        return json(res, { ok: true, count: n });
      }
      if (req.method === 'POST') {
        if (!writeAllowed(ip, 10, 'xmly')) return send(res, 429, '写得太频繁，请稍后再试', textH);
        const body = await readJson(65536);
        if (sub === 'login/sms') {
          if (!xadmin('只有管理员可以登录喜马拉雅')) return;
          return json(res, await XMLY.loginSms(xstore, { mobile: body.mobile, captcha: body.captcha }, xopts));
        }
        if (sub === 'login/verify') {
          if (!xadmin('只有管理员可以登录喜马拉雅')) return;
          return json(res, await XMLY.loginVerify(xstore, { challengeId: body.challengeId, code: body.code }, xopts));
        }
        if (sub === 'login/import') {
          if (!xadmin('只有管理员可以登录喜马拉雅')) return;
          return json(res, await XMLY.importCred(xstore, { credential: body.credential, deviceId: body.deviceId }, xopts));
        }
        if (sub === 'logout') {
          if (!xadmin('只有管理员可以退出喜马拉雅')) return;
          return json(res, await XMLY.logout(xstore, xopts));
        }
        if (sub === 'claim') {
          /* 领取听时：共享账号额度，全站用户都可领取（登录/退出才限管理员） */
          return json(res, await XMLY.claim(xstore, xopts));
        }
        if (sub === 'subscribe') return json(res, await XMLY.subscribe(xstore, { albumId: body.albumId, on: body.on }, xopts));
        if (sub === 'anchor/follow') return json(res, await XMLY.anchorFollow(xstore, { uid: body.uid || body.id, on: body.on }, xopts));
        if (sub === 'like') return json(res, await XMLY.like(xstore, { trackId: body.trackId, albumId: body.albumId, on: body.on }, xopts));
        if (sub === 'history/sync') return json(res, await XMLY.historySync(xstore, body, xopts));
        return send(res, 404, 'not found', textH);
      }
      return send(res, 404, 'not found', textH);
    } catch (e) {
      console.warn('[xmly] ' + sub + ' 失败：' + (e && e.message));
      const headers = { 'content-type': 'text/plain; charset=utf-8' };
      if (e && e.code) headers['x-xmly-code'] = String(e.code);
      if (e && e.retryAfterMs) headers['retry-after'] = String(Math.ceil(e.retryAfterMs / 1000));
      return send(res, xstatus(e && e.status), (e && e.message) || '喜马拉雅接口失败', headers);
    }
  }

  /* ── 云听点播专辑 / 有声书（/api/yting/<name>）：只读，默认开启；所有路由先查 online:yting:enabled ──
     名：status / featured / channels / layout / series / seriesSubjects / seriesItems / album /
     albumTracks / track / url(resolve) / stream / search / resolveAlbum / probe(管理员) / progress。
     错误回纯文本中文并带 x-yting-code 头与 retry-after；401 统一转 403（apiFetch 把 401 当 FM 会话失效）。 */
  if (p.indexOf('/api/yting/') === 0) {
    const sub = p.slice('/api/yting/'.length);
    const ystore = {
      get: function (k, d) { try { return DB.getSetting(db, k, d); } catch (e) { return d; } },
      set: function (k, v) { try { DB.setSetting(db, k, v); } catch (e) {} }
    };
    const yopts = {
      fetchImpl: fetch,
      skipCache: u.searchParams.get('refresh') === '1'
    };
    const textH = { 'content-type': 'text/plain; charset=utf-8' };
    const readYJson = async function (max) {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > (max || 65536)) { const er = new Error('请求体过大'); er.status = 413; throw er; }
      }
      if (!body) return {};
      try {
        const j = JSON.parse(body);
        return j && typeof j === 'object' ? j : {};
      } catch (e) { const er = new Error('请求格式错误'); er.status = 400; throw er; }
    };
    const ystatus = function (st) {
      const n = Number(st) || 502;
      return n === 401 ? 403 : n;
    };
    const qp = function (k, d) {
      const v = u.searchParams.get(k);
      return v == null || v === '' ? (d == null ? '' : d) : v;
    };
    /* 单一入口校验开关：status 始终可读（前端据此隐藏页签），其余全部 403 disabled
       （status 对外只给开关/指纹类摘要，不暴露内部计数与冷却细节） */
    if (sub === 'status' && req.method === 'GET') {
      const ys = YTING.status(ystore, yopts);
      const pub = { enabled: ys.enabled, source: ys.source, gateway: ys.gateway, legacy: ys.legacy, featuredCount: ys.featuredCount };
      if (me && me.role === 'admin') { pub.counters = ys.counters; pub.cooldowns = ys.cooldowns; pub.cacheSize = ys.cacheSize; }
      return json(res, pub);
    }
    if (!YTING.enabledOf(ystore)) {
      return send(res, 403, '云听内容已关闭', Object.assign({}, textH, { 'x-yting-code': 'disabled' }));
    }
    if (sub === 'probe') {
      if (!me || me.role !== 'admin') return send(res, 403, '只有管理员可以诊断云听接口', textH);
      try {
        return json(res, await YTING.probe(ystore, yopts));
      } catch (e) {
        return send(res, ystatus(e && e.status), (e && e.message) || '云听探针失败', textH);
      }
    }
    try {
      if (sub === 'stream') {
        if (req.method !== 'GET') return send(res, 405, 'method not allowed', textH);
        const out = await YSTREAM.openStream({
          trackId: qp('trackId') || qp('id'),
          quality: String(qp('quality', 'auto')),
          range: req.headers.range || '',
          fetchImpl: fetch,
          resolve: function (trackId, quality) {
            return YTING.resolveStreamUrl(ystore, { trackId: trackId, quality: quality }, yopts);
          }
        });
        if (out.error) return send(res, ystatus(out.status), out.error, textH);
        res.writeHead(out.status, out.headers);
        const stream = out.stream;
        stream.on('error', function () { try { res.destroy(); } catch (e) {} });
        res.on('close', function () { try { stream.destroy(); } catch (e) {} });
        stream.pipe(res);
        return;
      }
      if (sub === 'featured') return json(res, await YTING.featured(ystore, yopts));
      if (sub === 'channels') return json(res, await YTING.channels(ystore, yopts));
      if (sub === 'layout') return json(res, await YTING.layout(ystore, { menuId: qp('menuId'), pageNo: qp('pageNo', 0) }, yopts));
      if (sub === 'series') return json(res, await YTING.series(ystore, { seriesId: qp('seriesId') || qp('id') }, yopts));
      if (sub === 'seriesSubjects') return json(res, await YTING.seriesSubjects(ystore, { seriesId: qp('seriesId') || qp('id') }, yopts));
      if (sub === 'seriesItems') {
        return json(res, await YTING.seriesItems(ystore, {
          seriesId: qp('seriesId') || qp('id'), page: qp('page', 1), firstSubjectId: qp('firstSubjectId', '')
        }, yopts));
      }
      if (sub === 'album') return json(res, await YTING.album(ystore, { albumId: qp('albumId') }, yopts));
      if (sub === 'albumTracks') {
        const ascRaw = u.searchParams.get('asc');
        return json(res, await YTING.albumTracks(ystore, {
          albumId: qp('albumId'), page: qp('page', 1), pageSize: qp('pageSize', 5),
          asc: ascRaw == null || ascRaw === '' ? undefined : !(ascRaw === '0' || ascRaw === 'false')
        }, yopts));
      }
      if (sub === 'track') return json(res, await YTING.track(ystore, { trackId: qp('trackId') || qp('id') }, yopts));
      if (sub === 'url' || sub === 'resolve') {
        return json(res, await YTING.url(ystore, { trackId: qp('trackId') || qp('id'), quality: qp('quality', 'auto') }, yopts));
      }
      if (sub === 'search') return json(res, await YTING.searchAlbums(ystore, { q: qp('q') || qp('kw') }, yopts));
      if (sub === 'resolveAlbum') {
        return json(res, await YTING.resolveAlbum(ystore, { input: qp('input') || qp('q') }, yopts));
      }
      if (sub === 'progress') {
        if (req.method === 'GET') return json(res, { items: DB.userProgressMap(db, uid, DB.libRootKey('yting')) });
        if (req.method !== 'POST') return send(res, 405, 'GET/POST only', textH);
        if (!writeAllowed(ip, 10, 'yting-progress')) return send(res, 429, '写得太频繁，请稍后再试', textH);
        const rec = await readYJson(65536);
        const patch = {};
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
          if (!progRe.test(tid)) return send(res, 400, '声音 id 不合法', textH);
          const p2 = Number(rec.p);
          if (!isFinite(p2) || p2 < 0) return send(res, 400, 'bad progress', textH);
          patch[tid] = { p: p2, d: Number(rec.d) || 0, done: !!rec.done, t: Number(rec.t) || Date.now() };
        }
        if (!Object.keys(patch).length) return json(res, { ok: true, count: 0 });
        const n = DB.userProgressWrite(db, uid, DB.libRootKey('yting'), patch);
        return json(res, { ok: true, count: n });
      }
      return send(res, 404, 'not found', textH);
    } catch (e) {
      console.warn('[yting] ' + sub + ' 失败：' + (e && e.message));
      const headers = { 'content-type': 'text/plain; charset=utf-8' };
      if (e && e.code) headers['x-yting-code'] = String(e.code);
      if (e && e.retryAfterMs) headers['retry-after'] = String(Math.ceil(e.retryAfterMs / 1000));
      return send(res, ystatus(e && e.status), (e && e.message) || '云听接口失败', headers);
    }
  }

  /* ── 云听广播（/api/yt/<name>）：目录/节目单/回听，服务端签名转发 ──
     名：stations / programs / provinces / categories / listenback。
     仅做带 sign 的转发 + 短缓存，响应原样回明文 JSON；直播/回听流前端直连（源站带 ACAO:*）。 */
  if (p.indexOf('/api/yt/') === 0) {
    const name = p.slice('/api/yt/'.length);
    const params = {};
    u.searchParams.forEach(function (v, k) { params[k] = v; });
    try {
      const data = await YT.ytGet(name, params);
      return json(res, { ok: true, data: data });
    } catch (e) {
      /* 日志只记 name，不打印 sign/timestamp */
      console.warn('[yt] ' + name + ' 失败：' + (e && e.message));
      return send(res, (e && e.status) || 502, '云听接口失败：' + (e && e.message));
    }
  }

  /* ── 喜马拉雅补充台直播清单反代（/api/xm/playlist/<id>/<64|24>.m3u8）──
     喜马拉雅清单域只放行 Origin=https://www.ximalaya.com，浏览器 hls.js 直连会 403；
     这里在服务端取清单（不带 Origin，200），回吐给同源页面。清单里的分片是绝对 CDN 地址
     且 ACAO:*，由播放器直连，不必再代理。安卓原生 ExoPlayer 走原始直链，不经此处。 */
  if (p.indexOf('/api/xm/playlist/') === 0) {
    const m = /^\/api\/xm\/playlist\/(\d{1,19})\/(64|24)\.m3u8$/.exec(p);
    if (!m) return send(res, 400, 'bad playlist path');
    try {
      const url = await XM.playlistUrl(m[1], m[2]);
      if (!url) return send(res, 404, 'no line');
      const up = await fetch(url, {
        signal: AbortSignal.timeout(8000),
        headers: {
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
          'referer': 'https://www.ximalaya.com/',
          'accept': '*/*'
        }
      });
      if (!up.ok) return send(res, 502, 'upstream ' + up.status);
      const text = await up.text();
      return send(res, 200, text, {
        'content-type': 'application/vnd.apple.mpegurl',
        'access-control-allow-origin': '*',
        'cache-control': 'no-store'
      });
    } catch (e) {
      console.warn('[xm] playlist ' + m[1] + '/' + m[2] + ' 失败：' + (e && e.message));
      return send(res, 502, 'xm playlist: ' + (e && e.message));
    }
  }

  /* ── 所在省份（/api/geo/province）：给「本地台」决定加载哪一省的电台 ──
     按访问者 IP 粗定位到省；定位不到就回落湖北省。

     两种情况要分开：
     - 访问者直连本机（局域网 IP）：服务端按自己的出口 IP 定位 ≈ 访问者所在地，可信；
     - 经反向代理 / SSH 隧道进来：服务端看到的可能是隧道 IP，定位结果不可信，
       这时用服务端自己的出口 IP 顶替，并标记 tunneled=true，
       让前端改用浏览器直连定位来校准。 */
  if (p === '/api/geo/province') {
    try {
      let ip = '';
      let viaProxy = false;
      /* 有代理头就用真实客户端 IP；没有就用 socket 地址 */
      const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
      if (fwd) { ip = fwd; viaProxy = true; }
      else ip = (req.socket.remoteAddress || '').replace('::ffff:', '');
      /* 局域网地址在 IP 库里查不到省，改用服务端自己的出口 IP 定位 */
      const tunneled = viaProxy || GEO.isPrivateIp(ip);
      if (tunneled) ip = '';
      const at = await GEO.locateProvince(ip);
      const prov = at.ok
        ? { code: at.code, name: at.name }
        : GEO.DEFAULT_PROVINCE;
      return json(res, {
        ok: true,
        data: {
          code: prov.code,
          name: prov.name,
          city: at.city || '',
          located: !!at.ok,
          /* 经隧道/代理进来时，服务端侧的位置不是访问者的位置 */
          tunneled: tunneled,
          error: at.ok ? '' : (at.error || '')
        }
      });
    } catch (e) {
      /* 定位本身出错不该让页面挂掉：直接给默认省 */
      return json(res, {
        ok: true,
        data: {
          code: GEO.DEFAULT_PROVINCE.code,
          name: GEO.DEFAULT_PROVINCE.name,
          city: '', located: false, tunneled: false, error: (e && e.message) || '定位失败'
        }
      });
    }
  }

  const rel = p === '/' ? 'index.html' : p.replace(/^[/]+/, '');
  if (!isStaticRel(rel)) return send(res, 404, 'not found');
  let file;
  try { file = inside(APP_ROOT, rel); } catch (e) { return send(res, 403, 'forbidden'); }
  try {
    const st = await fsp.stat(file);
    /* index.html 决定 css/js 的版本号：可以缓存，但每次都要回源校验。
       etag 里已经带了资源指纹，HTML 和资源都没变就是 304，手机端每次启动只多一个 RTT，不重下整页 */
    const ver = rel === 'index.html' ? await assetsVersion() : '';
    /* 自托管字体按版本目录放，内容不可变：长缓存，避免每次启动重验上百个分片。
       css/fonts.css 与其余静态资源仍走 no-cache + ETag，换版只需升目录名。 */
    const cc = cacheControlFor(rel);
    /* 内容没变就别重发：ETag 用 size+mtime，比每次算哈希便宜；no-cache 让浏览器每次回来问一句 */
    const tag = st.size.toString(16) + '-' + Math.round(st.mtimeMs).toString(16) + (ver ? '-' + ver : '');
    const etag = 'W/"' + tag + '"';
    const inm = String(req.headers['if-none-match'] || '');
    if (inm && (inm === etag || inm === '*')) {
      res.writeHead(304, { 'etag': etag, 'cache-control': cc });
      return res.end();
    }
    let buf = await fsp.readFile(file);
    /* 把 index.html 里 css/js 的 ?v= 换成内容指纹：文件一改 URL 就变，安卓 WebView 不会再拿旧样式 */
    if (ver) buf = Buffer.from(buf.toString('utf8').replace(/(\.(?:css|js))\?v=[\w.-]*/g, '$1?v=' + ver));
    return send(res, 200, buf, {
      'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'etag': etag,
      'cache-control': cc,
      'content-length': String(buf.length)
    });
  } catch (e) {
    return send(res, 404, 'not found');
  }
}

const server = http.createServer(function (req, res) {
  handleRequest(req, res).catch(function (e) {
    console.log('[request] 未处理异常：' + ((e && e.stack) || e));
    try {
      if (!res.headersSent) send(res, 500, 'server error');
      else res.destroy();
    } catch (e2) { try { res.destroy(); } catch (e3) {} }
  });
});

server.on('error', function (e) {
  if (e.code === 'EADDRINUSE') console.error('端口 ' + port + ' 已被占用，换一个：--port 8081');
  else console.error('启动失败: ' + e.message);
  process.exit(1);
});

/* 进度现在是同步写库（一次事务），退出不用再补落盘；关掉数据库连接即可 */
function shutdown() {
  if (watchTick) { clearInterval(watchTick); watchTick = 0; }
  try { VIDEO.stop(); } catch (e) {}
  try { libWatcher.stopAll(); } catch (e) {}
  try { db.close(); } catch (e) {}
  process.exit(0);
}
['SIGINT', 'SIGTERM'].forEach(function (sig) { process.on(sig, shutdown); });

/* 兜底：http handler 是 async 的，单条请求里漏网的异常会变成 unhandledRejection，
   Node 默认会直接退出进程。家用媒体服务宁可记日志也不要被一个坏请求带崩。 */
process.on('unhandledRejection', function (e) {
  console.log('[unhandledRejection] ' + ((e && e.stack) || e));
});

server.listen(port, host, function () {
  /* 启动时给已开启自动监听的库挂上 chokidar（默认关，用户逐个打开） */
  syncWatchers();
  /* 桌面 App 可能也在跑并改过 watch：60 秒对一次账 */
  watchTick = setInterval(syncWatchers, 60000);
  if (watchTick.unref) watchTick.unref();
  const users = DB.listUsers(db);
  console.log('星海 FM · http://' + host + ':' + port + '/');
  /* 监听全部网卡时，把局域网地址打出来：没有域名时小程序 / 手机浏览器要填的就是它 */
  if (host === '0.0.0.0' || host === '::') {
    try {
      const lan = [];
      const nets = os.networkInterfaces();
      Object.keys(nets).forEach(function (name) {
        (nets[name] || []).forEach(function (ni) {
          if (ni && ni.family === 'IPv4' && !ni.internal) lan.push(ni.address);
        });
      });
      lan.forEach(function (ip) { console.log('  局域网 · http://' + ip + ':' + port + '/'); });
    } catch (e) {}
  }
  console.log('数据库 · ' + dataFilePath() + '（用户 ' + users.length + ' 个' + (NO_AUTH ? '，--no-auth 免密' : '') + '）');
  users.forEach(function (u) {
    const libs = DB.listLibs(db, u.id);
    console.log('  ' + (u.role === 'admin' ? '*' : ' ') + ' ' + u.username + '  资源库 ' + libs.length + ' 个');
  });
  /* 微信业务域名校验文件：放了就把可访问地址打出来，配小程序后台时直接抄 */
  try {
    fs.readdirSync(WX_VERIFY_DIR).filter(function (n) { return /^[A-Za-z0-9_-][A-Za-z0-9_.-]*\.txt$/i.test(n); })
      .forEach(function (n) { console.log('微信业务域名校验 · /' + n + '（文件 ' + path.join(WX_VERIFY_DIR, n) + '）'); });
  } catch (e) {}
  if (DEBUG_REQ) console.log('调试日志已开（FM_DEBUG=1）：/api/media、/api/progress 等逐个记一行');
  const ff = TC.findFfmpeg();
  if (ff) console.log('ffmpeg · ' + ff);
  else {
    console.log('ffmpeg · 未找到，flv 将无法播放');
    console.log('  安装：macOS「brew install ffmpeg」｜Debian/Ubuntu「sudo apt install ffmpeg」');
    console.log('  装过仍报这个（常见于 launchd / GUI 启动，PATH 里没有 brew 目录）：');
    console.log('    FM_FFMPEG=/opt/homebrew/bin/ffmpeg node tools/serve.js');
    console.log(TC.explain());
  }
  /* 转码缓存清理：翻目录和首屏不抢 IO，延后几秒再做 */
  setTimeout(function () {
    TC.sweep(tcDir(), TC.DEFAULT_MAX).catch(function () {});
  }, 8000);
  /* 云听目录/榜单后台预热：服务重启后首次打开电台列表不用现算 31 省聚合 */
  setTimeout(function () {
    try { YT.warmup().catch(function () {}); } catch (e) {}
  }, 1500);
});
