import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import FoliateViewer from '@/app/reader/components/FoliateViewer';
import { useFoliateEvents } from '@/app/reader/hooks/useFoliateEvents';
import { useOcrSession } from '@/app/reader/hooks/useOcrSession';
import { eventDispatcher } from '@/utils/event';
import { setBookProgress, useReaderProgressStore } from '@/store/readerProgressStore';
import type { BookProgress } from '@/types/book';

const { processOcrDocument, setProgress, readerState, view, bookData, wipe, linked } = vi.hoisted(
  () => {
    const processOcrDocument = vi.fn().mockResolvedValue(null);
    const doc = {} as Document;
    const renderer = Object.assign(document.createElement('div'), {
      atEnd: false,
      getContents: vi.fn(() => [{ doc, index: 0 }]),
      removeAttribute: vi.fn(),
      setAttribute: vi.fn(),
      setStyles: vi.fn(),
    });
    const view = Object.assign(document.createElement('foliate-view'), {
      book: {},
      goToFraction: vi.fn().mockResolvedValue(undefined),
      init: vi.fn().mockResolvedValue(undefined),
      open: vi.fn().mockResolvedValue(undefined),
      renderer,
    });
    const setProgress = vi.fn();
    // An Auto Scroll wipe running ahead of the reader (#7575), and the commit
    // callback FoliateViewer hands it.
    const wipe = {
      ahead: false,
      // Stable, like the hook's.
      isWipeAhead: () => wipe.ahead,
      commitRef: null as { current: (() => void) | null } | null,
    };
    // A book open in parallel reading with this one.
    // `offset`: the section gap kept since Enter Parallel Sync (#4991).
    const linked = { keys: new Set<string>(), offset: 0, goTo: vi.fn() };
    const readerState = {
      setView: vi.fn(),
      setPreviewMode: vi.fn(),
      setProgress,
      setViewInited: vi.fn(),
      setViewSettings: vi.fn(),
      viewStates: {} as Record<string, { ocrEnabled?: boolean }>,
      getView: (key: string) =>
        key === 'linked-book' ? { renderer: { goTo: linked.goTo } } : null,
      getViewState: () => ({}),
      getViewSettings: () => ({ writingMode: '' }),
    };
    const bookData = {
      book: { format: 'CBZ', primaryLanguage: 'ja' },
      isFixedLayout: true,
    };
    return { processOcrDocument, setProgress, readerState, view, bookData, wipe, linked };
  },
);

