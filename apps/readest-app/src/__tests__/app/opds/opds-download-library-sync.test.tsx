// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

import type { Book } from '@/types/book';
import type { DownloadBatch } from '@/app/opds/components/BatchDownloadDialog';

/**
 * #7464: a book downloaded from an OPDS catalog must reach library.json on a
 * WebDAV / Google Drive mirror. The OPDS page mounts useLibraryFileSync, and
 * the download has to change the store's `library` reference for the hook to
 * schedule a pass. The page runs for real here: the library store, the hook
 * and the download handler. Only I/O is faked (the feed fetch, the file
 * download, appService) and the pass itself, which is counted.
 */

const h = vi.hoisted(() => ({
  onDownload: null as null | ((href: string, type?: string) => Promise<unknown>),
  onAddCatalog: null as null | (() => void),
  onDownloadBatch: null as DownloadBatch | null,
  feed: false,
  runFileLibrarySyncPass: vi.fn(async () => null),
}));

const ENTRY = `<?xml version="1.0" encoding="UTF-8"?>
<entry xmlns="http://www.w3.org/2005/Atom">
  <title>New Book</title>
  <id>urn:test:new-book</id>
  <link rel="http://opds-spec.org/acquisition" href="https://catalog.example/new.epub" type="application/epub+zip"/>
</entry>`;

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams('url=https://catalog.example/entry.xml'),
}));

const newBook = { hash: 'new-book', title: 'New Book', format: 'EPUB' } as Book;
const appService = {
  hasRoundedWindow: false,
  resolveFilePath: vi.fn(async (name: string) => `/cache/${name}`),
  copyFile: vi.fn(async () => {}),
  deleteFile: vi.fn(async () => {}),
  saveLibraryBooks: vi.fn(async () => {}),
  importBook: vi.fn(async (_file: string, books: Book[]) => {
    // Like the real importBook: append to the array it was given.
    books.push(newBook);
    return newBook;
  }),
};

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService, envConfig: { getAppService: async () => appService } }),
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/hooks/useTheme', () => ({ useTheme: () => {} }));
vi.mock('@/hooks/useTransferQueue', () => ({ useTransferManager: () => {} }));
vi.mock('@/hooks/useKeyDownActions', () => ({ useKeyDownActions: () => {} }));
vi.mock('@/hooks/useQuotaStats', () => ({ useQuotaStats: () => ({ userProfilePlan: 'pro' }) }));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ safeAreaInsets: null, isRoundedWindow: false, isIPhoneDuo: false }),
}));

vi.mock('@/app/opds/components/PublicationView', () => ({
  PublicationView: (props: { onDownload: typeof h.onDownload }) => {
    h.onDownload = props.onDownload;
    return null;
  },
}));
vi.mock('@/app/opds/components/FeedView', () => ({
  FeedView: (props: { onDownloadBatch: DownloadBatch }) => {
    h.onDownloadBatch = props.onDownloadBatch;
    return null;
  },
}));
vi.mock('@/app/opds/components/SearchView', () => ({ SearchView: () => null }));
vi.mock('@/app/opds/components/Navigation', () => ({
  Navigation: (props: { onAddCatalog: typeof h.onAddCatalog }) => {
    h.onAddCatalog = props.onAddCatalog;
    return null;
  },
}));

vi.mock('@/app/opds/utils/opdsReq', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/opds/utils/opdsReq')>()),
  fetchWithAuth: vi.fn(async () => {
    const xml = h.feed
      ? '<feed xmlns="http://www.w3.org/2005/Atom"><title>Catalog</title><id>urn:test:catalog</id>' +
        ENTRY.slice(ENTRY.indexOf('<entry')) +
        '</feed>'
      : ENTRY;
    const res = new Response(xml, { status: 200 });
    Object.defineProperty(res, 'url', { value: 'https://catalog.example/entry.xml' });
    return res;
  }),
}));
vi.mock('@/libs/storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/libs/storage')>()),
  downloadFile: vi.fn(async () => ({})),
}));
vi.mock('@/services/opds/cloudUpload', () => ({ queueOPDSBookUploads: () => {} }));
vi.mock('@/services/opds/sourceMap', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/opds/sourceMap')>()),
  upsertOPDSSourceMapping: vi.fn(async () => {}),
}));
vi.mock('@/services/sync/cloudSyncProvider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/sync/cloudSyncProvider')>()),
  getActiveFileSyncBackends: () => ['webdav'],
}));
vi.mock('@/services/sync/file/runLibrarySync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/sync/file/runLibrarySync')>()),
  runFileLibrarySyncPass: h.runFileLibrarySyncPass,
}));

