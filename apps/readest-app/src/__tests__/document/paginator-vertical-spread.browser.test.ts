import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BookDoc } from '@/libs/document';
import type { ViewSettings } from '@/types/book';
import type { Renderer } from '@/types/view';
import { applyScrollModeClass, getStyles } from '@/utils/style';
import {
  DEFAULT_BOOK_FONT,
  DEFAULT_BOOK_LAYOUT,
  DEFAULT_BOOK_STYLE,
  DEFAULT_BOOK_LANGUAGE,
  DEFAULT_VIEW_CONFIG,
  DEFAULT_TTS_CONFIG,
  DEFAULT_TRANSLATOR_CONFIG,
  DEFAULT_ANNOTATOR_CONFIG,
  DEFAULT_SCREEN_CONFIG,
} from '@/services/constants';

// readest#8265: in a landscape spread a vertical book shows two pages side by
// side, the right one first in vertical-rl, the way a printed one opens. Its
// pages used to stack along the vertical axis, so a landscape screen showed
// one wide page. A portrait screen, or a single-column layout, keeps that.

const makeSection = (body: string) => {
  const html = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="ja">
  <head><style>html { writing-mode: vertical-rl; } body { font: 20px/1.6 serif; }</style></head>
  <body>${body}</body>
</html>`;
  const src = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
  return { load: () => src, unload: () => {}, size: html.length };
};

// A block a page wide: the next one starts the next page.
const page = (id: string) =>
  `<div id="${id}" style="width: calc(var(--available-width) * 1px)">${id}</div>`;
const LINE = '吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。';
// Five spreads or so of text at 1000x600, in paragraphs of different lengths.
const TEXT = Array.from(
  { length: 40 },
  (_, i) => `<p id="p${i}">${LINE.repeat(1 + (i % 4))}</p>`,
).join('');

// A 200x200 image
const IMG = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"/>',
)}`;

// The styles the reader gives a vertical book, which cap an image at the page height
const READER_STYLES = getStyles(
  {
    ...DEFAULT_BOOK_FONT,
    ...DEFAULT_BOOK_LAYOUT,
    ...DEFAULT_BOOK_STYLE,
    ...DEFAULT_BOOK_LANGUAGE,
    ...DEFAULT_VIEW_CONFIG,
    ...DEFAULT_TTS_CONFIG,
    ...DEFAULT_TRANSLATOR_CONFIG,
    ...DEFAULT_ANNOTATOR_CONFIG,
    ...DEFAULT_SCREEN_CONFIG,
    vertical: true,
  } as ViewSettings,
  undefined,
  [],
);
const picture = (width: number, height: number) =>
  `<img id="img" alt="" src="data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"/>`,
  )}"/>`;
// Fills the height of a page before it fills the width
const PLATE = picture(1400, 2000);

