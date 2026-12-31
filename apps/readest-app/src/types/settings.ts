import type { InkTool } from '@/services/handwriting/model';
import type { BookshelfState } from './bookshelf';
import { CustomTheme } from '@/styles/themes';
import { CustomFont } from '@/styles/fonts';
import { CustomTexture } from '@/styles/textures';
import { HighlightColor, HighlightStyle, UserHighlightColor, ViewSettings } from './book';
import { OPDSCatalog } from './opds';
import { WebSource } from './webSource';
import { ABSServer } from './audiobookshelf';
import type { CustomTranslator, TranslationPrompt } from './translation';
import type { CustomTTSService } from './customTTS';
import type { AISettings } from '@/services/ai/types';
import type { CoverSearchEngine } from '@/services/metadata/coverSearch';
import type { NotebookTab } from '@/store/notebookStore';
import type { DictionarySettings, ImportedDictionary } from '@/services/dictionaries/types';
import type { AnkiProfileSettings } from '@/services/vocabulary/types';

export type ThemeType = 'light' | 'dark' | 'auto';
export type LibraryViewModeType = 'grid' | 'list';
/** Masonry lays grid tiles out at each cover's own height (#8264). */
export type LibraryLayoutType = LibraryViewModeType | 'masonry';
export const LibrarySortByType = {
  Custom: 'custom',
  Title: 'title',
  Author: 'author',
  Updated: 'updated',
  Created: 'created',
  Series: 'series',
  Size: 'size',
  Format: 'format',
  Published: 'published',
  Progress: 'progress',
  Pages: 'pages',
  TimeRemaining: 'timeRemaining',
} as const;

export type LibrarySortByType = (typeof LibrarySortByType)[keyof typeof LibrarySortByType];

/**
 * Secondary sort key. Same options as the primary sort key plus `'none'` which
 * disables the secondary sort. When set to `'none'` and a smart default applies
 * (e.g. groupBy=Author -> series), the resolver in `libraryUtils` substitutes
 * the implicit default at sort time without persisting it. See
 * `resolveEffectiveSecondarySort`.
 */
export type LibrarySecondarySortByType = LibrarySortByType | 'none';

export type LibraryMetadataSortByType = Exclude<
  LibrarySortByType,
  typeof LibrarySortByType.Custom | typeof LibrarySortByType.Size
>;

export interface LibrarySortCriterion {
  by: LibraryMetadataSortByType;
  ascending: boolean;
}

export type LibraryCoverFitType = 'crop' | 'fit';

export const LibraryGroupByType = {
  None: 'none',
  Group: 'group',
  Series: 'series',
  Author: 'author',
  Tag: 'tag',
  Subject: 'subject',
  Status: 'status',
} as const;

/** Groups by a Calibre custom column, named by its lookup name without the `#` (#8706). */
export type CalibreGroupByType = `calibre:${string}`;

export type LibraryGroupByType =
  | (typeof LibraryGroupByType)[keyof typeof LibraryGroupByType]
  | CalibreGroupByType;

export type KOSyncChecksumMethod = 'binary' | 'filename';
export type KOSyncFilenameFormat = 'original' | 'author-title' | 'title-author';
export type KOSyncStrategy = 'prompt' | 'silent' | 'send' | 'receive';

/** How far along the room it has a bar lies: from 0 at the left or top to 1. */
export interface BarPlace {
  x: number;
  y: number;
}

/** The drawing tools stand `upright` on a wide book and lie `flat` on a phone. */
export type DrawingToolsPlaces = Partial<Record<'upright' | 'flat', BarPlace>>;

export interface ReadSettings {
  sideBarWidth: string;
  isSideBarPinned: boolean;
  notebookWidth: string;
  isNotebookPinned: boolean;
  notebookActiveTab: NotebookTab;
  translationProvider: string;
  translateTargetLang: string;
  /**
   * Global Word Lens toggle: auto-download a gloss pack on demand when the
   * pair isn't cached locally. When off, the reader never fetches packs
   * silently; users download them explicitly from the Word Lens sub-page.
   */
  wordLensAutoDownload: boolean;
  highlightStyle: HighlightStyle;
  highlightStyles: Record<HighlightStyle, HighlightColor>;

  customHighlightColors: Record<HighlightColor, string>;
  userHighlightColors: UserHighlightColor[];
  defaultHighlightLabels: Partial<Record<HighlightColor, string>>;
  customTtsHighlightColors: string[];
  customThemes: CustomTheme[];

