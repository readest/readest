import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render, cleanup, fireEvent, waitFor, screen } from '@testing-library/react';

import { Book } from '@/types/book';
import { BookMetadata } from '@/libs/document';
import BookDetailModal from '@/components/metadata/BookDetailModal';
import { DropdownProvider } from '@/context/DropdownContext';
import { eventDispatcher } from '@/utils/event';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

const { deleteLinkedCalibreBook, moveLinkedCalibreBook, requestStoragePermission } = vi.hoisted(
  () => ({
    deleteLinkedCalibreBook: vi.fn(),
    moveLinkedCalibreBook: vi.fn(),
    requestStoragePermission: vi.fn(),
  }),
);
vi.mock('@/services/calibreLocal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/calibreLocal')>()),
  deleteLinkedCalibreBook,
  moveLinkedCalibreBook,
}));
vi.mock('@/utils/permission', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/permission')>()),
  requestStoragePermission,
}));

const fileMetadata = { title: 'Title from file', author: 'File Author', language: 'en' };

const appSvc = {
  appPlatform: 'web',
  isAndroidApp: false,
  selectDirectory: vi.fn(async () => '/Calibre/New Author'),
  ask: vi.fn(async () => true),
  getBookFileSize: vi.fn(async () => 1024),
  fetchBookDetails: vi.fn(async () => null),
  refreshBookMetadata: vi.fn(async (book: Book) => {
    book.metadata = { ...fileMetadata };
    return true;
  }),
  extractBookCover: vi.fn<(book: Book) => Promise<Blob | null>>(
    async () => new Blob(['png'], { type: 'image/png' }),
  ),
  writeFile: vi.fn(async (_path: string, _base: string, _content: ArrayBuffer) => {}),
  resolveFilePath: vi.fn(async (path: string) => `/cache/${path}`),
  getImageURL: vi.fn(async (path: string) => `asset://${path}`),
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

const linkedLibrary = { calibreLibraryEnabled: false, calibreLibraryFolder: '/Calibre' };
vi.mock('@/store/settingsStore', () => {
  const getState = () => ({
    settings: {
      ...linkedLibrary,
      metadataSeriesCollapsed: true,
      metadataOthersCollapsed: true,
      metadataDescriptionCollapsed: true,
    },
  });
  return { useSettingsStore: Object.assign(getState, { getState }) };
});

vi.mock('@/hooks/useFileSelector', () => ({
  useFileSelector: () => ({ selectFiles: vi.fn() }),
}));

vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (n: number) => n,
  useDefaultIconSize: () => 20,
}));

vi.mock('@/helpers/settings', () => ({ saveSysSettings: vi.fn() }));

// The stats section reads the library store, which imports isTauriAppPlatform.
vi.mock('@/services/environment', () => ({
  isWebAppPlatform: () => false,
  isTauriAppPlatform: () => false,
}));

vi.mock('@/libs/metadata', () => ({ searchMetadata: vi.fn(async () => []) }));

// Render the cover with the same src-resolution as the real <BookCover> so we
// can assert which cover the view actually shows.
vi.mock('@/components/BookCover', () => ({
  __esModule: true,
  default: ({ book }: { book: Book }) => (
    // biome-ignore lint/a11y/useAltText: test mock
    <img data-testid='cover' src={book.metadata?.coverImageUrl || book.coverImageUrl || ''} />
  ),
}));

vi.mock('next/image', () => ({
  __esModule: true,
  // biome-ignore lint/a11y/useAltText: test mock
  default: (props: Record<string, unknown>) => <img {...props} />,
}));

