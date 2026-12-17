# SQLite、画板几何与项目文件

桌面、CLI 与本地 stdio MCP 共用 [Rust 领域核心](../crates/thoughtboard-core/src)。数据库版本、编辑器文档版本和项目文件版本各自演进。导出文件保留研究内容，本机配置及撤销历史不随项目迁移。

## SQLite v6

[迁移脚本](../migrations)按编号执行。已发布的迁移保留原义，新增字段或派生数据变化需同时考虑当前行、已应用的历史以及尚可重做的历史。

| 版本 | 关键内容                                                      |
| ---- | ------------------------------------------------------------- |
| v1   | 实体、稳定 ID、外键、同画板复合约束、操作记录                 |
| v2   | 文献元数据、区域外观与显示偏好                                |
| v3   | 命令历史、实体 revision 时钟、字号与连线偏好                  |
| v4   | 区域及连线来源、双端箭头及连接位置、已有历史迁移              |
| v5   | 项目文献集合、富文本标题、项目授权及操作范围索引              |
| v6   | 稳定资料库 ID、客户端最近请求记录、历史正文投影与操作范围修复 |

- SQLite 启用外键和 WAL。从 v1 至 v4 升级前通过 SQLite backup API 保存 `before-v5-*`，从 v5 升级前保存 `before-v6-*`。备份失败时终止对应升级。迁移快照只覆盖数据库，内嵌图片另存于 `assets`。
- `workspace_reference_selection` 来自同项目原有各板集合的并集。项目文献集合、全局文献实体和卡片引用分别维护。引用上的用途、备注及定位记录分别保存。
- 写入在同一事务内检查 `command_id`、相关 `expected_revision` 和需要的预览 `expected_change_seq`。`operations` 负责审计、幂等和变更序号。`history_entries` 保存最近 100 个内容命令的行级增量，撤销与重做跨重启保留。`history_state.version` 检查并发，`entity_revisions` 避免删除或恢复后的版本倒退。
- 资料库标识、界面偏好、客户端活动、授权和不可变图片文件不进入内容撤销历史。恢复出的项目默认不开放。已有授权随时可撤回，重放也需再次检查。[工具与授权说明](../docs/public/AGENT_GUIDE.md)

## 图文与区域

正文为 `editor_schema_version=1` 的 Lexical 状态。支持段落、文字、换行、列表及 `thought-image` 节点。图片节点记录 `assetId`、`blockId`、替代文字、显示宽度和归一化裁剪参数。原图单独存放。标题可保存受限的单段富文本，纯文本投影用于检索。

[几何 JSON Schema](region-geometry.v1.schema.json)描述独立的几何对象。区域行保存 `geometry_version` 与 `path`，统一使用画板世界坐标和 evenodd 填充。Rust 核心另做解析、坐标、元素数量和连通检查。新轮廓需要闭合，允许孔洞，不能留下分离的主体。改变轮廓不会自动重写成员列表。

`copy_region` 校验来源版本、预览序号和素材原件，在同一事务中给区域、卡片和内部连线生成新 ID。外部连线不复制，文献与素材可共用。卡内图片块的主键是 `(card_id, block_id)`。跨画板或跨项目复制保留溯源，整个复制操作占一步历史。

## .thoughtpack

[清单 JSON Schema](thoughtpack-manifest.v1.schema.json)与[完整示例](../examples/demo_workspace.thoughtpack)供互操作测试。格式为 ZIP，含 `manifest.json`、`data/*.json`、`assets/<sha256>.png` 或 `.jpg`、`README.txt` 与 `checksums.sha256`。

- `content_schema_version` 为 1。项目范围 `workspace` 必须有对应的 `source_workspace_id`，范围 `all` 不带该字段。导出单个项目时只带项目集合及卡片所需的文献。
- `1.0.0` 没有 `reading_anchor`。`1.1.0` 必须提供画板 ID 和可选的卡片 ID，恢复时映射到新对象。应用补丁版本更新不自动抬高最低读取版本。早期没有续读功能的构建请使用 `1.0.0`。
- [核心读取器](../crates/thoughtboard-core/src/pack/archive.rs)核查条目、路径、大小、重复名称、SHA-256、对象计数、图片内容、引用关系和续读位置。当前最多 8192 项，包文件和解压总量上限各 512 MiB，单个 JSON 上限 64 MiB。清单通过 schema 检查仍需执行完整读取校验。
- 预览不改写用户内容。恢复前重新核对包的 SHA-256，验证并恢复为独立副本。内容写入走同一个事务核心。恢复后原项目保留，授权从关闭开始，前一份项目的稳定引用不能代替新副本引用。

[备份和恢复步骤](../docs/public/QUICKSTART.md#备份与恢复) · [往返验证](../scripts/verify-reading.mjs) · [Rust 测试](../crates/thoughtboard-core/tests/pack.rs)
