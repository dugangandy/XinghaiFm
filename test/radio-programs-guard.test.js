/* 电台播放页「节目单」入口的守卫：
   节目单接口对没有排播的台返回空数组（不是报错），
   这种台点「节目单」应直接提示「没有节目单」，不打开节目单页。
   测的是 radiopage 里的 programsStatus / probePrograms 判定，纯逻辑，不打真实网络。
   跑法：node --test test/radio-programs-guard.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

/* 最小沙箱：只跑 radiopage.js 里用到的那几个外部依赖，不碰 DOM（守卫逻辑不碰 DOM） */
function makeEnv(opts) {
  const o = opts || {};
  const calls = [];
  /* 每天的节目单：日期 → 数组；抛错的日期进 o.failDates */
  const byDate = o.byDate || {};
  const failDates = o.failDates || {};

  const FM = {
    util: {
      escape: s => String(s),
      icon: n => '<svg></svg>',
      fmtTime: s => String(s),
      el: () => ({}),
      clamp: (v, a, b) => Math.max(a, Math.min(b, v))
    },
    player: { current: null, queue: [], index: -1, volume: 1, muted: false, loop: 'all', loopLabel: '列表循环' },
    store: { read: () => null, write: () => {} },
    ytradio: {
      programs: async function (stid, date) {
        calls.push({ stid: String(stid), date: date });
        if (failDates[date]) throw new Error('网络异常');
        return byDate[date] || [];
      },
      isFollowed: () => false,
      toggleFollow: () => false,
      recent: () => []
    }
  };

  const sandbox = {
    FM, console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {},
    Date, Math, Promise, Map, Set, JSON, Number, String, Object, Array, Error, isFinite,
    document: { createElement: () => ({ style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, appendChild() {}, addEventListener() {} }) },
    window: { FM, addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false }) },
    navigator: {}, location: { hash: '' }, requestAnimationFrame: fn => setTimeout(fn, 16)
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'js/radiopage.js'), 'utf8'), sandbox, { filename: 'radiopage.js' });

  return { FM, calls };
}

function ymd(off) {
  const d = new Date(Date.now() - (off || 0) * 86400000);
  const p = n => ('0' + n).slice(-2);
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

test('programsStatus：还没取过数据时是 unknown（不能下结论）', () => {
  const env = makeEnv();
  const c = { id: '100', today: [], list: [], progKnownAt: 0 };
  assert.equal(env.FM.radiopage.programsStatus(c), 'unknown');
});

test('programsStatus：当天或当前页签有节目 → yes', () => {
  const env = makeEnv();
  assert.equal(env.FM.radiopage.programsStatus({ id: '1', today: [{ id: 'p1' }], list: [], progKnownAt: 0 }), 'yes');
  assert.equal(env.FM.radiopage.programsStatus({ id: '1', today: [], list: [{ id: 'p1' }], progKnownAt: 0 }), 'yes');
});

test('programsStatus：确认过「没有节目单」→ no，且 10 分钟后过期', () => {
  const env = makeEnv();
  const c = { id: '1', today: [], list: [], progKnownAt: Date.now() };
  assert.equal(env.FM.radiopage.programsStatus(c), 'no');
  /* 过期后重新探测（排播表可能稍后才上传） */
  c.progKnownAt = Date.now() - 11 * 60 * 1000;
  assert.equal(env.FM.radiopage.programsStatus(c), 'unknown');
});

test('probePrograms：四天全空 → no（没有节目单）', async () => {
  const env = makeEnv({ byDate: {} });
  const c = { id: '100', today: [], list: [], progKnownAt: 0 };
  const st = await env.FM.radiopage.probePrograms(c);
  assert.equal(st, 'no');
  assert.equal(c.progKnownAt > 0, true, '应记下判定时刻');
  assert.equal(env.calls.length, 4, '应探测四天');
});

test('probePrograms：任一天有节目 → yes（不记成没有）', async () => {
  const env = makeEnv({ byDate: { [ymd(1)]: [{ id: 'p', name: '节目', start: 1, end: 2 }] } });
  const c = { id: '100', today: [], list: [], progKnownAt: 0 };
  const st = await env.FM.radiopage.probePrograms(c);
  assert.equal(st, 'yes');
  assert.equal(c.progKnownAt, 0, '有节目单时不应记「没有」');
});

test('probePrograms：全都取不到（网络异常）→ unknown，不误判成没有节目单', async () => {
  const env = makeEnv({
    byDate: {},
    failDates: { [ymd(-1)]: 1, [ymd(0)]: 1, [ymd(1)]: 1, [ymd(2)]: 1 }
  });
  const c = { id: '100', today: [], list: [], progKnownAt: 0 };
  const st = await env.FM.radiopage.probePrograms(c);
  assert.equal(st, 'unknown');
  assert.equal(c.progKnownAt, 0, '取不到数据时不应记「没有」');
});

test('probePrograms：部分天取不到、其余取到且为空 → no', async () => {
  const env = makeEnv({
    byDate: {},
    failDates: { [ymd(-1)]: 1, [ymd(0)]: 1, [ymd(1)]: 1 }
  });
  const c = { id: '100', today: [], list: [], progKnownAt: 0 };
  const st = await env.FM.radiopage.probePrograms(c);
  assert.equal(st, 'no', '有一天天成功返回空数组即可判定没有节目单');
});

test('probePrograms：并发调用只发一轮探测', async () => {
  const env = makeEnv({ byDate: {} });
  const c = { id: '100', today: [], list: [], progKnownAt: 0 };
  const [a, b] = await Promise.all([
    env.FM.radiopage.probePrograms(c),
    env.FM.radiopage.probePrograms(c)
  ]);
  assert.equal(a, 'no');
  assert.equal(b, 'no');
  assert.equal(env.calls.length, 4, '两轮并发只应发 4 次请求，实际 ' + env.calls.length);
});
