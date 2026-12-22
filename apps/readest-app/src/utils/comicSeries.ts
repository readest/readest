import { getBookshelfField } from '@/services/bookshelves/fields';
import type { Book } from '@/types/book';
import { comicSeries, formatLanguage, formatPublisher, seriesLabel } from './book';

// A series can contain both whole volumes and separate chapters.
const releaseKind = (book: Book) => {
  const file = book.originalFilename ?? '';
  if (/(?:^|[\s_-])(?:v|vol|volume)\.?\s*\d|第\d+巻/i.test(file)) return 'Books';
  if (comicSeries(book)?.volume || /(?:^|[\s_-])(?:c|ch|chapter)\.?\s*\d|第\d+話/i.test(file))
    return 'Chapters';
  return undefined;
};

// A missing publisher alone doesn't make another edition. When two releases
// disagree, keep unlabelled copies available without assigning them to either.
export const comicEditions = (books: Book[]) => {
  const fields = books.map((book) => [
    releaseKind(book),
    formatLanguage(book.metadata?.language),
    comicSeries(book)?.translator?.trim(),
    formatPublisher(book.metadata?.publisher || '').trim(),
  ]);
  const distinct = fields[0]?.map((_, i) => {
    const values = fields.map((row) => row[i]?.toLowerCase()).filter(Boolean);
    return new Set(values).size > 1;
  });
  const labels = new Map<string, string>();
  return new Map(
    books.map((book, i) => {
      const parts = fields[i]!.filter((_, index) => distinct?.[index]);
      const label = parts.every(Boolean) ? parts.join(' · ') : '';
      const key = label.toLowerCase();
      if (!labels.has(key)) labels.set(key, label);
      return [book.hash, labels.get(key)!];
    }),
  );
};

export const chapterGap = (a: Book, b: Book) => {
  if (comicSeries(a)?.volume !== comicSeries(b)?.volume) return;
  const from = String(seriesLabel(a));
  const to = String(seriesLabel(b));
  if (!/^\d+$/.test(from) || !/^\d+$/.test(to)) return;
  return Number(to) - Number(from) > 1 ? `#${from} … #${to}?` : undefined;
};

export const comicOffline = (book: Book) =>
  getBookshelfField('availability')?.read(book) === 'local';

export const seriesProgress = (books: Book[]) => {
  let reading: Book | undefined;
  let unread: Book | undefined;
  let offline = 0;
  const status = getBookshelfField('status')!;
  for (const book of books) {
    const state = status.read(book);
    if (state === 'reading' && (!reading || book.updatedAt > reading.updatedAt)) reading = book;
    if (state !== 'unread') continue;
    unread ??= book;
    if (comicOffline(book)) offline++;
  }
  return { resume: reading ?? unread, offline };
};
