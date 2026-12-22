import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { commands } from 'vitest/browser';

// The script the Windows app runs in every frame. Its windows have WebView2's
// zoom on, so that touchpad pinches reach the page, and the script keeps
// WebView2 from zooming the whole app (#9107).
type Win = Window & typeof globalThis;

let guard: string;
let frame: HTMLIFrameElement;

beforeAll(async () => {
  guard = await commands.readFile('src-tauri/src/windows/zoom_guard.js');
});

const openFrame = (html = '', parent: HTMLElement = document.body) => {
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'width: 300px; height: 300px; border: 0';
  parent.append(iframe);
  const win = iframe.contentWindow as Win;
  win.document.body.innerHTML = html;
  win.eval(guard);
  return { iframe, win };
};

const open = (html?: string) => {
  const { iframe, win } = openFrame(html);
  frame = iframe;
  return win;
};

afterEach(() => frame.remove());

const isPrevented = (target: EventTarget, event: Event) => {
  target.dispatchEvent(event);
  return event.defaultPrevented;
};

const wheel = (win: Win, ctrlKey: boolean) =>
  new win.WheelEvent('wheel', { deltaY: -4, ctrlKey, bubbles: true, cancelable: true });

const key = (win: Win, keyCode: number, init: KeyboardEventInit = { ctrlKey: true }) =>
  new win.KeyboardEvent('keydown', { keyCode, bubbles: true, cancelable: true, ...init });

// Moves touches from one place to another, one after the other in each frame, as
// Windows does.
const drag = async (win: Win, target: Element, from: number[][], to: number[][], steps = 10) => {
  const send = (type: string, id: number, [x, y]: number[]) =>
    target.dispatchEvent(
      new win.PointerEvent(type, {
        pointerType: 'touch',
        pointerId: 10 + id,
        isPrimary: id === 0,
        screenX: x,
        screenY: y,
        bubbles: true,
      }),
    );
  from.forEach((at, id) => send('pointerdown', id, at));
  for (let step = 1; step <= steps; step++) {
    from.forEach((at, id) =>
      send(
        'pointermove',
        id,
        at.map((start, axis) => start + ((to[id]![axis]! - start) * step) / steps),
      ),
    );
    await new Promise((resolve) => win.requestAnimationFrame(resolve));
  }
  to.forEach((at, id) => send('pointerup', id, at));
};

const LIST =
  '<div id="list" style="height: 200px; overflow: auto"><p style="height: 2000px; margin: 0">x</p></div>';

describe('the Windows zoom guard', () => {
  it('keeps a touchpad pinch from zooming the app, and lets the page read it', () => {
    const win = open();
    const seen: boolean[] = [];
    win.document.addEventListener('wheel', (e) => seen.push(e.ctrlKey));
    expect(isPrevented(win.document.body, wheel(win, true))).toBe(true);
    expect(seen).toEqual([true]);
  });

  it('holds under an element that stops its wheel events', () => {
    const win = open();
    win.document.body.addEventListener('wheel', (e) => e.stopPropagation());
    expect(isPrevented(win.document.body, wheel(win, true))).toBe(true);
  });

  it('leaves scrolling with the wheel alone', () => {
    const win = open();
    expect(isPrevented(win.document.body, wheel(win, false))).toBe(false);
  });

  it.each([
    ['0', 48],
    ['Numpad 0', 96],
    ['Numpad +', 107],
    ['Numpad -', 109],
    ['+', 187],
    ['-', 189],
  ])('keeps Ctrl+%s from zooming the app', (_name, keyCode) => {
    const win = open();
    expect(isPrevented(win.document.body, key(win, keyCode))).toBe(true);
  });

  it('leaves typing alone, AltGr+0 included, which is } on a German keyboard', () => {
    const win = open();
    const { body } = win.document;
    expect(isPrevented(body, key(win, 48, {}))).toBe(false);
    expect(isPrevented(body, key(win, 48, { ctrlKey: true, altKey: true }))).toBe(false);
    expect(isPrevented(body, key(win, 67))).toBe(false);
  });

  it('keeps touchscreen pinches from zooming the app', () => {
    const win = open();
    const { touchAction } = win.getComputedStyle(win.document.documentElement);
    expect(touchAction).toBe('pan-x pan-y');
  });

  describe('with two fingers on a touchscreen', () => {
    const at = (y: number) => [
      [100, y],
      [160, y],
    ];

    it('scrolls by as far as the fingers go, slow moves included', async () => {
      const win = open(LIST);
      const list = win.document.getElementById('list')!;
      await drag(win, list.firstElementChild!, at(180), at(80));
      expect(list.scrollTop).toBe(100);
      await drag(win, list.firstElementChild!, at(80), at(85), 20);
      expect(list.scrollTop).toBe(95);
    });

    it('scrolls what the frame is in when the frame itself does not scroll', async () => {
      const win = open(LIST);
      const list = win.document.getElementById('list')!;
      const inner = openFrame('<p>page</p>', list.firstElementChild as HTMLElement).win;
      await drag(inner, inner.document.querySelector('p')!, at(180), at(80));
      expect(list.scrollTop).toBe(100);
    });

    // foliate-paginator has a scrollBy(dx, dy) of its own, and scrolls what is in
    // it. Called like the browser's, it goes to the top of the book section.
    it('stays at the end of a book section when the fingers go on', async () => {
      const win = open();
      win.customElements.define(
        'test-paginator',
        class extends win.HTMLElement {
          override scrollBy(...[, dy]: unknown[]) {
            this.firstElementChild!.scrollTop -= dy as number;
          }
        },
      );
      win.document.body.innerHTML = `<test-paginator>${LIST}</test-paginator>`;
      const list = win.document.getElementById('list')!;
      list.scrollTop = 1800;
      await drag(win, list.firstElementChild!, at(180), at(80));
      expect(list.scrollTop).toBe(1800);
    });

    it.each([500, 1800, 0])('does not scroll on a pinch, from %i', async (top) => {
      const win = open(LIST);
      const list = win.document.getElementById('list')!;
      list.scrollTop = top;
      const closed = [
        [100, 120],
        [100, 130],
      ];
      const apart = [
        [100, 20],
        [100, 230],
      ];
      await drag(win, list.firstElementChild!, closed, apart);
      expect(list.scrollTop).toBe(top);
    });

    it('leaves a surface that handles two fingers itself alone', async () => {
      const win = open(LIST);
      const list = win.document.getElementById('list')!;
      list.style.touchAction = 'pan-x pan-y';
      await drag(win, list.firstElementChild!, at(180), at(80));
      expect(list.scrollTop).toBe(0);
    });

    it('leaves one finger to the browser', async () => {
      const win = open(LIST);
      const list = win.document.getElementById('list')!;
      await drag(win, list.firstElementChild!, [[100, 180]], [[100, 80]]);
      expect(list.scrollTop).toBe(0);
    });
  });
});
