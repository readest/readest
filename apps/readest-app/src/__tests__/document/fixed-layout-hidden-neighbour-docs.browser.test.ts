import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';

import 'foliate-js/fixed-layout.js';
import { useOcrSession } from '@/app/reader/hooks/useOcrSession';
import { OcrPluginEngine } from '@/app/reader/services/ocr/ocrPluginEngine';
import { OCR_TEXT_LAYER_SELECTOR } from '@/app/reader/utils/ocrTextLayer';
import { trimComicMargins } from '@/app/reader/utils/trimComicMargins';
import { getFixedLayoutDocs } from '@/app/reader/utils/fixedLayoutDocs';
import { getImageMargins } from '@/app/reader/utils/imageMargins';
import { DocumentLoader } from '@/libs/document';
import { applyFixedlayoutStyles } from '@/utils/style';
import { DEFAULT_BOOK_STYLE, DEFAULT_VIEW_CONFIG } from '@/services/constants';
import type { ViewSettings } from '@/types/book';
import { withTrimmedPDFMargins } from '@/app/reader/utils/trimPDFMargins';
import { originalPageRect } from '@/app/reader/utils/pageMargins';
import type { Renderer } from '@/types/view';

// #8990: a paginated fixed layout keeps the pages beside the one on screen
// loaded but hidden. `getContents()` leaves them out, so a theme switch has to
// find them another way, or turning back shows a page in the old theme.

// Trimming a PDF page encodes a preview of it. Chromium does that in idle time,
// which a busy CI runner may not have for seconds, so encode at once.
vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
  this: HTMLCanvasElement,
  callback,
  type,
  quality,
) {
  const [head, data] = this.toDataURL(type, quality).split(',');
  const bytes = Uint8Array.from(atob(data!), (c) => c.charCodeAt(0));
  const blob = new Blob([bytes], { type: head!.slice('data:'.length, -';base64'.length) });
  queueMicrotask(() => callback(blob));
});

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

it('resumes OCR only on the visible PDF page after a turn while disabled', async () => {
  const url = new URL('../fixtures/data/sample-metadata.pdf', import.meta.url);
  const file = new File([await (await fetch(url)).blob()], 'scan.pdf');
  const { book } = await new DocumentLoader(file).open();
  const r = document.createElement('foliate-fxl') as unknown as NonNullable<typeof renderer>;
  renderer = r;
  r.setAttribute('zoom', '0.5');
  document.body.append(r);
  const scan = Promise.withResolvers<void>();
  const recognize = vi
    .spyOn(OcrPluginEngine.prototype, 'recognize')
    .mockImplementation(async (_source, page) => {
      await scan.promise;
      return { ...page, blocks: [] };
    });
  const getDocuments = () => r.getContents();
  const { rerender } = renderHook(
    (enabled: boolean) =>
      useOcrSession({ enabled, getDocuments, renderPdfPage: book.getPageThumbnail }),
    { initialProps: false },
  );
  try {
    book.rendition.spread = 'none';
    await r.open({ ...book, sections: book.sections.slice(0, 2) });
    await r.goTo({ index: 0 });
    const first = getDocuments()[0]!.doc;
    rerender(true);
    await waitFor(() => recognize.mock.calls.length > 0);
    rerender(false);
    expect(recognize.mock.calls[0]![2]?.aborted).toBe(true);
    scan.resolve();

    await r.goTo({ index: 1 });
    expect(getFixedLayoutDocs(r)).toContain(first);
    rerender(true);
    await waitFor(() => !!getDocuments()[0]?.doc.querySelector(OCR_TEXT_LAYER_SELECTOR));
    expect(recognize.mock.calls.map(([, page]) => page.pageIndex)).toEqual([0, 1]);
  } finally {
    scan.resolve();
    cleanup();
    recognize.mockRestore();
    await book.destroy?.();
  }
});

