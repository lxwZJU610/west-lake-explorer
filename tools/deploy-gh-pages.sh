#!/usr/bin/env bash
#
# One-command deploy of West Lake Explorer to GitHub Pages.
#
# WHAT IT DOES
# ------------
#   * rebuilds dist/
#   * creates a git repo if there is none
#   * pushes the SOURCE to `main`
#   * pushes the BUILD OUTPUT to an orphan `gh-pages` branch (Pages serves that branch)
#   * enables Pages through the GitHub API
#
# WHY AN ORPHAN BRANCH
# --------------------
# Pages serves whatever is on the branch, so the branch has to contain the built site at its
# root — not the TypeScript sources. An orphan branch keeps `dist/` from being committed to
# `main` (where it is gitignored) while still giving Pages exactly what it needs.
#
# USAGE
#   bash tools/deploy-gh-pages.sh                 # uses the repo this directory belongs to
#   bash tools/deploy-gh-pages.sh my-repo-name    # creates a repo with this name
#
# REQUIREMENTS
#   git, npm, and the GitHub CLI (`gh`) logged in via `gh auth login`.

set -euo pipefail

REPO_NAME="${1:-west-lake-explorer}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m%s\033[0m\n' "$*" >&2; }
die() { printf '\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }

# ---------------------------------------------------------------- preflight
say "检查依赖"

command -v git >/dev/null 2>&1 || die "未找到 git。请先安装 Git。"
command -v npm >/dev/null 2>&1 || die "未找到 npm。请先安装 Node.js。"

HAS_GH=1
if ! command -v gh >/dev/null 2>&1; then
  HAS_GH=0
  warn "未找到 GitHub CLI (gh)。将只推送分支，Pages 需要你在网页上手动开启。"
  warn "安装方式: winget install --id GitHub.cli"
else
  if ! gh auth status >/dev/null 2>&1; then
    die "gh 未登录。请先运行: gh auth login"
  fi
fi

# ---------------------------------------------------------------- build
say "构建生产版本"
npm run build

[ -f dist/index.html ] || die "构建失败: dist/index.html 不存在"

FILE_COUNT=$(find dist -type f | wc -l | tr -d ' ')
SIZE_MB=$(du -sm dist 2>/dev/null | cut -f1 || echo "?")
say "构建完成: ${FILE_COUNT} 个文件，约 ${SIZE_MB} MB"

# GitHub Pages runs Jekyll by default, which ignores files/dirs starting with "_".
# The bundler emits no such names today, but a single chunk named _something would silently
# 404 the whole app. .nojekyll turns Jekyll off entirely.
touch dist/.nojekyll

# ---------------------------------------------------------------- git init
if [ ! -d .git ]; then
  say "初始化 git 仓库"
  git init
  git branch -M main
else
  say "git 仓库已存在"
fi

# ---------------------------------------------------------------- push source
say "提交并推送源码到 main"

git add -A
if git diff --cached --quiet; then
  echo "没有源码变更，跳过提交"
else
  git commit -m "West Lake Explorer: deploy $(date +%Y-%m-%d\ %H:%M)"
fi

OWNER=""
if [ "$HAS_GH" -eq 1 ]; then
  OWNER=$(gh api user --jq .login)

  # Create the repo if this checkout has no remote yet.
  if ! git remote get-url origin >/dev/null 2>&1; then
    say "在 GitHub 上创建仓库 $OWNER/$REPO_NAME"
    gh repo create "$REPO_NAME" --public --source=. --remote=origin --push || {
      warn "自动创建失败，尝试直接推送（仓库可能已存在）"
      git remote add origin "https://github.com/$OWNER/$REPO_NAME.git"
      git push -u origin main
    }
  else
    git push -u origin main
  fi
else
  if ! git remote get-url origin >/dev/null 2>&1; then
    die "没有 gh 且未配置 origin。请先手动添加:
  git remote add origin https://github.com/<用户名>/$REPO_NAME.git
  git push -u origin main"
  fi
  git push -u origin main
fi

REMOTE_URL=$(git remote get-url origin)

# ---------------------------------------------------------------- push build
say "推送构建产物到 gh-pages 分支"

# Build the orphan branch in a temporary worktree so the main working tree is untouched.
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

cp -r dist/. "$TMP"/
cd "$TMP"
git init -q
git add -A
git commit -q -m "deploy: build of $(date +%Y-%m-%d\ %H:%M)"
git branch -M gh-pages
git remote add origin "$REMOTE_URL"
git push -f origin gh-pages

cd "$ROOT"

# ---------------------------------------------------------------- enable pages
if [ "$HAS_GH" -eq 1 ]; then
  say "开启 GitHub Pages"
  # A 409 means Pages is already on; either way the branch is what matters.
  gh api -X POST "repos/$OWNER/$REPO_NAME/pages" \
    -f "source[branch]=gh-pages" -f "source[path]=/" >/dev/null 2>&1 \
    && echo "Pages 已开启" \
    || echo "Pages 可能已开启（或需要网页手动确认）"

  URL="https://$OWNER.github.io/$REPO_NAME/"
else
  URL="https://<你的用户名>.github.io/$REPO_NAME/"
fi

cat <<EOF

────────────────────────────────────────────────────────
部署完成

  访问地址:  $URL
  仓库:      $REMOTE_URL

  首次生效需要 1-2 分钟（GitHub 要构建 Pages 站点）。
  如果打不开，去仓库 Settings → Pages 确认
  Source 是 "Deploy from a branch"，分支选 gh-pages / root。

  更新流程: 改完代码后重新运行本脚本即可。
────────────────────────────────────────────────────────
EOF
