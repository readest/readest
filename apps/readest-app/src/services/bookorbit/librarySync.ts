import { recordFlow } from '@/services/sync/dataFlow/log';
import type {
  BookOrbitBookCard,
  BookOrbitBookFileRef,
  BookOrbitClient,
  BookOrbitReadStatus,
} from '@/services/bookorbit/client';
import type { AutoPairDeps } from '@/services/bookorbit/autoPair';
import type { BookMetadata } from '@/libs/document';
import type { Book, BookConfig, BookFormat, ReadingStatus } from '@/types/book';
import type { SystemSettings } from '@/types/settings';
import type { AppService } from '@/types/system';
import type { EnvConfigType } from '@/services/environment';
import {
  isBookOrbitAudioFilePath,
  makeBookOrbitAudioFilePath,
  parseBookOrbitAudioFilePath,
} from '@/services/bookorbit/audiobookId';
import { manifestTracks } from '@/services/bookorbit/manifest';
import { getCoverFilename, getDir, getLocalBookFilename } from '@/utils/book';
import { runWithConcurrency } from '@/utils/concurrency';
import { md5, partialMD5FromBytes } from '@/utils/md5';
import { getPositionTime } from '@/utils/positionTime';
import { stubTranslation as _ } from '@/utils/misc';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';

const BOOKORBIT_EBOOK_SOURCE_PREFIX = 'bookorbit:ebook:';
const LIBRARY_PULL = { connector: 'bookorbit', direction: 'pull', kind: 'books' } as const;
let syncGeneration = 0;

const EBOOK_FORMAT_MAP: Record<string, BookFormat> = {
  epub: 'EPUB',
  pdf: 'PDF',
  mobi: 'MOBI',
  azw3: 'AZW3',
  azw: 'AZW',
  cbz: 'CBZ',
  fb2: 'FB2',
  txt: 'TXT',
};

const AUDIO_FORMATS = new Set(['m4b', 'mp3', 'm4a', 'opus', 'ogg', 'flac']);
const MANIFEST_TIMEOUT_MS = 15_000;
const MANIFEST_CONCURRENCY = 4;
const PROGRESS_CHECK_CONCURRENCY = 4;

const withTimeout = <T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
};

const hasBookOrbitAudiobook = (files: BookOrbitBookFileRef[] | undefined): boolean =>
  !!files?.some(
    (file) =>
      file != null &&
      Number.isSafeInteger(file.id) &&
      file.id > 0 &&
      (file.role === 'content' || file.role === 'primary') &&
      typeof file.format === 'string' &&
      AUDIO_FORMATS.has(file.format.trim().toLowerCase()),
  );

export const makeBookOrbitEbookSource = (bookId: number, fileId: number): string =>
  `${BOOKORBIT_EBOOK_SOURCE_PREFIX}${bookId}:${fileId}`;

export const parseBookOrbitEbookSource = (
  source: string | undefined,
): { bookId: number; fileId: number } | null => {
  if (!source || !source.startsWith(BOOKORBIT_EBOOK_SOURCE_PREFIX)) return null;
  const parts = source.slice(BOOKORBIT_EBOOK_SOURCE_PREFIX.length).split(':');
  if (parts.length !== 2 || !/^\d+$/.test(parts[0]!) || !/^\d+$/.test(parts[1]!)) return null;
  const bookId = Number(parts[0]);
  const fileId = Number(parts[1]);
  return bookId > 0 && fileId > 0 ? { bookId, fileId } : null;
};

export const isBookOrbitSyncedBook = (book: Pick<Book, 'metadata'>): boolean =>
  parseBookOrbitEbookSource(book.metadata?.bookOrbitSource) !== null;

export const mapBookOrbitFormat = (format: unknown): BookFormat | null => {
  if (typeof format !== 'string') return null;
  const norm = format.trim().toLowerCase();
  if (!norm) return null;
  return EBOOK_FORMAT_MAP[norm] ?? null;
};

const selectPrimaryEbookFile = (
  files: BookOrbitBookFileRef[] | undefined,
): { file: BookOrbitBookFileRef; format: BookFormat } | null => {
  if (!files?.length) return null;
  let fallback: { file: BookOrbitBookFileRef; format: BookFormat } | null = null;
  for (const file of files) {
    if (!Number.isSafeInteger(file.id) || file.id <= 0) continue;
    const format = mapBookOrbitFormat(file.format);
    if (!format) continue;
    if (file.role === 'primary') return { file, format };
    if (!fallback) fallback = { file, format };
  }
  return fallback;
};

export const mapBookOrbitReadStatus = (
  status: BookOrbitReadStatus | undefined,
): ReadingStatus | undefined => {
  if (!status) return undefined;
  if (status === 'reading' || status === 'rereading') return 'reading';
  if (status === 'read' || status === 'skimmed') return 'finished';
  // Readest calls its `abandoned` status "On hold".
  if (status === 'abandoned' || status === 'on_hold') return 'abandoned';
  return 'unread';
};

const SERVER_READ_STATUS: Record<ReadingStatus, BookOrbitReadStatus> = {
  unread: 'unread',
  reading: 'reading',
  finished: 'read',
  abandoned: 'abandoned',
};

/** Which side's reading status changed since the last sync, or last if both did. */
const compareReadingStatus = (
  book: Book,
  card: BookOrbitBookCard,
  sendOnly = false,
): 'pull' | 'push' | 'keep' => {
  const server = mapBookOrbitReadStatus(card.readStatus?.status);
  const { readingStatus: local, readingStatusUpdatedAt: localAt } = book;
  if (server === local || book.deletedAt) return 'keep';
  const seen = book.metadata?.bookOrbitSeen;
  const known = seen?.status !== undefined;
  const localChanged = !!localAt && localAt !== seen?.statusAt;
  // The server stamps a status again when progress leaves it as it was, so its
  // time only counts for a status that differs from the one last seen.
  if (server && server !== seen?.status) {
    const serverIsLater = localAt ? Date.parse(card.readStatus?.updatedAt ?? '') > localAt : !local;
    if ((serverIsLater && !sendOnly) || (known && !localChanged)) return 'pull';
  }
  // The server dates a status it is sent today, so one from before the first
  // sync isn't sent. No status is what reading an unread book leaves.
  return known && localChanged && local && local !== (server ?? 'unread') ? 'push' : 'keep';
};

const getServerPercent = (card: BookOrbitBookCard): number | undefined =>
  typeof card.readingProgress === 'number' &&
  Number.isFinite(card.readingProgress) &&
  card.readingProgress > 0
    ? Math.round(Math.min(100, card.readingProgress))
    : undefined;

