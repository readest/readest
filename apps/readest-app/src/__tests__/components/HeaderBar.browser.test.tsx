import { cleanup, render, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DropdownProvider } from '@/context/DropdownContext';
import Menu from '@/components/Menu';
import HeaderBar from '@/app/reader/components/HeaderBar';
import SectionInfo from '@/app/reader/components/SectionInfo';
import { page } from 'vitest/browser';
import '@/styles/globals.css';

// A store hook called with a selector, or without one for the whole state.
const { storeHook } = vi.hoisted(() => ({
  storeHook:
    <T extends object>(state: () => T) =>
    (select?: (s: T) => unknown) =>
      select ? select(state()) : state(),
}));

// Its size is what the real ones have.
const tool = <button type='button' className='btn btn-ghost h-8 min-h-8 w-8 p-0' />;

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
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
let statusBarHeight = 36 / 1.4875000715255737;
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({
    isDarkMode: false,
    systemUIVisible: true,
    statusBarHeight,
  }),
}));
vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: storeHook(() => ({ isSideBarVisible: false, getIsSideBarVisible: () => false })),
}));
let hoveredBookKey = 'book-1';
vi.mock('@/store/readerStore', () => ({
  useReaderStore: storeHook(() => ({
    // a book whose first page is on screen
    viewStates: { 'book-1': { inited: true } },
    bookKeys: ['book-1'],
    hoveredBookKey,
    getView: () => null,
    getViewSettings: () => ({
      enableAnnotationQuickActions: false,
      showInstantDrawButton: true,
      marginTopPx: 44,
    }),
    setHoveredBookKey: vi.fn(),
  })),
}));
vi.mock('@/store/bookDataStore', async () => {
  const { bookDataStoreHooks } = await import('@/__tests__/helpers/book-data-store-mock');
  const state = { getBookData: () => null, getConfig: () => null };
  return {
    ...bookDataStoreHooks((selector?: (store: typeof state) => unknown) =>
      selector ? selector(state) : state,
    ),
  };
});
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
vi.mock('@/utils/insets', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/insets')>()),
  getHeaderTriggerHeight: () => 0,
}));
vi.mock('@/helpers/settings', () => ({ saveViewSettings: vi.fn() }));
vi.mock('@/hooks/useKeyDownActions', () => ({ useKeyDownActions: () => {} }));

// Keep reader state isolated; header, dropdown, window controls and CSS are real.
vi.mock('@/app/reader/components/SidebarToggler', () => ({
  default: () => <button type='button'>sidebar-toggler</button>,
}));
vi.mock('@/app/reader/components/BookmarkToggler', () => ({ default: () => tool }));
vi.mock('@/app/reader/components/NotebookToggler', () => ({ default: () => tool }));
vi.mock('@/app/reader/components/TranslationToggler', () => ({ default: () => tool }));
vi.mock('@/app/reader/components/ViewMenu', () => ({
  default: () => (
    <Menu
      className='view-menu dropdown-content dropdown-right no-triangle mt-1.5'
      style={{
        marginRight: useEnvMock().appService?.isMobile || window.innerWidth < 640 ? '-36px' : 0,
      }}
    >
      Settings
    </Menu>
  ),
}));
vi.mock('@/app/reader/components/SyncInfoDialog', () => ({ default: () => null }));
vi.mock('@/components/ModalPortal', () => ({ default: () => null }));

const insets = { top: 0, right: 0, bottom: 0, left: 0 };

const renderHeader = (bookTitle = 'Book') =>
  render(
    <DropdownProvider>
      <div className='relative h-screen w-full'>
        <HeaderBar
          bookKey='book-1'
          bookTitle={bookTitle}
          isTopLeft={false}
          isHoveredAnim={false}
          gridInsets={insets}
          screenInsets={insets}
          onCloseBook={vi.fn()}
          onGoToLibrary={vi.fn()}
        />
        <SectionInfo
          bookKey='book-1'
          showDoubleBorder={false}
          isScrolled={false}
          isVertical={false}
          isEink={false}
          horizontalGap={5}
          contentInsets={insets}
          gridInsets={insets}
        />
      </div>
    </DropdownProvider>,
  );

beforeEach(() => {
  hoveredBookKey = 'book-1';
  statusBarHeight = 36 / 1.4875000715255737;
  useEnvMock.mockReturnValue({ envConfig: {}, appService: { isMobile: true, isAndroidApp: true } });
});

afterEach(() => {
  cleanup();
  document.documentElement.classList.remove('ui-rtl');
  document.documentElement.removeAttribute('dir');
  document.documentElement.removeAttribute('data-eink');
  useEnvMock.mockReset();
});

