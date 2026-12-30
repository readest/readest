import type { TTSPacks } from '@/utils/ttsPacks';
import type { InkMeta, InkStroke } from '@/services/handwriting/model';
import { BookMetadata } from '@/libs/document';
import { TTSHighlightOptions, type TTSRoles } from '@/services/tts/types';
import { TTSHighlightGranularity } from '@/services/tts/types';
import { TTSMediaMetadataMode } from '@/services/tts/types';
import { TTSPlayerStyle } from '@/services/tts/types';
import type { AnnotationLinkType } from '@/utils/deeplink';
import { AnnotationToolbarItem, AnnotationToolType } from './annotator';

export type BookFormat =
  | 'EPUB'
  | 'PDF'
  | 'MOBI'
  | 'AZW'
  | 'AZW3'
  | 'CBZ'
  | 'FB2'
  | 'FBZ'
  | 'TXT'
  | 'MD'
  // A zip of one Markdown file and its images: a TextPack, or a plain .zip (#8341)
  | 'TEXTBUNDLE'
  | 'HTML'
  // Streaming audiobook from an Audiobookshelf server; filePath is abs://<serverId>/<itemId>
  | 'ABS'
  // Streaming audiobook from an OPDS catalog; filePath is opdsaudio://<encoded entry> (#6224)
  | 'OPDSAUDIO'
  // Streaming audiobook from BookOrbit's audiobook API; filePath is bookorbit://<bookId> (#6224)
  | 'BOOKORBIT'
  // An audiobook imported from an M4B file and stored on the device (#9153)
  | 'M4B';
// A `form` note is the answer in one of the book's own form fields (see
// app/reader/utils/formFields); it is listed nowhere.
export type BookNoteType = 'bookmark' | 'annotation' | 'excerpt' | 'notebook' | 'ink' | 'form';
export type ReadingStatus = 'unread' | 'reading' | 'finished' | 'abandoned';
export type HighlightStyle = 'highlight' | 'underline' | 'squiggly';
// Predefined highlight colors, can be extended with custom hex colors
export type HighlightColor = 'red' | 'yellow' | 'green' | 'blue' | 'violet' | string;
export const DEFAULT_HIGHLIGHT_COLORS = ['red', 'yellow', 'green', 'blue', 'violet'] as const;
export type DefaultHighlightColor = (typeof DEFAULT_HIGHLIGHT_COLORS)[number];
// A user-added highlight color with optional label
export interface UserHighlightColor {
  hex: string;
  label?: string;
}
export type ReadingRulerColor = 'transparent' | 'yellow' | 'green' | 'blue' | 'rose';

export interface ParagraphModeConfig {
  enabled: boolean;
}

export type ImageViewerGesture = 'tap' | 'longPress';

export const FIXED_LAYOUT_FORMATS: Set<BookFormat> = new Set(['PDF', 'CBZ']);

/**
 * Lookup tables built from a Book[] for O(1) hash and metaHash queries during
 * batch import. Mutated in place by importBook so subsequent files in the
 * same batch see books added by earlier files. Defined here (rather than in
 * services/bookService) so the AppService interface in types/system can
 * reference it without an inline `import(...)` type.
 */
export interface BookLookupIndex {
  byHash: Map<string, Book>;
  byMetaKey: Map<string, Book[]>; // key = `${metaHash}:${format}`
  // Fallback for books whose metaHash moves with every export of the same file
  // (calibre re-mints dc:identifier, issue #5959). key =
  // `${getStableMetadataHash(metadata)}:${format}`, and only books that carry a
  // volatile identifier appear here.
  byStableKey: Map<string, Book[]>;
  // Maps normalized absolute source path -> Book for in-place imports.
  // Lets the importer recognize "I already have this exact file" without
  // having to open, parse, and hash it again. Only books with a non-empty
  // `filePath` and `!deletedAt` are indexed. The key is produced by
  // `normalizeFilePathForIndex` so callers must use the same helper to
  // probe; importBook handles that internally.
  byFilePath: Map<string, Book>;
}

/**
 * User-facing options for AppService.importBook. The bookService implementation
 * extends this with required callbacks (saveBookConfig / generateCoverImageUrl)
 * that are bound by the AppService instance.
 */
