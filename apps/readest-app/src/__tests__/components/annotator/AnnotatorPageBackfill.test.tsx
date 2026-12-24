// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// Notes without a page number get one some seconds after the book opens. What
// the reader adds, changes or deletes in the meantime must be kept.

const h = vi.hoisted(() => ({
  appService: { isAndroidApp: true, isMobile: true },
  config: { booknotes: [] as BookNote[], viewSettings: {} },
  saveConfig: vi.fn(),
  getCFIProgress: vi.fn(),
  viewSettings: {
    annotationToolbarItems: [] as string[],
    noteExportConfig: {},
    copyToNotebook: false,
    rtl: false,
    vertical: false,
  },
  onLoad: null as null | ((event: Event) => void),
  contents: [] as { doc: Document; index: number }[],
  addAnnotation: vi.fn(),
  handleTouchStart: vi.fn(),
  handleMouseDown: vi.fn(),
  handleContextmenu: vi.fn(),
  getAnnotationText: null as null | ((range: Range) => Promise<string>),
}));

const settings = {
  globalReadSettings: {
    highlightStyle: 'highlight',
    highlightStyles: { highlight: 'yellow', underline: 'green', squiggly: 'blue' },
  },
};

vi.mock('@/hooks/useShortcuts', () => ({ default: () => {} }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ token: null, user: null }) }));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: h.appService }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (value: string) => value,
}));

vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (value: number) => value,
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: Object.assign(
    () => ({
      settings,
      setSettingsDialogBookKey: vi.fn(),
      setSettingsDialogOpen: vi.fn(),
      setActiveSettingsItemId: vi.fn(),
    }),
    { getState: () => ({ settings }) },
  ),
}));

vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ isDarkMode: false }),
}));

vi.mock('@/store/bookDataStore', () => {
  const state = {
    getConfig: () => h.config,
    setConfig: vi.fn(),
    saveConfig: h.saveConfig,
    getBookData: () => ({
      book: { title: 'My Book', format: 'EPUB', primaryLanguage: 'en' },
      bookDoc: { metadata: { language: 'en' }, toc: [] },
      isFixedLayout: false,
    }),
    updateBooknotes: (_key: string, booknotes: BookNote[]) => {
      h.config = { ...h.config, booknotes };
      return h.config;
    },
  };
  return { ...bookDataStoreHooks(() => state) };
});

vi.mock('@/store/readerStore', () => {
  const state = {
    getView: () => ({
      renderer: {
        getContents: () => h.contents,
        addEventListener: () => {},
        removeEventListener: () => {},
      },
      addEventListener: () => {},
      removeEventListener: () => {},
      addAnnotation: h.addAnnotation,
      getCFIProgress: h.getCFIProgress,
    }),
    getViewsById: () => [],
    getViewSettings: () => h.viewSettings,
  };
  return {
    useReaderStore: (selector?: (value: typeof state) => unknown) =>
      selector ? selector(state) : state,
  };
});

vi.mock('@/store/readerProgressStore', () => ({
  getBookProgress: () => ({ page: 1 }),
  useBookProgress: () => ({ page: 1, sectionHref: 'chapter.xhtml' }),
}));

vi.mock('@/store/notebookStore', () => ({
  useNotebookStore: () => ({
    setNotebookVisible: vi.fn(),
    setNotebookActiveTab: vi.fn(),
    setNotebookNewAnnotation: vi.fn(),
    setNotebookNewHighlightIds: vi.fn(),
  }),
}));

vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: () => ({ clearBooknotesNav: vi.fn(), isSideBarVisible: false }),
}));

