import { SystemSettings } from './settings';
import type { RssFeed } from '@/types/rss';
import { Book, BookConfig, BookContent, ImportBookOptions, ViewSettings } from './book';
import { BookMetadata } from '@/libs/document';
import type { BookNav } from '@/services/nav';
import { ProgressHandler } from '@/utils/transfer';
import { CustomFont, CustomFontInfo } from '@/styles/fonts';
import { CustomTextureInfo } from '@/styles/textures';
import { DatabaseOpts, DatabaseService } from './database';
import { SchemaType } from '@/services/database/migrate';
import type { ImportedDictionary } from '@/services/dictionaries/types';
import type { ImportDictionariesResult } from '@/services/dictionaries/dictionaryService';
import type { SelectedFile } from '@/hooks/useFileSelector';

export type AppPlatform = 'web' | 'tauri' | 'node';
export type OsPlatform = 'android' | 'ios' | 'macos' | 'windows' | 'linux' | 'unknown';
// biome-ignore format: keep the union members compact on a single line
export type BaseDir = | 'Books' | 'Settings' | 'Data' | 'Fonts' | 'Images' | 'Dictionaries' | 'Log' | 'Cache' | 'Temp' | 'None';
export type DeleteAction = 'cloud' | 'local' | 'both' | 'purge';
export type SelectDirectoryMode = 'read' | 'write';
export type DistChannel = 'readest' | 'playstore' | 'appstore' | 'unknown';

export interface DictionaryImportProgress {
  stage: string;
  completed: number;
  total?: number;
}

export type DictionaryImportProgressHandler = (progress: DictionaryImportProgress) => void;

export type ResolvedPath = {
  baseDir: number;
  basePrefix: () => Promise<string>;
  fp: string;
  base: BaseDir;
};

export type FileItem = {
  path: string;
  size: number;
  /** The file a link leads to, when links are followed. */
  target?: string;
};

export type FileInfo = {
  isFile: boolean;
  isDirectory: boolean;
  size: number;
  mtime: Date | null;
  atime: Date | null;
  birthtime: Date | null;
};

export type NativeTouchEventType = {
  type: 'touchstart' | 'touchmove' | 'touchcancel' | 'touchend';
  pointerId: number;
  x: number;
  y: number;
  pressure: number;
  pointerCount: number;
  timestamp: number;
};

export interface FileSystem {
  resolvePath(path: string, base: BaseDir): ResolvedPath;
  getURL(path: string): string;
  getBlobURL(path: string, base: BaseDir): Promise<string>;
  getImageURL(path: string): Promise<string>;
  /** Returns a File whose name is the resolved basename, not the input path or URI. */
  openFile(path: string, base: BaseDir, filename?: string, fetcher?: typeof fetch): Promise<File>;
  copyFile(srcPath: string, srcBase: BaseDir, dstPath: string, dstBase: BaseDir): Promise<void>;
  readFile(path: string, base: BaseDir, mode: 'text' | 'binary'): Promise<string | ArrayBuffer>;
  /**
   * `atomic` (text, in the native app) replaces the file through a synced temp
   * file, so a crash or power cut leaves the old content or the new one, never
   * an empty file (#8714). `remakeDir` makes the file's folder again when that
   * fails, for one that another window may have removed.
   */
  writeFile(
    path: string,
    base: BaseDir,
    content: string | ArrayBuffer | File,
    options?: { atomic?: boolean; remakeDir?: boolean },
  ): Promise<void>;
  removeFile(path: string, base: BaseDir): Promise<void>;
  readDir(
    path: string,
    base: BaseDir,
    extensions?: string[],
    followLinks?: boolean,
  ): Promise<FileItem[]>;
  findFileByExtension?(path: string, base: BaseDir, extension: string): Promise<string | undefined>;
  createDir(path: string, base: BaseDir, recursive?: boolean): Promise<void>;
  removeDir(path: string, base: BaseDir, recursive?: boolean): Promise<void>;
  exists(path: string, base: BaseDir): Promise<boolean>;
  stats(path: string, base: BaseDir): Promise<FileInfo>;
  getPrefix(base: BaseDir): Promise<string>;
}

export interface SaveLibraryBooksOptions {
  /**
   * Overwrite `library.json` with exactly the given set, allowing it to shrink.
   * Reserved for deliberate, authoritative rewrites (tombstone GC, explicit
   * "clear library", account reset). Routine saves must NOT set this — the
   * default merge-floor protects against silently dropping books on disk.
   */
  replace?: boolean;
  /**
   * Save the given rows as they are, also over newer changes on disk. For a
   * restored backup, whose files have replaced those on disk already.
   */
  overwrite?: boolean;
  /**
   * Reject when Android storage permission is denied instead of only logging.
   * Use when subsequent state changes depend on this write having completed.
   */
  throwOnFailure?: boolean;
  /**
   * Books this save only records reading for. Every page turn stamps their
   * rows, which says nothing about a delete made in another window or tab
   * since: one deleted on disk stays deleted, and is reported.
   */
  reading?: { hashes: ReadonlySet<string>; onDeleted: (tombstone: Book) => void };
}

