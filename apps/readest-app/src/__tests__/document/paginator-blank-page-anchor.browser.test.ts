import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';

// A page with no text and no whole element on it, such as a page inside a
// tall block or the sliver a block a hair wider than the page leaves at the
// end of a section, has no range to hold. A late reflow of the section (an
// image or a font that loads after the turn) re-anchors the page, and must
// keep the reader on it, not take them to the section's first page (#8764).

const makeSection = (body: string, writingMode: string) => {
  const html = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><style>html { writing-mode: ${writingMode}; }</style></head>
  <body>${body}</body>
</html>`;
  const src = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
  return { load: () => src, unload: () => {}, size: html.length, linear: 'yes' };
};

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

const waitForFillComplete = async (el: Renderer, timeout = 10000) => {
  const start = Date.now();
  let lastCount = -1;
  let stableFor = 0;
  while (Date.now() - start < timeout) {
    const count = el.getContents().length;
    if (count === lastCount) {
      stableFor += 50;
      if (stableFor >= 300) return;
    } else {
      stableFor = 0;
      lastCount = count;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
};

describe('A page with nothing to anchor on', () => {
  let paginator: Renderer;

  beforeAll(async () => {
    await import('foliate-js/paginator.js');
  });

  afterEach(() => {
    paginator?.destroy();
    paginator?.remove();
  });

  // A pixel leaves the layout as it was; a page more makes the section expand and re-anchor.
  it.each([
    ['a pixel', 'horizontal-tb', 'height'],
    ['a pixel', 'vertical-rl', 'width'],
    ['a page', 'horizontal-tb', 'height'],
    ['a page', 'vertical-rl', 'width'],
  ])('stays on it when its section grows by %s (%s)', async (growth, writingMode, side) => {
    // Three pages of an empty block between two lines of text
    const blank = `<p>start</p><div style="${side}: calc(var(--available-${side}) * 3px)"></div><p>end</p>`;
    const book = {
      dir: 'ltr',
      sections: [makeSection(blank, writingMode), makeSection('<p>next</p>', writingMode)],
    } as unknown as BookDoc;
    paginator = document.createElement('foliate-paginator') as Renderer;
    Object.assign(paginator.style, { width: '800px', height: '600px', position: 'absolute' });
    document.body.appendChild(paginator);
    paginator.setAttribute('max-column-count', '1');
    paginator.open(book);
    const stabilized = waitForStabilized(paginator);
    await paginator.goTo({ index: 0, anchor: 0 });
    await stabilized;
    await waitForFillComplete(paginator);

    await paginator.next();
    expect(paginator.primaryIndex).toBe(0);
    expect(paginator.page).toBe(1);

    // The section grows, as when an image or a font loads late
    const { doc } = paginator.getContents().find((c) => c.index === 0)!;
    const pages = paginator.pages;
    if (growth === 'a pixel') {
      doc.body.style.paddingBlockEnd = '1px';
    } else {
      // Appending after the last paragraph falls outside the range the paginator measures.
      doc.body
        .querySelector('div')!
        .style.setProperty(side, `calc(var(--available-${side}) * 4px)`);
    }
    await new Promise((r) => setTimeout(r, 500));

    if (growth === 'a page') expect(paginator.pages).toBeGreaterThan(pages);
    expect(paginator.primaryIndex).toBe(0);
    expect(paginator.page).toBe(1);
  });
});
