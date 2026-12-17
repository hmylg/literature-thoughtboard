# Literature Thoughtboard · 文献思想工作板

[English](README.md) · **简体中文** · **[下载](docs/public/DOWNLOAD.zh-CN.md)** · [快速开始](docs/public/QUICKSTART.md) · [连接智能体](docs/public/AGENT_GUIDE.md)

**Your thoughts. Your data. Your AI.**\
**你的思想，你的数据，你的 AI。**

[![下载文献思想工作板，选择 Mac 或 Windows 安装包并查看安装说明。](docs/public/images/thoughtboard-download-zh.svg)](docs/public/DOWNLOAD.zh-CN.md)

<!-- downloads:start -->
**[0.1.5 正式版](https://github.com/hmylg/literature-thoughtboard/releases/tag/v0.1.5)** · [Mac (Apple 芯片) ↓ DMG](https://github.com/hmylg/literature-thoughtboard/releases/download/v0.1.5/literature-thoughtboard-0.1.5-macos-universal.dmg) · [Mac (Intel) ↓ DMG](https://github.com/hmylg/literature-thoughtboard/releases/download/v0.1.5/literature-thoughtboard-0.1.5-macos-universal.dmg) · [Windows x64 ↓ EXE](https://github.com/hmylg/literature-thoughtboard/releases/download/v0.1.5/literature-thoughtboard-0.1.5-windows-x64-setup.exe)
<!-- downloads:end -->

文献思想工作板是一款本地优先、开源的桌面应用，用于整理文献和梳理思路。你可以把论文里的证据、自己的解释和仍待回答的问题放在同一张画布上，画出它们之间的联系，也可以邀请自己选择的 AI 智能体一起整理。

![虚构研究示例的中文画板。左侧是三篇文献，右侧六张思想卡用连线和两个相交的区域组织起来。](docs/public/images/board.png)

*虚构研究示例 · 从左上角的温度分布图出发，沿着「设计对照」读一读，怎样才能分辨两种解释？*

## 开发缘起

从本科到博士阶段，我一直按年订阅 LiquidText，算来已有近五年。它陪我上课、读论文、梳理知识，也陪我度过了许多反复琢磨科研问题的时刻。

我尤其喜欢它的自由画布。我可以从几篇论文里各摘一段，摆在一起比较，连起有关联的想法，过些日子再循着线索回到原文。这改变了我阅读文献和组织知识的方式。

随着 Codex、Antigravity 和 Claude 逐渐融入我的日常学习与科研，我开始对自己的文献工作空间有了新的期待。

**我希望自己的 AI 不仅能够阅读文献，还能理解我记录下来的思考。**

比如，我为什么把两张图放在一起？当时觉得哪一步推理还缺证据？我希望 AI 能读懂我留下的观察和疑问，帮我发现遗漏的联系，在我的授权下整理、补充这些内容。我也想回到同一张画板，看清它改了什么，再接着往下想。

在原来的工作流程里，这些事很难连起来。于是，我和好友 Han 决定做一款自己的文献工作板。我们分别在 macOS 和 Windows 上使用 Codex 和 Claude Code 开发，也借助 ChatGPT、Claude 和 Gemini 反复讨论设计、测试想法、完善软件。

我们选择了轻量的桌面架构，把资料保存在本机，通过开放的 MCP 接口接入智能体。你可以自己保管数据，自由选择 AI 工具。我们也决定把项目开源，让每个人都能按自己的习惯修改、扩展它，做出真正属于自己的思想工作空间。

**希望它能为大家的学习、工作和生活带来一些帮助，也希望你自己的思想，能够与你自己的 AI 一同比翼双飞。**

## 核心功能

| 在画板上 | 可以做什么 |
| --- | --- |
| 记录思考 | 在图文思想卡上记下观察、推断与疑问，在连线上写出理由。 |
| 追溯出处 | 从共享文献库关联一篇或多篇论文。为每处引用单独记录页码、图号、用途和备注，也能从文献反查卡片。 |
| 组织思路 | 同一张卡可属于多个区域。调整轮廓不会改变已确认的成员。跨项目复制区域会生成新的卡片、区域和内部连线，保留文献关联。 |
| 邀请 AI | 按项目授权，让外部智能体检索、比较笔记，或在获得编辑权限后更新画板。 |
| 回顾修改 | 保存时检查版本冲突。资料库保留最近 100 条可撤销的内容操作，重启后仍能撤销和重做。 |
| 离线使用 | 无需注册工作板账号或连接模型即可编辑、备份、迁移项目。 |

## 从证据到思考

读完一篇论文，你还记得自己为什么留下那幅图吗？它支持了某个判断，还是让你产生了新的疑问？

在欢迎页点「预览示例项目 → 导入并打开」。已有项目时，从「更多操作 → 使用帮助 → 开始使用」也能找到[虚构研究示例](examples/demo_workspace.thoughtpack)。

1. 在第一张画板，点「温度场的差异」下方的「设计对照」，读一读这条连线里的理由。
2. 按 ⌘F 或 Ctrl+F，把搜索范围切到「当前项目」，输入 **图 3b**。两张画板各有一条结果。
3. 选「复核图 3b 的实验条件」，点卡片底部的文献，查看「反证 · 第 17 页」。点「回到刚才」返回原处。

![搜索图 3b。第一张卡的出处提醒核对测点，另一张画板的卡片要求复核实验条件。](docs/public/images/figure-3b-zh.png)

*同一篇虚构文献，在第一张卡里引出疑问，在第二张卡里用作反证。[展开看第二张卡的出处](docs/public/images/counterexample.png)*

这里的文献、作者、页码和数据均为虚构。工作板保存你记录的出处和判断。证据能否支撑结论，仍要回到论文原文核对。

## 让自己的 AI 参与思考

**One workspace, two ways to think.**\
**同一个思想空间，两种思考方式。**

![你可以独立记录和回看出处。外部智能体经授权读取画板，提出建议。你可以继续阅读，或授权它通过 MCP 写回。](docs/public/images/thoughtboard-collaboration-zh.svg)

**先用只读权限试一试。** 在「更多操作 → 连接智能体」中，只把虚构示例设为「只读」，保存授权并连接客户端。可以请它完成这个任务。

> 请在示例项目里查找与「图 3b」有关的思想卡。同一篇文献为什么在一处引出疑问，在另一处用作反证？列出已记录的出处和仍需核验的实验条件，把原有笔记与你的建议分开。暂时不要修改画板。

**需要写回时再授权。** 项目默认「不开放」。写入需要项目设为「可编辑」，且 MCP 进程允许写入。建议先审阅方案，再请智能体预演批量修改。正式提交时会检查权限和版本，任一步失败整批回滚。成功后在撤销历史范围内可整批撤销。审阅建议由你和客户端完成。

本地 MCP（Model Context Protocol）服务提供 33 个工具。应用提供 Codex、Claude Code 和 Antigravity 的配置入口，其他支持本地 stdio MCP 的客户端可手动配置。请在实际客户端里验证读取范围。Antigravity 登录后的完整流程仍待验证。[配置步骤与权限图](docs/public/AGENT_GUIDE.md)

## 安装与启动

**[选择安装包](docs/public/DOWNLOAD.zh-CN.md)**，或查看[图解安装步骤](docs/public/QUICKSTART.md#安装)。请只从本项目的 GitHub Releases 页面下载。升级前请先导出一份完整的 `.thoughtpack` 存档。

- **macOS** · 两个 Mac 入口下载的是同一个通用安装包。打开 DMG，把应用拖入「应用程序」，推出磁盘映像后启动。可搜「文献工作板」或「Literature Thoughtboard」。已在 Apple 芯片 Mac 上验证原生运行，Intel Mac 实机待测。当前使用临时签名，未做 Developer ID 签名和 Apple 公证。[遇到 Mac 系统提示时先看这里](docs/public/QUICKSTART.md#macos)。
- **Windows x64** · 运行 EXE，为当前用户安装，从桌面或「开始」菜单启动。缺少 WebView2 时可能需要联网。升级、重装或卸载都不会删除你的项目、文献和图片。安装包尚未签名，[遇到系统提示时先看这里](docs/public/DOWNLOAD.zh-CN.md#windows)。

[图解安装与常见问题](docs/public/QUICKSTART.md) · [构建与发布核对](docs/public/RELEASE.md)

### 从源码启动

准备 Git、Node.js 24、pnpm 11.25.0、Python 3.11 或更高版本、rustup 和 [Tauri 系统依赖](https://v2.tauri.app/start/prerequisites/)。工具链文件指定 Rust 1.99.1。macOS 需要 Xcode 命令行工具，Windows x64 需要 MSVC C++ 桌面开发组件和 WebView2。

```sh
pnpm install --frozen-lockfile
pnpm desktop
```

`pnpm desktop` 会构建随附的 MCP 进程并打开桌面窗口。普通浏览器中的 `pnpm dev` 只能预览前端。开发版默认与安装版共用平台资料库，试验前可按[开发指南](CONTRIBUTING.md)指定独立目录。

### 打开新手画板

在欢迎页或项目首页选择「打开新手画板」。拖动 01 卡右上角的六个点，在 02 写一句话，添加一张卡，再删除 03 并撤销。左侧会显示进度，下排可以练习查出处、读连线、移动一组卡片。

练习保存在独立项目里。下次点「继续新手练习」，或从「使用帮助 → 开始使用 → 另开一份练习」重新开始。欢迎页、项目首页和画板的「更多操作」都可切换简体中文和英文，已有内容保留原文。

[查看新手画板](docs/public/images/practice.png) · [中文练习存档](examples/quick_start.thoughtpack) · [操作与快捷键](docs/public/QUICKSTART.md)

## 技术架构

![桌面应用、外部智能体和命令行工具都经过同一套 Rust 核心。日常数据保存在本机资料库，项目可以单独导出、校验和恢复。](docs/public/images/thoughtboard-architecture-zh.svg)

画板用 React、React Flow、Lexical、SVG 和 Paper.js 呈现卡片、富文本、连线与区域。桌面端的 Tauri 命令、本地 MCP 服务和 CLI 共用 Rust 核心，由它统一处理对象标识、权限、版本、事务与操作历史。撤销内容不会恢复旧的项目授权。

结构化数据保存在 SQLite，原图和裁剪参数分开保存。界面显示「已保存」时，本机数据库事务已经提交。[数据格式](schemas/README.md) · [版本记录](CHANGELOG.md)

## 本地数据与隐私

- **备份与换机** · 从「更多操作 → 导出项目文件」导出一个项目或备份全库。看到「已导出并通过校验」后，点「打开存档文件夹」，把 `.thoughtpack` 复制到另一处可信存储。换机时选「打开项目文件」，核对预览后「恢复并打开」。副本相互独立，不会自动合并。
- **分享前检查原图** · 存档采用 ZIP 兼容格式，含清单、结构化数据、内嵌原图和裁剪参数。应用会自动校验存档。存档未加密，裁掉的部分仍在原图中。外链 PDF、未保存的草稿、历史记录、客户端配置和项目授权均不随存档迁移。
- **区分本地与外部服务** · 外部客户端可能把获准读取的材料发给模型服务。项目授权只约束工作板提供的工具。能直接访问本机文件的程序仍受操作系统权限管理。

当前没有内置 PDF 阅读器、全文 OCR、论文自动下载或核验、大语言模型、云同步或多人实时协作。[安全说明](SECURITY.md)

## 作者与贡献者

### 人类作者与主要贡献者

- **[王涵予](https://github.com/hmylg)** — 项目发起者，负责产品设计与 macOS 端开发。
- **[Han](https://github.com/han-w-arch)** — 共同作者，负责 Windows 端开发、优化与测试。

### AI 协作者

我们借助 **ChatGPT、Claude 和 Gemini** 讨论设计、梳理问题、完善文档，使用 **Codex 和 Claude Code** 开发和调试。设计取舍、代码审阅和发布由项目作者负责。

**Built by humans, with AI, for humans and AI.**\
由人类与 AI 共同构建，为人类与 AI 的协作而生。

## 致谢与贡献

感谢 LiquidText、Heptabase、MarginNote 和 Miro 在阅读、摘记和可视化思考方面带给我们的启发。

欢迎分享你怎样用画板读论文、提出改进建议、报告问题，或按自己的研究习惯修改它。[贡献指南](CONTRIBUTING.md)

## 许可证

[MIT 许可证](LICENSE) © 2026 Literature Thoughtboard contributors。依赖项沿用各自的许可证。详见[第三方声明](THIRD_PARTY_NOTICES.txt)、[依赖清单](third-party/inventory.json)和 [Rust 标准库声明](third-party/RUST-COPYRIGHT.html)。
