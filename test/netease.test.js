/* 网易云在线接口层（tools/netease.js）单测：eapi 加密格式、Cookie 工具、数据归一化、
   二维码状态机与 803 落库、直链回落与空直链提示、搜索封面补全。全部 mock fetch，不打真实网络。
   跑法：node --test test/netease.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');

const N = require('../tools/netease');

function memStore(init) {
  const data = Object.assign({}, init || {});
  return {
    data: data,
    get(k, d) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : d; },
    set(k, v) { data[k] = v; }
  };
}

function res(json, setCookies) {
  return {
    ok: true,
    status: 200,
    headers: {
      getSetCookie() { return setCookies || []; },
      get() { return null; }
    },
    async text() { return JSON.stringify(json); }
  };
}

test('eapiEncrypt：十六进制大写密文，/eapi 与 /api 路径等价，载荷不同密文不同', () => {
  const a = N._internals.eapiEncrypt('/eapi/search/get', { s: 'a', limit: 1 });
  const b = N._internals.eapiEncrypt('/api/search/get', { s: 'a', limit: 1 });
  const c = N._internals.eapiEncrypt('/eapi/search/get', { s: 'b', limit: 1 });
  assert.match(a, /^[0-9A-F]+$/);
  assert.equal(a.length % 32, 0);
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('weapiEncrypt：双层 AES 可还原原文，encSecKey 为 256 位十六进制', () => {
  const crypto = require('node:crypto');
  const out = N._internals.weapiEncrypt({ s: '歌', limit: 1 }, 'abcdefghijklmnop');
  assert.match(out.encSecKey, /^[0-9a-f]{256}$/);
  const iv = Buffer.from('0102030405060708');
  function dec(b64, key) {
    const d = crypto.createDecipheriv('aes-128-cbc', key, iv);
    return Buffer.concat([d.update(Buffer.from(b64, 'base64')), d.final()]).toString('utf8');
  }
  const inner = dec(out.params, Buffer.from('abcdefghijklmnop', 'utf8'));
  assert.equal(dec(inner, Buffer.from('0CoJUm6Qyw8W8jud')), '{"s":"歌","limit":1}');
});

test('Cookie：解析、默认匿名值、补 os/appver、透传 MUSIC_U', () => {
  const map = N._internals.parseCookieHeader('MUSIC_U=abc%3D; Path=/; __csrf=xyz');
  assert.equal(map.MUSIC_U, 'abc%3D');
  assert.equal(map.__csrf, 'xyz');
  assert.equal(map.Path, undefined);
  const header = N._internals.cookieHeaderFromAuth({ cookies: { MUSIC_U: 'u123' } });
  assert.match(header, /MUSIC_U=u123/);
  assert.match(header, /os=pc/);
  assert.match(header, /appver=8\.10\.35/);
  const str = N._internals.parseSetCookies({
    getSetCookie() { return ['MUSIC_U=xyz; Max-Age=1; Path=/', 'NMTID=n1; Path=/']; }
  });
  assert.equal(str.MUSIC_U, 'xyz');
  assert.equal(str.NMTID, 'n1');
});

test('归一化：搜索/详情/歌单曲目字段统一、直链升 https', () => {
  const s = N._internals.normalizeSong({ id: 1, name: 'A', artists: [{ name: 'X' }], album: { name: 'Al' }, duration: 1000, fee: 8 }, {
    id: 1, name: 'A', ar: [{ name: 'X' }], al: { name: 'Al', picUrl: 'http://p1.music.126.net/x.jpg' }, dt: 2000
  });
  assert.equal(s.id, '1');
  assert.deepEqual(s.artist, ['X']);
  assert.equal(s.album, 'Al');
  assert.equal(s.pic, 'https://p1.music.126.net/x.jpg');
  assert.equal(s.duration, 2000);
  const t = N._internals.normalizeTrack({ id: 2, name: 'B', ar: [{ name: 'Y' }], al: { name: 'Al2', picUrl: 'http://p2/x.jpg' }, dt: 3000 });
  assert.equal(t.pic, 'https://p2/x.jpg');
  assert.deepEqual(t.artist, ['Y']);
});

test('qrCreate / qrCheck：801 → 803 合并 Set-Cookie 并保存账号资料', async () => {
  N._internals.clearCaches();
  const store = memStore();
  let call = 0;
  const fetchImpl = async function (url, init) {
    call++;
    if (call === 1) return res({ code: 200, unikey: 'key-1' });
    if (call === 2) return res({ code: 801, message: '等待扫码' });
    if (call === 3) return res({ code: 803, message: '登录成功' }, ['MUSIC_U=token-1; Path=/', '__csrf=c1; Path=/']);
    if (call === 4) return res({ code: 200, account: { id: 9, vipType: 11 }, profile: { nickname: '管理员云', avatarUrl: 'http://p/a.jpg', userId: 9 } });
    return res({ code: 500 });
  };
  const qr = await N.qrCreate(store, { fetchImpl: fetchImpl, now: () => 1000 });
  assert.equal(qr.key, 'key-1');
  assert.match(qr.url, /codekey=key-1/);
  assert.match(qr.svg, /^<svg/);
  const r1 = await N.qrCheck(store, 'key-1', { fetchImpl: fetchImpl, now: () => 2000 });
  assert.equal(r1.code, 801);
  assert.equal(r1.loggedIn, false);
  /* 二维码 key 只能由本进程生成过的 pending 表查验 */
  const bad = await N.qrCheck(store, 'unknown-key', { fetchImpl: fetchImpl, now: () => 2000 });
  assert.equal(bad.code, 800);

  const r2 = await N.qrCheck(store, 'key-1', { fetchImpl: fetchImpl, now: () => 3000 });
  assert.equal(r2.code, 803);
  assert.equal(r2.loggedIn, true);
  assert.equal(r2.nickname, '管理员云');
  assert.equal(r2.avatar, 'https://p/a.jpg');
  assert.equal(r2.vipType, 11);
  const saved = JSON.parse(store.data[N.KEY_AUTH]);
  assert.equal(saved.cookies.MUSIC_U, 'token-1');
  assert.equal(saved.cookies.__csrf, 'c1');
  assert.equal(saved.nickname, '管理员云');
  assert.equal(saved.avatar, 'https://p/a.jpg');
});

test('qrCheck：800 清除 pending，过期也返回 800', async () => {
  N._internals.clearCaches();
  const store = memStore();
  let call = 0;
  const fetchImpl = async function () {
    call++;
    if (call === 1) return res({ code: 200, unikey: 'key-exp' });
    if (call === 3) return res({ code: 200, unikey: 'key-exp-2' });
    return res({ code: 800, message: '二维码已过期' });
  };
  const qr = await N.qrCreate(store, { fetchImpl: fetchImpl, now: () => 0 });
  const r1 = await N.qrCheck(store, qr.key, { fetchImpl: fetchImpl, now: () => 1000 });
  assert.equal(r1.code, 800);
  const r2 = await N.qrCheck(store, qr.key, { fetchImpl: fetchImpl, now: () => 2000 });
  assert.equal(r2.code, 800);
  const qr2 = await N.qrCreate(store, { fetchImpl: fetchImpl, now: () => 0 });
  const r3 = await N.qrCheck(store, qr2.key, { fetchImpl: fetchImpl, now: () => 10 * 60 * 1000 });
  assert.equal(r3.code, 800);
});

test('search：搜索 + v3 详情补封面，总数取 songCount', async () => {
  N._internals.clearCaches();
  const store = memStore();
  let n = 0;
  const fetchImpl = async function () {
    n++;
    if (n === 1) return res({ code: 200, result: { songCount: 99, songs: [{ id: 11, name: '歌', artists: [{ name: '甲' }], album: { name: '专' }, duration: 1000, fee: 8 }] } });
    return res({ code: 200, songs: [{ id: 11, name: '歌', ar: [{ name: '甲' }], al: { name: '专', picUrl: 'http://p/x.jpg' }, dt: 1500 }] });
  };
  const r = await N.search(store, '歌', 1, 20, { fetchImpl: fetchImpl, skipCache: true });
  assert.equal(r.total, 99);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].pic, 'https://p/x.jpg');
  assert.equal(r.items[0].duration, 1500);
  assert.equal(n, 2);
});

test('status：无 MUSIC_U 为未登录；有凭证时读账号', async () => {
  N._internals.clearCaches();
  const empty = memStore();
  assert.equal((await N.status(empty)).loggedIn, false);
  const store = memStore({ [N.KEY_AUTH]: JSON.stringify({ cookies: { MUSIC_U: 'u1' }, nickname: '', avatar: '', updatedAt: 1 }) });
  const fetchImpl = async function () {
    return res({ code: 200, account: { id: 1, vipType: 0 }, profile: { nickname: '小星', avatarUrl: 'http://p/a.png', userId: 1 } });
  };
  const st = await N.status(store, { fetchImpl: fetchImpl, skipCache: true });
  assert.equal(st.loggedIn, true);
  assert.equal(st.nickname, '小星');
  assert.equal(st.avatar, 'https://p/a.png');
});

