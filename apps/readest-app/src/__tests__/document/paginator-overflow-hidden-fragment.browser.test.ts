import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { DocumentLoader } from '@/libs/document';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';

// readest/readest#8528: the book styles `blockquote { overflow: hidden }`,
// most likely to contain a floated figure. A box that clips its overflow is a
// scroll container, and a scroll container never breaks across columns, so a
// quote taller than the page sits whole in one column and its end runs off
// the bottom of the page, out of reach. Chapter 1 holds such a quote (ending
// with #tail) and a list item styled the same way (ending with #item-tail),
// each with a floated figure and ten long paragraphs. Chapter 2 holds only a
// cover wrapper the book sized to the viewport, `height: 100vh`, which is
// taller than the page inside its margins but has nothing past the page.
const REPRO_URL = new URL(
  '../fixtures/data/repro-8528-overflow-hidden-blockquote.epub',
  import.meta.url,
).href;

const loadEPUB = async (url: string) => {
  const resp = await fetch(url);
  const buffer = await resp.arrayBuffer();
  const name = url.split('/').pop() ?? 'book.epub';
  const file = new File([buffer], name, { type: 'application/epub+zip' });
  const loader = new DocumentLoader(file);
  const { book } = await loader.open();
  return book;
};

const waitForStabilized = (el: HTMLElement, timeout = 5000) =>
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

// The page's top and bottom margins, so the page's content box (520px) is
// shorter than the 600px viewport.
const MARGIN = 40;

let reproBook: BookDoc;

describe('Paginator over-tall overflow:hidden box (browser)', () => {
  let paginator: Renderer;

  beforeAll(async () => {
    reproBook = await loadEPUB(REPRO_URL);
    await import('foliate-js/paginator.js');
  }, 30000);

  afterEach(async () => {
    if (paginator) {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      try {
        paginator.destroy();
      } catch {
        /* iframe body may already be torn down */
      }
      paginator.remove();
    }
  });

  const openRepro = async (index = 0) => {
    paginator = document.createElement('foliate-paginator') as Renderer;
    Object.assign(paginator.style, {
      width: '800px',
      height: '600px',
      position: 'absolute',
      left: '0',
      top: '0',
    });
    paginator.setAttribute('margin-top', `${MARGIN}px`);
    paginator.setAttribute('margin-bottom', `${MARGIN}px`);
    document.body.appendChild(paginator);
    paginator.open(reproBook);
    const stabilized = waitForStabilized(paginator);
    await paginator.goTo({ index });
    await stabilized;
    // allow font-driven relayout to settle
    await new Promise((r) => setTimeout(r, 300));
    const content = paginator.getContents().find((c) => c.index === index);
    expect(content).toBeDefined();
    return content!.doc;
  };

  // overflow:hidden made the box its own formatting context, so its first
  // paragraph's margin stays inside it instead of collapsing through its top.
  const expectOwnMargins = (doc: Document, box: Element) => {
    const first = box.querySelector('p')!;
    const marginTop = parseFloat(doc.defaultView!.getComputedStyle(first).marginTop);
    expect(marginTop).toBeGreaterThan(0);
    // The box, and maybe the paragraph, span columns; compare the
    // paragraph's first part with the box's part in the same column.
    const firstRect = first.getClientRects()[0]!;
    const part = [...box.getClientRects()].find(
      (r) => r.left <= firstRect.left && firstRect.left < r.right,
    )!;
    expect(firstRect.top - part.top).toBeCloseTo(marginTop, 0);
  };

  it('breaks a quote and a list item taller than the page so their ends are reachable', async () => {
    const doc = await openRepro();
    const root = doc.documentElement;
    const rootRect = root.getBoundingClientRect();

    // Nothing runs off the bottom of the page.
    expect(root.scrollHeight).toBeLessThanOrEqual(root.clientHeight + 2);

    // Each box's last paragraph sits in a later column, inside the page.
    for (const id of ['tail', 'item-tail']) {
      const tailRect = doc.getElementById(id)!.getBoundingClientRect();
      expect(tailRect.left - rootRect.left).toBeGreaterThan(0);
      expect(tailRect.bottom - rootRect.top).toBeLessThanOrEqual(root.clientHeight - MARGIN);
    }
  });

  it('keeps the quote clipping and containing its own margins', async () => {
    const doc = await openRepro();
    const quote = doc.querySelector('blockquote')!;
    // clip in Chromium; WebKit breaks a hidden box itself, so it stays hidden
    expect(['clip', 'hidden']).toContain(doc.defaultView!.getComputedStyle(quote).overflow);
    expectOwnMargins(doc, quote);
  });

  it('keeps the list item a list item containing its own margins', async () => {
    const doc = await openRepro();
    const item = doc.querySelector('li')!;
    expect(doc.defaultView!.getComputedStyle(item).display).toContain('list-item');
    expectOwnMargins(doc, item);
  });

  it('leaves a clipping box that fits on a page alone', async () => {
    const doc = await openRepro();
    const note = doc.querySelector('.note')!;
    expect(doc.defaultView!.getComputedStyle(note).overflow).toBe('hidden');
  });

  it('keeps a box sized to the viewport on one page when nothing in it runs past the page', async () => {
    const doc = await openRepro(1);
    const cover = doc.querySelector('.cover')!;
    // 100vh is taller than the page inside its margins, so the box qualifies
    // by size alone; splitting it would add a page holding an empty strip.
    // (Chromium only: WebKit breaks a hidden box itself, so there it splits.)
    const parts = [...cover.getClientRects()];
    expect(parts.reduce((sum, r) => sum + r.height, 0)).toBeGreaterThan(600 - 2 * MARGIN);
    expect(parts).toHaveLength(1);
    expect(doc.defaultView!.getComputedStyle(cover).overflow).toBe('hidden');
  });
});

