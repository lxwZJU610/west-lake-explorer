# 西湖漫游 · West Lake Explorer

基于 **Three.js** 的杭州西湖真实感三维数字景观。场景中的湖泊轮廓、堤岸走向、
岛屿位置与主要景点坐标均来自 **OpenStreetMap 实测地理数据**，而非手工摆放。

> **一句话说明**：这是一个可运行、可交互、可继续扩展的 Web 3D 项目，
> 不是效果图，也不是代码片段。所有地理布局坐标可追溯。

![西湖漫游场景截图](docs/images/hero.jpg)

### ▶ [西湖漫游 · GitHub Pages](https://lxwzju610.github.io/west-lake-explorer/)

无需安装，浏览器打开即可漫游。建议使用支持 WebGL 2 的现代浏览器；
集成显卡或手机上可先在右下角切换到低画质。

| 亮点 | 说明 |
| --- | --- |
| 真实地理数据 | 湖岸线、苏堤 / 白堤、岛屿与景点坐标来自 OpenStreetMap，地形来自真实 DEM，1 场景单位 = 1 米 |
| 完整三维场景 | 雷峰塔、保俶塔、断桥、苏堤六桥、三潭印月、亭台与约 2.7 万株实例化植被 |
| 时间与天气 | 清晨到深夜的连续时段，晴、雨、雾、雪、雷暴、雨后初晴等天气，含积雪与夜景灯光 |
| 水面模拟 | FFT 波浪、菲涅尔反射、平面倒影与焦散，参数随天气变化 |
| 可验证 | 地理数据、DEM、地形关系与编码检查共 105 项自动化断言，`npm test` 一键运行 |

---

## 目录

