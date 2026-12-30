import type { BookConfig } from '@/types/book';
import { nextBooknoteStamp } from '@/utils/booknoteStamp';
import { md5, partialMD5 } from '@/utils/md5';
import { configureZip } from '@/utils/zip';

// Not a bare UUID: importing leaves those out when it looks for a book it already
// has, and two folders both named "Chapter 1" would become one comic.
export const COMIC_FOLDER_ID_PREFIX = 'urn:readest:comic-folder-';

// Only a folder reconnected to its comic is in here, with the new index of each old
// page, or with nothing when the pages are the same.
export const folderPages = new WeakMap<File, number[]>();

/** A file of a picked folder. The app opens one only to pack it. */
export interface FolderFile {
  /** Where it sits inside the folder. */
  path: string;
  open: () => File | Promise<File>;
}

const collator = new Intl.Collator([], { numeric: true });
const comparePaths = (a: string, b: string) => {
  const x = a.split('/');
  const y = b.split('/');
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const order = collator.compare(x[i]!, y[i]!);
    if (order) return order;
  }
  return x.length - y.length;
};

/**
 * The images of a picked folder, chosen and ordered as foliate-js's comic-book.js
 * does, without those in hidden folders such as `.thumbnails`.
 */
export const getComicPages = (files: FolderFile[]) =>
  files
    // zip.js trims entry names.
    .map((file) => ({ ...file, path: file.path.trim() }))
    .filter(
      ({ path }) =>
        !path.split('/').some((name) => name.startsWith('.')) &&
        !path.startsWith('__MACOSX/') &&
        /\.(jpe?g|png|gif|bmp|webp|svg|jxl|avif)$/i.test(path),
    )
    .sort((a, b) => comparePaths(a.path, b.path));

/** Pack the pages as a CBZ. The same pages always make the same file. */
export async function packComicFolder(pages: FolderFile[], title: string, identifier: string) {
  await configureZip();
  const { BlobReader, BlobWriter, TextReader, ZipWriter } = await import('@zip.js/zip.js');
  const xml = document.implementation.createDocument(null, 'ComicInfo');
  for (const [tag, value] of [
    ['Title', title],
    ['Web', identifier],
  ] as const) {
    const node = xml.createElement(tag);
    node.textContent = value;
    xml.documentElement.append(node);
  }
  // A book is known by partialMD5, whose samples can all miss a page added late in
  // a long comic. This digest of every page is padded into the first sample.
  const digests: [string, number, string][] = [];
  for (const page of pages) {
    const file = await page.open();
    digests.push([page.path, file.size, await partialMD5(file)]);
  }
  const digest = `<!--${' '.repeat(256)}${md5(JSON.stringify(digests))}-->`;
  const zip = new ZipWriter(new BlobWriter(), {
    level: 0,
    lastModDate: new Date(1980, 0, 1),
    extendedTimestamp: false,
  });
  await zip.add(
    'ComicInfo.xml',
    new TextReader(new XMLSerializer().serializeToString(xml) + digest),
  );
  for (const page of pages) await zip.add(page.path, new BlobReader(await page.open()));
  return new File([await zip.close()], `${title}.cbz`, { type: 'application/vnd.comicbook+zip' });
}

/** Follow each page to its new place: `pages` maps old page indexes to new ones. */
export function moveComicBookmarks(config: Partial<BookConfig>, pages: number[], count: number) {
  const relocate = (cfi: string) =>
    cfi.replace(/^epubcfi\(\/6\/(\d+)/, (base, id) => {
      const page = pages[Number(id) / 2 - 1];
      return page === undefined ? base : `epubcfi(/6/${(page + 1) * 2}`;
    });
  if (config.location) config.location = relocate(config.location);
  if (config.progress) {
    const page = pages[config.progress[0] - 1];
    if (page !== undefined) config.progress = [page + 1, count];
  }
  for (const note of config.booknotes ?? []) {
    if (!note.cfi || note.deletedAt) continue;
    const cfi = relocate(note.cfi);
    if (cfi === note.cfi) continue;
    note.cfi = cfi;
    if (note.page) note.page = (pages[note.page - 1] ?? note.page - 1) + 1;
    // Newer than the copy synced at the old page, or sync could bring that back.
    note.updatedAt = nextBooknoteStamp(note);
  }
  // The next open measures the added pages too.
  delete config.widePages;
}
