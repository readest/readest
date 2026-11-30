import { afterEach, expect, it, vi } from 'vitest';
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { canReadOPDSArchive, createOPDSArchiveTransport } from '@/services/opds/archiveTransport';

vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('uses the browser only for credential-free same-origin URLs and omits app cookies', async () => {
  vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'web');
  vi.stubGlobal('location', new URL('https://app.example/opds'));
  const url = 'https://app.example/catalog/book.zip';
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response());
  vi.stubGlobal('fetch', fetch);
  expect(canReadOPDSArchive(url)).toBe(true);
  expect(canReadOPDSArchive('https://someone:pass@app.example/catalog/book.zip')).toBe(false);
  expect(canReadOPDSArchive('https://other.example/catalog/book.zip')).toBe(false);

  await createOPDSArchiveTransport(url, { customHeaders: { Range: 'bytes=10-20' } })(url);
  expect(fetch.mock.calls[0]?.[0]).toBe(url);
  expect(fetch.mock.calls[0]?.[1]).toMatchObject({
    mode: 'same-origin',
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
  });
  expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).has('Range')).toBe(false);
});

it('keeps native Range and authentication on the original acquisition URL without following redirects', async () => {
  vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'tauri');
  const url = 'https://catalog.example/issue.cbz';
  const fetch = vi.mocked(tauriFetch);
  fetch.mockResolvedValueOnce(
    new Response(null, {
      status: 302,
      headers: { Location: 'https://other.example/' },
    }),
  );
  const response = await createOPDSArchiveTransport(url, {
    username: 'reader',
    password: 'test-password',
    customHeaders: { 'X-Test': 'test-header' },
    allowSelfSignedCert: true,
  })(url, { headers: { Range: 'bytes=0-3' } });
  expect(response.status).toBe(302);
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0]?.[0]).toBe(url);
  const options = fetch.mock.calls[0]?.[1];
  expect(options).toMatchObject({ maxRedirections: 0, danger: { acceptInvalidCerts: true } });
  const headers = new Headers(options?.headers);
  expect(headers.get('Authorization')).toMatch(/^Basic /);
  expect(headers.get('Range')).toBe('bytes=0-3');
  expect(headers.get('Accept-Encoding')).toBe('identity');
});

it('uses a distinct Digest nonce count for each range using the same challenge', async () => {
  vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'web');
  vi.stubGlobal('location', new URL('https://app.example/opds'));
  const url = 'https://app.example/catalog/book.zip';
  const challenge = 'Digest realm="Archive", nonce="first", qop="auth"';
  const used = new Set<string>();
  const server = vi.fn<typeof globalThis.fetch>(async (_input, options) => {
    const authorization = new Headers(options?.headers).get('Authorization');
    const count = /(?:^|,\s*)nc=([0-9a-f]{8})/.exec(authorization ?? '')?.[1];
    if (!count || used.has(count)) {
      return new Response(null, { status: 401, headers: { 'WWW-Authenticate': challenge } });
    }
    used.add(count);
    return new Response(null, { status: 206 });
  });
  vi.stubGlobal('fetch', server);
  const read = createOPDSArchiveTransport(url, { username: 'reader', password: 'test-password' });
  expect((await read(url, { headers: { Range: 'bytes=0-1' } })).status).toBe(206);
  const later = await Promise.all([
    read(url, { headers: { Range: 'bytes=2-3' } }),
    read(url, { headers: { Range: 'bytes=4-5' } }),
  ]);
  expect(later.map(({ status }) => status)).toEqual([206, 206]);
  expect([...used].sort()).toEqual(['00000001', '00000002', '00000003']);
});
