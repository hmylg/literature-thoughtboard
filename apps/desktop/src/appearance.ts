import { isTauri } from '@tauri-apps/api/core';

export const scales = [90, 100, 110, 125, 150] as const;
export const weights = {
  standard: '标准',
  medium: '适中',
  bold: '加粗',
} as const;
export type Appearance = { scale: number; weight: keyof typeof weights };
export const standard: Appearance = { scale: 100, weight: 'standard' };
const key = 'thoughtboard.appearance.v1';
export function readAppearance(): Appearance {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    return {
      scale: scales.some((v) => v === saved.scale)
        ? saved.scale
        : standard.scale,
      weight: Object.hasOwn(weights, saved.weight)
        ? saved.weight
        : standard.weight,
    };
  } catch {
    return standard;
  }
}
export async function applyAppearance(value: Appearance) {
  const root = document.documentElement;
  if (isTauri()) {
    const { getCurrentWebview } = await import('@tauri-apps/api/webview');
    await getCurrentWebview().setZoom(value.scale / 100);
  } else if (import.meta.env.DEV && import.meta.env.VITE_TEST_BRIDGE === '1') {
    // The acceptance browser has no native window zoom service.
    root.style.zoom = value.scale === 100 ? '' : String(value.scale / 100);
    root.style.setProperty('--browser-scale', String(value.scale / 100));
  }
  root.dataset.weight = value.weight;
  root.dataset.uiScale = String(value.scale);
}
export function saveAppearance(value: Appearance) {
  localStorage.setItem(key, JSON.stringify(value));
}
