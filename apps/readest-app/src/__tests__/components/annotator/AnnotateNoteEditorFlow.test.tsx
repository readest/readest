// @vitest-environment happy-dom
/**
 * #5987 / #5957 — "Annotate" used to highlight the selection and then hand the
 * note off to the annotations sidebar, which lists notes in reading order and
 * virtualizes them. The new note's editor mounted off screen, so the user got a
 * higher annotation count and nothing else: no visible note, no caret.
 *
 * Annotate now opens the editor where the selection already is — inside the
 * annotation toolbar popup on desktop, in a bottom sheet on phone-sized
 * screens — and leaves the sidebar alone.
 */

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { eventDispatcher } from '@/utils/event';
import { BookNote } from '@/types/book';
import { NOTE_PREFIX } from '@/types/view';

// Stand in for the two presentation surfaces so the test can assert *where*
// the editor was handed to, and drive its save/cancel without laying a popup
// or a sheet out in jsdom. Hoisted, because vi.mock factories run before any
// top-level const in this file is initialised.
const stub = vi.hoisted(() => {
  const render = (
    surface: string,
    noteEditor?: { value: string; onSave: (note: string) => void; onCancel: () => void } | null,
    onEditNote?: (note: { id: string }) => void,
  ) => {
    if (!noteEditor) {
      // The bubble's pencil lives on the popup even with no editor open.
      return onEditNote ? (
        <button onClick={() => onEditNote({ id: 'existing-note' })}>stub-edit-note</button>
      ) : null;
    }
    return (
      <div data-testid={`note-editor-${surface}`}>
        <span data-testid={`note-editor-${surface}-value`}>{noteEditor.value}</span>
        <button onClick={() => noteEditor.onSave('a thought worth keeping')}>stub-save</button>
        <button onClick={() => noteEditor.onCancel()}>stub-cancel</button>
      </div>
    );
  };
  return { render };
});

type NoteEditorStub = {
  value: string;
  onSave: (note: string) => void;
  onCancel: () => void;
};

const h = vi.hoisted(() => ({
  actions: null as null | Record<string, () => boolean>,
  config: { booknotes: [] as BookNote[], viewSettings: {} },
  viewSettings: {
    // A non-empty toolbar so the popup actually renders (Annotator suppresses
    // it entirely when there is nothing to show).
    annotationToolbarItems: ['copy'] as string[],
    noteExportConfig: {},
    copyToNotebook: false,
    rtl: false,
    vertical: false,
  },
  saveConfig: vi.fn(),
  updateBooknotes: vi.fn(),
  setConfig: vi.fn(),
  setSideBarVisible: vi.fn(),
  setSearchBarVisible: vi.fn(),
  deselect: vi.fn(),
  suppressNativeSelectionHandles: vi.fn(),
  views: [] as { addAnnotation: ReturnType<typeof vi.fn> }[],
  isSideBarVisible: false,
  isTextSelected: { current: true },
  isHandleDragged: { current: false },
  // On for a test that lays the book cell and the selection out itself.
  realPopupGeometry: false,
  popupPlacement: null as null | { top: number; triangleY: number },
  foliateEvents: null as null | { onRelocate?: (event: Event) => void },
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
    setConfig: h.setConfig,
    saveConfig: h.saveConfig,
    getBookData: () => ({
      book: { format: 'EPUB', primaryLanguage: 'en' },
      bookDoc: { metadata: { language: 'en' } },
      isFixedLayout: false,
    }),
    updateBooknotes: h.updateBooknotes,
  };
  // Annotator reads this store with selectors; useSaveBooknoteNoteText
  // destructures it. Serve both call styles.
  return {
    useBookDataStore: (selector?: (value: typeof state) => unknown) =>
      selector ? selector(state) : state,
  };
});

