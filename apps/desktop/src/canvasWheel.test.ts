import { describe, expect, it } from 'vitest';
import { MOUSE_BOOST, PINCH_BOOST, zoomBoost } from './canvasWheel';

describe('zoomBoost', () => {
  it('gives touchpad pinch the Mac speed', () => {
    for (const deltaY of [0.5, -1.25, 3, -8, 24.6])
      expect(zoomBoost({ deltaY, deltaMode: 0 })).toBe(PINCH_BOOST);
  });
  it('gives a mouse notch a smaller step', () => {
    for (const deltaY of [100, -100, 120, -240])
      expect(zoomBoost({ deltaY, deltaMode: 0 })).toBe(MOUSE_BOOST);
    expect(zoomBoost({ deltaY: 3, deltaMode: 1 })).toBe(MOUSE_BOOST);
  });
});