  /** Ink color and pen width for the handwriting tool, remembered per install. */
  handwritingColor: string;
  handwritingWidth: number;
  /** The drawing tool last used, and the marker's own color and width. */
  handwritingTool: InkTool;
  handwritingMarkerColor: string;
  handwritingMarkerWidth: number;
  /** Where the drawing tools were dragged to on this device. */
  handwritingToolsPlaces?: DrawingToolsPlaces;
}

export interface KOSyncSettings {
  enabled: boolean;
  serverUrl: string;
  username: string;
  userkey: string;
  password?: string;
  deviceId: string;
  deviceName: string;
  checksumMethod: KOSyncChecksumMethod;
  /**
   * The name the File Name checksum hashes for a book without a name of its
   * own (`BookMetadata.kosyncFilename`). Unset means 'original'.
   */
  filenameFormat?: KOSyncFilenameFormat;
  strategy: KOSyncStrategy;
  customHeaders?: Record<string, string>;
  /**
   * Include the book's filename, title and authors in progress uploads, in the
   * optional `metadata` field KOReader 2026.05+ sends when "Send document
   * metadata" is enabled. The official sync server ignores it; custom
   * KOSync-compatible servers may use it to identify what is being read.
   * Off by default, matching KOReader.
   */
  sendMetadata?: boolean;
  /**
   * Accept a self-signed or mismatched TLS certificate from this server on
   * native requests. Unset on settings saved before the option existed, which
   * keep accepting them; see `allowsSelfSignedCert`.
   */
  allowSelfSignedCert?: boolean;
}

export interface BookOrbitSettings {
  enabled: boolean;
  /** Base server origin, e.g. https://books.example.com (no /api/v1/koreader suffix). */
  serverUrl: string;
  username: string;
  userkey: string;
  password?: string;
  /**
   * BookOrbit 3.8+ API key for the audiobook API. When set, it is sent as the
   * bearer instead of signing in with `password`; KOReader sync still uses
   * `username` and `userkey`, which BookOrbit's KOReader routes require.
   */
  apiKey?: string;
  deviceId: string;
  deviceName: string;
  strategy: KOSyncStrategy;
  syncProgress: boolean;
  /** Annotations and bookmarks. */
  syncNotes: boolean;
  syncStats: boolean;
  syncBookStates: boolean;
  syncLibrary?: boolean;
  libraryIds?: number[];
  /** List the audiobooks that have no ebook (#9386). Unset means on. */
  syncAudiobooks?: boolean;
  lastLibrarySyncAt?: number;
  customHeaders?: Record<string, string>;
  /**
   * Manual-sync opt-out (#6029). BookOrbit records a reading log entry per
   * push, so a few hours of reading buries the real sessions under
   * debounce-sized updates. With this off nothing is pushed until the user
   * asks; pulls stay automatic (they add nothing server-side and are what
   * keeps a second device in step). Default ON — settings written before this
   * option existed keep the automatic pushes they already had.
   */
  autoSync?: boolean;
  /**
   * Accept a self-signed or mismatched TLS certificate from this server on
   * native requests. Unset on settings saved before the option existed, which
   * keep accepting them; see `allowsSelfSignedCert`.
   */
  allowSelfSignedCert?: boolean;
}

export interface GrimmorySettings {
  enabled: boolean;
  /** Base server origin, e.g. https://books.example.com (no /api path). */
  serverUrl: string;
  username: string;
  /** Kept to sign in again once the server's refresh token runs out. */
  password: string;
  /**
   * The account this device signed in to with OIDC, used in place of the server
   * and account above. Its tokens are in the keychain and can't be shared, so
   * neither they nor this sync: the devices signed in with a password keep it.
   */
  oidc?: { serverUrl: string; username: string };
  strategy: KOSyncStrategy;
  syncProgress: boolean;
  /** Highlights, notes and bookmarks. */
  syncNotes: boolean;
  syncStats: boolean;
  syncBookStates: boolean;
  /** List the server's libraries on the bookshelf (#10187). */
  syncLibrary?: boolean;
  /** Unset means all of them. */
  libraryIds?: number[];
  lastLibrarySyncAt?: number;
  customHeaders?: Record<string, string>;
  /** Unset means accepted, as for the other servers; see `allowsSelfSignedCert`. */
  allowSelfSignedCert?: boolean;
}

