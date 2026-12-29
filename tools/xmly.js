'use strict';
/* ── xmly.js · 喜马拉雅有声书后端模块 ─────────────────────────────────────
 *
 * 按 XMPlus 逆向的移动端协议在 Node 重新实现（不复制其 AGPL Dart 源码）：
 *   - 传输层：origin 白名单、Accept/UA/Cookie、x-tk 签名、不跟随重定向、2MiB 响应上限、
 *     25s 超时、429 按 origin 冷却、只读退避重试（1/2/4/8/16s，最多 4 次）、写不重放；
 *   - 登录：passport mobile/nonce → sms/v3/send（极验五字段 + RSA 手机号）→ sms/v2/verify →
 *     login/quick/v2；挑战 600s、最多 5 次、同号 180s 冷却、lot 600s 防重放；
 *   - 凭据：AES-256-GCM（DB.secret 派生）存 settings['online:xmly:auth']；
 *   - 内容门面与个人数据：推荐/分类/榜单/搜索/专辑/章节/单曲/播放地址/相关推荐、
 *     订阅/收藏/历史/进度；听时查询（config 活动签名）与手动领取（奖励签名 + 专属票据）；
 *     进程内 TTL 缓存（URL、登录态、个人数据永不缓存）。
 *
 * 所有函数接受 store={get,set}，opts 可注入 fetchImpl/now/sleep/secret/timeoutMs。
 */

const crypto = require('node:crypto');
const XC = require('./xmly-crypto');

const ORIGINS = {
  mobile: 'https://mobile.ximalaya.com',
  cachedAlbum: 'https://mobwsa.ximalaya.com',
  search: 'https://www.ximalaya.com',
  pc: 'https://pc.ximalaya.com',
  hotWords: 'https://search.ximalaya.com',
  collector: 'https://xdcs-collector.ximalaya.com',
  welfare: 'https://m.ximalaya.com',
  paid: 'https://mpaywsa.ximalaya.com',
  passport: 'https://passport.ximalaya.com'
};
const UA_MOBILE = 'ting_3.4.10.3(Android,30)';
const UA_LOGIN = 'ting_9.5.1(M2102J2SC,Android31)';
const KEY_AUTH = 'online:xmly:auth';
const KEY_ENABLED = 'online:xmly:enabled';
const MAX_RESPONSE = 2 * 1024 * 1024;
const MAX_LOGIN_RESPONSE = 512 * 1024;
const TIMEOUT_MS = 25000;
const MAX_RETRIES = 4;
const QUALITIES = ['m4a_128', 'm4a_64', 'mp3_64', 'mp3_32', 'm4a_24'];
const HISTORY_MATERIAL = '23627d1451047b8d257a96af5db359538f081d651df75b4aa169508547208159';
const SMS_COOLDOWN_MS = 180 * 1000;
const LOT_WINDOW_MS = 600 * 1000;
const CHALLENGE_TTL_MS = 600 * 1000;
const MAX_VERIFY_ATTEMPTS = 5;
const ALBUM_PAGE_MAX = 200;
const MAX_PAGE = 10000;
const TTL = { home: 5 * 60 * 1000, search: 2 * 60 * 1000, album: 10 * 60 * 1000, category: 30 * 60 * 1000, rank: 10 * 60 * 1000 };

/* ── 运行状态（进程内）── */
const cooldowns = new Map();   /* originKey → untilMs */
const caches = new Map();      /* name\x00key → {exp, value} */
const CACHE_MAX = 240;
const pending = new Map();     /* challengeId → 挑战状态 */
const smsCooldown = new Map(); /* phoneHash → untilMs */
const usedLots = new Map();    /* lotHash → untilMs */
const expiredAccounts = new Set(); /* 凭据指纹：401 后标记失效，重新保存时清除 */
let claimChain = Promise.resolve(); /* 听时领取串行化：同一时刻只允许一个领取请求 */

function resetState() {
  cooldowns.clear();
  caches.clear();
  pending.clear();
  smsCooldown.clear();
  usedLots.clear();
  expiredAccounts.clear();
  claimChain = Promise.resolve();
}

/* ── 错误 ── */
function makeErr(code, message, status, extra) {
  const e = new Error(message || '喜马拉雅接口失败');
  e.code = code || 'xmly';
  e.status = status || 502;
  if (extra && typeof extra === 'object') {
    Object.keys(extra).forEach(function (k) { if (k !== 'code' && k !== 'status') e[k] = extra[k]; });
  }
  return e;
}
function retryableErr(e, ms) {
  e.retryable = true;
  if (ms != null) e.retryAfterMs = Math.max(0, Math.round(ms));
  return e;
}

function envOf(opts) {
  const o = opts || {};
  return {
    fetchImpl: o.fetchImpl || (typeof fetch === 'function' ? fetch : null),
    now: o.now || Date.now,
    sleep: o.sleep || function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); },
    secret: o.secret != null ? String(o.secret) : '',
    timeoutMs: o.timeoutMs || TIMEOUT_MS
  };
}

/* ── 凭据加密存储（与 tools/alist.js 的 cred 格式一致，AES-256-GCM）── */
function cipherKey(secret) {
  return crypto.createHash('sha256').update(String(secret || ''), 'utf8').digest();
}
function encryptCred(secret, obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', cipherKey(secret), iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj || {}), 'utf8'), c.final()]);
  return JSON.stringify({ v: 1, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') });
}
function decryptCred(secret, text) {
  try {
    const j = JSON.parse(String(text || ''));
    if (j.v !== 1) return null;
    const d = crypto.createDecipheriv('aes-256-gcm', cipherKey(secret), Buffer.from(j.iv, 'base64'));
    d.setAuthTag(Buffer.from(j.tag, 'base64'));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(j.data, 'base64')), d.final()]).toString('utf8'));
  } catch (e) { return null; }
}

function credKeyOf(creds) {
  try {
    const t = XC.tokenOf(creds);
    return crypto.createHash('sha256').update(t.uid + '|' + t.token + '|' + t.deviceId, 'utf8').digest('hex');
  } catch (e) { return ''; }
}

function saveCred(store, creds, env) {
  const t = XC.tokenOf(creds);
  const obj = {
    uid: t.uid,
    token: t.token.slice(t.uid.length + 1),
    deviceId: t.deviceId,
    nickname: String((creds && creds.nickname) || ''),
    avatar: String((creds && creds.avatar) || ''),
    vip: !!(creds && creds.vip),
    updatedAt: env.now()
  };
  store.set(KEY_AUTH, encryptCred(env.secret, obj));
  expiredAccounts.delete(credKeyOf({ uid: obj.uid, token: obj.token, deviceId: obj.deviceId }));
  return obj;
}

function readCreds(store, env) {
  let raw = '';
  try { raw = store.get(KEY_AUTH, ''); } catch (e) { raw = ''; }
  if (!raw) return null;
  const j = decryptCred(env.secret, raw);
  if (!j || !j.uid || !j.token || !j.deviceId) return null;
  try {
    const t = XC.tokenOf({ uid: j.uid, token: j.token, deviceId: j.deviceId });
    if (expiredAccounts.has(credKeyOf({ uid: t.uid, token: j.token, deviceId: t.deviceId }))) return null;
    return { uid: t.uid, token: j.token, deviceId: t.deviceId, nickname: j.nickname || '', avatar: j.avatar || '', vip: !!j.vip, updatedAt: j.updatedAt || 0 };
  } catch (e) { return null; }
}

/* ── 端点白名单（方法 + 路径）── */
const RX = {
  track: /^\/mobile\/track\/[1-9][0-9]{0,18}$/,
  homePage: /^\/fmobile-user\/homePage\/ts-[0-9]+$/,
  albumRec: /^\/fmobile-album\/album\/rec\/detail\/ts-[0-9]+$/,
  similar: /^\/album-mobile\/album\/similar\/querySimilarAlbumList\/ts-[0-9]+$/,
  subPages: /^\/lite-mobile\/index\/v1\/(?:subPages|modules)\/[0-9]+$/,
  subRank: /^\/fsubscribe-web\/subscribe\/comprehensive\/rank\/[0-9]+$/,
  playpage: /^\/fmobile-track\/fmobile\/track\/playpage\/[1-9][0-9]{0,18}\/ts-[0-9]+$/,
  anchorTracks: /^\/m-revision\/common\/anchor\/queryAnchorTracksByPage$/,
  albumComments: /^\/m-revision\/common\/album\/queryAlbumCommentsByPage$/,
  artistHomepage: /^\/mobile-user\/v3\/artist\/homepage\/ts-[0-9]+$/,
  reward: /^\/lite-earn\/ting\/welfare\/rewardDuration\/ts-[0-9]+$/
};
const MOBILE_GET = new Set([
  '/mobile/v1/album/info', '/mobile/v1/album/track/v2', '/mobile-album/album/plant/detail',
  '/lite-mobile/like/v1/user-likes', '/mobile-album/album/plant/grass/ts-0'
]);
const MOBILE_POST = new Set([
  '/fmobile-track/fmobile/track/v2/baseInfo', '/lite-mobile/audi/func/v1/config',
  '/lite-mobile/audi/func/v1/report', '/favourite-business/favorite/track',
  '/lite-mobile/like/v1/like', '/lite-mobile/like/v1/dislike',
  '/subscribe/album/subscribe/delete', '/subscribe/album-subscribe/and/ask-anchor-info',
  '/fans/follow'
]);
const SEARCH_GET = new Set([
  '/revision/search', '/revision/track/simple', '/revision/user/basic', '/revision/user/pub',
  '/revision/album/v1/simple', '/revision/category/v2/allCategory',
  '/revision/category/v2/albums', '/revision/rank/v3/cluster', '/revision/rank/v3/element'
]);
const PC_GET = new Set([
  '/simple-revision-for-pc/user/basic', '/simple-revision-for-pc/user/pub', '/simple-revision-for-pc/user/track',
  '/simple-revision-for-pc/metadata/v2/group/all', '/simple-revision-for-pc/metadata/v2/group/channels',
  '/simple-revision-for-pc/metadata/v2/channel/info', '/simple-revision-for-pc/metadata/v2/channel/albums',
  '/simple-revision-for-pc/rank/v4/rankTabs', '/simple-revision-for-pc/rank/v4/element',
  '/simple-revision-for-pc/play/v1/show'
]);

function isAllowed(originKey, method, path) {
  if (typeof path !== 'string' || path.charAt(0) !== '/' || path.indexOf('//') >= 0) return false;
  if (originKey === 'mobile') {
    if (method === 'GET') return MOBILE_GET.has(path) || RX.track.test(path) || RX.homePage.test(path) ||
      RX.albumRec.test(path) || RX.similar.test(path) || RX.subPages.test(path) || RX.subRank.test(path) ||
      RX.playpage.test(path) || RX.artistHomepage.test(path);
    if (method === 'POST') return MOBILE_POST.has(path);
    return false;
  }
  if (originKey === 'cachedAlbum') return method === 'GET' && path === '/nyx/v1/history/query/android';
  if (originKey === 'collector') return method === 'POST' && path === '/nyx/v1/history/merge/android';
  if (originKey === 'search') return method === 'GET' && SEARCH_GET.has(path);
  if (originKey === 'pc') return method === 'GET' && PC_GET.has(path);
  if (originKey === 'hotWords') return (method === 'GET' && path === '/hotWordBillboard/list/2.0') ||
    (method === 'POST' && path === '/front-vertical');
  if (originKey === 'welfare') return (method === 'GET' && (path === '/m-revision/common/anchor/queryAnchorTracksByPage' || RX.albumComments.test(path))) ||
    (method === 'POST' && RX.reward.test(path));
  return false;
}
function isSignedAllowed(originKey, method, path) {
  return (method === 'POST' && originKey === 'mobile' && (path === '/fmobile-track/fmobile/track/v2/baseInfo' || path === '/fans/follow')) ||
    RX.playpage.test(path) || /^\/mobile-album\/album\/plant\/grass\/ts-[0-9]+$/.test(path);
}
function isPublicRead(originKey, method, path) {
  if (method !== 'GET' || originKey !== 'mobile') return false;
  return path === '/mobile/v1/album/track/v2' || path === '/mobile/v1/album/info' || RX.track.test(path) ||
    RX.subPages.test(path) || RX.similar.test(path) || RX.homePage.test(path) || RX.albumRec.test(path);
}
function isReadOnlyRequest(originKey, method, path) {
  if (method === 'GET') return true;
  return originKey === 'mobile' && method === 'POST' &&
    (path === '/fmobile-track/fmobile/track/v2/baseInfo' || path === '/lite-mobile/audi/func/v1/config');
}

/* ── 缓存 ── */
function cacheGet(nowMs, name, key) {
  const k = name + '\x00' + key;
  const e = caches.get(k);
  if (!e) return null;
  if (e.exp <= nowMs) { caches.delete(k); return null; }
  return e.value;
}
function cacheSet(nowMs, name, key, ttl, value) {
  caches.set(name + '\x00' + key, { exp: nowMs + ttl, value: value });
  while (caches.size > CACHE_MAX) {
    const first = caches.keys().next().value;
    caches.delete(first);
  }
  return value;
}
async function cached(env, name, key, ttl, skip, fn) {
  if (!skip) {
    const hit = cacheGet(env.now(), name, key);
    if (hit !== null) return hit;
  }
  const val = await fn();
  if (!skip) cacheSet(env.now(), name, key, ttl, val);
  return val;
}

/* ── 传输：单次请求 ── */
function buildUrl(origin, path, query) {
  const u = new URL(origin + path);
  if (query && typeof query === 'object') {
    Object.keys(query).forEach(function (k) {
      const v = query[k];
      if (v == null || v === '') return;
      u.searchParams.set(k, String(v));
    });
  }
  return u.toString();
}

async function readCapped(res, max) {
  let buf;
  if (res && res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const r = await reader.read();
      if (r.done) break;
      const v = r.value;
      const b = Buffer.isBuffer(v) ? v : Buffer.from(v);
      total += b.length;
      if (total > max) {
        try { await reader.cancel(); } catch (e) {}
        throw makeErr('response_too_large', '响应超过 ' + Math.round(max / 1024 / 1024) + ' MiB 上限', 502);
      }
      chunks.push(b);
    }
    buf = Buffer.concat(chunks);
  } else if (res && typeof res.arrayBuffer === 'function') {
    buf = Buffer.from(await res.arrayBuffer());
  } else if (res && typeof res.text === 'function') {
    buf = Buffer.from(await res.text(), 'utf8');
  } else if (res && typeof res.json === 'function') {
    buf = Buffer.from(JSON.stringify(await res.json()), 'utf8');
  } else {
    buf = Buffer.alloc(0);
  }
  if (buf.length > max) throw makeErr('response_too_large', '响应超过 ' + Math.round(max / 1024 / 1024) + ' MiB 上限', 502);
  return buf;
}

function headerOf(res, name) {
  try {
    if (res && res.headers && typeof res.headers.get === 'function') return res.headers.get(name) || '';
    if (res && res.headers && res.headers[name.toLowerCase()] != null) return String(res.headers[name.toLowerCase()]);
  } catch (e) {}
  return '';
}
function parseRetryAfterMs(v) {
  if (!v) return 0;
  const n = Number(v);
  if (Number.isFinite(n) && n > 0) return n * 1000;
  const t = Date.parse(v);
  if (Number.isFinite(t)) return Math.max(0, t - Date.now());
  return 0;
}

function setCooldown(originKey, ms, nowMs) {
  const until = nowMs + Math.max(1000, ms || 30000);
  const prev = cooldowns.get(originKey) || 0;
  if (until > prev) cooldowns.set(originKey, until);
  return until - nowMs;
}

