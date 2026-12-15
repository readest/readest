// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import * as sortable from '@dnd-kit/sortable';

import { CatalogManager } from '@/app/opds/components/CatalogManager';
import { DropdownProvider } from '@/context/DropdownContext';
import { useCustomOPDSStore } from '@/store/customOPDSStore';
import { useLibraryStore } from '@/store/libraryStore';
import { computeOpdsCatalogContentId } from '@/services/sync/adapters/opdsCatalog';
import { migrateOPDSCatalogMappings } from '@/services/opds/sourceMap';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';
import { isSelfHosted } from '@/utils/access';
import { isWebAppPlatform } from '@/services/environment';
import { validateOPDSURL } from '@/app/opds/utils/opdsUtils';
import { clearOPDSVirtualFeed } from '@/services/opds/virtualFeed';
import type { OPDSCatalog } from '@/types/opds';
import type { SystemSettings } from '@/types/settings';

// Simple interpolating stub so assertions can match the rendered copy
// (including the catalog name) instead of raw i18n keys.
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, opts?: Record<string, unknown>) =>
    opts ? key.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => String(opts[k] ?? '')) : key,
}));

vi.mock('@/utils/access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/access')>()),
  isSelfHosted: vi.fn(() => false),
}));

vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isWebAppPlatform: vi.fn(() => false),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { isOnlineCatalogsAccessible: false } }),
}));

vi.mock('@/services/opds', () => ({
  loadSubscriptionState: vi.fn(async () => ({ lastCheckedAt: 0, failedEntries: [] })),
  deleteSubscriptionState: vi.fn(),
  migrateOPDSCatalogMappings: vi.fn(async () => {}),
  getOPDSCatalogKey: (c: { contentId?: string; id: string }) => c.contentId || c.id,
}));

vi.mock('@/services/opds/sourceMap', () => ({
  migrateOPDSCatalogMappings: vi.fn(async () => {}),
  deleteOPDSCatalogMappings: vi.fn(async () => {}),
}));

vi.mock('@/services/opds/virtualFeed', () => ({
  clearOPDSVirtualFeed: vi.fn(async () => {}),
}));

vi.mock('@/app/opds/utils/opdsUtils', () => ({
  getUnaddedPopularCatalogs: () => [],
  validateOPDSURL: vi.fn(),
}));

vi.mock('@/services/sync/passphraseGate', () => ({ ensurePassphraseUnlocked: vi.fn() }));
vi.mock('@/services/sync/syncCategories', () => ({ isCredentialsSyncEnabled: () => false }));

// Replica publish fans out to the network — stub it so the store stays hermetic.
vi.mock('@/services/sync/replicaPublish', () => ({
  publishReplicaUpsert: vi.fn(),
  publishReplicaDelete: vi.fn(),
}));

const makeCatalog = (overrides: Partial<OPDSCatalog>): OPDSCatalog => ({
  id: 'c1',
  contentId: 'c1',
  name: 'My Library',
  url: 'https://example.com/opds',
  addedAt: 1700000000000,
  ...overrides,
});

const seed = (catalogs: OPDSCatalog[]) => {
  useSettingsStore.setState({
    settings: { opdsCatalogs: catalogs } as unknown as SystemSettings,
    setSettings: (s: SystemSettings) => useSettingsStore.setState({ settings: s }),
    saveSettings: vi.fn(),
  } as unknown as ReturnType<typeof useSettingsStore.getState>);
  useCustomOPDSStore.setState({ catalogs, loading: false });
};

const autoDownloadToggle = () => screen.getByRole('checkbox', { name: 'Auto-download' });

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.mocked(isSelfHosted).mockReturnValue(false);
  vi.mocked(isWebAppPlatform).mockReturnValue(false);
});

