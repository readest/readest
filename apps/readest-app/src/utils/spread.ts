import { invoke } from '@tauri-apps/api/core';
import { Inflate } from 'fflate';
import type { Entry } from '@zip.js/zip.js';

import type { BookDoc, SectionItem } from '@/libs/document';
import { isTauriAppPlatform } from '@/services/environment';
import { RemoteFile } from '@/utils/file';
import { getImageSize } from '@/utils/image';

/** `[width, height]` in pixels of each image in a comic archive, by path. */
type PageSizes = Record<string, [number, number]>;

// A page is read a step at a time until its size parses: a JPEG keeps the size
// behind its metadata segments, often tens of kilobytes in.
const HEAD_STEP = 16 * 1024;
const HEAD_LIMIT = 64 * 1024;
// Reads closer than this are joined, up to the largest read: pages are stored
// one after another, so a few large reads replace thousands of small ones.
const JOIN_GAP = 64 * 1024;
const JOIN_LIMIT = 4 * 1024 * 1024;
const PROBE_CONCURRENCY = 4;

type ReadBytes = (start: number, end: number) => Promise<Uint8Array>;

const readFile =
  (file: File): ReadBytes =>
  async (start, end) =>
    new Uint8Array(await file.slice(start, end).arrayBuffer());

const isMeasurable = (entry: Entry) =>
  !entry.encrypted && (entry.compressionMethod === 0 || entry.compressionMethod === 8);

// The bytes a page's first step reads: its local header, name and extra field
// (read here at their central directory length, plus room), and a step of data.
const firstRead = (entry: Entry): [number, number] => [
  entry.offset,
  entry.offset +
    30 +
    (entry.rawFilename?.length ?? 0) +
    (entry.rawExtraField?.length ?? 0) +
    256 +
    Math.min(entry.compressedSize, HEAD_STEP),
];

const readPageSize = async (read: ReadBytes, entry: Entry): Promise<[number, number] | null> => {
  const { offset, compressionMethod, compressedSize } = entry;
  if (!isMeasurable(entry)) return null;
  // The local header's name and extra field can differ in length from the
  // central directory's, so the data offset comes from the local header.
  const headerBytes = await read(offset, offset + 30);
  const header = new DataView(headerBytes.buffer, headerBytes.byteOffset, headerBytes.byteLength);
  const start = offset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
  const end = start + Math.min(compressedSize, HEAD_LIMIT);
  // The limit holds for the inflated bytes too: output past it is dropped.
  // The buffer is made only for a page whose first read does not give its size.
  let head: Uint8Array | undefined;
  let length = 0;
  const append = (chunk: Uint8Array) => {
    head ??= new Uint8Array(HEAD_LIMIT);
    const kept = chunk.subarray(0, HEAD_LIMIT - length);
    head.set(kept, length);
    length += kept.length;
  };
  const inflate = compressionMethod === 8 ? new Inflate(append) : null;
  for (let pos = start; pos < end && length < HEAD_LIMIT; pos += HEAD_STEP) {
    const chunk = await read(pos, Math.min(pos + HEAD_STEP, end));
    if (!inflate && length === 0) {
      // A stored page's first read usually holds its size: measure it in place.
      const size = getImageSize(chunk);
      if (size) return [size.width, size.height];
    }
    if (!inflate) append(chunk);
    // A push inflates all it is given, and deflate can expand a thousandfold,
    // so feed it a kilobyte at a time.
    for (let i = 0; inflate && i < chunk.length && length < HEAD_LIMIT; i += 1024) {
      inflate.push(chunk.subarray(i, i + 1024));
    }
    const size = head && getImageSize(head.subarray(0, length));
    if (size) return [size.width, size.height];
  }
  return null;
};

type Section = Pick<SectionItem, 'id' | 'pageSpread'>;

