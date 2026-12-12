import clsx from 'clsx';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FaSearch, FaChevronDown } from 'react-icons/fa';
import { IoMdCloseCircle } from 'react-icons/io';
import { MdDeleteOutline } from 'react-icons/md';

import { getDirFromUILanguage } from '@/utils/rtl';
import { useEnv } from '@/context/EnvContext';
import { useSettingsStore } from '@/store/settingsStore';
import { useBookDataStore, useBookConfig, useBookData } from '@/store/bookDataStore';
import { getBookProgress } from '@/store/readerProgressStore';
import { useReaderStore } from '@/store/readerStore';
import { useSidebarStore } from '@/store/sidebarStore';
import { useTranslation } from '@/hooks/useTranslation';
import { eventDispatcher } from '@/utils/event';
import { matchesShortcut } from '@/utils/shortcutKeys';
import {
  createLibrarySearchSession,
  resolveSearchResultCfis,
  searchLibraryBooks,
  type LibrarySearchSession,
} from '@/services/librarySearchService';
import { BookSearchConfig, BookSearchMatch, BookSearchResult } from '@/types/book';
import type { FoliateView } from '@/types/view';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { debounce } from '@/utils/debounce';
import { isCJKStr } from '@/utils/lang';
import Dropdown from '@/components/Dropdown';
import SearchOptions from './SearchOptions';

const MINIMUM_SEARCH_TERM_LENGTH_DEFAULT = 2;
const MINIMUM_SEARCH_TERM_LENGTH_CJK = 1;
const SEARCH_HISTORY_KEY = 'search-history';
// Pre-search.db per-(term,config) JSON caches lived here; wiped once at
// startup now that reader search runs on the shared per-book search.db.
const LEGACY_SEARCH_CACHE_DIR = 'search';
let legacySearchCacheCleared = false;
const MAX_SEARCH_HISTORY = 10;
// Each publish re-renders the reader and the results list, and those redo
// work over every result so far. Publishing per chapter made a search in a
// long book cost chapters × results (#7584), so a running search publishes
// its progress and results at most this often.
const PUBLISH_INTERVAL_MS = 250;

// Closing the sidebar unmounts SearchBar, but only closing the reader releases
// the view. A view shows the book it opened for its whole life, so key the
// saved results to the view.
const completedSearches = new WeakMap<
  FoliateView,
  { queryKey: string; results: BookSearchResult[] }
>();

interface SearchBarProps {
  isVisible: boolean;
  bookKey: string;
  onHideSearchBar: () => void;
}

