import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { DropdownProvider } from '@/context/DropdownContext';
import HeaderBar from '@/app/reader/components/HeaderBar';
import FooterBar from '@/app/reader/components/footerbar/FooterBar';
import SectionInfo from '@/app/reader/components/SectionInfo';
import ProgressBar from '@/app/reader/components/ProgressBar';
import { DEFAULT_BOOK_LAYOUT, DEFAULT_BOOK_STYLE, DEFAULT_VIEW_CONFIG } from '@/services/constants';
import type { BookProgress, ViewSettings } from '@/types/book';
import '@/styles/globals.css';

const h = vi.hoisted(() => ({
  setHoveredBookKey: vi.fn(),
  hoveredBookKey: '',
  viewSettings: null as unknown as ViewSettings,
  select:
    <S,>(state: S) =>
    <R,>(selector?: (s: S) => R) =>
      selector ? selector(state) : state,
}));

h.viewSettings = {
  ...DEFAULT_BOOK_LAYOUT,
  ...DEFAULT_BOOK_STYLE,
  ...DEFAULT_VIEW_CONFIG,
  marginTopPx: 44,
  marginBottomPx: 34,
  compactMarginTopPx: 16,
  scrolled: true,
  showHeader: true,
  showFooter: true,
  showProgressInfo: true,
} as ViewSettings;

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { isMobile: false } }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: { globalReadSettings: { highlightStyle: 'highlight', highlightStyles: {} } },
  }),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: h.select({
    isDarkMode: false,
    systemUIVisible: false,
    statusBarHeight: 0,
    isIPhoneDuo: false,
  }),
}));
vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: () => ({
    isSideBarVisible: false,
    isSideBarPinned: false,
    getIsSideBarVisible: () => false,
    setSideBarVisible: vi.fn(),
  }),
}));
vi.mock('@/store/deviceStore', () => ({
  useDeviceControlStore: () => ({
    acquireBackKeyInterception: vi.fn(),
    releaseBackKeyInterception: vi.fn(),
  }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: h.select({
    bookKeys: ['book-1'],
    hoveredBookKey: h.hoveredBookKey,
    bottomBarTab: '',
    setBottomBarTab: vi.fn(),
    viewStates: { 'book-1': { viewSettings: h.viewSettings } },
    getView: () => ({
      renderer: { page: 1, pages: 4, getContents: () => [], prev: vi.fn(), next: vi.fn() },
      getSectionFractions: () => [],
    }),
    getViewState: () => ({ viewSettings: h.viewSettings }),
    getViewSettings: () => h.viewSettings,
    setHoveredBookKey: h.setHoveredBookKey,
  }),
}));
vi.mock('@/store/readerProgressStore', () => {
  const progress = {
    section: { current: 2, total: 5 },
    sectionLabel: 'Chapter 1',
    pageinfo: { current: 2, total: 5 },
    timeinfo: { section: 0, total: 0 },
  } as BookProgress;
  return {
    useBookProgress: () => progress,
    useBookProgressValue: <T,>(_: string, selector: (p: BookProgress) => T) => selector(progress),
    getBookProgress: () => progress,
    usePagePreview: () => null,
    useReaderProgressStore: h.select({ progresses: { 'book-1': progress } }),
  };
});
vi.mock('@/store/bookDataStore', async () => {
  const { bookDataStoreHooks } = await import('@/__tests__/helpers/book-data-store-mock');
  const state = {
    getBookData: () => ({
      book: { title: 'Book' },
      bookDoc: { sections: [] },
      isFixedLayout: false,
    }),
    getConfig: () => ({}),
    setConfig: vi.fn(),
  };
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
vi.mock('@/hooks/useMedianPageDurationSecs', () => ({ useMedianPageDurationSecs: () => null }));
vi.mock('@/app/reader/hooks/useSpatialNavigation', () => ({ useSpatialNavigation: () => {} }));
vi.mock('@/app/reader/hooks/useWindowFocusRestore', () => ({
  useWindowFocusRestore: () => () => false,
}));
vi.mock('@/helpers/settings', () => ({ saveViewSettings: vi.fn() }));
vi.mock('@/hooks/useKeyDownActions', () => ({ useKeyDownActions: () => {} }));

vi.mock('@/app/reader/components/SidebarToggler', () => ({ default: () => null }));
vi.mock('@/app/reader/components/BookmarkToggler', () => ({ default: () => null }));
vi.mock('@/app/reader/components/NotebookToggler', () => ({ default: () => null }));
vi.mock('@/app/reader/components/TranslationToggler', () => ({ default: () => null }));
vi.mock('@/app/reader/components/DuoBookModeToggler', () => ({ default: () => null }));
vi.mock('@/app/reader/components/ViewMenu', () => ({ default: () => null }));
vi.mock('@/app/reader/components/SyncInfoDialog', () => ({ default: () => null }));
vi.mock('@/components/ModalPortal', () => ({ default: () => null }));
vi.mock('@/app/reader/components/footerbar/MobileFooterBar', () => ({ default: () => null }));
vi.mock('@/app/reader/components/footerbar/DesktopFooterBar', () => ({ default: () => null }));
vi.mock('@/app/reader/components/rsvp', () => ({ RSVPControl: () => null }));
vi.mock('@/app/reader/components/tts/TTSControl', () => ({ default: () => null }));

const insets = { top: 0, right: 0, bottom: 0, left: 0 };

afterEach(async () => {
  await userEvent.unhover(document.body);
  cleanup();
  h.setHoveredBookKey.mockReset();
});

const renderChrome = async () => {
  await page.viewport(1200, 800);
  const { container } = render(
    <DropdownProvider>
      <div className='relative h-screen w-full overflow-hidden'>
        <HeaderBar
          bookKey='book-1'
          bookTitle='Book'
          isTopLeft={true}
          isHoveredAnim={false}
          gridInsets={insets}
          screenInsets={insets}
          onCloseBook={vi.fn()}
          onGoToLibrary={vi.fn()}
        />
        <div className='bg-base-100 absolute inset-0'>
          <SectionInfo
            bookKey='book-1'
            showDoubleBorder={false}
            isScrolled={true}
            isVertical={false}
            isEink={false}
            horizontalGap={5}
            contentInsets={insets}
            gridInsets={insets}
          />
          <ProgressBar
            bookKey='book-1'
            horizontalGap={5}
            contentInsets={insets}
            gridInsets={insets}
          />
        </div>
        <FooterBar bookKey='book-1' bookFormat='EPUB' isHoveredAnim={false} gridInsets={insets} />
      </div>
    </DropdownProvider>,
  );

  const root = container.firstElementChild as HTMLElement;
  return {
    headerTrigger: root.firstElementChild!.firstElementChild as HTMLElement,
    sectionInfo: container.querySelector('.sectioninfo') as HTMLElement,
    progressInfo: container.querySelector('.progressinfo') as HTMLElement,
    footerTrigger: root.querySelector(
      ':scope > div.absolute.bottom-0.z-10:not(.footer-bar)',
    ) as HTMLElement,
  };
};

it('gives chrome hover strips and margin bands their own compositor layers (#7796)', async () => {
  const { headerTrigger, sectionInfo, progressInfo, footerTrigger } = await renderChrome();

  for (const el of [headerTrigger, sectionInfo, progressInfo, footerTrigger]) {
    expect(el).toBeTruthy();
    expect(getComputedStyle(el).transform).not.toBe('none');
  }
});

it('reveals the toolbars on real pointer hover over the isolated strips', async () => {
  const { headerTrigger, footerTrigger } = await renderChrome();

  await userEvent.hover(headerTrigger);
  expect(h.setHoveredBookKey).toHaveBeenCalledWith('book-1');
  h.setHoveredBookKey.mockReset();

  await userEvent.hover(footerTrigger);
  expect(h.setHoveredBookKey).toHaveBeenCalledWith('book-1');
});
