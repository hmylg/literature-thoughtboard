import { useSyncExternalStore } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { english } from './english';

export type Language = 'zh-CN' | 'en';
export type Message = keyof typeof english;
const preference = 'thoughtboard.language.v1';
const listeners = new Set<() => void>();
function initialLanguage(): Language {
  try {
    if (localStorage.getItem(preference) === 'en') return 'en';
  } catch {
    // A restricted WebView may only support changing language for this session.
  }
  return 'zh-CN';
}
let language = initialLanguage();

export function locale() {
  return language;
}
function subscribe(refresh: () => void) {
  listeners.add(refresh);
  return () => listeners.delete(refresh);
}
export function useLanguage() {
  return useSyncExternalStore(subscribe, locale);
}

// Only application-owned messages are looked up. Substitutions, including titles,
// file paths and citations, are inserted once and are never themselves translated.
export function tr(key: Message, ...values: unknown[]): string {
  const template = language === 'en' ? english[key] : key;
  if (!values.length) return template;
  return template.replace(/\{(\d+)\}/g, (_, i: string) =>
    String(values[Number(i)] ?? ''),
  );
}

export function syncLanguage() {
  document.documentElement.lang = language;
  document.title = tr('文献思想工作板');
  if (isTauri()) {
    void invoke('set_ui_language', { english: language === 'en' }).catch(
      (error) => console.warn('Could not update the native menu', error),
    );
  }
}
export function setLanguage(next: Language) {
  if (next === language) return;
  language = next;
  try {
    localStorage.setItem(preference, language);
  } catch (error) {
    console.warn('Could not save language preference', error);
  }
  syncLanguage();
  listeners.forEach((refresh) => refresh());
}
export function alternateLanguage() {
  return language === 'en' ? '简体中文' : 'English';
}
export function switchLanguage() {
  setLanguage(language === 'en' ? 'zh-CN' : 'en');
}
export function separator() {
  return language === 'en' ? ', ' : '、';
}

// For fixed labels returned by the local core and lists of known UI choices.
// User-authored text must never pass through this function.
export function systemLabel(key: string) {
  return Object.hasOwn(english, key) ? tr(key as Message) : key;
}
export function counted(count: number, unit: Message) {
  const word = tr(unit);
  if (language === 'en' && count === 1) return count + word.replace(/s$/, '');
  return count + word;
}
