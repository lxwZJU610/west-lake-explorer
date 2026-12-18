#!/usr/bin/env bash
# 构建包装：本会话的 PATH 里没有 npx/npm，直接用沙箱 node 运行本地依赖。
set -e
cd "$(dirname "$0")"
node node_modules/typescript/bin/tsc --noEmit
node tools/inline-critical-css.mjs
node node_modules/vite/bin/vite.js build
