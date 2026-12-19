import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import FoliateViewer from '@/app/reader/components/FoliateViewer';
import { useFoliateEvents } from '@/app/reader/hooks/useFoliateEvents';

const { readerState, bookDataState, themeState, h } = vi.hoisted(() => {
  const h = {
    settings: { writingMode: 'auto', vertical: false, rtl: false },
    directions: new Map<Document, { vertical: boolean; rtl: boolean }>(),
    contents: [] as { index: number; doc: Document }[],
    primaryIndex: -1,
  };
  return {
    h,
    bookDataState: { bookData: { book: {} } as unknown },
    themeState: { isDarkMode: false },
    readerState: {
      viewStates: {},
      setProgress: vi.fn(),
      getViewState: () => ({}),
      getViewSettings: () => h.settings,
      setView: () => {},
      setViewInited: () => {},
      setViewSettings: (_key: string, settings: typeof h.settings) => {
        h.settings = settings;
      },
    },
  };
});

vi.mock('@/store/readerStore', () => ({
  useReaderStore: (select: (s: typeof readerState) => unknown) => select(readerState),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (select: (s: { getBookData: () => unknown }) => unknown) =>
    select({ getBookData: () => bookDataState.bookData }),
}));
vi.mock('@/store/parallelViewStore', () => ({ useParallelViewStore: () => () => [] }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: Object.assign(() => ({ settings: {} }), { getState: () => ({ settings: {} }) }),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: Object.assign(() => ({ ...themeState }), { getState: () => themeState }),
}));
vi.mock('@/store/customFontStore', () => ({
  useCustomFontStore: () => ({ getLoadedFonts: () => [], getAvailableFonts: () => [] }),
}));
vi.mock('@/app/reader/hooks/useOcrSession', () => ({
  useOcrSession: () => vi.fn().mockResolvedValue(null),
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({}) }));
vi.mock('next/navigation', () => ({ useSearchParams: () => null }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/libs/document', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getDirection: (doc: Document) => h.directions.get(doc) ?? {},
}));
vi.mock('foliate-js/view.js', () => ({}));
vi.mock('@/types/view', () => ({
  wrappedFoliateView: (view: HTMLElement & { book?: unknown }) => {
    const anyCall: object = new Proxy(() => anyCall, { get: () => anyCall, apply: () => anyCall });
    return Object.assign(view, {
      open: async (book: unknown) => {
        view.book = book;
      },
      init: async () => {},
      goToFraction: async () => {},
      // The paginator's own view of which section is being read.
      renderer: new Proxy(anyCall, {
        get: (_target, prop) =>
          prop === 'getContents'
            ? () => h.contents
            : prop === 'primaryIndex'
              ? h.primaryIndex
              : anyCall,
      }),
    });
  },
}));
vi.mock('@/utils/style', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getStyles: () => '',
}));
vi.mock('@/services/transformService', () => ({}));
vi.mock('@/app/reader/utils/wordlensSection', () => ({}));
vi.mock('@/app/reader/hooks/useFoliateEvents', () => ({ useFoliateEvents: vi.fn() }));
vi.mock('@/app/reader/hooks/useBrightnessGesture', () => ({ useBrightnessGesture: () => ({}) }));
vi.mock('@/app/reader/hooks/useAutoScroll', () => ({
  useAutoScroll: () => ({ isWipeAhead: () => false }),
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
vi.mock('@/app/reader/hooks/useFormFields', () => ({ useFormFields: () => {} }));
vi.mock('@/app/reader/hooks/useCapturedTurn', () => ({
  useCapturedTurn: () => {},
  applyPageTurnAttributes: () => {},
}));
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
vi.mock('@/hooks/useEinkMode', () => ({ useEinkMode: () => ({ applyEinkMode: () => {} }) }));
vi.mock('@/hooks/useUICSS', () => ({ useUICSS: () => {} }));
vi.mock('@/hooks/useDiscordPresence', () => ({ useDiscordPresence: () => {} }));
vi.mock('@/app/reader/hooks/bookOrbitProgressProvider', () => ({ bookOrbitProgressProvider: {} }));
vi.mock('@/app/reader/hooks/grimmoryProgressProvider', () => ({ grimmoryProgressProvider: {} }));
vi.mock('@/app/reader/components/paragraph', () => ({ ParagraphControl: () => null }));
vi.mock('@/app/reader/components/BrightnessOverlay', () => ({ default: () => null }));
vi.mock('@/app/reader/components/ImageViewer', () => ({ default: () => null }));
vi.mock('@/app/reader/components/TableViewer', () => ({ default: () => null }));

// vitest globals are off, so Testing Library doesn't unmount on its own. A viewer
// left mounted re-renders 200 ms after mounting (setLoading), and the next test
// would take its onLoad from useFoliateEvents' calls.
afterEach(() => cleanup());

// Continuous scrolling keeps the neighbouring sections mounted, and they load
// after the one being read. A horizontal front matter landing last rewrote a
// vertical book's saved writing mode, and everything that reads it (page turns,
// the scrollbar, the footnote popup) then disagreed with the text (#7586).
it('lets only the section being read set the book writing mode', async () => {
  const props = {
    bookKey: 'test-book',
    bookDoc: { metadata: {} },
    config: {},
    gridInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    contentInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  } as unknown as ComponentProps<typeof FoliateViewer>;
  render(<FoliateViewer {...props} />);
  await waitFor(() => expect(vi.mocked(useFoliateEvents).mock.calls.some(([v]) => v)).toBe(true));
  const onLoad = vi.mocked(useFoliateEvents).mock.calls.find(([view]) => view)![1]!.onLoad!;
  // Already wired for input, so the handler skips the iframe listeners.
  const section = (vertical: boolean) => {
    const doc = Object.assign(document.implementation.createHTMLDocument('section'), {
      isEventListenersAdded: true,
    });
    h.directions.set(doc, { vertical, rtl: vertical });
    return doc;
  };
  const frontMatter = section(false);
  const chapter = section(true);
  const load = (doc: Document, index: number) =>
    onLoad(new CustomEvent('load', { detail: { doc, index } }));

  h.contents = [{ index: 1, doc: chapter }];
  h.primaryIndex = 1;
  load(chapter, 1);
  expect(h.settings).toMatchObject({ vertical: true, rtl: true });

  h.contents = [
    { index: 0, doc: frontMatter },
    { index: 1, doc: chapter },
  ];
  load(frontMatter, 0);
  expect(h.settings).toMatchObject({ vertical: true, rtl: true });

  // Reading the front matter itself, it does speak for the book.
  h.primaryIndex = 0;
  load(frontMatter, 0);
  expect(h.settings).toMatchObject({ vertical: false, rtl: false });
});

// The UI language is only the last resort for a book with no direction. An
// English book read in the Arabic UI was paged right-to-left, so the right
// arrow turned back a page.
describe('page direction in an Arabic UI', () => {
  // Opens the book and loads its first section, as the renderer would.
  const loadFirstSection = async (bookKey: string, metadata: Record<string, unknown>) => {
    localStorage.setItem('i18nextLng', 'ar');
    h.settings = { writingMode: 'auto', vertical: false, rtl: false };
    const props = {
      bookKey,
      bookDoc: { metadata },
      config: {},
      gridInsets: { top: 0, right: 0, bottom: 0, left: 0 },
      contentInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    } as unknown as ComponentProps<typeof FoliateViewer>;
    vi.mocked(useFoliateEvents).mockClear();
    render(<FoliateViewer {...props} />);
    await waitFor(() => expect(vi.mocked(useFoliateEvents).mock.calls.some(([v]) => v)).toBe(true));
    const onLoad = vi.mocked(useFoliateEvents).mock.calls.find(([view]) => view)![1]!.onLoad!;
    const doc = Object.assign(document.implementation.createHTMLDocument('chapter'), {
      isEventListenersAdded: true,
    });
    h.contents = [];
    onLoad(new CustomEvent('load', { detail: { doc, index: 0 } }));
  };

  afterEach(() => localStorage.removeItem('i18nextLng'));

  it('pages a book by its own language, not the UI language', async () => {
    await loadFirstSection('english-book', { language: 'en' });
    expect(h.settings.rtl).toBe(false);
  });

  it('pages a book that names no language by the UI language', async () => {
    await loadFirstSection('nameless-book', {});
    expect(h.settings.rtl).toBe(true);
  });
});
