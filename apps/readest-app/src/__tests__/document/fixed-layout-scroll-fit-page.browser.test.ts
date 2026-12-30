import { afterEach, describe, expect, it, vi } from 'vitest';
import { cdp } from 'vitest/browser';
import { delayStops, slowGlides } from './delay-stops';

import 'foliate-js/fixed-layout.js';

// Fit Page in vertical scrolling (#9247): every page is fitted whole and has the
// view to itself, and the strip moves a page at a time.

const PAGE_HTML = `<!doctype html><html><head><style>
  html, body { margin: 0; height: 1000px; }
</style></head><body></body></html>`;

const PAGES = 60;
const GAP = 4;
const WIDTH = 300;
const HEIGHT = 400;

type Renderer = HTMLElement & {
  open(book: unknown): void;
  goTo(target: { index: number }): Promise<void>;
  next(distance?: number): Promise<void>;
  prev(distance?: number): Promise<void>;
  destroy(): void;
  readonly index: number;
};

let renderer: Renderer;

afterEach(() => {
  vi.restoreAllMocks();
  renderer.destroy();
  renderer.remove();
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const mount = async (attributes: Record<string, string> = {}) => {
  renderer = document.createElement('foliate-fxl') as Renderer;
  Object.assign(renderer.style, { width: `${WIDTH}px`, height: `${HEIGHT}px` });
  const all = { flow: 'scrolled', 'scroll-gap': `${GAP}`, 'scroll-zoom': 'fit-page' };
  for (const [name, value] of Object.entries({ ...all, ...attributes }))
    renderer.setAttribute(name, value);
  document.body.append(renderer);
  renderer.open({
    dir: 'ltr',
    rendition: { viewport: { width: 600, height: 1000 }, spread: 'none' },
    sections: Array.from({ length: PAGES }, () => ({
      load: async () => ({ src: 'srcdoc', data: PAGE_HTML }),
      linear: 'yes',
    })),
  });
  await renderer.goTo({ index: 0 });
  await pause(400);
};

/**
 * Waits until the strip has stood still for longer than it takes to settle, by
 * looks: a browser that stalls lets time pass without moving the strip.
 */
const settle = async () => {
  let last = -1;
  // It can move and be back between two looks.
  const moved = () => (last = -1);
  renderer.addEventListener('scroll', moved);
  for (let still = 0; still < 12; still++) {
    // A swipe is over once the browser no longer stops it at the pages.
    if (renderer.scrollTop !== last || renderer.style.scrollSnapType) still = 0;
    last = renderer.scrollTop;
    await pause(30);
  }
  renderer.removeEventListener('scroll', moved);
};

/** The pages in view, by where they are drawn in it. */
const shown = () => {
  const view = renderer.getBoundingClientRect();
  return [...renderer.shadowRoot!.querySelectorAll<HTMLElement>('.scroll-page')]
    .map((page) => {
      const { x, y, width, height } = page.firstElementChild!.getBoundingClientRect();
      const round = (n: number) => Math.round(n);
      const left = round(x - view.x);
      const top = round(y - view.y);
      return { page: Number(page.dataset['index']), left, top, width: round(width), height };
    })
    .filter(({ top, height }) => top + height > 1 && top < HEIGHT - 1)
    .sort((a, b) => a.page - b.page)
    .map((page) => ({ ...page, height: Math.round(page.height) }));
};

const wheel = (deltaY: number) => {
  const event = new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true });
  renderer.dispatchEvent(event);
  return event;
};

/** Where a point of the test's own frame is in the browser window. */
const pointInWindow = (x: number, y: number) => {
  for (let w: Window = window; w !== w.parent; w = w.parent) {
    const rect = w.frameElement!.getBoundingClientRect();
    const scale = rect.width / (w.frameElement as HTMLElement).offsetWidth || 1;
    [x, y] = [rect.left + x * scale, rect.top + y * scale];
  }
  return { x, y };
};

/** Swipes up by `distance` px, or down by a negative one, lifting while moving. */
const swipe = async (distance: number) => {
  const point = (at: number) => pointInWindow(WIDTH / 2, HEIGHT / 2 + distance / 2 - at);
  // Timed, so that a flick is one on a busy machine too.
  let timestamp = Date.now() / 1000;
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: number) =>
    cdp().send('Input.dispatchTouchEvent', {
      type,
      touchPoints: at === undefined ? [] : [point(at)],
      timestamp: (timestamp += 0.012),
    });
  await touch('touchStart', 0);
  for (let i = 1; i <= 8; i++) await touch('touchMove', (distance * i) / 8);
  await touch('touchEnd');
  await settle();
};

/**
 * The page a swipe rests on, and at which end of it. On one zoomed taller than
 * the view, Chrome rests up to 3 px off that end, more often on a slow machine.
 */
