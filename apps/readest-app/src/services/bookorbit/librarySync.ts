import type { Book, BookFormat, ReadingStatus } from '@/types/book';
import type { BookMetadata } from '@/libs/document';
import type { AppService } from '@/types/system';
import type { ProgressPayload } from '@/utils/transfer';
import { getCoverFilename, getLocalBookFilename } from '@/utils/book';
import { md5, partialMD5Ranges } from '@/utils/md5';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { recordFlow } from '@/services/sync/dataFlow/log';
import {
  makeBookOrbitAudioFilePath,
  makeBookOrbitEbookSource,
  makeBookOrbitServerKey,
  normalizeBookOrbitServerUrl,
  parseBookOrbitAudioFilePath,
  parseBookOrbitAudioSource,
  parseBookOrbitEbookSource,
} from './audiobookId';
import { autoPairBookOrbitAudiobook, loadEbookChapterIds } from './autoPair';
import {
  type BookOrbitBookCard,
  type BookOrbitBookFileRef,
  type BookOrbitClient,
  type BookOrbitReadStatus,
} from './client';
import { createBookOrbitClient } from './createClient';

const MAX_COVER_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_STAGED_REFRESH_COVERS = 4;
const MAX_STAGED_REFRESH_BYTES = 16 * 1024 * 1024; // 16 MiB
const MAX_EBOOK_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB

/**
 * Merges only the changed BookOrbit rows into the live library store snapshot so
 * concurrent shelf writers outside `libraryWriteQueue` (e.g. imports, reading progress,
 * edits, or deletes that landed while `saveLibraryBooks` was awaiting) are never clobbered.
 */
const publishBookOrbitLibraryPatch = (
  _baseSnapshot: Book[],
  changedBooks: Map<string, Book>,
  prependNew = false,
): void => {
  if (changedBooks.size === 0) return;
  const liveLibrary = useLibraryStore.getState().library;
  const seen = new Set<string>();
  const updatedExisting = liveLibrary.map((item) => {
    const replacement = changedBooks.get(item.hash);
    if (replacement) {
      seen.add(item.hash);
      return replacement;
    }
    return item;
  });
  const additions: Book[] = [];
  for (const [hash, book] of changedBooks.entries()) {
    if (!seen.has(hash)) {
      additions.push(book);
    }
  }
  const nextLibrary =
    additions.length === 0
      ? updatedExisting
      : prependNew
        ? [...additions, ...updatedExisting]
        : [...updatedExisting, ...additions];
  useLibraryStore.getState().setLibrary(nextLibrary);
};
const MAX_TITLE_LEN = 500;
const MAX_SHORT_STR_LEN = 64;
const MAX_COVER_VERSION_LEN = 128;
const MAX_LIST_ITEMS = 50;
const MAX_LIST_ITEM_LEN = 128;

const ALLOWED_COVER_MIME_PREFIXES = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
];

const REJECTED_EBOOK_MIME_PREFIXES = [
  'text/html',
  'application/xhtml+xml',
  'application/json',
  'application/problem+json',
  'text/plain',
  'image/svg+xml',
];

/**
 * Formats supported by Readest's reader mapped from BookOrbit file format strings.
 * Stored in a Map so untrusted server keys like `"constructor"` or `"__proto__"`
 * can never match `Object.prototype` properties.
 */
const EBOOK_FORMAT_MAP = new Map<string, BookFormat>([
  ['epub', 'EPUB'],
  ['kepub', 'EPUB'],
  ['pdf', 'PDF'],
  ['mobi', 'MOBI'],
  ['azw', 'AZW'],
  ['azw3', 'AZW3'],
  ['cbz', 'CBZ'],
  ['fb2', 'FB2'],
]);

/** Preferred order when a BookOrbit book has multiple ebook files with no primary marker. */
const EBOOK_FORMAT_PRIORITY: Record<string, number> = {
  EPUB: 1,
  PDF: 2,
  AZW3: 3,
  MOBI: 4,
  AZW: 5,
  FB2: 6,
  CBZ: 7,
};

const AUDIO_FORMATS = new Set(['m4b', 'mp3', 'm4a', 'opus', 'ogg', 'flac', 'aac', 'wav']);

const computePartialMD5FromBuffer = (buffer: ArrayBuffer): string => {
  const bytes = new Uint8Array(buffer);
  const hash = md5.create();
  for (const [start, end] of partialMD5Ranges(bytes.byteLength)) {
    hash.update(bytes.subarray(start, end));
  }
  return hash.hex();
};

const asTrimmedString = (value: unknown, maxLen: number): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
};

export const mapBookOrbitFormat = (format: unknown): BookFormat | null => {
  if (typeof format !== 'string') return null;
  const key = format.trim().toLowerCase();
  return EBOOK_FORMAT_MAP.get(key) ?? null;
};

const isBookOrbitAudioFormat = (format: unknown): boolean => {
  if (typeof format !== 'string') return false;
  return AUDIO_FORMATS.has(format.trim().toLowerCase());
};

const isContentFile = (file: BookOrbitBookFileRef): boolean => {
  const role = typeof file.role === 'string' ? file.role.toLowerCase() : '';
  return role !== 'cover' && role !== 'extra' && role !== 'supplement';
};

const selectPrimaryBookOrbitEbookFile = (
  files: BookOrbitBookFileRef[] | undefined,
): { fileId: number; format: BookFormat; isPrimaryRole: boolean } | null => {
  if (!Array.isArray(files) || files.length === 0) return null;
  const candidates = files
    .filter(
      (f): f is BookOrbitBookFileRef =>
        !!f &&
        typeof f === 'object' &&
        typeof f.id === 'number' &&
        Number.isSafeInteger(f.id) &&
        f.id > 0 &&
        isContentFile(f),
    )
    .map((f) => ({
      file: f,
      format: mapBookOrbitFormat(f.format),
      isPrimaryRole: typeof f.role === 'string' && f.role.toLowerCase() === 'primary',
    }))
    .filter(
      (
        entry,
      ): entry is { file: BookOrbitBookFileRef; format: BookFormat; isPrimaryRole: boolean } =>
        !!entry.format,
    );

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    if (a.isPrimaryRole !== b.isPrimaryRole) return a.isPrimaryRole ? -1 : 1;
    const aPrio = EBOOK_FORMAT_PRIORITY[a.format] ?? 99;
    const bPrio = EBOOK_FORMAT_PRIORITY[b.format] ?? 99;
    if (aPrio !== bPrio) return aPrio - bPrio;
    return a.file.id - b.file.id;
  });

  const best = candidates[0]!;
  return { fileId: best.file.id, format: best.format, isPrimaryRole: best.isPrimaryRole };
};

const hasBookOrbitAudioFiles = (files: BookOrbitBookFileRef[] | undefined): boolean => {
  if (!Array.isArray(files) || files.length === 0) return false;
  return files.some(
    (f) => !!f && typeof f === 'object' && isContentFile(f) && isBookOrbitAudioFormat(f.format),
  );
};

const hasPrimaryBookOrbitAudioFile = (files: BookOrbitBookFileRef[] | undefined): boolean => {
  if (!Array.isArray(files) || files.length === 0) return false;
  return files.some(
    (f) =>
      !!f &&
      typeof f === 'object' &&
      isContentFile(f) &&
      typeof f.role === 'string' &&
      f.role.toLowerCase() === 'primary' &&
      isBookOrbitAudioFormat(f.format),
  );
};

const computeBookOrbitAudioDuration = (
  files: BookOrbitBookFileRef[] | undefined,
): number | undefined => {
  if (!Array.isArray(files) || files.length === 0) return undefined;
  let total = 0;
  for (const f of files) {
    if (
      f &&
      typeof f === 'object' &&
      isContentFile(f) &&
      isBookOrbitAudioFormat(f.format) &&
      typeof f.durationSeconds === 'number' &&
      Number.isFinite(f.durationSeconds) &&
      f.durationSeconds > 0
    ) {
      total += f.durationSeconds;
    }
  }
  return total > 0 ? Math.round(total) : undefined;
};

const hasBookOrbitMediaOverlay = (
  files: BookOrbitBookFileRef[] | undefined,
  fileId: number,
): boolean => {
  if (!Array.isArray(files) || files.length === 0) return false;
  return files.some(
    (f) => !!f && typeof f === 'object' && f.id === fileId && f.mediaOverlay?.available === true,
  );
};

export const mapBookOrbitReadStatus = (
  status: BookOrbitReadStatus | string | null | undefined,
): ReadingStatus | undefined => {
  if (typeof status !== 'string') return undefined;
  switch (status) {
    case 'read':
    case 'skimmed':
      return 'finished';
    case 'abandoned':
      return 'abandoned';
    case 'unread':
    case 'want_to_read':
      return 'unread';
    case 'reading':
    case 'on_hold':
    case 'rereading':
      return undefined;
    default:
      return undefined;
  }
};

