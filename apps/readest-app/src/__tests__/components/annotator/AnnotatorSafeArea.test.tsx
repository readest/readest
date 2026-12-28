// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

import type { Position, Rect, TextSelection } from '@/utils/sel';

// The selection toolbar, like the footnote popup, is placed inside the cell's
// safe region on every phone, not only on iPhone Duo: off the Duo it opened
// under the Dynamic Island when the selection sat near the top (#7389).

const h = vi.hoisted(() => ({
  viewSettings: {
    annotationToolbarItems: ['copy'] as string[],
    annotationToolbarMoreItems: [] as string[],
    noteExportConfig: {},
    copyToNotebook: false,
    rtl: false,
    vertical: false,
    ttsPlayerStyle: 'full',
  },
  viewStates: {} as Record<string, { ttsEnabled?: boolean }>,
  view: {
    addAnnotation: vi.fn(),
    deselect: () => {},
    getCFI: () => 'epubcfi(/6/4!/4/2,/1:0,/1:9)',
    addEventListener: () => {},
    removeEventListener: () => {},
    renderer: { getContents: () => [], addEventListener: () => {}, removeEventListener: () => {} },
  },
  setSelection: null as null | ((selection: TextSelection) => void),
  // The rects the toolbar is positioned against, and where it renders.
  rects: [] as Rect[],
  dir: 'up' as Position['dir'],
  toolbar: null as null | Position,
  // The toolbar's size, as placed and as rendered.
  placedSizes: [] as [number, number][],
  rendered: null as null | { width: number; height: number; columns?: number },
  // The tools drawn with a separator before them.
  groupStarts: [] as string[],
  buttons: [] as { tooltipText: string; onClick: () => void }[],
  // The More panel's tools and the region it stays in, while it is open.
  more: null as null | { buttons: { tooltipText: string }[]; bounds: Rect; onClose: () => void },
  // The insets the translator and proofread popups are given.
  lookupInsets: {} as Record<string, unknown>,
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
  useEnv: () => ({ envConfig: {}, appService: { isMobile: true } }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (value: string) => value }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (value: number) => value }));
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
// An ordinary iPhone: not the Duo.
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({
    isDarkMode: false,
    isIPhoneDuo: false,
    themeCode: { bg: '#fff', fg: '#000', primary: '#00f' },
  }),
}));
vi.mock('@/store/bookDataStore', () => {
  const state = {
    getConfig: () => ({ booknotes: [], viewSettings: {} }),
    setConfig: vi.fn(),
    saveConfig: vi.fn(),
    getBookData: () => ({
      book: { title: 'My Book', format: 'EPUB', primaryLanguage: 'en' },
      bookDoc: { metadata: { language: 'en' }, toc: [] },
      isFixedLayout: false,
    }),
    updateBooknotes: vi.fn(),
  };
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
    get viewStates() {
      return h.viewStates;
    },
  };
  return {
    useReaderStore: (selector?: (value: typeof state) => unknown) =>
      selector ? selector(state) : state,
  };
});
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
vi.mock('@/app/reader/hooks/useFoliateEvents', () => ({ useFoliateEvents: () => {} }));
vi.mock('@/app/reader/hooks/useRendererInputListeners', () => ({
  useRendererInputListeners: () => {},
}));
vi.mock('@/app/reader/hooks/useTextSelector', () => ({
  useTextSelector: (_key: string, _insets: unknown, setSelection: (s: TextSelection) => void) => {
    h.setSelection = setSelection;
    return {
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
    };
  },
}));

// happy-dom lays nothing out, so feed the positioning fixed points relative to
// the rect it is given, and record that rect.
vi.mock('@/utils/sel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/sel')>();
  return {
    ...actual,
    getPosition: (_target: unknown, rect: Rect) => {
      h.rects.push(rect);
      return { point: { x: 120, y: 200 }, dir: h.dir };
    },
    getPopupPosition: (_target: unknown, _rect: Rect, width: number, height: number) => {
      h.placedSizes.push([width, height]);
      return { point: { x: 120, y: 140 }, dir: 'up' as const };
    },
  };
});

