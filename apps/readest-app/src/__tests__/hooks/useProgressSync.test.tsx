// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import * as CFI from 'foliate-js/epubcfi.js';
import { buildFeedBookUrl } from '@/services/rss/feedBookUrl';
import { slotForArticleId } from '@/services/rss/feedManifest';

const h = vi.hoisted(() => {
  // Zustand-like store mock. Supports both destructure form `store()`
  // and selector form `store((s) => s.method)` since the production code
  // now uses per-field selectors to avoid whole-store subscriptions.
  const makeStore = <T,>(state: T) => {
    const fn = <R,>(selector?: (s: T) => R) => (selector ? selector(state) : state) as R | T;
    (fn as unknown as { getState: () => T }).getState = () => state;
    return fn as {
      (): T;
      <R>(selector: (s: T) => R): R;
      getState: () => T;
    };
  };

  const book = {
    hash: 'h1',
    url: '',
    format: 'PDF',
    metaHash: 'm1',
    updatedAt: 2000,
    progress: [5, 100] as [number, number],
  };
  const config = {
    progress: [5, 100] as [number, number],
    location: 'cfi-loc',
    updatedAt: 1000,
    booknotes: undefined as { cfi: string }[] | undefined,
  };
  const libraryBook = { hash: 'h1', updatedAt: 2000, progress: [5, 100] as [number, number] };

  return {
    makeStore,
    showFeedUpdate: vi.fn(async () => true),
    awaitsFeedUpdate: vi.fn(() => false),
    book,
    config,
    libraryBook,
    user: { id: 'u1' },
    syncConfigsMock: vi.fn(async () => {}),
    syncBooksMock: vi.fn(async () => {}),
    saveConfigMock: vi.fn(async () => {}),
    setConfigMock: vi.fn(),
    setViewSettingsMock: vi.fn(),
    recreateViewerMock: vi.fn(),
    cfiCompareMock: vi.fn((_a: string, _b: string) => 0),
    getCFIFromXPointerMock: vi.fn(async (..._args: unknown[]) => ''),
    view: {
      renderer: { getContents: () => [], primaryIndex: 0 },
      goTo: vi.fn(),
      goToFraction: vi.fn(),
    },
    state: {
      syncedConfigs: [] as unknown[] | null,
      progress: { location: 'cfi-loc' } as { location: string; fraction?: number } | null,
      viewSettings: { proofreadRules: [] } as {
        proofreadRules: unknown[];
        referencePageCount?: number;
        userStylesheet?: string;
        userUIStylesheet?: string;
        userStylesheetsUpdatedAt?: number;
        ttsRoles?: object;
      } | null,
      bookDoc: {} as unknown,
    },
    globalViewSettings: { userStylesheet: '', userUIStylesheet: '' },
    eventListeners: new Map<string, Set<(e: CustomEvent) => void | Promise<void>>>(),
  };
});

vi.mock('@/app/reader/utils/feedUpdate', () => ({
  showFeedUpdate: h.showFeedUpdate,
  awaitsFeedUpdate: h.awaitsFeedUpdate,
}));

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: h.user }),
}));

vi.mock('@/hooks/useSync', () => ({
  useSync: () => ({
    syncedConfigs: h.state.syncedConfigs,
    syncConfigs: h.syncConfigsMock,
    syncBooks: h.syncBooksMock,
  }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {} }),
}));

vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: h.makeStore({
    getConfig: () => h.config,
    setConfig: h.setConfigMock,
    saveConfig: h.saveConfigMock,
    getBookData: () => ({ book: h.book, bookDoc: h.state.bookDoc }),
  }),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: h.makeStore({
    getView: () => h.view,
    getProgress: () => h.state.progress,
    getViewSettings: () => h.state.viewSettings,
    setViewSettings: h.setViewSettingsMock,
    recreateViewer: h.recreateViewerMock,
    setHoveredBookKey: vi.fn(),
    getViewState: () => ({ previewMode: false }),
  }),
}));

// useProgressSync now reads progress reactively from readerProgressStore
// (see store/readerProgressStore.ts for rationale).
vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => h.state.progress,
  getBookProgress: () => h.state.progress,
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: h.makeStore({ settings: { globalViewSettings: h.globalViewSettings } }),
}));

vi.mock('@/store/libraryStore', () => ({
  useLibraryStore: h.makeStore({
    library: [h.libraryBook],
    getBookByHash: vi.fn((hash: string) =>
      hash === h.libraryBook.hash ? h.libraryBook : undefined,
    ),
  }),
}));

vi.mock('@/utils/serializer', () => ({
  serializeConfig: (config: { location?: string }) =>
    JSON.stringify({
      progress: [5, 100],
      location: config.location,
      audiobook: {
        version: 1,
        files: [{ path: 'h1/audiobook/private.m4b' }],
        chapters: [],
        mappings: [],
        createdAt: 1,
      },
    }),
}));

vi.mock('@/utils/xcfi', () => ({
  getCFIFromXPointer: (...args: unknown[]) => h.getCFIFromXPointerMock(...args),
  getXPointerFromCFI: vi.fn(async () => ({ xpointer: '' })),
}));

vi.mock('@/libs/document', () => ({
  CFI: { compare: (a: string, b: string) => h.cfiCompareMock(a, b) },
}));

vi.mock('@/utils/event', () => ({
  eventDispatcher: {
    on: (name: string, fn: (e: CustomEvent) => void) => {
      const set = h.eventListeners.get(name) ?? new Set();
      set.add(fn);
      h.eventListeners.set(name, set);
    },
    off: (name: string, fn: (e: CustomEvent) => void) => {
      h.eventListeners.get(name)?.delete(fn);
    },
    // Awaits each listener in turn, like the real eventDispatcher.dispatch.
    dispatch: async (name: string, detail: unknown) => {
      const listeners = h.eventListeners.get(name);
      if (!listeners) return;
      const event = new CustomEvent(name, { detail });
      for (const fn of [...listeners]) await fn(event);
    },
  },
}));

import { useProgressSync } from '@/app/reader/hooks/useProgressSync';
import { SYNC_PROGRESS_INTERVAL_SEC } from '@/services/constants';
import { getXPointerFromCFI } from '@/utils/xcfi';

const flushAutoSync = async () => {
  await act(async () => {
    vi.advanceTimersByTime(SYNC_PROGRESS_INTERVAL_SEC * 1000 + 100);
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  h.syncConfigsMock.mockClear();
  h.syncBooksMock.mockClear();
  h.saveConfigMock.mockClear();
  h.setConfigMock.mockClear();
  h.setViewSettingsMock.mockClear();
  h.recreateViewerMock.mockClear();
  h.view.goTo.mockClear();
  h.view.goToFraction.mockClear();
  h.cfiCompareMock.mockReset();
  h.cfiCompareMock.mockReturnValue(0);
  h.getCFIFromXPointerMock.mockReset();
  h.getCFIFromXPointerMock.mockResolvedValue('');
  h.book.format = 'PDF';
  h.book.url = '';
  h.config.location = 'cfi-loc';
  h.config.updatedAt = 1000;
  h.config.booknotes = undefined;
  h.showFeedUpdate.mockReset().mockResolvedValue(true);
  h.awaitsFeedUpdate.mockReset().mockReturnValue(false);
  h.state.syncedConfigs = [];
  h.state.progress = { location: 'cfi-loc' };
  h.state.viewSettings = { proofreadRules: [] };
  h.state.bookDoc = {};
  h.globalViewSettings.userStylesheet = '';
  h.globalViewSettings.userUIStylesheet = '';
  h.eventListeners.clear();
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

const flushMicrotasks = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

const advance = async (ms: number) => {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await flushMicrotasks();
  });
};

const pullCallCount = () =>
  h.syncConfigsMock.mock.calls.filter((c) => (c as unknown[])[3] === 'pull').length;
const pushCallCount = () =>
  h.syncConfigsMock.mock.calls.filter((c) => (c as unknown[])[3] === 'push').length;

describe('feed progress', () => {
  // Monday comes first in the feed book but has a larger CFI slot than Tuesday.
  const article = (guid: string) => {
    const slot = slotForArticleId(guid);
    return { id: String(slot), cfi: CFI.fake.fromIndex(slot) };
  };
  const monday = article('monday');
  const tuesday = article('tuesday');

  beforeEach(() => {
    h.book.url = buildFeedBookUrl('https://example.org/feed.xml');
    h.book.format = 'EPUB';
    h.state.bookDoc = { sections: [monday, tuesday] };
    h.cfiCompareMock.mockImplementation(CFI.compare);
  });

  test('follows the next article when a newer cloud position arrives', async () => {
    h.config.location = monday.cfi;
    h.state.syncedConfigs = [{ bookHash: 'h1', location: monday.cfi, updatedAt: 1500 }];
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    h.state.syncedConfigs = [{ bookHash: 'h1', location: tuesday.cfi, updatedAt: 2000 }];
    rerender();
    await advance(0);
    expect(h.view.goTo).toHaveBeenCalledWith(tuesday.cfi);
  });

  test('follows an article on this device after one that is missing here', async () => {
    h.config.location = monday.cfi;
    h.state.syncedConfigs = [
      { bookHash: 'h1', location: article('wednesday').cfi, updatedAt: 1500 },
    ];
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await advance(0);
    expect(h.view.goTo).not.toHaveBeenCalled();

    h.state.syncedConfigs = [{ bookHash: 'h1', location: tuesday.cfi, updatedAt: 2000 }];
    rerender();
    await advance(0);
    expect(h.view.goTo).toHaveBeenCalledWith(tuesday.cfi);
  });

  test.each([
    ['an earlier article', monday.cfi],
    ['an article missing from this device', article('wednesday').cfi],
  ])('does not jump to %s on open', async (_, location) => {
    h.config.location = tuesday.cfi;
    h.state.syncedConfigs = [{ bookHash: 'h1', location, updatedAt: 2000 }];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);
    expect(h.view.goTo).not.toHaveBeenCalled();
  });
});

