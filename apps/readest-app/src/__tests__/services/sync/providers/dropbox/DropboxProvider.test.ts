// @vitest-environment node
import { describe, expect, test, vi } from 'vitest';
import { FileSyncError } from '@/services/sync/file/provider';
import {
  createDropboxProvider,
  headerSafeJson,
  toDropboxPath,
  type FetchFn,
} from '@/services/sync/providers/dropbox/DropboxProvider';

const auth = { getAccessToken: async () => 'TOKEN' };
const noSleep = () => Promise.resolve();
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
const notFound = (summary = 'path/not_found/..') =>
  json({ error_summary: summary, error: { '.tag': 'path' } }, 409);

const harness = (...replies: Response[]) => {
  const fetchMock = vi.fn();
  for (const r of replies) fetchMock.mockResolvedValueOnce(r);
  const provider = createDropboxProvider(auth, fetchMock as unknown as FetchFn, {
    sleep: noSleep,
  });
  const init = (n: number) => fetchMock.mock.calls[n]![1] as RequestInit;
  const headers = (n: number) => init(n).headers as Record<string, string>;
  return {
    provider,
    fetchMock,
    url: (n: number) => fetchMock.mock.calls[n]![0] as string,
    headers,
    arg: (n: number) => JSON.parse(headers(n)['Dropbox-API-Arg']!) as Record<string, unknown>,
    rpcBody: (n: number) => JSON.parse(init(n).body as string) as Record<string, unknown>,
    init,
  };
};

describe('toDropboxPath', () => {
  test('maps the provider root to the app folder root, which Dropbox names ""', () => {
    expect(toDropboxPath('/')).toBe('');
    expect(toDropboxPath('')).toBe('');
  });

  test('keeps one leading slash and drops trailing ones', () => {
    expect(toDropboxPath('/Readest/books/')).toBe('/Readest/books');
    expect(toDropboxPath('Readest/library.json')).toBe('/Readest/library.json');
  });
});

describe('headerSafeJson', () => {
  test('escapes DEL and every non-ASCII character, and still parses back', () => {
    const value = { path: '/Readest/books/h/Café 東京 \u007f 📖.epub' };
    const encoded = headerSafeJson(value);
    expect(/^[\x20-\x7e]*$/.test(encoded)).toBe(true);
    expect(encoded).toContain('\\u00e9');
    expect(encoded).toContain('\\u007f');
    expect(JSON.parse(encoded)).toEqual(value);
  });
});

