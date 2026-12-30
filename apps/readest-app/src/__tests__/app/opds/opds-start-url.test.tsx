// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

// A result of a search across catalogs opens a saved catalog at the result's
// own feed (#9251). Home still goes to the start of the catalog.
const HOME = 'https://books.example/opds';
const RESULT = 'https://books.example/opds/series/1';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams({ url: RESULT, id: 'cat-1' }),
}));
const appService = { hasRoundedWindow: false };
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService, envConfig: { getAppService: async () => appService } }),
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/hooks/useTheme', () => ({ useTheme: () => {} }));
vi.mock('@/hooks/useTransferQueue', () => ({
  useTransferQueue: () => {},
  useTransferManager: () => {},
}));
vi.mock('@/hooks/useKeyDownActions', () => ({ useKeyDownActions: () => {} }));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ safeAreaInsets: null, isRoundedWindow: false, isIPhoneDuo: false }),
}));
const covers = vi.hoisted(() => ({ getURL: async (url: string) => url }));
vi.mock('@/app/opds/components/FeedView', () => ({
  FeedView: (props: { onGenerateCachedImageUrl: (url: string) => Promise<string> }) => {
    covers.getURL = props.onGenerateCachedImageUrl;
    return <div>feed loaded</div>;
  },
}));
vi.mock('@/app/opds/components/Navigation', () => ({
  Navigation: ({ onGoStart }: { onGoStart: () => void }) => (
    <button onClick={onGoStart}>Home</button>
  ),
}));
vi.mock('@/app/opds/utils/opdsReq', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/opds/utils/opdsReq')>()),
  fetchWithAuth: vi.fn(async (url: string) => {
    const res = new Response(
      '<feed xmlns="http://www.w3.org/2005/Atom"><title>Feed</title><id>urn:feed</id></feed>',
    );
    Object.defineProperty(res, 'url', { value: url });
    return res;
  }),
}));

const { default: BrowserPage } = await import('@/app/opds/page');
const { fetchWithAuth } = await import('@/app/opds/utils/opdsReq');
const { useLibraryStore } = await import('@/store/libraryStore');
const { useSettingsStore } = await import('@/store/settingsStore');

beforeEach(() => useLibraryStore.getState().setLibrary([]));
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

it('goes Home to the start of the saved catalog from a search result (#9251)', async () => {
  const { settings, setSettings } = useSettingsStore.getState();
  setSettings({ ...settings, opdsCatalogs: [{ id: 'cat-1', name: 'Books', url: HOME }] });
  render(<BrowserPage />);
  await screen.findByText('feed loaded');

  fireEvent.click(screen.getByRole('button', { name: 'Home' }));
  await waitFor(() => expect(fetchWithAuth).toHaveBeenCalledTimes(2));
  expect(vi.mocked(fetchWithAuth).mock.calls.map(([url]) => url)).toEqual([RESULT, HOME]);
});

it('loads a Standard Ebooks cover through the proxy on the web, as the site refuses embedded ones', async () => {
  vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'web');
  render(<BrowserPage />);
  await screen.findByText('feed loaded');
  const cover = 'https://standardebooks.org/ebooks/a/b/downloads/cover-thumbnail.jpg';
  const url = new URL(await covers.getURL(cover), 'https://web.readest.com');
  expect(url.pathname).toMatch(/\/opds\/proxy$/);
  expect(url.searchParams.get('url')).toBe(cover);
});
