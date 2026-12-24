import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';

// A mouse drag on a PDF page: the browser stalls it in every gap between the
// words and turns it back to the page start past the page's edge. The selector
// puts the selection where the pointer is before the frame is painted, and
// leaves the drags it doesn't own to the browser. Where the caret goes is tested
// against a real layout in pdf-drag-caret.browser.test.ts.

const h = vi.hoisted(() => ({
  contents: [] as { doc: Document; index: number }[],
  scrolled: false,
  view: {
    getCFI: vi.fn(() => 'cfi'),
    renderer: { containerPosition: 0, getContents: () => h.contents },
  },
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isAndroidApp: false, isMobile: false } }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => h.view,
    getViewSettings: () => ({ scrolled: h.scrolled }),
    getProgress: () => null,
  }),
}));
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({ getBookData: () => ({ isFixedLayout: true }) })),
}));
vi.mock('@/utils/event', () => ({
  eventDispatcher: { onSync: vi.fn(), offSync: vi.fn(), on: vi.fn(), off: vi.fn() },
}));
vi.mock('@/utils/bridge', () => ({ setSelectionSuppressed: vi.fn(async () => {}) }));
vi.mock('@/app/reader/hooks/useInstantAnnotation', () => ({
  useInstantAnnotation: () => ({ isInstantAnnotationEnabled: () => false }),
}));

import { useTextSelector } from '@/app/reader/hooks/useTextSelector';

const LINES = ['first line', 'short', 'third line'];
const CHAR = 10;
const box = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;

let doc: Document;
let texts: Text[];
let places: [left: number, top: number][];
let scale: number;

const place = (text: string, left: number, top: number) => {
  const span = doc.createElement('span');
  span.textContent = text;
  span.getBoundingClientRect = () => scaled(left, top, text.length * CHAR);
  doc.querySelector('.textLayer')!.append(span);
  texts.push(span.firstChild as Text);
  places.push([left, top]);
};
const scaled = (left: number, top: number, width: number, height = 12) =>
  box(left * scale, top * scale, width * scale, height * scale);

beforeEach(() => {
  document.body.innerHTML = '';
  const iframe = document.createElement('iframe');
  document.body.append(iframe);
  doc = iframe.contentDocument!;
  doc.body.innerHTML = '<div class="textLayer"></div>';
  [texts, places, scale, h.scrolled] = [[], [], 1, false];
  doc.querySelector('.textLayer')!.getBoundingClientRect = () => scaled(0, 0, 400, 400);
  iframe.getBoundingClientRect = () => box(0, 0, 400, 400);
  Object.defineProperty(iframe, 'clientWidth', { value: 400 });
  Object.defineProperty(iframe, 'clientHeight', { value: 400 });
  // Lines 20px apart from x=50, 10px a letter
  LINES.forEach((line, i) => place(line, 50, 50 + i * 20));
  const { Range } = doc.defaultView as Window & typeof globalThis;
  const rectOf = (range: Range) => {
    const i = Math.max(0, texts.indexOf(range.startContainer as Text));
    const end = range.endContainer === range.startContainer ? range.endOffset : texts[i]!.length;
    const [left, top] = places[i]!;
    const width = (end - range.startOffset) * CHAR || 0;
    return scaled(left + range.startOffset * CHAR, top, width);
  };
  Range.prototype.getBoundingClientRect = function () {
    return rectOf(this);
  };
  Range.prototype.getClientRects = function () {
    return [rectOf(this)] as unknown as DOMRectList;
  };
  h.contents = [{ doc, index: 0 }];
});
afterEach(cleanup);

const setup = () => {
  const setSelection = vi.fn();
  const { result } = renderHook(() =>
    useTextSelector(
      'book-1',
      { top: 0, right: 0, bottom: 0, left: 0 },
      setSelection as never,
      vi.fn(),
      vi.fn(),
      vi.fn(async (range: Range) => range.toString()),
      vi.fn(),
    ),
  );
  return { selector: result.current, setSelection };
};
const mouse = (clientX: number, clientY: number, rest = {}) =>
  ({
    pointerType: 'mouse',
    button: 0,
    buttons: 1,
    clientX,
    clientY,
    target: doc.querySelector('span'),
    preventDefault: vi.fn(),
    ...rest,
  }) as unknown as PointerEvent;
const frame = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
const selection = () => doc.getSelection()!;
// What the browser leaves selected
const browserSelects = (line: number, offset: number) =>
  selection().setBaseAndExtent(texts[0]!, 0, texts[line]!, offset);

