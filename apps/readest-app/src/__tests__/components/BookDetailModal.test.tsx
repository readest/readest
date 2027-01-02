import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, render, cleanup, fireEvent, waitFor, screen } from '@testing-library/react';

import { Book } from '@/types/book';
import { BookMetadata } from '@/libs/document';
import BookDetailModal from '@/components/metadata/BookDetailModal';
import { DropdownProvider } from '@/context/DropdownContext';
import { eventDispatcher } from '@/utils/event';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

const fileMetadata = { title: 'Title from file', author: 'File Author', language: 'en' };

const appSvc = {
  appPlatform: 'web',
  getBookFileSize: vi.fn(async (): Promise<number | null> => 1024),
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
  exportBook: vi.fn(async (_book: Book) => true),
};

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: { getAppService: async () => appSvc }, appService: appSvc }),
}));

const auth = vi.hoisted(() => ({ user: { id: 'u1' } as { id: string } | null }));
const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => auth,
}));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ safeAreaInsets: { top: 0, bottom: 0, left: 0, right: 0 } }),
}));

const baseSettings = {
  metadataSeriesCollapsed: true,
  metadataOthersCollapsed: true,
  metadataDescriptionCollapsed: true,
};
const settingsState = vi.hoisted(() => ({ settings: {} as Record<string, unknown> }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => settingsState,
}));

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

const getRemoteBookSize = vi.hoisted(() =>
  vi.fn(async (_env: unknown, _book: Book, _isSignedIn: boolean): Promise<number | null> => null),
);
vi.mock('@/services/remoteBookSize', () => ({ getRemoteBookSize }));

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
vi.mock('@/components/Spinner', () => ({
  __esModule: true,
  default: ({ loading }: { loading: boolean }) => (loading ? <div data-testid='spinner' /> : null),
}));

settingsState.settings = baseSettings;
afterEach(() => {
  cleanup();
  auth.user = { id: 'u1' };
  router.push.mockClear();
  settingsState.settings = baseSettings;
  vi.unstubAllEnvs();
});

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

describe('File Size (#10327)', () => {
  const modal = (book: Book) => (
    <DropdownProvider>
      <BookDetailModal book={book} isOpen onClose={vi.fn()} />
    </DropdownProvider>
  );
  beforeEach(() => {
    settingsState.settings = { ...baseSettings, metadataOthersCollapsed: false };
  });
  const shown = () => screen.getByText('File Size').parentElement?.textContent ?? '';

  it('shows the size on the server of a book that is not on this device', async () => {
    appSvc.getBookFileSize.mockResolvedValueOnce(null);
    getRemoteBookSize.mockResolvedValueOnce(5 * 1024 * 1024);
    const book = makeBook();
    render(modal(book));
    await waitFor(() => expect(shown()).toContain('5 MB'));
    expect(getRemoteBookSize).toHaveBeenCalledWith(expect.anything(), book, true);
    // There is no file here to share.
    expect(screen.queryByRole('button', { name: 'Share Book' })).toBeNull();
  });

  it('asks no server about a book that is on this device', async () => {
    getRemoteBookSize.mockClear();
    render(modal(makeBook()));
    await waitFor(() => expect(shown()).toContain('1 kB'));
    expect(getRemoteBookSize).not.toHaveBeenCalled();
  });

  it('keeps a slow answer out of the next book', async () => {
    let answer!: (size: number) => void;
    appSvc.getBookFileSize.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    getRemoteBookSize.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const { rerender } = render(modal(makeBook()));
    await waitFor(() => expect(answer).toBeTypeOf('function'));
    rerender(modal({ ...makeBook(), hash: 'def456' }));
    await act(async () => answer(5 * 1024 * 1024));
    expect(shown()).toContain('Unknown');
  });
});

describe('Refresh Cover (#8299)', () => {
  const renderWithMenu = (book: Book, onUpdate: (book: Book, meta: BookMetadata) => void) =>
    render(
      <DropdownProvider>
        <BookDetailModal book={book} isOpen onClose={vi.fn()} handleBookMetadataUpdate={onUpdate} />
      </DropdownProvider>,
    );

  const clickRefreshCover = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'More Actions' }));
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
    expect(screen.getByTestId('cover').getAttribute('src')).toBe('blob:file-cover');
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
    expect(screen.getByTestId('cover').getAttribute('src')).toBe('blob:file-cover');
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
  const renderModal = (handlers: { handleBookDelete: () => void; handleBookPurge: () => void }) =>
    render(
      <DropdownProvider>
        <BookDetailModal
          book={makeBook()}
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
});

