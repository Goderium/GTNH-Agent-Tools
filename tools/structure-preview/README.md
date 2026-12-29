# GTNH 多方块结构预览工作台

直接导入 Minecraft 建筑投影和 GT 多方块结构，从同一份场景生成离线单页和对话内嵌预览。可旋转整机、逐层查格、对照旧稿、检查转动净空，也可把机位和机械时刻交给离屏渲染。工具只读取传入的数据、指定的结构解析脚本和随附适配表，写入指定的 HTML、JSON 或浏览器下载文件，无需运行游戏、Blockbench 或本地服务器。

## 快速开始

拿到独立页后，双击打开，点击「导入文件」或拖入投影、GT 结构、工程或视图。复制来的 GT 结构数组用「粘贴与设置」。浏览器需支持 WebGL 2、CompressionStream 与 DecompressionStream。解析和渲染都在本机完成，无需安装 Python、Node.js 或启动服务。

从源码打包需要 Python 3.10+，使用标准库。命令行直接读投影、GT 资源或打包原版贴图库时另需 Node.js 22+，不用装 npm 依赖。在本目录执行以下命令。

```powershell
python -B -X utf8 agent.py examples/press.json -o out/index.html --fragment out/press-inline.html
```

双击 `out/index.html`。内嵌片段交给 Codex 的可视化入口。源文件 `viewer.html` 是打包模板。随附的[小型压机](examples/press.json)是手写的合成样例，含 74 个实体格、18 个净空格、1 个控制器和一个近景机位。

- `.litematic`、`.schematic`、`.schem`、StructureLib 数组、STAR / STRG 二进制与配套 ZIP 共用[导入入口](IMPORT.md)。独立页可在读取时取消。已加载的投影会加入左上角列表，可和内置样例来回切换。导入不会覆盖原文件。
- 可按顺序传入多个场景文件，左上角切换机器。标准输出返回单行 JSON，含各等级实体格数、全等级包围盒、提示和输出文件名（不含目录）。省略所有输出参数只校验数据。
- 页面和片段使用 `.html`，视图、结构和工程使用 `.json`。已有文件默认保留，重生成时可指定 `--force`。内嵌片段限 1 MB，超出时分组生成。独立页没有这项限制。
- 楼梯、台阶、玻璃板、铁栏杆、栅栏、栅栏门及三类模组构件可显示实际轮廓。参见[异形方块](SHAPES.md)，包括朝向、邻接推断、方块实体、资源打包、适用版本和降级行为。
- 单击查格，坐标按静止结构显示，有主机时同时显示相对偏移 Δ。普通点击选到玻璃或框架，按 Alt 点击或开启「穿透选格」可跳过护面。双击聚焦，拖动旋转，右键或 Shift 拖动平移，滚轮缩放，支持双指操作。复位恢复整机视角。切换等级保留相机和隐藏状态。
- 勾选部件控制可见性，独显后用「全部显示」恢复。按 X、Y、Z 轴剖切保留坐标小于等于滑块值的格位，旋转部件使用原始格坐标。尺寸按当前可见包围盒计算，用料包括可见部件内部的实体格，排除空气、玩家和特效。
- 静态场景可切换「日光」和「展示光」，「亮度」可调 50%–130%。新导入的建筑投影和默认贴图模式的静态结构使用日光。展示光保留原先的方向光和随镜头补光，在 100% 时可对照旧版。两种模式共用亮度设置，保存视图、工程和分享页会记录选择。动态机器沿用专用效果。
- 日光按可见结构计算。上方和四周视为室外，玻璃可透光，屋顶遮挡直射天光，萤石、火把和常见灯源会照亮周围。半空间剖切或隐藏屋顶后会重新采光，移动相机、单层翻页和调亮度复用光照数据。每格用一个字节分别存天光与方块光，构建时有临时队列。设备纹理容量不足时回退到展示光。日光按整格估算遮挡和光源，部分斜面、台阶和微块可能漏光或挡光过多。没有投影外的地形、天气、游戏亮度曲线和光影包。单层材料图仍用原色。
- 「关闭光效」放在视口旁。关闭后使用原色或原贴图，停用方向光、接触阴影、边线与颗粒明暗、自发光、光晕和脉冲光效。保留透明度、切面、辅助标记和机械运动。再次开启恢复原有光晕和特效分项。切换普通结构时沿用开关，加载保存的视图或工程时优先恢复其中的设置。
- 暂停冻结预览时钟。待机保持回转，关机先收尾再减速。编辑「机械秒」只改变运动时刻，拖动明灭进度只改变相位，两者都会暂停。短配方来单可接续当前轮次。「装配原位」临时把各组还原到静止格。可选跟随某一组，双击活动格也会跟随。
- 独立页「更多导出」可存 PNG，配置导出时长的动画还可存 GIF。PNG 保存当前三维帧。GIF 采用当前镜头和可见部件，以连续加工、20 帧/秒、长边至多 800 像素采样。可取消，结束后恢复原时钟。两者均排除界面、截面线框、差异标记、坐标轴和选中高亮。

