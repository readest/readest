import type { AppService, FileSystem } from '@/types/system';
import type { BookDoc } from '@/libs/document';
import type { ParsedFeed } from '@/types/rss';
import {
  assignSlots,
  loadManifest,
  saveManifest,
  slotForArticleId,
  type FeedManifest,
  type FeedArticleEntry,
} from './feedManifest';
import { fetchAndParseFeed } from './feedClient';
import {
  resolveArticleHtml,
  articleCachePath,
  extractArticle,
  loadArticleCache,
  saveArticleCache,
} from './feedArticleContent';
import { guardedFetchText } from './feedGuardedFetch';
import { makeFeedBook } from './makeFeedBook';
import { getIndexFromCfi } from '@/utils/cfi';
import { pullBookData, pushBookData, type BookDataListings } from '@/services/sync/bookData/engine';
import type { BookDataDestination } from '@/services/sync/bookData/types';
import {
  feedArticlesKind,
  loadArticles,
  saveArticles,
  type CapturedArticle,
  type FeedArticle,
} from './feedArticles';

export interface RefreshDeps {
  fetchAndParse?: (feedUrl: string) => Promise<ParsedFeed>;
  extractFor?: (entry: FeedArticleEntry) => Promise<string>;
}

export interface OpenFeedDeps extends RefreshDeps {
  refresh?: typeof refreshFeedManifest;
  getDestinations?: () => Promise<BookDataDestination[]>;
  /** Where the book opens. */
  location?: string;
  /** The highlighted text of the note a CFI belongs to. */
  quoteOf?: (cfi: string) => string | undefined;
  /** An open book loads again: from what is on this device, without an update. */
  reload?: boolean;
}

// How long an update waits for the articles other devices synced before it asks
// the feed, and before it is over without them.
const ARTICLE_SYNC_WAIT_MS = 5000;
const ARTICLE_SYNC_LIMIT_MS = 30_000;
const UPDATE_AGAIN_MS = 10_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const defaultExtractFor = async (entry: FeedArticleEntry): Promise<string> =>
  extractArticle(await guardedFetchText(entry.link), entry.link);

// AppService publicly exposes the readFile/writeFile/exists surface of FileSystem.
const manifestFs = (appService: AppService) => appService as unknown as FileSystem;

// The feed as this device holds it. Synced articles come first and in the order
// they were captured, so articles without a date sort the same on every device;
// then the ones known only by their entry, whose text couldn't be fetched yet.
const loadFeed = async (
  appService: AppService,
  feedHash: string,
  feedUrl: string,
  title: string,
): Promise<{ manifest: FeedManifest; articles: Map<string, CapturedArticle> }> => {
  const [manifest, articles] = await Promise.all([
    loadManifest(manifestFs(appService), feedHash, feedUrl, title),
    loadArticles(appService, feedHash),
  ]);
  const known = new Map(manifest.entries.map((entry) => [entry.id, entry]));
  const entries = [...articles.values()].map(({ html: _html, capturedAt: _at, ...article }) => ({
    ...article,
    slot: known.get(article.id)?.slot ?? slotForArticleId(article.id),
    read: known.get(article.id)?.read ?? false,
  }));
  const rest = manifest.entries.filter(({ id }) => !articles.has(id));
  return { manifest: { ...manifest, entries: [...entries, ...rest] }, articles };
};

// Fetch the feed, append-only assign slots, and keep the content of entries not
// kept yet (new ones): feed-content-first, page-fetch fallback. Existing
// entries are already kept (immutable) so their content and slots never move.
export async function refreshFeedManifest(
  appService: AppService,
  feedHash: string,
  feedUrl: string,
  title: string,
  deps: RefreshDeps = {},
): Promise<FeedManifest> {
  const fs = manifestFs(appService);
  const fetchAndParse = deps.fetchAndParse ?? fetchAndParseFeed;
  const extractFor = deps.extractFor ?? defaultExtractFor;
  const { manifest: prev, articles } = await loadFeed(appService, feedHash, feedUrl, title);
  const parsed = await fetchAndParse(feedUrl);
  const manifest = assignSlots(prev, parsed);
  const itemById = new Map(parsed.items.map((it) => [it.id, it]));
  const listed = new Set(prev.entries.map(({ id }) => id));
  const kept: FeedArticle[] = [];
  const fresh: FeedArticle[] = [];
  for (const { slot, read, ...article } of manifest.entries) {
    if (articles.has(article.id)) continue;
    try {
      // One file each until the batch below: a refresh cut off midway keeps the
      // pages it fetched. An earlier version kept every article this way.
      const cached = await loadArticleCache(fs, feedHash, article.id).catch(() => null);
      if (cached !== null) {
        (listed.has(article.id) ? kept : fresh).push({ ...article, html: cached });
        continue;
      }
      const item = itemById.get(article.id);
      const decision = item ? resolveArticleHtml(item) : ({ needsPage: true } as const);
      const html =
        'html' in decision ? decision.html : await extractFor({ ...article, slot, read });
      fresh.push({ ...article, html });
      await saveArticleCache(fs, feedHash, article.id, html);
    } catch {
      // One article failing (network, extraction) must not abort the refresh:
      // the entry keeps its slot, renders as an offline placeholder, and is
      // retried on the next refresh.
    }
  }
  // They are as old as the feed here, not new in it.
  if (kept.length) await saveArticles(appService, feedHash, kept, 0);
  if (fresh.length) await saveArticles(appService, feedHash, fresh);
  for (const { id } of [...kept, ...fresh]) {
    await appService.deleteFile(articleCachePath(feedHash, id), 'Books').catch(() => {});
  }
  const updated: FeedManifest = { ...manifest, lastFetchedAt: Date.now() };
  await saveManifest(fs, feedHash, updated);
  return updated;
}

