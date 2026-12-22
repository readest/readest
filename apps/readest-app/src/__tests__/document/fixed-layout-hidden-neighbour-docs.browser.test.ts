import { afterEach, expect, it } from 'vitest';

import 'foliate-js/fixed-layout.js';
import { getFixedLayoutDocs } from '@/app/reader/utils/fixedLayoutDocs';
import { withTrimmedPDFMargins } from '@/app/reader/utils/trimPDFMargins';
import { DocumentLoader } from '@/libs/document';
import { applyFixedlayoutStyles } from '@/utils/style';
import { DEFAULT_BOOK_STYLE, DEFAULT_VIEW_CONFIG } from '@/services/constants';
import type { ViewSettings } from '@/types/book';
import type { Renderer } from '@/types/view';

// #8990: a paginated fixed layout keeps the pages beside the one on screen
// loaded but hidden. `getContents()` leaves them out, so a theme switch has to
// find them another way, or turning back shows a page in the old theme.

const HTML_PAGE = { src: 'srcdoc', data: '<!doctype html><html><body></body></html>' };

const waitFor = async (condition: () => boolean, timeout = 4000): Promise<void> => {
  const start = performance.now();
  while (!condition()) {
    if (performance.now() - start > timeout) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
};

let renderer: (Renderer & { destroy(): void }) | null = null;

afterEach(() => {
  renderer?.destroy();
  renderer?.remove();
  renderer = null;
});

// Opens the pages, turns to the second and waits for all three to load.
const openOnSecondPage = async (pages: { src: string; data?: string }[]) => {
  const r = document.createElement('foliate-fxl') as unknown as Renderer & { destroy(): void };
  renderer = r;
  r.style.width = '300px';
  r.style.height = '500px';
  const loaded = new Map<number, Document>();
  r.addEventListener('load', (e) => {
    const { index, doc } = (e as CustomEvent).detail;
    loaded.set(index, doc);
  });
  document.body.append(r);
  r.open({
    dir: 'ltr',
    rendition: { viewport: { width: 600, height: 1000 }, spread: 'none' },
    sections: pages.map((page) => ({ load: async () => page, linear: 'yes' })),
  } as unknown as Parameters<Renderer['open']>[0]);
  await r.goTo({ index: 1 });
  await waitFor(() => loaded.size === 3);
  return { renderer: r, loaded };
};

it('lists the hidden neighbour pages getContents leaves out', async () => {
  const { renderer, loaded } = await openOnSecondPage([HTML_PAGE, HTML_PAGE, HTML_PAGE]);

  expect(renderer.getContents().map(({ doc }) => doc)).toEqual([loaded.get(1)]);
  expect(new Set(getFixedLayoutDocs(renderer))).toEqual(new Set(loaded.values()));
});

// An SVG page has no head for the fixed-layout styles to go in.
it('leaves out an SVG page, so restyling the others does not throw', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="1000"/>';
  const src = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  const { renderer, loaded } = await openOnSecondPage([{ src }, HTML_PAGE, HTML_PAGE]);
  URL.revokeObjectURL(src);

  const docs = getFixedLayoutDocs(renderer);
  expect(new Set(docs)).toEqual(new Set([loaded.get(1), loaded.get(2)]));
  const settings = { ...DEFAULT_BOOK_STYLE, ...DEFAULT_VIEW_CONFIG } as ViewSettings;
  expect(() => docs.forEach((doc) => applyFixedlayoutStyles(doc, settings))).not.toThrow();
});

it('fits all four PDF margins while keeping the text over the enlarged page', async () => {
  const url = new URL('../fixtures/data/sample-alice.pdf', import.meta.url);
  const file = new File([await (await fetch(url)).blob()], 'alice.pdf');
  const { book } = await new DocumentLoader(file).open();
  const r = document.createElement('foliate-fxl') as unknown as NonNullable<typeof renderer>;
  renderer = r;
  r.style.cssText = 'width: 390px; height: 844px';
  document.body.append(r);
  try {
    await r.open(withTrimmedPDFMargins(book, r));
    await r.goTo({ index: 3 });
    const doc = r.getContents()[0]!.doc;
    const page = doc.querySelector('#canvas canvas')!.getBoundingClientRect();
    const text = doc.querySelector('.textLayer')!;
    expect(text.textContent).toContain('ignorant little girl');
    expect(page.left).toBeLessThan(-50);
    expect(page.top).toBeLessThan(-50);
    expect(page.right).toBeGreaterThan(doc.documentElement.clientWidth + 50);
    expect(page.bottom).toBeGreaterThan(doc.documentElement.clientHeight + 50);
    const layer = text.getBoundingClientRect();
    expect(Math.abs(layer.left - page.left)).toBeLessThan(1);
    expect(Math.abs(layer.top - page.top)).toBeLessThan(1);
  } finally {
    await book.destroy?.();
  }
});
