import { tr, locale } from './i18n';
import { useLayoutEffect, useCallback, useRef, type RefObject } from 'react';
import {
  getViewportForBounds,
  useReactFlow,
  useStoreApi,
  type Rect,
  type Viewport,
} from '@xyflow/react';
import { bounds } from './geometry';
import type { Board, Snapshot, Workspace } from './types';
type Data = Snapshot['data'];
type Place = { cx: number; cy: number; zoom: number; card?: string };
export type Anchor = { board_id: string; card_id: string | null };

// The origin can be thousands of units away from the actual board. It
// shouldn't enlarge a thumbnail or pull a first visit into empty space.
export function contentBounds(boxes: Rect[]): Rect {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const box of boxes) {
    left = Math.min(left, box.x);
    top = Math.min(top, box.y);
    right = Math.max(right, box.x + box.width);
    bottom = Math.max(bottom, box.y + box.height);
  }
  return boxes.length
    ? { x: left, y: top, width: right - left, height: bottom - top }
    : { x: 0, y: 0, width: 480, height: 300 };
}

export function readingViewport(
  boxes: Rect[],
  width: number,
  height: number,
  saved?: Place,
): Viewport {
  const view = saved
    ? {
        x: width / 2 - saved.cx * saved.zoom,
        y: height / 2 - saved.cy * saved.zoom,
        zoom: saved.zoom,
      }
    : { x: 0, y: 0, zoom: 1 };
  if (!width || !height || !boxes.length) return view;
  const visible = ({ x, y, zoom }: Viewport) =>
    boxes.some(
      (b) =>
        x + b.x * zoom < width - 16 &&
        x + (b.x + b.width) * zoom > 16 &&
        y + b.y * zoom < height - 16 &&
        y + (b.y + b.height) * zoom > 16,
    );
  if (visible(view)) return view;
  const fit = (box: Rect) =>
    getViewportForBounds(box, width, height, 0.25, view.zoom, 0.12);
  const overview = fit(contentBounds(boxes));
  if (visible(overview)) return overview;
  // At minimum zoom two distant groups can still leave an empty midpoint.
  const distance = (b: Rect) =>
    Math.hypot(
      b.x + b.width / 2 - (saved?.cx ?? 0),
      b.y + b.height / 2 - (saved?.cy ?? 0),
    );
  return fit(boxes.reduce((a, b) => (distance(a) <= distance(b) ? a : b)));
}