const restsAt = (end: number) => {
  const { page, top } = shown()[0]!;
  return [page, [0, end].find((stop) => Math.abs(stop - top) <= 3) ?? top];
};

const wholePage = (page: number) => [{ page, left: 30, top: 0, width: 240, height: 400 }];

describe('Fit Page in vertical scrolling', () => {
  it('leaves Fit Width as it is without the attribute', async () => {
    await mount({ 'scroll-zoom': 'fit-width' });
    const chosen = shown();
    renderer.destroy();
    renderer.remove();
    await mount();
    renderer.removeAttribute('scroll-zoom');
    await settle();

    expect(chosen).toEqual([{ page: 0, left: 0, top: 0, width: 300, height: 500 }]);
    expect(shown()).toEqual(chosen);
    renderer.scrollTop = 150;
    await settle();
    expect(renderer.scrollTop).toBe(150);
  });

  it('shows one whole page, in the middle of the view', async () => {
    await mount();
    expect(shown()).toEqual(wholePage(0));

    // A window taller than the page: the page keeps the view to itself.
    renderer.style.height = '700px';
    await settle();
    expect(shown()).toEqual([{ page: 0, left: 0, top: 100, width: 300, height: 500 }]);
  });

  it('turns one page for a turn, also for quick ones', async () => {
    await mount();
    renderer.next(HEIGHT);
    await settle();
    expect(shown()).toEqual(wholePage(1));

    for (let i = 0; i < 3; i++) {
      renderer.next(HEIGHT);
      await pause(120);
    }
    await settle();
    expect(shown()).toEqual(wholePage(4));

    renderer.prev(HEIGHT);
    await settle();
    expect(shown()).toEqual(wholePage(3));
  });

  // Chromium adds what it scrolled meanwhile to where the strip was put.
  it('turns one page when the browser stalls on the way', async () => {
    await mount();
    const added = new Promise<void>((resolve) => {
      renderer.scrollTo = (({ top }: ScrollToOptions) => {
        const distance = top! - renderer.scrollTop;
        renderer.scrollTop += 10;
        setTimeout(() => {
          renderer.scrollTop += distance - 10;
          resolve();
        }, 400);
      }) as typeof renderer.scrollTo;
    });
    renderer.next(HEIGHT);
    await added;
    await settle();
    expect(shown()).toEqual(wholePage(1));
  });

  it('turns one page for a wheel gesture, however long its momentum', async () => {
    await mount();
    // Timed, so that it is one gesture on a busy machine too.
    const start = performance.now();
    const clock = vi.spyOn(performance, 'now');
    for (let i = 0; i < 12; i++) {
      clock.mockReturnValue(start + i * 30);
      expect(wheel(80).defaultPrevented).toBe(true);
      await pause(30);
    }
    clock.mockRestore();
    await settle();
    expect(shown()).toEqual(wholePage(1));

    wheel(-80);
    await settle();
    expect(shown()).toEqual(wholePage(0));
  });

  // A trackpad swipe speeds up, and its momentum dies down over a second or two.
  it.each([1, 4])('turns a page for each of %i swipes, 500 ms apart', async (swipes) => {
    await mount();
    const clock = vi.spyOn(performance, 'now');
    const start = performance.now();
    for (let at = 0; at < swipes * 500 + 1500; at += 16) {
      const swipe = Math.min(Math.floor(at / 500), swipes - 1);
      const time = at - swipe * 500;
      const speed =
        time < 120 ? Math.sin(((time + 8) * Math.PI) / 256) : Math.exp((120 - time) / 325);
      const deltaY = Math.round(40 * speed);
      if (!deltaY) continue;
      const event = new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true });
      Object.defineProperty(event, 'timeStamp', { value: start + at });
      clock.mockReturnValue(start + at);
      renderer.dispatchEvent(event);
    }
    clock.mockRestore();
    await settle();
    expect(shown()).toEqual(wholePage(swipes));
  });

  // Real wheel input: the browser holds events back while the page is busy, and
  // merges them. It plays the gesture itself, since a test that sends the events
  // is as busy as the page. 250 ms is a PDF page that takes a moment to draw.
  it.each([250, 600])('turns one page for a wheel gesture while busy for %i ms', async (busy) => {
    await mount();
    renderer.addEventListener(
      'scroll',
      () => {
        for (const end = performance.now() + busy; performance.now() < end; );
      },
      { once: true },
    );
    await cdp().send('Input.synthesizeScrollGesture', {
      ...pointInWindow(WIDTH / 2, HEIGHT / 2),
      yDistance: -1600,
      speed: 1600,
      gestureSourceType: 'mouse',
    });
    await settle();
    expect(shown()).toEqual(wholePage(1));
  });

  it('does not trap a page zoomed taller than the view', async () => {
    await mount({ 'scale-factor': '200' });
    const top = () => shown()[0]!;
    // Left to the browser, which scrolls the page.
    expect(wheel(80).defaultPrevented).toBe(false);

    renderer.next(300);
    await settle();
    expect(top()).toMatchObject({ page: 0, top: -300, height: 800 });
    renderer.next(300);
    await settle();
    expect(top()).toMatchObject({ page: 0, top: -400 });
    renderer.next(300);
    await settle();
    expect(top()).toMatchObject({ page: 1, top: 0 });
    renderer.prev(300);
    await settle();
    expect(top()).toMatchObject({ page: 0, top: -400 });
  });

  // 10% too tall, the finger lifts past the end of the page.
  // Eight swipes take over 8 s. Timed out, they would go on into the next test.
  it.each([
    [110, 'on an idle machine'],
    [200, 'on an idle machine'],
    [110, 'on a busy one'],
    [200, 'on a busy one'],
  ])(
    'swipes through a page at %i percent zoom before the next one %s',
    async (zoom, machine) => {
      await mount({ 'scale-factor': `${zoom}` });
      if (machine === 'on a busy one') delayStops(renderer);
      const end = HEIGHT - (HEIGHT * zoom) / 100;
      const read = [];
      for (const distance of [300, 300, 300, 300, -300, -300, -300, -300]) {
        await swipe(distance);
        read.push(restsAt(end));
      }
      expect(read).toEqual([
        [0, end],
        [1, 0],
        [1, end],
        [2, 0],
        [1, end],
        [1, 0],
        [0, end],
        [0, 0],
      ]);
    },
    30000,
  );

  it('goes all the way back to where a swipe should have stopped, however slowly', async () => {
    await mount({ 'scale-factor': '110' });
    await renderer.goTo({ index: 2 });
    await settle();
    delayStops(renderer);
    slowGlides(renderer);
    await swipe(-300);
    expect(shown()[0]).toMatchObject({ page: 1, top: -40 });
  });

  // See restsAt.
  it('swipes on from a zoomed page that rests just off its end', async () => {
    await mount({ 'scale-factor': '200' });
    await renderer.goTo({ index: 1 });
    await settle();
    renderer.scrollTop += 3;
    await settle();
    await swipe(-300);
    expect(restsAt(-400)).toEqual([0, -400]);

    renderer.scrollTop -= 3;
    await settle();
    await swipe(300);
    expect(restsAt(-400)).toEqual([1, 0]);
  });

  it('stays where a slow swipe leaves a page zoomed taller than the view', async () => {
    await mount({ 'scale-factor': '400' });
    renderer.scrollTop += 500;
    await settle();
    await swipe(60);
    const { page, top } = shown()[0]!;
    expect(page).toBe(0);
    expect(top).toBeLessThan(-540);
    expect(top).toBeGreaterThan(-1200);
  });

  it('stays where a jump lands while the pages around it come and go', async () => {
    await mount();
    for (const index of [40, 59, 5, 30]) {
      await renderer.goTo({ index });
      await settle();
      expect(shown()).toEqual(wholePage(index));
      expect(renderer.index).toBe(index);
    }
  });

  it('keeps the page when the window is resized or turned', async () => {
    await mount();
    await renderer.goTo({ index: 6 });
    await settle();
    for (const [width, height] of [
      [800, 250],
      [300, 900],
      [WIDTH, HEIGHT],
    ]) {
      Object.assign(renderer.style, { width: `${width}px`, height: `${height}px` });
      await settle();
      expect(renderer.index).toBe(6);
    }
    expect(shown()).toEqual(wholePage(6));
  });

  it('rests on a page, but not while the strip is moved for the reader', async () => {
    await mount();
    renderer.toggleAttribute('free-scroll', true);
    renderer.scrollTop += 150;
    await settle();
    expect(renderer.scrollTop).toBe(GAP + 150);

    renderer.toggleAttribute('free-scroll', false);
    await settle();
    expect(shown()).toEqual(wholePage(0));
  });

  it('stops a swipe at the next page only while there is one', async () => {
    await mount();
    const stops = () => getComputedStyle(renderer).scrollSnapType;
    expect(stops()).toBe('none');
    renderer.dispatchEvent(new TouchEvent('touchmove'));
    expect(stops()).toBe('y mandatory');
    renderer.dispatchEvent(new TouchEvent('touchend'));
    await settle();
    expect(stops()).toBe('none');
  });

  it.each([
    ['Webtoon Mode', { 'scroll-gap': '0' }],
    ['horizontal scrolling', { 'scroll-direction': 'horizontal' }],
  ])('does nothing in %s', async (_name, attributes) => {
    await mount({ ...attributes, 'scroll-zoom': 'fit-width' });
    const before = shown();
    renderer.setAttribute('scroll-zoom', 'fit-page');
    await settle();
    expect(shown()).toEqual(before);
    expect(wheel(80).defaultPrevented).toBe('scroll-direction' in attributes);
  });
});
