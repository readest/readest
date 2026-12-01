// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  isTauri: true,
  catalog: undefined as Record<string, unknown> | undefined,
  fetch: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-http', () => ({ fetch: h.fetch }));
vi.mock('@/services/environment', () => ({ isTauriAppPlatform: () => h.isTauri }));
vi.mock('@/app/opds/utils/opdsReq', () => ({
  needsProxy: () => false,
  probeAuth: async () => null,
  createBasicAuth: (u: string, p: string) => 'Basic ' + btoa(`${u}:${p}`),
  withOriginSuppressed: (v: Record<string, string>) => v,
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: {
    getState: () => ({ settings: { opdsCatalogs: h.catalog ? [h.catalog] : [] } }),
  },
}));

const {
  buildOpdsArchiveUrl,
  canStreamOpdsArchive,
  createOpdsArchiveFetcher,
  isOpdsArchiveUrl,
  parseOpdsArchiveUrl,
} = await import('@/services/opds/archiveStream');

const ARCHIVE = 'https://comics.example.com/opds/book/7/file.cbz';

const response = (status: number, contentRange?: string) => {
  const cancel = vi.fn(async () => undefined);
  const headers = contentRange ? { 'Content-Range': contentRange } : undefined;
  const res = new Response('x', { status, headers });
  Object.defineProperty(res, 'body', { value: { cancel } });
  return { res, cancel };
};

const sentHeaders = () => new Headers(h.fetch.mock.calls.at(-1)![1].headers);

afterEach(() => {
  vi.restoreAllMocks();
  h.fetch.mockReset();
  h.catalog = undefined;
  h.isTauri = true;
});

describe('opdsarchive:// book urls', () => {
  it('round-trips the archive URL and its catalog', () => {
    const url = buildOpdsArchiveUrl({ url: ARCHIVE, catalogId: 'cat-1' });
    expect(isOpdsArchiveUrl(url)).toBe(true);
    expect(isOpdsArchiveUrl(ARCHIVE)).toBe(false);
    expect(parseOpdsArchiveUrl(url)).toEqual({ url: ARCHIVE, catalogId: 'cat-1' });
  });
});

describe('canStreamOpdsArchive', () => {
  it('reads any http(s) catalog in the app', () => {
    expect(canStreamOpdsArchive(ARCHIVE)).toBe(true);
    expect(canStreamOpdsArchive('ftp://comics.example.com/a.cbz')).toBe(false);
  });

  it('reads only its own origin on the web, which needs no CORS', () => {
    h.isTauri = false;
    expect(canStreamOpdsArchive(ARCHIVE)).toBe(false);
    expect(canStreamOpdsArchive(new URL('/opds/a.cbz', location.origin).href)).toBe(true);
  });
});

describe('createOpdsArchiveFetcher', () => {
  it('uses browser-only request safeguards while keeping the catalog headers', async () => {
    h.isTauri = false;
    const url = new URL('/opds/book.cbz', location.origin).href;
    h.catalog = { id: 'cat-1', url, customHeaders: { 'X-Catalog': 'configured' } };
    const { res, cancel } = response(200);
    const webFetch = vi.spyOn(window, 'fetch').mockResolvedValue(res);
    const fetcher = createOpdsArchiveFetcher({ url, catalogId: 'cat-1' });

    await expect(fetcher(url, { headers: { Range: 'bytes=0-1023' } })).rejects.toThrow(/range/i);

    expect(webFetch).toHaveBeenCalledExactlyOnceWith(
      url,
      expect.objectContaining({
        mode: 'same-origin',
        credentials: 'omit',
        cache: 'no-store',
      }),
    );
    const options = webFetch.mock.calls[0]![1];
    expect(options).not.toHaveProperty('danger');
    const headers = new Headers(options?.headers);
    expect(headers.get('Range')).toBe('bytes=0-1023');
    expect(headers.get('X-Catalog')).toBe('configured');
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("sends the range with the catalog's credentials to the catalog's origin", async () => {
    h.catalog = {
      id: 'cat-1',
      url: 'https://comics.example.com/opds',
      username: 'u',
      password: 'p',
    };
    h.fetch.mockResolvedValue(response(206, 'bytes 0-1023/2048').res);
    const fetcher = createOpdsArchiveFetcher({ url: ARCHIVE, catalogId: 'cat-1' });

    const res = await fetcher(ARCHIVE, { headers: { Range: 'bytes=0-1023' } });

    expect(res.status).toBe(206);
    expect(h.fetch.mock.calls[0]![0]).toBe(ARCHIVE);
    expect(sentHeaders().get('Range')).toBe('bytes=0-1023');
    expect(sentHeaders().get('Authorization')).toBe('Basic ' + btoa('u:p'));
  });

  it('keeps the credentials from an archive on another origin', async () => {
    h.catalog = {
      id: 'cat-1',
      url: 'https://other.example.com/opds',
      username: 'u',
      password: 'p',
    };
    h.fetch.mockResolvedValue(response(206, 'bytes 0-1023/2048').res);
    const fetcher = createOpdsArchiveFetcher({ url: ARCHIVE, catalogId: 'cat-1' });

    await fetcher(ARCHIVE, { headers: { Range: 'bytes=0-1023' } });

    expect(sentHeaders().get('Authorization')).toBeNull();
  });

  it('refuses a whole file sent for a range, and stops its download', async () => {
    const { res, cancel } = response(200);
    h.fetch.mockResolvedValue(res);
    const fetcher = createOpdsArchiveFetcher({ url: ARCHIVE, catalogId: '' });

    await expect(fetcher(ARCHIVE, { headers: { Range: 'bytes=0-1023' } })).rejects.toThrow(
      /range/i,
    );
    expect(cancel).toHaveBeenCalled();
  });

  it.each([
    undefined,
    'bytes 1-1/2048',
    'bytes 0-1/2048',
    'bytes 0-0/0',
    'bytes 0-0/*',
    'bytes 0-0/9007199254740992',
  ])('rejects an invalid Content-Range on the one-byte probe (%s)', async (contentRange) => {
    const { res, cancel } = response(206, contentRange);
    h.fetch.mockResolvedValue(res);
    const fetcher = createOpdsArchiveFetcher({ url: ARCHIVE, catalogId: '' });

    await expect(fetcher(ARCHIVE, { headers: { Range: 'bytes=0-0' } })).rejects.toThrow(
      /content-range/i,
    );
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each([
    ['bytes=0-0', 'bytes 0-0/128'],
    ['bytes=0-1023', 'bytes 0-127/128'],
    ['bytes=120-', 'bytes 120-127/128'],
    ['bytes=-8', 'bytes 120-127/128'],
    ['bytes=-256', 'bytes 0-127/128'],
  ])('accepts %s with Content-Range %s', async (range, contentRange) => {
    const { res, cancel } = response(206, contentRange);
    h.fetch.mockResolvedValue(res);
    const fetcher = createOpdsArchiveFetcher({ url: ARCHIVE, catalogId: '' });

    await expect(fetcher(ARCHIVE, { headers: { Range: range } })).resolves.toBe(res);
    expect(cancel).not.toHaveBeenCalled();
  });

  it('passes a HEAD through for the archive size', async () => {
    h.fetch.mockResolvedValue(response(200).res);
    const fetcher = createOpdsArchiveFetcher({ url: ARCHIVE, catalogId: '' });

    await expect(fetcher(ARCHIVE, { method: 'HEAD' })).resolves.toHaveProperty('status', 200);
    expect(h.fetch.mock.calls[0]![1].method).toBe('HEAD');
  });
});
