/* 在线音乐（GD音乐台 API）接入。
   元数据走本地代理：桌面端 main.js 的 fm:music（IPC），网页/安卓壳 serve.js 的 /api/music/*，
   前端不直接请求上游；音频直链由前端直连播放（player.js 的 track.music 分支，免 CORS）。
   封面：GD 的 types=pic 返回的是 JSON {url}，需先解析出真实图片地址（带内存缓存）再交给 <img>。
   音乐数据来自 GD音乐台 (music.gdstudio.xyz)，CC BY-NC 4.0。 */
(function () {
  const FM = window.FM;
  if (!FM) return;

  const SOURCES = [
    { key: 'netease', label: '网易云' },
    { key: 'kuwo', label: '酷我' },
    { key: 'joox', label: 'joox' }
  ];

  /* 与 ytradio.js 的 ytFetch 同构：桌面端直连主进程，网页/安卓壳走 /api/music/* */
  async function musicFetch(name, params) {
    if (window.fmNative && window.fmNative.isDesktop && window.fmNative.music && !FM.fs.remote) {
      const r = await window.fmNative.music(name, params || {});
      if (!r || !r.ok) throw new Error((r && r.error) || '音乐接口失败');
      return r.data;
    }
    const qs = new URLSearchParams(params || {}).toString();
    const r = await FM.fs.apiFetch('/api/music/' + name + (qs ? '?' + qs : ''));
    let j = null;
    try { j = await r.json(); } catch (e) {}
    if (!r.ok || !j || !j.ok) {
      throw new Error((j && j.error) || ('音乐接口失败（HTTP ' + r.status + '）'));
    }
    return j.data;
  }

  /* 上游图片地址可能是 http，https 页面下会被混合内容拦掉，统一升 https */
  function httpsUrl(u) {
    return /^http:\/\//i.test(String(u || '')) ? 'https://' + String(u).slice(7) : String(u || '');
  }

  function normPic(v) {
    if (v == null || v === '' || v === 0 || v === '0') return '';
    return String(v);
  }

  function normItem(it, source) {
    const artists = Array.isArray(it.artist)
      ? it.artist.map(String)
      : (it.artist ? [String(it.artist)] : []);
    return {
      id: String(it.id != null ? it.id : ''),
      name: String(it.name || ''),
      artist: artists,
      album: String(it.album || ''),
      pic: normPic(it.pic_id != null ? it.pic_id : it.pic),
      lyric_id: String(it.lyric_id != null ? it.lyric_id : (it.id != null ? it.id : '')),
      source: String(it.source || source || 'netease')
    };
  }

  async function search(keyword, opts) {
    const o = opts || {};
    const source = o.source || 'netease';
    const params = {
      source: source,
      name: String(keyword || '').trim(),
      count: o.count == null ? 24 : o.count,
      pages: o.page == null ? 1 : o.page
    };
    const list = await musicFetch('search', params);
    return (Array.isArray(list) ? list : [])
      .map(function (it) { return normItem(it, source); })
      .filter(function (x) { return x.id && x.name; });
  }

  async function songUrl(id, source, br) {
    const data = await musicFetch('url', {
      source: source || 'netease',
      id: String(id),
      br: br == null ? '320' : br
    });
    return {
      url: String((data && data.url) || ''),
      br: (data && data.br) || '',
      size: (data && data.size) || 0
    };
  }

  /* ── 封面：解析 pic_id → 真实图片地址（内存缓存，避免重复请求）── */
  const picCache = new Map();
  function picKey(pic, source, size) { return String(source || 'netease') + '|' + String(pic) + '|' + String(size || '300'); }
  function cachedPic(pic, source, size) {
    const id = normPic(pic);
    if (!id) return '';
    return picCache.get(picKey(id, source, size)) || '';
  }
  async function picUrl(pic, source, size) {
    const id = normPic(pic);
    if (!id) return '';
    const src = source || 'netease';
    const sz = size || '300';
    const k = picKey(id, src, sz);
    if (picCache.has(k)) return picCache.get(k);
    const data = await musicFetch('pic', { source: src, id: id, size: sz });
    const url = httpsUrl((data && data.url) || '');
    if (url) picCache.set(k, url);
    return url;
  }

  function extFromUrl(u) {
    const m = String(u || '').split('#')[0].split('?')[0].match(/\.(mp3|m4a|aac|flac|ogg|opus|wav)$/i);
    return m ? m[1].toLowerCase() : 'mp3';
  }

  function buildTrack(item, opts) {
    const o = opts || {};
    const url = o.url || '';
    const source = o.source || item.source || 'netease';
    const image = (o.image != null ? o.image : cachedPic(item.pic, source)) || '';
    return {
      id: 'music:' + source + ':' + item.id,
      mid: String(item.id),
      kind: 'audio',
      music: true,
      title: item.name,
      sub: (item.artist || []).join(' / '),
      image: image,
      pic: normPic(item.pic),
      rel: '',
      ext: extFromUrl(url),
      albumId: '',
      directUrl: url,
      urls: [url],
      urlAt: url ? Date.now() : 0,
      source: source,
      br: o.br || ''
    };
  }

  FM.music = { SOURCES, search, songUrl, picUrl, cachedPic, buildTrack };
})();
