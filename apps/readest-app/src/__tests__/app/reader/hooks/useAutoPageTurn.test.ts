// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

const DWELL_MS = 1000;
// The mocked page is 1000x1000 with no margins, where only the 8px below and
// above the lines count: (995,995) is in the bottom-right corner and (5,5) in the
// top-left one.
const VW = 1000;

const h = vi.hoisted(() => ({
  view: {
    next: vi.fn(),
    prev: vi.fn(),
    renderer: { containerPosition: 100 },
  },
  viewSettings: { rtl: false } as { rtl: boolean; vertical?: boolean },
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => h.view,
    getViewSettings: () => h.viewSettings,
  }),
}));

import {
  keyboardTurnDirection,
  turnForFocusBeyondPage,
  useAutoPageTurn,
} from '@/app/reader/hooks/useAutoPageTurn';

const ZERO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };

const setup = (contentInsets = ZERO_INSETS) =>
  renderHook(() => useAutoPageTurn('book-1', contentInsets));

let areaRect = { left: 0, top: 0, right: VW, bottom: VW, width: VW, height: VW };

const advance = () => vi.advanceTimersByTimeAsync(DWELL_MS + 50);

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  areaRect = { left: 0, top: 0, right: VW, bottom: VW, width: VW, height: VW };
  h.viewSettings = { rtl: false };
  const cell = document.createElement('div');
  cell.id = 'gridcell-book-1';
  const fv = document.createElement('foliate-view');
  fv.getBoundingClientRect = () => areaRect as DOMRect;
  cell.appendChild(fv);
  document.body.appendChild(cell);
  h.view.renderer.containerPosition = 100;
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  document.getElementById('gridcell-book-1')?.remove();
  cleanup();
});

describe('useAutoPageTurn corner-dwell page turn (decoupled from DOM selection)', () => {
  test('turns to the next page after a point dwells in the bottom-right corner', async () => {
    const { result } = setup();
    result.current.noteAutoTurnPoint({ x: 995, y: 995 });
    await advance();

    expect(h.view.next).toHaveBeenCalledTimes(1);
    expect(h.view.prev).not.toHaveBeenCalled();
  });

  test('turns to the previous page when a point dwells in the top-left corner', async () => {
    const { result } = setup();
    result.current.noteAutoTurnPoint({ x: 5, y: 5 });
    await advance();

    expect(h.view.prev).toHaveBeenCalledTimes(1);
    expect(h.view.next).not.toHaveBeenCalled();
  });

  test('does not turn for a point in the center', async () => {
    const { result } = setup();
    result.current.noteAutoTurnPoint({ x: 500, y: 500 });
    await advance();

    expect(h.view.next).not.toHaveBeenCalled();
    expect(h.view.prev).not.toHaveBeenCalled();
  });

  test('does not turn until the dwell has elapsed', async () => {
    const { result } = setup();
    result.current.noteAutoTurnPoint({ x: 995, y: 995 });
    await vi.advanceTimersByTimeAsync(DWELL_MS - 100);

    expect(h.view.next).not.toHaveBeenCalled();
  });

  test('cancels the turn if the point leaves the corner before the dwell', async () => {
    const { result } = setup();
    result.current.noteAutoTurnPoint({ x: 995, y: 995 });
    result.current.noteAutoTurnPoint({ x: 500, y: 500 });
    await advance();

    expect(h.view.next).not.toHaveBeenCalled();
  });

  test('cancel() drops a pending turn', async () => {
    const { result } = setup();
    result.current.noteAutoTurnPoint({ x: 995, y: 995 });
    result.current.cancel();
    await advance();

    expect(h.view.next).not.toHaveBeenCalled();
  });

  test('turns one page per engagement and does not repeat while held', async () => {
    const { result } = setup();
    result.current.noteAutoTurnPoint({ x: 995, y: 995 });
    await advance();
    expect(h.view.next).toHaveBeenCalledTimes(1);

    result.current.noteAutoTurnPoint({ x: 995, y: 995 });
    await advance();
    expect(h.view.next).toHaveBeenCalledTimes(1);
  });

  test('re-arms after the point leaves the corner and returns', async () => {
    const { result } = setup();
    result.current.noteAutoTurnPoint({ x: 995, y: 995 });
    await advance();
    result.current.noteAutoTurnPoint({ x: 500, y: 500 });
    result.current.noteAutoTurnPoint({ x: 995, y: 995 });
    await advance();

    expect(h.view.next).toHaveBeenCalledTimes(2);
  });

  test('null disengages the corner', async () => {
    const { result } = setup();
    result.current.noteAutoTurnPoint({ x: 995, y: 995 });
    result.current.noteAutoTurnPoint(null);
    await advance();

    expect(h.view.next).not.toHaveBeenCalled();
  });

  test('onAfterTurn subscribers fire after a turn; unsubscribe stops them', async () => {
    const { result } = setup();
    const cb = vi.fn();
    const unsub = result.current.onAfterTurn(cb);

    result.current.noteAutoTurnPoint({ x: 995, y: 995 });
    await advance();
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith('br');

    unsub();
    result.current.noteAutoTurnPoint({ x: 500, y: 500 });
    result.current.noteAutoTurnPoint({ x: 995, y: 995 });
    await advance();
    expect(cb).toHaveBeenCalledTimes(1);
  });
});

