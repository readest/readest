// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

const HARDCOVER_SYNC_DEBOUNCE_MS = 10000;

const h = vi.hoisted(() => {
  const makeStore = <T,>(state: T) => {
    const fn = <R,>(selector?: (s: T) => R) => (selector ? selector(state) : state) as R | T;
    (fn as unknown as { getState: () => T }).getState = () => state;
    return fn as {
      (): T;
      <R>(selector: (s: T) => R): R;
      getState: () => T;
    };
  };

  const book = { hash: 'h1', format: 'EPUB', metaHash: 'm1' };

  return {
    makeStore,
    UnmatchedError: class extends Error {},
    AuthError: class extends Error {},
    book,
    // Mutable settings — tests flip `hardcover.autoSync` between renders.
    settings: {
      hardcover: {
        enabled: true,
        accessToken: 'tok',
        autoSync: false,
        lastSyncedAt: 0,
      } as {
        enabled: boolean;
        accessToken: string;
        oauth?: { accessToken: string };
        autoSync?: boolean;
        lastSyncedAt: number;
      },
    },
    config: {
      progress: [5, 100] as [number, number],
      booknotes: [] as Array<{ type: string; deletedAt?: number }>,
      hardcover: undefined as { bookId: number; title: string } | undefined,
    },
    state: {
      progress: { location: 'cfi-loc' } as { location: string } | null,
      // The reader's position, as readerStore holds it.
      local: {} as {
        location: string;
        sectionLabel: string;
        pageinfo: { current: number; next?: number; total: number };
        section: { current: number; total: number };
      },
      isFixedLayout: false,
      // 100 locations of 1500 bytes, the grid foliate pages a reflowable book by.
      linearSize: 150000,
    },
    resolvedLink: { bookId: 202, title: 'Resolved Title' },
    setSettingsMock: vi.fn(),
    saveSettingsMock: vi.fn(async () => {}),
    setConfigMock: vi.fn(),
    saveConfigMock: vi.fn(async () => {}),
    clientCtorMock: vi.fn(),
    pushProgressMock: vi.fn(async () => ({ bookId: 202, title: 'Resolved Title' })),
    pullProgressMock: vi.fn(
      async (): Promise<{
        link: { bookId: number; title: string };
        progress: { current: number; total: number; unit: 'pages' | 'seconds' } | null;
      }> => ({
        link: { bookId: 202, title: 'Resolved Title' },
        progress: { current: 144, total: 300, unit: 'pages' },
      }),
    ),
    goToFractionMock: vi.fn(),
    goToMock: vi.fn(),
    syncBookNotesMock: vi.fn(async () => ({
      inserted: 1,
      updated: 0,
      skipped: 0,
      link: { bookId: 202, title: 'Resolved Title' },
    })),
    toasts: [] as Array<{ message: string; type: string }>,
    hints: [] as string[],
    eventListeners: new Map<string, Set<(e: CustomEvent) => void>>(),
  };
});

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: { getAppService: async () => ({}) } }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: h.makeStore({
    settings: h.settings,
    setSettings: h.setSettingsMock,
    saveSettings: h.saveSettingsMock,
  }),
}));

vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(
    h.makeStore({
      getConfig: () => h.config,
      getBookData: () => ({
        book: h.book,
        isFixedLayout: h.state.isFixedLayout,
        bookDoc: { sections: [{ size: h.state.linearSize, linear: 'yes' }] },
      }),
      setConfig: h.setConfigMock,
      saveConfig: h.saveConfigMock,
    }),
  ),
}));

vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => h.state.progress,
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: h.makeStore({
    getView: () => ({ goToFraction: h.goToFractionMock, goTo: h.goToMock }),
    getProgress: () => h.state.local,
  }),
}));

vi.mock('@/services/hardcover', () => ({
  HardcoverClient: class {
    constructor() {
      h.clientCtorMock();
    }
    pushProgress() {
      return h.pushProgressMock();
    }
    pullProgress() {
      return h.pullProgressMock();
    }
    syncBookNotes() {
      return h.syncBookNotesMock();
    }
  },
  HardcoverSyncMapStore: class {},
  HardcoverUnmatchedError: h.UnmatchedError,
  HardcoverAuthError: h.AuthError,
  isHardcoverConnected: (hc?: { accessToken?: string; oauth?: { accessToken?: string } }) =>
    !!(hc?.accessToken || hc?.oauth?.accessToken),
  createHardcoverTokenStore: vi.fn(),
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
    dispatch: (name: string, detail: unknown) => {
      if (name === 'toast') h.toasts.push(detail as { message: string; type: string });
      if (name === 'hint') h.hints.push((detail as { message: string }).message);
      const listeners = h.eventListeners.get(name);
      if (!listeners) return;
      const event = new CustomEvent(name, { detail });
      for (const fn of [...listeners]) fn(event);
    },
  },
}));

