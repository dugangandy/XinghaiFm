/* 有声音频频道页面（js/xmly-ui.js）纯函数单测：
   时长/计数/日期格式化、富文本转纯文本、路由页判定、底部 tabbar 显示判定、
   继续收听合并（本地最近+进度 与 云端历史），以及频道头部（一级切换）。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'js/xmly-ui.js'), 'utf8');

function load(opts) {
  const o = opts || {};
  const FM = {
    xmly: {
      recent: function () { return o.recent || []; },
      progressOf: function (tid) { return (o.progress || {})[String(tid)] || null; }
    },
    player: {},
    util: {},
    ui: {},
    fs: {}
  };
  if (o.xmly) Object.assign(FM.xmly, o.xmly);
  if (o.ui) Object.assign(FM.ui, o.ui);
  if (o.fs) Object.assign(FM.fs, o.fs);
  const listeners = {};
  const sandbox = {
    FM: FM,
    location: { hash: '' },
    document: {
      addEventListener: function (type, fn) { (listeners[type] || (listeners[type] = [])).push(fn); },
      getElementById: function () { return null; }
    },
    setTimeout: o.setTimeout || setTimeout,
    clearTimeout: o.clearTimeout || clearTimeout,
    setInterval: setInterval,
    clearInterval: clearInterval
  };
  if (o.globals) Object.assign(sandbox, o.globals);
  sandbox.window = sandbox;
  vm.runInNewContext(SRC, sandbox, { filename: 'xmly-ui.js' });
  FM.xmlyUI.__listeners = listeners;
  return FM.xmlyUI;
}

test('fmtDur：秒转 m:ss / h:mm:ss，非法值归零', function () {
  const U = load()._internals;
  assert.strictEqual(U.fmtDur(0), '0:00');
  assert.strictEqual(U.fmtDur(65), '1:05');
  assert.strictEqual(U.fmtDur(3600), '1:00:00');
  assert.strictEqual(U.fmtDur(3661), '1:01:01');
  assert.strictEqual(U.fmtDur(-5), '0:00');
  assert.strictEqual(U.fmtDur(null), '0:00');
  assert.strictEqual(U.fmtDur('abc'), '0:00');
});

test('fmtCount：万 / 亿 缩写与整数原样', function () {
  const U = load()._internals;
  assert.strictEqual(U.fmtCount(0), '0');
  assert.strictEqual(U.fmtCount(999), '999');
  assert.strictEqual(U.fmtCount(12345), '1.2 万');
  assert.strictEqual(U.fmtCount(10000), '1 万');
  assert.strictEqual(U.fmtCount(100000000), '1 亿');
  assert.strictEqual(U.fmtCount(250000000), '2.5 亿');
  assert.strictEqual(U.fmtCount(null), '0');
});

test('fmtDate：秒/毫秒都接受，近期显示相对时间，久远显示日期，0 返回空', function () {
  const U = load()._internals;
  const now = Date.now();
  assert.strictEqual(U.fmtDate(0), '');
  assert.strictEqual(U.fmtDate(-1), '');
  assert.strictEqual(U.fmtDate(now / 1000), '刚刚');
  assert.strictEqual(U.fmtDate(now - 5 * 60000), '5 分钟前');
  assert.strictEqual(U.fmtDate(now - 3 * 3600000), '3 小时前');
  assert.strictEqual(U.fmtDate(now - 2 * 86400000), '2 天前');
  const old = new Date(2024, 0, 5, 12, 0, 0).getTime();
  assert.strictEqual(U.fmtDate(old / 1000), '2024-01-05');
  assert.strictEqual(U.fmtDate(old), '2024-01-05');
});

test('plainText：去标签、<br> 转换行、还原常见实体', function () {
  const U = load()._internals;
  assert.strictEqual(U.plainText('<p>你好<br/>世界</p><b>!</b>'), '你好\n世界!');
  assert.strictEqual(U.plainText('a&amp;b&lt;c&gt;d&quot;e&nbsp;f'), 'a&b<c>d"e f');
  assert.strictEqual(U.plainText(null), '');
  assert.strictEqual(U.plainText('  <span>x</span>  '), 'x');
});

test('pageOf：子路由判定', function () {
  const U = load()._internals;
  assert.strictEqual(U.pageOf([]), 'home');
  assert.strictEqual(U.pageOf(null), 'home');
  assert.strictEqual(U.pageOf(['cat', '3']), 'cat');
  assert.strictEqual(U.pageOf(['rank', '2']), 'rank');
  assert.strictEqual(U.pageOf(['search']), 'search');
  assert.strictEqual(U.pageOf(['album', '123']), 'album');
  assert.strictEqual(U.pageOf(['me']), 'me');
  assert.strictEqual(U.pageOf(['downloads']), 'downloads');
  assert.strictEqual(U.pageOf(['nope']), 'home');
});

test('showTabbar：仅在线首页/分类/榜单/我的显示底栏，子页与本地/其他频道隐藏', function () {
  const UI = load();
  const f = UI._internals.showTabbarFromHash;
  assert.strictEqual(f('#/audiobook/online'), true);
  assert.strictEqual(f('#/audiobook/online/cat/3'), true);
  assert.strictEqual(f('#/audiobook/online/rank'), true);
  assert.strictEqual(f('#/audiobook/online/rank/2'), true);
  assert.strictEqual(f('#/audiobook/online/me'), true);
  assert.strictEqual(f('#/audiobook/online/search'), false);
  assert.strictEqual(f('#/audiobook/online/album/123'), false);
  assert.strictEqual(f('#/audiobook/online/downloads'), false);
  assert.strictEqual(f('#/audiobook'), false);
  assert.strictEqual(f('#/music'), false);
  assert.strictEqual(f(''), false);
});

test('channelHead：一级切换参考广播频道（喜马拉雅 / 本地有声书）；在线显示站内页签', function () {
  const UI = load();
  const on = UI.channelHead('online');
  assert.ok(on.indexOf('class="xa-scope"') >= 0, '一级切换使用广播同款页签');
  assert.ok(on.indexOf('>喜马拉雅<') >= 0);
  assert.ok(on.indexOf('>本地有声书<') >= 0);
  assert.ok(on.indexOf('data-xa="lv1" data-to="online"') >= 0);
  assert.ok(on.indexOf('data-xa="lv1" data-to="local"') >= 0);
  assert.ok(on.indexOf('data-xa="tab" data-to="cat"') >= 0);
  assert.ok(on.indexOf('data-xa="open-search"') >= 0);
  assert.ok(on.indexOf('data-xa="tab" data-to="me"') >= 0);
  assert.ok(on.indexOf('assets/xmly/avatar-default.svg') >= 0, '未登录用统一兜底头像');
  assert.ok(on.indexOf('data-avatar-fallback="assets/xmly/avatar-default.svg"') >= 0, '头像加载失败可回退');
  const off = UI.channelHead('online', ['search']);
  assert.ok(off.indexOf('data-xa="open-search"') >= 0);
  const local = UI.channelHead('local');
  assert.ok(local.indexOf('>本地有声书<') >= 0);
  assert.ok(local.indexOf('data-xa="open-search"') >= 0, '本地也共用同一颗搜索按钮');
  assert.ok(local.indexOf('xa-logo') >= 0, '本地右上角显示品牌 logo');
  assert.ok(local.indexOf('role="img" aria-label="星海 FM"') >= 0, 'logo 有可访问名称');
  assert.ok(local.indexOf('brand-mark eq-mark') >= 0, '本地右上角复用首页动态品牌标记');
  assert.ok(local.indexOf('<span class="xa-logo"') >= 0);
  assert.strictEqual(local.indexOf('assets/xmly/logo.svg'), -1, '不再用静态 logo.svg');
  assert.strictEqual(local.indexOf('class="xa-seg"'), -1);
  assert.ok(on.indexOf('xa-logo') === -1, '在线视图右上角是头像不是 logo');
});

test('avatarSrcOf：已登录用头像（status 缺失时回落资料页），未登录或头像缺失用兜底图', function () {
  const U = load()._internals;
  assert.strictEqual(U.avatarSrcOf(null), U.avatarFallback);
  assert.strictEqual(U.avatarSrcOf({ loggedIn: false, avatar: 'https://x/a.png' }), U.avatarFallback);
  assert.strictEqual(U.avatarSrcOf({ loggedIn: true, avatar: '' }), U.avatarFallback);
  assert.strictEqual(U.avatarSrcOf({ loggedIn: true, avatar: 'https://x/a.png' }), 'https://x/a.png');
  assert.strictEqual(U.avatarSrcOf({ loggedIn: true, avatar: '' }, { avatar: 'https://x/p.png' }), 'https://x/p.png');
  assert.strictEqual(U.avatarSrcOf({ loggedIn: false }, { avatar: 'https://x/p.png' }), U.avatarFallback,
    '未登录即使有资料页头像也用兜底图');
});

test('登录后 status 缺头像：自动拉一次 profile 补头像并回填头部状态', async function () {
  let repaints = 0;
  const UI = load({
    ui: { renderMain: function () { repaints++; } },
    xmly: {
      status: function () { return Promise.resolve({ enabled: true, loggedIn: true, uid: '7', nickname: '', avatar: '' }); },
      profile: function () { return Promise.resolve({ uid: '7', nickname: '听友', avatar: 'https://imagev2.xmcdn.com/me.jpg' }); }
    }
  });
  const U = UI._internals;
  U.S.status = null;
  const st = await U.getStatus(true);
  assert.strictEqual(st.loggedIn, true);
  await new Promise(function (r) { setTimeout(r, 0); });
  assert.strictEqual(U.S.status.avatar, 'https://imagev2.xmcdn.com/me.jpg');
  assert.strictEqual(U.S.status.nickname, '听友');
  assert.ok(repaints >= 1, '补齐头像后重绘头部');
  const html = UI.channelHead('online');
  assert.ok(html.indexOf('src="https://imagev2.xmcdn.com/me.jpg"') >= 0);
});

test('已登录且 status 自带头像：不重复请求 profile', async function () {
  let profileCalls = 0;
  const UI = load({
    xmly: {
      status: function () { return Promise.resolve({ enabled: true, loggedIn: true, uid: '8', nickname: '已有头像', avatar: 'https://imagev2.xmcdn.com/a.jpg' }); },
      profile: function () { profileCalls++; return Promise.resolve({ avatar: 'https://imagev2.xmcdn.com/b.jpg' }); }
    }
  });
  UI._internals.S.status = null;
  await UI._internals.getStatus(true);
  await new Promise(function (r) { setTimeout(r, 0); });
  assert.strictEqual(profileCalls, 0);
  assert.strictEqual(UI._internals.S.status.avatar, 'https://imagev2.xmcdn.com/a.jpg');
});

test('频道头部布局：搜索与头像/logo 右对齐同排，不换行，移动端隐藏说明后仍贴右边缘', function () {
  const CSS = fs.readFileSync(path.join(ROOT, 'css/xmly.css'), 'utf8');
  assert.ok(/\.xa-head\{[^}]*flex-wrap:nowrap/.test(CSS), '桌面头部不换行');
  assert.ok(/\.xa-hacts\{[^}]*margin-left:auto[^}]*flex:none/.test(CSS), '右侧操作组贴右且不被压缩');
  assert.ok(CSS.indexOf('.xa-head > .xa-hacts{margin-left:auto}') >= 0, '移动端隐藏 .xa-head-note 后仍贴右');
  assert.ok(CSS.indexOf('.xa-head > .xa-seg{display:none}') >= 0);
});

test('头像资源：兜底头像 svg 文件存在且引用路径正确', function () {
  const U = load()._internals;
  [U.avatarFallback].forEach(function (rel) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), rel + ' 应存在');
  });
});

test('频道头像样式：头部头像与「我的」头像都是 1:1 圆形并 cover 裁切，不出现长方形/加垫', function () {
  const CSS = fs.readFileSync(path.join(ROOT, 'css/xmly.css'), 'utf8');
  const ava = (CSS.match(/\.xa-ava\{([^}]*)\}/) || [])[1] || '';
  assert.ok(/width:32px;height:32px/.test(ava), '头部头像 32×32');
  assert.ok(/border-radius:50%/.test(ava), '头部头像圆形');
  assert.ok(/padding:0/.test(ava), '按钮默认 padding 清零，避免挤成长方形');
  assert.ok(/\.xa-ava img\{[^}]*width:100%;height:100%;object-fit:cover/.test(CSS), '头部头像图 cover 裁切');
  assert.ok(/\.xa-ava img\{[^}]*display:block/.test(CSS), '图片按块级撑满');
  assert.ok(/\.xa-ava\.lg\{width:44px;height:44px/.test(CSS), '我的页头像同为圆形同款');
  assert.ok(/\.xa-logo \.eq-mark\{font-size:22px\}/.test(CSS), '本地动态 logo 字号收敛到头像等比尺寸');
});

test('头像加载失败：捕获 error 后退回兜底图，且不会死循环', function () {
  const UI = load();
  const onError = (UI.__listeners.error || [])[0];
  assert.ok(typeof onError === 'function', '应注册头像 error 代理');
  const attrs = { src: 'https://bad.example/a.png', 'data-avatar-fallback': 'assets/xmly/avatar-default.svg' };
  const img = {
    tagName: 'IMG',
    getAttribute: function (k) { return attrs[k]; },
    setAttribute: function (k, v) { attrs[k] = v; }
  };
  onError({ target: img });
  assert.strictEqual(attrs.src, 'assets/xmly/avatar-default.svg');
  /* 兜底图再失败时不重复赋值，避免 error 循环 */
  attrs.src = 'https://bad2.example/b.png';
  onError({ target: { tagName: 'IMG', getAttribute: function () { return 'assets/xmly/avatar-default.svg'; }, setAttribute: function (k, v) { attrs[k] = v; } } });
  assert.strictEqual(attrs.src, 'https://bad2.example/b.png');
});

