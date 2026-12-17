# 把本地工作板连接到智能体

[返回首页](../../README.zh-CN.md) · [英文简要步骤](GUIDE.en.md#connecting-a-local-agent) · [离线图解源文件](../../apps/desktop/public/guide/index.html)

工作板自带 `thoughtboard-mcp`。支持本地 stdio MCP 的客户端可以启动它，读取或编辑你授权的项目。它与桌面窗口使用相同的 Rust 核心和资料库，无需启动网络服务。

**先试虚构示例。** 智能体客户端可以把已读取的材料发给外部模型服务。请先核对客户端的数据处理方式以及你对材料的分享权限。项目授权只约束工作板工具，能直接访问资料目录的本机程序仍受系统文件权限管理。

## 先建立只读连接

1. 导入[虚构示例](QUICKSTART.md#跟着示例读一张画板)。打开「更多操作 → 连接智能体」，也可从项目首页进入。点「看图解步骤」能在应用内离线查看截图。
2. 只把示例项目设为「只读」，点击「保存项目授权」。新建和恢复的项目初始状态都是「不开放」。
3. 选择 Claude Code、Codex 或 Antigravity 及配置范围。使用项目配置时选「只在一个项目文件夹」，填客户端实际打开的目录。先核对将写入的文件，再点「一键配置」。已有设置会先在旁边备份。配置、备份和生成的命令可能含有私人路径，请勿提交。
4. 手动方式可以复制命令或连接配置。选择「其他智能体 / 自建客户端」可获取本机程序位置和参数。保留参数的分隔方式，勿把整行命令当作一个文件名或远程地址。
5. 点「检查本地连接」，确认本地组件可以握手和列出工具。随后让实际客户端重新加载配置，按客户端要求完成审批，在新对话中执行下面的只读请求。

> 请调用 tb_list_workspaces，列出我开放的项目。在虚构示例中查找「图 3b」，分别列出疑问和反证关联的卡片、画板与出处。不要改动内容。

**怎样判断成功？** 本地握手通过可确认组件能启动。客户端能读出你授权的示例、看不到未授权项目，才验证了实际连接和读取范围。「最近请求」只表示曾收到调用。要断开访问，把项目改回「不开放」并保存。此前发给客户端的内容无法通过撤销授权收回。

## 使用 Google Antigravity

选择 **Antigravity**。填写在客户端打开的工作区文件夹，核对按钮上方的文件路径。这里的文件夹决定哪些对话能找到工具。能读、能改哪些内容仍由工作板的项目授权决定。

| 范围 | 配置文件 |
| --- | --- |
| 只在一个项目文件夹（推荐） | 所选文件夹下的 `.agents/mcp_config.json` |
| 所有文件夹 | 用户主目录下的 `.gemini/config/mcp_config.json` |

配置完成后在同一工作区刷新 **MCP Servers** 或重新打开 Antigravity。新开对话，请它调用 `tb_list_workspaces`。回到工作板点「刷新客户端记录」，可以核对 `antigravity` 的最近请求。

应用会保留停用状态和工具筛选。若提示同名远程服务、自定义启动参数或配置路径是链接，先核对原设置。旧版客户端使用不同位置时，按客户端显示的路径手动合并 `mcpServers` 下的 `thoughtboard`，保留原有服务和权限限制。请勿把配置和备份提交到 Git。[Google 官方 MCP 配置说明](https://antigravity.google/docs/mcp/)

## 阅读与定位

| 目的 | 调用及注意事项 |
| --- | --- |
| 找到正确的板 | 用 `tb_list_workspaces`、`tb_list_boards` 和 `tb_get_board_outline` 核对名称及 ID。遇到同名对象，请先确认。 |
| 按原文索引查卡片 | `tb_search` 的 `scope` 选 `cards`，查询页码、图号或引用用途。`tb_get_reference` 可按 `board_id` 和 `role` 过滤引用，保留游标续读。 |
| 解释一个区域 | 在区域面板选「复制引用给智能体」，用 `tb_resolve_reference` 定位后调用 `tb_get_region_context`。按名称查找时先用 `tb_search` 的 `regions` 范围。 |
| 补读材料 | 先核对 `coverage.sections`、`next_cursor` 和 `omitted.recoveries`。即使没有下一页，长字段仍可能需要 `tb_get_text`。需要原图时再明确调用 `tb_get_asset`。 |

区域上下文按一次只读事务返回成员卡、成员关系、引用及文献、连线、外部端点和图片信息。成员由确认过的关系决定。外部端点只提供必要信息。默认不附图像字节或私人路径。

以相同参数和 `next_cursor` 翻页，每一页都检查授权。遇到 `STALE_CURSOR` 时从第一页重新获取。稳定引用含资料库、项目、画板、对象及版本，引用本身不授予权限。恢复后请重新授权并复制新引用。

## 再决定是否编辑

![项目默认不开放。只读可检索。可编辑还需进程允许写入。批量修改可预演，提交时整批成功或整批回滚。](images/thoughtboard-permissions-zh.svg)

保存项目「可编辑」授权，并让客户端进程带 `--allow-write`。两者都需要。重复指定 `--workspace` 可以进一步收窄项目范围。修改共享文献元数据要求有权编辑使用它的所有项目。

- 每次新写入使用新的 UUID 作为 `command_id`。仅在重试完全相同的请求时复用同一个 ID。更新传入刚读取的 `expected_revision`。遇到 `CONFLICT` 先重新读取并比较。
- `tb_link_card_reference` 的 `role` 和 `note` 在省略时保留，显式 `null` 会清空。常用角色是 `supports`、`opposes`、`contrast` 和 `question`。保持用户自定义用途。
- `tb_apply_batch` 支持 1 至 50 个动作。先以 `dry_run: true` 预演并检查范围。正式提交生成独立的新 ID，任一步失败整体回滚。一次成功批量只占一条撤销记录。
- `tb_export_pack` 默认不能写出文件。只有显式指定 `--export-dir` 后，才可在该目录将可读项目导出为新文件。它不携带窗口续读位置。全库备份和恢复请在桌面端进行。

下面是批量预演的参数示意。使用真实的已授权画板 ID 并生成新的命令 ID。预演时请保持 `dry_run` 为真。

```json
{
  "command_id": "<new UUID>",
  "dry_run": true,
  "commands": [
    {
      "key": "question",
      "action": {
        "kind": "create_rich_card",
        "board_id": "<authorized board ID>",
        "title": "怎样核对这张图？",
        "plain_text": "先明确两个测点的采样间隔。"
      }
    }
  ]
}
```

## 工具索引

以当前客户端的 `tools/list` 返回的输入输出 schema 为准。0.1.4 提供 33 个工具。

| 用途 | 名称 |
| --- | --- |
| 导航与查找 | `tb_list_workspaces`、`tb_list_boards`、`tb_get_board_outline`、`tb_search`、`tb_resolve_reference` |
| 读取 | `tb_get_card`、`tb_get_reference`、`tb_get_region`、`tb_get_region_context`、`tb_get_edges`、`tb_get_asset`、`tb_get_changes`、`tb_get_text` |
| 文献与卡片 | `tb_create_reference`、`tb_update_reference`、`tb_create_card`、`tb_update_card`、`tb_update_card_title`、`tb_edit_card_text`、`tb_link_card_reference`、`tb_unlink_card_reference` |
| 区域 | `tb_create_region`、`tb_edit_region_geometry`、`tb_add_region_members`、`tb_remove_region_members`、`tb_move_region_with_members` |
| 连线与复制 | `tb_put_edge`、`tb_delete_edge`、`tb_preview_region_copy`、`tb_copy_region` |
| 项目与事务 | `tb_create_board`、`tb_apply_batch`、`tb_export_pack` |

## 常见问题

**客户端返回空列表。** 先检查已保存授权，确认客户端与桌面端使用同一资料库，进程级限制没有排除该项目。移动或重装应用后，检查程序路径是否仍有效。

**能读不能写。** 检查项目权限、客户端启动参数和工具审批。共享文献的其他项目没有编辑权限时，请保留共享条目，在当前卡片的出处里记录自己的判断。

**为什么智能体没有读到刚输入的字？** 工具只读取已提交的内容。先等「已保存」，再重新读取。界面有未保存草稿时先比较版本，避免覆盖。

开发者可按[构建文档](RELEASE.md)运行 `pnpm test:mcp`，用独立协议客户端与临时资料库验证读写、撤权、分页、冲突和批量回滚。
