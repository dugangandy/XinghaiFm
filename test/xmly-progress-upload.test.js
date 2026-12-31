/* 北京喜马拉雅 / 云听进度上传调度（js/xmly.js）：假时钟验证 15 秒合窗、强制补发、
   单飞、失败重试下限与空队列不卡死。跑法：node --test test/xmly-progress-upload.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'js/xmly.js'), 'utf8');

function jsonRes(obj) {
  return {
    ok: true,
    status: 200,
    headers: { get() { return null; } },
    json() { return Promise.resolve(obj); },
    text() { return Promise.resolve(JSON.stringify(obj)); }
  };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise(function (res, rej) { resolve = res; reject = rej; });
  return { promise: promise, resolve: resolve, reject: reject };
}

function createEnv(handler) {
  let now = 0;
  let tid = 1;
  const timers = [];
  const calls = [];
  let inFlight = 0;
  let maxInFlight = 0;
  let autoHandler = handler || (() => jsonRes({ ok: true }));

  const FM = {
    fs: {
      remote: false,
      apiFetch(url, init) {
        const body = init && init.body ? JSON.parse(init.body) : null;
        const rec = {
          at: now, url: String(url), method: (init && init.method) || 'GET',
          items: body && body.items ? body.items : {}
        };
        calls.push(rec);
        inFlight++;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        return Promise.resolve().then(function () {
          const r = autoHandler(rec, calls.length - 1);
          return Promise.resolve(r);
        }).then(function (r) {
          inFlight--;
          return r;
        }, function (e) {
          inFlight--;
          throw e;
        });
      }
    }
  };
  const win = { FM: FM };
  win.window = win;
  const sandbox = {
    FM: FM, window: win, URLSearchParams: URLSearchParams, URL: URL,
    document: { createElement() { return {}; }, body: { appendChild() {} } },
    /* 测试时钟以「秒」为单位；真实代码里的毫秒值在这里按 1000:1 换算 */
    setTimeout(fn, ms) {
      const id = tid++;
      timers.push({ id: id, fn: fn, due: now + Math.max(0, Number(ms) || 0) / 1000 });
      return id;
    },
    clearTimeout(id) {
      const i = timers.findIndex(function (t) { return t.id === id; });
      if (i >= 0) timers.splice(i, 1);
    },
    Promise: Promise, Math: Math, Number: Number, String: String,
    Object: Object, Array: Array, JSON: JSON, Error: Error, console: console,
    /* 只有 Date.now 被用到；其它日期能力不需要 */
    Date: { now: function () { return now; } }
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(SRC, sandbox, { filename: 'xmly.js' });

  function flush() { return new Promise(function (r) { setImmediate(r); }); }

  async function advance(ms) {
    const target = now + ms;
    await flush();
    for (;;) {
      timers.sort(function (a, b) { return a.due - b.due || a.id - b.id; });
      const t = timers[0];
      if (!t || t.due > target) break;
      timers.shift();
      now = Math.max(now, t.due);
      t.fn();
      await flush();
    }
    now = target;
    await flush();
  }

  return {
    X: FM.xmly, calls: calls, timers: timers, flush: flush, advance: advance,
    now: () => now,
    skipTo(ms) { now = ms; },              /* 只跳时钟、不跑定时器：模拟后台 setTimeout 被节流 */
    maxInFlight: () => maxInFlight,
    setHandler(fn) { autoHandler = fn; }
  };
}

test('15 秒合窗：每 4 秒保存不重置计时，60 秒内只在 15/30/45/60 秒上传', async function () {
  const env = createEnv();
  env.X.saveProgress(300, 0, 400, false, 'xmly', false);
  for (let elapsed = 4; elapsed <= 64; elapsed += 4) {
    await env.advance(4);
    env.X.saveProgress(300, elapsed, 400, false, 'xmly', false);
  }
  assert.deepStrictEqual(env.calls.map(function (c) { return c.at; }), [15, 30, 45, 60]);
  for (const c of env.calls) {
    assert.strictEqual(c.url, '/api/xmly/progress');
    assert.deepStrictEqual(Object.keys(c.items), ['xmly:300']);
  }
  /* 60 秒那次应带上 56 秒保存的位置，而不是 12 秒那次 */
  assert.strictEqual(env.calls[3].items['xmly:300'].p, 56);
  assert.strictEqual(env.maxInFlight(), 1);
});

test('强制补发：暂停立即上传并取消原定时器；之后仍等足 15 秒才下次周期上传', async function () {
  const env = createEnv();
  env.X.saveProgress(300, 1, 400, false, 'xmly', false);
  await env.advance(4);
  env.X.saveProgress(300, 5, 400, false, 'xmly', false);
  await env.advance(5);                      /* t=9 */
  env.X.saveProgress(300, 13, 400, false, 'xmly', true);
  await env.flush();
  assert.deepStrictEqual(env.calls.map(function (c) { return c.at; }), [9]);
  assert.strictEqual(env.calls[0].items['xmly:300'].p, 13);

  env.X.saveProgress(300, 17, 400, false, 'xmly', false);   /* t=9，窗口应到 24 */
  await env.advance(10);                     /* t=19，不能提前发 */
  assert.strictEqual(env.calls.length, 1);
  await env.advance(1);                      /* t=20 */
  env.X.saveProgress(300, 21, 400, false, 'xmly', false);
  await env.advance(4);                      /* t=24，才发第二次 */
  assert.deepStrictEqual(env.calls.map(function (c) { return c.at; }), [9, 24]);
  assert.strictEqual(env.calls[1].items['xmly:300'].p, 21);
});

