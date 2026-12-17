import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { locale, tr, type Language } from './i18n';
import { Icon } from './Icon';
import type { Card, Snapshot } from './types';

type Data = Snapshot['data'];
type Practice = {
  board: string;
  language: Language;
  ids: string[];
  done: boolean[];
};

function load(key: string): Practice[] {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '[]');
    return saved.filter(
      (p: Practice) =>
        typeof p?.board === 'string' &&
        ['zh-CN', 'en'].includes(p.language) &&
        Array.isArray(p.ids) &&
        p.ids.length === 6 &&
        p.ids.every((id) => typeof id === 'string') &&
        Array.isArray(p.done) &&
        p.done.length === 5 &&
        p.done.every((flag) => typeof flag === 'boolean'),
    );
  } catch {
    return [];
  }
}

// Only the device-local checklist lives here. Card contents, edits and undo
// always come from the committed library, including after a reload.
export function usePractice(data?: Data, board?: string) {
  const key = 'thoughtboard.practice.v1.' + data?.library_id;
  const [session, setSession] = useState<{ key: string; list: Practice[] }>();
  const list = useMemo(
    () =>
      session?.key === key ? session.list : data?.library_id ? load(key) : [],
    [key, session, data?.library_id],
  );
  const save = useCallback(
    (next: Practice[]) => {
      setSession({ key, list: next });
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // Storage may be unavailable in a restricted WebView.
      }
    },
    [key],
  );
  const active = list.find((p) => p.board === board);
  const resume = list.find(
    (p) =>
      p.language === locale() && data?.boards.some((b) => b.id === p.board),
  );
  const previous = useRef<Card[]>([]);
  useEffect(() => {
    const before = previous.current;
    const now = active
      ? (data?.cards.filter((c) => c.board_id === active.board) ?? [])
      : [];
    previous.current = now;
    if (!active || active.done.every(Boolean)) return;
    const { ids, done } = active;
    const prior = (i: number) => before.find((c) => c.id === ids[i]);
    const current = (i: number) => now.find((c) => c.id === ids[i]);
    const first = current(0),
      original = prior(0),
      second = current(1),
      prompt = prior(1);
    const flags = [
      first && original && (first.x !== original.x || first.y !== original.y),
      second &&
        prompt &&
        (second.title !== prompt.title ||
          second.plain_text !== prompt.plain_text),
      now.some((c) => !ids.includes(c.id)),
      !current(2),
      done[3] && !!current(2),
    ];
    if (flags.some((flag, i) => flag && !done[i])) {
      const updated = {
        ...active,
        done: done.map((value, i) => value || !!flags[i]),
      };
      save(list.map((p) => (p === active ? updated : p)));
    }
  }, [active, data?.cards, list, save]);

  function register(snapshot: Data, id: string, language: Language) {
    const ids = snapshot.cards
      .filter((c) => c.board_id === id)
      .sort((a, b) => a.y - b.y || a.x - b.x)
      .map((c) => c.id);
    if (ids.length === 6)
      save([
        { board: id, language, ids, done: [false, false, false, false, false] },
        ...list,
      ]);
  }
  return { active, resume, register };
}

export function PracticeGuide({
  practice,
  cards,
  onFocus,
  onFit,
}: {
  practice: Practice;
  cards: Card[];
  onFocus: (c: Card) => void;
  onFit: () => void;
}) {
  const [open, setOpen] = useState(true);
  const count = practice.done.filter(Boolean).length;
  const steps = [
    tr('拖动 01 右上角的六个点，挪一挪这张卡。'),
    tr('点 02 的正文，写下你想弄清的问题。'),
    tr('点顶部的「＋ 思想卡」，添加一张新卡。'),
    tr('在 03 的「…」菜单中删除这张卡。'),
    tr('点顶部的「撤销」，让 03 和连线一起回来。'),
  ];
  const step =
    practice.done[3] && !practice.done[4] ? 4 : practice.done.indexOf(false);
  const index = [0, 1, -1, 2, -1][step];
  const target = cards.find(
    (c) => c.id === practice.ids[index] && c.board_id === practice.board,
  );
  return (
    <section className="practice-guide" aria-label={tr('动手练习')}>
      <button
        type="button"
        className={
          count === steps.length
            ? 'practice-toggle completed'
            : 'practice-toggle'
        }
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name={count === steps.length ? 'check' : 'chevronRight'} />
        <strong>
          {count === steps.length ? tr('练习完成') : tr('动手练习')}
        </strong>
        <span>
          {count} / {steps.length}
        </span>
      </button>
      {open && (
        <>
          <div className="practice-track" aria-hidden="true">
            {practice.done.map((done, i) => (
              <i key={i} className={done ? 'done' : ''} />
            ))}
          </div>
          <p aria-live="polite">
            {step < 0
              ? tr('试试下面的图表和引用。随时可以从「使用帮助」另开一份练习。')
              : index >= 0 && !target
                ? tr(
                    '找不到这张卡了。试试「撤销」，或从「使用帮助」另开一份练习。',
                  )
                : steps[step]}
          </p>
          <div className="practice-links">
            {target && (
              <button onClick={() => onFocus(target)}>
                {tr('定位到 0{0}', index + 1)}
              </button>
            )}
            <button onClick={onFit}>{tr('查看全板')}</button>
          </div>
        </>
      )}
    </section>
  );
}
