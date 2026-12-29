/* 喜马拉雅门面（tools/xmly.js）单测：归一化、缓存、音质阶梯与解密、专辑排序、搜索/榜单、
   历史与个人数据、流解析。全部 mock fetch。
   跑法：node --test test/xmly.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const X = require('../tools/xmly');
const XC = require('../tools/xmly-crypto');
const nodeCrypto = require('node:crypto');
function rawEncryptUrl(text) {
  const c = nodeCrypto.createCipheriv('aes-128-ecb', XC.PLAY_KEY, null);
  const out = Buffer.concat([c.update(Buffer.from(text, 'utf8')), c.final()]).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
  return out + '\n';
}

function memStore() {
  const data = {};
  return {
    data: data,
    get(k, d) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : d; },
    set(k, v) { data[k] = v; }
  };
}
function jsonRes(obj, status, headers) {
  const text = JSON.stringify(obj);
  const h = {};
  Object.keys(headers || {}).forEach(function (k) { h[k.toLowerCase()] = String(headers[k]); });
  return {
    status: status == null ? 200 : status,
    headers: { get(n) { return h[String(n).toLowerCase()] != null ? h[String(n).toLowerCase()] : null; } },
    async arrayBuffer() { return Buffer.from(text, 'utf8'); }
  };
}
function makeFetch(handler) {
  const calls = [];
  function fetchImpl(url, init) {
    calls.push({ url: String(url), method: (init && init.method) || 'GET', headers: (init && init.headers) || {}, body: init && init.body });
    return Promise.resolve(handler(String(url), init || {}, calls.length - 1));
  }
  fetchImpl.calls = calls;
  return fetchImpl;
}
const NOW = () => 1700000000000;

test('categories：PC 分组接口解析分组/子分类、封面归一化 imagev2、组内去重与跨组同 metaId 保留、缓存', async () => {
  X._internals.resetState();
  const store = memStore();
  const fetchImpl = makeFetch(() => jsonRes({
    ret: 200,
    data: { groups: [
      { id: 9, name: '相声小品', position: 3, channels: [
        { channelId: 39, relationMetadataValueId: 10215, channelName: ' 对口相声 ', coverPath: 'http://aod.cos.tx.xmcdn.com/storages/a/b.png' },
        { channelId: 39, relationMetadataValueId: 10215, channelName: '重复', coverPath: '' },
        { channelId: 38, relationMetadataValueId: 3020, channelName: '单口相声', coverPath: '//fdfs.xmcdn.com/storages/c/d.jpg' },
        { channelId: 0, relationMetadataValueId: 7, channelName: '无效', coverPath: '' }
      ] },
      { id: 7, name: '小说', position: 1, channels: [
        { channelId: 10, relationMetadataValueId: 11067, channelName: '红楼梦', coverPath: '' }
      ] },
      { id: 18, name: '国学', position: 4, channels: [
        /* 红楼梦 metaId 11067 同时出现在 小说 与 国学，两个分组都要保留 */
        { channelId: 11, relationMetadataValueId: 11067, channelName: '红楼梦', coverPath: '' },
        { channelId: 12, relationMetadataValueId: 10109, channelName: '百家讲坛', coverPath: '' }
      ] },
      { id: 16, name: '历史', position: 5, channels: [
        { channelId: 13, relationMetadataValueId: 10109, channelName: '百家讲坛', coverPath: '' }
      ] },
      { id: 7, name: '重复分组', position: 9 },
      { id: 8, name: '', position: 2 },
      { id: 10, name: '娱乐', position: 2, channels: [] }
    ] }
  }));
  const a = await X.categories(store, { fetchImpl, now: NOW });
  assert.equal(a.length, 5);
  assert.deepEqual(a.map(function (g) { return g.id; }), [7, 10, 9, 18, 16], '按 position 排序');
  assert.deepEqual(a[2], { id: 9, title: '相声小品', channels: [
    { id: 39, metaId: 10215, title: '对口相声', cover: 'https://imagev2.xmcdn.com/storages/a/b.png' },
    { id: 38, metaId: 3020, title: '单口相声', cover: 'https://imagev2.xmcdn.com/storages/c/d.jpg' }
  ] }, '组内重复 metaId 仍去重');
  assert.deepEqual(a[0].channels.map(function (c) { return c.metaId; }), [11067], '小说保留红楼梦');
  assert.deepEqual(a[3].channels.map(function (c) { return c.metaId; }), [11067, 10109], '国学保留红楼梦与百家讲坛');
  assert.deepEqual(a[4].channels.map(function (c) { return c.metaId; }), [10109], '历史也保留百家讲坛');
  const u = new URL(fetchImpl.calls[0].url);
  assert.equal(u.origin + u.pathname, 'https://pc.ximalaya.com/simple-revision-for-pc/metadata/v2/group/all');
  assert.equal(u.searchParams.get('includeChannels'), 'true');
  assert.equal(fetchImpl.calls[0].headers['Cookie'], undefined, 'PC 只读接口不带登录态');
  const b = await X.categories(store, { fetchImpl, now: NOW });
  assert.deepEqual(b, a);
  assert.equal(fetchImpl.calls.length, 1, '命中缓存');
});

test('catalogue：PC 分类专辑（分组精选 / 子分类二选一）、封面归一化、分页与参数校验', async () => {
  X._internals.resetState();
  const store = memStore();
  const fetchImpl = makeFetch(() => jsonRes({
    ret: 200,
    data: {
      pageNum: 1, pageSize: 2, total: 5,
      albums: [
        { albumId: 11, albumTitle: '书一', albumUserNickName: '主播甲', albumCoverPath: 'storages/a/b.jpg', albumTrackCount: 12, albumPlayCount: 3456, isPaid: false, isFinished: 2 },
        { albumId: 12, albumTitle: '书二', albumUserNickName: '主播乙', albumCoverPath: 'group1/M00/x.jpg', albumTrackCount: '8', albumPlayCount: 10, isPaid: true },
        { albumId: 11, albumTitle: '重复', albumUserNickName: '主播甲' },
        { albumId: 13, albumTitle: '已删', isDeleted: true }
      ]
    }
  }));
  const r = await X.catalogue(store, { groupId: 9, sort: 2, page: 1, pageSize: 2 }, { fetchImpl, now: NOW });
  assert.equal(r.total, 5);
  assert.equal(r.hasMore, true);
  assert.equal(r.albums.length, 2);
  assert.equal(r.albums[0].cover, 'https://imagev2.xmcdn.com/storages/a/b.jpg');
  assert.equal(r.albums[1].cover, 'https://imagev2.xmcdn.com/group1/M00/x.jpg');
  assert.equal(r.albums[0].artist, '主播甲');
  assert.equal(r.albums[0].total, 12);
  assert.equal(r.albums[0].finished, true);
  assert.equal(r.albums[1].isPaid, true);
  let u = new URL(fetchImpl.calls[0].url);
  assert.equal(u.origin + u.pathname, 'https://pc.ximalaya.com/simple-revision-for-pc/metadata/v2/channel/albums');
  assert.equal(u.searchParams.get('groupId'), '9');
  assert.equal(u.searchParams.get('metadataValueId'), null);
  assert.equal(u.searchParams.get('sort'), '2');
  assert.equal(u.searchParams.get('pageNum'), '1');
  assert.equal(u.searchParams.get('pageSize'), '2');

  /* 子分类：只传 metadataValueId，不能连同 groupId 一起传（服务端会忽略过滤） */
  const s = await X.catalogue(store, { metaId: 10215, groupId: 9, sort: 1, page: 2, pageSize: 2 }, { fetchImpl, now: NOW });
  assert.equal(s.page, 2);
  assert.equal(s.hasMore, true, 'mock 未回传 pageSize，按请求的 pageSize=2 计算 total 5 > 2*2');
  u = new URL(fetchImpl.calls[1].url);
  assert.equal(u.searchParams.get('metadataValueId'), '10215');
  assert.equal(u.searchParams.get('groupId'), null, '子分类不传 groupId');
  assert.equal(u.searchParams.get('pageNum'), '2');

  /* 分组与子分类缓存键隔离 */
  const n = fetchImpl.calls.length;
  await X.catalogue(store, { groupId: 9, sort: 1, page: 2, pageSize: 2 }, { fetchImpl, now: NOW });
  assert.equal(fetchImpl.calls.length, n + 1);
  await X.catalogue(store, { metaId: 10215, sort: 1, page: 2, pageSize: 2 }, { fetchImpl, now: NOW });
  assert.equal(fetchImpl.calls.length, n + 1, '子分类缓存命中');

  await assert.rejects(X.catalogue(store, { groupId: 9, sort: 9 }, { fetchImpl, now: NOW }), (e) => e.code === 'invalid_sort');
  await assert.rejects(X.catalogue(store, { groupId: 9, page: 0 }, { fetchImpl, now: NOW }), (e) => e.code === 'invalid_page');
  await assert.rejects(X.catalogue(store, { sort: 1 }, { fetchImpl, now: NOW }), (e) => e.code === 'invalid_id');

  /* HTTP 兼容：?groupId=&categoryId=9 时 qp('groupId') 给空串，空串/0 不能挡住 categoryId 回退 */
  const n2 = fetchImpl.calls.length;
  const viaCat = await X.catalogue(store, { groupId: '', metaId: '', categoryId: 9, sort: 1, page: 1, pageSize: 2 }, { fetchImpl, now: NOW });
  assert.equal(viaCat.total, 5);
  u = new URL(fetchImpl.calls[n2].url);
  assert.equal(u.searchParams.get('groupId'), '9');
  assert.equal(u.searchParams.get('metadataValueId'), null);
  const viaMeta = await X.catalogue(store, { groupId: '', metaId: '', metadataValueId: 10215, sort: 1, page: 1, pageSize: 2 }, { fetchImpl, now: NOW });
  assert.equal(viaMeta.total, 5);
  u = new URL(fetchImpl.calls[n2 + 1].url);
  assert.equal(u.searchParams.get('metadataValueId'), '10215');
  assert.equal(u.searchParams.get('groupId'), null);
});

