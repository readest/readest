// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createProgressThrottle, webDownload, type ProgressPayload } from '@/utils/transfer';

const buildResponse = (
  body: Uint8Array,
  contentLength: string | null,
  ok = true,
  status = 200,
): Response => {
  const headers = new Headers();
  if (contentLength !== null) headers.set('Content-Length', contentLength);
  return new Response(body as unknown as BodyInit, {
    status,
    headers,
    statusText: ok ? 'OK' : 'Err',
  });
};

const originalFetch = globalThis.fetch;

beforeEach(() => {
  vi.useRealTimers();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('webDownload', () => {
  test('reports progress with the byte total when Content-Length is present', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    globalThis.fetch = vi.fn(async () =>
      buildResponse(bytes, String(bytes.length)),
    ) as unknown as typeof fetch;

    const events: ProgressPayload[] = [];
    const result = await webDownload('https://example.test/file', (p) => events.push(p));
    expect(await result.blob.arrayBuffer()).toEqual(bytes.buffer);
    expect(events.length).toBeGreaterThan(0);
    expect(events.at(-1)!.total).toBe(8);
    expect(events.at(-1)!.progress).toBe(8);
  });

  test('does NOT throw when Content-Length is missing — falls back to indeterminate progress (total=0)', async () => {
    // R2 / S3 signed URLs frequently omit Content-Length from CORS-exposed
    // headers. Failing the whole download to protect a progress bar makes
    // replica binaries (fonts, dictionaries) impossible to fetch on web.
    // The contract: still resolve, still feed bytes, just emit indeterminate
    // progress events (total=0). UI callers already guard `total === 0`.
    const bytes = new Uint8Array([10, 20, 30]);
    globalThis.fetch = vi.fn(async () => buildResponse(bytes, null)) as unknown as typeof fetch;

    const events: ProgressPayload[] = [];
    const result = await webDownload('https://example.test/file', (p) => events.push(p));
    expect(await result.blob.arrayBuffer()).toEqual(bytes.buffer);
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((e) => e.total === 0)).toBe(true);
    expect(events.at(-1)!.progress).toBe(3);
  });

  test('falls back to X-Content-Length when present', async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const headers = new Headers();
    headers.set('X-Content-Length', '3');
    globalThis.fetch = vi.fn(
      async () => new Response(bytes as unknown as BodyInit, { status: 200, headers }),
    ) as unknown as typeof fetch;

    const events: ProgressPayload[] = [];
    await webDownload('https://example.test/file', (p) => events.push(p));
    expect(events.at(-1)!.total).toBe(3);
  });

  // The caller keeps the file. A copy in the service worker cache only takes
  // up the origin's storage, and the books of a same-origin OPDS catalog
  // would land there (#8126).
  test('asks for the download not to be stored', async () => {
    const fetchMock = vi.fn(async () => buildResponse(new Uint8Array([1]), '1'));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    await webDownload('https://example.test/file');
    expect((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].cache).toBe('no-store');
  });

  test('rejects with Unauthorized for 401 / 403', async () => {
    globalThis.fetch = vi.fn(
      async () => new Response('', { status: 401 }),
    ) as unknown as typeof fetch;
    await expect(webDownload('https://example.test/file')).rejects.toThrow('Unauthorized');
  });

  test('rejects with DownloadFailed for other non-OK statuses', async () => {
    globalThis.fetch = vi.fn(
      async () => new Response('', { status: 500 }),
    ) as unknown as typeof fetch;
    await expect(webDownload('https://example.test/file')).rejects.toThrow();
  });

  test('completes successfully without a progress handler when Content-Length is missing', async () => {
    const bytes = new Uint8Array([7, 8, 9]);
    globalThis.fetch = vi.fn(async () => buildResponse(bytes, null)) as unknown as typeof fetch;
    const result = await webDownload('https://example.test/file');
    expect(await result.blob.arrayBuffer()).toEqual(bytes.buffer);
  });
});

// A body that delivers `bytes`, then loses the connection.
const droppedBody = (bytes: Uint8Array) => {
  let sent = false;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent) {
        controller.error(new TypeError('network error'));
      } else {
        sent = true;
        controller.enqueue(bytes);
      }
    },
  });
};

const FILE = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);

// The connection drops after the first half of FILE. `resume` answers the
// request that follows.
const mockDroppedDownload = (
  firstHeaders: Record<string, string>,
  resume: (init: RequestInit) => Response,
) => {
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    if (fetchMock.mock.calls.length === 1) {
      return new Response(droppedBody(FILE.slice(0, 4)), {
        status: 200,
        headers: { 'Content-Length': '8', ...firstHeaders },
      });
    }
    return resume(init);
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
};