// The text of an article, also one an earlier version kept; null when fetching it failed.
const loadHtml = async (appService: AppService, feedHash: string, { articles }: Feed, id: string) =>
  articles.get(id)?.html ??
  (await loadArticleCache(manifestFs(appService), feedHash, id).catch(() => null));

const buildFeedBookDoc = (
  appService: AppService,
  feedHash: string,
  feed: Feed,
  quoteOf: OpenFeedDeps['quoteOf'],
): Promise<BookDoc> =>
  makeFeedBook(
    feed.manifest,
    async ({ id }) =>
      (await loadHtml(appService, feedHash, feed, id)) ??
      '<p>Article content unavailable offline.</p>',
    quoteOf,
  );

type Feed = Awaited<ReturnType<typeof loadFeed>>;

// What an open book shows, and how to bring it up to date.
interface FeedSource {
  feedHash: string;
  builtAt: number;
  contents: (string | undefined)[][];
  /** Slots of the articles it only lists, without their text. */
  empty: Set<string>;
  update: () => Promise<unknown>;
  load: () => Promise<Feed>;
  build: (feed: Feed) => Promise<BookDoc>;
}

const sources = new WeakMap<BookDoc, FeedSource>();
const refreshes = new Map<string, Promise<unknown>>();
// Each feed's last update: over, at `at`, once this device has what other
// devices synced and what is new in the feed.
const updates = new Map<string, { pulled: Promise<unknown>; done: Promise<unknown>; at: number }>();

const contentsOf = ({ manifest, articles }: Feed) =>
  manifest.entries.map(({ id, title, publishedAt }) => [
    id,
    title,
    publishedAt,
    articles.get(id)?.html,
  ]);

const textsOf = ({ sections }: BookDoc) =>
  Promise.all(sections.map(({ loadText }) => loadText?.()));

/** Whether a CFI points into an article the open feed doesn't have, or not the text of. */
export const lacksArticle = (bookDoc: BookDoc, cfi: string): boolean => {
  const slot = String(getIndexFromCfi(cfi));
  return !bookDoc.sections.some(({ id }) => id === slot) || !!sources.get(bookDoc)?.empty.has(slot);
};

/**
 * Whether an update may still bring an article another device has read: the one
 * running, or another one started here. False when the feed was updated just
 * now: then no one can give it.
 */
export const updateFeedAgain = (bookDoc: BookDoc): boolean => {
  const source = sources.get(bookDoc);
  if (!source) return false;
  const { at = 0 } = updates.get(source.feedHash) ?? {};
  if (at !== Infinity) {
    if (Date.now() - at < UPDATE_AGAIN_MS) return false;
    void source.update();
  }
  return true;
};

/** Waits for the open feed's update: the book it now makes, or null when it is the same. */
export const updatedFeedBookDoc = async (bookDoc: BookDoc): Promise<BookDoc | null> => {
  const source = sources.get(bookDoc);
  if (!source) return null;
  await updates.get(source.feedHash)?.done;
  const feed = await source.load();
  const [now, before] = [contentsOf(feed), source.contents];
  const isSame =
    now.length === before.length &&
    now.every((entry, i) => entry.every((value, j) => value === before[i]![j]));
  return isSame ? null : source.build(feed);
};

/**
 * Asked after an update of the open feed: whether it got articles since it was
 * finished, at `finishedAt`. That is, ones no device had captured by then, or
 * ones the open book didn't show yet when its reader came to the end of it.
 */
