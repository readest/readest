import { SystemSettings } from '@/types/settings';
import { FileSystem, AppPlatform, AppService, BaseDir, OsPlatform } from '@/types/system';
import {
  Book,
  BookConfig,
  BookContent,
  BookFormat,
  BookLookupIndex,
  BookNote,
  PairedAudiobook,
  FIXED_LAYOUT_FORMATS,
  ImportBookOptions,
} from '@/types/book';
import {
  getDir,
  getLocalBookFilename,
  getCoverFilename,
  getConfigFilename,
  getBookNavFilename,
  INIT_BOOK_CONFIG,
  formatTitle,
  formatAuthors,
  getPrimaryLanguage,
  getMetadataHash,
  getStableMetadataHash,
  parseSeriesPosition,
  getBookDocPageCount,
} from '@/utils/book';
import type { BookNav } from '@/services/nav';
import { partialMD5, partialMD5FromBytes, md5 } from '@/utils/md5';
import { getAppVersion } from '@/utils/version';
import { parseComicFilename } from '@/utils/comicFilename';
import { getBaseFilename, getFilename, stripDuplicateMarker } from '@/utils/path';
import { folderPages, moveComicBookmarks } from '@/utils/comicFolder';
import { BookDoc, BookMetadata, DocumentLoader } from '@/libs/document';
import { hasEmbeddedNarration } from '@/services/tts/mediaOverlay';
import { getAudiobookDirectory, isAudiobookFilePath } from '@/services/audiobook/storage';
import { copyBookTranslations } from '@/services/translators/bookSync';
import { isAudiobook } from '@/utils/audiobook';
import { tryNativeParseEpub } from '@/utils/tauriEpubBridge';
import { tryNativeParseMobi } from '@/utils/tauriMobiBridge';
import { tryNativeParsePdf } from '@/utils/tauriPdfBridge';
import { mergeOPDSMetadata } from './opds/metadata';
import { isPseStreamFileName, openPseStreamBook, parsePseStreamFileName } from './opds/pseStream';
import {
  DEFAULT_BOOK_SEARCH_CONFIG,
  DEFAULT_FIXED_LAYOUT_VIEW_SETTINGS,
  SUPPORTED_BOOK_EXTS,
} from './constants';
import { isContentURI, isValidURL, makeSafeFilename } from '@/utils/misc';
import { deserializeConfig, serializeConfig, serializeRawConfig } from '@/utils/serializer';
import { hasUnreadInk, storeInk, withStoredInk } from '@/services/handwriting/inkFile';
import { mergeInkNotes } from '@/services/handwriting/inkMerge';
import { configChanged, mergeNotes } from '@/services/sync/file/merge';
import { ClosableFile, readAndClose, releasePickedFile } from '@/utils/file';
import { TxtToEpubConverter } from '@/utils/txt';
import { svg2png } from '@/utils/svg';
import { normalizeMetadataIsbn } from '@/utils/isbn';
import { getSourceMetadata, keepMetadataEdits } from '@/utils/metadataEdits';
import { BookFileNotFoundError } from './errors';
import { openM4bDocument } from './audiobook/m4bDocument';
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import {
  isBookFileContentSource,
  resolveBookContentSource,
  type BookFileContentSource,
} from './bookContent';

/**
 * Formats whose metaHash is salted with the import filename, because their
 * metadata often doesn't tell files apart: PDF boilerplate like "PowerPoint
 * Presentation" (issue #5411), and HTML chapters a web-novel downloader saves
 * one per file under the book's title and author (issue #7313), and the parts
 * of an M4B audiobook, which share its album and artist tags (#9153). A library
 * row no longer knows its import filename, so the salted hash is never
 * recomputed.
 * Keep in sync with FILENAME_SALTED in readest.koplugin/readest_syncconfig.lua.
 */
function isFilenameSalted(format: Book['format']) {
  return format === 'PDF' || format === 'HTML' || format === 'M4B';
}

/**
 * Whether a bare UUID identifier of this format can be dropped from the
 * import-time dedup key (issue #5959).
 *
 * Filename-salted formats are left out: their identity is deliberately scoped
 * to the filename.
 * FB2/FBZ are left out: their document-info id is a GUID minted once for the
 * document and kept across revisions, so it is what tells two FB2s of the
 * same title apart (issue #7150).
 */
function hasVolatileIdentifiers(format: Book['format']) {
  return !isFilenameSalted(format) && format !== 'FB2' && format !== 'FBZ';
}

/**
 * Import-time fallback key for a book already in the library, or undefined when
 * its `metaHash` is already stable across re-exports (issue #5959). Like the
 * key of the file being imported, it comes from the book's file, not from the
 * title or author a catalog or the user gave it.
 */
function getStableBookHash(book: Book) {
  const { metadata, sourceTitle } = book;
  if (!hasVolatileIdentifiers(book.format) || !metadata) return undefined;
  if (metadata.stableHash) return metadata.stableHash;
  const source = getSourceMetadata(metadata);
  // An edit older than `original` left the file's title only in `sourceTitle`.
  // That can also be a title the file had before Refresh Metadata, so it is
  // used only when it gives the file's metaHash.
  const file = { ...source, title: sourceTitle ?? '' };
  return getStableMetadataHash(getMetadataHash(file) === book.metaHash ? file : source);
}

export function buildBookLookupIndex(books: Book[], osPlatform?: OsPlatform): BookLookupIndex {
  const byHash = new Map<string, Book>();
  const byMetaKey = new Map<string, Book[]>();
  const byStableKey = new Map<string, Book[]>();
  const byFilePath = new Map<string, Book>();
  for (const book of books) {
    byHash.set(book.hash, book);
    if (book.metaHash && !book.deletedAt) {
      const key = `${book.metaHash}:${book.format}`;
      const list = byMetaKey.get(key);
      if (list) list.push(book);
      else byMetaKey.set(key, [book]);
    }
    if (!book.deletedAt) {
      const stableHash = getStableBookHash(book);
      if (stableHash) {
        const key = `${stableHash}:${book.format}`;
        const list = byStableKey.get(key);
        if (list) list.push(book);
        else byStableKey.set(key, [book]);
      }
    }
    // In-place books carry the absolute source path on `filePath` (set by
    // importBook below). Indexing them here lets a re-import of the exact
    // same file short-circuit before touching disk or computing partialMD5.
    // Skip URL-backed entries (remote books) and tombstoned ones.
    if (book.filePath && !isValidURL(book.filePath) && !book.deletedAt) {
      const key = normalizeFilePathForIndex(book.filePath, osPlatform);
      if (key) byFilePath.set(key, book);
    }
  }
  return { byHash, byMetaKey, byStableKey, byFilePath };
}

function indexBookKeys(
  lookupIndex: BookLookupIndex,
  book: Book,
  metaHash: string | undefined,
  stableHash: string | undefined,
) {
  const add = (map: Map<string, Book[]>, key: string) => {
    const list = map.get(key);
    if (!list) map.set(key, [book]);
    else if (!list.includes(book)) list.push(book);
  };
  if (metaHash) add(lookupIndex.byMetaKey, `${metaHash}:${book.format}`);
  if (stableHash) add(lookupIndex.byStableKey, `${stableHash}:${book.format}`);
}

/**
 * Normalize an absolute file path into a stable map key for `byFilePath`.
 *
 * Mirrors the same rules `ingestService.shouldImportInPlace` uses to compare
 * paths against the user's in-place roots so both sides agree on whether a
 * given source file matches a previously-indexed book:
 *   - Backslashes are normalized to `/`.
 *   - Trailing slashes are stripped.
 *   - On case-insensitive filesystems (macOS / iOS / Windows) the key is
 *     lowercased. Linux / Android keep the original casing.
 *
 * Returns an empty string for non-string / falsy input so callers can do a
 * `if (key) map.set(key, …)` guard without an extra null check.
 */
export function normalizeFilePathForIndex(path: string, osPlatform?: OsPlatform): string {
  if (!path) return '';
  const caseInsensitive =
    osPlatform === 'macos' || osPlatform === 'ios' || osPlatform === 'windows';
  const n = path.replace(/\\/g, '/').replace(/\/+$/, '');
  return caseInsensitive ? n.toLowerCase() : n;
}

export interface ScannedFileEntry {
  /** Absolute path, already joined with the folder root. */
  fullPath: string;
  /** File size in bytes. */
  size: number;
}

/**
 * From a folder scan, keep only entries that (a) match one of `extensions`
 * (lowercased, no leading dot), (b) are at least `minSizeBytes`, and (c) are
 * NOT already in the library. Membership is tested against `existingPaths`,
 * which the caller builds from `buildBookLookupIndex(...).byFilePath.keys()`
 * (those keys are already normalized by `normalizeFilePathForIndex`, so we
 * normalize each scanned path the same way before comparing). Pure — no I/O.
 */
export function selectNewImportableFiles(
  entries: ScannedFileEntry[],
  opts: {
    extensions: string[];
    minSizeBytes: number;
    existingPaths: Set<string>;
    osPlatform?: OsPlatform;
  },
): ScannedFileEntry[] {
  const exts = new Set(opts.extensions.map((e) => e.toLowerCase()));
  return entries.filter((entry) => {
    const ext = entry.fullPath.split('.').pop()?.toLowerCase() ?? '';
    if (!exts.has(ext)) return false;
    if (opts.minSizeBytes > 0 && entry.size < opts.minSizeBytes) return false;
    const key = normalizeFilePathForIndex(entry.fullPath, opts.osPlatform);
    return !!key && !opts.existingPaths.has(key);
  });
}

