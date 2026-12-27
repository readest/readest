// @vitest-environment happy-dom
import React from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  label: 'main',
  sent: undefined as unknown,
  receive: (_event: { payload: unknown }) => {},
  appService: null as unknown,
  envConfig: null as unknown,
  user: null as unknown,
  initializedAppService: null as unknown,
}));

vi.mock('@tauri-apps/api/event', () => ({
  emit: async (_event: string, payload: unknown) => void (h.sent = payload),
  listen: async (_event: string, receive: typeof h.receive) => void (h.receive = receive),
}));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: h.label }) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));
vi.mock('@/services/environment', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/environment')>();
  return {
    ...actual,
    isTauriAppPlatform: () => true,
    isWebAppPlatform: () => false,
    getInitializedAppService: () => h.initializedAppService,
  };
});
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: h.envConfig, appService: h.appService }),
}));
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: h.user }),
}));
vi.mock('@/components/Dialog', () => ({
  default: ({ children, isOpen }: { children: React.ReactNode; isOpen: boolean }) =>
    isOpen ? React.createElement('div', { 'data-testid': 'dialog' }, children) : null,
}));
vi.mock('@/app/library/components/feeds/AddFeedModal', () => ({
  default: () => null,
}));
vi.mock('@/services/tts/ttsDownloadManager', () => ({
  ttsDownloadManager: {
    purgeBook: async (_hash: string, fn: () => Promise<void>) => fn(),
    removeBook: async () => {},
  },
}));
vi.mock('@/services/tts/providers/bookCacheStore', () => ({
  clearBookTTSDownloads: async () => {},
}));
vi.mock('@/services/tts/TTSSessionManager', () => ({
  ttsSessionManager: { stopBook: async () => {} },
}));
vi.mock('@/services/xray/xrayService', () => ({
  purgeBookXRay: async () => {},
}));
vi.mock('@/services/ai/bookIndexJobs', () => ({
  purgeBookIndexes: async () => {},
}));
vi.mock('@/services/ai/storage/aiStore', () => ({
  aiStore: { clearBookConversations: async () => {} },
}));
vi.mock('@/store/aiChatStore', () => ({
  useAIChatStore: { getState: () => ({ clearBook: () => {} }) },
}));
vi.mock('@/services/purgeCloudBookData', () => ({
  purgeCloudBookData: vi.fn(async () => {}),
}));

import { FeedsView } from '@/app/library/components/feeds/FeedsView';
import { BaseAppService, type SaveFileOptions } from '@/services/appService';
import { loadBookConfig, saveBookConfig } from '@/services/bookService';
import { deleteBook as cloudDeleteBook } from '@/services/cloudService';
import {
  COVER_THUMBNAIL_CACHE_DIR,
  getCoverThumbnailFilename,
} from '@/services/coverThumbnailService';
import { createFeedBook, feedBookHash } from '@/services/rss/feedBook';
import { isFeedArticleBook, removeFeedAndPurgeBooks } from '@/services/rss/feedRemoval';
import { handleOpenArticle, openFeedArticle } from '@/services/rss/articleIngest';
import { convertToEpub, stableIdentifier } from '@/services/send/conversion/convertToEpub';
import { readWebCover } from '@/services/webBookCovers';
import { pickFresherCover, pickFresherReadingStatus } from '@/app/library/utils/libraryUtils';
import { useBookDataStore } from '@/store/bookDataStore';
import { useFeedStore } from '@/store/feedStore';
import { useLibraryStore } from '@/store/libraryStore';
import { markBookDeleted } from '@/utils/book';
import { md5Fingerprint, partialMD5 } from '@/utils/md5';
import type { SchemaType } from '@/services/database/migrate';
import type { Book, BookConfig } from '@/types/book';
import type { DatabaseOpts, DatabaseService } from '@/types/database';
import type { RssFeed, RssFeedItem } from '@/types/rss';
import type { SystemSettings } from '@/types/settings';
import type {
  AppPlatform,
  AppService,
  BaseDir,
  FileItem,
  FileSystem,
  SaveLibraryBooksOptions,
  SelectDirectoryMode,
} from '@/types/system';
import type { EnvConfigType } from '@/services/environment';

class MemoryFs implements FileSystem {
  files = new Map<string, string | ArrayBuffer | File>();
  dirs = new Set<string>();

  private key(path: string, base: BaseDir) {
    const clean = path.replace(/^\/+|\/+$/g, '');
    return clean ? `${base}/${clean}` : base;
  }