const normalizeStringList = (values: unknown): string[] => {
  if (!Array.isArray(values) || values.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    if (out.length >= MAX_LIST_ITEMS) break;
    const trimmed = asTrimmedString(raw, MAX_LIST_ITEM_LEN);
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
};

const formatAuthors = (authors: unknown): string => {
  const list = normalizeStringList(authors);
  return list.join(', ');
};

const parseIsoMs = (iso: unknown): number | undefined => {
  if (typeof iso !== 'string' || !iso) return undefined;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : undefined;
};

/**
 * Converts BookOrbit's `readingProgress` (0..1 fraction or 0..100 percentage)
 * into Readest's `[current, total]` progress tuple.
 */
export const mapBookOrbitProgress = (
  readingProgress: number | null | undefined,
  pageCount: number | null | undefined,
): [number, number] | undefined => {
  if (typeof readingProgress !== 'number' || !Number.isFinite(readingProgress)) return undefined;
  if (readingProgress <= 0) return undefined;
  const fraction = readingProgress > 1 ? Math.min(1, readingProgress / 100) : readingProgress;
  if (typeof pageCount === 'number' && Number.isFinite(pageCount) && pageCount > 0) {
    const total = Math.round(pageCount);
    return [Math.max(1, Math.min(total, Math.round(fraction * total))), total];
  }
  const pct = Math.max(1, Math.min(100, Math.round(fraction * 100)));
  return [pct, 100];
};

const mapBookOrbitAudioProgress = (
  readingProgress: number | null | undefined,
  durationSeconds: number | undefined,
): [number, number] | undefined => {
  if (
    typeof readingProgress !== 'number' ||
    !Number.isFinite(readingProgress) ||
    readingProgress <= 0 ||
    !durationSeconds ||
    durationSeconds <= 0
  ) {
    return undefined;
  }
  const fraction = readingProgress > 1 ? Math.min(1, readingProgress / 100) : readingProgress;
  const total = Math.round(durationSeconds);
  return [Math.max(1, Math.min(total, Math.round(fraction * total))), total];
};

const ensureBookMetadata = (
  existing: BookMetadata | undefined,
  title: string,
  author: string,
  language?: string,
): BookMetadata => ({
  title,
  author,
  language: language ?? '',
  ...(existing ?? {}),
});

const applyBookOrbitMetadata = (
  existing: BookMetadata | undefined,
  fields: {
    title: string;
    author: string;
    language?: string;
    subtitle?: string;
    publisher?: string;
    identifier?: string;
    series?: string;
    seriesIndex?: number;
    subjects?: string[];
    bookOrbitSource?: string;
    bookOrbitServerUrl?: string;
    bookOrbitHasAudio?: boolean;
    bookOrbitCoverVersion?: string;
    keepUserMetadata: boolean;
    preserveExistingSource?: boolean;
  },
): BookMetadata => {
  const next: BookMetadata = ensureBookMetadata(
    existing,
    fields.title,
    fields.author,
    fields.language,
  );
  if (fields.bookOrbitSource !== undefined) {
    next.bookOrbitSource = fields.bookOrbitSource;
  } else if (!fields.preserveExistingSource) {
    delete next.bookOrbitSource;
  }
  if (fields.bookOrbitServerUrl) {
    next.bookOrbitServerUrl = fields.bookOrbitServerUrl;
  } else if (!fields.preserveExistingSource && fields.bookOrbitSource === undefined) {
    delete next.bookOrbitServerUrl;
  }
  if (fields.bookOrbitHasAudio) {
    next.bookOrbitHasAudio = true;
  } else {
    delete next.bookOrbitHasAudio;
    delete next.bookOrbitAutoPairPending;
  }
  if (fields.bookOrbitCoverVersion) {
    next.bookOrbitCoverVersion = fields.bookOrbitCoverVersion;
  } else {
    delete next.bookOrbitCoverVersion;
  }
  delete next.bookOrbitSyncRemoved;

  if (!fields.keepUserMetadata) {
    next.title = fields.title;
    next.author = fields.author;
    if (fields.language !== undefined) next.language = fields.language;
    if (fields.subtitle) next.subtitle = fields.subtitle;
    if (fields.publisher) next.publisher = fields.publisher;
    if (fields.identifier) next.identifier = fields.identifier;
    if (fields.series) next.series = fields.series;
    if (fields.seriesIndex !== undefined) next.seriesIndex = fields.seriesIndex;
    if (fields.subjects && fields.subjects.length > 0) next.subject = fields.subjects;
  }
  return next;
};

interface ReconcileBookOrbitInput {
  cards: BookOrbitBookCard[];
  existingLibrary: Book[];
  serverUrl?: string;
  now?: number;
}

interface ReconcileBookOrbitResult {
  upserts: Book[];
  coverUpdatedExisting: Book[];
  detachedBooks: Book[];
  tombstoneHashes: string[];
  /** Maps `book.hash` -> BookOrbit numeric `bookId` for entries needing cover downloads. */
  coverTargets: Map<string, number>;
}

/**
 * Pure reconciliation between BookOrbit server book cards and the local Readest library.
 *
 * - Matches existing rows by `bookOrbitSource`, `bookId`, deterministic stub hash
 *   (recovering previously detached downloaded books), or `bookOrbitFileHash`.
 * - Respects user-initiated deletions (`deletedAt != null && !bookOrbitSyncRemoved`)
 *   so deleted books are not resurrected on subsequent syncs.
 * - Preserves user-edited metadata (`metadataUpdatedAt`), local `readingStatus`
 *   (timestamp LWW), local `progress`, `groupId`/`groupName`, `downloadedAt`, and `filePath`.
 * - Never bumps `updatedAt` for non-reading metadata sync updates (protecting Date Read sort).
 * - Books with only non-EPUB ebook files + primary audio stay as playable `BOOKORBIT`
 *   audiobooks instead of becoming unpairable PDF stubs.
 */
export const reconcileBookOrbitBooks = (
  input: ReconcileBookOrbitInput,
): ReconcileBookOrbitResult => {
  const { cards, existingLibrary } = input;
  const now = input.now ?? Date.now();
  const normalizedServerUrl = normalizeBookOrbitServerUrl(input.serverUrl);
  const serverKey = normalizedServerUrl ? makeBookOrbitServerKey(normalizedServerUrl) : undefined;

  const existingBySource = new Map<string, Book>();
  const existingByBookId = new Map<number, Book>();
  const existingByHash = new Map<string, Book>();
  const existingAudioByBookId = new Map<number, Book>();

  // Precedence when multiple rows share a source or bookId:
  // live (!deletedAt) > user-deleted (deletedAt && !bookOrbitSyncRemoved) > sync-removed.
  const rankExisting = (book: Book): number => {
    if (book.deletedAt == null) return 3;
    if (!book.metadata?.bookOrbitSyncRemoved) return 2;
    return 1;
  };
  const setPreferred = <K>(map: Map<K, Book>, key: K, candidate: Book) => {
    const prev = map.get(key);
    if (!prev || rankExisting(candidate) > rankExisting(prev)) {
      map.set(key, candidate);
    }
  };

  for (const book of existingLibrary) {
    existingByHash.set(book.hash, book);

    const bookServerUrl = normalizeBookOrbitServerUrl(book.metadata?.bookOrbitServerUrl);
    const isDifferentServer = Boolean(
      normalizedServerUrl && bookServerUrl && bookServerUrl !== normalizedServerUrl,
    );

    const src = book.metadata?.bookOrbitSource;
    if (src && !isDifferentServer) {
      setPreferred(existingBySource, src, book);
      const parsedEbook = parseBookOrbitEbookSource(src);
      if (
        parsedEbook &&
        (!serverKey || !parsedEbook.serverKey || parsedEbook.serverKey === serverKey)
      ) {
        setPreferred(existingByBookId, parsedEbook.bookId, book);
      }
    }

    const parsedAudio = parseBookOrbitAudioSource(book.filePath ?? book.metadata?.bookOrbitSource);
    if (
      parsedAudio !== null &&
      !isDifferentServer &&
      (!serverKey || !parsedAudio.serverKey || parsedAudio.serverKey === serverKey)
    ) {
      setPreferred(existingAudioByBookId, parsedAudio.bookId, book);
    }
  }

  const seenHashes = new Set<string>();
  const claimedMergedTargets = new Set<string>();
  const upserts: Book[] = [];
  const coverUpdatedExisting: Book[] = [];
  const coverTargets = new Map<string, number>();

  for (const card of cards) {
    if (!card || typeof card.id !== 'number' || !Number.isSafeInteger(card.id) || card.id <= 0) {
      continue;
    }

    const primaryEbookCandidate = selectPrimaryBookOrbitEbookFile(card.files);
    const hasAudio = hasBookOrbitAudioFiles(card.files);

    // Readest can only pair audiobooks with reflowable EPUBs. If a BookOrbit entry
    // has audio and only a non-EPUB companion (e.g. a PDF booklet alongside an M4B
    // audiobook), prefer keeping it playable as a BOOKORBIT audiobook.
    const preferAudioOnly =
      hasAudio &&
      primaryEbookCandidate !== null &&
      primaryEbookCandidate.format !== 'EPUB' &&
      (hasPrimaryBookOrbitAudioFile(card.files) || !primaryEbookCandidate.isPrimaryRole);

    const primaryEbook = preferAudioOnly ? null : primaryEbookCandidate;
    if (!primaryEbook && !hasAudio) continue;

    const hasOverlay = primaryEbook
      ? hasBookOrbitMediaOverlay(card.files, primaryEbook.fileId)
      : false;

    const title = asTrimmedString(card.title, MAX_TITLE_LEN) ?? `#${card.id}`;
    const author = formatAuthors(card.authors);
    const coverVersion = asTrimmedString(card.coverVersion, MAX_COVER_VERSION_LEN);
    const primaryLanguage = asTrimmedString(card.language, MAX_SHORT_STR_LEN);
    const subtitle = asTrimmedString(card.subtitle, MAX_TITLE_LEN);
    const publisher = asTrimmedString(card.publisher, MAX_TITLE_LEN);
    const identifier = asTrimmedString(card.isbn13, MAX_SHORT_STR_LEN);
    const series = asTrimmedString(card.seriesName, MAX_TITLE_LEN);
    const parsedSeriesIdx =
      typeof card.seriesIndex === 'number'
        ? card.seriesIndex
        : typeof card.seriesIndex === 'string' && card.seriesIndex.trim() !== ''
          ? Number(card.seriesIndex)
          : NaN;
    const seriesIndex = Number.isFinite(parsedSeriesIdx) ? parsedSeriesIdx : undefined;
    const pageCount =
      typeof card.pageCount === 'number' && Number.isFinite(card.pageCount) && card.pageCount > 0
        ? Math.round(card.pageCount)
        : undefined;
    const tags = normalizeStringList(card.tags);
    const genres = normalizeStringList(card.genres);
    const subjects = normalizeStringList([...genres, ...tags]);
    const serverReadingStatus = mapBookOrbitReadStatus(card.readStatus?.status);
    const serverStatusUpdatedAt = parseIsoMs(card.readStatus?.updatedAt);

    if (primaryEbook) {
      const source = makeBookOrbitEbookSource(card.id, primaryEbook.fileId, serverKey);
      const legacySource = serverKey
        ? makeBookOrbitEbookSource(card.id, primaryEbook.fileId)
        : undefined;
      const stubHash = md5(source);
      const legacyStubHash = legacySource ? md5(legacySource) : undefined;
      let existing = [
        existingBySource.get(source),
        legacySource ? existingBySource.get(legacySource) : undefined,
        existingByBookId.get(card.id),
        existingByHash.get(stubHash),
        legacyStubHash ? existingByHash.get(legacyStubHash) : undefined,
      ]
        .filter((b): b is Book => b !== undefined)
        .filter((b) => {
          const bServerUrl = normalizeBookOrbitServerUrl(b.metadata?.bookOrbitServerUrl);
          return !(normalizedServerUrl && bServerUrl && bServerUrl !== normalizedServerUrl);
        })
        .sort((a, b) => rankExisting(b) - rankExisting(a))[0];

      // Only pair standalone audiobooks with EPUBs (Readest's canPairAudiobook requirement).
      const canPairAudio = primaryEbook.format === 'EPUB' && hasAudio;
      const hasNarration =
        canPairAudio || (primaryEbook.format === 'EPUB' && hasOverlay) || undefined;

      if (existing) {
        seenHashes.add(existing.hash);

        // Respect user-initiated deletions ("Remove from Cloud & Device"): do not resurrect.
        if (existing.deletedAt != null) {
          if (!existing.metadata?.bookOrbitSyncRemoved) {
            continue;
          }
          if (existing.metadata?.bookOrbitMergedHash) {
            const visited = new Set<string>([existing.hash]);
            let cursor: Book | undefined = existingByHash.get(
              existing.metadata.bookOrbitMergedHash,
            );
            while (cursor) {
              if (visited.has(cursor.hash)) break;
              visited.add(cursor.hash);
              const nextHash = cursor.metadata?.bookOrbitMergedHash;
              if (cursor.deletedAt != null && cursor.metadata?.bookOrbitSyncRemoved && nextHash) {
                seenHashes.add(cursor.hash);
                cursor = existingByHash.get(nextHash);
                continue;
              }
              break;
            }
            if (cursor) {
              const cursorSrc = parseBookOrbitEbookSource(cursor.metadata?.bookOrbitSource);
              const cursorServerUrl = normalizeBookOrbitServerUrl(
                cursor.metadata?.bookOrbitServerUrl,
              );
              const boundToDifferentBook =
                cursorSrc !== null &&
                (cursorSrc.bookId !== card.id ||
                  (serverKey && cursorSrc.serverKey && cursorSrc.serverKey !== serverKey) ||
                  (normalizedServerUrl &&
                    cursorServerUrl &&
                    cursorServerUrl !== normalizedServerUrl));
              if (!boundToDifferentBook) {
                if (cursor.deletedAt != null && !cursor.metadata?.bookOrbitSyncRemoved) {
                  seenHashes.add(cursor.hash);
                  continue;
                }
                if (cursor.deletedAt == null && !claimedMergedTargets.has(cursor.hash)) {
                  claimedMergedTargets.add(cursor.hash);
                  seenHashes.add(cursor.hash);
                  existing = cursor;
                }
              }
            }
          }
          const counterpartAudio = existingAudioByBookId.get(card.id);
          if (
            counterpartAudio &&
            counterpartAudio.deletedAt != null &&
            !counterpartAudio.metadata?.bookOrbitSyncRemoved
          ) {
            seenHashes.add(counterpartAudio.hash);
            continue;
          }
        }

        const keepMetadata = !!existing.metadataUpdatedAt;
        const coverVersionChanged =
          !!coverVersion && existing.metadata?.bookOrbitCoverVersion !== coverVersion;
        const needsCover = !existing.coverDownloadedAt || coverVersionChanged;

        const nextTitle = keepMetadata ? existing.title : title;
        const nextAuthor = keepMetadata ? existing.author : author;
        const nextPrimaryLanguage = keepMetadata
          ? existing.primaryLanguage
          : (primaryLanguage ?? existing.primaryLanguage);
        const nextTags = keepMetadata ? existing.tags : tags.length > 0 ? tags : existing.tags;

        // Reading status LWW: only apply server status if local has no newer edit.
        let nextReadingStatus = existing.readingStatus;
        let nextReadingStatusUpdatedAt = existing.readingStatusUpdatedAt;
        if (serverReadingStatus !== undefined) {
          const localStatusTs = existing.readingStatusUpdatedAt ?? 0;
          const remoteStatusTs = serverStatusUpdatedAt ?? 0;
          if (
            (!existing.readingStatus && localStatusTs === 0) ||
            (remoteStatusTs > 0 && remoteStatusTs > localStatusTs)
          ) {
            nextReadingStatus = serverReadingStatus;
            nextReadingStatusUpdatedAt = serverStatusUpdatedAt ?? now;
          }
        }

        // Only seed progress if the local book has none yet (KOReader sync owns live progress).
        const nextProgress =
          existing.progress ?? mapBookOrbitProgress(card.readingProgress, pageCount);
        const nextPageCount = existing.pageCount ?? pageCount;
        const nextFormat = existing.downloadedAt ? existing.format : primaryEbook.format;
        const keepExistingSource = Boolean(
          existing.downloadedAt &&
            existing.format !== primaryEbook.format &&
            parseBookOrbitEbookSource(existing.metadata?.bookOrbitSource)?.bookId === card.id,
        );
        const nextSource = keepExistingSource ? existing.metadata!.bookOrbitSource! : source;
        const effectiveCanPairAudio = nextFormat === 'EPUB' && hasAudio;
        const effectiveHasNarration =
          effectiveCanPairAudio || (nextFormat === 'EPUB' && hasOverlay) || undefined;
        const nextHasNarration = existing.downloadedAt
          ? existing.hasNarration || effectiveHasNarration
            ? true
            : undefined
          : effectiveHasNarration;

        const metadataChanged =
          existing.metadata?.bookOrbitSource !== nextSource ||
          (normalizedServerUrl !== '' &&
            normalizeBookOrbitServerUrl(existing.metadata?.bookOrbitServerUrl) !==
              normalizedServerUrl) ||
          Boolean(existing.metadata?.bookOrbitHasAudio) !== effectiveCanPairAudio ||
          (coverVersion ?? undefined) !== (existing.metadata?.bookOrbitCoverVersion ?? undefined) ||
          Boolean(existing.metadata?.bookOrbitSyncRemoved) ||
          (!keepMetadata &&
            (existing.metadata?.title !== nextTitle ||
              existing.metadata?.author !== nextAuthor ||
              (nextPrimaryLanguage !== undefined &&
                existing.metadata?.language !== nextPrimaryLanguage) ||
              (subtitle !== undefined && existing.metadata?.subtitle !== subtitle) ||
              (publisher !== undefined && existing.metadata?.publisher !== publisher) ||
              (identifier !== undefined && existing.metadata?.identifier !== identifier) ||
              (series !== undefined && existing.metadata?.series !== series) ||
              (seriesIndex !== undefined && existing.metadata?.seriesIndex !== seriesIndex) ||
              (subjects.length > 0 &&
                JSON.stringify(existing.metadata?.subject ?? []) !== JSON.stringify(subjects))));

        const readingStateChanged =
          existing.readingStatus !== nextReadingStatus ||
          (existing.progress ?? undefined) !== (nextProgress ?? undefined) ||
          (existing.deletedAt ?? null) !== null;

        const rowChanged =
          readingStateChanged ||
          metadataChanged ||
          existing.title !== nextTitle ||
          existing.author !== nextAuthor ||
          existing.format !== nextFormat ||
          existing.primaryLanguage !== nextPrimaryLanguage ||
          existing.pageCount !== nextPageCount ||
          Boolean(existing.hasNarration) !== Boolean(nextHasNarration) ||
          JSON.stringify(existing.tags ?? []) !== JSON.stringify(nextTags ?? []);

        if (needsCover) {
          coverTargets.set(existing.hash, card.id);
        }

        if (!rowChanged) {
          if (needsCover) {
            coverUpdatedExisting.push({ ...existing });
          }
          continue;
        }

        const updated: Book = {
          ...existing,
          title: nextTitle,
          author: nextAuthor,
          format: nextFormat,
          primaryLanguage: nextPrimaryLanguage,
          pageCount: nextPageCount,
          tags: nextTags,
          readingStatus: nextReadingStatus,
          readingStatusUpdatedAt: nextReadingStatusUpdatedAt,
          progress: nextProgress,
          hasNarration: nextHasNarration,
          deletedAt: null,
          updatedAt: readingStateChanged ? now : existing.updatedAt,
          metadata: applyBookOrbitMetadata(existing.metadata, {
            title: nextTitle,
            author: nextAuthor,
            language: nextPrimaryLanguage,
            subtitle,
            publisher,
            identifier,
            series,
            seriesIndex,
            subjects,
            bookOrbitSource: nextSource,
            bookOrbitServerUrl: normalizedServerUrl || undefined,
            bookOrbitHasAudio: effectiveCanPairAudio,
            bookOrbitCoverVersion: coverVersion,
            keepUserMetadata: keepMetadata,
          }),
        };
        upserts.push(updated);
      } else {
        // If this book previously existed as an audio-only BOOKORBIT entry and just
        // gained an ebook file, carry over user edits, group, tags, and status.
        const retiringAudio = existingAudioByBookId.get(card.id);
        if (
          retiringAudio &&
          retiringAudio.deletedAt != null &&
          !retiringAudio.metadata?.bookOrbitSyncRemoved
        ) {
          seenHashes.add(retiringAudio.hash);
          continue;
        }
        const carryFromAudio =
          retiringAudio && retiringAudio.deletedAt == null ? retiringAudio : undefined;
        const keepAudioMetadata = !!carryFromAudio?.metadataUpdatedAt;

        const nextTitle = keepAudioMetadata ? carryFromAudio!.title : title;
        const nextAuthor = keepAudioMetadata ? carryFromAudio!.author : author;
        const nextPrimaryLanguage = keepAudioMetadata
          ? carryFromAudio!.primaryLanguage
          : primaryLanguage;
        const nextTags = keepAudioMetadata
          ? carryFromAudio!.tags
          : tags.length > 0
            ? tags
            : carryFromAudio?.tags;

        const stub: Book = {
          hash: stubHash,
          format: primaryEbook.format,
          title: nextTitle,
          sourceTitle: title,
          author: nextAuthor,
          primaryLanguage: nextPrimaryLanguage,
          pageCount,
          tags: nextTags,
          groupId: carryFromAudio?.groupId,
          groupName: carryFromAudio?.groupName,
          metadataUpdatedAt: carryFromAudio?.metadataUpdatedAt,
          readingStatus: carryFromAudio?.readingStatus ?? serverReadingStatus,
          readingStatusUpdatedAt:
            carryFromAudio?.readingStatusUpdatedAt ??
            (serverReadingStatus !== undefined ? (serverStatusUpdatedAt ?? now) : undefined),
          progress: mapBookOrbitProgress(card.readingProgress, pageCount),
          hasNarration,
          createdAt: carryFromAudio?.createdAt ?? now,
          updatedAt: now,
          deletedAt: null,
          metadata: applyBookOrbitMetadata(carryFromAudio?.metadata, {
            title: nextTitle,
            author: nextAuthor,
            language: nextPrimaryLanguage,
            subtitle,
            publisher,
            identifier,
            series,
            seriesIndex,
            subjects,
            bookOrbitSource: source,
            bookOrbitServerUrl: normalizedServerUrl || undefined,
            bookOrbitHasAudio: canPairAudio,
            bookOrbitCoverVersion: coverVersion,
            keepUserMetadata: keepAudioMetadata,
          }),
        };
        seenHashes.add(stubHash);
        upserts.push(stub);
        coverTargets.set(stubHash, card.id);
      }
    } else {
      // Audio-only BookOrbit book -> native streaming `BOOKORBIT` audiobook row.
      const filePath = makeBookOrbitAudioFilePath(card.id, serverKey);
      const legacyFilePath = serverKey ? makeBookOrbitAudioFilePath(card.id) : undefined;
      const hash = md5(filePath);
      const legacyHash = legacyFilePath ? md5(legacyFilePath) : undefined;
      const existing =
        existingAudioByBookId.get(card.id) ??
        existingByHash.get(hash) ??
        (legacyHash ? existingByHash.get(legacyHash) : undefined);
      const audioDuration = computeBookOrbitAudioDuration(card.files);

      if (existing) {
        seenHashes.add(existing.hash);

        if (existing.deletedAt != null) {
          if (!existing.metadata?.bookOrbitSyncRemoved) {
            continue;
          }
          const counterpartEbook = existingByBookId.get(card.id);
          if (
            counterpartEbook &&
            counterpartEbook.deletedAt != null &&
            !counterpartEbook.metadata?.bookOrbitSyncRemoved
          ) {
            seenHashes.add(counterpartEbook.hash);
            continue;
          }
        }

        // Preserve ownership of pre-existing OPDS-imported audiobooks: if the row
        // had no `bookOrbitSource` before, don't stamp one so toggling syncLibrary off
        // won't tombstone the user's OPDS entry.
        const isManagedBySync =
          existing.metadata?.bookOrbitSource === filePath ||
          (legacyFilePath !== undefined && existing.metadata?.bookOrbitSource === legacyFilePath);
        const nextAudioSource = isManagedBySync ? existing.metadata!.bookOrbitSource : undefined;
        const keepMetadata = !!existing.metadataUpdatedAt;
        const coverVersionChanged =
          !!coverVersion && existing.metadata?.bookOrbitCoverVersion !== coverVersion;
        const needsCover = !existing.coverDownloadedAt || coverVersionChanged;

        const nextTitle = keepMetadata ? existing.title : title;
        const nextAuthor = keepMetadata ? existing.author : author;
        const nextPrimaryLanguage = keepMetadata
          ? existing.primaryLanguage
          : (primaryLanguage ?? existing.primaryLanguage);
        const nextTags = keepMetadata ? existing.tags : tags.length > 0 ? tags : existing.tags;
        const nextDuration = audioDuration ?? existing.duration;

        let nextReadingStatus = existing.readingStatus;
        let nextReadingStatusUpdatedAt = existing.readingStatusUpdatedAt;
        if (serverReadingStatus !== undefined) {
          const localStatusTs = existing.readingStatusUpdatedAt ?? 0;
          const remoteStatusTs = serverStatusUpdatedAt ?? 0;
          if (
            (!existing.readingStatus && localStatusTs === 0) ||
            (remoteStatusTs > 0 && remoteStatusTs > localStatusTs)
          ) {
            nextReadingStatus = serverReadingStatus;
            nextReadingStatusUpdatedAt = serverStatusUpdatedAt ?? now;
          }
        }

        const nextProgress =
          existing.progress ?? mapBookOrbitAudioProgress(card.readingProgress, nextDuration);

        const readingStateChanged =
          existing.readingStatus !== nextReadingStatus ||
          (existing.progress ?? undefined) !== (nextProgress ?? undefined) ||
          (existing.deletedAt ?? null) !== null;

        const metadataChanged =
          (normalizedServerUrl !== '' &&
            normalizeBookOrbitServerUrl(existing.metadata?.bookOrbitServerUrl) !==
              normalizedServerUrl) ||
          (coverVersion ?? undefined) !== (existing.metadata?.bookOrbitCoverVersion ?? undefined) ||
          Boolean(existing.metadata?.bookOrbitSyncRemoved) ||
          (!keepMetadata &&
            (existing.metadata?.title !== nextTitle ||
              existing.metadata?.author !== nextAuthor ||
              (nextPrimaryLanguage !== undefined &&
                existing.metadata?.language !== nextPrimaryLanguage) ||
              (subtitle !== undefined && existing.metadata?.subtitle !== subtitle) ||
              (publisher !== undefined && existing.metadata?.publisher !== publisher) ||
              (identifier !== undefined && existing.metadata?.identifier !== identifier) ||
              (series !== undefined && existing.metadata?.series !== series) ||
              (seriesIndex !== undefined && existing.metadata?.seriesIndex !== seriesIndex) ||
              (subjects.length > 0 &&
                JSON.stringify(existing.metadata?.subject ?? []) !== JSON.stringify(subjects))));

        const rowChanged =
          readingStateChanged ||
          metadataChanged ||
          existing.title !== nextTitle ||
          existing.author !== nextAuthor ||
          existing.primaryLanguage !== nextPrimaryLanguage ||
          existing.duration !== nextDuration ||
          JSON.stringify(existing.tags ?? []) !== JSON.stringify(nextTags ?? []);

        if (needsCover) {
          coverTargets.set(existing.hash, card.id);
        }

        if (!rowChanged) {
          if (needsCover) {
            coverUpdatedExisting.push({ ...existing });
          }
          continue;
        }

        upserts.push({
          ...existing,
          title: nextTitle,
          author: nextAuthor,
          primaryLanguage: nextPrimaryLanguage,
          tags: nextTags,
          duration: nextDuration,
          readingStatus: nextReadingStatus,
          readingStatusUpdatedAt: nextReadingStatusUpdatedAt,
          progress: nextProgress,
          deletedAt: null,
          updatedAt: readingStateChanged ? now : existing.updatedAt,
          metadata: applyBookOrbitMetadata(existing.metadata, {
            title: nextTitle,
            author: nextAuthor,
            language: nextPrimaryLanguage,
            subtitle,
            publisher,
            identifier,
            series,
            seriesIndex,
            subjects,
            bookOrbitSource: nextAudioSource,
            bookOrbitServerUrl: normalizedServerUrl || undefined,
            bookOrbitHasAudio: false,
            bookOrbitCoverVersion: coverVersion,
            keepUserMetadata: keepMetadata,
            preserveExistingSource: isManagedBySync,
          }),
        });
      } else {
        const retiringEbook = existingByBookId.get(card.id);
        if (
          retiringEbook &&
          retiringEbook.deletedAt != null &&
          !retiringEbook.metadata?.bookOrbitSyncRemoved
        ) {
          seenHashes.add(retiringEbook.hash);
          continue;
        }
        const stub: Book = {
          hash,
          format: 'BOOKORBIT',
          filePath,
          title,
          sourceTitle: title,
          author,
          primaryLanguage,
          duration: audioDuration,
          tags: tags.length > 0 ? tags : undefined,
          readingStatus: serverReadingStatus,
          readingStatusUpdatedAt:
            serverReadingStatus !== undefined ? (serverStatusUpdatedAt ?? now) : undefined,
          progress: mapBookOrbitAudioProgress(card.readingProgress, audioDuration),
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
          metadata: applyBookOrbitMetadata(undefined, {
            title,
            author,
            language: primaryLanguage,
            subtitle,
            publisher,
            identifier,
            series,
            seriesIndex,
            subjects,
            bookOrbitSource: filePath,
            bookOrbitServerUrl: normalizedServerUrl || undefined,
            bookOrbitHasAudio: false,
            bookOrbitCoverVersion: coverVersion,
            keepUserMetadata: false,
          }),
        };
        seenHashes.add(hash);
        upserts.push(stub);
        coverTargets.set(hash, card.id);
      }
    }
  }

  // Handle previously synced BookOrbit books no longer present in selected libraries.
  const detachedBooks: Book[] = [];
  const tombstoneHashes: string[] = [];

  for (const book of existingLibrary) {
    if (book.deletedAt) continue;
    if (seenHashes.has(book.hash)) continue;

    const src = book.metadata?.bookOrbitSource;
    const isSyncedEbook = parseBookOrbitEbookSource(src) !== null;
    const isSyncedAudio =
      book.format === 'BOOKORBIT' &&
      parseBookOrbitAudioFilePath(book.filePath) !== null &&
      parseBookOrbitAudioFilePath(src) !== null;

    if (!isSyncedEbook && !isSyncedAudio) continue;

    if (isSyncedEbook && book.downloadedAt) {
      // Downloaded ebook: keep locally, detach remote provenance so it becomes a regular local book.
      const nextMetadata: BookMetadata = { ...(book.metadata as BookMetadata) };
      delete nextMetadata.bookOrbitSource;
      delete nextMetadata.bookOrbitServerUrl;
      delete nextMetadata.bookOrbitHasAudio;
      delete nextMetadata.bookOrbitAutoPairPending;
      delete nextMetadata.bookOrbitCoverVersion;
      delete nextMetadata.bookOrbitSyncRemoved;
      detachedBooks.push({
        ...book,
        metadata: nextMetadata,
      });
    } else {
      tombstoneHashes.push(book.hash);
    }
  }

  return {
    upserts,
    coverUpdatedExisting,
    detachedBooks,
    tombstoneHashes,
    coverTargets,
  };
};

interface DownloadedCoverFields {
  coverHash: string;
  coverImageUrl: string;
  coverDownloadedAt: number;
}

const isAllowedCoverContentType = (res: Response): boolean => {
  const ct = (res.headers.get('content-type') ?? '').toLowerCase().split(';')[0]!.trim();
  return !ct || ALLOWED_COVER_MIME_PREFIXES.includes(ct);
};

const isAllowedCoverResponse = (res: Response, bytes: Uint8Array): boolean => {
  if (!isAllowedCoverContentType(res)) return false;

  // Always verify raster magic bytes (PNG, JPEG, GIF, WebP, AVIF) regardless of Content-Type.
  if (bytes.byteLength < 12) return false;
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isGif = bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46;
  const isWebp =
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50;
  const isAvif =
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70 &&
    bytes[8] === 0x61 &&
    bytes[9] === 0x76 &&
    bytes[10] === 0x69 &&
    (bytes[11] === 0x66 || bytes[11] === 0x73);
  return isPng || isJpeg || isGif || isWebp || isAvif;
};

const isRejectedEbookContentType = (res: Response): boolean => {
  const ct = (res.headers.get('content-type') ?? '').toLowerCase().split(';')[0]!.trim();
  if (!ct) return false;
  return REJECTED_EBOOK_MIME_PREFIXES.includes(ct);
};

const isLikelyHtmlOrJsonErrorPayload = (bytes: ArrayBuffer): boolean => {
  const view = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 256));
  let i = 0;
  if (view.byteLength >= 3 && view[0] === 0xef && view[1] === 0xbb && view[2] === 0xbf) {
    i = 3;
  }
  while (
    i < view.byteLength &&
    (view[i] === 0x20 || view[i] === 0x09 || view[i] === 0x0a || view[i] === 0x0d)
  ) {
    i += 1;
  }
  if (i >= view.byteLength) return false;
  const head = new TextDecoder('utf-8', { fatal: false })
    .decode(view.subarray(i, Math.min(view.byteLength, i + 32)))
    .toLowerCase();
  return (
    head.startsWith('<!doctype') ||
    head.startsWith('<html') ||
    head.startsWith('<head') ||
    head.startsWith('<body') ||
    head.startsWith('<!--') ||
    head.startsWith('<svg') ||
    head.startsWith('<error') ||
    head.startsWith('{')
  );
};

