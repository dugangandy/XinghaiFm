/* 喜马拉雅补充台（tools/xmradio.js）与它在 tools/yt.js 里的挂载点：
   白名单结构、按省筛选与二次去重、单台字段映射、缓存与错误。全部走 mock，不打真实网络。
   跑法：node --test test/xmradio.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');

const XR = require('../tools/xmradio');
const YT = require('../tools/yt');

function mockFetch(fn) {
  const orig = globalThis.fetch;
  globalThis.fetch = fn;
  return function () { globalThis.fetch = orig; };
}

test('白名单：结构完整、id 唯一、省码是 6 位', () => {
  const list = XR.LIST;
  assert.ok(Array.isArray(list) && list.length > 100, '白名单条数应大于 100');
  const ids = new Set();
  list.forEach(function (x) {
    assert.ok(x.id && /^\d+$/.test(x.id), '缺 id: ' + JSON.stringify(x));
    assert.ok(x.name, '缺台名: ' + x.id);
    assert.match(x.provinceCode, /^\d{6}$/, '省码不对: ' + x.name + ' -> ' + x.provinceCode);
    assert.ok(!ids.has(x.id), 'id 重复: ' + x.id);
    ids.add(x.id);
  });
});

test('byProvince：按省过滤，字段对齐云听形状', () => {
  const list = XR.byProvince('320000');
  assert.ok(list.length > 10, '江苏补充台应大于 10');
  list.forEach(function (it) {
    assert.ok(String(it.contentId).indexOf('xm:') === 0, 'id 应带 xm: 前缀');
    assert.equal(it.contentId, 'xm:' + it.contentId.slice(3));
    assert.ok(it.title);
    assert.equal(typeof it.image, 'string');
  });
  assert.deepEqual(XR.byProvince(''), [], '没有省码不该返回任何台');
  assert.deepEqual(XR.byProvince('999999'), [], '未知省码应返回空');
});

test('byProvince：同省云听台名能二次去重（归一后同名不重复出现）', () => {
  const all = XR.byProvince('320000');
  const victim = all[0];
  const filtered = XR.byProvince('320000', [{ title: victim.title }]);
  assert.equal(filtered.length, all.length - 1);
  assert.ok(!filtered.some(function (it) { return it.contentId === victim.contentId; }));
  /* 带「广播/电台」后缀的云听台名也要能对上（归一化不等于字符串相等） */
  const again = XR.byProvince('320000', [{ title: victim.title + '广播' }]);
  assert.ok(again.length <= all.length - 1);
});

test('station：映射 64k 主线路 / 24k 备用，并缓存不再请求', async () => {
  let calls = 0;
  const restore = mockFetch(async function (url) {
    calls++;
    assert.ok(url.indexOf('live.ximalaya.com/live-web/v1/radio?radioId=65') > 0, '应请求单台详情: ' + url);
    return {
      ok: true,
      status: 200,
      json: async function () {
        return {
          ret: 0,
          data: {
            name: '苏州音乐广播',
            programName: '摆渡人的歌',
            coverLarge: 'http://imagev2.xmcdn.com/x.jpg',
            playUrl: {
              aac24: 'https://live.ximalaya.com/live/65/24.m3u8',
              ts24: 'https://live.ximalaya.com/live/65/24.m3u8?transcode=ts',
              aac64: 'https://live.ximalaya.com/live/65/64.m3u8',
              ts64: 'https://live.ximalaya.com/live/65/64.m3u8?transcode=ts'
            }
          }
        };
      }
    };
  });
  try {
    const a = await XR.station('xm:65');
    assert.equal(a.contentId, 'xm:65');
    assert.equal(a.title, '苏州音乐广播');
    assert.equal(a.subtitle, '正在直播：摆渡人的歌');
    assert.equal(a.playUrlLow, '/api/xm/playlist/65/64.m3u8', '浏览器/桌面走同源代理');
    assert.equal(a.mp3PlayUrlLow, '/api/xm/playlist/65/24.m3u8', '24k 备用也走代理');
    assert.equal(a._rawHigh, 'https://live.ximalaya.com/live/65/64.m3u8', '保留原始直链给安卓直连/代理取用');
    assert.equal(a.image, 'https://imagev2.xmcdn.com/x.jpg', 'http 封面要升 https');
    const b = await XR.station('65');       /* 不带前缀也认 */
    assert.equal(b.contentId, 'xm:65');
    assert.equal(calls, 1, '第二次应命中缓存');
  } finally { restore(); }
});

test('playlistUrl：返回对应档位的原始清单地址（复用 station 缓存）', async () => {
  const hi = await XR.playlistUrl('xm:65', '64');
  const lo = await XR.playlistUrl('65', '24');
  assert.equal(hi, 'https://live.ximalaya.com/live/65/64.m3u8');
  assert.equal(lo, 'https://live.ximalaya.com/live/65/24.m3u8');
  await assert.rejects(XR.playlistUrl('xm:abc', '64'), function (e) { assert.equal(e.status, 400); return true; });
});

test('station：非法 id 直接 400；上游报错转 502', async () => {
  await assert.rejects(XR.station('xm:abc'), function (e) { assert.equal(e.status, 400); return true; });
  await assert.rejects(XR.station(''), function (e) { assert.equal(e.status, 400); return true; });

  const restore = mockFetch(async function () {
    return { ok: true, status: 200, json: async function () { return { ret: 1, msg: '系统繁忙' }; } };
  });
  try {
    await assert.rejects(XR.station('xm:777771'), function (e) {
      assert.equal(e.status, 502);
      assert.match(e.message, /系统繁忙/);
      return true;
    });
  } finally { restore(); }
});

test('ytGet 挂载：_extra 只给省份列表追加，且在云听列表之后', async () => {
  const restore = mockFetch(async function () {
    return {
      status: 200,
      text: async function () {
        return JSON.stringify({ code: 0, data: [{ contentId: '1322', title: '宿迁综合广播' }] });
      }
    };
  });
  try {
    const plain = await YT.ytGet('stations', { categoryId: '0', provinceCode: '320000', _meta: '1', _t: 'x1' });
    assert.equal(plain.length, 1, '不带 _extra 时只有云听台');
    const withX = await YT.ytGet('stations', { categoryId: '0', provinceCode: '320000', _meta: '1', _extra: '1', _t: 'x2' });
    assert.ok(withX.length > plain.length, '带 _extra 应追加补充台');
    assert.equal(withX[0].title, '宿迁综合广播', '云听台必须排在前面');
    assert.ok(withX.slice(1).every(function (it) { return String(it.contentId).indexOf('xm:') === 0; }),
      '追加的都应是 xm: 条目');
    /* 国家台（provinceCode 空 / 0）不追加，避免污染「全部电台」 */
    const nat = await YT.ytGet('stations', { categoryId: '0', provinceCode: '', _meta: '1', _extra: '1', _t: 'x3' });
    assert.equal(nat.length, 1);
    /* xmExtra / xmStation 是伪接口：不发上游 */
    const ex = await YT.ytGet('xmExtra', { provinceCode: '320000' });
    assert.ok(ex.length > 10);
  } finally { restore(); }
});
