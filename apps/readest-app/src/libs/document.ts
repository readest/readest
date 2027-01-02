import { imageBlob } from '@/utils/image';
import { BookFormat, ReadingStatus } from '@/types/book';
import { Collection, Contributor, Identifier, LanguageMap } from '@/utils/book';
import { configureZip } from '@/utils/zip';
import { getOSPlatform } from '@/utils/misc';
import { installPDFImageShrink } from '@/libs/pdfImageShrink';
import { stripDuplicateMarker } from '@/utils/path';
import type { WidePagesOptions } from '@/utils/spread';
import * as epubcfi from 'foliate-js/epubcfi.js';
import type { ResourceCache } from '@/services/resourceCache';

export const CFI = epubcfi;

export type DocumentFile = File;

export type Location = {
  current: number;
  next: number;
  total: number;
};

export interface TOCItem {
  id: number;
  label: string;
  href: string;
  index: number; // Page index for PDF books
  cfi?: string;
  location?: Location;
  subitems?: TOCItem[];
}

export interface SectionFragment {
  id: string;
  href: string;
  cfi: string;
  size: number;
  linear: string;
  location?: Location;
  fragments?: Array<SectionFragment>;
}

export interface SectionItem {
  id: string;
  cfi: string;
  size: number;
  // The section's bytes in the file, when `size` counts less (see countNarratedText).
  sourceSize?: number;
  linear: string;
  href?: string;
  location?: Location;
  pageSpread?: 'left' | 'right' | 'center' | '';
  fragments?: Array<SectionFragment>;

  loadText?: () => Promise<string | null>;
  resolveHref?: (href: string) => string;
  // Resolve a reference a script introduces after load (see observeDynamicResources).
  loadHref?: (href: string) => Promise<string>;
  createDocument: () => Promise<Document>;

  // EPUB 3 Media Overlays: the manifest item of this section's SMIL file, or
  // null when the section has no recorded narration. Populated by foliate's
  // EPUB parser from the spine item's `media-overlay` attribute.
  mediaOverlay?: { href: string; id: string } | null;
}

// A Calibre custom column embedded in the OPF as "user metadata"; parsed by
// foliate-js's getMetadata (see getCalibreUserMetadata in epub.js). `value`
// is an array for multi-value columns, `extra` is the series index for
// datatype 'series'.
export interface CalibreCustomColumn {
  label: string;
  name: string;
  datatype: string;
  value: string | number | boolean | string[];
  extra?: number;
}

export type BookMetadata = {
  // NOTE: the title and author fields should be formatted
  title: string | LanguageMap;
  author: string | Contributor;
  language: string | string[];
  editor?: string;
  translator?: string;
  publisher?: string;
  published?: string;
  description?: string;
  subject?: string | string[] | Contributor | Contributor[];
  identifier?: string;
  isbn?: string;
  altIdentifier?: string | string[] | Identifier;
  belongsTo?: {
    collection?: Array<Collection> | Collection;
    series?: Array<Collection> | Collection;
  };

  subtitle?: string;
  series?: string;
  seriesIndex?: number;
  seriesTotal?: number;

  coverImageFile?: string;
  coverImageUrl?: string;
  coverImageBlobUrl?: string;

  calibreColumns?: CalibreCustomColumn[];
  feedUrl?: string;

  // Audiobookshelf mirrors. An ABS stub is fileless: its identity is the
  // synthetic `abs://<serverId>/<itemId>` filePath, and the library badge is
  // drawn from duration / media type / episode count. None of those have a
  // cloud `books` column (and the push strips filePath as device-local), so
  // they ride across inside this synced metadata payload, exactly as a feed
  // book carries `feedUrl`. Built and read back in src/utils/audiobook.ts.
  absSource?: string;
  absMediaType?: 'podcast' | 'ebook';
  absEpisodeCount?: number;
  absDuration?: number;
  // The partial MD5 of an ABS ebook's file, which KOReader uses as the
  // book's id; the hash comes from the abs:// path instead (#7088).
  absFileHash?: string;
  // The file name KOSync's File Name checksum hashes for this book, set in
  // Sync Info to match the other reader's file. Overrides the File Name
  // Format, and syncs here so every Readest device sends the same name (#7864).
  kosyncFilename?: string;
  // BookOrbit bookshelf sync identity (`bookorbit:ebook:<bookId>:<fileId>`).
  bookOrbitSource?: string;
  bookOrbitFileHash?: string;
  bookOrbitHasAudiobook?: boolean;
  /**
   * What the last BookOrbit library sync saw, to tell which side changed since.
   * `status` is null when the server had none, and `statusAt` is the book's own
   * `readingStatusUpdatedAt` at that time. `size` is the listed file's, in bytes: the
   * listing has no hash, so another size is how a rewritten file shows (#9996).
   */
  bookOrbitSeen?: {
    status?: ReadingStatus | null;
    statusAt?: number;
    progress?: number;
    size?: number;
  };
  /** The server has a newer file than this entry's; `bookOrbitFileHash` is the newer one's. */
  bookOrbitUpdate?: boolean;
  // Grimmory bookshelf sync identity, made and read in src/services/serverBooks.ts.
  grimmorySource?: string;
  /**
   * What was read of the listed file to compare it with the books already here: its
   * size in bytes, and its hash if that was needed. `kb` is the size it was listed with.
   */
  grimmorySeen?: { kb?: number | null; size: number; hash?: string };
  // What the OPDS catalog said about the book when it was downloaded. Its
  // values are merged into the fields above; Refresh Metadata reads the file
  // again and merges these over it.
  opds?: OPDSBookMetadata;
  // The file's own getStableMetadataHash, saved by Refresh Metadata and when a
  // catalog's values are merged in: the fields above may not give it after that.
  stableHash?: string;
  // The fields edited in Book Details, each with the value the edit replaced
  // (null for none). Refresh Metadata keeps the edits and updates these
  // values; putting one back resets its field.
  original?: Record<string, unknown>;
};

