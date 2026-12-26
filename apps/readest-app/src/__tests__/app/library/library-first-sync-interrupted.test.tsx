// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { Book } from '@/types/book';
import type { SystemSettings } from '@/types/settings';

/**
 * The pull cursor is saved as soon as the rows arrive, and the books are then
 * added ten at a time, each batch after its covers. An app closed in between
 * never got the rest: the next launch pulled only the changes since that cursor.
 */

const DAY = 86_400_000;
const disk = vi.hoisted(() => ({ settings: '{}', library: '[]' }));
const net = vi.hoisted(() => ({
  rows: [] as { book_hash: string; synced_at: string }[],
  // Cover batches served before the network stalls.
  coverBatches: Infinity,
  pulls: [] as number[],
}));

const appService = vi.hoisted(() => ({
  saveLibraryBooks: vi.fn(async (books: unknown[]) => {
    disk.library = JSON.stringify(books);
  }),
  saveSettings: vi.fn(async (settings: unknown) => {
    disk.settings = JSON.stringify(settings);
  }),
  generateCoverImageUrl: vi.fn(async () => 'blob:cover'),
  downloadBookCovers: vi.fn(async (books: Book[]) => {
    if (net.coverBatches-- <= 0) await new Promise(() => {});
    for (const book of books) book.coverDownloadedAt = 1;
  }),
}));
const env = vi.hoisted(() => ({ envConfig: {} as Record<string, unknown> }));
env.envConfig['getAppService'] = async () => appService;

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
const auth = vi.hoisted(() => ({ user: { id: 'u' } }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: env.envConfig, appService }),
}));
const syncClient = vi.hoisted(() => ({
  pullChanges: vi.fn(async (since: number, _t: string, _b?: string, _m?: string, limit = 1000) => {
    net.pulls.push(since);
    const rows = net.rows.filter((r) => Date.parse(r.synced_at) > since).slice(0, limit);
    return { books: rows, configs: null, notes: null };
  }),
  pushChanges: vi.fn(async () => ({ books: [], configs: null, notes: null })),
}));
vi.mock('@/context/SyncContext', () => ({ useSyncContext: () => ({ syncClient }) }));
const _ = vi.hoisted(() => (s: string) => s);
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => _ }));
vi.mock('@/services/sync/syncCategories', () => ({ isSyncCategoryEnabled: () => true }));
vi.mock('@/services/sync/cloudSyncProvider', () => ({
  isReadestCloudEnabled: () => true,
  getActiveFileSyncBackends: () => [],
}));
vi.mock('@/services/sync/file/runLibrarySync', () => ({ runFileLibrarySyncPass: vi.fn() }));

const { useBooksSync } = await import('@/app/library/hooks/useBooksSync');
const { useLibraryStore } = await import('@/store/libraryStore');
const { useSettingsStore } = await import('@/store/settingsStore');

const settle = (ms = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const shelf = () => (JSON.parse(disk.library) as Book[]).length;

const launch = async () => {
  useLibraryStore.setState({
    library: JSON.parse(disk.library),
    libraryLoaded: true,
    isSyncing: false,
  });
  useSettingsStore.setState({ settings: JSON.parse(disk.settings) as SystemSettings });
  const hook = renderHook(() => useBooksSync());
  await settle(30_000);
  return hook;
};
const kill = () => cleanup();

beforeEach(() => {
  vi.useFakeTimers();
  const now = Date.now();
  disk.settings = JSON.stringify({ version: 1, lastSyncedAtBooks: 0 });
  disk.library = '[]';
  net.pulls = [];
  net.coverBatches = Infinity;
  net.rows = Array.from({ length: 777 }, (_v, i) => {
    const at = new Date(now - 100 * DAY + i * 1000).toISOString();
    return {
      user_id: 'u',
      book_hash: `h${i}`,
      format: 'EPUB',
      title: `B${i}`,
      author: 'A',
      created_at: at,
      updated_at: at,
      synced_at: i === 776 ? new Date(now - 60_000).toISOString() : at,
      uploaded_at: at,
      deleted_at: null,
    };
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const cursorAge = () => (Date.now() - net.pulls[0]!) / DAY;

describe('a first library sync interrupted while adding books', () => {
  it('adds the rest after a relaunch', async () => {
    net.coverBatches = 20;
    await launch();
    expect(shelf()).toBe(200);
    kill();

    net.coverBatches = Infinity;
    net.pulls = [];
    await launch();
    expect(shelf()).toBe(777);
  });

  it('adds the rest after more than one interruption', async () => {
    for (const batches of [20, 0, 15]) {
      net.coverBatches = batches;
      await launch();
      kill();
    }
    expect(shelf()).toBe(350);

    net.coverBatches = Infinity;
    await launch();
    expect(shelf()).toBe(777);
  });

  it('pulls only recent changes again once every book is added', async () => {
    await launch();
    expect(shelf()).toBe(777);
    kill();

    net.pulls = [];
    await launch();
    expect(cursorAge()).toBeLessThan(1.1);
  });

  it('does not start over when the library reopens while books are being added', async () => {
    net.coverBatches = 20;
    await launch();
    // Opening a book unmounts the library; the books keep being added.
    cleanup();
    net.pulls = [];
    renderHook(() => useBooksSync());
    await settle(1000);
    expect(cursorAge()).toBeLessThan(1.1);
  });
});
