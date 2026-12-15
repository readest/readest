import type { Book } from '@/types/book';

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

const visibilityCallbacks = new WeakMap<Element, Set<VisibilityCallback>>();
let visibilityObserver: IntersectionObserver | null = null;

const getVisibilityObserver = (): IntersectionObserver => {
  visibilityObserver ??= new IntersectionObserver(
    (entries, observer) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const callbacks = visibilityCallbacks.get(entry.target);
        visibilityCallbacks.delete(entry.target);
        observer.unobserve(entry.target);
        if (callbacks) {
          for (const callback of [...callbacks]) {
            try {
              callback();
            } catch {
              // Isolate failing cover callbacks so remaining observers still run
            }
          }
        }
      }
    },
    { rootMargin: '400px' },
  );
  return visibilityObserver;
};

/**
 * Runs once when a rendered cover reaches the viewport prefetch margin. The
 * observer is shared because grouped list rows can contain hundreds of covers,
 * and multiple callbacks on the same element (e.g. native thumbnail + OPDS
 * cover fetch) coexist independently.
 */
export const observeCoverForThumbnail = (
  element: Element,
  onVisible: VisibilityCallback,
): (() => void) => {
  if (typeof IntersectionObserver === 'undefined') {
    try {
      onVisible();
    } catch {
      // Isolate callback error
    }
    return () => {};
  }

  let callbacks = visibilityCallbacks.get(element);
  if (!callbacks) {
    callbacks = new Set();
    visibilityCallbacks.set(element, callbacks);
    getVisibilityObserver().observe(element);
  }
  callbacks.add(onVisible);

  return () => {
    const existing = visibilityCallbacks.get(element);
    if (!existing) return;
    existing.delete(onVisible);
    if (existing.size === 0) {
      visibilityCallbacks.delete(element);
      visibilityObserver?.unobserve(element);
    }
  };
};

/** The worker's cache layout, from src-tauri/src/cover_thumbnail.rs. */
export const COVER_THUMBNAIL_CACHE_DIR = 'cover-thumbnails/v1';

export const getCoverThumbnailFilename = (book: Book): string =>
  `${book.hash}-${book.coverHash ?? 'legacy'}.jpg`;

export const buildCoverThumbnailRequests = (books: Book[]): CoverThumbnailRequest[] =>
  books
    .filter((book) => !book.deletedAt && !book.opdsSource?.virtual)
    .map((book) => ({
      bookHash: book.hash,
      coverHash: book.coverHash ?? null,
    }));
