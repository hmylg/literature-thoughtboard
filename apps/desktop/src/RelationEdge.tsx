import { tr, useLanguage } from './i18n';
import { createPortal } from 'react-dom';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  BaseEdge,
  getBezierPath,
  useStore,
  type Edge,
  type EdgeProps,
} from '@xyflow/react';
import { CanvasOverlay } from './CanvasOverlay';
import { Icon } from './Icon';
export type ThoughtEdge = Edge<
  {
    bullets: string[];
    detail: string;
    label_visible: boolean;
    onEdit: () => void;
  },
  'thought'
>;
// Label metrics in CSS px at 100% zoom; keep in step with `.edge-note > button`.
const LABEL_FONT = 12,
  LABEL_PAD = 16,
  LABEL_MAX = 132,
  LABEL_HEIGHT = 24,
  LABEL_MARGIN = 6,
  // Connection points sit this far outside each card edge.
  HANDLE_OFFSET = 3;
let measureCtx: CanvasRenderingContext2D | null | undefined;
function textWidth(text: string) {
  if (measureCtx === undefined)
    measureCtx = document.createElement('canvas').getContext('2d');
  if (!measureCtx) return text.length * LABEL_FONT;
  measureCtx.font = `${LABEL_FONT}px ${getComputedStyle(document.documentElement).fontFamily}`;
  return measureCtx.measureText(text).width;
}
export function RelationEdge(props: EdgeProps<ThoughtEdge>) {
  useLanguage();
  const [open, setOpen] = useState(false),
    [path, x, y] = getBezierPath(props),
    overlay = useContext(CanvasOverlay);
  // Like every other popover, the detail closes on an outside press or Esc.
  const noteRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const press = (e: PointerEvent) => {
      if (!noteRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('keydown', key);
    };
  }, [open]);
  const summary = props.data?.bullets[0] || tr('关系');
  // The gap is in board coordinates. Labels shrink with the canvas, but
  // stop growing at 100%. Only crossing the fit threshold changes the DOM.
  const horizontal = (p: string) => p === 'left' || p === 'right';
  const vertical = (p: string) => p === 'top' || p === 'bottom';
  const gap =
    horizontal(props.sourcePosition) && horizontal(props.targetPosition)
      ? Math.abs(props.targetX - props.sourceX) + 2 * HANDLE_OFFSET
      : vertical(props.sourcePosition) && vertical(props.targetPosition)
        ? Math.abs(props.targetY - props.sourceY) + 2 * HANDLE_OFFSET
        : Infinity;
  const labelWidth = useMemo(
    () => Math.min(LABEL_MAX, textWidth(summary) + LABEL_PAD),
    [summary],
  );
  const needed = horizontal(props.sourcePosition) ? labelWidth : LABEL_HEIGHT;
  // When the label would spill onto card text it folds into a small marker
  // on the line; hover or keyboard focus shows the full label.
  const compact = useStore((s) => {
    const zoom = s.transform[2];
    return !open && gap * zoom < needed * Math.min(1, zoom) + LABEL_MARGIN;
  });
  return (
    <>
      <BaseEdge
        path={path}
        markerEnd={props.markerEnd}
        markerStart={props.markerStart}
        style={{
          stroke: props.selected ? '#357b6c' : '#899892',
          strokeWidth: props.selected ? 1.8 : 1.2,
        }}
      />
      {overlay &&
        props.data?.label_visible &&
        createPortal(
          <div
            ref={noteRef}
            className={`edge-note nodrag nopan ${open ? 'is-open' : ''} ${compact ? 'is-compact' : ''}`}
            style={{
              left: x,
              top: y,
            }}
          >
            <button
              onClick={() => setOpen(!open)}
              aria-expanded={open}
              aria-label={summary}
              title={summary}
            >
              <span className="edge-summary">{summary}</span>
              <span className="edge-toggle" aria-hidden="true">
                <Icon name={open ? 'minus' : 'plus'} size={10} />
              </span>
            </button>
            {open && (
              <div className="edge-detail">
                <strong>{tr('关系说明')}</strong>
                <ul>
                  {props.data.bullets.map((t, i) => (
                    <li key={i}>{t}</li>
                  ))}
                </ul>
                <p>{props.data.detail}</p>
                <button onClick={props.data.onEdit}>{tr('编辑关系')}</button>
              </div>
            )}
          </div>,
          overlay,
        )}
    </>
  );
}
