# 结构预览交换格式 v1

结构工作台与离屏渲染用两份 UTF-8 JSON 复现同一帧。第一份是 [结构输入](README.md#场景-json)，第二份为视图 `gtnh-preview-view`。视图单独发送时不含格位或图片。完整工程 `gtnh-preview-project` 把同一份结构和视图放在 `structure` 与 `view` 两个字段中，版本均为整数 1。

## 坐标与机位

- 三元数组按 X、Y、Z 排列。方块中心为整数，边界在 ±0.5。Y 向上，north 朝 −Z。`origin` 默认 [0,0,0]，`controller` 是主机格，`anchors` 为名称到坐标的映射。常规机位、选格、剖切、运动轴心均以模型坐标表示，不再叠加主机偏移。
- `camera.target` 是已经应用平移及随动的世界目标。yaw、pitch 单位为弧度，yaw=0 从 −Z 看向目标，正 yaw 向 +X 转，正 pitch 俯视。令 s=sin(yaw)、c=cos(yaw)、p=sin(pitch)、q=cos(pitch)，目标指向相机的单位向量为 [s·q,p,−c·q]，屏幕右向 [−c,0,−s]，上向 [−s·p,q,c·p]。俯视仍沿用这组基向量。
- `camera.projection` 为 orthographic。width、height 是画幅像素，span 是通过目标点的画幅短边格数，已含缩放。每格像素数为 min(width,height)/span。点 P 相对目标的偏移分别点乘右向、上向，再乘每格像素数，得到从画幅中心向右、向上的像素偏移。distance 是沿目标指向相机方向的格数，正交比例不随 distance 变化。预览以原宽高比适配窗口。
- 可选 `camera.follow` 指向运动组。目标和 yaw 已是这一帧的世界值。消费单帧无需二次旋转。工作台导回后将它逆变换到组内，播放时再跟随。

## 视图

```json
{
  "format":"gtnh-preview-view","version":1,"tier":2,
  "origin":[0,0,0],"controller":[0,0,-1],
  "camera":{"target":[0,1,0],"yaw":0.45,"pitch":0.22,"span":12,
            "projection":"orthographic","distance":18,"width":800,"height":800},
  "hiddenParts":[1],"hiddenPartIds":["cover"],"section":null,"selection":[1,1,0],
  "animation":{"drive":"running","time":6,"phase":0},
  "layers":"all"
}
```

- tier 从 1 开始。隐藏表的 `hiddenParts` 为本次配对结构内从 0 起的数组下标，兼容早期联调样例。重放时优先用 `hiddenPartIds` 中的稳定 `part.id`，缺 id 时用唯一部件名。仅有数字下标的旧视图只能按原表解释。缺失部件要提示，禁止按新排序猜测。
- `section` 为 null 时关闭截面。半空间为 `{"mode":"half","axis":"Y","level":2}`，保留装配坐标 Y ≤ 2。单层为 `{"mode":"slice","axis":"Y","cell":[1,2,0],"center":[0,2,0],"view":"detail"}`，整层用 full。单层提供独立正投影视图，三维相机保留整机和层位标记。selection 可空。剖切、查格与版本对比都用旋转前的装配格。
- `animation.time` 为等效满速机械秒，`phase` 为独立明灭秒，−1 表示无活动明灭。drive 可为 running、idle、off、once、assembled。暂停仅冻结预览，不改变 drive。可选 ramp、left 保存 0–1 升降速进度及剩余短配方秒数。还原装配姿态时不改变原始结构。
- 结构 `animation.groups` 是绕 Y 独立运动的数组。每组含唯一 id、name、pivot、degreesPerSecond 和可选 offsetDeg。部件用 motion 引用组。物理角为 offsetDeg + degreesPerSecond × time，正向将 +X 旋到 +Z。旧部件 rotor=true 没有 motion 时沿用 animation.pivot 和 360/period。视图可用 animation.poseOverrides 以组 id 显式覆盖角度，单位度。直接对接 OpenGL 绕 +Y 角时须换符号。
- 图层 layers 默认 all。machine 为适配器参数，按机型读写。可选 display 记录工作台调色及可见性。无需理解的扩展字段可忽略。结构与视图中的机型、控制器和版本差异应说明，不能无提示把旧主机位置当作当前主机。
- 独立小样 `{"format":"voxel-section","version":1,"anchor":"controller","tier":2,"axis":"Y","cell":[0,2,1],"center":[0,2,1],"view":"detail"}` 使用相对坐标。将锚点加到 cell、center 后再进入工作台。支持 model、origin、controller 和自定义锚点。
- 单层可带 `pan: [du, dv]`，表示二维视窗中心相对局部 center 或整层包围盒中心的偏移，单位为格，允许小数。X、Y、Z 切面的右向和上向分别是 (Z, Y)、(X, Z)、(X, Y)。例如向右拖动画布两格，du 减 2。它仅供工作台还原二维视窗，不参与锚点换算，也不改变选格、层号或三维 camera。未平移时可省略，其他读取器可忽略。

## 完整工程

从[建筑投影或 GT 资源](IMPORT.md)导入后，结构也用同一套 `boxes` 表达。可选 `importInfo`、`importNotes` 保留来源与转换提示，材料可附 `block`、`canonicalBlock`、`properties` 或 `legacyId` 和 `meta`。这些附加字段不改变格位、坐标或材质键，其他接收端可忽略。

工程保存当前一台机器的全等级结构，格位仍为标准 boxes，包含已隐藏的部件和必需空气。所有 PNG 都以内嵌数据保存，独立于原文件路径。可在新工作台中导入，也可用 agent.py 重新打包。浏览器不会执行输入中的脚本或加载外部纹理。原始结构和视图文件都可独立使用。

## 同帧核对

工作台导出时，机位已经包含镜头跟随、缩放和平移。建议先在整机模式导出，关闭半空间和单层后 section 为 null。导出单层时，结构工作台保留三维整机和独立的正投影面板，离屏读取器按装配层过滤方块，使用文件中保存的三维机位。要只看平面朝向，可单独传入 voxel-section 小样。

从本工具目录执行以下命令可以在不带机器专用代码的合成夹具上核对。离屏环境与依赖见[离屏工具说明](../offscreen-preview/README.md)。复跑时换用新的输出目录。

```powershell
python -B -X utf8 agent.py examples/turbine.csv --mapping examples/turbine.mapping.json --view examples/turbine.view.json -o out/rig.html --save-structure out/rig.json --save-view out/rig.view.json
python -B -X utf8 ../offscreen-preview/agent.py structure --structure out/rig.json --view out/rig.view.json --track 2 2 0 --track 0 4 2 -o out/rig-frame
node frame-check.cjs out/rig.html out/rig-frame
```

`frame-check.cjs` 只读取第一页的场景数据、manifest.json 和 frames.csv 首帧。默认采用页面的初始视图，第三个参数可指定从浏览器另存的视图 JSON。检查分级、主机、可见格数、正交机位、两套时钟、追踪格材料、变换后世界坐标与像素投影。至少要有一个可见追踪格，单轴允许误差为 0.002 格与 0.05 像素。此检查不运行网页代码，不评判颜色、光效或像素遮挡。

### 接收端约定

- `sourceSha256` 标记本次来源文件。工程或解析后结构沿用来源标记，浏览器临时调色或修改表面不更新该标记。需要逐字节确认时，另核对实际传输文件的散列。来源不同且旧模板只有数字下标时，工作台跳过这批隐藏项并提示。来源未注明的旧模板按配套结构原顺序解析。
- `animation.angles` 给出当前帧各组的物理角度供诊断，单位度。常规回放按结构给定的角速度、相位偏角和机械秒计算。只有 `poseOverrides` 或 assembled 要求强制姿态。组的 `reportSign` 只改变工作台状态行的读数符号，默认 1。OpenGL 的正 Y 转动将 +X 转向 −Z，此时 reportSign 取 −1。
- `display.lighting` 是可选的布尔总开关，`false` 时 HTML 工作台停用方向光、接触阴影、明暗细节、信号发光、光晕与场景特效。保留 `glow`、`effects` 分项值，重新开启后恢复。旧视图缺该项时沿用当前开关，首次打开默认开启。它不改变运动时钟、材料定义、`layers` 或额外渲染器的实现。其他接收端可忽略这个显示偏好。
- 静态 HTML 预览可保存 `display.lightMode`（`daylight` 为天光和方块光，`studio` 为展示光）及 `display.exposure`（亮度百分比整数，50–130，默认 100）。有总开关的旧视图缺少上述字段时恢复为展示光 100%。关闭光效时保留选项并绕过亮度调整。动态机器、单层图和其他渲染器可忽略这两个字段。
- `display` 还可带 style、colors 和 ground、glow、player、effects、air、boost。颜色按材料键映射，原始结构本身的贴图与颜色不受试色影响。layers 可为 all、none、名称数组或逗号分隔的图层名。工作台保留机器侧的图层设置。适配器决定支持的图层，通用页面不执行机型专用 Java 绘制。
- 正交画幅每边 1–4096 像素。pitch 介于 −π/2 与 π/2。保存的 zoom 用于恢复控件读数，接收端无需再除一次。HTML 暂不支持透视回放，导入透视模板时会明确提示并保留当前视图。
- [示例适配表](adapters/demo-arm.json)配合[合成仪表](examples/demo-arm.json)演示旧结构迁移。视图或场景声明 `machine.id = "demo-arm"`、没有独立运动组且存在「指针」部件时，按名称补充部件标识，将指针绑定到转轴，并为观察窗设置玻璃表面。新结构可直接定义部件标识、运动组和表面，无需适配表。