/**
 * BookMetadata subset an OPDS entry can provide. Mirrors MarkdownMetadata's
 * widening of `author`: a feed with several <author> entries stays a list of
 * names (formatAuthors handles both shapes).
 */
export type OPDSBookMetadata = Omit<
  Partial<BookMetadata>,
  'author' | 'opds' | 'stableHash' | 'original'
> & {
  author?: string | string[];
};

export type BookMediaSource =
  | { blob: Blob }
  | { path: string; start: number; end: number }
  | { path: string; entry: string };

export interface BookDoc {
  metadata: BookMetadata;
  rendition: {
    layout?: 'pre-paginated' | 'reflowable';
    spread?: 'auto' | 'none';
    viewport?: { width: number; height: number };
  };
  dir: string;
  toc?: Array<TOCItem>;
  pageList?: Array<TOCItem>;
  sections: Array<SectionItem>;
  transformTarget?: EventTarget;
  // Present on EPUB: keeps prepared sections and stylesheets for the next open.
  setResourceCache?(cache: ResourceCache | null): void;
  splitTOCHref(href: string): Array<string | number>;
  isExternal?(href: string): boolean;
  getCover(): Promise<Blob | null>;
  // Present on PDF: renders a page to a JPEG whose longer edge is `maxSize` px.
  getPageThumbnail?(index: number, maxSize: number): Promise<Blob | null>;
  // Present on formats that carry a real spine (EPUB); absent for the ones
  // foliate-js gives synthetic per-index CFIs. Mirrors `view.resolveCFI`.
  resolveCFI?(cfi: string): { index: number; anchor?: (doc: Document) => Range | number } | null;
  // Formats backed by live parser state must be released explicitly: a PDF
  // book holds a pdf.js document whose dedicated worker survives GC, so
  // dropping the reference leaks the whole parsed file (#5387).
  destroy?(): void | Promise<void>;

  // Container access, present on EPUB. Recorded narration needs both: the SMIL
  // files as text, the audio as blobs. Hrefs are zip paths, as resolved on
  // manifest items.
  loadText?(href: string): Promise<string | null>;
  loadBlob?(href: string): Promise<Blob>;
  // Bytes of a file in the container, 0 when it has none by that name.
  getSize?(href: string): number;
  // Play media in place: a lazy slice, its byte window [start, end) on disk,
  // or a compressed ZIP entry's raw name for Linux native playout. Null when
  // the platform cannot play the entry directly.
  getMediaSource?(href: string, type: string): Promise<BookMediaSource | null>;
  // EPUB 3 `media:*` package metadata, used to name the narrator.
  media?: { narrator?: string; duration?: number };
}

export const EXTS: Record<BookFormat, string> = {
  EPUB: 'epub',
  PDF: 'pdf',
  MOBI: 'mobi',
  AZW: 'azw',
  AZW3: 'azw3',
  CBZ: 'cbz',
  FB2: 'fb2',
  FBZ: 'fbz',
  TXT: 'txt',
  MD: 'md',
  // Kept as a .zip, a TextPack included: the loader tells it from a comic or an
  // EPUB by what the zip holds, not by its name.
  TEXTBUNDLE: 'zip',
  HTML: 'html',
  // ABS books stream from the server and never have a real on-disk file, so
  // this extension is never used to write or look up a file. It exists only
  // to satisfy the Record<BookFormat, string> exhaustiveness check.
  ABS: 'abs',
  // Same for OPDS audio: the tracks are fetched from the catalog, never stored.
  OPDSAUDIO: 'opdsaudio',
  BOOKORBIT: 'bookorbit',
  M4B: 'm4b',
};

export const MIMETYPES: Record<BookFormat, string[]> = {
  EPUB: ['application/epub+zip'],
  PDF: ['application/pdf'],
  MOBI: ['application/x-mobipocket-ebook'],
  AZW: ['application/vnd.amazon.ebook'],
  AZW3: ['application/vnd.amazon.mobi8-ebook', 'application/x-mobi8-ebook'],
  CBZ: ['application/vnd.comicbook+zip', 'application/zip', 'application/x-cbz'],
  FB2: ['application/x-fictionbook+xml', 'text/xml', 'application/xml'],
  FBZ: ['application/x-zip-compressed-fb2', 'application/zip'],
  TXT: ['text/plain'],
  MD: ['text/markdown', 'text/x-markdown'],
  // Listed after CBZ, so an application/zip download still saves as a comic.
  TEXTBUNDLE: ['application/zip'],
  HTML: ['text/html'],
  // Never matched against a real download; see the EXTS.ABS comment above.
  ABS: ['application/vnd.audiobookshelf'],
  // OPDS audio is identified from the acquisition link (services/opds/formats),
  // never by looking a BookFormat up here.
  OPDSAUDIO: [],
  BOOKORBIT: [],
  // Imported by its extension only: an OPDS audio/mp4 link streams instead.
  M4B: [],
};

