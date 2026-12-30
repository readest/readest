import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import FoliateViewer from '@/app/reader/components/FoliateViewer';
import { useFoliateEvents } from '@/app/reader/hooks/useFoliateEvents';
import { readDocBg } from '@/utils/aheadMask';
import { setSelectionSuppressed } from '@/utils/bridge';
import { eventDispatcher } from '@/utils/event';

const { readerState, bookDataState, themeState, rendererState, viewSettings, envState, fontState } =
  vi.hoisted(() => {
    const viewSettings = {
      writingMode: 'auto',
      userStylesheet: '',
      serifFont: 'Bitter',
      fallbackFonts: [] as string[],
      animated: true,
      isEink: false,
      disableLongPressSelect: false,
    };
    return {
      envState: {} as { appService?: object },
      fontState: {
        folderFonts: {},
        fonts: [] as object[],
        loadFolderFonts: vi.fn(async () => {}),
        loadUsedFonts: vi.fn(async (..._args: unknown[]) => {}),
        letGoOfUnusedFonts: vi.fn(),
        loadCustomFonts: async () => {},
        getLoadedFonts: () => [] as object[],
        getAvailableFonts: () => [],
      },
      bookDataState: { bookData: { book: {} } as unknown },
      themeState: { isDarkMode: false },
      // The sections `renderer.getContents()` lists, when a test sets them.
      rendererState: {
        contents: null as { doc: Document; index: number }[] | null,
        // Holds the pages of a fixed-layout book, when a test sets it.
        shadowRoot: null as Element | null,
        setStyles: vi.fn(),
        toggleAttribute: vi.fn(),
      },
      viewSettings,
      readerState: {
        setProgress: vi.fn(),
        getViewState: () => ({}),
        getViewSettings: () => ({ ...viewSettings }),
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
      getState: () => ({ viewStates: { a: { viewSettings: 'a' }, b: { viewSettings: 'b' } } }),
    },
  ),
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
  useCustomFontStore: () => ({ ...fontState }),
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => envState }));
vi.mock('@/utils/bridge', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  setSelectionSuppressed: vi.fn(async () => {}),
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
    return Object.assign(view, {
      open: async (book: unknown) => {
        view.book = book;
      },
      init: async () => {},
      goToFraction: async () => {},
      renderer: new Proxy(() => anyCall, {
        get: (_, key) => {
          if (key === 'setStyles') return rendererState.setStyles;
          if (key === 'toggleAttribute') return rendererState.toggleAttribute;
          if (key === 'shadowRoot') return rendererState.shadowRoot;
          if (key !== 'getContents' || !rendererState.contents) return anyCall;
          return () => rendererState.contents;
        },
        apply: () => anyCall,
      }),
    });
  },
}));
vi.mock('@/utils/style', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getStyles: ({ userStylesheet }: { userStylesheet: string }) => userStylesheet,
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
  isAutoScrolling: () => false,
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

// A viewer left mounted restyles through the shared `setStyles` when its loading timer fires.
afterEach(cleanup);

// `useFoliateEvents` binds its handlers once, when the view is created, so
// the load handler is the one from that render. A section loaded after the
// reader switches theme must still get the live theme class, or the book's own
// `body.theme-dark` rules never apply to it.
it('stamps a section loaded after a theme switch with the live theme', async () => {
  const props = {
    bookKey: 'test-book',
    bookDoc: { metadata: {} },
    config: {},
    gridInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    contentInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  } as unknown as ComponentProps<typeof FoliateViewer>;
  const { rerender } = render(<FoliateViewer {...props} />);
  // The view binding happens on the first render that has a view.
  await waitFor(() => expect(vi.mocked(useFoliateEvents).mock.calls.some(([v]) => v)).toBe(true));
  const boundOnLoad = vi.mocked(useFoliateEvents).mock.calls.find(([view]) => view)![1]!.onLoad!;

  themeState.isDarkMode = true;
  rerender(<FoliateViewer {...props} />);

  // Already wired for input, so the handler skips the iframe listeners.
  const doc = Object.assign(document.implementation.createHTMLDocument('section'), {
    isEventListenersAdded: true,
  });
  boundOnLoad(new CustomEvent('load', { detail: { doc, index: 1 } }));
  expect(doc.body.classList.contains('theme-dark')).toBe(true);
});

// A section that is still loading is listed with its iframe's new document, which has no body
// until it is parsed. A theme or mode switch then (Scrolled Mode, chosen while the next section
// loads) must still stamp the loaded sections, and leave the loading one to its load handler.
it('re-stamps the loaded sections on a theme switch while another section loads', async () => {
  themeState.isDarkMode = false;
  const props = {
    bookKey: 'test-book',
    bookDoc: { metadata: {} },
    config: {},
    gridInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    contentInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  } as unknown as ComponentProps<typeof FoliateViewer>;
  const { rerender } = render(<FoliateViewer {...props} />);
  await waitFor(() => expect(vi.mocked(useFoliateEvents).mock.calls.some(([v]) => v)).toBe(true));

  const loaded = document.implementation.createHTMLDocument('section');
  const loading = document.implementation.createDocument('http://www.w3.org/1999/xhtml', 'html');
  expect(loading.body).toBeNull();
  rendererState.contents = [
    { doc: loaded, index: 1 },
    { doc: loading, index: 2 },
  ];
  const errors: unknown[] = [];
  const onError = (e: ErrorEvent) => {
    errors.push(e.error);
    e.preventDefault();
  };
  window.addEventListener('error', onError);
  try {
    themeState.isDarkMode = true;
    rerender(<FoliateViewer {...props} />);
    await waitFor(() => expect(loaded.body.classList.contains('theme-dark')).toBe(true));
  } finally {
    window.removeEventListener('error', onError);
    rendererState.contents = null;
  }
  expect(errors).toEqual([]);
});

// The CSS of a book is the same in all its panes: one applied in another pane, or brought by a
// sync, only shows up in this one's settings.
it('restyles the book when its CSS changes in the settings', async () => {
  const props = {
    bookKey: 'test-book',
    bookDoc: { metadata: {} },
    config: {},
    gridInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    contentInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  } as unknown as ComponentProps<typeof FoliateViewer>;
  vi.mocked(useFoliateEvents).mockClear();
  const { rerender } = render(<FoliateViewer {...props} />);
  await waitFor(() => expect(vi.mocked(useFoliateEvents).mock.calls.some(([v]) => v)).toBe(true));
  rendererState.setStyles.mockClear();

  viewSettings.userStylesheet = 'p { margin: 0 }';
  rerender(<FoliateViewer {...props} />);
  expect(rendererState.setStyles).toHaveBeenCalledExactlyOnceWith('p { margin: 0 }');
});

// E-Ink Mode can also be switched in another window, or in the Settings of a book beside this one.
it('turns pages without animation once E-Ink Mode is on in its settings', async () => {
  const props = {
    bookKey: 'test-book',
    bookDoc: { metadata: {} },
    config: {},
    gridInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    contentInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  } as unknown as ComponentProps<typeof FoliateViewer>;
  rendererState.toggleAttribute.mockClear();
  const { rerender } = render(<FoliateViewer {...props} />);
  await waitFor(() => expect(rendererState.toggleAttribute).toHaveBeenCalledWith('animated', true));
  const attributes = () => Object.fromEntries(rendererState.toggleAttribute.mock.calls);

  viewSettings.isEink = true;
  rerender(<FoliateViewer {...props} />);
  expect(attributes()).toMatchObject({ eink: true, animated: false });
  viewSettings.isEink = false;
  rerender(<FoliateViewer {...props} />);
  expect(attributes()).toMatchObject({ eink: false, animated: true });
});

// Fonts of the shared folders are read when a book uses them (#7461). A scan can find the font
// after the book opened, and its file arrives later still.
it('asks for the folder fonts it uses and mounts them in the open chapters once they are read', async () => {
  const props = {
    bookKey: 'test-book',
    bookDoc: { metadata: {} },
    config: {},
    gridInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    contentInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  } as unknown as ComponentProps<typeof FoliateViewer>;
  rendererState.setStyles.mockClear();
  envState.appService = {};
  const { rerender } = render(<FoliateViewer {...props} />);
  // The book is styled once when it opens, which can take longer than binding its events.
  await waitFor(() => expect(rendererState.setStyles).toHaveBeenCalled());

  fontState.loadFolderFonts.mockClear();
  fontState.folderFonts = { '/fonts': [{}] };
  rerender(<FoliateViewer {...props} />);
  viewSettings.serifFont = 'Shared Serif';
  rerender(<FoliateViewer {...props} />);
  viewSettings.fallbackFonts = ['Plane 2', 'Plane 3'];
  rerender(<FoliateViewer {...props} />);
  const asked = (families: string[]) => [
    envState.appService,
    expect.arrayContaining<string>(families),
  ];
  expect(fontState.loadFolderFonts.mock.calls).toEqual([
    asked(['Bitter']),
    asked(['Shared Serif']),
    asked(['Shared Serif', 'Plane 2', 'Plane 3']),
  ]);

  // Once they are read, it lets go of those that no open book uses any more (#9870).
  await waitFor(() => expect(fontState.letGoOfUnusedFonts).toHaveBeenCalled());
  fontState.letGoOfUnusedFonts.mockClear();
  let finish!: () => void;
  const reading = new Promise<void>((resolve) => (finish = resolve));
  fontState.loadFolderFonts.mockReturnValueOnce(reading);
  viewSettings.serifFont = 'Bitter';
  rerender(<FoliateViewer {...props} />);
  await new Promise((resolve) => setTimeout(resolve));
  expect(fontState.letGoOfUnusedFonts).not.toHaveBeenCalled();
  finish();
  await waitFor(() => expect(fontState.letGoOfUnusedFonts.mock.calls).toEqual([['a', 'b']]));

  const doc = document.implementation.createHTMLDocument();
  rendererState.contents = [{ doc, index: 0 }];
  const loaded = [{ id: 'p2', name: 'Plane 2', path: '/p2.ttf', blobUrl: 'blob:p2' }];
  fontState.getLoadedFonts = () => loaded;
  rerender(<FoliateViewer {...props} />);
  // Not in the book's styles only: a change in Settings sets those again without it.
  expect(doc.getElementById('custom-font-p2')?.textContent).toContain('blob:p2');
  // The paragraph and speed reading views are outside the chapters.
  expect(document.getElementById('custom-font-p2')?.textContent).toContain('blob:p2');

  // The open chapter lets go of a font that is no longer in use (#9870).
  const other = [{ id: 'p3', name: 'Plane 3', path: '/p3.ttf', blobUrl: 'blob:p3' }];
  fontState.getLoadedFonts = () => other;
  rerender(<FoliateViewer {...props} />);
  expect(doc.getElementById('custom-font-p2')).toBeNull();
  expect(doc.getElementById('custom-font-p3')?.textContent).toContain('blob:p3');
  fontState.getLoadedFonts = () => [];
  rendererState.contents = null;
  delete envState.appService;
});

it('asks for the imported fonts it uses again once there are more or the settings change', async () => {
  const props = {
    bookKey: 'test-book',
    bookDoc: { metadata: {} },
    config: {},
    gridInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    contentInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  } as unknown as ComponentProps<typeof FoliateViewer>;
  rendererState.setStyles.mockClear();
  envState.appService = {};
  const { rerender } = render(<FoliateViewer {...props} />);
  await waitFor(() => expect(rendererState.setStyles).toHaveBeenCalled());
  const asked = fontState.loadUsedFonts.mock.calls;

  asked.length = 0;
  const doc = document.implementation.createHTMLDocument();
  rendererState.contents = [{ doc, index: 0 }];
  fontState.fonts = [{}];
  rerender(<FoliateViewer {...props} />);
  expect(asked).toHaveLength(1);
  // An open chapter can name the font that was just imported.
  expect(asked[0]![2]).toBe(doc);
  viewSettings.serifFont = 'Imported Serif';
  rerender(<FoliateViewer {...props} />);
  expect(asked).toHaveLength(2);
  expect(asked[1]![1]).toMatchObject({ serifFont: 'Imported Serif' });
  rerender(<FoliateViewer {...props} />);
  expect(asked).toHaveLength(2);
  rendererState.contents = null;
  delete envState.appService;
});

// A fixed-layout book keeps the pages beside the one on screen, hidden. They
// don't load again when they are shown.
it('mounts a font in the hidden pages of a fixed-layout book once it is read', async () => {
  const props = {
    bookKey: 'test-book',
    bookDoc: { metadata: {}, rendition: { layout: 'pre-paginated' } },
    config: {},
    gridInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    contentInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  } as unknown as ComponentProps<typeof FoliateViewer>;
  rendererState.setStyles.mockClear();
  const { rerender } = render(<FoliateViewer {...props} />);
  await waitFor(() => expect(rendererState.setStyles).toHaveBeenCalled());

  const pages = document.createElement('div');
  pages.append(document.createElement('iframe'), document.createElement('iframe'));
  document.body.append(pages);
  const [shown, hidden] = Array.from(pages.children, (page) => {
    return (page as HTMLIFrameElement).contentDocument!;
  });
  rendererState.shadowRoot = pages;
  rendererState.contents = [{ doc: shown!, index: 0 }];
  fontState.getLoadedFonts = () => [{ id: 'fxl', path: '/f.ttf', name: 'F', blobUrl: 'blob:f' }];
  rerender(<FoliateViewer {...props} />);
  expect(shown!.getElementById('custom-font-fxl')).not.toBeNull();
  expect(hidden!.getElementById('custom-font-fxl')).not.toBeNull();
  fontState.getLoadedFonts = () => [];
  rendererState.contents = null;
  rendererState.shadowRoot = null;
  pages.remove();
});

// The paginator takes the page color off the body once the load handlers are
// done, so Hide Text Ahead of Highlight needs it kept before that.
it('keeps the page color of a section that loads, and asks for the fonts it names', async () => {
  themeState.isDarkMode = false;
  const props = {
    bookKey: 'test-book',
    bookDoc: { metadata: {} },
    config: {},
    gridInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    contentInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  } as unknown as ComponentProps<typeof FoliateViewer>;
  vi.mocked(useFoliateEvents).mockClear();
  render(<FoliateViewer {...props} />);
  await waitFor(() => expect(vi.mocked(useFoliateEvents).mock.calls.some(([v]) => v)).toBe(true));
  const onLoad = vi.mocked(useFoliateEvents).mock.calls.find(([view]) => view)![1]!.onLoad!;

  const frame = document.createElement('iframe');
  document.body.append(frame);
  const doc = Object.assign(frame.contentDocument!, { isEventListenersAdded: true });
  doc.body.style.background = 'rgb(255, 244, 224)';
  fontState.loadUsedFonts.mockClear();
  onLoad(new CustomEvent('load', { detail: { doc, index: 1 } }));
  await Promise.resolve();
  doc.body.style.background = 'none';
  expect(readDocBg(doc)).toBe('rgb(255, 244, 224)');
  // The section can name an imported font.
  expect(fontState.loadUsedFonts.mock.calls.map((call) => call[2])).toEqual([doc]);
  frame.remove();
});

// iOS starts the long-press selection without asking the page (#10174).
describe('the iOS long press', () => {
  const viewer = (bookKey: string) => (
    <FoliateViewer
      {...({
        bookKey,
        bookDoc: { metadata: {} },
        config: {},
        gridInsets: { top: 0, right: 0, bottom: 0, left: 0 },
        contentInsets: { top: 0, right: 0, bottom: 0, left: 0 },
      } as unknown as ComponentProps<typeof FoliateViewer>)}
    />
  );
  const isSuppressed = () => {
    const { target, suppressed } = vi.mocked(setSelectionSuppressed).mock.lastCall![0];
    expect(target).toBe('gesture');
    return suppressed;
  };

  beforeEach(() => {
    envState.appService = { isIOSApp: true };
  });
  afterEach(() => {
    viewSettings.disableLongPressSelect = false;
    envState.appService = undefined;
  });

  it('is turned off natively while Long Press to Select Text is off', () => {
    const { rerender, unmount } = render(viewer('test-book'));
    expect(isSuppressed()).toBe(false);
    viewSettings.disableLongPressSelect = true;
    rerender(viewer('test-book'));
    expect(isSuppressed()).toBe(true);
    // The library has no such switch.
    unmount();
    expect(isSuppressed()).toBe(false);
  });

  it('stays off when one of two books beside each other is closed', () => {
    viewSettings.disableLongPressSelect = true;
    const first = render(viewer('first'));
    const second = render(viewer('second'));
    second.unmount();
    expect(isSuppressed()).toBe(true);
    first.unmount();
    expect(isSuppressed()).toBe(false);
  });

  it('works in the footnote of either book', async () => {
    viewSettings.disableLongPressSelect = true;
    render(viewer('first'));
    const second = render(viewer('second'));
    await act(() =>
      eventDispatcher.dispatch('footnote-popup-shown', { key: 'first', shown: true }),
    );
    expect(isSuppressed()).toBe(false);
    // The popup of a book that is closed announces that it is gone too.
    await act(() =>
      eventDispatcher.dispatch('footnote-popup-shown', { key: 'second', shown: false }),
    );
    second.unmount();
    expect(isSuppressed()).toBe(false);
    await act(() =>
      eventDispatcher.dispatch('footnote-popup-shown', { key: 'first', shown: false }),
    );
    expect(isSuppressed()).toBe(true);
  });
});
