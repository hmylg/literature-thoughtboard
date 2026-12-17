import { coreMessage } from './coreMessages';
import { tr, locale, separator } from './i18n';
import { workspaceLabel } from './reading';
import { useEffect, useRef, useState } from 'react';
import { OtherAgentGuide } from './OtherAgentGuide';
import { Dialog } from './Dialog';
import { GuideDialog } from './GuideDialog';
import { Icon } from './Icon';
import { call, errorMessage } from './bridge';
type Access = {
  revision: number;
  data: { workspace_id: string; name: string; mode: string }[];
};
const clientNames = {
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
};
type SetupClient = keyof typeof clientNames;
type Client = SetupClient | 'other';
type Connection = Record<SetupClient, string> & {
  binary: string;
  args: string[];
  platform: string;
};
type AgentStatus = {
  clients: {
    name: string;
    last_seen: string;
    client_version?: string;
    server_version?: string;
    last_tool?: string;
  }[];
  projects: { id: string; name: string; mode: string }[];
};
type SetupPlan = { command: string; files: string[]; warnings: string[] };
type SetupResult = {
  files: { path: string; action: string; backup?: string | null }[];
  warnings: string[];
  next_step: string;
};
// Per-viewer convenience only; the configuration itself lives in the client files.
function remembered(key: string) {
  try {
    return localStorage.getItem(`thoughtboard.agentSetup.${key}`) ?? '';
  } catch {
    return '';
  }
}
function remember(key: string, value: string) {
  try {
    localStorage.setItem(`thoughtboard.agentSetup.${key}`, value);
  } catch {
    // Storage may be unavailable; the dialog still works without it.
  }
}
function actionLabel(action: string) {
  return action === 'created'
    ? tr('已创建')
    : action === 'updated'
      ? tr('已更新')
      : tr('无需修改');
}
export function AgentDialog({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [access, setAccess] = useState<Access | null>(null),
    [savedAccess, setSavedAccess] = useState<Access | null>(null),
    [connection, setConnection] = useState<Connection | null>(null),
    [agentStatus, setAgentStatus] = useState<AgentStatus | null>(null),
    [closePending, setClosePending] = useState(false),
    [guideOpen, setGuideOpen] = useState(false),
    [accessConflict, setAccessConflict] = useState(false),
    [probeCount, setProbeCount] = useState<number | null>(null),
    [client, setClient] = useState<Client>(() => {
      const saved = remembered('client');
      return saved === 'other' || Object.hasOwn(clientNames, saved)
        ? (saved as Client)
        : 'codex';
    }),
    [scope, setScope] = useState<'project' | 'user'>(() =>
      remembered('scope') === 'user' ? 'user' : 'project',
    ),
    [folder, setFolder] = useState(() => remembered('folder')),
    [plan, setPlan] = useState<SetupPlan | null>(null),
    [setupResult, setSetupResult] = useState<SetupResult | null>(null),
    [setupRunning, setSetupRunning] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState('');
  const firstGrant = useRef<HTMLSelectElement>(null);
  const granted = agentStatus?.projects ?? savedAccess?.data ?? [];
  const windows = connection?.platform === 'windows';
  const commandName = windows ? tr('PowerShell 命令') : tr('终端命令');
  const antigravityPath =
    scope === 'project'
      ? '.agents/mcp_config.json'
      : windows
        ? '%USERPROFILE%\\.gemini\\config\\mcp_config.json'
        : '~/.gemini/config/mcp_config.json';
  function resetSetup() {
    setPlan(null);
    setMessage('');
    setError('');
    setSetupResult(null);
  }
  useEffect(() => {
    if (client === 'other' || (scope === 'project' && !folder.trim())) return;
    let current = true;
    const timer = window.setTimeout(() => {
      void call<SetupPlan>('agent_setup_plan', {
        setup: { client, scope, folder },
      })
        .then((value) => current && setPlan(value))
        .catch(() => current && setPlan(null));
    }, 250);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [client, scope, folder]);
  async function runSetup() {
    if (busy) return;
    setBusy(true);
    setSetupRunning(true);
    setError('');
    setMessage('');
    setSetupResult(null);
    try {
      const result = await call<SetupResult>('install_agent_setup', {
        setup: { client, scope, folder },
      });
      setSetupResult(result);
      remember('client', client);
      remember('scope', scope);
      if (scope === 'project') remember('folder', folder.trim());
      setMessage(tr('配置完成。{0}', coreMessage(result.next_step)));
    } catch (e) {
      setError(tr('一键配置未完成：{0}', errorMessage(e)));
    } finally {
      setSetupRunning(false);
      setBusy(false);
    }
  }
  useEffect(() => {
    void call<Access>('get_agent_access')
      .then((value) => {
        setAccess(value);
        setSavedAccess(value);
      })
      .catch((e) => setError(errorMessage(e)));
    void call<Connection>('agent_connection')
      .then(setConnection)
      .catch((e) => setError(errorMessage(e)));
    void call<{ data: AgentStatus }>('get_agent_status')
      .then((value) => setAgentStatus(value.data))
      .catch((e) => setError(errorMessage(e)));
  }, []);
  // Say why 一键配置 is greyed out instead of leaving a dead button.
  const setupBlocked = !connection
    ? tr('正在准备本地组件，稍等片刻…')
    : scope === 'project' && !folder.trim()
      ? tr('先在上方填写项目文件夹，就能点了')
      : '';
  const closeWarning = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (closePending)
      closeWarning.current?.scrollIntoView({ block: 'nearest' });
  }, [closePending]);
  const dirty =
    JSON.stringify(access?.data) !== JSON.stringify(savedAccess?.data);
  function close() {
    if (busy) return;
    if (dirty) setClosePending(true);
    else onClose();
  }
  async function save(closeAfter = false) {
    if (!access || busy) return;
    setBusy(true);
    setError('');
    try {
      const saved = await call<Access>('set_agent_access', {
        expectedRevision: access.revision,
        grants: access.data.map(({ workspace_id, mode }) => ({
          workspace_id,
          mode,
        })),
      });
      setAccess(saved);
      setSavedAccess(saved);
      setAccessConflict(false);
      setClosePending(false);
      await onSaved();
      setMessage(tr('授权已保存；下一次智能体请求立即生效。'));
      if (closeAfter) onClose();
      else
        setAgentStatus(
          (await call<{ data: AgentStatus }>('get_agent_status')).data,
        );
    } catch (e) {
      if ((e as { error?: { code?: string } })?.error?.code === 'CONFLICT') {
        setAccessConflict(true);
        setError(
          tr(
            '授权已被另一个窗口更新。你的选择已保留，请先载入最新授权再调整。',
          ),
        );
        void call<{ data: AgentStatus }>('get_agent_status')
          .then((value) => setAgentStatus(value.data))
          .catch(() => {});
      } else setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={tr('连接智能体')} onClose={close} className="agent-dialog">
      <p>
        {tr(
          '让支持本地 MCP 的智能体阅读项目中的想法、文献与出处，或协助编辑。',
        )}
      </p>
      <p className="muted">
        {tr(
          '只开放你选择的项目。智能体如何处理读取的内容，取决于所用客户端和模型设置。',
        )}
      </p>
      <div className="agent-guide-entry">
        <span>{tr('第一次连接？三步图解，配有截图。')}</span>
        <button onClick={() => setGuideOpen(true)}>
          {tr('看图解步骤')}
          <Icon name="chevronRight" size={14} />
        </button>
      </div>
      {guideOpen && <GuideDialog onClose={() => setGuideOpen(false)} />}
      {closePending && (
        <div className="unsaved-close" role="alert" ref={closeWarning}>
          <p>{tr('授权选择尚未保存。保存后再关闭，还是放弃这些选择？')}</p>
          <button disabled={busy} onClick={() => void save(true)}>
            {tr('保存并关闭')}
          </button>
          <button disabled={busy} onClick={onClose}>
            {tr('放弃未保存修改')}
          </button>
          <button disabled={busy} onClick={() => setClosePending(false)}>
            {tr('继续设置')}
          </button>
        </div>
      )}
      <div className="agent-scopes">
        {access?.data.map((w, index) => (
          <label key={w.workspace_id}>
            <span>{workspaceLabel(access.data, w)}</span>
            <select
              ref={index === 0 ? firstGrant : undefined}
              aria-label={tr('{0} 智能体授权', workspaceLabel(access.data, w))}
              value={w.mode}
              disabled={busy}
              onChange={(e) =>
                setAccess({
                  ...access,
                  data: access.data.map((v) =>
                    v.workspace_id === w.workspace_id
                      ? { ...v, mode: e.target.value }
                      : v,
                  ),
                })
              }
            >
              <option value="none">{tr('不开放')}</option>
              <option value="read">{tr('只读')}</option>
              <option value="write">{tr('可编辑')}</option>
            </select>
          </label>
        ))}
      </div>
      {dirty && (
        <p className="unsaved-permission">
          {tr('授权选择尚未保存，当前仍按上次保存的授权执行。')}
        </p>
      )}
      <button
        className="primary"
        disabled={busy || !access || !dirty}
        onClick={() => void save()}
      >
        {tr('保存项目授权')}
      </button>
      <hr />
      <section className="agent-setup" aria-label={tr('一键连接')}>
        <h3>{client === 'other' ? tr('连接其他智能体') : tr('一键连接')}</h3>
        <label className="agent-setup-client">
          {tr('客户端')}{' '}
          <select
            aria-label={tr('智能体客户端')}
            value={client}
            disabled={busy}
            onChange={(e) => {
              setClient(e.target.value as Client);
              remember('client', e.target.value);
              // An all-folders choice for one client should not carry to another.
              setScope('project');
              remember('scope', 'project');
              resetSetup();
            }}
          >
            {Object.entries(clientNames).map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
            <option value="other">{tr('其他智能体 / 自建客户端')}</option>
          </select>
        </label>
        {client === 'other' ? (
          connection && (
            <OtherAgentGuide
              binary={connection.binary}
              args={connection.args}
            />
          )
        ) : (
          <>
            <fieldset className="agent-setup-scope" disabled={busy}>
              <legend>{tr('在哪些对话里可用')}</legend>
              <label>
                <input
                  type="radio"
                  name="setup-scope"
                  checked={scope === 'project'}
                  onChange={() => {
                    setScope('project');
                    resetSetup();
                  }}
                />
                <span>
                  <strong>{tr('只在一个项目文件夹（推荐）')}</strong>
                  <small>
                    {client === 'antigravity'
                      ? tr(
                          '填写你在 Antigravity 中打开的文件夹路径。请勿将配置文件及其备份提交到 Git。',
                        )
                      : tr(
                          '只有在这个文件夹里新开的对话会看到资料库，其他项目不受影响。',
                        )}
                  </small>
                </span>
              </label>
              {scope === 'project' && (
                <input
                  className="agent-setup-folder"
                  aria-label={tr('项目文件夹')}
                  placeholder={
                    windows
                      ? tr(
                          '例如 D:\\Projects\\论文项目（可从资源管理器地址栏复制）',
                        )
                      : tr('例如 /Volumes/Research/论文项目')
                  }
                  value={folder}
                  spellCheck={false}
                  onChange={(e) => {
                    setFolder(e.target.value);
                    resetSetup();
                  }}
                />
              )}
              <label>
                <input
                  type="radio"
                  name="setup-scope"
                  checked={scope === 'user'}
                  onChange={() => {
                    setScope('user');
                    resetSetup();
                  }}
                />
                <span>
                  <strong>{tr('所有文件夹')}</strong>
                  <small>
                    {tr('每个新对话都会出现 thoughtboard 工具。建议先完全退出')}{' '}
                    {clientNames[client]}
                    {tr('，避免它改回配置。')}
                  </small>
                </span>
              </label>
            </fieldset>
            {client === 'antigravity' && !setupResult && (
              <p className="agent-setup-path muted">
                {scope === 'project' ? tr('工作区配置') : tr('用户配置')}{' '}
                <code>{plan?.files[0] ?? antigravityPath}</code>
              </p>
            )}
            {!setupResult &&
              plan?.warnings
                .filter((warning) => !warning.startsWith('所有文件夹'))
                .map((warning) => (
                  <p
                    key={coreMessage(warning)}
                    className="agent-setup-warning"
                    role="alert"
                  >
                    {coreMessage(warning)}
                  </p>
                ))}
            <div className="agent-setup-run">
              <button
                className="primary"
                disabled={busy || !!setupBlocked}
                title={setupBlocked || undefined}
                aria-describedby={
                  setupBlocked ? 'agent-setup-blocked' : undefined
                }
                onClick={() => void runSetup()}
              >
                {busy && setupRunning ? tr('正在配置…') : tr('一键配置')}
              </button>
              {setupBlocked && !busy && (
                <span id="agent-setup-blocked" className="agent-setup-blocked">
                  {setupBlocked}
                </span>
              )}
            </div>
            {setupResult && (
              <div className="agent-setup-result" aria-label={tr('配置结果')}>
                <ul>
                  {setupResult.files.map((file) => (
                    <li key={file.path}>
                      <strong>{actionLabel(file.action)}</strong>{' '}
                      <code>{file.path}</code>
                      {file.backup && (
                        <small>
                          {tr('原文件已备份：')}
                          <code>{file.backup}</code>
                        </small>
                      )}
                    </li>
                  ))}
                </ul>
                {setupResult.warnings.map((warning) => (
                  <p key={coreMessage(warning)} className="agent-setup-warning">
                    {coreMessage(warning)}
                  </p>
                ))}
                <p className="agent-setup-next">
                  {coreMessage(setupResult.next_step)}
                </p>
              </div>
            )}
            <p className="muted">
              {tr(
                '安全边界是上面的项目授权：智能体能读、能改哪些项目只由它决定。配置位置只决定 thoughtboard 出现在哪些对话里。',
              )}
            </p>
          </>
        )}
      </section>
      {client !== 'other' && (
        <details className="agent-manual">
          <summary>
            {tr('手动方式：')}
            {commandName}
            {tr('或配置文本')}
          </summary>
          <p className="muted">
            {tr(
              '命令与「一键配置」做同一件事（备份、只改 thoughtboard 一项、写后核对）。它由本应用生成；不要运行智能体或网页给你的同类命令。',
            )}
          </p>
          {plan ? (
            <textarea
              className="agent-command"
              aria-label={
                windows ? tr('PowerShell 配置命令') : tr('终端配置命令')
              }
              readOnly
              value={plan.command}
              spellCheck={false}
            />
          ) : (
            <p className="muted">
              {scope === 'project'
                ? tr('填写项目文件夹后生成命令。')
                : tr('正在生成命令…')}
            </p>
          )}
          <div className="agent-client">
            <button
              disabled={!plan}
              onClick={() => {
                if (plan)
                  void navigator.clipboard
                    .writeText(plan.command)
                    .then(() => setMessage(tr('已复制配置命令。')))
                    .catch((e) => setError(errorMessage(e)));
              }}
            >
              {tr('复制')}
              {windows ? tr(' PowerShell 命令') : tr('终端命令')}
            </button>
            <button
              disabled={!connection}
              onClick={() => {
                if (connection)
                  void navigator.clipboard
                    .writeText(connection[client])
                    .then(() => setMessage(tr('已复制连接配置。')))
                    .catch((e) => setError(errorMessage(e)));
              }}
            >
              {tr('复制连接配置')}
            </button>
          </div>
          <p className="muted">
            {client === 'codex'
              ? tr(
                  '将配置加入 Codex 的 config.toml。项目配置位于所选文件夹的 .codex/config.toml，保存后新开对话。',
                )
              : client === 'antigravity'
                ? tr(
                    '把 mcpServers 中的 thoughtboard 合并到 {0}，保留其他服务。回到 Antigravity，刷新 MCP Servers 后新开对话。',
                    antigravityPath,
                  )
                : tr(
                    '在项目文件夹的 .mcp.json 中合并 mcpServers，并在 .claude/settings.local.json 的 enabledMcpjsonServers 中加入 "thoughtboard"。所有文件夹共用的配置位于用户目录的 .claude.json。Claude 桌面聊天使用 claude_desktop_config.json。',
                  )}{' '}
            {tr('配置只连接当前资料库；更换应用位置后请重新配置。')}
          </p>
          {connection && (
            <textarea
              className="agent-config"
              aria-label={tr('智能体连接配置')}
              readOnly
              value={connection[client]}
              spellCheck={false}
            />
          )}
        </details>
      )}
      <div className="agent-client">
        <button
          disabled={busy || !connection}
          onClick={() => {
            setBusy(true);
            setError('');
            void call<{ tool_count: number }>('probe_agent_connection')
              .then(async (r) => {
                setProbeCount(r.tool_count);
                setMessage(
                  tr(
                    '本地组件可用，{0} 个工具可用；这不代表外部客户端已连接。',
                    r.tool_count,
                  ),
                );
                setAgentStatus(
                  (await call<{ data: AgentStatus }>('get_agent_status')).data,
                );
              })
              .catch((e) => setError(errorMessage(e)))
              .finally(() => setBusy(false));
          }}
        >
          {tr('检查本地连接')}
        </button>
      </div>
      <section className="agent-status" aria-label={tr('连接状态')}>
        {savedAccess &&
          savedAccess.data.length > 0 &&
          granted.every((g) => g.mode === 'none') && (
            <div className="resume-caption">
              {tr(
                '客户端列出 0 个项目时，请先选择一个项目，设为「只读」并保存，再让它重新列出项目。',
              )}{' '}
              <button
                onClick={() => {
                  firstGrant.current?.scrollIntoView({ block: 'center' });
                  firstGrant.current?.focus();
                }}
              >
                {tr('前往项目授权')}
              </button>
            </div>
          )}
        <p>
          <strong>{tr('本地组件：')}</strong>
          {probeCount === null
            ? tr('尚未检查')
            : tr('已通过检查，{0} 个工具', probeCount)}
        </p>
        <p>
          <strong>{tr('客户端访问：')}</strong>
          {tr('只记录收到的工具请求，不表示请求成功或客户端现在仍在线。')}
        </p>
        {agentStatus?.clients.length ? (
          <ul>
            {agentStatus.clients.map((item) => (
              <li key={item.name}>
                {item.name}
                {tr(' · 最近请求')}{' '}
                {new Date(item.last_seen).toLocaleString(locale())}
                {item.last_tool ? ` · ${item.last_tool}` : ''}
                {item.server_version
                  ? tr(' · 组件 {0}', item.server_version)
                  : ''}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">
            {tr(
              '尚无外部客户端请求记录。配置后新开对话，请让客户端列出获准的项目。',
            )}
          </p>
        )}
        <p>
          <strong>{tr('已保存授权：')}</strong>
          {granted
            .filter((item) => item.mode !== 'none')
            .map(
              (item) =>
                `${workspaceLabel(savedAccess?.data ?? [], item)}（${item.mode === 'write' ? tr('可编辑') : tr('只读')}）`,
            )
            .join(separator()) || tr('暂无开放项目')}
        </p>
        <button
          disabled={busy}
          onClick={() =>
            void call<{ data: AgentStatus }>('get_agent_status')
              .then((value) => setAgentStatus(value.data))
              .catch((e) => setError(errorMessage(e)))
          }
        >
          {tr('刷新客户端记录')}
        </button>
      </section>
      <p className="muted">
        {tr(
          '可先对智能体说：“列出获准的项目，再读取我给出的区域引用。按判断、支持、反证和待核出处整理。先预演并列出涉及的项目、卡片和改动，等我确认后再写入。”可在区域管理中复制引用。',
        )}
      </p>
      {error && <p role="alert">{error}</p>}
      {accessConflict && (
        <button
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void call<Access>('get_agent_access')
              .then((value) => {
                setAccess(value);
                setSavedAccess(value);
                setAccessConflict(false);
                setClosePending(false);
                setError('');
                setMessage(tr('已载入最新授权，请按需要重新选择。'));
              })
              .catch((failure) => setError(errorMessage(failure)))
              .finally(() => setBusy(false));
          }}
        >
          {tr('载入最新授权，放弃本次选择')}
        </button>
      )}
      {message && <p role="status">{message}</p>}
      <footer>
        <button
          onClick={() => (dirty ? void save(true) : onClose())}
          disabled={busy || !access}
        >
          {dirty ? tr('保存并完成') : tr('完成')}
        </button>
      </footer>
    </Dialog>
  );
}
