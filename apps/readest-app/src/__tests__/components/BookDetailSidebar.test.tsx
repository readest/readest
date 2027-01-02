import React, { useState } from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, render, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';

import { Book } from '@/types/book';
import BookDetailModal from '@/components/metadata/BookDetailModal';
import BookDetails from '@/components/metadata/BookDetails';
import BookDetailSidebar from '@/components/metadata/BookDetailSidebar';
import { saveSysSettings } from '@/helpers/settings';
import { DropdownProvider } from '@/context/DropdownContext';
import { useLibraryStore } from '@/store/libraryStore';

/**
 * #7908: Book Details pins into a sidebar beside the library shelf. The
 * sidebar stays while the reader taps from book to book, so it must never
 * carry one book's edit or delete over to the next.
 */

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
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
      libraryBookDetailsWidth: 480,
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
vi.mock('@/services/remoteBookSize', () => ({ getRemoteBookSize: async () => null }));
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

// The sidebar's panel the pinned details render into.
let panel: HTMLDivElement;
beforeEach(() => {
  panel = document.createElement('div');
  document.body.appendChild(panel);
});
afterEach(() => {
  cleanup();
  panel.remove();
});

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

// The library the sidebar's books come from, and the shelf it is showing.
beforeEach(() => useLibraryStore.setState({ library: [bookA, bookB], currentBookshelf: [] }));

const renderSidebar = (
  book: Book | null,
  props: Partial<React.ComponentProps<typeof BookDetails>> = {},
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
      <BookDetails book={b} isPinned panel={panel} {...allProps} />
    </DropdownProvider>
  );
  const result = render(ui(book));
  return { ...result, props: allProps, showBook: (b: Book | null) => result.rerender(ui(b)) };
};

const openDelete = () => {
  fireEvent.click(document.querySelector('button[aria-label="Delete Book Options"]')!);
  fireEvent.click(screen.getByText('Remove from Cloud & Device'));
};

