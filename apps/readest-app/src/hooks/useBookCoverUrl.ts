import { useEffect, useState, type RefObject } from 'react';
import type { Book } from '@/types/book';
import { readWebCover } from '@/services/webBookCovers';
import { observeCoverForThumbnail } from '@/services/coverThumbnailService';

// Large scans are decoded a few at a time, in shelf order. A fast scroll takes
// the covers it passes out again, so the ones on screen don't wait for them.
const MAX_DECODES = 3;
const waiting = new Set<() => Promise<void>>();
let decodes = 0;

function decodeNext() {
  const [load] = waiting;
  if (!load || decodes >= MAX_DECODES) return;
  waiting.delete(load);
  decodes++;
  void load().finally(() => {
    decodes--;
    decodeNext();
  });
}

export function useBookCoverUrl(book?: Book | null, target?: RefObject<Element | null>) {
  // Keyed by the cover, not the Book object: a progress or status save replaces
  // the object, and must not blank and read again a cover that did not change.
  const hash = book?.hash;
  const coverHash = book?.coverHash;
  const coverImageUrl = book?.coverImageUrl;
  // A comic's cover is often a full scan, which the shelf shows scaled down. An
  // import, a sync or an edit leaves the whole cover on the book as a blob URL.
  const thumbnail = !!target && book?.format === 'CBZ';
  const key =
    book &&
    !book.deletedAt &&
    (coverImageUrl === undefined || (thumbnail && coverImageUrl?.startsWith('blob:')))
      ? `${hash}:${coverHash ?? ''}:${coverImageUrl ?? ''}`
      : null;
  const [loaded, setLoaded] = useState<{ key: string; url: string }>();
  useEffect(() => {
    if (!key || !hash) return;
    let url: string | undefined;
    let active = true;
    const load = async () => {
      const file = await readWebCover({ hash, coverHash, coverImageUrl }, thumbnail);
      if (!active || !file) return;
      url = URL.createObjectURL(file);
      setLoaded({ key, url });
    };
    const request = () => {
      if (!thumbnail) return void load();
      waiting.add(load);
      decodeNext();
    };
    const stop = target?.current ? observeCoverForThumbnail(target.current, request) : request();
    return () => {
      active = false;
      waiting.delete(load);
      stop?.();
      if (url) {
        URL.revokeObjectURL(url);
        setLoaded(undefined);
      }
    };
  }, [key, hash, coverHash, coverImageUrl, target, thumbnail]);

  return key && loaded?.key === key ? loaded.url : (coverImageUrl ?? null);
}
