import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { BookOrbitBookCard } from '@/services/bookorbit/client';
import type { AppService } from '@/types/system';
import type { SystemSettings } from '@/types/settings';
import {
  removeBookOrbitLibraryBooks,
  syncBookOrbitLibrary,
} from '@/services/bookorbit/librarySync';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { md5, partialMD5 } from '@/utils/md5';

const server = vi.hoisted(() => ({
  cards: [] as BookOrbitBookCard[],
  fetchCover: vi.fn(async (_bookId: number) => new Response(new Uint8Array([1]))),
  /** Two parts of half an hour each. */
  getManifest: vi.fn(async (id: number) => ({
    book: { id },
    assets: [1, 2].map((n) => ({
      assetId: `aud_${n}`,
      sequence: n,
      format: 'mp3',
      durationMs: 1_800_000,
    })),
  })),
}));
vi.mock('@/services/bookorbit/createClient', () => ({
  createBookOrbitClient: () => ({
    getLibraries: async () => [{ id: 1, name: 'Mixed' }],
    getLibraryBooks: async () => server.cards,
    fetchCover: (bookId: number) => server.fetchCover(bookId),
    getManifest: (bookId: number) => server.getManifest(bookId),
  }),
}));
vi.mock('@/services/bookorbit/BookOrbitClient', () => ({
  BookOrbitClient: class {
    getFileHashes = async () => new Map([[101, 'ebook-hash']]);
  },
}));

const audio = { id: 201, format: 'm4b', role: 'primary' };
const ebook = { id: 101, format: 'epub', role: 'primary' };
const makeCard = (overrides: Partial<BookOrbitBookCard> = {}): BookOrbitBookCard => ({
  id: 7,
  title: 'Sample Audiobook',
  authors: ['Alice Author'],
  seriesName: 'Sample Series',
  seriesIndex: 2,
  tags: ['favorite'],
  readingProgress: null,
  readStatus: null,
  files: [audio],
  ...overrides,
});

const hash = md5('bookorbit://7');
const app = {
  exists: vi.fn(async () => false),
  createDir: async () => {},
  writeFile: vi.fn(async () => {}),
  generateCoverImageUrl: async () => 'blob:cover',
  loadLibraryBooks: async () => [],
  loadBookConfig: async () => ({}),
  saveLibraryBooks: vi.fn(async () => {}),
  saveSettings: async () => {},
} as unknown as AppService;

const shelf = () => useLibraryStore.getState().library.filter((book) => !book.deletedAt);
const sync = async (card: Partial<BookOrbitBookCard> | null = {}) => {
  server.cards = card ? [makeCard(card)] : [];
  await syncBookOrbitLibrary(app);
  return shelf()[0]!;
};
const change = (patch: Partial<Book>) =>
  useLibraryStore.setState({ library: [{ ...shelf()[0]!, ...patch }] });

beforeEach(() => {
  vi.clearAllMocks();
  server.fetchCover.mockReset();
  useLibraryStore.setState({ library: [], libraryLoaded: true });
  useSettingsStore.setState({
    settings: {
      bookorbit: { enabled: true, syncLibrary: true, userkey: 'key' },
    } as SystemSettings,
  });
});

