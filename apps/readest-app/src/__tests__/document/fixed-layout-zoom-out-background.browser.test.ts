import { afterEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';

import 'foliate-js/fixed-layout.js';

// While the fingers zoom a scrolled PDF out, its strip of pages is drawn
// smaller. The strip also drew the color around the pages, so a band in the
// reader's color opened at each side until the zoom was laid out (readest#9596).

type Renderer = HTMLElement & {
  open(book: unknown): void;
  pinchZoom(ratio: number): void;
  destroy(): void;
};

let renderer: Renderer | null = null;

afterEach(() => {
  renderer?.destroy();
  renderer?.remove();
  renderer = null;
});

const PAGE_HTML = `<!doctype html><html><head><style>
  html, body { margin: 0; width: 600px; height: 1000px; background: rgb(255, 0, 0); }
</style></head><body></body></html>`;

// The colors at the middle of the view's four edges.
const edgeColors = async (host: Renderer) => {
  const base64 = await page.screenshot({ element: host, save: false });
  const blob = await (await fetch(`data:image/png;base64,${base64}`)).blob();
  const image = await createImageBitmap(blob);
  const { width, height } = image;
  const ctx = new OffscreenCanvas(width, height).getContext('2d')!;
  ctx.drawImage(image, 0, 0);
  const at = (x: number, y: number) => [...ctx.getImageData(x, y, 1, 1).data.slice(0, 3)].join();
  return {
    left: at(3, height >> 1),
    right: at(width - 4, height >> 1),
    top: at(width >> 1, 3),
    bottom: at(width >> 1, height - 4),
  };
};

const STRIP = '0,0,255';
const PAGE = '255,0,0';

it.each([
  ['vertical', { left: STRIP, right: STRIP, top: PAGE, bottom: PAGE }],
  ['horizontal', { left: PAGE, right: PAGE, top: STRIP, bottom: STRIP }],
])('keeps the color around the pages while a %s strip is zoomed out', async (direction, colors) => {
  const loaded = new Set<number>();
  const host = document.createElement('foliate-fxl') as Renderer;
  renderer = host;
  Object.assign(host.style, { width: '400px', height: '400px' });
  host.style.setProperty('--scroll-bg-color', `rgb(${STRIP})`);
  host.setAttribute('flow', 'scrolled');
  host.setAttribute('scroll-gap', '0');
  host.setAttribute('scroll-direction', direction);
  host.addEventListener('load', (e) => loaded.add((e as CustomEvent).detail.index));
  document.body.append(host);
  host.open({
    dir: 'ltr',
    rendition: { viewport: { width: 600, height: 1000 }, spread: 'none' },
    sections: Array.from({ length: 8 }, () => ({
      load: async () => ({ src: 'srcdoc', data: PAGE_HTML }),
      linear: 'yes',
    })),
  });
  await expect.poll(() => loaded.has(0) && loaded.has(1)).toBe(true);
  // From inside the strip, so that pages reach past both ends of the view.
  if (direction === 'vertical') host.scrollTop = 600;
  else host.scrollLeft = 300;
  await expect.poll(() => loaded.has(2)).toBe(true);

  host.pinchZoom(0.7);
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

  expect(await edgeColors(host)).toEqual(colors);
});
