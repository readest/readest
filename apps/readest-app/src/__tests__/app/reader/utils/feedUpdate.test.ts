import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookDoc } from '@/libs/document';
import type { EnvConfigType } from '@/services/environment';
import { makeFeedBook } from '@/services/rss/makeFeedBook';
import { slotForArticleId } from '@/services/rss/feedManifest';
import { useBookDataStore, type BookData } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useReaderStore, type ViewState } from '@/store/readerStore';
import type { Book } from '@/types/book';
import { eventDispatcher } from '@/utils/event';
import { awaitsFeedUpdate, showFeedUpdate } from '@/app/reader/utils/feedUpdate';

const update = vi.hoisted(() => ({
  book: null as unknown,
  isNewSince: async (_at: number) => false,
}));
vi.mock('@/services/rss/feedReader', async (original) => ({
  ...(await original<typeof import('@/services/rss/feedReader')>()),
  updatedFeedBookDoc: async () => update.book,
  trackNewArticles: () => update.isNewSince,
}));

const envConfig = {} as EnvConfigType;
const makeBook = (...days: number[]): Promise<BookDoc> =>
  makeFeedBook(
    {
      feedUrl: 'https://example.org/feed.xml',
      title: 'Weekly',
      lastFetchedAt: 0,
      entries: days.map((day) => ({
        id: `post-${day}`,
        slot: slotForArticleId(`post-${day}`),
        title: `Post ${day}`,
        link: '',
        read: false,
        publishedAt: new Date(Date.UTC(2026, 0, day)).toISOString(),
      })),
    },
    async ({ id }) => `<p>${id}</p>`,
  );
const titlesOf = (doc: BookDoc) => doc.toc!.map(({ label }) => label);

