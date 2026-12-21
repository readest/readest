import type { Book } from '@/types/book';
import { md5 } from '@/utils/md5';
import { isFeedBook } from './rss/feedBookUrl';

export const COVER_THUMBNAIL_READY_EVENT = 'cover-thumbnail-ready';

export interface CoverThumbnailRequest {
  bookHash: string;
  coverHash: string | null;
}

export interface CoverThumbnailReadyPayload {
  bookHash: string;
  coverHash: string | null;
  thumbnailPath: string;
}

type VisibilityCallback = () => void;

const visibilityCallbacks = new WeakMap<Element, VisibilityCallback>();
let visibilityObserver: IntersectionObserver | null = null;

const getVisibilityObserver = (): IntersectionObserver => {
  visibilityObserver ??= new IntersectionObserver(
    (entries, observer) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const callback = visibilityCallbacks.get(entry.target);
        visibilityCallbacks.delete(entry.target);
        observer.unobserve(entry.target);
        callback?.();
      }
    },
    { rootMargin: '400px' },
  );
  return visibilityObserver;
};

/**
 * Runs once when a rendered cover reaches the viewport prefetch margin. The
 * observer is shared because grouped list rows can contain hundreds of covers.
 */
export const observeCoverForThumbnail = (
  element: Element,
  onVisible: VisibilityCallback,
): (() => void) => {
  if (typeof IntersectionObserver === 'undefined') {
    onVisible();
    return () => {};
  }

  visibilityCallbacks.set(element, onVisible);
  getVisibilityObserver().observe(element);
  return () => {
    visibilityCallbacks.delete(element);
    visibilityObserver?.unobserve(element);
  };
};

/** The worker's cache layout, from src-tauri/src/cover_thumbnail.rs. */
export const COVER_THUMBNAIL_CACHE_DIR = 'cover-thumbnails/v1';

// Older subscriptions could cache the generated image under the custom cover's
// hash. A local edit or successful download can repair it without changing that hash.
export const getCoverThumbnailHash = (book: Book): string | null => {
  const hash = book.coverHash ?? null;
  if (!hash || !isFeedBook(book)) return hash;
  return md5(`${hash}:${book.coverUpdatedAt ?? ''}:${book.coverDownloadedAt ?? ''}`);
};

export const getCoverThumbnailFilename = (book: Book): string =>
  `${book.hash}-${getCoverThumbnailHash(book) ?? 'legacy'}.jpg`;

export const buildCoverThumbnailRequests = (books: Book[]): CoverThumbnailRequest[] =>
  books
    .filter((book) => !book.deletedAt)
    .map((book) => ({
      bookHash: book.hash,
      coverHash: getCoverThumbnailHash(book),
    }));
