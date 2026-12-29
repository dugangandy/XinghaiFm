'use strict';
/* ── yting.js · 云听（radio.cn）点播专辑 / 有声书后端模块 ─────────────────────
 *
 * 供 serve.js（/api/yting/*）与 main.js（fm:yting IPC）共用的只读数据源：
 *   - 传输层：多网关（contentBiz / publish / series）各自 origin + key + 请求头，
 *     MD5 签名（GET 参数按 key 升序拼 k=v；POST 对原始 JSON 字节串签名；timestamp 只进请求头），
 *     8s 超时、只读 5xx/超时/429 退避（1s/2s，最多 2 次，遵守 Retry-After）、
 *     401/403/4xx 不重试、origin 级冷却、2MiB 响应上限、inflight 去重、并发上限 12；
 *   - 缓存：进程内 TTL 缓存（LRU 240），目录类支持短窗口 stale-while-revalidate；
 *     音频直链只做 30s 短缓存；settings 可覆盖网关与 key；
 *   - 门面：album / albumTracks / track / url(resolveStreamUrl) / featured / channels /
 *     layout / series / seriesSubjects / seriesItems / resolveAlbum / searchAlbums / probe / status；
 *   - 归一化：输出与 tools/xmly.js 同形状的 album / track / tracks，来源标记 source:'yting'；
 *     付费内容按专辑级 feeType/vipFlag 判定，置 isPaid:true、free:false，不返回直链；
 *   - 日志只记 `[yting] <op> ok|fail code= latency= cache=hit|miss`，不打印 sign/timestamp/URL。
 *
 * 不写任何上游接口；不登录、不解析分享页、不绕过付费。
 * 所有函数接受 store={get,set}，opts 可注入 fetchImpl/now/sleep/timeoutMs。
 */

const crypto = require('node:crypto');

const PRODUCT_ID = '1605403829833195520';
const GATEWAYS = {
  /* Web CMS（公开前端同款 key，保留给 legacy 场景） */
  cms: {
    origin: 'https://ytmsout.radio.cn',
    key: 'f0fc4c668392f9f9a447e48584c214ee',
    headers: { equipmentId: '0000', platformCode: 'WEB' }
  },
  /* 点播专辑 / 单集（contentBiz）：独立 key + App 头；origin 由 online:yting:gateway 决定（cms=ytmsout / biz=ytmsotherout） */
  biz: {
    origin: 'https://ytmsout.radio.cn',
    altOrigin: 'https://ytmsotherout.radio.cn',
    key: '3196d2bb67a730342382ce8f690c8c44',
    headers: { productId: PRODUCT_ID, equipmentId: '0000', platformCode: 'Xiaomi' }
  },
  /* 频道菜单 / 布局（/publish/*） */
  publish: {
    origin: 'https://ytmsout.radio.cn',
    key: 'c1e49740f86d3126561c51131c4e384b',
    headers: { productId: PRODUCT_ID, equipmentId: '0000', platformCode: 'Xiaomi' }
  },
  /* 合集 / 专题（/series/*） */
  series: {
    origin: 'https://ytmsout.radio.cn',
    key: '58325b785b752dd7d9c0281dd2befa6a',
    headers: { productId: PRODUCT_ID, equipmentId: '0000', platformCode: 'Xiaomi' }
  }
};

const KEY_ENABLED = 'online:yting:enabled';
const KEY_ALBUMS = 'online:yting:albums';
const KEY_LEGACY = 'online:yting:legacy';
const KEY_GATEWAY = 'online:yting:gateway';
const KEY_PREFIX = 'online:yting:key:';

const REGION_CODE = '420111';
const MAX_RESPONSE = 2 * 1024 * 1024;
const TIMEOUT_MS = 8000;
const MAX_RETRIES = 2;
const MAX_CONCURRENCY = 12;
const CACHE_MAX = 240;
const COOLDOWN_MS = 30000;
const TTL = {
  album: 10 * 60 * 1000,
  albumTracks: 10 * 60 * 1000,
  track: 10 * 60 * 1000,
  url: 30 * 1000,
  featured: 10 * 60 * 1000,
  channels: 30 * 60 * 1000,
  layout: 10 * 60 * 1000,
  series: 30 * 60 * 1000,
  seriesSubjects: 30 * 60 * 1000,
  seriesItems: 10 * 60 * 1000
};
const STALE_MS = 5 * 60 * 1000;
const TRACK_PAGE_MAX = 5;
const MAX_PAGE = 1000;
const TRACKS_CAP = 100;

/* 默认精选白名单：均为已核实免费专辑（feeType=0 / vipFlag=0），可用 online:yting:albums 覆盖 */
const DEFAULT_FEATURED = [
  '16256411037870', /* 易中天讲汉代风云人物 */
  '17455626757790', /* 《战国策》启示录 */
  '16207004435040', /* 文学里的中国 */
  '15989323934270', /* 胡雪岩商道启示录 */
  '17150757771570', /* 文脉千年·寻秦记 */
  '17338132309160', /* 听经典·周易篇 */
  '16557979164980', /* 李山讲《史记》 */
  '15682080946045', /* 阎崇年讲康熙帝 */
  '16051953084770', /* 丝路上的古城 第二部 */
  '16051849235970', /* 国宝传奇 */
  '15971386012780', /* 风云唐太宗 */
  '1568898586342',  /* 宋代奇案 */
  '17401381216230', /* 永乐大帝 */
  '16051463620090', /* 纪连海正说纪晓岚 */
  '16026443112280'  /* 蒙曼讲女皇武则天 */
];
const EXCLUDED_CHANNELS = ['推荐', '中国之声', '经济之声', '交通广播'];

/* ── 运行状态（进程内）── */
const cooldowns = new Map();   /* gatewayKey → untilMs */
const caches = new Map();      /* name\x00key → {exp, stale, value} */
const inflight = new Map();    /* reqKey → promise */
const counters = {};           /* op → {ok, fail, rateLimited, timeout, circuit} */
let slotsUsed = 0;
const slotQueue = [];

