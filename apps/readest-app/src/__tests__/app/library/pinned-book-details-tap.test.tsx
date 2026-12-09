// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';

import type { Book } from '@/types/book';

/**
 * #7908: with Book Details pinned beside the library, a tap on a book shows
 * it there and a double tap opens it. Unpinned, or on a phone-width window
 * where nothing pins, a tap opens the book as before.
 */

vi.mock('@tauri-apps/api/menu', () => ({
  Menu: { new: vi.fn(async () => ({ popup: vi.fn(), close: vi.fn() })) },
  MenuItem: { new: vi.fn(async (options: { text: string }) => ({ ...options, close: vi.fn() })) },
}));

vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: vi.fn() }));

const appService = vi.hoisted(() => ({
  hasContextMenu: false,
  appPlatform: 'tauri',
  isLinuxApp: false,
  isAndroidApp: false,
  isMobileApp: false,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService }),
}));

const settings = vi.hoisted(() => ({
  localBooksDir: '/books',
  libraryBookDetailsPinned: true,
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (text: string) => text,
}));

const openBook = vi.hoisted(() => vi.fn());

vi.mock('@/app/library/hooks/useOpenBook', () => ({
  useOpenBook: () => ({ openBook }),
}));

vi.mock('@/app/library/components/BookItem', () => ({ default: () => null }));
vi.mock('@/app/library/components/GroupItem', () => ({ default: () => null }));

const BookshelfItem = (await import('@/app/library/components/BookshelfItem')).default;
const RecentShelf = (await import('@/app/library/components/RecentShelf')).default;

const book: Book = {
  hash: 'hash-1',
  format: 'EPUB',
  title: 'Test Book',
  author: 'Test Author',
  createdAt: 0,
  updatedAt: 0,
  downloadedAt: 1,
};

const noop = () => {};

const renderShelfItem = (showDetails: (book: Book) => void) =>
  render(
    <BookshelfItem
      mode='grid'
      item={book}
      coverFit='crop'
      isSelectMode={false}
      itemSelected={false}
      transferProgress={null}
      setLoading={vi.fn()}
      toggleSelection={vi.fn()}
      handleGroupBooks={vi.fn()}
      handleBookDownload={vi.fn(async () => true)}
      handleBookUpload={vi.fn(async () => true)}
      handleBookDelete={vi.fn(async () => true)}
      handleSetSelectMode={vi.fn()}
      handleShowDetailsBook={showDetails}
      handleLibraryNavigation={vi.fn()}
      handleUpdateReadingStatus={vi.fn()}
      showTimeRemaining={false}
    />,
  );

const renderRecentShelf = (showDetails: (book: Book) => void) =>
  render(
    <RecentShelf
      books={[book]}
      coverFit='crop'
      autoColumns
      fixedColumns={6}
      handleBookUpload={noop}
      handleBookDownload={noop}
      showBookDetailsModal={showDetails}
      showTimeRemaining={false}
      isSelectMode={false}
      selectedBooks={new Set<string>()}
      toggleSelection={noop}
      handleSetSelectMode={noop}
      transferProgress={{}}
      onOpenBook={openBook}
    />,
  );

const tap = () => {
  const item = screen.getByRole('button', { name: 'Test Book' });
  const point = { pointerId: 1, clientX: 50, clientY: 50, pointerType: 'touch' };
  fireEvent.pointerDown(item, point);
  fireEvent.pointerUp(item, point);
};

const setWindowWidth = (width: number) =>
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });

describe.each([
  { name: 'library grid', renderShelf: renderShelfItem },
  { name: 'recent shelf', renderShelf: renderRecentShelf },
])('a tap on a book in the $name (#7908)', ({ renderShelf }) => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    settings.libraryBookDetailsPinned = true;
    setWindowWidth(1024);
    global.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it('shows the book in the pinned Book Details without opening it', () => {
    const showDetails = vi.fn();
    renderShelf(showDetails);

    tap();

    expect(showDetails).toHaveBeenCalledExactlyOnceWith(book);
    expect(openBook).not.toHaveBeenCalled();
  });

  it('opens the book on a double tap', () => {
    const showDetails = vi.fn();
    renderShelf(showDetails);

    tap();
    act(() => void vi.advanceTimersByTime(200));
    tap();

    expect(openBook).toHaveBeenCalledExactlyOnceWith(book);
    expect(showDetails).toHaveBeenCalledTimes(1);
  });

  it('treats two taps a second apart as two single taps', () => {
    const showDetails = vi.fn();
    renderShelf(showDetails);

    tap();
    act(() => void vi.advanceTimersByTime(1000));
    tap();

    expect(showDetails).toHaveBeenCalledTimes(2);
    expect(openBook).not.toHaveBeenCalled();
  });

  it('opens the book on a single tap when Book Details is not pinned', () => {
    settings.libraryBookDetailsPinned = false;
    const showDetails = vi.fn();
    renderShelf(showDetails);

    tap();

    expect(openBook).toHaveBeenCalledExactlyOnceWith(book);
    expect(showDetails).not.toHaveBeenCalled();
  });

  it('opens the book on a single tap on a window too narrow for the shelf header beside the details', () => {
    setWindowWidth(800);
    const showDetails = vi.fn();
    renderShelf(showDetails);

    tap();

    expect(openBook).toHaveBeenCalledExactlyOnceWith(book);
    expect(showDetails).not.toHaveBeenCalled();
  });
});

describe('the pin width while the window resizes (#7908)', () => {
  it('tells the library when the window crosses the width Book Details pins at', async () => {
    const { useCanPinBookDetails } = await import('@/app/library/hooks/useBookTap');
    const resize = (width: number) =>
      act(() => {
        Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
        window.dispatchEvent(new Event('resize'));
      });
    resize(1280);
    const { result } = renderHook(() => useCanPinBookDetails());
    expect(result.current).toBe(true);

    resize(800);
    expect(result.current).toBe(false);
    resize(1280);
    expect(result.current).toBe(true);
  });
});
