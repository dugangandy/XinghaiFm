/* subs.js 纯逻辑单测：文件名/语言解析、同 stem 匹配、编码转换、zip 读取、
   候选排序、SSRF 拦截、配置加密往返。跑法：node --test test/subs.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const zlib = require('node:zlib');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const S = require('../tools/subs');
const DB = require('../db');

/* 手工拼一个最小 zip（stored / deflate 两种方法都支持），不引第三方库 */
function makeZip(files) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const raw = Buffer.isBuffer(f.data) ? f.data : Buffer.from(String(f.data), 'utf8');
    const method = f.deflate ? 8 : 0;
    const comp = method === 8 ? zlib.deflateRawSync(raw) : raw;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x800, 6);            // UTF-8 文件名
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(name.length, 26);
    local.push(lh, name, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x800, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += lh.length + name.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([Buffer.concat(local), cd, eocd]);
}

test('字幕文件名解析：语言 / forced / default / 分隔符', function () {
  const a = S.parseSubName('movie.zh-Hans.forced.srt');
  assert.equal(a.base, 'movie');
  assert.equal(a.lang, 'zh-Hans');
  assert.equal(a.forced, true);
  assert.equal(a.ext, 'srt');

  assert.equal(S.parseSubName('movie.chs.ass').lang, 'zh-Hans');
  assert.equal(S.parseSubName('movie.cht.srt').lang, 'zh-Hant');
  const en = S.parseSubName('movie.en.default.srt');
  assert.equal(en.lang, 'en');
  assert.equal(en.default, true);
  assert.equal(S.parseSubName('Movie_zh_CN.srt').lang, 'zh-CN');
  assert.equal(S.parseSubName('Movie_zh_CN.srt').base, 'movie');
  assert.equal(S.parseSubName('movie.zh.sdh.srt').sdh, true);
  assert.equal(S.parseSubName('movie.srt').lang, '');
  assert.equal(S.parseSubName('movie.mp4'), null);
  assert.equal(S.labelFor('zh-Hans'), '简体中文');
  assert.equal(S.labelFor('zh-Hant'), '繁體中文');
});

test('同目录同 stem 匹配：只要同名主体的字幕', function () {
  const names = ['movie.mp4', 'movie.srt', 'movie.zh.srt', 'movie.zh.ass', 'movie2.srt', 'other.srt', 'movie.en.vtt', 'movie.nfo'];
  const subs = S.findLocalSubs(names, 'movie.mp4');
  const got = subs.map(function (x) { return x.name; }).sort();
  assert.deepEqual(got, ['movie.en.vtt', 'movie.srt', 'movie.zh.ass', 'movie.zh.srt']);
  /* 带语言标记的排前面，default/forced 优先 */
  assert.ok(subs.findIndex(function (x) { return x.lang; }) < subs.findIndex(function (x) { return !x.lang; }));
});

test('搜索关键词清洗：去掉集数、清晰度、编码和括号', function () {
  const q = S.guessQuery('电影/Movie.2020.1080p.BluRay.x264-GROUP.mkv');
  assert.ok(q.indexOf('Movie') >= 0);
  assert.ok(q.indexOf('2020') >= 0);
  assert.ok(!/1080p|bluray|x264/i.test(q));
  assert.equal(S.guessQuery('剧集/名字.S01E02.720p.mp4').indexOf('S01E02'), -1);
  assert.equal(S.guessQuery('动漫/第12集_片名.mp4').indexOf('第12集'), -1);
});

