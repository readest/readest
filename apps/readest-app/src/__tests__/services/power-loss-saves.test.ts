// @vitest-environment happy-dom
import { describe, expect, test, vi } from 'vitest';

import { loadBookConfig, saveBookConfig } from '@/services/bookService';
import { safeLoadJSON, safeSaveJSON } from '@/services/persistence';
import { getDefaultViewSettings } from '@/services/settingsService';
import type { Book, BookConfig, BookNote } from '@/types/book';
import type { SystemSettings } from '@/types/settings';
import type { BaseDir, FileSystem } from '@/types/system';

/**
 * A disk that loses power. A plain write truncates the file at once, but its
 * new bytes stay in the page cache until they are flushed, so a power cut
 * before that leaves the file empty. On the Android emulator, a hard kill just
 * after a library save brought `library.json.bak` back with 0 bytes (#8714).
 * An atomic write (synced temp file, then rename) goes from the old content to
 * the new in one step.
 */
const createDisk = () => {
  const disk = new Map<string, string>();
  const cache = new Map<string, string>();
  const key = (path: string, base: BaseDir) => `${base}/${path}`;
  const fs = {
    async exists(path: string, base: BaseDir) {
      return cache.has(key(path, base));
    },
    async readFile(path: string, base: BaseDir) {
      const content = cache.get(key(path, base));
      if (content === undefined) throw new Error(`no such file: ${path}`);
      return content;
    },
    async writeFile(
      path: string,
      base: BaseDir,
      content: string | ArrayBuffer | File,
      options?: { atomic?: boolean },
    ) {
      cache.set(key(path, base), content as string);
      disk.set(key(path, base), options?.atomic ? (content as string) : '');
    },
  } as unknown as FileSystem;
  return {
    fs,
    flush: () => cache.forEach((content, path) => disk.set(path, content)),
    powerCut: () => {
      cache.clear();
      disk.forEach((content, path) => cache.set(path, content));
    },
  };
};

describe('saves that lose power (#8714)', () => {
  test('a power cut just after a library save keeps the library', async () => {
    const { fs, flush, powerCut } = createDisk();
    await safeSaveJSON(fs, 'library.json', 'Books', [{ hash: 'a' }, { hash: 'b' }]);
    flush();

    await safeSaveJSON(fs, 'library.json', 'Books', [{ hash: 'b' }, { hash: 'a' }]);
    powerCut();

    const books = await safeLoadJSON<{ hash: string }[]>(fs, 'library.json', 'Books', []);
    expect(books.map((book) => book.hash).sort()).toEqual(['a', 'b']);
  });

  test("a power cut just after a page turn keeps the book's notes", async () => {
    const { fs, flush, powerCut } = createDisk();
    const book = { hash: 'alice', format: 'EPUB' } as Book;
    const bookmark = { id: 'b1', type: 'bookmark', cfi: 'epubcfi(/6/10!/4/2)' } as BookNote;
    await saveBookConfig(fs, book, { booknotes: [bookmark], progress: [11, 112] } as BookConfig);
    flush();

    await saveBookConfig(fs, book, { booknotes: [bookmark], progress: [12, 112] } as BookConfig);
    powerCut();

    const globalViewSettings = getDefaultViewSettings({
      fs,
      isMobile: true,
      isDesktopApp: false,
      isEink: false,
      isAppDataSandbox: false,
    });
    const config = await loadBookConfig(fs, book, { globalViewSettings } as SystemSettings);
    expect(config.booknotes).toEqual([bookmark]);
  });
});

// iOS can freeze the app within a second of leaving it, between the two writes
// of the library (#9862). If it is then killed, the next start reads the file.
test('an app frozen between the two writes has saved the file it reads', async () => {
  const { fs } = createDisk();
  await safeSaveJSON(fs, 'library.json', 'Books', [{ hash: 'a', progress: [1, 31] }]);
  const write = fs.writeFile.bind(fs);
  const writeFile = vi
    .spyOn(fs, 'writeFile')
    .mockImplementationOnce(write)
    .mockReturnValue(new Promise<void>(() => {}));

  void safeSaveJSON(fs, 'library.json', 'Books', [{ hash: 'a', progress: [9, 31] }]);
  await vi.waitFor(() => expect(writeFile).toHaveBeenCalledTimes(2));

  const books = await safeLoadJSON(fs, 'library.json', 'Books', []);
  expect(books).toEqual([{ hash: 'a', progress: [9, 31] }]);
});
