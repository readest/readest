import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import * as CFI from 'foliate-js/epubcfi.js';
import FoliateViewer from '@/app/reader/components/FoliateViewer';
import { useFoliateEvents } from '@/app/reader/hooks/useFoliateEvents';
import { buildFeedBookUrl } from '@/services/rss/feedBookUrl';
import { slotForArticleId } from '@/services/rss/feedManifest';
import { clearBookProgress, setBookProgress } from '@/store/readerProgressStore';
import type { BookProgress } from '@/types/book';

const { readerState, bookDataState, themeState, view, opening } = vi.hoisted(() => {
  return {
    bookDataState: {
      data: {} as object,
      getBookData: () => bookDataState.data,
    },
    view: { init: vi.fn(), goToFraction: vi.fn(), addAnnotation: vi.fn(), extend: vi.fn() },
    opening: { arrives: undefined as object | undefined },
    themeState: { isDarkMode: false },
    readerState: {
      viewStates: {},
      setProgress: vi.fn(),
      getViewState: () => ({}),
      getViewSettings: () => ({ writingMode: 'auto' }),
      setView: () => {},
      setViewInited: () => {},
      setViewSettings: () => {},
    },
  };
});

vi.mock('@/store/readerStore', () => ({
  useReaderStore: (select: (s: typeof readerState) => unknown) => select(readerState),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (select: (s: typeof bookDataState) => unknown) => select(bookDataState),
}));
vi.mock('@/store/parallelViewStore', () => ({ useParallelViewStore: () => () => [] }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: Object.assign(() => ({ settings: {} }), { getState: () => ({ settings: {} }) }),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: Object.assign(() => ({ ...themeState }), { getState: () => themeState }),
}));
vi.mock('@/store/customFontStore', () => ({
  useCustomFontStore: () => ({
    getLoadedFonts: () => [],
    getAvailableFonts: () => [],
    loadUsedFonts: async () => {},
  }),
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({}) }));
vi.mock('next/navigation', () => ({ useSearchParams: () => null }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/libs/document', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getDirection: () => ({}),
}));
vi.mock('foliate-js/view.js', () => ({}));
vi.mock('@/types/view', () => ({
  wrappedFoliateView: (element: HTMLElement & { book?: unknown }) => {
    const anyCall: object = new Proxy(() => anyCall, { get: () => anyCall, apply: () => anyCall });
    return Object.assign(element, view, {
      open: async (book: { sections: object[] }) => {
        element.book = book;
        if (opening.arrives) book.sections = [...book.sections, opening.arrives];
      },
      renderer: anyCall,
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

const article = (guid: string) => {
  const slot = slotForArticleId(guid);
  return { id: String(slot), cfi: CFI.fake.fromIndex(slot) };
};
const monday = article('monday');
const tuesday = article('tuesday');

const openFeed = async (config: object) => {
  const props = {
    bookKey: 'feed-1',
    bookDoc: {
      metadata: {},
      sections: [monday],
      resolveCFI: (cfi: string) => ({ index: cfi === monday.cfi ? 0 : -1 }),
    },
    config,
    gridInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    contentInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  } as unknown as ComponentProps<typeof FoliateViewer>;
  render(<FoliateViewer {...props} />);
  await waitFor(() =>
    expect(view.init.mock.calls.length + view.goToFraction.mock.calls.length).toBe(1),
  );
};

describe('a feed synced from another device (#9348)', () => {
  beforeEach(() => {
    const url = buildFeedBookUrl('https://example.org/feed.xml');
    bookDataState.data = { book: { url } };
    vi.mocked(useFoliateEvents).mockClear();
    Object.values(view).forEach((fn) => fn.mockReset());
  });
  afterEach(cleanup);

  it('opens at the synced article', async () => {
    await openFeed({ location: monday.cfi });
    expect(view.init).toHaveBeenCalledWith({ lastLocation: monday.cfi });
  });

  it('opens at the start when the synced article is not here', async () => {
    await openFeed({ location: tuesday.cfi });
    expect(view.goToFraction).toHaveBeenCalledWith(0);
  });

  it('opens at the page last read here when the synced article is not here', async () => {
    const positionTime = { location: monday.cfi, at: 1 };
    await openFeed({ location: tuesday.cfi, positionTime });
    expect(view.init).toHaveBeenCalledWith({ lastLocation: monday.cfi });
  });

  it('opens at the start when neither is here', async () => {
    await openFeed({ location: tuesday.cfi, positionTime: { location: tuesday.cfi, at: 1 } });
    expect(view.goToFraction).toHaveBeenCalledWith(0);
  });

  it('loads again at the page on show when the synced article is not here', async () => {
    setBookProgress('feed-1', { location: monday.cfi } as BookProgress);
    await openFeed({ location: tuesday.cfi });
    clearBookProgress('feed-1');
    expect(view.init).toHaveBeenCalledWith({ lastLocation: monday.cfi });
  });

  it('takes in an article that arrived while a pane was opening', async () => {
    await openFeed({ location: monday.cfi });
    expect(view.extend).not.toHaveBeenCalled();
    cleanup();
    view.init.mockReset();
    opening.arrives = tuesday;
    await openFeed({ location: monday.cfi }).finally(() => (opening.arrives = undefined));
    expect(view.extend).toHaveBeenCalledOnce();
  });

  // The sync that deletes a highlight can finish before its article loads.
  it('does not paint a highlight deleted since the feed opened', async () => {
    const note = { type: 'annotation', style: 'highlight', cfi: monday.cfi };
    const kept = { ...note, id: 'kept' };
    const gone = { ...note, id: 'gone' };
    await openFeed({ booknotes: [kept, gone] });
    Object.assign(bookDataState.data, {
      config: { booknotes: [kept, { ...gone, deletedAt: 1 }] },
    });

    const onLoad = vi.mocked(useFoliateEvents).mock.calls.find(([v]) => v)![1]!.onLoad!;
    const doc = Object.assign(document.implementation.createHTMLDocument('article'), {
      isEventListenersAdded: true,
    });
    onLoad(new CustomEvent('load', { detail: { doc, index: 0 } }));
    await waitFor(() => expect(view.addAnnotation).toHaveBeenCalled());
    expect(view.addAnnotation.mock.calls.map(([painted]) => painted.id)).toEqual(['kept']);
  });
});
