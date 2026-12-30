'use strict';
/* ── netease.js · 网易云音乐在线接口（eapi）────────────────────────────────
 *
 * 参考 jianyin 的 netease-api（NeteaseCrypto / NeteaseClient / NeteaseWebLoginActivity）：
 *   - 请求走 interface.music.163.com/eapi/*（AES-128-ECB + MD5 salt，与 jianyin EAPI 一致）；
 *   - Cookie 头沿用 jianyin 的桌面 Headers 与默认匿名 Cookie，登录判定看 MUSIC_U；
 *   - jianyin 用 Android WebView 打开 music.163.com 抓 CookieManager；网页/多用户服务端
 *     读不到第三方域 Cookie，改为二维码登录：服务端在 803 响应里抓 Set-Cookie 保存。
 * 管理员扫码登录后 Cookie 存 fm.db settings（online:netease:auth），所有 fm 用户共用。
 *
 * 接口函数都接受 store = { get(key, def), set(key, val) }；opts 可注入 fetchImpl/now/
 * skipCache 供单测使用。所有网络与上游错误转成带 status 的中文 Error。
 */

const crypto = require('node:crypto');
/* 二维码生成用 npm 包 qrcode-generator（延迟加载，避免依赖缺失时影响启动） */
let qrcodeLib = null;

const EAPI_HOST = 'https://interface.music.163.com';
const EAPI_KEY = 'e82ckenh8dichen8';
const EAPI_SEP = '-36cd479b6b5-';
/* weapi（网页端）：账号资料接口用 weapi 更稳（第三方实现读昵称/头像普遍走它），eapi 作兜底 */
const WEAPI_HOST = 'https://music.163.com';
const WEAPI_IV = Buffer.from('0102030405060708');
const WEAPI_PRESET_KEY = Buffer.from('0CoJUm6Qyw8W8jud');
const WEAPI_PUBLIC_KEY = '-----BEGIN PUBLIC KEY-----\nMIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDgtQn2JZ34ZC28NWYpAUd98iZ37BUrX/aKzmFbt7clFSs6sXqHauqKWqdtLkF2KexO40H1YTX8z2lSgBBOAxLsvaklV8k4cBFK9snQXE9/DDaFt6Rr7iVZMldczhC0JNgTz+SHXT6CBHuX3e9SdB1Ua44oncaTWz7OBGLbCiK45wIDAQAB\n-----END PUBLIC KEY-----';
const WEAPI_KEY_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
/* 默认匿名 Cookie（与服务端请求头一致；不含登录凭证，仅用于通过网关基础校验） */
const DEFAULT_COOKIE = 'os=pc; appver=8.10.35';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const KEY_AUTH = 'online:netease:auth';
const QR_TTL = 5 * 60 * 1000;
const TIMEOUT_MS = 8000;
const LEVELS = ['standard', 'higher', 'exhigh', 'lossless'];
const DEFAULT_LEVEL = 'exhigh';
const HOT_PLAYLIST_ID = 3778678;   /* 热歌榜 */
const CHART_LIMIT = 10;            /* 榜单页每榜 10 首，首页只展示前 3 */
const CHART_DEFS = [
  { key: 'surge', id: 19723756, name: '飙升榜', sub: '每小时更新' },
  { key: 'fresh', id: 3779629, name: '新歌榜', sub: '每日更新' }
];
/* 排行榜页白名单（id 取自网易云公开榜单目录，不在运行时动态拉目录）：
   推荐区与官方榜不重复；官方榜只取 Top 3 作卡片预览，其余分组只返回元数据，
   完整曲目在点开详情或点卡片播放时才走 playlist() 取回。 */
const RANKING_PREVIEW_LIMIT = 3;
const RANKING_DEFS = {
  recommend: [
    { key: 'rap', id: 991319590, name: '网易云中文说唱榜', short: '中文说唱榜', sub: '每周五更新', theme: 'rap' },
    { key: 'trend', id: 13372522766, name: '潮流风向榜', short: '潮流风向榜', sub: '每日更新', theme: 'trend' },
    { key: 'share', id: 18176153161, name: '实时分享榜', short: '实时分享榜', sub: '每小时更新', theme: 'share' },
    { key: 'folk', id: 5059661515, name: '网易云民谣榜', short: '民谣榜', sub: '每周五更新', theme: 'folk' },
    { key: 'guofeng', id: 5059642708, name: '网易云国风榜', short: '国风榜', sub: '每周五更新', theme: 'guofeng' },
    { key: 'westnew', id: 2809577409, name: '网易云欧美新歌榜', short: '欧美新歌榜', sub: '每日更新', theme: 'west' }
  ],
  official: [
    { key: 'hot', id: 3778678, name: '热歌榜', short: '热歌榜', sub: '每日更新', theme: 'hot' },
    { key: 'surge', id: 19723756, name: '飙升榜', short: '飙升榜', sub: '每日更新', theme: 'surge' },
    { key: 'fresh', id: 3779629, name: '新歌榜', short: '新歌榜', sub: '每日更新', theme: 'fresh' },
    { key: 'original', id: 2884035, name: '原创榜', short: '原创榜', sub: '每周四更新', theme: 'original' }
  ],
  genre: [
    { key: 'genre-guofeng', id: 5059642708, name: '网易云国风榜', short: '国风榜', sub: '每周五更新', theme: 'guofeng' },
    { key: 'genre-folk', id: 5059661515, name: '网易云民谣榜', short: '民谣榜', sub: '每周五更新', theme: 'folk' },
    { key: 'genre-rock', id: 5059633707, name: '网易云摇滚榜', short: '摇滚榜', sub: '每周五更新', theme: 'rock' },
    { key: 'genre-classic', id: 71384707, name: '网易云古典榜', short: '古典榜', sub: '每周四更新', theme: 'classic' },
    { key: 'genre-electro', id: 1978921795, name: '网易云电音榜', short: '电音榜', sub: '每周五更新', theme: 'electro' },
    { key: 'genre-acg', id: 71385702, name: '网易云ACG榜', short: 'ACG榜', sub: '每周四更新', theme: 'acg' },
    { key: 'genre-rap', id: 991319590, name: '网易云中文说唱榜', short: '中文说唱榜', sub: '每周五更新', theme: 'rap' },
    { key: 'genre-rnb', id: 12225155968, name: '欧美R&B榜', short: '欧美R&B榜', sub: '每周五更新', theme: 'rnb' },
    { key: 'genre-kr', id: 745956260, name: '网易云韩语榜', short: '韩语榜', sub: '每周四更新', theme: 'kr' },
    { key: 'genre-jp', id: 5059644681, name: '网易云日语榜', short: '日语榜', sub: '每周二更新', theme: 'jp' },
    { key: 'genre-wh', id: 2809513713, name: '网易云欧美热歌榜', short: '欧美热歌榜', sub: '每周四更新', theme: 'wh' },
    { key: 'genre-glrap', id: 14028249541, name: '网易云全球说唱榜', short: '全球说唱榜', sub: '每周五更新', theme: 'rap2' }
  ],
  global: [
    { key: 'billboard', id: 60198, name: '美国Billboard榜', short: '美国 Billboard', sub: '每周三更新', theme: 'gl1' },
    { key: 'uk', id: 180106, name: 'UK排行榜周榜', short: '英国 UK', sub: '每周一更新', theme: 'gl2' },
    { key: 'oricon', id: 60131, name: '日本Oricon榜', short: '日本 Oricon', sub: '每周四更新', theme: 'gl3' },
    { key: 'nrj', id: 27135204, name: '法国NRJ榜', short: '法国 NRJ', sub: '每周五更新', theme: 'gl4' },
    { key: 'tophit', id: 6939992364, name: '俄罗斯TopHit榜', short: '俄罗斯 TopHit', sub: '每周五更新', theme: 'gl5' },
    { key: 'beatport', id: 3812895, name: 'Beatport全球电子舞曲榜', short: 'Beatport 电音', sub: '每周三更新', theme: 'gl6' }
  ]
};

const statusCache = { key: '', at: 0, value: null };
const homeCache = { at: 0, value: null };
const rankingsCache = { at: 0, value: null };
const searchCache = new Map();
const suggestCache = new Map();
const artistTopCache = new Map();
const artistListCache = new Map();
const artistAlbumCache = new Map();
/* 网易云已关注歌手（当前账号，跟随 Cookie 隔离；5 分钟缓存） */
const artistFollowCache = { key: '', at: 0, value: null };
const albumCache = new Map();
const playlistCache = new Map();
const simiCache = new Map();
const plListCache = new Map();
const squareCache = { at: 0, value: null };
const squareCatCache = new Map();
const newsongCache = new Map();
const dailyCache = { day: '', value: null };
const pending = new Map();

/* 心动模式会话状态：按登录 Cookie 隔离（换账号/退出/清缓存即重置）；heard 记录本会话已返回过的曲目用于去重 */
const heartState = {
  key: '',
  uid: 0,
  pid: '',
  seeds: [],
  seedIdx: 0,
  used: new Set(),
  heard: new Set(),
  batch: null,
  at: 0,
  cursorSeed: '',
  lastId: ''
};
const HEART_COUNT = 30;
const HEART_HOLD_MS = 10 * 60 * 1000;
const HEART_MAX_EMPTY = 3;

function resetHeart() {
  heartState.key = '';
  heartState.uid = 0;
  heartState.pid = '';
  heartState.seeds = [];
  heartState.seedIdx = 0;
  heartState.used = new Set();
  heartState.heard = new Set();
  heartState.batch = null;
  heartState.at = 0;
  heartState.cursorSeed = '';
  heartState.lastId = '';
}

function makeErr(msg, status) {
  const e = new Error(msg);
  e.status = status || 502;
  return e;
}

function md5(s) {
  return crypto.createHash('md5').update(String(s), 'utf8').digest('hex');
}

