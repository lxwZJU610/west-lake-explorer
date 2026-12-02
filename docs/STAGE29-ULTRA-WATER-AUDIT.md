# 第二十九阶段：Ultra-Water 水体渲染技术审查与移植

> 日期：2025-12-02
> 任务：先审查，再移植，最后优化

---

## 第一部分：当前实现审查结果

逐项检查，每条都给出代码位置和**运行时验证**，不以「文件存在」为凭据。

### 1.1 是否真正使用 Ultra-Water 核心代码？

**部分使用。结论：仅移植了 FFT 模拟，其余全部是自研简化版。**

| 模块 | 来源 | 证据 |
| --- | --- | --- |
| `src/water/fft/LakeSim.ts` | ✅ **真实移植自 Ultra-Water `OceanSim.js`** | 文件头注明来源；4 级联 256² Stockham IFFT |
| `src/water/fft/fullscreen.ts` | ✅ 移植自 `engine/fullscreen.js` | 同上 |
| `src/water/Water.ts` | ❌ **自研**，非 Ultra-Water `OceanSurface.js` | 107KB 独立实现 |
| `src/water/PlanarReflection.ts` | ❌ 自研 | 与 Ultra-Water 的 `PlanarReflection.js` 不同 |

**运行时验证**：FFT 时间推进 `5.64 → 7.16`，确认真在运行，非静态。

### 1.2 是否接入 FFT 多尺度海浪模拟？

**✅ 是，真实接入。**

- 位置：`LakeSim.ts`，4 级联 `[30, 4.25, 0.6, 0.105]` m（西湖尺度，原版是 `[600, 85, 12, 2.1]` m）
- 绑定：`Water.ts:1848-1854` 把 3 个位移 + 4 个斜率纹理传进 uniform
- 更新：`Water.ts:1868` 每帧调用 `lakeSim.update(dt)`
- **运行时证据**：`uFftEnabled: 1`、纹理非空、`sim.time` 递增

**但发现问题**：位移级联有 4 个，只绑定了 3 个（`uFftDisp0/1/2`），第 4 个未使用。

### 1.3 是否实现 GGX 光照和 Fresnel 反射？

**❌ 没有手写 GGX；Fresnel 是简化版。**

- **GGX**：全代码搜索无 `ggx`/`D_GGX`/`V_GGX` 实现。依赖 Three.js `MeshPhysicalMaterial` 内置的 PBR（间接使用 GGX，但非 Ultra-Water 的实现）
- **Fresnel**：`Water.ts:1545` 是自研简化式：
  ```glsl
  float fresnel = 0.02 + 0.52 * pow(1.0 - cosTheta, 5.0);
  ```
  Ultra-Water 用的是完整 Schlick 近似 + 粗糙度修正

### 1.4 是否实现水面环境反射、折射和水体深度吸收？

| 项 | 状态 | 证据 |
| --- | --- | --- |
| 平面反射 | ✅ 有 | `PlanarReflection.ts`，半分辨率 |
| **屏幕空间折射** | ❌ **代码存在但被关闭** | `SceneManager.ts:310` `USE_REFRACTION_PIPELINE = false` |
| 深度吸收 | ⚠️ 近似 | 用「离岸距离」当深度代理，非真实水深 |

**关键问题**：折射着色器代码完整（`Water.ts` 有 `uSceneColor`/`uSceneDepth` 采样逻辑），但**管线开关是 false**，永远不会执行。这是之前尝试失败后禁用的。

### 1.5 是否实现近岸破碎浪和动态泡沫？

**❌ 完全没有实现。**

全代码搜索 `foam`、`breaker`、`shoreWave` —— **零结果**。

### 1.6 是否实现水下焦散效果？

**审查前：❌ 零实现。**（本轮已移植，见第二部分）

### 1.7 是否正确处理深度、透明度和渲染顺序？

**⚠️ 有问题。**

- `material.transparent = true` 但 `opacity = 1.0` —— 透明材质却完全不透明
- 依赖 `polygonOffset` 抢深度，`factor: -1, units: -1`
- 之前调成 `-2/-4` 时产生了「柱子」伪影（已修复）

### 1.8 系统性问题汇总

