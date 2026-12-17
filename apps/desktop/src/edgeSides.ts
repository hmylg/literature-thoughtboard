// Display-only choice of which card sides a relation line attaches to.
// The stored source_side / target_side are kept whenever they face the other
// card; a side that points away (e.g. "right" when the other card sits
// directly below) would draw a loop, so the line uses the facing side instead.
// Nothing here is written back to the database.
export type Side = 'top' | 'right' | 'bottom' | 'left';
export type Rect = { x: number; y: number; width: number; height: number };

const SLACK = 1;

function faces(side: string, from: Rect, to: Rect) {
  switch (side) {
    case 'right':
      return to.x >= from.x + from.width - SLACK;
    case 'left':
      return to.x + to.width <= from.x + SLACK;
    case 'bottom':
      return to.y >= from.y + from.height - SLACK;
    case 'top':
      return to.y + to.height <= from.y + SLACK;
    default:
      return false;
  }
}

function facingSide(from: Rect, to: Rect): Side | null {
  const gapX = Math.max(
      to.x - (from.x + from.width),
      from.x - (to.x + to.width),
    ),
    gapY = Math.max(to.y - (from.y + from.height), from.y - (to.y + to.height));
  if (gapX < 0 && gapY < 0) return null; // overlapping cards: no better side
  if (gapX >= gapY) return to.x > from.x ? 'right' : 'left';
  return to.y > from.y ? 'bottom' : 'top';
}

export function displaySides(
  source: Rect | undefined,
  target: Rect | undefined,
  sourceSide: string,
  targetSide: string,
): { sourceSide: string; targetSide: string } {
  if (!source || !target) return { sourceSide, targetSide };
  return {
    sourceSide: faces(sourceSide, source, target)
      ? sourceSide
      : (facingSide(source, target) ?? sourceSide),
    targetSide: faces(targetSide, target, source)
      ? targetSide
      : (facingSide(target, source) ?? targetSide),
  };
}
