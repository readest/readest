import { Dispatch, SetStateAction, useCallback, useEffect, useRef } from 'react';
import { Book } from '@/types/book';
import { useEnv } from '@/context/EnvContext';
import { useSettingsStore } from '@/store/settingsStore';
import { useTranslation } from '@/hooks/useTranslation';
import { useAppRouter } from '@/hooks/useAppRouter';
import { hasFileSyncMirror, useMakeBookAvailable } from '@/hooks/useMakeBookAvailable';
import { eventDispatcher } from '@/utils/event';
import { navigateToReader, showReaderWindow } from '@/utils/nav';
import { isAbsEbook, isAudiobook } from '@/utils/audiobook';
import {
  getOPDSCatalogKey,
  isOPDSBackedBook,
  isVirtualOPDSBook,
} from '@/services/opds/virtualBook';
import { useCustomOPDSStore } from '@/store/customOPDSStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useOPDSVirtualLibraryStore } from '@/store/opdsVirtualLibraryStore';

interface UseOpenBookOptions {
  setLoading: Dispatch<SetStateAction<boolean>>;
  handleBookDownload: (
    book: Book,
    options?: { redownload?: boolean; queued?: boolean },
  ) => Promise<boolean>;
}

/**
 * Shared "open this book" flow used both by per-item taps (`BookshelfItem`) and
 * the recently-read shelf. Centralizing it keeps the availability handling in
 * one place: cloud-synced books (which arrive on other devices as metadata +
 * progress without the file blob) are downloaded on demand, and a stale
 * in-place record is dropped instead of bouncing the user into a broken reader.
 */
export const useOpenBook = ({ setLoading, handleBookDownload }: UseOpenBookOptions) => {
  const _ = useTranslation();
  const router = useAppRouter();
  const { appService } = useEnv();
  const { settings } = useSettingsStore();
  const makeBookAvailable = useMakeBookAvailable({ setLoading, handleBookDownload });
  const openGenRef = useRef(0);
  const openingHashRef = useRef<string | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      openGenRef.current += 1;
      openingHashRef.current = null;
    };
  }, []);

  const openBook = useCallback(
    async (book: Book, cfi?: string, options?: { highlightSearchResult?: boolean }) => {
      if (openingHashRef.current === book.hash) {
        return;
      }
      const openGen = ++openGenRef.current;
      const isStale = () => !isMountedRef.current || openGenRef.current !== openGen;

      // A streaming audiobook has no local file and no document loader path -
      // it opens in the full-screen player instead of the reader. Short-circuit
      // before any of the file-availability logic below, which assumes a real
      // file backs `book.filePath`.
      if (isAudiobook(book)) {
        openingHashRef.current = null;
        router.push(`/player?id=${book.hash}`);
        return;
      }

      openingHashRef.current = book.hash;
      try {
        // In-place books point at a file outside Books/<hash>/ that the user (or
        // another app) may have moved, renamed, or deleted between sessions. Probe
        // the source before navigating: if it's gone, drop the stale record
        // instead of opening the reader only to fail and bounce back. Restricted
        // to purely-local in-place books — cloud-synced books (`uploadedAt`) still
        // go through `makeBookAvailable`'s on-demand download path.
        //
        // This dispatch is the only automatic route into `handleBookDelete('both')`,
        // which tombstones the book and lets the file sync GC its directory off the
        // remote — so a device with a file mirror must never take it (#5265). A
        // missing LOCAL file is not evidence that the user wants the REMOTE copy
        // destroyed, and there the book is very likely still on the mirror;
        // `makeBookAvailable` below fetches it back instead.
        if (
          book.filePath &&
          !isAbsEbook(book) &&
          !isOPDSBackedBook(book) &&
          !book.uploadedAt &&
          !book.deletedAt &&
          !hasFileSyncMirror()
        ) {
          const available = await appService?.isBookAvailable(book);
          if (isStale()) return;
          if (!available) {
            eventDispatcher.dispatch('toast', {
              message: _(
                'Book file no longer exists. Confirm deletion to remove it from the library.',
              ),
              type: 'info',
            });
            eventDispatcher.dispatch('delete-books', { ids: [book.hash] });
            return;
          }
        }
        const available = await makeBookAvailable(book);
        if (isStale() || !available) return;
        let targetHash = book.hash;
        if (isOPDSBackedBook(book) && book.opdsSource) {
          const isVirtual = isVirtualOPDSBook(book);
          const localAvailable = !isVirtual && Boolean(await appService?.isBookAvailable(book));
          if (isStale()) return;
          if (isVirtual || !localAvailable) {
            const { entryMappings } = useOPDSVirtualLibraryStore.getState();
            const sourceCatalogId = book.opdsSource.catalogId;
            const storeCatalogs = useCustomOPDSStore.getState().catalogs;
            const allCatalogs =
              storeCatalogs.length > 0
                ? storeCatalogs
                : (useSettingsStore.getState().settings?.opdsCatalogs ?? []);
            const matchedCatalog = allCatalogs.find(
              (c) => getOPDSCatalogKey(c) === sourceCatalogId || c.id === sourceCatalogId,
            );
            const catalogKey = matchedCatalog ? getOPDSCatalogKey(matchedCatalog) : undefined;
            const mappedHash =
              entryMappings[sourceCatalogId]?.[book.opdsSource.entryId] ??
              (catalogKey ? entryMappings[catalogKey]?.[book.opdsSource.entryId] : undefined);
            const resolvedBook = mappedHash
              ? useLibraryStore
                  .getState?.()
                  ?.library?.find((b) => b.hash === mappedHash && !b.deletedAt)
              : undefined;
            if (resolvedBook && (isVirtual || resolvedBook.hash !== book.hash)) {
              if (resolvedBook.hash !== book.hash) {
                const resolvedAvailable = await makeBookAvailable(resolvedBook);
                if (isStale() || !resolvedAvailable) {
                  return;
                }
              }
              targetHash = resolvedBook.hash;
            } else {
              eventDispatcher.dispatch('toast', {
                message: _('Failed to open the book file'),
                type: 'error',
              });
              return;
            }
          }
        }
        if (isStale()) return;
        const params = new URLSearchParams();
        if (cfi) params.set('cfi', cfi);
        if (cfi && options?.highlightSearchResult) params.set('highlight', 'search');
        const queryParams = params.size ? params.toString() : undefined;
        if (appService?.hasWindow && settings.openBookInNewWindow) {
          showReaderWindow(appService, [targetHash], queryParams);
        } else {
          setTimeout(() => {
            if (isStale()) return;
            navigateToReader(router, [targetHash], queryParams);
          }, 0);
        }
      } finally {
        if (openGenRef.current === openGen) {
          openingHashRef.current = null;
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [appService, makeBookAvailable, settings.openBookInNewWindow],
  );

  return { openBook, makeBookAvailable };
};