/**
 * The extensions a watched folder's auto-import scans pick up: the formats
 * ticked in the Import-from-Folder dialog when the folder was watched, or every
 * supported book format for a folder watched before those were recorded.
 * `folder` is the path exactly as stored in `settings.autoImportFolders`.
 */
export function getWatchedFolderExtensions(
  folder: string,
  formatsByFolder: Record<string, string[]> | undefined,
): string[] {
  const recorded = formatsByFolder?.[folder];
  return recorded?.length ? recorded : SUPPORTED_BOOK_EXTS.filter((ext) => ext !== 'rbooks');
}

/** The Import-from-Folder dialog's default "File size larger than" threshold. */
const DEFAULT_WATCHED_FOLDER_MIN_SIZE_KB = 20;

/**
 * The size below which a watched folder's auto-import scans skip a file: the
 * threshold chosen in the Import-from-Folder dialog when the folder was
 * watched, or the dialog's default for a folder watched before those were
 * recorded. `folder` is the path exactly as stored in
 * `settings.autoImportFolders`.
 */
export function getWatchedFolderMinSizeBytes(
  folder: string,
  minSizesByFolder: Record<string, number> | undefined,
): number {
  return (minSizesByFolder?.[folder] ?? DEFAULT_WATCHED_FOLDER_MIN_SIZE_KB) * 1024;
}

/**
 * Whether a scanned file sits under a hidden (dot-prefixed) subdirectory of the
 * scanned folder, e.g. Resilio Sync's `.sync/Archive` or `.git` (issue #6425).
 * `relativePath` is relative to the chosen folder, so a folder that is itself
 * hidden can still be imported.
 */
export function isInHiddenDir(relativePath: string): boolean {
  return relativePath
    .split(/[\\/]/)
    .slice(0, -1)
    .some((dir) => dir.startsWith('.'));
}

/**
 * Turn the newly-found entries of one watched folder into importer inputs.
 *
 * `flatten` mirrors the Import-from-Folder dialog's "Folder Structure" choice
 * for that folder. In the default "Create groups from subfolders" mode every
 * file carries the watched folder as `basePath` — that hint is what makes
 * `importBooks` derive a group from the subfolder the file lives in. Without it
 * auto-imported books piled up in the library root while the same folder's
 * initial import stayed grouped (issue #5423). Flattened folders ("Import all
 * into library") omit the hint so their books keep landing in the root.
 */
export function toWatchedFolderImports(
  folder: string,
  entries: ScannedFileEntry[],
  flatten: boolean,
): Array<{ path: string; basePath?: string }> {
  return entries.map(({ fullPath }) =>
    flatten ? { path: fullPath } : { path: fullPath, basePath: folder },
  );
}

/**
 * Collect all known local source paths from the library into a normalized set.
 *
 * Unlike `buildBookLookupIndex(...).byFilePath`, this includes soft-deleted
 * books (`deletedAt` set) so that auto-import does not resurrect a book the
 * user intentionally removed from their library. `altFilePaths` is included
 * alongside `filePath`: several files in a watched folder can dedup into one
 * book (same bytes under two names, or two files sharing a metaHash), and a
 * path the importer folded away is just as "known" as the one it kept.
 *
 * URL-backed entries (remote books) are excluded — only on-disk paths matter.
 */
export function collectKnownSourcePaths(books: Book[], osPlatform?: OsPlatform): Set<string> {
  const paths = new Set<string>();
  for (const book of books) {
    for (const path of [book.filePath, ...(book.altFilePaths ?? [])]) {
      if (!path || isValidURL(path)) continue;
      const key = normalizeFilePathForIndex(path, osPlatform);
      if (key) paths.add(key);
    }
  }
  return paths;
}

/**
 * Move `book.filePath` into `book.altFilePaths` because `nextFilePath` is about
 * to take its place.
 *
 * The newest path always wins the `filePath` slot — that is what makes a rename
 * recoverable (the old name is gone from disk, the new one is where the bytes
 * are). Without this the displaced path would simply be forgotten, and the
 * auto-import scan would rediscover it as a "new" file on the next pass,
 * re-import it, displace the current path in turn, and ping-pong forever.
 *
 * Idempotent: entries are deduplicated by normalized key and `nextFilePath` is
 * never kept as its own alternative.
 */
function displaceSourcePath(book: Book, nextFilePath: string, osPlatform?: OsPlatform): void {
  const nextKey = normalizeFilePathForIndex(nextFilePath, osPlatform);
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const path of [book.filePath, ...(book.altFilePaths ?? [])]) {
    if (!path || isValidURL(path)) continue;
    const key = normalizeFilePathForIndex(path, osPlatform);
    if (!key || key === nextKey || seen.has(key)) continue;
    seen.add(key);
    paths.push(path);
  }
  book.altFilePaths = paths.length > 0 ? paths : undefined;
}

export interface CoverContext {
  fs: FileSystem;
  appPlatform: AppPlatform;
  localBooksDir: string;
}

export function getCoverImageUrl(ctx: CoverContext, book: Book): string {
  return ctx.fs.getURL(`${ctx.localBooksDir}/${getCoverFilename(book)}`);
}

export async function getCoverImageBlobUrl(ctx: CoverContext, book: Book): Promise<string> {
  return ctx.fs.getBlobURL(`${ctx.localBooksDir}/${getCoverFilename(book)}`, 'None');
}

export async function getCachedImageUrl(ctx: CoverContext, pathOrUrl: string): Promise<string> {
  const cachedKey = `img_${md5(pathOrUrl)}`;
  const cachePrefix = await ctx.fs.getPrefix('Cache');
  const cachedPath = `${cachePrefix}/${cachedKey}`;
  if (await ctx.fs.exists(cachedPath, 'None')) {
    return await ctx.fs.getImageURL(cachedPath);
  } else {
    const file = await ctx.fs.openFile(pathOrUrl, 'None');
    await ctx.fs.writeFile(cachedKey, 'Cache', await readAndClose(file));
    return await ctx.fs.getImageURL(cachedPath);
  }
}

export async function generateCoverImageUrl(ctx: CoverContext, book: Book): Promise<string> {
  return ctx.appPlatform === 'web'
    ? await getCoverImageBlobUrl(ctx, book)
    : getCoverImageUrl(ctx, book);
}

function imageToArrayBuffer(
  ctx: CoverContext,
  imageUrl?: string,
  imageFile?: string,
): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    if (!imageUrl && !imageFile) {
      reject(new Error('No image URL or file provided'));
      return;
    }
    if (ctx.appPlatform === 'web' && imageUrl && imageUrl.startsWith('blob:')) {
      fetch(imageUrl)
        .then((response) => response.arrayBuffer())
        .then(resolve)
        .catch(reject);
    } else if (ctx.appPlatform === 'tauri' && imageFile) {
      ctx.fs.openFile(imageFile, 'None').then(readAndClose).then(resolve).catch(reject);
    } else if (ctx.appPlatform === 'tauri' && imageUrl) {
      tauriFetch(imageUrl, { method: 'GET' })
        .then((response) => response.arrayBuffer())
        .then(resolve)
        .catch(reject);
    } else {
      reject(new Error('Unsupported platform or missing image data'));
    }
  });
}

export async function updateCoverImage(
  ctx: CoverContext,
  book: Book,
  imageUrl?: string,
  imageFile?: string,
): Promise<void> {
  if (imageUrl === '_blank') {
    await ctx.fs.removeFile(getCoverFilename(book), 'Books');
  } else if (imageUrl || imageFile) {
    const arrayBuffer = await imageToArrayBuffer(ctx, imageUrl, imageFile);
    await ctx.fs.writeFile(getCoverFilename(book), 'Books', arrayBuffer);
  }
}

/**
 * Partial MD5 of the local cover.png, or null when the cover is absent. This is
 * the content-addressed cover-change signal for cross-device sync (issue
 * #4544): keeping `book.coverHash === computeCoverHash(book)` lets a peer
 * re-download the cover iff the synced hash differs from the local one. An
 * identical (re-extracted / re-imported) cover yields the same hash, so there
 * is no re-sync churn.
 */
export async function computeCoverHash(fs: FileSystem, book: Book): Promise<string | null> {
  if (!(await fs.exists(getCoverFilename(book), 'Books'))) return null;
  const coverFile = await fs.openFile(getCoverFilename(book), 'Books');
  try {
    return await partialMD5(coverFile);
  } finally {
    await (coverFile as ClosableFile)?.close?.();
  }
}

// --- Book Merge ---

interface BookMergeResult {
  configData?: string;
  duplicates: Book[];
  audiobookSourceHash?: string;
}

