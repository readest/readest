// Parallel Read can show one book in two panes. Each has its own look, and the
// first one's is the book's; what is about the book itself they share.
import { beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('@/libs/document', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/libs/document')>()),
  DocumentLoader: vi.fn(function () {
    const rendition = { layout: 'pre-paginated' };
    const metadata = { title: 'Rain', series: 'Weather' };
    const book = { metadata, sections: [], toc: [], rendition };
    return { open: async () => ({ book, format: 'EPUB' }) };
  }),
}));

import { saveTTSRoles } from '@/app/reader/components/tts/saveTTSRoles';
import { saveViewSettings, shareStylesheets } from '@/helpers/settings';
import type { EnvConfigType } from '@/services/environment';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useProofreadStore } from '@/store/proofreadStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { Book, BookConfig, ViewSettings } from '@/types/book';
import type { SystemSettings } from '@/types/settings';

const FIRST = 'rain-1';
const SECOND = 'rain-2';
let onDisk: BookConfig;
// A comic looks up the zoom of another volume of its series while it opens.
let onLookup: (() => void) | undefined;
const appService = {
  loadBookContent: async () => ({ file: new File([], 'rain.epub') }),
  resolveNativeBookFilePath: async () => null,
  loadBookConfig: async ({ hash }: Book) => {
    if (hash === 'snow') onLookup?.();
    return structuredClone(onDisk);
  },
  saveBookConfig: async (_book: Book, config: BookConfig) => {
    onDisk = structuredClone(config);
  },
  getBookFileStamp: async () => null,
  loadBookCache: async () => null,
  saveBookCache: async () => {},
  loadBookNav: async () => null,
  saveBookNav: async () => {},
  saveLibraryBooks: async () => {},
};
const envConfig = { getAppService: async () => appService } as unknown as EnvConfigType;
const viewOf = (key: string) => useReaderStore.getState().getViewSettings(key)!;
const vera = { id: 'v', name: 'Vera', aliases: [], voices: {} };
const correct = (key: string) =>
  useProofreadStore
    .getState()
    .addRule(envConfig, key, { scope: 'book', pattern: 'teh', replacement: 'the' });

