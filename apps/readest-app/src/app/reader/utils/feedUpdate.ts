import { withReadingStatus } from '@/app/library/utils/libraryUtils';
import type { EnvConfigType } from '@/services/environment';
import { computeBookNav, hydrateBookNav, updateToc } from '@/services/nav';
import type { BookDoc } from '@/libs/document';
import {
  growFeedBookDoc,
  trackNewArticles,
  updatedFeedBookDoc,
  updateFeedAgain,
} from '@/services/rss/feedReader';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useReaderStore, type ViewState } from '@/store/readerStore';
import { eventDispatcher } from '@/utils/event';

const showing = new Map<string, Promise<boolean>>();

// The first pane reads the book again, the others share it.
const reload = async (envConfig: EnvConfigType, id: string, panes: ViewState[]) => {
  for (const { key } of panes) {
    await eventDispatcher.dispatch('flush-progress-save', { bookKey: key });
  }
  for (const [i, { key, isPrimary }] of panes.entries()) {
    const { viewStates, initViewState } = useReaderStore.getState();
    if (viewStates[key]?.key === key) await initViewState(envConfig, id, key, isPrimary, i === 0);
  }
};

const show = async (envConfig: EnvConfigType, id: string): Promise<boolean> => {
  const { getBookData } = useBookDataStore.getState();
  const bookDoc = getBookData(id)?.bookDoc;
  const updated = bookDoc && (await updatedFeedBookDoc(bookDoc));
  if (!updated) return true;

  hydrateBookNav(updated, await computeBookNav(updated));
  const { getState } = useReaderStore;
  const getPanes = () =>
    Object.values(getState().viewStates).filter(({ key }) => key.startsWith(`${id}-`));
  const { sortedTOC, convertChineseVariant } = getPanes()[0]?.viewSettings ?? {};
  await updateToc(updated, sortedTOC ?? false, convertChineseVariant ?? 'none');
  if (getBookData(id)?.bookDoc !== bookDoc) return false;

  const isGrown = await growFeedBookDoc(bookDoc, updated);
  const panes = getPanes();
  if (!isGrown) {
    void reload(envConfig, id, panes);
    return false;
  }
  await Promise.all(panes.map(({ view }) => view?.extend()));
  // The book is the same object: tell those who list its articles.
  useBookDataStore.setState(({ booksData }) =>
    booksData[id] ? { booksData: { ...booksData, [id]: { ...booksData[id] } } } : {},
  );
  return true;
};

// A finished feed has something to read again once it gets new articles.
const showAndUntag = async (envConfig: EnvConfigType, id: string): Promise<boolean> => {
  const bookDoc = useBookDataStore.getState().getBookData(id)?.bookDoc;
  const isNewSince = bookDoc && trackNewArticles(bookDoc);
  const shown = await show(envConfig, id);
  const { getBookByHash, updateBook } = useLibraryStore.getState();
  const book = getBookByHash(id);
  if (
    book?.readingStatus === 'finished' &&
    (await isNewSince?.(book.readingStatusUpdatedAt ?? book.updatedAt))
  ) {
    const latest = getBookByHash(id);
    if (latest?.readingStatus === 'finished') {
      await updateBook(envConfig, withReadingStatus(latest, undefined));
    }
  }
  return shown;
};

/**
 * Waits for an open feed's update and shows what it brought in (#9348). New
 * articles sort last as a rule: they go in behind the page on show, which
 * stays as it is. When one goes between the others, or the text of one changed,
 * the book loads again at its place, and this resolves to false. So it does when
 * it fails.
 */
export const showFeedUpdate = (envConfig: EnvConfigType, bookKey: string): Promise<boolean> => {
  const id = bookKey.split('-')[0]!;
  const shown =
    showing.get(id) ??
    showAndUntag(envConfig, id)
      .catch((error) => {
        console.error('Failed to show a feed update', error);
        return false;
      })
      .finally(() => void showing.delete(id));
  showing.set(id, shown);
  return shown;
};

/**
 * Whether an article the open feed lacks may still come: with the update being
 * shown, whose articles are on this device a moment before they are in the
 * book, or with another one (updateFeedAgain).
 */
export const awaitsFeedUpdate = (bookKey: string, bookDoc: BookDoc): boolean =>
  showing.has(bookKey.split('-')[0]!) || updateFeedAgain(bookDoc);
