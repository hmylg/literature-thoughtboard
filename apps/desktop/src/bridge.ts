import { coreMessage } from './coreMessages';
import { tr, systemLabel } from './i18n';
import { invoke, isTauri } from '@tauri-apps/api/core';
const testBridge =
  import.meta.env.DEV && import.meta.env.VITE_TEST_BRIDGE === '1';
export function isDesktop() {
  return isTauri() || testBridge;
}
export function openStorageFolder(
  kind: 'archives' | 'library',
  onError: (message: string) => void,
) {
  void call<void>('open_storage_folder', { library: kind === 'library' }).catch(
    (e) => onError(errorMessage(e)),
  );
}
export async function call<T>(
  command: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  if (isTauri()) return invoke<T>(command, args);
  // Browser acceptance tests invoke the actual Rust CLI against an isolated SQLite directory.
  // There is no production web storage fallback.
  if (testBridge) {
    const response = await fetch('/__test_bridge', {
      method: 'POST',
      body: JSON.stringify({ command, args }),
    });
    const result = await response.json();
    if (!response.ok) throw result;
    return result as T;
  }
  throw new Error(tr('请启动桌面应用，浏览器预览不能访问本地资料库。'));
}
// The core prefixes messages with machine codes for agents ("VALIDATION_ERROR:
// …", "database: …"). Localize only the human-facing part.
const plain: Record<string, string> = {
  NOT_FOUND: '找不到这条内容，可能已被删除。',
  BUSY_RETRY: '资料库正忙，请稍后再试。',
  STORAGE_ERROR: '读写本地资料库时出错，请稍后重试。',
};
function localize(code: string | undefined, message: string) {
  const text = message
    .replace(/^batch step \d+ \([^)]*\): /, '')
    .replace(/^[A-Z][A-Z_]+: /, '')
    .replace(/^(database|filesystem|json): /, '');
  if (/[一-鿿]/.test(text)) return coreMessage(text);
  if (text !== message || (code && plain[code])) {
    if (text) console.warn(message);
    return systemLabel((code && plain[code]) || plain.STORAGE_ERROR);
  }
  return message;
}
export function errorMessage(error: unknown) {
  if (error instanceof Error) return localize(undefined, error.message);
  const value = error as {
    message?: string;
    error?: { code?: string; message?: string };
  };
  if (value?.error?.code === 'CONFLICT')
    return tr('资料已被其他进程修改，当前草稿已保留。请比较后选择如何保存。');
  const message = value?.error?.message ?? value?.message ?? String(error);
  return localize(value?.error?.code, message);
}
