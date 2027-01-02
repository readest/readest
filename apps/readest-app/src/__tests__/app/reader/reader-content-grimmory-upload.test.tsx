// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from 'vitest';
import { useEffect } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';

import type { Book, ViewSettings } from '@/types/book';
import type { SystemSettings } from '@/types/settings';

const h = vi.hoisted(() => {
  const appService = {
    hasWindow: false,
    isDesktopApp: false,
    saveSettings: vi.fn(async () => {}),
  };
  const opened: { bookKey: string; onClose: () => void }[] = [];
  return { appService, envConfig: { getAppService: async () => appService }, opened };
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
// It loads the libraries once, as it opens.
vi.mock('@/app/reader/components/grimmory/GrimmoryUploadDialog', () => ({
  default: (props: { bookKey: string; onClose: () => void }) => {
    useEffect(() => void h.opened.push(props), []);
    return <p>{props.bookKey}</p>;
  },
}));

import ReaderContent from '@/app/reader/components/ReaderContent';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';

afterEach(cleanup);

test('uploads each of two open books, also when the first one is still loading the libraries', async () => {
  const book = { hash: 'h1', format: 'EPUB', title: 'Book', author: 'Author' } as Book;
  useSettingsStore.setState({ settings: {} as SystemSettings });
  useLibraryStore.getState().setLibrary([book]);
  const view = { key: 'h1-k1', isPrimary: true, inited: true, viewSettings: {} as ViewSettings };
  useReaderStore.setState({
    bookKeys: ['h1-k1'],
    viewStates: { 'h1-k1': view },
    initViewState: vi.fn(async () => {}),
  } as never);
  useBookDataStore.setState({
    booksData: { h1: { id: 'h1', book, file: null, config: {}, bookDoc: {} } },
  } as never);
  render(<ReaderContent settings={{} as SystemSettings} />);

  const upload = (bookKey: string) =>
    act(async () => void (await eventDispatcher.dispatch('grimmory-upload-book', { bookKey })));
  await upload('h1-k1');
  await upload('h2-k2');
  expect(h.opened.map(({ bookKey }) => bookKey)).toEqual(['h1-k1', 'h2-k2']);

  // The first one is done: the second one's choice of library stays open.
  act(() => h.opened[0]!.onClose());
  expect(screen.queryByText('h2-k2')).not.toBeNull();
  act(() => h.opened[1]!.onClose());
  expect(screen.queryByText('h2-k2')).toBeNull();
});
