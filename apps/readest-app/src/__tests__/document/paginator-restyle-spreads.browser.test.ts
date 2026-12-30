import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';

// In a two-page spread, a section loaded in front of the page read ends on the
// side of a spread the text after it starts on. With a new font size or page
// size the sections have other numbers of pages, but each kept its side, so
// blank pages stayed between chapters until the book was reopened
// (readest#8783).

const LAYOUTS = {
  ltr: { dir: 'ltr', writingMode: 'horizontal-tb' },
  rtl: { dir: 'rtl', writingMode: 'horizontal-tb' },
  // in a landscape spread, pages run right to left as in a right-to-left book
  'vertical-rl': { dir: 'rtl', writingMode: 'vertical-rl' },
} as const;
type Layout = (typeof LAYOUTS)[keyof typeof LAYOUTS];

const fontSize = (px: number) => `html, body { font-size: ${px}px !important; }`;

// How many blocks each chapter has. A page takes 2 of them at 20px, 3 at 16px
// and 4 at 12px.
const CHAPTERS = [2, 5, 6, 5, 3, 9, 5, 12, 5, 20];
const chapter = (index: number, { dir, writingMode }: Layout, css: string) => {
  const blocks = Array.from(
    { length: CHAPTERS[index]! },
    (_, i) => `<div id="c${index}-${i}">Chapter ${index}, block ${i}</div>`,
  ).join('');
  const html = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" dir="${dir}">
  <head><style>
    html { writing-mode: ${writingMode}; }
    body { font: 16px/1.5 serif; margin: 0; }
    div { block-size: 10em; break-inside: avoid; }
    ${css}
  </style></head>
  <body>${blocks}</body>
</html>`;
  const src = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
  return { load: () => src, unload: () => {}, size: html.length };
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Options = { size: number; layout?: Layout; width?: number; css?: string; cover?: string };

describe('paginator pairs the pages of the chapters after a new layout (browser)', () => {
  let paginator: Renderer | null = null;

  beforeAll(async () => {
    await import('foliate-js/paginator.js');
  }, 30000);

  const close = () => {
    paginator?.destroy();
    paginator?.remove();
    paginator = null;
  };
  afterEach(close);

  // Opens the book at a block, as at a saved place, with two chapters before it
  const open = async (
    at: string,
    { size, layout = LAYOUTS.ltr, width = 1000, css = '', cover = '' }: Options,
  ) => {
    close();
    const el = document.createElement('foliate-paginator') as Renderer;
    Object.assign(el.style, { width: `${width}px`, height: '500px', display: 'block' });
    document.body.append(el);
    paginator = el;
    for (const side of ['top', 'right', 'bottom', 'left']) el.setAttribute(`margin-${side}`, '0px');
    el.setAttribute('gap', '0%');
    el.setAttribute('max-inline-size', '720px');
    el.setAttribute('max-block-size', '1440px');
    el.setAttribute('max-column-count', '2');
    el.setStyles!(fontSize(size));
    el.open({
      dir: layout.dir,
      sections: CHAPTERS.map((_, i) => ({
        ...chapter(i, layout, css),
        pageSpread: i ? '' : cover,
      })),
    } as unknown as BookDoc);
    const index = Number(at.slice(1).split('-')[0]);
    await el.goTo({
      index,
      anchor: (doc) => {
        const range = doc.createRange();
        range.selectNodeContents(doc.getElementById(at)!);
        return range;
      },
    });
    await vi.waitFor(() => expect([...strip(el).values()].flat()).toContain(`c${index - 2}-0`), {
      timeout: 5000,
    });
    await settle(el);
    return el;
  };

  // The blocks on each page of the strip, by the page's place in reading order
  // from the spread on screen (0 its first page, 1 its second)
  const strip = (el: Renderer) => {
    const box = el.shadowRoot!.querySelector('#container')!;
    const { left, right, width } = box.getBoundingClientRect();
    const rtl = getComputedStyle(box).direction === 'rtl';
    const pages = new Map<number, string[]>();
    for (const { doc } of el.getContents()) {
      const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
      for (const block of doc.querySelectorAll('div')) {
        const rect = block.getBoundingClientRect();
        const offset = rtl ? right - (frame.left + rect.right) : frame.left + rect.left - left;
        const page = Math.floor((offset / width) * el.columnCount! + 0.01);
        pages.set(page, [...(pages.get(page) ?? []), block.id]);
      }
    }
    return pages;
  };
  const spread = (el: Renderer) => {
    const pages = strip(el);
    return Array.from({ length: el.columnCount! }, (_, i) => pages.get(i)?.join(' ') ?? '');
  };
  // Until the chapters loaded and their pages stay as they are
  const settle = async (el: Renderer) => {
    let before = '';
    for (;;) {
      const now = JSON.stringify([...strip(el)]);
      if (now === before) return;
      before = now;
      await sleep(50);
    }
  };
  // Which pages between the first and the last text are blank
  const blanks = (el: Renderer) => {
    const pages = strip(el);
    const [first, last] = [Math.min(...pages.keys()), Math.max(...pages.keys())];
    return Array.from({ length: last - first }, (_, i) => first + i).filter((i) => !pages.has(i));
  };

  // Turns to the book's last page or its first, or on to a block
  const turn = async (el: Renderer, dir: 'next' | 'prev', to?: string) => {
    const spreads = [spread(el)];
    while (
      !(dir === 'next' ? el.atEnd : el.atStart) &&
      !spread(el).join(' ').split(' ').includes(to!)
    ) {
      await el[dir]();
      await settle(el);
      spreads.push(spread(el));
      if (spreads.length > 40) throw new Error(`no end: ${JSON.stringify(spreads)}`);
    }
    return spreads;
  };

  const restyle = async (el: Renderer, size: number) => {
    el.setStyles!(fontSize(size));
    await settle(el);
  };

  it.each([
    'next',
    'prev',
  ] as const)('shows the spreads of a freshly opened book (%s)', async (dir) => {
    const el = await open('c8-0', { size: 20 });
    expect(el.columnCount).toBe(2);
    await turn(el, 'prev', 'c4-0');
    expect(spread(el)).toEqual(['c4-0 c4-1', 'c4-2']);
    await restyle(el, 16);
    const spreads = await turn(el, dir);
    expect(spreads[0]![0]).toBe('c4-0 c4-1 c4-2');
    const fresh = await open('c4-0', { size: 16 });
    expect(spreads).toEqual(await turn(fresh, dir));
  }, 30000);

  // Its pages pair up from its start, as the first text of the book
  it.each([
    ['the first chapter', '', 'c0-0'],
    ['the chapter after a centred cover', 'center', 'c1-2'],
  ])(
    'keeps the text read on screen in %s',
    async (_, cover, read) => {
      const el = await open('c4-0', { size: 20, cover });
      await turn(el, 'prev', read);
      for (const size of [16, 20, 12, 10, 14, 24]) {
        await restyle(el, size);
        expect(spread(el).join(' ').split(' '), `${size}px`).toContain(read);
        expect(
          blanks(el).filter((page) => page > 0),
          `${size}px`,
        ).toEqual([]);
      }
    },
    30000,
  );

  // It keeps the sides of a spread it starts on, and is padded after its end
  it('goes on from a chapter with a page break in it', async () => {
    const css = '#c5-4, #c2-3 { break-before: column; }';
    const el = await open('c8-0', { size: 20, css });
    await turn(el, 'prev', 'c4-0');
    expect(spread(el)[0]).toBe('c4-0 c4-1');
    await restyle(el, 16);
    const pages = strip(el);
    const fresh = await open('c4-0', { size: 16, css });
    for (const [page, blocks] of strip(fresh)) expect(pages.get(page)).toEqual(blocks);
  }, 30000);

  it.each(Object.entries(LAYOUTS))(
    'starts the spread with the text read, with no blank page between chapters, at each font size (%s)',
    async (_, layout) => {
      const el = await open('c8-2', { size: 20, layout });
      await turn(el, 'prev', 'c5-4');
      const before = spread(el);
      expect(before).toEqual(['c5-2 c5-3', 'c5-4 c5-5']);
      for (const size of [16, 12, 10, 14, 24, 18]) {
        await restyle(el, size);
        expect(spread(el)[0]!.split(' '), `${size}px`).toContain('c5-2');
        expect(blanks(el), `${size}px`).toEqual([]);
      }
      await restyle(el, 20);
      expect(spread(el)).toEqual(before);
    },
    30000,
  );

  it('leaves no blank page between chapters when one page becomes two', async () => {
    const el = await open('c8-0', { size: 16, width: 700 });
    expect(el.columnCount).toBe(1);
    await turn(el, 'prev', 'c5-0');
    el.style.width = '1000px';
    await vi.waitFor(() => expect(el.columnCount).toBe(2));
    await settle(el);
    expect(spread(el)).toEqual(['c5-0 c5-1 c5-2', 'c5-3 c5-4 c5-5']);
    expect(blanks(el)).toEqual([]);
  }, 30000);

  it.each([
    ['a jump', 'ltr', 'c8-0'],
    ['paging back', 'vertical-rl', 'c5-3'],
  ] as const)(
    'starts the spread with the text read, with no blank page between chapters, at each page width after %s',
    async (_, layout, read) => {
      const el = await open('c8-2', { size: 16, layout: LAYOUTS[layout] });
      await turn(el, 'prev', read);
      await sleep(500); // the chapters that load in front move the strip, not the place
      for (const width of [900, 1200, 800, 1000, 1400]) {
        const laidOut = new Promise((resolve) =>
          el.addEventListener('stabilized', resolve, { once: true }),
        );
        el.style.width = `${width}px`;
        await laidOut;
        await settle(el);
        expect(spread(el)[0]!.split(' '), `${width}px`).toContain(read);
        expect(blanks(el), `${width}px`).toEqual([]);
      }
    },
    30000,
  );

  // By a font that loads late, say: nothing tells the paginator
  it.each([
    ['before the page', 'c7-0', 'c7-0'],
    ['before the page and after it', 'c8-0', 'c5-0'],
  ])(
    'leaves no blank page between chapters that reflow %s',
    async (_, opened, read) => {
      const el = await open(opened, { size: 20 });
      await turn(el, 'prev', read);
      for (const { doc } of el.getContents()) {
        const style = doc.createElement('style');
        style.textContent = 'div { block-size: 8em; }';
        doc.head.append(style);
      }
      await settle(el);
      expect(spread(el)[0]!.split(' ')).toContain(read);
      expect(blanks(el)).toEqual([]);
    },
    30000,
  );

  it('leaves the pages as they are when the new style changes none of them', async () => {
    const el = await open('c8-0', { size: 20 });
    await turn(el, 'prev', 'c4-0');
    const before = [...strip(el)];
    el.setStyles!(`${fontSize(20)} body { color: gray; }`);
    await settle(el);
    expect([...strip(el)]).toEqual(before);
  }, 30000);
});
