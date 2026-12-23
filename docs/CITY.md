# 杭州城市背景阶段存档

在机位栏选择「湖滨天际线」，从湖面向东看湖滨和钱江新城。该机位采用 24° 垂直视角，切回常规机位后恢复 60°。安全模式或城市数据未能加载时隐藏该机位。

## 数据和材质

[© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) 提供建筑轮廓和道路中心线。衍生数据库 public/models/hangzhou.json 随仓库按 ODbL 1.0 提供。10,793 个建筑要素中，288 个使用 OSM 高度，77 个按楼层换算，5 个参照公开资料，10,423 个估高。2,237 条道路记录优先使用标注宽度，其次按车道数或道路类别估算。立面、楼顶和双塔相对位置为近似表达。

参考资料包括[杭州大酒店和环球中心](https://hznews.hangzhou.com.cn/chengshi/content/2015-10/21/content_5953586.htm)、[杭州中心](https://hznews.hangzhou.com.cn/chengshi/content/2023-07/13/content_8578363.htm)、[来福士](https://www.capitaland.com/cn/zh/shop/malls-listing/rafflescityhangzhou-copy.html)和[国际会议中心](https://ori.hangzhou.com.cn/ornews/content/2011-04/27/content_3706829.htm)。沥青贴图来自 [Poly Haven Clean Asphalt](https://polyhaven.com/a/clean_asphalt)，CC0。

用 data/overpass.cjs 分别查询 data/q_city.overpassql、data/q_city_parts.overpassql、data/q_city_west.overpassql。按此顺序将三个响应文件路径传给 node tools/build-city.mjs 可重新生成数据，不带参数仅校验。

## 还原范围

楼体按地图轮廓生成，山区和水边会过滤部分要素。数据以湖滨、武林和钱江新城为重点，普通建筑覆盖不全，无法据此确定真实视线或精确楼高。杭州中心和来福士采用双塔简模，来福士两塔均按项目参考高度近似处理。树木沿岸线和路网布置，单株位置、树种和树高没有逐棵测绘。

道路贴合地形三角面，弯道共用边缘顶点。城市路网不含桥隧，苏堤、白堤和孤山路保留独立路面。城市建筑、道路和树冠可在浏览器内查看。
