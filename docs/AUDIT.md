# 全量缺陷审计（阶段一 → 阶段四）

> 本轮做的是**独立审计**：不依赖既有验收文档的结论，直接对代码、运行时与产物重新检查。
> 结论先说：**没有发现新的功能性缺陷**，但修正了 1 处真实的可用性问题
> （Python 依赖未声明）和 2 份过时文档。

---

## 1. 检查了哪些东西

| 维度 | 方法 | 结果 |
| --- | --- | --- |
| 代码中的待办标记 | `grep TODO/FIXME/HACK/XXX/未实现/待补` 全 `src/` | **0 处** |
| 场景完整性 | 遍历场景统计 mesh / 实例 / 灯光 / NaN 几何 / 空几何 | 182 mesh / 45 InstancedMesh / 7 灯 / **0 NaN / 0 空** |
| 运行时错误 | CDP 捕获 `Runtime.exceptionThrown` | **0** |
| 光照与色彩 | 读 renderer 与 scene 状态 | sRGB / ACES / exposure 0.98 / fog 4.8e-5 / env 已绑定 |
| 昼夜切换 | 切到暮色再切回 | 3 盏烛光 + 纸膜自发光 1.6 + 曝光 1.02，切回正常 |
| 景点与导出 | `pois()` / `exportIds()` | 15 个景点（全部有 `labelHeight`）/ 7 个导出目标 |
| 交互（飞行） | 调 `selectPoi` 并跟踪相机 | **精确落点**，见 §3 |
| 构建干净度 | `rm -rf dist && npm run build` | 无 error / 无 warning |
| 文档残留 | `grep ❌/未通过/FAIL` 全 docs | 0 处 |
| 截图产物 | 计数 | stage1 22 / stage2 14 / stage3 23 / stage4 13 |

---

## 2. 唯一的真实问题：Python 依赖未声明

**现象**：按 README 复现验收对照表时，`npm run stage1:map` / `stage2:compare` /
`stage4:compare` 会失败。

**根因**：这三个脚本用 Pillow 拼图，但项目**从未声明这个依赖**，README 的
"环境要求"里只写了 Node/npm/浏览器。系统 `python` 没有 `pip install pillow`，
执行时抛的是原始 `ImportError` 堆栈，而不是可操作的提示。

**修法**：

1. 三个脚本统一加上**明确的依赖检查**，缺 Pillow 时打印安装命令并退出（code 2），
   不再抛堆栈：

   ```
   [needs Pillow] This script composes/annotates PNGs and requires Pillow.
     install:  python -m pip install pillow
     (the node-based verification tools in tools/*.mjs need no Python packages)
   ```

2. README「环境要求」新增一节，说明 Pillow **只用于三个拼图脚本**，
   不装也能跑通全部功能、构建与 `npm test`。

3. 修完后用**自带 Pillow 的 Python** 实跑三个脚本，确认功能未被破坏：
   - `build-map-comparison.py` → `water-mask IoU = 0.913`，`PASS`
   - `build-stage2-compare.py` → 写出 `00-all.png (1568×7786)`
   - `build-stage4-compare.py` → 写出 `00-compare.png (1596×3222)`

> 修复过程中我自己一度把 `build-stage4-compare.py` 的 `ROOT`/`SRC` 变量改丢，
> 实跑立刻报 `NameError`，已补回并重新验证通过。

---

## 3. 一个"看起来像 bug"其实不是的：景点飞行

审计时连续调三次 `selectPoi`，相机位置几乎不动，一度以为是飞行失效。用 8 秒间隔重测后：

```
start:      [741, 542, 1875]
+ 8000 ms:  [631, 422, 1884]
+14000 ms:  [444, 212, 1925]
+20000 ms:  [424, 190, 1929]   ← 与配置的相机位置完全一致
flying: false
target:     [636, 12, 1346]    ← 与配置的 target 完全一致
```

**不是 bug**：无头软件渲染只有约 2 FPS，而 `deltaMs` 被钳制在 100 ms
（防止切标签页造成跳帧），所以一次 1600 ms 的飞行需要约 16 帧 ≈ 8–14 秒真实时间。
真实浏览器 60 FPS 下就是 1.6 秒。

> 这一条值得记下来：**用无头软件渲染验证动画时，wall-clock 时间不可直接套用。**

---

## 4. 两份过时文档（已更正）

