import * as CFI from 'foliate-js/epubcfi.js';
import type { BookConfig } from '@/types/book';

/**
 * True while the start of the page at `from` is still on the page at `now`: a
 * new font size, margin or window size moves the edges of the page, not the
 * reader.
 */
export const isStillOnPage = (from: string, now: string): boolean => {
  if (from === now) return true;
  try {
    const start = CFI.collapse(from);
    const nowStart = CFI.collapse(now);
    const order = CFI.compare(start, nowStart);
    // The end belongs to the next page, so turning back one page is a move.
    return order === 0 || (order > 0 && CFI.compare(start, CFI.collapse(now, true)) < 0);
  } catch {
    return false;
  }
};

/**
 * When the page of `config.location` was turned to. `updatedAt` also moves when
 * a setting or a note is saved, so it can't tell which device read last (#9374).
 * Undefined when the location changed without being stamped.
 */
export const getPositionTime = (config?: Partial<BookConfig> | null): number | undefined => {
  const { positionTime, location } = config ?? {};
  return positionTime && location && isStillOnPage(positionTime.location, location)
    ? positionTime.at
    : undefined;
};

/**
 * True while a book is where it opened at here for the first time. Saving that
 * page stamps `updatedAt`, so it looks newer than where another device read.
 */
export const isFirstOpenPage = (config?: Partial<BookConfig> | null): boolean =>
  !!config?.positionTime?.isFirst && getPositionTime(config) !== undefined;
