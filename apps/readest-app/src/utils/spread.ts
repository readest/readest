import { invoke } from '@tauri-apps/api/core';
import type { Entry } from '@zip.js/zip.js';

import type { BookDoc, SectionItem } from '@/libs/document';
import { isTauriAppPlatform } from '@/services/environment';
import { runWithConcurrency } from '@/utils/concurrency';
import { RemoteFile } from '@/utils/file';
import { getImageSize } from '@/utils/image';

type PageSizes = Record<string, [number, number]>;

const PROBE_SIZE = 1024;
// The native limit: JPEG metadata can run past 64 KB.
const HEAD_LIMIT = 256 * 1024;

const isWide = async (file: Blob, entry?: Entry, head?: Uint8Array) => {
  const { offset = 0, compressedSize = file.size, compressionMethod: method = 0 } = entry ?? {};
  if (entry?.encrypted || (method !== 0 && method !== 8)) return false;
  // The local name and extra lengths can differ from the central directory.
  const header = new DataView(await file.slice(offset, offset + PROBE_SIZE).arrayBuffer());
  const skip = entry ? 30 + header.getUint16(26, true) + header.getUint16(28, true) : 0;
  const start = offset + skip;
  const first = new Uint8Array(header.buffer).subarray(skip, skip + compressedSize);

  // Seek past stored JPEG metadata. Bound deflate input and output separately.
  const cursor = { offset: 0 };
  const end = Math.min(compressedSize, HEAD_LIMIT);
  let length = 0;
  // fflate builds its tables as it loads: only once a page is deflated.
  const inflate =
    head &&
    new (await import('fflate')).Inflate((chunk) => {
      const kept = chunk.subarray(0, HEAD_LIMIT - length);
      head.set(kept, length);
      length += kept.length;
    });
  while (cursor.offset < end && length < HEAD_LIMIT) {
    const pos = cursor.offset;
    const next = Math.min(end, pos + (inflate ? 16 * 1024 : PROBE_SIZE));
    const bytes =
      pos === 0 && first.length >= 30
        ? first
        : new Uint8Array(await file.slice(start + pos, start + next).arrayBuffer());
    if (inflate) {
      // A kilobyte of deflate can expand a thousandfold.
      for (let i = 0; i < bytes.length && length < HEAD_LIMIT; i += 1024) {
        inflate.push(bytes.subarray(i, i + 1024));
      }
      cursor.offset += bytes.length;
    }
    const size = head ? getImageSize(head.subarray(0, length)) : getImageSize(bytes, cursor);
    if (size) return size.width > size.height;
    if (pos === cursor.offset) break;
  }
  return false;
};

type Section = Pick<SectionItem, 'id' | 'pageSpread'>;

/** Paths of the pages in a comic archive that are wider than they are tall. */
export const measureWidePages = async (file: File, entries: Entry[], nativeFilePath?: string) => {
  if (isTauriAppPlatform()) {
    if (!nativeFilePath) return [];
    const sizes: PageSizes = await invoke<PageSizes>('get_comic_page_sizes', {
      filePath: nativeFilePath,
    }).catch(() => ({}));
    return Object.entries(sizes).flatMap(([path, [width, height]]) =>
      width > height ? [path] : [],
    );
  }
  if (file instanceof RemoteFile) return [];
  // The ZIP loader uses the last entry when a name occurs twice.
  const pages = new Map<string, Entry>();
  for (const entry of entries) {
    if (/\.(jpe?g|png|gif|bmp|webp)$/i.test(entry.filename)) pages.set(entry.filename, entry);
  }
  // Each probe reads only its own prefix. Reuse the buffer once it finishes.
  const buffers: Uint8Array[] = [];
  const results = await runWithConcurrency([...pages.values()], 4, async (entry) => {
    if (entry.compressionMethod !== 8) return isWide(file, entry);
    const head = buffers.pop() ?? new Uint8Array(HEAD_LIMIT);
    try {
      return await isWide(file, entry, head);
    } finally {
      buffers.push(head);
    }
  });
  return results.flatMap((row) => ('result' in row && row.result ? [row.item.filename] : []));
};

export interface WidePagesOptions {
  /** The wide pages an earlier open found: no page is measured up front. */
  known?: string[];
  /** Hears of a page found wide as it loaded, with every wide page so far. */
  onFound?: (ids: string[]) => void;
}

/** The pages laid out on their own, by id: the value `BookConfig.widePages` caches. */
export const getWidePages = (sections: Section[]) =>
  sections.filter((section) => section.pageSpread === 'center').map((section) => section.id);

// A wide image occupies both pages. For streamed comics and failed probes,
// detect it as the image loads so the renderer can regroup later pages.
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
          if (await isWide(blob).catch(() => false)) {
            section.pageSpread = 'center';
            onFound?.(getWidePages(sections));
          }
        }
        return blob;
      },
    },
    attach: (bookSections: Section[], wide: string[]) => {
      sections = bookSections;
      for (const section of sections) if (wide.includes(section.id)) section.pageSpread = 'center';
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