/** The two sides round differently: one percent apart is the same place. */
const isAtPercent = (book: Book, percent: number): boolean => {
  const [current, total] = book.progress ?? [0, 1];
  return Math.abs((current / total) * 100 - percent) <= 1;
};

const normalizeStringList = (values?: string[] | null): string[] | undefined => {
  const out = [
    ...new Set((values ?? []).map((v) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean)),
  ];
  return out.length ? out : undefined;
};

const stringArrayEqual = (a?: readonly unknown[], b?: readonly unknown[]): boolean =>
  (a?.length ?? 0) === (b?.length ?? 0) && (a ?? []).every((val, idx) => val === b?.[idx]);

const applyBookOrbitMetadata = (
  base: BookMetadata | undefined,
  fields: {
    bookOrbitSource: string;
    bookOrbitFileHash?: string;
    bookOrbitHasAudiobook?: boolean;
    bookOrbitSeen?: BookMetadata['bookOrbitSeen'];
    bookOrbitUpdate?: boolean;
    series?: string;
    seriesIndex?: number;
    subject?: string[];
  },
  keepMetadata: boolean,
): BookMetadata => {
  const { bookOrbitSource, bookOrbitSeen } = fields;
  const next: Record<string, unknown> = { ...base, bookOrbitSource, bookOrbitSeen };
  if (fields.bookOrbitFileHash) next['bookOrbitFileHash'] = fields.bookOrbitFileHash;
  else delete next['bookOrbitFileHash'];
  for (const key of ['bookOrbitHasAudiobook', 'bookOrbitUpdate'] as const) {
    if (fields[key]) next[key] = true;
    else delete next[key];
  }
  if (!keepMetadata) {
    for (const key of ['series', 'seriesIndex', 'subject'] as const) {
      if (fields[key] !== undefined) next[key] = fields[key];
      else delete next[key];
    }
  }
  return next as BookMetadata;
};

/** `percent` in the pages the book was last laid out in here. */
const toPagesOf = ({ progress }: Book, percent: number): [number, number] => {
  const total = progress?.[1] || 100;
  return [Math.max(1, Math.round((percent / 100) * total)), total];
};

// A row only the server's listing put here: no local file, no cloud copy, never
// synced. Anything else is the user's book too, so it is detached, never deleted.
export const isServerOnly = (book: Book): boolean =>
  !book.downloadedAt && !book.uploadedAt && !book.syncedAt;

export const isNeverDownloaded = (book: Book): boolean =>
  isServerOnly(book) && book.downloadedAt === undefined && !book.filePath;

const stripBookOrbitMetadata = (metadata: BookMetadata | undefined): BookMetadata | undefined => {
  if (!metadata) return undefined;
  const next: Record<string, unknown> = { ...metadata };
  delete next['bookOrbitSource'];
  delete next['bookOrbitFileHash'];
  delete next['bookOrbitHasAudiobook'];
  delete next['bookOrbitSeen'];
  delete next['bookOrbitUpdate'];
  return Object.keys(next).length ? (next as BookMetadata) : undefined;
};

/** What a book listed by BookOrbit, or by Grimmory, says about itself. */
export const describeCard = (card: Omit<BookOrbitBookCard, 'id'>) => {
  const parsedIdx =
    typeof card.seriesIndex === 'number'
      ? card.seriesIndex
      : typeof card.seriesIndex === 'string' && card.seriesIndex.trim() !== ''
        ? Number(card.seriesIndex)
        : undefined;
  return {
    title: card.title?.trim() || _('Untitled'),
    author: (card.authors ?? [])
      .map((a) => a.trim())
      .filter(Boolean)
      .join(', '),
    series: card.seriesName?.trim() || undefined,
    seriesIndex: parsedIdx !== undefined && Number.isFinite(parsedIdx) ? parsedIdx : undefined,
    tags: normalizeStringList(card.tags),
    subject: normalizeStringList([...(card.genres ?? []), ...(card.tags ?? [])]),
    readingStatus: mapBookOrbitReadStatus(card.readStatus?.status),
  };
};

