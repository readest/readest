import type { Book } from '@/types/book';
import type { EnvConfigType } from '@/services/environment';
import { EXTS } from '@/libs/document';
import { listFiles } from '@/libs/storage';
import { isReadestCloudEnabled } from '@/services/sync/cloudSyncProvider';
import { runFileBookSize } from '@/services/sync/file/runLibrarySync';
import { useSettingsStore } from '@/store/settingsStore';

/**
 * The size of a book's file where a download would get it from, in the same order as
 * handleBookDownload asks. Null when nobody knows.
 */
export const getRemoteBookSize = async (
  envConfig: EnvConfigType,
  book: Book,
  isSignedIn: boolean,
): Promise<number | null> => {
  const listed = book.metadata?.bookOrbitSeen?.size;
  if (listed) return listed;
  if (!book.uploadedAt) return null;
  const mirrored = await runFileBookSize(envConfig, book);
  if (mirrored !== null) return mirrored;
  if (!isSignedIn || !isReadestCloudEnabled(useSettingsStore.getState().settings)) return null;
  try {
    const { files } = await listFiles({ bookHash: book.hash });
    const file = files.find(({ file_key }) => file_key.endsWith(`.${EXTS[book.format]}`));
    return file?.file_size ?? null;
  } catch {
    return null;
  }
};