// Audiobooks without an ebook in a BookOrbit library (#9386).
describe('BookOrbit audiobooks on the bookshelf', () => {
  it('lists an audiobook the player can open, with its length and cover', async () => {
    expect(await sync()).toMatchObject({
      hash,
      format: 'BOOKORBIT',
      filePath: 'bookorbit://7',
      title: 'Sample Audiobook',
      author: 'Alice Author',
      tags: ['favorite'],
      duration: 3600,
      coverHash: await partialMD5(new File([new Uint8Array([1])], 'cover.png')),
      metadata: { series: 'Sample Series', seriesIndex: 2 },
    });
    expect(server.fetchCover.mock.calls).toEqual([[7]]);
  });

  it('changes nothing and reads no manifest when the listing is the same', async () => {
    const listed = await sync();
    expect(await sync()).toBe(listed);
    expect(server.getManifest).toHaveBeenCalledTimes(1);
  });

  it('shows how far the audiobook was heard, in seconds, and its status', async () => {
    expect(await sync({ readingProgress: 25, readStatus: { status: 'reading' } })).toMatchObject({
      progress: [900, 3600],
      readingStatus: 'reading',
    });
    expect(await sync({ readingProgress: 100, readStatus: { status: 'read' } })).toMatchObject({
      progress: [3600, 3600],
      readingStatus: 'finished',
    });
  });

  it('keeps the exact position the player saved, and a status set here', async () => {
    await sync();
    const heard = { progress: [917, 3600] as [number, number] };
    change({ ...heard, readingStatus: 'abandoned', readingStatusUpdatedAt: 5 });
    const card = { readingProgress: 25, readStatus: { status: 'reading' } } as const;
    expect(await sync(card)).toMatchObject({ ...heard, readingStatus: 'abandoned' });
    expect(await sync({ readingProgress: null })).toMatchObject(heard);
  });

  it('keeps a title edited here', async () => {
    await sync();
    change({ title: 'My Title', metadataUpdatedAt: 5 });
    expect((await sync({ title: 'New Title' })).title).toBe('My Title');
  });

  it('lists the ebook when the book has one, and drops the audiobook entry', async () => {
    await sync();
    await sync({ files: [ebook, audio] });
    expect(shelf().map((book) => [book.hash, book.format])).toEqual([['ebook-hash', 'EPUB']]);
  });

  it('waits for a manifest the server could not give', async () => {
    server.getManifest.mockRejectedValueOnce(new Error('503'));
    expect(await sync()).toBeUndefined();
    expect(await sync()).toMatchObject({ hash, duration: 3600 });
  });

  it('waits for a length: without one the player has nothing to play', async () => {
    server.getManifest.mockResolvedValueOnce({ book: { id: 7 }, assets: [] });
    expect(await sync()).toBeUndefined();
    expect(await sync()).toMatchObject({ hash, duration: 3600 });
  });

  it('keeps a position the player saves while the sync is running', async () => {
    await sync();
    server.fetchCover.mockImplementationOnce(async () => {
      change({ progress: [1200, 3600], updatedAt: Date.now() + 1000 });
      return new Response(null, { status: 404 });
    });
    expect((await sync({ readingProgress: 25 })).progress).toEqual([1200, 3600]);
  });

  it('removes an audiobook the server no longer lists, and lists it again later', async () => {
    await sync();
    expect(await sync(null)).toBeUndefined();
    expect(await sync()).toMatchObject({ hash, deletedAt: null });
    expect(useLibraryStore.getState().library).toHaveLength(1);
  });

  it('removes its audiobooks when sync is turned off', async () => {
    await sync();
    // As file sync leaves a row that another device changed.
    change({ syncedAt: 5 });
    await removeBookOrbitLibraryBooks(app);
    expect(shelf()).toEqual([]);
  });

  // For a mixed library whose audiobooks are played in another app (#9995).
  it('leaves out audiobooks without an ebook when they are turned off', async () => {
    const setAudiobooks = (syncAudiobooks: boolean) =>
      useSettingsStore.setState({
        settings: {
          bookorbit: { enabled: true, syncLibrary: true, userkey: 'key', syncAudiobooks },
        } as SystemSettings,
      });
    const readAlong = makeCard({ id: 8, title: 'Read Along', files: [ebook, audio] });
    await sync();
    change({ progress: [917, 3600] });
    server.fetchCover.mockClear();
    server.getManifest.mockClear();

    setAudiobooks(false);
    server.cards = [makeCard({ hasCover: true }), readAlong, makeCard({ id: 9 })];
    await syncBookOrbitLibrary(app);
    expect(shelf().map((book) => book.title)).toEqual(['Read Along']);
    expect(shelf()[0]!.metadata?.bookOrbitHasAudiobook).toBe(true);
    expect(server.getManifest).not.toHaveBeenCalled();
    expect(server.fetchCover.mock.calls).toEqual([[8]]);

    setAudiobooks(true);
    server.cards = [makeCard()];
    await syncBookOrbitLibrary(app);
    expect(shelf()).toMatchObject([{ hash, progress: [917, 3600] }]);
  });

  it('leaves one the reader added from the OPDS catalog alone', async () => {
    const added: Book = {
      hash,
      format: 'BOOKORBIT',
      filePath: 'bookorbit://7',
      title: 'Title in the catalog',
      author: 'Alice Author',
      duration: 3600,
      createdAt: 1,
      updatedAt: 1,
      deletedAt: null,
    };
    useLibraryStore.setState({ library: [added] });
    expect(await sync()).toBe(added);
    await sync(null);
    await removeBookOrbitLibraryBooks(app);
    expect(shelf()).toEqual([added]);
  });
});