test('home：pageId 隔离缓存、tabId 透传、pageTab 默认选首个 tab、非法参数拒绝', async () => {
  X._internals.resetState();
  const store = memStore();
  let subCalls = 0;
  const modCalls = [];
  const fetchImpl = makeFetch((url) => {
    if (url.indexOf('/lite-mobile/index/v1/subPages/') >= 0) {
      subCalls++;
      return jsonRes({ ret: 0, data: { subPages: [
        { pageId: 1, title: '推荐', categoryId: 0 },
        { pageId: 2, title: '小说', categoryId: 5 },
        { pageId: 3, title: '儿童', categoryId: 9 }
      ] } });
    }
    if (url.indexOf('/lite-mobile/index/v1/modules/') >= 0) {
      const u = new URL(url);
      const pid = Number(u.searchParams.get('pageId'));
      const tid = Number(u.searchParams.get('tabId')) || 0;
      modCalls.push({ pid: pid, tid: tid });
      if (pid === 2) {
        return jsonRes({ ret: 0, data: { modules: { list: [
          { moduleCode: 'contentPool', title: '小说精选', list: [{ albumId: 202, title: '小说A' }] }
        ] } } });
      }
      if (pid === 3) {
        const title = tid === 31 ? '推荐书单' : (tid === 32 ? '完结书单' : '全部书单');
        return jsonRes({ ret: 0, data: { modules: { list: [
          { moduleCode: 'pageTab', list: [{ tabId: 31, title: '推荐' }, { tabId: 32, title: '完结' }] },
          { moduleCode: 'contentPool', title: title, list: [{ albumId: 300 + tid, title: '书' + tid }] }
        ] } } });
      }
      return jsonRes({ ret: 0, data: { modules: { list: [
        { moduleCode: 'feedStream', title: '精彩推荐', list: [{ itemType: 'ALBUM', item: { albumId: 101, albumTitle: '推荐书' } }] }
      ] } } });
    }
    throw new Error('unexpected ' + url);
  });

  const r1 = await X.home(store, { fetchImpl, now: NOW });
  assert.equal(r1.pageId, 1);
  assert.equal(r1.channels.length, 3);
  assert.equal(r1.channels[1].categoryId, 5);
  assert.equal(r1.sections[0].title, '精彩推荐');
  assert.equal(r1.sections[0].albums[0].id, '101');

  const r2 = await X.home(store, { pageId: 2, fetchImpl, now: NOW });
  assert.equal(r2.pageId, 2, '回显请求的 pageId');
  assert.equal(r2.sections[0].title, '小说精选');
  assert.equal(r2.sections[0].albums[0].id, '202');

  /* 两个 pageId 缓存互不污染，重复请求命中缓存不再打上游 */
  const callsAfter2 = modCalls.length;
  const r2b = await X.home(store, { pageId: 2, fetchImpl, now: NOW });
  assert.equal(r2b.sections[0].title, '小说精选');
  const r1b = await X.home(store, { pageId: 1, fetchImpl, now: NOW });
  assert.equal(r1b.sections[0].title, '精彩推荐');
  assert.equal(modCalls.length, callsAfter2, '缓存命中');
  assert.equal(subCalls, 1, '频道列表单独缓存，所有频道共用一次请求');

  /* 有 pageTab 且未传 tabId：自动用第一个 tab 再取一次内容 */
  const r3 = await X.home(store, { pageId: 3, fetchImpl, now: NOW });
  assert.equal(r3.tabId, 31);
  assert.deepEqual(r3.tabs.map(function (t) { return t.id; }), [31, 32]);
  assert.equal(r3.sections[0].title, '推荐书单');
  assert.deepEqual(modCalls.slice(-2), [{ pid: 3, tid: 0 }, { pid: 3, tid: 31 }]);

  /* 指定 tabId：透传并单独缓存，响应保留完整 tabs */
  const r4 = await X.home(store, { pageId: 3, tabId: 32, fetchImpl, now: NOW });
  assert.equal(r4.tabId, 32);
  assert.equal(r4.sections[0].title, '完结书单');
  assert.equal(r4.tabs.length, 2);
  assert.deepEqual(modCalls[modCalls.length - 1], { pid: 3, tid: 32 });
  const n4 = modCalls.length;
  await X.home(store, { pageId: 3, tabId: 32, fetchImpl, now: NOW });
  assert.equal(modCalls.length, n4, 'tabId 缓存独立命中');

  await assert.rejects(X.home(store, { pageId: 'abc', fetchImpl, now: NOW }), (e) => e.code === 'invalid_page' && e.status === 400);
  await assert.rejects(X.home(store, { pageId: 2, tabId: -1, fetchImpl, now: NOW }), (e) => e.code === 'invalid_page' && e.status === 400);
});

test('album / albumTracks：跟随专辑默认顺序计算 isAsc 与集序号', async () => {
  X._internals.resetState();
  const store = memStore();
  const fetchImpl = makeFetch((url) => {
    if (url.indexOf('/mobile/v1/album/info') >= 0) {
      return jsonRes({ ret: 0, data: { albumId: 100, title: '专辑', nickname: '主播', coverLarge: 'https://imagev2.xmcdn.com/c.jpg', intro: '简介', tracks: 3, isRecordDesc: true, isPaid: false, uid: 9 } });
    }
    if (url.indexOf('/fmobile-album/album/rec/detail/') >= 0) {
      return jsonRes({ ret: 0, data: { album: { albumId: 100, coverLarge: 'https://imagev2.xmcdn.com/c.jpg' }, detail: { introRich: '富文本简介' }, anchor: { uid: 9, nickname: '主播', avatarPath: 'storages/av.jpg' } } });
    }
    if (url.indexOf('/mobile/v1/album/track/v2') >= 0) {
      return jsonRes({ ret: 0, data: { totalCount: 3, pageId: 1, pageSize: 2, list: [
        { trackId: 1001, title: '第1集', duration: 60, playUrl64: 'https://a.xmcdn.com/1.mp3', playtimes: 5 },
        { trackId: 1002, title: '第2集', duration: 70, playUrl64: 'https://a.xmcdn.com/2.mp3' }
      ] } });
    }
    throw new Error('unexpected ' + url);
  });
  const al = await X.album(store, { albumId: '100' }, { fetchImpl, now: NOW });
  assert.equal(al.title, '专辑');
  assert.equal(al.richIntro, '富文本简介');
  assert.equal(al.anchor.nickname, '主播');
  assert.equal(al.anchor.avatar, 'https://imagev2.xmcdn.com/storages/av.jpg');
  assert.equal(al.isRecordDesc, true);

  const tr = await X.albumTracks(store, { albumId: 100, page: 1, pageSize: 2 }, { fetchImpl, now: NOW });
  const q = new URL(fetchImpl.calls.filter((c) => c.url.indexOf('/mobile/v1/album/track/v2') >= 0)[0].url).searchParams;
  assert.equal(q.get('isAsc'), 'false');
  assert.equal(q.get('pageId'), '1');
  assert.equal(tr.total, 3);
  assert.equal(tr.hasMore, true);
  assert.equal(tr.ascending, true);
  assert.equal(tr.tracks[0].orderNo, 1);
  assert.equal(tr.tracks[1].orderNo, 2);
  assert.equal(tr.tracks[0].albumId, '100');
  assert.equal(tr.tracks[0].albumTitle, '专辑');
  assert.equal(tr.tracks[0].cover, 'https://imagev2.xmcdn.com/c.jpg');
  assert.equal(tr.tracks[0].hasAudio, true);

  const desc = await X.albumTracks(store, { albumId: 100, page: 1, pageSize: 2, asc: false }, { fetchImpl, now: NOW });
  const q2 = new URL(fetchImpl.calls.filter((c) => c.url.indexOf('/mobile/v1/album/track/v2') >= 0)[1].url).searchParams;
  assert.equal(q2.get('isAsc'), 'true');
  assert.equal(desc.tracks[0].orderNo, 3);
  assert.equal(desc.tracks[1].orderNo, 2);
});

test('album：详情接口只给 data.user / album.avatarPath 时也能拼出主播信息', async () => {
  X._internals.resetState();
  const store = memStore();
  const fetchImpl = makeFetch((url) => {
    if (url.indexOf('/mobile/v1/album/info') >= 0) {
      return jsonRes({ ret: 0, data: { albumId: 200, title: '专辑二', nickname: '主播二', coverLarge: 'https://imagev2.xmcdn.com/c2.jpg', tracks: 1 } });
    }
    if (url.indexOf('/fmobile-album/album/rec/detail/') >= 0) {
      return jsonRes({ ret: 0, data: { album: { albumId: 200, uid: 77, nickname: '主播二', avatarPath: 'storages/user.jpg' }, user: { uid: 77, nickname: '主播二', personDescribe: '主播简介', smallLogo: 'https://imagev2.xmcdn.com/logo.jpg' } } });
    }
    throw new Error('unexpected ' + url);
  });
  const al = await X.album(store, { albumId: '200' }, { fetchImpl, now: NOW });
  assert.equal(al.anchor.uid, '77');
  assert.equal(al.anchor.nickname, '主播二');
  assert.equal(al.anchor.avatar, 'https://imagev2.xmcdn.com/logo.jpg');
  assert.equal(al.anchor.intro, '主播简介');

  X._internals.resetState();
  const fetchImpl2 = makeFetch((url) => {
    if (url.indexOf('/mobile/v1/album/info') >= 0) {
      return jsonRes({ ret: 0, data: { albumId: 201, title: '专辑三', nickname: '主播三', coverLarge: 'https://imagev2.xmcdn.com/c3.jpg', tracks: 1 } });
    }
    if (url.indexOf('/fmobile-album/album/rec/detail/') >= 0) {
      return jsonRes({ ret: 0, data: { album: { albumId: 201, uid: 78, nickname: '主播三', avatarPath: 'storages/user3.jpg' } } });
    }
    throw new Error('unexpected ' + url);
  });
  const al2 = await X.album(store, { albumId: '201' }, { fetchImpl: fetchImpl2, now: NOW });
  assert.equal(al2.anchor.uid, '78');
  assert.equal(al2.anchor.nickname, '主播三');
  assert.equal(al2.anchor.avatar, 'https://imagev2.xmcdn.com/storages/user3.jpg');

  X._internals.resetState();
  const fetchImpl3 = makeFetch((url) => {
    if (url.indexOf('/mobile/v1/album/info') >= 0) {
      return jsonRes({ ret: 0, data: { albumId: 202, title: '专辑四', nickname: '主播四', coverLarge: 'https://imagev2.xmcdn.com/c4.jpg', tracks: 1 } });
    }
    if (url.indexOf('/fmobile-album/album/rec/detail/') >= 0) {
      return jsonRes({ ret: 0, data: { album: { albumId: 202 } } });
    }
    throw new Error('unexpected ' + url);
  });
  const al3 = await X.album(store, { albumId: '202' }, { fetchImpl: fetchImpl3, now: NOW });
  assert.equal(al3.anchor, null, '详情里连 uid/昵称/头像都没有时保持 null，由前端按 fallback 处理');
});

test('url：匿名取链按音质阶梯选择、解析过期时间、拒绝非 CDN 域名、不缓存', async () => {
  X._internals.resetState();
  const store = memStore();
  const encM4a = rawEncryptUrl('https://audio.xmcdn.com/m4a128.m4a?expires=1700003600');
  const fetchImpl = makeFetch(() => jsonRes({
    ret: 0,
    trackId: 2001, title: '声音', albumId: 100, albumTitle: '专辑', nickname: '主播', duration: 120,
    playUrl64: 'https://audio.xmcdn.com/64.mp3?expires=1700003600',
    playUrl32: 'https://audio.xmcdn.com/32.mp3',
    playUrlList: JSON.stringify([
      { type: 'm4a_128', url: encM4a },
      { type: 'm4a_24', url: 'https://audio.xmcdn.com/24.m4a' }
    ])
  }));
  const r = await X.url(store, { trackId: '2001' }, { fetchImpl, now: NOW });
  assert.equal(r.quality, 'm4a_128');
  assert.equal(r.url, 'https://audio.xmcdn.com/m4a128.m4a?expires=1700003600');
  assert.equal(r.expiresAt, 1700003600 * 1000 - 5000);
  assert.equal(r.track.trackId, '2001');
  const r64 = await X.url(store, { trackId: '2001', quality: 'mp3_64' }, { fetchImpl, now: NOW });
  assert.equal(r64.quality, 'mp3_64');
  assert.equal(r64.url, 'https://audio.xmcdn.com/64.mp3?expires=1700003600');
  const rBad = await X.url(store, { trackId: '2001', quality: 'm4a_24' }, { fetchImpl, now: NOW });
  assert.equal(rBad.quality, 'm4a_24');
  assert.equal(fetchImpl.calls.length, 3, 'url 不缓存');
  await assert.rejects(X.url(store, { trackId: '2001', quality: 'bad' }, { fetchImpl, now: NOW }), (e) => e.code === 'invalid_quality');

  const evil = makeFetch(() => jsonRes({
    ret: 0, trackId: 2002, playUrl64: 'https://evil.example.com/a.mp3'
  }));
  await assert.rejects(X.url(store, { trackId: '2002' }, { fetchImpl: evil, now: NOW }), (e) => e.code === 'no_audio');

  const paid = makeFetch(() => jsonRes({ ret: 0, trackId: 2003, isPaid: true }));
  await assert.rejects(X.url(store, { trackId: '2003' }, { fetchImpl: paid, now: NOW }), (e) => e.code === 'paid_content' && e.status === 403);

  const redirect = await X.url(store, { trackId: '2004' }, {
    fetchImpl: makeFetch(() => jsonRes({ ret: 0, trackId: 2004, playUrl64: 'http://mobile.ximalaya.com/mobile/redirect/free/play/2004/0' })),
    now: NOW
  });
  assert.equal(redirect.url, 'https://mobile.ximalaya.com/mobile/redirect/free/play/2004/0');
  await assert.rejects(X.url(store, { trackId: '2005' }, {
    fetchImpl: makeFetch(() => jsonRes({ ret: 0, trackId: 2005, playUrl64: 'https://mobile.ximalaya.com/mobile/redirect/free/play/2005/0?x=1' })),
    now: NOW
  }), (e) => e.code === 'no_audio');
});

