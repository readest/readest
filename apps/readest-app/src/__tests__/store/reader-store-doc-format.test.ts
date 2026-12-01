// @vitest-environment node
// A book streamed from Audiobookshelf keeps `format: 'ABS'` in the library, so
// the reader store records the format the document parsed as next to bookDoc.
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { md5 } from 'js-md5';

import type { BookData } from '@/store/bookDataStore';

vi.mock('@/store/bookDataStore', async () => {
  const { create } = await import('zustand');
  const useBookDataStore = create(() => ({
    booksData: {},
    clearBookData: () => useBookDataStore.setState({ booksData: {} }),
  }));
  return { useBookDataStore };
});
vi.mock('@/store/settingsStore', () => {
  const { create } = require('zustand');
  return { useSettingsStore: create(() => ({ settings: {} })) };
});
vi.mock('@/store/libraryStore', () => {
  const { create } = require('zustand');
  return { useLibraryStore: create(() => ({ library: [], getBookByHash: vi.fn() })) };
});
vi.mock('@/utils/misc', () => ({ uniqueId: vi.fn(() => 'uid') }));
vi.mock('@/services/nav', () => ({ updateToc: vi.fn() }));
vi.mock('@/utils/book', () => ({
  formatTitle: vi.fn((t: string) => t),
  getMetadataHash: vi.fn(() => 'hash'),
  getLocalBookFilename: vi.fn(() => 'issue.cbz'),
  getPrimaryLanguage: vi.fn(() => 'en'),
}));
vi.mock('@/utils/path', () => ({ getBaseFilename: vi.fn((n: string) => n) }));
vi.mock('@/services/constants', () => ({ SUPPORTED_LANGNAMES: {} }));
vi.mock('@/libs/document', () => ({ DocumentLoader: vi.fn() }));
vi.mock('@/services/opds/pseStream', () => ({
  isPseStreamFileName: () => false,
  openPseStreamBook: vi.fn(),
  parsePseStreamFileName: vi.fn(),
}));
vi.mock('@/services/opds/archiveHistory', () => ({ reopenOpdsArchive: vi.fn() }));
vi.mock('@/services/rss/feedBookUrl', () => ({ isFeedBookUrl: () => false }));
vi.mock('@/services/rss/feedReader', () => ({ openFeedBookDoc: vi.fn() }));

import { useReaderStore } from '@/store/readerStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import { DocumentLoader, type BookDoc } from '@/libs/document';
import { getOPDSArchivePreview, registerOPDSArchivePreview } from '@/services/opds/archivePreview';
import { reopenOpdsArchive } from '@/services/opds/archiveHistory';
import { getOpdsArchiveBookHash } from '@/services/opds/archiveSource';
import { RemoteFile } from '@/utils/file';

const book = { hash: 'stub', format: 'ABS', title: 'Streamed' };

const open = async (libraryBook: object = book, file = new File([], 'streamed.epub')) => {
  vi.mocked(DocumentLoader).mockImplementation(function () {
    const bookDoc = { metadata: { title: 'Streamed' }, sections: [], toc: [] };
    return { open: async () => ({ book: bookDoc, format: 'EPUB' }) };
  } as never);
  vi.mocked(useLibraryStore.getState().getBookByHash).mockReturnValue(libraryBook as never);
  const appService = {
    loadBookContent: async () => ({ file }),
    resolveNativeBookFilePath: async () => null,
    loadBookConfig: async () => ({ viewSettings: {}, updatedAt: 0 }),
  };
  await useReaderStore
    .getState()
    .initViewState({ getAppService: async () => appService } as never, 'stub', 'stub-1');
};

const bookData = () => (useBookDataStore.getState().booksData as Record<string, BookData>)['stub']!;

