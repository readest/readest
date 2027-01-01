// @vitest-environment node
import { describe, test, expect, beforeEach, vi } from 'vitest';

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => false,
  isWebAppPlatform: () => false,
}));

import { buildFeedBookUrl } from '@/services/rss/feedBookUrl';
import { saveBookMetadataEdit, saveKOSyncFilename } from '@/services/bookMetadataEdit';
import { pickFresherCover } from '@/app/library/utils/libraryUtils';
import { mergeBookMetadata } from '@/services/sync/file/merge';
import { useLibraryStore } from '@/store/libraryStore';
import { useBookDataStore } from '@/store/bookDataStore';
import type { Book } from '@/types/book';
import type { BookMetadata } from '@/libs/document';
import type { EnvConfigType } from '@/services/environment';
import type { AppService } from '@/types/system';

const makeBook = (overrides: Partial<Book> = {}): Book => ({
  hash: 'h1',
  format: 'EPUB',
  title: 'Old Title',
  author: 'Author',
  tags: ['obsidian-pending'],
  createdAt: 1,
  updatedAt: 2,
  ...overrides,
});

const metadata: BookMetadata = { title: 'New Title', author: 'Author', language: 'en' };

describe('saveBookMetadataEdit (#6584)', () => {
  let appService: Partial<AppService>;
  let envConfig: EnvConfigType;

  beforeEach(() => {
    appService = {
      saveLibraryBooks: vi.fn().mockResolvedValue(undefined),
      updateCoverImage: vi.fn().mockResolvedValue(undefined),
      computeCoverHash: vi.fn().mockResolvedValue(null),
    };
    envConfig = { getAppService: vi.fn().mockResolvedValue(appService as AppService) };
    useLibraryStore.getState().setLibrary([makeBook()]);
    useBookDataStore.setState({ booksData: {} });
  });

  test('clears the hash of a removed cover, on this device only (#10260)', async () => {
    const book = makeBook({ coverHash: 'cover', coverUpdatedAt: 5 });
    useLibraryStore.getState().setLibrary([book]);
    // The dialog still holds the book as it was before this cover was picked.
    const opened = { ...book, coverHash: 'before' };
    const removal = { ...metadata, coverImageUrl: '_blank' };
    await saveBookMetadataEdit(envConfig, opened, removal, [], true);
    expect(appService.updateCoverImage).toHaveBeenCalledWith(book, '_blank', undefined);
    const removed = useLibraryStore.getState().library[0]!;
    expect(removed).toMatchObject({ coverHash: null, coverImageUrl: '_blank' });
    // Not a newer edit: other devices keep their cover (#4544), and theirs
    // doesn't come back here.
    expect(pickFresherCover(book, removed).coverHash).toBe('cover');
    expect(pickFresherCover(removed, book).coverHash).toBeNull();
    expect(mergeBookMetadata(book, removed).coverHash).toBe('cover');
    expect(mergeBookMetadata(removed, book).coverHash).toBeNull();
  });

  test('refreshes an offline feed cover and uploads it when picked again (#9096)', async () => {
    const feed = makeBook({
      url: buildFeedBookUrl('https://librivox.org/rss/latest_releases'),
      uploadedAt: null,
      coverHash: 'previous',
      coverDownloadedAt: 1,
    });
    useLibraryStore.getState().setLibrary([feed]);
    appService.computeCoverHash = vi.fn(async () => 'custom');
    appService.uploadBookCover = vi.fn(async () => {});
    const pickCover = (loggedIn: boolean) =>
      saveBookMetadataEdit(
        envConfig,
        feed,
        { ...metadata, coverImageBlobUrl: 'blob:cover' },
        [],
        loggedIn,
      );
    await pickCover(false);
    expect(appService.uploadBookCover).not.toHaveBeenCalled();
    expect(useLibraryStore.getState().library[0]).toMatchObject({
      coverHash: 'custom',
      coverDownloadedAt: null,
    });
    await pickCover(true);
    expect(appService.uploadBookCover).toHaveBeenCalledOnce();
    expect(useLibraryStore.getState().library[0]).toMatchObject({
      uploadedAt: null,
      coverHash: 'custom',
      coverUpdatedAt: expect.any(Number),
      coverDownloadedAt: expect.any(Number),
    });
  });

  test('uploads the same feed cover again when an older version marked it as stored (#9096)', async () => {
    const feed = makeBook({
      url: buildFeedBookUrl('https://librivox.org/rss/latest_releases'),
      coverHash: 'custom',
      coverDownloadedAt: 1,
    });
    useLibraryStore.getState().setLibrary([feed]);
    appService.computeCoverHash = vi.fn(async () => 'custom');
    appService.uploadBookCover = vi.fn(async () => {});

    const edit = { ...metadata, coverImageBlobUrl: 'blob:cover' };
    await saveBookMetadataEdit(envConfig, feed, edit, [], true);

    expect(appService.uploadBookCover).toHaveBeenCalledOnce();
  });

  test('stamps a feed cover when its upload ends, so a pull meanwhile cannot hide it (#9096)', async () => {
    const feed = makeBook({ url: buildFeedBookUrl('https://librivox.org/rss/latest_releases') });
    useLibraryStore.getState().setLibrary([feed]);
    vi.useFakeTimers({ now: 1000, toFake: ['Date'] });
    appService.computeCoverHash = vi.fn(async () => 'custom');
    appService.uploadBookCover = vi.fn(async () => void vi.setSystemTime(11_000));

    const edit = { ...metadata, coverImageBlobUrl: 'blob:cover' };
    await saveBookMetadataEdit(envConfig, feed, edit, [], true).finally(() => vi.useRealTimers());

    expect(useLibraryStore.getState().library[0]?.coverUpdatedAt).toBe(11_000);
  });

  describe('progress saved while the cover is handled (#9130)', () => {
    const edit = () => ({ ...metadata, coverImageBlobUrl: 'blob:cover' });
    const turnPage = () =>
      useLibraryStore.getState().updateBookProgress('h1', [50, 100], 'reading');

    beforeEach(() => {
      const uploaded = makeBook({ uploadedAt: 1, coverHash: 'old', progress: [1, 100] });
      useLibraryStore.getState().setLibrary([uploaded]);
      useBookDataStore.setState({
        booksData: {
          h1: {
            id: 'h1',
            book: uploaded,
            file: null,
            config: null,
            bookDoc: null,
            isFixedLayout: false,
          },
        },
      });
      appService.computeCoverHash = vi.fn(async () => 'custom');
      appService.uploadBookCover = vi.fn(async () => {});
    });

    test.each([
      'updateCoverImage',
      'uploadBookCover',
    ] as const)('keeps progress saved during %s', async (step) => {
      appService[step] = vi.fn(async () => turnPage());

      await saveBookMetadataEdit(envConfig, makeBook(), edit(), [], true);

      expect(useLibraryStore.getState().library[0]).toMatchObject({
        title: 'New Title',
        progress: [50, 100],
        readingStatus: 'reading',
        coverHash: 'custom',
        coverUpdatedAt: expect.any(Number),
      });
      expect(useBookDataStore.getState().getBookData('h1')!.book).toMatchObject({
        title: 'New Title',
        coverHash: 'custom',
      });
    });

    test('saves the edit before the upload, without advertising the new cover', async () => {
      let saved: Book[] = [];
      let savedAtUpload: Book | undefined;
      appService.saveLibraryBooks = vi.fn(async (books: Book[]) => void (saved = books));
      appService.uploadBookCover = vi.fn(async () => void (savedAtUpload = saved[0]));

      await saveBookMetadataEdit(envConfig, makeBook(), edit(), [], true);

      expect(savedAtUpload).toMatchObject({ title: 'New Title', coverHash: 'old' });
      expect(savedAtUpload!.coverUpdatedAt).toBeUndefined();
      expect(saved[0]!.coverHash).toBe('custom');
    });

    test('keeps the edit and the old cover hash when the upload fails', async () => {
      appService.uploadBookCover = vi.fn().mockRejectedValue(new Error('offline'));

      await saveBookMetadataEdit(envConfig, makeBook(), edit(), [], true);

      const saved = useLibraryStore.getState().library[0]!;
      expect(saved).toMatchObject({
        title: 'New Title',
        coverHash: 'old',
        pickedCoverHash: 'custom',
      });
      expect(saved.coverUpdatedAt).toBeUndefined();
    });
  });

  test('persists the edited tags and metadata to the library', async () => {
    await saveBookMetadataEdit(envConfig, makeBook(), { ...metadata }, ['read'], false);

    const saved = useLibraryStore.getState().library[0]!;
    expect(saved.tags).toEqual(['read']);
    expect(saved.title).toBe('New Title');
    expect(appService.saveLibraryBooks).toHaveBeenCalledWith([saved]);
  });

  test('edits the library entry, not the stale snapshot the reader holds', async () => {
    useLibraryStore.getState().setLibrary([makeBook({ updatedAt: 500, readingStatus: 'reading' })]);

    await saveBookMetadataEdit(envConfig, makeBook(), { ...metadata }, [], false);

    const saved = useLibraryStore.getState().library[0]!;
    expect(saved.updatedAt).toBe(500);
    expect(saved.readingStatus).toBe('reading');
  });

  test('refreshes the book held by an open reader', async () => {
    useBookDataStore.setState({
      booksData: {
        h1: {
          id: 'h1',
          book: makeBook(),
          file: null,
          config: null,
          bookDoc: null,
          isFixedLayout: false,
        },
      },
    });

    await saveBookMetadataEdit(envConfig, makeBook(), { ...metadata }, ['read'], false);

    const readerBook = useBookDataStore.getState().getBookData('h1')!.book!;
    expect(readerBook.tags).toEqual(['read']);
    expect(readerBook.title).toBe('New Title');
  });
});