// A phone page with the default margins, its text at [18,372] x [64,800].
const PHONE = { left: 0, top: 0, right: 390, bottom: 844, width: 390, height: 844 };
const MARGINS = { top: 64, right: 18, bottom: 44, left: 18 };

describe('only a hold in the page corner turns the page (#9750)', () => {
  const holdAt = async (x: number, y: number, insets = MARGINS) => {
    const { result } = setup(insets);
    act(() => result.current.noteAutoTurnPoint({ x, y }));
    const marked = result.current.turnHint !== null;
    await act(async () => {
      await advance();
    });
    return { marked, next: h.view.next.mock.calls.length, prev: h.view.prev.mock.calls.length };
  };
  const NOTHING = { marked: false, next: 0, prev: 0 };

  beforeEach(() => {
    areaRect = PHONE;
  });

  test.each([
    ['on the last character of the page', 370, 790],
    ['past the end of the last line', 382, 782],
    ['past the end of a line in the middle of the page', 384, 420],
    ['below the last line', 200, 835],
    ['above the first line', 200, 10],
    ['in the bottom corner the page does not turn to', 6, 838],
    ['in the top corner the page does not turn back to', 384, 6],
  ])('holding %s keeps the page', async (_where, x, y) => {
    expect(await holdAt(x, y)).toEqual(NOTHING);
  });

  test('the bottom-right corner turns on, the top-left one back', async () => {
    expect(await holdAt(380, 834)).toEqual({ marked: true, next: 1, prev: 0 });
    vi.clearAllMocks();
    expect(await holdAt(10, 10)).toEqual({ marked: true, next: 0, prev: 1 });
  });

  test('a pointer pushed off the page past its corner counts as in it', async () => {
    expect(await holdAt(400, 860)).toEqual({ marked: true, next: 1, prev: 0 });
  });

  test('text that reaches into the corner is still text', async () => {
    // Without header and footer the last line ends 16px from the page's edges.
    const compact = { top: 16, right: 16, bottom: 16, left: 16 };
    expect(await holdAt(368, 818, compact)).toEqual(NOTHING);
    expect(await holdAt(384, 836, compact)).toEqual({ marked: true, next: 1, prev: 0 });
  });

  test('without margins, holding the last character keeps the page', async () => {
    // An 18px character in the very corner. It is selected from its middle on, at
    // the very end of the line; only the rim below the line is left to turn from.
    expect(await holdAt(381, 830, ZERO_INSETS)).toEqual(NOTHING);
    expect(await holdAt(389, 830, ZERO_INSETS)).toEqual(NOTHING);
    expect(await holdAt(389, 839, ZERO_INSETS)).toEqual({ marked: true, next: 1, prev: 0 });
  });

  test('and in a vertical book, where the last line is at the left edge', async () => {
    h.viewSettings = { rtl: true, vertical: true };
    expect(await holdAt(14, 843, ZERO_INSETS)).toEqual(NOTHING);
    expect(await holdAt(5, 843, ZERO_INSETS)).toEqual({ marked: true, next: 1, prev: 0 });
  });

  test('the corner does not grow with the page', async () => {
    areaRect = { left: 0, top: 0, right: VW, bottom: VW, width: VW, height: VW };
    const wide = { top: 120, right: 120, bottom: 120, left: 120 };
    expect(await holdAt(940, 940, wide)).toEqual(NOTHING);
    expect(await holdAt(975, 975, wide)).toEqual({ marked: true, next: 1, prev: 0 });
  });

  // viewSettings.rtl covers dir=rtl, vertical-rl and Right-to-Left Pages.
  test('a book read right to left turns at its left side', async () => {
    h.viewSettings = { rtl: true };
    expect(await holdAt(10, 834)).toEqual({ marked: true, next: 1, prev: 0 });
    vi.clearAllMocks();
    expect(await holdAt(380, 10)).toEqual({ marked: true, next: 0, prev: 1 });
    vi.clearAllMocks();
    expect(await holdAt(380, 834)).toEqual(NOTHING);
    expect(await holdAt(10, 10)).toEqual(NOTHING);
    // The last character of a vertical page, at the foot of its left column.
    expect(await holdAt(28, 792)).toEqual(NOTHING);
  });
});

