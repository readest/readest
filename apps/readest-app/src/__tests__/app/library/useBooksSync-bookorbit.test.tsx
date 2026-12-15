// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

import type { Book } from '@/types/book';
import {
  makeBookOrbitAudioFilePath,
  makeBookOrbitServerKey,
} from '@/services/bookorbit/audiobookId';

const SERVER_A_URL = 'https://bookorbit-a.example.com';
const SERVER_B_URL = 'https://bookorbit-b.example.com';
const SERVER_A_KEY = makeBookOrbitServerKey(SERVER_A_URL)!;
const SERVER_B_KEY = makeBookOrbitServerKey(SERVER_B_URL)!;

const appService = vi.hoisted(() => ({
  saveLibraryBooks: vi.fn(async () => {}),
  generateCoverImageUrl: vi.fn(async () => 'blob:cover'),
  downloadBookCovers: vi.fn(async () => {}),
}));

const syncState = vi.hoisted(() => ({
  useSyncInited: true,
  syncedBooks: null as Book[] | null,
  syncBooks: vi.fn(async (_books?: Book[], _op?: string, _since?: number) => 0),
  lastSyncedAtBooks: 1000,
}));

const contexts = vi.hoisted(() => ({
  auth: { user: { id: 'user-1' } },
  envConfig: {},
}));

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => contexts.auth,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: contexts.envConfig, appService }),
}));

vi.mock('@/context/SyncContext', () => ({
  useSyncContext: () => ({ syncClient: {} }),
}));

const translate = vi.hoisted(() => (text: string) => text);
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => translate,
}));

vi.mock('@/hooks/useSync', () => ({
  useSync: () => syncState,
}));

vi.mock('@/services/sync/cloudSyncProvider', () => ({
  isReadestCloudEnabled: () => true,
  getActiveFileSyncBackends: () => [],
}));

vi.mock('@/services/sync/file/runLibrarySync', () => ({
  runFileLibrarySyncPass: vi.fn(async () => null),
}));

vi.mock('@/services/audiobookshelf/librarySync', () => ({
  fetchAbsBookCover: vi.fn(async () => false),
}));

vi.mock('@/services/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/constants')>()),
  SYNC_BOOKS_INTERVAL_SEC: 0,
}));

const { useBooksSync } = await import('@/app/library/hooks/useBooksSync');
const { transformBookFromDB } = await import('@/utils/transform');
const { useLibraryStore } = await import('@/store/libraryStore');
const { useSettingsStore } = await import('@/store/settingsStore');

const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
};

const makeBook = (over: Partial<Book> & Pick<Book, 'hash'>): Book => ({
  format: 'EPUB',
  title: 'Title',
  author: 'Author',
  createdAt: 1000,
  updatedAt: 1000,
  ...over,
});

const makeBookOrbitAudioBook = (
  over: Partial<Book> &
    Pick<Book, 'hash'> & {
      bookId?: number;
      serverUrl?: string;
      serverKey?: string;
    },
): Book => {
  const { bookId = 42, serverUrl = SERVER_A_URL, serverKey = SERVER_A_KEY, ...rest } = over;
  const audioPath = makeBookOrbitAudioFilePath(bookId, serverKey);
  return makeBook({
    format: 'BOOKORBIT',
    filePath: audioPath,
    title: 'BookOrbit Audiobook',
    duration: 3600,
    ...rest,
    metadata: {
      title: 'BookOrbit Audiobook',
      author: 'Author',
      language: 'en',
      bookOrbitSource: audioPath,
      ...(serverUrl ? { bookOrbitServerUrl: serverUrl } : {}),
      ...rest.metadata,
    },
  });
};

const setBookOrbitSettings = (bookorbit: Record<string, unknown> | undefined) => {
  const current = useSettingsStore.getState().settings;
  useSettingsStore.setState({
    settings: {
      ...current,
      bookorbit: bookorbit as unknown as typeof current.bookorbit,
    },
  });
};

beforeEach(() => {
  vi.clearAllMocks();
  syncState.useSyncInited = true;
  syncState.syncedBooks = null;
  syncState.lastSyncedAtBooks = 1000;
  useLibraryStore.setState({ library: [], libraryLoaded: false, isSyncing: false });
  setBookOrbitSettings(undefined);
});

afterEach(() => {
  cleanup();
});