export interface ReadwiseSettings {
  enabled: boolean;
  accessToken: string;
  lastSyncedAt: number;
  /**
   * Send the book cover with pushed highlights (image_url). Optional so
   * settings persisted before this option existed default to enabled.
   */
  includeCoverImage?: boolean;
  /**
   * Advanced: override the Readwise API base URL (e.g. for a self-hosted,
   * Readwise-compatible receiver). When unset or blank, the official
   * `READWISE_API_BASE_URL` is used.
   */
  baseUrl?: string;
}

export interface HardcoverSettings {
  enabled: boolean;
  /** Pasted API token; empty when signed in with OAuth. */
  accessToken: string;
  /** Device-local OAuth session; not synced (short-lived, refresh token rotates). */
  oauth?: { accessToken: string; refreshToken?: string; expiresAt: number };
  lastSyncedAt: number;
  // When true, progress + notes are pushed to Hardcover automatically as the
  // user reads (debounced) instead of only via the reader menu. Default OFF;
  // existing connected users (undefined) stay manual until they opt in.
  autoSync?: boolean;
}

export interface PageboundSettings {
  enabled: boolean;
  /** Display only: the account the session belongs to. */
  email: string;
  /** Firebase refresh token; Pagebound has no API tokens or OAuth. */
  refreshToken: string;
  /** Pagebound's own API token, exchanged from a Firebase id token. */
  apiToken: string;
  lastSyncedAt: number;
  autoSync?: boolean;
}

export interface NeoDBSettings {
  enabled: boolean;
  /** Origin of the NeoDB server, e.g. https://neodb.social. */
  server: string;
  accessToken: string;
  /** Display only: the account the token belongs to. */
  username: string;
  /** The app this device registered on `server` to sign in; absent for a pasted token. */
  client?: { clientId: string; clientSecret: string };
  lastSyncedAt: number;
  autoSync?: boolean;
}

export interface AniListSeriesLink {
  mediaId: number;
  title: string;
  /** The chapter AniList is at, as far as this device knows; finished ones past it still have to go out. */
  progress: number;
}

/** Device-local, links included: nothing of an AniList account goes to Readest's servers. */
export interface AniListSettings {
  enabled: boolean;
  /** Lasts a year and can't be renewed; emptied once AniList refuses it. */
  accessToken: string;
  /** Display only: the account the token belongs to. */
  username: string;
  /** The manga each comic series is linked to, by the series' name. */
  series: Record<string, AniListSeriesLink>;
  lastSyncedAt: number;
}

export interface NotionSettings {
  enabled: boolean;
  /** Notion integration token (`secret_...`). */
  accessToken: string;
  /**
   * Target Notion data source id. The connection form also accepts a database
   * container or a page containing a child database and resolves it before
   * persisting settings.
   */
  databaseId: string;
  lastSyncedAt: number;
  /** Append a chapter heading block before each highlight (default ON). */
  includeChapterHeading?: boolean;
  /** Render each note through `customTemplate` instead of the built-in layout. */
  useCustomTemplate?: boolean;
  /** Nunjucks template rendering one note as Markdown, converted to Notion blocks. */
  customTemplate?: string;
}

/**
 * Writes each book's highlights into a Markdown note in an Obsidian vault
 * folder (#7061). Per device: the folder is a local path, so this slice is
 * not in the synced settings allowlist.
 */
export interface ObsidianSettings {
  enabled: boolean;
  /** Absolute path of the vault folder the book notes go into. */
  folder: string;
}

/**
 * Sort field for the WebDAV browser listing. 'name' reproduces the
 * legacy directories-first/alphabetical default; the date fields drive
 * the "pull up recent books" use case ('created' relies on the server
 * reporting `<creationdate>`, which not all do). 'size' orders files.
 */
export type WebDAVBrowseSortByType = 'name' | 'modified' | 'created' | 'size';

