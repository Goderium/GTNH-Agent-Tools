# Java 离屏动画预览

在本地显卡上用 LWJGL 2 Pbuffer 渲染 PNG、对照图、MP4 和循环 GIF。可以直接读[结构工作台](../structure-preview/README.md)的结构、视图模板或完整工程。可用内置的星轨场景检查离屏环境，无需启动 Minecraft。

## 先跑一帧

在本工具目录用 PowerShell 执行。需要 Windows x64、Python 3.10+（仅标准库）、同一套 64 位 JDK 17 的 `java` 和 `javac`，以及支持兼容模式 OpenGL、VBO 和 Pbuffer 的图形会话。导出 MP4 或 GIF 还需在 PATH 中提供 FFmpeg。MP4 使用 libx264，GIF 使用 `palettegen` 和 `paletteuse`。只出 PNG 无需 FFmpeg。

```powershell
# 检查离屏环境
python -B -X utf8 agent.py demo --check --pitch 0.26 --yaw 2.6

# 双转子合成样例，输出原图、天空背景、实体和玻璃四张图
python -B -X utf8 agent.py structure --structure examples/rig.json --view examples/view.json --batch examples/batch.json --check
```

默认从 `GRADLE_USER_HOME` 或用户目录下 `.gradle` 的 `caches/modules-2/files-2.1/org.lwjgl.lwjgl/` 读取 LWJGL `2.9.4-nightly-20150209` 的 lwjgl 和 lwjgl-platform natives-windows。若未找到或有多个候选，用 `--lwjgl <lwjgl.jar> --natives <natives-windows.jar>` 指定同版文件。工具只读本地依赖。建 Pbuffer 失败时检查 JDK 位数、DLL 版本、驱动和图形会话。

## 导出循环 GIF

```powershell
# 只渲染一次。保留 768 × 768、30 fps 的原始 PNG 和 MP4，另出 512 × 512、20 fps 的 GIF
python -B -X utf8 agent.py demo --size 768 768 --fps 30 --frames 180 --video --gif --gif-fps 20 --gif-size 512 512 -o out/demo6

# 从上面的原始帧另出一份较小的 GIF，不启动 Java，也不改原目录
python -B -X utf8 gif_export.py out/demo6 --gif-fps 15 --gif-size 400 400 -o out/demo-small

# 同样适用于工作台工程。按原帧率与各自画幅生成主图和拼图 GIF
python -B -X utf8 agent.py structure --structure examples/rig.json --view examples/view.json --compare lighting --frames 120 --fps 20 --gif
```

- `--gif` 可单独使用，也可与 `--video` 并用。原始 PNG 数量由 `--frames` 控制，默认只有一张。6 秒、30 fps 应取 180 帧，包含第 0 帧，下一轮起点不重复取。无限循环只规定播放方式，首尾姿态由场景决定。
- `--gif-fps` 单独设置 GIF 帧率，可取 1 到 50 的整数，不能超过源帧率。默认沿用 `--fps`，超过 50 时降至 50。按完整时长选择最接近的原帧，不插帧。GIF 以 10 毫秒计时，按累计时间取整并校正末帧，避免长片逐帧累积误差。为兼容播放器每帧至少 20 毫秒。20、25、50 fps 的整秒片段每帧等长。
- `--gif-size 宽 高` 指定 GIF 画布，每边 1 到 4096 像素，可用奇数。画幅比例不同时用 Lanczos 等比缩放、居中补黑边，不裁切。主图和拼图共用指定尺寸。省略时各自沿用原 PNG 尺寸。两个 GIF 参数只影响 GIF。
- [gif_export.py](gif_export.py) 只需 Python 和 FFmpeg。输入为工具原有导出目录，须保留 `manifest.json`、连续的主图 PNG 和已有的拼图 PNG。可加 `--frames 180` 仅取前 180 张源帧，默认取全部。指定新的或空的 `-o` 目录，里面只写 GIF。编码分两遍读取 PNG，先生成整段调色板，再按固定图案抖动，临时调色板保存在本机临时目录。

