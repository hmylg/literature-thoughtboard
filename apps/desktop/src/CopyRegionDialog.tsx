import { tr, counted } from './i18n';
import { workspaceLabel } from './reading';
import { useEffect, useState } from 'react';
import { Dialog } from './Dialog';
import { call, errorMessage } from './bridge';
import type { Mutate, Region, Snapshot } from './types';
export type CopyPreview = {
  revision: number;
  change_seq: number;
  cards: { id: string; title: string }[];
  internal_edge_ids: string[];
  external_edge_count: number;
  reference_ids: string[];
  asset_ids: string[];
  image_placements: number;
  bounds: { x: number; y: number; width: number; height: number };
};
export function CopyRegionDialog({
  region,
  data,
  mutate,
  onClose,
  onCopied,
  visiblePoint,
}: {
  region: Region;
  data: Snapshot['data'];
  mutate: Mutate;
  onClose: () => void;
  visiblePoint: { x: number; y: number };
  onCopied: (
    board: string,
    id: string,
    bounds: CopyPreview['bounds'],
  ) => Promise<void>;
}) {
  const current = data.boards.find((b) => b.id === region.board_id)!;
  const [workspace, setWorkspace] = useState(current.workspace_id),
    [board, setBoard] = useState(current.id);
  const [preview, setPreview] = useState<CopyPreview | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  async function reload() {
    try {
      setPreview(await call('get_region_copy_preview', { id: region.id }));
      setError('');
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  useEffect(() => {
    let live = true;
    void call<CopyPreview>('get_region_copy_preview', { id: region.id })
      .then((v) => {
        if (live) setPreview(v);
      })
      .catch((e) => {
        if (live) setError(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [region.id]);
  async function copy() {
    if (!preview) return;
    setBusy(true);
    try {
      const point = board === region.board_id ? visiblePoint : { x: 40, y: 80 };
      const dx = point.x - preview.bounds.x,
        dy = point.y - preview.bounds.y;
      const result = await mutate<{ id: string }>({
        kind: 'copy_region',
        id: region.id,
        expected_revision: preview.revision,
        expected_change_seq: preview.change_seq,
        target_board_id: board,
        dx,
        dy,
      });
      onClose();
      await onCopied(board, result.data.id, { ...preview.bounds, ...point });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={tr('复制区域和卡片')} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void copy();
        }}
      >
        <p className="muted">
          {tr('复制「')}
          {region.name}
          {tr('」及其成员。副本可以独立编辑，文献继续共享。')}
        </p>
        <label>
          {tr('目标项目')}
          <select
            aria-label={tr('复制到工作空间')}
            value={workspace}
            disabled={busy}
            onChange={(e) => {
              setWorkspace(e.target.value);
              setBoard(
                data.boards.find((b) => b.workspace_id === e.target.value)
                  ?.id ?? '',
              );
            }}
          >
            {data.workspaces.map((w) => (
              <option value={w.id} key={w.id}>
                {workspaceLabel(data.workspaces, w)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {tr('目标画板')}
          <select
            aria-label={tr('复制到画板')}
            value={board}
            disabled={busy}
            onChange={(e) => setBoard(e.target.value)}
          >
            {data.boards
              .filter((b) => b.workspace_id === workspace)
              .map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                  {b.id === region.board_id ? tr('（当前画板）') : ''}
                </option>
              ))}
          </select>
        </label>
        {preview ? (
          <div className="copy-preview" aria-label={tr('复制预览')}>
            <p>
              {[
                counted(preview.cards.length, ' 张思想卡'),
                counted(preview.internal_edge_ids.length, ' 条内部连线'),
                counted(preview.reference_ids.length, ' 篇文献'),
                tr(
                  '{0}（{1} 处使用）',
                  counted(preview.asset_ids.length, ' 张原图'),
                  preview.image_placements,
                ),
              ].join(' · ')}
            </p>
            <p>
              {tr(
                '{0} 条通向集合外的连线将保留在原画板，不随副本复制。',
                preview.external_edge_count,
              )}
            </p>
            <ul>
              {preview.cards.map((c) => (
                <li key={c.id}>{c.title}</li>
              ))}
            </ul>
          </div>
        ) : (
          <p>{tr('正在读取复制范围…')}</p>
        )}
        {error && (
          <p role="alert">
            {error}{' '}
            <button type="button" disabled={busy} onClick={() => void reload()}>
              {tr('刷新预览')}
            </button>
          </p>
        )}
        <footer>
          <button type="button" disabled={busy} onClick={onClose}>
            {tr('取消')}
          </button>
          <button
            className="primary"
            type="submit"
            disabled={busy || !board || !preview}
          >
            {busy ? tr('正在复制…') : tr('复制并前往')}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}
