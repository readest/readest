import type { Book } from '@/types/book';
import type { LibraryCoverFitType } from '@/types/settings';
import type { AppService } from '@/types/system';
import { getCoverFilename } from '@/utils/book';
import { joinScannedPath } from '@/utils/path';
import { setCoverScreenBook, startCoverScreen, stopCoverScreen } from '@/utils/coverScreenBridge';
import { resolveBooksDir } from './widget/bookshelfWidget';

// Bumped by every show and hide, so a show still on its way when the reader
// closes doesn't start the session after it was stopped.
let latestRequest = 0;

/**
 * Shows `book`'s cover on a foldable's outer screen whenever the device is
 * unfolded.
 */
export const showBookOnCoverScreen = async (
  appService: AppService,
  book: Book,
  dim: number,
  fit: LibraryCoverFitType,
): Promise<void> => {
  const id = ++latestRequest;
  try {
    const booksDir = await resolveBooksDir(appService);
    if (id !== latestRequest) return;
    await setCoverScreenBook({
      title: book.title ?? '',
      author: book.author ?? '',
      coverPath: joinScannedPath(booksDir, getCoverFilename(book)),
      dim,
      crop: fit === 'crop',
    });
    if (id === latestRequest) await startCoverScreen();
  } catch (err) {
    console.warn('Failed to show the book on the cover screen', err);
  }
};

export const hideCoverScreen = async (): Promise<void> => {
  latestRequest++;
  try {
    await stopCoverScreen();
  } catch (err) {
    console.warn('Failed to stop the cover screen', err);
  }
};
