// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';

import type { Book, BookConfig, ViewSettings } from '@/types/book';
import type { FoliateView } from '@/types/view';
import type { BookDoc } from '@/libs/document';
import type { SystemSettings } from '@/types/settings';

const h = vi.hoisted(() => {
  const appService = {
    hasWindow: false,
    isDesktopApp: false,
    saveSettings: vi.fn(async () => {}),
  };
  return { appService, envConfig: { getAppService: async () => appService } };
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), back: vi.fn() }),
  useSearchParams: () => null,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: h.envConfig, appService: h.appService }),
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/hooks/useAndroidGamepadConnection', () => ({
  useAndroidGamepadConnection: () => false,
}));
vi.mock('@/hooks/useGamepad', () => ({ useGamepad: () => {} }));
vi.mock('@/app/reader/hooks/useBooksManager', () => ({
  default: () => ({ bookKeys: ['h1-k1'], dismissBook: vi.fn(), getNextBookKey: vi.fn() }),
}));
vi.mock('@/app/reader/hooks/useBookShortcuts', () => ({ default: () => {} }));
vi.mock('@/app/reader/components/sidebar/SideBar', () => ({ default: () => null }));
vi.mock('@/app/reader/components/notebook/Notebook', () => ({ default: () => null }));
vi.mock('@/app/reader/components/notebook/NotebookTransitionAlert', () => ({
  default: () => null,
}));
vi.mock('@/app/reader/components/BooksGrid', () => ({ default: () => null }));
vi.mock('@/components/localsend/LocalSendManager', () => ({ default: () => null }));
vi.mock('@/components/settings/SettingsDialog', () => ({ default: () => null }));
vi.mock('@/components/metadata', () => ({ BookDetailModal: () => null }));
vi.mock('@/app/library/components/ShareBookDialog', () => ({ default: () => null }));

import ReaderContent from '@/app/reader/components/ReaderContent';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';

const book = {
  hash: 'h1',
  format: 'EPUB',
  title: 'Book',
  author: 'Author',
  coverImageUrl: 'cover.png',
  createdAt: 1,
  updatedAt: 1,
} as Book;

const bookData = () => ({
  id: 'h1',
  book,
  file: null,
  config: {} as BookConfig,
  bookDoc: {} as BookDoc,
  isFixedLayout: false,
});
type ViewState = NonNullable<
  ReturnType<ReturnType<typeof useReaderStore.getState>['getViewState']>
>;
const viewState = (patch: Partial<ViewState> = {}) =>
  ({ key: 'h1-k1', isPrimary: true, inited: false, viewSettings: null, ...patch }) as ViewState;

// A view in the store for `key`, as FoliateViewer sets it before the first page.
const setView = (key: string, props: Partial<FoliateView> = {}) => {
  const view = Object.assign(new EventTarget(), props) as FoliateView;
  act(() => {
    useReaderStore.setState((state) => ({
      viewStates: { ...state.viewStates, [key]: viewState({ key, view }) },
    }));
  });
  return view;
};

const cover = () => document.querySelector('img[src="cover.png"]');
const spinner = () => document.querySelector('[role="status"]');

