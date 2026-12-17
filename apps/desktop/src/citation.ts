import { tr, systemLabel } from './i18n';
import type { Reference, CardSource, Snapshot } from './types';

// Short, scannable reference label for the card footer, e.g.
// "Comparing Magnetic…; Li…; 2013" or "非均匀加热与局部…; 研究者…; 2025".
// Kept deterministic so the same reference reads identically on every card.
const CJK = /[㐀-鿿豈-﫿]/;

export function shortTitle(title: string) {
  const text = title.trim();
  if (!text) return tr('无标题');
  if (CJK.test(text)) return text.length > 8 ? `${text.slice(0, 8)}…` : text;
  const words = text.split(/\s+/);
  if (words.length <= 2 && text.length <= 24) return text;
  const head = words.slice(0, 2).join(' ');
  return `${head.length > 24 ? head.slice(0, 22) : head}…`;
}

export function authorName(a: { given: string; family: string }) {
  return [a.family, a.given].filter(Boolean).join(' ');
}

export function shortAuthors(authors: Reference['authors']) {
  const first = authors[0];
  if (!first) return '';
  const name = first.family || first.given;
  return authors.length > 1 ? `${name}…` : name;
}

export function shortCitation(r: Reference) {
  return [shortTitle(r.title), shortAuthors(r.authors), r.year ?? '']
    .filter((part) => part !== '')
    .join('; ');
}

export const roles: Record<string, string> = {
  supports: '支持',
  opposes: '反证',
  contrast: '方法对照',
  question: '疑问',
  evidence: '证据',
  background: '背景',
};
export function roleLabel(v: string | null) {
  return v && Object.hasOwn(roles, v) ? systemLabel(roles[v]) : (v ?? '');
}
export function linkText(l: CardSource) {
  return [roleLabel(l.role), l.source_locator_id, l.note]
    .filter(Boolean)
    .join(' · ');
}
export function doiKey(value?: string | null) {
  return (value ?? '')
    .trim()
    .replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi\s*:\s*)/i, '')
    .trim()
    .toLowerCase();
}
export function matchesReference(r: Reference, query: string) {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return true;
  return (
    [
      r.title,
      r.year,
      r.doi,
      r.venue,
      r.notes,
      r.tags.join(' '),
      ...r.authors.flatMap((a) => [
        authorName(a),
        a.family + a.given,
        a.given + ' ' + a.family,
      ]),
    ]
      .join(' ')
      .toLocaleLowerCase()
      .includes(q) ||
    (!!doiKey(query) && doiKey(r.doi).includes(doiKey(query)))
  );
}
export type LinkedReference = Reference & { source: CardSource };
export function sourceIndex(
  refs: Reference[],
  links: Snapshot['data']['links'],
) {
  const byCard = new Map<string, LinkedReference[]>();
  const byRef = new Map<string, CardSource[]>();
  for (const link of links) {
    const list = byRef.get(link.reference_id) ?? [];
    list.push(link);
    byRef.set(link.reference_id, list);
  }
  // Preserve the bibliography order on every card.
  for (const r of refs)
    for (const link of byRef.get(r.id) ?? []) {
      const list = byCard.get(link.card_id) ?? [];
      list.push({ ...r, source: link });
      byCard.set(link.card_id, list);
    }
  return { byCard, byRef };
}
