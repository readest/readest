import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, render, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';

import { Book } from '@/types/book';
import BookDetailModal from '@/components/metadata/BookDetailModal';
import BookDetailSidebar from '@/components/metadata/BookDetailSidebar';
import { DropdownProvider } from '@/context/DropdownContext';
import { useLibraryStore } from '@/store/libraryStore';

/**
 * #7908: Book Details pins into a sidebar beside the library shelf. The
 * sidebar stays while the reader taps from book to book, so it must never
 * carry one book's edit or delete over to the next.
 */

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

const appSvc = {
  appPlatform: 'web',
  getBookFileSize: vi.fn(async () => 1024),
  fetchBookDetails: vi.fn(async () => null),
};

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: { getAppService: async () => appSvc }, appService: appSvc }),
}));

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1' } }),
}));

vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ safeAreaInsets: { top: 0, bottom: 0, left: 0, right: 0 } }),
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: {
      metadataSeriesCollapsed: true,
      metadataOthersCollapsed: true,
      metadataDescriptionCollapsed: true,
      metadataStatsCollapsed: true,
    },
  }),
}));

vi.mock('@/hooks/useFileSelector', () => ({
  useFileSelector: () => ({ selectFiles: vi.fn() }),
}));

vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (n: number) => n,
  useDefaultIconSize: () => 20,
}));

vi.mock('@/helpers/settings', () => ({ saveSysSettings: vi.fn() }));
vi.mock('@/services/environment', () => ({
  isWebAppPlatform: () => false,
  isTauriAppPlatform: () => false,
}));
vi.mock('@/libs/metadata', () => ({ searchMetadata: vi.fn(async () => []) }));
vi.mock('@/components/BookCover', () => ({ __esModule: true, default: () => null }));

vi.mock('@/components/Dialog', () => ({
  __esModule: true,
  default: ({
    children,
    header,
    isOpen,
  }: {
    children: React.ReactNode;
    header?: React.ReactNode;
    isOpen: boolean;
  }) =>
    isOpen ? (
      <div data-testid='dialog'>
        {header}
        {children}
      </div>
    ) : null,
}));
vi.mock('@/components/DeleteConfirmAlert', () => ({
  __esModule: true,
  default: ({ onConfirm }: { onConfirm: (purgeData: boolean) => void }) => (
    <button data-testid='delete-confirm' onClick={() => onConfirm(false)}>
      confirm-delete
    </button>
  ),
}));
vi.mock('@/components/metadata/SourceSelector', () => ({ __esModule: true, default: () => null }));
vi.mock('@/components/Spinner', () => ({ __esModule: true, default: () => null }));

afterEach(() => cleanup());

const makeBook = (hash: string, title: string): Book =>
  ({
    hash,
    title,
    author: 'Author',
    format: 'EPUB',
    primaryLanguage: 'en',
    createdAt: 0,
    updatedAt: 0,
    downloadedAt: 1,
    metadata: { title, author: 'Author', language: 'en' },
  }) as Book;

const bookA = makeBook('aaa', 'Book A');
const bookB = makeBook('bbb', 'Book B');

// The shelf the sidebar's books come from.
beforeEach(() => useLibraryStore.setState({ library: [bookA, bookB] }));

const renderSidebar = (
  book: Book | null,
  props: Partial<React.ComponentProps<typeof BookDetailSidebar>> = {},
) => {
  const allProps = {
    onClose: vi.fn(),
    onTogglePin: vi.fn(),
    handleBookDelete: vi.fn(),
    handleBookUpload: vi.fn(),
    handleBookMetadataUpdate: vi.fn(),
    ...props,
  };
  const ui = (b: Book | null) => (
    <DropdownProvider>
      <BookDetailSidebar book={b} {...allProps} />
    </DropdownProvider>
  );
  const result = render(ui(book));
  return { ...result, props: allProps, showBook: (b: Book | null) => result.rerender(ui(b)) };
};

const openDelete = (container: HTMLElement) => {
  fireEvent.click(container.querySelector('button[aria-label="Delete Book Options"]')!);
  fireEvent.click(screen.getByText('Remove from Cloud & Device'));
};

describe('pinned Book Details sidebar (#7908)', () => {
  it('asks for a book while none is shown and unpins from its header', () => {
    const { props } = renderSidebar(null);

    expect(screen.getByText('Book Details')).toBeTruthy();
    expect(screen.getByText('Select a book to see its details')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Unpin Book Details' }));
    expect(props.onTogglePin).toHaveBeenCalledTimes(1);
  });

  it('shows the book beside the shelf rather than in a dialog', async () => {
    renderSidebar(bookA);

    expect(await screen.findByText('Book A')).toBeTruthy();
    expect(screen.queryByTestId('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Unpin Book Details' })).toBeTruthy();
  });

  it('drops a delete confirmation when another book is shown', async () => {
    const { container, props, showBook } = renderSidebar(bookA);
    openDelete(container);
    expect(screen.getByTestId('delete-confirm')).toBeTruthy();

    showBook(bookB);

    expect(await screen.findByText('Book B')).toBeTruthy();
    expect(screen.queryByTestId('delete-confirm')).toBeNull();
    expect(props.handleBookDelete).not.toHaveBeenCalled();
  });

  it('leaves edit mode when another book is shown', async () => {
    const { showBook } = renderSidebar(bookA);
    fireEvent.click(await screen.findByTitle('Edit Metadata'));
    expect(screen.getByText('Edit Metadata')).toBeTruthy();

    showBook(bookB);

    expect(await screen.findByText('Book B')).toBeTruthy();
    expect(screen.queryByText('Save')).toBeNull();
  });

  it('keeps the details shown after an upload', async () => {
    const { props } = renderSidebar(bookA);

    fireEvent.click(await screen.findByTitle('Upload to Cloud'));

    expect(props.handleBookUpload).toHaveBeenCalledExactlyOnceWith(bookA);
    expect(props.onClose).not.toHaveBeenCalled();
    expect(screen.getByText('Book A')).toBeTruthy();
  });

  it('lets go of a book deleted from the shelf', async () => {
    renderSidebar(bookA);
    await screen.findByText('Book A');

    act(() => useLibraryStore.setState({ library: [{ ...bookA, deletedAt: 1 }, bookB] }));

    expect(screen.getByText('Select a book to see its details')).toBeTruthy();
    expect(screen.queryByText('Book A')).toBeNull();
  });

  it('clears the details once the book is deleted', async () => {
    const { container, props } = renderSidebar(bookA);
    await screen.findByText('Book A');

    openDelete(container);
    fireEvent.click(screen.getByTestId('delete-confirm'));

    expect(props.handleBookDelete).toHaveBeenCalledExactlyOnceWith(bookA);
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });
});

describe('Book Details dialog pin (#7908)', () => {
  it('pins from the dialog header', async () => {
    const onTogglePin = vi.fn();
    render(
      <DropdownProvider>
        <BookDetailModal book={bookA} isOpen onClose={vi.fn()} onTogglePin={onTogglePin} />
      </DropdownProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Pin Book Details' }));
    expect(onTogglePin).toHaveBeenCalledTimes(1);
  });

  it('has no pin where the caller offers none', async () => {
    render(
      <DropdownProvider>
        <BookDetailModal book={bookA} isOpen onClose={vi.fn()} />
      </DropdownProvider>,
    );

    await waitFor(() => expect(appSvc.getBookFileSize).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Pin Book Details' })).toBeNull();
  });
});
