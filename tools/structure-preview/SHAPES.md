# 建筑构件和微型方块

[返回工作台](README.md) · [投影和 GT 输入](IMPORT.md) · [工程及视图](EXCHANGE.md)

打开独立页，在左上角导入或拖入投影。单击构件查看所属格、朝向和子材料，按住 Alt 单击可跳过玻璃。空洞可以直接点穿。单层截图和三维预览使用同一份形状数据。切片放大后按当前投影方向显示轮廓，每格不足 4 像素时用材料色标记格位。

## 支持范围

| 输入 | 处理方式 |
| --- | --- |
| 原版楼梯 | 读取四向、上下半、直梯、内外左右转角。缺少转角时检查前后楼梯和挡住转角的平行楼梯 |
| 原版台阶 | 底部、顶部、双层，以及旧版 `Data` 的材质和高低位。双层沿用整格合并 |
| 玻璃板、染色玻璃板 | 按四边状态连接，推断时检查同类、玻璃、实心相邻面等。孤立的旧版板是十字，现代板是中柱。提供原版贴图时顶底面取两像素宽的玻璃板边缘 |
| 栅栏、栅栏门 | 木材和下界砖分别判断连接。门按朝向、打开状态和入墙状态展开。栏杆用可见高度 |
| 铁栏杆 | 使用玻璃板式连接和 2/16 格厚度近似原版的薄片 |
| ForgeMultipart 1.7.18 | 读取 `savedMultipart.parts`，支持面板、空心面板、角块、边条、中柱，以及多件同格时的让位和交叠裁切 |
| LittleTiles 1.6.67 | 读取 `tilesCount`、`t0` 等记录。支持多盒、变色、旧式盒、柱、楔形、圆弧、三角、转角、变形盒、反切和复合裁切。按静态存档姿态展示 |
| ArchitectureCraft 1.12.19 | 建筑师锯台构件。读取 `Shape`、`side`、`turn`、`offsetX`、`Disconnected` 和主副材料。屋面、屋脊、屋谷及多段坡面按参数生成。窗框检查四邻和对角。立柱、拱顶、扶手等使用本机模型，左右偏移随局部轴变换 |

坐标为 X 朝东、Y 朝上、Z 朝南。原版优先采用明确保存的 `facing`、`half`、`shape`、`type`、`open`、`in_wall` 和方向布尔值，明确的 `false` 有效。缺省项结合旧版元数据与可见邻格推断。隐去部件、切走一半或切换等级时只重算推断项。旋转组之间不会相互连成同一构件。旧版文件按 1.7.10 行为处理。无法从一个缺省的新式名称推断所有第三方方块的坚固面规则。

## 从本机打包

仅生成原色斜面和微块时无需客户端。需要模型库、玻璃板边缘和其他原版贴图时，把 `MC_JAR` 指向原版 1.7.10 客户端 JAR，`ARCHITECTURE_JAR` 指向对应模组 JAR。两者均可选。示例使用 Python 3.10+ 和 Node.js 22+。

```powershell
python -B -X utf8 agent.py hall.schematic --vanilla-jar $env:MC_JAR --architecture-jar $env:ARCHITECTURE_JAR -o out/hall.html --save-structure out/hall.json
python -B -X utf8 agent.py hall.litematic --architecture-jar $env:ARCHITECTURE_JAR -o out/hall-lite.html
```

只读指定的 JAR、结构输入和工具源码。原版 PNG 白名单与 `assets/architecturecraft/models/shape/*.objson` 会随独立页携带，拖入下一份投影时也能使用。打开页面无需游戏或本机路径。生成器不执行 JAR 或存档里的代码。工程、结构导出保留当前结构可能用到的模型和贴图，单页分享还会携带整套导入资源。转发前请确认资源的使用权限。源码仓库不包含游戏贴图、模组模型和测试投影。

## 投影和结构数据

- 在 MCEdit / Schematica、Litematica 及 Sponge 的数据中读取 `TileEntities` 或 `BlockEntities`。支持 `x/y/z`、`Pos`、`TileNBT` 和 Sponge 3 的 `Data` 包装。先取各分区最小角，再叠加局部位置与整体平移。多区重叠时只保留最后一个实际占格区域的方块实体。
- 没有方块实体或模型资源时，已知载体会保留整格并提示。只有数字 ID 且没有映射、没有识别标记时无法判定原模组。已知的微型方块和窗框只保留重建所需的几何信息，不会把容器物品、命令、实体列表或其他原始 NBT 复制进工程。
- 用料按原始格计数。多件共格仍计一格。非独立占格的子材料在配色表标为「子材」。旧稿对照会检查同一载体的形状、方位和子材料变化。视图只保存观察状态。要带走形状和模型，请保存工程或分享单页。
- 结构 JSON、CSV 映射或 GT 调色板可在材料上填写 `block`、`meta` 或 `properties`。只有涂色和材料名时保留整格。无可用贴图时以对应材料的纯色预览。

