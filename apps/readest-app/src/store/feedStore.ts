import { create } from 'zustand';
import { fetchAndParseFeed } from '@/services/rss/feedClient';
import { stableIdentifier } from '@/services/send/conversion/convertToEpub';
import { md5Fingerprint } from '@/utils/md5';
import { stubTranslation as _ } from '@/utils/misc';
import type { Book } from '@/types/book';
import type { ParsedFeed, RssFeed, RssFeedItem } from '@/types/rss';

type Fetcher = (url: string) => Promise<ParsedFeed>;

type DeletableFeedBook = Pick<
  Book,
  'hash' | 'title' | 'groupId' | 'groupName' | 'url' | 'metadata'
>;

interface FeedState {
  feeds: RssFeed[];
  hydrated: boolean;
  hydrate: (feeds: RssFeed[]) => void;
  addFeed: (url: string, fetcher?: Fetcher) => Promise<RssFeed>;
  removeFeed: (id: string) => void;
  refreshFeed: (id: string, fetcher?: Fetcher) => Promise<void>;
  markItemRead: (feedId: string, itemId: string, read?: boolean, bookHash?: string) => void;
  resetItemForBook: (book: DeletableFeedBook) => boolean;
  unreadCount: (feedId: string) => number;
}

const mergeItems = (existing: RssFeedItem[], incoming: RssFeedItem[]): RssFeedItem[] => {
  const known = new Map(existing.map((i) => [i.id, i]));
  const merged: RssFeedItem[] = [];
  for (const item of incoming) {
    if (!known.has(item.id)) merged.push({ ...item, read: false });
  }
  for (const item of incoming) {
    const prev = known.get(item.id);
    if (prev) {
      merged.push({
        ...item,
        read: prev.read ?? false,
        ...(prev.bookHash ? { bookHash: prev.bookHash } : {}),
      });
    }
  }
  // Keep any previously-stored items the new fetch dropped (feeds truncate).
  for (const item of existing) {
    if (!incoming.some((i) => i.id === item.id)) merged.push(item);
  }
  return merged;
};

export const useFeedStore = create<FeedState>((set, get) => ({
  feeds: [],
  hydrated: false,
  hydrate: (feeds) => set({ feeds, hydrated: true }),
  addFeed: async (url, fetcher = fetchAndParseFeed) => {
    if (get().feeds.some((f) => f.url === url)) {
      throw new Error(_('You are already subscribed to this feed.'));
    }
    const parsed = await fetcher(url);
    const feed: RssFeed = {
      id: url,
      url,
      title: parsed.title,
      siteUrl: parsed.siteUrl,
      description: parsed.description,
      iconUrl: parsed.iconUrl,
      addedAt: Date.now(),
      lastFetchedAt: Date.now(),
      items: parsed.items.map((i) => ({ ...i, read: false })),
    };
    set((s) => ({ feeds: [feed, ...s.feeds] }));
    return feed;
  },
  removeFeed: (id) => set((s) => ({ feeds: s.feeds.filter((f) => f.id !== id) })),
  refreshFeed: async (id, fetcher = fetchAndParseFeed) => {
    const feed = get().feeds.find((f) => f.id === id);
    if (!feed) return;
    try {
      const parsed = await fetcher(feed.url);
      set((s) => ({
        feeds: s.feeds.map((f) =>
          f.id === id
            ? {
                ...f,
                title: parsed.title || f.title,
                items: mergeItems(f.items, parsed.items),
                lastFetchedAt: Date.now(),
                errorMessage: undefined,
              }
            : f,
        ),
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set((s) => ({
        feeds: s.feeds.map((f) => (f.id === id ? { ...f, errorMessage: message } : f)),
      }));
    }
  },
  markItemRead: (feedId, itemId, read = true, bookHash) =>
    set((s) => ({
      feeds: s.feeds.map((f) =>
        f.id === feedId
          ? {
              ...f,
              items: f.items.map((i) =>
                i.id === itemId
                  ? {
                      ...i,
                      read,
                      bookHash: read ? (bookHash ?? i.bookHash) : undefined,
                    }
                  : i,
              ),
            }
          : f,
      ),
    })),
  resetItemForBook: (book) => {
    let changed = false;
    const bookIdentifier = book.metadata?.identifier;
    const nextFeeds = get().feeds.map((feed) => {
      const trimmedTitle = feed.title.trim();
      const feedGroupId = trimmedTitle ? md5Fingerprint(trimmedTitle) : null;
      const inFeedGroup =
        !!trimmedTitle && (book.groupId === feedGroupId || book.groupName === feed.title);
      const hasIdentifierMatch =
        !!bookIdentifier &&
        feed.items.some(
          (item) => !item.bookHash && !!item.link && bookIdentifier === stableIdentifier(item.link),
        );
      let feedChanged = false;
      const items = feed.items.map((item) => {
        const matches = item.bookHash
          ? item.bookHash === book.hash
          : hasIdentifierMatch
            ? !!bookIdentifier && !!item.link && bookIdentifier === stableIdentifier(item.link)
            : inFeedGroup && item.title === book.title;
        if (!matches || (!item.read && !item.bookHash)) return item;
        feedChanged = true;
        changed = true;
        return { ...item, read: false, bookHash: undefined };
      });
      return feedChanged ? { ...feed, items } : feed;
    });
    if (changed) set({ feeds: nextFeeds });
    return changed;
  },
  unreadCount: (feedId) =>
    get()
      .feeds.find((f) => f.id === feedId)
      ?.items.filter((i) => !i.read).length ?? 0,
}));
