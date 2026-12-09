/**
 * #7908: with Book Details pinned, the book that Tab or an arrow key moves
 * focus to shows in the panel, and Enter opens it. Only real key presses set
 * :focus-visible, so this runs in Chromium.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { page, userEvent } from 'vitest/browser';
import { useRef } from 'react';

import type { Book } from '@/types/book';

vi.mock('@tauri-apps/api/menu', () => ({
  Menu: { new: vi.fn(async () => ({ popup: vi.fn(), close: vi.fn() })) },
  MenuItem: { new: vi.fn(async (options: { text: string }) => ({ ...options, close: vi.fn() })) },
}));
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: vi.fn(), openUrl: vi.fn() }));

const appService = vi.hoisted(() => ({
  hasContextMenu: false,
  appPlatform: 'tauri',
  isLinuxApp: false,
  isAndroidApp: false,
  isMobileApp: false,
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService }) }));

const settings = vi.hoisted(() => ({ localBooksDir: '/books', libraryBookDetailsPinned: true }));
vi.mock('@/store/settingsStore', () => ({ useSettingsStore: () => ({ settings }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));

const openBook = vi.hoisted(() => vi.fn());
vi.mock('@/app/library/hooks/useOpenBook', () => ({ useOpenBook: () => ({ openBook }) }));
vi.mock('@/app/library/components/BookItem', () => ({
  default: ({ book }: { book: Book }) => <div style={{ width: 80, height: 120 }}>{book.title}</div>,
}));
vi.mock('@/app/library/components/GroupItem', () => ({ default: () => null }));

const { default: BookshelfItem } = await import('@/app/library/components/BookshelfItem');
const { default: RecentShelf } = await import('@/app/library/components/RecentShelf');
const { useSpatialNavigation } = await import('@/app/library/hooks/useSpatialNavigation');
await import('@/styles/globals.css');

const books: Book[] = ['Alpha', 'Beta', 'Gamma'].map((title) => ({
  hash: title.toLowerCase(),
  format: 'EPUB',
  title,
  author: 'Author',
  createdAt: 0,
  updatedAt: 0,
  downloadedAt: 1,
}));

type ShelfProps = { showDetails: (book: Book) => void; isSelectMode: boolean };

const GridItems = ({ showDetails, isSelectMode }: ShelfProps) =>
  books.map((book) => (
    <div key={book.hash} style={{ width: 160 }}>
      <BookshelfItem
        mode='grid'
        item={book}
        coverFit='crop'
        isSelectMode={isSelectMode}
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
      />
    </div>
  ));

const RecentItems = ({ showDetails, isSelectMode }: ShelfProps) => (
  <RecentShelf
    books={books}
    coverFit='crop'
    autoColumns={false}
    fixedColumns={3}
    handleBookUpload={() => {}}
    handleBookDownload={() => {}}
    showBookDetailsModal={showDetails}
    showTimeRemaining={false}
    isSelectMode={isSelectMode}
    selectedBooks={new Set<string>()}
    toggleSelection={() => {}}
    handleSetSelectMode={() => {}}
    transferProgress={{}}
    onOpenBook={openBook}
  />
);

const Library = ({ Shelf, ...props }: ShelfProps & { Shelf: React.FC<ShelfProps> }) => {
  const shelfRef = useRef<HTMLDivElement>(null);
  useSpatialNavigation(shelfRef);
  return (
    <>
      <button type='button'>Search</button>
      <div ref={shelfRef} style={{ display: 'flex' }}>
        <Shelf {...props} />
      </div>
      <aside>
        <button type='button'>Edit Metadata</button>
      </aside>
    </>
  );
};

const item = (title: string) => screen.getByRole('button', { name: title });

describe.each([
  { name: 'library grid', Shelf: GridItems },
  { name: 'recent shelf', Shelf: RecentItems },
])('keyboard focus on a book in the $name (#7908)', ({ Shelf }) => {
  const showDetails = vi.fn();
  const renderLibrary = (isSelectMode = false) =>
    render(<Library Shelf={Shelf} showDetails={showDetails} isSelectMode={isSelectMode} />);

  beforeEach(async () => {
    vi.clearAllMocks();
    settings.libraryBookDetailsPinned = true;
    // Wide enough to pin beside the shelf header
    await page.viewport(1280, 800);
  });
  afterEach(() => cleanup());

  it('shows the book that Tab or an arrow key moves to', async () => {
    renderLibrary();
    item('Search').focus();

    await userEvent.keyboard('{Tab}');
    expect(document.activeElement).toBe(item('Alpha'));
    expect(showDetails).toHaveBeenLastCalledWith(books[0]);
    await userEvent.keyboard('{Tab}');
    expect(showDetails).toHaveBeenLastCalledWith(books[1]);
    await userEvent.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(item('Gamma'));
    expect(showDetails).toHaveBeenLastCalledWith(books[2]);
    await userEvent.keyboard('{ArrowLeft}');
    expect(showDetails).toHaveBeenLastCalledWith(books[1]);
    expect(showDetails).toHaveBeenCalledTimes(4);
    expect(openBook).not.toHaveBeenCalled();
  });

  it('opens the focused book with Enter', async () => {
    renderLibrary();
    item('Search').focus();
    await userEvent.keyboard('{Tab}');

    await userEvent.keyboard('{Enter}');

    expect(openBook).toHaveBeenCalledExactlyOnceWith(books[0]);
  });

  it('shows a clicked book once, through the tap', async () => {
    renderLibrary();

    await userEvent.click(item('Beta'));

    expect(showDetails).toHaveBeenCalledExactlyOnceWith(books[1]);
  });

  it('keeps the panel when Shift+Tab leaves the panel for the shelf', async () => {
    renderLibrary();
    item('Edit Metadata').focus();

    await userEvent.keyboard('{Shift>}{Tab}{/Shift}');

    expect(document.activeElement).toBe(item('Gamma'));
    expect(showDetails).not.toHaveBeenCalled();
  });

  it('leaves the details alone in select mode or when not pinned', async () => {
    renderLibrary(true);
    item('Search').focus();
    await userEvent.keyboard('{Tab}');
    cleanup();
    settings.libraryBookDetailsPinned = false;
    renderLibrary();
    item('Search').focus();
    await userEvent.keyboard('{Tab}');

    expect(showDetails).not.toHaveBeenCalled();
  });
});
