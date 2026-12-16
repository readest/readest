import type { Book } from '@/types/book';
import { getCoverFilename } from '@/utils/book';
import { LRUCache } from '@/utils/lru';
import { getInitializedAppService } from './environment';

// Keep the last few rows of small covers for a scroll back. Key by the library
// record so a replacement or reimport cannot reuse the previous file.
type CoverBook = Pick<Book, 'hash' | 'coverHash'>;
const covers = new LRUCache<CoverBook, { version: string; request: Promise<File | null> }>(96);

export function readWebCover(book: CoverBook) {
  const service = getInitializedAppService();
  if (!book.hash || service?.appPlatform !== 'web') return;
  const version = `${book.hash}:${book.coverHash ?? ''}`;
  const current = covers.get(book);
  if (current?.version === version) return current.request;
  const request = service.openFile(getCoverFilename(book), 'Books').catch(() => null);
  covers.set(book, { version, request });
  void request.then((file) => {
    // A missing file can arrive later during sync.
    if ((!file || file.size > 512 * 1024) && covers.get(book)?.request === request)
      covers.delete(book);
  });
  return request;
}