export interface WebDAVSettings {
  enabled: boolean;
  serverUrl: string;
  username: string;
  password: string;
  rootPath: string;
  // Browser sort preference, persisted so a chosen "recent first" order
  // survives across sessions. Both optional: absent => name/ascending,
  // matching the pre-feature default (no migration needed).
  browseSortBy?: WebDAVBrowseSortByType;
  browseSortAscending?: boolean;
  // Sync sub-toggles. WebDAV sync runs as a parallel channel alongside the
  // native cloud sync, KOSync, Readwise, and Hardcover; each sub-toggle
  // gates a category independently so a user can e.g. mirror progress to
  // their own server without uploading book binaries.
  syncProgress?: boolean;
  syncNotes?: boolean;
  syncBooks?: boolean;
  syncFonts?: boolean;
  // When true, "Sync now" re-checks every book instead of only those whose
  // local copy differs from the shared library.json index (the default
  // incremental walk). An escape hatch for drift or a first full sync.
  fullSync?: boolean;
  // Conflict policy — same vocabulary as KOSync so users only learn one.
  strategy?: KOSyncStrategy;
  // Stable per-device id (uuidv4); written into library.json so we can tell
  // which device last touched a given book.
  deviceId?: string;
  // Wall-clock millisecond timestamp of the last successful end-to-end
  // sync, surfaced in the WebDAV settings sub-page.
  lastSyncedAt?: number;
  // Device-local wall-clock millis of when this provider was made the
  // selected cloud sync backend on THIS device. Anchors the mixed-fleet
  // detection probe: any native /api/sync row newer than this means
  // another device is still writing the gated channels.
  providerSelectedAt?: number;
}

/**
 * Google Drive file-sync settings. A second file-sync backend alongside
 * {@link WebDAVSettings}, sharing the same engine, sub-toggles, and strategy
 * vocabulary. Drive has no URL / credentials / root path (it is OAuth + a
 * fixed `/Readest` namespace under the `drive.file` scope), and no BYO client.
 * The OAuth token is NOT stored here — it lives in the OS keychain. `deviceId`
 * and `lastSyncedAt` are device-local (excluded from cross-device restore).
 */
export interface GoogleDriveSettings {
  enabled: boolean;
  /** Connected account's email (or display name), shown in the settings UI. */
  accountLabel?: string;
  syncProgress?: boolean;
  syncNotes?: boolean;
  syncBooks?: boolean;
  syncFonts?: boolean;
  fullSync?: boolean;
  strategy?: KOSyncStrategy;
  deviceId?: string;
  lastSyncedAt?: number;
  /** See {@link WebDAVSettings.providerSelectedAt}. */
  providerSelectedAt?: number;
}

/**
 * S3-compatible object-store file-sync settings — the third file-sync
 * backend alongside {@link WebDAVSettings} and {@link GoogleDriveSettings},
 * sharing the same engine, sub-toggles, and strategy vocabulary. Covers any
 * SigV4 endpoint: Cloudflare R2, AWS S3, MinIO, Backblaze B2. Addressing is
 * path-style (`<endpoint>/<bucket>/<key>`). Credentials live here like
 * WebDAV's (same encrypted cross-device credential-sync semantics).
 */
export interface S3Settings {
  enabled: boolean;
  /** Service endpoint origin, e.g. `https://<account-id>.r2.cloudflarestorage.com`. */
  endpoint: string;
  /** SigV4 region; 'auto' works for R2/MinIO, AWS wants the bucket region. */
  region?: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  syncProgress?: boolean;
  syncNotes?: boolean;
  syncBooks?: boolean;
  syncFonts?: boolean;
  fullSync?: boolean;
  strategy?: KOSyncStrategy;
  deviceId?: string;
  lastSyncedAt?: number;
  /** See {@link WebDAVSettings.providerSelectedAt}. */
  providerSelectedAt?: number;
}

/**
 * Microsoft OneDrive file-sync settings. An OAuth-based file-sync backend
 * alongside {@link GoogleDriveSettings}, storing data in the Graph App Folder
 * (approot). No URL / credentials / root path and no BYO client; the OAuth
 * token lives in the OS keychain (native) or sessionStorage (web), never here.
 * `deviceId`/`lastSyncedAt`/`providerSelectedAt` are device-local.
 */
export interface OneDriveSettings {
  enabled: boolean;
  /** Connected account's userPrincipalName/email, shown in the settings UI. */
  accountLabel?: string;
  syncProgress?: boolean;
  syncNotes?: boolean;
  syncBooks?: boolean;
  syncFonts?: boolean;
  fullSync?: boolean;
  strategy?: KOSyncStrategy;
  deviceId?: string;
  lastSyncedAt?: number;
  /** See {@link WebDAVSettings.providerSelectedAt}. */
  providerSelectedAt?: number;
}

