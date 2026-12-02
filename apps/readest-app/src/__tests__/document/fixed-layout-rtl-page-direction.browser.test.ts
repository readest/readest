import { afterEach, describe, expect, it } from 'vitest';

// Registers the <foliate-fxl> custom element (the fixed-layout / PDF renderer).
import 'foliate-js/fixed-layout.js';

// The fixed-layout renderer lays a two-page spread out as a flex row and puts
// the pages in it by the book's direction. In an RTL UI the app sets
// dir='rtl' on <html>; a renderer that inherited it reversed the row, so an
// English spread read "3 | 2" and an Arabic one "2 | 3". The book alone decides.

const PAGE_HTML = `<!doctype html><html><head><style>
  html, body { margin: 0; width: 600px; height: 800px; }
</style></head><body></body></html>`;

const makeBook = (dir: 'ltr' | 'rtl') => ({
  dir,
  rendition: { layout: 'pre-paginated', viewport: { width: 600, height: 800 }, spread: 'auto' },
  sections: Array.from({ length: 4 }, () => ({
    load: async () => ({ src: 'srcdoc', data: PAGE_HTML }),
    linear: 'yes',
  })),
});

type Renderer = HTMLElement & {
  open(book: unknown): void;
  goToSpread(index: number, side: string, reason?: string): Promise<void>;
};

const waitFor = async (check: () => boolean, ms = 3000) => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
};

// Section indexes of the pages on screen, left to right.
const pagesLeftToRight = (renderer: HTMLElement) => {
  const box = renderer.getBoundingClientRect();
  return Array.from(renderer.shadowRoot!.querySelectorAll<HTMLIFrameElement>('iframe'))
    .filter((f) => {
      const r = f.getBoundingClientRect();
      return f.style.display !== 'none' && r.width > 0 && r.left < box.right && r.right > box.left;
    })
    .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
    .map((f) => Number(f.dataset['sectionIndex']));
};

let host: HTMLElement | null = null;

afterEach(() => {
  host?.remove();
  host = null;
});

describe('fixed-layout spread in an RTL page', () => {
  const mount = async (dir: 'ltr' | 'rtl') => {
    host = document.createElement('div');
    host.dir = 'rtl';
    document.body.append(host);
    const renderer = document.createElement('foliate-fxl') as Renderer;
    renderer.style.width = '1200px';
    renderer.style.height = '800px';
    renderer.setAttribute('flow', 'paginated');
    host.append(renderer);
    renderer.open(makeBook(dir));
    await renderer.goToSpread(1, 'left', 'page');
    await waitFor(() => pagesLeftToRight(renderer).length === 2);
    return renderer;
  };

  it('keeps an LTR book left to right', async () => {
    const pages = pagesLeftToRight(await mount('ltr'));
    expect(pages[0]).toBeLessThan(pages[1]!);
  });

  it('keeps an RTL book right to left', async () => {
    const pages = pagesLeftToRight(await mount('rtl'));
    expect(pages[0]).toBeGreaterThan(pages[1]!);
  });
});