// A vertical book in a landscape spread pages across: its pages break along
// the horizontal axis, so a hidden quote wider than a page stays one box
// spanning several pages, and the text after it is laid over it.
describe('Paginator over-wide overflow:hidden box in a vertical spread (browser)', () => {
  let paginator: Renderer | null = null;

  beforeAll(async () => {
    await import('foliate-js/paginator.js');
  }, 30000);

  afterEach(async () => {
    if (paginator) {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      try {
        paginator.destroy();
      } catch {
        /* iframe body may already be torn down */
      }
      paginator.remove();
      paginator = null;
    }
  });

  const LINE = '吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。';

  it('breaks the quote across pages so the text after it follows it', async () => {
    const quote = Array.from({ length: 14 }, (_, i) => `<p>${i}. ${LINE.repeat(2)}</p>`).join('');
    const html = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="ja">
  <head><style>
    html { writing-mode: vertical-rl; }
    body { font: 20px/1.6 serif; }
    blockquote { margin: 1em 2em; overflow: hidden; }
  </style></head>
  <body><p>${LINE}</p><blockquote>${quote}<p id="tail">${LINE}</p></blockquote><p id="after">${LINE}</p></body>
</html>`;
    const src = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
    const section = { load: () => src, unload: () => {}, size: html.length };

    paginator = document.createElement('foliate-paginator') as Renderer;
    Object.assign(paginator.style, {
      width: '1000px',
      height: '600px',
      position: 'absolute',
      left: '0',
      top: '0',
    });
    document.body.appendChild(paginator);
    paginator.setAttribute('margin-left', '24px');
    paginator.setAttribute('margin-right', '24px');
    paginator.setAttribute('max-column-count', '2');
    paginator.open({ dir: 'rtl', sections: [section] } as unknown as BookDoc);
    const stabilized = waitForStabilized(paginator);
    await paginator.goTo({ index: 0 });
    await stabilized;
    await new Promise((r) => setTimeout(r, 300));
    expect(paginator.columnCount).toBe(2);

    const doc = paginator.getContents()[0]!.doc;
    // In vertical-rl the text after the quote sits to its left, clear of it.
    const tail = doc.getElementById('tail')!.getBoundingClientRect();
    const after = doc.getElementById('after')!.getBoundingClientRect();
    expect(after.right).toBeLessThanOrEqual(tail.left);
    expect(doc.querySelector('blockquote')!.getClientRects().length).toBeGreaterThan(1);
  });
});