export interface DocumentLoaderOptions {
  /**
   * Absolute filesystem path of `file`, used by Tauri builds to invoke the
   * Rust EPUB pre-parser (`parse_epub_full`). When omitted (web platform,
   * synthetic File, tests) the loader silently falls back to the
   * zip.js-only path. Callers SHOULD pass it whenever they have one --
   * the foliate-js init() drops from ~1.5s to ~0.3s on iOS for a typical
   * EPUB when the prefetch cache is hit.
   */
  nativeFilePath?: string;
  /**
   * Lay out each wide page of a comic (a double-page spread stored as one
   * image) as a spread of its own. The pages are measured up front, reading
   * every page's header, unless `known` holds what an earlier open found; and
   * each again as it loads, which `onFound` hears of. Only the reader asks.
   */
  widePages?: WidePagesOptions;
  /**
   * An EPUB's parsed container, package and navigation documents, as an
   * earlier open handed them back (`epubSnapshot` of `open()`): restored
   * instead of read and parsed again. Without one, `open()` hands back a
   * snapshot of what it parsed for the caller to keep.
   */
  epubSnapshot?: string | null;
}

type PDFJSGlobal = {
  GlobalWorkerOptions: { workerSrc: string };
};

let pdfWorkerURL: string | undefined;

// Matches the canvasMaxAreaInBytes cap foliate-js passes on mobile WebViews.
const PDF_MAX_IMAGE_PIXELS = 4 * 2048 * 1536;

// iPadOS reports a desktop ("Macintosh") user agent; touch points give it away.
const isMobileWebView = () =>
  ['ios', 'android'].includes(getOSPlatform()) ||
  (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1);

async function configurePDFWorker() {
  // PDF.js 6 uses transferToFixedLength inside its worker, but WebKit 16 does
  // not provide it. PDF.js swallows the resulting worker error and renders an
  // empty operator list, leaving both the cover and every page blank (#6015).
  const needsTransferPolyfill = typeof ArrayBuffer.prototype.transferToFixedLength !== 'function';
  // Huge scanned pages would otherwise be decoded to full-size bitmaps that
  // get the WebKit GPU process killed on iOS (#6521).
  const shrinkImages = isMobileWebView();
  if (!needsTransferPolyfill && !shrinkImages) return;

  await import('@pdfjs/pdf.min.mjs');
  const { pdfjsLib } = globalThis as typeof globalThis & { pdfjsLib: PDFJSGlobal };
  const workerURL = new URL('/vendor/pdfjs/pdf.worker.min.mjs', location.href).href;
  const prelude = [
    needsTransferPolyfill
      ? `if (!ArrayBuffer.prototype.transferToFixedLength) {
  Object.defineProperty(ArrayBuffer.prototype, 'transferToFixedLength', {
    configurable: true,
    writable: true,
    value(newByteLength = this.byteLength) {
      const result = new ArrayBuffer(newByteLength);
      new Uint8Array(result).set(
        new Uint8Array(this, 0, Math.min(this.byteLength, result.byteLength)),
      );
      return result;
    },
  });
}`
      : '',
    shrinkImages ? `(${installPDFImageShrink.toString()})(${PDF_MAX_IMAGE_PIXELS});` : '',
  ];
  pdfWorkerURL ??= URL.createObjectURL(
    new Blob(
      [
        `${prelude.join('\n')}
const { WorkerMessageHandler } = await import(${JSON.stringify(workerURL)});
export { WorkerMessageHandler };`,
      ],
      { type: 'text/javascript' },
    ),
  );
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerURL;
}

// Read the ZIP central directory, resolving entry metadata. Kept standalone
// so the read can be started BEFORE the (slower) Rust prefetch RPC and the
// two overlap instead of serializing in front of EPUB.init().
type Entry = import('@zip.js/zip.js').Entry;
type FileEntry = import('@zip.js/zip.js').FileEntry;

async function openZipEntries(file: File): Promise<Entry[]> {
  await configureZip();
  const { ZipReader, BlobReader } = await import('@zip.js/zip.js');
  const reader = new ZipReader(new BlobReader(file));
  return reader.getEntries();
}

const COMIC_IMAGE_EXTS = [
  '.jpg',
  '.jpeg',
  '.png',
  '.gif',
  '.bmp',
  '.webp',
  '.svg',
  '.jxl',
  '.avif',
];

// A plain .zip of images is a comic without the .cbz name (issue #7038).
// Directories, macOS resource forks, dotfiles and ComicInfo.xml don't count.
const isImageArchive = (entries: { filename: string; directory?: boolean }[]) => {
  const files = entries
    .filter((e) => !e.directory && !e.filename.startsWith('__MACOSX/'))
    .map((e) => e.filename.split('/').pop()!.toLowerCase())
    .filter((name) => name && !name.startsWith('.') && name !== 'comicinfo.xml');
  return (
    files.length > 0 && files.every((name) => COMIC_IMAGE_EXTS.some((ext) => name.endsWith(ext)))
  );
};

// The Markdown text of a zip that holds one document with its images: the
// `text.md` of a TextPack (a zipped TextBundle, textbundle.org), or the only
// Markdown file of any other zip (issue #8341). An EPUB never qualifies.
const findBundleText = (entries: Entry[]): Entry | null => {
  if (entries.some((e) => e.filename.toLowerCase() === 'meta-inf/container.xml')) return null;
  const markdown = entries.filter(
    (e) =>
      !e.directory && !e.filename.startsWith('__MACOSX/') && /\.(?:md|markdown)$/i.test(e.filename),
  );
  if (markdown.length === 1) return markdown[0]!;
  const text = markdown.filter((e) => /(?:^|\/)text\.(?:md|markdown)$/i.test(e.filename));
  return text.length === 1 ? text[0]! : null;
};

