import { tr, counted, useLanguage, separator } from './i18n';
import { createPortal } from 'react-dom';
import { CanvasOverlay } from './CanvasOverlay';
import {
  Handle,
  NodeResizer,
  Position,
  useStore,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { SerializedEditorState } from 'lexical';
import { CardTitle } from './CardTitle';
import { CardEditor } from './editor/CardEditor';
import { call, errorMessage } from './bridge';
import { drafts } from './drafts';
import type { Card, MutationResult } from './types';
import { MoreMenu } from './MoreMenu';
import {
  authorName,
  shortCitation,
  linkText,
  type LinkedReference,
} from './citation';
import { Icon } from './Icon';
export type ThoughtNodeData = {
  card: Card;
  deleted?: boolean;
  referenceCount: number;
  // Linked references in a stable order, and whether the footer shows their
  // short citations (per-viewer choice) or only the count.
  references: LinkedReference[];
  showCitations: boolean;
  isMember: boolean;
  // Every region on this board, and whether this card belongs to it.
  regionChoices: { id: string; name: string; color: string; member: boolean }[];
  onRegion: (cardId: string, regionId: string, join: boolean) => void;
  onSaved: (changed?: MutationResult<Card>) => Promise<void>;
  onDirty: (id: string, dirty: boolean) => void;
  onAction: (card: Card, action: 'references' | 'delete') => void;
  onSelect: (id: string) => void;
  onInteraction: (active: boolean) => void;
};
export type ThoughtFlowNode = Node<ThoughtNodeData, 'thought'>;
export function ThoughtNode({
  data,
  selected,
  width,
  height,
  positionAbsoluteX,
  positionAbsoluteY,
}: NodeProps<ThoughtFlowNode>) {
  useLanguage();
  const { card, onDirty, onSaved } = data;
  const [dirty, setDirty] = useState(false),
    [error, setError] = useState('');
  const [conflict, setConflict] = useState(false),
    [compare, setCompare] = useState(false);
  const pending = useRef<{
    fields: Record<string, unknown>;
    revision: number;
    serial: number;
  } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
    running = useRef<Promise<boolean> | null>(null),
    serial = useRef(0);
  const cardRef = useRef(card);
  cardRef.current = card;
  // Revision of this window's own last save. The card prop catches up only
  // after the board refresh; typing in that gap must build on our save, not
  // on the older prop, or the next save is refused as a conflict.
  const savedRevision = useRef(0);
  const hasDraft = useCallback(() => pending.current !== null, []);
  const [focused, setFocused] = useState(false);
  const toolsBelow = useStore(
    (s) =>
      (selected || focused) &&
      s.transform[1] + positionAbsoluteY * s.transform[2] < 46 * s.transform[2],
  );
  const overlay = useContext(CanvasOverlay);
  // The user owns the card height; overflow scrolls and shows a "…" hint
  // while content remains below the visible area.
  const bodyRef = useRef<HTMLDivElement>(null);
  const [hasMore, setHasMore] = useState(false);
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const measure = () =>
      setHasMore(body.scrollHeight - body.scrollTop - body.clientHeight > 2);
    measure();
    // Defer the overflow indicator until after WebKit delivers all size
    // observations. Changing the indicator can affect layout.
    let frame: number | undefined;
    const observer = new ResizeObserver(() => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        measure();
      });
    });
    observer.observe(body);
    for (const child of Array.from(body.children)) observer.observe(child);
    body.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
      body.removeEventListener('scroll', measure);
    };
  }, [overlay]);
  // Most of the visible card lets pointer events fall through to the Flow node
  // (for dragging), so hover is tracked on that node to raise the card above
  // relation labels while it is being read.
  const flowHeaderRef = useRef<HTMLElement>(null);
  const [hovered, setHovered] = useState(false);
  useEffect(() => {
    const node = flowHeaderRef.current?.parentElement;
    if (!node) return;
    const enter = () => setHovered(true),
      leave = () => setHovered(false);
    node.addEventListener('pointerenter', enter);
    node.addEventListener('pointerleave', leave);
    return () => {
      node.removeEventListener('pointerenter', enter);
      node.removeEventListener('pointerleave', leave);
    };
  }, []);
  // Full reference details open from the footer citations; closes on an
  // outside press or Escape.
  const [citationsOpen, setCitationsOpen] = useState(false),
    citationsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!citationsOpen) return;
    const close = (e: PointerEvent) => {
      const target = e.target as Element;
      if (
        !citationsRef.current?.contains(target) &&
        !target.closest?.('.card-citations')
      )
        setCitationsOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCitationsOpen(false);
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', key);
    };
  }, [citationsOpen]);
  const [cleanAt, setCleanAt] = useState<number | null>(null);
  useEffect(() => {
    if (cleanAt === null || card.revision < cleanAt) return;
    setCleanAt(null);
    if (pending.current) return;
    setDirty(false);
    onDirty(card.id, false);
  }, [card.id, card.revision, cleanAt, onDirty]);
  const save = useCallback((): Promise<boolean> => {
    clearTimeout(timer.current);
    if (running.current) return running.current;
    const work = async () => {
      while (pending.current) {
        const request = { ...pending.current };
        try {
          const result = await call<MutationResult<Card>>('update_card', {
            command: {
              card_id: card.id,
              expected_revision: request.revision,
              command_id: crypto.randomUUID(),
              ...request.fields,
            },
          });
          savedRevision.current = Math.max(
            savedRevision.current,
            result.revision,
          );
          const settled = pending.current?.serial === request.serial;
          if (settled) pending.current = null;
          else if (pending.current) pending.current.revision = result.revision;
          setError('');
          setConflict(false);
          setCompare(false);
          // Stay dirty until the saved revision reaches this card's props (see
          // the effect below); otherwise the editor briefly reloads the
          // pre-save content and the caret jumps to the start.
          if (settled) setCleanAt(result.revision);
          await onSaved(result);
        } catch (e) {
          setError(
            (e as { error?: { code?: string } })?.error?.code === 'NOT_FOUND'
              ? tr(
                  '卡片已在外部删除，草稿仍保留。可复制完整草稿，或放弃这份草稿。',
                )
              : errorMessage(e),
          );
          setConflict(
            (e as { error?: { code?: string } })?.error?.code === 'CONFLICT',
          );
          await onSaved().catch(() => {});
          return false;
        }
      }
      return true;
    };
    running.current = work().finally(() => {
      running.current = null;
    });
    return running.current;
  }, [card.id, onDirty, onSaved]);
  const patch = useCallback(
    (fields: Record<string, unknown>) => {
      pending.current = {
        fields: { ...pending.current?.fields, ...fields },
        revision:
          pending.current?.revision ??
          Math.max(cardRef.current.revision, savedRevision.current),
        serial: ++serial.current,
      };
      setDirty(true);
      onDirty(card.id, true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void save(), 650);
    },
    [card.id, onDirty, save],
  );
  useEffect(() => {
    drafts.set(card.id, { flush: save, patch });
    const flush = () => void save();
    window.addEventListener('thoughtboard-save', flush);
    return () => {
      drafts.delete(card.id);
      clearTimeout(timer.current);
      window.removeEventListener('thoughtboard-save', flush);
    };
  }, [card.id, save, patch]);
  // Free resize by default; holding Shift keeps the proportions (as regions).
  const [shift, setShift] = useState(false);
  useEffect(() => {
    if (!selected) return;
    const track = (e: KeyboardEvent) => setShift(e.shiftKey);
    const reset = () => setShift(false);
    window.addEventListener('keydown', track);
    window.addEventListener('keyup', track);
    window.addEventListener('blur', reset);
    return () => {
      window.removeEventListener('keydown', track);
      window.removeEventListener('keyup', track);
      window.removeEventListener('blur', reset);
      setShift(false);
    };
  }, [selected]);
  // One colour per region the card belongs to, stacked top to bottom in
  // equal parts along the left edge.
  const memberColors = data.regionChoices
    .filter((r) => r.member)
    .map((r) => r.color);
  const memberBar = memberColors.length
    ? `linear-gradient(to bottom, ${memberColors
        .map(
          (c, i) =>
            `${c} ${(i / memberColors.length) * 100}% ${((i + 1) / memberColors.length) * 100}%`,
        )
        .join(', ')})`
    : '';
  return (
    <>
      <NodeResizer
        minWidth={240}
        minHeight={160}
        keepAspectRatio={shift}
        isVisible={selected}
        color="#357b6c"
        onResizeStart={() => data.onInteraction(true)}
        onResizeEnd={(_e, size) => {
          data.onInteraction(false);
          patch({
            x: size.x,
            y: size.y,
            width: size.width,
            height: size.height,
          });
        }}
      />
      {[Position.Top, Position.Right, Position.Bottom, Position.Left].map(
        (position) => (
          <Handle
            key={position}
            id={position}
            type="source"
            position={position}
            aria-label={tr('卡片连接点 {0}', position)}
          />
        ),
      )}
      <header
        className="drag-handle drag-target"
        aria-hidden="true"
        ref={flowHeaderRef}
      >
        <h3 style={{ fontSize: card.title_font_size }}>{card.title}</h3>
        <span>···</span>
      </header>
      {overlay &&
        createPortal(
          <div
            className={`card-position ${selected ? 'is-selected' : ''} ${hovered ? 'is-hovered' : ''}`}
            style={{
              left: positionAbsoluteX,
              top: positionAbsoluteY,
            }}
            onPointerDown={() => data.onSelect(card.id)}
            onPointerEnter={() => setHovered(true)}
            onPointerLeave={() => setHovered(false)}
          >
            <article
              className={`thought-card ${dirty ? 'is-dirty' : ''} ${selected ? 'is-selected' : ''} ${data.isMember ? 'is-member' : ''} ${toolsBelow ? 'tools-below' : ''}`}
              data-region-member={data.isMember}
              data-card-id={card.id}
              onKeyDown={(e) => e.stopPropagation()}
              onFocusCapture={() => setFocused(true)}
              onBlurCapture={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget))
                  setFocused(false);
              }}
              style={{
                width: width ?? card.width,
                height: height ?? card.height,
              }}
            >
              {memberBar && (
                <span
                  className="card-member-bar"
                  aria-hidden="true"
                  style={{ backgroundImage: memberBar }}
                />
              )}
              <header className="drag-handle">
                <CardTitle
                  title={card.title}
                  content={card.title_content_json}
                  fontSize={card.title_font_size}
                  dirty={dirty}
                  hasDraft={hasDraft}
                  onChange={patch}
                />
                {/* Menu sits before the grip so the card's top-right corner
                    stays a drag handle. */}
                <MoreMenu
                  className="card-menu nodrag nopan"
                  label={tr('卡片操作')}
                  items={[
                    {
                      label: tr('关联文献'),
                      onSelect: () => data.onAction(card, 'references'),
                    },
                    ...(data.regionChoices.length
                      ? [
                          'separator' as const,
                          { heading: tr('所在区域') },
                          ...data.regionChoices.map((r) => ({
                            label: r.name || tr('未命名区域'),
                            swatch: r.color,
                            checked: r.member,
                            onSelect: () =>
                              data.onRegion(card.id, r.id, !r.member),
                          })),
                        ]
                      : []),
                    'separator',
                    {
                      label: tr('删除思想卡'),
                      danger: true,
                      onSelect: () => data.onAction(card, 'delete'),
                    },
                  ]}
                />
                <span
                  className="card-drag-grip"
                  title={tr('拖动卡片')}
                  aria-hidden="true"
                >
                  <Icon name="grip" size={14} />
                </span>
              </header>
              <div className={`card-body-frame ${hasMore ? 'has-more' : ''}`}>
                <div className="card-body" ref={bodyRef}>
                  <CardEditor
                    content={card.content_json}
                    dirty={dirty}
                    hasDraft={hasDraft}
                    onChange={(content: SerializedEditorState) =>
                      patch({ content_json: content })
                    }
                  />
                </div>
                {hasMore && (
                  <button
                    className="card-more nodrag nopan"
                    tabIndex={-1}
                    title={tr('还有未显示的内容，点击向下滚动')}
                    aria-label={tr('还有未显示的内容，向下滚动')}
                    onClick={() => {
                      const body = bodyRef.current;
                      if (body)
                        body.scrollBy({
                          top: body.clientHeight * 0.8,
                          behavior: 'smooth',
                        });
                    }}
                  >
                    …
                  </button>
                )}
              </div>
              <footer className="nodrag nopan">
                {data.showCitations && data.references.length ? (
                  <button
                    className="card-citations"
                    aria-expanded={citationsOpen}
                    aria-label={tr(
                      '{0}：{1}',
                      counted(data.references.length, ' 篇文献'),
                      data.references.map(shortCitation).join(separator()),
                    )}
                    title={data.references
                      .map((r) =>
                        [r.title, linkText(r.source)]
                          .filter(Boolean)
                          .join(' · '),
                      )
                      .join('\n')}
                    onClick={() => setCitationsOpen(!citationsOpen)}
                  >
                    {data.references.slice(0, 2).map((r) => (
                      <span key={r.id}>{shortCitation(r)}</span>
                    ))}
                    {data.references.length > 2 && (
                      <span className="card-citations-more">
                        {tr('另 {0} 篇', data.references.length - 2)}
                      </span>
                    )}
                  </button>
                ) : (
                  <button onClick={() => data.onAction(card, 'references')}>
                    {data.referenceCount
                      ? counted(data.referenceCount, ' 篇文献')
                      : tr('关联文献')}
                  </button>
                )}
                <span className="card-status">{dirty ? tr('待保存') : ''}</span>
                {citationsOpen && (
                  <div
                    className="card-citation-detail"
                    role="dialog"
                    aria-label={tr('本卡关联的文献')}
                    ref={citationsRef}
                  >
                    <ul>
                      {data.references.map((r) => (
                        <li key={r.id}>
                          <strong>{r.title || tr('无标题')}</strong>
                          <span>
                            {r.authors.map(authorName).join(separator()) ||
                              tr('作者待补充')}
                            {r.year ? ` · ${r.year}` : ''}
                          </span>
                          {linkText(r.source) && (
                            <span className="source-note">
                              {linkText(r.source)}
                            </span>
                          )}
                          {(r.venue || r.doi) && (
                            <span>
                              {[r.venue, r.doi && `DOI: ${r.doi}`]
                                .filter(Boolean)
                                .join(' · ')}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                    <button
                      onClick={() => {
                        setCitationsOpen(false);
                        data.onAction(card, 'references');
                      }}
                    >
                      {tr('管理关联文献')}
                    </button>
                  </div>
                )}
              </footer>
              {error && (
                <div className="card-error nodrag nopan" role="alert">
                  {error}
                  {conflict && (
                    <>
                      <button onClick={() => setCompare(!compare)}>
                        {tr('比较两个版本')}
                      </button>
                      {compare && (
                        <div className="conflict-diff">
                          <strong>{tr('已保存版本')}</strong>
                          <p>{card.title}</p>
                          <p>{card.plain_text}</p>
                          <strong>{tr('我的待保存改动')}</strong>
                          <p>{draftText(pending.current?.fields)}</p>
                        </div>
                      )}
                      <button
                        onClick={() => {
                          if (pending.current) {
                            pending.current.revision = cardRef.current.revision;
                            void save();
                          }
                        }}
                      >
                        {tr('将我的改动应用到最新版本')}
                      </button>
                    </>
                  )}
                  <button
                    onClick={() =>
                      void navigator.clipboard.writeText(
                        JSON.stringify({
                          ...cardRef.current,
                          ...pending.current?.fields,
                        }),
                      )
                    }
                  >
                    {tr('复制草稿')}
                  </button>
                  <button onClick={() => void save()}>{tr('重试保存')}</button>
                  <button
                    onClick={() => {
                      pending.current = null;
                      setDirty(false);
                      onDirty(card.id, false);
                      setError('');
                      void onSaved();
                    }}
                  >
                    {tr('放弃草稿并载入已保存版本')}
                  </button>
                </div>
              )}
            </article>
          </div>,
          overlay,
        )}
    </>
  );
}

function draftText(fields: Record<string, unknown> | undefined) {
  function text(v: unknown): string {
    if (!v || typeof v !== 'object') return '';
    const n = v as { text?: string; children?: unknown[]; root?: unknown };
    return (
      n.text ??
      (n.root ? text(n.root) : (n.children?.map(text).join('\n') ?? ''))
    );
  }
  if (!fields) return '';
  return Object.entries(fields)
    .map(([key, value]) =>
      key.includes('content_json') ? text(value) : `${key}: ${String(value)}`,
    )
    .join('\n');
}
