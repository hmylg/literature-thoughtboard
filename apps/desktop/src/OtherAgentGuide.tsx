import { tr, systemLabel } from './i18n';
import { useRef, useState } from 'react';
type Client = 'custom' | 'workbuddy' | 'deepseek' | 'doubao';
const guides = {
  custom: {
    name: '其他客户端或自建智能体',
    text: '在客户端找到 MCP 服务器设置，选择本地程序（stdio）。下面的说明包含本机程序位置和启动参数。',
  },
  workbuddy: {
    name: 'WorkBuddy',
    text: '在「插件 → MCP 服务器 → 配置 MCP」添加本地服务器。项目配置也可以合并到 .workbuddy/mcp.json。',
  },
  deepseek: {
    name: 'DeepSeek Harness',
    text: '使用官方 MCP client 插件。在当前项目的 Cordis 配置中添加下面的插件条目，再重载客户端。',
  },
  doubao: {
    name: '豆包',
    text: '先确认你使用的客户端能否启动本地 MCP 程序。豆包开放平台的应用插件使用远程服务地址；使用豆包模型的本地客户端如果支持 stdio，可以使用下面的配置。',
  },
};
export function OtherAgentGuide({
  binary,
  args,
}: {
  binary: string;
  args: string[];
}) {
  const [client, setClient] = useState<Client>('custom');
  const [editable, setEditable] = useState(false);
  const [show, setShow] = useState(false);
  const [message, setMessage] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const launch = args.filter((arg) => editable || arg !== '--allow-write');
  launch[launch.length - 1] = client === 'custom' ? 'local-agent' : client;
  const config =
    client === 'deepseek'
      ? [
          '- id: mcp-thoughtboard',
          "  name: '@deepseek-ai/dsh-mcp-client'",
          '  config:',
          '    serverName: thoughtboard',
          '    transport: stdio',
          '    command: ' + JSON.stringify(binary),
          '    args: ' + JSON.stringify(launch),
        ].join('\n')
      : JSON.stringify(
          { mcpServers: { thoughtboard: { command: binary, args: launch } } },
          null,
          2,
        );
  const instructions = [
    tr('请帮我把本机的「文献思想工作板」接入当前客户端，并完成一次只读验收。'),
    systemLabel(guides[client].text),
    tr(
      '先确认当前客户端支持本地 MCP stdio，并能访问下列程序和数据目录。如果只接受远程网址，请说明限制并停在这一步。请让资料库保持在本机。',
    ),
    tr(
      '请按当前客户端的配置格式只合并 thoughtboard 这一项，保留其他服务器。使用以下程序和独立参数；涉及项目授权、客户端信任或重启时，告诉我需要在哪一步操作。',
    ),
    config,
    tr(
      '重新加载后，请在这个客户端实际列出工具，再调用 tb_list_workspaces（有的客户端会给工具名添加前缀）。报告调用结果和可见项目数。返回空列表时请提醒我在工作板保存项目授权。在无法调用时请给出具体错误和下一步。这次测试只读取项目列表。',
    ),
  ].join('\n\n');
  async function copy() {
    try {
      await navigator.clipboard.writeText(instructions);
      setMessage(tr('已复制，可以粘贴给你的智能体。'));
    } catch {
      setShow(true);
      requestAnimationFrame(() => {
        input.current?.focus();
        input.current?.select();
      });
      setMessage(tr('已选中连接说明，可使用系统复制快捷键。'));
    }
  }
  return (
    <div className="other-agent">
      <label>
        {tr('使用的客户端')}{' '}
        <select
          value={client}
          onChange={(e) => {
            setClient(e.target.value as Client);
            setMessage('');
          }}
        >
          {Object.entries(guides).map(([id, g]) => (
            <option key={id} value={id}>
              {systemLabel(g.name)}
            </option>
          ))}
        </select>
      </label>
      <p>{systemLabel(guides[client].text)}</p>
      <label>
        <input
          type="checkbox"
          checked={editable}
          onChange={(e) => setEditable(e.target.checked)}
        />{' '}
        {tr('允许编辑已授权为「可编辑」的项目')}
      </label>
      <p className="muted">
        {tr(
          '先在上方保存项目授权，再把说明粘贴给智能体。它会用自己的客户端读取一次项目列表。',
        )}
      </p>
      <div className="dialog-actions">
        <button className="primary" onClick={() => void copy()}>
          {tr('复制给智能体的连接说明')}
        </button>
        <button aria-expanded={show} onClick={() => setShow(!show)}>
          {show ? tr('收起说明') : tr('查看说明与配置')}
        </button>
      </div>
      {show && (
        <textarea
          ref={input}
          readOnly
          className="agent-config"
          aria-label={tr('给智能体的连接说明')}
          value={instructions}
          spellCheck={false}
        />
      )}
      {message && <p role="status">{message}</p>}
    </div>
  );
}
