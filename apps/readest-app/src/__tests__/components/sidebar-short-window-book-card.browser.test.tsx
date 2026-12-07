/**
 * On a phone in landscape the sidebar's book card (cover, title, author) took
 * 80 px of a ~370 px tall window and left the TOC little room (#8351). Under
 * 640 px tall the card is hidden and the header's Book Menu offers Book
 * Details in its place; taller windows keep the card. A real browser so the
 * height media query follows the viewport, rotation included.
 */

import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

const h = vi.hoisted(() => ({ headerProps: [] as Array<{ showBookDetails?: boolean }> }));

vi.mock('@/hooks/useShortcuts', () => ({ default: vi.fn() }));
vi.mock('@/app/reader/hooks/useSidebar', () => ({
  default: () => ({
    sideBarWidth: '320px',
    getSideBarWidth: () => '320px',
    setSideBarVisible: vi.fn(),
    handleSideBarResize: vi.fn(),
    handleSideBarTogglePin: vi.fn(),
    isSideBarPinned: true,
    isSideBarVisible: true,
  }),
}));
vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: Object.assign(
    () => ({
      isSearchBarVisible: false,
      sideBarBookKey: 'book-1',
      clearSearch: vi.fn(),
      getSearchNavState: () => ({ searchTerm: '', searchResults: null }),
      setSearchBarVisible: vi.fn(),
      setSearchTerm: vi.fn(),
      setSideBarBookKey: vi.fn(),
      setSideBarVisible: vi.fn(),
    }),
    { getState: () => ({ sideBarBookKey: 'book-1' }) },
  ),
}));
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({
    getBookData: () => ({
      book: { title: 'Book' },
      bookDoc: { metadata: { language: 'en' }, toc: [] },
    }),
    getConfig: () => ({ viewSettings: { sideBarTab: 'toc' }, booknotes: [] }),
  })),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => ({ clearSearch: vi.fn() }),
    getViewSettings: () => ({ isEink: false, rtl: false }),
  }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: { globalReadSettings: { isSideBarPinned: true, sideBarWidth: '320px' } },
  }),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({
    updateAppTheme: vi.fn(),
    safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    systemUIVisible: false,
    statusBarHeight: 0,
    isIPhoneDuo: false,
  }),
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: {} }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (value: string) => value }));
vi.mock('@/hooks/useSwipeToDismiss', () => ({
  useSwipeToDismiss: () => ({
    panelRef: { current: null },
    overlayRef: { current: null },
    panelHeight: { current: 0 },
    handleVerticalDragStart: vi.fn(),
  }),
}));
vi.mock('@/hooks/usePanelResize', () => ({
  usePanelResize: () => ({ handleResizeStart: vi.fn(), handleResizeKeyDown: vi.fn() }),
}));
vi.mock('@/components/Overlay', () => ({ Overlay: () => null }));
vi.mock('@/app/reader/components/sidebar/Header', () => ({
  default: (props: { showBookDetails?: boolean }) => {
    h.headerProps.push(props);
    return null;
  },
}));
vi.mock('@/app/reader/components/sidebar/Content', () => ({ default: () => null }));
vi.mock('@/app/reader/components/sidebar/BookCard', () => ({
  default: () => <div data-testid='book-card' />,
}));
vi.mock('@/app/reader/components/sidebar/SearchBar', () => ({ default: () => null }));
vi.mock('@/app/reader/components/sidebar/SearchResults', () => ({ default: () => null }));

const { default: SideBar } = await import('@/app/reader/components/sidebar/SideBar');

afterEach(async () => {
  cleanup();
  h.headerProps = [];
  delete (window.screen as { orientation?: unknown }).orientation;
  await page.viewport(1920, 1080);
});

// The test iframe's viewport changes, but the screen stays the runner's: set
// the screen's orientation to match the device being held that way.
const holdScreen = (type: 'portrait-primary' | 'landscape-primary') =>
  Object.defineProperty(window.screen, 'orientation', {
    configurable: true,
    value: { type, addEventListener: () => {}, removeEventListener: () => {} },
  });
const hold = async (width: number, height: number) => {
  holdScreen(width > height ? 'landscape-primary' : 'portrait-primary');
  await page.viewport(width, height);
};

const bookCard = () => screen.queryByTestId('book-card');
const menuOffersBookDetails = () => h.headerProps.at(-1)?.showBookDetails === true;

describe('sidebar book card by window height', () => {
  it('hides the card on a phone in landscape and moves Book Details into the menu', async () => {
    await hold(800, 369);
    render(<SideBar />);

    expect(bookCard()).toBeNull();
    expect(menuOffersBookDetails()).toBe(true);
  });

  it('keeps the card on a window 640 px tall or more', async () => {
    await hold(800, 640);
    render(<SideBar />);

    expect(bookCard()).not.toBeNull();
    expect(menuOffersBookDetails()).toBe(false);
  });

  it('keeps the card on a phone in portrait', async () => {
    await hold(390, 844);
    render(<SideBar />);

    expect(bookCard()).not.toBeNull();
    expect(menuOffersBookDetails()).toBe(false);
  });

  // Android shrinks the layout viewport under the on-screen keyboard
  // (interactive-widget=resizes-content). On a small portrait phone typing in
  // the sidebar search can leave the viewport wider than tall.
  it('keeps the card when the keyboard shortens a phone in portrait', async () => {
    holdScreen('portrait-primary');
    await page.viewport(360, 330);
    render(<SideBar />);

    expect(bookCard()).not.toBeNull();
    expect(menuOffersBookDetails()).toBe(false);
  });

  it('follows a rotation while the sidebar is open', async () => {
    await hold(390, 844);
    render(<SideBar />);
    expect(bookCard()).not.toBeNull();

    await hold(844, 390);
    await vi.waitFor(() => expect(bookCard()).toBeNull());
    expect(menuOffersBookDetails()).toBe(true);

    await hold(390, 844);
    await vi.waitFor(() => expect(bookCard()).not.toBeNull());
    expect(menuOffersBookDetails()).toBe(false);
  });

  // Both heights are under 640 px, so only the orientation changes.
  it('follows a rotation on a small phone', async () => {
    await hold(320, 568);
    render(<SideBar />);
    expect(bookCard()).not.toBeNull();

    await hold(568, 320);
    await vi.waitFor(() => expect(bookCard()).toBeNull());
    expect(menuOffersBookDetails()).toBe(true);

    await hold(320, 568);
    await vi.waitFor(() => expect(bookCard()).not.toBeNull());
    expect(menuOffersBookDetails()).toBe(false);
  });
});