const migratePairedAudiobook = async (
  fs: FileSystem,
  association: PairedAudiobook,
  sourceHash: string,
  targetHash: string,
): Promise<PairedAudiobook> => {
  if (sourceHash === targetHash) return association;
  // Streamed from a server: no files under the old hash to carry over.
  if (association.source) return association;

  const targetDirectory = getAudiobookDirectory(targetHash);
  await fs.createDir(targetDirectory, 'Books', true);
  const copiedPaths: string[] = [];
  try {
    const files = [];
    for (const file of association.files) {
      if (!isAudiobookFilePath(sourceHash, file.path)) {
        throw new Error(`Invalid paired audiobook path: ${file.path}`);
      }
      const filename = file.path.slice(`${getAudiobookDirectory(sourceHash)}/`.length);
      const path = `${targetDirectory}/${filename}`;
      await fs.copyFile(file.path, 'Books', path, 'Books');
      copiedPaths.push(path);
      files.push({ ...file, path });
    }
    return { ...association, files };
  } catch (error) {
    await Promise.allSettled(copiedPaths.map((path) => fs.removeFile(path, 'Books')));
    throw error;
  }
};

/**
 * Merge duplicate book entries that share the same metaHash and format as `book`,
 * or its stable hash when given (a calibre/pandoc build re-mints its uuid, so
 * two versions of one book differ in metaHash; issue #5959).
 * Finds all other matching books in the array, selects the base config with the
 * largest reading progress page number, merges booknotes from all configs
 * (deduplicating by id, latest updatedAt wins), and returns the duplicates for
 * importBook to retire after the merged config is durable.
 *
 * Cleanup is deliberately deferred to importBook: the merged config and any
 * paired audio must be durable in the survivor directory before a duplicate
 * directory can be removed.
 */
export async function mergeBooks(
  fs: FileSystem,
  books: Book[],
  book: Book,
  lookupIndex?: BookLookupIndex,
  stableHash?: string,
): Promise<BookMergeResult | undefined> {
  if (!book.metaHash) return undefined;

  const metaKey = `${book.metaHash}:${book.format}`;
  const stableKey = stableHash ? `${stableHash}:${book.format}` : undefined;
  const candidates = lookupIndex
    ? [
        ...(lookupIndex.byMetaKey.get(metaKey) ?? []),
        ...((stableKey && lookupIndex.byStableKey.get(stableKey)) || []),
      ]
    : books.filter(
        (b) =>
          b.format === book.format &&
          (b.metaHash === book.metaHash || (!!stableHash && getStableBookHash(b) === stableHash)),
      );
  const duplicates = [...new Set(candidates)].filter((b) => !b.deletedAt && b !== book);
  if (duplicates.length === 0) return undefined;

  const allCandidates = [book, ...duplicates];
  const configs: Array<{ book: Book; config: Partial<BookConfig> }> = [];
  for (const candidate of allCandidates) {
    const str = await readBookConfig(fs, candidate);
    let stored: Partial<BookConfig> | undefined;
    try {
      if (str !== null) stored = JSON.parse(str);
    } catch {
      /* ignore corrupt configs */
    }
    // Its drawings have a file of their own, which can be there without a config.
    const config = await withStoredInk(fs, candidate, stored ?? {});
    if (stored || config.booknotes) configs.push({ book: candidate, config });
  }

  let mergedConfigData: string | undefined;
  let audiobookSourceHash: string | undefined;
  if (configs.length > 0) {
    const baseEntry = configs.reduce((best, entry) => {
      const bestPage = best.config.progress?.[0] ?? 0;
      const entryPage = entry.config.progress?.[0] ?? 0;
      return entryPage > bestPage ? entry : best;
    });
    const base = baseEntry.config;

    const noteMap = new Map<string, BookNote>();
    for (const { config } of configs) {
      for (const note of config.booknotes ?? []) {
        const existing = noteMap.get(note.id);
        if (existing && note.type === 'ink') {
          noteMap.set(note.id, mergeInkNotes(existing, note));
        } else if (!existing || (note.updatedAt || 0) > (existing.updatedAt || 0)) {
          noteMap.set(note.id, note);
        }
      }
    }
    base.booknotes = [...noteMap.values()];
    base.replacedHashes = configs.flatMap(({ config }) => config.replacedHashes ?? []);

    const audiobookEntry = base.audiobook
      ? baseEntry
      : configs
          .filter(({ config }) => config.audiobook)
          .sort(
            (a, b) => (b.config.audiobook?.createdAt ?? 0) - (a.config.audiobook?.createdAt ?? 0),
          )[0];
    if (audiobookEntry?.config.audiobook) {
      base.audiobook = audiobookEntry.config.audiobook;
      audiobookSourceHash = audiobookEntry.book.hash;
    }

    mergedConfigData = serializeRawConfig(base);
  }

  return { configData: mergedConfigData, duplicates, audiobookSourceHash };
}

// --- Book Import ---

/**
 * Options consumed by bookService.importBook. Extends the user-facing
 * ImportBookOptions with the required AppService callbacks that are bound by
 * the AppService wrapper.
 */
export interface ImportBookInternalOptions extends ImportBookOptions {
  saveBookConfig: (book: Book, config: BookConfig) => Promise<void>;
  generateCoverImageUrl: (book: Book) => Promise<string>;
  /**
   * Used by the in-place fast path to normalize the source path the same way
   * `buildBookLookupIndex` does. Optional: when omitted the fast path falls
   * back to a case-sensitive comparison, which is still safe (it will simply
   * miss matches that differ only in casing on macOS / iOS / Windows and the
   * import will proceed down the slow path as before).
   */
  osPlatform?: OsPlatform;
}

// Book files an import is writing right now. The folder-import pool runs
// imports of identical bytes at once (#5601), and the second must not take
// the first's copy, still partway, for a file an interrupted import left short.
const bookFilesBeingWritten = new Set<string>();

// The latest import of each book, until it is done.
const bookImports = new Map<string, Promise<void>>();

/**
 * Wait until no other import of the same book is running. An import looks the
 * book up first and saves its row, files and config last, so a second one
 * would miss the row or take the config before it is there. Call the returned
 * function to let the next import go.
 */
async function waitForBookImport(key: string): Promise<() => void> {
  const previous = bookImports.get(key);
  let finish!: () => void;
  const current = new Promise<void>((resolve) => {
    finish = resolve;
  });
  bookImports.set(key, current);
  await previous;
  return () => {
    if (bookImports.get(key) === current) bookImports.delete(key);
    finish();
  };
}

/** Fill in the series the file names, or else the one in a comic's file name (#9239). */
function setSeriesFromFile(book: Book, currentFilename?: string) {
  const metadata = book.metadata;
  if (!metadata) return;
  const filename = book.originalFilename ?? currentFilename;
  if (book.format === 'CBZ' && filename && !metadata.belongsTo?.series) {
    const series = parseComicFilename(filename);
    if (series) metadata.belongsTo = { ...metadata.belongsTo, series };
  }
  const belongsTo = metadata.belongsTo?.series;
  const series = Array.isArray(belongsTo) ? belongsTo[0] : belongsTo;
  if (!series) return;
  metadata.series = formatTitle(series.name);
  metadata.seriesIndex = parseSeriesPosition(series.position);
  if (series.total) metadata.seriesTotal = parseInt(series.total, 10);
}

/**
 * Import a book file (path, remote URL, content URI or in-memory File) into
 * the library, deduplicating against existing entries.
 *
 * Identity is the file's partialMD5 hash. An exact-hash hit is refreshed in
 * place — only file-derived metadata is overridden, reading data is kept. A
 * new hash whose metadata matches an existing book (metaHash, or the
 * uuid-stripping stableHash for builds that re-mint their identifier, #5959)
 * re-keys that row instead: file-derived metadata and pageCount are
 * overridden, the merged best config (progress, location, notes, paired
 * audio) migrates to the incoming hash's directory, a `finished` reading
 * status is parked back to `unread` because it asserted about the retired
 * file's content, and a deletedAt tombstone retires the old hash so sync
 * peers drop it (#6703). Transient imports skip all of this and are never
 * persisted. Resolves to the surviving row and rejects if the file cannot
 * be opened.
 */
