import type { BookMetadata } from '@/libs/document';
import {
  describeCard,
  downloadServerCover,
  isServerOnly,
  mapBookOrbitFormat,
  replaceBookFile,
} from '@/services/bookorbit/librarySync';
import type { EnvConfigType } from '@/services/environment';
import { isFeedBook } from '@/services/rss/feedBookUrl';
import {
  isGrimmorySyncedBook,
  makeGrimmorySource,
  parseGrimmorySource,
} from '@/services/serverBooks';
import { recordFlow } from '@/services/sync/dataFlow/log';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { Book, BookFormat } from '@/types/book';
import type { AppService } from '@/types/system';
import { isAudiobook } from '@/utils/audiobook';
import { getCoverFilename } from '@/utils/book';
import { runWithConcurrency } from '@/utils/concurrency';
import { md5, partialMD5FromBytes } from '@/utils/md5';
import { normalizeTitle, remotePartialMD5 } from './bookMatch';
import { GrimmoryClient, grimmoryAccountKey, grimmoryConnection } from './GrimmoryClient';
import { GrimmorySyncStore } from './GrimmorySyncStore';
import type { GrimmoryBook, GrimmoryBookFile } from './types';

const LIBRARY_PULL = { connector: 'grimmory', direction: 'pull', kind: 'books' } as const;
const REQUEST_CONCURRENCY = 4;
const COVER_BATCH_SIZE = 40;

let syncGeneration = 0;

/** The size of each file here, by the hash of its bytes. */
const fileSizes = new Map<string, number>();

export interface ListedGrimmoryBook {
  book: GrimmoryBook;
  file: GrimmoryBookFile;
  format: BookFormat;
  source: string;
  title: string;
  seen?: BookMetadata['grimmorySeen'];
  /** Whether another book on the shelf is the same file, or that couldn't be checked. */
  isHere?: boolean | 'unknown';
}

/** The ebook of a listed book: its main file, or else the first other one Readest opens. */
const selectEbook = (book: GrimmoryBook): ListedGrimmoryBook[] => {
  for (const file of [book.primaryFile, ...(book.alternativeFormats ?? [])]) {
    const format = mapBookOrbitFormat(file?.extension);
    if (!file || !format) continue;
    const source = makeGrimmorySource(book.id, file === book.primaryFile ? undefined : file.id);
    const title =
      book.metadata?.title || book.title || file.fileName?.replace(/\.[^.]*$/, '') || '';
    return [{ book, file, format, source, title }];
  }
  return [];
};

/** The shelf's entry of each listed book. A removed one only counts without a live one. */
const findEntries = (library: Book[]): Map<number, Book> => {
  const entries = new Map<number, Book>();
  for (const book of library) {
    const bookId = parseGrimmorySource(book.metadata?.grimmorySource)?.bookId;
    const previous = bookId && entries.get(bookId);
    if (bookId && (!previous || previous.deletedAt)) entries.set(bookId, book);
  }
  return entries;
};

/**
 * Note which listed books are on the shelf already, from an import or another sync.
 * The list has a file's size in KiB and no hash, so a file of that size, or of the same
 * title as its listed size can be stale (#7809), is read back in part. What was read is
 * kept with its shelf entry, so each file is read once.
 */