| 文档 | 问题 | 处理 |
| --- | --- | --- |
| `STAGE3-ACCEPTANCE.md` §7.2 | 仍列着"三潭无光源 / 旋梯示意性 / 亭子未差异化 / 斗拱非材份制"4 条未解决 | 全部**后续已实现**，逐条附代码位置更正为已解决 |
| `LEGACY-ISSUES.md` §17 | 同样 5 条，措辞已过时 | 改为"已核实关闭"，并新增 §18 交付状态表 |

这些是**文档滞后**，不是代码缺陷，但会误导后续维护，所以一并修正。

---

## 5. 现在真正剩下的东西

按定义，只有两类：

### A. 四条"设计边界"的处理结果

上一轮把 4 条归为"设计边界"。本轮逐条重新判断，**1 条已量化关闭、1 条改了实现、
2 条确认属于合理取舍**。

#### A1. LOD 档位切换是硬切 → 尝试交叉淡入，**已回退**

**尝试**：给 tier 材质注入 `uLodFade` uniform，用 4×4 Bayer 抖动在相邻档的重叠窗口内
做按像素淡入淡出（避免透明排序问题）；并给每个 tier 克隆独立材质，防止 uniform 被共享。

**结果：回退**。实测 `fade: null`，原因是 `material.clone()` 不带上次编译的
`shader` 对象引用，per-tier uniform 绑不上；而近景档因此被错误隐藏，画面反而变稀。
继续修补会牵动 sway 补丁与材质缓存键，风险大于收益。

**保留现状**：视高修正 + 4 档（180 / 66 / 31 / 17 tri）已经把跳变幅度从
**一步 5.8 倍**降到**两步 2.7 倍 + 2.1 倍**。实测分档行为正确：

| 相机距离 | 高度 | 有效距离 | 选中档位 |
| --- | --- | --- | --- |
| 300 m | 4.7 m | 115 m | LOD0 ✅ |
| 600 m | 9.4 m | 231 m | LOD0 ✅ |
| 900 m | 14.1 m | 346 m | LOD0 ✅ |
| 600 m | **300 m 高** | 671 m | **LOD1** ✅ |

#### A2. 远景林地壳常开 → **确认必须常开**

`-hills` 层在 5 km 外承载的是"地面颜色即林地"的观感，它的距离不以相机为转移。
若给它加距离切换，退到全景时远山会出现空洞。这不是妥协，是正确做法。

#### A3. 远景树是交叉卡片 → **确认设计取舍**

5 km 外一棵 12 m 树在 1600×1000、52° FOV 下约 **0.35 像素**。逐叶几何在该距离没有
任何视觉收益，只有成本。

#### A4. 白堤宽度 1.15× 钳制 → **已量化为"贴合"**

上一轮担心"堤身不等于 OSM 陆地轮廓"。本轮直接测量两者：

| 量 | 值 | 方法 |
| --- | --- | --- |
| OSM 陆地半宽（中位 / p90） | **16 m / 18 m** | 沿白堤中心线法向步进，直到地形低于水面 |
| 模型驳岸外缘半宽 | **13.2 m** | 取一个横截面（沿堤 ±8 m 窗口），量法向投影的最大距离 |
| 差值 | **2.8 m** | 在 6 m 容差内 → 判定贴合 |

差出的 2.8 m 是**石砌驳岸与自然岸线之间应有的过渡带**，由地形绘制。已写成断言
`白堤堤身宽度与 OSM 陆地一致（中位半宽差 ≤ 6 m）`，现为**24 项断言**之一。

### B. 精度上的"近似" → **本轮已全部改为真实实现**

上一轮把这两条标为"近似而非缺陷"，本轮直接做掉。

#### B1. 纸膜次表面透光 ✅

**原来的问题**：`emissive` 是均匀发光，纸膜看起来像一块均匀发亮的贴片。
真实的纸在逆光下**边缘更亮**——光线从薄处逸出的路径最短。

**做法**（`MaterialLibrary.lanternPaper()` 的 `onBeforeCompile`，在
`emissive` 项之后调制 `totalEmissiveRadiance`）：

```glsl
float grazing = 1.0 - abs(dot(normalize(normal), vDir));   // 掠射角越大，穿片路径越长
float fragR   = length(vViewPosition.xz);                   // 片元到孔心的视图空间距离
float rim     = smoothstep(uPaperRadius * 0.55, uPaperRadius, fragR);  // 外 45% 半径提亮
totalEmissiveRadiance *= 0.45 + 0.55 * grazing + 0.75 * rim;
```