vi.mock('@/store/readerStore', () => ({
  useReaderStore: (select: (s: typeof readerState) => unknown) => select(readerState),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (select: (s: { getBookData: () => typeof bookData }) => unknown) =>
    select({ getBookData: () => bookData }),
}));
vi.mock('@/store/parallelViewStore', () => {
  const state = { getParallels: () => linked.keys, getSectionOffset: () => linked.offset };
  return { useParallelViewStore: (select: (s: typeof state) => unknown) => select(state) };
});
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: Object.assign(() => ({ settings: {} }), { getState: () => ({ settings: {} }) }),
}));
vi.mock('@/store/themeStore', () => {
  const state = { isIPhoneDuo: false, duoFold: null, safeAreaInsets: null };
  const useThemeStore = (selector?: (s: typeof state) => unknown) =>
    selector ? selector(state) : state;
  return { useThemeStore: Object.assign(useThemeStore, { getState: () => state }) };
});
vi.mock('@/store/customFontStore', () => ({
  // FoliateViewer's calibration fingerprint reads the loaded-font list at
  // render, so the minimal store mock has to provide it.
  useCustomFontStore: () => ({ getLoadedFonts: () => [], loadUsedFonts: async () => {} }),
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({}) }));
vi.mock('next/navigation', () => ({ useSearchParams: () => null }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/libs/document', () => ({}));
vi.mock('foliate-js/view.js', () => ({}));
vi.mock('@/types/view', () => ({
  wrappedFoliateView: () => view,
}));
vi.mock('@/services/constants', () => ({ BOOK_IDS_SEPARATOR: ',' }));
vi.mock('@/services/transformService', () => ({ transformContent: vi.fn() }));
vi.mock('@/app/reader/hooks/useOcrSession', () => ({
  useOcrSession: vi.fn(() => processOcrDocument),
}));
vi.mock('@/utils/style', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/style')>()),
  applyTranslationStyle: vi.fn(),
  getStyles: vi.fn().mockReturnValue(''),
}));
vi.mock('@/app/reader/utils/wordlensSection', () => ({}));
vi.mock('@/app/reader/hooks/useFoliateEvents', () => ({ useFoliateEvents: vi.fn() }));
vi.mock('@/app/reader/hooks/useBrightnessGesture', () => ({ useBrightnessGesture: () => ({}) }));
vi.mock('@/app/reader/hooks/useAutoScroll', () => ({
  useAutoScroll: (
    _bookKey: string,
    _viewRef: unknown,
    commitRef: { current: (() => void) | null },
  ) => {
    wipe.commitRef = commitRef;
    return { isWipeAhead: wipe.isWipeAhead };
  },
}));
vi.mock('@/app/reader/hooks/useAutoScrollSpeedGesture', () => ({
  useAutoScrollSpeedGesture: () => ({}),
}));
vi.mock('@/app/reader/hooks/useMiddleClickAutoscroll', () => ({
  useMiddleClickAutoscroll: () => null,
}));
vi.mock('@/app/reader/hooks/useKOSync', () => ({ useKOSync: () => ({}) }));
vi.mock('@/app/reader/hooks/useIframeEvents', () => ({
  useMouseEvent: () => ({}),
  useTouchEvent: () => ({}),
  useOpenMediaEvent: () => {},
}));
vi.mock('@/app/reader/hooks/useCapturedTurn', () => ({
  applyPageTurnAttributes: vi.fn(),
  useCapturedTurn: () => {},
}));
vi.mock('@/app/reader/hooks/useFormFields', () => ({ useFormFields: () => {} }));
vi.mock('@/app/reader/hooks/usePagination', () => ({ usePagination: () => ({}) }));
vi.mock('@/app/reader/hooks/useProgressSync', () => ({ useProgressSync: () => {} }));
vi.mock('@/app/reader/hooks/useABSProgressSync', () => ({ useABSProgressSync: () => {} }));
vi.mock('@/app/reader/hooks/useProgressAutoSave', () => ({ useProgressAutoSave: () => {} }));
vi.mock('@/app/reader/hooks/useAutoSaveBookCover', () => ({ useBookCoverAutoSave: () => {} }));
vi.mock('@/app/reader/hooks/useFileSync', () => ({ useFileSync: () => {} }));
vi.mock('@/app/reader/hooks/useTextTranslation', () => ({ useTextTranslation: () => {} }));
vi.mock('@/hooks/useBackgroundTexture', () => ({
  useBackgroundTexture: () => ({ applyBackgroundTexture: vi.fn() }),
}));
vi.mock('@/hooks/useAutoFocus', () => ({ useAutoFocus: () => {} }));
vi.mock('@/hooks/useEinkMode', () => ({ useEinkMode: () => ({ applyEinkMode: vi.fn() }) }));
vi.mock('@/hooks/useUICSS', () => ({ useUICSS: () => {} }));
vi.mock('@/hooks/useDiscordPresence', () => ({ useDiscordPresence: () => {} }));
vi.mock('@/app/reader/hooks/bookOrbitProgressProvider', () => ({ bookOrbitProgressProvider: {} }));
vi.mock('@/app/reader/hooks/grimmoryProgressProvider', () => ({ grimmoryProgressProvider: {} }));
vi.mock('@/app/reader/components/paragraph', () => ({ ParagraphControl: () => null }));
vi.mock('@/app/reader/components/BrightnessOverlay', () => ({ default: () => null }));
vi.mock('@/app/reader/components/ImageViewer', () => ({ default: () => null }));
vi.mock('@/app/reader/components/TableViewer', () => ({ default: () => null }));

const props = {
  bookKey: 'test-book',
  bookDoc: { metadata: {} },
  config: {},
  gridInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  contentInsets: { top: 0, right: 0, bottom: 0, left: 0 },
} as ComponentProps<typeof FoliateViewer>;

const relocate = (detail: object, handlers = vi.mocked(useFoliateEvents).mock.lastCall?.[1]) => {
  act(() => handlers?.onRelocate?.(new CustomEvent('relocate', { detail })));
};

const preview = (detail: object | null) => {
  const handlers = vi.mocked(useFoliateEvents).mock.lastCall?.[1];
  act(() => handlers?.onPreview?.(new CustomEvent('preview', { detail })));
};

const rendererRelocate = (detail: object) => {
  const handlers = vi.mocked(useFoliateEvents).mock.lastCall?.[1];
  act(() => handlers?.onRendererRelocate?.(new CustomEvent('relocate', { detail })));
};

