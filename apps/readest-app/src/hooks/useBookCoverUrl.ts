import { useEffect, useState, type RefObject } from 'react';
import type { Book } from '@/types/book';
import { readWebCover } from '@/services/webBookCovers';
import { observeCoverForThumbnail } from '@/services/coverThumbnailService';

// Large scans are decoded a few at a time, the ones on screen first. A fast
// scroll unmounts the covers it passes, which takes them out, but a group's
// strip in the list keeps them.
const MAX_DECODES = 3;
const waiting = new Map<() => Promise<void>, Element>();
let decodes = 0;

const isOnScreen = (tile: Element) => {
  const { top, right, bottom, left } = tile.getBoundingClientRect();
  return bottom > 0 && right > 0 && top < window.innerHeight && left < window.innerWidth;
};

function decodeNext() {
  if (decodes >= MAX_DECODES) return;
  const next = [...waiting].find(([, tile]) => isOnScreen(tile)) ?? [...waiting][0];
  if (!next) return;
  const [load] = next;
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
    const tile = target?.current;
    const request = () => {
      if (!thumbnail || !tile) return void load();
      waiting.set(load, tile);
      decodeNext();
    };
    const stop = tile ? observeCoverForThumbnail(tile, request) : request();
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
