// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readOpdsArchiveThumbnail } from '@/services/opds/archiveThumbnail';
import type { RemoteFile } from '@/utils/file';

const h = vi.hoisted(() => ({ fetch: vi.fn(), cover: vi.fn(), read: vi.fn() }));
vi.mock('@/services/opds/archiveStream', () => ({
  canStreamOpdsArchive: () => true,
  createOpdsArchiveFetcher: () => h.fetch,
}));
vi.mock('@/libs/document', () => ({
  DocumentLoader: class {
    constructor(private file: RemoteFile) {}

    async open() {
      await h.read(this.file);
      return { book: { getCover: h.cover }, format: 'CBZ' };
    }
  },
}));

const url = 'https://catalog.example/book.cbz';
const readThumbnail = () => readOpdsArchiveThumbnail(url, 'catalog', new AbortController().signal);
const size = 12 * 1024 * 1024;
const partial = (tag?: string, short = false) =>
  h.fetch.mockImplementation((_input, init?: RequestInit) => {
    const range = new Headers(init?.headers).get('Range')!;
    const [start, end] = range.slice(6).split('-').map(Number) as [number, number];
    const length = end - start + 1 - (short ? 1 : 0);
    return new Response(new Uint8Array(length), {
      status: 206,
      headers: {
        ...(tag ? { ETag: h.fetch.mock.calls.length === 1 ? '"v1"' : tag } : {}),
        'Content-Range': `bytes ${start}-${end}/${size}`,
      },
    });
  });

afterEach(() => vi.resetAllMocks());

describe('OPDS thumbnail reads', () => {
  it('extracts the cover when every range comes from one version', async () => {
    partial('"v1"');
    h.read.mockImplementation((file: RemoteFile) => file.fetchRangePart(6000, 6200));
    const cover = new Blob(['image']);
    h.cover.mockResolvedValue(cover);

    expect(await readThumbnail()).toBe(cover);
    expect(h.fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a different version', '"v2"', false],
    ['no validator', undefined, false],
    ['a short range body', '"v1"', true],
  ])('keeps the placeholder with %s', async (_case, tag, short) => {
    partial(tag, short);
    h.read.mockImplementation((file: RemoteFile) => file.fetchRangePart(6000, 6200));

    expect(await readThumbnail()).toBeNull();
    expect(h.cover).not.toHaveBeenCalled();
  });

  it('stops before exceeding the download budget', async () => {
    partial('"v1"');
    h.read.mockImplementation(async (file: RemoteFile) => {
      for (let start = 1024; start < size; start += 1024 * 1024) {
        await file.fetchRangePart(start, start + 1024 * 1024 - 1);
      }
    });

    expect(await readThumbnail()).toBeNull();
    expect(h.fetch).toHaveBeenCalledTimes(4);
    expect(h.cover).not.toHaveBeenCalled();
  });
});