function resetState() {
  cooldowns.clear();
  caches.clear();
  inflight.clear();
  Object.keys(counters).forEach(function (k) { delete counters[k]; });
  slotsUsed = 0;
  slotQueue.length = 0;
}

function bump(op, field) {
  const c = counters[op] || (counters[op] = { ok: 0, fail: 0, rateLimited: 0, timeout: 0, circuit: 0 });
  c[field] = (c[field] || 0) + 1;
}
function countersSnapshot() {
  const out = {};
  Object.keys(counters).forEach(function (k) { out[k] = Object.assign({}, counters[k]); });
  return out;
}

/* ── 错误 ── */
function makeErr(code, message, status, extra) {
  const e = new Error(message || '云听接口失败');
  e.code = code || 'yting';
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
    timeoutMs: o.timeoutMs || TIMEOUT_MS
  };
}

/* ── 签名 ── */
function md5(s) {
  return crypto.createHash('md5').update(s, 'utf8').digest('hex').toUpperCase();
}
function normalizeParams(params) {
  const out = {};
  if (!params || typeof params !== 'object') return out;
  Object.keys(params).sort().forEach(function (k) {
    const v = params[k];
    if (v == null || v === '') return;
    out[k] = String(v);
  });
  return out;
}
/* GET：参数按 key 升序拼 k=v&...，末尾追加 &timestamp=&key=；无参时签名串为 timestamp=…&key=… */
function signGet(params, ts, key) {
  const p = normalizeParams(params);
  const base = Object.keys(p).sort().map(function (k) { return k + '=' + p[k]; }).join('&');
  return md5((base ? base + '&' : '') + 'timestamp=' + ts + '&key=' + key);
}
/* POST：直接对实际发送的原始 JSON 字节串加时间戳拼接签名 */
function signRaw(raw, ts, key) {
  return md5(String(raw) + '&timestamp=' + ts + '&key=' + key);
}

/* ── 开关 / 配置 ── */
function readSetting(store, key, def) {
  try {
    if (!store || typeof store.get !== 'function') return def;
    const v = store.get(key, undefined);
    return v === undefined || v === null ? def : v;
  } catch (e) { return def; }
}
function enabledOf(store) {
  const v = readSetting(store, KEY_ENABLED, '1');
  return !(v === '0' || v === 0 || v === false || v === 'false' || v === 'off');
}
function gatewayOf(store) {
  const v = String(readSetting(store, KEY_GATEWAY, 'cms') || '').trim().toLowerCase();
  return v === 'biz' || v === 'auto' ? v : 'cms';
}
/* 网关实际配置：biz 的 origin 随 online:yting:gateway 切换（cms/auto=ytmsout，biz=ytmsotherout），
   key 可被 online:yting:key:<gw> 覆盖 */
function gatewayCfg(store, gw) {
  const base = GATEWAYS[gw];
  if (!base) throw makeErr('invalid_gateway', '云听网关配置无效', 500);
  const cfg = { origin: base.origin, key: base.key, headers: Object.assign({}, base.headers) };
  if (gw === 'biz' && base.altOrigin && gatewayOf(store) === 'biz') cfg.origin = base.altOrigin;
  const override = String(readSetting(store, KEY_PREFIX + gw, '') || '').trim();
  if (override) cfg.key = override;
  return cfg;
}
function featuredIdsOf(store) {
  const raw = readSetting(store, KEY_ALBUMS, null);
  const list = raw == null ? DEFAULT_FEATURED.slice() : String(raw).split(/[,，\s]+/);
  const out = [];
  const seen = {};
  list.forEach(function (s) {
    const id = String(s || '').trim().replace(/^yting:/, '');
    if (!/^[1-9][0-9]{0,18}$/.test(id) || seen[id]) return;
    seen[id] = 1;
    out.push(id);
  });
  return out.slice(0, 30);
}

/* ── 并发信号量（单批并发 ≤ 12）── */
function acquireSlot() {
  if (slotsUsed < MAX_CONCURRENCY) { slotsUsed++; return Promise.resolve(); }
  return new Promise(function (resolve) { slotQueue.push(resolve); });
}
function releaseSlot() {
  const next = slotQueue.shift();
  if (next) { next(); return; }
  slotsUsed = Math.max(0, slotsUsed - 1);
}

/* ── 缓存（LRU 240，支持 SWR 短窗口）── */
function cacheGet(nowMs, name, key) {
  const k = name + '\x00' + key;
  const e = caches.get(k);
  if (!e) return null;
  if (e.exp <= nowMs && e.stale <= nowMs) { caches.delete(k); return null; }
  return e;
}
function cacheSet(nowMs, name, key, ttl, value) {
  const k = name + '\x00' + key;
  caches.delete(k);
  caches.set(k, { exp: nowMs + ttl, stale: nowMs + ttl + STALE_MS, value: value });
  while (caches.size > CACHE_MAX) caches.delete(caches.keys().next().value);
  return value;
}