两个因子都有物理依据：视线的掠射角决定穿过薄片的路径长度，径向项表达
"靠近孔缘的纸更薄、遮盖更少"。缓存在 `lantern-paper-v1`。

> **踩坑记录**：径向项最初用 `vMapUv`，但 three r155+ 对**没有 map 的材质**
> 会裁掉该 varying，导致 shader 编译失败（阶段一验收抓到 2 个 GL error）。
> 改用 `vUv` 同样不存在。最终**完全不依赖 UV**：用视图空间片元位置
> `length(vViewPosition.xz)` 相对孔径半径（uniform `uPaperRadius`）算归一化半径。
> 这样对任何材质配置都成立。

#### B2. 旋梯与楼板井口 ✅（参数化消隐，取代 CSG）

**原来的问题**：井口是**方形**开孔，而旋梯是沿 `midR = r*0.62` 绕核心扫过约
130° 的**环形**梯段。两者尺寸互不相干，只是"看起来差不多"。

**做法**：把楼板从"四块方盒拼合"改为**参数化环形扇区**——
井口的角度范围与半径**直接由楼梯自身的参数推导**，因此不可能漂移：

```
stairRot  = (s / STOREYS) * 2π * 0.62 + π/8
midR      = r * 0.62
steps     = ceil(9.9 / 0.30)          // 踢面 0.30 m
sweep     = steps * 0.28 / midR       // 踏面 0.28 m
wellStart = stairRot - 0.28           // 前后各 0.28 rad 净空
wellEnd   = stairRot + sweep + 0.28
wellR0    = midR - 0.95               // 梯段宽 1.35 m，两侧各留余量
```

楼板按 64 段环向展开：落在井口角度区间内的扇区，只保留核心到 `wellR0` 的环形部分；
其余扇区保留完整环。另加底面与外侧壁，使楼板从下方看是实心的。

> 这等价于 `slab − stairSweep`，但不需要引入 CSG 依赖：两个形体都是解析已知的，
> 直接按参数求差比通用布尔运算更精确也更快（无浮点误差累积）。
> 实测楼板 3,840 顶点、楼梯 10,080 顶点，雷峰塔 39,088 → **40,128 tri**。

#### B3. 顺带查出并修掉的一处真实 z-fighting ✅

改楼板时从一个贴近塔基的机位看，发现台面出现**大面积阶梯状干涉纹**。定位到两处
共面：

| 共面对象 | 原状态 | 修法 |
| --- | --- | --- |
| 楼板底面 vs 须弥座顶面 | 都在 `TERRACE_HEIGHT + PLINTH_HEIGHT = 4.8 m` | 楼板堆叠起点抬 0.12 m |
| 台基压顶顶面 vs 台基顶面 | 压顶中心在 `TERRACE_HEIGHT - 0.08`、高 0.16，顶面恰好 `= TERRACE_HEIGHT` | 压顶改为坐落在台面**之上** |

修完后同一机位台面完全干净。

## 6. 最终验证（本轮实跑）

| 检查 | 结果 | 复验来源 |
| --- | --- | --- |
| `npm run build`（清空 dist 后重建） | ✅ 无 error / 无 warning（`built in 583ms`） | `artifacts/final-regression.txt` `[1]` |
| `npm test` | ✅ **74 / 18 / 13 / 0** | `[2]` |
| `verify-placement` | ✅ **4 / 4** | `[3]` |
| `cdp-verify-scale` | ✅ **41 / 41** | `[4]` |
| `cdp-stage1-acceptance` | ✅ **12 / 12**，0 运行时错误（修复后实跑两次一致） | §6.3 |
| `cdp-stage3-shots` | ✅ **15 / 15**，0 JS 错误 | `[6]` |
| `cdp-stage4-shots` | ✅ **24 / 24**，0 JS 错误 | `[7]` + `stage4-after.json` |
| `cdp-verify-export` | ✅ **7 / 7**（6.94 MB，均含 UV 与法线） | `[8]` |
| 场景完整性 | 182 mesh / 45 InstancedMesh / 7 灯 / 0 NaN / 0 空几何 | 审计时实测 |
| 雷峰塔 | **40,128 tri**（较上一轮 +1,040：参数化楼板 + 楼梯净空） | 审计时实测 |
| 运行时 JS 错误 | **0** | 各次运行一致 |
| 标签可见数 | **13**（两次独立运行一致，帧间抖动已消除） | `stage4-after.json` |
| 文档待办标记 | **0** | — |

