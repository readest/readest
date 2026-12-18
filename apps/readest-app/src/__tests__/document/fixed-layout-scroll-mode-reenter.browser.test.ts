import { afterEach, describe, expect, it } from 'vitest';

// Registers the <foliate-fxl> custom element (the fixed-layout / PDF renderer).
import 'foliate-js/fixed-layout.js';

// Switching a PDF to scrolled mode a second time landed on page 1: the strip
// from the first time was still measured when the new one placed the reader.

const PAGE_HTML = `<!doctype html><html><head><style>
  html, body { margin: 0; height: 1000px; }
</style></head><body></body></html>`;

type Renderer = HTMLElement & {
  index: number;
  open(book: unknown): void;
  goToSpread(index: number, side: string, reason?: string): Promise<void>;
};

let renderer: Renderer | null = null;

afterEach(() => {
  renderer?.remove();
  renderer = null;
});

const frames = (n: number) =>
  new Array(n)
    .fill(0)
    .reduce<Promise<unknown>>(
      (p) => p.then(() => new Promise(requestAnimationFrame)),
      Promise.resolve(),
    );

const mount = (direction: 'vertical' | 'horizontal') => {
  renderer = document.createElement('foliate-fxl') as Renderer;
  renderer.style.width = '600px';
  renderer.style.height = '400px';
  renderer.setAttribute('flow', 'paginated');
  renderer.setAttribute('scroll-direction', direction);
  document.body.append(renderer);
  renderer.open({
    dir: 'ltr',
    rendition: { viewport: { width: 600, height: 1000 }, spread: 'none' },
    sections: Array.from({ length: 8 }, () => ({
      load: async () => ({ src: 'srcdoc', data: PAGE_HTML }),
      linear: 'yes',
    })),
  });
  return renderer;
};

// The page at the top left of the view, where the strip starts.
const pageInView = (r: Renderer) => {
  const box = r.getBoundingClientRect();
  const x = box.left + 2;
  const y = box.top + 2;
  const pages = r.shadowRoot!.querySelectorAll<HTMLElement>('.scroll-page');
  for (const page of pages) {
    const rect = page.getBoundingClientRect();
    if (x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom)
      return Number(page.dataset['index']);
  }
  return -1;
};

describe('fixed-layout scroll mode entered again', () => {
  it.each([
    'vertical',
    'horizontal',
  ] as const)('stays on the page when scrolled mode comes back, %s strip', async (direction) => {
    const r = mount(direction);
    await r.goToSpread(4, 'center', 'page');
    for (const [i, flow] of ['scrolled', 'paginated', 'scrolled'].entries()) {
      r.setAttribute('flow', flow);
      await frames(10);
      expect(r.index, `after switch ${i + 1} to ${flow}`).toBe(4);
    }
    expect(pageInView(r)).toBe(4);
  });

  it('stays on the page when the strip turns to the other axis', async () => {
    const r = mount('vertical');
    await r.goToSpread(4, 'center', 'page');
    r.setAttribute('flow', 'scrolled');
    await frames(10);
    for (const direction of ['horizontal', 'vertical']) {
      r.setAttribute('scroll-direction', direction);
      await frames(10);
      expect(r.index, direction).toBe(4);
      expect(pageInView(r), direction).toBe(4);
    }
  });
});
