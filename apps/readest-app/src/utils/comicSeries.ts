import { getBookshelfField } from '@/services/bookshelves/fields';
import type { Book } from '@/types/book';
import { comicSeries, formatLanguage, formatPublisher, seriesLabel } from './book';
import { comicReleaseKind } from './comicFilename';

export interface ComicEdition {
  hash: string;
  kind?: 'Books' | 'Chapters' | 'Unknown';
  details: string[];
  incomplete: boolean;
}

// A missing publisher alone doesn't make another edition. When two releases
// disagree, keep unlabelled copies available without assigning them to either.
export const comicEditions = (books: Book[]) => {
  const fields = books.map(
    (book) =>
      [
        comicReleaseKind(book.originalFilename ?? '') ??
          (comicSeries(book)?.volume ? 'Chapters' : undefined),
        formatLanguage(book.metadata?.language),
        book.metadata?.translator?.trim(),
        formatPublisher(book.metadata?.publisher || '').trim(),
      ] as const,
  );
  const distinct = fields[0]?.map((_, i) => {
    const values = fields.map((row) => row[i]?.toLowerCase()).filter(Boolean);
    return new Set(values).size > 1;
  });
  const editions = new Map<string, ComicEdition>();
  return new Map(
    books.map((book, i) => {
      const row = fields[i]!;
      const kind = distinct?.[0] ? row[0] || 'Unknown' : undefined;
      const details = row.slice(1).flatMap((part, j) => (distinct?.[j + 1] ? [part || ''] : []));
      const key = JSON.stringify([kind, ...details]).toLowerCase();
      let edition = editions.get(key);
      if (!edition) {
        edition = {
          hash: book.hash,
          kind,
          details,
          incomplete: kind === 'Unknown' || details.includes(''),
        };
        editions.set(key, edition);
      }
      return [book.hash, edition];
    }),
  );
};

export const chapterGap = (a: Book, b: Book) => {
  if (comicSeries(a)?.volume !== comicSeries(b)?.volume) return;
  const from = String(seriesLabel(a));
  const to = String(seriesLabel(b));
  const numeric = /^\d+(?:\.\d+)?$/;
  if (!numeric.test(from) || !numeric.test(to)) return;
  return Number(to) - Number(from) > 1 ? `#${from} … #${to}?` : undefined;
};

export const comicOffline = (book: Book) =>
  getBookshelfField('availability')?.read(book) === 'local';

export const seriesProgress = (books: Book[]) => {
  let reading: Book | undefined;
  let unread: Book | undefined;
  let offline = 0;
  let onHold = false;
  const status = getBookshelfField('status')!;
  for (const book of books) {
    const state = status.read(book);
    if (state === 'abandoned') onHold = true;
    if (state === 'reading' && (!reading || (book.comicReadAt ?? 0) > (reading.comicReadAt ?? 0)))
      reading = book;
    if (state !== 'unread') continue;
    unread ??= book;
    if (comicOffline(book)) offline++;
  }
  return { resume: reading ?? unread, offline, onHold };
};