async function fetchWithTimeout(env, url, init) {
  if (!env.fetchImpl) throw makeErr('network', '网络模块不可用', 502);
  let timer = null;
  const timeout = new Promise(function (_, rej) {
    timer = setTimeout(function () { rej(retryableErr(makeErr('timeout', '请求失败或超时', 504))); }, env.timeoutMs);
  });
  const run = Promise.resolve().then(function () { return env.fetchImpl(url, init); }).catch(function (e) {
    if (e && e.retryable) throw e;
    throw retryableErr(makeErr('network', '请求失败或超时', 502));
  });
  try {
    return await Promise.race([run, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function attempt(store, method, originKey, path, p, env, authenticated, creds) {
  const origin = ORIGINS[originKey];
  if (p.signed && !creds) throw makeErr('login_required', '登录后使用该功能', 401);
  /* 听时查询（config）为只读活动接口，每次尝试现算 timestamp + 签名（重试不复用旧签名） */
  if (authenticated && creds && method === 'POST' && originKey === 'mobile' && path === '/lite-mobile/audi/func/v1/config') {
    const c = XC.tokenOf(creds);
    const ts = String(env.now());
    const sig = XC.activitySignature({ deviceId: c.deviceId, timestamp: ts, uid: c.uid });
    p = Object.assign({}, p, { data: { deviceId: c.deviceId, timestamp: ts, signature: sig } });
  }
  const headers = {
    'Accept': originKey === 'collector' ? '*/*' : 'application/json',
    'User-Agent': UA_MOBILE
  };
  if (authenticated && creds) {
    headers['Cookie'] = XC.cookieHeader(creds);
    if (originKey === 'search') {
      headers['Origin'] = ORIGINS.search;
      headers['Referer'] = ORIGINS.search + '/';
    }
  }
  if (p.signed) {
    const attrs = RX.playpage.test(path) ? ('b=lite&s=play&u=' + creds.uid) : null;
    headers['x-tk'] = XC.freshTicket(creds, attrs != null ? { attributes: attrs } : undefined);
  }
  const url = buildUrl(origin, path, p.query);
  let body;
  if (method !== 'GET' && p.data !== undefined) {
    if (p.form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      const usp = new URLSearchParams();
      Object.keys(p.data || {}).forEach(function (k) {
        const v = p.data[k];
        if (v != null) usp.set(k, String(v));
      });
      body = usp.toString();
    } else {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(p.data);
    }
  }
  const res = await fetchWithTimeout(env, url, {
    method: method, headers: headers, body: body, redirect: 'manual'
  });
  const status = Number(res && res.status) || 0;
  if (status === 429) {
    const wait = setCooldown(originKey, parseRetryAfterMs(headerOf(res, 'retry-after')) || 30000, env.now());
    throw retryableErr(makeErr('rate_limited', '请求过于频繁，请在 ' + Math.ceil(wait / 1000) + ' 秒后重试', 429, { retryAfterMs: wait }));
  }
  if (status === 401) {
    if (authenticated && creds) expiredAccounts.add(credKeyOf(creds));
    const e = makeErr(authenticated ? 'login_expired' : 'login_required', authenticated ? '登录信息已失效，请重新登录' : '请先登录喜马拉雅', 401);
    if (authenticated && isPublicRead(originKey, method, path)) e.anonymousRetry = true;
    throw e;
  }
  if (status === 403) throw makeErr('permission_denied', '本次请求被拒绝，请稍后重试', 403);
  if (status >= 300 && status < 400) throw makeErr('rejected', '接口返回重定向（HTTP ' + status + '）', 502);
  if (status >= 500 && status <= 599) throw retryableErr(makeErr('network', '喜马拉雅服务暂时不可用', 502));
  if (status !== 200) throw makeErr(status >= 400 && status < 500 ? 'rejected' : 'protocol', '接口返回 HTTP ' + status, status >= 400 && status < 500 ? status : 502);

  const cl = Number(headerOf(res, 'content-length'));
  if (Number.isFinite(cl) && cl > MAX_RESPONSE) throw makeErr('response_too_large', '响应超过 2 MiB 上限', 502);
  const buf = await readCapped(res, MAX_RESPONSE);
  if (!buf.length) throw makeErr('invalid_json', '接口响应为空', 502);
  let payload;
  try {
    payload = JSON.parse(buf.toString('utf8'));
  } catch (e) {
    throw makeErr('invalid_json', '接口返回无效 JSON', 502);
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw makeErr('invalid_json', '接口返回无效 JSON', 502);

  const structured = originKey === 'hotWords' &&
    ((path === '/front-vertical' && payload.response && typeof payload.response === 'object') ||
      (path === '/hotWordBillboard/list/2.0' && Array.isArray(payload.hotWordResultList) && !payload.msg));
  const rawCode = payload.ret !== undefined ? payload.ret : (payload.status !== undefined ? payload.status : (structured ? 200 : 0));
  const code = String(rawCode);
  const successCode = (originKey === 'search' || originKey === 'pc' || originKey === 'hotWords') ? '200' : '0';
  const allow = Array.isArray(p.allowCodes) ? p.allowCodes.map(String) : [];
  if (code !== successCode && allow.indexOf(code) < 0) {
    if (code === '429' || (code === '-101' && payload.msg === '请勿重复请求')) {
      const wait = setCooldown(originKey, 30000, env.now());
      throw retryableErr(makeErr('rate_limited', '请求过于频繁，请在 ' + Math.ceil(wait / 1000) + ' 秒后重试', 429, { retryAfterMs: wait }));
    }
    if (code === '500' && method === 'GET' && originKey === 'search' && (path === '/revision/search' || path === '/revision/track/simple')) {
      throw retryableErr(makeErr('network', '喜马拉雅服务暂时不可用', 502));
    }
    if (code === '401') {
      if (authenticated && creds) expiredAccounts.add(credKeyOf(creds));
      const e = makeErr(authenticated ? 'login_expired' : 'login_required', authenticated ? '登录信息已失效，请重新登录' : '请先登录喜马拉雅', 401);
      if (authenticated && isPublicRead(originKey, method, path)) e.anonymousRetry = true;
      throw e;
    }
    if (originKey === 'mobile' && code === '924') throw makeErr('content_removed', '该内容已下架', 404);
    if (code === '5' || code === '403' || code === '726') {
      if (originKey === 'mobile' && path === '/fmobile-track/fmobile/track/v2/baseInfo') {
        throw makeErr('paid_content', '该内容为付费或 VIP 内容，暂不支持播放', 403);
      }
      throw makeErr('permission_denied', '本次请求被拒绝，请稍后重试', 403);
    }
    if (originKey === 'mobile' && path === '/subscribe/album-subscribe/and/ask-anchor-info' && code === '792') {
      throw makeErr('subscription_limit', '订阅专辑数已达上限，请先取消部分订阅', 400);
    }
    if (originKey === 'mobile' && path === '/fmobile-track/fmobile/track/v2/baseInfo' && code === '927') {
      throw makeErr('region_restricted', '所属地区暂时无版权', 403);
    }
    throw makeErr('rejected', '喜马拉雅拒绝了请求（错误码 ' + code + '）', 502, { apiCode: code });
  }
  payload.__xmlyRet = code;
  return payload;
}

/* 传输入口：白名单 → 账号态 → 冷却/重试 → 匿名回退 */
async function request(store, method, originKey, path, params, opts) {
  const p = params || {};
  const env = envOf(opts);
  if (!ORIGINS[originKey] || originKey === 'passport') throw makeErr('invalid_endpoint', '请求地址不受支持', 400);
  if (!isAllowed(originKey, method, path)) throw makeErr('invalid_endpoint', '请求地址不受支持', 400);
  if (p.signed && !isSignedAllowed(originKey, method, path)) throw makeErr('invalid_endpoint', '签名请求地址不受支持', 400);

  const reqCreds = opts && opts.credsOverride ? opts.credsOverride : readCreds(store, env);
  const account = p.account === true ? true : (p.account === 'auto' ? !!reqCreds : (p.account === false ? false : !!reqCreds));
  let authenticated = account && !!reqCreds;
  if (account === true && !reqCreds) throw makeErr('login_required', '请先登录喜马拉雅', 401);
  if (p.signed && !authenticated) throw makeErr('login_required', '登录后使用该功能', 401);

  const readOnly = isReadOnlyRequest(originKey, method, path);
  for (let pass = 0; pass < 2; pass++) {
    let failures = 0;
    for (;;) {
      const nowMs = env.now();
      const until = cooldowns.get(originKey) || 0;
      try {
        if (until > nowMs) {
          const wait = until - nowMs;
          throw retryableErr(makeErr('rate_limited', '请求过于频繁，请在 ' + Math.ceil(wait / 1000) + ' 秒后重试', 429, { retryAfterMs: wait }));
        }
        return await attempt(store, method, originKey, path, p, env, authenticated, authenticated ? reqCreds : null);
      } catch (e) {
        if (e && e.anonymousRetry && pass === 0 && authenticated && isPublicRead(originKey, method, path)) {
          authenticated = false;
          break;
        }
        if (!readOnly) {
          if (e && e.retryable && e.code !== 'rate_limited') throw makeErr('uncertain', '请求结果未知，请核对后重试', 504);
          throw e;
        }
        if (!e || !e.retryable) throw e;
        if (failures >= MAX_RETRIES) {
          if (e.code === 'rate_limited') throw makeErr('rate_limited', '请求过于频繁，请稍后重试', 429, { retryAfterMs: e.retryAfterMs || 0 });
          throw makeErr('network', e.code === 'timeout' ? '请求失败或超时，请稍后重试' : '喜马拉雅服务暂时不可用', 502);
        }
        failures++;
        const backoff = 1000 * Math.pow(2, Math.min(failures - 1, 4)); /* 1,2,4,8,16s */
        const delay = Math.max(backoff, e.retryAfterMs || 0);
        await env.sleep(delay);
      }
    }
  }
  throw makeErr('login_expired', '登录信息已失效，请重新登录', 401);
}

/* ── 登录：passport ── */
async function passportCall(method, path, opts) {
  const o = opts || {};
  const env = envOf(o);
  const deviceId = o.deviceId;
  const headers = {
    'User-Agent': UA_LOGIN,
    'Cookie': '1&_device=android&' + deviceId + '&9.5.1;channel=and-d10;impl=com.ximalaya.ting.android;qimei36=;osversion=31;device_model=M2102J2SC;XIM=;net-mode=WIFI;manufacturer=Xiaomi;',
    'Accept': 'application/json, text/plain, */*',
    'Cookie2': '$version=1',
    'Content-Type': 'application/json'
  };
  const url = buildUrl(ORIGINS.passport, '/' + path, null);
  let body;
  if (method === 'POST') {
    const values = o.values || {};
    const signed = Object.assign({}, values, { signature: XC.loginSignature(values) });
    body = JSON.stringify(signed);
  }
  const res = await fetchWithTimeout(env, url, { method: method, headers: headers, body: body, redirect: 'manual' });
  const status = Number(res && res.status) || 0;
  if (status !== 200) throw makeErr('http_error', '登录服务请求失败（HTTP ' + status + '）', 502, { retryable: method === 'GET' && (status === 429 || status >= 500) });
  const cl = Number(headerOf(res, 'content-length'));
  if (Number.isFinite(cl) && cl > MAX_LOGIN_RESPONSE) throw makeErr('response_too_large', '登录响应超出大小限制', 502);
  const buf = await readCapped(res, MAX_LOGIN_RESPONSE);
  let payload;
  try { payload = JSON.parse(buf.toString('utf8')); } catch (e) { throw makeErr('invalid_response', '登录服务返回无效数据', 502); }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw makeErr('invalid_response', '登录服务返回无效数据', 502);
  return payload;
}

function checkLoginRet(payload, operation) {
  if (!Object.prototype.hasOwnProperty.call(payload, 'ret')) return;
  const raw = payload.ret;
  if (!/^-?[0-9]{1,9}$/.test(String(raw))) throw makeErr('invalid_response', '登录响应状态无效', 502);
  const ret = parseInt(String(raw), 10);
  if (ret !== 0) {
    throw makeErr(operation + '_rejected', '登录请求未成功（错误码 ' + ret + '），请重新验证', 400, { upstreamCode: ret });
  }
}

async function passportGetNonce(deviceId, opts) {
  const env = envOf(opts);
  const payload = await passportCall('GET', 'mobile/nonce/' + env.now(), { deviceId: deviceId, fetchImpl: env.fetchImpl, now: env.now, sleep: env.sleep, timeoutMs: env.timeoutMs });
  checkLoginRet(payload, 'nonce');
  const nonce = payload.nonce;
  if (typeof nonce !== 'string' || !nonce || nonce.length > 1024) throw makeErr('invalid_response', '登录响应缺少有效 nonce', 502);
  return nonce;
}

function pruneMap(map, nowMs) {
  for (const [k, v] of map) { if (v <= nowMs) map.delete(k); }
  while (map.size > 128) map.delete(map.keys().next().value);
}

function loginConfig() {
  return XC.loginConfig();
}

async function loginSms(store, params, opts) {
  const env = envOf(opts);
  const p = params || {};
  const mobile = String(p.mobile == null ? '' : p.mobile).trim();
  if (!XC.isMobile(mobile)) throw makeErr('invalid_mobile', '手机号格式无效', 400);
  const captcha = XC.validateCaptcha(p.captcha);
  if (!captcha) throw makeErr('invalid_captcha', '安全验证字段无效', 400);
  const nowMs = env.now();
  pruneMap(smsCooldown, nowMs);
  pruneMap(usedLots, nowMs);
  const phoneHash = crypto.createHash('sha256').update(mobile.replace(/^\+/, ''), 'utf8').digest('hex');
  const lotHash = crypto.createHash('sha256').update(captcha.lot_number, 'utf8').digest('hex');
  const cool = smsCooldown.get(phoneHash) || 0;
  if (cool > nowMs) {
    const sec = Math.ceil((cool - nowMs) / 1000);
    throw makeErr('sms_cooldown', '请在 ' + sec + ' 秒后重新发送短信', 429, { retryAfterMs: cool - nowMs });
  }
  const lot = usedLots.get(lotHash) || 0;
  if (lot > nowMs) throw makeErr('captcha_reused', '本次安全验证已使用，请重新验证', 400);

  const deviceId = XC.uuidV4();
  const callOpts = { deviceId: deviceId, fetchImpl: env.fetchImpl, now: env.now, sleep: env.sleep, timeoutMs: env.timeoutMs };
  const nonce = await passportGetNonce(deviceId, opts);
  const encrypted = XC.encryptMobile(mobile);
  const payload = await passportCall('POST', 'mobile/sms/v3/send', Object.assign({}, callOpts, {
    values: { mobile: encrypted, sendType: '1', biz: '1', nonce: nonce, fdsOtp: JSON.stringify(captcha) }
  }));
  checkLoginRet(payload, 'sms_send');

  smsCooldown.set(phoneHash, nowMs + SMS_COOLDOWN_MS);
  usedLots.set(lotHash, nowMs + LOT_WINDOW_MS);
  const id = XC.challengeId();
  pending.set(id, {
    id: id, phoneHash: phoneHash, lotHash: lotHash, deviceId: deviceId,
    encryptedMobile: encrypted, expiresAt: nowMs + CHALLENGE_TTL_MS, attempts: 0, smsKey: ''
  });
  while (pending.size > 64) pending.delete(pending.keys().next().value);
  return { challenge_id: id, retry_after_seconds: 180, expires_in_seconds: 600 };
}

function pickLoginCred(payload) {
  const nested = payload && payload.data && typeof payload.data === 'object' ? payload.data : {};
  function pick(a, b) {
    const ok = function (v) { return v != null && v !== '' && v !== false && v !== 0; };
    return ok(a) ? a : b;
  }
  const uid = pick(payload.uid, nested.uid);
  const token = pick(payload.token, nested.token);
  const uidStr = String(uid == null ? '' : uid);
  if (!XC.isUid(uidStr) || typeof token !== 'string' || !XC.isToken(token)) {
    throw makeErr('invalid_response', '登录响应缺少有效账号凭据', 502);
  }
  return { uid: uidStr, token: token };
}

function pickSmsKey(payload) {
  const ok = function (v) { return v != null && v !== '' && v !== false && v !== 0; };
  const key = ok(payload.bizKey) ? payload.bizKey : payload.smsKey;
  if (typeof key !== 'string' || !key || key.length > 8192) throw makeErr('invalid_response', '登录响应缺少有效短信密钥', 502);
  return key;
}

async function loginVerify(store, params, opts) {
  const env = envOf(opts);
  const p = params || {};
  const cid = String(p.challengeId == null ? '' : p.challengeId);
  if (!XC.isChallengeId(cid)) throw makeErr('challenge_invalid', '需要有效的短信验证请求', 400);
  const code = String(p.code == null ? '' : p.code).trim();
  if (!XC.isSmsCode(code)) throw makeErr('invalid_code', '短信验证码必须为 4 至 8 位数字', 400);
  const nowMs = env.now();
  const ch = pending.get(cid);
  if (!ch) throw makeErr('challenge_invalid', '短信验证不存在或已完成', 400);
  if (nowMs >= ch.expiresAt) { pending.delete(cid); throw makeErr('challenge_expired', '短信验证已过期，请重新发送', 400); }
  if (ch.attempts >= MAX_VERIFY_ATTEMPTS) {
    pending.delete(cid);
    throw makeErr('too_many_attempts', '验证尝试次数过多，请重新发送短信', 429);
  }
  ch.attempts++;
  const callOpts = { deviceId: ch.deviceId, fetchImpl: env.fetchImpl, now: env.now, sleep: env.sleep, timeoutMs: env.timeoutMs };
  const nonce = await passportGetNonce(ch.deviceId, opts);
  const verified = await passportCall('POST', 'mobile/sms/v2/verify', Object.assign({}, callOpts, {
    values: { mobile: ch.encryptedMobile, code: code, nonce: nonce }
  }));
  checkLoginRet(verified, 'sms_verify');
  const smsKey = pickSmsKey(verified);
  const nonce2 = await passportGetNonce(ch.deviceId, opts);
  const login = await passportCall('POST', 'mobile/login/quick/v2', Object.assign({}, callOpts, {
    values: { mobile: ch.encryptedMobile, smsKey: smsKey, nonce: nonce2 }
  }));
  checkLoginRet(login, 'quick_login');
  const got = pickLoginCred(login);
  const creds = { uid: got.uid, token: got.token, deviceId: ch.deviceId };
  let prof = null;
  try {
    /* 带刚登录的凭据取资料：匿名请求 homePage 会返回「请登录」，拿不到头像与昵称 */
    const fres = await request(store, 'GET', 'mobile', '/fmobile-user/homePage/ts-' + env.now(),
      { query: { device: 'android', uid: creds.uid }, account: 'auto' },
      Object.assign({}, opts, {
        fetchImpl: env.fetchImpl, now: env.now, sleep: env.sleep, timeoutMs: env.timeoutMs,
        credsOverride: Object.assign({}, opts && opts.credsOverride, creds)
      }));
    prof = profOf(fres);
  } catch (e) { prof = null; }
  pending.delete(cid);
  saveCred(store, { uid: creds.uid, token: creds.token, deviceId: creds.deviceId, nickname: prof ? prof.nickname : '', avatar: prof ? prof.avatar : '' }, env);
  return { loggedIn: true, uid: creds.uid, nickname: (prof && prof.nickname) || '', avatar: (prof && prof.avatar) || '', vip: !!(prof && prof.vip) };
}

async function importCred(store, params, opts) {
  const env = envOf(opts);
  const p = params || {};
  let parsed;
  try {
    parsed = XC.parseCredentialInput(p.credential != null ? p.credential : p.token, p.deviceId);
  } catch (e) {
    if (e && e.code === 'invalid_credentials') throw makeErr('invalid_credentials', e.message, 400);
    throw e;
  }
  const probeOpts = Object.assign({}, opts, { fetchImpl: env.fetchImpl, now: env.now, sleep: env.sleep, timeoutMs: env.timeoutMs, credsOverride: parsed });
  let probe;
  try {
    probe = await request(store, 'GET', 'mobile', '/fsubscribe-web/subscribe/comprehensive/rank/' + env.now(),
      { query: { pageId: 1, sign: 2, size: 1 }, account: true }, probeOpts);
  } catch (e) {
    if (e && (e.code === 'login_expired' || e.code === 'login_required' || e.code === 'permission_denied')) {
      throw makeErr('invalid_credentials', '登录凭据无效或已过期，请重新获取', 401);
    }
    throw e;
  }
  let prof = null;
  try {
    /* 导入的凭据同样用于取资料，避免匿名请求被拒导致头像为空 */
    const fres = await request(store, 'GET', 'mobile', '/fmobile-user/homePage/ts-' + env.now(),
      { query: { device: 'android', uid: parsed.uid }, account: 'auto' }, probeOpts);
    prof = profOf(fres);
  } catch (e) { prof = null; }
  saveCred(store, { uid: parsed.uid, token: parsed.token, deviceId: parsed.deviceId, nickname: prof ? prof.nickname : '', avatar: prof ? prof.avatar : '' }, env);
  return { loggedIn: true, uid: parsed.uid, nickname: (prof && prof.nickname) || '', avatar: (prof && prof.avatar) || '', vip: !!(prof && prof.vip), probe: probe ? 1 : 0 };
}

async function logout(store, opts) {
  const env = envOf(opts);
  try { store.set(KEY_AUTH, ''); } catch (e) {}
  return { loggedIn: false };
}

function enabledOf(store) {
  let v = '1';
  try { v = store.get(KEY_ENABLED, '1'); } catch (e) { v = '1'; }
  return !(v === '0' || v === 0 || v === false || v === 'false' || v === 'off');
}

function status(store, opts) {
  const env = envOf(opts);
  const creds = readCreds(store, env);
  return {
    enabled: enabledOf(store),
    loggedIn: !!creds,
    uid: creds ? creds.uid : '',
    nickname: creds ? creds.nickname : '',
    avatar: creds ? creds.avatar : '',
    vip: !!(creds && creds.vip),
    qualities: QUALITIES.slice(),
    captcha: XC.loginConfig()
  };
}

/* ── 听时（免费收听额度）：查询与手动领取 ──
 * 参考 XMPlus lib/api/xmly_rewards.dart 与 xmly_client.dart 的 _activity/config：
 *   - 查询：POST mobile /lite-mobile/audi/func/v1/config，参数 deviceId/timestamp + 活动签名；
 *     响应 data.newDevice 与 data.availableListenDuration 为 AES-128-ECB(DURATION_KEY) 密文，
 *     明文形如 "value|时间戳(ms)"，时间戳偏差需小于 180 秒；
 *   - 领取：POST welfare /lite-earn/ting/welfare/rewardDuration/ts-<ts>，body 含
 *     requestId/uid/ts/signature/ticket；data.success 必须为 true；写请求失败不自动重放。 */
function quotaField(data, field, env) {
  let plain;
  try {
    if (!data || typeof data[field] !== 'string' || !data[field]) throw new Error('missing');
    plain = XC.decrypt(data[field], XC.DURATION_KEY);
  } catch (e) {
    throw makeErr('invalid_quota', '听时信息缺失或已过期', 502);
  }
  const idx = plain.lastIndexOf('|');
  const stamp = idx >= 0 ? Number(plain.slice(idx + 1)) : NaN;
  if (idx < 0 || !Number.isFinite(stamp) || Math.abs(env.now() - stamp) >= 180000) {
    throw makeErr('invalid_quota', '听时信息缺失或已过期', 502);
  }
  return plain.slice(0, idx);
}

async function quota(store, opts) {
  const env = envOf(opts);
  const creds = readCreds(store, env);
  if (!creds) throw makeErr('login_required', '请先登录喜马拉雅', 401);
  const res = await request(store, 'POST', 'mobile', '/lite-mobile/audi/func/v1/config', {
    account: true, data: {}
  }, opts);
  const data = res && res.data && typeof res.data === 'object' ? res.data : {};
  const devText = quotaField(data, 'newDevice', env);
  if (devText !== 'true' && devText !== 'false') throw makeErr('invalid_quota', '设备授权信息无效', 502);
  const newDevice = devText === 'true';
  const hasDur = Object.prototype.hasOwnProperty.call(data, 'availableListenDuration');
  let remaining = 0;
  if (!(newDevice && !hasDur)) {
    const txt = quotaField(data, 'availableListenDuration', env);
    if (!/^[0-9]{1,15}$/.test(txt)) throw makeErr('invalid_quota', '听时余额无效', 502);
    remaining = Number(txt);
    if (!Number.isSafeInteger(remaining) || remaining < 0) throw makeErr('invalid_quota', '听时余额无效', 502);
  }
  return { remainingSeconds: remaining, newDevice: newDevice, checkedAt: env.now() };
}

async function doClaim(store, opts) {
  const env = envOf(opts);
  const creds = readCreds(store, env);
  if (!creds) throw makeErr('login_required', '请先登录喜马拉雅', 401);
  const c = XC.tokenOf(creds);
  if (!/^[1-9][0-9]*$/.test(c.uid)) throw makeErr('auth_required', '登录态缺少有效账号标识', 401);
  const uidNum = Number(c.uid);
  if (!Number.isSafeInteger(uidNum)) throw makeErr('auth_required', '登录态缺少有效账号标识', 401);
  const requestId = XC.uuidV4();
  const ts = Math.floor(Number(env.now()));
  if (!Number.isFinite(ts) || ts <= 0) throw makeErr('invalid_time', '无法生成领取时间戳', 500);
  const payload = {
    requestId: requestId,
    uid: uidNum,
    ts: ts,
    signature: XC.rewardSignature(requestId, c.uid, ts),
    ticket: XC.freshTicket(creds, { attributes: 'b=lite&s=lite_time_reward&u=' + c.uid, nowMs: ts })
  };
  let res;
  try {
    res = await request(store, 'POST', 'welfare', '/lite-earn/ting/welfare/rewardDuration/ts-' + ts, {
      data: payload, account: true
    }, opts);
  } catch (e) {
    if (e && e.code === 'uncertain') {
      throw makeErr('uncertain', '请求结果未知，请先在喜马拉雅 App 核对，不要重复领取', 504);
    }
    throw e;
  }
  const data = res && res.data;
  if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.success !== 'boolean') {
    throw makeErr('invalid_response', '福利响应缺少明确结果', 502);
  }
  if (data.success !== true) throw makeErr('reward_rejected', '领取未成功，请在喜马拉雅 App 检查', 400);
  const q = await quota(store, opts);
  return { ok: true, quota: q };
}

/* 领取串行化（并发点击不会重复发 POST）；失败不自动重放 */
function claim(store, opts) {
  const run = claimChain.catch(function () {}).then(function () { return doClaim(store, opts); });
  claimChain = run.then(function () {}, function () {});
  return run;
}

/* ── 归一化 ── */
function text(v) {
  if (v == null) return '';
  if (typeof v === 'object') return '';
  return String(v);
}
function toInt(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.trunc(v) : 0;
  const n = parseInt(String(v == null ? '' : v), 10);
  return Number.isFinite(n) ? n : 0;
}
function nonNeg(v) {
  const n = toInt(v);
  return n > 0 ? n : 0;
}
function posId(v) {
  const s = String(v == null ? '' : v).trim().replace(/^xmly:/, '');
  return /^[1-9][0-9]{0,18}$/.test(s) ? s : '';
}
function requireId(v, label) {
  const s = posId(v);
  if (!s) throw makeErr('invalid_id', (label || '喜马拉雅') + ' ID 必须是正整数', 400);
  return s;
}
function coverOf(row) {
  if (!row || typeof row !== 'object') return '';
  const keys = ['coverLarge', 'coverMiddle', 'coverSmall', 'cover_path', 'album_cover_path', 'cover_url',
    'albumCoverPath', 'albumImage', 'albumCover', 'cover', 'avatarPath', 'avatar_url', 'smallPic', 'avatarUrl',
    'avatar', 'headUrl', 'smallHeader', 'smallLogo', 'mobileMiddleLogo', 'mobileSmallLogo', 'mobileLargeLogo'];
  for (let i = 0; i < keys.length; i++) {
    const v = row[keys[i]];
    if (typeof v !== 'string' || !v || v.length > 16384 || /[\x00-\x20]/.test(v)) continue;
    let s = v.startsWith('//') ? 'https:' + v : v;
    if (s.startsWith('storages/') || /^group\d+\//.test(s)) s = 'https://imagev2.xmcdn.com/' + s;
    try {
      const u = new URL(s);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
      if (!u.hostname) continue;
      if (u.protocol === 'http:' && /(^|\.)xmcdn\.com$/i.test(u.hostname)) u.protocol = 'https:';
      return u.toString();
    } catch (e) {}
  }
  return '';
}
function flag(v) { return v === true || v === 1 || v === '1' || v === 'true'; }

function albumOf(row) {
  const r = row && typeof row === 'object' ? row : {};
  const id = posId(r.albumId != null ? r.albumId : r.id);
  const scoreRaw = r.score != null ? r.score : r.albumScore;
  const score = scoreRaw != null && Number.isFinite(Number(scoreRaw)) ? Math.max(0, Math.min(10, Number(scoreRaw))) : 0;
  return {
    id: id,
    title: text(r.title != null ? r.title : (r.albumTitle != null ? r.albumTitle : r.name)),
    artist: text(r.nickname || r.albumUserNickName || r.anchorName || r.artist),
    intro: text(r.intro || r.albumIntro || r.description || r.detail),
    cover: coverOf(r),
    total: nonNeg(r.tracks != null ? r.tracks : (r.totalCount != null ? r.totalCount : (r.albumTrackCount != null ? r.albumTrackCount : r.trackCount))),
    playCount: nonNeg(r.playCount != null ? r.playCount : (r.albumPlayCount != null ? r.albumPlayCount : (r.playTimes != null ? r.playTimes : r.play))),
    subscribeCount: nonNeg(r.subscribeCount),
    score: score,
    isPaid: flag(r.isPaid != null ? r.isPaid : r.is_paid),
    finished: r.isFinished === 2 || r.isFinished === true || r.finished === true,
    uid: posId(r.uid),
    categoryId: nonNeg(r.categoryId)
  };
}

function trackOf(row, opts) {
  const r = row && typeof row === 'object' ? row : {};
  const o = opts || {};
  const album = o.album || null;
  const id = posId(r.trackId != null ? r.trackId : (r.id != null ? r.id : r.resourceId));
  const albumId = posId(r.albumId != null ? r.albumId : (r.album_id != null ? r.album_id : (album ? album.id : '')));
  const artist = text(r.nickname || r.anchorName || r.albumUserNickName || (album ? album.artist : ''));
  const duration = Math.max(0, toInt(r.duration));
  const order = o.position != null ? o.position
    : (r.orderNo != null ? r.orderNo : (r.orderNum != null ? r.orderNum : (r.sequence != null ? r.sequence : (r.episode != null ? r.episode : r.order_no))));
  return {
    id: id,
    trackId: id,
    albumId: albumId,
    albumTitle: text(r.albumTitle != null ? r.albumTitle : (r.album_title != null ? r.album_title : (album ? album.title : ''))),
    title: text(r.title != null ? r.title : r.name),
    artist: artist,
    duration: duration,
    cover: coverOf(r) || (album ? album.cover : ''),
    orderNo: nonNeg(order),
    isPaid: flag(r.isPaid != null ? r.isPaid : r.is_paid),
    playCount: nonNeg(r.playtimes != null ? r.playtimes : (r.playCount != null ? r.playCount : (r.play != null ? r.play : r.count_play))),
    createdAt: nonNeg(r.createdAt != null ? r.createdAt : r.created_at),
    hasAudio: !!(r.playUrl64 || r.playUrl32 || r.playUrlList)
  };
}

/* homePage 响应可能把用户资料放在 data / userInfo / user / profile 等嵌套层，统一摊平读取 */
function profSources(payload) {
  const out = [];
  const p = payload && typeof payload === 'object' ? payload : {};
  function push(o) {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return;
    if (out.indexOf(o) < 0) out.push(o);
  }
  push(p);
  push(p.data);
  push(p.userInfo);
  push(p.user);
  push(p.profile);
  push(p.account);
  if (p.data && typeof p.data === 'object') {
    push(p.data.userInfo);
    push(p.data.user);
    push(p.data.profile);
    push(p.data.account);
    push(p.data.anchor);
  }
  return out;
}
function profOf(payload) {
  const srcs = profSources(payload);
  function pick(keys) {
    for (let i = 0; i < keys.length; i++) {
      for (let j = 0; j < srcs.length; j++) {
        const v = srcs[j][keys[i]];
        if (v != null && v !== '' && typeof v !== 'object') return v;
      }
    }
    return '';
  }
  let avatar = '';
  for (let i = 0; i < srcs.length; i++) {
    avatar = coverOf(srcs[i]);
    if (avatar) break;
  }
  const vipType = pick(['vipType', 'vip_type']);
  const isVip = pick(['isVip', 'vip', 'is_vip', 'vipStatus']);
  return {
    uid: text(pick(['uid', 'userId', 'user_id'])),
    nickname: text(pick(['nickname', 'nickName', 'nick_name', 'userName', 'username'])).trim(),
    avatar: avatar,
    vip: flag(isVip) || (vipType !== '' && String(vipType) !== '0'),
    intro: text(pick(['personalDescription', 'personDescribe', 'intro', 'description'])),
    fans: nonNeg(pick(['fansCount', 'fans_count', 'followers_counts', 'followerCount'])),
    albums: nonNeg(pick(['albumCount', 'album_count', 'album_counts']))
  };
}

function unwrapTrack(payload) {
  const p = payload || {};
  if (p.data && typeof p.data === 'object' && p.data.trackInfo && typeof p.data.trackInfo === 'object') return p.data.trackInfo;
  if (p.data && typeof p.data === 'object' && p.data.trackId != null) return p.data;
  if (p.trackInfo && typeof p.trackInfo === 'object') return p.trackInfo;
  return p;
}

/* ── 内容门面 ── */
function sectionOf(rows, title, isRanking) {
  const albums = [];
  const stats = {};
  const seen = {};
  (Array.isArray(rows) ? rows : []).forEach(function (raw) {
    if (!raw || typeof raw !== 'object') return;
    const a = albumOf(raw);
    if (!a.id || seen[a.id]) return;
    seen[a.id] = 1;
    a.isRanking = !!isRanking;
    albums.push(a);
    stats[a.id] = {
      playCount: a.playCount,
      score: a.score,
      subscribeCount: a.subscribeCount,
      finished: a.finished
    };
  });
  return { title: title || '推荐专辑', isRanking: !!isRanking, albums: albums, stats: stats };
}

function homeParam(v) {
  if (v == null || v === '') return 0;
  const s = String(v).trim();
  if (!/^[0-9]{1,10}$/.test(s)) return -1;
  const n = Number(s);
  return (n > 0 && n <= 2147483647) ? n : -1;
}

/* 首页频道模块解析：与 XMPlus XmlyExperience.home 支持同样的四类 moduleCode */
function parseHomeModules(mods) {
  const tabs = [];
  const sections = [];
  for (let i = 0; i < mods.length; i++) {
    const m = mods[i];
    if (!m || typeof m !== 'object') continue;
    if (m.moduleCode === 'pageTab' && Array.isArray(m.list)) {
      m.list.forEach(function (t) {
        const id = nonNeg(t && t.tabId);
        const title = text(t && t.title).trim();
        if (id > 0 && title && !tabs.some(function (x) { return x.id === id; })) tabs.push({ id: id, title: title });
      });
    } else if (m.moduleCode === 'rankingLists' && Array.isArray(m.list)) {
      m.list.forEach(function (rk) {
        if (!rk || rk.isDefault !== true) return;
        const sec = sectionOf(rk.list, text(rk.rankingListName) || '排行榜', true);
        if (sec.albums.length) sections.push(sec);
      });
    } else if (m.moduleCode === 'feedStream' && Array.isArray(m.list)) {
      const rows = [];
      m.list.forEach(function (it) {
        if (it && it.itemType === 'ALBUM' && it.item && typeof it.item === 'object') rows.push(it.item);
      });
      const sec = sectionOf(rows, text(m.title) || '推荐专辑', false);
      if (sec.albums.length) sections.push(sec);
    } else if (m.moduleCode === 'contentPool' && Array.isArray(m.list)) {
      const sec = sectionOf(m.list, text(m.title) || '推荐专辑', false);
      if (sec.albums.length) sections.push(sec);
    }
  }
  return { tabs: tabs, sections: sections };
}

async function home(store, opts) {
  const o = opts || {};
  const env = envOf(o);
  const reqPage = homeParam(o.pageId);
  const reqTab = homeParam(o.tabId);
  if (reqPage < 0 || reqTab < 0) throw makeErr('invalid_page', '频道无效', 400);
  /* 频道列表与模块内容分开缓存：频道列表所有 pageId 共用；模块按 pageId:tabId 隔离 */
  const channels = await cached(env, 'home', 'channels:v1', TTL.home, !!o.skipCache, async function () {
    const ts = env.now();
    const subs = await request(store, 'GET', 'mobile', '/lite-mobile/index/v1/subPages/' + ts,
      { query: { latestTheaterViewTimestamp: 0, theaterDefaultMark: 0 }, account: 'auto' }, o);
    const subList = Array.isArray(subs.data && subs.data.subPages) ? subs.data.subPages : [];
    return subList.map(function (s) {
      return { pageId: nonNeg(s && s.pageId), title: text(s && s.title).trim(), categoryId: nonNeg(s && s.categoryId) };
    }).filter(function (c) { return c.pageId > 0; });
  });
  const pageId = reqPage || (channels.length ? channels[0].pageId : 0);
  if (!pageId) throw makeErr('invalid_response', '推荐内容暂时不可用', 502);
  const fetchMods = async function (pid, tid) {
    const ts = env.now();
    const query = { pageId: pid };
    if (tid) query.tabId = tid;
    const res = await request(store, 'GET', 'mobile', '/lite-mobile/index/v1/modules/' + ts,
      { query: query, account: 'auto' }, o);
    const data = res.data || {};
    const mods = (data.modules && Array.isArray(data.modules.list)) ? data.modules.list : [];
    return parseHomeModules(mods);
  };
  const page = await cached(env, 'home', 'modules:v1:' + pageId + ':' + (reqTab || 0), TTL.home, !!o.skipCache, async function () {
    let r = await fetchMods(pageId, reqTab);
    let tabs = r.tabs;
    let tabId = reqTab;
    /* 与 XMPlus 一致：频道页有 pageTab 时默认选中第一个 tab 再取内容 */
    if (!tabId && tabs.length) {
      tabId = tabs[0].id;
      const second = await fetchMods(pageId, tabId);
      if (second.tabs.length) tabs = second.tabs;
      r = second;
    } else if (tabId && !tabs.length) {
      /* 带 tabId 的响应没回 pageTab 时补取一次页签列表，避免二级页签消失 */
      const base = await fetchMods(pageId, 0);
      tabs = base.tabs;
    }
    return { pageId: pageId, tabId: tabId || 0, tabs: tabs, sections: r.sections };
  });
  return { channels: channels, pageId: page.pageId, tabId: page.tabId, tabs: page.tabs, sections: page.sections };
}

/* PC 端分类封面（aod.cos.tx.xmcdn.com 等）带防盗链，统一改为 imagev2.xmcdn.com + 路径 */
function pcCoverOf(pathVal) {
  const s = text(pathVal).trim();
  if (!s || s.length > 16384 || /[\x00-\x20]/.test(s)) return '';
  if (s.startsWith('//')) return pcCoverOf('https:' + s);
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      if (/^([a-z0-9-]+\.)*xmcdn\.com$/i.test(u.hostname)) return 'https://imagev2.xmcdn.com' + u.pathname;
      return '';
    } catch (e) { return ''; }
  }
  return 'https://imagev2.xmcdn.com/' + s.replace(/^\/+/, '');
}

/* 分类：一级分组 → 子分类（与 XMPlus XmlyDiscovery 的 categoryGroups/categoryChannels 同源） */
async function categories(store, opts) {
  const o = opts || {};
  const env = envOf(o);
  return cached(env, 'categories', 'pc:v2', TTL.category, !!o.skipCache, async function () {
    const res = await request(store, 'GET', 'pc', '/simple-revision-for-pc/metadata/v2/group/all', {
      query: { includeChannels: true },
      account: false
    }, o);
    const raw = (res.data && Array.isArray(res.data.groups)) ? res.data.groups : [];
    const groups = [];
    const seenGroup = {};
    raw.forEach(function (g) {
      if (!g || typeof g !== 'object') return;
      const id = nonNeg(g.id);
      const title = text(g.name != null ? g.name : g.title).trim();
      if (!id || !title || seenGroup[id]) return;
      seenGroup[id] = 1;
      const channels = [];
      /* 子分类只在分组内去重：同一个 relationMetadataValueId 会合法出现在多个分组
         （如 红楼梦 同时属于 国学 与 人文），跨分组去重会误删真实子分类 */
      const seenChannel = {};
      (Array.isArray(g.channels) ? g.channels : []).forEach(function (c) {
        if (!c || typeof c !== 'object') return;
        const channelId = nonNeg(c.channelId);
        const metaId = nonNeg(c.relationMetadataValueId);
        const name = text(c.channelName != null ? c.channelName : c.name).trim();
        if (!channelId || !metaId || !name || seenChannel[metaId]) return;
        seenChannel[metaId] = 1;
        channels.push({ id: channelId, metaId: metaId, title: name, cover: pcCoverOf(c.coverPath) });
      });
      groups.push({ id: id, title: title, position: toInt(g.position), channels: channels });
    });
    if (!groups.length) throw makeErr('invalid_response', '分类暂时不可用，请稍后重试', 502);
    groups.sort(function (a, b) {
      if (a.position !== b.position) return a.position - b.position;
      return a.id - b.id;
    });
    return groups.map(function (g) { return { id: g.id, title: g.title, channels: g.channels }; });
  });
}

/* 分类专辑：精选（只传 groupId）或子分类（只传 metadataValueId，不能同时带 groupId，否则服务端忽略过滤） */
async function catalogue(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  const p = params || {};
  /* 空串/0 视为未传：HTTP ?groupId=&categoryId=9 时 qp('groupId') 返回 ''，不能挡住 categoryId 回退 */
  const groupId = nonNeg(p.groupId) || nonNeg(p.categoryId);
  const metaId = nonNeg(p.metaId) || nonNeg(p.metadataValueId);
  const sort = p.sort == null || p.sort === '' ? 1 : toInt(p.sort);
  if ([1, 2, 3].indexOf(sort) < 0) throw makeErr('invalid_sort', '排序方式无效', 400);
  const page = p.page == null || p.page === '' ? 1 : toInt(p.page);
  let pageSize = p.pageSize == null || p.pageSize === '' ? 20 : toInt(p.pageSize);
  if (page < 1 || page > MAX_PAGE) throw makeErr('invalid_page', '页码无效', 400);
  if (pageSize < 1 || pageSize > 60) pageSize = Math.min(60, Math.max(1, pageSize || 20));
  if (!groupId && !metaId) throw makeErr('invalid_id', '分类 ID 必须是正整数', 400);
  const key = [metaId ? 'm' : 'g', metaId || groupId, sort, page, pageSize].join(':');
  return cached(env, 'catalogue', key, 5 * 60 * 1000, !!o.skipCache, async function () {
    const query = { pageNum: page, pageSize: pageSize, sort: sort };
    if (metaId) query.metadataValueId = metaId;
    else query.groupId = groupId;
    const res = await request(store, 'GET', 'pc', '/simple-revision-for-pc/metadata/v2/channel/albums', {
      query: query,
      account: false
    }, o);
    const data = res.data || {};
    const rows = Array.isArray(data.albums) ? data.albums : [];
    const total = nonNeg(data.total);
    const albums = [];
    const seen = {};
    rows.forEach(function (r) {
      if (!r || r.isDeleted === true) return;
      const a = albumOf(r);
      if (!a.id || seen[a.id]) return;
      seen[a.id] = 1;
      a.finished = r.isFinished === 2 || r.isFinished === true;
      albums.push(a);
    });
    const size = Math.max(1, nonNeg(data.pageSize) || pageSize);
    return { page: page, pageSize: pageSize, total: total, hasMore: total > 0 && page * size < total, albums: albums };
  });
}

/* 榜单：PC v4 两级分类。rankTabs?sceneId=1 给一级分类及其各自子分类（tabWraps，含 rankingId），
   element?rankingId= 按子分类拉榜单（title/subtitle/albums）。两个接口都匿名可用，无需 xm-sign。 */
async function rankTabs(store, o) {
  const env = envOf(o);
  return cached(env, 'rankTabs', 'pc:v1', TTL.category, !!(o && o.skipCache), async function () {
    const res = await request(store, 'GET', 'pc', '/simple-revision-for-pc/rank/v4/rankTabs', {
      query: { sceneId: 1 },
      account: false
    }, o);
    const raw = (res.data && Array.isArray(res.data.tabLists)) ? res.data.tabLists : [];
    const cats = [];
    const seenCat = {};
    raw.forEach(function (c) {
      if (!c || typeof c !== 'object') return;
      const id = nonNeg(c.id);
      const title = text(c.name || c.title).trim();
      if (!id || !title || seenCat[id]) return;
      seenCat[id] = 1;
      const tabs = [];
      const seenRank = {};
      (Array.isArray(c.tabWraps) ? c.tabWraps : []).forEach(function (t) {
        if (!t || typeof t !== 'object') return;
        const tabId = nonNeg(t.id != null ? t.id : t.tabId);
        const rankingId = nonNeg(t.rankingId);
        const name = text(t.name || t.title).trim();
        if (!tabId || !rankingId || !name || seenRank[rankingId]) return;
        seenRank[rankingId] = 1;
        tabs.push({ id: tabId, title: name, rankingId: rankingId, position: toInt(t.position) });
      });
      tabs.sort(function (a, b) {
        if (a.position !== b.position) return a.position - b.position;
        return a.rankingId - b.rankingId;
      });
      if (tabs.length) cats.push({ id: id, title: title, position: toInt(c.position), tabs: tabs });
    });
    if (!cats.length) throw makeErr('invalid_response', '榜单暂时不可用，请稍后重试', 502);
    cats.sort(function (a, b) {
      if (a.position !== b.position) return a.position - b.position;
      return a.id - b.id;
    });
    return cats.map(function (c) {
      return { id: c.id, title: c.title, tabs: c.tabs.map(function (t) { return { id: t.id, title: t.title, rankingId: t.rankingId }; }) };
    });
  });
}

async function ranking(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  const p = params || {};
  const reqCat = nonNeg(p.categoryId);
  const reqRanking = nonNeg(p.rankingId);
  const cats = await rankTabs(store, o);
  let cat = null;
  if (reqCat) {
    for (let i = 0; i < cats.length; i++) { if (cats[i].id === reqCat) { cat = cats[i]; break; } }
    if (!cat) throw makeErr('invalid_ranking_category', '该榜单分类暂不可用', 404);
  } else {
    /* 未指定一级分类：取排序后的第一个（线上为「全站」），不再写死分类 id */
    cat = cats[0];
  }
  let tab = null;
  if (reqRanking) {
    const owners = [];
    cats.forEach(function (c) {
      c.tabs.forEach(function (t) { if (t.rankingId === reqRanking) owners.push({ cat: c, tab: t }); });
    });
    if (!owners.length) throw makeErr('invalid_ranking_id', '该榜单暂不可用', 404);
    if (reqCat) {
      for (let i = 0; i < owners.length; i++) { if (owners[i].cat.id === reqCat) { tab = owners[i].tab; break; } }
      if (!tab) throw makeErr('invalid_ranking_id', '该榜单暂不可用', 404);
    } else {
      cat = owners[0].cat; tab = owners[0].tab;
    }
  } else {
    tab = cat.tabs[0] || null;
    if (!tab) throw makeErr('invalid_response', '榜单暂时不可用，请稍后重试', 502);
  }
  const rankingId = tab.rankingId;
  const catId = cat.id;
  /* 只缓存 element 解析结果：全部分类树由 rankTabs 单独缓存，避免每次榜单响应重复携带 19×N 个子分类 */
  const body = await cached(env, 'ranking', 'pc:v3:' + rankingId, TTL.rank, !!o.skipCache, async function () {
    const res = await request(store, 'GET', 'pc', '/simple-revision-for-pc/rank/v4/element', {
      query: { rankingId: rankingId },
      account: false
    }, o);
    const data = res.data || {};
    const rankRows = Array.isArray(data.rankList) ? data.rankList : [];
    let rank = null;
    for (let i = 0; i < rankRows.length; i++) {
      const row = rankRows[i];
      if (row && (!toInt(row.rankId) || toInt(row.rankId) === rankingId)) { rank = row; break; }
    }
    /* 部分榜单（如播客下的热播榜/新锐榜）上游会返回空 rankList，按空榜单处理而不是报错 */
    if (!rank) rank = {};
    const title = text(rank.title).trim() || tab.title || '热播榜';
    const subtitle = text(rank.subtitle).trim();
    const rows = Array.isArray(rank.albums) ? rank.albums : [];
    const albums = [];
    const seen = {};
    rows.forEach(function (r) {
      if (!r || typeof r !== 'object') return;
      const a = albumOf({
        albumId: r.id, albumTitle: r.albumTitle, anchorName: r.anchorName, description: r.description,
        trackCount: r.trackCount, cover: r.cover, isPaid: r.isPaid, playCount: r.playCount,
        albumScore: r.albumScore, categoryId: r.categoryId
      });
      if (!a.id || seen[a.id]) return;
      seen[a.id] = 1;
      const tag = text(r.tagStr).trim();
      a.isRanking = true;
      a.finished = r.isFinished === 2 || r.isFinished === true || tag === '完结';
      a.tag = tag;
      if (r.salePoint) a.salePoint = text(r.salePoint).trim();
      albums.push(a);
    });
    return { title: title, subtitle: subtitle, albums: albums };
  });
  return {
    categoryId: catId,
    rankingId: rankingId,
    title: body.title,
    subtitle: body.subtitle,
    categories: cats,
    albums: body.albums
  };
}

async function search(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  const p = params || {};
  const q = String(p.q == null ? '' : p.q).trim();
  if (!q || q.length > 200) throw makeErr('invalid_search', '请输入 1..200 字的关键词', 400);
  let kind = String(p.kind || p.type || 'all').toLowerCase();
  if (['all', 'album', 'track', 'user'].indexOf(kind) < 0) kind = 'all';
  const page = p.page == null || p.page === '' ? 1 : toInt(p.page);
  let pageSize = p.pageSize == null || p.pageSize === '' ? 20 : toInt(p.pageSize);
  if (page < 1 || page > MAX_PAGE) throw makeErr('invalid_page', '页码无效', 400);
  if (pageSize < 1 || pageSize > 50) pageSize = 20;
  const key = ['v2', kind, page, pageSize, q].join(':');
  return cached(env, 'search', key, TTL.search, !!o.skipCache, async function () {
    const res = await request(store, 'GET', 'search', '/revision/search', {
      query: {
        kw: q, core: kind, page: page, rows: pageSize,
        device: 'iPhone', condition: 'relation', spellchecker: 'true'
      },
      account: false
    }, o);
    const result = (res.data && res.data.result) || {};
    const albums = [];
    const tracks = [];
    const anchors = [];
    const totals = { album: 0, track: 0, user: 0 };

    function searchSectionOf(result, section) {
      /* 单类型搜索（core=album|track|user）的 docs 在顶层 response；core=all 在 result[section] 下 */
      if (kind !== 'all' && result.response && typeof result.response === 'object') return result.response;
      const sec = result[section] && typeof result[section] === 'object' ? result[section] : {};
      return sec.response && typeof sec.response === 'object' ? sec.response : sec;
    }

    function parseSection(section, dataObj) {
      const docs = (dataObj && Array.isArray(dataObj.docs)) ? dataObj.docs : [];
      totals[section] = nonNeg(dataObj && dataObj.numFound);
      docs.forEach(function (doc) {
        if (!doc || typeof doc !== 'object') return;
        if (section === 'album') {
          const a = albumOf(doc);
          if (a.id) albums.push(a);
        } else if (section === 'track') {
          const t = trackOf(doc);
          if (t.id) tracks.push(t);
        } else if (section === 'user') {
          const uid = posId(doc.uid != null ? doc.uid : doc.id);
          if (!uid) return;
          anchors.push({
            uid: uid,
            nickname: text(doc.nickname),
            avatar: coverOf({ smallPic: doc.smallPic, avatarPath: doc.avatarPath, cover: doc.cover }),
            tracksCount: nonNeg(doc.tracks_counts != null ? doc.tracks_counts : doc.tracksCount),
            followersCount: nonNeg(doc.followers_counts != null ? doc.followers_counts : doc.followersCount),
            albumsCount: nonNeg(doc.album_counts != null ? doc.album_counts : doc.albumCount),
            description: text(doc.description != null ? doc.description : doc.personDescribe),
            verified: doc.isVerified === true
          });
        }
      });
    }

    if (kind === 'all') {
      ['album', 'track', 'user'].forEach(function (section) {
        parseSection(section, searchSectionOf(result, section));
      });
    } else {
      parseSection(kind, searchSectionOf(result, kind));
    }
    return {
      kind: kind, page: page, pageSize: pageSize,
      total: totals.album + totals.track + totals.user,
      totals: totals, albums: albums, tracks: tracks, anchors: anchors
    };
  });
}

async function hotwords(store, opts) {
  const o = opts || {};
  const env = envOf(o);
  return cached(env, 'hotwords', 'v2', TTL.search, !!o.skipCache, async function () {
    const res = await request(store, 'GET', 'hotWords', '/hotWordBillboard/list/2.0', {
      query: { categoryId: -1, size: 20 }, account: false
    }, o);
    const rows = Array.isArray(res.hotWordResultList) ? res.hotWordResultList : [];
    const out = [];
    rows.forEach(function (r) {
      if (!r || typeof r !== 'object') return;
      const word = text(r.word).trim();
      if (!word) return;
      const display = text(r.display_word != null ? r.display_word : r.displayWord).trim();
      out.push({ word: word, displayWord: display || word });
    });
    return out;
  });
}

async function album(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  const albumId = requireId(params && params.albumId, '专辑');
  return cached(env, 'album', albumId, TTL.album, !!o.skipCache, async function () {
    const info = await albumInfo(store, albumId, env, o);
    let richIntro = '';
    let anchor = null;
    try {
      const det = await request(store, 'GET', 'mobile', '/fmobile-album/album/rec/detail/ts-' + env.now(), {
        query: { albumId: albumId, supportWebp: 'true' }, account: 'auto'
      }, o);
      const data = det.data || {};
      const intro = (data.detail && typeof data.detail === 'object') ? data.detail : {};
      const base = (data.album && typeof data.album === 'object') ? data.album : {};
      richIntro = text(intro.introRich || base.introRich || intro.richIntro);
      /* 详情接口把主播放在 data.user（旧版/部分专辑才给 data.anchor）；头像也可能只在 album.avatarPath。
         两个都没有时兜底用 album 上的 uid / nickname / avatarPath 拼一个，播放页/专辑页主播行才有名字和头像 */
      const an = (data.anchor && typeof data.anchor === 'object') ? data.anchor
        : ((data.user && typeof data.user === 'object') ? data.user : null);
      if (an) {
        const anUid = posId(an.uid);
        anchor = {
        uid: anUid || posId(base.uid),
        nickname: text(an.nickname || an.name || base.nickname),
        avatar: coverOf(an) || coverOf(base),
        intro: text(an.personalDescription || an.personDescribe || an.intro),
        bio: text(an.ptitle || an.personDescribe || an.personalSignature || an.personalDescription || an.intro),
        verified: flag(an.isVerified),
        followers: nonNeg(an.followers)
        };
      } else if (base.uid || base.avatarPath || base.nickname) anchor = { uid: posId(base.uid), nickname: text(base.nickname), avatar: coverOf(base), intro: '', bio: '', verified: false, followers: 0 };
      if (!info.cover) info.cover = coverOf(base);
      if (!info.artist) info.artist = text(base.nickname);
      /* info 接口（/mobile/v1/album/info）字段比 rec/detail 少：订阅数、播放量、标签、连载状态、简介富文本以 rec/detail 补 */
      if (!info.subscribeCount) info.subscribeCount = nonNeg(base.subscribeCount != null ? base.subscribeCount : base.subPlayCount);
      if (!info.playCount) info.playCount = nonNeg(base.playTimes != null ? base.playTimes : base.playCount);
      if (!info.total) info.total = nonNeg(base.tracks != null ? base.tracks : (base.totalCount != null ? base.totalCount : base.trackCount));
      if (!info.finished && (base.isFinished === 2 || base.isFinished === true || base.finished === true)) info.finished = true;
      if (base.isPaid != null && !info.isPaid) info.isPaid = flag(base.isPaid);
      const baseTags = Array.isArray(base.tags) ? base.tags : (typeof base.tags === 'string' ? base.tags.split(/[,，;；]+/) : []);
      const tagList = baseTags.map(text).map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 8);
      if ((!info.tags || !info.tags.length) && tagList.length) info.tags = tagList;
    } catch (e) { /* 详情失败不影响基础信息 */ }
    info.richIntro = richIntro;
    info.anchor = anchor;
    return info;
  });
}

async function albumInfo(store, albumId, env, opts) {
  const res = await request(store, 'GET', 'mobile', '/mobile/v1/album/info', {
    query: { albumId: albumId, device: 'android' }, account: 'auto'
  }, opts);
  const data = (res.data && typeof res.data === 'object') ? res.data : res;
  const a = albumOf({
    albumId: data.albumId != null ? data.albumId : albumId,
    title: data.title != null ? data.title : data.albumTitle,
    nickname: data.nickname != null ? data.nickname : data.anchorName,
    intro: data.intro != null ? data.intro : data.detail,
    coverLarge: data.coverLarge, coverMiddle: data.coverMiddle, coverSmall: data.coverSmall,
    tracks: data.tracks != null ? data.tracks : data.totalCount,
    playCount: data.playCount != null ? data.playCount : (data.albumPlayCount != null ? data.albumPlayCount : data.playTimes),
    subscribeCount: data.subscribeCount, isPaid: data.isPaid, isFinished: data.isFinished,
    uid: data.uid, categoryId: data.categoryId, score: data.score
  });
  if (!a.id) a.id = albumId;
  a.isRecordDesc = data.isRecordDesc === true;
  a.tags = Array.isArray(data.tags) ? data.tags.map(text).filter(Boolean).slice(0, 8) : [];
  a.updateAt = nonNeg(data.updatedAt != null ? data.updatedAt : data.updateAt);
  a.createdAt = nonNeg(data.createdAt);
  return a;
}

async function albumTracks(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  const p = params || {};
  const albumId = requireId(p.albumId, '专辑');
  const page = p.page == null || p.page === '' ? 1 : toInt(p.page);
  let pageSize = p.pageSize == null || p.pageSize === '' ? 50 : toInt(p.pageSize);
  if (page < 1 || page > MAX_PAGE) throw makeErr('invalid_page', '页码无效', 400);
  if (pageSize < 1 || pageSize > ALBUM_PAGE_MAX) pageSize = Math.min(ALBUM_PAGE_MAX, Math.max(1, pageSize || 50));
  const asc = p.asc == null ? true : (p.asc !== false && p.asc !== 'false' && p.asc !== '0' && p.asc !== 0);
  const key = [albumId, page, pageSize, asc ? 1 : 0].join(':');
  return cached(env, 'albumTracks', key, TTL.album, !!o.skipCache, async function () {
    let info = null;
    try { info = await albumInfo(store, albumId, env, o); } catch (e) { info = null; }
    const defaultDesc = !!(info && info.isRecordDesc);
    const res = await request(store, 'GET', 'mobile', '/mobile/v1/album/track/v2', {
      query: {
        albumId: albumId, pageId: page, pageSize: pageSize,
        isAsc: String(asc !== defaultDesc), device: 'android'
      },
      account: 'auto'
    }, o);
    const data = (res.data && typeof res.data === 'object') ? res.data : res;
    const rows = Array.isArray(data.list) ? data.list : (Array.isArray(data.tracks) ? data.tracks : []);
    const total = nonNeg(data.totalCount != null ? data.totalCount : data.total);
    const albumRef = info ? { id: info.id, title: info.title, artist: info.artist, cover: info.cover } : { id: albumId, title: '', artist: '', cover: '' };
    const tracks = [];
    const seen = {};
    rows.forEach(function (row, idx) {
      if (!row || typeof row !== 'object') return;
      const offset = (page - 1) * pageSize + idx;
      const position = asc ? offset + 1 : Math.max(1, total - offset);
      const t = trackOf(row, { album: albumRef, position: position });
      if (!t.id || seen[t.id]) return;
      seen[t.id] = 1;
      tracks.push(t);
    });
    return {
      albumId: albumId, page: page, pageSize: pageSize, total: total,
      hasMore: page * pageSize < total, ascending: asc, tracks: tracks
    };
  });
}

async function track(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  const trackId = requireId(params && (params.trackId != null ? params.trackId : params.id), '声音');
  return cached(env, 'track', trackId, TTL.album, !!o.skipCache, async function () {
    const res = await request(store, 'GET', 'mobile', '/mobile/track/' + trackId, {
      query: { device: 'android' }, account: 'auto'
    }, o);
    const info = unwrapTrack(res);
    return trackOf(info);
  });
}

/* ── 播放地址（永不缓存）── */
function isCdnAllowed(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    const h = u.hostname.toLowerCase();
    return h === 'xmcdn.com' || h.endsWith('.xmcdn.com');
  } catch (e) { return false; }
}
function isValidMediaUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    if (u.username || u.password || u.hash) return '';
    if (u.port && u.port !== '80' && u.port !== '443') return '';
    if (String(rawUrl).length > 16384 || /[\x00-\x20]/.test(String(rawUrl))) return '';
    const h = u.hostname.toLowerCase();
    if (h === 'xmcdn.com' || h.endsWith('.xmcdn.com')) return u.toString();
    if (h === 'mobile.ximalaya.com' && !u.search &&
      /^\/mobile\/redirect\/free\/play\/[1-9][0-9]{0,18}(?:\/[01])?$/.test(u.pathname)) {
      u.protocol = 'https:';
      if (u.port && u.port !== '443') u.port = '';
      return u.toString();
    }
  } catch (e) {}
  return '';
}

function expiresOfUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const keys = ['expires', 'expire', 'expiration', 'deadline', 'e'];
    for (let i = 0; i < keys.length; i++) {
      const v = u.searchParams.get(keys[i]);
      if (!v) continue;
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) continue;
      let ms = n;
      if (n > 1e12) ms = n; else if (n > 1e9) ms = n * 1000; else continue;
      ms = Math.max(0, ms - 5000);
      return Math.round(ms);
    }
  } catch (e) {}
  return 0;
}

async function fetchTrackInfoForUrl(store, trackId, env, opts) {
  const creds = readCreds(store, env);
  let info = null;
  if (creds) {
    try {
      const res = await request(store, 'POST', 'mobile', '/fmobile-track/fmobile/track/v2/baseInfo', {
        data: { data: XC.encrypt({ device: 'android', trackId: trackId }, XC.PLAY_KEY) },
        signed: true, account: true
      }, opts);
      const enc = res && res.data;
      if (typeof enc === 'string' && enc) {
        const dec = XC.decrypt(enc, XC.PLAY_KEY);
        let parsed = JSON.parse(dec);
        if (typeof parsed === 'string') parsed = JSON.parse(parsed);
        if (parsed && parsed.trackInfo) {
          info = typeof parsed.trackInfo === 'string' ? JSON.parse(parsed.trackInfo) : parsed.trackInfo;
        } else {
          info = parsed;
        }
      }
    } catch (e) {
      if (e && e.code === 'rate_limited') throw e;
      info = null;
    }
  }
  if (!info || typeof info !== 'object') {
    const res = await request(store, 'GET', 'mobile', '/mobile/track/' + trackId, {
      query: { device: 'android' }, account: 'auto'
    }, opts);
    info = unwrapTrack(res);
  }
  return info;
}

