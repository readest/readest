/**
 * On e-ink the sidebar and notebook are the page's white, so each draws an ink
 * rule on the edge that faces the page (#7817). The sidebar sits on the UI's
 * start edge (left, or right in an RTL UI) and the notebook on the other, but
 * each takes the book's `dir`, so a logical `border-e`/`border-s` put the rule
 * on the screen edge for an RTL book. Render both for an Arabic RTL book and
 * an English one, in an LTR and an RTL UI, and check the physical edge.
 */

import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

const h = vi.hoisted(() => ({
  language: 'ar',
  rtl: true,
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
  isIPhoneDuo: false,
}));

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
      clearBooknotesNav: vi.fn(),
    }),
    { getState: () => ({ sideBarBookKey: 'book-1' }) },
  ),
}));
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({
    getBookData: () => ({
      book: { title: 'Book' },
      bookDoc: { metadata: { language: h.language }, toc: [] },
    }),
    getConfig: () => ({ viewSettings: { sideBarTab: 'toc' }, booknotes: [] }),
    setConfig: vi.fn(),
    updateBooknotes: vi.fn(),
    saveConfig: vi.fn(),
  })),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => ({ clearSearch: vi.fn() }),
    getViewSettings: () => ({ isEink: true, rtl: h.rtl }),
  }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: {
      globalReadSettings: {
        isSideBarPinned: true,
        sideBarWidth: '320px',
        notebookWidth: '320px',
        isNotebookPinned: true,
        notebookActiveTab: 'notes',
      },
    },
  }),
}));
vi.mock('@/store/aiChatStore', () => ({
  useAIChatStore: () => ({ activeConversationId: null }),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({
    updateAppTheme: vi.fn(),
    safeAreaInsets: h.insets,
    systemUIVisible: false,
    statusBarHeight: 0,
    isIPhoneDuo: h.isIPhoneDuo,
  }),
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: {} }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (value: string) => value,
}));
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
vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (size: number) => size,
  useDefaultIconSize: () => 20,
}));
vi.mock('@/helpers/settings', () => ({ saveSysSettings: vi.fn() }));
vi.mock('@/app/reader/hooks/useNotebookDocumentCoordinator', () => ({
  flushNotebookDocument: vi.fn(),
  useNotebookDocumentCoordinator: vi.fn(),
}));
vi.mock('@/components/Overlay', () => ({ Overlay: () => null }));
vi.mock('@/app/reader/components/sidebar/Header', () => ({ default: () => null }));
vi.mock('@/app/reader/components/sidebar/Content', () => ({ default: () => null }));
vi.mock('@/app/reader/components/sidebar/BookCard', () => ({
  default: () => <div data-testid='book-card' />,
}));
vi.mock('@/app/reader/components/sidebar/SearchBar', () => ({ default: () => null }));
vi.mock('@/app/reader/components/sidebar/SearchResults', () => ({ default: () => null }));
vi.mock('@/app/reader/components/notebook/NotebookEditor', () => ({ default: () => null }));
vi.mock('@/app/reader/components/notebook/NotebookTabNavigation', () => ({
  default: () => null,
}));
vi.mock('@/app/reader/components/notebook/AIAssistant', () => ({ default: () => null }));

const { default: SideBar } = await import('@/app/reader/components/sidebar/SideBar');
const { default: Notebook } = await import('@/app/reader/components/notebook/Notebook');
const { useNotebookStore } = await import('@/store/notebookStore');
await import('@/styles/globals.css');

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-eink');
  document.documentElement.removeAttribute('dir');
  document.documentElement.classList.remove('ui-rtl');
  localStorage.removeItem('i18nextLng');
  h.insets = { top: 0, right: 0, bottom: 0, left: 0 };
  h.isIPhoneDuo = false;
});

const edges = (selector: string) => {
  const style = getComputedStyle(document.querySelector(selector)!);
  return { left: style.borderLeftWidth, right: style.borderRightWidth };
};

