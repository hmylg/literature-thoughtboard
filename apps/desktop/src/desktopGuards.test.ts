import { describe, expect, it } from 'vitest';
import { isBrowserOnlyShortcut, keepsContextMenu } from './desktopGuards';

const key = (k: string, mods: Partial<Record<string, boolean>> = {}) => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});
// Minimal stand-in for an element: only closest() is consulted.
const el = (editable: boolean) =>
  ({ closest: () => (editable ? {} : null) }) as unknown as EventTarget;

describe('isBrowserOnlyShortcut', () => {
  it('blocks reload and print in every modifier spelling', () => {
    expect(isBrowserOnlyShortcut(key('F5'))).toBe(true);
    expect(isBrowserOnlyShortcut(key('F5', { ctrlKey: true }))).toBe(true);
    expect(isBrowserOnlyShortcut(key('r', { ctrlKey: true }))).toBe(true);
    expect(
      isBrowserOnlyShortcut(key('R', { ctrlKey: true, shiftKey: true })),
    ).toBe(true);
    expect(isBrowserOnlyShortcut(key('p', { metaKey: true }))).toBe(true);
  });
  it('leaves typing and the app’s own shortcuts alone', () => {
    for (const k of ['r', 'p', 'R'])
      expect(isBrowserOnlyShortcut(key(k))).toBe(false);
    for (const k of ['z', 'y', 's', 'f', 'c', 'v'])
      expect(isBrowserOnlyShortcut(key(k, { ctrlKey: true }))).toBe(false);
    expect(
      isBrowserOnlyShortcut(key('r', { ctrlKey: true, altKey: true })),
    ).toBe(false);
  });
});

describe('keepsContextMenu', () => {
  it('keeps cut, copy and paste in text fields and over selected text', () => {
    expect(keepsContextMenu(el(true), '')).toBe(true);
    expect(keepsContextMenu(el(false), '第 17 页')).toBe(true);
  });
  it('drops the browser menu on the canvas and other chrome', () => {
    expect(keepsContextMenu(el(false), '')).toBe(false);
    expect(keepsContextMenu(el(false), '   ')).toBe(false);
    expect(keepsContextMenu(null, '')).toBe(false);
  });
});
