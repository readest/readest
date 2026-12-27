// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { BookNote } from '@/types/book';
import { NOTE_PREFIX } from '@/types/view';
import { eventDispatcher } from '@/utils/event';

// What a stroke of the pen's eraser does to the highlights it crossed (#9749).
// The stroke itself is covered in penEraser.test.ts.

type Toast = { message: string; action?: { label: string; onClick: () => void } };

const h = vi.hoisted(() => ({
  config: { booknotes: [] as BookNote[], viewSettings: {} },
  viewSettings: {
    annotationToolbarItems: [] as string[],
    noteExportConfig: {},
    copyToNotebook: false,
    rtl: false,
    vertical: false,
    penErasesHighlights: false,
  },
  view: { addAnnotation: vi.fn() },
  saveConfig: vi.fn(),
  onLoad: null as null | ((event: Event) => void),
  erase: null as null | ((values: string[]) => void),
  isEnabled: null as null | (() => boolean),
}));

const settings = {
  globalReadSettings: {
    highlightStyle: 'highlight',
    highlightStyles: { highlight: 'yellow', underline: 'green', squiggly: 'blue' },
  },
};

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ token: null, user: null }) }));

vi.mock('@/hooks/useShortcuts', () => ({ default: () => {} }));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { isAndroidApp: true, isMobile: true } }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (value: string, options?: { count: number }) =>
    value.replace('{{count}}', `${options?.count}`),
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
  return {
    useBookDataStore: (selector?: (value: typeof state) => unknown) =>
      selector ? selector(state) : state,
  };
});

