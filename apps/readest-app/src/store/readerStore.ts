import { create } from 'zustand';

import {
  Book,
  BookContent,
  BookConfig,
  PageInfo,
  BookProgress,
  ViewSettings,
  TimeInfo,
  FIXED_LAYOUT_FORMATS,
} from '@/types/book';
import { Insets } from '@/types/misc';
import { EnvConfigType } from '@/services/environment';
import { FoliateView } from '@/types/view';
import { isAbsEbook } from '@/utils/audiobook';
import { partialMD5 } from '@/utils/md5';
import { DocumentLoader, TOCItem } from '@/libs/document';
import {
  isPseStreamFileName,
  openPseStreamBook,
  parsePseStreamFileName,
} from '@/services/opds/pseStream';
import type { AppService } from '@/types/system';
import type { SystemSettings } from '@/types/settings';
import { isFeedBook, isFeedBookUrl, parseFeedBookUrl } from '@/services/rss/feedBookUrl';
import { lacksArticle, openFeedBookDoc } from '@/services/rss/feedReader';
import { computeBookNav, hydrateBookNav, isBookNavCacheCurrent, updateToc } from '@/services/nav';
import {
  formatTitle,
  getLocalBookFilename,
  getMetadataHash,
  getPrimaryLanguage,
  parseSeriesPosition,
} from '@/utils/book';
import { BOOK_SETTINGS, pickBookSettings } from '@/utils/bookSettings';
import { getBaseFilename } from '@/utils/path';
import { isSameViewSettingValue } from '@/utils/serializer';
import { DEFAULT_FIXED_LAYOUT_VIEW_SETTINGS, SUPPORTED_LANGNAMES } from '@/services/constants';
import { useSettingsStore } from './settingsStore';
import { BookData, useBookDataStore } from './bookDataStore';
import { useLibraryStore } from './libraryStore';
import { clearBookProgress, getBookProgress, setBookProgress } from './readerProgressStore';
import { uniqueId } from '@/utils/misc';
import { isStillOnPage } from '@/utils/positionTime';
import { getWidePages, type WidePagesOptions } from '@/utils/spread';

export interface ViewState {
  /* Unique key for each book view */
  key: string;
  view: FoliateView | null;
  viewerKey: string;
  isPrimary: boolean;
  loading: boolean;
  inited: boolean;
  error: string | null;
  /* `progress` moved to readerProgressStore — see that file's header for
     rationale. Use `useBookProgress(key)` for reactive subscription or
     `getBookProgress(key)` for one-shot reads. */
  ribbonVisible: boolean;
  ttsEnabled: boolean;
  /* True while an Auto Scroll session (#4998) is engaged for this view;
     session-only, never persisted. Drives the View menu checkmark. */
  autoScrollEnabled: boolean;
  /* True while drawing mode is on for this view; session-only. */
  drawingEnabled: boolean;
  gridInsets: Insets | null;
  /* True while the reader is showing a position requested by an external
     deep link (e.g. ?cfi=...) that the user hasn't yet confirmed by reading.
     Progress writers (auto-save, cloud sync, kosync) skip while this is true
     so the user's actual last-read position isn't overwritten by a preview.
     Cleared on the first user-initiated relocate (page turn / scroll). */
  previewMode: boolean;
  /* View settings for the view:
    generally view settings have a hierarchy of global settings < book settings < view settings
    view settings for primary view are saved to book config which is persisted to config file
    omitting settings that are not changed from global settings */
  viewSettings: ViewSettings | null;
  /* The settings for all books as this view took them over: when it opened, or when it was given
     one of its own or another for all books. */
  defaults?: Partial<ViewSettings>;
}

// The fit and direction the book's series was last read in, for a volume that
// opens for the first time.
const getSeriesFit = async (book: Book, appService: AppService, settings: SystemSettings) => {
  const series = book.metadata?.series?.trim();
  if (!series) return undefined;
  const volumes = useLibraryStore
    .getState()
    .library.filter(
      (other) =>
        other.hash !== book.hash &&
        other.format === book.format &&
        !other.deletedAt &&
        other.progress &&
        other.metadata?.series?.trim() === series,
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);
  for (const volume of volumes) {
    // Read on another device only, it has no settings here.
    // One that can't be read doesn't keep this book from opening.
    const config = await appService.loadBookConfig(volume, settings).catch(() => null);
    if (!config?.location || !config.viewSettings) continue;
    const { viewSettings } = config;
    return { zoomMode: viewSettings.zoomMode, writingMode: viewSettings.writingMode };
  }
  return undefined;
};

