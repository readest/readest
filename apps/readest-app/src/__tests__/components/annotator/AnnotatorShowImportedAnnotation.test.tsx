// @vitest-environment happy-dom
/**
 * #6160 - a highlight imported from ReadEra did nothing when tapped.
 *
 * The show-annotation listener is registered once per view, so the book
 * progress it closes over is whatever it was when the view mounted: null until
 * the first relocate. It fell back to that progress for the popup's page
 * whenever the tapped note carried none, and imported notes never do, so the
 * listener threw before it raised the popup and the tap fell through to the
 * page-turn / toolbar handling instead.
 */

import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { TextSelection } from '@/utils/sel';

const h = vi.hoisted(() => ({
  actions: null as null | Record<string, () => boolean>,
  config: { booknotes: [] as unknown[], viewSettings: {} },
  viewSettings: {
    // A non-empty toolbar so the popup actually renders (Annotator suppresses
    // it entirely when there is nothing to show).
    annotationToolbarItems: ['copy'] as string[],
    noteExportConfig: {},
    copyToNotebook: false,
    rtl: false,
    vertical: false,
    enableAnnotationQuickActions: false,
    annotationQuickAction: '' as string,
    keepSelectionAfterLookup: false,
  },
  saveConfig: vi.fn(),
  updateBooknotes: vi.fn(),
  deselect: vi.fn(),
  restoreSelectionRange: vi.fn(() => true),
  isTextSelected: { current: true },
  progress: null as null | { page: number },
  handleUpToPopup: vi.fn(),
  // Swapped per test: the fixed-layout branch of `onLoad` used to wire PDF-only
  // listeners, so a regression there is only visible with this on.
  book: { format: 'EPUB', isFixedLayout: false },
  // `onLoad` and friends, captured from the `useFoliateEvents` call so a test can
  // fire a section load and drive the listeners it registers on the section doc.
  foliateHandlers: null as null | Record<string, (event: Event) => void>,
  // Annotator's own `setSelection`, captured from the `useTextSelector` call
  // so a test can republish the selection exactly as the hook does.
  setSelection: null as
    | null
    | ((update: (prev: TextSelection | null) => TextSelection | null) => void),
}));

const settings = {
  globalReadSettings: {
    highlightStyle: 'highlight',
    highlightStyles: { highlight: 'yellow', underline: 'green', squiggly: 'blue' },
  },
};

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ token: null, user: null }) }));

vi.mock('@/hooks/useShortcuts', () => ({
  default: (actions: Record<string, () => boolean>) => {
    h.actions = actions;
  },
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: {} }),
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
      book: { format: h.book.format, primaryLanguage: 'en' },
      bookDoc: { metadata: { language: 'en' } },
      isFixedLayout: h.book.isFixedLayout,
    }),
    updateBooknotes: h.updateBooknotes,
  };
  return {
    useBookDataStore: (selector?: (value: typeof state) => unknown) =>
      selector ? selector(state) : state,
  };
});

vi.mock('@/store/readerStore', () => {
  const state = {
    getView: () => ({ deselect: h.deselect, getCFI: () => 'epubcfi(/6/2!/4/2)' }),
    getViewsById: () => [],
    getViewSettings: () => h.viewSettings,
  };
  return {
    useReaderStore: (selector?: (value: typeof state) => unknown) =>
      selector ? selector(state) : state,
  };
});

vi.mock('@/store/readerProgressStore', () => ({
  getBookProgress: () => h.progress,
  useBookProgress: () => h.progress,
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
  useSidebarStore: () => ({
    clearBooknotesNav: vi.fn(),
    isSideBarVisible: false,
    setSideBarVisible: vi.fn(),
    setSearchBarVisible: vi.fn(),
  }),
}));

vi.mock('@/store/customDictionaryStore', () => ({
  useCustomDictionaryStore: Object.assign(
    () => ({ loadCustomDictionaries: vi.fn().mockResolvedValue(undefined) }),
    { getState: () => ({ settings: { providerEnabled: {} } }) },
  ),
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
  useFoliateEvents: (_view: unknown, handlers: Record<string, (event: Event) => void>) => {
    h.foliateHandlers = handlers;
  },
}));
vi.mock('@/app/reader/hooks/useRendererInputListeners', () => ({
  useRendererInputListeners: () => {},
}));

