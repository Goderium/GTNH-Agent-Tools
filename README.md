# GTNH Agent Tools

供 Agent 使用的 GTNH 工具集。

各工具位于 `tools/` 下，其 README 提供运行依赖、输入输出和调用示例。

| 工具 | 用途 | Agent 入口 |
| --- | --- | --- |
| [GTNH 中文 Wiki 查询与归档](tools/wiki-archive/README.md) | 离线检索标题、别名、正文和模板字段，按修订回读原文。支持授权 API 同步与 XML 归档 | [本地查询](tools/wiki-archive/README.md#本地-wiki-原文查询) · [API 控制面板](tools/wiki-archive/sync-api.pyw) · [后台同步](tools/wiki-archive/README.md#无窗口后台获取) · [命令行](tools/wiki-archive/wiki.py) |
| [构建历史](tools/build-history/README.md) | 保存、列出和恢复构建快照，校验文件完整性 | [PowerShell](tools/build-history/build-history.ps1) |
| [Prism 部署](tools/minecraft-scripts/README.md) | 向指定实例安装模组 JAR，替换前备份旧包 | [PowerShell](tools/minecraft-scripts/install-prism-mod.ps1) |
| [GTNH Tooltip 工作台](tools/tooltip-preview/README.md) | 从 Java 预览 Tooltip 和 MUI2 面板，按配方池布局与手填内容生成 NEI 页，从主机字段和同步 NBT 生成三录仪与 Waila 预览 | [命令行](tools/tooltip-preview/agent.mjs) · [离线 HTML](tools/tooltip-preview/index.html) |
| [多方块与建筑结构预览](tools/structure-preview/README.md) | 将建筑投影、GT 结构和逐格清单打包成可旋转、剖切、查格和对照的三维预览，支持贴图、异形构件和日光 | [命令行](tools/structure-preview/agent.py) · [样例](tools/structure-preview/examples/press.json) |
| [Java 离屏动画预览](tools/offscreen-preview/README.md) | 用 LWJGL 2 渲染合成场景和结构模型，导出 PNG、MP4 和逐帧数据 | [命令行](tools/offscreen-preview/agent.py) |

工作台随附源码和合成样例。预览所需的目标模组源码、游戏字体和客户端配置由使用者在请求文件中指定。

MUI2 从 Java 面板工厂或 drawable 字段输出 PNG 和单文件 HTML。多页面板从同一源码入口生成，共享控件和同步状态。Agent 可切页、调节控件、读取回执，并导出操作后的画面。[调用说明](tools/tooltip-preview/README.md#mui2-面板与绘制) · [分页示例](tools/tooltip-preview/examples/mui2-pages.json) · [滑块示例](tools/tooltip-preview/examples/mui2-slider.json)

## 本地文件

请把凭据、客户端配置和实际游戏数据放在仓库外。缓存、快照和预览输出默认留在本地。分享报告或日志前，请检查文件名、路径和输入内容。
