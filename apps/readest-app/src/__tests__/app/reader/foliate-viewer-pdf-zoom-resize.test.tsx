import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import FoliateViewer from '@/app/reader/components/FoliateViewer';
import { useFoliateEvents } from '@/app/reader/hooks/useFoliateEvents';

const { readerState, bookDataState, themeState, rendererState } = vi.hoisted(() => {
  const rendererState = {
    target: new EventTarget(),
    zoomBox: null as unknown,
    scaleFactor: 150,
    setAttribute: vi.fn(),
    toggleAttribute: vi.fn(),
    setZoomBox: vi.fn(),
  };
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
      viewStates: {},
      getViewState: () => ({ isPrimary: true, ttsEnabled: readerState.ttsEnabled }),
      ttsEnabled: false,
      getViewSettings: () => readerState.viewSettings,
      setView: () => {},
      setViewInited: () => {},
      setViewSettings: vi.fn(),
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
    const events = rendererState.target;
    const renderer = new Proxy(
      {
        getContents: () => [],
        addEventListener: events.addEventListener.bind(events),
        dispatchEvent: events.dispatchEvent.bind(events),
        setAttribute: rendererState.setAttribute,
        toggleAttribute: rendererState.toggleAttribute,
      },
      {
        get: (target, prop) => {
          if (prop === 'zoomBox' || prop === 'scaleFactor') return rendererState[prop];
          return prop in target ? target[prop as keyof typeof target] : anyCall;
        },
        set: (_target, prop, value) => {
          if (prop === 'zoomBox') {
            rendererState.zoomBox = value;
            rendererState.setZoomBox(value);
          }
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

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  readerState.viewSettings['zoomLevel'] = 150;
  readerState.ttsEnabled = false;
  // A fresh renderer for each mount: the last one keeps its listeners.
  rendererState.target = new EventTarget();
});

const mount = async () => {
  const props = {
    bookKey: 'pdf-book',
    bookDoc: { metadata: {}, rendition: { layout: 'pre-paginated' } },
    config: { zoomBox: { width: 1000, height: 700 } },
    gridInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    contentInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  } as unknown as ComponentProps<typeof FoliateViewer>;

  render(<FoliateViewer {...props} />);
  await waitFor(() => expect(vi.mocked(useFoliateEvents).mock.calls.some(([v]) => v)).toBe(true));
};

// The renderer holds the zoom through a resize and reports the new view box.
const reportZoom = (detail: { width: number; height: number; scaleFactor: number }) => {
  const { scaleFactor, ...zoomBox } = detail;
  Object.assign(rendererState, { zoomBox, scaleFactor });
  rendererState.target.dispatchEvent(new CustomEvent('zoom-box', { detail }));
};

// #8379: a manual zoom keeps its glyph size when the view changes size, so the
// renderer changes the zoom level and reports the view box it now applies to.
// Both are saved, and the box goes back to the renderer when the book opens.
it('saves the zoom and view box the renderer reports, and restores the box', async () => {
  await mount();
  expect(rendererState.zoomBox).toEqual({ width: 1000, height: 700 });

  reportZoom({ width: 1240, height: 700, scaleFactor: 187.5 });
  await waitFor(() =>
    expect(bookDataState.setConfig).toHaveBeenCalledWith('pdf-book', {
      zoomBox: { width: 1240, height: 700 },
    }),
  );
  expect(readerState.viewSettings['zoomLevel']).toBe(187.5);
  expect(readerState.setViewSettings).toHaveBeenCalledWith('pdf-book', readerState.viewSettings);
});

// Zoom In, Zoom Out and pinches stop at the zoom limits, so a zoom a resize
// carries past one comes back to it.
it('keeps a held zoom within the zoom limits', async () => {
  await mount();
  rendererState.setAttribute.mockClear();

  reportZoom({ width: 400, height: 700, scaleFactor: 625 });
  await waitFor(() => expect(readerState.viewSettings['zoomLevel']).toBe(500));
  expect(rendererState.setAttribute).toHaveBeenLastCalledWith('scale-factor', 500);

  reportZoom({ width: 2000, height: 700, scaleFactor: 40 });
  await waitFor(() => expect(readerState.viewSettings['zoomLevel']).toBe(50));
  expect(rendererState.setAttribute).toHaveBeenLastCalledWith('scale-factor', 50);
});

// A window drag resizes the view on every frame. Writing the reader stores on
// each one re-renders the reader each frame, so the zoom and its box are saved
// once the view settles, as the renderer has them then.
it('saves the zoom once the view settles', async () => {
  await mount();
  for (let width = 1000; width < 1100; width += 10) {
    reportZoom({ width, height: 700, scaleFactor: (150 * 1000) / width });
  }
  // A zoom set before the view settles is not undone.
  rendererState.scaleFactor = 120;
  await waitFor(() => expect(bookDataState.setConfig).toHaveBeenCalled());
  expect(bookDataState.setConfig).toHaveBeenCalledTimes(1);
  expect(bookDataState.setConfig).toHaveBeenCalledWith('pdf-book', {
    zoomBox: { width: 1090, height: 700 },
  });
  expect(readerState.setViewSettings).toHaveBeenCalledTimes(1);
  expect(readerState.viewSettings['zoomLevel']).toBe(120);
});

// The renderer keeps the zoom as a fraction, so 110% reads back as
// 110.00000000000001: that is no change to save.
it('saves no zoom change when only the box changed', async () => {
  readerState.viewSettings['zoomLevel'] = 110;
  await mount();
  reportZoom({ width: 1240, height: 700, scaleFactor: 1.1 * 100 });
  await waitFor(() => expect(bookDataState.setConfig).toHaveBeenCalled());
  expect(readerState.setViewSettings).not.toHaveBeenCalled();
  expect(readerState.viewSettings['zoomLevel']).toBe(110);
});

// A scrolled layout can already be live when the box is handed over: on mobile,
// a margin update during the orientation lock turns scrolled flow on. Each
// attribute then re-lays it out, so the box goes in after the zoom mode and
// spread it is held with, and right before the zoom level that holds from it.
it('hands the saved box over between the zoom mode and the zoom level', async () => {
  await mount();
  const order = (name: string) => {
    const i = rendererState.setAttribute.mock.calls.findIndex(([n]) => n === name);
    return rendererState.setAttribute.mock.invocationCallOrder[i]!;
  };
  const boxOrder = rendererState.setZoomBox.mock.invocationCallOrder[0]!;
  expect(boxOrder).toBeGreaterThan(order('zoom'));
  expect(boxOrder).toBeGreaterThan(order('spread'));
  expect(boxOrder).toBeLessThan(order('scale-factor'));
});

// On a live layout, restoring the saved zoom holds it from the saved box at
// once, and the renderer reports that before the book finishes opening.
it('saves the zoom a live layout holds when the saved zoom is restored', async () => {
  rendererState.setAttribute.mockImplementation((name: string) => {
    if (name === 'scale-factor') reportZoom({ width: 560, height: 700, scaleFactor: 267.86 });
  });
  try {
    await mount();
    await waitFor(() =>
      expect(bookDataState.setConfig).toHaveBeenCalledWith('pdf-book', {
        zoomBox: { width: 560, height: 700 },
      }),
    );
    expect(readerState.viewSettings['zoomLevel']).toBe(267.86);
  } finally {
    rendererState.setAttribute.mockReset();
  }
});

// Trim White Margins opens the view anew, and Read Aloud goes on in it.
it.each([
  true,
  false,
])('stops at pages in Fit Page unless Read Aloud moves them (%s)', async (on) => {
  readerState.ttsEnabled = on;
  await mount();
  await waitFor(() =>
    expect(rendererState.setAttribute).toHaveBeenCalledWith('scale-factor', expect.anything()),
  );
  const calls = rendererState.toggleAttribute.mock.calls;
  expect(calls.findLast(([name]) => name === 'free-scroll')?.[1]).toBe(on);
});
