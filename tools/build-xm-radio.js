'use strict';
/* ── build-xm-radio.js · 生成「喜马拉雅补充台」白名单 ───────────────────────
 *
 * 目的：云听（radio.cn）没有收录的地市台，从喜马拉雅电台目录里补进来。
 * 产出一份静态 JSON（tools/data/xm-radio.json），运行期只按这份清单工作，
 * 不依赖喜马拉雅目录接口（它无签名但属移动端私有接口，只靠 UA/Referer 当门槛）。
 *
 * 跑法：
 *   node tools/build-xm-radio.js            # 重新生成并覆盖 JSON
 *   node tools/build-xm-radio.js --report   # 只打印差异报告，不写文件
 *
 * 去重口径（与插件 index.js 的 normName 一致，但多认「地域前缀 + 频率号」两种变体）：
 *   1) 归一化后完全同名 → 视为已有；
 *   2) 短名是长名后缀、且长名多出来的前缀像地域词/频率号（新疆哈萨克语 vs 哈萨克语、
 *      杭州西湖之声 vs 西湖之声、FM104曲靖综合广播 vs 曲靖综合广播）→ 视为已有。
 *   机器判不准的两类，在下面 FORCE_KEEP / FORCE_DROP 里人工固定：
 *   - FORCE_KEEP：名字像但实际不是同一个台（频率/所在省对不上），必须保留；
 *   - FORCE_DROP：机器规则漏判、确认云听已经有它，必须剔除。
 */
const fs = require('node:fs');
const path = require('node:path');
const YT = require('./yt');

const XM_BASE = 'https://m.ximalaya.com';
const XM_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) ' +
  'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1';
const XM_REFERER = 'https://m.ximalaya.com/radio/';
const OUT = path.join(__dirname, 'data', 'xm-radio.json');
const GAP_MS = 80;
const MAX_PAGES = 12;

/* 人工复核（2026-12-29）：按台名精确匹配 */
const FORCE_KEEP = [
  'FM898汽车音乐广播',        /* 山东，不是河北「霸州汽车音乐广播」 */
  '年代音乐88.9&103.2',      /* 四川，不是「年代音乐959」 */
  '1052' + 'loveradio'       /* 杭州，不是上海「Love Radio FM103.7」 */
];
const FORCE_DROP = [
  '杭州西湖之声',            /* 云听已有「西湖之声」 */
  'FM98.6北京大兴人民广播电台' /* 云听已有「大兴人民广播电台」 */
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, headers) {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(url, { headers: headers, signal: AbortSignal.timeout(25000) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } catch (e) {
      last = e;
      await sleep(400 * (i + 1));
    }
  }
  throw last;
}

