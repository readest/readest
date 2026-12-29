// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BookOrbitSettings } from '@/types/settings';

vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => false,
  getAPIBaseUrl: () => 'https://web.readest.com/api',
}));

import { BookOrbitClient, BookOrbitRequestError } from '@/services/bookorbit/BookOrbitClient';

const makeConfig = (overrides: Partial<BookOrbitSettings> = {}): BookOrbitSettings => ({
  enabled: true,
  // A LAN address makes request() take the direct window.fetch path.
  serverUrl: 'http://192.168.1.50:3000',
  username: 'alice',
  userkey: 'a'.repeat(32),
  deviceId: 'device-1',
  deviceName: 'Readest Test',
  strategy: 'prompt',
  syncProgress: true,
  syncNotes: true,
  syncStats: true,
  syncBookStates: true,
  ...overrides,
});

type FetchMock = ReturnType<typeof vi.fn>;

const setFetch = (impl: (...args: unknown[]) => unknown): FetchMock => {
  const mock = vi.fn(impl) as FetchMock;
  vi.stubGlobal('fetch', mock);
  window.fetch = mock as unknown as typeof window.fetch;
  return mock;
};

const jsonResponse = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('BookOrbitClient', () => {
  describe('connect with an API key (#9384)', () => {
    const answer = (routes: Record<string, unknown>) =>
      setFetch(async (url) => {
        const path = String(url).replace('http://192.168.1.50:3000/api/v1', '');
        return routes[path] ?? jsonResponse(404, {});
      });
    const keyOnly = makeConfig({ username: '', userkey: '', apiKey: 'bok_key' });

    it('asks only the REST API when there is no KOReader login', async () => {
      const fetchMock = answer({ '/auth/me': jsonResponse(200, { username: 'alice' }) });

      expect(await new BookOrbitClient(keyOnly).connect()).toMatchObject({ success: true });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer bok_key');
    });

    it.each([
      401, 403,
    ])('says the key was refused (%i), whatever the KOReader login', async (status) => {
      const config = makeConfig({ apiKey: 'bok_revoked' });
      answer({
        '/auth/me': jsonResponse(status, {}),
        '/koreader/users/auth': jsonResponse(200, { authorized: 'OK' }),
      });

      expect(await new BookOrbitClient(config).connect()).toEqual({
        success: false,
        message: 'Invalid or expired API key.',
      });
    });

    it('checks the KOReader login as well when there is one', async () => {
      answer({
        '/auth/me': jsonResponse(200, { username: 'alice' }),
        '/koreader/users/auth': jsonResponse(401, {}),
      });

      expect(await new BookOrbitClient(makeConfig({ apiKey: 'bok_key' })).connect()).toEqual({
        success: false,
        message: 'Invalid username or password.',
      });
    });

    // The web app proxies the KOReader API only, so there the key can't be checked.
    it('connects with the login when the key cannot be checked', async () => {
      setFetch(async (url) => {
        if (String(url).endsWith('/auth/me')) throw new TypeError('Failed to fetch');
        return jsonResponse(200, { capabilities: ['bookmarkSync'] });
      });

      expect(await new BookOrbitClient(makeConfig({ apiKey: 'bok_key' })).connect()).toEqual({
        success: true,
        capabilities: ['bookmarkSync'],
        message: 'Connected, but the API key could not be checked.',
      });
      expect(await new BookOrbitClient(keyOnly).connect()).toEqual({
        success: false,
        message: 'Failed to fetch',
      });
    });

    it.each([
      '<!DOCTYPE html>',
      '{}',
      'null',
    ])('recognizes a server that is not BookOrbit by its answer (%s)', async (body) => {
      answer({ '/auth/me': { ok: true, status: 200, json: async () => JSON.parse(body) } });

      expect(await new BookOrbitClient(keyOnly).connect()).toEqual({
        success: false,
        message: 'Not a BookOrbit server. Check the Server URL.',
      });
    });
  });

  it('POSTs the exchange to the plugin API with auth headers and device fields', async () => {
    const fetchMock = setFetch(async () => jsonResponse(200, { results: [], unmatched: [] }));
    const client = new BookOrbitClient(makeConfig());
    const books = [{ hash: 'a'.repeat(32), keys: [], keysComplete: true, changes: [] }];
    const response = await client.exchangeAnnotations(books);

    expect(response).toEqual({ results: [], unmatched: [] });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://192.168.1.50:3000/api/v1/koreader/plugin/annotations/exchange');
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Auth-User']).toBe('alice');
    expect(headers['X-Auth-Key']).toBe('a'.repeat(32));
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body['deviceId']).toBe('device-1');
    expect(body['deviceModel']).toBe('Readest Test');
    expect(String(body['pluginVersion'])).toMatch(/^readest-/);
    expect(String(body['pluginVersion']).length).toBeLessThanOrEqual(20);
    expect(String(body['deviceTime'])).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(body['books']).toEqual(books);
  });

  it('match-check clamps title and authors to the server limits and keeps the rest', async () => {
    const fetchMock = setFetch(async () =>
      jsonResponse(200, { matches: [], libraryVersion: 'v1' }),
    );
    const client = new BookOrbitClient(makeConfig());
    const hash = 'c'.repeat(32);
    await client.matchCheck([
      {
        hash,
        title: 't'.repeat(600),
        authors: 'a'.repeat(1200),
        lastOpen: 1787000000,
        source: 'current_file',
      },
    ]);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://192.168.1.50:3000/api/v1/koreader/plugin/match-check');
    const body = JSON.parse(init.body as string) as {
      hashes: string[];
      books: Record<string, unknown>[];
    };
    expect(body.hashes).toEqual([hash]);
    expect(body.books).toEqual([
      {
        hash,
        title: 't'.repeat(500),
        authors: 'a'.repeat(1000),
        lastOpen: 1787000000,
        source: 'current_file',
      },
    ]);
  });

  it('throws BookOrbitRequestError with the response status on failure', async () => {
    setFetch(async () => jsonResponse(500, { message: 'boom' }));
    const client = new BookOrbitClient(makeConfig());
    await expect(client.uploadPageStats([{ hash: 'b'.repeat(32), events: [] }])).rejects.toThrow(
      BookOrbitRequestError,
    );
    setFetch(async () => jsonResponse(500, { message: 'boom' }));
    const err = await client
      .uploadBookStates([{ hash: 'b'.repeat(32), status: 'reading' }])
      .catch((e: unknown) => e);
    expect((err as BookOrbitRequestError).status).toBe(500);
  });

  it('routes public servers through the web proxy with the payload envelope', async () => {
    const fetchMock = setFetch(async () =>
      jsonResponse(200, { pluginVersion: '1', serverVersion: '2', capabilities: ['bookmarkSync'] }),
    );
    const client = new BookOrbitClient(makeConfig({ serverUrl: 'https://books.example.com/' }));
    const version = await client.getVersion();

    expect(version.capabilities).toEqual(['bookmarkSync']);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://web.readest.com/api/bookorbit');
    const payload = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(payload['serverUrl']).toBe('https://books.example.com');
    expect(payload['endpoint']).toBe('/plugin/version');
    expect(payload['method']).toBe('GET');
  });

  it('caches getVersion per client instance', async () => {
    const fetchMock = setFetch(async () =>
      jsonResponse(200, { pluginVersion: '1', serverVersion: '2', capabilities: [] }),
    );
    const client = new BookOrbitClient(makeConfig());
    await client.getVersion();
    await client.getVersion();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sends configured custom headers on requests', async () => {
    const fetchMock = setFetch(async () => jsonResponse(200, { results: [], unmatched: [] }));
    const client = new BookOrbitClient(
      makeConfig({ customHeaders: { 'CF-Access-Client-Id': 'client-id' } }),
    );
    await client.exchangeAnnotations([]);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['CF-Access-Client-Id']).toBe('client-id');
  });

  it('does not let custom headers override BookOrbit auth headers', async () => {
    const fetchMock = setFetch(async () => jsonResponse(200, { results: [], unmatched: [] }));
    const client = new BookOrbitClient(
      makeConfig({ customHeaders: { 'X-Auth-Key': 'attacker-supplied' } }),
    );
    await client.exchangeAnnotations([]);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Auth-Key']).toBe('a'.repeat(32));
  });
});

