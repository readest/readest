// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import HeaderBar from '@/app/reader/components/HeaderBar';
import { eventDispatcher } from '@/utils/event';
import { createHoverView } from '@/__tests__/helpers/hover-view';

// A store hook called with a selector, or without one for the whole state.
const { storeHook } = vi.hoisted(() => ({
  storeHook:
    <T extends object>(state: () => T) =>
    (select?: (s: T) => unknown) =>
      select ? select(state()) : state(),
}));

// jsdom ships no ResizeObserver, and HeaderBar constructs one to track its own
// width. Same stub pattern as popup-resting-triangle.test.
class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, params?: Record<string, string>) =>
    key.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => params?.[name] ?? ''),
}));

const useEnvMock = vi.fn();
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => useEnvMock(),
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: storeHook(() => ({
    settings: { globalReadSettings: { highlightStyle: 'highlight', highlightStyles: {} } },
  })),
}));
let isIPhoneDuo = false;
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({
    isDarkMode: false,
    systemUIVisible: true,
    statusBarHeight: 0,
    isIPhoneDuo,
  }),
}));
vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: storeHook(() => ({ isSideBarVisible: false, getIsSideBarVisible: () => false })),
}));
const setHoveredBookKey = vi.hoisted(() => vi.fn());
let enableAnnotationQuickActions = false;
let showInstantDrawButton = true;
let view: ReturnType<typeof createHoverView> | null = null;
vi.mock('@/store/readerStore', () => ({
  useReaderStore: storeHook(() => ({
    viewStates: {},
    bookKeys: ['book-1'],
    hoveredBookKey: 'book-1',
    getView: () => view,
    getViewSettings: () => ({ enableAnnotationQuickActions, showInstantDrawButton }),
    setHoveredBookKey,
  })),
}));
let currentBookData: {
  book?: { title: string; metadata?: { series?: string; seriesIndex?: number } };
} | null = null;
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({ getBookData: () => currentBookData, getConfig: () => null })),
}));
vi.mock('@/store/trafficLightStore', () => ({
  useTrafficLightStore: () => ({
    trafficLightInFullscreen: false,
    setTrafficLightVisibility: vi.fn(),
  }),
}));
vi.mock('@/hooks/useTrafficLight', () => ({
  useTrafficLight: () => ({ isTrafficLightVisible: false }),
}));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (n: number) => n }));
vi.mock('@/app/reader/hooks/useSpatialNavigation', () => ({ useSpatialNavigation: () => {} }));
vi.mock('@/utils/insets', () => ({
  getHeaderTriggerHeight: () => 0,
  getHorizontalInsetStyle: () => ({}),
}));
vi.mock('@/helpers/settings', () => ({ saveViewSettings: vi.fn() }));

// Child toolbar buttons are stubbed to bare, identifiable markup: this test is
// about which of them the header decides to render, not how they look.
vi.mock('@/app/reader/components/SidebarToggler', () => ({
  default: () => <button type='button'>sidebar-toggler</button>,
}));
vi.mock('@/app/reader/components/BookmarkToggler', () => ({ default: () => null }));
vi.mock('@/app/reader/components/NotebookToggler', () => ({
  default: () => <button type='button'>notebook-toggler</button>,
}));
vi.mock('@/app/reader/components/TranslationToggler', () => ({
  default: () => <button type='button'>translation-toggler</button>,
}));
vi.mock('@/app/reader/components/AppearanceToggler', () => ({
  default: ({ hasFooterPanels }: { hasFooterPanels: boolean }) =>
    hasFooterPanels ? null : <button type='button'>appearance-toggler</button>,
}));
vi.mock('@/app/reader/components/ViewMenu', () => ({ default: () => null }));
vi.mock('@/app/reader/components/SyncInfoDialog', () => ({ default: () => null }));
vi.mock('@/components/WindowButtons', () => ({ default: () => null }));
vi.mock('@/components/Dropdown', () => ({
  default: ({ label }: { label: string }) => <div data-dropdown={label} />,
}));
vi.mock('@/components/ModalPortal', () => ({ default: () => null }));

const setViewport = (width: number, height: number) => {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
};

const insets = { top: 0, right: 0, bottom: 0, left: 0 };

const renderHeader = () =>
  render(
    <HeaderBar
      bookKey='book-1'
      bookTitle='Book'
      isTopLeft={false}
      isHoveredAnim={false}
      gridInsets={insets}
      screenInsets={insets}
      onCloseBook={vi.fn()}
      onGoToLibrary={vi.fn()}
    />,
  );

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', MockResizeObserver);
  useEnvMock.mockReturnValue({ envConfig: {}, appService: { isMobile: true } });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useEnvMock.mockReset();
  setHoveredBookKey.mockReset();
  currentBookData = null;
  isIPhoneDuo = false;
  enableAnnotationQuickActions = false;
  showInstantDrawButton = true;
  view = null;
});

