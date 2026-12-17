import { createContext } from 'react';
// HTML reading/editing surfaces render outside Flow's transformed compositor
// layer. SVG geometry and node interaction handles remain in world space.
export const CanvasOverlay = createContext<HTMLElement | null>(null);
