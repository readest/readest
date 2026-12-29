import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BookEndPage from '@/app/reader/components/BookEndPage';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book, BookNote, ReadingStatus } from '@/types/book';
import type { FoliateView } from '@/types/view';
import { eventDispatcher } from '@/utils/event';

const statistics = vi.hoisted(() => ({ getBookStats: vi.fn(), getBookEvents: vi.fn() }));

vi.mock('@/context/EnvContext', () => {
  const env = { envConfig: {}, appService: {} };
  return { useEnv: () => env };
});
vi.mock('@/hooks/useTranslation', () => {
  const translate = (key: string, values: Record<string, unknown> = {}) =>
    key.replace(/{{(\w+)}}/g, (_, name) => String(values[name]));
  return { useTranslation: () => translate };
});
vi.mock('@/services/statistics/statisticsDb', () => ({
  StatisticsDb: { open: async () => statistics },
}));

const BOOK_KEY = 'hash1-view';

const makeBook = (readingStatus?: ReadingStatus) =>
  ({
    hash: 'hash1',
    title: 'The Lamp',
    author: 'Ada Reed',
    format: 'EPUB',
    progress: [10, 10],
    readingStatus,
    createdAt: 1,
    updatedAt: 1,
  }) as Book;

const DAY = 24 * 60 * 60;
const NOON = new Date(2026, 11, 1, 12).getTime() / 1000;

/** Moves the reader, and lets the statistics load. */
const relocate = (atLastPage: boolean) =>
  act(async () => {
    Object.assign(view.renderer, { atLastPage });
    view.dispatchEvent(new CustomEvent('relocate'));
  });

const figures = () =>
  [...view.querySelectorAll('dl > div')].map((figure) => [
    figure.querySelector('dt')!.textContent,
    figure.querySelector('dd')!.textContent,
  ]);

let view: FoliateView;
let updateBook: ReturnType<typeof vi.fn>;

const mount = (book?: Book) => {
  useLibraryStore.setState({ library: [], hashIndex: new Map() } as never);
  if (book) useLibraryStore.getState().setLibrary([book]);
  updateBook = vi.fn(async (_env: unknown, saved: Book) => {
    useLibraryStore.getState().setLibrary([saved]);
  });
  useLibraryStore.setState({ updateBook } as never);
  const onPageClick = vi.fn();
  render(
    // The page around it turns on a tap.
    <div onClick={onPageClick} role='presentation'>
      <BookEndPage bookKey={BOOK_KEY} view={view} hasTexture={false} />
    </div>,
  );
  return { onPageClick };
};

beforeEach(() => {
  statistics.getBookStats.mockReset().mockResolvedValue([{ seconds: 6 * 3600 + 40 * 60 }]);
  statistics.getBookEvents.mockReset().mockResolvedValue([
    { startTime: NOON, duration: 60 },
    { startTime: NOON + 600, duration: 60 },
    { startTime: NOON + DAY, duration: 60 },
    { startTime: NOON + 2 * DAY, duration: 0 },
  ]);
  useBookDataStore.setState({ booksData: {} });
  view = document.createElement('foliate-view') as FoliateView;
  view.renderer = document.createElement('foliate-paginator') as unknown as FoliateView['renderer'];
  view.renderer.focusView = vi.fn();
  document.body.append(view);
});

afterEach(() => {
  cleanup();
  view.remove();
});