describe('saveKOSyncFilename (#7864)', () => {
  let appService: Partial<AppService>;
  let envConfig: EnvConfigType;
  const readerBook = makeBook({ metadata: { ...metadata, title: 'Reader Title' } });

  beforeEach(() => {
    appService = { saveLibraryBooks: vi.fn().mockResolvedValue(undefined) };
    envConfig = { getAppService: vi.fn().mockResolvedValue(appService as AppService) };
    useLibraryStore
      .getState()
      .setLibrary([makeBook({ metadata: { ...metadata }, updatedAt: 500 })]);
    useBookDataStore.setState({
      booksData: {
        h1: {
          id: 'h1',
          book: readerBook,
          file: null,
          config: null,
          bookDoc: null,
          isFixedLayout: false,
        },
      },
    });
  });

  test('stores the name in the synced metadata of the library and the open reader', async () => {
    await saveKOSyncFilename(envConfig, readerBook, 'Author - New Title.epub');

    const saved = useLibraryStore.getState().library[0]!;
    expect(saved.metadata).toEqual({ ...metadata, kosyncFilename: 'Author - New Title.epub' });
    expect(saved.metadataUpdatedAt).toBeGreaterThan(0);
    expect(saved.updatedAt).toBe(500);
    expect(appService.saveLibraryBooks).toHaveBeenCalledWith([saved]);
    const opened = useBookDataStore.getState().getBookData('h1')!.book!;
    expect(opened.metadata?.kosyncFilename).toBe('Author - New Title.epub');
    expect(opened.metadataUpdatedAt).toBe(saved.metadataUpdatedAt);
  });

  test('the open reader keeps the later of two overlapping saves', async () => {
    let finishFirstWrite!: () => void;
    appService.saveLibraryBooks = vi
      .fn()
      .mockImplementationOnce(() => new Promise<void>((resolve) => (finishFirstWrite = resolve)))
      .mockResolvedValue(undefined);

    const first = saveKOSyncFilename(envConfig, readerBook, 'First.epub');
    const second = saveKOSyncFilename(envConfig, readerBook, 'Second.epub');
    await second;
    finishFirstWrite();
    await first;

    const opened = useBookDataStore.getState().getBookData('h1')!.book!;
    expect(opened.metadata?.kosyncFilename).toBe('Second.epub');
  });

  test('clears the name so the book follows the File Name Format again', async () => {
    await saveKOSyncFilename(envConfig, readerBook, 'Author - New Title.epub');
    await saveKOSyncFilename(envConfig, readerBook, undefined);

    const saved = useLibraryStore.getState().library[0]!;
    expect(saved.metadata).toEqual(metadata);
    expect(useBookDataStore.getState().getBookData('h1')!.book!.metadata).not.toHaveProperty(
      'kosyncFilename',
    );
  });
});
