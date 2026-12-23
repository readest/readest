import { describe, expect, it } from 'vitest';

import 'foliate-js/fixed-layout.js';

// An e-ink screen is too slow for a smooth scroll: each step of it is drawn and
// smears. A turn of a scrolled PDF or comic goes straight to where it ends.

const PAGE_HTML = `<!doctype html><html><head><style>
  html, body { margin: 0; height: 1000px; }
</style></head><body></body></html>`;

type Renderer = HTMLElement & {
  open(book: unknown): void;
  goTo(target: { index: number }): Promise<void>;
  next(distance?: number): Promise<void>;
  prev(distance?: number): Promise<void>;
  nextSection(): void;
  prevSection(): void;
  destroy(): void;
};

let renderer: Renderer;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const mount = async (attributes: Record<string, string>) => {
  renderer = document.createElement('foliate-fxl') as Renderer;
  Object.assign(renderer.style, { width: '300px', height: '400px' });
  for (const [name, value] of Object.entries({
    flow: 'scrolled',
    'scroll-gap': '4',
    ...attributes,
  }))
    renderer.setAttribute(name, value);
  document.body.append(renderer);
  renderer.open({
    dir: 'ltr',
    rendition: { viewport: { width: 600, height: 1000 }, spread: 'none' },
    sections: Array.from({ length: 12 }, () => ({
      load: async () => ({ src: 'srcdoc', data: PAGE_HTML }),
      linear: 'yes',
    })),
  });
  await renderer.goTo({ index: 4 });
  await pause(400);
};

/** How far the strip has gone at each step it takes, until it stands still. */
const steps = async (turn: () => unknown) => {
  const at = () => Math.round(renderer.scrollTop + renderer.scrollLeft);
  const start = at();
  const seen: number[] = [];
  let last = performance.now();
  const note = () => {
    last = performance.now();
    if (at() - start !== (seen.at(-1) ?? 0)) seen.push(at() - start);
  };
  renderer.addEventListener('scroll', note);
  turn();
  while (performance.now() - last < 300) await pause(30);
  renderer.removeEventListener('scroll', note);
  return seen;
};

const turns = async (attributes: Record<string, string>) => {
  await mount(attributes);
  const all = [
    await steps(() => renderer.next(280)),
    await steps(() => renderer.prev(280)),
    await steps(() => renderer.nextSection()),
    await steps(() => renderer.prevSection()),
  ];
  renderer.destroy();
  renderer.remove();
  return all;
};

describe('turning a scrolled fixed-layout book on e-ink', () => {
  it.each([
    ['Fit Width', { 'scroll-zoom': 'fit-width' }],
    ['Fit Page', { 'scroll-zoom': 'fit-page' }],
    ['horizontal scrolling', { 'scroll-direction': 'horizontal' }],
  ])('goes in one step where other screens scroll smoothly, in %s', async (_name, attributes) => {
    const smooth = await turns(attributes);
    for (const seen of smooth) expect(seen.length).toBeGreaterThan(5);

    const eink = await turns({ ...attributes, eink: '' });
    expect(eink).toEqual(smooth.map((seen) => [seen.at(-1)]));
  });
});
