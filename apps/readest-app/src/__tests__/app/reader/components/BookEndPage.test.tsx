import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BookEndPage from '@/app/reader/components/BookEndPage';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book, ReadingStatus } from '@/types/book';
import type { FoliateView } from '@/types/view';

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));

const BOOK_KEY = 'hash1-view';

const makeBook = (readingStatus?: ReadingStatus) =>
  ({
    hash: 'hash1',
    title: 'The Lamp',
    format: 'EPUB',
    progress: [10, 10],
    readingStatus,
    createdAt: 1,
    updatedAt: 1,
  }) as Book;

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
    expect(page.textContent).toContain('End of book');
    expect(page.textContent).toContain('The Lamp');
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
    fireEvent.click(screen.getByText('End of book'));
    expect(onPageClick).toHaveBeenCalledTimes(1);
  });

  it('shows a finished book as finished', () => {
    mount(makeBook('finished'));
    expect(screen.queryByRole('button', { name: 'Finish' })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Finished');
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
