import { coreMessage } from './coreMessages';
import { tr, counted, locale } from './i18n';
import { useEffect, useRef, useState } from 'react';
import type { SerializedLexicalNode } from 'lexical';
import { call, errorMessage, openStorageFolder } from './bridge';
import { anchorFor, workspaceLabel } from './reading';
import { Dialog } from './Dialog';
import type { MutationResult, Snapshot } from './types';

type Counts = {
  workspaces: number;
  boards: number;
  cards: number;
  references: number;
  regions: number;
  edges: number;
  assets: number;
};
type Preview = {
  sha256: string;
  scope: string;
  created_at: string;
  resume?: { board: string; card: string | null } | null;
  counts: Counts;
  workspaces: {
    name: string;
    boards: { name: string; cards: { title: string; text: string }[] }[];
  }[];
  references: { title: string; year: number | null }[];
};
function totals(c: Counts) {
  return [
    counted(c.workspaces, ' 个项目'),
    counted(c.boards, ' 张画板'),
    counted(c.cards, ' 张思想卡'),
    counted(c.references, ' 篇文献'),
    counted(c.regions, ' 个区域'),
    counted(c.edges, ' 条连线'),
    counted(c.assets, ' 张图片'),
  ].join(' · ');
}
function estimate(data: Snapshot['data'], id: string | null): Counts {
  const boards = new Set(
    data.boards.filter((b) => !id || b.workspace_id === id).map((b) => b.id),
  );
  const cards = data.cards.filter((c) => boards.has(c.board_id));
  const cardIds = new Set(cards.map((c) => c.id));
  const refs = new Set(
    [
      ...data.workspace_references.filter((r) => r.workspace_id === id),
      ...data.board_references.filter((r) => boards.has(r.board_id)),
      ...data.links.filter((r) => cardIds.has(r.card_id)),
    ].map((r) => r.reference_id),
  );
  const images = new Set<string>();
  function visit(
    node: SerializedLexicalNode & {
      assetId?: string;
      children?: SerializedLexicalNode[];
    },
  ) {
    if (node.type === 'thought-image' && node.assetId) images.add(node.assetId);
    node.children?.forEach(visit);
  }
  cards.forEach((c) => visit(c.content_json.root));
  return {
    workspaces: id ? 1 : data.workspaces.length,
    boards: boards.size,
    cards: cards.length,
    references: id ? refs.size : data.references.length,
    regions: data.regions.filter((r) => boards.has(r.board_id)).length,
    edges: data.edges.filter((e) => boards.has(e.board_id)).length,
    assets: images.size,
  };
}
function suggestedName(name: string) {
  const date = new Date();
  const day = [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
  return (
    day +
    ' ' +
    Array.from(name.replace(/[<>:"/\\|?*]/g, ' ').trim())
      .filter((c) => c.charCodeAt(0) >= 32)
      .slice(0, 65)
      .join('') +
    '.thoughtpack'
  );
}
export type PackMode = 'open' | 'export' | 'demo';
function proposeNames(
  list: Preview['workspaces'],
  existing: Snapshot['data']['workspaces'],
) {
  const used = new Set(existing.map((w) => w.name));
  return list.map(({ name }) => {
    let next = name,
      n = 1;
    while (used.has(next))
      next = Array.from(name).slice(0, 220).join('') + tr(' · 副本 ') + n++;
    used.add(next);
    return next;
  });
}
export function PackDialog({
  mode,
  data,
  workspaceId,
  activeBoard,
  onClose,
  onRestored,
}: {
  mode: PackMode;
  data: Snapshot['data'];
  workspaceId?: string;
  activeBoard?: string;
  onClose: () => void;
  onRestored: (board: string | null, card: string | null) => Promise<void>;
}) {
  const [scope, setScope] = useState<'workspace' | 'all'>(
    data.workspaces.length ? 'workspace' : 'all',
  );
  const [id, setId] = useState(workspaceId || data.workspaces[0]?.id || '');
  const demo = mode === 'demo';
  const [busy, setBusy] = useState(demo ? tr('正在校验内置示例…') : '');
  const [error, setError] = useState('');
  const [path, setPath] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [saved, setSaved] = useState<{
    path: string;
    counts: Counts;
    sha256: string;
    folder_warning?: string;
  } | null>(null);
  const [restored, setRestored] = useState(false);
  const restoreRequest = useRef<string>('');
  const exporting = mode === 'export';
  const [names, setNames] = useState<string[]>([]);
  const [carry, setCarry] = useState(true);
  const scopeId = scope === 'workspace' ? id : undefined;
  const lastKey = `thoughtboard.lastExport.${data.library_id}.${scopeId ?? 'all'}`;
  let last = '';
  try {
    last = localStorage.getItem(lastKey) ?? '';
    if (/^\d{4}-\d\d-\d\dT/.test(last))
      last = new Date(last).toLocaleString(locale());
  } catch {
    /* not essential */
  }
  const anchor =
    exporting && carry ? anchorFor(data, scopeId, activeBoard) : null;
  const sourceCard = data.cards.find((c) => c.id === anchor?.card_id);
  const duplicate =
    !!preview && data.workspaces.some((w) => w.pack_digest === preview.sha256);
  const collisions = names.some(
    (name, i) =>
      !name.trim() ||
      names.some((n, j) => i !== j && n.trim() === name.trim()) ||
      data.workspaces.some((w) => w.name === name.trim()),
  );
  const initialWorkspaces = useRef(data.workspaces);
  useEffect(() => {
    if (!demo) return;
    let active = true;
    void call<Preview>('preview_demo', { english: locale() === 'en' })
      .then((opened) => {
        if (!active) return;
        restoreRequest.current = crypto.randomUUID();
        setNames(proposeNames(opened.workspaces, initialWorkspaces.current));
        setPreview(opened);
      })
      .catch((e) => {
        if (active) setError(errorMessage(e));
      })
      .finally(() => {
        if (active) setBusy('');
      });
    return () => {
      active = false;
    };
  }, [demo]);
  async function choose() {
    setError('');
    setBusy(tr('等待选择文件…'));
    const name =
      scope === 'all'
        ? tr('全部项目和文献')
        : data.workspaces.find((w) => w.id === id)?.name || tr('项目');
    try {
      const file = await call<string | null>('choose_pack_file', {
        save: exporting,
        english: locale() === 'en',
        name: suggestedName(name),
      });
      if (!file) return;
      restoreRequest.current = crypto.randomUUID();
      setPath(file);
      setPreview(null);
      setSaved(null);
      if (exporting) {
        setBusy(tr('正在整理内容并逐项校验…'));
        setSaved(
          await call('export_pack', {
            path: file,
            workspaceId: scopeId ?? null,
            anchor,
          }),
        );
        try {
          localStorage.setItem(lastKey, new Date().toISOString());
        } catch {
          /* optional */
        }
      } else {
        setBusy(tr('正在校验项目和图片…'));
        const opened = await call<Preview>('preview_pack', { path: file });
        setNames(proposeNames(opened.workspaces, data.workspaces));
        setPreview(opened);
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy('');
    }
  }
  async function restore() {
    if (!preview || restored) return;
    setBusy(tr('正在恢复独立副本…'));
    setError('');
    try {
      const result = await call<
        MutationResult<{ board_id: string | null; card_id: string | null }>
      >(demo ? 'restore_demo' : 'restore_pack', {
        ...(demo ? { english: locale() === 'en' } : { path }),
        names,
        sha256: preview.sha256,
        commandId: restoreRequest.current,
      });
      setRestored(true);
      await onRestored(result.data.board_id, result.data.card_id);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy('');
    }
  }
  return (
    <Dialog
      title={
        exporting
          ? tr('导出项目文件')
          : demo
            ? tr('预览示例项目')
            : tr('打开项目文件')
      }
      onClose={() => {
        if (!busy) onClose();
      }}
      className="pack-dialog"
    >
      {exporting && !saved && (
        <>
          <fieldset disabled={!!busy}>
            <legend>{tr('导出范围')}</legend>
            <label className="scope-choice">
              <input
                type="radio"
                name="pack-scope"
                disabled={!data.workspaces.length}
                checked={scope === 'workspace'}
                onChange={() => setScope('workspace')}
              />
              {tr('单个项目')}
            </label>
            {scope === 'workspace' && (
              <select
                aria-label={tr('要导出的项目')}
                value={id}
                onChange={(e) => setId(e.target.value)}
              >
                {data.workspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {workspaceLabel(data.workspaces, w)}
                  </option>
                ))}
              </select>
            )}
            <label className="scope-choice">
              <input
                type="radio"
                name="pack-scope"
                checked={scope === 'all'}
                onChange={() => setScope('all')}
              />
              {tr('备份全部项目和全局文献库')}
            </label>
            {data.boards.length > 0 && (
              <label className="scope-choice">
                <input
                  type="checkbox"
                  checked={carry}
                  onChange={(e) => setCarry(e.target.checked)}
                />
                {tr('携带续读位置（两端需新版，发给旧版请取消）')}
              </label>
            )}
            {anchor && (
              <small>
                {tr(
                  '从「{0}」{1} 接着读',
                  data.boards.find((b) => b.id === anchor.board_id)?.name,
                  sourceCard ? ' · ' + sourceCard.title : '',
                )}
              </small>
            )}
          </fieldset>
          {last && (
            <p className="muted">
              {tr('本机上次校验导出成功 · ')}
              {last}
            </p>
          )}
          <div className="pack-summary">
            <strong>{tr('预计包含')}</strong>
            <p>{totals(estimate(data, scope === 'workspace' ? id : null))}</p>
          </div>
          <p>
            {tr(
              '文献元数据、思想卡和内嵌原图会保存在同一个 .thoughtpack 文件中。外链 PDF、操作历史、显示设置和智能体授权留在本机。导出只校验当前文件，异地复制后可在另一台电脑上打开预览核对。',
            )}
          </p>
        </>
      )}
      {saved && (
        <div className="pack-summary" role="status">
          <strong>{tr('已导出并通过校验')}</strong>
          <p>{saved.path}</p>
          <p>{totals(saved.counts)}</p>
          {saved.folder_warning && (
            <p role="alert">{coreMessage(saved.folder_warning)}</p>
          )}
        </div>
      )}
      {demo && (
        <p>
          {tr(
            '这是一个虚构的研究项目。展开画板可先读几张卡片，点击「导入并打开」才会写入本机资料库。',
          )}
        </p>
      )}
      {mode === 'open' && !preview && (
        <p>
          {tr(
            '选择一个 .thoughtpack 文件，先只读查看项目内容，再决定是否恢复到本机。',
          )}
        </p>
      )}
      {preview && (
        <>
          <div className="pack-summary">
            <strong>{tr('只读预览 · 校验通过')}</strong>
            <p>{totals(preview.counts)}</p>
            {!demo && preview.resume && (
              <p>
                {tr('续读位置 · ')}
                {preview.resume.board}
                {preview.resume.card && ' / ' + preview.resume.card}
              </p>
            )}
            {!demo && (
              <small>
                {tr('导出于 ')}
                {new Date(preview.created_at).toLocaleString(locale())}
              </small>
            )}
          </div>
          {duplicate && (
            <p className="duplicate-note">
              {tr('此文件已恢复过。可以只查看预览，或另存一份独立副本。')}
            </p>
          )}
          {preview.workspaces.map((w, i) => (
            <label className="restore-name" key={i}>
              {demo ? tr('导入后的项目名') : tr('恢复后的项目名')}
              {data.workspaces.some((x) => x.name === w.name) &&
                tr('（本机已有同名项目）')}
              <input
                value={names[i] ?? ''}
                disabled={!!busy || restored}
                onChange={(e) => {
                  setNames((old) =>
                    old.map((n, j) => (j === i ? e.target.value : n)),
                  );
                  restoreRequest.current = crypto.randomUUID();
                }}
              />
            </label>
          ))}
          {collisions && (
            <p role="alert">{tr('请填写不同的项目名，便于以后选择和授权。')}</p>
          )}
          <div className="pack-preview">
            {preview.workspaces.map((w, i) => (
              <section key={i}>
                <h3>{w.name}</h3>
                {w.boards.map((b, j) => (
                  <details key={j}>
                    <summary>
                      {b.name} · {counted(b.cards.length, ' 张思想卡')}
                    </summary>
                    {b.cards.map((c, k) => (
                      <article key={k}>
                        <strong>{c.title}</strong>
                        <p>{c.text}</p>
                      </article>
                    ))}
                  </details>
                ))}
              </section>
            ))}
            {!!preview.references.length && (
              <details>
                <summary>
                  {tr('文献目录 · {0} 篇', preview.references.length)}
                </summary>
                <ul>
                  {preview.references.map((r, i) => (
                    <li key={i}>
                      {r.title}
                      {r.year && '（' + r.year + '）'}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
          {demo ? (
            <p>{tr('导入的项目默认不向智能体开放。可以撤销整次导入。')}</p>
          ) : (
            <p>
              {tr(
                '恢复会新建项目副本。完全相同的文献和图片可共用，已有项目会保留。新项目默认不向智能体开放，原库的区域引用请重新复制。',
              )}
            </p>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">{busy}</p>}
      <div className="dialog-actions">
        {exporting && !saved?.folder_warning && (
          <button
            disabled={!!busy}
            onClick={() => {
              setError('');
              openStorageFolder('archives', setError);
            }}
          >
            {tr('打开存档文件夹')}
          </button>
        )}
        {!demo && !saved && !restored && (
          <button
            className={!preview ? 'primary' : ''}
            disabled={!!busy}
            onClick={() => void choose()}
          >
            {exporting
              ? tr('选择保存位置')
              : preview
                ? tr('另选文件')
                : tr('选择项目文件')}
          </button>
        )}
        {preview && !restored && (
          <button disabled={!!busy} onClick={onClose}>
            {tr('仅查看，关闭预览')}
          </button>
        )}
        {preview && !restored && (
          <button
            className="primary"
            disabled={!!busy || collisions}
            onClick={() => void restore()}
          >
            {demo ? tr('导入并打开') : tr('恢复并打开')}
          </button>
        )}
        {saved && (
          <button className="primary" onClick={onClose}>
            {tr('完成')}
          </button>
        )}
      </div>
    </Dialog>
  );
}
