'use strict';
/* 「我的」独立浅色页：验证素材引用完整，且静态服务 / 桌面打包都带上了 assets/。
   之前漏掉 serve.js 白名单时，页面能开但所有 /assets/me/*.svg 都是 404。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

test('「我的」页引用的 SVG 素材均存在且会被静态服务与打包包含', () => {
  const ui = fs.readFileSync(path.join(ROOT, 'js', 'ui.js'), 'utf8');
  const refs = new Set();
  for (const m of ui.matchAll(/assets\/me\/([\w.-]+\.svg)/g)) refs.add(m[1]);
  for (const m of ui.matchAll(/\b(?:img|icon):\s*'([\w.-]+\.svg)'/g)) refs.add(m[1]);

  assert.ok(refs.has('banner.svg'), '应识别到页面横幅引用');
  assert.ok(refs.size >= 5, '应识别到观看历史与横幅的素材引用');
  for (const name of refs) {
    const file = path.join(ROOT, 'assets', 'me', name);
    assert.ok(fs.existsSync(file), '缺少素材：' + name);
    assert.ok(fs.readFileSync(file, 'utf8').trimStart().startsWith('<svg'), '素材不是合法 SVG：' + name);
  }

  const serve = fs.readFileSync(path.join(ROOT, 'tools', 'serve.js'), 'utf8');
  assert.ok(serve.includes('assets[/]'), 'serve.js 静态白名单应放行 assets/');

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.build.files.includes('assets/**/*'), 'electron-builder files 应包含 assets/**/*');
});