describe('turnHint marks the armed edge', () => {
  test('engaging arms the hint, leaving clears it', async () => {
    const { result } = setup();
    expect(result.current.turnHint).toBe(null);

    act(() => result.current.noteAutoTurnPoint({ x: 995, y: 995 }));
    expect(result.current.turnHint).toEqual({ corner: 'br', turned: false });

    act(() => result.current.noteAutoTurnPoint({ x: 500, y: 500 }));
    expect(result.current.turnHint).toBe(null);
  });

  test('the hint reports the turn, and cancel() drops it', async () => {
    const { result } = setup();
    act(() => result.current.noteAutoTurnPoint({ x: 995, y: 995 }));
    await act(async () => {
      await advance();
    });
    expect(result.current.turnHint).toEqual({ corner: 'br', turned: true });

    act(() => result.current.cancel());
    expect(result.current.turnHint).toBe(null);
  });
});

const fullArea = { left: 0, top: 0, right: VW, bottom: VW, width: VW, height: VW } as DOMRect;

describe('turnForFocusBeyondPage (keyboard turn-on-cross geometry)', () => {
  test('past the right or bottom edge turns to the next page', () => {
    expect(turnForFocusBeyondPage({ x: VW + 5, y: 500 }, fullArea)).toBe('next');
    expect(turnForFocusBeyondPage({ x: 500, y: VW + 5 }, fullArea)).toBe('next');
  });

  test('past the left or top edge turns back', () => {
    expect(turnForFocusBeyondPage({ x: -5, y: 500 }, fullArea)).toBe('prev');
    expect(turnForFocusBeyondPage({ x: 500, y: -5 }, fullArea)).toBe('prev');
  });

  test('a right-to-left book has its next page on the left', () => {
    expect(turnForFocusBeyondPage({ x: -5, y: 500 }, fullArea, true)).toBe('next');
    expect(turnForFocusBeyondPage({ x: VW + 5, y: 500 }, fullArea, true)).toBe('prev');
    expect(turnForFocusBeyondPage({ x: 500, y: VW + 5 }, fullArea, true)).toBe('next');
    expect(turnForFocusBeyondPage({ x: 500, y: -5 }, fullArea, true)).toBe('prev');
  });

  test('a point still on the page does not turn', () => {
    expect(turnForFocusBeyondPage({ x: 500, y: 500 }, fullArea)).toBe(null);
    expect(turnForFocusBeyondPage({ x: 999, y: 999 }, fullArea)).toBe(null);
  });

  test('no reading area means no turn', () => {
    expect(turnForFocusBeyondPage({ x: VW + 5, y: 500 }, null)).toBe(null);
  });
});

describe('keyboardTurnDirection (extended selection focus)', () => {
  // A doc whose selection focus maps to window point (fx, fy) via focusCaretWindowPos.
  const makeDoc = (fx: number, fy: number, collapsed = false): { doc: Document } => {
    const node = document.createTextNode('text');
    const sel = {
      focusNode: node,
      focusOffset: 0,
      isCollapsed: collapsed,
      rangeCount: collapsed ? 0 : 1,
    } as unknown as Selection;
    const doc = {
      defaultView: {
        getSelection: () => sel,
        frameElement: { getBoundingClientRect: () => ({ left: 0, top: 0 }), closest: () => null },
      },
      createRange: () => ({
        setStart: () => {},
        collapse: () => {},
        getBoundingClientRect: () => ({ left: fx, right: fx, top: fy - 5, bottom: fy + 5 }),
      }),
    } as unknown as Document;
    return { doc };
  };

  test('focus pushed past the trailing edge -> next', () => {
    expect(keyboardTurnDirection([makeDoc(VW + 20, 500)], fullArea)).toBe('next');
  });

  test('focus pushed past the leading edge -> prev', () => {
    expect(keyboardTurnDirection([makeDoc(-20, 500)], fullArea)).toBe('prev');
  });

  test('focus still on the page -> no turn', () => {
    expect(keyboardTurnDirection([makeDoc(500, 500)], fullArea)).toBe(null);
  });

  test('no live selection -> no turn', () => {
    expect(keyboardTurnDirection([makeDoc(VW + 20, 500, true)], fullArea)).toBe(null);
  });
});
