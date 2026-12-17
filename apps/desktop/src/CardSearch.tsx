import { tr } from './i18n';
import { useEffect, useState, useMemo, useRef } from 'react';
import { Dialog } from './Dialog';
import { workspaceLabel } from './reading';
import { matchesReference, linkText, type LinkedReference } from './citation';
import type { Board, Card, Reference, Snapshot } from './types';

function snippet(text: string, q: string) {
  const i = Math.max(0, text.toLocaleLowerCase().indexOf(q) - 18);
  return (
    (i ? '…' : '') + text.slice(i, i + 96) + (text.length > i + 96 ? '…' : '')
  );
}
const pageSize = 40;
export function CardSearch({
  data,
  board,
  sources,
  reference,
  onClose,
  onGo,
}: {
  data: Snapshot['data'];
  board: Board;
  sources: Map<string, LinkedReference[]>;
  reference?: Reference;
  onClose: () => void;
  onGo: (card: Card) => Promise<void>;
}) {
  const [query, setQuery] = useState(''),
    [scope, setScope] = useState('board'),
    [active, setActive] = useState(0),
    [limit, setLimit] = useState(pageSize);
  const selected = useRef<HTMLButtonElement>(null);
  const reset = () => {
    setActive(0);
    setLimit(pageSize);
  };
  const changeScope = (s: string) => {
    reset();
    setScope(s);
  };
  const results = useMemo(() => {
    const q = query.toLocaleLowerCase().trim();
    const boards = new Map(data.boards.map((b) => [b.id, b]));
    const labels = new Map(
      data.workspaces.map((w) => [w.id, workspaceLabel(data.workspaces, w)]),
    );
    const regions = new Map(data.regions.map((r) => [r.id, r.name]));
    const members = new Map<string, string[]>();
    if (q)
      for (const m of data.memberships) {
        if (m.source === 'manual_exclude') continue;
        const list = members.get(m.card_id) ?? [];
        list.push(regions.get(m.region_id) ?? '');
        members.set(m.card_id, list);
      }
    const matches = (text: string) => text.toLocaleLowerCase().includes(q);
    const hits = [];
    for (const c of data.cards) {
      if (scope === 'board' && c.board_id !== board.id) continue;
      const b = boards.get(c.board_id);
      if (
        !b ||
        (scope === 'workspace' && b.workspace_id !== board.workspace_id)
      )
        continue;
      const refs = sources.get(c.id) ?? [];
      const linked = reference && refs.find((r) => r.id === reference.id);
      if (reference && !linked) continue;
      const main = linked ? linkText(linked.source) : '';
      let detail = main || c.plain_text;
      if (q) {
        if (matches(c.title)) detail = tr('标题 · ') + c.title;
        else if (matches(c.plain_text))
          detail = tr('正文 · ') + snippet(c.plain_text, q);
        else {
          const region = members.get(c.id)?.find(matches);
          const ref = refs.find(
            (r) => matches(linkText(r.source)) || matchesReference(r, q),
          );
          if (region) detail = tr('区域 · ') + region;
          else if (ref)
            detail = matches(linkText(ref.source))
              ? tr('出处 · ') + snippet(linkText(ref.source), q)
              : tr('文献 · ') +
                ref.title +
                ' · ' +
                snippet(
                  [
                    ref.authors.map((a) => a.family + ' ' + a.given).join(' '),
                    ref.year,
                    ref.doi,
                    ref.venue,
                    ...ref.tags,
                    ref.notes,
                  ].join(' '),
                  q,
                );
          else continue;
        }
      } else detail = snippet(detail, '');
      hits.push({
        card: c,
        place: labels.get(b.workspace_id) + ' / ' + b.name,
        detail,
      });
    }
    return hits.sort(
      (a, b) =>
        Number(b.card.board_id === board.id) -
        Number(a.card.board_id === board.id),
    );
  }, [query, scope, board, data, reference, sources]);
  const index = Math.min(active, results.length - 1);
  useEffect(() => {
    selected.current?.scrollIntoView({ block: 'nearest' });
  }, [index, results]);
  return (
    <Dialog title={tr('查找思想卡')} onClose={onClose}>
      {reference && (
        <p className="resume-caption">
          {tr('引用《')}
          {reference.title}
          {tr('》的思想卡')}
        </p>
      )}
      <div className="search-row">
        <input
          data-autofocus
          aria-label={tr('搜索思想卡')}
          value={query}
          placeholder={tr('卡片、区域、文献、作者、DOI 或图号')}
          onChange={(e) => {
            reset();
            setQuery(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229 || index < 0)
              return;
            if (e.key === 'Enter') {
              e.preventDefault();
              void onGo(results[index].card);
            }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              const next = Math.max(
                0,
                Math.min(
                  index + (e.key === 'ArrowDown' ? 1 : -1),
                  results.length - 1,
                ),
              );
              setActive(next);
              if (next >= limit) setLimit(limit + pageSize);
            }
          }}
        />
        <select
          aria-label={tr('思想卡搜索范围')}
          value={scope}
          onChange={(e) => changeScope(e.target.value)}
        >
          <option value="board">{tr('当前画板')}</option>
          <option value="workspace">{tr('当前项目')}</option>
          <option value="all">{tr('全部项目')}</option>
        </select>
      </div>
      <p role="status" className="muted">
        {results.length
          ? tr('共 {0} 张 · ↑↓ 选择，回车定位，Esc 关闭', results.length)
          : tr('在这个范围内没有找到思想卡')}
      </p>
      {!results.length && scope !== 'all' && (
        <button
          onClick={() => changeScope(scope === 'board' ? 'workspace' : 'all')}
        >
          {scope === 'board' ? tr('查找整个项目') : tr('查找全部项目')}
        </button>
      )}
      <div className="search-results">
        {results.slice(0, limit).map(({ card, place, detail }, i) => (
          <button
            key={card.id}
            ref={index === i ? selected : undefined}
            aria-current={i === index}
            onFocus={() => setActive(i)}
            onClick={() => void onGo(card)}
          >
            <strong>{card.title}</strong>
            <small>{place}</small>
            {detail && <p>{detail}</p>}
          </button>
        ))}
        {results.length > limit && (
          <button onClick={() => setLimit(limit + pageSize)}>
            {tr('显示更多')}
          </button>
        )}
      </div>
    </Dialog>
  );
}
