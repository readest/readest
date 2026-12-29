import { afterEach, describe, expect, it } from 'vitest';

import 'foliate-js/fixed-layout.js';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';

// The page after the last one of a comic or PDF, where the reader finishes the
// book (#9643). The reading position stays on the last page.

const PAGE = {
  src: 'srcdoc',
  data: '<!doctype html><html><body style="margin: 0; height: 1000px">page</body></html>',
};

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let renderer: Renderer;
let finish: HTMLButtonElement;
let reported: number[] = [];

afterEach(() => {
  renderer.destroy();
  renderer.remove();
});

interface Options {
  count?: number;
  page?: number;
  dir?: string;
  width?: number;
  spread?: string;
  attributes?: Record<string, string>;
  endPage?: boolean;
}

const mount = async (options: Options = {}) => {
  const { count = 3, page = count, dir = 'ltr', width = 300, spread = 'none' } = options;
  const r = document.createElement('foliate-fxl') as Renderer;
  renderer = r;
  r.style.cssText = `width: ${width}px; height: 400px`;
  const content = document.createElement('div');
  content.slot = 'end-page';
  finish = document.createElement('button');
  finish.textContent = 'Finish';
  finish.style.cssText = 'display: block; margin: 100px auto; height: 40px';
  content.append(finish);
  r.append(content);
  for (const [name, value] of Object.entries(options.attributes ?? {})) r.setAttribute(name, value);
  document.body.append(r);
  reported = [];
  r.addEventListener('relocate', ((event: CustomEvent) => {
    reported.push(event.detail.index);
  }) as EventListener);
  const sections = Array.from({ length: count }, () => ({ load: async () => PAGE, linear: 'yes' }));
  const rendition = { viewport: { width: 600, height: 1000 }, spread };
  r.open({ dir, rendition, sections } as unknown as BookDoc);
  // The reader sets it on a book that is open.
  if (options.endPage !== false) r.setAttribute('end-page', '');
  await r.goTo({ index: page - 1 });
  await pause(300);
  return r;
};

const isShown = (r: Renderer) => {
  const view = r.getBoundingClientRect();
  const rect = finish.getBoundingClientRect();
  return (
    rect.width > 0 &&
    getComputedStyle(finish).visibility === 'visible' &&
    rect.left >= view.left - 1 &&
    rect.right <= view.right + 1 &&
    rect.top >= view.top - 1 &&
    rect.bottom <= view.bottom + 1
  );
};
const shownPages = (r: Renderer) =>
  r
    .getContents()
    .filter(({ doc, index }) => {
      const view = r.getBoundingClientRect();
      const rect = doc.defaultView!.frameElement!.parentElement!.getBoundingClientRect();
      return (
        index != null && rect.width > 0 && rect.bottom > view.top + 1 && rect.top < view.bottom - 1
      );
    })
    .map(({ index }) => index! + 1);