describe('BookOrbitClient – TLS certificate checks', () => {
  it('relaxes certificate checks only when the server allows self-signed certs', async () => {
    const fetchMock = setFetch(async () => jsonResponse(200, { results: [], unmatched: [] }));
    const books = [{ hash: 'a'.repeat(32), keys: [], keysComplete: true, changes: [] }];

    await new BookOrbitClient(makeConfig({ allowSelfSignedCert: false })).exchangeAnnotations(
      books,
    );
    await new BookOrbitClient(makeConfig({ allowSelfSignedCert: true })).exchangeAnnotations(books);

    expect(fetchMock.mock.calls[0]![1]).not.toHaveProperty('danger');
    expect(fetchMock.mock.calls[1]![1]).toHaveProperty('danger');
  });
});

describe('BookOrbitClient – catalog file hashes', () => {
  it('walks every manifest page and maps each file id to its hash', async () => {
    const fetchMock = setFetch(async (url: unknown) =>
      String(url).includes('cursor=')
        ? jsonResponse(200, {
            items: [{ id: 2, files: [{ id: 20, fileHash: 'b'.repeat(32) }] }],
            hasNext: false,
            nextCursor: null,
          })
        : jsonResponse(200, {
            items: [{ id: 1, files: [{ id: 10, fileHash: 'a'.repeat(32) }, { id: 11 }] }],
            hasNext: true,
            nextCursor: 'next/page',
          }),
    );
    // A public server on web: the library listing already talks to it directly,
    // and the catalog is not on the web proxy's endpoint list.
    const client = new BookOrbitClient(makeConfig({ serverUrl: 'https://books.example.com' }));

    const hashes = await client.getFileHashes();

    expect([...hashes]).toEqual([
      [10, 'a'.repeat(32)],
      [20, 'b'.repeat(32)],
    ]);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://books.example.com/api/v1/koreader/plugin/catalog/manifest?size=200',
      'https://books.example.com/api/v1/koreader/plugin/catalog/manifest?size=200&cursor=next%2Fpage',
    ]);
  });
});

describe('BookOrbitClient – time of the last progress', () => {
  it('gives when a file was last read on any device, and 0 for one never read', async () => {
    const fetchMock = setFetch(async (url: unknown) =>
      jsonResponse(
        200,
        String(url).endsWith('a') ? { percentage: 0.4, timestamp: 1700000000 } : {},
      ),
    );
    const client = new BookOrbitClient(makeConfig({ serverUrl: 'https://books.example.com' }));

    expect(await client.getProgressTime('a')).toBe(1700000000_000);
    expect(await client.getProgressTime('b')).toBe(0);
    expect(fetchMock.mock.calls[0]![0]).toBe(
      'https://books.example.com/api/v1/koreader/syncs/progress/a',
    );
  });
});
