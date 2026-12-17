// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import type { Book } from '@/types/book';

/**
 * #8711: eBooks.com's bookshelf feed answers an anonymous request with 401 and
 * an OPDS Authentication Document offering a browser sign-in. The page shows
 * that sign-in instead of failing, keeps the token on the saved catalog, and
 * loads the feed again with it. The page runs for real; the feed fetch and the
 * browser session are faked.
 */

const FEED_URL = 'https://gateway.ebooks.com/library/v1/library';
const AUTH_DOC = JSON.stringify({
  id: 'https://library.ebooks.com',
  title: 'My Library',
  description: 'Sign in to see your eBooks.com books',
  authentication: [
    {
      type: 'http://opds-spec.org/auth/oauth/implicit',
      links: [{ rel: 'authenticate', href: 'https://auth.ebooks.com/connect/authorize' }],
    },
  ],
});
const FEED =
  '<feed xmlns="http://www.w3.org/2005/Atom"><title>My Library</title><id>urn:shelf</id></feed>';

const h = vi.hoisted(() => ({
  signIn: vi.fn(),
  back: vi.fn(),
  requests: [] as Record<string, string>[],
  usernames: [] as (string | undefined)[],
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: h.back }),
  useSearchParams: () => new URLSearchParams({ url: FEED_URL, id: 'cat-1' }),
}));

const appService = {
  hasRoundedWindow: false,
  saveSettings: vi.fn(async () => {}),
  saveLibraryBooks: vi.fn(async () => {}),
};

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
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => true,
  isWebAppPlatform: () => false,
}));

vi.mock('@/app/opds/components/FeedView', () => ({ FeedView: () => <div>feed loaded</div> }));
vi.mock('@/app/opds/components/PublicationView', () => ({ PublicationView: () => null }));
vi.mock('@/app/opds/components/SearchView', () => ({ SearchView: () => null }));
vi.mock('@/app/opds/components/Navigation', () => ({ Navigation: () => null }));

vi.mock('@/app/opds/utils/opdsReq', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/opds/utils/opdsReq')>()),
  fetchWithAuth: vi.fn(
    async (
      _url: string,
      username?: string,
      _password?: string,
      _useProxy?: boolean,
      _options?: RequestInit,
      customHeaders: Record<string, string> = {},
    ) => {
      h.requests.push(customHeaders);
      h.usernames.push(username);
      const res =
        customHeaders['Authorization'] === 'Bearer AT'
          ? new Response(FEED, { status: 200 })
          : new Response(AUTH_DOC, {
              status: 401,
              headers: { 'Content-Type': 'application/opds-authentication+json' },
            });
      Object.defineProperty(res, 'url', { value: FEED_URL });
      return res;
    },
  ),
}));
vi.mock('@/app/opds/utils/opdsAuthSession', () => ({ signInToOPDSCatalog: h.signIn }));

const { default: BrowserPage } = await import('@/app/opds/page');
const { useLibraryStore } = await import('@/store/libraryStore');
const { useSettingsStore } = await import('@/store/settingsStore');
const { useCustomOPDSStore } = await import('@/store/customOPDSStore');
const { eventDispatcher } = await import('@/utils/event');

beforeEach(() => {
  h.signIn.mockReset();
  h.back.mockReset();
  h.requests = [];
  h.usernames = [];
  useCustomOPDSStore.setState({ catalogs: [] });
  useLibraryStore.getState().setLibrary([] as Book[]);
  const { settings, setSettings } = useSettingsStore.getState();
  setSettings({
    ...settings,
    opdsCatalogs: [{ id: 'cat-1', name: 'eBooks.com', url: FEED_URL }],
  });
});

afterEach(() => {
  cleanup();
});

describe('OPDS sign-in (#8711)', () => {
  it('signs in from the 401 and loads the feed with the token', async () => {
    h.signIn.mockResolvedValue('AT');
    render(<BrowserPage />);

    expect(await screen.findByText('Sign in to see your eBooks.com books')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

    expect(await screen.findByText('feed loaded')).toBeTruthy();
    expect(h.signIn.mock.calls[0]![0]).toMatchObject({ id: 'https://library.ebooks.com' });
    expect(h.requests.at(-1)).toMatchObject({ Authorization: 'Bearer AT' });
    expect(useSettingsStore.getState().settings.opdsCatalogs![0]!.accessToken).toBe('AT');
    // The 401 opened the sign-in instead of failing back to the library.
    expect(h.back).not.toHaveBeenCalled();
  });

  it('stays on the sign-in when it fails, and says so', async () => {
    h.signIn.mockRejectedValue(new Error('access_denied'));
    const toast = vi.spyOn(eventDispatcher, 'dispatch');
    render(<BrowserPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Sign In' }));

    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith('toast', expect.objectContaining({ type: 'error' })),
    );
    expect(screen.getByRole('button', { name: 'Sign In' })).toBeTruthy();
    expect(useSettingsStore.getState().settings.opdsCatalogs![0]!.accessToken).toBeUndefined();
    toast.mockRestore();
  });

  // Saved Basic credentials would replace the token, and the feed would ask
  // for the sign-in again.
  it('sends the token instead of the saved password', async () => {
    const { settings, setSettings } = useSettingsStore.getState();
    setSettings({
      ...settings,
      opdsCatalogs: [
        { id: 'cat-1', name: 'eBooks.com', url: FEED_URL, username: 'reader', password: 'pw' },
      ],
    });
    h.signIn.mockResolvedValue('AT');
    render(<BrowserPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Sign In' }));

    expect(await screen.findByText('feed loaded')).toBeTruthy();
    expect(h.usernames[0]).toBe('reader');
    expect(h.usernames.at(-1)).toBe('');
  });

  it('drops a sign-in that ends after the page is left', async () => {
    let finish!: (token: string) => void;
    h.signIn.mockReturnValue(new Promise<string>((resolve) => (finish = resolve)));
    const { unmount } = render(<BrowserPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Sign In' }));
    const requests = h.requests.length;
    unmount();
    finish('AT');
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(h.requests).toHaveLength(requests);
    // And the browser session behind it stops waiting.
    expect((h.signIn.mock.calls[0]![1] as AbortSignal).aborted).toBe(true);
  });

  // A sync gives a catalog added on this device its synced id.
  it('saves the token on a catalog a sync re-keyed during the sign-in', async () => {
    let finish!: (token: string) => void;
    h.signIn.mockReturnValue(new Promise<string>((resolve) => (finish = resolve)));
    render(<BrowserPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Sign In' }));
    const store = useCustomOPDSStore.getState();
    await store.loadCustomOPDSCatalogs({ getAppService: async () => appService } as never);
    const { contentId } = useCustomOPDSStore.getState().catalogs[0]!;
    store.applyRemoteCatalog({ id: contentId!, contentId, name: 'eBooks.com', url: FEED_URL });
    finish('AT');

    expect(await screen.findByText('feed loaded')).toBeTruthy();
    await vi.waitFor(() =>
      expect(useCustomOPDSStore.getState().catalogs[0]).toMatchObject({
        id: contentId,
        accessToken: 'AT',
      }),
    );
  });
});
