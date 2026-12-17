import { describe, expect, it } from 'vitest';
import { displaySides } from './edgeSides';

const card = (x: number, y: number) => ({ x, y, width: 300, height: 250 });

describe('displaySides', () => {
  it('keeps stored sides that face the other card', () => {
    expect(displaySides(card(0, 0), card(340, 0), 'right', 'left')).toEqual({
      sourceSide: 'right',
      targetSide: 'left',
    });
  });
  it('turns a right→left link to a card directly below into bottom→top', () => {
    expect(displaySides(card(0, 0), card(0, 300), 'right', 'left')).toEqual({
      sourceSide: 'bottom',
      targetSide: 'top',
    });
  });
  it('replaces only the side that points away', () => {
    // Diagonal neighbours: both stored sides still face each other.
    expect(displaySides(card(0, 0), card(400, 600), 'right', 'left')).toEqual({
      sourceSide: 'right',
      targetSide: 'left',
    });
    expect(displaySides(card(0, 0), card(400, 0), 'left', 'left')).toEqual({
      sourceSide: 'right',
      targetSide: 'left',
    });
  });
  it('leaves overlapping cards and missing geometry alone', () => {
    expect(displaySides(card(0, 0), card(100, 100), 'top', 'top')).toEqual({
      sourceSide: 'top',
      targetSide: 'top',
    });
    expect(displaySides(undefined, card(0, 0), 'right', 'left')).toEqual({
      sourceSide: 'right',
      targetSide: 'left',
    });
  });
});