test('url：登录态走加密 baseInfo（AES 请求体 + 解密响应），失效回退匿名', async () => {
  X._internals.resetState();
  const store = memStore();
  X._internals.saveCred(store, { uid: '888', token: 'tok8', deviceId: 'dev-8' }, { now: () => 1, secret: 'sec' });
  let attempts = 0;
  const fetchImpl = makeFetch((url, init) => {
    if (url.indexOf('/fmobile-track/fmobile/track/v2/baseInfo') >= 0) {
      attempts++;
      if (attempts === 1) return jsonRes({}, 401);
      const req = JSON.parse(init.body);
      const decoded = JSON.parse(XC.decrypt(req.data.data, XC.PLAY_KEY));
      assert.equal(decoded.trackId, '3001');
      assert.equal(decoded.device, 'android');
      const info = {
        trackId: 3001, title: '登录态声音', albumId: 9, albumTitle: '专辑', duration: 30,
        playUrlList: [{ type: 'm4a_64', url: 'https://audio.xmcdn.com/login.m4a?e=1700007200' }]
      };
      return jsonRes({ ret: 0, data: XC.encrypt({ trackInfo: info }, XC.PLAY_KEY) });
    }
    if (url.indexOf('/mobile/track/3001') >= 0) {
      return jsonRes({ ret: 0, trackId: 3001, title: '匿名声音', duration: 30, playUrl64: 'https://audio.xmcdn.com/anon.mp3' });
    }
    throw new Error('unexpected ' + url);
  });
  const r1 = await X.url(store, { trackId: '3001' }, { fetchImpl, secret: 'sec', now: NOW, sleep: () => Promise.resolve() });
  assert.equal(r1.quality, 'mp3_64', '首次凭据失效回退匿名');
  assert.match(fetchImpl.calls[0].headers['x-tk'], /^TAC/);

  X._internals.resetState();
  X._internals.saveCred(store, { uid: '888', token: 'tok8', deviceId: 'dev-8' }, { now: () => 1, secret: 'sec' });
  const fetchImpl2 = makeFetch((url, init) => {
    if (url.indexOf('/fmobile-track/fmobile/track/v2/baseInfo') >= 0) {
      const info = {
        trackId: 3001, title: '登录态声音', albumId: 9, albumTitle: '专辑', duration: 30,
        playUrlList: [{ type: 'm4a_64', url: 'https://audio.xmcdn.com/login.m4a?e=1700007200' }]
      };
      return jsonRes({ ret: 0, data: XC.encrypt({ trackInfo: info }, XC.PLAY_KEY) });
    }
    if (url.indexOf('/mobile/track/3001') >= 0) {
      return jsonRes({ ret: 0, trackId: 3001, title: '匿名声音', duration: 30, playUrl64: 'https://audio.xmcdn.com/anon.mp3' });
    }
    throw new Error('unexpected ' + url);
  });
  const prev = X._internals.saveCred(store, { uid: '888', token: 'tok8', deviceId: 'dev-8' }, { now: () => 1, secret: 'sec' });
  const r2 = await X.url(store, { trackId: '3001' }, { fetchImpl: fetchImpl2, secret: 'sec', now: NOW, sleep: () => Promise.resolve() });
  /* 上一次 401 已经把凭据标记失效；重新保存后恢复 */
  assert.ok(prev);
  assert.equal(r2.quality, 'm4a_64');
  assert.equal(r2.url, 'https://audio.xmcdn.com/login.m4a?e=1700007200');
  assert.equal(r2.track.title, '登录态声音');
});

test('search：all 三栏解析、单栏 kind、关键词与分页校验', async () => {
  X._internals.resetState();
  const store = memStore();
  const fetchImpl = makeFetch(() => jsonRes({
    ret: 200,
    data: { result: {
      album: { response: { numFound: 2, docs: [
        { albumId: 21, title: '搜索专辑', nickname: '主播', coverLarge: 'https://imagev2.xmcdn.com/a.jpg', trackCount: 9, playCount: 100 }
      ] } },
      track: { response: { numFound: 1, docs: [
        { id: 31, albumId: 21, albumTitle: '搜索专辑', title: '搜索声音', nickname: '主播', duration: 99, coverSmall: 'https://imagev2.xmcdn.com/s.jpg', playtimes: 7 }
      ] } },
      user: { response: { numFound: 1, docs: [
        { uid: 41, nickname: '主播甲', smallPic: 'https://imagev2.xmcdn.com/u.jpg', tracks_counts: 5, followers_counts: 6, album_counts: 7, description: '介绍', isVerified: true }
      ] } }
    } }
  }));
  const r = await X.search(store, { q: ' 测试 ', kind: 'all', page: 1 }, { fetchImpl, now: NOW });
  assert.equal(r.total, 4);
  assert.equal(r.albums.length, 1);
  assert.equal(r.albums[0].id, '21');
  assert.equal(r.tracks.length, 1);
  assert.equal(r.tracks[0].id, '31');
  assert.equal(r.tracks[0].title, '搜索声音');
  assert.equal(r.anchors.length, 1);
  assert.equal(r.anchors[0].uid, '41');
  assert.equal(r.anchors[0].followersCount, 6);
  const q = new URL(fetchImpl.calls[0].url).searchParams;
  assert.equal(q.get('kw'), '测试');
  assert.equal(q.get('core'), 'all');
  assert.equal(q.get('device'), 'iPhone');
  await assert.rejects(X.search(store, { q: '' }, { fetchImpl, now: NOW }), (e) => e.code === 'invalid_search');
  await assert.rejects(X.search(store, { q: 'a', page: 0 }, { fetchImpl, now: NOW }), (e) => e.code === 'invalid_page');
});

test('search：单类型顶层 response 与线上蛇形字段映射', async () => {
  X._internals.resetState();
  const store = memStore();
  const fetchImpl = makeFetch((url) => {
    const core = new URL(url).searchParams.get('core');
    if (core === 'album') {
      return jsonRes({ ret: 200, data: { result: { response: { numFound: 2, docs: [
        { id: 20665610, title: '三国演义（115回）', nickname: '单田芳评书', cover_path: '//imagev2.xmcdn.com/a.jpg', play: 389994309, tracks: 116, is_paid: false }
      ] } } } });
    }
    if (core === 'track') {
      return jsonRes({ ret: 200, data: { result: { response: { numFound: 1, docs: [
        { id: 914505412, title: '第101集 三国演义', nickname: '保林叔叔讲故事', album_id: 25171945, album_title: '保林叔叔讲《三国演义》', cover_path: 'https://imagev2.xmcdn.com/t.jpg', count_play: 141354, duration: 164, is_paid: true }
      ] } } } });
    }
    if (core === 'user') {
      return jsonRes({ ret: 200, data: { result: { response: { numFound: 1, docs: [
        { uid: 108591351, nickname: '主播甲', smallPic: '//imagev2.xmcdn.com/u.jpg', isVerified: true, tracks_counts: 5, followers_counts: 6, album_counts: 7 }
      ] } } } });
    }
    throw new Error('unexpected ' + url);
  });
  const a = await X.search(store, { q: '三国演义', kind: 'album' }, { fetchImpl, now: NOW });
  assert.equal(a.albums.length, 1);
  assert.equal(a.albums[0].id, '20665610');
  assert.equal(a.albums[0].cover, 'https://imagev2.xmcdn.com/a.jpg');
  assert.equal(a.albums[0].playCount, 389994309);
  assert.equal(a.albums[0].total, 116);
  assert.equal(a.totals.album, 2);
  const t = await X.search(store, { q: '三国演义', kind: 'track' }, { fetchImpl, now: NOW });
  assert.equal(t.tracks.length, 1);
  assert.equal(t.tracks[0].albumId, '25171945');
  assert.equal(t.tracks[0].albumTitle, '保林叔叔讲《三国演义》');
  assert.equal(t.tracks[0].cover, 'https://imagev2.xmcdn.com/t.jpg');
  assert.equal(t.tracks[0].playCount, 141354);
  assert.equal(t.tracks[0].isPaid, true);
  const u = await X.search(store, { q: '三国演义', kind: 'user' }, { fetchImpl, now: NOW });
  assert.equal(u.anchors.length, 1);
  assert.equal(u.anchors[0].followersCount, 6);
  assert.equal(u.anchors[0].albumsCount, 7);
  assert.equal(u.anchors[0].verified, true);
});

test('search：all 兼容 result[kind].docs 直出与蛇形字段', async () => {
  X._internals.resetState();
  const store = memStore();
  const fetchImpl = makeFetch(() => jsonRes({
    ret: 200,
    data: { result: {
      album: { numFound: 1, docs: [
        { id: 20665610, title: '直出专辑', nickname: '主播', cover_path: 'https://imagev2.xmcdn.com/a.jpg', play: 389994309, tracks: 116 }
      ] },
      track: { numFound: 1, docs: [
        { id: 914505412, title: '直出声音', nickname: '主播', album_id: 20665610, album_title: '直出专辑', count_play: 141354, duration: 164 }
      ] },
      user: { numFound: 1, docs: [
        { uid: 108591351, nickname: '直出主播', smallPic: 'https://imagev2.xmcdn.com/u.jpg', isVerified: true, tracks_counts: 5, followers_counts: 6, album_counts: 7 }
      ] }
    } }
  }));
  const r = await X.search(store, { q: '直出', kind: 'all' }, { fetchImpl, now: NOW });
  assert.equal(r.total, 3);
  assert.equal(r.albums[0].cover, 'https://imagev2.xmcdn.com/a.jpg');
  assert.equal(r.albums[0].playCount, 389994309);
  assert.equal(r.tracks[0].albumTitle, '直出专辑');
  assert.equal(r.tracks[0].playCount, 141354);
  assert.equal(r.anchors[0].followersCount, 6);
});

test('hotwords：线上无 ret 结构可解析，异常 ret 仍拒绝', async () => {
  X._internals.resetState();
  const store = memStore();
  const live = makeFetch(() => jsonRes({ hotWordResultList: [
    { word: '三国演义', display_word: '三国演义' }, { word: '米小圈', display_word: '米小圈' }
  ] }));
  const hw = await X.hotwords(store, { fetchImpl: live, now: NOW });
  assert.deepEqual(hw.map((x) => x.word), ['三国演义', '米小圈']);
  const bad = makeFetch(() => jsonRes({ ret: 500, msg: '服务异常' }));
  await assert.rejects(X.hotwords(store, { fetchImpl: bad, now: NOW, skipCache: true }), (e) => e.code === 'rejected' && e.apiCode === '500');
  const badNoRet = makeFetch(() => jsonRes({ msg: '服务异常', hotWordResultList: [] }));
  await assert.rejects(X.hotwords(store, { fetchImpl: badNoRet, now: NOW, skipCache: true }), (e) => e.code === 'rejected');
});

