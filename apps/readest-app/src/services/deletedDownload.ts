import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';

// When this session last purged each book, in this window or another.
const purgedAt = new Map<string, number>();

/** A purge erases the book's whole folder, so a running download has to as well. */
export const recordPurge = (bookHash: string) => purgedAt.set(bookHash, Date.now());

/**
 * A running download can't be stopped, so it writes a book's file back when the
 * book, or its copy on this device, is deleted meanwhile. Call this when a
 * download ends, with the library entry as it was `before` and as it is now: it
 * removes what the download wrote in that case, and returns true (#9232). The
 * entry is gone after Delete All Books, or a delete in another window.
 */
export const discardDeletedDownload = async (
  appService: AppService,
  before: Book,
  current: Book | undefined,
  startedAt: number,
): Promise<boolean> => {
  const deleted = !current || (!!current.deletedAt && current.deletedAt !== before.deletedAt);
  const localCopyRemoved =
    (!!before.downloadedAt && !current?.downloadedAt) ||
    (!!before.absDownloadedAt && !current?.absDownloadedAt);
  if (!deleted && !localCopyRemoved) return false;
  // A file mirror writes the cover and the notes after the book file.
  const purged = (purgedAt.get(before.hash) ?? 0) >= startedAt;
  try {
    // By the name the download gave the file: a sync can change the title.
    await appService.deleteBook({ ...before }, purged ? 'purge' : 'local');
  } catch (error) {
    console.warn('Failed to remove the download of a deleted book:', before.hash, error);
  }
  return true;
};
