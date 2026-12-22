/* ── subs.js · 字幕发现 / 编码转换 / 在线字幕源（Assrt） ────────────
 *
 *  纯逻辑 + provider，不直接碰 HTTP 路由和数据库连接：
 *    - 字幕文件名解析：movie.zh-Hans.forced.srt → { base:'movie', lang:'zh-Hans', forced:true }
 *    - 同目录同 stem 匹配、按语言偏好排序
 *    - 文本规范化：UTF-8 / UTF-16 / GB18030 → UTF-8（Media3 字幕解析器只吃 UTF-8）
 *    - 内置 zip 读取器（stored/deflate，不引第三方依赖）；rar/7z 交给系统解压工具（7z/unrar/bsdtar）
 *    - Assrt provider：搜索 / 详情 / 下载；出站请求复用 alist.js 的公网校验 + 固定 IP
 *    - 下载缓存：<dataDir>/subs/<sha1(libId|rel)> 索引 + 内容文件
 *    - Assrt token 走 AES-GCM 加密存 settings，读写接口永不回显明文
 *
 *  跑法：node --test test/subs.test.js
 */
'use strict';
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const os = require('node:os');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const DB = require('../db');
const ALIST = require('./alist');

const SUB_EXT = new Set(['srt', 'ass', 'ssa', 'vtt']);
const MAX_SUB_BYTES = 4 * 1024 * 1024;      // 单条字幕/解包后体积上限
const MAX_ARCHIVE_BYTES = 24 * 1024 * 1024; // 压缩包下载上限
const ASSRT_HOST = 'https://api.assrt.net';
const ASSRT_TIMEOUT = 10000;
const CFG_KEY = 'subs:assrt:token';
const DEFAULT_LANGS = ['zh-Hans', 'zh-Hant', 'zh', 'en'];

function subError(code, message, status) {
  const e = new Error(message || code);
  e.code = code;
  e.status = status || 500;
  return e;
}

/* ── 语言标签 ── */
const LANG = {
  zh: 'zh', zho: 'zh', chi: 'zh', chinese: 'zh',
  chs: 'zh-Hans', sc: 'zh-Hans', gb: 'zh-Hans', hans: 'zh-Hans', 'zh-cn': 'zh-Hans', 'zh-sg': 'zh-Hans', 'zh-hans': 'zh-Hans', zhcn: 'zh-Hans', simplified: 'zh-Hans',
  cht: 'zh-Hant', tc: 'zh-Hant', big5: 'zh-Hant', hant: 'zh-Hant', 'zh-tw': 'zh-Hant', 'zh-hk': 'zh-Hant', 'zh-mo': 'zh-Hant', 'zh-hant': 'zh-Hant', zhtw: 'zh-Hant', traditional: 'zh-Hant',
  en: 'en', eng: 'en', english: 'en',
  ja: 'ja', jpn: 'ja', jp: 'ja', japanese: 'ja',
  ko: 'ko', kor: 'ko', kr: 'ko', korean: 'ko',
  fr: 'fr', fre: 'fr', fra: 'fr', french: 'fr',
  de: 'de', ger: 'de', deu: 'de', german: 'de',
  es: 'es', spa: 'es', spanish: 'es',
  ru: 'ru', rus: 'ru', russian: 'ru'
};
const FLAGS = { forced: 'forced', foreign: 'forced', default: 'default', sdh: 'sdh', hi: 'sdh' };
const REGIONS = { cn: 'CN', tw: 'TW', hk: 'HK', mo: 'MO', sg: 'SG' };
const LABELS = {
  'zh-Hans': '简体中文', 'zh-Hant': '繁體中文', zh: '中文',
  en: 'English', ja: '日本語', ko: '한국어', fr: 'Français', de: 'Deutsch', es: 'Español', ru: 'Русский'
};

function normLang(l) {
  const s = String(l || '').trim().toLowerCase();
  if (!s) return '';
  if (LANG[s]) return LANG[s];
  if (s.indexOf('zh-') === 0) {
    if (/hans|cn|sg/.test(s)) return 'zh-Hans';
    if (/hant|tw|hk|mo/.test(s)) return 'zh-Hant';
    return 'zh';
  }
  if (s.indexOf('-') > 0) {
    const p = s.split('-')[0];
    return LANG[p] || p;
  }
  return s;
}

function langFamily(lang) {
  const l = normLang(lang);
  return l ? l.split('-')[0] : '';
}

function labelFor(lang) {
  const l = normLang(lang);
  if (LABELS[l]) return LABELS[l];
  if (l.indexOf('zh') === 0) return '中文';
  return l ? l.toUpperCase() : '未标注字幕';
}

/* 语言偏好排序：完全命中 < 同语种（zh-Hans 对 zh） < 不在偏好内 */
function langRank(lang, prefs) {
  const l = normLang(lang);
  const list = Array.isArray(prefs) && prefs.length ? prefs : DEFAULT_LANGS;
  if (!l) return 500;
  /* 先全表找完全命中，再退而求其次找同语种：否则简中偏好会把繁中排到精确繁中之前 */
  for (let i = 0; i < list.length; i++) {
    if (normLang(list[i]) === l) return i * 10;
  }
  for (let i = 0; i < list.length; i++) {
    const p = normLang(list[i]);
    if (p && l.split('-')[0] === p.split('-')[0]) return i * 10 + 5;
  }
  return 1000;
}

function extOf(name) {
  const s = String(name || '');
  const i = s.lastIndexOf('.');
  if (i <= 0 || i === s.length - 1) return '';
  return s.slice(i + 1).toLowerCase();
}

function tokensOf(stem) {
  return String(stem || '').toLowerCase().split(/[._\s]+/).filter(Boolean);
}

/* 解析字幕文件名：返回 { name, ext, base, lang, forced, default, sdh }；
   非字幕扩展名返回 null。base 是按分隔符切分后再拼回的同名主体（小写、空格分隔），
   用来和视频文件名的主体比较。 */
function parseSubName(name) {
  const ext = extOf(name);
  if (!SUB_EXT.has(ext)) return null;
  const raw = String(name).slice(0, name.length - ext.length - 1);
  const tokens = tokensOf(raw);
  let i = tokens.length - 1;
  let lang = '';
  const flags = { forced: false, default: false, sdh: false };
  while (i > 0) {
    const t = tokens[i];
    if (FLAGS[t]) { flags[FLAGS[t]] = true; i--; continue; }
    if (REGIONS[t] && i - 1 > 0 && /^(zh|chi|zho)$/.test(tokens[i - 1])) {
      if (!lang) lang = 'zh-' + REGIONS[t];
      i -= 2; continue;
    }
    if (!lang && LANG[t]) { lang = LANG[t]; i--; continue; }
    break;
  }
  return {
    name: String(name), ext,
    base: tokens.slice(0, i + 1).join(' '),
    lang: lang || '',
    forced: flags.forced, default: flags.default, sdh: flags.sdh
  };
}

function videoBase(videoName) {
  const ext = extOf(videoName);
  const stem = ext ? String(videoName).slice(0, videoName.length - ext.length - 1) : String(videoName || '');
  return tokensOf(stem).join(' ');
}

