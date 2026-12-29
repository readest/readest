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

const tauriDownload = vi.hoisted(() => vi.fn());
vi.mock('@/utils/transfer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/transfer')>()),
  tauriDownload,
}));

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
  it('sets the reading status of a book', async () => {
    fetchMock.mockResolvedValueOnce(json({ status: 'unread' }));
    const client = new BookOrbitClient(server, { onTokensUpdated: vi.fn() });

    expect(await client.setReadStatus(9, 'unread')).toEqual({ status: 'unread' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect([init.method, url]).toEqual(['PATCH', 'http://localhost:13380/api/v1/books/9/status']);
    expect(JSON.parse(init.body as string)).toEqual({ status: 'unread' });
  });

  it('reads the file hashes of the books it is asked for', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      const id = Number(url.split('/').pop());
      return json({ id, files: [{ id: id * 10, fileHash: `hash-${id}` }, { id: id * 10 + 1 }] });
    });
    const client = new BookOrbitClient(server, { onTokensUpdated: vi.fn() });

    expect(await client.getFileHashes([4, 5])).toEqual(
      new Map([
        [40, 'hash-4'],
        [50, 'hash-5'],
      ]),
    );
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'http://localhost:13380/api/v1/books/4',
      'http://localhost:13380/api/v1/books/5',
    ]);
  });

  // An entry made without its hash would not match the reader's own copy of the file.
  it('fails when a book cannot be read', async () => {
    fetchMock.mockResolvedValue(json({}, 500));
    const client = new BookOrbitClient(server, { onTokensUpdated: vi.fn() });
    await expect(client.getFileHashes([4])).rejects.toThrow('500');
  });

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

  // A reverse proxy in front of the server (Cloudflare Access and the like)
  // refuses any request without its own headers, signing in included.
  it('sends the custom headers when signing in', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ message: 'Unauthorized' }, 401))
      .mockResolvedValueOnce(json({ accessToken: 'fresh-token', user: {} }))
      .mockResolvedValueOnce(json(manifest));
    const client = new BookOrbitClient(
      { ...server, customHeaders: { 'CF-Access-Client-Id': 'id-1' } },
      { onTokensUpdated: vi.fn() },
    );

    await client.getManifest(9);

    const [url, init] = fetchMock.mock.calls[1]!;
    expect(url).toBe('http://localhost:13380/api/v1/auth/login');
    expect(init.headers).toMatchObject({
      'CF-Access-Client-Id': 'id-1',
      'Content-Type': 'application/json',
    });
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

