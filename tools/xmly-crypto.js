'use strict';
/* ── xmly-crypto.js · 喜马拉雅移动端协议原语（Node 重新实现，不复制 XMPlus Dart 源码）──
 *
 * 参考 teikengstudio/XMPlus（AGPL-3.0-or-later）的 lib/api/xmly_crypto.dart、
 * xmly_login.dart 与 lib/models/xmly_models.dart 的协议语义：
 *   - x-tk 票据：TAC + base64url(payload ‖ sha256(payload‖'TAC'‖材料‖suffix))
 *   - AES-128-ECB + PKCS7：声音详情/播放地址加密，base64url 每 76 字符换行
 *   - 活动签名：key=value& 排序 + material → ascii 小写 → md5
 *   - 登录签名：key=value& 排序 → 大写 → + salt → sha1
 *   - 手机号 RSA/ECB/PKCS1 v1.5（1024 位）
 * 所有随机与时间都可注入，方便单测拿黄金向量。
 */

const crypto = require('node:crypto');

function hexToBuf(hex) { return Buffer.from(String(hex), 'hex'); }

const TICKET_MATERIAL = hexToBuf('b0b1a8ac34e66efa95c7f4157cf8b6ba33dfc2075e41fb964f2e12dcaa');
const ACTIVITY_MATERIAL = 'q35435432sadks2i3546p2ndkcaqiwurhqfebt4kn';
const REWARD_SALT = '0ab3443b71834b33be675af744d76ef0aaa74cd2b60c4b67';
const PLAY_KEY = hexToBuf('bf56792c145e706d1dd26c04feba6a8c');
const DURATION_KEY = Buffer.from('jkq1hsksjxg4mf2y', 'utf8');
const LOGIN_SALT = 'MOBILE-V1-PRODUCT-7D74899B338B4F348E2383970CC09991E8E8D8F2BC744EF0BEE94D76D718C089';
const LOGIN_MODULUS_HEX = '9585a4773abeecb949701d49762f2dfab9599ba19dfe1e1a2fa200e32e0444f42' +
  '6da528912d9ea8669515f6f1014c454e1343b97abf7c10fe49d520a6999c66b230e0730c3f802d1' +
  '36a892501ff2b13d699b5c7ecbbfef428ac36d3d83a5bd627f18746a7fdc774c12a38de2760a3b95' +
  'c653c10d7eb7f84722976251f649556b';
const LOGIN_EXPONENT = 65537;
const CAPTCHA_ID = '3723312ce42a04b5c0b40e605a882037';
const CAPTCHA_FIELDS = ['captcha_id', 'lot_number', 'pass_token', 'gen_time', 'captcha_output'];

const UID_RE = /^[1-9][0-9]{0,19}$/;
const TOKEN_RE = /^[A-Za-z0-9._~+/=\-]{1,8192}$/;
const DEVICE_RE = /^[A-Za-z0-9_.:\-]{1,128}$/;
const MOBILE_RE = /^\+?[0-9]{6,18}$/;
const CODE_RE = /^[0-9]{4,8}$/;
const CHALLENGE_RE = /^[A-Za-z0-9_-]{1,128}$/;

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

function md5Hex(data) {
  return crypto.createHash('md5').update(data).digest('hex');
}
function sha1Hex(data) {
  return crypto.createHash('sha1').update(data).digest('hex');
}
function sha256(data) {
  return crypto.createHash('sha256').update(data).digest();
}

/* ── 标识与凭据 ── */
function isUid(v) { return UID_RE.test(String(v == null ? '' : v)); }
function isToken(v) { return TOKEN_RE.test(String(v == null ? '' : v)); }
function isDeviceId(v) { return DEVICE_RE.test(String(v == null ? '' : v)); }
function isMobile(v) { return MOBILE_RE.test(String(v == null ? '' : v)); }
function isSmsCode(v) { return CODE_RE.test(String(v == null ? '' : v)); }
function isChallengeId(v) { return CHALLENGE_RE.test(String(v == null ? '' : v)); }
function isCaptchaField(v) { return typeof v === 'string' && /^[\x21-\x7e]{1,8192}$/.test(v); }

