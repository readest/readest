import { render, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import FoliateViewer from '@/app/reader/components/FoliateViewer';
import '@/styles/globals.css';

const { readerState, bookDataState, themeState, wipeCopy } = vi.hoisted(() => {
  return {
    bookDataState: { bookData: { book: {} } as unknown },
    themeState: { isDarkMode: false },
    wipeCopy: { current: null as HTMLDivElement | null },
    readerState: {
      setProgress: vi.fn(),
      viewStates: {},
      getViewState: () => ({}),
      getViewSettings: () => ({ writingMode: 'auto' }),
      setView: () => {},
      setViewInited: () => {},
      setViewSettings: () => {},
    },
  };
});

vi.mock('@/store/readerStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useReaderStore: (select: (s: typeof readerState) => unknown) => select(readerState),
}));
vi.mock('@/store/bookDataStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useBookDataStore: (select: (s: { getBookData: () => unknown }) => unknown) =>
    select({ getBookData: () => bookDataState.bookData }),
}));
vi.mock('@/store/parallelViewStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useParallelViewStore: () => () => [],
}));
vi.mock('@/store/settingsStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useSettingsStore: Object.assign(() => ({ settings: {} }), { getState: () => ({ settings: {} }) }),
}));
vi.mock('@/store/themeStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useThemeStore: Object.assign(() => ({ ...themeState }), { getState: () => themeState }),
}));
vi.mock('@/store/customFontStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useCustomFontStore: () => ({
    getLoadedFonts: () => [],
    getAvailableFonts: () => [],
    loadUsedFonts: async () => {},
  }),
}));
vi.mock('@/context/EnvContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useEnv: () => ({}),
}));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useSearchParams: () => null,
}));
vi.mock('@/hooks/useTranslation', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => (text: string) => text,
}));
vi.mock('@/libs/document', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getDirection: () => ({}),
}));
vi.mock('foliate-js/view.js', () => ({}));
vi.mock('@/types/view', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  wrappedFoliateView: (view: HTMLElement & { book?: unknown }) => {
    // Answers any call or property, but reads as '' when React's dev logging
    // turns props into strings.
    const anyCall: object = new Proxy(() => anyCall, {
      get: (_, key) => (key === Symbol.toPrimitive ? () => '' : anyCall),
      apply: () => anyCall,
    });
    return Object.assign(view, {
      open: async (book: unknown) => {
        view.book = book;
      },
      init: async () => {},
      goToFraction: async () => {},
      renderer: anyCall,
    });
  },
}));
vi.mock('@/utils/style', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getStyles: () => '',
}));
vi.mock('@/app/reader/hooks/useFoliateEvents', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useFoliateEvents: vi.fn(),
}));
vi.mock('@/app/reader/hooks/useBrightnessGesture', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useBrightnessGesture: () => ({}),
}));
vi.mock('@/app/reader/hooks/useAutoScroll', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAutoScroll: () => ({ isWipeAhead: () => false, wipeCopyRef: wipeCopy }),
}));
vi.mock('@/app/reader/hooks/useAutoScrollSpeedGesture', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAutoScrollSpeedGesture: () => ({}),
}));
vi.mock('@/app/reader/hooks/useMiddleClickAutoscroll', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useMiddleClickAutoscroll: () => null,
}));
vi.mock('@/app/reader/hooks/useKOSync', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useKOSync: () => ({}),
}));
vi.mock('@/app/reader/hooks/useIframeEvents', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useMouseEvent: () => ({}),
  useTouchEvent: () => ({}),
  useOpenMediaEvent: () => {},
}));
vi.mock('@/app/reader/hooks/useFormFields', () => ({ useFormFields: () => {} }));
vi.mock('@/app/reader/hooks/useCapturedTurn', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useCapturedTurn: () => {},
  applyPageTurnAttributes: () => {},
}));
vi.mock('@/app/reader/hooks/usePagination', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  usePagination: () => ({}),
}));
vi.mock('@/app/reader/hooks/useProgressSync', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useProgressSync: () => {},
}));
vi.mock('@/app/reader/hooks/useABSProgressSync', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useABSProgressSync: () => {},
}));
vi.mock('@/app/reader/hooks/useProgressAutoSave', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useProgressAutoSave: () => {},
}));
vi.mock('@/app/reader/hooks/useAutoSaveBookCover', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useBookCoverAutoSave: () => {},
}));
vi.mock('@/app/reader/hooks/useFileSync', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useFileSync: () => {},
}));
vi.mock('@/app/reader/hooks/useTextTranslation', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTextTranslation: () => {},
}));
vi.mock('@/hooks/useBackgroundTexture', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useBackgroundTexture: () => ({ applyBackgroundTexture: vi.fn() }),
}));
vi.mock('@/hooks/useAutoFocus', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAutoFocus: () => {},
}));
vi.mock('@/hooks/useEinkMode', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useEinkMode: () => ({ applyEinkMode: () => {} }),
}));
vi.mock('@/hooks/useUICSS', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useUICSS: () => {},
}));
vi.mock('@/hooks/useDiscordPresence', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useDiscordPresence: () => {},
}));
vi.mock('@/app/reader/hooks/bookOrbitProgressProvider', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  bookOrbitProgressProvider: {},
}));
vi.mock('@/app/reader/hooks/grimmoryProgressProvider', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  grimmoryProgressProvider: {},
}));
vi.mock('@/app/reader/components/paragraph', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ParagraphControl: () => null,
}));
vi.mock('@/app/reader/components/BrightnessOverlay', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  default: () => null,
}));
vi.mock('@/app/reader/components/ImageViewer', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  default: () => null,
}));
vi.mock('@/app/reader/components/TableViewer', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  default: () => null,
}));

// #7796: the host of Auto Scroll's page-wipe copy covers the whole book cell,
// the scrolled-mode scrollbar included. Painted while it showed nothing, it
// kept Chromium/WebView2 from seeing the pointer over the overlay scrollbar:
// the thumb never widened, faded out during a paused drag, and the next move
// sent the page back up the chapter. It paints only while a copy is up, and
// the copy shows itself (pageWipe.test.ts).
it('paints no page-wipe layer over the scrollbar while no wipe is up', async () => {
  const props = {
    bookKey: 'test-book',
    bookDoc: { metadata: {} },
    config: {},
    gridInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    contentInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  } as unknown as ComponentProps<typeof FoliateViewer>;
  render(<FoliateViewer {...props} />);
  await waitFor(() => expect(wipeCopy.current).toBeTruthy());

  expect(getComputedStyle(wipeCopy.current!).visibility).toBe('hidden');
  // Let the mount's import('foliate-js/view.js') settle before the file ends:
  // resolved after teardown, it hits a mock Vitest has already dropped and
  // fails the run with "wasn't registered" (#8397). Under CI load the import
  // can take longer than waitFor's default second.
  await waitFor(() => expect(document.querySelector('foliate-view')).toBeTruthy(), {
    timeout: 10000,
  });
});