test('单飞：上传在飞时强制补发不并发、不丢失，结束后立刻带最新位置补一轮', async function () {
  const defs = [];
  const env = createEnv(function () {
    const d = deferred();
    defs.push(d);
    return d.promise;
  });
  env.X.saveProgress(300, 10, 400, false, 'xmly', false);
  await env.advance(4);
  env.X.saveProgress(300, 20, 400, false, 'xmly', false);
  await env.advance(11);                     /* t=15，第一次上传在飞 */
  assert.strictEqual(env.calls.length, 1);
  assert.strictEqual(env.calls[0].items['xmly:300'].p, 20);

  env.X.saveProgress(300, 30, 400, false, 'xmly', false);
  await env.advance(5);                      /* t=20 */
  env.X.saveProgress(300, 40, 400, false, 'xmly', true);
  await env.advance(5);                      /* t=25，仍不能并发 */
  assert.strictEqual(env.calls.length, 1);
  env.X.saveProgress(300, 50, 400, false, 'xmly', false);
  await env.advance(2);

  defs[0].resolve(jsonRes({ ok: true, count: 1 }));
  await env.flush();
  assert.strictEqual(env.calls.length, 2, '第一轮结束后立刻补发');
  assert.strictEqual(env.calls[1].items['xmly:300'].p, 50, '带最新位置');
  assert.strictEqual(env.maxInFlight(), 1, '从未并发');

  defs[1].resolve(jsonRes({ ok: true, count: 1 }));
  await env.flush();
  await env.advance(20);
  assert.strictEqual(env.calls.length, 2, '补发后没有多余请求');
});

test('失败重试：内容放回 pending，失败后 15 秒内不重试，到点用最新值再发', async function () {
  let failOnce = true;
  const env = createEnv(function () {
    if (failOnce) { failOnce = false; return Promise.reject(new Error('服务器忙')); }
    return jsonRes({ ok: true });
  });
  env.X.saveProgress(300, 10, 400, false, 'xmly', false);
  await env.advance(4);
  env.X.saveProgress(300, 20, 400, false, 'xmly', false);
  await env.advance(11);                     /* t=15，第一次失败 */
  assert.strictEqual(env.calls.length, 1);

  for (let i = 0; i < 3; i++) {
    await env.advance(4);                    /* t=19/23/27 */
    env.X.saveProgress(300, 20 + (i + 1) * 4, 400, false, 'xmly', false);
    assert.strictEqual(env.calls.length, 1, '15 秒内不重试');
  }
  await env.advance(5);                      /* t=32，30 秒那拍已触发 */
  assert.deepStrictEqual(env.calls.map(function (c) { return c.at; }), [15, 30]);
  assert.strictEqual(env.calls[1].items['xmly:300'].p, 32);
});

test('空队列 flush 不会卡住后续上传；两个来源各自计时', async function () {
  const env = createEnv();
  const empty = await env.X.flushProgress('xmly');
  assert.strictEqual(empty.count, 0);
  assert.strictEqual(env.calls.length, 0);

  env.X.saveProgress(1, 5, 100, false, 'xmly', false);
  env.X.saveProgress('yting:2', 6, 100, false, 'yting', false);
  await env.advance(15);
  assert.strictEqual(env.calls.length, 2);
  const urls = env.calls.map(function (c) { return c.url; }).sort();
  assert.deepStrictEqual(urls, ['/api/xmly/progress', '/api/yting/progress']);
});

test('flushProgress 仍默认立即发送（标记已听完等外部调用语义不变）', async function () {
  const env = createEnv();
  env.X.saveProgress(300, 77, 400, true, 'xmly', false);
  assert.strictEqual(env.timers.length, 1);
  const r = await env.X.flushProgress('xmly');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(env.calls.length, 1);
  assert.strictEqual(env.calls[0].items['xmly:300'].done, true);
  await env.advance(10);                     /* 原 15 秒定时器已取消，之后也不会有第二次上传 */
  assert.strictEqual(env.calls.length, 1);
});

test('后台定时器被节流：保存时发现窗口已过点就直接补发，不等定时器', async function () {
  const env = createEnv();
  env.X.saveProgress(300, 5, 400, false, 'xmly', false);
  env.skipTo(16000);                         /* 窗口已过点，但定时器一次都没跑 */
  env.X.saveProgress(300, 31, 400, false, 'xmly', false);
  await env.flush();
  assert.strictEqual(env.calls.length, 1, '到点即发');
  assert.strictEqual(env.calls[0].items['xmly:300'].p, 31);
  /* 发完后仍按 15 秒窗口排下一拍，不会因为补发变成连发 */
  await env.advance(10);
  env.X.saveProgress(300, 41, 400, false, 'xmly', false);
  await env.flush();
  assert.strictEqual(env.calls.length, 1, '15 秒内不再发');
});

test('saveProgress(force) 只触发补发、不返回 Promise（不再把内部异步结果外泄）', async function () {
  const env = createEnv();
  assert.strictEqual(env.X.saveProgress(300, 13, 400, false, 'xmly', true), undefined);
  await env.flush();
  assert.strictEqual(env.calls.length, 1);
  assert.strictEqual(env.calls[0].items['xmly:300'].p, 13);
});