test('编码规范化：UTF-8 / UTF-8 BOM / UTF-16LE / GBK→UTF-8', function () {
  assert.equal(S.decodeSubText(Buffer.from('你好', 'utf8')).text, '你好');
  assert.equal(S.decodeSubText(Buffer.from([0xEF, 0xBB, 0xBF, 0xE4, 0xBD, 0xA0, 0xE5, 0xA5, 0xBD])).text, '你好');
  assert.equal(S.decodeSubText(Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from('你好', 'utf16le')])).text, '你好');
  /* GBK 的「你好」：严格 UTF-8 解不出来，应退回 GB18030 */
  const gbk = Buffer.from([0xC4, 0xE3, 0xBA, 0xC3]);
  const d = S.decodeSubText(gbk);
  assert.equal(d.text, '你好');
  assert.equal(d.encoding, 'gb18030');
  assert.equal(S.normalizeSubText(gbk).toString('utf8'), '你好');
});

test('zip 读取器：stored 与 deflate、跳过目录与 "__MACOSX"', function () {
  const zip = makeZip([
    { name: 'a.srt', data: '1\n00:00:01,000 --> 00:00:02,000\n你好\n' },
    { name: 'sub/b.ass', data: '[Events]\nDialogue: 0,0:00:01.00,0:00:02.00\n', deflate: true },
    { name: '__MACOSX/._a.srt', data: 'junk' },
    { name: 'dir/', data: '' }
  ]);
  const out = S.unzip(zip);
  const byName = {};
  out.forEach(function (e) { byName[e.name] = e.data.toString('utf8'); });
  assert.ok(byName['a.srt'].indexOf('你好') >= 0);
  assert.ok(byName['sub/b.ass'].indexOf('[Events]') >= 0);
  assert.equal(byName['__MACOSX/._a.srt'], undefined);
  assert.equal(byName['dir/'], undefined);
  assert.throws(function () { S.unzip(Buffer.from('not a zip at all')); }, /压缩包|无效/);
});

test('压缩包挑选：支持子目录字幕，跳过 __MACOSX 与隐藏文件', function () {
  const entries = [
    { name: 'pack/Sub/movie.zh-Hans.srt', data: Buffer.from('zh') },
    { name: 'pack/movie.en.srt', data: Buffer.from('en') },
    { name: '__MACOSX/pack/._movie.zh-Hans.srt', data: Buffer.from('junk') },
    { name: 'pack/._movie.zh-Hans.srt', data: Buffer.from('junk') }
  ];
  const one = S.pickFromArchive(entries, ['zh-Hans', 'en'], 'movie');
  assert.equal(one.name, 'movie.zh-Hans.srt');
  assert.equal(one.path, 'pack/Sub/movie.zh-Hans.srt');
  const dual = S.pickDualFromArchive(entries, ['zh-Hans', 'en'], 'movie');
  assert.deepEqual(dual.map(function (x) { return x.name; }), ['movie.zh-Hans.srt', 'movie.en.srt']);
});

test('双语挑选：优先同名主体（同版本）的一对，不跨版本混搭', function () {
  /* zh 只有 v2，en 有 v1 和 v2：应配 v2+v2，而不是各挑第一条把 v2 中文配 v1 英文 */
  const entries = [
    { name: 'pack/movie.v2.zh.srt', data: Buffer.from('zh2') },
    { name: 'pack/movie.v1.en.srt', data: Buffer.from('en1') },
    { name: 'pack/movie.v2.en.srt', data: Buffer.from('en2') }
  ];
  const dual = S.pickDualFromArchive(entries, ['zh-Hans', 'en'], 'movie');
  assert.deepEqual(dual.map(function (x) { return x.name; }), ['movie.v2.zh.srt', 'movie.v2.en.srt']);
  /* 名字主体完全对不上时退回各挑一条（同一压缩包仍属同一次下载） */
  const loose = S.pickDualFromArchive([
    { name: 'pack/cn.chs.srt', data: Buffer.from('zh') },
    { name: 'pack/en.eng.srt', data: Buffer.from('en') }
  ], ['zh-Hans', 'en'], 'movie');
  assert.deepEqual(loose.map(function (x) { return x.name; }), ['cn.chs.srt', 'en.eng.srt']);
});

