import type { Book } from '@/types/book';
import { getBookshelfField } from '@/services/bookshelves/fields';
import { isAudiobook } from './audiobook';
import {
  comicSeries,
  compareComicChapters,
  formatPublisher,
  getPrimaryLanguage,
  parseSeriesPosition,
  seriesLabel,
} from './book';
import { comicReleaseKind } from './comicFilename';
import { isValidLang } from './lang';

const status = getBookshelfField('status')!;
const isFinished = (book: Book) => status.read(book) === 'finished';
const isNumbered = (book: Book) => seriesLabel(book) !== undefined;

const seriesNumber = (book: Book) => parseSeriesPosition(seriesLabel(book)) ?? Infinity;

const kindOf = (book: Book) =>
  book.format === 'CBZ' ? comicReleaseKind(book.originalFilename ?? '') : undefined;

const languageOf = (book: Book) => {
  const language = [book.metadata?.language].flat()[0];
  return isValidLang(language) ? getPrimaryLanguage(language) : undefined;
};

/** How many of the details that tell two releases of one book apart are the same. */
const likeness = (a: Book, b: Book) =>
  [
    (book: Book) => book.format,
    (book: Book) => String(book.metadata?.language ?? ''),
    (book: Book) => book.metadata?.translator ?? '',
    (book: Book) => formatPublisher(book.metadata?.publisher || ''),
  ].filter((read) => read(a) === read(b)).length;

/**
 * The books of the library that make up one series with `book`, itself included,
 * in reading order: the ones in its language, each number once. Volumes and the
 * chapters inside them are two releases of the same story; chapters that go on
 * after the last volume are not.
 */
export const releaseOf = (book: Book, library: Book[]): Book[] => {
  const name = book.metadata?.series?.trim();
  const language = languageOf(book);
  const books = library.filter((other) => {
    if (!name || other.hash === book.hash || other.metadata?.series?.trim() !== name) return false;
    const otherLanguage = languageOf(other);
    return (
      isAudiobook(other) === isAudiobook(book) &&
      (!language || !otherLanguage || language === otherLanguage)
    );
  });
  books.push(book);
  const numbers = (kind: 'volume' | 'chapter') =>
    books
      .filter((other) => kindOf(other) === kind)
      .map((other) => parseSeriesPosition(comicSeries(other)?.volume) ?? seriesNumber(other));
  const overlap = Math.min(...numbers('chapter')) <= Math.max(...numbers('volume'));
  const kind = overlap ? kindOf(book) : undefined;

  const rank = (other: Book) =>
    other === book ? Infinity : likeness(other, book) + (isFinished(other) ? 10 : 0);
  const release: Book[] = [];
  for (const other of books.sort(compareComicChapters)) {
    if (kind && kind !== (kindOf(other) ?? kind)) continue;
    const previous = release.at(-1);
    if (previous && isNumbered(other) && !compareComicChapters(previous, other)) {
      if (rank(other) > rank(previous)) release[release.length - 1] = other;
    } else release.push(other);
  }
  return release;
};

/** The book that follows `book` in its series, whether or not it was read before. */
export const nextInSeries = (book: Book, library: Book[]): Book | undefined => {
  if (!isNumbered(book)) return;
  const release = releaseOf(book, library);
  const next = release[release.indexOf(book) + 1];
  return next && isNumbered(next) ? next : undefined;
};

/**
 * How far a series has been read. `upcoming` starts with the book to continue
 * with; both it and the counts cover only the release that was read last.
 */
export const seriesProgress = (books: Book[]) => {
  const series = [...books].sort(compareComicChapters);
  let last: Book | undefined;
  for (const book of series) {
    if (status.read(book) !== 'reading' && !isFinished(book)) continue;
    if (!last || book.updatedAt >= last.updatedAt) last = book;
  }
  const from = last ?? series[0];
  if (!from) return { finished: 0, total: 0, upcoming: [], started: false };

  const release = releaseOf(from, series);
  const open = (some: Book[]) =>
    some.filter(
      (book) =>
        ['unread', 'reading'].includes(status.read(book) as string) &&
        (isNumbered(book) || book === last),
    );
  // Books skipped on the way come last, once nothing is left ahead.
  const ahead = open(release.slice(release.indexOf(from)));
  return {
    finished: release.filter(isFinished).length,
    total: release.length,
    upcoming: ahead.length ? ahead : open(release),
    started: !!last,
  };
};

/** The first and last whole number skipped between two neighbours, if any. */
export const missingBetween = (book: Book, next: Book): [number, number] | undefined => {
  // Chapter numbers may start again, or go on, with a new volume.
  if (kindOf(next) !== 'volume' && comicSeries(book)?.volume !== comicSeries(next)?.volume) return;
  const first = Math.floor(seriesNumber(book)) + 1;
  const last = Math.ceil(seriesNumber(next)) - 1;
  return first <= last && Number.isFinite(last) ? [first, last] : undefined;
};
