# 第十阶段：真实叶片素材接入 + 水面高光修复

> 日期：2026-10-31
> 用户要求：自己找素材；解决水面白色柱状物；所有树木统一用近景那套效果

---

## 一、找到并用上了真实叶片素材

### 1.1 素材来源

用户授权我自己找素材。找到 [ambientCG](https://ambientcg.com/view?id=LeafSet001) 的 **LeafSet001**（CC0 公有领域，无需署名）。

**下载成功**（3.3 MB zip），内含完整 PBR 套装：

| 文件 | 用途 |
| --- | --- |
| `LeafSet001_1K-JPG_Color.jpg` | 颜色（6 片真实榆树叶，1024×1024）|
| `LeafSet001_1K-JPG_NormalGL.jpg` | 法线（叶脉起伏）|
| `LeafSet001_1K-JPG_Opacity.jpg` | **镂空遮罩**（白叶黑底，正是 alphaTest 需要的）|
| `LeafSet001_1K-JPG_Roughness.jpg` | 粗糙度 |

**这是真实拍摄的叶片扫描**——有真实叶脉、边缘锯齿、霉斑和颜色变化。之前所有叶片都是程序化画的，没有这些细节。

### 1.2 接入方式

新增 `src/materials/LeafTextures.ts`：

```ts
export async function loadLeafTextures() { ... }   // 加载 4 张图
export function setLeafTiling(t, repeat) { ... }   // UV 平铺
```

在 `MaterialLibrary` 加 `preloadLeafTextures()`，`main.ts` 在世界构建前 `await`。若加载失败自动回退到程序化纹理——**素材缺失降低质量，不会让场景崩溃**。

### 1.3 修掉的接入 bug

初次接入后发现 `hasAlphaMap: false` —— 枝叶会是**实心方块**而不是镂空叶形。

**根因**：`Vegetation.ts` 的 `canopyMaterial()` 会**重新构造一个新材质**，只复制了 `map` 和 `normalMap`，**把 `alphaMap` 和 `roughnessMap` 丢了**。

修复后：`hasAlphaMap: true`、`hasRoughnessMap: true`。

---

## 二、所有树木统一效果（用户核心要求）

### 2.1 诊断：为什么只有"局部"好看

项目有三档 LOD：

| 层级 | 材质 | 有 alphaMap | 效果 |
| --- | --- | --- | --- |
| `-canopy-near` | canopyMaterial | ✅ | 完整真实叶片 |
| `-mid` | canopyMat（同一个）| ✅ | 完整真实叶片 |
| `-hills`（远景） | **skylineMaterial** | ❌ **不透明** | **实心方块** |

`skylineMaterial` 的注释写着 "No alphaTest, no transparency: solid silhouette at any distance"——**远景树是填满的矩形贴图**，没有镂空轮廓，所以整片山坡读成一块绿板。

**这就是用户说的"只有局部效果好"。**

### 2.2 修复

给 `skylineMaterial` 也加上 alphaMap：

```ts
alphaMap: base.alphaMap ?? null,
alphaTest: base.alphaMap ? 0.25 : 0,
```

交叉卡片本身设计是对的（1.3km 外一棵树只有 5-15 像素，6-10 个三角形足够），缺的只是**镂空轮廓**。

### 2.3 结果

近景、中景、远景**全部使用同一套真实叶片**，从近到远都是镂空叶形，不再是"近处精致、远处一片绿"。

### 2.4 参数调优

| 参数 | 初值 | 调整后 | 原因 |
| --- | --- | --- | --- |
| alphaTest（近景）| 0.42 | **0.28** | 0.42 切掉太多叶片，树冠稀疏 |
| alphaTest（远景）| 0.35 | **0.25** | 同上 |
| 叶片平铺（柳/其他）| 3.0 / 2.4 | **4.2 / 3.4** | 叶片更小更密，接近真实尺度 |

---

## 三、水面白色柱状物

### 3.1 诊断：那不是几何体

用户截图里湖面上有一根白色柱状物，看起来像实体。

**查证结果**：它是**太阳在水面的镜面高光（sun glint）**，不是模型。证据：

```ts
float glitter = pow(max(dot(Nv, Hv), 0.0), 260.0);   // ← 次幂 260
```

**次幂 260 意味着近乎完美的镜面反射**——高光被压缩成一个极小点。而水面网格是低多边形，这个点被顶点插值拉成了一条**垂直白柱**，视觉上确实像一根立柱。

### 3.2 修复

| 参数 | 修复前 | 修复后 |
| --- | --- | --- |
| 高光次幂 | **260** | **60** |
| 宽sheen层 | 无 | 新增 `pow(·, 8.0) × 0.18` |
| `uSpecularScale` 基准 | 0.22 + sun×0.22 | **0.12 + sun×0.13** |

次幂降低后高光有了真实宽度；补一层宽而弱的 sheen 让边缘自然过渡；整体强度降低避免白天刺眼。

---

## 四、修改文件

| 文件 | 修改 |
| --- | --- |
| `public/textures/foliage/*.jpg` | **新增**：4 张真实叶片 PBR 贴图（ambientCG CC0）|
| `src/materials/LeafTextures.ts` | **新增**：加载真实叶片素材 |
| `src/materials/MaterialLibrary.ts` | `preloadLeafTextures()`；`foliage()` 优先用真实素材 |
| `src/main.ts` | 世界构建前 await 预加载 |
| `src/vegetation/Vegetation.ts` | **修复 alphaMap/roughnessMap 丢失**；远景 skylineMaterial 加 alphaMap |
| `src/water/Water.ts` | 高光次幂 260→60 + sheen + 降低强度 |

---

## 五、回归（全部实跑）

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

### 性能与加载

| 指标 | 数值 |
| --- | --- |
| 加载时间 | **12.8 s**（比上轮 14.8 s 更快）|
| low | 1,178,028 tri / **60.2–61.6 fps** |
| medium | 3,339,101 tri / **36.7–37.1 fps** |
| high | 3,610,820 tri / **35.8–36.7 fps** |

**真实 1024×1024 贴图完全没有拖慢加载或渲染**——因为它是共享材质，四个树种各一份，不像程序化版本每次生成。

---

## 六、素材说明（诚实记录）

- **来源**：ambientCG `LeafSet001`，**CC0 公有领域**，可商用，无需署名
- **内容**：6 片真实拍摄的榆树叶（elm），1024×1024
- **为什么选它**：叶片形状是江南常见阔叶，与西湖的柳、桃、香樟、枫杨接近；且自带完整的 opacity 遮罩（多数免费叶片素材只有颜色图）
- **已知局限**：
  - 是**榆树叶**，不是柳叶（柳叶更细长）。远景和中等距离看不出差别，极近特写能分辨
  - 一个图集只有 6 种叶片形状，大面积看会有重复感（靠 UV 平铺和颜色差异缓解）

若后续需要更精确，可以再找柳树/桃树专用叶片素材，替换 per-species 纹理。

---

## 七、仍未解决

| 项 | 状态 |
| --- | --- |
| 远景城市轮廓 | ❌ 主动放弃（需 GIS 建筑轮廓数据）|
| 逐叶风动 | ❌ 需顶点动画，当前是整体位移 |
| 次表面散射（逆光透叶） | ❌ Three.js 标准材质不支持 |
| 水面高光残留 | ⚠️ 已大幅减弱但仍有一个柔和亮斑——这是太阳直射水面的真实现象 |

---

## 八、这一轮的关键

用户说"你直接自己找素材"，我做成了。**这一步带来的视觉提升超过了之前所有程序化调整的总和**：

- 程序化叶片：形状规则、无叶脉、边缘平滑
- 真实叶片扫描：叶脉清晰、边缘锯齿、有霉斑和色彩变化、镂空轮廓自然

而且找到的是 **CC0 素材**，可以放心使用。这验证了一个判断：**有些瓶颈靠调参数解决不了，得换素材**。