vi.mock('@/store/readerStore', () => {
  const state = {
    getView: () => ({ deselect: h.deselect }),
    getViewsById: () => h.views,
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
  useSidebarStore: () => ({
    clearBooknotesNav: vi.fn(),
    get isSideBarVisible() {
      return h.isSideBarVisible;
    },
    setSideBarVisible: h.setSideBarVisible,
    setSearchBarVisible: h.setSearchBarVisible,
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
  useFoliateEvents: (_view: unknown, handlers: { onRelocate?: (event: Event) => void }) => {
    h.foliateEvents = handlers;
  },
}));
vi.mock('@/app/reader/hooks/useRendererInputListeners', () => ({
  useRendererInputListeners: () => {},
}));

vi.mock('@/app/reader/hooks/useTextSelector', () => ({
  useTextSelector: () => ({
    isTextSelected: h.isTextSelected,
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
    suppressNativeSelectionHandles: h.suppressNativeSelectionHandles,
    noteAutoTurnPoint: { current: null },
    cancelAutoTurn: vi.fn(),
    onAutoTurn: vi.fn(),
  }),
}));

// jsdom lays nothing out, so the real popup positioning bails on a zero rect
// and the toolbar popup never renders. Feed it fixed anchor points instead.
vi.mock('@/utils/sel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/sel')>();
  return {
    ...actual,
    getPosition: (...args: Parameters<typeof actual.getPosition>) =>
      h.realPopupGeometry
        ? actual.getPosition(...args)
        : { point: { x: 120, y: 200 }, dir: 'up' as const },
    getPopupPosition: (...args: Parameters<typeof actual.getPopupPosition>) =>
      h.realPopupGeometry
        ? actual.getPopupPosition(...args)
        : { point: { x: 120, y: 140 }, dir: 'up' as const },
  };
});

vi.mock('@/services/transformService', () => ({
  transformContent: ({ content }: { content: string }) => Promise.resolve(content),
}));

vi.mock('@/app/reader/components/annotator/AnnotationRangeEditor', async () => {
  const { useState } = await import('react');
  // Renders the annotation it was mounted for next to the one it is showing:
  // the real editor latches its target on mount.
  const RangeEditor = (props: {
    annotation: { id: string };
    isHandleDragged: { current: boolean };
  }) => {
    const [mountedFor] = useState(props.annotation.id);
    h.isHandleDragged = props.isHandleDragged;
    return (
      <div data-testid='annotation-range-editor' data-mounted-for={mountedFor}>
        {props.annotation.id}
      </div>
    );
  };
  return { default: RangeEditor };
});
vi.mock('@/app/reader/components/annotator/SelectionRangeEditor', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/DictionaryPopup', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/DictionarySheet', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/TranslatorPopup', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/ProofreadPopup', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/ExportMarkdownDialog', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/ImportAnnotationsDialog', () => ({
  default: () => null,
}));

vi.mock('@/app/reader/components/annotator/AnnotationPopup', () => ({
  default: (props: {
    noteEditor?: NoteEditorStub | null;
    onEditNote?: (note: { id: string }) => void;
    position: { point: { y: number } };
    trianglePosition: { point: { y: number } };
  }) => {
    h.popupPlacement = { top: props.position.point.y, triangleY: props.trianglePosition.point.y };
    return stub.render('popup', props.noteEditor, props.onEditNote);
  },
}));
vi.mock('@/app/reader/components/annotator/NoteEditorSheet', () => ({
  default: (props: NoteEditorStub) => stub.render('sheet', props),
}));

import Annotator from '@/app/reader/components/annotator/Annotator';

const setViewport = (width: number, height: number) => {
  Object.defineProperty(window, 'innerWidth', { value: width, writable: true, configurable: true });
  Object.defineProperty(window, 'innerHeight', {
    value: height,
    writable: true,
    configurable: true,
  });
};

