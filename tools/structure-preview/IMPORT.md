# 投影与 GT 结构导入

## 在页面里打开

1. 在已打包的[结构工作台](README.md)点「导入文件」，或直接把文件拖入预览区。一次读一份结构。配套的 STAR 与 STRG 可一起选中。导入后从左上角切回旧场景。
2. 只有文本时，点「粘贴与设置」，粘贴静态 `String[][]`、独立初始化式或结构 JSON，按 Ctrl / ⌘ + Enter。文件里有多个命名数组时选择结构片，点「按设置重新读取」。更改方向、偏移或编号规则后也可重读。
3. 查看提示中的来源、部件数、材料数和有贴图的材料数。贴图和纯色都可以点「关闭光效」，透明通道、剖切、查格与机械时钟仍然可用。再次开启会恢复之前的光晕和特效选项。
4. 对比两份设计时先打开当前稿，再用「载入旧稿」选择文件。勾选「切版锁定视图」后可在同机位下换稿。大结构可先用「单层截面」核对入口、楼层与坐标。
5. 在独立页保存工程可保留解析后的格位、贴图和机位。分享单页只带当前场景和工作台，不含旧稿。原投影文件请另行保留，工程不会还原实体、容器内容或原始 NBT。

文件读取不要求启动游戏、服务或上传建筑。独立页优先用浏览器 Worker 解析、整理和压缩格位。点击「取消导入」可保留原场景。内嵌预览和禁用 Worker 的宿主使用同一套读取器，处理大文件时页面可能短暂停顿。宿主不提供文件选取时，可直接打开独立页。

## 可接受的输入

| 输入 | 读取内容 | 需要注意 |
| --- | --- | --- |
| `.litematic` | Java NBT 的 Regions、Position、Size、BlockStatePalette、BlockStates | 每个分区成为一个部件，保留有符号尺寸和相对位置 |
| `.schematic` | MCEdit Alpha / Schematica 的 Blocks、Data、AddBlocks 或 Add、已有方块映射 | 优先读文件自带的 SchematicaMapping 或 BlockIDs，其余按旧版原版 ID 和元数据解释 |
| `.schem` | Sponge v1 / v2 的 Palette + BlockData 或 v3 的 Blocks.Palette + Blocks.Data | 支持外层 Schematic 和直接根节点，按 VarInt 解码 |
| `.java`、`.txt`、粘贴 | StructureLib 静态数组、Java 字符串转义、transpose 与直接 addShape | 每次选一片，不执行 Java 代码。多片装配仍可先用已有装配工具生成逐格数据 |
| `.bin`、`.bin.gz`、`.zip` | STAR 主体和 STRG v1 星环 | 使用「未曾存在之星」的记录、材料与分区规则。其他自定义二进制需要相应的格式适配器 |
| `.json` | 原始结构、工程、视图、截面小样 | 视图应用到当前稿。浏览器只接受内嵌 PNG，相对路径先经命令行打包 |

读取器按数据签名区分原始、gzip、zlib 的 Java 大端 NBT，支持普通 UTF-8 和 Java 修改版 UTF-8。`.nbt` 仅识别表中列出的投影结构。世界存档、原版结构方块 NBT 和基岩版 `.mcstructure` 暂不支持。

### 投影坐标与材料