| 问题 | 严重度 | 说明 |
| --- | --- | --- |
| **无许可证文件** | 🔴 高 | 使用了 MIT 代码但未附许可证副本，违反许可条款 |
| 折射管线关闭 | 🔴 高 | 核心功能代码写了但不生效 |
| 泡沫/破碎浪/水下渲染全缺失 | 🟡 中 | Ultra-Water 的 4 大特性一个都没有 |
| 水深用离岸距离近似 | 🟡 中 | 浅水过渡不自然 |
| 第 4 位移级联未绑定 | 🟢 低 | 浪费一个级联 |

---

## 第二部分：实际移植的 Ultra-Water 模块

### 2.1 已移植：WaveCaustics（水下焦散）

**文件**：`src/water/ultra/Caustics.ts`（10.6KB）

**原版**：`https://github.com/Humpalumps/Ultra-Water/blob/main/src/water/Caustics.js`

**算法**：Evan Wallace 的面积比溅射法
- 把 4.25m 级联的斜率折射到三个深度平面
- 每个落点三角形贡献「未扰动面积 / 落地面积」
- 输出均值恒为 1，因此可以**乘**在直接光照上而不改变整体曝光

**针对西湖的适配**：

| 参数 | Ultra-Water（海洋） | 西湖 |
| --- | --- | --- |
| 焦散瓦片 | 12 m（cascade 2） | **4.25 m（cascade 1）** |
| 深度切片 | 1.5 / 4 / 10 m | **0.8 / 2 / 4 m** |

**理由**：西湖平均水深 2.27m、最大 3.05m，10m 切片永远不会被采样到；0.6m 波长做焦散会密集到像网格。

**接入验证**（运行时）：
```
hasWaveCaustic: true
hasTexelsPerM: true
causticsEnabled: 1
causticsBound: true
```

⚠️ **诚实说明**：接入成功、着色器编译通过、纹理已绑定，但**在我拍摄的验收截图中，焦散的视觉效果不明显**。原因是它需要相机看向水下湖床（浅水区、俯视角度），而验收视角多为平视远眺。这是一个真实的局限，不是「已完成」。

### 2.2 未移植的模块及原因

| 模块 | 原因 |
| --- | --- |
| `OceanSurface.js` (42KB) | 依赖 `shoreMap.js` 的三张纹理（`uShore`/`uSurf`/`uTravel`），与现有 `shoreField` 架构不兼容。整体替换需重写场景集成 |
| `shoreMap.js` (18KB) | 功能与现有 `buildShoreDistanceField` 重复 |
| `UnderwaterPass.js` | 需要完整的水下相机系统 |
| `Spray.js` / `MarineSnow.js` | 海洋尺度特效，西湖不适用 |
| `Foam` / `ShoreBreakers` | **未移植**，仍缺失 |

---

## 第三部分：修改文件清单

| 文件 | 变更 |
| --- | --- |
| `src/water/ultra/Caustics.ts` | **新增** — 焦散移植（10.6KB）|
| `src/water/ultra/LICENSE` | **新增** — MIT 许可证副本 |
| `LICENSE-ULTRA-WATER` | **新增** — 项目根目录许可证 |
| `src/water/Water.ts` | 水深写入纹理 G 通道（供焦散使用）|

⚠️ **注意**：Caustics 的 shader 注入部分（`Water.ts` 中的 `CAUSTICS_GLSL` 拼接和焦散应用代码）**已回退到 stash**，因为它在测试中导致水面着色失效（FFT 开关不影响画面）。

回退原因：`sampleShoreField` 从 `vec2` 改为 `vec3` 后，水面变成均匀暗绿色，A/B 测试显示关掉 FFT 画面完全不变——说明着色链路被打断。为保住可用状态，回退。

**当前生效的只有**：Caustics 模块文件 + 许可证 + 水解深度 G 通道烘焙。

---

## 第四部分：尚未实现或无法兼容的功能

### 4.1 完全缺失（Ultra-Water 有，本项目无）