const validateDownloadedEbookContainer = async (
  bytes: ArrayBuffer,
  format: BookFormat,
): Promise<boolean> => {
  const full = new Uint8Array(bytes);
  if (format === 'EPUB' || format === 'CBZ') {
    const hasZipMagic =
      full.byteLength >= 4 &&
      full[0] === 0x50 &&
      full[1] === 0x4b &&
      ((full[2] === 0x03 && full[3] === 0x04) || (full[2] === 0x05 && full[3] === 0x06));
    if (!hasZipMagic) return false;
    let closeZip: (() => Promise<void>) | null = null;
    try {
      const { TextWriter, Uint8ArrayReader, ZipReader } = await import('@zip.js/zip.js');
      const zipReader = new ZipReader(new Uint8ArrayReader(full));
      closeZip = () => zipReader.close();
      const entries = await zipReader.getEntries();
      if (entries.length === 0) return false;
      if (format === 'EPUB') {
        const containerEntry = entries.find((entry) => entry.filename === 'META-INF/container.xml');
        if (!containerEntry || containerEntry.directory || !containerEntry.getData) return false;
        const containerXml = await containerEntry.getData(new TextWriter());
        return /<rootfile\b[^>]*\bfull-path\s*=\s*["'][^"']+["']/i.test(containerXml);
      }
      return true;
    } catch {
      return false;
    } finally {
      await closeZip?.().catch(() => {});
    }
  }
  if (format === 'PDF') {
    const hasHeader =
      full.byteLength >= 5 &&
      full[0] === 0x25 &&
      full[1] === 0x50 &&
      full[2] === 0x44 &&
      full[3] === 0x46 &&
      full[4] === 0x2d;
    if (!hasHeader) return false;
    const tailStart = Math.max(0, full.byteLength - 2048);
    const tail = new TextDecoder('latin1').decode(full.subarray(tailStart));
    return tail.includes('%%EOF');
  }
  if (format === 'MOBI' || format === 'AZW' || format === 'AZW3') {
    if (full.byteLength < 68) return false;
    const ident = new TextDecoder('latin1').decode(full.subarray(60, 68));
    return ident === 'BOOKMOBI' || ident === 'TEXtREAd';
  }
  if (format === 'FB2') {
    const head = new TextDecoder('utf-8', { fatal: false }).decode(
      full.subarray(0, Math.min(full.byteLength, 4096)),
    );
    const tail = new TextDecoder('utf-8', { fatal: false }).decode(
      full.subarray(Math.max(0, full.byteLength - 4096)),
    );
    return head.includes('<FictionBook') && tail.includes('</FictionBook>');
  }
  return true;
};