vi.mock('@/services/transformService', () => ({
  transformContent: ({ content }: { content: string }) => Promise.resolve(content),
}));
vi.mock('@/app/reader/components/annotator/AnnotationRangeEditor', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/SelectionRangeEditor', () => ({
  default: () => <div data-testid='selection-handles' />,
}));
vi.mock('@/app/reader/components/annotator/AnnotationPopup', () => ({
  default: ({
    position,
    buttons,
    popupWidth,
    popupHeight,
    toolbarColumns,
    moreTools,
  }: {
    position: Position;
    buttons: { tooltipText: string; separatorBefore?: boolean; onClick: () => void }[];
    moreTools: typeof h.more;
    popupWidth: number;
    popupHeight: number;
    toolbarColumns?: number;
  }) => {
    h.toolbar = position;
    h.rendered = { width: popupWidth, height: popupHeight, columns: toolbarColumns };
    h.groupStarts = buttons.filter((b) => b.separatorBefore).map((b) => b.tooltipText);
    h.buttons = buttons;
    h.more = moreTools;
    return null;
  },
}));
vi.mock('@/app/reader/components/annotator/DictionaryPopup', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/DictionarySheet', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/TranslatorPopup', () => ({
  default: ({ safeAreaInsets }: { safeAreaInsets?: unknown }) => {
    h.lookupInsets['translator'] = safeAreaInsets;
    return null;
  },
}));
vi.mock('@/app/reader/components/annotator/ProofreadPopup', () => ({
  default: ({ safeAreaInsets }: { safeAreaInsets?: unknown }) => {
    h.lookupInsets['proofread'] = safeAreaInsets;
    return null;
  },
}));
vi.mock('@/app/reader/components/annotator/ExportMarkdownDialog', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/ImportAnnotationsDialog', () => ({
  default: () => null,
}));

import Annotator from '@/app/reader/components/annotator/Annotator';
import { DEFAULT_ANNOTATION_TOOLBAR_ITEMS } from '@/utils/annotationToolbar';

afterEach(() => {
  cleanup();
  document.getElementById('gridcell-book-1')?.remove();
  h.rects = [];
  h.toolbar = null;
  h.placedSizes = [];
  h.rendered = null;
  h.buttons = [];
  h.more = null;
  h.lookupInsets = {};
  h.viewSettings.annotationToolbarItems = ['copy'];
  h.viewSettings.annotationToolbarMoreItems = [];
  h.viewSettings.ttsPlayerStyle = 'full';
  h.viewStates = {};
  h.dir = 'up';
});

test('places the selection toolbar inside the safe area off the Duo', () => {
  // A 393x852 phone cell with the Dynamic Island's 59px and the home
  // indicator's 34px insets.
  const gridCell = document.createElement('div');
  gridCell.id = 'gridcell-book-1';
  gridCell.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: 393, bottom: 852, width: 393, height: 852 }) as DOMRect;
  document.body.appendChild(gridCell);
  render(
    <Annotator
      bookKey='book-1'
      contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }}
      gridInsets={{ top: 59, right: 0, bottom: 34, left: 0 }}
    />,
  );
  const doc = document.implementation.createHTMLDocument('page');
  doc.body.innerHTML = '<p>a passage</p>';
  const range = doc.createRange();
  range.selectNodeContents(doc.body.firstChild!);
  act(() =>
    h.setSelection!({
      key: 'book-1',
      text: 'a passage',
      page: 1,
      range,
      index: 2,
      cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:9)',
    }),
  );

  expect(h.rects.at(-1)).toEqual({ left: 0, top: 59, right: 393, bottom: 818 });
  // Placed relative to the safe region, then shifted back to cell coordinates.
  expect(h.toolbar?.point).toEqual({ x: 120, y: 140 + 59 });
});

