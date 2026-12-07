/**
 * Pinning the sidebar narrows the reader, and a PDF page is sized as the fit
 * scale times the zoom level, so a manually zoomed page shrank with it (#8379).
 * With a zoom other than 100% the glyphs now keep their size on screen through
 * a resize, as in other PDF viewers, and the zoom level takes up the change. The
 * renderer reports each view box with the zoom; given the saved box back on
 * open, it keeps the glyph size from one session to the next. At 100% (plain
 * Fit Page / Fit Width) the page still re-fits.
 */

import { afterEach, describe, expect, it } from 'vitest';

import 'foliate-js/fixed-layout.js';

const PAGE_HTML = `<!doctype html><html><head><style>
  html, body { margin: 0; height: 1000px; background: #eee; }
</style></head><body></body></html>`;

const book = {
  dir: 'ltr',
  rendition: { viewport: { width: 600, height: 1000 }, spread: 'none' },
  sections: Array.from({ length: 3 }, () => ({
    load: async () => ({ src: 'srcdoc', data: PAGE_HTML }),
    linear: 'yes',
  })),
};

type Box = { width: number; height: number };
type ZoomBox = Box & { scaleFactor: number };
type Renderer = HTMLElement & {
  open(book: unknown): void;
  goToSpread(index: number, side: string): Promise<void>;
  destroy(): void;
  zoomBox: Box | null;
};

let renderer: Renderer | null = null;

afterEach(() => {
  renderer?.destroy();
  renderer?.remove();
  renderer = null;
});

const nextFrames = async (count = 3) => {
  for (let i = 0; i < count; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
};

const waitFor = async (condition: () => boolean, timeout = 4000) => {
  const start = performance.now();
  while (!condition()) {
    if (performance.now() - start > timeout) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
};

const pageWidth = () => {
  const frames = [...(renderer!.shadowRoot?.querySelectorAll('iframe') ?? [])];
  const shown = frames.find((f) => f.style.display !== 'none' && f.getBoundingClientRect().width);
  return shown?.getBoundingClientRect().width ?? 0;
};

const mount = async (
  attrs: Record<string, string>,
  { width = '800px', zoomBox }: { width?: string; zoomBox?: Box } = {},
) => {
  const events: ZoomBox[] = [];
  renderer = document.createElement('foliate-fxl') as Renderer;
  Object.assign(renderer.style, { position: 'fixed', left: '0', top: '0', width, height: '600px' });
  if (zoomBox) renderer.zoomBox = zoomBox;
  for (const [name, value] of Object.entries(attrs)) renderer.setAttribute(name, value);
  renderer.addEventListener('zoom-box', (e) => events.push((e as CustomEvent<ZoomBox>).detail));
  document.body.append(renderer);
  renderer.open(book);
  if (attrs['flow'] !== 'scrolled') await renderer.goToSpread(0, 'center');
  await waitFor(() => pageWidth() > 0);
  await nextFrames();
  return events;
};

const unmount = () => {
  renderer!.destroy();
  renderer!.remove();
  renderer = null;
};

const resize = async (width: string) => {
  renderer!.style.width = width;
  await nextFrames(4);
};

describe('fixed-layout zoom through a resize', () => {
  for (const flow of ['paginated', 'scrolled']) {
    it(`keeps a zoomed page at its size when the view narrows (${flow})`, async () => {
      const events = await mount({ flow, zoom: 'fit-width', 'scale-factor': '150' });
      const before = pageWidth();
      await resize('560px');
      expect(pageWidth(), 'the zoomed page shrank with the view').toBeCloseTo(before, 0);
      // The reported zoom is relative to the new fit width.
      expect(events.at(-1)).toMatchObject({ width: 560, height: 600 });
      expect(events.at(-1)!.scaleFactor / 100).toBeCloseTo(pageWidth() / renderer!.clientWidth, 2);

      await resize('800px');
      expect(pageWidth(), 'the page changed size after widening back').toBeCloseTo(before, 0);
      expect(events.at(-1)!.scaleFactor).toBeCloseTo(150, 6);
    });

    it(`re-fits the page at 100% (${flow})`, async () => {
      const events = await mount({ flow, zoom: 'fit-width', 'scale-factor': '100' });
      const before = pageWidth();
      await resize('560px');
      expect(pageWidth()).toBeLessThan(before - 100);
      expect(events.at(-1)).toEqual({ width: 560, height: 600, scaleFactor: 100 });
    });

    it(`keeps the glyph size when the book reopens in another view (${flow})`, async () => {
      const events = await mount({ flow, zoom: 'fit-width', 'scale-factor': '150' });
      const closed = pageWidth();
      const zoomBox = renderer!.zoomBox!;
      expect(events.at(-1)).toEqual({ ...zoomBox, scaleFactor: 150 });
      unmount();

      // Reopened with the sidebar pinned: a narrower view.
      const reopened = await mount(
        { flow, zoom: 'fit-width', 'scale-factor': '150' },
        { width: '560px', zoomBox },
      );
      expect(pageWidth(), 'the page reopened at another size').toBeCloseTo(closed, 0);
      expect(reopened.at(-1)!.scaleFactor).toBeCloseTo((150 * 800) / 560, 6);
    });
  }

  it('fits the saved zoom to the view when no box was saved', async () => {
    await mount({ zoom: 'fit-width', 'scale-factor': '150' }, { width: '560px' });
    expect(pageWidth()).toBeCloseTo(560 * 1.5, 0);
  });

  // A zoomed page that overflows brings in a classic scrollbar, which narrows
  // the client box but not the view: the zoom the reader chose must stand.
  it('leaves the zoom alone when only a scrollbar comes or goes', async () => {
    const events = await mount({ zoom: 'fit-width', 'scale-factor': '150' });
    const count = events.length;
    // Playwright's Chromium hides scrollbars, so stand one in: it narrows the
    // client box the page fits to, not the view.
    Object.defineProperty(renderer!, 'clientWidth', { configurable: true, get: () => 785 });
    renderer!.setAttribute('scale-factor', '160');
    await nextFrames(4);
    expect(events.length).toBe(count);
    expect(pageWidth()).toBeCloseTo(785 * 1.6, 0);
  });

  it('re-fits when the zoom mode changes without a resize', async () => {
    const events = await mount({ zoom: 'fit-width', 'scale-factor': '150' });
    const count = events.length;
    renderer!.setAttribute('zoom', 'fit-page');
    await nextFrames(4);
    expect(events.length).toBe(count);
    expect(pageWidth()).toBeCloseTo(600 * 0.6 * 1.5, 0);
  });
});