test('channelHead：已登录时右上角展示用户头像图片', function () {
  const UI = load();
  UI._internals.S.status = { loggedIn: true, avatar: 'https://example.com/me.png', nickname: '听众' };
  const html = UI.channelHead('online');
  assert.ok(html.indexOf('src="https://example.com/me.png"') >= 0);
  assert.strictEqual(html.indexOf('src="assets/xmly/avatar-default.svg"'), -1);
});

test('continueItems：本地最近与进度、云端历史合并，新者优先、按时间倒序', function () {
  const recent = [
    { trackId: 111, albumId: 9, title: 'A', artist: '主播A', album: '专辑A', at: 2000000000000, duration: 100 },
    { trackId: 'xmly:333', albumId: 7, title: 'C', at: 2000000001000, duration: 60 }
  ];
  const progress = { 111: { p: 30, d: 100, done: false }, 333: { p: 60, d: 60, done: true } };
  const UI = load({ recent: recent, progress: progress });
  const S = UI._internals.S;
  S.cloudHistory = [
    { trackId: '111', albumId: 9, title: '', albumTitle: '专辑A', duration: 100, position: 80, updatedAt: 2000000005 },
    { trackId: '222', albumId: 8, title: 'B', albumTitle: '专辑B', cover: 'https://c/b.jpg', duration: 200, position: 50, updatedAt: 2000000002 }
  ];
  const list = UI._internals.continueItems();
  assert.deepStrictEqual(Array.from(list, function (x) { return x.trackId; }), ['111', '222', '333']);
  assert.strictEqual(list[0].position, 80, '云端更新则覆盖本地进度');
  assert.strictEqual(list[0].title, 'A', '云端无标题时沿用本地标题');
  assert.strictEqual(list[0].artist, '主播A');
  assert.strictEqual(list[1].albumTitle, '专辑B');
  assert.strictEqual(list[1].updatedAt, 2000000002000);
  assert.strictEqual(list[2].albumId, '7', 'xmly: 前缀 id 归一化');
  assert.strictEqual(list[2].done, true);
  assert.strictEqual(list[2].position, 60);
});

