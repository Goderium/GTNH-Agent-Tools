# 给 Prism 实例安装模组

关闭游戏后，用 PowerShell 7 从工具集根目录运行 [install-prism-mod.ps1](install-prism-mod.ps1)。把示例路径换成实例根目录和已构建的模组 JAR。

```powershell
$instance = Join-Path $HOME 'Prism\instances\Example'
$jar = Join-Path $HOME 'Downloads\ExampleMod-1.0.jar'
.\tools\minecraft-scripts\install-prism-mod.ps1 -InstanceRoot $instance -Artifact $jar -WhatIf
```

核对预览后去掉 `-WhatIf` 执行。实例须有 `instance.cfg` 和唯一的 `.minecraft/mods` 或 `minecraft/mods` 目录。

脚本从 `mcmod.info` 读取单个模组 ID，在 `mods` 和 `mods/1.7.10` 中查找旧包。首次安装放入 `mods`，更新时沿用旧包所在目录。内容相同则跳过。发现多个旧包或同名冲突时停止。缺少有效元数据的旧包无法按 ID 识别，请先核对目录。

替换时，旧包保存在实例的 `mod-backups` 下，回执中的 `Backup` 给出具体路径。恢复时关闭游戏，再用备份 JAR 作为 `-Artifact` 运行同一命令。
