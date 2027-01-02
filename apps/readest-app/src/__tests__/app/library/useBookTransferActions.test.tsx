// @vitest-environment happy-dom
import { readFlowState } from '@/services/sync/dataFlow/log';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { SetStateAction } from 'react';

import type { Book } from '@/types/book';
import type { EnvConfigType } from '@/services/environment';
import type { AppService } from '@/types/system';
import { INDETERMINATE_PROGRESS, type ProgressHandler } from '@/utils/transfer';
import { useLibraryStore } from '@/store/libraryStore';
import { markBookDeleted } from '@/utils/book';

/**
 * Issue #5062 — cloud sync providers are independently selectable, so a
 * per-book Upload/Download must route to whichever of {Readest Cloud, a file
 * backend} the user has switched on, instead of assuming exactly one.
 *
 * `isReadestCloudEnabled` and `getActiveFileSyncBackends` are settable per
 * test (same pattern as useBooksSync-routing.test.tsx) so every routing
 * branch can be exercised directly, without rendering the whole library page.
 */

const routing = vi.hoisted(() => ({
  readestEnabled: true,
  booksSyncEnabled: true,
  backends: [] as ('webdav' | 'gdrive' | 's3' | 'onedrive' | 'icloud')[],
}));

const runFileBookUpload = vi.hoisted(() => vi.fn(async () => true));
const runFileBookDownload = vi.hoisted(() =>
  vi.fn(
    async (
      _envConfig: EnvConfigType,
      _book: Book,
      _onProgress?: ProgressHandler,
    ): Promise<boolean> => true,
  ),
);
const queueUpload = vi.hoisted(() => vi.fn(() => 'transfer-1'));
const queueDownload = vi.hoisted(() => vi.fn(() => 'transfer-1'));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation:
    () =>
    (text: string, params?: Record<string, string | number>): string => {
      if (!params) return text;
      return Object.entries(params).reduce(
        (acc, [k, v]) => acc.replace(`{{${k}}}`, String(v)),
        text,
      );
    },
}));

vi.mock('@/services/sync/cloudSyncProvider', () => ({
  isReadestCloudEnabled: () => routing.readestEnabled,
  getActiveFileSyncBackends: () => routing.backends,
}));

vi.mock('@/services/sync/syncCategories', () => ({
  isSyncCategoryEnabled: (id: string) => id !== 'book' || routing.booksSyncEnabled,
}));

vi.mock('@/services/sync/file/runLibrarySync', () => ({
  runFileBookUpload,
  runFileBookDownload,
}));

const downloadBookOrbitEbook = vi.hoisted(() =>
  vi.fn(async (_appService: AppService, _book: Book): Promise<boolean> => true),
);
const updateBookOrbitEbook = vi.hoisted(() =>
  vi.fn(async (_appService: AppService, _book: Book): Promise<Book | null> => null),
);
vi.mock('@/services/bookorbit/librarySync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/bookorbit/librarySync')>()),
  downloadBookOrbitEbook,
  updateBookOrbitEbook,
}));

const downloadGrimmoryEbook = vi.hoisted(() =>
  vi.fn(async (_appService: AppService, _book: Book): Promise<Book | null> => null),
);
vi.mock('@/services/grimmory/librarySync', () => ({ downloadGrimmoryEbook }));

vi.mock('@/services/transferManager', () => ({
  transferManager: {
    queueUpload,
    queueDownload,
  },
}));

const { useBookTransferActions } = await import('@/app/library/hooks/useBookTransferActions');
const { eventDispatcher } = await import('@/utils/event');

const deleteBook = vi.fn(async (_book: Book, _action: string) => {});
const envConfig: EnvConfigType = {
  getAppService: async () => ({ deleteBook }) as unknown as AppService,
};

const makeBook = (over: Partial<Book> = {}): Book => ({
  hash: 'book-1',
  format: 'EPUB',
  title: 'Title',
  author: 'Author',
  createdAt: 1000,
  updatedAt: 1000,
  ...over,
});

type ProgressState = { [key: string]: number };

const setup = (appService: AppService | null = null) => {
  const updateBook = vi.fn(async (_envConfig: EnvConfigType, _book: Book) => {});
  // Mimic React's functional state updates so tests can assert the actual
  // progress transitions (indeterminate start, percentage updates, cleanup).
  let progressState: ProgressState = {};
  const setBooksTransferProgress = vi.fn((updater: SetStateAction<ProgressState>) => {
    progressState = typeof updater === 'function' ? updater(progressState) : updater;
  });
  const { result } = renderHook(() =>
    useBookTransferActions(envConfig, appService, updateBook, setBooksTransferProgress),
  );
  return { result, updateBook, getProgress: () => progressState };
};