test('status：账号资料只有 avatar 字段时也能取到头像', async () => {
  N._internals.clearCaches();
  const store = memStore({ [N.KEY_AUTH]: JSON.stringify({ cookies: { MUSIC_U: 'u1' }, nickname: '', avatar: '', updatedAt: 1 }) });
  const fetchImpl = async function () {
    return res({ code: 200, account: { id: 1, vipType: 0, avatar: 'http://p/a.png' }, profile: { nickname: '小星', userId: 1 } });
  };
  const st = await N.status(store, { fetchImpl: fetchImpl, skipCache: true });
  assert.equal(st.avatar, 'https://p/a.png');
  const store2 = memStore({ [N.KEY_AUTH]: JSON.stringify({ cookies: { MUSIC_U: 'u1' }, nickname: '', avatar: '', updatedAt: 1 }) });
  const fetchImpl2 = async function () {
    return res({ code: 200, account: { id: 1, vipType: 0 }, profile: { nickname: '小星', avatar: 'http://p/b.png', userId: 1 } });
  };
  const st2 = await N.status(store2, { fetchImpl: fetchImpl2, skipCache: true });
  assert.equal(st2.avatar, 'https://p/b.png');
});

test('status：刚登录宽限期内上游返回空资料不清 Cookie，过期后仍为空才按失效处理', async () => {
  N._internals.clearCaches();
  const at = 60 * 1000 * 10;
  const store = memStore({
    [N.KEY_AUTH]: JSON.stringify({ cookies: { MUSIC_U: 'u1' }, nickname: '刚登录', avatar: 'https://p/a.jpg', vipType: 11, updatedAt: at })
  });
  const fetchImpl = async function () { return res({ code: 200, account: null, profile: null }); };
  const st = await N.status(store, { fetchImpl: fetchImpl, skipCache: true, now: () => at + 10 * 1000 });
  assert.equal(st.loggedIn, true);
  assert.equal(st.stale, true);
  assert.equal(st.avatar, 'https://p/a.jpg');
  assert.equal(JSON.parse(store.data[N.KEY_AUTH]).cookies.MUSIC_U, 'u1');
  const st2 = await N.status(store, { fetchImpl: fetchImpl, skipCache: true, now: () => at + 61 * 1000 });
  assert.equal(st2.loggedIn, false);
  assert.equal(st2.expired, true);
  assert.deepEqual(JSON.parse(store.data[N.KEY_AUTH]).cookies, {});
});

test('fetchAccount：weapi 失败/缺头像时回落 eapi 补齐，weapi 正常时不走 eapi', async () => {
  N._internals.clearCaches();
  const urls = [];
  const store = memStore({ [N.KEY_AUTH]: JSON.stringify({ cookies: { MUSIC_U: 'u1' }, nickname: '', avatar: '', updatedAt: 1 }) });
  const fetchImpl = async function (url) {
    urls.push(String(url));
    if (url.indexOf('/weapi/') >= 0) return res({ code: 200, account: { id: 1, vipType: 11 }, profile: { nickname: '小星', avatarUrl: 'http://p/w.png', userId: 1 } });
    return res({ code: 200, account: { id: 1, vipType: 11 }, profile: { nickname: '小星', avatarUrl: 'http://p/e.png', userId: 1 } });
  };
  const st = await N.status(store, { fetchImpl: fetchImpl, skipCache: true });
  assert.equal(st.avatar, 'https://p/w.png');
  assert.equal(st.vipType, 11);
  assert.equal(urls.length, 1);
  assert.ok(urls[0].indexOf('/weapi/w/nuser/account/get') >= 0);

  urls.length = 0;
  const store2 = memStore({ [N.KEY_AUTH]: JSON.stringify({ cookies: { MUSIC_U: 'u1' }, nickname: '', avatar: '', updatedAt: 1 }) });
  const fetchImpl2 = async function (url) {
    urls.push(String(url));
    if (url.indexOf('/weapi/') >= 0) return res({ code: -460, message: 'Cheating' });
    return res({ code: 200, account: { id: 1, vipType: 0 }, profile: { nickname: '小星', avatarUrl: 'http://p/e.png', userId: 1 } });
  };
  const st2 = await N.status(store2, { fetchImpl: fetchImpl2, skipCache: true });
  assert.equal(st2.loggedIn, true);
  assert.equal(st2.nickname, '小星');
  assert.equal(st2.avatar, 'https://p/e.png');
  assert.equal(urls.length, 2);
  assert.ok(urls[1].indexOf('/eapi/w/nuser/account/get') >= 0);
});

test('status：账号失效（301）清空共享 Cookie', async () => {
  N._internals.clearCaches();
  const store = memStore({ [N.KEY_AUTH]: JSON.stringify({ cookies: { MUSIC_U: 'u1' }, nickname: '旧', avatar: '', updatedAt: 1 }) });
  const fetchImpl = async function () { return res({ code: 301, account: null, profile: null }); };
  const st = await N.status(store, { fetchImpl: fetchImpl, skipCache: true });
  assert.equal(st.loggedIn, false);
  assert.equal(st.expired, true);
  const saved = JSON.parse(store.data[N.KEY_AUTH]);
  assert.deepEqual(saved.cookies, {});
});

test('songUrl：空 url 回落标准音质；全程空给出未登录/会员提示', async () => {
  N._internals.clearCaches();
  const store = memStore();
  const seen = [];
  const fetchImpl = async function (url, init) {
    seen.push(String(init && init.body || ''));
    if (seen.length === 1) return res({ code: 200, data: [{ id: 1, url: '', level: 'exhigh' }] });
    if (seen.length === 2) return res({ code: 200, data: [{ id: 1, url: 'http://m7/x.mp3', br: 128000, level: 'standard' }] });
    return res({ code: 200, data: [{ id: 2, url: '', level: 'standard' }] });
  };
  const u = await N.songUrl(store, 1, 'exhigh', { fetchImpl: fetchImpl });
  assert.equal(u.url, 'https://m7/x.mp3');
  assert.equal(u.level, 'standard');
  assert.equal(u.trial, false);
  const v = await N.songUrl(store, 2, 'exhigh', { fetchImpl: fetchImpl });
  assert.equal(v.url, '');
  assert.match(v.message, /登录网易云/);
});

test('songUrl：试听曲标记 trial，非法参数报错', async () => {
  N._internals.clearCaches();
  const store = memStore();
  const fetchImpl = async function () {
    return res({ code: 200, data: [{ id: 3, url: 'http://m8/t.m4a', br: 256000, level: 'exhigh', freeTrialInfo: { start: 0, end: 30 } }] });
  };
  const r = await N.songUrl(store, 3, 'exhigh', { fetchImpl: fetchImpl });
  assert.equal(r.url, 'https://m8/t.m4a');
  assert.equal(r.trial, true);
  await assert.rejects(N.songUrl(store, 'abc', 'exhigh'), function (e) { assert.equal(e.status, 400); return true; });
  await assert.rejects(N.search(store, '   '), function (e) { assert.equal(e.status, 400); return true; });
});

test('parseSetCookies：没有 getSetCookie 的老运行时按逗号拆多条 Set-Cookie', () => {
  const got = N._internals.parseSetCookies({
    get: function () {
      return 'MUSIC_U=u1; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Path=/, __csrf=c1; Path=/';
    }
  });
  assert.equal(got.MUSIC_U, 'u1');
  assert.equal(got.__csrf, 'c1');
});

test('status：上游临时错误码保留登录态并返回 stale，不清共享 Cookie', async () => {
  N._internals.clearCaches();
  const store = memStore({
    [N.KEY_AUTH]: JSON.stringify({ cookies: { MUSIC_U: 'u1' }, nickname: '旧昵称', avatar: '', vipType: 1, updatedAt: 5 })
  });
  const fetchImpl = async function () { return res({ code: -460, message: 'Cheating' }); };
  const st = await N.status(store, { fetchImpl: fetchImpl, skipCache: true });
  assert.equal(st.loggedIn, true);
  assert.equal(st.stale, true);
  assert.equal(st.nickname, '旧昵称');
  const saved = JSON.parse(store.data[N.KEY_AUTH]);
  assert.equal(saved.cookies.MUSIC_U, 'u1');
});

test('qrCheck：803 没返回 MUSIC_U 时报错且不写登录态', async () => {
  N._internals.clearCaches();
  const store = memStore();
  let n = 0;
  const fetchImpl = async function () {
    n++;
    if (n === 1) return res({ code: 200, unikey: 'k-no-token' });
    return res({ code: 803, message: '登录成功' }, ['NMTID=only-other; Path=/']);
  };
  const qr = await N.qrCreate(store, { fetchImpl: fetchImpl, now: () => 0 });
  await assert.rejects(N.qrCheck(store, qr.key, { fetchImpl: fetchImpl, now: () => 1000 }), /未返回登录凭证/);
  assert.equal(store.data[N.KEY_AUTH], undefined);
});

test('qrCheck：803 时账号资料拉取失败也返回 803，保存凭证供 status 重试', async () => {
  N._internals.clearCaches();
  const store = memStore();
  let n = 0;
  const fetchImpl = async function () {
    n++;
    if (n === 1) return res({ code: 200, unikey: 'k-acc-fail' });
    if (n === 2) return res({ code: 803, message: '登录成功' }, ['MUSIC_U=token-2; Path=/']);
    return res({ code: 500, message: 'upstream error' });
  };
  const qr = await N.qrCreate(store, { fetchImpl: fetchImpl, now: () => 0 });
  const r = await N.qrCheck(store, qr.key, { fetchImpl: fetchImpl, now: () => 1000 });
  assert.equal(r.code, 803);
  assert.equal(r.loggedIn, true);
  assert.equal(r.nickname, '');
  assert.equal(r.avatar, '');
  assert.equal(r.vipType, 0);
  const saved = JSON.parse(store.data[N.KEY_AUTH]);
  assert.equal(saved.cookies.MUSIC_U, 'token-2');
});

