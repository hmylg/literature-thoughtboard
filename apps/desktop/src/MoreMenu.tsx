import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from './Icon';

export type MoreMenuItem =
  | {
      label: string;
      onSelect: () => void;
      danger?: boolean;
      disabled?: boolean;
      // A choice that can be on or off (e.g. a region the card belongs to):
      // shows a colour dot and a tick when on.
      checked?: boolean;
      swatch?: string;
    }
  | { heading: string }
  | 'separator';

// A quiet "···" button that opens a short list of secondary actions, so the
// frequently used controls can stay visible without crowding the bar.
export function MoreMenu({
  label,
  items,
  className = '',
  children = <Icon name="more" />,
}: {
  label: string;
  items: MoreMenuItem[];
  className?: string;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false),
    root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', key, true);
    root.current
      ?.querySelector<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)')
      ?.focus();
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', key, true);
    };
  }, [open]);
  return (
    <div className={`more-menu ${className}`} ref={root}>
      <button
        className="more-menu-trigger"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {children}
      </button>
      {open && (
        <div
          className="more-menu-list"
          role="menu"
          aria-label={label}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
            e.preventDefault();
            const all = [
              ...(root.current?.querySelectorAll<HTMLButtonElement>(
                '[role^="menuitem"]:not(:disabled)',
              ) ?? []),
            ];
            const i = all.indexOf(document.activeElement as HTMLButtonElement);
            all[
              (i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length
            ]?.focus();
          }}
        >
          {items.map((item, i) =>
            item === 'separator' ? (
              <hr key={i} />
            ) : 'heading' in item ? (
              <div key={i} className="more-menu-heading">
                {item.heading}
              </div>
            ) : (
              <button
                key={`${i}-${item.label}`}
                role={
                  item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'
                }
                aria-checked={item.checked}
                className={`${item.danger ? 'danger' : ''} ${item.checked === undefined ? '' : 'is-choice'}`}
                disabled={item.disabled}
                onClick={() => {
                  setOpen(false);
                  item.onSelect();
                }}
              >
                {item.swatch && (
                  <i
                    className="menu-swatch"
                    style={{ background: item.swatch }}
                  />
                )}
                {item.checked === undefined ? (
                  item.label
                ) : (
                  <span>{item.label}</span>
                )}
                {item.checked && <Icon name="check" size={14} />}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}