export interface AppService {
  osPlatform: OsPlatform;
  appPlatform: AppPlatform;
  hasTrafficLight: boolean;
  hasWindow: boolean;
  hasWindowBar: boolean;
  hasContextMenu: boolean;
  hasRoundedWindow: boolean;
  hasSafeAreaInset: boolean;
  hasHaptics: boolean;
  hasUpdater: boolean;
  hasOrientationLock: boolean;
  hasScreenBrightness: boolean;
  /** Readest draws what the sleeping device shows: the last book's cover, if asked to (Kobo). */
  hasSleepCover: boolean;
  /** True when a hardware ambient light sensor can drive Ambient Mode. */
  hasAmbientLightSensor: boolean;
  hasIAP: boolean;
  isMobile: boolean;
  isAppDataSandbox: boolean;
  isMobileApp: boolean;
  isAndroidApp: boolean;
  isIOSApp: boolean;
  isMacOSApp: boolean;
  isLinuxApp: boolean;
  isWindowsApp: boolean;
  isPortableApp: boolean;
  isDesktopApp: boolean;
  isAppImage: boolean;
  isEink: boolean;
  canCustomizeRootDir: boolean;
  canReadExternalDir: boolean;
  supportsCoverThumbnailOptimization: boolean;
  /** A cover shows as its thumbnail only, never at full size (Readest Lite). */
  coverThumbnailsOnly: boolean;
  supportsCanvasContext2DFilter: boolean;
  supportsViewTransitionsAPI: boolean;
  supportsViewTransitionGroup: boolean;
  distChannel: DistChannel;
  storefrontRegionCode: string | null;
  isOnlineCatalogsAccessible: boolean;
  /** False when the runtime has no browser to open a link or a provider's sign-in page in. */
  isBrowserSupported: boolean;
  /** False on a device without a keyboard, its own or the system's: Readest shows one. */
  hasKeyboard: boolean;

  /**
   * The configured library root when it turned out to be unreachable this
   * session (deleted, unplugged, or sandbox-denied); null when the root is
   * fine. Set during `init` so the UI can name the folder in an error instead
   * of failing silently. The setting itself is left untouched, so a drive that
   * comes back is picked up on the next launch.
   */
  unavailableRootDir: string | null;

  init(): Promise<void>;
  /** Probe the configured library root. Resolves false instead of throwing. */
  isRootDirUsable(): Promise<boolean>;
  openFile(path: string, base: BaseDir): Promise<File>;
  copyFile(srcPath: string, srcBase: BaseDir, dstPath: string, dstBase: BaseDir): Promise<void>;
  readFile(path: string, base: BaseDir, mode: 'text' | 'binary'): Promise<string | ArrayBuffer>;
  /** `options` as in FileSystem. */
  writeFile(
    path: string,
    base: BaseDir,
    content: string | ArrayBuffer | File,
    options?: { atomic?: boolean },
  ): Promise<void>;
  createDir(path: string, base: BaseDir, recursive?: boolean): Promise<void>;
  deleteFile(path: string, base: BaseDir): Promise<void>;
  deleteDir(path: string, base: BaseDir, recursive?: boolean): Promise<void>;
  exists(path: string, base: BaseDir): Promise<boolean>;
  isDirectory(path: string, base: BaseDir): Promise<boolean>;
  stats(path: string, base: BaseDir): Promise<FileInfo>;
  getImageURL(path: string): Promise<string>;

  setCustomRootDir(customRootDir: string): Promise<void>;
  resolveFilePath(path: string, base: BaseDir): Promise<string>;
  getCachedImageUrl(pathOrUrl: string): Promise<string>;
  selectDirectory(mode: SelectDirectoryMode): Promise<string>;
  selectFiles(name: string, extensions: string[]): Promise<string[]>;
  /** `followLinks` also lists the fonts that links lead to, and allows reading them. */
  readDirectory(
    path: string,
    base: BaseDir,
    extensions?: string[],
    followLinks?: boolean,
  ): Promise<FileItem[]>;
  /**
   * Best-effort: extend the Tauri `fs_scope` and `asset_protocol_scope`
   * to cover the given paths. No-op on web. Used after a directory or
   * file path is recovered from somewhere other than the native picker
   * (e.g. localStorage of the last-used import folder), since the
   * dialog plugin only auto-allows `fs_scope` for paths it returned in
   * the current session.
   */
  allowPathsInScopes?(paths: string[], isDirectory: boolean): Promise<void>;
  // Pass `null` for `content` when `options.filePath` already points to the
  // file on disk you want to save/share — the native share path reads it
  // directly instead of buffering an in-memory copy.
  saveFile(
    filename: string,
    content: string | ArrayBuffer | null,
    options?: {
      filePath?: string;
      mimeType?: string;
      share?: boolean;
      // Anchor point for the macOS / iPad share sheet. Coordinates are in
      // CSS pixels of the WebView; the sharekit plugin maps them onto the
      // native NSView. Without this, NSSharingServicePicker defaults to
      // (0,0) of the WebView and pops at the top-left of the window.
      sharePosition?: { x: number; y: number; preferredEdge?: 'top' | 'bottom' | 'left' | 'right' };
    },
  ): Promise<boolean>;
  // Save an image into the system photo gallery (Android MediaStore). Returns
  // false on platforms without a gallery (web/desktop) or on failure.
  saveImageToGallery(filename: string, content: ArrayBuffer, mimeType: string): Promise<boolean>;