describe('useProgressSync', () => {
  test('auto-sync push only hits the configs lane; the server piggybacks books.progress', async () => {
    // Issue #4198 used to be fixed by a second syncBooks call from the
    // reader so that other devices' library pull-to-refresh would see fresh
    // progress while a reader stayed open. The /api/sync POST handler now
    // updates books.progress + books.updated_at off the same configs push,
    // so the reader-side syncBooks round-trip is gone.
    renderHook(() => useProgressSync('h1-view1'));
    await flushAutoSync();

    expect(h.syncConfigsMock).toHaveBeenCalledWith(expect.any(Array), 'h1', 'm1', 'push');
    expect(h.syncBooksMock).not.toHaveBeenCalled();
  });

  test('does not upload the device-local audiobook association', async () => {
    renderHook(() => useProgressSync('h1-view1'));
    await flushAutoSync();

    const push = h.syncConfigsMock.mock.calls.find((call) => (call as unknown[])[3] === 'push') as
      | unknown[]
      | undefined;
    expect((push?.[0] as unknown[])?.[0]).not.toHaveProperty('audiobook');
  });

  test('retries the first pull on failure with backoff, then releases the gate', async () => {
    // Pull failure is simulated by a mock that resolves without ever flipping
    // h.state.syncedConfigs to a non-null array — the same observable state
    // as a real pullChanges that threw and skipped setSyncResult. Without
    // retries the configs sync would be stuck on this single failed attempt
    // for the whole reader session (handleAutoSync only re-arms on
    // progress.location changes), so the user's progress never reaches the
    // server until they reopen the book.
    h.state.syncedConfigs = null;
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));

    // Initial attempt fires from the [progress] effect on mount.
    await advance(0);
    expect(pullCallCount()).toBe(1);

    // First backoff = 1500ms.
    await advance(1500);
    expect(pullCallCount()).toBe(2);

    // Second backoff = 4000ms.
    await advance(4000);
    expect(pullCallCount()).toBe(3);

    // Third backoff = 10000ms.
    await advance(10000);
    expect(pullCallCount()).toBe(4);

    // Gate released after exhausted retries — a subsequent location change
    // takes the push branch instead of queueing another pull. Simulate the
    // user paginating: mutate the shared progress state and force a render
    // so the [progress?.location] effect re-arms handleAutoSync.
    h.state.progress = { location: 'cfi-loc-next' };
    rerender();
    await advance(SYNC_PROGRESS_INTERVAL_SEC * 1000 + 100);
    expect(pushCallCount()).toBeGreaterThanOrEqual(1);
  });

  test('a successful pull cancels the pending retry chain', async () => {
    // Render with the default mock (syncedConfigs = [], which the [syncedConfigs]
    // effect treats as a successful empty pull → configPulled flips on mount).
    renderHook(() => useProgressSync('h1-view1'));

    await advance(0);
    const initialPulls = pullCallCount();

    // Wait past every retry window — nothing should fire because the gate
    // is already open and the retry timer was cancelled.
    await advance(20000);
    expect(pullCallCount()).toBe(initialPulls);
  });

  test('discards a malformed synced location instead of navigating to it', async () => {
    // An empty-start range CFI left by the cfi-inert skip-link bug. compare()
    // returns -1 so it would "win" and drive a goTo if it were not discarded.
    h.cfiCompareMock.mockReturnValue(-1);
    h.state.syncedConfigs = [
      { bookHash: 'h1', metaHash: 'm1', location: 'epubcfi(/6/24!/4,,/20/1:58)', updatedAt: 3000 },
    ];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    // The malformed remote location is discarded so it can't move the reader.
    // (Config is no longer merged from sync — only reading progress drives
    // navigation — so the local position is left untouched.)
    expect(h.view.goTo).not.toHaveBeenCalled();
  });

  test('navigates to a well-formed newer synced location', async () => {
    h.cfiCompareMock.mockReturnValue(-1);
    h.state.syncedConfigs = [
      { bookHash: 'h1', metaHash: 'm1', location: 'epubcfi(/6/24!/4/20/1:58)', updatedAt: 3000 },
    ];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    expect(h.view.goTo).toHaveBeenCalledWith('epubcfi(/6/24!/4/20/1:58)');
  });

  test('navigates to the synced location when the local config has no location yet', async () => {
    // First open on this device: nothing has been read here, so the local
    // config carries no CFI. The remote position is trivially ahead and must
    // move the reader without consulting CFI.compare.
    const config = h.config as { location?: string };
    const savedLocation = config.location;
    config.location = undefined;
    h.cfiCompareMock.mockReturnValue(1);
    h.state.syncedConfigs = [
      { bookHash: 'h1', metaHash: 'm1', location: 'epubcfi(/6/24!/4/20/1:58)', updatedAt: 3000 },
    ];
    try {
      renderHook(() => useProgressSync('h1-view1'));
      await advance(0);

      expect(h.view.goTo).toHaveBeenCalledWith('epubcfi(/6/24!/4/20/1:58)');
      expect(h.cfiCompareMock).not.toHaveBeenCalled();
    } finally {
      config.location = savedLocation;
    }
  });

  test('sync-book-progress event resets and re-runs the pull chain', async () => {
    h.state.syncedConfigs = null;
    renderHook(() => useProgressSync('h1-view1'));

    await advance(0);
    // Let one backoff fire, then user invokes a manual refresh.
    await advance(1500);
    const callsBeforeRefresh = pullCallCount();
    expect(callsBeforeRefresh).toBe(2);

    act(() => {
      const listeners = h.eventListeners.get('sync-book-progress');
      listeners?.forEach((fn) =>
        fn(new CustomEvent('sync-book-progress', { detail: { bookKey: 'h1-view1' } })),
      );
    });
    await flushMicrotasks();
    // The refresh issues a fresh pull immediately.
    expect(pullCallCount()).toBe(callsBeforeRefresh + 1);

    // And the retry chain restarts from delay[0].
    await advance(1500);
    expect(pullCallCount()).toBe(callsBeforeRefresh + 2);
  });

  test('resuming an open book pulls and applies progress read on another device', async () => {
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await advance(0);
    const initialPulls = pullCallCount();

    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    try {
      visibility.mockReturnValue('hidden');
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await flushMicrotasks();
      });
      expect(pullCallCount()).toBe(initialPulls);
      // Save a pending local turn before Android can suspend its timer.
      expect(pushCallCount()).toBe(1);

      h.syncConfigsMock.mockClear();
      visibility.mockReturnValue('visible');
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await flushMicrotasks();
      });
      expect(pullCallCount()).toBe(1);
      expect(pushCallCount()).toBe(0);

      // A new response must be applied even though the book's initial pull
      // already succeeded before the app went into the background.
      h.cfiCompareMock.mockReturnValue(-1);
      h.state.syncedConfigs = [{ bookHash: 'h1', location: 'remote-ahead' }];
      rerender();
      await advance(0);
      expect(h.view.goTo).toHaveBeenCalledWith('remote-ahead');
      await advance(20_000);
      expect(pullCallCount()).toBe(1);
    } finally {
      visibility.mockRestore();
    }
  });

  test('foreground pull retries after a failed request and cleans up on unmount', async () => {
    const { unmount } = renderHook(() => useProgressSync('h1-view1'));
    await advance(0);
    const initialPulls = pullCallCount();

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await flushMicrotasks();
    });
    expect(pullCallCount()).toBe(initialPulls + 1);
    await advance(1500);
    expect(pullCallCount()).toBe(initialPulls + 2);

    unmount();
    document.dispatchEvent(new Event('visibilitychange'));
    await advance(20_000);
    expect(pullCallCount()).toBe(initialPulls + 2);
  });

  for (const responseBeforeCompletion of [true, false]) {
    test(`queues a resume pull across an in-flight request (response first: ${responseBeforeCompletion})`, async () => {
      let finishPull!: () => void;
      h.state.syncedConfigs = null;
      h.syncConfigsMock.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishPull = resolve;
          }),
      );
      const { rerender } = renderHook(() => useProgressSync('h1-view1'));
      await advance(0);
      const visibility = vi.spyOn(document, 'visibilityState', 'get');
      visibility.mockReturnValueOnce('hidden').mockReturnValue('visible');
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        document.dispatchEvent(new Event('visibilitychange'));
        await flushMicrotasks();
      });
      visibility.mockRestore();
      expect(pullCallCount()).toBe(1);

      if (!responseBeforeCompletion) {
        await act(async () => {
          finishPull();
          await flushMicrotasks();
        });
      }
      h.state.syncedConfigs = [];
      rerender();
      if (responseBeforeCompletion) {
        await act(async () => {
          finishPull();
          await flushMicrotasks();
        });
      }
      await advance(0);
      expect(pullCallCount()).toBe(2);

      h.cfiCompareMock.mockReturnValue(-1);
      h.state.syncedConfigs = [{ bookHash: 'h1', location: 'remote-after-resume' }];
      rerender();
      await advance(0);
      expect(h.view.goTo).toHaveBeenCalledWith('remote-after-resume');
      await advance(20_000);
      expect(pullCallCount()).toBe(2);
    });
  }

  test('merges synced book-scope proofread rules into local config by id', async () => {
    // Local has a book rule; the remote config carries a different book rule
    // plus a library-scope rule (which must be ignored — it syncs separately
    // via the settings replica). After the pull both book rules should be
    // merged into local viewSettings, persisted, and the live view refreshed.
    h.cfiCompareMock.mockReturnValue(0);
    h.state.viewSettings = {
      proofreadRules: [{ id: 'local', scope: 'book', pattern: 'a', updatedAt: 100 }],
    };
    h.state.syncedConfigs = [
      {
        bookHash: 'h1',
        metaHash: 'm1',
        viewSettings: {
          proofreadRules: [
            { id: 'remote', scope: 'book', pattern: 'b', updatedAt: 200 },
            { id: 'lib', scope: 'library', pattern: 'c', updatedAt: 200 },
          ],
        },
      },
    ];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    expect(h.setViewSettingsMock).toHaveBeenCalledTimes(1);
    const mergedRules = (
      h.setViewSettingsMock.mock.calls[0]![1] as { proofreadRules: { id: string }[] }
    ).proofreadRules;
    // Both book rules merged; the library-scope rule is excluded.
    expect(mergedRules.map((r) => r.id).sort()).toEqual(['local', 'remote']);
    expect(h.saveConfigMock).toHaveBeenCalledTimes(1);
    expect(h.recreateViewerMock).toHaveBeenCalledTimes(1);
  });

  // Issue #5716: a reference page count typed on one device never reached the
  // others, because the pull applies only proofreadRules out of a remote
  // config's viewSettings. The count describes the book's print edition, so it
  // has to travel like reading state does.
  test('adopts a synced reference page count into local view settings', async () => {
    h.cfiCompareMock.mockReturnValue(0);
    h.state.viewSettings = { proofreadRules: [] };
    h.state.syncedConfigs = [
      {
        bookHash: 'h1',
        metaHash: 'm1',
        updatedAt: 5000,
        viewSettings: { referencePageCount: 350 },
      },
    ];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    expect(h.setViewSettingsMock).toHaveBeenCalledTimes(1);
    const applied = h.setViewSettingsMock.mock.calls[0]![1] as { referencePageCount?: number };
    expect(applied.referencePageCount).toBe(350);
    expect(h.saveConfigMock).toHaveBeenCalledTimes(1);
    // The footer reads the count straight off viewSettings, so there is no
    // reason to tear down and rebuild the view the way a rule change needs.
    expect(h.recreateViewerMock).not.toHaveBeenCalled();
  });

  test('a peer without a reference page count never clears the local one', async () => {
    h.cfiCompareMock.mockReturnValue(0);
    h.state.viewSettings = { proofreadRules: [], referencePageCount: 350 };
    h.state.syncedConfigs = [{ bookHash: 'h1', metaHash: 'm1', updatedAt: 5000, viewSettings: {} }];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    expect(h.setViewSettingsMock).not.toHaveBeenCalled();
    expect(h.saveConfigMock).not.toHaveBeenCalled();
  });

  test('an equal config timestamp keeps the local page count', async () => {
    // Pinned on both backends so they can never pick different winners for the
    // same pair of configs; the file-sync twin lives in sync/file/merge.test.ts.
    h.cfiCompareMock.mockReturnValue(0);
    h.state.viewSettings = { proofreadRules: [], referencePageCount: 350 };
    h.state.syncedConfigs = [
      {
        bookHash: 'h1',
        metaHash: 'm1',
        updatedAt: h.config.updatedAt,
        viewSettings: { referencePageCount: 400 },
      },
    ];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    expect(h.setViewSettingsMock).not.toHaveBeenCalled();
    expect(h.saveConfigMock).not.toHaveBeenCalled();
  });

  test('does not rewrite the config when neither side has a page count', async () => {
    // An unset key and a 0 both mean "no count". Treating them as different
    // would rewrite viewSettings and bump updatedAt on every single book open.
    h.cfiCompareMock.mockReturnValue(0);
    h.state.viewSettings = { proofreadRules: [] };
    h.state.syncedConfigs = [{ bookHash: 'h1', metaHash: 'm1', updatedAt: 5000, viewSettings: {} }];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    expect(h.setViewSettingsMock).not.toHaveBeenCalled();
    expect(h.saveConfigMock).not.toHaveBeenCalled();
  });

  // Issue #8245: custom CSS set with "Apply to This Book" stayed on one device,
  // although CSS applied to all books syncs. The book's CSS moves on its own
  // clock, stamped when the user applies it, because the config's updatedAt
  // moves with every page turn.
  test('adopts a book’s custom CSS a peer applied later', async () => {
    h.state.viewSettings = {
      proofreadRules: [],
      userStylesheet: '',
      userUIStylesheet: '',
      userStylesheetsUpdatedAt: 100,
    };
    h.state.syncedConfigs = [
      {
        bookHash: 'h1',
        metaHash: 'm1',
        // Older than the local config: this device read on after the peer
        // changed the CSS, and must still receive it.
        updatedAt: 500,
        viewSettings: {
          userStylesheet: 'img { display: none; }',
          userUIStylesheet: '.footer { opacity: 0; }',
          userStylesheetsUpdatedAt: 200,
        },
      },
    ];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    expect(h.setViewSettingsMock).toHaveBeenCalledTimes(1);
    expect(h.setViewSettingsMock.mock.calls[0]![1]).toMatchObject({
      userStylesheet: 'img { display: none; }',
      userUIStylesheet: '.footer { opacity: 0; }',
      userStylesheetsUpdatedAt: 200,
    });
    expect(h.saveConfigMock).toHaveBeenCalledTimes(1);
    expect(h.recreateViewerMock).not.toHaveBeenCalled();
  });

  test('a book CSS a peer removed falls back to the global CSS here', async () => {
    // serializeConfig drops a value equal to the global one, so a removed
    // per-book override arrives as a clock with no stylesheet.
    h.globalViewSettings.userStylesheet = 'p { margin: 0; }';
    h.state.viewSettings = {
      proofreadRules: [],
      userStylesheet: 'img { display: none; }',
      userUIStylesheet: '',
      userStylesheetsUpdatedAt: 100,
    };
    h.state.syncedConfigs = [
      {
        bookHash: 'h1',
        metaHash: 'm1',
        updatedAt: 5000,
        viewSettings: { userStylesheetsUpdatedAt: 200 },
      },
    ];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    expect(h.setViewSettingsMock).toHaveBeenCalledTimes(1);
    expect(h.setViewSettingsMock.mock.calls[0]![1]).toMatchObject({
      userStylesheet: 'p { margin: 0; }',
      userUIStylesheet: '',
      userStylesheetsUpdatedAt: 200,
    });
  });

  test('keeps the local book CSS when the peer’s is older', async () => {
    h.state.viewSettings = {
      proofreadRules: [],
      userStylesheet: 'img { display: none; }',
      userStylesheetsUpdatedAt: 300,
    };
    h.state.syncedConfigs = [
      {
        bookHash: 'h1',
        metaHash: 'm1',
        updatedAt: 5000,
        viewSettings: { userStylesheet: 'p {}', userStylesheetsUpdatedAt: 200 },
      },
    ];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    expect(h.setViewSettingsMock).not.toHaveBeenCalled();
    expect(h.saveConfigMock).not.toHaveBeenCalled();
  });

  test('a peer that never stamped its book CSS has no say over the local one', async () => {
    // A client from before #8245 uploads its per-book CSS with no clock.
    h.state.viewSettings = { proofreadRules: [], userStylesheet: 'img { display: none; }' };
    h.state.syncedConfigs = [
      { bookHash: 'h1', metaHash: 'm1', updatedAt: 5000, viewSettings: { userStylesheet: 'p {}' } },
    ];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    expect(h.setViewSettingsMock).not.toHaveBeenCalled();
  });

  test('pushes the config when the book’s CSS is applied, without a page turn', async () => {
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await flushAutoSync();
    const pushesBefore = pushCallCount();

    h.state.viewSettings = {
      proofreadRules: [],
      userStylesheet: 'img { display: none; }',
      userStylesheetsUpdatedAt: 300,
    };
    rerender();
    await flushAutoSync();

    expect(pushCallCount()).toBe(pushesBefore + 1);
  });

  // A book's Read Aloud characters move on their own clock too: whoever set them
  // up on one device doesn't want to do it again on the next.
  const tom = { id: 't', name: 'Tom', aliases: [], voices: { en: 'guy' } };
  const pullRoles = async (local: object | undefined, remote: object | undefined) => {
    h.state.viewSettings = { proofreadRules: [], ...(local && { ttsRoles: local }) };
    h.state.syncedConfigs = [
      {
        bookHash: 'h1',
        metaHash: 'm1',
        // This device read on after the peer changed them.
        updatedAt: 500,
        viewSettings: remote && { ttsRoles: remote },
      },
    ];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);
  };

  test('takes the characters a peer set up later, a removal included', async () => {
    const roles = { enabled: true, characters: [tom], updatedAt: 200 };
    await pullRoles(undefined, roles);
    expect(h.setViewSettingsMock).toHaveBeenCalledTimes(1);
    expect(h.setViewSettingsMock.mock.calls[0]![1]).toMatchObject({ ttsRoles: roles });
    expect(h.saveConfigMock).toHaveBeenCalledTimes(1);

    const none = { enabled: false, characters: [], updatedAt: 300 };
    await pullRoles(roles, none);
    expect(h.setViewSettingsMock.mock.calls[1]![1]).toMatchObject({ ttsRoles: none });
    expect(h.recreateViewerMock).not.toHaveBeenCalled();
  });

  test('saves what the store made of them: a second pane’s look isn’t the book’s', async () => {
    const before = h.config;
    h.config = { ...before, viewSettings: { defaultFontSize: 16 } } as typeof h.config;
    h.state.viewSettings = { proofreadRules: [], defaultFontSize: 30 } as never;
    h.state.syncedConfigs = [
      {
        bookHash: 'h1',
        updatedAt: 500,
        viewSettings: { ttsRoles: { enabled: true, characters: [tom], updatedAt: 200 } },
      },
    ];
    renderHook(() => useProgressSync('h1-view2'));
    await advance(0);
    const saved = (h.saveConfigMock.mock.calls as unknown[][])[0]![2];
    expect(saved).toMatchObject({ viewSettings: { defaultFontSize: 16 } });
    h.config = before;
  });

  test('saves them on the config as it is by then', async () => {
    // A note can be saved while the pulled position is converted.
    const before = h.config;
    h.getCFIFromXPointerMock.mockImplementationOnce(async () => {
      h.config = { ...before, booknotes: ['new'] } as unknown as typeof h.config;
      return 'cfi-loc';
    });
    h.state.viewSettings = { proofreadRules: [] };
    h.state.syncedConfigs = [
      {
        bookHash: 'h1',
        updatedAt: 500,
        xpointer: '/body/p',
        viewSettings: { ttsRoles: { enabled: true, characters: [tom], updatedAt: 200 } },
      },
    ];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);
    expect(h.saveConfigMock).toHaveBeenCalledTimes(1);
    expect((h.saveConfigMock.mock.calls as unknown[][])[0]![2]).toMatchObject({
      booknotes: ['new'],
    });
    h.config = before;
  });

  test('keeps its characters over an older set, and over a peer that has none', async () => {
    const roles = { enabled: true, characters: [tom], updatedAt: 300 };
    await pullRoles(roles, { enabled: false, characters: [], updatedAt: 200 });
    await pullRoles(roles, undefined);
    expect(h.setViewSettingsMock).not.toHaveBeenCalled();
    expect(h.saveConfigMock).not.toHaveBeenCalled();
  });

  test('pushes the config when the characters change, without a page turn', async () => {
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await flushAutoSync();
    const pushesBefore = pushCallCount();
    h.state.viewSettings = {
      proofreadRules: [],
      ttsRoles: { enabled: true, characters: [tom], updatedAt: 300 },
    };
    rerender();
    await flushAutoSync();
    expect(pushCallCount()).toBe(pushesBefore + 1);
  });

  test('adds the read-aloud packs a peer recorded, without bumping updatedAt', async () => {
    // Recording audio must never move reading progress: the packs merge as a
    // union into the local config, with no save that would bump updatedAt.
    h.cfiCompareMock.mockReturnValue(0);
    h.state.viewSettings = { proofreadRules: [] };
    const updatedAt = h.config.updatedAt;
    const config = h.config as typeof h.config & { ttsPacks?: Record<string, string[]> };
    config.ttsPacks = { webdav: ['1-a.mp3'] };
    h.state.syncedConfigs = [
      {
        bookHash: 'h1',
        metaHash: 'm1',
        updatedAt: 1,
        ttsPacks: { webdav: ['2-b.mp3'], readest: [] },
      },
    ];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    expect(h.setConfigMock).toHaveBeenCalledWith('h1-view1', {
      ttsPacks: { webdav: ['1-a.mp3', '2-b.mp3'], readest: [] },
    });
    expect(h.saveConfigMock).not.toHaveBeenCalled();
    expect(h.config.updatedAt).toBe(updatedAt);
    delete config.ttsPacks;
  });

  test('does not touch the view when synced proofread rules match local', async () => {
    h.cfiCompareMock.mockReturnValue(0);
    const rule = { id: 'same', scope: 'book', pattern: 'a', updatedAt: 100 };
    h.state.viewSettings = { proofreadRules: [rule] };
    h.state.syncedConfigs = [
      { bookHash: 'h1', metaHash: 'm1', viewSettings: { proofreadRules: [rule] } },
    ];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    expect(h.setViewSettingsMock).not.toHaveBeenCalled();
    expect(h.saveConfigMock).not.toHaveBeenCalled();
    expect(h.recreateViewerMock).not.toHaveBeenCalled();
  });

  test('sync-book-progress flushes the pending cloud push on book close', async () => {
    // Reproduces issue #4532: the reader is closed inside the 3s auto-sync
    // debounce window, so the pending Readest cloud push would otherwise be
    // dropped on unmount and never reach the cloud.
    // Mount: the empty pull settles and opens the gate (configPulled = true).
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await advance(0);
    expect(pushCallCount()).toBe(0);

    // User paginates to a new position — this arms the 3s auto-sync debounce.
    h.state.progress = { location: 'cfi-loc-next' };
    await act(async () => {
      rerender();
      await flushMicrotasks();
    });
    // The debounce has not fired yet, so nothing has been pushed.
    expect(pushCallCount()).toBe(0);

    // Closing the reader dispatches sync-book-progress within the debounce
    // window — before the 3s timer would have fired.
    await act(async () => {
      const listeners = h.eventListeners.get('sync-book-progress');
      listeners?.forEach((fn) =>
        fn(new CustomEvent('sync-book-progress', { detail: { bookKey: 'h1-view1' } })),
      );
      await flushMicrotasks();
    });

    // The pending push is flushed immediately — Device A's last local position
    // reaches the cloud before the reader tears down.
    expect(pushCallCount()).toBeGreaterThanOrEqual(1);
  });

  // #7041: the server keeps its row unless the pushed updatedAt is newer, and
  // the auto-save stamps updatedAt ~1.5s after the last turn. A close inside
  // that window pushed the previous push's updatedAt, the push lost the tie,
  // and the next open's forward-only pull jumped back to the old position.
  test('sync-book-progress saves the position before pushing it', async () => {
    const order: string[] = [];
    const mutable = h as { view: typeof h.view | null };
    const view = h.view;
    let finishSave!: () => void;
    // The close clears the view state while the save is still on disk; the
    // push must not need the view.
    h.eventListeners.set(
      'flush-progress-save',
      new Set([
        () => {
          order.push('save');
          mutable.view = null;
          return new Promise<void>((resolve) => {
            finishSave = () => {
              order.push('saved');
              resolve();
            };
          });
        },
      ]),
    );
    h.syncConfigsMock.mockImplementation(async (...args: unknown[]) => {
      if (args[3] === 'push') order.push('push');
    });
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    h.state.progress = { location: 'cfi-loc-back' };
    await act(async () => {
      rerender();
      await flushMicrotasks();
    });
    await act(async () => {
      h.eventListeners
        .get('sync-book-progress')
        ?.forEach(
          (fn) =>
            void fn(new CustomEvent('sync-book-progress', { detail: { bookKey: 'h1-view1' } })),
        );
      await flushMicrotasks();
    });
    // Nothing is pushed while the save is still being written.
    expect(order).toEqual(['save']);
    await act(async () => {
      finishSave();
      await flushMicrotasks();
    });

    mutable.view = view;
    expect(order).toEqual(['save', 'saved', 'push']);
    h.syncConfigsMock.mockImplementation(async () => {});
  });

  // The debounce can expire while the save is on disk; that push would carry
  // the old updatedAt and be dropped, leaving nothing to push once saved.
  test('a debounced push that comes due during the save waits for it', async () => {
    const order: string[] = [];
    let finishSave!: () => void;
    h.eventListeners.set(
      'flush-progress-save',
      new Set([
        () => {
          order.push('save');
          return new Promise<void>((resolve) => {
            finishSave = () => {
              order.push('saved');
              resolve();
            };
          });
        },
      ]),
    );
    h.syncConfigsMock.mockImplementation(async (...args: unknown[]) => {
      if (args[3] === 'push') order.push('push');
    });
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    h.state.progress = { location: 'cfi-loc-back' };
    await act(async () => {
      rerender();
      await flushMicrotasks();
    });
    await act(async () => {
      h.eventListeners
        .get('sync-book-progress')
        ?.forEach(
          (fn) =>
            void fn(new CustomEvent('sync-book-progress', { detail: { bookKey: 'h1-view1' } })),
        );
      await flushMicrotasks();
    });
    await advance(SYNC_PROGRESS_INTERVAL_SEC * 1000 + 100);
    expect(order).toEqual(['save']);
    await act(async () => {
      finishSave();
      await flushMicrotasks();
    });

    expect(order).toEqual(['save', 'saved', 'push']);
    h.syncConfigsMock.mockImplementation(async () => {});
  });

  // The manual Sync pull must not start until the flushed push has reached the
  // server: a pull answered first would bring back the old, further position.
  test('sync-book-progress pulls only after the flushed push completes', async () => {
    const order: string[] = [];
    let finishPush!: () => void;
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await advance(0);
    h.syncConfigsMock.mockImplementation(async (...args: unknown[]) => {
      order.push(args[3] as string);
      if (args[3] === 'push') {
        await new Promise<void>((resolve) => {
          finishPush = () => {
            order.push('pushed');
            resolve();
          };
        });
      }
    });

    h.state.progress = { location: 'cfi-loc-back' };
    await act(async () => {
      rerender();
      await flushMicrotasks();
    });
    await act(async () => {
      h.eventListeners
        .get('sync-book-progress')
        ?.forEach(
          (fn) =>
            void fn(new CustomEvent('sync-book-progress', { detail: { bookKey: 'h1-view1' } })),
        );
      await flushMicrotasks();
    });
    expect(order).toEqual(['push']);
    await act(async () => {
      finishPush();
      await flushMicrotasks();
    });
    expect(order).toEqual(['push', 'pushed', 'pull']);
    h.syncConfigsMock.mockImplementation(async () => {});
  });

  // Coming back before the deactivation's save finished used to cancel the
  // push it was about to flush, leaving the last position unpushed.
  test('a quick return to the app keeps the deactivation push', async () => {
    let finishSave!: () => void;
    h.eventListeners.set(
      'flush-progress-save',
      new Set([
        () =>
          new Promise<void>((resolve) => {
            finishSave = resolve;
          }),
      ]),
    );
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await advance(0);
    h.state.progress = { location: 'cfi-loc-back' };
    await act(async () => {
      rerender();
      await flushMicrotasks();
    });
    h.syncConfigsMock.mockClear();

    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    try {
      visibility.mockReturnValue('hidden');
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await flushMicrotasks();
      });
      visibility.mockReturnValue('visible');
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await flushMicrotasks();
      });
      await act(async () => {
        finishSave();
        await flushMicrotasks();
      });
      expect(pushCallCount()).toBe(1);
      expect(pullCallCount()).toBe(1);
      const kinds = h.syncConfigsMock.mock.calls.map((c) => (c as unknown[])[3]);
      expect(kinds).toEqual(['push', 'pull']);
    } finally {
      visibility.mockRestore();
    }
  });

  // #7041: closing the book destroys its views before the close-time push, so
  // the XPointer can no longer come from a rendered section. Skipping it left
  // the previous push's XPointer beside the new location, and the next pull
  // (which takes the further of the two) jumped back to the old position.
  test('a push after the views are gone converts the XPointer from the book', async () => {
    h.book.format = 'EPUB';
    const config = h.config as { xpointer?: string };
    config.xpointer = '/body/DocFragment[20]/body/p[3]';
    vi.mocked(getXPointerFromCFI).mockResolvedValueOnce({
      xpointer: '/body/DocFragment[7]/body/p[1]',
    });
    try {
      const { rerender } = renderHook(() => useProgressSync('h1-view1'));
      await advance(0);
      h.state.progress = { location: 'cfi-loc-back' };
      await act(async () => {
        rerender();
        await flushMicrotasks();
      });
      await flushAutoSync();

      expect(getXPointerFromCFI).toHaveBeenCalledWith(
        'cfi-loc',
        undefined,
        0,
        h.state.bookDoc,
        'EPUB',
      );
      expect(config.xpointer).toBe('/body/DocFragment[7]/body/p[1]');
    } finally {
      delete config.xpointer;
    }
  });

  // Same jump as above when the conversion itself fails: the previous push's
  // XPointer would go out beside the new location.
  test('a push whose XPointer conversion fails does not carry the previous XPointer', async () => {
    h.book.format = 'EPUB';
    const config = h.config as { xpointer?: string };
    config.xpointer = '/body/DocFragment[20]/body/p[3]';
    vi.mocked(getXPointerFromCFI).mockRejectedValueOnce(new Error('no section'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { rerender } = renderHook(() => useProgressSync('h1-view1'));
      await advance(0);
      h.state.progress = { location: 'cfi-loc-back' };
      await act(async () => {
        rerender();
        await flushMicrotasks();
      });
      await flushAutoSync();

      expect(pushCallCount()).toBe(1);
      expect(config.xpointer).toBe('');
    } finally {
      warn.mockRestore();
      delete config.xpointer;
    }
  });
});