## 工作台选机位，离屏取同一帧

工作台导出 `view.json` 后和对应的 `structure.json` 配对使用。也可以只带一个 `project.json`。格式遵循[交换约定 v1](../structure-preview/EXCHANGE.md)。单独的视图不含格位。通用入口 `structure` 依赖结构数据，按输入指定的材料、运动组、剖切和隐藏表出图。只改 Java 时可以一直复用同一份视图。

```powershell
python -B -X utf8 agent.py structure --structure structure.json --view view.json
python -B -X utf8 agent.py structure --structure project.json --compare lighting --compare layers

# 也能从工作台的命令行导出，以下两行可用随附样例直接验证
python -B -X utf8 ../structure-preview/agent.py examples/rig.json --view examples/view.json --save-project out/rig.project.json
python -B -X utf8 agent.py structure --structure out/rig.project.json --frames 48 --fps 24 --video
```

先读工程里的视图，单独传 `--view` 时替换整份视图。`--camera-name` 读取结构内的命名机位，命令行显式参数优先。机型、主机格、原点、格式版本、未知部件或等级不相容时停止，避免错用旧模型。已知来源哈希有变化时只接受稳定隐藏标识。优先 `hiddenPartIds`，旧 `hiddenParts` 按原场景从 0 起的下标解释并提示。配色读取 `display.colors`，不支持的显示选项和扩展字段在 `warnings` 中说明。

| 常用参数 | 含义 |
| --- | --- |
| `--tier 2`、`--hide shield`、`--show shield` | 选等级和可见部件。可重复指定 ID、唯一名称或本场景下标。先隐藏再显示。 |
| `--track 3 0 0` | 追踪一个装配格中心。可重复，连同模板选格最多 32 个。回执给出材料、部件、等级和是否入选，CSV 给出实际绘制矩阵下的世界坐标和 PNG 像素。 |
| `--cut Y=6 --cut Z=0` | 在旋转前保留 Y ≤ 6 且 Z ≤ 0 的格子。 |
| `--section section.json` | 读独立的 `voxel-section`。先将相对坐标加上模型、主机或命名锚点，再输出装配态单层正交图。也可直接传给 `--view`。 |
| `--slice` | 视图中的 `section.mode=slice` 默认筛出指定装配层，沿用视图里的三维机位、运动与选格。加此项改为装配态平面正投影。局部为 15 × 15 格，`full` 为整层。无网格线和文字标注。 |
| `--projection orthographic` 或 `perspective` | 结构默认正交，合成场景默认透视。透视近裁面为 1 格。 |
| `--target X Y Z --yaw 0.45 --pitch 0.22` | 模型坐标，Y 向上。角度用弧度，yaw 从 −Z 向 +X，正 pitch 俯视。跟随机位读取这一帧已换算的世界目标和角度，多帧保持此机位。 |
| `--distance 150 --span 100` | 相机距离和目标平面上画面短边覆盖的格数。视图的 span 已含缩放。正交倍率只由画幅和 span 决定。 |
| `--size 800 600 --background 040b17` | 画幅为宽、高，每边 1 到 4096 像素。视频要求偶数。背景为六位十六进制 RGB。 |

工作台正向绕 Y 将 +X 转到 +Z。通用组从 `animation.groups` 读取 `id`、`pivot`、`degreesPerSecond` 和可选 `offsetDeg`。旧式 `rotor=true` 使用 `animation.period`。`animation.poseOverrides` 按组 ID 覆盖工作台角度。以世界坐标核对两边转向时，注意OpenGL 的 Y 轴角度符号相反。投影读自实际 GL 模型视图矩阵，PNG 左上为原点。部件未提交时坐标可以为空，同组有面提交时可作为坐标参考，不能据此断定选格可见。

