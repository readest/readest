// @vitest-environment happy-dom
// The managed file is Books/<hash>/<sourceTitle>.<ext>. Share, file sync and
// others look for exactly that name, so opening a book must not change a
// sourceTitle that finds the file.
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Book } from '@/types/book';

vi.mock('@/libs/document', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/libs/document')>()),
  DocumentLoader: vi.fn(),
}));

import { DocumentLoader } from '@/libs/document';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useReaderStore } from '@/store/readerStore';

/** Open a book whose file says `Title in the file`; returns its sourceTitle. */
const open = async (sourceTitle: string | undefined, filesOnDisk: string[]) => {
  vi.mocked(DocumentLoader).mockImplementation(function () {
    const metadata = { title: 'Title in the file', language: 'en' };
    const bookDoc = { metadata, sections: [], toc: [], rendition: { layout: 'pre-paginated' } };
    return { open: async () => ({ book: bookDoc, format: 'EPUB' }) };
  } as never);
  const book = { hash: 'h1', format: 'EPUB', title: 'Edited title', sourceTitle } as Book;
  useLibraryStore.setState({ library: [book], getBookByHash: () => book });
  const appService = {
    exists: async (path: string, base: string) => base === 'Books' && filesOnDisk.includes(path),
    loadBookContent: async () => ({ file: new File([], 'book.epub') }),
    resolveNativeBookFilePath: async () => null,
    getBookFileStamp: async () => null,
    loadBookConfig: async () => ({ viewSettings: {}, location: 'x', updatedAt: 0 }),
  };
  await useReaderStore
    .getState()
    .initViewState({ getAppService: async () => appService } as never, 'h1', 'h1-1');
  expect(useReaderStore.getState().viewStates['h1-1']?.error).toBeNull();
  return book.sourceTitle;
};

describe('opening a book and its sourceTitle', () => {
  beforeEach(() => {
    useBookDataStore.setState({ booksData: {} });
    useReaderStore.setState({ viewStates: {} });
  });

  test('keeps the name that finds the managed file', async () => {
    expect(await open('import-name', ['h1/import-name.epub'])).toBe('import-name');
  });

  test("takes the file's title when the name finds no managed file", async () => {
    expect(await open('import-name', ['h1/Title in the file.epub'])).toBe('Title in the file');
  });

  test("takes the file's title when there is no sourceTitle yet", async () => {
    expect(await open(undefined, [])).toBe('Title in the file');
  });
});