describe('reader relocation progress', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    readerState.viewStates = {};
    view.renderer.getContents.mockReturnValue([{ doc: document, index: 0 }]);
    vi.useFakeTimers();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reports each current-page OCR failure once and keeps background failures silent', async () => {
    readerState.viewStates = { [props.bookKey]: { ocrEnabled: true } };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    render(<FoliateViewer {...props} />);
    await act(async () => vi.advanceTimersByTimeAsync(200));
    dispatch.mockClear();
    const onError = vi.mocked(useOcrSession).mock.lastCall?.[0].onError;
    const error = new Error('recognition failed');
    act(() => {
      onError?.(error, 0);
      onError?.(error, 0);
      onError?.(error, 1);
    });
    expect(dispatch.mock.calls.filter(([type]) => type === 'toast')).toHaveLength(1);
    view.renderer.getContents.mockReturnValue([{ doc: document, index: 1 }]);
    act(() => {
      onError?.(error, 1);
      onError?.(error, 1);
    });
    expect(dispatch.mock.calls.filter(([type]) => type === 'toast')).toHaveLength(2);
  });

  it('ignores a late relocation without progress after the view closes', () => {
    render(<FoliateViewer {...props} />);
    relocate({ cfi: 'epubcfi(/6/2)' });
    act(() => vi.advanceTimersByTime(20));
    expect(setProgress).not.toHaveBeenCalled();
  });

  it('preserves the pending valid position when a late relocation has no progress', () => {
    render(<FoliateViewer {...props} />);
    relocate({ cfi: 'epubcfi(/6/2)', location: { current: 3, next: 4, total: 10 } });
    relocate({ cfi: 'epubcfi(/6/4)' });
    act(() => vi.advanceTimersByTime(20));
    expect(setProgress).toHaveBeenCalledOnce();
    expect(setProgress.mock.lastCall?.[1]).toBe('epubcfi(/6/2)');
    expect(setProgress.mock.lastCall?.[5]).toEqual({ current: 3, next: 4, total: 10 });
  });

  it('still coalesces valid relocations to the latest page', () => {
    render(<FoliateViewer {...props} />);
    relocate({ location: { current: 3, next: 4, total: 10 } });
    relocate({ location: { current: 4, next: 5, total: 10 } });
    act(() => vi.advanceTimersByTime(20));
    expect(setProgress).toHaveBeenCalledOnce();
    expect(setProgress.mock.lastCall?.[5]).toEqual({ current: 4, next: 5, total: 10 });
    act(() => vi.advanceTimersByTime(1000));
    expect(setProgress).toHaveBeenCalledOnce();
  });

  it('commits car-only progress even when a visible WebView suspends animation frames', () => {
    vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1);
    render(<FoliateViewer {...props} />);
    relocate({ location: { current: 3, next: 4, total: 10 } });
    relocate({ location: { current: 4, next: 5, total: 10 } });
    act(() => vi.advanceTimersByTime(1000));
    expect(setProgress).toHaveBeenCalledOnce();
    expect(setProgress.mock.lastCall?.[5]).toEqual({ current: 4, next: 5, total: 10 });
  });

  it('flushes the last valid position on unmount after a late incomplete relocation', () => {
    const { unmount } = render(<FoliateViewer {...props} />);
    relocate({ location: { current: 3, next: 4, total: 10 } });
    relocate({});
    unmount();
    expect(setProgress).toHaveBeenCalledOnce();
    expect(setProgress.mock.lastCall?.[5]).toEqual({ current: 3, next: 4, total: 10 });
    act(() => vi.advanceTimersByTime(20));
    expect(setProgress).toHaveBeenCalledOnce();
  });

  it('ignores incomplete background events while committing valid progress immediately', () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    render(<FoliateViewer {...props} />);
    relocate({});
    expect(setProgress).not.toHaveBeenCalled();
    relocate({ location: { current: 3, next: 4, total: 10 } });
    expect(setProgress).toHaveBeenCalledOnce();
    expect(setProgress.mock.lastCall?.[5]).toEqual({ current: 3, next: 4, total: 10 });
  });

  it('reads the current OCR setting from a handler bound before OCR was enabled', async () => {
    const { rerender } = render(<FoliateViewer {...props} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    const boundHandlers = vi
      .mocked(useFoliateEvents)
      .mock.calls.find(([boundView]) => boundView)?.[1];
    expect(boundHandlers?.onRelocate).toBeDefined();

    readerState.viewStates = { [props.bookKey]: { ocrEnabled: true } };
    rerender(<FoliateViewer {...props} />);
    view.renderer.getContents.mockReturnValue([{ doc: document, index: 8 }]);
    relocate({ location: { current: 1, next: 2, total: 10 } }, boundHandlers);
    act(() => vi.advanceTimersByTime(20));

    expect(processOcrDocument).toHaveBeenCalledExactlyOnceWith(document, 8);
    readerState.viewStates = {};
    rerender(<FoliateViewer {...props} />);
    relocate({ location: { current: 0, next: 1, total: 10 } }, boundHandlers);
    act(() => vi.advanceTimersByTime(20));
    expect(processOcrDocument).toHaveBeenCalledOnce();
  });
});