### 从工程读取玻璃

保留工作台导出的 `surface: "glass"` 和 `opacity: 1` 即可。玻璃分层依据材料类型，贴图透明度乘以材料不透明度。即便乘数为 1，格子仍进入玻璃层，实体背衬仍保留。显式玻璃的乘数为 0 时普通面透明，格位仍参加邻接。相同刚体的相同玻璃材料可用 `cullSame: true` 隐去内部交界面，跨转子的邻格各自保留表面。

优先用视图的 `display.style`，其次用结构的 `initialStyle`，缺省纯色。导出时请把贴图作为 PNG 数据地址嵌入工程。

| 样式 | 玻璃绘制 |
| --- | --- |
| `compact` | 标为 `compact` 的玻璃读取 `structure.compact.tiles` 中依次排列的 5 张同尺寸偶数边长 PNG。按同一刚体的八邻格拼接四角，筛选、剖切后重新计算。 |
| `single` | 对上述玻璃只用第 0 张，便于核对每一格。 |
| `texture` | 先读材料的 `faces` 六面覆盖，再读 `texture`。前两种样式的非替换材料也走此路径。图集指定 `tiles` 时取左上角第一格。 |
| `solid`、`color` | 用材料色和不透明度。缺少可用贴图的面也走此路径，乘数为 1 时纯色会完全遮住背后内容，回执会提示。 |

工具仅读取内嵌 PNG，不访问工程给出的外部地址。每张原图为正方形，边长不超过 2048 像素。按图片和分格数去重，最多 255 张、合计 64 兆像素。采样使用至多 128 像素的方形图块和最近邻过滤。普通玻璃和 Compact 玻璃按各自的底面方向取样。

## 动画和图层

- `--start` 为首帧机械秒，`--phase` 为独立相位秒，−1 表示无活动相位。默认读取模板，无模板时满速运行并按机械时间取相位。相位周期由结构的 `animation.cycle` 指定，默认 6 秒。周期结束时机械时间继续累加。
- `--frames` 取 1 到 7200，`--fps` 取 1 到 120，默认单帧、20 fps。满速时第 i 帧机械秒为 `start + i / fps`。`--lock-pose` 将旋转角度锁在首帧，相位继续推进。
- 结构可用 `--drive restored` 或 `assembled` 还原装配位置。`off` 停在指定角度，`idle` 维持转动并关闭活动相位，`running` 连续运行，`once` 完成当轮后待机。显式指定 `off`、`idle`、`restored` 时省略 `--phase`。导入视图时按 `animation.ramp` 与 `left` 还原动力和剩余时间。
- `--layers` 接受 `all`、`none` 或英文逗号分隔的图层，忽略大小写。合成场景用 `gem,orbits`，通用结构用 `solid,glass`。

### 批量对照

`--compare` 可重复使用。相机、剖切、姿态和时钟只计算一套。每个时刻都有原尺寸分图和带名称、时间的拼图。

| 预设 | 内容 |
| --- | --- |
| `lighting` | 深色 `040b17` 和浅色 `cbe5ff`。若主图已用其一，只增加另一种。 |
| `layers` | 通用结构分实体和玻璃。合成场景分晶体和轨道。 |

`--batch` 可读[自定义 JSON 数组](examples/batch.json)，含主图在内最多 16 项。每项用唯一 `name`，限 1 至 32 个英文字母、数字、下划线或连字符。可改 `background`、`layers`，其余从主图继承。所有变体共用同一套相机、时间和等级。

## 阅读结果

标准输出为一行 JSON。`output` 只记录输出目录名，默认位置为工具目录下的 `out/<output>/`。`-o` 可指定新目录或空目录。摘要给出首帧提交和缺失图层、未画部件及原因。首帧全背景也会提示。

