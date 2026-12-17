import { tr, counted, separator, useLanguage } from './i18n';
import { linkText } from './citation';
import { useMemo, useState } from 'react';
import type { Board, Mutate, Reference, Snapshot } from './types';
import { matchesReference } from './citation';
import { Icon } from './Icon';
export function Library({
  data,
  board,
  mutate,
  onAdd,
  onCapture,
  onFind,
  onEdit,
  onDelete,
  onCollapse,
  columns,
  onColumns,
}: {
  data: Snapshot['data'];
  board: Board;
  mutate: Mutate;
  onAdd: (includeBoard: boolean) => void;
  onCapture: (ref: Reference) => void;
  onFind: (ref: Reference) => void;
  onEdit: (r: Reference) => void;
  onDelete: (r: Reference) => void;
  onCollapse: () => void;
  columns: 'auto' | 'two';
  onColumns: (columns: 'auto' | 'two') => void;
}) {
  const language = useLanguage();
  const [search, setSearch] = useState(''),
    [scope, setScope] = useState('board'),
    [status, setStatus] = useState('all'),
    [sort, setSort] = useState('title'),
    [expanded, setExpanded] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [filtersOpen, setFiltersOpen] = useState(false);
  // Status / sort stay folded away unless opened or no longer at defaults, so
  // an active filter is never hidden from view.
  const filtered = status !== 'all' || sort !== 'title',
    filtersShown = filtersOpen || filtered;
  const counts = useMemo(() => {
    const ids = new Set(
      data.cards.filter((c) => c.board_id === board.id).map((c) => c.id),
    );
    const result = new Map<string, number>();
    for (const l of data.links)
      if (ids.has(l.card_id))
        result.set(l.reference_id, (result.get(l.reference_id) ?? 0) + 1);
    return result;
  }, [data.cards, data.links, board.id]);
  const byNote = useMemo(() => {
    const q = search.trim().toLocaleLowerCase(language);
    const result = new Set<string>();
    if (q)
      for (const l of data.links)
        if (linkText(l).toLocaleLowerCase(language).includes(q))
          result.add(l.reference_id);
    return result;
  }, [data.links, language, search]);
  const selected = new Set(
    data.workspace_references
      .filter((r) => r.workspace_id === board.workspace_id)
      .map((r) => r.reference_id),
  );
  const refs = data.references
    .filter(
      (r) =>
        (scope === 'all' || selected.has(r.id)) &&
        (status === 'all' || r.metadata_status === status) &&
        (matchesReference(r, search) || byNote.has(r.id)),
    )
    .sort((a, b) =>
      sort === 'year'
        ? (b.year ?? 0) - (a.year ?? 0)
        : sort === 'heat'
          ? (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0)
          : a.title.localeCompare(b.title, language),
    );
  async function include(r: Reference) {
    setBusy(true);
    try {
      await mutate({
        kind: 'set_workspace_reference',
        workspace_id: board.workspace_id,
        expected_revision: data.workspaces.find(
          (w) => w.id === board.workspace_id,
        )!.revision,
        reference_id: r.id,
        included: !selected.has(r.id),
      });
    } catch {
      /* Parent displays the concrete storage error. */
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <header className="library-heading">
        <h2>
          {tr('文献库 ')}
          <small>{data.references.length}</small>
        </h2>
        <div>
          <button
            aria-label={tr('添加文献')}
            onClick={() => onAdd(scope === 'board')}
          >
            <Icon name="plus" />
          </button>
          <button aria-label={tr('收起文献库')} onClick={onCollapse}>
            <Icon name="chevronLeft" />
          </button>
        </div>
      </header>
      <nav className="library-tabs" aria-label={tr('文献范围')}>
        <button
          aria-pressed={scope === 'board'}
          onClick={() => setScope('board')}
        >
          {tr('项目集合')}
        </button>
        <button aria-pressed={scope === 'all'} onClick={() => setScope('all')}>
          {tr('全部文献')}
        </button>
        <button
          className="library-columns"
          aria-label={tr('切换双列文献')}
          aria-pressed={columns === 'two'}
          onClick={() => onColumns(columns === 'two' ? 'auto' : 'two')}
          title={tr('双列显示；再次点击恢复自动排列')}
        >
          <Icon name="columns" size={15} />
        </button>
      </nav>
      <div className="library-search-row">
        <input
          className="library-search"
          aria-label={tr('搜索文献')}
          placeholder={tr('标题、作者、年份、DOI、备注…')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <button
          className="library-filter-toggle"
          aria-label={tr('筛选与排序')}
          title={tr('筛选与排序')}
          aria-expanded={filtersShown}
          aria-pressed={filtered}
          onClick={() => setFiltersOpen(!filtersShown)}
        >
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M4 6h16M7 12h10M10 18h4" />
          </svg>
        </button>
      </div>
      <div className="library-filters" hidden={!filtersShown}>
        <select
          aria-label={tr('文献核对状态')}
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="all">{tr('全部状态')}</option>
          <option value="unverified">{tr('待核对')}</option>
          <option value="verified">{tr('已核对')}</option>
        </select>
        <select
          aria-label={tr('文献排序')}
          value={sort}
          onChange={(e) => setSort(e.target.value)}
        >
          <option value="title">{tr('按标题')}</option>
          <option value="year">{tr('年份从新到旧')}</option>
          <option value="heat">{tr('引用数从多到少')}</option>
        </select>
      </div>
      <div className="reference-scroll">
        <div
          className={`reference-list ${columns === 'two' ? 'two-columns' : ''}`}
        >
          {refs.map((r) => (
            <article
              className={`reference ${expanded === r.id ? 'expanded' : ''}`}
              key={r.id}
              data-reference-id={r.id}
            >
              <button
                className="reference-summary"
                aria-expanded={expanded === r.id}
                onClick={() => setExpanded(expanded === r.id ? null : r.id)}
              >
                <h3>{r.title}</h3>
                <p>
                  {r.authors
                    .map((a) => [a.family, a.given].filter(Boolean).join(' '))
                    .join(separator()) || tr('作者待补充')}
                  {r.year ? ` · ${r.year}` : ''}
                </p>
              </button>
              <div className="source-actions">
                <span className="reference-status">
                  {r.metadata_status === 'verified'
                    ? tr('已核对')
                    : tr('待核对')}
                  {r.metadata_source === 'synthetic-demo' ? tr(' · 示例') : ''}
                </span>
                <button
                  className="heat"
                  aria-label={tr(
                    '{0}引用',
                    counted(counts.get(r.id) ?? 0, ' 张思想卡'),
                  )}
                  title={tr('查看本板引用，可切换到整个项目')}
                  onClick={() => onFind(r)}
                >
                  {counted(counts.get(r.id) ?? 0, ' 张卡')}
                </button>
                <button
                  className="capture"
                  title={tr('新建思想卡并关联这篇文献')}
                  onClick={() => onCapture(r)}
                >
                  {tr('＋ 记一条')}
                </button>
              </div>
              {expanded === r.id && (
                <div className="reference-detail">
                  {r.venue && <p>{r.venue}</p>}
                  {r.doi && <p>DOI: {r.doi}</p>}
                  {r.notes && <p>{r.notes}</p>}
                  {r.tags.length > 0 && (
                    <p>
                      {r.tags
                        .filter(Boolean)
                        .map((t) => '#' + t)
                        .join(' ')}
                    </p>
                  )}

                  <div className="reference-actions">
                    <button onClick={() => onEdit(r)}>{tr('编辑')}</button>
                    <button disabled={busy} onClick={() => void include(r)}>
                      {selected.has(r.id)
                        ? tr('移出项目集合')
                        : tr('加入项目集合')}
                    </button>
                    <button className="danger" onClick={() => onDelete(r)}>
                      {tr('删除文献')}
                    </button>
                  </div>
                </div>
              )}
            </article>
          ))}
        </div>
        {!refs.length && (
          <div className="empty-library">
            {/* Nothing typed and nothing filtered means the list is simply
                empty, which reads differently from "no match". */}
            <p>
              {search || status !== 'all'
                ? tr('没有匹配的文献。')
                : scope === 'board'
                  ? tr('这个项目还没有文献。')
                  : tr('文献库还是空的。')}
            </p>
            {scope === 'board' && !search && status === 'all' && (
              <button onClick={() => onAdd(true)}>{tr('添加文献')}</button>
            )}
            {(scope !== 'board' || data.references.length > 0) && (
              <button
                onClick={
                  scope === 'board' ? () => setScope('all') : () => onAdd(false)
                }
              >
                {scope === 'board'
                  ? tr('从全部文献中选择')
                  : tr('添加第一篇文献')}
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
}
