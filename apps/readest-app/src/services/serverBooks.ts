import type { Book } from '@/types/book';
import { isBookOrbitSyncedBook } from '@/services/bookorbit/librarySync';

const GRIMMORY_SOURCE = /^grimmory:book:(\d+)(?::(\d+))?(?:@(\w+))?$/;

/**
 * Every Grimmory server numbers its books from 1, so the account is part of it.
 * `fileId` names another format than the book's main file.
 */
export const makeGrimmorySource = (account: string, bookId: number, fileId?: number): string =>
  `grimmory:book:${bookId}${fileId ? `:${fileId}` : ''}@${account}`;

export const parseGrimmorySource = (
  source: string | undefined,
): { bookId: number; fileId?: number; account?: string } | null => {
  const [, bookId, fileId, account] = source?.match(GRIMMORY_SOURCE) ?? [];
  if (!bookId) return null;
  return { bookId: Number(bookId), fileId: fileId ? Number(fileId) : undefined, account };
};

/** A book the Grimmory library sync listed. */
export const isGrimmorySyncedBook = (book: Pick<Book, 'metadata'>): boolean =>
  parseGrimmorySource(book.metadata?.grimmorySource) !== null;

/** A book on the shelf whose file the reader's own book server holds. */
export const isServerSyncedBook = (book: Pick<Book, 'metadata'>): boolean =>
  isBookOrbitSyncedBook(book) || isGrimmorySyncedBook(book);