// The zip entry an image path in the text points to, relative to the text
// file. Markdown percent-encodes the path; a URL with a scheme is not ours.
const resolveBundlePath = (textPath: string, src: string): string | null => {
  if (!src || /^(?:[a-z][a-z\d+.-]*:|#)/i.test(src)) return null;
  try {
    const base = textPath.split('/').map(encodeURIComponent).join('/');
    return decodeURIComponent(new URL(src, `https://bundle.invalid/${base}`).pathname.slice(1));
  } catch {
    return null;
  }
};

// zip.js reads a name without the UTF-8 flag as CP437, but such a name is in
// the writer's code page (GBK from Chinese Windows, CP866 from Russian) or in
// UTF-8 (macOS), and the text links it in UTF-8. Finds the entry an image link
// points to when both the text's name and the image's are read in one of the
// encodings a browser can decode.
const LEGACY_NAME_ENCODINGS = ['utf-8', 'gbk', 'big5', 'shift_jis', 'euc-kr', 'ibm866'];
const makeLegacyNameFinder = (entries: Entry[], text: Entry) => {
  const readings = LEGACY_NAME_ENCODINGS.map((encoding) => {
    const decoder = new TextDecoder(encoding, { fatal: true });
    const read = (entry: Entry) => {
      if (entry.filenameUTF8) return entry.filename;
      try {
        return decoder.decode(entry.rawFilename);
      } catch {
        return entry.filename;
      }
    };
    return { read, names: undefined as Map<string, string> | undefined };
  });
  return (src: string): string | null => {
    for (const reading of readings) {
      const path = resolveBundlePath(reading.read(text), src);
      reading.names ??= new Map(entries.map((entry) => [reading.read(entry), entry.filename]));
      const name = path && reading.names.get(path);
      if (name) return name;
    }
    return null;
  };
};

// How far a stored entry's data is from the start of its local header, whose
// name and extra field lengths can differ from the central directory's copy.
const getStoredDataOffset = (localHeader: ArrayBuffer): number | null => {
  if (localHeader.byteLength < 30) return null;
  const header = new DataView(localHeader);
  if (header.getUint32(0, true) !== 0x04034b50) return null;
  return 30 + header.getUint16(26, true) + header.getUint16(28, true);
};

/**
 * A narrated book has a tag around each word or sentence its narration follows,
 * which can be ten times as long as the text, and pages are counted in bytes
 * (#10325). Leaves the tags out of its chapters' sizes, for all of them in the
 * proportion of the longest one: reading each would hold up the opening.
 */
const countNarratedText = async (book: BookDoc) => {
  if (book.rendition?.layout === 'pre-paginated') return;
  const narrated = book.sections.filter(({ mediaOverlay, size }) => mediaOverlay && size > 0);
  const longest = narrated.sort((a, b) => b.size - a.size)[0];
  const text = await longest?.loadText?.().catch(() => null);
  if (!longest || !text) return;
  const tags = text.match(/<\/?span\b[^>]*>/g)?.join('') ?? '';
  const share = 1 - new TextEncoder().encode(tags).byteLength / longest.size;
  for (const section of narrated) {
    section.sourceSize = section.size;
    section.size = Math.round(section.size * share);
  }
};

export class DocumentLoader {
  private file: File;
  private nativeFilePath?: string;
  private widePages?: WidePagesOptions;
  private epubSnapshot?: string | null;

  constructor(file: File, options: DocumentLoaderOptions = {}) {
    this.file = file;
    this.nativeFilePath = options.nativeFilePath;
    this.widePages = options.widePages;
    this.epubSnapshot = options.epubSnapshot;
  }

  private async isZip(): Promise<boolean> {
    const arr = new Uint8Array(await this.file.slice(0, 4).arrayBuffer());
    // Standard local file header signature is PK\x03\x04, but some non-conformant
    // EPUB writers emit malformed bytes (e.g., PK\x03\x02) on the first entry.
    // The archive is still readable via the central directory, so don't gate on
    // the 4th byte. PK\x03 alone is enough to identify a local file header.
    if (arr[0] === 0x50 && arr[1] === 0x4b && arr[2] === 0x03) {
      return true;
    }
    // Some files have their first few bytes corrupted (e.g. Baidu Netdisk
    // mangles the leading PK\x03\x04 into garbage on certain epubs). The zip
    // format is officially located by walking the End-of-Central-Directory
    // record at the *tail* of the file -- everything before it is allowed to
    // be arbitrary data (self-extracting executables rely on this). So when
    // the magic bytes look wrong, fall back to searching for the EOCD
    // signature (PK\x05\x06) in the last 64 KiB of the file. If found, the
    // file is still a usable zip and we should let zip.js try to read it.
    return await this.hasEOCD();
  }

  private async hasEOCD(): Promise<boolean> {
    // EOCD record is at least 22 bytes (sig + 16 + comment length); the
    // trailing comment can be up to 64 KiB, so search the last 64 KiB + 22.
    const maxEOCDSearch = 1024 * 64 + 22;
    const sliceSize = Math.min(maxEOCDSearch, this.file.size);
    if (sliceSize < 22) return false;
    const tail = await this.file.slice(this.file.size - sliceSize, this.file.size).arrayBuffer();
    const bytes = new Uint8Array(tail);
    for (let i = bytes.length - 22; i >= 0; i--) {
      if (
        bytes[i] === 0x50 &&
        bytes[i + 1] === 0x4b &&
        bytes[i + 2] === 0x05 &&
        bytes[i + 3] === 0x06
      ) {
        return true;
      }
    }
    return false;
  }

  private async isPDF(): Promise<boolean> {
    const arr = new Uint8Array(await this.file.slice(0, 5).arrayBuffer());
    return (
      arr[0] === 0x25 && arr[1] === 0x50 && arr[2] === 0x44 && arr[3] === 0x46 && arr[4] === 0x2d
    );
  }

  private async makeZipLoader(
    entriesPromise: Promise<Entry[]> | null,
    prefetch?: {
      textCache?: Map<string, string>;
      sizes?: Map<string, number>;
    },
  ) {
    const getComment = async (): Promise<string | null> => {
      const EOCD_SIGNATURE = [0x50, 0x4b, 0x05, 0x06];
      const maxEOCDSearch = 1024 * 64;

      const sliceSize = Math.min(maxEOCDSearch, this.file.size);
      const tail = await this.file.slice(this.file.size - sliceSize, this.file.size).arrayBuffer();
      const bytes = new Uint8Array(tail);

      for (let i = bytes.length - 22; i >= 0; i--) {
        if (
          bytes[i] === EOCD_SIGNATURE[0] &&
          bytes[i + 1] === EOCD_SIGNATURE[1] &&
          bytes[i + 2] === EOCD_SIGNATURE[2] &&
          bytes[i + 3] === EOCD_SIGNATURE[3]
        ) {
          const commentLength = bytes[i + 20]! + (bytes[i + 21]! << 8);
          const commentStart = i + 22;
          const commentBytes = bytes.slice(commentStart, commentStart + commentLength);
          return new TextDecoder().decode(commentBytes);
        }
      }

      return null;
    };

    const { TextWriter, BlobWriter } = await import('@zip.js/zip.js');
    // The central-directory read may already be in flight (started by the
    // caller before the Rust prefetch, see open()); fall back to starting
    // it here for formats that never prefetch (CBZ/FBZ).
    const entries = await (entriesPromise ?? openZipEntries(this.file));
    const map = new Map(entries.map((entry) => [entry.filename, entry]));
    const lowercaseMap = new Map<string, Entry | null>();
    for (const entry of entries) {
      const lowercaseName = entry.filename.toLowerCase();
      const existing = lowercaseMap.get(lowercaseName);
      lowercaseMap.set(
        lowercaseName,
        existing && existing.filename !== entry.filename ? null : entry,
      );
    }
    const getEntry = (name: string) =>
      map.get(name) ?? lowercaseMap.get(name.toLowerCase()) ?? null;
    const load =
      (f: (entry: Entry, type?: string) => Promise<string | Blob> | null) =>
      (name: string, ...args: [string?]) => {
        const entry = getEntry(name);
        return entry ? f(entry, ...args) : null;
      };

    const zipLoadText = load((entry: Entry) =>
      !entry.directory ? entry.getData(new TextWriter()) : null,
    );
    const getMediaSource = async (name: string, type: string): Promise<BookMediaSource | null> => {
      // a resolved href keeps `#` encoded (foliate's decodeURIPath), a ZIP name has it raw
      const entry = getEntry(name) ?? getEntry(name.replaceAll('%23', '#'));
      if (!entry || entry.directory || entry.encrypted) return null;
      if (entry.compressionMethod !== 0) {
        // Linux playout reads a deflated entry directly from the EPUB. Keep its
        // actual ZIP name (including case, spaces and '#'), not a media URL.
        if (
          entry.compressionMethod === 8 &&
          process.env['NEXT_PUBLIC_APP_PLATFORM'] === 'tauri' &&
          getOSPlatform() === 'linux' &&
          this.nativeFilePath?.startsWith('/')
        ) {
          return { path: this.nativeFilePath, entry: entry.filename };
        }
        return null;
      }
      const offset = getStoredDataOffset(
        await this.file.slice(entry.offset, entry.offset + 30).arrayBuffer(),
      );
      if (offset === null) return null;
      const start = entry.offset + offset;
      const end = start + entry.uncompressedSize;
      // A plain File slices lazily; NativeFile and RemoteFile read the slice
      // into memory, so for them the app plays the entry from disk.
      if (!('open' in this.file)) return { blob: this.file.slice(start, end, type) };
      return this.nativeFilePath ? { path: this.nativeFilePath, start, end } : null;
    };

    // A comic page stored without compression is read in one range, instead of
    // zip.js's chunks (#8853).
    const comic = this.isCBZ() || (!this.isFBZ() && isImageArchive(entries));
    const readBlob = async (entry: FileEntry, type = '') => {
      // A browser cannot decode an SVG comic page from an untyped blob.
      if (comic && !type && /\.svg$/i.test(entry.filename)) type = 'image/svg+xml';
      if (comic && entry.compressionMethod === 0 && !entry.encrypted) {
        const size = entry.uncompressedSize;
        if (!('open' in this.file)) {
          const source = await getMediaSource(entry.filename, type);
          // Snapshot the page before a replacement can invalidate its backing file.
          if (source && 'blob' in source) {
            const init = type ? { headers: { 'Content-Type': type } } : undefined;
            return new Response(source.blob.stream(), init).blob();
          }
        } else if (this.nativeFilePath && size <= 8 * 1024 * 1024) {
          // Native slices allocate the whole range, so a larger or a remote page
          // stays on the chunked reader. The local header is read with the page:
          // on its own it brings read-ahead along, and the page is read twice
          // (#10138). Its extra field is often a few bytes longer than the central
          // directory's, and rarely so long that the page has to be read again.
          const { offset, rawFilename, rawExtraField } = entry;
          const read = async (from: number, to: number) =>
            new Uint8Array(await this.file.slice(offset + from, offset + to).arrayBuffer());
          const bytes = await read(0, 30 + rawFilename.length + rawExtraField.length + 64 + size);
          const start = getStoredDataOffset(bytes.buffer);
          if (start !== null) {
            let page = bytes.subarray(start, start + size);
            if (page.length < size) page = await read(start, start + size);
            if (page.length === size) return new Blob([page], { type });
          }
        }
      }
      return entry.getData(new BlobWriter(type));
    };
    const loadBlob = load((entry: Entry, type?: string) =>
      !entry.directory ? readBlob(entry, type) : null,
    );

    // Prefetch fast-path: foliate-js's EPUB.init() reads container.xml,
    // the OPF, the EPUB3 nav and (if present) the NCX via this very
    // `loadText`. On Tauri we already have those bytes in memory from
    // the Rust `parse_epub_full` command, so we hand them back without
    // touching zip.js. Anything not in the cache falls through to the
    // original zip.js path (CSS/HTML/font assets the reader pulls
    // lazily as the user actually reads stay on the slow path, which
    // is fine -- they're also tiny per-call and async).
    const textCache = prefetch?.textCache;
    const sizesOverride = prefetch?.sizes;

    // In-flight dedupe for spine-text loads.
    //
    // foliate-js's `Section` exposes both `loadText()` and `createDocument()`
    // (which internally re-runs `loadText` + parseFromString). Our nav
    // pipeline (`computeBookNav` and `enrichTocFromNavElements`) needs both
    // the raw HTML (for byte-size math + regex-based fragment locator) and
    // the parsed Document (for CFI computation), so it ends up calling them
    // back-to-back on the same href — without dedupe, every chapter pays for
    // two zip.js inflate calls per `computeBookNav`. On iOS WebView a 100KB
    // chapter inflate is ~3-5ms, so for a 100-section book this costs
    // ~300-500ms per first open. The dedupe is a single Map lookup on the
    // hot path, so the overhead when nothing is in flight is negligible.
    //
    // We intentionally only dedupe *concurrent* requests: as soon as the
    // promise settles, we drop it from the map so we don't retain inflated
    // chapter strings in memory (a long book is megabytes of text). This is
    // safe because the only consumer that cares about reuse — nav
    // computation — issues both calls in the same microtask span.
    const inflight = new Map<string, Promise<string | null>>();
    const dedupedZipLoadText = (name: string, ...args: [string?]): Promise<string | null> => {
      const existing = inflight.get(name);
      if (existing) return existing;
      const p =
        (zipLoadText(name, ...args) as Promise<string | null> | null) ?? Promise.resolve(null);
      const wrapped = Promise.resolve(p).finally(() => {
        // Release as soon as the promise settles; subsequent independent
        // reads will re-inflate (intentional — we don't want a nav-time
        // cache to hold the whole book in RAM).
        if (inflight.get(name) === wrapped) inflight.delete(name);
      });
      inflight.set(name, wrapped);
      return wrapped;
    };

    const loadText = textCache
      ? (name: string, ...args: [string?]) => {
          const cached = textCache.get(name);
          if (cached !== undefined) return Promise.resolve(cached);
          return dedupedZipLoadText(name, ...args);
        }
      : dedupedZipLoadText;

    const getSize = sizesOverride
      ? (name: string) => sizesOverride.get(name) ?? getEntry(name)?.uncompressedSize ?? 0
      : (name: string) => getEntry(name)?.uncompressedSize ?? 0;

    return {
      entries,
      loadText,
      loadBlob,
      getMediaSource,
      getSize,
      getComment,
      comic,
      sha1: undefined,
    };
  }

  /**
   * File name with any duplicate-download marker removed, e.g.
   * `novel.epub (1)` -> `novel.epub`. Some download managers append the marker
   * after the extension, which would otherwise hide the extension from every
   * probe below and drop the file onto the unknown-binary path (issue #5959).
   */
  private get filename(): string {
    return stripDuplicateMarker(this.file.name ?? '');
  }

  private isCBZ(): boolean {
    return (
      this.file.type === 'application/vnd.comicbook+zip' || this.filename.endsWith(`.${EXTS.CBZ}`)
    );
  }

  private isFB2(): boolean {
    return (
      this.file.type === 'application/x-fictionbook+xml' || this.filename.endsWith(`.${EXTS.FB2}`)
    );
  }

  private isFBZ(): boolean {
    return (
      this.file.type === 'application/x-zip-compressed-fb2' ||
      this.filename.endsWith('.fb.zip') ||
      this.filename.endsWith('.fb2.zip') ||
      this.filename.endsWith(`.${EXTS.FBZ}`)
    );
  }

  private isTxt(): boolean {
    // Tolerate MIME params (text/plain;charset=utf-8), uppercase extensions
    // (BOOK.TXT), and a nameless Blob — otherwise a TXT can slip onto the
    // non-text path and yield a null book.
    return (
      this.file.type.startsWith('text/plain') ||
      this.filename.toLowerCase().endsWith(`.${EXTS.TXT}`)
    );
  }

  private isMd(): boolean {
    const name = this.filename.toLowerCase();
    return (
      this.file.type === 'text/markdown' ||
      this.file.type === 'text/x-markdown' ||
      name.endsWith(`.${EXTS.MD}`) ||
      name.endsWith('.markdown')
    );
  }

  private isHtml(): boolean {
    const name = this.filename.toLowerCase();
    return (
      this.file.type.startsWith('text/html') ||
      name.endsWith(`.${EXTS.HTML}`) ||
      name.endsWith('.htm') ||
      name.endsWith('.mhtml') ||
      name.endsWith('.mht')
    );
  }

  public async open(): Promise<{ book: BookDoc; format: BookFormat; epubSnapshot?: string }> {
    let book = null;
    let format: BookFormat = 'EPUB';
    let epubSnapshot: string | undefined;
    if (!this.file.size) {
      throw new Error('File is empty');
    }
    try {
      // A raw .txt has no binary book format, so the checks below all miss and
      // `book` stays null. Convert it to EPUB in-memory first (the same
      // conversion the import path runs) and parse that. The managed library
      // stores the already-converted EPUB, but the Android "Open with" transient
      // path points the book at the original .txt, so it reaches us unconverted.
      // Markdown is rendered to HTML at runtime (no EPUB conversion). Check
      // this BEFORE isTxt() — a .md served as text/plain would otherwise be
      // grabbed by the TXT->EPUB path above.
      if (this.isMd()) {
        const { makeMarkdownBook } = await import('@/utils/md');
        return { book: await makeMarkdownBook(this.file), format: 'MD' };
      }
      // A saved web page (SingleFile, "Save as HTML") is rendered the same way:
      // Readability keeps the article and its inlined images, drops the chrome.
      if (this.isHtml()) {
        const { makeHtmlBook } = await import('@/utils/html');
        return { book: await makeHtmlBook(this.file), format: 'HTML' };
      }
      if (this.isTxt()) {
        const { TxtToEpubConverter } = await import('@/utils/txt');
        const { file: epubFile } = await new TxtToEpubConverter().convert({ file: this.file });
        return await new DocumentLoader(epubFile).open();
      }
      if (await this.isZip()) {
        // EPUB-only fast path: ask Rust to pre-read OPF/nav/ncx + sizes.
        // CBZ/FBZ skip this -- they have no OPF and Rust has no parser
        // for them. We probe `isEPUBLike()` (= isZip but not CBZ/FBZ)
        // so the prefetch RPC only fires when it can actually be used.
        const isEPUBLike = !this.isCBZ() && !this.isFBZ();
        // The central-directory read has no data dependency on the Rust
        // prefetch (which only feeds loadText's textCache/sizes), so start
        // it first and let the two overlap. On Android a multi-MB central
        // directory means N chunked scheme round trips, all of which used
        // to sit in front of EPUB.init().
        const entriesPromise = isEPUBLike ? openZipEntries(this.file) : null;
        // Avoid an unhandled rejection while the Rust prefetch below is still
        // awaited; the rejection still surfaces via the await in makeZipLoader
        // and the catch in open().
        entriesPromise?.catch(() => undefined);
        let prefetch: { textCache: Map<string, string>; sizes: Map<string, number> } | undefined;
        // A snapshot holds what the prefetch reads.
        if (isEPUBLike && this.nativeFilePath && !this.epubSnapshot) {
          const { tryNativePrefetchEpub } = await import('@/utils/tauriEpubBridge');
          const native = await tryNativePrefetchEpub(this.nativeFilePath);
          if (native) {
            prefetch = { textCache: native.textCache, sizes: native.sizes };
          }
        }
        const loader = await this.makeZipLoader(entriesPromise, prefetch);
        const { entries } = loader;
        const bundleText = findBundleText(entries);

        if (loader.comic) {
          const { makeComicBook } = await import('foliate-js/comic-book.js');
          if (this.widePages) {
            const { measureWidePages, trackWidePages } = await import('@/utils/spread');
            const { known, onFound } = this.widePages;
            const pages = trackWidePages(loader, onFound);
            book = await makeComicBook(pages.loader, this.file);
            pages.attach(
              book.sections,
              known ?? (await measureWidePages(this.file, entries, this.nativeFilePath)),
            );
          } else {
            book = await makeComicBook(loader, this.file);
          }
          // Don't make extra range requests for streamed books.
          if (this.nativeFilePath || !('url' in this.file)) {
            const { comicThumbnail } = await import('@/app/reader/utils/pageThumbnails');
            const { sections } = book;
            Object.assign(book, {
              getPageThumbnail: (index: number, size: number) =>
                comicThumbnail(loader.loadBlob, sections[index]?.id, size),
            });
          }
          format = 'CBZ';
        } else if (this.isFBZ()) {
          const entry = entries.find((entry) => entry.filename.endsWith(`.${EXTS.FB2}`));
          const blob = await loader.loadBlob((entry ?? entries[0]!).filename);
          const { makeFB2 } = await import('foliate-js/fb2.js');
          book = await makeFB2(blob);
          format = 'FBZ';
        } else if (bundleText) {
          // Rendered like a .md, each section's images read from the zip as it
          // loads. A TextPack's text is always text.md, so the zip names the book.
          const text = (await loader.loadText(bundleText.filename)) ?? '';
          const name = this.filename.replace(/\.(?:zip|textpack)$/i, '');
          const { makeMarkdownBook } = await import('@/utils/md');
          const findLegacyName = makeLegacyNameFinder(entries, bundleText);
          const load = async (path: string | null) => {
            const type = path?.toLowerCase().endsWith('.svg') ? 'image/svg+xml' : undefined;
            return path ? ((await loader.loadBlob(path, type)) as Blob | null) : null;
          };
          book = await makeMarkdownBook(
            new File([text], `${name}.md`),
            async (src) =>
              (await load(resolveBundlePath(bundleText.filename, src))) ??
              (await load(findLegacyName(src))),
          );
          format = 'TEXTBUNDLE';
        } else {
          const { EPUB } = await import('foliate-js/epub.js');
          const epub = await new EPUB(loader).init({
            snapshot: this.epubSnapshot,
            takeSnapshot: !this.epubSnapshot,
          });
          epubSnapshot = epub.snapshot;
          book = Object.assign(epub, { getMediaSource: loader.getMediaSource });
          await countNarratedText(book as unknown as BookDoc);
          format = 'EPUB';
        }
      } else if (await this.isPDF()) {
        await configurePDFWorker();
        const { makePDF } = await import('foliate-js/pdf.js');
        book = await makePDF(this.file);
        format = 'PDF';
      } else if (await (await import('foliate-js/mobi.js')).isMOBI(this.file)) {
        const fflate = await import('foliate-js/vendor/fflate.js');
        const { MOBI } = await import('foliate-js/mobi.js');
        book = await new MOBI({ unzlib: fflate.unzlibSync }).open(this.file);
        const ext = this.filename.split('.').pop()?.toLowerCase();
        switch (ext) {
          case 'azw':
            format = 'AZW';
            break;
          case 'azw3':
            format = 'AZW3';
            break;
          default:
            format = 'MOBI';
        }
      } else if (this.isFB2()) {
        const { makeFB2 } = await import('foliate-js/fb2.js');
        book = await makeFB2(this.file);
        format = 'FB2';
      }
    } catch (e: unknown) {
      console.error('Failed to open document:', e);
      if (e instanceof Error && e.message?.includes('not a valid zip')) {
        throw new Error('Unsupported or corrupted book file');
      }
      throw e;
    }
    return { book, format, epubSnapshot } as {
      book: BookDoc;
      format: BookFormat;
      epubSnapshot?: string;
    };
  }
}

export const getDirection = (doc: Document) => {
  const { defaultView } = doc;
  let { writingMode, direction } = defaultView!.getComputedStyle(doc.body);
  // Some EPUBs set writing-mode on the first child of body instead of body itself
  if (!writingMode || writingMode === 'horizontal-tb') {
    const firstChild = doc.body.querySelector(':scope > :not([cfi-inert])');
    if (firstChild) {
      const childStyle = defaultView!.getComputedStyle(firstChild);
      if (childStyle.writingMode === 'vertical-rl' || childStyle.writingMode === 'vertical-lr') {
        writingMode = childStyle.writingMode;
      }
    }
  }
  const vertical = writingMode === 'vertical-rl' || writingMode === 'vertical-lr';
  // `vertical-rl` (Japanese/Chinese vertical) advances columns right-to-left even
  // though its computed `direction` stays `ltr`, so the writing mode itself marks
  // it RTL. Without this the reading ruler and page turns run backwards (#4865).
  const rtl =
    writingMode === 'vertical-rl' ||
    doc.body.dir === 'rtl' ||
    direction === 'rtl' ||
    doc.documentElement.dir === 'rtl';
  return { vertical, rtl };
};

/**
 * Which way the reader turns pages, for a section whose own direction is
 * `documentRtl` (from {@link getDirection}).
 *
 * `page-progression-direction` is a publication-wide declaration, so it settles
 * the direction for every section: a book that mixes vertical and horizontal
 * chapters must not turn its pages one way in one and the other way in the
 * next. Only `ltr`/`rtl` bind — `default`, or no attribute at all, leaves the
 * choice to us, and there the document decides.
 *
 * A writing mode the reader picked in Settings stays above all of it: it is an
 * explicit instruction, and `vertical-rl` reads right-to-left by definition,
 * whatever the book's spine says.
 */
export const getPageProgressionRTL = (
  writingMode: string,
  bookDir: string | undefined,
  documentRtl: boolean,
) =>
  writingMode.includes('rl')
    ? true
    : bookDir === 'rtl'
      ? true
      : bookDir === 'ltr'
        ? false
        : documentRtl;

export const getFileExtFromMimeType = (mimeType?: string): string => {
  if (!mimeType) return '';

  for (const format in MIMETYPES) {
    const list = MIMETYPES[format as BookFormat];
    if (list.includes(mimeType)) {
      return EXTS[format as BookFormat];
    }
  }
  return '';
};

export const getMimeTypeFromFileExt = (ext: string): string => {
  ext = ext.toLowerCase();
  for (const format in EXTS) {
    if (EXTS[format as BookFormat] === ext) {
      const mimeTypes = MIMETYPES[format as BookFormat];
      return mimeTypes[0] || 'application/octet-stream';
    }
  }
  return 'application/octet-stream';
};

export const convertBlobUrlToDataUrl = async (source: string | Blob): Promise<string> => {
  const blob = await imageBlob(source);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
};