interface ReaderStore {
  viewStates: { [key: string]: ViewState };
  bookKeys: string[];
  hoveredBookKey: string | null;
  /* The action tab selected in the mobile bottom bar (font/color/progress);
     lives here rather than in FooterBar state so the TTS mini player can
     stack above the expanded panel. Persists across bar hide/show. */
  bottomBarTab: string;
  /* How far the Paragraph Mode bar (with its display settings) reaches up
     from the window's bottom edge while it shows, so the TTS mini player can
     stack above it. Null while the bar is hidden. */
  paragraphBar: { bookKey: string; height: number } | null;
  setBookKeys: (keys: string[]) => void;
  setHoveredBookKey: (key: string | null) => void;
  setBottomBarTab: (tab: string) => void;
  setParagraphBar: (bar: { bookKey: string; height: number } | null) => void;
  setBookmarkRibbonVisibility: (key: string, visible: boolean) => void;
  setTTSEnabled: (key: string, enabled: boolean) => void;
  setDrawingEnabled: (key: string, enabled: boolean) => void;
  setAutoScrollEnabled: (key: string, enabled: boolean) => void;
  setIsLoading: (key: string, loading: boolean) => void;
  setProgress: (
    key: string,
    location: string,
    tocItem: TOCItem,
    pageItem: BookProgress['pageItem'],
    section: PageInfo,
    pageinfo: PageInfo,
    timeinfo: TimeInfo,
    range: Range,
    fraction: number,
  ) => void;
  getProgress: (key: string) => BookProgress | null;
  setView: (key: string, view: FoliateView | null) => void;
  getView: (key: string | null) => FoliateView | null;
  getViews: () => FoliateView[];
  getViewsById: (id: string) => FoliateView[];
  setViewSettings: (key: string, viewSettings: ViewSettings) => void;
  /** After the settings for all books changed in another window or on another device: an open book
   * keeps what it shows until it is opened again, but not as its own. */
  leaveOldDefaults: () => void;
  setTTSLocation: (key: string, ttsLocation: string) => void;
  getViewSettings: (key: string) => ViewSettings | null;

  initViewState: (
    envConfig: EnvConfigType,
    id: string,
    key: string,
    isPrimary?: boolean,
    reload?: boolean,
  ) => Promise<void>;
  clearViewState: (key: string) => void;
  getViewState: (key: string) => ViewState | null;
  areBooksOpen: (ids: string[]) => boolean;
  getGridInsets: (key: string) => Insets | null;
  setGridInsets: (key: string, insets: Insets | null) => void;
  setViewInited: (key: string, inited: boolean) => void;
  setPreviewMode: (key: string, previewMode: boolean) => void;
  recreateViewer: (envConfig: EnvConfigType, key: string) => void;
}

/** What a view gives its book's config: a primary view all its settings, another only what is about
 * the book. A default that has changed elsewhere since is left out: the view still shows the old
 * one, which would be saved as the book's own and keep the new one from it. */
function getBookViewSettings(
  { isPrimary, defaults }: ViewState,
  viewSettings: ViewSettings,
  { book, config }: BookData,
): Partial<ViewSettings> {
  const saved = config?.viewSettings;
  const shown: Partial<ViewSettings> = { ...viewSettings };
  const { globalViewSettings: current } = useSettingsStore.getState().settings;
  for (const name of defaults ? (Object.keys(current) as (keyof ViewSettings)[]) : []) {
    if (isSameViewSettingValue(current[name], defaults![name])) continue;
    // Fixed-layout books have a default of their own here.
    if (book && FIXED_LAYOUT_FORMATS.has(book.format) && name in DEFAULT_FIXED_LAYOUT_VIEW_SETTINGS)
      continue;
    if (isSameViewSettingValue(shown[name], defaults![name])) delete shown[name];
  }
  // The sidebar tab is written to the book config only, so keep
  // it rather than the live copy's stale value (#6836).
  if (isPrimary) return { ...shown, sideBarTab: saved?.sideBarTab ?? viewSettings.sideBarTab };
  return { ...saved, ...pickBookSettings(shown) };
}

