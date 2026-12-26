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
import { forgetSeenEntries, loadSubscriptionState, markEntriesSeen } from '@/services/opds';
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

const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn(), prefetch: vi.fn() }),
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { isOnlineCatalogsAccessible: false } }),
}));

vi.mock('@/services/opds', () => ({
  loadSubscriptionState: vi.fn(async () => ({ lastCheckedAt: 0, failedEntries: [] })),
  deleteSubscriptionState: vi.fn(),
  markEntriesSeen: vi.fn(async () => {}),
  forgetSeenEntries: vi.fn(async () => {}),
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

const newBooksSelect = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'New books' });
const chooseNewBooks = (value: 'off' | 'show' | 'download') =>
  fireEvent.change(newBooksSelect(), { target: { value } });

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
  test('choosing Download in the list asks for confirmation instead of enabling', async () => {
    seed([makeCatalog({})]);
    render(<CatalogManager />);

    chooseNewBooks('download');

    expect(await screen.findByText('Auto-download from “My Library”?')).toBeTruthy();
    expect(useCustomOPDSStore.getState().getCatalog('c1')!.autoDownload).toBeFalsy();
  });

  test('confirming enables auto-download and schedules the subscription check', async () => {
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    seed([makeCatalog({})]);
    render(<CatalogManager />);

    chooseNewBooks('download');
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

    chooseNewBooks('download');
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByText('Auto-download from “My Library”?')).toBeNull());
    expect(useCustomOPDSStore.getState().getCatalog('c1')!.autoDownload).toBeFalsy();
    expect(newBooksSelect().value).toBe('off');

    vi.advanceTimersByTime(5000);
    expect(dispatch).not.toHaveBeenCalledWith('check-opds-subscriptions');
  });

  test('turning an enabled catalog off also confirms, with its own copy', async () => {
    seed([makeCatalog({ autoDownload: true })]);
    render(<CatalogManager />);
    expect(newBooksSelect().value).toBe('download');

    chooseNewBooks('off');

    expect(await screen.findByText('Stop auto-downloading from “My Library”?')).toBeTruthy();
    expect(useCustomOPDSStore.getState().getCatalog('c1')!.autoDownload).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Turn Off' }));
    await waitFor(() =>
      expect(useCustomOPDSStore.getState().getCatalog('c1')!.autoDownload).toBe(false),
    );
  });
});

/** Opens the edit dialog of the only catalog. */
const openEditDialog = async () => {
  render(
    <DropdownProvider>
      <CatalogManager />
    </DropdownProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Catalog actions' }));
  // The menu and the edit dialog are inside elements the role query reads
  // as hidden (`<details>`, a `<dialog>` with no `open` attribute).
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit', hidden: true }));
  return screen.getByPlaceholderText('https://example.com/opds').closest('form')!;
};
const newBooksField = (form: HTMLElement) =>
  within(form).getByRole<HTMLSelectElement>('combobox', { name: 'New books', hidden: true });

describe('CatalogManager edit dialog switches (#8864)', () => {
  // A field left out of the synced row keeps its old value on the server,
  // so the next pull would turn the switch back on.
  test('clearing Download updated items again saves an explicit false', async () => {
    vi.mocked(validateOPDSURL).mockResolvedValue({ isValid: true });
    seed([makeCatalog({ autoDownload: true, redownloadUpdated: true })]);
    const form = await openEditDialog();
    const option = within(form).getByRole('checkbox', {
      name: /^Download updated items again/,
      hidden: true,
    });
    expect(option).toHaveProperty('checked', true);
    fireEvent.click(option);
    fireEvent.submit(form);

    await waitFor(() =>
      expect(useCustomOPDSStore.getState().getCatalog('c1')!.redownloadUpdated).toBe(false),
    );
  });

  test.each([
    ['Download', { autoDownload: true }],
    ['Show', { showNew: true }],
  ])('turning %s off saves an explicit false', async (_label, fields) => {
    vi.mocked(validateOPDSURL).mockResolvedValue({ isValid: true });
    seed([makeCatalog(fields)]);
    const form = await openEditDialog();
    expect(newBooksField(form).value).not.toBe('off');
    fireEvent.change(newBooksField(form), { target: { value: 'off' } });
    fireEvent.submit(form);

    await waitFor(() =>
      expect(useCustomOPDSStore.getState().getCatalog('c1')).toMatchObject({
        autoDownload: false,
        showNew: false,
      }),
    );
  });

  // The entries of the new address were never seen, so all would count as new.
  test.each([
    [{ showNew: false }, 'https://example.com/opds', true],
    [{ showNew: true }, 'https://other.example.com/opds', true],
    [{ showNew: true }, 'https://example.com/opds', false],
  ])('Show saved over %o at %s starts over: %s', async (fields, url, startsOver) => {
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    vi.mocked(validateOPDSURL).mockResolvedValue({ isValid: true });
    seed([makeCatalog(fields)]);
    const form = await openEditDialog();
    fireEvent.change(newBooksField(form), { target: { value: 'show' } });
    fireEvent.change(screen.getByPlaceholderText('https://example.com/opds'), {
      target: { value: url },
    });
    fireEvent.submit(form);

    await waitFor(() => expect(form.isConnected).toBe(false));
    expect(useCustomOPDSStore.getState().getCatalog('c1')).toMatchObject({ showNew: true, url });
    expect(vi.mocked(forgetSeenEntries).mock.calls.length > 0).toBe(startsOver);
    expect(dispatch.mock.calls.some(([e]) => e === 'check-opds-subscriptions')).toBe(startsOver);
  });
});

describe('CatalogManager new books on the card (#9252)', () => {
  test('choosing Show starts over and checks now, without a confirmation', async () => {
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    seed([makeCatalog({})]);
    render(<CatalogManager />);
    expect(newBooksSelect().value).toBe('off');

    chooseNewBooks('show');

    await waitFor(() => expect(newBooksSelect().value).toBe('show'));
    expect(useCustomOPDSStore.getState().getCatalog('c1')).toMatchObject({
      autoDownload: false,
      showNew: true,
    });
    expect(forgetSeenEntries).toHaveBeenCalledWith(expect.anything(), 'c1');
    expect(dispatch).toHaveBeenCalledWith('check-opds-subscriptions');
  });

  test('switching from Show to Download downloads only after the confirmation', async () => {
    seed([makeCatalog({ showNew: true })]);
    render(<CatalogManager />);

    chooseNewBooks('download');
    const enable = await screen.findByRole('button', { name: 'Enable' });
    expect(useCustomOPDSStore.getState().getCatalog('c1')!.autoDownload).toBeFalsy();
    expect(newBooksSelect().value).toBe('show');
    fireEvent.click(enable);

    await waitFor(() =>
      expect(useCustomOPDSStore.getState().getCatalog('c1')).toMatchObject({
        autoDownload: true,
        showNew: false,
      }),
    );
  });

  test('shows how many entries are new until the catalog is opened', async () => {
    vi.mocked(loadSubscriptionState).mockResolvedValue({
      catalogId: 'c1',
      lastCheckedAt: 1,
      knownEntryIds: [],
      failedEntries: [],
      newEntryIds: ['a', 'b'],
    });
    seed([makeCatalog({ showNew: true })]);
    render(<CatalogManager />);

    fireEvent.click(await screen.findByText('2 new'));

    expect(markEntriesSeen).toHaveBeenCalledWith(expect.anything(), 'c1');
    expect(push).toHaveBeenCalled();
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
    showNew: false,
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