const readResponseBytesWithLimit = async (
  res: Response,
  maxBytes: number,
  onProgress?: (progress: ProgressPayload) => void,
  signal?: AbortSignal,
): Promise<ArrayBuffer | null> => {
  if (signal?.aborted) {
    await res.body?.cancel?.().catch(() => {});
    return null;
  }
  const contentLengthHeader = res.headers.get('content-length');
  const declaredTotal = contentLengthHeader ? Number(contentLengthHeader) : 0;
  const total = Number.isFinite(declaredTotal) && declaredTotal > 0 ? declaredTotal : 0;
  const contentEncoding = (res.headers.get('content-encoding') ?? '').trim().toLowerCase();
  const hasNonIdentityEncoding = Boolean(contentEncoding && contentEncoding !== 'identity');
  if (Number.isFinite(declaredTotal) && declaredTotal > maxBytes) {
    await res.body?.cancel?.().catch(() => {});
    return null;
  }

  const reader = res.body?.getReader?.();
  if (!reader) {
    const buf = await res.arrayBuffer();
    if (buf.byteLength === 0 || buf.byteLength > maxBytes) return null;
    if (total > 0 && !hasNonIdentityEncoding && buf.byteLength < total) return null;
    onProgress?.({ progress: buf.byteLength, total: buf.byteLength, transferSpeed: 0 });
    return buf;
  }

  const chunks: Uint8Array[] = [];
  let loaded = 0;
  const startedAt = Date.now();

  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        return null;
      }
      const { done, value } = await reader.read();
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        return null;
      }
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      loaded += value.byteLength;
      if (loaded > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
      if (onProgress) {
        const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
        onProgress({
          progress: loaded,
          total: total > 0 ? Math.max(total, loaded) : 0,
          transferSpeed: Math.round(loaded / elapsedSec),
        });
      }
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    reader.releaseLock?.();
  }

  if (signal?.aborted || loaded === 0) return null;
  if (total > 0 && !hasNonIdentityEncoding && loaded < total) return null;
  const combined = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined.buffer;
};

/**
 * Downloads a BookOrbit book cover and saves it to the local Books directory,
 * returning the updated cover fields without mutating the `book` object in place.
 */