test('songUrl：某档音质返回错误码会回落下一档；登录态 301 重试仍失败时给中文失效提示', async () => {
  N._internals.clearCaches();
  const store = memStore({
    [N.KEY_AUTH]: JSON.stringify({ cookies: { MUSIC_U: 'u1' }, nickname: '', avatar: '', vipType: 0, updatedAt: 1 })
  });
  let n = 0;
  const fetchImpl = async function () {
    n++;
    if (n === 1) return res({ code: 403, message: 'level error' });
    if (n === 2) return res({ code: 200, data: [{ id: 7, url: 'https://m8/ok.mp3', br: 320000, level: 'exhigh' }] });
    return res({ code: 301, message: 'not login' });
  };
  const ok = await N.songUrl(store, 7, 'lossless', { fetchImpl: fetchImpl });
  assert.equal(ok.url, 'https://m8/ok.mp3');
  assert.equal(ok.level, 'exhigh');
  const bad = await N.songUrl(store, 8, 'exhigh', { fetchImpl: fetchImpl });
  assert.equal(bad.url, '');
  assert.match(bad.message, /登录已失效/);
});

test('home：部分失败不写缓存，下一次请求会重试失败的推荐位', async () => {
  N._internals.clearCaches();
  const store = memStore();
  let failHot = true;
  const fetchImpl = async function (url) {
    if (url.indexOf('/v1/discovery/new/songs') >= 0) {
      return res({ code: 200, data: [{ id: 1, name: '新歌', ar: [{ name: 'A' }], al: { name: 'AL', picUrl: 'http://p/n.jpg' }, dt: 1000, fee: 1 }] });
    }
    if (url.indexOf('/personalized/playlist') >= 0) {
      return res({ code: 200, result: [{ id: 9, name: '歌单', picUrl: 'http://p/pl.jpg', playCount: 12 }] });
    }
    if (url.indexOf('/v6/playlist/detail') >= 0) {
      if (failHot) throw new Error('network down');
      return res({ code: 200, playlist: { tracks: [{ id: 2, name: '热歌', ar: [{ name: 'B' }], al: { name: 'AL' }, dt: 1000 }] } });
    }
    if (url.indexOf('/artist/list') >= 0) {
      return res({ code: 200, artists: [{ id: 5, name: '歌手', picUrl: 'http://p/a.jpg', alias: ['X'] }] });
    }
    if (url.indexOf('/discovery/newAlbum') >= 0) {
      return res({ code: 200, albums: [{ id: 6, name: '新碟', picUrl: 'http://p/al.jpg', artist: { name: '歌手' } }] });
    }
    if (url.indexOf('/v3/discovery/recommend/songs') >= 0) {
      return res({ code: 200, data: { dailySongs: [{ id: 31, name: '日推', ar: [{ name: 'C' }], al: { name: 'AL3', picUrl: 'http://p/d.jpg' }, dt: 2000, fee: 1 }] } });
    }
    return res({ code: 500 });
  };
  const a = await N.home(store, { fetchImpl: fetchImpl });
  assert.ok(a.failed.indexOf('hotSongs') >= 0);
  assert.ok(a.failed.indexOf('charts') >= 0);
  failHot = false;
  const b = await N.home(store, { fetchImpl: fetchImpl });
  assert.equal(b.failed.length, 0);
  assert.equal(b.hotSongs.length, 1);
  assert.equal(b.charts.length, 3);
  assert.deepEqual(b.charts.map(function (c) { return c.key; }), ['hot', 'surge', 'fresh']);
  assert.equal(b.charts[0].tracks[0].id, '2');
  assert.equal(b.artists.length, 1);
  assert.equal(b.artists[0].pic, 'https://p/a.jpg');
  assert.equal(b.albums.length, 1);
  assert.equal(b.albums[0].artist, '歌手');
  assert.equal(b.newsong.length, 1);
  assert.equal(b.newsong[0].id, '1');
  assert.equal(b.newsong[0].name, '新歌');
  assert.deepEqual(b.newsong[0].artist, ['A']);
  assert.equal(b.newsong[0].pic, 'https://p/n.jpg');
  assert.equal(b.dailySongs.length, 1);
  assert.equal(b.dailySongs[0].id, '31');
  assert.deepEqual(b.dailySongs[0].artist, ['C']);
  assert.equal(b.dailySongs[0].pic, 'https://p/d.jpg');
});

test('home.newsong 与 newsongs 子页同源：首页取前 8 首、子页刷新后首页缓存失效、上游空列表不算失败', async () => {
  N._internals.clearCaches();
  const store = memStore();
  const t0 = Date.UTC(2026, 11, 27, 2, 0, 0);
  const now = function () { return t0; };
  let version = 0;
  let empty = false;
  const fetchImpl = async function (url) {
    if (url.indexOf('/v1/discovery/new/songs') >= 0) {
      if (empty) return res({ code: 200, data: [] });
      const arr = [];
      for (let i = 1; i <= 10; i++) {
        arr.push({ id: version * 100 + i, name: '新歌' + (version * 100 + i), ar: [{ name: 'A' }], al: { name: 'AL', picUrl: 'http://p/n.jpg' }, dt: 1000, fee: 0 });
      }
      return res({ code: 200, data: arr });
    }
    if (url.indexOf('/personalized/playlist') >= 0) return res({ code: 200, result: [{ id: 9, name: '歌单', picUrl: 'http://p/pl.jpg' }] });
    if (url.indexOf('/v6/playlist/detail') >= 0) return res({ code: 200, playlist: { tracks: [{ id: 2, name: '热歌', ar: [{ name: 'B' }], al: { name: 'AL' }, dt: 1000 }] } });
    if (url.indexOf('/artist/list') >= 0) return res({ code: 200, artists: [] });
    if (url.indexOf('/discovery/newAlbum') >= 0) return res({ code: 200, albums: [] });
    if (url.indexOf('/v3/discovery/recommend/songs') >= 0) return res({ code: 200, data: { dailySongs: [] } });
    return res({ code: 500 });
  };

  const a = await N.home(store, { fetchImpl: fetchImpl, now: now });
  assert.equal(a.newsong.length, 8, '首页只取前 8 首');
  assert.deepEqual(a.newsong.map(function (x) { return x.id; }), ['1', '2', '3', '4', '5', '6', '7', '8']);
  assert.ok(a.failed.indexOf('newsong') < 0);
  const sub = await N.newsongs(store, { fetchImpl: fetchImpl, now: now });
  assert.equal(sub.length, 10);
  assert.deepEqual(sub.slice(0, 8).map(function (x) { return x.id; }), a.newsong.map(function (x) { return x.id; }), '首页与子页前 8 首一致');

  /* 子页刷新得到新一批新歌：服务端首页缓存失效，下次 home() 重新聚合拿到新列表 */
  version = 1;
  await N.newsongs(store, { skipCache: true, fetchImpl: fetchImpl, now: now });
  const b = await N.home(store, { fetchImpl: fetchImpl, now: now });
  assert.deepEqual(b.newsong.map(function (x) { return x.id; }), ['101', '102', '103', '104', '105', '106', '107', '108']);

  /* 上游回空列表：首页保留空态（不算 failed），子页仍给出「暂时还没有歌曲」提示 */
  N._internals.clearCaches();
  empty = true;
  const c = await N.home(store, { fetchImpl: fetchImpl, now: now });
  assert.deepEqual(c.newsong, []);
  assert.ok(c.failed.indexOf('newsong') < 0, '空列表不应当作分区失败');
  await assert.rejects(function () {
    return N.newsongs(store, { skipCache: true, fetchImpl: fetchImpl, now: now });
  }, /稍后再试/);
});

test('simi / playlists：相似歌曲归一化并排除种子，更多歌单取前 N', async () => {
  N._internals.clearCaches();
  const store = memStore();
  const fetchImpl = async function (url) {
    if (url.indexOf('/v1/discovery/simiSong') >= 0) {
      return res({ code: 200, songs: [
        { id: 11, name: '种子', artists: [{ name: 'A' }], album: { name: 'AL' }, duration: 1000 },
        { id: 12, name: '相似', artists: [{ name: 'B' }, { name: 'C' }], album: { name: 'AL2', picUrl: 'http://p/c.jpg' }, duration: 2000 }
      ] });
    }
    if (url.indexOf('/personalized/playlist') >= 0) {
      return res({ code: 200, result: [{ id: 21, name: 'P', picUrl: 'http://p/p.jpg', playCount: 5 }] });
    }
    return res({ code: 500 });
  };
  const items = await N.simi(store, 11, 4, { fetchImpl: fetchImpl });
  assert.equal(items.length, 1);
  assert.equal(items[0].id, '12');
  assert.deepEqual(items[0].artist, ['B', 'C']);
  assert.equal(items[0].pic, 'https://p/c.jpg');
  await assert.rejects(function () { return N.simi(store, 'abc', 4, { fetchImpl: fetchImpl }); }, /id 不合法/);
  const pls = await N.playlists(store, 5, { fetchImpl: fetchImpl });
  assert.equal(pls.length, 1);
  assert.equal(pls[0].id, '21');
  assert.equal(pls[0].pic, 'https://p/p.jpg');
});

