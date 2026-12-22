import { isReadestCloudEnabled } from '@/services/sync/cloudSyncProvider';
import { useSettingsStore } from '@/store/settingsStore';
import { getRemoteBookFilename } from '@/utils/book';
import type { Book } from '@/types/book';
import { CLOUD_BOOKS_SUBDIR } from './constants';

export async function cloudCopy(book: Book) {
  if (!isReadestCloudEnabled(useSettingsStore.getState().settings)) return;
  const { listFiles } = await import('@/libs/storage');
  const { files } = await listFiles({ bookHash: book.hash });
  const key = CLOUD_BOOKS_SUBDIR + '/' + getRemoteBookFilename(book);
  return files.find(
    (f) => f.book_hash === book.hash && (f.file_key === key || f.file_key.endsWith('/' + key)),
  );
}
export const receiptKey = (book: Book) => 'comic-download:' + book.hash;
