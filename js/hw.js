/* 硬件加速状态：preload 早已就绪，这里在样式表之前挂好 class，避免首帧从轻特效闪到全特效。
   改成外部脚本，服务端 CSP 是 script-src 'self'，内联脚本会被拦下。 */
try {
  if (window.fmNative && window.fmNative.gpuAccel) document.documentElement.classList.add('hw');
} catch (e) {}

/* 浅色主题信号：安卓壳「外观」切换时会注入 / 移除 #fmAndroidTheme 样式（内容非空 = 浅色）。
   同步成 html.fm-light，供没走全局 CSS 变量的页面（如电台播放页）做浅色覆盖。 */
(function () {
  function sync() {
    var el = null;
    try { el = document.getElementById('fmAndroidTheme'); } catch (e) {}
    var light = !!(el && el.textContent && el.textContent.trim());
    var html = document.documentElement;
    if (html.classList.contains('fm-light') === light) return;
    html.classList.toggle('fm-light', light);
    /* 通知需要跟着主题切系统栏 / 重绘的脚本（全屏播放页的系统栏明暗） */
    try { document.dispatchEvent(new CustomEvent('fm-theme')); } catch (e) {}
  }
  function start() {
    sync();
    if (window.MutationObserver && document.head) {
      new MutationObserver(sync).observe(document.head, { childList: true, subtree: true, characterData: true });
    }
  }
  if (document.head) start(); else document.addEventListener('DOMContentLoaded', start);
})();