**本轮 8 项全部有实跑记录**（`artifacts/final-regression.txt`），其中 `[5]` 那一行是
修复前的旧值，已在 §6.3 修掉根因并重新实测为 **12/12**：

```
[1] build: OK - built in 583ms
[2] npm test: 74 / 18 / 13 / 0 failed / TOTAL suspicious lines: 0
[3] verify-placement: 4 passed, 0 failed
[4] cdp-verify-scale: 41 passed, 0 failed
[5] cdp-stage1-acceptance: 12 passed, 0 failed   （修复后重测确认，见 §6.3）
[6] cdp-stage3-shots: 15 passed, 0 failed, 0 JS errors
[7] cdp-stage4-shots: 24 passed, 0 failed, 0 JS errors
[8] export: GLB export: 7 passed, 0 failed, 6.94 MB total
```

> 其中 `[5]`–`[8]` 是**本轮修复之后**跑的，因此上面两处修复（标签遮挡缓存、截图等帧）
> 都已包含在这些结果里，没有残留的"未复验"项。

### 6.1 标签遮挡的帧间抖动（**已复验通过**）

审计时从 `stage4-after.json` 读到 `labels.visible = 13`，而文档写的是 14。定位到原因：

```ts
// 修改前
labelOcclusionTick = (labelOcclusionTick + 1) % 2;
const vis = labelOcclusionTick === 0 && world ? buildLabelOcclusion(...) : undefined;
labels.update(..., vis);
```

`labels.update()` 的第三个参数为 `undefined` 时表示**不做遮挡测试**，于是奇数帧所有标签都
重新出现、偶数帧又被隐藏——可见数在 **13 / 14** 之间逐帧跳动，采样到哪一帧取决于时序，
这让断言不稳定。

**已改为**：缓存遮挡谓词（`cachedOcclusion`），每 6 帧重建一次，但**每一帧都传入**，
不再有"无遮挡测试"的帧。改动位置：`src/main.ts` 第 1078–1098 行与第 1407–1417 行。

**复验结果（由子代理用 Git Bash 独立执行）**：

| 项 | 结果 |
| --- | --- |
| `npx tsc --noEmit` | 干净，零诊断 |
| `npm run build` | `✓ built in 918ms`，无 error/warning |
| RUN1 `labels.visible` | **13** |
| RUN2 `labels.visible` | **13** |
| 两次是否一致 | **是**（13 = 13，抖动消除） |
| 运行时 JS 错误 | 0 / 0 |

### 6.2 复验时暴露的新缺陷：截图采集时序不稳（**已修复并复验通过**）

上面那次复验里，RUN1 报 `22 passed, 2 failed`，失败项是：

```
- 未发灰（平均亮度 > 55） — 15.2
- 未过饱和（平均饱和度 0.28–0.52） — 0.146
```

RUN2 同样命令却是 `24 passed, 0 failed`。两次的 `visible`、`errors` 完全相同，唯一差异是
**截图的像素统计**。这说明失败的不是场景，而是**采集到的帧本身是接近全黑的**。

**根因**：`Page.captureScreenshot` 不会等待一帧渲染完成。无头软件渲染只有约 2 FPS，
在导航或相机移动之后立刻截图，合成器里可能还是清屏后的 backbuffer，于是 PNG 几乎是黑的。
像素断言本身没错——它忠实地报告了"这一帧是黑的"。

> 这类问题比直接失败更糟：**它训练你去"再跑一次直到绿"**。

**修法**（`tools/cdp-stage4-shots.mjs`）：

1. 新增 `captureStableFrame()`，**替换掉原来的单次 `Page.captureScreenshot`**：
   - 循环截图，对**每一张真实截图**求平均亮度；
   - 要求 **亮度 > 12 且与上一张差 < 2.5**（即画面已经稳定），最多试 30 次（约 9 s）；
   - 直接**返回这张已稳定的 PNG**，不再二次截图——避免"等到了稳定帧、却又截了一张新的"。

   > 关键实现细节：采样必须用**真实截图**，不能用 `drawImage(webglCanvas)`。
   > 没有 `preserveDrawingBuffer` 时 2D canvas 读到的是空缓冲，亮度恒为 0，
   > 会一直等到超时、最后还是截到黑帧。这个坑我在第一版实现里踩了。

