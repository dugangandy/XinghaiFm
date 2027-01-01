/* ── movie-title.js · 电影目录/文件名 → 干净片名 ─────────────────
   本地电影库卡片（js/ui.js）与封面刮削（cover-fetch.js）共用同一套解析，
   避免两边口径漂移。浏览器挂到 FM.movieTitle，Node 直接 require。 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FM = root.FM || {};
    root.FM.movieTitle = api;
  }
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const MOVIE_YEAR_RE = /(?:^|[^\d])(19\d{2}|20[0-2]\d)(?:[^\d]|$)/;
  const PURE_YEAR = /^(?:19\d{2}|20[0-2]\d)$/;
  /* 紧贴片名末尾的年份：「控方证人1957」「流浪地球2-2023」 */
  const TAIL_YEAR = /^(.*?)[\s\-–—·]*(19\d{2}|20[0-2]\d)$/;
  const VIDEO_EXT_RE = /\.(?:mp4|m4v|mov|webm|ogv|flv|mkv|avi|ts|m2ts|wmv|rmvb)$/i;
  const MOVIE_NOISE = {
    bluray: 1, 'blu-ray': 1, bdrip: 1, 'web-dl': 1, webdl: 1, webrip: 1, hdtv: 1, hdrip: 1,
    remux: 1, hdr: 1, hdr10: 1, dv: 1, atmos: 1, truehd: 1, dts: 1, x264: 1, x265: 1, h264: 1, h265: 1,
    hevc: 1, avc: 1, aac: 1, ac3: 1, hd: 1, bd: 1, '1080p': 1, '2160p': 1, '720p': 1, '480p': 1, '4k': 1, '8k': 1,
    h264: 1, h265: 1, mp4: 1, mkv: 1, chs: 1, cht: 1, gb: 1, big5: 1, sub: 1, subs: 1,
    '国语': 1, '粤语': 1, '中字': 1, '双字': 1, '中英': 1, '中英双字': 1, '字幕': 1, '高清': 1, '超清': 1,
    '蓝光': 1, '蓝光原盘': 1, '原盘': 1, '加长版': 1, '未删减': 1, '完整版': 1, '导演剪辑版': 1, '国语版': 1, '粤语版': 1
  };

  function yearOf(name) {
    const s = String(name || '');
    /* 先看括号里的年份（「1917 (2019)」这种片名本身是数字的不能用第一个四位数当成年份），
       其次取最后出现的四位数年份（「流浪地球2.2023.2160p」中间夹着分辨率词） */
    const br = s.match(/[（(\[【]\s*(19\d{2}|20[0-2]\d)\s*[）)\]】]/);
    if (br) return br[1];
    const all = s.match(new RegExp(MOVIE_YEAR_RE.source, 'g')) || [];
    if (!all.length) return '';
    const m = all[all.length - 1].match(/(19\d{2}|20[0-2]\d)/);
    return m ? m[1] : '';
  }

  /* 目录名/文件名 → 干净片名：剥媒体扩展名与括号标签，点/下划线换空格，
     遇到年份或清晰度词就截断；片名本身是年份（1917、2012）时保留该年份。
     fallback 可传函数或字符串：标题全由噪音词组成时兜底（cover-fetch 沿用 titleOf）。 */
  function movieTitleOf(name, fallback) {
    let s = String(name || '').trim();
    if (!s) return '';
    s = s.replace(VIDEO_EXT_RE, '');
    const raw = s;
    const book = s.match(/^《([^》]+)》/);
    if (book) s = book[1] + s.slice(book[0].length);
    let prev;
    do { prev = s; s = s.replace(/[（(\[【][^）)\]】]*[）)\]】]/g, ' '); } while (s !== prev);
    s = s.replace(/[._]+/g, ' ');
    const out = [];
    let stop = false;
    String(s).split(/[\s丨|｜]+/).filter(Boolean).forEach(function (tk) {
      if (stop) return;
      const low = String(tk).toLowerCase();
      if (MOVIE_NOISE[low]) { stop = true; return; }
      const ym = tk.match(TAIL_YEAR);
      if (ym) {
        const pre = ym[1].replace(/[\s\-–—·]+$/, '').trim();
        if (!pre) {
          /* 纯年份 token：只有前面已经拿到片名时才当成年份撇掉；
             否则它就是片名本身（1917 / 2012 / 1917.2019 → 1917） */
          if (out.length) { stop = true; return; }
          out.push(tk);
          return;
        }
        /* 年份紧贴片名尾部（控方证人1957）：留下前半段，后面都是尾巴 */
        out.push(pre);
        stop = true;
        return;
      }
      out.push(tk);
    });
    const t = out.join(' ').trim();
    if (t) return t;
    if (typeof fallback === 'function') {
      const f = fallback(raw);
      if (f) return f;
    } else if (typeof fallback === 'string' && fallback) {
      return fallback;
    }
    return raw.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim() || raw;
  }

  return { yearOf: yearOf, movieTitleOf: movieTitleOf };
});