// Chrome we don't exercise — keep imports cheap and side-effect free.
vi.mock('@/components/Dialog', () => ({
  __esModule: true,
  default: ({ children, isOpen }: { children: React.ReactNode; isOpen: boolean }) =>
    isOpen ? <div>{children}</div> : null,
}));
// Expose the confirm callback with the purge flag so we can assert routing
// without driving the real toggle UI (covered by DeleteConfirmAlert.test.tsx).
vi.mock('@/components/DeleteConfirmAlert', () => ({
  __esModule: true,
  default: ({
    showPurgeToggle,
    onConfirm,
  }: {
    showPurgeToggle?: boolean;
    onConfirm: (purgeData: boolean) => void;
  }) => (
    <div data-testid='delete-confirm' data-purge-toggle={String(!!showPurgeToggle)}>
      <button onClick={() => onConfirm(false)}>confirm-keep-data</button>
      <button onClick={() => onConfirm(true)}>confirm-purge-data</button>
    </div>
  ),
}));
vi.mock('@/components/metadata/SourceSelector', () => ({ __esModule: true, default: () => null }));
vi.mock('@/components/Spinner', () => ({ __esModule: true, default: () => null }));

afterEach(() => cleanup());

const makeBook = (): Book =>
  ({
    hash: 'abc123',
    title: 'Old Title',
    author: 'Old Author',
    format: 'EPUB',
    coverImageUrl: 'old-cover',
    primaryLanguage: 'en',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    metadata: {
      title: 'Old Title',
      author: 'Old Author',
      language: 'en',
      coverImageUrl: 'old-cover',
    },
  }) as Book;

it('retries the same Calibre move once after Android storage permission is granted', async () => {
  appSvc.appPlatform = 'tauri';
  appSvc.isAndroidApp = true;
  linkedLibrary.calibreLibraryEnabled = true;
  moveLinkedCalibreBook
    .mockRejectedValueOnce('Permission denied (os error 13)')
    .mockResolvedValueOnce('/Calibre/New Author/Old Title (1)/book.epub');
  requestStoragePermission.mockResolvedValueOnce(true);
  const book = {
    ...makeBook(),
    calibreUuid: 'calibre-book',
    filePath: '/Calibre/Old Author/Old Title (1)/book.epub',
  };
  try {
    render(
      <DropdownProvider>
        <BookDetailModal book={book} isOpen onClose={vi.fn()} />
      </DropdownProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'More Actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move in Calibre library' }));
    await waitFor(() => expect(moveLinkedCalibreBook).toHaveBeenCalledTimes(2));
    expect(requestStoragePermission).toHaveBeenCalledTimes(1);
    expect(appSvc.selectDirectory).toHaveBeenCalledExactlyOnceWith('write');
    for (const [directory, chosenBook, destination, isStillLinked] of moveLinkedCalibreBook.mock
      .calls) {
      expect([directory, chosenBook, destination]).toEqual([
        '/Calibre',
        book,
        '/Calibre/New Author',
      ]);
      expect(isStillLinked()).toBe(true);
    }
  } finally {
    appSvc.appPlatform = 'web';
    appSvc.isAndroidApp = false;
    linkedLibrary.calibreLibraryEnabled = false;
  }
});

it('refreshes metadata from the current book file and saves it through the edit path', async () => {
  const book = { ...makeBook(), tags: ['keep'] };
  const onUpdate = vi.fn();
  render(
    <DropdownProvider>
      <BookDetailModal book={book} isOpen onClose={vi.fn()} handleBookMetadataUpdate={onUpdate} />
    </DropdownProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'More Actions' }));
  const action = await screen.findByRole('menuitem', { name: 'Refresh Metadata' });
  fireEvent.click(action);
  await waitFor(() =>
    expect(onUpdate).toHaveBeenCalledExactlyOnceWith(book, fileMetadata, ['keep']),
  );
  expect(await screen.findByText('Title from file')).toBeTruthy();
  expect(book.metadata?.title).toBe('Old Title');
});

