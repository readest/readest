import { expect, it, vi } from 'vitest';
import { generateCoverImageUrl } from '@/services/bookService';
import { loadLibraryBooks } from '@/services/libraryService';
import { LOCAL_BOOKS_SUBDIR } from '@/services/constants';
import {
  getBookCoverUrl,
  invalidateWebBookCoverPath,
  resolveBookCoverUrl,
  webBookCoverSource,
} from '@/services/webBookCovers';
import type { Book } from '@/types/book';
import type { FileSystem } from '@/types/system';

it('loads the web library without opening book covers', async () => {
  const book = { hash: 'book', updatedAt: 1 } as Book;
  const fs = {
    exists: vi.fn().mockResolvedValue(true),
    readFile: vi.fn().mockResolvedValue(JSON.stringify([book])),
    getBlobURL: vi.fn().mockResolvedValue('blob:cover'),
  } satisfies Partial<FileSystem>;
  const ctx = {
    fs: fs as unknown as FileSystem,
    appPlatform: 'web' as const,
    localBooksDir: 'Books',
  };

  const books = await loadLibraryBooks(ctx.fs, (item) => generateCoverImageUrl(ctx, item));

  expect(books.map(({ hash }) => hash)).toEqual([book.hash]);
  expect(fs.getBlobURL).not.toHaveBeenCalled();
});

const readCover = vi.hoisted(() => vi.fn<(hash: string) => Promise<string>>());
const readCovers = vi.hoisted(() =>
  vi.fn((hashes: string[]) => Promise.all(hashes.map((hash) => readCover(hash)))),
);
vi.mock('@/services/webAppService', () => ({ readWebBookCovers: readCovers }));

it('reads the covers asked for together in one batch', async () => {
  readCover.mockImplementation(async (hash) => `blob:${hash}`);
  readCovers.mockClear();
  try {
    const urls = await Promise.all(
      ['first', 'second'].map((hash) => resolveBookCoverUrl(webBookCoverSource(hash))),
    );
    expect(urls).toEqual(['blob:first', 'blob:second']);
    expect(readCovers).toHaveBeenCalledExactlyOnceWith(['first', 'second']);
  } finally {
    readCover.mockReset();
  }
});

it('shares a visible cover read and discards a stale URL produced after an update', async () => {
  const source = webBookCoverSource('updated');
  const path = `${LOCAL_BOOKS_SUBDIR}/updated/cover.png`;
  const revoke = vi.fn();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override revokeObjectURL = revoke;
    },
  );
  const started = Promise.withResolvers<void>();
  const oldRead = Promise.withResolvers<string>();
  readCover.mockImplementationOnce(() => {
    started.resolve();
    return oldRead.promise;
  });
  readCover.mockResolvedValueOnce('blob:new');

  try {
    const old = resolveBookCoverUrl(source);
    const duplicate = resolveBookCoverUrl(source);
    await started.promise;
    expect(readCover).toHaveBeenCalledTimes(1);

    invalidateWebBookCoverPath(path);
    expect(await resolveBookCoverUrl(source)).toBe('blob:new');
    oldRead.resolve('blob:old');
    expect(await old).toBeNull();
    expect(await duplicate).toBeNull();
    expect(getBookCoverUrl(source)).toBe('blob:new');
    expect(revoke).toHaveBeenCalledWith('blob:old');

    invalidateWebBookCoverPath(`${LOCAL_BOOKS_SUBDIR}/updated`, true);
    expect(getBookCoverUrl(source)).toBeNull();
    expect(revoke).toHaveBeenCalledWith('blob:new');
  } finally {
    vi.unstubAllGlobals();
  }
});