describe('a feed article another device read first (#9348)', () => {
  const article = (guid: string) => {
    const slot = slotForArticleId(guid);
    return { id: String(slot), cfi: CFI.fake.fromIndex(slot) };
  };
  const monday = article('monday');
  const tuesday = article('tuesday');
  const readTuesday = [{ bookHash: 'h1', location: tuesday.cfi, updatedAt: 2000 }];
  let bookDoc: { sections: object[] };

  beforeEach(() => {
    h.book.url = buildFeedBookUrl('https://example.org/feed.xml');
    h.book.format = 'EPUB';
    h.config.location = monday.cfi;
    h.state.bookDoc = bookDoc = { sections: [monday] };
    h.cfiCompareMock.mockImplementation(CFI.compare);
    h.state.syncedConfigs = null;
  });

  // The other device shows the end of the article, from the start of its last
  // block. A feed has no XPointer to fall back on.
  test('follows a page that starts at a block', async () => {
    bookDoc.sections = [monday, tuesday];
    const location = tuesday.cfi.replace(')', '!/4/370,,/4/1:17)');
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await advance(0);
    h.state.syncedConfigs = [{ bookHash: 'h1', location, updatedAt: 2000 }];
    rerender();
    await advance(0);
    expect(h.view.goTo).toHaveBeenCalledWith(location);
  });

  // A slow feed must not move a reader who has gone back to an article since.
  test('pulls at once, while the feed is still answering', async () => {
    h.showFeedUpdate.mockReturnValue(new Promise(() => {}));
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);
    expect(pullCallCount()).toBe(1);
  });

  test('waits for the article of the position, and pushes nothing over it meanwhile', async () => {
    let finish!: (shown: boolean) => void;
    h.showFeedUpdate.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    h.awaitsFeedUpdate.mockReturnValueOnce(true);
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await advance(0);
    h.state.syncedConfigs = readTuesday;
    rerender();
    await advance(60_000);
    expect(h.awaitsFeedUpdate).toHaveBeenCalledWith('h1-view1', bookDoc);
    expect(pullCallCount()).toBe(1);
    expect(pushCallCount()).toBe(0);
    expect(h.view.goTo).not.toHaveBeenCalled();

    bookDoc.sections = [monday, tuesday];
    finish(true);
    await advance(0);
    expect(pullCallCount()).toBe(2);
    h.state.syncedConfigs = [...readTuesday];
    rerender();
    await advance(0);
    expect(h.view.goTo).toHaveBeenCalledWith(tuesday.cfi);
  });

  // Another device reads on while the book is open here.
  test('follows the answer to a push once its article is here', async () => {
    h.state.syncedConfigs = [{ bookHash: 'h1', location: monday.cfi, updatedAt: 900 }];
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await flushAutoSync();
    const [pulls, pushes] = [pullCallCount(), pushCallCount()];
    expect(pushes).toBe(1);

    let finish!: (shown: boolean) => void;
    h.showFeedUpdate.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    h.awaitsFeedUpdate.mockReturnValueOnce(true);
    h.state.syncedConfigs = readTuesday;
    rerender();
    await advance(60_000);
    expect(h.view.goTo).not.toHaveBeenCalled();
    expect(pushCallCount()).toBe(pushes);

    // A late answer to an earlier push doesn't end the wait.
    h.state.syncedConfigs = [{ bookHash: 'h1', location: monday.cfi, updatedAt: 1500 }];
    rerender();
    await flushAutoSync();
    h.state.progress = { location: 'next-page' };
    rerender();
    await flushAutoSync();
    expect(pushCallCount()).toBe(pushes);

    bookDoc.sections = [monday, tuesday];
    finish(true);
    await advance(0);
    expect(pullCallCount()).toBe(pulls + 1);
    h.state.syncedConfigs = [...readTuesday];
    rerender();
    await advance(0);
    expect(h.view.goTo).toHaveBeenCalledWith(tuesday.cfi);
  });

  test('goes there though no pull answers any more, before anything is pushed', async () => {
    h.showFeedUpdate.mockImplementation(async () => {
      bookDoc.sections = [monday, tuesday];
      return true;
    });
    h.awaitsFeedUpdate.mockReturnValueOnce(true);
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await advance(0);
    bookDoc.sections = [monday];
    h.state.syncedConfigs = readTuesday;
    rerender();
    // Every retry there is.
    for (const wait of [2000, 5000, 11_000]) await advance(wait);
    expect(pushCallCount()).toBe(0);
    expect(h.view.goTo).toHaveBeenCalledWith(tuesday.cfi);
  });

  test('leaves the rest to the new viewer when the book loads again', async () => {
    h.showFeedUpdate.mockResolvedValue(false);
    h.awaitsFeedUpdate.mockReturnValueOnce(true);
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await advance(0);
    h.state.syncedConfigs = readTuesday;
    rerender();
    await advance(2000);
    expect(pullCallCount()).toBe(1);
    expect(pushCallCount()).toBe(0);
  });

  // A new device opens on what the feed lists. Then the articles that another
  // one synced go in before those, and the book loads again.
  const loadAgainWithTuesday = async (location: string) => {
    const wednesday = article('wednesday');
    h.state.bookDoc = bookDoc = { sections: [wednesday, article('thursday')] };
    // Opening it stamps a config that has no place yet.
    h.config.location = undefined as never;
    h.config.updatedAt = 3000;
    h.state.progress = null;
    h.showFeedUpdate.mockResolvedValue(false);
    h.awaitsFeedUpdate.mockReturnValueOnce(true);
    const first = renderHook(() => useProgressSync('h1-view1'));
    h.config.location = wednesday.cfi;
    h.state.progress = { location: wednesday.cfi };
    first.rerender();
    await advance(0);
    h.config.location = location;
    h.state.progress = { location };
    h.state.syncedConfigs = readTuesday;
    first.rerender();
    await advance(2000);
    first.unmount();

    bookDoc.sections = [tuesday, ...bookDoc.sections];
    h.showFeedUpdate.mockResolvedValue(true);
    h.state.syncedConfigs = null;
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await advance(0);
    h.state.syncedConfigs = [...readTuesday];
    rerender();
    await advance(0);
  };

  test('goes back to the place of the other device from a first page no one moved from', async () => {
    await loadAgainWithTuesday(article('wednesday').cfi);
    expect(h.view.goTo).toHaveBeenCalledWith(tuesday.cfi);
  });

  test('stays at the place its reader went to before the book loaded again', async () => {
    await loadAgainWithTuesday(article('thursday').cfi);
    expect(h.view.goTo).not.toHaveBeenCalled();
  });

  test('shows new articles without an account too', async () => {
    const { user } = h;
    h.user = null as never;
    try {
      renderHook(() => useProgressSync('h1-view1'));
      await advance(0);
      expect(h.showFeedUpdate).toHaveBeenCalled();
      expect(h.syncConfigsMock).not.toHaveBeenCalled();
    } finally {
      h.user = user;
    }
  });

  test('stays put for an article no device could send', async () => {
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await advance(0);
    h.state.syncedConfigs = readTuesday;
    rerender();
    await advance(0);
    expect(h.view.goTo).not.toHaveBeenCalled();
    // And what is read here from now on is sent as ever.
    await flushAutoSync();
    const pushes = pushCallCount();
    h.state.progress = { location: 'next-page' };
    rerender();
    await flushAutoSync();
    expect(pushCallCount()).toBe(pushes + 1);
  });
});