function collectCandidates(info) {
  const out = {};
  if (info && typeof info === 'object') {
    if (typeof info.playUrl64 === 'string' && info.playUrl64) out.mp3_64 = info.playUrl64;
    if (typeof info.playUrl32 === 'string' && info.playUrl32) out.mp3_32 = info.playUrl32;
    let list = info.playUrlList;
    if (typeof list === 'string') { try { list = JSON.parse(list); } catch (e) { list = null; } }
    if (Array.isArray(list)) {
      list.forEach(function (item) {
        if (!item || typeof item !== 'object') return;
        const type = text(item.type).toLowerCase();
        if (QUALITIES.indexOf(type) < 0) return;
        let url = text(item.url).trim();
        if (!url) return;
        if (!/^https?:\/\//i.test(url)) {
          try { url = XC.decrypt(url, XC.PLAY_KEY).trim().replace(/^"|"$/g, ''); } catch (e) { return; }
        }
        if (!out[type]) out[type] = url;
      });
    }
  }
  const clean = {};
  Object.keys(out).forEach(function (q) {
    const u = isValidMediaUrl(out[q]);
    if (u) clean[q] = u;
  });
  return clean;
}

async function url(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  const p = params || {};
  const trackId = requireId(p.trackId != null ? p.trackId : p.id, '声音');
  const requested = String(p.quality || 'auto');
  if (requested !== 'auto' && QUALITIES.indexOf(requested) < 0) throw makeErr('invalid_quality', '音质设置无效', 400);
  const info = await fetchTrackInfoForUrl(store, trackId, env, o);
  const candidates = collectCandidates(info);
  const ladder = requested !== 'auto' && candidates[requested] ? [requested] : QUALITIES;
  let chosen = '';
  for (let i = 0; i < ladder.length; i++) { if (candidates[ladder[i]]) { chosen = ladder[i]; break; } }
  if (!chosen) {
    if (flag(info.isPaid != null ? info.isPaid : info.is_paid)) {
      throw makeErr('paid_content', '该内容为付费或 VIP 内容，暂不支持播放', 403);
    }
    throw makeErr('no_audio', '该声音暂无可用音频', 404);
  }
  const media = candidates[chosen];
  return {
    url: media,
    quality: chosen,
    expiresAt: expiresOfUrl(media),
    track: trackOf(info, { position: nonNeg(info.orderNo) || undefined })
  };
}

