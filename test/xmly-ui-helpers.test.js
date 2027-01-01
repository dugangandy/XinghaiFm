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
  assert.strictEqual(U.pageOf(['anchor', '6364041']), 'anchor');
  assert.strictEqual(U.pageOf(['nope']), 'home');
});

test('albumEnterOf / albumKeyOf：喜马拉雅与云听专辑详情只在真正进入时播过渡', function () {
  const U = load()._internals;
  assert.strictEqual(U.albumKeyOf('album', ['album', '123']), '123');
  assert.strictEqual(U.albumKeyOf('yalbum', ['yting', 'album', '456']), '456');
  assert.strictEqual(U.albumKeyOf('album', ['album']), '');
  assert.strictEqual(U.albumKeyOf('home', []), '');
  assert.strictEqual(U.albumEnterOf('album', ['album', '123'], 'home', ''), true, '从列表进入');
  assert.strictEqual(U.albumEnterOf('album', ['album', '123'], 'search', ''), true, '从搜索进入');
  assert.strictEqual(U.albumEnterOf('album', ['album', '123'], 'album', '999'), true, '换到另一张专辑');
  assert.strictEqual(U.albumEnterOf('album', ['album', '123'], 'home', '123'), true, '从列表再次进入同一张');
  assert.strictEqual(U.albumEnterOf('album', ['album', '123'], 'album', '123'), false, '页内重绘不重播');
  assert.strictEqual(U.albumEnterOf('yalbum', ['yting', 'album', '456'], 'yhome', ''), true, '云听列表进入');
  assert.strictEqual(U.albumEnterOf('yalbum', ['yting', 'album', '456'], 'yalbum', '456'), false, '云听页内重绘不重播');
  assert.strictEqual(U.albumEnterOf('yalbum', ['yting', 'album', '456'], 'yalbum', '789'), true, '云听换专辑');
  assert.strictEqual(U.albumEnterOf('album', ['album', '123'], 'yalbum', '123'), true, '喜马拉雅 / 云听互换');
  assert.strictEqual(U.albumEnterOf('home', [], 'album', '123'), false, '非专辑页');
  assert.strictEqual(U.albumEnterOf('album', ['album'], 'home', ''), false, '缺专辑编号');
});

test('anchorIdOf：仅接受正整数主播 UID', function () {
  const U = load()._internals;
  assert.strictEqual(U.anchorIdOf('6364041'), '6364041');
  assert.strictEqual(U.anchorIdOf(6364041), '6364041');
  assert.strictEqual(U.anchorIdOf('0'), '');
  assert.strictEqual(U.anchorIdOf('-3'), '');
  assert.strictEqual(U.anchorIdOf('12a'), '');
  assert.strictEqual(U.anchorIdOf(''), '');
  assert.strictEqual(U.anchorIdOf(null), '');
});

test('anchorShortAlbum：按 ｜/| 截取专辑短名', function () {
  const U = load()._internals;
  assert.strictEqual(U.anchorShortAlbum('简七投资周报｜提高经济敏感度'), '简七投资周报');
  assert.strictEqual(U.anchorShortAlbum('A|B'), 'A');
  assert.strictEqual(U.anchorShortAlbum('  独立声音  '), '独立声音');
  assert.strictEqual(U.anchorShortAlbum(''), '');
  assert.strictEqual(U.anchorShortAlbum(null), '');
});

test('newAnchorState：默认页签/排序与切换时保留上次排序', function () {
  const U = load()._internals;
  const a = U.newAnchorState('123', null);
  assert.strictEqual(a.uid, '123');
  assert.strictEqual(a.tab, 'album');
  assert.strictEqual(a.orders.album, 'default');
  assert.strictEqual(a.orders.track, 'default');
  assert.strictEqual(a.albums.length, 0);
  const b = U.newAnchorState('123', { tab: 'track', orders: { album: 'latest', track: 'popular' } });
  assert.strictEqual(b.tab, 'track');
  assert.strictEqual(b.orders.album, 'latest');
  assert.strictEqual(b.orders.track, 'popular');
  const c = U.newAnchorState('123', { orders: { album: 'bogus' } });
  assert.strictEqual(c.orders.album, 'default');
});

test('anchorListKeys：专辑/声音列表字段映射', function () {
  const U = load()._internals;
  const a = U.anchorListKeys('album');
  assert.strictEqual(a.items, 'albums');
  assert.strictEqual(a.total, 'albumTotal');
  const t = U.anchorListKeys('track');
  assert.strictEqual(t.items, 'tracks');
  assert.strictEqual(t.total, 'trackTotal');
});

test('anchorFollowBtnHtml：自身隐藏、已关注/登录后可识别、未就绪禁用', function () {
  const U = load()._internals;
  assert.strictEqual(U.anchorFollowBtnHtml({ follow: 'self' }), '');
  const following = U.anchorFollowBtnHtml({ follow: 'following' });
  assert.ok(following.indexOf('已关注') >= 0);
  assert.ok(following.indexOf('xa-an-follow on') >= 0);
  assert.ok(following.indexOf('aria-pressed="true"') >= 0);
  const loggedOut = U.anchorFollowBtnHtml({ follow: 'logged_out' });
  assert.ok(loggedOut.indexOf('登录后关注') >= 0);
  const pending = U.anchorFollowBtnHtml({ follow: 'loading', followLoading: true });
  assert.ok(pending.indexOf('disabled') >= 0);
});

test('anchorTabsHtml：页签计数取资料统计并带排序按钮', function () {
  const U = load()._internals;
  const html = U.anchorTabsHtml({ tab: 'album', orders: { album: 'latest', track: 'default' }, profile: { albums: 14, tracks: 1576 } });
  assert.ok(html.indexOf('专辑 <span class="cnt">(14)</span>') >= 0);
  assert.ok(html.indexOf('声音 <span class="cnt">(1576)</span>') >= 0);
  assert.ok(html.indexOf('data-xa="anchor-order"') >= 0);
  assert.ok(html.indexOf('data-order="latest"') >= 0);
  assert.ok(html.indexOf('xa-an-order on') >= 0);
});

