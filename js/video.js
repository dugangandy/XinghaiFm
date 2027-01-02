/* ── js/video.js · 在线视频前端客户端 ──────────────────────────────
 * 元数据走本地代理：桌面本地走 main.js 的 fm:video（IPC），
 * 网页 / 安卓壳走 serve.js 的 /api/video/*（同源会话）。
 * 媒体与封面拿到的都是票据 / 代理地址，sidecar 地址与平台 Cookie 永远不下发到前端。 */
(function () {
  'use strict';
  const FM = window.FM;
  if (!FM) return;

  function isDesktopLocal() {
    return !!(window.fmNative && window.fmNative.isDesktop && window.fmNative.video && !FM.fs.remote);
  }
  /* 桌面「连远程后端」：JSON 能走远端，但流与封面无法在 fm://app 下经远端票据播放，页面据此隐藏在线入口 */
  function isRemoteDesktop() {
    return !!(window.fmNative && window.fmNative.isDesktop && FM.fs.remote);
  }

  async function call(name, params) {
    const p = params || {};
    if (isDesktopLocal()) {
      const r = await window.fmNative.video(name, p);
      if (!r || !r.ok) {
        const e = new Error((r && r.error) || '在线视频接口失败');
        e.status = r && r.status;
        e.code = (r && r.code) || '';
        throw e;
      }
      return r.data;
    }
    const r = await FM.fs.apiFetch('/api/video/' + encodeURIComponent(String(name)), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(p),
      cache: 'no-store'
    });
    if (!r.ok) {
      let msg = '';
      try { msg = (await r.text()).trim(); } catch (e) {}
      const e = new Error(msg || ('在线视频接口失败（HTTP ' + r.status + '）'));
      e.status = r.status;
      try { e.code = r.headers.get('x-video-code') || ''; } catch (e2) {}
      throw e;
    }
    return r.json();
  }

  /* 票据 → 真正可给 <video>/<img> 用的 URL：桌面本地走 fm:// 协议，其余同源 /api/video/*。
     file 是清单 / 流的文件名（stream.m3u8 / stream.mp4）：HLS 相对分片地址靠它做相对解析。 */
  function streamUrl(ticket, file) {
    if (!ticket) return '';
    const t = encodeURIComponent(ticket);
    const f = encodeURIComponent(file || 'stream.mp4');
    return isDesktopLocal()
      ? 'fm://app/vstream/' + t + '/' + f
      : '/api/video/stream/' + t + '/' + f;
  }
  function imageUrl(path) {
    const p = String(path || '');
    if (!p) return '';
    if (/^https?:\/\//i.test(p)) return p;
    if (p.indexOf('/api/v1/image?') !== 0) return '';
    return isDesktopLocal()
      ? 'fm://app/vimage?p=' + encodeURIComponent(p)
      : '/api/video/image?p=' + encodeURIComponent(p);
  }

  async function status() {
    try {
      const s = await call('status', {});
      return s || { enabled: false, ready: false, modes: [] };
    } catch (e) {
      return { enabled: false, ready: false, modes: [], error: (e && e.message) || '视频服务不可用' };
    }
  }
  function channels(mode) { return call('channels', { mode: mode }); }
  function feed(mode, channel, cursor, filter) {
    const p = { mode: mode, channel: channel || '', cursor: cursor || '' };
    if (filter) p.filter = typeof filter === 'string' ? filter : JSON.stringify(filter);
    return call('feed', p);
  }
  function detail(mode, id) { return call('detail', { mode: mode, id: id }); }
  async function play(req) {
    const s = await call('play', req || {});
    if (s) s.streamUrl = streamUrl(s.streamTicket, /hls|live/i.test(String(s.streamType || '')) || s.isLive ? 'stream.m3u8' : 'stream.mp4');
    return s;
  }
  async function transcode(sessionId) {
    const r = await call('transcode', { sessionId: sessionId });
    if (r) r.streamUrl = streamUrl(r.streamTicket, 'stream.mp4');
    return r;
  }
  async function release(sessionId) {
    if (!sessionId) return;
    try { await call('release', { sessionId: sessionId }); } catch (e) {}
  }
  async function progress(body) {
    try { await call('progress', body || {}); } catch (e) {}
  }
  /* 点赞 / 追剧 / 关注（播放页右侧操作栏）：body {source, id, authorId, action, on} */
  function interact(req) { return call('interact', req || {}); }
  function search(q, mode, cursor) { return call('search', { q: q, mode: mode || '', cursor: cursor || '' }); }
  function history(limit) { return call('history', { limit: limit || 30 }); }
  function danmaku(mode, id, ep, seg) { return call('danmaku', { mode: mode, id: id, episodeIndex: ep || 0, seg: seg || 0 }); }

  FM.video = {
    call, status, channels, feed, detail, play, transcode, release, progress, interact, search, history, danmaku,
    streamUrl, imageUrl, isDesktopLocal, isRemoteDesktop
  };
})();