test('daily：每日推荐归一化、同一自然日走缓存、refresh 穿透、跨天重拉、未登录转提示', async () => {
  N._internals.clearCaches();
  const store = memStore();
  N._internals.writeAuth(store, { cookies: { MUSIC_U: 'token' }, updatedAt: 1 });
  const calls = [];
  const fetchImpl = async function (url) {
    calls.push(url);
    return res({ code: 200, data: { dailySongs: [
      { id: 11, name: '日推一', ar: [{ name: 'A' }, { name: 'B' }], al: { name: 'AL', picUrl: 'http://p/a.jpg' }, dt: 2100, fee: 1 },
      { id: '', name: '无效', ar: [], al: {}, dt: 0 }
    ] } });
  };
  const t0 = Date.UTC(2026, 11, 26, 2, 0, 0); /* 北京时间 10:00 */
  const a = await N.daily(store, { fetchImpl: fetchImpl, now: function () { return t0; } });
  assert.equal(calls.length, 1);
  assert.match(calls[0], /\/eapi\/v3\/discovery\/recommend\/songs$/);
  assert.equal(a.length, 1);
  assert.equal(a[0].id, '11');
  assert.deepEqual(a[0].artist, ['A', 'B']);
  assert.equal(a[0].album, 'AL');
  assert.equal(a[0].pic, 'https://p/a.jpg');
  assert.equal(a[0].duration, 2100);
  assert.equal(a[0].fee, 1);

  /* 同一自然日内命中缓存 */
  await N.daily(store, { fetchImpl: fetchImpl, now: function () { return t0 + 3600 * 1000; } });
  assert.equal(calls.length, 1);
  /* 刷新穿透缓存 */
  await N.daily(store, { fetchImpl: fetchImpl, now: function () { return t0 + 3600 * 1000; }, skipCache: true });
  assert.equal(calls.length, 2);
  /* 跨天重新拉取 */
  await N.daily(store, { fetchImpl: fetchImpl, now: function () { return t0 + 24 * 3600 * 1000; } });
  assert.equal(calls.length, 3);

  /* 有登录 Cookie 但上游判定失效（301）：仍转成带 403 的中文登录提示（不能回 401，前端会当成星海 FM 会话失效跳登录页） */
  const loginFetch = async function () { return res({ code: 301, msg: '需要登录' }); };
  await assert.rejects(function () {
    return N.daily(store, { fetchImpl: loginFetch, now: function () { return t0 + 48 * 3600 * 1000; } });
  }, function (e) { return e && e.status === 403 && /登录/.test(e.message); });
  const emptyFetch = async function () { return res({ code: 200, data: { dailySongs: [] } }); };
  await assert.rejects(function () {
    return N.daily(store, { fetchImpl: emptyFetch, now: function () { return t0 + 72 * 3600 * 1000; } });
  }, /稍后再试/);
  /* 本地就没有登录 Cookie：直接提示登录，不打上游 */
  const bare = memStore();
  let bareCalls = 0;
  const bareFetch = async function () { bareCalls++; return res({ code: 200, data: { dailySongs: [] } }); };
  await assert.rejects(function () {
    return N.daily(bare, { fetchImpl: bareFetch, now: function () { return t0 + 96 * 3600 * 1000; } });
  }, function (e) { return e && e.status === 403 && /登录/.test(e.message); });
  assert.equal(bareCalls, 0, '未登录不应请求上游');
});

test('newsongs：新歌速递归一化、limit 截断、5 分钟缓存、refresh 穿透与错误提示', async () => {
  N._internals.clearCaches();
  const store = memStore();
  const calls = [];
  const t0 = Date.UTC(2026, 11, 27, 2, 0, 0);
  const fetchImpl = async function (url) {
    calls.push(url);
    return res({ code: 200, data: [
      { id: 21, name: '新歌一', artists: [{ name: '甲' }], album: { name: '专一', picUrl: 'http://p/n1.jpg' }, duration: 2100, fee: 1 },
      { id: 22, name: '新歌二', artists: [{ name: '乙' }, { name: '丙' }], album: { name: '专二' }, duration: 2200, fee: 8 },
      { id: 23, name: '新歌三', artists: [{ name: '丁' }], album: { name: '专三' }, duration: 2300, fee: 0 },
      { id: '', name: '无效', artists: [], album: {}, duration: 0 }
    ] });
  };
  const a = await N.newsongs(store, { limit: 2, fetchImpl: fetchImpl, now: function () { return t0; } });
  assert.equal(calls.length, 1);
  assert.match(calls[0], /\/eapi\/v1\/discovery\/new\/songs$/);
  assert.equal(a.length, 2, '上游可能回 100 首，按 limit 截断');
  assert.deepEqual(a[0], {
    id: '21', name: '新歌一', artist: ['甲'], album: '专一',
    pic: 'https://p/n1.jpg', duration: 2100, fee: 1
  });
  assert.deepEqual(a[1].artist, ['乙', '丙']);
  assert.equal(a[1].fee, 8);

  /* 5 分钟内命中缓存 */
  await N.newsongs(store, { limit: 2, fetchImpl: fetchImpl, now: function () { return t0 + 4 * 60 * 1000; } });
  assert.equal(calls.length, 1);
  /* refresh 穿透并更新缓存 */
  await N.newsongs(store, { limit: 2, skipCache: true, fetchImpl: fetchImpl, now: function () { return t0 + 60 * 1000; } });
  assert.equal(calls.length, 2);
  /* 过期后重新请求 */
  await N.newsongs(store, { limit: 2, fetchImpl: fetchImpl, now: function () { return t0 + 6 * 60 * 1000; } });
  assert.equal(calls.length, 3);
  /* 不同 limit 分开缓存 */
  const b = await N.newsongs(store, { limit: 3, fetchImpl: fetchImpl, now: function () { return t0 + 6 * 60 * 1000; } });
  assert.equal(calls.length, 4);
  assert.equal(b.length, 3);

  const badFetch = async function () { return res({ code: 400, message: 'bad' }); };
  await assert.rejects(function () {
    return N.newsongs(store, { limit: 2, skipCache: true, fetchImpl: badFetch, now: function () { return t0 + 9 * 60 * 1000; } });
  }, function (e) { return e && e.status === 502 && /暂不可用/.test(e.message); });
  const emptyFetch = async function () { return res({ code: 200, data: [] }); };
  await assert.rejects(function () {
    return N.newsongs(store, { limit: 2, skipCache: true, fetchImpl: emptyFetch, now: function () { return t0 + 10 * 60 * 1000; } });
  }, /稍后再试/);
});

test('search：type=artist / type=album 走对应接口并归一化', async () => {
  N._internals.clearCaches();
  const store = memStore();
  const artistFetch = async function () {
    return res({ code: 200, result: { artistCount: 7, artists: [{ id: 3, name: '甲', alias: ['A'], picUrl: 'http://p/a.jpg', albumSize: 9, musicSize: 88 }] } });
  };
  const albumFetch = async function () {
    return res({ code: 200, result: { albumCount: 5, albums: [{ id: 4, name: '专', picUrl: 'http://p/b.jpg', publishTime: 1200000, size: 10, company: '厂牌', artist: { id: 3, name: '甲' } }] } });
  };
  const ar = await N.search(store, '甲', 1, 10, { type: 'artist', fetchImpl: artistFetch, skipCache: true });
  assert.equal(ar.type, 'artist');
  assert.equal(ar.total, 7);
  assert.deepEqual(ar.items[0], { id: '3', name: '甲', alias: ['A'], pic: 'https://p/a.jpg', musicSize: 88, albumSize: 9 });
  const al = await N.search(store, '甲', 1, 10, { type: 'album', fetchImpl: albumFetch, skipCache: true });
  assert.equal(al.type, 'album');
  assert.equal(al.total, 5);
  assert.deepEqual(al.items[0], { id: '4', name: '专', artist: '甲', artistId: '3', pic: 'https://p/b.jpg', publishTime: 1200000, size: 10, company: '厂牌' });
});

test('suggest：歌曲/歌手/专辑混排去重截断，失败时降级为空列表', async () => {
  N._internals.clearCaches();
  const store = memStore();
  const fetchImpl = async function () {
    return res({ code: 200, result: {
      songs: [{ name: '晴天' }, { name: '晴天' }, { name: '七里香' }],
      artists: [{ name: '周杰伦' }],
      albums: [{ name: '叶惠美' }]
    } });
  };
  const r = await N.suggest(store, '周', { limit: 4, fetchImpl: fetchImpl, skipCache: true });
  assert.deepEqual(r.items, [
    { text: '晴天', type: 'song' },
    { text: '七里香', type: 'song' },
    { text: '周杰伦', type: 'artist' },
    { text: '叶惠美', type: 'album' }
  ]);
  /* 缓存键带上 limit：先 limit=4 再 limit=2 不能直接吃 4 条的旧缓存 */
  const r2 = await N.suggest(store, '周', { limit: 2, fetchImpl: fetchImpl });
  assert.equal(r2.items.length, 2);
  assert.deepEqual((await N.suggest(store, '   ')).items, []);
  const bad = await N.suggest(store, '另一关键词', { skipCache: true, fetchImpl: async function () { throw new Error('boom'); } });
  assert.deepEqual(bad.items, []);
});