beforeEach(() => {
  vi.clearAllMocks();
  routing.readestEnabled = true;
  routing.booksSyncEnabled = true;
  routing.backends = [];
  useLibraryStore.getState().setLibrary([]);
});

describe('useBookTransferActions upload routing (issue #5062)', () => {
  it('reaches every enabled destination when Readest Cloud and a file backend are both on', async () => {
    routing.readestEnabled = true;
    routing.backends = ['gdrive'];

    const { result } = setup();
    const book = makeBook();
    const ok = await result.current.handleBookUpload(book);

    expect(runFileBookUpload).toHaveBeenCalledWith(envConfig, book);
    expect(queueUpload).toHaveBeenCalledWith(book, 1);
    expect(ok).toBe(true);
  });

  it('toasts "turn on a provider" and returns false when nothing is enabled', async () => {
    routing.readestEnabled = false;
    routing.backends = [];
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');

    const { result } = setup();
    const book = makeBook();
    const ok = await result.current.handleBookUpload(book);

    expect(runFileBookUpload).not.toHaveBeenCalled();
    expect(queueUpload).not.toHaveBeenCalled();
    expect(ok).toBe(false);
    const toastCalls = dispatchSpy.mock.calls.filter(([event]) => event === 'toast');
    expect(toastCalls).toHaveLength(1);
    expect(toastCalls[0]?.[1]).toMatchObject({
      type: 'info',
      message: 'Turn on a provider in Cloud Sync settings to upload this book',
    });
  });
});

describe('useBookTransferActions upload with Books sync off', () => {
  it('does not queue a Readest Cloud upload and points the user to Manage Sync', async () => {
    routing.booksSyncEnabled = false;
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');

    const { result } = setup();
    const ok = await result.current.handleBookUpload(makeBook());

    expect(queueUpload).not.toHaveBeenCalled();
    expect(ok).toBe(false);
    const toastCalls = dispatchSpy.mock.calls.filter(([event]) => event === 'toast');
    expect(toastCalls).toHaveLength(1);
    expect(toastCalls[0]?.[1]).toMatchObject({
      type: 'info',
      message: 'Turn on Books in Manage Sync to upload this book',
    });
  });

  it('still uploads to an enabled file backend', async () => {
    routing.booksSyncEnabled = false;
    routing.backends = ['gdrive'];

    const { result } = setup();
    const book = makeBook();
    const ok = await result.current.handleBookUpload(book);

    expect(runFileBookUpload).toHaveBeenCalledWith(envConfig, book);
    expect(queueUpload).not.toHaveBeenCalled();
    expect(ok).toBe(true);
  });

  it('reports a failed file-backend upload instead of the Books sync hint', async () => {
    routing.booksSyncEnabled = false;
    routing.backends = ['gdrive'];
    runFileBookUpload.mockResolvedValueOnce(false);
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');

    const { result } = setup();
    const ok = await result.current.handleBookUpload(makeBook());

    expect(ok).toBe(false);
    const toastCalls = dispatchSpy.mock.calls.filter(([event]) => event === 'toast');
    expect(toastCalls).toHaveLength(1);
    expect(toastCalls[0]?.[1]).toMatchObject({
      type: 'error',
      message: 'Failed to upload book: Title',
    });
  });
});