vi.mock('@/app/reader/hooks/useTextSelector', () => ({
  useTextSelector: (
    _bookKey: string,
    _contentInsets: unknown,
    setSelection: (update: (prev: TextSelection | null) => TextSelection | null) => void,
  ) => {
    h.setSelection = setSelection;
    return {
      isTextSelected: h.isTextSelected,
      isInstantAnnotating: { current: false },
      isAutoTurning: { current: false },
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
      handleUpToPopup: h.handleUpToPopup,
      handleContextmenu: vi.fn(),
      dragSelectionTo: vi.fn(),
      // The real hook republishes the selection with the flag set; the test
      // drives that step itself so it can assert what the effect does with it.
      suppressNativeSelectionHandles: vi.fn(),
      restoreSelectionRange: h.restoreSelectionRange,
      noteAutoTurnPoint: { current: null },
      cancelAutoTurn: vi.fn(),
      onAutoTurn: vi.fn(),
    };
  },
}));

// jsdom lays nothing out, so the real popup positioning bails on a zero rect
// and no popup ever renders. Feed it fixed anchor points instead.
vi.mock('@/utils/sel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/sel')>();
  return {
    ...actual,
    getPosition: () => ({ point: { x: 120, y: 200 }, dir: 'up' as const }),
    getPopupPosition: () => ({ point: { x: 120, y: 140 }, dir: 'up' as const }),
  };
});

vi.mock('@/services/transformService', () => ({
  transformContent: ({ content }: { content: string }) => Promise.resolve(content),
}));

vi.mock('@/app/reader/components/annotator/AnnotationRangeEditor', () => ({
  default: () => <div data-testid='range-editor' />,
}));
vi.mock('@/app/reader/components/annotator/SelectionRangeEditor', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/ExportMarkdownDialog', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/ImportAnnotationsDialog', () => ({
  default: () => null,
}));
vi.mock('@/app/reader/components/annotator/NoteEditorSheet', () => ({
  default: () => <div data-testid='note-editor' />,
}));
vi.mock('@/app/reader/components/annotator/AnnotationPopup', () => ({
  default: () => <div data-testid='annotation-toolbar' />,
}));
import Annotator from '@/app/reader/components/annotator/Annotator';

const IMPORTED_CFI = 'epubcfi(/6/8!/4/2/2[chapter_458]/4/10,/1:4,/1:28)';

beforeEach(() => {
  h.foliateHandlers = null;
  h.progress = null;
  h.config.booknotes = [];
  vi.clearAllMocks();
});

afterEach(cleanup);

const tapAnnotation = (value: string) => {
  const range = document.createRange();
  act(() => {
    h.foliateHandlers?.['onShowAnnotation']?.(
      new CustomEvent('show-annotation', { detail: { value, index: 3, range } }),
    );
  });
};

describe('tapping a highlight that carries no page', () => {
  test('opens the highlight before the book has reported any progress', () => {
    h.config.booknotes = [
      {
        id: 'readera-54c686c7-2caa-40d6-bfe0-fb5f9f5ce48a',
        type: 'annotation',
        cfi: IMPORTED_CFI,
        text: 'rabbit-hole went straigh',
        note: '',
        style: 'highlight',
        color: 'yellow',
        page: null,
        createdAt: 1790778428873,
        updatedAt: 1790783309323,
      },
    ];
    render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);

    tapAnnotation(IMPORTED_CFI);

    expect(h.handleUpToPopup).toHaveBeenCalledTimes(1);
  });
});