/** Writes a view's settings to its book's config. False when the book isn't loaded. */
function saveBookViewSettings(key: string, viewState: ViewState, viewSettings: ViewSettings) {
  const id = key.split('-')[0]!;
  const bookData = useBookDataStore.getState().booksData[id];
  if (!bookData) return false;
  const saved = bookData.config?.viewSettings;
  const next = getBookViewSettings(viewState, viewSettings, bookData);
  if (viewState.isPrimary || BOOK_SETTINGS.some((name) => saved?.[name] !== next[name])) {
    useBookDataStore.setState((state) => ({
      booksData: {
        ...state.booksData,
        [id]: {
          ...bookData,
          config: {
            ...bookData.config,
            updatedAt: Date.now(),
            viewSettings: next,
          },
        },
      },
    }));
  }
  return true;
}

/** Makes the page a view is at, and its settings, those of its book, once the pane
 * that saved for it is closed, at `closedAt`. */
function saveAsBook(key: string, viewState: ViewState, closedAt?: string) {
  const { viewSettings, previewMode } = viewState;
  if (viewSettings) saveBookViewSettings(key, viewState, viewSettings);
  const at = getBookProgress(key);
  // A previewed page isn't where the book was read.
  if (!at || previewMode) return;
  const { setConfig, booksData } = useBookDataStore.getState();
  const bookData = booksData[key.split('-')[0]!];
  // A synced position in a feed that the closed pane hadn't gone to yet stays.
  if (bookData?.book && isFeedBook(bookData.book) && bookData.config?.location !== closedAt) return;
  const { total } = bookData?.isFixedLayout ? at.section : at.pageinfo;
  setConfig(key, { location: at.location, progress: [at.page, total] });
}

/** `state` with `patch` applied to `key`'s view state: unchanged (so no subscriber is notified)
 * when every field already holds its value. Insets compare by value. */
function withViewState(
  state: ReaderStore,
  key: string,
  patch: Partial<ViewState>,
): ReaderStore | Partial<ReaderStore> {
  const current = state.viewStates[key];
  const same = (a: unknown, b: unknown) =>
    a === b ||
    (!!a &&
      !!b &&
      typeof a === 'object' &&
      typeof b === 'object' &&
      Object.keys(a).length === Object.keys(b).length &&
      Object.entries(a).every(([k, v]) => (b as Record<string, unknown>)[k] === v));
  if (current && Object.entries(patch).every(([k, v]) => same(current[k as keyof ViewState], v)))
    return state;
  return { viewStates: { ...state.viewStates, [key]: { ...current!, ...patch } } };
}

