/**
 * The reader's panels in an RTL UI (#925): the chrome mirrors with the UI
 * language while the book's own text keeps its direction. Each case renders
 * the LTR UI too, so a mirrored layout can't pass by being broken in both.
 */

import { cleanup, render } from '@testing-library/react';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import SidebarHeader from '@/app/reader/components/sidebar/Header';
import NotebookHeader from '@/app/reader/components/notebook/Header';
import TabNavigation from '@/app/reader/components/sidebar/TabNavigation';
import NotebookTabNavigation from '@/app/reader/components/notebook/NotebookTabNavigation';
import BooknoteItem from '@/app/reader/components/sidebar/BooknoteItem';
import { BooknoteTimeProvider } from '@/app/reader/components/sidebar/BooknoteTime';
import ChatHistoryView from '@/app/reader/components/sidebar/ChatHistoryView';
import SearchBar from '@/app/reader/components/sidebar/SearchBar';
import NotebookEditor from '@/app/reader/components/notebook/NotebookEditor';
import { DictionaryResultsHeader } from '@/app/reader/components/annotator/DictionaryResultsView';
import { useNotebookDocumentStore } from '@/store/notebookDocumentStore';
import { BookNote } from '@/types/book';
import '@/styles/globals.css';

const h = vi.hoisted(() => ({
  conversations: [] as { id: string; bookHash: string; title: string; updatedAt: number }[],
  // Stable like the real context value: SearchBar's effects depend on it.
  appService: { deleteDir: () => Promise.resolve() },
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (n: number) => n,
  useDefaultIconSize: () => 16,
}));
vi.mock('@/hooks/useTrafficLight', () => ({
  useTrafficLight: () => ({ isTrafficLightVisible: false }),
}));
vi.mock('@/store/trafficLightStore', () => ({
  useTrafficLightStore: () => ({ isTrafficLightVisible: false }),
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: h.appService }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: {
      aiSettings: { enabled: true },
      globalReadSettings: { customHighlightColors: {} },
      globalViewSettings: {},
    },
    setSettingsDialogBookKey: vi.fn(),
    setActiveSettingsItemId: vi.fn(),
    setSettingsDialogOpen: vi.fn(),
  }),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: (select: (s: object) => unknown) => select({ isIPhoneDuo: false }),
}));
vi.mock('@/store/sidebarStore', () => {
  const state = {
    sideBarBookKey: 'book-1',
    setSearchTerm: vi.fn(),
    setSearchResults: vi.fn(),
    setSearchProgress: vi.fn(),
    setSearchError: vi.fn(),
    setSearchStatus: vi.fn(),
    getSearchStatus: () => null,
    getSearchNavState: () => ({ searchTerm: '', searchError: null, searchResults: null }),
  };
  return {
    useSidebarStore: (select?: (s: object) => unknown) => (select ? select(state) : state),
  };
});
vi.mock('@/services/librarySearchService', () => ({
  createLibrarySearchSession: () => ({ close: vi.fn() }),
  resolveSearchResultCfis: vi.fn(),
  searchLibraryBooks: vi.fn(),
}));
vi.mock('@/store/readerStore', () => {
  const state = {
    getProgress: () => undefined,
    getView: () => null,
    getViewsById: () => [],
    getViewSettings: () => ({ annotationToolbarItems: [] }),
  };
  return {
    useReaderStore: (select?: (s: object) => unknown) => (select ? select(state) : state),
  };
});
vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => undefined,
  useBookProgressValue: () => undefined,
  getBookProgress: () => null,
}));
vi.mock('@/store/notebookStore', () => ({
  useNotebookStore: () => ({
    setNotebookVisible: vi.fn(),
    setNotebookActiveTab: vi.fn(),
    setNotebookEditAnnotation: vi.fn(),
  }),
}));
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({
    getBookData: () => ({ book: { hash: 'book', title: 'Alice', primaryLanguage: 'en' } }),
    getConfig: () => ({
      booknotes: [],
      searchConfig: { scope: 'section', mode: 'contains', matchCase: false },
    }),
    setConfig: vi.fn(),
    saveConfig: vi.fn(),
    updateBooknotes: vi.fn(),
  })),
}));
vi.mock('@/store/aiChatStore', () => ({
  useAIChatStore: () => ({
    conversations: h.conversations,
    isLoadingHistory: false,
    loadConversations: vi.fn(),
    setActiveConversation: vi.fn(),
    deleteConversation: vi.fn(),
    renameConversation: vi.fn(),
    createConversation: vi.fn(),
  }),
}));
vi.mock('@/app/reader/hooks/useNotebookDocumentCoordinator', () => ({
  flushNotebookDocument: async () => 'saved',
}));
vi.mock('@/components/Dropdown', () => ({ default: () => null }));
vi.mock('@/app/reader/components/sidebar/BookMenu', () => ({ default: () => null }));
// A stand-in the size of the real 32px toggler button.
vi.mock('@/app/reader/components/SidebarToggler', () => ({
  default: () => <span data-testid='toggler' className='inline-block size-8' />,
}));

