import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { watchPenEraser } from '@/app/reader/utils/penEraser';

type Rect = { left: number; top: number; right: number; bottom: number };

const frames: HTMLIFrameElement[] = [];

/** A page 400px wide and 600px tall on screen, `left` px in, with highlights drawn on it. */
const createPage = (index: number, left: number, highlights: Record<string, Rect>) => {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  frames.push(frame);
  frame.getBoundingClientRect = () => new DOMRect(left, 0, 400, 600);
  const doc = frame.contentDocument!;
  doc.body.innerHTML = '<p>text</p>';
  const overlayer = {
    hitTest: ({ x, y }: { x: number; y: number }) => {
      const hit = Object.entries(highlights).find(
        ([, r]) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom,
      );
      return hit ? [hit[0]] : [];
    },
  };
  return { doc, index, overlayer };
};

const ERASER = { pointerType: 'pen', button: 5, buttons: 32, pointerId: 7 };

const fire = (doc: Document, type: string, x: number, y: number, init: object = ERASER) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
  for (const [key, value] of Object.entries(init)) Object.defineProperty(event, key, { value });
  doc.querySelector('p')!.dispatchEvent(event);
  return event;
};

const WORD_A = { left: 50, top: 100, right: 60, bottom: 120 };
const WORD_B = { left: 200, top: 100, right: 210, bottom: 120 };

