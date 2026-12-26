/// <reference types="@vitest/browser-playwright" />
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cdp } from 'vitest/browser';

import 'foliate-js/fixed-layout.js';
import { Overlayer } from 'foliate-js/overlayer.js';

// A pinch zoomed about the middle of the view wherever the fingers were, so the
// spot being zoomed into slid away from them (readest#6608).

const PAGE_HTML = `<!doctype html><html><head><style>
  html, body { margin: 0; height: 1000px; }
</style></head><body></body></html>`;

const TALL = '<meta name="viewport" content="width=600, height=1600">';

type Point = { x: number; y: number };
type Renderer = HTMLElement & {
  open(book: unknown): void;
  goToSpread(index: number, side: string): Promise<void>;
  pinchZoom(ratio: number, point?: Point, glide?: boolean): void;
  pinchEnd(commit?: boolean): void;
  destroy(): void;
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

let renderer: Renderer | null = null;
let scrollbars: HTMLStyleElement | null = null;

afterEach(() => {
  renderer?.destroy();
  renderer?.remove();
  scrollbars?.remove();
  renderer = scrollbars = null;
});

const mount = async (
  attributes: Record<string, string>,
  {
    dir = 'ltr',
    spread = 'none',
    index = 2,
    waiting,
    held,
  }: {
    dir?: string;
    spread?: string;
    index?: number;
    waiting?: Promise<void>;
    // A page that doesn't load yet
    held?: number;
  } = {},
) => {
  renderer = document.createElement('foliate-fxl') as Renderer;
  Object.assign(renderer.style, {
    position: 'fixed',
    left: '40px',
    top: '30px',
    width: '400px',
    height: '600px',
  });
  for (const [name, value] of Object.entries(attributes)) renderer.setAttribute(name, value);
  document.body.append(renderer);
  renderer.open({
    dir,
    rendition: { viewport: { width: 600, height: 1000 }, spread },
    sections: Array.from({ length: 8 }, (_, i) => ({
      load: async () => {
        if (i === held) await new Promise(() => {});
        if (!waiting || i !== 1) return { src: 'srcdoc', data: PAGE_HTML };
        await waiting;
        return { src: 'srcdoc', data: PAGE_HTML.replace('<head>', `<head>${TALL}`) };
      },
      linear: 'yes',
    })),
  });
  if (!attributes['flow']) await renderer.goToSpread(index, 'left');
  await settle();
  return renderer;
};

const pages = () =>
  [...renderer!.shadowRoot!.querySelectorAll('iframe')]
    .map((iframe) => iframe.parentElement!)
    .filter((el) => el.offsetWidth > 0 && getComputedStyle(el).visibility !== 'hidden');

// The spot of a page at `point`, and how far it is from `point` later on.
const spotAt = ({ x, y }: Point) => {
  // A later page is drawn over an earlier one where they overlap.
  const page = [...pages()].reverse().find((el) => {
    const { left, right, top, bottom } = el.getBoundingClientRect();
    return left <= x && x < right && top <= y && y < bottom;
  })!;
  const rect = page.getBoundingClientRect();
  const fx = (x - rect.left) / rect.width;
  const fy = (y - rect.top) / rect.height;
  return (point: Point) => {
    const { left, top, width, height } = page.getBoundingClientRect();
    return Math.hypot(left + fx * width - point.x, top + fy * height - point.y);
  };
};

const pinch = async (ratio: number, from: Point, to: Point) => {
  const host = renderer!;
  const zoom = Number(host.getAttribute('scale-factor') ?? 100);
  const distance = spotAt(from);
  host.pinchZoom(1, from);
  host.pinchZoom(ratio, to);
  const preview = distance(to);
  host.pinchEnd();
  host.setAttribute('scale-factor', String(zoom * ratio));
  await settle();
  return { preview, committed: distance(to) };
};

const expectAtFingers = async (ratio: number, from: Point, to = from) => {
  const { preview, committed } = await pinch(ratio, from, to);
  expect(preview, 'preview').toBeLessThan(1);
  expect(committed, 'committed').toBeLessThan(2);
};

describe('fixed-layout pinch at the fingers', () => {
  it.each([
    ['a page', {}, {}],
    ['a two-page spread', {}, { spread: 'both', index: 1 }],
    ['a vertical strip', { flow: 'scrolled' }, {}],
    ['a horizontal strip', { flow: 'scrolled', 'scroll-direction': 'horizontal' }, {}],
    [
      'a right-to-left strip',
      { flow: 'scrolled', 'scroll-direction': 'horizontal' },
      { dir: 'rtl' },
    ],
  ] as [
    string,
    Record<string, string>,
    object,
  ][])('zooms %s there and moves it along with them', async (_, attributes, options) => {
    await mount(attributes, options);
    await expectAtFingers(3, { x: 120, y: 260 });
    await expectAtFingers(1.4, { x: 350, y: 480 }, { x: 310, y: 430 });
    await expectAtFingers(0.7, { x: 200, y: 200 });
  });

  // Classic scrollbars shrink the view, which lays the pages out once more.
  // Headless Chromium hides them, so a border stands in: it also leaves the
  // client area.
  it('stays there when the zoom brings scrollbars in', async () => {
    scrollbars = document.createElement('style');
    scrollbars.textContent = `foliate-fxl[overflowing-x] {
      box-sizing: border-box; border: 0 solid; border-width: 0 17px 17px 0;
    }`;
    document.head.append(scrollbars);
    const host = await mount({});
    expect(host.clientWidth).toBe(400);
    await expectAtFingers(3, { x: 120, y: 260 });
    expect(host.clientWidth).toBe(383);
  });

  // `will-change` left on would keep the pages blurry at the new zoom.
  it.each([true, false])('is on only while the fingers are down, commit: %s', async (commit) => {
    const host = await mount({});
    const hints = () => [...host.shadowRoot!.querySelectorAll('[style*="will-change"]')].length;
    host.pinchZoom(2, { x: 200, y: 300 });
    expect([hints(), host.hasAttribute('pinching')]).toEqual([1, true]);
    host.pinchEnd(commit);
    expect([hints(), host.hasAttribute('pinching')]).toEqual([0, false]);
  });

  // Mouse wheel notches come 10% at a time.
  it.each([
    {},
    { flow: 'scrolled' },
  ])('glides to a wheel notch and on to the next, %j', async (attributes) => {
    const host = await mount(attributes as Record<string, string>);
    const point = { x: 120, y: 260 };
    const width = () => pages()[0]!.getBoundingClientRect().width;
    const start = width();
    const distance = spotAt(point);
    host.pinchZoom(1.5, point, true);
    expect(width()).toBeCloseTo(start);
    // Halfway through, by the glide's clock: a timer can fire late enough to miss it.
    for (const glide of host.shadowRoot!.getAnimations()) glide.currentTime = 75;
    const gliding = width();
    expect(gliding).toBeGreaterThan(start);
    expect(gliding).toBeLessThan(start * 1.5);
    expect(distance(point)).toBeLessThan(1);
    host.pinchZoom(2, point, true);
    expect(width()).toBeCloseTo(gliding, 0);
    await settle();
    expect(width()).toBeCloseTo(start * 2, 0);

    host.pinchEnd();
    host.setAttribute('scale-factor', '200');
    await settle();
    expect(width()).toBeCloseTo(start * 2, 0);
    expect(distance(point)).toBeLessThan(2);
  });

  it('keeps where the fingers took the page when the zoom ends as it began', async () => {
    const host = await mount({});
    await pinch(3, { x: 200, y: 300 }, { x: 200, y: 300 });
    const from = { x: 200, y: 300 };
    const to = { x: 150, y: 250 };
    const distance = spotAt(from);
    host.pinchZoom(1, from);
    host.pinchZoom(1, to);
    host.pinchEnd(false);
    expect(distance(to)).toBeLessThan(1);
  });

  it('leaves the page where it was when the pinch is cancelled', async () => {
    const host = await mount({});
    await pinch(3, { x: 200, y: 300 }, { x: 200, y: 300 });
    const { scrollLeft, scrollTop } = host;
    host.pinchZoom(1, { x: 200, y: 500 });
    host.pinchZoom(0.4, { x: 240, y: 560 });
    host.pinchEnd(false);
    expect([host.scrollLeft, host.scrollTop]).toEqual([scrollLeft, scrollTop]);
  });

  // The right page of a spread overlaps the left by a device pixel, which hides
  // a seam at the spine (readest#4857). Without it during a zoom the seam could
  // show, and a wheel turned exactly over the spine reached neither page.
  it.each([
    false,
    true,
  ])('keeps the pages of a spread overlapping at the spine, glide: %s', async (glide) => {
    const host = await mount({}, { spread: 'both', index: 1 });
    const spine = () => {
      const [left, right] = pages()
        .map((el) => el.getBoundingClientRect())
        .sort((a, b) => a.left - b.left);
      return right!.left - left!.right;
    };
    const overlap = -1 / devicePixelRatio;
    expect(spine()).toBeCloseTo(overlap);
    // A wheel notch glides from the first step.
    host.pinchZoom(1.1, { x: 300, y: 300 }, glide);
    expect(spine(), 'first step').toBeCloseTo(overlap);
    host.pinchZoom(1.5, { x: 260, y: 320 }, glide);
    await settle();
    expect(spine(), 'preview').toBeCloseTo(overlap);
    host.pinchEnd(false);
    expect(spine(), 'cancelled').toBeCloseTo(overlap);
  });

  // Read Aloud can turn the page while the fingers are down.
  it.each([
    ['the next page', {}, 3, 'left'],
    ['the other page of a spread', { spread: 'auto', index: 1 }, 1, 'right'],
  ] as [
    string,
    object,
    number,
    string,
  ][])('zooms %s when turned to meanwhile', async (_, options, index, side) => {
    const host = await mount({}, options);
    const point = { x: 200, y: 300 };
    host.pinchZoom(1.5, point);
    const last = pages()[0]!;
    await host.goToSpread(index, side);
    const width = pages()[0]!.getBoundingClientRect().width;
    host.pinchZoom(2, point);
    expect(pages()[0]).not.toBe(last);
    expect(pages()[0]!.getBoundingClientRect().width).toBeCloseTo(width * 2, 0);
    expect(last.style.transform).toBe('');

    host.pinchEnd();
    host.setAttribute('scale-factor', '200');
    await settle();
    expect(pages()[0]!.getBoundingClientRect().width).toBeCloseTo(width * 2, 0);
  });

  // A page can turn out taller than its placeholder, above the one on screen.
  it.each([true, false])('stays there when a page loads meanwhile, commit: %s', async (commit) => {
    let load = () => {};
    const waiting = new Promise<void>((resolve) => (load = resolve));
    const host = await mount({ flow: 'scrolled' }, { waiting });
    host.scrollTop = 1400;
    await settle();
    const before = host.scrollHeight;
    const point = { x: 200, y: 300 };
    const distance = spotAt(point);
    host.pinchZoom(1, point);
    host.pinchZoom(commit ? 2 : 1, point);
    load();
    await settle();
    host.pinchZoom(commit ? 2 : 1, point);
    expect(distance(point), 'preview').toBeLessThan(1);
    host.pinchEnd(commit);
    if (commit) host.setAttribute('scale-factor', '200');
    await settle();
    expect(distance(point), 'released').toBeLessThan(2);
    expect(host.scrollHeight).toBeGreaterThan(before * (commit ? 2 : 1));
  });

  // The page under the fingers can load meanwhile, taller than its placeholder.
  it.each([
    ['vertical', true],
    ['vertical', false],
    ['horizontal', true],
    ['horizontal', false],
  ])('stays there when the page under them loads meanwhile, %s, commit: %s', async (direction, commit) => {
    let load = () => {};
    const waiting = new Promise<void>((resolve) => (load = resolve));
    const host = await mount({ flow: 'scrolled', 'scroll-direction': direction }, { waiting });
    if (direction === 'vertical') host.scrollTop = 600;
    else host.scrollLeft = 300;
    await settle();
    const point = { x: 200, y: 300 };
    host.pinchZoom(1, point);
    host.pinchZoom(commit ? 2 : 1, point);
    load();
    await settle();
    host.pinchZoom(commit ? 2 : 1, point);
    const distance = spotAt(point);
    host.pinchEnd(commit);
    if (commit) host.setAttribute('scale-factor', '200');
    await settle();
    expect(distance(point), 'released').toBeLessThan(2);
  });

  // Taller than its placeholder, the page above reaches under the one under them,
  // and shows through it where that one hasn't loaded.
  it.each([
    ['drawn', true],
    ['drawn', false],
    ['not loaded', true],
    ['not loaded', false],
  ])('stays there when the page above loads meanwhile under the one there, %s, commit: %s', async (there, commit) => {
    let load = () => {};
    const waiting = new Promise<void>((resolve) => (load = resolve));
    const held = there === 'drawn' ? undefined : 2;
    const host = await mount({ flow: 'scrolled' }, { waiting, held });
    host.scrollTop = 1200;
    await settle();
    const point = { x: 200, y: 300 };
    host.pinchZoom(1, point);
    host.pinchZoom(commit ? 2 : 1, point);
    load();
    await settle();
    host.pinchZoom(commit ? 2 : 1, point);
    const distance = spotAt(point);
    host.pinchEnd(commit);
    if (commit) host.setAttribute('scale-factor', '200');
    await settle();
    expect(distance(point), 'released').toBeLessThan(2);
  });

  // The next pages stay loaded at the zoom they were drawn for.
  it('leaves nothing to scroll once zoomed back out', async () => {
    const host = await mount({});
    host.setAttribute('scale-factor', '300');
    await host.goToSpread(3, 'left');
    await settle();
    host.scrollTop = 400;
    host.setAttribute('scale-factor', '100');
    await settle();
    expect(host.scrollTop).toBe(0);
    expect(host.scrollHeight).toBe(host.clientHeight);
  });

  // A page shown again got a second overlayer on top of the old one, which kept
  // its size and left room to scroll past the page.
  it('leaves nothing to scroll after scrolled mode at another zoom', async () => {
    const host = await mount({});
    host.addEventListener('create-overlayer', (event) =>
      (event as CustomEvent).detail.attach(new Overlayer()),
    );
    host.setAttribute('scale-factor', '300');
    await host.goToSpread(3, 'left');
    for (const flow of ['scrolled', 'paginated']) {
      host.setAttribute('flow', flow);
      await settle();
    }
    host.setAttribute('scale-factor', '100');
    await settle();
    expect(pages()[0]!.querySelectorAll('svg')).toHaveLength(1);
    expect(host.scrollHeight).toBe(host.clientHeight);
  });

  it('lets the pages load when the strip turns sideways during a pinch', async () => {
    const host = await mount({ flow: 'scrolled' });
    host.pinchZoom(1, { x: 200, y: 300 });
    host.pinchZoom(2, { x: 200, y: 300 });
    host.setAttribute('scroll-direction', 'horizontal');
    await settle();
    expect(pages()).not.toHaveLength(0);
  });

  it('keeps scrolled pages taking a trackpad pinch', async () => {
    await mount({ flow: 'scrolled' });
    const iframe = pages()[0]!.querySelector('iframe')!;
    expect(iframe.style.pointerEvents).toBe('auto');
    iframe.contentDocument!.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -2 }));
    expect(iframe.style.pointerEvents).toBe('auto');
  });
});

