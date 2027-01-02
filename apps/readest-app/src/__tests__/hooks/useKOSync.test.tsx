// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { Book } from '@/types/book';
import type { KOSyncSettings } from '@/types/settings';

const KOSYNC_PUSH_DEBOUNCE_MS = 5000;

const h = vi.hoisted(() => {
  // A KOReader native position (CREngine XPointer). On iOS this frequently
  // fails to convert to a local CFI (Bug A), which is what triggers #5065.
  const XPOINTER = '/body/DocFragment[326]/body/div/p[3]/text().0';

  const makeStore = <T,>(state: T) => {
    const fn = <R,>(selector?: (s: T) => R) => (selector ? selector(state) : state) as R | T;
    (fn as unknown as { getState: () => T }).getState = () => state;
    return fn as {
      (): T;
      <R>(selector: (s: T) => R): R;
      getState: () => T;
    };
  };

  const goTo = vi.fn();
  const goToFraction = vi.fn();
  const view = {
    goTo,
    goToFraction,
    select: vi.fn(),
    renderer: { primaryIndex: 0, getContents: () => [{ index: 0, doc: {} }] },
    getCFIProgress: vi.fn(async () => ({ fraction: 0.6 })),
  };

  const book = {
    hash: 'h1',
    title: 'Old title',
    originalFilename: '',
    format: 'EPUB' as string,
    updatedAt: 1,
  };
  const bookDoc = {};

  return {
    makeStore,
    goTo,
    goToFraction,
    view,
    book,
    bookDoc,
    XPOINTER,
    // Mutated per-test.
    settings: {
      kosync: {
        enabled: true,
        username: 'user',
        userkey: 'key',
        strategy: 'prompt' as string,
        checksumMethod: 'binary' as string,
        deviceId: 'this-device',
      },
    },
    // Local reading position (reflowable): (13+1)/100 = 0.14.
    localProgress: {
      location: 'epubcfi(/6/4!/4/2/2)',
      sectionLabel: 'Chapter 9',
      pageinfo: { current: 13, total: 100 },
      section: { current: 0, total: 0 },
    } as Record<string, unknown> | null,
    // No `location` by default: nothing has been read in this book on this
    // device. Tests that model a device with a position of its own set one.
    config: { updatedAt: 1, xpointer: '', location: undefined } as {
      updatedAt: number;
      xpointer?: string;
      location?: string;
      positionTime?: { location: string; at: number };
    },
    // Remote payload returned by the server on GET.
    remote: {
      progress: XPOINTER,
      percentage: 0.14, // deliberately equal to local → the #5065 trap
      timestamp: Math.floor(Date.now() / 1000) + 10_000, // newer than local
      device_id: 'other-device',
    } as Record<string, unknown>,
    // Whether the XPointer→CFI conversion succeeds.
    cfiResolves: true,
    getProgressMock: vi.fn(),
    updateProgressMock: vi.fn(async (..._args: unknown[]): Promise<boolean | void> => {}),
    clientError: null as string | null,
    eventListeners: new Map<string, Set<(e: CustomEvent) => void>>(),
    // Captured useWindowActiveChanged callback — lets tests simulate the
    // window losing/regaining visibility (e.g. a system dictionary popup).
    activeCallback: null as ((isActive: boolean) => void) | null,
  };
});

// The context hands out one appService, as the app does: a new one per
// render would rebuild the push debounce on every relocate.
vi.mock('@/context/EnvContext', () => {
  const env = { appService: { isDesktopApp: false } };
  return { useEnv: () => env };
});

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string, params?: Record<string, unknown>) =>
    s.replace(/\{\{(\w+)\}\}/g, (m, k: string) =>
      params?.[k] !== undefined ? String(params[k]) : m,
    ),
}));

vi.mock('@/app/reader/hooks/useWindowActiveChanged', () => ({
  useWindowActiveChanged: (cb: (isActive: boolean) => void) => {
    h.activeCallback = cb;
  },
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: h.makeStore({ settings: h.settings }),
}));

vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => h.localProgress,
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: h.makeStore({
    getProgress: () => h.localProgress,
    getView: () => h.view,
    getViewState: () => ({ previewMode: false }),
  }),
}));

vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: h.makeStore({
    getBookData: () => ({
      book: h.book,
      bookDoc: h.bookDoc,
      config: h.config,
      isFixedLayout: h.book.format === 'PDF',
    }),
    getConfig: () => h.config,
    setConfig: (_key: string, patch: Record<string, unknown>) => Object.assign(h.config, patch),
  }),
}));

vi.mock('@/utils/cfi', () => ({
  isMalformedLocationCfi: vi.fn(() => false),
}));

vi.mock('@/utils/xcfi', () => ({
  getCFIFromXPointer: vi.fn(() => {
    // Throw synchronously to model an iOS conversion failure without leaving a
    // floating rejected promise for vitest to flag.
    if (!h.cfiResolves) throw new Error('XPointer could not be resolved (iOS)');
    return Promise.resolve('epubcfi(/6/650!/4/2/6)');
  }),
  getXPointerFromCFI: vi.fn(() => Promise.resolve({ xpointer: h.XPOINTER })),
}));

vi.mock('@/services/sync/KOSyncClient', async (importOriginal) => {
  const { KOSyncClient } = await importOriginal<typeof import('@/services/sync/KOSyncClient')>();
  return {
    KOSyncClient: class {
      private client: InstanceType<typeof KOSyncClient>;
      constructor(config: KOSyncSettings) {
        this.client = new KOSyncClient({ ...config, serverUrl: 'https://sync.example.com' });
      }
      getDocumentDigest(book: Book) {
        return this.client.getDocumentDigest(book);
      }
      getProgress() {
        return h.getProgressMock();
      }
      updateProgress(...args: unknown[]) {
        return h.updateProgressMock(...args);
      }
      get lastError() {
        return h.clientError;
      }
    },
  };
});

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
    dispatch: () => {},
  },
}));

import { useKOSync, type KosyncProgressProvider } from '@/app/reader/hooks/useKOSync';
import { readFlowState } from '@/services/sync/dataFlow/log';
import { createBookSyncStore } from '@/store/bookSyncStore';
import { useSettingsStore } from '@/store/settingsStore';
import { isMalformedLocationCfi } from '@/utils/cfi';
import { getCFIFromXPointer, getXPointerFromCFI } from '@/utils/xcfi';

const flushMicrotasks = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

const settle = async () => {
  await act(async () => {
    await flushMicrotasks();
  });
};