  getDefaultViewSettings(): ViewSettings;
  loadSettings(): Promise<SystemSettings>;
  saveSettings(settings: SystemSettings): Promise<void>;
  importFont(file?: string | File): Promise<CustomFontInfo | null>;
  deleteFont(font: CustomFont): Promise<void>;
  importImage(file?: string | File): Promise<CustomTextureInfo | null>;
  deleteImage(texture: CustomTextureInfo): Promise<void>;
  importDictionaries(
    files: SelectedFile[],
    existingDictionaries?: ImportedDictionary[],
    onProgress?: DictionaryImportProgressHandler,
  ): Promise<ImportDictionariesResult>;
  deleteDictionary(dict: ImportedDictionary): Promise<void>;
  importBook(file: string | File, books: Book[], options?: ImportBookOptions): Promise<Book | null>;
  refreshBookMetadata(book: Book): Promise<boolean>;
  extractBookCover(book: Book): Promise<Blob | null>;
  deleteBook(book: Book, deleteAction: DeleteAction): Promise<void>;
  uploadBook(book: Book, onProgress?: ProgressHandler): Promise<void>;
  uploadBookCover(book: Book, onProgress?: ProgressHandler): Promise<void>;
  downloadBook(
    book: Book,
    onlyCover?: boolean,
    redownload?: boolean,
    onProgress?: ProgressHandler,
  ): Promise<void>;
  uploadFileToCloud(
    lfp: string,
    cfp: string,
    base: BaseDir,
    handleProgress: ProgressHandler,
    hash: string,
    temp?: boolean,
    media?: string,
  ): Promise<string | undefined>;
  uploadReplicaFile(
    kind: string,
    replicaId: string,
    filename: string,
    lfp: string,
    base: BaseDir,
    onProgress: ProgressHandler,
  ): Promise<void>;
  downloadReplicaFile(
    kind: string,
    replicaId: string,
    filename: string,
    lfp: string,
    base: BaseDir,
    onProgress?: ProgressHandler,
  ): Promise<void>;
  deleteReplicaBundle(kind: string, replicaId: string, filenames: string[]): Promise<void>;
  downloadBookCovers(books: Book[], redownload?: boolean): Promise<void>;
  exportBook(book: Book): Promise<boolean>;
  isBookAvailable(book: Book): Promise<boolean>;
  getBookFileSize(book: Book): Promise<number | null>;
  loadBookConfig(book: Book, settings: SystemSettings): Promise<BookConfig>;
  fetchBookDetails(book: Book): Promise<BookMetadata>;
  saveBookConfig(book: Book, config: BookConfig, settings?: SystemSettings): Promise<void>;
  loadBookNav(book: Book): Promise<BookNav | null>;
  saveBookNav(book: Book, nav: BookNav): Promise<void>;
  getBookFileStamp(book: Book, opened?: File): Promise<string | null>;
  loadBookCache(book: Book, name: string, fileStamp: string): Promise<string | null>;
  saveBookCache(book: Book, name: string, data: string, fileStamp: string): Promise<void>;
  loadBookContent(book: Book): Promise<BookContent>;
  resolveNativeBookFilePath(book: Book): Promise<string | null>;
  loadFeeds(): Promise<RssFeed[]>;
  saveFeeds(feeds: RssFeed[]): Promise<void>;
  loadLibraryBooks(): Promise<Book[]>;
  requestCoverThumbnail(book: Book): void;
  getCoverThumbnailUrl(book: Book): string | null;
  retryLibrarySave?: boolean;
  saveLibraryBooks(books: Book[], options?: SaveLibraryBooksOptions): Promise<void>;
  getCoverImageUrl(book: Book): string;
  getCoverImageBlobUrl(book: Book): Promise<string>;
  generateCoverImageUrl(book: Book): Promise<string>;
  updateCoverImage(book: Book, imageUrl?: string, imageFile?: string): Promise<void>;
  computeCoverHash(book: Book): Promise<string | null>;
  ask(message: string): Promise<boolean>;
  openDatabase(
    schema: SchemaType,
    path: string,
    base: BaseDir,
    opts?: DatabaseOpts,
  ): Promise<DatabaseService>;
  installDatabase(path: string, base: BaseDir, source: File): Promise<void>;
  databaseExists(path: string, base: BaseDir): Promise<boolean>;
  deleteDatabase(path: string, base: BaseDir): Promise<void>;
}
