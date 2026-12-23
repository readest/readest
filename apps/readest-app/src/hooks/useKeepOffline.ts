import { useEffect } from 'react';
import type { Book } from '@/types/book';
import { getBookshelfField } from '@/services/bookshelves/fields';
import { transferManager } from '@/services/transferManager';
import { isFeedBook } from '@/services/rss/feedBookUrl';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useTransferStore } from '@/store/transferStore';
import { isAudiobook } from '@/utils/audiobook';
import { isMetered, onConnectionChange } from '@/utils/network';
import { seriesProgress } from '@/utils/series';

/**
 * Whether the book's file can be fetched from the cloud, now or again later. An
 * audiobook streams from its server, and keeping one offline is part of a plan.
 */
export const canKeepOffline = (book: Book): boolean =>
  !!book.uploadedAt && !isAudiobook(book) && !isFeedBook(book);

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
      .filter((book) => canKeepOffline(book) && !book.downloadedAt);
  });

/**
 * Downloads the next unread books of every series set to keep some on this
 * device, through the transfer queue, as the library changes. Waits on mobile
 * data for another connection, and leaves a download the reader cancelled alone.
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
    let active = true;
    const download = async () => {
      await transferManager.waitUntilReady();
      if (!active) return;
      const { transfers, getTransferByBookHash, removeTransfer } = useTransferStore.getState();
      const downloads = Object.values(transfers).filter((t) => t.type === 'download');
      for (const hash of missing.split(',')) {
        if (isMetered()) {
          const waiting = getTransferByBookHash(hash, 'download');
          if (waiting?.isBackground && waiting.status === 'pending') removeTransfer(waiting.id);
          continue;
        }
        if (downloads.some((t) => t.bookHash === hash && t.status === 'cancelled')) continue;
        const book = useLibraryStore.getState().getBookByHash(hash);
        if (book) transferManager.queueDownload(book, undefined, true);
      }
    };
    void download();
    const stopListening = onConnectionChange(() => void download());
    return () => {
      active = false;
      stopListening();
    };
  }, [missing]);
};
