import { render, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import FoliateViewer from '@/app/reader/components/FoliateViewer';
import { useFoliateEvents } from '@/app/reader/hooks/useFoliateEvents';
import { applyFixedlayoutStyles } from '@/utils/style';
import type { ViewSettings } from '@/types/book';

const { readerState, bookDataState, themeState, rendererState, settingsState } = vi.hoisted(() => {
  const rendererState = {
    pageColors: {} as unknown,
    contents: [] as { doc: Document; index: number }[],
    shadowRoot: null as ShadowRoot | null,
  };
  return {
    rendererState,
    settingsState: { settings: {} as Record<string, unknown> },
    bookDataState: { bookData: { book: { format: 'PDF' } } as unknown },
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
      } as Record<string, unknown>,
      setProgress: vi.fn(),
      viewStates: {},
      getViewState: () => ({}),
      getViewSettings: () => readerState.viewSettings,
      setView: () => {},
      setViewInited: () => {},
      setViewSettings: () => {},
    },
  };
});

vi.mock('@/store/readerStore', () => ({
  useReaderStore: Object.assign(
    (select: (s: typeof readerState) => unknown) => select(readerState),
    {
      getState: () => ({ viewStates: {} }),
    },
  ),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (select: (s: { getBookData: () => unknown }) => unknown) =>
    select({ getBookData: () => bookDataState.bookData }),
}));
vi.mock('@/store/parallelViewStore', () => ({ useParallelViewStore: () => () => [] }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: Object.assign(() => settingsState, { getState: () => settingsState }),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: Object.assign(() => ({ ...themeState }), { getState: () => themeState }),
}));
vi.mock('@/store/customFontStore', () => ({
  useCustomFontStore: () => ({
    getLoadedFonts: () => [],
    loadUsedFonts: async () => {},
    getAvailableFonts: () => [],
    loadFolderFonts: async () => {},
    letGoOfUnusedFonts: () => {},
  }),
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
    const renderer = new Proxy(
      {
        getContents: () => rendererState.contents,
        get shadowRoot() {
          return rendererState.shadowRoot;
        },
      },
      {
        get: (target, prop) => (prop in target ? target[prop as keyof typeof target] : anyCall),
        set: (_target, prop, value) => {
          if (prop === 'pageColors') rendererState.pageColors = value;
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
vi.mock('@/app/reader/hooks/useBrightnessGesture', () => ({
  useBrightnessGesture: () => ({ registerBrightnessListeners: () => {} }),
}));
vi.mock('@/app/reader/hooks/useAutoScroll', () => ({
  useAutoScroll: () => ({ isWipeAhead: () => false }),
}));
vi.mock('@/app/reader/hooks/useAutoScrollSpeedGesture', () => ({
  useAutoScrollSpeedGesture: () => ({ registerSpeedListeners: () => {} }),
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

// #8137: toggling "Apply Theme Colors" off on a PDF must assign `{}` rather than
// `undefined` to `renderer.pageColors`, because foliate-js reads `.background`.
it('clears PDF renderer pageColors with an empty object when applyThemeToPDF turns off', async () => {
  const props = {
    bookKey: 'pdf-book',
    bookDoc: { metadata: {}, rendition: { layout: 'pre-paginated' } },
    config: {},
    gridInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    contentInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  } as unknown as ComponentProps<typeof FoliateViewer>;

  const { rerender } = render(<FoliateViewer {...props} />);
  await waitFor(() => expect(vi.mocked(useFoliateEvents).mock.calls.some(([v]) => v)).toBe(true));

  readerState.viewSettings = {
    writingMode: 'auto',
    applyThemeToPDF: true,
    invertImgColorInDark: false,
  };
  rerender(<FoliateViewer {...props} />);
  await waitFor(() =>
    expect(rendererState.pageColors).toEqual({
      background: '#222222',
      foreground: '#e0e0e0',
      keepImages: true,
    }),
  );

  readerState.viewSettings = {
    writingMode: 'auto',
    applyThemeToPDF: false,
    invertImgColorInDark: false,
  };
  rerender(<FoliateViewer {...props} />);
  await waitFor(() => expect(rendererState.pageColors).toEqual({}));

  // Every page load assigns the colors again, and must clear them the same way.
  rendererState.pageColors = null;
  const onLoad = vi.mocked(useFoliateEvents).mock.calls.find(([v]) => v)![1]!.onLoad!;
  const doc = Object.assign(document.implementation.createHTMLDocument('page'), {
    isEventListenersAdded: true,
  });
  onLoad(new CustomEvent('load', { detail: { doc, index: 1 } }));
  expect(rendererState.pageColors).toEqual({});
});

// #8990: a paginated PDF keeps the pages beside the one on screen loaded but
// hidden, outside `getContents()`. Turning back to one fires no load event, so
// a theme switch has to restyle it then, or it shows the old theme.
it('restyles the hidden neighbour page on a theme switch', async () => {
  localStorage.setItem('themeMode', 'dark');
  readerState.viewSettings = {
    writingMode: 'auto',
    applyThemeToPDF: false,
    invertImgColorInDark: true,
  };
  const props = {
    bookKey: 'pdf-book',
    bookDoc: { metadata: {}, rendition: { layout: 'pre-paginated' } },
    config: {},
    gridInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    contentInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  } as unknown as ComponentProps<typeof FoliateViewer>;
  const { rerender } = render(<FoliateViewer {...props} />);
  await waitFor(() => expect(vi.mocked(useFoliateEvents).mock.calls.some(([v]) => v)).toBe(true));

  // Page 1 was read in dark mode and is now hidden; page 2 is on screen.
  const host = document.body.appendChild(document.createElement('div'));
  const root = host.attachShadow({ mode: 'open' });
  const [hidden, shown] = [1, 2].map((index) => {
    const element = root.appendChild(document.createElement('div'));
    if (index === 1) element.style.visibility = 'hidden';
    // jsdom loads no document into a frame in a shadow tree.
    const doc = document.implementation.createHTMLDocument(`page ${index}`);
    const frame = element.appendChild(document.createElement('iframe'));
    Object.defineProperty(frame, 'contentDocument', { value: doc });
    applyFixedlayoutStyles(
      doc,
      readerState.viewSettings as unknown as ViewSettings,
      undefined,
      'PDF',
    );
    return doc;
  });
  rendererState.shadowRoot = root;
  rendererState.contents = [{ doc: shown!, index: 2 }];
  const styles = (doc: Document) => doc.getElementById('fixed-layout-styles')?.textContent;
  expect(styles(hidden!)).toContain('invert(');

  localStorage.setItem('themeMode', 'light');
  themeState.isDarkMode = false;
  themeState.themeCode = { bg: '#ffffff', fg: '#000000', primary: '#3b82f6', isDarkMode: false };
  rerender(<FoliateViewer {...props} />);

  await waitFor(() => expect(styles(shown!)).not.toContain('invert('));
  expect(styles(hidden!)).not.toContain('invert(');
  host.remove();
  localStorage.removeItem('themeMode');
});

// E-ink can be on for one book only, and the gray that stands in for the
// inversion mask in WebKit hides the text at the reader's own 100% opacity.
it("gives the highlight the opacity of the book's own e-ink setting", async () => {
  const userAgent = vi
    .spyOn(navigator, 'userAgent', 'get')
    .mockReturnValue(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
    );
  themeState.isDarkMode = false;
  settingsState.settings = { globalViewSettings: { isEink: false, highlightOpacity: 1 } };
  readerState.viewSettings = { writingMode: 'auto', isEink: true, isColorEink: false };
  const props = {
    bookKey: 'book',
    bookDoc: { metadata: {}, rendition: { layout: 'reflowable' } },
    config: {},
    gridInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    contentInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  } as unknown as ComponentProps<typeof FoliateViewer>;
  const { container, rerender } = render(<FoliateViewer {...props} />);
  const overlay = () => {
    const { style } = container.querySelector<HTMLElement>(
      '[style*="--overlayer-highlight-blend-mode"]',
    )!;
    return ['blend-mode', 'opacity'].map((name) =>
      style.getPropertyValue(`--overlayer-highlight-${name}`),
    );
  };
  expect(overlay()).toEqual(['normal', '0.4']);

  settingsState.settings = { globalViewSettings: { isEink: true, highlightOpacity: 0.7 } };
  readerState.viewSettings = { writingMode: 'auto', isEink: false, isColorEink: false };
  rerender(<FoliateViewer {...props} />);
  expect(overlay()).toEqual(['multiply', '0.7']);
  userAgent.mockRestore();
  settingsState.settings = {};
});