export function workspaceLabel(
  items: { name: string; id?: string; workspace_id?: string }[],
  w: { name: string; id?: string; workspace_id?: string },
) {
  const id = w.id ?? w.workspace_id ?? '';
  if (
    !items.some(
      (other) =>
        other.name === w.name && (other.id ?? other.workspace_id) !== id,
    )
  )
    return w.name;
  // Imported data can have common prefixes. Use a suffix long enough to disambiguate.
  let n = 6;
  while (
    n < id.length &&
    items.some((other) => {
      const key = other.id ?? other.workspace_id ?? '';
      return (
        key !== id && other.name === w.name && key.slice(-n) === id.slice(-n)
      );
    })
  )
    n += 2;
  return w.name + ' · ' + id.slice(-n);
}
export function restoredAt(w: Workspace) {
  return w.restored_at
    ? tr('恢复于 ') +
        new Date(w.restored_at.replace(' ', 'T') + 'Z').toLocaleString(
          locale(),
          {
            year: 'numeric',
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          },
        )
    : '';
}
function key(data: Data, type: string, id: string) {
  return `thoughtboard.read.v1.${data.library_id}.${type}.${id}`;
}
function read(k: string) {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function write(k: string, v: string) {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* Device-only view state is optional. */
  }
}
function place(data: Data, id: string): Place | undefined {
  try {
    const p = JSON.parse(read(key(data, 'pos', id)) ?? 'null') as Place | null;
    if (
      p &&
      [p.cx, p.cy, p.zoom].every(Number.isFinite) &&
      p.zoom >= 0.25 &&
      p.zoom <= 2.5
    )
      return p;
  } catch {
    /* ignore malformed view preferences */
  }
}
export function recentBoard(data: Data, workspace: string) {
  const id = read(key(data, 'last', workspace));
  const boards = data.boards.filter((b) => b.workspace_id === workspace);
  return (
    boards.find((b) => b.id === id) ??
    boards.find((b) => b.id === data.preferences.value.active_board) ??
    boards[0]
  );
}
export function anchorFor(
  data: Data,
  workspace: string | undefined,
  active?: string,
): Anchor | null {
  const board = workspace
    ? recentBoard(data, workspace)
    : (data.boards.find((b) => b.id === active) ?? data.boards[0]);
  if (!board) return null;
  const p = place(data, board.id);
  const cards = data.cards.filter((c) => c.board_id === board.id);
  const distance = (c: (typeof cards)[number]) =>
    Math.hypot(
      c.x + c.width / 2 - (p?.cx ?? 0),
      c.y + c.height / 2 - (p?.cy ?? 0),
    );
  const card =
    cards.find((c) => c.id === p?.card) ??
    cards.reduce<(typeof cards)[number] | undefined>(
      (best, c) => (!best || distance(c) < distance(best) ? c : best),
      undefined,
    );
  return { board_id: board.id, card_id: card?.id ?? null };
}
// A restored project can open from the empty library before React Flow has
// mounted. Seed a device-local center so the first onInit cannot erase it.
export function seedReadingPlace(data: Data, card: Data['cards'][number]) {
  write(
    key(data, 'pos', card.board_id),
    JSON.stringify({
      cx: card.x + card.width / 2,
      cy: card.y + card.height / 2,
      zoom: 1,
      card: card.id,
    }),
  );
}
export function useReadingPlace(
  board: Board | undefined,
  current: RefObject<Snapshot | null>,
  canvas: RefObject<HTMLDivElement | null>,
  startWithOverview = false,
) {
  const store = useStoreApi(),
    flow = useReactFlow();
  const id = board?.id,
    workspace = board?.workspace_id;
  const saveRef = useRef<() => void>(() => {});
  const flush = useCallback(() => saveRef.current(), []);
  const showBoard = useCallback(
    (overview: boolean) => {
      const data = current.current?.data,
        box = canvas.current;
      if (!id || !data || !box) return;
      // On a switch React Flow can still be measuring the previous board.
      // Use the destination's world coordinates from the committed snapshot.
      const cards = data.cards.filter((c) => c.board_id === id);
      const saved = place(data, id);
      const fit = overview || (startWithOverview && !saved);
      const regions =
        fit || !cards.length
          ? data.regions
              .filter(
                (r) =>
                  r.board_id === id &&
                  r.path &&
                  (r.label_visible || r.border_visible || r.fill_visible),
              )
              .map((r) => bounds(r.path))
          : [];
      const all = [...cards, ...regions];
      void flow.setViewport(
        fit
          ? getViewportForBounds(
              contentBounds(all),
              box.clientWidth,
              box.clientHeight,
              0.25,
              1,
              0.055,
            )
          : readingViewport(all, box.clientWidth, box.clientHeight, saved),
      );
    },
    [canvas, current, flow, id, startWithOverview],
  );
  // React Flow defers onInit. A callback queued for the previous board
  // must not replace the current view and save it under the new board ID.
  const activeView = useRef<string | undefined>(undefined);
  const restore = useCallback(() => {
    if (activeView.current === id) showBoard(false);
  }, [id, showBoard]);
  useLayoutEffect(() => {
    const data = current.current?.data,
      box = canvas.current;
    if (!id || !workspace || !data || !box) return;
    activeView.current = id;
    write(key(data, 'last', workspace), id);
    let card = place(data, id)?.card;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const save = () => {
      clearTimeout(timer);
      const [x, y, zoom] = store.getState().transform;
      if (!box.clientWidth || !box.clientHeight) return;
      write(
        key(data, 'pos', id),
        JSON.stringify({
          cx: (box.clientWidth / 2 - x) / zoom,
          cy: (box.clientHeight / 2 - y) / zoom,
          zoom,
          card,
        }),
      );
    };
    restore();
    const sub = store.subscribe((s, prev) => {
      if (s.transform === prev.transform) return;
      card = undefined;
      clearTimeout(timer);
      timer = setTimeout(save, 220);
    });
    const mark = (ev: Event) => {
      const node = (ev.target as Element)?.closest?.<HTMLElement>(
        '[data-card-id]',
      );
      if (node) {
        card = node.dataset.cardId;
        save();
      }
    };
    saveRef.current = save;
    box.addEventListener('pointerdown', mark, true);
    box.addEventListener('focusin', mark, true);
    window.addEventListener('pagehide', save);
    return () => {
      activeView.current = undefined;
      sub();
      clearTimeout(timer);
      saveRef.current = () => {};
      box.removeEventListener('pointerdown', mark, true);
      box.removeEventListener('focusin', mark, true);
      window.removeEventListener('pagehide', save);
    };
  }, [id, workspace, current, canvas, store, restore]);
  return { flush, restore, fit: () => showBoard(true) };
}
