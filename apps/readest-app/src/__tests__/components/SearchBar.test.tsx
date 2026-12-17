// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import SearchBar from '@/app/reader/components/sidebar/SearchBar';
import { eventDispatcher } from '@/utils/event';

const mocks = vi.hoisted(() => ({
  // getProgress returns null until the book emits its first relocate event.
  progress: null as { section: { current: number } } | null,
  searchTerm: 'alice',
  bookLink: {} as { filePath?: string; url?: string },
  matchCase: false,
  searchStatus: vi.fn(),
  searchLibraryBooks: vi.fn(),
  viewSearch: vi.fn(),
  viewAvailable: true,
  // One view per book, made fresh for each test: completed searches are kept
  // per view, so a shared view would carry them from one test to the next.
  views: {} as Record<string, { search: unknown; clearSearch: () => void }>,
  setSearchResults: vi.fn(),
  setSearchError: vi.fn(),
  resolveSearchResultCfis: vi.fn(),
  // Stable like the real context value; a fresh object per render would
  // re-fire the [appService, isVisible] effect and double the search.
  appService: { deleteDir: vi.fn().mockResolvedValue(undefined) },
  // The sidebar store keeps state per book: the last value set for this book.
  lastSetFor: (setter: { mock: { calls: unknown[][] } }, bookKey: string) =>
    setter.mock.calls.filter(([key]) => key === bookKey).at(-1)?.[1] ?? null,
}));

// Reader search runs on the shared per-book search.db service; the view only
// replays resolved results for highlighting.
vi.mock('@/services/librarySearchService', () => ({
  createLibrarySearchSession: () => ({ close: vi.fn().mockResolvedValue(undefined) }),
  resolveSearchResultCfis: mocks.resolveSearchResultCfis,
  searchLibraryBooks: mocks.searchLibraryBooks,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: mocks.appService }),
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: {} }),
}));

vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({
    getBookData: () => ({
      book: { hash: 'book-hash', primaryLanguage: 'en', ...mocks.bookLink },
    }),
    getConfig: () => ({
      searchConfig: { scope: 'section', mode: 'contains', matchCase: mocks.matchCase },
    }),
    setConfig: vi.fn(),
    saveConfig: vi.fn(),
  })),
}));

vi.mock('@/store/readerProgressStore', () => ({
  getBookProgress: () => mocks.progress,
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: (bookKey: string) =>
      mocks.viewAvailable
        ? (mocks.views[bookKey] ??= { search: mocks.viewSearch, clearSearch: vi.fn() })
        : null,
    getViewSettings: () => ({}),
  }),
}));

vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: () => ({
    setSearchTerm: vi.fn(),
    setSearchResults: mocks.setSearchResults,
    setSearchProgress: vi.fn(),
    setSearchError: mocks.setSearchError,
    setSearchStatus: mocks.searchStatus,
    getSearchStatus: (bookKey: string) => mocks.lastSetFor(mocks.searchStatus, bookKey),
    getSearchNavState: (bookKey: string) => ({
      searchTerm: mocks.searchTerm,
      searchError: mocks.lastSetFor(mocks.setSearchError, bookKey),
      searchResults: mocks.lastSetFor(mocks.setSearchResults, bookKey),
    }),
  }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (size: number) => size,
}));

