import { locale } from './i18n';

// Translate core-authored notices at the desktop boundary only. Keep the Rust
// protocol, persisted history, paths, and any user-supplied values unchanged.
const messages: Record<string, string> = {
  此操作超出当前项目的编辑授权: 'Edit access does not cover this action.',
  该资料未在应用中授权给智能体: 'The agent does not have access to this item.',
  布局区域必须属于目标画板: 'The region must be on the destination board.',
  '新文献须指定授权项目中的 include_board_id':
    'Choose a board in an authorized project for this reference.',
  '该操作只在桌面应用中提供；智能体不能修改授权或撤销整个资料库':
    'Only the desktop app can change permissions or undo library changes.',
  授权项目过多: 'Too many authorized projects.',
  授权模式或项目重复: 'Check for duplicate projects or invalid permissions.',
  '批量操作需要 1–50 条且小于 4 MB':
    'Use 1–50 actions and keep the batch under 4 MB.',
  '批量 key 必须唯一，且仅含字母、数字、下划线':
    'Use unique batch keys with letters, numbers, and underscores only.',
  '批量引用格式为 $key.id': 'Use $key.id for batch references.',
  '批量引用字段仅支持 id、board_id、revision':
    'Only id, board_id, and revision can be referenced.',
  批量引用尚未创建或字段不存在: 'That item or field does not exist yet.',
  '区域上下文 cursor 无效或与请求不匹配；请从第一页读取':
    'Start again on the first page. The region cursor is invalid.',
  对象标识超出上下文返回预算: 'The object IDs exceed the response limit.',
  '有效 region_id；limit 为 1–100；max_bytes 为 16384–1048576':
    'Use a valid region ID, a limit of 1–100, and a size of 16,384–1,048,576 bytes.',
  '该区域的相关资料已变化，请丢弃已收集页面并从第一页读取':
    'The region changed. Start again on the first page.',
  '区域信息超出返回预算，请增大 max_bytes':
    'Increase max_bytes to read this region.',
  返回预算不足以推进分页: 'Increase the response limit to continue.',
  区域上下文超出返回预算: 'Region details exceed the response limit.',
  '需要有效对象 ID': 'Enter a valid object ID.',
  'limit 为 1–100，查询小于 1000 字节，序号非负':
    'Use a limit of 1–100, a query under 1,000 bytes, and a nonnegative sequence number.',
  '分页 cursor 无效': 'Invalid page cursor.',
  '资料已变化，请从第一页重新读取':
    'The data changed. Start again on the first page.',
  'scope 为 all/cards/references/regions':
    'Choose all, cards, references, or regions.',
  未知读取操作: 'Unknown read operation.',
  '新开一个对话，然后说「列出 thoughtboard 获准的项目」确认连接。':
    'Start a new chat and ask the agent to list the projects available to thoughtboard.',
  '--client 只能是 claude、codex 或 antigravity':
    'Choose claude, codex, or antigravity.',
  '--scope 只能是 project 或 user': 'Choose project or user.',
  无法确定用户目录: 'Couldn’t locate your home folder.',
  '所有文件夹的配置由客户端运行时频繁改写；若写入后被改回，请完全退出该客户端再点一次。':
    'If the client overwrites your settings, quit it completely and try again.',
  请填写要连接的项目文件夹: 'Enter the project folder.',
  请填写项目文件夹的完整路径: 'Enter the full path to the project folder.',
  'Antigravity 已有同名的非本地或格式异常的 thoughtboard 配置，请先手动核对。原文件未修改。':
    'The existing Antigravity entry is remote or has an unexpected format. Check it manually. The file is unchanged.',
  'Antigravity 的 thoughtboard 包含自定义启动参数。请使用手动方式合并，保留原有权限限制。原文件未修改。':
    'This Antigravity entry uses custom arguments. Merge the settings manually and keep existing access restrictions. The file is unchanged.',
  配置路径无效: 'Invalid settings path.',
  '已保留 thoughtboard 的停用设置。如需连接，请在 Antigravity 的 MCP Servers 中启用它。':
    'The existing connection is still disabled. To connect, enable thoughtboard in Antigravity’s MCP Servers.',
  'Codex 只在「受信任」的文件夹读取项目配置：第一次在 Codex 打开这个文件夹时，请选择信任。':
    'Codex reads project settings only in trusted folders. Review the trust prompt when you first open this folder in Codex.',
  '在 Antigravity 中打开所选文件夹，刷新 MCP Servers。新开一个对话，然后说「列出 thoughtboard 获准的项目」确认连接。':
    'Open the selected folder in Antigravity and refresh MCP Servers. Start a new chat and ask the agent to list the projects available to thoughtboard.',
  '重新打开 Antigravity 或刷新 MCP Servers。新开一个对话，然后说「列出 thoughtboard 获准的项目」确认连接。':
    'Reopen Antigravity or refresh MCP Servers. Start a new chat and ask the agent to list the projects available to thoughtboard.',
  '重新读取后 thoughtboard 配置不一致':
    'The saved thoughtboard settings don’t match the requested settings.',
  '现有文件顶层不是 JSON 对象，未修改':
    'The existing file must contain a JSON object. The file is unchanged.',
  'JSON 字符串未结束': 'Unclosed JSON string.',
  'JSON 括号未闭合': 'Unclosed JSON bracket.',
  'JSON 意外结束': 'Unexpected end of JSON.',
  'JSON 缺少冒号': 'Missing colon in JSON.',
  'JSON 对象格式异常': 'Invalid JSON object.',
  '生成的 JSON 与预期不一致（未写入）':
    'The generated settings differ from the expected JSON. Nothing was written.',
  'mcpServers 不是对象，未修改':
    'mcpServers must be an object. The file is unchanged.',
  '文件里有重复的 mcpServers 键，未修改':
    'Duplicate mcpServers keys. The file is unchanged.',
  'enabledMcpjsonServers 不是数组，未修改':
    'enabledMcpjsonServers must be an array. The file is unchanged.',
  'config.toml 用内联方式定义了 mcp_servers，无法安全自动修改；请手动粘贴配置':
    'This config.toml uses an inline mcp_servers table. Add the settings manually.',
  '生成的 config.toml 与预期不一致（未写入）':
    'The generated config.toml differs from the expected settings. Nothing was written.',
  '该字段或所属对象已变化；请重新读取上下文并从字段第一页开始':
    'The field or item changed. Reload the context and start on the first page.',
  '文字 cursor 无效或与请求不匹配；请从第一页读取':
    'Invalid text cursor. Start again on the first page.',
  'entity_type 与 field 组合无效；请使用工具说明中的字段':
    'The field does not match this object type.',
  '需要有效对象/字段；max_bytes 为 2048–65536；expected_sha256 为 64 位十六进制 SHA-256':
    'Check the object, field, byte limit, and SHA-256 digest.',
  '仅 card_reference/image_usage 需要 related_id':
    'Only citations and images use a related ID.',
  '文字字段标识超出返回预算，请增加 max_bytes':
    'Increase max_bytes to read this field.',
  '图片限制为 10 MiB': 'Images must be 10 MiB or smaller.',
  无法识别图片: 'Unrecognized image format.',
  'M0 支持 PNG / JPEG 图片': 'Choose a PNG or JPEG image.',
  图片损坏或像素尺寸超过限制:
    'The image is damaged or exceeds the pixel limit.',
  资料库里已有同名但内容不同的图片:
    'Another image in the library has the same name but different content.',
  已有图片的素材记录与文件不一致: 'The image doesn’t match its library record.',
  '无效 asset id': 'Invalid image ID.',
  素材路径无效: 'Invalid image path.',
  素材路径超出数据目录: 'The image is outside the library folder.',
  素材校验不通过: 'Image verification failed.',
  卡片尺寸无效: 'Invalid card size.',
  不能同时指定视口和固定位置: 'Choose either a viewport or a fixed position.',
  'x/y 必须同时提供，且不能与 near_region_id 同用':
    'Provide both coordinates or a nearby region.',
  画布视口无效: 'Invalid board viewport.',
  '附近没有可用位置，请双击空白处':
    'No space nearby. Double-click an empty spot on the board.',
  '附近没有可用位置；请明确指定 x/y': 'No space nearby. Specify a position.',
  '文字编辑需要 1–50 步且小于 1 MB':
    'Use 1–50 edits and keep the text under 1 MB.',
  追加段落不能为空: 'Enter text for the new paragraph.',
  正文格式无效: 'Invalid body format.',
  查找文字不能为空: 'Enter text to find.',
  '查找文字匹配多处；请提供更完整且唯一的文字':
    'Several matches found. Enter a longer, unique phrase.',
  '未找到唯一连续文字；不能跨段落、换行节点或图片匹配':
    'No unique match within one line of text. Matches can’t span paragraphs, line breaks, or images.',
  '名称不能为空且不得超过 1000 字节': 'Enter a name of up to 1,000 bytes.',
  '资料库已变化，请刷新后重新核对删除影响':
    'The library changed. Review what will be deleted and try again.',
  位置无效: 'Invalid position.',
  '文献 patch 必须为对象': 'Reference changes must form an object.',
  '出处必须关联到本卡，且用途不超过 100 字节、备注不超过 100000 字节':
    'Link the source to this card. Keep the role under 100 bytes and the note under 100,000 bytes.',
  单卡文献关联过多: 'This card has too many references.',
  '区域颜色、透明度或描述无效':
    'Check the region color, opacity, and description.',
  界面设置超出范围: 'Display settings are out of range.',
  无法定位应用目录: 'Couldn’t locate the app folder.',
  '未找到本地智能体组件，请重新构建或安装完整应用':
    'The local agent service is missing. Reinstall the full app.',
  '本地组件未完成 MCP 握手':
    'The local service didn’t complete the MCP handshake.',
  无法读取本地工具列表: 'Couldn’t load the list of local tools.',
  本地组件连接超时: 'The connection to the local service timed out.',
  无效复制命令: 'Invalid copy request.',
  复制位置无效: 'Invalid destination.',
  '复制范围已变化，请刷新预览；当前资料未改变':
    'The selection changed. Refresh the preview. Nothing was copied.',
  复制位置超出范围: 'The destination is outside the board.',
  '无效 SVG path': 'Invalid SVG path.',
  区域轮廓语法无效: 'Invalid region outline.',
  区域轮廓超出范围: 'The outline extends beyond the board.',
  '区域轮廓过于复杂，请减少轮廓数量':
    'The outline is too complex. Use fewer shapes.',
  '区域必须保持连通；请从现有区域向外扩展，擦除时不要切成分离的小块':
    'Keep the region connected. Extend it from the existing outline and avoid erasing through it.',
  恢复项目文件: 'Restore project',
  新建工作空间: 'New project',
  重命名工作空间: 'Rename project',
  新建思想卡: 'New card',
  编辑思想卡: 'Edit card',
  局部编辑思想卡文字: 'Edit card text',
  智能体批量编辑: 'Batch edit by agent',
  修改项目集合: 'Update project references',
  修改文献关联: 'Update citations',
  编辑区域轮廓: 'Edit region outline',
  缩放区域轮廓: 'Resize region',
  修改卡片标题: 'Edit title formatting',
  修改本板集合: 'Update board references',
  新建区域: 'New region',
  修改区域外观: 'Edit region appearance',
  修改区域成员: 'Update region members',
  携卡移动区域: 'Move region with cards',
  删除区域: 'Delete region',
  复制完整思想集合: 'Copy region and cards',
  整理旧区域轮廓: 'Repair region outlines',
  历史行无效: 'Invalid history record.',
  历史正文格式无效: 'Invalid text in history.',
  历史数值无效: 'Invalid number in history.',
  历史字段无效: 'Invalid history field.',
  '撤销历史已变化，请刷新后重试': 'History changed. Refresh and try again.',
  没有可撤销或重做的操作: 'Nothing to undo or redo.',
  历史表无效: 'Invalid history table.',
  '相关资料已被修改，无法安全撤销；当前资料未改变':
    'Related items have changed. Undo was canceled to protect your work.',
  标题格式无效: 'Invalid title format.',
  标题仅允许一段带格式的文字: 'Use a single paragraph for the title.',
  标题不能包含换行: 'Remove line breaks from the title.',
  卡片位置或尺寸无效: 'Check the card position and size.',
  '标题字号需为 12–40': 'Choose a title size from 12 to 40.',
  正文请选择结构化内容或纯文本之一: 'Choose either formatted or plain text.',
  '区域位置或尺寸无效，最小为 12':
    'Check the region position and size. The minimum dimension is 12.',
  请先绘制区域轮廓: 'Draw the region outline first.',
  引用角色或备注过长: 'The citation role or note is too long.',
  不支持的操作: 'Unsupported action.',
  '更新需要 expected_revision': 'This update requires a revision number.',
  新文献不能指定版本: 'A new reference cannot include a revision number.',
  '项目文件超过 512 MiB 或不是普通文件':
    'Choose a regular project file no larger than 512 MiB.',
  '项目文件超过 512 MiB': 'Project files must be 512 MiB or smaller.',
  项目压缩包不完整: 'The project archive is incomplete.',
  项目文件条目数或分卷格式不受支持: 'Unsupported file count or split archive.',
  '压缩条目重复、重叠或展开后超过 512 MiB':
    'Duplicate or overlapping entries, or the archive exceeds 512 MiB when unpacked.',
  项目文件含有不支持的条目类型: 'Unsupported entry in the project file.',
  项目文件包含未识别的路径: 'Unrecognized path in the project file.',
  包内单个文件超过大小上限: 'A file in the archive exceeds the size limit.',
  包内文件长度无效: 'Invalid file size in the archive.',
  包内路径重复: 'Duplicate path in the archive.',
  校验清单编码无效: 'Invalid checksum file encoding.',
  校验清单格式无效: 'Invalid checksum format.',
  校验清单包含重复文件: 'Duplicate entry in the checksum file.',
  图片名称与原始内容不符: 'An image name doesn’t match its contents.',
  缺少项目文件清单: 'Missing project manifest.',
  '文件校验未通过，内容可能已损坏或不完整':
    'Verification failed. The file may be damaged or incomplete.',
  项目文件格式或版本不受支持: 'Unsupported project format or version.',
  项目范围或导出日期与清单不一致:
    'The project scope or export date differs from the manifest.',
  数据数量或图片清单不一致:
    'The item count or list of images differs from the manifest.',
  '包内数据或对象关系不完整，请使用完整的原项目文件':
    'Some data or links are missing. Open the complete original project file.',
  包内卡片或文献的格式无效: 'Invalid card or reference format.',
  单个项目包包含未关联的文献:
    'This single-project archive contains unrelated references.',
  数据行格式错误: 'Invalid data record.',
  资料库字段格式错误: 'Invalid library field.',
  新数据表需要指定项目导出范围:
    'Specify which project to export for this table.',
  找不到要导出的项目: 'The selected project no longer exists.',
  画板缺少名称: 'A board is missing its name.',
  区域轮廓无效: 'Invalid region outline.',
  卡片尺寸或位置无效: 'Invalid card size or position.',
  卡片编辑格式版本不受支持: 'Unsupported card editor version.',
  卡片正文格式错误: 'Invalid card content.',
  卡片正文与文字预览不一致: 'The card text differs from its preview.',
  卡片标题格式错误: 'Invalid card title format.',
  无效的标题: 'Invalid title.',
  标题只能包含一段文字: 'Use a single paragraph for the title.',
  卡片标题内容不一致: 'The card title differs from its preview.',
  图片节点与素材清单不一致: 'An embedded image doesn’t match the asset list.',
  包内关系缺少目标: 'A link in the archive is missing its target.',
  '续读画板已变化，请重新选择项目':
    'The board changed. Select the project again.',
  '续读卡片与画板不匹配，请重新选择':
    'The saved card is on a different board. Choose the reading position again.',
  '请选择扩展名为 .thoughtpack 的项目文件': 'Choose a .thoughtpack file.',
  请选择启动客户端时授权的导出文件夹:
    'Choose the export folder authorized at startup.',
  '文件在预览后已变化，请重新打开并核对':
    'The file changed after the preview. Open it again and review the new preview.',
  请重新确认恢复项目的名称: 'Confirm the restored project name again.',
  '请检查文献标题、年份、核对状态与字段长度':
    'Check the reference title, year, verification status, and field lengths.',
  '文献网址须以 http:// 或 https:// 开头':
    'Start the URL with http:// or https://.',
  'BibTeX 条目缺少起始括号': 'BibTeX entry missing its opening bracket.',
  'BibTeX 括号未闭合，请检查原文':
    'Unclosed BibTeX bracket. Check the original citation.',
  '导入字段未经联网核验，请对照原文确认。':
    'Check these fields against the original. They haven’t been verified online.',
  '有字段无法识别，已保留原文。':
    'Some fields were unrecognized. The original citation was preserved.',
  '有字段缺少等号。': 'A field is missing an equals sign.',
  '包含宏、拼接或 LaTeX，相关字段需手工核对。':
    'Check fields that use macros, concatenation, or LaTeX.',
  '未识别标题，保存前请补充。': 'Enter the missing title before saving.',
  '一次最多解析 500 条文献': 'Parse up to 500 references at a time.',
  'RIS 条目缺少 ER 结束标记': 'The RIS entry needs a closing ER tag.',
  '请粘贴引用内容，单次不超过 1 MB': 'Paste up to 1 MB of citation text.',
  '普通引用的标题、作者仅为候选，可能含期刊名或多位作者，请逐字段校对。':
    'Check each field. A plain-text citation may mix the title, journal, or authors.',
  '未找到可导入条目，或超过单次 500 条限制':
    'No entries found, or the input exceeds 500 references.',
  成员清单无效: 'Invalid member list.',
  成员必须属于当前画板: 'All members must be on this board.',
  位移无效: 'Invalid movement.',
  '区域成员或卡片已变化，请重新拖动；当前资料未改变':
    'Region members or cards changed. Drag again. Nothing was moved.',
  移动超出画板范围: 'This move would take items outside the board.',
  '连线端点、要点或说明无效':
    'Check the link endpoints, key points, and details.',
  连线两端必须属于同一画板: 'Both cards must be on the same board.',
  连线连接点无效: 'Invalid link handle.',
  修改连线需要版本号: 'Editing a link requires a revision number.',
  不能将连线移到其他画板: 'A link can’t move to another board.',
  新连线不应指定版本号: 'A new link cannot include a revision number.',
  '无效 M2 命令': 'Invalid board command.',
  编辑内容过于复杂: 'This edit is too complex.',
  无效文本: 'Invalid text.',
  无效内容块: 'Invalid content block.',
  不支持这种富文本节点: 'Unsupported rich text element.',
  '无法确定应用数据目录，请指定 THOUGHTBOARD_DATA_DIR':
    'Couldn’t locate the app data folder. Set THOUGHTBOARD_DATA_DIR.',
  仅能向空资料库创建示例: 'The seed example requires an empty library.',
  'command_id 必须为 UUID': 'The command ID must be a UUID.',
  'command_id 已用于其他请求': 'This command ID was already used.',
  无效的编辑器内容: 'Invalid editor content.',
  '内容块缺少 children 数组': 'Missing content in a block.',
  '图片缺少 assetId': 'An image is missing its asset ID.',
  图片素材不存在: 'The original image could not be found.',
  '图片缺少 blockId': 'An image is missing its block ID.',
  图片裁剪范围无效: 'Invalid crop area.',
  图片尺寸无效: 'Invalid image dimensions.',
  '引用只支持卡片、区域或关系线':
    'Only cards, regions, and links can be referenced.',
  引用对象不存在或已删除: 'This item was deleted or no longer exists.',
  对象引用过长: 'This reference is too long.',
  无效的工作板引用: 'Invalid Thoughtboard reference.',
  '这条引用属于另一个资料库。请从恢复后的项目重新复制引用':
    'This reference belongs to another library. Copy a new reference from the restored project.',
  引用版本无效: 'Invalid reference revision.',
  引用类型无效: 'Invalid reference type.',
  引用所属项目或画板不匹配: 'The reference points to another project or board.',
  客户端标识过长: 'The client ID is too long.',
  '最近实际工具请求，不代表客户端仍连接或请求已成功':
    'A recent request does not confirm success or a current connection.',
  这条记录已不在保留历史中: 'This entry is no longer in the saved history.',
  卡片引用: 'Citation',
  关系线: 'Link',
  对象: 'Item',
  '文件已保存，但未能记住文件夹。请按上方路径查找。':
    'The file was saved, but the folder couldn’t be remembered. Use the path above.',
  '无法读取上次存档位置。请在导出时重新选择保存位置。':
    'Couldn’t read the last export location. Choose a folder when exporting.',
  '上次存档文件夹已移动或无法访问。请连接原来的磁盘，或在导出时重新选择保存位置。':
    'The last archive folder has moved or is unavailable. Reconnect the drive or choose another folder when exporting.',
  '无法创建默认存档文件夹，请在导出时另选位置。':
    'Couldn’t create the archive folder. Choose another folder when exporting.',
  '无法读取上次存档位置，请检查本机资料库权限。':
    'Couldn’t read the last export location. Check library permissions.',
  '找不到这个文件夹，请检查存储设备。': 'Folder not found. Check the drive.',
  '该位置不是文件夹。': 'This location isn’t a folder.',
  '无法定位 Windows 资源管理器。': 'Couldn’t locate File Explorer.',
  '无法打开文件夹，请重试。': 'Couldn’t open the folder. Try again.',
  '无法识别文件路径，请换一个位置。':
    'Unrecognized file path. Choose another location.',
  项目文件导出中断: 'Project export interrupted.',
  项目文件预览中断: 'Project preview interrupted.',
  项目文件恢复中断: 'Project restore interrupted.',
  示例预览中断: 'Sample preview interrupted.',
  示例导入中断: 'Sample import interrupted.',
  图片读取中断: 'Image loading interrupted.',
  一键配置未完成: 'Setup incomplete.',
  连接检查未完成: 'Connection test incomplete.',
};
const templates = [
  ['找不到文件夹：{raw}', 'Folder not found: {0}'],
  [
    '{} 是链接，请核对实际位置后手动配置。原文件未修改。',
    '{0} is a link. Check its destination and configure it manually. The file is unchanged.',
  ],
  [
    '{} 的 disabledMcpjsonServers 里仍有 thoughtboard，请在 Claude 中把它重新启用。',
    'The disabledMcpjsonServers list in {0} includes thoughtboard. Re-enable it in Claude.',
  ],
  [
    '{} 不是 UTF-8 文本，未修改',
    '{0} isn’t UTF-8 text. The file is unchanged.',
  ],
  [
    '写入 {} 后核对失败，已还原原文件：{error}',
    'Couldn’t verify {0}. The original file has been restored. {1}',
  ],
  [
    '{} 写入后被客户端改回。请完全退出正在配置的客户端后再点一次。原文件备份在同一文件夹。',
    'Your client overwrote {0}. Quit the client completely and try again. The backup is in the same folder.',
  ],
  [
    '现有文件不是有效 JSON，未修改：{e}',
    'The existing file contains invalid JSON and wasn’t changed. {0}',
  ],
  [
    '生成的 JSON 无效（未写入）：{e}',
    'The generated JSON is invalid. Nothing was written. {0}',
  ],
  [
    '资料库实际位于 {package} 的隔离目录（{}），在普通桌面打开的文献思想工作板看不到它。这通常是因为本应用是从 Claude 等程序里启动的：请关闭后从开始菜单或桌面图标重新打开，再点一键配置。',
    'Your library is in an isolated {0} folder ({1}). Quit Thoughtboard, open it from the Start menu or desktop, and set up the connection again.',
  ],
  [
    '发现另一份被 {} 隔离的资料库副本（{}），它和你在这里看到的资料库不是同一份。若智能体读不到你的内容，请从普通桌面打开本应用后重新配置。',
    'A separate library was found in the {0} container ({1}). If the agent can’t see your projects, open Thoughtboard from the desktop and reconnect.',
  ],
  [
    '无法读取或写入项目压缩包（{e}）',
    'Couldn’t read or write the project archive. {0}',
  ],
  [
    '项目文件中的 {table} 字段与当前版本不符',
    'The fields in {0} are incompatible with this version.',
  ],
  ['项目文件字段 {table}.{name} 类型错误', 'Invalid value type for {0}.{1}.'],
  ['项目文件字段 {key} 无效', 'Invalid project field: {0}.'],
  ['不支持的数据库版本 {version}', 'Unsupported database version: {0}.'],
  [
    '系统无法打开文件夹，请手动前往 {}',
    'Couldn’t open the folder. Go to {0} manually.',
  ],
];
const patterns = templates.map(([source, target]) => {
  const fixed = source
    .split(/\{[^{}]*\}/)
    .map((part) => part.replace(/[.*+?^{}()|[\]\\]/g, '\\$&'));
  return {
    pattern: new RegExp('^' + fixed.join('([\\s\\S]*?)') + '$'),
    target,
  };
});
export function coreMessage(text: string) {
  if (locale() !== 'en') return text;
  if (Object.hasOwn(messages, text)) return messages[text];
  if (!/[一-鿿]/.test(text)) return text;
  for (const { pattern, target } of patterns) {
    const match = pattern.exec(text);
    if (match)
      return target.replace(
        /\{(\d+)\}/g,
        (_, i: string) => match[Number(i) + 1],
      );
  }
  if (text.includes('重复的') && text.includes('键，未修改'))
    return 'Duplicate configuration key. The file is unchanged.';
  return text;
}