test('artistSongs / albumTracks：热门歌曲与专辑曲目归一化、非法 id 报错', async () => {
  N._internals.clearCaches();
  const store = memStore();
  const fetchImpl = async function (url) {
    if (url.indexOf('/artist/top/song') >= 0) {
      return res({ code: 200, songs: [
        { id: 1, name: '热歌一', ar: [{ name: '甲' }], al: { name: '专', picUrl: 'http://p/1.jpg' }, dt: 1000 },
        { id: 2, name: '热歌二', ar: [{ name: '甲' }], al: { name: '专' }, dt: 2000 },
        { id: 3, name: '热歌三', ar: [{ name: '甲' }], al: { name: '专' }, dt: 3000 }
      ] });
    }
    if (url.indexOf('/v1/album/9') >= 0) {
      return res({ code: 200, album: { id: 9, name: '专', picUrl: 'http://p/a.jpg', publishTime: 1200000, size: 2, artist: { id: 3, name: '甲' } }, songs: [
        { id: 11, name: '曲一', ar: [{ name: '甲' }], al: { name: '专' }, dt: 1100 },
        { id: 12, name: '曲二', ar: [{ name: '乙' }], al: { name: '专' }, dt: 1200 }
      ] });
    }
    return res({ code: 404 });
  };
  const top = await N.artistSongs(store, 3, 2, { fetchImpl: fetchImpl, skipCache: true });
  assert.equal(top.items.length, 2);
  assert.equal(top.items[0].name, '热歌一');
  assert.equal(top.items[0].pic, 'https://p/1.jpg');
  assert.deepEqual(top.items[0].artist, ['甲']);
  assert.equal(top.items[0].duration, 1000);
  /* 缓存里保存完整热门前 20 首，后一次大 limit 请求能拿全 */
  const top3 = await N.artistSongs(store, 3, 3, { fetchImpl: fetchImpl });
  assert.equal(top3.items.length, 3);

  const al = await N.albumTracks(store, 9, { fetchImpl: fetchImpl, skipCache: true });
  assert.equal(al.album.id, '9');
  assert.equal(al.album.artist, '甲');
  assert.equal(al.album.pic, 'https://p/a.jpg');
  assert.equal(al.tracks.length, 2);
  assert.equal(al.tracks[1].name, '曲二');
  assert.deepEqual(al.tracks[1].artist, ['乙']);

  await assert.rejects(function () { return N.artistSongs(store, 'abc'); }, function (e) { return e.status === 400; });
  await assert.rejects(function () { return N.albumTracks(store, 'x', { fetchImpl: fetchImpl }); }, function (e) { return e.status === 400; });
  await assert.rejects(function () { return N.albumTracks(store, 8, { fetchImpl: fetchImpl, skipCache: true }); }, function (e) { return e.status === 502; });
});

test('artistList / artistAlbums：歌手列表与专辑归一化、分页参数、非法参数与错误码', async () => {
  N._internals.clearCaches();
  const store = memStore();
  const seen = [];
  const fetchImpl = async function (url, init) {
    seen.push(url);
    if (url.indexOf('/artist/list') >= 0) {
      return res({ code: 200, artists: [
        { id: 101, name: '林甲', alias: ['Jia'], picUrl: 'http://p/1.jpg', musicSize: 88, albumSize: 9 },
        { id: 102, name: '林乙', alia: ['Yi'], img1v1Url: 'http://p/2.jpg' },
        { id: '', name: '' }
      ] });
    }
    if (url.indexOf('/artist/albums/') >= 0) {
      return res({ code: 200, more: true, hotAlbums: [
        { id: 201, name: '专辑一', picUrl: 'http://p/a.jpg', publishTime: 1700000000000, size: 11, company: '星海唱片', artists: [{ id: 101, name: '林甲' }] },
        { id: 202, name: '单曲一', blurPicUrl: 'http://p/b.jpg', size: 1, artist: { id: 101, name: '林甲' } }
      ] });
    }
    return res({ code: 404 });
  };

  const list = await N.artistList(store, { area: 7, type: 1, initial: 'L', limit: 2, offset: 0, fetchImpl: fetchImpl, skipCache: true });
  assert.equal(list.items.length, 2);
  assert.equal(list.items[0].id, '101');
  assert.equal(list.items[0].name, '林甲');
  assert.deepEqual(list.items[0].alias, ['Jia']);
  assert.equal(list.items[0].pic, 'https://p/1.jpg');
  assert.equal(list.items[0].musicSize, 88);
  assert.equal(list.items[0].albumSize, 9);
  /* 兼容 alia / img1v1Url 别名，缺失字段给安全默认值 */
  assert.deepEqual(list.items[1].alias, ['Yi']);
  assert.equal(list.items[1].pic, 'https://p/2.jpg');
  assert.equal(list.items[1].musicSize, 0);
  /* items 正好等于 limit → more=true */
  assert.equal(list.more, true);
  /* 非法 area/type/initial 回落为「全部」（-1），并透传到请求 */
  await N.artistList(store, { area: 99, type: 99, initial: '中文', limit: 2, fetchImpl: fetchImpl });
  assert.equal(seen.length, 2);

  /* 缓存命中：同参数第二次请求不再打网络 */
  const cached = await N.artistList(store, { area: 7, type: 1, initial: 'L', limit: 2, offset: 0, fetchImpl: fetchImpl });
  assert.equal(cached.items.length, 2);
  assert.equal(seen.length, 2);

  /* 空 initial 必须等同 -1（热门），不能因为 Number('')===0 被误当成 '#' 分类；
     与上一条 area99/type99/initial'中文' 归一化后的请求共用同一缓存键，命中即不发起网络。 */
  const before = seen.length;
  await N.artistList(store, { area: -1, type: -1, initial: '', limit: 2, fetchImpl: fetchImpl });
  await N.artistList(store, { area: 0, type: 0, initial: -1, limit: 2, fetchImpl: fetchImpl });
  assert.equal(seen.length, before);

  const albums = await N.artistAlbums(store, 101, { limit: 50, offset: 0, fetchImpl: fetchImpl, skipCache: true });
  assert.equal(albums.items.length, 2);
  assert.equal(albums.items[0].id, '201');
  assert.equal(albums.items[0].name, '专辑一');
  assert.equal(albums.items[0].size, 11);
  assert.equal(albums.items[0].publishTime, 1700000000000);
  assert.equal(albums.items[0].company, '星海唱片');
  assert.equal(albums.items[0].artist, '林甲');
  assert.equal(albums.items[0].artistId, '101');
  assert.equal(albums.items[1].pic, 'https://p/b.jpg');
  assert.equal(albums.more, true);

  await assert.rejects(function () { return N.artistAlbums(store, 'x', { fetchImpl: fetchImpl }); }, function (e) { return e.status === 400; });
  await assert.rejects(function () { return N.artistList(store, { fetchImpl: async function () { return res({ code: 500 }); }, skipCache: true }); }, function (e) { return e.status === 502; });
  await assert.rejects(function () { return N.artistAlbums(store, 999, { fetchImpl: async function () { return res({ code: 500 }); }, skipCache: true }); }, function (e) { return e.status === 502; });
});

test('artistFollows / setArtistFollow：网易云已关注同步、分页去重、缓存与登录/错误码', async () => {
  N._internals.clearCaches();
  const anon = memStore();
  await assert.rejects(function () { return N.artistFollows(anon, { fetchImpl: async function () { return res({ code: 200, artists: [] }); } }); }, function (e) { return e.status === 403; });
  await assert.rejects(function () { return N.setArtistFollow(anon, 101, true, { fetchImpl: async function () { return res({ code: 200 }); } }); }, function (e) { return e.status === 403; });

  const store = memStore();
  N._internals.writeAuth(store, { cookies: { MUSIC_U: 'u1' }, updatedAt: 1 });
  let calls = 0;
  let subPage = 0;
  let op = '';
  let mode = 'normal';
  const fetchImpl = async function (url) {
    calls++;
    if (url.indexOf('/artist/sublist') >= 0) {
      if (mode === 'expired') return res({ code: 301 });
      if (mode === 'bad') return res({ code: 500 });
      subPage++;
      if (subPage === 1) return res({ code: 200, artists: [{ id: 101 }, { id: 102 }], count: 3, hasMore: true });
      return res({ code: 200, artists: [{ id: 103 }, { id: 101 }], count: 3, hasMore: false });
    }
    if (url.indexOf('/artist/sub') >= 0 || url.indexOf('/artist/unsub') >= 0) {
      op = url.indexOf('/artist/unsub') >= 0 ? 'unsub' : 'sub';
      if (mode === 'expired') return res({ code: 301 });
      if (mode === 'bad') return res({ code: 500 });
      return res({ code: 200 });
    }
    return res({ code: 404 });
  };

  /* 分页合并 + 去重 */
  const first = await N.artistFollows(store, { fetchImpl: fetchImpl });
  assert.deepEqual(first.ids.slice().sort(), ['101', '102', '103']);
  assert.equal(first.total, 3);
  assert.equal(calls, 2);

  /* 5 分钟内缓存命中，不再打网络 */
  const cached = await N.artistFollows(store, { fetchImpl: fetchImpl });
  assert.deepEqual(cached.ids.slice().sort(), ['101', '102', '103']);
  assert.equal(calls, 2);

  /* 取消关注：走 /artist/unsub，并同步内存缓存（随后读缓存得到最新集合） */
  const un = await N.setArtistFollow(store, 103, false, { fetchImpl: fetchImpl });
  assert.equal(un.following, false);
  assert.equal(op, 'unsub');
  const afterUn = await N.artistFollows(store, { fetchImpl: fetchImpl });
  assert.deepEqual(afterUn.ids.slice().sort(), ['101', '102']);
  assert.equal(calls, 3);

  /* 关注：走 /artist/sub */
  const on = await N.setArtistFollow(store, 104, true, { fetchImpl: fetchImpl });
  assert.equal(on.following, true);
  assert.equal(op, 'sub');
  const afterOn = await N.artistFollows(store, { fetchImpl: fetchImpl });
  assert.deepEqual(afterOn.ids.slice().sort(), ['101', '102', '104']);
  assert.equal(calls, 4);

  /* 非法 id */
  await assert.rejects(function () { return N.setArtistFollow(store, 'x', true, { fetchImpl: fetchImpl }); }, function (e) { return e.status === 400; });

  /* 上游 301（登录失效）→ 403；其它错误码 → 502 */
  mode = 'expired';
  await assert.rejects(function () { return N.artistFollows(store, { fetchImpl: fetchImpl, skipCache: true }); }, function (e) { return e.status === 403; });
  await assert.rejects(function () { return N.setArtistFollow(store, 105, true, { fetchImpl: fetchImpl }); }, function (e) { return e.status === 403; });
  mode = 'bad';
  await assert.rejects(function () { return N.artistFollows(store, { fetchImpl: fetchImpl, skipCache: true }); }, function (e) { return e.status === 502; });
  await assert.rejects(function () { return N.setArtistFollow(store, 105, false, { fetchImpl: fetchImpl }); }, function (e) { return e.status === 502; });
});

