import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

/**
 * The drag handles Readest draws for a selection once a lookup popup has shed
 * the platform's own (#7897). The text can move under a live selection while
 * the selection itself stays the same object: the reader scrolls, or Pin to
 * Notebook narrows the book cell and the page reflows. The handles have to
 * follow the text, not stay at the old window coordinates over the Notebook.
 */

const h = vi.hoisted(() => ({
  renderer: new EventTarget(),
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isMobile: true } }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: { globalViewSettings: { isEink: false }, globalReadSettings: {} },
  }),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ isDarkMode: false }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => ({ renderer: h.renderer }),
    getViewSettings: () => ({ scrolled: true, isEink: false, vertical: false }),
  }),
}));

import SelectionRangeEditor from '@/app/reader/components/annotator/SelectionRangeEditor';
import { TextSelection } from '@/utils/sel';
import type { SectionAnchor } from '@/app/reader/utils/crossDocSelection';

const BOOK_KEY = 'book-1';

let resizeCallbacks: (() => void)[] = [];
class FakeResizeObserver {
  constructor(callback: () => void) {
    resizeCallbacks.push(callback);
  }
  observe() {}
  disconnect() {}
}

// A word in the host document, so its client rects are window coordinates.
let wordRect = new DOMRect(660, 200, 40, 20);
const makeSelection = (): TextSelection => {
  const node = document.createTextNode('finger');
  document.body.appendChild(node);
  const range = document.createRange();
  range.selectNodeContents(node);
  range.getClientRects = () => [wordRect] as unknown as DOMRectList;
  return { key: BOOK_KEY, text: 'finger', range, index: 3, page: 8, handlesSuppressed: true };
};

const renderEditor = (selection = makeSelection(), onDragTo = vi.fn(async () => null)) =>
  render(
    <SelectionRangeEditor
      bookKey={BOOK_KEY}
      isVertical={false}
      selection={selection}
      handleColor={'#ffcc00'}
      onDragTo={onDragTo}
      onStartDrag={vi.fn()}
      noteAutoTurnPoint={vi.fn()}
      cancelAutoTurn={vi.fn()}
      onAutoTurn={vi.fn(() => () => {})}
    />,
  );

const handleLefts = () =>
  screen.getAllByTestId('selection-handle').map((el) => parseFloat(el.style.left));

const nextFrame = () =>
  act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

describe('SelectionRangeEditor after the text moves', () => {
  beforeEach(() => {
    wordRect = new DOMRect(660, 200, 40, 20);
    resizeCallbacks = [];
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    const cell = document.createElement('div');
    cell.id = `gridcell-${BOOK_KEY}`;
    document.body.appendChild(cell);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('moves the handles onto the word when the book cell narrows', async () => {
    renderEditor();
    const [startBefore, endBefore] = handleLefts();

    // Pin to Notebook: the cell narrows and the word reflows to the left.
    wordRect = new DOMRect(257, 344, 40, 20);
    act(() => resizeCallbacks.forEach((callback) => callback()));
    await nextFrame();

    const [start, end] = handleLefts();
    expect(start).toBe(startBefore! - (660 - 257));
    expect(end).toBe(endBefore! - (660 - 257));
  });

  it('drags a handle from the text it is at', () => {
    const selection = makeSelection();
    const other = document.createTextNode('thumb');
    document.body.appendChild(other);
    selection.range.setEnd(other, 5);
    const onDragTo = vi.fn(async (..._: unknown[]) => null);
    renderEditor(selection, onDragTo as never);
    const [start, end] = screen.getAllByTestId('selection-handle');
    const { startContainer } = selection.range;
    for (const [handle, fixed, dragged] of [
      [end!, startContainer, other],
      [start!, other, startContainer],
    ] as const) {
      handle.setPointerCapture = vi.fn();
      handle.releasePointerCapture = vi.fn();
      for (const type of ['pointerdown', 'pointermove', 'pointerup'])
        fireEvent(handle, new MouseEvent(type, { bubbles: true, clientX: 100, clientY: 100 }));
      const { pos } = onDragTo.mock.lastCall![0] as SectionAnchor;
      expect(pos.node).toBe(fixed);
      expect(pos.last).toBe(dragged);
    }
  });

  it('moves the handles with the word when the reader scrolls', async () => {
    renderEditor();
    const [startBefore] = handleLefts();
    const topBefore = parseFloat(screen.getAllByTestId('selection-handle')[0]!.style.top);

    wordRect = new DOMRect(660, 80, 40, 20);
    act(() => {
      h.renderer.dispatchEvent(new Event('scroll'));
    });
    await nextFrame();

    expect(handleLefts()[0]).toBe(startBefore);
    expect(parseFloat(screen.getAllByTestId('selection-handle')[0]!.style.top)).toBe(
      topBefore - 120,
    );
  });
});
