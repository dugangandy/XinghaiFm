#!/usr/bin/env bash
# 星海 FM · 一键发布
# 用法：bash tools/release.sh
# 流程：git push → ssh 登录服务器 → 切换到项目目录 → git pull → 重启 xinghai-fm → 验证
set -euo pipefail

TARGET="dugang@139.198.29.121"
PORT="21222"
REMOTE_DIR="/Volumes/Macintosh HD/Users/app/XinghaiFm"
SERVICE="xinghai-fm"
PUBLIC_URL="http://139.198.29.121:8889/"

step() { printf '\n==> %s\n' "$*"; }
fail() { printf '\n✗ %s\n' "$*" >&2; exit 1; }

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# 本地敏感配置（已在 .gitignore 忽略）：FM_RELEASE_SSH_PASSWORD='...'
if [ -f "$ROOT/.release.env" ]; then
  # shellcheck disable=SC1091
  . "$ROOT/.release.env"
fi

ASKPASS=""
cleanup() { if [ -n "$ASKPASS" ]; then rm -f "$ASKPASS"; fi; }
trap cleanup EXIT
if [ -n "${FM_RELEASE_SSH_PASSWORD:-}" ]; then
  # 用 OpenSSH 自带 askpass 自动填密码（Windows Git Bash 下 sshpass 不生效）
  ASKPASS="$(mktemp)"
  printf '#!/bin/sh\nprintf "%%s" "$FM_SSH_PW"\n' > "$ASKPASS"
  chmod 700 "$ASKPASS"
  export FM_SSH_PW="$FM_RELEASE_SSH_PASSWORD"
fi

run_ssh() {
  if [ -n "$ASKPASS" ]; then
    SSH_ASKPASS="$ASKPASS" SSH_ASKPASS_REQUIRE=force DISPLAY="${DISPLAY:-:0}" \
      ssh -p "$PORT" -o ConnectTimeout=15 -o PubkeyAuthentication=no \
      -o PreferredAuthentications=password,keyboard-interactive "$TARGET" "$1"
  else
    ssh -p "$PORT" -o ConnectTimeout=15 "$TARGET" "$1"
  fi
}

command -v git >/dev/null 2>&1 || fail "未找到 git"
command -v ssh >/dev/null 2>&1 || fail "未找到 ssh"
command -v curl >/dev/null 2>&1 || fail "未找到 curl"

BRANCH="$(git symbolic-ref --short -q HEAD || true)"
[ -n "$BRANCH" ] || fail "当前不在任何分支上（detached HEAD），无法发布"
HEAD_SHA="$(git rev-parse HEAD)"

DIRTY="$(git status --porcelain --untracked-files=no)"
if [ -n "$DIRTY" ]; then
  printf '⚠ 工作区有未提交的改动，这些改动不会被推送/部署：\n'
  printf '%s\n' "$DIRTY"
fi

step "1/3 推送代码：git push origin $BRANCH"
git push origin "$BRANCH"

step "2/3 登录服务器拉取代码并重启服务（$TARGET:$PORT）"
printf '    项目目录：%s\n' "$REMOTE_DIR"
printf -v REMOTE_CMD 'bash -s -- %q %q %q %q' "$REMOTE_DIR" "$BRANCH" "$HEAD_SHA" "$SERVICE"
run_ssh "$REMOTE_CMD" <<'REMOTE'
set -euo pipefail
REMOTE_DIR="$1"
BRANCH="$2"
EXPECTED_SHA="$3"
SERVICE="$4"

cd "$REMOTE_DIR"

ACTUAL_BRANCH="$(git rev-parse --abbrev-ref HEAD)"
if [ "$ACTUAL_BRANCH" != "$BRANCH" ]; then
  echo "✗ 服务器当前分支（$ACTUAL_BRANCH）与本地分支（$BRANCH）不一致，停止发布" >&2
  exit 1
fi

echo "拉取代码：git pull"
git pull

ACTUAL_SHA="$(git rev-parse HEAD)"
if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  echo "✗ 服务器 HEAD（$ACTUAL_SHA）与本地提交（$EXPECTED_SHA）不一致，拉取未生效" >&2
  exit 1
fi
echo "当前提交：$(git log -1 --oneline)"

# 优先用 PATH 里的 supervisorctl（用户日常方式），不可用时退回项目 venv + 项目配置
CONF="$PWD/supervisor/supervisord.conf"
PLAIN_OK=0
if command -v supervisorctl >/dev/null 2>&1; then
  case "$(supervisorctl status "$SERVICE" 2>&1 || true)" in
    "$SERVICE"[[:space:]]*) PLAIN_OK=1 ;;
  esac
fi
if [ "$PLAIN_OK" = 1 ]; then
  sup() { supervisorctl "$@"; }
else
  VENV_SUP="$HOME/.supervisor/venv/bin/supervisorctl"
  [ -x "$VENV_SUP" ] || { echo "✗ 找不到可用的 supervisorctl（PATH 与 ~/.supervisor/venv 均不可用）" >&2; exit 1; }
  case "$("$VENV_SUP" -c "$CONF" status "$SERVICE" 2>&1 || true)" in
    "$SERVICE"[[:space:]]*) ;;
    *) echo "✗ 无法通过 supervisorctl 连接 supervisord" >&2; exit 1 ;;
  esac
  sup() { "$VENV_SUP" -c "$CONF" "$@"; }
fi

echo "重启服务：supervisorctl restart $SERVICE"
sup restart "$SERVICE"

echo "等待服务进入 RUNNING…"
LINE=""
STATE=""
for _ in $(seq 1 45); do
  LINE="$(sup status "$SERVICE" 2>&1 || true)"
  case "$LINE" in
    *RUNNING*) STATE="RUNNING"; break ;;
    *FATAL*|*BACKOFF*|*STOPPED*) STATE="FAILED"; break ;;
  esac
  sleep 1
done
if [ "$STATE" != "RUNNING" ]; then
  echo "✗ 服务未正常运行：${LINE:-拿不到状态}" >&2
  echo "最近日志（$HOME/.supervisor/logs/$SERVICE.log）：" >&2
  tail -n 20 "$HOME/.supervisor/logs/$SERVICE.log" 2>/dev/null >&2 || true
  exit 1
fi
echo "✓ $LINE"
REMOTE

step "3/3 验证公网访问：$PUBLIC_URL"
CODE="000"
for _ in $(seq 1 20); do
  CODE="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$PUBLIC_URL" || true)"
  case "$CODE" in
    2*|3*) break ;;
  esac
  sleep 2
done
case "$CODE" in
  2*|3*) printf '✓ HTTP %s（%s）\n' "$CODE" "$PUBLIC_URL" ;;
  *) fail "公网验证失败（HTTP ${CODE:-000}）：$PUBLIC_URL" ;;
esac

printf '\n发布完成：%s @ %s\n' "$BRANCH" "$(git log -1 --oneline)"