const selectText = async () => {
  // repositionPopups needs the book's grid cell to measure against.
  if (!document.querySelector('#gridcell-book-1')) {
    const gridCell = document.createElement('div');
    gridCell.id = 'gridcell-book-1';
    document.body.append(gridCell);
  }
  const paragraph = document.createElement('p');
  paragraph.textContent = 'selected text';
  document.body.append(paragraph);
  const range = document.createRange();
  range.selectNodeContents(paragraph);
  await act(async () => {
    await eventDispatcher.dispatch('footnote-selection', {
      key: 'book-1',
      range,
      index: 0,
      cfi: 'epubcfi(/6/2!/4/2)',
    });
  });
};

const annotate = async () => {
  render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
  await selectText();
  act(() => {
    h.actions?.['onAnnotateSelection']?.();
  });
};

const liveAnnotations = () => h.config.booknotes.filter((note) => !note.deletedAt);

beforeEach(() => {
  h.actions = null;
  h.config.booknotes = [];
  h.views = [];
  h.viewSettings.copyToNotebook = false;
  // Mirror the real store: write back whatever array it is handed, since the
  // note-text save builds a new array rather than mutating in place.
  h.updateBooknotes.mockImplementation((_bookKey: string, booknotes: BookNote[]) => {
    h.config.booknotes = booknotes;
    return h.config;
  });
  setViewport(1280, 800);
  h.isSideBarVisible = false;
  h.isTextSelected.current = true;
  vi.clearAllMocks();
});

afterEach(cleanup);

