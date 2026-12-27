// With one book in two panes the first one saves: its page and its look are the
// book's. When it is closed, the pane left open has to take over.
import { beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('@/libs/document', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/libs/document')>()),
  DocumentLoader: vi.fn(function () {
    const book = { metadata: { title: 'Rain' }, sections: [], toc: [] };
    return { open: async () => ({ book, format: 'EPUB' }) };
  }),
}));

import type { EnvConfigType } from '@/services/environment';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { Book, BookConfig, ViewSettings } from '@/types/book';
import type { SystemSettings } from '@/types/settings';

const FIRST = 'rain-1';
const SECOND = 'rain-2';
const OTHER = 'snow-1';
const appService = {
  loadBookContent: async () => ({ file: new File([], 'book.epub') }),
  resolveNativeBookFilePath: async () => null,
  loadBookConfig: async () =>
    ({ viewSettings: { defaultFontSize: 16 }, updatedAt: 1 }) as unknown as BookConfig,
  getBookFileStamp: async () => null,
  loadBookCache: async () => null,
  saveBookCache: async () => {},
  loadBookNav: async () => null,
  saveBookNav: async () => {},
};
const envConfig = { getAppService: async () => appService } as unknown as EnvConfigType;
const store = () => useReaderStore.getState();
const open = (key: string, isPrimary: boolean) =>
  store().initViewState(envConfig, key.split('-')[0]!, key, isPrimary);
const turnTo = (key: string, page: number) => {
  const at = { current: page - 1, next: page, total: 80 };
  store().setProgress(
    key,
    `page-${page}`,
    {} as never,
    undefined,
    { current: 0, total: 3 } as never,
    at as never,
    {} as never,
    {} as Range,
    page / 80,
  );
};
const saved = () => {
  const { location, progress, viewSettings } = useBookDataStore.getState().getConfig(FIRST)!;
  return [location, progress, viewSettings?.defaultFontSize];
};

describe('closing one of two panes of a book', () => {
  beforeEach(async () => {
    const settings = { globalViewSettings: {} } as SystemSettings;
    useSettingsStore.setState({ settings });
    useLibraryStore
      .getState()
      .setLibrary(
        ['rain', 'snow'].map(
          (hash) => ({ hash, format: 'EPUB', title: hash, metaHash: hash }) as Book,
        ),
      );
    useBookDataStore.setState({ booksData: {} });
    useReaderStore.setState({ viewStates: {}, bookKeys: [OTHER, FIRST, SECOND] });
    await open(OTHER, true);
    await open(FIRST, true);
  });

  test('the one left open saves its page and its look from then on', async () => {
    await open(SECOND, false);
    const look = { ...store().getViewSettings(SECOND), defaultFontSize: 30 } as ViewSettings;
    store().setViewSettings(SECOND, look);
    turnTo(FIRST, 7);
    turnTo(SECOND, 40);
    expect(saved()).toEqual(['page-7', [7, 80], 16]);
    store().clearViewState(FIRST);
    // It can be closed without another page turn.
    expect(saved()).toEqual(['page-40', [40, 80], 30]);
    turnTo(SECOND, 41);
    expect(saved()).toEqual(['page-41', [41, 80], 30]);
  });

  test('closing the second changes nothing about the book', async () => {
    await open(SECOND, false);
    turnTo(FIRST, 7);
    turnTo(SECOND, 40);
    store().clearViewState(SECOND);
    expect(saved()).toEqual(['page-7', [7, 80], 16]);
    expect(store().getViewState(FIRST)!.isPrimary).toBe(true);
  });

  test('a page only previewed in the one left open isn’t where the book was read', async () => {
    await open(SECOND, false);
    turnTo(FIRST, 7);
    turnTo(SECOND, 40);
    store().setPreviewMode(SECOND, true);
    store().clearViewState(FIRST);
    expect(saved()).toEqual(['page-7', [7, 80], 16]);
    expect(store().getViewState(SECOND)!.isPrimary).toBe(true);
  });

  test('the second takes over while it is still opening', async () => {
    const opened = open(SECOND, false);
    store().clearViewState(FIRST);
    await opened;
    turnTo(SECOND, 40);
    expect(saved()).toEqual(['page-40', [40, 80], 16]);
  });
});
