// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import * as sortable from '@dnd-kit/sortable';

import { CatalogManager } from '@/app/opds/components/CatalogManager';
import { DropdownProvider } from '@/context/DropdownContext';
import { useCustomOPDSStore } from '@/store/customOPDSStore';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';
import { isSelfHosted } from '@/utils/access';
import { isWebAppPlatform } from '@/services/environment';
import { validateOPDSURL } from '@/app/opds/utils/opdsUtils';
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

describe('CatalogManager edit dialog switches (#8864)', () => {
  // A field left out of the synced row keeps its old value on the server,
  // so the next pull would turn the switch back on.
  test.each([
    ['Auto-download', 'autoDownload'],
    ['Download updated items again', 'redownloadUpdated'],
  ] as const)('clearing %s saves an explicit false', async (label, field) => {
    vi.mocked(validateOPDSURL).mockResolvedValue({ isValid: true });
    seed([makeCatalog({ autoDownload: true, redownloadUpdated: true })]);
    render(
      <DropdownProvider>
        <CatalogManager />
      </DropdownProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Catalog actions' }));
    // The menu and the edit dialog are inside elements the role query reads
    // as hidden (`<details>`, a `<dialog>` with no `open` attribute).
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit', hidden: true }));
    const form = screen.getByPlaceholderText('https://example.com/opds').closest('form')!;
    const option = within(form).getByRole('checkbox', {
      name: new RegExp(`^${label}`),
      hidden: true,
    });
    expect(option).toHaveProperty('checked', true);
    fireEvent.click(option);
    fireEvent.submit(form);

    await waitFor(() => expect(useCustomOPDSStore.getState().getCatalog('c1')![field]).toBe(false));
  });
});

// A removed catalog added again under the same URL reuses its server row,
// which still holds the old switches unless the new row overwrites them.
test('adding a catalog saves both switches as explicit false', async () => {
  vi.mocked(validateOPDSURL).mockResolvedValue({ isValid: true });
  seed([]);
  render(<CatalogManager />);
  fireEvent.click(screen.getByRole('button', { name: 'Add Catalog' }));
  fireEvent.change(screen.getByPlaceholderText('My Calibre Library'), {
    target: { value: 'Web Novels' },
  });
  fireEvent.change(screen.getByPlaceholderText('https://example.com/opds'), {
    target: { value: 'https://shelf.example.com/opds' },
  });
  fireEvent.submit(screen.getByPlaceholderText('https://example.com/opds').closest('form')!);

  await waitFor(() => expect(useCustomOPDSStore.getState().catalogs).toHaveLength(1));
  expect(useCustomOPDSStore.getState().catalogs[0]).toMatchObject({
    autoDownload: false,
    redownloadUpdated: false,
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
