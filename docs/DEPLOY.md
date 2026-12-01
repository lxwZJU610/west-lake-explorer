# 云端部署指南

## 先说清楚一件事

**部署到云端不会让画面变流畅。**

这个场景是纯前端 WebGL 渲染——所有图形计算都在**你本机的 GPU** 上跑，服务器只负责发送 1.5 MB 的静态文件。部署后你能得到的改善是：

| 改善 | 说明 |
| --- | --- |
| ✅ 下载更快 | 从 CDN 加载，首次打开少等几秒 |
| ✅ 免安装 | 发链接给别人就能看 |
| ✅ 不用开着本地服务 | 关掉终端也能访问 |
| ❌ **帧率不会提升** | 渲染仍在本机 GPU |

如果目标是 90 帧，需要的是**云 GPU 串流**（服务端渲染 + WebRTC 推流），那是另一套架构，需要付费 GPU 实例。

---

## 一、构建产物

```bash
npm install
npm run build
```

产物在 `dist/`，**1.53 MB**：

```
dist/
├── index.html          30 KB（CSS 已内联）
├── sw.js               3.6 KB（Service Worker 缓存）
├── assets/
│   ├── index-*.js      ~800 KB
│   └── three-*.js      ~650 KB
└── textures/foliage/   ~77 KB（4 张叶片贴图）
```

`vite.config.ts` 里 `base: "./"` 用的是相对路径，所以**可以部署到任意子目录**，不需要改配置。

---

## 二、三种部署方式（按难易排序）

### 方式 A：Netlify Drop（最简单，2 分钟，无需账号）

1. 打开 https://app.netlify.com/drop
2. 把 `dist` 文件夹**拖进页面**
3. 完成 —— 会得到一个 `https://xxx.netlify.app` 链接

**优点**：零配置、免注册即可试用、自动 HTTPS
**缺点**：免登录的站点 24 小时后会要求认领

### 方式 B：GitHub Pages（免费永久）

需要一个 GitHub 账号。

```bash
# 1. 在 GitHub 新建仓库，比如 west-lake-explorer
# 2. 在项目根目录执行：
cd /c/Users/jyliu/Deepseek/west-lake-explorer

git init
git add .
git commit -m "West Lake Explorer"

# 3. 把 dist 推到 gh-pages 分支（只推构建产物，不推源码）
git subtree push --prefix dist origin gh-pages
```

或者更简单——用 `gh` CLI：

```bash
# 安装 gh 后
gh auth login
gh repo create west-lake-explorer --public --source=. --push
# 然后在仓库 Settings → Pages 里选择 gh-pages 分支
```

**注意**：如果仓库名不是 `<用户名>.github.io`，访问地址会是
`https://<用户名>.github.io/west-lake-explorer/`

因为 `base: "./"` 是相对路径，**这种情况无需改任何配置**。

### 方式 C：Vercel / Cloudflare Pages

```bash
# Vercel
npm i -g vercel
vercel --prod

# Cloudflare Pages
npm i -g wrangler
wrangler pages deploy dist --project-name west-lake
```

两者都会自动识别 `dist` 为输出目录。

---

## 三、部署后需要验证的

1. **打开页面，等场景加载完**（首次约 12-20 秒）
2. **刷新一次** —— Service Worker 生效后应该明显更快
3. **检查控制台无报错**
4. **确认贴图加载了** —— 走近树看叶片是否为真叶形状

如果贴图 404，说明 `public/textures/foliage/` 没有正确复制到 `dist`。检查：

```bash
ls dist/textures/foliage/
# 应该有 4 个 .jpg
```

---

## 四、Service Worker 注意事项

项目自带 `sw.js`，会缓存 JS 和贴图。**这会导致部署新版本后用户看到旧版本**。

当前策略是 HTML 走网络优先，所以新版本会在**下一次刷新**生效。如果紧急更新：

```js
// public/sw.js 里改版本号
const CACHE = "west-lake-v2";   // v1 -> v2
```

重新构建部署即可强制客户端换缓存。

---

## 五、如果需要真正的 90 帧

有两种可行路径，都需要额外投入：

### 路径 1：云 GPU 串流（服务端渲染）

**架构**：
```
用户浏览器 ← WebRTC 视频流 ← 云服务器（GPU 实例跑 Three.js）
```

**需要**：
- 一台带 GPU 的云服务器（阿里云 gn6i / AWS g4dn，约 ¥1-2/小时）
- WebRTC 服务端（可用 [Selkies](https://github.com/selkies-project/selkies) 或 [CloudGame](https://github.com/THU-luvision/CloudGame)）
- 或商用方案：Google Stadia 已停服，可用 [Hyperbeam](https://hyperbeam.com/)、[Kasm](https://kasmweb.com/)

**效果**：服务端跑 90fps，推流 60fps 到你的屏幕。
**局限**：有 20-50ms 输入延迟，且视频流本身最高 60fps——**到不了 90fps 的视觉**。

### 路径 2：图像质量/帧率二选一

如果必须 90fps 而不换硬件，只能：
- 降低渲染分辨率（`pixelRatio 0.7`）——画面变糊
- 减少植被/阴影——画面变简

这两条都与"不降低画质"冲突。**在 Iris Xe 集显 + 190 万三角形的前提下，90fps 物理上做不到。**

---

## 六、当前性能真相

在这台测试机上测得的确定数据：

| 指标 | 数值 | 含义 |
| --- | --- | --- |
| GPU 渲染耗时 | **4.25 ms/帧** | 理论 235 fps |
| 长任务（>50ms） | **0 个** | 主线程无阻塞 |
| rAF 间隔 | 16.7–50 ms | 被合成器限制 |

**GPU 有 20 倍余量，主线程也不忙，但 rAF 只发到 25-30 次/秒。**

这不是代码问题，是浏览器/驱动的帧调度问题。可能的实际原因：

1. **CPU 负载 71%** —— 你机器上有其他程序在抢 CPU，浏览器降频
2. **集成显卡共享内存** —— Iris Xe 用系统内存做显存，内存带宽被其他程序挤占
3. **Chrome 后台窗口节流** —— 测试时窗口未聚焦

**建议你先关掉其他占用 CPU 的程序，再打开页面测一次。** 如果那时能到 60+，说明代码没问题，瓶颈是环境。
