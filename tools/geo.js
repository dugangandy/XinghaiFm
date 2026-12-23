'use strict';
/* ── geo.js · 按 IP 粗定位所在省份 ─────────────────────────────────────────
 *
 * 用途：「本地台」默认加载用户所在省的电台。定位不到时回落到湖北省。
 *
 * 定位口径：IP → 省（不做市级精度）。理由：
 *   1) 云听的电台目录本来就是按省给的（provinceCode），市级没有对应目录；
 *   2) 浏览器/桌面端拿 GPS 要用户授权，IP 定位无感、无权限弹窗。
 *
 * 云听省份码就是行政区划码，直接用静态表映射，不依赖网络。
 */

/* 云听省份名 → 省份码（与 /web/appProvince/list/all 一致） */
const PROVINCES = {
  '安徽': '340000', '北京': '110000', '重庆': '500000', '福建': '350000',
  '甘肃': '620000', '广东': '440000', '广西': '450000', '贵州': '520000',
  '海南': '460000', '河北': '130000', '河南': '410000', '黑龙江': '230000',
  '湖北': '420000', '湖南': '430000', '吉林': '220000', '江苏': '320000',
  '江西': '360000', '辽宁': '210000', '内蒙古': '150000', '宁夏': '640000',
  '青海': '630000', '山东': '370000', '山西': '140000', '陕西': '610000',
  '上海': '310000', '四川': '510000', '西藏': '540000', '新疆': '650000',
  '新疆兵团': '660000', '云南': '530000', '浙江': '330000', '天津': '120000'
};

/* 定位失败时的默认省：湖北省 */
const DEFAULT_PROVINCE = { code: '420000', name: '湖北' };

/* 归一化行政区划名：去掉「省 / 市 / 自治区 / 特别行政区 / 民族」等后缀。
   '湖北省' → '湖北'；'广西壮族自治区' → '广西'；'内蒙古自治区' → '内蒙古'；
   '新疆维吾尔自治区' → '新疆'；'新疆兵团' → '新疆兵团'（兵团是独立台，保持原样）。 */
function normProv(s) {
  let t = String(s == null ? '' : s).trim();
  if (!t) return '';
  /* 先剥「（民族）自治区」这类长后缀：省/市/自治区/特别行政区 + 民族名 */
  t = t.replace(/(维吾尔|壮族|回族|特别行政)?(自治区|特别行政区)$/, '');
  t = t.replace(/(省|市)$/, '');
  return t;
}

/* 私网地址（局域网 / 本机）：这类地址在 IP 库里查不到省，
   应当改用「服务端自己的出口 IP」定位 —— 手机连家里 Wi-Fi 访问家里电脑时，
   两者本来就在同一个省市。 */
function isPrivateIp(ip) {
  const s = String(ip || '');
  if (!s) return true;
  if (s === '127.0.0.1' || s === '::1' || s === 'localhost') return true;
  if (/^10\./.test(s)) return true;
  if (/^192\.168\./.test(s)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(s)) return true;
  /* 运营商 CGNAT 网段 100.64~127.x：也是内网 */
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(s)) return true;
  return false;
}

/* 省名 → 省份码。名称对不上就返回 null（调用方决定回落）。 */
function provCodeOf(name) {
  const t = normProv(name);
  if (!t) return '';
  if (PROVINCES[t]) return PROVINCES[t];
  /* '黑龙江省哈尔滨' 这种带市名的，先按前缀包含找一次 */
  const keys = Object.keys(PROVINCES);
  for (let i = 0; i < keys.length; i++) {
    if (t.indexOf(keys[i]) === 0) return PROVINCES[keys[i]];
  }
  return '';
}

/* 省码 → 省名 */
function provNameOf(code) {
  const c = String(code || '');
  const keys = Object.keys(PROVINCES);
  for (let i = 0; i < keys.length; i++) {
    if (PROVINCES[keys[i]] === c) return keys[i];
  }
  return '';
}

/* ── IP 查询 ──
   两个源都返回中文省名；任一成功即可。ipwho.is 支持指定 IP 查任意地址。 */
const LOCATORS = [
  {
    name: 'ipwho.is',
    url: function (ip) { return 'https://ipwho.is/' + (ip ? encodeURIComponent(ip) : '') + '?lang=zh-CN'; },
    pick: function (j) { return { region: j && j.region, city: j && j.city, cc: j && j.country_code }; }
  },
  {
    name: 'ip-api.com',
    url: function (ip) { return 'http://ip-api.com/json/' + (ip ? encodeURIComponent(ip) : '') + '?lang=zh-CN&fields=regionName,city,countryCode'; },
    pick: function (j) { return { region: j && j.regionName, city: j && j.city, cc: j && j.countryCode }; }
  }
];

/* 结果按 IP 缓存：省份很少变，缓存一周；同 IP 的重复请求不再打外网 */
const IP_TTL = 7 * 24 * 3600 * 1000;
const ipCache = new Map();

function cacheGet(ip) {
  const e = ipCache.get(ip);
  if (e && e.t > Date.now()) return e.v;
  ipCache.delete(ip);
  return undefined;
}
function cacheSet(ip, v) {
  ipCache.set(ip, { v: v, t: Date.now() + IP_TTL });
  if (ipCache.size > 500) ipCache.delete(ipCache.keys().next().value);
}

async function queryOne(loc, ip) {
  const r = await fetch(loc.url(ip), {
    signal: AbortSignal.timeout(6000),
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; fm-radio/1.0)', 'Accept-Language': 'zh-CN,zh;q=0.9' }
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  if (!j) throw new Error('响应不是 JSON');
  const p = loc.pick(j);
  if (!p || !p.region) throw new Error('没有省份字段');
  const code = provCodeOf(p.region);
  if (!code) throw new Error('省份不认得：' + p.region);
  return { code: code, name: provNameOf(code) || normProv(p.region), city: String(p.city || '') };
}

/* 定位所在省。ip 省略时按本机出口 IP 定位（桌面端走这条）。
   返回 { code, name, city, ok }；定位不到时 ok=false，调用方回落湖北。 */
async function locateProvince(ip) {
  const key = String(ip || '');
  const hit = cacheGet(key);
  if (hit) return hit;
  let lastErr = null;
  for (let i = 0; i < LOCATORS.length; i++) {
    try {
      const v = await queryOne(LOCATORS[i], key);
      const out = { code: v.code, name: v.name, city: v.city, ok: true };
      cacheSet(key, out);
      return out;
    } catch (e) {
      lastErr = e;
    }
  }
  const out = { code: '', name: '', city: '', ok: false, error: (lastErr && lastErr.message) || '定位失败' };
  /* 失败结果只缓存 10 分钟，别把一次网络抖动钉死一周 */
  ipCache.set(key, { v: out, t: Date.now() + 10 * 60 * 1000 });
  return out;
}

module.exports = {
  locateProvince, provCodeOf, provNameOf, normProv, isPrivateIp,
  PROVINCES, DEFAULT_PROVINCE
};
