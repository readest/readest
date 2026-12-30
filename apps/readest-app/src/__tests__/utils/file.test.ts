// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NativeFile, RemoteFile } from '@/utils/file';
import { partialMD5 } from '@/utils/md5';

const openMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/plugin-fs', () => ({ open: openMock, SeekMode: { Start: 0 } }));

it('releases the native metadata handle before sharing independent range reads', async () => {
  const bytes = new Uint8Array(
    await readFile(new URL('../fixtures/data/sample-alice.epub', import.meta.url)),
  );
  const closed = vi.fn();
  openMock.mockImplementation(async () => {
    let position = 0;
    return {
      stat: async () => ({ size: bytes.length, mtime: null }),
      seek: async (offset: number) => (position = offset),
      // A read can return fewer bytes than asked for, as on a pipe.
      read: async (buffer: Uint8Array) => {
        const read = Math.min(buffer.length, 64 * 1024, bytes.length - position);
        buffer.set(bytes.subarray(position, position + read));
        position += read;
        return read || null;
      },
      close: async () => {
        await setImmediate();
        closed();
      },
    };
  });
  const file = await new NativeFile('/books/alice.epub').open();
  expect(closed).toHaveBeenCalledOnce();
  openMock.mockClear();
  const header = () => file.slice(0, 5).arrayBuffer();
  const [first, second, hash] = await Promise.all([header(), header(), partialMD5(file)]);
  structuredClone(first, { transfer: [first] });

  expect(second.byteLength).toBe(5);
  expect(new Uint8Array(second)).toEqual(bytes.subarray(0, 5));
  expect(hash).toBe(await partialMD5(new File([bytes], 'alice.epub')));
  expect(openMock).toHaveBeenCalledTimes(1);
  await file.close();
  expect(closed).toHaveBeenCalledTimes(2);
});

it.each([
  [Infinity, 2],
  [64 * 1024, 3],
])('shares EPUB reads with a %s byte limit and keeps transferred slices independent', async (limit, requests) => {
  const bytes = await readFile(new URL('../fixtures/data/sample-alice.epub', import.meta.url));
  const book = new File([new Uint8Array(bytes)], 'alice.epub');
  const { file, fetcher } = await openRemoteBook(book, limit);
  const header = () => file.slice(0, 5).arrayBuffer();
  const [first, second, hash] = await Promise.all([header(), header(), partialMD5(file)]);
  structuredClone(first, { transfer: [first] });

  expect(new Uint8Array(second)).toEqual(new Uint8Array(bytes.subarray(0, 5)));
  expect(hash).toBe(await partialMD5(book));
  expect(fetcher).toHaveBeenCalledTimes(requests);
});

async function openRemoteBook(book: File, limit: number) {
  const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const range = new Headers(init?.headers).get('Range');
    if (!range) return new Response(null, { headers: { 'Content-Length': String(book.size) } });
    const [from, to] = range.slice(6).split('-').map(Number) as [number, number];
    const end = Math.min(to + 1, from + limit);
    return new Response(book.slice(from, end), {
      status: 206,
      headers: { 'Content-Range': 'bytes ' + from + '-' + (end - 1) + '/' + book.size },
    });
  });
  const file = await new RemoteFile(
    `https://example.test/${book.name}`,
    book.name,
    '',
    0,
    fetcher,
  ).open();
  fetcher.mockClear();
  return { file, fetcher };
}

it.each([
  [Infinity, 3],
  [64 * 1024, 42],
])('streams the entire MOBI with a response limit of %s bytes', async (limit, requests) => {
  const bytes = await readFile(new URL('../fixtures/data/sample-war-peace.mobi', import.meta.url));
  const book = new File([new Uint8Array(bytes)], 'war-peace.mobi');
  const { file, fetcher } = await openRemoteBook(book, limit);
  const data = await new Response(file.stream()).arrayBuffer();
  expect(Buffer.from(data).equals(bytes)).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(requests);

  fetcher.mockResolvedValueOnce(new Response(null, { status: 206 }));
  await expect(file.stream().getReader().read()).rejects.toThrow('Unexpected end of file');
});