export const trackNewArticles = (bookDoc: BookDoc) => {
  const source = sources.get(bookDoc);
  const shown = new Set(bookDoc.sections.map(({ id }) => id));
  return async (finishedAt: number): Promise<boolean> => {
    if (!source) return false;
    const { manifest, articles } = await source.load();
    return manifest.entries.some(
      ({ id, slot }) =>
        (articles.get(id)?.capturedAt ?? 0) > finishedAt ||
        (finishedAt >= source.builtAt && !shown.has(String(slot))),
    );
  };
};

/**
 * Gives the open book the articles `updated` has after its own. False when it
 * can't: one goes between the others, or the text of one changed.
 */
export const growFeedBookDoc = async (bookDoc: BookDoc, updated: BookDoc): Promise<boolean> => {
  const [before, now] = await Promise.all([textsOf(bookDoc), textsOf(updated)]);
  const { sections, toc } = updated;
  if (!bookDoc.sections.every(({ id }, i) => id === sections[i]?.id && before[i] === now[i])) {
    return false;
  }
  Object.assign(bookDoc, { sections, toc });
  sources.set(bookDoc, sources.get(updated)!);
  return true;
};

// Take in what other devices synced, then what is new in the feed, and send that.
const startUpdate = (
  appService: AppService,
  feedHash: string,
  feedUrl: string,
  title: string,
  deps: OpenFeedDeps,
): Promise<unknown> => {
  const refresh = deps.refresh ?? refreshFeedManifest;
  const getDestinations =
    deps.getDestinations ??
    (async () => {
      const { getBookDataDestinations } = await import('@/services/sync/bookData/destinationsFor');
      return getBookDataDestinations(appService, feedHash, true);
    });
  const kind = feedArticlesKind(appService, feedHash);
  const listings: BookDataListings = new Map();
  const destinations = getDestinations().catch(() => []);
  const pulled = destinations.then((to) => pullBookData(kind, feedHash, to, listings));
  const refreshed = Promise.race([pulled, sleep(ARTICLE_SYNC_WAIT_MS)])
    .then(() => refresh(appService, feedHash, feedUrl, title, deps))
    // Offline: the reader shows what this device has, and the next open retries.
    .catch(() => {})
    .finally(() => refreshes.delete(feedHash));
  const done = Promise.all([refreshed, Promise.race([pulled, sleep(ARTICLE_SYNC_LIMIT_MS)])]);
  refreshes.set(feedHash, refreshed);
  const running = { pulled, done, at: Infinity };
  updates.set(feedHash, running);
  void done.then(async () => {
    running.at = Date.now();
    await pushBookData(kind, feedHash, await destinations, listings);
  });
  return refreshed;
};

// Stale-while-revalidate open: when this device already has articles, build
// the BookDoc from them immediately and update in the background: the open
// book takes in what is new (showFeedUpdate). Only a first open (no articles),
// or one at a position file sync brought along from an article that isn't here
// yet, blocks on the network — there is nothing to show yet.
export async function openFeedBookDoc(
  appService: AppService,
  feedHash: string,
  feedUrl: string,
  title: string,
  deps: OpenFeedDeps = {},
): Promise<BookDoc> {
  const load = () => loadFeed(appService, feedHash, feedUrl, title);
  const update = () =>
    refreshes.get(feedHash) ?? startUpdate(appService, feedHash, feedUrl, title, deps);
  const build = async (feed: Feed) => {
    const bookDoc = await buildFeedBookDoc(appService, feedHash, feed, deps.quoteOf);
    const empty = new Set<string>();
    for (const { id, slot } of feed.manifest.entries) {
      if ((await loadHtml(appService, feedHash, feed, id)) === null) empty.add(String(slot));
    }
    sources.set(bookDoc, {
      feedHash,
      builtAt: Date.now(),
      contents: contentsOf(feed),
      empty,
      update,
      load,
      build,
    });
    return bookDoc;
  };
  let feed = await load();
  if (!deps.reload) {
    const refreshed = update();
    const { entries } = feed.manifest;
    const slot = deps.location && getIndexFromCfi(deps.location);
    const lacksSlot = () => !feed.manifest.entries.some((entry) => entry.slot === slot);
    if (slot && lacksSlot()) {
      // Opened without it, the book would start at its first page.
      const { pulled, done } = updates.get(feedHash)!;
      const limit = sleep(ARTICLE_SYNC_LIMIT_MS);
      await Promise.race([pulled, refreshed, limit]);
      feed = await load();
      if (lacksSlot()) {
        await Promise.race([done, limit]);
        feed = await load();
      }
    } else if (!entries.length) {
      await refreshed;
      feed = await load();
      if (!feed.manifest.entries.length) {
        // The feed is down, but the articles of another device can still come.
        await updates.get(feedHash)!.done;
        feed = await load();
      }
    }
  }
  return build(feed);
}