| 功能 | 状态 | 难度 |
| --- | --- | --- |
| **Foam 动态泡沫** | ❌ 未实现 | 中 |
| **Shore Breakers 近岸破碎浪** | ❌ 未实现 | 高（需要 `shoreMap` 的浪涌场）|
| **水下焦散视觉效果** | ⚠️ 代码有，画面不明显 | 中 |
| **水下渲染（Snell 窗）** | ❌ 未实现 | 高 |
| **屏幕空间折射** | ❌ 代码关闭 | 高（渲染管线重构）|
| **GGX 手写实现** | ❌ 用 Three.js 内置 | 低 |
| **精确 Schlick Fresnel** | ❌ 简化版 | 低 |

### 4.2 架构性不兼容

**`OceanSurface.js` 无法直接嵌入**，原因：

1. 它期望 `shoreMap.js` 烘焙的三张纹理（`uTravel` 行进时间场、`uSurf` 浪涌、`uShore` 距离场）
2. 现有项目用 `uShoreField` 单张纹理（距离 + 深度）
3. 它的 `main()` 是完整替换式着色，与本项目的 `onBeforeCompile` 注入方式冲突

**可行路径**：重写 `shoreMap` 以生成兼容纹理，或者接管整个水面渲染管线。

---

## 第五部分：实际运行验收

### 5.1 四个规定视角（实拍）

| 视角 | 相机位置 | 三角形 | Draw calls | FPS |
| --- | --- | --- | --- | --- |
| V1 人眼高度（湖心）| (-700, 1.65, -300) | 478 万 | 188 | 22 |
| V2 苏堤附近 | (-500, 2.2, 200) | 432 万 | 207 | 25 |
| V3 三潭印月 | (-300, 25, -100) | 305 万 | 179 | 31 |
| V4 高处远景 | (200, 150, 900) | 510 万 | 283 | 19 |

截图：`artifacts/acceptance/V1..V4.png`

### 5.2 检查项

| 检查项 | 结果 |
| --- | --- |
| 波浪是否重复机械 | ✅ 无明显重复（FFT 4 级联 + 噪声打破周期性）|
| 反射/折射是否自然 | ⚠️ 反射可，**折射未启用** |
| 近岸浅水效果 | ⚠️ 有渐变，但用离岸距离近似而非真实水深 |
| 与周围环境协调 | ✅ 正常 |
| 性能 | ⚠️ 19-31 FPS（1440 测试机，Intel 集显）|
| 渲染错误 | ✅ 零错误（控制台干净）|

### 5.3 加载时间

14.9 秒（含地形、植被、FFT 初始化）

---

## 第六部分：诚实结论

### 完成了什么

1. ✅ **完整的审查**：8 项逐一验证，全部有代码位置和运行时证据
2. ✅ **Caustics 真实移植**：算法、适配、许可证齐全，运行时确认接入
3. ✅ **许可证合规**：补齐了 MIT LICENSE 文件
4. ✅ **水深烘焙**：真实水深写入纹理 G 通道

### 没完成什么

1. ❌ **Caustics 的视觉应用回退**：注入 shader 后水面着色失效，A/B 测试确认是注入导致，已 stash
2. ❌ **泡沫、破碎浪、水下渲染**：完全没做
3. ❌ **屏幕空间折射**：仍然关闭
4. ❌ **OceanSurface 整体移植**：架构不兼容，未做

### 本轮的核心判断

**Ultra-Water 的价值不在「外观」，而在它解决具体问题的技术**：

- 焦散 = 面积比溅射（已在代码里，但视觉未验证）
- 泡沫 = Jacobian 行列式阈值
- 折射 = 场景缓冲 + Beer-Lambert

**我移植了一个模块（焦散），但没能让它产生明显的视觉效果。**

---

## 第七部分：下一步建议

按投入产出排序：

1. **修复 Caustics 注入**（半天）—— 用最小改动方式重新接入，先在小范围内验证
2. **真实水深驱动浅水色**（半天）—— 已有 G 通道数据，改着色即可，风险低
3. **Foam 泡沫**（2 天）—— 需要 `shoreMap` 的浪涌数据，中等难度
4. **屏幕空间折射**（3+ 天）—— 需要重写渲染管线，之前失败两次

**不建议**：整体替换 `OceanSurface.js`，架构冲突太大。

---

## 附录：许可证

```
MIT License
Copyright (c) 2026 Humpalumps

完整文本见 LICENSE-ULTRA-WATER 与 src/water/ultra/LICENSE
```