export interface ImportBookOptions {
  /** Whether to copy the file into the Books directory. Defaults to true. */
  saveBook?: boolean;
  /** Whether to extract and save a cover image. Defaults to true. */
  saveCover?: boolean;
  /** Whether to overwrite an existing file at the same path. Defaults to false. */
  overwrite?: boolean;
  /** Whether the import is transient (not stored long-term). Defaults to false. */
  transient?: boolean;
  /**
   * If true, do NOT copy the source file into Books/<hash>/. Instead, persist
   * an absolute filePath on the Book and let isBookAvailable / loadBookContent
   * fall back to it. The caller is responsible for verifying the source is
   * already inside the user's chosen library root (customRootDir) so that the
   * file remains stable across launches. Sidecar files (cover.png, config.json,
   * nav.json) are still written to Books/<hash>/ as usual. Defaults to false.
   */
  inPlace?: boolean;
  /** Pre-built lookup index for O(1) dedup during batch imports. */
  lookupIndex?: BookLookupIndex;
  /**
   * Collects the rows the import deletes: the old copy a newer file replaced
   * and merged duplicates. Save them with the returned book, as the store can
   * hold other rows than `books` by the time the import is done.
   */
  retired?: Book[];
  /** Collect obsolete directories for removal after the caller saves the new library rows. */
  retireAfterSave?: string[];
  /** Notes a new book starts with, such as those of the books it was merged from. */
  booknotes?: BookNote[];
  /**
   * The row in `books` this file is a newer version of, whatever its own title and
   * identifiers say. The book keeps its details and its reading status.
   */
  replaces?: Book;
}

export interface Book {
  // if Book is a remote book we just lazy load the book content via url
  url?: string;
  // if Book is a transient local book we can load the book content via filePath
  filePath?: string;
  // Other on-disk paths that resolved to this same book — a watched folder
  // holding the same file twice under different names, or a copy left behind
  // after a rename. Only `filePath` is ever read from; these are remembered so
  // the auto-import scan doesn't treat a known duplicate as a new file on every
  // pass. Device-local like `filePath`: never published to peers.
  altFilePaths?: string[];
  // Partial md5 hash of the book file, used as the unique identifier
  hash: string;
  // Metadata md5 hash, used to aggregate different versions of the same book
  metaHash?: string;
  format: BookFormat;
  title: string; // editable title, defaulting to the filename stem for PDFs
  originalFilename?: string; // original import basename, including the extension
  sourceTitle?: string; // parsed when the book is imported and used to locate the file
  author: string;
  group?: string; // deprecated in favor of groupId and groupName
  groupId?: string;
  groupName?: string;
  // Field-level LWW timestamp for group membership (groupId + groupName), so an
  // unrelated row bump cannot clobber a grouping edit. The row's updatedAt is
  // stamped by things that have nothing to do with groups -- most notably
  // `cloudService.uploadBook`, which bumps it on every UPLOAD -- so whole-row
  // LWW let a peer holding a never-grouped copy win and erase the group for the
  // whole fleet (#5911). Mirrors readingStatusUpdatedAt / coverUpdatedAt /
  // metadataUpdatedAt.
  groupUpdatedAt?: number | null;
  tags?: string[];
  coverImageUrl?: string | null;
  // Partial MD5 of the local cover.png. Content-addressed cover-change signal:
  // a peer re-downloads the cover iff its synced value differs from the local
  // one (issue #4544). Invariant: coverHash === partialMD5(cover.png).
  coverHash?: string | null;

  createdAt: number;
  updatedAt: number;
  deletedAt?: number | null;
  /**
   * Positive authorization to delete this book's directory from third-party
   * file-sync providers. Must equal the current `deletedAt` tombstone; a plain
   * tombstone hides the library row but preserves provider bytes (#5695).
   */
  fileSyncDeletionRequestedAt?: number | null;

  uploadedAt?: number | null;
  downloadedAt?: number | null;
  coverDownloadedAt?: number | null;
  // Field-level LWW timestamp for the cover, so a page-turn that wins whole-row
  // LWW on updatedAt cannot clobber a cover edit (mirrors readingStatusUpdatedAt).
  coverUpdatedAt?: number | null;
  syncedAt?: number | null;

  lastUpdated?: number; // deprecated in favor of updatedAt
  progress?: [number, number] | null; // Add progress field: [current, total], 1-based page number
  readingStatus?: ReadingStatus;
  readingStatusUpdatedAt?: number; // ms; bumped only when readingStatus changes
  primaryLanguage?: string;
  // The book carries its own recorded narration (EPUB 3 Media Overlays), so the
  // library can badge it without opening the file. Derived from the file on
  // every import, like `format` — not user data, so it needs no LWW timestamp.
  hasNarration?: boolean;
  // The page total the reader will lay out, counted from the file at import so
  // an unopened book can show and sort by it (#6662). Like `hasNarration`, it is
  // re-derived on every import; once opened, `progress[1]` holds the same total.
  pageCount?: number;
  duration?: number; // total audio length in seconds (ABS audiobooks)
  // Marks this ABS stub as a podcast show or ebook rather than an audiobook.
  // Audio books remain unmarked (absMediaType undefined).
  absMediaType?: 'podcast' | 'ebook';
  // Episode count for an ABS podcast show stub. Drives the library grid's
  // episode-count badge and lets reconcileAbsBooks detect a new episode as a
  // change even though title/author/duration are otherwise unchanged.
  episodeCount?: number;
  // When this device finished downloading an ABS stub's media for offline use
  // (audio tracks, or an ebook-only item's file). Device-local like
  // `downloadedAt`: the files exist only here, so it never syncs.
  absDownloadedAt?: number | null;