  resolvePath(path: string, base: BaseDir) {
    return { baseDir: 0, basePrefix: async () => base, fp: path, base };
  }
  getURL(path: string) {
    return path;
  }
  async getBlobURL(path: string) {
    return `blob:${path}`;
  }
  async getImageURL(path: string) {
    return `img:${path}`;
  }
  async openFile(path: string, base: BaseDir) {
    const v = this.files.get(this.key(path, base));
    if (!v) throw new Error(`ENOENT: ${base}/${path}`);
    if (v instanceof File) return v;
    return new File([v], path.split('/').pop() || 'file');
  }
  async copyFile(srcPath: string, srcBase: BaseDir, dstPath: string, dstBase: BaseDir) {
    const v = this.files.get(this.key(srcPath, srcBase));
    if (v !== undefined) this.files.set(this.key(dstPath, dstBase), v);
  }
  async readFile(path: string, base: BaseDir, mode: 'text' | 'binary') {
    const v = this.files.get(this.key(path, base));
    if (v === undefined) throw new Error(`ENOENT: ${base}/${path}`);
    if (mode === 'text') {
      if (typeof v === 'string') return v;
      if (v instanceof File) return await v.text();
      return new TextDecoder().decode(v);
    }
    if (v instanceof ArrayBuffer) return v;
    if (v instanceof File) return await v.arrayBuffer();
    return new TextEncoder().encode(v).buffer;
  }
  async writeFile(path: string, base: BaseDir, content: string | ArrayBuffer | File) {
    const full = this.key(path, base);
    const parts = full.split('/');
    for (let i = 1; i < parts.length; i++) {
      this.dirs.add(parts.slice(0, i).join('/'));
    }
    this.files.set(full, content);
  }
  async removeFile(path: string, base: BaseDir) {
    this.files.delete(this.key(path, base));
  }
  async readDir(path: string, base: BaseDir): Promise<FileItem[]> {
    const prefix = `${this.key(path, base)}/`;
    const items: FileItem[] = [];
    for (const [k, v] of this.files.entries()) {
      if (k.startsWith(prefix)) {
        const size = typeof v === 'string' ? v.length : v instanceof File ? v.size : v.byteLength;
        items.push({ path: k.slice(prefix.length), size });
      }
    }
    return items;
  }
  async createDir(path: string, base: BaseDir) {
    this.dirs.add(this.key(path, base));
  }
  async removeDir(path: string, base: BaseDir) {
    const dirKey = this.key(path, base);
    const prefix = `${dirKey}/`;
    this.dirs.delete(dirKey);
    for (const d of Array.from(this.dirs)) {
      if (d.startsWith(prefix)) this.dirs.delete(d);
    }
    for (const k of Array.from(this.files.keys())) {
      if (k === dirKey || k.startsWith(prefix)) this.files.delete(k);
    }
  }
  async exists(path: string, base: BaseDir) {
    const full = this.key(path, base);
    if (this.files.has(full) || this.dirs.has(full)) return true;
    const prefix = `${full}/`;
    for (const k of this.files.keys()) {
      if (k.startsWith(prefix)) return true;
    }
    return false;
  }
  async stats() {
    return {
      isFile: true,
      isDirectory: false,
      size: 10,
      mtime: null,
      atime: null,
      birthtime: null,
    };
  }
  async getPrefix(base: BaseDir) {
    return `/tmp/${base}`;
  }
}

class TestAppService extends BaseAppService {
  override appPlatform: AppPlatform = 'tauri';
  override hasWindow = true;
  protected override fs: MemoryFs;
  savedLibraryCalls: Array<{ books: Book[]; options?: SaveLibraryBooksOptions }> = [];
  savedFeedsCalls: RssFeed[][] = [];
  initialFeeds: RssFeed[] = [];

  constructor(fs: MemoryFs, initialFeeds: RssFeed[] = []) {
    super();
    this.fs = fs;
    this.initialFeeds = initialFeeds;
  }

  override resolvePath(fp: string, base: BaseDir) {
    return this.fs.resolvePath(fp, base);
  }
  override getCoverImageUrl = (book: Book) => `asset://${book.hash}/cover.png`;
  override async loadFeeds() {
    return this.initialFeeds;
  }
  override async saveFeeds(feeds: RssFeed[]) {
    this.savedFeedsCalls.push(feeds);
    await super.saveFeeds(feeds);
  }
  override async saveLibraryBooks(books: Book[], options?: SaveLibraryBooksOptions) {
    this.savedLibraryCalls.push({ books: books.map((b) => ({ ...b })), options });
    await super.saveLibraryBooks(books, options);
  }
  override async loadBookConfig(book: Book, settings: SystemSettings) {
    return loadBookConfig(this.fs, book, settings);
  }
  override async saveBookConfig(book: Book, config: BookConfig, settings?: SystemSettings) {
    return saveBookConfig(this.fs, book, config, settings);
  }
  async init() {}
  async setCustomRootDir(_customRootDir: string): Promise<void> {
    throw new Error('Not implemented in TestAppService');
  }
  async selectDirectory(_mode: SelectDirectoryMode): Promise<string> {
    throw new Error('Not implemented in TestAppService');
  }
  async selectFiles(_name: string, _extensions: string[]): Promise<string[]> {
    throw new Error('Not implemented in TestAppService');
  }
  async saveFile(
    _filename: string,
    _content: string | ArrayBuffer | null,
    _options?: SaveFileOptions,
  ): Promise<boolean> {
    throw new Error('Not implemented in TestAppService');
  }
  async saveImageToGallery(
    _filename: string,
    _content: ArrayBuffer,
    _mimeType: string,
  ): Promise<boolean> {
    throw new Error('Not implemented in TestAppService');
  }
  async ask(_message: string): Promise<boolean> {
    throw new Error('Not implemented in TestAppService');
  }
  async openDatabase(
    _schema: SchemaType,
    _path: string,
    _base: BaseDir,
    _opts?: DatabaseOpts,
  ): Promise<DatabaseService> {
    throw new Error('Not implemented in TestAppService');
  }
}

const makeSettings = (): SystemSettings =>
  ({ globalViewSettings: {}, syncCategories: { book: false } }) as unknown as SystemSettings;

const SAMPLE_ARTICLE_HTML = `<article><h1>Deep Dive into RSS</h1><p>${'Newsletter content paragraph. '.repeat(25)}</p></article>`;

const makeFeed = (overrides: Partial<RssFeed> = {}): RssFeed => ({
  id: 'https://example.substack.com/feed',
  url: 'https://example.substack.com/feed',
  title: 'Example Newsletter',
  addedAt: 1000,
  lastFetchedAt: 1000,
  items: [
    {
      id: 'post-1',
      title: 'Deep Dive into RSS',
      link: 'https://example.substack.com/p/deep-dive',
      contentHtml: SAMPLE_ARTICLE_HTML,
      read: true,
    },
  ],
  ...overrides,
});