describe('readerStore records the parsed document format', () => {
  beforeEach(() => useBookDataStore.setState({ booksData: {} }));

  test('keeps the parsed format when the library entry is an Audiobookshelf stub', async () => {
    await open();
    expect(bookData().book?.format).toBe('ABS');
    expect(bookData().docFormat).toBe('EPUB');
  });

  test('carries it over when a cached document is reused', async () => {
    await open();
    vi.mocked(DocumentLoader).mockClear();
    await open();
    expect(DocumentLoader).not.toHaveBeenCalled();
    expect(bookData().docFormat).toBe('EPUB');
  });

  // KOReader Sync needs the id KOReader computes for the same file (#7088).
  test("keeps an Audiobookshelf ebook's partial MD5 with the book", async () => {
    // A file under 1 KiB is a single partialMD5 chunk: the md5 of all of it.
    const bytes = 'PK epub bytes';
    const ebook = { ...book, metadata: { title: 'Streamed', absMediaType: 'ebook' } };
    await open(ebook, new File([bytes], 'streamed.epub'));
    expect(bookData().book?.metadata?.absFileHash).toBe(md5(bytes));
  });

  // The server can replace an item's file under the same abs:// path.
  test('rehashes an Audiobookshelf ebook whose file was replaced', async () => {
    const bytes = 'PK new edition';
    const ebook = {
      ...book,
      metadata: { title: 'Streamed', absMediaType: 'ebook', absFileHash: md5('PK old edition') },
    };
    await open(ebook, new File([bytes], 'streamed.epub'));
    expect(bookData().book?.metadata?.absFileHash).toBe(md5(bytes));
  });

  test('opens the book when hashing an Audiobookshelf ebook stalls', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const stalled = new File(['PK'], 'streamed.epub');
      stalled.slice = () => ({ arrayBuffer: () => new Promise(() => {}) }) as never;
      const ebook = { ...book, metadata: { title: 'Streamed', absMediaType: 'ebook' } };
      let opened = false;
      void open(ebook, stalled).then(() => {
        opened = true;
      });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(opened).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

test('opens and closes a ranged OPDS comic without loading a local or library copy', async () => {
  const hash = 'archive';
  const doc: BookDoc = {
    metadata: { title: 'Archive', author: '', language: 'en' },
    rendition: { layout: 'pre-paginated' },
    dir: 'ltr',
    sections: [],
    splitTOCHref: () => [],
    getCover: async () => null,
  };
  const file = new RemoteFile('https://catalog.example/issue.cbz', 'issue.cbz');
  const close = vi.fn(async () => {});
  registerOPDSArchivePreview({
    book: { hash, title: 'Archive', author: '', format: 'CBZ', createdAt: 0, updatedAt: 0 },
    file,
    doc,
    close,
  });
  const loadBookContent = vi.fn();
  const appService = {
    loadBookContent,
    loadBookConfig: async () => ({ viewSettings: {}, updatedAt: 0 }),
  };
  const reader = useReaderStore.getState();
  await reader.initViewState({ getAppService: async () => appService } as never, hash, 'archive-1');
  expect(useBookDataStore.getState().booksData[hash]).toMatchObject({
    bookDoc: doc,
    file,
    docFormat: 'CBZ',
  });
  expect(loadBookContent).not.toHaveBeenCalled();
  reader.clearViewState('archive-1');
  expect(getOPDSArchivePreview(hash)).toBeUndefined();
  expect(close).toHaveBeenCalledOnce();
  expect(useBookDataStore.getState().booksData[hash]).toBeUndefined();
});

test('reopens a persisted OPDS comic at its saved position without importing a local file', async () => {
  const source = {
    catalogId: 'a'.repeat(32),
    publicationId: 'b'.repeat(32),
    feedPath: null,
    acquisitionId: 'c'.repeat(32),
    acquisitionIndex: 0,
  };
  const hash = getOpdsArchiveBookHash(null, source);
  const archiveMetadata = { title: 'Volume 12', author: 'Author', language: 'en' };
  const archive = {
    hash,
    title: archiveMetadata.title,
    author: archiveMetadata.author,
    format: 'CBZ' as const,
    createdAt: 1,
    updatedAt: 1,
    metadata: { ...archiveMetadata, opdsArchiveSource: source },
  };
  const doc: BookDoc = {
    metadata: archiveMetadata,
    rendition: { layout: 'pre-paginated' },
    dir: 'ltr',
    sections: [],
    splitTOCHref: () => [],
    getCover: async () => null,
  };
  const file = new RemoteFile('https://catalog.example/volume-12.cbz', 'volume-12.cbz');
  vi.mocked(reopenOpdsArchive).mockResolvedValue({ file, doc });
  vi.mocked(useLibraryStore.getState().getBookByHash).mockReturnValue(archive as never);

  const loadBookContent = vi.fn();
  const appService = {
    loadBookContent,
    exists: async () => false,
    loadBookConfig: async () => ({
      viewSettings: {},
      location: 'epubcfi(/6/16!)',
      progress: [8, 12],
      updatedAt: 1,
    }),
  };
  const reader = useReaderStore.getState();
  await reader.initViewState({ getAppService: async () => appService } as never, hash, `${hash}-1`);
  expect(useBookDataStore.getState().booksData[hash]).toMatchObject({
    book: { hash },
    docFormat: 'CBZ',
    config: { location: 'epubcfi(/6/16!)', progress: [8, 12] },
  });
  expect(reopenOpdsArchive).toHaveBeenCalledWith(archive);
  expect(loadBookContent).not.toHaveBeenCalled();
});

test('releases a ranged OPDS comic when another book replaces it in the reader', async () => {
  const hash = 'archive';
  const file = new RemoteFile('https://catalog.example/issue.cbz', 'issue.cbz');
  const close = vi.fn(async () => file.close());
  registerOPDSArchivePreview({
    book: { hash, title: 'Archive', author: '', format: 'CBZ', createdAt: 0, updatedAt: 0 },
    file,
    doc: {} as BookDoc,
    close,
  });
  const reader = useReaderStore.getState();
  reader.setBookKeys(['archive-1', 'archive-2']);
  reader.setBookKeys(['archive-2']);
  expect(close).not.toHaveBeenCalled();
  reader.setBookKeys(['another-1']);
  expect(close).toHaveBeenCalledOnce();
  expect(getOPDSArchivePreview(hash)).toBeUndefined();
});

test.each([
  false,
  true,
])('disregards a closed archive pane when loading finishes (rejected=%s)', async (rejected) => {
  const hash = 'parallelArchive';
  const initial = 'parallelArchive-1';
  const later = 'parallelArchive-2';
  const close = vi.fn(async () => {});
  registerOPDSArchivePreview({
    book: { hash, title: 'Archive', author: '', format: 'CBZ', createdAt: 0, updatedAt: 0 },
    file: new RemoteFile('https://catalog.example/issue.cbz', 'issue.cbz'),
    doc: {
      metadata: { title: 'Archive', author: '', language: 'en' },
      rendition: { layout: 'pre-paginated' },
      dir: 'ltr',
      sections: [],
      splitTOCHref: () => [],
      getCover: async () => null,
    },
    close,
  });
  const { promise, resolve, reject } = Promise.withResolvers<{
    viewSettings: object;
    updatedAt: number;
  }>();
  const config = { viewSettings: {}, updatedAt: 0 };
  const loadingConfig = vi.fn().mockResolvedValueOnce(config).mockReturnValueOnce(promise);
  const app = { getAppService: async () => ({ loadBookConfig: loadingConfig }) } as never;
  const reader = useReaderStore.getState();
  const openingInitial = reader.initViewState(app, hash, initial);
  reader.setBookKeys([initial]);
  await openingInitial;
  expect(reader.getViewState(initial)?.loading).toBe(false);

  const pending = reader.initViewState(app, hash, later, false);
  reader.setBookKeys([initial, later]);
  await vi.waitFor(() => expect(loadingConfig).toHaveBeenCalledTimes(2));
  expect(reader.getViewState(later)?.loading).toBe(true);
  reader.setBookKeys([initial]);
  expect(reader.getViewState(later)).toBeNull();
  try {
    if (rejected) reject(new Error('Cancelled pane could not load its config'));
    else resolve(config);
    await pending;
    expect(reader.getViewState(later)).toBeNull();
    expect(reader.getViewState(initial)?.loading).toBe(false);
    expect(close).not.toHaveBeenCalled();
  } finally {
    reader.setBookKeys([]);
  }
});

test('keeps a shared archive open when the second pane fails until the last reading pane closes', async () => {
  const hash = 'sharedArchive';
  const primary = 'sharedArchive-1';
  const secondary = 'sharedArchive-2';
  const close = vi.fn(async () => {});
  const doc: BookDoc = {
    metadata: { title: 'Archive', author: '', language: 'en' },
    rendition: { layout: 'pre-paginated' },
    dir: 'ltr',
    sections: [],
    splitTOCHref: () => [],
    getCover: async () => null,
  };
  const archive = {
    book: {
      hash,
      title: 'Archive',
      author: '',
      format: 'CBZ' as const,
      createdAt: 0,
      updatedAt: 0,
    },
    file: new RemoteFile('https://catalog.example/issue.cbz', 'issue.cbz'),
    doc,
    close,
  };
  registerOPDSArchivePreview(archive);
  const failed = new Error('The second pane could not load its config');
  const loadBookConfig = vi
    .fn()
    .mockResolvedValueOnce({ viewSettings: {}, updatedAt: 0 })
    .mockRejectedValueOnce(failed);
  const env = { getAppService: async () => ({ loadBookConfig }) } as never;
  const reader = useReaderStore.getState();

  try {
    reader.setBookKeys([primary]);
    await reader.initViewState(env, hash, primary);
    const openingSecondary = reader.initViewState(env, hash, secondary, false);
    reader.setBookKeys([primary, secondary]);
    await expect(openingSecondary).rejects.toBe(failed);
    expect(reader.getViewState(secondary)?.error).toBe('Failed to load book.');
    expect(reader.getViewState(primary)?.error).toBeNull();
    expect(useBookDataStore.getState().booksData[hash]?.bookDoc).toBe(doc);
    expect(getOPDSArchivePreview(hash)).toBe(archive);
    expect(close).not.toHaveBeenCalled();

    reader.setBookKeys([secondary]);
    expect(close).toHaveBeenCalledOnce();
    expect(getOPDSArchivePreview(hash)).toBeUndefined();
    expect(useBookDataStore.getState().booksData[hash]).toBeUndefined();
  } finally {
    reader.clearViewState(secondary);
    reader.setBookKeys([]);
  }
  expect(close).toHaveBeenCalledOnce();
});
