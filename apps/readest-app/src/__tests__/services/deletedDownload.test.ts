import { expect, it, vi } from 'vitest';
import { discardDeletedDownload } from '@/services/deletedDownload';
import type { AppService } from '@/types/system';
import type { Book } from '@/types/book';
import { markBookDeleted } from '@/utils/book';

// A purge would erase the notes and settings that a plain delete keeps. The
// entry can't tell them apart: a book never read has no progress either, and
// its status can change during the download.
it('removes only the file of a book marked finished, then deleted (#9232)', async () => {
  const deleteBook = vi.fn(async () => {});
  const before = { hash: 'h1', title: 'Title', updatedAt: 100, progress: null } as Book;
  const current: Book = { ...before, readingStatus: 'finished', readingStatusUpdatedAt: 300 };
  markBookDeleted(current, 200, false);

  expect(
    await discardDeletedDownload({ deleteBook } as unknown as AppService, before, current),
  ).toBe(true);
  expect(deleteBook).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ hash: 'h1' }),
    'local',
  );
});
