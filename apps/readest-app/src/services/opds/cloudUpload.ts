import type { Book } from '@/types/book';
import type { SystemSettings } from '@/types/settings';
import { transferManager } from '@/services/transferManager';
import { isReadestCloudStorageActive } from '@/services/sync/cloudSyncProvider';
import { isSyncCategoryEnabled } from '@/services/sync/syncCategories';

/**
 * Queue Readest Cloud uploads for OPDS-imported books — the manual catalog
 * download and the subscription auto-sync share this policy. Unlike the
 * explicit per-book Upload action, these are automatic uploads, so they honor
 * the Manage Sync "Books" toggle the same way normal library imports do
 * (`importBook` in ingestService); previously both OPDS paths skipped it and
 * uploaded book files while the user had Books sync off.
 *
 * Resolves once the uploads are queued, which takes a transfer manager that is
 * ready: an import can land right after libraryLoaded. A background refresh
 * waits for it, as nothing queues them again later.
 */
export const queueOPDSBookUploads = async (
  isLoggedIn: boolean,
  settings: SystemSettings,
  books: Book[],
): Promise<void> => {
  if (!isLoggedIn || !isReadestCloudStorageActive(settings)) return;
  if (!isSyncCategoryEnabled('book')) return;
  // Two feed entries can resolve to the same file; dedupe by hash and skip
  // books that already have a cloud copy.
  const toUpload = [...new Map(books.map((b) => [b.hash, b])).values()].filter(
    (b) => !b.uploadedAt,
  );
  if (toUpload.length === 0) return;
  await transferManager.waitUntilReady();
  for (const book of toUpload) {
    transferManager.queueUpload(book);
  }
};