  metadata?: BookMetadata;
  // Field-level LWW timestamp for the metadata group (title, author, tags,
  // metadata), so a page-turn that wins whole-row LWW on updatedAt cannot
  // clobber a metadata edit (mirrors readingStatusUpdatedAt / coverUpdatedAt).
  metadataUpdatedAt?: number | null;
}

export interface BookGroupType {
  id: string;
  name: string;
}

export interface PageInfo {
  current: number;
  next?: number;
  total: number;
}

// Remaining time of the book in minutes
export interface TimeInfo {
  section: number;
  total: number;
}

/**
 * One image attached to a note (M1, local only until M3 wires cloud sync).
 * The file itself lives under `Images/note-images/<contentId>/<filename>`
 * (see services/noteImages.ts); the note text only carries a
 * `![](attachment:<id>)` reference, never the image bytes and never a
 * `blob:` / `data:` URL — both are per-session and would not survive a
 * restart, and `data:` URLs are stripped at render time (see
 * app/reader/utils/noteMarkdown.ts).
 */
export interface NoteImageAttachment {
  /** Per-note reference key, used by `![](attachment:<id>)` in the note text. */
  id: string;
  /** Content-addressed dedup key: `md5(partialMD5 | byteSize | filename)`,
   * the same recipe as texture imports (services/imageService.ts). */
  contentId: string;
  filename: string;
  mimeType: string;
  byteSize: number;
  width?: number;
  height?: number;
  /** Defaults to the filename; shown where the image cannot be displayed. */
  alt?: string;
  /** Fetchable cloud URL, filled in by M3 sync; absent until then, which is
   * how the UI knows an image is local-only ("仅本机"). */
  remoteUrl?: string;
  createdAt: number;
}

export interface BookNote {
  bookHash?: string;
  metaHash?: string;
  id: string;
  type: BookNoteType;
  cfi: string; // Canonicalized CFI for the note location
  xpointer0?: string | null; // Start XPointer for the note location
  xpointer1?: string | null; // End XPointer for the note location
  page?: number;
  text?: string;
  style?: HighlightStyle;
  color?: HighlightColor;
  note: string;
  /**
   * If true, this annotation should be applied to every occurrence of `text`
   * within the same section (chapter/spine item), in addition to the original
   * range identified by `cfi`. Defaults to false / undefined (single-range).
   * Only meaningful for annotations that have a `text` value; ignored for
   * bookmarks and excerpts, and for fixed-layout formats (e.g. PDF).
   */
  global?: boolean;
  /**
   * Handwriting of an `ink` note: strokes pinned to the content at `cfi` (a
   * reflowable book) or drawn on the page at `cfi` (fixed layout). See
   * services/handwriting.
   */
  ink?: InkStroke[];
  /** What an `ink` note keeps to merge with other devices' strokes. */
  inkMeta?: InkMeta;
  /**
   * Images attached to this note (M1). The files live under
   * `Images/note-images/<contentId>/`; the note text only carries
   * `![](attachment:<id>)` references. See services/noteImages.ts.
   * Local-only until M3 wires cloud sync: an attachment without a
   * `remoteUrl` exists on this device only.
   */
  attachments?: NoteImageAttachment[];
  /**
   * Where a CrossPoint reader anchors this highlight, the way `xpointer0` is
   * KOReader's. Set on a clipping a reader synced, or by a Readest app for a
   * highlight in an EPUB. See utils/crosspointClipping.
   */
  crosspoint?: CrossPointAnchor | null;

  createdAt: number;
  updatedAt: number;
  deletedAt?: number | null;
}

/**
 * A CrossPoint clipping's position: its spine index and the [start, end) code
 * points it covers in that section's text. The firmware's own clippings also
 * carry its layout hints (pages, words, paragraph, chapter title), kept as
 * sent so the reader gets them back unchanged.
 */
export interface CrossPointAnchor {
  spine: number;
  start_offset?: number;
  end_offset?: number;
  [hint: string]: unknown;
}

export interface BooknoteGroup {
  id: number;
  href: string;
  label: string;
  booknotes: BookNote[];
}

export type WritingMode = 'auto' | 'horizontal-tb' | 'horizontal-rl' | 'vertical-rl';