describe.each([
  ['an ebook', ebook],
  ['an audiobook', audio],
])('the BookOrbit cover of %s', (_kind, file) => {
  const card = { files: [file], hasCover: true };
  const failing = async () => new Response(null, { status: 503 });

  it('is fetched by the next sync when the download failed, and saved', async () => {
    server.fetchCover.mockImplementationOnce(failing);
    expect((await sync(card)).coverHash).toBeUndefined();

    const covered = await sync(card);
    expect(covered.coverHash).toBe(await partialMD5(new File([new Uint8Array([1])], 'cover.png')));
    expect(covered.coverImageUrl).toBe('blob:cover');
    expect(app.saveLibraryBooks).toHaveBeenLastCalledWith([covered]);

    expect(await sync(card)).toBe(covered);
    expect(server.fetchCover).toHaveBeenCalledTimes(2);
  });

  it('is not fetched again after the reader removed it', async () => {
    await sync(card);
    // As Book Details does; the file is gone, which is what `exists` says here.
    change({ coverImageUrl: '_blank' });
    expect((await sync(card)).coverImageUrl).toBe('_blank');
    expect(server.fetchCover).toHaveBeenCalledTimes(1);
  });

  it('gives way to one the reader chose while it was fetched', async () => {
    server.fetchCover.mockImplementationOnce(failing);
    await sync(card);
    server.fetchCover.mockImplementationOnce(async () => {
      change({ coverHash: 'mine', coverImageUrl: 'blob:mine' });
      vi.mocked(app.exists).mockResolvedValueOnce(true);
      return new Response(new Uint8Array([1]));
    });
    expect(await sync(card)).toMatchObject({ coverHash: 'mine', coverImageUrl: 'blob:mine' });
    expect(app.writeFile).not.toHaveBeenCalled();
  });

  it('gives way to one the reader chose while the next one was fetched', async () => {
    server.cards = [makeCard(card)];
    await syncBookOrbitLibrary(app);
    const first = shelf()[0]!;
    change({ coverHash: undefined, coverDownloadedAt: undefined });
    server.cards.push(makeCard({ id: 8, title: 'Another Audiobook', hasCover: true }));
    server.fetchCover.mockImplementation(async (bookId) => {
      if (bookId === 8) change({ coverHash: 'mine', coverImageUrl: 'blob:mine' });
      return new Response(new Uint8Array([1]));
    });
    await syncBookOrbitLibrary(app);
    expect(server.fetchCover.mock.calls).toEqual([[7], [7], [8]]);
    expect(shelf().find((book) => book.hash === first.hash)).toMatchObject({
      coverHash: 'mine',
      coverImageUrl: 'blob:mine',
    });
  });

  it('is asked for once per sync, also when the listing changed', async () => {
    server.fetchCover.mockImplementation(failing);
    await sync(card);
    await sync({ ...card, title: 'New Title' });
    expect(server.fetchCover).toHaveBeenCalledTimes(2);
  });

  it('is fetched for a book another device synced here', async () => {
    await sync(card);
    // The hash comes along, the file and the mark for it don't.
    change({ coverDownloadedAt: undefined, coverImageUrl: null, syncedAt: 5 });
    expect((await sync(card)).coverImageUrl).toBe('blob:cover');
  });

  it('is not asked for again when the server has none', async () => {
    server.fetchCover.mockImplementation(async () => new Response(null, { status: 404 }));
    await sync({ ...card, hasCover: false });
    await sync({ ...card, hasCover: false });
    expect(server.fetchCover).toHaveBeenCalledTimes(1);
  });

  it('is not asked for when the book was imported here', async () => {
    await sync(card);
    change({ coverDownloadedAt: undefined, downloadedAt: 5 });
    await sync(card);
    expect(server.fetchCover).toHaveBeenCalledTimes(1);
  });
});

it('asks once for the cover of an ebook whose file was replaced in BookOrbit', async () => {
  server.fetchCover.mockImplementationOnce(async () => new Response(null, { status: 503 }));
  await sync({ files: [ebook], hasCover: true });
  await sync({ files: [{ ...ebook, id: 102, fileHash: 'new-hash' }], hasCover: true });
  expect(shelf().map((book) => book.hash)).toEqual(['new-hash']);
  expect(server.fetchCover).toHaveBeenCalledTimes(2);
});