describe('useBooksSync BookOrbit push filtering', () => {
  it('excludes live BookOrbit audiobooks and unsynced deletions, but pushes previously synced user-deletion tombstones', async () => {
    useLibraryStore.getState().setLibrary([
      makeBookOrbitAudioBook({
        hash: 'bo-live',
        bookId: 101,
        deletedAt: null,
        updatedAt: 2000,
      }),
      makeBookOrbitAudioBook({
        hash: 'bo-deleted-unsynced',
        bookId: 102,
        deletedAt: 2000,
        syncedAt: undefined,
        updatedAt: 2000,
      }),
      makeBookOrbitAudioBook({
        hash: 'bo-deleted-synced',
        bookId: 103,
        deletedAt: 2000,
        syncedAt: 1500,
        updatedAt: 2000,
      }),
      makeBookOrbitAudioBook({
        hash: 'bo-sync-removed',
        bookId: 104,
        deletedAt: 2000,
        syncedAt: 1500,
        updatedAt: 2000,
        metadata: {
          title: 'BookOrbit Audiobook',
          author: 'Author',
          language: 'en',
          bookOrbitSource: makeBookOrbitAudioFilePath(104, SERVER_A_KEY),
          bookOrbitSyncRemoved: true,
        },
      }),
      makeBookOrbitAudioBook({
        hash: 'bo-merged',
        bookId: 105,
        deletedAt: 2000,
        syncedAt: 1500,
        updatedAt: 2000,
        metadata: {
          title: 'BookOrbit Audiobook',
          author: 'Author',
          language: 'en',
          bookOrbitSource: makeBookOrbitAudioFilePath(105, SERVER_A_KEY),
          bookOrbitMergedHash: 'target-hash',
        },
      }),
      makeBook({ hash: 'regular-1', updatedAt: 2000 }),
    ]);

    const { result } = renderHook(() => useBooksSync());
    await result.current.pushLibrary();

    const pushed = new Map(
      syncState.syncBooks.mock.calls
        .filter((call) => call[1] === 'push' || call[1] === 'both')
        .flatMap((call) => (call[0] ?? []) as Book[])
        .map((book) => [book.hash, book]),
    );

    expect([...pushed.keys()].sort()).toEqual(['bo-deleted-synced', 'regular-1']);
    const tombstone = pushed.get('bo-deleted-synced')!;
    expect(tombstone.deletedAt).toBe(2000);
    expect(tombstone.filePath).toBeUndefined();
  });
});