以下为楼梯材料和复合构件的局部示例。所有坐标以所属格的最小角为零，一格为 16。盒子的前六项为起止坐标，三角形的前九项为按右手系向外绕序的三个顶点。末尾可放一个材料键，省略时取本格材料。盒子重叠时先列出的优先。

```json
{
  "name": "构件",
  "parts": [{"name": "主体"}],
  "materials": {
    "wood": {"name": "橡木阶", "color": "#b39262", "block": "minecraft:oak_stairs",
             "properties": {"facing": "east", "half": "top", "shape": "inner_left"}},
    "frame": {"name": "横梁", "color": "#b29055",
              "geometry": {"boxes": [[0, 0, 0, 16, 2, 16], [6, 2, 6, 10, 16, 10, "wood"]]}}
  },
  "boxes": [[0, 0, 0, 1, 1, 1, "wood", 0, 1], [1, 0, 0, 1, 1, 1, "frame", 0, 1]]
}
```

同种载体的每一格也可有不同内部结构。顶层 `shapeTemplates` 为形状数组，`shapeCells` 的每项是绝对模型坐标 `[x,y,z,模板下标]`，从 0 开始编号，每个坐标须落在一个已定义的实体格内且只能出现一次。稀疏指定优先于材料上的 `geometry`。建筑师参数示例为 `{"kind":"architecture","shape":0,"side":0,"turn":1,"base":"wood","secondary":"frame","hasSecondary":true}`。主副材质键引用同一份材料表。角度为安装面内的四分之一圈，`offset` 单位为 1/16 格，`disconnected` 的六个位依次代表下、上、北、南、西、东。带资源的工程还有 `architecture.version=1` 与按模型名索引的 `architecture.models`，一般由导入器填写。

## 性能与边界

普通整格仍走原来的合并面。同形状和材料的构件共用顶点，每个实例占两个 32 位字，包含格位、部件和接触面信息。软件渲染先估计每个屏幕小区可能经过的深度，再检查射线实际命中的三角面和透明层。跨出所属格的几何使用三角形绘制和深度拾取，仍选中原格。独立页内部可把大量模板坐标压成 `VSC1`，导出 JSON 时恢复普通数组。

- 立方体的遮挡和拼接需保留开口后方的实体面。绘制统计分别列出整格合并矩形与异形三角面，三角面数为剔除前的实例总量。视角变化不重建几何。
- 净空、材料连通和裸露检查仍按原格计算，不用于判断两个微件能否嵌合。切面选择的是一整层所属格。斜面的贴图按主法线投影，和游戏的模型 UV、环境光、特效可能有差别。
- 第三方管件改变的空心孔径使用常规 8/16。未知 Multipart 插件不执行，部分可识别时保留已识别部件。Forge 材料名结尾的 `_1` 至 `_15` 按原版元数据后缀读取。LittleTiles 不模拟结构门动画、嵌套方块实体渲染或材料迁移。
- 单个方块实体列表最多 262,144 项，NBT 标签总预算 500 万个。每份结构最多 65,535 个形状模板。单个模板最多 8,192 个盒和 65,536 个输入三角形，盒并集另有坐标压缩与合并面上限。不同模板的共享网格累计最多 300 万顶点。复杂建筑可分区导出。其余限制见[导入容量](IMPORT.md#容量与复测)。

## 验证

以下命令都在本工具目录执行。设置 `ARCHITECTURE_JAR` 时，建筑师测试还会用 Python 和 JDK 的 `javap` 读取本地模型与屋顶绘制指令。浏览器测试需要 Playwright 和 Chromium，可用 `CHROME_PATH` 指定浏览器。最后一条可传入带有异形构件的本工具离线页，检查真实的文件选择、浏览器后台解析、切片、保存、重开和坏数据回滚。

```powershell
node shape-vanilla-test.cjs
node shape-boxes-test.cjs
node shape-forge-test.cjs
node shape-little-test.cjs
node shape-architecture-test.cjs
node shape-import-test.cjs
node shape-test.cjs
node grid-ray-test.cjs
python -B -X utf8 -m unittest -v test_shape_data test_station_shapes
node shape-browser-test.cjs out/station-shapes.html
```
