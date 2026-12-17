import { afterEach, expect, test, vi } from 'vitest';
import { english } from './english';
import { counted, setLanguage, tr, locale, systemLabel } from './i18n';
import { coreMessage } from './coreMessages';

function simulateWebview() {
  vi.stubGlobal('window', {});
  vi.stubGlobal('document', { documentElement: {}, title: '' });
  vi.stubGlobal('localStorage', { setItem: vi.fn() });
  setLanguage('en');
}
afterEach(() => {
  setLanguage('zh-CN');
  vi.unstubAllGlobals();
});

test('each message has a translation with the same numbered slots', () => {
  const slots = (text: string) => (text.match(/\{\d+\}/g) ?? []).sort();
  for (const [key, value] of Object.entries(english)) {
    expect(value.trim(), key).not.toBe('');
    expect(slots(value), key).toEqual(slots(key));
    expect(value, key).not.toMatch(/[一-鿿]/);
  }
});

test('a language change only translates labels and substitutes values once', () => {
  simulateWebview();
  expect(document.documentElement.lang).toBe('en');
  expect(document.title).toBe('Literature Thoughtboard');
  expect(localStorage.setItem).toHaveBeenCalledWith(
    'thoughtboard.language.v1',
    'en',
  );
  expect(counted(1, ' 张画板')).toBe('1 board');
  expect(counted(0, ' 张思想卡')).toBe('0 cards');
  expect(counted(1, ' 条内部连线')).toBe('1 internal link');
  expect(counted(2, ' 篇文献')).toBe('2 references');
  expect(tr('已定位“{0}”。', '文献 {0} $&')).toBe('Found “文献 {0} $&”.');
  expect(systemLabel('constructor')).toBe('constructor');
  expect(coreMessage('系统无法打开文件夹，请手动前往 /测试/文献')).toBe(
    'Couldn’t open the folder. Go to /测试/文献 manually.',
  );
  expect(coreMessage('自定义内容')).toBe('自定义内容');
  setLanguage('zh-CN');
  expect(locale()).toBe('zh-CN');
  expect(counted(1, ' 张画板')).toBe('1 张画板');
  expect(tr('已定位“{0}”。', '项目')).toBe('已定位“项目”。');
});