export interface BookLayout {
  marginTopPx: number;
  marginBottomPx: number;
  marginLeftPx: number;
  marginRightPx: number;
  marginPx?: number; // deprecated
  compactMarginTopPx: number;
  compactMarginBottomPx: number;
  compactMarginLeftPx: number;
  compactMarginRightPx: number;
  compactMarginPx?: number; // deprecated
  gapPercent: number;
  /* Centre gap of a two-column spread in px; 0 derives it from the margins
     and gapPercent as before. */
  columnGapPx: number;
  /* iPhone Duo, inner display in landscape: show two pages, one on each side
     of the hinge (true), or a single page (false). Ignored in other poses. */
  duoBookMode: boolean;
  scrolled: boolean;
  scrolledDirection: 'vertical' | 'horizontal';
  webtoonMode: boolean;
  trimComicMargins: boolean;
  /* Comics only: show a wide page one half at a time (#9233). */
  splitWidePages: boolean;
  /* Comics only: turn through the panels of each page (#9249). */
  panelView: boolean;
  /* Fixed-layout only: freeze the horizontal pan offset of a zoomed page so it
     can't drift sideways out of alignment while scrolling (#5976). */
  lockHorizontalPan: boolean;
  noContinuousScroll: boolean;
  disableClick: boolean;
  disableSwipe: boolean;
  disablePullDownToBookmark: boolean;
  fullscreenClickArea: boolean;
  swapClickArea: boolean;
  disableDoubleClick: boolean;
  /* What opens the image viewer on an image (#7145). Set per book; unset means
     long press in fixed-layout books and tap in the others. */
  imageViewerGesture?: ImageViewerGesture;
  volumeKeysToFlip: boolean;
  maxColumnCount: number;
  maxInlineSize: number;
  maxBlockSize: number;
  writingMode: WritingMode;
  vertical: boolean;
  rtl: boolean;
  scrollingOverlap: number;
  allowScript: boolean;
  hideScrollbar: boolean;
  /* Auto Scroll (#4998) speed as a percentage; 100 = AUTO_SCROLL_BASE_PX_PER_SEC. */
  autoScrollSpeed: number;
  /* True when a session was still running as the book was closed, so reopening
     the book resumes it (#5631). Per book: written with the global write
     skipped, and cleared by any explicit stop. */
  autoScrollRunning: boolean;
}

