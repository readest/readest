// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';

// iOS streams selectionchange while a finger drags the system selection
// handles, and the Annotator hides the annotation popup on every touchmove
// ("popup should not follow the selection while dragging"). Processing each
// selectionchange re-showed the popup between the hides, so the toolbar
// flashed for the whole drag. Touch selectionchange in paginated mode must
// defer to the end of the gesture and be processed once.

const h = vi.hoisted(() => ({
  view: {
    next: vi.fn(),
    prev: vi.fn(),
    deselect: vi.fn(),
    getCFI: vi.fn(() => 'cfi'),
    renderer: { containerPosition: 100, scrollLocked: false },
  },
  appService: { isAndroidApp: false, isMobile: true },
  osPlatform: 'ios',
  viewSettings: { scrolled: false } as { scrolled: boolean },
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: h.appService }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => h.view,
    getViewSettings: () => h.viewSettings,
    getProgress: () => null,
  }),
}));
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({ getBookData: () => ({}) })),
}));
vi.mock('@/utils/event', () => ({
  eventDispatcher: { onSync: vi.fn(), offSync: vi.fn(), on: vi.fn(), off: vi.fn() },
}));
vi.mock('@/app/reader/hooks/useInstantAnnotation', () => ({
  useInstantAnnotation: () => ({
    isInstantAnnotationEnabled: () => false,
    handleInstantAnnotationPointerDown: vi.fn(),
    handleInstantAnnotationPointerMove: vi.fn(),
    handleInstantAnnotationPointerCancel: vi.fn(),
    handleInstantAnnotationPointerUp: vi.fn(),
    reapplyInstantAnnotation: vi.fn(),
    cancelInstantAnnotation: vi.fn(),
  }),
}));
vi.mock('@/utils/misc', async (importActual) => {
  const actual = await importActual<typeof import('@/utils/misc')>();
  return { ...actual, getOSPlatform: () => h.osPlatform };
});

import { useTextSelector } from '@/app/reader/hooks/useTextSelector';

const ZERO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };

const setup = (getAnnotationText: (range: Range) => Promise<string> = async () => 'text') => {
  const setSelection = vi.fn();
  const noop = vi.fn();
  const dismiss = vi.fn();
  const hook = renderHook(() =>
    useTextSelector(
      'book-1',
      ZERO_INSETS,
      setSelection as never,
      noop,
      noop,
      getAnnotationText,
      dismiss,
    ),
  );
  return { ...hook, setSelection, dismiss };
};

let currentSel: Selection | null = null;
const doc = {
  documentElement: document.createElement('html'),
  getSelection: () => currentSel,
  createRange: () => ({
    setStart: () => {},
    collapse: () => {},
    getBoundingClientRect: () => ({ left: 0, right: 0, top: 0, bottom: 0 }),
  }),
  defaultView: { frameElement: { getBoundingClientRect: () => ({ left: 0, top: 0 }) } },
} as unknown as Document;

const setDocSelection = (valid: boolean) => {
  const node = document.createTextNode('selected text');
  currentSel = {
    focusNode: node,
    focusOffset: 0,
    isCollapsed: !valid,
    rangeCount: valid ? 1 : 0,
    toString: () => (valid ? 'selected text' : ''),
    getRangeAt: () => document.createRange(),
  } as unknown as Selection;
};

const touchDown = (result: ReturnType<typeof setup>['result']) => {
  result.current.handleTouchStart();
  result.current.handlePointerDown(doc, 0, {
    pointerType: 'touch',
    button: 0,
    clientX: 100,
    clientY: 100,
    target: document.createElement('span'),
    preventDefault: vi.fn(),
  } as unknown as PointerEvent);
};

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.clearAllMocks();
  h.appService = { isAndroidApp: false, isMobile: true };
  h.osPlatform = 'ios';
  h.viewSettings = { scrolled: false };
  currentSel = null;
});

afterEach(() => {
  cleanup();
});

describe('touch selectionchange defers to the gesture end (toolbar flash)', () => {
  test('selectionchange during an active touch drag does not update the selection', async () => {
    const { result, setSelection } = setup();

    touchDown(result);
    setDocSelection(true);
    result.current.handleSelectionchange(doc, 0);
    await flush();

    expect(setSelection).not.toHaveBeenCalled();
  });

  test('the deferred selection is processed once when the touch ends', async () => {
    const { result, setSelection } = setup();

    touchDown(result);
    setDocSelection(true);
    result.current.handleSelectionchange(doc, 0);
    result.current.handleSelectionchange(doc, 0);
    await flush();
    expect(setSelection).not.toHaveBeenCalled();

    result.current.handleTouchEnd();
    await flush();

    expect(setSelection).toHaveBeenCalledTimes(1);
    expect(setSelection.mock.lastCall?.[0]).toMatchObject({ text: 'text', index: 0 });
  });

  test('a touch end without a pending selectionchange stays quiet', async () => {
    const { result, setSelection } = setup();

    touchDown(result);
    result.current.handleTouchEnd();
    await flush();

    expect(setSelection).not.toHaveBeenCalled();
  });

  test('scroll mode on the web keeps the immediate path (its gesture may end in pointercancel)', async () => {
    h.viewSettings = { scrolled: true };
    const { result, setSelection } = setup();

    touchDown(result);
    setDocSelection(true);
    result.current.handleSelectionchange(doc, 0);
    await flush();

    expect(setSelection).toHaveBeenCalled();
  });
});