// On a phone the card has no Upload button (#8822), so Book Details is the way
// to upload, and it keeps the card's sign-in route for a signed-out user.
describe('Upload to Cloud', () => {
  const renderUpload = (onUpload: (book: Book) => void) => {
    render(
      <DropdownProvider>
        <BookDetailModal
          book={{ ...makeBook(), downloadedAt: Date.now() }}
          isOpen
          onClose={vi.fn()}
          handleBookUpload={onUpload}
        />
      </DropdownProvider>,
    );
    fireEvent.click(screen.getByTitle('Upload to Cloud'));
  };

  it('sends a signed-out user to sign in instead of queuing an upload', () => {
    auth.user = null;
    const onUpload = vi.fn();
    renderUpload(onUpload);

    expect(onUpload).not.toHaveBeenCalled();
    expect(router.push).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^\/auth\?redirect=/),
    );
  });

  // Sign-in is only for an upload that has to go to Readest Cloud. A
  // self-hosted build syncs WebDAV without an account, and with no provider on
  // the upload's own hint says to turn one on.
  it.each([
    ['to WebDAV on a self-hosted build', { webdav: { enabled: true } }, true],
    ['with Readest Cloud off and no provider on', { readestCloud: { enabled: false } }, false],
  ])('leaves a signed-out upload %s to the upload', (_label, sync, selfHosted) => {
    auth.user = null;
    settingsState.settings = { ...baseSettings, ...sync };
    if (selfHosted) vi.stubEnv('SELF_HOSTED', 'true');
    const onUpload = vi.fn();
    renderUpload(onUpload);

    expect(router.push).not.toHaveBeenCalled();
    expect(onUpload).toHaveBeenCalledOnce();
  });

  it('uploads for a signed-in user', () => {
    const onUpload = vi.fn();
    renderUpload(onUpload);

    expect(onUpload).toHaveBeenCalledOnce();
    expect(router.push).not.toHaveBeenCalled();
  });
});

describe('Export Book', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('clears the loading overlay and reports a failed export when the book file is gone (#9183)', async () => {
    appSvc.exportBook.mockRejectedValueOnce(new Error('Book file not found'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const toast = vi.spyOn(eventDispatcher, 'dispatch');
    render(
      <DropdownProvider>
        <BookDetailModal book={makeBook()} isOpen onClose={vi.fn()} />
      </DropdownProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'More Actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Export Book' }));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith('toast', {
        type: 'error',
        message: 'Failed to export the book.',
      }),
    );
    expect(screen.queryByTestId('spinner')).toBeNull();
  });
});

it('previews the book as it was last edited, not as it was opened (#9257)', async () => {
  const onPreview = vi.fn();
  render(
    <DropdownProvider>
      <BookDetailModal
        book={{ ...makeBook(), format: 'CBZ' }}
        isOpen
        onClose={vi.fn()}
        onPreview={onPreview}
        handleBookMetadataUpdate={vi.fn()}
      />
    </DropdownProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'More Actions' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Refresh Metadata' }));
  await screen.findByText('Title from file');
  if (!screen.queryByRole('menuitem', { name: 'Private Preview' })) {
    fireEvent.click(screen.getByRole('button', { name: 'More Actions' }));
  }
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Private Preview' }));
  expect(onPreview.mock.calls[0]![0].title).toBe('Title from file');
});

it('remembers what an edit replaced, and resets the field to it', async () => {
  const open = (metadata: BookMetadata) => {
    const onUpdate = vi.fn();
    render(
      <DropdownProvider>
        <BookDetailModal
          book={{ ...makeBook(), metadata }}
          isOpen
          onClose={vi.fn()}
          handleBookMetadataUpdate={onUpdate}
        />
      </DropdownProvider>,
    );
    return onUpdate;
  };
  const edit = async () => fireEvent.click(await screen.findByTitle('Edit Metadata'));
  const reset = () => screen.queryAllByTitle('Reset {{settings}}');
  const series = () => screen.getByLabelText<HTMLInputElement>('Series');
  const save = () => fireEvent.click(screen.getByText('Save'));

  let onUpdate = open({ ...fileMetadata, series: 'File Series' });
  await edit();
  expect(reset()).toHaveLength(0);
  fireEvent.change(series(), { target: { value: 'My Series' } });
  save();
  const saved = onUpdate.mock.calls[0]![1] as BookMetadata;
  expect(saved).toMatchObject({ series: 'My Series', original: { series: 'File Series' } });

  cleanup();
  onUpdate = open(saved);
  await edit();
  expect(reset()).toHaveLength(1);
  fireEvent.click(reset()[0]!);
  expect(series().value).toBe('File Series');
  expect(reset()).toHaveLength(0);
  save();
  expect(onUpdate.mock.calls[0]![1]).toEqual({ ...fileMetadata, series: 'File Series' });
});