// #8829: the toolbar sits over the Minimal Read Aloud player (z-[43] over its
// z-40) and took the taps meant for Pause. While Read Aloud runs, it is placed
// above the band the player keeps clear, as the page text is.
test.each([
  ['minimal', true, 852 - (16 + 56 + 34 * 0.33)],
  ['minimal', false, 818],
  ['full', true, 818],
])('keeps the toolbar clear of the %s player (Read Aloud on: %s)', (style, tts, bottom) => {
  h.viewSettings.ttsPlayerStyle = style;
  h.viewStates = { 'book-1': { ttsEnabled: tts } };
  const gridCell = document.createElement('div');
  gridCell.id = 'gridcell-book-1';
  gridCell.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: 393, bottom: 852, width: 393, height: 852 }) as DOMRect;
  document.body.appendChild(gridCell);
  render(
    <Annotator
      bookKey='book-1'
      contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }}
      gridInsets={{ top: 59, right: 0, bottom: 34, left: 0 }}
    />,
  );
  const doc = document.implementation.createHTMLDocument('page');
  doc.body.innerHTML = '<p>a passage</p>';
  const range = doc.createRange();
  range.selectNodeContents(doc.body.firstChild!);
  act(() =>
    h.setSelection!({
      key: 'book-1',
      text: 'a passage',
      page: 1,
      range,
      index: 2,
      cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:9)',
    }),
  );

  expect(h.rects.at(-1)).toEqual({ left: 0, top: 59, right: 393, bottom });
  expect(h.toolbar?.point).toEqual({ x: 120, y: 140 + 59 });
});

// #8834 review: on a phone in landscape, or in the lower of two stacked books,
// the band above the Minimal player left less room than a lookup popup, which
// was then pushed past the cell's top edge. While the band is kept clear, the
// lookup popups fit above it in the cell; with Read Aloud off they keep their
// sizes.
test.each([
  [true, 360, 360, [236.08, 236.08, 200]],
  [false, 360, 360, [340, 265, 200]],
  [true, 800, 400, [276.08, 265, 200]],
])('fits the lookup popups above the player (Read Aloud on: %s, window %i, cell %i)', (tts, windowHeight, cellHeight, heights) => {
  const innerHeight = window.innerHeight;
  Object.defineProperty(window, 'innerHeight', {
    value: windowHeight,
    writable: true,
    configurable: true,
  });
  h.viewSettings.ttsPlayerStyle = 'minimal';
  h.viewStates = { 'book-1': { ttsEnabled: tts } };
  const gridCell = document.createElement('div');
  gridCell.id = 'gridcell-book-1';
  gridCell.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      right: 800,
      bottom: cellHeight,
      width: 800,
      height: cellHeight,
    }) as DOMRect;
  document.body.appendChild(gridCell);
  render(
    <Annotator
      bookKey='book-1'
      contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }}
      gridInsets={{ top: 24, right: 0, bottom: 24, left: 0 }}
    />,
  );
  const doc = document.implementation.createHTMLDocument('page');
  doc.body.innerHTML = '<p>a passage</p>';
  const range = doc.createRange();
  range.selectNodeContents(doc.body.firstChild!);
  act(() =>
    h.setSelection!({
      key: 'book-1',
      text: 'a passage',
      page: 1,
      range,
      index: 2,
      cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:9)',
    }),
  );
  Object.defineProperty(window, 'innerHeight', {
    value: innerHeight,
    writable: true,
    configurable: true,
  });

  // Dictionary, translator and proofread, after the toolbar.
  const placed = h.placedSizes.slice(-3).map(([, height]) => height);
  placed.forEach((height, i) => expect(height).toBeCloseTo(heights[i]!, 5));
  const bounds = h.rects.at(-1)!;
  if (tts) {
    for (const height of placed) {
      expect(height + 2 * 10).toBeLessThanOrEqual(bounds.bottom - bounds.top);
    }
  }
});