/* eapi 密文：apiPath(把 /eapi 换成 /api) + 分隔 + JSON + 分隔 + md5(salt 拼接) */
function eapiEncrypt(apiPath, payload) {
  const data = JSON.stringify(payload == null ? {} : payload);
  const path = String(apiPath).replace(/^\/eapi\//, '/api/');
  const digest = md5('nobody' + path + 'use' + data + 'md5forencrypt');
  const message = path + EAPI_SEP + data + EAPI_SEP + digest;
  const cipher = crypto.createCipheriv('aes-128-ecb', Buffer.from(EAPI_KEY, 'utf8'), null);
  return Buffer.concat([cipher.update(message, 'utf8'), cipher.final()]).toString('hex').toUpperCase();
}

function httpsUrl(u) {
  const s = String(u || '').trim();
  if (!s) return '';
  return /^http:\/\//i.test(s) ? 'https://' + s.slice(7) : s;
}

/* weapi 密文：AES-128-CBC 双层（固定 presetKey → 随机 16 位密钥），随机密钥再用固定 RSA 公钥无填充加密 */
function weapiAes(text, key) {
  const cipher = crypto.createCipheriv('aes-128-cbc', key, WEAPI_IV);
  return Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]).toString('base64');
}
function weapiSecret() {
  const bytes = crypto.randomBytes(16);
  let out = '';
  for (let i = 0; i < 16; i++) out += WEAPI_KEY_CHARS[bytes[i] % WEAPI_KEY_CHARS.length];
  return out;
}
function weapiEncrypt(payload, secretKey) {
  const json = JSON.stringify(payload == null ? {} : payload);
  const sk = String(secretKey || weapiSecret()).slice(0, 16);
  const params = weapiAes(weapiAes(json, WEAPI_PRESET_KEY), Buffer.from(sk, 'utf8'));
  const reversed = Buffer.from(sk.split('').reverse().join(''), 'utf8');
  const padded = Buffer.concat([Buffer.alloc(Math.max(0, 128 - reversed.length)), reversed]);
  const encSecKey = crypto.publicEncrypt(
    { key: WEAPI_PUBLIC_KEY, padding: crypto.constants.RSA_NO_PADDING },
    padded
  ).toString('hex');
  return { params: params, encSecKey: encSecKey };
}

/* ── Cookie 工具 ── */
const COOKIE_ATTRS = { path: 1, domain: 1, expires: 1, 'max-age': 1, httponly: 1, secure: 1, samesite: 1, priority: 1 };

function parseCookieHeader(raw) {
  const out = {};
  String(raw || '').split(';').forEach(function (part) {
    const s = part.trim();
    if (!s) return;
    const i = s.indexOf('=');
    if (i <= 0) return;
    const k = s.slice(0, i).trim();
    const v = s.slice(i + 1).trim();
    if (!k || /[\r\n;]/.test(k) || /[\r\n;]/.test(v)) return;
    if (COOKIE_ATTRS[k.toLowerCase()]) return;
    out[k] = v;
  });
  return out;
}

function parseSetCookies(headers, res) {
  let list = [];
  if (headers && typeof headers.getSetCookie === 'function') list = headers.getSetCookie() || [];
  else if (res && res.headers && typeof res.headers.raw === 'function') list = res.headers.raw()['set-cookie'] || [];
  else if (headers && typeof headers.get === 'function') {
    const one = headers.get('set-cookie');
    /* 老运行时（Node 18）没有 getSetCookie，多条 Set-Cookie 会按 ", " 并成一条：
       按「逗号 + 下一个 name=」拆开，别被 Expires=Wed, 21 Oct… 里的逗号骗了 */
    if (one) list = String(one).split(/,(?=\s*[^;,=\s]+=)/);
  }
  const out = {};
  list.forEach(function (line) {
    const first = String(line || '').split(';')[0].trim();
    if (!first) return;
    const i = first.indexOf('=');
    if (i <= 0) return;
    out[first.slice(0, i).trim()] = first.slice(i + 1).trim();
  });
  return out;
}

function cookieHeaderFromAuth(auth) {
  const map = Object.assign({}, parseCookieHeader(DEFAULT_COOKIE), (auth && auth.cookies) || {});
  if (!map.os) map.os = 'pc';
  if (!map.appver) map.appver = '8.10.35';
  return Object.keys(map).map(function (k) { return k + '=' + map[k]; }).join('; ');
}

/* ── 存储 ── */
function readAuth(store) {
  let raw = '';
  try { raw = store && typeof store.get === 'function' ? (store.get(KEY_AUTH, '') || '') : ''; } catch (e) { raw = ''; }
  if (!raw) return { cookies: {}, nickname: '', avatar: '', vipType: 0, updatedAt: 0 };
  try {
    const j = JSON.parse(raw);
    const cookies = (j && typeof j.cookies === 'object' && j.cookies) || {};
    return {
      cookies: cookies,
      nickname: String((j && j.nickname) || ''),
      avatar: String((j && j.avatar) || ''),
      vipType: Number((j && j.vipType) || 0),
      updatedAt: Number((j && j.updatedAt) || 0)
    };
  } catch (e) {
    return { cookies: {}, nickname: '', avatar: '', vipType: 0, updatedAt: 0 };
  }
}

function writeAuth(store, auth) {
  if (!store || typeof store.set !== 'function') return;
  try { store.set(KEY_AUTH, JSON.stringify(auth)); } catch (e) {}
}

function hasLogin(auth) {
  return !!(auth && auth.cookies && String(auth.cookies.MUSIC_U || '').trim());
}

/* ── 网络 ── */
async function eapiRequest(path, payload, cookieHeader, deps) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw makeErr('当前环境不支持网络请求', 500);
  const body = new URLSearchParams({ params: eapiEncrypt(path, payload) }).toString();
  let res;
  try {
    const init = {
      method: 'POST',
      headers: {
        'Accept': '*/*',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        'Content-Type': 'application/x-www-form-urlencoded',
        'Referer': 'https://music.163.com',
        'Origin': 'https://music.163.com',
        'User-Agent': UA,
        'Cookie': cookieHeader || cookieHeaderFromAuth(null)
      },
      body: body
    };
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') init.signal = AbortSignal.timeout(TIMEOUT_MS);
    res = await fetchImpl(EAPI_HOST + path, init);
  } catch (e) {
    if (e && e.status) throw e;
    throw makeErr('网易云接口请求超时或网络不可用', 502);
  }
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) { throw makeErr('网易云接口返回无法解析', 502); }
  if (res && res.status && !res.ok) {
    throw makeErr('网易云接口响应异常 (HTTP ' + res.status + ')', 502);
  }
  const setCookie = parseSetCookies(res && res.headers, res);
  return { json: json || {}, setCookie: setCookie };
}

/* weapi 请求：POST 到 music.163.com，body 为 params + encSecKey */
async function weapiRequest(path, payload, cookieHeader, deps) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw makeErr('当前环境不支持网络请求', 500);
  const form = weapiEncrypt(payload);
  const body = new URLSearchParams({ params: form.params, encSecKey: form.encSecKey }).toString();
  let res;
  try {
    const init = {
      method: 'POST',
      headers: {
        'Accept': '*/*',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        'Content-Type': 'application/x-www-form-urlencoded',
        'Referer': 'https://music.163.com',
        'Origin': 'https://music.163.com',
        'User-Agent': UA,
        'Cookie': cookieHeader || cookieHeaderFromAuth(null)
      },
      body: body
    };
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') init.signal = AbortSignal.timeout(TIMEOUT_MS);
    res = await fetchImpl(WEAPI_HOST + path + '?csrf_token=', init);
  } catch (e) {
    if (e && e.status) throw e;
    throw makeErr('网易云接口请求超时或网络不可用', 502);
  }
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) { throw makeErr('网易云接口返回无法解析', 502); }
  if (res && res.status && !res.ok) {
    throw makeErr('网易云接口响应异常 (HTTP ' + res.status + ')', 502);
  }
  return { json: json || {} };
}

function depsOf(opts) {
  const o = opts || {};
  return {
    fetchImpl: o.fetchImpl || globalThis.fetch,
    now: typeof o.now === 'function' ? o.now : Date.now,
    skipCache: !!o.skipCache
  };
}

/* ── 归一化 ── */
function normArtist(v) {
  if (Array.isArray(v)) return v.map(function (a) { return (a && (a.name || a)) || ''; }).filter(Boolean);
  if (typeof v === 'string' && v) return [v];
  return [];
}

function normalizeSong(src, detail) {
  const s = src || {};
  const d = detail || null;
  const ar = (d && d.ar) || s.ar || s.artists || [];
  const al = (d && d.al) || s.al || s.album || {};
  return {
    id: String((d && d.id) || s.id || ''),
    name: String((d && d.name) || s.name || ''),
    artist: normArtist(ar),
    album: String(al.name || ''),
    pic: httpsUrl((d && d.al && d.al.picUrl) || al.picUrl || (s.album && s.album.picUrl) || ''),
    duration: Number((d && d.dt) || s.dt || s.duration || 0),
    fee: Number(s.fee != null ? s.fee : ((d && d.fee) || 0)),
    publishTime: Number((d && d.al && d.al.publishTime) || al.publishTime || 0)
  };
}

/* 歌手 / 专辑搜索结果归一化（字段缺失时给安全默认值，前端不猜字段） */
function normalizeArtistItem(a) {
  const s = a || {};
  const alias = Array.isArray(s.alias) ? s.alias : (Array.isArray(s.alia) ? s.alia : []);
  return {
    id: String(s.id || ''),
    name: String(s.name || ''),
    alias: alias.map(String).filter(Boolean),
    pic: httpsUrl(s.picUrl || s.img1v1Url || ''),
    musicSize: Number(s.musicSize || 0),
    albumSize: Number(s.albumSize || 0)
  };
}

function normalizeAlbumItem(a) {
  const s = a || {};
  const ar = s.artist || (Array.isArray(s.artists) ? s.artists[0] : null) || {};
  return {
    id: String(s.id || ''),
    name: String(s.name || ''),
    artist: String(ar.name || ''),
    artistId: String(ar.id || ''),
    pic: httpsUrl(s.picUrl || s.blurPicUrl || ''),
    publishTime: Number(s.publishTime || 0),
    size: Number(s.size || 0),
    company: String(s.company || '')
  };
}

function normalizeTrack(t) {
  const s = t || {};
  return {
    id: String(s.id || ''),
    name: String(s.name || ''),
    artist: normArtist(s.ar || s.artists || []),
    album: String((s.al && s.al.name) || (s.album && s.album.name) || ''),
    pic: httpsUrl((s.al && s.al.picUrl) || (s.album && s.album.picUrl) || s.picUrl || ''),
    duration: Number(s.dt || s.duration || 0),
    fee: Number(s.fee != null ? s.fee : 0)
  };
}