vi.mock('@/store/customDictionaryStore', () => ({
  useCustomDictionaryStore: () => ({
    loadCustomDictionaries: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock('@/store/deviceStore', () => ({
  useDeviceControlStore: () => ({ listenToNativeTouchEvents: vi.fn() }),
}));

vi.mock('@/hooks/useFileSelector', () => ({
  useFileSelector: () => ({ selectFiles: vi.fn() }),
}));

vi.mock('@/app/reader/hooks/useNotesSync', () => ({ useNotesSync: () => {} }));
vi.mock('@/app/reader/hooks/useBookOrbitNotesSync', () => ({ useBookOrbitNotesSync: () => {} }));
vi.mock('@/app/reader/hooks/useGrimmoryNotesSync', () => ({ useGrimmoryNotesSync: () => {} }));
vi.mock('@/app/reader/hooks/useReadwiseSync', () => ({ useReadwiseSync: () => {} }));
vi.mock('@/app/reader/hooks/useHardcoverSync', () => ({ useHardcoverSync: () => ({}) }));
vi.mock('@/app/reader/hooks/usePageboundSync', () => ({ usePageboundSync: () => {} }));
vi.mock('@/app/reader/hooks/useNotionSync', () => ({ useNotionSync: () => {} }));
vi.mock('@/app/reader/hooks/useFoliateEvents', () => ({
  useFoliateEvents: (_view: unknown, handlers: { onLoad: (event: Event) => void }) => {
    h.onLoad = handlers.onLoad;
  },
}));
vi.mock('@/app/reader/hooks/useRendererInputListeners', () => ({
  useRendererInputListeners: () => {},
}));

vi.mock('@/app/reader/hooks/useTextSelector', () => ({
  useTextSelector: (...args: Parameters<typeof useTextSelector>) => {
    h.getAnnotationText = args[5];
    return {
      isTextSelected: { current: false },
      isInstantAnnotating: { current: false },
      handleScroll: vi.fn(),
      handleTouchStart: h.handleTouchStart,
      handleTouchMove: vi.fn(),
      handleTouchEnd: vi.fn(),
      handleMouseDown: h.handleMouseDown,
      handlePointerDown: vi.fn(),
      handlePointerMove: vi.fn(),
      handleNativeTouchMove: vi.fn(),
      handlePointerCancel: vi.fn(),
      handlePointerUp: vi.fn(),
      handleDoubleClick: vi.fn(),
      handleSelectionchange: vi.fn(),
      handleShowPopup: vi.fn(),
      handleUpToPopup: vi.fn(),
      handleContextmenu: h.handleContextmenu,
      dragSelectionTo: vi.fn(),
      suppressNativeSelectionHandles: vi.fn(),
      noteAutoTurnPoint: { current: null },
      cancelAutoTurn: vi.fn(),
      onAutoTurn: vi.fn(),
    };
  },
}));

vi.mock('@/services/transformService', () => ({
  transformContent: vi.fn(({ content }: { content: string }) => Promise.resolve(content)),
}));

vi.mock('@/utils/clipboard', () => ({
  writeTextToClipboard: vi.fn().mockResolvedValue(true),
}));

vi.mock('@/app/reader/components/annotator/AnnotationRangeEditor', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/SelectionRangeEditor', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/AnnotationPopup', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/DictionaryPopup', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/DictionarySheet', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/TranslatorPopup', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/ProofreadPopup', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/ExportMarkdownDialog', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/ImportAnnotationsDialog', () => ({
  default: () => null,
}));

import Annotator from '@/app/reader/components/annotator/Annotator';
import { useSaveBooknoteNoteText } from '@/app/reader/hooks/useSaveBooknoteNoteText';
import type { useTextSelector } from '@/app/reader/hooks/useTextSelector';
import { storeInk } from '@/services/handwriting/inkFile';
import type { FileSystem } from '@/types/system';
import type { BookNote } from '@/types/book';

const note = (id: string, chapter: number, more: Partial<BookNote> = {}): BookNote => ({
  id,
  type: 'annotation',
  cfi: `epubcfi(/6/${chapter}!/4/2,/1:0,/1:4)`,
  style: 'highlight',
  color: 'yellow',
  text: 'text',
  note: '',
  createdAt: 1,
  updatedAt: 1,
  ...more,
});

const pagesOf = () => h.config.booknotes.map(({ id, page }) => [id, page]);

describe('notes without a page number', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    h.config = {
      booknotes: [note('a', 8), note('b', 20), note('c', 30, { page: 7 })],
      viewSettings: {},
    };
    h.getCFIProgress.mockImplementation(async (cfi: string) => ({
      location: { current: Number(cfi.match(/\/6\/(\d+)/)![1]) },
    }));
    render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
  });
  const finish = () => act(() => vi.advanceTimersByTimeAsync(30_000));

  test('get one after the book opened, saved once', async () => {
    await finish();
    expect(pagesOf()).toEqual([
      ['a', 9],
      ['b', 21],
      ['c', 7],
    ]);
    expect(h.saveConfig).toHaveBeenCalledTimes(1);
    expect(h.saveConfig.mock.calls[0]![2]).toBe(h.config);
  });

  test('leave in place what was added, changed or deleted meanwhile', async () => {
    const [a, b, c] = h.config.booknotes as [BookNote, BookNote, BookNote];
    const ink = note('ink', 10, { type: 'ink', ink: [] });
    h.config = {
      ...h.config,
      booknotes: [{ ...a, color: 'red', updatedAt: 2 }, { ...b, deletedAt: 2 }, c, ink],
    };
    await finish();
    expect(h.config.booknotes).toHaveLength(4);
    expect(h.config.booknotes[0]).toMatchObject({ color: 'red', updatedAt: 2, page: 9 });
    expect(h.config.booknotes[1]).toMatchObject({ deletedAt: 2 });
    expect(h.config.booknotes[3]).toBe(ink);
  });

  test('keep no page of where they were before being moved', async () => {
    const [a, ...rest] = h.config.booknotes as [BookNote, ...BookNote[]];
    h.config = { ...h.config, booknotes: [{ ...a, cfi: note('a', 40).cfi }, ...rest] };
    await finish();
    expect(h.config.booknotes[0]!.page).toBeUndefined();
  });

  test('keep the ones found before the book is closed', async () => {
    h.getCFIProgress.mockImplementationOnce(async () => {
      setTimeout(cleanup, 100);
      return { location: { current: 8 } };
    });
    await finish();
    expect(h.getCFIProgress).toHaveBeenCalledTimes(1);
    expect(pagesOf()).toEqual([
      ['a', 9],
      ['b', undefined],
      ['c', 7],
    ]);
  });

  test("get one that is saved in a drawing's file too", async () => {
    const writeFile = vi.fn();
    const fs = { exists: async () => false, writeFile } as unknown as FileSystem;
    h.config.booknotes[0] = note('a', 8, { type: 'ink', ink: [] });
    await storeInk(fs, { hash: 'book' }, h.config);
    await finish();
    await storeInk(fs, { hash: 'book' }, h.config);
    expect(writeFile).toHaveBeenCalledTimes(2);
    expect(writeFile.mock.calls[1]![2]).toContain('"page":9');
  });

  test('get one without keeping a text that then fails to save', async () => {
    let fail = () => {};
    h.saveConfig.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (fail = () => reject(new Error('disk full')))),
    );
    const { result } = renderHook(() => useSaveBooknoteNoteText('book-1'));
    const saved = result.current('a', 'new text');
    await finish();
    expect(h.config.booknotes[0]).toMatchObject({ note: 'new text', page: 9 });
    fail();
    expect(await saved).toBe(false);
    expect(h.config.booknotes[0]).toMatchObject({ note: '', updatedAt: 1, page: 9 });
  });
});
