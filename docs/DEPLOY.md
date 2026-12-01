# 部署与更新指南

> 最后更新：2025-12-01

---

## 线上地址（两个都能用）

| 平台 | 地址 | 更新方式 |
| --- | --- | --- |
| **Netlify**（主站，推荐）| https://west-lake-explorer.netlify.app | `git push` 自动构建 |
| **GitHub Pages**（备用）| https://lxwzju610.github.io/west-lake-explorer/ | `npm run deploy` |

两个站点都验证过：桌面、iPhone 竖屏、iPhone 横屏均正常，控制台零错误。

---

## 日常更新流程（最重要）

### 方式 A：Netlify 自动构建（推荐）

```bash
cd C:\Users\jyliu\Deepseek\west-lake-explorer

git add -A
git commit -m "改了什么"
git push
```

**完成。** Netlify 检测到 `main` 分支更新后会自动：

1. 拉取代码
2. `npm install`
3. `npm run build`（含 TypeScript 类型检查）
4. 部署 `dist/`

通常 1-2 分钟上线。**本地不需要构建。**

### 方式 B：一条命令同时更新两个站

```bash
npm run deploy
```

这个脚本会：构建 → 推源码到 `main` → 推产物到 `gh-pages`。

**GitHub Pages 不会自动构建**（它只托管静态文件），所以必须本地构建后推送。方式 A 没有这个问题。

### 方式 C：加提交信息

```bash
npm run deploy -- "改进了水面折射"
```

---

## 首次配置记录（已完成，仅供查阅）

### 1. GitHub 仓库

- 地址：https://github.com/lxwZJU610/west-lake-explorer
- 公开仓库，默认分支 `main`

### 2. 凭据

Windows 凭据管理器已保存 GitHub 凭据，`git push` 无需再输入 token。

验证方式：

```bash
git config credential.helper
# 应输出 manager
```

### 3. Netlify

- 通过 **Import from Git** 连接 GitHub 仓库
- 构建配置自动读取 `netlify.toml`：
  - Build command: `npm run build`
  - Publish directory: `dist`
  - Node: 22
- **权限必须设为 Public**，否则外部访问返回 401

### 4. GitHub Pages

- 源码在 `main`，构建产物在独立分支 `gh-pages`
- `dist` 不进 git（在 `.gitignore` 里），避免仓库膨胀
- 需要 `.nojekyll` 文件，否则 Jekyll 会忽略某些文件

---

## 常见问题

### 页面白屏

| 原因 | 排查 |
| --- | --- |
| 部署了源码而非构建产物 | 检查线上 `index.html` 是否引用 `/src/main.ts`（错误）还是 `./assets/*.js`（正确）|
| 资源 404 | 检查 `assets/` 和 `textures/` 目录是否完整上传 |
| 权限 private | Netlify 站点设置里改成 Public |

### 部署后还是旧版本

1. **强制刷新**：`Ctrl + Shift + R`
2. Service Worker 缓存：修改 `public/sw.js` 里的 `CACHE` 版本号（`west-lake-v1` → `v2`），重新部署
3. Netlify：在 Deploys 页面点 **Trigger deploy → Clear cache and deploy site**

### Netlify 构建失败

去 **Deploys** 页面点那次失败的部署，看日志。最常见是 TypeScript 类型错误 —— 本地先跑：

```bash
npm run typecheck
```

通过再推送。

### GitHub Pages 不更新

GitHub Pages 不会自动构建，需要本地构建后推送：

```bash
npm run deploy
```

或者干脆用 Netlify 地址（自动）。

### 手机端很卡

页面会根据设备自动降档。如果仍然卡，网址后加参数：

```
?quality=low      最低画质
?quality=medium   中等画质
?quality=high     高画质
```

### 手机横屏面板不折叠

已修复（用 `(pointer: coarse)` 判定而非宽度）。如果还有问题，确认部署的是最新版本。

---

## 构建配置说明

### `netlify.toml`

```toml
[build]
  command = "npm run build"
  publish = "dist"
```

`npm run build` 包含三道关卡：

1. `tsc --noEmit` —— 类型错误直接失败，不发布坏包
2. `node tools/inline-critical-css.mjs` —— 内联首屏 CSS
3. `vite build` —— 打包

### 缓存策略

| 路径 | 策略 | 原因 |
| --- | --- | --- |
| `/assets/*` | `immutable, max-age=1年` | 文件名带 hash，内容变则名变 |
| `/index.html` | `no-cache` | 必须重新验证才能拿到新版本 |
| `/sw.js` | `no-cache` | 否则客户端卡在旧 Service Worker |

---

## 验证清单

部署后应该检查：

- [ ] 首页返回 200（`curl -I https://west-lake-explorer.netlify.app`）
- [ ] `assets/` 下的 JS 能加载
- [ ] `textures/foliage/` 下 4 张图能加载
- [ ] 手机能打开
- [ ] 控制台无报错
- [ ] 走近树能看到叶片贴图（不是纯色块）

---

## 性能数据

| 场景 | 三角形 | Draw calls | 加载时间 |
| --- | --- | --- | --- |
| 桌面 1440×900 | 376 万 | 240 | 21--36 秒 |
| iPhone 竖屏 393×852 | 373 万 | 204 | 23--32 秒 |
| iPhone 横屏 852×393 | 180 万 | 101 | 20 秒 |

首次加载慢是正常现象 —— 场景在运行时构建地形、植被和 FFT 水面。二次加载会明显更快（Service Worker 缓存）。

---

## 仓库结构

```
west-lake-explorer/
├── src/                    # TypeScript 源码
│   ├── water/              # FFT 水面、平面反射
│   ├── terrain/            # 地形、湖床
│   ├── vegetation/         # 植被实例化
│   ├── landmarks/          # 雷峰塔、断桥等
│   ├── controls/           # 相机、交互
│   ├── ui/                 # 界面
│   └── materials/          # 材质库
├── public/                 # 静态资源（纹理等）
├── tools/                  # 构建与验证脚本
│   ├── deploy.sh           # 一键部署
│   └── cdp-*.mjs           # 浏览器自动化验证
├── docs/                   # 文档
├── netlify.toml            # Netlify 构建配置
└── package.json
```

`dist/`（构建产物）和 `artifacts/`（验证截图）都在 `.gitignore` 里，不进仓库。