describe('CatalogManager self-hosted LAN catalogs (#7105)', () => {
  test.each([
    true,
    false,
  ])('submits LAN catalogs only on self-hosted web instances (%s)', async (selfHosted) => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.mocked(isSelfHosted).mockReturnValue(selfHosted);
    vi.mocked(isWebAppPlatform).mockReturnValue(true);
    vi.mocked(validateOPDSURL).mockResolvedValue({
      isValid: false,
      error: 'Server refused catalog',
    });
    seed([]);
    render(<CatalogManager />);
    fireEvent.click(screen.getByRole('button', { name: 'Add Catalog' }));
    fireEvent.change(screen.getByPlaceholderText('My Calibre Library'), {
      target: { value: 'LAN Library' },
    });
    fireEvent.change(screen.getByPlaceholderText('https://example.com/opds'), {
      target: { value: 'http://calibre.lan/opds' },
    });
    fireEvent.submit(screen.getByPlaceholderText('https://example.com/opds').closest('form')!);

    if (selfHosted) {
      await waitFor(() => expect(validateOPDSURL).toHaveBeenCalled());
      expect(
        screen.queryByText('Adding LAN addresses is not supported in the web app version.'),
      ).toBeNull();
    } else {
      expect(
        await screen.findByText('Adding LAN addresses is not supported in the web app version.'),
      ).toBeTruthy();
      expect(validateOPDSURL).not.toHaveBeenCalled();
    }
  });
});

describe('CatalogManager auto-download confirmation (#5746)', () => {
  test('flipping the list toggle on asks for confirmation instead of enabling', async () => {
    seed([makeCatalog({})]);
    render(<CatalogManager />);

    fireEvent.click(autoDownloadToggle());

    expect(await screen.findByText('Auto-download from “My Library”?')).toBeTruthy();
    expect(useCustomOPDSStore.getState().getCatalog('c1')!.autoDownload).toBeFalsy();
  });

  test('confirming enables auto-download and schedules the subscription check', async () => {
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    seed([makeCatalog({})]);
    render(<CatalogManager />);

    fireEvent.click(autoDownloadToggle());
    fireEvent.click(await screen.findByRole('button', { name: 'Enable' }));

    await waitFor(() =>
      expect(useCustomOPDSStore.getState().getCatalog('c1')!.autoDownload).toBe(true),
    );
    expect(screen.queryByText('Auto-download from “My Library”?')).toBeNull();

    expect(dispatch).not.toHaveBeenCalledWith('check-opds-subscriptions');
    vi.advanceTimersByTime(5000);
    expect(dispatch).toHaveBeenCalledWith('check-opds-subscriptions');
  });

  test('cancelling leaves auto-download untouched and starts no download', async () => {
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    seed([makeCatalog({})]);
    render(<CatalogManager />);

    fireEvent.click(autoDownloadToggle());
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByText('Auto-download from “My Library”?')).toBeNull());
    expect(useCustomOPDSStore.getState().getCatalog('c1')!.autoDownload).toBeFalsy();
    expect(autoDownloadToggle()).toHaveProperty('checked', false);

    vi.advanceTimersByTime(5000);
    expect(dispatch).not.toHaveBeenCalledWith('check-opds-subscriptions');
  });

  test('turning an enabled catalog off also confirms, with its own copy', async () => {
    seed([makeCatalog({ autoDownload: true })]);
    render(<CatalogManager />);

    fireEvent.click(autoDownloadToggle());

    expect(await screen.findByText('Stop auto-downloading from “My Library”?')).toBeTruthy();
    expect(useCustomOPDSStore.getState().getCatalog('c1')!.autoDownload).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Turn Off' }));
    await waitFor(() =>
      expect(useCustomOPDSStore.getState().getCatalog('c1')!.autoDownload).toBe(false),
    );
  });
});

