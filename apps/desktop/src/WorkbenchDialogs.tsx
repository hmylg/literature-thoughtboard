import { tr, systemLabel, locale } from './i18n';
import { roles, matchesReference, linkText } from './citation';
import { useState } from 'react';
import { Dialog } from './Dialog';
import { errorMessage } from './bridge';
import type { Card, Mutate, Reference, Snapshot } from './types';
export function NameDialog({
  title,
  initial,
  onSubmit,
  onClose,
}: {
  title: string;
  initial: string;
  onSubmit: (v: string) => Promise<void>;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initial),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  return (
    <Dialog title={title} onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await onSubmit(value);
            onClose();
          } catch (e) {
            setError(errorMessage(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          {tr('名称')}
          <input
            autoFocus
            required
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" onClick={onClose}>
            {tr('取消')}
          </button>
          <button type="submit" className="primary" disabled={busy}>
            {tr('保存名称')}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}
export function LinkDialog({
  card,
  data,
  mutate,
  onClose,
}: {
  card: Card;
  data: Snapshot['data'];
  mutate: Mutate;
  onClose: () => void;
}) {
  const [original] = useState(
    () =>
      new Map(
        data.links
          .filter((l) => l.card_id === card.id)
          .map((l) => [l.reference_id, l]),
      ),
  );
  const [revision] = useState(card.revision);
  const [selected, setSelected] = useState(() => new Set(original.keys()));
  const [drafts, setDrafts] = useState(() => new Map(original));
  const [search, setSearch] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const workspaceId = data.boards.find(
    (b) => b.id === card.board_id,
  )?.workspace_id;
  const local = new Set(
    data.workspace_references
      .filter((r) => r.workspace_id === workspaceId)
      .map((r) => r.reference_id),
  );
  const priority = (id: string) =>
    original.has(id) ? 0 : local.has(id) ? 1 : 2;
  const annotations = [...selected].flatMap((id) => {
    const d = drafts.get(id),
      o = original.get(id);
    return d && (d.role !== (o?.role ?? null) || d.note !== (o?.note ?? ''))
      ? [{ reference_id: id, role: d.role, note: d.note }]
      : [];
  });
  const dirty =
    annotations.length ||
    selected.size !== original.size ||
    [...selected].some((id) => !original.has(id));
  const close = () => {
    if (!busy && (!dirty || window.confirm(tr('放弃未保存的关联与出处？'))))
      onClose();
  };
  const refs = data.references
    .filter(
      (r) =>
        matchesReference(r, search) ||
        (drafts.has(r.id) &&
          linkText(drafts.get(r.id)!)
            .toLowerCase()
            .includes(search.trim().toLowerCase())),
    )
    .sort((a, b) => priority(a.id) - priority(b.id));
  return (
    <Dialog title={tr('关联文献 · {0}', card.title)} onClose={close}>
      <p className="muted">
        {tr(
          '用途和出处跟随这张卡。取消勾选会移除此处的关联和备注，文献仍在资料库中。',
        )}
      </p>
      <input
        data-autofocus
        aria-label={tr('筛选待关联文献')}
        placeholder={tr('按标题、作者、年份、DOI、标签或出处筛选')}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <div className="link-list">
        {!refs.length && <p>{tr('没有匹配的文献')}</p>}
        {refs.map((r, i) => {
          const d = drafts.get(r.id) ?? {
            reference_id: r.id,
            card_id: card.id,
            role: null,
            note: '',
            source_locator_id: null,
          };
          const edit = (fields: Partial<typeof d>) =>
            setDrafts((old) => new Map(old).set(r.id, { ...d, ...fields }));
          return (
            <section key={r.id}>
              <label className="check">
                <input
                  type="checkbox"
                  checked={selected.has(r.id)}
                  onChange={(e) => {
                    const next = new Set(selected);
                    if (e.target.checked) next.add(r.id);
                    else next.delete(r.id);
                    setSelected(next);
                  }}
                />
                <span>
                  {r.title}
                  <small>
                    {[
                      r.authors[0]?.family,
                      r.year,
                      r.doi,
                      r.metadata_status === 'verified'
                        ? tr('已核对')
                        : tr('待核对'),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </span>
              </label>
              {selected.has(r.id) && (
                <div className="link-fields">
                  <label>
                    {tr('用途')}
                    <select
                      aria-label={tr('引用用途 {0}', i + 1)}
                      value={d.role ?? ''}
                      onChange={(e) => edit({ role: e.target.value || null })}
                    >
                      <option value="">{tr('未指定')}</option>
                      {d.role && !Object.hasOwn(roles, d.role) && (
                        <option value={d.role}>{d.role}</option>
                      )}
                      {Object.entries(roles).map(([k, v]) => (
                        <option key={k} value={k}>
                          {systemLabel(v)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    {tr('出处与备注')}
                    <textarea
                      rows={2}
                      aria-label={tr('出处与备注 {0}', i + 1)}
                      value={d.note ?? ''}
                      placeholder={tr('第 17 页 · 图 3b · 样品条件')}
                      onChange={(e) => edit({ note: e.target.value })}
                    />
                    {d.source_locator_id && (
                      <small>
                        {tr('定位记录 ')}
                        {d.source_locator_id}
                      </small>
                    )}
                  </label>
                </div>
              )}
            </section>
          );
        })}
      </div>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button onClick={close}>{tr('取消')}</button>
        <button
          className="primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await mutate({
                kind: 'set_card_references',
                card_id: card.id,
                expected_revision: revision,
                reference_ids: [...selected],
                annotations,
              });
              onClose();
            } catch (e) {
              setError(errorMessage(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          {tr('保存关联')}
        </button>
      </footer>
    </Dialog>
  );
}
export function DeleteDialog({
  entity,
  type,
  snapshot,
  mutate,
  onClose,
}: {
  entity: Card | Reference;
  type: 'card' | 'reference';
  snapshot: Snapshot;
  mutate: Mutate;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const links = snapshot.data.links.filter((l) =>
    type === 'card' ? l.card_id === entity.id : l.reference_id === entity.id,
  ).length;
  const edges = snapshot.data.edges.filter(
    (e) => e.source_id === entity.id || e.target_id === entity.id,
  ).length;
  return (
    <Dialog
      title={type === 'card' ? tr('删除思想卡') : tr('删除全局文献')}
      onClose={onClose}
    >
      <p>
        {tr('删除「')}
        {entity.title}
        {locale() === 'en' ? '”?' : '」？'}
      </p>
      <p>
        {type === 'card'
          ? tr(
              '将移除 {0} 条连线、{1} 个文献关联及区域成员关系；保留全局文献和图片原件。',
              edges,
              links,
            )
          : tr(
              '将从所有画板移除这篇文献及 {0} 个思想卡关联；保留思想卡正文。',
              links,
            )}
      </p>
      <p className="muted">{tr('可通过顶部“撤销”恢复本次删除。')}</p>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button onClick={onClose}>{tr('取消')}</button>
        <button
          className="danger"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await mutate({
                kind: type === 'card' ? 'delete_card' : 'delete_reference',
                id: entity.id,
                expected_revision: entity.revision,
                expected_change_seq: snapshot.change_seq,
              });
              onClose();
            } catch (e) {
              setError(errorMessage(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          {tr('确认删除')}
        </button>
      </footer>
    </Dialog>
  );
}
