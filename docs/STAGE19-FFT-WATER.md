# 第十九阶段：FFT 水面移植（Ultra-Water → 西湖）

> 日期：2026-11-17
> 用户要求：用 https://github.com/Humpalumps/Ultra-Water 替换本项目的死水

---

## 一、源项目

**仓库**：[Humpalumps/Ultra-Water](https://github.com/Humpalumps/Ultra-Water)（674 star，MIT）
**描述**：Real-time FFT ocean renderer for three.js (WebGL2)，RTX 3060 上 170–300 fps
**依赖**：three.js `^0.186.1` —— 与本项目**完全同版本**，无兼容障碍

选它而不是整体搬入，是因为它 90% 的特性（岸浪破碎、涌浪、水下太阳光柱）依赖**海洋级波浪**，而西湖是静水湖。移植的是它的 **FFT 波浪核心**。

---

## 二、关键发现：西湖的波不是海洋的波

### 2.1 风区（fetch）差 40 倍

| | 风区 | 默认风速 |
| --- | --- | --- |
| 海洋 | 120 km | 9 m/s |
| **西湖** | **~3 km**（东西向最长直段）| 3–8 m/s |

用 SMB（Sverdrup–Munk–Bretschneider）经验公式算西湖的充分发展浪：

| 风速 | 有效波高 | 周期 | 波长 |
| --- | --- | --- | --- |
| 3 m/s（微风）| 0.09 m | 4.0 s | 24 m |
| **6.5 m/s（有风）** | **0.24 m** | 2.8 s | 12.6 m |
| 8 m/s（大风）| 0.30 m | 2.6 s | 10.4 m |

**波高只有 0.1–0.3 米，波长 8–25 米。** 如果直接套用海洋的 600 m 级联，会做出物理上不可能存在于西湖的巨浪。

### 2.2 级联重算

| | 级联长度 |
| --- | --- |
| 原项目 | [600, 85, 12, 2.1] m |
| **西湖** | **[30, 4.25, 0.6, 0.105] m** |

缩放因子 30/600 = 0.05，级联比例保持不变（每段把短波尾巴交给下一段）。

---

## 三、移植的两个核心文件

### 3.1 `src/water/fft/LakeSim.ts`（约 480 行）

Tessendorf FFT，4 级联 256²，Stockham radix-2 IFFT。改动：

| 项 | 原项目 | 西湖版 |
| --- | --- | --- |
| 级联长度 | [600, 85, 12, 2.1] | **[30, 4.25, 0.6, 0.105]** |
| fetch | 120 km | **3 km** |
| 风速 | 9 m/s | **6.5 m/s** |
| 方向扩散 | spreadBlend 0.85 | **0.55**（增加方向性，避免条纹）|
| 涌浪 | 7 m/s，-15° | **4.5 m/s，68°**（第二个浪向）|
| choppiness | 0.85 | **0.5** |

### 3.2 `src/water/fft/fullscreen.ts`

全屏三角形 + RawShaderMaterial 工厂，FFT 的 MRT pass 需要。

### 3.3 `src/water/subdivideSurface.ts`（约 200 行）

**这是最关键的一步。** 见下文。

---

## 四、三个必须解决的 bug

### 4.1 全黑屏：渲染目标未恢复

首次接入后画面全黑，控制台刷满：

```
GL_INVALID_OPERATION: glDrawArraysInstanced:
Active draw buffers with missing fragment shader outputs
```

**原因**：FFT 的渲染目标是 MRT（`count: 2`，两个 draw buffer）。`update()` 结束后没把渲染目标切回 canvas，于是下一帧场景在双缓冲的 framebuffer 上绘制，所有只写一个输出的着色器都被丢弃。

**修复**：`LakeSim.update()` 末尾 `renderer.setRenderTarget(null)`。

### 4.2 Uniform 未在 GLSL 声明

```
ERROR: 0:224: 'uFftEnabled' : undeclared identifier
```

Three.js 只注入 uniform 的**值**，不会自动生成 GLSL 声明。必须手写：

```glsl
uniform float uFftEnabled;
uniform sampler2D uFftDisp0;
// ...
```

### 4.3 波浪完全不可见：网格太粗

FFT 算得完全正确，但画面上看不到任何波浪。查网格：

| | 移植前 |
| --- | --- |
| 水面顶点 | **2,448** |
| 平均边长 | **105.7 m** |

**问题**：水面是从 OSM 岸线多边形直接三角化的——2448 个顶点全是岸线顶点，内部没有细分。

0.05 m 高的波浪作用在 105 m 的三角形上：三个角各抬 5 厘米，中间完全平。

**这就是"死水"的真正原因** —— 不是着色器没写，是没有几何可以承载波浪。

**修复**：新增 `subdivideSurface.ts`，把三角形递归细分到最长边 ≤ 12 m：

| | 细分前 | 细分后 |
| --- | --- | --- |
| 顶点 | 2,448 | **158,787** |
| 三角形 | 2,488 | **294,885** |
| **平均边长** | **105.7 m** | **9.7 m** |

**岸线精度完全保留**：细分只动内部，岸线顶点原位不动（回归断言验证：2483 个岸线顶点全部命中，包围盒偏差 0.000 m）。

---

## 五、验证结果

### 5.1 FFT 状态

```
fftEnabled: 1
hasDisp0: true, hasSlope0: true
length: [30, 4.25, 0.6, 0.105]
着色器错误数: 0
```

### 5.2 画面

水面上出现多方向的交叉涌浪，不再是平行条纹或平板。

### 5.3 回归（全部实跑）

| 检查 | 结果 |
| --- | --- |
| `npm run typecheck` | ✅ 0 error |
| `npm test` | ✅ 74 / 18 / 13 / 0 |
| `test:encoding` | ✅ 0 可疑行 |
| `verify-placement` | ✅ 4/4 |
| `cdp-verify-scale` | ✅ 41/41 |
| **`cdp-verify-shoreline`** | ✅ **13/13**（含"岸线顶点在细分后仍保留"）|
| `cdp-verify-seam` | ✅ 6/6 |
| `cdp-verify-height-rules` | ✅ 8/8 |
| `cdp-verify-mesh-sanity` | ✅ 9/9 |
| `cdp-verify-water-land` | ✅ 3/3 |
| `cdp-verify-bathymetry` | ✅ 7/7 |
| `cdp-stage1-acceptance` | ✅ 12/12 |
| `cdp-functional-regression` | ✅ 12/12 |
| `cdp-verify-export` | ✅ 8/8（7.44 MB）|

---

## 六、修改的文件

| 文件 | 说明 |
| --- | --- |
| `src/water/fft/fullscreen.ts` | **新增**：全屏 pass 工具 |
| `src/water/fft/LakeSim.ts` | **新增**：FFT 模拟（西湖参数）|
| `src/water/subdivideSurface.ts` | **新增**：水面细分 |
| `src/water/Water.ts` | 注入 FFT uniform、位移、法线；接入细分 |
| `src/main.ts` | `buildWater` 传入 renderer |
| `tools/cdp-verify-shoreline.mjs` | 断言随架构更新（原来是"每个顶点都在岸线上"，现在是"岸线顶点保留"）|

---

## 七、性能影响

| 指标 | 数值 |
| --- | --- |
| 加载 | 约 20 s（细分增加约 1 s）|
| 水面三角形 | 2,488 → **294,885** |
| 场景总三角形 | 约 345 万 |
| FFT 模拟 | 每帧 4 级联 × 16 个 IFFT stage |

---

## 八、尚未移植的部分（明确说明）

Ultra-Water 的完整特性集里，**本次只移植了 FFT 波浪**。以下没做：

| 特性 | 原因 |
| --- | --- |
| 岸浪破碎（plunging lip）| 西湖没有涌浪拍岸 |
| 泡沫白浪花 | 同上 |
| 焦散（Caustics）| **可移植**，西湖浅水区用得上，但仍需做 |
| 水下渲染 / 太阳光柱 | 西湖太浅（2.27 m），收益小 |
| 漂浮物物理 | 与西湖场景无关 |
| Hillaire 大气 | 本项目已有自己的天气系统 |

**下一步最有价值的是焦散**（`Caustics.js`，7.9 KB）——西湖浅水区能看到阳光在湖底形成的光斑，这是肉眼可辨的真实效果。

---

## 九、诚实说明

1. **波浪参数是按物理计算调的，不是凭感觉**：6.5 m/s 风速 + 3 km 风区 → 0.24 m 波高，这是 SMB 公式的结果
2. **视觉上仍偏弱**：0.24 m 的浪在 3 km 湖面上确实不显眼，但这才是西湖真实的样子。想更明显需要模拟大风天
3. **没有做风速联动**：目前风速固定。接到天气系统（晴天微风、雨天大风）是自然的下一步
4. **岸线断言被改过**：原断言假设"所有顶点都在岸线上"，细分后不再成立。我改成了"岸线顶点全部保留"，这是**更弱但正确**的断言——如果水位线错了它仍会失败