const makeArticleBook = (hash: string, feed: RssFeed, overrides: Partial<Book> = {}): Book => ({
  hash,
  format: 'EPUB',
  title: 'Deep Dive into RSS',
  author: 'Writer',
  groupId: md5Fingerprint(feed.title),
  groupName: feed.title,
  createdAt: 1000,
  updatedAt: 2000,
  downloadedAt: 1000,
  uploadedAt: null,
  deletedAt: null,
  progress: [8, 10],
  readingStatus: 'finished',
  readingStatusUpdatedAt: 2000,
  coverImageUrl: `asset://${hash}/cover.png`,
  ...overrides,
});

const seedBookFiles = async (fs: MemoryFs, book: Book, settings: SystemSettings) => {
  await fs.writeFile(`${book.hash}/cover.png`, 'Books', new Uint8Array([1, 2, 3]).buffer);
  await fs.writeFile(`${book.hash}/${book.title}.epub`, 'Books', new Uint8Array([4, 5, 6]).buffer);
  await saveBookConfig(
    fs,
    book,
    { progress: [8, 10], location: 'epubcfi(/6/8!/4/2)', updatedAt: 2000 },
    settings,
  );
  await fs.writeFile(
    `${COVER_THUMBNAIL_CACHE_DIR}/${getCoverThumbnailFilename(book)}`,
    'Cache',
    new Uint8Array([7, 8, 9]).buffer,
  );
  await fs.writeFile(
    `cover-thumbnails/${book.hash}/thumb.jpg`,
    'Cache',
    new Uint8Array([7, 8, 9]).buffer,
  );
};

