// @vitest-environment happy-dom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { Book, BooksGroup } from '@/types/book';
import type { BookshelfDefinition } from '@/types/bookshelf';
import type { ShelfSection } from '@/app/library/components/BookshelfStream';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useTransferStore } from '@/store/transferStore';
import { DEFAULT_SYSTEM_SETTINGS } from '@/services/constants';
import type { SystemSettings } from '@/types/settings';
import Bookshelf from '@/app/library/components/Bookshelf';

// Background work (uploads, cover thumbnails, sync) writes to the library and
// transfer stores many times a second. A write that changes nothing on the
// shelf must not re-render the shelf: each render redraws every visible card,
// which is what made scrolling stutter while it ran (#8489).

const mocks = vi.hoisted(() => ({
  renders: new Map<string, number>(),
  params: new URLSearchParams(),
  router: { push: () => {}, replace: () => {} },
  env: { envConfig: {}, appService: null },
  translate: (s: string) => s,
  durations: {},
}));
vi.mock('@/app/library/components/BookshelfDragDrop', () => ({
  BookshelfDragDrop: ({ children }: { children: React.ReactNode }) => children,
  BookshelfDragItem: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('next/navigation', () => ({
  useRouter: () => mocks.router,
  useSearchParams: () => mocks.params,
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => mocks.env }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => mocks.translate }));
vi.mock('@/hooks/useMedianPageDurationSecs', () => ({
  useMedianPageDurationsSecs: () => mocks.durations,
}));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (n: number) => n }));
vi.mock('@/app/library/hooks/useSpatialNavigation', () => ({ useSpatialNavigation: () => {} }));
vi.mock('@/app/library/hooks/useOpenBook', () => ({ useOpenBook: () => ({ openBook: vi.fn() }) }));
vi.mock('overlayscrollbars-react', () => ({
  useOverlayScrollbars: () => [() => {}, () => undefined],
}));
vi.mock('@/app/library/components/ShareBookDialog', () => ({ default: () => null }));
vi.mock('@/app/library/components/SelectModeActions', () => ({ default: () => null }));
vi.mock('@/app/library/components/BookshelfItem', () => ({
  default: ({
    item,
    transferProgress,
  }: {
    item: Book | BooksGroup;
    transferProgress: number | null;
  }) => {
    const id = 'hash' in item ? item.hash : item.id;
    mocks.renders.set(id, (mocks.renders.get(id) ?? 0) + 1);
    return <div data-testid={`card-${id}`} data-progress={transferProgress ?? ''} />;
  },
}));
vi.mock('@/app/library/components/BookshelfStream', () => ({
  default: ({
    sections,
    renderItem,
  }: {
    sections: ShelfSection[];
    renderItem: (
      item: Book | BooksGroup,
      layout: 'list' | 'grid',
      shelf: BookshelfDefinition,
    ) => React.ReactNode;
  }) =>
    sections.flatMap((s) =>
      s.items.map((item) => (
        <React.Fragment key={`${s.definition.id}-${'hash' in item ? item.hash : item.id}`}>
          {renderItem(item, 'grid', s.definition)}
        </React.Fragment>
      )),
    ),
}));

const books: Book[] = Array.from({ length: 12 }, (_, index) => ({
  hash: `${index}`,
  title: `Book ${index}`,
  author: 'Writer',
  format: 'EPUB',
  createdAt: index,
  updatedAt: index,
}));
const noop = () => {};
const props = {
  libraryBooks: books,
  isSelectMode: false,
  isSelectAll: false,
  isSelectNone: false,
  onScrollerRef: noop,
  handleImportBooks: noop,
  handleBookDownload: async () => true,
  handleBookUpload: async () => true,
  handleBookDelete: async () => true,
  handleBookPurge: async () => true,
  handleBookDeleteLocalCopy: async () => true,
  handleSetSelectMode: noop,
  handleShowDetailsBook: noop,
  handleLibraryNavigation: noop,
  handlePushLibrary: async () => {},
  booksTransferProgress: {},
  contentSearch: null,
  onSearchContents: noop,
};
const totalRenders = () => [...mocks.renders.values()].reduce((sum, n) => sum + n, 0);
const startTransfer = (hash: string, type: 'upload' | 'download') => {
  const id = useTransferStore.getState().addTransfer(hash, `Book ${hash}`, type);
  act(() => useTransferStore.getState().setTransferStatus(id, 'in_progress'));
  return id;
};
// One act per write: in the app each lands in its own task and renders alone.
const tick = (id: string, from: number, to: number) => {
  for (let p = from; p <= to; p += 1) {
    act(() =>
      useTransferStore.getState().updateTransferProgress(id, p, p * 1000, 100_000, 5000 + p),
    );
  }
};

beforeEach(() => {
  mocks.renders.clear();
  useTransferStore.setState({ transfers: {}, isQueuePaused: false, activeCount: 0 });
  useSettingsStore.setState({
    settings: {
      ...(DEFAULT_SYSTEM_SETTINGS as SystemSettings),
      libraryGroupBy: 'none',
      libraryRecentShelfEnabled: false,
    },
  });
  useLibraryStore.getState().setLibrary(books);
  useLibraryStore.setState({ selectedBooks: new Set(), isSyncing: false, syncProgress: 0 });
});
afterEach(cleanup);

describe('bookshelf during background work (#8489)', () => {
  it('does not re-render the shelf while a book uploads', () => {
    const id = startTransfer('3', 'upload');
    render(<Bookshelf {...props} />);
    const before = totalRenders();
    tick(id, 1, 40);
    expect(totalRenders() - before).toBe(0);
  });

  it('does not re-render the shelf when cover thumbnails arrive', () => {
    render(<Bookshelf {...props} />);
    const before = totalRenders();
    for (const book of books) {
      act(() =>
        useLibraryStore.getState().setBookCoverThumbnail(book.hash, null, `thumb://${book.hash}`),
      );
    }
    expect(useLibraryStore.getState().coverThumbnails.size).toBe(books.length);
    expect(totalRenders() - before).toBe(0);
  });

  it('does not re-render the shelf on sync progress', () => {
    render(<Bookshelf {...props} />);
    const before = totalRenders();
    act(() => useLibraryStore.getState().setIsSyncing(true));
    for (let i = 1; i <= 10; i += 1) act(() => useLibraryStore.getState().setSyncProgress(i / 10));
    act(() => useLibraryStore.getState().setIsSyncing(false));
    expect(totalRenders() - before).toBe(0);
  });

  it('does not re-render the shelf while a book downloads (its card reads its own progress)', () => {
    const id = startTransfer('5', 'download');
    render(<Bookshelf {...props} />);
    const before = totalRenders();
    tick(id, 1, 30);
    act(() => useTransferStore.getState().setTransferStatus(id, 'completed'));
    expect(totalRenders() - before).toBe(0);
  });

  it("passes a direct download's progress to its card", () => {
    render(<Bookshelf {...props} booksTransferProgress={{ '5': 40 }} />);
    expect(screen.getByTestId('card-5').getAttribute('data-progress')).toBe('40');
    expect(screen.getByTestId('card-4').getAttribute('data-progress')).toBe('');
  });
});