// A copy of a global highlight (`${cfi}#g…`) reports the copy's range, while
// the highlight it belongs to is anchored elsewhere (view.getCFI above returns
// a CFI that isn't the source's).
describe('tapping a copy of a global highlight without a note', () => {
  const globalHighlight = () => ({
    id: 'global-1',
    type: 'annotation',
    cfi: IMPORTED_CFI,
    text: 'Alice',
    note: '',
    style: 'highlight',
    color: 'yellow',
    global: true,
    page: 1,
    createdAt: 1,
    updatedAt: 1,
  });
  const renderAnnotator = () =>
    render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);

  test('Delete Highlight deletes the global highlight instead of adding one at the copy', () => {
    h.progress = { page: 1 };
    h.config.booknotes = [globalHighlight()];
    renderAnnotator();

    tapAnnotation(`${IMPORTED_CFI}#g3-0`);
    // The same toggle the toolbar's Delete Highlight button runs.
    act(() => {
      h.actions?.['onHighlightSelection']?.();
    });

    const notes = h.config.booknotes as Array<{ cfi: string; deletedAt?: number }>;
    expect(notes.map((n) => ({ cfi: n.cfi, deleted: !!n.deletedAt }))).toEqual([
      { cfi: IMPORTED_CFI, deleted: true },
    ]);
  });

  test('Annotate opens the note editor on the global highlight', () => {
    h.progress = { page: 1 };
    h.config.booknotes = [globalHighlight()];
    // A short window shows the editor as a sheet, which renders outside the
    // (mocked) toolbar popup.
    const height = window.innerHeight;
    window.innerHeight = 500;
    try {
      const { queryByTestId } = renderAnnotator();
      tapAnnotation(`${IMPORTED_CFI}#g3-0`);
      act(() => {
        h.actions?.['onAnnotateSelection']?.();
      });
      expect(queryByTestId('note-editor')).not.toBeNull();
      expect(h.config.booknotes).toHaveLength(1);
    } finally {
      window.innerHeight = height;
    }
  });

  test('shows no range handles on the copy, which would move the global highlight', () => {
    h.config.booknotes = [globalHighlight()];
    const { queryByTestId } = renderAnnotator();

    tapAnnotation(`${IMPORTED_CFI}#g3-0`);
    expect(queryByTestId('range-editor')).toBeNull();

    tapAnnotation(IMPORTED_CFI);
    expect(queryByTestId('range-editor')).not.toBeNull();
  });
});

// The popup dismiss is throttled to 500 ms: one asked for sooner after the last
// runs when that time is up. A toolbar opened in between was not there when it
// was asked for, so the held-back dismiss must leave it open.
describe('a popup dismiss held back by its throttle', () => {
  const highlight = () => ({
    id: 'highlight-1',
    type: 'annotation',
    cfi: IMPORTED_CFI,
    text: 'Alice',
    note: '',
    style: 'highlight',
    color: 'yellow',
    page: 1,
    createdAt: 1,
    updatedAt: 1,
  });
  // Each page move dismisses the popup; the first relocate only sets the start.
  const relocate = (cfi: string) =>
    act(() => {
      h.foliateHandlers?.['onRelocate']?.(new CustomEvent('relocate', { detail: { cfi } }));
    });
  const setup = () => {
    vi.useFakeTimers();
    // The toolbar is placed against the book's grid cell.
    if (!document.querySelector('#gridcell-book-1')) {
      const gridCell = document.createElement('div');
      gridCell.id = 'gridcell-book-1';
      document.body.append(gridCell);
    }
    h.progress = { page: 1 };
    h.config.booknotes = [highlight()];
    h.isTextSelected.current = false;
    const view = render(
      <Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />,
    );
    relocate('epubcfi(/6/2)');
    relocate('epubcfi(/6/4)');
    return view;
  };

  afterEach(() => {
    vi.useRealTimers();
    h.isTextSelected.current = true;
  });

  test('leaves a toolbar opened after the dismiss was asked for', () => {
    const { queryByTestId } = setup();
    relocate('epubcfi(/6/6)');
    tapAnnotation(IMPORTED_CFI);
    expect(queryByTestId('annotation-toolbar')).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(queryByTestId('annotation-toolbar')).not.toBeNull();
  });

  test('still closes a toolbar that was open when the dismiss was asked for', () => {
    const { queryByTestId } = setup();
    tapAnnotation(IMPORTED_CFI);
    relocate('epubcfi(/6/6)');
    expect(queryByTestId('annotation-toolbar')).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(queryByTestId('annotation-toolbar')).toBeNull();
  });
});