test('字幕缓存：putCached / listCached / clearCached 按视频隔离', async function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-subs-cache-'));
  try {
    await S.putCached(dir, 'l1', 'a/movie.mp4', { provider: 'assrt', providerId: '1', name: 'movie.zh.srt', ext: 'srt', lang: 'zh-Hans', text: '中' });
    await S.putCached(dir, 'l1', 'a/movie.mp4', { provider: 'assrt', providerId: '1', name: 'movie.en.srt', ext: 'srt', lang: 'en', text: 'en' });
    await S.putCached(dir, 'l1', 'b/other.mp4', { provider: 'assrt', providerId: '2', name: 'other.zh.srt', ext: 'srt', lang: 'zh-Hans', text: '别动我' });
    assert.equal((await S.listCached(dir, 'l1', 'a/movie.mp4')).length, 2);
    /* 只清当前影片：other 的条目与文件都必须原样保留 */
    const removed = await S.clearCached(dir, 'l1', 'a/movie.mp4');
    assert.equal(removed, 2);
    assert.deepEqual(await S.listCached(dir, 'l1', 'a/movie.mp4'), []);
    const rest = await S.listCached(dir, 'l1', 'b/other.mp4');
    assert.equal(rest.length, 1);
    assert.ok(fs.existsSync(path.join(dir, rest[0].file)), '其他视频的缓存文件不能被删');
    assert.equal(fs.readdirSync(dir).filter(function (f) { return /\.(srt|ass|ssa|vtt)$/.test(f); }).length, 1);
    /* 重复清除安全：没有条目时返回 0 */
    assert.equal(await S.clearCached(dir, 'l1', 'a/movie.mp4'), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rar/7z：魔数识别、工具输出解析与候选工具列表', function () {
  assert.equal(S.archiveKindOf(Buffer.from([0x50, 0x4B, 0x03, 0x04])), 'zip');
  assert.equal(S.archiveKindOf(Buffer.from('Rar!\x1a\x07\x00', 'latin1')), 'rar');
  assert.equal(S.archiveKindOf(Buffer.from([0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C])), '7z');
  assert.equal(S.archiveKindOf(Buffer.from('not archive')), '');
  assert.deepEqual(
    S.parseToolList('7z', 'Path = movie.zh.srt\nSize = 10\n\nPath = Sub/movie.en.srt\n'),
    ['movie.zh.srt', 'Sub/movie.en.srt']
  );
  assert.deepEqual(S.parseToolList('bsdtar', 'movie.zh.srt\r\nSub/movie.en.srt\r\n'), ['movie.zh.srt', 'Sub/movie.en.srt']);
  const tools = S.extractToolCandidates('rar');
  assert.ok(tools.length > 0 && tools.every(function (x) { return x.bin; }));
});

test('rar/7z：系统工具不可用时用内置 7z-wasm 解出中英字幕', async function () {
  /* 真实 7z 压缩包：pack/字幕/电影.movie.zh-Hans.srt + pack/字幕/movie.en.srt */
  const archive = Buffer.from(
    'N3q8ryccAARV+Swf1gAAAAAAAAAiAAAAAAAAAEzJe/rgAFgANl0AGIKCXAxmLN3AjXSfYB8suiGnGQtNvrZVwvTYfGj1H0gyC6Ti1FXMzau1XIGjkIbfxdu4ZAAAAAAAgTMHrg/R1LcIoJCgd17FQBiW5hmoXPS1crb3qFMdE7hVi9QuQArHkpSnVHs6L9u0V7MFzGblJxIS4PYTmXN0Hip01bt3xXRZnQBZ9t1ShAqOS4rstTCakgyfRSCiu1XPriGYPOZm/uL/0+34SQGuay0cx8VpYIib4nQET+tYfDXF85V5j9jOPYlc51abB8J/K2DVEO4AFwY+AQmAmAAHCwEAASMDAQEFXQAQAAAMgO4KAWgXizkAAA==',
    'base64'
  );
  const fake = [{ type: '7z', bin: 'no-such-7z-binary-for-fallback-test' }];
  const hits = await S.extractArchiveEntries(archive, '7z', ['zh-Hans', 'en'], 'movie', true, fake);
  assert.deepEqual(hits.map(function (h) { return h.name + '|' + h.lang; }),
    ['电影.movie.zh-Hans.srt|zh-Hans', 'movie.en.srt|en']);
  assert.ok(hits[0].data.toString('utf8').indexOf('你好世界') >= 0);
  assert.ok(hits[1].data.toString('utf8').indexOf('Hello world') >= 0);
  const prevExit = process.exitCode;
  await assert.rejects(
    function () { return S.extractWithWasm7z(Buffer.from('N3q8ryccAARbroken', 'latin1'), '7z', ['zh'], '', false); },
    function (e) { return e && e.code === 'WASM_EXTRACT_FAILED'; }
  );
  assert.equal(process.exitCode, prevExit, 'WASM 失败不应污染宿主 exitCode');
});

test('候选排序：语言偏好优先，其次标题匹配与热度', function () {
  const list = [
    { id: '1', title: 'Movie', lang: 'en', score: 999 },
    { id: '2', title: 'Other', lang: 'zh-Hans', score: 1 },
    { id: '3', title: 'Movie 2020', lang: 'zh-Hans', score: 50 }
  ];
  const ranked = S.rankCandidates(list, ['zh-Hans', 'zh-Hant', 'en'], 'Movie 2020');
  assert.equal(ranked[0].id, '3', '简中 + 标题匹配应排第一');
  assert.equal(ranked[ranked.length - 1].id, '1', '英文即使热度高也排在中文之后');
  assert.equal(S.langRank('zh-Hant', ['zh-Hans', 'zh-Hant']), 10);
});

test('搜索接口：手动搜索按普通关键词，自动匹配才带 is_file', function () {
  const manual = S.assrtSearchUrl('侏罗纪公园1', false);
  assert.ok(manual.indexOf('is_file=1') < 0, '手动搜索不应限制为文件名');
  assert.ok(manual.indexOf(encodeURIComponent('侏罗纪公园1')) > 0);
  const auto = S.assrtSearchUrl('Jurassic.Park.1993', true);
  assert.ok(auto.indexOf('is_file=1') > 0, '自动匹配应按视频文件名搜索');
});

test('搜索面板保持 Assrt 返回的相关度顺序，不按语言/热度重排', function () {
  const raw = [
    { id: '638273', title: '侏罗纪公园 1 2 3', lang: 'zh-Hans', score: 1886 },
    { id: '33165', title: '侏罗纪公园1', lang: 'zh-Hans', score: 315 },
    { id: '158940', title: '侏罗纪公园1-3', lang: 'zh-Hans', score: 408 }
  ];
  const out = S.relevanceResults(raw);
  assert.deepEqual(out.map(function (x) { return x.id; }), ['638273', '33165', '158940']);
  assert.notStrictEqual(out, raw, '返回新数组，避免调用方修改原结果');
});

test('详情元信息：来源优先制作说明，下载次数取 down_count', function () {
  assert.deepEqual(S.assrtMetaFromDetail({
    producer: { source: '原创翻译' }, release_site: '人人影视YYeTs', down_count: '223'
  }), { source: '原创翻译', downloads: 223 });
  assert.deepEqual(S.assrtMetaFromDetail({ release_site: '个人' }), { source: '个人', downloads: 0 });
  assert.equal(S.assrtMetaFromDetail(null), null);
});

test('搜索结果补全：合并来源/下载次数，单条失败不影响其他条目', async function () {
  const list = [{ id: '1' }, { id: '2' }, { id: '3' }];
  await S.assrtEnrichResults(null, list, 3, {
    concurrency: 2,
    fetchMeta: function (c) {
      if (c.id === '2') return Promise.reject(new Error('detail failed'));
      return Promise.resolve({ source: '来源' + c.id, downloads: Number(c.id) * 10 });
    }
  });
  assert.equal(list[0].source, '来源1');
  assert.equal(list[0].downloads, 10);
  assert.equal(list[1].source, undefined, '单条失败不应阻塞其他条目');
  assert.equal(list[2].source, '来源3');
  assert.equal(list[2].downloads, 30);
});

test('搜索结果补全：整体超时后返回已补到的部分，不卡住搜索', async function () {
  const list = [{ id: '1' }];
  const started = Date.now();
  await S.assrtEnrichResults(null, list, 1, {
    timeoutMs: 20,
    fetchMeta: function () { return new Promise(function () {}); }
  });
  assert.ok(Date.now() - started < 1000, '超时后应尽快返回');
});

test('Assrt 搜索结果归一化：新版 id/lang 映射与旧版 fileid/m_* 两种格式', function () {
  /* 新版（人人影视）：id + native_name + subtype + lang.langlist 对象 */
  const newer = S.assrtNormalizeSearch({
    id: 715078, native_name: '黑客帝国 The Matrix (1999)', videoname: 'The.Matrix.1999.1080p',
    subtype: 'Subrip(srt)', vote_score: 0, lang: { desc: '简', langlist: { langchs: true } }
  });
  assert.equal(newer.id, '715078');
  assert.equal(newer.title, '黑客帝国 The Matrix (1999)');
  assert.equal(newer.lang, 'zh-Hans');
  assert.equal(newer.format, 'srt');
  assert.equal(newer.label, '简');

  /* 旧版：fileid + sub_name + m_langn 数组 + 数字 subtype（文本在 m_subtype） */
  const older = S.assrtNormalizeSearch({
    fileid: '660639', sub_name: 'Interstellar.2014.PROPER.1080p.BluRay.rar',
    m_title: '星际穿越/Interstellar.2014.PROPER.1080p.BluRay', m_lang: '简&nbsp;繁',
    m_langn: ['langchs', 'langcht'], subtype: '2', m_subtype: 'Subrip(srt)',
    score: '0', down_count: '7462'
  });
  assert.equal(older.id, '660639');
  assert.equal(older.filename, 'Interstellar.2014.PROPER.1080p.BluRay.rar');
  assert.equal(older.lang, 'zh-Hans');
  assert.equal(older.format, 'srt');
  assert.equal(older.label, '简 繁');
  assert.equal(older.score, 7462);
  assert.equal(older.downloads, 7462, '旧版搜索结果的下载次数应保留');

  const withSource = S.assrtNormalizeSearch({
    id: 715079, native_name: '侏罗纪公园1', release_site: '人人影视YYeTs', down_count: 1886,
    subtype: 'Subrip(srt)', lang: { desc: '简', langlist: { langchs: true } }
  });
  assert.equal(withSource.source, '人人影视YYeTs');
  assert.equal(withSource.downloads, 1886);

  /* 双语 / SUP 图片字幕 / 繁体 */
  assert.equal(S.assrtLang({ lang: { langlist: { langdou: true, langeng: true, langchs: true } } }), 'zh-Hans');
  assert.equal(S.assrtLang({ m_langn: ['langcht'], m_lang: '繁' }), 'zh-Hant');
  assert.equal(S.assrtFormat({ m_subtype: 'SUP', subtype: '5' }), 'sup');
  assert.equal(S.assrtFormat({ subtype: 'SSA' }), 'ssa');
});

test('候选排序：SUP 图片字幕排在文本字幕之后', function () {
  const list = [
    { id: '1', title: 'Interstellar', lang: 'zh-Hans', format: 'sup', score: 5000 },
    { id: '2', title: 'Interstellar', lang: 'zh-Hans', format: 'srt', score: 0 }
  ];
  const ranked = S.rankCandidates(list, ['zh-Hans', 'en'], 'Interstellar');
  assert.equal(ranked[0].id, '2', '文本字幕应优先于 SUP');
});

test('双语条目：解析全部语言，英文偏好时也能命中', function () {
  assert.deepEqual(
    S.assrtLangs({ lang: { langlist: { langchs: true, langeng: true, langdou: true } } }),
    ['zh-Hans', 'en']
  );
  const bi = S.assrtNormalizeSearch({
    id: 1, native_name: 'Movie', subtype: 'Subrip(srt)',
    lang: { desc: '中英双语', langlist: { langchs: true, langeng: true } }
  });
  assert.equal(bi.lang, 'zh-Hans');
  assert.ok(bi.langs.indexOf('en') >= 0);
  const zhOnly = { id: 'zh', title: 'Movie', lang: 'zh-Hans', langs: ['zh-Hans'] };
  const ranked = S.rankCandidates([zhOnly, bi], ['en', 'zh-Hans', 'zh-Hant', 'zh'], 'Movie');
  assert.equal(ranked[0].id, '1', '英文偏好时双语条目应排在纯中文字幕前面');
  assert.equal(S.langFamily('zh-Hant'), 'zh');
  assert.equal(S.langFamily('en-US'), 'en');
});

test('SSRF：内网/回环地址拒绝，不发起请求', async function () {
  await assert.rejects(
    function () { return S.fetchBinary('http://127.0.0.1:1/a.srt'); },
    function (e) { return e && e.code === 'BAD_HOST'; }
  );
  await assert.rejects(
    function () { return S.fetchBinary('http://169.254.169.254/latest'); },
    function (e) { return e && e.code === 'BAD_HOST'; }
  );
});

test('配置加密往返：只回 configured，不落明文 token', function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-subs-cfg-'));
  const db = DB.open(path.join(dir, 'fm.db'));
  try {
    DB.ensureSchema(db);
    assert.equal(S.assrtConfigured(db), false);
    S.saveAssrtConfig(db, 'tok-abc-123');
    assert.equal(S.assrtConfigured(db), true);
    assert.equal(S.readAssrtConfig(db).token, 'tok-abc-123');
    const raw = DB.getSetting(db, 'subs:assrt:token', '');
    assert.ok(raw && raw.indexOf('tok-abc-123') < 0, 'settings 里不能出现明文 token');
    S.saveAssrtConfig(db, '');
    assert.equal(S.assrtConfigured(db), false);
  } finally {
    try { db.close(); } catch (e) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  }
});

