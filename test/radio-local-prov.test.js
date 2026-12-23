/* 「本地台」按定位省份加载的判定逻辑：
   - 省份名归一化（'湖北省' → '湖北'、'广西壮族自治区' → '广西'）
   - 省名 → 省份码 / 省份码 → 省名
   - 私网 IP 识别（局域网地址查不到省，要改用服务端出口 IP）
   - 定位失败回落湖北

   纯逻辑，不打真实网络。跑法：node --test test/radio-local-prov.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');

const GEO = require('../tools/geo');

test('normProv：去掉「省 / 市 / 自治区」等后缀', () => {
  assert.equal(GEO.normProv('湖北省'), '湖北');
  assert.equal(GEO.normProv('北京市'), '北京');
  assert.equal(GEO.normProv('广东省'), '广东');
  assert.equal(GEO.normProv('广西壮族自治区'), '广西');
  assert.equal(GEO.normProv('内蒙古自治区'), '内蒙古');
  assert.equal(GEO.normProv('新疆维吾尔自治区'), '新疆');
  assert.equal(GEO.normProv('香港特别行政区'), '香港');
  /* 兵团是独立的台，名字别被削掉 */
  assert.equal(GEO.normProv('新疆兵团'), '新疆兵团');
  assert.equal(GEO.normProv(''), '');
  assert.equal(GEO.normProv(null), '');
});

test('provCodeOf：省名 → 省份码', () => {
  assert.equal(GEO.provCodeOf('湖北省'), '420000');
  assert.equal(GEO.provCodeOf('广东'), '440000');
  assert.equal(GEO.provCodeOf('北京市'), '110000');
  assert.equal(GEO.provCodeOf('新疆维吾尔自治区'), '650000');
  assert.equal(GEO.provCodeOf('上海市'), '310000');
  /* 不认识的省返回空串（调用方据此回落） */
  assert.equal(GEO.provCodeOf('火星'), '');
  assert.equal(GEO.provCodeOf(''), '');
});

test('provNameOf：省份码 → 省名', () => {
  assert.equal(GEO.provNameOf('420000'), '湖北');
  assert.equal(GEO.provNameOf('440000'), '广东');
  assert.equal(GEO.provNameOf('110000'), '北京');
  assert.equal(GEO.provNameOf('999999'), '');
  assert.equal(GEO.provNameOf(''), '');
});

test('isPrivateIp：局域网 / 本机 / CGNAT 段算内网', () => {
  assert.equal(GEO.isPrivateIp('127.0.0.1'), true);
  assert.equal(GEO.isPrivateIp('192.168.1.10'), true);
  assert.equal(GEO.isPrivateIp('10.1.2.3'), true);
  assert.equal(GEO.isPrivateIp('172.16.0.1'), true);
  assert.equal(GEO.isPrivateIp('172.31.255.255'), true);
  /* 172.15 / 172.32 是公网段 */
  assert.equal(GEO.isPrivateIp('172.15.0.1'), false);
  assert.equal(GEO.isPrivateIp('172.32.0.1'), false);
  /* 运营商 CGNAT */
  assert.equal(GEO.isPrivateIp('100.64.0.1'), true);
  assert.equal(GEO.isPrivateIp('100.127.255.255'), true);
  assert.equal(GEO.isPrivateIp('100.128.0.1'), false);
  /* 公网 IP */
  assert.equal(GEO.isPrivateIp('183.94.76.175'), false);
  assert.equal(GEO.isPrivateIp(''), true);
});

test('默认省是湖北', () => {
  assert.equal(GEO.DEFAULT_PROVINCE.code, '420000');
  assert.equal(GEO.DEFAULT_PROVINCE.name, '湖北');
  /* 默认省必须能在省份表里查到（表与默认值不能对不上） */
  assert.equal(GEO.provNameOf(GEO.DEFAULT_PROVINCE.code), GEO.DEFAULT_PROVINCE.name);
});

test('省份表覆盖全部省级台', () => {
  const codes = Object.keys(GEO.PROVINCES).map(k => GEO.PROVINCES[k]);
  assert.equal(codes.length, 32, '含「新疆兵团」共 32 项');
  /* 码不重复 */
  assert.equal(new Set(codes).size, codes.length);
  /* 都是 6 位行政区划码 */
  codes.forEach(c => assert.match(c, /^\d{6}$/));
  /* 天津也要在表里（IP 库对天津常返回「天津市」） */
  assert.equal(GEO.provCodeOf('天津市'), '120000');
});
