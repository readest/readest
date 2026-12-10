import { useMemo } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useTranslation } from '@/hooks/useTranslation';
import { isSyncCategoryEnabled } from '@/services/sync/syncCategories';
import { useLibraryStore } from '@/store/libraryStore';
import type { BookStats, StatBook } from '@/types/statistics';
import { formatDate } from '@/utils/book';
import { formatDuration } from '@/utils/duration';

export const toStatBook = (book: BookStats): StatBook => ({
  bookMd5: book.md5,
  title: book.title,
  authors: book.authors,
});

/**
 * Describes entries as "3h 20m · November 19, 2026", adding "Not in Library"
 * for one whose file left the library: the way to tell the copies of a book apart.
 */
export const useBookStatsEntries = () => {
  const _ = useTranslation();
  const library = useLibraryStore((s) => s.library);
  const loaded = useLibraryStore((s) => s.libraryLoaded);
  const hashes = useMemo(
    () => (loaded ? new Set(library.filter((b) => !b.deletedAt).map((b) => b.hash)) : null),
    [library, loaded],
  );
  /** Whether the entry's file is in the library; unknown until the library loaded. */
  const inLibrary = (md5: string) => hashes?.has(md5);
  const describe = (book: BookStats) =>
    [
      formatDuration(Math.floor(book.seconds / 60), _),
      formatDate(book.lastRead * 1000) ?? '',
      inLibrary(book.md5) === false && _('Not in Library'),
    ]
      .filter(Boolean)
      .join(' · ');
  return { describe, inLibrary };
};

/** Whether a change to the statistics reaches every device: stats sync is on. */
export const useStatsSynced = () => {
  const { user } = useAuth();
  return !!user && isSyncCategoryEnabled('stats');
};

/**
 * Loaded on use, so the menus that import the stats dialog don't pull the
 * sync client (and its API base URL) into their module graph.
 */
export const loadStatsSync = async (synced: boolean) => {
  const [{ SyncClient }, sync] = await Promise.all([
    import('@/libs/sync'),
    import('@/services/statistics/statsSync'),
  ]);
  return { sync, client: synced ? new SyncClient() : null };
};