describe('a feed purged on another device (#9348)', () => {
  beforeEach(() => {
    h.book.url = buildFeedBookUrl('https://example.org/feed.xml');
  });

  // What purgeCloudBookData leaves in the cloud.
  const purged = { bookHash: 'h1', location: null, xpointer: null, progress: null };

  test('starts over instead of bringing the old position back', async () => {
    h.state.syncedConfigs = [{ ...purged, updatedAt: 3000 }];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);
    expect(h.view.goToFraction).toHaveBeenCalledWith(0);
  });

  test.each([
    ['read here since the purge', { ...purged, updatedAt: 500 }],
    ['a row with a position', { ...purged, progress: [2, 100], updatedAt: 3000 }],
  ])('keeps the position: %s', async (_name, row) => {
    h.state.syncedConfigs = [row];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);
    expect(h.view.goToFraction).not.toHaveBeenCalled();
  });
});

describe('useProgressSync — duplicate copies (#7092)', () => {
  const exact = (updatedAt = 2000) => ({
    bookHash: 'h1',
    metaHash: 'm1',
    location: 'exact-location',
    progress: [10, 100],
    updatedAt,
  });
  const sibling = (updatedAt: number, current = 60) => ({
    bookHash: 'h2',
    metaHash: 'm1',
    location: 'sibling-location',
    progress: [current, 100],
    updatedAt,
  });

  test.each([
    1999, 2000,
  ])('ignores a sibling no newer than this file’s cloud save (%i)', async (updatedAt) => {
    h.state.syncedConfigs = [sibling(updatedAt), exact()];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    expect(h.view.goToFraction).not.toHaveBeenCalled();
  });

  test('ignores a sibling older than a local save even when it beats the cloud save', async () => {
    h.state.syncedConfigs = [exact(500), sibling(999)];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    expect(h.view.goToFraction).not.toHaveBeenCalled();
  });

  test('an old furthest copy does not mask a more recent eligible copy', async () => {
    h.state.syncedConfigs = [sibling(1500, 90), sibling(3000, 40), exact()];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    expect(h.view.goToFraction).toHaveBeenCalledWith(0.4);
    expect(h.view.goTo).not.toHaveBeenCalled();
  });

  test('still restores a newer sibling by fraction on a first open', async () => {
    h.state.syncedConfigs = [sibling(3000)];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    expect(h.view.goToFraction).toHaveBeenCalledWith(0.6);
    expect(h.view.goTo).not.toHaveBeenCalled();
  });

  test('an initial-page autosave does not block a slow first sibling pull', async () => {
    h.config.updatedAt = 0;
    h.state.syncedConfigs = null;
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await advance(2000);

    // Autosave stamps the unchanged initial page while the pull is pending.
    h.config.updatedAt = 4000;
    h.state.syncedConfigs = [sibling(3000)];
    rerender();
    await advance(0);

    expect(h.view.goToFraction).toHaveBeenCalledWith(0.6);
  });

  test('direction detection before the first relocation does not block sibling recovery', async () => {
    h.config.location = '';
    h.config.updatedAt = 0;
    h.state.progress = null;
    h.state.syncedConfigs = null;
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));

    // docLoadHandler detects RTL/vertical writing before the first relocate.
    h.config.updatedAt = 4000;
    h.config.location = 'cfi-start';
    h.state.progress = { location: 'cfi-start', fraction: 0.01 };
    rerender();
    await advance(0);

    h.state.syncedConfigs = [sibling(3000)];
    rerender();
    await advance(0);

    expect(h.view.goToFraction).toHaveBeenCalledWith(0.6);
  });

  test('the fresh-copy exception expires after the first response', async () => {
    h.config.updatedAt = 0;
    h.state.syncedConfigs = null;
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    h.config.updatedAt = 4000;
    h.state.syncedConfigs = [];
    rerender();
    await advance(0);

    await act(async () => {
      for (const listener of h.eventListeners.get('sync-book-progress') ?? []) {
        await listener(new CustomEvent('sync-book-progress', { detail: { bookKey: 'h1-view1' } }));
      }
    });
    h.state.syncedConfigs = [sibling(3000)];
    rerender();
    await advance(0);

    expect(h.view.goToFraction).not.toHaveBeenCalled();
  });

  test('a saved move during the first pull still rejects an older sibling', async () => {
    h.config.updatedAt = 0;
    h.state.syncedConfigs = null;
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await advance(2000);

    h.config.location = 'user-destination';
    h.config.updatedAt = 4000;
    h.state.progress = { location: 'user-destination', fraction: 0.1 };
    h.state.syncedConfigs = [sibling(3000)];
    rerender();
    await advance(0);

    expect(h.view.goToFraction).not.toHaveBeenCalled();
  });

  test('returning to the initial location does not revive the first-pull exception', async () => {
    h.config.updatedAt = 0;
    h.state.syncedConfigs = null;
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));

    h.config.location = 'user-destination';
    h.config.updatedAt = 4000;
    h.state.progress = { location: 'user-destination', fraction: 0.1 };
    rerender();
    await advance(0);

    h.config.location = 'cfi-loc';
    h.config.updatedAt = 5000;
    h.state.progress = { location: 'cfi-loc', fraction: 0.05 };
    h.state.syncedConfigs = [sibling(3000)];
    rerender();
    await advance(0);

    expect(h.view.goToFraction).not.toHaveBeenCalled();
  });

  test('a slow first pull still respects an exact cloud purge', async () => {
    h.config.updatedAt = 0;
    h.state.syncedConfigs = null;
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await advance(2000);

    h.config.updatedAt = 5000;
    h.state.syncedConfigs = [{ ...exact(4000), location: null, progress: null }, sibling(3000)];
    rerender();
    await advance(0);

    expect(h.view.goToFraction).not.toHaveBeenCalled();
  });

  test('still applies the exact file’s forward location when a stale sibling is further', async () => {
    h.cfiCompareMock.mockReturnValue(-1);
    h.state.syncedConfigs = [sibling(1500, 90), exact()];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    expect(h.view.goTo).toHaveBeenCalledWith('exact-location');
    expect(h.view.goToFraction).not.toHaveBeenCalled();
  });

  test('a purged cloud position is not restored from an older copy', async () => {
    h.state.syncedConfigs = [{ ...exact(4000), location: null, progress: null }, sibling(3000)];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    expect(h.view.goToFraction).not.toHaveBeenCalled();
    expect(h.view.goTo).not.toHaveBeenCalled();
  });

  test('does not move backward for a newer sibling', async () => {
    h.state.progress = { location: 'cfi-loc', fraction: 0.8 };
    h.state.syncedConfigs = [sibling(3000), exact()];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    expect(h.view.goToFraction).not.toHaveBeenCalled();
  });
});