const SearchBar: React.FC<SearchBarProps> = ({ isVisible, bookKey, onHideSearchBar }) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { settings } = useSettingsStore();
  const getConfig = useBookDataStore((s) => s.getConfig);
  const setConfig = useBookDataStore((s) => s.setConfig);
  const saveConfig = useBookDataStore((s) => s.saveConfig);
  const { getView, getViewSettings } = useReaderStore();
  const { setSearchTerm, setSearchResults, setSearchProgress, setSearchError } = useSidebarStore();
  const { getSearchNavState, getSearchStatus, setSearchStatus } = useSidebarStore();
  const viewSettings = getViewSettings(bookKey);
  const searchNavState = getSearchNavState(bookKey);

  const { searchTerm, searchError } = searchNavState;
  const queuedSearchTerm = useRef('');
  const inputRef = useRef<HTMLInputElement>(null);
  const inputFocusedRef = useRef(false);

  const bookHash = useMemo(() => bookKey.split('-')[0]!, [bookKey]);
  const historyStorageKey = useMemo(() => `${SEARCH_HISTORY_KEY}-${bookHash}`, [bookHash]);

  const [searchHistory, setSearchHistory] = useState<string[]>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem(historyStorageKey);
      return saved ? JSON.parse(saved) : [];
    }
    return [];
  });

  useEffect(() => {
    const saved = localStorage.getItem(historyStorageKey);
    setSearchHistory(saved ? JSON.parse(saved) : []);
  }, [historyStorageKey]);

  const addToHistory = useCallback(
    (term: string) => {
      const filtered = searchHistory.filter((t) => t !== term);
      const updated = [term, ...filtered].slice(0, MAX_SEARCH_HISTORY);
      localStorage.setItem(historyStorageKey, JSON.stringify(updated));
      setSearchHistory(updated);
    },
    [historyStorageKey, searchHistory],
  );

  const handleHistoryClick = (term: string) => {
    setSearchTerm(bookKey, term);
    handleSearchTermChange(term);
  };

  const handleClearInput = () => {
    setSearchTerm(bookKey, '');
    resetSearch();
    inputRef.current?.focus();
  };

  const handleClearHistory = async () => {
    setSearchHistory([]);
    localStorage.removeItem(historyStorageKey);
  };

  const view = getView(bookKey);
  // Reader search runs against the same per-book search.db the library page
  // uses; the session caches the opened book and index handle across queries.
  const searchSessionRef = useRef<LibrarySearchSession | null>(null);
  const searchControllerRef = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!legacySearchCacheCleared && appService) {
      legacySearchCacheCleared = true;
      void appService.deleteDir(LEGACY_SEARCH_CACHE_DIR, 'Cache', true).catch(() => {});
    }
  }, [appService]);
  useEffect(
    () => () => {
      searchControllerRef.current?.abort();
      void searchSessionRef.current?.close();
      searchSessionRef.current = null;
    },
    [],
  );
  const config = useBookConfig(bookKey)!;
  const bookData = useBookData(bookKey)!;
  const searchMode = (config.searchConfig as BookSearchConfig).mode;

  const iconSize12 = useResponsiveSize(12);
  const iconSize16 = useResponsiveSize(16);

  useEffect(() => {
    handleSearchTermChange(searchTerm);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey, searchTerm]);

  useEffect(() => {
    if (isVisible && inputRef.current) {
      inputRef.current.onblur = () => {
        inputFocusedRef.current = false;
      };
      inputRef.current.onfocus = () => {
        inputFocusedRef.current = true;
      };
      if (!appService?.isMobile) {
        inputRef.current.focus();
        // Select any existing term so typing replaces it right away.
        inputRef.current.select();
      }
    }
    if (isVisible && searchTerm) {
      handleSearchTermChange(searchTerm);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appService, isVisible]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (inputRef.current && inputFocusedRef.current) {
          inputRef.current.blur();
        } else {
          onHideSearchBar();
        }
      } else if (isVisible && matchesShortcut(e, ['ctrl+f', 'cmd+f'])) {
        // Exactly Ctrl/Cmd+F again while the search bar is up: select the current term
        // so typing replaces it without clearing first. Only this Find chord: a
        // rebound Search in Book key may be a character typed into the field,
        // and the shortcut layer handles it everywhere else. The bar stays
        // mounted while hidden, so guard on visibility to leave Find alone.
        if (!appService?.isMobile) {
          e.preventDefault();
          inputRef.current?.focus();
          inputRef.current?.select();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onHideSearchBar, appService, isVisible]);

  // Ctrl+F issued while focus is elsewhere (book iframe, sidebar buttons)
  // reaches the shortcut layer, which re-opens the search bar via a
  // 'search-term' event with a null term. Select the current term so typing
  // replaces it without clearing first.
  useEffect(() => {
    const onSelectRequest = (event: CustomEvent) => {
      const { term } = (event.detail ?? {}) as { term?: string | null };
      if (term === null && !appService?.isMobile) {
        const input = inputRef.current;
        // When the input already holds focus the keydown handler above has
        // selected the term already; re-selecting here (SideBar emits this
        // event 100 ms later) would swallow whatever was typed meanwhile.
        if (!input || document.activeElement === input) return;
        input.focus();
        input.select();
      }
    };
    eventDispatcher.on('search-term', onSelectRequest);
    return () => {
      eventDispatcher.off('search-term', onSelectRequest);
    };
  }, [appService]);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    setSearchTerm(bookKey, value);
    handleSearchTermChange(value);
  };

  const handleSearchConfigChange = (searchConfig: BookSearchConfig) => {
    setConfig(bookKey, { searchConfig: { ...searchConfig } });
    // setConfig is synchronous, so getConfig now returns the merged config to persist.
    saveConfig(envConfig, bookKey, getConfig(bookKey)!, settings);
    handleSearchTermChange(searchTerm);
  };

  const exceedMinSearchTermLength = (searchTerm: string) => {
    // Regex patterns can be a single character (e.g. \d), so bypass the gate.
    if (searchMode === 'regex') return searchTerm.length >= 1;
    const minLength = isCJKStr(searchTerm)
      ? MINIMUM_SEARCH_TERM_LENGTH_CJK
      : MINIMUM_SEARCH_TERM_LENGTH_DEFAULT;

    return searchTerm.length >= minLength;
  };

  const handleSearch = useCallback(
    async (term: string) => {
      const book = bookData.book;
      if (!book || !appService) return;

      // Read the latest config from the store, not the render closure: an option
      // change (e.g. "within N words") calls setConfig then triggers this search
      // synchronously, before this callback is recreated — so the closure's
      // `config` is stale by one change. getConfig reflects the just-set value.
      const searchConfig = getConfig(bookKey)!.searchConfig as BookSearchConfig;

      // Progress can be null before the first relocate. Section search then
      // falls back to the whole book until a current section is available.
      const sectionIndex =
        searchConfig.scope === 'section' ? getBookProgress(bookKey)?.section.current : undefined;
      const queryKey = JSON.stringify([
        bookKey,
        term,
        searchConfig.scope,
        sectionIndex,
        searchConfig.mode,
        searchConfig.matchCase,
        searchConfig.matchDiacritics,
        searchConfig.nearbyWords,
      ]);
      // In parallel read one SearchBar serves both books: stop the other
      // book's search even when this one's results are reused.
      searchControllerRef.current?.abort();
      const view = getView(bookKey);
      const cached = view && completedSearches.get(view);
      if (
        cached &&
        cached.queryKey === queryKey &&
        getSearchStatus(bookKey) === 'completed' &&
        getSearchNavState(bookKey).searchResults === cached.results
      ) {
        return;
      }

      console.log('searching for:', term);
      const controller = new AbortController();
      searchControllerRef.current = controller;
      const session = (searchSessionRef.current ??= createLibrarySearchSession(appService));

      setSearchProgress(bookKey, 0);
      setSearchStatus(bookKey, 'searching');
      setSearchError(bookKey, null);
      getView(bookKey)?.clearSearch();

      const results: BookSearchResult[] = [];
      let completedResults: BookSearchResult[] | null = null;
      let hasUnresolvedMatches = false;
      const stopped = () =>
        controller.signal.aborted ||
        getSearchStatus(bookKey) === 'terminated' ||
        queuedSearchTerm.current !== term;
      let progress = 0;
      let progressChanged = false;
      let resultsChanged = false;
      let rendering = false;
      let nextPublishAt = -Infinity;
      let flushTimer: ReturnType<typeof setTimeout> | undefined;
      const flush = async () => {
        clearTimeout(flushTimer);
        flushTimer = undefined;
        if (stopped()) return;
        const publishedAt = performance.now();
        if (progressChanged) setSearchProgress(bookKey, progress);
        if (resultsChanged) setSearchResults(bookKey, [...results]);
        progressChanged = resultsChanged = false;
        // The store re-renders the reader before the next task, and that render
        // grows with the results. Start the interval once it is done, and make
        // it at least as long: timed from the publish, a render longer than the
        // interval used it all up, and every chapter published (#8114).
        rendering = true;
        await new Promise((resolve) => setTimeout(resolve, 0));
        rendering = false;
        const renderedAt = performance.now();
        nextPublishAt = renderedAt + Math.max(PUBLISH_INTERVAL_MS, renderedAt - publishedAt);
        if (progressChanged || resultsChanged) {
          flushTimer ??= setTimeout(flush, nextPublishAt - renderedAt);
        }
      };
      // Inside the interval, flush when it ends rather than at the next event:
      // the next chapter can take seconds to search.
      const publish = async () => {
        if (rendering || (!progressChanged && !resultsChanged)) return;
        const wait = nextPublishAt - performance.now();
        if (wait > 0) {
          flushTimer ??= setTimeout(flush, wait);
          return;
        }
        await flush();
      };

      try {
        for await (const event of searchLibraryBooks(appService, [book], term, {
          config: searchConfig,
          signal: controller.signal,
          session,
          sectionIndex,
          // The library sweep caps each book so no single book floods the
          // shared results list; in-book search has no such competition and
          // must report every match.
          maxResultsPerBook: Infinity,
        })) {
          if (stopped()) return;
          if (event.type === 'progress') {
            progress = event.bookProgress;
            progressChanged = true;
          } else if (event.type === 'result') {
            // Results carry text-offset locators; resolve them to CFIs section
            // by section so the list and in-page highlights can address the DOM.
            const resolved = await resolveSearchResultCfis(
              session,
              book,
              event.result.subitems.map((match) => match.locator),
            );
            if (stopped()) return;
            const subitems: BookSearchMatch[] = [];
            event.result.subitems.forEach((match, index) => {
              const entry = resolved[index];
              if (!entry) {
                hasUnresolvedMatches = true;
                return;
              }
              subitems.push({
                cfi: entry.cfi,
                ...(entry.cfis ? { cfis: entry.cfis } : {}),
                excerpt: match.excerpt,
              });
            });
            if (subitems.length) {
              results.push({ index: event.result.index, label: event.result.label, subitems });
              resultsChanged = true;
            }
          } else if (event.type === 'book-error' || event.type === 'book-skipped') {
            const code = event.type === 'book-error' ? event.code : undefined;
            const message =
              code === 'INVALID_REGEX'
                ? _('Invalid regular expression')
                : code === 'NEARBY_NEEDS_TWO_WORDS'
                  ? _('Enter at least two words')
                  : code === 'FUZZY_QUERY_TOO_LONG'
                    ? _('Search query is too long')
                    : _('Search failed');
            if (event.type === 'book-error' && !code) {
              console.error('search failed:', event.error);
            }
            setSearchError(bookKey, message);
            setSearchResults(bookKey, []);
            setSearchStatus(bookKey, 'completed');
            setSearchProgress(bookKey, 1);
            return;
          } else if (event.type === 'book-completed') {
            completedResults = [...results];
            setSearchStatus(bookKey, 'completed');
            setSearchResults(bookKey, completedResults);
            setSearchProgress(bookKey, 1);
            progressChanged = resultsChanged = false;
            if (results.length > 0) {
              addToHistory(term);
            }
            console.log('search done');
          }
          await publish();
        }

        // Replay the resolved matches through the view so every CFI gets its
        // search highlight; the view does no searching of its own here.
        const currentView = getView(bookKey);
        if (!stopped() && currentView && results.length > 0) {
          for await (const item of currentView.search({ ...searchConfig, query: term, results })) {
            if (stopped()) return;
            if (item === 'done') break;
          }
        }
        if (!stopped() && !hasUnresolvedMatches && currentView && completedResults) {
          completedSearches.set(currentView, { queryKey, results: completedResults });
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error('search failed:', err);
        setSearchError(bookKey, _('Search failed'));
        setSearchResults(bookKey, []);
        setSearchStatus(bookKey, 'completed');
        setSearchProgress(bookKey, 1);
      } finally {
        // A flush left over from an ended search must not write over its
        // final or error state.
        progressChanged = resultsChanged = false;
        clearTimeout(flushTimer);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      bookKey,
      bookData,
      appService,
      getConfig,
      getView,
      getSearchNavState,
      getSearchStatus,
      setSearchResults,
      setSearchProgress,
      setSearchError,
      addToHistory,
    ],
  );

  const resetSearch = useCallback(() => {
    searchControllerRef.current?.abort();
    // null, not []: no search ran, so the sidebar keeps the table of contents
    // instead of reading an empty array as "No results found".
    setSearchResults(bookKey, null);
    view?.clearSearch();
  }, [bookKey, view, setSearchResults]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const handleSearchTermChange = useCallback(
    debounce((term: string) => {
      queuedSearchTerm.current = term;
      if (exceedMinSearchTermLength(term)) {
        handleSearch(term);
      } else {
        resetSearch();
      }
    }, 500),
    [handleSearch, resetSearch],
  );

  return (
    <div
      className='relative flex flex-col gap-3 p-2'
      dir={getDirFromUILanguage() === 'rtl' ? 'rtl' : 'ltr'}
    >
      <div className='bg-base-100 flex h-8 items-center rounded-lg'>
        <div className='absolute ps-3'>
          <FaSearch size={iconSize16} className='text-base-content/50' />
        </div>

        <input
          ref={inputRef}
          type='text'
          value={searchTerm}
          spellCheck={false}
          onChange={handleInputChange}
          // Enter searches now instead of after the typing pause.
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) handleSearchTermChange.flush();
          }}
          placeholder={
            searchMode === 'regex'
              ? _('Search with regex')
              : searchMode === 'nearby-words'
                ? _('Words to find near each other')
                : _('Search...')
          }
          className='search-input w-full bg-transparent p-2 pe-0 ps-10 font-sans text-sm font-light focus:outline-hidden'
        />

        {searchTerm && (
          <button
            onClick={handleClearInput}
            className='absolute end-10 flex h-8 w-8 items-center justify-center bg-transparent'
            aria-label={_('Clear search')}
          >
            <IoMdCloseCircle size={iconSize16} className='text-base-content/75' />
          </button>
        )}

        <div
          className={clsx(
            'absolute end-2 flex h-8 w-8 items-center rounded-e-lg',
            viewSettings?.isEink ? 'bg-transparent' : 'bg-base-300',
          )}
        >
          <Dropdown
            label={_('Search Options')}
            className={clsx(
              window.innerWidth < 640 ? 'dropdown-end' : 'dropdown-center',
              'dropdown-bottom',
            )}
            menuClassName={clsx('no-triangle mt-1', window.innerWidth < 640 ? '' : 'relative!')}
            buttonClassName={clsx(
              'btn btn-ghost h-8 min-h-8 w-8 p-0 rounded-none rounded-e-lg',
              viewSettings?.isEink ? 'bg-transparent! hover:bg-transparent!' : '',
            )}
            toggleButton={<FaChevronDown size={iconSize12} className='text-base-content/50' />}
          >
            <SearchOptions
              isEink={!!viewSettings?.isEink}
              searchConfig={config.searchConfig as BookSearchConfig}
              onSearchConfigChanged={handleSearchConfigChange}
            />
          </Dropdown>
        </div>
      </div>

      {searchError && <div className='text-error px-2 text-xs'>{searchError}</div>}

      {searchHistory.length > 0 && !searchTerm && (
        <div className='relative flex'>
          <div
            className={clsx(
              'from-base-200 pointer-events-none absolute start-0 top-0 h-full w-3 bg-linear-to-r rtl:bg-linear-to-l to-transparent',
              viewSettings?.isEink ? 'hidden' : '',
            )}
            aria-hidden='true'
          />
          <div
            className='scrollbar-hidden flex flex-1 gap-1.5 overflow-x-auto'
            style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
          >
            {searchHistory.map((term, index) => (
              <button
                key={index}
                onClick={() => handleHistoryClick(term)}
                className='hover:bg-base-200/20 text-base-content/70 bg-base-100 max-w-[60%] shrink-0 whitespace-nowrap rounded-full px-3 py-0.5 text-xs'
              >
                <p dir='auto' className='truncate'>
                  {term}
                </p>
              </button>
            ))}
          </div>
          <div
            className={clsx(
              'from-base-200 pointer-events-none absolute end-6 top-0 h-full w-6 bg-linear-to-l rtl:bg-linear-to-r to-transparent',
              viewSettings?.isEink ? 'hidden' : '',
            )}
            aria-hidden='true'
          />
          <button
            onClick={handleClearHistory}
            className={clsx(
              'text-base-content/50 hover:text-base-content/80 shrink-0 items-center',
              'flex h-6 min-h-6 w-8 min-w-8 items-center justify-center p-0',
            )}
            title={_('Clear search history')}
            aria-label={_('Clear search history')}
          >
            <MdDeleteOutline size={iconSize16} />
          </button>
        </div>
      )}
    </div>
  );
};

export default SearchBar;
