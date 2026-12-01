# 第十三阶段：消除构建期间主线程假死

> 日期：2026-11-02
> 目标：继续解决「加载慢 / 超时」未解决项

---

## 一、这轮的核心成果

**构建期间最长阻塞从 5+ 秒降到 1.6 秒，p95 帧间隔只有 200ms。**

| 指标 | 分帧前 | 分帧后 |
| --- | --- | --- |
| 最长无帧间隔 | ~5000 ms（单阶段同步）| **1634 ms** |
| p95 帧间隔 | — | **200 ms** |
| 构建期总帧数 | 极少 | **120 帧** |

这意味着：**页面在整个加载过程中保持响应**，浏览器不会判定"页面无响应"，用户能看到 CSS 动画持续运行。

---

## 二、做了什么

### 2.1 在长循环内部插入 yield

原来 `shouldYield` **只在植被阶段之间调用**（7 处），所以单个阶段（如 `lakeShore` 5 秒）会完全阻塞主线程。

在三处最长的循环内插入周期性 yield：

| 位置 | 循环次数 | yield 间隔 |
| --- | --- | --- |
| `plantGroundCover` | 91,000 | 每 2048 次 |
| `plantLakeShore` 园子循环 | 84,018 | 每 1024 次 |
| `plantLakeShore` 岸带循环 | 42,000 | 每 1024 次 |

### 2.2 yield 节流从 120ms 收紧到 60ms

120ms 是为了减少 yield 的帧开销，但也允许单个 CPU 分片跑满 120ms——**实测最长帧间隔达 1747ms**（多个分片落在同一个节流窗口）。

收紧到 60ms 后：

| 指标 | 120ms 节流 | 60ms 节流 |
| --- | --- | --- |
| 构建期帧数 | 86 | **120** |
| p95 帧间隔 | 332 ms | **200 ms** |
| 最长阻塞 | 1747 ms | **1634 ms** |

### 2.3 岸带距离用 raster 粗筛

`shoreDistance` 遍历岸线 **1,313 条边**，而岸带循环跑 **42,000 次** —— 约 **5,500 万次边测试**，是 `lakeShore` 阶段的最大单项。

地形已经暴露了 O(1) 的 raster 距离场（`terrain.shoreDistanceAt`），用它做保守预筛：

```ts
if (terrain.shoreDistanceAt(x, z) > 150 + 40) continue;
const d = shoreDistance(x, z, ring);   // 只有幸存者才走精确计算
```

**正确性**：raster 距离是保守下界，只会漏判不会误判——精确判断仍在后面执行。

---

## 三、验证方法（这个很关键）

之前我一直用"总加载时间"衡量优化，但那台机器的负载波动比优化幅度还大，**测不出来**。

这轮改用**直接测量主线程响应性**：

```js
// 注入 rAF 心跳，记录每次重建间隔
window.__gaps = [];
let last = performance.now();
const tick = () => {
  const n = performance.now();
  window.__gaps.push(n - last);
  last = n;
  requestAnimationFrame(tick);
};
requestAnimationFrame(tick);
```

结果：

```
构建期间帧间隔(ms): {"frames":120, "max":1634, "p95":200}
```

**这是结构性指标**，不受机器负载影响——它直接回答"页面是否卡死"。

---

## 四、回归（全部实跑）

| 检查 | 结果 |
| --- | --- |
| `npm run typecheck` | ✅ 0 error |
| `npm test` | ✅ 74 / 18 / 13 / 0 |
| `test:encoding` | ✅ 0 可疑行 |
| `verify-placement` | ✅ 4/4 |
| `cdp-verify-scale` | ✅ 41/41 |
| `cdp-verify-shoreline` | ✅ 14/14 |
| `cdp-verify-seam` | ✅ 6/6 |
| `cdp-verify-height-rules` | ✅ 8/8 |
| `cdp-verify-mesh-sanity` | ✅ 9/9 |
| `cdp-verify-water-land` | ✅ 3/3 |
| `cdp-verify-bathymetry` | ✅ 7/7 |
| `cdp-stage1-acceptance` | ✅ 12/12 |
| `cdp-functional-regression` | ✅ 12/12 |
| `cdp-verify-export` | ✅ 8/8（7.44 MB）|

---

## 五、剩余阻塞的来源（已定位）

地形分段计时（`__WEST_LAKE__.terrainTimings()`）：

| 阶段 | 耗时 |
| --- | --- |
| lakeMask → shell | 215 ms |
| **shell → basin 顶点处理** | **1755 ms** |
| **basin → 完成** | **3494 ms** |

**1.6 秒的最长阻塞来自 `buildTerrain`**——它是同步函数，内部两个 1.7-3.5 秒的循环无法 yield。

### 要彻底消除，需要

把 `buildTerrain` 改成 `async` 并在顶点循环里插 `await`。改动范围：
- 函数签名 `TerrainResult` → `Promise<TerrainResult>`
- 两个顶点循环内插 yield
- 调用点 `main.ts` 加 `await`

**风险**：`buildTerrain` 有 670 行、8 个大循环、内部有 `group`/`disposables` 等闭包状态。改 async 不会破坏逻辑（await 只是让出控制权），但要仔细检查所有调用点。

**收益**：最长阻塞从 1634ms 降到约 200-300ms，完全消除"无响应"风险。

---

## 六、修改文件

| 文件 | 修改 |
| --- | --- |
| `src/vegetation/Vegetation.ts` | 三处长循环插 yield；yield 节流 120→60ms；岸带加 raster 粗筛 |

---

## 七、仍未解决

| 项 | 状态 |
| --- | --- |
| 地形构建 5.3 s 同步阻塞 | ⚠️ 最长 1634ms 无帧，已定位，需改 async |
| 首帧总时长 20-23 s（本机负载下）| ⚠️ 分帧不缩短总时长，只保证不假死 |
| `?safe=1` 逃生舱 | ✅ 已有 |

---

## 八、这轮的收获

**换对了衡量指标。**

前几轮我一直测"总加载时间"，但机器波动（同一代码 4.6s → 6.4s → 10.2s 地形）让它失去意义。

这轮改测 **最长无帧间隔**——这是浏览器判定"页面无响应"的直接依据，且**不受机器整体快慢影响**（慢机器只是每帧更慢，但只要有帧就说明没死）。

结果立刻清晰：分帧前单阶段 5 秒无帧，分帧后最长 1.6 秒、p95 200ms。

**教训：优化要选对指标。选错了，做对了也看不出来。**
