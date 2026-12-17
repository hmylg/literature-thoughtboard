import { describe, expect, it, vi } from 'vitest';
import { errorMessage } from './bridge';

const failure = (code: string, message: string) => ({
  ok: false,
  error: { code, message },
});

describe('errorMessage shows Chinese text in the desktop UI', () => {
  it('drops the machine code in front of a Chinese core message', () => {
    expect(
      errorMessage(
        failure('VALIDATION_ERROR', 'VALIDATION_ERROR: 卡片位置或尺寸无效'),
      ),
    ).toBe('卡片位置或尺寸无效');
    expect(
      errorMessage(
        failure(
          'VALIDATION_ERROR',
          'batch step 2 (card): VALIDATION_ERROR: 标题不能包含换行',
        ),
      ),
    ).toBe('标题不能包含换行');
  });
  it('replaces English-only internal detail with a Chinese sentence', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(
      errorMessage(failure('STORAGE_ERROR', 'database: disk I/O error')),
    ).toBe('读写本地资料库时出错，请稍后重试。');
    expect(errorMessage(failure('NOT_FOUND', 'NOT_FOUND: 0193-abc'))).toBe(
      '找不到这条内容，可能已被删除。',
    );
    warn.mockRestore();
  });
  it('keeps app-written Chinese errors unchanged', () => {
    expect(errorMessage(new Error('区域已被更新，请重新拖动缩放手柄。'))).toBe(
      '区域已被更新，请重新拖动缩放手柄。',
    );
  });
});
