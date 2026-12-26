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
  goTo(target: { index: number }): Promise<void>;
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

// The strip reports where it is 150 ms after a scroll settles (#8949).
const settled = () => new Promise((resolve) => setTimeout(resolve, 300));

const mount = (direction: 'vertical' | 'horizontal', viewport = { width: 600, height: 1000 }) => {
  renderer = document.createElement('foliate-fxl') as Renderer;
  renderer.style.width = '600px';
  renderer.style.height = '400px';
  renderer.setAttribute('flow', 'paginated');
  renderer.setAttribute('scroll-direction', direction);
  document.body.append(renderer);
  renderer.open({
    dir: 'ltr',
    rendition: { viewport, spread: 'none' },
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
      await settled();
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
      await settled();
      expect(r.index, direction).toBe(4);
      expect(pageInView(r), direction).toBe(4);
    }
  });
});

// Pages smaller than half the view put the next page in the middle of it; the
// page gone to stays the reader's page, or each reopen moved on one (#8949).
describe('fixed-layout scroll mode with pages smaller than half the view', () => {
  it.each([
    ['horizontal', { width: 600, height: 1000 }],
    ['vertical', { width: 1000, height: 300 }],
    // Pages starting at fractions of a pixel, which the scroll offset rounds
    ['horizontal', { width: 700, height: 1100 }],
  ] as const)('keeps the page it goes to, %s strip of %o pages', async (direction, viewport) => {
    const r = mount(direction, viewport);
    r.setAttribute('flow', 'scrolled');
    await frames(10);
    const reported: number[] = [];
    r.addEventListener('relocate', (e) => reported.push((e as CustomEvent).detail.index));
    await r.goTo({ index: 4 });
    await frames(10);
    await settled();
    expect(pageInView(r)).toBe(4);
    expect(r.index).toBe(4);
    expect(reported.at(-1), 'reported page').toBe(4);
  });

  it('still reports the page in the middle of the view after a scroll by hand', async () => {
    const r = mount('horizontal');
    r.setAttribute('flow', 'scrolled');
    await frames(10);
    r.scrollLeft = 700;
    await frames(10);
    await settled();
    const box = r.getBoundingClientRect();
    const middle = box.left + box.width / 2;
    const pages = r.shadowRoot!.querySelectorAll<HTMLElement>('.scroll-page');
    const inMiddle = [...pages].find((page) => {
      const rect = page.getBoundingClientRect();
      return middle >= rect.left && middle < rect.right;
    });
    expect(pageInView(r)).not.toBe(Number(inMiddle!.dataset['index']));
    expect(r.index).toBe(Number(inMiddle!.dataset['index']));
  });
});