const fetchBookOrbitCoverBytes = async (
  client: BookOrbitClient,
  bookId: number,
  signal?: AbortSignal,
): Promise<ArrayBuffer | null> => {
  try {
    const res = await client.fetchCover(bookId, signal);
    if (!res.ok || !isAllowedCoverContentType(res)) {
      await res.body?.cancel?.().catch(() => {});
      return null;
    }
    const bytes = await readResponseBytesWithLimit(res, MAX_COVER_BYTES, undefined, signal);
    if (!bytes || bytes.byteLength === 0) return null;
    if (!isAllowedCoverResponse(res, new Uint8Array(bytes))) return null;
    return bytes;
  } catch (err) {
    console.warn(`[BookOrbit] Cover download failed for book ${bookId}:`, err);
    return null;
  }
};

const installBookOrbitCover = async (
  appService: AppService,
  book: Book,
  bytes: ArrayBuffer,
  signal?: AbortSignal,
  deleteOnError = true,
): Promise<DownloadedCoverFields | null> => {
  if (signal?.aborted) return null;
  let wroteCover = false;
  const coverFilename = getCoverFilename(book);
  try {
    const coverHash = computePartialMD5FromBuffer(bytes);
    await appService.writeFile(coverFilename, 'Books', bytes);
    wroteCover = true;
    const coverImageUrl = await appService.generateCoverImageUrl(book);
    return {
      coverHash,
      coverImageUrl,
      coverDownloadedAt: Date.now(),
    };
  } catch (err) {
    if (wroteCover && deleteOnError) {
      await appService.deleteFile(coverFilename, 'Books').catch(() => {});
    }
    console.warn(`[BookOrbit] Cover install failed for book ${book.hash}:`, err);
    return null;
  }
};

export const downloadBookOrbitCover = async (
  client: BookOrbitClient,
  appService: AppService,
  book: Book,
  bookId: number,
  signal?: AbortSignal,
): Promise<DownloadedCoverFields | null> => {
  const bytes = await fetchBookOrbitCoverBytes(client, bookId, signal);
  if (!bytes) return null;
  return installBookOrbitCover(appService, book, bytes, signal, true);
};

// Module-level concurrency & cancellation controls so concurrent callers
// (background interval, pull-to-refresh, Settings "Sync Now") coalesce into one
// flight and an explicit disconnect / toggle-off aborts in-flight commits.
let inFlightSync: Promise<number> | null = null;
let inFlightSyncFingerprint: string | null = null;

const getBookOrbitSyncConfigFingerprint = (): string => {
  const bo = useSettingsStore.getState().settings.bookorbit;
  return JSON.stringify([
    bo?.serverUrl ?? '',
    bo?.username ?? '',
    bo?.apiKey ? md5(bo.apiKey) : '',
    bo?.password ? md5(bo.password) : '',
    bo?.libraryIds ?? null,
  ]);
};
let syncEpoch = 0;
let activeSyncAbortController: AbortController | null = null;
let libraryWriteQueue: Promise<void> = Promise.resolve();
const activeCoverClaims = new Map<string, number>();

/**
 * Persists or clears `bookOrbitAutoPairPending` on a downloaded EPUB so transient
 * auto-pair failures survive app restarts while successful pairings (and any
 * subsequent explicit user unpairs) are never re-paired.
 */
const applyAutoPairPendingToBook = (book: Book, pending: boolean): Book => {
  const nextMetadata: BookMetadata = {
    ...(book.metadata ?? {
      title: book.title,
      author: book.author,
      language: '',
    }),
  };
  if (pending) {
    nextMetadata.bookOrbitAutoPairPending = true;
  } else {
    delete nextMetadata.bookOrbitAutoPairPending;
  }
  return {
    ...book,
    metadata: nextMetadata,
  };
};

const isBookOrbitAutoPairStillValid = (
  bookHash: string,
  expectedSource: string | undefined,
  expectedServerUrl: string,
): boolean => {
  const bo = useSettingsStore.getState().settings.bookorbit;
  if (!bo?.enabled || !bo.serverUrl?.trim()) return false;
  if (expectedServerUrl && normalizeBookOrbitServerUrl(bo.serverUrl) !== expectedServerUrl) {
    return false;
  }
  const liveBook = useLibraryStore.getState().library.find((b) => b.hash === bookHash);
  if (!liveBook || liveBook.deletedAt != null) return false;
  if (liveBook.format !== 'EPUB' || liveBook.downloadedAt == null) return false;
  if (!liveBook.metadata?.bookOrbitHasAudio) return false;
  if (expectedSource && liveBook.metadata?.bookOrbitSource !== expectedSource) return false;
  return true;
};

interface AutoPairPendingUpdate {
  pending: boolean;
  expectedSource?: string;
  shouldCommit?: (liveBook: Book) => boolean;
}

const commitAutoPairPendingUpdates = async (
  appService: AppService,
  updates: Map<string, AutoPairPendingUpdate>,
): Promise<void> => {
  if (updates.size === 0) return;
  await enqueueLibraryWrite(async () => {
    const latestLibrary = useLibraryStore.getState().library;
    const toSave: Book[] = [];
    const expectedByHash = new Map<string, AutoPairPendingUpdate>();
    for (const liveBook of latestLibrary) {
      const update = updates.get(liveBook.hash);
      if (!update || liveBook.deletedAt) continue;
      if (update.shouldCommit && !update.shouldCommit(liveBook)) continue;
      if (
        update.expectedSource !== undefined &&
        liveBook.metadata?.bookOrbitSource !== update.expectedSource
      ) {
        continue;
      }
      if (Boolean(liveBook.metadata?.bookOrbitAutoPairPending) === update.pending) continue;
      toSave.push(applyAutoPairPendingToBook(liveBook, update.pending));
      expectedByHash.set(liveBook.hash, {
        pending: update.pending,
        expectedSource: update.expectedSource ?? liveBook.metadata?.bookOrbitSource,
        shouldCommit: update.shouldCommit,
      });
    }
    if (toSave.length === 0) return;
    try {
      await appService.saveLibraryBooks(toSave, { throwOnFailure: true });
    } catch (err) {
      console.warn('[BookOrbit] Failed to persist auto-pair pending state:', err);
      return;
    }
    // Re-read the live store after persistence and patch only the pending flag onto
    // each matching current row so concurrent reader progress/status updates are preserved.
    const postSaveLibrary = useLibraryStore.getState().library;
    const patchedBooks = new Map<string, Book>();
    for (const currentBook of postSaveLibrary) {
      const expected = expectedByHash.get(currentBook.hash);
      if (!expected || currentBook.deletedAt) continue;
      if (currentBook.metadata?.bookOrbitSource !== expected.expectedSource) continue;
      if (Boolean(currentBook.metadata?.bookOrbitAutoPairPending) === expected.pending) continue;
      patchedBooks.set(currentBook.hash, applyAutoPairPendingToBook(currentBook, expected.pending));
    }
    if (patchedBooks.size > 0) {
      publishBookOrbitLibraryPatch(postSaveLibrary, patchedBooks);
    }
  });
};

const updateBookOrbitAutoPairPending = async (
  appService: AppService,
  bookHash: string,
  pending: boolean,
  options?: { expectedSource?: string; shouldCommit?: () => boolean },
): Promise<void> => {
  await commitAutoPairPendingUpdates(appService, new Map([[bookHash, { pending, ...options }]]));
};

const claimCoverPath = (coverPath: string): void => {
  activeCoverClaims.set(coverPath, (activeCoverClaims.get(coverPath) ?? 0) + 1);
};

const releaseCoverPath = (coverPath: string): void => {
  const next = (activeCoverClaims.get(coverPath) ?? 0) - 1;
  if (next <= 0) {
    activeCoverClaims.delete(coverPath);
  } else {
    activeCoverClaims.set(coverPath, next);
  }
};

const enqueueLibraryWrite = <T>(fn: () => Promise<T>): Promise<T> => {
  const next = libraryWriteQueue.then(fn, fn);
  libraryWriteQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
};

export const cancelBookOrbitLibrarySync = (): void => {
  syncEpoch += 1;
  inFlightSync = null;
  activeSyncAbortController?.abort();
  activeSyncAbortController = null;
};

const isBookOrbitSyncStillActive = (): boolean => {
  const { bookorbit } = useSettingsStore.getState().settings;
  return Boolean(
    bookorbit?.enabled &&
      bookorbit?.syncLibrary &&
      bookorbit?.serverUrl &&
      ((bookorbit.username && bookorbit.password) || bookorbit.apiKey),
  );
};

/**
 * Syncs configured BookOrbit libraries directly into Readest's bookshelf.
 * Returns the number of synced BookOrbit items across selected libraries.
 */
export const syncBookOrbitLibrary = (appService: AppService): Promise<number> => {
  const fingerprint = getBookOrbitSyncConfigFingerprint();
  if (inFlightSync && inFlightSyncFingerprint === fingerprint) return inFlightSync;
  if (inFlightSync) {
    cancelBookOrbitLibrarySync();
  }
  const run = runBookOrbitLibrarySync(appService, fingerprint).finally(() => {
    if (inFlightSync === run) {
      inFlightSync = null;
      inFlightSyncFingerprint = null;
    }
  });
  inFlightSync = run;
  inFlightSyncFingerprint = fingerprint;
  return run;
};