describe('ReaderContent opening cover (#8902)', () => {
  beforeEach(() => {
    useSettingsStore.setState({ settings: {} as SystemSettings });
    useLibraryStore.getState().setLibrary([book]);
    useReaderStore.setState({
      bookKeys: [],
      viewStates: { 'h1-k1': viewState() },
      initViewState: vi.fn(async () => {}),
    });
  });

  afterEach(() => {
    cleanup();
  });

  test('shows the cover while a book not in memory opens, until its first page shows', async () => {
    useBookDataStore.setState({ booksData: {} });
    render(<ReaderContent ids='h1' settings={{} as SystemSettings} />);
    await waitFor(() => expect(cover()).not.toBeNull());

    // The document is parsed and the reader mounts under the cover, which
    // stays while the first page renders.
    act(() => {
      useBookDataStore.setState({ booksData: { h1: bookData() } });
      useReaderStore.setState({
        viewStates: { 'h1-k1': viewState({ viewSettings: {} as ViewSettings }) },
      });
    });
    expect(cover()).not.toBeNull();

    // The view this open made is created, then goes to its first page.
    const key = useReaderStore.getState().bookKeys[0]!;
    const view = setView(key);
    expect(cover()).not.toBeNull();
    act(() => view.dispatchEvent(new CustomEvent('relocate')));
    expect(cover()).toBeNull();

    // A viewer rebuilt later loads under the spinner.
    setView(key);
    expect(cover()).toBeNull();
  });

  test('hides the cover for a view already on its first page', async () => {
    useBookDataStore.setState({ booksData: {} });
    render(<ReaderContent ids='h1' settings={{} as SystemSettings} />);
    await waitFor(() => expect(cover()).not.toBeNull());

    setView(useReaderStore.getState().bookKeys[0]!, { lastLocation: { cfi: 'cfi' } });
    expect(cover()).toBeNull();
  });

  // The spinner waits 200 ms; a book parsed before then is too quick for a cover.
  test('never shows the cover for a book that opens within the spinner delay', async () => {
    useBookDataStore.setState({ booksData: {} });
    render(<ReaderContent ids='h1' settings={{} as SystemSettings} />);
    // In the app the reader's first key is the one this open made; here the
    // mocked reader keys differ from it, so both get their settings.
    const key = useReaderStore.getState().bookKeys[0]!;
    const loaded = viewState({ viewSettings: {} as ViewSettings });
    act(() => {
      useBookDataStore.setState({ booksData: { h1: bookData() } });
      useReaderStore.setState({ viewStates: { 'h1-k1': loaded, [key]: { ...loaded, key } } });
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(cover()).toBeNull();
  });

  // Open With can switch books before the first one's page shows.
  test('hides the cover when another book replaces the one opening', async () => {
    useBookDataStore.setState({ booksData: {} });
    render(<ReaderContent ids='h1' settings={{} as SystemSettings} />);
    await waitFor(() => expect(cover()).not.toBeNull());

    act(() => useReaderStore.setState({ bookKeys: ['h2-k2'] }));
    expect(cover()).toBeNull();
  });

  // A first page that never shows must not trap the reader under the cover.
  test('hides the cover when it is tapped', async () => {
    useBookDataStore.setState({ booksData: {} });
    render(<ReaderContent ids='h1' settings={{} as SystemSettings} />);
    await waitFor(() => expect(cover()).not.toBeNull());

    act(() => (cover() as HTMLElement).click());
    expect(cover()).toBeNull();
    expect(spinner()).not.toBeNull();
  });

  test('keeps the spinner when the book is still in memory', async () => {
    useBookDataStore.setState({ booksData: { h1: bookData() } });
    render(<ReaderContent ids='h1' settings={{} as SystemSettings} />);
    await waitFor(() => expect(spinner()).not.toBeNull());
    expect(cover()).toBeNull();
  });

  // A full-screen image leaves ghosting on an e-ink screen.
  test('keeps the spinner in e-ink mode', async () => {
    useBookDataStore.setState({ booksData: {} });
    useSettingsStore.setState({
      settings: { globalViewSettings: { isEink: true } } as SystemSettings,
    });
    render(<ReaderContent ids='h1' settings={{} as SystemSettings} />);
    await waitFor(() => expect(spinner()).not.toBeNull());
    expect(cover()).toBeNull();
  });

  test('keeps the spinner when covers are hidden', async () => {
    useBookDataStore.setState({ booksData: {} });
    useSettingsStore.setState({ settings: { libraryHideCovers: true } as SystemSettings });
    render(<ReaderContent ids='h1' settings={{} as SystemSettings} />);
    await waitFor(() => expect(spinner()).not.toBeNull());
    expect(cover()).toBeNull();
  });
});
