// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';

const DWELL_MS = 1000;
// The mocked page is 1000x1000 with no margins, where the outer 8px of the
// corner count: (995,995) is in the bottom-right one and (5,5) in the top-left.
const VW = 1000;

const h = vi.hoisted(() => ({
  view: {
    next: vi.fn(),
    prev: vi.fn(),
    goLeft: vi.fn(),
    goRight: vi.fn(),
    deselect: vi.fn(),
    getCFI: vi.fn(() => 'cfi'),
    renderer: { containerPosition: 100 },
  },
  appService: { isAndroidApp: false, isIOSApp: false, isMobile: false },
  osPlatform: 'macos',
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
vi.mock('@/utils/sel', async (importActual) => ({
  ...(await importActual<typeof import('@/utils/sel')>()),
  trimSelectionToPage: vi.fn(() => false),
}));
vi.mock('@/utils/misc', async (importActual) => {
  const actual = await importActual<typeof import('@/utils/misc')>();
  return { ...actual, getOSPlatform: () => h.osPlatform };
});

import { useTextSelector } from '@/app/reader/hooks/useTextSelector';
import { trimSelectionToPage } from '@/utils/sel';

type Handlers = ReturnType<typeof setup>['result'];
const ZERO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };

const published = vi.fn();
const setup = (contentInsets = ZERO_INSETS) => {
  const noop = vi.fn();
  return renderHook(() =>
    useTextSelector(
      'book-1',
      contentInsets,
      published,
      noop,
      noop,
      vi.fn(async () => ''),
      noop,
    ),
  );
};

// The reading frame (the <foliate-view> in #gridcell-book-1) corners are measured
// against; jsdom doesn't lay out, so its rect is supplied.
let areaRect = { left: 0, top: 0, right: VW, bottom: VW, width: VW, height: VW };
// The book iframe's on-screen offset (negative = scrolled into later columns).
let frameOffset = { left: 0, top: 0 };
// The selection caret rect (in iframe space), for the caret signal.
let caretRect = { left: 0, right: 0, top: 0, bottom: 0 };

let currentSel: Selection | null = null;
const doc = {
  documentElement: document.createElement('html'),
  getSelection: () => currentSel,
  createRange: () => ({
    setStart: () => {},
    collapse: () => {},
    getBoundingClientRect: () => caretRect,
  }),
  defaultView: { frameElement: { getBoundingClientRect: () => frameOffset } },
} as unknown as Document;

const setSelection = (valid: boolean) => {
  const node = document.createTextNode('selected text');
  currentSel = {
    anchorNode: node,
    anchorOffset: 0,
    focusNode: node,
    focusOffset: 0,
    isCollapsed: !valid,
    rangeCount: valid ? 1 : 0,
    toString: () => (valid ? 'selected text' : ''),
    getRangeAt: () => document.createRange(),
  } as unknown as Selection;
};

// Drag the pointer to window point (x, y) while a selection is active. A real
// drag travels before it arrives and streams selectionchange as it goes: the
// turn arms only once the pointer has left its origin AND a selectionchange has
// landed while it was moving.
const pointerMove = (result: Handlers, x: number, y: number, valid = true) => {
  setSelection(valid);
  caretRect = { left: 500, right: 500, top: 495, bottom: 505 };
  result.current.handlePointerMove(doc, 0, { clientX: x - 40, clientY: y - 40 } as PointerEvent);
  result.current.handlePointerMove(doc, 0, { clientX: x, clientY: y } as PointerEvent);
  result.current.handleSelectionchange(doc, 0);
  result.current.handlePointerMove(doc, 0, { clientX: x, clientY: y } as PointerEvent);
};

// Move the selection caret to window point (x, y) — the other engagement signal.
const caretMove = (result: Handlers, x: number, y: number, valid = true) => {
  setSelection(valid);
  caretRect = { left: x, right: x, top: y - 5, bottom: y + 5 };
  result.current.handleSelectionchange(doc, 0);
};

const advance = () => vi.advanceTimersByTimeAsync(DWELL_MS + 50);

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  currentSel = null;
  frameOffset = { left: 0, top: 0 };
  areaRect = { left: 0, top: 0, right: VW, bottom: VW, width: VW, height: VW };
  // The reading frame getReadingAreaRect() queries.
  const cell = document.createElement('div');
  cell.id = 'gridcell-book-1';
  const fv = document.createElement('foliate-view');
  fv.getBoundingClientRect = () => areaRect as DOMRect;
  cell.appendChild(fv);
  document.body.appendChild(cell);
  h.appService = { isAndroidApp: false, isIOSApp: false, isMobile: false };
  h.osPlatform = 'macos';
  h.viewSettings = { scrolled: false };
  h.view.renderer.containerPosition = 100;
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.getElementById('gridcell-book-1')?.remove();
  cleanup();
});

