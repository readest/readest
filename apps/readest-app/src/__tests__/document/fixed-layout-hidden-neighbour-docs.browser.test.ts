import { afterEach, expect, it, vi } from 'vitest';

import 'foliate-js/fixed-layout.js';
import { trimComicMargins } from '@/app/reader/utils/trimComicMargins';
import { getFixedLayoutDocs } from '@/app/reader/utils/fixedLayoutDocs';
import { getImageMargins } from '@/app/reader/utils/imageMargins';
import { DocumentLoader } from '@/libs/document';
import { applyFixedlayoutStyles } from '@/utils/style';
import { DEFAULT_BOOK_STYLE, DEFAULT_VIEW_CONFIG } from '@/services/constants';
import type { ViewSettings } from '@/types/book';
import { withTrimmedPDFMargins } from '@/app/reader/utils/trimPDFMargins';
import { onTrimmedSpreadChange, originalPageRect } from '@/app/reader/utils/pageMargins';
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
      // Resize just while the other page loads, then return to the original layout.
      r.addEventListener(
        'load',
        () => {
          r.style.width = width === 390 ? '1400px' : '390px';
          r.addEventListener('load', () => (r.style.width = `${width}px`), { once: true });
        },
        { once: true },
      );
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
    let reopen = false;
    const stop = onTrimmedSpreadChange(r, () => (reopen = true));
    // A scroll strip can resize while the paginated frames are hidden.
    r.setAttribute('flow', 'scrolled');
    await waitFor(() => r.getContents().some(({ doc }) => !!doc?.querySelector('#canvas canvas')));
    r.style.width = '1400px';
    await waitFor(() => r.zoomBox?.width === 1400);
    expect(reopen).toBe(false);
    r.setAttribute('flow', 'paginated');
    await waitFor(() => reopen);
    stop();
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