// Issue #5625. The Readest KOReader plugin pushes `progress` + `xpointer` and
// never a `location`, so the CREngine XPointer is the ONLY precise handle on
// the remote position. When converting it throws — a chapter whose XHTML isn't
// well-formed used to make `createDocument()` hand back a body-less
// `parsererror` document — the rejection escaped `applyRemoteProgress`
// entirely: the reader stayed put, the proofread merge never ran, and the
// debounced auto-push then overwrote the newer Kobo position with the older
// local one.
describe('useProgressSync — KOReader-origin config (#5625)', () => {
  // [current, total] as CREngine paginates it, matching the reported payload.
  const KO_PROGRESS: [number, number] = [176, 411];
  const koConfig = (extra: Record<string, unknown> = {}) => ({
    bookHash: 'h1',
    metaHash: 'm1',
    progress: KO_PROGRESS,
    xpointer: '/body/DocFragment[14]/body/p[45]/text().0',
    updatedAt: 3000,
    ...extra,
  });

  beforeEach(() => {
    h.book.format = 'EPUB';
    h.state.progress = { location: 'cfi-loc', fraction: 0.05 };
  });

  // #5980: the XPointer's own DocFragment picks the section. CREngine's
  // [page, total] is its own pagination and is never comparable to foliate's
  // byte-size section table, so it must not reach the converter at all — it
  // survives only as the last-resort target below when conversion fails.
  test('never feeds the KOReader page fraction into the converter', async () => {
    h.state.syncedConfigs = [koConfig()];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    expect(h.getCFIFromXPointerMock).toHaveBeenCalledTimes(1);
    expect(h.getCFIFromXPointerMock.mock.calls[0]!).toHaveLength(4);
  });

  test('has no fraction fallback when the remote config carries its own CFI', async () => {
    // A Readest-origin config: its [page, total] is foliate's pagination, and
    // its own CFI is the precise handle, so a failed XPointer conversion must
    // not trigger an approximate jump.
    h.getCFIFromXPointerMock.mockRejectedValue(new Error('Failed to convert XPointer'));
    h.state.syncedConfigs = [koConfig({ location: 'epubcfi(/6/24!/4/20/1:58)' })];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    expect(h.view.goToFraction).not.toHaveBeenCalled();
  });

  test('a failed XPointer conversion still lets the rest of the pull run', async () => {
    h.getCFIFromXPointerMock.mockRejectedValue(new Error('Failed to convert XPointer'));
    h.state.viewSettings = {
      proofreadRules: [{ id: 'local', scope: 'book', pattern: 'a', updatedAt: 100 }],
    };
    h.state.syncedConfigs = [
      koConfig({
        viewSettings: {
          proofreadRules: [{ id: 'remote', scope: 'book', pattern: 'b', updatedAt: 200 }],
        },
      }),
    ];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    // The throw used to reject applyRemoteProgress before this point.
    expect(h.setViewSettingsMock).toHaveBeenCalledTimes(1);
  });

  // #5980: the koplugin's [page, total] is CREngine's own pagination. Jumping
  // by it is a guess that routinely lands in the wrong chapter, and a wrong
  // sync is worse than no sync. #5625's real damage was the auto-push
  // overwriting the newer remote position; the pull continuing (config merge,
  // proofread merge) is what prevents that, not moving the reader.
  test('does not jump by the reported fraction when the XPointer cannot be converted', async () => {
    h.getCFIFromXPointerMock.mockRejectedValue(new Error('Failed to convert XPointer'));
    h.state.syncedConfigs = [koConfig()];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    expect(h.view.goToFraction).not.toHaveBeenCalled();
    expect(h.view.goTo).not.toHaveBeenCalled();
  });

  test('jumps to the converted CFI and never to a fraction', async () => {
    h.getCFIFromXPointerMock.mockResolvedValue('epubcfi(/6/30!/4/90/1:0)');
    h.cfiCompareMock.mockReturnValue(-1);
    h.state.syncedConfigs = [koConfig()];
    renderHook(() => useProgressSync('h1-view1'));
    await advance(0);

    expect(h.view.goTo).toHaveBeenCalledWith('epubcfi(/6/30!/4/90/1:0)');
    expect(h.view.goToFraction).not.toHaveBeenCalled();
  });
});