test('lyric：LRC 解析多时间戳复用行、offset 与小数位，非法 id / 错误码报错', async () => {
  N._internals.clearCaches();
  const store = memStore();
  const lrc = [
    '[ti:测试]',
    '[offset:500]',
    '[00:01.00]第一句',
    '[00:02.5][01:03.25]副歌复用',
    '[00:05.123]第三句',
    '[00:06.00]'
  ].join('\n');
  let fetched = 0;
  const fetchImpl = async function () {
    fetched++;
    return res({ code: 200, lrc: { lyric: lrc } });
  };
  const r = await N.lyric(store, 42, { fetchImpl: fetchImpl, skipCache: true });
  assert.deepEqual(r.lines, [
    [1.5, '第一句'],
    [3, '副歌复用'],
    [5.62, '第三句'],
    [63.75, '副歌复用']
  ]);
  /* 命中缓存不再请求 */
  const again = await N.lyric(store, 42, { fetchImpl: fetchImpl });
  assert.deepEqual(again.lines, r.lines);
  assert.equal(fetched, 1);
  await assert.rejects(function () { return N.lyric(store, 'abc'); }, function (e) { return e.status === 400; });
  await assert.rejects(function () { return N.lyric(store, 43, { fetchImpl: async function () { return res({ code: 404 }); }, skipCache: true }); }, function (e) { return e.status === 502; });
});

/* 解码 eapi 请求体，拿到接口路径（/api/...）与明文参数（供心动模式用例核对上游入参） */
function decodeEapi(init) {
  const crypto = require('node:crypto');
  const raw = String((init && init.body) || '');
  const hex = new URLSearchParams(raw).get('params') || '';
  const d = crypto.createDecipheriv('aes-128-ecb', Buffer.from('e82ckenh8dichen8', 'utf8'), null);
  const msg = Buffer.concat([d.update(Buffer.from(hex, 'hex')), d.final()]).toString('utf8');
  const parts = msg.split('-36cd479b6b5-');
  return { path: parts[0], data: JSON.parse(parts[1] || '{}') };
}

test('heart：心动模式归一化、会话缓存、原生游标续批、种子轮换去重与错误提示', async () => {
  N._internals.clearCaches();
  const store = memStore();
  N._internals.writeAuth(store, { cookies: { MUSIC_U: 'token' }, updatedAt: 1 });
  const t0 = Date.UTC(2026, 11, 27, 2, 0, 0);
  const account = {
    code: 200,
    profile: { userId: 42, nickname: '管理员', avatarUrl: 'http://p/a.jpg' },
    account: { id: 42, anonimousUser: false, vipType: 0 }
  };
  const playmode = [];
  let mode = 'normal';
  const fetchImpl = async function (url, init) {
    if (/\/weapi\/w\/nuser\/account\/get/.test(url)) return res(account);
    const req = decodeEapi(init);
    if (/user\/playlist$/.test(req.path)) {
      if (mode === 'expired') return res({ code: 301 });
      if (mode === 'nolike') return res({ code: 200, playlist: [{ id: 1, specialType: 0 }] });
      return res({ code: 200, playlist: [{ id: 999, specialType: 5 }] });
    }
    if (/v6\/playlist\/detail$/.test(req.path)) {
      return res({ code: 200, playlist: { id: 999, trackIds: mode === 'emptyseeds' ? [] : [{ id: 101 }, { id: 102 }, { id: 103 }] } });
    }
    if (/playmode\/intelligence\/list$/.test(req.path)) {
      playmode.push(req.data);
      if (mode === 'expired') return res({ code: 301 });
      if (mode === 'empty') return res({ code: 200, data: [] });
      if (mode === 'bad') return res({ code: 400 });
      const sid = Number(req.data.startMusicId);
      if (sid === 101) return res({ code: 200, data: [
        { songInfo: { id: 2001, name: '心一', ar: [{ name: '甲' }], al: { name: '专一', picUrl: 'http://p/h1.jpg' }, dt: 2100, fee: 1 } },
        { songInfo: { id: 2002, name: '心二', ar: [{ name: '乙' }], al: { name: '专二' }, dt: 2200, fee: 0 } },
        { songInfo: { id: 2002, name: '心二重复', ar: [], al: {}, dt: 0 } },
        { songInfo: { id: '', name: '无效' } }
      ] });
      if (sid === 2002) return res({ code: 200, data: [
        { songInfo: { id: 2002, name: '心二', ar: [], al: {}, dt: 0 } },
        { songInfo: { id: 2003, name: '心三', ar: [{ name: '丙' }], al: { name: '专三' }, dt: 2300, fee: 0 } }
      ] });
      if (sid === 2003) return res({ code: 200, data: [
        { songInfo: { id: 2001, name: '心一', ar: [], al: {}, dt: 0 } },
        { songInfo: { id: 2003, name: '心三', ar: [], al: {}, dt: 0 } }
      ] });
      if (sid === 102) return res({ code: 200, data: [
        { songInfo: { id: 2004, name: '心四', ar: [{ name: '丁' }], al: { name: '专四' }, dt: 2400, fee: 0 } }
      ] });
      return res({ code: 200, data: [] });
    }
    return res({ code: 200 });
  };

  const a = await N.heart(store, { fetchImpl: fetchImpl, now: function () { return t0; } });
  assert.deepEqual(a.map(function (x) { return x.id; }), ['2001', '2002'], '同批重复曲目去重、无效项丢弃');
  assert.equal(a[0].pic, 'https://p/h1.jpg');
  assert.deepEqual(a[0].artist, ['甲']);
  assert.equal(a[0].album, '专一');
  assert.equal(a[0].duration, 2100);
  assert.equal(a[0].fee, 1);
  assert.deepEqual(playmode[0], { songId: 101, type: 'fromPlayOne', playlistId: 999, startMusicId: 101, count: 30 });

  /* 10 分钟内不传 refresh 拿同一批（首页卡片封面与子页共用），不再打上游 */
  const cached = await N.heart(store, { fetchImpl: fetchImpl, now: function () { return t0 + 5 * 60 * 1000; } });
  assert.equal(cached, a, '命中会话当前批次');
  assert.equal(playmode.length, 1);

  /* refresh：优先原生游标续批（startMusicId = 上一批尾曲），已听曲目被过滤 */
  const b = await N.heart(store, { fetchImpl: fetchImpl, now: function () { return t0 + 6 * 60 * 1000; }, skipCache: true });
  assert.deepEqual(b.map(function (x) { return x.id; }), ['2003']);
  assert.deepEqual(playmode[1], { songId: 101, type: 'fromPlayOne', playlistId: 999, startMusicId: 2002, count: 30 });

  /* 游标只回已听曲目：轮换下一个未使用的种子（102） */
  const c = await N.heart(store, { fetchImpl: fetchImpl, now: function () { return t0 + 7 * 60 * 1000; }, skipCache: true });
  assert.deepEqual(c.map(function (x) { return x.id; }), ['2004']);
  assert.deepEqual(playmode[2], { songId: 101, type: 'fromPlayOne', playlistId: 999, startMusicId: 2003, count: 30 });
  assert.deepEqual(playmode[3], { songId: 102, type: 'fromPlayOne', playlistId: 999, startMusicId: 102, count: 30 });

  /* 换账号（Cookie 变了）：会话与已听记录重置，同一批不再被旧的 heard 过滤掉 */
  N._internals.writeAuth(store, { cookies: { MUSIC_U: 'token-switched' }, updatedAt: 2 });
  const sw = await N.heart(store, { fetchImpl: fetchImpl, now: function () { return t0 + 8 * 60 * 1000; } });
  assert.deepEqual(sw.map(function (x) { return x.id; }), ['2001', '2002']);
  assert.equal(playmode[4].startMusicId, 101, '新会话从第一个种子重新开始');

  /* 上游判定登录失效（301）：转 403 中文提示，不能回 401（前端会误当成星海 FM 会话失效） */
  N._internals.writeAuth(store, { cookies: { MUSIC_U: 'token-expired' }, updatedAt: 3 });
  mode = 'expired';
  await assert.rejects(function () {
    return N.heart(store, { fetchImpl: fetchImpl, now: function () { return t0; } });
  }, function (e) { return e && e.status === 403 && /登录已失效/.test(e.message); });

  /* 没有「我喜欢的音乐」/ 歌单为空：给出能指导操作的中文结论 */
  N._internals.writeAuth(store, { cookies: { MUSIC_U: 'token-nolike' }, updatedAt: 4 });
  mode = 'nolike';
  await assert.rejects(function () { return N.heart(store, { fetchImpl: fetchImpl, now: function () { return t0; } }); },
    function (e) { return e && e.status === 502 && /我喜欢的音乐/.test(e.message); });
  N._internals.writeAuth(store, { cookies: { MUSIC_U: 'token-emptyseeds' }, updatedAt: 5 });
  mode = 'emptyseeds';
  await assert.rejects(function () { return N.heart(store, { fetchImpl: fetchImpl, now: function () { return t0; } }); },
    function (e) { return e && e.status === 502 && /还没有歌曲/.test(e.message); });

  /* 连续空批：最多尝试 3 个种子就收手，不无限打上游 */
  mode = 'empty';
  N._internals.clearCaches();
  N._internals.writeAuth(store, { cookies: { MUSIC_U: 'token-empty' }, updatedAt: 6 });
  const before = playmode.length;
  await assert.rejects(function () { return N.heart(store, { fetchImpl: fetchImpl, now: function () { return t0; } }); },
    function (e) { return e && e.status === 502 && /没有更多歌曲/.test(e.message); });
  assert.equal(playmode.length - before, 3, '连续空批最多 3 次种子尝试');

  /* 上游错误码：502 暂不可用 */
  mode = 'bad';
  N._internals.clearCaches();
  N._internals.writeAuth(store, { cookies: { MUSIC_U: 'token-bad' }, updatedAt: 7 });
  await assert.rejects(function () { return N.heart(store, { fetchImpl: fetchImpl, now: function () { return t0; } }); },
    function (e) { return e && e.status === 502 && /暂不可用/.test(e.message); });

  /* 本地就没有登录 Cookie：直接提示登录，不打上游 */
  const bare = memStore();
  let bareCalls = 0;
  await assert.rejects(function () {
    return N.heart(bare, { fetchImpl: async function () { bareCalls++; return res({ code: 200 }); } });
  }, function (e) { return e && e.status === 403 && /登录/.test(e.message); });
  assert.equal(bareCalls, 0, '未登录不应请求上游');
});

