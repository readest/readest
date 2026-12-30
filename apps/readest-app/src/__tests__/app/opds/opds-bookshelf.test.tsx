// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { SystemSettings } from '@/types/settings';
import { DEFAULT_SYSTEM_SETTINGS } from '@/services/constants';
import { eventDispatcher } from '@/utils/event';

const LIST = 'https://books.example/opds/new';
const mocks = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  router: { push: vi.fn(), replace: vi.fn(), back: vi.fn() },
  cancel: () => {},
  body: '',
  json: null as object | null,
}));
vi.mock('next/navigation', () => ({
  useRouter: () => mocks.router,
  useSearchParams: () => new URLSearchParams(mocks.params),
}));
const appService = {
  hasRoundedWindow: false,
  exists: async () => false,
  createDir: async () => {},
  writeFile: async () => {},
  saveSettings: async () => {},
};
const envConfig = { getAppService: async () => appService };
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService, envConfig }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/hooks/useTheme', () => ({ useTheme: () => {} }));
vi.mock('@/hooks/useTransferQueue', () => ({
  useTransferQueue: () => {},
  useTransferManager: () => {},
}));
vi.mock('@/hooks/useKeyDownActions', () => ({
  useKeyDownActions: ({ onCancel }: { onCancel: () => void }) => {
    mocks.cancel = onCancel;
  },
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ safeAreaInsets: null, isRoundedWindow: false, isIPhoneDuo: false }),
}));
vi.mock('@/app/opds/components/FeedView', () => ({
  FeedView: ({ onAddToBookshelf }: { onAddToBookshelf: () => void }) => (
    <button onClick={onAddToBookshelf}>Add</button>
  ),
}));
vi.mock('@/app/opds/components/PublicationView', () => ({
  PublicationView: ({ publication }: { publication: { metadata: { title: string } } }) => (
    <div>details of {publication.metadata.title}</div>
  ),
}));
vi.mock('@/app/opds/components/Navigation', () => ({ Navigation: () => null }));
vi.mock('@/app/opds/utils/opdsReq', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/opds/utils/opdsReq')>()),
  fetchWithAuth: vi.fn(async (url: string) => {
    const res = new Response(
      mocks.json
        ? JSON.stringify(mocks.json)
        : `<feed xmlns="http://www.w3.org/2005/Atom"><title>New arrivals</title><id>urn:feed</id>${mocks.body}</feed>`,
    );
    Object.defineProperty(res, 'url', { value: url });
    return res;
  }),
}));

const { default: BrowserPage } = await import('@/app/opds/page');
const { useLibraryStore } = await import('@/store/libraryStore');
const { useSettingsStore } = await import('@/store/settingsStore');
const { useOPDSShelfStore } = await import('@/store/opdsShelfStore');
const { readBookshelves } = await import('@/services/bookshelves/state');

const book = (id: string) => `<entry><id>${id}</id><title>Book ${id}</title>
  <link rel="http://opds-spec.org/acquisition" href="/${id}.epub" type="application/epub+zip"/></entry>`;
const catalogShelves = () =>
  readBookshelves(useSettingsStore.getState().settings).filter((s) => s.opds);
const lastURL = () =>
  Object.fromEntries(new URL(mocks.router.replace.mock.lastCall![0], LIST).searchParams);

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  mocks.router.replace.mockClear();
  mocks.body = book('a') + book('b');
  mocks.json = null;
  mocks.params = { url: LIST, id: 'local' };
  window.history.replaceState(null, '', `/opds?${new URLSearchParams(mocks.params)}`);
  useLibraryStore.getState().setLibrary([]);
  useOPDSShelfStore.setState({ lists: {}, loaded: false });
  useSettingsStore.setState({
    settings: {
      ...DEFAULT_SYSTEM_SETTINGS,
      opdsCatalogs: [{ id: 'local', contentId: 'cat', name: 'Books', url: LIST }],
    } as SystemSettings,
  });
});
afterEach(cleanup);

it('puts the open list on the bookshelf once, and goes to its settings', async () => {
  render(<BrowserPage />);
  fireEvent.click(await screen.findByText('Add'));
  await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledOnce());
  const [shelf] = catalogShelves();
  expect(shelf).toMatchObject({
    name: 'Books: New arrivals',
    opds: { url: LIST, title: 'New arrivals', catalogId: 'cat', catalogName: 'Books' },
  });
  expect(useOPDSShelfStore.getState().lists[shelf!.id]!.entries.map((e) => e.id)).toEqual([
    'a',
    'b',
  ]);
  expect(lastURL()).toMatchObject({ editBookshelf: shelf!.id });

  fireEvent.click(screen.getByText('Add'));
  await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledTimes(2));
  expect(catalogShelves()).toHaveLength(1);
  expect(lastURL()).toMatchObject({ editBookshelf: shelf!.id });
});

it('closes the settings the catalog was opened from', async () => {
  mocks.params['from'] = 'settings-integrations';
  useSettingsStore.getState().setSettingsDialogOpen(true);
  render(<BrowserPage />);
  fireEvent.click(await screen.findByText('Add'));
  await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledOnce());
  expect(useSettingsStore.getState().isSettingsDialogOpen).toBe(false);
});

it('adds the start of the list from any of its pages', async () => {
  mocks.body += '<link rel="first" href="/opds/new?page=1" type="application/atom+xml"/>';
  render(<BrowserPage />);
  fireEvent.click(await screen.findByText('Add'));
  await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledOnce());
  expect(catalogShelves()[0]!.opds!.url).toBe(`${LIST}?page=1`);
});

it('adds a list that has no links of its own', async () => {
  const links = [
    { rel: 'http://opds-spec.org/acquisition', href: '/a.epub', type: 'application/epub+zip' },
  ];
  mocks.json = {
    metadata: { title: 'New arrivals' },
    publications: [{ metadata: { title: 'Book a', identifier: 'a' }, links }],
  };
  render(<BrowserPage />);
  fireEvent.click(await screen.findByText('Add'));
  await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledOnce());
  expect(catalogShelves()[0]!.opds!.url).toBe(LIST);
});

it('adds no shelf for a list without books', async () => {
  mocks.body = '';
  render(<BrowserPage />);
  const toast = vi.fn();
  eventDispatcher.on('toast', toast);
  fireEvent.click(await screen.findByText('Add'));
  await waitFor(() => expect(toast).toHaveBeenCalledOnce());
  eventDispatcher.off('toast', toast);
  expect(toast.mock.lastCall![0].detail.message).toBe('No books in this list');
  expect(catalogShelves()).toEqual([]);
  expect(mocks.router.replace).not.toHaveBeenCalled();
});

it('opens a book of a shelf at its details, wherever the list has it now, and goes back to the library', async () => {
  mocks.params = { url: LIST, id: 'local', from: 'bookshelf', entry: 'b' };
  sessionStorage.setItem('lastLibraryParams', 'sort=title');
  render(<BrowserPage />);
  await screen.findByText('details of Book b');
  act(() => mocks.cancel());
  expect(mocks.router.replace).toHaveBeenLastCalledWith('/library?sort=title', undefined);
});

it('stays on the list when it no longer has the book', async () => {
  mocks.params = { url: LIST, id: 'local', from: 'bookshelf', entry: 'gone' };
  render(<BrowserPage />);
  await screen.findByText('Add');
  expect(screen.queryByText(/details of/)).toBeNull();
});
