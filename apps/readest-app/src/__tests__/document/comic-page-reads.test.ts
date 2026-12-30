// @vitest-environment node
// #10138: a stored comic page follows a local header of a few dozen bytes. Read
// on its own, that header brought a whole read-ahead block along, and the page
// was then read again from its first byte.
import { resolveObjectURL } from 'node:buffer';
import { crc32 } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DocumentLoader } from '@/libs/document';
import type { BookDoc } from '@/libs/document';
import { NativeFile, RemoteFile } from '@/utils/file';

const openMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/plugin-fs', () => ({ open: openMock, SeekMode: { Start: 0 } }));
vi.mock('@/utils/misc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/misc')>()),
  getOSPlatform: () => 'macos',
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

const KB = 1024;
const MB = 1024 * KB;
const PATH = '/books/comic.cbz';

interface Page {
  size: number;
  /** Bytes of extra fields in the local header and in the central directory's copy. */
  localExtra?: number;
  centralExtra?: number;
  encrypted?: boolean;
}

const extraField = (length: number) => {
  const field = Buffer.alloc(length);
  if (length) {
    field.writeUInt16LE(0xcafe, 0);
    field.writeUInt16LE(length - 4, 2);
  }
  return field;
};

// A CBZ of stored pages, written by hand so that the two copies of a header can differ.
const makeCbz = (pages: Page[]) => {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  const layout: { data: Buffer; start: number }[] = [];
  let offset = 0;
  for (const [index, page] of pages.entries()) {
    const { size, localExtra = 0, centralExtra = 0, encrypted = false } = page;
    const name = Buffer.from(`${String(index + 1).padStart(2, '0')}.jpg`);
    const data = Buffer.alloc(size);
    for (let i = 0; i < size; i += 4) data.writeUInt32LE((i * 2654435761 + index) >>> 0, i);
    const sizes = Buffer.alloc(12);
    sizes.writeUInt32LE(crc32(data), 0);
    sizes.writeUInt32LE(size, 4);
    sizes.writeUInt32LE(size, 8);

    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(10, 4);
    header.writeUInt16LE(Number(encrypted), 6);
    sizes.copy(header, 14);
    header.writeUInt16LE(name.length, 26);
    header.writeUInt16LE(localExtra, 28);
    local.push(header, name, extraField(localExtra), data);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(10, 4);
    entry.writeUInt16LE(10, 6);
    entry.writeUInt16LE(Number(encrypted), 8);
    sizes.copy(entry, 16);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt16LE(centralExtra, 30);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name, extraField(centralExtra));

    const start = offset + header.length + name.length + localExtra;
    layout.push({ data, start });
    offset = start + size;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(pages.length, 8);
  end.writeUInt16LE(pages.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return { bytes: Buffer.concat([...local, directory, end]), layout };
};

type Range = [start: number, end: number];

// Android and Linux: the range travels in the query.
const openRangeFile = async (bytes: Buffer, reads: Range[]) => {
  vi.stubGlobal('fetch', async (input: string) => {
    const query = new URL(input).searchParams;
    const [start, end] = [Number(query.get('start')), Number(query.get('end')) + 1];
    reads.push([start, end]);
    return new Response(new Uint8Array(bytes.subarray(start, end)), {
      headers: { 'X-Total-Size': String(bytes.length) },
    });
  });
  return RemoteFile.fromNativePath(PATH).open();
};

// macOS and Windows: the asset protocol takes a Range header.
const openAssetFile = async (bytes: Buffer, reads: Range[]) => {
  const fetcher = async (_url: unknown, init?: RequestInit) => {
    const range = new Headers(init?.headers).get('Range');
    if (!range) {
      return new Response(null, { headers: { 'Content-Length': String(bytes.length) } });
    }
    const [start, last] = range.slice(6).split('-').map(Number) as Range;
    reads.push([start, last + 1]);
    return new Response(new Uint8Array(bytes.subarray(start, last + 1)), { status: 206 });
  };
  return new RemoteFile('asset://comic.cbz', 'comic.cbz', '', 0, fetcher as typeof fetch).open();
};

// iOS: the file system plugin.
const openNativeFile = async (bytes: Buffer, reads: Range[]) => {
  openMock.mockImplementation(async () => {
    let position = 0;
    return {
      stat: async () => ({ size: bytes.length, mtime: null }),
      seek: async (offset: number) => (position = offset),
      read: async (buffer: Uint8Array) => {
        const read = bytes.copy(buffer, 0, position, position + buffer.length);
        reads.push([position, position + read]);
        position += read;
        return read || null;
      },
      close: async () => {},
    };
  });
  return new NativeFile(PATH).open();
};

const platforms = [
  ['Android and Linux', openRangeFile],
  ['macOS and Windows', openAssetFile],
  ['iOS', openNativeFile],
] as const;

const openComic = async (
  openFile: (typeof platforms)[number][1],
  pages: Page[],
  nativeFilePath: string | undefined = PATH,
) => {
  const { bytes, layout } = makeCbz(pages);
  const reads: Range[] = [];
  const file = await openFile(bytes, reads);
  const { book } = await new DocumentLoader(file, { nativeFilePath }).open();
  return { book, file, layout, reads };
};

type ComicSection = { load: () => Promise<string>; unload: () => void };

/** The image bytes a page's frame shows. */
const loadPage = async (book: BookDoc, index: number) => {
  const section = book.sections[index] as unknown as ComicSection;
  const html = await resolveObjectURL(await section.load())!.text();
  const image = resolveObjectURL(/src="([^"]+)"/.exec(html)![1]!)!;
  const bytes = Buffer.from(await image.arrayBuffer());
  section.unload();
  return bytes;
};