/** Pure: compute the library delta for BookOrbit ebooks. Exported for tests. */
export const reconcileBookOrbitBooks = (input: {
  cards: BookOrbitBookCard[];
  library: Book[];
  newerSaved?: Set<Book>;
  /** Whether the reader's own copies take a reading status from the server. */
  syncStatus?: boolean;
  syncProgress?: boolean;
  /** The reader's own copies send their status and take none. */
  sendOnly?: boolean;
  /**
   * Whether the server's progress is newer, for the copies it was checked for. By
   * object, not by hash: a page turned here since makes a new one, and the answer old.
   */
  newerProgress?: Map<Book, boolean>;
  now: number;
}): {
  upserts: Book[];
  tombstoneHashes: string[];
  checkSaved: Set<string>;
  replacedPairs: Array<{ from: Book; to: Book }>;
} => {
  const { cards, library, now } = input;
  /** Whether the reader's own copy takes what it has none of. */
  const mayFill = (enabled = true) => enabled && !input.sendOnly;

  const existingByBookId = new Map<number, Book>();
  const existingByHash = new Map<string, Book>();
  for (const book of library) {
    const parsed = parseBookOrbitEbookSource(book.metadata?.bookOrbitSource);
    // A replaced file leaves a removed entry for the same book: prefer the live one.
    const prev = parsed && existingByBookId.get(parsed.bookId);
    if (parsed && (!prev || prev.deletedAt)) existingByBookId.set(parsed.bookId, book);
    if (!book.deletedAt) existingByHash.set(book.hash, book);
  }

  const upserts: Book[] = [];
  const checkSaved = new Set<string>();
  const tombstoneHashes: string[] = [];
  const seenBookIds = new Set<number>();
  const matchedHashes = new Set<string>();
  const replacedBooks: Book[] = [];
  const replacedCandidates: Array<{ from: Book; to: Book }> = [];
  const claimedHashes = new Set<string>();
  const listedHashes = new Set(cards.map((c) => selectPrimaryEbookFile(c.files)?.file.fileHash));

  for (const card of cards) {
    const selected = selectPrimaryEbookFile(card.files);
    if (!selected) continue;

    seenBookIds.add(card.id);
    const { file, format } = selected;
    const hasAudiobook = hasBookOrbitAudiobook(card.files);
    const source = makeBookOrbitEbookSource(card.id, file.id);
    const fileHash = file.fileHash?.trim() || undefined;
    const hash = fileHash ?? md5(source);
    const {
      title: serverTitle,
      author: serverAuthor,
      tags: serverTags,
      subject: serverSubjects,
      series,
      seriesIndex,
      readingStatus,
    } = describeCard(card);
    const serverPercent = getServerPercent(card);
    const serverProgress: Book['progress'] = serverPercent ? [serverPercent, 100] : undefined;

    const byId = existingByBookId.get(card.id);
    const seenHash = byId?.metadata?.bookOrbitFileHash;
    // An entry listed before the server had a hash for its file isn't keyed by one:
    // the first hash is still the same file, and only another one after it is newer.
    const outdated =
      !!byId &&
      !!fileHash &&
      byId.hash !== fileHash &&
      (byId.hash !== md5(source) ||
        !!byId.metadata?.bookOrbitUpdate ||
        (!!seenHash && seenHash !== fileHash));
    // The reader's own entry keeps its file and offers the newer one (#9996), unless its
    // positions can't move there, or either file already is another book on the shelf.
    const isOwn = !!byId && !byId.deletedAt && !isNeverDownloaded(byId);
    const hasUpdate =
      isOwn &&
      outdated &&
      byId.format === format &&
      format !== 'TXT' &&
      !listedHashes.has(byId.hash) &&
      !existingByHash.has(hash);
    // Otherwise the new file is listed under its own hash: an entry with no copy
    // anywhere goes, and the user's copy is detached.
    const replaced = byId && byId.hash !== hash && !hasUpdate && (!isOwn || outdated);
    if (replaced && !byId.deletedAt) replacedBooks.push(byId);
    // Two listed books can hold the same file: the first one listed keeps its entry.
    if (claimedHashes.has(hash)) continue;
    claimedHashes.add(hash);
    // A row already holding this hash is that book: a local or cloud copy of
    // the file, or one detached when sync was last turned off.
    const existing = (replaced ? undefined : byId) ?? existingByHash.get(hash);

    if (existing) {
      matchedHashes.add(existing.hash);
      const keepMetadata = !!existing.metadataUpdatedAt;
      const title = keepMetadata ? existing.title : serverTitle;
      const author = keepMetadata ? existing.author : serverAuthor;
      const tags = keepMetadata ? existing.tags : serverTags;
      // A removed download has downloadedAt: null and can still have local progress.
      const neverOpened =
        existing.metadata?.bookOrbitSource === source && isNeverDownloaded(existing);
      const takesServerProgress = neverOpened && card.readingProgress !== undefined;
      const catalogOnly = neverOpened && !existing.readingStatusUpdatedAt;
      const keepReading = input.newerSaved?.has(existing);
      const seen = existing.metadata?.bookOrbitSeen;
      const statusChange = input.syncStatus
        ? compareReadingStatus(existing, card, input.sendOnly)
        : undefined;
      const pullStatus = statusChange === 'pull' && !input.sendOnly && !catalogOnly && !keepReading;
      const progressIsNewer = input.newerProgress?.get(existing);
      // The server sends null once progress is cleared, whatever the status.
      const progress = keepReading
        ? existing.progress
        : takesServerProgress
          ? serverProgress
          : progressIsNewer && serverPercent
            ? toPagesOf(existing, serverPercent)
            : (existing.progress ?? (mayFill(input.syncProgress) ? serverProgress : undefined));
      const nextStatus = pullStatus
        ? readingStatus
        : keepReading || (existing.readingStatusUpdatedAt && !existing.deletedAt)
          ? existing.readingStatus
          : catalogOnly
            ? (readingStatus ?? existing.readingStatus)
            : (existing.readingStatus ?? (mayFill(input.syncStatus) ? readingStatus : undefined));
      const nextStatusAt = pullStatus
        ? Math.max(
            Math.min(Date.parse(card.readStatus?.updatedAt ?? '') || now, now),
            (existing.readingStatusUpdatedAt ?? 0) + 1,
          )
        : existing.readingStatusUpdatedAt;
      // A change that wasn't sent, taken or checked isn't seen yet: the next sync tries again.
      const statusSettled =
        pullStatus || (!keepReading && (catalogOnly || statusChange === 'keep'));
      const progressSettled =
        takesServerProgress ||
        progressIsNewer !== undefined ||
        (!!serverPercent && isAtPercent(existing, serverPercent));
      const nextSeen = {
        ...(statusSettled
          ? { status: readingStatus ?? null, statusAt: nextStatusAt }
          : { status: seen?.status, statusAt: seen?.statusAt }),
        progress: progressSettled ? serverPercent : seen?.progress,
        size: file.sizeBytes ?? seen?.size,
      };
      const seenChanged =
        nextSeen.status !== seen?.status ||
        nextSeen.statusAt !== seen?.statusAt ||
        nextSeen.progress !== seen?.progress ||
        nextSeen.size !== seen?.size;

      const sameSubject = Array.isArray(existing.metadata?.subject)
        ? stringArrayEqual(existing.metadata.subject, serverSubjects)
        : !existing.metadata?.subject && !serverSubjects;
      const metaChanged =
        !keepMetadata &&
        (existing.metadata?.series !== series ||
          existing.metadata?.seriesIndex !== seriesIndex ||
          !sameSubject ||
          !stringArrayEqual(existing.tags, serverTags));
      const nextFormat = existing.downloadedAt ? existing.format : format;
      const audiobookFlagChanged =
        Boolean(existing.metadata?.bookOrbitHasAudiobook) !== hasAudiobook;
      const readingChanged =
        existing.progress?.[0] !== progress?.[0] ||
        existing.progress?.[1] !== progress?.[1] ||
        existing.readingStatus !== nextStatus;
      if (neverOpened && readingChanged) checkSaved.add(hash);
      const linkChanged =
        existing.metadata?.bookOrbitSource !== source ||
        existing.metadata?.bookOrbitFileHash !== fileHash;
      const updateChanged = !!existing.metadata?.bookOrbitUpdate !== hasUpdate;
      const rowChanged =
        existing.title !== title ||
        existing.author !== author ||
        existing.format !== nextFormat ||
        readingChanged ||
        (existing.deletedAt ?? null) !== null ||
        // A newer file on the server doesn't move the book on the shelf.
        (linkChanged && !hasUpdate);

      if (
        !rowChanged &&
        !linkChanged &&
        !updateChanged &&
        !metaChanged &&
        !audiobookFlagChanged &&
        !seenChanged
      ) {
        if (replaced && !byId.deletedAt) replacedCandidates.push({ from: byId, to: existing });
        continue;
      }

      const updated: Book = {
        ...existing,
        format: nextFormat,
        title,
        author,
        // The local file and the cloud object are named from sourceTitle.
        sourceTitle: existing.sourceTitle || existing.title,
        primaryLanguage: card.language?.trim() || existing.primaryLanguage,
        progress,
        readingStatus: nextStatus,
        readingStatusUpdatedAt: nextStatusAt,
        deletedAt: null,
        updatedAt: rowChanged ? now : existing.updatedAt,
        metadata: applyBookOrbitMetadata(
          existing.metadata,
          {
            bookOrbitSource: source,
            bookOrbitFileHash: fileHash,
            bookOrbitHasAudiobook: hasAudiobook,
            bookOrbitSeen: nextSeen,
            bookOrbitUpdate: hasUpdate,
            series,
            seriesIndex,
            subject: serverSubjects,
          },
          keepMetadata,
        ),
      };
      if (tags !== undefined) updated.tags = tags;
      else delete updated.tags;
      upserts.push(updated);
      if (replaced && !byId.deletedAt) replacedCandidates.push({ from: byId, to: updated });
    } else {
      const stub: Book = {
        hash,
        format,
        title: serverTitle,
        author: serverAuthor,
        sourceTitle: serverTitle,
        primaryLanguage: card.language?.trim() || undefined,
        ...(serverTags ? { tags: serverTags } : {}),
        ...(serverProgress ? { progress: serverProgress } : {}),
        ...(readingStatus ? { readingStatus } : {}),
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
        metadata: applyBookOrbitMetadata(
          undefined,
          {
            bookOrbitSource: source,
            bookOrbitFileHash: fileHash,
            bookOrbitHasAudiobook: hasAudiobook,
            bookOrbitSeen: {
              status: readingStatus ?? null,
              progress: serverPercent,
              size: file.sizeBytes ?? undefined,
            },
            series,
            seriesIndex,
            subject: serverSubjects,
          },
          false,
        ),
      };
      upserts.push(stub);
      if (replaced && !byId.deletedAt) replacedCandidates.push({ from: byId, to: stub });
    }
  }

  // A replaced file can move to another listed book, which then holds the entry.
  for (const book of replacedBooks) {
    if (matchedHashes.has(book.hash)) continue;
    if (isServerOnly(book)) tombstoneHashes.push(book.hash);
    else upserts.push({ ...book, updatedAt: now, metadata: stripBookOrbitMetadata(book.metadata) });
  }

  for (const [bookId, book] of existingByBookId) {
    if (seenBookIds.has(bookId) || matchedHashes.has(book.hash) || book.deletedAt) continue;
    if (!isServerOnly(book)) {
      // Keep the user's copy (on this device or in the cloud); just detach it.
      upserts.push({
        ...book,
        updatedAt: now,
        metadata: stripBookOrbitMetadata(book.metadata),
      });
    } else {
      tombstoneHashes.push(book.hash);
    }
  }

  const replacedPairs = replacedCandidates.filter(
    ({ from, to }) => !matchedHashes.has(from.hash) && from.hash !== to.hash,
  );

  return { upserts, tombstoneHashes, replacedPairs, checkSaved };
};

