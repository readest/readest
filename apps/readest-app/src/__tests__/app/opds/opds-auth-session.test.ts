// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OPDSAuthDocument } from '@/app/opds/utils/opdsAuth';

const h = vi.hoisted(() => ({
  os: 'linux',
  openDesktopAuthSession: vi.fn(),
  authWithCustomTab: vi.fn(),
  authWithSafari: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-os', () => ({ type: () => h.os }));
vi.mock('@/app/auth/utils/nativeAuth', () => ({
  authWithCustomTab: h.authWithCustomTab,
  authWithSafari: h.authWithSafari,
}));
vi.mock('@/services/sync/providers/oauth/oauthDesktop', () => ({
  openDesktopAuthSession: h.openDesktopAuthSession,
}));

const { signInToOPDSCatalog } = await import('@/app/opds/utils/opdsAuthSession');

const DOC: OPDSAuthDocument = {
  id: 'https://library.ebooks.com',
  title: 'My Library',
  authenticate: 'https://auth.ebooks.com/connect/authorize?scope=library%20download',
};

const SIGNAL = new AbortController().signal;

/** The provider's answer to an authorize URL: the token on the shared callback. */
const callbackFor = (authUrl: string, token = 'AT') =>
  `opds://authorize/#access_token=${token}&token_type=Bearer&state=${new URL(authUrl).searchParams.get('state')}`;

beforeEach(() => {
  h.openDesktopAuthSession.mockReset();
  h.authWithCustomTab.mockReset();
  h.authWithSafari.mockReset();
});

describe('signInToOPDSCatalog', () => {
  it('signs in through the browser on desktop, waiting for the opds callback', async () => {
    h.os = 'windows';
    h.openDesktopAuthSession.mockImplementation(async (url: string) => callbackFor(url));

    const { signal } = new AbortController();
    expect(await signInToOPDSCatalog(DOC, signal)).toBe('AT');
    const [authUrl, redirectUri, , abort] = h.openDesktopAuthSession.mock.calls[0]!;
    expect(new URL(authUrl).searchParams.get('redirect_uri')).toBe('opds://authorize/');
    expect(redirectUri).toBe('opds://authorize/');
    // Leaving the sign-in ends the wait for its browser.
    expect(abort).toBe(signal);
  });

  it('signs in through a Custom Tab on Android', async () => {
    h.os = 'android';
    h.authWithCustomTab.mockImplementation(async ({ authUrl }: { authUrl: string }) => ({
      redirectUrl: callbackFor(authUrl),
    }));

    expect(await signInToOPDSCatalog(DOC, SIGNAL)).toBe('AT');
    expect(h.authWithCustomTab.mock.calls[0]![0].callbackUrl).toBe('opds://authorize/');
  });

  it('signs in through a web authentication session on iOS', async () => {
    h.os = 'ios';
    h.authWithSafari.mockImplementation(async ({ authUrl }: { authUrl: string }) => ({
      redirectUrl: callbackFor(authUrl),
    }));

    expect(await signInToOPDSCatalog(DOC, SIGNAL)).toBe('AT');
    expect(h.authWithSafari.mock.calls[0]![0].callbackScheme).toBe('opds');
  });

  it('asks with a new state each time and rejects an answer to an older one', async () => {
    h.os = 'linux';
    let firstUrl = '';
    h.openDesktopAuthSession.mockImplementationOnce(async (url: string) => {
      firstUrl = url;
      return callbackFor(url);
    });
    await signInToOPDSCatalog(DOC, SIGNAL);

    h.openDesktopAuthSession.mockImplementationOnce(async () => callbackFor(firstUrl));
    await expect(signInToOPDSCatalog(DOC, SIGNAL)).rejects.toThrow(/another sign-in/);
  });
});