const findOwnCopies = async (
  appService: AppService,
  client: GrimmoryClient,
  account: string,
  listed: ListedGrimmoryBook[],
  isCancelled: () => boolean,
): Promise<void> => {
  const { library } = useLibraryStore.getState();
  const store = new GrimmorySyncStore(appService);
  const matches = await store.getBooks(account);
  const listedFileIds = new Set(listed.map(({ file }) => file.id));
  const matchedFileIds = new Set<number>();
  const others: Book[] = [];
  for (const book of library) {
    if (book.deletedAt || isGrimmorySyncedBook(book) || isAudiobook(book) || isFeedBook(book)) {
      continue;
    }
    const fileId = matches.get(book.hash)?.bookFileId;
    if (fileId && listedFileIds.has(fileId)) matchedFileIds.add(fileId);
    else others.push(book);
  }
  await runWithConcurrency(
    others.filter(({ hash, downloadedAt, filePath }) => {
      return (downloadedAt || filePath) && !fileSizes.has(hash);
    }),
    REQUEST_CONCURRENCY,
    async (book) => {
      const size = await appService.getBookFileSize(book);
      if (size) fileSizes.set(book.hash, size);
    },
  );
  const alike = new Map<string | number, Book[]>();
  const addAlike = (key: string | number, book: Book) =>
    alike.set(key, [...(alike.get(key) ?? []), book]);
  for (const book of others) {
    for (const title of new Set([book.title, book.sourceTitle].map(normalizeTitle))) {
      if (title) addAlike(title, book);
    }
    const size = fileSizes.get(book.hash);
    if (size) addAlike(Math.floor(size / 1024), book);
  }

  const entries = findEntries(library);
  await runWithConcurrency(listed, REQUEST_CONCURRENCY, async (item) => {
    const { book, file, source, title } = item;
    const kb = file.fileSizeKb;
    const { grimmorySource, grimmorySeen } = entries.get(book.id)?.metadata ?? {};
    if (grimmorySource === source && grimmorySeen?.kb === kb) item.seen = grimmorySeen;
    item.isHere = matchedFileIds.has(file.id);
    const candidates = [
      ...(alike.get(normalizeTitle(title)) ?? []),
      ...(alike.get(kb ?? '') ?? []),
    ];
    if (item.isHere || !candidates.length || isCancelled()) return;
    item.isHere = 'unknown';
    try {
      const size = item.seen?.size ?? (await client.contentLength(book.id, file.bookType));
      item.seen = { ...item.seen, kb, size };
      // A book whose file isn't on this device can only be told by its hash.
      if (candidates.some(({ hash }) => (fileSizes.get(hash) ?? size) === size)) {
        item.seen.hash ??= await remotePartialMD5(client, book.id, file, size);
      }
      const { hash } = item.seen;
      item.isHere = candidates.some((candidate) => candidate.hash === hash);
      if (!hash || !item.isHere) return;
      await store.setBook(account, hash, {
        bookId: book.id,
        bookFileId: file.id,
        bookType: file.bookType ?? null,
        isPrimary: file === book.primaryFile,
        statusPushedAt: 0,
      });
    } catch (error) {
      console.warn(`[Grimmory] checking the file of "${title}" failed:`, error);
    }
  });
};

/** What becomes of an entry whose book is no longer listed: the reader's own copy stays. */
const unlist = (book: Book, now: number): Book => {
  if (isServerOnly(book)) return { ...book, deletedAt: now };
  const { grimmorySource: _source, grimmorySeen: _seen, ...metadata } = book.metadata!;
  return { ...book, metadata };
};

/** Pure: the shelf's rows that change with the listed books. Exported for tests. */
export const reconcileGrimmoryBooks = (
  listed: ListedGrimmoryBook[],
  library: Book[],
  now: number,
): Book[] => {
  const entries = findEntries(library);
  const changed: Book[] = [];
  for (const { book, format, source, title: listedTitle, seen, isHere } of listed) {
    const entry = entries.get(book.id);
    const isLive = !!entry && !entry.deletedAt;
    if (isHere === true && (!isLive || isServerOnly(entry))) continue;
    entries.delete(book.id);
    if (isHere === 'unknown' && !isLive) continue;
    const { metadata: listedMetadata } = book;
    const { title, author, series, seriesIndex, tags, subject } = describeCard({
      ...listedMetadata,
      title: listedTitle,
      seriesIndex: listedMetadata?.seriesNumber,
      genres: listedMetadata?.categories,
    });
    const isEdited = !!entry?.metadataUpdatedAt;
    const updated: Book = {
      ...(entry ?? { hash: md5(source), format, sourceTitle: title, createdAt: now }),
      ...(isEdited ? { title: entry.title, author: entry.author } : { title, author, tags }),
      primaryLanguage: listedMetadata?.language?.trim() || entry?.primaryLanguage,
      deletedAt: null,
      updatedAt: isLive ? entry.updatedAt : now,
      metadata: {
        ...entry?.metadata,
        ...(isEdited ? {} : { series, seriesIndex, subject }),
        grimmorySource: source,
        grimmorySeen: seen,
      } as BookMetadata,
    } as Book;
    if (JSON.stringify(updated) !== JSON.stringify(entry)) changed.push(updated);
  }
  for (const entry of entries.values()) if (!entry.deletedAt) changed.push(unlist(entry, now));
  return changed;
};

const saveBooks = (appService: AppService, books: Book[]) => {
  const envConfig: EnvConfigType = { getAppService: async () => appService };
  return useLibraryStore.getState().updateBooks(envConfig, books);
};

