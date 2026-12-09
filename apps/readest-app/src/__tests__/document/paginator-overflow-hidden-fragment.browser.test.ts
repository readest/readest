import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { DocumentLoader } from '@/libs/document';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';

// readest/readest#8528: the book styles `blockquote { overflow: hidden }`,
// most likely to contain a floated figure. A box that clips its overflow is a
// scroll container, and a scroll container never breaks across columns, so a
// quote taller than the page sits whole in one column and its end runs off
// the bottom of the page, out of reach. The fixture's quote holds a floated
// figure and ten long paragraphs, and ends with #tail.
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

  const openRepro = async () => {
    paginator = document.createElement('foliate-paginator') as Renderer;
    Object.assign(paginator.style, {
      width: '800px',
      height: '600px',
      position: 'absolute',
      left: '0',
      top: '0',
    });
    document.body.appendChild(paginator);
    paginator.open(reproBook);
    const stabilized = waitForStabilized(paginator);
    await paginator.goTo({ index: 0 });
    await stabilized;
    // allow font-driven relayout to settle
    await new Promise((r) => setTimeout(r, 300));
    const content = paginator.getContents().find((c) => c.index === 0);
    expect(content).toBeDefined();
    return content!.doc;
  };

  it('breaks a quote taller than the page across pages so its end is reachable', async () => {
    const doc = await openRepro();
    const root = doc.documentElement;
    const rootRect = root.getBoundingClientRect();

    // Nothing runs off the bottom of the page.
    expect(root.scrollHeight).toBeLessThanOrEqual(root.clientHeight + 2);

    // The quote's last paragraph sits in a later column, inside the page.
    const tail = doc.getElementById('tail')!;
    const tailRect = tail.getBoundingClientRect();
    expect(tailRect.left - rootRect.left).toBeGreaterThan(0);
    expect(tailRect.bottom - rootRect.top).toBeLessThanOrEqual(root.clientHeight);
  });

  it('keeps the quote clipping and containing its own margins', async () => {
    const doc = await openRepro();
    const quote = doc.querySelector('blockquote')!;
    // clip in Chromium; WebKit breaks a hidden box itself, so it stays hidden
    expect(['clip', 'hidden']).toContain(doc.defaultView!.getComputedStyle(quote).overflow);

    // overflow:hidden made the quote its own formatting context, so its first
    // paragraph's margin stays inside it instead of collapsing through its top.
    const first = quote.querySelector('p')!;
    const marginTop = parseFloat(doc.defaultView!.getComputedStyle(first).marginTop);
    expect(marginTop).toBeGreaterThan(0);
    // The quote, and maybe the paragraph, now span columns; compare the
    // paragraph's first part with the quote's part in the same column.
    const firstRect = first.getClientRects()[0]!;
    const part = [...quote.getClientRects()].find(
      (r) => r.left <= firstRect.left && firstRect.left < r.right,
    )!;
    const gap = firstRect.top - part.top;
    expect(gap).toBeCloseTo(marginTop, 0);
  });

  it('leaves a clipping box that fits on a page alone', async () => {
    const doc = await openRepro();
    const note = doc.querySelector('.note')!;
    expect(doc.defaultView!.getComputedStyle(note).overflow).toBe('hidden');
  });
});