/* ── 传输 ── */
function parseRetryAfterMs(v) {
  if (!v) return 0;
  const n = Number(v);
  if (Number.isFinite(n) && n > 0) return n * 1000;
  const t = Date.parse(v);
  if (Number.isFinite(t)) return Math.max(0, t - Date.now());
  return 0;
}
function headerOf(res, name) {
  try {
    if (res && res.headers && typeof res.headers.get === 'function') return res.headers.get(name) || '';
    if (res && res.headers && res.headers[name.toLowerCase()] != null) return String(res.headers[name.toLowerCase()]);
  } catch (e) {}
  return '';
}
function setCooldown(gwKey, ms, nowMs) {
  const until = nowMs + Math.max(1000, ms || COOLDOWN_MS);
  const prev = cooldowns.get(gwKey) || 0;
  if (until > prev) cooldowns.set(gwKey, until);
  return until - nowMs;
}
async function fetchWithTimeout(env, url, init) {
  if (!env.fetchImpl) throw makeErr('network', '网络模块不可用', 502);
  let timer = null;
  let ctl = null;
  try { if (typeof AbortController === 'function') ctl = new AbortController(); } catch (e) {}
  const timeout = new Promise(function (_, rej) {
    timer = setTimeout(function () {
      if (ctl) { try { ctl.abort(); } catch (e) {} }
      rej(retryableErr(makeErr('timeout', '请求失败或超时', 504)));
    }, env.timeoutMs);
  });
  const o = Object.assign({ redirect: 'manual' }, init || {});
  if (ctl) o.signal = ctl.signal;
  const run = Promise.resolve().then(function () { return env.fetchImpl(url, o); }).catch(function (e) {
    if (e && e.retryable) throw e;
    throw retryableErr(makeErr('network', '请求失败或超时', 502));
  });
  try {
    return await Promise.race([run, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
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

function buildUrl(origin, path, params) {
  const u = new URL(origin + path);
  const p = normalizeParams(params);
  Object.keys(p).sort().forEach(function (k) { u.searchParams.set(k, p[k]); });
  return u.toString();
}

async function attempt(store, gw, method, path, payload, env) {
  const cfg = gatewayCfg(store, gw);
  const ts = String(env.now());
  const headers = Object.assign({ 'Accept': 'application/json' }, cfg.headers);
  let url = cfg.origin + path;
  let body;
  if (method === 'POST') {
    body = JSON.stringify(payload == null ? {} : payload);
    headers['Content-Type'] = 'application/json';
    headers['timestamp'] = ts;
    headers['sign'] = signRaw(body, ts, cfg.key);
  } else {
    const p = normalizeParams(payload);
    url = buildUrl(cfg.origin, path, p);
    headers['timestamp'] = ts;
    headers['sign'] = signGet(p, ts, cfg.key);
  }
  const res = await fetchWithTimeout(env, url, { method: method, headers: headers, body: body });
  const status = Number(res && res.status) || 0;
  if (status === 429) {
    const wait = setCooldown(gw, parseRetryAfterMs(headerOf(res, 'retry-after')) || COOLDOWN_MS, env.now());
    throw retryableErr(makeErr('rate_limited', '请求过于频繁，请在 ' + Math.ceil(wait / 1000) + ' 秒后重试', 429, { retryAfterMs: wait }));
  }
  if (status === 401) throw makeErr('unauthorized', '云听接口暂不可用（需要登录）', 401);
  if (status === 403) throw makeErr('permission_denied', '云听拒绝了本次请求，请稍后重试', 403);
  if (status >= 300 && status < 400) throw makeErr('rejected', '接口返回重定向（HTTP ' + status + '）', 502);
  if (status >= 500 && status <= 599) throw retryableErr(makeErr('network', '云听服务暂时不可用', 502));
  if (status !== 200) throw makeErr(status >= 400 && status < 500 ? 'rejected' : 'protocol', '接口返回 HTTP ' + status, status >= 400 && status < 500 ? status : 502);
  const cl = Number(headerOf(res, 'content-length'));
  if (Number.isFinite(cl) && cl > MAX_RESPONSE) throw makeErr('response_too_large', '响应超过 2 MiB 上限', 502);
  const buf = await readCapped(res, MAX_RESPONSE);
  if (!buf.length) throw makeErr('invalid_json', '接口响应为空', 502);
  let payloadJson;
  try { payloadJson = JSON.parse(buf.toString('utf8')); } catch (e) { throw makeErr('invalid_json', '接口返回无效 JSON', 502); }
  if (!payloadJson || typeof payloadJson !== 'object' || Array.isArray(payloadJson)) throw makeErr('invalid_json', '接口返回无效 JSON', 502);
  if (payloadJson.code !== undefined && Number(payloadJson.code) !== 0) {
    const code = String(payloadJson.code);
    if (code === '401' || code === '1014') throw makeErr('unauthorized', '云听接口暂不可用（需要登录）', 401, { apiCode: code });
    if (code === '429') {
      const wait = setCooldown(gw, COOLDOWN_MS, env.now());
      throw retryableErr(makeErr('rate_limited', '请求过于频繁，请在 ' + Math.ceil(wait / 1000) + ' 秒后重试', 429, { retryAfterMs: wait }));
    }
    const msg = String(payloadJson.message || payloadJson.msg || '').slice(0, 120);
    const apiErr = makeErr('rejected', '云听拒绝了请求（错误码 ' + code + (msg ? '：' + msg : '') + '）', 502, { apiCode: code });
    apiErr.logged = true;
    throw apiErr;
  }
  return payloadJson;
}

/* 统一请求入口：白名单式内部调用 → 冷却/重试/并发/inflight/脱敏日志。 */
async function request(store, gw, method, path, payload, env, op) {
  const name = op || (method + ' ' + path);
  const nowMs0 = env.now();
  const until = cooldowns.get(gw) || 0;
  if (until > nowMs0) {
    const wait = until - nowMs0;
    bump(name, 'circuit');
    console.log('[yting] ' + name + ' fail code=rate_limited latency=0 cache=miss');
    const ce = makeErr('rate_limited', '请求过于频繁，请在 ' + Math.ceil(wait / 1000) + ' 秒后重试', 429, { retryAfterMs: wait });
    ce.logged = true;
    throw ce;
  }
  const payloadKey = method === 'POST' ? JSON.stringify(payload == null ? {} : payload) : JSON.stringify(normalizeParams(payload));
  const reqKey = gw + '|' + method + '|' + path + '|' + payloadKey;
  const hit = inflight.get(reqKey);
  if (hit) return hit;
  const started = env.now();
  const p = (async function () {
    await acquireSlot();
    let failures = 0;
    try {
      for (;;) {
        const nowMs = env.now();
        const cd = cooldowns.get(gw) || 0;
        try {
          if (cd > nowMs) {
            const wait = cd - nowMs;
            throw retryableErr(makeErr('rate_limited', '请求过于频繁，请在 ' + Math.ceil(wait / 1000) + ' 秒后重试', 429, { retryAfterMs: wait }));
          }
          const r = await attempt(store, gw, method, path, payload, env);
          bump(name, 'ok');
          console.log('[yting] ' + name + ' ok latency=' + Math.max(0, env.now() - started) + 'ms cache=miss');
          return r;
        } catch (e) {
          if (!e || !e.retryable) {
            bump(name, 'fail');
            if (e && e.code === 'timeout') bump(name, 'timeout');
            if (!(e && e.logged)) {
              console.log('[yting] ' + name + ' fail code=' + ((e && e.code) || 'error') + ' latency=' + Math.max(0, env.now() - started) + 'ms cache=miss');
              if (e) e.logged = true;
            }
            throw e;
          }
          if (failures >= MAX_RETRIES) {
            if (e.code === 'rate_limited') {
              bump(name, 'rateLimited');
              console.log('[yting] ' + name + ' fail code=rate_limited latency=' + Math.max(0, env.now() - started) + 'ms cache=miss');
              const re = makeErr('rate_limited', '请求过于频繁，请稍后重试', 429, { retryAfterMs: e.retryAfterMs || 0 });
              re.logged = true;
              throw re;
            }
            if (e.code === 'timeout') bump(name, 'timeout');
            bump(name, 'fail');
            console.log('[yting] ' + name + ' fail code=' + e.code + ' latency=' + Math.max(0, env.now() - started) + 'ms cache=miss');
            const ne = makeErr('network', e.code === 'timeout' ? '请求失败或超时，请稍后重试' : '云听服务暂时不可用', 502);
            ne.logged = true;
            throw ne;
          }
          failures++;
          const backoff = 1000 * Math.pow(2, failures - 1); /* 1s, 2s */
          const delay = Math.max(backoff, e.retryAfterMs || 0);
          await env.sleep(delay);
        }
      }
    } finally {
      releaseSlot();
      inflight.delete(reqKey);
    }
  })();
  inflight.set(reqKey, p);
  return p;
}

/* 缓存门面：fresh 命中直接返回；stale 命中先返回旧值并后台刷新；miss 现取。
   skipCache（refresh=1）绕过读但写回。 */
async function cached(env, store, op, name, key, ttl, skip, fn, opts) {
  const o = opts || {};
  const allowStale = o.stale !== false;
  if (!skip) {
    const e = cacheGet(env.now(), name, key);
    if (e) {
      if (e.exp > env.now()) {
        console.log('[yting] ' + op + ' ok latency=0 cache=hit');
        return e.value;
      }
      if (allowStale && e.stale > env.now()) {
        /* SWR：后台刷新同一 key，失败保留旧值 */
        Promise.resolve().then(fn).then(function (v) {
          cacheSet(env.now(), name, key, ttl, v);
        }, function () {});
        console.log('[yting] ' + op + ' ok latency=0 cache=hit');
        return e.value;
      }
    }
  }
  let val;
  try {
    val = await fn();
  } catch (e) {
    /* 归一化阶段的失败（not_found / paid_content 等）在这里补记失败日志，避免只记 ok 不记 fail */
    if (e && !e.logged) {
      e.logged = true;
      bump(op, 'fail');
      if (e.code === 'timeout') bump(op, 'timeout');
      console.log('[yting] ' + op + ' fail code=' + (e.code || 'error') + ' latency=0 cache=miss');
    }
    throw e;
  }
  cacheSet(env.now(), name, key, ttl, val);
  return val;
}

/* ── 归一化 ── */
function text(v) {
  if (v == null) return '';
  if (typeof v === 'object') return '';
  return String(v);
}
function toInt(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}
function nonNeg(v) {
  const n = toInt(v);
  return n > 0 ? n : 0;
}
function posId(v) {
  const s = String(v == null ? '' : v).trim();
  return /^[1-9][0-9]{0,18}$/.test(s) ? s : '';
}
function cleanText(s, max) {
  return text(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ' ').trim().slice(0, max || 4000);
}
function isRadioHost(host) {
  const h = String(host || '').toLowerCase();
  return h === 'radio.cn' || h.endsWith('.radio.cn');
}
function mediaUrlOf(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s.length > 16384 || /[\x00-\x20]/.test(s)) return '';
  try {
    const u = new URL(s.startsWith('//') ? 'https:' + s : s);
    if (u.username || u.password) return '';
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    if (u.port && u.port !== '80' && u.port !== '443') return '';
    if (!isRadioHost(u.hostname)) return '';
    if (u.protocol === 'http:') u.protocol = 'https:';
    return u.toString();
  } catch (e) { return ''; }
}
function coverOf(raw) {
  return mediaUrlOf(raw);
}
function shareUrlOf(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s.length > 1024 || /[\x00-\x20]/.test(s)) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return '';
    if (u.hostname.toLowerCase() !== 'ytweb.radio.cn') return '';
    return u.toString();
  } catch (e) { return ''; }
}
function paidOfAlbum(row) {
  const r = row && typeof row === 'object' ? row : {};
  return nonNeg(r.feeType) > 0 || nonNeg(r.vipFlag) > 0;
}
function isAllowedMediaUrl(rawUrl) {
  const s = mediaUrlOf(rawUrl);
  return s || '';
}

function albumOf(row) {
  const r = row && typeof row === 'object' ? row : {};
  const id = posId(r.id != null ? r.id : r.albumId);
  const paid = paidOfAlbum(r);
  const ownerId = posId(r.ownerId);
  const ownerName = cleanText(r.ownerNickName, 80);
  const ownerIcon = coverOf(r.ownerIcon);
  const intro = cleanText(r.des != null ? r.des : r.desSimple, 4000);
  const out = {
    id: id,
    title: cleanText(r.albumName != null ? r.albumName : (r.name || r.title), 200),
    artist: ownerName,
    intro: intro,
    richIntro: '',
    cover: coverOf(r.image),
    total: nonNeg(r.singleCount != null ? r.singleCount : (r.childCount != null ? r.childCount : r.total)),
    playCount: nonNeg(r.listenCount),
    subscribeCount: nonNeg(r.subscribeCount),
    score: 0,
    isPaid: paid,
    free: !paid,
    finished: r.endFlag === 1 || r.endFlag === true,
    uid: ownerId,
    categoryId: 0,
    tags: [],
    source: 'yting',
    feeType: nonNeg(r.feeType),
    vipFlag: nonNeg(r.vipFlag),
    price: nonNeg(r.price),
    updateAt: nonNeg(r.updatedTime),
    createdAt: nonNeg(r.createdTime),
    shareUrl: shareUrlOf(r.shareUrl),
    anchor: (ownerId || ownerName || ownerIcon)
      ? { uid: ownerId, nickname: ownerName, avatar: ownerIcon, intro: '', bio: '', verified: false, followers: 0 }
      : null
  };
  return out;
}

function trackOf(row, opts) {
  const r = row && typeof row === 'object' ? row : {};
  const o = opts || {};
  const album = o.album || null;
  const id = posId(r.id != null ? r.id : r.trackId);
  const albumId = posId(r.albumId != null ? r.albumId : (album ? album.id : ''));
  const paid = !!o.paid || !!(album && album.isPaid);
  const hasAudio = !paid && !!(mediaUrlOf(r.playUrlHigh) || mediaUrlOf(r.playUrlLow) || mediaUrlOf(r.playUrlSource));
  const title = cleanText(r.singleName != null ? r.singleName : (r.title != null ? r.title : r.name), 200);
  const cover = coverOf(r.image) || (album ? album.cover : '');
  return {
    id: id,
    trackId: id,
    albumId: albumId,
    albumTitle: album ? album.title : cleanText(r.albumName, 200),
    title: title,
    artist: album ? album.artist : cleanText(r.ownerNickName, 80),
    duration: nonNeg(r.duration),
    cover: cover,
    orderNo: nonNeg(r.sortNo != null ? r.sortNo : (r.index != null ? r.index : o.position)),
    isPaid: paid,
    free: !paid,
    playCount: nonNeg(r.listenCount),
    createdAt: nonNeg(r.publishTime != null ? r.publishTime : r.createdTime),
    hasAudio: hasAudio,
    source: 'yting'
  };
}

/* ── 专辑 / 章节 ── */
function requireId(v, label) {
  const id = posId(v);
  if (!id) throw makeErr('invalid_id', label + ' id 不合法', 400);
  return id;
}

async function album(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  const albumId = requireId(params && (params.albumId != null ? params.albumId : params.id), '专辑');
  return cached(env, store, 'album', 'album', albumId, TTL.album, !!o.skipCache, async function () {
    const res = await request(store, 'biz', 'GET', '/contentBiz/appAlbum/detail', { id: albumId }, env, 'album');
    if (!res.data || typeof res.data !== 'object') throw makeErr('not_found', '专辑不存在或已下架', 404);
    const a = albumOf(res.data);
    if (!a.id) a.id = albumId;
    return a;
  });
}

async function albumTracks(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  const p = params || {};
  const albumId = requireId(p.albumId, '专辑');
  const page = p.page == null || p.page === '' ? 1 : toInt(p.page);
  let pageSize = p.pageSize == null || p.pageSize === '' ? TRACK_PAGE_MAX : toInt(p.pageSize);
  if (page < 1 || page > MAX_PAGE) throw makeErr('invalid_page', '页码无效', 400);
  if (pageSize < 1 || pageSize > TRACK_PAGE_MAX) pageSize = Math.min(TRACK_PAGE_MAX, Math.max(1, pageSize || TRACK_PAGE_MAX));
  const asc = p.asc == null ? true : !(p.asc === false || p.asc === 'false' || p.asc === '0' || p.asc === 0);
  const key = [albumId, page, pageSize, asc ? 1 : 0].join(':');
  return cached(env, store, 'albumTracks', 'albumTracks', key, TTL.albumTracks, !!o.skipCache, async function () {
    let info = null;
    try { info = await album(store, { albumId: albumId }, o); } catch (e) { info = null; }
    const apiPageNo = page - 1;
    const res = await request(store, 'biz', 'GET', '/contentBiz/appSingle/pageByAlbum', {
      albumId: albumId, pageNo: apiPageNo, pageSize: pageSize, sortType: asc ? 0 : 1
    }, env, 'albumTracks');
    const data = res.data;
    /* pageSize>5 或超过末页时上游返回 data:null：归一化为空页，不重试不报错 */
    if (data == null || typeof data !== 'object') {
      return { albumId: albumId, page: page, pageSize: pageSize, total: 0, hasMore: false, ascending: asc, tracks: [] };
    }
    const rows = Array.isArray(data.data) ? data.data : [];
    const total = nonNeg(data.totalNum);
    const totalPage = nonNeg(data.totalPage);
    const albumRef = info || { id: albumId, title: '', artist: '', cover: '', isPaid: false };
    const tracks = [];
    const seen = {};
    rows.forEach(function (row, idx) {
      if (!row || typeof row !== 'object') return;
      const t = trackOf(row, { album: albumRef, position: asc ? (apiPageNo * pageSize + idx + 1) : undefined });
      if (!t.id || seen[t.id]) return;
      seen[t.id] = 1;
      tracks.push(t);
    });
    const hasMore = !!(rows.length && (totalPage ? (apiPageNo + 1 < totalPage) : (page * pageSize < total)));
    return {
      albumId: albumId, page: page, pageSize: pageSize,
      total: total || tracks.length, hasMore: hasMore, ascending: asc, tracks: tracks
    };
  });
}

async function track(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  const trackId = requireId(params && (params.trackId != null ? params.trackId : params.id), '声音');
  return cached(env, store, 'track', 'track', trackId, TTL.track, !!o.skipCache, async function () {
    const res = await request(store, 'biz', 'GET', '/contentBiz/appSingle/detail/' + trackId, null, env, 'track');
    if (!res.data || typeof res.data !== 'object') throw makeErr('not_found', '声音不存在或已下架', 404);
    const info = res.data;
    const albumId = posId(info.albumId);
    let albumRef = null;
    if (albumId) { try { albumRef = await album(store, { albumId: albumId }, o); } catch (e) { albumRef = null; } }
    const t = trackOf(info, { album: albumRef });
    if (!t.id) t.id = trackId;
    if (!t.trackId) t.trackId = trackId;
    return t;
  });
}

/* 音频地址：专辑级付费门禁 + 高→低→源档位回退；30s 短缓存，不走 SWR */
function isValidMediaUrl(rawUrl) {
  return mediaUrlOf(rawUrl);
}

async function fetchSingleMediaInfo(store, trackId, env) {
  const res = await request(store, 'biz', 'GET', '/contentBiz/appSingle/detail/' + trackId, null, env, 'url');
  if (!res.data || typeof res.data !== 'object') throw makeErr('not_found', '声音不存在或已下架', 404);
  return res.data;
}

function pickMedia(info, requested) {
  const ladder = [];
  const src = mediaUrlOf(info.playUrlHigh);
  const low = mediaUrlOf(info.playUrlLow);
  const plain = mediaUrlOf(info.playUrlSource);
  if (requested === 'high' && src) ladder.push(['high', src]);
  else if (requested === 'low' && low) ladder.push(['low', low]);
  else if (requested === 'source' && plain) ladder.push(['source', plain]);
  else {
    if (src) ladder.push(['high', src]);
    if (low) ladder.push(['low', low]);
    if (plain) ladder.push(['source', plain]);
  }
  return ladder.length ? { url: ladder[0][1], quality: ladder[0][0] } : null;
}

async function url(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  const p = params || {};
  const trackId = requireId(p.trackId != null ? p.trackId : p.id, '声音');
  const requested = String(p.quality || 'auto');
  if (['auto', 'high', 'low', 'source'].indexOf(requested) < 0) throw makeErr('invalid_quality', '音质设置无效', 400);
  const key = trackId + ':' + requested;
  return cached(env, store, 'url', 'url', key, TTL.url, !!o.skipCache, async function () {
    const info = await fetchSingleMediaInfo(store, trackId, env);
    const albumId = posId(info.albumId);
    let albumRef = null;
    if (albumId) {
      /* 付费门禁：专辑 feeType/vipFlag 任一 >0 即整张专辑不解析直链；专辑信息取不到时保守拒绝（原样上抛） */
      albumRef = await album(store, { albumId: albumId }, o);
      if (albumRef.isPaid) throw makeErr('paid_content', '该内容为付费或 VIP 内容，暂不支持播放', 403);
    } else if (nonNeg(info.price) > 0 || nonNeg(info.auditionFlag) > 0) {
      throw makeErr('paid_content', '该内容为付费或 VIP 内容，暂不支持播放', 403);
    }
    const picked = pickMedia(info, requested);
    if (!picked) throw makeErr('no_audio', '该节目暂无可用音频', 404);
    const t = trackOf(info, { album: albumRef });
    if (!t.id) t.id = trackId;
    if (!t.trackId) t.trackId = trackId;
    return { url: picked.url, quality: picked.quality, expiresAt: 0, track: t };
  }, { stale: false });
}

/* 反代用：与 url 相同的校验（直链 host 必须 *.radio.cn） */
async function resolveStreamUrl(store, params, opts) {
  const r = await url(store, params, opts);
  const media = isValidMediaUrl(r.url);
  if (!media) throw makeErr('invalid_media', '不受支持的音频来源', 502);
  return { url: media, quality: r.quality, expiresAt: r.expiresAt || 0, track: r.track };
}

/* ── 精选白名单 ── */
async function featured(store, opts) {
  const o = opts || {};
  const env = envOf(o);
  const ids = featuredIdsOf(store);
  const key = ids.join(',');
  return cached(env, store, 'featured', 'featured', key, TTL.featured, !!o.skipCache, async function () {
    const out = [];
    let cursor = 0;
    async function worker() {
      while (cursor < ids.length) {
        const id = ids[cursor++];
        try {
          const a = await album(store, { albumId: id }, o);
          if (a && a.id) out.push(a);
        } catch (e) { /* 单个专辑失败不拖垮精选 */ }
      }
    }
    const workers = [];
    for (let i = 0; i < Math.min(4, ids.length); i++) workers.push(worker());
    await Promise.all(workers);
    const order = {};
    ids.forEach(function (id, i) { order[id] = i; });
    out.sort(function (a, b) { return (order[a.id] || 0) - (order[b.id] || 0); });
    return { albums: out, total: out.length };
  });
}

/* ── 频道 / 布局（/publish/*）── */
async function channels(store, opts) {
  const o = opts || {};
  const env = envOf(o);
  return cached(env, store, 'channels', 'channels', 'v1', TTL.channels, !!o.skipCache, async function () {
    const res = await request(store, 'publish', 'POST', '/publish/v1/menu/queryMenuLayerList', {
      menuRegionList: [], regionCode: REGION_CODE, navigatorId: 1
    }, env, 'channels');
    const data = res.data || {};
    const layers = Array.isArray(data.layerList) ? data.layerList : [];
    const items = [];
    const seen = {};
    layers.forEach(function (layer) {
      const list = Array.isArray(layer && layer.menuList) ? layer.menuList : [];
      list.forEach(function (m) {
        if (!m || typeof m !== 'object') return;
        const mt = toInt(m.menuType);
        const name = cleanText(m.menuName, 40);
        const id = posId(m.id);
        if (!id || !name || seen[id]) return;
        if (mt !== 1 && mt !== 7) return;
        if (EXCLUDED_CHANNELS.indexOf(name) >= 0) return;
        seen[id] = 1;
        items.push({
          id: id,
          title: name,
          name: name,
          menuType: mt,
          sortNo: nonNeg(m.sortNo),
          cover: coverOf(m.previewImage)
        });
      });
    });
    items.sort(function (a, b) { return (a.sortNo - b.sortNo) || 0; });
    return { channels: items, regionCode: REGION_CODE };
  });
}

function layoutKindOf(styleCode, actionType) {
  const s = String(styleCode || '');
  if (/func_circle/i.test(s)) return 'circles';
  if (/banner/i.test(s)) return 'banner';
  if (/Horse-Race-Lamp/i.test(s)) return 'row1';
  if (/2rNc/i.test(s)) return 'row2';
  if (/Nr3c/i.test(s)) return 'grid';
  if (/image_mini/i.test(s)) return 'row1';
  if (/3r1c/i.test(s) || /1rNc/i.test(s)) return 'gridAlb';
  return 'grid';
}
function layoutItemOf(it) {
  const r = it && typeof it === 'object' ? it : {};
  const act = toInt(r.actionType);
  const title = cleanText(r.title, 200);
  const image = coverOf(r.image);
  const sub = cleanText(r.secondTitle, 200);
  if (act === 1) {
    const id = posId(r.contentId);
    if (!id) return null;
    return {
      kind: 'album', actionType: act, id: id, title: title, sub: sub, image: image,
      total: nonNeg(r.itemCount), playCount: nonNeg(r.listenCount),
      finished: r.endFlag === 1 || r.endFlag === true
    };
  }
  if (act === 3) {
    const id = posId(r.contentId);
    if (!id) return null;
    const albumId = posId(r.parentId != null ? r.parentId : r.secondContentId);
    return {
      kind: 'single', actionType: act, id: id, albumId: albumId, title: title,
      albumTitle: sub, duration: nonNeg(r.duration), image: image,
      playCount: nonNeg(r.listenCount), createdAt: nonNeg(r.publishTime)
    };
  }
  if (act === 177) {
    const id = posId(r.contentId);
    if (!id) return null;
    return { kind: 'series', actionType: act, id: id, title: title, sub: sub, image: image };
  }
  return { kind: 'link', actionType: act, id: posId(r.contentId), title: title, sub: sub, image: image };
}

async function layout(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  const p = params || {};
  const menuId = requireId(p.menuId, '频道');
  const pageNo = p.pageNo == null || p.pageNo === '' ? 0 : toInt(p.pageNo);
  if (pageNo < 0 || pageNo > 20) throw makeErr('invalid_page', '页码无效', 400);
  const key = menuId + ':' + pageNo;
  return cached(env, store, 'layout', 'layout', key, TTL.layout, !!o.skipCache, async function () {
    const res = await request(store, 'publish', 'POST', '/publish/layout/queryLayoutPageByPo', {
      menuGroupFlag: 0, showList: [], regionCode: REGION_CODE, pageNo: pageNo, menuId: menuId, dislikeList: [], clickList: []
    }, env, 'layout');
    const data = res.data || {};
    const rows = Array.isArray(data.data) ? data.data : [];
    const modules = [];
    rows.forEach(function (mod) {
      if (!mod || typeof mod !== 'object') return;
      const pv = (mod.plateVo && typeof mod.plateVo === 'object') ? mod.plateVo : {};
      const styleCode = cleanText(pv.styleCode, 120);
      let kind = layoutKindOf(styleCode);
      const rawItems = Array.isArray(pv.plateContentList) ? pv.plateContentList : [];
      let items = rawItems.map(layoutItemOf).filter(Boolean);
      if (kind === 'circles' || kind === 'banner') {
        items = items.filter(function (x) { return x.kind === 'series' || x.kind === 'album' || x.kind === 'single'; });
      } else if (kind === 'row1' || kind === 'row2') {
        items = items.filter(function (x) { return x.kind === 'album' || x.kind === 'single'; });
      } else {
        items = items.filter(function (x) { return x.kind === 'album' || x.kind === 'single'; });
      }
      const cap = kind === 'circles' ? 12 : (kind === 'banner' ? 6 : (kind === 'row1' ? 8 : 12));
      items = items.slice(0, cap);
      if (!items.length) return;
      modules.push({
        id: cleanText(mod.id, 40),
        title: cleanText(pv.title || mod.layoutName, 80),
        styleCode: styleCode,
        kind: kind,
        items: items
      });
    });
    const total = nonNeg(data.totalNum);
    const totalPage = nonNeg(data.totalPage);
    const apiPageNo = data.pageNo != null ? toInt(data.pageNo) : pageNo;
    return {
      menuId: menuId, pageNo: apiPageNo, total: total,
      hasMore: !!(totalPage && apiPageNo + 1 < totalPage),
      modules: modules
    };
  });
}

/* ── 合集（/series/*）── */
async function series(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  const seriesId = requireId(params && (params.seriesId != null ? params.seriesId : params.id), '合集');
  return cached(env, store, 'series', 'series', seriesId, TTL.series, !!o.skipCache, async function () {
    const res = await request(store, 'series', 'POST', '/series/series/detail', { seriesId: seriesId }, env, 'series');
    const d = res.data;
    if (!d || typeof d !== 'object') throw makeErr('not_found', '合集不存在或已下架', 404);
    return {
      id: posId(d.id) || seriesId,
      title: cleanText(d.name, 200),
      intro: cleanText(d.desSimple, 2000),
      cover: coverOf(d.image),
      coverBack: coverOf(d.imageBack),
      listenCount: nonNeg(d.listenCount),
      finished: d.endFlag === 1 || d.endFlag === true,
      shareUrl: shareUrlOf(d.shareUrl),
      createdAt: nonNeg(d.createdTime),
      updatedAt: nonNeg(d.updatedTime),
      source: 'yting'
    };
  });
}

async function seriesSubjects(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  const seriesId = requireId(params && (params.seriesId != null ? params.seriesId : params.id), '合集');
  return cached(env, store, 'seriesSubjects', 'seriesSubjects', seriesId, TTL.seriesSubjects, !!o.skipCache, async function () {
    const res = await request(store, 'series', 'GET', '/series/seriesSubject/getSubjectListBySeriesId', { seriesId: seriesId }, env, 'seriesSubjects');
    const rows = Array.isArray(res.data) ? res.data : [];
    return rows.map(function (r) {
      if (!r || typeof r !== 'object') return null;
      const name = cleanText(r.name, 60);
      if (!name) return null;
      return { id: posId(r.id) || String(r.id == null ? '' : r.id).trim(), name: name, sort: nonNeg(r.sort), level: nonNeg(r.level) };
    }).filter(Boolean);
  });
}

async function seriesItems(store, params, opts) {
  const o = opts || {};
  const env = envOf(o);
  const p = params || {};
  const seriesId = requireId(p.seriesId != null ? p.seriesId : p.id, '合集');
  const page = p.page == null || p.page === '' ? 1 : toInt(p.page);
  if (page < 1 || page > MAX_PAGE) throw makeErr('invalid_page', '页码无效', 400);
  const subjectId = p.firstSubjectId == null ? '' : String(p.firstSubjectId).trim();
  if (subjectId && !/^[0-9]{1,22}$/.test(subjectId)) throw makeErr('invalid_id', '子分类 id 不合法', 400);
  const apiPageNo = page - 1;
  const key = [seriesId, page, subjectId].join(':');
  return cached(env, store, 'seriesItems', 'seriesItems', key, TTL.seriesItems, !!o.skipCache, async function () {
    const body = { seriesId: seriesId, pageNo: apiPageNo };
    if (subjectId) body.firstSubjectId = subjectId;
    const res = await request(store, 'series', 'POST', '/series/seriesSubjectContent/querySubjectContentPage', body, env, 'seriesItems');
    const data = res.data;
    if (data == null || typeof data !== 'object') {
      return { seriesId: seriesId, page: page, pageSize: 20, total: 0, hasMore: false, items: [] };
    }
    const rows = Array.isArray(data.data) ? data.data : [];
    const items = [];
    const seen = {};
    rows.forEach(function (r) {
      if (!r || typeof r !== 'object') return;
      if (toInt(r.actionType) !== 1) return;
      const id = posId(r.contentId);
      if (!id || seen[id]) return;
      seen[id] = 1;
      items.push({
        id: id,
        title: cleanText(r.title, 200),
        artist: '',
        intro: cleanText(r.secondTitle, 400),
        cover: coverOf(r.image),
        total: nonNeg(r.singleCount),
        playCount: nonNeg(r.listenCount),
        subscribeCount: 0,
        score: 0,
        isPaid: false,
        free: true,
        finished: false,
        uid: '',
        categoryId: 0,
        tags: [],
        source: 'yting',
        anchor: null
      });
    });
    const total = nonNeg(data.totalNum);
    const totalPage = nonNeg(data.totalPage);
    const apiP = data.pageNo != null ? toInt(data.pageNo) : apiPageNo;
    const pageSize = nonNeg(data.pageSize) || 20;
    return {
      seriesId: seriesId, page: page, pageSize: pageSize,
      total: total || items.length,
      hasMore: !!(rows.length && (totalPage ? (apiP + 1 < totalPage) : (page * pageSize < total))),
      items: items
    };
  });
}

/* ── 专辑 ID / 分享链接解析（仅限白名单）── */
function albumIdFromInput(input) {
  const s = String(input == null ? '' : input).trim();
  if (!s || s.length > 2048) return '';
  if (/^[1-9][0-9]{0,18}$/.test(s)) return s;
  if (/^yting:[1-9][0-9]{0,18}$/.test(s)) return s.slice(6);
  if (/[\x00-\x20]/.test(s)) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    const h = u.hostname.toLowerCase();
    if (!(h === 'ytweb.radio.cn' || h === 'www.radio.cn' || h === 'radio.cn')) return '';
    const col = u.searchParams.get('columnId') || u.searchParams.get('columnid');
    if (col && /^[1-9][0-9]{0,18}$/.test(col)) return col;
    return '';
  } catch (e) { return ''; }
}
async function resolveAlbum(store, params, opts) {
  const input = params && (params.input != null ? params.input : params.q);
  const albumId = albumIdFromInput(input);
  if (!albumId) throw makeErr('invalid_album_id', '请输入云听专辑 ID 或官方分享链接', 400);
  const a = await album(store, { albumId: albumId }, opts);
  return Object.assign({ albumId: albumId }, a);
}

