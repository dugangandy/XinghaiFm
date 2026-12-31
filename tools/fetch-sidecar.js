#!/usr/bin/env node
/* ── tools/fetch-sidecar.js · 准备在线视频 sidecar（mydouyin-web）─────
 *
 * 从钉住的上游 commit 构建 mydouyin-web（Go 1.27.3+，CGO_ENABLED=0，
 * -tags mydouyin_web），产物放到 tools/bin/<platform>-<arch>/mydouyin-web[.exe]，
 * 同时拷贝上游 LICENSE / NOTICE（Apache-2.0 要求随分发保留）并写 .built.json 记录来源。
 * 该目录不进 git（tools/bin/ 已忽略）；要出带视频功能的安装包时先跑一次：
 *   npm run sidecar              # 已有同 commit 产物则跳过；来源不符会重建
 *   npm run sidecar -- --force   # 强制重建
 *   npm run sidecar -- --optional # 供 dist 脚本调用：失败只告警，不阻断打包
 *
 * 不自动升级：version / commit 在 package.json 的 mydouyin 字段里钉死。
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const META = PKG.mydouyin || {};
const VERSION = String(META.version || '');
const COMMIT = String(META.commit || '');
const FORCE = process.argv.includes('--force');
const OPTIONAL = process.argv.includes('--optional');
/* --target=<platform>-<arch> 可交叉编译别的平台（纯 Go，CGO_ENABLED=0）：
 *   npm run sidecar -- --target=darwin-arm64   # macOS Apple Silicon → tools/bin/darwin-arm64/
 *   npm run sidecar -- --target=darwin-x64     # macOS Intel        → tools/bin/darwin-x64/
 *   npm run sidecar -- --target=linux-x64      # Linux 服务器       → tools/bin/linux-x64/
 * 目录名用 Node 的 process.arch 写法（x64 / arm64），与 tools/video.js 的 binaryPath 一致 */
const argTarget = (process.argv.find(function (a) { return a.indexOf('--target=') === 0; }) || '').slice('--target='.length);
const TARGET_ID = argTarget || (process.platform + '-' + process.arch);
const GO_OS = ({ win32: 'windows', darwin: 'darwin', linux: 'linux' })[String(TARGET_ID).split('-')[0]] || '';
const NODE_ARCH = String(TARGET_ID).split('-')[1] || '';
const GO_ARCH = ({ x64: 'amd64', amd64: 'amd64', arm64: 'arm64' })[NODE_ARCH] || '';
const IS_WIN = TARGET_ID.indexOf('win32-') === 0;
const BIN_NAME = IS_WIN ? 'mydouyin-web.exe' : 'mydouyin-web';
const BIN_DIR = path.join(ROOT, 'tools', 'bin', TARGET_ID);
const TARGET = path.join(BIN_DIR, BIN_NAME);
const STAMP = path.join(BIN_DIR, '.built.json');
if (!GO_OS || !GO_ARCH) {
  console.error('[sidecar] 不支持的 --target：' + TARGET_ID + '（可用：win32-x64 / darwin-arm64 / darwin-x64 / linux-x64 / linux-arm64）');
  process.exit(OPTIONAL ? 0 : 1);
}

function run(cmd, args, opts) {
  const r = spawnSync(cmd, args, Object.assign({ stdio: 'inherit', cwd: ROOT }, opts || {}));
  if (r.error) throw r.error;
  if (r.status !== 0) {
    const e = new Error(cmd + ' 退出码 ' + r.status);
    e.status = r.status;
    throw e;
  }
}

function stampMatches() {
  try {
    const j = JSON.parse(fs.readFileSync(STAMP, 'utf8'));
    return !!(j && j.commit === COMMIT && String(j.version || '') === VERSION && String(j.target || '') === TARGET_ID);
  } catch (e) { return false; }
}

function fail(msg) {
  console.error('[sidecar] 失败：' + msg);
  console.error('         需要本机可用的 Go（go.mod 要求 1.27.3，auto 工具链会自动下载）与 git；');
  console.error('         也可手动把 mydouyin-web' + (IS_WIN ? '.exe' : '') + ' 放到 ' + BIN_DIR);
  process.exit(OPTIONAL ? 0 : 1);
}

if (!COMMIT) fail('package.json 缺少 mydouyin.commit，无法定位上游版本');

if (!FORCE && fs.existsSync(TARGET) && fs.statSync(TARGET).size > 1024 * 1024 && stampMatches()) {
  console.log('[sidecar] 已是钉住版本（' + COMMIT.slice(0, 12) + '）：' + TARGET + '（跳过；--force 强制重建）');
  process.exit(0);
}

const SRC = path.join(ROOT, '.tmp-sidecar-src');
try {
  if (fs.existsSync(path.join(SRC, 'go.mod'))) {
    const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: SRC, encoding: 'utf8' });
    if (String(head.stdout || '').trim() !== COMMIT) {
      console.log('[sidecar] 同步上游 ' + COMMIT.slice(0, 12) + ' …');
      run('git', ['fetch', '--depth', '1', 'origin', COMMIT], { cwd: SRC });
      run('git', ['checkout', '--detach', 'FETCH_HEAD'], { cwd: SRC });
    }
  } else {
    fs.rmSync(SRC, { recursive: true, force: true });
    fs.mkdirSync(SRC, { recursive: true });
    run('git', ['init', '-q'], { cwd: SRC });
    run('git', ['remote', 'add', 'origin', 'https://github.com/margbug01/MyDouyin.git'], { cwd: SRC });
    console.log('[sidecar] 拉取上游 ' + COMMIT.slice(0, 12) + ' …');
    run('git', ['fetch', '--depth', '1', 'origin', COMMIT], { cwd: SRC });
    run('git', ['checkout', '--detach', 'FETCH_HEAD'], { cwd: SRC });
  }
  fs.mkdirSync(BIN_DIR, { recursive: true });
  const ldflags = '-s -w' + (VERSION ? ' -X douyin/internal/webclient.Version=' + VERSION : '');
  console.log('[sidecar] 构建 ' + BIN_NAME + '（' + GO_OS + '/' + GO_ARCH + '，Go 1.27.3+，首次会下载工具链与依赖，较慢）…');
  run('go', ['build', '-tags', 'mydouyin_web', '-trimpath', '-ldflags', ldflags, '-o', TARGET, './cmd/mydouyin-web'], {
    cwd: SRC,
    env: Object.assign({}, process.env, { CGO_ENABLED: '0', GOFLAGS: '-mod=mod', GOOS: GO_OS, GOARCH: GO_ARCH })
  });
  for (const f of ['LICENSE', 'NOTICE']) {
    const from = path.join(SRC, f);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(BIN_DIR, f + '.MyDouyin.txt'));
  }
  fs.writeFileSync(STAMP, JSON.stringify({
    version: VERSION, commit: COMMIT, target: TARGET_ID, goos: GO_OS, goarch: GO_ARCH, bin: BIN_NAME,
    size: fs.statSync(TARGET).size, builtAt: new Date().toISOString()
  }, null, 2) + '\n');
  const sz = fs.statSync(TARGET).size;
  console.log('[sidecar] 完成：' + TARGET + '（' + (sz / 1048576).toFixed(1) + ' MB，上游 v' + (VERSION || '?') + '）');
} catch (e) {
  fail((e && e.message) || String(e));
}