test('rankings：只预取官方榜 Top3，目录分组只回元数据，成功后走 5 分钟缓存', async () => {
  N._internals.clearCaches();
  const store = memStore();
  const t0 = 1700000000000;
  let calls = 0;
  const fetchImpl = async function (url) {
    assert.match(url, /\/v6\/playlist\/detail$/);
    calls++;
    return res({ code: 200, playlist: { tracks: [
      { id: 100 + calls, name: '歌' + calls, ar: [{ name: 'A' }], al: { name: 'AL', picUrl: 'http://p/x.jpg' }, dt: 1000 },
      { id: 200 + calls, name: '歌' + calls + 'b', ar: [{ name: 'B' }], al: { name: 'AL' }, dt: 1000 },
      { id: 300 + calls, name: '歌' + calls + 'c', ar: [{ name: 'C' }], al: { name: 'AL' }, dt: 1000 },
      { id: 400 + calls, name: '歌' + calls + 'd', ar: [{ name: 'D' }], al: { name: 'AL' }, dt: 1000 }
    ] } });
  };
  const now = function () { return t0; };
  const a = await N.rankings(store, { fetchImpl: fetchImpl, now: now });
  assert.equal(calls, 4, '只请求官方 4 榜');
  assert.equal(a.failed.length, 0);
  assert.deepEqual(a.recommend.map(function (x) { return x.short; }), ['中文说唱榜', '潮流风向榜', '实时分享榜', '民谣榜', '国风榜', '欧美新歌榜']);
  assert.deepEqual(a.official.map(function (x) { return x.key; }), ['hot', 'surge', 'fresh', 'original']);
  assert.equal(a.genre.length, 12);
  assert.equal(a.global.length, 6);
  assert.equal(a.official[0].tracks.length, 3, '卡片只展示 Top3');
  assert.equal(a.official[0].tracks[0].name, '歌1');
  assert.equal(a.recommend[0].tracks, undefined, '推荐卡片不预取曲目');
  assert.equal(a.genre[0].tracks, undefined, '曲风榜不预取曲目');
  assert.equal(a.recommend[0].id, '991319590');
  assert.equal(a.recommend[0].short, '中文说唱榜');
  assert.match(a.recommend[0].sub, /更新$/);

  const b = await N.rankings(store, { fetchImpl: fetchImpl, now: function () { return t0 + 4 * 60 * 1000; } });
  assert.equal(calls, 4, '缓存期内不重复请求');
  assert.equal(b, a);
  await N.rankings(store, { fetchImpl: fetchImpl, now: function () { return t0 + 5 * 60 * 1000 + 1; } });
  assert.equal(calls, 8, '过期后重新请求');
});

test('rankings：官方榜部分失败时返回可用榜单、不写缓存，下次重试全部恢复', async () => {
  N._internals.clearCaches();
  const store = memStore();
  let calls = 0;
  let failSecond = true;
  const fetchImpl = async function () {
    calls++;
    if (failSecond && (calls - 1) % 4 === 1) return res({ code: 500 });
    return res({ code: 200, playlist: { tracks: [
      { id: 1 + calls, name: '可用榜' + calls, ar: [{ name: 'A' }], al: { name: 'AL' }, dt: 1000 }
    ] } });
  };
  const a = await N.rankings(store, { fetchImpl: fetchImpl });
  assert.equal(calls, 4);
  assert.deepEqual(a.failed, ['official']);
  assert.equal(a.official.length, 3);
  assert.equal(a.recommend.length, 6, '官方榜失败不影响其他分组');
  failSecond = false;
  const b = await N.rankings(store, { fetchImpl: fetchImpl });
  assert.equal(calls, 8, '部分失败结果未缓存，下一次重新请求');
  assert.equal(b.failed.length, 0);
  assert.equal(b.official.length, 4);
  const c = await N.rankings(store, { fetchImpl: fetchImpl });
  assert.equal(calls, 8, '完整成功后才写缓存');
  assert.equal(c, b);
});

test('playlist：返回分享/评论/收藏数与更新时间、创建者，不改动原有曲目字段', async () => {
  N._internals.clearCaches();
  const store = memStore();
  const fetchImpl = async function () {
    return res({ code: 200, playlist: {
      id: 5059642708, name: '网易云国风榜', coverImgUrl: 'http://p/c.jpg', playCount: 212402720,
      shareCount: 21863, commentCount: 4262, subscribedCount: 620805, updateTime: 1798182005181,
      trackCount: 2, creator: { nickname: '网易云音乐' },
      tracks: [
        { id: 11, name: 'A', ar: [{ name: '甲' }], al: { name: 'AL', picUrl: 'http://p/a.jpg' }, dt: 1000 },
        { id: 12, name: 'B', ar: [{ name: '乙' }], al: { name: 'AL' }, dt: 2000 }
      ]
    } });
  };
  const pl = await N.playlist(store, '5059642708', { fetchImpl: fetchImpl });
  assert.equal(pl.name, '网易云国风榜');
  assert.equal(pl.playCount, 212402720);
  assert.equal(pl.shareCount, 21863);
  assert.equal(pl.commentCount, 4262);
  assert.equal(pl.subscribedCount, 620805);
  assert.equal(pl.updateTime, 1798182005181);
  assert.equal(pl.creator, '网易云音乐');
  assert.equal(pl.trackCount, 2);
  assert.equal(pl.tracks.length, 2);
  assert.deepEqual(pl.tracks[0].artist, ['甲']);
  assert.equal(pl.pic, 'https://p/c.jpg');
  assert.equal(pl.tracks[0].pic, 'https://p/a.jpg');
});

