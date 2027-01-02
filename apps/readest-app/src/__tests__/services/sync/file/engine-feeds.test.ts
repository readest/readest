// @vitest-environment node
import { describe, expect, test, vi } from 'vitest';

import type { Book } from '@/types/book';
import { createFeedBook } from '@/services/rss/feedBook';
import { FileSyncEngine } from '@/services/sync/file/engine';
import type { FileEntry, FileSyncProvider } from '@/services/sync/file/provider';
import type { LocalStore } from '@/services/sync/file/localStore';

/** One remote that several devices sync with, kept in memory. */
const createRemote = () => {
  const files = new Map<string, string | ArrayBuffer>();
  const provider = (): FileSyncProvider => ({
    rootPath: '/',
    readText: async (path) => (files.get(path) as string | undefined) ?? null,
    readBinary: async (path) => (files.get(path) as ArrayBuffer | undefined) ?? null,
    head: async (path) => (files.has(path) ? { size: 1 } : null),
    list: async (dir) => {
      const entries = new Map<string, FileEntry>();
      for (const path of files.keys()) {
        if (!path.startsWith(`${dir}/`)) continue;
        const [name, ...rest] = path.slice(dir.length + 1).split('/') as [string, ...string[]];
        entries.set(name, { name, path: `${dir}/${name}`, isDirectory: rest.length > 0 });
      }
      return [...entries.values()];
    },
    writeText: async (path, body) => void files.set(path, body),
    writeBinary: async (path, body) => void files.set(path, body),
    ensureDir: async () => {},
    deleteDir: async (dir) => {
      for (const path of files.keys()) if (path.startsWith(`${dir}/`)) files.delete(path);
    },
  });
  return { provider };
};

const createDevice = (library: Book[] = []) => {
  const savedCovers: string[] = [];
  const store: LocalStore = {
    loadConfig: async () => null,
    saveBookConfig: async () => {},
    // Neither a feed nor a book that is elsewhere has a file here.
    loadBookFile: async () => null,
    resolveLocalBookPath: async () => null,
    saveBookFile: async () => {},
    prepareLocalBookPath: async () => '/local/dst',
    loadBookCover: async () => ({ bytes: new ArrayBuffer(4), size: 4 }),
    saveBookCover: async (book) => void savedCovers.push(book.hash),
    addBookToLibrary: async (book) => void library.push(book),
    updateBookMetadata: async () => {},
    deleteBookLocally: async () => {},
    markBooksUploaded: vi.fn(async () => {}),
  };
  return { library, savedCovers, store };
};

const sync = (
  remote: ReturnType<typeof createRemote>,
  device: ReturnType<typeof createDevice>,
  fullSync = false,
) =>
  new FileSyncEngine(remote.provider(), device.store).syncLibrary([...device.library], {
    strategy: 'silent',
    syncBooks: true,
    deviceId: 'device',
    fullSync,
  });

const feed = () => createFeedBook('https://blog.example.com/rss', { title: 'Blog', items: [] });

describe('FileSyncEngine.syncLibrary — feeds', () => {
  test('a feed added on one device reaches the others', async () => {
    const remote = createRemote();
    const first = createDevice([feed()]);
    const second = createDevice();
    await sync(remote, first);

    const result = await sync(remote, second);

    expect(second.library.map((book) => book.title)).toEqual(['Blog']);
    expect(second.library[0]!.url).toBe(first.library[0]!.url);
    expect(second.library[0]!.metadata?.feedUrl).toBe('https://blog.example.com/rss');
    expect(second.savedCovers).toEqual([first.library[0]!.hash]);
    expect(result.booksAdded).toBe(1);
  });

  test('a feed an older version recorded as an empty folder arrives too', async () => {
    const remote = createRemote();
    const first = createDevice([feed()]);
    const second = createDevice();
    await sync(remote, first);
    const index = JSON.parse((await remote.provider().readText('/Readest/library.json'))!);
    index.emptyDirs = [first.library[0]!.hash];
    await remote.provider().writeText('/Readest/library.json', JSON.stringify(index));

    await sync(remote, second);

    expect(second.library.map((book) => book.title)).toEqual(['Blog']);
  });

  test.each([
    false,
    true,
  ])('a feed is never taken for an uploaded file (full sync: %s)', async (fullSync) => {
    const remote = createRemote();
    const first = createDevice([feed()]);
    const second = createDevice();
    await sync(remote, first, fullSync);
    await sync(remote, second, fullSync);
    await sync(remote, second, fullSync);

    expect(second.library).toHaveLength(1);
    expect(second.library[0]!.uploadedAt).toBeNull();
    expect(second.store.markBooksUploaded).not.toHaveBeenCalled();
    const index = JSON.parse((await remote.provider().readText('/Readest/library.json'))!);
    expect(index.uploadedHashes).toEqual([]);
  });

  test('a book whose file was never uploaded still stays off the other shelf', async () => {
    const remote = createRemote();
    const { url: _url, ...book } = { ...feed(), title: 'Novel' };
    const second = createDevice();
    await sync(remote, createDevice([book]));
    await sync(remote, second);
    expect(second.library).toEqual([]);
  });
});