// The native app measures the pages in Rust. On the web an in-memory file is
// read here; a streamed one is left alone, as each page would cost a request.
const getPageSizes = async (
  file: File,
  entries: Entry[],
  nativeFilePath?: string,
): Promise<PageSizes> => {
  if (isTauriAppPlatform()) {
    if (!nativeFilePath) return {};
    return invoke<PageSizes>('get_comic_page_sizes', { filePath: nativeFilePath }).catch(
      () => ({}),
    );
  }
  if (file instanceof RemoteFile) return {};
  const sizes: PageSizes = {};
  const pages = entries
    .filter((entry) => /\.(jpe?g|png|gif|bmp|webp)$/i.test(entry.filename) && isMeasurable(entry))
    .sort((a, b) => a.offset - b.offset);
  // Group the pages whose first reads lie close together into one read.
  const groups: { start: number; end: number; pages: Entry[] }[] = [];
  for (const page of pages) {
    const [start, end] = firstRead(page);
    const last = groups.at(-1);
    if (last && start - last.end <= JOIN_GAP && end - last.start <= JOIN_LIMIT) {
      last.end = Math.max(last.end, end);
      last.pages.push(page);
    } else {
      groups.push({ start, end, pages: [page] });
    }
  }
  const fromFile = readFile(file);
  let next = 0;
  const probe = async () => {
    while (next < groups.length) {
      const group = groups[next++]!;
      const bytes = await fromFile(group.start, group.end).catch(() => null);
      // A read the group holds is served from it; any other goes to the file.
      const read: ReadBytes = (start, end) =>
        bytes && start >= group.start && end <= group.start + bytes.length
          ? Promise.resolve(bytes.subarray(start - group.start, end - group.start))
          : fromFile(start, end);
      for (const page of group.pages) {
        const size = await readPageSize(read, page).catch(() => null);
        if (size) sizes[page.filename] = size;
      }
    }
  };
  await Promise.all(Array.from({ length: PROBE_CONCURRENCY }, probe));
  return sizes;
};

/** Paths of the pages in a comic archive that are wider than they are tall. */
export const measureWidePages = async (file: File, entries: Entry[], nativeFilePath?: string) =>
  Object.entries(await getPageSizes(file, entries, nativeFilePath))
    .filter(([, [width, height]]) => width > height)
    .map(([path]) => path);

export interface WidePagesOptions {
  /** The wide pages an earlier open found: no page is measured up front. */
  known?: string[];
  /** Hears of a page found wide as it loaded, with every wide page so far. */
  onFound?: (ids: string[]) => void;
}

/** The pages laid out on their own, by id: the value `BookConfig.widePages` caches. */
export const getWidePages = (sections: Section[]) =>
  sections.filter((section) => section.pageSpread === 'center').map((section) => section.id);

/**
 * Lays out each wide page of a comic on its own. A double-page spread is
 * usually stored as one wide image; paired with the next page it would show at
 * half size and push every later page onto the wrong side.
 *
 * The returned loader measures each page as its image loads. A streamed comic
 * can only be measured then, and the renderer regroups the spreads when a page
 * it loads comes back wide; `onFound` then gets every wide page so far. Once
 * the book is built, `attach` marks the pages already known to be wide.
 */
export const trackWidePages = <L extends { loadBlob: (name: string) => Promise<unknown> | null }>(
  loader: L,
  onFound?: (ids: string[]) => void,
) => {
  let sections: Section[] = [];
  return {
    loader: {
      ...loader,
      loadBlob: async (name: string) => {
        const blob = await loader.loadBlob(name);
        const section = sections.find((s) => s.id === name);
        if (blob instanceof Blob && section && section.pageSpread !== 'center') {
          const size = getImageSize(new Uint8Array(await blob.slice(0, HEAD_LIMIT).arrayBuffer()));
          if (size && size.width > size.height) {
            section.pageSpread = 'center';
            onFound?.(getWidePages(sections));
          }
        }
        return blob;
      },
    },
    attach: (bookSections: Section[], wide: string[]) => {
      sections = bookSections;
      const wideIds = new Set(wide);
      for (const section of sections) if (wideIds.has(section.id)) section.pageSpread = 'center';
    },
  };
};

/**
 * Keeps the cover alone at the start of the book, or pairs it with the next
 * page. A wide cover (a wraparound or spread image) keeps a spread of its own.
 */
export const setCoverSpread = (book: BookDoc, keepCoverSpread: boolean) => {
  const cover = book.sections[0];
  if (!cover || cover.pageSpread === 'center') return;
  cover.pageSpread = keepCoverSpread ? '' : book.dir === 'rtl' ? 'right' : 'left';
};
