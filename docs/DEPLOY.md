# 西湖漫游发布指南

唯一正式网址为 [GitHub Pages](https://lxwzju610.github.io/west-lake-explorer/)。源码分支是 `main`，发布配置见 [pages.yml](../.github/workflows/pages.yml)。

## 自动发布

1. 仓库 Settings → Pages → Build and deployment → Source 选择 GitHub Actions。保留项目路径 `/west-lake-explorer/`。
2. 每次更新 `main` 后，[Publish GitHub Pages](https://github.com/lxwZJU610/west-lake-explorer/actions/workflows/pages.yml) 在 Ubuntu 和 Node.js 22 上依次执行 `npm ci`、`npm test`、`npm run build`。
3. 三步通过后上传 `dist/`。独立的发布任务通过 `github-pages` 环境和 GitHub 短期令牌上线。构建任务仅读取仓库，发布任务仅获得 Pages 写入和身份令牌权限。
4. 检查失败时，先查看失败步骤的日志。修正代码并更新 `main` 会触发新一轮发布。保留旧发布分支仅供追溯，不再向其推送。

## 手动重发

在 Actions 中选择上述工作流，点击 Run workflow 并选 `main`。也可以在已登录 GitHub CLI 的环境运行 `npm run deploy`。两者都会重新检查远端 `main`。本地未提交的文件不会发布。需要恢复旧版本时，通过常规回退提交更新 `main`，等同一套检查通过。

## 版本和资源核验

- 打开正式网址，点击左上角短 SHA，将完整提交与 Actions 运行记录中的提交比对。本地构建默认显示“本地”。
- Vite 使用相对基址 `./`。确保模型、纹理和数据从项目子路径获取。打开[杭州城市数据](https://lxwzju610.github.io/west-lake-explorer/models/hangzhou.json) 应返回 JSON。选择“湖滨天际线”检查场景。
- 在浏览器 Application 中检查 service worker 的作用域为 `/west-lake-explorer/`。发布时 HTML 和 worker 写入同一个 SHA，文档优先联网，资源缓存按作用域及版本隔离。首次切换版本后可刷新复核。
- 本地复现依次运行 `npm ci`、`npm test`、`npm run build`、`npm run preview`。无需提交 `dist/`。
