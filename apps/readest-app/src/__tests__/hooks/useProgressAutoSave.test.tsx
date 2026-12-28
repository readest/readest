// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

type Progress = { location: string } | null;

const h = vi.hoisted(() => {
  // Zustand-like store mock. Supports both destructure form `store()`
  // and selector form `store((s) => s.method)`.
  const makeStore = <T,>(state: T) => {
    const fn = <R,>(selector?: (s: T) => R) => (selector ? selector(state) : state) as R | T;
    (fn as unknown as { getState: () => T }).getState = () => state;
    return fn as {
      (): T;
      <R>(selector: (s: T) => R): R;
      getState: () => T;
    };
  };

  const state = {
    config: { location: 'cfi-loc', updatedAt: 1000 } as {
      location?: string;
      updatedAt: number;
      positionTime?: { location: string; at: number; isFirst?: true };
    },
    progress: { location: 'cfi-loc' } as Progress,
    previewMode: false,
    bookData: null as object | null,
  };

  return {
    makeStore,
    state,
    saveConfigMock: vi.fn(
      async (_env: unknown, _bookKey: string, _config: { location: string }) => {},
    ),
    flushLibraryMock: vi.fn(async () => {}),
  };
});

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: { name: 'env' } }),
}));

vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: h.makeStore({
    getConfig: () => h.state.config,
    getBookData: () => h.state.bookData,
    setConfig: (_key: string, patch: Partial<typeof h.state.config>) => {
      h.state.config = { ...h.state.config, ...patch };
    },
    saveConfig: h.saveConfigMock,
  }),
  // Named export consumed by the hook for unmount-time best-effort flush.
  flushPendingLibrarySave: h.flushLibraryMock,
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: h.makeStore({
    getProgress: () => h.state.progress,
    getViewState: () => ({ previewMode: h.state.previewMode }),
  }),
}));

// Progress moved to its own store to keep high-frequency setProgress
// writes from re-rendering the whole reader tree. The hook now reads via
// useBookProgress, so the test's mock state needs to flow through here.
vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => h.state.progress,
  getBookProgress: () => h.state.progress,
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: h.makeStore({ settings: { version: 1 } }),
}));

import { useProgressAutoSave } from '@/app/reader/hooks/useProgressAutoSave';
import { eventDispatcher } from '@/utils/event';
import { getPositionTime } from '@/utils/positionTime';
import { CFI } from '@/libs/document';
import { buildFeedBookUrl } from '@/services/rss/feedBookUrl';