test('ranking / hotwords / related：归一化', async () => {
  X._internals.resetState();
  const store = memStore();
  const fetchImpl = makeFetch((url) => {
    if (url.indexOf('/simple-revision-for-pc/rank/v4/rankTabs') >= 0) {
      return jsonRes({ ret: 200, data: { tabLists: [
        { id: 1, name: '全站', position: 1, tabWraps: [
          { id: 1, name: '热播', position: 1, rankingId: 100006 }
        ] }
      ] } });
    }
    if (url.indexOf('/simple-revision-for-pc/rank/v4/element') >= 0) {
      return jsonRes({ ret: 200, data: { rankList: [
        { rankId: 100006, title: '热播榜', subtitle: '全站每日最热的专辑排名', count: 2, albums: [
          { id: 71, albumTitle: '榜一', anchorName: '主播', cover: 'https://imagev2.xmcdn.com/r.jpg', trackCount: 10, playCount: 999, description: 'd' }
        ] }
      ] } });
    }
    if (url.indexOf('/hotWordBillboard/list/2.0') >= 0) {
      return jsonRes({ ret: 200, hotWordResultList: [
        { word: '小说', display_word: '悬疑小说' }, { word: '   ' }, { word: '历史' }
      ] });
    }
    if (url.indexOf('/querySimilarAlbumList/') >= 0) {
      return jsonRes({ ret: 0, data: {
        recommendAlbumResult: { list: [
          { albumId: 81, albumTitle: '相关书', nickname: '主播', coverLarge: 'https://imagev2.xmcdn.com/x.jpg' },
          { albumId: 81, albumTitle: '重复' },
          { albumId: 82, adInfo: { x: 1 } }
        ] },
        anchorOtherAlbums: { list: [{ albumId: 83, albumTitle: '主播其他' }] }
      } });
    }
    throw new Error('unexpected ' + url);
  });
  const rk = await X.ranking(store, {}, { fetchImpl, now: NOW });
  assert.equal(rk.title, '热播榜');
  assert.equal(rk.subtitle, '全站每日最热的专辑排名');
  assert.equal(rk.categoryId, 1);
  assert.equal(rk.rankingId, 100006);
  assert.equal(rk.albums.length, 1);
  assert.equal(rk.albums[0].title, '榜一');
  assert.equal(rk.albums[0].playCount, 999);
  assert.equal(rk.albums[0].isRanking, true);
  const hw = await X.hotwords(store, { fetchImpl, now: NOW });
  assert.deepEqual(hw, [{ word: '小说', displayWord: '悬疑小说' }, { word: '历史', displayWord: '历史' }]);
  const rel = await X.related(store, { albumId: '100' }, { fetchImpl, now: NOW });
  assert.equal(rel.recommendations.length, 1);
  assert.equal(rel.recommendations[0].id, '81');
  assert.equal(rel.anchorAlbums[0].id, '83');
});

test('ranking 两级分类：rankTabs 给一级分类及各自 tabWraps，element 按 rankingId 取榜；非法分类/榜单拒绝', async () => {
  X._internals.resetState();
  const store = memStore();
  const fetchImpl = makeFetch((url) => {
    if (url.indexOf('/simple-revision-for-pc/rank/v4/rankTabs') >= 0) {
      return jsonRes({ ret: 200, data: { tabLists: [
        { id: 5, name: '儿童', position: 2, tabWraps: [
          { id: 287, name: '完结', position: 2, rankingId: 100351 },
          { id: 1, name: '热播', position: 1, rankingId: 100092 },
          { id: 153, name: '新品', position: 3, rankingId: 100283 }
        ] },
        { id: 1, name: '全站', position: 1, tabWraps: [
          { id: 1, name: '热播', position: 1, rankingId: 100006 },
          { id: 287, name: '完结', position: 2, rankingId: 100271 }
        ] },
        { id: 3, name: '音乐', position: 3, tabWraps: [
          { id: 9, name: '助眠放松', position: 1, rankingId: 100500 }
        ] }
      ] } });
    }
    if (url.indexOf('/simple-revision-for-pc/rank/v4/element') >= 0) {
      const rid = new URL(url).searchParams.get('rankingId');
      const title = rid === '100092' ? '儿童总榜' : (rid === '100283' ? '儿童新品榜' : (rid === '100500' ? '音乐助眠榜' : (rid === '100351' ? '儿童完结榜' : '热播榜')));
      return jsonRes({ ret: 200, data: { rankList: [
        { rankId: Number(rid), title: title, subtitle: '', albums: [
          { id: rid === '100283' ? 72 : 71, albumTitle: '榜一-' + rid, anchorName: '主播', trackCount: 10, playCount: 999 }
        ] }
      ] } });
    }
    throw new Error('unexpected ' + url);
  });
  const all = await X.ranking(store, {}, { fetchImpl, now: NOW });
  assert.deepEqual(all.categories, [
    { id: 1, title: '全站', tabs: [
      { id: 1, title: '热播', rankingId: 100006 },
      { id: 287, title: '完结', rankingId: 100271 }
    ] },
    { id: 5, title: '儿童', tabs: [
      { id: 1, title: '热播', rankingId: 100092 },
      { id: 287, title: '完结', rankingId: 100351 },
      { id: 153, title: '新品', rankingId: 100283 }
    ] },
    { id: 3, title: '音乐', tabs: [
      { id: 9, title: '助眠放松', rankingId: 100500 }
    ] }
  ], '一级分类按 position 排序，二级 tabWraps 按 position 排序');
  assert.equal(all.categoryId, 1);
  assert.equal(all.rankingId, 100006);
  assert.equal(all.title, '热播榜');
  const tabsCall = fetchImpl.calls[0];
  const tu = new URL(tabsCall.url);
  assert.equal(tu.origin + tu.pathname, 'https://pc.ximalaya.com/simple-revision-for-pc/rank/v4/rankTabs');
  assert.equal(tu.searchParams.get('sceneId'), '1');
  assert.equal(tabsCall.headers['Cookie'], undefined, 'PC 榜单接口不带登录态');

  /* 只传一级分类：取该分类首个二级榜单 */
  const kids = await X.ranking(store, { categoryId: 5 }, { fetchImpl, now: NOW });
  assert.equal(kids.categoryId, 5);
  assert.equal(kids.rankingId, 100092);
  assert.equal(kids.title, '儿童总榜');
  assert.equal(kids.albums[0].id, '71');

  /* 传一级 + 二级：按 rankingId 拉对应榜单 */
  const fresh = await X.ranking(store, { categoryId: 5, rankingId: 100283 }, { fetchImpl, now: NOW });
  assert.equal(fresh.rankingId, 100283);
  assert.equal(fresh.title, '儿童新品榜');
  assert.equal(fresh.albums[0].id, '72');
  const eu = new URL(fetchImpl.calls[fetchImpl.calls.length - 1].url);
  assert.equal(eu.origin + eu.pathname, 'https://pc.ximalaya.com/simple-revision-for-pc/rank/v4/element');
  assert.equal(eu.searchParams.get('rankingId'), '100283');
  assert.equal(eu.searchParams.get('rankingId').indexOf(','), -1, '一次只查一个 rankingId');

  /* 只传 rankingId：自动归到所属一级分类 */
  const music = await X.ranking(store, { rankingId: 100500 }, { fetchImpl, now: NOW });
  assert.equal(music.categoryId, 3);
  assert.equal(music.title, '音乐助眠榜');

  /* 缓存：rankTabs 只拉一次，element 按 rankingId 隔离 */
  const n = fetchImpl.calls.length;
  await X.ranking(store, { categoryId: 5, rankingId: 100283 }, { fetchImpl, now: NOW });
  assert.equal(fetchImpl.calls.length, n, '同 rankingId 命中缓存');
  await X.ranking(store, { categoryId: 5, rankingId: 100351 }, { fetchImpl, now: NOW });
  assert.equal(fetchImpl.calls.length, n + 1, '新 rankingId 只多拉一次 element，不重拉 rankTabs');

  await assert.rejects(X.ranking(store, { categoryId: 99 }, { fetchImpl, now: NOW }), (e) => e.code === 'invalid_ranking_category');
  await assert.rejects(X.ranking(store, { categoryId: 5, rankingId: 999999 }, { fetchImpl, now: NOW }), (e) => e.code === 'invalid_ranking_id');
  await assert.rejects(X.ranking(store, { categoryId: 5, rankingId: 100500 }, { fetchImpl, now: NOW }), (e) => e.code === 'invalid_ranking_id', 'rankingId 不属于该分类');
});

test('ranking：上游返回空 rankList（如播客热播榜/新锐榜）按空榜单处理，不报错', async () => {
  X._internals.resetState();
  const store = memStore();
  const fetchImpl = makeFetch((url) => {
    if (url.indexOf('/simple-revision-for-pc/rank/v4/rankTabs') >= 0) {
      return jsonRes({ ret: 200, data: { tabLists: [
        { id: 56, name: '播客', position: 1, tabWraps: [
          { id: 1, name: '热播榜', position: 1, rankingId: 100753 },
          { id: 2, name: '新锐榜', position: 2, rankingId: 100754 }
        ] }
      ] } });
    }
    if (url.indexOf('/simple-revision-for-pc/rank/v4/element') >= 0) {
      return jsonRes({ ret: 200, data: { rankList: [] } });
    }
    throw new Error('unexpected ' + url);
  });
  const hot = await X.ranking(store, { categoryId: 56, rankingId: 100753 }, { fetchImpl, now: NOW });
  assert.equal(hot.rankingId, 100753);
  assert.equal(hot.title, '热播榜');
  assert.deepEqual(hot.albums, []);
  const fresh = await X.ranking(store, { categoryId: 56, rankingId: 100754 }, { fetchImpl, now: NOW });
  assert.equal(fresh.title, '新锐榜');
  assert.deepEqual(fresh.albums, []);
});

test('ranking 专辑归一化：封面 imagev2、完结来自 isFinished/tagStr、评分 albumScore、去重', async () => {
  X._internals.resetState();
  const store = memStore();
  const fetchImpl = makeFetch((url) => {
    if (url.indexOf('/simple-revision-for-pc/rank/v4/rankTabs') >= 0) {
      return jsonRes({ ret: 200, data: { tabLists: [
        { id: 5, name: '儿童', position: 1, tabWraps: [
          { id: 1, name: '热播', position: 1, rankingId: 100092 }
        ] }
      ] } });
    }
    if (url.indexOf('/simple-revision-for-pc/rank/v4/element') >= 0) {
      return jsonRes({ ret: 200, data: { rankList: [
        { rankId: 100092, title: '儿童总榜', albums: [
          { id: 73772901, albumTitle: '李哪吒上学记', anchorName: '东海小学广播站', cover: 'storages/b9/a.jpeg',
            trackCount: 498, playCount: 2752399154, isFinished: 1, tagStr: '', albumScore: '9.0', salePoint: '专辑播放量超27.5亿' },
          { id: 73772902, albumTitle: '完结书', anchorName: '主播乙', cover: 'group12/M00/c.jpg',
            trackCount: 50, playCount: 100, isFinished: 2, tagStr: '完结' },
          { id: 73772903, albumTitle: '带标签完结', anchorName: '主播丙', isFinished: 0, tagStr: '完结' },
          { id: 73772901, albumTitle: '重复行', anchorName: '主播' }
        ] }
      ] } });
    }
    throw new Error('unexpected ' + url);
  });
  const r = await X.ranking(store, { categoryId: 5 }, { fetchImpl, now: NOW });
  assert.equal(r.albums.length, 3, '同 id 去重');
  const a = r.albums[0];
  assert.equal(a.id, '73772901');
  assert.equal(a.title, '李哪吒上学记');
  assert.equal(a.artist, '东海小学广播站');
  assert.equal(a.cover, 'https://imagev2.xmcdn.com/storages/b9/a.jpeg');
  assert.equal(a.total, 498);
  assert.equal(a.playCount, 2752399154);
  assert.equal(a.score, 9);
  assert.equal(a.finished, false);
  assert.equal(a.tag, '');
  assert.equal(a.salePoint, '专辑播放量超27.5亿');
  assert.equal(r.albums[1].cover, 'https://imagev2.xmcdn.com/group12/M00/c.jpg');
  assert.equal(r.albums[1].finished, true, 'isFinished=2 视为完结');
  assert.equal(r.albums[1].tag, '完结');
  assert.equal(r.albums[2].finished, true, 'tagStr 精确等于完结视为完结');
});

