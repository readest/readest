// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  os: 'linux',
  isTauri: true,
  open: vi.fn(),
  customTab: vi.fn(),
  safari: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-os', () => ({ type: () => h.os }));
vi.mock('@/services/environment', () => ({ isTauriAppPlatform: () => h.isTauri }));
vi.mock('@/app/auth/utils/nativeAuth', () => ({
  authWithCustomTab: h.customTab,
  authWithSafari: h.safari,
}));
vi.mock('@/services/sync/providers/oauth/oauthDesktop', () => ({
  openDesktopAuthSession: h.open,
}));

import {
  beginAniListWebSignIn,
  canSignInToAniList,
  completeAniListWebSignIn,
  signInToAniList,
} from '@/services/anilist/anilistOAuth';

/** What AniList redirects to once the reader approves the sign-in at `authUrl`. */
const approve = (authUrl: string, redirectUri: string, extra = '') => {
  const state = new URL(authUrl).searchParams.get('state');
  return `${redirectUri}#access_token=the-token&token_type=Bearer&expires_in=31536000&state=${state}${extra}`;
};

beforeEach(() => {
  h.os = 'linux';
  h.isTauri = true;
  vi.stubEnv('NEXT_PUBLIC_ANILIST_WEB_CLIENT_ID', '');
});
afterEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe('in the apps', () => {
  it.each([
    ['linux', h.open, (url: string) => approve(url, 'readest://anilist-auth')],
    [
      'android',
      h.customTab,
      ({ authUrl, callbackUrl }: { authUrl: string; callbackUrl: string }) => ({
        redirectUrl: approve(authUrl, callbackUrl),
      }),
    ],
    [
      'ios',
      h.safari,
      ({ authUrl, callbackScheme }: { authUrl: string; callbackScheme: string }) => ({
        redirectUrl: approve(authUrl, `${callbackScheme}://anilist-auth`),
      }),
    ],
  ])('signs in on %s and reads the token from the redirect', async (os, runner, answer) => {
    h.os = os;
    runner.mockImplementation(async (request) => answer(request));
    expect(await signInToAniList()).toBe('the-token');
  });

  it('asks AniList for a token as the app registered for them', async () => {
    h.open.mockImplementation(async (url: string) => approve(url, 'readest://anilist-auth'));
    await signInToAniList();
    const url = new URL(h.open.mock.calls[0]![0]);
    expect(url.origin + url.pathname).toBe('https://anilist.co/api/v2/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: '61367',
      response_type: 'token',
      state: expect.stringMatching(/.{20}/),
    });
  });

  it.each([
    ['#access_token=stolen&state=another', 'didn’t finish'],
    ['#access_token=stolen', 'didn’t finish'],
    ['?error=access_denied', 'access_denied'],
    ['#error=access_denied', 'access_denied'],
  ])('takes no token from a redirect with %s', async (tail, message) => {
    h.open.mockResolvedValue(`readest://anilist-auth${tail}`);
    await expect(signInToAniList()).rejects.toThrow(message);
  });
});

describe('on the web', () => {
  const callback = 'https://books.example/anilist-callback';

  it('comes back to the page it left from, and only once', () => {
    vi.stubEnv('NEXT_PUBLIC_ANILIST_WEB_CLIENT_ID', '777');
    const authUrl = beginAniListWebSignIn('/reader?ids=1');
    expect(new URL(authUrl).searchParams.get('client_id')).toBe('777');
    const redirect = approve(authUrl, callback);
    expect(completeAniListWebSignIn(redirect)).toEqual({
      accessToken: 'the-token',
      returnPath: '/reader?ids=1',
    });
    expect(() => completeAniListWebSignIn(redirect)).toThrow('didn’t finish');
  });

  it('is offered where AniList can lead back to: the apps, web.readest.com or a client of one’s own', () => {
    expect(canSignInToAniList()).toBe(true);
    h.isTauri = false;
    vi.stubGlobal('location', { origin: 'https://books.example' });
    expect(canSignInToAniList()).toBe(false);
    vi.stubGlobal('location', { origin: 'https://web.readest.com' });
    expect(canSignInToAniList()).toBe(true);
    expect(new URL(beginAniListWebSignIn('/')).searchParams.get('client_id')).toBe('61414');
    vi.stubGlobal('location', { origin: 'https://books.example' });
    vi.stubEnv('NEXT_PUBLIC_ANILIST_WEB_CLIENT_ID', '777');
    expect(canSignInToAniList()).toBe(true);
    vi.unstubAllGlobals();
  });
});
