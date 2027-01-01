/* 电影片名解析：本地电影库卡片（js/ui.js）与封面刮削（cover-fetch.js）共用 js/movie-title.js。
   跑法：node --test test/movie-title.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');

const MT = require('../js/movie-title');
const C = require('../cover-fetch');

test('movieTitleOf：点号分隔 / 年份尾巴 / 英文名清理', () => {
  assert.equal(MT.movieTitleOf('疯狂动物城.Zootopia.2016'), '疯狂动物城 Zootopia');
  assert.equal(MT.movieTitleOf('里约大冒险2.Rio.2.2014'), '里约大冒险2 Rio 2');
  assert.equal(MT.movieTitleOf('小王子.The.Little.Prince.2015'), '小王子 The Little Prince');
  assert.equal(MT.movieTitleOf('Drive.Hard.2014'), 'Drive Hard');
  assert.equal(MT.movieTitleOf('流浪地球2.2023.BluRay.2160p.x265.中字'), '流浪地球2');
  assert.equal(MT.movieTitleOf('流浪地球2 (2023)'), '流浪地球2');
  assert.equal(MT.movieTitleOf('阿凡达：水之道 (2022)'), '阿凡达：水之道');
  assert.equal(MT.movieTitleOf('圣诞营救计划'), '圣诞营救计划');
});

test('movieTitleOf：片名本身是年份或含年份时不能误删', () => {
  assert.equal(MT.movieTitleOf('1917 (2019)'), '1917');
  assert.equal(MT.movieTitleOf('2012 (2009)'), '2012');
  assert.equal(MT.movieTitleOf('1917'), '1917');
  assert.equal(MT.movieTitleOf('1917.2019'), '1917');
  assert.equal(MT.movieTitleOf('2001太空漫游.1968'), '2001太空漫游');
  assert.equal(MT.movieTitleOf('《控方证人》1957'), '控方证人');
  assert.equal(MT.movieTitleOf('银翼杀手2049'), '银翼杀手2049');
});

test('movieTitleOf：带媒体扩展名 / 噪点尾巴', () => {
  assert.equal(MT.movieTitleOf('小王子.webm'), '小王子');
  assert.equal(MT.movieTitleOf('沙丘2【4K HDR】'), '沙丘2');
  assert.equal(MT.movieTitleOf('S-最后的警官-夺回.2015.mp4'), 'S-最后的警官-夺回');
});

test('cover-fetch 与 movie-title 同口径', () => {
  for (const s of ['疯狂动物城.Zootopia.2016', '1917 (2019)', '2001太空漫游.1968', '《控方证人》1957', '沙丘2【4K HDR】']) {
    assert.equal(C.movieTitleOf(s), MT.movieTitleOf(s));
  }
  assert.equal(C.yearOf('1917 (2019)'), '2019');
  assert.equal(C.yearOf('2001太空漫游.1968'), '1968');
});