const waitForStabilized = (el: HTMLElement, timeout = 10000) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('stabilized timeout')), timeout);
    el.addEventListener(
      'stabilized',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

const frames = (n = 2) =>
  new Promise<void>((resolve) => {
    const step = (left: number) => (left ? requestAnimationFrame(() => step(left - 1)) : resolve());
    step(n);
  });

describe('paginator lays a vertical book out as a two-page spread (browser)', () => {
  let paginator: Renderer | null = null;

  beforeAll(async () => {
    await import('foliate-js/paginator.js');
  }, 30000);

  afterEach(async () => {
    if (paginator) {
      await frames();
      try {
        paginator.destroy();
      } catch {
        /* iframe body may already be torn down */
      }
      paginator.remove();
      paginator = null;
    }
  });

  const open = async (
    body: string,
    {
      width = 1000,
      height = 600,
      columns = 2,
      dir = 'rtl',
      more = [] as string[],
      attrs = {} as Record<string, string>,
      styles = '',
    } = {},
  ) => {
    const el = document.createElement('foliate-paginator') as Renderer;
    Object.assign(el.style, {
      width: `${width}px`,
      height: `${height}px`,
      position: 'absolute',
      left: '0',
      top: '0',
    });
    document.body.appendChild(el);
    paginator = el;
    el.setAttribute('margin-left', '24px');
    el.setAttribute('margin-right', '24px');
    el.setAttribute('max-column-count', String(columns));
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
    const sections = [body, ...more].map(makeSection);
    el.addEventListener('load', (e) =>
      applyScrollModeClass((e as CustomEvent<{ doc: Document }>).detail.doc, false),
    );
    el.open({ dir, sections } as unknown as BookDoc);
    if (styles) el.setStyles?.(styles);
    const stabilized = waitForStabilized(el);
    await el.goTo({ index: 0 });
    await stabilized;
    await frames(4);
    return el;
  };

  const container = (el: Renderer) =>
    (el as unknown as HTMLElement).shadowRoot!.querySelector('#container') as HTMLElement;
  const doc = (el: Renderer) => el.getContents()[0]!.doc;

  /** Where an element sits on screen: its box in the host's coordinates. */
  const screenRect = (el: Renderer, id: string) => {
    const d = el.getContents().find(({ doc }) => doc.getElementById(id))!.doc;
    const frame = (d.defaultView!.frameElement as HTMLElement).getBoundingClientRect();
    const r = d.getElementById(id)!.getBoundingClientRect();
    return {
      left: frame.left + r.left,
      right: frame.left + r.right,
      top: frame.top + r.top,
      bottom: frame.top + r.bottom,
    };
  };

  /** Which half of the spread on screen an element starts on. */
  const sideOf = (el: Renderer, id: string) => {
    const c = container(el).getBoundingClientRect();
    const { left, right } = screenRect(el, id);
    if (right <= c.left || left >= c.right) return 'off-screen';
    return right > c.left + c.width / 2 ? 'right' : 'left';
  };

  it('puts the second page of a vertical-rl book to the left of the first', async () => {
    const el = await open(['a', 'b', 'c', 'd', 'e'].map(page).join(''));
    expect(el.columnCount).toBe(2);
    expect(sideOf(el, 'a')).toBe('right');
    expect(sideOf(el, 'b')).toBe('left');
    expect(sideOf(el, 'c')).toBe('off-screen');
    await el.next();
    await frames(4);
    expect(sideOf(el, 'c')).toBe('right');
    expect(sideOf(el, 'd')).toBe('left');
  });

  it('keeps every line whole on one page of the spread', async () => {
    const el = await open(TEXT);
    const d = doc(el);
    const root = d.documentElement.getBoundingClientRect();
    const page = container(el).getBoundingClientRect().width / 2;
    const range = d.createRange();
    range.selectNodeContents(d.body);
    const lines = [...range.getClientRects()].filter((r) => r.width > 0);
    expect(lines.length).toBeGreaterThan(40);
    // pages run right to left from the root's right edge
    const pagesOf = (r: DOMRect): [number, number] => [
      Math.floor((root.right - r.right) / page + 0.001),
      Math.floor((root.right - r.left) / page - 0.001),
    ];
    const straddling = lines.filter((r) => {
      const [first, last] = pagesOf(r);
      return first !== last;
    });
    expect(straddling).toEqual([]);
    // and none is pushed below the page onto a page further down
    expect(lines.filter((r) => r.bottom > 600)).toEqual([]);
    expect(Math.max(...lines.map((r) => pagesOf(r)[0]))).toBeGreaterThanOrEqual(4);
  });

  it('turns a whole spread at a time', async () => {
    const el = await open(TEXT);
    const box = container(el);
    // the paragraph on the left page of the second spread
    const d = doc(el);
    const root = d.documentElement.getBoundingClientRect();
    const page = box.getBoundingClientRect().width / 2;
    const onPage = (n: number) =>
      [...d.body.children].find(
        (p) => Math.floor((root.right - p.getBoundingClientRect().right) / page + 0.001) === n,
      )?.id;
    const third = onPage(2);
    expect(third, 'a paragraph starts the third page, left of the spread').toBeDefined();
    expect(sideOf(el, third as string)).toBe('off-screen');
    await el.next();
    await frames(4);
    expect(sideOf(el, third as string)).toBe('right');
    expect(box.scrollTop).toBe(0);
  });

  it('counts the page a float was pushed onto', async () => {
    // Kusamakura's cover: the portrait doesn't fit what is left of the first
    // page, so it starts the second one, and the text after it stays behind
    const el = await open(
      `<div style="width: calc(var(--available-width) * 1px - 100px)">a</div>` +
        `<div><img id="float" style="float: left; width: 200px; height: 200px" src="${IMG}"/>` +
        `<p>${LINE}</p></div>`,
    );
    const d = doc(el);
    const frame = d.defaultView!.frameElement!.getBoundingClientRect();
    const r = d.getElementById('float')!.getBoundingClientRect();
    expect(sideOf(el, 'float')).toBe('left');
    // inside its frame, not cut off past its edge
    expect(r.left).toBeGreaterThanOrEqual(0);
    expect(r.right).toBeLessThanOrEqual(frame.width);
  });

  it("doesn't add a blank spread for an empty paragraph pushed past the last line", async () => {
    // it leaves a fragment with no width on the next page, as the float does
    const el = await open(
      `${page('a')}<div style="width: calc(var(--available-width) * 1px - 6px)">b</div><p></p>`,
    );
    const frame = doc(el).defaultView!.frameElement!.getBoundingClientRect();
    expect(frame.width).toBe(container(el).getBoundingClientRect().width);
  });

  it('magnifies the left page of the spread', async () => {
    const el = await open(TEXT);
    const d = doc(el);
    const p = [...d.body.children].find((x) => sideOf(el, x.id) === 'left')!;
    const frame = d.defaultView!.frameElement!.getBoundingClientRect();
    const r = p.getBoundingClientRect();
    (el as unknown as { showLoupe: (x: number, y: number, o: object) => void }).showLoupe(
      frame.left + r.right - 10,
      frame.top + r.top + 40,
      { isVertical: true, color: 'red', gap: 10, margin: 10, radius: 50, magnification: 1.5 },
    );
    // the loupe draws a clone of the document; the point under the finger
    // must sit in its middle, and the clone must not clip its other pages
    const loupe = d.documentElement.lastElementChild!;
    const wrapper = loupe.firstElementChild!.firstElementChild!;
    const clone = wrapper.querySelector(`#${p.id}`)!.getBoundingClientRect();
    const box = loupe.getBoundingClientRect();
    expect(Math.abs(clone.right - 10 * 1.5 - (box.left + box.width / 2))).toBeLessThan(5);
    expect(Math.abs(clone.top + 40 * 1.5 - (box.top + box.height / 2))).toBeLessThan(5);
    expect(getComputedStyle(wrapper).overflow).toBe('visible');
  });

  it('keeps every page of a long chapter on the page grid', async () => {
    // half of 1001px is no whole number of pixels
    const el = await open(TEXT + TEXT, { width: 1001 });
    const d = doc(el);
    const root = d.documentElement.getBoundingClientRect();
    const page = container(el).getBoundingClientRect().width / 2;
    const range = d.createRange();
    range.selectNodeContents(d.body);
    // how far each page's first line sits from the page's right edge
    const starts = new Map<number, number>();
    for (const r of range.getClientRects()) {
      if (!r.width) continue;
      const k = Math.floor((root.right - r.right) / page + 0.001);
      const offset = root.right - k * page - r.right;
      starts.set(k, Math.min(starts.get(k) ?? Infinity, offset));
    }
    // the first page also holds the first paragraph's margin
    starts.delete(0);
    expect(starts.size).toBeGreaterThan(10);
    const offsets = [...starts.values()];
    expect(Math.max(...offsets) - Math.min(...offsets)).toBeLessThan(1);
  });

  it("doesn't add pages for an image moved off the page", async () => {
    const el = await open(
      `${page('a')}<div style="position: relative; overflow: hidden">` +
        `<img style="position: absolute; left: -5000px; width: 10px; height: 10px" src="${IMG}"/></div>`,
    );
    const frame = doc(el).defaultView!.frameElement!.getBoundingClientRect();
    expect(frame.width).toBeLessThanOrEqual(container(el).getBoundingClientRect().width);
  });

  /** The space above and below an image, within the page's margins. */
  const roomAround = (el: Renderer) => {
    const d = doc(el);
    const { paddingTop, paddingBottom } = getComputedStyle(d.documentElement);
    const { top, bottom } = d.getElementById('img')!.getBoundingClientRect();
    const { clientHeight } = d.documentElement;
    return [top - parseFloat(paddingTop), clientHeight - parseFloat(paddingBottom) - bottom];
  };

  // An image was capped at the whole page height, so whatever its box put above
  // it pushed its end past the page (readest#9390)
  it.each([
    ['a figure', `<figure>${PLATE}</figure>`, 40],
    ['a figure after text', `${TEXT}<figure>${PLATE}</figure>`, 40],
    ['nested boxes', `<div style="padding: 1em"><figure>${PLATE}</figure></div>`, 56],
    [
      'a frame',
      `<div style="border: 4px solid; padding: 10px; box-sizing: border-box">${PLATE}</div>`,
      14,
    ],
    ['its own margin', `<div>${PLATE.replace('<img ', '<img style="margin: 1em" ')}</div>`, 16],
    [
      'an inline box',
      `<div><span style="display: inline-block; margin: 1em">${PLATE}</span></div>`,
      16,
    ],
  ])('keeps a page-tall illustration in %s on its page', async (_, body, space) => {
    const el = await open(body, { styles: READER_STYLES });
    expect(el.columnCount).toBe(2);
    const [above, below] = roomAround(el);
    expect(above).toBeCloseTo(space, 0);
    expect(below).toBeCloseTo(space, 0);
  });

  it('gives a page-tall illustration with nothing around it the whole page', async () => {
    const el = await open(`<div>${PLATE}</div>`, { styles: READER_STYLES });
    const [above, below] = roomAround(el);
    expect(above).toBeCloseTo(0, 0);
    expect(below).toBeCloseTo(0, 0);
  });

  it('leaves an image that fits its page at its own size', async () => {
    const cell = `<table><tr><td>${picture(200, 300)}</td><td>${LINE.repeat(4)}</td></tr></table>`;
    const el = await open(cell, { styles: READER_STYLES });
    const { width, height } = doc(el).getElementById('img')!.getBoundingClientRect();
    expect([width, height]).toEqual([200, 300]);
  });

  it('fits an illustration again after a restyle grows the space around it', async () => {
    const el = await open(`<figure>${PLATE}</figure>`, { styles: READER_STYLES });
    for (const margin of [80, 0, 60]) {
      el.setStyles?.(`${READER_STYLES} figure { margin: ${margin}px !important; }`);
      await doc(el).fonts.ready;
      await frames(10);
      const [above, below] = roomAround(el);
      expect(above).toBeCloseTo(margin, 0);
      expect(below).toBeCloseTo(margin, 0);
    }
  });

  it('stacks the pages of a vertical-rl book whose spine pages left to right', async () => {
    // its pages can't run left to right side by side, so they stack as before
    const el = await open(TEXT, { dir: 'ltr' });
    expect(container(el).classList.contains('vertical'), 'pages stack down').toBe(true);
    await el.next();
    await frames(4);
    const c = container(el).getBoundingClientRect();
    const shown = [...doc(el).body.children].filter((p) => {
      const r = screenRect(el, p.id);
      return r.right > c.left && r.left < c.right && r.bottom > c.top && r.top < c.bottom;
    });
    expect(shown.length).toBeGreaterThan(0);
  });

  it('keeps Maximum Column Width on the width of each page', async () => {
    // a vertical book's column width is its block size
    const el = await open(TEXT, { attrs: { 'max-block-size': '300px' } });
    const c = container(el).getBoundingClientRect();
    expect(c.width).toBeLessThanOrEqual(600);
    expect(c.height).toBeGreaterThan(400);
  });

  it('drops the spread layout when the flow turns to scrolled', async () => {
    const el = await open(TEXT);
    (el as unknown as HTMLElement).setAttribute('flow', 'scrolled');
    await frames(8);
    const style = doc(el).documentElement.style;
    const left = ['column-height', 'column-wrap', 'row-gap', '-webkit-column-axis'].filter((n) =>
      style.getPropertyValue(n),
    );
    expect(left, 'spread styles left on the root').toEqual([]);
  });

  it('shows the next section beside a short one after a turn to portrait and back', async () => {
    const el = await open(page('a'), { more: [TEXT] });
    // The fill loads the next section after the first page is shown
    await vi.waitFor(() => expect(sideOf(el, 'p0')).toBe('left'));
    const host = el as unknown as HTMLElement;
    for (const [width, height] of [
      [600, 1000],
      [1000, 600],
    ]) {
      Object.assign(host.style, { width: `${width}px`, height: `${height}px` });
      await frames(8);
    }
    await new Promise((r) => setTimeout(r, 500));
    const loaded = el.getContents().some(({ doc }) => doc.getElementById('p0'));
    expect(loaded, 'the next section is still loaded').toBe(true);
    expect(sideOf(el, 'a')).toBe('right');
    expect(sideOf(el, 'p0')).toBe('left');
  });

  it('stacks the pages of a portrait host as before', async () => {
    const el = await open(TEXT, { width: 600, height: 1000 });
    expect(container(el).classList.contains('vertical')).toBe(true);
    const { top } = screenRect(el, 'p39');
    expect(top).toBeGreaterThan(1000);
  });

  it('keeps one wide page with a single column', async () => {
    const el = await open(TEXT, { columns: 1 });
    expect(el.columnCount).toBe(1);
    expect(container(el).classList.contains('vertical')).toBe(true);
  });

  it('keeps the page on show when the host turns to portrait and back', async () => {
    const el = await open(TEXT);
    await el.next();
    await el.next();
    await frames(4);
    const shown = [...doc(el).body.children].find((p) => sideOf(el, p.id) === 'right')!.id;
    const host = el as unknown as HTMLElement;
    for (const [width, height] of [
      [600, 1000],
      [1000, 600],
    ]) {
      Object.assign(host.style, { width: `${width}px`, height: `${height}px` });
      await frames(8);
      const c = container(el).getBoundingClientRect();
      const r = screenRect(el, shown);
      expect(r.right > c.left && r.left < c.right && r.top < c.bottom && r.bottom > c.top).toBe(
        true,
      );
    }
  });
});