describe('BookEndPage', () => {
  it('is put into the page after the last one', () => {
    mount(makeBook('reading'));
    const page = view.querySelector('[slot="end-page"]')!;
    expect(screen.getByRole('heading').textContent).toBe('The Lamp');
    expect(page.textContent).toContain('Ada Reed');
    expect(page.querySelector('.book-cover-container')).not.toBeNull();
    expect(view.renderer.hasAttribute('end-page')).toBe(true);
  });

  it('finishes the book on a tap of Finish, and leaves its place alone', async () => {
    const { onPageClick } = mount(makeBook('reading'));
    expect(updateBook).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    });
    expect(updateBook).toHaveBeenCalledTimes(1);
    expect(updateBook.mock.calls[0]![1]).toMatchObject({
      hash: 'hash1',
      readingStatus: 'finished',
      progress: [10, 10],
    });
    expect(screen.queryByRole('button', { name: 'Finish' })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Finished');
    // The tap turns no page.
    expect(onPageClick).not.toHaveBeenCalled();
  });

  it('lets a tap beside the button through to the page', () => {
    const { onPageClick } = mount(makeBook('reading'));
    fireEvent.click(screen.getByRole('heading'));
    expect(onPageClick).toHaveBeenCalledTimes(1);
  });

  it('shows a finished book as finished', () => {
    mount(makeBook('finished'));
    expect(screen.queryByRole('button', { name: 'Finish' })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Finished');
  });

  // Read when the book opens, they would leave out the reading done since.
  it('shows how the book was read once its last page is reached', async () => {
    mount(makeBook('reading'));
    await relocate(false);
    expect(statistics.getBookStats).not.toHaveBeenCalled();
    expect(figures()).toEqual([]);

    await relocate(true);
    expect(statistics.getBookStats).toHaveBeenCalledWith('hash1');
    expect(figures()).toEqual([
      ['Reading Time', '6h 40m'],
      ['Days Read', '2'],
    ]);
    // On to the page itself: nothing was read there.
    await relocate(true);
    expect(statistics.getBookStats).toHaveBeenCalledTimes(1);

    // Back in the text, and at the end again.
    await relocate(false);
    statistics.getBookStats.mockResolvedValue([{ seconds: 7 * 3600 }]);
    await relocate(true);
    expect(figures()[0]).toEqual(['Reading Time', '7h']);
  });

  // The page just left is saved after the turn, by reading and Read Aloud alike.
  it('follows the statistics while its last page is on screen', async () => {
    mount(makeBook('reading'));
    const save = (seconds: number) =>
      act(async () => {
        statistics.getBookStats.mockResolvedValue([{ seconds }]);
        await eventDispatcher.dispatch('book-stats-changed');
      });
    await save(3600);
    expect(statistics.getBookStats).not.toHaveBeenCalled();
    await relocate(true);
    expect(figures()[0]).toEqual(['Reading Time', '1h']);
    await save(3660);
    expect(figures()[0]).toEqual(['Reading Time', '1h 1m']);
  });

  it('counts the highlights that are still in the book', async () => {
    const note = (values: Partial<BookNote>) => ({ type: 'annotation', ...values }) as BookNote;
    useBookDataStore.setState({
      booksData: {
        hash1: {
          config: {
            booknotes: [
              note({}),
              note({ note: 'mine' }),
              note({ deletedAt: 5 }),
              note({ type: 'bookmark' }),
            ],
          },
        },
      },
    } as never);
    mount(makeBook('reading'));
    await relocate(true);
    expect(figures()[2]).toEqual(['Highlights', '2']);
  });

  it('leaves out figures there are none of', async () => {
    statistics.getBookStats.mockResolvedValue([]);
    mount(makeBook('reading'));
    await relocate(true);
    expect(view.querySelector('dl')).toBeNull();

    // Skipped to the end: "0m" says nothing.
    await relocate(false);
    statistics.getBookStats.mockResolvedValue([{ seconds: 59 }]);
    await relocate(true);
    expect(view.querySelector('dl')).toBeNull();
  });

  it('can be finished when the statistics fail to load', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    statistics.getBookStats.mockRejectedValue(new Error('no database'));
    mount(makeBook('reading'));
    await relocate(true);
    expect(logged).toHaveBeenCalled();
    expect(view.querySelector('dl')).toBeNull();
    expect(screen.getByRole('button', { name: 'Finish' })).toBeTruthy();
    logged.mockRestore();
  });

  // Page Curl and Page Flip turn to a picture of the page taken before.
  it('tells the page turns when its figures come in', async () => {
    const onChange = vi.fn();
    eventDispatcher.on('end-page-changed', onChange);
    mount(makeBook('reading'));
    await relocate(false);
    onChange.mockClear();
    await relocate(true);
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ detail: { bookKey: BOOK_KEY } }),
    );
    eventDispatcher.off('end-page-changed', onChange);
  });

  // Readest Lite's: it would draw what is slotted below the book.
  it('is left out in an engine without slots', () => {
    const slots = Object.getOwnPropertyDescriptor(Element.prototype, 'assignedSlot')!;
    Reflect.deleteProperty(Element.prototype, 'assignedSlot');
    try {
      mount(makeBook('reading'));
      expect(view.querySelector('[slot="end-page"]')).toBeNull();
      expect(view.renderer.hasAttribute('end-page')).toBe(false);
    } finally {
      Object.defineProperty(Element.prototype, 'assignedSlot', slots);
    }
  });

  it('is left out for a book that is not in the library', () => {
    mount();
    expect(view.querySelector('[slot="end-page"]')).toBeNull();
    expect(view.renderer.hasAttribute('end-page')).toBe(false);
  });
});
