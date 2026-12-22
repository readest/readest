import { getBookshelfField } from '@/services/bookshelves/fields';
import type { Book } from '@/types/book';
import { comicSeries, formatLanguage, formatPublisher, seriesLabel } from './book';

export const comicEdition = (book: Book) => {
  const language = book.metadata?.language || book.primaryLanguage;
  return [
    language && formatLanguage(language),
    comicSeries(book)?.translator,
    formatPublisher(book.metadata?.publisher || ''),
  ]
    .filter(Boolean)
    .join(' · ');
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