test('continueItems：本地时间晚于云端时保留本地，云端不覆盖', function () {
  const recent = [{ trackId: 111, title: 'A', at: 3000, duration: 100 }];
  const progress = { 111: { p: 20, d: 100 } };
  const UI = load({ recent: recent, progress: progress });
  UI._internals.S.cloudHistory = [{ trackId: '111', title: '旧', position: 90, updatedAt: 1 }];
  const list = UI._internals.continueItems();
  assert.strictEqual(list.length, 1);
  assert.strictEqual(list[0].title, 'A');
  assert.strictEqual(list[0].position, 20);
  assert.strictEqual(list[0].updatedAt, 3000);
});

function fakeModal() {
  const el = function () { return { innerHTML: '', textContent: '', disabled: false, hidden: true, style: {} }; };
  const map = {
    '#xaGtBox': el(), '#xaGeeState': el(), '#xaImportSec': el(),
    '#xaSmsBtn': el(), '#xaCodeBtn': el(), '#xaLoginBtn': el(), '#xaExpire': el(), '.xa-login-msg': el()
  };
  return {
    isConnected: true,
    els: map,
    querySelector: function (sel) { return map[sel] || null; },
    querySelectorAll: function () { return []; }
  };
}
function fakeCaptcha() {
  const h = {};
  const c = {
    shown: 0, resets: 0, h: h,
    onReady: function (fn) { h.ready = fn; return c; },
    onSuccess: function (fn) { h.success = fn; return c; },
    onError: function (fn) { h.error = fn; return c; },
    onClose: function (fn) { h.close = fn; return c; },
    showCaptcha: function () { c.shown++; },
    reset: function () { c.resets++; },
    destroy: function () {},
    getValidate: function () { return { lot_number: 'lot', pass_token: 'pass', gen_time: '123', captcha_output: 'out' }; }
  };
  return c;
}

