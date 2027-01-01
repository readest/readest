import type { Book } from '@/types/book';
import { isBookOrbitSyncedBook } from '@/services/bookorbit/librarySync';

const GRIMMORY_SOURCE = /^grimmory:book:(\d+)(?::(\d+))?$/;

/** `fileId` names another format than the book's main file. */
export const makeGrimmorySource = (bookId: number, fileId?: number): string =>
  `grimmory:book:${bookId}${fileId ? `:${fileId}` : ''}`;

export const parseGrimmorySource = (
  source: string | undefined,
): { bookId: number; fileId?: number } | null => {
  const [, bookId, fileId] = source?.match(GRIMMORY_SOURCE) ?? [];
  return bookId ? { bookId: Number(bookId), fileId: fileId ? Number(fileId) : undefined } : null;
};

/** A book the Grimmory library sync listed. */
export const isGrimmorySyncedBook = (book: Pick<Book, 'metadata'>): boolean =>
  parseGrimmorySource(book.metadata?.grimmorySource) !== null;

/** A book on the shelf whose file the reader's own book server holds. */
export const isServerSyncedBook = (book: Pick<Book, 'metadata'>): boolean =>
  isBookOrbitSyncedBook(book) || isGrimmorySyncedBook(book);