test('频率限制：间隔内拒绝，窗口内次数封顶', function () {
  S.resetRate();
  assert.equal(S.allowRate('k', 1000, 2, 60000), true);
  assert.equal(S.allowRate('k', 1000, 2, 60000), false, '间隔内应拒绝');
  S.resetRate();
});

test('下载缓存：按 libId|rel 归档、同文件去重、内容 UTF-8', async function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-subs-cache-'));
  try {
    const a = await S.putCached(dir, 'l1', 'dir/movie.mp4', {
      provider: 'assrt', providerId: '123', name: 'movie.chs.srt', ext: 'srt', lang: 'zh-Hans', text: '1\n你好\n'
    });
    const b = await S.putCached(dir, 'l1', 'dir/movie.mp4', {
      provider: 'assrt', providerId: '123', name: 'movie.chs.srt', ext: 'srt', lang: 'zh-Hans', text: '1\n更新\n'
    });
    assert.equal(a.file, b.file, '同一字幕再次下载应复用同一个文件');
    const list = await S.listCached(dir, 'l1', 'dir/movie.mp4');
    assert.equal(list.length, 1);
    assert.equal(list[0].lang, 'zh-Hans');
    assert.equal(fs.readFileSync(path.join(dir, list[0].file), 'utf8'), '1\n更新\n');
    assert.equal((await S.listCached(dir, 'l1', 'dir/other.mp4')).length, 0, '不同视频互不串');
    assert.equal((await S.listCached(dir, 'l2', 'dir/movie.mp4')).length, 0, '不同库互不串');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  }
});
