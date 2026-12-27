// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { useNotebookDocumentStore } from '@/store/notebookDocumentStore';
import { eventDispatcher } from '@/utils/event';

const h = vi.hoisted(() => ({
  actions: null as null | Record<string, () => boolean>,
  config: { booknotes: [] as unknown[], viewSettings: {} },
  viewSettings: {
    annotationToolbarItems: [] as string[],
    noteExportConfig: {},
    copyToNotebook: false,
    copyWithCitation: false,
    rtl: false,
    vertical: false,
  },
  saveConfig: vi.fn(),
  updateBooknotes: vi.fn(),
  view: null as unknown,
  writeTextToClipboard: vi.fn(),
  isFixedLayout: false,
  foliate: {} as Record<string, (event: Event) => void>,
  sizeCalls: 0,
  setNotebookVisible: vi.fn(),
  setSideBarBookKey: vi.fn(),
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
  useTranslation: () => (value: string, options?: Record<string, unknown>) =>
    value.replace(/{{(\w+)}}/g, (_match, key: string) => String(options?.[key] ?? '')),
}));

vi.mock('@/hooks/useResponsiveSize', () => ({
  // called on every Annotator render: counts them
  useResponsiveSize: (value: number) => {
    h.sizeCalls++;
    return value;
  },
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
      book: {
        format: 'EPUB',
        primaryLanguage: 'en',
        title: 'Upstream',
        author: 'Dan Heath',
        metadata: { published: '2020-03-03' },
      },
      bookDoc: {
        metadata: { language: 'en' },
        // No CFIs: only reflowable EPUBs get TOC CFIs baked, PDFs and the
        // other formats don't.
        toc: [
          { id: 1, label: 'Chapter 9', href: 'ch9.xhtml', index: 0 },
          { id: 2, label: 'Notes', href: 'notes.xhtml', index: 1 },
        ],
      },
      isFixedLayout: h.isFixedLayout,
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
    getView: () => h.view,
    getViewsById: () => [],
    getViewSettings: () => h.viewSettings,
  };
  return {
    useReaderStore: (selector?: (value: typeof state) => unknown) =>
      selector ? selector(state) : state,
  };
});

vi.mock('@/store/readerProgressStore', () => ({
  getBookProgress: () => ({ page: 1, sectionHref: 'ch9.xhtml' }),
  useBookProgress: () => ({ page: 1, sectionHref: 'chapter.xhtml' }),
}));

vi.mock('@/store/notebookStore', () => ({
  useNotebookStore: () => ({
    setNotebookVisible: h.setNotebookVisible,
    setNotebookActiveTab: vi.fn(),
    setNotebookNewAnnotation: vi.fn(),
    setNotebookNewHighlightIds: vi.fn(),
  }),
}));

vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: Object.assign(() => ({ clearBooknotesNav: vi.fn(), isSideBarVisible: false }), {
    getState: () => ({ setSideBarBookKey: h.setSideBarBookKey }),
  }),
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
  useFoliateEvents: (_view: unknown, handlers: Record<string, (event: Event) => void>) => {
    h.foliate = handlers;
  },
}));
vi.mock('@/app/reader/hooks/useRendererInputListeners', () => ({
  useRendererInputListeners: () => {},
}));

vi.mock('@/app/reader/hooks/useTextSelector', () => ({
  useTextSelector: () => ({
    isTextSelected: { current: false },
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
    handleUpToPopup: vi.fn(),
    handleContextmenu: vi.fn(),
    dragSelectionTo: vi.fn(),
    suppressNativeSelectionHandles: vi.fn(),
    noteAutoTurnPoint: { current: null },
    cancelAutoTurn: vi.fn(),
    onAutoTurn: vi.fn(),
  }),
}));

vi.mock('@/utils/clipboard', () => ({ writeTextToClipboard: h.writeTextToClipboard }));

vi.mock('@/services/transformService', () => ({
  transformContent: ({ content }: { content: string }) => Promise.resolve(content),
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

const selectPopupText = async (cfi?: string) => {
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
    });
  });
};