it('accepts a full response only at the start of a book stream', async () => {
  const bytes = await readFile(new URL('../fixtures/data/sample-war-peace.mobi', import.meta.url));
  const book = new File([new Uint8Array(bytes)], 'war-peace.mobi');
  const { file, fetcher } = await openRemoteBook(book, Infinity);
  const read = async () => {
    const data = await new Response(file.stream()).arrayBuffer();
    return Buffer.from(data).equals(bytes);
  };
  fetcher.mockResolvedValueOnce(new Response(book));
  expect(await read()).toBe(true);

  fetcher.mockResolvedValueOnce(new Response(book.slice(0, 1024), { status: 206 }));
  fetcher.mockResolvedValueOnce(new Response(book));
  await expect(read()).rejects.toThrow('Range response too long');
});

// RemoteFile.fromNativePath serves a local file through the `rangefile` custom
// URI scheme, carrying the byte range in the URL query (?start=&end=) rather
// than a `Range` header — because Android's WebView re-applies a `Range`
// header's offset to intercepted bodies and corrupts non-zero-start reads.
describe('RemoteFile.fromNativePath (rangefile query-range scheme)', () => {
  const path = '/data/user/0/com.bilingify.readest/cache/堂吉诃德（译文名著典藏）.mobi';
  const TOTAL = 10371956;
  let calls: Array<{ url: string; init?: RequestInit }>;
  let data: Uint8Array;

  beforeEach(() => {
    calls = [];
    data = new Uint8Array(8192);
    for (let i = 0; i < data.length; i++) data[i] = i & 0xff;
    globalThis.fetch = vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      const u = new URL(url);
      const start = Number(u.searchParams.get('start') ?? 0);
      const end = Number(u.searchParams.get('end') ?? 0);
      const body = data.slice(start, Math.min(end + 1, data.length));
      return {
        ok: true,
        status: 200,
        headers: new Headers({
          'X-Total-Size': String(TOTAL),
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(body.length),
        }),
        arrayBuffer: async () =>
          body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
      } as unknown as Response;
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const noRangeHeader = () =>
    calls.every((c) => {
      const h = c.init?.headers as Record<string, string> | undefined;
      return !h || !Object.keys(h).some((k) => k.toLowerCase() === 'range');
    });

  it('builds a rangefile.localhost URL with the path percent-encoded in the query', () => {
    const f = RemoteFile.fromNativePath(path, 'book.mobi');
    expect(f.url).toBe(`http://rangefile.localhost/?path=${encodeURIComponent(path)}`);
    expect(f.name).toBe('book.mobi');
  });

  it('open() reads the size from X-Total-Size and sends NO Range header', async () => {
    const f = await RemoteFile.fromNativePath(path).open();
    expect(f.size).toBe(TOTAL);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain('start=0');
    expect(calls[0]!.url).toContain('end=0');
    expect(noRangeHeader()).toBe(true);
  });

  it('open() closes the response it only took the size from', async () => {
    const cancel = vi.fn();
    globalThis.fetch = vi.fn(
      async () =>
        new Response(new ReadableStream({ cancel }), { headers: { 'X-Total-Size': '7' } }),
    ) as unknown as typeof fetch;
    const f = await RemoteFile.fromNativePath(path).open();
    expect(f.size).toBe(7);
    // Left open, each one holds a file of the web view, which can have 1024 on Linux.
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('fetchRangePart() carries the range in the query, not a Range header', async () => {
    const f = await RemoteFile.fromNativePath(path).open();
    calls.length = 0;
    const buf = await f.fetchRangePart(1024, 2047);
    expect(buf.byteLength).toBe(1024);
    expect(calls).toHaveLength(1);
    const u = new URL(calls[0]!.url);
    expect(u.searchParams.get('start')).toBe('1024');
    expect(u.searchParams.get('end')).toBe('2047');
    expect(noRangeHeader()).toBe(true);
    // bytes must be the real [1024,2047] slice (proves no offset re-application)
    expect(new Uint8Array(buf)[0]).toBe(1024 & 0xff);
  });

  it('slice().arrayBuffer() returns the correct bytes for a non-zero offset', async () => {
    const f = await RemoteFile.fromNativePath(path).open();
    const buf = await f.slice(2000, 2010).arrayBuffer(); // [2000, 2010)
    expect(buf.byteLength).toBe(10);
    expect(new Uint8Array(buf)[0]).toBe(2000 & 0xff);
    expect(noRangeHeader()).toBe(true);
  });
});

// readest#5918: a cached chunk covers [chunkStart, chunkStart + byteLength - 1].
// The cache-hit test used to accept an inclusive `end` one byte past that, and
// `ArrayBuffer.slice` clamps instead of throwing — so the caller got a buffer
// one byte short with no error. A short PalmDOC record read corrupts every
// byte offset after it in a MOBI/AZW3 book.
describe('RemoteFile chunk cache', () => {
  const TOTAL = 1024 * 1024;
  let data: Uint8Array;

  beforeEach(() => {
    data = new Uint8Array(TOTAL);
    for (let i = 0; i < data.length; i++) data[i] = (i * 31 + 7) & 0xff;
    globalThis.fetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const range = headers['Range'];
      if (!range) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-length': String(TOTAL) }),
          arrayBuffer: async () => data.buffer.slice(0),
        } as unknown as Response;
      }
      const [, s, e] = /bytes=(\d+)-(\d+)/.exec(range)!;
      const body = data.slice(Number(s), Math.min(Number(e) + 1, TOTAL));
      return {
        ok: true,
        status: 206,
        headers: new Headers({ 'content-range': `bytes ${s}-${e}/${TOTAL}` }),
        arrayBuffer: async () =>
          body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
      } as unknown as Response;
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('never serves fewer bytes than requested from a cached chunk', async () => {
    const f = new RemoteFile('http://example.test/book.azw3', 'book.azw3');
    f._open_with_head = async () => {
      Object.defineProperty(f, 'size', { value: TOTAL, configurable: true });
      return f;
    };
    Object.defineProperty(f, 'size', { value: TOTAL, configurable: true });

    // Seed a chunk: a small read caches [start - 1024, start + 131071].
    const seedStart = 200_000;
    await f.slice(seedStart, seedStart + 4096).arrayBuffer();
    const chunkStart = seedStart - 1024;
    const bufferSize = 1024 * 129;

    // Request a window whose last byte sits exactly one past the cached chunk.
    const start = chunkStart + 127_000;
    const endExclusive = chunkStart + bufferSize + 1;
    const got = new Uint8Array(await f.slice(start, endExclusive).arrayBuffer());

    expect(got.length).toBe(endExclusive - start);
    expect(Array.from(got)).toEqual(Array.from(data.subarray(start, endExclusive)));
  });
});

describe('RemoteFile fetcher injection', () => {
  const url = 'http://abs.local/api/items/i1/ebook?token=t1';

  const makeFetcher = () => {
    const calls: Array<{ self: unknown; input: unknown; init?: RequestInit }> = [];
    // A plain function (not vi.fn) so the `this` it observes is exactly what
    // RemoteFile invoked it with.
    const fetcher = async function (this: unknown, input: unknown, init?: RequestInit) {
      calls.push({ self: this, input, init });
      const range = (init?.headers as Record<string, string> | undefined)?.['Range'];
      const body = new Uint8Array(range ? 4 : 0);
      return {
        ok: true,
        status: range ? 206 : 200,
        headers: new Headers({
          'Content-Length': '4096',
          'Content-Range': range ? 'bytes 0-3/4096' : '',
          'Content-Type': 'application/epub+zip',
        }),
        arrayBuffer: async () => body.buffer,
      } as unknown as Response;
    } as unknown as typeof fetch;
    return { fetcher, calls };
  };

  it('opens and reads ranges through the injected fetcher', async () => {
    const { fetcher, calls } = makeFetcher();
    const file = new RemoteFile(url, 'book.epub', '', 0, fetcher);
    await file.open();
    expect(file.size).toBe(4096);
    await file.fetchRangePart(0, 3);
    expect(calls.map((c) => c.input)).toEqual([url, url]);
    expect(calls[0]!.init).toEqual({ method: 'HEAD' });
    expect(calls[1]!.init?.headers).toEqual({ Range: 'bytes=0-3' });
  });

  it('calls the fetcher unbound so a native window.fetch default is not an illegal invocation', async () => {
    const { fetcher, calls } = makeFetcher();
    const file = new RemoteFile(url, 'book.epub', '', 0, fetcher);
    await file.open();
    await file.fetchRangePart(0, 3);
    // Chromium/WebKit throw "Illegal invocation" when window.fetch runs with a
    // non-Window `this`, which is exactly what `this.#fetch(...)` passes.
    expect(calls.map((c) => c.self)).toEqual([undefined, undefined]);
  });
});

describe('RemoteFile multi-chunk fetchRange', () => {
  it('keeps chunk order and caps in-flight requests when responses resolve out of order', async () => {
    const SIZE = 10 * 1024 * 1000;
    let inFlight = 0;
    let maxInFlight = 0;
    const fetcher = (async (_input: unknown, init?: RequestInit) => {
      const range = (init?.headers as Record<string, string> | undefined)?.['Range'];
      if (!range) {
        return { ok: true, headers: new Headers({ 'Content-Length': String(SIZE) }) } as Response;
      }
      const [start, end] = range.replace('bytes=', '').split('-').map(Number) as [number, number];
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      // Later chunks resolve first.
      await new Promise((r) => setTimeout(r, (SIZE - start) / 1024 / 1000));
      inFlight--;
      const body = new Uint8Array(end - start + 1);
      for (let i = 0; i < body.length; i++) body[i] = (start + i) & 0xff;
      return { ok: true, arrayBuffer: async () => body.buffer } as unknown as Response;
    }) as unknown as typeof fetch;

    const file = await new RemoteFile(
      'http://example.test/book.epub',
      'book.epub',
      '',
      0,
      fetcher,
    ).open();
    const start = 100;
    const end = SIZE - 100;
    const bytes = new Uint8Array(await file.fetchRange(start, end));

    expect(bytes.length).toBe(end - start + 1);
    expect(bytes.every((b, i) => b === ((start + i) & 0xff))).toBe(true);
    expect(maxInFlight).toBe(RemoteFile.MAX_PARALLEL_RANGE_FETCHES);
  });
});

it('closes failed and cancelled native streams and reads the whole book on retry', async () => {
  const bytes = await readFile(new URL('../fixtures/data/sample-alice.txt', import.meta.url));
  openMock.mockResolvedValueOnce({ stat: async () => ({ size: bytes.length }), close: vi.fn() });
  const file = await new NativeFile('alice.txt').open();
  const error = new Error('read failed');
  const close = vi.fn();
  let offset = 0;
  const read = vi
    .fn(async (buffer: Uint8Array) => {
      const chunk = bytes.subarray(offset, offset + 64 * 1024);
      buffer.set(chunk);
      offset += chunk.length;
      return chunk.length;
    })
    .mockRejectedValueOnce(error);
  const handle = { read, close, seek: vi.fn() };

  openMock.mockResolvedValueOnce(handle);
  await expect(file.stream().getReader().read()).rejects.toBe(error);
  expect(close).toHaveBeenCalledOnce();

  const started = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<typeof handle>();
  openMock.mockImplementationOnce(() => {
    started.resolve();
    return pending.promise;
  });
  const reader = file.stream().getReader();
  await started.promise;
  const cancelled = reader.cancel();
  pending.resolve(handle);
  await cancelled;
  expect(read).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledTimes(2);

  openMock.mockResolvedValueOnce(handle);
  const retry = await new Response(file.stream()).arrayBuffer();
  expect(Buffer.from(retry).equals(bytes)).toBe(true);
  expect(handle.seek).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(3);
  await file.close();
});