test('startGeetest：bind 模式 onReady 后 showCaptcha、避免重复初始化、成功写入五字段', async function () {
  const calls = [];
  const cap = fakeCaptcha();
  const globals = {
    initGeetest4: function (opts, cb) { calls.push({ opts: opts, cb: cb }); }
  };
  const UI = load({ globals: globals, setTimeout: function () { return 0; }, clearTimeout: function () {} });
  const U = UI._internals;
  const modal = fakeModal();
  U.S.login.captchaId = '3723312ce42a04b5c0b40e605a882037';
  U.startGeetest(modal);
  /* loadGeetestScript 走 Promise，等一拍再看初始化结果 */
  await new Promise(function (r) { setImmediate(r); });
  assert.strictEqual(calls.length, 1, '首次点击初始化一次');
  const opts = calls[0].opts;
  assert.strictEqual(opts.product, 'bind', 'bind 模式才能用 showCaptcha');
  assert.strictEqual(opts.protocol, 'https://');
  assert.strictEqual(typeof opts.onError, 'function');
  assert.strictEqual(typeof opts.offlineCb, 'function');
  assert.strictEqual(opts.nativeButton, undefined, '不再依赖 appendTo/nativeButton');
  calls[0].cb(cap);
  /* 回调已触发但 onReady 未到：再点不应重复初始化 */
  U.startGeetest(modal);
  assert.strictEqual(calls.length, 1, 'onReady 前重复点击不重复初始化');
  assert.strictEqual(cap.shown, 0);
  cap.h.ready();
  assert.strictEqual(cap.shown, 1, 'onReady 后必须调用 showCaptcha 弹出验证框');
  assert.strictEqual(modal.els['#xaGeeState'].textContent, '请完成验证');
  cap.h.success();
  assert.strictEqual(U.S.login.captcha.captcha_id, '3723312ce42a04b5c0b40e605a882037');
  assert.strictEqual(U.S.login.captcha.lot_number, 'lot');
  assert.strictEqual(U.S.login.captcha.pass_token, 'pass');
  assert.strictEqual(U.S.login.captcha.gen_time, '123');
  assert.strictEqual(U.S.login.captcha.captcha_output, 'out');
  assert.strictEqual(modal.els['#xaGeeState'].textContent, '已完成');
  /* 完成后再次点击：重置并重新弹出，清掉旧验证结果 */
  U.startGeetest(modal);
  assert.strictEqual(cap.resets, 1);
  assert.strictEqual(cap.shown, 2);
  assert.strictEqual(U.S.login.captcha, null);
});

test('startGeetest：初始化失败（onError）时提示并展开导入登录凭据', async function () {
  const globals = {
    initGeetest4: function (opts) { opts.onError({ code: 60200 }); }
  };
  const UI = load({ globals: globals, setTimeout: function () { return 0; }, clearTimeout: function () {} });
  const U = UI._internals;
  const modal = fakeModal();
  U.S.login.captchaId = '3723312ce42a04b5c0b40e605a882037';
  U.startGeetest(modal);
  await new Promise(function (r) { setImmediate(r); });
  assert.strictEqual(modal.els['#xaGeeState'].textContent, '加载失败');
  assert.ok(modal.els['#xaGtBox'].innerHTML.indexOf('60200') >= 0, '显示极验错误码');
  assert.strictEqual(modal.els['#xaImportSec'].hidden, false, '失败后展开导入凭据');
  assert.ok(modal.els['.xa-login-msg'].textContent.indexOf('导入登录凭据') >= 0);
});
test('closeTopLayer：没有浮层不消费返回；先收多选抽屉，再按操作表 > 确认框 > 登录框逐个收', function () {
  const UI = load();
  assert.strictEqual(UI.closeTopLayer(), false, '无浮层时交给页面返回');
  const S = UI._internals.S;
  S.multi = { picked: { '1': true } };
  assert.strictEqual(UI.closeTopLayer(), true, '多选抽屉应被返回键收起');
  assert.strictEqual(S.multi, null);

  const removed = [];
  const dom = {};
  function el(id) { return { id: id, parentNode: { removeChild: function (n) { removed.push(n.id); delete dom[n.id]; } } }; }
  dom.xaSheetRoot = el('xaSheetRoot');
  dom.xaConfirmRoot = el('xaConfirmRoot');
  dom.xaLoginRoot = el('xaLoginRoot');
  const UI2 = load({ globals: { document: {
    addEventListener: function () {},
    getElementById: function (id) { return dom[id] || null; }
  } } });
  assert.strictEqual(UI2.closeTopLayer(), true);
  assert.deepStrictEqual(removed, ['xaSheetRoot'], '最上层的操作表先收');
  assert.strictEqual(UI2.closeTopLayer(), true);
  assert.deepStrictEqual(removed, ['xaSheetRoot', 'xaConfirmRoot']);
  assert.strictEqual(UI2.closeTopLayer(), true);
  assert.deepStrictEqual(removed, ['xaSheetRoot', 'xaConfirmRoot', 'xaLoginRoot']);
  assert.strictEqual(UI2.closeTopLayer(), false, '浮层收完交给页面返回');
});