const isAudiobookOnly = (card: BookOrbitBookCard): boolean =>
  !selectPrimaryEbookFile(card.files) && hasBookOrbitAudiobook(card.files);

/** An audiobook the library sync listed. One added from the OPDS catalog has no source. */
export const isBookOrbitSyncedAudiobook = (book: Pick<Book, 'metadata'>): boolean =>
  isBookOrbitAudioFilePath(book.metadata?.bookOrbitSource);

/** The rows of the audiobooks without an ebook, by BookOrbit book id. */
const findAudiobooks = (library: Book[]): Map<number, Book> => {
  const audiobooks = new Map<number, Book>();
  for (const book of library) {
    const bookId = parseBookOrbitAudioFilePath(book.filePath);
    if (bookId === null) continue;
    const prev = audiobooks.get(bookId);
    if (!prev || prev.deletedAt) audiobooks.set(bookId, book);
  }
  return audiobooks;
};

/** The length in seconds of each listed audiobook the shelf has none for yet. */
const loadAudiobookDurations = async (
  client: Pick<BookOrbitClient, 'getManifest'>,
  cards: BookOrbitBookCard[],
  library: Book[],
): Promise<Map<number, number>> => {
  const audiobooks = findAudiobooks(library);
  const outcomes = await runWithConcurrency(
    cards.filter((card) => {
      const book = audiobooks.get(card.id);
      return (
        isAudiobookOnly(card) &&
        !book?.duration &&
        (!book || !!book.deletedAt || isBookOrbitSyncedAudiobook(book))
      );
    }),
    MANIFEST_CONCURRENCY,
    ({ id }) =>
      withTimeout(
        client.getManifest(id),
        MANIFEST_TIMEOUT_MS,
        'BookOrbit audiobook manifest request',
      ),
  );
  const durations = new Map<number, number>();
  for (const outcome of outcomes) {
    const { id, title } = outcome.item;
    if ('result' in outcome) {
      durations.set(
        id,
        manifestTracks(outcome.result).reduce((sum, track) => sum + track.duration, 0),
      );
    } else {
      console.warn(`[BookOrbit] reading the audiobook "${title}" failed:`, outcome.error);
    }
  }
  return durations;
};

/** Pure: compute the library delta for the audiobooks that have no ebook. */
const reconcileBookOrbitAudiobooks = (input: {
  cards: BookOrbitBookCard[];
  library: Book[];
  durations: Map<number, number>;
  /** When the listing was requested. */
  listedAt: number;
  now: number;
}): { upserts: Book[]; tombstoneHashes: string[] } => {
  const { cards, library, durations, listedAt, now } = input;
  const audiobooks = findAudiobooks(library);
  const listedIds = new Set<number>();
  const upserts: Book[] = [];
  for (const card of cards) {
    if (!isAudiobookOnly(card)) continue;
    listedIds.add(card.id);
    const existing = audiobooks.get(card.id);
    if (existing && !existing.deletedAt && !isBookOrbitSyncedAudiobook(existing)) continue;
    // Changed here since, as by the player: the next listing is compared with it.
    if (existing && existing.updatedAt > listedAt) continue;
    const duration = existing?.duration || durations.get(card.id);
    // Without its manifest and tracks the player can't open it either.
    if (!duration) continue;

    const { title, author, tags, series, seriesIndex, subject, readingStatus } = describeCard(card);
    const keepMetadata = !!existing?.metadataUpdatedAt;
    // The listing has a rounded percentage, and the player saves the exact second.
    const heard = Math.round(((card.readingProgress ?? 0) / 100) * duration);
    const movedOnServer =
      heard > 0 && (!existing?.progress || Math.abs(heard - existing.progress[0]) >= 60);
    const filePath = makeBookOrbitAudioFilePath(card.id);
    const updated: Book = {
      ...(existing ?? { createdAt: now, updatedAt: now, sourceTitle: title }),
      // The same row as playing it from the OPDS catalog adds.
      hash: md5(filePath),
      format: 'BOOKORBIT',
      filePath,
      title: keepMetadata ? existing!.title : title,
      author: keepMetadata ? existing!.author : author,
      tags: keepMetadata ? existing!.tags : tags,
      primaryLanguage: card.language?.trim() || existing?.primaryLanguage,
      duration,
      progress: movedOnServer ? [heard, Math.round(duration)] : existing?.progress,
      readingStatus: existing?.readingStatusUpdatedAt
        ? existing.readingStatus
        : (readingStatus ?? existing?.readingStatus),
      deletedAt: null,
      metadata: applyBookOrbitMetadata(
        existing?.metadata,
        { bookOrbitSource: filePath, series, seriesIndex, subject },
        keepMetadata,
      ),
    };
    if (existing && JSON.stringify(existing) === JSON.stringify(updated)) continue;
    upserts.push({ ...updated, updatedAt: now });
  }
  const tombstoneHashes = [...audiobooks]
    .filter(
      ([id, book]) => !book.deletedAt && isBookOrbitSyncedAudiobook(book) && !listedIds.has(id),
    )
    .map(([, book]) => book.hash);
  return { upserts, tombstoneHashes };
};