it('trims the border of a preloaded JPEG page without resampling the comic', async () => {
  const url = new URL('../fixtures/data/sample-metadata.cbz', import.meta.url);
  const file = new File([await (await fetch(url)).blob()], 'sample.cbz');
  const { book } = await new DocumentLoader(file).open();
  const r = document.createElement('foliate-fxl') as unknown as NonNullable<typeof renderer>;
  renderer = r;
  r.style.cssText = 'width: 300px; height: 500px';
  const settings = { ...DEFAULT_BOOK_STYLE, ...DEFAULT_VIEW_CONFIG } as ViewSettings;
  r.addEventListener('load', (event) => {
    const { doc, index } = (event as CustomEvent).detail;
    trimComicMargins(doc, book, r, index);
    applyFixedlayoutStyles(doc, settings, undefined, 'CBZ');
  });
  document.body.append(r);
  try {
    await r.open(book);
    await r.goTo({ index: 0 });
    await waitFor(() => getFixedLayoutDocs(r).length > 1);
    await r.goTo({ index: 1 });
    const doc = r.getContents()[0]!.doc;
    // Faint JPEG noise starts before the text and the page number.
    const image = doc.images[0]!;
    const rect = image.getBoundingClientRect();
    expect([rect.x, rect.y, rect.width, rect.height]).toEqual([-167, -60, 1448, 2200]);
    expect([doc.documentElement.clientWidth, doc.documentElement.clientHeight]).toEqual([
      1115, 2079,
    ]);

    const read = vi.spyOn(CanvasRenderingContext2D.prototype, 'getImageData');
    try {
      trimComicMargins(doc, book, r, 1);
      expect(read).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }

    const cover = image.cloneNode() as HTMLImageElement;
    await cover.decode();
    const trimRegion = async (x: number, y: number, w: number, h: number, opacity = 1) => {
      const crop = document.createElement('canvas');
      crop.width = w;
      crop.height = h;
      const ctx = crop.getContext('2d')!;
      if (opacity < 1) {
        ctx.fillStyle = 'white';
        ctx.fillRect(0, 0, w, h);
        ctx.globalAlpha = opacity;
        ctx.drawImage(cover, x, y, w * 2, h * 2, 0, 0, w, h);
      } else {
        ctx.drawImage(cover, -x, -y);
      }
      image.src = opacity < 1 ? crop.toDataURL('image/jpeg', 0.9) : crop.toDataURL();
      await image.decode();
      return getImageMargins(image, 'jpeg');
    };
    // Column 31 touches the ink in the next strip only at a corner.
    expect((await trimRegion(138, 613, 128, 128))?.left).toBe(30);
    // Four connected grey pixels (244 and 245) start at row 16, above the dark ink.
    expect((await trimRegion(813, 1570, 32, 64))?.top).toBe(15);
    // A JPEG speck beside the type fits in the same 2×2 area as a small period.
    expect((await trimRegion(1145, 481, 18, 18))?.left).toBe(2);
    // In a faint half-size scan, keep the ellipsis before “that”.
    for (const opacity of [0.15, 0.1]) {
      expect((await trimRegion(1110, 1659, 45, 24, opacity))?.left).toBe(4);
    }
  } finally {
    await book.destroy?.();
  }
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
  try {
    // Keep just this pair so no other spread is preloading when we close.
    let firstPagePreviews = 0;
    const pair = {
      ...book,
      sections: book.sections.slice(3, 5),
      getPageThumbnail: (index: number, size: number) => {
        if (index === 0) firstPagePreviews++;
        return book.getPageThumbnail!(index + 3, size);
      },
    };
    pair.sections[0]!.pageSpread = 'left';
    pair.rendition!.spread = 'auto';
    const open = async (width: number) => {
      const r = document.createElement('foliate-fxl') as unknown as NonNullable<typeof renderer>;
      renderer = r;
      r.style.cssText = `width: ${width}px; height: 844px`;
      r.setAttribute('spread', 'auto');
      document.body.append(r);
      await r.open(withTrimmedPDFMargins(pair, r));
      await r.goTo({ index: 0 });
      return r;
    };
    const r = await open(390);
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
    const frame = doc.defaultView!.frameElement!;
    const sheet = originalPageRect(frame);
    const box = frame.getBoundingClientRect();
    expect(Math.abs(sheet.left - box.left - page.left)).toBeLessThan(1);
    expect(Math.abs(sheet.top - box.top - page.top)).toBeLessThan(1);
    expect(Math.abs(sheet.width - page.width)).toBeLessThan(1);
    expect(Math.abs(sheet.height - page.height)).toBeLessThan(1);

    // Fade the first lines to light grey on white. Trimming must still
    // stop there, even with darker text below them.
    const source = doc.querySelector<HTMLCanvasElement>('#canvas canvas')!;
    const copy = document.createElement('canvas');
    copy.width = source.width;
    copy.height = source.height;
    const ctx = copy.getContext('2d')!;
    ctx.drawImage(source, 0, 0);
    ctx.fillStyle = 'rgb(255 255 255 / 97.25%)';
    ctx.fillRect(0, 0, copy.width, copy.height / 3);
    const jpeg = await new Promise<Blob>((resolve) =>
      copy.toBlob((blob) => resolve(blob!), 'image/jpeg', 0.8),
    );
    const pale = await createImageBitmap(jpeg);
    expect(getImageMargins(pale, 'preview')!.top).toBeLessThan(copy.height / 6);
    pale.close();

    await r.goTo({ index: 1 });
    const other = r.getContents().find(({ index }) => index === 1)!.doc;
    expect(other.querySelector('#canvas canvas')!.getBoundingClientRect().left).toBeLessThan(-50);

    // Ink across a spread uses one rectangle. Its pages must still
    // meet at the original spine and share a vertical centre.
    r.destroy();
    r.remove();
    const next = await open(1400);
    const [left, right] = next
      .getContents()
      .map(({ doc }) => originalPageRect(doc.defaultView!.frameElement!))
      .filter((rect) => rect.width)
      .sort((a, b) => a.left - b.left);
    expect(Math.abs(left!.right - right!.left)).toBeLessThan(3);
    expect(Math.abs(left!.top - right!.top)).toBeLessThan(1);

    // Reopening the same book doesn't render another preview.
    expect(firstPagePreviews).toBe(1);
  } finally {
    await book.destroy?.();
  }
});

