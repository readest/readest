// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js';
import {
  createOPDSArchiveRangeFetcher,
  openOPDSArchive,
  prepareOPDSArchivePreview,
} from '@/services/opds/archivePreview';

const url = 'https://catalog.example/book.zip';
const etag = '"ed-1"';

const range = (value: string) => ({ headers: { Range: value } });

const partial = (body: Uint8Array<ArrayBuffer>, value: string, etagValue: string = etag) =>
  new Response(body, {
    status: 206,
    headers: { 'Content-Range': value, ETag: etagValue },
  });

describe('OPDS archive ranges', () => {
  it('uses one validator for every read and fails closed after a new edition', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(partial(Uint8Array.of(1, 2), 'bytes 0-1/6'))
      .mockResolvedValueOnce(partial(Uint8Array.of(3, 4), 'bytes 2-3/6'))
      .mockResolvedValueOnce(partial(Uint8Array.of(5, 6), 'bytes 4-5/6', '"ed-2"'));
    const read = createOPDSArchiveRangeFetcher(url, fetch);
    expect(await (await read(url, range('bytes=0-1'))).bytes()).toEqual(Uint8Array.of(1, 2));
    expect(await (await read(url, range('bytes=2-3'))).bytes()).toEqual(Uint8Array.of(3, 4));
    expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get('If-Range')).toBe(etag);
    await expect(read(url, range('bytes=4-5'))).rejects.toThrow('range of the same archive');
    await expect(read(url, range('bytes=4-5'))).rejects.toThrow('range of the same archive');
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('cancels an HTTP 200 that ignores the range before reading its body', async () => {
    const onCancel = vi.fn();
    const response = new Response(new ReadableStream({ cancel: onCancel }), { status: 200 });
    const read = createOPDSArchiveRangeFetcher(url, async () => response);
    await expect(read(url, range('bytes=0-1023'))).rejects.toThrow('range of the same archive');
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('retries the same edition after a request fails transiently', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(partial(Uint8Array.of(1, 2), 'bytes 0-1/4'))
      .mockRejectedValueOnce(new TypeError('Connection dropped'))
      .mockResolvedValueOnce(partial(Uint8Array.of(3, 4), 'bytes 2-3/4'));
    const read = createOPDSArchiveRangeFetcher(url, fetch);
    await read(url, range('bytes=0-1'));
    await expect(read(url, range('bytes=2-3'))).rejects.toThrow('Connection dropped');
    expect(await (await read(url, range('bytes=2-3'))).bytes()).toEqual(Uint8Array.of(3, 4));
    expect(new Headers(fetch.mock.calls[2]?.[1]?.headers).get('If-Range')).toBe(etag);
  });

  it.each([
    ['bytes 1-2/6', etag, Uint8Array.of(1, 2)],
    ['bytes 0-1/6', 'W/"ed-1"', Uint8Array.of(1, 2)],
    ['bytes 0-1/6', etag, Uint8Array.of(1)],
    ['bytes 0-1/6', etag, Uint8Array.of(1, 2, 3)],
  ])('rejects mismatched range, weak validator or wrong body length (%s %s %j)', async (value, etag, bytes) => {
    const read = createOPDSArchiveRangeFetcher(url, async () => partial(bytes, value, etag));
    await expect(read(url, range('bytes=0-1'))).rejects.toThrow(
      /archive range|range of the same archive/,
    );
  });

  it('recognizes a strong Last-Modified timestamp when ETag is absent', async () => {
    const timestamp = 'Tue, 25 Nov 2025 01:00:00 GMT';
    const server = vi.fn<typeof globalThis.fetch>().mockImplementation(async (_url, options) => {
      const requested = new Headers(options?.headers).get('Range');
      return new Response(Uint8Array.of(1), {
        status: 206,
        headers: {
          'Content-Range': requested === 'bytes=0-0' ? 'bytes 0-0/2' : 'bytes 1-1/2',
          'Last-Modified': timestamp,
          Date: 'Tue, 25 Nov 2025 01:02:00 GMT',
        },
      });
    });
    const read = createOPDSArchiveRangeFetcher(url, server);
    await read(url, range('bytes=0-0'));
    await read(url, range('bytes=1-1'));
    expect(new Headers(server.mock.calls[1]?.[1]?.headers).get('If-Range')).toBe(timestamp);
  });

  it('accepts a matching If-Range response that omits the chosen Last-Modified timestamp', async () => {
    const timestamp = 'Tue, 25 Nov 2025 01:00:00 GMT';
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        new Response(Uint8Array.of(1), {
          status: 206,
          headers: {
            'Content-Range': 'bytes 0-0/2',
            'Last-Modified': timestamp,
            Date: 'Tue, 25 Nov 2025 01:02:00 GMT',
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response(Uint8Array.of(2), {
          status: 206,
          headers: { 'Content-Range': 'bytes 1-1/2' },
        }),
      );
    const read = createOPDSArchiveRangeFetcher(url, fetch);
    await read(url, range('bytes=0-0'));
    expect(await (await read(url, range('bytes=1-1'))).bytes()).toEqual(Uint8Array.of(2));
    expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get('If-Range')).toBe(timestamp);
  });
});

const png = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/6Xvp9sAAAAASUVORK5CYII=',
    'base64',
  ),
);

