# GitHub Pages 部署

本项目是纯静态站点，`dist/` 可直接托管。`vite.config.ts` 里 `base: "./"` 用的是相对路径，所以**部署到子目录也不需要改任何配置**。

---

## 前置条件

1. 安装 [Git](https://git-scm.com/)（已确认本机有 `git 2.20.1`）
2. 安装 [GitHub CLI](https://cli.github.com/)，或在网页上操作
3. 一个 GitHub 账号

---

## 方式 A：用 GitHub CLI（推荐，最简单）

### 1. 安装 gh

任选一种：

```powershell
# winget
winget install --id GitHub.cli

# 或 scoop
scoop install gh

# 或下载安装包
# https://github.com/cli/cli/releases/latest
```

安装后**重开终端**，验证：

```bash
gh --version
```

### 2. 登录

```bash
gh auth login
```

按提示选：`GitHub.com` → `HTTPS` → `Login with a web browser`，然后在浏览器里输入它给的 8 位码。

### 3. 一键部署

在项目根目录执行：

```bash
cd /c/Users/jyliu/Deepseek/west-lake-explorer
bash tools/deploy-gh-pages.sh
```

脚本会做这些事：

1. `npm run build` 重新构建
2. `git init`（如果还没有仓库）
3. 创建 `.nojekyll`（防止 GitHub 忽略下划线开头的文件）
4. 建 `gh-pages` 分支，只包含 `dist/` 的内容
5. 推送源码到 `main`、构建产物到 `gh-pages`
6. 调用 `gh api` 自动开启 Pages

完成后脚本会打印访问地址。

---

## 方式 B：不用 gh CLI，纯 git 命令

### 1. 在 GitHub 网页新建仓库

打开 https://github.com/new

- Repository name: `west-lake-explorer`
- 选 **Public**（Private 仓库的 Pages 需要付费）
- **不要**勾选 "Add a README"（否则会冲突）

### 2. 推送源码

```bash
cd /c/Users/jyliu/Deepseek/west-lake-explorer

git init
git add .
git commit -m "West Lake Explorer"
git branch -M main
git remote add origin https://github.com/<你的用户名>/west-lake-explorer.git
git push -u origin main
```

### 3. 推送构建产物到 gh-pages

```bash
npm run build

# 只用 dist 的内容建一个孤立分支
cd dist
git init
git add .
git commit -m "deploy"
git branch -M gh-pages
git remote add origin https://github.com/<你的用户名>/west-lake-explorer.git
git push -f origin gh-pages
cd ..
```

### 4. 开启 Pages

仓库 → **Settings** → 左侧 **Pages**：

- Source: **Deploy from a branch**
- Branch: **gh-pages** / **/ (root)**
- 点 **Save**

等 1-2 分钟，地址是：

```
https://<你的用户名>.github.io/west-lake-explorer/
```

---

## 方式 C：Netlify Drop（最快，2 分钟，免注册）

如果只是想立刻拿到一个链接给别人看：

1. 打开 https://app.netlify.com/drop
2. 把 `dist` 文件夹整个拖进去
3. 得到 `https://xxx.netlify.app`

**免登录的站点 24 小时后会要求认领**，认领后永久保留。

---

## 部署后需要检查的

1. **手机打开链接** —— 确认加载成功
2. **刷新一次** —— Service Worker 生效后应明显更快
3. **检查控制台无报错**
4. **走近树看叶片** —— 确认贴图加载了（如果 404，说明 `dist/textures/` 没传上去）

---

## 常见问题

### 页面白屏 / 资源 404

检查 `dist/assets/` 和 `dist/textures/` 是否都传上去了。`dist` 应该正好 10 个文件。

### 改了代码但 Pages 还是旧版

`sw.js` 会缓存。修改 `public/sw.js` 里的 `CACHE = "west-lake-v1"` 改成 `v2`，重新构建部署，强制客户端换缓存。

### 手机能打开但很卡

页面会自动检测移动端并降到 low/medium 档。如果仍然卡，在网址后加 `?quality=low`。

### Private 仓库 Pages 不可用

GitHub Pages 对 Private 仓库需要 Pro 账号。用 Public 仓库，或改用 Netlify/Vercel。

---

## 部署前已验证的事项

以下都在本机用**子目录路径**（`/west-lake-explorer/`）实测过，与 GitHub Pages 项目站点
的 URL 形态完全一致：

| 检查 | 结果 |
| --- | --- |
| 所有资源相对路径 `./assets/` | ✅ 无绝对路径，子目录不 404 |
| 纹理 `./textures/foliage/*.jpg` | ✅ 200 |
| Service Worker `./sw.js` | ✅ 200 |
| 浏览器完整加载 | ✅ 成功，524 万三角形渲染 |
| 控制台失败请求 | ✅ 0 个（已补 favicon）|
| FFT 水面 | ✅ 生效 |

## 性能数据（供参考）

| 项 | 数值 |
| --- | --- |
| 部署体积 | 1.57 MB（11 个文件）|
| 首次加载 | 约 20 秒（构建地形/植被）|
| 二次加载 | 明显更快（Service Worker 缓存）|
| 桌面实测 | 1280×800，524 万三角形 |
| 移动端实测 | iPhone 14 Pro 视口（393×852）40 FPS，自动降「中」画质 |

## 移动端适配

已针对手机做过调整：

- **左右面板改为可折叠抽屉**，手机默认折叠 —— 原来展开时占了屏幕 90%
- **天气面板变成底部可展开条**，最高占 55vh
- **触点加大**（`.env-chip` padding 9px）
- **触摸手势**：单指拖拽旋转、双指缩放，`touch-action: none` 已设置
- **自动降档**：`(pointer: coarse)` + 小屏 → low 档

实测 iPhone 14 Pro 视口：场景占满屏幕、40 FPS、触摸生效。
