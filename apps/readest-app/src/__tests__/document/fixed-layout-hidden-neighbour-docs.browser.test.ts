import { afterEach, expect, it, vi } from 'vitest';

import 'foliate-js/fixed-layout.js';
import { trimComicMargins } from '@/app/reader/utils/trimComicMargins';
import { getFixedLayoutDocs, previewOriginalContrast } from '@/app/reader/utils/fixedLayoutDocs';
import { getImageMargins } from '@/app/reader/utils/imageMargins';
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

it('compares contrast and trims a preloaded comic page without resampling it', async () => {
  const url = new URL('../fixtures/data/sample-metadata.cbz', import.meta.url);
  const file = new File([await (await fetch(url)).blob()], 'sample.cbz');
  const { book } = await new DocumentLoader(file).open();
  const r = document.createElement('foliate-fxl') as unknown as NonNullable<typeof renderer>;
  renderer = r;
  r.style.cssText = 'width: 300px; height: 500px';
  const settings = { ...DEFAULT_BOOK_STYLE, ...DEFAULT_VIEW_CONFIG, contrast: 150 } as ViewSettings;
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
    const restore = previewOriginalContrast(r);
    await r.goTo({ index: 1 });
    const doc = r.getContents()[0]!.doc;
    const filter = () => getComputedStyle(doc.images[0]!).filter;
    expect(filter()).toBe('contrast(1)');
    restore();
    expect(filter()).toBe('contrast(1.5)');
    expect(settings.contrast).toBe(150);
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
