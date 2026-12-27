# 小瀛洲北部样板

基于 fec0904。地形与植被落点在 3a60426、5a75301，建筑和桥面在 3cde5eb、63efe80。独立检查运行 `node tools/verify-xiaoying.mjs`，另运行 `npm test` 和 `npm run build`。

## 坐标与来源

场景为米制，X 向东、Z 向南，水面 Y=0。建模局部原点为场景 (203.416, 531.57)，约东经 120.1405135、北纬 30.2412168。地图数据 © [OpenStreetMap 贡献者](https://www.openstreetmap.org/copyright)，ODbL。曲桥取自 [89568414](https://www.openstreetmap.org/way/89568414) 和 [30086293](https://www.openstreetmap.org/way/30086293)，北岸与敞轩轮廓参考 [331627807](https://www.openstreetmap.org/way/331627807) 和 [30086294](https://www.openstreetmap.org/way/30086294)。对照 [Esri World Imagery](https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9)、[博物馆资料](https://www.sohu.com/a/218866733_99956795)、[敞轩记载](https://www.sohu.com/a/241959968_99956795)、[曲桥与亭实拍](https://commons.wikimedia.org/wiki/Category:Tingting_Pavilion)和[匾额记录](https://blog.sina.com.cn/s/blog_520b11410102xjkp.html)。未打包卫星图或实拍作为贴图。

局部 X/Z 的拟合中心如下。精度限于公开影像、轮廓和文字，不能作为测绘成果。

|建筑|X / Z（米）|证据边界|
|---|---|---|
|先贤祠正殿|60.06 / −135.01|北岸建筑轮廓，轴线约南偏西 21°，与山门分界推定|
|山门|63.9 / −144.65|北侧入口推定|
|敞轩|45.4 / −104.24|水上独立轮廓，轴线与主殿存在偏移|
|开网亭|25.46 / −96.68|西侧桥弯三角平面，距地图兴趣点约 5 米|
|亭亭亭|56.575 / −79.09|东段长跨中点推定，四角起翘与石座参考实拍|

## 维护与限制

- `src/terrain/Xiaoyingzhou.ts` 使用已有内外环以及南部小岛轮廓。北部新桥通过 `xiaoying-north-deck` 复用步行三角形查询，桥下仍属水域。岛岸为估算高度。完整南北交通与其他建筑不在本样板内。
- `src/buildings/Xiao*.ts` 生成两档共材质网格和静态桥面，按相机距离切换。柱网、檐高、匾文排印、石栏、鹤饰与坡度为近似值。非现场复刻。
- 山门轴线与桥头设植被避让。原来散布在实心岛面的树木改种在剩余陆面。未调整画质系统、水面或镜像。正面近景柳冠绘制量明显增加，恢复内湖后 GPU 预算也需重新评估。
- 本地 2K 中档，映波桥键鼠路线 P95 73.2 → 73.2 ms，敞轩横移 P95 48.5 → 58.2 ms。尚未达到稳定 30 FPS。不要据此将样板作为已验收的发布版本。
