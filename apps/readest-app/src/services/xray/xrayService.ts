import * as CFI from 'foliate-js/epubcfi.js';
import { emit, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { create } from 'zustand';
import {
  getAITranslator,
  isAIAvailable,
  isAICallsUsedUp,
  READEST_CLOUD_AI,
} from '@/services/dictionaries/providers/contextProvider';
import { BUILTIN_PROVIDER_IDS } from '@/services/dictionaries/types';
import environmentConfig, { isTauriAppPlatform, isWebAppPlatform } from '@/services/environment';
import { prepareOnDevice } from '@/services/translators/custom/onDevice';
import { resolveTargetLang } from '@/services/translators/utils';
import { useBookDataStore } from '@/store/bookDataStore';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';
import { getLLMTranslators, useCustomTranslatorStore } from '@/store/customTranslatorStore';
import { useLibraryStore } from '@/store/libraryStore';
import { getBookProgress } from '@/store/readerProgressStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import type { CustomTranslator } from '@/types/translation';
import { getSeriesIndex } from '@/utils/book';
import { eventDispatcher } from '@/utils/event';
import { getTargetLang, stubTranslation as _ } from '@/utils/misc';
import { hasTool } from '@/utils/annotationToolbar';
import type { XRayPassage } from './bookText';
import type { XRayMention, XRayMentions } from './mentions';
import {
  checkpointXRay,
  deleteXRay,
  getXRay,
  getXRayEnd,
  getXRayGeneration,
  invalidateXRay,
  readXRay,
  readShelfXRay,
  replaceXRay,
  saveXRayBatch,
} from './store';
import { sameBookHashes, seriesXRay, withSeries } from './series';
import type { XRay } from './snapshot';
import { estimateTokens } from './tokens';

/**
 * Book text in one request, in estimated tokens: enough for names and events to
 * repeat within it. 12,000 characters of English, about 3,000 of Chinese, which
 * carry about as much of the book.
 */
const BATCH_TOKENS = 3_000;
/** By translator, as much as a small model has taken before its replies broke or were cut off. */
const batchLimits = new Map<string, number>();
/** Behind the page by more, reading on while reading leaves the catch-up to Update (#8360). */
const AUTO_UPDATE_TOKENS = 10 * BATCH_TOKENS;
/** Requests at once; as many as translating a page sends. */
const IN_FLIGHT = 4;
/** Names already in the X-Ray to send with it, the latest ones. */
const KNOWN_NAMES = 200;

/** Continue from the selected translator, wrapping once. Cloud never participates. */
const fallbacksFor = (id: string) => {
  if (id === READEST_CLOUD_AI || !useCustomDictionaryStore.getState().settings.xrayFallback)
    return [];
  const ids = getLLMTranslators().map((t) => t.id);
  const index = ids.indexOf(id);
  return index < 0 ? [] : [...ids.slice(index + 1), ...ids.slice(0, index)];
};

const getFallback = (id: string) =>
  useCustomDictionaryStore.getState().settings.xrayFallback
    ? getLLMTranslators().find((t) => t.id === id)
    : undefined;

/** Where the X-Ray ended, and the page, when reading on found it too far behind. */
interface XRayBehind {
  position: number;
  location: string;
}

interface XRayState {
  /**
   * Books being read into the X-Ray, or whose last update failed or, at the
   * page `nothingNewAt`, found nothing to read.
   */
  updates: Record<
    string,
    { running: boolean; error?: string; behind?: XRayBehind; nothingNewAt?: string }
  >;
  /** Bumped when an X-Ray changes. */
  revision: number;
  /** The latest lookup with the X-Ray tool, for the Notebook's tab. */
  lookup: { word: string; id: number } | null;
  /** The X-Ray tab is on screen, so its lookups show there instead of in a popup. */
  isDocked: boolean;
}

export const useXRayStore = create<XRayState>(() => ({
  updates: {},
  revision: 0,
  lookup: null,
  isDocked: false,
}));

export const setXRayLookup = (word: string) =>
  useXRayStore.setState(({ lookup }) => ({ lookup: { word, id: (lookup?.id ?? 0) + 1 } }));

/** The X-Ray asks the Context Dictionary's AI, on the same terms. */
export const isXRayAvailable = isAIAvailable;

const bookHashOf = (bookKey: string) => bookKey.split('-')[0]!;

/** X-Ray is set up here, and on: as a dictionary, as a tool, or reading on while reading. */
const isXRayOn = (bookKey: string) => {
  const { providerEnabled, xrayAutoUpdate } = useCustomDictionaryStore.getState().settings;
  const viewSettings = useReaderStore.getState().getViewSettings(bookKey);
  return (
    isXRayAvailable() &&
    (!!providerEnabled[BUILTIN_PROVIDER_IDS.xray] ||
      !!xrayAutoUpdate ||
      hasTool(viewSettings, 'xray'))
  );
};

// Updates, syncs and Clear change a book's stored X-Ray one at a time.
const locks = new Map<string, Promise<void>>();
const lock = async (bookHash: string): Promise<() => void> => {
  const previous = locks.get(bookHash) ?? Promise.resolve();
  let release!: () => void;
  const tail = previous.then(() => new Promise<void>((resolve) => (release = resolve)));
  locks.set(bookHash, tail);
  await previous;
  return () => {
    release();
    if (locks.get(bookHash) === tail) locks.delete(bookHash);
  };
};

/** Dismisses the last update error for a book without touching a running update. */
export const dismissXRayError = (bookKey: string) => {
  const bookHash = bookHashOf(bookKey);
  useXRayStore.setState(({ updates }) => {
    const current = updates[bookHash];
    if (!current?.error) return {};
    return { updates: { ...updates, [bookHash]: { ...current, error: undefined } } };
  });
};

/** Whether a book's X-Ray keeps to what was read; switched off, it covers the whole book (#8229). */
export const isXRaySpoilerFree = (bookKey: string) =>
  useReaderStore.getState().getViewSettings(bookKey)?.xraySpoilerFree !== false;

export const useXRaySpoilerFree = (bookKey: string) =>
  useReaderStore((s) => s.getViewSettings(bookKey)?.xraySpoilerFree !== false);

const seriesOf = (book?: Book | null) =>
  typeof book?.metadata?.series === 'string' ? book.metadata.series.trim() : '';

/**
 * The books of an open book's series with a lower series number, in order:
 * none without a number, so that no later book adds spoilers (#8242).
 */
const earlierInSeries = (bookKey: string): string[] => {
  const book = useBookDataStore.getState().getBookData(bookKey)?.book;
  const series = seriesOf(book);
  const index = getSeriesIndex(book?.metadata?.seriesIndex);
  if (!series || index === undefined) return [];
  return useLibraryStore
    .getState()
    .library.flatMap((other) => {
      const at = getSeriesIndex(other.metadata?.seriesIndex);
      const earlier = !other.deletedAt && seriesOf(other) === series && at !== undefined;
      return earlier && at < index ? [{ hash: other.hash, at }] : [];
    })
    .sort((a, b) => a.at - b.at)
    .map(({ hash }) => hash);
};

// The open book can change after each batch without changing its shelf peers.
const shelves = new Map<
  string,
  { hashes: string[]; xray: Promise<XRay | null>; unsubscribe: () => void }
>();

export const forgetShelfXRay = (bookKey: string) => {
  shelves.get(bookKey)?.unsubscribe();
  shelves.delete(bookKey);
};

export const isCurrentShelfXRay = (bookKey: string, request: Promise<XRay | null>) =>
  shelves.get(bookKey)?.xray === request;

export const getShelfXRay = (bookKey: string, hashes: string[]) => {
  if (!useReaderStore.getState().viewStates[bookKey]) return Promise.resolve(null);
  const previous = shelves.get(bookKey);
  if (previous && sameBookHashes(previous.hashes, hashes)) return previous.xray;
  const xray = environmentConfig.getAppService().then((app) => readShelfXRay(app, hashes));
  previous?.unsubscribe();
  const stopReader = useReaderStore.subscribe(({ viewStates }) => {
    if (!viewStates[bookKey] || isXRaySpoilerFree(bookKey)) forgetShelfXRay(bookKey);
  });
  const stopSettings = useSettingsStore.subscribe((state, previous) => {
    if (state.settings.bookshelves !== previous.settings.bookshelves) forgetShelfXRay(bookKey);
  });
  shelves.set(bookKey, {
    hashes,
    xray,
    unsubscribe: () => {
      stopReader();
      stopSettings();
    },
  });
  xray.catch(() => {
    if (isCurrentShelfXRay(bookKey, xray)) forgetShelfXRay(bookKey);
  });
  return xray;
};

// What the earlier books of the open series say, read once, and again after
// one of them changes.
let series: { hashes: string[]; xray: Promise<XRay | null> } | null = null;

/** Tells the X-Ray on screen that the X-Ray of a book changed. */
const bump = (bookHash: string) => {
  for (const [key, shelf] of shelves) if (shelf.hashes.includes(bookHash)) forgetShelfXRay(key);
  if (series?.hashes.includes(bookHash)) series = null;
  useXRayStore.setState(({ revision }) => ({ revision: revision + 1 }));
};

export const __resetXRaySeriesForTests = () => {
  for (const key of shelves.keys()) forgetShelfXRay(key);
  series = null;
};

/** What the earlier books of an open book's series say; null when they say nothing. */
const getSeriesXRay = (bookKey: string): Promise<XRay | null> => {
  const hashes = earlierInSeries(bookKey);
  if (!hashes.length) return Promise.resolve(null);
  if (!series || !sameBookHashes(series.hashes, hashes)) {
    const xray = environmentConfig.getAppService().then(async (appService) => {
      const books = await Promise.all(hashes.map((hash) => readXRay(appService, hash)));
      return books.some((batches) => batches.length) ? seriesXRay(books) : null;
    });
    const read = { hashes, xray };
    series = read;
    xray.catch(() => {
      if (series === read) series = null;
    });
  }
  return series.xray;
};

// The page a quote or a mention was opened from, by open book.
const openedFrom = new Map<string, string>();

/**
 * How far an open book was read: its current page, or the one the reader left
 * for a quote while they are before it. Without that, a look at where a
 * character first came up would empty the X-Ray that led there.
 */
const getReadLocation = (bookKey: string): string | undefined => {
  const location = getBookProgress(bookKey)?.location;
  const from = openedFrom.get(bookKey);
  return location && from && CFI.compare(from, location) > 0 ? from : location;
};

/** Past the page they left for a quote, the X-Ray goes with the reader again. */
export const endQuoteVisit = (bookKey: string, location: string) => {
  const from = openedFrom.get(bookKey);
  if (from && CFI.compare(location, from) > 0) openedFrom.delete(bookKey);
};

// The X-Ray last shown with its series, while neither has changed.
let shown: { own: XRay | null; series: XRay; xray: XRay } | null = null;

/**
 * The X-Ray of an open book, up to where it was read unless it isn't
 * spoiler-free, followed by what the earlier books of its series say.
 */
export const getBookXRay = async (bookKey: string): Promise<XRay | null> => {
  const location = getReadLocation(bookKey);
  if (!location) return null;
  getTabs();
  const end = isXRaySpoilerFree(bookKey) ? location : undefined;
  const appService = await environmentConfig.getAppService();
  const [own, earlier] = await Promise.all([
    getXRay(appService, bookHashOf(bookKey), end),
    getSeriesXRay(bookKey),
  ]);
  if (!earlier) return own;
  if (shown?.own !== own || shown.series !== earlier) {
    shown = { own, series: earlier, xray: withSeries(own, earlier) };
  }
  return shown.xray;
};

/**
 * Where an open book mentions any of `names`, up to where it was read, or in
 * the whole book with Spoiler-Free off. Asks no AI.
 */
export const getBookMentions = async (
  bookKey: string,
  names: readonly string[],
  limit: number,
): Promise<XRayMentions> => {
  const location = getReadLocation(bookKey);
  const bookDoc = useBookDataStore.getState().getBookData(bookKey)?.bookDoc;
  if (!location || !bookDoc) return { count: 0, mentions: [] };
  const { findMentions } = await import('./mentions');
  return findMentions(bookDoc, isXRaySpoilerFree(bookKey) ? location : undefined, names, limit);
};

/** How often an open book mentions each of `characters` from its current page on, by id. Asks no AI. */
export const countBookMentions = async (
  bookKey: string,
  characters: readonly { id: string; name: string; aliases: string[] }[],
): Promise<Map<string, number>> => {
  const location = getBookProgress(bookKey)?.location;
  const bookDoc = useBookDataStore.getState().getBookData(bookKey)?.bookDoc;
  if (!location || !bookDoc) return new Map();
  const { countMentions } = await import('./mentions');
  const people = characters.map(({ name, aliases }) => [name, ...aliases]);
  const counts = await countMentions(bookDoc, location, people);
  return new Map(characters.map(({ id }, i) => [id, counts[i]!]));
};

/** Shows a quote in the book: an unpinned Notebook closes, and Go Back returns to where reading was. */
export const openQuote = (bookKey: string, cfi: string) => {
  const from = getReadLocation(bookKey);
  if (from) openedFrom.set(bookKey, from);
  eventDispatcher.dispatch('navigate', { bookKey, cfi });
  useReaderStore.getState().getView(bookKey)?.goTo(cfi, { focus: true, step: 'xray' });
};

export const openMention = async (bookKey: string, mention: XRayMention) => {
  const bookDoc = useBookDataStore.getState().getBookData(bookKey)?.bookDoc;
  if (!bookDoc) return;
  const { cfiOfMention } = await import('./mentions');
  openQuote(bookKey, await cfiOfMention(bookDoc, mention));
};

const controllers = new Map<string, AbortController>();
// Updates a purge reached, a stopped one too: nothing to sync after.
const purged = new WeakSet<AbortController>();

const STOPPED = 'stopped';
const PURGED_EVENT = 'book-xray-purged';
const CHANGED_EVENT = 'book-xray-changed';
let tabs: BroadcastChannel | undefined;

const refreshPeer = (hash: string) => {
  if (invalidateXRay(hash) || series?.hashes.includes(hash)) return bump(hash);
  for (const shelf of shelves.values()) {
    if (shelf.hashes.includes(hash)) return bump(hash);
  }
};

const getTabs = () => {
  if (
    typeof window === 'undefined' ||
    isTauriAppPlatform() ||
    !isWebAppPlatform() ||
    typeof BroadcastChannel === 'undefined'
  )
    return;
  if (!tabs) {
    tabs = new BroadcastChannel(CHANGED_EVENT);
    tabs.onmessage = ({ data }) => refreshPeer(data);
  }
  return tabs;
};

const notifyPeers = (bookHash: string) => {
  getTabs()?.postMessage(bookHash);
  if (isTauriAppPlatform()) {
    void emit(CHANGED_EVENT, { bookHash, sourceLabel: getCurrentWindow().label }).catch((err) =>
      console.warn('Failed to notify other windows of an X-Ray change', err),
    );
  }
};

export const stopXRayUpdate = (bookKey: string) =>
  controllers.get(bookHashOf(bookKey))?.abort(STOPPED);

/** Stops the book's update here, then drops its X-Ray once that has saved its last batch. */
const dropXRay = async (appService: AppService, bookHash: string) => {
  const controller = controllers.get(bookHash);
  if (controller) {
    purged.add(controller);
    controller.abort(STOPPED);
  }
  const unlock = await lock(bookHash);
  try {
    await deleteXRay(appService, bookHash);
  } finally {
    unlock();
  }
  bump(bookHash);
};

/**
 * Drops the X-Ray of a purged book. On desktop the book may be updating in a
 * reader window of its own, with its own copy of this module, so every other
 * window is told to stop and drop it too (#8500).
 */
export const purgeBookXRay = async (appService: AppService, bookHash: string) => {
  try {
    await dropXRay(appService, bookHash);
  } finally {
    getTabs()?.postMessage(bookHash);
    if (appService.hasWindow) {
      void emit(PURGED_EVENT, bookHash).catch((err) =>
        console.warn('Failed to send an X-Ray purge to other windows', err),
      );
    }
  }
};

// Every window drops it, not only one with an update running: an update may
// have saved a last batch after the purge's delete and ended before this came.
// The Tauri static export also loads this module in Node, where there is no
// window.
if (isTauriAppPlatform() && typeof window !== 'undefined') {
  void listen<{ bookHash: string; sourceLabel: string }>(CHANGED_EVENT, ({ payload }) => {
    if (payload.sourceLabel !== getCurrentWindow().label) refreshPeer(payload.bookHash);
  });
  void listen<string>(PURGED_EVENT, ({ payload: bookHash }) => {
    void environmentConfig
      .getAppService()
      .then((appService) => dropXRay(appService, bookHash))
      .catch((err) =>
        console.warn('Failed to drop the X-Ray of a book purged in another window', err),
      );
  });
}

/** Syncs the X-Ray of a book; true when that took in something. */
const syncXRayOf = async (bookHash: string): Promise<boolean> => {
  const unlock = await lock(bookHash);
  try {
    const appService = await environmentConfig.getAppService();
    const [{ getBookDataDestinations }, { syncXRay }] = await Promise.all([
      import('@/services/sync/bookData/destinationsFor'),
      import('./sync'),
    ]);
    const destinations = await getBookDataDestinations(appService, bookHash);
    return destinations.length > 0 && (await syncXRay(appService, bookHash, destinations));
  } catch (err) {
    console.warn('X-Ray sync failed', err);
    return false;
  } finally {
    unlock();
  }
};

/**
 * Takes in what other devices read into a book's X-Ray, and a Clear on one of
 * them, through Book Data sync; then sends them what this one read (#8139).
 * The earlier books of its series too, which may have been read elsewhere.
 */
export const syncBookXRay = async (bookKey: string): Promise<void> => {
  try {
    if (!isXRayOn(bookKey)) return;
    for (const bookHash of [bookHashOf(bookKey), ...earlierInSeries(bookKey)]) {
      if (await syncXRayOf(bookHash)) {
        bump(bookHash);
        notifyPeers(bookHash);
      }
    }
  } catch (err) {
    console.warn('X-Ray sync failed', err);
  }
};

/**
 * Forgets a book's X-Ray, on every device it syncs to, once the reader
 * confirms `question`, or `syncedQuestion` while it syncs somewhere.
 */
export const clearBookXRay = async (
  bookKey: string,
  question: string,
  syncedQuestion: string,
): Promise<void> => {
  const appService = await environmentConfig.getAppService();
  const bookHash = bookHashOf(bookKey);
  const { hasBookDataDestination } = await import('@/services/sync/bookData/destinationsFor');
  if (!(await appService.ask(hasBookDataDestination(bookHash) ? syncedQuestion : question))) {
    return;
  }
  stopXRayUpdate(bookKey);
  const unlock = await lock(bookHash);
  try {
    // After any Clear synced from elsewhere, whatever this device's clock says.
    const generation = Math.max(Date.now(), (await getXRayGeneration(appService, bookHash)) + 1);
    await replaceXRay(appService, bookHash, generation, []);
  } finally {
    unlock();
  }
  bump(bookHash);
  notifyPeers(bookHash);
  void syncBookXRay(bookKey);
};

/**
 * Reads the book into its X-Ray, from where that ends to the current page, or
 * to the end of a book that isn't spoiler-free. `wholeBatches`, for reading on
 * while reading, keeps to the current page and leaves a remainder for later
 * rather than ask the AI about a page or two, and a catch-up of more than ten
 * batches to Update.
 */
export const updateXRay = async (
  bookKey: string,
  { wholeBatches = false }: { wholeBatches?: boolean } = {},
): Promise<void> => {
  const bookHash = bookHashOf(bookKey);
  // Zero, from a cleared field, leaves the limit to the provider.
  const maxOutputTokens =
    useCustomDictionaryStore.getState().settings.xrayMaxOutputTokens || undefined;
  const location = getBookProgress(bookKey)?.location;
  const { book, bookDoc } = useBookDataStore.getState().getBookData(bookKey) ?? {};
  if (!isXRayAvailable() || !location || !book || !bookDoc) return;
  if (controllers.has(bookHash)) return;

  // Taken once: the switch may change while this runs.
  const wholeBook = !wholeBatches && !isXRaySpoilerFree(bookKey);
  const controller = new AbortController();
  const { signal } = controller;
  controllers.set(bookHash, controller);
  const setUpdate = (update: XRayState['updates'][string]) =>
    useXRayStore.setState(({ updates }) => ({ updates: { ...updates, [bookHash]: update } }));
  let error: string | undefined;
  let behind: XRayBehind | undefined;
  let asked: CustomTranslator | undefined;
  let unlock: (() => void) | undefined;
  let saves = 0;
  // Batches are saved in reading order, one after another.
  let saved: Promise<void> = Promise.resolve();
  try {
    // Asked once the update is registered: Clear can stop it while a session refreshes.
    const translator = await getAITranslator('xray');
    if (!translator) throw new Error(_('Sign in to use it.'));
    asked = translator;
    signal.throwIfAborted();
    // After a sync of the book begun before, such as on opening it.
    unlock = await lock(bookHash);
    const appService = await environmentConfig.getAppService();
    const { translateTargetLang } = useReaderStore.getState().getViewSettings(bookKey) ?? {};
    const targetLang = resolveTargetLang(translateTargetLang, book) || getTargetLang();
    const fallbacks = fallbacksFor(translator.id);
    const input = {
      bookTitle: book.title,
      bookAuthor: book.author,
      sourceLang: book.primaryLanguage || 'AUTO',
      targetLang,
    };
    const [{ readPassages }, { extractXRay, MIN_TOKENS }, { position, names }, earlier] =
      await Promise.all([
        import('./bookText'),
        import('./extract'),
        getXRayEnd(appService, bookHash),
        getSeriesXRay(bookKey),
      ]);
    const prepare = async (provider: CustomTranslator) => {
      const onDevice = provider.type === 'apple-intelligence';
      const key = `${provider.baseUrl}\n${provider.model}`;
      let limit = BATCH_TOKENS;
      if (onDevice) {
        // A quarter of the model's window: the prompt and the reply need room too.
        limit = (await prepareOnDevice(targetLang)).contextSize / 4;
      }
      const model = {
        provider,
        onDevice,
        get tokens() {
          return Math.min(limit, batchLimits.get(key) ?? Infinity);
        },
        shorten(tooLong: number) {
          // A short last batch before the page says little about the limit.
          const budget = model.tokens;
          if (tooLong <= budget / 2) return;
          batchLimits.set(key, Math.min(budget, Math.max(MIN_TOKENS, tooLong / 2)));
        },
      };
      return model;
    };
    const next = async (error: unknown) => {
      while (fallbacks.length) {
        signal.throwIfAborted();
        const other = getFallback(fallbacks.shift()!);
        if (!other) continue;
        try {
          return await prepare(other);
        } catch (err) {
          // The on-device model may not support this language.
          error = err;
        }
      }
      throw error;
    };
    let current = await prepare(translator).catch(next);
    // The book's own names last, so they are the latest, those of earlier books too.
    const known = new Set(earlier?.entities.map(({ name }) => name));
    for (const name of names) {
      known.delete(name);
      known.add(name);
    }
    const inFlight: Promise<void>[] = [];
    let batch: XRayPassage[] = [];
    let tokens = 0;
    const flush = async () => {
      setUpdate({ running: true });
      const passages = batch;
      batch = [];
      tokens = 0;
      while (inFlight.length >= (current.onDevice ? 1 : IN_FLIGHT)) await inFlight.shift();
      const recent = [...known].slice(-KNOWN_NAMES);
      const previous = saved;
      // Keep the primary limit for this batch's own halves. The next batch and
      // every fallback request use the latest limit for their model.
      let tried = current.provider.id === translator.id ? { ...current } : current;
      const check = () => {
        const live = getFallback(tried.provider.id);
        if (!live) controller.abort(STOPPED);
        return live;
      };
      let unsubscribe: (() => void) | undefined;
      const resolve = async () => {
        if (tried.provider.id === translator.id) return tried;
        // Also stop requests already in flight, including retries inside the SDK.
        if (!unsubscribe) {
          const offSettings = useCustomDictionaryStore.subscribe(check);
          const offTranslators = useCustomTranslatorStore.subscribe(check);
          unsubscribe = () => {
            offSettings();
            offTranslators();
          };
        }
        for (;;) {
          const live = check();
          if (!live) throw STOPPED;
          if (live === tried.provider) return tried;
          const updated = await prepare(live);
          if (tried === current) current = updated;
          tried = updated;
        }
      };
      const retry = async (error: unknown) => {
        // If several batches failed together, the first picks the next translator.
        await previous;
        signal.throwIfAborted();
        if (tried.provider.id === current.provider.id) current = await next(error);
        tried = current;
      };
      const extracted = extractXRay(
        { resolve, retry },
        passages,
        recent,
        input,
        signal,
        maxOutputTokens,
      ).finally(() => unsubscribe?.());
      extracted.catch(() => {});
      // Save in reading order, only once every part of the batch succeeded.
      saved = previous.then(async () => {
        const data = await extracted;
        signal.throwIfAborted();
        const last = passages.at(-1)!;
        await saveXRayBatch(appService, bookHash, {
          position: last.position,
          endCfi: last.cfiAt(last.text.length),
          data,
        });
        saves++;
        for (const { name } of data.entities) known.add(name);
        bump(bookHash);
      });
      saved.catch((err) => controller.abort(err));
      inFlight.push(saved);
    };
    const read = async (from: number, passages: AsyncIterable<XRayPassage> | XRayPassage[]) => {
      let last = from;
      for await (const passage of passages) {
        signal.throwIfAborted();
        const size = estimateTokens(passage.text);
        if (batch.length && tokens + size > current.tokens) await flush();
        batch.push(passage);
        tokens += size;
        last = passage.position;
      }
      return last;
    };
    let passages: AsyncIterable<XRayPassage> | XRayPassage[] = readPassages(
      bookDoc,
      position,
      location,
    );
    if (wholeBatches) {
      // Found too far behind, the book isn't read for it again until the X-Ray
      // moves or the reader goes back.
      const was = useXRayStore.getState().updates[bookHash]?.behind;
      if (was?.position === position && CFI.compare(location, was.location) >= 0) {
        behind = was;
        return;
      }
      const ahead: XRayPassage[] = [];
      let length = 0;
      for await (const passage of passages) {
        signal.throwIfAborted();
        length += estimateTokens(passage.text);
        if (length > AUTO_UPDATE_TOKENS) {
          behind = { position, location };
          return;
        }
        ahead.push(passage);
      }
      passages = ahead;
    }
    const atPage = await read(position, passages);
    // Off Spoiler-Free, Update reads on to the end of the book, past a batch
    // that ends at the page: switched on again, the X-Ray keeps what was read.
    if (wholeBook) {
      if (batch.length) await flush();
      await read(atPage, readPassages(bookDoc, atPage));
    }
    if (batch.length && !wholeBatches) await flush();
    await saved;
    if (saves) await checkpointXRay(appService);
  } catch (err) {
    if (signal.reason !== STOPPED) {
      error = isAICallsUsedUp(asked, err)
        ? _("You have used this week's AI credits.")
        : err instanceof Error
          ? err.message
          : String(err);
    }
  } finally {
    // What was asked before a failure, such as a section that won't load, is
    // still saved: before a sync or Clear of the book can run.
    await saved.catch(() => {});
    unlock?.();
    controllers.delete(bookHash);
    const nothingNew = !wholeBatches && !saves && !error && !signal.aborted;
    setUpdate({ running: false, error, behind, nothingNewAt: nothingNew ? location : undefined });
  }
  if (saves && !purged.has(controller)) {
    notifyPeers(bookHash);
    void syncBookXRay(bookKey);
  }
};