## 截面、旧稿与检查

可以先用随附的合成双转子试用一遍。生成的页面停在指定机位和相位，右侧为观察窗所在一层。命令中的示例均为手写合成数据。

```powershell
python -B -X utf8 agent.py examples/turbine.csv --mapping examples/turbine.mapping.json --view examples/turbine.view.json --section examples/turbine.section.json -o out/section.html
python -B -X utf8 agent.py examples/demo-arm.json -o out/dial.html
python -B -X utf8 agent.py examples/sweep.json -o out/clearance.html
```

1. **单层截面**　先在整机点选，再点「单层截面」。拖动三维视口边上的层号可移动半透明切面，旁边按静止装配坐标正投影。可切换 X、Y、Z，用滚轮、加减按钮、滑块或输入整数直达层号。数字是模型轴坐标，可为负。点击选格，双击转局部。画布聚焦后，方向键移动，Page Up / Down 翻层。局部显示 15 格跨度附近，整层显示全范围。统计覆盖当前等级可见部件的整层，单独列出净空。转动时只有三维格跟着机器走，单层始终表示原始格。要核对 X/Z 切面时可先点「装配原位」。

   **右键拖动二维切片** 可平移局部或整层，三维机位、选格与层号保持不变。拖动中按 Esc 取消。翻层和按住回看沿用偏移，保存视图或工程也会记住。点「局部」以选格为中心，点「整层」恢复全范围，换轴时也会重置平移。
2. **半空间剖切**　保留原来的 ≤ 滑块。可直接从半空间打开同层的正投影，关闭单层后恢复上一次半空间。单层浏览期间三维保留整机，方便确定层位。
3. **版本对照**　「载入旧稿」可直接选另一份投影、GT 结构、内嵌贴图的结构或完整工程。也可在多场景页面选一个版本作对照，或打包时传 `--compare old.json`。按住「按住回看」看旧稿，松开回到当前版，键盘空格也可用。勾选「切版锁定视图」后，左上角换版沿用当前世界机位、姿态、选格与截面。对照方向为旧稿到当前版。两份结构必须在同一模型坐标系下。
4. **逐格差异**　对所选等级的完整装配做增删、换材、换部件检查，含隐藏部件和明确要求的空气。材料按键比较，部件优先按 id。调色、同名材料的图片变化、运动参数变化不计为换材。同格两项都变时按换材计一次，并展示前后部件。三维最多标前 4,096 格，计数、逐格前进后退和单层标记仍按全部差异处理。
5. **几何检查**　展开侧栏「几何检查」，显式运行「旋转净空」或选择材料后运行「连通与裸露」。两项都检查本级完整装配，忽略界面隐藏和剖切。结果可跳到相应格位。转臂合成样例的支座与转臂在第 1 秒、+90° 重合。

净空以完整单位立方体计算，玻璃和框架也占一格。绕同一 Y 轴、相对角速度非零时，用半径和高度区间求全周期最近间距，按可复现的角度用分离轴检验正体积交叠。异轴和锁相只给包络下界，最多取 512 对同层候选，按最快组每 5° 采一圈。界面只把确实穿入的样例标为相撞。接触或保守范围相交但未确认时显示待复核。净空角度统一按 +X 转向 +Z 标注。

材料检查按装配位置和六个面判断，跨部件相连。零邻居为孤点，单邻居为端点。空格和显式空气均算裸露，其他材料和玻璃能遮盖。列出所有数量和每类前 8 个定位点。是否允许断开由设计者判断。