dayjs.extend(relativeTime);

const uiLanguages = [
  ['an LTR', 'en'],
  ['an RTL', 'ar'],
] as const;

const setUiLanguage = (lang: string) => {
  localStorage.setItem('i18nextLng', lang);
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
};

const rectOf = (el: Element) => el.getBoundingClientRect();

beforeEach(async () => {
  await page.viewport(1200, 600);
  h.conversations = [];
});

afterEach(() => {
  cleanup();
  localStorage.removeItem('i18nextLng');
  localStorage.removeItem('search-history-book');
  document.documentElement.removeAttribute('dir');
});

describe('reader panels in an RTL UI', () => {
  it.each(
    uiLanguages,
  )('keeps the sidebar toggler 12px from the window edge in %s UI, where the header bar has it', (_, lang) => {
    setUiLanguage(lang);
    const { getByTestId, container } = render(
      <div style={{ width: 300 }}>
        <SidebarHeader
          bookKey='book-1'
          isPinned
          isSearchBarVisible={false}
          onClose={vi.fn()}
          onTogglePin={vi.fn()}
          onToggleSearchBar={vi.fn()}
        />
      </div>,
    );
    const header = rectOf(container.querySelector('.sidebar-header')!);
    const toggler = rectOf(getByTestId('toggler'));
    // The header bar's toggler sits 6px (start padding) + 6px (scroller
    // padding) in from the edge; the sidebar opens over it there.
    const fromEdge = lang === 'ar' ? header.right - toggler.right : toggler.left - header.left;
    expect(fromEdge).toBe(12);
  });

  it.each(
    uiLanguages,
  )('points the panels’ Back chevrons at their edge in %s UI', async (_, lang) => {
    await page.viewport(400, 700);
    setUiLanguage(lang);
    // The panels take an RTL book's `dir`; their headers still follow the UI.
    const { container } = render(
      <div dir='rtl'>
        <SidebarHeader
          bookKey='book-1'
          isPinned={false}
          isSearchBarVisible={false}
          onClose={vi.fn()}
          onTogglePin={vi.fn()}
          onToggleSearchBar={vi.fn()}
        />
        <NotebookHeader
          bookKey='book-1'
          activeTab='notes'
          isPinned={false}
          handleClose={vi.fn()}
          handleTogglePin={vi.fn()}
        />
      </div>,
    );
    const rotations = ['.sidebar-header', '.notebook-header'].map(
      (panel) =>
        getComputedStyle(container.querySelector(`${panel} button[title="Close"] svg`)!).rotate,
    );
    const expected = lang === 'ar' ? '180deg' : 'none';
    expect(rotations).toEqual([expected, expected]);
  });

  it.each([
    ['ar', 'popup', undefined, '-1 1'],
    ['en', 'popup', undefined, 'none'],
    ['ar', 'LTR book’s notebook', 'ltr', 'none'],
    ['en', 'RTL book’s notebook', 'rtl', '-1 1'],
  ] as const)('points the dictionary’s Back arrow in an %s UI, in the %s', (lang, _where, dir, scale) => {
    setUiLanguage(lang);
    // Docked in the Notebook, it takes the panel's `dir`, which follows the book.
    const { container } = render(
      <div dir={dir}>
        <DictionaryResultsHeader dir={dir} currentWord='word' canGoBack goBack={vi.fn()} />
      </div>,
    );
    const back = container.querySelector('button[aria-label="Back"] svg')!;
    expect(getComputedStyle(back).scale).toBe(scale);
  });

  it.each(
    uiLanguages,
  )('orders the sidebar and notebook tabs from the start in %s UI', (_, lang) => {
    setUiLanguage(lang);
    const { container } = render(
      <>
        <div style={{ width: 300 }} data-testid='sidebar-tabs'>
          <TabNavigation activeTab='toc' onTabChange={vi.fn()} />
        </div>
        <div style={{ width: 300 }} data-testid='notebook-tabs'>
          <NotebookTabNavigation activeTab='notes' onTabChange={vi.fn()} />
        </div>
      </>,
    );
    for (const id of ['sidebar-tabs', 'notebook-tabs']) {
      const tabs = [
        ...container.querySelectorAll(`[data-testid="${id}"] .bottom-tab > [role="button"]`),
      ];
      expect(tabs.length).toBeGreaterThan(1);
      const first = rectOf(tabs[0]!).left;
      const last = rectOf(tabs.at(-1)!).left;
      expect(lang === 'ar' ? first > last : first < last).toBe(true);
    }
  });

  it.each(
    uiLanguages,
  )('puts the note actions on one side for every booknote of an LTR book in %s UI', (_, lang) => {
    setUiLanguage(lang);
    const item = (overrides: Partial<BookNote>): BookNote => ({
      id: 'note',
      type: 'annotation',
      cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:5)',
      text: 'highlighted words',
      style: 'highlight',
      color: 'yellow',
      note: '',
      createdAt: 1000,
      updatedAt: 1000,
      ...overrides,
    });
    // The sidebar's content keeps an LTR book's direction.
    const { container } = render(
      <BooknoteTimeProvider>
        <ul dir='ltr' style={{ width: 300 }}>
          <BooknoteItem bookKey='book-1' item={item({ id: 'plain' })} />
          <BooknoteItem bookKey='book-1' item={item({ id: 'noted', note: 'my thought' })} />
        </ul>
      </BooknoteTimeProvider>,
    );
    // How far the action buttons stop from the row's end, the left in an
    // RTL UI; a row with a note has one more button than a plain one.
    const actionsGap = [...container.querySelectorAll('li')].map((li) => {
      const actions = [...li.querySelector('button[aria-label="Copy"]')!.parentElement!.children];
      const row = rectOf(li);
      return lang === 'ar'
        ? Math.round(Math.min(...actions.map((b) => rectOf(b).left)) - row.left)
        : Math.round(row.right - Math.max(...actions.map((b) => rectOf(b).right)));
    });
    expect(actionsGap[0]).toBe(actionsGap[1]);
  });

  it.each(uiLanguages)('keeps an English chat title in its own direction in %s UI', (_, lang) => {
    setUiLanguage(lang);
    h.conversations = [{ id: 'c1', bookHash: 'book', title: 'What is X?', updatedAt: 1000 }];
    const { getByText } = render(
      <div style={{ width: 300, height: 400 }}>
        <ChatHistoryView bookKey='book-1' />
      </div>,
    );
    expect(getComputedStyle(getByText('What is X?')).direction).toBe('ltr');
  });

  it.each(
    uiLanguages,
  )('keeps an English search history term in its own direction in %s UI', (_, lang) => {
    setUiLanguage(lang);
    localStorage.setItem('search-history-book', JSON.stringify(['C++']));
    const { getByText } = render(
      <div style={{ width: 300 }}>
        <SearchBar isVisible bookKey='book-1' onHideSearchBar={vi.fn()} />
      </div>,
    );
    expect(getComputedStyle(getByText('C++')).direction).toBe('ltr');
  });

  it.each(uiLanguages)('starts the notebook editor rows at the UI start in %s UI', (_, lang) => {
    setUiLanguage(lang);
    useNotebookDocumentStore.getState().reset();
    useNotebookDocumentStore.getState().hydrate('book', '', null);
    // The notebook's content keeps an LTR book's direction.
    const { getByText } = render(
      <div dir='ltr' style={{ width: 300, height: 400, display: 'flex' }}>
        <NotebookEditor
          bookKey='book-view'
          handleOpenAnnotations={vi.fn()}
          excerpts={[]}
          onDeleteExcerpt={vi.fn()}
        />
      </div>,
    );
    const button = getByText('All notes').closest('button')!;
    const [b, row] = [rectOf(button), rectOf(button.parentElement!)];
    expect(lang === 'ar' ? row.right - b.right : b.left - row.left).toBe(0);
  });
});