| 文件 | 用途 |
| --- | --- |
| `frame-000000.png`、`v1-000000.png` 等 | 主图与附加变体的 RGB 原图。颜色、细线与遮挡请比较 PNG。 |
| `compare-000000.png` | 多个变体的对照拼图，单格最长边 960 像素。 |
| `preview.mp4`、`compare.mp4` | `--video` 另外生成主图视频，有多图时再生成拼图视频。H.264，YUV 4:2:0。 |
| `preview.gif`、`compare.gif` | `--gif` 额外生成无限循环的主图和可选拼图。标准输出与渲染回执的 `gif` 对象记录目标帧率、实际帧数、总时长 `durationCs`（百分之一秒）、循环值 0、各文件的尺寸和字节数。 |
| `frames.csv` | 每帧每个变体一行。记录文件、时刻、相位、背景、图层、非背景像素、提交标志和追踪坐标。末列 `centerRGB` 为 PNG 左上原点下 `(宽 // 2, 高 // 2)` 的原始色值。 |
| `manifest.json` | 相机和时间参数、输入与代码 SHA-256、回归结果、结构面数和各变体首帧详情。最后写入，用来识别完整导出。清单和标准输出不采集显卡型号、驱动或 Java 版本。 |

`tierCells` 是该档位所有非空气实体格，`cells` 是筛选后进入网格的格数，`glassCells` 是其中的玻璃格。`submittedParts`、`effectiveLayers` 按首帧提交情况判断。`omittedParts` 和 `inactiveLayers` 可定位等级不符、隐藏、剖除、无外露面或未启用的部件。提交后仍可能被裁剪、遮挡或落在画幅外。`nonBackgroundPixels` 是整帧实测值，不代表各图层独占的像素。

排查玻璃时先看 `manifest.json` 的 `structure.glass`，其中有材料、透明度、六面贴图编号、连纹图序和原图 SHA-256。面编号 0 用纯色，−1 用邻格拼接，正数指向 `images`。网格中 `sampledGlassFaces` 是 `compactGlassFaces`（连纹）和 `ordinaryGlassFaces`（普通贴图或单块）的合计，`flatGlassFaces` 是纯色面数。它们只统计装载的外露面。

## 验证、边界与接入

`--check` 先用独立的 440 × 440 上下文检查，再按指定画幅输出。合成场景查空画面和晶体中心。结构的 5 项网格检查覆盖玻璃背衬、转子分界、前后遮挡、旋转方向和投影。另有 5 项玻璃检查，使用测试生成的 PNG 验证 47 种连纹、乘数为 1 的分层、透明度相乘、转子间的连纹边界及底面方向。

```powershell
# 先执行输入检查，再启用显卡测试。媒体测试需 ffmpeg 和 ffprobe
python -B -X utf8 -m unittest -v test_preview
$env:OFFSCREEN_GL_TESTS = '1'
python -B -X utf8 -m unittest -v test_preview
```

每次将工具自带的 Java 源码和 `lwjgl64.dll` 放入本机临时目录，用 `javac --release 17 -proc:none` 编译，运行后回读、翻转 Y 并按需编码。导出前复查源码哈希，源码变化、编译、回归或编码失败时停止。长动画请预留整批 PNG 和视频的临时空间。

- 实体使用纯色方块与简化明暗，框架按实心块处理。玻璃贴图限工程内嵌数据，未读取资源包规则或模拟特殊方块外形。透明面按运动组和固定格序提交，未做全场景逐像素透明排序。世界光照、实时网络状态、客户端剔除、Angelica 和光影仍需实机确认。
- 结构限制为 255 个部件、255 种材料、200 万格，含外侧一格边界的包围盒最多 3200 万格。检查装配态重复占位。追踪点可辅助复查运动间隙，工具不判定整圈碰撞。
- 新增场景可参考 [Preview.Scene](java/Preview.java)、[ModelScene](java/ModelScene.java) 和[通用结构场景](java/StructureScene.java)。共享网格负责局部几何、邻接与深度。
