import { useMemo, useSyncExternalStore } from 'react';
import { useBookshelfDate } from '@/hooks/useBookshelfDate';
import { isBuiltinBookshelf } from '@/services/bookshelves/definitions';
import {
  assignBookshelfOwnership,
  booksOnShelf,
  matchBookshelves,
} from '@/services/bookshelves/evaluate';
import { readBookshelves } from '@/services/bookshelves/state';
import { getBookProgress } from '@/store/readerProgressStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { BookshelfDefinition, BookshelfState } from '@/types/bookshelf';
import { withSeries } from './series';
import { forgetShelfXRay, getBookXRay, getShelfXRay, isXRaySpoilerFree } from './xrayService';
import type { XRay } from './snapshot';

const shares = (shelf: BookshelfDefinition) =>
  shelf.enabled && shelf.shareXRay === true && !isBuiltinBookshelf(shelf.id);

const sources = (bookshelves?: BookshelfState) => {
  if (!bookshelves) return [];
  const shelves = readBookshelves({ bookshelves });
  // Exclusive shelves decide which books the shared shelves actually show.
  if (!shelves.some(shares)) return [];
  return shelves.filter((s) => s.enabled && (shares(s) || s.exclusive));
};

const xrayShelfBooks = (
  hash: string,
  shelves = sources(useSettingsStore.getState().settings.bookshelves),
  library = useLibraryStore.getState().visibleLibrary,
  now = Date.now(),
) => {
  if (!shelves.length) return [];
  const matches = matchBookshelves(library, shelves, now);
  const owners = assignBookshelfOwnership(shelves, matches);
  const peers = new Set<string>();
  for (const shelf of shelves) {
    if (!shares(shelf)) continue;
    const books = booksOnShelf(shelf, matches.get(shelf.id) ?? [], owners);
    if (!books.some((book) => book.hash === hash)) continue;
    for (const book of books) if (book.hash !== hash) peers.add(book.hash);
  }
  return [...peers].sort();
};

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
  const shelves = useMemo(() => sources(state), [state]);
  const library = useSyncExternalStore(
    shelves.length ? useLibraryStore.subscribe : noSubscription,
    shelves.length ? visibleBooks : noSnapshot,
    noSnapshot,
  );
  const today = useBookshelfDate(shelves);
  return useMemo(
    () => (library ? xrayShelfBooks(bookKey.split('-')[0]!, shelves, library, today) : []),
    [bookKey, shelves, library, today],
  );
};

// Only the reader and dictionary use this view. Extraction and saved voices use getBookXRay.
const displayed = new WeakMap<XRay, { own: XRay; result: XRay }>();

export const getDisplayXRay = async (bookKey: string, peers?: string[]) => {
  const spoilerFree = isXRaySpoilerFree(bookKey);
  const hashes = spoilerFree ? [] : (peers ?? xrayShelfBooks(bookKey.split('-')[0]!));
  if (!hashes.length || !getBookProgress(bookKey)?.location) {
    forgetShelfXRay(bookKey);
    const own = await getBookXRay(bookKey);
    return spoilerFree === isXRaySpoilerFree(bookKey) ? own : getBookXRay(bookKey);
  }
  const settings = useSettingsStore.getState().settings.bookshelves;
  const library = useLibraryStore.getState().visibleLibrary;
  const [own, shelf] = await Promise.all([
    getBookXRay(bookKey),
    getShelfXRay(bookKey, hashes).catch((err) => {
      console.warn('Failed to read the bookshelf X-Ray', err);
      return null;
    }),
  ]);
  if (isXRaySpoilerFree(bookKey)) return getBookXRay(bookKey);
  if (
    !shelf ||
    settings !== useSettingsStore.getState().settings.bookshelves ||
    library !== useLibraryStore.getState().visibleLibrary
  )
    return own;
  if (!own) return shelf;
  const previous = displayed.get(shelf);
  if (previous?.own === own) return previous.result;
  const result = withSeries(own, shelf);
  displayed.set(shelf, { own, result });
  return result;
};
