/* ── preload.js · 暴露给渲染进程的原生能力 ────────────── */
const { contextBridge, ipcRenderer } = require('electron');

/* 远程后端配置（remote.json）：启动时同步读一次，页面据此决定走本地 IPC 还是远端 API */
let remote = null;
try { remote = ipcRenderer.sendSync('fm:remote'); } catch (e) {}

/* 应用版本号：main 里 app.getVersion() 同步取一次 */
let appVersion = '';
try { appVersion = ipcRenderer.sendSync('fm:version') || ''; } catch (e) {}

/* 是否启用了硬件加速：界面据此决定上不上重特效（毛玻璃、混合模式、逐帧动画） */
let gpuAccel = false;
try { gpuAccel = !!ipcRenderer.sendSync('fm:gpu'); } catch (e) {}

contextBridge.exposeInMainWorld('fmNative', {
  isDesktop: true,
  remote: remote,
  gpuAccel: gpuAccel,
  setRemote: (cfg) => ipcRenderer.invoke('fm:setRemote', cfg),
  platform: process.platform,
  electron: process.versions.electron,
  version: appVersion,
  libs: () => ipcRenderer.invoke('fm:libs'),
  addLib: (p) => ipcRenderer.invoke('fm:addLib', p),
  activate: (id) => ipcRenderer.invoke('fm:activate', id),
  renameLib: (id, name) => ipcRenderer.invoke('fm:renameLib', id, name),
  /* 目录结构：flat / cat / auto（老版本只有布尔版 setLibDirGroup） */
  setLibDirMode: (id, mode) => ipcRenderer.invoke('fm:setLibDirMode', id, mode),
  setLibDirGroup: (id, on) => ipcRenderer.invoke('fm:setLibDirGroup', id, on),
  /* 目录自动监听开关：只改 fm.db 的库记录，主进程随即启停 chokidar */
  setLibWatch: (id, on) => ipcRenderer.invoke('fm:setLibWatch', id, on),
  relocate: (id) => ipcRenderer.invoke('fm:relocate', id),
  removeLib: (id) => ipcRenderer.invoke('fm:removeLib', id),
  /* refresh=true 跳过扫描缓存真的走盘（前端「重新扫描」）；平时读主进程缓存的扫描结果 */
  scan: (refresh) => ipcRenderer.invoke('fm:scan', !!refresh),
  /* libId：封面索引 / 写入 / 删除都按调用方指定的库落，不依赖主进程的「当前库」 */
  covers: (libId) => ipcRenderer.invoke('fm:covers', libId),
  searchCover: (title, opts) => ipcRenderer.invoke('fm:searchCover', title, opts),
  saveCover: (dirName, payload, libId) => ipcRenderer.invoke('fm:saveCover', dirName, payload, libId),
  deleteCover: (dirName, libId) => ipcRenderer.invoke('fm:deleteCover', dirName, libId),
  openLib: (id) => ipcRenderer.invoke('fm:openLib', id),
  reveal: (rel) => ipcRenderer.invoke('fm:reveal', rel),
  /* 云听元数据代理（签名在主进程做），返回 { ok, data } 或 { ok:false, error } */
  yt: (name, params) => ipcRenderer.invoke('fm:yt', name, params),
  /* 所在省份（IP 粗定位）：{ ok, data: { code, name, city, located } } */
  geo: () => ipcRenderer.invoke('fm:geo'),
  /* 在线音乐（网易云）代理：返回 { ok, data } 或 { ok:false, error } */
  online: (name, params) => ipcRenderer.invoke('fm:online', name, params),
  /* 喜马拉雅有声书代理：返回 { ok, data } 或 { ok:false, error, status, code }
     name 含 sources / setSources（设置页「有声书来源」开关读写） */
  xmly: (name, params) => ipcRenderer.invoke('fm:xmly', name, params),
  /* 云听点播有声书代理：返回 { ok, data } 或 { ok:false, error, status, code } */
  yting: (name, params) => ipcRenderer.invoke('fm:yting', name, params),
  /* 在线视频（MyDouyin sidecar + BFF）：返回 { ok, data } 或 { ok:false, error, status, code } */
  video: (name, params) => ipcRenderer.invoke('fm:video', name, params),
  /* 打开云听官方页面（仅限 https://*.radio.cn） */
  openExternal: (url) => ipcRenderer.invoke('fm:openExternal', url),
  /* 转码：flv 先重封装成 mp4 再播，返回 { url } 或 { error }。
     id 用来取消：页面切到别的集时调 cancelPrepare(id)，主进程会停掉这次转码 */
  prepare: (rel, id) => ipcRenderer.invoke('fm:prepare', rel, id),
  cancelPrepare: (id) => ipcRenderer.send('fm:tcCancel', id),
  probeDur: (rel) => ipcRenderer.invoke('fm:probeDur', rel),
  /* 转码进度（同一时间只有一个任务在跑），页面据此显示百分比 */
  onTc: (cb) => ipcRenderer.on('fm:tc', (e, info) => { try { cb(info); } catch (err) {} }),
  /* saveMeta 只用于导出 .fm-meta.json 快照；读写分类/进度一律走 meta / metaPatch */
  saveMeta: (libPath, json) => ipcRenderer.invoke('fm:saveMeta', libPath, json),
  loadMeta: (libPath) => ipcRenderer.invoke('fm:loadMeta', libPath),
  meta: (libId) => ipcRenderer.invoke('fm:meta', libId),
  metaPatch: (libId, patch) => ipcRenderer.invoke('fm:metaPatch', libId, patch),
  favs: (libId) => ipcRenderer.invoke('fm:favs', libId),
  setFav: (libId, albumId, on) => ipcRenderer.invoke('fm:setFav', libId, albumId, on),
  favTracks: (libId) => ipcRenderer.invoke('fm:favTracks', libId),
  setFavTrack: (libId, trackId, on) => ipcRenderer.invoke('fm:setFavTrack', libId, trackId, on),
  /* 收听时长统计：增量上报（day/秒数/小时/分类）与区间查询 */
  listenAdd: (day, deltaSecs, hour, catId) => ipcRenderer.invoke('fm:listenAdd', day, deltaSecs, hour, catId),
  listenQuery: (fromDay, toDay) => ipcRenderer.invoke('fm:listenQuery', fromDay, toDay),
  /* 专辑 Top5 榜：批量增量上报与榜单查询（libId 为空 = 全库） */
  listenAlbumAdd: (items) => ipcRenderer.invoke('fm:listenAlbumAdd', items),
  listenAlbumTop: (libId, limit) => ipcRenderer.invoke('fm:listenAlbumTop', libId, limit),
  /* 后台补完封面时通知一次，页面据此重读封面索引 */
  onCovers: (cb) => ipcRenderer.on('fm:covers', (e, info) => { try { cb(info); } catch (err) {} })
});