export const downloadServerCover = async (
  appService: AppService,
  client: Pick<BookOrbitClient, 'fetchCover'>,
  book: Book,
  bookId: number,
): Promise<boolean> => {
  try {
    const res = await client.fetchCover(bookId);
    if (!res.ok) return false;
    const bytes = await res.arrayBuffer();
    if (!bytes.byteLength) return false;
    // The reader chose one meanwhile, or the book was imported with its own.
    if (await appService.exists(getCoverFilename(book), 'Books')) return false;
    await appService.createDir(getDir(book), 'Books', true);
    await appService.writeFile(getCoverFilename(book), 'Books', bytes);
    book.coverHash = partialMD5FromBytes(bytes);
    book.coverImageUrl = await appService.generateCoverImageUrl(book);
    book.coverDownloadedAt = Date.now();
    return true;
  } catch (error) {
    console.warn(`[Library] failed to download cover for "${book.title}":`, error);
    return false;
  }
};

const autoPairDeps = async (
  appService: AppService,
  client: Pick<BookOrbitClient, 'getManifest'>,
  book: Book,
  bookId: number,
  settings: SystemSettings,
): Promise<AutoPairDeps> => {
  const { loadEbookChapterIds } = await import('@/services/bookorbit/autoPair');
  return {
    book,
    bookId,
    loadManifest: (id) =>
      withTimeout(
        client.getManifest(id),
        MANIFEST_TIMEOUT_MS,
        'BookOrbit audiobook manifest request',
      ),
    loadTocChapterIds: (target) => loadEbookChapterIds(appService, target),
    appService,
    settings,
  };
};

interface ListedBook {
  card: BookOrbitBookCard;
  book: Book;
  /** Missing until the server has read the file. */
  fileHash?: string | null;
}

/** The listed books on the shelf: linked by an earlier sync, or the same file. */
const matchListedBooks = (cards: BookOrbitBookCard[], library: Book[]): ListedBook[] => {
  const byBookId = new Map<number, Book>();
  const byHash = new Map<string, Book>();
  for (const book of library) {
    if (book.deletedAt) continue;
    byHash.set(book.hash, book);
    const parsed = parseBookOrbitEbookSource(book.metadata?.bookOrbitSource);
    if (parsed) byBookId.set(parsed.bookId, book);
  }
  return cards.flatMap((card) => {
    const fileHash = selectPrimaryEbookFile(card.files)?.file.fileHash;
    const book = byBookId.get(card.id) ?? (fileHash ? byHash.get(fileHash) : undefined);
    return book ? [{ card, book, fileHash }] : [];
  });
};

/** Send the statuses changed here, and note on each card what the server has now. */
const pushReadingStatuses = async (
  appService: AppService,
  client: Pick<BookOrbitClient, 'setReadStatus'>,
  listed: ListedBook[],
  sendOnly: boolean,
  isCancelled: () => boolean,
): Promise<void> => {
  for (const { card, book } of listed) {
    const { readingStatus: status, readingStatusUpdatedAt: statusAt } = book;
    if (!status || compareReadingStatus(book, card, sendOnly) !== 'push') continue;
    if (isCancelled()) return;
    // Changed here while an earlier one was sent: the next sync sends what it is then.
    if (!useLibraryStore.getState().library.includes(book)) continue;
    try {
      const readStatus = await client.setReadStatus(card.id, SERVER_READ_STATUS[status]);
      // Sent to the account just replaced: the new one still has to get it.
      if (isCancelled()) return;
      card.readStatus = readStatus;
      // Seen at once: a change made here while the server answered is then the later one.
      const { library, setLibrary } = useLibraryStore.getState();
      setLibrary(
        library.map((row) =>
          row.hash === book.hash && row.metadata?.bookOrbitSeen
            ? {
                ...row,
                metadata: {
                  ...row.metadata,
                  bookOrbitSeen: { ...row.metadata.bookOrbitSeen, status, statusAt },
                },
              }
            : row,
        ),
      );
      // A sync that changes no row doesn't save the library by itself.
      appService.retryLibrarySave = true;
    } catch (error) {
      console.warn(`[BookOrbit] sending the status of "${book.title}" failed:`, error);
    }
  }
};

/** Whether progress that changed on the server was read later than the reader's own copy. */
const checkNewerProgress = async (
  appService: AppService,
  settings: SystemSettings,
  listed: ListedBook[],
): Promise<Map<Book, boolean>> => {
  const changed = listed.flatMap(({ card, book, fileHash }) => {
    const percent = getServerPercent(card);
    return fileHash &&
      !isNeverDownloaded(book) &&
      percent !== undefined &&
      percent !== book.metadata?.bookOrbitSeen?.progress &&
      !isAtPercent(book, percent)
      ? [{ book, fileHash }]
      : [];
  });
  if (!changed.length) return new Map();
  const { BookOrbitClient } = await import('@/services/bookorbit/BookOrbitClient');
  const client = new BookOrbitClient(settings.bookorbit);
  const outcomes = await runWithConcurrency(
    changed,
    PROGRESS_CHECK_CONCURRENCY,
    async ({ book, fileHash }) => {
      const readAt = await client.getProgressTime(fileHash);
      const config = await appService.loadBookConfig(book, settings);
      return readAt > (config.location ? (getPositionTime(config) ?? config.updatedAt) : 0);
    },
  );
  const newer = new Map<Book, boolean>();
  for (const outcome of outcomes) {
    const { book } = outcome.item;
    if ('result' in outcome) newer.set(book, outcome.result);
    else
      console.warn(`[BookOrbit] checking the progress of "${book.title}" failed:`, outcome.error);
  }
  return newer;
};