const STRIP = /(人民广播电台|广播电台|融媒体中心|交通广播电台|交通广播|电视台|广播|电台|频率|频道|之声)/g;
function norm(name) {
  let s = String(name == null ? '' : name);
  try { s = s.normalize('NFKC'); } catch (e) { /* 老引擎 */ }
  s = s.toLowerCase().replace(STRIP, '');
  return s.replace(/[\s\-—_·（）()【】\[\].,，。!！?？:：'"“”&]/g, '');
}
function core(name) {
  return norm(name).replace(/(fm|am)?\d+(\.\d+)?/g, '')
    .replace(/play|myradio|music|radio/g, '');
}

async function xmSearch(params) {
  const qs = new URLSearchParams(params).toString();
  return getJson(XM_BASE + '/radio-first-page-app/search?' + qs,
    { 'User-Agent': XM_UA, Referer: XM_REFERER, Accept: 'application/json' });
}

function radiosOf(json) {
  const d = (json && json.data && typeof json.data === 'object') ? json.data : (json || {});
  return { radios: d.radios || [], total: d.total || 0, pageSize: d.pageSize || 30 };
}

async function collect(params, into) {
  for (let page = 1; page <= MAX_PAGES; page++) {
    const j = await xmSearch(Object.assign({}, params, { pageNum: page, pageSize: 30 }));
    const r = radiosOf(j);
    r.radios.forEach(function (x) { if (x && x.id != null) into.set(String(x.id), x); });
    if (!r.radios.length || page * r.pageSize >= r.total) break;
    await sleep(GAP_MS);
  }
}

function httpsUrl(u) {
  const s = String(u || '');
  return /^http:\/\//i.test(s) ? 'https://' + s.slice(7) : s;
}

async function main() {
  const reportOnly = process.argv.indexOf('--report') >= 0;

  /* 1) 喜马拉雅：分类目录（拿台与分类名）+ 地区目录（拿台与省份归属） */
  const home = await getJson(XM_BASE + '/radio-first-page-app/homePage',
    { 'User-Agent': XM_UA, Referer: XM_REFERER, Accept: 'application/json' });
  const mod = (home.data.modules || []).filter(function (m) { return m.type === 'SEARCH'; })[0] || {};
  const cats = (mod.categories || []).filter(function (c) { return String(c.id) !== '0'; });
  const provinces = (mod.locations || []).filter(function (l) {
    return l.type === 0 && String(l.id) !== '0';
  });
  console.log('喜马拉雅：%d 个分类、%d 个地区', cats.length, provinces.length);

  const xmAll = new Map();
  const catName = new Map();
  cats.forEach(function (c) { catName.set(String(c.id), c.name); });
  for (const c of cats) {
    await collect({ locationTypeId: 0, categoryId: c.id, locationId: 0 }, xmAll);
    await sleep(GAP_MS);
  }
  const region = new Map();   // xm id -> 省份名
  for (const p of provinces) {
    const tmp = new Map();
    await collect({ locationTypeId: 0, categoryId: 0, locationId: p.id }, tmp);
    tmp.forEach(function (_, id) { if (!region.has(id)) region.set(id, p.name); });
    tmp.forEach(function (v, k) { xmAll.set(k, v); });
    await sleep(GAP_MS);
  }
  console.log('喜马拉雅去重后 %d 台，其中有地区归属 %d 台', xmAll.size, region.size);

  /* 2) 云听：省码表 + 各省电台（任一个省失败就中止，避免产出大面积假差异） */
  const ytProv = await YT.ytGet('provinces', { provinceCode: '' });
  const provCodeOf = new Map();   // 省名 -> 省码
  (ytProv || []).forEach(function (p) {
    if (p && p.provinceName != null && String(p.provinceCode) !== '0') {
      provCodeOf.set(String(p.provinceName), String(p.provinceCode));
    }
  });
  const ytNames = new Set();
  const ytCores = new Map();      // core -> 台名
  let failed = 0;
  for (const p of (ytProv || [])) {
    const code = String(p.provinceCode);
    let list;
    try {
      list = await YT.ytGet('stations', { categoryId: '0', provinceCode: code, _fresh: '1' });
    } catch (e) {
      failed++;
      console.log('云听省份 %s 拉取失败：%s', code, (e && e.message) || e);
      continue;
    }
    (list || []).forEach(function (it) {
      const t = it && it.title;
      if (!t) return;
      ytNames.add(norm(t));
      const c = core(t);
      if (c.length >= 2 && !ytCores.has(c)) ytCores.set(c, t);
    });
    await sleep(GAP_MS);
  }
  if (failed) throw new Error('云听有 ' + failed + ' 个省份拉取失败，已中止，避免白名单混入假重复');
  console.log('云听 %d 台（%d 个标准名）', ytNames.size, ytCores.size);

  /* 3) 求差：喜马拉雅有、云听没有 */
  const keep = new Set(FORCE_KEEP);
  const drop = new Set(FORCE_DROP);
  const picked = [];
  const dups = [];
  let network = 0;
  xmAll.forEach(function (r, id) {
    const name = String(r.name || '');
    if (!name) return;
    const prov = region.get(id);
    if (!prov) { network++; return; }   // 纯网络台不收（没有省份归属）
    if (drop.has(name)) { dups.push([name, '(人工剔除)']); return; }
    if (!keep.has(name)) {
      const n = norm(name);
      const c = core(name);
      let hit = ytNames.has(n) ? n : null;
      if (!hit) {
        for (const [yc, ytTitle] of ytCores) {
          if (len(yc) >= 3 && (c === yc || c.endsWith(yc)) && !(c === yc && len(c) < 3)) { hit = ytTitle; break; }
          if (len(c) >= 3 && yc.endsWith(c)) { hit = ytTitle; break; }
        }
      }
      if (hit) { dups.push([name, hit]); return; }
    }
    picked.push({
      id: String(id),
      name: name,
      provinceCode: provCodeOf.get(prov) || '',
      province: prov,
      category: r.categoryName || catName.get(String(r.categoryId)) || '',
      cover: httpsUrl(r.coverSmall || r.coverLarge || '')
    });
  });

  picked.sort(function (a, b) {
    return (a.provinceCode || '999').localeCompare(b.provinceCode || '999') ||
      a.name.localeCompare(b.name, 'zh');
  });

  /* 4) 报告 */
  const byProv = new Map();
  picked.forEach(function (x) { byProv.set(x.province, (byProv.get(x.province) || 0) + 1); });
  console.log('\n补充台 %d 条（另有 %d 个纯网络台不收录，%d 条判为云听已有）',
    picked.length, network, dups.length);
  console.log('按省份：' + Array.from(byProv).map(function (kv) { return kv[0] + ' ' + kv[1]; }).join('、'));
  const missing = picked.filter(function (x) { return !x.provinceCode; });
  if (missing.length) {
    console.log('⚠ 没匹配到省码：' + missing.map(function (x) { return x.name + '(' + x.province + ')'; }).join('、'));
  }
  if (process.argv.indexOf('--dups') >= 0) {
    console.log('\n判为已有的台：');
    dups.forEach(function (d) { console.log('  %s -> %s', d[0], d[1]); });
  }

  if (reportOnly) { console.log('\n(--report，未写入文件)'); return; }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(picked, null, 1) + '\n', 'utf8');
  console.log('\n已写入 %s', path.relative(process.cwd(), OUT));
}

function len(s) { return String(s || '').length; }

main().catch(function (e) {
  console.error('构建失败：' + ((e && e.stack) || e));
  process.exit(1);
});