function uuidV4(random) {
  const b = Buffer.from(random ? random(16) : crypto.randomBytes(16));
  if (b.length !== 16) throw fail('invalid_uuid', '随机字节长度无效');
  b[6] = (b[6] & 15) | 64;
  b[8] = (b[8] & 63) | 128;
  const h = b.toString('hex');
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
}

function challengeId(random) {
  const b = random ? Buffer.from(random(32)) : crypto.randomBytes(32);
  return b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/* 把 uid 与原始 token 合成为 XMPlus 的 `uid&token` 形式 */
function combineToken(uid, rawToken) {
  const u = String(uid == null ? '' : uid).trim();
  const t = String(rawToken == null ? '' : rawToken).trim();
  const full = u + '&' + t;
  if (!isUid(u) || !isToken(t)) throw fail('invalid_credentials', '账号凭据必须是数字 UID 与登录令牌');
  return full;
}

/* 凭据对象：{ uid, token(原始 token), deviceId } → 组合 token */
function tokenOf(creds) {
  const c = creds || {};
  const raw = String(c.token == null ? '' : c.token).trim().replace(/^1&_token=/, '');
  const uid = String(c.uid == null ? '' : c.uid).trim() || (raw.indexOf('&') > 0 ? raw.split('&')[0] : '');
  const t = raw.indexOf('&') > 0 && raw.split('&')[0] === uid ? raw.slice(uid.length + 1) : raw;
  if (!isUid(uid) || !isToken(t)) throw fail('invalid_credentials', '账号凭据必须是数字 UID 与登录令牌');
  const deviceId = String(c.deviceId == null ? '' : c.deviceId).trim();
  if (!isDeviceId(deviceId)) throw fail('invalid_credentials', '请填写原设备 ID');
  return { uid: uid, token: uid + '&' + t, deviceId: deviceId };
}

function cookieHeader(creds) {
  const t = tokenOf(creds);
  return '1&_token=' + t.token + '; 1&_device=android&' + t.deviceId +
    '&3.4.10; channel=and-f5; impl=com.ximalaya.ting.lite; appid=1463';
}

/* 解析导入的凭据：支持 `uid&token`、JSON `{token, deviceId}`、完整 Cookie 文本 */
function parseCredentialInput(input, deviceId) {
  let value = input;
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) throw fail('invalid_credentials', '请填写登录凭据');
    if (text.charAt(0) === '{') {
      try { value = JSON.parse(text); } catch (e) { throw fail('invalid_credentials', '登录信息 JSON 格式错误'); }
    } else if (text.indexOf('1&_token=') >= 0) {
      const map = {};
      const re = /(?:^|[;:\s"'`])1&_(token|device)\s*=\s*([^;\s"'`\\,]+)/g;
      let m;
      while ((m = re.exec(text))) {
        const k = m[1];
        if (Object.prototype.hasOwnProperty.call(map, k) && map[k] !== m[2]) {
          throw fail('invalid_credentials', '包含多组登录信息，请只保留一个账号的 Cookie');
        }
        map[k] = m[2];
      }
      let dev = deviceId;
      if (!dev && map.device) {
        const fields = map.device.split('&');
        if (fields.length > 1) dev = fields[1];
      }
      value = { token: map.token || '', deviceId: dev || '' };
    } else {
      value = { token: text, deviceId: deviceId || '' };
    }
  }
  if (!value || typeof value !== 'object') throw fail('invalid_credentials', '登录信息格式错误');
  let map = value;
  if (map.xmly && typeof map.xmly === 'object') map = map.xmly;
  if (map.config && typeof map.config === 'object') map = map.config;
  const headers = (map.headers && typeof map.headers === 'object') ? map.headers : {};
  const cookie = headers.cookie || headers.Cookie || map.cookie;
  let token = map.token;
  let dev = map.device_id || map.deviceId || deviceId;
  if (typeof cookie === 'string') {
    const parts = {};
    const re = /(?:^|[;:\s"'`])1&_(token|device)\s*=\s*([^;\s"'`\\,]+)/g;
    let m;
    while ((m = re.exec(cookie))) {
      const k = m[1];
      if (Object.prototype.hasOwnProperty.call(parts, k) && parts[k] !== m[2]) {
        throw fail('invalid_credentials', '包含多组登录信息，请只保留一个账号的 Cookie');
      }
      parts[k] = m[2];
    }
    if (token == null) token = parts.token;
    if (!dev && parts.device) {
      const fields = parts.device.split('&');
      if (fields.length > 1) dev = fields[1];
    }
  }
  if (typeof token !== 'string' || typeof dev !== 'string' || !token || !dev) {
    throw fail('invalid_credentials', '缺少账号令牌或原设备 ID');
  }
  const full = token.trim().replace(/^1&_token=/, '');
  const m = /^([1-9][0-9]{0,19})&([A-Za-z0-9._~+/=\-]{1,8192})$/.exec(full);
  if (!m) throw fail('invalid_credentials', '账号凭据必须是数字 UID 与登录令牌');
  if (!isDeviceId(dev)) throw fail('invalid_credentials', '请填写原设备 ID');
  return { uid: m[1], token: m[2], deviceId: dev.trim() };
}

/* ── x-tk 票据 ── */
function freshTicket(creds, options) {
  const o = options || {};
  const c = tokenOf(creds);
  const identity = crypto.createHash('md5').update(c.uid + '|' + c.deviceId, 'utf8').digest();
  const uuid = Buffer.from(o.random ? o.random(16) : crypto.randomBytes(16));
  if (uuid.length !== 16) throw fail('invalid_uuid', '随机字节长度无效');
  uuid[6] = (uuid[6] & 15) | 64;
  uuid[8] = (uuid[8] & 63) | 128;
  const seconds = Math.floor(Number(o.nowMs != null ? o.nowMs : Date.now()) / 1000) >>> 0;
  const payload = Buffer.alloc(4 + 16 + 16);
  payload.writeUInt32BE(seconds >>> 0, 0);
  identity.copy(payload, 4);
  for (let i = 0; i < 16; i++) payload[20 + i] = uuid[i] ^ identity[i];
  const attrs = o.attributes != null ? o.attributes : ('b=lite&s=lite_track_play_url&&u=' + c.uid);
  const suffix = Buffer.from('com.ximalaya.ting.lite!1.3.24!3.4.10.3!' + attrs, 'utf8');
  const digest = crypto.createHash('sha256')
    .update(Buffer.concat([payload, Buffer.from('TAC', 'ascii'), TICKET_MATERIAL, suffix]))
    .digest();
  const b64 = Buffer.concat([payload, digest, suffix]).toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  return 'TAC' + b64;
}

/* ── AES-128-ECB（PKCS7）── */
function aesKeyBuf(key) {
  if (Buffer.isBuffer(key)) return key;
  if (Array.isArray(key)) return Buffer.from(key);
  if (typeof key === 'string' && /^[0-9a-fA-F]{32}$/.test(key)) return hexToBuf(key);
  return Buffer.from(String(key == null ? '' : key), 'utf8');
}

function encrypt(value, key, label) {
  const raw = Buffer.from(JSON.stringify(value == null ? {} : value), 'utf8');
  if (raw.length > 2 * 1024 * 1024) throw fail('invalid_encoding', '协议数据过大');
  const cipher = crypto.createCipheriv('aes-128-ecb', aesKeyBuf(key), null);
  cipher.setAutoPadding(true);
  const enc = Buffer.concat([cipher.update(raw), cipher.final()]).toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_');
  const lines = [];
  for (let i = 0; i < enc.length; i += 76) lines.push(enc.slice(i, i + 76));
  return lines.join('\n') + '\n';
}

function decodeB64Flexible(text) {
  const s = String(text || '').replace(/[\r\n]/g, '');
  if (!/^[A-Za-z0-9+/_\-]*={0,2}$/.test(s)) return null;
  const norm = s.replace(/-/g, '+').replace(/_/g, '/');
  const pad = norm.length % 4 === 0 ? '' : '='.repeat(4 - (norm.length % 4));
  try { return Buffer.from(norm + pad, 'base64'); } catch (e) { return null; }
}

function decrypt(value, key) {
  try {
    if (typeof value !== 'string' || value.length > 4 * 1024 * 1024) throw new Error('bad');
    const bytes = decodeB64Flexible(value);
    if (!bytes || !bytes.length || bytes.length % 16 !== 0) throw new Error('bad');
    const decipher = crypto.createDecipheriv('aes-128-ecb', aesKeyBuf(key), null);
    decipher.setAutoPadding(true);
    const out = Buffer.concat([decipher.update(bytes), decipher.final()]);
    const td = new TextDecoder('utf-8', { fatal: true });
    return td.decode(out);
  } catch (e) {
    throw fail('invalid_encoding', '喜马拉雅播放协议解码失败，可能需要更新客户端协议');
  }
}

/* ── 签名 ── */
function canonicalPairs(params) {
  const keys = Object.keys(params || {}).sort();
  return keys.map(function (k) { return k + '=' + params[k] + '&'; }).join('');
}
function asciiLower(s) {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    out += (c >= 65 && c <= 90) ? String.fromCharCode(c + 32) : s.charAt(i);
  }
  return out;
}
function activitySignature(params) {
  const text = canonicalPairs(params) + ACTIVITY_MATERIAL;
  return md5Hex(Buffer.from(asciiLower(text), 'utf8'));
}
/* 听时福利领取签名：md5(requestId&uid&ts&salt)（参数为原始大小写，不排序） */
function rewardSignature(requestId, uid, ts) {
  const text = [String(requestId), String(uid), String(ts)].join('&') + '&' + REWARD_SALT;
  return md5Hex(Buffer.from(text, 'utf8'));
}
function loginSignature(values) {
  const text = canonicalPairs(values).toUpperCase() + LOGIN_SALT;
  return sha1Hex(Buffer.from(text, 'utf8'));
}

/* ── 登录：手机号 RSA 加密（1024 位 PKCS#1 v1.5，与协议逐字节一致）── */
let loginModulus = null;
function modPow(base, exp, mod) {
  let r = 1n;
  let b = base % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) r = (r * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return r;
}
function encryptMobile(mobile, options) {
  const m = String(mobile == null ? '' : mobile);
  if (!isMobile(m)) throw fail('invalid_mobile', '手机号格式无效');
  const msg = Buffer.from(m, 'utf8');
  if (msg.length > 117) throw fail('invalid_mobile', '手机号格式无效');
  const o = options || {};
  const psLen = 125 - msg.length;
  const raw = o.random ? Buffer.from(o.random(psLen)) : crypto.randomBytes(psLen);
  if (raw.length !== psLen) throw fail('invalid_random', '随机字节长度无效');
  const block = Buffer.alloc(128);
  block[0] = 0;
  block[1] = 2;
  for (let i = 0; i < psLen; i++) block[2 + i] = (raw[i] % 255) + 1;
  block[2 + psLen] = 0;
  msg.copy(block, 3 + psLen);
  if (!loginModulus) loginModulus = BigInt('0x' + LOGIN_MODULUS_HEX);
  const out = modPow(BigInt('0x' + block.toString('hex')), BigInt(LOGIN_EXPONENT), loginModulus)
    .toString(16).padStart(256, '0');
  return Buffer.from(out, 'hex').toString('base64');
}

function loginConfig() {
  return {
    captcha_id: CAPTCHA_ID,
    biz: 1,
    captcha_fields: CAPTCHA_FIELDS.slice().sort()
  };
}

/* 极验五字段校验：全部为非空可见 ASCII 字符串且 captcha_id 匹配 */
function validateCaptcha(captcha) {
  const c = captcha && typeof captcha === 'object' ? captcha : {};
  for (let i = 0; i < CAPTCHA_FIELDS.length; i++) {
    const k = CAPTCHA_FIELDS[i];
    if (!isCaptchaField(c[k])) return null;
  }
  if (String(c.captcha_id).toLowerCase() !== CAPTCHA_ID) return null;
  const out = {};
  CAPTCHA_FIELDS.forEach(function (k) { out[k] = c[k]; });
  return out;
}

module.exports = {
  TICKET_MATERIAL, ACTIVITY_MATERIAL, PLAY_KEY, DURATION_KEY, REWARD_SALT,
  LOGIN_SALT, LOGIN_MODULUS_HEX, LOGIN_EXPONENT, CAPTCHA_ID, CAPTCHA_FIELDS,
  md5Hex, sha1Hex, sha256,
  isUid, isToken, isDeviceId, isMobile, isSmsCode, isChallengeId,
  uuidV4, challengeId, combineToken, tokenOf, cookieHeader, parseCredentialInput,
  freshTicket, encrypt, decrypt, activitySignature, rewardSignature, loginSignature,
  encryptMobile, loginConfig, validateCaptcha
};