/* 歌单广场卡片：兼容 personalized / playlist/list / highquality 三种返回字段 */
function normalizePlaylistItem(it) {
  const s = it || {};
  const creator = s.creator || {};
  return {
    id: String(s.id || ''),
    name: String(s.name || ''),
    pic: httpsUrl(s.coverImgUrl || s.picUrl || s.coverUrl || ''),
    playCount: Number(s.playCount || s.playcount || 0),
    trackCount: Number(s.trackCount || 0),
    creator: String(creator.nickname || s.creatorNickname || '')
  };
}

/* ── 账号 ── */
function parseAccountJson(j) {
  const x = j || {};
  const p = x.profile;
  const a = x.account;
  if (x.code === 200 && p && a && !a.anonimousUser) {
    return {
      ok: true,
      profile: {
        nickname: String(p.nickname || ''),
        avatar: httpsUrl(p.avatarUrl || p.avatar || a.avatarUrl || a.avatar || ''),
        userId: Number(p.userId || a.id || 0),
        vipType: Number(a.vipType || p.vipType || 0)
      }
    };
  }
  return { ok: false, code: Number(x.code || 0) };
}

/* 账号资料：优先走 weapi（w/nuser/account/get 在网页端接口下最稳，第三方读昵称/头像普遍用它），
   失败、缺头像或昵称时再回落 eapi 补齐；两边都失败时返回首轮结果供 status 判断是否失效 */
async function fetchAccount(auth, deps) {
  const cookie = cookieHeaderFromAuth(auth);
  const csrf = String((auth && auth.cookies && auth.cookies.__csrf) || '');
  let first = null;
  try {
    const res = await weapiRequest('/weapi/w/nuser/account/get', csrf ? { csrf_token: csrf } : {}, cookie, deps);
    first = parseAccountJson(res.json);
  } catch (e) {
    first = { ok: false, code: 0 };
  }
  if (first.ok && first.profile.avatar && first.profile.nickname) return first;
  let second = null;
  try {
    const res = await eapiRequest('/eapi/w/nuser/account/get', {}, cookie, deps);
    second = parseAccountJson(res.json);
  } catch (e) {
    second = null;
  }
  if (second && second.ok) {
    if (!first.ok) return second;
    return {
      ok: true,
      profile: {
        nickname: second.profile.nickname || first.profile.nickname,
        avatar: second.profile.avatar || first.profile.avatar,
        userId: second.profile.userId || first.profile.userId,
        vipType: second.profile.vipType || first.profile.vipType
      }
    };
  }
  return first;
}

function invalidateStatusCache() {
  statusCache.key = '';
  statusCache.at = 0;
  statusCache.value = null;
}
/* 账号态相关缓存（首页 / 搜索 / 新歌 / 每日 / 心动 / 关注 / 热门歌单）：
   扫码换号、退出、登录失效时一起清，避免把旧账号的宝藏歌单和个性化内容继续端出去 */
function resetAccountCaches() {
  homeCache.at = 0;
  searchCache.clear();
  newsongCache.clear();
  dailyCache.day = '';
  dailyCache.value = null;
  resetHeart();
  artistFollowCache.key = '';
  artistFollowCache.at = 0;
  artistFollowCache.value = null;
  squareCache.at = 0;
  squareCache.value = null;
  squareCatCache.clear();
}

async function status(store, opts) {
  const deps = depsOf(opts);
  const auth = readAuth(store);
  if (!hasLogin(auth)) {
    return { loggedIn: false, nickname: '', avatar: '', vipType: 0, updatedAt: auth.updatedAt || 0 };
  }
  const ck = cookieHeaderFromAuth(auth);
  if (!deps.skipCache && statusCache.value && statusCache.key === ck && deps.now() - statusCache.at < 30 * 1000) {
    return statusCache.value;
  }
  try {
    const acc = await fetchAccount(auth, deps);
    if (acc.ok) {
      auth.nickname = acc.profile.nickname;
      auth.avatar = acc.profile.avatar;
      auth.vipType = acc.profile.vipType;
      auth.updatedAt = auth.updatedAt || deps.now();
      writeAuth(store, auth);
      const val = {
        loggedIn: true, nickname: auth.nickname, avatar: auth.avatar,
        vipType: auth.vipType, updatedAt: auth.updatedAt || 0
      };
      statusCache.key = ck; statusCache.at = deps.now(); statusCache.value = val;
      return val;
    }
    /* 明确失效（code 301 / 200 但账号为匿名或缺资料）：清掉共享 Cookie，提示管理员重新扫码。
       风控、限流等其他返回码先保留登录态按旧资料返回 stale，别因一次上游抖动把全站登录清掉 */
    const code = Number(acc.code || 0);
    if (code !== 301 && code !== 200) {
      return {
        loggedIn: true, nickname: auth.nickname, avatar: auth.avatar,
        vipType: auth.vipType, updatedAt: auth.updatedAt || 0, stale: true
      };
    }
    /* 刚扫码登录 60 秒内，上游账号资料可能还没同步（返回 code 200 但 account/profile 为空）：
       先按本地登录态返回，别把刚写进去的共享 Cookie 清掉；过了宽限期仍为空再按失效处理 */
    if (code !== 301 && auth.updatedAt && deps.now() - auth.updatedAt < 60 * 1000) {
      return {
        loggedIn: true, nickname: auth.nickname, avatar: auth.avatar,
        vipType: auth.vipType, updatedAt: auth.updatedAt, stale: true
      };
    }
    invalidateStatusCache();
    resetAccountCaches();
    writeAuth(store, { cookies: {}, nickname: '', avatar: '', vipType: 0, updatedAt: 0 });
    return { loggedIn: false, nickname: '', avatar: '', vipType: 0, updatedAt: 0, expired: true };
  } catch (e) {
    /* 网络异常时退回本地保存的资料，别让整页闪成未登录 */
    if (statusCache.value && statusCache.key === ck) return statusCache.value;
    return {
      loggedIn: true, nickname: auth.nickname, avatar: auth.avatar,
      vipType: auth.vipType, updatedAt: auth.updatedAt || 0, stale: true
    };
  }
}

/* ── 二维码登录 ── */
function cleanupPending(now) {
  pending.forEach(function (v, k) {
    if (now - v.at > QR_TTL + 60 * 1000) pending.delete(k);
  });
  if (pending.size > 64) {
    const keys = Array.from(pending.keys());
    for (let i = 0; i < keys.length - 64; i++) pending.delete(keys[i]);
  }
}

function makeQrSvg(url) {
  if (!qrcodeLib) {
    try { qrcodeLib = require('qrcode-generator'); }
    catch (e) { throw makeErr('缺少二维码依赖 qrcode-generator，请先执行 npm install 后重试', 500); }
  }
  const qr = qrcodeLib(0, 'M');
  qr.addData(url);
  qr.make();
  return qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
}

async function qrCreate(store, opts) {
  const deps = depsOf(opts);
  const res = await eapiRequest('/eapi/login/qrcode/unikey', { type: 1 }, cookieHeaderFromAuth(null), deps);
  const j = res.json || {};
  if (Number(j.code) !== 200 || !j.unikey) throw makeErr('获取网易云登录二维码失败', 502);
  const key = String(j.unikey);
  const url = 'https://music.163.com/login?codekey=' + encodeURIComponent(key);
  pending.set(key, { at: deps.now() });
  cleanupPending(deps.now());
  return { key: key, url: url, svg: makeQrSvg(url) };
}

async function qrCheck(store, key, opts) {
  const deps = depsOf(opts);
  const k = String(key || '').trim();
  if (!k) throw makeErr('缺少二维码 key', 400);
  const p = pending.get(k);
  if (!p || deps.now() - p.at > QR_TTL) {
    pending.delete(k);
    return { code: 800, message: '二维码已过期，请点击刷新', loggedIn: false, nickname: '' };
  }
  const res = await eapiRequest('/eapi/login/qrcode/client/login', { key: k, type: 1 }, cookieHeaderFromAuth(null), deps);
  const j = res.json || {};
  const code = Number(j.code) || 0;
  if (code === 803) {
    const old = readAuth(store);
    const merged = Object.assign({}, old.cookies || {}, res.setCookie || {});
    if (!merged.MUSIC_U) {
      pending.delete(k);
      throw makeErr('网易云登录未返回登录凭证，请重试', 502);
    }
    const auth = { cookies: merged, nickname: '', avatar: '', vipType: 0, updatedAt: deps.now() };
    let nick = '';
    let avatar = '';
    let vipType = 0;
    try {
      const acc = await fetchAccount(auth, deps);
      if (acc.ok) {
        auth.nickname = acc.profile.nickname;
        auth.avatar = acc.profile.avatar;
        auth.vipType = acc.profile.vipType;
        nick = auth.nickname;
        avatar = auth.avatar;
        vipType = auth.vipType;
      }
    } catch (e) {}
    writeAuth(store, auth);
    invalidateStatusCache();
    resetAccountCaches();
    pending.delete(k);
    return {
      code: 803, message: '登录成功', loggedIn: true,
      nickname: nick, avatar: avatar, vipType: vipType
    };
  }
  if (code === 800) pending.delete(k);
  const msg = String(j.message || '');
  const fallback = code === 801 ? '等待扫码' : (code === 802 ? '已扫码，请在手机上确认' : (code === 800 ? '二维码已过期，请点击刷新' : '登录状态未知'));
  return { code: code, message: msg || fallback, loggedIn: false, nickname: '' };
}

async function logout(store) {
  invalidateStatusCache();
  resetAccountCaches();
  suggestCache.clear();
  artistTopCache.clear();
  albumCache.clear();
  playlistCache.clear();
  plListCache.clear();
  pending.clear();
  writeAuth(store, { cookies: {}, nickname: '', avatar: '', vipType: 0, updatedAt: 0 });
  return { ok: true };
}

