// @vitest-environment node
import { describe, test, expect, vi, beforeEach } from 'vitest';
import type { SystemSettings } from '@/types/settings';
import type { ReadSettings } from '@/types/settings';
import type { ViewSettings } from '@/types/book';

vi.mock('@tauri-apps/api/event', () => ({
  emit: vi.fn().mockResolvedValue(undefined),
  listen: vi.fn(),
}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: vi.fn(() => ({ label: 'main' })),
}));
vi.mock('@/services/environment', () => ({ isTauriAppPlatform: vi.fn(() => true) }));

import { emit } from '@tauri-apps/api/event';
import {
  DEFAULT_GOOGLE_DRIVE_SETTINGS,
  DEFAULT_KOSYNC_SETTINGS,
  DEFAULT_ONEDRIVE_SETTINGS,
  DEFAULT_READWISE_SETTINGS,
  DEFAULT_SYSTEM_SETTINGS,
  DEFAULT_WEBDAV_SETTINGS,
} from '@/services/constants';
import { hlcPack } from '@/libs/crdt';
import { createBookshelf } from '@/services/bookshelves/definitions';
import { readBookshelves } from '@/services/bookshelves/state';
import {
  broadcastGlobalSettings,
  mergeSyncedGlobalSettings,
  type SettingsSyncPayload,
} from '@/utils/settingsSync';

const makeLocal = (overrides: Partial<SystemSettings> = {}): SystemSettings =>
  ({
    ...DEFAULT_SYSTEM_SETTINGS,
    localBooksDir: '/device-local/books',
    customRootDir: '/device-local/root',
    lastOpenBooks: ['book-only-open-in-this-window'],
    screenBrightness: 0.42,
    lastSyncedAtBooks: 1234,
    globalViewSettings: { disableClick: false, disableSwipe: false } as ViewSettings,
    globalReadSettings: { sideBarWidth: '15%' } as ReadSettings,
    ...overrides,
  }) as SystemSettings;

describe('mergeSyncedGlobalSettings cloud sync provider flags', () => {
  test('adopts enabled flags and providerSelectedAt, preserving credentials and cursors', () => {
    const local = makeLocal({
      webdav: {
        ...DEFAULT_WEBDAV_SETTINGS,
        enabled: false,
        serverUrl: 'https://dav',
        password: 'secret',
        deviceId: 'd1',
        lastSyncedAt: 42,
      },
      googleDrive: { ...DEFAULT_GOOGLE_DRIVE_SETTINGS, enabled: true, accountLabel: 'a@b' },
      onedrive: { ...DEFAULT_ONEDRIVE_SETTINGS, enabled: false, accountLabel: 'c@d' },
    });
    const merged = mergeSyncedGlobalSettings(local, local, {
      cloudSyncProviders: {
        webdav: { enabled: true, providerSelectedAt: 999 },
        googleDrive: { enabled: false },
        onedrive: { enabled: true, providerSelectedAt: 888 },
      },
    });
    expect(merged.webdav.enabled).toBe(true);
    expect(merged.webdav.providerSelectedAt).toBe(999);
    expect(merged.webdav.password).toBe('secret');
    expect(merged.webdav.deviceId).toBe('d1');
    expect(merged.webdav.lastSyncedAt).toBe(42);
    expect(merged.googleDrive.enabled).toBe(false);
    expect(merged.googleDrive.accountLabel).toBe('a@b');
    expect(merged.onedrive.enabled).toBe(true);
    expect(merged.onedrive.providerSelectedAt).toBe(888);
    expect(merged.onedrive.accountLabel).toBe('c@d');
  });

  test('a routine save keeps the provider selection and adopts the connection', () => {
    const local = makeLocal({
      webdav: { ...DEFAULT_WEBDAV_SETTINGS, enabled: true, password: 'old' },
      onedrive: { ...DEFAULT_ONEDRIVE_SETTINGS, enabled: true, accountLabel: 'c@d' },
    });
    const fromDisk = makeLocal({
      webdav: { ...DEFAULT_WEBDAV_SETTINGS, enabled: false, password: 'new' },
      onedrive: { ...DEFAULT_ONEDRIVE_SETTINGS, enabled: false, accountLabel: 'c@d' },
    });
    const merged = mergeSyncedGlobalSettings(local, fromDisk, {});
    expect(merged.webdav.enabled).toBe(true);
    expect(merged.webdav.password).toBe('new');
    expect(merged.onedrive.enabled).toBe(true);
    expect(merged.onedrive.accountLabel).toBe('c@d');
  });

  test('an absent onedrive flag in the payload leaves the local selection untouched', () => {
    const local = makeLocal({
      webdav: { ...DEFAULT_WEBDAV_SETTINGS, enabled: false },
      onedrive: { ...DEFAULT_ONEDRIVE_SETTINGS, enabled: true, accountLabel: 'c@d' },
    });
    const merged = mergeSyncedGlobalSettings(local, local, {
      cloudSyncProviders: {
        webdav: { enabled: true },
        googleDrive: { enabled: false },
      },
    });
    expect(merged.onedrive.enabled).toBe(true);
    expect(merged.onedrive.accountLabel).toBe('c@d');
  });
});

