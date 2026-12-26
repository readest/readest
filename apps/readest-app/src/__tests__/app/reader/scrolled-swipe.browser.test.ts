// With real touches and layout: in e-ink mode a swipe turns the page of a scrolled book.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cdp, page } from 'vitest/browser';
import { claimScrolledBook } from '@/app/reader/utils/scrolledSwipe';
import { type BookDoc, DocumentLoader } from '@/libs/document';
import type { ViewSettings } from '@/types/book';
import type { FoliateView, Renderer } from '@/types/view';
import { watchSwipes } from '@/utils/swipePaging';

const EPUB_URL = new URL('../../fixtures/data/sample-alice.epub', import.meta.url).href;

let book: BookDoc;
let viewer: HTMLElement; // around the book, with its margins
let paginator: Renderer;
const unwatch: (() => void)[] = [];

// The page runs in a frame of the test runner's, which may be scaled.
const toTop = (x: number, y: number) => {
  for (let w: Window = window; w !== w.parent; w = w.parent) {
    const rect = w.frameElement!.getBoundingClientRect();
    const scale = rect.width / (w.frameElement as HTMLElement).offsetWidth || 1;
    x = rect.left + x * scale;
    y = rect.top + y * scale;
  }
  return { x, y };
};
const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: [number, number]) =>
  cdp().send('Input.dispatchTouchEvent', { type, touchPoints: at ? [toTop(...at)] : [] });
const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));

/** Swipes and returns where the book was with the finger still down, and after. */
const swipe = async (dx: number, dy: number, from: [number, number] = [250, 300]) => {
  await touch('touchStart', from);
  for (let i = 1; i <= 5; i++)
    await touch('touchMove', [from[0] + (dx * i) / 5, from[1] + (dy * i) / 5]);
  await settle(60);
  const down = paginator.containerPosition;
  await touch('touchEnd');
  await settle();
  return [down, paginator.containerPosition];
};

const open = async (settings: Partial<ViewSettings>, css = '') => {
  viewer = document.createElement('div');
  paginator = document.createElement('foliate-paginator') as Renderer;
  for (const el of [viewer, paginator]) {
    Object.assign(el.style, { position: 'absolute', inset: '0', width: '500px', height: '600px' });
  }
  viewer.append(paginator);
  document.body.append(viewer);
  const view = {
    book,
    renderer: paginator,
    next: (...args: Parameters<Renderer['next']>) => paginator.next(...args),
    prev: (...args: Parameters<Renderer['prev']>) => paginator.prev(...args),
  } as unknown as FoliateView;
  const claim = (...args: [Element, number, number]) =>
    claimScrolledBook(view, { isEink: true, ...settings } as ViewSettings, ...args);
  unwatch.push(watchSwipes(viewer, claim));
  paginator.addEventListener('load', (e) => {
    const { doc } = (e as CustomEvent<{ doc: Document }>).detail;
    unwatch.push(watchSwipes(doc.defaultView!, claim));
  });
  paginator.open(book);
  paginator.setAttribute('flow', 'scrolled');
  paginator.setAttribute('eink', '');
  paginator.setStyles?.(css);
  const stabilized = new Promise((r) =>
    paginator.addEventListener('stabilized', r, { once: true }),
  );
  await paginator.goTo({ index: 4 });
  await stabilized;
  await settle(800);
};

/** Whether the edge of the page at `y` in the window cuts a line of text. */
const cutsLine = (y: number) =>
  paginator.getContents().some(({ doc }) => {
    const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
    const range = doc.createRange();
    range.selectNodeContents(doc.body);
    return Array.from(range.getClientRects()).some(
      (r) => r.height < 40 && frame.top + r.top < y - 1 && frame.top + r.bottom > y + 1,
    );
  });

beforeAll(async () => {
  await page.viewport(500, 600);
  const blob = await (await fetch(EPUB_URL)).blob();
  book = (await new DocumentLoader(new File([blob], 'alice.epub')).open()).book;
  await import('foliate-js/paginator.js');
}, 30000);

afterEach(() => {
  unwatch.splice(0).forEach((stop) => stop());
  paginator.destroy();
  viewer.remove();
});

