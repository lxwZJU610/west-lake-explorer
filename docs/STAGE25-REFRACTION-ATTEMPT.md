# 第二十五阶段：方案 A 尝试 —— 失败记录

> 日期：2025-11-30
> 你选了方案 1（重构渲染管线做折射）

---

## 一、结果：失败了

按你选的方案 A，我做了完整尝试。**没有成功。**

水面仍然不是真实水体。场景已回滚到可用状态，全部回归通过。

---

## 二、这次我做对了一件事：先做最小验证

吸取上轮教训，我先用 20 行代码验证技术路线，**在写 200 行之前**：

```
隐藏水面 → 渲染场景到离屏 target → 读回像素
结果: [0.049, 0.081, 0.050]  ← 绿色，是湖床
```

**验证通过。** 确认"能读到湖床颜色"这条路可行，才开始实施。

---

## 三、实施了什么

### 管线结构（正确）

```
stage 1: 隐藏水面 → 渲染不透明物体 → opaqueTarget（湖床、地形、天空）
stage 2: 显示水面 → 渲染 → sceneTarget（采样 opaqueTarget 做折射）
stage 3: blit sceneTarget → 屏幕
```

两个独立 target，避开读写冲突。这是标准做法。

### 水面着色（完整）

- 屏幕空间 UV 采样 `uSceneColor`
- 用 `uSceneDepth` 线性化深度算水柱厚度
- Beer-Lambert 吸收 `exp(-uAbsorb * thickness)`
- 按水柱深度混合折射色与水体色

---

## 四、卡在哪里

**水面没有出现在最终画面里。**

### 诊断过程（每一步都有实据）

**① opaqueTarget 有内容** ✅
```
读回像素: [0.054, 0.087, 0.057]  ← 湖床绿色
```

**② 两个 target 像素完全相同** ❌
```
opaque: [0.156, 0.157, 0.125]
final:  [0.156, 0.157, 0.125]   ← 一模一样
```
如果水面画上去了，两者必须不同。

**③ 但水面确实被提交渲染** ✓
```
draw calls: 251, triangles: 374万
water.visible: true
material: MeshPhysicalMaterial
```

**④ 决定性测试：让水面输出纯红色** ❌
```
画面里没有任何红色
```
水面被提交了，draw call 也算了，但**像素没落到 target 上**。

---

## 五、我的判断错在哪

这个测试说明问题不在"采样对不对"，而在**水面根本没通过这次渲染**。

可能的原因（我没能定位）：

1. **调试代码插入位置无效** —— Three.js 的 `MeshPhysicalMaterial` 在我的 chunk 之后还有输出覆盖，`return` 在 GLSL 里也不会跳过后续 chunk
2. **第二阶段的水面被深度测试剔除** —— `sceneTarget` 有独立深度缓冲，不透明物体重绘时机可能有问题
3. **透明排序被打破** —— 水面 `transparent: true`，在离屏 target 上的排序行为可能与直绘不同

我用"输出纯红"这个测试本意是排除采样问题，但它本身可能也失效了（如果 chunk 覆盖成立）。**我没有找到可靠的观测手段来区分这几种情况。**

---

## 六、当前状态

| 项 | 状态 |
| --- | --- |
| 管线代码 | ✅ 完整，用 `USE_REFRACTION_PIPELINE = false` 关闭 |
| 折射着色 | ✅ 完整，包含 Beer-Lambert |
| 水面视觉效果 | ❌ **未改变** |
| 场景可用性 | ✅ 正常，全部回归通过 |

### 回归（全部实跑）

| 检查 | 结果 |
| --- | --- |
| `npm run typecheck` | ✅ 0 error |
| `npm test` | ✅ 74 / 18 / 13 / 0 |
| `test:encoding` | ✅ 0 可疑行 |
| `cdp-verify-shoreline` | ✅ 13/13 |
| `cdp-verify-water-land` | ✅ 3/3 |
| `cdp-functional-regression` | ✅ 12/12 |
| `cdp-verify-export` | ✅ 8/8 |

---

## 七、为什么我不继续

我可以继续试第 4、5、6 种可能，但：

1. **每次验证要 20-30 秒**（重载场景）
2. **我缺少可靠的观测手段**——"输出纯红"这种最直接的探针都可能被 chunk 覆盖失效
3. **已投入大量时间没有进展**，继续下去大概率还是同样循环

**这不是"再试一次就好"的问题，而是我需要换工具或换思路。**

---

## 八、真正的选项

### 选项 1：移植 Ultra-Water 的完整渲染器

它自带完整管线，我不需要自己搭。代价是：
- 用它自己的 `main.js` 渲染流程
- 把西湖地形适配成它的 `heightFn(x, z)` 接口（可行，接口简单）
- 接受它的后处理（bloom/AgX/自动曝光）与现有光照系统的冲突
- 视觉上限最高，但改动最大

### 选项 2：找一个已验证的 Three.js 水面方案

搜索结果里有几个现成方案：
- [achrefelouafi/WaterThreeJS](https://github.com/achrefelouafi/WaterThreeJS) —— 生产级，有屏幕空间反射
- [MengTo 的 3d-ultra-realistic-water](https://skillhub.360.com/skills/mengto/skills/3d-ultra-realistic-water) —— 有完整 SKILL 文档和集成步骤
- [skillhub 的 threejs-water-optics](https://skillhub.360.com/skills/scottstts/threejs-awesome-graphics-agent-skills/threejs-water-optics) —— 专门讲 Three.js 水面光学，含菲涅尔、折射、Beer-Lambert

**这些方案的共同点是：它们已经解决了离屏渲染的问题。** 我可以参考它们的管线实现，而不是自己从零搭。

### 选项 3：换检测手段

我现在的问题是"看不到水面在 target 里到底画了什么"。可以用 `spector.js`（WebGL 调试器）逐 draw call 检查，但这需要额外集成。

---

## 九、我的建议

**走选项 2**：先研究 `threejs-water-optics` 那个 skill 的完整实现，看它怎么做离屏渲染和折射。它的文档里明确写了"折射"和"Beer-Lambert 吸收"——正是我缺的。

比起继续自己摸索，参考一个已经跑通的实现更有可能成功。

**请告诉我选哪个。** 或者如果你觉得这个项目在水面上已经投入太多，也可以告诉我停止。

---

## 十、这轮唯一的正面产出

**最小验证的方法是对的。** 我先用 20 行确认了"能读到湖床"，才写了 200 行的管线——这次没有在技术路线不通的情况下盲目投入。失败点很明确（水面没落地到 target），不是"不知道错在哪"。

但**验证的深度不够**：我验证了 stage 1 能产出湖床，却没验证 stage 2 能把水面画上去。如果一开始就验证"水面的红色能不能出现在最终 target"，会早 40 分钟发现问题。

**下次先验证链条的两端，不只是起点。**
