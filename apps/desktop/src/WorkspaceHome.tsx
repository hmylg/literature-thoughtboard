import { LanguageButton } from './Language';
import { tr, counted } from './i18n';
import {
  contentBounds,
  recentBoard,
  workspaceLabel,
  restoredAt,
} from './reading';
import type { Snapshot, Workspace } from './types';
import { bounds } from './geometry';
import { Icon } from './Icon';
function Preview({
  workspace,
  data,
}: {
  workspace: Workspace;
  data: Snapshot['data'];
}) {
  const board = recentBoard(data, workspace.id);
  const cards = data.cards.filter((c) => c.board_id === board?.id),
    regions = data.regions.filter((r) => r.board_id === board?.id && r.path);
  const area = contentBounds([...cards, ...regions.map((r) => bounds(r.path))]);
  const x = area.x - 40,
    y = area.y - 40;
  const w = area.width + 80,
    h = area.height + 80;
  return (
    <svg
      viewBox={`${x} ${y} ${w} ${h}`}
      role="img"
      aria-label={tr('{0} 画板缩略图', workspace.name)}
    >
      <rect x={x} y={y} width={w} height={h} fill="#f5f6f2" />
      {regions.map((r) => (
        <path
          key={r.id}
          d={r.path}
          fill={r.fill_visible ? r.color : 'none'}
          fillOpacity={Math.max(r.fill_opacity, 0.07)}
          stroke={r.border_visible ? r.color : 'none'}
          strokeWidth={2}
          fillRule="evenodd"
        />
      ))}
      {cards.map((c) => (
        <g key={c.id}>
          <rect
            x={c.x}
            y={c.y}
            width={c.width}
            height={c.height}
            rx={4}
            fill="white"
            stroke="#ced6d0"
            strokeWidth={2}
          />
          <rect
            x={c.x + 16}
            y={c.y + 18}
            width={Math.min(c.width - 32, 120)}
            height={7}
            rx={2}
            fill="#9baaa0"
          />
          {[42, 57, 72]
            .filter((v) => v < c.height - 15)
            .map((v) => (
              <rect
                key={v}
                x={c.x + 16}
                y={c.y + v}
                width={c.width - 32 - (v === 72 ? 60 : 0)}
                height={4}
                rx={2}
                fill="#e1e6e1"
              />
            ))}
        </g>
      ))}
      {!cards.length && !regions.length && (
        <text
          x={x + w / 2}
          y={y + h / 2}
          textAnchor="middle"
          fill="#a0aba2"
          fontSize={20}
        >
          {tr('等待第一个想法')}
        </text>
      )}
    </svg>
  );
}
export function WorkspaceHome({
  data,
  onOpen,
  onCreate,
  onAgent,
  onOpenPack,
  onExport,
  onArchives,
  onAppearance,
  onHelp,
  onPractice,
  canResume,
  onBack,
}: {
  data: Snapshot['data'];
  onOpen: (id: string) => void;
  onCreate: () => void;
  onAgent: () => void;
  onOpenPack: () => void;
  onExport: () => void;
  onArchives: () => void;
  onAppearance: () => void;
  onHelp: () => void;
  onPractice: () => void;
  canResume: boolean;
  onBack: () => void;
}) {
  return (
    <main className="workspace-home">
      <header>
        <div>
          <p className="eyebrow">{tr('文献思想工作板')}</p>
          <h1>{tr('我的项目')}</h1>
          <p>{tr('每个项目有自己的文献集合，也可以有多张画布。')}</p>
        </div>
        <div>
          <button onClick={onOpenPack}>{tr('打开项目文件')}</button>
          <button onClick={onExport}>{tr('导出项目文件')}</button>
          <button onClick={onArchives}>{tr('打开存档文件夹')}</button>
          <LanguageButton />
          <button onClick={onAppearance}>{tr('显示设置')}</button>
          <button onClick={onPractice}>
            {canResume ? tr('继续新手练习') : tr('打开新手画板')}
          </button>
          <button onClick={onHelp}>{tr('使用帮助')}</button>
          <button onClick={onAgent}>{tr('连接智能体')}</button>
          <button onClick={onBack}>{tr('返回画板')}</button>
        </div>
      </header>
      <div className="workspace-grid">
        {data.workspaces.map((w) => {
          const boards = data.boards.filter((b) => b.workspace_id === w.id);
          return (
            <button
              className="workspace-tile"
              key={w.id}
              onClick={() => onOpen(recentBoard(data, w.id)?.id ?? '')}
            >
              <div className="workspace-thumbnail">
                <Preview workspace={w} data={data} />
              </div>
              <strong>{workspaceLabel(data.workspaces, w)}</strong>
              <small className="resume-caption">
                {tr('继续阅读 · ')}
                {recentBoard(data, w.id)?.name}
              </small>
              {w.restored_at && <small>{restoredAt(w)}</small>}
              <small>
                {counted(boards.length, ' 张画板')} ·{' '}
                {counted(
                  data.workspace_references.filter(
                    (r) => r.workspace_id === w.id,
                  ).length,
                  ' 篇文献',
                )}
              </small>
            </button>
          );
        })}
        <button className="workspace-tile new-workspace" onClick={onCreate}>
          <div className="workspace-thumbnail">
            <Icon name="plus" size={30} />
          </div>
          <strong>{tr('新建项目')}</strong>
          <small>{tr('从一个问题开始')}</small>
        </button>
      </div>
    </main>
  );
}
