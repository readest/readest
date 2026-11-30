import { afterEach, expect, test, vi } from 'vitest';

import { downloadOPDSFile } from '@/services/opds/download';

const url = 'https://catalog.example/book.epub';
const download = (request: RequestInit = {}, allowResume = true) =>
  downloadOPDSFile(url, request, undefined, allowResume);

const stubStorage = (writableAvailable = true) => {
  const contents: number[] = [];
  let position = 0;
  const writable = {
    write: vi.fn(async (chunk: Uint8Array) => {
      contents.splice(position, chunk.length, ...chunk);
      position += chunk.length;
    }),
    truncate: vi.fn(async (size: number) => {
      contents.length = size;
    }),
    seek: vi.fn(async (offset: number) => {
      position = offset;
    }),
    close: vi.fn(async () => {}),
    abort: vi.fn(async () => {}),
  };
  const removeEntry = vi.fn(async (_name: string) => {});
  const getFileHandle = vi.fn(async (name: string, _options: { create: boolean }) => ({
    createWritable: writableAvailable ? async () => writable : undefined,
    getFile: async () => new File([Uint8Array.from(contents)], name),
  }));
  vi.stubGlobal('navigator', {
    storage: { getDirectory: async () => ({ getFileHandle, removeEntry }) },
  });
  return { writable, removeEntry, getFileHandle };
};

const interruptedResponse = (etag = '"v1"') => {
  let first = true;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (first) controller.enqueue(Uint8Array.of(1, 2, 3, 4));
      else controller.error(new TypeError('Connection closed'));
      first = false;
    },
  });
  return new Response(body, {
    headers: {
      'Content-Length': '8',
      ETag: etag,
      'Content-Disposition': 'attachment; filename="book.epub"',
    },
  });
};

const rangeResponse = (contentRange = 'bytes 4-7/8', etag = '"v1"') =>
  new Response(Uint8Array.of(5, 6, 7, 8), {
    status: 206,
    headers: { 'Content-Range': contentRange, ETag: etag },
  });

afterEach(() => vi.unstubAllGlobals());

test('writes each response chunk to a temporary file and joins a validated tail', async () => {
  const { writable, removeEntry, getFileHandle } = stubStorage();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(interruptedResponse())
    .mockResolvedValueOnce(rangeResponse());
  vi.stubGlobal('fetch', fetch);
  const result = await download({ headers: { Authorization: 'test-auth' } });

  expect(new Headers(fetch.mock.calls[1]?.[1]?.headers)).toEqual(
    new Headers({
      Authorization: 'test-auth',
      'If-Range': '"v1"',
      Range: 'bytes=4-',
    }),
  );
  expect(writable.write.mock.calls.map(([chunk]) => [...chunk])).toEqual([
    [1, 2, 3, 4],
    [5, 6, 7, 8],
  ]);
  expect([...new Uint8Array(await result.blob.arrayBuffer())]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(result.headers['content-disposition']).toBe('attachment; filename="book.epub"');
  expect(removeEntry).not.toHaveBeenCalled();
  await result.release();
  expect(removeEntry).toHaveBeenCalledWith(getFileHandle.mock.calls[0]?.[0]);
});

test('replaces the partial file when the server sends a complete new version', async () => {
  const { writable } = stubStorage();
  vi.stubGlobal(
    'fetch',
    vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(interruptedResponse())
      .mockResolvedValueOnce(
        new Response(Uint8Array.of(9, 7), {
          headers: { 'Content-Length': '2', ETag: '"v2"' },
        }),
      ),
  );

  const result = await download();
  expect(writable.truncate).toHaveBeenCalledWith(0);
  expect([...new Uint8Array(await result.blob.arrayBuffer())]).toEqual([9, 7]);
  await result.release();
});

test.each([
  ['bytes 3-7/8', '"v1"'],
  ['bytes 4-6/8', '"v1"'],
  ['bytes 4-7/9', '"v1"'],
  ['bytes 4-7/8', '"v2"'],
])('discards an incompatible partial response (%s, %s)', async (range, etag) => {
  const { writable, removeEntry } = stubStorage();
  vi.stubGlobal(
    'fetch',
    vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(interruptedResponse())
      .mockResolvedValueOnce(rangeResponse(range, etag)),
  );
  await expect(download()).rejects.toThrow('Invalid OPDS download range');
  expect(writable.write).toHaveBeenCalledOnce();
  expect(writable.close).not.toHaveBeenCalled();
  expect(removeEntry).toHaveBeenCalledOnce();
});

test.each([
  { etag: 'W/"v1"', allowResume: true },
  { etag: '"v1"', allowResume: false },
])('discards an interruption without a reliable validator ($etag, $allowResume)', async ({
  etag,
  allowResume,
}) => {
  const { writable, removeEntry } = stubStorage();
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(interruptedResponse(etag));
  vi.stubGlobal('fetch', fetch);

  await expect(download({}, allowResume)).rejects.toThrow('OPDS download was interrupted');
  expect(fetch).toHaveBeenCalledOnce();
  expect(writable.abort).toHaveBeenCalledOnce();
  expect(removeEntry).toHaveBeenCalledOnce();
});

test('cancels during transfer, deletes partial bytes and starts the next download from scratch', async () => {
  const { writable, removeEntry, getFileHandle } = stubStorage();
  const controller = new AbortController();
  const cancellation = new DOMException('Canceled test download', 'AbortError');
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementationOnce(
      async (_url, request) =>
        new Response(
          new ReadableStream({
            start(stream) {
              stream.enqueue(Uint8Array.of(1, 2, 3, 4));
              request?.signal?.addEventListener('abort', () =>
                stream.error(request.signal?.reason),
              );
            },
          }),
          { headers: { 'Content-Length': '8', ETag: '"v1"' } },
        ),
    )
    .mockResolvedValueOnce(new Response(Uint8Array.of(7, 6, 5, 4)));
  vi.stubGlobal('fetch', fetch);

  await expect(
    downloadOPDSFile(
      url,
      { signal: controller.signal },
      () => controller.abort(cancellation),
      true,
    ),
  ).rejects.toBe(cancellation);
  expect(fetch).toHaveBeenCalledOnce();
  expect(writable.abort).toHaveBeenCalledOnce();
  expect(removeEntry).toHaveBeenCalledOnce();
  const result = await download();
  expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).has('Range')).toBe(false);
  expect(getFileHandle.mock.calls[1]?.[0]).not.toBe(getFileHandle.mock.calls[0]?.[0]);
  await result.release();
});

test('falls back to a Blob when the browser cannot write to a temporary file', async () => {
  const { writable, removeEntry } = stubStorage(false);
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(Uint8Array.of(1, 2), {
        headers: { 'X-Content-Length': '1', 'Content-Type': 'application/epub+zip' },
      }),
    ),
  );

  const result = await download();
  expect(result.blob.size).toBe(2);
  expect(writable.write).not.toHaveBeenCalled();
  expect(removeEntry).toHaveBeenCalledOnce();
  await result.release();
});