it('starts Instant Draw directly from the toolbar when Quick Actions are disabled', () => {
  setViewport(834, 1194);
  const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
  try {
    renderHeader();
    fireEvent.click(screen.getByRole('button', { name: 'Instant Draw' }));
    expect(dispatch).toHaveBeenCalledWith('handwriting', { action: 'toggle', bookKey: 'book-1' });
  } finally {
    dispatch.mockRestore();
  }
});

it('leaves Instant Draw out of the toolbar when it is turned off on this device (#8675)', () => {
  showInstantDrawButton = false;
  setViewport(834, 1194);
  renderHeader();
  expect(screen.queryByRole('button', { name: 'Instant Draw' })).toBeNull();
});

describe('HeaderBar button order (#8044)', () => {
  const controls = (group: Element | null) =>
    [...group!.querySelectorAll('button, [data-dropdown]')].map(
      (el) => el.getAttribute('data-dropdown') ?? el.getAttribute('aria-label') ?? el.textContent,
    );

  it('puts Instant Draw next to the Quick Action button and Translate next to Notebook', () => {
    enableAnnotationQuickActions = true;
    setViewport(1194, 834);
    const { container } = renderHeader();

    expect(controls(container.querySelector('.header-tools-start')).slice(-2)).toEqual([
      'Instant Draw',
      'Enable Quick Action on Selection',
    ]);
    expect(controls(container.querySelector('.header-tools-end'))).toEqual([
      'appearance-toggler',
      'translation-toggler',
      'notebook-toggler',
      'View Options',
    ]);
  });
});

// The footer's Color and Font & Layout panels are there instead (#5296).
describe('HeaderBar Appearance button', () => {
  it.each([
    ['a phone', 390, 844, true, false],
    ['a tablet held upright', 834, 1194, true, false],
    ['a narrow desktop window', 600, 900, false, false],
    ['a tablet on its side', 1194, 834, true, true],
    ['a phone on its side', 844, 390, true, true],
    ['a desktop window', 1280, 800, false, true],
  ])('on %s', (_name, width, height, isMobile, isShown) => {
    useEnvMock.mockReturnValue({ envConfig: {}, appService: { isMobile } });
    setViewport(width, height);
    renderHeader();
    expect(!!screen.queryByText('appearance-toggler')).toBe(isShown);
  });
});

describe('HeaderBar sidebar toggle', () => {
  it('is shown on tablet portrait, top-left as on desktop (#7292)', () => {
    setViewport(834, 1194);
    renderHeader();
    expect(screen.getByText('sidebar-toggler')).toBeTruthy();
  });

  it('stays hidden on iPhone Duo, which keeps the phone bars in every pose', () => {
    isIPhoneDuo = true;
    setViewport(951, 669);
    renderHeader();
    expect(screen.queryByText('sidebar-toggler')).toBeNull();
  });

  it('is shown on tablet landscape, which gets the desktop footer bar', () => {
    setViewport(1194, 834);
    renderHeader();
    expect(screen.getByText('sidebar-toggler')).toBeTruthy();
  });

  it('is shown on desktop', () => {
    useEnvMock.mockReturnValue({ envConfig: {}, appService: { isMobile: false } });
    setViewport(1440, 900);
    renderHeader();
    expect(screen.getByText('sidebar-toggler')).toBeTruthy();
  });
});

