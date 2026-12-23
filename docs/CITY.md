# 杭州城市背景阶段存档

本轮工作暂停于本地分支 feat/lake-realism。已接入城市背景、湖滨天际线机位、堤路沥青材质、中远景树冠和湖滨补植。湖水和反射代码未改。已通过 TypeScript 检查和城市数据校验。最后一批树冠、补植和机位改动还未做画面验收。

## 数据和材质

[© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) 提供建筑轮廓和道路中心线。衍生数据库 public/models/hangzhou.json 随仓库按 ODbL 1.0 提供。10,793 个建筑要素中，288 个使用 OSM 高度，77 个按楼层换算，5 个参照公开资料，10,423 个估高。2,237 条道路记录的宽度按道路类别估算。立面、楼顶和双塔相对位置为近似表达。

参考资料包括[杭州大酒店和环球中心](https://hznews.hangzhou.com.cn/chengshi/content/2015-10/21/content_5953586.htm)、[杭州中心](https://hznews.hangzhou.com.cn/chengshi/content/2023-07/13/content_8578363.htm)、[来福士](https://www.capitaland.com/cn/zh/shop/malls-listing/rafflescityhangzhou-copy.html)和[国际会议中心](https://ori.hangzhou.com.cn/ornews/content/2011-04/27/content_3706829.htm)。沥青贴图来自 [Poly Haven Clean Asphalt](https://polyhaven.com/a/clean_asphalt)，CC0。

用 data/overpass.cjs 分别查询 data/q_city.overpassql、data/q_city_parts.overpassql、data/q_city_west.overpassql。按此顺序将三个响应文件路径传给 node tools/build-city.mjs 可重新生成数据，不带参数仅校验。当前响应在工作区 work 目录下，依次为 hz-osm.json、hzparts.json、hzwest.json。

## 继续时

1. 核对湖滨建筑立面、屋顶重复和远楼贴地，检查城市道路转弯接缝。已添加三角面采样选项，尚未在城市道路启用。
2. 运行 npm test 和 npm run build。将工作区 work/city.cjs 指向新构建的预览，检查新机位、切换后的视角恢复、苏堤路面、林冠和湖滨树列。现有 hz-*.jpg 仅为中间预览。
3. 完成验收后再推送功能分支。继续保持湖水不变。
