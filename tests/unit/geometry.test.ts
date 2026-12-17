import { describe, expect, it } from 'vitest';
import {
  paint,
  contains,
  screenToWorld,
  regionLabel,
} from '../../apps/desktop/src/geometry';
describe('world coordinates and boolean geometry', () => {
  for (const zoom of [0.5, 1, 2])
    it(`inverse pointer transform at zoom ${zoom} with pan`, () => {
      const viewport = { x: 163, y: -79, zoom },
        origin = { x: 290, y: 156 };
      expect(
        screenToWorld(
          {
            x: 120 * zoom + viewport.x + origin.x,
            y: 250 * zoom + viewport.y + origin.y,
          },
          origin,
          viewport,
        ),
      ).toEqual({ x: 120, y: 250 });
    });
  it('unites rectangle + ellipse, subtracts a hole, retains an island', () => {
    let path = paint('', 'rectangle', { x: 0, y: 0 }, { x: 200, y: 200 });
    path = paint(path, 'ellipse', { x: 150, y: 50 }, { x: 300, y: 150 });
    path = paint(path, 'erase', { x: 100, y: 100 }, undefined, 25);
    path = paint(path, 'square', { x: 400, y: 400 });
    expect(contains(path, { x: 100, y: 100 })).toBe(false);
    expect(contains(path, { x: 10, y: 10 })).toBe(true);
    expect(contains(path, { x: 280, y: 100 })).toBe(true);
    expect(contains(path, { x: 400, y: 400 })).toBe(true);
    expect(contains(path, { x: 350, y: 350 })).toBe(false);
  });
  it('interpolates fast brush movement without holes', () => {
    const path = paint('', 'round', { x: 0, y: 0 }, { x: 400, y: 0 }, 20);
    for (let x = 0; x <= 400; x += 5)
      expect(contains(path, { x, y: 0 })).toBe(true);
    expect(contains(path, { x: 200, y: 40 })).toBe(false);
  });
  it('keeps the complete label inside concave, curved and holed regions', () => {
    const paths = [
      'M300 50H600V250H300Z',
      'M0 0H300V60H60V300H0Z',
      'M0 0H400V300H0Z M10 10V100H200V10Z',
      paint('', 'ellipse', { x: 0, y: 0 }, { x: 300, y: 150 }),
    ];
    for (const path of paths) {
      const b = regionLabel(path, '区域内部标题', 24);
      expect(b.width).toBeGreaterThan(0);
      for (let x = 0; x <= 10; x++)
        for (let y = 0; y <= 10; y++)
          expect(
            contains(path, {
              x: b.x + (b.width * x) / 10,
              y: b.y + (b.height * y) / 10,
            }),
          ).toBe(true);
      expect(regionLabel(path, '区域内部标题', 24)).toEqual(b);
    }
  });
});