test('ranking：完结只认 isFinished=2 或 tagStr 精确「完结」；缓存不重复携带分类树；默认取首个分类', async () => {
  X._internals.resetState();
  const store = memStore();
  const fetchImpl = makeFetch((url) => {
    if (url.indexOf('/simple-revision-for-pc/rank/v4/rankTabs') >= 0) {
      return jsonRes({ ret: 200, data: { tabLists: [
        { id: 9, name: '新分类', position: 1, tabWraps: [{ id: 1, name: '热播', position: 1, rankingId: 200001 }] },
        { id: 2, name: '旧分类', position: 2, tabWraps: [{ id: 1, name: '热播', position: 1, rankingId: 200002 }] }
      ] } });
    }
    if (url.indexOf('/simple-revision-for-pc/rank/v4/element') >= 0) {
      const rid = new URL(url).searchParams.get('rankingId');
      return jsonRes({ ret: 200, data: { rankList: [
        { rankId: Number(rid), title: '榜-' + rid, albums: [
          { id: 1, albumTitle: 'a', isFinished: 0, tagStr: '未完结' },
          { id: 2, albumTitle: 'b', isFinished: 0, tagStr: '即将完结' },
          { id: 3, albumTitle: 'c', isFinished: 0, tagStr: '完结' },
          { id: 4, albumTitle: 'd', isFinished: 2, tagStr: '' }
        ] }
      ] } });
    }
    throw new Error('unexpected ' + url);
  });
  /* 不带 categoryId：取排序后的第一个一级分类（不再写死 id=1），并取首个子榜单 */
  const first = await X.ranking(store, {}, { fetchImpl, now: NOW });
  assert.equal(first.categoryId, 9);
  assert.equal(first.rankingId, 200001);
  assert.equal(first.albums[0].finished, false, '未完结不算完结');
  assert.equal(first.albums[1].finished, false, '即将完结不算完结');
  assert.equal(first.albums[2].finished, true, 'tagStr 精确完结算完结');
  assert.equal(first.albums[3].finished, true, 'isFinished=2 算完结');

  /* 缓存值只存榜单本体（不含 categories），返回时才拼上最新分类树；缓存命中不重拉 element */
  const cacheKeys = Array.from(X._internals.caches.keys());
  const rankKey = cacheKeys.filter(function (k) { return k.indexOf('ranking\x00pc:v3:200001') === 0; })[0];
  assert.ok(rankKey, '榜单缓存 key 存在');
  const cachedBody = X._internals.caches.get(rankKey).value;
  assert.equal(cachedBody.categories, undefined, '榜单缓存不嵌分类树');
  assert.ok(Array.isArray(cachedBody.albums));
  const n = fetchImpl.calls.length;
  const again = await X.ranking(store, { categoryId: 9, rankingId: 200001 }, { fetchImpl, now: NOW });
  assert.equal(fetchImpl.calls.length, n, '同榜单命中缓存');
  assert.equal(again.categories.length, 2, '返回时仍带完整分类树');
  assert.strictEqual(again.categories, first.categories, '分类树来自 rankTabs 缓存同一份');
});

test('个人数据：订阅列表/订阅（791 视为已订阅）/收藏/点赞/主页', async () => {
  X._internals.resetState();
  const store = memStore();
  X._internals.saveCred(store, { uid: '555', token: 'tok5', deviceId: 'dev-5' }, { now: () => 1, secret: 's' });
  const fetchImpl = makeFetch((url, init) => {
    if (url.indexOf('/fsubscribe-web/subscribe/comprehensive/rank/') >= 0) {
      return jsonRes({ ret: 0, data: { hasMore: true, albumResults: [
        { albumId: 61, albumTitle: '订阅书', nickname: '主播', albumCoverPath: 'storages/s.jpg', albumTrackCount: 5, unreadNum: 2, trackTitle: '最新一集', lastUpdateAt: 1700000000000 }
      ] } });
    }
    if (url.indexOf('/subscribe/album-subscribe/and/ask-anchor-info') >= 0) return jsonRes({ ret: 791 });
    if (url.indexOf('/subscribe/album/subscribe/delete') >= 0) return jsonRes({ ret: 0 });
    if (url.indexOf('/lite-mobile/like/v1/user-likes') >= 0) {
      return jsonRes({ ret: 0, data: { pageId: 1, pageSize: 2, maxPageId: 1, totalCount: 1, dataList: [
        { resourceType: 1, resourceId: 7001, albumId: 61, albumTitle: '订阅书', title: '喜欢的声音', nickname: '主播', duration: 33, coverSmall: 'https://imagev2.xmcdn.com/l.jpg', paid: false }
      ] } });
    }
    if (url.indexOf('/lite-mobile/like/v1/like') >= 0) return jsonRes({ ret: 0 });
    if (url.indexOf('/lite-mobile/like/v1/dislike') >= 0) return jsonRes({ ret: 0 });
    if (url.indexOf('/fmobile-user/homePage/') >= 0) {
      return jsonRes({ ret: 0, uid: 555, nickname: '我的号', mobileSmallLogo: '//imagev2.xmcdn.com/me.jpg', isVip: true, fansCount: 12 });
    }
    throw new Error('unexpected ' + url);
  });
  const o = { fetchImpl, secret: 's', now: NOW };
  const subs = await X.subscriptions(store, { page: 1, pageSize: 5 }, o);
  assert.equal(subs.items.length, 1);
  assert.equal(subs.items[0].album.title, '订阅书');
  assert.equal(subs.items[0].latestTitle, '最新一集');
  assert.equal(subs.items[0].unreadCount, 2);
  assert.equal(subs.hasMore, true);
  const sub1 = await X.subscribe(store, { albumId: '61', on: true }, o);
  assert.equal(sub1.subscribed, true);
  assert.equal(sub1.already, true);
  const post1 = fetchImpl.calls.filter((c) => c.url.indexOf('ask-anchor-info') >= 0)[0];
  assert.equal(post1.method, 'POST');
  assert.equal(post1.body, 'albumId=61');
  assert.equal(post1.headers['Content-Type'], 'application/x-www-form-urlencoded');
  const sub2 = await X.subscribe(store, { albumId: '61', on: false }, o);
  assert.equal(sub2.subscribed, false);
  const likes = await X.likes(store, { page: 1, pageSize: 2 }, o);
  assert.equal(likes.items.length, 1);
  assert.equal(likes.items[0].id, '7001');
  assert.equal(likes.items[0].title, '喜欢的声音');
  const lk = await X.like(store, { trackId: '7001', albumId: '61', on: true }, o);
  assert.equal(lk.liked, true);
  const lk2 = await X.like(store, { trackId: '7001', albumId: '61', on: false }, o);
  assert.equal(lk2.liked, false);
  const prof = await X.profile(store, o);
  assert.equal(prof.nickname, '我的号');
  assert.equal(prof.avatar, 'https://imagev2.xmcdn.com/me.jpg');
  assert.equal(prof.vip, true);
  assert.equal(prof.fans, 12);
});

test('updates：订阅专辑最新章节聚合，未读优先、去重、单专辑失败容错与 limit', async () => {
  X._internals.resetState();
  const store = memStore();
  X._internals.saveCred(store, { uid: '555', token: 'tok5', deviceId: 'dev-5' }, { now: () => 1, secret: 's' });
  const trackCalls = [];
  const fetchImpl = makeFetch((url) => {
    if (url.indexOf('/fsubscribe-web/subscribe/comprehensive/rank/') >= 0) {
      return jsonRes({ ret: 0, data: { hasMore: false, albumResults: [
        { albumId: 61, albumTitle: '未读书', nickname: '主播A', albumCoverPath: 'storages/a.jpg', unreadNum: 2, lastUpdateAt: 1700000000000 },
        { albumId: 62, albumTitle: '未读二', nickname: '主播B', albumCoverPath: 'storages/b.jpg', unreadNum: 1, lastUpdateAt: 1699900000 },
        { albumId: 63, albumTitle: '已读', nickname: '主播C', albumCoverPath: 'storages/c.jpg', unreadNum: 0, lastUpdateAt: 1700000900000 }
      ] } });
    }
    if (url.indexOf('/mobile/v1/album/track/v2') >= 0) {
      const u = new URL(url);
      const aid = u.searchParams.get('albumId');
      trackCalls.push({ albumId: aid, pageSize: u.searchParams.get('pageSize'), isAsc: u.searchParams.get('isAsc') });
      if (aid === '61') {
        return jsonRes({ ret: 0, data: { totalCount: 10, list: [
          { trackId: 9101, title: '新1', duration: 120, createdAt: 1700000500000, orderNo: 10 },
          { trackId: 9101, title: '新1 重复', duration: 120, createdAt: 1700000500000, orderNo: 10 },
          { trackId: 9102, title: '旧1', duration: 100, createdAt: 1699000000000, orderNo: 9 }
        ] } });
      }
      if (aid === '62') {
        return jsonRes({ ret: 0, data: { totalCount: 1, list: [
          { trackId: 9201, title: '新2', duration: 60, createdAt: 1700000700000, orderNo: 1 }
        ] } });
      }
      return jsonRes({ ret: 500, msg: 'album error' });
    }
    throw new Error('unexpected ' + url);
  });
  const o = { fetchImpl, secret: 's', now: NOW };
  const r = await X.updates(store, { limit: 30 }, o);
  assert.deepEqual(r.items.map((x) => x.trackId), ['9201', '9101', '9102'], '按章节时间倒序，重复 trackId 去重，失败专辑被跳过');
  const first = r.items[1];
  assert.equal(first.albumTitle, '未读书');
  assert.equal(first.albumId, '61');
  assert.equal(first.artist, '主播A');
  assert.equal(first.duration, 120);
  assert.equal(first.unreadCount, 2);
  assert.ok(first.cover.indexOf('storages/a.jpg') >= 0);
  assert.ok(first.createdAt > 0);
  const call61 = trackCalls.filter((c) => c.albumId === '61')[0];
  assert.equal(call61.pageSize, '3');
  assert.equal(call61.isAsc, 'false');

  const limited = await X.updates(store, { limit: 2 }, o);
  assert.deepEqual(limited.items.map((x) => x.trackId), ['9201', '9101'], 'limit 截断');
  const badLimit = await X.updates(store, { limit: 999 }, o);
  assert.equal(badLimit.items.length, 3, 'limit 过大按上限夹紧，不改变结果条数');

  /* 所有专辑拉取都失败时明确报错，而不是返回空列表让前端误判「没有更新」 */
  const allFail = makeFetch((url) => {
    if (url.indexOf('/fsubscribe-web/subscribe/comprehensive/rank/') >= 0) {
      return jsonRes({ ret: 0, data: { hasMore: false, albumResults: [
        { albumId: 61, albumTitle: '未读书', nickname: '主播A', albumCoverPath: 'storages/a.jpg', unreadNum: 2, lastUpdateAt: 1700000000000 }
      ] } });
    }
    if (url.indexOf('/mobile/v1/album/track/v2') >= 0) return jsonRes({ ret: 500, msg: 'album error' });
    throw new Error('unexpected ' + url);
  });
  await assert.rejects(X.updates(store, {}, { fetchImpl: allFail, secret: 's', now: NOW }), (e) => e.code === 'network');

  await assert.rejects(X.updates(store, {}, { fetchImpl, now: NOW }), (e) => e.code === 'login_required');
});

