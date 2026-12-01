#!/usr/bin/env bash
#
# 一键发布：构建 + 推送源码到 main + 推送产物到 gh-pages。
#
# WHY TWO PUSHES
# --------------
# GitHub Pages can only host static files; it does not run a build. So the site it serves
# lives on an orphan `gh-pages` branch that contains ONLY the built `dist/` output, while
# `main` keeps the sources. This script does both halves in one command.
#
# USAGE
#   bash tools/deploy.sh                          # 默认提交信息
#   bash tools/deploy.sh "改进了水面折射"           # 自定义提交信息
#
# 日常更新只需要这一条命令。

set -euo pipefail

MSG="${1:-update: $(date '+%Y-%m-%d %H:%M')}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

say()  { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
die()  { printf '\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }

[ -d .git ] || die "不是 git 仓库"
git remote get-url origin >/dev/null 2>&1 || die "没有 origin remote"

# ---------------------------------------------------------------- 1. build
say "1/3 构建（含类型检查）"
npm run build
[ -f dist/index.html ] || die "构建失败：dist/index.html 不存在"

COUNT=$(find dist -type f | wc -l | tr -d ' ')
say "构建完成：${COUNT} 个文件"

# ---------------------------------------------------------------- 2. push source
say "2/3 推送源码到 main"
git add -A
if git diff --cached --quiet; then
  echo "没有源码变更"
else
  git -c user.name="${GIT_AUTHOR_NAME:-West Lake Explorer}" \
      -c user.email="${GIT_AUTHOR_EMAIL:-dev@westlake.local}" \
      commit -m "$MSG"
fi
git push origin main

# ---------------------------------------------------------------- 3. push build
say "3/3 推送构建产物到 gh-pages"

# This directory is intentionally inside the repo (NOT mktemp): mktemp failed under this
# sandbox and the script once ran git-init in the PROJECT ROOT, which created a gh-pages
# branch out of the whole source tree. A fixed path plus a guard against the project root
# is the safe form.
STAGE="$ROOT/.deploy-stage"
rm -rf "$STAGE"
mkdir -p "$STAGE"
cp -r dist/. "$STAGE"/
touch "$STAGE/.nojekyll"   # tell Pages not to run Jekyll

# Guard: never let the staging dir be the project root.
[ "$(cd "$STAGE" && pwd)" != "$ROOT" ] || die "暂存目录异常，中止"

cd "$STAGE"
git init -q
git add -A
git -c user.name="${GIT_AUTHOR_NAME:-West Lake Explorer}" \
    -c user.email="${GIT_AUTHOR_EMAIL:-dev@westlake.local}" \
    commit -q -m "$MSG"
git branch -M gh-pages
git remote add origin "$(cd "$ROOT" && git remote get-url origin)"
git push -f origin gh-pages
cd "$ROOT"
rm -rf "$STAGE"

# GitHub Pages 需要 30-90 秒重新构建
REMOTE=$(git remote get-url origin)
SLUG=$(echo "$REMOTE" | sed -E 's#.*github\.com[:/]([^/]+)/([^/.]+)(\.git)?#\1/\2#')

cat <<EOF

────────────────────────────────────────────────────────
发布完成

  站点:  https://$(echo "$SLUG" | tr '[:upper:]' '[:lower:]' | sed 's#/#.github.io/#')/
  仓库:  $REMOTE

  GitHub Pages 会在 30-90 秒内重新构建。
  如果页面还是旧的，强制刷新（Ctrl+Shift+R）。
────────────────────────────────────────────────────────
EOF
