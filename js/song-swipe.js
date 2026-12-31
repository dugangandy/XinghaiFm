/* ── 音乐全屏播放器滑动切歌 · 纯决策（FM.songSwipe）────────────────────
   只判断队列/循环模式下能不能切、邻页是谁、松手该翻页还是回弹，不碰 DOM。
   - plan({queue, index, loop, heartSession, isMusic})：
       prev/next 各自给出 ok / kind / track
       kind: known（已知邻页，可跟手预览）
             wait （可切但下一首未知：随机播放 / 心动队尾等续批，用占位页）
             edge （已是第一首/最后一首）
             blocked（相邻项不是音乐，跨模式不切）
   - decide / rubber：复用发现页的阈值与判定（js/discover-player.js），
     把「两端能不能切」映射成虚拟的 index/len，避免两套手感参数。
   单测：test/song-swipe.test.js */
(function (root) {
  'use strict';

  function defaultIsMusic(t) { return !!(t && t.music); }

  function fail(len) {
    const r = { ok: false, index: -1, len: Number(len) || 0, prev: { ok: false, kind: 'blocked' }, next: { ok: false, kind: 'blocked' } };
    return r;
  }

  function plan(o) {
    const opts = o || {};
    const queue = Array.isArray(opts.queue) ? opts.queue : [];
    const len = queue.length;
    const index = Number(opts.index);
    const loop = opts.loop || 'all';
    const hasTail = !!opts.heartSession;
    const isMusic = typeof opts.isMusic === 'function' ? opts.isMusic : defaultIsMusic;
    if (!len || !isFinite(index) || index < 0 || index >= len || Math.floor(index) !== index) return fail(len);
    /* 当前曲不是音乐（切到有声书/电台等）时不参与音乐页滑动 */
    if (!isMusic(queue[index])) return fail(len);

    const prev = { ok: false, kind: 'edge' };
    const next = { ok: false, kind: 'edge' };

    /* 上一首：上一项已知；第一条只在列表循环时绕到末项 */
    if (index > 0) {
      const p = queue[index - 1];
      if (isMusic(p)) { prev.ok = true; prev.kind = 'known'; prev.track = p; }
      else prev.kind = 'blocked';
    } else if (loop === 'all' && len > 1) {
      const p = queue[len - 1];
      if (isMusic(p)) { prev.ok = true; prev.kind = 'known'; prev.track = p; }
      else prev.kind = 'blocked';
    }

    /* 下一首：随机时下一首不可预知，用占位页；心动队尾等续批同理 */
    if (loop === 'shuffle' && len > 1) {
      next.ok = true; next.kind = 'wait';
    } else if (index < len - 1) {
      const n = queue[index + 1];
      if (isMusic(n)) { next.ok = true; next.kind = 'known'; next.track = n; }
      else next.kind = 'blocked';
    } else if (hasTail) {
      next.ok = true; next.kind = 'wait';
    } else if (loop === 'all' && len > 1) {
      const n = queue[0];
      if (isMusic(n)) { next.ok = true; next.kind = 'known'; next.track = n; }
      else next.kind = 'blocked';
    }

    return { ok: true, index: index, len: len, prev: prev, next: next };
  }

  /* 把两端是否可切映射成 discoverPlayer.decide 能识别的 index/len */
  function axes(p) {
    const canPrev = !!(p && p.prev && p.prev.ok);
    const canNext = !!(p && p.next && p.next.ok);
    if (canPrev && canNext) return { index: 1, len: 3 };
    if (!canPrev && canNext) return { index: 0, len: 2 };
    if (canPrev && !canNext) return { index: 1, len: 2 };
    return { index: 0, len: 1 };
  }

  function decide(o) {
    const opts = o || {};
    const FM = root.FM || {};
    const D = FM.discoverPlayer;
    const p = opts.plan;
    if (!D) return { action: 'none', dir: 0, why: 'no-module' };
    if (!p || !p.ok) return { action: 'none', dir: 0, why: 'empty' };
    const a = axes(p);
    return D.decide({ dy: opts.dy, dt: opts.dt, H: opts.H, index: a.index, len: a.len, hasTail: false });
  }

  function rubber(o) {
    const opts = o || {};
    const FM = root.FM || {};
    const D = FM.discoverPlayer;
    const dy = Number(opts.dy) || 0;
    const p = opts.plan;
    if (!D || !p || !p.ok || !dy) return 0;
    const a = axes(p);
    return D.rubber({ dy: dy, index: a.index, len: a.len, hasTail: false });
  }

  root.FM = root.FM || {};
  root.FM.songSwipe = {
    plan: plan,
    decide: decide,
    rubber: rubber
  };
})(typeof window !== 'undefined' ? window : globalThis);