// #8844: the translator and proofread popups grow with their content from where
// they are placed, down to the room Popup measures from the triangle to the
// window's bottom. While the band above the Minimal player is kept clear, that
// room ends at the band: the inset takes away the band and, since Popup
// measures in cell coordinates, the part of the window outside the cell.
test.each([
  ['minimal', true, 852, 852, 16 + 56 + 34 * 0.33],
  ['minimal', false, 852, 852, undefined],
  ['full', true, 852, 852, undefined],
  // One of two stacked books.
  ['minimal', true, 852, 426, 426 + 16 + 56 + 34 * 0.33],
])('keeps the translator and proofread popups above the %s player (Read Aloud on: %s, window %i, cell %i)', (style, tts, windowHeight, cellHeight, bottom) => {
  const innerHeight = window.innerHeight;
  Object.defineProperty(window, 'innerHeight', {
    value: windowHeight,
    writable: true,
    configurable: true,
  });
  h.viewSettings.ttsPlayerStyle = style;
  h.viewSettings.annotationToolbarItems = ['translate', 'proofread'];
  h.viewStates = { 'book-1': { ttsEnabled: tts } };
  const gridCell = document.createElement('div');
  gridCell.id = 'gridcell-book-1';
  gridCell.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      right: 393,
      bottom: cellHeight,
      width: 393,
      height: cellHeight,
    }) as DOMRect;
  document.body.appendChild(gridCell);
  render(
    <Annotator
      bookKey='book-1'
      contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }}
      gridInsets={{ top: 59, right: 0, bottom: 34, left: 0 }}
    />,
  );
  const doc = document.implementation.createHTMLDocument('page');
  doc.body.innerHTML = '<p>a passage</p>';
  const range = doc.createRange();
  range.selectNodeContents(doc.body.firstChild!);
  act(() =>
    h.setSelection!({
      key: 'book-1',
      text: 'a passage',
      page: 1,
      range,
      index: 2,
      cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:9)',
    }),
  );
  const tools = h.buttons;
  act(() => tools.find((b) => b.tooltipText === 'Translate')!.onClick());
  act(() => tools.find((b) => b.tooltipText === 'Proofread')!.onClick());
  Object.defineProperty(window, 'innerHeight', {
    value: innerHeight,
    writable: true,
    configurable: true,
  });

  for (const popup of ['translator', 'proofread']) {
    expect(h.lookupInsets).toHaveProperty(popup);
    expect(h.lookupInsets[popup]).toEqual(
      bottom === undefined
        ? undefined
        : { top: 0, right: 0, bottom: expect.closeTo(bottom, 5), left: 0 },
    );
  }
});

// The settings writer changes viewSettings in place, so a switch of player
// style while Read Aloud runs must still move the bounds (#8829).
test('follows a player style switched in place while Read Aloud is on', () => {
  h.viewStates = { 'book-1': { ttsEnabled: true } };
  const gridCell = document.createElement('div');
  gridCell.id = 'gridcell-book-1';
  gridCell.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: 393, bottom: 852, width: 393, height: 852 }) as DOMRect;
  document.body.appendChild(gridCell);
  const insets = { top: 59, right: 0, bottom: 34, left: 0 };
  const { rerender } = render(
    <Annotator
      bookKey='book-1'
      contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }}
      gridInsets={insets}
    />,
  );
  const doc = document.implementation.createHTMLDocument('page');
  doc.body.innerHTML = '<p>a passage</p>';
  const range = doc.createRange();
  range.selectNodeContents(doc.body.firstChild!);
  const select = (cfi: string) =>
    act(() => h.setSelection!({ key: 'book-1', text: 'a passage', page: 1, range, index: 2, cfi }));
  select('epubcfi(/6/4!/4/2,/1:0,/1:9)');
  expect(h.rects.at(-1)?.bottom).toBe(818);

  h.viewSettings.ttsPlayerStyle = 'minimal';
  rerender(
    <Annotator
      bookKey='book-1'
      contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }}
      gridInsets={insets}
    />,
  );
  select('epubcfi(/6/4!/4/2,/1:0,/1:8)');
  expect(h.rects.at(-1)?.bottom).toBe(852 - (16 + 56 + 34 * 0.33));
});

