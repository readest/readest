import type { Book } from '@/types/book';
import type { FileSystem } from '@/types/system';
import { EXTS } from '@/libs/document';
import { getDir, getLocalBookFilename } from '@/utils/book';
import { isContentURI, isValidURL } from '@/utils/misc';
import { isPseStreamFileName } from './opds/pseStream';
import { canAccessOpdsArchiveHash, isOpdsArchiveHash } from './opds/archiveSource';
import { resolveOpdsArchiveSource } from './opds/archiveHistory';
import {
  createOpdsArchiveFetcher,
  isOpdsArchiveUrl,
  parseOpdsArchiveUrl,
} from './opds/archiveStream';
import { isFeedBookUrl } from '@/services/rss/feedBookUrl';
import { findABSServerById } from '@/store/absServerStore';
import { createAbsEbookFetcher } from '@/services/audiobookshelf/ebookFetch';
import { buildAbsEbookUrl, isAbsEbook, parseAbsFilePath } from '@/utils/audiobook';

export type BookContentSource =
  | { kind: 'managed'; path: string; base: 'Books'; legacy?: boolean }
  | { kind: 'external'; path: string; base: 'None' }
  | { kind: 'url'; path: string; base: 'None'; fetcher?: typeof fetch }
  | { kind: 'stream'; path: string; base: 'None'; scheme: 'pse' }
  | { kind: 'feed'; path: string; base: 'None' }
  | { kind: 'missing' };

export type BookFileContentSource = Extract<
  BookContentSource,
  { kind: 'managed' | 'external' | 'url' }
>;

export function isBookFileContentSource(
  source: BookContentSource,
): source is BookFileContentSource {
  return source.kind === 'managed' || source.kind === 'external' || source.kind === 'url';
}

async function resolveLegacyManagedSource(
  fs: FileSystem,
  book: Book,
): Promise<BookContentSource | null> {
  try {
    const bookDir = getDir(book);
    const files = await fs.readDir(bookDir, 'Books');
    const bookFile = files.find((f) => f.path.endsWith(`.${EXTS[book.format]}`));
    if (!bookFile) return null;
    return { kind: 'managed', path: `${bookDir}/${bookFile.path}`, base: 'Books', legacy: true };
  } catch {
    return null;
  }
}

export async function resolveBookContentSource(
  fs: FileSystem,
  book: Book,
  { resolveOpdsArchive = true }: { resolveOpdsArchive?: boolean } = {},
): Promise<BookContentSource> {
  // Prefer the managed copy when it exists; book.filePath is device-local and
  // can outlive a prior in-place/import mode.
  if (!canAccessOpdsArchiveHash(book.hash)) return { kind: 'missing' };
  const managedPath = getLocalBookFilename(book);
  if (await fs.exists(managedPath, 'Books')) {
    return { kind: 'managed', path: managedPath, base: 'Books' };
  }

  if (isAbsEbook(book)) {
    const parsed = parseAbsFilePath(book.filePath);
    if (parsed) {
      const server = findABSServerById(parsed.serverId);
      if (server) {
        return {
          kind: 'url',
          path: buildAbsEbookUrl(server, parsed.itemId),
          base: 'None',
          // The fetcher, not the path, owns the token: it re-reads the store's
          // current one on every range request and refreshes on a 401.
          fetcher: createAbsEbookFetcher(server, parsed.itemId),
        };
      }
    }
  }

  if (book.filePath) {
    // Android "Open with Readest" hands us a content:// URI as the
    // book.filePath (e.g. content://media/external/file/1322). Tauri's
    // fs.exists() doesn't understand content URIs and returns false,
    // which would route us to `missing` here even though the URI is
    // perfectly readable through appService.openFile (which copies the
    // content to Cache on demand). Skip the existence probe for URIs
    // we know openFile knows how to resolve.
    if (isContentURI(book.filePath)) {
      return { kind: 'external', path: book.filePath, base: 'None' };
    }
    if (await fs.exists(book.filePath, 'None')) {
      return { kind: 'external', path: book.filePath, base: 'None' };
    }
  }

  if (book.url) {
    if (isFeedBookUrl(book.url)) {
      return { kind: 'feed', path: book.url, base: 'None' };
    }
    if (isPseStreamFileName(book.url)) {
      return { kind: 'stream', path: book.url, base: 'None', scheme: 'pse' };
    }
    if (isOpdsArchiveUrl(book.url)) {
      const data = parseOpdsArchiveUrl(book.url);
      return {
        kind: 'url',
        path: data.url,
        base: 'None',
        fetcher: createOpdsArchiveFetcher(data),
      };
    }
    if (isValidURL(book.url)) {
      return { kind: 'url', path: book.url, base: 'None' };
    }
  }

  if (isOpdsArchiveHash(book.hash)) {
    const source = resolveOpdsArchive && (await resolveOpdsArchiveSource(book));
    if (!source) return { kind: 'missing' };
    return {
      kind: 'url',
      path: source.url,
      base: 'None',
      fetcher: createOpdsArchiveFetcher({ url: source.url, catalogId: source.catalog.id }),
    };
  }
  const legacyManagedSource = await resolveLegacyManagedSource(fs, book);
  return legacyManagedSource ?? { kind: 'missing' };
}