describe('useTextSelector auto page-turn on corner dwell (#1354)', () => {
  test('turns to the next page when a signal dwells in the bottom-right corner', async () => {
    const { result } = setup();
    pointerMove(result, 995, 995);
    await advance();

    expect(h.view.next).toHaveBeenCalledTimes(1);
    expect(h.view.prev).not.toHaveBeenCalled();
  });

  test('turns to the previous page (not goLeft) in the top-left corner', async () => {
    const { result } = setup();
    pointerMove(result, 5, 5);
    await advance();

    expect(h.view.prev).toHaveBeenCalledTimes(1);
    expect(h.view.goLeft).not.toHaveBeenCalled();
    expect(h.view.next).not.toHaveBeenCalled();
  });

  test('does not turn when the pointer stays in the center', async () => {
    const { result } = setup();
    pointerMove(result, 500, 500);
    await advance();

    expect(h.view.next).not.toHaveBeenCalled();
    expect(h.view.prev).not.toHaveBeenCalled();
  });

  test('does not turn until the dwell has elapsed', async () => {
    const { result } = setup();
    pointerMove(result, 995, 995);
    await vi.advanceTimersByTimeAsync(DWELL_MS - 100);

    expect(h.view.next).not.toHaveBeenCalled();
  });

  test('cancels the turn if the pointer leaves the corner before the dwell', async () => {
    const { result } = setup();
    pointerMove(result, 995, 995); // arms
    pointerMove(result, 500, 500); // leaves the corner -> disengage
    await advance();

    expect(h.view.next).not.toHaveBeenCalled();
  });

  test('turns one page per engagement and does not repeat while held', async () => {
    const { result } = setup();
    pointerMove(result, 995, 995);
    await advance();
    expect(h.view.next).toHaveBeenCalledTimes(1);

    // Still held in the same corner: no travel, so no disengage and no re-arm.
    result.current.handlePointerMove(doc, 0, { clientX: 995, clientY: 995 } as PointerEvent);
    result.current.handleSelectionchange(doc, 0);
    await advance();
    expect(h.view.next).toHaveBeenCalledTimes(1);
  });

  test('re-arms after the pointer leaves the corner and returns', async () => {
    const { result } = setup();
    pointerMove(result, 995, 995);
    await advance();
    expect(h.view.next).toHaveBeenCalledTimes(1);

    pointerMove(result, 500, 500); // leave
    pointerMove(result, 995, 995); // return
    await advance();
    expect(h.view.next).toHaveBeenCalledTimes(2);
  });

  test('a pointer past the side of the page is not in its corner', async () => {
    const { result } = setup();
    pointerMove(result, window.innerWidth + 200, 920);
    await advance();

    expect(h.view.next).not.toHaveBeenCalled();
  });

  test('a drag that slips past the end of a line keeps the page', async () => {
    const { result } = setup({ top: 20, right: 20, bottom: 20, left: 20 });
    pointerMove(result, 995, 500);
    await advance();

    expect(h.view.next).not.toHaveBeenCalled();
    expect(result.current.turnHint).toBe(null);
  });

  test('a mouse only turns the page while a button is held', async () => {
    const { result } = setup();
    pointerMove(result, 500, 500);
    result.current.handlePointerMove(doc, 0, {
      clientX: 995,
      clientY: 995,
      pointerType: 'mouse',
      buttons: 0,
    } as PointerEvent);
    await advance();
    expect(h.view.next).not.toHaveBeenCalled();

    result.current.handlePointerMove(doc, 0, {
      clientX: 995,
      clientY: 995,
      pointerType: 'mouse',
      buttons: 1,
    } as PointerEvent);
    await advance();
    expect(h.view.next).toHaveBeenCalledTimes(1);
  });

  test('pointercancel mid-drag keeps the pending turn (Android scroll takeover)', async () => {
    // Only the Android app has a native-touch bridge that reports the rest of
    // the gesture, so only there is pointercancel not the end of it.
    h.appService = { isAndroidApp: true, isIOSApp: false, isMobile: true };
    h.osPlatform = 'android';
    const { result } = setup();
    result.current.handleTouchStart();
    setSelection(true);
    caretRect = { left: 995, right: 995, top: 990, bottom: 1000 };
    result.current.handleNativeTouchMove(930, 930, doc);
    result.current.handleNativeTouchMove(995, 995, doc);
    result.current.handleSelectionchange(doc, 0);
    result.current.handleNativeTouchMove(995, 995, doc);
    // The browser takes the gesture over for scrolling while the finger keeps
    // dragging into the corner.
    result.current.handlePointerCancel(doc, 0, {} as PointerEvent);
    await advance();

    expect(h.view.next).toHaveBeenCalledTimes(1);
  });

  test('pointercancel off Android ends the gesture: no turn, no mark left behind', async () => {
    const { result } = setup();
    pointerMove(result, 995, 995);
    // On web the browser fires pointercancel + touchcancel and never pointerup
    // or touchend, so this is the only chance to drop the pending turn.
    result.current.handlePointerCancel(doc, 0, {} as PointerEvent);
    await advance();

    expect(h.view.next).not.toHaveBeenCalled();
    expect(result.current.turnHint).toBe(null);
  });

  test('a release clears the drag latch, so a later move cannot re-arm on its own', async () => {
    const { result } = setup();
    pointerMove(result, 500, 500);
    await result.current.handlePointerUp(doc, 0);
    // A press that began outside the iframe (on the annotation toolbar) delivers
    // moves here with no pointerdown; without a fresh selection drag of its own
    // it must not inherit the finished gesture's latch and turn the page.
    result.current.handlePointerMove(doc, 0, {
      clientX: 930,
      clientY: 930,
      pointerType: 'mouse',
      buttons: 1,
    } as PointerEvent);
    result.current.handlePointerMove(doc, 0, {
      clientX: 995,
      clientY: 995,
      pointerType: 'mouse',
      buttons: 1,
    } as PointerEvent);
    await advance();

    expect(h.view.next).not.toHaveBeenCalled();
  });

  test('releasing the pointer drops a pending turn', async () => {
    const { result } = setup();
    pointerMove(result, 995, 995);
    await vi.advanceTimersByTimeAsync(DWELL_MS - 100);
    await result.current.handlePointerUp(doc, 0);
    await advance();

    expect(h.view.next).not.toHaveBeenCalled();
  });

  test('does not auto-turn in scrolled mode', async () => {
    h.viewSettings = { scrolled: true };
    const { result } = setup();
    pointerMove(result, 995, 995);
    await advance();

    expect(h.view.next).not.toHaveBeenCalled();
  });

  test('a long press that jitters before the selection lands does not arm the turn', async () => {
    const { result } = setup();
    result.current.handleTouchStart();
    result.current.handlePointerDown(doc, 0, {
      pointerType: 'touch',
      button: 0,
      clientX: 995,
      clientY: 995,
    } as PointerEvent);
    // Finger drift during the hold, before the long press produces a selection.
    // A pointermove is not a drag; travelling past the slop is.
    result.current.handlePointerMove(doc, 0, {
      clientX: 994,
      clientY: 994,
      pointerType: 'touch',
    } as PointerEvent);
    setSelection(true);
    caretRect = { left: 995, right: 995, top: 990, bottom: 1000 };
    result.current.handleSelectionchange(doc, 0);
    // The finger now just rests where the long press left it.
    result.current.handlePointerMove(doc, 0, {
      clientX: 995,
      clientY: 995,
      pointerType: 'touch',
    } as PointerEvent);
    await advance();

    expect(h.view.next).not.toHaveBeenCalled();
  });

  test('a finger resting at the edge without dragging the selection does not turn', async () => {
    const { result } = setup();
    setSelection(true);
    // The long-press that made the selection, then a finger that just sits
    // there: moves, but no selectionchange while dragging.
    result.current.handleSelectionchange(doc, 0);
    result.current.handlePointerMove(doc, 0, { clientX: 995, clientY: 995 } as PointerEvent);
    result.current.handlePointerMove(doc, 0, { clientX: 995, clientY: 995 } as PointerEvent);
    await advance();

    expect(h.view.next).not.toHaveBeenCalled();
  });

  test('does not turn without a valid (non-collapsed) selection', async () => {
    const { result } = setup();
    pointerMove(result, 995, 995, false);
    await advance();

    expect(h.view.next).not.toHaveBeenCalled();
  });

  test('a selection that reaches the corner does not turn while the pointer is elsewhere', async () => {
    const { result } = setup();
    pointerMove(result, 500, 500); // a drag is under way
    caretMove(result, 995, 995); // and its end is at the last character
    await advance();

    expect(h.view.next).not.toHaveBeenCalled();
  });

  test('turns when the selection follows a pointer that already rests in the corner', async () => {
    const { result } = setup();
    setSelection(true);
    result.current.handlePointerMove(doc, 0, { clientX: 900, clientY: 900 } as PointerEvent);
    result.current.handlePointerMove(doc, 0, { clientX: 995, clientY: 995 } as PointerEvent);
    result.current.handleSelectionchange(doc, 0);
    await advance();

    expect(h.view.next).toHaveBeenCalledTimes(1);
  });

  // The app reports the finger on Readest's own handles as well, up to 100 ms
  // after the page saw it (#9768).
  test("a finger that holds one of Readest's own handles in the corner turns", async () => {
    const { result } = setup();
    setSelection(true);
    const dpr = window.devicePixelRatio || 1;
    result.current.handleTouchStart();
    result.current.handleNativeTouchMove(500 * dpr, 500 * dpr, doc);
    result.current.noteAutoTurnPoint({ x: 995, y: 995 });
    result.current.handleNativeTouchMove(995 * dpr, 995 * dpr, doc);
    await advance();

    expect(h.view.next).toHaveBeenCalledTimes(1);
  });

  test('so does one that goes straight there after a drag of the selection', async () => {
    const { result } = setup();
    setSelection(true);
    const dpr = window.devicePixelRatio || 1;
    result.current.handleTouchStart();
    result.current.handleNativeTouchMove(500 * dpr, 500 * dpr, doc);
    result.current.handleNativeTouchMove(600 * dpr, 500 * dpr, doc);
    result.current.handleSelectionchange(doc, 0);
    result.current.handleNativeTouchMove(650 * dpr, 500 * dpr, doc);
    result.current.handleTouchEnd();

    result.current.handleTouchStart();
    result.current.noteAutoTurnPoint({ x: 995, y: 995 });
    result.current.handleNativeTouchMove(995 * dpr, 995 * dpr, doc);
    await advance();

    expect(h.view.next).toHaveBeenCalledTimes(1);
  });

  test('a caret parked in the corner by a long-press does not turn', async () => {
    const { result } = setup();
    caretMove(result, 995, 995);
    await advance();

    expect(h.view.next).not.toHaveBeenCalled();
  });

  test('maps the pointer through the iframe offset (multi-column page)', async () => {
    // The iframe is scrolled into a later column: a pointer at clientX=1695 maps
    // to window x=995 (1695-700), landing in the bottom-right corner.
    frameOffset = { left: -700, top: 0 };
    const { result } = setup();
    pointerMove(result, 1695, 995);
    await advance();

    expect(h.view.next).toHaveBeenCalledTimes(1);
  });
});