- Y 向上。区内顺序为 X 最快、其次 Z、最后 Y。Litematica 负尺寸轴的最小坐标为 `Position + Size + 1`，从最小角读取连续位流。多区之间的空白保留。空格不覆盖实体，非空气格重叠时按文件中的读取顺序保留后者，并报告重叠和换料数量。[Litematica 格式说明](https://github.com/maruohon/litematica/issues/53)
- 旧版文件用 `WEOffsetX/Y/Z` 平移，保留 `WEOriginX/Y/Z` 供参考。Sponge 使用 `Offset`。[Sponge v3 规格](https://github.com/SpongePowered/Schematic-Specification/blob/master/versions/schematic-3.md) 模型越出有符号 16 位坐标时仅整体平移越界的轴，在 `importInfo.translation` 与 `origin` 记录平移量。正面朝向只改变投影的初始观察方向。
- 旧版方块编号为 0–4095，元数据为 0–15。`AddBlocks` 每字节存两格的高位。自动模式有 SchematicaMapping 时，偶数格取[高四位](https://github.com/Lunatrius/Schematica/blob/master/src/main/java/com/github/lunatrius/schematica/world/schematic/SchematicAlpha.java)，否则取 [WorldEdit 的低四位](https://github.com/EngineHub/WorldEdit/blob/master/worldedit-core/src/main/java/com/sk89q/worldedit/extent/clipboard/io/MCEditSchematicReader.java)。只看字节流有时无法区分，遇到编号不符可手动指定。`Add` 是每格单独一个高位字节。
- 原版空气、洞穴空气与虚空空气跳过。玻璃按透明表面处理，原版玻璃贴图启用时保留 PNG 的透明度。没有对应贴图的材料显示底色。模组方块有注册名时保留注册名，只有编号时按编号和元数据区分。没有原存档映射时无法从数字反推出模组材料。
- 楼梯、台阶、玻璃板、铁栏杆、栅栏和栅栏门按状态生成。ForgeMultipart、LittleTiles、ArchitectureCraft 可从对应的 `TileEntities` 或 `BlockEntities` 读取静态构件。详见[朝向、连接和资源](SHAPES.md)。缺少关键数据时提示回退。植被、液体、其他模组和未适配的模型仍可能显示为整格。日光模式根据投影内的遮挡和灯源估算亮度，不读取世界光照数据。预览不执行模组代码，不模拟生物、群系染色、红石和方块实体动画。
- 旧版投影与 Litematica / Sponge 对照时，对可确定的原版材料使用对应方块状态，如羊毛颜色、石砖种类或原木轴向。两份都只有一个分区时视作同一主体。多区仍按各自部件区分。无法确定的状态保留各自的键，因此可能报告差异。其余类型的旧稿仍按原始材料键和部件标识对照。

### GT 文本与二进制

可粘贴以下静态示例。空格跳过，`-` 是默认隐藏的所需空气，`+` 是任意非空气占位，`~` 为主机。默认正面向北，主机位于模型 `[0,0,0]`。

```java
String[][] shell = {
    {"AAA", "A-A"},
    {"B~B", "B+B"}
};
```

- `bc` 表示 `[B][C]`，适用于 transpose。`cb` 表示 `[C][B]`，适用于直接传入 addShape。自动模式根据静态调用判断，无法判断时按 bc 并提示。`A` 是每行的字符位置。无主机的扩展片可设 `A B C` 偏移，未提供时以 `[0,0,0]` 为起点并提示。有主机时手填偏移必须吻合。
- 主体可单独预览，缺 STRG 时保留全部主体格位并按空间分区。只选 STRG 时显示三道环。合并选取时校验星环坐标与材料，按主体 / 含无人机分级。ZIP 仅读取名为 `star_that_never_was.bin.gz` 和 `star_rings.bin.gz` 的成员及对应未压缩 `.bin`，允许外层目录，不解压到磁盘。
- 分片装配、动态表达式、方块替代规则和工作条件请在原工具中处理。更换机器专用二进制前应核对签名、记录格式和坐标约定。

## 命令行

打包命令用 Python 3.10+。原生投影、GT 导入与原版贴图库使用 Node.js 22+，随附的 [Node 入口](import-cli.cjs) 和浏览器均调用[同一个读取器](import-source.js)。原有 JSON、[CSV](TABULAR.md)、TSV 与显式 `--scripts` 兼容路径仍可独立使用 Python。示例中的输入文件由使用者提供。

```powershell
python -B -X utf8 agent.py building.litematic --vanilla-jar "$env:MC_JAR" -o out/building.html --save-project out/building.project.json
python -B -X utf8 agent.py building.schematic --nibbles low --save-structure out/building.json
python -B -X utf8 agent.py current.litematic --compare previous.schematic -o out/compare.html
python -B -X utf8 agent.py Machine.java --array shell --order bc --front north --palette palette.json -o out/shell.html
python -B -X utf8 agent.py extension.txt --order cb --offset 4 0 2 -o out/extension.html
python -B -X utf8 agent.py star_that_never_was.bin.gz star_rings.bin.gz -o out/star.html
python -B -X utf8 agent.py main.bin --rings rings.bin -o out/paired.html
python -B -X utf8 agent.py structure.zip -o out/packed.html
```

- 首两项为标准文件名的 STAR / STRG `.bin.gz` 时，无论顺序都作为同一台结构处理。其他名称用 `--rings` 指定第一份主体的配套文件。`--nibbles` 取 `auto`、`high` 或 `low`。
- `--vanilla-jar` 只读明确指定的 Minecraft 1.7.10 客户端 JAR。将可用的白名单静态 16 × 16 PNG 放入页面，既供开场投影使用，也供以后拖入的文件使用。没有客户端时可省略。分享单页会附带其中的贴图库，转发前请留意贴图使用权限。
- `--architecture-jar` 只读本机 ArchitectureCraft JAR 的形状目录。离线页附带压缩模型库，导出工程只保留当前结构需要的模型。没有此参数时仍可预览普通斜面、屋脊、屋谷和微型方块，窗框、柱头、扶手等需要模型库。
- `--palette` 可按完整材料键、规范化方块名、原注册名的优先级覆盖投影材料。GT 用字符作为键。条目给出 name 和 color，可自带 texture、faces、surface、opacity 等[场景材料字段](README.md#配色与贴图)。这套自定义调色板作用于命令行输入。浏览器可在「纯色」下单独调色，独立页可修改表面类型和不透明度。
- 命令行既可只校验，也可生成独立页、内嵌片段、标准结构、视图或工程。全部输入只读。输出文件默认拒绝覆盖，加 `--force` 可重生成。工程和视图交换方式见 [EXCHANGE.md](EXCHANGE.md)。

## 容量与复测

单文件输入和展开后的 NBT 各限 128 MiB。投影每区及合并外框各限 3,200 万格，累计分区体积最多 6,400 万格。结构最多 200 万个已记录格位，实体外框每侧留一格后最多 3,200 万格。最多 255 个部件、255 级、2,047 种材料状态，含 CTM 最多 255 个不同贴图层。跨度很大的空地也会占体积，超限可在游戏里分区导出。

小调色板沿用旧版压缩记录。超过 255 种状态才保存额外的材料高位。最多 32 个部件的宽调色板仍能用每格两字节的索引，更大组合自动使用四字节。浏览器分享、命令行打包与三维选格使用相同编码。交换 JSON 的格位格式保持不变。

```powershell
node import-source-test.cjs
node import-materials-test.cjs
node import-gt-test.cjs
node codec-test.cjs
node exchange-test.cjs
node browser-test.cjs
```

前五项使用合成数据，不需要游戏文件。最后一项另需 Playwright 和支持 WebGL 2 的 Chromium。更多检查和性能参数见[性能与验证](README.md#性能与验证)。