// #7575: the wipe turns to the next page while the reader is still on the page
// above it; that turn is not the reading position until the page is wiped in.
describe('reader relocation during an Auto Scroll wipe', () => {
  const page5 = { current: 4, next: 5, total: 10 };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    wipe.ahead = false;
    linked.keys = new Set();
    linked.offset = 0;
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('holds the page a wipe turned to until it is wiped in', () => {
    render(<FoliateViewer {...props} />);
    wipe.ahead = true;
    relocate({ location: page5 });
    act(() => vi.advanceTimersByTime(200));
    expect(setProgress).not.toHaveBeenCalled();

    wipe.ahead = false;
    act(() => wipe.commitRef?.current?.());
    expect(setProgress).toHaveBeenCalledOnce();
    expect(setProgress.mock.lastCall?.[5]).toEqual(page5);
  });

  it('does not save the page a wipe turned to when the book closes', () => {
    const { unmount } = render(<FoliateViewer {...props} />);
    wipe.ahead = true;
    relocate({ location: page5 });
    unmount();
    expect(setProgress).not.toHaveBeenCalled();
  });

  it('moves a linked book only once the page is wiped in', () => {
    linked.keys = new Set(['test-book', 'linked-book']);
    render(<FoliateViewer {...props} />);
    wipe.ahead = true;
    rendererRelocate({ reason: 'page', index: 2, fraction: 0.5 });
    expect(linked.goTo).not.toHaveBeenCalled();

    wipe.ahead = false;
    act(() => wipe.commitRef?.current?.());
    expect(linked.goTo).toHaveBeenCalledWith({ index: 2, anchor: 0.5 });
  });

  // Closing mid-wipe ends the wipe after the viewer is gone; the page it
  // held back was never reached.
  it('does not move a linked book to the held page when the book closes', () => {
    linked.keys = new Set(['test-book', 'linked-book']);
    const { unmount } = render(<FoliateViewer {...props} />);
    wipe.ahead = true;
    rendererRelocate({ reason: 'page', index: 2, fraction: 0.5 });
    unmount();

    wipe.ahead = false;
    wipe.commitRef?.current?.();
    expect(linked.goTo).not.toHaveBeenCalled();
  });
});

// A native page turn paints the next page under its cover to capture it, with
// the header and footer over it (#8068).
describe('page preview under a native page turn', () => {
  const tocItem = { label: 'Chapter 2', href: 'ch2.xhtml' };
  const next = {
    cfi: 'epubcfi(/6/8!/4/2,/1:0,/3:10)',
    location: { current: 8, next: 10, total: 10 },
    section: { current: 3, total: 4 },
    time: { section: 0.5, total: 0.5 },
    fraction: 1,
    tocItem,
    pageItem: null,
    page: 4,
    pages: 5,
    atEnd: true,
  };
  const previewed = () => useReaderProgressStore.getState().previews['test-book'];

  beforeEach(() => {
    vi.clearAllMocks();
    setBookProgress('test-book', {
      location: 'epubcfi(/6/6)',
      sectionLabel: 'Chapter 1',
      sectionHref: 'ch1.xhtml',
      pageinfo: { current: 7, next: 8, total: 10 },
    } as BookProgress);
  });
  afterEach(() => {
    cleanup();
    setBookProgress('test-book', null);
  });

  it('shows the previewed page in the chrome until the reading position is back', () => {
    render(<FoliateViewer {...props} />);
    preview(next);

    expect(previewed()).toMatchObject({
      progress: {
        // The previewed page's own CFI, which the bookmark ribbon matches (#8076).
        location: next.cfi,
        sectionLabel: 'Chapter 2',
        sectionHref: 'ch2.xhtml',
        section: next.section,
        // The book's last page reads total / total, as a relocation there does.
        pageinfo: { current: 9, next: 10, total: 10 },
        timeinfo: next.time,
        fraction: 1,
        page: 10,
      },
      page: 4,
      pages: 5,
      atEnd: true,
    });

    preview(null);
    expect(previewed()).toBeNull();
    // Display only: the reading position never moved.
    expect(setProgress).not.toHaveBeenCalled();
  });
});

describe('parallel reading', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    wipe.ahead = false;
    linked.keys = new Set(['test-book', 'linked-book']);
    linked.offset = 0;
  });
  afterEach(() => {
    cleanup();
  });

  it('moves a linked book to the same section and position', () => {
    render(<FoliateViewer {...props} />);
    rendererRelocate({ reason: 'page', index: 4, fraction: 0.25 });

    expect(linked.goTo).toHaveBeenCalledWith({ index: 4, anchor: 0.25 });
  });

  // One book open twice, its English half beside its Swedish half: Enter
  // Parallel Sync keeps the two halves apart.
  it('moves a linked book by the section gap kept since sync was entered (#4991)', () => {
    linked.offset = 10;
    render(<FoliateViewer {...props} />);
    rendererRelocate({ reason: 'page', index: 4, fraction: 0.25 });

    expect(linked.goTo).toHaveBeenCalledWith({ index: 14, anchor: 0.25 });
  });
});