/**
 * Dropbox file-sync settings: an OAuth backend like {@link OneDriveSettings},
 * storing data in the app's App Folder. The token lives in the OS keychain
 * (native) or sessionStorage (web), never here.
 * `deviceId`/`lastSyncedAt`/`providerSelectedAt` are device-local.
 */
export interface DropboxSettings {
  enabled: boolean;
  /** Connected account's email, shown in the settings UI. */
  accountLabel?: string;
  syncProgress?: boolean;
  syncNotes?: boolean;
  syncBooks?: boolean;
  syncFonts?: boolean;
  fullSync?: boolean;
  strategy?: KOSyncStrategy;
  deviceId?: string;
  lastSyncedAt?: number;
  /** See {@link WebDAVSettings.providerSelectedAt}. */
  providerSelectedAt?: number;
}

/**
 * iCloud Drive file-sync settings. Available only in the iOS/macOS Tauri
 * apps: the backend is the app's ubiquity container, synced by the OS. No
 * credentials and no OAuth — the device's iCloud session is the account.
 * `deviceId`/`lastSyncedAt`/`providerSelectedAt` are device-local.
 */
export interface ICloudSettings {
  enabled: boolean;
  syncProgress?: boolean;
  syncNotes?: boolean;
  syncBooks?: boolean;
  syncFonts?: boolean;
  fullSync?: boolean;
  strategy?: KOSyncStrategy;
  deviceId?: string;
  lastSyncedAt?: number;
  /** See {@link WebDAVSettings.providerSelectedAt}. */
  providerSelectedAt?: number;
}

/**
 * Readest Cloud's own library-sync switch. Readest Cloud used to be the
 * derived fallback — "on" whenever no third-party provider was enabled —
 * because exactly one provider could own the library channels. Providers are
 * now independently selectable (#5062), so Readest Cloud needs a flag of its
 * own.
 *
 * `enabled` is DELIBERATELY optional with no default (this slice must never
 * enter `DEFAULT_SYSTEM_SETTINGS`): an absent value falls back to the old
 * derivation, so upgrading users keep exactly the behaviour they had and no
 * migration has to rewrite anyone's settings. It is written only once the user
 * touches a Cloud Sync checkbox.
 *
 * Device-local, like the other providers' `enabled` flags.
 */
export interface ReadestCloudSettings {
  enabled?: boolean;
  /**
   * Device-local wall-clock millis of when this device turned Readest Cloud
   * off. Anchors the mixed-fleet probe: a native /api/sync row newer than this
   * means another device is still writing the channels this one stopped
   * writing. Excluded from cross-device restore.
   */
  disabledAt?: number;
}

/**
 * User-facing sync categories. 'progress' gates the existing book-config
 * (reading progress) sync, 'note' gates annotations, 'book' gates book
 * binaries + metadata, 'dictionary' gates the imported-dictionary replica
 * sync. 'book_data' gates a book's synced data files (downloaded read-aloud
 * audio, later translations). 'credentials' is a meta-toggle that gates the encrypted-credential
 * fields (OPDS username/password, KOSync credentials, Readwise / Hardcover
 * tokens) across whichever replica kinds carry them. Adding a new replica
 * kind extends this union.
 */
export type SyncCategory =
  | 'book'
  | 'progress'
  | 'note'
  | 'book_data'
  | 'dictionary'
  | 'font'
  | 'texture'
  | 'opds_catalog'
  | 'abs_server'
  | 'custom_translator'
  | 'custom_tts'
  | 'settings'
  | 'credentials'
  | 'stats'
  | 'vocabulary';

export const SYNC_CATEGORIES: readonly SyncCategory[] = [
  'book',
  'progress',
  'note',
  'book_data',
  'dictionary',
  'font',
  'texture',
  'opds_catalog',
  'abs_server',
  'custom_translator',
  'custom_tts',
  'settings',
  'stats',
  'vocabulary',
  'credentials',
] as const;

export interface KeyBinding {
  /**
   * `native` = media keys forwarded by the OS bridge; `dom` = keyboard/D-pad keys;
   * `gamepad` = a Web Gamepad API button or stick direction.
   */
  source: 'native' | 'dom' | 'gamepad';
  /** Native key name (e.g. `MediaNext`), DOM `event.code` (e.g. `ArrowLeft`) or gamepad input (`Button12`, `Axis1-`). */
  id: string;
  /** Human-readable label shown in settings. */
  label: string;
  /** DOM modifier state. Optional so persisted single-key bindings remain valid. */
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
  altGraphKey?: boolean;
}