it('keeps a refresh that finishes after switching books out of the new book', async () => {
  let finishRead!: () => void;
  appSvc.refreshBookMetadata.mockImplementationOnce(async (book: Book) => {
    await new Promise<void>((resolve) => {
      finishRead = resolve;
    });
    book.metadata = { ...fileMetadata };
    return true;
  });
  const first = makeBook();
  const second = {
    ...makeBook(),
    hash: 'def456',
    title: 'Second Book',
    metadata: { title: 'Second Book', author: 'Second Author', language: 'en' },
  } as Book;
  const onUpdate = vi.fn();
  const renderModal = (book: Book) => (
    <DropdownProvider>
      <BookDetailModal book={book} isOpen onClose={vi.fn()} handleBookMetadataUpdate={onUpdate} />
    </DropdownProvider>
  );
  const { rerender } = render(renderModal(first));
  fireEvent.click(screen.getByRole('button', { name: 'More Actions' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Refresh Metadata' }));
  await waitFor(() => expect(finishRead).toBeTypeOf('function'));

  rerender(renderModal(second));
  await act(async () => {
    finishRead();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(onUpdate).toHaveBeenCalledExactlyOnceWith(first, fileMetadata, []);
  expect(screen.getByText('Second Book')).toBeTruthy();
  expect(screen.queryByText('Title from file')).toBeNull();
});

describe('Refresh Cover (#8299)', () => {
  const renderWithMenu = (book: Book, onUpdate: (book: Book, meta: BookMetadata) => void) =>
    render(
      <DropdownProvider>
        <BookDetailModal book={book} isOpen onClose={vi.fn()} handleBookMetadataUpdate={onUpdate} />
      </DropdownProvider>,
    );

  const clickRefreshCover = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'More Actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Refresh Cover' }));
  };

  afterEach(() => {
    appSvc.appPlatform = 'web';
    vi.restoreAllMocks();
  });

  it("saves the book file's embedded cover through the cover edit path on web", async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:file-cover');
    const book = { ...makeBook(), tags: ['keep'] };
    const onUpdate = vi.fn();
    renderWithMenu(book, onUpdate);

    await clickRefreshCover();

    await waitFor(() =>
      expect(onUpdate).toHaveBeenCalledExactlyOnceWith(
        book,
        {
          ...book.metadata,
          coverImageUrl: 'blob:file-cover',
          coverImageBlobUrl: 'blob:file-cover',
          coverImageFile: undefined,
        },
        ['keep'],
      ),
    );
    expect(appSvc.extractBookCover).toHaveBeenCalledWith(book);
    await waitFor(() =>
      expect(screen.getByTestId('cover').getAttribute('src')).toBe('blob:file-cover'),
    );
  });

  it('hands the embedded cover over as a cached file on Tauri', async () => {
    appSvc.appPlatform = 'tauri';
    const book = makeBook();
    const onUpdate = vi.fn();
    renderWithMenu(book, onUpdate);

    await clickRefreshCover();

    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    const [filename, base] = appSvc.writeFile.mock.calls[0]!;
    expect(base).toBe('Cache');
    const metadata = onUpdate.mock.calls[0]![1];
    expect(metadata.coverImageFile).toBe(`/cache/${filename}`);
    expect(metadata.coverImageUrl).toBe(`asset:///cache/${filename}`);
    expect(metadata.coverImageBlobUrl).toBeUndefined();
    expect(screen.getByTestId('cover').getAttribute('src')).toBe(`asset:///cache/${filename}`);
  });

  it('keeps the current cover and reports an error when the file has no cover', async () => {
    appSvc.extractBookCover.mockResolvedValueOnce(null);
    const toast = vi.spyOn(eventDispatcher, 'dispatch');
    const onUpdate = vi.fn();
    renderWithMenu(makeBook(), onUpdate);

    await clickRefreshCover();

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith('toast', {
        type: 'error',
        message: 'Failed to refresh cover',
      }),
    );
    expect(onUpdate).not.toHaveBeenCalled();
    expect(screen.getByTestId('cover').getAttribute('src')).toBe('old-cover');
  });

  it('keeps the refreshed cover through a later Edit → Save', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:file-cover');
    // The save clears the cover fields it applied, as saveBookMetadataEdit does on web.
    const onUpdate = vi.fn(async (_book: Book, meta: BookMetadata) => {
      if (meta.coverImageBlobUrl) meta.coverImageUrl = undefined;
      meta.coverImageBlobUrl = undefined;
      meta.coverImageFile = undefined;
    });
    renderWithMenu(makeBook(), onUpdate);
    await waitFor(() => expect(screen.getByTestId('cover').getAttribute('src')).toBe('old-cover'));

    // Remove the cover, then bring the file's cover back.
    fireEvent.click(screen.getByTitle('Edit Metadata'));
    fireEvent.click(await screen.findByTitle('Remove cover image'));
    fireEvent.click(screen.getByText('Save'));
    await clickRefreshCover();
    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(2));

    // Editing anything afterwards must not remove the cover again.
    fireEvent.click(screen.getByTitle('Edit Metadata'));
    fireEvent.click(screen.getByText('Save'));
    expect(onUpdate).toHaveBeenCalledTimes(3);
    expect(onUpdate.mock.calls[2]![1].coverImageUrl).toBeUndefined();
    // Nor show the cover from before the refresh.
    await waitFor(() =>
      expect(screen.getByTestId('cover').getAttribute('src')).toBe('blob:file-cover'),
    );
  });

  it('offers Refresh Cover only once the book has metadata to save it with', async () => {
    renderWithMenu({ ...makeBook(), metadata: undefined }, vi.fn());

    fireEvent.click(screen.getByRole('button', { name: 'More Actions' }));

    await screen.findByRole('menuitem', { name: 'Refresh Metadata' });
    expect(screen.queryByRole('menuitem', { name: 'Refresh Cover' })).toBeNull();
  });
});