test('history：分页拉取、去重取新、剔除删除/无效行；historySync 签名与确认', async () => {
  X._internals.resetState();
  const store = memStore();
  X._internals.saveCred(store, { uid: '555', token: 'tok5', deviceId: 'dev-5' }, { now: () => 1, secret: 's' });
  let pageCalls = 0;
  const fetchImpl = makeFetch((url, init) => {
    if (url.indexOf('/nyx/v1/history/query/android') >= 0) {
      pageCalls++;
      if (pageCalls === 1) {
        return jsonRes({ ret: 0, data: JSON.stringify({ hasMore: true, listenModels: [
          { type: 1, deleteTime: 0, childId: 8001, itemId: 9001, childTitle: '第一章', itemTitle: '书', itemCoverUrl: 'https://imagev2.xmcdn.com/h.jpg', breakSecond: 30, length: 100, endedAt: 1700000000000 },
          { type: 1, deleteTime: 0, childId: 8002, itemId: 9001, childTitle: '已删', breakSecond: 1, length: 10, endedAt: 1700000001000, deleteTime: 5 }
        ] }) });
      }
      return jsonRes({ ret: 0, data: { hasMore: false, listenModels: [
        { type: 1, deleteTime: 0, childId: 8001, itemId: 9001, childTitle: '第一章新', itemTitle: '书', breakSecond: 80, length: 100, endedAt: 1700000500000 },
        { type: 9, deleteTime: 0, childId: 8003, itemId: 9002, childTitle: '二', itemTitle: '书二', breakSecond: 5, length: 50, endedAt: 1700000600000 }
      ] } });
    }
    if (url.indexOf('/nyx/v1/history/merge/android') >= 0) {
      return jsonRes({ ret: 0, data: JSON.stringify({ syncPoint: 12345 }) });
    }
    throw new Error('unexpected ' + url);
  });
  const o = { fetchImpl, secret: 's', now: NOW };
  const h = await X.history(store, { page: 1, pageSize: 10 }, o);
  assert.equal(h.total, 2);
  assert.equal(h.items[0].trackId, '8003');
  assert.equal(h.items[1].trackId, '8001');
  assert.equal(h.items[1].position, 80);
  assert.equal(h.items[1].updatedAt, 1700000500);
  assert.equal(pageCalls, 2);
  assert.match(fetchImpl.calls[0].url, /uid=555/);
  const pg = await X.history(store, { page: 2, pageSize: 1 }, o);
  assert.equal(pg.items.length, 1);
  assert.equal(pg.hasMore, false);

  const sync = await X.historySync(store, { trackId: '8001', albumId: '9001', position: 80, duration: 100, startedAt: 1700000000000, endedAt: 1700000500000 }, o);
  assert.equal(sync.ok, true);
  assert.equal(sync.syncPoint, 12345);
  const mergeCall = fetchImpl.calls.filter((c) => c.url.indexOf('/history/merge/android') >= 0)[0];
  const form = new URLSearchParams(mergeCall.body);
  assert.ok(form.get('signature'));
  assert.equal(form.get('mergeRecords'), JSON.stringify([{ endedAt: '1700000500000', startedAt: '1700000000000', type: '1', itemId: '9001', childId: '8001', breakSecond: '80', direction: 0 }]));

  const bad = makeFetch(() => jsonRes({ ret: 0, data: { hasMore: false, listenModels: [] } }));
  const sig = X._internals.historySignature({ a: '1', B: 'x' });
  assert.match(sig, /^[0-9a-f]{32}$/);
  const failSync = makeFetch(() => jsonRes({ ret: 0, data: JSON.stringify({}) }));
  await assert.rejects(X.historySync(store, { trackId: '8001', albumId: '9001', position: 1 }, Object.assign({}, o, { fetchImpl: failSync })), (e) => e.code === 'history_unconfirmed');
  assert.ok(bad);
});

test('resolveStreamUrl：跟随 mobile 跳转并校验 CDN 落地地址；非 CDN 拒绝', async () => {
  X._internals.resetState();
  const store = memStore();
  let step = 0;
  const fetchImpl = makeFetch((url) => {
    step++;
    if (url.indexOf('/mobile/track/4001') >= 0) {
      return jsonRes({ ret: 0, trackId: 4001, playUrl64: 'https://mobile.ximalaya.com/mobile/redirect/free/play/4001/0' });
    }
    if (url.indexOf('mobile.ximalaya.com/mobile/redirect') >= 0) {
      return jsonRes({}, 302, { location: 'https://audio.xmcdn.com/final.mp3' });
    }
    throw new Error('unexpected ' + url);
  });
  const r = await X.resolveStreamUrl(store, { trackId: '4001' }, { fetchImpl, now: NOW });
  assert.equal(r.url, 'https://audio.xmcdn.com/final.mp3');
  assert.ok(step >= 2);
  assert.equal(X.isCdnAllowed('https://audio.xmcdn.com/a.mp3'), true);
  assert.equal(X.isCdnAllowed('https://evil.com/a.mp3'), false);
  assert.equal(X.isCdnAllowed('https://xmcdn.com.evil.com/a.mp3'), false);
});

function encDuration(text) {
  const c = nodeCrypto.createCipheriv('aes-128-ecb', XC.DURATION_KEY, null);
  const out = Buffer.concat([c.update(Buffer.from(text, 'utf8')), c.final()])
    .toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
  return out + '\n';
}

test('quota：config 活动签名、解密听时余额、newDevice 缺省与异常校验', async () => {
  X._internals.resetState();
  const store = memStore();
  await assert.rejects(X.quota(store, { now: NOW }), (e) => e.code === 'login_required');
  X._internals.saveCred(store, { uid: '777', token: 'tok7', deviceId: 'dev-7' }, { now: () => 1, secret: 'sec' });
  let mode = 'ok';
  const fetchImpl = makeFetch((url, init) => {
    assert.ok(url.indexOf('https://mobile.ximalaya.com/lite-mobile/audi/func/v1/config') === 0);
    assert.equal(init.method, 'POST');
    const body = JSON.parse(init.body);
    assert.equal(body.deviceId, 'dev-7');
    assert.equal(body.timestamp, String(NOW()));
    assert.equal(body.uid, undefined);
    assert.equal(body.signature, XC.activitySignature({ deviceId: 'dev-7', timestamp: String(NOW()), uid: '777' }));
    assert.match(init.headers['Cookie'], /1&_token=777&tok7/);
    if (mode === 'newdev') {
      return jsonRes({ ret: 0, data: { newDevice: encDuration('true|' + NOW()) } });
    }
    if (mode === 'stale') {
      return jsonRes({ ret: 0, data: {
        newDevice: encDuration('false|' + NOW()),
        availableListenDuration: encDuration('100|' + (NOW() - 200000))
      } });
    }
    if (mode === 'baddev') {
      return jsonRes({ ret: 0, data: { newDevice: encDuration('yes|' + NOW()) } });
    }
    if (mode === 'nulldur') {
      return jsonRes({ ret: 0, data: { newDevice: encDuration('true|' + NOW()), availableListenDuration: null } });
    }
    return jsonRes({ ret: 0, data: {
      newDevice: encDuration('false|' + NOW()),
      availableListenDuration: encDuration('3605|' + NOW())
    } });
  });
  const o = { fetchImpl, secret: 'sec', now: NOW };
  const q = await X.quota(store, o);
  assert.deepEqual(q, { remainingSeconds: 3605, newDevice: false, checkedAt: NOW() });
  mode = 'newdev';
  assert.deepEqual(await X.quota(store, o), { remainingSeconds: 0, newDevice: true, checkedAt: NOW() });
  mode = 'stale';
  await assert.rejects(X.quota(store, o), (e) => e.code === 'invalid_quota' && /过期/.test(e.message));
  mode = 'baddev';
  await assert.rejects(X.quota(store, o), (e) => e.code === 'invalid_quota' && /设备授权/.test(e.message));
  mode = 'nulldur';
  await assert.rejects(X.quota(store, o), (e) => e.code === 'invalid_quota' && /缺失或已过期/.test(e.message));
});