describe('a drag that ends past the page on screen', () => {
  // jsdom has no layout: the page ends after 13 characters. The rule itself is
  // tested in sel-end-on-page.browser.test.ts.
  const TEXT = '缘溪行，忘路之远近。忽逢桃花林，夹岸数百步。';
  const dragPastPage = () => {
    const p = document.createElement('p');
    p.textContent = TEXT;
    document.getElementById('gridcell-book-1')!.append(p);
    const node = p.firstChild!;
    currentSel = document.getSelection()!;
    currentSel.setBaseAndExtent(node, 4, node, 20);
    vi.mocked(trimSelectionToPage).mockImplementation((sel) => {
      sel.setBaseAndExtent(node, 4, node, 13);
      return true;
    });
  };
  const SHOWN = TEXT.slice(4, 13);
  afterEach(() => void vi.mocked(trimSelectionToPage).mockImplementation(() => false));

  test('selects up to the end of the page when the mouse is released', async () => {
    const { result } = setup();
    pointerMove(result, 500, 500);
    dragPastPage();
    await result.current.handlePointerUp(doc, 0);
    expect(currentSel!.toString()).toBe(SHOWN);
  });

  test('and when the finger is lifted', async () => {
    h.appService = { isAndroidApp: false, isIOSApp: true, isMobile: true };
    h.osPlatform = 'ios';
    const { result } = setup();
    result.current.handleTouchStart();
    pointerMove(result, 500, 500);
    dragPastPage();
    result.current.handleSelectionchange(doc, 0);
    result.current.handleTouchEnd();
    expect(currentSel!.toString()).toBe(SHOWN);
  });

  test('and again when iOS puts the old end back after the lift', async () => {
    h.appService = { isAndroidApp: false, isIOSApp: true, isMobile: true };
    h.osPlatform = 'ios';
    const { result } = setup();
    result.current.handleTouchStart();
    pointerMove(result, 500, 500);
    dragPastPage();
    const node = currentSel!.focusNode!;
    result.current.handleSelectionchange(doc, 0);
    await result.current.handlePointerUp(doc, 0);
    result.current.handleTouchEnd();
    result.current.handleSelectionchange(doc, 0); // the cut itself

    currentSel!.setBaseAndExtent(node, 4, node, 20);
    result.current.handleSelectionchange(doc, 0);
    await advance();
    expect(currentSel!.toString()).toBe(SHOWN);
    expect(`${published.mock.lastCall?.[0].range}`).toBe(SHOWN);

    // Only that once: the same text can be selected again, as with the keyboard.
    currentSel!.setBaseAndExtent(node, 4, node, 20);
    result.current.handleSelectionchange(doc, 0);
    await advance();
    expect(currentSel!.toString()).toBe(TEXT.slice(4, 20));
  });

  test("and when Android's own selection handle is let go", async () => {
    h.appService = { isAndroidApp: true, isIOSApp: false, isMobile: true };
    h.osPlatform = 'android';
    const { result } = setup();
    dragPastPage();
    result.current.handleSelectionHandleDrag(true);
    result.current.handleSelectionchange(doc, 0);
    result.current.handleSelectionHandleDrag(false);
    expect(currentSel!.toString()).toBe(SHOWN);
    // Android draws no handles on a selection set from script: Readest's own do.
    await advance();
    expect(published.mock.lastCall?.[0].handlesSuppressed).toBe(true);
  });

  test('a selection made without dragging keeps its end', async () => {
    // A triple click selects the paragraph, also where it runs on.
    const { result } = setup();
    dragPastPage();
    await result.current.handlePointerUp(doc, 0);
    expect(currentSel!.toString()).toBe(TEXT.slice(4, 20));
  });
});

