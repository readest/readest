// @vitest-environment node
import { describe, expect, test, vi } from 'vitest';

import { FileSyncEngine } from '@/services/sync/file/engine';
import type { LocalStore } from '@/services/sync/file/localStore';
import type { FileSyncProvider } from '@/services/sync/file/provider';
import type { RemoteLibraryIndex } from '@/services/sync/file/wire';
import type { Book } from '@/types/book';

const makeBook = (hash: string, overrides: Partial<Book> = {}): Book => ({
  hash,
  format: 'EPUB',
  title: `Book ${hash}`,
  sourceTitle: `Book ${hash}`,
  author: 'A',
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

type Captured = { writes: { path: string; body: string }[]; deletedDirs: string[] };

const fakeProvider = (
  opts: Partial<FileSyncProvider> & { captured?: Captured } = {},
): FileSyncProvider => ({
  rootPath: '/',
  readText: opts.readText ?? (async () => null),
  readBinary: opts.readBinary ?? (async () => null),
  head: opts.head ?? (async () => null),
  list: opts.list ?? (async () => []),
  writeText:
    opts.writeText ??
    (async (path: string, body: string) => {
      opts.captured?.writes.push({ path, body });
    }),
  writeBinary: opts.writeBinary ?? (async () => {}),
  ensureDir: opts.ensureDir ?? (async () => {}),
  deleteDir:
    opts.deleteDir ??
    (async (path: string) => {
      opts.captured?.deletedDirs.push(path);
    }),
  uploadStream: opts.uploadStream,
  downloadStream: opts.downloadStream,
});

const fakeStore = (opts: Partial<LocalStore> = {}): LocalStore => ({
  loadConfig: opts.loadConfig ?? (async () => null),
  saveBookConfig: opts.saveBookConfig ?? (async () => {}),
  loadBookFile: opts.loadBookFile ?? (async () => null),
  resolveLocalBookPath: opts.resolveLocalBookPath ?? (async () => null),
  saveBookFile: opts.saveBookFile ?? (async () => {}),
  prepareLocalBookPath: opts.prepareLocalBookPath ?? (async () => '/local/dst'),
  loadBookCover: opts.loadBookCover ?? (async () => null),
  saveBookCover: opts.saveBookCover ?? (async () => {}),
  addBookToLibrary: opts.addBookToLibrary ?? (async () => {}),
  updateBookMetadata: opts.updateBookMetadata ?? (async () => {}),
  markBooksUploaded: opts.markBooksUploaded ?? (async () => {}),
  deleteBookLocally: opts.deleteBookLocally ?? (async () => {}),
});

describe('FileSyncEngine BookOrbit exclusions', () => {
  test('uploadBook rejects BookOrbit-synced books with no-source', async () => {
    const engine = new FileSyncEngine(fakeProvider(), fakeStore());
    const boBook = makeBook('bo-upload-1', {
      metadata: {
        title: 'BO Book',
        author: 'A',
        language: 'en',
        bookOrbitSource: 'bookorbit-ebook://1/2',
      },
    });
    const res = await engine.pushBookFile(boBook);
    expect(res).toEqual({ uploaded: false, reason: 'no-source' });
  });

  test('syncLibrary excludes undownloaded stubs and sync-removed tombstones, but propagates user deletion of synced BookOrbit book', async () => {
    const captured: Captured = { writes: [], deletedDirs: [] };
    const remoteIndex: RemoteLibraryIndex = {
      schemaVersion: 1,
      updatedAt: 500,
      books: [
        makeBook('stub-undownloaded', {
          updatedAt: 600,
          metadata: {
            title: 'Stub',
            author: 'A',
            language: 'en',
            bookOrbitSource: 'bookorbit-ebook://1/10',
          },
        }),
        makeBook('tombstone-removed', {
          updatedAt: 600,
          metadata: {
            title: 'Removed',
            author: 'A',
            language: 'en',
            bookOrbitSource: 'bookorbit-ebook://1/11',
          },
        }),
        makeBook('user-deleted-bo', {
          updatedAt: 100,
          uploadedAt: 100,
          metadata: {
            title: 'User Deleted',
            author: 'A',
            language: 'en',
            bookOrbitSource: 'bookorbit-ebook://1/12',
          },
        }),
      ],
    };
    const addBookToLibrary = vi.fn(async () => {});
    const provider = fakeProvider({
      captured,
      readText: async (path) => {
        if (path.endsWith('library.json')) return JSON.stringify(remoteIndex);
        return null;
      },
      list: async () => [
        { name: 'stub-undownloaded', isDirectory: true, path: '/books/stub-undownloaded' },
        { name: 'tombstone-removed', isDirectory: true, path: '/books/tombstone-removed' },
        { name: 'user-deleted-bo', isDirectory: true, path: '/books/user-deleted-bo' },
      ],
    });
    const engine = new FileSyncEngine(provider, fakeStore({ addBookToLibrary }));

    const books: Book[] = [
      makeBook('stub-undownloaded', {
        downloadedAt: null,
        metadata: {
          title: 'Stub',
          author: 'A',
          language: 'en',
          bookOrbitSource: 'bookorbit-ebook://1/10',
        },
      }),
      makeBook('tombstone-removed', {
        deletedAt: 200,
        updatedAt: 200,
        metadata: {
          title: 'Removed',
          author: 'A',
          language: 'en',
          bookOrbitSyncRemoved: true,
        },
      }),
      makeBook('user-deleted-bo', {
        downloadedAt: null,
        uploadedAt: 100,
        deletedAt: 700,
        fileSyncDeletionRequestedAt: 700,
        updatedAt: 700,
        metadata: {
          title: 'User Deleted',
          author: 'A',
          language: 'en',
          bookOrbitSource: 'bookorbit-ebook://1/12',
        },
      }),
    ];

    const res = await engine.syncLibrary(books, {
      syncBooks: true,
      deviceId: 'dev-1',
    });
    expect(res.totalBooks).toBe(0);
    expect(addBookToLibrary).not.toHaveBeenCalled();
    expect(captured.deletedDirs.some((d) => d.includes('user-deleted-bo'))).toBe(true);
    const pushedIndex = JSON.parse(
      captured.writes.find((w) => w.path.endsWith('library.json'))!.body,
    ) as RemoteLibraryIndex;
    expect(pushedIndex.books.find((b) => b.hash === 'user-deleted-bo')?.deletedAt).toBe(700);
  });

  test('propagates user deletion of a FileSync-indexed BookOrbit book even when uploadedAt and syncedAt are unset', async () => {
    const captured: Captured = { writes: [], deletedDirs: [] };
    const remoteIndex: RemoteLibraryIndex = {
      schemaVersion: 1,
      updatedAt: 500,
      books: [
        makeBook('filesync-only-bo', {
          updatedAt: 100,
          metadata: {
            title: 'FileSync Only',
            author: 'A',
            language: 'en',
            bookOrbitSource: 'bookorbit-ebook://1/13',
          },
        }),
      ],
    };
    const provider = fakeProvider({
      captured,
      readText: async (path) => {
        if (path.endsWith('library.json')) return JSON.stringify(remoteIndex);
        return null;
      },
      list: async () => [
        { name: 'filesync-only-bo', isDirectory: true, path: '/books/filesync-only-bo' },
      ],
    });
    const engine = new FileSyncEngine(provider, fakeStore());
    const books: Book[] = [
      makeBook('filesync-only-bo', {
        downloadedAt: null,
        deletedAt: 700,
        fileSyncDeletionRequestedAt: 700,
        updatedAt: 700,
        metadata: {
          title: 'FileSync Only',
          author: 'A',
          language: 'en',
          bookOrbitSource: 'bookorbit-ebook://1/13',
        },
      }),
    ];

    const res = await engine.syncLibrary(books, { syncBooks: true, deviceId: 'dev-1' });
    expect(res.totalBooks).toBe(0);
    expect(captured.deletedDirs.some((d) => d.includes('filesync-only-bo'))).toBe(true);
    const pushedIndex = JSON.parse(
      captured.writes.find((w) => w.path.endsWith('library.json'))!.body,
    ) as RemoteLibraryIndex;
    expect(pushedIndex.books.find((b) => b.hash === 'filesync-only-bo')?.deletedAt).toBe(700);
  });
});