## 保存与重放

| 入口 | 内容 | 用途 |
| --- | --- | --- |
| 保存视图 | 单机分级、有效世界机位、画幅、隐藏标识、剖切、选格、机械秒、明灭相位和显示选项 | 导入当前或新版结构，或与原结构一起交给离屏工具 |
| 保存工程 | 当前一台机器的全等级结构、内嵌贴图、CTM、锚点、运动、命名视角和当前视图 | 新开页面点「导入文件」，或再次用 agent.py 打包 |
| 更多导出 → 结构 JSON | 不带当前视图的原始结构格式，贴图已内嵌 | 编辑数据、作为旧稿或供其他工具读取 |
| 更多导出 → 分享单页 HTML | 当前一台机器和当前视图，包含完整工作台 | 双击即开，不附带其他机型或对照稿 |

保存与导出在独立页提供。独立页和内嵌预览都可导入投影、GT 资源、结构、工程、视图和单层小样。含相对图片路径的结构先用命令行打包。视图在导入后停在指定帧，可继续播放。带画幅的机位按原宽高比显示，点画幅按钮回到窗口自适应。无法识别的文件保留原场景，版本变化和缺项会给出提示。

```powershell
python -B -X utf8 agent.py examples/turbine.csv --mapping examples/turbine.mapping.json --view examples/turbine.view.json --save-structure out/rig.json --save-view out/camera.json --save-project out/rig.project.json
python -B -X utf8 agent.py out/rig.project.json -o out/reopened.html
python -B -X utf8 agent.py out/rig.json --view out/camera.json --compare previous.json -o out/compare.html
```

最后一条中的 previous.json 替换为同坐标系的旧稿。多输入时命令行的视图和 JSON 输出针对第一台。参见[交换格式](EXCHANGE.md)和[CSV 映射](TABULAR.md)。

## 配色与贴图

- 视角旁可切换「纯色」和「已有贴图」。没有图片时只显示可用模式。
- 在「纯色」下展开「用料与配色」，点击色块单独修改本场景的一种材料。「重置配色」清除本场景的调整。同一页面内切换机器保留配色，操作不会改写输入文件。视图和工程保存配色覆盖，PNG 和 GIF 沿用当前模式。
- 「已有贴图」在每格重复采样图像。实心材料缺图或透明区域用底色。玻璃、框架和不透明度小于 1 的材料保留背后实体面，纹理透明像素透空，没图的框架显示边框。支持单独覆盖六面。切换显示模式不重建几何。
- 独立页可在「材质表面」选择材料、表面类型和不透明度，点「应用到工程」后重新构建遮挡。该改动属于结构，保存工程、结构 JSON 或分享单页时会保留。输入字段为 `surface` 取 solid、glass、frame，`opacity` 为 0–1，玻璃默认 0.32，其他类型默认 1。多层异色透明使用按光学厚度加权的近似混合，未模拟折射、动态贴图或游戏着色器。
- 对带透明通道的玻璃贴图，用 `"surface":"glass","opacity":1` 沿用图片本身的透明度。远处缩小采样时按透明度预乘颜色，减少透明边缘发黑。玻璃还可设置 `"cullSame":true`，省去同一运动组内、材料键相同的相邻玻璃之间的接触面。默认关闭。不同玻璃之间和窗后的实体面仍保留。
- 场景 JSON 的材料或导入调色板中可给出 `texture` 和 `faces`。方向为 east、west、up、down、south、north，按模型坐标指定。单面优先于默认纹理。示例 `{"name":"机壳","color":"#728394","texture":"tiles/side.png","faces":{"up":"tiles/top.png"}}`。
- 使用场景或调色板所在目录下的相对 PNG 路径，或内嵌 `data:image/png;base64,...`。图像需为边长最多 2048 像素的正方形。已提供的路径无法读取时打包会报错，未提供图片的材料保留纯色。可用正整数 `tiles` 指定每边平铺格数，取左上第一格。每场景最多 255 个图层，每层上传分辨率上限 128 像素。默认只打包输入中列出的图片。显式传 `--vanilla-jar` 可为当前和后续投影附带本机 1.7.10 的静态方块贴图，缺图仍用纯色。

### Compact CTM 对照