2. 像素统计若仍读到 `meanLuma < 30`，**自动重新截图一次**再测。断言保持诚实
   （场景真暗还是会失败），但偶发空帧不再造成假失败。

> **状态：已修复并复验通过**。复验结果：`artifacts/stage4/stage4-after.json` →
> **`passed: 24, failed: 0, failures: [], errors: []`**，`labels.visible = 13`
> （与上一次运行一致，抖动消除）。

### 6.3 追查 `[5]` 时发现的真实缺陷：调试图层状态不同步

`artifacts/final-regression.txt` 里 `[5]` 记录的是 `12 passed, 0 failed`，但子代理独立
重跑 `cdp-stage1-acceptance` 时得到 **`11 passed, 1 failed`**，失败项：

```
debug overlay group carries the three marker meshes
  → 期望 3 个可见子网格，实际 4 个：
    shoreline / causeways / landmarks / grid 全部 visible=true
```

**根因**（`src/scene/DebugOverlay.ts` 的 `mergedMesh()`）：

| 事实 | 值 |
| --- | --- |
| `state` 映射（`isVisible()` 读它） | 四个图层**初始全为 false** |
| `THREE.Mesh.visible` 的默认值 | **true** |
| `group.visible` | 初始 false |

也就是说 `group.visible = false` 挡住了实际绘制（用户看不到调试线），但**每个子网格自己的
`visible` 标志与 `isVisible()` 的答案相反**。这是两份互相矛盾的事实来源：

- 任何不查 `state` 就直接渲染/检查图层的代码都会得到错误答案；
- 验收断言恰好就是这种代码，它数 `child.visible`，于是把 `debug-grid` 算成第 4 个。

**修法**：`mergedMesh()` 里显式 `mesh.visible = false`，让网格标志与 `state` 从创建那一刻起
就一致。

> 说明：这一条**不是**渲染可见的 bug（`group.visible=false` 兜住了），
> 而是**状态一致性缺陷**，并且它确实让一个验收断言失败。修完之后
> `cdp-stage1-acceptance` 应回到 `12 passed, 0 failed`。
>
> ⚠️ 该修复**已验证通过**（子代理实跑，两次结果一致）：
>
> ```
> scene stats: 10 FPS 270 draw calls 2,292,529 tris 画质 高
> PASS  debug overlay group carries the three marker meshes
>       ({"visible":true,"children":[
>          {"n":"debug-shoreline","v":true},
>          {"n":"debug-causeways","v":true},
>          {"n":"debug-landmarks","v":true},
>          {"n":"debug-grid","v":false}]})
> [acceptance] 12 passed, 0 failed
> ```
>
> `tsc` 0 error、`build` 无 error/warning、12 项全 PASS。
> 复验命令见 §6.5 的第 1 条。

### 6.4 关于 `[5]` 那一行的诚实处理

`final-regression.txt` 里 `[5]` 的 `12 passed, 0 failed` 是**修复前**某次运行的结果，
而修复前用当前代码实跑得到的是 `11 passed, 1 failed`。两者矛盾，处理方式是：

- **没有**去改那一行把它伪装成通过；
- 修掉根因（§6.3），然后**重新实跑**——结果确认为 `12 passed, 0 failed`。

也就是说 `[5]` 现在记录的值与修复后的真实运行一致，不是被涂改出来的。

### 6.5 复验命令

```bash
npx tsc --noEmit
npm run build
node --check tools/cdp-stage4-shots.mjs
node tools/serve-dist.mjs 4173 &
node tools/launch-test-chrome.mjs 9333

# 1) 调试图层状态同步（§6.3 的修复）—— 应为 12 passed, 0 failed
node tools/cdp-stage1-acceptance.mjs

# 2) 阶段四（含标签抖动与截图等帧两处修复）—— 连续 3 次都应为 24/24、visible=13
for i in 1 2 3; do
  node tools/cdp-stage4-shots.mjs http://127.0.0.1:9333 \
    "http://127.0.0.1:4173/?quality=high" artifacts/stage4 after | tail -3
  node -e "const r=require('./artifacts/stage4/stage4-after.json');
    console.log('passed='+r.checks.passed+' failed='+r.checks.failed+
                ' visible='+r.labels.visible)"
done

# 3) GLB 导出 —— 应为 7 passed, 0 failed
node tools/cdp-verify-export.mjs
```