/* ── 发现页：今日推荐 / 热歌推荐 / 推荐歌单 ── */
async function home(store, opts) {
  const deps = depsOf(opts);
  if (!deps.skipCache && homeCache.value && deps.now() - homeCache.at < 5 * 60 * 1000) return homeCache.value;
  const auth = readAuth(store);
  const cookie = cookieHeaderFromAuth(auth);

  async function newsong() {
    /* 与「新歌速递」子页共用同一数据源（/eapi/v1/discovery/new/songs，limit 50 + 同一份缓存），
       首页取前 8 首，保证区块内容与右上角「更多」打开的列表一致；
       空列表不算分区失败，首页仍显示空态 */
    const list = await fetchNewsongs(store, { limit: 50, skipCache: deps.skipCache, fetchImpl: deps.fetchImpl, now: deps.now });
    return list.slice(0, 8);
  }
  async function hot() {
    const r = await eapiRequest('/eapi/v6/playlist/detail', { id: HOT_PLAYLIST_ID, n: 10, s: 0 }, cookie, deps);
    const tracks = (r.json.playlist && r.json.playlist.tracks) || [];
    return tracks.slice(0, 10).map(normalizeTrack).filter(function (x) { return x.id && x.name; });
  }
  async function playlists() {
    const r = await eapiRequest('/eapi/personalized/playlist', { limit: 12, offset: 0, total: true }, cookie, deps);
    const arr = Array.isArray(r.json.result) ? r.json.result : [];
    return arr.slice(0, 12).map(function (it) {
      return {
        id: String((it && it.id) || ''),
        name: String((it && it.name) || ''),
        pic: httpsUrl((it && it.picUrl) || ''),
        playCount: Number((it && it.playCount) || 0),
        trackCount: Number((it && it.trackCount) || 0)
      };
    }).filter(function (x) { return x.id && x.name; });
  }

  /* 每日推荐歌曲（网易云 App 每日推荐同款接口）：登录后按账号口味每天更新 */
  async function dailySongs() {
    const r = await eapiRequest('/eapi/v3/discovery/recommend/songs', {}, cookie, deps);
    const j = r.json || {};
    if (j.code != null && Number(j.code) !== 200) throw makeErr('每日推荐暂不可用', 502);
    const arr = (j.data && Array.isArray(j.data.dailySongs)) ? j.data.dailySongs : [];
    return arr.map(normalizeTrack).filter(function (x) { return x.id && x.name; });
  }

  /* 榜单：热歌榜复用 hot() 的结果，其余两榜各取一次 playlist/detail；
     同一份数据同时供首页 Top3 与「榜单」页签 Top10 */
  async function chart(def) {
    const r = await eapiRequest('/eapi/v6/playlist/detail', { id: def.id, n: CHART_LIMIT, s: 0 }, cookie, deps);
    const j = r.json || {};
    if (j.code != null && Number(j.code) !== 200) throw makeErr(def.name + '暂不可用', 502);
    const tracks = ((j.playlist && j.playlist.tracks) || []).slice(0, CHART_LIMIT)
      .map(normalizeTrack).filter(function (x) { return x.id && x.name; });
    if (!tracks.length) throw makeErr(def.name + '暂无数据', 502);
    return { key: def.key, name: def.name, sub: def.sub, tracks: tracks };
  }

  /* 热门歌手 / 新碟：首页与「歌手」页签共用一份数据，接口失败只影响各自区块 */
  async function artists() {
    const r = await eapiRequest('/eapi/artist/list', { limit: 12, offset: 0, type: -1, area: -1, initial: -1 }, cookie, deps);
    const j = r.json || {};
    if (j.code != null && Number(j.code) !== 200) throw makeErr('热门歌手暂不可用', 502);
    return (Array.isArray(j.artists) ? j.artists : []).slice(0, 12).map(function (a) {
      return {
        id: String((a && a.id) || ''),
        name: String((a && a.name) || ''),
        pic: httpsUrl((a && (a.picUrl || a.img1v1Url)) || ''),
        alias: normArtist((a && a.alias) || [])
      };
    }).filter(function (x) { return x.id && x.name; });
  }
  async function albums() {
    const r = await eapiRequest('/eapi/discovery/newAlbum', { limit: 12 }, cookie, deps);
    const j = r.json || {};
    if (j.code != null && Number(j.code) !== 200) throw makeErr('新碟暂不可用', 502);
    return (Array.isArray(j.albums) ? j.albums : []).slice(0, 12).map(function (a) {
      const ar = a && a.artist;
      return {
        id: String((a && a.id) || ''),
        name: String((a && a.name) || ''),
        pic: httpsUrl((a && a.picUrl) || ''),
        artist: String((ar && ar.name) || (typeof ar === 'string' ? ar : '') || '')
      };
    }).filter(function (x) { return x.id && x.name; });
  }

  const settled = await Promise.allSettled([
    newsong(), hot(), playlists(), chart(CHART_DEFS[0]), chart(CHART_DEFS[1]), artists(), albums(), dailySongs()
  ]);
  const parts = settled.map(function (s) { return s.status === 'fulfilled' ? s.value : null; });
  if (parts.every(function (v) { return v === null; })) {
    const firstErr = settled.find(function (s) { return s.status === 'rejected'; });
    throw (firstErr && firstErr.reason) || makeErr('网易云首页加载失败', 502);
  }
  const hotSongs = parts[1] || [];
  const charts = [];
  if (hotSongs.length) charts.push({ key: 'hot', name: '热歌榜', sub: '实时更新', tracks: hotSongs.slice(0, CHART_LIMIT) });
  if (parts[3]) charts.push(parts[3]);
  if (parts[4]) charts.push(parts[4]);
  const failed = [];
  if (!parts[0]) failed.push('newsong');
  if (!parts[1]) failed.push('hotSongs');
  if (!parts[2]) failed.push('playlists');
  if (!parts[3] || !parts[4]) failed.push('charts');
  if (!parts[5]) failed.push('artists');
  if (!parts[6]) failed.push('albums');
  if (!parts[7]) failed.push('dailySongs');
  const val = {
    newsong: parts[0] || [],
    hotSongs: hotSongs,
    playlists: parts[2] || [],
    charts: charts,
    artists: parts[5] || [],
    albums: parts[6] || [],
    dailySongs: parts[7] || [],
    failed: failed
  };
  /* 有分区失败就不写缓存：下一次请求会重试失败的接口，别让「加载失败」挂满 5 分钟 */
  if (!failed.length) {
    homeCache.at = deps.now();
    homeCache.value = val;
  }
  return val;
}

/* ── 排行榜页：分组目录只返回元数据，官方榜附带 Top 3 预览 ──
   推荐 / 曲风 / 全球卡片只在点开详情或点播放时由 playlist() 取全量曲目，
   避免首页一次拉二十多个榜；有官方榜失败时不写缓存，下次进入自动重试。 */
function rankingMeta(def) {
  return {
    key: def.key,
    id: String(def.id),
    name: def.name,
    short: def.short,
    sub: def.sub,
    theme: def.theme
  };
}

async function rankings(store, opts) {
  const deps = depsOf(opts);
  if (!deps.skipCache && rankingsCache.value && deps.now() - rankingsCache.at < 5 * 60 * 1000) return rankingsCache.value;
  const cookie = cookieHeaderFromAuth(readAuth(store));
  const settled = await Promise.allSettled(RANKING_DEFS.official.map(async function (def) {
    const r = await eapiRequest('/eapi/v6/playlist/detail', { id: def.id, n: RANKING_PREVIEW_LIMIT, s: 0 }, cookie, deps);
    const j = r.json || {};
    if (j.code != null && Number(j.code) !== 200) throw makeErr(def.name + '暂不可用', 502);
    const tracks = ((j.playlist && j.playlist.tracks) || []).slice(0, RANKING_PREVIEW_LIMIT)
      .map(normalizeTrack).filter(function (x) { return x.id && x.name; });
    if (!tracks.length) throw makeErr(def.name + '暂无数据', 502);
    return Object.assign(rankingMeta(def), { tracks: tracks });
  }));
  const official = [];
  let officialFailed = false;
  settled.forEach(function (s) {
    if (s.status === 'fulfilled') official.push(s.value);
    else officialFailed = true;
  });
  const val = {
    recommend: RANKING_DEFS.recommend.map(rankingMeta),
    official: official,
    genre: RANKING_DEFS.genre.map(rankingMeta),
    global: RANKING_DEFS.global.map(rankingMeta),
    failed: officialFailed ? ['official'] : []
  };
  if (!officialFailed) {
    rankingsCache.at = deps.now();
    rankingsCache.value = val;
  }
  return val;
}

/* ── 相似歌曲（猜你喜欢）：以本机最近播放的一首在线曲目为种子 ──
   登录态只影响返回曲库的完整度，不依赖账号画像（Cookie 全站共享，普通用户没有各自的网易云画像） */
async function simi(store, songId, limit, opts) {
  const deps = depsOf(opts);
  const sid = String(songId || '').trim();
  if (!/^\d+$/.test(sid)) throw makeErr('歌曲 id 不合法', 400);
  const lim = Math.min(20, Math.max(1, parseInt(limit, 10) || 8));
  const cacheKey = sid + '|' + lim;
  if (!deps.skipCache) {
    const hit = simiCache.get(cacheKey);
    if (hit && hit.t > deps.now()) return hit.v;
  }
  const cookie = cookieHeaderFromAuth(readAuth(store));
  const r = await eapiRequest('/eapi/v1/discovery/simiSong', { songid: Number(sid), limit: lim, offset: 0 }, cookie, deps);
  const j = r.json || {};
  if (j.code != null && Number(j.code) !== 200) throw makeErr('相似歌曲暂不可用', 502);
  const items = (Array.isArray(j.songs) ? j.songs : []).map(normalizeTrack)
    .filter(function (x) { return x.id && x.name && x.id !== sid; });
  simiCache.set(cacheKey, { v: items, t: deps.now() + 10 * 60 * 1000 });
  if (simiCache.size > 60) simiCache.delete(simiCache.keys().next().value);
  return items;
}

