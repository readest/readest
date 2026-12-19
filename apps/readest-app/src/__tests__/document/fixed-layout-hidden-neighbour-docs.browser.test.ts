import { afterEach, expect, it } from 'vitest';

import 'foliate-js/fixed-layout.js';
import { getFixedLayoutDocs } from '@/app/reader/utils/fixedLayoutDocs';
import type { Renderer } from '@/types/view';

// #8990: a paginated fixed layout keeps the pages beside the one on screen
// loaded but hidden. `getContents()` leaves them out, so a theme switch has to
// find them another way, or turning back shows a page in the old theme.

const PAGE_HTML = '<!doctype html><html><body></body></html>';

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

it('lists the hidden neighbour pages getContents leaves out', async () => {
  renderer = document.createElement('foliate-fxl') as unknown as typeof renderer & object;
  renderer.style.width = '300px';
  renderer.style.height = '500px';
  const loaded = new Map<number, Document>();
  renderer.addEventListener('load', (e) => {
    const { index, doc } = (e as CustomEvent).detail;
    loaded.set(index, doc);
  });
  document.body.append(renderer);
  renderer.open({
    dir: 'ltr',
    rendition: { viewport: { width: 600, height: 1000 }, spread: 'none' },
    sections: Array.from({ length: 3 }, () => ({
      load: async () => ({ src: 'srcdoc', data: PAGE_HTML }),
      linear: 'yes',
    })),
  } as unknown as Parameters<Renderer['open']>[0]);
  await renderer.goTo({ index: 1 });
  await waitFor(() => loaded.size === 3);

  expect(renderer.getContents().map(({ doc }) => doc)).toEqual([loaded.get(1)]);
  expect(new Set(getFixedLayoutDocs(renderer))).toEqual(new Set(loaded.values()));
});