describe('pinned Book Details sidebar (#7908)', () => {
  it('asks for a book while the shelf is empty and unpins from its header', () => {
    const { props } = renderSidebar(null);

    expect(screen.getByText('Book Details')).toBeTruthy();
    expect(screen.getByText('Select a book to see its details')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Unpin Book Details' }));
    expect(props.onTogglePin).toHaveBeenCalledTimes(1);
  });

  it("shows the shelf's first book while no book is picked", async () => {
    useLibraryStore.setState({ currentBookshelf: [bookB, bookA] });
    renderSidebar(null);

    expect(await screen.findByText('Book B')).toBeTruthy();
    expect(screen.queryByText('Select a book to see its details')).toBeNull();
  });

  it('follows the shelf to its first book while no book is picked', async () => {
    useLibraryStore.setState({ currentBookshelf: [bookB, bookA] });
    renderSidebar(null);
    await screen.findByText('Book B');

    act(() => useLibraryStore.setState({ currentBookshelf: [bookA] }));

    expect(await screen.findByText('Book A')).toBeTruthy();
    expect(screen.queryByText('Book B')).toBeNull();
  });

  it('shows the book beside the shelf rather than in a dialog', async () => {
    renderSidebar(bookA);

    expect(await screen.findByText('Book A')).toBeTruthy();
    expect(screen.queryByTestId('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Unpin Book Details' })).toBeTruthy();
  });

  it('drops a delete confirmation when another book is shown', async () => {
    const { props, showBook } = renderSidebar(bookA);
    openDelete();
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

  it("goes back to the shelf's first book when the shown one is deleted from the shelf", async () => {
    useLibraryStore.setState({ currentBookshelf: [bookA, bookB] });
    renderSidebar(bookA);
    await screen.findByText('Book A');

    act(() =>
      useLibraryStore.setState({
        library: [{ ...bookA, deletedAt: 1 }, bookB],
        currentBookshelf: [bookB],
      }),
    );

    expect(await screen.findByText('Book B')).toBeTruthy();
    expect(screen.queryByText('Book A')).toBeNull();
  });

  it('deletes the book and leaves the panel to the shelf', async () => {
    const { props } = renderSidebar(bookA);
    await screen.findByText('Book A');

    openDelete();
    fireEvent.click(screen.getByTestId('delete-confirm'));

    expect(props.handleBookDelete).toHaveBeenCalledExactlyOnceWith(bookA);
    expect(screen.queryByTestId('delete-confirm')).toBeNull();
    // once off the shelf, the shelf's first book takes its place (above)
  });

  it('keeps a book its local copy is removed from, with its metadata', async () => {
    const handleBookDeleteLocalCopy = vi.fn(async () => {
      appSvc.getBookFileSize.mockResolvedValue(null as unknown as number);
    });
    renderSidebar(bookA, { handleBookDeleteLocalCopy });
    await screen.findByTitle('Edit Metadata');
    const sizeReads = appSvc.getBookFileSize.mock.calls.length;

    fireEvent.click(document.querySelector('button[aria-label="Delete Book Options"]')!);
    fireEvent.click(screen.getByText('Remove from Device Only'));
    fireEvent.click(screen.getByTestId('delete-confirm'));

    expect(handleBookDeleteLocalCopy).toHaveBeenCalledExactlyOnceWith(bookA);
    // still shown, still editable, and the file size read again
    await waitFor(() => expect(appSvc.getBookFileSize.mock.calls.length).toBe(sizeReads + 1));
    expect(screen.getByText('Book A')).toBeTruthy();
    expect(screen.getByTitle('Edit Metadata')).toBeTruthy();
    appSvc.getBookFileSize.mockResolvedValue(1024);
  });

  it('reads the file again after a download, for Export and Share', async () => {
    appSvc.getBookFileSize.mockResolvedValue(null as unknown as number);
    const handleBookDownload = vi.fn(async () => {
      appSvc.getBookFileSize.mockResolvedValue(1024);
    });
    renderSidebar({ ...bookA, uploadedAt: 1 }, { handleBookDownload });
    fireEvent.click(await screen.findByTitle('Download from Cloud'));
    const sizeReads = appSvc.getBookFileSize.mock.calls.length;

    expect(handleBookDownload).toHaveBeenCalledOnce();
    await waitFor(() => expect(appSvc.getBookFileSize.mock.calls.length).toBe(sizeReads + 1));
    expect(screen.getByText('Book A')).toBeTruthy();
    appSvc.getBookFileSize.mockResolvedValue(1024);
  });
});

describe('pinning Book Details while editing (#7908)', () => {
  // As the library page does: unpinning hides the details unless an edit is
  // kept, and an edit picks the book it began on.
  const Harness = ({ initial = { pinned: false, book: bookA as Book | null } }) => {
    const [pinned, setPinned] = useState(initial.pinned);
    const [book, setBook] = useState<Book | null>(initial.book);
    return (
      <DropdownProvider>
        <BookDetails
          book={book}
          isPinned={pinned}
          panel={panel}
          onClose={() => setBook(null)}
          onTogglePin={(keep) => {
            if (pinned) setBook(keep ?? null);
            setPinned(!pinned);
          }}
          onEditMetadata={setBook}
          handleBookMetadataUpdate={vi.fn()}
        />
        {/* the window narrows past the width Book Details pins at */}
        <button type='button' onClick={() => setPinned(false)}>
          Narrow the window
        </button>
      </DropdownProvider>
    );
  };

  it("keeps an edit of the shelf's first book when the window gets too narrow to pin", async () => {
    useLibraryStore.setState({ library: [bookA, bookB], currentBookshelf: [bookA, bookB] });
    render(<Harness initial={{ pinned: true, book: null }} />);
    fireEvent.click(await screen.findByTitle('Edit Metadata'));
    fireEvent.change(screen.getByDisplayValue('Book A'), { target: { value: 'Book A, revised' } });

    fireEvent.click(screen.getByRole('button', { name: 'Narrow the window' }));

    expect(screen.getByTestId('dialog')).toBeTruthy();
    expect(screen.getByDisplayValue('Book A, revised')).toBeTruthy();
  });

  it('keeps an edit in progress when pinned and unpinned', async () => {
    render(<Harness />);
    fireEvent.click(await screen.findByTitle('Edit Metadata'));
    fireEvent.change(screen.getByDisplayValue('Book A'), { target: { value: 'Book A, revised' } });

    fireEvent.click(screen.getByRole('button', { name: 'Pin Book Details' }));

    expect(screen.queryByTestId('dialog')).toBeNull();
    expect(panel.querySelector('input[value="Book A, revised"]')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Unpin Book Details' }));

    expect(screen.getByTestId('dialog')).toBeTruthy();
    expect(screen.getByDisplayValue('Book A, revised')).toBeTruthy();
  });

  it('unpins the details view without keeping the book on screen', async () => {
    const onTogglePin = vi.fn();
    renderSidebar(bookA, { onTogglePin });
    await screen.findByText('Book A');

    fireEvent.click(screen.getByRole('button', { name: 'Unpin Book Details' }));

    expect(onTogglePin).toHaveBeenCalledOnce();
    expect(onTogglePin.mock.calls[0]![0]).toBeUndefined();
  });
});

describe('resizing the pinned Book Details (#7908)', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
    vi.mocked(saveSysSettings).mockClear();
  });

  it('resizes from its edge between its minimum and the room the shelf header needs', () => {
    render(<BookDetailSidebar panelRef={vi.fn()} />);
    const edge = screen.getByRole('slider', { name: 'Resize Book Details' });
    expect(edge.getAttribute('aria-valuenow')).toBe('480');

    for (let i = 0; i < 30; i++) fireEvent.keyDown(edge, { key: 'ArrowLeft' });
    // 1280px window less the 440px the shelf keeps for its header.
    expect(edge.getAttribute('aria-valuenow')).toBe('840');

    for (let i = 0; i < 30; i++) fireEvent.keyDown(edge, { key: 'ArrowRight' });
    expect(edge.getAttribute('aria-valuenow')).toBe('400');
    expect(saveSysSettings).toHaveBeenLastCalledWith(
      expect.anything(),
      'libraryBookDetailsWidth',
      400,
    );
  });

  // A touch the system takes away (an edge swipe, a call) decides nothing.
  it('goes back to its width, unsaved, when a touch resize is cancelled', () => {
    const touch = (type: string, x: number) =>
      Object.assign(new Event(type, { bubbles: true }), {
        touches: type === 'touchmove' ? [{ clientX: x, clientY: 100 }] : [],
        changedTouches: [{ clientX: x, clientY: 100 }],
      });
    render(<BookDetailSidebar panelRef={vi.fn()} />);
    const edge = screen.getByRole('slider', { name: 'Resize Book Details' });

    fireEvent.touchStart(edge, { touches: [{ clientX: 800, clientY: 100 }] });
    act(() => void window.dispatchEvent(touch('touchmove', 700)));
    expect(edge.getAttribute('aria-valuenow')).toBe('580');
    act(() => void window.dispatchEvent(touch('touchcancel', 700)));

    expect(edge.getAttribute('aria-valuenow')).toBe('480');
    expect(saveSysSettings).not.toHaveBeenCalled();

    // a resize let go of is kept
    fireEvent.touchStart(edge, { touches: [{ clientX: 800, clientY: 100 }] });
    act(() => void window.dispatchEvent(touch('touchmove', 700)));
    act(() => void window.dispatchEvent(touch('touchend', 700)));
    expect(edge.getAttribute('aria-valuenow')).toBe('580');
    expect(saveSysSettings).toHaveBeenLastCalledWith(
      expect.anything(),
      'libraryBookDetailsWidth',
      580,
    );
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