test('claim：奖励签名/票据载荷、success 语义、写请求不重放、成功刷新额度且串行执行', async () => {
  X._internals.resetState();
  const store = memStore();
  await assert.rejects(X.claim(store, { now: NOW }), (e) => e.code === 'login_required');
  X._internals.saveCred(store, { uid: '777', token: 'tok7', deviceId: 'dev-7' }, { now: () => 1, secret: 'sec' });
  let claimCalls = 0, quotaCalls = 0, active = 0, maxActive = 0;
  let claimResp = { ret: 0, data: { success: true } };
  let slow = false;
  const fetchImpl = makeFetch((url, init) => {
    if (url.indexOf('/lite-mobile/audi/func/v1/config') >= 0) {
      quotaCalls++;
      return jsonRes({ ret: 0, data: {
        newDevice: encDuration('false|' + NOW()),
        availableListenDuration: encDuration('7200|' + NOW())
      } });
    }
    if (url.indexOf('https://m.ximalaya.com/lite-earn/ting/welfare/rewardDuration/ts-') === 0) {
      claimCalls++;
      const body = JSON.parse(init.body);
      assert.match(body.requestId, /^[0-9a-f-]{36}$/);
      assert.equal(body.uid, 777);
      assert.equal(body.ts, NOW());
      assert.equal(body.signature, XC.rewardSignature(body.requestId, '777', body.ts));
      assert.match(body.ticket, /^TAC/);
      const payload = Buffer.from(body.ticket.slice(3).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
      assert.ok(payload.indexOf('b=lite&s=lite_time_reward&u=777') >= 0);
      assert.equal(init.headers['x-tk'], undefined);
      if (slow) {
        active++;
        maxActive = Math.max(maxActive, active);
        return new Promise(function (resolve) {
          setTimeout(function () { active--; resolve(jsonRes(claimResp)); }, 5);
        });
      }
      return jsonRes(claimResp);
    }
    throw new Error('unexpected ' + url);
  });
  const o = { fetchImpl, secret: 'sec', now: NOW };
  const r = await X.claim(store, o);
  assert.equal(r.ok, true);
  assert.deepEqual(r.quota, { remainingSeconds: 7200, newDevice: false, checkedAt: NOW() });
  assert.equal(claimCalls, 1);
  assert.equal(quotaCalls, 1);

  claimResp = { ret: 0, data: { success: false } };
  await assert.rejects(X.claim(store, o), (e) => e.code === 'reward_rejected');
  claimResp = { ret: 0, data: {} };
  await assert.rejects(X.claim(store, o), (e) => e.code === 'invalid_response');
  claimResp = { ret: 500, msg: 'x' };
  const beforeReject = claimCalls;
  await assert.rejects(X.claim(store, o), (e) => e.code === 'rejected');
  assert.equal(claimCalls, beforeReject + 1, '业务拒绝不重放');

  /* 上游 5xx：写请求不重放，转 uncertain 并提示不要重复领取 */
  claimResp = {};
  const beforeNet = claimCalls;
  const netFetch = makeFetch((url, init) => {
    if (url.indexOf('/lite-mobile/audi/func/v1/config') >= 0) return fetchImpl(url, init);
    claimCalls++;
    return jsonRes({}, 500);
  });
  await assert.rejects(X.claim(store, Object.assign({}, o, { fetchImpl: netFetch })),
    (e) => e.code === 'uncertain' && /不要重复领取/.test(e.message));
  assert.equal(claimCalls, beforeNet + 1);

  /* 并发领取串行执行（最多一个 POST 在途） */
  X._internals.resetState();
  X._internals.saveCred(store, { uid: '777', token: 'tok7', deviceId: 'dev-7' }, { now: () => 1, secret: 'sec' });
  claimResp = { ret: 0, data: { success: true } };
  slow = true;
  await Promise.all([X.claim(store, o), X.claim(store, o)]);
  assert.equal(maxActive, 1);

  /* 时钟为小数时时间戳向下取整，路径与载荷一致 */
  slow = false;
  X._internals.resetState();
  X._internals.saveCred(store, { uid: '777', token: 'tok7', deviceId: 'dev-7' }, { now: () => 1, secret: 'sec' });
  const rf = await X.claim(store, Object.assign({}, o, { now: function () { return NOW() + 0.9; } }));
  assert.equal(rf.ok, true);
  assert.equal(rf.quota.checkedAt, NOW() + 0.9);
});

test('资料解析：homePage 嵌套结构与 avatar_url 等字段都能取到头像/昵称', async () => {
  X._internals.resetState();
  const store = memStore();
  X._internals.saveCred(store, { uid: '4242', token: 'tok4', deviceId: 'dev-4' }, { now: () => 1, secret: 's' });
  let payload = { ret: 0, data: { userInfo: { uid: 4242, nickname: '嵌套用户', avatar_url: '//imagev2.xmcdn.com/a.jpg', isVip: false } } };
  const fetchImpl = makeFetch(() => jsonRes(payload));
  const o = { fetchImpl, secret: 's', now: NOW };

  let prof = await X.profile(store, o);
  assert.equal(prof.nickname, '嵌套用户');
  assert.equal(prof.avatar, 'https://imagev2.xmcdn.com/a.jpg');
  assert.equal(prof.uid, '4242');
  /* 资料补齐后回写凭据，status 直接带昵称/头像 */
  let st = X.status(store, { secret: 's' });
  assert.equal(st.avatar, 'https://imagev2.xmcdn.com/a.jpg');
  assert.equal(st.nickname, '嵌套用户');

  payload = { ret: 0, data: { profile: { user_id: 4242, nickName: '驼峰昵称', avatar_url: 'http://fdfs.xmcdn.com/storages/b.jpg', vip_type: 2 } } };
  prof = await X.profile(store, o);
  assert.equal(prof.nickname, '驼峰昵称');
  assert.equal(prof.avatar, 'https://fdfs.xmcdn.com/storages/b.jpg');
  assert.equal(prof.vip, true);
  st = X.status(store, { secret: 's' });
  assert.equal(st.vip, true);

  payload = { ret: 0, data: { account: { uid: 4242, nickname: '顶层账号', avatarUrl: 'https://imagev2.xmcdn.com/c.jpg' } } };
  prof = await X.profile(store, o);
  assert.equal(prof.nickname, '顶层账号');
  assert.equal(prof.avatar, 'https://imagev2.xmcdn.com/c.jpg');
  X._internals.resetState();
});

test('anchorProfile：uid 校验、字段归一化（评级取 anchorGrade、地区去重、头像补全）', async () => {
  X._internals.resetState();
  const store = memStore();
  const fetchImpl = makeFetch((url) => {
    if (url.indexOf('/revision/user/basic') >= 0) {
      return jsonRes({ ret: 200, data: {
        uid: 6364041, nickName: '简七读财', cover: '//imagev2.xmcdn.com/a.jpg',
        background: 'http://imagev2.xmcdn.com/bg.jpg', description: '  理财科普  ',
        personalDescription: '平台签约主播', logoType: 1, anchorGrade: 12, mvpGrade: 3,
        province: '上海', city: '徐汇区', fansCount: 258221, followingCount: 25, albumsCount: 14, tracksCount: 1576
      } });
    }
    throw new Error('unexpected ' + url);
  });
  const p = await X.anchorProfile(store, { uid: 6364041 }, { fetchImpl, now: NOW });
  assert.equal(p.uid, '6364041');
  assert.equal(p.nickname, '简七读财');
  assert.equal(p.level, 12, '评级取 anchorGrade 而非 mvpGrade');
  assert.equal(p.verified, true);
  assert.equal(p.verification, '平台签约主播');
  assert.equal(p.intro, '理财科普');
  assert.equal(p.location, '上海 · 徐汇区');
  assert.equal(p.avatar, 'https://imagev2.xmcdn.com/a.jpg');
  assert.equal(p.background, 'https://imagev2.xmcdn.com/bg.jpg');
  assert.equal(p.fans, 258221);
  assert.equal(p.albums, 14);
  assert.equal(p.tracks, 1576);

  /* 省市区重名只保留一次 */
  const f2 = makeFetch(() => jsonRes({ ret: 200, data: { uid: 2, nickName: 'A', province: '北京', city: '北京' } }));
  const p2 = await X.anchorProfile(memStore(), { uid: '2' }, { fetchImpl: f2, now: NOW });
  assert.equal(p2.location, '北京');

  /* uid 对不上 / 缺昵称 → invalid_anchor */
  const f3 = makeFetch(() => jsonRes({ ret: 200, data: { uid: 999, nickName: 'X' } }));
  await assert.rejects(X.anchorProfile(memStore(), { uid: '3' }, { fetchImpl: f3, now: NOW }), (e) => e.code === 'invalid_anchor');
  const f4 = makeFetch(() => jsonRes({ ret: 200, data: { uid: 4, nickName: '  ' } }));
  await assert.rejects(X.anchorProfile(memStore(), { uid: '4' }, { fetchImpl: f4, now: NOW }), (e) => e.code === 'invalid_anchor');
  await assert.rejects(X.anchorProfile(memStore(), { uid: '0' }, { fetchImpl: f2, now: NOW }), (e) => e.status === 400);
});

test('anchorAlbums：默认分页走 pc 端、最多播放全量排序、最新按创建时间排序', async () => {
  X._internals.resetState();
  const store = memStore();
  const albums = [
    { id: 11, title: '旧专辑', playCount: 100, anchorUid: 7, subTitle: '简介一' },
    { id: 12, title: '新专辑', playCount: 900, anchorUid: 7, subTitle: '简介二' },
    { id: 13, title: '中专辑', playCount: 500, anchorUid: 7, subTitle: '' }
  ];
  const dates = { 11: '2018-01-01', 12: '2021-06-01', 13: '2020-01-01' };
  const fetchImpl = makeFetch((url) => {
    if (url.indexOf('/simple-revision-for-pc/user/pub') >= 0) {
      return jsonRes({ ret: 200, data: { uid: 7, page: 1, pageSize: 10, totalCount: 3,
        albumList: albums.map((a) => ({ id: a.id, title: a.title, playCount: a.playCount, anchorUid: a.anchorUid, subTitle: a.subTitle })) } });
    }
    if (url.indexOf('/revision/user/pub') >= 0) {
      const u = new URL(url);
      const page = Number(u.searchParams.get('page'));
      if (page !== 1) return jsonRes({ ret: 200, data: { uid: 7, page: page, pageSize: 100, totalCount: 3, albumList: [] } });
      return jsonRes({ ret: 200, data: { uid: 7, page: 1, pageSize: 100, totalCount: 3,
        albumList: albums.map((a) => ({ id: a.id, title: a.title, playCount: a.playCount, anchorUid: a.anchorUid, subTitle: a.subTitle })) } });
    }
    if (url.indexOf('/revision/album/v1/simple') >= 0) {
      const u = new URL(url);
      const id = u.searchParams.get('albumId');
      return jsonRes({ ret: 200, data: { albumId: Number(id), albumPageMainInfo: { anchorUid: 7, createDate: dates[id] } } });
    }
    throw new Error('unexpected ' + url);
  });
  const o = { fetchImpl, now: NOW };

  const def = await X.anchorAlbums(store, { uid: '7' }, o);
  assert.equal(def.page, 1);
  assert.equal(def.pageSize, 10);
  assert.equal(def.total, 3);
  assert.equal(def.hasMore, false);
  assert.deepEqual(def.items.map((x) => x.id), ['11', '12', '13']);
  assert.equal(def.items[0].subTitle, '简介一');

  const pop = await X.anchorAlbums(store, { uid: '7', order: 'popular' }, o);
  assert.deepEqual(pop.items.map((x) => x.id), ['12', '13', '11']);

  const latest = await X.anchorAlbums(store, { uid: '7', order: 'latest' }, o);
  assert.deepEqual(latest.items.map((x) => x.id), ['12', '13', '11']);
  assert.ok(latest.items[0].createdAt > latest.items[1].createdAt);

  const oldest = await X.anchorAlbums(store, { uid: '7', order: 'oldest' }, o);
  assert.deepEqual(oldest.items.map((x) => x.id), ['11', '13', '12']);
});

test('anchorTracks：默认分页解析、专辑名回填、字段非法拒绝', async () => {
  X._internals.resetState();
  const store = memStore();
  const rows = [
    { id: 9001, trackInfo: { id: 9001, anchorId: 7, title: '第 1 期', albumId: 11, albumTitle: '', duration: 514, createdTime: 1734322050000 }, statCountInfo: { playCount: 960 } },
    { id: 9002, trackInfo: { id: 9002, anchorId: 7, title: '第 2 期', albumId: 12, albumTitle: '自带专辑', duration: 60, createdTime: 1734322060000 }, statCountInfo: { playCount: 10 } }
  ];
  const fetchImpl = makeFetch((url) => {
    if (url.indexOf('/queryAnchorTracksByPage') >= 0) {
      return jsonRes({ ret: 0, data: { page: 1, pageSize: 20, totalCount: 2, trackDetailInfos: rows } });
    }
    if (url.indexOf('/revision/user/pub') >= 0) {
      return jsonRes({ ret: 200, data: { uid: 7, page: 1, pageSize: 100, totalCount: 1,
        albumList: [{ id: 11, title: '简七投资周报｜提高经济敏感度', anchorUid: 7 }] } });
    }
    throw new Error('unexpected ' + url);
  });
  const r = await X.anchorTracks(store, { uid: '7' }, { fetchImpl, now: NOW });
  assert.equal(r.total, 2);
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0].trackId, '9001');
  assert.equal(r.items[0].duration, 514);
  assert.equal(r.items[0].playCount, 960);
  assert.equal(r.items[0].albumTitle, '简七投资周报｜提高经济敏感度', '空专辑名从专辑列表回填');
  assert.equal(r.items[1].albumTitle, '自带专辑');

  /* 缺 createdTime → invalid_anchor */
  const bad = makeFetch((url) => {
    if (url.indexOf('/queryAnchorTracksByPage') >= 0) {
      return jsonRes({ ret: 0, data: { page: 1, pageSize: 20, totalCount: 1, trackDetailInfos: [
        { id: 9003, trackInfo: { id: 9003, anchorId: 9, title: 'X', albumId: 1, createdTime: 0 }, statCountInfo: {} }
      ] } });
    }
    if (url.indexOf('/revision/user/pub') >= 0) return jsonRes({ ret: 200, data: { uid: 9, page: 1, pageSize: 100, totalCount: 0, albumList: [] } });
    throw new Error('unexpected ' + url);
  });
  await assert.rejects(X.anchorTracks(memStore(), { uid: '9' }, { fetchImpl: bad, now: NOW }), (e) => e.code === 'invalid_anchor');
});