// #8129: a reader left open at an earlier page while another device reads on.
describe('a stale open reader', () => {
  const pushedConfig = () =>
    (h.syncConfigsMock.mock.calls.findLast((c) => (c as unknown[])[3] === 'push') as unknown[])[0];

  test('sends the cloud revision it last saw with its push', async () => {
    h.state.syncedConfigs = [{ bookHash: 'h1', location: 'cfi-loc', updatedAt: 900 }];
    renderHook(() => useProgressSync('h1-view1'));
    await flushAutoSync();

    expect(pushedConfig()).toEqual([expect.objectContaining({ baseUpdatedAts: [900] })]);
  });

  test('sends an empty list when it has seen no cloud row, so a row saved since is kept', async () => {
    renderHook(() => useProgressSync('h1-view1'));
    await flushAutoSync();

    expect(pushedConfig()).toEqual([expect.objectContaining({ baseUpdatedAts: [] })]);
  });

  test('moves to the newer position the server kept instead of its page turn', async () => {
    // The page turn here (t=2000) is newer than the other device's save (t=1500).
    h.config.updatedAt = 2000;
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await flushAutoSync();
    expect(pushCallCount()).toBe(1);

    h.cfiCompareMock.mockReturnValue(-1);
    h.state.syncedConfigs = [{ bookHash: 'h1', location: 'remote-ahead', updatedAt: 1500 }];
    rerender();
    await advance(0);
    expect(h.view.goTo).toHaveBeenCalledWith('remote-ahead');

    // The next push builds on the row it moved to. Its own refused push stays
    // listed: the server can only hold that row if this reader wrote it.
    h.state.progress = { location: 'remote-ahead' };
    rerender();
    await flushAutoSync();
    expect(pushedConfig()).toEqual([expect.objectContaining({ baseUpdatedAts: [1500, 2000] })]);
  });

  test('sends its own move again when another device only re-saved the cloud position', async () => {
    // Another device opened the book at the spot this reader last saw and saved
    // it again. A move made here since (a deliberate rewind, say) still wins.
    h.state.syncedConfigs = [{ bookHash: 'h1', location: 'cfi-seen', updatedAt: 900 }];
    h.config.location = 'cfi-rewound';
    h.config.updatedAt = 2000;
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await flushAutoSync();
    expect(pushCallCount()).toBe(1);

    h.cfiCompareMock.mockImplementation((a, b) => (a === 'cfi-seen' || a === b ? 0 : -1));
    const resaved = { bookHash: 'h1', location: 'cfi-seen-resaved', updatedAt: 1500 };
    h.state.syncedConfigs = [resaved];
    rerender();
    await advance(0);
    expect(h.view.goTo).not.toHaveBeenCalled();

    await flushAutoSync();
    expect(pushCallCount()).toBe(2);
    expect(pushedConfig()).toEqual([
      expect.objectContaining({ location: 'cfi-rewound', baseUpdatedAts: [1500, 2000] }),
    ]);

    // useSync hands the last reply out again whenever `syncing` flips, a failed
    // push included. The same row must not start another push.
    h.state.syncedConfigs = [{ ...resaved }];
    rerender();
    await flushAutoSync();
    expect(pushCallCount()).toBe(2);
  });

  test('takes the characters another device set up on the page it was left at', async () => {
    // Setting them up turns no page, so there is no position to follow, and
    // this reader's next push would have put its own settings over them.
    h.state.syncedConfigs = [{ bookHash: 'h1', location: 'cfi-seen', updatedAt: 900 }];
    h.config.updatedAt = 2000;
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await flushAutoSync();
    const ttsRoles = { enabled: true, characters: [], updatedAt: 1400 };
    h.state.syncedConfigs = [
      { bookHash: 'h1', location: 'cfi-seen', updatedAt: 1500, viewSettings: { ttsRoles } },
    ];
    rerender();
    await advance(0);
    expect(h.setViewSettingsMock).toHaveBeenCalledExactlyOnceWith(
      'h1-view1',
      expect.objectContaining({ ttsRoles }),
    );
    expect(h.view.goTo).not.toHaveBeenCalled();
  });

  test('a push lists its own pushes not yet answered, so they never refuse each other', async () => {
    // This covers a close or a rewind made while an earlier push is in flight:
    // once that push lands, the server still takes this one.
    h.state.syncedConfigs = [{ bookHash: 'h1', location: 'cfi-loc', updatedAt: 900 }];
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await flushAutoSync();

    h.config.location = 'cfi-rewound';
    h.config.updatedAt = 3000;
    h.state.progress = { location: 'cfi-rewound' };
    rerender();
    await flushAutoSync();
    expect(pushCallCount()).toBe(2);
    expect(pushedConfig()).toEqual([
      expect.objectContaining({ location: 'cfi-rewound', baseUpdatedAts: [900, 1000] }),
    ]);

    // Then the first push's own row comes back. It is further on, but not news.
    h.cfiCompareMock.mockReturnValue(-1);
    h.state.syncedConfigs = [{ bookHash: 'h1', location: 'cfi-loc', updatedAt: 1000 }];
    rerender();
    await flushAutoSync();
    expect(h.view.goTo).not.toHaveBeenCalled();
    expect(pushCallCount()).toBe(2);
  });

  test('a late reply older than the row it already has changes nothing', async () => {
    h.state.syncedConfigs = [{ bookHash: 'h1', location: 'cfi-loc', updatedAt: 900 }];
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await flushAutoSync();

    // Another device read on (t=2000), and this reader follows it.
    h.cfiCompareMock.mockReturnValue(-1);
    h.state.syncedConfigs = [{ bookHash: 'h1', location: 'cfi-remote', updatedAt: 2000 }];
    rerender();
    await advance(0);
    expect(h.view.goTo).toHaveBeenCalledTimes(1);

    // The reply to its own push at t=1000 lands after that.
    h.state.syncedConfigs = [{ bookHash: 'h1', location: 'cfi-loc', updatedAt: 1000 }];
    rerender();
    await flushAutoSync();
    expect(pushCallCount()).toBe(1);

    // A rewind now still builds on t=2000, so the server takes it.
    h.config.location = 'cfi-rewound';
    h.config.updatedAt = 3000;
    h.state.progress = { location: 'cfi-rewound' };
    rerender();
    await flushAutoSync();
    expect(pushedConfig()).toEqual([expect.objectContaining({ baseUpdatedAts: [2000, 1000] })]);
    expect(h.view.goTo).toHaveBeenCalledTimes(1);
  });

  test('keeps its last pushes on the list, so two that commit in reverse order do not lock it out', async () => {
    h.state.syncedConfigs = [{ bookHash: 'h1', location: 'cfi-loc', updatedAt: 900 }];
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await flushAutoSync();
    h.config.updatedAt = 3000;
    h.state.progress = { location: 'cfi-loc-next' };
    rerender();
    await flushAutoSync();

    // The server read both pushes before writing either and kept t=1000. The
    // reply for t=3000 came back first; the one for t=1000 is older, ignored.
    h.state.syncedConfigs = [{ bookHash: 'h1', location: 'cfi-loc-next', updatedAt: 3000 }];
    rerender();
    await advance(0);
    h.state.syncedConfigs = [{ bookHash: 'h1', location: 'cfi-loc', updatedAt: 1000 }];
    rerender();
    await advance(0);

    // The next move still lists t=1000, so the server takes it.
    h.config.updatedAt = 4000;
    h.state.progress = { location: 'cfi-loc-later' };
    rerender();
    await flushAutoSync();
    expect(pushedConfig()).toEqual([expect.objectContaining({ baseUpdatedAts: [1000, 3000] })]);
  });

  test('leaves the reader alone when the server saved its push', async () => {
    const { rerender } = renderHook(() => useProgressSync('h1-view1'));
    await flushAutoSync();

    h.cfiCompareMock.mockReturnValue(-1);
    h.state.syncedConfigs = [{ bookHash: 'h1', location: 'cfi-loc-saved', updatedAt: 1000 }];
    rerender();
    await advance(0);
    expect(h.view.goTo).not.toHaveBeenCalled();
  });
});