const renderPanels = (notebookPinned = true) => {
  document.documentElement.setAttribute('data-eink', 'true');
  render(
    <div className='panel-row relative flex' style={{ width: 1200, height: 600 }}>
      <SideBar />
      <div className='flex-1' />
      <Notebook />
    </div>,
  );
  act(() => {
    useNotebookStore.setState({ isNotebookVisible: true, isNotebookPinned: notebookPinned });
  });
};

describe.each([
  { book: 'an Arabic RTL book', language: 'ar', rtl: true },
  { book: 'an English book', language: 'en', rtl: false },
])('e-ink panel edge for $book', ({ language, rtl }) => {
  it('rules the sidebar on its right edge and the notebook on its left', () => {
    h.language = language;
    h.rtl = rtl;
    renderPanels();

    expect(edges('.sidebar-container')).toEqual({ left: '0px', right: '1px' });
    expect(edges('.notebook-container')).toEqual({ left: '1px', right: '0px' });
  });
});

// The rule under the book card was grey on e-ink while the panel's other rules
// were ink (#8115).
it('rules the book card off from the TOC in ink', async () => {
  await page.viewport(1280, 800);
  renderPanels();
  const { container } = render(<div className='bg-base-content' />);
  const ink = getComputedStyle(container.firstElementChild!).backgroundColor;
  const rule = getComputedStyle(
    document.querySelector('[data-testid="book-card"]')!.parentElement!,
  );

  expect(rule.borderBottomWidth).toBe('1px');
  expect(rule.borderBottomColor).toBe(ink);
});

// What Providers sets for an Arabic UI: the panels swap screen edges.
describe.each([
  { book: 'an Arabic RTL book', language: 'ar', rtl: true },
  { book: 'an English book', language: 'en', rtl: false },
])('panels in an RTL UI for $book', ({ language, rtl }) => {
  const renderRtlUI = async (notebookPinned = true) => {
    // Wide enough for side panels; under 640 px they are full-width sheets.
    await page.viewport(1400, 800);
    localStorage.setItem('i18nextLng', 'ar');
    document.documentElement.dir = 'rtl';
    document.documentElement.classList.add('ui-rtl');
    h.language = language;
    h.rtl = rtl;
    renderPanels(notebookPinned);
  };
  const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
  const straddles = (panel: string, x: number) => {
    const bar = rect(`${panel} > .drag-bar`);
    return bar.left < x && x < bar.right;
  };

  it('puts the sidebar on the right and the notebook on the left, each ruled toward the page', async () => {
    await renderRtlUI();

    expect(rect('.sidebar-container').right).toBe(rect('.panel-row').right);
    expect(rect('.notebook-container').left).toBe(rect('.panel-row').left);
    expect(edges('.sidebar-container')).toEqual({ left: '1px', right: '0px' });
    expect(edges('.notebook-container')).toEqual({ left: '0px', right: '1px' });
  });

  it('puts each drag bar on the edge that faces the page', async () => {
    await renderRtlUI();

    expect(straddles('.sidebar-container', rect('.sidebar-container').left)).toBe(true);
    expect(straddles('.notebook-container', rect('.notebook-container').right)).toBe(true);
  });

  it('floats an unpinned notebook on the left', async () => {
    await renderRtlUI(false);

    expect(getComputedStyle(document.querySelector('.notebook-container')!).position).toBe(
      'absolute',
    );
    expect(rect('.notebook-container').left).toBe(rect('.panel-row').left);
  });

  it('pads each panel only on its screen edge', async () => {
    h.isIPhoneDuo = true;
    h.insets = { top: 0, right: 40, bottom: 0, left: 30 };
    await renderRtlUI();

    const padding = (selector: string) => {
      const style = getComputedStyle(document.querySelector(selector)!);
      return { left: style.paddingLeft, right: style.paddingRight };
    };
    expect(padding('.sidebar-container')).toEqual({ left: '0px', right: '40px' });
    expect(padding('.notebook-container')).toEqual({ left: '30px', right: '0px' });
  });
});