describe('CatalogManager drag-to-reorder (#5746)', () => {
  test('preserves catalog dimensions when dragging over a differently sized card', () => {
    seed([
      makeCatalog({ id: 'c1', contentId: 'c1', name: 'One' }),
      makeCatalog({ id: 'c2', contentId: 'c2', name: 'Two' }),
    ]);
    const useSortable = sortable.useSortable;
    vi.spyOn(sortable, 'useSortable').mockImplementation((options) => ({
      ...useSortable(options),
      transform: { x: 12, y: 24, scaleX: 0.5, scaleY: 1.5 },
    }));
    render(<CatalogManager />);
    const card = screen
      .getAllByRole('button', { name: 'Drag to reorder' })[0]!
      .closest<HTMLElement>('.card')!;
    expect(card.style.transform).toContain('translate3d(12px, 24px, 0)');
    expect(card.style.transform).not.toContain('scale');
  });
  test('renders a drag handle on every catalog card', () => {
    seed([
      makeCatalog({ id: 'c1', contentId: 'c1', name: 'One', url: 'https://one.example/opds' }),
      makeCatalog({ id: 'c2', contentId: 'c2', name: 'Two', url: 'https://two.example/opds' }),
    ]);
    render(<CatalogManager />);

    expect(screen.getAllByLabelText('Drag to reorder')).toHaveLength(2);
  });

  test('renders no drag handle when a single catalog leaves nothing to reorder', () => {
    seed([makeCatalog({})]);
    render(<CatalogManager />);

    expect(screen.queryByLabelText('Drag to reorder')).toBeNull();
  });
});