vi.mock('@/store/readerStore', () => {
  const state = {
    getView: () => null,
    getViewsById: () => [h.view],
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
vi.mock('@/app/reader/hooks/useNeoDBSync', () => ({ useNeoDBSync: () => {} }));
vi.mock('@/app/reader/hooks/useNotionSync', () => ({ useNotionSync: () => {} }));
vi.mock('@/app/reader/hooks/useFoliateEvents', () => ({
  useFoliateEvents: (_view: unknown, handlers: { onLoad: (event: Event) => void }) => {
    h.onLoad ??= handlers.onLoad;
  },
}));
vi.mock('@/app/reader/hooks/useRendererInputListeners', () => ({
  useRendererInputListeners: () => {},
}));

vi.mock('@/app/reader/hooks/useTextSelector', () => ({
  useTextSelector: () => ({
    isTextSelected: { current: false },
    isInstantAnnotating: { current: false },
    handleScroll: vi.fn(),
    handleTouchStart: vi.fn(),
    handleTouchMove: vi.fn(),
    handleTouchEnd: vi.fn(),
    handleMouseDown: vi.fn(),
    handlePointerDown: vi.fn(),
    handlePointerMove: vi.fn(),
    handleNativeTouchMove: vi.fn(),
    handlePointerCancel: vi.fn(),
    handlePointerUp: vi.fn(),
    handleDoubleClick: vi.fn(),
    handleSelectionchange: vi.fn(),
    handleShowPopup: vi.fn(),
    handleUpToPopup: vi.fn(),
    handleContextmenu: vi.fn(),
    dragSelectionTo: vi.fn(),
    suppressNativeSelectionHandles: vi.fn(),
    noteAutoTurnPoint: { current: null },
    cancelAutoTurn: vi.fn(),
    onAutoTurn: vi.fn(),
  }),
}));

vi.mock('@/services/transformService', () => ({
  transformContent: ({ content }: { content: string }) => Promise.resolve(content),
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

vi.mock('@/app/reader/utils/penEraser', () => ({
  watchPenEraser: (
    _doc: Document,
    options: { isEnabled: () => boolean; onErase: (values: string[]) => void },
  ) => {
    h.erase = options.onErase;
    h.isEnabled = options.isEnabled;
  },
}));

import Annotator from '@/app/reader/components/annotator/Annotator';

const CFI = 'epubcfi(/6/8!/4/2,/1:4,/1:28)';
const OTHER_CFI = 'epubcfi(/6/8!/4/4,/1:0,/1:9)';
const NOTED_CFI = 'epubcfi(/6/8!/4/6,/1:0,/1:9)';
// Ahead of this device's clock, as one pulled from sync can be (#6544).
const AHEAD = Date.now() + 60_000;

const highlight = (id: string, cfi: string, note = ''): BookNote => ({
  id,
  type: 'annotation',
  cfi,
  text: id,
  note,
  style: 'highlight',
  color: 'yellow',
  createdAt: 1,
  updatedAt: AHEAD,
});

const liveIds = () => h.config.booknotes.filter((n) => !n.deletedAt).map((n) => n.id);

describe('erasing highlights with the pen', () => {
  const toasts: Toast[] = [];
  const onToast = (event: CustomEvent) => {
    toasts.push(event.detail);
  };

  beforeEach(() => {
    h.config = {
      booknotes: [
        highlight('one', CFI),
        highlight('two', OTHER_CFI),
        highlight('noted', NOTED_CFI, 'my thoughts'),
      ],
      viewSettings: {},
    };
    h.onLoad = null;
    toasts.length = 0;
    eventDispatcher.on('toast', onToast);
    render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
    act(() => h.onLoad!(new CustomEvent('load', { detail: { doc: document, index: 0 } })));
  });

  afterEach(() => {
    eventDispatcher.off('toast', onToast);
    cleanup();
    vi.clearAllMocks();
  });

  test('deletes what the stroke crossed, except a highlight with a note', () => {
    act(() => h.erase!([CFI, NOTED_CFI, `${NOTE_PREFIX}${NOTED_CFI}`]));

    expect(liveIds()).toEqual(['two', 'noted']);
    // Sync drops a deletion stamped before the record's last change.
    expect(h.config.booknotes[0]!.deletedAt).toBeGreaterThan(AHEAD);
    expect(h.view.addAnnotation.mock.calls).toEqual([
      [expect.objectContaining({ id: 'one', value: CFI }), true],
    ]);
    expect(h.saveConfig).toHaveBeenCalledTimes(1);
    expect(toasts.map((t) => t.message)).toEqual(['1 highlights deleted']);
  });

  test('Undo brings back the erased highlights, and no other, as new records', () => {
    act(() => h.erase!([OTHER_CFI]));
    act(() => h.erase!([CFI]));
    h.view.addAnnotation.mockClear();
    const before = Date.now();

    act(() => toasts[1]!.action!.onClick());

    const live = h.config.booknotes.filter((n) => !n.deletedAt);
    expect(live.map((n) => n.text)).toEqual(['noted', 'one']);
    // BookOrbit tells highlights apart by creation time and position, and never
    // takes back one it has seen deleted: the old record would stay on this
    // device alone.
    const restored = live[1]!;
    expect(restored).toMatchObject({ cfi: CFI, style: 'highlight', color: 'yellow' });
    expect(restored.id).not.toBe('one');
    expect(restored.createdAt).toBeGreaterThanOrEqual(before);
    expect(h.config.booknotes.find((n) => n.id === 'one')!.deletedAt).toBeTruthy();
    expect(h.view.addAnnotation.mock.calls).toEqual([[restored]]);
    expect(h.saveConfig).toHaveBeenCalledTimes(3);
  });

  test('Undo leaves alone a passage highlighted again meanwhile', () => {
    act(() => h.erase!([CFI, OTHER_CFI]));
    h.config.booknotes = [...h.config.booknotes, highlight('again', CFI)];

    act(() => toasts[0]!.action!.onClick());

    const live = h.config.booknotes.filter((n) => !n.deletedAt);
    expect(live.map((n) => n.text)).toEqual(['noted', 'again', 'two']);
  });

  test('follows the setting while the book is open', () => {
    expect(h.isEnabled!()).toBe(false);
    h.viewSettings.penErasesHighlights = true;
    expect(h.isEnabled!()).toBe(true);
    h.viewSettings.penErasesHighlights = false;
  });

  test('says why a highlight with a note stays', () => {
    act(() => h.erase!([NOTED_CFI]));

    expect(liveIds()).toEqual(['one', 'two', 'noted']);
    expect(toasts).toEqual([{ type: 'info', message: 'Highlights with notes are kept' }]);
    expect(h.saveConfig).not.toHaveBeenCalled();
  });

  test('leaves other marks on the page alone, such as a search result', () => {
    act(() => h.erase!(['foliate-search:epubcfi(/6/8!/4/8)']));

    expect(liveIds()).toEqual(['one', 'two', 'noted']);
    expect(toasts).toEqual([]);
  });
});