// A main-view (non-popup) selection, the state Ctrl/Cmd+R acts on. The
// `wordlens-dictionary` route is the one selection source that survives this
// harness's mocks -- `footnote-selection` always stamps `popup: true`, and
// `onReadAloudSelection` deliberately bails on popup ranges.
const selectMainViewText = async (text = 'the river rounded a steep shoulder of land') => {
  const paragraph = document.createElement('p');
  paragraph.textContent = text;
  document.body.append(paragraph);
  h.view = {
    renderer: {
      getContents: () => [{ doc: document, index: 0 }],
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getCFI: () => 'epubcfi(/6/2!/4/2)',
    getProgressOf: () => ({ tocItem: { href: 'ch9.xhtml' }, pageItem: { label: '152' } }),
    deselect: vi.fn(),
  };
  await act(async () => {
    await eventDispatcher.dispatch('wordlens-dictionary', {
      bookKey: 'book-1',
      element: paragraph,
      word: text,
    });
  });
  return paragraph;
};

describe('Annotator popup shortcuts', () => {
  beforeEach(() => {
    h.actions = null;
    h.view = null;
    h.config.booknotes = [];
    h.viewSettings.copyToNotebook = false;
    h.viewSettings.copyWithCitation = false;
    h.isFixedLayout = false;
    h.updateBooknotes.mockImplementation(() => h.config);
    useNotebookDocumentStore.getState().reset();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  test.each([
    'onHighlightSelection',
    'onUnderlineSelection',
  ])('%s does not claim popup text without a CFI', async (action) => {
    render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
    await selectPopupText();

    let handled: boolean | undefined;
    act(() => {
      handled = h.actions?.[action]?.();
    });

    expect(handled).toBe(false);
    expect(h.updateBooknotes).not.toHaveBeenCalled();
  });

  test.each([
    'onHighlightSelection',
    'onUnderlineSelection',
  ])('%s still handles popup text with a CFI', async (action) => {
    render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
    await selectPopupText('epubcfi(/6/2!/4/2)');

    let handled: boolean | undefined;
    act(() => {
      handled = h.actions?.[action]?.();
    });

    expect(handled).toBe(true);
    expect(h.updateBooknotes).toHaveBeenCalledOnce();
  });

  // #5011: Ctrl/Cmd+R is documented as "Readest reads the selection and stops",
  // but the handler called handleSpeakText() without an argument, so `oneTime`
  // fell back to false. useTTSControl then took the startFromRange branch,
  // which begins at the top of the containing block and carries on through the
  // book -- reading from the start of the paragraph and past the selection.
  test('onReadAloudSelection speaks only the selection', async () => {
    render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
    await selectMainViewText();

    const speaks: { oneTime?: boolean; range?: Range }[] = [];
    const capture = (event: CustomEvent) => {
      speaks.push(event.detail);
    };
    eventDispatcher.on('tts-speak', capture);

    let handled: boolean | undefined;
    await act(async () => {
      handled = h.actions?.['onReadAloudSelection']?.();
    });
    eventDispatcher.off('tts-speak', capture);

    expect(handled).toBe(true);
    expect(speaks).toHaveLength(1);
    expect(speaks[0]!.oneTime).toBe(true);
  });

  // #7926: with Copy with Citation on, Copy puts the book, chapter and the
  // printed page after the passage. The Notebook excerpt stays the passage.
  test('copies the passage with its citation when Copy with Citation is on', async () => {
    h.viewSettings.copyWithCitation = true;
    h.viewSettings.copyToNotebook = true;
    render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
    await selectMainViewText('Getting short-term measures right is frustratingly complex.');

    await act(async () => {
      h.actions?.['onCopySelection']?.();
    });

    await vi.waitFor(() => expect(h.writeTextToClipboard).toHaveBeenCalledOnce());
    expect(h.writeTextToClipboard).toHaveBeenCalledWith(
      'Getting short-term measures right is frustratingly complex.\n\n' +
        '— Dan Heath, Upstream (2020), Chapter 9, p. 152',
    );
    expect(h.config.booknotes).toEqual([
      expect.objectContaining({
        type: 'excerpt',
        text: 'Getting short-term measures right is frustratingly complex.',
      }),
    ]);
  });

  // A footnote popup's range is not in the section document: the citation
  // names the chapter being read and no page.
  test('cites a footnote popup selection by the chapter being read', async () => {
    h.viewSettings.copyWithCitation = true;
    render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
    await selectPopupText('epubcfi(/6/4!/4/2)');

    await act(async () => {
      h.actions?.['onCopySelection']?.();
    });

    await vi.waitFor(() => expect(h.writeTextToClipboard).toHaveBeenCalledOnce());
    expect(h.writeTextToClipboard).toHaveBeenCalledWith(
      'selected text\n\n— Dan Heath, Upstream (2020), Chapter 9',
    );
  });

  // A popup selection's page is the reading page, not the footnote's, in a
  // fixed-layout book too.
  test('cites a footnote popup selection without a page in a fixed-layout book', async () => {
    h.viewSettings.copyWithCitation = true;
    h.isFixedLayout = true;
    render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
    await selectPopupText('epubcfi(/6/4!/4/2)');

    await act(async () => {
      h.actions?.['onCopySelection']?.();
    });

    await vi.waitFor(() => expect(h.writeTextToClipboard).toHaveBeenCalledOnce());
    expect(h.writeTextToClipboard).toHaveBeenCalledWith(
      'selected text\n\n— Dan Heath, Upstream (2020), Chapter 9',
    );
  });

  test('copies only the passage when Copy with Citation is off', async () => {
    render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
    await selectMainViewText('Getting short-term measures right is frustratingly complex.');

    await act(async () => {
      h.actions?.['onCopySelection']?.();
    });

    await vi.waitFor(() => expect(h.writeTextToClipboard).toHaveBeenCalledOnce());
    expect(h.writeTextToClipboard).toHaveBeenCalledWith(
      'Getting short-term measures right is frustratingly complex.',
    );
  });

  // The Notebook shows the book the sidebar is on, which can be the other one of
  // two open books (#9309).
  test('opens the Notebook of the book a passage is copied from', async () => {
    h.viewSettings.copyToNotebook = true;
    render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
    await selectMainViewText('A passage.');

    await act(async () => {
      h.actions?.['onCopySelection']?.();
    });

    expect(h.setNotebookVisible).toHaveBeenCalledWith(true);
    expect(h.setSideBarBookKey).toHaveBeenCalledWith('book-1');
  });

  test('stores copied excerpts without inserting them into the Notebook editor', async () => {
    h.viewSettings.copyToNotebook = true;
    useNotebookDocumentStore.getState().hydrate('book', '# Existing notes', null);
    render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
    await selectPopupText('epubcfi(/6/2!/4/2)');

    act(() => {
      h.actions?.['onCopySelection']?.();
    });

    expect(h.config.booknotes).toEqual([
      expect.objectContaining({ type: 'excerpt', text: 'selected text' }),
    ]);
    expect(useNotebookDocumentStore.getState().sessions['book']?.content).toBe('# Existing notes');
  });

  // The excerpt may carry a synced stamp ahead of this device's clock; copying
  // over it again must still be the later change (#6544).
  test('restamps an existing excerpt after its synced stamp', async () => {
    h.viewSettings.copyToNotebook = true;
    const ahead = Date.now() + 60_000;
    h.config.booknotes = [
      {
        id: 'ex-1',
        type: 'excerpt',
        cfi: 'epubcfi(/6/2!/4/2)',
        note: '',
        text: 'old text',
        createdAt: 1,
        updatedAt: ahead,
      },
    ];
    render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
    await selectPopupText('epubcfi(/6/2!/4/2)');

    act(() => {
      h.actions?.['onCopySelection']?.();
    });

    const [excerpt] = h.config.booknotes as { id: string; updatedAt: number }[];
    expect(excerpt!.id).toBe('ex-1');
    expect(excerpt!.updatedAt).toBeGreaterThan(ahead);
  });

  // An excerpt can carry a note written in Grimmory; copying the same passage
  // again must not wipe it (#8647).
  test('keeps the note of an excerpt copied again', async () => {
    h.viewSettings.copyToNotebook = true;
    h.config.booknotes = [
      {
        id: 'ex-1',
        type: 'excerpt',
        cfi: 'epubcfi(/6/2!/4/2)',
        note: 'written in Grimmory',
        text: 'selected text',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
    await selectPopupText('epubcfi(/6/2!/4/2)');

    act(() => {
      h.actions?.['onCopySelection']?.();
    });

    expect(h.config.booknotes).toEqual([
      expect.objectContaining({ id: 'ex-1', note: 'written in Grimmory' }),
    ]);
  });
});

describe('Annotator page turn', () => {
  afterEach(() => cleanup());

  // Every page turn dismisses the popups. With none open that must change nothing: an
  // Annotator re-render re-renders the reader under it, costly on slow devices.
  test('a page turn with no popup open does not re-render', () => {
    render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
    const relocate = (cfi: string) =>
      act(() => h.foliate['onRelocate']!(new CustomEvent('relocate', { detail: { cfi } })));
    relocate('epubcfi(/6/2!/4/2)');
    const before = h.sizeCalls;
    relocate('epubcfi(/6/2!/4/8)');
    expect(h.sizeCalls).toBe(before);
  });
});