export interface HardwarePageTurnerSettings {
  enabled: boolean;
  bindings: {
    pagePrev: KeyBinding | null;
    pageNext: KeyBinding | null;
    sectionPrev: KeyBinding | null;
    sectionNext: KeyBinding | null;
    /** E-ink full screen refresh (clears ghosting). Optional: absent on settings persisted before the feature existed. */
    refresh?: KeyBinding | null;
  };
}

export interface SystemSettings {
  version: number;
  migrationVersion: number;
  localBooksDir: string;
  customRootDir?: string;
  /**
   * Absolute paths the user has registered as "external library folders" —
   * directories managed by the user (or another reader app, e.g. Duokan,
   * Calibre, Moon+ Reader) that Readest should read in place instead of
   * copying into Books/<hash>/. Each entry must be an absolute path; entries
   * are matched as path-prefix roots when ingesting a file. Device-local
   * (path is meaningful only on this filesystem) and excluded from cloud
   * settings backups via `BACKUP_SETTINGS_BLACKLIST`.
   */
  externalLibraryFolders?: string[];
  /**
   * Absolute paths of the external library folders the user has opted into
   * auto-import for. On library open and whenever the app regains focus,
   * Readest re-scans each of these and imports any newly-added book files.
   * A subset of {@link externalLibraryFolders} (auto-import requires the
   * folder to be read in place). Set per-folder from the Import-from-Folder
   * dialog. Desktop + Android only. Device-local (paths are meaningful only
   * on this filesystem) and excluded from cloud settings backups via
   * `BACKUP_SETTINGS_BLACKLIST`.
   */
  autoImportFolders?: string[];
  /**
   * The subset of {@link autoImportFolders} the user imported with "Import all
   * into library" (flatten). Auto-imported books from those folders go straight
   * to the library root; every other watched folder mirrors its subfolders as
   * groups, matching the dialog's default "Create groups from subfolders" —
   * which is also what a folder watched before this list existed falls back to.
   * Device-local, and excluded from cloud settings backups alongside
   * {@link autoImportFolders}.
   */
  autoImportFlattenFolders?: string[];
  /**
   * The file formats (lower-case extensions) ticked when each of
   * {@link autoImportFolders} was imported, keyed by the folder's path as
   * stored there. Auto-import picks up only these formats; a folder watched
   * before this map existed has no entry and picks up every supported book
   * format. Device-local, and excluded from cloud settings backups alongside
   * {@link autoImportFolders}.
   */
  autoImportFolderFormats?: Record<string, string[]>;
  /**
   * The "File size larger than" threshold (KB) chosen when each of
   * {@link autoImportFolders} was imported, keyed by the folder's path as
   * stored there. Auto-import skips smaller files; a folder watched before this
   * map existed has no entry and falls back to the dialog's default threshold.
   * Device-local, and excluded from cloud settings backups alongside
   * {@link autoImportFolders}.
   */
  autoImportFolderMinSizes?: Record<string, number>;
  /**
   * The groups renamed in the library since each of {@link autoImportFolders}
   * was watched, keyed by the folder's path as stored there, then by the group
   * name its subfolder stands for. Auto-import puts new books in the renamed
   * group instead of bringing the old name back. Device-local, and excluded
   * from cloud settings backups alongside {@link autoImportFolders}.
   */
  autoImportFolderGroups?: Record<string, Record<string, string>>;
  /**
   * How many of the next unread books to keep on this device, keyed by the
   * series' name. Device-local, and excluded from cloud settings backups via
   * `BACKUP_SETTINGS_BLACKLIST`.
   */
  keepOffline?: Record<string, number>;