test('anchorTrackRowHtml：副标题按 专辑 · 时长 · 播放量 拼装', function () {
  const U = load()._internals;
  const html = U.anchorTrackRowHtml({
    trackId: '9001', albumId: '700', albumTitle: '简七投资周报｜提高经济敏感度', duration: 514, playCount: 960, title: '第 12 期'
  });
  assert.ok(html.indexOf('data-xa="anchor-track"') >= 0);
  assert.ok(html.indexOf('data-album="700"') >= 0);
  assert.ok(html.indexOf('简七投资周报') >= 0);
  assert.ok(html.indexOf('8:34') >= 0);
  assert.ok(html.indexOf('960 次播放') >= 0);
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
  assert.ok(local.indexOf('logo-mark') >= 0 && local.indexOf('assets/logo-mark.svg') >= 0, '本地右上角复用首页品牌图标（唱片星球）');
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
  assert.ok(CSS.indexOf('.xa-seg{display:none}') >= 0, '移动端隐藏桌面二级页签，改用底部页签行');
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
  assert.ok(/\.xa-logo \.logo-mark\{width:28px;height:28px/.test(CSS), '本地品牌图标收敛到头像等比尺寸');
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
  dom.xaPopRoot = el('xaPopRoot');
  dom.xaSheetRoot = el('xaSheetRoot');
  dom.xaConfirmRoot = el('xaConfirmRoot');
  dom.xaLoginRoot = el('xaLoginRoot');
  const UI2 = load({ globals: { document: {
    addEventListener: function () {},
    getElementById: function (id) { return dom[id] || null; }
  } } });
  UI2._internals.S.login.ticker = 7;
  assert.strictEqual(UI2.closeTopLayer(), true);
  assert.deepStrictEqual(removed, ['xaPopRoot'], '悬浮菜单最先收');
  assert.strictEqual(UI2._internals.S.login.ticker, 7, '收悬浮菜单不影响登录轮询');
  assert.strictEqual(UI2.closeTopLayer(), true);
  assert.deepStrictEqual(removed, ['xaPopRoot', 'xaSheetRoot'], '操作表第二');
  assert.strictEqual(UI2.closeTopLayer(), true);
  assert.deepStrictEqual(removed, ['xaPopRoot', 'xaSheetRoot', 'xaConfirmRoot']);
  assert.strictEqual(UI2.closeTopLayer(), true);
  assert.deepStrictEqual(removed, ['xaPopRoot', 'xaSheetRoot', 'xaConfirmRoot', 'xaLoginRoot']);
  assert.strictEqual(UI2._internals.S.login.ticker, 0, '收登录框时清登录轮询');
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

test('分类导航吸顶：首页/分类/排行导航包进 .xa-navpin，样式用 sticky 实底', function () {
  const CSS = fs.readFileSync(path.join(ROOT, 'css/xmly.css'), 'utf8');
  assert.ok(/\.xa-navpin\{[^}]*position:sticky/.test(CSS), '吸顶导航使用 sticky');
  assert.ok(/\.xa-navpin\{[^}]*background:var\(--xa-bg\)/.test(CSS), '吸顶导航使用实底背景');
  const SRC2 = fs.readFileSync(path.join(ROOT, 'js/xmly-ui.js'), 'utf8');
  assert.ok(SRC2.indexOf("'<div class=\"xa-navpin xa-navpin-home\">'") >= 0, '精选首页分类导航包进吸顶容器');
  const UI = load();
  const U = UI._internals;
  U.S.cats = [{ id: 9, title: '相声小品', channels: [] }];
  U.S.catId = '9'; U.S.catMeta = ''; U.S.catLoading = false; U.S.catErr = '';
  U.S.catAlbums = []; U.S.catTotal = 0; U.S.catHasMore = false;
  const cat = U.viewCat(['cat', '9']);
  assert.ok(cat.indexOf('<div class="xa-navpin"><div class="xa-ctabs">') >= 0, '分类页导航包进吸顶容器');
  U.S.rankCat = 1; U.S.rankSub = 0;
  U.S.rankCats = [{ id: 1, title: '全站', tabs: [] }];
  U.S.rank = null; U.S.rankErr = ''; U.S.rankLoading = false;
  const rank = U.viewRank(['rank']);
  assert.ok(rank.indexOf('<div class="xa-navpin"><div class="xa-rtabs">') >= 0, '排行页导航包进吸顶容器');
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

/* ── 收听历史（我的-历史）── */
test('historyDayLabel：今天 / 昨天 / M月D日 / 跨年补年份 / 无时间归更早', function () {
  const U = load()._internals;
  const now = new Date();
  const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
  assert.strictEqual(U.historyDayLabel(0), '更早');
  assert.strictEqual(U.historyDayLabel(new Date(y, m, d, 0, 5).getTime()), '今天');
  assert.strictEqual(U.historyDayLabel(new Date(y, m, d - 1, 23, 59).getTime()), '昨天');
  const older = new Date(y, m, d - 3, 12);
  assert.strictEqual(U.historyDayLabel(older.getTime()),
    (older.getFullYear() === y ? '' : older.getFullYear() + '年') + (older.getMonth() + 1) + '月' + older.getDate() + '日');
  const cross = new Date(y - 1, 5, 8, 12);
  assert.strictEqual(U.historyDayLabel(cross.getTime()), (y - 1) + '年6月8日');
});

test('historyGroups：按自然日分组、保持倒序、无时间归入「更早」', function () {
  const U = load()._internals;
  const now = new Date();
  const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
  const t0 = new Date(y, m, d, 10).getTime();
  const t1 = new Date(y, m, d - 1, 12).getTime();
  const t2 = new Date(y, m, d - 1, 8).getTime();
  const list = [
    { trackId: 'a', updatedAt: t0 },
    { trackId: 'b', updatedAt: t1 },
    { trackId: 'c', updatedAt: t2 },
    { trackId: 'z', updatedAt: 0 }
  ];
  const groups = U.historyGroups(list);
  assert.deepStrictEqual(Array.from(groups, function (g) { return g.label; }), ['今天', '昨天', '更早']);
  assert.deepStrictEqual(Array.from(groups[1].items, function (x) { return x.trackId; }), ['b', 'c'], '同一天内部保持原顺序');
  assert.strictEqual(groups[2].items[0].trackId, 'z');
});

test('historyFiltered：按标题 / 专辑 / 主播过滤，忽略大小写与首尾空格', function () {
  const now = Date.now();
  const UI = load();
  const U = UI._internals;
  U.S.cloudHistory = [
    { trackId: '1', title: '第 12 集：论捧逗', albumTitle: '郭德纲超清经典相声集', duration: 300, position: 10, updatedAt: now },
    { trackId: '2', title: '明朝那些事儿 第01集', albumTitle: '明朝那些事儿', duration: 900, position: 5, updatedAt: now }
  ];
  U.S.me.histQ = '';
  assert.strictEqual(U.historyFiltered().length, 2);
  U.S.me.histQ = '  相声  ';
  assert.deepStrictEqual(Array.from(U.historyFiltered(), function (x) { return x.trackId; }), ['1'], '空格被忽略且可匹配专辑名');
  U.S.me.histQ = '明朝';
  assert.deepStrictEqual(Array.from(U.historyFiltered(), function (x) { return x.trackId; }), ['2']);
  U.S.me.histQ = '不存在的关键词';
  assert.strictEqual(U.historyFiltered().length, 0);
});

test('historyItemHtml：封面 56、两行标题、已听 m:ss / m:ss、进度条与 ⋮ 菜单', function () {
  const U = load()._internals;
  const html = U.historyItemHtml({ trackId: '7', title: '第 12 集：论捧逗（现场版）', albumTitle: '郭德纲超清经典相声集', duration: 310, position: 122 });
  assert.ok(html.indexOf('xa-cov s56') >= 0, '封面 56');
  assert.ok(html.indexOf('xa-ht">第 12 集：论捧逗（现场版）<') >= 0);
  assert.ok(html.indexOf('xa-hs">郭德纲超清经典相声集<') >= 0);
  assert.ok(html.indexOf('已听 2:02 / 5:10') >= 0, '已听位置 / 总时长');
  assert.ok(html.indexOf('<i style="width:39%"></i>') >= 0, '按进度计算条宽');
  assert.ok(html.indexOf('data-xa="play-history" data-tid="7"') >= 0);
  assert.ok(html.indexOf('data-xa="hist-menu" data-tid="7"') >= 0, '行尾 ⋮ 操作入口');

  const done = U.historyItemHtml({ trackId: '8', title: 'T', duration: 100, position: 10, done: true });
  assert.ok(done.indexOf('已听 1:40 / 1:40') >= 0, '已听完按满进度展示');
  assert.ok(done.indexOf('<i style="width:100%"></i>') >= 0);

  const noDur = U.historyItemHtml({ trackId: '9', title: 'T', duration: 0, position: 0, done: true });
  assert.ok(noDur.indexOf('已听完') >= 0);
  assert.strictEqual(noDur.indexOf('xa-hbar'), -1, '缺时长时不画进度条');
});

test('viewMe：页签 听更新 / 订阅 / 历史 / 收藏，默认听更新，账号卡与共享搜索/刷新', function () {
  const now = Date.now();
  const UI = load({
    xmly: {
      loadProgress: function () { return Promise.resolve(); },
      history: function () { return Promise.resolve({ items: [], hasMore: false }); }
    }
  });
  const U = UI._internals;
  U.S.status = { loggedIn: true, uid: '10086024', nickname: '听书人', avatar: '' };
  U.S.me = {
    loaded: true, loading: false, err: '', profile: { nickname: '听书人', uid: '10086024' },
    subs: [{ album: { id: '61', title: '未读书', artist: '主播A' }, latestTitle: '第 3 集', unreadCount: 2, updatedAt: now }],
    likes: [],
    updates: [{ trackId: 'u1', albumId: '61', title: '第 3 集：新章节', albumTitle: '未读书', artist: '主播A', duration: 125, cover: '', createdAt: now, updatedAt: now, unreadCount: 2 }],
    history: [],
    tab: 'upd', subsMore: false, likesMore: false, historyMore: false, subsPage: 1, likesPage: 1, historyPage: 1, moreLoading: false,
    histQ: '', histBusy: false, likeQ: '', likeBusy: false
  };
  U.S.quota = { remainingSeconds: 3600 };
  U.S.continueAt = Date.now();
  U.S.cloudHistory = [{ trackId: '1', title: '第 12 集：论捧逗', albumTitle: '郭德纲超清经典相声集', duration: 300, position: 300, updatedAt: Math.floor(now / 1000) }];
  U.S.cloudMore = true;
  const html = U.viewMe(['me']);
  assert.ok(html.indexOf('class="xa-metabs"') >= 0, '新页签容器');
  const order = ['听更新', '订阅', '历史', '收藏'].map(function (label) { return html.indexOf('>' + label + '</button>'); });
  assert.ok(order.every(function (i) { return i > 0; }) && order[0] < order[1] && order[1] < order[2] && order[2] < order[3], '页签顺序 听更新 / 订阅 / 历史 / 收藏');
  assert.ok(html.indexOf('class="on" data-xa="me-tab" data-id="upd">听更新') >= 0, '默认听更新选中');
  assert.strictEqual(html.indexOf('xa-stats'), -1, '去掉与页签重复的三格统计');
  assert.ok(html.indexOf('可用听时') >= 0 && html.indexOf('领取听时') >= 0, '账号卡保留听时与领取');
  assert.ok(html.indexOf('UID 10086024 · 站点共享账号') >= 0, '账号卡 UID 行合并站点共享账号');
  assert.ok(html.indexOf('placeholder="搜索收听内容"') >= 0, '共享搜索框');
  assert.ok(html.indexOf('data-xa="me-refresh"') >= 0, '共享刷新按钮');
  assert.ok(html.indexOf('data-xa-me-panel') >= 0);
  assert.ok(html.indexOf('class="xa-strip"') >= 0, '订阅专辑横排');
  assert.ok(html.indexOf('class="xa-badge">2<') >= 0, '未读角标');
  assert.ok(html.indexOf('xa-upday">今天<') >= 0, '按今天分组');
  assert.ok(html.indexOf('data-xa="play-update" data-tid="u1"') >= 0);
  assert.ok(html.indexOf('data-xa="upd-menu" data-tid="u1"') >= 0);
  assert.ok(html.indexOf('0:02:05') >= 0 || html.indexOf('2:05') >= 0, '显示时长');

  U.S.me.histQ = '不存在';
  const filtered = U.viewMe(['me']);
  assert.ok(filtered.indexOf('没有找到相关更新') >= 0, '搜索无结果给出空态');
  assert.ok(filtered.indexOf('xa-hsearch has-q') >= 0, '有搜索词时显示清空按钮');

  U.S.me.histQ = ''; U.S.me.tab = 'history';
  const histHtml = U.viewMe(['me']);
  assert.ok(histHtml.indexOf('class="on" data-xa="me-tab" data-id="history">历史') >= 0, '历史选中态');
  assert.ok(histHtml.indexOf('xa-hgh">今天<') >= 0, '历史按今天分组');
  assert.ok(histHtml.indexOf('已听 5:00 / 5:00') >= 0);
  assert.ok(histHtml.indexOf('data-xa="me-more-history"') >= 0, '云端还有更多时显示加载更多');
  U.S.me.histQ = '不存在';
  const histFiltered = U.viewMe(['me']);
  assert.ok(histFiltered.indexOf('没有找到相关记录') >= 0);
  assert.strictEqual(histFiltered.indexOf('data-xa="me-more-history"'), -1, '搜索态不显示加载更多');

  U.S.me.histQ = ''; U.S.me.tab = '';
  const defHtml = U.viewMe(['me']);
  assert.ok(defHtml.indexOf('class="on" data-xa="me-tab" data-id="upd">听更新') >= 0, '未指定页签时默认听更新');
});

test('updatesFiltered / updItemHtml / updatesListHtml：搜索过滤、封面 56、副标题与 ⋮ 菜单', function () {
  const U = load()._internals;
  const now = Date.now();
  U.S.me.updates = [
    { trackId: 'u1', albumId: '61', title: '第 3 集：新章节', albumTitle: '未读书', artist: '主播A', duration: 125, createdAt: now, updatedAt: now },
    { trackId: 'u2', albumId: '62', title: '第 8 集：另一本', albumTitle: '明朝那些事儿', artist: '主播B', duration: 900, createdAt: now - 2 * 86400000, updatedAt: now }
  ];
  U.S.me.histQ = '';
  assert.strictEqual(U.updatesFiltered().length, 2);
  U.S.me.histQ = ' 明朝 ';
  assert.deepStrictEqual(Array.from(U.updatesFiltered(), function (x) { return x.trackId; }), ['u2'], '按专辑/标题过滤');

  const row = U.updItemHtml(U.S.me.updates[0]);
  assert.ok(row.indexOf('class="xa-uprow"') >= 0);
  assert.ok(row.indexOf('xa-cov s56') >= 0, '封面 56');
  assert.ok(row.indexOf('xa-upt">第 3 集：新章节<') >= 0);
  assert.ok(row.indexOf('xa-ups">未读书 · 主播A<') >= 0, '副标题 专辑 · 主播');
  assert.ok(row.indexOf('xa-upd">2:05<') >= 0, '时长');
  assert.ok(row.indexOf('data-xa="play-update" data-tid="u1"') >= 0);
  assert.ok(row.indexOf('data-xa="upd-menu" data-tid="u1"') >= 0);

  U.S.me.histQ = '';
  const list = U.updatesListHtml();
  assert.ok(list.indexOf('xa-upday">今天<') >= 0 && list.indexOf('xa-upday">') >= 0);
  assert.ok(/xa-upday">(?:\d{4}年)?\d+月\d+日</.test(list), '更早的条目按日期分组');
  U.S.me.updates = []; U.S.me.loaded = true; U.S.me.loading = false; U.S.me.updatesLoading = false;
  U.S.me.updatesErr = '';
  assert.ok(U.updatesListHtml().indexOf('暂时没有更新') >= 0);
  U.S.me.updatesErr = '网络异常';
  assert.ok(U.updatesListHtml().indexOf('加载失败') >= 0);
  U.S.me.histQ = 'abc';
  U.S.me.updatesErr = '';
  assert.ok(U.updatesListHtml().indexOf('没有找到相关更新') >= 0);
});

test('subsStripHtml：订阅专辑横排（最多 5 列布局）与未读角标、无未读不画角标', function () {
  const U = load()._internals;
  U.S.me.subs = [
    { album: { id: '61', title: '未读书', cover: '' }, unreadCount: 2, latestTitle: '第 3 集' },
    { album: { id: '62', title: '已读完', cover: '' }, unreadCount: 0, latestTitle: '第 9 集' }
  ];
  U.S.me.histQ = '';
  const html = U.subsStripHtml();
  assert.ok(html.indexOf('class="xa-strip"') >= 0);
  assert.ok(html.indexOf('data-xa="album" data-id="61"') >= 0);
  assert.ok(html.indexOf('xa-badge">2<') >= 0);
  assert.ok(html.indexOf('xa-name">未读书<') >= 0);
  assert.ok(html.indexOf('data-id="62"') >= 0);
  assert.strictEqual(html.indexOf('xa-badge">0<'), -1, '无未读不画角标');
  U.S.me.histQ = '不存在的书';
  assert.strictEqual(U.subsStripHtml(), '', '搜索无命中不显示横排');
});

test('loadUpdates：成功写入列表与失败保留错误态', async function () {
  const UI = load({
    xmly: {
      updates: function () { return Promise.resolve({ items: [{ trackId: 'u1', title: '新章节' }] }); }
    }
  });
  const U = UI._internals;
  U.S.status = { loggedIn: true };
  U.S.me.updates = null; U.S.me.updatesLoading = false; U.S.me.updatesErr = '';
  await U.loadUpdates();
  assert.strictEqual(U.S.me.updates.length, 1);
  assert.strictEqual(U.S.me.updates[0].trackId, 'u1');
  assert.strictEqual(U.S.me.updatesLoading, false);
  assert.strictEqual(U.S.me.updatesErr, '');

  const UI2 = load({ xmly: { updates: function () { return Promise.reject(Object.assign(new Error('网络异常'), { code: 'net' })); } } });
  const U2 = UI2._internals;
  U2.S.status = { loggedIn: true };
  U2.S.me.updates = null; U2.S.me.updatesErr = '';
  await U2.loadUpdates();
  assert.strictEqual(U2.S.me.updatesLoading, false);
  assert.strictEqual(U2.S.me.updatesErr, '网络异常');
  assert.deepStrictEqual(Array.from(U2.S.me.updates), []);
});

test('refreshHistory / loadMoreHistory：重拉第 1 页与追加下一页去重', async function () {
  const pages = {
    1: { items: [{ trackId: '1', title: 'A', updatedAt: 3000 }], hasMore: true },
    2: { items: [{ trackId: '2', title: 'B', updatedAt: 2000 }, { trackId: '1', title: 'A', updatedAt: 3000 }], hasMore: false }
  };
  const calls = [];
  const UI = load({
    xmly: {
      loadProgress: function () { return Promise.resolve(); },
      history: function (p) { calls.push(p); return Promise.resolve(pages[p.page]); }
    }
  });
  const U = UI._internals;
  U.S.status = { loggedIn: true };
  U.S.cloudHistory = [{ trackId: '1', title: 'A', updatedAt: 3000000 }];
  U.S.cloudPage = 1; U.S.cloudMore = true;
  U.loadMoreHistory();
  await new Promise(function (r) { setTimeout(r, 0); });
  assert.strictEqual(calls[0].page, 2, '续拉第 2 页');
  assert.deepStrictEqual(Array.from(U.S.cloudHistory, function (x) { return x.trackId; }), ['1', '2'], '保留已加载记录并追加新记录，同 trackId 不重复');
  assert.strictEqual(U.S.cloudPage, 2);
  assert.strictEqual(U.S.cloudMore, false);
  assert.strictEqual(U.S.me.moreLoading, false);

  U.S.cloudPage = 3;
  await U.refreshHistory();
  assert.strictEqual(calls[calls.length - 1].page, 1, '刷新重拉第 1 页');
  assert.strictEqual(calls[calls.length - 1].pageSize, 20);
  assert.deepStrictEqual(Array.from(U.S.cloudHistory, function (x) { return x.trackId; }), ['1']);
  assert.strictEqual(U.S.cloudPage, 1);
  assert.strictEqual(U.S.cloudMore, true);
  assert.strictEqual(U.S.me.histBusy, false);

  const CSS = fs.readFileSync(path.join(ROOT, 'css/xmly.css'), 'utf8');
  assert.ok(CSS.indexOf('.xa-metabs button.on') >= 0 && CSS.indexOf('.xa-hitem') >= 0 && CSS.indexOf('.xa-hbar') >= 0);
  assert.ok(CSS.indexOf('.xa-cov.s56') >= 0);
  assert.ok(/\.xa-ht\{[^}]*-webkit-line-clamp:2/.test(CSS), '标题两行省略');
});

test('likesFiltered / likesRowHtml / likesListHtml：收藏搜索过滤、三行信息行与 ⋮ 更多入口', function () {
  const UI = load();
  const U = UI._internals;
  U.S.me = {
    loaded: true, loading: false, err: '', profile: null, subs: [], likes: [
      { trackId: '7', title: '第137期：富人不说却在默默做的33件事', artist: '简七财知道', albumTitle: '简七财知道', duration: 896, albumId: '900' },
      { trackId: '8', title: '第12集 旧钟楼', artist: '林知远', albumTitle: '长夜故事集', duration: 1335, albumId: '901' }
    ], history: [], tab: 'likes',
    subsMore: false, likesMore: true, historyMore: false, subsPage: 1, likesPage: 1, historyPage: 1, moreLoading: false,
    histQ: '', histBusy: false, likeBusy: false
  };
  assert.strictEqual(U.likesFiltered().length, 2);
  U.S.me.histQ = '  简七  ';
  assert.deepStrictEqual(Array.from(U.likesFiltered(), function (x) { return x.trackId; }), ['7'], '忽略空格并匹配主播');
  U.S.me.histQ = '长夜';
  assert.deepStrictEqual(Array.from(U.likesFiltered(), function (x) { return x.trackId; }), ['8'], '匹配专辑名');
  U.S.me.histQ = '不存在';
  assert.strictEqual(U.likesFiltered().length, 0);

  U.S.me.histQ = '';
  const row = U.likesRowHtml(U.S.me.likes[0]);
  assert.ok(row.indexOf('class="xa-lrow"') >= 0);
  assert.ok(row.indexOf('xa-cov s56') >= 0, '封面 56');
  assert.ok(row.indexOf('xa-lt">第137期：富人不说却在默默做的33件事<') >= 0, '标题');
  assert.ok(row.indexOf('xa-ls">简七财知道<') >= 0, '主播');
  assert.ok(row.indexOf('xa-lm">14:56<') >= 0, '时长');
  assert.ok(row.indexOf('data-xa="play-track" data-id="7"') >= 0, '点整行播放');
  assert.ok(row.indexOf('data-xa="like-menu" data-id="7"') >= 0, '行尾 ⋮ 打开更多菜单');
  assert.strictEqual(row.indexOf('xa-row-play'), -1, '不再放播放圆钮');

  const list = U.likesListHtml();
  assert.ok(list.indexOf('data-xa="me-more-likes"') >= 0, '还有更多时显示加载更多');
  U.S.me.histQ = '不存在';
  const noHit = U.likesListHtml();
  assert.strictEqual(noHit.indexOf('data-xa="me-more-likes"'), -1, '搜索态不显示加载更多');
  assert.strictEqual(noHit.indexOf('xa-lrow'), -1, '搜索态不展示未命中行');

  U.S.me.likes = []; U.S.me.histQ = '';
  assert.ok(U.likesListHtml().indexOf('还没有收藏的声音') >= 0);
  U.S.me.likes = null; U.S.me.loaded = false; U.S.me.loading = true;
  assert.ok(U.likesListHtml().indexOf('正在加载收藏') >= 0, '加载态优先于搜索空态');
  U.S.me.histQ = 'abc';
  assert.ok(U.likesListHtml().indexOf('正在加载收藏') >= 0, '加载中带关键词也不闪现无结果');
  U.S.me.loading = false; U.S.me.likes = []; U.S.me.loaded = true;
  assert.ok(U.likesListHtml().indexOf('没有找到相关收藏') >= 0);
});

test('viewMe 收藏页签：统一搜索栏 + 刷新 + 收藏列表（行内 ⋮ 打开悬浮菜单）', function () {
  const UI = load({
    xmly: {
      loadProgress: function () { return Promise.resolve(); },
      history: function () { return Promise.resolve({ items: [], hasMore: false }); }
    }
  });
  const U = UI._internals;
  U.S.status = { loggedIn: true, uid: '10086024', nickname: '听书人', avatar: '' };
  U.S.me = {
    loaded: true, loading: false, err: '', profile: { nickname: '听书人', uid: '10086024' }, subs: [], history: [],
    likes: [
      { trackId: '7', title: '第137期', artist: '简七财知道', duration: 896, albumId: '900' },
      { trackId: '8', title: '第12集 旧钟楼', artist: '林知远', duration: 1335, albumId: '901' }
    ],
    tab: 'likes', subsMore: false, likesMore: false, historyMore: false, subsPage: 1, likesPage: 1, historyPage: 1, moreLoading: false,
    histQ: '', histBusy: false, likeBusy: false
  };
  U.S.quota = { remainingSeconds: 3600 };
  U.S.continueAt = Date.now();
  const html = U.viewMe(['me']);
  assert.ok(html.indexOf('class="on" data-xa="me-tab" data-id="likes">收藏') >= 0, '收藏选中态');
  assert.ok(html.indexOf('placeholder="搜索收听内容"') >= 0, '搜索栏在页签上方');
  assert.ok(html.indexOf('data-xa="me-refresh"') >= 0, '刷新按钮');
  assert.ok(html.indexOf('data-xa-me-panel') >= 0);
  assert.ok(html.indexOf('data-xa="like-menu" data-id="7"') >= 0, '行尾 ⋮');
  assert.ok(html.indexOf('data-xa="play-track" data-id="7"') >= 0, '点整行播放');
  assert.ok(html.indexOf('data-xa-tid="8"') >= 0);
  assert.strictEqual(html.indexOf('xa-hsearch has-q'), -1, '无搜索词时不显示清空');
  U.S.me.histQ = '简七';
  const filtered = U.viewMe(['me']);
  assert.ok(filtered.indexOf('xa-hsearch has-q') >= 0, '有搜索词时显示清空');
  assert.ok(filtered.indexOf('value="简七"') >= 0, '输入框保留搜索词');
  assert.ok(filtered.indexOf('data-xa-tid="7"') >= 0 && filtered.indexOf('data-xa-tid="8"') === -1, '按关键词过滤收藏列表');
  U.S.me.histQ = '';
});

test('refreshLikes：重拉收藏第 1 页、重置分页与状态', async function () {
  const toasts = [];
  const calls = [];
  const UI = load({
    ui: { toast: function (m, t) { toasts.push([m, t]); } },
    xmly: {
      likes: function (p) { calls.push(p); return Promise.resolve({ items: [{ trackId: '9', title: '新收藏' }], hasMore: true }); }
    }
  });
  const U = UI._internals;
  U.S.status = { loggedIn: true };
  U.S.me.likes = [{ trackId: '1' }, { trackId: '2' }];
  U.S.me.likesPage = 3; U.S.me.likesMore = false; U.S.me.likeBusy = false;
  await U.refreshLikes();
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].page, 1);
  assert.strictEqual(calls[0].pageSize, 30);
  assert.deepStrictEqual(Array.from(U.S.me.likes, function (x) { return x.trackId; }), ['9']);
  assert.strictEqual(U.S.me.likesPage, 1);
  assert.strictEqual(U.S.me.likesMore, true);
  assert.strictEqual(U.S.me.likeBusy, false);
  assert.ok(toasts.some(function (x) { return x[0] === '已刷新收藏'; }));

  const CSS = fs.readFileSync(path.join(ROOT, 'css/xmly.css'), 'utf8');
  assert.ok(CSS.indexOf('.xa-lrow') >= 0 && CSS.indexOf('.xa-lmore') >= 0 && CSS.indexOf('.xa-llist') >= 0);
  assert.ok(/\.xa-lt\{[^}]*-webkit-line-clamp:2/.test(CSS), '收藏标题两行省略');
  assert.ok(CSS.indexOf('.xa-pop-menu') >= 0 && CSS.indexOf('.xa-pop-mask') >= 0);
  assert.ok(/\.xa-lmore \.i\{[^}]*rotate\(90deg\)/.test(CSS), '更多按钮竖排三点');
});

test('openPopMenu / openTrackPopMenu：悬浮菜单渲染、禁用项、点空白收起与收藏切换', async function () {
  const likes = [];
  const removed = [];
  let rootEl = null;
  let clicks = [];
  const menuEl = { style: {} };
  const viewEl = {
    appendChild: function (n) { rootEl = n; },
    getBoundingClientRect: function () { return { top: 0, left: 0, width: 390, height: 800 }; }
  };
  const rowEl = { getBoundingClientRect: function () { return { top: 200, left: 0, width: 374, height: 80 }; } };
  const anchor = {
    closest: function (sel) {
      if (sel.indexOf('.xa-view') >= 0) return viewEl;
      if (sel.indexOf('.xa-lrow') >= 0) return rowEl;
      return null;
    }
  };
  const doc = {
    addEventListener: function () {},
    getElementById: function (id) { return id === 'xaPopRoot' && rootEl ? rootEl : null; },
    createElement: function () {
      const el = {
        id: '', className: '', style: {}, innerHTML: '',
        parentNode: null,
        appendChild: function () {},
        querySelector: function (sel) { return sel === '.xa-pop-menu' ? menuEl : null; },
        addEventListener: function (type, fn) { if (type === 'click') clicks.push(fn); },
        contains: function (b) { return b && b.inside === true; }
      };
      el.parentNode = { removeChild: function (n) { removed.push(n.id); if (rootEl === n) rootEl = null; } };
      return el;
    }
  };
  const UI = load({
    globals: { document: doc },
    ui: { toast: function () {} },
    xmly: {
      like: function (tid, albumId, on) { likes.push([tid, albumId, on]); return Promise.resolve(); },
      buildTrack: function (t) { return t; }
    }
  });
  const U = UI._internals;
  U.S.status = { loggedIn: true };
  U.S.me.likes = [{ trackId: '7', title: '第137期', albumId: '900' }];
  U.S.me.loaded = true;
  U.S.me.likesPage = 1;

  U.openTrackPopMenu(anchor, { trackId: '7', title: '第137期', albumId: '900' }, U.S.me.likes, '900', 'likes');
  assert.ok(rootEl, '菜单挂到 .xa-view');
  const html = rootEl.innerHTML;
  assert.ok(html.indexOf('播放') >= 0 && html.indexOf('加入播放队列') >= 0 && html.indexOf('下一集播放') >= 0);
  assert.ok(html.indexOf('下载') >= 0 && html.indexOf('查看专辑') >= 0);
  assert.ok(html.indexOf('取消收藏') >= 0, '收藏页里显示取消收藏');
  assert.ok(html.indexOf('is-off') === -1, '有专辑时查看专辑可点');
  assert.strictEqual(menuEl.style.left !== undefined && menuEl.style.top !== undefined, true, '定位已写入');

  const btn = function (i) {
    return { inside: true, classList: { contains: function () { return false; } }, getAttribute: function () { return String(i); }, closest: function (sel) { return sel === '[data-xa-pop]' ? this : null; } };
  };
  clicks[0]({ target: btn(5) });
  await new Promise(function (r) { setImmediate(r); });
  assert.deepStrictEqual(likes, [['7', '900', false]], '点取消收藏调用 X.like(on=false)');
  assert.ok(removed.indexOf('xaPopRoot') >= 0, '点菜单项后收起');

  clicks = [];
  rootEl = null;
  U.openTrackPopMenu(anchor, { trackId: '8', title: '未收藏', albumId: '' }, [{ trackId: '8', title: '未收藏', albumId: '' }], '', 'updates');
  assert.ok(rootEl.innerHTML.indexOf('>收藏<') >= 0 && rootEl.innerHTML.indexOf('取消收藏') === -1, '未收藏时显示收藏');
  assert.ok(rootEl.innerHTML.indexOf('is-off') >= 0, '无专辑时查看专辑置灰');
  clicks[0]({ target: { inside: true, classList: { contains: function () { return true; } }, getAttribute: function () { return '4'; }, closest: function (sel) { return sel === '[data-xa-pop]' ? this : null; } } });
  assert.ok(rootEl, '置灰项点击不关闭菜单');

  clicks[0]({ target: { closest: function () { return null; } } });
  assert.strictEqual(rootEl, null, '点空白处收起');
});

test('云听：pageOf / showTabbar / channelHead 第三来源页签（云听开关联动）', function () {
  const UI = load();
  const U = UI._internals;
  assert.strictEqual(U.pageOf(['yting']), 'yhome');
  assert.strictEqual(U.pageOf(['yting', 'cat']), 'ycat');
  assert.strictEqual(U.pageOf(['yting', 'cat', '1625337162234990592']), 'ycat');
  assert.strictEqual(U.pageOf(['yting', 'series', '1999440972735467520']), 'yseries');
  assert.strictEqual(U.pageOf(['yting', 'album', '16256411037870']), 'yalbum');
  assert.strictEqual(U.pageOf(['yting', 'search']), 'ysearch');
  const f = U.showTabbarFromHash;
  assert.strictEqual(f('#/audiobook/online/yting'), true);
  assert.strictEqual(f('#/audiobook/online/yting/cat'), true);
  assert.strictEqual(f('#/audiobook/online/yting/cat/123'), true);
  assert.strictEqual(f('#/audiobook/online/yting/series/1'), false);
  assert.strictEqual(f('#/audiobook/online/yting/album/1'), false);
  assert.strictEqual(f('#/audiobook/online/yting/search'), false);

  /* 开关关闭（默认）：不渲染云听按钮；yting 页面才渲染且提示已关闭 */
  const off = UI.channelHead('yting');
  assert.ok(off.indexOf('data-xa="lv1" data-to="yting"') >= 0, '云听页自身保留按钮');
  assert.ok(off.indexOf('云听内容已关闭') >= 0);
  assert.ok(off.indexOf('data-xa="yt-tab" data-to=""') >= 0);
  assert.ok(off.indexOf('data-xa="yt-tab" data-to="cat"') >= 0);
  assert.ok(off.indexOf('data-xa="tab"') === -1, '云听页签不与喜马拉雅页签混用');
  assert.ok(off.indexOf('>精选<') >= 0 && off.indexOf('>分类<') >= 0);
  assert.ok(off.indexOf('>排行<') === -1 && off.indexOf('>我的<') === -1);
  assert.ok(off.indexOf('xa-ava') === -1 && off.indexOf('xa-logo') === -1, '云听页右上角无头像无 logo');
  const onOff = UI.channelHead('online');
  assert.ok(onOff.indexOf('data-to="yting"') === -1, '未开启且非云听页不显示云听页签');

  /* 开启后：喜马拉雅 / 云听 / 本地有声书 三个来源并列，顺序固定，提示免费来源 */
  U.S.ytEnabled = true;
  U.S.ytStatusLoaded = true;
  const on = UI.channelHead('yting');
  assert.ok(on.indexOf('免费内容 · 来自云听') >= 0);
  const iX = on.indexOf('data-to="online"');
  const iY = on.indexOf('data-to="yting"');
  const iL = on.indexOf('data-to="local"');
  assert.ok(iX > 0 && iY > iX && iL > iY, '顺序：喜马拉雅 → 云听 → 本地有声书');
  assert.ok(on.indexOf('class="on" data-xa="lv1" data-to="yting"') >= 0, '当前来源高亮');
  assert.ok(on.indexOf('class="on" data-xa="yt-tab" data-to=""') >= 0, '云听首页「精选」页签高亮（含下划线）');
  const online = UI.channelHead('online');
  assert.ok(online.indexOf('data-to="yting"') >= 0, '开启后喜马拉雅页也显示云听来源');
  const local = UI.channelHead('local');
  assert.ok(local.indexOf('data-to="yting"') >= 0, '开启后本地有声书页也显示云听来源');
  assert.strictEqual(local.indexOf('data-xa="yt-tab"'), -1);
});

test('云听：ytTrackBlocked / ytContinueItems / ytLoadedSectionHtml / 首页与禁用态渲染', function () {
  const UI = load({
    recent: [
      { trackId: '1516832', albumId: '16256411037870', source: 'yting', title: '韩信', artist: '易中天', album: '汉代', cover: 'https://ytmedia.radio.cn/c.png', duration: 2447, at: 200 },
      { trackId: '100', albumId: '9', source: 'xmly', title: '喜马', at: 300 },
      { trackId: '1516833', albumId: '16256411037870', source: 'yting', title: '付费集', at: 100 }
    ],
    progress: {
      'yting:1516832': { p: 1200, d: 2447, done: false, t: 1 },
      'yting:1516833': { p: 10, d: 100, done: true, t: 1 }
    }
  });
  const U = UI._internals;
  assert.strictEqual(U.ytTrackBlocked({ source: 'yting', isPaid: true }), true);
  assert.strictEqual(U.ytTrackBlocked({ source: 'yting', free: false }), true);
  assert.strictEqual(U.ytTrackBlocked({ source: 'yting', isPaid: false, free: true }), false);
  assert.strictEqual(U.ytTrackBlocked({ source: 'xmly', isPaid: true }), false);
  assert.strictEqual(U.ytTrackBlocked(null), false);

  const cont = U.ytContinueItems();
  assert.strictEqual(cont.length, 2, '只保留 yting 来源的最近记录');
  assert.strictEqual(cont[0].trackId, '1516832');
  assert.strictEqual(cont[0].source, 'yting');
  assert.strictEqual(cont[0].position, 1200);
  assert.strictEqual(cont[0].duration, 2447);
  assert.strictEqual(cont[0].done, false);
  assert.strictEqual(cont[1].done, true);

  /* 默认未加载开关：首页显示加载态 */
  const loading = U.viewYtHome();
  assert.ok(loading.indexOf('data-xa="lv1" data-to="yting"') >= 0);
  assert.ok(loading.indexOf('正在检查云听来源') >= 0);
  /* 已加载且关闭：禁用态 + 两个出口 */
  U.S.ytStatusLoaded = true; U.S.ytEnabled = false;
  const disabled = U.viewYtHome();
  assert.ok(disabled.indexOf('云听内容已关闭') >= 0);
  assert.ok(disabled.indexOf('data-xa="lv1" data-to="local"') >= 0, '关闭态可直接去本地资源库');
  assert.ok(disabled.indexOf('data-xa="lv1" data-to="online"') >= 0, '关闭态可切回喜马拉雅');
  /* 已开启且加载失败：错误态 + 重试 */
  U.S.ytEnabled = true; U.S.ytFeatured = null; U.S.ytFeaturedErr = '网络异常'; U.S.ytFeaturedLoading = false;
  const err = U.viewYtHome();
  assert.ok(err.indexOf('data-xa="yt-retry-home"') >= 0);
  assert.ok(err.indexOf('网络异常') >= 0);
  /* 已开启且有数据：继续收听 + 精选网格 + 来源声明 */
  U.S.ytFeatured = [{ id: '16256411037870', title: '易中天讲汉代风云人物', artist: '易中天', total: 12, free: true }, { id: '2', title: '付费书', isPaid: true }];
  U.S.ytFeaturedErr = '';
  const home = U.viewYtHome();
  assert.ok(home.indexOf('继续收听') >= 0);
  assert.ok(home.indexOf('data-xa="yt-play-history" data-tid="1516832"') >= 0);
  assert.ok(home.indexOf('精选专辑') >= 0);
  assert.ok(home.indexOf('data-xa="yt-album" data-id="16256411037870"') >= 0);
  assert.ok(home.indexOf('data-xa="yt-featured-refresh"') >= 0);
  assert.ok(home.indexOf('yt-src') >= 0 && home.indexOf('data-xa="yt-official"') >= 0);

  /* 搜索页：按已加载精选名筛选 + 打开 ID；空/无结果提示 */
  U.S.ytQ = '易中天';
  const filtered = U.ytLoadedSectionHtml();
  assert.ok(filtered.indexOf('data-id="16256411037870"') >= 0);
  assert.ok(filtered.indexOf('data-id="2"') === -1);
  assert.ok(filtered.indexOf('共 1 部') >= 0);
  U.S.ytQ = '没有这个';
  const none = U.ytLoadedSectionHtml();
  assert.ok(none.indexOf('没有匹配的云听专辑') >= 0);
  U.S.ytQ = '';
  const search = U.viewYtSearch([]);
  assert.ok(search.indexOf('data-xa-form="ytsearch"') >= 0);
  assert.ok(search.indexOf('data-xa-yt-input') >= 0);
  assert.ok(search.indexOf('data-xa-yt-idin') >= 0);
  assert.ok(search.indexOf('data-xa="yt-resolve"') >= 0);
  assert.ok(search.indexOf('云听暂不支持全站搜索') >= 0);
  assert.ok(search.indexOf('data-xa="yt-back"') >= 0);
});

test('云听：分类/合集视图渲染（频道胶囊、模块、子分类与加载更多）与 CSS 类存在', function () {
  const UI = load();
  const U = UI._internals;
  U.S.ytStatusLoaded = true; U.S.ytEnabled = true;
  U.S.ytChannels = [{ id: '1625337162234990592', title: '历史' }, { id: '2', title: '听书' }];
  U.S.ytChanId = '1625337162234990592';
  U.S.ytLayout = {
    menuId: '1625337162234990592', pageNo: 0, total: 10, hasMore: true, loading: false, err: '', more: false,
    modules: [
      { id: 'm1', title: '历史功能圈', styleCode: 'func_circle', kind: 'circles', items: [{ kind: 'series', id: '1999440972735467520', title: '先秦', sub: '请点击收听', image: 'https://ytmedia.radio.cn/a.png' }] },
      { id: 'm2', title: '历史热播', styleCode: 'Nr3c', kind: 'grid', items: [{ kind: 'album', id: '16256411037870', title: '专辑一', sub: '', image: '', total: 12, playCount: 99 }] },
      { id: 'm3', title: '上新', styleCode: 'Horse-Race-Lamp', kind: 'row1', items: [{ kind: 'single', id: '1516832', albumId: '16256411037870', title: '单集一', duration: 100, playCount: 5, image: '' }] },
      { id: 'm4', title: '百家讲坛', styleCode: '2rNc', kind: 'row2', items: [{ kind: 'album', id: '77', title: '专辑二', sub: '' }] }
    ]
  };
  const cat = U.viewYtCat(['yting', 'cat']);
  assert.ok(cat.indexOf('data-xa="yt-chan" data-id="1625337162234990592"') >= 0);
  assert.ok(cat.indexOf('class="yt-chan on"') >= 0);
  assert.ok(cat.indexOf('历史频道') >= 0);
  assert.ok(cat.indexOf('data-xa="yt-series" data-id="1999440972735467520"') >= 0);
  assert.ok(cat.indexOf('data-xa="yt-album" data-id="16256411037870"') >= 0);
  assert.ok(cat.indexOf('data-xa="yt-single" data-id="1516832"') >= 0);
  assert.ok(cat.indexOf('data-xa="yt-layout-more"') >= 0);

  /* 合集页：hero / 子分类 chips / 专辑网格 / 加载更多 / 空子分类只显示全部 */
  U.S.ytSeries = U.ytSeriesState('1999440972735467520', '');
  const st = U.S.ytSeries;
  st.info = { id: '1999440972735467520', title: '先秦诸子', intro: '简介', cover: 'https://ytmedia.radio.cn/c.png', coverBack: 'https://ytmedia.radio.cn/b.png', listenCount: 12345, finished: true };
  st.subjects = [{ id: '11', name: '孔子' }, { id: '12', name: '孟子' }];
  st.items = [{ id: '16256411037870', title: '专辑一', intro: '简介', cover: '', total: 12, playCount: 99 }];
  st.total = 20; st.hasMore = true;
  const ser = U.viewYtSeries(['yting', 'series', '1999440972735467520']);
  assert.ok(ser.indexOf('yt-series-hero') >= 0);
  assert.ok(ser.indexOf('先秦诸子') >= 0);
  assert.ok(ser.indexOf('data-xa="yt-subject" data-id=""') >= 0);
  assert.ok(ser.indexOf('data-xa="yt-subject" data-id="11"') >= 0);
  assert.ok(ser.indexOf('data-xa="yt-album" data-id="16256411037870"') >= 0);
  assert.ok(ser.indexOf('data-xa="yt-series-more"') >= 0);
  assert.ok(ser.indexOf('data-xa="open-search"') >= 0);

  /* CSS：云听差异类样式与付费置灰存在 */
  const CSS = fs.readFileSync(path.join(ROOT, 'css/xmly.css'), 'utf8');
  ['.yt-src{', '.yt-tip{', '.xa-ch.is-paid{', '.yt-note{', '.yt-idrow{', '.yt-idin input{', '.yt-idbtn{',
    '.yt-chans{', '.yt-chan.on{', '.yt-circles{', '.yt-circle-cov{', '.yt-modgrid{', '.yt-hentry{',
    '.yt-hrow{', '.yt-hrowgrid{', '.yt-series-hero{', '.yt-series-n{', '.yt-subs{', '.yt-albgrid{', '.yt-alb-cov{',
    'html.fm-light .yt-series-n{'].forEach(function (sel) {
    assert.ok(CSS.indexOf(sel) >= 0, '缺少样式 ' + sel);
  });
});

test('有声书来源关闭态：喜马拉雅关闭整页提示、隐藏来源页签；云听关闭提示不改文案结构', async function () {
  const UI = load();
  const U = UI._internals;
  /* 只有云听开启、喜马拉雅关闭：在线打开各类子页都给关闭态提示，来源页签不显示喜马拉雅 */
  U.S.status = { enabled: false, loggedIn: false };
  U.S.ytStatusLoaded = true; U.S.ytEnabled = true;
  for (const html of [U.viewHome(), U.viewCat(['cat', '9']), U.viewRank(['rank']), U.viewSearch(['search']), U.viewMe(['me'])]) {
    assert.ok(html.indexOf('喜马拉雅内容已关闭') >= 0);
    assert.ok(html.indexOf('数据-xa="tab"') === -1);
    assert.ok(html.indexOf('data-xa="lv1" data-to="local"') >= 0, '关闭态可直接去本地资源库');
    assert.ok(html.indexOf('data-xa="lv1" data-to="yting"') >= 0, '云听开着时可切去云听');
    assert.ok(html.indexOf('data-xa="retry-status"') >= 0, '有重新检查入口');
  }
  const head = UI.channelHead('online');
  assert.ok(head.indexOf('喜马拉雅内容已关闭') >= 0, '头部说明显示已关闭');
  assert.ok(head.indexOf('data-xa="lv1" data-to="yting"') >= 0, '云听来源仍显示');
  assert.ok(head.indexOf('data-xa="lv1" data-to="local"') >= 0);
  const local = UI.channelHead('local');
  assert.ok(local.indexOf('data-to="online"') === -1, '本地页不再显示已关闭的喜马拉雅来源');
  assert.ok(local.indexOf('data-to="yting"') >= 0, '云听开着仍显示');

  /* 两个来源都关闭：只留本地出口，不显示继续用云听 */
  U.S.ytEnabled = false;
  const both = U.viewHome();
  assert.ok(both.indexOf('喜马拉雅内容已关闭') >= 0);
  assert.ok(both.indexOf('data-xa="lv1" data-to="yting"') === -1, '云听也关时不显示云听出口');
  assert.ok(both.indexOf('data-xa="lv1" data-to="local"') >= 0);
  const ytOff = U.viewYtHome();
  assert.ok(ytOff.indexOf('云听内容已关闭') >= 0);
  assert.ok(ytOff.indexOf('data-xa="lv1" data-to="online"') === -1, '云听关闭态不显示喜马拉雅出口（已关闭）');
  assert.ok(ytOff.indexOf('data-xa="lv1" data-to="local"') >= 0);

  /* 云听关闭、喜马拉雅开着：云听关闭态仍给喜马拉雅出口 */
  U.S.status = { enabled: true, loggedIn: false };
  U.S.ytStatusLoaded = true; U.S.ytEnabled = false;
  const ytOff2 = U.viewYtHome();
  assert.ok(ytOff2.indexOf('云听内容已关闭') >= 0);
  assert.ok(ytOff2.indexOf('data-xa="lv1" data-to="online"') >= 0, '喜马拉雅开着时给出口');
  const home = U.viewHome();
  assert.ok(home.indexOf('喜马拉雅内容已关闭') === -1, '喜马拉雅开着不显示关闭态');

  /* 专辑 / 主播页同样受开关约束 */
  U.S.status = { enabled: false, loggedIn: false };
  U.S.album = { id: '9', title: '专辑', anchor: null }; U.S.albumYt = false;
  const alb = U.viewAlbum(['album', '9'], '9');
  assert.ok(alb.indexOf('喜马拉雅内容已关闭') >= 0);
  const anc = U.viewAnchor('6364041');
  assert.ok(anc.indexOf('喜马拉雅内容已关闭') >= 0);

  /* xmlyOff / refreshSourceStatus：保存后清缓存并重读两个来源 */
  assert.strictEqual(U.xmlyOff(), true);
  const seen = [];
  const UI2 = load({
    ui: { renderMain: function () { seen.push('repaint'); } },
    xmly: {
      status: function () { return Promise.resolve({ enabled: true, loggedIn: false }); },
      ytingStatus: function () { return Promise.resolve({ enabled: false, source: 'yting' }); }
    }
  });
  const U2 = UI2._internals;
  U2.S.status = { enabled: false, loggedIn: false };
  U2.S.ytStatusLoaded = true; U2.S.ytEnabled = true; U2.S.home = { sections: [] };
  const res = await U2.refreshSourceStatus();
  assert.strictEqual(res.xmly, true);
  assert.strictEqual(res.yting, false);
  assert.strictEqual(U2.S.home, null, '清掉在线数据缓存');
  assert.strictEqual(U2.S.status.enabled, true);
  assert.strictEqual(U2.S.ytEnabled, false);
  assert.ok(seen.indexOf('repaint') >= 0, '刷新当前页');
});
