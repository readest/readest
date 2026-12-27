import { afterEach, expect, it, vi } from 'vitest';

import 'foliate-js/fixed-layout.js';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';
import { setCoverSpread } from '@/utils/spread';

let renderer: (Renderer & { destroy(): void }) | null = null;

afterEach(() => {
  renderer?.destroy();
  renderer?.remove();
  renderer = null;
});

it('pairs the pages again as soon as Separate Cover Page is switched', async () => {
  const r = document.createElement('foliate-fxl') as unknown as NonNullable<typeof renderer>;
  renderer = r;
  r.style.cssText = 'width: 900px; height: 500px';
  document.body.append(r);
  const page = { src: 'srcdoc', data: '<!doctype html><html><body></body></html>' };
  const book = {
    dir: 'ltr',
    rendition: { viewport: { width: 600, height: 1000 } },
    sections: Array.from({ length: 6 }, () => ({ load: async () => page, linear: 'yes' })),
  } as unknown as BookDoc;
  const shown = () => r.getContents().map(({ index }) => index! + 1);
  // As the View menu does: the pages change, the attribute keeps its value.
  const separateCover = (separate: boolean) => {
    setCoverSpread(book, separate);
    r.setAttribute('spread', 'auto');
  };

  await r.open(book);
  separateCover(true);
  await r.goTo({ index: 1 });
  await vi.waitFor(() => expect(shown()).toEqual([2, 3]));

  separateCover(false);
  await vi.waitFor(() => expect(shown()).toEqual([1, 2]));
  await r.next();
  await vi.waitFor(() => expect(shown()).toEqual([3, 4]));

  separateCover(true);
  await vi.waitFor(() => expect(shown()).toEqual([2, 3]));
});