  keepLogin: boolean;
  alwaysOnTop: boolean;
  openBookInNewWindow: boolean;
  ttsNarrationSkipSeconds?: number;
  autoCheckUpdates: boolean;
  updateChannel: 'stable' | 'nightly';
  screenWakeLock: boolean;
  /** Keep the screen awake only while Read Aloud plays. */
  ttsScreenWakeLock: boolean;
  /** Mobile: open links in books, notes and dictionaries over the reader (#9518). */
  openLinksInApp: boolean;
  /** Show the open book's cover on a foldable's outer screen while unfolded (Android). */
  coverScreenEnabled: boolean;
  /** How much to dim that cover, in percent. */
  coverScreenDim: number;
  /** Show the whole cover, or crop it to fill the outer screen. */
  coverScreenFit: LibraryCoverFitType;
  autohideCursor: boolean;
  screenBrightness: number;
  autoScreenBrightness: boolean;
  swipeBrightnessGesture: boolean;
  hardwarePageTurner: HardwarePageTurnerSettings;
  /**
   * Replay a connected controller's buttons and sticks as key events in the
   * reader. Off is a real need on handhelds whose own remapper (Steam Input on
   * the Steam Deck) already binds those buttons to keys, so every press would
   * otherwise land twice (issue #5979).
   */
  gamepadEnabled: boolean;
  /** Mouse wheel down turns to the previous page in paginated mode (#6439). */
  reverseWheelPaging: boolean;
  /** Hide the e-ink library's Previous/Next buttons; keys still page. */
  hideBookshelfPageButtons: boolean;
  alwaysShowStatusBar: boolean;
  openLastBooks: boolean;
  lastOpenBooks: string[];
  autoImportBooksOnOpen: boolean;
  savedBookCoverForLockScreen: string;
  savedBookCoverForLockScreenPath: string;
  telemetryEnabled: boolean;
  discordRichPresenceEnabled: boolean;
  bookshelves?: BookshelfState;
  libraryViewMode: LibraryLayoutType;
  librarySortBy: LibrarySortByType;
  /**
   * Custom order picked in the View menu. Kept out of `librarySortBy`, which
   * stays a metadata sort: releases before custom order give every shelf with
   * an unknown sort no books, so a downgrade would open on an empty library.
   */
  librarySortCustom?: boolean;
  librarySortAscending: boolean;
  /**
   * Whether the primary sort uses a smart default derived from `libraryGroupBy`.
   * When `true` and grouping by Series, the effective primary sort becomes
   * Series at sort time (the stored `librarySortBy` is left unchanged so users
   * who later turn auto off keep their previous explicit pick). Flipped to
   * `false` the moment the user picks any primary sort in the menu.
   */
  librarySortByAuto: boolean;
  libraryThenSortBy: LibrarySecondarySortByType;
  /** Sort order of the secondary ("Then by") key, independent of `librarySortAscending` (#5119). */
  libraryThenSortAscending: boolean;
  /** Ordered list of unique metadata sort criteria (highest priority first) with per-criterion direction. */
  librarySortOrder?: LibrarySortCriterion[];
  libraryGroupBy: LibraryGroupByType;
  /** Whether the View menu's Group by... and Sort by... sections open expanded (#7893). */
  libraryGroupByExpanded: boolean;
  librarySortByExpanded: boolean;
  libraryCoverFit: LibraryCoverFitType;
  libraryAutoColumns: boolean;
  libraryColumns: number;
  librarySkeuomorphicCovers: boolean;
  /**
   * When true, the library hides real cover images and shows a plain
   * title/author panel instead. Privacy escape hatch for when the shelf is
   * visible to others.
   */
  libraryHideCovers: boolean;
  /** Show the recently-read carousel at the top of the library (issue #3797). */
  libraryRecentShelfEnabled: boolean;
  /**
   * Book Details sits pinned beside the library shelf: a tap shows a book
   * there and a double tap opens it (#7908). Ignored on a window under 840px.
   */
  libraryBookDetailsPinned: boolean;
  /** Width of the pinned Book Details beside the shelf, in px. */
  libraryBookDetailsWidth: number;
  /**
   * Library page background texture, configured independently from the reader
   * background (issue #4743). When any of these is undefined the library
   * inherits the corresponding `globalViewSettings.background*` value, so an
   * existing user's bookshelf looks unchanged until they pick a library
   * texture. Device-local (the texture *selection* never syncs, matching the
   * reader's `backgroundTextureId`); only the imported image binaries sync via
   * the `texture` replica kind. Resolved by `getLibraryViewSettings`.
   */
  libraryBackgroundTextureId?: string;
  libraryBackgroundOpacity?: number;
  libraryBackgroundSize?: string;
  customFonts: CustomFont[];
  /**
   * Absolute paths of folders whose fonts are used where they are, without
   * copying them into Readest. Device-local, and excluded from cloud settings
   * backups via `BACKUP_SETTINGS_BLACKLIST`.
   */
  fontFolders?: string[];
  customTextures: CustomTexture[];
  customDictionaries: ImportedDictionary[];
  dictionarySettings: DictionarySettings;
  /** The card profiles Sync with Anki uses (#7849); Readest's own cards without one. */
  ankiProfiles?: AnkiProfileSettings;
  opdsCatalogs: OPDSCatalog[];
  /** How OPDS feeds lay out their entries: covers, or rows with whole titles (#8127). */
  opdsViewMode: LibraryViewModeType;
  absServers: ABSServer[];
  /** User-configured translation backends; synced as `custom_translator`. */
  customTranslators?: CustomTranslator[];
  /** User translation prompts; synced as `translation_prompt`. */
  translationPrompts?: TranslationPrompt[];
  /** User OpenAI-compatible speech services; synced as `custom_tts`. */
  customTTSServices?: CustomTTSService[];
  /** Saved sites for the "From Web Browser" import (#5775). Device-local. */
  webSources?: WebSource[];
  /** Additional image-search engines for the cover editor. Device-local. */
  coverSearchEngines?: CoverSearchEngine[];
  metadataSeriesCollapsed: boolean;
  metadataOthersCollapsed: boolean;
  metadataDescriptionCollapsed: boolean;
  metadataStatsCollapsed: boolean;
  lastSyncedAtBooks: number;
  /** Books pulled up to lastSyncedAtBooks may not all be in the library yet. */
  booksPullUnfinished?: boolean;
  lastSyncedAtConfigs: number;
  lastSyncedAtNotes: number;

