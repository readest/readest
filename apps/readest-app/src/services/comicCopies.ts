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

export async function verifyCloudCopy(book: Book, size: number) {
  const entry = await cloudCopy(book);
  if (!entry || entry.file_size !== size) return false;
  const { batchGetDownloadUrls } = await import('@/libs/storage');
  const cfp = CLOUD_BOOKS_SUBDIR + '/' + getRemoteBookFilename(book);
  const [file] = await batchGetDownloadUrls([{ cfp, lfp: cfp }]);
  if (!file?.downloadUrl) return false;
  const response = await fetch(file.downloadUrl, {
    headers: { Range: 'bytes=0-0' },
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  });
  if (response.status !== 206 || response.headers.get('Content-Range') !== 'bytes 0-0/' + size) {
    await response.body?.cancel();
    return false;
  }
  return (await response.arrayBuffer()).byteLength === 1;
}