在场景 JSON 顶层配置一组 `compact`，并给要一起替换的材料加 `"compact": true`。下例的五个文件来自同一种连接纹理，按 0 到 4 顺序排列，使用同尺寸、边长为偶数的正方形 PNG。可选 `initialStyle` 设为 `compact` 时默认开启连接，`initialView` 可填命名视角。机位可用 `minTier` 限制最低等级。

```json
{
  "compact": {
    "name": "无菌温室机械方块", "label": "温室",
    "tiles": ["ctm/0.png", "ctm/1.png", "ctm/2.png", "ctm/3.png", "ctm/4.png"]
  },
  "initialStyle": "compact"
}
```

- 「温室 · 单块」重复 0 号图，「温室 · CTM」按每个面周围八格选择四角。「已有贴图」恢复原材料。选中信息和用料随替换切换。替换不写回原结构。
- 对应 `method=compact`、`faces=all`、`connect=tile`、默认 `innerSeams=false`。预览用同一替换组表示同一图标，固定件与转动件分开判断。隐藏和剖切后重算邻接，镜头变化和转动不重算。不读取任意 properties、覆盖表或其他 CTM 方法。
- 加载时由 5 张 PNG 拼出 47 个面纹图层，计入 255 层上限。各面的连接结果随几何批次上传。相同部件与材料只有在连接结果一致时才合并矩形。

## 输入

### 建筑投影和 GT 数据

```powershell
python -B -X utf8 agent.py station.litematic --vanilla-jar "$env:MC_JAR" -o out/station-lit.html
python -B -X utf8 agent.py house.schematic --save-structure out/house.json -o out/house.html
python -B -X utf8 agent.py Machine.java --array shapeMain --front north -o out/shape.html
python -B -X utf8 agent.py star_that_never_was.bin.gz star_rings.bin.gz -o out/star.html
```

上面用的是示例文件名。将 `MC_JAR` 指向本机 1.7.10 客户端 JAR，或省略 `--vanilla-jar` 使用颜色。多分区、旧版高位编号、材料与方向映射、GT 字符语义和格式限制见[导入说明](IMPORT.md)。

### 场景 JSON

参考 [examples/press.json](examples/press.json)。每行 `boxes` 形如 `[x,y,z,宽,高,深,材料键,部件下标,起始等级]`。

- XYZ 是最小一格的中心坐标，Y 向上，宽高深沿正轴展开。三轴坐标均在 −32768 至 32767 内。尺寸为正整数，单场景最多 200 万格，四周加一格边界后的总体积最多 3200 万格。重叠格直接报错。
- `materials` 按键给出 `name`、`color`（#RRGGBB），可选 `glow`（0 至 1）或 `air: true`。未登记的格位跳过。部件 `parts` 从 0 编号，至少提供名称。跨版本使用时为每个部件提供稳定的字符串 `id`，否则按唯一名称匹配。单个场景最多 2,047 种材料状态、255 个部件。贴图层数另计。
- `tiers` 按顺序给等级名称，默认只有整机。起始等级从 1 编号，之后的等级继承这一格。若高等级要替换或删除旧格，分别打包成两个场景。
- `front` 取 north、east、south、west，默认 north（−Z）。可选 `controller` 为一级实体格，`player` 为站位足点。相机 `yaw`、`pitch` 以弧度计。`views` 中每项含 `name`、`target`、`span`、`yaw`、`pitch`。span 表示短边视野格数。
- 可选 `animation` 使用 `pivot` 指定轴心，`period` 指定绕 Y 轴一圈的秒数，`parts` 中标记 `rotor: true` 的部件同步旋转。命名视角可设 `follow: true`。明灭周期 `cycle`、升降速时长 `ramp`、短配方时长 `short`、初相 `initial` 默认分别为 6、1.2、0.5、0 秒。可用 `durations` 指定 GIF 时长列表，各项为 1 到 120 的整数秒。
- 需要独立转动时，定义 `animation.groups`，每组设置 id、name、pivot、degreesPerSecond 和可选 offsetDeg。部件通过 `motion` 引用该组，命名机位的 `follow` 可写组 id。正角从 +X 转向 +Z，角速度可为负。只有同一刚体内的格位才会互相挡面或连接 CTM。旧版 rotor 组保留 id 为 rotor，不能作为新组 id。自定义锚点放在 `anchors` 字典，见[双转子映射](examples/turbine.mapping.json)。
- [合成仪表](examples/demo-arm.json)在 animation 中设 `"effect":"pulse"`，按 cycle 周期在轴心显示脉冲光，owner 指定可控制光效可见性的部件下标。材料的 signal 可取 pulse、panel 或 speed，分别对应周期亮度、加工状态与转速。