describe('mergeSyncedGlobalSettings', () => {
  test('adopts the global view and read settings the other window saved', () => {
    const local = makeLocal();
    const merged = mergeSyncedGlobalSettings(
      local,
      makeLocal({
        globalViewSettings: { disableClick: true, disableSwipe: true } as ViewSettings,
        globalReadSettings: { sideBarWidth: '30%' } as ReadSettings,
      }),
      {},
    );

    expect(merged.globalViewSettings.disableClick).toBe(true);
    expect(merged.globalViewSettings.disableSwipe).toBe(true);
    expect(merged.globalReadSettings.sideBarWidth).toBe('30%');
  });

  test('adopts top-level settings the other window saved (#8532)', () => {
    const merged = mergeSyncedGlobalSettings(
      makeLocal({ libraryColumns: 3, openBookInNewWindow: true }),
      makeLocal({ libraryColumns: 5, openBookInNewWindow: false }),
      {},
    );

    expect(merged.libraryColumns).toBe(5);
    expect(merged.openBookInNewWindow).toBe(false);
  });

  test('keeps the fields that belong to this window', () => {
    const local = makeLocal({
      alwaysOnTop: true,
      lastSyncedAtReplicas: { settings: 'local-cursor' },
      readwise: { ...DEFAULT_READWISE_SETTINGS, accessToken: 'old', lastSyncedAt: 7 },
    });
    const merged = mergeSyncedGlobalSettings(
      local,
      makeLocal({
        lastOpenBooks: ['book-open-in-another-window'],
        screenBrightness: 0.9,
        lastSyncedAtBooks: 9999,
        alwaysOnTop: false,
        lastSyncedAtReplicas: { settings: 'other-cursor' },
        readwise: { ...DEFAULT_READWISE_SETTINGS, accessToken: 'new', lastSyncedAt: 9 },
      }),
      {},
    );

    expect(merged.lastOpenBooks).toEqual(['book-only-open-in-this-window']);
    expect(merged.screenBrightness).toBe(0.42);
    expect(merged.lastSyncedAtBooks).toBe(1234);
    expect(merged.alwaysOnTop).toBe(true);
    expect(merged.lastSyncedAtReplicas).toEqual({ settings: 'local-cursor' });
    expect(merged.readwise).toMatchObject({ accessToken: 'new', lastSyncedAt: 7 });
  });

  // Effects keyed on a slice re-run on a new reference: a new customFonts
  // list starts a cloud library sync pass.
  test("keeps this window's objects where the saved copy has the same content", () => {
    const local = makeLocal({
      customFonts: [{ id: 'font', name: 'Font' }] as SystemSettings['customFonts'],
    });
    const sameOnDisk = JSON.parse(
      JSON.stringify({ ...local, libraryColumns: 5 }),
    ) as SystemSettings;
    const merged = mergeSyncedGlobalSettings(local, sameOnDisk, {});
    expect(merged.libraryColumns).toBe(5);
    expect(merged.customFonts).toBe(local.customFonts);
    expect(merged.globalViewSettings).toBe(local.globalViewSettings);
    expect(merged.kosync).toBe(local.kosync);

    const newFont = [{ id: 'other', name: 'Other' }] as SystemSettings['customFonts'];
    const changed = mergeSyncedGlobalSettings(local, { ...sameOnDisk, customFonts: newFont }, {});
    expect(changed.customFonts).toEqual(newFont);
  });

  test('returns a new object without mutating either copy', () => {
    const local = makeLocal();
    const fromDisk = makeLocal({ libraryColumns: 5 });
    const merged = mergeSyncedGlobalSettings(local, fromDisk, {});

    expect(merged).not.toBe(local);
    expect(merged).not.toBe(fromDisk);
    expect(local.libraryColumns).not.toBe(5);
    expect(fromDisk.lastOpenBooks).toEqual(['book-only-open-in-this-window']);
  });
});

// Shelf definitions are LWW rows shared across windows, not window-local state.
const shelfState = (name: string, at: number): SystemSettings['bookshelves'] => {
  const stamp = hlcPack(at, 0, 'dev-a');
  return {
    rows: {
      default: {
        user_id: '',
        kind: 'bookshelf',
        replica_id: 'default',
        fields_jsonb: { definition: { v: createBookshelf(name, 'default'), t: stamp, s: 'dev-a' } },
        deleted_at_ts: null,
        updated_at_ts: stamp,
        reincarnation: null,
        manifest_jsonb: null,
        schema_version: 1,
      },
    },
  };
};
const shelfNames = (settings: SystemSettings) => readBookshelves(settings).map((s) => s.name);

describe('mergeSyncedGlobalSettings bookshelves', () => {
  test('keeps the newer of the local and saved shelf rows', () => {
    const local = makeLocal({ bookshelves: shelfState('Local edit', 2000) });
    const stale = mergeSyncedGlobalSettings(
      local,
      makeLocal({ bookshelves: shelfState('Older window', 1000) }),
      {},
    );
    expect(shelfNames(stale)).toContain('Local edit');

    const fresh = mergeSyncedGlobalSettings(
      local,
      makeLocal({ bookshelves: shelfState('Newer window', 3000) }),
      {},
    );
    expect(shelfNames(fresh)).toContain('Newer window');
  });

  test('a saved copy without bookshelves keeps the local rows', () => {
    const local = makeLocal({ bookshelves: shelfState('Local edit', 2000) });
    const merged = mergeSyncedGlobalSettings(local, makeLocal(), {});
    expect(shelfNames(merged)).toContain('Local edit');
  });
});

describe('broadcastGlobalSettings', () => {
  beforeEach(() => vi.mocked(emit).mockClear());

  test('carries no settings: other windows read settings.json', async () => {
    const settings = makeLocal({
      bookshelves: shelfState('Shared edit', 2000),
      kosync: { ...DEFAULT_KOSYNC_SETTINGS, password: 'hunter2' },
    });

    await broadcastGlobalSettings(settings);

    const payload = vi.mocked(emit).mock.calls[0]![1] as SettingsSyncPayload;
    expect(payload).toEqual({ sourceLabel: 'main' });
  });
});