describe('useBookTransferActions download routing (issue #5062)', () => {
  it.each([
    'webdav',
    'gdrive',
    's3',
    'onedrive',
    'icloud',
  ] as const)('downloads selected books silently from %s with Readest Cloud off (#6715)', async (provider) => {
    routing.readestEnabled = false;
    routing.backends = [provider];
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');
    const { result, updateBook } = setup();
    const books = [
      makeBook({ uploadedAt: 12345 }),
      makeBook({ hash: 'book-2', uploadedAt: 12345 }),
    ];

    const results = await Promise.all(
      books.map((book) => result.current.handleBookDownload(book, { queued: true, silent: true })),
    );

    expect(results).toEqual([true, true]);
    for (const book of books) {
      expect(runFileBookDownload).toHaveBeenCalledWith(envConfig, book, expect.any(Function));
      expect(updateBook).toHaveBeenCalledWith(envConfig, book);
    }
    expect(queueDownload).not.toHaveBeenCalled();
    expect(dispatchSpy.mock.calls.filter(([event]) => event === 'toast')).toHaveLength(0);
  });
  it('tries file mirrors first because uploadedAt does not identify which provider has the book (#5009)', async () => {
    routing.readestEnabled = true;
    routing.backends = ['webdav'];

    const { result } = setup();
    const book = makeBook({ uploadedAt: 12345 });
    const ok = await result.current.handleBookDownload(book, { queued: true });

    expect(runFileBookDownload).toHaveBeenCalledWith(envConfig, book, expect.any(Function));
    expect(queueDownload).not.toHaveBeenCalled();
    expect(ok).toBe(true);
  });

  it('falls back to Readest Cloud when no enabled file mirror holds the book', async () => {
    routing.readestEnabled = true;
    routing.backends = ['webdav'];
    runFileBookDownload.mockResolvedValueOnce(false);

    const { result } = setup();
    const book = makeBook({ uploadedAt: 12345 });
    const ok = await result.current.handleBookDownload(book, { queued: true });

    expect(runFileBookDownload).toHaveBeenCalledWith(envConfig, book, expect.any(Function));
    expect(queueDownload).toHaveBeenCalledWith(book, 1, false);
    expect(ok).toBe(true);
  });

  it('queues a silent download in the background so it does not toast on completion (#6418)', async () => {
    routing.readestEnabled = true;

    const { result } = setup();
    const book = makeBook({ uploadedAt: 12345 });
    const ok = await result.current.handleBookDownload(book, { queued: true, silent: true });

    expect(queueDownload).toHaveBeenCalledWith(book, 1, true);
    expect(ok).toBe(true);
  });

  it('falls back to an immediate Readest Cloud download when opening a cloud-shelf book', async () => {
    localStorage.clear();
    routing.readestEnabled = true;
    routing.backends = ['webdav'];
    runFileBookDownload.mockResolvedValueOnce(false);
    const downloadBook = vi.fn(async () => {});

    const { result, updateBook } = setup({ downloadBook } as unknown as AppService);
    const book = makeBook({ uploadedAt: 12345 });
    const ok = await result.current.handleBookDownload(book, { queued: false });

    expect(runFileBookDownload).toHaveBeenCalledWith(envConfig, book, expect.any(Function));
    expect(downloadBook).toHaveBeenCalledWith(book, false, false, expect.any(Function));
    expect(queueDownload).not.toHaveBeenCalled();
    expect(updateBook).toHaveBeenCalledWith(envConfig, book);
    expect(ok).toBe(true);
    expect(readFlowState().entries[0]).toMatchObject({
      connector: 'readest-cloud',
      direction: 'pull',
      kind: 'books',
      count: 1,
    });
  });

  it('falls back to a file backend when the book is not in Readest Cloud storage', async () => {
    routing.readestEnabled = true;
    routing.backends = ['webdav'];

    const { result, updateBook } = setup();
    const book = makeBook({ uploadedAt: null });
    const ok = await result.current.handleBookDownload(book, { queued: true });

    expect(runFileBookDownload).toHaveBeenCalledWith(envConfig, book, expect.any(Function));
    expect(queueDownload).not.toHaveBeenCalled();
    expect(updateBook).toHaveBeenCalledWith(envConfig, book);
    expect(ok).toBe(true);
  });

  it('shows indeterminate progress while a file-backend download runs and clears it on completion', async () => {
    routing.backends = ['gdrive'];
    let release!: (ok: boolean) => void;
    runFileBookDownload.mockImplementationOnce(
      () =>
        new Promise<boolean>((res) => {
          release = res;
        }),
    );

    const { result, getProgress } = setup();
    const book = makeBook({ uploadedAt: 12345 });
    const promise = result.current.handleBookDownload(book, { queued: true });

    // The native plugin cannot report a byte total up front, so the entry
    // starts indeterminate until progress events arrive.
    expect(getProgress()).toEqual({ [book.hash]: INDETERMINATE_PROGRESS });

    release(true);
    await promise;
    expect(getProgress()).toEqual({});
  });

  it('reports percentage progress from a direct download and clears it on completion', async () => {
    vi.useFakeTimers();
    try {
      let release!: () => void;
      let emit!: ProgressHandler;
      const downloadBook = vi.fn(
        (_book: Book, _redownload: boolean, _reuse: boolean, onProgress?: ProgressHandler) => {
          emit = onProgress!;
          return new Promise<void>((res) => {
            release = res;
          });
        },
      );

      const { result, getProgress } = setup({ downloadBook } as unknown as AppService);
      const book = makeBook({ uploadedAt: 12345 });
      const promise = result.current.handleBookDownload(book, { queued: false });

      // The overlay is primed before the first byte — without this the cover
      // stays blank across the signed-URL round trip, auth and TLS handshake
      // for the queued:false callers (useOpenBook, the details modal's
      // Redownload), which is the "no visual feedback" symptom this exists to
      // remove. The kick takes the throttle's leading edge, so the first real
      // percentage lands on the trailing edge.
      expect(getProgress()).toEqual({ [book.hash]: INDETERMINATE_PROGRESS });

      emit({ progress: 50, total: 100, transferSpeed: 0 });
      await vi.advanceTimersByTimeAsync(1000);
      expect(getProgress()).toEqual({ [book.hash]: 50 });

      release();
      await promise;
      expect(getProgress()).toEqual({});
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores a progress event that arrives after the transfer finished', async () => {
    // Tauri delivers Channel messages over IPC independently of the invoke
    // response, so the downloader's last payload can land after the command
    // resolved. Nothing clears the entry a second time, so a late event that
    // re-armed the throttle would leave the cover stuck behind a stale overlay
    // with its action button gone, permanently.
    vi.useFakeTimers();
    try {
      routing.backends = ['gdrive'];
      let late!: ProgressHandler;
      runFileBookDownload.mockImplementationOnce(async (_env, _book, onProgress) => {
        late = onProgress!;
        return true;
      });

      const { result, getProgress } = setup();
      const book = makeBook({ uploadedAt: 12345 });
      await result.current.handleBookDownload(book, { queued: true });
      expect(getProgress()).toEqual({});

      late({ progress: 90, total: 100, transferSpeed: 0 });
      await vi.advanceTimersByTimeAsync(5000);
      expect(getProgress()).toEqual({});
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('useBookTransferActions deleting a book while it downloads (#9232)', () => {
  const orbit = { bookOrbitSource: 'bookorbit:ebook:1:2' } as Book['metadata'];
  const stamp = (book: Book) => {
    book.downloadedAt = book.coverDownloadedAt = 9000;
  };

  // Each source stamps the book it is given once the file is here.
  const sources: [string, Partial<Book>, (during: () => void) => void][] = [
    [
      'a file mirror',
      {},
      (during) => {
        routing.backends = ['webdav'];
        runFileBookDownload.mockImplementationOnce(async (_env, book) => {
          during();
          stamp(book);
          return true;
        });
      },
    ],
    [
      'Readest Cloud',
      {},
      (during) =>
        downloadBook.mockImplementationOnce(async (book) => {
          during();
          stamp(book);
        }),
    ],
    [
      'BookOrbit',
      { metadata: orbit },
      (during) =>
        downloadBookOrbitEbook.mockImplementationOnce(async (_app: AppService, book: Book) => {
          during();
          stamp(book);
          return true;
        }),
    ],
  ];
  const downloadBook = vi.fn(async (_book: Book) => {});
  const start = (over: Partial<Book>) => {
    const book = makeBook({ uploadedAt: 12345, ...over });
    useLibraryStore.getState().setLibrary([book]);
    const hook = setup({ downloadBook } as unknown as AppService);
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    const run = () => hook.result.current.handleBookDownload(book, { redownload: true });
    return { book, run, dispatch, updateBook: hook.updateBook };
  };

  it.each(sources)('removes the file %s wrote for a deleted book', async (_name, over, arrange) => {
    const { book, run, dispatch, updateBook } = start(over);
    arrange(() => markBookDeleted(book, 5000, false));

    expect(await run()).toBe(false);
    expect(book).toMatchObject({ deletedAt: 5000, downloadedAt: null, coverDownloadedAt: null });
    expect(deleteBook).toHaveBeenCalledWith(expect.objectContaining({ hash: 'book-1' }), 'local');
    expect(updateBook).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each(
    sources,
  )('removes the file %s wrote for a book no longer in the library', async (_name, over, arrange) => {
    const { run, dispatch, updateBook } = start(over);
    arrange(() => useLibraryStore.getState().setLibrary([]));

    expect(await run()).toBe(false);
    expect(deleteBook).toHaveBeenCalledWith(expect.objectContaining({ hash: 'book-1' }), 'local');
    expect(updateBook).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each(
    sources,
  )('removes the file %s wrote for a removed local copy', async (_name, over, arrange) => {
    const { book, run, updateBook } = start({ ...over, downloadedAt: 2000 });
    arrange(() => {
      book.downloadedAt = null;
    });

    expect(await run()).toBe(false);
    expect(book.downloadedAt).toBeNull();
    expect(deleteBook).toHaveBeenCalledWith(expect.objectContaining({ hash: 'book-1' }), 'local');
    expect(updateBook).not.toHaveBeenCalled();
  });

  it.each(
    sources,
  )('keeps the file %s wrote for a book left alone', async (_name, over, arrange) => {
    const { book, run, updateBook } = start(over);
    arrange(() => {});

    expect(await run()).toBe(true);
    expect(book).toMatchObject({ downloadedAt: 9000, coverDownloadedAt: 9000 });
    expect(deleteBook).not.toHaveBeenCalled();
    expect(updateBook).toHaveBeenCalledWith(envConfig, book);
  });

  it('keeps a change made to the entry while the book downloads', async () => {
    const { book, run, updateBook } = start({ progress: [1, 100] });
    downloadBook.mockImplementationOnce(async (downloaded) => {
      useLibraryStore.getState().setLibrary([{ ...book, progress: [50, 100], updatedAt: 7000 }]);
      stamp(downloaded);
    });

    expect(await run()).toBe(true);
    expect(updateBook).toHaveBeenCalledWith(
      envConfig,
      expect.objectContaining({ progress: [50, 100], updatedAt: 7000, downloadedAt: 9000 }),
    );
  });

  it('does not report a failure for a deleted book', async () => {
    const { book, run, dispatch } = start({});
    downloadBook.mockImplementationOnce(async () => {
      markBookDeleted(book, 5000, false);
      throw new Error('No such file or directory');
    });

    expect(await run()).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe('useBookTransferActions BookOrbit books', () => {
  it('downloads a matched Readest Cloud book from the cloud when this device has no BookOrbit account', async () => {
    downloadBookOrbitEbook.mockResolvedValueOnce(false);
    const downloadBook = vi.fn(async () => {});
    const { result, updateBook } = setup({ downloadBook } as unknown as AppService);
    const book = makeBook({
      uploadedAt: 12345,
      metadata: {
        title: 'Title',
        author: 'Author',
        language: 'en',
        bookOrbitSource: 'bookorbit:ebook:1:2',
      },
    });

    const ok = await result.current.handleBookDownload(book, { queued: false });

    expect(downloadBookOrbitEbook).toHaveBeenCalled();
    expect(downloadBook).toHaveBeenCalledWith(book, false, false, expect.any(Function));
    expect(updateBook).toHaveBeenCalledWith(envConfig, book);
    expect(ok).toBe(true);
  });

  it('downloads a linked Readest Cloud book from the cloud when the BookOrbit server cannot be reached', async () => {
    downloadBookOrbitEbook.mockRejectedValueOnce(new Error('BookOrbit file download failed: 503'));
    const downloadBook = vi.fn(async () => {});
    const { result } = setup({ downloadBook } as unknown as AppService);
    const book = makeBook({
      uploadedAt: 12345,
      metadata: {
        title: 'Title',
        author: 'Author',
        language: 'en',
        bookOrbitSource: 'bookorbit:ebook:1:2',
      },
    });

    const ok = await result.current.handleBookDownload(book, { queued: false });

    expect(downloadBook).toHaveBeenCalledWith(book, false, false, expect.any(Function));
    expect(ok).toBe(true);
  });

  it('reports a failed BookOrbit download of a book kept nowhere else without trying the cloud', async () => {
    downloadBookOrbitEbook.mockRejectedValueOnce(new Error('BookOrbit file download failed: 503'));
    const downloadBook = vi.fn(async () => {});
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');
    const { result } = setup({ downloadBook } as unknown as AppService);
    const book = makeBook({
      metadata: {
        title: 'Title',
        author: 'Author',
        language: 'en',
        bookOrbitSource: 'bookorbit:ebook:1:2',
      },
    });

    const ok = await result.current.handleBookDownload(book, { queued: false });

    expect(downloadBook).not.toHaveBeenCalled();
    expect(ok).toBe(false);
    expect(dispatchSpy).toHaveBeenCalledWith('toast', expect.objectContaining({ type: 'error' }));
  });

  describe('with a newer file on the server (#9996)', () => {
    const outdated = (overrides: Partial<Book> = {}) =>
      makeBook({
        downloadedAt: 500,
        ...overrides,
        metadata: {
          title: 'Title',
          author: 'Author',
          language: 'en',
          bookOrbitSource: 'bookorbit:ebook:1:2',
          bookOrbitUpdate: true,
        },
      });
    const run = async (book: Book) => {
      const downloadBook = vi.fn(async () => {});
      const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
      const { result, getProgress } = setup({ downloadBook } as unknown as AppService);
      const ok = await result.current.handleBookDownload(book, { queued: false });
      const toasts = dispatch.mock.calls.map(([, toast]) => (toast as { message: string }).message);
      expect(getProgress()).toEqual({});
      return { ok, toasts, downloadBook };
    };

    it.each([
      ['a downloaded book', 500],
      ['a book without a download here', null],
    ])('replaces %s and goes on with the new entry', async (_, downloadedAt) => {
      const book = outdated({ downloadedAt });
      updateBookOrbitEbook.mockResolvedValueOnce({ ...book, hash: 'book-2', downloadedAt: 900 });
      expect(await run(book)).toMatchObject({ ok: true, toasts: ['Book updated: Title'] });
      expect(downloadBookOrbitEbook).not.toHaveBeenCalled();
      // What opens or shows the entry it was given finds the new one.
      expect(book).toMatchObject({ hash: 'book-2', downloadedAt: 900 });
    });

    it('says nothing about a book deleted meanwhile, and leaves no file of it', async () => {
      const book = outdated();
      useLibraryStore.getState().setLibrary([book]);
      updateBookOrbitEbook.mockImplementationOnce(async () => {
        useLibraryStore.getState().setLibrary([{ ...book, deletedAt: 600 }]);
        return null;
      });
      expect(await run(book)).toMatchObject({ ok: false, toasts: [] });
      expect(deleteBook).toHaveBeenCalledWith(expect.objectContaining({ hash: 'book-1' }), 'local');
    });

    it('reports a failure and keeps the copy, without fetching the old one again', async () => {
      updateBookOrbitEbook.mockRejectedValueOnce(new Error('BookOrbit file download failed: 503'));
      const book = outdated({ uploadedAt: 400 });
      const { ok, toasts, downloadBook } = await run(book);
      expect({ ok, toasts }).toEqual({ ok: false, toasts: ['Failed to download book: Title'] });
      expect(downloadBook).not.toHaveBeenCalled();
      expect(book.hash).toBe('book-1');
    });

    it('opens the copy in the cloud when the server cannot be reached', async () => {
      updateBookOrbitEbook.mockRejectedValueOnce(new Error('BookOrbit file download failed: 503'));
      const { ok, downloadBook } = await run(outdated({ downloadedAt: null, uploadedAt: 400 }));
      expect(ok).toBe(true);
      expect(downloadBook).toHaveBeenCalled();
    });
  });
});

describe('useBookTransferActions Grimmory books (#10187)', () => {
  const listed = (overrides: Partial<Book> = {}) =>
    makeBook({
      ...overrides,
      metadata: {
        title: 'Title',
        author: 'Author',
        language: 'en',
        grimmorySource: 'grimmory:book:7',
      },
    });
  const run = async (book: Book) => {
    const downloadBook = vi.fn(async () => {});
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    const { result } = setup({ downloadBook } as unknown as AppService);
    const ok = await result.current.handleBookDownload(book, { queued: false });
    const toasts = dispatch.mock.calls.map(([, toast]) => (toast as { message: string }).message);
    return { ok, toasts, downloadBook };
  };

  it('downloads from there and goes on with the hash of the file', async () => {
    const book = listed();
    downloadGrimmoryEbook.mockResolvedValueOnce({ ...book, hash: 'file-hash', downloadedAt: 900 });
    const { ok, toasts, downloadBook } = await run(book);
    expect({ ok, toasts }).toEqual({ ok: true, toasts: ['Book downloaded: Title'] });
    expect(downloadBook).not.toHaveBeenCalled();
    expect(book).toMatchObject({ hash: 'file-hash', downloadedAt: 900 });
  });

  it('reports a failure of a book kept nowhere else', async () => {
    downloadGrimmoryEbook.mockRejectedValueOnce(new Error('403'));
    const { ok, toasts, downloadBook } = await run(listed());
    expect({ ok, toasts }).toEqual({ ok: false, toasts: ['Failed to download book: Title'] });
    expect(downloadBook).not.toHaveBeenCalled();
  });

  it('does not upload one', async () => {
    const { result } = setup();
    expect(await result.current.handleBookUpload(listed({ downloadedAt: 5 }))).toBe(false);
    expect(queueUpload).not.toHaveBeenCalled();
  });
});