const advance = async (ms: number) => {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await flushMicrotasks();
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  h.settings.kosync = {
    enabled: true,
    username: 'user',
    userkey: 'key',
    strategy: 'prompt',
    checksumMethod: 'binary',
    deviceId: 'this-device',
  };
  h.localProgress = {
    location: 'epubcfi(/6/4!/4/2/2)',
    sectionLabel: 'Chapter 9',
    pageinfo: { current: 13, total: 100 },
    section: { current: 0, total: 0 },
  };
  h.config = { updatedAt: 1, xpointer: '', location: undefined };
  h.remote = {
    progress: h.XPOINTER,
    percentage: 0.14,
    timestamp: Math.floor(Date.now() / 1000) + 10_000,
    device_id: 'other-device',
  };
  h.book.title = 'Old title';
  h.book.originalFilename = '';
  h.book.format = 'EPUB';
  Reflect.deleteProperty(h.book, 'metadata');
  h.cfiResolves = true;
  h.clientError = null;
  localStorage.clear();
  h.getProgressMock.mockReset();
  h.getProgressMock.mockResolvedValue(h.remote);
  h.updateProgressMock.mockReset();
  h.goTo.mockClear();
  h.goToFraction.mockClear();
  h.view.select.mockClear();
  h.eventListeners.clear();
  h.activeCallback = null;
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe('useKOSync — changing checksum method (#7118)', () => {
  test('pulls the new identity before allowing automatic pushes', async () => {
    h.getProgressMock.mockResolvedValue(null);
    const { result, rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);
    h.getProgressMock.mockClear();
    h.updateProgressMock.mockClear();
    h.getProgressMock.mockResolvedValue(h.remote);

    h.settings.kosync = { ...h.settings.kosync, checksumMethod: 'filename' };
    rerender();
    await settle();

    expect(h.getProgressMock).toHaveBeenCalledTimes(1);
    expect(result.current.syncState).toBe('conflict');
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);
    expect(h.updateProgressMock).not.toHaveBeenCalled();
  });

  test('ignores an old empty response after the new identity reports a conflict', async () => {
    let finishOldPull!: (value: null) => void;
    h.getProgressMock.mockImplementationOnce(
      () => new Promise<null>((resolve) => (finishOldPull = resolve)),
    );
    const { result, rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    h.settings.kosync = { ...h.settings.kosync, checksumMethod: 'filename' };
    rerender();
    await settle();
    expect(result.current.syncState).toBe('conflict');

    finishOldPull(null);
    await settle();
    expect(result.current.syncState).toBe('conflict');
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);
    expect(h.updateProgressMock).not.toHaveBeenCalled();
  });

  test('ignores old conflict calculations after switching checksum method', async () => {
    let finishOldPreview!: (value: { fraction: number }) => void;
    h.view.getCFIProgress.mockImplementationOnce(
      () => new Promise<{ fraction: number }>((resolve) => (finishOldPreview = resolve)),
    );
    const { result, rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    const newRemote = { ...h.remote, timestamp: 12345 };
    h.getProgressMock.mockResolvedValue(newRemote);
    h.settings.kosync = { ...h.settings.kosync, checksumMethod: 'filename' };
    rerender();
    await settle();
    expect(result.current.conflictDetails?.remote.timestamp).toBe(12345);

    finishOldPreview({ fraction: 0.6 });
    await settle();
    expect(result.current.conflictDetails?.remote.timestamp).toBe(12345);
    expect(result.current.syncState).toBe('conflict');
  });

  test('does not navigate to an old identity after its conversion finishes', async () => {
    h.settings.kosync.strategy = 'silent';
    let finishOldConversion!: (value: string) => void;
    vi.mocked(getCFIFromXPointer).mockImplementationOnce(
      () => new Promise<string>((resolve) => (finishOldConversion = resolve)),
    );
    const { result, rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    h.getProgressMock.mockResolvedValue(null);
    h.settings.kosync = { ...h.settings.kosync, checksumMethod: 'filename' };
    rerender();
    await settle();
    expect(result.current.syncState).toBe('synced');

    finishOldConversion('epubcfi(/6/650!/4/2/6)');
    await settle();
    expect(h.goTo).not.toHaveBeenCalled();
    expect(result.current.syncState).toBe('synced');
  });

  test('does not upload an old identity after its conversion finishes', async () => {
    h.getProgressMock.mockResolvedValueOnce(null);
    let finishOldConversion!: (value: { xpointer: string }) => void;
    vi.mocked(getXPointerFromCFI).mockImplementationOnce(
      () => new Promise<{ xpointer: string }>((resolve) => (finishOldConversion = resolve)),
    );
    const { result, rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);

    h.settings.kosync = { ...h.settings.kosync, checksumMethod: 'filename' };
    rerender();
    await settle();
    expect(result.current.syncState).toBe('conflict');

    finishOldConversion({ xpointer: h.XPOINTER });
    await settle();
    expect(h.config.xpointer).toBe('');
    expect(h.updateProgressMock).not.toHaveBeenCalled();
  });

  test('does not apply a pending remote conflict resolution after switching methods', async () => {
    const { result, rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    let finishOldConversion!: (value: string) => void;
    vi.mocked(getCFIFromXPointer).mockImplementationOnce(
      () => new Promise<string>((resolve) => (finishOldConversion = resolve)),
    );
    let resolution!: Promise<void>;
    act(() => {
      resolution = result.current.resolveWithRemote();
    });

    h.settings.kosync = { ...h.settings.kosync, checksumMethod: 'filename' };
    rerender();
    await settle();
    expect(result.current.syncState).toBe('conflict');

    await act(async () => {
      finishOldConversion('epubcfi(/6/650!/4/2/6)');
      await resolution;
    });
    expect(h.goTo).not.toHaveBeenCalled();
    expect(result.current.syncState).toBe('conflict');
    expect(result.current.conflictDetails).not.toBeNull();
  });

  test('waits for an active upload before pulling the new checksum identity', async () => {
    h.getProgressMock.mockResolvedValueOnce(null);
    let finishUpload!: () => void;
    h.updateProgressMock.mockImplementationOnce(
      () => new Promise<void>((resolve) => (finishUpload = resolve)),
    );
    const { result, rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);
    expect(h.updateProgressMock).toHaveBeenCalledTimes(1);
    h.getProgressMock.mockClear();

    h.settings.kosync = { ...h.settings.kosync, checksumMethod: 'filename' };
    rerender();
    await settle();
    expect(result.current.syncState).toBe('checking');
    expect(h.getProgressMock).not.toHaveBeenCalled();

    finishUpload();
    await settle();
    expect(h.getProgressMock).toHaveBeenCalledTimes(1);
    expect(result.current.syncState).toBe('conflict');
  });

  test('serializes uploads and discards a queued upload after switching methods', async () => {
    h.getProgressMock.mockResolvedValueOnce(null);
    let finishUpload!: () => void;
    h.updateProgressMock.mockImplementationOnce(
      () => new Promise<void>((resolve) => (finishUpload = resolve)),
    );
    const { result, rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);
    act(() => {
      result.current.pushProgress();
      result.current.pushProgress.flush();
    });
    await settle();
    expect(h.updateProgressMock).toHaveBeenCalledTimes(1);

    h.settings.kosync = { ...h.settings.kosync, checksumMethod: 'filename' };
    rerender();
    await settle();
    finishUpload();
    await settle();
    expect(h.updateProgressMock).toHaveBeenCalledTimes(1);
    expect(result.current.syncState).toBe('conflict');
  });

  test('pulls a renamed legacy book before automatic uploads resume', async () => {
    h.settings.kosync.checksumMethod = 'filename';
    h.getProgressMock.mockResolvedValueOnce(null);
    const { result, rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    h.getProgressMock.mockClear();
    h.updateProgressMock.mockClear();

    h.book.title = 'New title';
    rerender();
    await settle();
    expect(h.getProgressMock).toHaveBeenCalledTimes(1);
    expect(result.current.syncState).toBe('conflict');
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);
    expect(h.updateProgressMock).not.toHaveBeenCalled();
  });

  test("pulls again under a book's own file name once it is set", async () => {
    h.settings.kosync.checksumMethod = 'filename';
    h.book.originalFilename = 'Server name.epub';
    const { result, rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    h.getProgressMock.mockClear();

    Object.assign(h.book, { metadata: { kosyncFilename: 'Author - Title.epub' } });
    rerender();
    await settle();
    expect(h.getProgressMock).toHaveBeenCalledTimes(1);
    expect(result.current.syncState).toBe('conflict');
  });

  test('discards an old title response after the renamed book reaches conflict', async () => {
    h.settings.kosync.checksumMethod = 'filename';
    let finishOldPull!: (value: null) => void;
    h.getProgressMock.mockImplementationOnce(
      () => new Promise<null>((resolve) => (finishOldPull = resolve)),
    );
    const { result, rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    h.book.title = 'New title';
    rerender();
    await settle();
    expect(result.current.syncState).toBe('conflict');
    finishOldPull(null);
    await settle();
    expect(result.current.syncState).toBe('conflict');
  });

  test.each([
    'binary',
    'filename',
  ])('does not repull on title edits with a stable %s digest', async (method) => {
    h.settings.kosync.checksumMethod = method;
    h.book.originalFilename = 'Original.epub';
    const { rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    h.getProgressMock.mockClear();
    h.book.title = 'New title';
    rerender();
    await settle();
    expect(h.getProgressMock).not.toHaveBeenCalled();
  });

  test('does not repull when unrelated settings change', async () => {
    h.getProgressMock.mockResolvedValue(null);
    const { rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    h.getProgressMock.mockClear();

    h.settings.kosync = { ...h.settings.kosync, enabled: false };
    rerender();
    await settle();

    expect(h.getProgressMock).not.toHaveBeenCalled();
  });

  test('does not reuse a conflict resolution from the previous checksum identity', async () => {
    const { result, rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    await act(async () => {
      result.current.resolveWithLocal();
      await flushMicrotasks();
    });
    h.getProgressMock.mockClear();
    h.updateProgressMock.mockClear();

    h.settings.kosync = { ...h.settings.kosync, checksumMethod: 'filename' };
    rerender();
    await settle();

    expect(h.getProgressMock).toHaveBeenCalledTimes(1);
    expect(result.current.syncState).toBe('conflict');
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);
    expect(h.updateProgressMock).not.toHaveBeenCalled();
  });
});

describe('useKOSync — applying a newer remote position (#5065)', () => {
  test('applies the newer remote position on open (silent strategy)', async () => {
    h.settings.kosync.strategy = 'silent';
    renderHook(() => useKOSync('h1-view1'));
    await settle();

    // The remote XPointer resolves to a CFI and the reader jumps to it.
    expect(h.getProgressMock).toHaveBeenCalled();
    expect(h.goTo).toHaveBeenCalledWith('epubcfi(/6/650!/4/2/6)');
  });
});

describe('useKOSync — no clobbering when the pull is unresolved (#5065)', () => {
  test('does NOT auto-push (PUT) when an XPointer pull cannot be resolved, even if percentages match', async () => {
    // iOS: the XPointer can't be converted to a local CFI, and KOReader's
    // reported percentage coincidentally equals Readest's. Pre-fix this looked
    // like "no conflict" → synced → auto-push overwrote the remote position.
    h.cfiResolves = false;
    const { rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    // Simulate a page turn after the (unresolved) pull.
    h.localProgress = {
      ...(h.localProgress as Record<string, unknown>),
      location: 'epubcfi(/6/4!/4/2/8)',
    };
    rerender();
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);

    // The reader must stay in a conflict state — never silently PUT its stale
    // local position over the remote one.
    expect(h.updateProgressMock).not.toHaveBeenCalled();
  });

  // #5980 review: the 'silent' strategy takes a different branch from 'prompt'
  // and never built a conflict, so `applyRemoteProgress` failing used to fall
  // straight through to setSyncState('synced'). That releases the debounced
  // auto-push, which then PUTs the stale local position over the newer remote
  // XPointer -- the exact #5065 damage, on the path #5065's test didn't cover.
  test('does NOT auto-push (PUT) when a silent pull cannot resolve the XPointer', async () => {
    h.settings.kosync.strategy = 'silent';
    h.cfiResolves = false;
    const { rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    // The reader must not have moved, and a later page turn must not push.
    expect(h.goTo).not.toHaveBeenCalled();
    h.localProgress = {
      ...(h.localProgress as Record<string, unknown>),
      location: 'epubcfi(/6/4!/4/2/8)',
    };
    rerender();
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);

    expect(h.updateProgressMock).not.toHaveBeenCalled();
  });

  test('still auto-pushes after a silent pull that DID apply', async () => {
    // Positive control for the branch above: a resolvable XPointer applies,
    // reaches 'synced', and auto-push keeps working.
    h.settings.kosync.strategy = 'silent';
    h.cfiResolves = true;
    const { rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    expect(h.goTo).toHaveBeenCalledWith('epubcfi(/6/650!/4/2/6)');
    h.localProgress = {
      ...(h.localProgress as Record<string, unknown>),
      location: 'epubcfi(/6/4!/4/2/8)',
    };
    rerender();
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);

    expect(h.updateProgressMock).toHaveBeenCalled();
  });

  test('still auto-pushes for a genuine non-conflict (resolved position matches)', async () => {
    // Positive control: when the XPointer resolves to a fraction that matches
    // the local position, there is no conflict and auto-push works normally.
    h.cfiResolves = true;
    h.view.getCFIProgress = vi.fn(async () => ({ fraction: 0.14 }));
    const { rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    h.localProgress = {
      ...(h.localProgress as Record<string, unknown>),
      location: 'epubcfi(/6/4!/4/2/8)',
    };
    rerender();
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);

    expect(h.updateProgressMock).toHaveBeenCalled();
    // Restore for other tests.
    h.view.getCFIProgress = vi.fn(async () => ({ fraction: 0.6 }));
  });
});

describe('useKOSync — no phantom re-prompt after resolving (#5527)', () => {
  test('a report echoed from this same device never prompts, even when its XPointer cannot be resolved', async () => {
    // The server holds what THIS device pushed. Its percentage was computed
    // with the same formula as the local one, so they compare directly; the
    // XPointer round-trip (which can fail or mis-anchor) must not force a
    // conflict the way it does for other-device reports (#5065).
    h.remote = {
      progress: h.XPOINTER,
      percentage: 0.14,
      timestamp: Math.floor(Date.now() / 1000) + 10_000,
      device_id: 'this-device',
    };
    h.getProgressMock.mockResolvedValue(h.remote);
    h.cfiResolves = false;

    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    expect(result.current.syncState).toBe('synced');
    expect(result.current.conflictDetails).toBeNull();
  });

  test('an already-resolved unchanged remote report does not re-prompt on window re-activation', async () => {
    // Genuine conflict on open: remote resolves to 0.6 vs local 0.14.
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    expect(result.current.syncState).toBe('conflict');

    await act(async () => {
      result.current.resolveWithLocal();
      await flushMicrotasks();
    });
    expect(result.current.syncState).toBe('synced');

    // System dictionary popup: window hidden, then visible again. The re-pull
    // still returns the exact report the user just resolved (the resolve-time
    // push may not have landed on the server yet).
    await act(async () => {
      h.activeCallback?.(false);
      await flushMicrotasks();
    });
    await act(async () => {
      h.activeCallback?.(true);
      await flushMicrotasks();
    });

    expect(result.current.syncState).toBe('synced');
    expect(result.current.conflictDetails).toBeNull();
  });

  test('after moving to the KOReader position, a newer report of that spot does not prompt again', async () => {
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    expect(result.current.syncState).toBe('conflict');
    await act(async () => {
      await result.current.resolveWithRemote();
    });
    expect(result.current.syncState).toBe('synced');

    // KOReader sends the same spot again, with a new time and page count.
    h.getProgressMock.mockResolvedValue({
      ...h.remote,
      timestamp: Number(h.remote['timestamp']) + 1,
      percentage: 0.60001,
    });
    await act(async () => {
      h.activeCallback?.(true);
      await flushMicrotasks();
    });

    expect(result.current.syncState).toBe('synced');
    expect(result.current.conflictDetails).toBeNull();
  });

  test('after keeping this device, a newer KOReader report of the same spot prompts again', async () => {
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    expect(result.current.syncState).toBe('conflict');
    await act(async () => {
      result.current.resolveWithLocal();
      await flushMicrotasks();
    });
    expect(result.current.syncState).toBe('synced');

    // This device's position was uploaded, so a KOReader report sent after it
    // is newer, even at the spot the reader turned down: overwriting it would
    // lose where KOReader is now.
    h.getProgressMock.mockResolvedValue({
      ...h.remote,
      timestamp: Number(h.remote['timestamp']) + 1,
    });
    await act(async () => {
      h.activeCallback?.(true);
      await flushMicrotasks();
    });

    expect(result.current.syncState).toBe('conflict');
  });

  test('after a failed jump, the same KOReader spot neither prompts nor uploads, and a changed spot prompts', async () => {
    h.cfiResolves = false;
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    expect(result.current.syncState).toBe('conflict');
    await act(async () => {
      await result.current.resolveWithRemote();
    });
    expect(result.current.conflictDetails).toBeNull();

    for (const timestamp of [100, 101]) {
      h.getProgressMock.mockResolvedValue({ ...h.remote, timestamp });
      await act(async () => {
        h.activeCallback?.(false);
        h.activeCallback?.(true);
        await flushMicrotasks();
      });
      await advance(KOSYNC_PUSH_DEBOUNCE_MS);
      expect(result.current.conflictDetails).toBeNull();
    }
    expect(h.updateProgressMock).not.toHaveBeenCalled();
    expect(h.goTo).not.toHaveBeenCalled();

    h.getProgressMock.mockResolvedValue({
      ...h.remote,
      progress: '/body/DocFragment[326]/body/div/p[10]/text().0',
    });
    await act(async () => {
      h.activeCallback?.(true);
      await flushMicrotasks();
    });
    expect(result.current.syncState).toBe('conflict');
  });

  test('a failed jump to the chosen KOReader position never overwrites it on resume', async () => {
    h.cfiResolves = false;
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    expect(result.current.syncState).toBe('conflict');

    await act(async () => {
      await result.current.resolveWithRemote();
    });
    await act(async () => {
      h.activeCallback?.(true);
      await flushMicrotasks();
    });
    await advance(KOSYNC_PUSH_DEBOUNCE_MS);

    expect(result.current.conflictDetails).toBeNull();
    expect(h.goTo).not.toHaveBeenCalled();
    expect(h.updateProgressMock).not.toHaveBeenCalled();
  });

  test('a choice made while a second resume pull is on its way is not asked again', async () => {
    h.getProgressMock.mockResolvedValue(null);
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    expect(result.current.syncState).toBe('synced');

    // Two quick returns to the tab: both pulls are on their way.
    let answerFirst: (value: unknown) => void = () => {};
    let answerSecond: (value: unknown) => void = () => {};
    h.getProgressMock
      .mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
      .mockReturnValueOnce(new Promise((resolve) => (answerSecond = resolve)));
    await act(async () => {
      h.activeCallback?.(true);
      h.activeCallback?.(true);
      await flushMicrotasks();
    });
    await act(async () => {
      answerFirst(h.remote);
      await flushMicrotasks();
    });
    expect(result.current.syncState).toBe('conflict');
    await act(async () => {
      result.current.resolveWithLocal();
      await flushMicrotasks();
    });

    await act(async () => {
      answerSecond(h.remote);
      await flushMicrotasks();
    });
    expect(result.current.conflictDetails).toBeNull();
    expect(result.current.syncState).toBe('synced');
  });

  test('choosing this device while the jump is on its way keeps that choice', async () => {
    h.cfiResolves = false;
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    expect(result.current.syncState).toBe('conflict');

    await act(async () => {
      const jump = result.current.resolveWithRemote();
      result.current.resolveWithLocal();
      await jump;
    });

    expect(result.current.syncState).toBe('synced');
  });

  test('ignores only an acknowledged push by this reader on resume', async () => {
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    expect(result.current.syncState).toBe('conflict');

    await act(async () => {
      result.current.resolveWithLocal();
      await flushMicrotasks();
    });

    const echo = {
      ...h.remote,
      timestamp: Number(h.remote['timestamp']) + 1,
      device: 'Readest (Android)',
      device_id: 'this-device',
    };
    h.updateProgressMock.mockImplementation(async (_book, progress, percentage) => {
      h.getProgressMock.mockResolvedValue({ ...echo, progress, percentage });
      return true;
    });
    h.localProgress = { ...h.localProgress, pageinfo: { current: 11, total: 100 } };
    await act(async () => {
      h.activeCallback?.(false);
      await flushMicrotasks();
    });
    h.localProgress = { ...h.localProgress, pageinfo: { current: 13, total: 100 } };
    await act(async () => {
      h.activeCallback?.(true);
      await flushMicrotasks();
    });

    expect(result.current.syncState).toBe('synced');
    expect(result.current.conflictDetails).toBeNull();
    expect(h.goTo).not.toHaveBeenCalled();

    h.getProgressMock.mockResolvedValue({ ...echo, device_id: 'other-device' });
    await act(async () => {
      h.activeCallback?.(true);
      await flushMicrotasks();
    });

    expect(result.current.syncState).toBe('conflict');
    expect(result.current.conflictDetails?.remote.device_id).toBe('other-device');
  });

  test('a same-device position this view did not send still prompts on resume', async () => {
    h.getProgressMock.mockResolvedValue(null);
    h.updateProgressMock.mockResolvedValue(true);
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    await advance(KOSYNC_PUSH_DEBOUNCE_MS);

    const remote = { ...h.remote, device_id: 'this-device', percentage: 0.6 };
    h.getProgressMock.mockResolvedValue(remote);
    await act(async () => {
      h.activeCallback?.(true);
      await flushMicrotasks();
    });

    expect(result.current.syncState).toBe('conflict');
    expect(result.current.conflictDetails?.remote.percentage).toBe(0.6);
  });

  test('backgrounding and resuming preserves an unresolved same-device conflict', async () => {
    h.getProgressMock.mockResolvedValue({ ...h.remote, device_id: 'this-device', percentage: 0.6 });
    h.updateProgressMock.mockResolvedValue(false);
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    expect(result.current.syncState).toBe('conflict');
    const conflict = result.current.conflictDetails;

    await act(async () => {
      h.activeCallback?.(false);
      h.activeCallback?.(true);
      await flushMicrotasks();
    });
    await advance(KOSYNC_PUSH_DEBOUNCE_MS);

    expect(result.current.syncState).toBe('conflict');
    expect(result.current.conflictDetails).toBe(conflict);
    expect(h.updateProgressMock).not.toHaveBeenCalled();
  });

  test('returning right after leaving waits for the push sent on leaving (#7472)', async () => {
    let server: Record<string, unknown> | null = null;
    // A GET reads the server when sent and answers a little later, so an
    // upload can land in between.
    h.getProgressMock.mockImplementation(async () => {
      const reply = server;
      for (let i = 0; i < 10; i++) await Promise.resolve();
      return reply;
    });
    h.updateProgressMock.mockImplementation(async (_book, progress, percentage) => {
      server = { progress, percentage, timestamp: 1, device_id: 'this-device' };
      return true;
    });
    h.localProgress = { ...h.localProgress, pageinfo: { current: 11, total: 100 } };
    const { result, rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    await advance(KOSYNC_PUSH_DEBOUNCE_MS);
    expect(server).toMatchObject({ percentage: 0.12 });

    // Read Aloud moves the reader 2% on before the app is left and reopened.
    h.localProgress = {
      ...h.localProgress,
      location: 'epubcfi(/6/4!/4/2/8)',
      pageinfo: { current: 13, total: 100 },
    };
    rerender();
    await act(async () => {
      h.activeCallback?.(false);
      h.activeCallback?.(true);
      await flushMicrotasks();
    });

    expect(server).toMatchObject({ percentage: 0.14 });
    expect(result.current.syncState).toBe('synced');
    expect(result.current.conflictDetails).toBeNull();
  });

  test('a NEW remote report after resolution still prompts', async () => {
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    expect(result.current.syncState).toBe('conflict');

    await act(async () => {
      result.current.resolveWithLocal();
      await flushMicrotasks();
    });
    expect(result.current.syncState).toBe('synced');

    // KOReader pushed a genuinely new position while we were away.
    h.getProgressMock.mockResolvedValue({
      progress: '/body/DocFragment[326]/body/div/p[9]/text().0',
      percentage: 0.2,
      timestamp: Math.floor(Date.now() / 1000) + 20_000,
      device_id: 'other-device',
    });

    await act(async () => {
      h.activeCallback?.(false);
      await flushMicrotasks();
    });
    await act(async () => {
      h.activeCallback?.(true);
      await flushMicrotasks();
    });

    expect(result.current.syncState).toBe('conflict');
  });
});

describe('useKOSync — manual sync mode (#6029)', () => {
  // Turning BookOrbit's Auto Sync off must stop every push Readest makes on
  // its own, so the server stops accumulating a progress log entry every few
  // minutes. Pulls stay automatic — they add no server-side clutter and are
  // what keeps a second device in step. BookOrbit reaches this hook as a
  // provider whose config carries the flag; KOReader Sync never sets it.
  const manualBookOrbit: KosyncProgressProvider = {
    name: 'bookorbit',
    selectConfig: (settings) => ({ ...settings.kosync, autoSync: false }),
  };
  const turnPage = async (rerender: () => void) => {
    h.localProgress = {
      ...(h.localProgress as Record<string, unknown>),
      location: 'epubcfi(/6/4!/4/2/8)',
    };
    rerender();
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);
  };

  const fire = async (name: string, detail: Record<string, unknown>) => {
    await act(async () => {
      for (const listener of h.eventListeners.get(name) ?? []) {
        listener({ detail } as CustomEvent);
      }
      await flushMicrotasks();
    });
  };

  beforeEach(() => {
    h.settings.kosync.strategy = 'silent';
  });

  test('does NOT auto-push on a page turn', async () => {
    const { rerender } = renderHook(() => useKOSync('h1-view1', manualBookOrbit));
    await settle();
    await turnPage(rerender);

    expect(h.updateProgressMock).not.toHaveBeenCalled();
  });

  test('does NOT push when the window is deactivated', async () => {
    renderHook(() => useKOSync('h1-view1', manualBookOrbit));
    await settle();

    await act(async () => {
      h.activeCallback?.(false);
      await flushMicrotasks();
    });

    expect(h.updateProgressMock).not.toHaveBeenCalled();
  });

  test('still pulls automatically on open', async () => {
    renderHook(() => useKOSync('h1-view1', manualBookOrbit));
    await settle();

    expect(h.getProgressMock).toHaveBeenCalled();
    expect(h.goTo).toHaveBeenCalledWith('epubcfi(/6/650!/4/2/6)');
  });

  test('still pushes on an explicit push-kosync request', async () => {
    const { rerender } = renderHook(() => useKOSync('h1-view1', manualBookOrbit));
    await settle();
    await turnPage(rerender);
    expect(h.updateProgressMock).not.toHaveBeenCalled();

    await fire('push-kosync', { bookKey: 'h1-view1' });

    expect(h.updateProgressMock).toHaveBeenCalled();
  });
});

describe('useKOSync — provider-scoped manual sync events (#6029)', () => {
  // Both the KOSync and the BookOrbit hook instances listen on the same
  // event names, so a menu entry meant for one server would otherwise push
  // to both. A `provider` in the detail addresses exactly one instance;
  // an event without one still broadcasts (book close, the Sync row).
  const fire = async (name: string, detail: Record<string, unknown>) => {
    await act(async () => {
      for (const listener of h.eventListeners.get(name) ?? []) {
        listener({ detail } as CustomEvent);
      }
      await flushMicrotasks();
    });
  };

  beforeEach(() => {
    h.settings.kosync.strategy = 'silent';
    // No jump: the page one leaves is never pushed (#9374).
    h.getProgressMock.mockResolvedValue(null);
  });

  test('ignores a push addressed to another provider', async () => {
    renderHook(() => useKOSync('h1-view1'));
    await settle();
    h.updateProgressMock.mockClear();

    await fire('push-kosync', { bookKey: 'h1-view1', provider: 'bookorbit' });

    expect(h.updateProgressMock).not.toHaveBeenCalled();
  });

  test('honours a push addressed to this provider', async () => {
    renderHook(() => useKOSync('h1-view1'));
    await settle();
    h.updateProgressMock.mockClear();

    await fire('push-kosync', { bookKey: 'h1-view1', provider: 'kosync' });

    expect(h.updateProgressMock).toHaveBeenCalled();
  });

  test('ignores a pull addressed to another provider', async () => {
    renderHook(() => useKOSync('h1-view1'));
    await settle();
    h.getProgressMock.mockClear();

    await fire('pull-kosync', { bookKey: 'h1-view1', provider: 'bookorbit' });

    expect(h.getProgressMock).not.toHaveBeenCalled();
  });
});

describe('useKOSync — a book just added to this device (silent strategy)', () => {
  // The book was read on another device, which left its position on the
  // server. It is then added to this device and opened under "Always use
  // latest" (silent). The record this device creates for it has no position,
  // and its updatedAt is stamped when the record is created, later than the
  // server's last sync. So the timestamp rule kept the empty local record: the
  // reader stayed at the start of the book, then pushed that start to the
  // server, which dragged the other device back to the start as well.
  const START_CFI = 'epubcfi(/6/2!/4/2/2)';
  const REMOTE_CFI = 'epubcfi(/6/650!/4/2/6)';
  const SAVED_CFI = 'epubcfi(/6/4!/4/2/2)';
  const startProgress = () => ({
    location: START_CFI,
    sectionLabel: 'Chapter 1',
    pageinfo: { current: 0, total: 100 },
    section: { current: 0, total: 0 },
  });

  beforeEach(() => {
    h.settings.kosync.strategy = 'silent';
    // Created on this open: the local record is newer than the server's report.
    h.config = { updatedAt: Date.now(), xpointer: '', location: undefined };
    h.remote = {
      progress: h.XPOINTER,
      percentage: 0.6,
      timestamp: Math.floor(Date.now() / 1000) - 3600,
      device_id: 'other-device',
    };
    h.getProgressMock.mockResolvedValue(h.remote);
  });

  // Opening the book: the view's first relocate writes the start of the book
  // into both the config and the progress store, and only then can the pull
  // run. Whether this device had a position must be read before that.
  const openAtStart = async (rerender: () => void) => {
    h.config.location = START_CFI;
    h.localProgress = startProgress();
    rerender();
    await settle();
  };

  test('applies the server position when this device has none, although the local record is newer', async () => {
    h.localProgress = null;
    const { rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    expect(h.getProgressMock).not.toHaveBeenCalled();

    await openAtStart(rerender);

    expect(h.getProgressMock).toHaveBeenCalled();
    expect(h.goTo).toHaveBeenCalledWith(REMOTE_CFI);
  });

  test('keeps a position this device already has when the local record is newer', async () => {
    h.config.location = SAVED_CFI;
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    expect(h.getProgressMock).toHaveBeenCalled();
    expect(h.goTo).not.toHaveBeenCalled();
    expect(result.current.syncState).toBe('synced');
  });

  test('still applies a newer server position over a position this device has', async () => {
    h.config.location = SAVED_CFI;
    h.remote = { ...h.remote, timestamp: Math.floor(Date.now() / 1000) + 10_000 };
    h.getProgressMock.mockResolvedValue(h.remote);
    renderHook(() => useKOSync('h1-view1'));
    await settle();

    expect(h.goTo).toHaveBeenCalledWith(REMOTE_CFI);
  });

  test('after the server position is applied, a re-pull is back on the timestamp rule', async () => {
    h.localProgress = null;
    const { rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    await openAtStart(rerender);
    expect(h.goTo).toHaveBeenCalledTimes(1);

    // The device now has a position of its own. The window loses and regains
    // focus, which pulls again; the server still holds the older report, and
    // it must not move the reader a second time.
    await act(async () => {
      h.activeCallback?.(false);
      await flushMicrotasks();
    });
    await act(async () => {
      h.activeCallback?.(true);
      await flushMicrotasks();
    });

    expect(h.goTo).toHaveBeenCalledTimes(1);
  });

  test('when the first pull finds nothing, a later older report does not move the reader', async () => {
    // Opened with no position here and none on the server; the user then reads
    // on this device. A report older than that reading arrives afterwards: the
    // timestamps decide, as for any book with a position.
    h.getProgressMock.mockResolvedValueOnce(null);
    h.localProgress = null;
    const { rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    await openAtStart(rerender);
    expect(h.goTo).not.toHaveBeenCalled();

    h.config.updatedAt = Date.now() + 1000;
    await act(async () => {
      h.activeCallback?.(false);
      await flushMicrotasks();
    });
    await act(async () => {
      h.activeCallback?.(true);
      await flushMicrotasks();
    });

    expect(h.getProgressMock).toHaveBeenCalledTimes(2);
    expect(h.goTo).not.toHaveBeenCalled();
  });

  test('reading on while the first pull is on its way keeps the new position', async () => {
    let answer: (value: typeof h.remote) => void = () => {};
    h.getProgressMock.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    h.localProgress = null;
    const { rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    await openAtStart(rerender);
    expect(h.getProgressMock).toHaveBeenCalledTimes(1);

    // The user turns a page before the server answers.
    h.localProgress = { ...startProgress(), location: SAVED_CFI };
    await act(async () => {
      answer(h.remote);
      await flushMicrotasks();
    });

    expect(h.goTo).not.toHaveBeenCalled();
  });
});

describe('useKOSync — a remote position with only a percentage (#7330)', () => {
  // Grimmory reports progress made in its own reader as a percentage with
  // `progress: null`; for PDFs it never has a page to send. The pull must
  // still move the reader there instead of treating it as "no progress" and
  // letting the next page turn push the stale local page over it.
  beforeEach(() => {
    h.book.format = 'PDF';
    h.localProgress = {
      location: '0',
      pageinfo: { current: 0, total: 70 },
      section: { current: 0, total: 70 },
    };
    // Grimmory's reader saves page / total: page 27 of 70.
    h.remote = { ...h.remote, progress: null, percentage: 0.386, device_id: 'Grimmory' };
    h.getProgressMock.mockResolvedValue(h.remote);
  });

  test('silent: goes to the page the percentage names', async () => {
    h.settings.kosync.strategy = 'silent';
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    expect(h.view.select).toHaveBeenCalledWith(26);
    expect(result.current.syncState).toBe('synced');
  });

  test('prompt: offers the page, and taking it goes there', async () => {
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    expect(result.current.syncState).toBe('conflict');
    // The page comes from the local page count, so it is only approximate.
    expect(result.current.conflictDetails?.remote.preview).toBe(
      'Approximately page 27 of 70 (38.60%)',
    );
    await act(async () => {
      await result.current.resolveWithRemote();
    });
    expect(h.view.select).toHaveBeenCalledWith(26);
  });

  test('prompt: the page count shown is the local one', async () => {
    h.localProgress = { ...h.localProgress, section: { current: 26, total: 70 } };
    h.remote = { ...h.remote, percentage: 0.001 };
    h.getProgressMock.mockResolvedValue(h.remote);
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    expect(result.current.conflictDetails?.remote.preview).toBe(
      'Approximately page 1 of 70 (0.10%)',
    );
  });

  test('prompt: no conflict when the percentage names the page already open', async () => {
    h.localProgress = { ...h.localProgress, section: { current: 26, total: 70 } };
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    expect(result.current.syncState).toBe('synced');
    expect(h.view.select).not.toHaveBeenCalled();
  });

  test('does not push the stale local page over it', async () => {
    renderHook(() => useKOSync('h1-view1'));
    await settle();
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);

    expect(h.updateProgressMock).not.toHaveBeenCalled();
  });

  test('prompt: a new percentage after resolving prompts again, even with no timestamp', async () => {
    h.remote = { ...h.remote, timestamp: undefined };
    h.getProgressMock.mockResolvedValue(h.remote);
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    expect(result.current.syncState).toBe('conflict');

    await act(async () => {
      result.current.resolveWithLocal();
      await flushMicrotasks();
    });
    expect(result.current.syncState).toBe('synced');

    h.getProgressMock.mockResolvedValue({ ...h.remote, percentage: 0.5 });
    await act(async () => {
      h.activeCallback?.(false);
      await flushMicrotasks();
    });
    await act(async () => {
      h.activeCallback?.(true);
      await flushMicrotasks();
    });

    expect(result.current.syncState).toBe('conflict');
  });

  test('reflowable: goes to the fraction', async () => {
    h.book.format = 'EPUB';
    h.localProgress = {
      location: 'epubcfi(/6/4!/4/2/2)',
      sectionLabel: 'Chapter 9',
      pageinfo: { current: 13, total: 100 },
      section: { current: 0, total: 0 },
    };
    h.settings.kosync.strategy = 'silent';
    renderHook(() => useKOSync('h1-view1'));
    await settle();

    expect(h.goToFraction).toHaveBeenCalledWith(0.386);
  });
});

describe('useKOSync — fixed-layout page numbers (#7330)', () => {
  // KOReader's progress for a PDF is the 1-based page number, which is also
  // what the pull reads. Pushing the 0-based index put every other reader one
  // page back, and Readest itself stepped back a page on each round trip.
  test('pushes the 1-based page number', async () => {
    h.book.format = 'PDF';
    h.localProgress = {
      location: '26',
      pageinfo: { current: 26, total: 70 },
      section: { current: 26, total: 70 },
    };
    h.getProgressMock.mockResolvedValue(null);
    renderHook(() => useKOSync('h1-view1'));
    await settle();
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);

    expect(h.updateProgressMock).toHaveBeenCalledWith(h.book, '27', 27 / 70);
  });
});

describe('useKOSync — Kavita zero-based percentage (#7503)', () => {
  // Kavita reports a 1-based page number with a 0-based percentage
  // ((page - 1) / total), while KOReader reports page / total. Deriving the
  // total as page / percentage doubles it for Kavita: 2 / 0.09090909 = 22
  // for an 11-page PDF.
  const setupKavita = (localPage: number, remotePage: string, remotePercentage: number) => {
    h.book.format = 'PDF';
    h.localProgress = {
      location: '0',
      pageinfo: { current: localPage - 1, total: 11 },
      section: { current: localPage - 1, total: 11 },
    };
    h.remote = {
      ...h.remote,
      progress: remotePage,
      percentage: remotePercentage,
      device: 'Kavita',
    };
    h.getProgressMock.mockResolvedValue(h.remote);
  };

  test('prompt: shows the real page count for page 2', async () => {
    setupKavita(1, '2', 0.09090909);
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    expect(result.current.syncState).toBe('conflict');
    expect(result.current.conflictDetails?.remote.preview).toBe('Page 2 of 11 (9.09%)');
  });

  test('prompt: shows the real page count for page 5', async () => {
    setupKavita(1, '5', 0.36363637);
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    expect(result.current.conflictDetails?.remote.preview).toBe('Page 5 of 11 (36.36%)');
  });

  test('prompt: shows the real page count for page 10', async () => {
    setupKavita(1, '10', 0.8181818);
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    expect(result.current.conflictDetails?.remote.preview).toBe('Page 10 of 11 (81.82%)');
  });

  test('prompt: handles the first page, where the percentage is zero', async () => {
    setupKavita(5, '1', 0);
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    expect(result.current.syncState).toBe('conflict');
    expect(result.current.conflictDetails?.remote.preview).toBe('Page 1 of 11 (0.00%)');
  });

  test('prompt: a KOReader-style report still shows the real page count', async () => {
    setupKavita(1, '2', 2 / 11);
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    expect(result.current.conflictDetails?.remote.preview).toBe('Page 2 of 11 (18.18%)');
  });

  test('prompt: no phantom conflict when the report names the page already open', async () => {
    setupKavita(2, '2', 0.09090909);
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    expect(result.current.syncState).toBe('synced');
  });

  test('prompt: no conflict when a report from this device names the page already open', async () => {
    // 2 / 11 locally against 1 / 11 reported: more than the 1% same-device
    // tolerance, but the same page.
    setupKavita(2, '2', 0.09090909);
    h.remote = { ...h.remote, device_id: 'this-device' };
    h.getProgressMock.mockResolvedValue(h.remote);
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    expect(result.current.syncState).toBe('synced');
  });

  test('prompt: after moving to a page, the same page of a copy with another page count prompts', async () => {
    setupKavita(1, '2', 2 / 11);
    h.remote = { ...h.remote, device: 'KOReader' };
    h.getProgressMock.mockResolvedValue(h.remote);
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    expect(result.current.syncState).toBe('conflict');
    await act(async () => {
      await result.current.resolveWithRemote();
    });
    expect(result.current.syncState).toBe('synced');

    const resume = async (percentage: number) => {
      h.getProgressMock.mockResolvedValue({ ...h.remote, percentage });
      await act(async () => {
        h.activeCallback?.(true);
        await flushMicrotasks();
      });
    };
    // Page 2 of the same 11 pages, rounded differently: the same place.
    await resume(0.181819);
    expect(result.current.syncState).toBe('synced');
    // Page 2 of 40 pages is somewhere else.
    await resume(2 / 40);
    expect(result.current.syncState).toBe('conflict');
  });

  test('prompt: after moving to a Kavita page, a re-rounded report of it does not prompt', async () => {
    // Kavita's page 3 of 11 is (3 - 1) / 11.
    setupKavita(1, '3', 0.181818);
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    expect(result.current.syncState).toBe('conflict');
    await act(async () => {
      await result.current.resolveWithRemote();
    });
    expect(result.current.syncState).toBe('synced');

    h.getProgressMock.mockResolvedValue({ ...h.remote, percentage: 0.181819 });
    await act(async () => {
      h.activeCallback?.(true);
      await flushMicrotasks();
    });
    expect(result.current.syncState).toBe('synced');
  });

  test('prompt: after moving to the first page and reading on, the same 0% report does not prompt', async () => {
    // The page open here stays 5: the reader took page 1, then read on.
    setupKavita(5, '1', 0);
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    expect(result.current.syncState).toBe('conflict');
    await act(async () => {
      await result.current.resolveWithRemote();
    });
    expect(result.current.syncState).toBe('synced');

    await act(async () => {
      h.activeCallback?.(true);
      await flushMicrotasks();
    });
    expect(result.current.syncState).toBe('synced');
  });

  test('prompt: a report from a copy with another page count still compares percentages', async () => {
    // Page 2 of a 40-page copy is not page 2 of this 11-page one.
    setupKavita(2, '2', 2 / 40);
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    expect(result.current.syncState).toBe('conflict');
    expect(result.current.conflictDetails?.remote.preview).toBe(
      'Approximately page 2 of 40 (5.00%)',
    );
  });

  test('prompt: a KOReader report is never read as zero-based', async () => {
    // KOReader's page 2 of 22 has Kavita's numbers for page 2 of 11.
    setupKavita(2, '2', 2 / 22);
    h.remote = { ...h.remote, device: 'KOReader' };
    h.getProgressMock.mockResolvedValue(h.remote);
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    expect(result.current.syncState).toBe('conflict');
    expect(result.current.conflictDetails?.remote.preview).toBe(
      'Approximately page 2 of 22 (9.09%)',
    );
  });

  test('prompt: the same page of a copy one page longer still prompts', async () => {
    setupKavita(5, '5', 5 / 12);
    h.remote = { ...h.remote, device: 'KOReader' };
    h.getProgressMock.mockResolvedValue(h.remote);
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    expect(result.current.syncState).toBe('conflict');
  });
});

describe('useKOSync — a provider with its own client and CFI positions (#7337)', () => {
  // Grimmory stores the EPUB CFI its own foliate-based reader writes, so a
  // Grimmory position is pushed and applied as a CFI, never as an XPointer.
  const REMOTE_CFI = 'epubcfi(/6/8!/4/2/10)';
  const cfiProvider: KosyncProgressProvider = {
    name: 'grimmory',
    selectConfig: (settings) => settings.kosync,
    positions: 'cfi',
    createClient: () => ({
      getDocumentDigest: (book: Book) => book.hash,
      getProgress: () => h.getProgressMock(),
      updateProgress: (...args: unknown[]) => h.updateProgressMock(...args),
    }),
  };

  test('pushes the CFI, not an XPointer', async () => {
    vi.mocked(getXPointerFromCFI).mockClear();
    h.getProgressMock.mockResolvedValue(null);
    renderHook(() => useKOSync('h1-view1', cfiProvider));
    await settle();
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);

    expect(h.updateProgressMock).toHaveBeenCalledWith(h.book, 'epubcfi(/6/4!/4/2/2)', 0.14);
    expect(getXPointerFromCFI).not.toHaveBeenCalled();
  });

  test('silent: goes to the remote CFI', async () => {
    h.settings.kosync.strategy = 'silent';
    h.getProgressMock.mockResolvedValue({ ...h.remote, progress: REMOTE_CFI, percentage: 0.5 });
    renderHook(() => useKOSync('h1-view1', cfiProvider));
    await settle();

    expect(h.goTo).toHaveBeenCalledWith(REMOTE_CFI);
    expect(h.goToFraction).not.toHaveBeenCalled();
  });

  test('prompt: compares where the CFI is in this copy, not the remote percentage', async () => {
    // The remote reader paginates differently: 50% there is this page here.
    h.view.getCFIProgress.mockResolvedValueOnce({ fraction: 0.14 });
    h.getProgressMock.mockResolvedValue({ ...h.remote, progress: REMOTE_CFI, percentage: 0.5 });
    const { result } = renderHook(() => useKOSync('h1-view1', cfiProvider));
    await settle();

    expect(h.view.getCFIProgress).toHaveBeenCalledWith(REMOTE_CFI);
    expect(result.current.syncState).toBe('synced');
  });

  test('prompt: a remote CFI on the page shown here is not a conflict', async () => {
    // Our own earlier push read back: the CFI's start sits a page before the
    // page-end percentage this device reports, but it is the same page.
    h.localProgress = {
      ...(h.localProgress as Record<string, unknown>),
      location: 'epubcfi(/6/8!/4/2,/10/1:0,/12/1:40)',
    };
    h.view.getCFIProgress.mockResolvedValueOnce({ fraction: 0.13 });
    h.getProgressMock.mockResolvedValue({
      ...h.remote,
      progress: 'epubcfi(/6/8!/4/2,/10/1:0,/12/1:40)',
      percentage: 0.14,
    });
    const { result } = renderHook(() => useKOSync('h1-view1', cfiProvider));
    await settle();

    expect(result.current.conflictDetails).toBeNull();
    expect(result.current.syncState).toBe('synced');
  });
});

describe('useKOSync — data flow', () => {
  const bookOrbit: KosyncProgressProvider = {
    name: 'bookorbit',
    selectConfig: (settings) => settings.kosync,
  };

  const turnPage = async (rerender: () => void) => {
    h.localProgress = {
      ...(h.localProgress as Record<string, unknown>),
      location: 'epubcfi(/6/4!/4/2/8)',
    };
    rerender();
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);
  };

  test('records a remote position it applied', async () => {
    h.settings.kosync.strategy = 'silent';
    renderHook(() => useKOSync('h1-view1'));
    await settle();

    expect(readFlowState().entries[0]).toMatchObject({
      connector: 'kosync',
      direction: 'pull',
      kind: 'progress',
      count: 1,
      bookTitle: 'Old title',
    });
  });

  test('records a pull that found nothing new as working, with nothing moved', async () => {
    h.settings.kosync.strategy = 'silent';
    h.getProgressMock.mockResolvedValue(null);
    renderHook(() => useKOSync('h1-view1'));
    await settle();

    const state = readFlowState();
    expect(state.entries).toEqual([]);
    expect(state.totals['kosync:pull:progress']?.lastSuccessAt).toBeGreaterThan(0);
  });

  test('records a failed pull', async () => {
    h.settings.kosync.strategy = 'silent';
    h.getProgressMock.mockResolvedValue(null);
    h.clientError = 'HTTP 500';
    renderHook(() => useKOSync('h1-view1'));
    await settle();

    expect(readFlowState().entries[0]).toMatchObject({ direction: 'pull', error: 'HTTP 500' });
  });

  test('records a push under the connector that made it', async () => {
    h.settings.kosync.strategy = 'send';
    h.updateProgressMock.mockResolvedValue(true);
    const { rerender } = renderHook(() => useKOSync('h1-view1', bookOrbit));
    await settle();
    await turnPage(rerender);

    const [entry] = readFlowState().entries;
    expect(entry).toMatchObject({ connector: 'bookorbit', direction: 'push' });
    expect(entry?.count).toBeGreaterThan(0);
  });

  // #10319: the reader's sync row shows it.
  test('tells the sync row of each request while it runs and when it fails', async () => {
    h.settings.kosync.strategy = 'silent';
    const syncStore = createBookSyncStore();
    const provider = { ...bookOrbit, syncStore };
    const sync = () => syncStore.getState().byBook['h1-view1'];
    let answer: (remote: null) => void = () => {};
    h.getProgressMock.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { rerender } = renderHook(() => useKOSync('h1-view1', provider));
    await settle();
    expect(sync()).toEqual({ pending: 1, lastError: null });

    answer(null);
    await settle();
    expect(sync()).toEqual({ pending: 0, lastError: null });

    h.updateProgressMock.mockImplementation(async () => {
      h.clientError = 'HTTP 403';
      return false;
    });
    await turnPage(rerender);
    expect(sync()).toEqual({ pending: 0, lastError: 'HTTP 403' });
  });

  test('records a refused push', async () => {
    h.settings.kosync.strategy = 'send';
    h.updateProgressMock.mockImplementation(async () => {
      h.clientError = 'HTTP 403';
      return false;
    });
    const { rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    await turnPage(rerender);

    expect(readFlowState().entries[0]).toMatchObject({ direction: 'push', error: 'HTTP 403' });
  });
});

describe('useKOSync — a pull that fails (#8672)', () => {
  const failPull = () => {
    h.getProgressMock.mockImplementation(async () => {
      h.clientError = 'Connection error.';
      return null;
    });
  };
  const answerPull = () => {
    h.getProgressMock.mockImplementation(async () => {
      h.clientError = null;
      return h.remote;
    });
  };
  const turnPage = async (rerender: () => void, location = 'epubcfi(/6/4!/4/2/8)') => {
    h.localProgress = { ...(h.localProgress as Record<string, unknown>), location };
    rerender();
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);
  };
  const goOnline = async () => {
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await flushMicrotasks();
    });
  };

  beforeEach(() => {
    h.settings.kosync.strategy = 'silent';
    h.updateProgressMock.mockResolvedValue(true);
  });

  test('does not upload this position over the server one on a page turn or leaving the window', async () => {
    failPull();
    const { result, rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    expect(result.current.syncState).toBe('error');

    await turnPage(rerender);
    await act(async () => {
      h.activeCallback?.(false);
      await flushMicrotasks();
    });

    expect(h.updateProgressMock).not.toHaveBeenCalled();
  });

  test('a push waiting from before the window came back does not go out once the pull fails', async () => {
    h.getProgressMock.mockResolvedValue(null);
    const { rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    await act(async () => {
      h.activeCallback?.(false);
      await flushMicrotasks();
    });
    const sent = h.updateProgressMock.mock.calls.length;

    // The position moves as the window goes away, and the network drops.
    h.localProgress = {
      ...(h.localProgress as Record<string, unknown>),
      location: 'epubcfi(/6/4!/4/2/8)',
    };
    rerender();
    failPull();
    await act(async () => {
      h.activeCallback?.(true);
      await flushMicrotasks();
    });
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);

    expect(h.updateProgressMock).toHaveBeenCalledTimes(sent);
  });

  test('pulls again when the network comes back', async () => {
    failPull();
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    expect(result.current.syncState).toBe('error');

    answerPull();
    await goOnline();

    expect(h.getProgressMock).toHaveBeenCalledTimes(2);
    expect(h.goTo).toHaveBeenCalledWith('epubcfi(/6/650!/4/2/6)');
    expect(result.current.syncState).toBe('synced');
  });

  test('an older pull that fails after a newer one succeeded does not stop uploads', async () => {
    failPull();
    const { result, rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    // Coming back online starts a pull that hangs; returning to the window
    // starts another, which answers first.
    let failOld: () => void = () => {};
    h.getProgressMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          failOld = () => {
            h.clientError = 'Connection error.';
            resolve(null);
          };
        }),
    );
    await goOnline();
    answerPull();
    h.remote = { ...h.remote, timestamp: 1 };
    await act(async () => {
      h.activeCallback?.(true);
      await flushMicrotasks();
    });
    expect(result.current.syncState).toBe('synced');

    await act(async () => {
      failOld();
      await flushMicrotasks();
    });
    await turnPage(rerender);

    expect(result.current.syncState).toBe('synced');
    expect(h.updateProgressMock).toHaveBeenCalled();
  });

  test('a pull still waiting when the network comes back is started again', async () => {
    let failFirst: () => void = () => {};
    h.getProgressMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          failFirst = () => {
            h.clientError = 'Connection error.';
            resolve(null);
          };
        }),
    );
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    expect(result.current.syncState).toBe('checking');

    answerPull();
    await goOnline();
    await act(async () => {
      failFirst();
      await flushMicrotasks();
    });

    expect(h.getProgressMock).toHaveBeenCalledTimes(2);
    expect(result.current.syncState).toBe('synced');
  });

  test('a book with no position here keeps what was read offline once the pull succeeds', async () => {
    // Created on this open: the local record is newer than the server's report.
    h.config = { updatedAt: Date.now(), xpointer: '', location: undefined };
    h.remote = { ...h.remote, timestamp: Math.floor(Date.now() / 1000) - 3600 };
    failPull();
    const { rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    await turnPage(rerender, 'epubcfi(/6/8!/4/2/2)');
    answerPull();
    await goOnline();

    expect(h.getProgressMock).toHaveBeenCalledTimes(2);
    expect(h.goTo).not.toHaveBeenCalled();
  });
});

describe('useKOSync — continuous Read Aloud (#8672)', () => {
  test('pushes within 30 s although every sentence moves the page', async () => {
    h.settings.kosync.strategy = 'send';
    h.updateProgressMock.mockResolvedValue(true);
    const { rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    // Read Aloud relocates on every sentence, faster than the push debounce.
    for (let i = 0; i < 16; i++) {
      h.localProgress = { ...(h.localProgress as Record<string, unknown>) };
      rerender();
      await advance(2000);
    }

    expect(h.updateProgressMock).toHaveBeenCalled();
  });
});

describe('useKOSync - invalid progress guards and 0% handling (#9375)', () => {
  test('skips pushing when CFI to XPointer conversion fails instead of reusing stale xpointer', async () => {
    h.config.xpointer = '/body/DocFragment[1]/body/p[1]/text().0';
    h.getProgressMock.mockResolvedValue(null);
    vi.mocked(getXPointerFromCFI).mockRejectedValueOnce(new Error('conversion failed'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      renderHook(() => useKOSync('h1-view1'));
      await settle();
      await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);

      expect(h.updateProgressMock).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('skips pushing when current location CFI is malformed instead of reusing stale xpointer', async () => {
    h.config.xpointer = '/body/DocFragment[1]/body/p[1]/text().0';
    h.getProgressMock.mockResolvedValue(null);
    vi.mocked(isMalformedLocationCfi).mockReturnValueOnce(true);

    renderHook(() => useKOSync('h1-view1'));
    await settle();
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);

    expect(h.updateProgressMock).not.toHaveBeenCalled();
  });

  test('skips pushing for reflowable book when total pages is unavailable', async () => {
    h.localProgress = {
      ...h.localProgress,
      pageinfo: { current: 5, total: 0 },
    };
    h.getProgressMock.mockResolvedValue(null);

    renderHook(() => useKOSync('h1-view1'));
    await settle();
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);

    expect(h.updateProgressMock).not.toHaveBeenCalled();
  });

  test('skips pushing for fixed-layout book when total sections is unavailable', async () => {
    h.book.format = 'PDF';
    h.localProgress = {
      location: '5',
      pageinfo: { current: 5, total: 0 },
      section: { current: 5, total: 0 },
    };
    h.getProgressMock.mockResolvedValue(null);

    renderHook(() => useKOSync('h1-view1'));
    await settle();
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);

    expect(h.updateProgressMock).not.toHaveBeenCalled();
  });

  test('applies incoming percentage-only 0% progress in reflowable silent mode', async () => {
    h.settings.kosync.strategy = 'silent';
    h.remote = { ...h.remote, progress: null, percentage: 0, device_id: 'Grimmory' };
    h.getProgressMock.mockResolvedValue(h.remote);

    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    expect(h.goToFraction).toHaveBeenCalledWith(0);
    expect(result.current.syncState).toBe('synced');
  });

  // BookOrbit sends a percentage alone for a file whose positions KOReader
  // can't use, and 0% once the book was opened there.
  test.each([
    { page: 'the first page', current: 0, expected: 'synced' },
    { page: 'a later page', current: 13, expected: 'conflict' },
  ])('prompt: a percentage-only 0% report on $page of a reflowable book is $expected', async ({
    current,
    expected,
  }) => {
    h.localProgress = { ...h.localProgress, pageinfo: { current, total: 100 } };
    h.remote = { ...h.remote, progress: null, percentage: 0, device_id: 'bookorbit-web' };
    h.getProgressMock.mockResolvedValue(h.remote);

    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    expect(result.current.syncState).toBe(expected);
  });

  test('prompts for incoming percentage-only 0% progress in fixed-layout prompt mode', async () => {
    h.book.format = 'PDF';
    h.localProgress = {
      location: '26',
      pageinfo: { current: 26, total: 70 },
      section: { current: 26, total: 70 },
    };
    h.remote = { ...h.remote, progress: null, percentage: 0, device_id: 'Grimmory' };
    h.getProgressMock.mockResolvedValue(h.remote);

    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();

    expect(result.current.syncState).toBe('conflict');
    expect(result.current.conflictDetails?.remote.preview).toBe(
      'Approximately page 1 of 70 (0.00%)',
    );
    await act(async () => {
      await result.current.resolveWithRemote();
    });
    expect(h.view.select).toHaveBeenCalledWith(0);
  });

  test('does not re-prompt for an unchanged fixed-layout 0% report after keeping local', async () => {
    h.book.format = 'PDF';
    h.localProgress = {
      location: '5',
      pageinfo: { current: 5, total: 11 },
      section: { current: 5, total: 11 },
    };
    h.remote = {
      ...h.remote,
      progress: '1',
      percentage: 0,
      device: 'Kavita',
      device_id: 'Kavita',
      timestamp: undefined,
    };
    h.getProgressMock.mockResolvedValue(h.remote);

    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    expect(result.current.syncState).toBe('conflict');

    await act(async () => {
      result.current.resolveWithLocal();
      await flushMicrotasks();
    });
    expect(result.current.syncState).toBe('synced');

    await act(async () => {
      h.activeCallback?.(false);
      await flushMicrotasks();
    });
    await act(async () => {
      h.activeCallback?.(true);
      await flushMicrotasks();
    });

    expect(result.current.syncState).toBe('synced');
  });
});

describe('useKOSync — an older position never goes out first (#9374)', () => {
  const HERE = 'epubcfi(/6/4!/4/2/2)';
  const THERE = 'epubcfi(/6/650!/4/2/6)';

  const moveTo = (location: string, rerender: () => void) => {
    h.localProgress = { ...(h.localProgress as Record<string, unknown>), location };
    rerender();
  };
  const leaveWindow = () =>
    act(async () => {
      h.activeCallback?.(false);
      await flushMicrotasks();
    });
  const tapPush = () =>
    act(async () => {
      for (const listener of h.eventListeners.get('push-kosync') ?? []) {
        listener({ detail: { bookKey: 'h1-view1' } } as CustomEvent);
      }
      await flushMicrotasks();
    });
  /** The server's answer, on its way until `answer` is called. */
  const holdPull = () => {
    let answer: (value: unknown) => Promise<void> = async () => {};
    h.getProgressMock.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = (value) =>
          act(async () => {
            resolve(value);
            await flushMicrotasks();
          });
      }),
    );
    return (value: unknown) => answer(value);
  };

  beforeEach(() => {
    h.updateProgressMock.mockResolvedValue(true);
  });

  test('the page a slow jump leaves is not sent, the one it lands on is', async () => {
    h.settings.kosync.strategy = 'silent';
    const { rerender } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    expect(h.goTo).toHaveBeenCalledWith(THERE);

    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);
    await leaveWindow();
    expect(h.updateProgressMock).not.toHaveBeenCalled();

    moveTo(THERE, rerender);
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);
    expect(h.updateProgressMock).toHaveBeenCalledTimes(1);

    // Going back to the page it left is reading like any other.
    moveTo(HERE, rerender);
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);
    expect(h.updateProgressMock).toHaveBeenCalledTimes(2);
  });

  test('nor after choosing the server position, but choosing this device sends it', async () => {
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    expect(result.current.syncState).toBe('conflict');
    await act(async () => {
      await result.current.resolveWithRemote();
    });
    await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);
    expect(h.updateProgressMock).not.toHaveBeenCalled();

    await act(async () => {
      result.current.resolveWithLocal();
      await flushMicrotasks();
    });
    expect(h.updateProgressMock).toHaveBeenCalledTimes(1);
  });

  test('a manual push waits for the answer to the first pull', async () => {
    const answer = holdPull();
    renderHook(() => useKOSync('h1-view1'));
    await settle();
    await tapPush();
    expect(h.updateProgressMock).not.toHaveBeenCalled();

    await answer(null);
    expect(h.updateProgressMock).toHaveBeenCalledTimes(1);
  });

  test('and is dropped when the server has a newer position', async () => {
    for (const strategy of ['prompt', 'silent']) {
      h.settings.kosync.strategy = strategy;
      const answer = holdPull();
      const { result, unmount } = renderHook(() => useKOSync('h1-view1'));
      await settle();
      await tapPush();
      await answer(h.remote);

      expect(result.current.syncState).toBe(strategy === 'prompt' ? 'conflict' : 'synced');
      await tapPush();
      expect(h.updateProgressMock, strategy).not.toHaveBeenCalled();
      unmount();
      h.eventListeners.clear();
    }
  });

  describe('a page turned just before a pull', () => {
    const NEXT = 'epubcfi(/6/4!/4/2/8)';

    /** Turns a page, and pulls while its upload is still waiting. */
    const pullAfterTurning = async (pull: () => void) => {
      h.getProgressMock.mockResolvedValueOnce(null);
      const { result, rerender } = renderHook(() => useKOSync('h1-view1'));
      await settle();
      await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);
      h.updateProgressMock.mockClear();

      moveTo(NEXT, rerender);
      await advance(1000);
      const answer = holdPull();
      await act(async () => {
        pull();
        await flushMicrotasks();
      });
      expect(result.current.syncState).toBe('checking');
      await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);
      return { result, answer };
    };
    const menuPull = () => {
      for (const listener of h.eventListeners.get('pull-kosync') ?? []) {
        listener({ detail: { bookKey: 'h1-view1' } } as CustomEvent);
      }
    };
    const comeBack = () => h.activeCallback?.(true);

    test.each([
      ['Pull Progress', menuPull],
      ['coming back to the window', comeBack],
    ])('is not sent while the answer to %s is on its way', async (_name, pull) => {
      h.settings.kosync.strategy = 'silent';
      const { result, answer } = await pullAfterTurning(pull);
      expect(h.updateProgressMock).not.toHaveBeenCalled();

      await answer(h.remote);
      expect(h.goTo).toHaveBeenCalledWith(THERE);
      expect(result.current.syncState).toBe('synced');
      await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);
      expect(h.updateProgressMock).not.toHaveBeenCalled();
    });

    test('goes out once the server turns out to have nothing newer', async () => {
      h.settings.kosync.strategy = 'silent';
      const { answer } = await pullAfterTurning(menuPull);
      await answer(null);
      await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);
      expect(h.updateProgressMock).toHaveBeenCalledTimes(1);
    });
  });

  test('after a failed pull it asks the server again first', async () => {
    h.getProgressMock.mockImplementation(async () => {
      h.clientError = 'Connection error.';
      return null;
    });
    const { result } = renderHook(() => useKOSync('h1-view1'));
    await settle();
    expect(result.current.syncState).toBe('error');
    await tapPush();
    expect(h.getProgressMock).toHaveBeenCalledTimes(2);
    expect(h.updateProgressMock).not.toHaveBeenCalled();

    h.getProgressMock.mockImplementation(async () => {
      h.clientError = null;
      return null;
    });
    await tapPush();
    expect(h.updateProgressMock).toHaveBeenCalledTimes(1);
  });

  describe('a setting or a note saved without turning a page', () => {
    const HOUR = 3600_000;
    /** The page was turned to 2 h ago, the config saved just now. */
    const savedSince = (location = HERE) => {
      h.settings.kosync.strategy = 'silent';
      h.config = {
        updatedAt: Date.now(),
        xpointer: '',
        location,
        positionTime: { location: HERE, at: Date.now() - 2 * HOUR },
      };
      h.remote = { ...h.remote, timestamp: Math.floor((Date.now() - HOUR) / 1000) };
      h.getProgressMock.mockResolvedValue(h.remote);
    };

    test('does not make this device the one that read last', async () => {
      savedSince();
      renderHook(() => useKOSync('h1-view1'));
      await settle();
      expect(h.goTo).toHaveBeenCalledWith(THERE);
    });

    test('while a page turned here since then does', async () => {
      savedSince('epubcfi(/6/4!/4/2/8)');
      renderHook(() => useKOSync('h1-view1'));
      await settle();
      expect(h.goTo).not.toHaveBeenCalled();
    });

    test("nor jumps to this device's own report", async () => {
      savedSince();
      h.remote['device_id'] = 'this-device';
      renderHook(() => useKOSync('h1-view1'));
      await settle();
      expect(h.goTo).not.toHaveBeenCalled();
    });

    test('and takes a report from where this page ends, which is the next page', async () => {
      const page = 'epubcfi(/6/4!/4,/2/2,/2/8)';
      savedSince(page);
      h.config.positionTime = { location: page, at: Date.now() - 2 * HOUR };
      h.localProgress = { ...h.localProgress, location: page };
      const nextPage = 'epubcfi(/6/4!/4/2/8)';
      h.remote['progress'] = nextPage;
      renderHook(() => useKOSync('h1-view1'));
      await settle();
      expect(h.goTo).toHaveBeenCalledWith(nextPage);
    });

    test('nor sends the same page again, as leaving the window does not either', async () => {
      h.settings.kosync.strategy = 'silent';
      h.getProgressMock.mockResolvedValue(null);
      const { rerender } = renderHook(() => useKOSync('h1-view1'));
      await settle();
      await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);
      expect(h.updateProgressMock).toHaveBeenCalledTimes(1);

      const store = useSettingsStore.getState() as unknown as { settings: unknown };
      store.settings = { ...h.settings };
      rerender();
      await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);
      await leaveWindow();
      store.settings = h.settings;
      expect(h.updateProgressMock).toHaveBeenCalledTimes(1);

      moveTo(THERE, rerender);
      await leaveWindow();
      expect(h.updateProgressMock).toHaveBeenCalledTimes(2);
    });

    test('but sends it after reading elsewhere, even if that was not sent', async () => {
      h.settings.kosync.strategy = 'silent';
      h.getProgressMock.mockResolvedValue(null);
      const { rerender } = renderHook(() => useKOSync('h1-view1'));
      await settle();
      await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);

      h.updateProgressMock.mockResolvedValueOnce(false);
      moveTo(THERE, rerender);
      await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);
      moveTo(HERE, rerender);
      await advance(KOSYNC_PUSH_DEBOUNCE_MS + 500);
      expect(h.updateProgressMock).toHaveBeenCalledTimes(3);
    });
  });
});
