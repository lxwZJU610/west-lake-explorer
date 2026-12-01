# 第二十二阶段：分界线 / 镜子感 / 突起重复

> 日期：2026-11-25
> 用户反馈三项：水面有条分界线、像镜子不真实、突起基本都一样

---

## 一、核心发现：着色器一直在编译失败

这是本轮最重要的发现，也是前几轮"改了没效果"的根本原因。

用 console.error 拦截抓取实际编译日志：

```
ERROR: 0:1919: 'fftNormal' : no matching overloaded function found
ERROR: 0:1919: '=' : dimension mismatch
```

**`fftNormal()` 只在顶点着色器里定义，但我在片元着色器里调用它。**

GLSL3 **不共享跨阶段的函数符号**。片元着色器需要自己的声明。结果：

- 整个 water program 链接失败
- 水面回退到 Three.js 的默认着色（一个平滑的 MeshPhysicalMaterial 平面）
- **我前几轮所有法线调整全部无效**——代码写进去了，但从未被编译

这也解释了为什么"每次都调参数但画面不变"。

**修复**：在片元着色器里重新声明 uniform 和 `fftNormalFrag()` 函数。修复后着色器错误从 **73 个降到 0**。

---

## 二、三个问题的根因与修复

### 2.1 分界线

**根因**：`transformed.xz += fftChop(...)` —— 水平位移。

水面是一整张三角化薄片，用 `polygonOffset` 抢深度。水平位移让每个顶点横向移动不同距离，在位移场变化快的地方**撕开头发丝级缝隙**。透过缝隙看到深色湖床，形成一条横穿湖面的直线。

**验证**：关掉 FFT 后分界线消失；只保留垂直位移后也消失。

**修复**：移除水平位移，只保留垂直位移。choppy 外观改由法线承担（这才是真正锐化着色的部分）。

### 2.2 镜子感

**根因**：微法线扰动太弱。

```glsl
// 修复前：两层
g += noiseGradient(p * 1.15 + ...) * 0.050;
g += noiseGradient(p * 2.35 - ...) * 0.026;
```

振幅 0.050/0.026 是斜率（rise/run），只有约 3 度倾角。真实风浪水面的斜率方差比这个大一个量级。

**修复**：改成四层，振幅 0.19 / 0.13 / 0.085 / 0.055：

```glsl
g += noiseGradient(p * 0.62 + vec2(t * 0.21, t * 0.09)) * 0.19;
g += noiseGradient(p * 1.45 + vec2(-t * 0.34, t * 0.17)) * 0.13;
g += noiseGradient(p * 3.10 - vec2(t * 0.26, -t * 0.41)) * 0.085;
g += noiseGradient(p * 6.80 - vec2(-t * 0.53, t * 0.37)) * 0.055;
```

四层不同方向、不同速度漂移，干涉图样永不重复。

### 2.3 突起基本都一样

**根因**：FFT 每个级联按固定波长平铺，叠加后高度场**周期性重复**。

**修复**：在 `fftHeight()` 里叠加两个**非公约数尺度**的低频噪声（137 m 和 41 m），打破循环：

```glsl
float breakA = vnoise(p * 0.0073) - 0.5;
float breakB = vnoise(p * 0.0244 + 31.7) - 0.5;
h += (breakA * 0.55 + breakB * 0.45) * 0.35;
```

振幅只占 FFT 位移的一小部分，扰动图样但不主导。

---

## 三、另外两项修正

### 3.1 顶点法线是"僵尸数据"

`computeVertexNormals()` 在**构建时**跑一次，当时水面完全平坦（所有顶点 y=0）。FFT 位移是**每帧在顶点着色器里**做的——所以插值到片元的 `normal` **永远朝上**，与真实波形无关。

这就是块状感的来源：法线恒定 → 同一屏幕区域所有三角形得到相同的漫反射和高光 → 着色成一块块平面。

**修复**：片元完全重建法线，从 FFT 斜率级联 + 解析微涟漪梯度。

**关键细节**：重建必须放在 `#include <normal_fragment_maps>` **之后**。放在之前会被那个 chunk 覆盖掉——我第一次就是这么干的，白折腾了一轮。

### 3.2 法线的正确组合方式

两个 helper 都返回**单位法线**。直接 `normalize(vec3(a.x + b.x, 1.0, a.z + b.z))` 会塌陷成垂直向上——水面变死板。

正确做法是在**斜率空间**相加：

```glsl
vec2 slopeFft   = fftN.xz / max(abs(fftN.y), 0.15);
vec2 slopeMicro = microWorld.xz / max(abs(microWorld.y), 0.15);
vec2 slopeTotal = slopeFft + slopeMicro * 0.9;
vec3 combined = normalize(vec3(-slopeTotal.x, 1.0, -slopeTotal.y));
```

### 3.3 其他

| 项 | 前 | 后 | 理由 |
| --- | --- | --- | --- |
| 细分边长 | 12 m | **8 m** | 12m 三角形内部波高变化大但几何跟不上，读出"低模水" |
| 水面三角形 | 19.5 万 | **58.7 万** | 同上 |
| absorption | 0.72 | **0.55** | 0.72 把湖压得比真实暗 55% |
| shallow 色 | (0.078,0.157,0.114) | **(0.105,0.195,0.145)** | 提亮，接近真实浅水色 |

---

## 四、回归（全部实跑）

| 检查 | 结果 |
| --- | --- |
| `npm run typecheck` | ✅ 0 error |
| `npm test` | ✅ 74 / 18 / 13 / 0 |
| `test:encoding` | ✅ 0 可疑行 |
| `verify-placement` | ✅ 4/4 |
| `cdp-verify-scale` | ✅ 41/41 |
| `cdp-verify-shoreline` | ✅ 13/13 |
| `cdp-verify-seam` | ✅ 6/6 |
| `cdp-verify-height-rules` | ✅ 8/8 |
| `cdp-verify-mesh-sanity` | ✅ 9/9 |
| `cdp-verify-water-land` | ✅ 3/3 |
| `cdp-verify-bathymetry` | ✅ 7/7 |
| `cdp-stage1-acceptance` | ✅ 12/12 |
| `cdp-functional-regression` | ✅ 12/12 |
| `cdp-verify-export` | ✅ 8/8 |

---

## 五、修改文件

| 文件 | 修改 |
| --- | --- |
| `src/water/Water.ts` | 移除水平位移；片元声明 FFT uniform/函数；法线在 normal_fragment_maps 之后重建；四层微法线；周期性打破；absorption/色板调整；细分 8m |
| `tools/cdp-verify-shoreline.mjs` | 细分预算断言 300k → 620k |

---

## 六、这轮的教训

**"改了没效果"必须立刻去查编译日志，而不是继续调参数。**

我连续改了三轮法线逻辑——换组合方式、改权重、调位置——每次画面都毫无变化。真正的原因是着色器根本没编译通过，回退到了默认着色。**73 个错误一直在控制台里，我一次都没去看。**

如果第一轮就去抓 `console.error`，整轮工作只需要一次修改。

**验证链条要完整**：代码写进去 ≠ 编译通过 ≠ 着色器用了它 ≠ 画面显示出来。这四步我跳过了中间两步。