// The toolbar opened while the finger was still selecting and covered the
// text below it; it opens once the finger lifts, as after a mouse drag (#8220).
describe.each([
  ['Android', false, { isAndroidApp: true, isMobile: true }, 'android'],
  ['Android', true, { isAndroidApp: true, isMobile: true }, 'android'],
  ['iOS', true, { isAndroidApp: false, isIOSApp: true, isMobile: true }, 'ios'],
])('%s app selection (scrolled: %s)', (_name, scrolled, appService, osPlatform) => {
  beforeEach(() => {
    h.appService = appService;
    h.osPlatform = osPlatform as string;
    h.viewSettings = { scrolled: scrolled as boolean };
  });

  test('waits for the finger to lift before it opens the toolbar', async () => {
    const { result, setSelection } = setup();

    result.current.handleTouchStart();
    setDocSelection(true);
    result.current.handleSelectionchange(doc, 0);
    result.current.handleSelectionchange(doc, 0);
    await flush();
    expect(setSelection).not.toHaveBeenCalled();

    result.current.handleTouchEnd();
    await flush();
    expect(setSelection).toHaveBeenCalledTimes(1);
    expect(setSelection.mock.lastCall?.[0]).toMatchObject({ text: 'text', index: 0 });
  });

  // The text of the last release can still be read when the next drag starts;
  // published then, it opened the toolbar over the moving selection.
  test('a new drag drops the text still being read from the last release', async () => {
    const reads: Array<(text: string) => void> = [];
    const { result, setSelection } = setup(
      () => new Promise<string>((resolve) => reads.push(resolve)),
    );

    result.current.handleTouchStart();
    setDocSelection(true);
    result.current.handleSelectionchange(doc, 0);
    result.current.handleTouchEnd();
    result.current.handleTouchStart();
    result.current.handleSelectionchange(doc, 0);
    reads[0]?.('first');
    await flush();
    expect(setSelection).not.toHaveBeenCalled();

    result.current.handleTouchEnd();
    reads[1]?.('second');
    await flush();
    expect(setSelection).toHaveBeenCalledTimes(1);
    expect(setSelection.mock.lastCall?.[0]).toMatchObject({ text: 'second' });
  });
});

// The native release names no page; the selection is published from the page
// it was made on, which in scroll mode need not be the primary section.
test('the release publishes the page the selection was made on', async () => {
  h.appService = { isAndroidApp: true, isMobile: true };
  h.osPlatform = 'android';
  h.viewSettings = { scrolled: true };
  const { result, setSelection } = setup();
  const other = {
    ...doc,
    documentElement: document.createElement('html'),
    getSelection: () => null,
  } as unknown as Document;

  result.current.handleTouchStart();
  setDocSelection(true);
  result.current.handleSelectionchange(doc, 2);
  // The page the old selection was on reports it cleared.
  result.current.handleSelectionchange(other, 1);
  result.current.handleTouchEnd();
  await flush();

  expect(setSelection).toHaveBeenCalledTimes(1);
  expect(setSelection.mock.lastCall?.[0]).toMatchObject({ index: 2 });
});

test('native touch lifecycle defers the popup without DOM pointer events (#6226)', async () => {
  const { result, setSelection } = setup();
  result.current.handleTouchStart();
  setDocSelection(true);
  result.current.handleSelectionchange(doc, 0);
  await flush();
  expect(setSelection).not.toHaveBeenCalled();

  result.current.handleTouchEnd();
  await flush();
  expect(setSelection).toHaveBeenCalledTimes(1);
});

// A drag of the WebView's own selection handles sends Android no touch; the
// native bridge reports the start and the release instead.
describe('Android selection-handle drag', () => {
  beforeEach(() => {
    h.appService = { isAndroidApp: true, isMobile: true };
    h.osPlatform = 'android';
  });

  test('the selection it moves waits for the release', async () => {
    const { result, setSelection } = setup();

    result.current.handleSelectionHandleDrag(true);
    setDocSelection(true);
    expect(result.current.handleSelectionchange(doc, 0)).toBe(true);
    await flush();
    expect(setSelection).not.toHaveBeenCalled();

    result.current.handleSelectionHandleDrag(false);
    await flush();
    expect(setSelection).toHaveBeenCalledTimes(1);
  });

  test('a selection change with no drag or touch is published at once', async () => {
    const { result, setSelection } = setup();

    setDocSelection(true);
    expect(result.current.handleSelectionchange(doc, 0)).toBe(false);
    await flush();
    expect(setSelection).toHaveBeenCalledTimes(1);
  });

  // Chromium hides its menu for a scroll too; the page's own touch reports
  // that gesture's release.
  test('a cue during a touch on the page is left to the touch', async () => {
    const { result, setSelection } = setup();

    result.current.handleTouchStart();
    result.current.handleSelectionHandleDrag(true);
    setDocSelection(true);
    result.current.handleSelectionchange(doc, 0);
    result.current.handleSelectionHandleDrag(false);
    await flush();
    expect(setSelection).not.toHaveBeenCalled();

    result.current.handleTouchEnd();
    await flush();
    expect(setSelection).toHaveBeenCalledTimes(1);
  });
});
