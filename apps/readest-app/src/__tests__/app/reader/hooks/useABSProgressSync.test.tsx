// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useABSProgressSync } from '@/app/reader/hooks/useABSProgressSync';

const h = vi.hoisted(() => {
  const makeStore = <T,>(state: T) => {
    const fn = <R,>(selector?: (s: T) => R) => (selector ? selector(state) : state) as R | T;
    (fn as unknown as { getState: () => T }).getState = () => state;
    return fn as { <R>(selector: (s: T) => R): R; getState: () => T };
  };
  return {
    makeStore,
    goTo: vi.fn(),
    getMe: vi.fn(),
    recordFlow: vi.fn(),
    open: true,
    previewMode: false,
    progress: { location: 'epubcfi(/6/4!/4/2/2/1:0)', fraction: 0.1 },
    book: {
      hash: 'h1',
      format: 'ABS',
      filePath: 'abs://srv/item1',
      metadata: { absMediaType: 'ebook' },
    },
  };
});

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: { getAppService: async () => ({}) } }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => h.progress,
  // Closing the book drops its progress and view state.
  getBookProgress: () => (h.open ? h.progress : null),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: h.makeStore({
    getView: () => (h.open ? { goTo: h.goTo, goToFraction: vi.fn() } : null),
    getViewState: () => (h.open ? { previewMode: h.previewMode } : null),
    getViewSettings: () => ({}),
    viewStates: {},
  }),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: h.makeStore({ getBookData: () => ({ book: h.book }), getConfig: () => ({}) }),
}));
vi.mock('@/store/absServerStore', () => ({
  findABSServerById: () => ({ id: 'srv', name: 'Home', url: 'http://abs.local' }),
}));
vi.mock('@/services/audiobookshelf/createClient', () => ({
  createAbsClient: () => ({ getMe: h.getMe, patchProgress: vi.fn(async () => {}) }),
}));
vi.mock('@/services/sync/dataFlow/log', () => ({ recordFlow: h.recordFlow }));
vi.mock('@/utils/event', () => ({
  eventDispatcher: { on: vi.fn(), off: vi.fn(), dispatch: vi.fn() },
}));

const REMOTE = 'epubcfi(/6/14!/4/2/10/1:0)';
const serverRow = () => ({
  mediaProgress: [
    {
      libraryItemId: 'item1',
      currentTime: 0,
      duration: 0,
      isFinished: false,
      lastUpdate: Date.now(),
      ebookLocation: REMOTE,
      ebookProgress: 0.5,
    },
  ],
});

const openBook = async () => {
  const hook = renderHook(() => useABSProgressSync('book-1'));
  await waitFor(() => expect(h.recordFlow).toHaveBeenCalled());
  hook.unmount();
  h.recordFlow.mockClear();
};

describe('useABSProgressSync', () => {
  beforeEach(() => {
    localStorage.clear();
    h.goTo.mockClear();
    h.previewMode = false;
    h.open = true;
    h.getMe.mockReset();
    h.getMe.mockImplementation(async () => serverRow());
  });

  it("still moves to the server's page after an open that only previewed a link", async () => {
    h.previewMode = true;
    await openBook();
    expect(h.goTo).not.toHaveBeenCalled();

    h.previewMode = false;
    await openBook();
    expect(h.goTo).toHaveBeenCalledWith(REMOTE);
  });

  it("still moves to the server's page after an open closed before the server answered", async () => {
    let answer!: (row: ReturnType<typeof serverRow>) => void;
    h.getMe.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const hook = renderHook(() => useABSProgressSync('book-1'));
    await waitFor(() => expect(h.getMe).toHaveBeenCalled());
    hook.unmount();
    h.open = false;
    answer(serverRow());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.goTo).not.toHaveBeenCalled();

    h.open = true;
    await openBook();
    expect(h.goTo).toHaveBeenCalledWith(REMOTE);
  });
});