- [项目简介](#项目简介)
- [已实现的功能](#已实现的功能)
- [使用技术](#使用技术)
- [环境要求](#环境要求)
- [安装与启动](#安装与启动)
- [操作说明](#操作说明)
- [目录结构](#目录结构)
- [地理数据与还原精度](#地理数据与还原精度)
- [模型导入与导出](#模型导入与导出)
- [性能特性](#性能特性)
- [当前限制](#当前限制)
- [后续扩展建议](#后续扩展建议)
- [许可与署名](#许可与署名)

---

## 项目简介

西湖漫游把杭州西湖及其周边景观重建为可在浏览器中实时漫游的三维场景。项目重点解决
三件事：

1. **地理布局有真实依据** —— 湖泊岸线、苏堤 / 白堤走向、雷峰塔与断桥等坐标都由真实
   经纬度投影而来（详见 [`docs/GEODATA.md`](docs/GEODATA.md)）。
2. **标志性建筑有可辨识的结构** —— 雷峰塔为八角五层楼阁式塔（含飞檐、平座、塔刹），
   断桥为单孔石拱桥，三潭印月石塔为带五个圆孔的石灯造型，而非几何体占位。
3. **真正能跑起来** —— 提供完整源码、依赖配置、启动与构建方式，并有自动化测试脚本
   验证地理数据、类型、构建产物与 GLB 导出。

场景支持清晨、日出、上午、正午、下午、黄昏、日落、蓝调与深夜等时段，
以及晴、雨、雾、雪、雷暴等天气，时间与天气可组合切换。

---

> 验收与迭代记录：**[阶段一](docs/STAGE1-ACCEPTANCE.md)** · **[阶段二](docs/STAGE2-ACCEPTANCE.md)** ·
> **[阶段三](docs/STAGE3-ACCEPTANCE.md)** · **[阶段四](docs/STAGE4-ACCEPTANCE.md)** ·
> **[阶段五](docs/STAGE5-ACCEPTANCE.md)** · **[全量缺陷审计](docs/AUDIT.md)** ·
> **[历史遗留问题清理](docs/LEGACY-ISSUES.md)**。后续阶段报告见 `docs/STAGE*.md`。

## 已实现的功能

### 场景内容

| 类别 | 内容 |
| --- | --- |
| 水体 | 真实湖岸轮廓的水面：FFT 波浪模拟、菲涅尔反射、平面倒影、焦散与碎金高光，波浪参数随天气变化 |
| 地形 | 真实 DEM 地形 + 按坡度/高程混色（草/裸土/岩石）、岸坡带、真实岛屿、环湖山体 |
| 堤岸 | 苏堤（宽 30 m）、白堤（宽 22 m）、孤山路（宽 14 m）按 OSM 派生的连续中心线挤出（桥位不再断开） |
| 建筑 | 雷峰塔、保俶塔、断桥、苏堤六桥、锦带桥、西泠桥（共 9 座桥）、三潭印月石塔（3 座）、湖心亭、平湖秋月 / 曲院风荷 / 花港观鱼 亭台 |
| 植被 | 柳树、桃树、松树、阔叶乔木、灌木、芦苇、荷叶、荷花、草丛（全部实例化渲染） |

### 交互功能

- ✅ 鼠标旋转 / 缩放 / 平移（轨道相机）
- ✅ 恢复默认视角
- ✅ 全景鸟瞰、北望湖山、湖面视角、苏堤长堤、白堤烟柳、雷峰夕照 六个预设视角
- ✅ 人眼漫游 / 观景点 / 全景三种相机模式，人眼模式可用 `WASD` 行走
- ✅ 地理校验图层（湖岸线 / 堤线 / 景点锚点 / 500 m 网格），默认关闭，`Shift+M` 循环
- ✅ 连续时段（清晨至深夜）与十种天气状态，含降水、积雪与夜景灯光
- ✅ 点击景点选中（射线拾取 + 屏幕距离回退）
- ✅ 景点名称与中文介绍面板
- ✅ 景点列表，点击快速定位并平滑飞往
- ✅ 浮动景点标签显示 / 隐藏
- ✅ 全屏模式
- ✅ 关键景点独立导出为 GLB
- ✅ 加载进度、错误提示、键盘快捷键帮助

### 键盘快捷键

| 按键 | 功能 |
| --- | --- |
| `W` `A` `S` `D` | 人眼漫游模式下行走 |
| `R` | 恢复默认视角 |
| `L` | 显示 / 隐藏景点标签 |
| `N` | 切换日间 / 暮色 |
| `F` | 全屏 |
| `H` 或 `?` | 帮助面板 |
| `Shift+M` | 循环显示地理校验图层（湖岸线 / 堤线 / 锚点 / 网格） |
| `Esc` | 关闭最上层面板 / 取消选中 |

---

## 使用技术

| 技术 | 版本 | 用途 |
| --- | --- | --- |
| [Three.js](https://threejs.org/) | 0.186.1 | 实时 3D 渲染 |
| TypeScript | 7.0.2 | 严格模式类型安全 |
| Vite | 8.3.4 | 开发服务器与生产构建 |
| OrbitControls | three/examples | 轨道相机 |
| GLTFExporter | three/examples | GLB 导出 |

**不依赖任何外部 CDN、字体或在线贴图**：材质细节主要由程序化 Canvas 纹理在运行时生成，
少量叶片贴图随仓库一同打包，因此构建产物可离线运行。

---

## 环境要求

- **Node.js ≥ 20**（开发使用 v24.16.0 验证）—— 运行、构建、全部 `node tools/*.mjs` 校验脚本
- **npm ≥ 10**（或 pnpm / yarn）
- 支持 **WebGL 2** 的现代浏览器（Chrome / Edge / Firefox / Safari 15+）
- **Python 3 + Pillow**（**仅** `tools/build-*.py` 三个图片拼接脚本需要，用于生成验收对照表）：

  ```bash
  python -m pip install pillow
  ```

  > 不装 Pillow 也能跑通全部功能、构建与 `npm test`；只有生成
  > `artifacts/stage{1,2,4}/*.png` 对照表时需要它。缺少时会打印明确的安装提示
  > 而不是抛出堆栈。

---

## 安装与启动

```bash
# 1. 进入项目目录
cd west-lake-explorer

# 2. 安装依赖
npm ci

# 3. 启动开发服务器（默认 http://127.0.0.1:5180）
npm run dev
```

浏览器打开终端提示的地址即可。

> **若 `npm ci` 报缓存权限错误**（某些受限环境），可把缓存指向项目内目录：
> ```bash
> npm ci --cache ./.npm-cache
> ```

### 生产构建

```bash
npm run build          # 类型检查 + 构建到 dist/
npm run preview        # 本地预览构建产物
```

唯一正式站点为 [GitHub Pages](https://lxwzju610.github.io/west-lake-explorer/)。更新 `main` 后，GitHub Actions 依次执行 `npm ci`、`npm test`、`npm run build`，全部成功后发布 `dist/`。左上角短 SHA 可点击查看本次部署的完整提交。详见[部署与验证](docs/DEPLOY.md)。

### 其他命令

```bash
npm run typecheck      # 仅类型检查
npm run geo:build      # 重新生成 src/data/geodata.generated.ts
npm run geo:causeways  # 从 OSM way 派生苏堤/白堤/孤山路连续中心线
npm run stage1         # 阶段一验收材料：参考几何 -> 截图 -> 与真实地图比对
```

### 测试与校验脚本

```bash
npm test                         # 类型检查 + 地理数据 + 地形 + 编码（推荐）

node tools/verify-geodata.mjs    # 地理数据断言（74 项，含堤线派生与源码回归断言）
node tools/verify-dem.mjs        # DEM 高程断言（18 项）
node tools/verify-terrain.mjs    # 地形/山体与景点高程关系（13 项）
node tools/check-encoding.mjs    # 源文件编码检查
node tools/derive-causeways.mjs  # 重新派生堤线中心线（会改写 src/data/causeways.generated.ts）
node tools/verify-placement.mjs  # 植被不入水 + 10 个真实点位的湖陆分类
node tools/cdp-verify-scale.mjs  # 运行时几何尺度核验（塔高/桥宽/堤宽，24 项）
node tools/diag-lake.mjs         # 水域/岛屿面积占比
node tools/diag-hills.mjs        # 山体与景点高程对照表
node tools/verify-glb.mjs <目录>  # 校验导出的 GLB 文件结构
node tools/serve-dist.mjs 4173   # 本地静态预览（不依赖 vite）
```

浏览器端自动化测试（需先启动 `serve-dist.mjs` 与一个开启 CDP 的 Chrome）：

```bash
node tools/cdp-verify.mjs      http://127.0.0.1:9333 http://127.0.0.1:4173/ out/
node tools/cdp-visual.mjs      http://127.0.0.1:9333 http://127.0.0.1:4173/ out/
node tools/cdp-closeup.mjs     http://127.0.0.1:9333 http://127.0.0.1:4173/ out/
node tools/cdp-pass-stats.mjs  http://127.0.0.1:9333 http://127.0.0.1:4173/
node tools/cdp-export-test.mjs http://127.0.0.1:9333 http://127.0.0.1:4173/ out/
node tools/cdp-stage1-acceptance.mjs   # 阶段一验收截图 + 12 项运行时断言
node tools/cdp-stage2-shots.mjs        # 阶段二 14 个固定机位的验收截图
node tools/cdp-stage3-shots.mjs        # 阶段三：15 项断言 + 地标近/中景截图
node tools/cdp-verify-export.mjs       # GLB 导出：7 个地标逐个校验 glTF 结构
node tools/cdp-stage4-shots.mjs        # 阶段四：同机位前后对比 + 16 项断言
python tools/build-stage2-compare.py <before> <after> <out>   # 生成前后对照表
node tools/cdp-probe.mjs               # 屏幕坐标拾取诊断（点一下就知道那个物体是什么）
```

阶段一验收成果与结论见 **[docs/STAGE1-ACCEPTANCE.md](docs/STAGE1-ACCEPTANCE.md)**。

启动带调试端口的 Chrome：

```bash
chrome --headless=new --no-sandbox --disable-gpu \
       --remote-debugging-port=9333 --user-data-dir=./.chrome-profile about:blank
```

---

## 操作说明

| 操作 | 方式 |
| --- | --- |
| 旋转视角 | 按住鼠标左键拖动 |
| 平移视角 | 按住鼠标右键拖动（或 Shift + 左键） |
| 缩放 | 鼠标滚轮 |
| 选中景点 | 单击景点或其标签 |
| 取消选中 | 单击空白处或按 `Esc` |
| 快速定位 | 左侧景点列表点击 |
| 切换氛围 | 右上角「日间 / 暮色」 |
| 导出模型 | 右上角「导出」 |

移动端：单指拖动旋转，双指捏合缩放；景点列表通过左上角按钮折叠。

---

## 目录结构

```
west-lake-explorer/
├── index.html                      # HTML 外壳（UI 骨架与 DOM id 契约）
├── package.json
├── tsconfig.json
├── vite.config.ts
│
├── data/                           # 原始抓取的 OSM 数据（未处理的源数据）
│   ├── xihu_2308774.json           #   西湖水域多边形（relation/2308774）
│   ├── causeways.json              #   堤岸与桥梁中心线
│   ├── landmarks.json              #   景点锚点坐标
│   └── overpass.cjs                #   Overpass API 抓取工具
│
├── docs/
│   ├── GEODATA.md                  # ★ 地理数据来源、许可、坐标转换与精度声明
│   ├── STAGE1-ACCEPTANCE.md        # ★ 阶段一验收报告（校验数据 + 已知缺陷）
│   ├── STAGE2-ACCEPTANCE.md        # ★ 阶段二验收报告（材质/植被/堤岸前后对比）
│   ├── STAGE3-ACCEPTANCE.md        # ★ 阶段三验收报告（地标精细化 + 标签锚点）
│   ├── STAGE4-ACCEPTANCE.md        # ★ 阶段四验收报告（光照/相机/UI/前后对比）
│   ├── LEGACY-ISSUES.md            # ★ 阶段一/二/三 全部 18 条遗留问题清理记录
│   ├── AUDIT.md                    # ★ 阶段一→四 独立全量缺陷审计
│   └── STAGE5-ACCEPTANCE.md        # ★ 阶段五 性能/功能/视觉回归与交付
│
├── tools/                          # 构建与验证脚本（不参与打包）
│   ├── build-geodata.mjs           #   OSM JSON → TypeScript 模块
│   ├── derive-causeways.mjs        #   OSM 堤岸 way → 连续中心线（派生数据）
│   ├── stage1-acceptance-data.mjs  #   导出验收用参考几何 + 地图范围
│   ├── build-map-comparison.py     #   模型俯视图 vs. OSM 底图比对（需要 Pillow）
│   ├── verify-geodata.mjs          #   地理数据断言测试
│   ├── verify-glb.mjs              #   GLB 容器结构校验
│   ├── check-encoding.mjs          #   编码检查
│   ├── diag-lake.mjs               #   水域/岛屿面积统计
│   ├── serve-dist.mjs              #   静态预览服务器
│   └── cdp-*.mjs                   #   基于 Chrome DevTools 协议的浏览器测试
│
└── src/
    ├── main.ts                     # ★ 应用入口：装配所有子系统
    │
    ├── core/
    │   ├── types.ts                #   共享类型
    │   └── geo.ts                  #   WGS84 ⇄ 局部米制坐标转换
    │
    ├── data/
    │   ├── geodata.generated.ts    # ★ 自动生成的真实地理数据（勿手改）
    │   ├── causeways.generated.ts  # ★ 自动派生的堤线中心线（勿手改）
    │   └── causeways.ts            #   带类型的只读包装
    │
    ├── config/
    │   └── pois.ts                 # ★ 景点配置：名称/介绍/坐标/相机机位
    │
    ├── scene/
    │   ├── SceneManager.ts         # 渲染器、场景图、渲染循环、统计
    │   └── DebugOverlay.ts         # 可切换地理校验图层（湖岸线/堤线/锚点/网格）
    ├── controls/
    │   └── CameraRig.ts            # 轨道相机 + 平滑飞行
    ├── terrain/
    │   └── Terrain.ts              # 地形、湖岸、岛屿、山体、堤岸
    ├── water/
    │   └── Water.ts                # 水面几何与着色器
    ├── lighting/
    │   ├── Lighting.ts             # 光照、天空、雾、日夜预设
    │   └── SkyEnvironment.ts       # 天空环境贴图（PMREM）
    ├── materials/
    │   └── MaterialLibrary.ts      # 共享材质与程序化纹理
    ├── buildings/
    │   ├── Buildings.ts            # 建筑总入口
    │   ├── arch.ts                 # 中式建筑构件库（飞檐、斗拱、台基）
    │   ├── LeifengPagoda.ts        # 雷峰塔
    │   ├── BaochuPagoda.ts         # 保俶塔
    │   ├── Bridges.ts              # 断桥与苏堤六桥
    │   ├── ThreePools.ts           # 三潭印月石塔
    │   └── Pavilions.ts            # 湖心亭与亭台
    ├── vegetation/
    │   ├── Vegetation.ts           # 植被总入口与 LOD
    │   ├── species.ts              # 各树种程序化几何
    │   ├── placement.ts            # 确定性放置规则
    │   ├── instancing.ts           # 实例化与风摆动
    │   └── geoBuilder.ts           # 三角形累加器
    ├── interaction/
    │   └── PoiPicker.ts            # 景点拾取
    ├── ui/
    │   ├── UIController.ts         # 面板、列表、按钮、快捷键
    │   ├── labels.ts               # 浮动景点标签
    │   └── Hud.ts                  # 提示与弹窗辅助
    ├── export/
    │   └── gltfExport.ts           # GLB 导出
    └── styles/                     # CSS（设计令牌 / 布局 / 面板 / 标签）
```

---

## 地理数据与还原精度

**完整说明见 [`docs/GEODATA.md`](docs/GEODATA.md)**，此处为摘要。

### 数据来源

[杭州城市背景与数据说明](docs/CITY.md) 记录了湖滨建筑、道路、地标高度和估算范围。选择「湖滨天际线」可从湖上向东看。

全部地理数据来自 **OpenStreetMap**（经 Overpass API 获取），许可为 **ODbL 1.0**。

| 要素 | OSM 标识 |
| --- | --- |
| 西湖水域与岛屿 | `relation/2308774` |
| 苏堤 / 白堤 / 孤山路 | `way` 若干（见 GEODATA.md 表格） |
| 断桥 / 锦带桥 / 西泠桥 / 苏堤六桥 | `way/28538289, 1466925249, 30072125...` |
| 雷峰塔建筑基座 | `way/229726934` |
| 小瀛洲岛 | `relation/5740510` |
| 主要景点锚点 | `node` 若干 |

### 坐标转换

**不把经纬度直接当三维坐标。** 使用局部等距投影，以西湖水域中心为原点：

```
原点: lat = 30.246, lon = 120.1384

x（东）= (lon - lon₀) × 111412.84 × cos(lat₀)
z（南）= -(lat - lat₀) × 111132.92
y      = 海拔（米），湖面为 0
```

在西湖尺度（约 6.5 km）内该近似误差 < 0.1%，因此 **1 场景单位 = 1 米**。

### 有可靠数据依据的部分

- 湖泊平面轮廓与岸线走向
- 苏堤 / 白堤 / 孤山路的走向、位置与长度（由 OSM way **派生连续中心线**，非手写坐标）
- 断桥、锦带桥、西泠桥、苏堤六桥的位置
- 雷峰塔、小瀛洲、湖心亭、三潭印月、孤山等位置（经纬度精度）
- 各主要景点的相对方位与距离比例
- **地形高程**：AWS Open Data Terrain Tiles（SRTM/GMTED）真实 DEM，56 m 栅格，
  湖面基准 10.63 m 海拔，采样区最高 269 m

### 近似建模的部分（**非测绘精度**）

- **高程**：已接入真实 DEM（56 m 栅格、双线性插值、边界钳制），
  山体轮廓精度约数十米量级，**不是测绘级 DEM**；湖底水深为程序化近似。
  北高峰（约 314 m）位于采样区以北，故不在场景内。
- **建筑细部**：雷峰塔（5 层、约 71.7 m）等依据公开资料的**形制与尺寸参考**重建，
  非实测尺寸。
- **植被**：按真实景观特征（苏堤桃柳、孤山松林）**规则化布置**，非逐株实测。

> ⚠️ **明确声明**：本项目**不是**测绘级 GIS 成果，不可用于工程测量、规划报批或导航。
> 它面向可视化、教学与文旅展示。

### 数据校验

`tools/verify-geodata.mjs` 对生成数据做 **74 项**断言，包括：

- 湖泊东西/南北跨度、水域面积合理性
- 岛屿为「洞」而非湖岸（孤山 ~20 ha、小瀛洲 ~7.7 ha）
- **小瀛洲岛环与独立 OSM 锚点误差 < 150 m**（实际约 50 m）
- 苏堤长约 2.8 km、白堤约 1 km
- 苏堤呈南北走向且位于湖西、白堤在湖北、雷峰塔在东南岸、断桥在东北
- 景点间距离区间、坐标无 NaN、环闭合
- **堤线派生一致性**：拼接中心线包含全部 OSM 顶点、弧长中点落在中心线上、
  苏堤恰好 6 个桥缺口 / 白堤 2 个、缺口长度 = 桥梁 way 首尾距离
- **源码回归断言**：苏堤/白堤景点必须取派生锚点，不得出现手写坐标字面量

`tools/verify-dem.mjs` 校验 **18 项** DEM 高程合理性（开阔水面一致、已知山峰高程、
无异常断层、高程分布）；`tools/verify-terrain.mjs` 额外校验 **13 项**山体与景点高程关系：

- 雷峰塔所在夕照山、保俶塔所在宝石山、南屏晚钟所在南屏山，必须位于**高地**
- 孤山、湖心亭、小瀛洲、柳浪闻莺等临水景点**不得被山体吞没**
- 无山体位于湖心开阔水域

> 该测试捕获到一个真实错误：山体最初被放得离湖岸约 2 km 过远，
> 导致**雷峰塔立在了平地上**而非夕照山上。现已修正，雷峰塔高程约 27 m。

当前结果（`npm test`）：地理数据 **74/74**、DEM **18/18**、地形关系 **13/13** 全部通过。

---

## 模型导入与导出

### 导出（已在浏览器中实测）

界面右上角 **「导出」** 可导出以下 7 个独立模型分组：

| id | 名称 |
| --- | --- |
| `leifeng` | 雷峰塔 |
| `baochuta` | 保俶塔 |
| `duanqiao` | 断桥 |
| `sudi-bridges` | 苏堤六桥 |
| `santan` | 三潭印月石塔 |
| `huxinting` | 湖心亭 |
| `pavilions` | 亭台 |

- 格式：**GLB**（二进制 glTF 2.0），由 `GLTFExporter` 生成
- 单个导出文件名形如 `west-lake-leifeng.glb`
- 「导出全部」生成完整场景 GLB
- 辅助对象（拾取代理等）标记为 `userData.excludeFromExport`，不会进入导出结果

**实测校验结果**（`tools/verify-glb.mjs`）：

| 文件 | 大小 | 三角形 | 材质槽 |
| --- | --- | --- | --- |
| `west-lake-leifeng.glb` | 1.86 MB | 18,848 | 10 |
| `west-lake-baochuta.glb` | 539 KB | 5,030 | 6 |
| `west-lake-santan.glb` | 687 KB | 6,366 | 5 |
| `west-lake-huxinting.glb` | 238 KB | 2,006 | 7 |
| `west-lake-sudi-bridges.glb` | 178 KB | 1,904 | 2 |

全部通过校验：magic 正确、JSON/BIN 双 chunk、长度字段与实际文件一致、材质槽带名称
（如 `dressedStone`、`roofTile`、`lacquer`、`bronze`）。

### 在 Blender 中编辑

GLB 可直接导入 Blender：

```
Blender → File → Import → glTF 2.0 (.glb/.gltf)
```

导入后每个景点是一个父级空物体，下挂各构件网格，材质名保留，便于替换或细化。

**关于 Blender 原生工程文件（.blend）**：本项目**不提供** `.blend` 文件。生成 `.blend`
需要 Blender 运行时或其 Python API，当前环境不具备，因此无法真实产出——不伪造交付物。
可行的替代路径是：导出 GLB → 在 Blender 中打开 → 另存为 `.blend`，即可得到可编辑工程。

### 导入自有模型

若要用外部高精度模型替换程序化建筑：

1. 将 `glTF` / `GLB` 放入 `public/models/`（需自行创建该目录）
2. 用 `GLTFLoader` 加载后加入场景，替换 `src/buildings/` 中对应的构建函数
3. 注意保持 **1 单位 = 1 米**、**+Y 向上**、**+X 向东 / +Z 向南** 的坐标系约定

---

## 性能特性

### 优化手段

| 手段 | 说明 |
| --- | --- |
| 实例化渲染 | 所有植被使用 `InstancedMesh`，约 27,000 棵树/株仅几十个 draw call |
| 双级 LOD | 近景精细模型 / 远景简化模型，按相机到观察目标距离自动切换 |
| 材质共享 | `MaterialLibrary` 按 key 缓存，全场景复用 |
| 顶点色烘焙 | 树干与树冠共用一份几何体（顶点色区分材质），避免重复绘制 |
| 阴影视锥跟随 | 阴影相机跟随观察点，把有限分辨率用在用户实际看的区域 |
| 按树种裁剪阴影 | 仅乔木投影，灌木/芦苇/荷叶不进入阴影 pass |
| 程序化纹理 | 无外部贴图，纹理在运行时用 Canvas 生成并复用 |
| 几何合并 | 建筑构件按材质合并，一个亭子从约 120 draw call 降到约 5 |

### 典型开销

实测（`tools/cdp-pass-stats.mjs`，1600×900）：

| 视角 | 主渲染 | 阴影 pass | 每帧合计 | draw call |
| --- | --- | --- | --- | --- |
| 全景鸟瞰 | 约 190 万 | 约 34 万 | **约 225 万** | 约 265 |
| 近景细看景点 | 约 557 万 | 约 339 万 | **约 900 万** | 约 300 |

> 近景数值仅在相机距观察目标 **850 m 以内**时出现（此时细节确实可见）；
> 一旦拉远会自动回落到约 225 万。低画质档位会进一步降低植被密度并关闭阴影。

**画质档位**：启动时依据 CPU 核心数、设备内存与指针类型自动选择
（低 / 中 / 高），显示在右下角统计栏。

**统计栏说明**：显示 FPS、draw call、每帧三角形。三角形数为**主渲染 + 阴影两次
pass 的合计**，即真实的每帧几何开销。

---

## 当前限制

已知并已如实记录的问题：

1. **高程为 56 m 栅格真实 DEM**（SRTM/GMTED），双线性插值 + 边界钳制，
   山体轮廓精度约数十米，**不是测绘级 DEM**；湖底水深仍为程序化近似。
2. **建筑为程序化中等精度模型**。形制、比例、层数依据公开资料，但细部（斗拱、
   门窗、瓦当）以简化几何表达。
3. **植被为规则化布置**，非逐株实测；树种分布体现真实特征（苏堤桃柳、孤山松林），
   但不保证与实地一一对应。
4. **湖心亭 / 小瀛洲等小岛的建筑数量做了精简**，未还原岛上全部园林建筑。
5. **人眼漫游仍是简化行走**。可用 `WASD` 在地面移动并拖拽环顾，但没有碰撞检测与路径寻路，不能上桥进塔。
6. **近景三角形数偏高**（约 900 万）。在独立显卡上可流畅运行，但在集成显卡上
   建议使用低画质档位。
7. **未提供 `.blend` 工程文件**（原因见上文，需 Blender 运行时）。
8. **阴影贴图为 2048² 单级**，远距离阴影边缘精度有限。
9. **湖泊水深为估算模型**：以「离湖心距离」近似水深，非实测测深数据，
   水色深浅过渡因此是艺术化处理。
10. **地形网格约 37 m/格**（中 / 高画质 300 段 / 11 km），因此岸线位置误差在 ±20 m 量级，
    窄于约 40 m 的水道会被抹平，近景可见面片感。
11. **堤面在桥位是连续的**：桥下没有抠出拱券开洞，桥体只是叠在堤面上的拱起结构。
    另：远景壳体（`distant-hills`）已按湖岸线裁掉 260 m 缓冲带，否则这块粗网格会盖住湖面。
12. **水面在正视（俯视）角度偏橄榄绿**，与草地色接近，俯视图里水陆界线不够分明——
    这是水面调色问题，待阶段二处理。
13. 完整缺陷清单见 [`docs/STAGE1-ACCEPTANCE.md`](docs/STAGE1-ACCEPTANCE.md) §5。

---

## 后续扩展建议

按「提升真实感」的性价比排序，最值得优先做的三件事：

1. **加密 DEM 采样**（当前 56 m → 30 m，ALOS World 3D / SRTM 1 arcsec），
   并把覆盖范围北扩到北高峰。这会同时改善山体轮廓与天际线。
   替换点：`src/terrain/Terrain.ts` 的 `hillHeight()` 与 `data/fetch-dem.cjs`。

2. **用摄影测量 / LiDAR 模型替换标志建筑**
   雷峰塔、断桥、三潭印月石塔目前是程序化模型。替换为实测点云重建的 GLB
   可显著提升辨识度。替换点：`src/buildings/` 下对应的构建函数，
   坐标系约定见上文「导入自有模型」。

3. **继续深化水体渲染**
   当前已有 FFT 波浪、菲涅尔反射、平面倒影与焦散。进一步可实现真实折射与
   水下吸收（Beer-Lambert），使近岸浅水更可信。替换点：`src/water/Water.ts`。

其他可扩展方向：

- 第一人称 / 第三人称漫游与路径动画
- 基于 OSM `building=*` 批量生成周边建筑体量
- 季节系统（荷花花期、植被季相变化）
- 音频（南屏晚钟、柳浪闻莺的环境声）
- 分块加载（tile streaming）以支持更大范围

---

## 许可与署名

- **代码**：[MIT](LICENSE)（水面移植部分另见 [LICENSE-ULTRA-WATER](LICENSE-ULTRA-WATER)）
- **地理数据**：© OpenStreetMap contributors，[ODbL 1.0](https://opendatacommons.org/licenses/odbl/)。
  任何再分发或衍生数据库需保留署名并以相同许可开放。
  界面右下角已内置署名。

```
地理数据 © OpenStreetMap contributors · ODbL 1.0
```

- **参考文献**：景点历史与形制描述参考公开的景区资料、地方志与百科条目；
  建筑高度等尺寸为公开数据，已在 `docs/GEODATA.md` 中标注。