const downloadCovers = async (
  appService: AppService,
  client: GrimmoryClient,
  listed: ListedGrimmoryBook[],
  isCancelled: () => boolean,
): Promise<void> => {
  const withCover = new Set(
    listed.filter(({ book }) => book.metadata?.coverUpdatedOn).map(({ book }) => book.id),
  );
  const getBookId = (book: Book) => parseGrimmorySource(book.metadata?.grimmorySource)?.bookId;
  const uncovered = useLibraryStore.getState().library.filter((book) => {
    const bookId = getBookId(book);
    return (
      !book.deletedAt &&
      !book.downloadedAt &&
      !book.coverDownloadedAt &&
      !!bookId &&
      withCover.has(bookId)
    );
  });
  for (let i = 0; i < uncovered.length && !isCancelled(); i += COVER_BATCH_SIZE) {
    const covers = new Map<string, Partial<Book>>();
    await runWithConcurrency(
      uncovered.slice(i, i + COVER_BATCH_SIZE),
      REQUEST_CONCURRENCY,
      async (book) => {
        const row = { ...book };
        if (await appService.exists(getCoverFilename(row), 'Books')) return;
        if (!(await downloadServerCover(appService, client, row, getBookId(row)!))) return;
        const { coverHash, coverImageUrl, coverDownloadedAt } = row;
        covers.set(row.hash, { coverHash, coverImageUrl, coverDownloadedAt });
      },
    );
    // Downloaded or removed meanwhile, the entry has another cover or needs none.
    const rows = useLibraryStore
      .getState()
      .library.filter((book) => covers.has(book.hash) && !book.deletedAt && !book.coverHash);
    await saveBooks(
      appService,
      rows.map((book) => ({ ...book, ...covers.get(book.hash) })),
    );
  }
};

export const syncGrimmoryLibrary = async (appService: AppService): Promise<void> => {
  const generation = syncGeneration;
  const { grimmory } = useSettingsStore.getState().settings;
  const connection = grimmoryConnection(grimmory);
  if (!grimmory.enabled || !grimmory.syncLibrary || !connection) return;
  const account = grimmoryAccountKey(connection);
  const { libraryIds } = grimmory;
  const isCancelled = () => {
    const { grimmory: latest } = useSettingsStore.getState().settings;
    const current = grimmoryConnection(latest);
    return (
      generation !== syncGeneration ||
      !latest.enabled ||
      !latest.syncLibrary ||
      latest.libraryIds !== libraryIds ||
      !current ||
      grimmoryAccountKey(current) !== account
    );
  };

  const client = new GrimmoryClient(connection);
  const listed = (await client.listBooks())
    .filter(({ libraryId }) => !libraryIds || libraryIds.includes(libraryId!))
    .flatMap(selectEbook);
  await findOwnCopies(appService, client, account, listed, isCancelled);
  if (isCancelled()) return;

  const now = Date.now();
  const { library } = useLibraryStore.getState();
  await saveBooks(appService, reconcileGrimmoryBooks(listed, library, now));
  await downloadCovers(appService, client, listed, isCancelled);
  if (isCancelled()) return;

  const { settings, setSettings, saveSettings } = useSettingsStore.getState();
  const synced = { ...settings, grimmory: { ...settings.grimmory, lastLibrarySyncAt: now } };
  setSettings(synced);
  await saveSettings({ getAppService: async () => appService }, synced);
  recordFlow({ ...LIBRARY_PULL, count: 0 });
};

/**
 * Download a listed book's file. The list has no hash, so its entry gets the file's own
 * only now, which is how the other syncs know the book. Resolves to its new row, to the
 * shelf's other copy of the same file, or to null when the entry was deleted meanwhile.
 */
export const downloadGrimmoryEbook = async (
  appService: AppService,
  book: Book,
): Promise<Book | null> => {
  const { grimmorySource } = book.metadata ?? {};
  const source = parseGrimmorySource(grimmorySource);
  const connection = grimmoryConnection(useSettingsStore.getState().settings.grimmory);
  if (!source || !connection) throw new Error('No Grimmory account to download the book from');
  const client = new GrimmoryClient(connection);
  // Removing the download meanwhile can change this very object.
  const before = { ...book };
  const bytes = await client.downloadFile(source.bookId, source.fileId);
  const hash = partialMD5FromBytes(bytes);
  const copy = useLibraryStore
    .getState()
    .library.find(
      (row) =>
        row.hash === hash &&
        !row.deletedAt &&
        row.downloadedAt &&
        row.metadata?.grimmorySource !== grimmorySource,
    );
  if (copy) {
    // Imported since the last sync, which would have taken the entry off the shelf.
    await saveBooks(appService, [{ ...book, deletedAt: Date.now() }]);
    return copy;
  }
  const replaced = await replaceBookFile(appService, before, bytes, (row) =>
    downloadServerCover(appService, client, row, source.bookId),
  );
  if (!replaced) return null;
  recordFlow({ ...LIBRARY_PULL, bookTitle: book.title });
  return replaced.updated;
};

/** Take the listed books off the shelf again. Those downloaded here stay as own books. */
export const removeGrimmoryLibraryBooks = async (appService: AppService): Promise<void> => {
  syncGeneration += 1;
  const now = Date.now();
  await saveBooks(
    appService,
    useLibraryStore
      .getState()
      .library.filter((book) => !book.deletedAt && isGrimmorySyncedBook(book))
      .map((book) => unlist(book, now)),
  );
};
