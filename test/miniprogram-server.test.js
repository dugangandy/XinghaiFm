/* 小程序服务器地址规范的回归：无域名调试时，局域网地址不写协议要默认补 http://，
   普通域名仍默认 https://（正式/体验版只认 https）。
   跑法：node --test test/miniprogram-server.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const server = require('../miniprogram/utils/server.js');

test('normalize：局域网 / 本机地址不写协议时默认 http', () => {
  assert.equal(server.normalize('192.168.1.5:8080'), 'http://192.168.1.5:8080');
  assert.equal(server.normalize('192.168.1.5:8080/'), 'http://192.168.1.5:8080');
  assert.equal(server.normalize('192.168.1.5'), 'http://192.168.1.5');
  assert.equal(server.normalize('localhost:8080'), 'http://localhost:8080');
  assert.equal(server.normalize('127.0.0.1:8080'), 'http://127.0.0.1:8080');
  assert.equal(server.normalize('10.0.0.8:8080'), 'http://10.0.0.8:8080');
  assert.equal(server.normalize('172.20.1.2:8080'), 'http://172.20.1.2:8080');
  assert.equal(server.normalize('  192.168.1.5:8080  '), 'http://192.168.1.5:8080');
});

test('normalize：公网域名仍默认 https，显式协议原样保留', () => {
  assert.equal(server.normalize('fm.example.com'), 'https://fm.example.com');
  assert.equal(server.normalize('fm.example.com/'), 'https://fm.example.com');
  assert.equal(server.normalize('http://192.168.1.5:8080/'), 'http://192.168.1.5:8080');
  assert.equal(server.normalize('https://fm.example.com//'), 'https://fm.example.com');
  assert.equal(server.normalize('172.40.1.2:8080'), 'https://172.40.1.2:8080');
});

test('normalize：非法输入返回空串', () => {
  ['', '   ', null, undefined, 'http://', 'https://', 'ftp://fm.example.com', 'a..b:8080',
    'http://has space', 'http://a_b.com'].forEach(function (bad) {
    assert.equal(server.normalize(bad), '', JSON.stringify(bad) + ' 应被拒');
  });
});

test('isLocalHost / isHttps', () => {
  ['localhost:8080', '127.0.0.1', '10.1.2.3:9', '192.168.0.1:8080', '172.16.0.1', '172.31.255.255:80']
    .forEach(function (h) { assert.equal(server.isLocalHost(h), true, h); });
  ['fm.example.com', '172.32.0.1', '8.8.8.8:8080', '192.169.1.1'].forEach(function (h) {
    assert.equal(server.isLocalHost(h), false, h);
  });
  assert.equal(server.isHttps('https://a.com'), true);
  assert.equal(server.isHttps('http://192.168.1.5:8080'), false);
});