describe('showing what a feed update brought in (#9348)', () => {
  const views = { left: { extend: vi.fn() }, right: { extend: vi.fn() } };
  const initViewState = vi.fn();
  let bookDoc: BookDoc;

  beforeEach(async () => {
    [views.left.extend, views.right.extend, initViewState].forEach((fn) => fn.mockReset());
    bookDoc = await makeBook(1, 3);
    useBookDataStore.setState({ booksData: { feed: { id: 'feed', bookDoc } as BookData } });
    const pane = (key: string, view: object, isPrimary: boolean) =>
      ({ key, view, isPrimary, viewSettings: { sortedTOC: false } }) as unknown as ViewState;
    useReaderStore.setState({
      initViewState,
      viewStates: {
        'feed-1': pane('feed-1', views.left, true),
        'feed-2': pane('feed-2', views.right, false),
        'other-3': pane('other-3', {}, false),
      },
    });
  });
  afterEach(() => useReaderStore.setState({ viewStates: {} }));

  it('adds new articles to the open book, in every pane', async () => {
    update.book = await makeBook(1, 3, 4);
    const before = useBookDataStore.getState().booksData['feed'];
    expect(await showFeedUpdate(envConfig, 'feed-1')).toBe(true);

    expect(titlesOf(bookDoc)).toEqual(['Post 1', 'Post 3', 'Post 4']);
    // What the page numbers and the contents list go by.
    expect(bookDoc.sections[0]!.location!.total).toBe(bookDoc.sections[2]!.location!.total);
    expect(bookDoc.toc![2]!.location).toBeDefined();
    expect(views.left.extend).toHaveBeenCalledTimes(1);
    expect(views.right.extend).toHaveBeenCalledTimes(1);
    expect(initViewState).not.toHaveBeenCalled();
    const after = useBookDataStore.getState().booksData['feed']!;
    expect(after).not.toBe(before);
    expect(after.bookDoc).toBe(bookDoc);
  });

  it('adds them to a pane that opened meanwhile', async () => {
    const late = { extend: vi.fn() };
    const setView = (view: object | null) =>
      useReaderStore.setState(({ viewStates }) => ({
        viewStates: { ...viewStates, 'feed-2': { ...viewStates['feed-2']!, view } as ViewState },
      }));
    setView(null);
    update.book = await makeBook(1, 3, 4);
    const [first] = bookDoc.sections;
    const loadText = first!.loadText!;
    first!.loadText = async () => {
      setView(late);
      return loadText();
    };
    expect(await showFeedUpdate(envConfig, 'feed-1')).toBe(true);
    expect(late.extend).toHaveBeenCalledTimes(1);
  });

  it('loads the book again when an article goes between the others', async () => {
    update.book = await makeBook(1, 2, 3);
    const saved = vi.fn();
    eventDispatcher.on('flush-progress-save', saved);
    expect(await showFeedUpdate(envConfig, 'feed-1')).toBe(false);
    await vi.waitFor(() => expect(initViewState).toHaveBeenCalledTimes(2));
    eventDispatcher.off('flush-progress-save', saved);

    // The page is saved first, and the second pane shares the first one's book.
    expect(saved.mock.invocationCallOrder[1]).toBeLessThan(
      initViewState.mock.invocationCallOrder[0]!,
    );
    expect(initViewState.mock.calls).toEqual([
      [envConfig, 'feed', 'feed-1', true, true],
      [envConfig, 'feed', 'feed-2', false, false],
    ]);
    expect(views.left.extend).not.toHaveBeenCalled();
    expect(titlesOf(bookDoc)).toEqual(['Post 1', 'Post 3']);
  });

  it('leaves the views alone when there is nothing new', async () => {
    update.book = null;
    expect(await showFeedUpdate(envConfig, 'feed-1')).toBe(true);
    expect(views.left.extend).not.toHaveBeenCalled();
  });

  // Another device's place that comes in between would be dropped.
  it('awaits the articles until the open book shows them', async () => {
    let load!: (book: BookDoc) => void;
    update.book = new Promise((resolve) => (load = resolve));
    const shown = showFeedUpdate(envConfig, 'feed-1');
    expect(awaitsFeedUpdate('feed-2', bookDoc)).toBe(true);
    load(await makeBook(1, 3, 4));
    await shown;
    expect(awaitsFeedUpdate('feed-2', bookDoc)).toBe(false);
  });

  // The reader waits for it, then pulls and tries again.
  it('gives an answer when it fails', async () => {
    update.book = Promise.reject(new Error('disk'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await showFeedUpdate(envConfig, 'feed-1').catch(() => 'rejected')).toBe(false);
    logged.mockRestore();
    update.book = null;
    expect(await showFeedUpdate(envConfig, 'feed-1')).toBe(true);
  });

  it('does nothing to a book closed meanwhile', async () => {
    update.book = await makeBook(1, 2, 3);
    const shown = showFeedUpdate(envConfig, 'feed-1');
    useBookDataStore.getState().clearBookData('feed-1');
    expect(await shown).toBe(false);
    expect(initViewState).not.toHaveBeenCalled();
  });
});

describe('the Finished tag of a feed that got new articles', () => {
  const saveLibraryBooks = vi.fn();
  const env = { getAppService: async () => ({ saveLibraryBooks }) } as unknown as EnvConfigType;
  const showWith = async (book: Partial<Book>, isNewSince: (at: number) => boolean) => {
    saveLibraryBooks.mockReset();
    update.book = null;
    update.isNewSince = async (at) => isNewSince(at);
    useBookDataStore.setState({
      booksData: { feed: { id: 'feed', bookDoc: await makeBook(1) } as BookData },
    });
    const row = { hash: 'feed', title: 'Weekly', updatedAt: 900, ...book } as Book;
    useLibraryStore.getState().setLibrary([row]);
    await showFeedUpdate(env, 'feed-1');
    return useLibraryStore.getState().getBookByHash('feed')!;
  };

  it('goes, on every device', async () => {
    const isNewSince = vi.fn(() => true);
    const book = await showWith(
      { readingStatus: 'finished', readingStatusUpdatedAt: 500 },
      isNewSince,
    );
    expect(isNewSince).toHaveBeenCalledWith(500);
    expect(book.readingStatus).toBeUndefined();
    // Newer than the tag, so the other devices drop it too.
    expect(book.readingStatusUpdatedAt).toBeGreaterThan(500);
    expect(saveLibraryBooks).toHaveBeenCalledWith([book]);
  });

  it('stays without one, and On hold stays as it is', async () => {
    const finished = { readingStatus: 'finished', readingStatusUpdatedAt: 500 } as const;
    expect((await showWith(finished, () => false)).readingStatus).toBe('finished');
    expect((await showWith({ readingStatus: 'abandoned' }, () => true)).readingStatus).toBe(
      'abandoned',
    );
    expect(saveLibraryBooks).not.toHaveBeenCalled();
  });

  it('leaves a status set while it was asking', async () => {
    const book = await showWith({ readingStatus: 'finished', readingStatusUpdatedAt: 500 }, () => {
      const { getBookByHash, setLibrary } = useLibraryStore.getState();
      setLibrary([{ ...getBookByHash('feed')!, readingStatus: 'abandoned' }]);
      return true;
    });
    expect(book.readingStatus).toBe('abandoned');
  });

  it('goes by the last change of a book tagged without a time', async () => {
    const isNewSince = vi.fn(() => false);
    await showWith({ readingStatus: 'finished' }, isNewSince);
    expect(isNewSince).toHaveBeenCalledWith(900);
  });
});