export const syncBookOrbitLibrary = async (appService: AppService): Promise<void> => {
  const gen = syncGeneration;
  const { settings, setSettings, saveSettings } = useSettingsStore.getState();
  const bo = settings.bookorbit;
  if (!bo?.enabled || !bo.syncLibrary || !useLibraryStore.getState().libraryLoaded) return;

  const { createBookOrbitClient } = await import('@/services/bookorbit/createClient');
  const client = createBookOrbitClient();
  if (!client) return;

  const listedAt = Date.now();
  const libraries = await client.getLibraries();
  const selectedLibraries = bo.libraryIds
    ? libraries.filter((lib) => bo.libraryIds!.includes(lib.id))
    : libraries;

  const cardLists = await Promise.all(
    selectedLibraries.map((lib) => client.getLibraryBooks(lib.id)),
  );
  const cards = cardLists
    .flat()
    .filter((card) => bo.syncAudiobooks !== false || !isAudiobookOnly(card));

  // The listing has no file hashes. Reuse the hash each listed file was given
  // and read the catalog only for a file without one, so a new entry gets the
  // id BookOrbit and a local copy of the file share, or with another size than
  // before: the server rewrote it (#9996).
  const known = new Map<number, { fileHash: string; size?: number; downloaded: boolean }>();
  for (const book of useLibraryStore.getState().library) {
    const parsed = parseBookOrbitEbookSource(book.metadata?.bookOrbitSource);
    const { bookOrbitFileHash: fileHash, bookOrbitSeen: seen } = book.metadata ?? {};
    if (parsed && fileHash) {
      known.set(parsed.fileId, { fileHash, size: seen?.size, downloaded: !!book.downloadedAt });
    }
  }
  const needsHash = (card: BookOrbitBookCard) => {
    const file = selectPrimaryEbookFile(card.files)?.file;
    if (!file) return false;
    const entry = known.get(file.id);
    if (!entry) return true;
    // Entries from before sizes were kept have none: only the copies here are worth a request.
    return !!file.sizeBytes && file.sizeBytes !== entry.size && (!!entry.size || entry.downloaded);
  };
  let hashes: Map<number, string> | undefined;
  const unknown = cards.filter(needsHash);
  if (unknown.length > 0) {
    if (bo.userkey) {
      const { BookOrbitClient } = await import('@/services/bookorbit/BookOrbitClient');
      hashes = await new BookOrbitClient(bo).getFileHashes();
    } else {
      hashes = await client.getFileHashes(unknown.map((card) => card.id));
    }
  }
  // Its new size counts as seen only with its new hash: until then the next sync asks again.
  for (const card of unknown) {
    for (const file of card.files ?? []) if (!hashes?.has(file.id)) file.sizeBytes = null;
  }
  for (const file of cards.flatMap((card) => card.files ?? [])) {
    file.fileHash ??= hashes?.get(file.id) ?? known.get(file.id)?.fileHash;
  }

  const isCancelled = () => {
    const latest = useSettingsStore.getState().settings.bookorbit;
    return (
      gen !== syncGeneration ||
      !latest?.enabled ||
      !latest.syncLibrary ||
      // The listing is another account's when the credentials were replaced meanwhile.
      (['username', 'userkey', 'apiKey'] as const).some((key) => latest[key] !== bo[key])
    );
  };
  const listBooks = () => matchListedBooks(cards, useLibraryStore.getState().library);
  const sendOnly = bo.strategy === 'send';
  await pushReadingStatuses(appService, client, listBooks(), sendOnly, () => {
    const { bookorbit: latest } = useSettingsStore.getState().settings;
    return isCancelled() || !latest.syncBookStates || latest.strategy === 'receive';
  });
  const newerProgress =
    bo.syncProgress && bo.userkey && !sendOnly
      ? await checkNewerProgress(appService, settings, listBooks())
      : undefined;
  const { library } = useLibraryStore.getState();
  const durations = await loadAudiobookDurations(client, cards, library);

  const now = Date.now();
  const initial = reconcileBookOrbitBooks({
    cards,
    library: useLibraryStore.getState().library,
    syncStatus: bo.syncBookStates,
    syncProgress: bo.syncProgress,
    sendOnly,
    newerProgress,
    now,
  });
  const initialAudiobooks = reconcileBookOrbitAudiobooks({
    cards,
    library,
    durations,
    listedAt,
    now,
  });
  const coverMap = new Map<
    string,
    {
      replacedHash: Book['coverHash'];
      cover: Pick<Book, 'coverHash' | 'coverImageUrl' | 'coverDownloadedAt'>;
    }
  >();
  const getBookId = (book: Book) => {
    const source = book.metadata?.bookOrbitSource;
    return parseBookOrbitEbookSource(source)?.bookId ?? parseBookOrbitAudioFilePath(source);
  };
  // The listed rows still without one: its download failed, or another device
  // synced the row here. A book imported here has the cover of its own file.
  const coverIds = new Set<number | null>(
    cards.filter((card) => card.hasCover).map((card) => card.id),
  );
  const uncovered = library
    .filter((book) => !book.deletedAt && !book.downloadedAt && !book.coverDownloadedAt)
    .filter((book) => coverIds.has(getBookId(book)))
    .map((book) => ({ ...book }));
  // One row for each BookOrbit book: a replaced file's new row takes the place of the old one.
  const toCover = new Map(
    [...uncovered, ...initial.upserts, ...initialAudiobooks.upserts].map((book) => [
      getBookId(book),
      book,
    ]),
  );
  for (const [bookId, book] of toCover) {
    const replacedHash = book.coverHash;
    if (!bookId || (await appService.exists(getCoverFilename(book), 'Books'))) continue;
    if (await downloadServerCover(appService, client, book, bookId)) {
      const { coverHash, coverImageUrl, coverDownloadedAt } = book;
      coverMap.set(book.hash, {
        replacedHash,
        cover: { coverHash, coverImageUrl, coverDownloadedAt },
      });
    }
  }

  // Another window may have downloaded and read a catalog entry since this shelf loaded.
  for (const hash of initial.tombstoneHashes) initial.checkSaved.add(hash);
  const saved = initial.checkSaved.size ? await appService.loadLibraryBooks() : [];
  if (isCancelled()) return;
  const latestBo = useSettingsStore.getState().settings.bookorbit;
  const nowSendOnly = latestBo.strategy === 'send';

  const live = useLibraryStore.getState();
  if (!live.libraryLoaded) return;
  const merged = new Map<string, Book>();
  for (const book of live.library) {
    if (!book.deletedAt || !merged.has(book.hash)) merged.set(book.hash, book);
  }
  const newerSaved = new Set<Book>();
  for (const book of saved) {
    if (!initial.checkSaved.has(book.hash)) continue;
    const local = merged.get(book.hash);
    if (local && isServerOnly(local) && book.updatedAt > local.updatedAt) {
      merged.set(book.hash, book);
      newerSaved.add(book);
    }
  }
  const { upserts, tombstoneHashes, replacedPairs } = reconcileBookOrbitBooks({
    cards,
    library: newerSaved.size ? Array.from(merged.values()) : live.library,
    newerSaved,
    syncStatus: latestBo.syncBookStates,
    syncProgress: latestBo.syncProgress,
    sendOnly: nowSendOnly,
    newerProgress: latestBo.syncProgress && !nowSendOnly ? newerProgress : undefined,
    now,
  });
  const audiobooks = reconcileBookOrbitAudiobooks({
    cards,
    library: live.library,
    durations,
    listedAt,
    now,
  });
  for (const book of [...upserts, ...audiobooks.upserts]) merged.set(book.hash, book);
  for (const [hash, { replacedHash, cover }] of coverMap) {
    const book = merged.get(hash);
    // Unless the reader chose one while the others were downloaded.
    if (book && book.coverHash === replacedHash) merged.set(hash, { ...book, ...cover });
  }
  for (const hash of [...tombstoneHashes, ...audiobooks.tombstoneHashes]) {
    const existing = merged.get(hash);
    if (existing) merged.set(hash, { ...existing, deletedAt: now });
  }
  const newLibrary = Array.from(merged.values());

  const changed =
    merged.size !== live.library.length ||
    newLibrary.some((book, index) => book !== live.library[index]);
  if (changed) live.setLibrary(newLibrary);
  if (changed || appService.retryLibrarySave) {
    appService.retryLibrarySave = false;
    await appService.saveLibraryBooks(newLibrary);
  }

  const latestSettings = useSettingsStore.getState().settings;
  const updatedSettings = {
    ...latestSettings,
    bookorbit: { ...latestSettings.bookorbit, lastLibrarySyncAt: now },
  };
  setSettings(updatedSettings);
  const envConfig: EnvConfigType = { getAppService: async () => appService };
  await saveSettings(envConfig, updatedSettings);

  const { hasValidBookOrbitPairingDuration, isInvalidBookOrbitPairing } = await import(
    '@/services/bookorbit/pairing'
  );
  for (const { from, to } of replacedPairs) {
    if (gen !== syncGeneration) break;
    try {
      const { audiobook, viewSettings } = await appService.loadBookConfig(from, updatedSettings);
      if (audiobook?.source?.kind !== 'bookorbit' || !hasValidBookOrbitPairingDuration(audiobook)) {
        continue;
      }
      const config = await appService.loadBookConfig(to, updatedSettings);
      if (config.audiobook && !isInvalidBookOrbitPairing(config.audiobook)) continue;
      await appService.saveBookConfig(
        to,
        {
          ...config,
          audiobook,
          viewSettings: { ...config.viewSettings, ttsUseNarration: viewSettings?.ttsUseNarration },
        } as BookConfig,
        updatedSettings,
      );
    } catch (error) {
      console.warn('[BookOrbit] migrating audiobook pairing after file replacement failed:', error);
    }
  }

  // Only a pairing saved before the server knew the durations is retried. A book
  // with none is left alone: unpairing it by hand leaves no other trace.
  for (const book of newLibrary) {
    if (gen !== syncGeneration) break;
    const parsed = parseBookOrbitEbookSource(book.metadata?.bookOrbitSource);
    if (!parsed || book.deletedAt || !book.downloadedAt || !book.metadata?.bookOrbitHasAudiobook) {
      continue;
    }
    try {
      const { audiobook } = await appService.loadBookConfig(book, updatedSettings);
      if (!isInvalidBookOrbitPairing(audiobook)) continue;
      const { refreshBookOrbitPairing } = await import('@/services/bookorbit/autoPair');
      await refreshBookOrbitPairing(
        await autoPairDeps(appService, client, book, parsed.bookId, updatedSettings),
      );
    } catch (error) {
      console.warn('[BookOrbit] refreshing audiobook pairing during library sync failed:', error);
    }
  }

  recordFlow({ ...LIBRARY_PULL, count: 0 });
};

