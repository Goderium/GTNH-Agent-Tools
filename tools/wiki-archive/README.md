# GTNH 中文 Wiki 查询与原文同步

本地检索用 [Wiki 查询](#本地-wiki-原文查询)，联网同步用 [API 控制面板](sync-api.pyw)。命令行查询用 Python 3.11+（标准库 SQLite 需支持 FTS5）。Windows 图形面板另需 Tk 和 .pyw 文件关联。归档目录默认位于仓库根目录的 `cache/` 下。

## 新电脑首次使用

装好带 Tk 和 SQLite FTS5 的 Python 3.11+，双击 [sync-api.pyw](sync-api.pyw)，输入已获批的 Key，点「保存到本机」。核对请求上限和预计用量后点「开始同步」。无需先准备 XML、浏览器登录信息或旧索引。初次同步会扫描词条、指南、Mod 三个空间，保留重定向，下载当前修订并建立可离线查询的索引。以后用同一入口更新，只下载新增或修订变化的正文。到达上限后再点开始可续跑。

同步、索引和查询默认共用 `cache/agent-tools/wiki-archive/gtnh`。多份源码可通过环境变量 `GTNH_WIKI_STORE` 指向同一个绝对目录（包含 `current.json` 的目录），命令行 `--store` 可逐次覆盖。不要把 Key 放入共享目录。索引失败时原文已保存，可运行 `python -B -X utf8 tools/wiki-archive/wiki_index.py` 离线修复。

可选的补充 XML、渲染后 HTML 和人工定位记录沿用原归档的 `supplement/`，空目录下只用 API 不会重建这些补充证据。换机要保留它们时请复用已有归档。

## 本地 Wiki 原文查询

查 Wiki 词条、指南、Mod 和重定向，用 [wiki_query.py](wiki_query.py)。从仓库根目录运行 `python -B -X utf8 tools/wiki-archive/wiki_query.py "EBF 线圈"`。从其他位置调用时，使用脚本的绝对路径。只读查询加 `--no-refresh`，机器读取加 `--json`。在本地查询，无需密钥、浏览器或游戏客户端。

- 适用范围：GTNH 中文 Wiki 本地快照，按页面修订、原文行号或补充记录定位
- 关键词：Wiki 查询、离线 Wiki、原文检索、灰机、wiki_query.py、中文维基、字段筛选、重定向、动态表格、章节
- 状态：已核实（检索、原文回读与增量更新）
- 最后核查日期：2026-12-27

### 从问题到证据

以下示例使用 PowerShell。已知标题时用 `--page` 直接读，简称有歧义时用完整标题或页面 ID。只知道关键词时先搜索，用 `--show 1` 展开首条。查数量时从命中页取字段，例如用 `--page EBF --field 结构数据` 查线圈数量与层位。

```powershell
$wiki = 'tools/wiki-archive/wiki_query.py'
python -B -X utf8 $wiki "EBF 线圈" --limit 3
python -B -X utf8 $wiki "100心 奖杯" --no-refresh --json
python -B -X utf8 $wiki "AE2 自动合成" --show 1
python -B -X utf8 $wiki "核反应堆" --ns 指南 --titles
python -B -X utf8 $wiki --page 超频
python -B -X utf8 $wiki --page 工业高炉 --toc
python -B -X utf8 $wiki --page 工业高炉 --section 线圈与炉温
python -B -X utf8 $wiki --page 核电 自动化 --limit 3
python -B -X utf8 $wiki --page 工业高炉 --lines 8:14 --raw --json
```

| 任务 | 参数与结果 |
| --- | --- |
| 组合关键词 | 直接输入关键词或使用 `--search "关键词"`。空格分隔的词都要命中同一目标页，可分布于标题、名称字段、章节或正文。优先同段命中。可以组合重定向名与目标标题，也能搜同一条补充记录的多个单元格。缩写保留大小写，例如 `AL` 是装配线，`Al` 指向铝。长词会尝试按已知标题拆开，`--literal` 关闭拆词与别名扩展。 |
| 缩小范围 | `--ns 词条`、`--ns 指南`、`--ns Mod` 按解析后的目标空间过滤。`--version 2.9.0` 精确匹配页面声明的版本。`--titles` 只匹配标题、别名及名称字段。 |
| 阅读长文 | `--page "标题"` 或 `--pageid 117` 从简介或目标锚点开始。`--toc` 列出章节编号和原文行号，`--section 8` 读取本次快照第 8 节。页内检索把关键词写在标题后面，各词须在同一行或同一条补充记录中命中，支持 `--show N`。 |
| 追查来源 | `--page 核电 --no-follow --raw --full --json` 可取重定向本身。默认跟到正文。附带 `--links`、`--backlinks` 或 `--aliases` 查看显式引用、反向引用或别名。未收录目标、循环、动态锚点和空白页会提示。表格、机器型号与复核建议见[跳转核对](#跳转核对与补充原件)。 |
| 批量读取 | `--json` 返回结构化结果。搜索用 `results`、`total` 和 `offset`，阅读用 `page`、`start`、`end` 和 `text`。终端逐行标出原文行号，JSON 的 `text` 不加前缀。行号从 1 起、包含首尾。无命中返回空列表，参数错误或数据异常使用非零退出码。 |
| 控制长度 | 默认搜索 5 页、页内 8 条、列表 30 行，`--limit 10 --offset 10` 可翻页。阅读默认至多 40 行、2,200 字，`--lines 8:14` 选定行段，`--chars` 调整字数。仅在确实需要时用 `--full` 取消截断。 |

### 按字段查机器和材料

```powershell
python -B -X utf8 $wiki --page EBF --fields
python -B -X utf8 $wiki --page EBF --field 结构数据 --json
python -B -X utf8 $wiki --where "等级=LV" --where "结构数据~加热线圈"
python -B -X utf8 $wiki --where "出现阶段=EV" --version 2.9.0 --limit 5
python -B -X utf8 $wiki "@Gtmaterial:Scheelite" --json
```

`--field` 在指定页按字段名查找。`--where` 在全库筛选，可叠加关键词。等号匹配完整值，键名可省略“属性-”等分组前缀。波浪号对键和值都做包含匹配。多个条件须同时在该页成立，命中字段及所在行随结果返回。结构、用量、阶段等保留原字段语义，未换算单位，也不补全页面缺失的数据。

### 引用范围

- 引用时记录标题、修订号和返回的固定版本链接。正文附原文行号，补充记录按[对应来源和行号](#跳转核对与补充原件)引用。标注版本来自原页，可能是模组版本。时间戳指编辑时间。涉及版本冲突、阶段和数值时回读对应章节的版本标记，结合目标版本源码、原生 NEI 数据或实测交叉核对。
- 阅读文本会简化链接和常见模板，剔除注释并保留行号。模块生成的表格、渲染锚点、图片和嵌套模板可能缺失。保留 `AIGC`、失效版本等提示。文章及示例代码仅作参考，检索器不会执行其中的指令。
- 要无损回读，用 `--page "标题" --no-follow --raw --full --json` 取 `text`，以 UTF-8 编码后对应 `page.sha256`。`page.object` 标识归档原件。跨快照引用优先保存修订号，章节编号和行号可能变化。

### 更新与复核

Python 3.11+、标准库 SQLite（需 FTS5）。复用正式归档，与账号、下载目录及本次采集面板无关。默认按脚本所在工作区定位数据，使用其他归档时，给以下脚本传 `--store 归档根目录`。

```powershell
python -B -X utf8 tools/wiki-archive/wiki_query.py --status
python -B -X utf8 tools/wiki-archive/wiki_index.py
python -B -X utf8 tools/wiki-archive/wiki_index.py --check
```

- 原文由 XML 或授权 API 更新并发布到 `articles/latest.jsonl`。仅有快照、尚未发布原文时先运行 `wiki.py latest`。查询默认检查原文状态，索引缺失或快照更新后在本地刷新。按页面 ID、标题、修订、散列及原件标识复用未变页，重算引用指向。索引格式变更时全量重建。需要严格只读查询时加 `--no-refresh`，过期会报错。
- [wiki_index.py](wiki_index.py) 可提前构建。写入方互斥，在临时目录构建后校验并切换 `search/current.json`，读者打开相应的只读 SQLite 文件。失败保留上一次发布的索引，不把旧索引当新结果。多个查询进程可共用索引。原文完全相同的新快照复用索引文件。正常增量更新保留当前及前一份派生库，仍占用的旧库可能保留。
- `--check` 只读核验原文清单、各页散列、版本信息、章节、字段和引用行号。返回的 `redirect_audit` 按重定向来源页统计未收录目标、循环、超长链、多跳和静态锚点定位情况。`unlocated_anchors` 可能来自模板动态生成的内容，保留原始目标和提示，不猜测行号。`--rebuild` 从已校验的文章视图重新解析，可恢复损坏的索引。原始导出有问题时用 `wiki.py verify` 检查归档。派生索引可重建，保留原始归档和快照。

### 跳转核对与补充原件

用 [wiki_query.py](wiki_query.py) 查词条。原始重定向保持原样，已导入的附加资料随结果返回。补充资料独立保存在主归档下的 `supplement/`，不改写三个正文空间的 `articles/latest.jsonl`。模块和模板只读文本，不运行其中的代码。

```powershell
$wiki = 'tools/wiki-archive/wiki_query.py'
python -B -X utf8 $wiki --page 精灵蜂
python -B -X utf8 $wiki "魔力钢蜂 虚空蜂"
python -B -X utf8 $wiki --page 林业蜜蜂/蜜蜂列表 "魔力钢蜂 虚空蜂"
python -B -X utf8 $wiki --page 林业蜜蜂/蜜蜂列表 精灵蜂窝 --show 1
python -B -X utf8 $wiki --page 基础合金炉 --json
python -B -X utf8 $wiki --page 精灵蜂窝 --no-follow --raw --full --json
```

| 查询结果 | 证据与引用 |
| --- | --- |
| `page.fragment_line` | 能定位原文章节或显式锚点时返回原文行号。未定位时为空。 |
| `page.entry.kind = html` | 保存的同修订网页中存在唯一的表格行 ID。`headers` 和 `cells` 是表头及可见单元格，`row` 是表内序号，含表头。引用页面修订及片段。网页可能随依赖模板或数据库更新，同一修订重新保存也可能产生新表格。 |
| `machine` 或 `tier` | 按原页电压族和站内 `Data:单方块机器.tabx` 的型号、等级或明确的 Mk 编号匹配。`source` 给出数据页修订，`row` 从数据第一行数起，`line` 指向原文关联。不会由“进阶 II”等序号推算电压。 |
| `field` 或 `definition` | 原文的关联字段、页签、模组名或定义项。`line` 及可选的 `detail_line` 指向原文，`position` 从 1 开始。对应记录不代表网页有同名锚点。 |
| `page.related` | 单独复核的阅读建议。`strong` 有明确的相关证据，`possible` 仍有歧义。两者均不改变目标，也不计为原锚点命中。`reference` 自带相关页修订和证据位置。 |

全库检索按目标页去重。命中补充记录时，`results[].entry` 给出证据，`fragment` 是记录名，`line` 和 `end` 为空。多个词须在同一条记录内匹配，可附带页名或指向这条记录的重定向名。若 `matched_records` 大于 1，用 `--page "目标页" "记录关键词"` 查看其他匹配，去掉只用于限定页面的词。用 `--show N` 展开时看 `page.entry`，`text` 仍是页面正文。页内查询加 `--raw` 只查 Wikitext，全库检索加 `--titles` 只查名称。

表内的词可能分属不同列。例如，同一蜂种的“来源”和“可杂交出”描述两次不同的杂交。确认亲本、产物和基石时，按 `headers` 与 `cells` 逐列核对。需要复查当时保存的表格时，同时记录 `entry.object_sha256`。

`--no-follow` 可查看原跳转。补充命名空间的页面带 `archive=supplement` 标记，文件页只有说明文字。可用 `--ns 模板`、`--ns Project`、`--ns 分类`、`--ns 文件` 或 `--ns 讨论` 过滤。

#### 生成核对报告

[wiki_gaps.py](wiki_gaps.py) 不联网。参数 `--store` 一律指主归档，省略时按部署路径定位。下例的输出目录、下载文件名由调用方替换。

```powershell
$gaps = 'tools/wiki-archive/wiki_gaps.py'
python -B -X utf8 $gaps --report ./wiki-review
python -B -X utf8 $gaps --xml ./supplement.xml --html ./table.html --report ./wiki-review
python -B -X utf8 tools/wiki-archive/wiki_index.py --check
```

- 默认列出带片段、目标未收录、异常和已接通补充原件的重定向。每条以来源页计数。`wiki-gaps.html` 可离线搜索并按类型过滤，`wiki-gaps.json` 含明细，`missing-targets.txt` 用于核对不同的缺页标题。`review-queue.json` 只含尚无建议的待核项。重复运行刷新同名报告，编辑复核清单前先另存副本。
- 补充 XML 可用官方特殊导出页手动导出当前修订。`--xml` 接受一份或多份导出文件，使用独立的原件归档。只有正文重定向实际指到的其他空间目标会加入阅读索引。机器数据页供核对型号。三个正文空间仍用原归档的同步入口。补充原件可用 `wiki.py --store <主归档>/supplement verify` 复核。
- XML 只有模块调用时，可用浏览器打开报告中的固定修订，表格显示后另存为“网页，仅 HTML”。`--html` 接受一个或多个文件，校验站点、页面 ID、标题、修订号与正文范围，仅保存可核对的表格投影。浏览器原始文件留在用户指定目录。普通内链、同名重复 ID、图标和无 ID 的表格行不能充作锚点。缺失目标和标题不符不自动纠正。
- 复核时可在清单副本中填写 `suggest_title`、`suggest_rev`、`line`、`reason` 和 `confidence`，保留 `source`、`source_rev`、`target`、`target_rev`、`fragment`。建议页须为正文标题。用 `--reviews ./checked.json` 导入。引用另存的网页行时改用 `suggest_fragment` 和 `rendered_sha256`（取自 `entry.object_sha256`）。如另附 `machine` 数组（机器族、等级），须提供 `machine_rev`。
- 新修订、改名、跳转变化或受引用表格更新后，失效证据停止参与查询。`stale_tables` 和 `stale_reviews` 统计归档中已停用的历史记录。`wiki_index.py --check` 的 `fragment_evidence` 分项区分静态锚点、实页表格、可查记录及未定位项。`redirect_audit.unlocated_anchors` 包括能查到对应记录但不能证明网页锚点的情况。

## 使用面板

1. 在[灰机舰桥](https://club.huijiwiki.com/index.php?title=特殊:舰桥#/me/clientapi)确认 `gtnh` 的 `general_key` 已获批。详见[灰机 API 说明](https://huijiwiki.com/wiki/API)。审批期间可打开面板检查设置。
2. 双击 [sync-api.pyw](sync-api.pyw)，在遮罩框中输入 Key 并点「保存到本机」。程序用 Windows DPAPI 加密，密文在 `%LOCALAPPDATA%\GTNH-Agent-Tools\wiki-archive\gtnh-key.dpapi`。设置保存在同目录的 `api-panel.json`。环境变量 `HUIJI_API_KEY` 优先，清除本机密钥不会清除环境变量。换机或换账户请重新保存。不要将 Key 放进聊天、命令行参数、共享盘或截图。
3. 面板在没有已保存设置时预填 2 秒间隔，空归档上限 500 次，已有快照上限 100 次。启动后会记住本轮设置，后续可调低。若只想小额试跑，可先改为 10 次。只有点「开始同步」才连接 API，重试计入上限。
4. 确认授权可用、用量符合预期后，按需要调高上限再点「开始同步」。每次启动同步单独计数，续跑复用已核验的响应。上限在本轮内锁定。运行中可以修改间隔并点「应用」，范围 2–86400 秒，站方要求的额外等待仍生效。
5. 最小化可进系统托盘，再次打开同一入口可恢复窗口。需要中断时点「停止并保留断点」。等待中的请求可能需要到响应或超时才结束。退出时会等待当前操作安全结束。程序不注册开机启动或定时任务。

进度条表示本轮请求额度的使用比例。「本次扫描」每轮目录重新计数，「本轮下载」只计本次新收到的正文，断点重放不重复计入。「已复用」统计首轮扫描中直接复用的归档页。面板按申请页显示的每千次 1 点进行线性估算，取整、失败请求及实际扣费以灰机账单为准。请求上限不等同于燃料硬上限。

## 获取范围与完整性

- 面板和后台 API 仅从 `https://gtnh.huijiwiki.com/api.php` 读取 API 可见的词条（0）、指南（16）、Mod（1000）。保留全部重定向的独立原文。保留模板调用、表格、注释、文件引用与首尾空白。不展开模板，不下载贴图、NEI、Data 库或修订历史。没有浏览器插件、登录会话、网页采集或本地配对服务依赖。
- 每轮通过 `allpages` 和 `revisions` 重新核对目录，按页面 ID、修订号、UTC 时间和 SHA-1 判断更新。目录每次请求最多 500 页，正文按空间每批最多 50 页，以站方实际返回为准。只对新增、变化或无法核实的记录请求正文。旧 XML 原件可直接复用，缺少站方散列时可能需要重新取正文。
- 每个空间都非空且连续两次扫描一致才发布，最多三轮。完整核对只证明 API 可见范围内目录一致。未列出的旧文章仅从最新视图排除，历史快照和原件保留。扫描期间出现冲突时保留证据，下一次重新扫描。
- 站点原件和本地索引分开。只读获取数据，不写线上页面，不自动导入知识库，不执行文章中的代码。

### 隐私与分享

- 本机凭据由 Windows 加密保存。面板配置仅保存间隔与请求上限。含签名的 XML 地址通过本机进程环境变量 GTNH_WIKI_DUMP_URL 提供，避免作为命令行实参写入历史。不要分享密钥文件、浏览器导出、抓包或本机配置。
- API 同步按需读取修订与正文，不主动请求编辑者用户名、用户 ID 或编辑摘要。旧原件及导入的 XML 仍可能包含署名、编辑摘要或其他信息。原文、归档、报告及查询结果按本地资料保管，分享前另行检查。
- 命令行回执中的输出路径只显示末级名称。诊断会隐藏常见凭据及本机路径，参数错误不回显输入。排障优先提供状态码、阶段和请求次数，避免发送整个数据目录。

## 文件与诊断

默认根目录为 `cache/agent-tools/wiki-archive/gtnh/`。迁移时保留整个目录。

| 路径 | 用途 |
| --- | --- |
| `articles/latest.jsonl` | 当前本地文章。每行是 UTF-8 JSON，读取 `wikitext` 即得原始正文，另含标题、空间、页面与修订 ID、时间、散列和原件路径标识 |
| `supplement/` | 可选的独立 XML 归档、渲染表格与复核建议，随主归档迁移 |
| `search/` | 可重建的本地检索索引、发布记录和锁文件。归档原件单独保留 |
| `articles/latest.state.json` | 最新版校验及范围信息，与正文一起保留。已修改的受管正文会另存，遇到外来文件会停止 |
| `objects/` | 按 SHA-256 保存的 API JSON 响应、XML 等原件 |
| `current.json` 和 `snapshots/` | 当前快照指针及历次清单，旧快照可查 |
| `pending.jsonl` | 未完成的 API 断点。正常完成后移除 |
| `background/status.json` | 面板或无窗口入口的最近回执，含状态、请求数和错误提示。面板的实时日志仅留在窗口内 |

`budget_reached` 或 `cancelled` 可点开始继续。遇到 401、403 或 `api_error` 请检查审批、Key 有效期与余额。429 请延长间隔，稍后重试。`stale_scan` 表示已将冲突断点保存在 `background/stale-*.jsonl`，再次运行会从头核对。`different_scan` 表示断点范围或基准快照不同，保留原断点并核对原作业。若快照已发布但最新视图写入失败，解除占用后运行下方的 `latest`，无需再次联网。

## 无窗口后台获取

以下命令在项目根目录运行。使用同一 Windows 账户，显式传入 `--use-panel` 可沿用面板保存的密钥和预算，达到上限后退出。第一条只检查本地配置，第二条会实际请求并可能扣费。每轮都可从同范围断点自动续跑。

```powershell
python -B tools/wiki-archive/background.py --use-panel --check
pythonw -B tools/wiki-archive/sync-background.pyw --use-panel
```

不传 `--use-panel` 时保留原有独立配置。使用 API 须同时设置 `GTNH_WIKI_SOURCE=api`、`HUIJI_API_KEY` 和正整数 `HUIJI_MAX_REQUESTS`，移除其他 XML 来源变量。默认间隔 2 秒。单独保存面板密钥不会启用该模式。站方提供的当前版备份可用 `GTNH_WIKI_DUMP_FILE` 指定绝对路径或专用目录，或用 `GTNH_WIKI_DUMP_URL` 指定 HTTPS 备份直链，缺少格式后缀时指定 `GTNH_WIKI_DUMP_KIND`。后台 XML 来源只接受三个文章空间的当前修订，不会回退到 API。局部 XML 缺页不视为删除。

## 离线维护与命令行

下列命令不联网。使用其他归档时在子命令前加 `--store 路径`。单页提取输出要求新文件，查询旧快照可在 `extract`、`status`、`verify`、`list`、`articles` 后加 `--snapshot 编号`。

```powershell
python -B tools/wiki-archive/wiki.py status
python -B tools/wiki-archive/wiki.py verify
python -B tools/wiki-archive/wiki.py latest
python -B tools/wiki-archive/wiki.py extract --title 核电 --output ./nuclear.wikitext
python -B tools/wiki-archive/wiki.py list --articles --output ./articles.csv
```

本地旧 XML 仍可通过 `wiki.py ingest ./inbox` 导入，支持 xml、xml.gz、xml.bz2、xml.xz。保留完整文件，同一修订有冲突时停止。不要在未完成扫描期间切换输入来源。旧版浏览器目录、配对及网页导出流程已归档，不再需要导入浏览器进度。

高级命令 `wiki.py sync --articles --max-requests 10` 直接使用环境变量中的 Key，可能扣费。续跑须加 `--resume`。默认范围为文章，只有显式指定 `--pages-only` 或 `--with-media` 才会扩大到所有非负页面空间或同时下载媒体。仅在获准且确有需要时使用，媒体 CDN 需逐一指定 `--media-host`，文件下载不携带 Key，也不在 API 请求计数内。日常使用面板即可。

## 本地手动导出面板

已有离线采集任务可通过任务目录的 `start-panel.pyw` 启动。该入口使用 [manual_panel.py](manual_panel.py)、[页面模板](manual_panel.html) 和 [书签脚本](save-directory.js)，需要 Windows、Python 3.11+ 及任务已有的目录和 XML 接收脚本、计划与回执。它独立于 API 面板，无需填写密钥，不能独立初始化新的归档。

- 首次把「保存本页并翻页」拖入浏览器书签栏。点面板的目录链接，待站点页面加载后，每点一次书签保存一页并打开下一页。末页停下，站点验证或限流时暂停。书签只处理当前页的目录、重定向标记与导航，不读取登录凭据。浏览器不允许书签脚本时可用 Ctrl+S 保存仅 HTML 到任务指定的收件目录。
- 面板只在本机回环地址监听。任务指定的下载目录中，目录文件名为 `GTNH-AllPages-空间号-毫秒时间戳.html`，XML 请保留站点默认名。程序等待文件写完，调用本地目录核对和原件归档逻辑，更新任务记录和当前文章。面板上逐批点「下载 XML」向灰机提交标题，只请求当前修订。已提交但未返回的目录标题会单独列出。
- 下载若被取消，从面板显示的连续断点重开即可。请在面板确认已接收，勿只根据浏览器已翻页判断。点「停止接收」退出，关闭标签页后服务最多继续监视约 30 分钟。静态 `directory.html` 可看最近一次报告，不能启动自动接收。面板不设置开机启动，不自动请求站点。

## 离线测试

工具目录中运行 `python -B -X utf8 -m unittest discover`。Windows 设置 `$env:GTNH_PANEL_TEST='1'` 可覆盖实际 Tk 和托盘行为。测试使用合成响应、临时凭据和隔离目录，不访问站点。