describe('BookDetailModal cover refresh after save', () => {
  it('updates the Book Details view cover when the cover is edited and saved', async () => {
    const book = makeBook();
    const onUpdate = vi.fn();
    render(
      <BookDetailModal book={book} isOpen onClose={vi.fn()} handleBookMetadataUpdate={onUpdate} />,
    );

    // The view initially shows the original cover.
    await waitFor(() => expect(screen.getByTestId('cover').getAttribute('src')).toBe('old-cover'));

    // Edit → remove the cover → save.
    fireEvent.click(screen.getByTitle('Edit Metadata'));
    fireEvent.click(await screen.findByTitle('Remove cover image'));
    fireEvent.click(screen.getByText('Save'));

    expect(onUpdate).toHaveBeenCalledTimes(1);

    // The details view must reflect the saved cover change without needing the
    // modal to be reopened (the bug: it kept showing the stale `book` prop).
    await waitFor(() => {
      expect(screen.getByTestId('cover').getAttribute('src')).not.toBe('old-cover');
    });
    expect(screen.getByTestId('cover').getAttribute('src')).toBe('_blank');
  });
});

describe('BookDetailModal purge-on-delete routing', () => {
  const calibreBook = {
    ...makeBook(),
    filePath: '/Calibre/Author/Book (1)/Book.epub',
    calibreUuid: '12345678-1234-1234-1234-123456789abc',
  };
  const renderModal = (
    handlers: { handleBookDelete: () => void; handleBookPurge: () => void },
    book = makeBook(),
  ) =>
    render(
      <DropdownProvider>
        <BookDetailModal
          book={book}
          isOpen
          onClose={vi.fn()}
          handleBookDelete={handlers.handleBookDelete}
          handleBookDeleteCloudBackup={vi.fn()}
          handleBookDeleteLocalCopy={vi.fn()}
          handleBookPurge={handlers.handleBookPurge}
        />
      </DropdownProvider>,
    );

  const openStandardDelete = (container: HTMLElement) => {
    fireEvent.click(container.querySelector('button[aria-label="Delete Book Options"]')!);
    fireEvent.click(screen.getByText('Remove from Cloud & Device'));
  };

  it('shows the purge toggle on the standard delete and routes to purge when enabled', () => {
    const handleBookDelete = vi.fn();
    const handleBookPurge = vi.fn();
    const { container } = renderModal({ handleBookDelete, handleBookPurge });

    openStandardDelete(container);
    expect(screen.getByTestId('delete-confirm').getAttribute('data-purge-toggle')).toBe('true');

    fireEvent.click(screen.getByText('confirm-purge-data'));
    expect(handleBookPurge).toHaveBeenCalledTimes(1);
    expect(handleBookDelete).not.toHaveBeenCalled();
  });

  it('routes the standard delete to a plain delete when the toggle is off', () => {
    const handleBookDelete = vi.fn();
    const handleBookPurge = vi.fn();
    const { container } = renderModal({ handleBookDelete, handleBookPurge });

    openStandardDelete(container);
    fireEvent.click(screen.getByText('confirm-keep-data'));
    expect(handleBookDelete).toHaveBeenCalledTimes(1);
    expect(handleBookPurge).not.toHaveBeenCalled();
  });

  describe('linked Calibre source', () => {
    afterEach(() => {
      appSvc.appPlatform = 'web';
      linkedLibrary.calibreLibraryEnabled = false;
      deleteLinkedCalibreBook.mockReset();
      appSvc.ask.mockClear();
    });

    const renderLinked = () => {
      appSvc.appPlatform = 'tauri';
      linkedLibrary.calibreLibraryEnabled = true;
      const handlers = { handleBookDelete: vi.fn(), handleBookPurge: vi.fn() };
      return { handlers, ...renderModal(handlers, calibreBook) };
    };

    it.each([false, true])('keeps standard Delete out of Calibre (purge=%s)', (purge) => {
      const { container, handlers } = renderLinked();
      openStandardDelete(container);
      fireEvent.click(screen.getByText(purge ? 'confirm-purge-data' : 'confirm-keep-data'));
      expect(purge ? handlers.handleBookPurge : handlers.handleBookDelete).toHaveBeenCalledOnce();
      expect(deleteLinkedCalibreBook).not.toHaveBeenCalled();
    });

    it.each([
      true,
      false,
    ])('keeps Calibre trash out of Readest deletion (native success=%s)', async (success) => {
      const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
      deleteLinkedCalibreBook.mockImplementationOnce(async (_app, _folder, _book, confirm) => {
        await confirm();
        if (!success) throw new Error('fixture write failed');
        return true;
      });
      const { handlers } = renderLinked();
      fireEvent.click(await screen.findByRole('button', { name: 'More Actions' }));
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Move to Calibre trash' }));
      await waitFor(() => expect(deleteLinkedCalibreBook).toHaveBeenCalledOnce());
      expect(deleteLinkedCalibreBook.mock.calls[0]).toHaveLength(5);
      expect(appSvc.ask).toHaveBeenCalledOnce();
      expect(handlers.handleBookDelete).not.toHaveBeenCalled();
      expect(handlers.handleBookPurge).not.toHaveBeenCalled();
      if (!success) {
        await waitFor(() =>
          expect(dispatch).toHaveBeenCalledWith(
            'toast',
            expect.objectContaining({ type: 'error', message: 'fixture write failed' }),
          ),
        );
      }
      dispatch.mockRestore();
    });
  });
});

it('closes the ordinary metadata editor without waiting for persistence', async () => {
  let finishSave!: () => void;
  const onUpdate = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finishSave = resolve;
      }),
  );
  render(
    <DropdownProvider>
      <BookDetailModal
        book={makeBook()}
        isOpen
        onClose={vi.fn()}
        handleBookMetadataUpdate={onUpdate}
      />
    </DropdownProvider>,
  );

  fireEvent.click(await screen.findByTitle('Edit Metadata'));
  fireEvent.change(screen.getByPlaceholderText('Enter book title'), {
    target: { value: 'New local title' },
  });
  fireEvent.click(screen.getByText('Save'));

  try {
    expect(screen.queryByPlaceholderText('Enter book title')).toBeNull();
    expect(screen.getByText('New local title')).toBeTruthy();
  } finally {
    await act(async () => finishSave());
  }
});