describe('tablet header hit testing (#6242)', () => {
  it.each([
    [686, 1097, 24],
    [807, 1291, 36 / 1.4875000715255737],
    [1291, 807, 36 / 1.4875000715255737],
  ])('keeps button centers clickable with overlapping page chrome at %i x %i', async (width, height, barHeight) => {
    statusBarHeight = barHeight;
    await page.viewport(width, height);
    const { container } = renderHeader();
    const header = container.querySelector('.header-bar') as HTMLElement;
    const buttons = [...header.querySelectorAll('button')].filter(
      (button) => button.getBoundingClientRect().width > 0,
    );
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      const rect = button.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      expect(button.contains(hit), button.title || button.ariaLabel || 'header button').toBe(true);
    }
  });
});

it('lets the page-title strip receive taps while the toolbar is hidden', async () => {
  await page.viewport(807, 1291);
  hoveredBookKey = '';
  const { container } = renderHeader();
  const title = container.querySelector('.sectioninfo') as HTMLElement;
  const rect = title.getBoundingClientRect();
  expect(
    title.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)),
  ).toBe(true);
});

it.each([
  { width: 320, mobile: true, rtl: false, eink: false },
  { width: 390, mobile: false, rtl: false, eink: false },
  { width: 807, mobile: true, rtl: false, eink: false },
  { width: 390, mobile: true, rtl: true, eink: false },
  { width: 390, mobile: true, rtl: false, eink: true },
])('keeps the mobile reader menu near the screen edge and dismissible: %o', async ({
  width,
  mobile,
  rtl,
  eink,
}) => {
  useEnvMock.mockReturnValue({ envConfig: {}, appService: { isMobile: mobile } });
  document.documentElement.classList.toggle('ui-rtl', rtl);
  document.documentElement.setAttribute('data-eink', String(eink));
  await page.viewport(width, 900);
  const { container } = renderHeader();
  fireEvent.click(screen.getByRole('button', { name: 'View Options' }));
  const menu = container.querySelector('.view-menu') as HTMLElement;
  const toggle = screen.getByRole('button', { name: 'View Options' });
  const endGap = width - menu.getBoundingClientRect().right;
  expect(endGap).toBeGreaterThanOrEqual(16);
  expect(endGap).toBeLessThanOrEqual(20);
  expect(menu.getBoundingClientRect().top).toBeCloseTo(toggle.getBoundingClientRect().bottom + 6);
  const overlay = container.querySelector('.overlay') as HTMLElement;
  expect(getComputedStyle(overlay).position).toBe('fixed');
  const outside = document.elementFromPoint(16, 880) as HTMLElement;
  expect(outside).toBe(overlay);
  fireEvent.click(outside);
  expect(screen.getByRole('button', { name: 'View Options' }).getAttribute('aria-expanded')).toBe(
    'false',
  );
});

it('keeps the desktop menu aligned with its toggle', async () => {
  useEnvMock.mockReturnValue({ envConfig: {}, appService: { isMobile: false } });
  await page.viewport(1280, 900);
  const { container } = renderHeader();
  const toggle = screen.getByRole('button', { name: 'View Options' });
  fireEvent.click(toggle);
  const menu = container.querySelector('.view-menu') as HTMLElement;
  expect(menu.getBoundingClientRect().right).toBe(toggle.getBoundingClientRect().right);
});

describe('the book title', () => {
  const LONG = "Alice's Adventures in Wonderland, With Forty-Two Illustrations by John Tenniel";
  const boxes = (container: HTMLElement) =>
    ['.header-tools-start', '.header-title > div', '.header-tools-end'].map((selector) =>
      container.querySelector(selector)!.getBoundingClientRect(),
    );

  it.each([
    [660, false],
    [820, false],
    [1000, false],
    [820, true],
    [1280, false],
  ])('is not covered by the buttons at %ipx (RTL: %s)', async (width, rtl) => {
    document.documentElement.dir = rtl ? 'rtl' : 'ltr';
    await page.viewport(width, 900);
    const { container } = renderHeader(LONG);
    await vi.waitFor(() => {
      const [start, title, end] = boxes(container);
      const [left, right] = rtl ? [end!, start!] : [start!, end!];
      expect(title!.width).toBeGreaterThan(100);
      expect(title!.left).toBeGreaterThanOrEqual(left.right);
      expect(title!.right).toBeLessThanOrEqual(right.left);
    });
  });

  it('is in the middle of a wide bar', async () => {
    await page.viewport(1280, 900);
    const { container } = renderHeader();
    await vi.waitFor(() => {
      const title = boxes(container)[1]!;
      expect(title.left + title.width / 2).toBeCloseTo(640, 0);
    });
  });
});