export async function importBook(
  fs: FileSystem,
  // file might be:
  // 1.1 absolute path for local file on Desktop
  // 1.2 /private/var inbox file path on iOS
  // 2. remote url
  // 3. content provider uri
  // 4. File object from browsers
  file: string | File,
  books: Book[],
  options: ImportBookInternalOptions,
): Promise<Book | null> {
  const {
    saveBookConfig: saveBookConfigFn,
    generateCoverImageUrl: generateCoverImageUrlFn,
    saveBook = true,
    saveCover = true,
    overwrite = false,
    transient = false,
    inPlace = false,
    lookupIndex,
    retired,
    booknotes,
    replaces,
    osPlatform,
  } = options;
  // In-place is only meaningful for formats the reader can parse natively.
  // DOCX/RTF are converted to EPUB and must be persisted into Books/ — the
  // converted artifact is the only readable form, so binding the book to the
  // original document path would break reader opens and sync uploads.
  let effectiveInPlace = inPlace;
  const isPseStream = typeof file === 'string' && isPseStreamFileName(file);

  let loadedBook: BookDoc | undefined;
  let fileobj: File | undefined;
  // TXT conversion replaces `fileobj` with a plain in-memory EPUB File. Track
  // the opened RemoteFile/NativeFile so we can close it right after convert
  // (and still in outer `finally` for non-TXT ClosableFile paths).
  let openedSource: ClosableFile | undefined;
  // Outlives `openedSource`, which a conversion clears once it has read the file.
  let pickedCopy: ClosableFile | undefined;
  let rollbackBook: Book | undefined;
  let rollbackSnapshot: Book | undefined;
  // Set on a metaHash re-key: a deletedAt row carrying the hash the row is
  // leaving behind. deletedAt/updatedAt are stamped when the row is appended
  // past the rollback point below, so the deletion carries the commit's clock
  // — a peer touching the book mid-import must still lose LWW to it.
  let retiredTombstone: Book | undefined;
  let finishBookImport: (() => void) | undefined;
  const rememberBookState = (book: Book) => {
    if (rollbackBook) return;
    rollbackBook = book;
    rollbackSnapshot = { ...book };
  };
  try {
    let format: BookFormat;
    let filename: string;
    let originalFilename: string | undefined;
    // When the Rust EPUB parser succeeds it gives us the partialMD5 for free,
    // so we can short-circuit the JS hashing pass below.
    let nativeHash: string | undefined;

    if (transient && typeof file !== 'string') {
      throw new Error('Transient import is only supported for file paths');
    }

    try {
      if (isPseStream) {
        const data = parsePseStreamFileName(file as string);
        ({ book: loadedBook, format } = await openPseStreamBook(data));
        filename = file as string;
      } else {
        fileobj = typeof file === 'string' ? await fs.openFile(file, 'None') : file;
        filename = fileobj.name;
        originalFilename = filename;
        // A download saved as "novel.txt (1)" is still a TXT, and its title
        // should not read "novel.txt" either. Drop the duplicate marker before
        // anything downstream classifies or names the book (issue #5959).
        filename = stripDuplicateMarker(filename);
        const maybeClosable = fileobj as ClosableFile;
        if (typeof maybeClosable.close === 'function') {
          openedSource = maybeClosable;
          pickedCopy = maybeClosable;
        }
        if (/\.txt$/i.test(filename)) {
          const txt2epub = new TxtToEpubConverter();
          try {
            ({ file: fileobj } = await txt2epub.convert({ file: fileobj }));
          } finally {
            // Convert consumes the source; release RemoteFile/NativeFile
            // immediately so DocumentLoader / cover / write do not keep the
            // path handle pinned. Outer `finally` stays an idempotent net.
            if (openedSource?.close) {
              try {
                await openedSource.close();
              } catch {}
            }
            openedSource = undefined;
          }
        }
        // DOCX/RTF have no native reader either: convert to EPUB up front so
        // everything downstream (native parse, hash, metadata, storage, sync)
        // sees an ordinary EPUB import. Same consume-the-source contract as
        // the TXT conversion above; the conversion stays silent — no UI, no
        // new strings — consistent with how the Send inbox already converts
        // documents through the same worker.
        if (/\.(docx|rtf)$/i.test(filename)) {
          // Fall back to a managed copy: the reader can only open the
          // converted EPUB, so an in-place binding to the source document
          // would be unreadable.
          if (effectiveInPlace) {
            effectiveInPlace = false;
          }
          // Transient open-with cannot work either: nothing is persisted in
          // transient mode, so there is nowhere readable to put the EPUB.
          // Fail fast instead of returning a book bound to the raw document.
          if (transient) {
            throw new Error(
              'DOCX/RTF files must be imported (converted to EPUB) before they can be read; transient open is not supported.',
            );
          }
          // Dynamic import: the conversion stack (mammoth, Readability, EPUB
          // assembly) stays out of the main bundle via code splitting.
          const { convertToEpubWithWorker } = await import(
            '@/services/send/conversion/conversionWorker'
          );
          try {
            const bytes = await fileobj.arrayBuffer();
            const { file: convertedFile } = await convertToEpubWithWorker({
              kind: /\.docx$/i.test(filename) ? 'docx' : 'rtf',
              bytes,
              fileName: filename,
            });
            fileobj = convertedFile;
          } finally {
            if (openedSource?.close) {
              try {
                await openedSource.close();
              } catch {}
            }
            openedSource = undefined;
          }
        }
        if (!fileobj || fileobj.size === 0) {
          throw new Error('Invalid or empty book file');
        }
        // Q1 fast path: when running under Tauri with a real file
        // path, let Rust contribute the mechanical parts of the
        // import work — partialMD5 over the file, the downscaled
        // cover, and (for EPUB) the raw OPF bytes. Metadata
        // extraction itself runs through foliate-js so the import
        // path produces the same `Book.metadata` shape the reader
        // path does (`refines` chains / ONIX5 / language maps / EPUB
        // `belongs-to-collection` for EPUB; PalmDB UID identifier
        // for MOBI), without any `DocumentLoader.open()` overhead —
        // the importer never reads sections / toc / fixed-layout
        // detection, so spending CPU on a zip central-directory
        // scan, nav/ncx inflate, or PDB record-table walk would be
        // pure waste here.
        //
        // The bridges are no-ops on web / non-eligible paths, so
        // the cost when none matches is just a few cheap regex
        // tests.
        let nativeBookDoc: BookDoc | undefined;
        let nativeFormat: BookFormat | undefined;
        // TXT/DOCX/RTF fileobj was converted in memory above, so the bytes at
        // `path` are still the original document — don't hand those to the
        // path-based native parsers.
        if (typeof file === 'string' && !/(\.txt|\.docx|\.rtf)$/i.test(filename)) {
          const nativePdf = await tryNativeParsePdf(file, fileobj, osPlatform);
          if (nativePdf) {
            nativeBookDoc = nativePdf.bookDoc;
            nativeFormat = 'PDF' as BookFormat;
            nativeHash = nativePdf.partialMd5;
          } else {
            const nativeEpub = await tryNativeParseEpub(file);
            if (nativeEpub) {
              nativeBookDoc = nativeEpub.bookDoc;
              nativeFormat = 'EPUB' as BookFormat;
              nativeHash = nativeEpub.partialMd5;
            } else {
              const nativeMobi = await tryNativeParseMobi(file, fileobj);
              if (nativeMobi) {
                nativeBookDoc = nativeMobi.bookDoc;
                nativeFormat = nativeMobi.format;
                nativeHash = nativeMobi.partialMd5;
              }
            }
          }
        }
        if (nativeBookDoc && nativeFormat) {
          loadedBook = nativeBookDoc;
          format = nativeFormat;
        } else if (/\.m4b$/i.test(filename)) {
          loadedBook = await openM4bDocument(fileobj);
          format = 'M4B';
        } else {
          ({ book: loadedBook, format } = await new DocumentLoader(fileobj).open());
        }
      }
      if (!loadedBook) {
        throw new Error('Unsupported or corrupted book file');
      }
      normalizeMetadataIsbn(loadedBook.metadata);
      const metadataTitle = formatTitle(loadedBook.metadata.title);
      if (!metadataTitle || !metadataTitle.trim() || metadataTitle === filename) {
        loadedBook.metadata.title = getBaseFilename(filename);
      }
    } catch (error) {
      throw new Error(`Failed to open the book file: ${(error as Error).message || error}`);
    }

    const hash = isPseStream ? md5(file as string) : (nativeHash ?? (await partialMD5(fileobj!)));
    const fileMetaHash = getMetadataHash(
      loadedBook.metadata,
      isFilenameSalted(format) ? getBaseFilename(filename) : undefined,
    );
    const stableHash = hasVolatileIdentifiers(format)
      ? getStableMetadataHash(loadedBook.metadata)
      : undefined;
    if (!transient) {
      finishBookImport = await waitForBookImport(`${stableHash ?? fileMetaHash}:${format}`);
    }
    let existingBook = lookupIndex
      ? lookupIndex.byHash.get(hash)
      : books.find((b) => b.hash === hash);
    const metaHash =
      isFilenameSalted(format) && existingBook?.metaHash ? existingBook.metaHash : fileMetaHash;
    let metaHashMatch = false;
    let oldBookDir: string | undefined;
    if (existingBook) {
      rememberBookState(existingBook);
      if (!transient) {
        // A deleted row was left out of the metadata indexes when they were
        // built; add it back so later imports in this batch can match it.
        if (existingBook.deletedAt && lookupIndex) {
          indexBookKeys(lookupIndex, existingBook, metaHash, stableHash);
        }
        existingBook.deletedAt = null;
        existingBook.fileSyncDeletionRequestedAt = null;
      }
      existingBook.createdAt = Date.now();
      existingBook.updatedAt = Date.now();
    }

    // Aggregate all books with same metaHash and format, deduplicating into one entry
    let bestConfigData: string | undefined;
    let mergeResult: BookMergeResult | undefined;
    if (!transient && metaHash) {
      if (!existingBook) {
        const metaKey = `${metaHash}:${format}`;
        let firstMatch =
          replaces ??
          (lookupIndex
            ? (lookupIndex.byMetaKey.get(metaKey) ?? []).find((b) => !b.deletedAt)
            : books.find((b) => b.metaHash === metaHash && b.format === format && !b.deletedAt));
        // The metaHash of a calibre-built file moves with every export, so a
        // re-downloaded update of a book already in the library misses above
        // (issue #5959). Retry on the hash that leaves those throwaway
        // identifiers out; only files that carry one have a stable hash at all.
        if (!firstMatch && stableHash) {
          const stableKey = `${stableHash}:${format}`;
          firstMatch = lookupIndex
            ? (lookupIndex.byStableKey.get(stableKey) ?? []).find((b) => !b.deletedAt)
            : books.find(
                (b) => !b.deletedAt && b.format === format && getStableBookHash(b) === stableHash,
              );
        }
        if (firstMatch) {
          oldBookDir = getDir(firstMatch);
          existingBook = firstMatch;
          rememberBookState(existingBook);
          metaHashMatch = true;
          existingBook.createdAt = Date.now();
          existingBook.updatedAt = Date.now();
        }
      }
      // One book, last import wins: re-importing a retired version un-deletes
      // its row above, and the live version is merged into it here.
      if (existingBook) {
        mergeResult = await mergeBooks(fs, books, existingBook, lookupIndex, stableHash);
        bestConfigData = mergeResult?.configData;
      }
    }

    const primaryLanguage = getPrimaryLanguage(loadedBook.metadata.language);
    const book: Book = {
      hash,
      format,
      metaHash,
      title:
        format === 'PDF'
          ? (existingBook?.title ?? filename.replace(/\.[^.]*$/, ''))
          : formatTitle(loadedBook.metadata.title),
      originalFilename: existingBook ? existingBook.originalFilename : originalFilename,
      sourceTitle: formatTitle(loadedBook.metadata.title),
      primaryLanguage,
      author: formatAuthors(loadedBook.metadata.author, primaryLanguage),
      // Cached here because the library list never opens the book: it is a
      // property of the file, so it is re-derived on every (re)import rather
      // than synced as user data.
      hasNarration: (await hasEmbeddedNarration(loadedBook)) || undefined,
      // The library card shows an audiobook's length, not pages (#9153).
      ...(format === 'M4B' ? { duration: loadedBook.media?.duration } : {}),
      pageCount: getBookDocPageCount(loadedBook, format),
      metadata: loadedBook.metadata,
      createdAt: existingBook ? existingBook.createdAt : Date.now(),
      uploadedAt: existingBook ? existingBook.uploadedAt : null,
      deletedAt: transient ? Date.now() : null,
      downloadedAt: Date.now(),
      updatedAt: Date.now(),
    };
    setSeriesFromFile(book, originalFilename);
    const comicPages = fileobj && folderPages.get(fileobj);
    if ((comicPages || replaces) && existingBook) {
      // This changes the pages, not what Book Details says.
      const { title, sourceTitle, author, primaryLanguage, metadata } = existingBook;
      Object.assign(book, { title, sourceTitle, author, primaryLanguage, metadata });
    } else if (metaHashMatch && existingBook?.metadata?.original) {
      // A newer version of the file updates only what the user didn't edit.
      const metadata = keepMetadataEdits(existingBook.metadata, book.metadata!);
      book.metadata = metadata;
      book.primaryLanguage = getPrimaryLanguage(metadata.language);
      if (format !== 'PDF') book.title = formatTitle(metadata.title);
      book.author = formatAuthors(metadata.author, book.primaryLanguage);
    }
    // update book metadata when reimporting the same book
    if (existingBook && metaHashMatch) {
      // MetaHash match (different file, same book): override metadata and hash.
      // Re-keying the row retires the old hash, so leave a deletedAt tombstone
      // for it — the same treatment mergeBooks gives duplicates — so sync
      // peers drop their old-hash rows instead of re-adding them as live cards
      // whose file no longer exists. The tombstone is pushed below, past the
      // rollback point, so a failed import cannot strand one for a hash that
      // is live again.
      const retiredHash = existingBook.hash;
      if (retiredHash && retiredHash !== hash) {
        // Null progress stands for a purge, after which a reader saves nothing more.
        const progress = existingBook.progress ?? undefined;
        retiredTombstone = { ...existingBook, hash: retiredHash, progress };
        // Finished is the one status that asserts about the retired file's
        // content ("read to the end of those bytes"), and the reader's
        // automatic status never demotes, so park the row unread the same way
        // the manual "Mark as Unread" does — progress, location and notes
        // stay. Stamp strictly ahead of the retired status, not just now: a
        // peer may have stamped it with a clock ahead of this device, and
        // both status merges (the file-sync strict >, the cloud pull's
        // pickFresherReadingStatus) would then hand the win back to finished
        // on the next sync.
        if (existingBook.readingStatus === 'finished' && !replaces) {
          existingBook.readingStatus = 'unread';
          existingBook.readingStatusUpdatedAt = Math.max(
            (existingBook.readingStatusUpdatedAt ?? 0) + 1,
            Date.now(),
          );
        }
      }
      existingBook.hash = hash;
      existingBook.format = book.format;
      existingBook.metaHash = metaHash;
      existingBook.title = book.title;
      existingBook.originalFilename = book.originalFilename;
      existingBook.sourceTitle = book.sourceTitle;
      existingBook.author = book.author;
      existingBook.primaryLanguage = book.primaryLanguage;
      existingBook.metadata = book.metadata;
      existingBook.pageCount = book.pageCount;
      if (book.duration) existingBook.duration = book.duration;
      existingBook.uploadedAt = null;
      existingBook.downloadedAt = Date.now();
    } else if (existingBook) {
      // Re-imports always refresh file-derived metadata. Keep sourceTitle
      // stable because it locates the managed file on disk.
      book.sourceTitle = existingBook.sourceTitle || existingBook.title || book.sourceTitle;
      existingBook.format = book.format;
      existingBook.metaHash = metaHash;
      existingBook.title = book.title;
      existingBook.originalFilename = book.originalFilename;
      existingBook.sourceTitle = book.sourceTitle;
      existingBook.author = book.author;
      existingBook.primaryLanguage = book.primaryLanguage;
      existingBook.metadata = book.metadata;
      existingBook.pageCount = book.pageCount;
      if (book.duration) existingBook.duration = book.duration;
      if (!replaces) existingBook.metadataUpdatedAt = existingBook.updatedAt;
      existingBook.downloadedAt = Date.now();
    }
    // The native parsers read no Media Overlays, so their imports can't tell.
    if (existingBook && !nativeHash) existingBook.hasNarration = book.hasNarration;

    // Idempotent create (recursive): a plain createDir defaults to
    // non-recursive and throws if the dir already exists, and the check-then-
    // create above races two concurrent imports of the same book — on Windows
    // the loser fails with "Cannot create a file when that file already exists"
    // (Sentry READEST-H). create_dir_all is a no-op when the dir exists.
    await fs.createDir(getDir(book), 'Books', true);
    const bookFilename = getLocalBookFilename(book);
    const canWriteBookFile = saveBook && !transient && !effectiveInPlace && !!fileobj;
    const bookFileExists = canWriteBookFile && (await fs.exists(bookFilename, 'Books'));
    // An import killed mid-copy leaves a short file here. Trusting it because
    // it exists made the next import of the same book report success on a
    // book that can't open (#8307).
    const bookFileIsShort =
      bookFileExists &&
      !bookFilesBeingWritten.has(bookFilename) &&
      (await fs.stats(bookFilename, 'Books')).size < fileobj!.size;
    if (bookFileIsShort) {
      // The short file may have been uploaded; upload the whole one again.
      book.uploadedAt = null;
      if (existingBook) existingBook.uploadedAt = null;
    }
    const willWriteBookFile =
      canWriteBookFile &&
      (!bookFileExists ||
        bookFileIsShort ||
        (overwrite && file !== `${await fs.getPrefix('Books')}/${bookFilename}`));
    if (willWriteBookFile && fileobj) {
      bookFilesBeingWritten.add(bookFilename);
      try {
        if (/(\.txt|\.docx|\.rtf)$/i.test(filename)) {
          // The import converted fileobj in memory; the file at `path` still
          // holds the original document, so write the EPUB bytes — never copy
          // the source path into Books.
          await fs.writeFile(bookFilename, 'Books', fileobj);
        } else if (typeof file === 'string' && isContentURI(file)) {
          // openFile has already materialized opaque providers into a seekable
          // NativeFile. Reuse that path instead of streaming the provider URI a
          // second time into Books.
          await fs.writeFile(bookFilename, 'Books', fileobj);
        } else if (typeof file === 'string' && !isValidURL(file)) {
          try {
            // try to copy the file directly first in case of large files to avoid memory issues
            // on desktop when reading recursively from selected directory the direct copy will fail
            // due to permission issues, then fallback to read and write files
            await fs.copyFile(file, 'None', bookFilename, 'Books');
          } catch {
            await fs.writeFile(bookFilename, 'Books', await fileobj.arrayBuffer());
          }
        } else {
          await fs.writeFile(bookFilename, 'Books', fileobj);
        }
      } finally {
        bookFilesBeingWritten.delete(bookFilename);
      }
    }
    // A metaHash match re-keys the book to the incoming file's hash directory
    // and retires the old one further down. The cover step below only writes
    // the embedded cover when the target has none, so carry a cover the user
    // picked themselves across first — `coverUpdatedAt` is set by nothing but
    // that edit, and `pickedCoverHash` names one that failed to upload (#9772).
    // Without this, updating a book silently reverts its cover to whatever
    // artwork the new file happens to embed (issue #5959).
    if (
      saveCover &&
      metaHashMatch &&
      oldBookDir &&
      oldBookDir !== getDir(book) &&
      (existingBook?.coverUpdatedAt || existingBook?.pickedCoverHash)
    ) {
      const oldBook = { ...existingBook, hash: oldBookDir };
      try {
        const oldCoverHash = await computeCoverHash(fs, oldBook);
        // A sync can have put another cover over the one that failed to upload.
        if (oldCoverHash && (oldBook.coverUpdatedAt || oldCoverHash === oldBook.pickedCoverHash)) {
          await fs.copyFile(getCoverFilename(oldBook), 'Books', getCoverFilename(book), 'Books');
          // The book's next upload includes the cover.
          existingBook.coverUpdatedAt ??= Date.now();
        }
      } catch (error) {
        console.warn('Failed to carry the custom cover to the new book directory:', error);
      }
    }
    let writtenCoverHash: string | undefined;
    if (saveCover && (overwrite || !(await fs.exists(getCoverFilename(book), 'Books')))) {
      const cover = await getBookDocCover(loadedBook);
      if (cover) {
        const coverBytes = await cover.arrayBuffer();
        await fs.writeFile(getCoverFilename(book), 'Books', coverBytes);
        writtenCoverHash = partialMD5FromBytes(coverBytes);
      }
    }
    // A reimport can keep a custom cover instead of the embedded one (#4544).
    const coverHash = writtenCoverHash ?? (await computeCoverHash(fs, book));
    book.coverHash = coverHash;
    if (existingBook) existingBook.coverHash = coverHash;
    const prepareConfig = async (
      configData: string,
      audiobookSourceHash?: string,
    ): Promise<Partial<BookConfig>> => {
      const config: Partial<BookConfig> = JSON.parse(configData);
      if (comicPages && loadedBook) {
        moveComicBookmarks(config, comicPages, loadedBook.sections.length);
        if (existingBook && config.progress) existingBook.progress = config.progress;
      }
      config.bookHash = hash;
      config.metaHash = metaHash;
      // Without one, as when it had only drawings, loading it would say now.
      config.updatedAt ??= 0;
      // The notes now belong to a new hash: push them all again, or peers that
      // match by the new hash/metaHash never receive the older ones.
      config.lastSyncedAtNotes = 0;
      // What a reader still open on a version this replaces saves from now on:
      // see withReplacedVersions. A web novel is replaced with every chapter,
      // so the list keeps only the last ones.
      const replaced = (mergeResult?.duplicates ?? []).map(getDir);
      if (oldBookDir) replaced.push(oldBookDir);
      config.replacedHashes = [...new Set([...(config.replacedHashes ?? []), ...replaced])]
        .filter((dir) => dir !== hash)
        .slice(-20);
      if (config.audiobook && audiobookSourceHash) {
        config.audiobook = await migratePairedAudiobook(
          fs,
          config.audiobook,
          audiobookSourceHash,
          hash,
        );
      }
      return config;
    };

    // Never overwrite the config file only when it's not existed
    if (!existingBook) {
      // Guard on the FILE, not the library record: a hash dir can already hold
      // a config.json while no library row points at it. `restoreBackup` walks
      // straight into that — for a hash dir the archive's library.json does not
      // list, it extracts the dir (config.json included) and then imports the
      // book file — and a library.json that was lost or reset leaves every
      // Books/<hash>/ in the same state. Stamping INIT_BOOK_CONFIG here threw
      // away the reading position, bookmarks and annotations sitting on disk
      // (issue #5716). Same hash means the same bytes, so an existing config
      // always belongs to this book.
      if (!(await fs.exists(getConfigFilename(book), 'Books'))) {
        // Notes it starts with are older than the last sync, but new to this
        // book: push them all.
        await saveBookConfigFn(
          book,
          booknotes?.length
            ? { ...INIT_BOOK_CONFIG, lastSyncedAtNotes: 0, booknotes }
            : INIT_BOOK_CONFIG,
        );
      }
      // Concurrent imports of identical bytes (the folder-import pool) both
      // read `byHash` right after hashing but only write it here, after the
      // createDir/writeFile/cover awaits — so both miss and both would push a
      // row (#5601). Re-check synchronously after the last await and adopt
      // the winner's row instead; the winner already wrote the same
      // Books/<hash>/ files, ours were idempotent rewrites.
      const raced = lookupIndex
        ? lookupIndex.byHash.get(book.hash)
        : books.find((b) => b.hash === book.hash);
      if (raced) {
        existingBook = raced;
      } else {
        books.push(book);
        if (lookupIndex) {
          lookupIndex.byHash.set(book.hash, book);
          indexBookKeys(lookupIndex, book, book.metaHash, stableHash);
        }
      }
    } else if (metaHashMatch && oldBookDir && oldBookDir !== getDir(book)) {
      // Migrate config from old directory to new directory, updating bookHash and metaHash
      // Use aggregated best config when available from deduplication
      if (bestConfigData) {
        const config = await prepareConfig(bestConfigData, mergeResult?.audiobookSourceHash);
        await fs.writeFile(getConfigFilename(book), 'Books', serializeRawConfig(config));
      } else {
        const oldConfigPath = `${oldBookDir}/config.json`;
        const configData = (await fs.exists(oldConfigPath, 'Books'))
          ? ((await fs.readFile(oldConfigPath, 'Books', 'text')) as string)
          : undefined;
        const oldConfig = await withStoredInk(
          fs,
          { hash: oldBookDir },
          JSON.parse(configData ?? '{}') as Partial<BookConfig>,
        );
        const config = await prepareConfig(
          JSON.stringify(configData || oldConfig.booknotes ? oldConfig : INIT_BOOK_CONFIG),
          oldBookDir,
        );
        await fs.writeFile(getConfigFilename(book), 'Books', serializeRawConfig(config));
      }
    } else if (mergeResult) {
      // Exact hash match with duplicates removed — adopt the best config, or a
      // new one that lists them when none has one.
      const config = await prepareConfig(
        bestConfigData ?? JSON.stringify(INIT_BOOK_CONFIG),
        mergeResult.audiobookSourceHash,
      );
      await fs.writeFile(getConfigFilename(book), 'Books', serializeRawConfig(config));
    }

    // Past this point the target book/config is authoritative. A later cleanup
    // failure must leave the library pointing at the new hash, not roll it back
    // to a directory whose retirement may already have started.
    rollbackBook = undefined;
    rollbackSnapshot = undefined;
    if (retiredTombstone) {
      const now = Date.now();
      retiredTombstone.deletedAt = now;
      retiredTombstone.updatedAt = now;
      books.push(retiredTombstone);
      retired?.push(retiredTombstone);
      // Resolve the retired hash to the tombstone for the rest of the session
      // (library/page.tsx reuses one index across a batch): a later import of
      // that hash must un-delete the tombstone and merge the re-keyed row in.
      if (lookupIndex) {
        lookupIndex.byHash.set(retiredTombstone.hash, retiredTombstone);
      }
    }

    // The target config and its paired audio are durable. Duplicate and old
    // hash directories can now be retired without leaving a surviving config
    // pointing at files that were just deleted.
    const cleanupDirectories = new Set<string>();
    for (const duplicate of mergeResult?.duplicates ?? []) {
      // Stamp updatedAt too, or the retirement loses row-level LWW at peers.
      duplicate.deletedAt = duplicate.updatedAt = Date.now();
      duplicate.progress ??= undefined;
      retired?.push(duplicate);
      cleanupDirectories.add(getDir(duplicate));
    }
    if (metaHashMatch && oldBookDir && oldBookDir !== getDir(book)) {
      cleanupDirectories.add(oldBookDir);
    }
    cleanupDirectories.delete(getDir(book));
    for (const directory of cleanupDirectories) {
      try {
        await copyBookTranslations(fs, directory, hash);
      } catch (error) {
        // This folder has the only copy.
        console.warn('Failed to keep the translations of a replaced book:', directory, error);
        continue;
      }
      // Drawings nothing could be made of didn't come along: this is the only copy.
      if (hasUnreadInk(fs, { hash: directory })) continue;
      if (options.retireAfterSave) {
        options.retireAfterSave.push(directory);
        continue;
      }
      try {
        if (await fs.exists(directory, 'Books')) {
          await fs.removeDir(directory, 'Books', true);
        }
      } catch (error) {
        console.warn('Failed to clean up merged book directory:', directory, error);
      }
    }

    // update file links with url or path or content uri
    if (isPseStream) {
      book.url = file as string;
      if (existingBook) existingBook.url = file as string;
    } else if (typeof file === 'string') {
      if (isValidURL(file)) {
        book.url = file;
        if (existingBook) existingBook.url = file;
      } else if (transient || effectiveInPlace) {
        // transient: source file is loaded directly, never persisted in Books/.
        // inPlace: source file is inside the user's library root and we read it
        // there directly instead of duplicating it under Books/<hash>/.
        book.filePath = file;
        if (existingBook) {
          // A second on-disk file just deduped into a book we already have.
          // Keep the path it is losing so the auto-import scan knows both
          // files are accounted for (transient previews are never persisted,
          // so there is nothing to remember for them).
          if (effectiveInPlace && !transient) {
            displaceSourcePath(existingBook, file, osPlatform);
          }
          existingBook.filePath = file;
        }
      } else if (inPlace) {
        // A converted DOCX/RTF lives in Books/; remember its watched source so
        // the auto-import scan doesn't convert it again on every pass.
        const target = existingBook || book;
        const key = normalizeFilePathForIndex(file, osPlatform);
        const known = (target.altFilePaths ?? []).map((p) =>
          normalizeFilePathForIndex(p, osPlatform),
        );
        if (!known.includes(key)) target.altFilePaths = [...(target.altFilePaths ?? []), file];
      }
    }
    // Now that `filePath` is set, keep the path index in sync so later files
    // in the same batch (and the next call into importBook) can hit the
    // in-place fast path. Only persistent in-place imports go into the
    // index — transient previews are short-lived and never persisted to
    // the library so indexing them would just leak references.
    if (lookupIndex && effectiveInPlace && !transient && typeof file === 'string') {
      const indexedBook = existingBook || book;
      if (indexedBook.filePath) {
        const key = normalizeFilePathForIndex(indexedBook.filePath, osPlatform);
        if (key) lookupIndex.byFilePath.set(key, indexedBook);
      }
    }
    book.coverImageUrl = await generateCoverImageUrlFn(book);
    // The row we hand back is `existingBook` on a match, and its cached URL
    // still points into the directory this import just retired.
    if (existingBook) existingBook.coverImageUrl = book.coverImageUrl;

    return existingBook || book;
  } catch (error) {
    if (rollbackBook && rollbackSnapshot) {
      const target = rollbackBook as unknown as Record<string, unknown>;
      for (const key of Object.keys(target)) delete target[key];
      Object.assign(target, rollbackSnapshot);
    }
    console.error('Error importing book:', error);
    throw error;
  } finally {
    // Release the parsed document (a PDF leaks its pdf.js worker otherwise,
    // ~60 MB per imported file — #5387) and the opened file handle.
    try {
      await loadedBook?.destroy?.();
    } catch (error) {
      console.warn('Error destroying book document:', error);
    }
    // Prefer `openedSource` only: after TXT convert we clear it once the source
    // is released early. Falling back to `fileobj` would double-close when
    // convert failed and `fileobj` is still the original ClosableFile.
    if (openedSource?.close) {
      try {
        await openedSource.close();
      } catch {}
    }
    // A picked book can still read its cover after the library copy. Only
    // release a temporary copy we opened for this import.
    if (typeof file === 'string' && saveBook && !inPlace && (!transient || isContentURI(file))) {
      await pickedCopy?.discardTemporaryCopy?.().catch(console.warn);
    }
    // As a new task, so the caller first gets to set the book's folder and tags.
    if (finishBookImport) setTimeout(finishBookImport);
  }
}

