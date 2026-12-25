/* 在线音乐客户端缓存（元数据）：内存 + IndexedDB 持久化。
   - 新鲜期内直接返回缓存（克隆返回，调用方改写不会污染缓存）
   - swr（稳定数据）：过期但在保留期内先返回旧值，后台静默刷新缓存
   - fresh（动态数据）：过期就走网络、不返回旧值；只有加载失败才拿保留期内的旧值兜底
   - refresh：跳过读取、必须等网络，失败照常抛错
   - 同 key 并发请求单飞合并；IndexedDB 不可用/写失败一律退化为仅内存，不影响请求本身
   值域只放可 JSON 序列化的在线元数据，歌曲直链（会过期）不归这里管。 */
(function () {
  'use strict';
  const FM = window.FM;
  if (!FM) return;

  const DB_NAME = 'fm-online-cache';
  const DB_VER = 1;
  const STORE = 'entries';
  let MAX_TOTAL = 20 * 1024 * 1024;      /* 持久层总量上限（字节，按 JSON 字符粗估），按 fm 用户分别计 */
  let MAX_ENTRIES = 400;                 /* 持久层条数上限 */
  let MAX_MEM_BYTES = 30 * 1024 * 1024;  /* 内存层字节上限：超了按最久未用淘汰，别让大歌单常驻拖内存 */
  let MAX_MEM_ENTRIES = 400;             /* 内存层条数上限 */
  let MAX_ONE = 2 * 1024 * 1024;         /* 单条太大（超长歌单）只留内存不落盘 */
  const READ_TIMEOUT = 1500;             /* IDB 卡住时别拖死页面，超时当没缓存 */

  let nowFn = function () { return Date.now(); };
  /* 按 fm 用户隔离（与 js/store.js 同一套 cookie 口径）；桌面本地模式为空 */
  let ns = (function () {
    try {
      const m = String((window.document && window.document.cookie) || '').match(/(?:^|; )fm_uid=([^;]*)/);
      return m ? decodeURIComponent(m[1]) : '';
    } catch (e) { return ''; }
  })();

  const mem = new Map();
  const inflight = new Map();
  const writes = new Set();

  function clone(v) {
    if (v === undefined) return undefined;
    try { return JSON.parse(JSON.stringify(v)); } catch (e) { return v; }
  }
  function sizeOf(v) {
    try { return JSON.stringify(v).length * 2; } catch (e) { return 0; }
  }
  /* 一次序列化同时拿到克隆与体积估算（memPut 用，避免对大歌单 stringify 两遍） */
  function snapshot(v) {
    if (v === undefined) return { v: undefined, bytes: 0 };
    try {
      const s = JSON.stringify(v);
      return { v: JSON.parse(s), bytes: s.length * 2 };
    } catch (e) { return { v: v, bytes: 0 }; }
  }
  function fullKey(k) {
    const s = String(k == null ? '' : k);
    return (ns ? ns + '|' : '') + s;
  }
  /* 当前 fm 用户的键前缀：持久层淘汰 / 统计 / 清理都只碰自己的命名空间 */
  function mine(k) {
    return !ns || String(k || '').indexOf(ns + '|') === 0;
  }

  /* ── IndexedDB 后端（失败/不可用时返回 null，全部走内存）── */
  function makeIdb() {
    if (typeof indexedDB === 'undefined' || !indexedDB) return null;
    let dbReady = null;
    function open() {
      if (dbReady) return dbReady;
      dbReady = new Promise(function (resolve, reject) {
        let retried = false;
        function attempt() {
          const req = indexedDB.open(DB_NAME, DB_VER);
          req.onupgradeneeded = function () {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE)) {
              const st = db.createObjectStore(STORE, { keyPath: 'k' });
              st.createIndex('byAt', 'at', { unique: false });
            }
          };
          req.onsuccess = function () { resolve(req.result); };
          req.onblocked = function () { reject(new Error('缓存库被其它窗口占用')); };
          req.onerror = function () {
            const err = req.error;
            /* 库版本比代码新：删库重建（缓存可丢） */
            if (!retried && err && err.name === 'VersionError') {
              retried = true;
              try {
                const del = indexedDB.deleteDatabase(DB_NAME);
                del.onsuccess = del.onerror = del.onblocked = attempt;
              } catch (e) { reject(err); }
              return;
            }
            reject(err);
          };
        }
        attempt();
      }).catch(function (e) { dbReady = null; throw e; });
      return dbReady;
    }
    function req(r) {
      return new Promise(function (res, rej) {
        r.onsuccess = function () { res(r.result); };
        r.onerror = function () { rej(r.error); };
      });
    }
    function write(mode, fn) {
      return open().then(function (db) {
        return new Promise(function (res, rej) {
          const tx = db.transaction(STORE, mode);
          fn(tx.objectStore(STORE));
          tx.oncomplete = function () { res(); };
          tx.onerror = tx.onabort = function () { rej(tx.error || new Error('idb write failed')); };
        });
      });
    }
    return {
      get: function (k) {
        const read = open().then(function (db) {
          return req(db.transaction(STORE, 'readonly').objectStore(STORE).get(k));
        }).then(function (r) { return r || null; });
        return Promise.race([
          read,
          new Promise(function (res) { setTimeout(function () { res(null); }, READ_TIMEOUT); })
        ]).catch(function () { return null; });
      },
      put: function (rec) { return write('readwrite', function (os) { os.put(rec); }); },
      del: function (k) { return write('readwrite', function (os) { os.delete(k); }); },
      clear: function () { return write('readwrite', function (os) { os.clear(); }); },
      /* 只取元数据、按 at 升序（淘汰/统计用）；游标会读出整条记录，但只在写超限或打开存储管理时跑 */
      meta: function () {
        return open().then(function (db) {
          return new Promise(function (res, rej) {
            const out = [];
            const cur = db.transaction(STORE, 'readonly').objectStore(STORE).index('byAt').openCursor();
            cur.onsuccess = function () {
              const c = cur.result;
              if (!c) { res(out); return; }
              out.push({ k: c.value.k, at: c.value.at || 0, bytes: c.value.bytes || 0 });
              c.continue();
            };
            cur.onerror = function () { rej(cur.error); };
          });
        });
      }
    };
  }

  let backend = makeIdb();
  /* 持久层条数/体积的估算：每次写都全量扫游标太贵，只在首次写和超限时对齐真实值 */
  let diskEst = null;

  /* 拿当前用户自己的持久层条目对齐真实统计，超限时淘汰最久未用的。
     本会话读过的 key 在内存里有更新的 at，用它覆盖写入时间，近似真 LRU（不为此额外写盘）。
     淘汰 / 统计 / 清理都只看当前 fm 用户的命名空间，多人共用浏览器互不影响。 */
  function syncAndTrim() {
    if (!backend) return Promise.resolve();
    return backend.meta().then(function (list) {
      const own = list.filter(function (m) { return mine(m.k); });
      const effAt = function (m) {
        const me = mem.get(m.k);
        return (me && me.at > (m.at || 0)) ? me.at : (m.at || 0);
      };
      own.sort(function (a, b) { return effAt(a) - effAt(b); });
      let total = 0;
      let count = own.length;
      own.forEach(function (m) { total += m.bytes || 0; });
      const victims = [];
      for (let i = 0; i < own.length && (total > MAX_TOTAL || count > MAX_ENTRIES); i++) {
        const m = own[i];
        victims.push(m.k);
        total -= m.bytes || 0;
        count--;
      }
      if (!victims.length) { diskEst = { count: count, bytes: total }; return; }
      return Promise.all(victims.map(function (k) {
        return Promise.resolve().then(function () { return backend.del(k); }).catch(function () {});
      })).then(function () { diskEst = { count: count, bytes: total }; });
    }).catch(function (e) { console.warn('[ocache] 淘汰失败', e); });
  }

  function persist(rec) {
    if (!backend || rec.bytes > MAX_ONE) return Promise.resolve();
    const p = Promise.resolve()
      .then(function () { return backend.put(rec); })
      .then(function () {
        if (!diskEst) return syncAndTrim();
        diskEst.count += 1;
        diskEst.bytes += rec.bytes;
        if (diskEst.count > MAX_ENTRIES || diskEst.bytes > MAX_TOTAL) return syncAndTrim();
      })
      .catch(function (e) { console.warn('[ocache] 写入失败（仅保留内存缓存）', e); });
    writes.add(p);
    p.then(function () { writes.delete(p); }, function () { writes.delete(p); });
    return p;
  }

  /* ── 内存层（LRU：访问/写入时移到队尾，超条数或超字节上限淘汰队首）── */
  let memBytes = 0;
  function clearMem() { mem.clear(); memBytes = 0; }
  function memTouch(k, e) {
    const prev = mem.get(k);
    if (prev) memBytes -= prev.bytes || 0;
    mem.delete(k);
    mem.set(k, e);
    memBytes += e.bytes || 0;
    while (mem.size > MAX_MEM_ENTRIES || (memBytes > MAX_MEM_BYTES && mem.size > 1)) {
      const first = mem.keys().next().value;
      const fe = mem.get(first);
      mem.delete(first);
      memBytes -= (fe && fe.bytes) || 0;
    }
  }

  async function readEntry(fk) {
    const hit = mem.get(fk);
    if (hit) {
      hit.at = nowFn();
      memTouch(fk, hit);
      return hit;
    }
    if (!backend) return null;
    let rec = null;
    try { rec = await backend.get(fk); } catch (e) { rec = null; }
    if (!rec || !rec.k || rec.v === undefined) return null;
    const e = {
      v: rec.v,
      t: Number(rec.t) || 0,
      ttl: Number(rec.ttl) || 0,
      keep: Number(rec.keep) || 0,
      at: nowFn(),
      bytes: Number(rec.bytes) || sizeOf(rec.v)
    };
    memTouch(fk, e);
    return e;
  }

  function memPut(fk, val, policy) {
    const t = nowFn();
    const snap = snapshot(val);
    const e = { v: snap.v, t: t, ttl: policy.ttl, keep: policy.keep, at: t, bytes: snap.bytes };
    memTouch(fk, e);
    persist({ k: fk, v: snap.v, t: t, ttl: policy.ttl, keep: policy.keep, at: t, bytes: snap.bytes });
    return e;
  }

  /* 单飞：同 key 并发只发一次 load，调用方各拿一份克隆。
     skip：命中该条件的值（如空歌词）不写缓存，避免把偶发空结果当成稳定数据长期保留 */
  function runLoad(fk, load, policy, skip) {
    const prev = inflight.get(fk);
    if (prev) return prev.then(clone);
    const p = Promise.resolve().then(load).then(function (val) {
      if (skip && skip(val)) return val;
      return memPut(fk, val, policy).v;
    });
    inflight.set(fk, p);
    const done = function () { if (inflight.get(fk) === p) inflight.delete(fk); };
    p.then(done, done);
    return p.then(clone);
  }

  async function lookup(key, load, opts) {
    const o = opts || {};
    const ttl = Math.max(0, Number(o.ttl) || 0);
    const keep = Math.max(ttl, Number(o.keep) || 0);
    const mode = o.mode === 'swr' ? 'swr' : 'fresh';
    const refresh = !!o.refresh;
    const skip = typeof o.skip === 'function' ? o.skip : null;
    const fk = fullKey(key);
    const policy = { ttl: ttl, keep: keep };
    let old = null;
    if (!refresh) {
      old = await readEntry(fk);
      if (old) {
        const age = nowFn() - old.t;
        if (age <= ttl) return clone(old.v);
        if (mode === 'swr' && age <= keep) {
          /* 先返回旧值，后台刷新缓存；失败保留旧值，不打扰当前视图 */
          runLoad(fk, load, policy, skip).catch(function () {});
          return clone(old.v);
        }
      }
    }
    try {
      return await runLoad(fk, load, policy, skip);
    } catch (err) {
      /* 非刷新请求失败：保留期内有旧值就拿它兜底（离线也能看） */
      if (!refresh && old && nowFn() - old.t <= keep) return clone(old.v);
      throw err;
    }
  }

  async function get(key) {
    const e = await readEntry(fullKey(key));
    return e ? clone(e.v) : null;
  }

  function put(key, val, opts) {
    const o = opts || {};
    const ttl = Math.max(0, Number(o.ttl) || 0);
    const keep = Math.max(ttl, Number(o.keep) || 0);
    memPut(fullKey(key), val, { ttl: ttl, keep: keep });
    return Promise.resolve();
  }

  async function del(key) {
    const fk = fullKey(key);
    const e = mem.get(fk);
    if (e) { mem.delete(fk); memBytes -= e.bytes || 0; }
    if (backend) { try { await backend.del(fk); } catch (err) {} }
  }

  async function clear() {
    /* 只清当前 fm 用户命名空间；多人共用浏览器时互不影响 */
    Array.from(mem.keys()).forEach(function (k) {
      if (!mine(k)) return;
      const e = mem.get(k);
      memBytes -= (e && e.bytes) || 0;
      mem.delete(k);
    });
    diskEst = null;
    if (!backend) return;
    try {
      if (!ns) { await backend.clear(); return; }
      const list = await backend.meta();
      await Promise.all(list.filter(function (m) { return mine(m.k); }).map(function (m) {
        return Promise.resolve().then(function () { return backend.del(m.k); }).catch(function () {});
      }));
    } catch (e) { console.warn('[ocache] 清空失败', e); }
  }

  async function stats() {
    let count = 0, bytes = 0;
    if (backend) {
      try {
        const list = (await backend.meta()).filter(function (m) { return mine(m.k); });
        list.forEach(function (m) { count++; bytes += m.bytes || 0; });
        return { count: count, bytes: bytes };
      } catch (e) {}
    }
    mem.forEach(function (e, k) { if (!mine(k)) return; count++; bytes += e.bytes || 0; });
    return { count: count, bytes: bytes };
  }

  /* 测试用：等后台单飞加载和持久化写完 */
  async function waitIdle() {
    while (inflight.size || writes.size) {
      const jobs = Array.from(inflight.values()).concat(Array.from(writes));
      try { await Promise.all(jobs); } catch (e) {}
    }
  }

  FM.ocache = {
    lookup: lookup,
    get: get,
    put: put,
    del: del,
    clear: clear,
    stats: stats,
    _internals: {
      setNow: function (fn) { nowFn = fn; },
      setBackend: function (b) { backend = b || null; diskEst = null; clearMem(); inflight.clear(); },
      setNs: function (s) { ns = (s == null || s === '') ? '' : String(s); },
      setLimits: function (o) {
        const x = o || {};
        if (x.total != null) MAX_TOTAL = Number(x.total);
        if (x.entries != null) MAX_ENTRIES = Number(x.entries);
        if (x.one != null) MAX_ONE = Number(x.one);
        if (x.memBytes != null) MAX_MEM_BYTES = Number(x.memBytes);
        if (x.memEntries != null) MAX_MEM_ENTRIES = Number(x.memEntries);
      },
      waitIdle: waitIdle,
      clearMem: clearMem,
      clone: clone,
      sizeOf: sizeOf,
      mem: mem
    }
  };
})();
