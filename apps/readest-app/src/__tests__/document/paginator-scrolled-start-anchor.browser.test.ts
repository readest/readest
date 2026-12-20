import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Renderer } from '@/types/view';

// readest#9125: closing a book while at the very start and reopening it in
// scrolled mode clipped the first line. The scrolled-mode mapper shifts rects
// by the top margin, so at scrollTop 0 the first line maps left of the start
// boundary and getVisibleRange() anchors the range on the second line.
// Reopening on that saved anchor then scrolls the first line partly out of
// view. At the very start the range has to begin at the first visible text.

let paginator: Renderer | null = null;
const urls: string[] = [];
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const container = () => paginator!.shadowRoot!.getElementById('container')!;

const settle = async () => {
  const owner = paginator;
  let last = '';
  for (let stable = 0, start = Date.now(); stable < 5; ) {
    await pause(100);
    if (paginator !== owner) throw new Error('the paginator was replaced while settling');
    if (Date.now() - start > 10000) throw new Error(`mounted sections never settled: ${last}`);
    const now = paginator!
      .getContents()
      .map((c) => c.index)
      .join();
    stable = now === last && container().style.opacity !== '0' ? stable + 1 : 0;
    last = now;
  }
};

const makeHtml = () => {
  // Continuous CJK text wraps without spaces, so the first line break does not
  // depend on where a trailing space happens to hang.
  const longText = '排版锚点验证行首内容'.repeat(80);
  return `<!doctype html><html><head><style>html,body{margin:0}p{margin:0;line-height:24px;font-size:16px;width:600px}</style></head><body><main><p id="first">${longText}</p>${'<p>more text here.</p>'.repeat(40)}</main></body></html>`;
};

const createPaginator = () => {
  const html = makeHtml();
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  urls.push(url);
  const el = document.createElement('foliate-paginator') as Renderer;
  Object.assign(el.style, {
    width: '800px',
    height: '600px',
    position: 'absolute',
    top: '0',
    left: '0',
  });
  for (const side of ['top', 'right', 'bottom', 'left']) el.setAttribute(`margin-${side}`, '16px');
  el.setAttribute('flow', 'scrolled');
  document.body.append(el);
  el.open({
    dir: 'ltr',
    sections: [{ id: 'chapter-0', linear: 'yes', size: html.length, load: async () => url }],
  } as unknown as Parameters<Renderer['open']>[0]);
  return el;
};

const teardown = () => {
  try {
    paginator?.destroy();
    paginator?.remove();
  } catch {
    /* teardown */
  }
  paginator = null;
  urls.splice(0).forEach(URL.revokeObjectURL);
};

beforeAll(async () => {
  await import('foliate-js/paginator.js');
});
afterEach(() => teardown());

describe('scrolled-mode anchor at the very start of a book (browser)', () => {
  it('anchors on the first line and reopening on that anchor keeps it in view', async () => {
    paginator = createPaginator();
    const relocates: { range: Range }[] = [];
    paginator.addEventListener('relocate', ((e: CustomEvent) => {
      relocates.push(e.detail);
    }) as EventListener);
    await paginator.goTo({ index: 0, anchor: 0 } as unknown as Parameters<Renderer['goTo']>[0]);
    await settle();

    // A scroll event at scrollTop 0 emits the scroll relocate for the start.
    const first = container();
    first.scrollTop = 0;
    first.dispatchEvent(new Event('scroll'));
    await pause(400);

    expect(first.scrollTop).toBe(0);
    const detail = relocates[relocates.length - 1];
    const range = detail?.range as Range;
    const doc = range.startContainer.ownerDocument as Document;
    const firstParagraph = doc.getElementById('first')!;
    expect(range.startContainer, 'start container is the first line text').toBe(
      firstParagraph.firstChild,
    );
    expect(range.startOffset, 'start offset is the beginning of the first line').toBe(0);

    const savedOffset = range.startOffset;

    teardown();

    // Reopen at the saved anchor the way a saved CFI restores it.
    paginator = createPaginator();
    await paginator.goTo({ index: 0, anchor: 0 } as unknown as Parameters<Renderer['goTo']>[0]);
    await settle();
    const doc2 = paginator.getContents()[0]!.doc as Document;
    const first2 = doc2.getElementById('first')!;
    const node2 = first2.firstChild as Text;
    const restored = doc2.createRange();
    restored.setStart(node2, Math.min(savedOffset, node2.length));
    restored.collapse(true);
    await paginator.scrollToAnchor!(restored);
    await pause(300);

    const c2 = container();
    const firstTop =
      first2.getBoundingClientRect().top +
      (first2.ownerDocument.defaultView!.frameElement as HTMLElement).getBoundingClientRect().top -
      c2.getBoundingClientRect().top;
    expect(firstTop, 'first line top is not scrolled above the viewport').toBeGreaterThanOrEqual(0);
    expect(c2.scrollTop, 'reopening at the start lands at scrollTop 0').toBe(0);
  });
});
