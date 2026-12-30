/* ── 发现页沉浸播放器 · 纯决策函数（便于单测）─────────────────────
   只做「手势结束 / 拖动橡皮带」的判断，不碰 DOM 与播放器状态：
   - decide({dy, dt, H, index, len, hasTail})：松手后该回弹、翻页还是越界提示
   - rubber({dy, index, len, hasTail, ratio})：越界拖动时的阻尼位移
   js/ui.js 的手势层只调用这里，判定口径集中在一处。 */
(function (root) {
  'use strict';

  const SWIPE_MIN_RATIO = 0.4;   /* 位移阈值：0.4 屏高 */
  const SWIPE_MIN_VELOCITY = 0.3; /* 速度阈值：px/ms（快速一甩） */
  const RUBBER_RATIO = 0.35;     /* 越界阻尼系数（≈ 0.35 倍跟手） */
  const MIN_MOVE = 8;            /* 小于 8px 视为轻点，不切歌 */

  function decide(o) {
    const dy = Number(o && o.dy) || 0;
    const dt = Math.max(1, Number(o && o.dt) || 0);
    const H = Number(o && o.H) || 800;
    const index = Number(o && o.index) || 0;
    const len = Number(o && o.len) || 0;
    const hasTail = !!(o && o.hasTail);
    if (len <= 0) return { action: 'none', dir: 0, why: 'empty' };
    if (Math.abs(dy) < MIN_MOVE) return { action: 'snap', dir: 0, why: 'tiny' };
    const dir = dy < 0 ? 1 : -1;                 /* 上滑=下一首 / 下滑=上一首 */
    const velocity = Math.abs(dy) / dt;
    const passed = Math.abs(dy) >= H * SWIPE_MIN_RATIO || velocity >= SWIPE_MIN_VELOCITY;
    if (!passed) return { action: 'snap', dir: 0, why: 'threshold' };
    if (dir > 0) {
      if (index < len - 1) return { action: 'next', dir: 1, why: 'in-queue' };
      if (hasTail) return { action: 'next', dir: 1, why: 'tail' }; /* 队尾：等心动续批 */
      return { action: 'edge', dir: 1, why: 'last' };
    }
    if (index > 0) return { action: 'prev', dir: -1, why: 'in-queue' };
    return { action: 'edge', dir: -1, why: 'first' };
  }

  function rubber(o) {
    const dy = Number(o && o.dy) || 0;
    const ratio = (o && o.ratio != null) ? Number(o.ratio) : RUBBER_RATIO;
    if (!dy) return 0;
    const index = Number(o && o.index) || 0;
    const len = Number(o && o.len) || 0;
    const hasTail = !!(o && o.hasTail);
    const outDown = dy > 0 && index <= 0;
    const outUp = dy < 0 && index >= len - 1 && !hasTail;
    return (outDown || outUp) ? dy * (isFinite(ratio) ? ratio : RUBBER_RATIO) : dy;
  }

  root.FM = root.FM || {};
  root.FM.discoverPlayer = {
    SWIPE_MIN_RATIO,
    SWIPE_MIN_VELOCITY,
    RUBBER_RATIO,
    decide,
    rubber
  };
})(typeof window !== 'undefined' ? window : globalThis);
