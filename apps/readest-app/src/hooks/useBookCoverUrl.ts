import { useEffect, useState, type RefObject } from 'react';
import type { Book } from '@/types/book';
import { readWebCover } from '@/services/webBookCovers';
import { observeCoverForThumbnail } from '@/services/coverThumbnailService';

export function useBookCoverUrl(book?: Book | null, target?: RefObject<Element | null>) {
  const [loaded, setLoaded] = useState<{ book: Book; url: string }>();
  useEffect(() => {
    if (!book || book.deletedAt || book.coverImageUrl !== undefined) return;
    let url: string | undefined;
    let active = true;
    const load = () => {
      void readWebCover(book)?.then((file) => {
        if (!active || !file) return;
        url = URL.createObjectURL(file);
        setLoaded({ book, url });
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
  }, [book, book?.hash, book?.coverHash, book?.coverImageUrl, book?.deletedAt, target]);

  return book && book.coverImageUrl === undefined && loaded?.book === book
    ? loaded.url
    : (book?.coverImageUrl ?? null);
}