describe('SearchBar', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.viewAvailable = true;
    mocks.searchTerm = 'alice';
    mocks.bookLink = {};
    mocks.views = {};
    mocks.matchCase = false;
    mocks.progress = null;
    mocks.searchStatus.mockClear();
    mocks.searchLibraryBooks.mockReset();
    mocks.searchLibraryBooks.mockImplementation(async function* () {
      yield { type: 'book-completed', book: { hash: 'book-hash' }, matchCount: 0 };
    });
    mocks.viewSearch.mockReset();
    mocks.viewSearch.mockImplementation(async function* () {
      yield 'done';
    });
    mocks.setSearchResults.mockClear();
    mocks.setSearchError.mockClear();
    mocks.resolveSearchResultCfis.mockReset().mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // The search term change is debounced by 500ms before handleSearch runs.
  const settle = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });

  const renderBar = async () => {
    const bar = render(<SearchBar isVisible bookKey='book-1' onHideSearchBar={vi.fn()} />);
    await settle();
    return bar;
  };

  // A search that runs until it is aborted.
  const runUntilAborted = async function* (
    _appService: unknown,
    _books: unknown,
    _term: string,
    { signal }: { signal: AbortSignal },
  ) {
    await new Promise((resolve) => signal.addEventListener('abort', resolve));
    yield { type: 'progress', bookProgress: 0 };
  };

  it('reuses completed results and highlights after the sidebar remounts', async () => {
    mocks.resolveSearchResultCfis.mockResolvedValue([{ cfi: 'test-cfi' }]);
    mocks.searchLibraryBooks.mockImplementation(async function* () {
      yield {
        type: 'result',
        result: { index: 0, label: 'Chapter', subitems: [{ locator: {}, excerpt: 'Match' }] },
      };
      yield { type: 'book-completed', book: { hash: 'book-hash' }, matchCount: 1 };
    });

    const bar = await renderBar();
    const publishedResults = mocks.setSearchResults.mock.lastCall?.[1];
    expect(publishedResults).toEqual([
      { index: 0, label: 'Chapter', subitems: [{ cfi: 'test-cfi', excerpt: 'Match' }] },
    ]);
    bar.unmount();
    await renderBar();

    expect(mocks.searchLibraryBooks).toHaveBeenCalledTimes(1);
    expect(mocks.resolveSearchResultCfis).toHaveBeenCalledTimes(1);
    expect(mocks.viewSearch).toHaveBeenCalledTimes(1);
    expect(mocks.setSearchResults.mock.lastCall?.[1]).toBe(publishedResults);
  });

  it.each([
    [
      'the current section changes',
      () => {
        mocks.progress = { section: { current: 4 } };
      },
    ],
    [
      'the options change',
      () => {
        mocks.matchCase = true;
      },
    ],
    [
      'the query changes',
      () => {
        mocks.searchTerm = 'rabbit';
      },
    ],
    [
      'the reader view is no longer mounted',
      () => {
        mocks.viewAvailable = false;
      },
    ],
    [
      'the results were cleared',
      () => {
        mocks.setSearchResults('book-1', null);
      },
    ],
  ])('searches again on reopen when %s', async (_label, change) => {
    const bar = await renderBar();
    bar.unmount();
    change();
    await renderBar();
    expect(mocks.searchLibraryBooks).toHaveBeenCalledTimes(2);
  });

  it('retries matching locations that could not be resolved before the sidebar reopened', async () => {
    mocks.resolveSearchResultCfis
      .mockResolvedValueOnce([{ cfi: 'first' }, null])
      .mockResolvedValueOnce([{ cfi: 'first' }, { cfi: 'second' }]);
    mocks.searchLibraryBooks.mockImplementation(async function* () {
      yield {
        type: 'result',
        result: {
          index: 0,
          label: 'Chapter',
          subitems: [
            { locator: {}, excerpt: 'First match' },
            { locator: {}, excerpt: 'Second match' },
          ],
        },
      };
      yield { type: 'book-completed', book: { hash: 'book-hash' }, matchCount: 2 };
    });

    const bar = await renderBar();
    expect(mocks.setSearchResults.mock.lastCall?.[1]?.[0].subitems).toHaveLength(1);
    bar.unmount();
    await renderBar();

    expect(mocks.searchLibraryBooks).toHaveBeenCalledTimes(2);
    expect(mocks.setSearchResults.mock.lastCall?.[1]?.[0].subitems).toHaveLength(2);
  });

  // The saved results belong to the open view, which keeps showing the file it
  // opened, so a book read from its own path or a URL reuses them too.
  it.each([
    [{ filePath: '/library/alice.epub' }],
    [{ url: 'https://example.com/alice.epub' }],
  ])('reuses completed results for a book opened from %o', async (bookLink) => {
    mocks.bookLink = bookLink;
    const bar = await renderBar();
    bar.unmount();
    await renderBar();

    expect(mocks.searchLibraryBooks).toHaveBeenCalledTimes(1);
  });

  // Parallel read: one SearchBar serves both books. Switching the sidebar back
  // to a book whose results are reused must still stop the other book's search.
  it("stops the other book's running search when it reuses a book's results", async () => {
    const bar = await renderBar();
    let otherSearch: AbortSignal | undefined;
    mocks.searchLibraryBooks.mockImplementationOnce(
      (...args: Parameters<typeof runUntilAborted>) => {
        otherSearch = args[3].signal;
        return runUntilAborted(...args);
      },
    );
    bar.rerender(<SearchBar isVisible bookKey='book-2' onHideSearchBar={vi.fn()} />);
    await settle();
    expect(otherSearch?.aborted).toBe(false);

    bar.rerender(<SearchBar isVisible bookKey='book-1' onHideSearchBar={vi.fn()} />);
    await settle();

    expect(mocks.searchLibraryBooks).toHaveBeenCalledTimes(2);
    expect(otherSearch?.aborted).toBe(true);
  });

  // A new search clears the highlights at once but leaves the old results in
  // the store until it publishes. Going back to the old term in that window
  // must search again, not show the old list with no highlights.
  it('searches again when the term returns before a newer search publishes', async () => {
    const bar = await renderBar();
    mocks.searchLibraryBooks.mockImplementationOnce(runUntilAborted);
    mocks.searchTerm = 'rabbit';
    bar.rerender(<SearchBar isVisible bookKey='book-1' onHideSearchBar={vi.fn()} />);
    await settle();

    mocks.searchTerm = 'alice';
    bar.rerender(<SearchBar isVisible bookKey='book-1' onHideSearchBar={vi.fn()} />);
    await settle();

    expect(mocks.searchLibraryBooks).toHaveBeenCalledTimes(3);
  });

  // Enter runs the search waiting out the typing pause at once (#8657), and
  // only once. An Enter that confirms an input method's text is the IME's:
  // WebKit ends the composition first, so that Enter has only keyCode 229.
  it("starts a pending search on Enter, once, but not on an input method's Enter", async () => {
    const bar = await renderBar();
    mocks.searchTerm = 'rabbit';
    bar.rerender(<SearchBar isVisible bookKey='book-1' onHideSearchBar={vi.fn()} />);
    const input = document.querySelector('input.search-input') as HTMLInputElement;

    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    expect(mocks.searchLibraryBooks).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(mocks.searchLibraryBooks).toHaveBeenCalledTimes(2);
    expect(mocks.searchLibraryBooks.mock.lastCall![2]).toBe('rabbit');

    fireEvent.keyDown(input, { key: 'Enter' });
    await settle();
    expect(mocks.searchLibraryBooks).toHaveBeenCalledTimes(2);
  });

  it('does not reuse a completed search that had no reader view', async () => {
    mocks.viewAvailable = false;
    const bar = await renderBar();
    bar.unmount();
    await renderBar();

    expect(mocks.searchLibraryBooks).toHaveBeenCalledTimes(2);
  });

  it('searches without a mounted reader view', async () => {
    mocks.viewAvailable = false;
    await renderBar();
    expect(mocks.searchLibraryBooks).toHaveBeenCalledTimes(1);
    expect(mocks.viewSearch).not.toHaveBeenCalled();
  });

  it.each([
    [false, false],
    [false, true],
    [true, false],
  ])('keeps results when view availability changes from %s to %s', async (initial, final) => {
    mocks.viewAvailable = initial;
    mocks.resolveSearchResultCfis.mockResolvedValue([{ cfi: 'test-cfi' }]);
    mocks.searchLibraryBooks.mockImplementation(async function* () {
      yield {
        type: 'result',
        result: { index: 0, label: 'Chapter', subitems: [{ locator: {}, excerpt: 'Match' }] },
      };
      mocks.viewAvailable = final;
      yield { type: 'book-completed', book: { hash: 'book-hash' }, matchCount: 1 };
    });

    await renderBar();

    expect(mocks.setSearchResults).toHaveBeenLastCalledWith('book-1', [
      { index: 0, label: 'Chapter', subitems: [{ cfi: 'test-cfi', excerpt: 'Match' }] },
    ]);
    expect(mocks.viewSearch).toHaveBeenCalledTimes(final ? 1 : 0);
    expect(mocks.setSearchError).toHaveBeenLastCalledWith('book-1', null);
  });

  // Every publish re-renders the reader and the results list, which redo work
  // over all results so far; publishing each chapter's results as it arrived
  // made a repeated search in a long book take minutes (#7584).
  it('publishes chapters that arrive together in one update', async () => {
    mocks.resolveSearchResultCfis.mockImplementation(async (_s, _b, locators: unknown[]) =>
      locators.map((_, i) => ({ cfi: `cfi-${i}` })),
    );
    mocks.searchLibraryBooks.mockImplementation(async function* () {
      for (let index = 0; index < 50; index++) {
        yield { type: 'progress', bookProgress: index / 50 };
        yield {
          type: 'result',
          result: { index, label: `Chapter ${index}`, subitems: [{ locator: {}, excerpt: 'm' }] },
        };
      }
      yield { type: 'progress', bookProgress: 1 };
      yield { type: 'book-completed', book: { hash: 'book-hash' }, matchCount: 50 };
    });

    await renderBar();

    expect(mocks.setSearchResults.mock.calls.length).toBeLessThanOrEqual(3);
    expect(mocks.setSearchResults.mock.lastCall![1]).toHaveLength(50);
  });

  // The store re-renders the reader after the publish returns, and that render
  // grows with the results. Timed from the publish, the interval was used up
  // by the render once it took longer, so every chapter published and a
  // common word in a 6,020-chapter book took minutes (#8114).
  it('waits out a slow render before publishing again', async () => {
    let renderTime = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now() + renderTime);
    mocks.setSearchResults.mockImplementation(() => {
      queueMicrotask(() => {
        renderTime += 400;
      });
    });
    mocks.resolveSearchResultCfis.mockImplementation(async (_s, _b, locators: unknown[]) =>
      locators.map((_, i) => ({ cfi: `cfi-${i}` })),
    );
    mocks.searchLibraryBooks.mockImplementation(async function* () {
      for (let index = 0; index < 100; index++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        yield {
          type: 'result',
          result: { index, label: `Chapter ${index}`, subitems: [{ locator: {}, excerpt: 'm' }] },
        };
      }
      yield { type: 'book-completed', book: { hash: 'book-hash' }, matchCount: 100 };
    });

    await renderBar();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    expect(mocks.setSearchResults.mock.lastCall![1]).toHaveLength(100);
    expect(mocks.setSearchResults.mock.calls.length).toBeLessThanOrEqual(5);
  });

  // A hit held back by the interval must not wait for the next chapter, which
  // can take seconds to search.
  it('shows a held-back hit when the interval ends, before the search completes', async () => {
    let finish!: () => void;
    const nextChapter = new Promise<void>((resolve) => (finish = resolve));
    mocks.resolveSearchResultCfis.mockResolvedValue([{ cfi: 'cfi-0' }]);
    mocks.searchLibraryBooks.mockImplementation(async function* () {
      yield { type: 'progress', bookProgress: 0.5 };
      yield {
        type: 'result',
        result: { index: 0, label: 'Chapter 0', subitems: [{ locator: {}, excerpt: 'm' }] },
      };
      await nextChapter;
      yield { type: 'book-completed', book: { hash: 'book-hash' }, matchCount: 1 };
    });

    await renderBar();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(mocks.setSearchResults).toHaveBeenCalledWith('book-1', [
      { index: 0, label: 'Chapter 0', subitems: [{ cfi: 'cfi-0', excerpt: 'm' }] },
    ]);

    finish();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(mocks.setSearchResults.mock.lastCall![1]).toHaveLength(1);
  });

  it('drops a held-back hit when the search fails before the interval ends', async () => {
    mocks.resolveSearchResultCfis.mockResolvedValue([{ cfi: 'cfi-0' }]);
    mocks.searchLibraryBooks.mockImplementation(async function* () {
      yield { type: 'progress', bookProgress: 0.5 };
      yield {
        type: 'result',
        result: { index: 0, label: 'Chapter 0', subitems: [{ locator: {}, excerpt: 'm' }] },
      };
      yield { type: 'book-error', book: { hash: 'book-hash' }, error: 'broken' };
    });

    await renderBar();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(mocks.setSearchResults).toHaveBeenCalledTimes(1);
    expect(mocks.setSearchResults).toHaveBeenLastCalledWith('book-1', []);
  });

  it('searches the whole book when progress is not available yet', async () => {
    mocks.progress = null;
    await renderBar();

    expect(mocks.searchLibraryBooks).toHaveBeenCalledTimes(1);
    const [, books, query, options] = mocks.searchLibraryBooks.mock.calls[0]!;
    expect(books).toMatchObject([{ hash: 'book-hash' }]);
    expect(query).toBe('alice');
    expect(options.sectionIndex).toBeUndefined();
  });

  it('scopes the search to the current section once progress is available', async () => {
    mocks.progress = { section: { current: 4 } };
    await renderBar();

    expect(mocks.searchLibraryBooks).toHaveBeenCalledTimes(1);
    expect(mocks.searchLibraryBooks.mock.calls[0]![3].sectionIndex).toBe(4);
  });

  // The library scan caps each book at 500 matches; in-book search must not
  // inherit that cap and silently stop at 500 results.
  it('searches the book without a result cap', async () => {
    mocks.progress = null;
    await renderBar();

    expect(mocks.searchLibraryBooks.mock.calls[0]![3].maxResultsPerBook).toBe(Infinity);
  });

  // An empty or too-short term runs no search. Its results must be cleared to
  // null, not []: the sidebar reads an empty array as a finished search and
  // shows "No results found" in place of the table of contents.
  it.each(['', 'x'])('clears the results to null for the term "%s"', async (term) => {
    mocks.searchTerm = term;
    await renderBar();

    expect(mocks.searchLibraryBooks).not.toHaveBeenCalled();
    expect(mocks.setSearchResults).toHaveBeenLastCalledWith('book-1', null);
  });

  // Repeated Ctrl+F must let typing replace the old term instead of
  // appending to it, on every path that re-opens the search bar. Both tests
  // park the caret at the end of the term first so the full-selection
  // assertion can only pass through the re-select handlers.
  it('re-selects the term when the bar is re-opened via a null-term search-term event', async () => {
    await renderBar();
    const input = document.querySelector('input.search-input') as HTMLInputElement;
    expect(input.value).toBe('alice');
    input.blur();
    input.setSelectionRange(input.value.length, input.value.length);

    await act(async () => {
      eventDispatcher.dispatch('search-term', { term: null, bookKey: 'book-1' });
    });

    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(input.value.length);
  });

  it('re-selects the term when Ctrl+F is pressed while the input is focused', async () => {
    await renderBar();
    const input = document.querySelector('input.search-input') as HTMLInputElement;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);

    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'f',
          code: 'KeyF',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(input.value.length);
  });

  // In the field only the standard Find chord re-selects: a rebound Search in
  // Book key may be a character typed into the field, which is also why the
  // shortcut layer skips text fields.
  it('re-selects on Ctrl+F in the field but types a rebound printable key', async () => {
    localStorage.setItem('customShortcuts', JSON.stringify({ onShowSearchBar: ['x'] }));
    try {
      await renderBar();
      const input = document.querySelector('input.search-input') as HTMLInputElement;
      input.focus();
      const press = async (init: KeyboardEventInit) => {
        input.setSelectionRange(input.value.length, input.value.length);
        const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
        await act(async () => {
          input.dispatchEvent(event);
        });
        return {
          selection: [input.selectionStart, input.selectionEnd],
          prevented: event.defaultPrevented,
        };
      };

      expect(await press({ key: 'x' })).toEqual({ selection: [5, 5], prevented: false });
      expect(await press({ key: 'f', ctrlKey: true })).toEqual({
        selection: [0, 5],
        prevented: true,
      });
    } finally {
      localStorage.removeItem('customShortcuts');
    }
  });

  // Only the exact Find chord re-selects: a chord that adds Shift or Alt is
  // another shortcut and must reach whatever handles it.
  it.each<[string, KeyboardEventInit]>([
    ['Ctrl+Shift+F', { ctrlKey: true, shiftKey: true }],
    ['Cmd+Shift+F', { metaKey: true, shiftKey: true }],
    ['Ctrl+Alt+F', { ctrlKey: true, altKey: true }],
  ])('leaves %s alone in the field', async (_name, modifiers) => {
    await renderBar();
    const input = document.querySelector('input.search-input') as HTMLInputElement;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    const event = new KeyboardEvent('keydown', {
      key: modifiers.shiftKey ? 'F' : 'f',
      bubbles: true,
      cancelable: true,
      ...modifiers,
    });
    await act(async () => {
      input.dispatchEvent(event);
    });

    expect([input.selectionStart, input.selectionEnd]).toEqual([5, 5]);
    expect(event.defaultPrevented).toBe(false);
  });
});