describe('fixed layout end page (browser)', () => {
  it.each<[string, Options, number[]]>([
    ['single pages', {}, [3]],
    ['two-page spreads', { count: 5, page: 4, width: 900, spread: 'auto' }, [4, 5]],
    ['right to left', { count: 5, page: 4, width: 900, spread: 'auto', dir: 'rtl' }, [5, 4]],
    ['a spread shown one page at a time', { count: 5, page: 5, spread: 'auto' }, [5]],
  ])('follows the last page: %s', async (_name, options, last) => {
    const r = await mount(options);
    expect(shownPages(r).sort()).toEqual([...last].sort());
    expect(isShown(r)).toBe(false);
    expect(r.atEnd).toBe(false);
    expect(r.atLastPage).toBe(true);
    const index = r.primaryIndex;

    await r.next();
    await pause(100);
    expect(isShown(r)).toBe(true);
    expect(shownPages(r)).toEqual([]);
    expect(r.atEnd).toBe(true);
    expect(r.atLastPage).toBe(true);
    // The reading position is still that of the last page.
    expect(r.primaryIndex).toBe(index);
    expect(reported.at(-1)).toBe(index);

    await r.next();
    expect(isShown(r)).toBe(true);
    await r.prev();
    await pause(100);
    expect(shownPages(r).sort()).toEqual([...last].sort());
    expect(isShown(r)).toBe(false);
  });

  it('is not the last page before the second page of a spread', async () => {
    const r = await mount({ count: 5, page: 4, spread: 'auto' });
    expect(shownPages(r)).toEqual([4]);
    expect(r.atLastPage).toBe(false);
    await r.next();
    expect(shownPages(r)).toEqual([5]);
    expect(r.atLastPage).toBe(true);
  });

  it('follows the finger', async () => {
    const r = await mount();
    const index = r.primaryIndex;
    expect(await r.beginPageTurn!(true)).toBe(true);
    r.movePageTurn!(0.5);
    const view = r.getBoundingClientRect();
    const half = finish.parentElement!.getBoundingClientRect();
    expect(half.left - view.left).toBeCloseTo(150, -1);
    expect(await r.endPageTurn!(true, 0)).toBe(true);
    expect(isShown(r)).toBe(true);
    expect(r.primaryIndex).toBe(index);
    expect(await r.beginPageTurn!(false)).toBe(true);
    expect(await r.endPageTurn!(true, 0)).toBe(true);
    expect(isShown(r)).toBe(false);
    expect(shownPages(r)).toEqual([3]);
  });

  it('fills the view again when that changes size', async () => {
    const r = await mount();
    await r.next();
    r.style.width = '500px';
    await pause(200);
    expect(finish.parentElement!.getBoundingClientRect().width).toBeCloseTo(500, 0);
    expect(isShown(r)).toBe(true);
  });

  it.each([
    ['one page at a time', 'auto', 'none'],
    ['two pages', 'none', 'auto'],
  ])('stays on screen when the book changes to %s', async (_name, from, to) => {
    const r = await mount({ count: 6, width: 900, spread: from });
    while (!r.atEnd) await r.next();
    r.setAttribute('spread', to);
    await pause(300);
    expect(isShown(r)).toBe(true);
    expect(r.atEnd).toBe(true);
    expect(r.primaryIndex).toBeGreaterThanOrEqual(4);
    await r.prev();
    await pause(200);
    expect(isShown(r)).toBe(false);
    expect(shownPages(r).at(-1)).toBe(6);
  });

  it('is left out without the attribute', async () => {
    const r = await mount({ endPage: false });
    expect(r.atEnd).toBe(true);
    await r.next();
    expect(shownPages(r)).toEqual([3]);
  });

  it('follows the pages when scrolled, and paginated again', async () => {
    const r = await mount({ page: 2, attributes: { flow: 'scrolled', 'scroll-gap': '4' } });
    expect(r.atEnd).toBe(false);
    r.scrollTop = r.scrollHeight;
    await pause(400);
    expect(isShown(r)).toBe(true);
    expect(r.atEnd).toBe(true);
    // It takes the room it needs, below the last page.
    expect(shownPages(r)).toEqual([3]);
    expect(r.primaryIndex).toBe(2);
    r.setAttribute('flow', 'paginated');
    await pause(300);
    expect(shownPages(r)).toEqual([3]);
    await r.next();
    await pause(100);
    expect(isShown(r)).toBe(true);
  });

  it.each(['ltr', 'rtl'])('follows the pages when scrolled sideways: %s', async (dir) => {
    const r = await mount({
      dir,
      attributes: { flow: 'scrolled', 'scroll-direction': 'horizontal', 'scroll-gap': '4' },
    });
    expect(isShown(r)).toBe(false);
    r.scrollLeft = dir === 'rtl' ? -r.scrollWidth : r.scrollWidth;
    await pause(400);
    expect(isShown(r)).toBe(true);
    expect(r.atEnd).toBe(true);
    expect(r.primaryIndex).toBe(2);
  });

  it('is a stop of its own in Fit Page scrolling', async () => {
    const r = await mount({
      attributes: { flow: 'scrolled', 'scroll-gap': '4', 'scroll-zoom': 'fit-page', eink: '' },
    });
    expect(shownPages(r)).toEqual([3]);
    expect(isShown(r)).toBe(false);
    await r.next();
    await pause(500);
    expect(isShown(r)).toBe(true);
    expect(shownPages(r)).toEqual([]);
    expect(r.primaryIndex).toBe(2);
    await r.next();
    await pause(500);
    expect(isShown(r)).toBe(true);

    // One notch of the wheel goes back to the page, and one on to it again.
    const wheel = (deltaY: number) =>
      r.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true }));
    wheel(-100);
    await pause(500);
    expect(shownPages(r)).toEqual([3]);
    wheel(100);
    await pause(500);
    expect(isShown(r)).toBe(true);

    await r.prev();
    await pause(500);
    expect(shownPages(r)).toEqual([3]);
    expect(isShown(r)).toBe(false);
  });
});
