// @vitest-environment node
import { describe, expect, test, vi } from 'vitest';
import { loadBookConfig } from '@/services/bookService';
import type { Book } from '@/types/book';
import type { SystemSettings } from '@/types/settings';
import type { FileSystem } from '@/types/system';

function makeBook(overrides: Partial<Book> = {}): Book {
  return {
    hash: 'bookhash',
    format: 'EPUB',
    title: 'Sample Book',
    author: 'Author',
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    downloadedAt: 1,
    ...overrides,
  };
}

function makeSettings(): SystemSettings {
  return {
    globalViewSettings: {
      defaultFontSize: 16,
    },
  } as unknown as SystemSettings;
}

function makeFs(readFile: FileSystem['readFile'], exists?: FileSystem['exists']): FileSystem {
  return {
    readFile,
    exists: exists ?? vi.fn().mockResolvedValue(true),
  } as unknown as FileSystem;
}

describe('loadBookConfig strict mode', () => {
  test.each([
    'failed to read file as text: No such file or directory (os error 2)',
    "ENOENT: no such file or directory, open 'bookhash/config.json'",
    'File not found',
    'config.json does not exist',
    'The system cannot find the file specified. (os error 2)',
    'The system cannot find the path specified. (os error 3)',
  ])('returns default config when readFile rejects with native string error: %s', async (errorMessage) => {
    const fs = makeFs(vi.fn().mockRejectedValue(errorMessage));
    const config = await loadBookConfig(fs, makeBook(), makeSettings(), { strict: true });

    expect(config.viewSettings?.defaultFontSize).toBe(16);
    expect(config.audiobook).toBeUndefined();
  });

  test.each([
    ['ENOENT code', Object.assign(new Error('missing'), { code: 'ENOENT' })],
    ['NotFoundError name', Object.assign(new Error('missing'), { name: 'NotFoundError' })],
    ['does not exist message', new Error('config.json does not exist')],
  ])('returns default config when readFile rejects with Error (%s)', async (_label, error) => {
    const fs = makeFs(vi.fn().mockRejectedValue(error));
    const config = await loadBookConfig(fs, makeBook(), makeSettings(), { strict: true });

    expect(config.viewSettings?.defaultFontSize).toBe(16);
  });

  test('rethrows permission error string', async () => {
    const permissionError = 'failed to read file as text: Permission denied (os error 13)';
    const fs = makeFs(vi.fn().mockRejectedValue(permissionError));

    await expect(loadBookConfig(fs, makeBook(), makeSettings(), { strict: true })).rejects.toBe(
      permissionError,
    );
  });

  test('rethrows permission Error object', async () => {
    const permissionError = Object.assign(new Error('EACCES: permission denied'), {
      code: 'EACCES',
    });
    const fs = makeFs(vi.fn().mockRejectedValue(permissionError));

    await expect(loadBookConfig(fs, makeBook(), makeSettings(), { strict: true })).rejects.toBe(
      permissionError,
    );
  });

  test('rethrows invalid JSON in strict mode', async () => {
    const fs = makeFs(vi.fn().mockResolvedValue('{ invalid json'));

    await expect(loadBookConfig(fs, makeBook(), makeSettings(), { strict: true })).rejects.toThrow(
      SyntaxError,
    );
  });
});
