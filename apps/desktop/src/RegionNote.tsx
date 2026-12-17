import { tr } from './i18n';
import { useCallback, useEffect, useRef, useState } from 'react';
import { drafts } from './drafts';
import { errorMessage } from './bridge';
import type { Mutate, Region } from './types';

/**
 * The region's description, read and edited in place from the thought bubble
 * beside its title. Saves while typing (like cards) and on close.
 */
export function RegionNote({
  region,
  latest,
  mutate,
  fontSize,
  onDirty,
  onClose,
}: {
  /** The reader's chosen note text size for this region. */
  fontSize: number;
  region: Region;
  /** Reads the newest saved region, so a save never reverts panel edits. */
  latest: () => Region | undefined;
  mutate: Mutate;
  onDirty: (id: string, value: boolean) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(region.description),
    [error, setError] = useState(''),
    [saved, setSaved] = useState(true);
  const pending = useRef<string | null>(null),
    timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
    running = useRef<Promise<boolean> | null>(null),
    root = useRef<HTMLDivElement>(null),
    key = `region-note:${region.id}`;
  // The parent passes fresh closures on every render. Reading them through
  // refs keeps `save` stable, so a re-render neither saves early (skipping
  // the typing pause) nor retries a failed save in a loop.
  const latestRef = useRef(latest),
    closeRef = useRef(onClose);
  latestRef.current = latest;
  closeRef.current = onClose;
  const save = useCallback((): Promise<boolean> => {
    clearTimeout(timer.current);
    if (running.current) return running.current;
    running.current = (async () => {
      while (pending.current !== null) {
        const value = pending.current;
        const r = latestRef.current();
        if (!r) return false;
        try {
          await mutate({
            kind: 'style_region',
            id: r.id,
            expected_revision: r.revision,
            name: r.name,
            description: value,
            color: r.color,
            fill_visible: r.fill_visible,
            fill_opacity: r.fill_opacity,
            border_visible: r.border_visible,
            label_visible: r.label_visible,
            label_font_size: r.label_font_size,
          });
          if (pending.current === value) {
            pending.current = null;
            onDirty(key, false);
            setSaved(true);
          }
          setError('');
        } catch (e) {
          setError(errorMessage(e));
          return false;
        }
      }
      return true;
    })().finally(() => {
      running.current = null;
    });
    return running.current;
  }, [key, mutate, onDirty]);
  useEffect(() => {
    drafts.set(key, { flush: save });
    return () => {
      clearTimeout(timer.current);
      drafts.delete(key);
      // Closing by any route (deselect, board switch) still keeps the text.
      // If that last save cannot land (the region was deleted elsewhere),
      // nothing is left to edit: release the unsaved mark so the board does
      // not stay "saving" and block drawing or closing the window.
      if (pending.current !== null)
        void save().then((ok) => {
          if (ok) return;
          pending.current = null;
          onDirty(key, false);
        });
    };
  }, [key, save, onDirty]);
  const close = useCallback(() => {
    void save().then((ok) => ok && closeRef.current());
  }, [save]);
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      const target = e.target as Element;
      if (
        !root.current?.contains(target) &&
        !target.closest?.('.region-note-toggle')
      )
        close();
    };
    window.addEventListener('pointerdown', outside);
    root.current?.querySelector('textarea')?.focus();
    return () => window.removeEventListener('pointerdown', outside);
  }, [close]);
  return (
    <div
      className="region-note"
      ref={root}
      role="dialog"
      aria-label={tr('区域说明')}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
      }}
    >
      <textarea
        aria-label={tr('区域说明内容')}
        placeholder={tr('写下这个区域在想什么、要验证什么……')}
        rows={4}
        style={{ fontSize }}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          pending.current = e.target.value;
          setSaved(false);
          onDirty(key, true);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => void save(), 600);
        }}
      />
      <footer>
        {error ? (
          <span role="alert">{error}</span>
        ) : (
          <span className="muted">{saved ? tr('已保存') : tr('正在保存')}</span>
        )}
        <button onClick={close}>{tr('完成')}</button>
      </footer>
    </div>
  );
}
