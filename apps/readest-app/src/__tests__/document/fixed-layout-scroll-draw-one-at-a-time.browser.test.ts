import { afterEach, describe, expect, it } from 'vitest';

// Registers the <foliate-fxl> custom element (the fixed-layout / PDF renderer).
import 'foliate-js/fixed-layout.js';

// A PDF page draws itself after its frame loads, and pdf.js builds every page
// on one worker thread. Scrolled mode loaded up to three pages at a time but
// let each start drawing as soon as its frame loaded, so opening a scanned book
// drew the dozen pages around the reader at once: the page in view came about
// ninth, ten seconds in on a tablet, and scrolling stalled (readest#8358). Once
// a page turns out to draw itself, pages must draw one at a time, nearest the
// reader first. Pages that don't (fixed-layout EPUB, comics) still load three
// at a time.

const PAGE_HTML = `<!doctype html><html><head><style>
  html, body { margin: 0; }
</style></head><body></body></html>`;

type Renderer = HTMLElement & { open(book: unknown): void };

let renderer: Renderer | null = null;

afterEach(() => {
  renderer?.remove();
  renderer = null;
});

const mount = (load: (index: number) => Promise<unknown>) => {
  renderer = document.createElement('foliate-fxl') as Renderer;
  renderer.style.width = '600px';
  renderer.style.height = '300px';
  document.body.append(renderer);
  renderer.setAttribute('flow', 'scrolled');
  // Short pages, so about six of them sit in the strip's preload window.
  renderer.open({
    dir: 'ltr',
    rendition: { viewport: { width: 600, height: 200 }, spread: 'none' },
    sections: Array.from({ length: 12 }, (_, i) => ({ load: () => load(i), linear: 'yes' })),
  });
};

const waitFor = async (check: () => boolean) => {
  const end = performance.now() + 3000;
  while (!check()) {
    if (performance.now() > end) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};
// Long enough for any other load or draw to start.
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

describe('fixed-layout scrolled mode', () => {
  it('draws pages that draw themselves one at a time, nearest first', async () => {
    const started: number[] = [];
    const finish = new Map<number, () => void>();
    const draws = new Map<number, Promise<void>>();
    mount(async (i) => ({
      src: 'srcdoc',
      data: PAGE_HTML,
      onZoom: () => {
        if (!draws.has(i)) {
          started.push(i);
          draws.set(i, new Promise<void>((resolve) => finish.set(i, resolve)));
        }
        return draws.get(i);
      },
    }));

    // Until a page has loaded, nothing says pages draw themselves: the first
    // batch loads three at a time, as for any book.
    await waitFor(() => started.length >= 3);
    await settle();
    expect(started).toEqual([0, 1, 2]);

    for (const i of [0, 1, 2]) finish.get(i)!();
    await waitFor(() => started.length > 3);
    await settle();
    expect(started).toEqual([0, 1, 2, 3]);

    finish.get(3)!();
    await waitFor(() => started.length > 4);
    await settle();
    expect(started).toEqual([0, 1, 2, 3, 4]);
  });

  it('still loads pages that do not draw themselves three at a time', async () => {
    const pending = new Set<number>();
    const loaded: number[] = [];
    let open = false;
    const gates: (() => void)[] = [];
    mount(async (i) => {
      pending.add(i);
      if (!open) await new Promise<void>((resolve) => gates.push(resolve));
      pending.delete(i);
      loaded.push(i);
      return { src: 'srcdoc', data: PAGE_HTML };
    });

    await waitFor(() => pending.size === 3);
    gates.shift()!();
    await waitFor(() => loaded.length > 0);
    await waitFor(() => pending.size === 3);
    await settle();
    expect(pending.size).toBe(3);
    open = true;
    gates.splice(0).forEach((release) => release());
  });
});