/* 从同目录文件名列表里挑出与视频同名的主体字幕 */
function findLocalSubs(names, videoName) {
  const vb = videoBase(videoName);
  if (!vb) return [];
  const out = [];
  for (const name of (Array.isArray(names) ? names : [])) {
    const p = parseSubName(name);
    if (!p || p.base !== vb) continue;
    out.push({
      name: p.name, ext: p.ext, lang: p.lang, label: labelFor(p.lang),
      forced: p.forced, default: p.default, sdh: p.sdh
    });
  }
  out.sort(function (a, b) {
    /* 有语言标记的排前面，default/forced 优先，再按名字稳定排序 */
    return (b.lang ? 1 : 0) - (a.lang ? 1 : 0) ||
      (b.default ? 1 : 0) - (a.default ? 1 : 0) ||
      (b.forced ? 1 : 0) - (a.forced ? 1 : 0) ||
      a.name.localeCompare(b.name);
  });
  return out;
}

/* 从视频相对路径推导搜索关键词：去扩展名、括号内容、清晰度/编码/集数标记 */
function guessQuery(relOrName) {
  let s = String(relOrName || '').replace(/\\/g, '/');
  s = s.slice(s.lastIndexOf('/') + 1);
  const ext = extOf(s);
  if (ext && (SUB_EXT.has(ext) || ext.length <= 5)) s = s.slice(0, s.length - ext.length - 1);
  s = s.replace(/[\[(【（][^\])】）]*[\])】）]/g, ' ');
  s = s.replace(/[._]+/g, ' ');
  s = s.replace(/\b(s\d{1,2}e\d{1,2}|ep?\d{1,3}|\d{3,4}p|2160p|1080p|720p|480p|4k|8k|bluray|blu-ray|web-?dl|webrip|hdtv|dvdrip|bdrip|remux|x264|x265|h\.?264|h\.?265|hevc|avc|aac|ac3|dts|flac|hdr|dovi|10bit|8bit|multi|chs|cht)\b/gi, ' ');
  s = s.replace(/第\s*\d+\s*[集话期卷]/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

/* ── 编码规范化 ── */
/* 返回 { text, encoding }；UTF-8 严格解码失败再退回 GB18030（覆盖 GBK/GB2312） */
function decodeSubText(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
  if (!b.length) return { text: '', encoding: 'empty' };
  if (b.length > MAX_SUB_BYTES) throw subError('SUB_TOO_LARGE', '字幕文件过大', 413);
  if (b.length >= 3 && b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) {
    return { text: b.subarray(3).toString('utf8').replace(/^\uFEFF/, ''), encoding: 'utf-8-bom' };
  }
  if (b.length >= 2 && b[0] === 0xFF && b[1] === 0xFE) {
    return { text: new TextDecoder('utf-16le').decode(b.subarray(2)).replace(/^\uFEFF/, ''), encoding: 'utf-16le' };
  }
  if (b.length >= 2 && b[0] === 0xFE && b[1] === 0xFF) {
    return { text: new TextDecoder('utf-16be').decode(b.subarray(2)).replace(/^\uFEFF/, ''), encoding: 'utf-16be' };
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(b).replace(/^\uFEFF/, ''), encoding: 'utf-8' };
  } catch (e) {
    try {
      return { text: new TextDecoder('gb18030').decode(b).replace(/^\uFEFF/, ''), encoding: 'gb18030' };
    } catch (e2) {
      return { text: b.toString('utf8').replace(/^\uFEFF/, ''), encoding: 'utf-8-fallback' };
    }
  }
}

function normalizeSubText(buf) {
  return Buffer.from(decodeSubText(buf).text, 'utf8');
}

/* ── zip 读取器（只读 central directory，stored/deflate） ── */
function decodeZipName(raw, flags) {
  if (flags & 0x800) return raw.toString('utf8');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(raw); }
  catch (e) { try { return new TextDecoder('gb18030').decode(raw); } catch (e2) { return raw.toString('latin1'); } }
}

