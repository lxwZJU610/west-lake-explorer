# 映波桥步行高度阶段报告

## 基线与复现

远端 main 经 fetch 确认为 b079c4cfc7006ed43b776a936b7b8e1ba1ce811a。独立工作树 outputs/bridge-walk 位于 fix/bridge-walk-height。原 feat/cozywater-spike 的 e8702cd 和未提交的 src/main.ts、src/vegetation/Vegetation.ts 均保留，未引入该分支的桥头、岸线或其他改动。

先在 99ceada 用 GLTFLoader 读取真实映波桥，按场景变换对桥体垂直投射射线。地理查询在 (27.255, 1449.72) 返回 true。旧 minimumHeight 以零覆盖桥面，最低视点只有 1.65 m。中心接缝处命中 3.56 m，加眼高得到 5.21 m。连续铺装采样为 3.60 m，修复后视点 5.25 m。测试容差 5 cm，实差 4 cm，避免逐缝下沉。

## 修复与覆盖

修复提交 4137bd1ca83691087d287a0877a828076e5c4bd2。WalkableSurface.ts 按桥面、堤面与草岸实际三角形、非水域地形顺序查询，开放水域和超出场景范围返回 null。地理水域独立保留。二维契约表示上层可行走表面，不提供桥下穿行模式。ViewConstraints.ts 保留无命中时的相机安全高度及障碍物约束，CameraRig.ts 的目标点使用相同契约。main.ts 仅替换采样接线。未改场景资产、湖水、天气、植被、UI 或材质。

本机 npm run typecheck、npm test、npm run build 通过。tools/verify-bridge-walk.mjs 已纳入 npm test。覆盖真实 GLB 和程序桥几何、两侧内外、两个桥端的平面堤面夹具、地理水域与桥面共存、开放水域、普通陆地、越界、非法输入及障碍物。程序桥以生成的铺装网格射线为参照。地形高度使用固定夹具。分支和 PR 校验在 .github/workflows/verify.yml 中只做 npm ci、测试与构建，未更改 Pages 工作流。

## Chrome 实机复测

中画质 1440×900，沿各自实际桥轴由 -12 m 至 +12 m，每 0.1 m 读取一次实际相机 floorAt，共 241 点。两端为 4.05 m。导入桥中心 5.25 m，相邻最大高差 0.0212 m。主动阻断 GLB 请求后，程序桥沿用旧中心 (22.02, 1436.12)，中心 5.45 m，相邻最大高差 0.0695 m。两条路线均无空命中。按采样高度定位相机复查画面，每条路线保留三个机位。工作区 acceptance 目录中有 walk-route.cjs、walk-model.json、walk-fallback.json、对应 JPG、bridge-walk-red.log、walk-test.log 和 walk-build.log。

未验收原生手动操控、全湖其他桥逐座路线、帧时间和远程 CI。离线 npm ci 未完成，已停止，使用相同锁文件对应的现有本地依赖副本验证。未推送或部署。

## 风险与回滚

每次构建场景缓存静态堤面三角形及包围盒。查询开销随三角形数量线性增长，包围盒外跳过精确相交。若堤面以后动态移动需重建缓存。未做性能基准。默认程序桥与导入桥的位置差异仍在，未移动模型。

回滚可直接使用未改动的 main 工作树版本，或在本修复分支依次 git revert 4137bd1 和 git revert 99ceada。两步完成后重跑 npm test 与 npm run build，原苏堤工作树无需操作。
