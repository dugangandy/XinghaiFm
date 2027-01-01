/* ── safe.js · 登录页那点安全工具 ────────────────────
 * 单独放一个模块，方便用 node:test 直接测：
 *   node --test test
 */
'use strict';

/* HTML 转义：外部输入插进标签前必须过一遍 */
function escHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
  });
}

/* 登录后跳回哪儿：只认站内单斜杠开头的相对路径。
   挡掉 //evil.com 这类协议相对跳转（浏览器会当外站），顺手去掉控制字符防头部注入 */
function safeNext(v) {
  const s = String(v || '').replace(/[\u0000-\u001f\u007f]/g, '');
  return /^\/(?![/\\])/.test(s) ? s : '/';
}

/* 静态资源相对路径校验：先按解码后的字符串逐段检查，禁止空段 / . / .. /
   反斜杠 / NUL，再限制到白名单目录。只对原始字符串做前缀匹配会被
   "js%2f..%2f.release.env" 这类编码斜杠绕过（解码后变成 js/../.release.env）。 */
function isStaticRel(v) {
  const rel = String(v == null ? '' : v);
  if (rel === 'index.html') return true;
  if (!/^(css|js|build|assets)\//.test(rel)) return false;
  const segs = rel.split('/');
  return segs.every(function (s) {
    return !!s && s !== '.' && s !== '..' && s.indexOf('\\') < 0 && s.indexOf('\0') < 0;
  });
}

/* 静态资源缓存策略：字体分片按版本目录（assets/fonts/v1/...）存放，内容不可变，
   给长缓存避免每次启动重验上百个请求；其余资源走 no-cache + ETag 回源校验。
   前缀比较统一转小写，避免大小写差异漏判。 */
function cacheControlFor(rel) {
  return String(rel == null ? '' : rel).toLowerCase().indexOf('assets/fonts/') === 0
    ? 'public, max-age=31536000, immutable'
    : 'no-cache';
}

/* 微信小程序「业务域名」校验文件：域名根路径下的单层 /xxxx.txt，必须免登录可读，
   否则小程序后台保存业务域名时校验失败。只认一层文件名，挡掉路径穿越与隐藏文件。 */
function wxVerifyName(p) {
  const m = /^\/([A-Za-z0-9_-][A-Za-z0-9_.-]*\.txt)$/.exec(String(p == null ? '' : p));
  if (!m) return '';
  return m[1].indexOf('..') >= 0 ? '' : m[1];
}

module.exports = { escHtml, safeNext, isStaticRel, cacheControlFor, wxVerifyName };
