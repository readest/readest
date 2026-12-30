// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from 'vitest';
import { saveViewSettings } from '@/helpers/settings';
import { DEFAULT_BOOK_SEARCH_CONFIG } from '@/services/constants';
import type { EnvConfigType } from '@/services/environment';
import { getDefaultViewSettings } from '@/services/settingsService';
import { useBookDataStore, type BookData } from '@/store/bookDataStore';
import { useReaderStore, type ViewState } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { Book, BookConfig, BookFormat, ViewSettings } from '@/types/book';
import type { SystemSettings } from '@/types/settings';
import { compressConfig } from '@/utils/serializer';

// The settings for all books change while a book is open, from another window or another device.

const before = getDefaultViewSettings({} as Parameters<typeof getDefaultViewSettings>[0]);
const after = { ...before, defaultFontSize: 23, userStylesheet: 'p { color: teal }' };

const open = (key: string, own: Partial<ViewSettings> = {}, isPrimary = true) => {
  const id = key.split('-')[0]!;
  const viewSettings = { ...before, ...own };
  useReaderStore.setState((state) => ({
    viewStates: {
      ...state.viewStates,
      [key]: { key, isPrimary, viewSettings, defaults: { ...before } } as ViewState,
    },
  }));
  if (!isPrimary) return;
  const book = { hash: id, format: (id === 'pdf' ? 'PDF' : 'EPUB') as BookFormat } as Book;
  const config = { updatedAt: 1, viewSettings: { ...viewSettings } } as BookConfig;
  useBookDataStore.setState((state) => ({
    booksData: { ...state.booksData, [id]: { id, book, config } as BookData },
  }));
};
const setDefaults = (globalViewSettings: ViewSettings) =>
  useSettingsStore.setState({ settings: { globalViewSettings } as SystemSettings });
const changeElsewhere = (defaults: ViewSettings) => {
  setDefaults(defaults);
  useReaderStore.getState().leaveOldDefaults();
};
/** Changes settings in the open book's window, for that book only or for all books. */
const change = async (key: string, changes: Partial<ViewSettings>, forAllBooks = false) => {
  for (const name of Object.keys(changes) as (keyof ViewSettings)[]) {
    await saveViewSettings(envConfig, key, name, changes[name], !forAllBooks, false, forAllBooks);
  }
};
/** What the book's file, and its row in the cloud, keep as the book's own. */
const savedAsOwn = (key: string) =>
  (
    compressConfig(
      useBookDataStore.getState().getConfig(key)!,
      useSettingsStore.getState().settings.globalViewSettings,
      DEFAULT_BOOK_SEARCH_CONFIG,
    ) as unknown as BookConfig
  ).viewSettings;
const { getViewSettings } = useReaderStore.getState();
const envConfig = {
  getAppService: async () => ({ saveSettings: async () => {} }),
} as unknown as EnvConfigType;

describe('an open book when the settings for all books change elsewhere', () => {
  beforeEach(() => {
    useReaderStore.setState({ viewStates: {} });
    useBookDataStore.setState({ booksData: {} });
    setDefaults(before);
    useBookDataStore.setState({ saveConfig: async () => {} });
  });

  test('keeps what it shows, and saves none of it as its own', async () => {
    open('book-1', { lineHeight: 2 });

    changeElsewhere(after);

    expect(getViewSettings('book-1')?.defaultFontSize).toBe(before.defaultFontSize);
    expect(savedAsOwn('book-1')).toEqual({ lineHeight: 2 });
    // Nor when another of its settings is saved, or the defaults change once more.
    await change('book-1', { hyphenation: !before.hyphenation });
    changeElsewhere({ ...after, defaultFontSize: 25 });
    await change('book-1', { letterSpacing: 1 });
    expect(savedAsOwn('book-1')).toEqual({
      lineHeight: 2,
      hyphenation: !before.hyphenation,
      letterSpacing: 1,
    });
  });

  test('is not marked as changed', () => {
    open('book-1');
    changeElsewhere(after);
    expect(useBookDataStore.getState().getConfig('book-1')?.updatedAt).toBe(1);
  });

  test('keeps a size of its own, also when the one for all books is moved past it', async () => {
    open('book-1', { defaultFontSize: 18 });
    for (const defaultFontSize of [17, 18, 19]) changeElsewhere({ ...before, defaultFontSize });
    await change('book-1', { lineHeight: 2 });
    expect(savedAsOwn('book-1')).toEqual({ defaultFontSize: 18, lineHeight: 2 });
  });

  test('follows again after a change for all books in its window', async () => {
    open('book-1');
    changeElsewhere(after);
    useReaderStore.setState({ bookKeys: ['book-1'] });
    await change('book-1', { defaultFontSize: 17 }, true);
    changeElsewhere({ ...after, defaultFontSize: 20 });
    await change('book-1', { lineHeight: 2 });
    expect(savedAsOwn('book-1')).toEqual({ lineHeight: 2 });
  });

  test.each([
    before.defaultFontSize,
    18,
  ])('takes the old default as its own once it is set there, from %i', async (own) => {
    open('book-1', { defaultFontSize: own });
    changeElsewhere(after);
    if (own === before.defaultFontSize) await change('book-1', { defaultFontSize: 17 });
    await change('book-1', { defaultFontSize: before.defaultFontSize });
    changeElsewhere({ ...after, defaultFontSize: 25 });
    expect(savedAsOwn('book-1')).toEqual({ defaultFontSize: before.defaultFontSize });
  });

  test('keeps an empty CSS of its own that was set in a second pane', async () => {
    open('book-1');
    open('book-2', {}, false);
    changeElsewhere(after);
    await change('book-2', { userStylesheet: 'p { color: red }' });
    await change('book-2', { userStylesheet: '' });
    await change('book-1', { lineHeight: 2 });
    expect(savedAsOwn('book-1')).toEqual({ userStylesheet: '', lineHeight: 2 });
  });

  test('saves none of it from a second pane either', async () => {
    open('book-1');
    open('book-2', { lineHeight: 2 }, false);
    changeElsewhere(after);
    await change('book-2', { referencePageCount: 300 });
    expect(savedAsOwn('book-1')).toEqual({ referencePageCount: 300 });
    // It becomes the book's first pane.
    useReaderStore.getState().clearViewState('book-1');
    expect(savedAsOwn('book-2')).toEqual({ lineHeight: 2, referencePageCount: 300 });
  });

  test('keeps the Override Book Color of a PDF, which has a default of its own', async () => {
    open('pdf-1', { overrideColor: before.overrideColor });
    changeElsewhere({ ...before, overrideColor: !before.overrideColor });
    await change('pdf-1', { lineHeight: 2 });
    expect(savedAsOwn('pdf-1')).toEqual({
      overrideColor: before.overrideColor,
      lineHeight: 2,
    });
  });
});
