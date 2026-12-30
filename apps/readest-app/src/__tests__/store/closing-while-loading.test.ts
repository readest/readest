// Issue #10123: a book closed while it was loading came back to the reader's state once it had
// loaded, or failed to, and then counted as open.
import { beforeEach, describe, expect, test, vi } from 'vitest';

const h = vi.hoisted(() => ({ finish: (_error?: Error) => {}, destroy: vi.fn() }));

vi.mock('@/libs/document', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/libs/document')>()),
  DocumentLoader: vi.fn(function () {
    const book = { metadata: { title: 'Rain' }, sections: [], toc: [], destroy: h.destroy };
    const opened = new Promise((resolve, reject) => {
      h.finish = (error) => (error ? reject(error) : resolve({ book, format: 'EPUB' }));
    });
    return { open: () => opened };
  }),
}));

import { DocumentLoader } from '@/libs/document';
import type { EnvConfigType } from '@/services/environment';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { Book, BookConfig } from '@/types/book';
import type { SystemSettings } from '@/types/settings';

const appService = {
  loadBookContent: async () => ({ file: new File([], 'book.epub') }),
  resolveNativeBookFilePath: async () => null,
  loadBookConfig: async () => ({ viewSettings: {}, updatedAt: 1 }) as unknown as BookConfig,
  getBookFileStamp: async () => null,
  loadBookCache: async () => null,
  loadBookNav: async () => null,
  saveBookNav: async () => {},
};
const envConfig = { getAppService: async () => appService } as unknown as EnvConfigType;
const store = () => useReaderStore.getState();
const bookData = () => useBookDataStore.getState().booksData['rain'];

describe('closing a book while it is loading', () => {
  beforeEach(() => {
    vi.mocked(DocumentLoader).mockClear();
    h.destroy.mockClear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    useSettingsStore.setState({ settings: { globalViewSettings: {} } as SystemSettings });
    useLibraryStore
      .getState()
      .setLibrary([{ hash: 'rain', format: 'EPUB', title: 'Rain', metaHash: 'm' } as Book]);
    useBookDataStore.setState({ booksData: {} });
    useReaderStore.setState({ viewStates: {}, bookKeys: ['rain-1'] });
  });

  // As a function, so that awaiting it doesn't await the load.
  const close = async () => {
    const opening = store().initViewState(envConfig, 'rain', 'rain-1');
    await vi.waitFor(() => expect(DocumentLoader).toHaveBeenCalled());
    store().clearViewState('rain-1');
    return () => opening;
  };

  test('leaves it closed once it has loaded', async () => {
    const opening = await close();
    h.finish();
    await opening();
    expect(store().viewStates).toEqual({});
    expect(store().areBooksOpen(['rain'])).toBe(false);
    expect(bookData()).toBeUndefined();
  });

  // A PDF keeps its worker and the parsed file until then (#5387).
  test('releases the document it has loaded', async () => {
    const opening = await close();
    h.finish();
    await opening();
    expect(h.destroy).toHaveBeenCalledOnce();
  });

  test('leaves the document of a pane that is still open alone', async () => {
    const first = store().initViewState(envConfig, 'rain', 'rain-1');
    await vi.waitFor(() => expect(DocumentLoader).toHaveBeenCalled());
    h.finish();
    await first;
    const second = store().initViewState(envConfig, 'rain', 'rain-2', false);
    store().clearViewState('rain-2');
    await second;
    expect(Object.keys(store().viewStates)).toEqual(['rain-1']);
    expect(DocumentLoader).toHaveBeenCalledOnce();
    expect(h.destroy).not.toHaveBeenCalled();
  });

  test('says nothing when the load fails', async () => {
    const opening = await close();
    h.finish(new Error('gone'));
    await expect(opening()).resolves.toBeUndefined();
    expect(store().viewStates).toEqual({});
  });

  test('does not get in the way of opening it again meanwhile', async () => {
    const first = await close();
    const finishFirst = h.finish;
    useReaderStore.setState({ bookKeys: ['rain-2'] });
    vi.mocked(DocumentLoader).mockClear();
    const second = store().initViewState(envConfig, 'rain', 'rain-2');
    await vi.waitFor(() => expect(DocumentLoader).toHaveBeenCalled());
    finishFirst();
    await first();
    expect(store().viewStates['rain-2']!.loading).toBe(true);
    h.finish();
    await second;
    expect(Object.keys(store().viewStates)).toEqual(['rain-2']);
    expect(store().viewStates['rain-2']).toMatchObject({ key: 'rain-2', loading: false });
    expect(bookData()).toBeDefined();
  });

  test('a load that fails with the book open still says so', async () => {
    const opening = store().initViewState(envConfig, 'rain', 'rain-1');
    await vi.waitFor(() => expect(DocumentLoader).toHaveBeenCalled());
    h.finish(new Error('gone'));
    await expect(opening).rejects.toThrow('gone');
    expect(store().viewStates['rain-1']!.error).toBe('Failed to load book.');
  });
});
