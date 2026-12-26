// @vitest-environment node
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));
vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: vi.fn(),
  isWebAppPlatform: vi.fn(),
}));
vi.mock('@/utils/bridge', () => ({
  isSyncKeychainAvailable: vi.fn(),
  getSecureItem: vi.fn(),
  setSecureItem: vi.fn(),
  clearSecureItem: vi.fn(),
}));

import { isTauriAppPlatform, isWebAppPlatform } from '@/services/environment';
import { isSyncKeychainAvailable } from '@/utils/bridge';
import {
  buildDropboxOAuthConfig,
  getDropboxAppKey,
  isDropboxOAuthRedirectUrl,
} from '@/services/sync/providers/dropbox/dropboxOAuthConfig';
import { resolveDropboxAccountLabel } from '@/services/sync/providers/dropbox/dropboxAuth';
import { buildDropboxProvider } from '@/services/sync/providers/dropbox/buildDropboxProvider';
import type { FetchFn } from '@/services/sync/providers/oauth/tokenEndpoint';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('dropboxOAuthConfig', () => {
  test('asks for an offline (refreshable) token over the readest-dropbox redirect', () => {
    const cfg = buildDropboxOAuthConfig('KEY');
    expect(cfg).toEqual({
      clientId: 'KEY',
      scope: 'account_info.read files.metadata.read files.content.read files.content.write',
      authEndpoint: 'https://www.dropbox.com/oauth2/authorize',
      tokenEndpoint: 'https://api.dropboxapi.com/oauth2/token',
      redirectUri: 'readest-dropbox://auth',
      redirectScheme: 'readest-dropbox',
      authParams: { token_access_type: 'offline' },
    });
  });

  test('isDropboxOAuthRedirectUrl flags only the Dropbox redirect scheme', () => {
    expect(isDropboxOAuthRedirectUrl('readest-dropbox://auth?code=x&state=y')).toBe(true);
    expect(isDropboxOAuthRedirectUrl('READEST-DROPBOX://auth?code=x')).toBe(true);
    expect(isDropboxOAuthRedirectUrl('readest-onedrive://auth?code=x')).toBe(false);
    expect(isDropboxOAuthRedirectUrl('readest://auth-callback')).toBe(false);
  });

  test('the env override wins over the baked app key', () => {
    vi.stubEnv('NEXT_PUBLIC_DROPBOX_APP_KEY', 'env-key');
    expect(getDropboxAppKey()).toBe('env-key');
  });
});

describe('resolveDropboxAccountLabel', () => {
  test('POSTs get_current_account with no body and prefers the email', async () => {
    const fetchFn = vi.fn(
      async () =>
        new Response(JSON.stringify({ email: 'a@b.com', name: { display_name: 'A B' } }), {
          status: 200,
        }),
    );
    expect(await resolveDropboxAccountLabel('T', fetchFn as unknown as FetchFn)).toBe('a@b.com');
    const [url, init] = fetchFn.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe('https://api.dropboxapi.com/2/users/get_current_account');
    expect(init.method).toBe('POST');
    expect(init.body).toBeUndefined();
    expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer T');
  });

  test('falls back to the display name, and to null on an error', async () => {
    const named = (async () =>
      new Response(JSON.stringify({ name: { display_name: 'A B' } }), {
        status: 200,
      })) as unknown as FetchFn;
    expect(await resolveDropboxAccountLabel('T', named)).toBe('A B');
    const denied = (async () => new Response('', { status: 401 })) as unknown as FetchFn;
    expect(await resolveDropboxAccountLabel('T', denied)).toBeNull();
  });

  test('reads an error reply to the end, so the native response is released', async () => {
    // Native connect passes raw tauriFetch, which frees a response only at body EOF.
    const reply = new Response('{"error_summary": "internal"}', { status: 500 });
    const failing = (async () => reply) as unknown as FetchFn;
    expect(await resolveDropboxAccountLabel('T', failing)).toBeNull();
    expect(reply.bodyUsed).toBe(true);
  });
});

describe('buildDropboxProvider', () => {
  test('web: builds without touching the keychain', async () => {
    vi.stubEnv('NEXT_PUBLIC_DROPBOX_APP_KEY', 'KEY');
    vi.mocked(isWebAppPlatform).mockReturnValue(true);
    expect((await buildDropboxProvider())?.rootPath).toBe('/');
    expect(isSyncKeychainAvailable).not.toHaveBeenCalled();
  });

  test('native: needs the keychain for the refresh token', async () => {
    vi.stubEnv('NEXT_PUBLIC_DROPBOX_APP_KEY', 'KEY');
    vi.mocked(isWebAppPlatform).mockReturnValue(false);
    vi.mocked(isTauriAppPlatform).mockReturnValue(true);
    vi.mocked(isSyncKeychainAvailable).mockResolvedValue({ available: false });
    expect(await buildDropboxProvider()).toBeNull();
    vi.mocked(isSyncKeychainAvailable).mockResolvedValue({ available: true });
    expect(await buildDropboxProvider()).not.toBeNull();
  });
});