/* ── 站内搜索：仅按已配置的精选专辑名筛选，不做全站搜索 ── */
async function searchAlbums(store, params, opts) {
  const q = String((params && (params.q != null ? params.q : params.kw)) || '').trim().toLowerCase();
  if (!q) return { albums: [], total: 0 };
  const f = await featured(store, opts);
  const albums = (f && f.albums ? f.albums : []).filter(function (a) {
    return String(a.title || '').toLowerCase().indexOf(q) >= 0 || String(a.artist || '').toLowerCase().indexOf(q) >= 0;
  });
  return { albums: albums, total: albums.length };
}

/* ── 状态 / 探针 ── */
function status(store, opts) {
  const o = opts || {};
  const env = envOf(o);
  const nowMs = env.now();
  const cds = {};
  cooldowns.forEach(function (until, k) {
    if (until > nowMs) cds[k] = Math.ceil((until - nowMs) / 1000);
  });
  return {
    enabled: enabledOf(store),
    source: 'yting',
    gateway: gatewayOf(store),
    legacy: readSetting(store, KEY_LEGACY, '0') === '1',
    featuredCount: featuredIdsOf(store).length,
    counters: countersSnapshot(),
    cooldowns: cds,
    cacheSize: caches.size
  };
}

async function probe(store, opts) {
  const o = opts || {};
  const out = { enabled: enabledOf(store), gateway: gatewayOf(store), ok: false, error: '' };
  const sample = '16256411037870';
  try {
    const a = await album(store, { albumId: sample }, o);
    out.album = { id: a.id, title: a.title, isPaid: a.isPaid, total: a.total, cover: !!a.cover };
    out.ok = true;
  } catch (e) {
    out.error = (e && e.message) || '专辑探针失败';
  }
  return out;
}

module.exports = {
  GATEWAYS, KEY_ENABLED, KEY_ALBUMS, KEY_LEGACY, KEY_GATEWAY, DEFAULT_FEATURED, TTL,
  enabledOf, gatewayOf, signGet, signRaw, sign: signGet,
  album, albumTracks, track, url, resolveStreamUrl, isValidMediaUrl, isAllowedMediaUrl, isAllowedCdn: isAllowedMediaUrl,
  featured, channels, layout, series, seriesSubjects, seriesItems,
  albumIdFromInput, resolveAlbum, searchAlbums, status, probe,
  _internals: {
    request, attempt, normalizeParams, envOf, resetState, cooldowns, caches, inflight, counters,
    albumOf, trackOf, coverOf, shareUrlOf, paidOfAlbum, mediaUrlOf,
    layoutKindOf, layoutItemOf, pickMedia, cacheGet, cacheSet, setCooldown,
    buildUrl, readCapped, parseRetryAfterMs, signGet, signRaw, TRACK_PAGE_MAX, MAX_RESPONSE, TIMEOUT_MS, MAX_RETRIES, MAX_CONCURRENCY
  }
};