import { useHardcoverSync } from '@/app/reader/hooks/useHardcoverSync';
import { useHardcoverSyncStore } from '@/store/hardcoverSyncStore';

const flushMicrotasks = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

const advance = async (ms: number) => {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await flushMicrotasks();
  });
};

const dispatch = (name: string, detail: unknown) =>
  h.eventListeners.get(name)?.forEach((fn) => fn(new CustomEvent(name, { detail })));

beforeEach(() => {
  vi.useFakeTimers();
  h.settings.hardcover = { enabled: true, accessToken: 'tok', autoSync: false, lastSyncedAt: 0 };
  h.config = { progress: [5, 100], booknotes: [], hardcover: undefined };
  h.state.progress = { location: 'cfi-loc' };
  h.state.local = {
    location: 'cfi-loc',
    sectionLabel: 'Chapter 5',
    pageinfo: { current: 31, total: 100 },
    section: { current: 2, total: 10 },
  };
  h.state.isFixedLayout = false;
  h.state.linearSize = 150000;
  h.clientCtorMock.mockClear();
  h.pushProgressMock.mockClear();
  h.pullProgressMock.mockClear();
  h.goToFractionMock.mockClear();
  h.goToMock.mockClear();
  h.syncBookNotesMock.mockClear();
  h.setSettingsMock.mockClear();
  h.saveSettingsMock.mockClear();
  h.setConfigMock.mockClear();
  h.saveConfigMock.mockClear();
  h.toasts.length = 0;
  h.hints.length = 0;
  h.eventListeners.clear();
  useHardcoverSyncStore.setState({ byBook: {} });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe('useHardcoverSync auto sync', () => {
  test('pushes progress automatically (silently) on page turn when autoSync is on', async () => {
    h.settings.hardcover.autoSync = true;
    const { rerender } = renderHook(() => useHardcoverSync('h1-view1'));

    // Simulate a page turn.
    h.state.progress = { location: 'cfi-loc-2' };
    rerender();
    await advance(HARDCOVER_SYNC_DEBOUNCE_MS + 100);

    expect(h.pushProgressMock).toHaveBeenCalledTimes(1);
    // Auto-sync must be silent — no success toast on every page turn.
    expect(h.toasts).toHaveLength(0);
  });

  test('does NOT auto-push progress when autoSync is off', async () => {
    h.settings.hardcover.autoSync = false;
    const { rerender } = renderHook(() => useHardcoverSync('h1-view1'));

    h.state.progress = { location: 'cfi-loc-2' };
    rerender();
    await advance(HARDCOVER_SYNC_DEBOUNCE_MS + 100);

    expect(h.pushProgressMock).not.toHaveBeenCalled();
  });

  test('pushes notes automatically when booknotes change and autoSync is on', async () => {
    h.settings.hardcover.autoSync = true;
    const { rerender } = renderHook(() => useHardcoverSync('h1-view1'));

    h.config = { progress: [5, 100], booknotes: [{ type: 'annotation' }], hardcover: undefined };
    rerender();
    await advance(HARDCOVER_SYNC_DEBOUNCE_MS + 100);

    expect(h.syncBookNotesMock).toHaveBeenCalledTimes(1);
  });

  test('does NOT auto-push notes when autoSync is off', async () => {
    h.settings.hardcover.autoSync = false;
    const { rerender } = renderHook(() => useHardcoverSync('h1-view1'));

    h.config = { progress: [5, 100], booknotes: [{ type: 'annotation' }], hardcover: undefined };
    rerender();
    await advance(HARDCOVER_SYNC_DEBOUNCE_MS + 100);

    expect(h.syncBookNotesMock).not.toHaveBeenCalled();
  });

  test('flush-hardcover-sync flushes a pending auto-push immediately', async () => {
    h.settings.hardcover.autoSync = true;
    const { rerender } = renderHook(() => useHardcoverSync('h1-view1'));

    h.state.progress = { location: 'cfi-loc-2' };
    rerender();

    // Without advancing the full debounce window, the close-flush event should
    // force the pending push out.
    await act(async () => {
      dispatch('flush-hardcover-sync', { bookKey: 'h1-view1' });
      await flushMicrotasks();
    });

    expect(h.pushProgressMock).toHaveBeenCalledTimes(1);
  });
});

describe('useHardcoverSync Readest Cloud sync event', () => {
  test('sync-book-progress does not push Hardcover', async () => {
    h.settings.hardcover.autoSync = true;
    const { rerender } = renderHook(() => useHardcoverSync('h1-view1'));

    h.state.progress = { location: 'cfi-loc-2' };
    rerender();
    await act(async () => {
      dispatch('sync-book-progress', { bookKey: 'h1-view1' });
      await flushMicrotasks();
    });

    expect(h.pushProgressMock).not.toHaveBeenCalled();
  });
});

describe('useHardcoverSync remembers the matched book (#5846)', () => {
  test('records the resolved Hardcover book after a manual progress push when none is linked', async () => {
    renderHook(() => useHardcoverSync('h1-view1'));

    await act(async () => {
      dispatch('hardcover-push-progress', { bookKey: 'h1-view1' });
      await flushMicrotasks();
    });

    expect(h.saveConfigMock).toHaveBeenCalledTimes(1);
    expect(h.saveConfigMock).toHaveBeenCalledWith(
      expect.anything(),
      'h1-view1',
      expect.objectContaining({ hardcover: h.resolvedLink }),
      h.settings,
    );
    expect(h.setConfigMock).toHaveBeenCalledWith('h1-view1', { hardcover: h.resolvedLink });
  });

  test('records the resolved Hardcover book after a notes push', async () => {
    h.config = { progress: [5, 100], booknotes: [{ type: 'annotation' }], hardcover: undefined };
    renderHook(() => useHardcoverSync('h1-view1'));

    await act(async () => {
      dispatch('hardcover-push-notes', { bookKey: 'h1-view1' });
      await flushMicrotasks();
    });

    expect(h.setConfigMock).toHaveBeenCalledWith('h1-view1', { hardcover: h.resolvedLink });
  });

  test('leaves the config alone when the same book is already linked', async () => {
    h.config = { progress: [5, 100], booknotes: [], hardcover: { ...h.resolvedLink } };
    renderHook(() => useHardcoverSync('h1-view1'));

    await act(async () => {
      dispatch('hardcover-push-progress', { bookKey: 'h1-view1' });
      await flushMicrotasks();
    });

    expect(h.pushProgressMock).toHaveBeenCalledTimes(1);
    expect(h.saveConfigMock).not.toHaveBeenCalled();
    expect(h.setConfigMock).not.toHaveBeenCalled();
  });

  test('never overwrites a link the user stored while the push was in flight', async () => {
    // The push snapshot had no link; the user picked a different book in
    // "Link Book" before it resolved. The manual choice must survive.
    h.config = { progress: [5, 100], booknotes: [], hardcover: { bookId: 999, title: 'Chosen' } };
    renderHook(() => useHardcoverSync('h1-view1'));

    await act(async () => {
      dispatch('hardcover-push-progress', { bookKey: 'h1-view1' });
      await flushMicrotasks();
    });

    expect(h.pushProgressMock).toHaveBeenCalledTimes(1);
    expect(h.saveConfigMock).not.toHaveBeenCalled();
    expect(h.setConfigMock).not.toHaveBeenCalled();
  });

  test('reports a failed manual push instead of claiming success', async () => {
    h.pushProgressMock.mockRejectedValueOnce(new Error('Unable to resolve this book in Hardcover'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    renderHook(() => useHardcoverSync('h1-view1'));

    await act(async () => {
      dispatch('hardcover-push-progress', { bookKey: 'h1-view1' });
      await flushMicrotasks();
    });

    expect(h.toasts).toEqual([
      {
        message: 'Hardcover progress sync failed: {{error}}',
        type: 'error',
      },
    ]);
    expect(h.saveConfigMock).not.toHaveBeenCalled();
  });
});

describe('useHardcoverSync silent manual push (sync row)', () => {
  const pushAll = async (detail: object) =>
    act(async () => {
      dispatch('hardcover-push-progress', { bookKey: 'h1-view1', ...detail });
      dispatch('hardcover-push-notes', { bookKey: 'h1-view1', ...detail });
      await flushMicrotasks();
    });

  test('pushes without any toast, including when Hardcover is not configured', async () => {
    h.config = { progress: [5, 100], booknotes: [{ type: 'annotation' }], hardcover: undefined };
    renderHook(() => useHardcoverSync('h1-view1'));

    await pushAll({ silent: true });
    expect(h.pushProgressMock).toHaveBeenCalledTimes(1);
    expect(h.syncBookNotesMock).toHaveBeenCalledTimes(1);
    expect(h.toasts).toHaveLength(0);

    h.settings.hardcover.enabled = false;
    await pushAll({ silent: true });
    expect(h.pushProgressMock).toHaveBeenCalledTimes(1);
    expect(h.toasts).toHaveLength(0);

    await pushAll({});
    expect(h.toasts.map((t) => t.message)).toContain('Configure Hardcover in Settings first.');
  });
});

describe('useHardcoverSync push health store', () => {
  test('counts a push while running, records a failure even when silent, and clears it on success', async () => {
    let finish!: () => void;
    h.pushProgressMock.mockImplementationOnce(
      () => new Promise((resolve) => (finish = () => resolve(h.resolvedLink))),
    );
    h.pushProgressMock.mockRejectedValueOnce(new Error('offline'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    renderHook(() => useHardcoverSync('h1-view1'));
    const push = () =>
      act(async () => {
        dispatch('hardcover-push-progress', { bookKey: 'h1-view1', silent: true });
        await flushMicrotasks();
      });
    const state = () => useHardcoverSyncStore.getState().byBook['h1-view1'];

    await push();
    expect(state()?.pending).toBe(1);
    await act(async () => {
      finish();
      await flushMicrotasks();
    });
    expect(state()).toMatchObject({ pending: 0, lastError: null });

    await push();
    expect(state()).toMatchObject({ pending: 0, lastError: 'offline' });

    await push();
    expect(state()).toMatchObject({ pending: 0, lastError: null });
  });

  test('a book Hardcover cannot match is not a failure', async () => {
    h.pushProgressMock.mockRejectedValueOnce(
      new h.UnmatchedError('Unable to resolve this book in Hardcover'),
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});
    renderHook(() => useHardcoverSync('h1-view1'));

    await act(async () => {
      dispatch('hardcover-push-progress', { bookKey: 'h1-view1', silent: true });
      await flushMicrotasks();
    });

    expect(useHardcoverSyncStore.getState().byBook['h1-view1']).toEqual({
      pending: 0,
      lastError: null,
    });
  });

  test('an auth failure toasts a reconnect hint instead of the raw error', async () => {
    h.pushProgressMock.mockRejectedValueOnce(new h.AuthError('Hardcover token was rejected'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    renderHook(() => useHardcoverSync('h1-view1'));

    await act(async () => {
      dispatch('hardcover-push-progress', { bookKey: 'h1-view1' });
      await flushMicrotasks();
    });

    expect(h.toasts).toEqual([
      { message: 'Authentication failed. Reconnect in Settings.', type: 'error' },
    ]);
  });
});

describe('useHardcoverSync client sharing', () => {
  const noteConfig = () => ({
    progress: [5, 100] as [number, number],
    booknotes: [{ type: 'annotation' }],
    hardcover: undefined,
  });

  test('shares one client across pushes and rebuilds it when the token changes', async () => {
    h.config = noteConfig();
    const { result } = renderHook(() => useHardcoverSync('h1-view1'));

    await act(async () => {
      await result.current.pushProgress();
      await result.current.pushNotes();
    });
    expect(h.clientCtorMock).toHaveBeenCalledTimes(1);

    h.settings.hardcover.accessToken = 'tok2';
    await act(async () => {
      await result.current.pushProgress();
    });
    expect(h.clientCtorMock).toHaveBeenCalledTimes(2);
  });

  test('rebuilds the client when an OAuth login is reconnected', async () => {
    h.config = noteConfig();
    h.settings.hardcover = {
      ...h.settings.hardcover,
      accessToken: '',
      oauth: { accessToken: 'a1' },
    };
    const { result } = renderHook(() => useHardcoverSync('h1-view1'));

    await act(async () => {
      await result.current.pushProgress();
      await result.current.pushProgress();
    });
    expect(h.clientCtorMock).toHaveBeenCalledTimes(1);

    h.settings.hardcover.oauth = { accessToken: 'a2' };
    await act(async () => {
      await result.current.pushProgress();
    });
    expect(h.clientCtorMock).toHaveBeenCalledTimes(2);
  });

  test('runs overlapping notes pushes one at a time', async () => {
    h.config = noteConfig();
    let active = 0;
    let maxActive = 0;
    h.syncBookNotesMock.mockImplementation(async () => {
      maxActive = Math.max(maxActive, ++active);
      await Promise.resolve();
      await Promise.resolve();
      active--;
      return { inserted: 0, updated: 0, skipped: 1, link: h.resolvedLink };
    });
    const { result } = renderHook(() => useHardcoverSync('h1-view1'));

    await act(async () => {
      await Promise.all([result.current.pushNotes(), result.current.pushNotes()]);
    });
    expect(h.syncBookNotesMock).toHaveBeenCalledTimes(2);
    expect(maxActive).toBe(1);
  });

  test('runs notes pushes of one book open in both Parallel Read panes one at a time', async () => {
    h.config = noteConfig();
    let active = 0;
    let maxActive = 0;
    h.syncBookNotesMock.mockImplementation(async () => {
      maxActive = Math.max(maxActive, ++active);
      await Promise.resolve();
      await Promise.resolve();
      active--;
      return { inserted: 0, updated: 0, skipped: 1, link: h.resolvedLink };
    });
    const left = renderHook(() => useHardcoverSync('h1-view1'));
    const right = renderHook(() => useHardcoverSync('h1-view2'));

    await act(async () => {
      await Promise.all([left.result.current.pushNotes(), right.result.current.pushNotes()]);
    });
    expect(h.syncBookNotesMock).toHaveBeenCalledTimes(2);
    expect(maxActive).toBe(1);
  });
});

describe('useHardcoverSync manual pull (#8725)', () => {
  const pull = async () =>
    act(async () => {
      dispatch('hardcover-pull-progress', { bookKey: 'h1-view1' });
      await flushMicrotasks();
    });

  test('asks before going to the Hardcover position, then goes there', async () => {
    const { result } = renderHook(() => useHardcoverSync('h1-view1'));

    await pull();
    // 144 of 300 is page 48 of 100 here: its middle.
    expect(result.current.pullPrompt).toEqual({
      target: { fraction: 0.475 },
      page: 47,
      local: { preview: 'Chapter 5 (32.00%)' },
      remote: { device: 'Hardcover', preview: 'Page {{page}} of {{total}} ({{percentage}}%)' },
    });
    expect(h.goToFractionMock).not.toHaveBeenCalled();
    // A pull remembers the book it matched, as a push does.
    expect(h.setConfigMock).toHaveBeenCalledWith('h1-view1', { hardcover: h.resolvedLink });

    act(() => result.current.resolvePull(true));
    expect(h.goToFractionMock).toHaveBeenCalledWith(0.475);
    expect(h.hints).toEqual(['Reading Progress Synced']);
    expect(result.current.pullPrompt).toBeNull();
  });

  test('staying on this device leaves the position alone', async () => {
    const { result } = renderHook(() => useHardcoverSync('h1-view1'));

    await pull();
    act(() => result.current.resolvePull(false));

    expect(h.goToFractionMock).not.toHaveBeenCalled();
    expect(result.current.pullPrompt).toBeNull();
  });

  test('shows the time listened as a percentage', async () => {
    h.pullProgressMock.mockResolvedValueOnce({
      link: h.resolvedLink,
      progress: { current: 14500, total: 58000, unit: 'seconds' },
    });
    const { result } = renderHook(() => useHardcoverSync('h1-view1'));

    await pull();
    expect(result.current.pullPrompt).toMatchObject({
      target: { fraction: 0.245 },
      remote: { preview: 'Approximately {{percentage}}%' },
    });
  });

  test('goes back to the page a fixed-layout book pushed from', async () => {
    // Page 50 of 200 pushes 75 of 300; pulling that back must land on page 50
    // (index 49), not on the page after it.
    h.state.isFixedLayout = true;
    h.state.local = { ...h.state.local, section: { current: 9, total: 200 } };
    h.pullProgressMock.mockResolvedValueOnce({
      link: h.resolvedLink,
      progress: { current: 75, total: 300, unit: 'pages' },
    });
    const { result } = renderHook(() => useHardcoverSync('h1-view1'));

    await pull();
    act(() => result.current.resolvePull(true));
    expect(h.goToMock).toHaveBeenCalledWith(49);
    expect(h.goToFractionMock).not.toHaveBeenCalled();
  });

  test('goes to the middle of the page on the byte grid when the book is no whole number of pages', async () => {
    // 148,501 bytes still make 100 pages, the last one short: page 57's middle
    // is byte 84,750, not 56.5% of the book.
    h.state.linearSize = 148501;
    h.pullProgressMock.mockResolvedValueOnce({
      link: h.resolvedLink,
      progress: { current: 171, total: 300, unit: 'pages' },
    });
    const { result } = renderHook(() => useHardcoverSync('h1-view1'));

    await pull();
    act(() => result.current.resolvePull(true));
    expect(h.goToFractionMock).toHaveBeenCalledWith(84750 / 148501);
  });

  test('aims inside the last page when it is shorter than the others', async () => {
    // Page 100 holds bytes 148,500 to 148,501: its middle, not the book's end,
    // which a non-linear appendix after it would take.
    h.state.linearSize = 148501;
    h.pullProgressMock.mockResolvedValueOnce({
      link: h.resolvedLink,
      progress: { current: 300, total: 300, unit: 'pages' },
    });
    const { result } = renderHook(() => useHardcoverSync('h1-view1'));

    await pull();
    act(() => result.current.resolvePull(true));
    expect(h.goToFractionMock).toHaveBeenCalledWith(148500.5 / 148501);
  });

  test('compares with where the reader is once Hardcover answers', async () => {
    // Page 32 is Hardcover's 96 of 300, but the reader turned to page 60 while
    // the request was out.
    h.pullProgressMock.mockImplementationOnce(async () => {
      h.state.local = { ...h.state.local, sectionLabel: '', pageinfo: { current: 59, total: 100 } };
      return { link: h.resolvedLink, progress: { current: 96, total: 300, unit: 'pages' } };
    });
    const { result } = renderHook(() => useHardcoverSync('h1-view1'));

    await pull();
    expect(result.current.pullPrompt).toMatchObject({
      local: { preview: 'Page {{page}} of {{total}} ({{percentage}}%)' },
    });
    expect(h.hints).toEqual([]);
  });

  test('only hints when the page Hardcover maps to is on screen, though it pushes another number', async () => {
    // No page of 69 pushes Hardcover's 2 of 92: page 2 is where it lands, and
    // page 2 pushes 3. Going there again would not move.
    h.state.isFixedLayout = true;
    h.state.local = { ...h.state.local, section: { current: 1, total: 69 } };
    h.pullProgressMock.mockResolvedValueOnce({
      link: h.resolvedLink,
      progress: { current: 2, total: 92, unit: 'pages' },
    });
    const { result } = renderHook(() => useHardcoverSync('h1-view1'));

    await pull();
    expect(result.current.pullPrompt).toBeNull();
    expect(h.hints).toEqual(['Reading Progress Synced']);
  });

  test('counts the first page as Hardcover page 1, as a push does', async () => {
    h.state.local = { ...h.state.local, pageinfo: { current: 0, total: 200 } };
    h.pullProgressMock.mockResolvedValueOnce({
      link: h.resolvedLink,
      progress: { current: 1, total: 50, unit: 'pages' },
    });
    const { result } = renderHook(() => useHardcoverSync('h1-view1'));

    await pull();
    expect(result.current.pullPrompt).toBeNull();
    expect(h.hints).toEqual(['Reading Progress Synced']);
  });

  test('Auto Sync writes nothing back from the page a pull found the reader already on', async () => {
    // Page 2 of 69 is where Hardcover's 2 of 92 maps to, but pushes 3.
    h.settings.hardcover.autoSync = true;
    h.state.isFixedLayout = true;
    h.state.local = { ...h.state.local, section: { current: 0, total: 69 } };
    h.pullProgressMock.mockResolvedValueOnce({
      link: h.resolvedLink,
      progress: { current: 2, total: 92, unit: 'pages' },
    });
    const { rerender } = renderHook(() => useHardcoverSync('h1-view1'));
    await advance(HARDCOVER_SYNC_DEBOUNCE_MS + 100);
    h.pushProgressMock.mockClear();

    // The reader turns to page 2 and pulls before Auto Sync pushes it.
    h.state.progress = { location: 'page-2' };
    h.state.local = { ...h.state.local, section: { current: 1, total: 69 } };
    rerender();
    await pull();
    expect(h.hints).toEqual(['Reading Progress Synced']);
    await advance(HARDCOVER_SYNC_DEBOUNCE_MS + 100);
    expect(h.pushProgressMock).not.toHaveBeenCalled();

    h.state.progress = { location: 'page-3' };
    h.state.local = { ...h.state.local, section: { current: 2, total: 69 } };
    rerender();
    await advance(HARDCOVER_SYNC_DEBOUNCE_MS + 100);
    expect(h.pushProgressMock).toHaveBeenCalledTimes(1);
  });

  test('Auto Sync writes nothing back while the reader stays on the pulled page', async () => {
    h.settings.hardcover.autoSync = true;
    const { result, rerender } = renderHook(() => useHardcoverSync('h1-view1'));
    await advance(HARDCOVER_SYNC_DEBOUNCE_MS + 100);
    h.pushProgressMock.mockClear();

    await pull();
    act(() => result.current.resolvePull(true));
    // Lands on page 48 of 100, which holds Hardcover's 144 of 300.
    h.state.progress = { location: 'landed' };
    h.state.local = { ...h.state.local, pageinfo: { current: 47, total: 100 } };
    rerender();
    await advance(HARDCOVER_SYNC_DEBOUNCE_MS + 100);
    expect(h.pushProgressMock).not.toHaveBeenCalled();

    // Reading on pushes again.
    h.state.progress = { location: 'read-on' };
    h.state.local = { ...h.state.local, pageinfo: { current: 49, total: 100 } };
    rerender();
    await advance(HARDCOVER_SYNC_DEBOUNCE_MS + 100);
    expect(h.pushProgressMock).toHaveBeenCalledTimes(1);
  });

  test('does not ask when a push from the pages shown would write the same page', async () => {
    // Seen on Hardcover's own numbers: the spread from location 30 to 32 of 112
    // holds the page that pushed 27 of 92, though its first page pushes 25.
    h.state.local = { ...h.state.local, pageinfo: { current: 30, next: 32, total: 112 } };
    h.pullProgressMock.mockResolvedValueOnce({
      link: h.resolvedLink,
      progress: { current: 27, total: 92, unit: 'pages' },
    });
    const { result } = renderHook(() => useHardcoverSync('h1-view1'));

    await pull();
    expect(result.current.pullPrompt).toBeNull();
    expect(h.hints).toEqual(['Reading Progress Synced']);
  });

  test('asks when Hardcover is a whole screen away', async () => {
    h.state.local = { ...h.state.local, pageinfo: { current: 27, next: 29, total: 112 } };
    h.pullProgressMock.mockResolvedValueOnce({
      link: h.resolvedLink,
      progress: { current: 27, total: 92, unit: 'pages' },
    });
    const { result } = renderHook(() => useHardcoverSync('h1-view1'));

    await pull();
    expect(result.current.pullPrompt).not.toBeNull();
  });

  test('does not ask when the reader is already on that page', async () => {
    // 96 of 300 pages and page 32 of 100 here are the same place.
    h.pullProgressMock.mockResolvedValueOnce({
      link: h.resolvedLink,
      progress: { current: 96, total: 300, unit: 'pages' },
    });
    const { result } = renderHook(() => useHardcoverSync('h1-view1'));

    await pull();
    expect(result.current.pullPrompt).toBeNull();
    expect(h.goToFractionMock).not.toHaveBeenCalled();
    expect(h.hints).toEqual(['Reading Progress Synced']);
  });

  test('says so when Hardcover has no progress for the book', async () => {
    h.pullProgressMock.mockResolvedValueOnce({ link: h.resolvedLink, progress: null });
    const { result } = renderHook(() => useHardcoverSync('h1-view1'));

    await pull();
    expect(result.current.pullPrompt).toBeNull();
    expect(h.toasts).toEqual([
      { message: 'Hardcover has no reading progress for this book.', type: 'info' },
    ]);
  });

  test('reports a failed pull', async () => {
    h.pullProgressMock.mockRejectedValueOnce(new h.UnmatchedError('Unable to resolve'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result } = renderHook(() => useHardcoverSync('h1-view1'));

    await pull();
    expect(result.current.pullPrompt).toBeNull();
    expect(h.toasts).toEqual([
      { message: 'Hardcover progress sync failed: {{error}}', type: 'error' },
    ]);
  });
});
