import { afterEach, expect, test, vi } from 'vitest';
import { downloadOpdsWebFile } from '@/services/opds/download';

const url = 'https://readest.example/catalog/book.cbz';
const resumable = { allowResume: true };

const withResponseUrl = (response: Response, responseUrl = url) =>
  Object.defineProperty(response, 'url', { value: responseUrl });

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
  vi.stubGlobal('location', new URL(url));
  return { getFileHandle, removeEntry, writable };
};

const interruptedResponse = (etag = '"version-1"', responseUrl = url) => {
  let first = true;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (first) controller.enqueue(Uint8Array.of(1, 2));
        else controller.error(new Error('Connection closed'));
        first = false;
      },
    }),
    { headers: { 'Content-Length': '4', ETag: etag } },
  );
  return withResponseUrl(response, responseUrl);
};

afterEach(() => vi.unstubAllGlobals());

test('appends a validated same-origin tail without URL.canParse', async () => {
  const { getFileHandle, removeEntry, writable } = stubFile();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(interruptedResponse())
    .mockResolvedValueOnce(
      withResponseUrl(
        new Response(Uint8Array.of(3, 4), {
          status: 206,
          headers: { 'Content-Range': 'bytes 2-3/4', ETag: '"version-1"' },
        }),
      ),
    );
  vi.stubGlobal('fetch', fetch);
  const PlatformURL = URL;
  vi.stubGlobal('URL', function (...args: ConstructorParameters<typeof URL>) {
    return new PlatformURL(...args);
  });

  const download = (await downloadOpdsWebFile(url, {
    ...resumable,
    headers: { Authorization: 'fixture-token' },
  }))!;
  expect(fetch.mock.calls[0]?.[1]).not.toHaveProperty('mode');
  expect(fetch.mock.calls[0]?.[1]).not.toHaveProperty('credentials');
  expect(fetch.mock.calls[1]?.[1]).toMatchObject({ mode: 'same-origin', cache: 'no-store' });
  expect(fetch.mock.calls[1]?.[1]).not.toHaveProperty('credentials');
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

  const download = (await downloadOpdsWebFile(url, resumable))!;
  expect(writable.truncate).toHaveBeenCalledWith(0);
  expect([...new Uint8Array(await download.file.arrayBuffer())]).toEqual([8, 9]);
  await download.release();
});

test.each([
  ['range start', 'bytes 1-3/4', '"version-1"', url],
  ['file size', 'bytes 2-3/5', '"version-1"', url],
  ['revision', 'bytes 2-3/4', '"version-2"', url],
  ['effective URL', 'bytes 2-3/4', '"version-1"', url + '?replacement'],
])('discards the download when the %s differs', async (_, range, etag, responseUrl) => {
  const { removeEntry, writable } = stubFile();
  vi.stubGlobal(
    'fetch',
    vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(interruptedResponse())
      .mockResolvedValueOnce(
        withResponseUrl(
          new Response(Uint8Array.of(3, 4), {
            status: 206,
            headers: { 'Content-Range': range, ETag: etag },
          }),
          responseUrl,
        ),
      ),
  );

  await expect(downloadOpdsWebFile(url, resumable)).rejects.toThrow();
  expect(writable.write).toHaveBeenCalledOnce();
  expect(writable.abort).toHaveBeenCalledOnce();
  expect(removeEntry).toHaveBeenCalledOnce();
});

test.each([
  ['proxy route', {}, url, url],
  ['foreign request', resumable, 'https://elsewhere.example/book.cbz', url],
  ['foreign response', resumable, url, 'https://elsewhere.example/book.cbz'],
] as const)('does not resume a %s', async (_, options, requestUrl, responseUrl) => {
  const { removeEntry } = stubFile();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(interruptedResponse('"version-1"', responseUrl));
  vi.stubGlobal('fetch', fetch);

  await expect(downloadOpdsWebFile(requestUrl, options)).rejects.toThrow('Connection closed');
  expect(fetch).toHaveBeenCalledOnce();
  expect(removeEntry).toHaveBeenCalledOnce();
});

test('does not resume a download with a weak validator', async () => {
  const { removeEntry } = stubFile();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(interruptedResponse('W/"version-1"'));
  vi.stubGlobal('fetch', fetch);

  await expect(downloadOpdsWebFile(url, resumable)).rejects.toThrow('Connection closed');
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
      ...resumable,
      request: { signal: controller.signal },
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

  await expect(downloadOpdsWebFile(url, resumable)).resolves.toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
  expect(writable.write).not.toHaveBeenCalled();
  expect(removeEntry).toHaveBeenCalledOnce();
});