describe('iPadOS native handle drag (#6226)', () => {
  const startDrag = (insets = ZERO_INSETS) => {
    h.appService = { isAndroidApp: false, isIOSApp: true, isMobile: true };
    h.osPlatform = 'ios';
    const hook = setup(insets);
    // WebKit delivers the start, then withholds DOM moves AND the end.
    hook.result.current.handleTouchStart();
    setSelection(true);
    caretRect = { left: 500, right: 500, top: 495, bottom: 505 };
    return hook;
  };

  const dragToCorner = (result: Handlers, x = 995, y = 995) => {
    // Native coordinates are device pixels; iPad's CSS viewport is scaled.
    const dpr = window.devicePixelRatio;
    result.current.handleNativeTouchMove(500 * dpr, 500 * dpr, doc);
    result.current.handleNativeTouchMove(x * dpr, y * dpr, doc);
    result.current.handleSelectionchange(doc, 0);
    result.current.handleNativeTouchMove(x * dpr, y * dpr, doc);
  };

  test('keeps the corner dwell through WebKit pointer cancellation', async () => {
    vi.spyOn(window, 'devicePixelRatio', 'get').mockReturnValue(2);
    const { result } = startDrag();
    dragToCorner(result);
    result.current.handlePointerCancel(doc, 0, {} as PointerEvent);
    await advance();
    expect(h.view.next).toHaveBeenCalledTimes(1);
  });

  // A handle hangs off its line, so the finger holding one is below the text it
  // selects: near the page corner while the selection ends at the last character.
  const handleHeldAt = async (belowLine: number, x: number, y: number) => {
    areaRect = { left: 0, top: 0, right: 390, bottom: 844, width: 390, height: 844 };
    const { result } = startDrag({ top: 64, right: 18, bottom: 44, left: 18 });
    caretRect = { left: 200, right: 200, top: 390, bottom: 410 };
    const dpr = window.devicePixelRatio;
    result.current.handleNativeTouchMove(203 * dpr, (400 + belowLine) * dpr, doc);
    result.current.handleNativeTouchMove(x * dpr, y * dpr, doc);
    result.current.handleSelectionchange(doc, 0);
    result.current.handleNativeTouchMove(x * dpr, y * dpr, doc);
    await advance();
    return h.view.next.mock.calls.length;
  };

  test('a handle held on the last character keeps the page', async () => {
    expect(await handleHeldAt(25, 374, 808)).toBe(0);
  });

  test('a handle dragged on into the corner turns it', async () => {
    expect(await handleHeldAt(25, 382, 838)).toBe(1);
  });

  test('a finger that starts away from the old selection is not on its handle', async () => {
    expect(await handleHeldAt(300, 382, 830)).toBe(1);
  });

  test('a mouse holds no handle, so where it is counts', async () => {
    areaRect = { left: 0, top: 0, right: 390, bottom: 844, width: 390, height: 844 };
    const { result } = setup({ top: 64, right: 18, bottom: 44, left: 18 });
    const mouse = (clientX: number, clientY: number) =>
      ({ pointerType: 'mouse', button: 0, buttons: 1, clientX, clientY }) as PointerEvent;
    setSelection(true);
    caretRect = { left: 200, right: 200, top: 390, bottom: 410 };
    result.current.handlePointerDown(doc, 0, mouse(203, 418));
    result.current.handlePointerMove(doc, 0, mouse(203, 418));
    result.current.handlePointerMove(doc, 0, mouse(376, 808));
    result.current.handleSelectionchange(doc, 0);
    result.current.handlePointerMove(doc, 0, mouse(376, 808));
    await advance();
    expect(h.view.next).toHaveBeenCalledTimes(1);
  });

  test('native release cancels the dwell even without a DOM touchend', async () => {
    const { result } = startDrag();
    dragToCorner(result);
    result.current.handleTouchEnd();
    await advance();
    expect(h.view.next).not.toHaveBeenCalled();
    expect(result.current.turnHint).toBeNull();
  });

  test('native cancellation cancels the dwell', async () => {
    const { result } = startDrag();
    dragToCorner(result);
    result.current.handleTouchCancel();
    await advance();
    expect(h.view.next).not.toHaveBeenCalled();
    expect(result.current.turnHint).toBeNull();
  });

  test('native movement only dismisses the toolbar after the book selection changes', () => {
    const { result } = startDrag();
    // Scrolling the annotation toolbar also produces native movement, but
    // leaves the book selection unchanged and must keep the toolbar open.
    result.current.handleNativeTouchMove(500, 500, doc);
    expect(result.current.handleNativeTouchMove(540, 500, doc)).toBe(false);
    result.current.handleSelectionchange(doc, 0);
    expect(result.current.handleNativeTouchMove(580, 500, doc)).toBe(true);
  });

  test('native long-press jitter does not turn the page', async () => {
    const { result } = startDrag();
    caretRect = { left: 995, right: 995, top: 990, bottom: 1000 };
    result.current.handleNativeTouchMove(994, 994, doc);
    result.current.handleSelectionchange(doc, 0);
    result.current.handleNativeTouchMove(995, 995, doc);
    await advance();
    expect(h.view.next).not.toHaveBeenCalled();
  });
});
