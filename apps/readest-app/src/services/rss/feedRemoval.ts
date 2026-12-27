import { feedBookHash } from './feedBook';
import { isFeedBook, parseFeedBookUrl } from './feedBookUrl';
import { stableIdentifier } from '@/services/send/conversion/convertToEpub';
import { purgeCloudBookData } from '@/services/purgeCloudBookData';
import { useBookDataStore } from '@/store/bookDataStore';
import { useFeedStore } from '@/store/feedStore';
import { useLibraryStore } from '@/store/libraryStore';
import { markBookDeleted } from '@/utils/book';
import { md5Fingerprint } from '@/utils/md5';
import type { Book } from '@/types/book';
import type { RssFeed } from '@/types/rss';
import type { AppService } from '@/types/system';

type FeedMatchableBook = Pick<
  Book,
  'hash' | 'title' | 'groupId' | 'groupName' | 'url' | 'metadata'
>;

const getBookFeedUrl = (book: Pick<Book, 'url' | 'metadata'>): string | null => {
  if (book.metadata?.feedUrl) return book.metadata.feedUrl;
  if (!book.url || !isFeedBook(book)) return null;
  try {
    return parseFeedBookUrl(book.url).feedUrl;
  } catch {
    return null;
  }
};

const createFeedArticleMatcher = (feed: RssFeed) => {
  const trimmedTitle = feed.title.trim();
  const feedGroupId = trimmedTitle ? md5Fingerprint(trimmedTitle) : null;
  const itemBookHashes = new Set<string>();
  const itemIdentifiers = new Set<string>();
  const itemTitles = new Set<string>();
  for (const item of feed.items) {
    if (item.bookHash) itemBookHashes.add(item.bookHash);
    if (item.link) itemIdentifiers.add(stableIdentifier(item.link));
    if (item.title) itemTitles.add(item.title);
  }

  return (book: FeedMatchableBook): boolean => {
    if (itemBookHashes.has(book.hash)) return true;
    const identifier = book.metadata?.identifier;
    if (identifier && itemIdentifiers.has(identifier)) return true;
    if (identifier) return false;
    const inFeedGroup =
      !!trimmedTitle && (book.groupId === feedGroupId || book.groupName === feed.title);
    if (inFeedGroup && book.title && itemTitles.has(book.title)) return true;
    return false;
  };
};

/**
 * Returns every library book belonging to `feed` — both virtual `feed://` books
 * and article EPUBs ingested through `openFeedArticle`.
 */
export function findBooksForFeed(feed: RssFeed, books: Book[]): Book[] {
  const virtualHash = feedBookHash(feed.url);
  const matchesFeedArticle = createFeedArticleMatcher(feed);

  return books.filter((book) => {
    if (book.hash === virtualHash) return true;
    const bookFeedUrl = getBookFeedUrl(book);
    if (bookFeedUrl) return bookFeedUrl === feed.url;
    return matchesFeedArticle(book);
  });
}

/** True when `book` belongs to any subscribed feed's articles. */
export function isFeedArticleBook(book: FeedMatchableBook, feeds: RssFeed[]): boolean {
  return feeds.some((feed) => createFeedArticleMatcher(feed)(book));
}

export interface RemoveFeedDeps {
  appService: AppService | null;
  isLoggedIn?: boolean;
}

/**
 * Unsubscribe from a feed and purge all locally stored user data for its books
 * (progress, Finished status, cached covers/thumbnails, reader configs, library
 * rows) so re-subscribing later starts fresh (#9348).
 */
export async function removeFeedAndPurgeBooks(
  feedId: string,
  { appService, isLoggedIn = false }: RemoveFeedDeps,
): Promise<void> {
  const feed = useFeedStore.getState().feeds.find((f) => f.id === feedId);
  if (!feed) return;

  let { library, libraryLoaded } = useLibraryStore.getState();
  if (!libraryLoaded && appService) {
    try {
      library = await appService.loadLibraryBooks();
      useLibraryStore.getState().setLibrary(library);
    } catch (error) {
      console.error('Failed to load library while removing feed:', feedId, error);
    }
  }

  const feedBooks = findBooksForFeed(feed, library);
  const purgedBookHashes = new Set<string>();

  for (const book of feedBooks) {
    let purged = true;
    if (appService) {
      try {
        if (isLoggedIn) {
          await purgeCloudBookData(book.hash).catch((err) => {
            console.warn('Failed to purge cloud data for feed book:', book.hash, err);
          });
        }
        // Reuse AppService.deleteBook('purge') so TTS, X-Ray, RSVP, AI,
        // cover-thumbnail cleanup, cross-window broadcast and the in-place
        // import guard all stay consistent.
        await appService.deleteBook(book, 'purge');
      } catch (error) {
        // One unreadable/undeletable article book must not strand the rest of
        // the removal (mirrors deleteAllBooks).
        purged = false;
        console.error('Failed to purge feed book:', book.hash, error);
      }
    }
    if (purged) {
      purgedBookHashes.add(book.hash);
      useBookDataStore.getState().clearBookData(book.hash);
    }
  }

  if (purgedBookHashes.size > 0) {
    const deletedAt = Date.now();
    const currentLibrary = useLibraryStore.getState().library;
    const updatedLibrary = currentLibrary.map((book) => {
      if (!purgedBookHashes.has(book.hash)) return book;
      const tombstoned = { ...book };
      markBookDeleted(tombstoned, deletedAt, true);
      return tombstoned;
    });
    const remaining = updatedLibrary.filter((book) => !purgedBookHashes.has(book.hash));
    useLibraryStore.getState().setLibrary(remaining);
    if (appService) {
      try {
        await appService.saveLibraryBooks(updatedLibrary);
      } catch (error) {
        console.error('Failed to persist library after removing feed:', feedId, error);
      }
    }
  }

  useFeedStore.getState().removeFeed(feedId);
  if (appService) {
    await appService.saveFeeds?.(useFeedStore.getState().feeds).catch(() => {});
  }
}
