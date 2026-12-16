// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BookOrbitAuthError,
  BookOrbitClient,
  UnsupportedManifestError,
} from '@/services/bookorbit/client';
import { MANIFEST_SCHEMA, SUPPORTED_SCHEMA_VERSION } from '@/services/bookorbit/manifest';
import type { BookOrbitTarget } from '@/services/bookorbit/client';

const server: BookOrbitTarget = {
  serverUrl: 'http://localhost:13380',
  username: 'admin',
  password: 'pw',
  accessToken: 'stale-token',
  allowSelfSignedCert: true,
};

const manifest = {
  schema: MANIFEST_SCHEMA,
  schemaVersion: SUPPORTED_SCHEMA_VERSION,
  revision: 'f'.repeat(64),
  book: { id: 9, title: 'T', authors: [], narrators: [] },
  assets: [],
  chapters: [],
};

const json = (body: unknown, status = 200) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: { get: () => null },
  }) as unknown as Response;

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const authHeader = (call: unknown[]): string | undefined =>
  (call[1] as { headers?: Record<string, string> })?.headers?.['Authorization'];

describe('BookOrbitClient', () => {
  it('fetches a manifest with the stored token', async () => {
    fetchMock.mockResolvedValueOnce(json(manifest));
    const client = new BookOrbitClient(server, { onTokensUpdated: vi.fn() });

    const got = await client.getManifest(9);

    expect(got.book.id).toBe(9);
    expect(fetchMock.mock.calls[0]![0]).toBe('http://localhost:13380/api/v1/audiobooks/9/manifest');
    expect(authHeader(fetchMock.mock.calls[0]!)).toBe('Bearer stale-token');
  });

  // The access token lives 15 minutes and /auth/refresh needs a cookie a native
  // client never has, so a 401 means "log in again with the stored credentials".
  it('re-logs in and retries once on 401', async () => {
    const onTokensUpdated = vi.fn();
    fetchMock
      .mockResolvedValueOnce(json({ message: 'Unauthorized' }, 401))
      .mockResolvedValueOnce(json({ accessToken: 'fresh-token', user: {} }))
      .mockResolvedValueOnce(json(manifest));
    const client = new BookOrbitClient(server, { onTokensUpdated });

    const got = await client.getManifest(9);

    expect(got.book.id).toBe(9);
    expect(fetchMock.mock.calls[1]![0]).toBe('http://localhost:13380/api/v1/auth/login');
    expect(authHeader(fetchMock.mock.calls[2]!)).toBe('Bearer fresh-token');
    // The caller persists the new token; a captured copy would go stale.
    expect(onTokensUpdated).toHaveBeenCalledWith({ accessToken: 'fresh-token' });
  });

  it('logs in once when concurrent requests all see 401', async () => {
    fetchMock.mockImplementation(
      async (url: string, init?: { headers?: Record<string, string> }) => {
        if (url.endsWith('/auth/login')) return json({ accessToken: 'fresh-token', user: {} });
        if (init?.headers?.['Authorization'] === 'Bearer fresh-token') return json(manifest);
        return json({ message: 'Unauthorized' }, 401);
      },
    );
    const client = new BookOrbitClient(server, { onTokensUpdated: vi.fn() });

    await Promise.all([client.getManifest(9), client.getManifest(10), client.getManifest(11)]);

    const logins = fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/auth/login'));
    expect(logins).toHaveLength(1);
  });

  // The server versions its manifest precisely so a client can refuse instead
  // of misreading it; callers fall back to the generic OPDS path.
  it('refuses a manifest whose schema it does not understand', async () => {
    fetchMock.mockResolvedValueOnce(
      json({ ...manifest, schemaVersion: SUPPORTED_SCHEMA_VERSION + 1 }),
    );
    const client = new BookOrbitClient(server, { onTokensUpdated: vi.fn() });

    await expect(client.getManifest(9)).rejects.toBeInstanceOf(UnsupportedManifestError);
  });

  it('sends a playback position in the shape the server validates', async () => {
    fetchMock.mockResolvedValueOnce(json({ ok: true }));
    const client = new BookOrbitClient(server, { onTokensUpdated: vi.fn() });

    await client.putPlaybackState(9, {
      assetId: 'aud_x',
      positionMs: 1234,
      capturedAt: '2026-09-19T00:00:00.000Z',
      operationId: '11111111-2222-4333-8444-555555555555',
      baseRevision: 3,
      manifestRevision: 'a'.repeat(64),
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, { method: string; body: string }];
    expect(url).toBe('http://localhost:13380/api/v1/audiobooks/9/playback-state');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body)).toMatchObject({ assetId: 'aud_x', positionMs: 1234 });
  });
});