/* 下载/代理用：解析并跟随一次 mobile 跳转（只接受白名单 CDN 落地地址） */
async function resolveStreamUrl(store, params, opts) {
  const env = envOf(opts);
  const p = params || {};
  const show = await url(store, p, opts);
  let media = show.url;
  try {
    const u = new URL(media);
    if (u.hostname.toLowerCase() === 'mobile.ximalaya.com') {
      const res = await fetchWithTimeout(env, media, { method: 'GET', redirect: 'manual' });
      const loc = headerOf(res, 'location');
      const next = loc ? new URL(loc, media).toString() : '';
      if (!next || !isCdnAllowed(next)) throw makeErr('invalid_media', '不受支持的音频来源', 502);
      media = next;
    }
  } catch (e) {
    if (e && e.code) throw e;
  }
  if (!isCdnAllowed(media)) throw makeErr('invalid_media', '不受支持的音频来源', 502);
  return { url: media, quality: show.quality, expiresAt: expiresOfUrl(media), track: show.track };
}

async function related(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  const albumId = requireId(params && params.albumId, '专辑');
  return cached(env, 'related', albumId, TTL.album, !!o.skipCache, async function () {
    const res = await request(store, 'GET', 'mobile', '/album-mobile/album/similar/querySimilarAlbumList/ts-' + env.now(), {
      query: { albumId: albumId }, account: 'auto'
    }, o);
    const data = res.data || {};
    function listOf(v) {
      if (!v) return [];
      if (Array.isArray(v)) return v;
      if (typeof v === 'object') {
        if (Array.isArray(v.list)) return v.list;
        if (Array.isArray(v.albums)) return v.albums;
        if (v.albums && typeof v.albums === 'object') {
          if (Array.isArray(v.albums.list)) return v.albums.list;
          if (Array.isArray(v.albums.albums)) return v.albums.albums;
        }
      }
      return [];
    }
    const recRows = listOf(data.recommendAlbumResult).filter(function (r) { return r && r.adInfo == null; });
    const anchorRows = listOf(data.anchorOtherAlbums).filter(function (r) { return r && r.adInfo == null; });
    return {
      recommendations: sectionOf(recRows, '收听本专辑的人也在听', false).albums,
      anchorAlbums: sectionOf(anchorRows, '主播其他专辑', false).albums
    };
  });
}