/** How many bytes of [start, end) were read, a byte read twice counting twice. */
const bytesRead = (reads: Range[], start: number, end: number) =>
  reads.reduce(
    (sum, [from, to]) => sum + Math.max(0, Math.min(to, end) - Math.max(from, start)),
    0,
  );

describe.each(platforms)('stored comic pages on %s (#10138)', (_platform, openFile) => {
  it.each([
    ['100 KiB', 100 * KB],
    // Smaller than RemoteFile's cached block, but not together with its header.
    ['128 KiB', 128 * KB - 8],
    ['300 KiB', 300 * KB],
    // Smaller than NativeFile's cached block, but not together with its header.
    ['1 MiB', MB - 8],
    ['3 MiB', 3 * MB],
    ['8 MiB', 8 * MB],
  ])('reads every byte of a %s page once', async (_size, size) => {
    const { book, file, layout, reads } = await openComic(openFile, [
      { size: 200 * KB },
      { size },
      { size: 200 * KB },
    ]);
    await file.close(); // drop what opening the book cached
    reads.length = 0;
    const { data, start } = layout[1]!;

    expect((await loadPage(book, 1)).equals(data)).toBe(true);
    expect(bytesRead(reads, start, start + size)).toBe(size);
  });

  it('reads a page with its header in one request, on every visit', async () => {
    const { book, file, layout, reads } = await openComic(
      openFile,
      Array.from({ length: 4 }, () => ({ size: 400 * KB })),
    );
    await file.close();
    for (const index of [1, 2, 1]) {
      reads.length = 0;
      expect((await loadPage(book, index)).equals(layout[index]!.data)).toBe(true);
      expect(reads.length).toBeLessThanOrEqual(1);
    }
  });

  it.each([
    // Info-ZIP keeps more timestamps in the local header, 7-Zip keeps its own in the other one.
    ['a longer local header', { localExtra: 28, centralExtra: 24 }, 1],
    ['a shorter local header', { localExtra: 0, centralExtra: 36 }, 1],
    ['a local header padded to align the page', { localExtra: 4096, centralExtra: 0 }, 2],
  ])('returns the exact page after %s', async (_name, extra, requests) => {
    const { book, file, layout, reads } = await openComic(openFile, [
      { size: 200 * KB, ...extra },
      { size: 300 * KB, ...extra },
    ]);
    // The last page has only the central directory behind it.
    for (const index of [0, 1]) {
      await file.close();
      reads.length = 0;
      expect((await loadPage(book, index)).equals(layout[index]!.data)).toBe(true);
      expect(reads.length).toBeLessThanOrEqual(requests);
    }
  });

  it('fails to load a page behind a password instead of showing its encrypted bytes', async () => {
    const { book } = await openComic(openFile, [{ size: 300 * KB, encrypted: true }]);
    await expect(loadPage(book, 0)).rejects.toThrow('encrypted');
  });

  it('reads a page over 8 MiB in chunks, each byte about once', async () => {
    const size = 8 * MB + 4;
    const { book, layout, reads } = await openComic(openFile, [{ size }]);
    reads.length = 0;
    const { data, start } = layout[0]!;
    expect((await loadPage(book, 0)).equals(data)).toBe(true);
    expect(Math.max(...reads.map(([from, to]) => to - from))).toBeLessThanOrEqual(MB + KB);
    // A cached block starts a little before the chunk that asked for it.
    expect(bytesRead(reads, start, start + size)).toBeLessThan(size * 1.01);
  });
});

it('reads a comic over the network in chunks, each byte about once', async () => {
  const size = 2 * MB;
  const { bytes, layout } = makeCbz([{ size }]);
  const reads: Range[] = [];
  const file = await openAssetFile(bytes, reads);
  const { book } = await new DocumentLoader(file).open();
  reads.length = 0;
  const { data, start } = layout[0]!;
  expect((await loadPage(book, 0)).equals(data)).toBe(true);
  expect(Math.max(...reads.map(([from, to]) => to - from))).toBeLessThanOrEqual(129 * KB);
  expect(bytesRead(reads, start, start + size)).toBeLessThan(size * 1.01);
});
