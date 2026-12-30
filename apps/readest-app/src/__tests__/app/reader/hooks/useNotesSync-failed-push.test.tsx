// @vitest-environment happy-dom
// Issue #10119: after a failed upload the notes of other devices were still pulled, which moved
// the time of the last sync past the change that wasn't sent. It was never sent after that.
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('@/app/reader/hooks/useWindowActiveChanged', () => ({ useWindowActiveChanged: () => {} }));

const client = vi.hoisted(() => ({ pullChanges: vi.fn(), pushChanges: vi.fn() }));
vi.mock('@/context/SyncContext', () => ({ useSyncContext: () => ({ syncClient: client }) }));

import { useNotesSync } from '@/app/reader/hooks/useNotesSync';
import { useBookDataStore } from '@/store/bookDataStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { Book, BookNote } from '@/types/book';
import type { DBBookNote } from '@/types/records';
import type { SystemSettings } from '@/types/settings';
import { eventDispatcher } from '@/utils/event';
import { transformBookNoteToDB } from '@/utils/transform';

const NOW = Date.UTC(2026, 11, 30, 12);
const SYNCED = NOW - 60_000;
const note = (id: string, changed: number, more: Partial<BookNote> = {}): BookNote => ({
  id,
  type: 'annotation',
  bookHash: 'h1',
  metaHash: 'm1',
  cfi: `epubcfi(/6/4!/4/2/${id.length}:0)`,
  page: 1,
  text: id,
  note: '',
  createdAt: SYNCED - 1000,
  updatedAt: changed,
  ...more,
});
const getConfig = () => useBookDataStore.getState().getConfig('h1-key')!;
const sentIds = () =>
  client.pushChanges.mock.calls.map(([{ notes }]) => notes.map(({ id }: BookNote) => id));

describe('useNotesSync after an upload that failed', () => {
  // What other devices have sent, as the server hands it out.
  let server: DBBookNote[];

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.clear();
    server = [];
    client.pushChanges.mockReset().mockImplementation(async ({ notes }) => ({
      books: null,
      configs: null,
      notes: notes.map((sent: BookNote) => transformBookNoteToDB(sent, 'u1')),
    }));
    client.pullChanges.mockReset().mockImplementation(async (since: number) => ({
      notes: server.filter((row) => Date.parse(row.updated_at!) > since),
    }));
    const settings = { version: 1, lastSyncedAtNotes: SYNCED } as SystemSettings;
    useSettingsStore.setState({ settings, saveSettings: async () => {} });
    useBookDataStore.setState({
      booksData: {
        h1: {
          id: 'h1',
          // Fixed layout: no xpointers, whose first try sends a note again by itself.
          book: { hash: 'h1', metaHash: 'm1', format: 'PDF' } as Book,
          file: null,
          bookDoc: null,
          isFixedLayout: true,
          config: {
            updatedAt: SYNCED,
            location: 'epubcfi(/6/4!/4/2/1:0)',
            lastSyncedAtNotes: SYNCED,
            booknotes: [
              note('edited', NOW - 3000),
              note('gone', SYNCED, { deletedAt: NOW - 2000 }),
            ],
          },
        },
      },
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const syncAgain = async () => {
    vi.setSystemTime(Date.now() + 60_000);
    await eventDispatcher.dispatch('sync-book-notes', { bookKey: 'h1-key' });
    await act(() => vi.advanceTimersByTimeAsync(6000));
  };

  test('sends the change with the next sync', async () => {
    client.pushChanges.mockRejectedValueOnce(new Error('Server error'));
    server = [transformBookNoteToDB(note('from another device', NOW - 1000), 'u1')];
    renderHook(() => useNotesSync('h1-key'));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(sentIds()).toEqual([['edited', 'gone']]);

    await syncAgain();
    expect(sentIds()[1]).toEqual(['edited', 'gone']);
    // The other device's note comes with it, and all of it is done.
    expect(
      getConfig()
        .booknotes!.map(({ id }) => id)
        .sort(),
    ).toEqual(['edited', 'from another device', 'gone']);
  });

  test('sends it once when the upload gets through', async () => {
    server = [transformBookNoteToDB(note('from another device', NOW - 1000), 'u1')];
    renderHook(() => useNotesSync('h1-key'));
    await act(() => vi.advanceTimersByTimeAsync(0));
    await syncAgain();
    expect(
      sentIds()
        .flat()
        .filter((id) => id === 'gone'),
    ).toEqual(['gone']);
  });
});