describe('watchPenEraser', () => {
  let page: ReturnType<typeof createPage>;
  let nextPage: ReturnType<typeof createPage>;
  const onErase = vi.fn();
  let isEnabled = true;
  const onPage = vi.fn();

  beforeEach(() => {
    page = createPage(0, 0, { a: WORD_A, b: WORD_B });
    nextPage = createPage(1, 400, { c: WORD_A });
    isEnabled = true;
    watchPenEraser(page.doc, {
      isEnabled: () => isEnabled,
      getContents: () => [page, nextPage],
      onErase,
    });
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'touchstart', 'touchend'])
      page.doc.addEventListener(type, () => onPage(type), true);
    page.doc.addEventListener('click', () => onPage('click'), true);
  });

  afterEach(() => {
    frames.splice(0).forEach((frame) => frame.remove());
    vi.clearAllMocks();
  });

  test('reports each highlight crossed once the pen lifts, even between far samples', () => {
    fire(page.doc, 'pointerdown', 10, 110);
    fire(page.doc, 'pointermove', 390, 110);
    expect(onErase).not.toHaveBeenCalled();
    fire(page.doc, 'pointerup', 10, 110);
    expect(onErase.mock.calls).toEqual([[['a', 'b']]]);
  });

  test('a tap reports the highlight under it', () => {
    fire(page.doc, 'pointerdown', 205, 110);
    fire(page.doc, 'pointerup', 205, 110);
    expect(onErase.mock.calls).toEqual([[['b']]]);
  });

  test('a stroke goes on over the page beside it', () => {
    fire(page.doc, 'pointerdown', 380, 110);
    fire(page.doc, 'pointermove', 470, 110);
    fire(page.doc, 'pointerup', 470, 110);
    expect(onErase.mock.calls).toEqual([[['c']]]);
  });

  test('a stroke over plain text, or one that is cancelled, reports nothing', () => {
    fire(page.doc, 'pointerdown', 10, 300);
    fire(page.doc, 'pointerup', 390, 300);
    fire(page.doc, 'pointerdown', 10, 110);
    fire(page.doc, 'pointermove', 390, 110);
    fire(page.doc, 'pointercancel', 390, 110);
    expect(onErase).not.toHaveBeenCalled();
  });

  test('the page sees nothing of the stroke, nor of the touch and click it ends with', () => {
    fire(page.doc, 'pointerdown', 10, 110);
    const touch = fire(page.doc, 'touchstart', 10, 110, {});
    fire(page.doc, 'pointermove', 390, 110);
    fire(page.doc, 'pointerup', 390, 110);
    fire(page.doc, 'touchend', 390, 110, {});
    fire(page.doc, 'click', 390, 110, {});
    expect(onPage).not.toHaveBeenCalled();
    // else the browser scrolls, or selects a word on a long press
    expect(touch.defaultPrevented).toBe(true);
  });

  test.each([
    ['the pen hovers', 'pointermove', { ...ERASER, button: -1, buttons: 0 }],
    ['the pen touches again', 'pointerdown', { ...ERASER, button: 0, buttons: 1 }],
    [
      'a mouse is pressed',
      'pointerdown',
      { pointerType: 'mouse', button: 0, buttons: 1, pointerId: 1 },
    ],
  ])('a stroke whose lift got lost ends once %s', (_name, type, init) => {
    fire(page.doc, 'pointerdown', 10, 110);
    fire(page.doc, 'pointermove', 390, 110);
    fire(page.doc, type, 10, 300, init);
    expect(onPage.mock.calls.flat()).toEqual([type]);
    expect(onErase).not.toHaveBeenCalled();
  });

  // Chromium also sends one for a mouse that lies still, when what is under it changes.
  test('a mouse that moves meanwhile leaves the stroke alone', () => {
    fire(page.doc, 'pointerdown', 10, 110);
    fire(page.doc, 'pointermove', 100, 110);
    fire(page.doc, 'pointermove', 300, 300, { pointerType: 'mouse', buttons: 0, pointerId: 1 });
    fire(page.doc, 'pointerup', 390, 110);
    expect(onErase.mock.calls).toEqual([[['a', 'b']]]);
  });

  test('a stroke whose lift got lost costs a finger one tap at most', () => {
    const finger = { pointerType: 'touch', button: 0, buttons: 1, pointerId: 9 };
    const tap = () => {
      fire(page.doc, 'pointerdown', 10, 300, finger);
      fire(page.doc, 'touchstart', 10, 300, { touches: [{}] });
      fire(page.doc, 'pointerup', 10, 300, finger);
      fire(page.doc, 'touchend', 10, 300, { touches: [] });
    };
    fire(page.doc, 'pointerdown', 10, 110);
    tap();
    onPage.mockClear();
    tap();
    expect(onPage.mock.calls.flat()).toEqual([
      'pointerdown',
      'touchstart',
      'pointerup',
      'touchend',
    ]);
    expect(onErase).not.toHaveBeenCalled();
  });

  test('with the setting off, the page gets the stroke as before', () => {
    isEnabled = false;
    const down = fire(page.doc, 'pointerdown', 10, 110);
    fire(page.doc, 'pointermove', 390, 110);
    fire(page.doc, 'pointerup', 390, 110);
    expect(onPage.mock.calls.flat()).toEqual(['pointerdown', 'pointermove', 'pointerup']);
    expect(down.defaultPrevented).toBe(false);
    expect(onErase).not.toHaveBeenCalled();
  });

  test.each([
    ['pen tip', { pointerType: 'pen', button: 0, buttons: 1, pointerId: 8 }],
    ['finger', { pointerType: 'touch', button: 0, buttons: 1, pointerId: 9 }],
    ['mouse', { pointerType: 'mouse', button: 0, buttons: 1, pointerId: 1 }],
  ])('a %s goes to the page, also right after an erasing stroke', (_name, init) => {
    fire(page.doc, 'pointerdown', 10, 300);
    fire(page.doc, 'pointerup', 10, 300);

    const down = fire(page.doc, 'pointerdown', 10, 110, init);
    fire(page.doc, 'touchstart', 10, 110, {});
    fire(page.doc, 'pointermove', 390, 110, init);
    fire(page.doc, 'pointerup', 390, 110, init);
    fire(page.doc, 'touchend', 390, 110, {});
    fire(page.doc, 'click', 390, 110, {});
    expect(onPage.mock.calls.flat()).toEqual([
      'pointerdown',
      'touchstart',
      'pointermove',
      'pointerup',
      'touchend',
      'click',
    ]);
    expect(down.defaultPrevented).toBe(false);
    expect(onErase).not.toHaveBeenCalled();
  });
});