describe('BookOrbitClient library endpoints', () => {
  // BookOrbit's BookQueryPipe is a zod object: it drops unknown keys, so only a
  // nested `pagination` pages and anything else gets page 0 of 50.
  const serverBooksPage = (init: RequestInit | undefined, totalBooks: number) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    const page = body.pagination?.page ?? 0;
    const size = body.pagination?.size ?? 50;
    const ids = Array.from({ length: totalBooks }, (_, i) => i + 1);
    const items = ids.slice(page * size, (page + 1) * size).map((id) => ({ id, title: `B${id}` }));
    return json({ items, total: totalBooks, page, size });
  };

  it('lists libraries and reads every page of a library past the server default of 50', async () => {
    fetchMock.mockResolvedValueOnce(json([{ id: 1, name: 'Main' }]));
    const client = new BookOrbitClient(
      { ...server, apiKey: 'bok_key', password: '' },
      { onTokensUpdated: vi.fn() },
    );
    expect(await client.getLibraries()).toEqual([{ id: 1, name: 'Main' }]);

    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
      serverBooksPage(init, 120),
    );
    const books = await client.getLibraryBooks(1);

    expect(books.map((b) => b.id)).toEqual(Array.from({ length: 120 }, (_, i) => i + 1));
    expect(JSON.parse(String(fetchMock.mock.calls[2]![1].body))).toEqual({
      pagination: { page: 1, size: 100 },
    });
  });

  it('rejects an empty page before reaching the server-reported total', async () => {
    const client = new BookOrbitClient(
      { ...server, apiKey: 'bok_key', password: '' },
      { onTokensUpdated: vi.fn() },
    );

    fetchMock
      .mockResolvedValueOnce(
        json({
          items: Array.from({ length: 100 }, (_, i) => ({ id: i + 1, title: `B${i + 1}` })),
          total: 120,
          page: 0,
          size: 100,
        }),
      )
      .mockResolvedValueOnce(json({ items: [], total: 120, page: 1, size: 100 }));

    await expect(client.getLibraryBooks(1)).rejects.toThrow(/empty page 1 \(100\/120\)/);

    fetchMock.mockResolvedValueOnce(json({ items: [], total: 50, page: 0, size: 100 }));
    await expect(client.getLibraryBooks(1)).rejects.toThrow(/empty page 0 \(0\/50\)/);
  });

  it('rejects an empty page even when the follow-up page omits total', async () => {
    const client = new BookOrbitClient(
      { ...server, apiKey: 'bok_key', password: '' },
      { onTokensUpdated: vi.fn() },
    );

    fetchMock
      .mockResolvedValueOnce(
        json({
          items: Array.from({ length: 100 }, (_, i) => ({ id: i + 1, title: `B${i + 1}` })),
          total: 120,
          page: 0,
          size: 100,
        }),
      )
      .mockResolvedValueOnce(json({ items: [], page: 1, size: 100 }));

    await expect(client.getLibraryBooks(1)).rejects.toThrow(/empty page 1 \(100\/120\)/);
  });

  it('allows an empty page when the library is empty or the server omits total', async () => {
    const client = new BookOrbitClient(
      { ...server, apiKey: 'bok_key', password: '' },
      { onTokensUpdated: vi.fn() },
    );

    fetchMock.mockResolvedValueOnce(json({ items: [], total: 0, page: 0, size: 100 }));
    expect(await client.getLibraryBooks(1)).toEqual([]);

    fetchMock
      .mockResolvedValueOnce(
        json({
          items: Array.from({ length: 2 }, (_, i) => ({ id: i + 1, title: `B${i + 1}` })),
          page: 0,
          size: 2,
        }),
      )
      .mockResolvedValueOnce(json({ items: [], page: 1, size: 2 }));
    expect((await client.getLibraryBooks(1, 2)).map((b) => b.id)).toEqual([1, 2]);
  });

  // #9484
  it('lets the player cancel a track it fetches', async () => {
    fetchMock.mockResolvedValueOnce(new Response('audio'));
    const client = new BookOrbitClient(server, { onTokensUpdated: vi.fn() });
    const { signal } = new AbortController();

    await client.fetchAsset('/api/v1/audiobooks/8/assets/a1/content', undefined, signal);

    expect(fetchMock.mock.lastCall![1].signal).toBe(signal);
  });

  describe('downloadAsset', () => {
    const PATH = '/api/v1/audiobooks/9/assets/a1/content';
    const refused = 'request failed with status code 401: Unauthorized';
    const progress = vi.fn();
    const sentHeaders = () => tauriDownload.mock.calls.map((call) => call[3]);
    const { signal } = new AbortController();

    beforeEach(() => {
      tauriDownload.mockReset();
      tauriDownload.mockResolvedValue({ 'content-type': 'audio/mp4' });
    });

    it("downloads with the server's sign-in, headers and certificate setting", async () => {
      const client = new BookOrbitClient(
        { ...server, customHeaders: { 'X-Proxy-Auth': 's3cret' } },
        { onTokensUpdated: vi.fn() },
      );

      expect(await client.downloadAsset(PATH, '/cache/a.m4b', progress, signal)).toEqual({
        'content-type': 'audio/mp4',
      });
      expect(tauriDownload).toHaveBeenCalledExactlyOnceWith(
        `http://localhost:13380${PATH}`,
        '/cache/a.m4b',
        progress,
        { 'X-Proxy-Auth': 's3cret', Authorization: 'Bearer stale-token' },
        undefined,
        true,
        true,
        signal,
      );
    });

    // The token lasts 15 minutes, less than most tracks.
    it('signs in again when the token has expired', async () => {
      tauriDownload.mockRejectedValueOnce(refused);
      fetchMock.mockResolvedValueOnce(json({ accessToken: 'fresh' }));
      const client = new BookOrbitClient(server, { onTokensUpdated: vi.fn() });

      await client.downloadAsset(PATH, '/cache/a.m4b', progress, signal);

      expect(sentHeaders()).toMatchObject([
        { Authorization: 'Bearer stale-token' },
        { Authorization: 'Bearer fresh' },
      ]);
    });

    it('passes on any other failure', async () => {
      tauriDownload.mockRejectedValueOnce('request failed with status code 404: Not Found');
      const client = new BookOrbitClient(server, { onTokensUpdated: vi.fn() });

      await expect(client.downloadAsset(PATH, '/cache/a.m4b', progress, signal)).rejects.toMatch(
        /404/,
      );
      expect(tauriDownload).toHaveBeenCalledTimes(1);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
