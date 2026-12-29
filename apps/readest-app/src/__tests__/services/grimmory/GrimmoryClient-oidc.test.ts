// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  fetch: vi.fn(),
  open: vi.fn(),
  keychain: new Map<string, string>(),
  deviceBound: [] as (boolean | undefined)[],
}));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: h.fetch }));
vi.mock('@tauri-apps/plugin-os', () => ({ type: () => 'linux' }));
vi.mock('@/services/environment', async (original) => ({
  ...(await original<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => true,
}));
vi.mock('@/services/sync/providers/oauth/oauthDesktop', () => ({
  openDesktopAuthSession: h.open,
}));
vi.mock('@/utils/bridge', () => ({
  getSecureItem: async ({ key }: { key: string }) => ({ value: h.keychain.get(key) }),
  setSecureItem: async (item: { key: string; value: string; deviceBound?: boolean }) => {
    h.keychain.set(item.key, item.value);
    h.deviceBound.push(item.deviceBound);
    return { success: true };
  },
  clearSecureItem: async ({ key }: { key: string }) => {
    h.keychain.delete(key);
    return { success: true };
  },
}));

import {
  GrimmoryClient,
  grimmoryAccountKey,
  type GrimmoryConnection,
} from '@/services/grimmory/GrimmoryClient';
import { loadGrimmorySession, saveGrimmorySession } from '@/services/grimmory/grimmoryOidc';
import { computeChallenge } from '@/services/sync/providers/oauth/pkce';
import { eventDispatcher } from '@/utils/event';

const PROVIDER = 'https://auth.example/application/o/grimmory';
const TWO_HOURS = 7200;

interface Call {
  method: string;
  url: string;
  path: string;
  headers: Record<string, string>;
  body?: Record<string, string>;
}
type Answer = { status?: number; body: unknown } | undefined;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Answers each request by its path; anything `answers` leaves out is a 404. */
const serve = (answers: (call: Call) => Answer) => {
  const calls: Call[] = [];
  h.fetch.mockImplementation(async (url: string, init: RequestInit) => {
    const call: Call = {
      method: init.method ?? 'GET',
      url,
      path: new URL(url).pathname,
      headers: init.headers as Record<string, string>,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    const answer = answers(call);
    return answer ? json(answer.status ?? 200, answer.body) : json(404, { message: 'Not found' });
  });
  return calls;
};

const tokens = (n: number) => ({
  accessToken: `access-${n}`,
  refreshToken: `refresh-${n}`,
  expires: TWO_HOURS,
});

/** Each test has a server of its own: access tokens are kept per account for the app's life. */
let host = 0;
let server = '';
const connection = (over: Partial<GrimmoryConnection> = {}): GrimmoryConnection => ({
  serverUrl: server,
  username: 'alice',
  password: '',
  ...over,
});

const account = () => grimmoryAccountKey(connection());
const session = (n: number, expiresIn = TWO_HOURS) => ({
  account: account(),
  accessToken: `access-${n}`,
  refreshToken: `refresh-${n}`,
  expiresAt: Date.now() + expiresIn * 1000,
});

const toast = vi.fn();
beforeEach(() => {
  server = `https://books${host++}.example`;
  h.keychain.clear();
  h.open.mockImplementation(
    async (authUrl: string) =>
      `readest://grimmory-auth?code=the-code&state=${new URL(authUrl).searchParams.get('state')}`,
  );
  eventDispatcher.on('toast', toast);
});
afterEach(() => {
  eventDispatcher.off('toast', toast);
  vi.clearAllMocks();
});

describe('signInWithOidc', () => {
  const signInServer =
    (settings: unknown) =>
    ({ path, url }: Call): Answer => {
      if (url === `${PROVIDER}/.well-known/openid-configuration`)
        return {
          body: { authorization_endpoint: 'https://auth.example/application/o/authorize/' },
        };
      if (path === '/api/v1/public-settings') return { body: settings };
      if (path === '/api/v1/auth/oidc/state') return { body: { state: 'server-state' } };
      if (path === '/api/v1/auth/oidc/callback') return { body: tokens(1) };
      if (path === '/api/v1/users/me') return { body: { username: 'alice' } };
      return undefined;
    };
  const enabled = {
    oidcEnabled: true,
    oidcProviderDetails: { clientId: 'grimmory', issuerUri: `${PROVIDER}/`, scopes: '' },
  };

  it('sends the reader to the provider and trades the code for a Grimmory session', async () => {
    const calls = serve(signInServer(enabled));

    expect(await new GrimmoryClient(connection({ username: '' })).signInWithOidc()).toBe('alice');

    const [authUrl, redirectUri] = h.open.mock.calls[0]!;
    expect(redirectUri).toBe('readest://grimmory-auth');
    const url = new URL(authUrl);
    expect(url.origin + url.pathname).toBe('https://auth.example/application/o/authorize/');
    const asked = Object.fromEntries(url.searchParams);
    expect(asked).toMatchObject({
      client_id: 'grimmory',
      redirect_uri: 'readest://grimmory-auth',
      response_type: 'code',
      scope: 'openid profile email groups offline_access',
      code_challenge_method: 'S256',
      state: 'server-state',
      nonce: expect.stringMatching(/.{20}/),
    });
    const { body } = calls.find((call) => call.path === '/api/v1/auth/oidc/callback')!;
    expect(body).toEqual({
      code: 'the-code',
      codeVerifier: expect.any(String),
      redirectUri: 'readest://grimmory-auth',
      nonce: asked['nonce'],
      state: 'server-state',
    });
    expect(await computeChallenge(body!['codeVerifier']!)).toBe(asked['code_challenge']);
    expect(await loadGrimmorySession(account())).toMatchObject({
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
    });
  });

  it('asks for the scopes the server is set to', async () => {
    serve(
      signInServer({
        ...enabled,
        oidcProviderDetails: { ...enabled.oidcProviderDetails, scopes: 'openid profile' },
      }),
    );
    await new GrimmoryClient(connection()).signInWithOidc();
    expect(new URL(h.open.mock.calls[0]![0]).searchParams.get('scope')).toBe('openid profile');
  });

  it('keeps the custom headers, which can be secrets, from the provider', async () => {
    const calls = serve(signInServer(enabled));
    const customHeaders = { 'CF-Access-Client-Secret': 'secret' };
    await new GrimmoryClient(connection({ customHeaders })).signInWithOidc();
    const sent = (toServer: boolean) =>
      calls.filter((call) => call.url.startsWith(server) === toServer).map((call) => call.headers);
    expect(sent(true).every((headers) => headers['CF-Access-Client-Secret'] === 'secret')).toBe(
      true,
    );
    expect(sent(false)).toHaveLength(1);
    expect(JSON.stringify(sent(false))).not.toContain('secret');
  });

  it.each([
    ['is off', { oidcEnabled: false, oidcProviderDetails: null }, 'OIDC is turned off'],
    ['answers with something else', 'hello', 'Not a Grimmory server'],
  ])('opens no browser when the server %s', async (_case, settings, message) => {
    serve(signInServer(settings));
    await expect(new GrimmoryClient(connection()).signInWithOidc()).rejects.toThrow(message);
    expect(h.open).not.toHaveBeenCalled();
  });

  it('says why the server refused, and keeps nothing', async () => {
    const answers = signInServer(enabled);
    serve((call) =>
      call.path === '/api/v1/auth/oidc/callback'
        ? { status: 400, body: { message: 'Invalid redirect URI' } }
        : answers(call),
    );
    await expect(new GrimmoryClient(connection()).signInWithOidc()).rejects.toThrow(
      'Invalid redirect URI',
    );
    expect(await loadGrimmorySession(account())).toBeNull();
  });
});

describe('a session signed in to with OIDC', () => {
  /** Takes only the access and refresh tokens numbered `valid`; a refresh gives the next ones. */
  const sessionServer = (valid: { n: number }) =>
    serve(({ path, headers, body }) => {
      if (path === '/api/v1/auth/refresh') {
        if (body!['refreshToken'] !== `refresh-${valid.n}`)
          return { status: 401, body: { message: 'Invalid credentials' } };
        return { body: tokens(++valid.n) };
      }
      return headers['Authorization'] === `Bearer access-${valid.n}`
        ? { body: { id: 1 } }
        : { status: 401, body: { message: 'Unauthorized' } };
    });
  const paths = (calls: Call[]) => calls.map((call) => call.path);

  it('starts with the stored access token: Grimmory takes a new refresh token only after a while', async () => {
    await saveGrimmorySession(session(1));
    const calls = sessionServer({ n: 1 });
    await new GrimmoryClient(connection()).getBook(1);
    expect(paths(calls)).toEqual(['/api/v1/books/1']);
  });

  it('renews an expired one and stores the new refresh token, as the old one is spent', async () => {
    await saveGrimmorySession(session(1, -1));
    const calls = sessionServer({ n: 1 });
    await new GrimmoryClient(connection()).getBook(1);
    expect(paths(calls)).toEqual(['/api/v1/auth/refresh', '/api/v1/books/1']);
    expect(await loadGrimmorySession(account())).toMatchObject({
      accessToken: 'access-2',
      refreshToken: 'refresh-2',
    });
  });

  // On iOS, anything else can't be read or saved while the phone is locked,
  // and moves to a new phone, where the refresh token would be used twice.
  it('is stored for this device only', async () => {
    h.deviceBound.length = 0;
    await saveGrimmorySession({
      account: 'https://books.example.com|alice',
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      expiresAt: 0,
    });
    expect(h.deviceBound).toEqual([true]);
  });

  it('renews one the server refuses, once for all the requests under way', async () => {
    await saveGrimmorySession(session(1));
    const server = { n: 1 };
    sessionServer(server);
    const client = new GrimmoryClient(connection());
    await client.getBook(1);
    // The access token no longer counts, the refresh token still does.
    const calls = serve(({ path, headers, body }) => {
      if (path === '/api/v1/auth/refresh')
        return body!['refreshToken'] === 'refresh-1'
          ? { body: tokens(2) }
          : { status: 401, body: {} };
      return headers['Authorization'] === 'Bearer access-2'
        ? { body: { id: 1 } }
        : { status: 401, body: {} };
    });
    await Promise.all([client.getBook(1), client.getBook(2), client.getBook(3)]);
    expect(paths(calls).filter((path) => path === '/api/v1/auth/refresh')).toHaveLength(1);
  });

  it('takes up the session another window has renewed', async () => {
    await saveGrimmorySession(session(1));
    const valid = { n: 1 };
    const calls = sessionServer(valid);
    const client = new GrimmoryClient(connection());
    await client.getBook(1);
    valid.n = 2;
    await saveGrimmorySession(session(2));
    await client.getBook(1);
    expect(paths(calls)).not.toContain('/api/v1/auth/refresh');
  });

  it('is over when the refresh token is refused: says so once and stops asking the server', async () => {
    await saveGrimmorySession(session(1, -1));
    const calls = sessionServer({ n: 9 });
    const client = new GrimmoryClient(connection());

    await expect(client.getBook(1)).rejects.toThrow('Sign-in expired');
    expect(await loadGrimmorySession(account())).toBeNull();
    expect(await client.checkConnection()).toEqual({ success: false, message: 'Sign-in expired' });

    // Failed refreshes count towards Grimmory's rate limit for the whole address.
    expect(paths(calls)).toEqual(['/api/v1/auth/refresh']);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0]![0].detail).toMatchObject({
      type: 'error',
      message: 'Your Grimmory sign-in has expired. Sign in again in Settings.',
    });
  });

  it.each([
    ['server', () => ({ serverUrl: 'https://other.example' })],
    ['account', () => ({ username: 'bob' })],
  ])('is not sent for another %s', async (_case, other) => {
    await saveGrimmorySession(session(1));
    const calls = sessionServer({ n: 1 });
    await expect(new GrimmoryClient(connection(other())).getBook(1)).rejects.toThrow(
      'Sign-in expired',
    );
    expect(calls).toEqual([]);
    expect(await loadGrimmorySession(account())).toMatchObject({ refreshToken: 'refresh-1' });
  });

  it('stays gone when it was disconnected during a renewal', async () => {
    await saveGrimmorySession(session(1, -1));
    serve(({ path }) => {
      if (path !== '/api/v1/auth/refresh') return { body: { id: 1 } };
      h.keychain.clear();
      return { body: tokens(2) };
    });
    await new GrimmoryClient(connection()).getBook(1);
    expect(await loadGrimmorySession(account())).toBeNull();
  });

  it('outlives a server that is down', async () => {
    await saveGrimmorySession(session(1, -1));
    serve(() => ({ status: 502, body: { message: 'Bad gateway' } }));
    await expect(new GrimmoryClient(connection()).getBook(1)).rejects.toThrow('Bad gateway');
    expect(await loadGrimmorySession(account())).toMatchObject({ refreshToken: 'refresh-1' });
    expect(toast).not.toHaveBeenCalled();
  });
});
