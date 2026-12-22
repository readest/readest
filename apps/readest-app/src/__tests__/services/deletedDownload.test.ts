import { expect, it, vi } from 'vitest';
import { discardDeletedDownload } from '@/services/deletedDownload';
import type { AppService } from '@/types/system';
import type { Book } from '@/types/book';
import { markBookDeleted } from '@/utils/book';

// A book never read has no progress, as after a purge, and a peer's fast clock
// can date its status after the delete.
it.each([
  ['local', false],
  ['purge', true],
])('removes with %s the download of a book never read (purged: %s) (#9232)', async (action, purge) => {
  const deleteBook = vi.fn(async () => {});
  const before = {
    hash: 'h1',
    title: 'Title',
    updatedAt: 100,
    progress: null,
    readingStatusUpdatedAt: 500,
  } as Book;
  const current = { ...before };
  markBookDeleted(current, 200, purge);

  expect(
    await discardDeletedDownload({ deleteBook } as unknown as AppService, before, current),
  ).toBe(true);
  expect(deleteBook).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ hash: 'h1' }),
    action,
  );
});
