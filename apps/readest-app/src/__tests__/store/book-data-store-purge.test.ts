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
import { discardDeletedDownload, getPurgeCount } from '@/services/deletedDownload';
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
const row = (hash: string) => ({ hash, title: hash, progress: [3, 10], updatedAt: 1 }) as Book;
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
    useLibraryStore.getState().setLibrary(['open', 'other', 'shelved'].map(row));
    const data = (id: string) => ({
      id,
      book: null,
      file: null,
      config,
      bookDoc: null,
      isFixedLayout: false,
    });
    useBookDataStore.setState({
      booksData: { open: data('open'), other: data('other'), back: data('back') },
    });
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

  // Delete All Books in a reader window, while the library window downloads.
  test('is erased again when its download ends here', async () => {
    const deleteBook = vi.fn(async () => {});
    const purgesBefore = getPurgeCount('shelved');
    await purge('shelved', { from: 'reader-1', to: 'main' });

    const current = useLibraryStore.getState().getBookByHash('shelved');
    const appService = { deleteBook } as unknown as AppService;
    expect(await discardDeletedDownload(appService, row('shelved'), current, purgesBefore)).toBe(
      true,
    );
    expect(deleteBook).toHaveBeenCalledWith(expect.objectContaining({ hash: 'shelved' }), 'purge');
  });

  test('keeps its row where it was purged', async () => {
    await purge('open', { from: 'main', to: 'main' });
    expect(shelf()).toEqual(['open', 'other', 'shelved']);
  });

  // Delete All Books purges every book, then empties the library on disk: a
  // row left here would be saved back.
  test('leaves the library of a window it is not open in', async () => {
    await purge('shelved', { from: 'main', to: 'reader-1' });
    expect(shelf()).toEqual(['open', 'other']);
  });

  // That save read the library before the purge was written to it.
  test('is not saved again after a library save that saw only a delete', async () => {
    await save('open');
    saveLibraryBooks.mockImplementationOnce(async ([book], options) => {
      await purge('open', { from: 'main', to: 'reader-1' });
      options!.reading!.onDeleted({ ...book!, deletedAt: 5 });
    });
    await flushPendingLibrarySave();
    saveBookConfig.mockClear();

    await save('open');
    expect(saveBookConfig).not.toHaveBeenCalled();
  });

  // Deleted but not purged, it is still saved here for its next import. Then it
  // was imported again and purged. A book of its own: the window remembers the
  // purges above, and an older delete doesn't undo one.
  test('is not saved again though an earlier delete took its row', async () => {
    useLibraryStore.getState().setLibrary(['back', 'other'].map(row));
    saveLibraryBooks.mockImplementationOnce(async ([book], options) =>
      options!.reading!.onDeleted({ ...book!, deletedAt: 5 }),
    );
    await save('back');
    await flushPendingLibrarySave();
    expect(shelf()).toEqual(['other']);
    saveBookConfig.mockClear();
    await save('back');
    expect(saveBookConfig).toHaveBeenCalledTimes(1);

    await purge('back', { from: 'main', to: 'reader-1' });
    saveBookConfig.mockClear();
    await save('back');
    expect(saveBookConfig).not.toHaveBeenCalled();
  });

  // Imported again and back on this window's shelf, then deleted but kept.
  test('is saved again once a later delete keeps it', async () => {
    await purge('open', { from: 'main', to: 'reader-1' });
    useLibraryStore.getState().setLibrary([row('open'), ...useLibraryStore.getState().library]);
    await save('open');
    saveLibraryBooks.mockImplementationOnce(async ([book], options) =>
      options!.reading!.onDeleted({ ...book!, deletedAt: Date.now() + 1000 }),
    );
    await flushPendingLibrarySave();
    saveBookConfig.mockClear();

    await save('open');
    expect(saveBookConfig).toHaveBeenCalledTimes(1);
  });
});
