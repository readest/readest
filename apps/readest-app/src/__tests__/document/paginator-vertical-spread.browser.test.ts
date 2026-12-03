import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';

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

  const open = async (body: string, { width = 1000, height = 600, columns = 2 } = {}) => {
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
    el.open({ dir: 'rtl', sections: [makeSection(body)] } as unknown as BookDoc);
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
    const d = doc(el);
    const frame = (d.defaultView!.frameElement as HTMLElement).getBoundingClientRect();
    const r = d.getElementById(id)!.getBoundingClientRect();
    return { left: frame.left + r.left, right: frame.left + r.right, top: frame.top + r.top };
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
    const img = `data:image/svg+xml,${encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"/>',
    )}`;
    const el = await open(
      `<div style="width: calc(var(--available-width) * 1px - 100px)">a</div>` +
        `<div><img id="float" style="float: left; width: 200px; height: 200px" src="${img}"/>` +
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
      expect(r.right > c.left && r.left < c.right && r.top < c.bottom).toBe(true);
    }
  });
});