// #8829: a toolbar that opens downward draws the style/color strip below
// itself, so the two are clamped as one block, or the strip hangs past the
// bounds onto the Read Aloud player.
test.each([
  ['down', ['copy', 'highlight'], 44 + 44],
  ['up', ['copy', 'highlight'], 44],
  ['down', ['copy'], 44],
])('clamps a %s toolbar of %j with its style strip', (dir, items, height) => {
  h.dir = dir as Position['dir'];
  h.viewSettings.annotationToolbarItems = items;
  const gridCell = document.createElement('div');
  gridCell.id = 'gridcell-book-1';
  gridCell.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: 393, bottom: 852, width: 393, height: 852 }) as DOMRect;
  document.body.appendChild(gridCell);
  render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
  const doc = document.implementation.createHTMLDocument('page');
  doc.body.innerHTML = '<p>a passage</p>';
  const range = doc.createRange();
  range.selectNodeContents(doc.body.firstChild!);
  act(() =>
    h.setSelection!({
      key: 'book-1',
      text: 'a passage',
      page: 1,
      range,
      index: 2,
      cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:9)',
    }),
  );

  expect(h.placedSizes[0]?.[1]).toBe(height);
});

// #8013: on a phone, the tools past the ninth scrolled out of sight with no
// scrollbar. They take a second row, and the toolbar is placed at that height.
test.each([
  [8, { width: 300, height: 44, columns: undefined }],
  [10, { width: 220, height: 88, columns: 5 }],
])('sizes a toolbar of %i tools to rows that fit', (count, size) => {
  h.viewSettings.annotationToolbarItems = [
    'copy',
    'copylink',
    'annotate',
    'search',
    'dictionary',
    'vocabulary',
    'translate',
    'tts',
    'proofread',
    'quotecard',
  ].slice(0, count);
  const gridCell = document.createElement('div');
  gridCell.id = 'gridcell-book-1';
  gridCell.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: 360, bottom: 780, width: 360, height: 780 }) as DOMRect;
  document.body.appendChild(gridCell);
  render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
  const doc = document.implementation.createHTMLDocument('page');
  doc.body.innerHTML = '<p>a passage</p>';
  const range = doc.createRange();
  range.selectNodeContents(doc.body.firstChild!);
  act(() =>
    h.setSelection!({
      key: 'book-1',
      text: 'a passage',
      page: 1,
      range,
      index: 2,
      cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:9)',
    }),
  );

  expect(h.rendered).toEqual(size);
  expect(h.placedSizes[0]).toEqual([size.width, size.height]);
});

// A separator takes a 12px slot of its own on a one-row toolbar, so the tools
// keep their spacing; wrapped rows draw it on the grid line and need no room.
test.each([
  [['copy', 'separator', 'search', 'dictionary'], 'Search', { width: 3 * 44 + 12, height: 44 }],
  [
    [
      'copy',
      'copylink',
      'annotate',
      'search',
      'separator',
      'dictionary',
      'vocabulary',
      'translate',
      'tts',
      'proofread',
      'quotecard',
    ],
    'Dictionary',
    { width: 220, height: 88, columns: 5 },
  ],
])('sizes a toolbar with a separator: %j', (items, groupStart, size) => {
  h.viewSettings.annotationToolbarItems = items;
  const gridCell = document.createElement('div');
  gridCell.id = 'gridcell-book-1';
  gridCell.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: 360, bottom: 780, width: 360, height: 780 }) as DOMRect;
  document.body.appendChild(gridCell);
  render(<Annotator bookKey='book-1' contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
  const doc = document.implementation.createHTMLDocument('page');
  doc.body.innerHTML = '<p>a passage</p>';
  const range = doc.createRange();
  range.selectNodeContents(doc.body.firstChild!);
  act(() =>
    h.setSelection!({
      key: 'book-1',
      text: 'a passage',
      page: 1,
      range,
      index: 2,
      cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:9)',
    }),
  );

  expect(h.rendered).toEqual({ columns: undefined, ...size });
  expect(h.groupStarts).toEqual([groupStart]);
});

