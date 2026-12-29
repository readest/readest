import type { Book } from '@/types/book';
import type { LibraryCoverFitType } from '@/types/settings';
import type { AppService } from '@/types/system';
import { getCoverFilename } from '@/utils/book';
import { joinScannedPath } from '@/utils/path';
import { setCoverScreenBook, startCoverScreen, stopCoverScreen } from '@/utils/coverScreenBridge';
import type { SetCoverScreenBookRequest } from '@/utils/coverScreenBridge';
import { resolveBooksDir } from './widget/bookshelfWidget';

let lastPublished = '';
// Bumped by every show and hide, so a show still on its way when the reader
// closes doesn't start the session after it was stopped.
let latestRequest = 0;

/**
 * Shows `book`'s cover on a foldable's outer screen whenever the device is
 * unfolded. The book is only sent again when it (or how it's shown) changes.
 */
export const showBookOnCoverScreen = async (
  appService: AppService,
  book: Book,
  dim: number,
  fit: LibraryCoverFitType,
): Promise<void> => {
  const id = ++latestRequest;
  const request: SetCoverScreenBookRequest = {
    title: book.title ?? '',
    author: book.author ?? '',
    coverPath: joinScannedPath(await resolveBooksDir(appService), getCoverFilename(book)),
    dim,
    crop: fit === 'crop',
  };
  const fingerprint = JSON.stringify(request);
  try {
    if (id !== latestRequest) return;
    if (fingerprint !== lastPublished) {
      await setCoverScreenBook(request);
      lastPublished = fingerprint;
    }
    if (id === latestRequest) await startCoverScreen();
  } catch (err) {
    lastPublished = '';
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
