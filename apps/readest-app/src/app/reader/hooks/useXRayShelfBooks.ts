import { useMemo, useSyncExternalStore } from 'react';
import { useBookshelfDate } from '@/hooks/useBookshelfDate';
import { sameBookHashes } from '@/services/xray/series';
import { xrayShelfBooks, xrayShelfSources } from '@/services/xray/shelves';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { Book } from '@/types/book';

const noSubscription = () => () => {};
const noSnapshot = () => undefined;
const shelfSettings = () => useSettingsStore.getState().settings.bookshelves;
const visibleBooks = () => useLibraryStore.getState().visibleLibrary;

/** Relative date filters also change membership at midnight. */
export const useXRayShelfBooks = (bookKey: string, enabled: boolean) => {
  const state = useSyncExternalStore(
    enabled ? useSettingsStore.subscribe : noSubscription,
    enabled ? shelfSettings : noSnapshot,
    noSnapshot,
  );
  const shelves = useMemo(() => xrayShelfSources(state), [state]);
  const library = useSyncExternalStore(
    shelves.length ? useLibraryStore.subscribe : noSubscription,
    shelves.length ? visibleBooks : noSnapshot,
    noSnapshot,
  );
  const today = useBookshelfDate(shelves);
  const selectPeers = useMemo(() => {
    const hash = bookKey.split('-')[0]!;
    let peers: string[] = [];
    return (books: Book[]) => {
      const next = xrayShelfBooks(hash, shelves, books, today);
      if (!sameBookHashes(peers, next)) peers = next;
      return peers;
    };
  }, [bookKey, shelves, today]);
  return useMemo(() => (library ? selectPeers(library) : []), [library, selectPeers]);
};