function unzip(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
  if (b.length < 22) throw subError('BAD_ARCHIVE', '压缩包格式无效', 422);
  let eocd = -1;
  const floor = Math.max(0, b.length - 22 - 65535);
  for (let i = b.length - 22; i >= floor; i--) {
    if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw subError('BAD_ARCHIVE', '压缩包格式无效', 422);
  const total = b.readUInt16LE(eocd + 10);
  const cdOff = b.readUInt32LE(eocd + 16);
  if (cdOff >= b.length) throw subError('BAD_ARCHIVE', '压缩包目录无效', 422);
  const entries = [];
  let p = cdOff;
  for (let n = 0; n < total && p + 46 <= b.length; n++) {
    if (b.readUInt32LE(p) !== 0x02014b50) break;
    const flags = b.readUInt16LE(p + 8);
    const method = b.readUInt16LE(p + 10);
    const csize = b.readUInt32LE(p + 20);
    const usize = b.readUInt32LE(p + 24);
    const nlen = b.readUInt16LE(p + 28);
    const elen = b.readUInt16LE(p + 30);
    const clen = b.readUInt16LE(p + 32);
    const lho = b.readUInt32LE(p + 42);
    if (p + 46 + nlen > b.length) break;
    const name = decodeZipName(b.subarray(p + 46, p + 46 + nlen), flags);
    p += 46 + nlen + elen + clen;
    if (csize === 0xFFFFFFFF || usize === 0xFFFFFFFF || lho === 0xFFFFFFFF) continue; // zip64 不支持
    if (/\/$/.test(name) || /(^|\/)__MACOSX\//.test(name)) continue;
    if (usize > MAX_SUB_BYTES || csize > MAX_SUB_BYTES) continue;
    entries.push({ name, method, csize, lho });
  }
  const out = [];
  for (const e of entries) {
    if (e.lho + 30 > b.length || b.readUInt32LE(e.lho) !== 0x04034b50) continue;
    const nlen = b.readUInt16LE(e.lho + 26);
    const elen = b.readUInt16LE(e.lho + 28);
    const start = e.lho + 30 + nlen + elen;
    if (start + e.csize > b.length) continue;
    const comp = b.subarray(start, start + e.csize);
    let data;
    try {
      if (e.method === 0) data = Buffer.from(comp);
      else if (e.method === 8) data = zlib.inflateRawSync(comp, { maxOutputLength: MAX_SUB_BYTES });
      else continue;
    } catch (err) { continue; }
    if (data.length > MAX_SUB_BYTES) continue;
    out.push({ name: e.name, data });
  }
  return out;
}

/* ── rar / 7z：内置解析器只认 zip，其余压缩包交给系统解压工具 ──
 * 候选顺序：7z / unrar / bsdtar（macOS 自带 /usr/bin/tar、Windows 自带 System32\tar.exe）。
 * 只把选中的字幕成员输出到 stdout，不把整个压缩包落盘，避免目录穿越和解压炸弹。
 * 可用 FM_7Z_BIN / FM_UNRAR_BIN 指定工具路径。 */
const ARCHIVE_TOOL_TIMEOUT = 15000;

function toolError(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

function execExtractTool(bin, args, maxBytes, timeout) {
  return new Promise(function (resolve, reject) {
    let child;
    try {
      child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { reject(e); return; }
    const chunks = [];
    let size = 0;
    let settled = false;
    const timer = setTimeout(function () {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch (e) {}
      reject(toolError('EXTRACT_TIMEOUT', '解压超时'));
    }, timeout || ARCHIVE_TOOL_TIMEOUT);
    function fail(e) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(e);
    }
    child.stdout.on('data', function (c) {
      if (settled) return;
      size += c.length;
      if (size > maxBytes) {
        try { child.kill(); } catch (e) {}
        fail(toolError('EXTRACT_TOO_LARGE', '字幕文件过大'));
        return;
      }
      chunks.push(c);
    });
    child.stderr.on('data', function () {});   // 排空 stderr，避免管道堵住
    child.on('error', function (e) { fail(e); });
    child.on('close', function (code) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(toolError('EXTRACT_FAILED', '解压工具返回 ' + code));
    });
  });
}

function archiveKindOf(data) {
  if (!data || data.length < 4) return '';
  if (data[0] === 0x50 && data[1] === 0x4B && data[2] === 0x03 && data[3] === 0x04) return 'zip';
  if (data[0] === 0x52 && data[1] === 0x61 && data[2] === 0x72 && data[3] === 0x21) return 'rar';
  if (data.length >= 6 && data[0] === 0x37 && data[1] === 0x7A && data[2] === 0xBC &&
      data[3] === 0xAF && data[4] === 0x27 && data[5] === 0x1C) return '7z';
  return '';
}

function extractToolCandidates(kind) {
  const list = [];
  const seen = new Set();
  function add(type, bin) {
    if (!bin) return;
    const key = type + '\u0000' + bin;
    if (seen.has(key)) return;
    seen.add(key);
    list.push({ type: type, bin: String(bin) });
  }
  const env = process.env || {};
  if (env.FM_7Z_BIN) add('7z', env.FM_7Z_BIN);
  if (kind === 'rar') {
    if (env.FM_UNRAR_BIN) add('unrar', env.FM_UNRAR_BIN);
    add('unrar', 'unrar');
  }
  ['7z', '7zz', '7za'].forEach(function (b) { add('7z', b); });
  if (process.platform === 'win32') {
    add('7z', 'C:\\Program Files\\7-Zip\\7z.exe');
    add('7z', 'C:\\Program Files (x86)\\7-Zip\\7z.exe');
    const root = env.SystemRoot || env.WINDIR || 'C:\\Windows';
    add('bsdtar', path.join(root, 'System32', 'tar.exe'));
  } else if (process.platform === 'darwin') {
    /* launchd/Finder 启动时 PATH 很短，Homebrew 的工具要显式补上（含 brew install libarchive 的 bsdtar） */
    if (kind === 'rar') {
      add('unrar', '/opt/homebrew/bin/unrar');
      add('unrar', '/usr/local/bin/unrar');
    }
    add('7z', '/opt/homebrew/bin/7zz');
    add('7z', '/opt/homebrew/bin/7z');
    add('7z', '/usr/local/bin/7zz');
    add('7z', '/usr/local/bin/7z');
    add('bsdtar', '/opt/homebrew/bin/bsdtar');
    add('bsdtar', '/usr/local/bin/bsdtar');
    add('bsdtar', '/usr/bin/tar');
  } else {
    if (kind === 'rar') add('unrar', '/usr/bin/unrar');
    ['7z', '7zz', '7za'].forEach(function (b) { add('7z', '/usr/bin/' + b); });
    add('bsdtar', '/usr/bin/bsdtar');
  }
  add('bsdtar', 'bsdtar');
  return list;
}

function parseToolList(type, buf) {
  const text = String(buf || '').replace(/^\uFEFF/, '');
  const out = [];
  if (type === '7z') {
    for (const line of text.split(/\r?\n/)) {
      if (line.indexOf('Path = ') === 0) {
        const name = line.slice(7).trim();
        if (name) out.push(name);
      }
    }
    return out;
  }
  for (const line of text.split(/\r?\n/)) {
    const name = line.replace(/\r$/, '').trim();
    if (name) out.push(name);
  }
  return out;
}

function listArchiveWithTool(tool, archive) {
  const args = tool.type === '7z'
    ? ['l', '-slt', '-ba', '-sccUTF-8', archive]
    : tool.type === 'unrar'
      ? ['lb', archive]
      : ['-tf', archive];
  return execExtractTool(tool.bin, args, 1024 * 1024, 12000).then(function (buf) {
    return parseToolList(tool.type, buf);
  });
}

function readArchiveMemberWithTool(tool, archive, member) {
  const args = tool.type === '7z'
    ? ['e', '-so', '-sccUTF-8', archive, member]
    : tool.type === 'unrar'
      ? ['p', '-inul', archive, member]
      : ['-xOf', archive, member];
  return execExtractTool(tool.bin, args, MAX_SUB_BYTES, ARCHIVE_TOOL_TIMEOUT);
}

/* ── 内置 7-Zip WASM 兜底：不依赖系统装 7z/unrar/bsdtar，完整支持 RAR/RAR5/7z ──
 * 7z-wasm 是同一份 7-Zip 命令行编译成 WASM；按需懒加载，实例复用并用队列串行访问虚拟文件系统。 */
let wasm7zPromise = null;
let wasm7zQueue = Promise.resolve();
let wasm7zSeq = 0;

function ensureWasm7z() {
  if (wasm7zPromise) return wasm7zPromise;
  wasm7zPromise = Promise.resolve().then(async function () {
    let factory;
    try { factory = require('7z-wasm'); }
    catch (e) { throw toolError('WASM_UNAVAILABLE', '未安装 7z-wasm'); }
    if (typeof factory !== 'function') throw toolError('WASM_UNAVAILABLE', '7z-wasm 模块不可用');
    const out = [];
    const err = [];
    const mod = await factory({
      stdin: function () { return null; },
      stdout: function (c) { if (c !== null && c !== undefined) out.push(c); },
      stderr: function (c) { if (c !== null && c !== undefined) err.push(c); }
    });
    return { mod: mod, out: out, err: err };
  });
  wasm7zPromise.catch(function () { wasm7zPromise = null; });
  return wasm7zPromise;
}

/* emscripten 的 Node 版退出会写 process.exitCode 并抛内部异常，这里截获后恢复，避免污染宿主进程 */
function wasmRun(inst, args) {
  inst.out.length = 0;
  inst.err.length = 0;
  const prevExit = process.exitCode;
  process.exitCode = 0;
  let thrown = null;
  try { inst.mod.callMain(args); }
  catch (e) { thrown = e; }
  const code = process.exitCode || 0;
  process.exitCode = prevExit;
  if (thrown || code !== 0) {
    const msg = Buffer.from(inst.err).toString('utf8').trim();
    const e = toolError('WASM_EXTRACT_FAILED', msg || '7-Zip WASM 解压失败');
    e.exitCode = code;
    throw e;
  }
  return Buffer.from(inst.out);
}

function removeFsTree(FS, dir) {
  try {
    for (const name of FS.readdir(dir)) {
      if (name === '.' || name === '..') continue;
      const p = dir + '/' + name;
      const st = FS.stat(p);
      if (FS.isDir(st.mode)) removeFsTree(FS, p);
      else FS.unlink(p);
    }
    FS.rmdir(dir);
  } catch (e) {}
}

function withWasm7z(fn) {
  const run = wasm7zQueue.then(async function () {
    const inst = await ensureWasm7z();
    const dir = '/fm' + (++wasm7zSeq);
    inst.mod.FS.mkdir(dir);
    try { return await fn(inst, dir); }
    finally { removeFsTree(inst.mod.FS, dir); }
  });
  wasm7zQueue = run.catch(function () {});
  return run;
}

function extractWithWasm7z(data, kind, langs, preferredName, dual) {
  return withWasm7z(function (inst, dir) {
    const FS = inst.mod.FS;
    const archive = dir + '/sub.' + kind;
    FS.writeFile(archive, new Uint8Array(data));
    const listBuf = wasmRun(inst, ['l', '-slt', '-ba', '-sccUTF-8', archive]);
    const names = parseToolList('7z', listBuf.toString('utf8'));
    const entries = names.map(function (n) { return { name: n }; });
    const picks = dual
      ? pickDualFromArchive(entries, langs, preferredName)
      : [pickFromArchive(entries, langs, preferredName)].filter(Boolean);
    if (!picks.length) throw subError('ASSRT_NO_FILE', '压缩包里没有可用字幕', 422);
    const hits = [];
    for (let i = 0; i < picks.length; i++) {
      const hit = picks[i];
      const member = hit.path || hit.name;
      const outDir = dir + '/o' + i;
      FS.mkdir(outDir);
      wasmRun(inst, ['e', '-y', '-o' + outDir, archive, member]);
      const base = member.replace(/\\/g, '/').split('/').pop();
      let buf;
      try { buf = Buffer.from(FS.readFile(outDir + '/' + base)); }
      catch (e) { throw toolError('WASM_EXTRACT_FAILED', '未能解出 ' + base); }
      hits.push({ name: hit.name, ext: hit.ext, lang: hit.lang, data: buf });
    }
    return hits;
  });
}

/* 列出压缩包成员 → 按语言/关键词挑条目 → 只解出选中的字幕文本 */
async function extractArchiveEntries(data, kind, langs, preferredName, dual, toolsOverride) {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'fm-subs-'));
  const archive = path.join(tmpDir, 'sub.' + kind);
  let listed = false;
  let noFile = false;
  try {
    await fsp.writeFile(archive, data);
    const tools = Array.isArray(toolsOverride) && toolsOverride.length
      ? toolsOverride : extractToolCandidates(kind);
    for (const tool of tools) {
      let names;
      try {
        names = await listArchiveWithTool(tool, archive);
        listed = true;
      } catch (e) { continue; }
      const entries = names.map(function (n) { return { name: n }; });
      const picks = dual
        ? pickDualFromArchive(entries, langs, preferredName)
        : [pickFromArchive(entries, langs, preferredName)].filter(Boolean);
      if (!picks.length) { noFile = true; continue; }
      try {
        const hits = [];
        for (const hit of picks) {
          const member = hit.path || hit.name;
          const buf = await readArchiveMemberWithTool(tool, archive, member);
          hits.push({ name: hit.name, ext: hit.ext, lang: hit.lang, data: buf });
        }
        if (hits.length) return hits;
      } catch (e) { /* 该工具解不出来，换下一个候选 */ }
    }
  } finally {
    try { await fsp.rm(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }
  /* 系统解压工具都没有（或格式不支持）时，用内置 7-Zip WASM 兜底 */
  let wasmErr = null;
  try {
    return await extractWithWasm7z(data, kind, langs, preferredName, dual);
  } catch (e) {
    if (e && e.code === 'ASSRT_NO_FILE') throw e;
    wasmErr = e;
  }
  if (listed && noFile) throw subError('ASSRT_NO_FILE', '压缩包里没有可用字幕', 422);
  if (listed) throw subError('EXTRACT_FAILED', '压缩包解压失败', 422);
  if (wasmErr && wasmErr.code === 'WASM_UNAVAILABLE') {
    throw subError('UNSUPPORTED_ARCHIVE', '暂不支持 rar/7z 压缩包字幕（服务器缺少内置 7z-wasm，请在服务端执行 npm install）', 422);
  }
  if (wasmErr && wasmErr.code === 'WASM_EXTRACT_FAILED') {
    throw subError('EXTRACT_FAILED', '压缩包解压失败', 422);
  }
  throw subError('UNSUPPORTED_ARCHIVE', '暂不支持 rar/7z 压缩包字幕（服务器未找到可用的解压工具）', 422);
}

/* ── 配置（Assrt token，AES-GCM 加密存 settings，永不回显） ── */
function readAssrtConfig(db) {
  const raw = DB.getSetting(db, CFG_KEY, '');
  if (!raw) return { token: '' };
  const obj = ALIST.decryptCred(DB.secret(db), raw);
  return { token: obj && typeof obj.token === 'string' ? obj.token : '' };
}

function saveAssrtConfig(db, token) {
  const t = String(token == null ? '' : token).trim();
  if (t.length > 300) throw subError('BAD_TOKEN', 'Token 过长', 400);
  if (t) DB.setSetting(db, CFG_KEY, ALIST.encryptCred(DB.secret(db), { token: t }));
  else DB.setSetting(db, CFG_KEY, '');
  return { configured: !!t };
}

function assrtConfigured(db) {
  return !!readAssrtConfig(db).token;
}

/* ── 出站二进制下载：公网校验 + DNS pin + 最多 2 次跳转，每次跳转都重新校验 ── */
function fetchBinary(rawUrl, opts) {
  const o = opts || {};
  const maxBytes = o.maxBytes || MAX_SUB_BYTES;
  const timeout = o.timeout || ASSRT_TIMEOUT;
  let current = String(rawUrl || '');
  let hop = 0;
  function once(url) {
    return ALIST.resolvePublicTarget(url).then(function (target) {
      return new Promise(function (resolve, reject) {
        const u = target.url;
        const secure = u.protocol === 'https:';
        const reqOpts = {
          host: target.address,
          port: Number(u.port) || (secure ? 443 : 80),
          path: u.pathname + u.search,
          method: 'GET',
          headers: { host: u.host, 'accept-encoding': 'identity', 'user-agent': 'FM-Subs/1.0' },
          timeout: timeout
        };
        if (secure && !net.isIP(u.hostname)) reqOpts.servername = u.hostname;
        const req = (secure ? https : http).request(reqOpts, function (res) {
          const status = res.statusCode || 0;
          if (status >= 300 && status < 400 && res.headers.location) {
            res.resume();
            if (hop >= 2) return reject(subError('SUB_REDIRECT', '字幕源跳转过多', 502));
            hop++;
            let next;
            try { next = new URL(String(res.headers.location), u).toString(); }
            catch (e) { return reject(subError('SUB_REDIRECT', '字幕源跳转地址无效', 502)); }
            return resolve({ redirect: next });
          }
          if (status !== 200) { res.resume(); return reject(subError('SUB_UPSTREAM', '字幕源返回 ' + status, 502)); }
          const chunks = [];
          let size = 0;
          let done = false;
          res.on('data', function (c) {
            if (done) return;
            size += c.length;
            if (size > maxBytes) { done = true; res.destroy(); reject(subError('SUB_TOO_LARGE', '字幕文件过大', 413)); return; }
            chunks.push(c);
          });
          res.on('end', function () { if (!done) resolve({ data: Buffer.concat(chunks) }); });
          res.on('error', function (e) { if (!done) { done = true; reject(subError('SUB_UPSTREAM', (e && e.message) || '网络错误', 502)); } });
        });
        req.on('timeout', function () { req.destroy(subError('SUB_TIMEOUT', '字幕源超时', 504)); });
        req.on('error', function (e) {
          reject(e && e.code === 'SUB_TIMEOUT' ? e : subError('SUB_UPSTREAM', '字幕源不可达', 502));
        });
        req.end();
      });
    });
  }
  function step(url) {
    return once(url).then(function (r) {
      if (r.redirect) return step(r.redirect);
      return r.data;
    });
  }
  return step(current);
}

/* ── Assrt provider ── */
/* 官方备用域名（与主域同 IP，证书只签 *.assrt.net，连它时 SNI 仍按主域） */
const ASSRT_FALLBACK_HOST = 'https://api.makedie.me';

function assrtParse(j) {
  const st = Number(j && j.status);
  if (st === 20001) throw subError('ASSRT_AUTH', '字幕源 Token 无效', 502);
  /* 30900 = 超出请求频率（20 次/分钟，按 token + IP 合计），assrt.net 返回 HTTP 509 */
  if (st === 30900) throw subError('ASSRT_QUOTA', '字幕源请求过于频繁，请稍后再试', 429);
  if (st !== 0) throw subError('ASSRT_ERROR', (j && (j.errmsg || j.message)) || '字幕源返回错误', 502);
  return j;
}

function assrtNetError(e) {
  const c = e && e.code;
  if (c === 'ALIST_TIMEOUT') return subError('ASSRT_TIMEOUT', '字幕源超时', 504);
  if (c === 'ALIST_AUTH_FAILED') return subError('ASSRT_AUTH', '字幕源 Token 无效', 502);
  if (c === 'RATE_LIMIT' || c === 'ALIST_RATE_LIMIT') return subError('ASSRT_QUOTA', '字幕源配额已用完', 429);
  if (c === 'BAD_HOST') return subError('ASSRT_BAD_HOST', '字幕源地址不可用', 502);
  if (c === 'ALIST_UNEXPECTED_REDIRECT') return subError('ASSRT_REDIRECT', '字幕源发生异常跳转', 502);
  if (c === 'ALIST_BAD_RESPONSE') return subError('ASSRT_BAD_RESPONSE', '字幕源返回异常响应', 502);
  return subError('ASSRT_UNREACHABLE', '字幕源暂时不可用', 502);
}

function assrtGet(cfg, apiPath) {
  const token = String((cfg && cfg.token) || '');
  if (!token) return Promise.reject(subError('ASSRT_UNCONFIGURED', '未配置字幕源', 400));
  const opts = {
    method: 'GET', token: 'Bearer ' + token, timeout: ASSRT_TIMEOUT, maxBytes: 1024 * 1024,
    acceptErrorStatus: true   /* 鉴权失败是 HTTP 400 + JSON status:20001，要读 body 才能给出准确提示 */
  };
  const once = function (host, servername) {
    return ALIST.requestJson({ host: host }, apiPath, null, servername ? Object.assign({ servername: servername }, opts) : opts);
  };
  const shortPath = String(apiPath || '').split('?')[0];
  return once(ASSRT_HOST).then(assrtParse, function (e1) {
    console.warn('[subs] assrt ' + shortPath + ' 失败：' + ((e1 && e1.code) || '') + ' ' + ((e1 && e1.message) || ''));
    /* 主域网络失败时换备用域名再试一次（DNS 污染 / 线路被拦时备用域有时还能通） */
    return once(ASSRT_FALLBACK_HOST, 'api.assrt.net').then(assrtParse, function (e2) {
      console.warn('[subs] assrt ' + shortPath + ' 备用域名也失败：' + ((e2 && e2.code) || '') + ' ' + ((e2 && e2.message) || ''));
      throw assrtNetError(e2);
    });
  });
}

/* Assrt 的语言标记：langchs/langcht/langeng/langdou，兼容数组和 {langchs:true} 映射 */
const ASSRT_LANG_TOKEN = {
  chs: 'zh-Hans', sc: 'zh-Hans', gb: 'zh-Hans', hans: 'zh-Hans', cn: 'zh-Hans',
  cht: 'zh-Hant', tc: 'zh-Hant', big5: 'zh-Hant', hant: 'zh-Hant', tw: 'zh-Hant', hk: 'zh-Hant',
  eng: 'en', jpn: 'ja', jp: 'ja', kor: 'ko', kr: 'ko',
  fra: 'fr', fre: 'fr', ger: 'de', deu: 'de', spa: 'es', rus: 'ru'
};
function assrtLangTokens(x) {
  const out = [];
  function push(v) {
    if (Array.isArray(v)) v.forEach(function (t) { out.push(String(t || '').toLowerCase()); });
    else if (v && typeof v === 'object') Object.keys(v).forEach(function (k) { if (v[k]) out.push(String(k).toLowerCase()); });
  }
  if (x && x.lang) push(x.lang.langlist);
  if (x && x.m_langn) push(x.m_langn);
  return out;
}

function assrtLang(x, fallback) {
  const hit = [];
  for (const t of assrtLangTokens(x)) {
    const key = t.replace(/^lang/, '');
    if (key === 'dou') continue;
    const l = LANG[t] || ASSRT_LANG_TOKEN[key];
    if (l) hit.push(l);
  }
  if (hit.length) {
    /* 双语条目可能同时带 langeng/langchs/langdou：中文优先，简中优先于繁中 */
    if (hit.indexOf('zh-Hans') >= 0) return 'zh-Hans';
    if (hit.indexOf('zh-Hant') >= 0) return 'zh-Hant';
    return hit[0];
  }
  const d = String((x && x.lang && x.lang.desc) || (x && x.m_lang) || fallback || '').replace(/&nbsp;/gi, ' ');
  if (/简/.test(d)) return 'zh-Hans';
  if (/繁/.test(d)) return 'zh-Hant';
  if (/英|english/i.test(d)) return 'en';
  if (/日|japanese|日本語/i.test(d)) return 'ja';
  if (/韩|韓|korean/i.test(d)) return 'ko';
  const l2 = normLang(d);
  return l2 && l2.length <= 5 ? l2 : '';
}

/* 一个条目可能同时包含多种语言（双语/中英）：返回全部语言，主语言排最前 */
function assrtLangs(x) {
  const out = [];
  let dou = false;
  function add(l) { if (l && out.indexOf(l) < 0) out.push(l); }
  for (const t of assrtLangTokens(x)) {
    const key = t.replace(/^lang/, '');
    if (key === 'dou') { dou = true; continue; }
    add(LANG[t] || ASSRT_LANG_TOKEN[key]);
  }
  const d = String((x && x.lang && x.lang.desc) || (x && x.m_lang) || '').replace(/&nbsp;/gi, ' ');
  if (/简/.test(d)) add('zh-Hans');
  if (/繁/.test(d)) add('zh-Hant');
  if (/英|english/i.test(d)) add('en');
  if (/日|japanese|日本語/i.test(d)) add('ja');
  if (/韩|韓|korean/i.test(d)) add('ko');
  if (dou) {
    if (!out.some(function (l) { return langFamily(l) === 'zh'; })) add('zh-Hans');
    if (!out.some(function (l) { return langFamily(l) === 'en'; })) add('en');
  }
  const primary = assrtLang(x);
  if (primary) {
    const i = out.indexOf(primary);
    if (i > 0) { out.splice(i, 1); out.unshift(primary); }
    else if (i < 0) out.unshift(primary);
  }
  return out;
}

/* 搜索结果的类型字段（新版给文本 subtype，旧版给数字 subtype + m_subtype 文本） */
function assrtSubtype(x) {
  const a = x && x.subtype != null ? String(x.subtype) : '';
  const b = x && x.m_subtype != null ? String(x.m_subtype) : '';
  return /^[0-9]+$/.test(a) ? (b || a) : (a || b);
}

/* 统一成规范字幕格式名；显示与过滤都用它 */
function assrtFormat(x) {
  const raw = assrtSubtype(x);
  if (/subrip|srt/i.test(raw)) return 'srt';
  if (/ssa/i.test(raw)) return 'ssa';
  if (/ass/i.test(raw)) return 'ass';
  if (/vtt|webvtt/i.test(raw)) return 'vtt';
  if (/sup/i.test(raw)) return 'sup';
  if (/vobsub|idx|sub/i.test(raw)) return 'sub';
  const ext = extOf((x && (x.filename || x.sub_name)) || '');
  return ext || raw.toLowerCase();
}

/* 搜索结果兼容旧版（fileid / sub_name / m_* / score / down_count）与新版（id / native_name / subtype / lang） */
function assrtNormalizeSearch(s) {
  const src = s || {};
  const id = src.id != null && src.id !== '' ? src.id : src.fileid;
  const langs = assrtLangs(src);
  const lang = langs[0] || assrtLang(src);
  const title = String(src.native_name || src.m_title || src.m_videoname || src.videoname || src.sub_name || src.filename || '');
  const filename = String(src.filename || src.sub_name || '');
  const score = Number(src.down_count || src.vote_score || src.score || 0) || 0;
  const downloads = Number(src.down_count != null ? src.down_count : (src.download_count != null ? src.download_count : 0)) || 0;
  const source = String(src.release_site || src.source || '').trim();
  return {
    provider: 'assrt',
    id: id == null ? '' : String(id),
    title: title,
    filename: filename,
    lang: lang,
    langs: langs,
    label: String((src.lang && src.lang.desc) || src.m_lang || labelFor(lang)).replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim(),
    format: assrtFormat(src),
    source: source,
    downloads: downloads,
    score: score
  };
}

function assrtSearchUrl(q, isFile) {
  /* 手动搜索按普通关键词查（和网页搜索一致，交给 Assrt 按相关度返回）；
     自动匹配传的是视频文件名，才加 is_file=1 让它忽略片名外的发布参数 */
  return '/v1/sub/search?q=' + encodeURIComponent(q) + '&cnt=15&pos=0' + (isFile ? '&is_file=1' : '');
}

function assrtSearch(cfg, opts) {
  const o = opts || {};
  const q = String(o.q || '').trim();
  if (q.length < 2) return Promise.resolve([]);
  const api = assrtSearchUrl(q, o.isFile !== false);
  return assrtGet(cfg, api).then(function (j) {
    const list = (j && j.sub && Array.isArray(j.sub.subs)) ? j.sub.subs : [];
    return list.map(assrtNormalizeSearch).filter(function (x) { return x.id; });
  });
}

/* 搜索面板的结果排序：保持 Assrt 搜索接口返回的顺序（其默认即按相关度），
   不再按语言偏好/下载量重排，与网页 ?sort=relevance 的观感一致。 */
function relevanceResults(list) {
  return (Array.isArray(list) ? list : []).slice();
}

function assrtDetail(cfg, id) {
  return assrtGet(cfg, '/v1/sub/detail?id=' + encodeURIComponent(String(id || ''))).then(function (j) {
    const subs = (j && j.sub && Array.isArray(j.sub.subs)) ? j.sub.subs : [];
    return subs[0] || null;
  });
}

/* 详情里可用于列表展示的元信息：来源（制作/转载说明）与下载次数 */
function assrtMetaFromDetail(detail) {
  if (!detail) return null;
  const producer = detail.producer && typeof detail.producer === 'object' ? detail.producer : {};
  return {
    source: String(producer.source || detail.release_site || '').trim(),
    downloads: Number(detail.down_count != null ? detail.down_count : 0) || 0
  };
}

/* 搜索接口只返回基础字段，来源/下载次数要补查详情；短期缓存，避免反复消耗详情配额 */
const assrtMetaCache = new Map();
const ASSRT_META_TTL = 10 * 60e3;

function assrtDetailMeta(cfg, id) {
  const key = String(id || '');
  if (!key) return Promise.resolve(null);
  const hit = assrtMetaCache.get(key);
  if (hit && Date.now() - hit.at < ASSRT_META_TTL) return Promise.resolve(hit.meta);
  return assrtDetail(cfg, key).then(function (d) {
    const meta = assrtMetaFromDetail(d);
    if (meta) {
      assrtMetaCache.set(key, { at: Date.now(), meta: meta });
      if (assrtMetaCache.size > 300) {
        const oldest = assrtMetaCache.keys().next().value;
        if (oldest) assrtMetaCache.delete(oldest);
      }
    }
    return meta;
  }, function () { return hit ? hit.meta : null; });
}

/* 给搜索结果补来源/下载次数：只补前 limit 条，失败/超时不影响搜索结果本身。
   opts.concurrency 控制并发（默认 2），opts.timeoutMs 控制整体等待（默认调用方决定），
   opts.fetchMeta 可注入详情读取函数，便于单测。 */
function assrtEnrichResults(cfg, list, limit, opts) {
  const items = Array.isArray(list) ? list : [];
  const o = opts || {};
  const n = Math.min(items.length, limit == null ? 8 : Math.max(0, Number(limit) || 0));
  const concurrency = Math.max(1, Math.min(n || 1, Number(o.concurrency) || 2));
  const timeoutMs = Math.max(0, Number(o.timeoutMs) || 0);
  const fetchMeta = typeof o.fetchMeta === 'function'
    ? o.fetchMeta
    : function (c) { return assrtDetailMeta(cfg, c.id); };
  let cursor = 0;
  let stopped = false;

  function enrich(c) {
    if (!c || (c.source && c.downloads > 0)) return Promise.resolve();
    return Promise.resolve().then(function () { return fetchMeta(c); }).then(function (meta) {
      if (!meta || stopped) return;
      if (meta.source) c.source = meta.source;
      if (!(c.downloads > 0)) c.downloads = meta.downloads;
    }, function () {});
  }

  async function worker() {
    while (!stopped) {
      const i = cursor++;
      if (i >= n) return;
      await enrich(items[i]);
    }
  }

  const run = Promise.all(Array.from({ length: concurrency }, worker));
  if (!timeoutMs) return run.then(function () { return items; });
  return new Promise(function (resolve) {
    let done = false;
    function finish() {
      if (done) return;
      done = true;
      stopped = true;
      resolve(items);
    }
    const timer = setTimeout(finish, timeoutMs);
    run.then(function () { clearTimeout(timer); finish(); },
             function () { clearTimeout(timer); finish(); });
  });
}

/* 从详情里挑出可下载的字幕文件（直链优先，其次压缩包） */
function assrtFiles(detail, langs) {
  if (!detail) return [];
  const list = [];
  const lang = assrtLang(detail);
  const base = langRank(lang, langs);
  const files = Array.isArray(detail.filelist) ? detail.filelist : [];
  files.forEach(function (f) {
    const name = String((f && (f.f || f.name)) || '');
    const url = String((f && f.url) || '');
    if (!url) return;
    const ext = extOf(name);
    if (!SUB_EXT.has(ext)) return;
    const p = parseSubName(name);
    const fl = (p && p.lang) || lang;
    list.push({
      name: name, url: url, ext: ext, lang: fl,
      rank: langRank(fl, langs),
      archive: false
    });
  });
  if (detail.url) {
    const nm = String(detail.filename || '');
    const ext = extOf(nm);
    list.push({ name: nm, url: String(detail.url), ext: ext, lang: lang, rank: base + 50, archive: true });
  }
  list.sort(function (a, b) { return a.rank - b.rank; });
  return list;
}

function pickArchiveCandidates(entries, langs, preferredName) {
  const cands = [];
  for (const ent of entries) {
    const full = String(ent.name || '').replace(/\\/g, '/');
    if (!full || /\/$/.test(full)) continue;
    if (/(^|\/)__MACOSX\//.test(full)) continue;
    const nm = full.slice(full.lastIndexOf('/') + 1);
    if (!nm || nm.charAt(0) === '.' || nm.charAt(0) === '-') continue;   // 跳过隐藏文件/系统垃圾/以 - 开头的怪异名字
    const p = parseSubName(nm);
    if (!p) continue;
    let rank = langRank(p.lang, langs);
    if (preferredName && nm.toLowerCase().indexOf(String(preferredName).toLowerCase()) >= 0) rank -= 2;
    cands.push({ name: nm, path: full, ext: p.ext, lang: p.lang, rank: rank, data: ent.data });
  }
  cands.sort(function (a, b) { return a.rank - b.rank; });
  return cands;
}

function pickFromArchive(entries, langs, preferredName) {
  const cands = pickArchiveCandidates(entries, langs, preferredName);
  return cands[0] || null;
}

/* 双语：从压缩包里的候选挑出中文和英文各一条（只有一条时原样返回）。
   优先「同名主体」的一对：剥离语言标记后 base 相同，基本就是同一版本的字幕；
   名字对不上时才退回各挑一条（同一压缩包仍是同一次下载，比跨条目混搭可靠）。 */
function pickDualFromArchive(entries, langs, preferredName) {
  const cands = pickArchiveCandidates(entries, langs, preferredName);
  if (!cands.length) return [];
  const baseOf = function (c) {
    const p = parseSubName(c.name);
    return (p && p.base ? p.base : c.name).toLowerCase();
  };
  const zhs = cands.filter(function (c) { return langFamily(c.lang) === 'zh'; });
  const ens = cands.filter(function (c) { return langFamily(c.lang) === 'en'; });
  for (const z of zhs) {
    const e = ens.find(function (c) { return baseOf(c) === baseOf(z); });
    if (e) return [z, e];
  }
  const out = [];
  if (zhs.length) out.push(zhs[0]);
  if (ens.length && ens[0] !== zhs[0]) out.push(ens[0]);
  if (!out.length) out.push(cands[0]);
  return out;
}

/* 下载字幕（按 id）：详情 → 直链/压缩包 → 解包/解码 → UTF-8 文本。
   dual=true 时尽量从同一条目里同时取回中文和英文两条字幕。 */
function assrtFetchCore(cfg, opts, dual) {
  const o = opts || {};
  const langs = Array.isArray(o.langs) && o.langs.length ? o.langs : DEFAULT_LANGS;
  const preferred = o.query ? guessQuery(o.query) : '';
  return assrtDetail(cfg, o.id).then(function (detail) {
    if (!detail) throw subError('ASSRT_NOT_FOUND', '字幕不存在', 404);
    const files = assrtFiles(detail, langs);
    if (!files.length) throw subError('ASSRT_NO_FILE', '该字幕没有可下载的文件', 422);
    let lastErr = null;
    const tries = files.slice(0, dual ? 6 : 4);
    const candidates = [];
    const seen = new Set();
    let idx = 0;

    /* 双语配对只发生在同一次下载（同一个文件/压缩包）内部：
       跨文件凑出来的中英多半是两个版本的字幕，时间轴对不上，挂出来中英各说各话 */
    function dualPairReady() {
      const batch = new Map();
      for (const c of candidates) {
        let b = batch.get(c.batch);
        if (!b) { b = { zh: false, en: false }; batch.set(c.batch, b); }
        if (langFamily(c.lang) === 'zh') b.zh = true;
        if (langFamily(c.lang) === 'en') b.en = true;
      }
      for (const b of batch.values()) if (b.zh && b.en) return true;
      return false;
    }

    function wantMore() {
      if (!dual) return candidates.length === 0 && idx < tries.length;
      return !dualPairReady() && idx < tries.length;
    }

    function collect(entry, batch) {
      const key = [entry.name, entry.ext, entry.lang, entry.data.length].join('|');
      if (seen.has(key)) return;
      seen.add(key);
      entry.batch = batch;
      candidates.push(entry);
    }

    function next() {
      if (!wantMore()) return Promise.resolve();
      const f = tries[idx++];
      const batch = idx;   // 同一次下载（这个文件/压缩包）里解出的字幕同属一批
      return fetchBinary(f.url, { maxBytes: MAX_ARCHIVE_BYTES, timeout: 15000 }).then(function (data) {
        if (!data || !data.length) throw subError('ASSRT_EMPTY', '字幕文件为空', 502);
        const kind = archiveKindOf(data);
        if (kind === 'rar' || kind === '7z') {
          return extractArchiveEntries(data, kind, langs, preferred, dual).then(function (hits) {
            if (!hits.length) throw subError('ASSRT_NO_FILE', '压缩包里没有可用字幕', 422);
            for (const hit of hits) {
              collect({ name: hit.name, ext: hit.ext, lang: hit.lang || f.lang, data: hit.data }, batch);
            }
            return next();
          });
        }
        if (kind === 'zip') {
          const entries = unzip(data);
          if (dual) {
            const picks = pickDualFromArchive(entries, langs, preferred);
            if (!picks.length) throw subError('ASSRT_NO_FILE', '压缩包里没有可用字幕', 422);
            for (const hit of picks) {
              collect({ name: hit.name, ext: hit.ext, lang: hit.lang || f.lang, data: hit.data }, batch);
            }
          } else {
            const hit = pickFromArchive(entries, langs, preferred);
            if (!hit) throw subError('ASSRT_NO_FILE', '压缩包里没有可用字幕', 422);
            collect({ name: hit.name, ext: hit.ext, lang: hit.lang || f.lang, data: hit.data }, batch);
          }
        } else {
          /* 直链本身就是字幕文件 */
          const name = f.name || ('subtitle.' + (f.ext || 'srt'));
          const p = parseSubName(name);
          const ext = (p && p.ext) || extOf(name) || f.ext || 'srt';
          if (!SUB_EXT.has(ext)) throw subError('ASSRT_NO_FILE', '不是支持的字幕格式', 422);
          collect({ name: name, ext: ext, lang: (p && p.lang) || f.lang, data: data }, batch);
        }
        return next();
      }).catch(function (e) {
        lastErr = e;
        return next();
      });
    }

    return next().then(function () {
      if (!candidates.length) throw lastErr || subError('ASSRT_NO_FILE', '字幕下载失败', 502);
      let chosen;
      if (!dual) {
        chosen = [candidates[0]];
      } else {
        /* 只从同一批下载里取中英一对；凑不出完整的一对就只回最好的一条，绝不跨批次混版本 */
        const byPref = function (a, b) { return langRank(a.lang, langs) - langRank(b.lang, langs); };
        const batches = new Map();
        for (const c of candidates) {
          const arr = batches.get(c.batch);
          if (arr) arr.push(c); else batches.set(c.batch, [c]);
        }
        chosen = [];
        for (const arr of batches.values()) {
          const zhs = arr.filter(function (c) { return langFamily(c.lang) === 'zh'; }).sort(byPref);
          const ens = arr.filter(function (c) { return langFamily(c.lang) === 'en'; }).sort(byPref);
          if (zhs.length && ens.length) { chosen = [zhs[0], ens[0]]; break; }
        }
        if (!chosen.length) chosen = [candidates.slice().sort(byPref)[0]];
        /* 中文排前：服务端排序与客户端双语合并都按这个顺序取 */
        chosen.sort(function (a, b) {
          const fa = langFamily(a.lang) === 'zh' ? 0 : 1;
          const fb = langFamily(b.lang) === 'zh' ? 0 : 1;
          return fa - fb || byPref(a, b);
        });
      }
      return chosen.map(function (r) {
        const dec = decodeSubText(r.data);
        const lang = r.lang || '';
        return {
          provider: 'assrt', providerId: String(o.id), name: r.name, ext: r.ext,
          lang: lang, label: labelFor(lang), text: dec.text
        };
      });
    });
  });
}

function assrtFetch(cfg, opts) {
  return assrtFetchCore(cfg, opts, false).then(function (list) { return list[0]; });
}

function assrtFetchBilingual(cfg, opts) {
  return assrtFetchCore(cfg, opts, true);
}

const providers = {
  assrt: { id: 'assrt', search: assrtSearch, fetch: assrtFetch, fetchBilingual: assrtFetchBilingual }
};

function getProvider(id) {
  return providers[String(id || 'assrt')] || null;
}

/* 搜索关键词相似度 + 语言偏好的排序 */
function normText(s) {
  return String(s || '').toLowerCase().replace(/[._\-\[\]()【】（）:：,，!！?？'"“”‘’·]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function rankCandidates(list, langs, q) {
  const nq = normText(q);
  const toks = nq.split(' ').filter(function (t) { return t.length > 1; });
  return (Array.isArray(list) ? list : []).map(function (c) {
    let lr = langRank(c.lang, langs);
    if (Array.isArray(c.langs)) {
      for (const l of c.langs) lr = Math.min(lr, langRank(l, langs));
    }
    let score = lr * 10;
    const nt = normText((c.title || '') + ' ' + (c.filename || ''));
    if (nq && nt) {
      if (nt.indexOf(nq) >= 0 || nq.indexOf(nt) >= 0) score -= 30;
      else if (toks.length) {
        let hit = 0;
        for (const t of toks) if (nt.indexOf(t) >= 0) hit++;
        score -= Math.round(20 * hit / toks.length);
      }
    }
    score -= Math.min(15, Math.log10(1 + Math.max(0, Number(c.score) || 0)) * 5);
    /* 播放器只吃文本字幕：SUP/VobSub 这类图片字幕排后，免得自动下载先浪费一次详情配额 */
    if (c.format && !SUB_EXT.has(c.format)) score += 40;
    return Object.assign({}, c, { rank: score });
  }).sort(function (a, b) { return a.rank - b.rank; });
}

/* ── 下载缓存（<dataDir>/subs/index.json + 内容文件） ── */
function cacheKey(libId, rel) {
  return crypto.createHash('sha1').update(String(libId || '') + '|' + String(rel || '')).digest('hex');
}

function cacheFileName(entry) {
  return crypto.createHash('sha1').update([entry.provider || '', entry.providerId || '', entry.name || '', entry.lang || ''].join('|')).digest('hex') + '.' + (entry.ext || 'srt');
}

async function readCacheIndex(dir) {
  try {
    const j = JSON.parse(await fsp.readFile(path.join(dir, 'index.json'), 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch (e) { return {}; }
}

async function writeCacheIndex(dir, idx) {
  await fsp.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, 'index.json.' + process.pid + '.tmp');
  await fsp.writeFile(tmp, JSON.stringify(idx));
  await fsp.rename(tmp, path.join(dir, 'index.json'));
}

async function listCached(dir, libId, rel) {
  const idx = await readCacheIndex(dir);
  const arr = idx[cacheKey(libId, rel)];
  return Array.isArray(arr) ? arr.filter(function (e) { return e && e.file; }) : [];
}

async function putCached(dir, libId, rel, entry) {
  const ext = SUB_EXT.has(entry.ext) ? entry.ext : 'srt';
  const file = cacheFileName(Object.assign({}, entry, { ext: ext }));
  const full = path.join(dir, file);
  await fsp.mkdir(dir, { recursive: true });
  const tmp = full + '.' + process.pid + '.tmp';
  await fsp.writeFile(tmp, Buffer.from(String(entry.text || ''), 'utf8'));
  await fsp.rename(tmp, full);
  const idx = await readCacheIndex(dir);
  const k = cacheKey(libId, rel);
  const arr = (Array.isArray(idx[k]) ? idx[k] : []).filter(function (e) { return e && e.file !== file; });
  const rec = {
    provider: entry.provider || '', providerId: String(entry.providerId || ''),
    name: entry.name || ('subtitle.' + ext), ext: ext,
    lang: entry.lang || '', label: entry.label || labelFor(entry.lang),
    file: file, fetchedAt: Date.now()
  };
  arr.unshift(rec);
  idx[k] = arr.slice(0, 8);
  await writeCacheIndex(dir, idx);
  return rec;
}

/* 清掉某条视频的全部缓存字幕：索引摘条目 + 删内容文件。
   文件名走白名单校验（与 serve.js subCachePath 同一形态），防索引被污染后路径越界。 */
async function clearCached(dir, libId, rel) {
  const idx = await readCacheIndex(dir);
  const k = cacheKey(libId, rel);
  const arr = Array.isArray(idx[k]) ? idx[k] : [];
  let removed = 0;
  for (const e of arr) {
    const f = e && e.file;
    if (!/^[a-f0-9]{40}\.(srt|ass|ssa|vtt)$/.test(String(f || ''))) continue;
    try { await fsp.unlink(path.join(dir, f)); removed++; } catch (err) {}
  }
  if (idx[k]) {
    delete idx[k];
    await writeCacheIndex(dir, idx);
  }
  return removed;
}

/* ── 简单频率限制（内存，按用户/全局） ── */
const rateBuckets = new Map();
function allowRate(key, gapMs, maxInWindow, windowMs) {
  const now = Date.now();
  const b = rateBuckets.get(key) || { last: 0, hits: [] };
  if (now - b.last < (gapMs || 0)) return false;
  b.hits = b.hits.filter(function (t) { return now - t < (windowMs || 3600e3); });
  if (b.hits.length >= (maxInWindow || 30)) return false;
  b.last = now;
  b.hits.push(now);
  rateBuckets.set(key, b);
  if (rateBuckets.size > 256) {
    for (const [k, v] of rateBuckets) if (now - v.last > 3600e3) rateBuckets.delete(k);
  }
  return true;
}

function resetRate() { rateBuckets.clear(); }

module.exports = {
  SUB_EXT: SUB_EXT,
  DEFAULT_LANGS: DEFAULT_LANGS,
  MAX_SUB_BYTES: MAX_SUB_BYTES,
  subError: subError,
  normLang: normLang,
  langFamily: langFamily,
  labelFor: labelFor,
  langRank: langRank,
  extOf: extOf,
  parseSubName: parseSubName,
  videoBase: videoBase,
  findLocalSubs: findLocalSubs,
  guessQuery: guessQuery,
  decodeSubText: decodeSubText,
  normalizeSubText: normalizeSubText,
  unzip: unzip,
  archiveKindOf: archiveKindOf,
  extractToolCandidates: extractToolCandidates,
  parseToolList: parseToolList,
  extractArchiveEntries: extractArchiveEntries,
  extractWithWasm7z: extractWithWasm7z,
  fetchBinary: fetchBinary,
  readAssrtConfig: readAssrtConfig,
  saveAssrtConfig: saveAssrtConfig,
  assrtConfigured: assrtConfigured,
  providers: providers,
  getProvider: getProvider,
  assrtSearch: assrtSearch,
  assrtSearchUrl: assrtSearchUrl,
  relevanceResults: relevanceResults,
  assrtMetaFromDetail: assrtMetaFromDetail,
  assrtEnrichResults: assrtEnrichResults,
  assrtDetail: assrtDetail,
  assrtLang: assrtLang,
  assrtLangs: assrtLangs,
  assrtFormat: assrtFormat,
  assrtNormalizeSearch: assrtNormalizeSearch,
  assrtFetch: assrtFetch,
  assrtFetchBilingual: assrtFetchBilingual,
  pickArchiveCandidates: pickArchiveCandidates,
  pickFromArchive: pickFromArchive,
  pickDualFromArchive: pickDualFromArchive,
  rankCandidates: rankCandidates,
  cacheKey: cacheKey,
  readCacheIndex: readCacheIndex,
  listCached: listCached,
  putCached: putCached,
  clearCached: clearCached,
  allowRate: allowRate,
  resetRate: resetRate
};