const runBookOrbitLibrarySync = async (
  appService: AppService,
  initialFingerprint: string,
): Promise<number> => {
  if (!useLibraryStore.getState().libraryLoaded) return 0;
  const { settings } = useSettingsStore.getState();
  const bookorbit = settings.bookorbit;
  if (!bookorbit?.enabled || !bookorbit?.syncLibrary) return 0;

  const client = createBookOrbitClient();
  if (!client) return 0;

  const epoch = syncEpoch;
  const abortController = new AbortController();
  activeSyncAbortController = abortController;
  const isAborted = () =>
    abortController.signal.aborted ||
    epoch !== syncEpoch ||
    !isBookOrbitSyncStillActive() ||
    getBookOrbitSyncConfigFingerprint() !== initialFingerprint;

  try {
    const libraries = await client.getLibraries(abortController.signal);
    if (isAborted()) return 0;

    const selectedIds = bookorbit.libraryIds;
    // `undefined` means "all libraries"; an explicit array (including `[]`) selects only those IDs.
    const selectedLibraries = Array.isArray(selectedIds)
      ? libraries.filter((lib) => selectedIds.includes(lib.id))
      : libraries;

    const allCardsById = new Map<number, BookOrbitBookCard>();
    for (const lib of selectedLibraries) {
      if (isAborted()) return 0;
      const cards = await client.getLibraryBooks(lib.id, 100, abortController.signal);
      for (const card of cards) {
        if (!allCardsById.has(card.id)) {
          allCardsById.set(card.id, card);
        }
      }
    }

    if (isAborted()) return 0;

    const now = Date.now();
    const initialLibrary = useLibraryStore.getState().library;
    const initialReconciled = reconcileBookOrbitBooks({
      cards: Array.from(allCardsById.values()),
      existingLibrary: initialLibrary,
      serverUrl: client.serverUrl,
      now,
    });

    // Download missing covers before committing, checking cancellation each step.
    // Existing-cover refreshes are deferred and flushed in bounded batches after the main commit.
    const downloadedCovers = new Map<string, DownloadedCoverFields>();
    const pendingRefreshCovers = new Map<string, number>();
    const newCoverPaths = new Map<string, string>();
    let coverClaimsReleased = false;
    const releaseNewCoverClaims = () => {
      if (coverClaimsReleased) return;
      coverClaimsReleased = true;
      for (const coverPath of newCoverPaths.values()) {
        releaseCoverPath(coverPath);
      }
    };
    const cleanupOrphanedCovers = async (committedHashes?: Set<string>) => {
      releaseNewCoverClaims();
      if (newCoverPaths.size === 0) return;
      const liveWithCover = new Set(
        useLibraryStore
          .getState()
          .library.filter((b) => b.coverDownloadedAt != null)
          .map((b) => b.hash),
      );
      for (const [hash, coverPath] of newCoverPaths.entries()) {
        if (
          !committedHashes?.has(hash) &&
          !liveWithCover.has(hash) &&
          (activeCoverClaims.get(coverPath) ?? 0) === 0
        ) {
          await appService.deleteFile(coverPath, 'Books').catch(() => {});
        }
      }
    };
    let commitResult: {
      reconciled: ReturnType<typeof reconcileBookOrbitBooks>;
      commitNow: number;
    } | null = null;
    try {
      const coverCandidates = [
        ...initialReconciled.upserts,
        ...initialReconciled.coverUpdatedExisting,
      ];
      for (const book of coverCandidates) {
        if (isAborted()) {
          await enqueueLibraryWrite(() => cleanupOrphanedCovers());
          return 0;
        }
        const bookId = initialReconciled.coverTargets.get(book.hash);
        if (bookId !== undefined) {
          const hadCover = book.coverDownloadedAt != null;
          if (hadCover) {
            pendingRefreshCovers.set(book.hash, bookId);
          } else {
            const coverPath = getCoverFilename(book);
            claimCoverPath(coverPath);
            let coverFields: DownloadedCoverFields | null = null;
            try {
              coverFields = await downloadBookOrbitCover(
                client,
                appService,
                book,
                bookId,
                abortController.signal,
              );
            } finally {
              if (!coverFields) {
                releaseCoverPath(coverPath);
              }
            }
            if (coverFields) {
              downloadedCovers.set(book.hash, coverFields);
              newCoverPaths.set(book.hash, coverPath);
            }
          }
        }
      }

      // Serialize store/disk commit with removeBookOrbitLibraryBooks and re-check
      // cancellation & active state inside the critical section.
      commitResult = await enqueueLibraryWrite(async () => {
        if (isAborted()) {
          await cleanupOrphanedCovers();
          return null;
        }

        // Re-reconcile against the LATEST library so any concurrent mutations made during
        // cover downloads (page turns, downloads, edits, deletes) are never clobbered.
        const currentLibrary = useLibraryStore.getState().library;
        const commitNow = Date.now();
        const reconciled = reconcileBookOrbitBooks({
          cards: Array.from(allCardsById.values()),
          existingLibrary: currentLibrary,
          serverUrl: client.serverUrl,
          now: commitNow,
        });

        const merged = new Map<string, Book>();
        for (const book of currentLibrary) {
          merged.set(book.hash, book);
        }

        const changedBooks = new Map<string, Book>();

        for (const book of reconciled.upserts) {
          const coverFields = downloadedCovers.get(book.hash);
          const prevBook = merged.get(book.hash);
          let committedBook = coverFields ? { ...book, ...coverFields } : book;
          // Do not advance bookOrbitCoverVersion if the cover download failed or is deferred
          // to a refresh batch, so a failure/abort leaves the cover eligible for retry.
          if (
            reconciled.coverTargets.has(book.hash) &&
            !coverFields &&
            committedBook.metadata?.bookOrbitCoverVersion !==
              prevBook?.metadata?.bookOrbitCoverVersion
          ) {
            const nextMeta: BookMetadata = {
              ...(committedBook.metadata ?? {
                title: committedBook.title,
                author: committedBook.author,
                language: '',
              }),
            };
            if (prevBook?.metadata?.bookOrbitCoverVersion !== undefined) {
              nextMeta.bookOrbitCoverVersion = prevBook.metadata.bookOrbitCoverVersion;
            } else {
              delete nextMeta.bookOrbitCoverVersion;
            }
            committedBook = { ...committedBook, metadata: nextMeta };
          }
          if (
            committedBook.downloadedAt != null &&
            committedBook.format === 'EPUB' &&
            !committedBook.deletedAt
          ) {
            if (
              !prevBook?.metadata?.bookOrbitHasAudio &&
              committedBook.metadata?.bookOrbitHasAudio
            ) {
              committedBook = {
                ...committedBook,
                metadata: {
                  ...(committedBook.metadata ?? {
                    title: committedBook.title,
                    author: committedBook.author,
                    language: '',
                  }),
                  bookOrbitAutoPairPending: true,
                },
              };
            } else if (
              !committedBook.metadata?.bookOrbitHasAudio &&
              committedBook.metadata?.bookOrbitAutoPairPending
            ) {
              const nextMeta: BookMetadata = { ...(committedBook.metadata as BookMetadata) };
              delete nextMeta.bookOrbitAutoPairPending;
              committedBook = { ...committedBook, metadata: nextMeta };
            }
          }
          merged.set(book.hash, committedBook);
          changedBooks.set(book.hash, committedBook);
        }

        for (const book of reconciled.coverUpdatedExisting) {
          const coverFields = downloadedCovers.get(book.hash);
          if (coverFields) {
            const updatedBook = { ...book, ...coverFields };
            merged.set(book.hash, updatedBook);
            changedBooks.set(book.hash, updatedBook);
          }
        }

        for (const book of reconciled.detachedBooks) {
          merged.set(book.hash, book);
          changedBooks.set(book.hash, book);
        }

        for (const hash of reconciled.tombstoneHashes) {
          const existing = merged.get(hash);
          if (existing && !existing.deletedAt) {
            const nextMetadata: BookMetadata = {
              ...(existing.metadata ?? {
                title: existing.title,
                author: existing.author,
                language: '',
              }),
              bookOrbitSyncRemoved: true,
            };
            const tombstoned: Book = {
              ...existing,
              deletedAt: commitNow,
              updatedAt: commitNow,
              metadata: nextMetadata,
            };
            merged.set(hash, tombstoned);
            changedBooks.set(hash, tombstoned);
          }
        }

        const committedCoverHashes = new Set<string>();
        for (const [hash] of newCoverPaths.entries()) {
          if (merged.get(hash)?.coverDownloadedAt != null) {
            committedCoverHashes.add(hash);
          }
        }
        if (changedBooks.size > 0) {
          try {
            await appService.saveLibraryBooks(Array.from(changedBooks.values()), {
              throwOnFailure: true,
            });
          } catch (saveErr) {
            await cleanupOrphanedCovers();
            throw saveErr;
          }
          publishBookOrbitLibraryPatch(currentLibrary, changedBooks);
        }

        await cleanupOrphanedCovers(committedCoverHashes);

        return { reconciled, commitNow };
      });
    } finally {
      releaseNewCoverClaims();
    }

    if (!commitResult) return 0;
    const { reconciled, commitNow } = commitResult;
    const normalizedClientServerUrl = normalizeBookOrbitServerUrl(client.serverUrl);

    // Flush existing-cover refreshes in bounded batches so memory stays capped and
    // each batch re-checks abort state before installing or saving.
    if (pendingRefreshCovers.size > 0 && !isAborted()) {
      const targetCoverVersionByHash = new Map<string, string | undefined>();
      for (const b of reconciled.upserts) {
        if (reconciled.coverTargets.has(b.hash)) {
          targetCoverVersionByHash.set(b.hash, b.metadata?.bookOrbitCoverVersion);
        }
      }
      for (const b of reconciled.coverUpdatedExisting) {
        if (reconciled.coverTargets.has(b.hash)) {
          targetCoverVersionByHash.set(b.hash, b.metadata?.bookOrbitCoverVersion);
        }
      }

      const refreshEntries = Array.from(pendingRefreshCovers.entries()).filter(([hash]) =>
        reconciled.coverTargets.has(hash),
      );
      let idx = 0;
      while (idx < refreshEntries.length && !isAborted()) {
        const batch: Array<{ hash: string; bytes: ArrayBuffer }> = [];
        let batchBytes = 0;
        while (
          idx < refreshEntries.length &&
          batch.length < MAX_STAGED_REFRESH_COVERS &&
          !isAborted()
        ) {
          const [hash, bookId] = refreshEntries[idx]!;
          idx += 1;
          const bytes = await fetchBookOrbitCoverBytes(client, bookId, abortController.signal);
          if (!bytes) continue;
          batch.push({ hash, bytes });
          batchBytes += bytes.byteLength;
          if (batchBytes >= MAX_STAGED_REFRESH_BYTES) break;
        }
        if (batch.length === 0 || isAborted()) break;

        await enqueueLibraryWrite(async () => {
          if (isAborted()) return;
          const liveSnapshot = useLibraryStore.getState().library;
          const liveByHash = new Map(liveSnapshot.map((b) => [b.hash, b]));
          const batchChanged = new Map<string, Book>();
          const overwrittenBackups: Array<{ coverPath: string; prevBytes: ArrayBuffer }> = [];
          const restoreOverwrittenCovers = async () => {
            for (const { coverPath, prevBytes } of overwrittenBackups) {
              await appService.writeFile(coverPath, 'Books', prevBytes).catch(() => {});
            }
          };
          for (const { hash, bytes } of batch) {
            if (isAborted()) {
              await restoreOverwrittenCovers();
              return;
            }
            const liveBook = liveByHash.get(hash);
            if (!liveBook || liveBook.deletedAt != null || liveBook.coverUpdatedAt != null) {
              continue;
            }
            const coverPath = getCoverFilename(liveBook);
            const prevBytes =
              typeof appService.readFile === 'function'
                ? await appService
                    .readFile(coverPath, 'Books', 'binary')
                    .then((data) => (data instanceof ArrayBuffer ? data : null))
                    .catch(() => null)
                : null;
            if (isAborted()) {
              await restoreOverwrittenCovers();
              return;
            }
            const fields = await installBookOrbitCover(
              appService,
              liveBook,
              bytes,
              abortController.signal,
              false,
            );
            if (!fields) {
              if (prevBytes) {
                await appService.writeFile(coverPath, 'Books', prevBytes).catch(() => {});
              }
              if (isAborted()) {
                await restoreOverwrittenCovers();
                return;
              }
              continue;
            }
            if (prevBytes) {
              overwrittenBackups.push({ coverPath, prevBytes });
            }
            if (isAborted()) {
              await restoreOverwrittenCovers();
              return;
            }
            const targetCoverVersion = targetCoverVersionByHash.get(hash);
            const nextMeta: BookMetadata | undefined =
              targetCoverVersion !== undefined
                ? {
                    ...(liveBook.metadata ?? {
                      title: liveBook.title,
                      author: liveBook.author,
                      language: '',
                    }),
                    bookOrbitCoverVersion: targetCoverVersion,
                  }
                : liveBook.metadata;
            batchChanged.set(hash, {
              ...liveBook,
              ...fields,
              metadata: nextMeta,
            });
          }
          if (isAborted()) {
            await restoreOverwrittenCovers();
            return;
          }
          if (batchChanged.size > 0) {
            try {
              await appService.saveLibraryBooks(Array.from(batchChanged.values()), {
                throwOnFailure: true,
              });
            } catch (saveErr) {
              await restoreOverwrittenCovers();
              throw saveErr;
            }
            publishBookOrbitLibraryPatch(liveSnapshot, batchChanged);
          }
        });
      }
    }

    // Best-effort auto-pair for already-downloaded EPUBs that newly gained
    // companion audio or are retrying after an earlier transient failure.
    // Books with an existing audiobook in config—or books that were previously
    // paired and later explicitly unpaired—are not auto-paired again.
    const latestSettingsForPair = useSettingsStore.getState().settings;
    const liveLibraryForPair = useLibraryStore.getState().library;
    const clearedPendingUpdates = new Map<string, AutoPairPendingUpdate>();
    const markPendingCleared = (book: Book, requireIneligible = false) => {
      clearedPendingUpdates.set(book.hash, {
        pending: false,
        expectedSource: book.metadata?.bookOrbitSource,
        shouldCommit: (liveBook) => {
          if (isAborted()) return false;
          if (
            requireIneligible &&
            liveBook.format === 'EPUB' &&
            liveBook.downloadedAt &&
            liveBook.metadata?.bookOrbitHasAudio
          ) {
            return false;
          }
          return true;
        },
      });
    };
    for (const book of liveLibraryForPair) {
      if (isAborted()) break;
      if (!book.metadata?.bookOrbitAutoPairPending) continue;
      if (book.deletedAt) continue;
      if (book.format !== 'EPUB' || !book.downloadedAt || !book.metadata.bookOrbitHasAudio) {
        markPendingCleared(book, true);
        continue;
      }
      const bookServerUrl = normalizeBookOrbitServerUrl(book.metadata.bookOrbitServerUrl);
      if (
        bookServerUrl &&
        normalizedClientServerUrl &&
        bookServerUrl !== normalizedClientServerUrl
      ) {
        continue;
      }
      const parsedSrc = parseBookOrbitEbookSource(book.metadata.bookOrbitSource);
      if (!parsedSrc || !allCardsById.has(parsedSrc.bookId)) {
        markPendingCleared(book);
        continue;
      }
      const existingConfig = await appService
        .loadBookConfig(book, latestSettingsForPair)
        .catch(() => null);
      if (isAborted()) break;
      if (existingConfig?.audiobook) {
        markPendingCleared(book);
        continue;
      }
      const expectedSource = book.metadata.bookOrbitSource;
      const paired = await autoPairBookOrbitAudiobook({
        book,
        bookId: parsedSrc.bookId,
        loadManifest: (id) => client.getManifest(id),
        loadTocChapterIds: (b) => loadEbookChapterIds(appService, b),
        appService,
        settings: latestSettingsForPair,
        shouldCommit: () =>
          !isAborted() &&
          isBookOrbitAutoPairStillValid(book.hash, expectedSource, normalizedClientServerUrl),
      }).catch(() => false);
      if (isAborted()) break;
      if (paired) {
        markPendingCleared(book);
      }
    }
    if (!isAborted() && clearedPendingUpdates.size > 0) {
      await commitAutoPairPendingUpdates(appService, clearedPendingUpdates);
    }

    // Update lastLibrarySyncAt only if BookOrbit sync is still active, retrying
    // if concurrent settings edits landed while saveSettings was pending.
    for (let attempt = 0; attempt < 5 && !isAborted(); attempt++) {
      const latestSettings = useSettingsStore.getState().settings;
      const updatedSettings = {
        ...latestSettings,
        bookorbit: {
          ...latestSettings.bookorbit,
          lastLibrarySyncAt: commitNow,
        },
      };
      await appService.saveSettings(updatedSettings);
      if (isAborted()) break;
      if (useSettingsStore.getState().settings === latestSettings) {
        useSettingsStore.getState().setSettings(updatedSettings);
        break;
      }
    }

    if (isAborted()) return 0;

    recordFlow({
      connector: 'bookorbit',
      direction: 'pull',
      kind: 'books',
      count: allCardsById.size,
    });

    return allCardsById.size;
  } catch (err) {
    if (isAborted()) return 0;
    recordFlow({
      connector: 'bookorbit',
      direction: 'pull',
      kind: 'books',
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
};

/**
 * Removes remote-only BookOrbit stubs and synced `bookorbit://` audiobooks when
 * library sync is disabled or BookOrbit is disconnected. Downloaded ebooks are
 * kept locally; when `detachDownloaded` is true (e.g. Disconnect), their
 * `bookOrbitSource` provenance is stripped so they become regular local books.
 */
export const removeBookOrbitLibraryBooks = async (
  appService: AppService,
  options?: { detachDownloaded?: boolean },
): Promise<void> => {
  // Abort any in-flight sync so it cannot re-insert removed stubs when it completes.
  cancelBookOrbitLibrarySync();

  await enqueueLibraryWrite(async () => {
    const initialState = useLibraryStore.getState();
    let library: Book[];
    if (initialState.libraryLoaded) {
      library = initialState.library;
    } else {
      let diskLibrary: Book[] = [];
      let loadedFromDisk = false;
      let loadError: unknown;
      try {
        diskLibrary = await appService.loadLibraryBooks();
        loadedFromDisk = true;
      } catch (err) {
        loadError = err;
      }
      // Re-read libraryLoaded after async disk load in case the store hydrated mid-await.
      const latestState = useLibraryStore.getState();
      if (latestState.libraryLoaded) {
        library = latestState.library;
      } else if (!loadedFromDisk) {
        throw loadError;
      } else {
        library = diskLibrary;
      }
    }
    const detachDownloaded = options?.detachDownloaded ?? false;
    const now = Date.now();
    const changedBooks = new Map<string, Book>();

    for (const book of library) {
      const src = book.metadata?.bookOrbitSource;
      const isSyncedEbook = parseBookOrbitEbookSource(src) !== null;
      const isSyncedAudio =
        book.format === 'BOOKORBIT' &&
        parseBookOrbitAudioFilePath(book.filePath) !== null &&
        parseBookOrbitAudioFilePath(src) !== null;

      if (!isSyncedEbook && !isSyncedAudio) continue;

      if (book.deletedAt) {
        // On full disconnect, mark tombstones as sync-removed so reconnecting to a
        // BookOrbit server later starts with a clean slate; on toggle-off, preserve
        // user-deleted tombstones as-is.
        if (detachDownloaded && !book.metadata?.bookOrbitSyncRemoved) {
          changedBooks.set(book.hash, {
            ...book,
            metadata: {
              ...(book.metadata ?? { title: book.title, author: book.author, language: '' }),
              bookOrbitSyncRemoved: true,
            },
          });
        }
        continue;
      }

      if (isSyncedEbook && book.downloadedAt) {
        if (!detachDownloaded) continue;
        const nextMetadata: BookMetadata = { ...(book.metadata as BookMetadata) };
        delete nextMetadata.bookOrbitSource;
        delete nextMetadata.bookOrbitServerUrl;
        delete nextMetadata.bookOrbitHasAudio;
        delete nextMetadata.bookOrbitAutoPairPending;
        delete nextMetadata.bookOrbitCoverVersion;
        delete nextMetadata.bookOrbitSyncRemoved;
        changedBooks.set(book.hash, {
          ...book,
          metadata: nextMetadata,
        });
        continue;
      }

      changedBooks.set(book.hash, {
        ...book,
        deletedAt: now,
        updatedAt: now,
        metadata: {
          ...(book.metadata ?? { title: book.title, author: book.author, language: '' }),
          bookOrbitSyncRemoved: true,
        },
      });
    }

    if (changedBooks.size > 0) {
      await appService.saveLibraryBooks(Array.from(changedBooks.values()), {
        throwOnFailure: true,
      });
      if (useLibraryStore.getState().libraryLoaded) {
        publishBookOrbitLibraryPatch(library, changedBooks);
      }
    }
  });
};

export interface DownloadBookOrbitEbookResult {
  ok: boolean;
  /** The updated immutable Book object when `ok` is true. */
  book?: Book;
  /** True when the downloaded file matched an existing local book and was merged into it. */
  deduplicated?: boolean;
}

const inFlightDownloads = new Map<string, Promise<DownloadBookOrbitEbookResult>>();

/**
 * Downloads a BookOrbit-synced ebook on demand to local Books storage, computes
 * its KOReader partial MD5 into `metadata.bookOrbitFileHash` (deduplicating
 * against any already-imported local book with the same partial MD5), downloads
 * the cover if missing, and awaits best-effort audiobook auto-pairing for EPUBs.
 */
export const downloadBookOrbitEbook = (
  appService: AppService,
  book: Book,
  onProgress?: (progress: ProgressPayload) => void,
): Promise<DownloadBookOrbitEbookResult> => {
  const existingFlight = inFlightDownloads.get(book.hash);
  if (existingFlight) return existingFlight;

  const flight = runDownloadBookOrbitEbook(appService, book, onProgress).finally(() => {
    if (inFlightDownloads.get(book.hash) === flight) {
      inFlightDownloads.delete(book.hash);
    }
  });
  inFlightDownloads.set(book.hash, flight);
  return flight;
};

const runDownloadBookOrbitEbook = async (
  appService: AppService,
  book: Book,
  onProgress?: (progress: ProgressPayload) => void,
): Promise<DownloadBookOrbitEbookResult> => {
  const expectedSource = book.metadata?.bookOrbitSource;
  const parsed = parseBookOrbitEbookSource(expectedSource);
  if (!parsed || !expectedSource) return { ok: false };

  const client = createBookOrbitClient();
  if (!client) return { ok: false };

  const configuredServerUrl = normalizeBookOrbitServerUrl(client.serverUrl);
  const bookServerUrl = normalizeBookOrbitServerUrl(book.metadata?.bookOrbitServerUrl);
  if (bookServerUrl && bookServerUrl !== configuredServerUrl) {
    return { ok: false };
  }
  if (parsed.serverKey) {
    const configuredKey = makeBookOrbitServerKey(configuredServerUrl);
    if (!configuredKey || parsed.serverKey !== configuredKey) {
      return { ok: false };
    }
  }

  const res = await client.fetchBookFile(parsed.fileId);
  if (!res.ok) {
    await res.body?.cancel?.().catch(() => {});
    return { ok: false };
  }
  if (isRejectedEbookContentType(res)) {
    await res.body?.cancel?.().catch(() => {});
    return { ok: false };
  }

  const bytes = await readResponseBytesWithLimit(res, MAX_EBOOK_BYTES, onProgress);
  if (
    !bytes ||
    bytes.byteLength === 0 ||
    isLikelyHtmlOrJsonErrorPayload(bytes) ||
    !(await validateDownloadedEbookContainer(bytes, book.format))
  ) {
    return { ok: false };
  }

  // Re-verify the stub is still active and linked to the same source/format after the network download.
  const preWriteLibrary = useLibraryStore.getState().library;
  const liveStubBeforeWrite = preWriteLibrary.find((b) => b.hash === book.hash);
  if (
    liveStubBeforeWrite &&
    (liveStubBeforeWrite.deletedAt != null ||
      liveStubBeforeWrite.metadata?.bookOrbitSource !== expectedSource ||
      liveStubBeforeWrite.format !== book.format)
  ) {
    return { ok: false };
  }
  const activeBook = liveStubBeforeWrite ?? book;

  const fileHash = computePartialMD5FromBuffer(bytes);
  const payload: ArrayBuffer | File =
    typeof File !== 'undefined' ? new File([bytes], 'book') : bytes;

  // Deduplicate against an already-imported local book with the exact same partial MD5
  // that is not already bound to a different BookOrbit ebook.
  const existingLocal = preWriteLibrary.find(
    (b) =>
      b.hash === fileHash &&
      b.hash !== activeBook.hash &&
      !b.deletedAt &&
      !parseBookOrbitEbookSource(b.metadata?.bookOrbitSource),
  );
  if (existingLocal) {
    const localAvailable =
      typeof appService.isBookAvailable === 'function'
        ? await appService.isBookAvailable(existingLocal)
        : existingLocal.downloadedAt != null;

    const existingPath = getLocalBookFilename(existingLocal);
    if (!localAvailable) {
      try {
        await appService.writeFile(existingPath, 'Books', payload);
      } catch (writeErr) {
        await appService.deleteFile(existingPath, 'Books').catch(() => {});
        throw writeErr;
      }
    }

    let existingCoverFields: DownloadedCoverFields | null = null;
    const existingCoverPath = getCoverFilename(existingLocal);
    let existingCoverClaimed = false;
    const releaseExistingCoverClaim = () => {
      if (!existingCoverClaimed) return;
      existingCoverClaimed = false;
      releaseCoverPath(existingCoverPath);
    };
    let commitResult: Book | null = null;
    try {
      if (!existingLocal.coverDownloadedAt) {
        claimCoverPath(existingCoverPath);
        existingCoverClaimed = true;
        existingCoverFields = await downloadBookOrbitCover(
          client,
          appService,
          existingLocal,
          parsed.bookId,
        );
        if (!existingCoverFields) {
          releaseExistingCoverClaim();
        }
      }

      commitResult = await enqueueLibraryWrite(async () => {
        // Re-check inside the write queue so concurrent sync/disconnect/download cannot clobber us.
        const commitNow = Date.now();
        const latestLibrary = useLibraryStore.getState().library;
        const latestExisting = latestLibrary.find((b) => b.hash === existingLocal.hash);
        const latestStub = latestLibrary.find((b) => b.hash === activeBook.hash);
        if (
          !latestExisting ||
          latestExisting.deletedAt != null ||
          parseBookOrbitEbookSource(latestExisting.metadata?.bookOrbitSource) !== null ||
          (!localAvailable && getLocalBookFilename(latestExisting) !== existingPath) ||
          (!latestStub && liveStubBeforeWrite != null) ||
          (latestStub &&
            (latestStub.deletedAt != null ||
              latestStub.metadata?.bookOrbitSource !== expectedSource))
        ) {
          if (
            !localAvailable &&
            (!latestExisting ||
              latestExisting.deletedAt != null ||
              latestExisting.downloadedAt == null ||
              getLocalBookFilename(latestExisting) !== existingPath)
          ) {
            await appService.deleteFile(existingPath, 'Books').catch(() => {});
          }
          releaseExistingCoverClaim();
          if (
            existingCoverFields &&
            (activeCoverClaims.get(existingCoverPath) ?? 0) === 0 &&
            (!latestExisting ||
              latestExisting.deletedAt != null ||
              latestExisting.coverDownloadedAt == null)
          ) {
            await appService.deleteFile(existingCoverPath, 'Books').catch(() => {});
          }
          return null;
        }
        const baseExisting = latestExisting;
        const currentStub = latestStub ?? activeBook;

        const mergedMetadata: BookMetadata = {
          ...(baseExisting.metadata ?? {
            title: baseExisting.title,
            author: baseExisting.author,
            language: '',
          }),
          bookOrbitSource: currentStub.metadata?.bookOrbitSource,
          bookOrbitHasAudio: currentStub.metadata?.bookOrbitHasAudio,
          bookOrbitCoverVersion: currentStub.metadata?.bookOrbitCoverVersion,
          bookOrbitFileHash: fileHash,
        };
        delete mergedMetadata.bookOrbitSyncRemoved;

        const mergedLocal: Book = {
          ...baseExisting,
          ...(existingCoverFields ?? {}),
          downloadedAt: baseExisting.downloadedAt ?? commitNow,
          updatedAt: !localAvailable
            ? Math.max(commitNow, baseExisting.updatedAt ?? 0)
            : baseExisting.updatedAt,
          hasNarration: baseExisting.hasNarration || currentStub.hasNarration,
          metadata: mergedMetadata,
        };

        const changedBooks = new Map<string, Book>([[mergedLocal.hash, mergedLocal]]);
        const stubRow = latestLibrary.find((b) => b.hash === activeBook.hash);
        if (stubRow) {
          // Strip bookOrbitSource/HasAudio/CoverVersion from the tombstoned duplicate
          // stub so subsequent syncs never match it instead of `mergedLocal`.
          const stubMeta: BookMetadata = {
            ...(stubRow.metadata ?? { title: stubRow.title, author: stubRow.author, language: '' }),
            bookOrbitSyncRemoved: true,
            bookOrbitMergedHash: mergedLocal.hash,
          };
          delete stubMeta.bookOrbitSource;
          delete stubMeta.bookOrbitServerUrl;
          delete stubMeta.bookOrbitHasAudio;
          delete stubMeta.bookOrbitAutoPairPending;
          delete stubMeta.bookOrbitCoverVersion;
          changedBooks.set(stubRow.hash, {
            ...stubRow,
            deletedAt: commitNow,
            updatedAt: Math.max(commitNow, stubRow.updatedAt ?? 0),
            metadata: stubMeta,
          });
        }
        await appService.saveLibraryBooks(Array.from(changedBooks.values()), {
          throwOnFailure: true,
        });
        publishBookOrbitLibraryPatch(latestLibrary, changedBooks);
        return mergedLocal;
      });
    } finally {
      releaseExistingCoverClaim();
    }
    if (!commitResult) {
      return { ok: false };
    }
    const updatedLocal = commitResult;

    if (updatedLocal.format === 'EPUB' && updatedLocal.metadata?.bookOrbitHasAudio) {
      const settings = useSettingsStore.getState().settings;
      const shouldCommitAutoPair = () =>
        isBookOrbitAutoPairStillValid(updatedLocal.hash, expectedSource, configuredServerUrl);
      const paired = await autoPairBookOrbitAudiobook({
        book: updatedLocal,
        bookId: parsed.bookId,
        loadManifest: (id) => client.getManifest(id),
        loadTocChapterIds: (b) => loadEbookChapterIds(appService, b),
        appService,
        settings,
        shouldCommit: shouldCommitAutoPair,
      }).catch(() => false);
      if (shouldCommitAutoPair()) {
        const pendingGuard = { expectedSource, shouldCommit: shouldCommitAutoPair };
        if (paired) {
          await updateBookOrbitAutoPairPending(appService, updatedLocal.hash, false, pendingGuard);
        } else {
          const existingConfig = await appService
            .loadBookConfig(updatedLocal, settings, { strict: true })
            .catch(() => null);
          if (existingConfig && shouldCommitAutoPair()) {
            await updateBookOrbitAutoPairPending(
              appService,
              updatedLocal.hash,
              !existingConfig.audiobook,
              pendingGuard,
            );
          }
        }
      }
    }

    return { ok: true, book: updatedLocal, deduplicated: true };
  }

  const targetPath = getLocalBookFilename(activeBook);
  try {
    await appService.writeFile(targetPath, 'Books', payload);
  } catch (writeErr) {
    await appService.deleteFile(targetPath, 'Books').catch(() => {});
    throw writeErr;
  }

  let coverFields: DownloadedCoverFields | null = null;
  const activeCoverPath = getCoverFilename(activeBook);
  let activeCoverClaimed = false;
  const releaseActiveCoverClaim = () => {
    if (!activeCoverClaimed) return;
    activeCoverClaimed = false;
    releaseCoverPath(activeCoverPath);
  };
  let updatedBook: Book | null = null;
  try {
    if (!activeBook.coverDownloadedAt) {
      claimCoverPath(activeCoverPath);
      activeCoverClaimed = true;
      coverFields = await downloadBookOrbitCover(client, appService, activeBook, parsed.bookId);
      if (!coverFields) {
        releaseActiveCoverClaim();
      }
    }

    updatedBook = await enqueueLibraryWrite(async () => {
      // Re-verify inside the write queue so concurrent sync/disconnect cannot be clobbered.
      const commitNow = Date.now();
      const latestLibrary = useLibraryStore.getState().library;
      const postWriteLive = latestLibrary.find((b) => b.hash === activeBook.hash);
      if (
        (!postWriteLive && liveStubBeforeWrite != null) ||
        (postWriteLive &&
          (postWriteLive.deletedAt != null ||
            postWriteLive.metadata?.bookOrbitSource !== expectedSource ||
            getLocalBookFilename(postWriteLive) !== targetPath))
      ) {
        if (
          !postWriteLive ||
          postWriteLive.deletedAt != null ||
          postWriteLive.downloadedAt == null ||
          getLocalBookFilename(postWriteLive) !== targetPath
        ) {
          await appService.deleteFile(targetPath, 'Books').catch(() => {});
        }
        releaseActiveCoverClaim();
        if (
          coverFields &&
          (activeCoverClaims.get(activeCoverPath) ?? 0) === 0 &&
          (!postWriteLive ||
            postWriteLive.deletedAt != null ||
            postWriteLive.coverDownloadedAt == null)
        ) {
          await appService.deleteFile(activeCoverPath, 'Books').catch(() => {});
        }
        return null;
      }
      const latestBook = postWriteLive ?? activeBook;

      const nextMetadata: BookMetadata = {
        ...(latestBook.metadata ?? {
          title: latestBook.title,
          author: latestBook.author,
          language: '',
        }),
        bookOrbitFileHash: fileHash,
      };
      delete nextMetadata.bookOrbitSyncRemoved;

      const committedBook: Book = {
        ...latestBook,
        ...(coverFields ?? {}),
        downloadedAt: commitNow,
        updatedAt: Math.max(commitNow, latestBook.updatedAt ?? 0),
        metadata: nextMetadata,
      };

      const changedBooks = new Map<string, Book>([[committedBook.hash, committedBook]]);
      await appService.saveLibraryBooks(Array.from(changedBooks.values()), {
        throwOnFailure: true,
      });
      publishBookOrbitLibraryPatch(latestLibrary, changedBooks, !postWriteLive);
      return committedBook;
    });
  } finally {
    releaseActiveCoverClaim();
  }
  if (!updatedBook) {
    return { ok: false };
  }

  // Await best-effort audiobook auto-pairing for EPUBs before returning so
  // config.json is written before the reader opens and loads it.
  if (updatedBook.format === 'EPUB' && updatedBook.metadata?.bookOrbitHasAudio) {
    const settings = useSettingsStore.getState().settings;
    const shouldCommitAutoPair = () =>
      isBookOrbitAutoPairStillValid(updatedBook.hash, expectedSource, configuredServerUrl);
    const paired = await autoPairBookOrbitAudiobook({
      book: updatedBook,
      bookId: parsed.bookId,
      loadManifest: (id) => client.getManifest(id),
      loadTocChapterIds: (b) => loadEbookChapterIds(appService, b),
      appService,
      settings,
      shouldCommit: shouldCommitAutoPair,
    }).catch(() => false);
    if (shouldCommitAutoPair()) {
      const pendingGuard = { expectedSource, shouldCommit: shouldCommitAutoPair };
      if (paired) {
        await updateBookOrbitAutoPairPending(appService, updatedBook.hash, false, pendingGuard);
      } else {
        const existingConfig = await appService
          .loadBookConfig(updatedBook, settings, { strict: true })
          .catch(() => null);
        if (existingConfig && shouldCommitAutoPair()) {
          await updateBookOrbitAutoPairPending(
            appService,
            updatedBook.hash,
            !existingConfig.audiobook,
            pendingGuard,
          );
        }
      }
    }
  }

  return { ok: true, book: updatedBook };
};

/**
 * Resolves the active target book hash after `makeBookAvailable`, following a
 * deduplication merge if a BookOrbit stub was merged into an existing local book.
 */
const followBookOrbitMergedChain = (live: Book[], startHash: string): Book | undefined => {
  const byHash = new Map(live.map((b) => [b.hash, b]));
  const visited = new Set<string>();
  let cursor = byHash.get(startHash);
  while (cursor) {
    if (visited.has(cursor.hash)) return undefined;
    visited.add(cursor.hash);
    if (!cursor.deletedAt) return cursor;
    const nextHash = cursor.metadata?.bookOrbitMergedHash;
    if (!nextHash) return undefined;
    cursor = byHash.get(nextHash);
  }
  return undefined;
};

export const resolveBookOrbitTargetHash = (book: Book): string => {
  const live = useLibraryStore.getState().library;
  const source = book.metadata?.bookOrbitSource;
  if (parseBookOrbitEbookSource(source)) {
    const current = live.find((b) => b.hash === book.hash);
    if (current?.deletedAt) {
      const mergedHash = current.metadata?.bookOrbitMergedHash;
      if (mergedHash) {
        const mergedByChain = followBookOrbitMergedChain(live, mergedHash);
        if (mergedByChain) return mergedByChain.hash;
      }
      if (source) {
        const merged = live.find((b) => !b.deletedAt && b.metadata?.bookOrbitSource === source);
        if (merged) return merged.hash;
      }
    }
    return book.hash;
  }
  // Already-tombstoned deduplicated stubs had bookOrbitSource stripped; follow
  // merged hash chain first, then match live merged book whose source hashes to stub.
  if (book.deletedAt != null) {
    const mergedHash = book.metadata?.bookOrbitMergedHash;
    if (mergedHash) {
      const mergedByChain = followBookOrbitMergedChain(live, mergedHash);
      if (mergedByChain) return mergedByChain.hash;
    }
    const merged = live.find(
      (b) =>
        !b.deletedAt &&
        parseBookOrbitEbookSource(b.metadata?.bookOrbitSource) !== null &&
        md5(b.metadata!.bookOrbitSource!) === book.hash,
    );
    if (merged) return merged.hash;
  }
  return book.hash;
};
