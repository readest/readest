import type { Book } from '@/types/book';
import type { FileSystem } from '@/types/system';
import { EXTS } from '@/libs/document';
import { getDir, getLocalBookFilename } from '@/utils/book';
import { isContentURI, isValidURL, makeSafeFilename } from '@/utils/misc';
import { isPseStreamFileName } from './opds/pseStream';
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
    const ext = `.${EXTS[book.format]}`;
    // Older readers sometimes saved the full filename as the source title.
    const name = makeSafeFilename(book.sourceTitle || '');
    const file =
      name.endsWith(ext) && (await fs.exists(`${bookDir}/${name}`, 'Books').catch(() => false))
        ? name
        : fs.findFileByExtension
          ? await fs.findFileByExtension(bookDir, 'Books', ext)
          : (await fs.readDir(bookDir, 'Books')).find((f) => f.path.endsWith(ext))?.path;
    if (!file) return null;
    return { kind: 'managed', path: `${bookDir}/${file}`, base: 'Books', legacy: true };
  } catch {
    return null;
  }
}

export async function resolveBookContentSource(
  fs: FileSystem,
  book: Book,
): Promise<BookContentSource> {
  // Prefer the managed copy when it exists; book.filePath is device-local and
  // can outlive a prior in-place/import mode.
  const managedPath = getLocalBookFilename(book);
  if (await fs.exists(managedPath, 'Books')) {
    return { kind: 'managed', path: managedPath, base: 'Books' };
  }

  if (isAbsEbook(book)) {
    // The download was named after sourceTitle, which opening the book and the
    // library sync each rewrite (#8765), so find it by its extension instead.
    if (book.absDownloadedAt) {
      const downloaded = await resolveLegacyManagedSource(fs, book);
      if (downloaded) return downloaded;
    }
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
    if (isValidURL(book.url)) {
      return { kind: 'url', path: book.url, base: 'None' };
    }
  }

  const legacyManagedSource = await resolveLegacyManagedSource(fs, book);
  return legacyManagedSource ?? { kind: 'missing' };
}
