import { tr } from './i18n';
import { useState } from 'react';
import { Dialog } from './Dialog';
import { errorMessage } from './bridge';
import type { Card, Mutate, Relation } from './types';
export function EdgeDialog({
  edge,
  sourceId,
  targetId,
  sourceSide,
  targetSide,
  boardId,
  cards,
  mutate,
  onClose,
}: {
  edge?: Relation;
  sourceId?: string;
  targetId?: string;
  sourceSide?: string;
  targetSide?: string;
  boardId: string;
  cards: Card[];
  mutate: Mutate;
  onClose: () => void;
}) {
  const [source, setSource] = useState(
      edge?.source_id ?? sourceId ?? cards[0]?.id ?? '',
    ),
    [target, setTarget] = useState(
      edge?.target_id ?? targetId ?? cards[1]?.id ?? '',
    );
  const [startSide, setStartSide] = useState(
      edge?.source_side ?? sourceSide ?? 'right',
    ),
    [endSide, setEndSide] = useState(edge?.target_side ?? targetSide ?? 'left'),
    [startArrow, setStartArrow] = useState(edge?.source_arrow ?? false);
  const [bullets, setBullets] = useState(edge?.bullets.join('\n') ?? ''),
    [detail, setDetail] = useState(edge?.detail ?? ''),
    [directed, setDirected] = useState(edge ? !!edge.directed : true),
    [visible, setVisible] = useState(edge?.label_visible ?? true),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function save(remove = false) {
    setBusy(true);
    try {
      await mutate(
        remove
          ? {
              kind: 'delete_edge',
              id: edge!.id,
              expected_revision: edge!.revision,
            }
          : {
              kind: 'put_edge',
              id: edge?.id ?? null,
              expected_revision: edge?.revision ?? null,
              board_id: boardId,
              source_id: source,
              target_id: target,
              bullets: bullets
                .split('\n')
                .map((s) => s.trim())
                .filter(Boolean),
              detail,
              directed,
              source_arrow: startArrow,
              source_side: startSide,
              target_side: endSide,
              label_visible: visible,
            },
      );
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={edge ? tr('编辑连线') : tr('创建连线')} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="edge-endpoints">
          <label>
            {tr('起点')}
            <select
              aria-label={tr('连线起点')}
              value={source}
              onChange={(e) => setSource(e.target.value)}
            >
              {cards.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            aria-label={tr('反转连线方向')}
            onClick={() => {
              setSource(target);
              setTarget(source);
              setStartSide(endSide);
              setEndSide(startSide);
              setStartArrow(directed);
              setDirected(startArrow);
            }}
          >
            ⇄
          </button>
          <label>
            {tr('终点')}
            <select
              aria-label={tr('连线终点')}
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            >
              {cards.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label>
          {tr('关系要点（每行一条）')}
          <textarea
            aria-label={tr('关系要点')}
            rows={3}
            value={bullets}
            onChange={(e) => setBullets(e.target.value)}
          />
        </label>
        <label>
          {tr('详细说明')}
          <textarea
            aria-label={tr('关系详细说明')}
            rows={5}
            value={detail}
            onChange={(e) => setDetail(e.target.value)}
          />
        </label>
        <div className="edge-ports">
          {(
            [
              [tr('起点连接位置'), startSide, setStartSide],
              [tr('终点连接位置'), endSide, setEndSide],
            ] as const
          ).map(([label, value, set]) => (
            <label key={label}>
              {label}
              <select
                aria-label={label}
                value={value}
                onChange={(e) => set(e.target.value)}
              >
                {[
                  ['top', tr('上侧')],
                  ['right', tr('右侧')],
                  ['bottom', tr('下侧')],
                  ['left', tr('左侧')],
                ].map(([v, label]) => (
                  <option value={v} key={v}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
        <div className="check-row">
          <label className="check">
            <input
              type="checkbox"
              checked={startArrow}
              onChange={(e) => setStartArrow(e.target.checked)}
            />
            {tr('起点显示箭头')}
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={directed}
              onChange={(e) => setDirected(e.target.checked)}
            />
            {tr('终点显示箭头')}
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={visible}
              onChange={(e) => setVisible(e.target.checked)}
            />
            {tr('显示关系摘要')}
          </label>
        </div>
        {error && <p role="alert">{error}</p>}
        <footer>
          {edge && (
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() => void save(true)}
            >
              {tr('删除连线')}
            </button>
          )}
          <button type="button" onClick={onClose}>
            {tr('取消')}
          </button>
          <button
            className="primary"
            type="submit"
            disabled={busy || !source || !target || source === target}
          >
            {tr('保存连线')}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}