### 逐格 TSV 与 StructureLib

```powershell
python -B -X utf8 agent.py voxels.tsv --layout layout.json --palette palette.json -o out/model.html
python -B -X utf8 agent.py Machine.java --scripts $scripts --array shapeMain --order bc --front north -o out/main.html
```

- TSV 使用 x、y、z，另有 block 或 registry 和 item_meta（优先使用非空 block_meta）。part 可选。材料键取 block 或 `registry:meta`。布局 JSON 可给 controller、front、air。调色板 JSON 以材料键映射到 name 和 color。仓口约束和配方不参与预览。
- 不传 `--scripts` 时，命令行和页面用同一个静态数组解析器。传了该参数的 `.java` 和 `.txt` 走既有 Python 兼容路径。`$scripts` 指向含 `import_structurelib.py` 的受信任目录，直接调用其中的 read_shape 和 decode_shape。只读一片静态数组或独立初始化式。transpose 使用 bc，直接传数组用 cb。缺少主机时传 `--offset A B C`。空格跳过，`-` 为默认隐藏的空气，`+` 为非空气占位，`~` 为主机。调色板按字符映射。多片结构先在已有装配工具中解析为逐格数据。
- 不执行 Java 动态表达式、游戏内成形规则或模组渲染器。真实机器输入、生成页和测试记录保存在仓库外或忽略的 out 目录。

## 百万格建筑

用[云穹总站生成器](examples/station.py)生成一座 301 × 199 × 315 的车站，含 100 万个实体格、14 个部件和 6 个命名机位。可从「云穹全景」切到「中央拱门」「雨棚与列车」和「桥下拱廊」看近景。默认窗芯用纯色，测试透明材质时可在「材质表面」把「蜜色窗芯」改成玻璃。生成器只创建新文件。

```powershell
python -B -X utf8 examples/station.py -o out/station.json
python -B -X utf8 agent.py out/station.json -o out/station.html
```

### 给车站换原版方块

将 `MC_JAR` 环境变量指向本机 Minecraft 1.7.10 客户端 JAR。运行[换材脚本](examples/station_vanilla.py)生成普通玻璃和黄色染色玻璃两份结构。脚本只读指定归档里的 16 × 16 方块 PNG，不运行客户端。脚本不会补图或覆盖已有 JSON。贴图随生成的结构和页面一起保存，打开时无需客户端。

```powershell
python -B -X utf8 examples/station_vanilla.py out/station.json --jar "$env:MC_JAR" --glass clear -o out/station-vanilla.json
python -B -X utf8 examples/station_vanilla.py out/station.json --jar "$env:MC_JAR" --glass yellow -o out/station-yellow.json
python -B -X utf8 agent.py out/station-vanilla.json out/station-yellow.json out/station.json -o out/station-vanilla.html
```

两版保留原坐标、部件、材料键和原来的 6 个机位。另加「侧廊拱窗」「钟塔窗格」两个近景。13 种材料全部使用方块贴图，石英块、錾制石英块和砂岩分别指定顶底面。列车、侧廊、天窗、正门和钟塔共 12,384 格蜜色窗芯换成玻璃。选格时按住 Alt 可穿过窗户。左上角换场景可切回原版纯色车站。只切换视口的「纯色」会保留当前玻璃的表面属性。

### 异形车站

从上一步生成的原版玻璃车站开始。[构件转换脚本](examples/station_shapes.py)保留 100 万个格位和 14 个部件，为 74,532 格换上异形几何。可用 `MC_JAR` 提供橡木和玻璃板边缘贴图，用 `ARCHITECTURE_JAR` 为后续拖入的建筑携带建筑师模型库。坡瓦由程序生成，不依赖模型库。