test('anchorFollowState / anchorFollow：自身判定、关注状态解析、写请求表单与签名', async () => {
  X._internals.resetState();
  const store = memStore();
  X._internals.saveCred(store, { uid: '555', token: 'tok5', deviceId: 'dev-5' }, { now: () => 1, secret: 's' });
  const fetchImpl = makeFetch((url, init) => {
    if (url.indexOf('/mobile-user/v3/artist/homepage/') >= 0) {
      const u = new URL(url);
      const toUid = u.searchParams.get('toUid');
      return jsonRes({ ret: 0, data: { cards: [
        { cardType: 'OtherModule', body: [] },
        { cardType: 'ArtistPageAnchorInfoModule', body: [
          { id: Number(toUid), anchorExt: { anchorUid: Number(toUid) }, interact: { isFollowed: toUid === '7' } }
        ] }
      ] } });
    }
    if (url.indexOf('/fans/follow') >= 0) return jsonRes({ ret: 0, data: {} });
    throw new Error('unexpected ' + url);
  });
  const o = { fetchImpl, secret: 's', now: NOW };

  const st = await X.anchorFollowState(store, { uid: '7' }, o);
  assert.equal(st.following, true);
  assert.equal(st.self, false);
  const st2 = await X.anchorFollowState(store, { uid: '8' }, o);
  assert.equal(st2.following, false);
  const self = await X.anchorFollowState(store, { uid: '555' }, o);
  assert.equal(self.self, true);

  const on = await X.anchorFollow(store, { uid: '7', on: true }, o);
  assert.equal(on.following, true);
  const post = fetchImpl.calls.filter((c) => c.url.indexOf('/fans/follow') >= 0)[0];
  assert.equal(post.method, 'POST');
  assert.ok(String(post.body).indexOf('toUid=7') >= 0);
  assert.ok(String(post.body).indexOf('isFollow=true') >= 0);
  assert.ok(String(post.body).indexOf('subBizType=1') >= 0);
  const off = await X.anchorFollow(store, { uid: '7', on: false }, o);
  assert.equal(off.following, false);

  /* 关注自己 → invalid_anchor */
  await assert.rejects(X.anchorFollow(store, { uid: '555', on: true }, o), (e) => e.code === 'invalid_anchor');

  /* 未登录 → login_required */
  X._internals.resetState();
  await assert.rejects(X.anchorFollowState(memStore(), { uid: '7' }, { fetchImpl, secret: 's', now: NOW }), (e) => e.code === 'login_required');
});

test('albumComments：评论分页解析头像/评分/点赞/时间，缓存与参数校验', async () => {
  X._internals.resetState();
  assert.equal(X._internals.isAllowed('welfare', 'GET', '/m-revision/common/album/queryAlbumCommentsByPage'), true);
  assert.equal(X._internals.isAllowed('welfare', 'POST', '/m-revision/common/album/queryAlbumCommentsByPage'), false);
  const store = memStore();
  const fetchImpl = makeFetch((url) => {
    if (url.indexOf('/m-revision/common/album/queryAlbumCommentsByPage') >= 0) {
      return jsonRes({ ret: 0, data: { albumId: 72363127, page: 1, pageSize: 2, totalCount: 3143, comments: [
        { id: 11, uid: 5, nickname: ' 听友甲 ', smallHeader: 'storages/a.jpg', content: ' 讲得很清楚 ', albumScore: 10, likes: 23, createdAt: 1700000000000 },
        { id: 11, nickname: '重复', content: 'x' },
        { id: 12, uid: 6, nickname: '', smallHeader: '', content: '整体不错', albumScore: 8, likes: 0, createdAt: 1700000000 },
        { id: 13, nickname: '空内容', content: '   ', albumScore: 10 }
      ] } });
    }
    throw new Error('unexpected ' + url);
  });
  const r = await X.albumComments(store, { albumId: '72363127', page: 1, pageSize: 2 }, { fetchImpl, now: NOW });
  assert.equal(r.total, 3143);
  assert.equal(r.totalCount, 3143);
  assert.equal(r.hasMore, true);
  assert.equal(r.comments.length, 2);
  assert.equal(r.comments[0].id, '11');
  assert.equal(r.comments[0].nickname, '听友甲');
  assert.equal(r.comments[0].avatar, 'https://imagev2.xmcdn.com/storages/a.jpg');
  assert.equal(r.comments[0].content, '讲得很清楚');
  assert.equal(r.comments[0].score, 10);
  assert.equal(r.comments[0].likes, 23);
  assert.equal(r.comments[0].createdAt, 1700000000000);
  assert.equal(r.comments[1].nickname, '听友');
  assert.equal(r.comments[1].createdAt, 1700000000000);
  assert.equal(r.avgScore, 9);
  assert.equal(r.scoreCount, 2);
  const q = new URL(fetchImpl.calls[0].url).searchParams;
  assert.equal(q.get('albumId'), '72363127');
  assert.equal(q.get('page'), '1');
  assert.equal(q.get('pageSize'), '2');
  assert.equal(fetchImpl.calls[0].url.indexOf('https://m.ximalaya.com/'), 0);
  const again = await X.albumComments(store, { albumId: '72363127', page: 1, pageSize: 2 }, { fetchImpl, now: NOW });
  assert.equal(again.comments.length, 2);
  assert.equal(fetchImpl.calls.length, 1, '命中缓存不重复请求');
  await assert.rejects(X.albumComments(store, { albumId: 'abc' }, { fetchImpl, now: NOW }), (e) => e.code === 'invalid_id');
  await assert.rejects(X.albumComments(store, { albumId: '72363127', page: -1 }, { fetchImpl, now: NOW }), (e) => e.code === 'invalid_page');
  X._internals.resetState();
});

test('album：info 缺订阅数/播放量/标签/连载状态与主播简介时由 rec/detail 补全', async () => {
  X._internals.resetState();
  const store = memStore();
  const fetchImpl = makeFetch((url) => {
    if (url.indexOf('/mobile/v1/album/info') >= 0) {
      return jsonRes({ ret: 0, data: { albumId: 300, title: '专辑三', nickname: '主播三', coverLarge: 'https://imagev2.xmcdn.com/c3.jpg', tracks: 12, uid: 88 } });
    }
    if (url.indexOf('/fmobile-album/album/rec/detail/') >= 0) {
      return jsonRes({ ret: 0, data: {
        album: { albumId: 300, subscribeCount: 375000, playTimes: 420000000, isFinished: 1, tags: ['财经', ' 投资 ', ''], uid: 88, nickname: '主播三' },
        user: { uid: 88, nickname: '主播三', ptitle: '财经频道月度优质主播', personDescribe: '长简介', isVerified: 1, followers: 123456 }
      } });
    }
    throw new Error('unexpected ' + url);
  });
  const al = await X.album(store, { albumId: '300' }, { fetchImpl, now: NOW });
  assert.equal(al.subscribeCount, 375000);
  assert.equal(al.playCount, 420000000);
  assert.equal(al.finished, false);
  assert.deepEqual(al.tags, ['财经', '投资']);
  assert.equal(al.anchor.bio, '财经频道月度优质主播');
  assert.equal(al.anchor.intro, '长简介');
  assert.equal(al.anchor.verified, true);
  assert.equal(al.anchor.followers, 123456);

  X._internals.resetState();
  const fetchImpl2 = makeFetch((url) => {
    if (url.indexOf('/mobile/v1/album/info') >= 0) {
      return jsonRes({ ret: 0, data: { albumId: 301, title: '专辑四', nickname: '主播四', tracks: 2, playTimes: 99, isFinished: 2, tags: ['历史'], subscribeCount: 7 } });
    }
    if (url.indexOf('/fmobile-album/album/rec/detail/') >= 0) {
      return jsonRes({ ret: 0, data: { album: { albumId: 301 }, detail: {} } });
    }
    throw new Error('unexpected ' + url);
  });
  const al2 = await X.album(store, { albumId: '301' }, { fetchImpl: fetchImpl2, now: NOW });
  assert.equal(al2.playCount, 99);
  assert.equal(al2.finished, true);
  assert.deepEqual(al2.tags, ['历史']);
  assert.equal(al2.subscribeCount, 7);
  X._internals.resetState();
});

test('related：兼容 anchorOtherAlbums.albums.list 嵌套结构（真实接口形态）', async () => {
  X._internals.resetState();
  const store = memStore();
  const fetchImpl = makeFetch((url) => {
    if (url.indexOf('/querySimilarAlbumList/') >= 0) {
      return jsonRes({ ret: 0, data: {
        anchorOtherAlbums: { albums: { list: [
          { albumId: 131520607, albumTitle: '主播另一本', nickname: '主播', coverLarge: 'https://imagev2.xmcdn.com/a.jpg', tracks: 12, playCount: 34 }
        ], totalCount: 1 }, isShowMoreButton: true }
      } });
    }
    throw new Error('unexpected ' + url);
  });
  const rel = await X.related(store, { albumId: '72363127' }, { fetchImpl, now: NOW });
  assert.equal(rel.recommendations.length, 0);
  assert.equal(rel.anchorAlbums.length, 1);
  assert.equal(rel.anchorAlbums[0].id, '131520607');
  assert.equal(rel.anchorAlbums[0].title, '主播另一本');
  X._internals.resetState();
});

test('anchorTracks：接口已带专辑名时不再额外全量拉专辑', async () => {
  X._internals.resetState();
  const fetchImpl = makeFetch((url) => {
    if (url.indexOf('/queryAnchorTracksByPage') >= 0) {
      return jsonRes({ ret: 0, data: { page: 1, pageSize: 20, totalCount: 1, trackDetailInfos: [
        { id: 9101, trackInfo: { id: 9101, anchorId: 21, title: '有专辑名', albumId: 5, albumTitle: '自带专辑', duration: 60, createdTime: 1700000000000 }, statCountInfo: { playCount: 1 } }
      ] } });
    }
    throw new Error('unexpected ' + url);
  });
  const r = await X.anchorTracks(memStore(), { uid: '21' }, { fetchImpl, now: NOW });
  assert.equal(r.items[0].albumTitle, '自带专辑');
  assert.ok(fetchImpl.calls.every((c) => c.url.indexOf('/queryAnchorTracksByPage') >= 0), '不应请求专辑列表');
});

test('anchorAlbums：单张专辑日期失败时降级排序，不整体失败', async () => {
  X._internals.resetState();
  const albums = [{ id: 31, title: 'A', anchorUid: 41 }, { id: 32, title: 'B', anchorUid: 41 }];
  const fetchImpl = makeFetch((url) => {
    if (url.indexOf('/revision/user/pub') >= 0) {
      return jsonRes({ ret: 200, data: { uid: 41, page: 1, pageSize: 100, totalCount: 2, albumList: albums } });
    }
    if (url.indexOf('/revision/album/v1/simple') >= 0) {
      const u = new URL(url);
      const id = u.searchParams.get('albumId');
      if (id === '31') return jsonRes({ ret: 200, data: { albumId: 31, albumPageMainInfo: { anchorUid: 41, createDate: '2022-01-01' } } });
      return jsonRes({ ret: 200, data: { albumId: 999, albumPageMainInfo: { anchorUid: 41, createDate: '2023-01-01' } } });
    }
    throw new Error('unexpected ' + url);
  });
  const r = await X.anchorAlbums(memStore(), { uid: '41', order: 'latest' }, { fetchImpl, now: NOW });
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0].id, '31');
  assert.equal(r.items[1].id, '32');
  assert.equal(r.items[1].createdAt, 0, '失败条目降级为 0，排到末尾');
});

test('anchorFollowState：多卡片/多行时按 uid 匹配合法行；anchorFollow：非法 on 拒绝', async () => {
  X._internals.resetState();
  const store = memStore();
  X._internals.saveCred(store, { uid: '555', token: 'tok5', deviceId: 'dev-5' }, { now: () => 1, secret: 's' });
  const fetchImpl = makeFetch((url) => {
    if (url.indexOf('/mobile-user/v3/artist/homepage/') >= 0) {
      return jsonRes({ ret: 0, data: { cards: [
        { cardType: 'ArtistPageAnchorInfoModule', body: [
          { id: 999, anchorExt: { anchorUid: 999 }, interact: { isFollowed: false } },
          { id: 7, anchorExt: { anchorUid: 7 }, interact: { isFollowed: true } }
        ] }
      ] } });
    }
    if (url.indexOf('/fans/follow') >= 0) return jsonRes({ ret: 0, data: {} });
    throw new Error('unexpected ' + url);
  });
  const o = { fetchImpl, secret: 's', now: NOW };
  const st = await X.anchorFollowState(store, { uid: '7' }, o);
  assert.equal(st.following, true);
  await assert.rejects(X.anchorFollow(store, { uid: '7' }, o), (e) => e.code === 'invalid_request');
  await assert.rejects(X.anchorFollow(store, { uid: '7', on: 'maybe' }, o), (e) => e.code === 'invalid_request');
});