// --- Book Content & Config ---

export async function isBookAvailable(fs: FileSystem, book: Book): Promise<boolean> {
  // ABS books stream from the server and have no local/cloud file to resolve.
  if (isAudiobook(book)) return true;
  return (await resolveBookContentSource(fs, book)).kind !== 'missing';
}

export async function getBookFileSize(fs: FileSystem, book: Book): Promise<number | null> {
  const source = await resolveBookContentSource(fs, book);
  if (source.kind !== 'managed' && source.kind !== 'external') {
    return null;
  }
  const file = await fs.openFile(source.path, source.base);
  try {
    return file.size;
  } finally {
    await releasePickedFile(file);
  }
}

async function openBookFileContent(
  fs: FileSystem,
  book: Book,
): Promise<{
  source: BookFileContentSource;
  file: File;
}> {
  const source = await resolveBookContentSource(fs, book);
  if (!isBookFileContentSource(source)) {
    throw new BookFileNotFoundError();
  }
  const fetcher = source.kind === 'url' ? source.fetcher : undefined;
  return { source, file: await fs.openFile(source.path, source.base, undefined, fetcher) };
}

export async function loadBookContent(fs: FileSystem, book: Book): Promise<BookContent> {
  const { file } = await openBookFileContent(fs, book);
  return { book, file };
}

