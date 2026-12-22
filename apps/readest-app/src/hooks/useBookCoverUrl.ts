import { useEffect, useState, type RefObject } from 'react';
import type { Book } from '@/types/book';
import { readWebCover } from '@/services/webBookCovers';
import { observeCoverForThumbnail } from '@/services/coverThumbnailService';

export function useBookCoverUrl(book?: Book | null, target?: RefObject<Element | null>) {
  // Keyed by the cover, not the Book object: a progress or status save replaces
  // the object, and must not blank and read again a cover that did not change.
  const hash = book?.hash;
  const coverHash = book?.coverHash;
  const thumbnail = !!target && book?.format === 'CBZ';
  const key =
    book && !book.deletedAt && book.coverImageUrl === undefined
      ? `${hash}:${coverHash ?? ''}`
      : null;
  const [loaded, setLoaded] = useState<{ key: string; url: string }>();
  useEffect(() => {
    if (!key || !hash) return;
    let url: string | undefined;
    let active = true;
    const load = () => {
      void readWebCover({ hash, coverHash }, thumbnail)?.then((file) => {
        if (!active || !file) return;
        url = URL.createObjectURL(file);
        setLoaded({ key, url });
      });
    };
    const stop = target?.current ? observeCoverForThumbnail(target.current, load) : load();
    return () => {
      active = false;
      stop?.();
      if (url) {
        URL.revokeObjectURL(url);
        setLoaded(undefined);
      }
    };
  }, [key, hash, coverHash, target, thumbnail]);

  return key && loaded?.key === key ? loaded.url : (book?.coverImageUrl ?? null);
}