const flushDebouncedSave = async () => {
  await act(async () => {
    // debounce 1000ms + inner setTimeout 500ms + slack
    vi.advanceTimersByTime(2000);
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
};

const setVisibility = (state: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
};

// Simulate the app losing the foreground (power button / HOME / app switch)
// WITHOUT advancing the debounce timers — the whole point is that the save
// must land before the ~1.5s debounce would have fired.
const backgroundApp = async () => {
  await act(async () => {
    setVisibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
};

const firePageHide = async () => {
  await act(async () => {
    window.dispatchEvent(new Event('pagehide'));
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  h.saveConfigMock.mockClear();
  h.flushLibraryMock.mockClear();
  h.state.config = { location: 'cfi-loc', updatedAt: 1000 };
  h.state.progress = { location: 'cfi-loc' };
  h.state.previewMode = false;
  h.state.bookData = null;
  setVisibility('visible');
});

afterEach(() => {
  vi.useRealTimers();
  setVisibility('visible');
  cleanup();
});

describe('useProgressAutoSave', () => {
  test('skips save on book open when location matches the loaded config', async () => {
    // Bug from issue #4222: opening a book where the in-memory location still
    // matches what was loaded from disk should not call saveConfig — doing so
    // would artificially bump config.updatedAt and let a stale local push
    // overwrite a newer server-side config (the progress someone else just
    // read on another device).
    renderHook(() => useProgressAutoSave('h1-view1'));
    await flushDebouncedSave();

    expect(h.saveConfigMock).not.toHaveBeenCalled();
  });

  test('saves once the location advances past the loaded position', async () => {
    const { rerender } = renderHook(() => useProgressAutoSave('h1-view1'));
    await flushDebouncedSave();
    expect(h.saveConfigMock).not.toHaveBeenCalled();

    // Simulate the reader advancing to a new location (either user pagination
    // or applyRemoteProgress.view.goTo). The config's location is what
    // setProgress would have updated, and progress reference changes too.
    h.state.config = { location: 'cfi-loc-next', updatedAt: 1000 };
    h.state.progress = { location: 'cfi-loc-next' };
    rerender();
    await flushDebouncedSave();

    expect(h.saveConfigMock).toHaveBeenCalledTimes(1);
  });

  test('saves while page turns keep coming, as a killed app gets no chance to', async () => {
    // Every turn puts the save off again, and nothing fires when the app is
    // killed in the foreground: the book reopened where the turns began.
    const { rerender } = renderHook(() => useProgressAutoSave('h1-view1'));
    await flushDebouncedSave();

    for (let turn = 1; turn <= 10; turn++) {
      h.state.config = { location: `cfi-turn-${turn}`, updatedAt: 1000 };
      h.state.progress = { location: `cfi-turn-${turn}` };
      rerender();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(700);
      });
    }

    const saved = h.saveConfigMock.mock.calls.map(([, , config]) => config.location);
    expect(saved).toEqual(['cfi-turn-8']);
  });

  test('saves when applyRemoteProgress moves the view to a newer remote location', async () => {
    // Mirrors the cross-device sync case: device opens at the local position
    // (loaded from disk), then the pull lands a newer remote position and
    // view.goTo(remote) fires. Auto-save must persist the new location so the
    // outgoing push carries the remote-applied progress, not the stale local.
    const { rerender } = renderHook(() => useProgressAutoSave('h1-view1'));
    await flushDebouncedSave();
    expect(h.saveConfigMock).not.toHaveBeenCalled();

    h.state.config = { location: 'cfi-remote', updatedAt: 1000 };
    h.state.progress = { location: 'cfi-remote' };
    rerender();
    await flushDebouncedSave();

    expect(h.saveConfigMock).toHaveBeenCalledTimes(1);
  });

  test('skips save while in preview mode', async () => {
    h.state.previewMode = true;
    h.state.config = { location: 'cfi-different', updatedAt: 1000 };
    h.state.progress = { location: 'cfi-different' };
    renderHook(() => useProgressAutoSave('h1-view1'));
    await flushDebouncedSave();

    expect(h.saveConfigMock).not.toHaveBeenCalled();
  });

  test('persists immediately when the app is backgrounded, before the debounce fires', async () => {
    // Issue #5859: on Android (worst on Boox e-ink) the app is frozen/killed
    // in the background well inside the ~1.5s save debounce, and no close event
    // fires on sleep/HOME/kill — only visibilitychange. The last page turn must
    // be written to disk the moment we lose the foreground.
    const { rerender } = renderHook(() => useProgressAutoSave('h1-view1'));
    await flushDebouncedSave();
    expect(h.saveConfigMock).not.toHaveBeenCalled();

    // User turns a page; the debounce is now pending but has NOT fired.
    h.state.config = { location: 'cfi-loc-next', updatedAt: 1000 };
    h.state.progress = { location: 'cfi-loc-next' };
    rerender();

    // Background the app without advancing any timers.
    await backgroundApp();

    expect(h.saveConfigMock).toHaveBeenCalledTimes(1);
  });

  test('persists on pagehide (webview teardown / reload)', async () => {
    const { rerender } = renderHook(() => useProgressAutoSave('h1-view1'));
    await flushDebouncedSave();

    h.state.config = { location: 'cfi-loc-next', updatedAt: 1000 };
    h.state.progress = { location: 'cfi-loc-next' };
    rerender();

    await firePageHide();

    expect(h.saveConfigMock).toHaveBeenCalledTimes(1);
  });

  // The library waits minutes for its save (#9862), and a killed app gets no
  // other chance to write the shelf's progress.
  test.each([
    ['is backgrounded', backgroundApp, 'resolve'],
    ['is torn down', firePageHide, 'resolve'],
    ['is backgrounded and the position fails to save', backgroundApp, 'reject'],
  ] as const)('saves the library after the position when the app %s', async (_name, leave, end) => {
    const { rerender } = renderHook(() => useProgressAutoSave('h1-view1'));
    await flushDebouncedSave();
    h.state.config = { location: 'cfi-loc-next', updatedAt: 1000 };
    h.state.progress = { location: 'cfi-loc-next' };
    rerender();
    const position = Promise.withResolvers<void>();
    h.saveConfigMock.mockReturnValueOnce(position.promise);

    await leave();
    expect(h.saveConfigMock).toHaveBeenCalledTimes(1);
    expect(h.flushLibraryMock).not.toHaveBeenCalled();

    await act(async () => {
      if (end === 'reject') position.reject(new Error('disk full'));
      else position.resolve();
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
    expect(h.flushLibraryMock).toHaveBeenCalledTimes(1);
  });

  // #7041: the close-time cloud push asks for this save first, so the push
  // carries the updatedAt of the position it sends.
  test('flush-progress-save persists a moved position at once', async () => {
    const { rerender } = renderHook(() => useProgressAutoSave('h1-view1'));
    await flushDebouncedSave();

    h.state.config = { location: 'cfi-loc-back', updatedAt: 1000 };
    h.state.progress = { location: 'cfi-loc-back' };
    rerender();

    await act(async () => {
      await eventDispatcher.dispatch('flush-progress-save', { bookKey: 'h2-view1' });
    });
    expect(h.saveConfigMock).not.toHaveBeenCalled();

    await act(async () => {
      await eventDispatcher.dispatch('flush-progress-save', { bookKey: 'h1-view1' });
    });
    expect(h.saveConfigMock).toHaveBeenCalledTimes(1);
  });

  test('does not double-write: a debounced save then a background flush persists once', async () => {
    const { rerender } = renderHook(() => useProgressAutoSave('h1-view1'));
    await flushDebouncedSave();

    h.state.config = { location: 'cfi-loc-next', updatedAt: 1000 };
    h.state.progress = { location: 'cfi-loc-next' };
    rerender();
    await flushDebouncedSave(); // debounce lands first
    expect(h.saveConfigMock).toHaveBeenCalledTimes(1);

    await backgroundApp(); // nothing new to write
    expect(h.saveConfigMock).toHaveBeenCalledTimes(1);
  });

  test('does not persist on background when nothing moved since open (issue #4222 guard)', async () => {
    renderHook(() => useProgressAutoSave('h1-view1'));
    await flushDebouncedSave();

    await backgroundApp();

    expect(h.saveConfigMock).not.toHaveBeenCalled();
  });

  test('skips background flush while in preview mode', async () => {
    h.state.previewMode = true;
    h.state.config = { location: 'cfi-different', updatedAt: 1000 };
    h.state.progress = { location: 'cfi-different' };
    renderHook(() => useProgressAutoSave('h1-view1'));
    await flushDebouncedSave();

    await backgroundApp();

    expect(h.saveConfigMock).not.toHaveBeenCalled();
  });

  test('keeps the time a page was turned to apart from what else is saved (#9374)', async () => {
    const page = 'epubcfi(/6/8!/4,/20/1:247,/30/1:323)';
    const largerFont = 'epubcfi(/6/8!/4,/18/1:0,/24/1:50)';
    const nextPage = 'epubcfi(/6/8!/4,/30/1:323,/44/1:12)';
    const show = async (location: string) => {
      h.state.config = { ...h.state.config, location };
      h.state.progress = { location };
      rerender();
      await flushDebouncedSave();
    };
    h.state.config = { location: page, updatedAt: 1000 };
    h.state.progress = { location: page };
    const { rerender } = renderHook(() => useProgressAutoSave('h1-view1'));
    await flushDebouncedSave();
    expect(h.state.config.positionTime).toEqual({ location: page, at: 1000 });

    await show(largerFont);
    expect(h.saveConfigMock).toHaveBeenCalledTimes(1);
    expect(h.state.config.positionTime).toEqual({ location: page, at: 1000 });

    const before = Date.now();
    await show(nextPage);
    expect(h.state.config.positionTime?.location).toBe(nextPage);
    expect(h.state.config.positionTime?.at).toBeGreaterThanOrEqual(before);
    expect(h.saveConfigMock.mock.calls.at(-1)?.[2]).toMatchObject({
      positionTime: h.state.config.positionTime,
    });
  });

  // Else a feed opens at its first page the next time (#9348).
  test('keeps the page read here when a synced place is in an article that is not', async () => {
    const own = { location: CFI.fake.fromIndex(12), at: 500 };
    const synced = [CFI.fake.fromIndex(19), CFI.fake.fromIndex(20)] as const;
    h.state.bookData = {
      book: { url: buildFeedBookUrl('https://example.org/feed.xml') },
      bookDoc: { sections: [{ id: '12' }] },
    };
    // From the library sync, before the feed opens.
    h.state.config = { location: synced[0], updatedAt: 1000, positionTime: own };
    const { rerender } = renderHook(() => useProgressAutoSave('h1-view1'));
    expect(h.state.config.positionTime).toEqual(own);

    // From the reader's own sync.
    h.state.config = { ...h.state.config, location: synced[1] };
    h.state.progress = { location: own.location };
    rerender();
    await flushDebouncedSave();
    expect(h.saveConfigMock.mock.calls.at(-1)?.[2]).toMatchObject({
      location: synced[1],
      positionTime: own,
    });
  });
});

test('marks the page a book never read here opens at, until another one is turned to', async () => {
  const first = 'epubcfi(/6/2!/4,/2,/6)';
  const next = 'epubcfi(/6/2!/4,/8,/12)';
  h.state.config = { updatedAt: 0 };
  h.state.progress = null;
  const { rerender } = renderHook(() => useProgressAutoSave('h1-view1'));
  const show = (location: string) => {
    h.state.config = { ...h.state.config, location };
    h.state.progress = { location };
    rerender();
  };
  // At once: the first pull can come before the save.
  show(first);
  expect(h.state.config.positionTime).toMatchObject({ location: first, isFirst: true });
  await flushDebouncedSave();
  expect(h.saveConfigMock.mock.calls.at(-1)?.[2]).toMatchObject({
    positionTime: { location: first, isFirst: true },
  });

  for (const location of [next, first]) {
    show(location);
    await flushDebouncedSave();
    expect(h.state.config.positionTime).toEqual({ location, at: expect.any(Number) });
  }
});

test('takes that mark off when the reader turns away and back before a save', async () => {
  const first = 'epubcfi(/6/2!/4,/2,/6)';
  h.state.config = { updatedAt: 0 };
  h.state.progress = null;
  const { rerender } = renderHook(() => useProgressAutoSave('h1-view1'));
  for (const location of [first, 'epubcfi(/6/2!/4,/8,/12)', first]) {
    h.state.config = { ...h.state.config, location };
    h.state.progress = { location };
    rerender();
  }
  await flushDebouncedSave();
  expect(h.state.config.positionTime).toEqual({ location: first, at: expect.any(Number) });
});

// KOSync compares it with the time of the server's place (#9374).
test('gives the first page no time until it is saved', async () => {
  const first = 'epubcfi(/6/2!/4,/2,/6)';
  h.state.config = { updatedAt: 0 };
  h.state.progress = null;
  const { rerender } = renderHook(() => useProgressAutoSave('h1-view1'));
  h.state.config = { ...h.state.config, location: first };
  h.state.progress = { location: first };
  rerender();
  expect(getPositionTime(h.state.config)).toBeFalsy();
  const before = Date.now();
  await flushDebouncedSave();
  expect(getPositionTime(h.state.config)).toBeGreaterThanOrEqual(before);
  expect(h.state.config.positionTime?.isFirst).toBe(true);
});

// A setting saved, or the book closed, right after it opened.
test('gives a first page saved without a time the time of its config', () => {
  const location = 'epubcfi(/6/2!/4,/2,/6)';
  const positionTime = { location, at: 0, isFirst: true } as const;
  h.state.config = { updatedAt: 1000, location, positionTime };
  h.state.progress = { location };
  renderHook(() => useProgressAutoSave('h1-view1'));
  expect(h.state.config.positionTime).toEqual({ location, at: 1000, isFirst: true });
});

test('saves that the mark is off when the reader is back on the saved page', async () => {
  const first = 'epubcfi(/6/2!/4,/2,/6)';
  h.state.config = { updatedAt: 0 };
  h.state.progress = null;
  const { rerender } = renderHook(() => useProgressAutoSave('h1-view1'));
  const show = (location: string) => {
    h.state.config = { ...h.state.config, location };
    h.state.progress = { location };
    rerender();
  };
  show(first);
  await flushDebouncedSave();
  show('epubcfi(/6/2!/4,/8,/12)');
  show(first);
  await flushDebouncedSave();
  expect(h.saveConfigMock.mock.calls.at(-1)?.[2]).toHaveProperty('positionTime', {
    location: first,
    at: expect.any(Number),
  });
});
