import { useEffect, useState } from 'react';
import { bounds } from './geometry';

type Shadow = {
  path: string;
  url: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

// Only the soft shadow needs pixels. The fill, outline, holes and hit target
// stay vector-sharp at every zoom. Cap the texture even for very large regions.
const padding = 42;
const maxTextureSide = 768;

export function RegionTray({
  path,
  displayedPath,
}: {
  path: string;
  displayedPath: string;
}) {
  const [shadow, setShadow] = useState<Shadow | null>(null);
  useEffect(() => {
    if (!path) return;
    const box = bounds(path);
    const padX = Math.min(padding, box.width * 0.1),
      padY = Math.min(padding, box.height * 0.1);
    const x = box.x - padX,
      y = box.y - padY;
    const w = box.width + 2 * padX,
      h = box.height + 2 * padY;
    const scale = Math.min(0.5, maxTextureSide / Math.max(w, h));
    // At this density a single texel would span more than eight board units.
    // Use the vector contact shadow for these unusually large shapes.
    if (!(w > 0 && h > 0 && scale >= 0.125)) return;

    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(w * scale);
    canvas.height = Math.ceil(h * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const shape = new Path2D(path);
    ctx.setTransform(scale, 0, 0, scale, -x * scale, -y * scale);
    ctx.fillStyle = '#f8faf8';
    ctx.shadowColor = 'rgba(29, 43, 36, 0.08)';
    ctx.shadowOffsetY = 6 * scale;
    ctx.shadowBlur = 24 * scale;
    ctx.fill(shape, 'evenodd');
    ctx.shadowColor = 'rgba(29, 43, 36, 0.07)';
    ctx.shadowOffsetY = scale;
    ctx.shadowBlur = 2 * scale;
    ctx.fill(shape, 'evenodd');
    ctx.shadowColor = 'transparent';
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fill(shape, 'evenodd');

    let active = true;
    const reader = new FileReader();
    const width = canvas.width / scale,
      height = canvas.height / scale;
    reader.onload = () => {
      if (active && typeof reader.result === 'string') {
        setShadow({ path, url: reader.result, x, y, width, height });
      }
    };
    canvas.toBlob((blob) => {
      if (active && blob) reader.readAsDataURL(blob);
    });
    return () => {
      active = false;
      reader.abort();
    };
  }, [path]);

  return (
    <>
      {shadow?.path === path && displayedPath === path ? (
        <image
          aria-hidden="true"
          x={shadow.x}
          y={shadow.y}
          width={shadow.width}
          height={shadow.height}
          href={shadow.url}
        />
      ) : (
        <path
          aria-hidden="true"
          d={displayedPath}
          transform="translate(0 3)"
          fill="#1d2b24"
          fillOpacity={0.045}
          fillRule="evenodd"
        />
      )}
      <path d={displayedPath} fill="#f8faf8" fillRule="evenodd" />
    </>
  );
}
