import { tr } from './i18n';
import {
  useReactFlow,
  useStore,
  useStoreApi,
  useViewport,
} from '@xyflow/react';
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { MoreMenu } from './MoreMenu';
import type { Point } from './geometry';

// The camera range stays identical across displays. High-density screens
// already supply at least two physical pixels per CSS pixel, so avoid
// multiplying their backing surfaces by another 2.5 in each dimension.
export const MAX_BOARD_ZOOM = 2.5;

export function CanvasViewport({
  regionGroup,
  children,
}: {
  regionGroup: RefObject<SVGGElement | null>;
  children: ReactNode;
}) {
  const store = useStoreApi();
  const layer = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const surface = layer.current!;
    const page = content.current!;
    const paths = regionGroup.current!;
    let annotationTimer: ReturnType<typeof setTimeout> | undefined;
    let annotationZoom = store.getState().transform[2];

    const dense = window.matchMedia('(min-resolution: 2dppx)');
    let density = MAX_BOARD_ZOOM;
    function sizeForDisplay() {
      density = dense.matches ? 1.5 : MAX_BOARD_ZOOM;
      page.style.zoom = String(density);
      position(store.getState().transform);
    }
    function position([x, y, zoom]: [number, number, number]) {
      surface.style.transform = `translate(${x}px, ${y}px) scale(${zoom / density})`;
      paths.setAttribute('transform', `translate(${x},${y}) scale(${zoom})`);
    }
    function sizeAnnotations() {
      annotationZoom = store.getState().transform[2];
      page.style.setProperty(
        '--inverse-board-zoom',
        String(1 / annotationZoom),
      );
    }
    sizeForDisplay();
    dense.addEventListener('change', sizeForDisplay);
    sizeAnnotations();
    const unsubscribe = store.subscribe(({ transform }, previous) => {
      if (transform === previous.transform) return;
      position(transform);
      if (transform[2] === previous.transform[2]) return;
      clearTimeout(annotationTimer);
      // Only screen-sized controls need a final adjustment after a zoom.
      if (transform[2] !== annotationZoom) {
        annotationTimer = setTimeout(sizeAnnotations, 100);
      }
    });
    return () => {
      dense.removeEventListener('change', sizeForDisplay);
      unsubscribe();
      clearTimeout(annotationTimer);
    };
  }, [store, regionGroup]);
  return (
    <div ref={layer} className="canvas-world">
      <div ref={content} className="canvas-world-content">
        {children}
      </div>
    </div>
  );
}

export function ZoomPresets() {
  const flow = useReactFlow();
  const store = useStoreApi();
  const percent = useStore((s) => Math.round(s.transform[2] * 100));
  function applyZoom(zoom: number) {
    // Prefer the card being read. After panning away from it, use the
    // window center like the +/- buttons instead of jumping back.
    const {
      nodes,
      width,
      height,
      transform: [x, y, scale],
    } = store.getState();
    const card = nodes.find((n) => n.selected);
    if (card) {
      const cx =
        card.position.x + (card.measured?.width ?? card.initialWidth ?? 0) / 2;
      const cy =
        card.position.y +
        (card.measured?.height ?? card.initialHeight ?? 0) / 2;
      const left = x + cx * scale,
        top = y + cy * scale;
      if (left >= 0 && left <= width && top >= 0 && top <= height) {
        void flow.setCenter(cx, cy, { zoom });
        return;
      }
    }
    void flow.zoomTo(zoom);
  }
  return (
    <MoreMenu
      className="zoom-presets"
      label={tr('缩放比例')}
      items={[0.5, 1, 1.16, 2].map((zoom) => ({
        label: `${Math.round(zoom * 100)}%`,
        onSelect: () => applyZoom(zoom),
      }))}
    >
      {percent}%
    </MoreMenu>
  );
}

export function BrushCursor({
  point,
  radius,
  square,
}: {
  point: Point;
  radius: number;
  square: boolean;
}) {
  const { x, y, zoom } = useViewport();
  return (
    <div
      className={`brush-cursor ${square ? 'square' : ''}`}
      style={{
        left: x + point.x * zoom,
        top: y + point.y * zoom,
        width: radius * 2 * zoom,
        height: radius * 2 * zoom,
      }}
    />
  );
}
