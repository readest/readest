import { afterEach, describe, expect, it } from 'vitest';

import 'foliate-js/fixed-layout.js';

// pinchEnd() keeps where the preview showed the page, so the committed zoom's
// re-render can put it back there. A pinch that ends at the zoom it started
// from commits nothing, and no re-render follows to use that position. It
// stayed behind, and the next unrelated re-render (a window resize) jumped the
// reader back to where the pinch happened (readest#8175).

const PAGE_HTML = `<!doctype html><html><head><style>
  html, body { margin: 0; height: 1000px; }
</style></head><body></body></html>`;

type Renderer = HTMLElement & {
  open(book: unknown): void;
  goToSpread(index: number, side: string): Promise<void>;
  pinchZoom(ratio: number): void;
  pinchEnd(commit?: boolean): void;
  destroy(): void;
};

const makeBook = (pages: number, spread: string) => ({
  dir: 'ltr',
  rendition: { viewport: { width: 600, height: 1000 }, spread },
  sections: Array.from({ length: pages }, () => ({
    load: async () => ({ src: 'srcdoc', data: PAGE_HTML }),
    linear: 'yes',
  })),
});

const waitFor = async (condition: () => boolean, timeout = 4000): Promise<void> => {
  const start = performance.now();
  while (!condition()) {
    if (performance.now() - start > timeout) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

let renderer: Renderer | null = null;

afterEach(() => {
  renderer?.destroy();
  renderer?.remove();
  renderer = null;
});

const mount = (width: number, height: number, pages: number, spread: string, flow?: string) => {
  renderer = document.createElement('foliate-fxl') as Renderer;
  Object.assign(renderer.style, { width: `${width}px`, height: `${height}px` });
  if (flow) renderer.setAttribute('flow', flow);
  document.body.append(renderer);
  renderer.open(makeBook(pages, spread));
  return renderer;
};

// The scroll-mode page under the viewport's top edge.
const topPage = (host: Renderer) => {
  const top = host.getBoundingClientRect().top + 1;
  const page = [...host.shadowRoot!.querySelectorAll<HTMLElement>('.scroll-page')].find((el) => {
    const rect = el.getBoundingClientRect();
    return rect.top <= top && rect.bottom > top;
  });
  return Number(page?.dataset['index']);
};

describe('fixed-layout pinch that commits no zoom', () => {
  it('scroll mode: a later resize keeps the page being read', async () => {
    const host = mount(300, 600, 20, 'none', 'scrolled');
    await settle();
    expect(topPage(host)).toBe(0);

    host.pinchZoom(1.2);
    host.pinchZoom(1);
    host.pinchEnd(false);

    // 600x1000 pages in a 300px wide host are 500px tall with an 8px gap.
    host.scrollTop = 2 * 508 + 4;
    await settle();
    expect(topPage(host)).toBe(2);

    host.style.width = '320px';
    await settle();
    expect(topPage(host)).toBe(2);
  });

  it('paginated: a later resize keeps the scroll within the zoomed page', async () => {
    const host = mount(1000, 600, 3, 'auto');
    await host.goToSpread(1, 'left');
    host.setAttribute('scale-factor', '200');
    await waitFor(() => host.scrollHeight - host.clientHeight > 400);
    host.scrollTop = 100;

    host.pinchZoom(1.5);
    host.pinchZoom(1);
    host.pinchEnd(false);

    host.scrollTop = 300;
    host.style.width = '990px';
    await settle();
    expect(host.scrollTop).toBeGreaterThan(250);
  });
});
