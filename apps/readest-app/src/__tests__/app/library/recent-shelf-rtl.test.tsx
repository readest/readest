import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Book } from '@/types/book';
import { BookMetadata } from '@/libs/document';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

// BookItem pulls in Env/Auth/router/settings providers; the scroll arrows
// under test live in RecentShelf itself, so render a marker stub.
vi.mock('@/app/library/components/BookItem', () => ({
  default: ({
    book,
    isSelectMode,
    bookSelected,
  }: {
    book: Book;
    isSelectMode: boolean;
    bookSelected: boolean;
  }) => (
    <div
      data-testid={`book-item-${book.hash}`}
      data-select-mode={isSelectMode}
      data-selected={bookSelected}
    />
  ),
}));

import RecentShelf from '@/app/library/components/RecentShelf';

// jsdom has no ResizeObserver; the shelf only uses it to place scroll arrows.
beforeEach(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const createBook = (hash: string): Book =>
  ({
    hash,
    format: 'EPUB',
    title: `Book ${hash}`,
    author: 'Test Author',
    createdAt: 1000,
    updatedAt: 2000,
    progress: [1, 100],
    metadata: {} as BookMetadata,
  }) as Book;

const noop = () => {};

const baseProps = {
  books: [createBook('aaa'), createBook('bbb')],
  coverFit: 'crop' as const,
  autoColumns: true,
  fixedColumns: 6,
  handleBookUpload: noop,
  handleBookDownload: noop,
  showBookDetailsModal: noop,
  showTimeRemaining: false,
  isSelectMode: false,
  selectedBooks: new Set<string>(),
  toggleSelection: noop,
  handleSetSelectMode: noop,
  transferProgress: {},
};

// jsdom doesn't lay out, so it has no computed `direction`; report one.
const mockDirection = (direction: 'ltr' | 'rtl') => {
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
    const style = real(el, pseudo);
    return new Proxy(style, {
      get: (target, prop) => (prop === 'direction' ? direction : Reflect.get(target, prop, target)),
    });
  });
};

// A row 1000px wide in a 400px viewport. In RTL, scrollLeft is 0 at the start
// and goes down to -600 at the end.
const setupScroller = (container: HTMLElement, scrollLeft: number) => {
  const scroller = container.querySelector<HTMLElement>('.no-scrollbar')!;
  Object.defineProperty(scroller, 'scrollWidth', { configurable: true, value: 1000 });
  Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 400 });
  Object.defineProperty(scroller, 'scrollLeft', { configurable: true, value: scrollLeft });
  const scrollBy = vi.fn();
  scroller.scrollBy = scrollBy as unknown as typeof scroller.scrollBy;
  fireEvent.scroll(scroller);
  return scrollBy;
};

const props = { ...baseProps, onOpenBook: noop };

describe('RecentShelf in an RTL UI', () => {
  it('shows only the end arrow at the start of the row', () => {
    mockDirection('rtl');
    const { container } = render(<RecentShelf {...props} />);
    setupScroller(container, 0);

    expect(screen.queryByRole('button', { name: 'Scroll left' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Scroll right' })).toBeTruthy();
  });

  it('scrolls toward negative scrollLeft when the end arrow is pressed', () => {
    mockDirection('rtl');
    const { container } = render(<RecentShelf {...props} />);
    const scrollBy = setupScroller(container, 0);

    fireEvent.click(screen.getByRole('button', { name: 'Scroll right' }));

    expect(scrollBy).toHaveBeenCalledWith({ left: -320, behavior: 'smooth' });
  });

  it('shows only the start arrow at the end of the row', () => {
    mockDirection('rtl');
    const { container } = render(<RecentShelf {...props} />);
    setupScroller(container, -600);

    expect(screen.getByRole('button', { name: 'Scroll left' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Scroll right' })).toBeNull();
  });

  it('keeps the LTR scroll direction unchanged', () => {
    mockDirection('ltr');
    const { container } = render(<RecentShelf {...props} />);
    const scrollBy = setupScroller(container, 0);

    fireEvent.click(screen.getByRole('button', { name: 'Scroll right' }));

    expect(scrollBy).toHaveBeenCalledWith({ left: 320, behavior: 'smooth' });
  });
});