describe('DropboxProvider', () => {
  test('readText downloads with the path in Dropbox-API-Arg and a bearer token', async () => {
    const h = harness(new Response('hello', { status: 200 }));
    expect(await h.provider.readText('/Readest/x.json')).toBe('hello');
    expect(h.url(0)).toBe('https://content.dropboxapi.com/2/files/download');
    expect(h.init(0).method).toBe('POST');
    expect(h.headers(0)['Authorization']).toBe('Bearer TOKEN');
    expect(h.arg(0)).toEqual({ path: '/Readest/x.json' });
  });

  test('readText and readBinary return null when the path is missing (409 not_found)', async () => {
    const h = harness(notFound(), notFound());
    expect(await h.provider.readText('/Readest/x.json')).toBeNull();
    expect(await h.provider.readBinary('/Readest/x.bin')).toBeNull();
  });

  test('head maps size and rev, and returns null for a missing path', async () => {
    const h = harness(json({ '.tag': 'file', name: 'x.json', size: 12, rev: 'REV1' }), notFound());
    expect(await h.provider.head('/Readest/x.json')).toEqual({ size: 12, etag: 'REV1' });
    expect(h.url(0)).toBe('https://api.dropboxapi.com/2/files/get_metadata');
    expect(h.rpcBody(0)).toEqual({ path: '/Readest/x.json' });
    expect(await h.provider.head('/Readest/gone.json')).toBeNull();
  });

  test('list pages through list_folder/continue, maps entries and skips deleted ones', async () => {
    const h = harness(
      json({
        entries: [
          { '.tag': 'folder', name: 'books' },
          { '.tag': 'file', name: 'library.json', size: 3 },
        ],
        cursor: 'C1',
        has_more: true,
      }),
      json({
        entries: [
          { '.tag': 'deleted', name: 'old.json' },
          { '.tag': 'file', name: 'fonts.json', size: 9 },
        ],
        cursor: 'C2',
        has_more: false,
      }),
    );
    const entries = await h.provider.list('/Readest');
    expect(entries).toEqual([
      { name: 'books', path: '/Readest/books', isDirectory: true, size: undefined },
      { name: 'library.json', path: '/Readest/library.json', isDirectory: false, size: 3 },
      { name: 'fonts.json', path: '/Readest/fonts.json', isDirectory: false, size: 9 },
    ]);
    expect(h.url(0)).toBe('https://api.dropboxapi.com/2/files/list_folder');
    expect(h.rpcBody(0)).toMatchObject({ path: '/Readest' });
    expect(h.url(1)).toBe('https://api.dropboxapi.com/2/files/list_folder/continue');
    expect(h.rpcBody(1)).toEqual({ cursor: 'C1' });
  });

  test('list of the root asks for "" and a missing folder lists as empty', async () => {
    const h = harness(json({ entries: [], cursor: 'C', has_more: false }), notFound());
    await h.provider.list('/');
    expect(h.rpcBody(0)).toMatchObject({ path: '' });
    expect(await h.provider.list('/Readest/books')).toEqual([]);
  });

  test('writeText uploads the bytes in overwrite mode as octet-stream', async () => {
    const h = harness(json({ '.tag': 'file', name: 'x.json' }));
    await h.provider.writeText('/Readest/x.json', '{"a":1}', 'application/json');
    expect(h.url(0)).toBe('https://content.dropboxapi.com/2/files/upload');
    expect(h.headers(0)['Content-Type']).toBe('application/octet-stream');
    expect(h.arg(0)).toEqual({ path: '/Readest/x.json', mode: 'overwrite', mute: true });
    expect(new TextDecoder().decode(h.init(0).body as ArrayBuffer)).toBe('{"a":1}');
  });

  test('writeBinary over 150 MiB goes through an upload session in 4 MiB-aligned chunks', async () => {
    const MiB = 1024 * 1024;
    const size = 151 * MiB;
    const h = harness(
      json({ session_id: 'S1' }),
      json({}),
      json({}),
      json({ '.tag': 'file', name: 'big.pdf' }),
    );
    await h.provider.writeBinary('/Readest/books/h/big.pdf', new ArrayBuffer(size));
    const urls = h.fetchMock.mock.calls.map((c) => c[0]);
    expect(urls).toEqual([
      'https://content.dropboxapi.com/2/files/upload_session/start',
      'https://content.dropboxapi.com/2/files/upload_session/append_v2',
      'https://content.dropboxapi.com/2/files/upload_session/append_v2',
      'https://content.dropboxapi.com/2/files/upload_session/finish',
    ]);
    expect(h.arg(1)).toEqual({ cursor: { session_id: 'S1', offset: 0 }, close: false });
    expect(h.arg(2)).toEqual({ cursor: { session_id: 'S1', offset: 128 * MiB }, close: true });
    expect((h.init(1).body as Uint8Array).byteLength).toBe(128 * MiB);
    expect((h.init(2).body as Uint8Array).byteLength).toBe(23 * MiB);
    expect(h.arg(3)).toEqual({
      cursor: { session_id: 'S1', offset: size },
      commit: { path: '/Readest/books/h/big.pdf', mode: 'overwrite', mute: true },
    });
  });

  test('deleteDir deletes the path and treats path_lookup/not_found as success', async () => {
    const h = harness(json({ metadata: {} }), notFound('path_lookup/not_found/..'));
    await h.provider.deleteDir('/Readest/books/h');
    expect(h.url(0)).toBe('https://api.dropboxapi.com/2/files/delete_v2');
    expect(h.rpcBody(0)).toEqual({ path: '/Readest/books/h' });
    await expect(h.provider.deleteDir('/Readest/books/gone')).resolves.toBeUndefined();
  });

  test('ensureDir sends nothing: uploads create their parent folders', async () => {
    const h = harness();
    await h.provider.ensureDir(['/Readest', '/Readest/books']);
    expect(h.fetchMock).not.toHaveBeenCalled();
  });

  test('maps 401 to AUTH_FAILED and a 409 conflict to CONFLICT', async () => {
    const h = harness(
      json({ error_summary: 'expired_access_token/..' }, 401),
      json({ error_summary: 'path/conflict/file/..' }, 409),
    );
    const auth = await h.provider.readText('/Readest/x.json').catch((e) => e);
    expect(auth).toBeInstanceOf(FileSyncError);
    expect(auth).toMatchObject({ code: 'AUTH_FAILED', status: 401 });
    const conflict = await h.provider.writeText('/Readest/x.json', '{}').catch((e) => e);
    expect(conflict).toMatchObject({ code: 'CONFLICT', status: 409 });
  });

  test('retries 429 after Retry-After and a 5xx with backoff', async () => {
    const sleep = vi.fn(async () => {});
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        json({ error_summary: 'too_many_write_operations/' }, 429, { 'Retry-After': '2' }),
      )
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(json({ '.tag': 'file', name: 'x.json' }));
    const provider = createDropboxProvider(auth, fetchMock as unknown as FetchFn, { sleep });
    await provider.writeText('/Readest/x.json', '{}');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls.map((c) => (c as unknown[])[0])).toEqual([2000, 1000]);
  });

  test("waits for the body's retry_after when the browser hides Retry-After", async () => {
    // Dropbox doesn't expose Retry-After to CORS callers; the JSON body carries it too.
    const sleep = vi.fn(async () => {});
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        json(
          {
            error_summary: 'too_many_write_operations/..',
            error: { reason: { '.tag': 'too_many_write_operations' }, retry_after: 3 },
          },
          429,
        ),
      )
      .mockResolvedValueOnce(json({ '.tag': 'file', name: 'x.json' }));
    const provider = createDropboxProvider(auth, fetchMock as unknown as FetchFn, { sleep });
    await provider.writeText('/Readest/x.json', '{}');
    expect(sleep.mock.calls.map((c) => (c as unknown[])[0])).toEqual([3000]);
  });

  test('retries a write that Dropbox refuses as a 409 too_many_write_operations', async () => {
    // WriteError.too_many_write_operations: "Please retry this request."
    const sleep = vi.fn(async () => {});
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        json(
          { error_summary: 'path/too_many_write_operations/..', error: { '.tag': 'path' } },
          409,
        ),
      )
      .mockResolvedValueOnce(json({ '.tag': 'file', name: 'x.json' }));
    const provider = createDropboxProvider(auth, fetchMock as unknown as FetchFn, { sleep });
    await provider.writeText('/Readest/x.json', '{}');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });
});
