// @vitest-environment happy-dom
import { readFlowState } from '@/services/sync/dataFlow/log';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import type { SetStateAction } from 'react';

import type { Book } from '@/types/book';
import type { EnvConfigType } from '@/services/environment';
import type { AppService } from '@/types/system';
import { INDETERMINATE_PROGRESS, type ProgressHandler } from '@/utils/transfer';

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

const mockDownloadBookOrbitEbook = vi.hoisted(() => vi.fn());
vi.mock('@/services/bookorbit/librarySync', () => ({
  downloadBookOrbitEbook: (...args: unknown[]) => mockDownloadBookOrbitEbook(...args),
}));

vi.mock('@/services/sync/file/runLibrarySync', () => ({
  runFileBookUpload,
  runFileBookDownload,
}));

vi.mock('@/services/transferManager', () => ({
  transferManager: {
    queueUpload,
    queueDownload,
  },
}));

const { useBookTransferActions } = await import('@/app/library/hooks/useBookTransferActions');
const { eventDispatcher } = await import('@/utils/event');

const envConfig: EnvConfigType = { getAppService: async () => ({}) as AppService };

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

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

beforeEach(() => {
  vi.clearAllMocks();
  mockDownloadBookOrbitEbook.mockReset();
  routing.readestEnabled = true;
  routing.booksSyncEnabled = true;
  routing.backends = [];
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

describe('useBookTransferActions BookOrbit handling (#8704)', () => {
  it('refuses to upload BookOrbit-synced ebooks to Readest Cloud', async () => {
    routing.readestEnabled = true;
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');
    const { result } = setup();
    const boBook = makeBook({
      metadata: {
        title: 'Dune',
        author: 'Frank Herbert',
        language: 'en',
        bookOrbitSource: 'bookorbit-ebook://42/101',
      },
    });

    const ok = await result.current.handleBookUpload(boBook);
    expect(ok).toBe(false);
    expect(queueUpload).not.toHaveBeenCalled();
    expect(runFileBookUpload).not.toHaveBeenCalled();
    expect(dispatchSpy).toHaveBeenCalledWith('toast', expect.objectContaining({ type: 'info' }));
  });

  it('downloads BookOrbit ebooks via downloadBookOrbitEbook without duplicate updateBook write', async () => {
    const boBook = makeBook({
      title: 'Dune',
      downloadedAt: null,
      metadata: {
        title: 'Dune',
        author: 'Frank Herbert',
        language: 'en',
        bookOrbitSource: 'bookorbit-ebook://42/101',
      },
    });
    const updatedBook = { ...boBook, downloadedAt: 9999 };
    mockDownloadBookOrbitEbook.mockResolvedValueOnce({ ok: true, book: updatedBook });

    const { result, updateBook } = setup({} as AppService);
    const ok = await result.current.handleBookDownload(boBook, { queued: false });

    expect(ok).toBe(true);
    expect(mockDownloadBookOrbitEbook).toHaveBeenCalledTimes(1);
    expect(updateBook).not.toHaveBeenCalled();
  });

  it('toasts error when downloadBookOrbitEbook returns { ok: false }', async () => {
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');
    const boBook = makeBook({
      title: 'Dune',
      downloadedAt: null,
      metadata: {
        title: 'Dune',
        author: 'Frank Herbert',
        language: 'en',
        bookOrbitSource: 'bookorbit-ebook://42/101',
      },
    });
    mockDownloadBookOrbitEbook.mockResolvedValueOnce({ ok: false });

    const { result, updateBook, getProgress } = setup({} as AppService);
    const ok = await result.current.handleBookDownload(boBook, { queued: false });

    expect(ok).toBe(false);
    expect(getProgress()).toEqual({});
    expect(updateBook).not.toHaveBeenCalled();
    expect(dispatchSpy).toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({ type: 'error', message: 'Failed to download book: Dune' }),
    );
  });

  it('falls back to Readest Cloud when a BookOrbit-linked book already has an uploaded Cloud copy', async () => {
    routing.readestEnabled = true;
    const boCloudBook = makeBook({
      title: 'Dune',
      downloadedAt: null,
      uploadedAt: 1234,
      metadata: {
        title: 'Dune',
        author: 'Frank Herbert',
        language: 'en',
        bookOrbitSource: 'bookorbit-ebook://42/101',
      },
    });
    mockDownloadBookOrbitEbook.mockResolvedValueOnce({ ok: false });

    const fakeAppService = {
      downloadBook: vi.fn(async () => true),
      isBookAvailable: vi.fn(async () => false),
    } as unknown as AppService;
    const { result } = setup(fakeAppService);
    const ok = await result.current.handleBookDownload(boCloudBook, { queued: false });

    expect(ok).toBe(true);
    expect(mockDownloadBookOrbitEbook).toHaveBeenCalledTimes(1);
    expect(fakeAppService.downloadBook).toHaveBeenCalledTimes(1);
  });

  it('does not fall back to Readest Cloud if the BookOrbit row was tombstoned while download was pending', async () => {
    routing.readestEnabled = true;
    const { useLibraryStore } = await import('@/store/libraryStore');
    const boCloudBook = makeBook({
      hash: 'tombstoned-bo-cloud',
      title: 'Dune',
      downloadedAt: null,
      uploadedAt: 1234,
      metadata: {
        title: 'Dune',
        author: 'Frank Herbert',
        language: 'en',
        bookOrbitSource: 'bookorbit-ebook://42/101',
      },
    });
    useLibraryStore.setState({
      library: [{ ...boCloudBook, deletedAt: 5000 }],
      libraryLoaded: true,
    });
    mockDownloadBookOrbitEbook.mockResolvedValueOnce({ ok: false });

    const fakeAppService = {
      downloadBook: vi.fn(async () => true),
      isBookAvailable: vi.fn(async () => false),
    } as unknown as AppService;
    const { result, updateBook } = setup(fakeAppService);
    const ok = await result.current.handleBookDownload(boCloudBook, { queued: false });

    expect(ok).toBe(false);
    expect(fakeAppService.downloadBook).not.toHaveBeenCalled();
    expect(updateBook).not.toHaveBeenCalled();
    useLibraryStore.setState({ library: [], libraryLoaded: false });
  });

  it('skips updateBook and dispatches info toast when downloadBookOrbitEbook returns { ok: true, deduplicated: true }', async () => {
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');
    const boBook = makeBook({
      title: 'Dune',
      downloadedAt: null,
      metadata: {
        title: 'Dune',
        author: 'Frank Herbert',
        language: 'en',
        bookOrbitSource: 'bookorbit-ebook://42/101',
      },
    });
    const mergedBook = { ...boBook, hash: 'existing-local-hash', downloadedAt: 9999 };
    mockDownloadBookOrbitEbook.mockResolvedValueOnce({
      ok: true,
      book: mergedBook,
      deduplicated: true,
    });

    const { result, updateBook } = setup({} as AppService);
    const ok = await result.current.handleBookDownload(boBook, { queued: false });

    expect(ok).toBe(true);
    expect(updateBook).not.toHaveBeenCalled();
    expect(dispatchSpy).toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({ type: 'info', message: 'Book downloaded: Dune' }),
    );
  });

  it('catches downloadBookOrbitEbook rejection, finishes tracker, toasts error, and returns false', async () => {
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');
    const boBook = makeBook({
      title: 'Dune',
      downloadedAt: null,
      metadata: {
        title: 'Dune',
        author: 'Frank Herbert',
        language: 'en',
        bookOrbitSource: 'bookorbit-ebook://42/101',
      },
    });
    mockDownloadBookOrbitEbook.mockRejectedValueOnce(new Error('Disk full'));

    const { result, updateBook, getProgress } = setup({} as AppService);
    const ok = await result.current.handleBookDownload(boBook, { queued: false });

    expect(ok).toBe(false);
    expect(getProgress()).toEqual({});
    expect(updateBook).not.toHaveBeenCalled();
    expect(dispatchSpy).toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({ type: 'error', message: 'Failed to download book: Dune' }),
    );
  });

  it('coalesces concurrent BookOrbit downloads without duplicate toasts, respects silent, and returns false when appService is null', async () => {
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');
    const boBook = makeBook({
      title: 'Dune',
      downloadedAt: null,
      metadata: {
        title: 'Dune',
        author: 'Frank Herbert',
        language: 'en',
        bookOrbitSource: 'bookorbit-ebook://42/101',
      },
    });

    // 1) !appService returns false
    const nullSetup = setup(null);
    expect(await nullSetup.result.current.handleBookDownload(boBook, { queued: false })).toBe(
      false,
    );

    // 2) Concurrent calls coalesce with single toast and clean progress
    let resolveFlight!: (val: { ok: boolean }) => void;
    const sharedPromise = new Promise<{ ok: boolean }>((r) => {
      resolveFlight = r;
    });
    mockDownloadBookOrbitEbook
      .mockImplementationOnce(() => sharedPromise)
      .mockImplementationOnce(() => sharedPromise);
    const { result, getProgress } = setup({} as AppService);
    const p1 = result.current.handleBookDownload(boBook, { queued: false });
    const p2 = result.current.handleBookDownload(boBook, { queued: false });
    expect(mockDownloadBookOrbitEbook).toHaveBeenCalledTimes(2);
    expect(mockDownloadBookOrbitEbook.mock.calls[0]?.[2]).toEqual(expect.any(Function));
    expect(mockDownloadBookOrbitEbook.mock.calls[1]?.[2]).toBeUndefined();
    resolveFlight({ ok: true });
    expect(await Promise.all([p1, p2])).toEqual([true, true]);
    expect(getProgress()).toEqual({});
    const infoToasts = dispatchSpy.mock.calls.filter(
      ([ev, payload]) => ev === 'toast' && (payload as { type?: string })?.type === 'info',
    );
    expect(infoToasts).toHaveLength(1);

    // 2b) Concurrent rejection returns [false, false] with a single error toast
    dispatchSpy.mockClear();
    let rejectFlight!: (err: Error) => void;
    const failingFlight = new Promise<{ ok: boolean }>((_, rej) => {
      rejectFlight = rej;
    });
    mockDownloadBookOrbitEbook
      .mockImplementationOnce(() => failingFlight)
      .mockImplementationOnce(() => failingFlight);
    const r1 = result.current.handleBookDownload(boBook, { queued: false });
    const r2 = result.current.handleBookDownload(boBook, { queued: false });
    rejectFlight(new Error('network lost'));
    expect(await Promise.all([r1, r2])).toEqual([false, false]);
    const errorToasts = dispatchSpy.mock.calls.filter(
      ([ev, payload]) => ev === 'toast' && (payload as { type?: string })?.type === 'error',
    );
    expect(errorToasts).toHaveLength(1);

    // 3) silent: true suppresses toast
    dispatchSpy.mockClear();
    mockDownloadBookOrbitEbook.mockResolvedValueOnce({ ok: true });
    expect(await result.current.handleBookDownload(boBook, { silent: true })).toBe(true);
    expect(dispatchSpy).not.toHaveBeenCalledWith('toast', expect.anything());
  });

  it('returns false and toasts error when Readest Cloud is off after file mirror fails or appService is null on non-queued download', async () => {
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');
    routing.readestEnabled = false;
    routing.backends = ['webdav'];
    runFileBookDownload.mockResolvedValueOnce(false);

    const { result } = setup({ downloadBook: vi.fn() } as unknown as AppService);
    const book = makeBook({ uploadedAt: 12345 });
    expect(await result.current.handleBookDownload(book, { queued: false })).toBe(false);
    expect(dispatchSpy).toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({ type: 'error', message: 'Failed to download book: Title' }),
    );

    dispatchSpy.mockClear();
    routing.readestEnabled = true;
    routing.backends = [];
    const nullSetup = setup(null);
    expect(await nullSetup.result.current.handleBookDownload(book, { queued: false })).toBe(false);
    expect(dispatchSpy).toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({ type: 'error', message: 'Failed to download book: Title' }),
    );
  });
});
