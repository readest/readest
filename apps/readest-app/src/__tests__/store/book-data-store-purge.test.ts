// @vitest-environment happy-dom
import { beforeEach, describe, expect, test, vi } from 'vitest';

const h = vi.hoisted(() => ({
  label: '',
  sent: undefined as unknown,
  receive: (_event: { payload: unknown }) => {},
}));
vi.mock('@tauri-apps/api/event', () => ({
  emit: async (_event: string, payload: unknown) => void (h.sent = payload),
  listen: async (_event: string, receive: typeof h.receive) => void (h.receive = receive),
}));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: h.label }) }));
vi.mock('@/services/environment', () => ({ isTauriAppPlatform: () => true }));

import {
  broadcastBookPurge,
  flushPendingLibrarySave,
  useBookDataStore,
} from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import type { EnvConfigType } from '@/services/environment';
import type { Book, BookConfig } from '@/types/book';
import type { SystemSettings } from '@/types/settings';
import type { AppService } from '@/types/system';

const config: BookConfig = { progress: [3, 10], updatedAt: 1 };
const saveBookConfig = vi.fn(async (_book: Book) => {});
const saveLibraryBooks = vi.fn<AppService['saveLibraryBooks']>(async () => {});
const envConfig = {
  getAppService: async () => ({ saveBookConfig, saveLibraryBooks }),
} as unknown as EnvConfigType;
const save = (hash: string) =>
  useBookDataStore.getState().saveConfig(envConfig, `${hash}-view`, config, {} as SystemSettings);
const shelf = () => useLibraryStore.getState().library.map((book) => book.hash);

const purge = async (hash: string, { from, to }: { from: string; to: string }) => {
  h.label = from;
  await broadcastBookPurge(hash);
  h.label = to;
  h.receive({ payload: h.sent });
};

describe('a book purged in another window', () => {
  beforeEach(() => {
    saveBookConfig.mockClear();
    const books = ['open', 'other', 'shelved'].map(
      (hash) => ({ hash, title: hash, progress: [3, 10], updatedAt: 1 }) as Book,
    );
    useLibraryStore.getState().setLibrary(books);
    const data = (id: string) => ({
      id,
      book: null,
      file: null,
      config,
      bookDoc: null,
      isFixedLayout: false,
    });
    useBookDataStore.setState({ booksData: { open: data('open'), other: data('other') } });
  });

  // Its folder is gone: saving would write the progress back, or fail and keep
  // the reader window from closing.
  test('is not saved again by the window it is open in', async () => {
    await purge('open', { from: 'main', to: 'reader-1' });

    await save('open');
    expect(saveBookConfig).not.toHaveBeenCalled();
    expect(shelf()).toEqual(['other', 'shelved']);

    await save('other');
    expect(saveBookConfig.mock.calls.map(([book]) => book.hash)).toEqual(['other']);
  });

  test('keeps its row where it was purged or is not open', async () => {
    await purge('open', { from: 'main', to: 'main' });
    await purge('shelved', { from: 'main', to: 'reader-1' });
    expect(shelf()).toEqual(['open', 'other', 'shelved']);
  });

  // Deleted but not purged, it is still saved here for its next import. Then it
  // was imported again and purged.
  test('is not saved again though an earlier delete took its row', async () => {
    saveLibraryBooks.mockImplementationOnce(async ([book], options) =>
      options!.reading!.onDeleted({ ...book!, deletedAt: 5 }),
    );
    await save('open');
    await flushPendingLibrarySave();
    expect(shelf()).toEqual(['other', 'shelved']);

    await purge('open', { from: 'main', to: 'reader-1' });
    saveBookConfig.mockClear();
    await save('open');
    expect(saveBookConfig).not.toHaveBeenCalled();
  });
});
