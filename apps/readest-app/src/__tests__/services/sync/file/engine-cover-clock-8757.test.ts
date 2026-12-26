// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from 'vitest';

import type { Book, BookConfig } from '@/types/book';
import { FileSyncEngine } from '@/services/sync/file/engine';
import type { FileSyncProvider } from '@/services/sync/file/provider';
import type { LocalStore } from '@/services/sync/file/localStore';
import type { RemoteLibraryIndex } from '@/services/sync/file/wire';

/**
 * Full Sync must resolve covers by `coverUpdatedAt`, not by cover.png size
 * (#8757). Device B holds an old cover; device A has since set a new one and
 * synced it. B's Full Sync used to push its old cover.png over A's because the
 * sizes differed, and kept the old coverHash even after pulling the new bytes.
 */

const COVER = 'cover.png';
const NEW_COVER = new ArrayBuffer(200);
const OLD_COVER = new ArrayBuffer(100);

const makeBook = (overrides: Partial<Book> = {}): Book => ({
  hash: 'h1',
  format: 'EPUB',
  title: 'Book',
  sourceTitle: 'Book',
  author: 'Author',
  createdAt: 1,
  updatedAt: 100,
  ...overrides,
});

const makeIndex = (books: Book[]): RemoteLibraryIndex => ({
  schemaVersion: 1,
  updatedAt: 100,
  books,
  uploadedHashes: books.map((b) => b.hash),
});

const makeProvider = (
  index: RemoteLibraryIndex,
  readCover: () => Promise<ArrayBuffer | null> = async () => NEW_COVER,
): FileSyncProvider => ({
  rootPath: '/',
  readText: vi.fn(async (path: string) =>
    path.endsWith('library.json') ? JSON.stringify(index) : null,
  ),
  readBinary: vi.fn(async (path: string) => (path.endsWith(COVER) ? readCover() : null)),
  head: vi.fn(async (path: string) =>
    path.endsWith(COVER) ? { size: NEW_COVER.byteLength, etag: 'e' } : null,
  ),
  list: vi.fn(async () => []),
  writeText: vi.fn(async () => {}),
  writeBinary: vi.fn(async () => {}),
  ensureDir: vi.fn(async () => {}),
  deleteDir: vi.fn(async () => {}),
});

// The local cover.png starts as the old cover unless given; a pull overwrites
// it, as the real app store does.
const makeStore = (overrides: Partial<LocalStore> = {}, initial = OLD_COVER): LocalStore => {
  let cover = initial;
  return {
    ...baseStore(overrides),
    loadBookCover: async () => ({ bytes: cover, size: cover.byteLength }),
    saveBookCover: async (book, bytes) => {
      cover = bytes;
      await overrides.saveBookCover?.(book, bytes);
    },
  };
};

const baseStore = (overrides: Partial<LocalStore>): LocalStore => ({
  loadConfig: async (): Promise<BookConfig> => ({ updatedAt: 50, booknotes: [] }),
  saveBookConfig: async () => {},
  loadBookFile: async () => null,
  resolveLocalBookPath: async () => null,
  saveBookFile: async () => {},
  prepareLocalBookPath: async () => '/local/path',
  loadBookCover: async () => null,
  saveBookCover: async () => {},
  addBookToLibrary: async () => {},
  updateBookMetadata: async () => {},
  deleteBookLocally: async () => {},
  markBooksUploaded: async () => {},
  ...overrides,
});

const coverWrites = (provider: FileSyncProvider) =>
  (provider.writeBinary as ReturnType<typeof vi.fn>).mock.calls.filter(
    (call) => typeof call[0] === 'string' && (call[0] as string).endsWith(COVER),
  );

const publishedRow = (provider: FileSyncProvider, hash: string): Book | undefined => {
  const writes = (provider.writeText as ReturnType<typeof vi.fn>).mock.calls.filter(
    (call) => typeof call[0] === 'string' && (call[0] as string).endsWith('library.json'),
  );
  const last = writes[writes.length - 1];
  if (!last) return undefined;
  return (JSON.parse(last[1] as string) as RemoteLibraryIndex).books.find((b) => b.hash === hash);
};

