/**
 * Where the reader's bottom bar stands with Android's navigation buttons
 * (#9231). On a phone it is fixed to the screen, whichever of two stacked books
 * it is for; on a tablet, or beside a pinned sidebar, it is at the bottom of its
 * own book, which the buttons may not reach.
 *
 * Needs real layout, so it runs as a browser test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { page } from 'vitest/browser';

import '@/styles/globals.css';
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';

const { storeHook, sidebar } = vi.hoisted(() => ({
  storeHook:
    <T extends object>(state: () => T) =>
    (select?: (s: T) => unknown) =>
      select ? select(state()) : state(),
  sidebar: { isSideBarVisible: false, isSideBarPinned: false, setSideBarVisible: () => {} },
}));

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isMobile: true, isAndroidApp: true } }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: storeHook(() => ({
    viewStates: {},
    hoveredBookKey: 'book-1',
    setHoveredBookKey: () => {},
    bottomBarTab: '',
    setBottomBarTab: () => {},
    getView: () => null,
    getViewState: () => null,
    getProgress: () => null,
    getViewSettings: () => null,
  })),
}));
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({
    getConfig: () => null,
    setConfig: () => {},
    getBookData: () => null,
  })),
}));
vi.mock('@/store/sidebarStore', () => ({ useSidebarStore: storeHook(() => sidebar) }));
vi.mock('@/store/deviceStore', () => ({
  useDeviceControlStore: storeHook(() => ({
    acquireBackKeyInterception: () => {},
    releaseBackKeyInterception: () => {},
  })),
}));
vi.mock('@/app/reader/hooks/useSpatialNavigation', () => ({ useSpatialNavigation: () => {} }));
vi.mock('@/app/reader/hooks/useFirstPageShown', () => ({ useFirstPageShown: () => true }));
vi.mock('@/app/reader/components/tts/TTSControl', () => ({ default: () => null }));
vi.mock('@/app/reader/components/rsvp', () => ({ RSVPControl: () => null }));

const { useThemeStore } = await import('@/store/themeStore');
const { default: FooterBar } = await import('@/app/reader/components/footerbar/FooterBar');

const none = { top: 0, right: 0, bottom: 0, left: 0 };
const CELL_HEIGHT = 400;
// The footer of a book whose cell is at the top of the screen, and what the
// buttons cover of that cell.
const renderFooter = (buttons: number | null) => {
  render(
    <div
      style={{
        position: 'absolute',
        inset: '0 0 auto 0',
        height: CELL_HEIGHT,
        ...(buttons === null ? {} : { '--cell-navigation-bar-bottom': `${buttons}px` }),
      }}
    >
      <FooterBar bookKey='book-1' bookFormat='EPUB' isHoveredAnim={false} gridInsets={none} />
    </div>,
  );
  const footer = screen.getByRole('contentinfo');
  for (const animation of footer.getAnimations({ subtree: true })) animation.finish();
  // The row of icons, not the closed panels parked under it.
  const icons = [...footer.querySelectorAll('.z-30 button')]
    .map((button) => button.getBoundingClientRect())
    .filter((rect) => rect.width);
  return {
    footer: footer.getBoundingClientRect().bottom,
    icons: Math.max(...icons.map((rect) => rect.bottom)),
    iconsRight: Math.max(...icons.map((rect) => rect.right)),
  };
};

beforeEach(() => {
  sidebar.isSideBarPinned = false;
  useThemeStore.setState({ navigationBarInsets: { ...none, bottom: 48 } });
});
afterEach(() => {
  cleanup();
  useThemeStore.setState({ navigationBarInsets: null });
});

describe('the reader footer with Android navigation buttons', () => {
  it('clears them on a phone, also for the upper of two stacked books', async () => {
    await page.viewport(412, 900);
    const upper = renderFooter(0);
    expect(upper.footer).toBe(900);
    expect(upper.icons).toBeLessThanOrEqual(900 - 48);
  });

  // A phone in landscape split screen: the bar spans the window, past its book.
  it('clears them at a side, also for the book on the other side', async () => {
    await page.viewport(600, 360);
    useThemeStore.setState({ navigationBarInsets: { ...none, right: 120 } });
    expect(renderFooter(0).iconsRight).toBeLessThanOrEqual(600 - 120);
  });

  it('ends at the bottom of a book the buttons do not reach', async () => {
    await page.viewport(412, 900);
    sidebar.isSideBarPinned = true;
    const upper = renderFooter(0);
    cleanup();
    const reached = renderFooter(48);
    expect(upper.footer).toBe(CELL_HEIGHT);
    expect(upper.icons - reached.icons).toBe(48);
  });

  it('stands on them on a tablet in landscape, in the bottom row only', async () => {
    await page.viewport(1200, 800);
    expect(renderFooter(48).footer).toBe(CELL_HEIGHT - 48);
    cleanup();
    expect(renderFooter(0).footer).toBe(CELL_HEIGHT);
  });

  it('stays at the edge with gesture navigation', async () => {
    useThemeStore.setState({ navigationBarInsets: null });
    await page.viewport(1200, 800);
    expect(renderFooter(null).footer).toBe(CELL_HEIGHT);
  });
});
