# 西湖细节资产

Blender 5.3.1 参数化建模。leifeng.glb 是五层塔身，基座、室内和塔刹由 LeifengPagoda.ts 生成。grove.glb 提供山岩。forest.glb 提供七套近景树干和枝叶，包括两种柳树、两种松树、两种阔叶乔木和一种桃树。中远景沿用程序化简模，山坡林冠按地形三角形面积采样并按 640 米分区。树种与密度为视觉近似。山岩根据原地形高度和坡度布置，位置未经实地测绘。建筑尺寸沿用项目参数，细部为艺术近似。

材质参考 [中国国家博物馆对重建雷峰塔铜构件的介绍](https://www.chnmuseum.cn/zl/zlxw/202409/t20240918_270155.shtml)。

网页由 src/scene/DetailAssets.ts 绑定 public/textures/pbr 下的颜色、OpenGL 法线和粗糙度贴图。源文件为 Poly Haven 1K JPG，使用 Blender 重采样和压缩。[CC0 许可](https://polyhaven.com/license)

- [bark_willow](https://polyhaven.com/a/bark_willow)
- [forest_ground_04](https://polyhaven.com/a/forest_ground_04)
- [mossy_rock](https://polyhaven.com/a/mossy_rock)
- [granite_wall](https://polyhaven.com/a/granite_wall)
- [grey_plaster](https://polyhaven.com/a/grey_plaster)
- [metal_plate](https://polyhaven.com/a/metal_plate)

堤路使用 [Clean Asphalt](https://polyhaven.com/a/clean_asphalt) 的 1K 颜色、法线和粗糙度贴图（CC0），保留原始 JPG。

[杭州建筑和路网数据](../../docs/CITY.md) 保存在 hangzhou.json，源自 OpenStreetMap，遵循 ODbL 1.0。

## 重建近景森林

在仓库根目录用 Blender 后台运行 `blender --background --factory-startup --python-exit-code 1 --python tools/build-forest.py -- artifacts`。生成器会覆盖 `public/models/forest.glb` 并在 `artifacts` 保存可编辑的独立树木场景。阔叶树和桃树的叶片遮罩及法线在网页加载时绑定，Blender 预览与浏览器材质有差异。

使用 `node tools/verify-hill-surface.mjs` 检查森林和保俶塔的坡面取样。该检查覆盖山体重叠、被裁剪的三角面和斜坡插值。