test('homeTabsHtml：二级 pageTab 页签渲染与高亮', function () {
  const U = load()._internals;
  assert.strictEqual(U.homeTabsHtml([], 1), '');
  assert.strictEqual(U.homeTabsHtml([{ id: 1, title: '推荐' }], 1), '');
  const html = U.homeTabsHtml([{ id: 31, title: '推荐' }, { id: 32, title: '完结' }], 32);
  assert.ok(html.indexOf('data-xa="home-tab" data-id="31"') >= 0);
  assert.ok(html.indexOf('class="on" data-xa="home-tab" data-id="32"') >= 0);
});

test('听时：fmtQuota / quotaText 与账号卡查询/领取入口，去掉不自动领取文案', function () {
  const U = load()._internals;
  assert.strictEqual(U.fmtQuota(0), '0 小时 0 分 0 秒');
  assert.strictEqual(U.fmtQuota(3661), '1 小时 1 分 1 秒');
  assert.strictEqual(U.fmtQuota(-5), '0 小时 0 分 0 秒');
  assert.strictEqual(U.fmtQuota('bad'), '0 小时 0 分 0 秒');
  U.S.quota = { remainingSeconds: 7200 };
  U.S.quotaLoading = false; U.S.quotaErr = '';
  assert.strictEqual(U.quotaText(), '2 小时 0 分 0 秒');
  U.S.quota = null; U.S.quotaLoading = true;
  assert.strictEqual(U.quotaText(), '查询中…');
  U.S.quotaLoading = false; U.S.quotaErr = '失败';
  assert.strictEqual(U.quotaText(), '未核验');
  U.S.quotaErr = '';
  assert.strictEqual(U.quotaText(), '未查询');
  assert.ok(SRC.indexOf('不自动领取') < 0, '去掉不自动领取文案');
  assert.ok(SRC.indexOf('前往喜马拉雅 App 领取') < 0, '去掉引导去 App 领取文案');
  assert.ok(SRC.indexOf('data-xa="claim"') >= 0);
  assert.ok(SRC.indexOf('data-xa="quota"') >= 0);
  assert.ok(SRC.indexOf('领取听时') >= 0);
  assert.ok(SRC.indexOf('可用听时') >= 0);
});

test('听时：查询与领取并发不残留 loading、uncertain 标记、普通用户也可领取、登录失效转未登录', async function () {
  let resolveQuota, resolveClaim;
  const toasts = [];
  const UI = load({
    ui: { toast: function (m, t) { toasts.push({ m: m, t: t }); } },
    xmly: {
      quota: function () { return new Promise(function (r) { resolveQuota = r; }); },
      claim: function () { return new Promise(function (r) { resolveClaim = r; }); }
    }
  });
  const U = UI._internals;
  U.S.status = { loggedIn: true };
  const p1 = U.loadQuota();
  assert.strictEqual(U.S.quotaLoading, true);
  const p2 = U.claimQuota();
  assert.strictEqual(U.S.claiming, true);
  resolveClaim({ ok: true, quota: { remainingSeconds: 7200, newDevice: false, checkedAt: 1 } });
  await p2;
  assert.strictEqual(U.S.claiming, false);
  assert.strictEqual(U.S.quota && U.S.quota.remainingSeconds, 7200);
  assert.strictEqual(U.S.quotaLoading, false, '领取成功后不残留查询中');
  resolveQuota({ remainingSeconds: 1, newDevice: false, checkedAt: 2 });
  await p1;
  assert.strictEqual(U.S.quota.remainingSeconds, 7200, '旧查询结果不回写');
  assert.strictEqual(toasts[0].t, 'ok');

  const Uc = load({ xmly: { claim: function () { return Promise.reject(Object.assign(new Error('x'), { code: 'uncertain' })); } } })._internals;
  Uc.S.status = { loggedIn: true };
  assert.strictEqual(await Uc.claimQuota(), null);
  assert.strictEqual(Uc.S.claimUncertain, true);
  assert.ok(Uc.S.quotaErr.indexOf('不要重复领取') >= 0);

  const Ur = load({ xmly: { claim: function () { return Promise.reject(Object.assign(new Error('x'), { code: 'reward_rejected' })); } } })._internals;
  Ur.S.status = { loggedIn: true };
  await Ur.claimQuota();
  assert.strictEqual(Ur.S.claimUncertain, false);
  assert.ok(Ur.S.quotaErr.indexOf('未成功') >= 0);

  let called = 0;
  const Un = load({
    fs: { serverReached: true, isAdmin: false },
    xmly: { claim: function () { called++; return Promise.resolve({}); } }
  })._internals;
  Un.S.status = { loggedIn: true };
  await Un.claimQuota();
  assert.strictEqual(called, 1, '普通用户也可领取听时');
  assert.strictEqual(Un.S.claiming, false, '普通用户领取后不残留 loading');

  const Ue = load({ xmly: { quota: function () { return Promise.reject(Object.assign(new Error('expired'), { code: 'login_expired' })); } } })._internals;
  Ue.S.status = { loggedIn: true };
  await Ue.loadQuota();
  assert.strictEqual(Ue.S.status.loggedIn, false);
  assert.strictEqual(Ue.S.quotaErr, '');
  assert.ok(Ue.S.me.err.indexOf('登录已失效') >= 0);
});

