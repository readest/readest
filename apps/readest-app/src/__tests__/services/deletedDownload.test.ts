// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { discardDeletedDownload } from '@/services/deletedDownload';
import type { AppService } from '@/types/system';
import type { Book } from '@/types/book';
import { markBookDeleted } from '@/utils/book';

const deleteBook = vi.fn(async (_book: Book, _action: string) => {});
const discard = (before: Book, current: Book) =>
  discardDeletedDownload({ deleteBook } as unknown as AppService, before, current, 0);

// A purge would erase the notes and settings that a plain delete keeps. The
// entry can't tell them apart: a book never read has no progress either, and
// its status can change during the download.
it('removes only the file of a book marked finished, then deleted (#9232)', async () => {
  const before = { hash: 'h1', title: 'Title', updatedAt: 100, progress: null } as Book;
  const current: Book = { ...before, readingStatus: 'finished', readingStatusUpdatedAt: 300 };
  markBookDeleted(current, 200, false);

  expect(await discard(before, current)).toBe(true);
  expect(deleteBook).toHaveBeenLastCalledWith(expect.objectContaining({ hash: 'h1' }), 'local');
});

// The file is named after the title, and a library sync can change it.
it('removes the file by the name it was downloaded with (#9232)', async () => {
  const before = { hash: 'h1', title: 'Old', updatedAt: 100 } as Book;
  const current: Book = { ...before, title: 'New', sourceTitle: 'New' };
  markBookDeleted(current, 200, false);

  expect(await discard(before, current)).toBe(true);
  expect(deleteBook).toHaveBeenLastCalledWith(before, 'local');
});