/* 专辑评价（公开只读接口，返回分页评论 + 当前页平均分 0~10） */
async function albumComments(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  const p = params || {};
  const albumId = requireId(p.albumId, '专辑');
  const page = p.page == null || p.page === '' ? 1 : toInt(p.page);
  let pageSize = p.pageSize == null || p.pageSize === '' ? 10 : toInt(p.pageSize);
  if (page < 1 || page > MAX_PAGE) throw makeErr('invalid_page', '页码无效', 400);
  if (pageSize < 1 || pageSize > 50) pageSize = 10;
  const key = albumId + ':' + page + ':' + pageSize;
  return cached(env, 'albumComments', key, TTL.album, !!o.skipCache, async function () {
    const res = await request(store, 'GET', 'welfare', '/m-revision/common/album/queryAlbumCommentsByPage', {
      query: { albumId: albumId, page: page, pageSize: pageSize, v: env.now() }, account: false
    }, o);
    const data = (res && res.data && typeof res.data === 'object') ? res.data : {};
    const rows = Array.isArray(data.comments) ? data.comments : [];
    const comments = [];
    const seen = {};
    let scoreSum = 0;
    let scoreCount = 0;
    rows.forEach(function (row) {
      if (!row || typeof row !== 'object') return;
      const cid = posId(row.id != null ? row.id : row.commentId);
      if (!cid || seen[cid]) return;
      seen[cid] = 1;
      const content = text(row.content).trim().slice(0, 1000);
      if (!content) return;
      const rawScore = row.albumScore != null ? row.albumScore : row.score;
      const sn = Number(rawScore);
      const score = Number.isFinite(sn) && sn > 0 ? Math.min(10, sn) : 0;
      if (score > 0) { scoreSum += score; scoreCount++; }
      comments.push({
        id: cid,
        uid: posId(row.uid),
        nickname: text(row.nickname).trim().slice(0, 60) || '听友',
        avatar: coverOf({ smallHeader: row.smallHeader, smallLogo: row.smallLogo, avatar: row.avatar, cover: row.cover }),
        content: content,
        score: score,
        likes: nonNeg(row.likes != null ? row.likes : row.likeCount),
        createdAt: tsMs(row.createdAt != null ? row.createdAt : row.created_at)
      });
    });
    const total = nonNeg(data.totalCount != null ? data.totalCount : data.total);
    const hasMore = total > 0 ? (page * pageSize < total) : (rows.length >= pageSize);
    return {
      albumId: albumId, page: page, pageSize: pageSize, total: total, totalCount: total,
      hasMore: hasMore, comments: comments,
      avgScore: scoreCount > 0 ? Math.round((scoreSum / scoreCount) * 10) / 10 : 0,
      scoreCount: scoreCount
    };
  });
}

async function profile(store, opts) {
  const o = opts || {};
  const env = envOf(o);
  const creds = readCreds(store, env);
  if (!creds) throw makeErr('login_required', '请先登录喜马拉雅', 401);
  const res = await request(store, 'GET', 'mobile', '/fmobile-user/homePage/ts-' + env.now(), {
    query: { device: 'android', uid: creds.uid }, account: 'auto'
  }, o);
  const prof = profOf(res);
  prof.uid = prof.uid || creds.uid;
  prof.nickname = prof.nickname || creds.nickname || '';
  prof.avatar = prof.avatar || creds.avatar || '';
  prof.loggedIn = true;
  /* 资料补齐后回写凭据，之后的 status 直接带昵称/头像，并允许前端缓存头像 */
  if (prof.avatar !== (creds.avatar || '') || prof.nickname !== (creds.nickname || '') || !!prof.vip !== !!creds.vip) {
    try {
      saveCred(store, {
        uid: creds.uid, token: creds.token, deviceId: creds.deviceId,
        nickname: prof.nickname, avatar: prof.avatar, vip: prof.vip
      }, env);
    } catch (e) {}
  }
  return prof;
}

/* ── 个人数据（登录态，不缓存）── */
function requireCreds(store, env) {
  const creds = readCreds(store, env);
  if (!creds) throw makeErr('login_required', '请先登录喜马拉雅', 401);
  return creds;
}

async function subscriptions(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  requireCreds(store, env);
  const p = params || {};
  const page = p.page == null || p.page === '' ? 1 : toInt(p.page);
  let pageSize = p.pageSize == null || p.pageSize === '' ? 30 : toInt(p.pageSize);
  if (page < 1 || page > MAX_PAGE) throw makeErr('invalid_page', '页码无效', 400);
  if (pageSize < 1 || pageSize > 50) pageSize = 30;
  const res = await request(store, 'GET', 'mobile', '/fsubscribe-web/subscribe/comprehensive/rank/' + env.now(), {
    query: { pageId: page, sign: page === 1 ? 2 : 1, size: pageSize }, account: true
  }, o);
  const data = res.data || {};
  const rows = Array.isArray(data.albumResults) ? data.albumResults : [];
  const items = [];
  const seen = {};
  rows.forEach(function (row) {
    if (!row || typeof row !== 'object') return;
    const a = albumOf(row);
    if (!a.id || seen[a.id]) return;
    seen[a.id] = 1;
    items.push({
      album: a,
      latestTitle: text(row.trackTitle),
      unreadCount: nonNeg(row.unreadNum),
      updatedAt: nonNeg(row.lastUpdateAt)
    });
  });
  return { items: items, page: page, pageSize: pageSize, hasMore: data.hasMore === true };
}

/* 时间戳归一化为毫秒：上游有的给秒、有的给毫秒 */
function tsMs(v) {
  const n = Number(v) || 0;
  if (!n || n < 0) return 0;
  return n >= 1e12 ? n : n * 1000;
}

/* 听更新：聚合已订阅专辑的最新若干集（个人数据，不缓存；最多取 8 张专辑，未听优先） */
const UPDATE_ALBUMS_MAX = 8;
const UPDATE_TRACKS_PER_ALBUM = 3;
const UPDATE_MAX = UPDATE_ALBUMS_MAX * UPDATE_TRACKS_PER_ALBUM;

/* 取单张专辑最新若干集：isAsc=false 在倒序/正序专辑下都按最新在前返回 */
async function latestAlbumTracks(store, albumRef, count, o) {
  const a = albumRef || {};
  const res = await request(store, 'GET', 'mobile', '/mobile/v1/album/track/v2', {
    query: { albumId: a.id, pageId: 1, pageSize: count, isAsc: 'false', device: 'android' },
    account: 'auto'
  }, o);
  const data = (res.data && typeof res.data === 'object') ? res.data : res;
  const rows = Array.isArray(data.list) ? data.list : (Array.isArray(data.tracks) ? data.tracks : []);
  const ref = { id: a.id, title: a.title || '', artist: a.artist || '', cover: a.cover || '' };
  const out = [];
  const seen = {};
  rows.forEach(function (row) {
    if (!row || typeof row !== 'object') return;
    const t = trackOf(row, { album: ref });
    if (!t.id || seen[t.id]) return;
    seen[t.id] = 1;
    out.push(t);
  });
  return out;
}

async function updates(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  requireCreds(store, env);
  const p = params || {};
  let limit = UPDATE_MAX;
  if (p.limit != null && p.limit !== '') {
    const n = toInt(p.limit);
    if (n >= 1) limit = Math.min(UPDATE_MAX, n);
  }
  const sub = await subscriptions(store, { page: 1, pageSize: 50 }, o);
  const rows = (sub.items || []).filter(function (it) { return it && it.album && it.album.id; });
  rows.sort(function (a, b) {
    const ua = a.unreadCount > 0 ? 1 : 0, ub = b.unreadCount > 0 ? 1 : 0;
    if (ua !== ub) return ub - ua;
    return tsMs(b.updatedAt) - tsMs(a.updatedAt);
  });
  const targets = rows.slice(0, UPDATE_ALBUMS_MAX);
  const out = [];
  const seen = {};
  let failed = 0;
  let cursor = 0;
  async function worker() {
    while (cursor < targets.length) {
      const it = targets[cursor++];
      let list = [];
      try { list = await latestAlbumTracks(store, it.album, UPDATE_TRACKS_PER_ALBUM, o); } catch (e) { failed++; list = []; }
      const at = tsMs(it.updatedAt);
      list.forEach(function (t) {
        const tid = String(t.trackId || t.id || '');
        if (!tid || seen[tid]) return;
        seen[tid] = 1;
        out.push({
          trackId: tid,
          albumId: it.album.id,
          albumTitle: it.album.title || t.albumTitle || '',
          title: t.title || it.latestTitle || '',
          artist: it.album.artist || t.artist || '',
          duration: nonNeg(t.duration),
          cover: it.album.cover || t.cover || '',
          orderNo: nonNeg(t.orderNo),
          isPaid: !!t.isPaid,
          createdAt: tsMs(t.createdAt) || at,
          updatedAt: at,
          unreadCount: nonNeg(it.unreadCount)
        });
      });
    }
  }
  const workers = [];
  for (let i = 0; i < 4; i++) workers.push(worker());
  await Promise.all(workers);
  if (targets.length && failed === targets.length) throw makeErr('network', '听更新暂时不可用，请稍后重试', 502);
  out.sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
  return { items: out.slice(0, limit) };
}