describe('useBooksSync BookOrbit connection matching on cloud pull', () => {
  it('shelves a pulled BookOrbit audiobook when the configured BookOrbit connection matches', async () => {
    setBookOrbitSettings({
      enabled: true,
      serverUrl: `${SERVER_A_URL}/`,
      apiKey: 'secret-api-key',
    });
    useLibraryStore.setState({ libraryLoaded: true });
    syncState.syncedBooks = [
      makeBookOrbitAudioBook({
        hash: 'bo-match',
        bookId: 42,
        serverUrl: SERVER_A_URL,
        serverKey: SERVER_A_KEY,
        uploadedAt: null,
        updatedAt: 3000,
      }),
    ];

    renderHook(() => useBooksSync());

    await waitFor(() => {
      const shelved = useLibraryStore.getState().library.find((b) => b.hash === 'bo-match');
      expect(shelved).toBeDefined();
      expect(shelved?.filePath).toBe(makeBookOrbitAudioFilePath(42, SERVER_A_KEY));
    });
  });

  it('does not shelve pulled BookOrbit audiobooks when serverUrl or serverKey mismatches', async () => {
    setBookOrbitSettings({
      enabled: true,
      serverUrl: SERVER_A_URL,
      apiKey: 'secret-api-key',
    });
    useLibraryStore.setState({ libraryLoaded: true });
    syncState.syncedBooks = [
      makeBookOrbitAudioBook({
        hash: 'bo-wrong-url',
        bookId: 43,
        serverUrl: SERVER_B_URL,
        serverKey: SERVER_A_KEY,
        uploadedAt: null,
        updatedAt: 3000,
      }),
      makeBookOrbitAudioBook({
        hash: 'bo-wrong-key',
        bookId: 44,
        serverUrl: '',
        serverKey: SERVER_B_KEY,
        uploadedAt: null,
        updatedAt: 3000,
      }),
      makeBook({ hash: 'regular-control', uploadedAt: 2500, updatedAt: 3000 }),
    ];

    renderHook(() => useBooksSync());

    await waitFor(() => {
      expect(useLibraryStore.getState().library.some((b) => b.hash === 'regular-control')).toBe(
        true,
      );
    });

    const hashes = useLibraryStore.getState().library.map((b) => b.hash);
    expect(hashes).not.toContain('bo-wrong-url');
    expect(hashes).not.toContain('bo-wrong-key');
  });

  it('does not shelve a pulled BookOrbit audiobook when BookOrbit is disabled or lacks credentials', async () => {
    setBookOrbitSettings({
      enabled: true,
      serverUrl: SERVER_A_URL,
      apiKey: '',
      password: '',
      userkey: '',
    });
    useLibraryStore.setState({ libraryLoaded: true });
    syncState.syncedBooks = [
      makeBookOrbitAudioBook({
        hash: 'bo-no-creds',
        bookId: 45,
        serverUrl: SERVER_A_URL,
        serverKey: SERVER_A_KEY,
        uploadedAt: null,
        updatedAt: 3000,
      }),
      makeBook({ hash: 'regular-control-2', uploadedAt: 2500, updatedAt: 3000 }),
    ];

    renderHook(() => useBooksSync());

    await waitFor(() => {
      expect(useLibraryStore.getState().library.some((b) => b.hash === 'regular-control-2')).toBe(
        true,
      );
    });

    expect(useLibraryStore.getState().library.some((b) => b.hash === 'bo-no-creds')).toBe(false);
  });

  it('rejects unscoped cloud BookOrbit audiobooks missing both serverUrl and serverKey, and transformBookFromDB scopes legacy paths using bookOrbitServerUrl', async () => {
    setBookOrbitSettings({
      enabled: true,
      serverUrl: SERVER_A_URL,
      apiKey: 'secret-api-key',
    });
    useLibraryStore.setState({ libraryLoaded: true });

    const unscopedAudio = makeBook({
      hash: 'bo-unscoped',
      format: 'BOOKORBIT',
      filePath: 'bookorbit://77',
      duration: 3600,
      uploadedAt: null,
      updatedAt: 3000,
      metadata: {
        title: 'Unscoped Audiobook',
        author: 'Author',
        language: 'en',
        bookOrbitSource: 'bookorbit://77',
      },
    });
    syncState.syncedBooks = [
      unscopedAudio,
      makeBook({ hash: 'regular-control-3', uploadedAt: 2500, updatedAt: 3000 }),
    ];

    renderHook(() => useBooksSync());

    await waitFor(() => {
      expect(useLibraryStore.getState().library.some((b) => b.hash === 'regular-control-3')).toBe(
        true,
      );
    });
    expect(useLibraryStore.getState().library.some((b) => b.hash === 'bo-unscoped')).toBe(false);

    const restored = transformBookFromDB({
      book_hash: 'bo-restored',
      format: 'BOOKORBIT',
      title: 'Restored Audiobook',
      author: 'Author',
      metadata: JSON.stringify({
        title: 'Restored Audiobook',
        author: 'Author',
        language: 'en',
        bookOrbitSource: 'bookorbit://77',
        bookOrbitServerUrl: SERVER_A_URL,
      }),
      created_at: new Date(1000).toISOString(),
      updated_at: new Date(2000).toISOString(),
    } as never);
    expect(restored.filePath).toBe(makeBookOrbitAudioFilePath(77, SERVER_A_KEY));
  });
});

describe('useBooksSync zero-to-positive cursor transition', () => {
  it('runs auto-sync when lastSyncedAtBooks transitions from 0 to a positive timestamp without library changing', async () => {
    syncState.useSyncInited = true;
    syncState.lastSyncedAtBooks = 0;
    useLibraryStore.setState({
      library: [makeBook({ hash: 'pending-local', updatedAt: 2000 })],
      libraryLoaded: true,
      isSyncing: false,
    });

    const { rerender } = renderHook(() => useBooksSync());
    await flush();

    // While cursor is 0, auto-sync ('both') must not run.
    const bothCallsBefore = syncState.syncBooks.mock.calls.filter((call) => call[1] === 'both');
    expect(bothCallsBefore).toHaveLength(0);

    // Cursor transitions 0 -> 1500 without `library` changing.
    syncState.lastSyncedAtBooks = 1500;
    rerender();

    await waitFor(() => {
      const bothCallsAfter = syncState.syncBooks.mock.calls.filter((call) => call[1] === 'both');
      expect(bothCallsAfter).toHaveLength(1);
      expect(bothCallsAfter[0]?.[0]?.map((b: Book) => b.hash)).toEqual(['pending-local']);
    });
  });
});