  /**
   * App-lock PIN. When `pinCodeEnabled` is true, the user must enter
   * a 4-digit PIN before the library/reader is rendered on app launch.
   * `pinCodeHash` is `bytesToHex(PBKDF2-SHA256(pin, hexToBytes(pinCodeSalt)))`,
   * never the plaintext PIN. Cleared together with `pinCodeEnabled = false`
   * when the user disables the lock.
   */
  pinCodeEnabled?: boolean;
  pinCodeHash?: string;
  pinCodeSalt?: string;
  /**
   * Mobile-only. When true AND a PIN lock is configured AND the device
   * has enrolled biometrics, the app-lock screen prompts for biometrics
   * (fingerprint / Face ID) first and falls back to the PIN. No effect on
   * desktop/web (no biometric plugin). `undefined` is treated as `false`
   * so existing PIN users are never silently switched to biometric.
   */
  biometricUnlockEnabled?: boolean;

  kosync: KOSyncSettings;
  bookorbit: BookOrbitSettings;
  grimmory: GrimmorySettings;
  readwise: ReadwiseSettings;
  hardcover: HardcoverSettings;
  pagebound: PageboundSettings;
  neodb: NeoDBSettings;
  anilist: AniListSettings;
  notion: NotionSettings;
  obsidian: ObsidianSettings;
  /** Optional by design — see {@link ReadestCloudSettings}. Never defaulted. */
  readestCloud?: ReadestCloudSettings;
  webdav: WebDAVSettings;
  googleDrive: GoogleDriveSettings;
  s3: S3Settings;
  onedrive: OneDriveSettings;
  icloud: ICloudSettings;
  dropbox: DropboxSettings;

  aiSettings: AISettings;
  /**
   * Per-device id used as the deviceId portion of every HLC this device
   * mints. Lazy-generated on first sync init via uuidv4 (mirrors
   * kosync.deviceId). Independent from kosync — the two services have
   * distinct identifier semantics and rotation policies.
   */
  replicaDeviceId?: string;
  /**
   * iOS only: copy of the device-bound keychain anchor. When it differs from
   * the keychain, settings.json came from another device and the sync device
   * IDs above are replaced (#7558).
   */
  deviceAnchor?: string;
  /**
   * Per-kind cursor for replica sync. Stores the HLC string of the last
   * pulled row per kind. Absent kinds pull from the beginning.
   */
  lastSyncedAtReplicas?: Record<string, string>;
  /**
   * Per-category sync toggles. Missing keys default to ON. The
   * 'progress' category gates the existing book-config (reading
   * progress) sync; 'note' gates annotation sync; 'book' gates book
   * binary + metadata sync; 'dictionary' gates the imported-dictionary
   * replica sync. Future replica kinds add new SyncCategory members.
   */
  syncCategories?: Partial<Record<SyncCategory, boolean>>;

  // Global read settings that apply to the reader page
  globalReadSettings: ReadSettings;
  // Global view settings that apply to all books, and can be overridden by book-specific view settings
  globalViewSettings: ViewSettings;
}