```powershell
python -B -X utf8 examples/station_shapes.py out/station-vanilla.json --jar $env:MC_JAR -o out/station-shapes.json
python -B -X utf8 agent.py out/station-shapes.json out/station-vanilla.json --vanilla-jar $env:MC_JAR --architecture-jar $env:ARCHITECTURE_JAR -o out/station-shapes.html
```

「迎宾石阶」「外檐花栏」「金笼灯柱」「东穹坡瓦」「挑檐与站台」是新增的近看机位。灯柱和镂空花格采用手写局部几何。三个模组的方块实体导入另有[真实格式的合成测试](shape-import-test.cjs)。对照测试时可以将两份 JSON 各自打包为单独页面，使用相同机位和拖动参数。

### 测速和压力样例

**双击页面后点视口下方的「试转测速」**。超过 5 万格的静态结构会显示此按钮。预热后按当前机位和拖动画质试转约 3 秒，再回到原机位。可随时停止，操作视口也会中断试转。展开「部件 → 绘制统计」查看绘制方式、分辨率、帧率和第 95 百分位帧间隔。帧率受浏览器和屏幕刷新率限制。比较绘制方式时保持窗口、视角和部件一致，关闭「拖动加速」可使用相同的完整画幅。

[压力样例](examples/face_load.py)每列含 1 万个实体格，可指定 1 到 200 列。下列五个场景合在一页，左上角切换。样例文件的规则性有利于压缩，实际建筑的文件大小取决于格位与材料分布。

```powershell
python -B -X utf8 examples/face_load.py solid -o out/solid.json
python -B -X utf8 examples/face_load.py lines -o out/lines.json
python -B -X utf8 examples/face_load.py points -o out/points.json
python -B -X utf8 examples/face_load.py points --columns 200 -o out/limit.json
python -B -X utf8 agent.py out/station.json out/solid.json out/lines.json out/points.json out/limit.json -o out/architecture-bench.html
```

| 场景 | 实体格 | 外露的单位面 | 合并后矩形 |
| --- | ---: | ---: | ---: |
| 云穹总站 | 1,000,000 | 2,239,616 | 864,896 |
| 云穹总站 · 原版贴图及玻璃 | 1,000,000 | 2,258,519 | 872,082 |
| 实心体 | 1,000,000 | 60,000 | 6 |
| 相邻格交替换色的独立线梁 | 1,000,000 | 4,020,000 | 4,020,000 |
| 互不接触的格子 | 1,000,000 | 6,000,000 | 6,000,000 |
| 互不接触的格子 | 2,000,000 | 12,000,000 | 12,000,000 |

可以直接使用投影、结构、工程或表格。整份游戏存档请先选区导出投影。单场景最多 200 万格，带一格边界的包围盒最多 3200 万格。长距离稀疏建筑可能先遇到体积限制。两版对照需同时保留两份数据。可按街区分别生成页面，或按楼层、建筑和装饰划分部件以便隐藏。

## 性能与验证

页面将同列连续、同材质、同部件、同等级的格位打包为区间，按需解压当前场景和选定的对照稿。旧页面的数据段仍可解码，结构和工程 JSON 仍用 `boxes`。一次遍历处理六个法线方向，剔除遮挡面并合并同部件同材质的共面矩形。部件、等级、空气、半空间或遮挡类型变化会重建几何。旋转、移动机位和单层翻页不重建三维网格。暂停和静态场景空闲时停止绘制。

- **合并面** 按运动组和朝向分批，仅提交朝向相机的矩形。静态纯色实体拖动时简化着色，保留全部可见几何。透明累计通道只绘制护面。
- **体素投射** 每个像素沿射线查找首个实体，同时记录前方的玻璃和框架，在一次绘制中按贴图透明度合成。只有命中透明面的像素需要附加记录。每条射线最多记录 32 层透明面。附加记录最多 2,097,152 个，还受显卡纹理尺寸限制。超过限制或显示玩家参照时，透明表面自动改用合并面绘制，保留全部层。此方式仍需 WebGL 2，适合软件渲染下的静态高面数场景。局部接触阴影和棱边取样可能与合并面略有差异。
- **自动** 检测到软件渲染且合并后达到 18,000 个等效矩形时（每两个异形三角面折算一个矩形），对符合条件的静态场景启用体素投射。浏览器可能隐藏驱动信息，可手动切换。动画沿用合并面。静态选格沿射线直接查格，运动场景使用随部件姿态变换的拾取通道。
- 超过 5 万格时「拖动加速」把交互期间的长边限制在 1100 像素，体素投射限制在 480 像素，临时关闭面纹和光晕，停止操作 160 毫秒后恢复。侧栏的几何构建与提交耗时不含 GPU 完成绘制的等待时间。

