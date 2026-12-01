import { afterEach, expect, test, vi } from 'vitest';
import { downloadOpdsWebFile } from '@/services/opds/download';

const url = 'https://readest.example/catalog/book.cbz';
const request = { mode: 'same-origin', credentials: 'omit' } as const;

const stubFile = (canWrite = true) => {
  let contents: number[] = [];
  const writable = {
    write: vi.fn(async (chunk: Uint8Array) => {
      contents.push(...chunk);
    }),
    truncate: vi.fn(async (size: number) => {
      contents = contents.slice(0, size);
    }),
    seek: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    abort: vi.fn(async () => {}),
  };
  const getFileHandle = vi.fn(async (name: string) => ({
    createWritable: canWrite ? async () => writable : undefined,
    getFile: async () => new File([Uint8Array.from(contents)], name),
  }));
  const removeEntry = vi.fn(async () => {});
  vi.stubGlobal('navigator', {
    storage: { getDirectory: async () => ({ getFileHandle, removeEntry }) },
  });
  return { getFileHandle, removeEntry, writable };
};

const interruptedResponse = (etag = '"version-1"') => {
  let first = true;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (first) controller.enqueue(Uint8Array.of(1, 2));
        else controller.error(new Error('Connection closed'));
        first = false;
      },
    }),
    { headers: { 'Content-Length': '4', ETag: etag } },
  );
};

afterEach(() => vi.unstubAllGlobals());

test('writes the original bytes and a validated tail using the same request policy', async () => {
  const { getFileHandle, removeEntry, writable } = stubFile();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(interruptedResponse())
    .mockResolvedValueOnce(
      new Response(Uint8Array.of(3, 4), {
        status: 206,
        headers: { 'Content-Range': 'bytes 2-3/4', ETag: '"version-1"' },
      }),
    );
  vi.stubGlobal('fetch', fetch);

  const download = (await downloadOpdsWebFile(url, {
    request,
    headers: { Authorization: 'fixture-token' },
  }))!;
  expect(fetch.mock.calls[1]?.[1]).toMatchObject({ ...request, cache: 'no-store' });
  expect(new Headers(fetch.mock.calls[1]?.[1]?.headers)).toEqual(
    new Headers({ Authorization: 'fixture-token', Range: 'bytes=2-', 'If-Range': '"version-1"' }),
  );
  expect(writable.write.mock.calls.map(([chunk]) => [...chunk])).toEqual([
    [1, 2],
    [3, 4],
  ]);
  expect([...new Uint8Array(await download.file.arrayBuffer())]).toEqual([1, 2, 3, 4]);
  expect(removeEntry).not.toHaveBeenCalled();
  await download.release();
  expect(removeEntry).toHaveBeenCalledExactlyOnceWith(getFileHandle.mock.calls[0]?.[0]);
});

test('replaces the partial file when the server sends a whole new version', async () => {
  const { writable } = stubFile();
  vi.stubGlobal(
    'fetch',
    vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(interruptedResponse())
      .mockResolvedValueOnce(
        new Response(Uint8Array.of(8, 9), { headers: { ETag: '"version-2"' } }),
      ),
  );

  const download = (await downloadOpdsWebFile(url, { request }))!;
  expect(writable.truncate).toHaveBeenCalledWith(0);
  expect([...new Uint8Array(await download.file.arrayBuffer())]).toEqual([8, 9]);
  await download.release();
});

test.each([
  ['bytes 1-3/4', '"version-1"'],
  ['bytes 2-3/5', '"version-1"'],
  ['bytes 2-3/4', '"version-2"'],
])('discards the download when the range or revision differs (%s, %s)', async (range, etag) => {
  const { removeEntry, writable } = stubFile();
  vi.stubGlobal(
    'fetch',
    vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(interruptedResponse())
      .mockResolvedValueOnce(
        new Response(Uint8Array.of(3, 4), {
          status: 206,
          headers: { 'Content-Range': range, ETag: etag },
        }),
      ),
  );

  await expect(downloadOpdsWebFile(url, { request })).rejects.toThrow();
  expect(writable.write).toHaveBeenCalledOnce();
  expect(writable.abort).toHaveBeenCalledOnce();
  expect(removeEntry).toHaveBeenCalledOnce();
});

test('does not resume a download with a weak validator', async () => {
  const { removeEntry } = stubFile();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(interruptedResponse('W/"version-1"'));
  vi.stubGlobal('fetch', fetch);

  await expect(downloadOpdsWebFile(url, { request })).rejects.toThrow('Connection closed');
  expect(fetch).toHaveBeenCalledOnce();
  expect(removeEntry).toHaveBeenCalledOnce();
});

test('discards temporary bytes and does not resume when a transfer is cancelled', async () => {
  const { removeEntry, writable } = stubFile();
  const controller = new AbortController();
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(interruptedResponse());
  vi.stubGlobal('fetch', fetch);

  await expect(
    downloadOpdsWebFile(url, {
      request: { ...request, signal: controller.signal },
      onProgress: () => controller.abort(),
    }),
  ).rejects.toHaveProperty('name', 'AbortError');
  expect(fetch).toHaveBeenCalledOnce();
  expect(writable.abort).toHaveBeenCalledOnce();
  expect(removeEntry).toHaveBeenCalledOnce();
});

test('lets the established browser fallback fetch when OPFS cannot create a writable', async () => {
  const { removeEntry, writable } = stubFile(false);
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);

  await expect(downloadOpdsWebFile(url, { request })).resolves.toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
  expect(writable.write).not.toHaveBeenCalled();
  expect(removeEntry).toHaveBeenCalledOnce();
});