// Device A's row in the index: a cover edit newer than anything device B has.
const remoteRow = makeBook({
  coverHash: 'new-cover',
  coverUpdatedAt: 500,
  metadataUpdatedAt: 500,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('FileSyncEngine cover clock (#8757)', () => {
  test('full sync pulls a newer remote cover even when the local metadata clock is newer', async () => {
    // B edited the title after A changed the cover, so B wins the metadata
    // clock — but A's cover is still the newer cover.
    const local = makeBook({
      title: 'Renamed on B',
      coverHash: 'old-cover',
      coverUpdatedAt: 50,
      metadataUpdatedAt: 600,
    });
    const provider = makeProvider(makeIndex([remoteRow]));
    const saveBookCover = vi.fn(async (_book: Book, _bytes: ArrayBuffer) => {});
    const updateBookMetadata = vi.fn(async (_book: Book) => {});
    const store = makeStore({ saveBookCover, updateBookMetadata });

    const engine = new FileSyncEngine(provider, store);
    const result = await engine.syncLibrary([local], {
      strategy: 'silent',
      syncBooks: false,
      fullSync: true,
      deviceId: 'phone',
    });

    expect(result.failures).toBe(0);
    expect(coverWrites(provider)).toHaveLength(0);
    expect(saveBookCover).toHaveBeenCalledTimes(1);
    expect(saveBookCover.mock.calls[0]![1]!.byteLength).toBe(NEW_COVER.byteLength);
    const saved = updateBookMetadata.mock.calls[0]![0]!;
    expect(saved.coverHash).toBe('new-cover');
    expect(saved.coverUpdatedAt).toBe(500);
    // B's own newer title survives.
    expect(saved.title).toBe('Renamed on B');
    expect(publishedRow(provider, 'h1')?.coverHash).toBe('new-cover');
  });

  test('a peer that pulled the new cover adopts its coverHash so the thumbnail refreshes', async () => {
    const local = makeBook({ coverHash: 'old-cover', coverUpdatedAt: 50, metadataUpdatedAt: 50 });
    const provider = makeProvider(makeIndex([remoteRow]));
    const updateBookMetadata = vi.fn(async (_book: Book) => {});
    const store = makeStore({ updateBookMetadata });

    const engine = new FileSyncEngine(provider, store);
    await engine.syncLibrary([local], {
      strategy: 'silent',
      syncBooks: false,
      fullSync: true,
      deviceId: 'phone',
    });

    const saved = updateBookMetadata.mock.calls[0]![0]!;
    expect(saved.coverHash).toBe('new-cover');
    expect(saved.coverUpdatedAt).toBe(500);
    // The re-pushed index keeps naming the new cover instead of the old one.
    expect(publishedRow(provider, 'h1')?.coverHash).toBe('new-cover');
    expect(publishedRow(provider, 'h1')?.coverUpdatedAt).toBe(500);
  });

  test('a failed cover pull never pushes the old cover over the newer one', async () => {
    const local = makeBook({ coverHash: 'old-cover', coverUpdatedAt: 50, metadataUpdatedAt: 600 });
    const provider = makeProvider(makeIndex([remoteRow]), async () => null);
    const updateBookMetadata = vi.fn(async (_book: Book) => {});
    const store = makeStore({ updateBookMetadata });

    const engine = new FileSyncEngine(provider, store);
    await engine.syncLibrary([local], {
      strategy: 'silent',
      syncBooks: false,
      fullSync: true,
      deviceId: 'phone',
    });

    expect(coverWrites(provider)).toHaveLength(0);
    // The row keeps naming the cover it actually holds, so the next run retries.
    const saved = updateBookMetadata.mock.calls[0]![0]!;
    expect(saved.coverHash).toBe('old-cover');
    expect(saved.coverUpdatedAt).toBe(50);
    expect(publishedRow(provider, 'h1')?.coverHash).toBe('new-cover');
  });

  test('send-only full sync does not overwrite a newer remote cover', async () => {
    const local = makeBook({ coverHash: 'old-cover', coverUpdatedAt: 50, metadataUpdatedAt: 600 });
    const provider = makeProvider(makeIndex([remoteRow]));
    const store = makeStore();

    const engine = new FileSyncEngine(provider, store);
    await engine.syncLibrary([local], {
      strategy: 'send',
      syncBooks: false,
      fullSync: true,
      deviceId: 'phone',
    });

    expect(coverWrites(provider)).toHaveLength(0);
    expect(publishedRow(provider, 'h1')?.coverHash).toBe('new-cover');
  });

  test('a peer row newer on another clock never pulls its older cover over a newer local one', async () => {
    // B set a cover while offline; A then read the book and synced, so the
    // index row wins on updatedAt but still carries A's older cover.png.
    const MINE = new ArrayBuffer(300);
    const local = makeBook({ updatedAt: 100, coverHash: 'mine', coverUpdatedAt: 900 });
    const peerRow = makeBook({ updatedAt: 800, coverHash: 'old-cover', coverUpdatedAt: 50 });
    const provider = makeProvider(makeIndex([peerRow]));
    const saveBookCover = vi.fn(async (_book: Book, _bytes: ArrayBuffer) => {});
    const store = makeStore({ saveBookCover }, MINE);

    const engine = new FileSyncEngine(provider, store);
    await engine.syncLibrary([local], {
      strategy: 'silent',
      syncBooks: false,
      fullSync: false,
      deviceId: 'phone',
    });

    expect(saveBookCover).not.toHaveBeenCalled();
    const writes = coverWrites(provider);
    expect(writes).toHaveLength(1);
    expect((writes[0]![1] as ArrayBuffer).byteLength).toBe(MINE.byteLength);
    expect(publishedRow(provider, 'h1')?.coverHash).toBe('mine');
  });

  test('the device holding the newer cover still pushes it', async () => {
    const local = makeBook({ coverHash: 'newest', coverUpdatedAt: 900, metadataUpdatedAt: 900 });
    const provider = makeProvider(makeIndex([remoteRow]));
    const store = makeStore();

    const engine = new FileSyncEngine(provider, store);
    const result = await engine.syncLibrary([local], {
      strategy: 'silent',
      syncBooks: false,
      fullSync: true,
      deviceId: 'laptop',
    });

    expect(coverWrites(provider)).toHaveLength(1);
    expect(result.coversUploaded).toBe(1);
    expect(publishedRow(provider, 'h1')?.coverHash).toBe('newest');
  });

  test('a failed cover upload stays pending until a later run uploads it', async () => {
    const MINE = new ArrayBuffer(300);
    const local = makeBook({ coverHash: 'mine', coverUpdatedAt: 900, metadataUpdatedAt: 900 });
    const peerRow = makeBook({ coverHash: 'old-cover', coverUpdatedAt: 50, metadataUpdatedAt: 50 });
    const provider = makeProvider(makeIndex([peerRow]));
    // Each run reads back the index the previous run published.
    let index = JSON.stringify(makeIndex([peerRow]));
    provider.readText = vi.fn(async (path: string) =>
      path.endsWith('library.json') ? index : null,
    );
    provider.writeText = vi.fn(async (path: string, text: string) => {
      if (path.endsWith('library.json')) index = text;
    });
    let coverFails = true;
    provider.writeBinary = vi.fn(async (path: string) => {
      if (coverFails && path.endsWith(COVER)) throw new Error('network');
    });
    const store = makeStore({}, MINE);
    const sync = () =>
      new FileSyncEngine(provider, store).syncLibrary([local], {
        strategy: 'silent',
        syncBooks: false,
        fullSync: false,
        deviceId: 'phone',
      });

    await sync();
    expect(coverWrites(provider)).toHaveLength(1);
    // The remote still holds the old cover.png, so the index keeps naming it.
    expect(publishedRow(provider, 'h1')?.coverHash).toBe('old-cover');
    expect(publishedRow(provider, 'h1')?.coverUpdatedAt).toBe(50);

    coverFails = false;
    const result = await sync();
    expect(result.coversUploaded).toBe(1);
    expect(publishedRow(provider, 'h1')?.coverHash).toBe('mine');
    expect(publishedRow(provider, 'h1')?.coverUpdatedAt).toBe(900);
  });
});
