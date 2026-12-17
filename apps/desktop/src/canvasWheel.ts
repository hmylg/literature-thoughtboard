// React Flow multiplies Ctrl+wheel zoom (which is also how touchpads report a
// pinch) by 10, but only on macOS. On Windows the same gesture zooms about
// ten times slower. This scales those events before React Flow reads them,
// so the board responds alike on both systems. Mac is left untouched.

/** Pinch reaches Mac speed; a mouse notch (|deltaY| ≥ 50, whole number)
 *  gets a smaller boost so one notch is a step, not a jump. */
export const PINCH_BOOST = 10;
export const MOUSE_BOOST = 4;

export function zoomBoost(e: Pick<WheelEvent, 'deltaY' | 'deltaMode'>) {
  const notch =
    e.deltaMode !== 0 ||
    (Number.isInteger(e.deltaY) && Math.abs(e.deltaY) >= 50);
  return notch ? MOUSE_BOOST : PINCH_BOOST;
}

const isMac = () =>
  /Mac|iPhone|iPad/.test(
    (navigator as Navigator & { userAgentData?: { platform?: string } })
      .userAgentData?.platform ||
      navigator.platform ||
      navigator.userAgent,
  );

export function installCanvasWheel(target: Window = window) {
  if (isMac()) return () => {};
  const wheel = (e: WheelEvent) => {
    // Our own re-sent event is untrusted; let it through to React Flow.
    if (!e.ctrlKey || !e.isTrusted) return;
    const el = e.target as Element | null;
    if (!el?.closest?.('.react-flow') || el.closest('.nowheel')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const boost = zoomBoost(e);
    el.dispatchEvent(
      new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        composed: true,
        clientX: e.clientX,
        clientY: e.clientY,
        screenX: e.screenX,
        screenY: e.screenY,
        ctrlKey: true,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
        deltaMode: e.deltaMode,
        deltaX: e.deltaX,
        deltaY: e.deltaY * boost,
        deltaZ: e.deltaZ,
      }),
    );
  };
  target.addEventListener('wheel', wheel, { capture: true, passive: false });
  return () => target.removeEventListener('wheel', wheel, { capture: true });
}