describe('CatalogManager bookshelf toggle & validation error handling (#8688)', () => {
  test('resets validating state when handleAddCatalog rejects unexpectedly', async () => {
    vi.mocked(validateOPDSURL).mockRejectedValueOnce(new Error('Network down'));
    seed([]);
    render(<CatalogManager />);

    fireEvent.click(screen.getByRole('button', { name: 'Add Catalog' }));
    fireEvent.change(screen.getByPlaceholderText('My Calibre Library'), {
      target: { value: 'Broken Catalog' },
    });
    fireEvent.change(screen.getByPlaceholderText('https://example.com/opds'), {
      target: { value: 'https://broken.example/opds' },
    });
    fireEvent.submit(screen.getByPlaceholderText('https://example.com/opds').closest('form')!);

    expect(await screen.findByText('Network down')).toBeTruthy();
    await waitFor(() => {
      const submitBtn = screen.getByRole('button', { name: 'Add Catalog' });
      expect(submitBtn).toHaveProperty('disabled', false);
    });
  });

  test('toggling Show in Bookshelf off still updates store when clearOPDSVirtualFeed fails', async () => {
    const dbError = new Error('DB locked');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(clearOPDSVirtualFeed).mockRejectedValueOnce(dbError);
    seed([makeCatalog({ showInBookshelf: true })]);
    render(<CatalogManager />);

    const toggle = screen.getByRole('checkbox', { name: 'Show in bookshelf' });
    expect(toggle).toHaveProperty('checked', true);

    fireEvent.click(toggle);

    await waitFor(() => {
      expect(useCustomOPDSStore.getState().getCatalog('c1')!.showInBookshelf).toBe(false);
    });
    expect(toggle).toHaveProperty('checked', false);
    expect(clearOPDSVirtualFeed).toHaveBeenCalledWith(
      expect.objectContaining({ isOnlineCatalogsAccessible: false }),
      'c1',
    );
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('clear virtual feed'), dbError);
  });

  test('toggling Show in bookshelf ON enables it without clearing virtual feed', async () => {
    seed([makeCatalog({})]);
    render(<CatalogManager />);

    const toggle = screen.getByRole('checkbox', { name: 'Show in bookshelf' });
    expect(toggle).toHaveProperty('checked', false);

    fireEvent.click(toggle);

    await waitFor(() => {
      expect(useCustomOPDSStore.getState().getCatalog('c1')!.showInBookshelf).toBe(true);
    });
    expect(toggle).toHaveProperty('checked', true);
    expect(clearOPDSVirtualFeed).not.toHaveBeenCalled();
  });

  test('dialog showInBookshelf and bookshelfFeedUrl controls save and propagate explicit clears', async () => {
    vi.mocked(validateOPDSURL).mockResolvedValue({ isValid: true });
    seed([]);
    render(
      <DropdownProvider>
        <CatalogManager />
      </DropdownProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Add Catalog' }));
    fireEvent.change(screen.getByPlaceholderText('My Calibre Library'), {
      target: { value: 'Bookshelf Library' },
    });
    fireEvent.change(screen.getByPlaceholderText('https://example.com/opds'), {
      target: { value: 'https://bookshelf.example/opds' },
    });

    expect(screen.queryByLabelText('Bookshelf Feed URL (optional)')).toBeNull();
    fireEvent.click(screen.getByLabelText(/Show in bookshelf/));

    const feedUrlInput = await screen.findByLabelText('Bookshelf Feed URL (optional)');
    fireEvent.change(feedUrlInput, {
      target: { value: '  https://bookshelf.example/opds/recent  ' },
    });
    fireEvent.submit(feedUrlInput.closest('form')!);

    await waitFor(() => {
      const saved = useCustomOPDSStore.getState().getAvailableCatalogs()[0];
      expect(saved?.showInBookshelf).toBe(true);
      expect(saved?.bookshelfFeedUrl).toBe('https://bookshelf.example/opds/recent');
    });

    // Edit the catalog and clear bookshelfFeedUrl -> saves explicit '' and clears virtual feed
    fireEvent.click(screen.getByRole('button', { name: 'Catalog actions' }));
    fireEvent.click(await screen.findByText('Edit'));

    const editFeedInput = await screen.findByLabelText('Bookshelf Feed URL (optional)');
    fireEvent.change(editFeedInput, { target: { value: '' } });
    fireEvent.submit(editFeedInput.closest('form')!);

    await waitFor(() => {
      const updated = useCustomOPDSStore.getState().getAvailableCatalogs()[0];
      expect(updated?.showInBookshelf).toBe(true);
      expect(updated?.bookshelfFeedUrl).toBe('');
    });
    expect(clearOPDSVirtualFeed).toHaveBeenCalledTimes(1);
  });

  test('editing credentials triggers clearOPDSVirtualFeed on bookshelf-enabled catalog', async () => {
    vi.mocked(validateOPDSURL).mockResolvedValue({ isValid: true });
    seed([
      makeCatalog({
        showInBookshelf: true,
        username: 'alice',
        password: 'old-password',
      }),
    ]);
    render(
      <DropdownProvider>
        <CatalogManager />
      </DropdownProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Catalog actions' }));
    fireEvent.click(await screen.findByText('Edit'));

    const passwordInput = await screen.findByPlaceholderText('Password');
    fireEvent.change(passwordInput, { target: { value: 'new-password' } });
    fireEvent.submit(passwordInput.closest('form')!);

    await waitFor(() => {
      expect(useCustomOPDSStore.getState().getCatalog('c1')!.password).toBe('new-password');
    });
    expect(clearOPDSVirtualFeed).toHaveBeenCalledWith(
      expect.objectContaining({ isOnlineCatalogsAccessible: false }),
      'c1',
    );
  });

  test('rejects unsafe ftp: bookshelfFeedUrl override before saving', async () => {
    vi.mocked(validateOPDSURL).mockResolvedValue({ isValid: true });
    seed([]);
    render(
      <DropdownProvider>
        <CatalogManager />
      </DropdownProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Add Catalog' }));
    fireEvent.change(screen.getByPlaceholderText('My Calibre Library'), {
      target: { value: 'Bad Override' },
    });
    fireEvent.change(screen.getByPlaceholderText('https://example.com/opds'), {
      target: { value: 'https://books.example/opds' },
    });
    fireEvent.click(screen.getByLabelText(/Show in bookshelf/));
    const feedUrlInput = await screen.findByLabelText('Bookshelf Feed URL (optional)');
    fireEvent.change(feedUrlInput, {
      target: { value: 'ftp://books.example/opds/feed' },
    });
    fireEvent.submit(feedUrlInput.closest('form')!);

    await screen.findByText('Invalid OPDS catalog. Please check the URL.');
    expect(useCustomOPDSStore.getState().getAvailableCatalogs()).toHaveLength(0);
  });

  test('rejects catalog URL edit that collides with another active catalog key without migrating mappings', async () => {
    vi.mocked(validateOPDSURL).mockResolvedValue({ isValid: true });
    const urlA = 'https://a.example/opds';
    const urlB = 'https://b.example/opds';
    seed([
      makeCatalog({
        id: 'c1',
        contentId: computeOpdsCatalogContentId(urlA),
        name: 'Cat A',
        url: urlA,
      }),
      makeCatalog({
        id: 'c2',
        contentId: computeOpdsCatalogContentId(urlB),
        name: 'Cat B',
        url: urlB,
      }),
    ]);
    render(
      <DropdownProvider>
        <CatalogManager />
      </DropdownProvider>,
    );

    const actionButtons = screen.getAllByRole('button', { name: 'Catalog actions' });
    fireEvent.click(actionButtons[0]!);
    fireEvent.click(await screen.findByText('Edit'));

    const urlInput = await screen.findByPlaceholderText('https://example.com/opds');
    fireEvent.change(urlInput, { target: { value: urlB } });
    fireEvent.submit(urlInput.closest('form')!);

    await screen.findByText('A catalog with this URL already exists');
    expect(migrateOPDSCatalogMappings).not.toHaveBeenCalled();
    expect(useCustomOPDSStore.getState().getCatalog('c1')!.url).toBe(urlA);
  });

  test('restores opdsSource in both library and visibleLibrary when updateBooks fails during URL migration', async () => {
    vi.mocked(validateOPDSURL).mockResolvedValue({ isValid: true });
    const oldUrl = 'https://old.example/opds';
    const newUrl = 'https://new.example/opds';
    const oldKey = computeOpdsCatalogContentId(oldUrl);
    const newKey = computeOpdsCatalogContentId(newUrl);
    seed([makeCatalog({ id: 'c1', contentId: oldKey, name: 'Cat Old', url: oldUrl })]);

    useLibraryStore.getState().setLibrary([
      {
        hash: 'book-1',
        format: 'EPUB',
        title: 'Dune',
        author: 'Frank Herbert',
        createdAt: 1000,
        updatedAt: 1000,
        opdsSource: {
          catalogId: oldKey,
          catalogName: 'Cat Old',
          entryId: 'urn:1',
          acquisitionUrl: 'https://old.example/1.epub',
          mimeType: 'application/epub+zip',
          virtual: false,
        },
      },
    ]);

    const origUpdateBooks = useLibraryStore.getState().updateBooks;
    const updateBooksSpy = vi
      .spyOn(useLibraryStore.getState(), 'updateBooks')
      .mockImplementationOnce(async (_envConfig, books) => {
        // Simulate updateBooks mutating in-memory library + visibleLibrary before saveLibraryBooks rejects
        useLibraryStore.getState().setLibrary(books);
        throw new Error('disk write failed');
      });

    try {
      render(
        <DropdownProvider>
          <CatalogManager />
        </DropdownProvider>,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Catalog actions' }));
      fireEvent.click(await screen.findByText('Edit'));

      const urlInput = await screen.findByPlaceholderText('https://example.com/opds');
      fireEvent.change(urlInput, { target: { value: newUrl } });
      fireEvent.submit(urlInput.closest('form')!);

      await screen.findByText('disk write failed');
      expect(migrateOPDSCatalogMappings).toHaveBeenCalledWith(expect.anything(), oldKey, newKey);
      expect(migrateOPDSCatalogMappings).toHaveBeenCalledWith(expect.anything(), newKey, oldKey);
      expect(useLibraryStore.getState().library[0]?.opdsSource?.catalogId).toBe(oldKey);
      expect(useLibraryStore.getState().getVisibleLibrary()[0]?.opdsSource?.catalogId).toBe(oldKey);
    } finally {
      updateBooksSpy.mockRestore();
      useLibraryStore.setState({ updateBooks: origUpdateBooks });
      useLibraryStore.getState().setLibrary([]);
    }
  });
});
