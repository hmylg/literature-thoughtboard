import { tr } from '../i18n';
import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Dialog } from '../Dialog';
export type Crop = { x: number; y: number; w: number; h: number };
export function changeCrop(
  c: Crop,
  handle: string,
  dx: number,
  dy: number,
): Crop {
  const clamp = (n: number, min: number, max: number) =>
    Math.max(min, Math.min(max, n));
  if (handle === 'move')
    return {
      ...c,
      x: clamp(c.x + dx, 0, 1 - c.w),
      y: clamp(c.y + dy, 0, 1 - c.h),
    };
  let left = c.x,
    top = c.y,
    right = c.x + c.w,
    bottom = c.y + c.h;
  if (handle.includes('w')) left = clamp(left + dx, 0, right - 0.05);
  if (handle.includes('e')) right = clamp(right + dx, left + 0.05, 1);
  if (handle.includes('n')) top = clamp(top + dy, 0, bottom - 0.05);
  if (handle.includes('s')) bottom = clamp(bottom + dy, top + 0.05, 1);
  return { x: left, y: top, w: right - left, h: bottom - top };
}
export function ImageCropDialog({
  src,
  ratio,
  initial,
  onApply,
  onClose,
}: {
  src: string;
  ratio: number;
  initial: Crop;
  onApply: (crop: Crop) => void;
  onClose: () => void;
}) {
  const [crop, setCrop] = useState(initial);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    x: number;
    y: number;
    w: number;
    h: number;
    crop: Crop;
    handle: string;
  } | null>(null);
  return createPortal(
    <Dialog title={tr('裁剪图片')} onClose={onClose}>
      <p className="muted">
        {tr('拖动边框裁剪，拖动中间调整位置。原图会保留。')}
      </p>
      <div
        ref={stage}
        className="crop-stage"
        style={{ aspectRatio: ratio, width: `min(100%, ${60 * ratio}vh)` }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          setCrop(
            changeCrop(
              d.crop,
              d.handle,
              (e.clientX - d.x) / d.w,
              (e.clientY - d.y) / d.h,
            ),
          );
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
        onPointerCancel={() => {
          if (drag.current) setCrop(drag.current.crop);
          drag.current = null;
        }}
      >
        <img src={src} alt={tr('裁剪原图')} draggable={false} />
        <div
          className="crop-selection"
          data-testid="crop-selection"
          style={{
            left: `${crop.x * 100}%`,
            top: `${crop.y * 100}%`,
            width: `${crop.w * 100}%`,
            height: `${crop.h * 100}%`,
          }}
        >
          {['move', 'nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map(
            (handle, i) => (
              <button
                key={handle}
                type="button"
                aria-label={tr(
                  '裁剪{0}',
                  [
                    tr('位置'),
                    tr('左上角'),
                    tr('上边'),
                    tr('右上角'),
                    tr('右边'),
                    tr('右下角'),
                    tr('下边'),
                    tr('左下角'),
                    tr('左边'),
                  ][i],
                )}
                className={`crop-handle crop-${handle}`}
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  const b = stage.current!.getBoundingClientRect();
                  drag.current = {
                    x: e.clientX,
                    y: e.clientY,
                    w: b.width,
                    h: b.height,
                    crop,
                    handle,
                  };
                }}
                onKeyDown={(e) => {
                  const steps: Record<string, [number, number]> = {
                    ArrowLeft: [-1, 0],
                    ArrowRight: [1, 0],
                    ArrowUp: [0, -1],
                    ArrowDown: [0, 1],
                  };
                  const v = steps[e.key];
                  if (v) {
                    e.preventDefault();
                    const step = e.shiftKey ? 0.05 : 0.01;
                    setCrop(changeCrop(crop, handle, v[0] * step, v[1] * step));
                  }
                }}
              />
            ),
          )}
        </div>
      </div>
      <footer>
        <button onClick={() => setCrop({ x: 0, y: 0, w: 1, h: 1 })}>
          {tr('恢复整图')}
        </button>
        <button onClick={onClose}>{tr('取消')}</button>
        <button className="primary" onClick={() => onApply(crop)}>
          {tr('应用裁剪')}
        </button>
      </footer>
    </Dialog>,
    document.body,
  );
}