export const useReaderStore = create<ReaderStore>((set, get) => ({
  viewStates: {},
  bookKeys: [],
  hoveredBookKey: null,
  bottomBarTab: '',
  paragraphBar: null,
  setBookKeys: (keys: string[]) => set({ bookKeys: keys }),
  setHoveredBookKey: (key: string | null) => set({ hoveredBookKey: key }),
  setBottomBarTab: (tab: string) => set({ bottomBarTab: tab }),
  setParagraphBar: (bar) => set({ paragraphBar: bar }),
  getView: (key: string | null) => (key && get().viewStates[key]?.view) || null,
  setView: (key: string, view) =>
    set((state) => ({
      viewStates: {
        ...state.viewStates,
        [key]: { ...state.viewStates[key]!, view },
      },
    })),
  getViews: () => Object.values(get().viewStates).map((state) => state.view!),
  getViewsById: (id: string) => {
    const { viewStates } = get();
    return Object.values(viewStates)
      .filter((state) => state.key && state.key.startsWith(id))
      .map((state) => state.view!);
  },

  clearViewState: (key: string) => {
    // Drop the per-book progress entry alongside the view state so the
    // standalone progress store doesn't leak across opens/closes.
    const closedAt = getBookProgress(key)?.location;
    clearBookProgress(key);
    const id = key.split('-')[0]!;
    const { [key]: closed, ...viewStates } = get().viewStates;
    // The first pane of a book saves for it, so another one left open takes over.
    const next = closed?.isPrimary && Object.keys(viewStates).find((k) => k.split('-')[0] === id);
    if (next) viewStates[next] = { ...viewStates[next]!, isPrimary: true };
    set({ viewStates });
    if (next) saveAsBook(next, viewStates[next]!, closedAt);
    // A streamed ABS ebook reads through a RemoteFile that authenticates with
    // a short-lived access token, so its cached BookDoc must not outlive the
    // last open view: the next open resolves the stream afresh against the
    // store's current token. Local books keep their cache for instant reopens.
    if (Object.keys(viewStates).some((k) => k.split('-')[0] === id)) return;
    const book = useLibraryStore.getState().getBookByHash(id);
    if (book && isAbsEbook(book)) useBookDataStore.getState().clearBookData(id);
  },
  getViewState: (key: string) => get().viewStates[key] || null,
  // Closed books keep their keys but drop their view states; failed ones load again.
  areBooksOpen: (ids: string[]) => {
    const { bookKeys, viewStates } = get();
    return (
      bookKeys.length > 0 &&
      bookKeys.every((key) => viewStates[key] && !viewStates[key].error) &&
      bookKeys.map((key) => key.split('-')[0]).join() === ids.join()
    );
  },
  initViewState: async (
    envConfig: EnvConfigType,
    id: string,
    key: string,
    isPrimary = true,
    reload = false,
  ) => {
    const booksData = useBookDataStore.getState().booksData;
    const bookData = booksData[id];
    // Only the first pane of a book has its look saved with the book.
    const { viewSettings: ownLook, defaults } = (!isPrimary && get().viewStates[key]) || {};
    set((state) => ({
      viewStates: {
        ...state.viewStates,
        [key]: {
          key: '',
          view: null,
          viewerKey: '',
          isPrimary: false,
          loading: true,
          inited: false,
          error: null,
          ribbonVisible: false,
          ttsEnabled: false,
          autoScrollEnabled: false,
          drawingEnabled: false,
          gridInsets: null,
          previewMode: false,
          viewSettings: null,
        },
      },
    }));
    try {
      const appService = await envConfig.getAppService();
      const { settings } = useSettingsStore.getState();
      const { getBookByHash, library } = useLibraryStore.getState();
      const book = getBookByHash(id);
      if (!book) {
        console.error(
          `Book ${id} not found in library (size=${library.length}); likely the in-memory entry was dropped by a library reload.`,
        );
        throw new Error('Book not found');
      }
      const isPseStream = !!book.url && isPseStreamFileName(book.url);
      const isFeed = !!book.url && isFeedBookUrl(book.url);
      let bookDoc = bookData?.bookDoc;
      let docFormat = bookData?.docFormat;
      let fileStamp = bookData?.fileStamp;
      let file: File | null = bookData?.file ?? null;
      // Per-book config and the third-party annotation module are pure IO
      // with no dependency on the document load. Kick them off here so their
      // round trips overlap with the content fetch / document parsing below
      // instead of serializing behind them. Every `await configPromise`
      // resolves to the same object.
      const configPromise = appService.loadBookConfig(book, settings);
      // Avoid an unhandled rejection if the open path fails before the
      // config awaits below are ever reached; the rejection still propagates
      // at those await sites.
      configPromise.catch(() => undefined);
      const annotationImportPromise = import('@/services/annotation');
      // Avoid an unhandled rejection if the open path throws before the
      // annotation section below ever awaits this import.
      annotationImportPromise.catch(() => undefined);
      // A comic's wide pages are cached in its config: those an open measured,
      // and those found as streamed pages load.
      const makeWidePages = (config: BookConfig): WidePagesOptions => ({
        known: config.widePages,
        onFound: (ids) => useBookDataStore.getState().setConfig(id, { widePages: ids }),
      });
      // A closed feed has gathered articles since; views of an open one share it.
      const isFeedReopened =
        isFeed && !Object.keys(get().viewStates).some((k) => k !== key && k.split('-')[0] === id);
      if (!bookDoc || (!isPseStream && !isFeed && !file) || isFeedReopened || reload) {
        console.log('Loading book', key);
        if (isPseStream) {
          const data = parsePseStreamFileName(book.url!);
          const doc = await openPseStreamBook(data, makeWidePages(await configPromise));
          bookDoc = doc.book;
          file = null;
        } else if (isFeed) {
          const { feedUrl } = parseFeedBookUrl(book.url!);
          bookDoc = await openFeedBookDoc(appService, book.hash, feedUrl, book.title, {
            reload,
            location: (await configPromise).location,
            quoteOf: (cfi) =>
              useBookDataStore
                .getState()
                .getConfig(id)
                ?.booknotes?.find((note) => note.cfi === cfi)?.text,
          });
          file = null;
        } else {
          // An EPUB keeps what its first open parsed from its package and
          // navigation, restored on later opens instead of parsed again (not an
          // Audiobookshelf ebook, format ABS: the server can replace its file).
          const opening: Promise<BookContent> = appService.loadBookContent(book);
          const loadSnapshot = async () => {
            if (book.format !== 'EPUB') return undefined;
            const opened = appService.appPlatform === 'web' ? (await opening).file : undefined;
            fileStamp = await appService.getBookFileStamp(book, opened);
            return fileStamp ? appService.loadBookCache(book, 'epub.json', fileStamp) : null;
          };
          // resolveNativeBookFilePath only reads `book` (it feeds the Rust
          // EPUB prefetch), so it can race the content load instead of
          // queueing behind it.
          const [content, nativeFilePath, epubSnapshot] = await Promise.all([
            opening,
            appService.resolveNativeBookFilePath(book).catch((err: unknown) => {
              console.warn('resolveNativeBookFilePath failed', err);
              return null;
            }),
            loadSnapshot(),
          ]);
          file = content.file;
          const config = await configPromise;
          const doc = await new DocumentLoader(file, {
            nativeFilePath: nativeFilePath ?? undefined,
            widePages: makeWidePages(config),
            epubSnapshot,
          }).open();
          if (fileStamp && doc.epubSnapshot) {
            appService
              .saveBookCache(book, 'epub.json', doc.epubSnapshot, fileStamp)
              .catch((e: unknown) => console.warn('Failed to keep the parsed EPUB', e));
          }
          bookDoc = doc.book;
          docFormat = doc.format;
          if (doc.format === 'CBZ') config.widePages = getWidePages(bookDoc.sections);
        }
      }
      // KOReader keys a book by its file's partial MD5, but an Audiobookshelf
      // ebook's hash comes from its abs:// path: keep the file's own id with
      // the book for KOReader Sync (#7088). Hashed on every open, since the
      // server can replace an item's file, and waited for only briefly: a
      // stalled range read must not keep the book from opening.
      if (file && isAbsEbook(book)) {
        const hashing = partialMD5(file).then(
          (hash) => {
            book.metadata!.absFileHash = hash;
          },
          (err) => console.warn('Failed to hash the Audiobookshelf ebook', err),
        );
        await Promise.race([hashing, new Promise((resolve) => setTimeout(resolve, 5000))]);
      }
      const config = await configPromise;
      // Import annotations from third-party readers on first open. The
      // module import was already kicked off above; providers still run
      // here so the merged config lands before the first render.
      if (bookDoc.metadata.identifier) {
        const { getAnnotationProviders } = await annotationImportPromise;
        for (const provider of getAnnotationProviders()) {
          if (provider.isAvailable(appService)) {
            const merged = await provider.importAnnotations(
              appService,
              bookDoc.metadata.identifier,
              config,
            );
            if (merged !== config) {
              Object.assign(config, merged);
              await appService.saveBookConfig(book, config, settings);
            }
          }
        }
      }
      // Filter out invalid booknotes
      config.booknotes = config.booknotes?.filter((booknote) => booknote.cfi) ?? [];
      // Load cached book navigation (TOC + section fragments) or compute and persist.
      // Feed manifests grow between opens, so feed books always recompute instead.
      if (book.format === 'EPUB' && bookDoc.rendition?.layout !== 'pre-paginated') {
        const cachedNav = isFeed ? null : await appService.loadBookNav(book);
        if (isBookNavCacheCurrent(cachedNav) && process.env.NODE_ENV === 'production') {
          hydrateBookNav(bookDoc, cachedNav);
        } else {
          const freshNav = await computeBookNav(bookDoc);
          hydrateBookNav(bookDoc, freshNav);
          if (!isFeed) {
            try {
              await appService.saveBookNav(book, freshNav);
            } catch (e) {
              console.warn('Failed to persist book nav cache:', e);
            }
          }
        }
      }
      await updateToc(
        bookDoc,
        config.viewSettings?.sortedTOC ?? false,
        config.viewSettings?.convertChineseVariant ?? 'none',
      );
      if (file && (!bookDoc.metadata.title || bookDoc.metadata.title === file.name)) {
        bookDoc.metadata.title = getBaseFilename(file.name);
      }
      // The managed file is named after sourceTitle: keep one that still finds it.
      const fileTitle = formatTitle(bookDoc.metadata.title);
      if (
        !book.sourceTitle ||
        (book.sourceTitle !== fileTitle &&
          !(await appService.exists(getLocalBookFilename(book), 'Books')))
      ) {
        book.sourceTitle = fileTitle;
      }
      // Correct language codes mistakenly set with language names
      if (typeof bookDoc.metadata?.language === 'string') {
        if (bookDoc.metadata.language in SUPPORTED_LANGNAMES) {
          bookDoc.metadata.language = SUPPORTED_LANGNAMES[bookDoc.metadata.language]!;
        }
      }
      // Set the book's language for formerly imported books, newly imported books have this field set
      const primaryLanguage = getPrimaryLanguage(bookDoc.metadata.language);
      book.primaryLanguage = book.primaryLanguage ?? primaryLanguage;
      book.metadata = book.metadata ?? bookDoc.metadata;

      // Update series info from metadata if available and not already set on the book
      if (bookDoc.metadata.belongsTo?.series) {
        const belongsTo = bookDoc.metadata.belongsTo.series;
        const series = Array.isArray(belongsTo) ? belongsTo[0] : belongsTo;
        const seriesName = series && formatTitle(series.name);
        // The file's index and total don't apply once the book is in another series
        if (series && (book.metadata.series ?? seriesName) === seriesName) {
          book.metadata.series = seriesName;
          book.metadata.seriesIndex =
            book.metadata.seriesIndex ?? parseSeriesPosition(series.position);
          book.metadata.seriesTotal =
            book.metadata.seriesTotal ?? (series.total ? parseInt(series.total, 10) : undefined);
        }
      }
      // TODO: uncomment this when we can ensure metaHash is correctly generated for all books
      // book.metaHash = book.metaHash ?? getMetadataHash(bookDoc.metadata);
      // PDF metaHash is salted with the original import filename (issue #5411),
      // which is lost after import — keep the value stamped at import time.
      if (book.format !== 'PDF' || !book.metaHash) {
        book.metaHash = getMetadataHash(bookDoc.metadata);
      }

      const isFixedLayout =
        bookDoc.rendition?.layout === 'pre-paginated' || FIXED_LAYOUT_FORMATS.has(book.format);
      if (isFixedLayout && !config.location) {
        Object.assign(config.viewSettings!, await getSeriesFit(book, appService, settings));
      }
      // Another pane of the book may have changed these while this one was loading: the config in
      // memory has them. Before any pane is there it is the one the book was last closed with.
      const inUse = Object.entries(get().viewStates).some(
        ([k, state]) => k !== key && k.split('-')[0] === id && (reload || state.viewSettings),
      );
      const current = inUse && useBookDataStore.getState().booksData[id]?.config?.viewSettings;
      const shared = current ? pickBookSettings(current) : null;
      Object.assign(config.viewSettings!, shared);
      // Closed while it was loading: with its state back it would count as open.
      if (!get().viewStates[key]) {
        // A document the book had before may be open in another pane.
        if (bookDoc !== bookData?.bookDoc) await bookDoc.destroy?.();
        return;
      }
      const newBookData: BookData = {
        id,
        book,
        file,
        config,
        bookDoc,
        docFormat,
        fileStamp,
        isFixedLayout,
      };
      useBookDataStore.setState((state) => ({
        booksData: {
          ...state.booksData,
          [id]: newBookData,
        },
      }));
      const configViewSettings = config.viewSettings!;
      const globalViewSettings = settings.globalViewSettings;
      set((state) => ({
        viewStates: {
          ...state.viewStates,
          [key]: {
            ...state.viewStates[key],
            key,
            view: null,
            viewerKey: `${key}-${uniqueId()}`,
            // The first pane may have been closed while this one was loading.
            isPrimary: isPrimary || !!state.viewStates[key]?.isPrimary,
            loading: false,
            inited: false,
            error: null,
            ribbonVisible: false,
            ttsEnabled: false,
            autoScrollEnabled: false,
            drawingEnabled: false,
            gridInsets: null,
            previewMode: false,
            viewSettings: { ...globalViewSettings, ...configViewSettings, ...ownLook, ...shared },
            defaults: { ...globalViewSettings, ...defaults },
          },
        },
      }));
      // They can have changed while the book was loading.
      if (useSettingsStore.getState().settings.globalViewSettings !== globalViewSettings) {
        get().leaveOldDefaults();
      }
    } catch (error) {
      console.error(error);
      if (!get().viewStates[key]) return;
      set((state) => ({
        viewStates: {
          ...state.viewStates,
          [key]: {
            ...state.viewStates[key],
            key: '',
            view: null,
            viewerKey: '',
            isPrimary: false,
            loading: false,
            inited: false,
            error: 'Failed to load book.',
            ribbonVisible: false,
            ttsEnabled: false,
            autoScrollEnabled: false,
            drawingEnabled: false,
            gridInsets: null,
            previewMode: false,
            viewSettings: null,
          },
        },
      }));
      throw error;
    }
  },
  getViewSettings: (key: string) => get().viewStates[key]?.viewSettings || null,
  setViewSettings: (key: string, viewSettings: ViewSettings) => {
    if (!key) return;
    const viewState = get().viewStates[key];
    if (!viewState || !saveBookViewSettings(key, viewState, viewSettings)) return;
    const viewStates = { ...get().viewStates };
    viewStates[key] = { ...viewStates[key]!, viewSettings };
    // The book's other panes share what is about the book.
    const id = key.split('-')[0];
    const others = Object.keys(viewStates).filter((other) => {
      const settings = other.split('-')[0] === id && viewStates[other]!.viewSettings;
      return settings && BOOK_SETTINGS.some((name) => settings[name] !== viewSettings[name]);
    });
    for (const other of others) {
      const settings = Object.assign(
        viewStates[other]!.viewSettings!,
        pickBookSettings(viewSettings),
      );
      const { defaults } = viewStates[other]!;
      if (defaults) Object.assign(defaults, pickBookSettings(viewState.defaults ?? {}));
      viewStates[other] = { ...viewStates[other]!, viewSettings: settings };
    }
    set({ viewStates });
  },
  leaveOldDefaults: () => {
    const booksData = { ...useBookDataStore.getState().booksData };
    for (const [key, viewState] of Object.entries(get().viewStates)) {
      const id = key.split('-')[0]!;
      const bookData = booksData[id];
      const { viewSettings: shown } = viewState;
      if (!shown || !bookData?.config) continue;
      const viewSettings = getBookViewSettings(viewState, shown, bookData);
      booksData[id] = { ...bookData, config: { ...bookData.config, viewSettings } };
    }
    useBookDataStore.setState({ booksData });
  },
  // Read Aloud's position moves on with every sentence, and nothing on screen
  // shows it. It goes into the view settings the reader holds and the book's
  // config only: a new view state would re-render the whole reader as each
  // sentence starts, holding up the frames the view glides in.
  setTTSLocation: (key: string, ttsLocation: string) => {
    const viewState = get().viewStates[key];
    if (!viewState?.viewSettings) return;
    viewState.viewSettings.ttsLocation = ttsLocation;
    saveBookViewSettings(key, viewState, viewState.viewSettings);
  },
  // Delegates to the standalone readerProgressStore so that progress reads
  // do not subscribe the caller to readerStore. Most call sites need a
  // one-shot read (event handlers, useEffect bodies). Components that
  // genuinely depend on progress for rendering should subscribe via the
  // `useBookProgress(key)` hook exported from readerProgressStore instead.
  getProgress: (key: string) => getBookProgress(key),
  setProgress: (
    key: string,
    location: string,
    tocItem: TOCItem,
    pageItem: BookProgress['pageItem'],
    section: PageInfo,
    pageinfo: PageInfo,
    timeinfo: TimeInfo,
    range: Range,
    fraction: number,
  ) => {
    const id = key.split('-')[0]!;
    const bookData = useBookDataStore.getState().booksData[id];
    const viewState = get().viewStates[key];
    if (!viewState || !bookData) return;

    const pageInfo = bookData.isFixedLayout ? section : pageinfo;
    const progress: [number, number] = [pageInfo.current + 1, pageInfo.total];

    // Lightweight library update — O(1) lookup, no array copy, no refreshGroups
    const { getBookByHash, updateBookProgress } = useLibraryStore.getState();
    const existingBook = getBookByHash(id);
    if (existingBook) {
      let newReadingStatus = existingBook.readingStatus;
      if (existingBook.readingStatus === 'unread') {
        newReadingStatus = undefined;
      }
      // foliate repeats a page turn's relocate once its scroll settles: an unchanged entry
      // stays, so library subscribers don't re-render
      const unchanged =
        existingBook.progress?.[0] === progress[0] &&
        existingBook.progress?.[1] === progress[1] &&
        existingBook.readingStatus === newReadingStatus;
      if (!unchanged) updateBookProgress(id, progress, newReadingStatus);
    }

    // Only the primary view persists progress into the shared bookData
    // config — secondary views in a parallel layout shouldn't overwrite
    // it. Skip the bookDataStore write entirely when not primary to spare
    // its subscribers a re-render.
    if (viewState.isPrimary) {
      const shown = getBookProgress(key)?.location;
      useBookDataStore.setState((state) => {
        const existing = state.booksData[id];
        if (!existing) return state;
        const { config } = existing;
        if (
          config?.location === location &&
          config.progress?.[0] === progress[0] &&
          config.progress?.[1] === progress[1]
        )
          return state;
        // A synced position the view couldn't go to, in a feed article that isn't
        // here, stays for the other devices until a page is turned.
        const { book, bookDoc } = existing;
        if (
          config?.location &&
          book &&
          isFeedBook(book) &&
          bookDoc &&
          (shown
            ? isStillOnPage(shown, location) && !isStillOnPage(config.location, location)
            : lacksArticle(bookDoc, config.location))
        )
          return state;
        return {
          booksData: {
            ...state.booksData,
            [id]: {
              ...existing,
              config: {
                ...existing.config,
                progress,
                location,
              } as BookConfig,
            },
          },
        };
      });
    }

    // Write progress to the standalone store. This is the only setState on
    // the hot swipe path that the previous implementation routed through
    // the (much bigger) readerStore — the split here is the whole point of
    // the refactor: components subscribing to `useReaderStore()` without a
    // selector will no longer re-render per page turn.
    setBookProgress(key, {
      location,
      sectionHref: tocItem?.href,
      sectionLabel: tocItem?.label,
      pageItem,
      section,
      pageinfo,
      timeinfo,
      fraction,
      index: section.current,
      range,
      page: pageInfo.current + 1,
    } as BookProgress);
  },
  setBookmarkRibbonVisibility: (key: string, visible: boolean) =>
    set((state) => withViewState(state, key, { ribbonVisible: visible })),

  setTTSEnabled: (key: string, enabled: boolean) =>
    set((state) => withViewState(state, key, { ttsEnabled: enabled })),

  setDrawingEnabled: (key: string, enabled: boolean) =>
    set((state) => withViewState(state, key, { drawingEnabled: enabled })),

  setAutoScrollEnabled: (key: string, enabled: boolean) =>
    set((state) => withViewState(state, key, { autoScrollEnabled: enabled })),

  // Translation resets loading from timers and cleanups that can run after the
  // book closed; recreating its view state then blocks the next open.
  setIsLoading: (key: string, loading: boolean) =>
    set((state) => (state.viewStates[key] ? withViewState(state, key, { loading }) : state)),

  getGridInsets: (key: string) =>
    get().viewStates[key]?.gridInsets || { top: 0, right: 0, bottom: 0, left: 0 },
  setGridInsets: (key: string, insets: Insets | null) =>
    set((state) => withViewState(state, key, { gridInsets: insets })),

  setViewInited: (key: string, inited: boolean) =>
    set((state) => withViewState(state, key, { inited: inited })),

  setPreviewMode: (key: string, previewMode: boolean) =>
    set((state) => withViewState(state, key, { previewMode: previewMode })),

  recreateViewer: (envConfig: EnvConfigType, key: string) => {
    const viewState = get().viewStates[key];
    if (!key || viewState?.key !== key) return;
    const id = key.split('-')[0]!;
    // `initViewState` already mints a fresh `viewerKey` when the reload lands,
    // which is what remounts <FoliateViewer>. Minting a second one here
    // remounted it twice: the abandoned first mount kept running its async
    // `openBook()` and registered another `data` transform listener on the
    // *same* reloaded bookDoc, so every resource was piped through the
    // transform chain twice. A twice-transformed stylesheet lost all its
    // font-family declarations, and the book fell back to the app font
    // (readest#5277).
    void get().initViewState(envConfig, id, key, viewState.isPrimary, true);
  },
}));
