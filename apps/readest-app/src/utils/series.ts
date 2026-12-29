import type { Book } from '@/types/book';
import { getBookshelfField } from '@/services/bookshelves/fields';
import { isAudiobook } from './audiobook';
import {
  comicSeries,
  compareComicChapters,
  formatPublisher,
  getContributorNames,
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

/** The number of the volume a comic is one part of, if known. */
const volumeAround = (book: Book) =>
  kindOf(book) === 'volume' ? undefined : parseSeriesPosition(comicSeries(book)?.volume);

const languageOf = (book: Book) => {
  const language = [book.metadata?.language].flat()[0];
  return isValidLang(language) ? getPrimaryLanguage(language) : undefined;
};

// An EPUB can give a translator as an object, with more than the name.
const translatorOf = (book: Book) => getContributorNames(book.metadata?.translator).join(', ');
const publisherOf = (book: Book) => formatPublisher(book.metadata?.publisher || '');

/** How many of the details that tell two releases of one book apart are the same. */
const likeness = (a: Book, b: Book) =>
  [
    (book: Book) => book.format,
    (book: Book) => String(book.metadata?.language ?? ''),
    translatorOf,
    publisherOf,
  ].filter((read) => read(a) === read(b)).length;

/**
 * The books that tell the story of `book` again in another form: a comic next to
 * the novel it was made from, or volumes next to the chapters inside them. What
 * goes on where the other one ends is the same release.
 */
const otherReleases = (book: Book, books: Book[]): Set<Book> => {
  const comics = books.filter((other) => other.format === 'CBZ');
  const texts = books.filter((other) => other.format !== 'CBZ');
  const numbers = new Set(texts.filter(isNumbered).map(seriesNumber));
  if (comics.some((comic) => numbers.has(seriesNumber(comic)))) {
    const same = book.format === 'CBZ' ? comics : texts;
    const others = book.format === 'CBZ' ? texts : comics;
    return new Set([...others, ...otherReleases(book, same)]);
  }

  const volumes = books.filter((other) => kindOf(other) === 'volume');
  const chapters = books.filter((other) => kindOf(other) === 'chapter');
  const firstLoose = Math.min(
    ...chapters.filter((c) => volumeAround(c) === undefined).map(seriesNumber),
  );
  const volumeNumbers = volumes.map(seriesNumber);
  // Which volume a loose chapter is in isn't known: the first one stands for all.
  const looseInside = firstLoose <= Math.max(...volumeNumbers);
  const inside = chapters.filter((c) => {
    const volume = volumeAround(c);
    return volume === undefined ? looseInside : volumeNumbers.includes(volume);
  });
  if (!inside.length) return new Set();
  const readInside = inside.filter(isFinished).length > volumes.filter(isFinished).length;
  const byChapter = inside.includes(book) || (!volumes.includes(book) && readInside);
  return new Set(byChapter ? volumes : inside);
};

/**
 * The books of the library that make up one series with `book`, itself included,
 * in reading order: the ones in its language and release, each number once.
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
  const others = otherReleases(book, books);

  const rank = (other: Book) =>
    other === book ? Infinity : likeness(other, book) + (isFinished(other) ? 10 : 0);
  const candidates = books.filter((other) => !others.has(other));
  // Comics go by volume first. Next to other books, those count as volumes too.
  const isMixed = candidates.some((other) => other.format !== 'CBZ');
  const place = (other: Book) => volumeAround(other) ?? seriesNumber(other);
  const compare = (a: Book, b: Book) =>
    (isMixed && place(a) - place(b)) || compareComicChapters(a, b);
  const release: Book[] = [];
  for (const other of candidates.sort(compare)) {
    const previous = release.at(-1);
    if (previous && isNumbered(other) && !compare(previous, other)) {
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
 * When a book was last read. An upload moves `updatedAt` of a finished one, and
 * one without a date was finished before all that have it.
 */
const lastRead = (book: Book) =>
  isFinished(book) ? (book.readingStatusUpdatedAt ?? 0) : book.updatedAt;

/**
 * How far a series has been read. `upcoming` starts with the book to continue
 * with; both it and the counts cover only the release that was read last.
 */
export const seriesProgress = (books: Book[]) => {
  const series = [...books].sort(compareComicChapters);
  let last: Book | undefined;
  for (const book of series) {
    if (status.read(book) !== 'reading' && !isFinished(book)) continue;
    if (!last || lastRead(book) >= lastRead(last)) last = book;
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
  const ahead = open(release.slice(last && release.indexOf(last)));
  return {
    finished: release.filter(isFinished).length,
    total: release.length,
    upcoming: ahead.length ? ahead : open(release),
    started: !!last,
  };
};

/** The first and last whole number skipped between two neighbours, if any. */
export const missingBetween = (book: Book, next: Book): [number, number] | undefined => {
  const volume = volumeAround(book);
  let number = seriesNumber(book);
  if (kindOf(next) === 'volume') number = volume ?? number;
  // Chapter numbers may start again, or go on, with a new volume.
  else if (next.format === 'CBZ' && comicSeries(book)?.volume !== comicSeries(next)?.volume) return;
  else if (next.format !== 'CBZ' && volume !== undefined) return;
  const first = Math.floor(number) + 1;
  const last = Math.ceil(seriesNumber(next)) - 1;
  return first <= last && Number.isFinite(last) ? [first, last] : undefined;
};

/** Who `next` is from, where that is known to be someone else than for `book`. */
export const otherEdition = (
  book: Book,
  next: Book,
): { translator?: string; publisher?: string } => {
  const changed = (read: (book: Book) => string) =>
    read(book) && read(next) && read(book) !== read(next) ? read(next) : undefined;
  const translator = changed(translatorOf);
  if (translator) return { translator };
  const publisher = changed(publisherOf);
  return publisher ? { publisher } : {};
};