describe('newsletter purge and removal (#9348)', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    h.label = 'main';
    h.sent = undefined;
    h.user = null;
    h.initializedAppService = null;
    useFeedStore.setState({ feeds: [] });
    useLibraryStore.setState({
      library: [],
      libraryLoaded: true,
      hashIndex: new Map(),
      visibleLibrary: [],
      groups: {},
      coverThumbnails: new Map(),
    });
    useBookDataStore.setState({ booksData: {} });
  });

  test('re-converting the same newsletter article yields a deterministic EPUB hash', async () => {
    const first = await convertToEpub({
      kind: 'article',
      html: SAMPLE_ARTICLE_HTML,
      url: 'https://example.substack.com/p/deep-dive',
    });
    const second = await convertToEpub({
      kind: 'article',
      html: SAMPLE_ARTICLE_HTML,
      url: 'https://example.substack.com/p/deep-dive',
    });
    const hash1 = await partialMD5(first.file);
    const hash2 = await partialMD5(second.file);
    expect(hash1).toBeTruthy();
    expect(hash2).toBe(hash1);
  });

  test('removing a feed erases article progress, Finished status, covers/thumbnails and library rows so re-subscribing starts fresh', async () => {
    const fs = new MemoryFs();
    const settings = makeSettings();
    const feed = makeFeed();
    const converted = await convertToEpub({
      kind: 'article',
      html: SAMPLE_ARTICLE_HTML,
      url: feed.items[0]!.link,
    });
    const articleHash = await partialMD5(converted.file);
    const articleBook = makeArticleBook(articleHash, feed);
    const unrelatedBook: Book = {
      hash: 'unrelated-book-hash-000000000000',
      format: 'EPUB',
      title: 'My Owned Novel',
      author: 'Author',
      createdAt: 1000,
      updatedAt: 1000,
      downloadedAt: 1000,
      uploadedAt: null,
      deletedAt: null,
      progress: [4, 10],
      readingStatus: 'reading',
    };

    await seedBookFiles(fs, articleBook, settings);
    await seedBookFiles(fs, unrelatedBook, settings);

    const service = new TestAppService(fs, [feed]);
    h.appService = service;
    h.envConfig = { getAppService: async () => service } as EnvConfigType;

    useLibraryStore.getState().setLibrary([articleBook, unrelatedBook]);
    useLibraryStore
      .getState()
      .setBookCoverThumbnail(
        articleHash,
        null,
        `asset:///tmp/Cache/${COVER_THUMBNAIL_CACHE_DIR}/${articleHash}-legacy.jpg`,
      );
    useBookDataStore.setState({
      booksData: {
        [articleHash]: {
          id: articleHash,
          book: articleBook,
          file: null,
          config: { progress: [8, 10], location: 'epubcfi(/6/8!/4/2)', updatedAt: 2000 },
          bookDoc: null,
          isFixedLayout: false,
        },
      },
    });

    render(React.createElement(FeedsView, { onClose: vi.fn() }));
    await screen.findByText('Example Newsletter');

    fireEvent.click(screen.getByRole('button', { name: 'Remove feed' }));

    await waitFor(() => {
      expect(useFeedStore.getState().feeds).toHaveLength(0);
    });
    await waitFor(() => {
      expect(
        useLibraryStore
          .getState()
          .getVisibleLibrary()
          .find((b) => b.hash === articleHash),
      ).toBeUndefined();
      expect(useLibraryStore.getState().getBookByHash(articleHash)?.deletedAt).toBeTruthy();
    });

    // Local user data for the newsletter article is completely erased.
    expect(await fs.exists(`${articleHash}/config.json`, 'Books')).toBe(false);
    expect(await fs.exists(`${articleHash}/cover.png`, 'Books')).toBe(false);
    expect(await fs.exists(`${COVER_THUMBNAIL_CACHE_DIR}/${articleHash}-legacy.jpg`, 'Cache')).toBe(
      false,
    );
    expect(await fs.exists(`cover-thumbnails/${articleHash}/thumb.jpg`, 'Cache')).toBe(false);
    expect(useLibraryStore.getState().coverThumbnails.has(articleHash)).toBe(false);
    expect(useBookDataStore.getState().getBookData(articleHash)).toBeNull();

    // Unrelated user-owned books remain untouched.
    expect(useLibraryStore.getState().getBookByHash(unrelatedBook.hash)).toBeDefined();
    expect(await fs.exists(`${unrelatedBook.hash}/config.json`, 'Books')).toBe(true);

    // Re-subscribing and re-opening the same article starts fresh with the same hash.
    await useFeedStore.getState().addFeed(feed.url, async () => ({
      title: feed.title,
      items: [{ ...feed.items[0]!, read: false }],
    }));
    const reSubscribedFeed = useFeedStore.getState().feeds[0]!;
    expect(reSubscribedFeed.items[0]!.read).toBe(false);

    const reopened = await openFeedArticle({
      item: reSubscribedFeed.items[0]!,
      feed: reSubscribedFeed,
      books: useLibraryStore.getState().library,
      appService: service as unknown as AppService,
      settings,
      isLoggedIn: false,
      translate: (k) => k,
      convert: async () => converted,
      ingest: async (opts) => ({
        hash: await partialMD5(opts.file as File),
        format: 'EPUB',
        title: 'Deep Dive into RSS',
        author: 'Writer',
        groupId: opts.groupId,
        groupName: opts.groupName,
        createdAt: 3000,
        updatedAt: 3000,
        downloadedAt: 3000,
        uploadedAt: null,
        deletedAt: null,
      }),
    });

    expect(reopened.hash).toBe(articleHash);
    expect(reopened.progress).toBeUndefined();
    expect(reopened.readingStatus).toBeUndefined();
    const freshConfig = await service.loadBookConfig(reopened, settings);
    expect(freshConfig.progress).toBeUndefined();
    expect(freshConfig.location).toBeUndefined();
  });

  test('cross-window consistency: removing a feed broadcasts purge so a stale reader window cannot save progress back', async () => {
    const fs = new MemoryFs();
    const settings = makeSettings();
    const feed = makeFeed();
    const articleHash = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const articleBook = makeArticleBook(articleHash, feed);
    await seedBookFiles(fs, articleBook, settings);

    const service = new TestAppService(fs, [feed]);
    const saveBookConfigSpy = vi.spyOn(service, 'saveBookConfig');
    h.appService = service;
    h.envConfig = { getAppService: async () => service } as EnvConfigType;

    useLibraryStore.getState().setLibrary([articleBook]);

    render(React.createElement(FeedsView, { onClose: vi.fn() }));
    await screen.findByText('Example Newsletter');

    h.label = 'main';
    fireEvent.click(screen.getByRole('button', { name: 'Remove feed' }));

    await waitFor(() => {
      expect(h.sent).toEqual({ bookHash: articleHash, sourceLabel: 'main' });
    });

    // Simulate a separate reader window holding the book open before receiving the purge.
    useLibraryStore.getState().setLibrary([articleBook]);
    useBookDataStore.setState({
      booksData: {
        [articleHash]: {
          id: articleHash,
          book: articleBook,
          file: null,
          config: { progress: [8, 10], updatedAt: 2000 },
          bookDoc: null,
          isFixedLayout: false,
        },
      },
    });
    h.label = 'reader-1';
    h.receive({ payload: h.sent });

    saveBookConfigSpy.mockClear();
    await useBookDataStore
      .getState()
      .saveConfig(
        h.envConfig as EnvConfigType,
        `${articleHash}-view`,
        { progress: [8, 10], updatedAt: 2000 },
        settings,
      );

    expect(saveBookConfigSpy).not.toHaveBeenCalled();
    expect(useLibraryStore.getState().getBookByHash(articleHash)).toBeUndefined();
  });

  test('failure isolation: one failing article book does not strand purging the rest of the feed', async () => {
    const fs = new MemoryFs();
    const settings = makeSettings();
    const feed = makeFeed({
      items: [
        {
          id: 'post-1',
          title: 'Article One',
          link: 'https://example.substack.com/p/one',
          read: true,
        },
        {
          id: 'post-2',
          title: 'Article Two',
          link: 'https://example.substack.com/p/two',
          read: true,
        },
      ],
    });
    const book1 = makeArticleBook('11111111111111111111111111111111', feed, {
      title: 'Article One',
    });
    const book2 = makeArticleBook('22222222222222222222222222222222', feed, {
      title: 'Article Two',
    });
    const ownedBook: Book = {
      hash: '33333333333333333333333333333333',
      format: 'EPUB',
      title: 'Owned Book',
      author: 'Author',
      createdAt: 1000,
      updatedAt: 1000,
      downloadedAt: 1000,
      uploadedAt: null,
      deletedAt: null,
    };
    await seedBookFiles(fs, book1, settings);
    await seedBookFiles(fs, book2, settings);

    const service = new TestAppService(fs, [feed]);
    const realDeleteBook = service.deleteBook.bind(service);
    const deleteBookSpy = vi
      .spyOn(service, 'deleteBook')
      .mockImplementation(async (book, action) => {
        if (book.hash === book1.hash) throw new Error('EACCES: locked');
        return realDeleteBook(book, action);
      });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    h.appService = service;
    h.envConfig = { getAppService: async () => service } as EnvConfigType;
    useLibraryStore.getState().setLibrary([book1, book2, ownedBook]);

    render(React.createElement(FeedsView, { onClose: vi.fn() }));
    await screen.findByText('Example Newsletter');
    fireEvent.click(screen.getByRole('button', { name: 'Remove feed' }));

    await waitFor(() => {
      expect(useFeedStore.getState().feeds).toHaveLength(0);
    });
    await waitFor(() => {
      expect(
        useLibraryStore
          .getState()
          .getVisibleLibrary()
          .map((b) => b.hash),
      ).toEqual([book1.hash, ownedBook.hash]);
    });

    expect(deleteBookSpy).toHaveBeenCalledWith(
      expect.objectContaining({ hash: book1.hash }),
      'purge',
    );
    expect(deleteBookSpy).toHaveBeenCalledWith(
      expect.objectContaining({ hash: book2.hash }),
      'purge',
    );
    expect(await fs.exists(`${book2.hash}/config.json`, 'Books')).toBe(false);
    errorSpy.mockRestore();
  });

  test('plain delete and purge of a virtual feed book erase progress, Finished status, cover cache, and outrank stale cloud state on re-subscribe', async () => {
    const fs = new MemoryFs();
    const settings = makeSettings();
    const feedUrl = 'https://example.substack.com/feed';
    const feedBook = createFeedBook(feedUrl, { title: 'Example Newsletter', items: [] });
    feedBook.progress = [9, 10];
    feedBook.readingStatus = 'finished';
    feedBook.readingStatusUpdatedAt = 2000;
    feedBook.coverHash = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    feedBook.coverUpdatedAt = 2000;
    feedBook.updatedAt = 2000;
    await seedBookFiles(fs, feedBook, settings);

    const thumbFile = `${COVER_THUMBNAIL_CACHE_DIR}/${getCoverThumbnailFilename(feedBook)}`;
    expect(await fs.exists(thumbFile, 'Cache')).toBe(true);

    const service = new TestAppService(fs, []);
    const envConfig = { getAppService: async () => service } as EnvConfigType;
    useLibraryStore.getState().setLibrary([feedBook]);
    const thumbHash = getCoverThumbnailFilename(feedBook).slice(feedBook.hash.length + 1, -4);
    useLibraryStore
      .getState()
      .setBookCoverThumbnail(feedBook.hash, thumbHash, `asset:///tmp/Cache/${thumbFile}`);
    expect(useLibraryStore.getState().coverThumbnails.has(feedBook.hash)).toBe(true);

    // Purge wipes Books/<hash>/ and native cover-thumbnails/v3/<hash>-*.jpg.
    await cloudDeleteBook(fs, feedBook, 'purge');
    expect(await fs.exists(`${feedBook.hash}/config.json`, 'Books')).toBe(false);
    expect(await fs.exists(`${feedBook.hash}/cover.png`, 'Books')).toBe(false);
    expect(await fs.exists(thumbFile, 'Cache')).toBe(false);

    // Even a plain delete (purge=false) on a feed book clears progress and Finished status.
    markBookDeleted(feedBook, 3000, false);
    expect(feedBook.progress).toBeNull();
    expect(feedBook.readingStatus).toBeUndefined();

    // Updating the library store with the deleted row evicts its cached thumbnail.
    await useLibraryStore.getState().updateBook(envConfig, feedBook);
    expect(useLibraryStore.getState().coverThumbnails.has(feedBook.hash)).toBe(false);

    // Re-subscribing produces a fresh feed book that beats any stale cloud row.
    const staleCloud: Book = {
      ...createFeedBook(feedUrl, { title: 'Example Newsletter', items: [] }),
      progress: [9, 10],
      readingStatus: 'finished',
      readingStatusUpdatedAt: 2000,
      coverHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      coverUpdatedAt: 2000,
      updatedAt: 2000,
    };
    const resubscribed = (
      createFeedBook as (u: string, p: { title: string; items: RssFeedItem[] }, e?: Book) => Book
    )(feedUrl, { title: 'Example Newsletter', items: [] }, feedBook);
    expect(resubscribed.hash).toBe(feedBookHash(feedUrl));
    expect(pickFresherReadingStatus(resubscribed, staleCloud).readingStatus).toBeUndefined();
    expect(pickFresherCover(resubscribed, staleCloud).coverHash).toBeNull();
  });

  test('deleting a single newsletter article evicts the web cover cache and resets its feed item read flag', async () => {
    const fs = new MemoryFs();
    const feed = makeFeed({ items: [{ ...makeFeed().items[0]!, read: false }] });
    useFeedStore.setState({ feeds: [feed] });

    const articleHash = 'cccccccccccccccccccccccccccccccc';
    const articleBook = makeArticleBook(articleHash, feed, { coverHash: undefined });
    await fs.writeFile(`${articleHash}/cover.png`, 'Books', new File(['old-cover'], 'cover.png'));

    // Open article through handleOpenArticle (marks item read and links bookHash).
    await handleOpenArticle({} as never, {
      openArticle: async () => articleBook,
      updateBooks: async () => {},
      markRead: (bookHash?: string) =>
        (
          useFeedStore.getState().markItemRead as (
            f: string,
            i: string,
            r?: boolean,
            h?: string,
          ) => void
        )(feed.id, feed.items[0]!.id, true, bookHash),
      navigate: () => {},
      onError: () => {},
    });
    expect(useFeedStore.getState().feeds[0]!.items[0]!.read).toBe(true);

    // Prime the web in-memory cover LRU cache.
    const webService = new TestAppService(fs, [feed]);
    webService.appPlatform = 'web';
    h.initializedAppService = webService;
    const firstCover = await readWebCover(articleBook, false);
    expect(await firstCover?.text()).toBe('old-cover');

    // Deleting/purging the book evicts the web cover cache and resets the feed item read flag.
    await cloudDeleteBook(fs, articleBook, 'purge');
    const reset = (
      useFeedStore.getState() as unknown as { resetItemForBook?: (b: Book) => boolean }
    ).resetItemForBook;
    const changed = reset?.(articleBook);
    expect(changed).toBe(true);
    expect(useFeedStore.getState().feeds[0]!.items[0]!.read).toBe(false);

    // A subsequent web cover read does not return the stale cached File.
    const afterPurgeCover = await readWebCover(articleBook, false);
    expect(afterPurgeCover).toBeNull();
  });

  test('removing a feed preserves external in-place source files while wiping Books/<hash>/ sidecars', async () => {
    const fs = new MemoryFs();
    const settings = makeSettings();
    const feed = makeFeed();
    const articleHash = 'dddddddddddddddddddddddddddddddd';
    const externalPath = '/Users/me/Library/external-article.epub';
    const articleBook = makeArticleBook(articleHash, feed, { filePath: externalPath });
    await fs.writeFile(externalPath, 'None', new Uint8Array([9, 9, 9]).buffer);
    await seedBookFiles(fs, articleBook, settings);

    const service = new TestAppService(fs, [feed]);
    h.appService = service;
    h.envConfig = { getAppService: async () => service } as EnvConfigType;
    useLibraryStore.getState().setLibrary([articleBook]);

    render(React.createElement(FeedsView, { onClose: vi.fn() }));
    await screen.findByText('Example Newsletter');
    fireEvent.click(screen.getByRole('button', { name: 'Remove feed' }));

    await waitFor(() => {
      expect(
        useLibraryStore
          .getState()
          .getVisibleLibrary()
          .find((b) => b.hash === articleHash),
      ).toBeUndefined();
      expect(useLibraryStore.getState().getBookByHash(articleHash)?.deletedAt).toBeTruthy();
    });
    expect(await fs.exists(`${articleHash}/config.json`, 'Books')).toBe(false);
    expect(await fs.exists(externalPath, 'None')).toBe(true);
  });

  test('a user-imported book placed in a feed group survives removeFeedAndPurgeBooks untouched', async () => {
    const fs = new MemoryFs();
    const settings = makeSettings();
    const feed = makeFeed();
    const articleBook = makeArticleBook('11111111111111111111111111111111', feed);
    const userOwnedBook: Book = {
      hash: '99999999999999999999999999999999',
      format: 'EPUB',
      title: 'My Own Imported Novel',
      author: 'Novelist',
      groupId: md5Fingerprint(feed.title),
      groupName: feed.title,
      createdAt: 1000,
      updatedAt: 1500,
      downloadedAt: 1000,
      uploadedAt: null,
      deletedAt: null,
      progress: [4, 10],
      readingStatus: 'reading',
      metadata: {
        title: 'My Own Imported Novel',
        author: 'Novelist',
        language: 'en',
        identifier: 'isbn:9780143127741',
      },
    };

    await seedBookFiles(fs, articleBook, settings);
    await seedBookFiles(fs, userOwnedBook, settings);
    await saveBookConfig(
      fs,
      userOwnedBook,
      { progress: [4, 10], location: 'epubcfi(/6/4!/2/2)', updatedAt: 1500 },
      settings,
    );

    const service = new TestAppService(fs, [feed]);
    useFeedStore.setState({ feeds: [feed], hydrated: true });
    useLibraryStore.getState().setLibrary([articleBook, userOwnedBook]);
    useBookDataStore.setState({
      booksData: {
        [articleBook.hash]: {
          id: articleBook.hash,
          book: articleBook,
          file: null,
          config: { progress: [8, 10], updatedAt: 2000 },
          bookDoc: null,
          isFixedLayout: false,
        },
        [userOwnedBook.hash]: {
          id: userOwnedBook.hash,
          book: userOwnedBook,
          file: null,
          config: { progress: [4, 10], location: 'epubcfi(/6/4!/2/2)', updatedAt: 1500 },
          bookDoc: null,
          isFixedLayout: false,
        },
      },
    });

    expect(isFeedArticleBook(userOwnedBook, [feed])).toBe(false);

    await removeFeedAndPurgeBooks(feed.id, {
      appService: service as unknown as AppService,
      isLoggedIn: false,
    });

    expect(useFeedStore.getState().feeds).toHaveLength(0);
    expect(
      useLibraryStore
        .getState()
        .getVisibleLibrary()
        .find((b) => b.hash === articleBook.hash),
    ).toBeUndefined();
    expect(useLibraryStore.getState().getBookByHash(articleBook.hash)?.deletedAt).toBeTruthy();
    expect(await fs.exists(`${articleBook.hash}/config.json`, 'Books')).toBe(false);
    expect(useBookDataStore.getState().getBookData(articleBook.hash)).toBeNull();

    // User-owned book in the same group must survive completely untouched.
    const surviving = useLibraryStore.getState().getBookByHash(userOwnedBook.hash);
    expect(surviving).toBeDefined();
    expect(surviving?.progress).toEqual([4, 10]);
    expect(surviving?.readingStatus).toBe('reading');
    expect(await fs.exists(`${userOwnedBook.hash}/config.json`, 'Books')).toBe(true);
    expect(await fs.exists(`${userOwnedBook.hash}/cover.png`, 'Books')).toBe(true);
    const survivingConfig = await service.loadBookConfig(userOwnedBook, settings);
    expect(survivingConfig.progress).toEqual([4, 10]);
    expect(survivingConfig.location).toBe('epubcfi(/6/4!/2/2)');
    expect(useBookDataStore.getState().getBookData(userOwnedBook.hash)).not.toBeNull();
  });

  test('two subscribed feeds with the same title: removing one leaves the other feed article books intact', async () => {
    const fs = new MemoryFs();
    const settings = makeSettings();
    const sharedTitle = 'Weekly Digest';
    const feedA = makeFeed({
      id: 'https://alpha.example/feed',
      url: 'https://alpha.example/feed',
      title: sharedTitle,
      items: [
        {
          id: 'a-1',
          title: 'Alpha Dispatch',
          link: 'https://alpha.example/p/dispatch',
          read: true,
        },
      ],
    });
    const feedB = makeFeed({
      id: 'https://beta.example/feed',
      url: 'https://beta.example/feed',
      title: sharedTitle,
      items: [
        {
          id: 'b-1',
          title: 'Beta Roundup',
          link: 'https://beta.example/p/roundup',
          read: true,
        },
      ],
    });

    const bookA = makeArticleBook('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', feedA, {
      title: 'Alpha Dispatch',
      metadata: {
        title: 'Alpha Dispatch',
        author: 'Alice',
        language: 'en',
        identifier: stableIdentifier('https://alpha.example/p/dispatch'),
      },
    });
    const bookB = makeArticleBook('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', feedB, {
      title: 'Beta Roundup',
      progress: [3, 10],
      readingStatus: 'reading',
      metadata: {
        title: 'Beta Roundup',
        author: 'Bob',
        language: 'en',
        identifier: stableIdentifier('https://beta.example/p/roundup'),
      },
    });

    await seedBookFiles(fs, bookA, settings);
    await seedBookFiles(fs, bookB, settings);
    await saveBookConfig(
      fs,
      bookB,
      { progress: [3, 10], location: 'epubcfi(/6/6!/2/4)', updatedAt: 1800 },
      settings,
    );

    const service = new TestAppService(fs, [feedA, feedB]);
    useFeedStore.setState({ feeds: [feedA, feedB], hydrated: true });
    useLibraryStore.getState().setLibrary([bookA, bookB]);
    useBookDataStore.setState({
      booksData: {
        [bookA.hash]: {
          id: bookA.hash,
          book: bookA,
          file: null,
          config: { progress: [8, 10], updatedAt: 2000 },
          bookDoc: null,
          isFixedLayout: false,
        },
        [bookB.hash]: {
          id: bookB.hash,
          book: bookB,
          file: null,
          config: { progress: [3, 10], location: 'epubcfi(/6/6!/2/4)', updatedAt: 1800 },
          bookDoc: null,
          isFixedLayout: false,
        },
      },
    });

    await removeFeedAndPurgeBooks(feedA.id, {
      appService: service as unknown as AppService,
      isLoggedIn: false,
    });

    expect(useFeedStore.getState().feeds.map((f) => f.id)).toEqual([feedB.id]);
    expect(
      useLibraryStore
        .getState()
        .getVisibleLibrary()
        .find((b) => b.hash === bookA.hash),
    ).toBeUndefined();
    expect(useLibraryStore.getState().getBookByHash(bookA.hash)?.deletedAt).toBeTruthy();
    expect(await fs.exists(`${bookA.hash}/config.json`, 'Books')).toBe(false);
    expect(useBookDataStore.getState().getBookData(bookA.hash)).toBeNull();

    // Feed B's article book in the shared title group must remain intact.
    const survivingB = useLibraryStore.getState().getBookByHash(bookB.hash);
    expect(survivingB).toBeDefined();
    expect(survivingB?.progress).toEqual([3, 10]);
    expect(survivingB?.readingStatus).toBe('reading');
    expect(await fs.exists(`${bookB.hash}/config.json`, 'Books')).toBe(true);
    expect(await fs.exists(`${bookB.hash}/cover.png`, 'Books')).toBe(true);
    const survivingBConfig = await service.loadBookConfig(bookB, settings);
    expect(survivingBConfig.progress).toEqual([3, 10]);
    expect(survivingBConfig.location).toBe('epubcfi(/6/6!/2/4)');
    expect(useBookDataStore.getState().getBookData(bookB.hash)).not.toBeNull();
  });

  test('title match does not purge a user-owned book with a mismatching identifier', async () => {
    const fs = new MemoryFs();
    const settings = makeSettings();
    const feed = makeFeed();
    const articleBook = makeArticleBook('11111111111111111111111111111111', feed);
    const userBookSameTitle: Book = {
      hash: '88888888888888888888888888888888',
      format: 'EPUB',
      title: feed.items[0]!.title,
      author: 'Other Author',
      groupId: md5Fingerprint(feed.title),
      groupName: feed.title,
      createdAt: 1000,
      updatedAt: 1500,
      downloadedAt: 1000,
      uploadedAt: null,
      deletedAt: null,
      metadata: {
        title: feed.items[0]!.title,
        author: 'Other Author',
        language: 'en',
        identifier: 'isbn:9780143127741',
      },
    };

    await seedBookFiles(fs, articleBook, settings);
    await seedBookFiles(fs, userBookSameTitle, settings);

    const service = new TestAppService(fs, [feed]);
    useFeedStore.setState({ feeds: [feed], hydrated: true });
    useLibraryStore.getState().setLibrary([articleBook, userBookSameTitle]);

    expect(isFeedArticleBook(userBookSameTitle, [feed])).toBe(false);

    await removeFeedAndPurgeBooks(feed.id, {
      appService: service as unknown as AppService,
      isLoggedIn: false,
    });

    expect(
      useLibraryStore
        .getState()
        .getVisibleLibrary()
        .find((b) => b.hash === articleBook.hash),
    ).toBeUndefined();
    expect(useLibraryStore.getState().getBookByHash(articleBook.hash)?.deletedAt).toBeTruthy();
    expect(useLibraryStore.getState().getBookByHash(userBookSameTitle.hash)).toBeDefined();
    expect(await fs.exists(`${userBookSameTitle.hash}/config.json`, 'Books')).toBe(true);
  });

  test('a book whose purge fails retains its library row and bookData', async () => {
    const fs = new MemoryFs();
    const settings = makeSettings();
    const feed = makeFeed({
      items: [
        {
          id: 'post-1',
          title: 'Article One',
          link: 'https://example.substack.com/p/one',
          read: true,
        },
        {
          id: 'post-2',
          title: 'Article Two',
          link: 'https://example.substack.com/p/two',
          read: true,
        },
      ],
    });
    const book1 = makeArticleBook('11111111111111111111111111111111', feed, {
      title: 'Article One',
    });
    const book2 = makeArticleBook('22222222222222222222222222222222', feed, {
      title: 'Article Two',
    });
    await seedBookFiles(fs, book1, settings);
    await seedBookFiles(fs, book2, settings);

    const service = new TestAppService(fs, [feed]);
    const realDeleteBook = service.deleteBook.bind(service);
    vi.spyOn(service, 'deleteBook').mockImplementation(async (book, action) => {
      if (book.hash === book1.hash) throw new Error('EACCES: locked');
      return realDeleteBook(book, action);
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    useFeedStore.setState({ feeds: [feed], hydrated: true });
    useLibraryStore.getState().setLibrary([book1, book2]);
    useBookDataStore.setState({
      booksData: {
        [book1.hash]: {
          id: book1.hash,
          book: book1,
          file: null,
          config: { progress: [8, 10], updatedAt: 2000 },
          bookDoc: null,
          isFixedLayout: false,
        },
        [book2.hash]: {
          id: book2.hash,
          book: book2,
          file: null,
          config: { progress: [5, 10], updatedAt: 2000 },
          bookDoc: null,
          isFixedLayout: false,
        },
      },
    });

    await removeFeedAndPurgeBooks(feed.id, {
      appService: service as unknown as AppService,
      isLoggedIn: false,
    });

    expect(useLibraryStore.getState().getBookByHash(book1.hash)).toBeDefined();
    expect(useBookDataStore.getState().getBookData(book1.hash)).not.toBeNull();
    expect(
      useLibraryStore
        .getState()
        .getVisibleLibrary()
        .find((b) => b.hash === book2.hash),
    ).toBeUndefined();
    expect(useLibraryStore.getState().getBookByHash(book2.hash)?.deletedAt).toBeTruthy();
    expect(useBookDataStore.getState().getBookData(book2.hash)).toBeNull();
    errorSpy.mockRestore();
  });

  test('removeFeedAndPurgeBooks saves library using merge path instead of replace', async () => {
    const fs = new MemoryFs();
    const settings = makeSettings();
    const feed = makeFeed();
    const articleBook = makeArticleBook('11111111111111111111111111111111', feed);
    await seedBookFiles(fs, articleBook, settings);

    const service = new TestAppService(fs, [feed]);
    useFeedStore.setState({ feeds: [feed], hydrated: true });
    useLibraryStore.getState().setLibrary([articleBook]);

    await removeFeedAndPurgeBooks(feed.id, {
      appService: service as unknown as AppService,
      isLoggedIn: false,
    });

    expect(service.savedLibraryCalls.length).toBeGreaterThan(0);
    const lastCall = service.savedLibraryCalls[service.savedLibraryCalls.length - 1]!;
    expect(lastCall.options?.replace).not.toBe(true);
  });

  test('purged feed books are saved with deletion tombstones so a later merge save cannot resurrect them', async () => {
    const fs = new MemoryFs();
    const settings = makeSettings();
    const feed = makeFeed();
    const articleBook = makeArticleBook('11111111111111111111111111111111', feed);
    await seedBookFiles(fs, articleBook, settings);

    const service = new TestAppService(fs, [feed]);
    useFeedStore.setState({ feeds: [feed], hydrated: true });
    useLibraryStore.getState().setLibrary([articleBook]);
    await service.saveLibraryBooks([articleBook]);

    await removeFeedAndPurgeBooks(feed.id, {
      appService: service as unknown as AppService,
      isLoggedIn: false,
    });

    // Saved library carries a tombstone row rather than merely omitting the book.
    const lastCall = service.savedLibraryCalls[service.savedLibraryCalls.length - 1]!;
    const savedTombstone = lastCall.books.find((b) => b.hash === articleBook.hash);
    expect(savedTombstone).toBeDefined();
    expect(savedTombstone?.deletedAt).toEqual(expect.any(Number));
    expect(savedTombstone?.progress).toBeNull();
    expect(savedTombstone?.readingStatus).toBeUndefined();

    // Live store keeps the tombstone in library while excluding it from visibleLibrary.
    const storeState = useLibraryStore.getState();
    const liveTombstone = storeState.library.find((b) => b.hash === articleBook.hash);
    expect(liveTombstone?.deletedAt).toEqual(expect.any(Number));
    expect(storeState.visibleLibrary.find((b) => b.hash === articleBook.hash)).toBeUndefined();

    // On-disk library carries the tombstone.
    const onDiskAfterPurge = await service.loadLibraryBooks();
    const diskTombstone = onDiskAfterPurge.find((b) => b.hash === articleBook.hash);
    expect(diskTombstone?.deletedAt).toEqual(expect.any(Number));

    // A later merge save from another window with the stale pre-purge row cannot resurrect it.
    await service.saveLibraryBooks([articleBook]);
    const onDiskAfterMerge = await service.loadLibraryBooks();
    const diskAfterMerge = onDiskAfterMerge.find((b) => b.hash === articleBook.hash);
    expect(diskAfterMerge?.deletedAt).toEqual(expect.any(Number));
    expect(diskAfterMerge?.deletedAt).toBe(diskTombstone?.deletedAt);
  });
});