/**
 * Best-effort resolution of an absolute, on-disk filesystem path for a book.
 *
 * Returns null when the book is not stored on disk (e.g. in-memory blob,
 * remote URL) or the path cannot be resolved. The returned path is
 * suitable for handing to native (Rust) commands that read the file
 * directly via std::fs.
 */
export async function resolveNativeBookFilePath(
  fs: FileSystem,
  resolveFilePath: (path: string, base: BaseDir) => Promise<string>,
  book: Book,
): Promise<string | null> {
  try {
    const source = await resolveBookContentSource(fs, book);
    if (source.kind !== 'managed' && source.kind !== 'external') return null;
    const fp = await resolveFilePath(source.path, source.base);
    if (!fp) return null;
    return fp.startsWith('file://') ? decodeURI(fp.slice('file://'.length)) : fp;
  } catch {
    return null;
  }
}

/**
 * A book's saved config, or null when it has none. One that is there but can't
 * be read throws: taken for none, the next save would replace the book's notes
 * and position.
 */
async function readBookConfig(fs: FileSystem, book: Pick<Book, 'hash'>): Promise<string | null> {
  const path = getConfigFilename(book);
  try {
    return (await fs.readFile(path, 'Books', 'text')) as string;
  } catch (error) {
    if (await fs.exists(path, 'Books')) throw error;
    return null;
  }
}