// BookOrbit 3.8 added API keys, which its REST API takes as the bearer. The
// KOReader sync credentials then no longer have to double as the account's
// sign-in for the audiobook API (#7508).
describe('BookOrbitClient with an API key', () => {
  const keyed: BookOrbitTarget = {
    serverUrl: 'http://localhost:13381',
    username: 'admin',
    password: '',
    apiKey: 'bok_key',
    allowSelfSignedCert: true,
  };

  it('sends the key as the bearer, without signing in', async () => {
    fetchMock.mockResolvedValueOnce(json(manifest));
    const client = new BookOrbitClient(keyed, { onTokensUpdated: vi.fn() });

    await client.getManifest(9);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(authHeader(fetchMock.mock.calls[0]!)).toBe('Bearer bok_key');
  });

  // A revoked key, or a server older than 3.8, answers 401. There is nothing
  // to mint, so the failure is reported instead of retried.
  it('reports a refused key without trying to sign in', async () => {
    fetchMock.mockResolvedValue(json({ message: 'Invalid API key' }, 401));
    const client = new BookOrbitClient(keyed, { onTokensUpdated: vi.fn() });

    await expect(client.getManifest(9)).rejects.toBeInstanceOf(BookOrbitAuthError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // The media proxy's timer refreshes before re-registering the bearer, so a
  // key the user replaced in settings only reaches the proxy if this resolves.
  it('refreshes to the same key without signing in', async () => {
    const client = new BookOrbitClient(keyed, { onTokensUpdated: vi.fn() });

    await client.refreshAccessToken();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(client.accessToken).toBe('bok_key');
  });
});

describe('BookOrbitClient (API) – TLS certificate checks', () => {
  it('relaxes certificate checks only when the server allows self-signed certs', async () => {
    fetchMock.mockResolvedValue(json(manifest));
    const onTokensUpdated = vi.fn();

    await new BookOrbitClient(
      { ...server, allowSelfSignedCert: false },
      { onTokensUpdated },
    ).getManifest(9);
    await new BookOrbitClient(
      { ...server, allowSelfSignedCert: true },
      { onTokensUpdated },
    ).getManifest(9);

    expect(fetchMock.mock.calls[0]![1]).not.toHaveProperty('danger');
    expect(fetchMock.mock.calls[1]![1]).toHaveProperty('danger');
  });
});

describe('BookOrbitClient - subpath URLs & customHeaders', () => {
  it.each([
    ['https://example.com/bookorbit', 'https://example.com/bookorbit/api/v1/audiobooks/9/manifest'],
    [
      'https://example.com/bookorbit///',
      'https://example.com/bookorbit/api/v1/audiobooks/9/manifest',
    ],
    [
      'https://example.com/nested/sub/path/',
      'https://example.com/nested/sub/path/api/v1/audiobooks/9/manifest',
    ],
    [
      'https://example.com/bookorbit/?debug=1#top',
      'https://example.com/bookorbit/api/v1/audiobooks/9/manifest',
    ],
  ])('normalizes serverUrl %s to %s', async (serverUrl, expected) => {
    fetchMock.mockResolvedValueOnce(json(manifest));
    const client = new BookOrbitClient({ ...server, serverUrl }, { onTokensUpdated: vi.fn() });

    await client.getManifest(9);

    expect(fetchMock.mock.calls[0]![0]).toBe(expected);
  });

  it('forwards customHeaders on login and API requests with case-insensitive override', async () => {
    fetchMock
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(json({ accessToken: 'fresh' }))
      .mockResolvedValueOnce(new Response('audio', { status: 200 }));

    const client = new BookOrbitClient(
      {
        ...server,
        customHeaders: {
          'CF-Access-Client-Id': 'old',
          'cf-access-client-id': 'id-1',
          authorization: 'Bearer spoofed',
          'content-type': 'text/plain',
          accept: 'text/html',
        },
      },
      { onTokensUpdated: vi.fn() },
    );

    expect(client.customHeaders).toEqual({
      'cf-access-client-id': 'id-1',
      authorization: 'Bearer spoofed',
      'content-type': 'text/plain',
      accept: 'text/html',
    });

    const res = await client.fetchAsset('/api/v1/audiobooks/9/assets/a/content');
    expect(res.status).toBe(200);

    const loginHeaders = fetchMock.mock.calls[1]![1].headers as Record<string, string>;
    expect(loginHeaders['cf-access-client-id']).toBe('id-1');
    expect(loginHeaders['Content-Type']).toBe('application/json');
    expect(loginHeaders['content-type']).toBeUndefined();
    expect(loginHeaders['Accept']).toBe('application/json');
    expect(loginHeaders['accept']).toBeUndefined();

    const retryHeaders = fetchMock.mock.calls[2]![1].headers as Record<string, string>;
    expect(retryHeaders['cf-access-client-id']).toBe('id-1');
    expect(retryHeaders['Authorization']).toBe('Bearer fresh');
    expect(retryHeaders['authorization']).toBeUndefined();
  });

  it('returns non-401 upstream errors from fetchAsset without triggering login', async () => {
    fetchMock.mockResolvedValueOnce(new Response('upstream down', { status: 503 }));
    const client = new BookOrbitClient(server, { onTokensUpdated: vi.fn() });

    const res = await client.fetchAsset('/api/v1/audiobooks/9/assets/a/content');

    expect(res.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