const fetchBookOrbitEbook = async (
  client: Pick<BookOrbitClient, 'fetchBookFile'>,
  fileId: number,
): Promise<ArrayBuffer> => {
  const res = await client.fetchBookFile(fileId);
  if (!res.ok) {
    throw new Error(`BookOrbit file download failed: ${res.status}`);
  }
  const bytes = await res.arrayBuffer();
  if (!bytes.byteLength) {
    throw new Error('BookOrbit returned an empty ebook file');
  }
  return bytes;
};

const pairDownloadedEbook = async (
  appService: AppService,
  client: Pick<BookOrbitClient, 'getManifest'>,
  book: Book,
  bookId: number,
): Promise<void> => {
  if (!book.metadata?.bookOrbitHasAudiobook || book.format !== 'EPUB') return;
  try {
    const { autoPairBookOrbitAudiobook } = await import('@/services/bookorbit/autoPair');
    const { settings } = useSettingsStore.getState();
    await autoPairBookOrbitAudiobook(
      await autoPairDeps(appService, client, book, bookId, settings),
    );
  } catch (error) {
    console.warn('[BookOrbit] auto-pairing after bookshelf download failed:', error);
  }
};

export const downloadBookOrbitEbook = async (
  appService: AppService,
  book: Book,
): Promise<boolean> => {
  const parsed = parseBookOrbitEbookSource(book.metadata?.bookOrbitSource);
  if (!parsed) return false;
  const { createBookOrbitClient } = await import('@/services/bookorbit/createClient');
  const client = createBookOrbitClient();
  if (!client) return false;

  const bytes = await fetchBookOrbitEbook(client, parsed.fileId);
  await appService.createDir(getDir(book), 'Books', true);
  await appService.writeFile(getLocalBookFilename(book), 'Books', bytes);
  const now = Date.now();
  book.downloadedAt = now;
  book.updatedAt = now;
  recordFlow({ ...LIBRARY_PULL, bookTitle: book.title });

  await pairDownloadedEbook(appService, client, book, parsed.bookId);
  return true;
};

