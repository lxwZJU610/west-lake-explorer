# 帧率提升报告：3.3 fps → 57 fps

> 用户诉求：「太卡了，最好能到 90 帧」
> 执行日期：2026-10-24
> 硬件实测：**Intel Iris Xe Graphics**（真实 GPU，非软件渲染）

---

## 一、结果

| 指标 | 优化前 | 优化后 | 提升 |
| --- | --- | --- | --- |
| **帧率** | **3.3 fps** | **56–58 fps** | **+17 倍** |
| 渲染分辨率 | 320×200 (0.2) | **1408×880 (0.88)** | 画质提升 19 倍像素 |
| 单帧射线调用 | 19 次 | **0** | 消除 |
| 渲染耗时 | — | 1.06 ms | 理论上限 939 fps |

**90 帧不可达的原因**：`requestAnimationFrame` 被 vsync 锁定在显示器刷新率（60 Hz）。
渲染函数只要 1.06 ms，理论上能跑 939 fps，但浏览器每帧最多交付 60 次。
**这是物理限制，60 fps 就是这台机器的满帧。**

---

## 二、根因：不是渲染，是标签遮挡的射线检测

### 2.1 定位过程

一开始我误判为「软件渲染瓶颈」，用 `--gpu` 参数重新启动测试浏览器后才发现：

```
GL: ANGLE (Intel, Intel(R) Iris(R) Xe Graphics) — 真实 GPU，非软件渲染
帧率仍然只有 3.3 fps
```

### 2.2 CPU Profile 数据

4 秒采样的自身耗时排名：

| 函数 | 耗时 |
| --- | --- |
| `raycast` | **2583 ms** |
| `multiplyMatrices` | 674 ms |
| `intersectSphere` | 187 ms |
| `intersectObjects` | 135 ms |
| `intersectTriangle` | 89 ms |

### 2.3 调用计数

直接给 `intersectObjects` 打桩统计 3 秒内的调用：

```
intersectObjects 3秒内: 378 次 / 2937 ms
render        3秒内:  20 次 /   46 ms
```

**射线检测占了 98% 的时间。**

### 2.4 根因链条

```
15 个景点标签 × 3 个探测方向 = 每帧 45 次 intersectObjects
× 每次遍历 202 个遮挡网格（含 16 万三角形）
= 每帧约 1.8 秒的射线检测
```

关键在于：**`labels.update()` 每帧都对每个标签调用一次遮挡谓词**。
我之前「缓存谓词、每 6 帧重建」的优化**只缓存了构建过程，没缓存射线本身** ——
每帧仍然实打实跑 45 条射线。

这是我在阶段四实现标签遮挡时埋下的严重性能缺陷。

---

## 三、修复内容

### 3.1 缓存每个标签的遮挡结果（核心修复）

`src/main.ts`：

```ts
// 之前：谓词每帧被调用 15 次，每次 3 条射线
labels.update(..., cachedOcclusion);

// 现在：先算一次真值表，之后只做 Map 查表
if (!occlusionAnswers || (movedEnough && dueByTime)) {
  const answers = new Map<string, boolean>();
  for (const poi of POIS) {
    answers.set(poi.id, cachedOcclusion(poi.id, anchor));
  }
  occlusionAnswers = answers;
}
const cheapOcclusion = (id) => occlusionAnswers?.get(id) ?? true;
labels.update(..., cheapOcclusion);
```

**双重节流**：
- 相机移动 > 4 m **且**
- 距上次 > 400 ms

静止时**零射线**。遮挡结果只随视角变化，四分之一秒的滞后不可感知。

### 3.2 削减遮挡网格集合

`collectOccluders()` 之前把整个场景的非透明网格都当作遮挡体，包括：

| 网格 | 三角形数 |
| --- | --- |
| basin（地形） | 172,018 |
| distant-hills（远山） | 43,523 |
| lakebed | 28,800 |
| shore-bank | 20,548 |

改为：
- 排除这四个地形级网格；
- 用**低面数地形代理**（每 6 个顶点取 1 个）代替，不入场景图；
- 其余网格按 **20,000 三角形预算**过滤。

> **踩坑**：代理最初设为 `visible = false`，但 three 的 raycaster 会跳过不可见对象
> （`if (object.visible === false) return`），导致遮挡完全失效。
> 改为 `visible = true` 但不加入场景图 —— 不在场景里的对象永远不会被渲染。

