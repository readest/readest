// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import FooterBar from '@/app/reader/components/footerbar/FooterBar';
import { createHoverView } from '@/__tests__/helpers/hover-view';

// A store hook called with a selector, or without one for the whole state.
const { storeHook } = vi.hoisted(() => ({
  storeHook:
    <T extends object>(state: () => T) =>
    (select?: (s: T) => unknown) =>
      select ? select(state()) : state(),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
const appService = vi.hoisted(() => ({ isMobile: false }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService }),
}));
const setHoveredBookKey = vi.hoisted(() => vi.fn());
let view: ReturnType<typeof createHoverView> | null = null;
vi.mock('@/store/readerStore', () => ({
  useReaderStore: storeHook(() => ({
    viewStates: {},
    hoveredBookKey: 'book-1',
    setHoveredBookKey,
    bottomBarTab: '',
    setBottomBarTab: vi.fn(),
    getView: () => view,
    getViewState: () => null,
    getProgress: () => null,
    getViewSettings: () => null,
  })),
}));
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({
    getConfig: () => null,
    setConfig: vi.fn(),
    getBookData: () => null,
  })),
}));
vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: storeHook(() => ({
    isSideBarVisible: false,
    isSideBarPinned: false,
    setSideBarVisible: vi.fn(),
  })),
}));
vi.mock('@/store/deviceStore', () => ({
  useDeviceControlStore: storeHook(() => ({
    acquireBackKeyInterception: vi.fn(),
    releaseBackKeyInterception: vi.fn(),
  })),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: (select: (s: { isIPhoneDuo: boolean }) => unknown) =>
    select({ isIPhoneDuo: false }),
}));
vi.mock('@/app/reader/hooks/useSpatialNavigation', () => ({ useSpatialNavigation: () => {} }));
vi.mock('@/app/reader/components/footerbar/MobileFooterBar', () => ({ default: () => null }));
vi.mock('@/app/reader/components/footerbar/DesktopFooterBar', () => ({ default: () => null }));
vi.mock('@/app/reader/components/tts/TTSControl', () => ({ default: () => null }));
vi.mock('@/app/reader/components/rsvp', () => ({ RSVPControl: () => null }));

const insets = { top: 0, right: 0, bottom: 0, left: 0 };

// The strip along the bottom edge reveals the footer on mouseenter, and the
// footer hides on its own mouseleave. A pointer that crosses the strip and
// lands in the book with its next move (coming up from a taskbar that covers
// most of the strip, #6999) never entered the footer, so only the strip sees
// it go.
describe('FooterBar hover strip (#6999)', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
  });

  afterEach(() => {
    cleanup();
    setHoveredBookKey.mockReset();
    appService.isMobile = false;
    view = null;
  });

  const renderWithFooterAt = () => {
    const { container } = render(
      <FooterBar bookKey='book-1' bookFormat='EPUB' isHoveredAnim={false} gridInsets={insets} />,
    );
    vi.spyOn(screen.getByRole('contentinfo'), 'getBoundingClientRect').mockReturnValue({
      left: 0,
      right: 1440,
      top: 848,
      bottom: 900,
    } as DOMRect);
    return container.querySelector('div[role="none"]') as HTMLElement;
  };

  it('hides the footer when the pointer leaves the strip for the book', () => {
    const strip = renderWithFooterAt();
    fireEvent.mouseLeave(strip, { clientX: 700, clientY: 600 });
    expect(setHoveredBookKey).toHaveBeenCalledWith('');
  });

  it('keeps the footer when the pointer leaves the strip for the footer itself', () => {
    const strip = renderWithFooterAt();
    fireEvent.mouseLeave(strip, { clientX: 700, clientY: 870 });
    expect(setHoveredBookKey).not.toHaveBeenCalledWith('');
  });

  // A finger's tap moves the page's one mouse pointer. If a pen last rested on
  // the footer, the pointer leaves it before the click, and hiding the bars
  // there takes the tapped button away.
  it.each([
    ['a computer', false, 1440, true],
    ['a phone', true, 400, false],
    ['a tablet', true, 800, false],
  ])('hides the footer when the pointer leaves it: on %s', (_on, isMobile, width, hides) => {
    appService.isMobile = isMobile;
    Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
    renderWithFooterAt();
    fireEvent.mouseLeave(screen.getByRole('contentinfo'));
    expect(setHoveredBookKey.mock.calls).toEqual(hides ? [['']] : []);
  });

  // The strip lets the pointer through to a highlight under it, and takes it
  // back once the pointer has left the highlight (#8596).
  it('takes the pointer again after it leaves a highlight', () => {
    view = createHoverView(true);
    const strip = renderWithFooterAt();
    expect(strip.className).toContain('pointer-events-none');
    act(() => view!.hover(false));
    expect(strip.className).not.toContain('pointer-events-none');
    act(() => view!.hover(true));
    expect(strip.className).toContain('pointer-events-none');
  });
});
