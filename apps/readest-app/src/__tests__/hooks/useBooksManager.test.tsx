// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { eventDispatcher } from '@/utils/event';

// initViewState rejects with "Book not found" when a library reload drops the
// in-memory entry (readerStore). appendBook / openBookInReader call it
// fire-and-forget, so the rejection surfaced as an unhandled rejection
// (READEST-1V). The hook must catch it and surface a toast instead.
const h = vi.hoisted(() => ({
  initViewStateMock: vi.fn(() => Promise.resolve()),
  setBookKeysMock: vi.fn(),
  setSideBarBookKeyMock: vi.fn(),
  bookKeys: [] as string[],
  viewStates: {} as Record<string, { inited: boolean; view: object | null }>,
  hasProgress: true,
  progressListeners: new Set<() => void>(),
  viewListeners: new Set<(state: object) => void>(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => ({ toString: () => '' }),
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {} }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: Object.assign(
    (select: (s: object) => unknown) =>
      select({
        bookKeys: h.bookKeys,
        setBookKeys: h.setBookKeysMock,
        initViewState: h.initViewStateMock,
      }),
    {
      getState: () => ({
        getView: () => null,
        setPreviewMode: vi.fn(),
        viewStates: h.viewStates,
        getProgress: () => (h.hasProgress ? {} : null),
      }),
      subscribe: (listener: (state: object) => void) => {
        h.viewListeners.add(listener);
        return () => h.viewListeners.delete(listener);
      },
    },
  ),
}));
vi.mock('@/store/readerProgressStore', () => ({
  useReaderProgressStore: {
    subscribe: (listener: () => void) => {
      h.progressListeners.add(listener);
      return () => h.progressListeners.delete(listener);
    },
  },
}));
vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: (select: (s: object) => unknown) =>
    select({ sideBarBookKey: null, setSideBarBookKey: h.setSideBarBookKeyMock }),
}));
vi.mock('@/store/parallelViewStore', () => ({
  useParallelViewStore: (select: (s: object) => unknown) => select({ setParallel: vi.fn() }),
}));
vi.mock('@/utils/nav', () => ({ navigateToReader: vi.fn() }));

import useBooksManager from '@/app/reader/hooks/useBooksManager';
import { setPendingTTSAutoplay } from '@/utils/ttsAutoplay';
import { navigateToReader } from '@/utils/nav';

describe('useBooksManager open-failure handling', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    h.bookKeys = [];
    h.viewStates = {};
    h.hasProgress = true;
    h.progressListeners.clear();
    h.viewListeners.clear();
    setPendingTTSAutoplay(null);
  });

  it('toasts instead of leaking an unhandled rejection when the book is missing (READEST-1V)', async () => {
    h.initViewStateMock.mockReturnValueOnce(Promise.reject(new Error('Book not found')));
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');

    const { result } = renderHook(() => useBooksManager());

    await act(async () => {
      result.current.appendBook('missing-hash', true, false);
      // Flush the rejected initViewState microtask chain.
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(dispatchSpy).toHaveBeenCalledWith('toast', expect.objectContaining({ type: 'error' }));
    dispatchSpy.mockRestore();
  });

  // Cold-restore autoplay: the app relaunches straight into the reader with the
  // target book ALREADY mounted, and the `readest://book/{hash}?autoplay=tts`
  // deep link lands after the mount-time consumption effect has run. The
  // open-book-in-reader dispatch then hits the "existing" branch, which only
  // focuses the book — bookKeys never changes, so without consuming there the
  // pending autoplay is dropped and read-aloud never starts.
  it('starts TTS for an autoplay deep link when the book is already open', async () => {
    h.bookKeys = ['hash1-abc'];
    h.viewStates = { 'hash1-abc': { inited: true, view: {} } };
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');

    renderHook(() => useBooksManager());

    await act(async () => {
      // Deep link arrives after mount (library hydration finished late).
      setPendingTTSAutoplay('hash1');
      eventDispatcher.dispatch('open-book-in-reader', { bookHash: 'hash1' });
      await Promise.resolve();
    });

    expect(dispatchSpy).toHaveBeenCalledWith('tts-speak', { bookKey: 'hash1-abc' });
    dispatchSpy.mockRestore();
  });

  // #8019: a link or "Open with" switches the open book in place. Pushing the
  // new URL left the old book's URL behind it, so Back closed the book and
  // landed on that URL, a reader with no book that spins forever.
  it('replaces the reader URL when a link switches the open book', async () => {
    h.bookKeys = ['hashA-abc'];
    renderHook(() => useBooksManager());

    await act(async () => {
      eventDispatcher.dispatch('open-book-in-reader', { bookHash: 'hashB' });
      await Promise.resolve();
    });

    expect(navigateToReader).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(Array),
      '',
      expect.objectContaining({ replace: true }),
    );
  });

  it('pushes the reader URL when a book opens beside the current one', async () => {
    h.bookKeys = ['hashA-abc'];
    const { result } = renderHook(() => useBooksManager());

    await act(async () => {
      result.current.appendBook('hashB', true, false);
      await Promise.resolve();
    });

    expect(navigateToReader).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(Array),
      '',
      expect.not.objectContaining({ replace: true }),
    );
  });

  // #10123: nothing puts the view of a book closed while loading back, not even as failed.
  it('stops waiting for a book that is closed while it loads', async () => {
    h.bookKeys = ['hash1-abc'];
    h.viewStates = { 'hash1-abc': { inited: false, view: null } };
    renderHook(() => useBooksManager());
    await act(async () => {
      setPendingTTSAutoplay('hash1');
      eventDispatcher.dispatch('open-book-in-reader', { bookHash: 'hash1', cfi: 'epubcfi(/6/4)' });
      await Promise.resolve();
    });
    expect([h.viewListeners.size, h.progressListeners.size]).toEqual([2, 1]);

    h.viewStates = {};
    for (const listener of [...h.viewListeners]) listener({ viewStates: h.viewStates });
    expect([h.viewListeners.size, h.progressListeners.size]).toEqual([0, 0]);
  });

  it('waits for the initial reading position before starting car autoplay', async () => {
    h.bookKeys = ['hash1-abc'];
    h.viewStates = { 'hash1-abc': { inited: true, view: {} } };
    h.hasProgress = false;
    setPendingTTSAutoplay('hash1');
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');
    renderHook(() => useBooksManager());

    expect(dispatchSpy).not.toHaveBeenCalledWith('tts-speak', expect.anything());
    await act(async () => {
      h.hasProgress = true;
      for (const listener of h.progressListeners) listener();
    });
    expect(dispatchSpy).toHaveBeenCalledExactlyOnceWith('tts-speak', { bookKey: 'hash1-abc' });
    expect(h.progressListeners.size).toBe(0);
    dispatchSpy.mockRestore();
  });
});