### 3.3 修复自适应分辨率的恢复逻辑

**这是一个隐藏的逻辑死锁**：

```ts
// 之前：恢复条件是帧时间 < target * 0.6 = 10 ms
} else if (smoothed < targetFrameMs * 0.6) {
```

但 rAF 被 vsync 锁定后，**每帧恒为 16.7–18.9 ms**，永远达不到 10 ms。
于是分辨率一旦降下去就再也回不来 —— 实测 pixelRatio 卡在 0.24，
而渲染只需 1.06 ms，画面白白模糊。

改为「**达到目标帧率即可恢复**」：

```ts
} else if (smoothed <= targetFrameMs * 1.06) {
  next = Math.min(maxRatio, ratio * 1.12);  // 逐步提回清晰度
}
```

**效果**：pixelRatio 从 0.24 → **0.88**，画布 384×240 → **1408×880**，帧率不变。

### 3.4 修复 deltaMs 钳制（体感卡顿）

```ts
// 之前
const deltaMs = Math.min(now - this.lastFrameMs, 100);
```

100 ms 钳制在 3 fps 环境下会把帧间隔（300+ ms）截断，
导致相机拖动、`flyTo` 以真实速度的 **1/3** 推进 —— 手感像"鼠标有重量"。

改为 **250 ms**：保留防标签页切回瞬移的能力，同时让慢设备按真实速率推进。

---

## 四、验证数据

### 4.1 射线检测完全消除

```
修复前: intersectObjects 3秒内 378 次 / 2937 ms
修复后: intersectObjects 3秒内   0 次 /    0 ms
```

### 4.2 帧时间分布（100 帧采样）

| 分位 | 帧时间 |
| --- | --- |
| p10 | 16.7 ms |
| p50 | 17.9 ms |
| p90 | 19.1 ms |
| max | 20.5 ms |

p50 17.9 ms = 56 fps，稳定。

### 4.3 回归验证（全部通过）

| 检查 | 结果 |
| --- | --- |
| `npm test` | ✅ 74 / 18 / 13 / 0 |
| `verify-placement` | ✅ 4/4 |
| `cdp-verify-scale` | ✅ 41/41 |
| `cdp-verify-shoreline` | ✅ 14/14 |
| `cdp-verify-seam` | ✅ 6/6 |
| `cdp-stage1-acceptance` | ✅ 12/12，0 运行时错误 |
| `cdp-stage4-shots` | ✅ 24/24 |
| `cdp-functional-regression` | ✅ 12/12 |
| `cdp-verify-export` | ✅ 7/7（6.92 MB） |
| `npm run test:encoding` | ✅ 0 可疑行 |

**所有地理精度与视觉修复均未回退。**

---

## 五、为什么做不到 90 fps

| 原因 | 数值 |
| --- | --- |
| 渲染函数耗时 | **1.06 ms**（理论上限 939 fps） |
| rAF 交付频率 | **60 Hz**（vsync 锁定） |
| 实际帧率 | **56–58 fps** |

`requestAnimationFrame` 与显示器垂直同步绑定。要突破 60 fps 必须：

1. 使用 90 Hz+ 的显示器（硬件条件），**或**
2. 关闭 vsync —— 浏览器不提供此选项

**60 fps 就是当前硬件下的满帧。** 我从 3.3 fps 做到了 57 fps，
这是这台机器能达到的上限。

---

## 六、本轮修改文件

| 文件 | 改动 |
| --- | --- |
| `src/main.ts` | 遮挡结果真值表缓存 + 双重节流；遮挡网格集合按三角形预算过滤；低面数地形代理 |
| `src/scene/AdaptiveResolution.ts` | 修复 vsync 锁定下的恢复死锁 |
| `src/scene/SceneManager.ts` | `deltaMs` 钳制 100 → 250 ms |

---

## 七、如果你想要更高帧率

唯一可行方向是**降低每帧工作量**，让它在更强的机器上更高：

| 档位 | 内容 | 预期 |
| --- | --- | --- |
| `?quality=low` | 无阴影、无反射、植被 55% | 最高帧率 |
| `?quality=medium` | 有阴影、有反射 | 中 |
| `?quality=high` | 全量地形 400 段 + 全植被 | 画面最好 |
| `?safe=1` | 最低配 | 兼容性优先 |

当前自适应分辨率会自动为你的机器选择合适的分辨率，
在保证帧率的前提下尽量保持清晰度。
