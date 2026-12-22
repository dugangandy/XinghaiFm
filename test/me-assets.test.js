'use strict';
/* 页面静态素材引用完整性：js/ui.js 里引用的 SVG 素材都要存在，
   且静态服务 / 桌面打包都带上了 assets/（之前漏掉 serve.js 白名单时页面素材会 404）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

test('页面引用的 SVG 素材均存在且会被静态服务与打包包含', () => {
  const ui = fs.readFileSync(path.join(ROOT, 'js', 'ui.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const refs = new Set();
  for (const src of [ui, html]) {
    for (const m of src.matchAll(/assets\/[\w./-]+\.svg/g)) refs.add(m[0]);
  }
  for (const m of ui.matchAll(/\b(?:img|icon):\s*'([\w.-]+\.svg)'/g)) refs.add('assets/me/' + m[1]);

  assert.ok(refs.size >= 4, '应识别到页面引用的静态素材');
  for (const rel of refs) {
    const file = path.join(ROOT, rel);
    assert.ok(fs.existsSync(file), '缺少素材：' + rel);
    assert.ok(fs.readFileSync(file, 'utf8').trimStart().startsWith('<svg'), '素材不是合法 SVG：' + rel);
  }

  const serve = fs.readFileSync(path.join(ROOT, 'tools', 'serve.js'), 'utf8');
  assert.ok(serve.includes('assets[/]'), 'serve.js 静态白名单应放行 assets/');

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.build.files.includes('assets/**/*'), 'electron-builder files 应包含 assets/**/*');
});
