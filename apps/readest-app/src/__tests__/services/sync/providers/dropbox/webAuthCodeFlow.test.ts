// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  beginWebDropboxRedirect,
  consumeWebDropboxRedirect,
  dropboxWebRedirectUri,
  hasValidWebDropboxToken,
  webDropboxTokenPersistence,
} from '@/services/sync/providers/dropbox/webAuthCodeFlow';

beforeEach(() => {
  window.sessionStorage.clear();
  Object.defineProperty(window, 'location', {
    value: { origin: 'http://localhost:3000', assign: vi.fn() },
    writable: true,
  });
});

afterEach(() => {
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

const redirectUrl = async () => {
  void beginWebDropboxRedirect({ clientId: 'KEY', returnPath: '/library?x=1' });
  await vi.waitFor(() => expect(window.location.assign).toHaveBeenCalled());
  const assign = window.location.assign as unknown as ReturnType<typeof vi.fn>;
  return new URL(assign.mock.calls[0]![0] as string);
};

describe('Dropbox web auth-code flow', () => {
  test('redirects to Dropbox for an offline PKCE code that returns to /dropbox-callback', async () => {
    const url = await redirectUrl();
    expect(url.origin + url.pathname).toBe('https://www.dropbox.com/oauth2/authorize');
    expect(url.searchParams.get('client_id')).toBe('KEY');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('token_access_type')).toBe('offline');
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:3000/dropbox-callback');
    expect(dropboxWebRedirectUri()).toBe('http://localhost:3000/dropbox-callback');
  });

  test('the callback reads back the state, verifier and return path once', async () => {
    const url = await redirectUrl();
    const first = consumeWebDropboxRedirect();
    expect(first.state).toBe(url.searchParams.get('state'));
    expect(first.verifier).toBeTruthy();
    expect(first.returnPath).toBe('/library?x=1');
    expect(consumeWebDropboxRedirect()).toEqual({ state: null, verifier: null, returnPath: '/' });
  });

  test('a return path that leaves the site falls back to /', () => {
    for (const path of ['//evil.example/x', 'https://evil.example/']) {
      window.sessionStorage.setItem('dropbox_web_oauth_return', path);
      expect(consumeWebDropboxRedirect().returnPath).toBe('/');
    }
  });

  test('tokens persist in sessionStorage; a refresh token outlives the access token', async () => {
    const now = Date.now();
    const tokens = { accessToken: 'A', refreshToken: 'R', expiresAt: now + 1000 };
    await webDropboxTokenPersistence.save(tokens);
    expect(await webDropboxTokenPersistence.load()).toEqual(tokens);
    expect(hasValidWebDropboxToken(now + 2000)).toBe(true);

    await webDropboxTokenPersistence.save({ accessToken: 'A', expiresAt: now + 1000 });
    expect(hasValidWebDropboxToken(now)).toBe(true);
    expect(hasValidWebDropboxToken(now + 2000)).toBe(false);

    await webDropboxTokenPersistence.clear();
    expect(await webDropboxTokenPersistence.load()).toBeNull();
    expect(hasValidWebDropboxToken(now)).toBe(false);
  });
});
