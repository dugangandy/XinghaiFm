/* 电影封面：本地海报优先 + 片名/年份解析 + 豆瓣电影匹配评分。
   跑法：node --test test/cover-movie.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const C = require('../cover-fetch');

test('pickPosters：poster > folder > cover > movie > thumb > 与视频同名，根目录不参与', () => {
  const media = [
    { rel: '科幻/流浪地球2 (2023)/流浪地球2.mp4', ext: 'mp4' },
    { rel: '科幻/沙丘 (2021)/沙丘.mkv', ext: 'mkv' },
    { rel: '动画/龙猫 (1988)/龙猫.mp4', ext: 'mp4' },
    { rel: '动画/千与千寻 (2001)/千与千寻.mp4', ext: 'mp4' },
    { rel: '动作/战狼2 (2017)/战狼2.mp4', ext: 'mp4' }
  ];
  const imgs = [
    { rel: '根目录海报.jpg', name: '根目录海报.jpg' },
    { rel: '科幻/流浪地球2 (2023)/thumb.jpg', name: 'thumb.jpg' },
    { rel: '科幻/流浪地球2 (2023)/folder.png', name: 'folder.png' },
    { rel: '科幻/流浪地球2 (2023)/poster.webp', name: 'poster.webp' },
    { rel: '科幻/沙丘 (2021)/沙丘.jpg', name: '沙丘.jpg' },             /* 与视频同名 */
    { rel: '动画/龙猫 (1988)/cover.jpg', name: 'cover.jpg' },
    { rel: '动画/龙猫 (1988)/movie.jpg', name: 'movie.jpg' },
    { rel: '动画/千与千寻 (2001)/千与千寻.png', name: '千与千寻.png' },
    { rel: '动作/战狼2 (2017)/无关图片.jpg', name: '无关图片.jpg' },
    { rel: '空目录/poster.jpg', name: 'poster.jpg' }                    /* 目录里没有视频，不认 */
  ];
  const got = C.pickPosters(imgs, media);
  assert.equal(got['科幻/流浪地球2 (2023)'], '科幻/流浪地球2 (2023)/poster.webp');
  assert.equal(got['科幻/沙丘 (2021)'], '科幻/沙丘 (2021)/沙丘.jpg');
  assert.equal(got['动画/龙猫 (1988)'], '动画/龙猫 (1988)/cover.jpg', 'cover 优先于 movie');
  assert.equal(got['动画/千与千寻 (2001)'], '动画/千与千寻 (2001)/千与千寻.png');
  assert.equal(got['动作/战狼2 (2017)'], undefined, '非海报名、又不与视频同名的图片不认');
  assert.equal(got[''], undefined, '根目录图片不算任何专辑的海报');
  assert.equal(got['空目录'], undefined);
  /* 与视频同名的海报同时按影片相对路径挂一份，供散装影片库每部片各用各的 */
  assert.equal(got['科幻/沙丘 (2021)/沙丘.mkv'], '科幻/沙丘 (2021)/沙丘.jpg');
  assert.equal(got['动画/千与千寻 (2001)/千与千寻.mp4'], '动画/千与千寻 (2001)/千与千寻.png');
  assert.equal(got['科幻/流浪地球2 (2023)/流浪地球2.mp4'], undefined, 'poster.webp 不是该视频同名，只作专辑封面');
});

test('pickPosters：同目录多部散装影片各自命中自己的同名海报', () => {
  const media = [
    { rel: '动画片/疯狂动物城.Zootopia.2016.mp4', ext: 'mp4' },
    { rel: '动画片/里约大冒险2.Rio.2.2014.mp4', ext: 'mp4' },
    { rel: '动画片/小王子.The.Little.Prince.2015.mp4', ext: 'mp4' }
  ];
  const imgs = [
    { rel: '动画片/疯狂动物城.Zootopia.2016.jpg', name: '疯狂动物城.Zootopia.2016.jpg' },
    { rel: '动画片/小王子.The.Little.Prince.2015.png', name: '小王子.The.Little.Prince.2015.png' },
    { rel: '动画片/poster.jpg', name: 'poster.jpg' }
  ];
  const got = C.pickPosters(imgs, media);
  assert.equal(got['动画片/疯狂动物城.Zootopia.2016.mp4'], '动画片/疯狂动物城.Zootopia.2016.jpg');
  assert.equal(got['动画片/小王子.The.Little.Prince.2015.mp4'], '动画片/小王子.The.Little.Prince.2015.png');
  assert.equal(got['动画片/里约大冒险2.Rio.2.2014.mp4'], undefined, '没有同名海报的影片走首字渐变兜底');
  assert.equal(got['动画片'], '动画片/poster.jpg', '目录级海报优先级仍为 poster 最高');
});

