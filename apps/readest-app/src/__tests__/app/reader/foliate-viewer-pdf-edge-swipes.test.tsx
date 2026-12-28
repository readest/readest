import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import FoliateViewer from '@/app/reader/components/FoliateViewer';
import { useFoliateEvents } from '@/app/reader/hooks/useFoliateEvents';

const { readerState, themeState, settings, device, setSpeed, shown } = vi.hoisted(() => ({
  shown: { renderer: null as HTMLElement | null },
  settings: { swipeBrightnessGesture: true, screenBrightness: 50, autoScreenBrightness: false },
  device: { getScreenBrightness: vi.fn(), setScreenBrightness: vi.fn() },
  setSpeed: vi.fn(),
  themeState: {
    isDarkMode: false,
    themeCode: { bg: '#ffffff', fg: '#171717', primary: '#0066cc', isDarkMode: false },
  },
  readerState: {
    viewStates: {},
    viewSettings: { writingMode: 'auto', scrolled: true, zoomMode: 'fit-width', zoomLevel: 100 },
    setProgress: () => {},
    getView: () => ({ renderer: shown.renderer }),
    getViewState: () => ({ isPrimary: true }),
    getViewSettings: () => readerState.viewSettings,
    setView: () => {},
    setViewInited: () => {},
    setViewSettings: () => {},
  },
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: Object.assign(
    (select = (s: typeof readerState): unknown => s) => select(readerState),
    { getState: () => ({ viewStates: {} }) },
  ),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (select: (s: object) => unknown) =>
    select({ getBookData: () => ({ book: { format: 'PDF' }, isFixedLayout: true }) }),
}));
vi.mock('@/store/parallelViewStore', () => ({ useParallelViewStore: () => () => [] }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: Object.assign(() => ({ settings }), { getState: () => ({ settings }) }),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: Object.assign(() => ({ ...themeState }), { getState: () => themeState }),
}));
vi.mock('@/store/deviceStore', () => ({
  useDeviceControlStore: Object.assign(() => device, {
    getState: () => ({ lastScreenBrightness: null }),
  }),
}));
vi.mock('@/helpers/settings', () => ({ saveSysSettings: () => {} }));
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
    appService: { hasScreenBrightness: true, exists: async () => false },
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
    shown.renderer = Object.assign(document.createElement('foliate-fxl'), {
      getContents: () => [],
    });
    view.append(shown.renderer);
    return Object.assign(view, {
      open: async (book: unknown) => {
        view.book = book;
      },
      init: async () => {},
      goToFraction: async () => {},
      renderer: shown.renderer,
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
vi.mock('@/app/reader/hooks/useAutoScroll', () => ({
  useAutoScroll: () => ({
    active: true,
    speed: 100,
    setSpeed,
    wipeCopyRef: { current: null },
    isWipeAhead: () => false,
  }),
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
});

const mount = async () => {
  const props = {
    bookKey: 'pdf-book',
    bookDoc: { metadata: {}, rendition: { layout: 'pre-paginated' } },
    config: {},
    gridInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    contentInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  } as unknown as ComponentProps<typeof FoliateViewer>;

  render(<FoliateViewer {...props} />);
  await waitFor(() => expect(vi.mocked(useFoliateEvents).mock.calls.some(([v]) => v)).toBe(true));
};

// A finger sliding 100px down at `x`; returns whether the native scroll was
// stopped from the first move. The browser lets no one cancel a touch that
// lands while the strip still coasts from a fling: it goes on scrolling.
const slide = (x: number, cancelable = true) => {
  const fire = (type: string, y: number) => {
    const event = new Event(type, { bubbles: true, cancelable });
    const point = { clientX: x, clientY: y, screenX: x, screenY: y };
    Object.assign(event, { touches: type === 'touchend' ? [] : [point] });
    shown.renderer!.dispatchEvent(event);
    return event.defaultPrevented;
  };
  fire('touchstart', 300);
  const stopped = fire('touchmove', 305);
  fire('touchmove', 400);
  fire('touchend', 400);
  return stopped;
};

// #9042: the pages of a scrolled strip take no input while it moves, so a
// touch then lands on the renderer, not in a page's document.
describe('edge swipes on a moving strip of pages', () => {
  it('changes the brightness at the left edge, and the strip stays still', async () => {
    await mount();
    expect(slide(5)).toBe(true);
    expect(device.setScreenBrightness).toHaveBeenCalled();
    expect(setSpeed).not.toHaveBeenCalled();
  });

  it('changes the Auto Scroll speed at the right edge, and the strip stays still', async () => {
    await mount();
    expect(slide(window.innerWidth - 5)).toBe(true);
    expect(setSpeed).toHaveBeenCalled();
    expect(device.setScreenBrightness).not.toHaveBeenCalled();
  });

  it('leaves a swipe that scrolls a coasting strip to the strip', async () => {
    await mount();
    slide(5, false);
    slide(window.innerWidth - 5, false);
    expect(device.setScreenBrightness).not.toHaveBeenCalled();
    expect(setSpeed).not.toHaveBeenCalled();
  });

  it('leaves a swipe away from the edges to the strip', async () => {
    await mount();
    expect(slide(window.innerWidth / 2)).toBe(false);
    expect(device.setScreenBrightness).not.toHaveBeenCalled();
    expect(setSpeed).not.toHaveBeenCalled();
  });
});
