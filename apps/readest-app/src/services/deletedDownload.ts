import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';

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
): Promise<boolean> => {
  const deleted = !current || (!!current.deletedAt && current.deletedAt !== before.deletedAt);
  const localCopyRemoved =
    (!!before.downloadedAt && !current?.downloadedAt) ||
    (!!before.absDownloadedAt && !current?.absDownloadedAt);
  if (!deleted && !localCopyRemoved) return false;
  // Of the deletes, only a purge clears the progress and moves the status clock.
  const purged =
    deleted &&
    current?.progress === null &&
    (current.readingStatusUpdatedAt ?? 0) > (before.readingStatusUpdatedAt ?? 0);
  try {
    await appService.deleteBook({ ...(current ?? before) }, purged ? 'purge' : 'local');
  } catch (error) {
    console.warn('Failed to remove the download of a deleted book:', before.hash, error);
  }
  return true;
};
