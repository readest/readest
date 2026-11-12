/**
 * In an RTL UI the reader's header runs right to left and the panels swap
 * edges: the sidebar on the right, the notebook on the left. macOS still draws
 * the traffic lights at the window's top left, so the header leaves them room
 * on its left end unless the notebook sits there. Its end padding moves to the
 * left with the rest of the header.
 */

import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

import HeaderBar from '@/app/reader/components/HeaderBar';
import { useNotebookStore } from '@/store/notebookStore';
import { DEFAULT_BOOK_LAYOUT, DEFAULT_BOOK_STYLE, DEFAULT_VIEW_CONFIG } from '@/services/constants';
import type { ViewSettings } from '@/types/book';
import '@/styles/globals.css';

const h = vi.hoisted(() => ({ hasTrafficLight: true, isSideBarVisible: false }));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({
    envConfig: {},
    appService: { isMobile: false, hasTrafficLight: h.hasTrafficLight, hasWindowBar: false },
  }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: { globalReadSettings: { highlightStyle: 'highlight', highlightStyles: {} } },
  }),
}));

const { select } = vi.hoisted(() => ({
  select:
    <S,>(state: S) =>
    <R,>(selector?: (s: S) => R) =>
      selector ? selector(state) : state,
}));

vi.mock('@/store/themeStore', () => ({
  useThemeStore: select({
    isDarkMode: false,
    systemUIVisible: false,
    statusBarHeight: 0,
    isIPhoneDuo: false,
  }),
}));
vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: () => ({
    isSideBarVisible: h.isSideBarVisible,
    getIsSideBarVisible: () => h.isSideBarVisible,
  }),
}));
vi.mock('@/store/trafficLightStore', () => ({
  useTrafficLightStore: () => ({
    trafficLightInFullscreen: false,
    setTrafficLightVisibility: vi.fn(),
  }),
}));
vi.mock('@/hooks/useTrafficLight', () => ({
  useTrafficLight: () => ({ isTrafficLightVisible: h.hasTrafficLight }),
}));
const viewSettings = {
  ...DEFAULT_BOOK_LAYOUT,
  ...DEFAULT_BOOK_STYLE,
  ...DEFAULT_VIEW_CONFIG,
} as ViewSettings;
vi.mock('@/store/readerStore', () => ({
  useReaderStore: select({
    bookKeys: ['book-1'],
    viewStates: {},
    // Hovered, so the header is shown.
    hoveredBookKey: 'book-1',
    getView: () => null,
    getViewSettings: () => viewSettings,
    setHoveredBookKey: vi.fn(),
  }),
}));
vi.mock('@/store/bookDataStore', async () => {
  const { bookDataStoreHooks } = await import('@/__tests__/helpers/book-data-store-mock');
  const state = { getBookData: () => null, getConfig: () => null };
  return bookDataStoreHooks((selector?: (store: typeof state) => unknown) =>
    selector ? selector(state) : state,
  );
});
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (n: number) => n }));
vi.mock('@/app/reader/hooks/useSpatialNavigation', () => ({ useSpatialNavigation: () => {} }));
vi.mock('@/helpers/settings', () => ({ saveViewSettings: vi.fn() }));
vi.mock('@/app/reader/components/SidebarToggler', () => ({ default: () => null }));
vi.mock('@/app/reader/components/BookmarkToggler', () => ({ default: () => null }));
vi.mock('@/app/reader/components/NotebookToggler', () => ({ default: () => null }));
vi.mock('@/app/reader/components/TranslationToggler', () => ({ default: () => null }));
vi.mock('@/app/reader/components/DuoBookModeToggler', () => ({ default: () => null }));
vi.mock('@/app/reader/components/SyncInfoDialog', () => ({ default: () => null }));
vi.mock('@/app/reader/components/ViewMenu', () => ({ default: () => null }));
vi.mock('@/components/ModalPortal', () => ({ default: () => null }));

const insets = { top: 0, right: 0, bottom: 0, left: 0 };

const renderHeader = () =>
  render(
    <div className='relative h-screen w-full'>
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
    </div>,
  );

const padding = () => {
  const style = getComputedStyle(document.querySelector('.header-bar')!);
  return { left: style.paddingLeft, right: style.paddingRight };
};

beforeEach(async () => {
  await page.viewport(1200, 600);
  // What Providers sets for an Arabic UI.
  localStorage.setItem('i18nextLng', 'ar');
  document.documentElement.dir = 'rtl';
  document.documentElement.classList.add('ui-rtl');
  h.hasTrafficLight = true;
  h.isSideBarVisible = false;
  act(() => useNotebookStore.setState({ isNotebookVisible: false }));
});

afterEach(() => {
  cleanup();
  localStorage.removeItem('i18nextLng');
  document.documentElement.removeAttribute('dir');
  document.documentElement.classList.remove('ui-rtl');
});

describe('reader header in an RTL UI', () => {
  it('keeps its end padding on the left without traffic lights', () => {
    h.hasTrafficLight = false;
    renderHeader();
    expect(padding().left).toBe('16px');
  });

  it('leaves the traffic lights room on the left while the sidebar is open on the right', () => {
    h.isSideBarVisible = true;
    renderHeader();
    expect(padding()).toEqual({ left: '80px', right: '16px' });
  });

  it('leaves no room on the left while the notebook is open there', () => {
    act(() => useNotebookStore.setState({ isNotebookVisible: true }));
    renderHeader();
    expect(padding().left).toBe('16px');
  });
});