describe('two panes of a book', () => {
  beforeEach(async () => {
    const viewSettings = { isGlobal: false, defaultFontSize: 16 } as ViewSettings;
    onDisk = { viewSettings, updatedAt: 1 } as BookConfig;
    useSettingsStore.setState({ settings: { globalViewSettings: {} } as SystemSettings });
    const metadata = { title: 'Rain', series: 'Weather' };
    const book = { hash: 'rain', format: 'EPUB', title: 'Rain', metaHash: 'm', metadata } as Book;
    useLibraryStore.getState().setLibrary([book, { ...book, hash: 'snow', progress: [1, 9] }]);
    useBookDataStore.setState({ booksData: {} });
    useReaderStore.setState({ viewStates: {}, bookKeys: [FIRST, SECOND] });
    const { initViewState } = useReaderStore.getState();
    await initViewState(envConfig, 'rain', FIRST, true);
    await initViewState(envConfig, 'rain', SECOND, false);
  });

  test('share the characters, wherever they are added', async () => {
    await saveTTSRoles(envConfig, SECOND, { enabled: true, characters: [vera] });
    expect(viewOf(FIRST).ttsRoles?.characters).toEqual([vera]);
    expect(onDisk.viewSettings?.ttsRoles?.characters).toEqual([vera]);
    // The first pane's next change writes all of its settings.
    await saveViewSettings(envConfig, FIRST, 'scrolled', true);
    expect(onDisk.viewSettings?.ttsRoles?.characters).toEqual([vera]);
  });

  test.each([
    ['referencePageCount', 320],
    ['xraySpoilerFree', false],
  ] as const)('share %s, which is the book’s', async (key, value) => {
    await saveViewSettings(envConfig, SECOND, key, value, true, false);
    expect(viewOf(FIRST)[key]).toBe(value);
    expect(onDisk.viewSettings?.[key]).toBe(value);
  });

  test('share the proofreading rules, wherever they are made', async () => {
    const { id } = await correct(SECOND);
    expect(viewOf(FIRST).proofreadRules).toMatchObject([{ id, enabled: true }]);
    await saveViewSettings(envConfig, FIRST, 'scrolled', true);
    expect(onDisk.viewSettings?.proofreadRules).toMatchObject([{ id, enabled: true }]);
    await useProofreadStore.getState().toggleRule(envConfig, FIRST, id);
    expect(viewOf(SECOND).proofreadRules).toMatchObject([{ id, enabled: false }]);
  });

  test('share what comes in by sync to either', async () => {
    const { setViewSettings } = useReaderStore.getState();
    const came = (name: string) => ({ enabled: true, characters: [{ ...vera, name }] });
    for (const [key, other] of [
      [FIRST, SECOND],
      [SECOND, FIRST],
    ] as const) {
      setViewSettings(key, { ...viewOf(key), ttsRoles: came(key) });
      expect(viewOf(other).ttsRoles).toEqual(came(key));
      expect(useBookDataStore.getState().getConfig(key)!.viewSettings!.ttsRoles).toEqual(came(key));
    }
  });

  test('share the CSS a pull for either of them brought', () => {
    const { setViewSettings } = useReaderStore.getState();
    const css = (at: number) => ({
      userStylesheet: `p { margin: ${at}px }`,
      userUIStylesheet: '',
      userStylesheetsUpdatedAt: at,
    });
    for (const [key, other, at] of [
      [SECOND, FIRST, 200],
      [FIRST, SECOND, 300],
    ] as const) {
      setViewSettings(key, { ...viewOf(key), ...css(at) });
      shareStylesheets(key, css(at));
      expect(viewOf(other)).toMatchObject(css(at));
      const { viewSettings } = useBookDataStore.getState().getConfig(key)!;
      expect(viewSettings).toMatchObject({ ...css(at), defaultFontSize: 16 });
    }
    // One applied in a pane since then is newer than what the pull brought.
    setViewSettings(FIRST, { ...viewOf(FIRST), ...css(500) });
    shareStylesheets(SECOND, css(400));
    expect(viewOf(FIRST)).toMatchObject(css(500));
  });

  test('the later change stays, though the one before it is still being saved', async () => {
    const saving = saveViewSettings(envConfig, FIRST, 'referencePageCount', 300, true, false);
    await saveViewSettings(envConfig, SECOND, 'referencePageCount', 320, true, false);
    await saving;
    expect([FIRST, SECOND].map((key) => viewOf(key).referencePageCount)).toEqual([320, 320]);
  });

  test.each([
    [FIRST, SECOND],
    [SECOND, FIRST],
  ])('%s, while it loads again, misses nothing changed in %s', async (key, other) => {
    useReaderStore.getState().recreateViewer(envConfig, key);
    await saveTTSRoles(envConfig, other, { enabled: true, characters: [vera] });
    await vi.waitFor(() => expect(viewOf(key)).toBeTruthy());
    expect(viewOf(key).ttsRoles?.characters).toEqual([vera]);
    const config = useBookDataStore.getState().getConfig(key)!;
    expect(config.viewSettings!.ttsRoles?.characters).toEqual([vera]);
  });

  test('both loading again at once lose nothing changed in between', async () => {
    const { recreateViewer, setViewSettings } = useReaderStore.getState();
    const ttsRoles = { enabled: true, characters: [vera] };
    recreateViewer(envConfig, FIRST);
    setViewSettings(SECOND, { ...viewOf(SECOND), ttsRoles });
    recreateViewer(envConfig, SECOND);
    await vi.waitFor(() => expect(viewOf(FIRST) && viewOf(SECOND)).toBeTruthy());
    expect([FIRST, SECOND].map((key) => viewOf(key).ttsRoles)).toEqual([ttsRoles, ttsRoles]);
    expect(useBookDataStore.getState().getConfig(FIRST)!.viewSettings).toMatchObject({ ttsRoles });
  });

  test('opened again, take what is on disk, not what they were closed with', async () => {
    const { clearViewState, initViewState } = useReaderStore.getState();
    [SECOND, FIRST].forEach(clearViewState);
    const ttsRoles = { enabled: true, characters: [vera] };
    onDisk = { ...onDisk, viewSettings: { ...onDisk.viewSettings, ttsRoles } };
    await Promise.all([FIRST, SECOND].map((k) => initViewState(envConfig, 'rain', k, k === FIRST)));
    expect([FIRST, SECOND].map((key) => viewOf(key).ttsRoles)).toEqual([ttsRoles, ttsRoles]);
  });

  test('a pane that loads misses nothing changed until it is there', async () => {
    const { setViewSettings, initViewState } = useReaderStore.getState();
    const ttsRoles = { enabled: true, characters: [vera] };
    onLookup = () => setViewSettings(FIRST, { ...viewOf(FIRST), ttsRoles });
    await initViewState(envConfig, 'rain', 'rain-3', false).finally(() => (onLookup = undefined));
    expect(viewOf('rain-3').ttsRoles).toEqual(ttsRoles);
  });

  test('a change in the second is the book’s at once, though the first is loading', async () => {
    useReaderStore.getState().recreateViewer(envConfig, FIRST);
    const ttsRoles = { enabled: true, characters: [vera] };
    useReaderStore.getState().setViewSettings(SECOND, { ...viewOf(SECOND), ttsRoles });
    const { viewSettings } = useBookDataStore.getState().getConfig(FIRST)!;
    expect(viewSettings).toMatchObject({ ttsRoles, defaultFontSize: 16 });
    await vi.waitFor(() => expect(viewOf(FIRST)).toBeTruthy());
  });

  test('a change of its look in the second says nothing about the book', async () => {
    const before = useBookDataStore.getState().getConfig(FIRST);
    await saveViewSettings(envConfig, SECOND, 'defaultFontSize', 30);
    expect(useBookDataStore.getState().getConfig(FIRST)).toBe(before);
  });

  test('keep a look of their own, and the first one’s is the book’s', async () => {
    await saveViewSettings(envConfig, SECOND, 'defaultFontSize', 30);
    expect(viewOf(FIRST).defaultFontSize).toBe(16);
    await correct(SECOND);
    expect(onDisk.viewSettings?.defaultFontSize).toBe(16);
    await saveViewSettings(envConfig, FIRST, 'defaultFontSize', 20);
    expect(onDisk.viewSettings?.defaultFontSize).toBe(20);
    expect(viewOf(SECOND).defaultFontSize).toBe(30);
  });

  test('the second, loaded again, is still the second and looks the same', async () => {
    await saveViewSettings(envConfig, SECOND, 'removeBlankLines', true);
    useReaderStore.getState().recreateViewer(envConfig, SECOND);
    await vi.waitFor(() => expect(viewOf(SECOND)).toBeTruthy());
    expect(useReaderStore.getState().getViewState(SECOND)!.isPrimary).toBe(false);
    expect(viewOf(SECOND).removeBlankLines).toBe(true);
    useReaderStore.getState().recreateViewer(envConfig, FIRST);
    await vi.waitFor(() => expect(viewOf(FIRST)).toBeTruthy());
    expect(useReaderStore.getState().getViewState(FIRST)!.isPrimary).toBe(true);
  });

  // A feed that got an article between the others (#9348).
  test('the second keeps its look when it shares what the first read again', async () => {
    await saveViewSettings(envConfig, SECOND, 'defaultFontSize', 30);
    const { initViewState } = useReaderStore.getState();
    await initViewState(envConfig, 'rain', FIRST, true, true);
    await initViewState(envConfig, 'rain', SECOND, false);
    expect([FIRST, SECOND].map((key) => viewOf(key).defaultFontSize)).toEqual([16, 30]);
  });
});
