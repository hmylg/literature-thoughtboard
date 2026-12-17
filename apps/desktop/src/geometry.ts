// Only path geometry is needed. Leave the PaperScript compiler out of the app.
import paperCore from 'paper/dist/paper-core';
import type { ToolMode } from './types';
export type Point = { x: number; y: number };
const scope = new paperCore.PaperScope();
scope.setup(new scope.Size(1, 1));
export function screenToWorld(
  point: Point,
  origin: Point,
  viewport: { x: number; y: number; zoom: number },
): Point {
  return {
    x: (point.x - origin.x - viewport.x) / viewport.zoom,
    y: (point.y - origin.y - viewport.y) / viewport.zoom,
  };
}
function read(path: string) {
  return new scope.CompoundPath({
    pathData: path,
    insert: false,
    fillRule: 'evenodd',
  });
}
export function bounds(path: string) {
  const shape = read(path);
  const value = {
    x: shape.bounds.x,
    y: shape.bounds.y,
    width: shape.bounds.width,
    height: shape.bounds.height,
  };
  shape.remove();
  return value;
}
export function contains(path: string, point: Point) {
  const shape = read(path);
  const result = shape.contains(new scope.Point(point.x, point.y));
  shape.remove();
  return result;
}
// An axis-aligned square moved along a segment covers the convex hull of its
// start and end corners.
function squareSweep(a: Point, b: Point, r: number): paper.PathItem {
  const pts = [a, b]
    .flatMap((p) => [
      [p.x - r, p.y - r],
      [p.x + r, p.y - r],
      [p.x + r, p.y + r],
      [p.x - r, p.y + r],
    ])
    .sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const cross = (o: number[], p: number[], q: number[]) =>
    (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const half = (list: number[][]) => {
    const out: number[][] = [];
    for (const p of list) {
      while (
        out.length >= 2 &&
        cross(out[out.length - 2], out[out.length - 1], p) <= 0
      )
        out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  const hull = [...half(pts), ...half([...pts].reverse())];
  return new scope.Path({ segments: hull, closed: true, insert: false });
}
// A disc moved along a segment covers two end discs joined by a band.
function roundSweep(a: Point, b: Point, r: number): paper.PathItem {
  const head = new scope.Path.Circle({
    center: [a.x, a.y],
    radius: r,
    insert: false,
  });
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (length < 0.01) return head;
  const nx = (-(b.y - a.y) / length) * r,
    ny = ((b.x - a.x) / length) * r;
  const tail = new scope.Path.Circle({
    center: [b.x, b.y],
    radius: r,
    insert: false,
  });
  const band = new scope.Path({
    segments: [
      [a.x + nx, a.y + ny],
      [b.x + nx, b.y + ny],
      [b.x - nx, b.y - ny],
      [a.x - nx, a.y - ny],
    ],
    closed: true,
    insert: false,
  });
  const ends = head.unite(tail, { insert: false });
  const result = ends.unite(band, { insert: false });
  [head, tail, band, ends].forEach((item) => item.remove());
  return result;
}
export function paint(
  path: string,
  mode: Exclude<ToolMode, 'select'>,
  start: Point,
  end = start,
  radius = 26,
) {
  const base = read(path);
  let stamp: paper.PathItem;
  if (mode === 'rectangle' || mode === 'ellipse') {
    const rect = new scope.Rectangle(
      new scope.Point(Math.min(start.x, end.x), Math.min(start.y, end.y)),
      new scope.Size(
        Math.max(1, Math.abs(end.x - start.x)),
        Math.max(1, Math.abs(end.y - start.y)),
      ),
    );
    stamp =
      mode === 'rectangle'
        ? new scope.Path.Rectangle({
            rectangle: rect,
            radius: Math.min(4, rect.width / 2, rect.height / 2),
            insert: false,
          })
        : new scope.Path.Ellipse({ rectangle: rect, insert: false });
  } else {
    // Use the exact area the brush sweeps between two pointer samples. Stamping
    // dots along the segment left stair steps (square) or scallops (round).
    stamp =
      mode === 'square'
        ? squareSweep(start, end, radius)
        : roundSweep(start, end, radius);
  }
  const result =
    mode === 'erase'
      ? base.subtract(stamp, { insert: false })
      : base.unite(stamp, { insert: false });
  const data = result.pathData;
  base.remove();
  stamp.remove();
  result.remove();
  return data;
}
export function translate(path: string, dx: number, dy: number) {
  const shape = read(path);
  shape.translate(new scope.Point(dx, dy));
  const result = shape.pathData;
  shape.remove();
  return result;
}

const labelCache = new Map<
  string,
  { x: number; y: number; width: number; height: number; fontSize: number }
>();
// A rectangle is inside iff its corners are inside and no contour crosses or
// lies wholly within it. Checking the latter also excludes holes beneath text.
export function regionLabel(path: string, name: string, fontSize: number) {
  const key = `${fontSize}:${name}:${path}`;
  const cached = labelCache.get(key);
  if (cached) return cached;
  const shape = read(path),
    b = shape.bounds;
  const contours = shape.children as paper.Path[];
  const fits = (x: number, y: number, w: number, h: number) => {
    if (
      ![
        [x, y],
        [x + w, y],
        [x, y + h],
        [x + w, y + h],
      ].every(([x, y]) => shape.contains(new scope.Point(x, y)))
    )
      return false;
    const rectangle = new scope.Path.Rectangle({
      point: [x, y],
      size: [w, h],
      insert: false,
    });
    const ok =
      shape.getIntersections(rectangle).length === 0 &&
      !contours.some(
        (c) => c.firstSegment && rectangle.contains(c.firstSegment.point),
      );
    rectangle.remove();
    return ok;
  };
  // Prefer the upper inside edge. Cache world geometry so pan/zoom costs nothing.
  const measured =
    [...name].reduce((w, c) => w + (c.codePointAt(0)! <= 255 ? 0.65 : 1), 0) *
      fontSize +
    12;
  let result:
    | { x: number; y: number; width: number; height: number; fontSize: number }
    | undefined;
  for (const factor of [1, 0.75, 0.5, 0.25, 0.1, 0.02]) {
    const h = Math.min(fontSize * 1.5 + 6, b.height * 0.8) * factor;
    const w = Math.min(measured, 280, b.width * 0.9) * factor;
    if (w <= 0 || h <= 0) break;
    const gap = Math.min(8, w * 0.1, h * 0.1),
      sx = Math.max(2, (b.width - w - 2 * gap) / 28),
      sy = Math.max(2, (b.height - h - 2 * gap) / 28);
    for (let y = b.y + gap; y <= b.bottom - h - gap + 0.01 && !result; y += sy)
      for (let x = b.x + gap; x <= b.right - w - gap + 0.01; x += sx)
        if (fits(x, y, w, h)) {
          result = {
            x,
            y,
            width: w,
            height: h,
            fontSize: Math.min(fontSize, h / 1.5),
          };
          break;
        }
    if (result) break;
  }
  // Degenerate empty geometry has no visible title; caller filters empty paths.
  result ??= { x: b.center.x, y: b.center.y, width: 0, height: 0, fontSize };
  shape.remove();
  if (labelCache.size > 128) labelCache.clear();
  labelCache.set(key, result);
  return result;
}

export function resizePath(path: string, box: ReturnType<typeof bounds>) {
  const shape = read(path),
    b = shape.bounds;
  shape.transform(
    new scope.Matrix(
      box.width / b.width,
      0,
      0,
      box.height / b.height,
      box.x - (b.x * box.width) / b.width,
      box.y - (b.y * box.height) / b.height,
    ),
  );
  const result = shape.pathData;
  shape.remove();
  return result;
}