async function subscribe(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  requireCreds(store, env);
  const p = params || {};
  const albumId = requireId(p.albumId, '专辑');
  const on = p.on !== false && p.on !== 0 && p.on !== '0' && p.on !== 'false';
  const path = on ? '/subscribe/album-subscribe/and/ask-anchor-info' : '/subscribe/album/subscribe/delete';
  const res = await request(store, 'POST', 'mobile', path, {
    data: { albumId: albumId }, form: true, account: true,
    allowCodes: on ? ['791'] : []
  }, o);
  return { subscribed: on, already: on && (res.__xmlyRet === 791 || res.__xmlyRet === '791') };
}

async function likes(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  requireCreds(store, env);
  const p = params || {};
  const page = p.page == null || p.page === '' ? 1 : toInt(p.page);
  let pageSize = p.pageSize == null || p.pageSize === '' ? 30 : toInt(p.pageSize);
  if (page < 1 || page > MAX_PAGE) throw makeErr('invalid_page', '页码无效', 400);
  if (pageSize < 1 || pageSize > 50) pageSize = 30;
  const res = await request(store, 'GET', 'mobile', '/lite-mobile/like/v1/user-likes', {
    query: { pageId: page, pageSize: pageSize }, account: true
  }, o);
  let data = res.data;
  if (typeof data === 'string') { try { data = JSON.parse(data); } catch (e) { data = null; } }
  data = (data && typeof data === 'object') ? data : {};
  const rows = Array.isArray(data.dataList) ? data.dataList : [];
  const maxPage = nonNeg(data.maxPageId);
  const items = [];
  const seen = {};
  rows.forEach(function (row) {
    if (!row || typeof row !== 'object') return;
    if (nonNeg(row.resourceType) !== 1) return;
    const t = trackOf({
      trackId: row.trackId != null ? row.trackId : (row.id != null ? row.id : row.resourceId),
      albumId: row.albumId, albumTitle: row.albumTitle, title: row.title, nickname: row.nickname,
      duration: row.duration, coverLarge: row.coverLarge, coverSmall: row.coverSmall, cover: row.cover,
      playtimes: row.playtimes, playCount: row.playCount, isPaid: row.paid != null ? row.paid : row.isPaid,
      createdAt: row.createdAt
    });
    if (!t.id || !t.albumId || seen[t.id]) return;
    seen[t.id] = 1;
    items.push(t);
  });
  return {
    items: items, page: page, pageSize: pageSize,
    total: nonNeg(data.totalCount), hasMore: maxPage > 0 ? page < maxPage : false
  };
}

async function like(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  requireCreds(store, env);
  const p = params || {};
  const trackId = requireId(p.trackId != null ? p.trackId : p.id, '声音');
  let albumId = posId(p.albumId);
  const on = p.on !== false && p.on !== 0 && p.on !== '0' && p.on !== 'false';
  if (!albumId) {
    const info = await request(store, 'GET', 'mobile', '/mobile/track/' + trackId, { query: { device: 'android' }, account: 'auto' }, o);
    const t = trackOf(unwrapTrack(info));
    albumId = t.albumId;
  }
  if (!albumId) throw makeErr('invalid_id', '专辑 ID 必须是正整数', 400);
  await request(store, 'POST', 'mobile', on ? '/lite-mobile/like/v1/like' : '/lite-mobile/like/v1/dislike', {
    data: { resourceId: trackId, albumId: albumId, resourceType: '1' }, form: true, account: true
  }, o);
  return { liked: on, trackId: trackId, albumId: albumId };
}

/* ── 云端收听历史 ── */
function historySignature(params) {
  const canonical = Object.keys(params || {}).sort().map(function (k) { return k + '=' + params[k] + '&'; }).join('') + HISTORY_MATERIAL;
  let lower = '';
  for (let i = 0; i < canonical.length; i++) {
    const c = canonical.charCodeAt(i);
    lower += (c >= 65 && c <= 90) ? String.fromCharCode(c + 32) : canonical.charAt(i);
  }
  return crypto.createHash('md5').update(lower, 'utf8').digest('hex');
}

function normalizeHistoryRow(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const type = toInt(raw.type);
  if (type !== 1 && type !== 9) return null;
  if (toInt(raw.deleteTime) > 0) return null;
  const trackId = posId(raw.childId);
  const albumId = posId(raw.itemId);
  if (!trackId || !albumId) return null;
  const duration = Math.max(0, Math.min(2147483647, toInt(raw.length)));
  let position = Math.max(0, Math.min(2147483647, toInt(raw.breakSecond)));
  if (duration > 0) position = Math.min(position, duration);
  const cover = coverOf({ coverSmall: raw.itemCoverUrl, cover_url: raw.itemCoverUrl, cover: raw.itemCoverUrl });
  const updatedAt = Math.max(0, Math.min(2115354119000, toInt(raw.endedAt))) / 1000;
  return {
    trackId: trackId, albumId: albumId, albumTitle: text(raw.itemTitle),
    title: text(raw.childTitle), cover: cover,
    position: position, duration: duration, updatedAt: updatedAt
  };
}

async function historyAll(store, env, opts) {
  const creds = requireCreds(store, env);
  const items = new Map();
  const pages = new Set();
  for (let page = 1; page <= 10; page++) {
    const res = await request(store, 'GET', 'cachedAlbum', '/nyx/v1/history/query/android', {
      query: { pageId: String(page), pageSize: '100', syncPoint: '0', timeStamp: String(env.now()), uid: creds.uid },
      account: true
    }, opts);
    let data = res.data;
    if (typeof data === 'string') { try { data = JSON.parse(data); } catch (e) { data = null; } }
    if (!data || typeof data !== 'object') throw makeErr('invalid_response', '历史记录格式无效', 502);
    const raw = Array.isArray(data.listenModels) ? data.listenModels : null;
    if (!raw || typeof data.hasMore !== 'boolean') throw makeErr('invalid_response', '历史分页格式无效', 502);
    const sig = JSON.stringify(raw);
    if (raw.length && pages.has(sig)) throw makeErr('repeated_page', '历史服务返回重复分页', 502);
    pages.add(sig);
    raw.forEach(function (row) {
      const it = normalizeHistoryRow(row);
      if (!it) return;
      const prev = items.get(it.trackId);
      if (!prev || it.updatedAt > prev.updatedAt) items.set(it.trackId, it);
    });
    if (!data.hasMore) break;
    if (!raw.length) throw makeErr('invalid_response', '历史分页未返回记录', 502);
  }
  return Array.from(items.values()).sort(function (a, b) { return b.updatedAt - a.updatedAt; });
}

async function history(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  const p = params || {};
  const page = p.page == null || p.page === '' ? 1 : toInt(p.page);
  let pageSize = p.pageSize == null || p.pageSize === '' ? 20 : toInt(p.pageSize);
  if (page < 1 || page > MAX_PAGE) throw makeErr('invalid_page', '页码无效', 400);
  if (pageSize < 1 || pageSize > 50) pageSize = 20;
  const all = await historyAll(store, env, o);
  const sliced = all.slice((page - 1) * pageSize, page * pageSize);
  return { items: sliced, page: page, pageSize: pageSize, total: all.length, hasMore: page * pageSize < all.length };
}

async function historySync(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  const creds = requireCreds(store, env);
  const p = params || {};
  const trackId = requireId(p.trackId != null ? p.trackId : p.id, '声音');
  const albumId = requireId(p.albumId, '专辑');
  const position = Number(p.position);
  if (!Number.isFinite(position) || position < 0 || position > 2147483647) throw makeErr('invalid_progress', '播放进度无效', 400);
  const nowMs = Math.max(1, Math.min(2115354119000, Number(p.endedAt) || env.now()));
  const startedAt = Math.max(1, Math.min(nowMs, Number(p.startedAt) || (nowMs - 1000)));
  const duration = Number(p.duration);
  const pos = (Number.isFinite(duration) && duration > 0) ? Math.min(position, duration) : position;
  const t = XC.tokenOf(creds);
  const rawToken = t.token.slice(t.uid.length + 1);
  const ctx = {
    uid: t.uid, token: rawToken, device: 'android', deviceId: t.deviceId,
    version: '3.4.10', channel: 'and-f5', impl: 'com.ximalaya.ting.lite'
  };
  const base = {
    mergeRecords: JSON.stringify([{
      endedAt: String(Math.round(nowMs)), startedAt: String(Math.round(startedAt)), type: '1',
      itemId: albumId, childId: trackId, breakSecond: String(Math.trunc(pos)), direction: 0
    }])
  };
  const signature = historySignature(Object.assign({}, base, ctx));
  const res = await request(store, 'POST', 'collector', '/nyx/v1/history/merge/android', {
    data: Object.assign({}, base, { signature: signature }), form: true, account: true
  }, o);
  let data = res.data;
  if (typeof data === 'string') { try { data = JSON.parse(data); } catch (e) { data = null; } }
  const syncPoint = (data && typeof data === 'object' && data.syncPoint != null) ? toInt(data.syncPoint) : -1;
  if (syncPoint < 0) throw makeErr('history_unconfirmed', '未能确认历史进度同步', 502);
  return { ok: true, syncPoint: syncPoint };
}

/* ── 主播详情（资料 / 关注 / 专辑 / 声音）── */
const ANCHOR_TRACKS_MAX = 5000;
const ANCHOR_ALBUM_PAGES_MAX = 20;

function invalidAnchor() {
  return makeErr('invalid_anchor', '主播资料暂时无法读取，请重试', 502);
}
function anchorImageOf(v) {
  const s = text(v).trim();
  return s ? coverOf({ cover: s }) : '';
}
function anchorOrderOf(v) {
  const s = String(v == null ? '' : v);
  return (s === 'latest' || s === 'oldest' || s === 'popular') ? s : 'default';
}
function anchorProfileOf(data, id) {
  const d = (data && typeof data === 'object') ? data : {};
  if (String(d.uid) !== String(id)) throw invalidAnchor();
  const nickname = text(d.nickName).trim();
  if (!nickname) throw invalidAnchor();
  const loc = [];
  [text(d.province).trim(), text(d.city).trim()].forEach(function (s) {
    if (s && loc.indexOf(s) < 0) loc.push(s);
  });
  let intro = '';
  if (d.description != null) intro = text(d.description);
  else if (d.personalSignature != null) intro = text(d.personalSignature);
  else if (d.intro != null) intro = text(d.intro);
  const level = nonNeg(d.anchorGrade);
  return {
    uid: String(id),
    nickname: nickname,
    avatar: anchorImageOf(d.cover),
    background: anchorImageOf(d.background),
    intro: intro.trim(),
    verification: text(d.personalDescription).trim(),
    verified: nonNeg(d.logoType) > 0,
    level: level > 0 ? level : null,
    location: loc.join(' · '),
    fans: nonNeg(d.fansCount),
    following: nonNeg(d.followingCount),
    albums: nonNeg(d.albumsCount),
    tracks: nonNeg(d.tracksCount)
  };
}

async function anchorProfile(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  const p = params || {};
  const uid = requireId(p.uid != null ? p.uid : p.id, '主播');
  return cached(env, 'anchorProfile', uid, TTL.album, !!o.skipCache, async function () {
    const res = await request(store, 'GET', 'search', '/revision/user/basic', {
      query: { uid: uid }, account: false
    }, o);
    const data = (res && res.data && typeof res.data === 'object') ? res.data : {};
    return anchorProfileOf(data, uid);
  });
}

async function anchorFollowState(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  const p = params || {};
  const uid = requireId(p.uid != null ? p.uid : p.id, '主播');
  const creds = requireCreds(store, env);
  if (String(creds.uid) === uid) return { uid: uid, self: true, following: false };
  const res = await request(store, 'GET', 'mobile', '/mobile-user/v3/artist/homepage/ts-' + env.now(), {
    query: { toUid: uid }, account: true
  }, o);
  const data = (res && res.data && typeof res.data === 'object') ? res.data : {};
  const cards = Array.isArray(data.cards) ? data.cards : null;
  if (!cards) throw invalidAnchor();
  let row = null;
  /* 上游可能给多张卡片/多行，遍历取 uid 匹配的那一行，避免结构变化直接失败 */
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    if (!card || typeof card !== 'object' || card.cardType !== 'ArtistPageAnchorInfoModule') continue;
    const body = card.body;
    if (!Array.isArray(body)) continue;
    for (let j = 0; j < body.length; j++) {
      const r = (body[j] && typeof body[j] === 'object') ? body[j] : null;
      if (!r) continue;
      const ext = (r.anchorExt && typeof r.anchorExt === 'object') ? r.anchorExt : {};
      if (String(r.id) === uid && String(ext.anchorUid) === uid) { row = r; break; }
    }
    if (row) break;
  }
  if (!row) throw makeErr('follow_status_unavailable', '移动端未返回关注状态，请重试', 502);
  const interact = (row.interact && typeof row.interact === 'object') ? row.interact : {};
  if (typeof interact.isFollowed !== 'boolean') {
    throw makeErr('follow_status_unavailable', '移动端未返回关注状态，请重试', 502);
  }
  return { uid: uid, self: false, following: interact.isFollowed };
}

async function anchorFollow(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  const p = params || {};
  const uid = requireId(p.uid != null ? p.uid : p.id, '主播');
  const creds = requireCreds(store, env);
  if (String(creds.uid) === uid) throw makeErr('invalid_anchor', '不能关注自己', 400);
  let on;
  if (p.on === true || p.on === 1 || p.on === '1' || p.on === 'true') on = true;
  else if (p.on === false || p.on === 0 || p.on === '0' || p.on === 'false') on = false;
  else throw makeErr('invalid_request', '关注参数无效', 400);
  await request(store, 'POST', 'mobile', '/fans/follow', {
    data: { isFollow: on, subBizType: 1, toUid: uid, bizType: 11 },
    form: true, signed: true, account: true
  }, o);
  /* 关注态变化后粉丝数会变，清掉资料缓存，下次进入主播页拿到最新统计 */
  caches.delete('anchorProfile\x00' + uid);
  return { uid: uid, following: on };
}