describe('mouse drag on a PDF page', () => {
  test('selects up to the line beside the pointer where the browser stalled', async () => {
    const { selector } = setup();
    selector.handlePointerDown(doc, 0, mouse(50, 56));
    browserSelects(0, 4);
    selector.handlePointerMove(doc, 0, mouse(300, 76)); // beside "short"
    await frame();
    expect(selection().toString()).toBe('first lineshort');
    // The browser takes it back on every move and as it scrolls
    browserSelects(0, 4);
    await frame();
    expect(selection().toString()).toBe('first lineshort');
  });

  test('publishes the corrected selection when released before a frame', async () => {
    const { selector, setSelection } = setup();
    selector.handlePointerDown(doc, 0, mouse(50, 56));
    selector.handlePointerMove(doc, 0, mouse(300, 76));
    browserSelects(0, 4);
    await selector.handlePointerUp(doc, 0, mouse(300, 76, { buttons: 0 }));
    await vi.waitFor(() => expect(setSelection).toHaveBeenCalled());
    expect(setSelection.mock.lastCall![0].text).toBe('first lineshort');
    // The drag is over: the selection is the browser's again
    browserSelects(0, 4);
    await frame();
    expect(selection().toString()).toBe('firs');
  });

  test.each([
    ['a drag that pans the page', () => {}, { defaultPrevented: true }],
    [
      'a double-click drag, which goes by the word',
      (selector: ReturnType<typeof setup>['selector']) =>
        selector.handleMouseDown(mouse(50, 56, { detail: 2 })),
      {},
    ],
    [
      'a shift-click, which extends the old selection',
      (selector: ReturnType<typeof setup>['selector']) =>
        selector.handleMouseDown(mouse(50, 56, { detail: 1, shiftKey: true })),
      {},
    ],
  ])('leaves %s to the browser', async (_, press, move) => {
    const { selector } = setup();
    selector.handlePointerDown(doc, 0, mouse(50, 56));
    press(selector);
    browserSelects(0, 4);
    selector.handlePointerMove(doc, 0, mouse(300, 76, move));
    await frame();
    expect(selection().toString()).toBe('firs');
  });

  test('goes by where the lines are once the page is zoomed', async () => {
    const { selector } = setup();
    selector.handlePointerDown(doc, 0, mouse(50, 56));
    selector.handlePointerMove(doc, 0, mouse(300, 104)); // beside "third line"
    await frame();
    expect(selection().toString()).toBe('first lineshortthird line');
    scale = 1.4; // which puts "short" beside the pointer
    await frame();
    expect(selection().toString()).toBe('first lineshort');
  });

  test('ends when the button was released out of sight', async () => {
    const { selector } = setup();
    selector.handlePointerDown(doc, 0, mouse(50, 56));
    selector.handlePointerMove(doc, 0, mouse(300, 76));
    await frame();
    selector.handlePointerMove(doc, 0, mouse(300, 96, { buttons: 0 }));
    await frame();
    expect(selection().toString()).toBe('first lineshort');
  });

  test('selects from a press on a line next to the selected text', async () => {
    const { selector } = setup();
    browserSelects(0, 5);
    selector.handlePointerDown(doc, 0, mouse(50, 76));
    selector.handlePointerMove(doc, 0, mouse(300, 96)); // beside "third line"
    await frame();
    expect(selection().toString()).toBe('shortthird line');
  });

  test('leaves a drag of the selected text to the browser', async () => {
    const { selector } = setup();
    browserSelects(0, 5);
    selector.handlePointerDown(doc, 0, mouse(65, 56));
    selector.handlePointerMove(doc, 0, mouse(300, 76));
    await frame();
    expect(selection().toString()).toBe('first');
  });
});

describe('a drag into the other column of a PDF page', () => {
  test.each([
    'the mouse',
    'a handle',
    'a handle in Scrolled Mode',
  ])('stays in it between the columns, with %s', async (how) => {
    h.scrolled = how.endsWith('Scrolled Mode');
    ['right one', 'right two', 'right end'].forEach((line, i) => place(line, 220, 50 + i * 20));
    const { selector } = setup();
    const anchor = { doc, index: 0, pos: { node: texts[0]!, offset: 0 } };
    if (how === 'the mouse') selector.handlePointerDown(doc, 0, mouse(50, 56));
    // Over "right one", then between "short" and "right two"
    for (const [x, y] of [
      [290, 56],
      [205, 76],
    ] as const) {
      if (how === 'the mouse') selector.handlePointerMove(doc, 0, mouse(x, y));
      else await selector.dragSelectionTo(anchor, { x, y }, false);
      await frame();
    }
    expect(selection().toString()).toBe('first lineshortthird lineright one');
  });
});
