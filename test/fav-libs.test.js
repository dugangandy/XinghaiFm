/* 收藏按资源库镜像：setFav / setFavTrack 带 libId 时只写对应库的本地镜像，不串到别的库。
   跑法：node --test test/fav-libs.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');

const mem = {};
const touched = [];
global.window = {
  location: { pathname: '/', search: '', hash: '', href: 'http://localhost/' },
  addEventListener: function () {},
  FM: {
    util: { NET_FAIL: '网络失败' },
    media: {
      ALL: { mp3: 1 },
      needsTranscode: function () { return false; },
      unsupported: function () { return false; }
    },
    store: {
      read: function (k, d) { return k in mem ? mem[k] : d; },
      write: function (k, v) { mem[k] = v; },
      touch: function (k) { touched.push(k); }
    }
  }
};
global.document = { addEventListener: function () {} };
global.localStorage = { getItem: function () { return null; }, setItem: function () {}, removeItem: function () {} };
try { Object.defineProperty(global, 'navigator', { value: { onLine: true }, configurable: true }); } catch (e) {}
require('../js/fs.js');
const fs = global.window.FM.fs;

test('setFav 按 libId 写镜像，两个库互不影响', async function () {
  Object.keys(mem).forEach(function (k) { delete mem[k]; });
  assert.strictEqual(await fs.setFav('a1', true, 'libB'), true);
  assert.strictEqual(await fs.setFav('a2', true, 'libC'), true);
  assert.deepStrictEqual(mem['favs:libB'], ['a1']);
  assert.deepStrictEqual(mem['favs:libC'], ['a2']);
  assert.strictEqual(mem['favs:libA'], undefined);

  assert.strictEqual(await fs.setFav('a1', false, 'libB'), true);
  assert.deepStrictEqual(mem['favs:libB'], []);
  assert.deepStrictEqual(mem['favs:libC'], ['a2']);
});

test('setFavTrack 按 libId 写镜像，且不动该库的专辑收藏', async function () {
  Object.keys(mem).forEach(function (k) { delete mem[k]; });
  await fs.setFav('a1', true, 'libB');
  assert.strictEqual(await fs.setFavTrack('t1', true, 'libB'), true);
  assert.deepStrictEqual(mem['favs:libB'], ['a1']);
  assert.deepStrictEqual(mem['favTracks:libB'], ['t1']);

  assert.strictEqual(await fs.setFavTrack('t1', false, 'libB'), true);
  assert.deepStrictEqual(mem['favTracks:libB'], []);
  assert.deepStrictEqual(mem['favs:libB'], ['a1']);
});

test('镜像内容没变时不重复写盘', async function () {
  Object.keys(mem).forEach(function (k) { delete mem[k]; });
  touched.length = 0;
  await fs.setFav('a1', true, 'libB');
  const n = touched.length;
  assert.ok(n > 0);
  /* 同内容再走一次 mirror（通过重复设置同一个收藏状态）不应再 touch */
  await fs.setFav('a1', true, 'libB');
  assert.strictEqual(touched.length, n);
});
