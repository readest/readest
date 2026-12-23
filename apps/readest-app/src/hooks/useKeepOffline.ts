import { useEffect } from 'react';
import type { Book } from '@/types/book';
import { getBookshelfField } from '@/services/bookshelves/fields';
import { transferManager } from '@/services/transferManager';
import { isFeedBook } from '@/services/rss/feedBookUrl';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { isAbsOfflineCapable } from '@/utils/audiobook';
import { isMetered, onConnectionChange } from '@/utils/network';
import { seriesProgress } from '@/utils/series';

/** Whether the book's file can be fetched to this device, now or again later. */
export const canKeepOffline = (book: Book): boolean =>
  isAbsOfflineCapable(book) || (!!book.uploadedAt && !isFeedBook(book));

const getMissingBooks = (library: Book[], keepOffline: Record<string, number> = {}): Book[] =>
  Object.entries(keepOffline).flatMap(([series, count]) => {
    const { upcoming } = seriesProgress(
      library.filter((book) => !book.deletedAt && book.metadata?.series?.trim() === series),
    );
    // The book being read comes on top of the unread ones.
    const reading =
      upcoming[0] && getBookshelfField('status')!.read(upcoming[0]) === 'reading' ? 1 : 0;
    return upcoming
      .slice(0, count + reading)
      .filter((book) => canKeepOffline(book) && !book.downloadedAt && !book.absDownloadedAt);
  });

/**
 * Downloads the next unread books of every series set to keep some on this
 * device, through the transfer queue, as the library changes. Waits on mobile
 * data for another connection.
 */
export const useKeepOffline = (enabled: boolean) => {
  const keepOffline = useSettingsStore((state) => state.settings.keepOffline);
  const missing = useLibraryStore((state) =>
    enabled
      ? getMissingBooks(state.library, keepOffline)
          .map((book) => book.hash)
          .join()
      : '',
  );

  useEffect(() => {
    if (!missing) return;
    const download = async () => {
      if (isMetered()) return;
      await transferManager.waitUntilReady();
      for (const hash of missing.split(',')) {
        const book = useLibraryStore.getState().getBookByHash(hash);
        if (!book) continue;
        if (isAbsOfflineCapable(book)) {
          transferManager.queueAbsOfflineDownload(book, undefined, true);
        } else transferManager.queueDownload(book, undefined, true);
      }
    };
    void download();
    return onConnectionChange(() => void download());
  }, [missing]);
};