test('movieTitleOf / yearOf：剥离年份、清晰度与字幕尾巴', () => {
  assert.equal(C.movieTitleOf('流浪地球2 (2023)'), '流浪地球2');
  assert.equal(C.movieTitleOf('流浪地球2.2023.BluRay.2160p.x265.中字'), '流浪地球2');
  assert.equal(C.movieTitleOf('沙丘2【4K HDR】'), '沙丘2');
  assert.equal(C.movieTitleOf('阿凡达：水之道 (2022)'), '阿凡达：水之道');
  assert.equal(C.movieTitleOf('The.Matrix.1999.1080p'), 'The Matrix');
  assert.equal(C.movieTitleOf('《控方证人》1957'), '控方证人');
  assert.equal(C.yearOf('流浪地球2 (2023)'), '2023');
  assert.equal(C.yearOf('流浪地球2.2023.2160p'), '2023');
  assert.equal(C.yearOf('千与千寻'), '');
  assert.equal(C.yearOf('银翼杀手2049'), '', '2049 不在 19xx/20[0-2]x 范围，不能当成年份');
  assert.equal(C.yearOf('1917 (2019)'), '2019', '片名自带数字时优先括号里的年份');
});

test('movieScore：同名高分；年份差 2 年以上压到阈值以下', () => {
  assert.equal(C.movieScore('流浪地球2 (2023)', '流浪地球2', '2023', '2023'), 1);
  assert.ok(C.movieScore('控方证人 (1957)', '控方证人', '1957', '1957') >= 0.9);
  assert.ok(C.movieScore('流浪地球2 (2023)', '流浪地球', '2023', '2023') >= 0.5, '部分包含仍留作候选');
  assert.ok(C.movieScore('沙丘 (2021)', '沙丘', '2021', '1984') <= 0.5, '年份差太远不能自动采信');
  assert.ok(C.movieScore('沙丘 (2021)', '沙丘', '2021', '2022') >= 0.9, '相差 1 年容忍（首映/上映年差异）');
  assert.ok(C.movieScore('沙丘', '沙丘', '2021', '2021') >= 0.9);
});

test('movieAlbumDirs / detectKind / localPosterOf：电影库目录结构', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-movie-dirs-'));
  try {
    fs.mkdirSync(path.join(root, '科幻', '流浪地球2 (2023)'), { recursive: true });
    fs.writeFileSync(path.join(root, '科幻', '流浪地球2 (2023)', '流浪地球2.mp4'), 'x');
    fs.mkdirSync(path.join(root, '科幻', '沙丘 (2021)'), { recursive: true });
    fs.writeFileSync(path.join(root, '科幻', '沙丘 (2021)', '沙丘.mkv'), 'x');
    fs.mkdirSync(path.join(root, '动画', '千与千寻 (2001)'), { recursive: true });
    fs.writeFileSync(path.join(root, '动画', '千与千寻 (2001)', '千与千寻.mp4'), 'x');
    fs.writeFileSync(path.join(root, '动画', '千与千寻 (2001)', 'folder.jpg'), 'img');
    fs.writeFileSync(path.join(root, '根目录散落影片 (2020).mp4'), 'x');

    assert.equal(await C.detectKind(root), 'video');
    const dirs = await C.movieAlbumDirs(root, '');
    assert.deepEqual(dirs.map(d => d.name).sort(), ['千与千寻 (2001)', '沙丘 (2021)', '流浪地球2 (2023)'].sort());
    assert.equal((await C.movieAlbumDirs(root, '沙丘')).length, 1, '--only 按专辑名过滤');
    assert.equal(await C.localPosterOf(path.join(root, '动画', '千与千寻 (2001)')), 'folder.jpg');
    assert.equal(await C.localPosterOf(path.join(root, '科幻', '沙丘 (2021)')), '');
    assert.ok(!dirs.some(d => /根目录散落/.test(d.name)), '根目录散落影片不单独成专辑（归「更多」）');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('detectKind：音频为主的目录判为音频库', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-audio-dirs-'));
  try {
    fs.mkdirSync(path.join(root, '文学', '三体'), { recursive: true });
    fs.writeFileSync(path.join(root, '文学', '三体', '001.mp3'), 'x');
    fs.writeFileSync(path.join(root, '文学', '三体', '002.m4a'), 'x');
    assert.equal(await C.detectKind(root), 'audio');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