const download = async (onProgress?: (p: ProgressPayload) => void) => {
  vi.useFakeTimers();
  const pending = webDownload('https://example.test/file', onProgress);
  pending.catch(() => {});
  await vi.runAllTimersAsync();
  return pending;
};

describe('webDownload resume after a lost connection (#8128)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test('continues from the last received byte when the ETag still matches', async () => {
    const fetchMock = mockDroppedDownload(
      { ETag: '"v1"' },
      () =>
        new Response(FILE.slice(4), {
          status: 206,
          headers: { 'Content-Range': 'bytes 4-7/8', ETag: '"v1"' },
        }),
    );
    const events: ProgressPayload[] = [];

    const result = await download((p) => events.push(p));

    expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(FILE);
    const retry = new Headers((fetchMock.mock.calls[1] as [string, RequestInit])[1].headers);
    expect(retry.get('Range')).toBe('bytes=4-');
    expect(retry.get('If-Range')).toBe('"v1"');
    expect(events.at(-1)).toMatchObject({ progress: 8, total: 8 });
  });

  test('uses Last-Modified when there is no ETag', async () => {
    const lastModified = 'Wed, 02 Dec 2026 10:00:00 GMT';
    const fetchMock = mockDroppedDownload(
      { 'Last-Modified': lastModified },
      () =>
        new Response(FILE.slice(4), {
          status: 206,
          headers: { 'Content-Range': 'bytes 4-7/8' },
        }),
    );

    const result = await download();

    expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(FILE);
    const retry = new Headers((fetchMock.mock.calls[1] as [string, RequestInit])[1].headers);
    expect(retry.get('If-Range')).toBe(lastModified);
  });

  test.each([
    ['no validator', {}],
    ['a weak ETag', { ETag: 'W/"v1"' }],
  ])('does not resume with %s', async (_label, headers) => {
    const fetchMock = mockDroppedDownload(headers, () => new Response(FILE));

    await expect(download()).rejects.toThrow('network error');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('starts over when the server answers the resume with the whole file', async () => {
    const changed = new Uint8Array([9, 9, 9, 9, 9, 9, 9, 9, 9]);
    mockDroppedDownload(
      { ETag: '"v1"' },
      () => new Response(changed, { status: 200, headers: { ETag: '"v2"' } }),
    );

    const result = await download();

    expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(changed);
  });

  test.each([
    ['starts at another byte', { 'Content-Range': 'bytes 0-7/8', ETag: '"v1"' }],
    ['belongs to a resource of another size', { 'Content-Range': 'bytes 4-9/10', ETag: '"v1"' }],
    ['stops before the end', { 'Content-Range': 'bytes 4-5/8', ETag: '"v1"' }],
    ['carries another ETag', { 'Content-Range': 'bytes 4-7/8', ETag: '"v2"' }],
  ])('rejects a resumed range that %s', async (_label, headers) => {
    mockDroppedDownload(
      { ETag: '"v1"' },
      () => new Response(FILE.slice(4), { status: 206, headers }),
    );

    await expect(download()).rejects.toThrow('File download failed');
  });

  test('gives up after three failed resumes', async () => {
    const fetchMock = mockDroppedDownload({ ETag: '"v1"' }, () => {
      throw new TypeError('Failed to fetch');
    });

    await expect(download()).rejects.toThrow('Failed to fetch');
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  // WebKit ends a body cut off by a dropped connection as if it were whole.
  test('resumes a body that ends before its declared length', async () => {
    const fetchMock = vi.fn(async () =>
      fetchMock.mock.calls.length === 1
        ? new Response(FILE.slice(0, 4), {
            headers: { 'X-Content-Length': '8', ETag: '"v1"' },
          })
        : new Response(FILE.slice(4), {
            status: 206,
            headers: { 'Content-Range': 'bytes 4-7/8', ETag: '"v1"' },
          }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await download();

    expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(FILE);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

type FakeEntry = { chunks: BlobPart[]; lastModified: number; writers: number };

// A fake origin private file system: one `downloads` directory whose
// writables commit on close(), as browsers do. A writable holds its file until
// it closes, or until a moment after its abort resolves, as in Chromium (#8480).
const mockOPFS = ({ leftovers = {} as Record<string, number>, writable = true } = {}) => {
  const files = new Map<string, FakeEntry>(
    Object.entries(leftovers).map(([name, lastModified]) => [
      name,
      { chunks: [], lastModified, writers: 0 },
    ]),
  );
  const fileHandle = (name: string) => {
    const entry = files.get(name)!;
    return {
      kind: 'file',
      getFile: async () => new File(entry.chunks, name, { lastModified: entry.lastModified }),
      ...(writable && {
        createWritable: async () => {
          let pending: BlobPart[] = [];
          entry.writers++;
          return {
            write: async (chunk: Uint8Array) => void pending.push(chunk.slice()),
            truncate: async () => void (pending = []),
            close: async () => {
              entry.chunks = pending;
              entry.lastModified = Date.now();
              entry.writers--;
            },
            abort: async () => void setTimeout(() => entry.writers--, 10),
          };
        },
      }),
    };
  };
  const dir = {
    getFileHandle: async (name: string) => {
      if (!files.has(name)) files.set(name, { chunks: [], lastModified: Date.now(), writers: 0 });
      return fileHandle(name);
    },
    removeEntry: async (name: string) => {
      if (files.get(name)?.writers) {
        throw new DOMException('The file is in use.', 'NoModificationAllowedError');
      }
      files.delete(name);
    },
    entries: async function* () {
      for (const name of [...files.keys()]) yield [name, fileHandle(name)] as const;
    },
  };
  vi.stubGlobal('navigator', {
    storage: { getDirectory: async () => ({ getDirectoryHandle: async () => dir }) },
  });
  return files;
};

describe('webDownload into temporary browser storage (#8128)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  test('writes the body to a temporary file and removes it on dispose', async () => {
    const files = mockOPFS();
    globalThis.fetch = vi.fn(async () => buildResponse(FILE, '8')) as unknown as typeof fetch;

    const result = await webDownload('https://example.test/file');

    expect(files.size).toBe(1);
    const [entry] = [...files.values()];
    expect(new Uint8Array(await new Blob(entry!.chunks).arrayBuffer())).toEqual(FILE);
    expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(FILE);
    await result.dispose();
    expect(files.size).toBe(0);
  });

  test('restarts the temporary file when the resume returns the whole file', async () => {
    const files = mockOPFS();
    mockDroppedDownload({ ETag: '"v1"' }, () => new Response(FILE, { status: 200 }));

    const result = await download();

    const [entry] = [...files.values()];
    expect(new Uint8Array(await new Blob(entry!.chunks).arrayBuffer())).toEqual(FILE);
    await result.dispose();
  });

  test('removes the temporary file when the download fails', async () => {
    const files = mockOPFS();
    mockDroppedDownload({}, () => new Response(FILE));

    await expect(download()).rejects.toThrow('network error');
    expect(files.size).toBe(0);
  });

  test('clears temporary files an earlier session left behind', async () => {
    const dayAgo = Date.now() - 25 * 60 * 60 * 1000;
    const files = mockOPFS({ leftovers: { stale: dayAgo, recent: Date.now() } });
    globalThis.fetch = vi.fn(async () => buildResponse(FILE, '8')) as unknown as typeof fetch;

    const result = await webDownload('https://example.test/file');

    expect(files.has('stale')).toBe(false);
    expect(files.has('recent')).toBe(true);
    await result.dispose();
  });

  test('keeps the body in memory when the browser cannot write the file', async () => {
    const files = mockOPFS({ writable: false });
    globalThis.fetch = vi.fn(async () => buildResponse(FILE, '8')) as unknown as typeof fetch;

    const result = await webDownload('https://example.test/file');

    expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(FILE);
    expect(files.size).toBe(0);
  });
});

describe('createProgressThrottle', () => {
  const p = (progress: number, transferSpeed = progress): ProgressPayload => ({
    progress,
    total: 100,
    transferSpeed,
  });

  test('coalesces a burst to a leading and a single trailing emission (READEST-2)', () => {
    vi.useFakeTimers();
    const emit = vi.fn();
    const throttle = createProgressThrottle(emit, 100);

    // A dense synchronous burst (as buffered stream chunks produce).
    for (let i = 1; i <= 50; i++) throttle.push(p(i));

    // Leading edge fires once with the first payload; the other 49 coalesce.
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenLastCalledWith(p(1));

    // Trailing edge fires after the interval with the latest payload only.
    vi.advanceTimersByTime(100);
    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit).toHaveBeenLastCalledWith(p(50));

    vi.useRealTimers();
  });

  test('flush emits the pending payload immediately', () => {
    vi.useFakeTimers();
    const emit = vi.fn();
    const throttle = createProgressThrottle(emit, 100);
    throttle.push(p(1)); // leading fires
    throttle.push(p(2)); // throttled -> pending
    emit.mockClear();

    throttle.flush();

    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenLastCalledWith(p(2));
    vi.useRealTimers();
  });

  test('cancel drops the pending payload and its trailing timer', () => {
    vi.useFakeTimers();
    const emit = vi.fn();
    const throttle = createProgressThrottle(emit, 100);
    throttle.push(p(1)); // leading fires
    throttle.push(p(2)); // throttled -> pending
    emit.mockClear();

    throttle.cancel();
    vi.advanceTimersByTime(500);

    expect(emit).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