test('playlistSquare：未登录只降级宝藏区，其他区块正常且缓存命中', async () => {
  N._internals.clearCaches();
  const store = memStore();
  const calls = [];
  const fetchImpl = async function (url) {
    calls.push(url);
    if (url.indexOf('/weapi/playlist/hottags') >= 0) {
      return res({ tags: [{ name: '华语' }, { name: '流行' }, { name: '摇滚' }] });
    }
    if (url.indexOf('/eapi/personalized/playlist') >= 0) {
      return res({ code: 200, result: [
        { id: 21, name: '达人歌单', picUrl: 'http://p/p.jpg', playCount: 5, trackCount: 6 }
      ] });
    }
    if (url.indexOf('/weapi/playlist/list') >= 0) {
      return res({ code: 200, total: 100, more: true, playlists: [
        { id: 31, name: '官方/热门', coverImgUrl: 'http://p/c.jpg', playCount: 9, trackCount: 12, creator: { nickname: '云音乐' } }
      ] });
    }
    if (url.indexOf('/weapi/v1/discovery/recommend/resource') >= 0) {
      return res({ code: 200, recommend: [{ id: 99, name: '不应请求' }] });
    }
    return res({ code: 500 });
  };
  const t0 = 1000000;
  const a = await N.playlistSquare(store, { fetchImpl: fetchImpl, now: function () { return t0; } });
  assert.equal(a.treasure.loggedIn, false);
  assert.deepEqual(a.treasure.items, []);
  assert.deepEqual(a.hotTags, ['华语', '流行', '摇滚']);
  assert.equal(a.expert[0].id, '21');
  assert.equal(a.discover[0].pic, 'https://p/c.jpg');
  assert.equal(a.discover[0].creator, '云音乐');
  assert.equal(a.guess.length, 1);
  assert.deepEqual(a.failed, []);
  assert.equal(calls.filter(function (u) { return u.indexOf('/v1/discovery/recommend/resource') >= 0; }).length, 0, '未登录不打宝藏接口');

  const before = calls.length;
  const b = await N.playlistSquare(store, { fetchImpl: fetchImpl, now: function () { return t0 + 4 * 60 * 1000; } });
  assert.equal(calls.length, before, '5 分钟内命中缓存');
  assert.equal(b, a);
});

test('playlistSquare：推荐资源 301 只坏宝藏区，部分失败不写缓存', async () => {
  N._internals.clearCaches();
  const store = memStore();
  N._internals.writeAuth(store, { cookies: { MUSIC_U: 'token' }, nickname: '小明', updatedAt: 1 });
  let calls = 0;
  let hotTagsFail = true;
  const fetchImpl = async function (url) {
    calls++;
    if (url.indexOf('/weapi/v1/discovery/recommend/resource') >= 0) return res({ code: 301 });
    if (url.indexOf('/weapi/playlist/hottags') >= 0) return hotTagsFail ? res({ code: 500 }) : res({ tags: [{ name: '华语' }] });
    if (url.indexOf('/eapi/personalized/playlist') >= 0) {
      return res({ code: 200, result: [{ id: 21, name: '达人歌单', picUrl: 'http://p/p.jpg' }] });
    }
    if (url.indexOf('/weapi/playlist/list') >= 0) {
      return res({ code: 200, total: 10, more: false, playlists: [
        { id: 31, name: '热歌', coverImgUrl: 'http://p/c.jpg', creator: { nickname: '云音乐' } }
      ] });
    }
    return res({ code: 500 });
  };
  const t0 = 2000000;
  const a = await N.playlistSquare(store, { fetchImpl: fetchImpl, now: function () { return t0; } });
  assert.equal(a.treasure.loggedIn, false);
  assert.match(a.treasure.error, /登录已失效/);
  assert.ok(a.failed.indexOf('treasure') >= 0);
  assert.ok(a.failed.indexOf('hotTags') >= 0);
  assert.equal(a.expert.length, 1);
  assert.equal(a.discover.length, 1);
  const firstCalls = calls;
  await N.playlistSquare(store, { fetchImpl: fetchImpl, now: function () { return t0 + 1000; } });
  assert.ok(calls > firstCalls, '有失败区块时不缓存');

  hotTagsFail = false;
  const b = await N.playlistSquare(store, { fetchImpl: fetchImpl, now: function () { return t0 + 2000; } });
  assert.deepEqual(b.failed, ['treasure']);
  assert.deepEqual(b.hotTags, ['华语']);
});

test('squareCategory：普通分类走 playlist/list，精品走 highquality，均做缓存与归一化', async () => {
  N._internals.clearCaches();
  const store = memStore();
  const calls = [];
  const fetchImpl = async function (url) {
    calls.push(url);
    if (url.indexOf('/weapi/playlist/highquality/list') >= 0) {
      return res({ code: 200, total: 40, playlists: [
        { id: 41, name: '精品歌单', coverImgUrl: 'http://p/h.jpg', playCount: 8, creator: { nickname: '达人' } }
      ] });
    }
    if (url.indexOf('/weapi/playlist/list') >= 0) {
      return res({ code: 200, total: 200, more: true, playlists: [
        { id: 51, name: '华语歌单', coverImgUrl: 'http://p/c.jpg', playCount: 7, trackCount: 9, creator: { nickname: '用户' } }
      ] });
    }
    return res({ code: 500 });
  };
  const t0 = 3000000;
  const list = await N.squareCategory(store, { cat: '华语', kind: 'list', limit: 30, offset: 0 }, { fetchImpl: fetchImpl, now: function () { return t0; } });
  assert.equal(list.items[0].id, '51');
  assert.equal(list.items[0].pic, 'https://p/c.jpg');
  assert.equal(list.items[0].creator, '用户');
  assert.equal(list.more, true);
  assert.match(calls[0], /\/weapi\/playlist\/list/);

  const hq = await N.squareCategory(store, { cat: '全部', kind: 'highquality', limit: 30 }, { fetchImpl: fetchImpl, now: function () { return t0; } });
  assert.equal(hq.items[0].id, '41');
  assert.equal(hq.items[0].pic, 'https://p/h.jpg');
  assert.equal(hq.more, false);
  assert.match(calls[1], /\/weapi\/playlist\/highquality\/list/);

  const before = calls.length;
  const again = await N.squareCategory(store, { cat: '华语', kind: 'list', limit: 30, offset: 0 }, { fetchImpl: fetchImpl, now: function () { return t0 + 4 * 60 * 1000; } });
  assert.equal(calls.length, before, '分类接口 5 分钟内缓存');
  assert.equal(again, list);
});


test('热门歌单缓存：803 换号与登录失效（status 过期）都清掉宝藏/分类缓存', async () => {
  N._internals.clearCaches();
  const tagOk = function (url) {
    if (url.indexOf('/weapi/playlist/hottags') >= 0) return res({ tags: [{ name: '华语' }] });
    if (url.indexOf('/eapi/personalized/playlist') >= 0) return res({ code: 200, result: [{ id: 21, name: '达人歌单' }] });
    if (url.indexOf('/weapi/playlist/list') >= 0) return res({ code: 200, total: 5, more: false, playlists: [{ id: 31, name: '歌单' }] });
    if (url.indexOf('/weapi/v1/discovery/recommend/resource') >= 0) return res({ code: 200, recommend: [{ id: 61, name: '宝藏' }] });
    return res({ code: 500 });
  };
  /* 1) 扫码换号 803：已有旧账号缓存必须清空 */
  let authFetches = 0;
  const store = memStore({ [N.KEY_AUTH]: JSON.stringify({ cookies: { MUSIC_U: 'old' }, nickname: '旧号', updatedAt: 1 }) });
  let inQr = false;
  const fetchImpl = async function (url) {
    if (inQr && url.indexOf('/unikey') >= 0) return res({ code: 200, unikey: 'k-1' });
    if (inQr && url.indexOf('/client/login') >= 0) return res({ code: 803, message: '登录成功' }, ['MUSIC_U=new; Path=/']);
    if (inQr && url.indexOf('nuser/account/get') >= 0) {
      authFetches++;
      return res({ code: 200, account: { id: 2, vipType: 0 }, profile: { nickname: '新号', avatarUrl: '', userId: 2 } });
    }
    return tagOk(url);
  };
  const a = await N.playlistSquare(store, { fetchImpl: fetchImpl, now: function () { return 1000; } });
  assert.equal(a.treasure.items[0].id, '61');
  await N.squareCategory(store, { cat: '华语', kind: 'list', limit: 24, offset: 0 }, { fetchImpl: fetchImpl, now: function () { return 1000; } });
  inQr = true;
  const qr = await N.qrCreate(store, { fetchImpl: fetchImpl, now: function () { return 2000; } });
  const r = await N.qrCheck(store, qr.key, { fetchImpl: fetchImpl, now: function () { return 2000; } });
  assert.equal(r.code, 803);
  assert.ok(authFetches >= 1);
  inQr = false;
  const calls = [];
  const spy = async function (url) { calls.push(url); return tagOk(url); };
  await N.squareCategory(store, { cat: '华语', kind: 'list', limit: 24, offset: 0 }, { fetchImpl: spy, now: function () { return 3000; } });
  assert.equal(calls.length, 1, '换号后分类缓存已清');
  assert.equal(N._internals.squareCache.value, null, '换号后总览缓存已清');
  await N.playlistSquare(store, { fetchImpl: spy, now: function () { return 3000; } });
  assert.ok(calls.length > 1, '换号后总览重新请求');

  /* 2) 登录失效：status 返回 expired 时同样清空 */
  const store2 = memStore({ [N.KEY_AUTH]: JSON.stringify({ cookies: { MUSIC_U: 'u1' }, nickname: '旧', avatar: '', updatedAt: 1 }) });
  await N.squareCategory(store2, { cat: '华语', kind: 'list', limit: 24, offset: 0 }, { fetchImpl: spy, now: function () { return 4000; } });
  const before = calls.length;
  const st = await N.status(store2, { fetchImpl: async function () { return res({ code: 301 }); }, skipCache: true, now: function () { return 5000; } });
  assert.equal(st.expired, true);
  assert.equal(N._internals.squareCatCache.size, 0, '登录失效后分类缓存已清');
  await N.squareCategory(store2, { cat: '华语', kind: 'list', limit: 24, offset: 0 }, { fetchImpl: spy, now: function () { return 6000; } });
  assert.equal(calls.length, before + 1, '登录失效后重新请求分类');
});