describe('swiping a scrolled book in e-ink mode', () => {
  it('turns a page when the finger lifts, with no line cut at its top', async () => {
    await open({});
    const start = paginator.containerPosition;
    const [down, on] = await swipe(0, -100);
    expect(down).toBe(start);
    expect(on! - start).toBeGreaterThan(paginator.size - 60);
    expect(on! - start).toBeLessThanOrEqual(paginator.size);
    expect(cutsLine(paginator.getBoundingClientRect().top)).toBe(false);
    const [stay, back] = await swipe(0, 100);
    expect(stay).toBe(on);
    expect(Math.abs(back! - start)).toBeLessThan(60);
  });

  it('turns a vertical book by a swipe to the side, on as the finger goes right', async () => {
    await open({ vertical: true, rtl: true }, 'html { writing-mode: vertical-rl }');
    const start = Math.abs(paginator.containerPosition);
    const [down, on] = await swipe(100, 0);
    expect(Math.abs(down!)).toBe(start);
    expect(Math.abs(on!) - start).toBeGreaterThan(paginator.size - 60);
    const [, back] = await swipe(-100, 0);
    expect(Math.abs(Math.abs(back!) - start)).toBeLessThan(60);
  });

  it('turns a box of its own scrolling first, by the part of it on screen', async () => {
    await open({});
    const { doc } = paginator.getContents().find((c) => c.index === paginator.primaryIndex)!;
    const rows = Array.from({ length: 40 }, (_, i) => `<div style="height:50px">${i}</div>`);
    doc.body.insertAdjacentHTML(
      'afterbegin',
      `<div style="height:2000px"></div><div id="box" style="height:500px;overflow-y:auto">${rows.join('')}</div>`,
    );
    await settle();
    const box = doc.getElementById('box')!;
    const frame = doc.defaultView!.frameElement!;
    const top = () => frame.getBoundingClientRect().top + box.getBoundingClientRect().top;
    // 330px of it show at the bottom of the page.
    paginator.containerPosition += top() - (paginator.getBoundingClientRect().bottom - 330);
    await settle();
    const start = paginator.containerPosition;
    await swipe(0, -100, [250, 500]);
    expect([box.scrollTop, paginator.containerPosition]).toEqual([300, start]);
    await swipe(0, 100, [250, 400]);
    expect([box.scrollTop, paginator.containerPosition]).toEqual([0, start]);
  });

  it('follows the finger outside e-ink mode', async () => {
    await open({ isEink: false });
    const start = paginator.containerPosition;
    expect((await swipe(0, -100))[0]! - start).toBeGreaterThan(50);
  });

  it('follows the finger with Swipe to Paginate off', async () => {
    await open({ disableSwipe: true });
    const start = paginator.containerPosition;
    expect((await swipe(0, -100))[0]! - start).toBeGreaterThan(50);
  });

  it('follows the finger while text is selected', async () => {
    await open({});
    const start = paginator.containerPosition;
    const { doc } = paginator.getContents().find((c) => c.index === paginator.primaryIndex)!;
    doc.getSelection()!.selectAllChildren(doc.body);
    expect((await swipe(0, -100))[0]! - start).toBeGreaterThan(50);
  });

  it('turns no page from the margin while text is selected', async () => {
    await open({});
    Object.assign(paginator.style, { top: '60px', height: '540px' });
    await settle();
    const margin: [number, number] = [250, 20];
    const start = paginator.containerPosition;
    const [, on] = await swipe(0, -100, margin);
    expect(on! - start).toBeGreaterThan(paginator.size - 60);
    const { doc } = paginator.getContents().find((c) => c.index === paginator.primaryIndex)!;
    doc.getSelection()!.selectAllChildren(doc.body);
    expect(await swipe(0, -100, margin)).toEqual([on, on]);
  });

  it('leaves a swipe to an element of the book that takes touches itself', async () => {
    await open({});
    const { doc } = paginator.getContents().find((c) => c.index === paginator.primaryIndex)!;
    doc.body.style.touchAction = 'none';
    const start = paginator.containerPosition;
    expect(await swipe(0, -100)).toEqual([start, start]);
  });
});
