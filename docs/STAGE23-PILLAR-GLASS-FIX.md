# 第二十三阶段：柱子伪影、玻璃感、几何块

> 日期：2026-11-30
> 用户反馈：水面有个柱子、镜像玻璃感、不真实

---

## 一、柱子与灰色块：polygonOffset 过冲

### 诊断

用户图里的"柱子"有明暗条纹、垂直贯穿；我自己复现时看到的是**画面下方一块灰色矩形**。

两者是同一个 bug 的不同视角表现。

排除过程：
- 水面包围盒：y 全为 0，无异常顶点
- 退化三角形：0 个
- 最长边：22.3 m（正常）
- 三角形质量：min 0.05 / max 22.3，无超标

几何完全正常。所以是**深度偏移**问题。

### 根因

```ts
material.polygonOffset = true;
material.polygonOffsetFactor = -2;
material.polygonOffsetUnits = -4;
```

**polygon offset 的单位是深度斜率**，偏移量随多边形与视线的夹角放大。而波浪位移在顶点着色器里做了，近处三角形被倾斜得很陡——`-2/-4` 的偏移把整片三角形推到湖床前面，渲染成不透明的平板。

这就是"柱子"（垂直视角下被拉伸的三角形）和"灰色矩形"（俯视下的平板）。

### 修复

```ts
material.polygonOffsetFactor = -1;
material.polygonOffsetUnits = -1;
```

一个单位足够在水线处赢得深度测试，又不会把位移后的几何拖过湖床。

**修复后灰色块/柱子完全消失。**

---

## 二、玻璃感：缺失次表面散射

### 根因

玻璃只反射。水还会让光**进入水体**，在悬浮颗粒上散射后从别的方向出来。这个项之前完全不存在。

所以无论怎么调反射参数，水面都只是"反射的东西"——那是玻璃的定义，不是水的定义。

### 修复

新增次表面散射项：

```glsl
vec3 sunW = normalize(uSunDirection);
float sunTowardView = clamp(dot(-Vv.xyz, sunW), 0.0, 1.0);
float backLit = pow(sunTowardView, 3.0);
float crestSide = clamp(1.0 - abs(dot(Nv, sunW)), 0.0, 1.0);
// 浑浊湖水散射的是青绿色，不是白色
vec3 scatterTint = vec3(0.16, 0.34, 0.26);
gl_FragColor.rgb += scatterTint * backLit * (0.35 + crestSide * 0.9) * 0.85;
```

- `backLit` 在太阳与视线相对时最强（逆光透水）
- `crestSide` 让波峰侧面散射更明显（光学路径最短）
- 色调是青绿而非白，因为西湖是浑浊水体

---

## 三、几何块：位移采样超出网格能力

### 根因

`fftHeight()` 采样了全部 3 个位移级联，包括 **0.6 m 波长**的那层。

而网格边长是 **8 m**。0.6 m 的波长意味着**每 13 个三角形才有一个采样点**——相邻顶点会落在波峰的两侧，几何无法表达，于是撕裂成硬边块。

### 修复

几何位移只用能被网格解析的级联：

```glsl
// 只取 30 m 和 4.25 m 两级
h += texture2D(uFftDisp0, uv0).y;
h += texture2D(uFftDisp1, uv1).y;
```

0.6 m 和 0.105 m 两级**继续驱动法线**（`fftNormalFrag` 逐像素采样，没有这个限制）。

---

## 四、配套调整

| 项 | 前 | 后 | 理由 |
| --- | --- | --- | --- |
| `uFftAmplitude` | 3.0 | **1.2** | 3 倍把 0.3 m 湖浪吹到 1.3 m，8 m 网格跟不上，产生玻璃块 |
| `uFftNormalScale` | 2.6 | **3.4** | 几何振幅降下来后，细节改由法线承担 |

**核心转变**：真实水面的"水感"来自**法线细节打碎反射**，不是来自大幅几何起伏。几何起伏太大反而像玻璃块。

---

## 五、回归（全部实跑）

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

## 六、修改文件

| 文件 | 修改 |
| --- | --- |
| `src/water/Water.ts` | polygonOffset -2/-4 → -1/-1；新增次表面散射；几何位移只用长波级联；振幅 3.0→1.2；法线增益 2.6→3.4 |

---

## 七、这轮的教训

**几何本身没问题，不代表显示没问题。**

我先查了包围盒、退化三角形、边长质量——全部正常，于是以为可以排除几何方向。但"柱子"和"灰块"确实来自几何——只不过不是几何**数据**有问题，而是**深度偏移**让正确的几何显示到了错误的位置。

**下一个怀疑对象，应该是"几何是怎么被画的"，而不只是"几何本身对不对"。**