describe('Annotate opens the note editor at the selection', () => {
  test('hands the editor to the toolbar popup on a desktop-sized window', async () => {
    await annotate();

    expect(screen.getByTestId('note-editor-popup')).toBeTruthy();
    expect(screen.queryByTestId('note-editor-sheet')).toBeNull();
    expect(liveAnnotations()).toHaveLength(1);
  });

  test('hands the editor to the bottom sheet on a phone-sized window', async () => {
    setViewport(390, 844);
    await annotate();

    expect(screen.getByTestId('note-editor-sheet')).toBeTruthy();
    expect(screen.queryByTestId('note-editor-popup')).toBeNull();
  });

  test('keeps the editor in the popup when the on-screen keyboard shortens the window (#7570)', async () => {
    // An iPad in landscape: the popup fits. Focusing its textarea raises the
    // keyboard, which leaves the webview a window too short for the popup.
    setViewport(1180, 820);
    const insets = { top: 0, right: 0, bottom: 0, left: 0 };
    const { rerender } = render(<Annotator bookKey='book-1' contentInsets={insets} />);
    await selectText();
    act(() => {
      h.actions?.['onAnnotateSelection']?.();
    });
    expect(screen.getByTestId('note-editor-popup')).toBeTruthy();

    setViewport(1180, 420);
    rerender(<Annotator bookKey='book-1' contentInsets={{ ...insets }} />);

    expect(screen.getByTestId('note-editor-popup')).toBeTruthy();
    expect(screen.queryByTestId('note-editor-sheet')).toBeNull();
  });

  test('places the popup editor again inside the window the keyboard shortened (#7570)', async () => {
    // The book cell fills the window, and the text sits on the page's last line
    // wherever the page now ends: the keyboard shortens the page with the window.
    let gridCell = document.querySelector<HTMLElement>('#gridcell-book-1');
    if (!gridCell) {
      gridCell = document.createElement('div');
      gridCell.id = 'gridcell-book-1';
      document.body.append(gridCell);
    }
    gridCell.getBoundingClientRect = () => new DOMRect(0, 0, window.innerWidth, window.innerHeight);
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: () => [new DOMRect(500, window.innerHeight - 60, 100, 20)],
    });
    h.realPopupGeometry = true;
    try {
      setViewport(1180, 820);
      render(
        <Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />,
      );
      await selectText();
      act(() => {
        h.actions?.['onAnnotateSelection']?.();
      });
      const editor = screen.getByTestId('note-editor-popup');

      setViewport(1180, 420);
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });

      // The same editor, not a remount, so its textarea keeps the focus.
      expect(screen.getByTestId('note-editor-popup')).toBe(editor);
      // The popup opens above its anchor, so the anchor is its bottom edge.
      expect(h.popupPlacement?.top, 'popup top edge').toBeGreaterThanOrEqual(0);
      expect(h.popupPlacement?.triangleY, 'popup anchor').toBeLessThanOrEqual(420);
    } finally {
      h.realPopupGeometry = false;
      delete (Range.prototype as { getClientRects?: unknown }).getClientRects;
      gridCell.remove();
    }
  });

  test('leaves the sidebar alone', async () => {
    await annotate();

    expect(h.setSideBarVisible).not.toHaveBeenCalled();
    expect(h.setSearchBarVisible).not.toHaveBeenCalled();
    expect(h.setConfig).not.toHaveBeenCalledWith(
      'book-1',
      expect.objectContaining({
        viewSettings: expect.objectContaining({ sideBarTab: 'annotations' }),
      }),
    );
  });

  test('saving writes the typed note onto the new annotation and closes the editor', async () => {
    await annotate();

    await act(async () => {
      screen.getByText('stub-save').click();
    });

    expect(liveAnnotations()).toEqual([
      expect.objectContaining({ note: 'a thought worth keeping', text: 'selected text' }),
    ]);
    expect(screen.queryByTestId('note-editor-popup')).toBeNull();
  });

  test.each([
    'onHighlightSelection',
    'onUnderlineSelection',
  ])('%s removes the saved note bubble when deleting its highlight (#6540)', async (action) => {
    h.views = [{ addAnnotation: vi.fn() }, { addAnnotation: vi.fn() }];
    await annotate();
    await act(async () => {
      screen.getByText('stub-save').click();
    });
    const annotation = liveAnnotations()[0]!;
    for (const view of h.views) {
      expect(view.addAnnotation).toHaveBeenCalledWith(
        {
          ...annotation,
          value: `${NOTE_PREFIX}${annotation.cfi}`,
        },
        false,
      );
      view.addAnnotation.mockClear();
    }

    await selectText();
    act(() => {
      h.actions?.[action]?.();
    });

    expect(liveAnnotations()).toHaveLength(0);
    expect(h.saveConfig).toHaveBeenLastCalledWith({}, 'book-1', h.config, settings);
    for (const view of h.views) {
      expect(view.addAnnotation).toHaveBeenCalledWith(
        expect.objectContaining({ value: `${NOTE_PREFIX}${annotation.cfi}` }),
        true,
      );
      expect(view.addAnnotation).toHaveBeenCalledWith(
        expect.objectContaining({ cfi: annotation.cfi }),
        true,
      );
      expect(view.addAnnotation).toHaveBeenCalledTimes(2);
    }
  });

  test('cancelling drops the placeholder highlight it just created (#4791)', async () => {
    await annotate();
    expect(liveAnnotations()).toHaveLength(1);

    act(() => {
      screen.getByText('stub-cancel').click();
    });

    expect(liveAnnotations()).toHaveLength(0);
    expect(screen.queryByTestId('note-editor-popup')).toBeNull();
  });

  const existingNote: BookNote = {
    id: 'existing-note',
    type: 'annotation',
    cfi: 'epubcfi(/6/2!/4/2)',
    text: 'selected text',
    note: 'an older thought',
    style: 'highlight',
    color: 'yellow',
    createdAt: 1,
    updatedAt: 1,
  };

  const editExistingNote = async () => {
    h.config.booknotes = [{ ...existingNote }];
    render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
    await selectText();
    act(() => {
      screen.getByText('stub-edit-note').click();
    });
  };

  // Dropping a footnote-popup selection makes the popup report it cleared a
  // beat later; that echo must not take the editor down with it (#6395).
  test('keeps the editor open when the dropped popup selection reports cleared', async () => {
    await annotate();

    await act(async () => {
      await eventDispatcher.dispatch('footnote-selection', { key: 'book-1' });
    });

    expect(screen.getByTestId('note-editor-popup')).toBeTruthy();
    expect(liveAnnotations()).toHaveLength(1);
  });

  // The text reflows after the page is shown, and the reader re-anchors: the
  // page stays where it was and only the end of its range moves.
  test('keeps the editor open when the page re-anchors after a reflow (#8060)', async () => {
    const relocate = (cfi: string) =>
      act(() => {
        h.foliateEvents?.onRelocate?.(new CustomEvent('relocate', { detail: { cfi } }));
      });
    render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
    relocate('epubcfi(/6/10!/4/2/2,/2,/4/22/1:699)');
    await selectText();
    act(() => {
      h.actions?.['onAnnotateSelection']?.();
    });

    relocate('epubcfi(/6/10!/4/2/2,/2,/4/22/1:567)');
    expect(screen.getByTestId('note-editor-popup')).toBeTruthy();

    // Turning the page still closes it.
    relocate('epubcfi(/6/10!/4/2/2,/4/22/1:567,/4/40/1:120)');
    expect(screen.queryByTestId('note-editor-popup')).toBeNull();
  });

  test('drops the selection so the range handles cannot cover the editor (#5815)', async () => {
    await annotate();

    expect(h.deselect).toHaveBeenCalled();
    expect(h.isTextSelected.current).toBe(false);
  });

  // Annotate re-publishes the selection with the new highlight's CFI stamped,
  // and the selection effect used to answer that by re-showing the toolbar —
  // which focuses its container and steals the caret the note editor's
  // textarea just took (#7511).
  test('does not refocus the toolbar container while the note editor opens (#7511)', async () => {
    render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
    const toolbar = screen.getByRole('toolbar');
    let toolbarFocusCount = 0;
    toolbar.addEventListener('focusin', () => {
      toolbarFocusCount += 1;
    });

    await selectText();
    const focusedWhenToolbarOpened = toolbarFocusCount;
    // The editor's textarea takes focus when it mounts; simulate that by
    // moving focus off the toolbar first, so a re-focus below is observable.
    toolbar.blur();
    expect(document.activeElement).not.toBe(toolbar);

    act(() => {
      h.actions?.['onAnnotateSelection']?.();
    });

    expect(screen.getByTestId('note-editor-popup')).toBeTruthy();
    expect(toolbarFocusCount).toBe(focusedWhenToolbarOpened);
    expect(document.activeElement).not.toBe(toolbar);
  });

  // The #7511 fix stops only the focus: the selection Annotate re-publishes
  // still has to bring the popup up with the editor when the toolbar was
  // hidden, here by an instant quick action a short touch press skipped.
  test('Annotate with the toolbar hidden still shows the note editor', async () => {
    Object.assign(h.viewSettings, {
      enableAnnotationQuickActions: true,
      annotationQuickAction: 'copy',
    });
    try {
      render(
        <Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />,
      );
      await act(async () => {
        await eventDispatcher.dispatch('footnote-pointerdown', {
          key: 'book-1',
          pointerType: 'touch',
        });
      });
      await selectText();
      expect(screen.queryByRole('button', { name: 'stub-cancel' })).toBeNull();

      act(() => {
        h.actions?.['onAnnotateSelection']?.();
      });

      expect(screen.getByTestId('note-editor-popup')).toBeTruthy();
    } finally {
      Object.assign(h.viewSettings, {
        enableAnnotationQuickActions: undefined,
        annotationQuickAction: undefined,
      });
    }
  });

  // The other side of the boundary: a toolbar lookup keeps its selection so
  // dismissing it lands back on the selection toolbar (#5213). Only the note
  // editor consumes the selection; a lookup's handles are hidden for its
  // duration by the same gate instead.
  test.each([
    'onDictionarySelection',
    'onTranslateSelection',
    'onProofreadSelection',
  ])('%s keeps the selection so its dismiss returns to the toolbar (#5213)', async (action) => {
    render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
    await selectText();

    act(() => {
      h.actions?.[action]?.();
    });

    expect(h.deselect).not.toHaveBeenCalled();
    expect(h.isTextSelected.current).toBe(true);
    // ...but the platform's own grabbers go, since no z-index can get a popup
    // above them on iOS.
    expect(h.suppressNativeSelectionHandles).toHaveBeenCalled();
  });

  test('the note bubble pencil opens the same editor, seeded with the existing note', async () => {
    await editExistingNote();
    expect(screen.getByTestId('note-editor-popup-value').textContent).toBe('an older thought');

    await act(async () => {
      screen.getByText('stub-save').click();
    });
    expect(liveAnnotations()).toEqual([
      expect.objectContaining({ id: 'existing-note', note: 'a thought worth keeping' }),
    ]);
  });

  test.each([
    1280, 390,
  ])('keeps the editor open on save failure at viewport %s (#6123)', async (width) => {
    setViewport(width, 844);
    await editExistingNote();
    const surface = width === 390 ? 'sheet' : 'popup';
    let rejectSave!: (error: Error) => void;
    h.saveConfig.mockReturnValueOnce(
      new Promise<void>((_resolve, reject) => {
        rejectSave = reject;
      }),
    );
    act(() => {
      screen.getByText('stub-save').click();
    });
    expect(screen.getByTestId(`note-editor-${surface}`)).toBeTruthy();
    act(() => {
      screen.getByText('stub-save').click();
    });
    expect(h.saveConfig).toHaveBeenCalledTimes(1);
    await act(async () => {
      rejectSave(new Error('disk full'));
    });
    expect(screen.getByTestId(`note-editor-${surface}`)).toBeTruthy();
    await act(async () => {
      screen.getByText('stub-save').click();
    });
    expect(screen.queryByTestId(`note-editor-${surface}`)).toBeNull();
  });

  test('cancelling an existing note never deletes it', async () => {
    await editExistingNote();

    act(() => {
      screen.getByText('stub-cancel').click();
    });

    expect(liveAnnotations()).toEqual([
      expect.objectContaining({ id: 'existing-note', note: 'an older thought' }),
    ]);
  });

  // #4791: the placeholder only lives as long as its editor is presented, and
  // Cancel is not the only way it stops being presented. Opening the sidebar
  // dismisses the popup from an effect, which used to clear the target and
  // leave the empty highlight behind.
  test('drops the placeholder when the editor is dismissed, not just cancelled', async () => {
    const view = render(
      <Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />,
    );
    await selectText();
    act(() => {
      h.actions?.['onAnnotateSelection']?.();
    });
    expect(liveAnnotations()).toHaveLength(1);

    h.isSideBarVisible = true;
    act(() => {
      view.rerender(
        <Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />,
      );
    });

    expect(screen.queryByTestId('note-editor-popup')).toBeNull();
    expect(liveAnnotations()).toHaveLength(0);
  });

  test('keeps the style and colour of the highlight it adds a note to', async () => {
    h.config.booknotes = [
      {
        id: 'existing',
        type: 'annotation',
        cfi: 'epubcfi(/6/2!/4/2)',
        style: 'underline',
        color: 'violet',
        text: 'selected text',
        note: '',
        createdAt: 1,
        updatedAt: 1,
      } as BookNote,
    ];

    await annotate();

    expect(liveAnnotations()).toEqual([
      expect.objectContaining({ id: 'existing', style: 'underline', color: 'violet' }),
    ]);
  });

  test('cancelling keeps a highlight that already existed before Annotate', async () => {
    render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
    await selectText();
    // Highlight first, so Annotate attaches a note to an existing record
    // instead of creating a placeholder of its own.
    act(() => {
      h.actions?.['onHighlightSelection']?.();
    });
    act(() => {
      h.actions?.['onAnnotateSelection']?.();
    });
    expect(liveAnnotations()).toHaveLength(1);

    act(() => {
      screen.getByText('stub-cancel').click();
    });

    expect(liveAnnotations()).toHaveLength(1);
  });
});

