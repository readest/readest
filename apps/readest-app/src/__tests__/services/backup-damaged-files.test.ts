// @vitest-environment node
import { TextReader, Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js';
import { expect, it, vi } from 'vitest';
import { restoreFromBackupZip } from '@/services/backupService';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';

vi.mock('@/utils/zip', async () => {
  const { configure } = await import('@zip.js/zip.js');
  return {
    configureZip: async () => configure({ useWebWorkers: false, useCompressionStream: false }),
  };
});

const HERE = '1111111111111111111111111111aaaa';
const NEW = '2222222222222222222222222222bbbb';
const ORPHAN = '3333333333333333333333333333cccc';
const makeBook = (hash: string) =>
  ({
    hash,
    title: 'a',
    format: 'EPUB',
    createdAt: 1,
    updatedAt: 1,
    downloadedAt: 1,
  }) as Book;

/** A backup whose files are stored as they are, with a byte changed in the `damaged` ones. */
const makeBackup = async (files: Record<string, string>, damaged: string[], added: Book) => {
  const zip = new ZipWriter(new Uint8ArrayWriter(), { level: 0 });
  await zip.add('library.json', new TextReader(JSON.stringify([makeBook(HERE), added])));
  for (const [name, text] of Object.entries(files)) {
    await zip.add(name, new Uint8ArrayReader(new TextEncoder().encode(text)));
  }
  const bytes = Buffer.from(await zip.close());
  for (const name of damaged) bytes[bytes.indexOf(files[name]!)]! ^= 1;
  return new Blob([bytes]);
};

const restore = async (files: Record<string, string>, damaged: string[], added = makeBook(NEW)) => {
  const disk: Record<string, string> = {
    [`${HERE}/a.epub`]: 'the good copy',
    [`${HERE}/config.json`]: '{"progress":[1,10],"updatedAt":1}',
  };
  let library: Book[] = [];
  const importBook = vi.fn(async () => null);
  const appService = {
    loadLibraryBooks: async () => [makeBook(HERE)],
    saveLibraryBooks: async (books: Book[]) => {
      library = books;
    },
    getBookFileSize: async (book: Book) => disk[`${book.hash}/a.epub`]?.length ?? null,
    resolveFilePath: async (path: string) => path,
    readFile: async (path: string) => disk[path],
    writeFile: async (path: string, _base: string, content: string | ArrayBuffer) => {
      disk[path] = typeof content === 'string' ? content : new TextDecoder().decode(content);
    },
    exists: async () => true,
    importBook,
  } as unknown as AppService;
  const result = await restoreFromBackupZip(appService, await makeBackup(files, damaged, added));
  const downloadedAt = Object.fromEntries(library.map((b) => [b.hash, b.downloadedAt]));
  return { disk, result, downloadedAt, importBook };
};

const BACKUP = {
  [`${HERE}/a.epub`]: 'first book in the backup',
  [`${HERE}/config.json`]: '{"progress":[5,10],"updatedAt":2}',
  [`${NEW}/a.epub`]: 'second book in the backup',
  [`${NEW}/cover.png`]: 'cover of the second book',
  [`${ORPHAN}/b.epub`]: 'a book the library file does not list',
};

// Such a file was restored as if it were fine (#9543).
it('keeps the copy on the device when the one in the backup is damaged', async () => {
  const { disk, result, downloadedAt } = await restore(BACKUP, [`${HERE}/a.epub`]);

  expect(disk[`${HERE}/a.epub`]).toBe('the good copy');
  expect(downloadedAt[HERE]).toBe(1);
  expect(JSON.parse(disk[`${HERE}/config.json`]!).progress).toEqual([5, 10]);
  expect(disk[`${NEW}/a.epub`]).toBe(BACKUP[`${NEW}/a.epub`]);
  expect(result.filesSkipped).toBe(1);
});

it('lists a new book with a damaged file as not on the device', async () => {
  const { disk, result, downloadedAt } = await restore(BACKUP, [`${NEW}/a.epub`]);

  expect(disk[`${NEW}/a.epub`]).toBeUndefined();
  expect(downloadedAt[NEW]).toBeNull();
  expect(disk[`${NEW}/cover.png`]).toBe(BACKUP[`${NEW}/cover.png`]);
  expect(result.filesSkipped).toBe(1);
});

it('lists one that opens from the web, but has no file, as not on the device', async () => {
  const fromWeb = { ...makeBook(NEW), url: 'https://books.example/a.epub' };
  const { downloadedAt } = await restore(BACKUP, [`${NEW}/a.epub`], fromWeb);

  expect(downloadedAt[NEW]).toBeNull();
});

it('keeps the place in a book when its config in the backup is damaged', async () => {
  const { disk, result } = await restore(BACKUP, [`${HERE}/config.json`]);

  expect(JSON.parse(disk[`${HERE}/config.json`]!).progress).toEqual([1, 10]);
  expect(disk[`${HERE}/a.epub`]).toBe(BACKUP[`${HERE}/a.epub`]);
  expect(result.filesSkipped).toBe(1);
});

it('does not import a damaged book that the library file does not list', async () => {
  const { importBook, result } = await restore(BACKUP, [`${ORPHAN}/b.epub`]);

  expect(importBook).not.toHaveBeenCalled();
  expect(result.filesSkipped).toBe(1);
});

it('skips nothing in a sound backup', async () => {
  const { importBook, result, downloadedAt } = await restore(BACKUP, []);

  expect(importBook).toHaveBeenCalledOnce();
  expect(downloadedAt).toEqual({ [HERE]: 1, [NEW]: 1 });
  expect(result.filesSkipped).toBe(0);
});
