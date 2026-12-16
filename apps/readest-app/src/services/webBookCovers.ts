import type { Book } from '@/types/book';
import { getCoverFilename } from '@/utils/book';
import { LRUCache } from '@/utils/lru';
import { getInitializedAppService } from './environment';

// Keep the last few rows of small covers for a scroll back. Keyed by the cover
// hash, so a replaced cover is read again while a status save reuses the read.
type CoverBook = Pick<Book, 'hash' | 'coverHash'>;
const covers = new LRUCache<string, Promise<File | null>>(96);

export function readWebCover(book: CoverBook) {
  const service = getInitializedAppService();
  if (!book.hash || service?.appPlatform !== 'web') return;
  const key = `${book.hash}:${book.coverHash ?? ''}`;
  const cached = covers.get(key);
  if (cached) return cached;
  const request = service.openFile(getCoverFilename(book), 'Books').catch(() => null);
  covers.set(key, request);
  void request.then((file) => {
    // A missing file can arrive later during sync.
    if ((!file || file.size > 512 * 1024) && covers.get(key) === request) covers.delete(key);
  });
  return request;
}