/**
 * Give a shelved book the file its server has now, under that file's own hash. It stays
 * the same book: its details, what was read and noted in it and its audiobook come along.
 * Resolves to its new row, or null when it or its download was deleted meanwhile.
 */
export const replaceBookFile = async (
  appService: AppService,
  book: Book,
  bytes: ArrayBuffer,
  downloadCover: (book: Book) => Promise<unknown>,
): Promise<{ updated: Book; config: BookConfig } | null> => {
  const { hash: oldHash, downloadedAt } = book;
  const getLibrary = () => useLibraryStore.getState().library;
  // The shelf's row for the book as it is now, unless it or its download was deleted.
  const getShelved = (version = oldHash) =>
    getLibrary().find(
      (row) => row.hash === version && !row.deletedAt && (row.downloadedAt || !downloadedAt),
    );

  const hash = partialMD5FromBytes(bytes);
  const shelved = getShelved();
  if (!shelved) return null;
  if (getLibrary().some((row) => row !== shelved && row.hash === hash && !row.deletedAt)) {
    throw new Error('The newer file is another book on the shelf');
  }

  // As for a new entry, the server's cover goes before the one in the file.
  await downloadCover({ ...shelved, hash });
  const before = { ...shelved };
  const row = { ...shelved };
  const rows = [row];
  const retireAfterSave: string[] = [];
  const file = new File([bytes], getLocalBookFilename(shelved).split('/').pop()!);
  await appService.importBook(file, rows, { replaces: row, retireAfterSave });
  const { createdAt: _createdAt, ...imported } = Object.fromEntries(
    Object.entries(row).filter(([key, value]) => value !== before[key as keyof Book]),
  ) as Partial<Book>;
  const hasNewCover = (current: Book) => current.coverUpdatedAt !== before.coverUpdatedAt;
  // What the import didn't set comes from the shelf: it can have been read or edited since.
  const takeShelved = (current: Book) => {
    const { bookOrbitUpdate: _update, ...metadata } = current.metadata!;
    rows[0] = { ...current, ...imported, metadata };
    if (hasNewCover(current)) rows[0].coverHash = current.coverHash;
  };
  const isNewShelved = () =>
    hash !== oldHash && getLibrary().some((row) => row.hash === hash && !row.deletedAt);
  const dropImported = async () => {
    if (hash === oldHash || isNewShelved()) return;
    await appService.deleteDir(hash, 'Books', true).catch(console.warn);
  };

  const beforeSave = getShelved();
  if (!beforeSave) {
    await dropImported();
    return null;
  }
  takeShelved(beforeSave);
  const rest = getLibrary().filter((other) => other.hash !== oldHash && other.hash !== hash);
  await appService.saveLibraryBooks([...rest, ...rows], { throwOnFailure: true });
  const envConfig: EnvConfigType = { getAppService: async () => appService };
  const { updateBooks } = useLibraryStore.getState();
  // Closing a reader window reloads the shelf from disk, which has the new version by now.
  const getSaved = () => getShelved() ?? getShelved(hash);
  // Saves the old row again, as the shelf has it, in place of the new one.
  const takeBack = async () => {
    if (isNewShelved()) return;
    const now = Date.now();
    const old = getLibrary().find((other) => other.hash === oldHash);
    const taken = [
      { ...rows[0]!, deletedAt: now, updatedAt: now },
      ...(old ? [{ ...old, updatedAt: now }] : []),
    ];
    await updateBooks(envConfig, taken, { skipSave: true });
    await appService.saveLibraryBooks(getLibrary(), { throwOnFailure: true });
    await dropImported();
  };
  // A reader still open on the old file can have saved notes since the import, and a cover
  // can have been chosen. They come along while nothing can open the new version yet.
  const { settings } = useSettingsStore.getState();
  let config: BookConfig;
  try {
    config = await appService.loadBookConfig(rows[0]!, settings);
    if (retireAfterSave.length) {
      await appService.saveBookConfig(rows[0]!, config, settings);
      const current = getSaved();
      if (current && hasNewCover(current)) {
        const [from, to] = [getCoverFilename(before), getCoverFilename(rows[0]!)];
        await appService.copyFile(from, 'Books', to, 'Books');
        imported.coverImageUrl = await appService.generateCoverImageUrl(rows[0]!);
      }
    }
  } catch (error) {
    await takeBack();
    throw error;
  }
  const afterSave = getSaved();
  if (!afterSave) {
    await takeBack();
    return null;
  }
  takeShelved(afterSave);
  await updateBooks(envConfig, rows, { skipSave: afterSave === beforeSave });
  const updated = rows[0]!;
  for (const directory of retireAfterSave) {
    await appService.deleteDir(directory, 'Books', true).catch(console.warn);
  }
  return { updated, config };
};

/** Replace a book's file with the newer one the server has (#9996). */
export const updateBookOrbitEbook = async (
  appService: AppService,
  book: Book,
): Promise<Book | null> => {
  const parsed = parseBookOrbitEbookSource(book.metadata?.bookOrbitSource);
  const { createBookOrbitClient } = await import('@/services/bookorbit/createClient');
  const client = createBookOrbitClient();
  if (!parsed || !client) throw new Error('No BookOrbit account to update the book from');

  // Removing the download meanwhile can change this very object.
  const before = { ...book };
  const bytes = await fetchBookOrbitEbook(client, parsed.fileId);
  const replaced = await replaceBookFile(appService, before, bytes, (row) =>
    downloadServerCover(appService, client, row, parsed.bookId),
  );
  if (!replaced) return null;
  const { updated, config } = replaced;
  recordFlow({ ...LIBRARY_PULL, bookTitle: updated.title });

  // One unpaired by hand stays so, as on a library sync.
  if (!before.downloadedAt || config.audiobook) {
    await pairDownloadedEbook(appService, client, updated, parsed.bookId);
  }
  return updated;
};

/** Remove BookOrbit-only entries and detach the user's own copies. */
export const removeBookOrbitLibraryBooks = async (appService: AppService): Promise<void> => {
  syncGeneration += 1;
  const now = Date.now();
  const { library } = useLibraryStore.getState();
  let changed = false;
  const newLibrary = library.map((book) => {
    const isAudio = isBookOrbitSyncedAudiobook(book);
    if (book.deletedAt || !(isBookOrbitSyncedBook(book) || isAudio)) return book;
    changed = true;
    if (!isAudio && !isServerOnly(book)) {
      return {
        ...book,
        updatedAt: now,
        metadata: stripBookOrbitMetadata(book.metadata),
      };
    }
    return { ...book, deletedAt: now };
  });
  if (!changed) return;
  useLibraryStore.getState().setLibrary(newLibrary);
  await appService.saveLibraryBooks(newLibrary);
};