async function fetchAnchorAlbumPage(store, uid, page, pageSize, env, o) {
  const pc = pageSize === 10;
  const res = await request(store, 'GET', pc ? 'pc' : 'search', pc ? '/simple-revision-for-pc/user/pub' : '/revision/user/pub', {
    query: { uid: uid, page: page, pageSize: pageSize, orderType: 2 },
    account: false
  }, o);
  const data = (res && res.data && typeof res.data === 'object') ? res.data : {};
  if (data.uid != null && String(data.uid) !== uid) throw invalidAnchor();
  const rows = Array.isArray(data.albumList) ? data.albumList : null;
  if (!rows || rows.length > 100) throw invalidAnchor();
  const hasPage = data.page != null && data.page !== '';
  const returnedPage = hasPage ? nonNeg(data.page) : null;
  if ((pc || hasPage) && returnedPage !== page) {
    throw makeErr('repeated_page', '列表分页未前进，请刷新后重试', 502);
  }
  const hasSize = data.pageSize != null && data.pageSize !== '';
  const returnedSize = hasSize ? nonNeg(data.pageSize) : null;
  if (returnedSize != null && (returnedSize > 100 || (returnedSize > 0 && rows.length > returnedSize))) throw invalidAnchor();
  let total = null;
  if (data.filterTotalCount != null) total = nonNeg(data.filterTotalCount);
  else if (data.totalCount != null) total = nonNeg(data.totalCount);
  if (data.maxCount != null) {
    const mx = nonNeg(data.maxCount);
    if (total == null || mx < total) total = mx;
  }
  if (pc && (total == null || returnedSize == null)) throw invalidAnchor();
  const effectiveSize = pc && returnedSize ? returnedSize : pageSize;
  const items = [];
  rows.forEach(function (row) {
    if (!row || typeof row !== 'object') return;
    const id = posId(row.id != null ? row.id : row.albumId);
    if (!id) return;
    const a = albumOf({
      albumId: id,
      title: row.title,
      nickname: row.anchorNickName != null ? row.anchorNickName : row.nickname,
      description: row.description,
      cover: row.coverPath || row.cover,
      trackCount: row.trackCount,
      playCount: row.playCount,
      isPaid: row.isPaid,
      isFinished: row.isFinished,
      uid: row.anchorUid != null ? row.anchorUid : row.uid
    });
    a.subTitle = text(row.subTitle).trim();
    a.createdAt = 0;
    items.push(a);
  });
  const hasMore = total != null ? page * effectiveSize < total : rows.length >= effectiveSize;
  return { items: items, total: total == null ? items.length : total, page: page, pageSize: effectiveSize, hasMore: hasMore };
}

async function anchorAlbumsAll(store, uid, env, o) {
  return cached(env, 'anchorAlbumsAll', uid, TTL.album, !!o.skipCache, async function () {
    const items = [];
    const seen = {};
    for (let page = 1; page <= ANCHOR_ALBUM_PAGES_MAX; page++) {
      const r = await fetchAnchorAlbumPage(store, uid, page, 100, env, o);
      r.items.forEach(function (a) {
        if (seen[a.id]) return;
        seen[a.id] = 1;
        items.push(a);
      });
      if (!r.hasMore) return items;
      if (!r.items.length) throw makeErr('repeated_page', '列表分页未前进，请刷新后重试', 502);
    }
    return items;
  });
}

async function anchorAlbumDate(store, uid, albumId, env, o) {
  const key = uid + ':' + albumId;
  const hit = cacheGet(env.now(), 'anchorAlbumDate', key);
  if (hit !== null) return hit;
  const res = await request(store, 'GET', 'search', '/revision/album/v1/simple', {
    query: { albumId: albumId }, account: false
  }, o);
  const data = (res && res.data && typeof res.data === 'object') ? res.data : {};
  if (String(data.albumId) !== String(albumId)) throw invalidAnchor();
  const main = (data.albumPageMainInfo && typeof data.albumPageMainInfo === 'object') ? data.albumPageMainInfo : {};
  if (String(main.anchorUid) !== String(uid)) throw invalidAnchor();
  const v = text(main.createDate).trim();
  const m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(v);
  if (!m) throw invalidAnchor();
  const y = Number(m[1]), mo = Number(m[2]), day = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, day));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== day) throw invalidAnchor();
  const ms = dt.getTime();
  cacheSet(env.now(), 'anchorAlbumDate', key, 24 * 60 * 60 * 1000, ms);
  return ms;
}

async function fillAnchorAlbumDates(store, uid, list, env, o) {
  const out = list.map(function (a) { return Object.assign({}, a); });
  let cursor = 0;
  let failCount = 0;
  let lastErr = null;
  async function worker() {
    while (cursor < out.length) {
      const idx = cursor++;
      const a = out[idx];
      try {
        a.createdAt = await anchorAlbumDate(store, uid, a.id, env, o);
      } catch (e) {
        /* 单张失败不拖垮整体排序：缺日期的排在末尾，全部失败才报错 */
        a.createdAt = 0;
        failCount++;
        lastErr = e;
      }
    }
  }
  const workers = [];
  for (let i = 0; i < 4; i++) workers.push(worker());
  await Promise.all(workers);
  if (out.length && failCount === out.length) throw (lastErr || invalidAnchor());
  return out;
}

function sortAnchorList(items, order) {
  const a = items.map(function (it, i) { return { it: it, i: i }; });
  let cmp;
  if (order === 'popular') {
    cmp = function (x, y) { return (nonNeg(y.it.playCount) - nonNeg(x.it.playCount)) || (x.i - y.i); };
  } else if (order === 'latest') {
    cmp = function (x, y) { return ((Number(y.it.createdAt) || 0) - (Number(x.it.createdAt) || 0)) || (x.i - y.i); };
  } else if (order === 'oldest') {
    cmp = function (x, y) { return ((Number(x.it.createdAt) || 0) - (Number(y.it.createdAt) || 0)) || (x.i - y.i); };
  } else {
    cmp = function (x, y) { return x.i - y.i; };
  }
  return a.sort(cmp).map(function (x) { return x.it; });
}

async function anchorAlbums(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  const p = params || {};
  const uid = requireId(p.uid != null ? p.uid : p.id, '主播');
  const page = p.page == null || p.page === '' ? 1 : toInt(p.page);
  let pageSize = p.pageSize == null || p.pageSize === '' ? 10 : toInt(p.pageSize);
  if (page < 1 || page > MAX_PAGE) throw makeErr('invalid_page', '页码无效', 400);
  if (pageSize < 1 || pageSize > 100) pageSize = 10;
  const order = anchorOrderOf(p.order);
  if (order === 'default') {
    const key = uid + ':' + page + ':' + pageSize;
    return cached(env, 'anchorAlbums', key, TTL.album, !!o.skipCache, async function () {
      const r = await fetchAnchorAlbumPage(store, uid, page, pageSize, env, o);
      return { uid: uid, order: order, page: page, pageSize: r.pageSize, total: r.total, hasMore: r.hasMore, items: r.items };
    });
  }
  let all = await anchorAlbumsAll(store, uid, env, o);
  if (order === 'latest' || order === 'oldest') all = await fillAnchorAlbumDates(store, uid, all, env, o);
  else all = all.map(function (a) { return Object.assign({}, a); });
  const sorted = sortAnchorList(all, order);
  const total = sorted.length;
  const items = sorted.slice((page - 1) * pageSize, page * pageSize);
  return { uid: uid, order: order, page: page, pageSize: pageSize, total: total, hasMore: page * pageSize < total, items: items };
}

function anchorTrackRowOf(row, uid) {
  if (!row || typeof row !== 'object') throw invalidAnchor();
  const info = (row.trackInfo && typeof row.trackInfo === 'object') ? row.trackInfo : {};
  const stats = (row.statCountInfo && typeof row.statCountInfo === 'object') ? row.statCountInfo : {};
  const id = posId(info.id);
  const created = tsMs(info.createdTime);
  if (!id || String(row.id) !== id || String(info.anchorId) !== uid ||
    !created || created > 8640000000000000 || !text(info.title).trim()) throw invalidAnchor();
  return trackOf({
    trackId: id,
    albumId: info.albumId,
    albumTitle: info.albumTitle,
    title: info.title,
    duration: info.duration,
    cover: info.cover,
    playCount: stats.playCount,
    isPaid: info.isPaid,
    createdAt: created
  });
}

async function fetchAnchorTrackPage(store, uid, page, pageSize, env, o) {
  if (page < 1 || page > MAX_PAGE || pageSize < 1 || pageSize > 100) throw makeErr('invalid_page', '页码无效', 400);
  const res = await request(store, 'GET', 'welfare', '/m-revision/common/anchor/queryAnchorTracksByPage', {
    query: { anchorId: uid, page: page, pageSize: pageSize, asc: false },
    account: false
  }, o);
  const data = (res && res.data && typeof res.data === 'object') ? res.data : {};
  const rows = Array.isArray(data.trackDetailInfos) ? data.trackDetailInfos : null;
  const hasPage = data.page != null && data.page !== '';
  const hasSize = data.pageSize != null && data.pageSize !== '';
  const returnedPage = hasPage ? nonNeg(data.page) : null;
  const returnedSize = hasSize ? nonNeg(data.pageSize) : null;
  const hasTotal = data.totalCount != null && data.totalCount !== '';
  const rawTotal = hasTotal ? nonNeg(data.totalCount) : null;
  if ((hasPage && returnedPage !== page) || returnedSize == null || returnedSize > pageSize) {
    throw makeErr('repeated_page', '列表分页未前进，请刷新后重试', 502);
  }
  if (!rows || rows.length > pageSize || (returnedSize !== pageSize && returnedSize !== rows.length) || rawTotal == null) {
    throw invalidAnchor();
  }
  const total = Math.min(rawTotal, ANCHOR_TRACKS_MAX);
  const items = [];
  const seen = {};
  rows.forEach(function (row) {
    const t = anchorTrackRowOf(row, uid);
    if (seen[t.id]) return;
    seen[t.id] = 1;
    items.push(t);
  });
  return { items: items, page: page, pageSize: pageSize, total: total, reportedTotal: rawTotal, hasMore: page * pageSize < total };
}

async function anchorTracksAll(store, uid, env, o) {
  return cached(env, 'anchorTracksAll', uid, TTL.album, !!o.skipCache, async function () {
    const items = [];
    const seen = {};
    let expectedTotal = null;
    const maxPages = Math.ceil(ANCHOR_TRACKS_MAX / 100);
    for (let page = 1; page <= maxPages; page++) {
      const r = await fetchAnchorTrackPage(store, uid, page, 100, env, o);
      if (expectedTotal == null) expectedTotal = r.total;
      else if (r.total !== expectedTotal) throw makeErr('catalogue_changed', '列表已更新，请重新排序', 502);
      r.items.forEach(function (t) {
        if (seen[t.id]) throw makeErr('repeated_page', '列表分页重复，请刷新后重试', 502);
        seen[t.id] = 1;
        items.push(t);
      });
      if (!r.hasMore) return items;
      if (!r.items.length) throw makeErr('repeated_page', '列表分页未前进，请刷新后重试', 502);
    }
    return items;
  });
}

const ANCHOR_TITLE_PAGES_MAX = 5;
async function anchorAlbumTitles(store, uid, env, o, needIds) {
  const want = {};
  (needIds || []).forEach(function (id) {
    const s = id == null ? '' : String(id);
    if (s) want[s] = true;
  });
  const map = {};
  if (!(o && o.skipCache)) {
    const hit = cacheGet(env.now(), 'anchorAlbumTitles', uid);
    if (hit && typeof hit === 'object') Object.keys(hit).forEach(function (k) { map[k] = hit[k]; });
  }
  const missing = function () {
    return Object.keys(want).some(function (id) { return !map[id]; });
  };
  if (!missing()) return map;
  try {
    /* 只为当前页缺标题的专辑补全，最多翻几页，避免每次拉声音都全量扫专辑 */
    for (let page = 1; page <= ANCHOR_TITLE_PAGES_MAX; page++) {
      const r = await fetchAnchorAlbumPage(store, uid, page, 100, env, o);
      r.items.forEach(function (a) { if (a && a.id) map[String(a.id)] = a.title || ''; });
      if (!missing() || !r.hasMore) break;
    }
  } catch (e) { /* 取不到专辑名不影响声音列表 */ }
  if (Object.keys(map).length) cacheSet(env.now(), 'anchorAlbumTitles', uid, TTL.album, map);
  return map;
}

async function anchorTracks(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  const p = params || {};
  const uid = requireId(p.uid != null ? p.uid : p.id, '主播');
  const page = p.page == null || p.page === '' ? 1 : toInt(p.page);
  let pageSize = p.pageSize == null || p.pageSize === '' ? 20 : toInt(p.pageSize);
  if (page < 1 || page > MAX_PAGE) throw makeErr('invalid_page', '页码无效', 400);
  if (pageSize < 1 || pageSize > 100) pageSize = 20;
  const order = anchorOrderOf(p.order);
  let pageData;
  if (order === 'default') {
    const key = uid + ':' + page + ':' + pageSize;
    pageData = await cached(env, 'anchorTracks', key, TTL.album, !!o.skipCache, function () {
      return fetchAnchorTrackPage(store, uid, page, pageSize, env, o);
    });
  } else {
    const all = await anchorTracksAll(store, uid, env, o);
    const sorted = sortAnchorList(all, order);
    const total = sorted.length;
    pageData = {
      items: sorted.slice((page - 1) * pageSize, page * pageSize),
      page: page, pageSize: pageSize, total: total, hasMore: page * pageSize < total
    };
  }
  /* 只有接口未带专辑名时才去补全专辑标题，且只补当前页涉及的专辑 */
  const needIds = pageData.items.filter(function (t) { return !t.albumTitle && t.albumId; })
    .map(function (t) { return t.albumId; });
  const titles = needIds.length ? await anchorAlbumTitles(store, uid, env, o, needIds) : {};
  const items = pageData.items.map(function (t) {
    const c = Object.assign({}, t);
    if (!c.albumTitle && titles[String(c.albumId)]) c.albumTitle = titles[String(c.albumId)];
    return c;
  });
  return { uid: uid, order: order, page: page, pageSize: pageData.pageSize, total: pageData.total, hasMore: pageData.hasMore, items: items };
}

/* 下载信息（供 UI 展示文件名/音质） */
async function downloadInfo(store, params, opts) {
  const p = params || {};
  const trackId = requireId(p.trackId != null ? p.trackId : p.id, '声音');
  const quality = String(p.quality || 'auto');
  if (quality !== 'auto' && QUALITIES.indexOf(quality) < 0) throw makeErr('invalid_quality', '音质设置无效', 400);
  const r = await url(store, { trackId: trackId, quality: quality }, opts);
  const ext = /^m4a/.test(r.quality) ? 'm4a' : 'mp3';
  const base = [r.track.artist || '', r.track.title || ''].map(function (s) { return String(s).trim(); }).filter(Boolean).join(' - ') || ('喜马拉雅-' + trackId);
  const safe = base.replace(/[\x00-\x1f<>:"/\\|?*]+/g, '_').replace(/[. ]+$/g, '').trim().slice(0, 80) || ('喜马拉雅-' + trackId);
  return { trackId: trackId, quality: r.quality, ext: ext, fileName: safe + '.' + ext, expiresAt: r.expiresAt, track: r.track };
}

module.exports = {
  ORIGINS, QUALITIES, KEY_AUTH, KEY_ENABLED, enabledOf,
  status, loginConfig, loginSms, loginVerify, importCred, logout,
  quota, claim,
  home, categories, catalogue, ranking, search, hotwords, album, albumTracks, albumComments, track, url, related,
  profile, subscriptions, subscribe, updates, likes, like, history, historySync, downloadInfo,
  anchorProfile, anchorFollowState, anchorFollow, anchorAlbums, anchorTracks,
  resolveStreamUrl, isCdnAllowed, isValidMediaUrl,
  _internals: {
    request, attempt, isAllowed, isSignedAllowed, isPublicRead, isReadOnlyRequest,
    encryptCred, decryptCred, readCreds, saveCred, historySignature, normalizeHistoryRow,
    albumOf, trackOf, coverOf, collectCandidates, expiresOfUrl,
    resetState, cooldowns, caches, pending, smsCooldown, usedLots, envOf, buildUrl
  }
};
