// One thin-line icon set (24px grid, 1.7 stroke, round caps) so every
// control speaks the same visual language as the home/search icons.
// Icons are decorative: the surrounding button carries the aria-label.
const paths = {
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  close: <path d="m6.5 6.5 11 11m0-11-11 11" />,
  more: (
    <>
      <circle cx="5.5" cy="12" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="18.5" cy="12" r="1.1" fill="currentColor" stroke="none" />
    </>
  ),
  undo: <path d="M9 7 4.5 11.5 9 16M5 11.5h9.5a5 5 0 0 1 0 10H12" />,
  redo: <path d="m15 7 4.5 4.5L15 16m4-4.5H9.5a5 5 0 0 0 0 10H12" />,
  chevronLeft: <path d="m14.5 6-6 6 6 6" />,
  chevronRight: <path d="m9.5 6 6 6-6 6" />,
  columns: (
    <>
      <rect x="4" y="5" width="16" height="14" rx="2" />
      <path d="M12 5v14" />
    </>
  ),
  // Thought bubble (comic style): a cloud with two trailing dots.
  note: (
    <>
      <path d="M7 14.5a3.2 3.2 0 0 1-.4-6.3 4 4 0 0 1 6.6-3.4 3.8 3.8 0 0 1 6.1 2.6 3.3 3.3 0 0 1-.8 6.5 3.4 3.4 0 0 1-4.7.9 3.6 3.6 0 0 1-6.8-.3z" />
      <circle cx="6.2" cy="18.3" r="1.5" />
      <circle cx="3.7" cy="21.2" r="0.95" />
    </>
  ),
  grip: (
    <>
      {[8, 16].map((x) =>
        [6, 12, 18].map((y) => (
          <circle
            key={`${x}-${y}`}
            cx={x}
            cy={y}
            r="1.3"
            fill="currentColor"
            stroke="none"
          />
        )),
      )}
    </>
  ),
} as const;

export type IconName = keyof typeof paths;

export function Icon({
  name,
  size = 16,
  className,
}: {
  name: IconName;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      className={className ? `icon ${className}` : 'icon'}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {paths[name]}
    </svg>
  );
}