test('分类页：子分类标签（精选带星芒）与分组渲染使用新接口字段', function () {
  const SRC2 = fs.readFileSync(path.join(ROOT, 'js/xmly-ui.js'), 'utf8');
  assert.ok(SRC2.indexOf('data-xa="cat-sub"') >= 0, '子分类标签事件');
  assert.ok(SRC2.indexOf('data-xa="cat"') >= 0, '分组页签事件');
  assert.ok(SRC2.indexOf('i-sparkle') >= 0, '精选标签带星芒图标');
  assert.ok(SRC2.indexOf("'综合'") >= 0 && SRC2.indexOf("'最多播放'") >= 0, '排序文案与 XMPlus 对齐');
  assert.ok(SRC2.indexOf('xa-subchips') >= 0 && SRC2.indexOf('xa-ctabs') >= 0, '新分类样式类');
  const ICON = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(ICON.indexOf('<symbol id="i-sparkle"') >= 0, '图标精灵包含星芒');
  const CSS = fs.readFileSync(path.join(ROOT, 'css/xmly.css'), 'utf8');
  assert.ok(CSS.indexOf('.xa-subchips') >= 0 && CSS.indexOf('.xa-ctabs') >= 0);
});

test('分类页：子分类选中态按 metaId 判断，未知 metaId 不高亮精选', function () {
  const UI = load();
  const U = UI._internals;
  const g = { id: 9, title: '相声小品', channels: [
    { id: 39, metaId: 10215, title: '对口相声', cover: '' },
    { id: 38, metaId: 3020, title: '单口相声', cover: '' }
  ] };
  U.S.cats = [g];
  U.S.catId = '9'; U.S.catLoading = false; U.S.catErr = ''; U.S.catAlbums = [];

  U.S.catMeta = '';
  let html = U.viewCat(['cat', '9']);
  assert.ok(html.indexOf('xa-chip xa-chip-feat on" data-xa="cat-sub" data-id=""') >= 0, '精选为空时选中');
  assert.ok(html.indexOf('class="xa-chip on" data-xa="cat-sub" data-id="10215"') < 0);

  U.S.catMeta = '10215';
  html = U.viewCat(['cat', '9', '10215']);
  assert.ok(html.indexOf('xa-chip xa-chip-feat" data-xa="cat-sub" data-id=""') >= 0, '子分类选中时精选不高亮');
  assert.ok(html.indexOf('class="xa-chip on" data-xa="cat-sub" data-id="10215"') >= 0, '对应子分类高亮');
  assert.ok(html.indexOf('相声小品 · 对口相声') >= 0, '标题行拼接分组与子分类');

  U.S.catMeta = '99999';
  html = U.viewCat(['cat', '9', '99999']);
  assert.ok(html.indexOf('xa-chip xa-chip-feat" data-xa="cat-sub" data-id=""') >= 0, '未知 metaId 时精选不高亮');
  assert.ok(html.indexOf('class="xa-chip on"') < 0, '未知 metaId 无任何子分类高亮');
});

test('分类页：刷新同时重取分类，列表已有的失败改用 toast 提示', async function () {
  const toasts = [];
  const calls = [];
  let catResolve;
  const UI = load({
    ui: { toast: function (m, t) { toasts.push({ m: m, t: t }); } },
    xmly: {
      categories: function (p) { calls.push({ api: 'categories', p: p }); return new Promise(function (r) { catResolve = r; }); },
      catalogue: function (p) { calls.push({ api: 'catalogue', p: p }); return Promise.resolve({ albums: [{ id: '1', title: '书', artist: '主播' }], total: 1, hasMore: false }); }
    }
  });
  const U = UI._internals;
  U.S.cats = [{ id: 9, title: '相声小品', channels: [{ id: 39, metaId: 10215, title: '对口相声', cover: '' }] }];
  U.S.catId = '9'; U.S.catMeta = ''; U.S.catSort = 1; U.S.catErr = ''; U.S.catLoading = false;
  U.S.catAlbums = []; U.S.catTotal = 0; U.S.catHasMore = false; U.S.catPage = 1;

  const p = U.refreshCats();
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].api, 'categories');
  assert.strictEqual(calls[0].p.refresh, true, '刷新要绕过分类缓存');
  assert.strictEqual(U.S.catLoading, true);
  catResolve([{ id: 9, title: '相声小品', channels: [{ id: 39, metaId: 10215, title: '对口相声', cover: '' }] }]);
  await p;
  await new Promise(function (r) { setTimeout(r, 0); });
  assert.strictEqual(calls.length, 2);
  assert.strictEqual(calls[1].api, 'catalogue');
  assert.strictEqual(calls[1].p.refresh, true, '分类刷新后专辑也要重取');
  assert.strictEqual(calls[1].p.groupId, '9');
  assert.strictEqual(U.S.catAlbums.length, 1);
  assert.strictEqual(U.S.catLoading, false);

  /* 已有列表时刷新失败：不能把错误页写进 catErr（视图会忽略），改用 toast */
  const Uf = load({
    ui: { toast: function (m, t) { toasts.push({ m: m, t: t }); } },
    xmly: {
      categories: function () { return Promise.reject(new Error('网络异常')); },
      catalogue: function () { return Promise.resolve({ albums: [], total: 0, hasMore: false }); }
    }
  })._internals;
  Uf.S.cats = [{ id: 9, title: '相声小品', channels: [] }];
  Uf.S.catId = '9'; Uf.S.catAlbums = [{ id: '1', title: '书' }]; Uf.S.catLoading = false; Uf.S.catErr = '';
  await Uf.refreshCats();
  assert.strictEqual(Uf.S.catErr, '', '有列表时不落 catErr');
  assert.strictEqual(Uf.S.catLoading, false);
  assert.ok(toasts.length >= 1 && toasts[toasts.length - 1].t === 'warn', '刷新失败给 toast 提示');
});