describe('HeaderBar font button', () => {
  it('is gone on every platform, since it opened the last panel rather than Font', () => {
    useEnvMock.mockReturnValue({ envConfig: {}, appService: { isMobile: false } });
    setViewport(1440, 900);
    renderHeader();
    // queryByRole, not querySelector: jsdom's selector engine fails to match
    // [aria-label="Font & Layout"] on the `&`, so a CSS-based assertion here
    // passes whether or not the button is rendered.
    expect(screen.queryByRole('button', { name: 'Font & Layout' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Settings' })).toBeNull();
  });
});

describe('HeaderBar mobile toolbar stability', () => {
  it('reserves room for the bookmark and Instant Draw touch halos inside the scroller', () => {
    setViewport(392, 872);
    const { container } = renderHeader();
    const scroller = container.querySelector('.header-tools-start > .no-scrollbar');

    expect(scroller).not.toBeNull();
    expect(scroller!.classList.contains('px-1.5')).toBe(true);
  });
});

describe('HeaderBar book metadata data attributes (#5776)', () => {
  // The desktop header only prints the title; series readers want "Book 2"
  // next to it. Exposed on .header-title as inert data attributes so Custom
  // Reader UI CSS can append them with attr() without a default UI change.
  it('exposes title, series and series index on .header-title', () => {
    currentBookData = {
      book: { title: 'Book', metadata: { series: 'The Expanse', seriesIndex: 2 } },
    };
    useEnvMock.mockReturnValue({ envConfig: {}, appService: { isMobile: false } });
    setViewport(1440, 900);
    const { container } = renderHeader();
    const title = container.querySelector('.header-title') as HTMLElement;

    expect(title.getAttribute('data-book-title')).toBe('Book');
    expect(title.getAttribute('data-book-series')).toBe('The Expanse');
    expect(title.getAttribute('data-book-series-index')).toBe('2');
  });

  it('leaves the series attributes off for a standalone book', () => {
    currentBookData = { book: { title: 'Book', metadata: {} } };
    useEnvMock.mockReturnValue({ envConfig: {}, appService: { isMobile: false } });
    setViewport(1440, 900);
    const { container } = renderHeader();
    const title = container.querySelector('.header-title') as HTMLElement;

    expect(title.getAttribute('data-book-title')).toBe('Book');
    expect(title.hasAttribute('data-book-series')).toBe(false);
    expect(title.hasAttribute('data-book-series-index')).toBe(false);
  });
});

describe('HeaderBar hover strip (#6999)', () => {
  // The strip along the top edge reveals the header on mouseenter, and the
  // header hides on its own mouseleave. A pointer that crosses the strip and
  // lands in the book with its next move never entered the header, so only the
  // strip sees it go.
  const hoverStrip = (container: HTMLElement) =>
    container.querySelector('div[role="none"]') as HTMLElement;

  beforeEach(() => {
    useEnvMock.mockReturnValue({ envConfig: {}, appService: { isMobile: false } });
    setViewport(1440, 900);
  });

  const renderWithHeaderAt = (rect: Partial<DOMRect>) => {
    const result = renderHeader();
    vi.spyOn(screen.getByRole('banner'), 'getBoundingClientRect').mockReturnValue({
      left: 0,
      right: 1440,
      top: 0,
      bottom: 44,
      ...rect,
    } as DOMRect);
    return result;
  };

  it('hides the header when the pointer leaves the strip for the book', () => {
    const { container } = renderWithHeaderAt({});
    fireEvent.mouseLeave(hoverStrip(container), { clientX: 700, clientY: 300 });
    expect(setHoveredBookKey).toHaveBeenCalledWith('');
  });

  it('keeps the header when the pointer leaves the strip for the header itself', () => {
    const { container } = renderWithHeaderAt({});
    fireEvent.mouseLeave(hoverStrip(container), { clientX: 700, clientY: 20 });
    expect(setHoveredBookKey).not.toHaveBeenCalledWith('');
  });

  it('keeps the header for a pointer on the top row of a maximized window (#7015)', () => {
    // The pointer can't go above y=0, the header's own top edge, so the strip
    // and the header passing it back and forth there must not hide it.
    const { container } = renderWithHeaderAt({});
    fireEvent.mouseLeave(hoverStrip(container), { clientX: 700, clientY: 0 });
    fireEvent.mouseLeave(screen.getByRole('banner'), { clientX: 700, clientY: 0 });
    expect(setHoveredBookKey).not.toHaveBeenCalledWith('');
  });

  it('lets the pointer through to a highlight only while the pointer is on it (#8596)', () => {
    view = createHoverView(true);
    const strip = hoverStrip(renderHeader().container);
    expect(strip.className).toContain('pointer-events-none');
    act(() => view!.hover(false));
    expect(strip.className).toContain('pointer-events-auto');
    act(() => view!.hover(true));
    expect(strip.className).toContain('pointer-events-none');
  });
});

describe('HeaderBar focus reveal (#6940)', () => {
  // A header button clicked earlier keeps focus after the header hides. When
  // the window is activated again, the webview fires `focus` on the window and
  // then on that button: the header must not reveal itself for that, since the
  // pointer is elsewhere and no mouseleave would ever hide it again.
  const focusHeaderButton = () =>
    act(() => {
      screen.getByText('sidebar-toggler').focus();
    });

  beforeEach(() => {
    useEnvMock.mockReturnValue({ envConfig: {}, appService: { isMobile: false } });
    setViewport(1440, 900);
  });

  it('shows the header when focus moves into it, as a Tab does', () => {
    renderHeader();
    focusHeaderButton();
    expect(setHoveredBookKey).toHaveBeenCalledWith('book-1');
  });

  it('stays hidden when the window hands focus back to a header button', () => {
    renderHeader();
    act(() => {
      window.dispatchEvent(new FocusEvent('focus'));
    });
    focusHeaderButton();
    expect(setHoveredBookKey).not.toHaveBeenCalledWith('book-1');
  });
});
