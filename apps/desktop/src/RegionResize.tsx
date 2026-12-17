import { tr } from './i18n';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useViewport } from '@xyflow/react';
import { bounds, resizePath, type Point } from './geometry';
import type { Region } from './types';
type Box = ReturnType<typeof bounds>;
const handles = [
  ['nw', 0, 0],
  ['n', 0.5, 0],
  ['ne', 1, 0],
  ['e', 1, 0.5],
  ['se', 1, 1],
  ['s', 0.5, 1],
  ['sw', 0, 1],
  ['w', 0, 0.5],
] as const;
export function RegionResize({
  region,
  onPreview,
  onBusy,
  onCommit,
  onError,
}: {
  region: Region;
  onPreview: (value: { id: string; path: string } | null) => void;
  onBusy: (active: boolean) => void;
  onCommit: (region: Region, box: Box) => Promise<void>;
  onError: (error: unknown) => void;
}) {
  const [box, setBox] = useState<Box | null>(null);
  const viewport = useViewport();
  const originalBox = useMemo(() => bounds(region.path), [region.path]);
  const drag = useRef<{
    origin: Box;
    next: Box;
    start: Point;
    handle: string;
    zoom: number;
    region: Region;
  } | null>(null);
  const callbacks = useRef({ onPreview, onBusy });
  callbacks.current = { onPreview, onBusy };
  function cancel() {
    if (drag.current) {
      drag.current = null;
      setBox(null);
      callbacks.current.onPreview(null);
      callbacks.current.onBusy(false);
    }
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && drag.current) {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    };
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('keydown', key, true);
      if (drag.current) {
        callbacks.current.onPreview(null);
        callbacks.current.onBusy(false);
      }
    };
  }, []);
  const b = box ?? originalBox;
  if (b.width < 1 || b.height < 1) return null;
  return (
    <div
      className="region-resize"
      aria-label={tr('区域尺寸控制')}
      style={{
        left: viewport.x + b.x * viewport.zoom,
        top: viewport.y + b.y * viewport.zoom,
        width: b.width * viewport.zoom,
        height: b.height * viewport.zoom,
      }}
    >
      {handles.map(([name, x, y]) => (
        <button
          key={name}
          className={`region-resize-handle ${name}`}
          aria-label={tr('缩放区域 {0}', name)}
          title={tr('拖动边或角调整大小；按住 Shift 拖角点可等比例缩放。')}
          // Side handles are strips between the corner targets (CSS).
          style={{
            left: x === 0.5 ? 12 : `${x * 100}%`,
            top: y === 0.5 ? 12 : `${y * 100}%`,
          }}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.stopPropagation();
            e.currentTarget.setPointerCapture(e.pointerId);
            const original = bounds(region.path);
            drag.current = {
              origin: original,
              next: original,
              start: { x: e.clientX, y: e.clientY },
              handle: name,
              zoom: viewport.zoom,
              region,
            };
            onBusy(true);
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            e.stopPropagation();
            const dx = (e.clientX - d.start.x) / d.zoom,
              dy = (e.clientY - d.start.y) / d.zoom,
              o = d.origin;
            let w =
                o.width +
                (d.handle.includes('w')
                  ? -dx
                  : d.handle.includes('e')
                    ? dx
                    : 0),
              h =
                o.height +
                (d.handle.includes('n')
                  ? -dy
                  : d.handle.includes('s')
                    ? dy
                    : 0);
            if (d.handle.length === 2 && e.shiftKey) {
              const ratio = Math.max(
                12 / o.width,
                12 / o.height,
                Math.abs(w / o.width - 1) > Math.abs(h / o.height - 1)
                  ? w / o.width
                  : h / o.height,
              );
              w = o.width * ratio;
              h = o.height * ratio;
            } else {
              w = Math.max(12, w);
              h = Math.max(12, h);
            }
            d.next = {
              x: d.handle.includes('w') ? o.x + o.width - w : o.x,
              y: d.handle.includes('n') ? o.y + o.height - h : o.y,
              width: w,
              height: h,
            };
            setBox(d.next);
            onPreview({
              id: d.region.id,
              path: resizePath(d.region.path, d.next),
            });
          }}
          onPointerUp={(e) => {
            e.stopPropagation();
            const d = drag.current;
            if (!d) return;
            drag.current = null;
            void (async () => {
              try {
                if (JSON.stringify(d.origin) !== JSON.stringify(d.next))
                  await onCommit(d.region, d.next);
              } catch (error) {
                onError(error);
              } finally {
                setBox(null);
                onPreview(null);
                onBusy(false);
              }
            })();
          }}
          onPointerCancel={cancel}
        />
      ))}
    </div>
  );
}