test('榜单页：两级分类（一级胶囊页签 + 二级 chips）渲染与事件', function () {
  const calls = [];
  const UI = load({
    xmly: {
      ranking: function (p) {
        calls.push(p);
        return Promise.resolve({
          categoryId: 5, rankingId: 100092, title: '儿童总榜', subtitle: '儿童类最热专辑排名',
          categories: [
            { id: 1, title: '全站', tabs: [{ id: 1, title: '热播', rankingId: 100006 }, { id: 287, title: '完结', rankingId: 100271 }] },
            { id: 5, title: '儿童', tabs: [{ id: 1, title: '热播', rankingId: 100092 }, { id: 153, title: '新品', rankingId: 100283 }] }
          ],
          albums: [
            { id: '73772901', title: '李哪吒上学记', artist: '东海小学广播站', playCount: 2752399154, total: 498, finished: false, cover: 'https://imagev2.xmcdn.com/a.jpg' },
            { id: '73772902', title: '米小圈上学记', artist: '米小圈', playCount: 100, total: 282, finished: true }
          ]
        });
      }
    }
  });
  const U = UI._internals;
  U.S.rankCat = 5; U.S.rankSub = 100092;
  U.S.rankCats = [
    { id: 1, title: '全站', tabs: [{ id: 1, title: '热播', rankingId: 100006 }, { id: 287, title: '完结', rankingId: 100271 }] },
    { id: 5, title: '儿童', tabs: [{ id: 1, title: '热播', rankingId: 100092 }, { id: 153, title: '新品', rankingId: 100283 }] }
  ];
  /* 占位：下面首次调用 viewRank 为加载态，再填入榜单数据渲染卡片 */
  const loadingHtml = U.viewRank([]);
  assert.ok(loadingHtml.indexOf('class="xa-rtabs"') >= 0 && loadingHtml.indexOf('class="xa-subchips xa-rsubs"') >= 0, '加载中也显示两级分类');
  assert.ok(loadingHtml.indexOf('正在加载榜单') >= 0);
  U.S.rank = {
    categoryId: 5, rankingId: 100092, title: '儿童总榜',
    albums: [
      { id: '73772901', title: '李哪吒上学记', artist: '东海小学广播站', playCount: 2752399154, total: 498, finished: false, cover: 'https://imagev2.xmcdn.com/a.jpg' },
      { id: '73772902', title: '米小圈上学记', artist: '米小圈', playCount: 100, total: 282, finished: true }
    ]
  };
  const html = U.viewRank([]);
  assert.ok(html.indexOf('class="xa-rtabs"') >= 0, '一级分类胶囊页签');
  assert.ok(html.indexOf('data-xa="rank-cat" data-id="1"') >= 0 && html.indexOf('data-xa="rank-cat" data-id="5"') >= 0);
  assert.ok(html.indexOf('class="on" data-xa="rank-cat" data-id="5"') >= 0, '当前一级分类高亮');
  assert.ok(html.indexOf('class="xa-subchips xa-rsubs"') >= 0, '二级子分类用精选同款 chips');
  assert.ok(html.indexOf('data-xa="rank-sub" data-id="100092"') >= 0, '二级子分类按 rankingId 切换');
  assert.ok(html.indexOf('class="xa-chip on" data-xa="rank-sub" data-id="100092"') >= 0);
  assert.ok(html.indexOf('>新品<') >= 0, '二级子分类来自当前一级分类的 tabs');
  assert.ok(html.indexOf('100283') >= 0);
  assert.ok(html.indexOf('data-xa="rank-refresh"') >= 0, '榜单标题行带刷新按钮');
  assert.ok(html.indexOf('xa-rcard') >= 0 && html.indexOf('xa-rno top') >= 0);
  assert.ok(html.indexOf('27.5亿播放') >= 0, '卡片显示播放量');
  assert.ok(html.indexOf('498集') >= 0, '卡片显示集数');
  assert.ok(html.indexOf('282集 · 完结') >= 0, '完结标记');
  assert.strictEqual(html.indexOf('data-xa="rank-sub" data-id="100006"'), -1, '全站的子分类不在儿童分类下渲染');
  return U.loadRanking().then(function () {
    assert.strictEqual(calls[0].categoryId, 5);
    assert.strictEqual(calls[0].rankingId, 100092);
    assert.strictEqual(calls[0].refresh, false);
    assert.ok(U.S.rank && U.S.rank.title === '儿童总榜');
  });
});

test('榜单页：路由与默认值（无参数走接口首个分类首个榜单，不写死 id）', function () {
  const U = load()._internals;
  assert.strictEqual(U.pageOf(['rank', '5', '100092']), 'rank');
  const CSS = fs.readFileSync(path.join(ROOT, 'css/xmly.css'), 'utf8');
  assert.ok(CSS.indexOf('.xa-rtabs') >= 0 && CSS.indexOf('.xa-rcard') >= 0 && CSS.indexOf('.xa-rhead') >= 0, '榜单样式');
  const SRC2 = fs.readFileSync(path.join(ROOT, 'js/xmly-ui.js'), 'utf8');
  assert.strictEqual(SRC2.indexOf('100006'), -1, '前端不写死热播 rankingId');
  assert.ok(SRC2.indexOf("'#/audiobook/online/rank/'") >= 0, '路由含一级分类与 rankingId');
  const f = load()._internals.showTabbarFromHash;
  assert.strictEqual(f('#/audiobook/online/rank/5/100092'), true);
  assert.strictEqual(f('#/audiobook/online/rank'), true);
});

