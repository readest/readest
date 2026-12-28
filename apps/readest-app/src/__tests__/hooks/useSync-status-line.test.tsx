// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { SystemSettings } from '@/types/settings';

const h = vi.hoisted(() => {
  const baseSettings = (): SystemSettings =>
    ({
      version: 1,
      keepLogin: true,
      lastSyncedAtBooks: 0,
      lastSyncedAtConfigs: 0,
      lastSyncedAtNotes: 0,
      webdav: {
        enabled: false,
        serverUrl: '',
        username: '',
        password: '',
        rootPath: '/',
      },
    }) as unknown as SystemSettings;

  // The live store object. `settings` is reassigned (new ref) to model a
  // component calling setSettings with a fresh object, exactly like the
  // WebDAV connect handler does.
  const storeState = {
    settings: baseSettings(),
    setSettings: vi.fn((s: SystemSettings) => {
      storeState.settings = s;
    }),
    saveSettings: vi.fn(async (_env: unknown, _settings: SystemSettings) => {}),
  };

  return {
    baseSettings,
    storeState,
    bookConfig: null as {
      location: string;
      lastSyncedAtNotes?: number;
      lastPushedAtNotes?: number;
    } | null,
  };
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: { id: 'env' } }),
}));

const syncClientMock = vi.hoisted(() => ({
  pullChanges: vi.fn(),
  pushChanges: vi.fn(async () => ({ books: null, configs: null, notes: null })),
}));

vi.mock('@/context/SyncContext', () => ({
  useSyncContext: () => ({ syncClient: syncClientMock }),
}));

vi.mock('@/services/sync/syncCategories', () => ({
  isSyncCategoryEnabled: () => true,
}));

vi.mock('@/store/settingsStore', () => {
  const useSettingsStore = ((selector?: (s: typeof h.storeState) => unknown) =>
    selector ? selector(h.storeState) : h.storeState) as unknown as {
    (): typeof h.storeState;
    getState: () => typeof h.storeState;
  };
  useSettingsStore.getState = () => h.storeState;
  return { useSettingsStore };
});

vi.mock('@/store/bookDataStore', () => {
  const state = { getConfig: () => h.bookConfig, setConfig: vi.fn() };
  return {
    useBookDataStore: (select?: (s: typeof state) => unknown) => (select ? select(state) : state),
  };
});

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'user' } }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, vars?: Record<string, string>) =>
    key.replace('{{time}}', vars?.['time'] ?? ''),
}));

vi.mock('@/utils/nav', () => ({ navigateToLogin: vi.fn() }));

vi.mock('@/utils/transform', () => ({
  transformBookFromDB: (x: unknown) => x,
  transformBookNoteFromDB: (x: unknown) => x,
  transformBookConfigFromDB: (x: unknown) => x,
}));

import { useCloudSyncStatus } from '@/hooks/useCloudSyncStatus';
import { useSync } from '@/hooks/useSync';
import { useReadestSyncStore } from '@/store/readestSyncStore';

beforeEach(() => {
  h.storeState.settings = h.baseSettings();
  h.bookConfig = null;
  h.storeState.setSettings.mockClear();
  h.storeState.saveSettings.mockClear();
  syncClientMock.pullChanges.mockReset();
  syncClientMock.pushChanges.mockReset();
  syncClientMock.pushChanges.mockResolvedValue({ books: null, configs: null, notes: null });
  localStorage.clear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
});

// #9822: the line in a book's menu kept its text and its time after a tap that synced.
describe('Readest Cloud on the sync line of a book', () => {
  const HOUR = 60 * 60 * 1000;
  const NOW = 1_700_000_000_000;
  const BOOK = 'book-1';

  const open = (bookKey = BOOK) =>
    renderHook(() => ({
      sync: useSync(bookKey),
      line: useCloudSyncStatus(NOW - 5 * HOUR, BOOK),
    }));

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    h.bookConfig = { location: 'epubcfi(/6/2!/4/2)' };
    useReadestSyncStore.setState({ byBook: {} });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test.each(['pull', 'push'] as const)('shows a %s while it runs, then its time', async (op) => {
    let answer!: (reply: { configs: [] }) => void;
    const reply = new Promise<never>((resolve) => {
      answer = resolve as unknown as typeof answer;
    });
    syncClientMock.pullChanges.mockReturnValue(reply);
    syncClientMock.pushChanges.mockReturnValue(reply);
    const { result } = open();
    expect(result.current.line.label).toBe('Synced 5 hours ago');

    let done!: Promise<void>;
    act(() => {
      done = result.current.sync.syncConfigs([{}] as never, 'book', undefined, op);
    });
    expect(result.current.line.label).toBe('Syncing…');

    // Nothing new came in, or the server had it all: it did sync.
    await act(async () => {
      answer({ configs: [] });
      await done;
    });
    expect(result.current.line.label).toBe('Synced a few seconds ago');
    expect(result.current.line.lastSyncedAt).toBe(NOW);
  });

  test('says that a sync failed until the next one works', async () => {
    const { result } = open();
    syncClientMock.pullChanges.mockRejectedValueOnce(new Error('offline'));
    await act(() => result.current.sync.syncConfigs([], 'book', undefined, 'pull'));
    expect(result.current.line.label).toBe('Sync failed');

    syncClientMock.pullChanges.mockResolvedValueOnce({ configs: [] });
    await act(() => result.current.sync.syncConfigs([], 'book', undefined, 'pull'));
    expect(result.current.line.label).toBe('Synced a few seconds ago');
  });

  test('says that a sync failed when only its pull did, whichever ends first', async () => {
    const { result } = open();
    syncClientMock.pullChanges.mockRejectedValueOnce(new Error('offline'));
    syncClientMock.pushChanges.mockResolvedValueOnce({ configs: [] } as never);
    await act(() => result.current.sync.syncConfigs([{}] as never, 'book', undefined, 'both'));
    expect(result.current.line.label).toBe('Sync failed');

    act(() => {
      const { begin, end } = useReadestSyncStore.getState();
      begin(BOOK);
      begin(BOOK);
      end(BOOK, 'offline');
      end(BOOK, null);
    });
    expect(result.current.line.label).toBe('Sync failed');
  });

  test('leaves out the sync of another book', async () => {
    const { result } = open('book-2');
    syncClientMock.pullChanges.mockRejectedValueOnce(new Error('offline'));
    await act(() => result.current.sync.syncConfigs([], 'other', undefined, 'pull'));
    expect(result.current.line.label).toBe('Synced 5 hours ago');
  });
});