/**
 * `config` with what was saved for the versions of the book it replaced after
 * it did: a reader open in another window or tab goes on saving to the folder
 * of the version it opened. The folder stays, for that reader may still be
 * open, so all of this may have been brought in before.
 */
async function withReplacedVersions(fs: FileSystem, config: BookConfig): Promise<BookConfig> {
  // All at once: most have no folder, which takes three calls each to find.
  const saved = await Promise.allSettled(
    (config.replacedHashes ?? []).map(async (hash) => {
      const str = (await readBookConfig(fs, { hash })) ?? '{}';
      return withStoredInk(fs, { hash }, JSON.parse(str) as BookConfig);
    }),
  );
  const { updatedAt: readAt } = config;
  for (const result of saved) {
    if (result.status === 'rejected') {
      console.warn('Failed to read what a replaced version of a book left:', result.reason);
      continue;
    }
    const { booknotes = [], progress, location, xpointer, positionTime, updatedAt } = result.value;
    const known = config;
    config = { ...config, booknotes: mergeNotes(config.booknotes ?? [], booknotes) };
    // Older than the last sync maybe, but new to this version: push them all.
    if (configChanged(known, config)) config.lastSyncedAtNotes = 0;
    if (updatedAt > readAt && (progress?.[0] ?? 0) > (config.progress?.[0] ?? 0)) {
      config = { ...config, progress, location, xpointer, positionTime, updatedAt };
    }
  }
  return config;
}

export async function loadBookConfig(
  fs: FileSystem,
  book: Book,
  settings: SystemSettings,
): Promise<BookConfig> {
  const globalViewSettings = {
    ...settings.globalViewSettings,
    ...(FIXED_LAYOUT_FORMATS.has(book.format) ? DEFAULT_FIXED_LAYOUT_VIEW_SETTINGS : {}),
  };
  const str = (await readBookConfig(fs, book)) ?? '{}';
  let config: BookConfig;
  try {
    config = deserializeConfig(str, globalViewSettings, DEFAULT_BOOK_SEARCH_CONFIG);
  } catch {
    config = deserializeConfig('{}', globalViewSettings, DEFAULT_BOOK_SEARCH_CONFIG);
  }
  return withReplacedVersions(fs, await withStoredInk(fs, book, config));
}

export async function saveBookConfig(
  fs: FileSystem,
  book: Book,
  config: BookConfig,
  settings?: SystemSettings,
): Promise<void> {
  config = await storeInk(fs, book, config);
  let serializedConfig: string;
  if (settings) {
    const globalViewSettings = {
      ...settings.globalViewSettings,
      ...(FIXED_LAYOUT_FORMATS.has(book.format) ? DEFAULT_FIXED_LAYOUT_VIEW_SETTINGS : {}),
    };
    serializedConfig = serializeConfig(config, globalViewSettings, DEFAULT_BOOK_SEARCH_CONFIG);
  } else {
    serializedConfig = serializeRawConfig(config);
  }
  // Rewritten on every page turn: written in place, a power cut could empty it
  // and lose the book's notes and bookmarks (#8714).
  await fs.writeFile(getConfigFilename(book), 'Books', serializedConfig, {
    atomic: true,
    remakeDir: true,
  });
}