const { default: BrowserPage } = await import('@/app/opds/page');
const { useLibraryStore } = await import('@/store/libraryStore');
const { downloadFile } = await import('@/libs/storage');

beforeEach(() => {
  vi.useFakeTimers();
  h.onDownload = null;
  h.onDownloadBatch = null;
  h.feed = false;
  h.runFileLibrarySyncPass.mockClear();
  useLibraryStore.getState().setLibrary([{ hash: 'old', title: 'Old Book' } as Book]);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('OPDS download → library.json sync (#7464)', () => {
  it('schedules a library sync pass for a book downloaded after the mount-time pass', async () => {
    render(<BrowserPage />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(h.onDownload).toBeTypeOf('function');

    // The user browses the catalog past the page's mount-time pass.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(h.runFileLibrarySyncPass).toHaveBeenCalledTimes(1);

    await act(async () => {
      await h.onDownload!('https://catalog.example/new.epub', 'application/epub+zip');
    });
    expect(useLibraryStore.getState().library.map((b) => b.hash)).toContain('new-book');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(h.runFileLibrarySyncPass).toHaveBeenCalledTimes(2);
  });
});

describe('OPDS batch download', () => {
  it('saves each imported book before the next transfer and reports individual failures', async () => {
    h.feed = true;
    const download = vi.mocked(downloadFile);
    download
      .mockClear()
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error('missing'))
      .mockResolvedValueOnce({});
    let saved!: () => void;
    appService.saveLibraryBooks
      .mockClear()
      .mockImplementationOnce(() => new Promise<void>((resolve) => (saved = resolve)));
    const importBook = (hash: string) => async (_file: string, books: Book[]) => {
      const book = { hash, title: 'Embedded title', format: 'EPUB' } as Book;
      books.push(book);
      return book;
    };
    appService.importBook
      .mockImplementationOnce(importBook('a'))
      .mockImplementationOnce(importBook('c'));

    render(<BrowserPage />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(h.onDownloadBatch).toBeTypeOf('function');

    const items = ['a', 'b', 'c'].map((id) => ({
      publication: { metadata: { title: `Catalog ${id}` }, links: [], images: [] },
      link: {
        href: `${id}.epub`,
        type: 'application/epub+zip',
        rel: ['http://opds-spec.org/acquisition'],
      },
    }));
    const progress = vi.fn();
    let failed: string[] = [];
    await act(async () => {
      const queue = h.onDownloadBatch!(items, progress).then((result) => (failed = result));
      // The first book's library save is still pending: the next transfer waits.
      await vi.advanceTimersByTimeAsync(0);
      expect(appService.saveLibraryBooks).toHaveBeenCalledTimes(1);
      expect(download).toHaveBeenCalledTimes(1);
      saved();
      await queue;
    });
    expect(failed).toEqual(['Catalog b']);
    expect(progress.mock.calls).toEqual([[1], [2], [3]]);
    expect(download).toHaveBeenCalledTimes(3);
    expect(appService.saveLibraryBooks).toHaveBeenCalledTimes(2);
    expect(useLibraryStore.getState().library.map((book) => book.title)).toEqual([
      'Old Book',
      'Catalog a',
      'Catalog c',
    ]);
  });

  it('names a failed language-map title in the interface language', async () => {
    h.feed = true;
    vi.mocked(downloadFile).mockClear().mockRejectedValueOnce(new Error('missing'));
    localStorage.setItem('i18nextLng', 'ja-JP');
    try {
      render(<BrowserPage />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      const items = [
        {
          publication: {
            metadata: { title: { en: 'Book title', ja: '巻の題名' } },
            links: [],
            images: [],
          },
          link: {
            href: 'map.epub',
            type: 'application/epub+zip',
            rel: ['http://opds-spec.org/acquisition'],
          },
        },
      ];
      let failed: string[] = [];
      await act(async () => {
        failed = await h.onDownloadBatch!(items, vi.fn());
      });
      expect(failed).toEqual(['巻の題名']);
    } finally {
      localStorage.removeItem('i18nextLng');
    }
  });
});

describe('OPDS add-catalog dialog', () => {
  // The Catalog Name label named nothing and the field has no placeholder, so
  // a screen reader announced a text field with no name at all (#7911).
  it('names the catalog name field by its label', async () => {
    render(<BrowserPage />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    act(() => h.onAddCatalog!());

    const input = screen.getByLabelText<HTMLInputElement>('Catalog Name');
    expect(input.value).toBe('New Catalog');
  });
});

describe('OPDS importBook retirement rows', () => {
  it('keeps appended retirement tombstones when the store shelf changes during import', async () => {
    const stub: Book = {
      hash: 'bo-stub-hash',
      title: 'New Book',
      format: 'EPUB',
      deletedAt: null,
      metadata: {
        title: 'New Book',
        author: 'Author',
        language: 'en',
        bookOrbitSource: 'bo-1',
        bookOrbitFileHash: 'real-file-hash',
      },
    } as Book;
    const otherBook: Book = {
      hash: 'other-book',
      title: 'Other Book',
      format: 'EPUB',
      progress: [1, 10],
    } as Book;
    useLibraryStore.getState().setLibrary([stub, otherBook]);
    appService.saveLibraryBooks.mockClear();

    const retiredAt = 1_700_000_000_000;
    appService.importBook.mockImplementationOnce(async (_file: string, books: Book[]) => {
      // Simulate a concurrent store update (e.g., reading progress update)
      // that replaces the store array with a fresh copy before importBook
      // appends the retirement row.
      useLibraryStore.getState().setLibrary([{ ...stub }, { ...otherBook, progress: [4, 10] }]);

      // Like bookService.importBook: re-key the matched stub in place and
      // push a deletedAt retirement tombstone for the old stub hash.
      const matched = books.find((b) => b.hash === 'bo-stub-hash')!;
      const retiredTombstone: Book = {
        ...matched,
        hash: 'bo-stub-hash',
        deletedAt: retiredAt,
        updatedAt: retiredAt,
        metadata: {
          title: matched.title,
          author: matched.author,
          language: 'en',
          ...matched.metadata,
          bookOrbitSyncRemoved: true,
          bookOrbitMergedHash: 'real-file-hash',
        },
      };
      matched.hash = 'real-file-hash';
      books.push(retiredTombstone);
      return matched;
    });

    render(<BrowserPage />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    await act(async () => {
      await h.onDownload!('https://catalog.example/new.epub', 'application/epub+zip');
    });

    expect(appService.saveLibraryBooks).toHaveBeenCalledTimes(1);
    const saved = (appService.saveLibraryBooks.mock.calls[0] as unknown as [Book[]])[0];
    const storeLibrary = useLibraryStore.getState().library;

    for (const snapshot of [saved, storeLibrary]) {
      // Concurrent progress update on the unrelated book is preserved.
      expect(snapshot.find((b) => b.hash === 'other-book')?.progress).toEqual([4, 10]);
      // Re-keyed live book is present under the new file hash.
      const live = snapshot.find((b) => b.hash === 'real-file-hash');
      expect(live).toBeDefined();
      expect(live?.deletedAt).toBeNull();
      // Retirement tombstone for the old stub hash replaces the stale live stub.
      const retiredRows = snapshot.filter((b) => b.hash === 'bo-stub-hash');
      expect(retiredRows).toHaveLength(1);
      expect(retiredRows[0]?.deletedAt).toBe(retiredAt);
      expect(retiredRows[0]?.metadata?.bookOrbitMergedHash).toBe('real-file-hash');
    }
  });
});