// #6390: a highlight tapped inside the footnote popup opens its range handles,
// the same as one tapped on the page, so its boundaries can be adjusted there.
describe('Tapping a highlight in the footnote popup', () => {
  test('opens the range editor on that highlight', async () => {
    h.config.booknotes = [
      {
        id: 'popup-highlight',
        type: 'annotation',
        cfi: 'epubcfi(/6/2!/4/2)',
        text: 'selected text',
        style: 'highlight',
        color: 'yellow',
        note: '',
        createdAt: 1,
        updatedAt: 1,
      } as BookNote,
    ];
    render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
    const paragraph = document.createElement('p');
    paragraph.textContent = 'selected text';
    document.body.append(paragraph);
    const range = document.createRange();
    range.selectNodeContents(paragraph);

    await act(async () => {
      await eventDispatcher.dispatch('footnote-selection', {
        key: 'book-1',
        range,
        index: 0,
        cfi: 'epubcfi(/6/2!/4/2)',
        annotated: true,
      });
    });

    expect(screen.getByTestId('annotation-range-editor').textContent).toBe('popup-highlight');
  });

  // A handle held in the page corner turns the page, and goes on there (#9787).
  test('keeps a highlight open when its own handle turns the page', async () => {
    h.config.booknotes = [
      {
        id: 'popup-highlight',
        type: 'annotation',
        cfi: 'epubcfi(/6/2!/4/2)',
        text: 'selected text',
        style: 'highlight',
        color: 'yellow',
        note: '',
        createdAt: 1,
        updatedAt: 1,
      } as BookNote,
    ];
    render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
    const paragraph = document.createElement('p');
    paragraph.textContent = 'selected text';
    document.body.append(paragraph);
    const range = document.createRange();
    range.selectNodeContents(paragraph);

    await act(async () => {
      await eventDispatcher.dispatch('footnote-selection', {
        key: 'book-1',
        range,
        index: 0,
        cfi: 'epubcfi(/6/2!/4/2)',
        annotated: true,
      });
    });

    h.isTextSelected.current = false;
    const relocate = (cfi: string) =>
      act(() => {
        h.foliateEvents?.onRelocate?.(new CustomEvent('relocate', { detail: { cfi } }));
      });
    relocate('epubcfi(/6/2!/4,/2/1:0,/4/1:9)');

    h.isHandleDragged.current = true;
    relocate('epubcfi(/6/2!/4,/4/1:9,/6/1:9)');
    expect(screen.queryByTestId('annotation-range-editor')).toBeTruthy();

    h.isHandleDragged.current = false;
    relocate('epubcfi(/6/2!/4,/6/1:9,/8/1:9)');
    expect(screen.queryByTestId('annotation-range-editor')).toBeNull();
  });

  // #6390 review: the range editor latches the annotation it edits when it
  // mounts. Going straight from one popup highlight to another kept it
  // mounted, so dragging the second one's handles rewrote the first.
  test('gives the next highlight tapped its own range editor', async () => {
    const highlight = (id: string, cfi: string) =>
      ({
        id,
        type: 'annotation',
        cfi,
        text: 'selected text',
        style: 'highlight',
        color: 'yellow',
        note: '',
        createdAt: 1,
        updatedAt: 1,
      }) as BookNote;
    h.config.booknotes = [
      highlight('first', 'epubcfi(/6/2!/4/2)'),
      highlight('second', 'epubcfi(/6/2!/4/4)'),
    ];
    render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
    const tap = async (cfi: string) => {
      const paragraph = document.createElement('p');
      paragraph.textContent = 'selected text';
      document.body.append(paragraph);
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      await act(async () => {
        await eventDispatcher.dispatch('footnote-selection', {
          key: 'book-1',
          range,
          index: 0,
          cfi,
          annotated: true,
        });
      });
    };

    await tap('epubcfi(/6/2!/4/2)');
    await tap('epubcfi(/6/2!/4/4)');

    const editor = screen.getByTestId('annotation-range-editor');
    expect(editor.textContent).toBe('second');
    expect(editor.dataset['mountedFor']).toBe('second');
  });
});
