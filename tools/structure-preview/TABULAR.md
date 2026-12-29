# 分级 CSV 导入

使用 Python 3.10+ 标准库，在本目录运行。示例是手写的 [14 格双转子测试台](examples/turbine.csv)和[映射配置](examples/turbine.mapping.json)，可用来检查观察窗、分级和反向运动。

```powershell
python -B -X utf8 tabular.py examples/turbine.csv --mapping examples/turbine.mapping.json -o out/turbine.json
python -B -X utf8 agent.py out/turbine.json -o out/turbine.html
```

也可直接打包，跳过中间 JSON。

```powershell
python -B -X utf8 agent.py examples/turbine.csv --mapping examples/turbine.mapping.json -o out/direct.html
```

转换命令校验后写一个[场景 JSON](README.md#场景-json)，输出场景名、各级累计实体格数和输出文件名（不含目录）。示例应得 `[10,12,14]`。可用 `--name` 指定版本名，默认取配置的 name，配置省略 name 时取 CSV 文件名去除扩展名。已有输出需加 `--force`。贴图相对映射文件解析并嵌入 JSON，生成后可移动。原 CSV、配置和贴图保持不变。

## 格位表

UTF-8（可带 BOM），逗号分隔，有表头。以下六列必填，顺序不限，可带额外列。每行给一个格位，整格坐标不得重叠。未登记的格位不参与预览。

| 列 | 含义 |
| --- | --- |
| tier | 首次出现的等级，1 起算，更高等级自动继承 |
| x、y、z | 模型格中心的三个整数坐标，Y 向上 |
| material | 材料键，区分大小写，须在 materials 登记 |
| rotating | 0 表示固定，1 表示随部件回转 |

## 映射配置

JSON 沿用场景字段，省去 boxes，增加有序数组 `rules`。每个部件提供唯一、非空的字符串 id。跨版本保留 id，可以重命名部件。沿用场景的 controller、origin、anchors、views、tiers、animation 和材料表。示例把观察窗设为独立部件，玻璃与框架共用一个显示开关。需要分别控制时，将它们映射到不同部件。

每条规则用 `part` 引用部件 id，可同时指定 tier、material、rotating。只匹配指定的列，全部条件满足才命中。按顺序取首条匹配，末尾可用仅含 part 的规则兜底。无匹配时会报告 CSV 行号。示例中相同的 blade 材料按起始等级分配给两个转子。

```json
[
  {"rotating": 1, "tier": 2, "part": "lower"},
  {"rotating": 1, "tier": 3, "part": "upper"},
  {"material": "glass", "part": "guard"},
  {"material": "frame", "part": "guard"},
  {"rotating": 0, "part": "body"}
]
```

运动部件用 motion 引用 animation.groups 中的 id，或沿用 rotor 为 true 的公共回转。表中 rotating 必须与所选部件一致。一个部件可包含多种材料，同一运动组可供多个部件使用。规则只按上述三列匹配，无法区分三列相同的两个格位。此时可在源表中给它们分配不同的材料键，在配置中复用相同外观。

运行 `python -B -X utf8 -m unittest -v test_tabular` 检查导入、映射报错和输出保护。