export async function loadBookNav(fs: FileSystem, book: Book): Promise<BookNav | null> {
  try {
    const path = getBookNavFilename(book);
    const str = (await fs.readFile(path, 'Books', 'text')) as string;
    const parsed = JSON.parse(str) as BookNav;
    if (!parsed || typeof parsed.version !== 'number') return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function saveBookNav(fs: FileSystem, book: Book, nav: BookNav): Promise<void> {
  await fs.writeFile(getBookNavFilename(book), 'Books', JSON.stringify(nav));
}

// The app's cache folder, not the book's: backups and sync leave it out.
const getBookCachePath = (book: Book, name: string) => `book-cache/${book.hash}/${name}`;

/**
 * Tells the file the book opens from what it was before an edit: a book read in place keeps its
 * hash when its file changes. Null when there is no file to tell, or no telling it.
 * The web has no mtime, and stats of a book in IndexedDB read it whole (#9663): pass the file
 * it `opened` there.
 */
export async function getBookFileStamp(
  fs: FileSystem,
  book: Book,
  opened?: File,
): Promise<string | null> {
  try {
    const source = await resolveBookContentSource(fs, book);
    if (source.kind !== 'managed' && source.kind !== 'external') return null;
    const { size, mtime } = opened
      ? { size: opened.size, mtime: null }
      : await fs.stats(source.path, source.base);
    return `${size}-${mtime?.getTime() ?? 0}`;
  } catch {
    return null;
  }
}

// `fileStamp` is the file's as the book opened, so that what an open keeps after the file has
// changed under it isn't taken for the new file's.
const getBookCacheHeader = (fileStamp: string) => `${getAppVersion()} ${fileStamp}\n`;

/**
 * What an open of the book kept under `name` for its next open, or null when nothing was kept, it
 * came from another file (`getBookFileStamp`) or another version of the app kept it: its parsing
 * and transforms may differ.
 */
export async function loadBookCache(
  fs: FileSystem,
  book: Book,
  name: string,
  fileStamp: string,
): Promise<string | null> {
  try {
    const kept = (await fs.readFile(getBookCachePath(book, name), 'Cache', 'text')) as string;
    const header = getBookCacheHeader(fileStamp);
    return kept.startsWith(header) ? kept.slice(header.length) : null;
  } catch {
    return null;
  }
}

// All books' caches together stay under this; the books that kept something longest ago go first.
const BOOK_CACHE_LIMIT = 128 * 1024 * 1024;
// { [book hash]: { size: bytes on disk, used: when it last kept something } }
const BOOK_CACHE_INDEX = 'book-cache/index.json';
type BookCacheIndex = Record<string, { size: number; used: number }>;
let bookCacheIndexing: Promise<void> = Promise.resolve();

const updateBookCacheIndex = async (fs: FileSystem, hash: string, added: number) => {
  let index: BookCacheIndex = {};
  try {
    index = JSON.parse((await fs.readFile(BOOK_CACHE_INDEX, 'Cache', 'text')) as string);
  } catch {}
  index[hash] = { size: (index[hash]?.size ?? 0) + added, used: Date.now() };
  let total = Object.values(index).reduce((sum, { size }) => sum + size, 0);
  const oldest = Object.keys(index)
    .filter((h) => h !== hash)
    .sort((a, b) => index[a]!.used - index[b]!.used);
  for (const h of oldest) {
    if (total <= BOOK_CACHE_LIMIT) break;
    await fs.removeDir(`book-cache/${h}`, 'Cache', true).catch(() => {});
    total -= index[h]!.size;
    delete index[h];
  }
  await fs.writeFile(BOOK_CACHE_INDEX, 'Cache', JSON.stringify(index));
};

export async function saveBookCache(
  fs: FileSystem,
  book: Book,
  name: string,
  data: string,
  fileStamp: string,
): Promise<void> {
  const path = getBookCachePath(book, name);
  const size = async () => (await fs.stats(path, 'Cache').catch(() => null))?.size ?? 0;
  const replaced = await size();
  await fs.writeFile(path, 'Cache', `${getBookCacheHeader(fileStamp)}${data}`);
  const added = (await size()) - replaced;
  // one at a time, each reading what the last one wrote
  bookCacheIndexing = bookCacheIndexing
    .then(() => updateBookCacheIndex(fs, book.hash, added))
    .catch((e) => console.warn('Failed to update the book cache index', e));
  await bookCacheIndexing;
}

export async function fetchBookDetails(
  fs: FileSystem,
  book: Book,
  downloadBookFn: (book: Book) => Promise<void>,
): Promise<BookDoc['metadata']> {
  const fp = getLocalBookFilename(book);
  if (!(await fs.exists(fp, 'Books')) && book.uploadedAt) {
    await downloadBookFn(book);
  }
  const { file } = await loadBookContent(fs, book);
  let bookDoc: BookDoc | undefined;
  try {
    bookDoc = await openBookDoc(file, book.format);
    return bookDoc.metadata;
  } finally {
    try {
      await bookDoc?.destroy?.();
    } catch {}
    const f = file as ClosableFile;
    if (f && f.close) {
      await f.close();
    }
  }
}

/** A book's file read as a document. An M4B has a reader of its own (#9153). */
async function openBookDoc(file: File, format: BookFormat): Promise<BookDoc> {
  return format === 'M4B' ? openM4bDocument(file) : (await new DocumentLoader(file).open()).book;
}

/** The cover embedded in a book, with an SVG cover converted to PNG. */
async function getBookDocCover(bookDoc: BookDoc): Promise<Blob | null> {
  let cover = await bookDoc.getCover();
  if (cover?.type === 'image/svg+xml') {
    try {
      console.log('Converting SVG cover to PNG...');
      cover = await svg2png(cover);
    } catch {}
  }
  return cover;
}

/**
 * Read the cover embedded in a book's file, which may differ from the cover.png
 * stored at import once the file is edited elsewhere (#8299).
 */
export async function extractBookCover(fs: FileSystem, book: Book): Promise<Blob | null> {
  const { file } = await loadBookContent(fs, book);
  let bookDoc: BookDoc | undefined;
  try {
    bookDoc = await openBookDoc(file, book.format);
    return bookDoc ? await getBookDocCover(bookDoc) : null;
  } finally {
    try {
      await bookDoc?.destroy?.();
    } catch {}
    const f = file as ClosableFile;
    if (f && f.close) {
      await f.close();
    }
  }
}

/** What ties a book to its server, which its file doesn't know (#10326). */
const SERVER_LINK_FIELDS = new Set<string>([
  'absSource',
  'absMediaType',
  'absEpisodeCount',
  'absDuration',
  'absFileHash',
  'bookOrbitSource',
  'bookOrbitFileHash',
  'bookOrbitHasAudiobook',
  'bookOrbitSeen',
  'bookOrbitUpdate',
  'grimmorySource',
  'grimmorySeen',
] satisfies (keyof BookMetadata)[]);

/**
 * Refresh metadata for a single book by re-opening and re-parsing its file, and
 * merging what its OPDS catalog said at the download over it.
 * Updates series info, language, page count, and other metadata fields without modifying
 * the fields edited in Book Details or reading progress.
 * Returns true if the metadata was successfully refreshed.
 */
export async function refreshBookMetadata(fs: FileSystem, book: Book): Promise<boolean> {
  const { file } = await loadBookContent(fs, book);
  let bookDoc: BookDoc | undefined;
  try {
    bookDoc = await openBookDoc(file, book.format);
    if (!bookDoc) return false;

    const title = formatTitle(bookDoc.metadata.title);
    const filename = book.originalFilename ?? file.name;
    if (!title?.trim() || title === filename || title === file.name) {
      bookDoc.metadata.title = getBaseFilename(filename);
    }
    const previous = book.metadata;
    const { kosyncFilename, opds } = previous ?? {};
    // Book Details saves the metadata alone, without the new metaHash.
    const stableHash = getStableMetadataHash(bookDoc.metadata);
    book.metadata = {
      ...bookDoc.metadata,
      ...Object.fromEntries(
        Object.entries(previous ?? {}).filter(([field]) => SERVER_LINK_FIELDS.has(field)),
      ),
      ...(kosyncFilename && { kosyncFilename }),
      ...(stableHash && { stableHash }),
    };
    normalizeMetadataIsbn(book.metadata);
    // A filename-salted metaHash can't be reproduced after import (the
    // original filename is lost), so keep the value stamped at import time.
    if (!isFilenameSalted(book.format) || !book.metaHash) {
      book.metaHash = getMetadataHash(bookDoc.metadata);
    }
    setSeriesFromFile(book, file.name);
    // A catalog's values win over the file's, as they did at the download.
    if (opds) book.metadata = mergeOPDSMetadata(book.metadata, opds);
    if (previous) book.metadata = keepMetadataEdits(previous, book.metadata);

    const primaryLanguage = getPrimaryLanguage(book.metadata.language);
    if (primaryLanguage) {
      book.primaryLanguage = primaryLanguage;
    }
    // Books imported before #6662 have no import-time page count; fill it in.
    book.pageCount = getBookDocPageCount(bookDoc, book.format);

    return true;
  } finally {
    try {
      await bookDoc?.destroy?.();
    } catch {}
    const f = file as ClosableFile;
    if (f && f.close) {
      await f.close();
    }
  }
}

export async function openBookExport(fs: FileSystem, book: Book) {
  const { source, file } = await openBookFileContent(fs, book);
  const filename = `${makeSafeFilename(book.title)}.${book.format.toLowerCase()}`;
  return { source, file, filename, mimeType: file.type || 'application/octet-stream' };
}

export async function exportBook(
  fs: FileSystem,
  book: Book,
  app: Pick<AppService, 'appPlatform' | 'isIOSApp' | 'resolveFilePath' | 'copyFile' | 'saveFile'>,
) {
  const { source, file, filename, mimeType } = await openBookExport(fs, book);
  const content = await file.arrayBuffer();
  // The native save dialog writes the bytes directly. Only iOS shares a file by path.
  if (source.kind === 'url' || (app.appPlatform === 'tauri' && !app.isIOSApp)) {
    return app.saveFile(filename, content, { mimeType });
  }
  let filePath = await app.resolveFilePath(source.path, source.base);
  if (getFilename(filePath) !== filename) {
    await app.copyFile(source.path, source.base, filename, 'Temp');
    filePath = await app.resolveFilePath(filename, 'Temp');
  }
  return app.saveFile(filename, content, { filePath, mimeType });
}