describe('the More button', () => {
  const open = (ocr = false) => {
    const gridCell = document.createElement('div');
    gridCell.id = 'gridcell-book-1';
    gridCell.getBoundingClientRect = () =>
      ({ left: 30, top: 0, right: 423, bottom: 852, width: 393, height: 852 }) as DOMRect;
    document.body.appendChild(gridCell);
    const view = render(
      <Annotator
        bookKey='book-1'
        contentInsets={{ top: 0, right: 0, bottom: 0, left: 0 }}
        gridInsets={{ top: 59, right: 0, bottom: 34, left: 0 }}
      />,
    );
    const doc = document.implementation.createHTMLDocument('page');
    doc.body.innerHTML = '<p>a passage</p>';
    if (ocr) doc.body.firstElementChild!.setAttribute('data-readest-ocr-layer', '');
    const range = doc.createRange();
    range.selectNodeContents(doc.body.firstChild!);
    const select = (cfi: string) =>
      act(() =>
        h.setSelection!({
          key: 'book-1',
          text: 'a passage',
          page: 1,
          range,
          index: 2,
          cfi,
          handlesSuppressed: true,
        }),
      );
    select('epubcfi(/6/4!/4/2,/1:0,/1:9)');
    return { view, select };
  };
  const names = () => h.buttons.map((button) => button.tooltipText);
  const tapMore = () => act(() => h.buttons.find((b) => b.tooltipText === 'More')!.onClick());

  test('is not there while the drawer is empty', () => {
    open();
    expect(names()).toEqual(['Copy']);
    expect(h.rendered).toMatchObject({ width: 44 });
  });

  test('comes last and opens the drawer inside the safe area', () => {
    h.viewSettings.annotationToolbarMoreItems = ['xray', 'search'];
    open();
    expect(names()).toEqual(['Copy', 'More']);
    expect(h.rendered).toMatchObject({ width: 2 * 44 });
    expect(h.more).toBeNull();

    tapMore();
    expect(h.more!.buttons.map((button) => button.tooltipText)).toEqual(['X-Ray', 'Search']);
    // In the cell's coordinates, clear of the Dynamic Island and home indicator.
    expect(h.more!.bounds).toEqual({ left: 0, top: 59, right: 393, bottom: 818 });

    tapMore();
    expect(h.more).toBeNull();
  });

  test('keeps unsupported actions out of both rows for recognized text', () => {
    h.viewSettings.annotationToolbarItems = ['copy', 'highlight'];
    h.viewSettings.annotationToolbarMoreItems = ['dictionary', 'search'];
    open(true);
    expect(names()).toEqual(['Copy', 'More']);
    tapMore();
    expect(h.more!.buttons.map((button) => button.tooltipText)).toEqual(['Dictionary']);
  });

  test('is all of a toolbar with no other tool', () => {
    h.viewSettings.annotationToolbarItems = [];
    h.viewSettings.annotationToolbarMoreItems = ['search'];
    open();
    expect(names()).toEqual(['More']);
  });

  test('leaves the eight default tools on one row', () => {
    h.viewSettings.annotationToolbarItems = [...DEFAULT_ANNOTATION_TOOLBAR_ITEMS];
    h.viewSettings.annotationToolbarMoreItems = ['quotecard'];
    open();
    expect(h.rendered).toEqual({ width: 306, height: 44, columns: undefined });
  });

  test('takes a separator the toolbar ends in', () => {
    h.viewSettings.annotationToolbarItems = ['copy', 'separator'];
    h.viewSettings.annotationToolbarMoreItems = ['search'];
    open();
    expect(h.groupStarts).toEqual(['More']);
    expect(h.rendered).toMatchObject({ width: 2 * 44 + 12 });
  });

  test('closes with a new selection', () => {
    h.viewSettings.annotationToolbarMoreItems = ['search'];
    const { select } = open();
    tapMore();
    expect(h.more).not.toBeNull();
    select('epubcfi(/6/4!/4/2,/1:0,/1:8)');
    expect(h.more).toBeNull();
  });

  // The panel can cover the selection's ends, and the handles are drawn over it.
  test('hides the selection handles while the drawer is open', () => {
    h.viewSettings.annotationToolbarMoreItems = ['search'];
    const { view } = open();
    expect(view.queryByTestId('selection-handles')).not.toBeNull();
    tapMore();
    expect(view.queryByTestId('selection-handles')).toBeNull();
    act(() => h.more!.onClose());
    expect(view.queryByTestId('selection-handles')).not.toBeNull();
  });
});