// CDP takes coordinates in the top-level page, and the test runs in a frame.
const toTop = (x: number, y: number) => {
  let left = x;
  let top = y;
  for (let w: Window = window; w !== w.parent; w = w.parent) {
    const rect = w.frameElement!.getBoundingClientRect();
    const scale = rect.width / (w.frameElement as HTMLElement).offsetWidth || 1;
    left = rect.left + left * scale;
    top = rect.top + top * scale;
  }
  return { x: left, y: top };
};

// The fingers that come down, move or lift, by id.
const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', fingers: Record<number, Point>) =>
  cdp().send('Input.dispatchTouchEvent', {
    type,
    touchPoints: Object.entries(fingers).map(([id, { x, y }]) => ({ ...toTop(x, y), id: +id })),
  });

// The browser scrolls nothing with two fingers: the `touch-action` that keeps
// its pinch-zoom off the pages turns that off too. Nor does it with the finger
// left down once the other lifts, which shows only on its own page when the
// first finger was on another.
describe('fixed-layout scrolling with two fingers', () => {
  // Fingers 120px apart, and both on the page above the edge of one, or one
  // on each side of it.
  const fingersAt = async (apart: boolean) => {
    const host = await mount({ flow: 'scrolled' });
    host.scrollTop = 400;
    await settle();
    const edge = pages()
      .map((page) => page.getBoundingClientRect().bottom)
      .find((bottom) => bottom > 250 && bottom < 450)!;
    const top = apart ? edge - 60 : edge - 180;
    return (dy: number) => ({ 0: { x: 150, y: top + dy }, 1: { x: 250, y: top + 120 + dy } });
  };

  it.each([false, true])('follows them and the one left down, on two pages: %s', async (apart) => {
    const at = await fingersAt(apart);
    const host = renderer!;
    const from = host.scrollTop;
    await touch('touchStart', at(0));
    for (const dy of [-20, -40, -60]) await touch('touchMove', at(dy));
    await vi.waitFor(() => expect(host.scrollTop).toBeCloseTo(from + 60, 0));
    // A small step: further on, desktop Chromium scrolls with this finger
    // itself, which Android doesn't.
    await touch('touchEnd', { 0: at(-60)[0] });
    await touch('touchMove', { 1: at(-70)[1] });
    await vi.waitFor(() => expect(host.scrollTop).toBeCloseTo(from + 70, 0));
    await touch('touchEnd', { 1: at(-70)[1] });
  });

  // The browser keeps its scroll on whole pixels: the half pixels of each
  // step were dropped one way and rounded up the other.
  it.each([-1, 1])('follows them in small steps, direction: %i', async (step) => {
    const at = await fingersAt(false);
    const host = renderer!;
    const from = host.scrollTop;
    await touch('touchStart', at(0));
    for (let i = 1; i <= 20; i++) await touch('touchMove', at(i * step));
    await vi.waitFor(() => expect(Math.abs(host.scrollTop - from + 20 * step)).toBeLessThan(1));
    await touch('touchEnd', at(20 * step));
  });

  // While the pages scroll they take no input, so the fingers land on the host.
  it('follows them when they land while the pages scroll', async () => {
    const at = await fingersAt(false);
    const host = renderer!;
    host.scrollTop += 10;
    await vi.waitFor(() =>
      expect(pages()[0]!.querySelector('iframe')!.style.pointerEvents).toBe(''),
    );
    const from = host.scrollTop;
    await touch('touchStart', at(0));
    for (const dy of [-20, -40]) await touch('touchMove', at(dy));
    await vi.waitFor(() => expect(host.scrollTop).toBeCloseTo(from + 40, 0));
    await touch('touchEnd', at(-40));
  });

  // A pinch across two pages commits its zoom as the first finger lifts.
  it('keeps the one left down on its spot while the zoom is laid out', async () => {
    const at = await fingersAt(true);
    const host = renderer!;
    const from = host.scrollTop;
    const distance = spotAt(at(0)[1]);
    await touch('touchStart', at(0));
    host.pinchZoom(1.5, at(0)[1]);
    host.pinchEnd();
    await touch('touchEnd', { 0: at(0)[0] });
    await touch('touchMove', { 1: at(-10)[1] });
    await vi.waitFor(() => expect(host.scrollTop).toBeCloseTo(from + 10, 0));
    host.setAttribute('scale-factor', '150');
    await settle();
    expect(distance(at(-10)[1])).toBeLessThan(2);
    await touch('touchEnd', { 1: at(-10)[1] });
  });

  it('leaves the page to a zoom preview', async () => {
    const at = await fingersAt(true);
    const host = renderer!;
    const from = host.scrollTop;
    let moves = 0;
    for (const page of pages())
      page.querySelector('iframe')!.contentWindow!.addEventListener('pointermove', () => moves++);
    await touch('touchStart', at(0));
    host.pinchZoom(1.5, { x: 200, y: 300 });
    for (const dy of [-20, -40]) await touch('touchMove', at(dy));
    await vi.waitFor(() => expect(moves).toBe(4));
    expect(host.scrollTop).toBe(from);
    host.pinchEnd(false);
    await touch('touchEnd', at(-40));
  });
});
