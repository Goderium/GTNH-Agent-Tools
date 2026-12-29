# 构建快照

用 Windows PowerShell 5.1 或 Windows 上的 PowerShell 7 保存一组文件，按项目和分支查找快照，再恢复到新目录。只需脚本和同目录的 `BuildHistory.psm1`。

## 快速试用

从仓库根目录运行。示例在临时目录中生成两个文本文件作为模拟构建产物，归档与恢复结果都保留在 `$demo` 下。

```powershell
$scriptPath = Join-Path $PWD 'tools\build-history\build-history.ps1'
$demo = Join-Path $env:TEMP ('snapshot-demo-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $demo
$files = @((Join-Path $demo 'example.txt'), (Join-Path $demo 'version.txt'))
Set-Content -LiteralPath $files[0] -Value 'sample output' -Encoding UTF8
Set-Content -LiteralPath $files[1] -Value '1.0' -Encoding UTF8

$options = @{
    Project = 'example-mod'
    Branch = 'feature/preview'
    ArchiveRoot = Join-Path $demo 'archive'
}
& $scriptPath Save @options -Files $files
$latest = & $scriptPath List @options | Select-Object -First 1
$target = Join-Path $demo 'restored'
& $scriptPath Restore @options -Snapshot $latest.Name -Destination $target
Get-ChildItem -LiteralPath $target
```

## 输入和校验

- `-Project` 接受 1 至 100 位英文字母、数字、下划线、点和短横线，首字符须为字母、数字或下划线。使用可作 Windows 目录名的标识。分支名传原文，脚本会把 `/` 等字符编码后用于目录名。
- `Save` 要求 `-Branch` 和 `-Files`。显式传入一个或多个普通文件，文件名须互不重复。脚本计算 SHA-256，复制到临时目录，回读校验副本与清单后才生成快照。返回值为快照目录对象。
- `List` 检查清单，按分支列出快照目录对象，每个分支内从新到旧排列。省略 `-Branch` 可查询整个项目。查询时不会重新计算文件哈希。
- `Restore` 要求 `-Branch`、`-Snapshot` 和 `-Destination`。快照名取自查询结果的 `Name`。目标必须位于归档目录外，父目录已存在，目标目录尚未创建。脚本核对清单、文件集合、长度和 SHA-256，再回读恢复副本并返回新目录。恢复结果只含原文件。

默认归档位置为仓库下的 `archives/builds/<项目>/by-branch/<编码分支>/<时间戳>/`。可用 `-ArchiveRoot` 指定其他位置替代 `archives/builds`。工具会在项目的 `by-branch` 下创建锁文件，在快照内写入 `.gtnh-build.json`，记录项目、分支、快照名、文件名、字节数和 SHA-256。已有快照会一直保留。

使用可信的归档目录，避开符号链接和目录联接。哈希能发现文件与清单不一致，无法确认清单本身的来源。
