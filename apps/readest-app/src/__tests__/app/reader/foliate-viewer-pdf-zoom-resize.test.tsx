import { render, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import FoliateViewer from '@/app/reader/components/FoliateViewer';
import { useFoliateEvents } from '@/app/reader/hooks/useFoliateEvents';

const { readerState, bookDataState, themeState, rendererState } = vi.hoisted(() => {
  const rendererState = { target: new EventTarget(), zoomBox: null as unknown };
  return {
    rendererState,
    bookDataState: { bookData: { book: { format: 'PDF' } } as unknown, setConfig: vi.fn() },
    themeState: {
      isDarkMode: true,
      themeCode: {
        bg: '#222222',
        fg: '#e0e0e0',
        primary: '#3b82f6',
        isDarkMode: true,
      },
    },
    readerState: {
      viewSettings: {
        writingMode: 'auto',
        applyThemeToPDF: false,
        invertImgColorInDark: false,
        zoomMode: 'fit-width',
        zoomLevel: 150,
      } as Record<string, unknown>,
      setProgress: vi.fn(),
      getViewState: () => ({ isPrimary: true }),
      getViewSettings: () => readerState.viewSettings,
      setView: () => {},
      setViewInited: () => {},
      setViewSettings: vi.fn(),
    },
  };
});

vi.mock('@/store/readerStore', () => ({
  useReaderStore: (select: (s: typeof readerState) => unknown) => select(readerState),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (select: (s: object) => unknown) =>
    select({ getBookData: () => bookDataState.bookData, setConfig: bookDataState.setConfig }),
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
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({
    appService: { supportsCanvasContext2DFilter: true, exists: async () => false },
  }),
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => null }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/libs/document', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getDirection: () => ({}),
}));
vi.mock('foliate-js/view.js', () => ({}));
vi.mock('@/types/view', () => ({
  wrappedFoliateView: (view: HTMLElement & { book?: unknown }) => {
    const anyCall: object = new Proxy(() => anyCall, { get: () => anyCall, apply: () => anyCall });
    const events = rendererState.target;
    const renderer = new Proxy(
      {
        getContents: () => [],
        addEventListener: events.addEventListener.bind(events),
        dispatchEvent: events.dispatchEvent.bind(events),
      },
      {
        get: (target, prop) => (prop in target ? target[prop as keyof typeof target] : anyCall),
        set: (_target, prop, value) => {
          if (prop === 'zoomBox') rendererState.zoomBox = value;
          return true;
        },
      },
    );
    return Object.assign(view, {
      open: async (book: unknown) => {
        view.book = book;
      },
      init: async () => {},
      goToFraction: async () => {},
      renderer,
    });
  },
}));
vi.mock('@/utils/style', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getStyles: () => '',
  getThemeCode: () => ({
    bg: '#222222',
    fg: '#e0e0e0',
    primary: '#3b82f6',
    isDarkMode: true,
  }),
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

// #8379: a manual zoom keeps its glyph size when the view changes size, so the
// renderer changes the zoom level and reports the view box it now applies to.
// Both are saved, and the box goes back to the renderer when the book opens.
it('saves the zoom and view box the renderer reports, and restores the box', async () => {
  const props = {
    bookKey: 'pdf-book',
    bookDoc: { metadata: {}, rendition: { layout: 'pre-paginated' } },
    config: { zoomBox: { width: 1000, height: 700 } },
    gridInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    contentInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  } as unknown as ComponentProps<typeof FoliateViewer>;

  render(<FoliateViewer {...props} />);
  await waitFor(() => expect(vi.mocked(useFoliateEvents).mock.calls.some(([v]) => v)).toBe(true));
  expect(rendererState.zoomBox).toEqual({ width: 1000, height: 700 });

  const detail = { width: 1240, height: 700, scaleFactor: 187.5 };
  rendererState.target.dispatchEvent(new CustomEvent('zoom-box', { detail }));
  expect(bookDataState.setConfig).toHaveBeenCalledWith('pdf-book', {
    zoomBox: { width: 1240, height: 700 },
  });
  expect(readerState.viewSettings['zoomLevel']).toBe(187.5);
  expect(readerState.setViewSettings).toHaveBeenCalledWith('pdf-book', readerState.viewSettings);
});