需要批量复测时，用 Node.js 22+、Playwright 和可用的 Chromium 执行下列命令。只传入受信任的本地独立页，脚本会执行其中的 JavaScript。每个输入只测打开时的场景，请分别打包。标准输出每行一条 JSON。

```powershell
node benchmark.cjs out/station.html
$env:PREVIEW_SOFTWARE='1'
$env:PREVIEW_FULL='1'
node benchmark.cjs out/station.html
Remove-Item Env:PREVIEW_SOFTWARE,Env:PREVIEW_FULL
```

`PREVIEW_SOFTWARE=1` 强制 SwiftShader，`PREVIEW_FULL=1` 关闭拖动加速，`PREVIEW_LIGHTING=0` 关闭光效，`PREVIEW_LIGHTING=1` 开启光效。光效与机位覆盖都在首帧读回后应用，比较全画幅光效时同时设 `PREVIEW_FULL=1`。`PREVIEW_PATH` 可取 `auto`、`mesh` 或 `grid`。`ORBIT_FRAMES` 默认 90，至少 10。`ORBIT_ONLY=1` 只测起始机位，`NO_READBACK=1` 省略独立的逐帧同步读回测试。默认窗口为 1440 × 960，像素比 1。用 `PREVIEW_SIZE=2560x1440` 改窗口大小，`PREVIEW_VIEW` 可指定「侧廊拱窗」等命名机位。窗口尺寸与实际画布尺寸分别记录。

首帧 `loadMs` 包含页面加载和首帧读回。指定机位在首帧后应用。`home` 测起始机位拖动，`close` 测复位到整机再放大后拖动。`fps` 统计页面绘制频率，`syncMs` 另测绘制和同步读回一个像素的耗时，包含 CPU、驱动和等待。`pickMs` 与 `layerCpuMs` 测量事件处理时间。内存字段仅指浏览器脚本堆和关联缓冲区，不含全部浏览器和显存用量。

若要让近景测试始终对准窗户，可设置 `$env:PREVIEW_VIEW='钟塔窗格'`、`$env:PREVIEW_SWEEP='-10'` 和 `$env:ORBIT_ONLY='1'`。每段拖动含预热共水平转过 10°，正值表示向右拖。体素投射下 `paneMin` 和 `paneMax` 为实测帧内透明面交点数的最小值和最大值。同一像素可能穿过多层。值为 -1 表示该帧未使用逐像素透明合成。

可用 Node.js 22+ 做非视觉回归。检查程序只读取页面的数据段，加载本目录的模型实现，逐格核对外露面、材料与部件、合并结果、隐藏和剖切，同时检查动画时序、六面方向和全部 256 种 CTM 邻接组合。

```powershell
node check.cjs out/index.html
python -B -X utf8 -m unittest -v test_tabular test_exchange test_station_vanilla test_station_shapes test_shape_data
node mesh-test.cjs
node cpu-mesh-test.cjs
node grid-ray-test.cjs
node daylight-test.cjs
node shape-test.cjs
node shape-import-test.cjs
node codec-test.cjs
node import-source-test.cjs
node import-materials-test.cjs
node import-gt-test.cjs
node section-test.cjs out/section.html
node inspection-test.cjs
node exchange-test.cjs
```

可选的 `node browser-test.cjs` 需要能由 Node 加载的 Playwright 和支持 WebGL 2 的 Chromium，`CHROME_PATH` 可覆盖浏览器路径，`PYTHON` 可覆盖 Python 命令。只在系统临时目录创建合成样例、页面和下载文件，结束后清理。测试覆盖 WebGL 材料、光效总开关、选格、截面、对照、工程往返、单页分享、PNG、GIF、投影选取与拖入、粘贴和选择 GT 数组、导入回滚和窄屏。与离屏工具的数值联调见[同帧核对](EXCHANGE.md#同帧核对)。