test('榜单页：从二级页回无参数排行页不会卡加载（省略 rankingId 视为当前分类首个榜单）', async function () {
  const calls = [];
  const UI = load({
    xmly: {
      ranking: function (p) {
        calls.push(p);
        return Promise.resolve({ categoryId: 1, rankingId: 100006, title: '热播榜', categories: [], albums: [{ id: '1', title: '榜一' }] });
      }
    }
  });
  const U = UI._internals;
  const cats = [
    { id: 1, title: '全站', tabs: [{ id: 1, title: '热播', rankingId: 100006 }, { id: 287, title: '完结', rankingId: 100271 }] }
  ];
  U.S.rankCats = cats;
  U.S.rankCat = 1; U.S.rankSub = 100271; U.S.rankLoading = false; U.S.rankErr = '';
  U.S.rank = { categoryId: 1, rankingId: 100271, title: '完结榜', albums: [{ id: '2', title: '完结一' }] };
  /* 回到 #/audiobook/online/rank（一级被省略）：状态回到 rankCat=0/rankSub=0，rank 保留 */
  U.S.rankCat = 0; U.S.rankSub = 0;
  assert.strictEqual(U.rankExpect().cat, 1);
  assert.strictEqual(U.rankExpect().rankingId, 100006);
  assert.strictEqual(U.rankHasCurrent(), false, '当前榜单是完结榜，不是默认热播榜');
  U.loadRanking();
  await new Promise(function (r) { setTimeout(r, 0); });
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].categoryId, 1);
  assert.strictEqual(calls[0].rankingId, 100006);
  assert.strictEqual(U.S.rank.rankingId, 100006);
  assert.ok(U.viewRank(['rank']).indexOf('热播榜') >= 0);
  assert.ok(U.viewRank(['rank']).indexOf('完结榜') < 0, '切回后不再显示完结榜');
});

test('榜单页：刷新失败保留旧榜单并 toast；失效 id 回退到首个榜单并同步路由', async function () {
  const toasts = [];
  const hashes = [];
  let rejectWith = null;
  const UI = load({
    ui: { toast: function (m, t) { toasts.push({ m: m, t: t }); }, go: function (h) { hashes.push(h); } },
    xmly: {
      ranking: function () { return rejectWith ? Promise.reject(rejectWith) : Promise.resolve({ categoryId: 1, rankingId: 100006, title: '热播榜', albums: [{ id: '1', title: '榜一' }] }); }
    }
  });
  const U = UI._internals;
  U.S.rankCats = [{ id: 1, title: '全站', tabs: [{ id: 1, title: '热播', rankingId: 100006 }, { id: 287, title: '完结', rankingId: 100271 }] }];
  U.S.rankCat = 1; U.S.rankSub = 100006; U.S.rankErr = ''; U.S.rankLoading = false;
  U.S.rank = { categoryId: 1, rankingId: 100006, title: '热播榜', albums: [{ id: '1', title: '榜一' }] };
  rejectWith = new Error('网络异常');
  await U.loadRanking(true);
  assert.strictEqual(U.S.rankErr, '', '有当前榜单时不落错误页');
  assert.ok(U.S.rank && U.S.rank.title === '热播榜', '旧榜单仍在');
  assert.ok(toasts.length >= 1 && toasts[toasts.length - 1].t === 'warn', '刷新失败 toast 提示');

  /* rankingId 已下线：回退到当前分类首个榜单并同步 hash */
  U.S.rankCat = 1; U.S.rankSub = 999999; U.S.rank = null; U.S.rankErr = '';
  rejectWith = Object.assign(new Error('该榜单暂不可用'), { code: 'invalid_ranking_id' });
  await U.loadRanking();
  assert.strictEqual(U.S.rankCat, 1);
  assert.strictEqual(U.S.rankSub, 100006);
  assert.ok(hashes.length >= 1 && hashes[hashes.length - 1].indexOf('/rank/1/100006') >= 0, '回退并同步路由');
  assert.strictEqual(U.S.rankErr, '');

  /* 一级分类已下线：回退到默认分类 */
  U.S.rankCat = 999; U.S.rankSub = 0; U.S.rank = null;
  rejectWith = Object.assign(new Error('该榜单分类暂不可用'), { code: 'invalid_ranking_category' });
  await U.loadRanking();
  assert.strictEqual(U.S.rankCat, 1);
  assert.strictEqual(U.S.rankSub, 100006);
  assert.strictEqual(U.S.rankErr, '');

  /* 首次加载分类未知（无 rankCats 缓存）带失效 rankingId：保留一级交给后端回退 */
  const Uc = load()._internals;
  Uc.S.rankCats = null; Uc.S.rankCat = 5; Uc.S.rankSub = 999999; Uc.S.rank = null; Uc.S.rankErr = '';
  assert.strictEqual(Uc.rankExpect().cat, 5);
  assert.strictEqual(Uc.rankExpect().rankingId, 999999);
});

test('首页榜单速览：不传死 id，走后端默认榜单', function () {
  const SRC2 = fs.readFileSync(path.join(ROOT, 'js/xmly-ui.js'), 'utf8');
  assert.ok(SRC2.indexOf('X.ranking({})') >= 0, '首页榜单速览用后端默认榜单');
  assert.strictEqual(SRC2.indexOf('X.ranking({ categoryId: 1'), -1, '首页不写死全站分类 id');
});