/** A part of a page, by how far in from each edge it is, as fractions of the page. */
export interface PageInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** The area of every page of a PDF to read, chosen by the reader (#4021). The insets are
 *  those of pages at an even index; with `mirror`, pages at an odd index swap left and right,
 *  as the binding of a scanned book alternates sides. */
export interface PDFCrop extends PageInsets {
  enabled: boolean;
  mirror: boolean;
}

export interface BookStyle {
  zoomLevel: number;
  paragraphMargin: number;
  lineHeight: number;
  wordSpacing: number;
  letterSpacing: number;
  textIndent: number;
  fullJustification: boolean;
  hyphenation: boolean;
  /* Hide runs of <br> and blank paragraphs. Set per book. */
  removeBlankLines: boolean;
  theme: string;
  backgroundTextureId: string;
  backgroundOpacity: number;
  backgroundSize: string;
  highlightOpacity: number;
  codeHighlighting: boolean;
  codeLanguage: string;
  dialogueHighlight: boolean;
  dialogueHighlightCustomColor: boolean;
  dialogueHighlightColor: string;
  dialogueHighlightCustomTextColor: boolean;
  dialogueHighlightTextColor: string;
  dialogueHighlightItalic: boolean;
  dialogueHighlightWeight: 'normal' | 'slightly-heavier' | 'bold';
  userStylesheet: string;
  userUIStylesheet: string;
  // When a book's own stylesheets were last applied: the clock they sync on (#8245).
  userStylesheetsUpdatedAt?: number;

  overrideFont: boolean;
  overrideLayout: boolean;
  overrideColor: boolean;
  useBookLayout: boolean;

  // fixed-layout specific
  zoomMode: 'fit-page' | 'fit-width' | 'fit-height' | 'original-size' | 'custom';
  // The fit in vertical scrolling, which `zoomMode` never applied to (#9247).
  scrolledZoomMode: 'fit-page' | 'fit-width';
  spreadMode: 'auto' | 'none';
  keepCoverSpread: boolean;
  invertImgColorInDark: boolean;
  transparentImageBackground: boolean;
  applyThemeToPDF: boolean;
  trimPDFMargins: boolean;
  // With trimPDFMargins on too, the margins left inside it are trimmed.
  pdfCrop: PDFCrop;
  contrast: number;
  // What tapping the contrast at 100% goes back to (#9248).
  lastContrast?: number;
}

export interface BookFont {
  serifFont: string;
  sansSerifFont: string;
  monospaceFont: string;
  // Generic families whose book font lists resolve to the reader's font (#7276).
  ignorePublisherFonts: ('serif' | 'sans-serif' | 'monospace')[];
  defaultFont: string;
  defaultCJKFont: string;
  // Tried in order for a character that the fonts above don't have.
  fallbackFonts?: string[];
  defaultFontSize: number;
  minimumFontSize: number;
  fontWeight: number;
}

export type ConvertChineseVariant =
  | 'none'
  | 's2t'
  | 't2s'
  | 's2tw'
  | 's2hk'
  | 's2twp'
  | 'tw2s'
  | 'hk2s'
  | 'tw2sp';

export interface BookLanguage {
  replaceQuotationMarks: boolean;
  convertChineseVariant: ConvertChineseVariant;
}

// 'push' slides the whole strip; 'slide' and 'curl' layer the outgoing page
// over the still incoming page (Apple Books style, needs View Transitions).
// 'flip' lifts the whole sheet over the spine. The apps' captured and native
// turns draw it; a spread and the web turn it as a 'curl'.
export type PageTurnStyle = 'push' | 'slide' | 'curl' | 'flip';
export interface ViewConfig {
  sideBarTab: string;
  uiLanguage: string;
  sortedTOC: boolean;
  showTOCThumbnails: boolean;

  doubleBorder: boolean;
  borderColor: string;

  showHeader: boolean;
  showFooter: boolean;
  showRemainingTime: boolean;
  showRemainingPages: boolean;
  showProgressInfo: boolean;
  showStickyProgressBar: boolean;
  /** Scrolled mode reserves the footer band, like paginated mode (#6793). */
  solidScrolledFooter: boolean;
  showCurrentTime: boolean;
  use24HourClock: boolean;
  showCurrentBatteryStatus: boolean;
  showBatteryPercentage: boolean;
  showPaginationButtons: boolean;
  stablePageNumbers: boolean;
  progressStyle: 'percentage' | 'fraction' | 'reference';
  /** With the app in Chinese, a vertical book's footer writes its numbers as 一二三. */
  chineseNumerals: boolean;
  referencePageCount: number;

  // Styling for the header (section title) and footer (progress readout,
  // remaining time/pages, clock, battery). See utils/headerFooterStyle.ts
  // for how these resolve; e-ink ignores both colors.
  /** Font size in px for the header/footer info text. */
  headerFooterFontSize: number;
  /** `''` follows the theme's base-content; otherwise a `#rrggbb`. */
  headerFooterTextColor: string;
  /**
   * `'auto'` keeps the built-in backdrop (the scrolled-mode footer pill and
   * nothing behind the header), `'none'` removes it everywhere, and a
   * `#rrggbb` paints a matching chip behind both header and footer in every
   * flow mode.
   */
  headerFooterBackground: string;
  /** 0-1 alpha applied to a `#rrggbb` headerFooterBackground. */
  headerFooterBgOpacity: number;

  animated: boolean;
  pageTurnStyle: PageTurnStyle;
  isEink: boolean;
  isColorEink: boolean;
  /**
   * Number of page turns between automatic deep full refreshes in e-ink mode.
   * 0 disables it. Manual refresh bindings are unusable on readers with no
   * spare buttons, so this clears accumulated ghosting on its own.
   */
  einkAutoRefreshInterval: number;

  paragraphMode: ParagraphModeConfig;

  readingRulerEnabled: boolean;
  readingRulerLines: number;
  readingRulerPosition: number;
  readingRulerOpacity: number;
  readingRulerColor: ReadingRulerColor;
  readingRulerStyle: 'band' | 'line';
  readingRulerLineColor: string;
  readingRulerLineThickness: number;

  /** The X-Ray keeps to what was read; off for a book, it covers the whole book (#8229). */
  xraySpoilerFree: boolean;
}

export interface TTSConfig {
  ttsRate: number;
  ttsSentenceGap: number;
  ttsParagraphGap: number;
  ttsVoice: string;
  // Prefer the book's own recorded narration (EPUB 3 Media Overlays) over
  // synthesized speech. Defaults on, so a read-along book is read by its
  // narrator; picking a synthetic voice while that book is open clears it.
  // Distinct from ttsVoice because ttsVoice inherits the global default and so
  // cannot tell "never chose" from "chose a synthetic voice for this book".
  ttsUseNarration: boolean;
  ttsLocation: string;
  ttsHighlightOptions: TTSHighlightOptions;
  ttsHighlightGranularity: TTSHighlightGranularity;
  ttsMediaMetadata: TTSMediaMetadataMode;
  ttsPlayerStyle: TTSPlayerStyle;
  ttsSkipInlineAnnotations: boolean;
  // Sentence-by-sentence Read Aloud: pause after every sentence (#5233).
  ttsPauseAfterSentence: boolean;
  // Progressive reveal: mask unread text ahead of the active highlight.
  ttsHideTextAhead: boolean;
  // This book's characters, read in voices of their own.
  ttsRoles?: TTSRoles;
}

export interface TranslatorConfig {
  translateSourceLang?: string;
  translationEnabled: boolean;
  translationProvider: string;
  /** Prompt library entry for LLM translators; `'default'` or a prompt id. */
  translationPromptId?: string;
  translateTargetLang: string;
  showTranslateSource: boolean;
  ttsReadAloudText: string;
  /** Translated text font: '' follows the book, else the reader's serif/sans/mono font. */
  translationFont: TranslationFont;
  translationFontStyle: TranslationFontStyle;
  /** Translated text size relative to the paragraph, in em. */
  translationFontSize: number;
  /** Translated text color as a hex string; '' follows the book. */
  translationColor: string;
  /** Translated text opacity, from MIN_TRANSLATION_OPACITY to 1. */
  translationOpacity: number;
  /** Hide the translations a bilingual book carries (Immersive Translate exports). */
  hideEmbeddedTranslation: boolean;
}

export type TranslationFont = '' | 'serif' | 'sans-serif' | 'monospace';
export type TranslationFontStyle = 'normal' | 'italic' | 'bold' | 'bold-italic';

// Markdown and plain text render the note template; JSON emits the
// machine-readable file that Readest itself can import back (#5400).
export type NoteExportFormat = 'markdown' | 'text' | 'json';

export interface NoteExportConfig {
  includeTitle: boolean;
  includeAuthor: boolean;
  includeDate: boolean;
  // Include a public cover image link; requires publishing the cover to the
  // public bucket (sign-in) unless the book already has a public cover URL.
  includeCoverImage: boolean;
  includeChapterTitles: boolean;
  includeQuotes: boolean;
  // The sentence around each highlight, read from the book at export time.
  includeContext: boolean;
  includeNotes: boolean;
  includePageNumber: boolean;
  includeTimestamp: boolean;
  includeChapterSeparator: boolean;
  // The book's Notebook page, after the highlights. Off by default: the page
  // is a private workspace (#5928).
  includeNotebook: boolean;
  linkType: AnnotationLinkType;
  noteSeparator: string;
  useCustomTemplate: boolean;
  customTemplate: string;
  // Superseded by `exportFormat`; kept so configs written before the JSON
  // option existed still pick the right format on load.
  exportAsPlainText: boolean;
  exportFormat: NoteExportFormat;
  // Highlight colors/styles to omit from the export. Empty arrays export
  // everything; storing exclusions keeps colors/styles added later included
  // by default (#4801).
  excludedColors: HighlightColor[];
  excludedStyles: HighlightStyle[];
}

export interface AnnotatorConfig {
  enableAnnotationQuickActions: boolean;
  annotationQuickAction: AnnotationToolType | null;
  // The Instant Draw button in the reader's header. Like the rest of
  // viewSettings it stays on this device, so a pen tablet can keep it while a
  // phone turns it off (#8675).
  showInstantDrawButton: boolean;
  // Hand the word back selected, with the toolbar, when an instant dictionary
  // lookup closes (#6213). Off: closing it returns straight to reading (#6454).
  keepSelectionAfterLookup: boolean;
  annotationToolbarItems: AnnotationToolbarItem[];
  /** The tools behind the toolbar's More button, which shows only with one here. */
  annotationToolbarMoreItems: AnnotationToolType[];
  copyToNotebook: boolean;
  // Copy puts the book, chapter and page after the passage (#7926).
  copyWithCitation: boolean;
  noteExportConfig: NoteExportConfig;
}

export interface WordLensConfig {
  wordLensEnabled: boolean;
  /** Difficulty slider, 1 (fewest hints) .. 5 (most hints). */
  wordLensLevel: number;
  /** Hint (target) language; '' = auto (app UI language). */
  wordLensHintLang: string;
  /** Gloss (<rt>) font size relative to the word, in em (default 0.5). */
  wordLensGlossFontSize: number;
  /** Gloss (<rt>) color as a hex string; '' = default (muted, theme-adaptive). */
  wordLensGlossColor: string;
}

export interface ScreenConfig {
  screenOrientation: 'auto' | 'portrait' | 'landscape';
}

export type ProofreadScope = 'selection' | 'book' | 'library';

export interface ProofreadRule {
  id: string;
  scope: ProofreadScope;
  pattern: string;
  replacement: string;
  cfi?: string;
  sectionHref?: string;
  enabled: boolean;
  isRegex: boolean;
  order: number; // Lower numbers apply first
  wholeWord?: boolean; // Match whole words only (uses \b word boundaries)
  caseSensitive?: boolean; // Case-sensitive matching (default true)
  onlyForTTS?: boolean; // Only replace text for TTS, not in the book display (only for book/library scope)
  // CRDT sync fields (book/selection scope rides the book-config sync). `updatedAt`
  // is the last-write-wins key for the per-id merge; `deletedAt` is a tombstone so a
  // deletion survives the merge instead of being resurrected by the peer's copy.
  // Library-scope rules sync via the settings replica (whole-field LWW) and don't
  // need a tombstone, so these stay optional for back-compat with older configs.
  updatedAt?: number;
  deletedAt?: number | null;
}

export interface ProofreadRulesConfig {
  proofreadRules?: ProofreadRule[];
}

export interface ViewSettingsConfig {
  isGlobal: boolean;
}

export interface ViewSettings
  extends BookLayout,
    BookStyle,
    BookFont,
    BookLanguage,
    ViewConfig,
    TTSConfig,
    TranslatorConfig,
    ScreenConfig,
    ProofreadRulesConfig,
    AnnotatorConfig,
    WordLensConfig,
    ViewSettingsConfig {}

export interface BookProgress {
  location: string;
  sectionHref: string;
  sectionLabel: string;
  section: PageInfo;
  pageinfo: PageInfo;
  pageItem?: { label?: string; href?: string } | null;
  timeinfo: TimeInfo;
  // Overall reading position in foliate's size-domain (0..1), matching the
  // domain used by the sticky progress bar's chapter ticks.
  fraction: number;
  index: number;
  range: Range;
  page: number;
}

export type SearchMode = 'contains' | 'whole-words' | 'regex' | 'nearby-words';

export interface BookSearchConfig {
  scope: 'book' | 'section';
  mode: SearchMode;
  matchCase: boolean;
  matchDiacritics: boolean;
  // nearby-words: maximum number of words separating the matched words
  nearbyWords?: number;
  /** @deprecated since schema v3 — mirrors `mode === 'whole-words'`; kept for sync wire back-compat. */
  matchWholeWords?: boolean;
  index?: number;
  query?: string;
  acceptNode?: (node: Node) => number;

  // pre-cached search results
  results?: BookSearchResult[] | BookSearchMatch[] | null;
}

export type LibrarySearchConfig = Omit<BookSearchConfig, 'mode'> & {
  mode: SearchMode | 'fuzzy';
};

export type LibrarySearchTarget = 'books' | 'text';

export interface SearchExcerpt {
  pre: string;
  match: string;
  post: string;
  // nearby-words: the cluster window split into matched (emphasized) words and gaps
  segments?: { text: string; emphasized: boolean }[];
}

export interface BookSearchMatch {
  cfi: string;
  // nearby-words: per-word CFIs to highlight (>= 2); absent for single-span matches
  cfis?: string[];
  excerpt: SearchExcerpt;
}

// Text-offset locator into a section's extracted text. Library search results
// carry locators instead of CFIs; the CFI is resolved lazily on click so
// searching never needs live DOM Ranges (see librarySearchService).
export interface SearchResultLocator {
  section: number;
  start: number;
  end: number;
  // fuzzy/nearby: matched sub-spans within [start, end)
  runs?: { start: number; end: number }[];
}

export interface LibrarySearchMatch {
  locator: SearchResultLocator;
  excerpt: SearchExcerpt;
}

export interface LibrarySearchSectionResult {
  index: number;
  label: string;
  subitems: LibrarySearchMatch[];
}

export interface BookSearchResult {
  index?: number;
  label: string;
  subitems: BookSearchMatch[];
  progress?: number;
}

export const BOOK_CONFIG_SCHEMA_VERSION = 3;

/**
 * The Hardcover book this file syncs to. Set explicitly from the book menu
 * ("Link Book") or recorded from the first successful automatic match; once
 * present it bypasses ISBN and title matching entirely (#5846). Device-local:
 * the cloud config push only carries the columns in `transformBookConfigToDB`.
 */
export interface HardcoverBookLink {
  bookId: number;
  /** Display only — lets the menu show the linked book without a request. */
  title: string;
}

/** The Pagebound book this file syncs to; device-local like `hardcover`. */
export interface PageboundBookLink {
  bookId: number;
  uuid: string;
  title: string;
}

/** The NeoDB edition this file syncs to; device-local like `hardcover`. */
export interface NeoDBBookLink {
  /** Catalog items are per server, so a link only holds on the server it came from. */
  server: string;
  uuid: string;
  title: string;
  /** The NeoDB note posted for each highlight, by highlight id: the only notes a sync may change. */
  notes?: Record<string, string>;
}

export interface BookConfig {
  schemaVersion?: number;
  bookHash?: string;
  metaHash?: string;
  progress?: [number, number]; // [current pagenum, total pagenum], 1-based page number
  location?: string; // CFI of the current location
  xpointer?: string; // XPointer of the current location (for Koreader interoperability)
  booknotes?: BookNote[];
  rsvpPosition?: { cfi: string; wordText: string };
  searchConfig?: Partial<BookSearchConfig>;
  viewSettings?: Partial<ViewSettings>;
  /**
   * A device-local recording paired with this ebook. The audio files live
   * under Books/<hash>/audiobook/, or stream from an Audiobookshelf server
   * (see PairedAudiobook.source); either way the pairing is deliberately
   * excluded from cloud sync, and ordinary reading progress remains the
   * shared cross-device state.
   */
  audiobook?: PairedAudiobook;
  hardcover?: HardcoverBookLink;
  pagebound?: PageboundBookLink;
  neodb?: NeoDBBookLink;
  /**
   * Downloaded read-aloud packs each sync destination holds, by destination
   * id. Both syncs carry it and merge it as a union, never by updatedAt, so
   * recording audio can't move reading progress. A device lists a destination
   * only when this says it has audio the device lacks, or lacks audio the
   * device has.
   */
  ttsPacks?: TTSPacks;
  /**
   * The pages of a comic laid out as spreads of their own (wide images), by
   * page path: a device-local cache of measuring them, so a later open skips
   * it and a streamed comic keeps what earlier reading found. Neither sync
   * carries it; both copy an explicit list of fields.
   */
  widePages?: string[];
  /**
   * Where a zoomed fixed-layout page was panned under the horizontal pan lock,
   * as a fraction of its horizontal overflow, restored on reopen. Device-local
   * like widePages: it depends on this screen's zoom and size.
   */
  panX?: number;
  /**
   * The size of the view a fixed-layout book's zoom applies to. A manual zoom
   * keeps its glyph size when the view changes size (#8379), so the renderer
   * scales the saved zoom from this box to the one the book reopens in.
   * Device-local like panX.
   */
  zoomBox?: { width: number; height: number };
  /**
   * When the reader turned to the page at `location`, for telling which device
   * read last; see getPositionTime. Tied to its page, so a position that comes
   * from elsewhere without it can't take over an old time. Device-local.
   * `isFirst`: nobody turned to it, the book only opened there the first time.
   * `at` is 0 until that page is saved.
   */
  positionTime?: { location: string; at: number; isFirst?: true };
  /**
   * The versions of the book this one replaced on import. A reader that had one
   * open in another window or tab still saves to its folder, so loading this
   * config looks there too. Device-local like widePages.
   */
  replacedHashes?: string[];

  lastSyncedAtConfig?: number;
  lastSyncedAtNotes?: number;
  lastPushedAtConfig?: number;
  lastPushedAtNotes?: number;
  foliateImportedAt?: number;

  updatedAt: number;
}

export interface AudiobookFile {
  id: string;
  name: string;
  path: string;
  duration: number;
}

export interface AudiobookChapter {
  id: string;
  fileId: string;
  label: string;
  start: number;
  end: number;
}

export interface AudiobookChapterMapping {
  ebookChapterId: string;
  audioChapterId: string;
}

/**
 * An audiobook streamed from an Audiobookshelf server instead of copied to
 * the device. The pairing then has a single virtual file
 * (`abs://<serverId>/<itemId>`) whose chapters are timed on the item's global
 * timeline, and the track list here maps that timeline onto the server's
 * media files; nothing under Books/<hash>/audiobook/ exists for it.
 */
export interface PairedAudiobookAbsSource {
  kind: 'audiobookshelf';
  serverId: string;
  itemId: string;
  tracks: {
    index: number;
    startOffset: number; // global seconds
    duration: number; // seconds
    contentUrl: string; // server-relative
  }[];
}

/**
 * An audiobook streamed from a BookOrbit server. One BookOrbit book owns both
 * the ebook and the audio, so the pairing needs only that book's id; the
 * virtual file is `bookorbit://<bookId>` and the tracks map its global
 * timeline onto the server's assets, exactly as the ABS variant does.
 */
export interface PairedAudiobookBookOrbitSource {
  kind: 'bookorbit';
  bookId: number;
  tracks: {
    index: number;
    startOffset: number; // global seconds
    duration: number; // seconds
    contentUrl: string; // server-relative
  }[];
}

export interface PairedAudiobook {
  version: 1;
  title?: string;
  narrator?: string;
  files: AudiobookFile[];
  chapters: AudiobookChapter[];
  mappings: AudiobookChapterMapping[];
  createdAt: number;
  source?: PairedAudiobookAbsSource | PairedAudiobookBookOrbitSource;
}

export interface BookDataRecord {
  id: string;
  book_hash: string;
  meta_hash?: string;
  user_id: string;
  updated_at: number | null;
  deleted_at: number | null;
  // Server-assigned incremental-pull cursor, decoupled from updated_at (the
  // client event time / sort key). Present on books rows from a server that
  // ran migration 016; absent (fall back to updated_at) on older servers and
  // on config/note records. Carried over the wire as an ISO-8601 string.
  // See issue #4678.
  synced_at?: string | null;
  // Only book records carry an upload state: a book is indexed in the cloud
  // as soon as its metadata syncs, but is unavailable to peers until its file
  // blob is uploaded. Absent on config/note records.
  uploaded_at?: string | null;
}

export interface BooksGroup {
  id: string;
  name: string;
  displayName: string;
  /**
   * True when `displayName` is an i18n key rather than user-authored text, so
   * the rendering component must run it through `_()`. Set for groupings whose
   * values are enums we own (reading status); never set for series, author,
   * tag or subject names, which must render verbatim even when one of them
   * happens to collide with a UI string.
   */
  localized?: boolean;
  books: Book[];

  updatedAt: number;
}
export interface BookContent {
  book: Book;
  file: File;
}