it('opens a ZIP and reads its cover and first page while leaving later image data unfetched', async () => {
  const writer = new ZipWriter(new Uint8ArrayWriter());
  await writer.add('001.png', new Uint8ArrayReader(png), { level: 0, useWebWorkers: false });
  await writer.add('002.png', new Uint8ArrayReader(new Uint8Array(4 * 1024 * 1024)), {
    level: 0,
    useWebWorkers: false,
  });
  const archive = await writer.close();

  const fetched: number[] = [];
  const server: typeof fetch = async (_input, options) => {
    const requested = new Headers(options?.headers).get('Range');
    const request = /^bytes=(\d+)-(\d+)$/.exec(requested ?? '');
    if (!request) throw new Error('No full GET should be necessary');
    const start = Number(request[1]);
    const end = Math.min(Number(request[2]), archive.length - 1);
    const bytes = archive.slice(start, end + 1);
    fetched.push(bytes.byteLength);
    return partial(bytes, `bytes ${start}-${end}/${archive.length}`);
  };

  const controller = new AbortController();
  const preview = await prepareOPDSArchivePreview(url, server, {}, controller);
  try {
    expect(preview.book.coverImageUrl).toMatch(/^blob:/);
    expect(await (await fetch(preview.book.coverImageUrl!)).bytes()).toEqual(png);
    expect(preview.doc.sections.map((section) => section.id)).toEqual(['001.png', '002.png']);
    const firstSection = preview.doc.sections[0] as { load: () => Promise<string> } | undefined;
    const page = await firstSection!.load();
    expect(await (await fetch(page)).text()).toContain('<img src="blob:');
    const received = fetched.reduce((sum, size) => sum + size, 0);
    expect(received, `Fetched ${received} of ${archive.byteLength} bytes`).toBeLessThan(
      archive.byteLength / 4,
    );
  } finally {
    await preview.close();
  }
  expect(controller.signal.aborted).toBe(true);
  await expect(fetch(preview.book.coverImageUrl!)).rejects.toThrow();

  const catalogCover = 'https://catalog.example/cover.png';
  const supplied = await prepareOPDSArchivePreview(
    url,
    server,
    { coverUrl: catalogCover },
    new AbortController(),
  );
  try {
    expect(supplied.book.coverImageUrl).toBe(catalogCover);
    expect(supplied.file.size).toBe(archive.byteLength);
  } finally {
    await supplied.close();
  }
});

it('never hands a full 200 to the ZIP parser', async () => {
  await expect(
    openOPDSArchive(url, async () => new Response(null, { status: 200 })),
  ).rejects.toThrow('range of the same archive');
});
