import { describe, it, expect } from 'vitest';
import { changeCrop } from '../../apps/desktop/src/editor/ImageCropDialog';
describe('visual crop bounds', () => {
  it('clamps every edge without inverting the selection or leaving the source', () => {
    const c = { x: 0.2, y: 0.2, w: 0.6, h: 0.6 };
    for (const handle of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w', 'move'])
      for (const dx of [-2, 0, 2])
        for (const dy of [-2, 0, 2]) {
          const next = changeCrop(c, handle, dx, dy);
          expect(next.x).toBeGreaterThanOrEqual(0);
          expect(next.y).toBeGreaterThanOrEqual(0);
          expect(next.x + next.w).toBeLessThanOrEqual(1.000001);
          expect(next.y + next.h).toBeLessThanOrEqual(1.000001);
          expect(next.w).toBeGreaterThanOrEqual(0.049999);
          expect(next.h).toBeGreaterThanOrEqual(0.049999);
        }
  });
  it('moves the existing crop without resizing it', () => {
    const c = { x: 0.1, y: 0.1, w: 0.5, h: 0.4 };
    expect(changeCrop(c, 'move', 2, -2)).toEqual({
      x: 0.5,
      y: 0,
      w: 0.5,
      h: 0.4,
    });
    expect(c).toEqual({ x: 0.1, y: 0.1, w: 0.5, h: 0.4 });
  });
});