// A book in a right-to-left language sets `dir` on each page, which lines a
// page wider than its frame up with the frame's right edge.
it.each([
  ['PDF', 'ltr'],
  ['PDF', 'rtl'],
  ['comic', 'ltr'],
  ['comic', 'rtl'],
])('keeps the text of a trimmed %s page in view in a %s book', async (format, dir) => {
  const name = format === 'PDF' ? 'sample-alice.pdf' : 'sample-metadata.cbz';
  const url = new URL(`../fixtures/data/${name}`, import.meta.url);
  const { book } = await new DocumentLoader(
    new File([await (await fetch(url)).blob()], name),
  ).open();
  const r = document.createElement('foliate-fxl') as unknown as NonNullable<typeof renderer>;
  renderer = r;
  r.style.cssText = 'width: 390px; height: 844px';
  const settings = { ...DEFAULT_BOOK_STYLE, ...DEFAULT_VIEW_CONFIG } as ViewSettings;
  r.addEventListener('load', (event) => {
    const { doc, index } = (event as CustomEvent).detail;
    doc.documentElement.dir = dir;
    if (format === 'comic') trimComicMargins(doc, book, r, index);
    applyFixedlayoutStyles(doc, settings);
  });
  document.body.append(r);
  try {
    await r.open(format === 'PDF' ? withTrimmedPDFMargins(book, r) : book);
    await r.goTo({ index: 1 });
    const { doc } = r.getContents()[0]!;
    const page = doc.querySelector('#canvas canvas, img')!.getBoundingClientRect();
    // The sheet the crop was measured on, in the page's own coordinates.
    const { clientWidth, clientHeight } = doc.documentElement;
    const frame = doc.defaultView!.frameElement!;
    const sheet = originalPageRect(frame, new DOMRect(0, 0, clientWidth, clientHeight));
    expect(sheet.left).toBeLessThan(-20);
    expect(Math.abs(page.left - sheet.left)).toBeLessThan(1.5);
    expect(Math.abs(page.right - sheet.right)).toBeLessThan(1.5);
    expect(Math.abs(page.top - sheet.top)).toBeLessThan(1.5);
  } finally {
    // Drain both neighbour reads here too, before closing the book (#9289).
    await Promise.allSettled([r.preparePageTurn!(false), r.preparePageTurn!(true)]);
    await book.destroy?.();
  }
});

// Find and Speed Reading scroll their word into view. The page's cropped edges
// must stay cropped, and the view around the page do the scrolling.
it('scrolls the view, not a trimmed page in its frame, to text out of view', async () => {
  const url = new URL('../fixtures/data/sample-alice.pdf', import.meta.url);
  const file = new File([await (await fetch(url)).blob()], 'alice.pdf');
  const { book } = await new DocumentLoader(file).open();
  const r = document.createElement('foliate-fxl') as unknown as NonNullable<typeof renderer>;
  renderer = r;
  r.style.cssText = 'width: 390px; height: 200px';
  r.setAttribute('zoom', 'fit-width');
  document.body.append(r);
  try {
    await r.open(withTrimmedPDFMargins(book, r));
    await r.goTo({ index: 4 });
    const { doc } = r.getContents()[0]!;
    const page = () => doc.querySelector('#canvas canvas')!.getBoundingClientRect();
    const { top } = page();
    expect(top).toBeLessThan(-20);
    const words = [...doc.querySelectorAll('.textLayer span')].filter((e) => e.textContent!.trim());
    words.at(-1)!.scrollIntoView({ block: 'center' });
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(page().top).toBe(top);
    expect(r.scrollTop).toBeGreaterThan(0);
  } finally {
    // Drain both neighbour reads even if scrolling or one of the renders failed.
    await Promise.allSettled([r.preparePageTurn!(false), r.preparePageTurn!(true)]);
    await book.destroy?.();
  }
});
