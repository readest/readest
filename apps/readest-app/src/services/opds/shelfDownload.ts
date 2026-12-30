import type { AppService } from '@/types/system';
import type { ProgressHandler } from '@/utils/transfer';
import { getUserID } from '@/utils/access';
import { readBookshelves } from '@/services/bookshelves/state';
import { useLibraryStore } from '@/store/libraryStore';
import { findShelfCatalog, useOPDSShelfStore } from '@/store/opdsShelfStore';
import { useSettingsStore } from '@/store/settingsStore';
import { downloadAndImport } from './autoDownload';
import { queueOPDSBookUploads } from './cloudUpload';
import { saveImportedBooks } from './saveImported';
import { getShelfEntryHash } from './types';

/**
 * Downloads a book of a catalog list on the bookshelf into the library, for the
 * transfer queue. Resolves to false when no list has the book anymore.
 */
export const downloadShelfEntry = async (
  appService: AppService,
  hash: string,
  onProgress: ProgressHandler,
  signal: AbortSignal,
): Promise<boolean> => {
  // A download left from the last run can start before the bookshelf is shown.
  await useOPDSShelfStore.getState().load(appService);
  const { lists } = useOPDSShelfStore.getState();
  const { settings } = useSettingsStore.getState();
  for (const { id, opds } of readBookshelves(settings)) {
    const item = lists[id]?.entries.find((entry) => getShelfEntryHash(entry) === hash)?.item;
    if (!opds || !item) continue;
    const catalog = findShelfCatalog(settings.opdsCatalogs, opds.catalogId) ?? {
      id: '',
      name: opds.catalogName,
      url: opds.url,
    };
    const books = [...useLibraryStore.getState().library];
    const size = books.length;
    const { book } = await downloadAndImport(
      item,
      catalog,
      appService,
      books,
      false,
      signal,
      onProgress,
    );
    if (!book) return true;
    await saveImportedBooks(appService, books, size, [book]);
    await queueOPDSBookUploads(!!(await getUserID()), settings, [book]);
    return true;
  }
  return false;
};
