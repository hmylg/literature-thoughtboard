// The desktop window is a web view. On Windows, WebView2 keeps its browser
// shortcuts and right-click menu (refresh, save as, print) even in release
// builds, and Tauri offers no switch for them. A reload here throws away
// whatever is still waiting in the save debounce, so the page turns those
// browser-only actions off. Editing shortcuts and the text menu stay.

type KeyLike = Pick<
  KeyboardEvent,
  'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'
>;

/** Browser shortcuts that reload or print the whole app window. */
export function isBrowserOnlyShortcut(e: KeyLike) {
  const key = e.key.toLowerCase();
  if (key === 'f5' || key === 'browserrefresh') return true;
  const command = e.ctrlKey || e.metaKey;
  return command && !e.altKey && (key === 'r' || key === 'p');
}

/**
 * Keep the system menu where it offers cut, copy and paste: in text fields,
 * rich-text editors and over selected text. Elsewhere it only offers
 * browser actions that do not belong in the app.
 */
export function keepsContextMenu(
  target: EventTarget | null,
  selectedText: string,
) {
  if (selectedText.trim()) return true;
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  return !!el.closest(
    'input, textarea, select, [contenteditable=""], [contenteditable="true"]',
  );
}

export function installDesktopGuards(target: Window = window) {
  const key = (e: KeyboardEvent) => {
    if (isBrowserOnlyShortcut(e)) e.preventDefault();
  };
  const menu = (e: MouseEvent) => {
    if (e.defaultPrevented) return;
    if (!keepsContextMenu(e.target, target.getSelection()?.toString() ?? ''))
      e.preventDefault();
  };
  target.addEventListener('keydown', key, true);
  target.addEventListener('contextmenu', menu);
  return () => {
    target.removeEventListener('keydown', key, true);
    target.removeEventListener('contextmenu', menu);
  };
}