/* 北京时间自然日：每日推荐在 0 点（UTC+8）切换，缓存与日期都按这个口径 */
function beijingDay(ts) {
  const n = Number(ts);
  const base = isFinite(n) && n > 0 ? n : Date.now();
  return new Date(base + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

/* ── 每日推荐子页：网易云每日推荐歌曲（需要登录网易云账号）──
   登录态来自全站共享的管理员 Cookie，普通用户没有各自的网易云画像；
   同一自然日内走缓存，刷新（skipCache）穿透重新拉一次并覆盖当日缓存 */
async function daily(store, opts) {
  const deps = depsOf(opts);
  const day = beijingDay(deps.now());
  if (!deps.skipCache && dailyCache.day === day && dailyCache.value) return dailyCache.value;
  const auth = readAuth(store);
  /* 没登录就别打上游：直接给明确提示，避免匿名请求换来「空列表 / 准备中」这类误导文案。
     状态码用 403 而不是 401：前端 apiFetch 把所有 401 当作「星海 FM 会话失效」直接跳 /__auth，
     这里的 401 只是「没登录网易云」，不能把已登录星海 FM 的用户踢回登录页 */
  if (!hasLogin(auth)) throw makeErr('请先在在线音乐设置里登录网易云账号，再查看每日推荐', 403);
  const cookie = cookieHeaderFromAuth(auth);
  const r = await eapiRequest('/eapi/v3/discovery/recommend/songs', {}, cookie, deps);
  const j = r.json || {};
  const code = j.code != null ? Number(j.code) : 200;
  if (code === 301 || code === 302) throw makeErr('请先在在线音乐设置里登录网易云账号，再查看每日推荐', 403);
  if (code !== 200) throw makeErr('每日推荐暂不可用', 502);
  const arr = (j.data && Array.isArray(j.data.dailySongs)) ? j.data.dailySongs : [];
  const items = arr.map(normalizeTrack).filter(function (x) { return x.id && x.name; });
  if (!items.length) throw makeErr('今日推荐还在准备中，请稍后再试', 502);
  dailyCache.day = day;
  dailyCache.value = items;
  return items;
}

/* ── 心动模式：网易云心动模式歌曲（需要登录网易云账号）──
   上游要依次拿到：账号 uid、「我喜欢的音乐」歌单（specialType=5）、歌单曲目作种子，
   再调 playmode/intelligence/list（探测确认上游字段名是 songId/type/playlistId/startMusicId/count）。
   第一批用首个未用过的种子；后续优先带 startMusicId=上一批尾曲走原生游标，
   游标只重复已听曲目时轮换新种子；同一会话内过滤已返回过的曲目。
   不传 refresh（skipCache）返回当前批次（首页卡片封面与子页共用同一批）；传 refresh 才取下一批 */
async function heart(store, opts) {
  const deps = depsOf(opts);
  const auth = readAuth(store);
  /* 状态码用 403 而不是 401：前端 apiFetch 把所有 401 当作「星海 FM 会话失效」 */
  if (!hasLogin(auth)) throw makeErr('请先在在线音乐设置里登录网易云账号，再使用心动模式', 403);
  const cookie = cookieHeaderFromAuth(auth);
  if (heartState.key !== cookie) {
    resetHeart();
    heartState.key = cookie;
  }
  if (!deps.skipCache && heartState.batch && heartState.batch.length && deps.now() - heartState.at < HEART_HOLD_MS) {
    return heartState.batch;
  }

  async function ensureSession() {
    if (heartState.uid && heartState.pid && heartState.seeds.length) return;
    let uid = heartState.uid;
    if (!uid) {
      const acc = await fetchAccount(auth, deps);
      if (!acc.ok) {
        const code = Number(acc.code || 0);
        if (code === 200 || code === 301 || code === 302) throw makeErr('网易云登录已失效，请联系管理员重新扫码登录', 403);
        throw makeErr('心动模式暂不可用，请稍后再试', 502);
      }
      uid = Number(acc.profile && acc.profile.userId) || 0;
      if (!uid) throw makeErr('网易云登录已失效，请联系管理员重新扫码登录', 403);
      heartState.uid = uid;
    }
    const pr = await eapiRequest('/eapi/user/playlist', { uid: uid, limit: 1000, offset: 0, includeVideo: true }, cookie, deps);
    const pj = pr.json || {};
    const pcode = pj.code != null ? Number(pj.code) : 200;
    if (pcode === 301 || pcode === 302) throw makeErr('网易云登录已失效，请联系管理员重新扫码登录', 403);
    if (pcode !== 200) throw makeErr('心动模式暂不可用，请稍后再试', 502);
    const playlists = Array.isArray(pj.playlist) ? pj.playlist : [];
    const liked = playlists.find(function (p) { return p && Number(p.specialType) === 5; });
    if (!liked || !liked.id) throw makeErr('没有找到「我喜欢的音乐」歌单，请先在网易云里收藏几首歌曲', 502);
    const pid = String(liked.id);
    const dr = await eapiRequest('/eapi/v6/playlist/detail', { id: Number(pid), n: 100000, s: 0 }, cookie, deps);
    const dj = dr.json || {};
    const dcode = dj.code != null ? Number(dj.code) : 200;
    if (dcode === 301 || dcode === 302) throw makeErr('网易云登录已失效，请联系管理员重新扫码登录', 403);
    const pl = dj.playlist || null;
    if (!pl || !pl.id) throw makeErr('心动模式暂不可用，请稍后再试', 502);
    let seeds = [];
    if (Array.isArray(pl.trackIds) && pl.trackIds.length) {
      seeds = pl.trackIds.map(function (x) { return String((x && x.id) || x || ''); });
    } else if (Array.isArray(pl.tracks) && pl.tracks.length) {
      seeds = pl.tracks.map(function (t) { return String((t && t.id) || ''); });
    }
    seeds = seeds.filter(function (id) { return /^\d+$/.test(id); });
    if (!seeds.length) throw makeErr('「我喜欢的音乐」里还没有歌曲，先收藏几首歌再试心动模式', 502);
    heartState.pid = pid;
    heartState.seeds = seeds;
    heartState.seedIdx = 0;
    heartState.used = new Set();
  }

  async function requestBatch(seed, startId) {
    const r = await eapiRequest('/eapi/playmode/intelligence/list', {
      songId: Number(seed),
      type: 'fromPlayOne',
      playlistId: Number(heartState.pid),
      startMusicId: Number(startId || seed),
      count: HEART_COUNT
    }, cookie, deps);
    const j = r.json || {};
    const code = j.code != null ? Number(j.code) : 0;
    if (code === 301 || code === 302) throw makeErr('网易云登录已失效，请联系管理员重新扫码登录', 403);
    if (code !== 200) throw makeErr('心动模式暂不可用，请稍后再试', 502);
    const arr = Array.isArray(j.data) ? j.data : [];
    return arr.map(function (it) {
      return normalizeTrack((it && it.songInfo) || it);
    }).filter(function (x) { return x.id && x.name; });
  }

  function freshOnly(list) {
    const seen = {};
    const out = [];
    (list || []).forEach(function (t) {
      if (!t || !t.id || !t.name) return;
      if (heartState.heard.has(t.id) || seen[t.id]) return;
      seen[t.id] = 1;
      out.push(t);
    });
    return out;
  }

  function pickSeed() {
    const seeds = heartState.seeds;
    if (!seeds.length) return '';
    for (let i = 0; i < seeds.length; i++) {
      const s = seeds[heartState.seedIdx % seeds.length];
      heartState.seedIdx = (heartState.seedIdx + 1) % seeds.length;
      if (!heartState.used.has(s)) {
        heartState.used.add(s);
        return s;
      }
    }
    /* 种子都用过一轮：从头再来，尽量避开上一批刚用过的种子 */
    heartState.used = new Set();
    let s = seeds[heartState.seedIdx % seeds.length];
    if (seeds.length > 1 && s === heartState.cursorSeed) {
      heartState.seedIdx = (heartState.seedIdx + 1) % seeds.length;
      s = seeds[heartState.seedIdx % seeds.length];
    }
    heartState.seedIdx = (heartState.seedIdx + 1) % seeds.length;
    heartState.used.add(s);
    return s;
  }

  await ensureSession();

  let fresh = [];
  let usedSeed = '';
  let tailId = '';

  /* 1) 原生游标续批：沿用上一批种子，startMusicId 传上一批尾曲 */
  if (heartState.cursorSeed && heartState.lastId) {
    const list = await requestBatch(heartState.cursorSeed, heartState.lastId);
    fresh = freshOnly(list);
    if (fresh.length) {
      usedSeed = heartState.cursorSeed;
      tailId = String(fresh[fresh.length - 1].id || '');
    }
  }

  /* 2) 游标没有新歌（或首批）：轮换未用过的种子；限制连续空批次数，避免死循环 */
  if (!fresh.length) {
    for (let attempt = 0; attempt < HEART_MAX_EMPTY; attempt++) {
      const seed = pickSeed();
      if (!seed) break;
      const list = await requestBatch(seed, seed);
      fresh = freshOnly(list);
      if (fresh.length) {
        usedSeed = seed;
        tailId = String(fresh[fresh.length - 1].id || '');
        break;
      }
    }
  }

  if (!fresh.length) throw makeErr('心动模式暂时没有更多歌曲，请稍后再试', 502);

  fresh.forEach(function (t) { heartState.heard.add(t.id); });
  heartState.cursorSeed = usedSeed;
  heartState.lastId = tailId;
  heartState.batch = fresh;
  heartState.at = deps.now();
  return fresh;
}

/* ── 新歌速递数据（首页区块与子页共用）：网易云新歌速递（不要求登录，最多取 100 首，默认 50）──
   上游一次可能回 100 首，这里按 limit 截断；5 分钟内命中缓存，refresh 穿透。
   返回空数组不抛错（首页按空态处理），子页由 newsongs() 统一转成「暂时还没有歌曲」提示 */
async function fetchNewsongs(store, opts) {
  const deps = depsOf(opts);
  const lim = Math.min(100, Math.max(1, parseInt((opts && opts.limit), 10) || 50));
  if (!deps.skipCache) {
    const hit = newsongCache.get(lim);
    if (hit && hit.t > deps.now()) return hit.v;
  }
  const cookie = cookieHeaderFromAuth(readAuth(store));
  const r = await eapiRequest('/eapi/v1/discovery/new/songs', { areaId: 0, limit: lim, start: 0, type: 0 }, cookie, deps);
  const j = r.json || {};
  if (j.code != null && Number(j.code) !== 200) throw makeErr('新歌速递暂不可用', 502);
  const arr = Array.isArray(j.data) ? j.data : (Array.isArray(j.songs) ? j.songs : []);
  const items = arr.map(normalizeTrack).filter(function (x) { return x.id && x.name; }).slice(0, lim);
  if (items.length) {
    newsongCache.set(lim, { v: items, t: deps.now() + 5 * 60 * 1000 });
    /* 新歌列表变了，首页缓存一并失效，避免首页区块与子页列表不一致 */
    homeCache.at = 0;
  }
  return items;
}

async function newsongs(store, opts) {
  const items = await fetchNewsongs(store, opts);
  if (!items.length) throw makeErr('新歌速递暂时还没有歌曲，请稍后再试', 502);
  return items;
}

/* ── 发现页：更多推荐歌单（与首页同一数据源，首页取前 6，这里取 30）── */
async function morePlaylists(store, limit, opts) {
  const deps = depsOf(opts);
  const lim = Math.min(50, Math.max(1, parseInt(limit, 10) || 30));
  if (!deps.skipCache) {
    const hit = plListCache.get(lim);
    if (hit && hit.t > deps.now()) return hit.v;
  }
  const cookie = cookieHeaderFromAuth(readAuth(store));
  const r = await eapiRequest('/eapi/personalized/playlist', { limit: lim, offset: 0, total: true }, cookie, deps);
  const j = r.json || {};
  if (j.code != null && Number(j.code) !== 200) throw makeErr('歌单推荐暂不可用', 502);
  const val = (Array.isArray(j.result) ? j.result : []).slice(0, lim).map(function (it) {
    return {
      id: String((it && it.id) || ''),
      name: String((it && it.name) || ''),
      pic: httpsUrl((it && it.picUrl) || ''),
      playCount: Number((it && it.playCount) || 0),
      trackCount: Number((it && it.trackCount) || 0)
    };
  }).filter(function (x) { return x.id && x.name; });
  plListCache.set(lim, { v: val, t: deps.now() + 5 * 60 * 1000 });
  return val;
}

/* ── 热门歌单子页：宝藏歌单 + 热门分类 + 达人/新发现/猜你想找 ──
   公开接口没有和 App 完全同名的「今日达人推荐 / 音乐新发现」模块，这里用同一批
   网易云歌单接口拼装；各区块独立容错，宝藏歌单未登录只降级本区块。 */
const SQUARE_TTL = 5 * 60 * 1000;
const SQUARE_TREASURE_LIMIT = 6;
const SQUARE_SECTION_LIMIT = 6;

function squarePlaylistPage(cat, limit, offset, cookie, deps) {
  return weapiRequest('/weapi/playlist/list', {
    cat: cat, order: 'hot', limit: limit, offset: offset, total: true
  }, cookie, deps).then(function (r) {
    const j = r.json || {};
    if (j.code != null && Number(j.code) !== 200) throw makeErr('热门歌单暂不可用', 502);
    const items = (Array.isArray(j.playlists) ? j.playlists : [])
      .map(normalizePlaylistItem)
      .filter(function (x) { return x.id && x.name; })
      .slice(0, limit);
    return {
      items: items,
      total: Number(j.total || items.length),
      more: typeof j.more === 'boolean' ? j.more : items.length >= limit
    };
  });
}

function squareHighQualityPage(cat, limit, cookie, deps) {
  return weapiRequest('/weapi/playlist/highquality/list', {
    cat: cat, limit: limit, lasttime: 0, total: true
  }, cookie, deps).then(function (r) {
    const j = r.json || {};
    if (j.code != null && Number(j.code) !== 200) throw makeErr('精品歌单暂不可用', 502);
    const items = (Array.isArray(j.playlists) ? j.playlists : [])
      .map(normalizePlaylistItem)
      .filter(function (x) { return x.id && x.name; })
      .slice(0, limit);
    return { items: items, total: Number(j.total || items.length), more: false };
  });
}

async function playlistSquare(store, opts) {
  const deps = depsOf(opts);
  if (!deps.skipCache && squareCache.value && deps.now() - squareCache.at < SQUARE_TTL) return squareCache.value;
  const auth = readAuth(store);
  const cookie = cookieHeaderFromAuth(auth);
  const loggedIn = hasLogin(auth);
  const nickname = String(auth.nickname || '');

  async function treasure() {
    if (!loggedIn) return { loggedIn: false, nickname: nickname, items: [] };
    const r = await weapiRequest('/weapi/v1/discovery/recommend/resource', {}, cookie, deps);
    const j = r.json || {};
    const code = j.code != null ? Number(j.code) : 200;
    if (code === 301 || code === 302) {
      return { loggedIn: false, nickname: nickname, items: [], error: '网易云登录已失效，请重新扫码登录' };
    }
    if (code !== 200) throw makeErr('宝藏歌单暂不可用', 502);
    const items = (Array.isArray(j.recommend) ? j.recommend : [])
      .map(normalizePlaylistItem)
      .filter(function (x) { return x.id && x.name; })
      .slice(0, SQUARE_TREASURE_LIMIT);
    if (!items.length) throw makeErr('宝藏歌单暂无内容', 502);
    return { loggedIn: true, nickname: nickname, items: items };
  }

  async function hotTags() {
    const r = await weapiRequest('/weapi/playlist/hottags', {}, cookie, deps);
    const j = r.json || {};
    if (j.code != null && Number(j.code) !== 200) throw makeErr('热门分类暂不可用', 502);
    const tags = (Array.isArray(j.tags) ? j.tags : [])
      .map(function (t) { return String((t && t.name) || '').trim(); })
      .filter(Boolean);
    return tags.slice(0, 10);
  }

  async function expert() {
    const arr = await morePlaylists(store, SQUARE_SECTION_LIMIT, {
      skipCache: deps.skipCache, fetchImpl: deps.fetchImpl, now: deps.now
    });
    return (Array.isArray(arr) ? arr : []).slice(0, SQUARE_SECTION_LIMIT);
  }

  function official() {
    return squarePlaylistPage('官方', SQUARE_SECTION_LIMIT, 0, cookie, deps).then(function (p) { return p.items; });
  }
  function guess() {
    return squarePlaylistPage('全部', SQUARE_SECTION_LIMIT, 0, cookie, deps).then(function (p) { return p.items; });
  }

  const settled = await Promise.allSettled([treasure(), hotTags(), expert(), official(), guess()]);
  const parts = settled.map(function (s) { return s.status === 'fulfilled' ? s.value : null; });
  const failed = [];
  let treasureVal = parts[0];
  if (!treasureVal) {
    treasureVal = {
      loggedIn: loggedIn,
      nickname: nickname,
      items: [],
      error: loggedIn ? '宝藏歌单暂时加载失败' : ''
    };
    failed.push('treasure');
  } else if (treasureVal.error) {
    failed.push('treasure');
  }
  if (!parts[1]) failed.push('hotTags');
  if (!parts[2]) failed.push('expert');
  if (!parts[3]) failed.push('discover');
  if (!parts[4]) failed.push('guess');
  const val = {
    treasure: treasureVal,
    hotTags: parts[1] || [],
    expert: parts[2] || [],
    discover: parts[3] || [],
    guess: parts[4] || [],
    failed: failed
  };
  /* 有区块失败就不写缓存：下次进页面自动重试失败的接口，别把空态挂满 5 分钟 */
  if (!failed.length) {
    squareCache.at = deps.now();
    squareCache.value = val;
  }
  return val;
}

async function squareCategory(store, params, opts) {
  const deps = depsOf(opts);
  const p = params || {};
  const kind = String(p.kind || '') === 'highquality' ? 'highquality' : 'list';
  const cat = (String(p.cat || '全部').trim() || '全部').slice(0, 24);
  const limit = Math.min(60, Math.max(1, parseInt(p.limit, 10) || 30));
  const offset = Math.max(0, parseInt(p.offset, 10) || 0);
  const cacheKey = kind + '|' + cat + '|' + limit + '|' + offset;
  if (!deps.skipCache) {
    const hit = squareCatCache.get(cacheKey);
    if (hit && hit.t > deps.now()) return hit.v;
  }
  const cookie = cookieHeaderFromAuth(readAuth(store));
  const val = kind === 'highquality'
    ? await squareHighQualityPage(cat, limit, cookie, deps)
    : await squarePlaylistPage(cat, limit, offset, cookie, deps);
  squareCatCache.set(cacheKey, { v: val, t: deps.now() + SQUARE_TTL });
  if (squareCatCache.size > 120) squareCatCache.delete(squareCatCache.keys().next().value);
  return val;
}

/* ── 搜索：歌曲 / 歌手 / 专辑（opts.type 默认 song，兼容旧调用）── */
async function search(store, keyword, page, limit, opts) {
  const deps = depsOf(opts);
  const q = String(keyword || '').trim();
  if (!q) throw makeErr('请输入搜索关键词', 400);
  const pg = Math.max(1, parseInt(page, 10) || 1);
  const typeRaw = String((opts && opts.type) || 'song');
  const type = typeRaw === 'artist' || typeRaw === 'album' ? typeRaw : 'song';
  const lim = Math.min(50, Math.max(1, parseInt(limit, 10) || 50));
  const cacheKey = type + '|' + q + '|' + pg + '|' + lim;
  if (!deps.skipCache) {
    const hit = searchCache.get(cacheKey);
    if (hit && hit.t > deps.now()) return hit.v;
  }
  const cookie = cookieHeaderFromAuth(readAuth(store));
  const apiType = type === 'artist' ? 100 : (type === 'album' ? 10 : 1);
  const r = await eapiRequest('/eapi/search/get', {
    s: q, type: apiType, limit: lim, offset: (pg - 1) * lim, total: true
  }, cookie, deps);
  const j = r.json || {};
  const res = j.result || {};

  let items = [];
  let total = 0;
  if (type === 'artist') {
    const list = Array.isArray(res.artists) ? res.artists : [];
    total = Number(res.artistCount || 0) || list.length;
    items = list.map(normalizeArtistItem).filter(function (x) { return x.id && x.name; });
  } else if (type === 'album') {
    const list = Array.isArray(res.albums) ? res.albums : [];
    total = Number(res.albumCount || 0) || list.length;
    items = list.map(normalizeAlbumItem).filter(function (x) { return x.id && x.name; });
  } else {
    const songs = Array.isArray(res.songs) ? res.songs : [];
    total = Number(res.songCount || 0) || songs.length;
    let detailMap = new Map();
    const ids = songs.map(function (s) { return s && s.id; }).filter(function (x) { return x != null && x !== ''; });
    if (ids.length) {
      try {
        const d = await eapiRequest('/eapi/v3/song/detail', { c: JSON.stringify(ids.map(function (id) { return { id: id }; })) }, cookie, deps);
        const arr = Array.isArray(d.json.songs) ? d.json.songs : [];
        arr.forEach(function (s) { if (s && s.id != null) detailMap.set(String(s.id), s); });
      } catch (e) { /* 详情失败仍返回搜索结果，只是没封面 */ }
    }
    items = songs.map(function (s) {
      return normalizeSong(s, detailMap.get(String(s.id)));
    }).filter(function (x) { return x.id && x.name; });
  }
  const val = { items: items, total: total, page: pg, type: type };
  searchCache.set(cacheKey, { v: val, t: deps.now() + 2 * 60 * 1000 });
  if (searchCache.size > 160) searchCache.delete(searchCache.keys().next().value);
  return val;
}

/* ── 搜索联想：/eapi/search/suggest/web，歌曲 / 歌手 / 专辑混排，最多 8 条 ── */
async function suggest(store, keyword, opts) {
  const deps = depsOf(opts);
  const q = String(keyword || '').trim();
  if (!q) return { items: [] };
  const lim = Math.min(10, Math.max(1, parseInt(opts && opts.limit, 10) || 6));
  const cacheKey = lim + '|' + q;
  const hit = suggestCache.get(cacheKey);
  if (!deps.skipCache && hit && hit.t > deps.now()) return hit.v;
  const cookie = cookieHeaderFromAuth(readAuth(store));
  let j = {};
  try {
    const r = await eapiRequest('/eapi/search/suggest/web', { s: q, limit: lim }, cookie, deps);
    j = r.json || {};
  } catch (e) {
    /* 联想失败不阻断搜索：返回空列表，前端按 Enter 直接搜 */
    return { items: [] };
  }
  const res = j.result || {};
  const out = [];
  const seen = Object.create(null);
  function push(text, type) {
    const t = String(text || '').trim();
    if (!t || seen[type + '|' + t]) return;
    seen[type + '|' + t] = 1;
    out.push({ text: t, type: type });
  }
  (Array.isArray(res.songs) ? res.songs : []).forEach(function (s) { if (s) push(s.name, 'song'); });
  (Array.isArray(res.artists) ? res.artists : []).forEach(function (a) { if (a) push(a.name, 'artist'); });
  (Array.isArray(res.albums) ? res.albums : []).forEach(function (a) { if (a) push(a.name, 'album'); });
  const val = { items: out.slice(0, lim) };
  suggestCache.set(cacheKey, { v: val, t: deps.now() + 2 * 60 * 1000 });
  if (suggestCache.size > 160) suggestCache.delete(suggestCache.keys().next().value);
  return val;
}

/* ── 歌手热门歌曲（歌手卡「播放热门」/ 热门作品行）── */
async function artistSongs(store, artistId, limit, opts) {
  const deps = depsOf(opts);
  const aid = String(artistId || '').trim();
  if (!/^\d+$/.test(aid)) throw makeErr('歌手 id 不合法', 400);
  const lim = Math.min(50, Math.max(1, parseInt(limit, 10) || 5));
  const hit = artistTopCache.get(aid);
  /* 缓存里存完整热门前 50 首，按调用方要的 limit 切片，避免先小 limit 请求后拿不全 */
  if (!deps.skipCache && hit && hit.t > deps.now()) return { items: hit.v.slice(0, lim) };
  const cookie = cookieHeaderFromAuth(readAuth(store));
  const r = await eapiRequest('/eapi/artist/top/song', { id: Number(aid) }, cookie, deps);
  const j = r.json || {};
  if (j.code != null && Number(j.code) !== 200) throw makeErr('歌手歌曲暂不可用', 502);
  const all = (Array.isArray(j.songs) ? j.songs : []).map(normalizeTrack)
    .filter(function (x) { return x.id && x.name; }).slice(0, 50);
  artistTopCache.set(aid, { v: all, t: deps.now() + 10 * 60 * 1000 });
  if (artistTopCache.size > 100) artistTopCache.delete(artistTopCache.keys().next().value);
  return { items: all.slice(0, lim) };
}

/* ── 歌手列表（歌手页：地区 area / 类型 type / 字母 initial，分页）──
   area: -1 全部 / 7 华语 / 96 欧美 / 8 日本 / 16 韩国（网易云 artist/list 的实际取值）
   type: -1 全部 / 1 男 / 2 女 / 3 组合
   initial: -1 热门（默认）/ 0 '#' / 1-26 或 'a'..'z' 字母索引（服务端按 ASCII 码识别）
   注：匿名访问时网易云只认 initial + 分页，area/type 不改变结果（需登录后才生效）。 */
async function artistList(store, opts) {
  const deps = depsOf(opts);
  const o = opts || {};
  const area = [-1, 7, 96, 8, 16].indexOf(Number(o.area)) >= 0 ? Number(o.area) : -1;
  const type = [-1, 1, 2, 3].indexOf(Number(o.type)) >= 0 ? Number(o.type) : -1;
  let initial = -1;
  if (typeof o.initial === 'string' && /^[A-Za-z]$/.test(o.initial)) initial = o.initial.toUpperCase().charCodeAt(0);
  else if (o.initial !== '' && o.initial != null && Number.isInteger(Number(o.initial)) && Number(o.initial) >= 0) initial = Number(o.initial);
  const limit = Math.min(100, Math.max(1, parseInt(o.limit, 10) || 40));
  const offset = Math.max(0, parseInt(o.offset, 10) || 0);
  const cacheKey = area + '|' + type + '|' + initial + '|' + limit + '|' + offset;
  if (!deps.skipCache) {
    const hit = artistListCache.get(cacheKey);
    if (hit && hit.t > deps.now()) return hit.v;
  }
  const cookie = cookieHeaderFromAuth(readAuth(store));
  const r = await eapiRequest('/eapi/artist/list', { limit: limit, offset: offset, type: type, area: area, initial: initial }, cookie, deps);
  const j = r.json || {};
  if (j.code != null && Number(j.code) !== 200) throw makeErr('歌手列表暂不可用', 502);
  const items = (Array.isArray(j.artists) ? j.artists : []).map(normalizeArtistItem)
    .filter(function (x) { return x.id && x.name; });
  const val = { items: items, more: typeof j.more === 'boolean' ? j.more : items.length >= limit };
  artistListCache.set(cacheKey, { v: val, t: deps.now() + 30 * 60 * 1000 });
  if (artistListCache.size > 120) artistListCache.delete(artistListCache.keys().next().value);
  return val;
}

/* ── 歌手专辑（歌手详情「专辑」页签）──
   weapi/artist/albums/{id}：hotAlbums 里带 size（曲目数）、publishTime、company，
   不返回明确的 EP / 单曲分类，前端按 size 粗略归档（<=2 单曲，<=6 EP，其余专辑，0 首归其他） */
async function artistAlbums(store, artistId, opts) {
  const deps = depsOf(opts);
  const o = opts || {};
  const aid = String(artistId || '').trim();
  if (!/^\d+$/.test(aid)) throw makeErr('歌手 id 不合法', 400);
  const limit = Math.min(100, Math.max(1, parseInt(o.limit, 10) || 50));
  const offset = Math.max(0, parseInt(o.offset, 10) || 0);
  const cacheKey = aid + '|' + limit + '|' + offset;
  if (!deps.skipCache) {
    const hit = artistAlbumCache.get(cacheKey);
    if (hit && hit.t > deps.now()) return hit.v;
  }
  const cookie = cookieHeaderFromAuth(readAuth(store));
  const r = await weapiRequest('/weapi/artist/albums/' + aid, { limit: limit, offset: offset, total: true }, cookie, deps);
  const j = r.json || {};
  if (j.code != null && Number(j.code) !== 200) throw makeErr('歌手专辑暂不可用', 502);
  const raw = Array.isArray(j.hotAlbums) ? j.hotAlbums : (Array.isArray(j.albums) ? j.albums : []);
  const items = raw.map(normalizeAlbumItem).filter(function (x) { return x.id && x.name; });
  const val = { items: items, more: !!j.more };
  artistAlbumCache.set(cacheKey, { v: val, t: deps.now() + 30 * 60 * 1000 });
  if (artistAlbumCache.size > 120) artistAlbumCache.delete(artistAlbumCache.keys().next().value);
  return val;
}

/* ── 网易云关注歌手（歌手列表 / 详情页的关注按钮，与网易云账号同步）──
   weapi/artist/sublist 取当前账号已关注歌手；weapi/artist/sub|unsub 关注 / 取消关注。
   匿名或 Cookie 失效时上游返回 301：统一转 403（前端 apiFetch 会把 401 当成星海 FM 会话失效）。 */
async function artistFollows(store, opts) {
  const deps = depsOf(opts);
  const auth = readAuth(store);
  if (!hasLogin(auth)) throw makeErr('请先在在线音乐设置里登录网易云账号，再查看关注歌手', 403);
  const cookie = cookieHeaderFromAuth(auth);
  const now = deps.now();
  if (!deps.skipCache && artistFollowCache.key === cookie && artistFollowCache.value && now - artistFollowCache.at < 5 * 60 * 1000) {
    return artistFollowCache.value;
  }
  const ids = new Set();
  let total = 0;
  let offset = 0;
  const pageSize = 100;
  for (let page = 0; page < 10; page++) {
    const r = await weapiRequest('/weapi/artist/sublist', { offset: offset, limit: pageSize, total: true }, cookie, deps);
    const j = r.json || {};
    const code = j.code != null ? Number(j.code) : 200;
    if (code === 301 || code === 302) throw makeErr('网易云登录已失效，请联系管理员重新扫码登录', 403);
    if (code !== 200) throw makeErr('关注歌手暂不可用', 502);
    const data = (j.data && !Array.isArray(j.data) && Array.isArray(j.data.artists)) ? j.data : j;
    const raw = Array.isArray(data.artists) ? data.artists : [];
    raw.forEach(function (a) {
      const id = String((a && a.id) || '');
      if (/^\d+$/.test(id)) ids.add(id);
    });
    total = Number(data.count || data.total) || total || ids.size;
    const more = typeof data.hasMore === 'boolean' ? data.hasMore : (typeof data.more === 'boolean' ? data.more : raw.length >= pageSize);
    offset += raw.length;
    if (!more || !raw.length) break;
  }
  const val = { ids: Array.from(ids), total: total || ids.size };
  artistFollowCache.key = cookie;
  artistFollowCache.at = now;
  artistFollowCache.value = val;
  return val;
}

async function setArtistFollow(store, artistId, follow, opts) {
  const deps = depsOf(opts);
  const auth = readAuth(store);
  if (!hasLogin(auth)) throw makeErr('请先在在线音乐设置里登录网易云账号，再关注歌手', 403);
  const aid = String(artistId || '').trim();
  if (!/^\d+$/.test(aid)) throw makeErr('歌手 id 不合法', 400);
  const on = !!follow;
  const cookie = cookieHeaderFromAuth(auth);
  const r = await weapiRequest('/weapi/artist/' + (on ? 'sub' : 'unsub'), {
    artistId: Number(aid),
    artistIds: JSON.stringify([Number(aid)])
  }, cookie, deps);
  const j = r.json || {};
  const code = j.code != null ? Number(j.code) : 200;
  if (code === 301 || code === 302) throw makeErr('网易云登录已失效，请联系管理员重新扫码登录', 403);
  if (code !== 200) throw makeErr(on ? '关注歌手失败' : '取消关注失败', 502);
  /* 同步内存里的已关注集合，避免刚点完又被缓存盖回旧状态 */
  if (artistFollowCache.value && artistFollowCache.key === cookie) {
    const ids = artistFollowCache.value.ids.filter(function (x) { return x !== aid; });
    if (on) ids.push(aid);
    artistFollowCache.value = { ids: ids, total: ids.length };
    artistFollowCache.at = deps.now();
  }
  return { following: on };
}

/* ── 专辑曲目（专辑卡播放 / 下载整张）── */
async function albumTracks(store, albumId, opts) {
  const deps = depsOf(opts);
  const bid = String(albumId || '').trim();
  if (!/^\d+$/.test(bid)) throw makeErr('专辑 id 不合法', 400);
  const hit = albumCache.get(bid);
  if (!deps.skipCache && hit && hit.t > deps.now()) return hit.v;
  const cookie = cookieHeaderFromAuth(readAuth(store));
  const r = await eapiRequest('/eapi/v1/album/' + bid, { id: Number(bid) }, cookie, deps);
  const j = r.json || {};
  if (j.code != null && Number(j.code) !== 200) throw makeErr('专辑暂不可用', 502);
  const val = {
    album: normalizeAlbumItem(j.album || { id: bid }),
    tracks: (Array.isArray(j.songs) ? j.songs : []).map(normalizeTrack)
      .filter(function (x) { return x.id && x.name; })
  };
  albumCache.set(bid, { v: val, t: deps.now() + 5 * 60 * 1000 });
  if (albumCache.size > 100) albumCache.delete(albumCache.keys().next().value);
  return val;
}

/* ── 歌单 ── */
async function playlist(store, id, opts) {
  const deps = depsOf(opts);
  const pid = String(id || '').trim();
  if (!/^\d+$/.test(pid)) throw makeErr('歌单 id 不合法', 400);
  if (!deps.skipCache) {
    const hit = playlistCache.get(pid);
    if (hit && hit.t > deps.now()) return hit.v;
  }
  const cookie = cookieHeaderFromAuth(readAuth(store));
  const r = await eapiRequest('/eapi/v6/playlist/detail', { id: Number(pid), n: 100000, s: 0 }, cookie, deps);
  const j = r.json || {};
  const pl = j.playlist;
  if (!pl || (j.code != null && Number(j.code) !== 200)) throw makeErr('歌单不存在或无法访问', 404);
  const tracks = (Array.isArray(pl.tracks) ? pl.tracks : []).map(normalizeTrack).filter(function (x) { return x.id && x.name; });
  const val = {
    id: String(pl.id || pid),
    name: String(pl.name || ''),
    pic: httpsUrl(pl.coverImgUrl || ''),
    playCount: Number(pl.playCount || 0),
    shareCount: Number(pl.shareCount || 0),
    commentCount: Number(pl.commentCount || 0),
    subscribedCount: Number(pl.subscribedCount || 0),
    updateTime: Number(pl.updateTime || 0),
    creator: String((pl.creator && pl.creator.nickname) || ''),
    trackCount: Number(pl.trackCount || tracks.length),
    tracks: tracks
  };
  playlistCache.set(pid, { v: val, t: deps.now() + 2 * 60 * 1000 });
  if (playlistCache.size > 30) playlistCache.delete(playlistCache.keys().next().value);
  return val;
}

/* ── 播放直链 ── */
async function songUrl(store, id, level, opts) {
  const deps = depsOf(opts);
  const sid = String(id || '').trim();
  if (!/^\d+$/.test(sid)) throw makeErr('歌曲 id 不合法', 400);
  const reqLevel = LEVELS.indexOf(String(level || '')) >= 0 ? String(level) : DEFAULT_LEVEL;
  const auth = readAuth(store);
  const loggedIn = hasLogin(auth);
  const cookie = cookieHeaderFromAuth(auth);

  let sessionExpired = false;
  let lastErr = null;
  async function callLevel(lv) {
    let r = await eapiRequest('/eapi/song/enhance/player/url/v1', {
      ids: '[' + sid + ']', level: lv, encodeType: 'aac'
    }, cookie, deps);
    if (Number(r.json.code) === 301 && loggedIn) {
      /* 对齐 jianyin getSongUrl：会话可能被网关判过期，先刷一次账号会话再重试 */
      try { await eapiRequest('/eapi/w/nuser/account/get', {}, cookie, deps); } catch (e) {}
      r = await eapiRequest('/eapi/song/enhance/player/url/v1', {
        ids: '[' + sid + ']', level: lv, encodeType: 'aac'
      }, cookie, deps);
    }
    const j = r.json || {};
    /* 重试后仍 301：按未登录处理，继续回落或走统一中文提示，不把原始 code 抛给用户 */
    if (Number(j.code) === 301) { sessionExpired = loggedIn; return {}; }
    /* 某一档音质返回非 200 不直接中断：记下来继续试下一档，全部失败再报错 */
    if (j.code != null && Number(j.code) !== 200) {
      lastErr = makeErr('获取播放地址失败（网易云 code ' + j.code + '）', 502);
      return {};
    }
    lastErr = null;
    return (Array.isArray(j.data) && j.data[0]) || {};
  }

  const order = [];
  [reqLevel, 'exhigh', 'standard'].forEach(function (lv) { if (order.indexOf(lv) < 0) order.push(lv); });
  for (let i = 0; i < order.length; i++) {
    const d = await callLevel(order[i]);
    if (sessionExpired) break;
    const url = httpsUrl(d.url || '');
    if (url) {
      return {
        url: url,
        br: Number(d.br || 0),
        level: String(d.level || order[i]),
        trial: !!(d.freeTrialInfo),
        message: ''
      };
    }
  }
  if (lastErr && !sessionExpired) throw lastErr;
  const msg = sessionExpired
    ? '网易云登录已失效，请联系管理员重新扫码登录'
    : (loggedIn
      ? '这首歌暂无可用音源（可能需要网易云会员）'
      : '这首歌暂无可用音源（需要登录网易云，请联系管理员扫码登录）');
  return { url: '', br: 0, level: reqLevel, trial: false, message: msg };
}

const lyricCache = new Map();

/* 歌词：eapi/song/lyric 返回 LRC 文本，拆成 [[秒, 文本], ...]，前端按播放进度高亮当前行 */
async function lyric(store, songId, opts) {
  const deps = depsOf(opts);
  const mid = String(songId || '').trim();
  if (!/^\d+$/.test(mid)) throw makeErr('歌曲 id 不合法', 400);
  const hit = lyricCache.get(mid);
  if (!deps.skipCache && hit && hit.t > deps.now()) return hit.v;
  const cookie = cookieHeaderFromAuth(readAuth(store));
  const r = await eapiRequest('/eapi/song/lyric', { id: Number(mid), lv: 1, kv: 1, tv: -1 }, cookie, deps);
  const j = r.json || {};
  if (j.code != null && Number(j.code) !== 200) throw makeErr('歌词暂不可用', 502);
  const raw = String((j.lrc && j.lrc.lyric) || '');
  const om = /\[offset:\s*(-?\d+)\]/.exec(raw);
  const offset = om ? (Number(om[1]) / 1000) : 0;
  const tag = /\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g;
  const lines = [];
  raw.split(/\r?\n/).forEach(function (row) {
    const times = [];
    let m;
    let end = 0;
    tag.lastIndex = 0;
    while ((m = tag.exec(row)) !== null) {
      const sec = Number(m[1]) * 60 + Number(m[2]) + (Number((m[3] || '0').padEnd(3, '0')) / 1000) + offset;
      times.push(Math.max(0, Math.round(sec * 100) / 100));
      end = tag.lastIndex;
    }
    if (!times.length) return;
    /* 一行多个时间戳（副歌复用）：文本取最后一个时间标签之后的部分，别把后面的标签带进歌词 */
    const text = row.slice(end).trim();
    if (!text) return;
    times.forEach(function (sec) { lines.push([sec, text]); });
  });
  lines.sort(function (a, b) { return a[0] - b[0]; });
  const val = { lines: lines.slice(0, 600) };
  lyricCache.set(mid, { v: val, t: deps.now() + 10 * 60 * 1000 });
  if (lyricCache.size > 100) lyricCache.delete(lyricCache.keys().next().value);
  return val;
}

module.exports = {
  KEY_AUTH,
  LEVELS,
  DEFAULT_LEVEL,
  status,
  qrCreate,
  qrCheck,
  logout,
  home,
  rankings,
  simi,
  daily,
  heart,
  newsongs,
  playlists: morePlaylists,
  playlistSquare,
  squareCategory,
  search,
  suggest,
  artistSongs,
  artistList,
  artistAlbums,
  artistFollows,
  setArtistFollow,
  albumTracks,
  playlist,
  songUrl,
  lyric,
  _internals: {
    eapiEncrypt,
    weapiEncrypt,
    parseAccountJson,
    parseCookieHeader,
    parseSetCookies,
    cookieHeaderFromAuth,
    normalizeSong,
    normalizeTrack,
    readAuth,
    writeAuth,
    clearCaches: function () {
      invalidateStatusCache();
      homeCache.at = 0;
      homeCache.value = null;
      rankingsCache.at = 0;
      rankingsCache.value = null;
      searchCache.clear();
      suggestCache.clear();
      artistTopCache.clear();
      artistListCache.clear();
      artistAlbumCache.clear();
      artistFollowCache.key = '';
      artistFollowCache.at = 0;
      artistFollowCache.value = null;
      albumCache.clear();
      playlistCache.clear();
      simiCache.clear();
      plListCache.clear();
      squareCache.at = 0;
      squareCache.value = null;
      squareCatCache.clear();
      newsongCache.clear();
      dailyCache.day = '';
      dailyCache.value = null;
      resetHeart();
      pending.clear();
    },
    pending,
    heartState,
    resetHeart,
    squareCache,
    squareCatCache
  }
};
