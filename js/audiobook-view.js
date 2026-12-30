/* 本地有声书浏览态的纯逻辑：分类分组 / 续播点选择 / 分批，挂在 FM.audiobookView，
   供 js/ui.js 调用，单测见 test/audiobook-view.test.js。 */
(function (root) {
  'use strict';

  function isVirtual(id) { return id === '__uncat' || id === '__all'; }

  /* homeSections() 的分区 → 标签分组：空分类不出现，虚拟分组（未分类 / 全部）统一叫「其他」 */
  function groups(secs) {
    const out = [];
    (secs || []).forEach(function (sec) {
      const albums = (sec && sec.albums) || [];
      if (!albums.length) return;
      out.push({ id: sec.id, label: isVirtual(sec.id) ? '其他' : (sec.name || ''), albums: albums });
    });
    return out;
  }

  function pickGroup(list, wantId) {
    const groups = list || [];
    for (let i = 0; i < groups.length; i++) if (groups[i].id === wantId) return groups[i];
    return groups[0] || null;
  }

  /* 一组曲目里最近一次没听完的那集及其进度：和专辑详情页「继续播放」同一判定。
     p.t 为 0 / 缺失的记录不参与（保持原行为）。 */
  function resumeEntry(tracks, progressMap) {
    const pm = progressMap || {};
    let best = null, bestAt = 0;
    (tracks || []).forEach(function (t) {
      const p = pm[t.id];
      if (!p || p.done) return;
      if (!p.p || p.p < 10) return;
      if (p.d && p.p >= p.d - 12) return;
      const at = p.t || 0;
      if (at > bestAt) { bestAt = at; best = { t: t, p: p }; }
    });
    return best;
  }

  /* 分类下最近在听的专辑：按各专辑续播点的 p.t 取最大 */
  function pickContinue(albums, tracksOf, progressMap) {
    const pm = progressMap || {};
    let best = null;
    (albums || []).forEach(function (a) {
      const e = resumeEntry(tracksOf(a.id) || [], pm);
      if (!e) return;
      if (!best || (Number(e.p.t) || 0) > (Number(best.p.t) || 0)) best = { a: a, t: e.t, p: e.p };
    });
    return best;
  }

  /* 分批：从 shown 起取 size 条，并返回剩余数量 */
  function batch(list, shown, size) {
    const arr = list || [];
    const start = Math.max(0, Number(shown) || 0);
    const n = Math.max(1, Number(size) || 1);
    const items = arr.slice(start, start + n);
    return { items: items, rest: Math.max(0, arr.length - start - items.length) };
  }

  root.FM = root.FM || {};
  root.FM.audiobookView = {
    groups: groups,
    pickGroup: pickGroup,
    resumeEntry: resumeEntry,
    pickContinue: pickContinue,
    batch: batch
  };
})(window);
