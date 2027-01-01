import { cleanup, renderHook } from '@testing-library/react';
import * as CFI from 'foliate-js/epubcfi.js';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';

import { useFormFields } from '@/app/reader/hooks/useFormFields';
import { withFormValue } from '@/app/reader/utils/formFields';
import type { BookDoc } from '@/libs/document';
import { useBookDataStore } from '@/store/bookDataStore';
import type { BookNote } from '@/types/book';
import type { FoliateView, Renderer } from '@/types/view';

const env = vi.hoisted(() => ({ envConfig: {} }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => env }));

// A chapter with a long answer grows as it opens (#10222). Grown only after
// the page was placed, the book opened a little further back each time.

const field = '<p>Why the Moon?</p><textarea rows="3" style="line-height: 20px"></textarea>';
const lines = Array.from({ length: 40 }, (_, i) => `<p id="p${i}">Paragraph ${i}</p>`).join('');
const html = `<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>Quiz</title><style>body { font: 16px/1.5 serif; }</style></head>
  <body>${field}${lines}</body>
</html>`;

let renderer: Renderer | null = null;
const frames = async (n: number) => {
  for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r));
};
const close = () => {
  cleanup();
  renderer?.destroy();
  renderer?.remove();
  renderer = null;
};

beforeAll(async () => {
  await import('foliate-js/paginator.js');
}, 30000);
afterEach(close);

const seed = (booknotes: BookNote[]) =>
  useBookDataStore.setState({
    booksData: {
      h1: {
        id: 'h1',
        book: null,
        file: null,
        bookDoc: null,
        isFixedLayout: false,
        config: { booknotes, updatedAt: 0 },
      },
    },
  });

// Opens the chapter there and returns the first paragraph on the page.
const openAt = async (id: string) => {
  const el = document.createElement('foliate-paginator') as Renderer;
  renderer = el;
  el.style.cssText = 'position: absolute; inset: 0 auto auto 0; width: 1000px; height: 600px';
  document.body.append(el);
  el.setAttribute('max-inline-size', '720px');
  el.setAttribute('max-column-count', '2');
  const view = Object.assign(new EventTarget(), {
    renderer: el,
    getCFI: (index: number) => CFI.fake.fromIndex(index),
  });
  el.addEventListener('load', (e) =>
    view.dispatchEvent(new CustomEvent('load', { detail: (e as CustomEvent).detail })),
  );
  renderHook(() => useFormFields('h1-key', view as unknown as FoliateView));
  const src = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
  el.open({
    dir: 'ltr',
    sections: [{ load: () => src, unload: () => {}, size: html.length }],
  } as unknown as BookDoc);
  const anchor = (doc: Document) => {
    const range = doc.createRange();
    range.selectNodeContents(doc.getElementById(id)!);
    return range;
  };
  await el.goTo({ index: 0, anchor });
  await frames(12);

  const { doc } = el.getContents()[0]!;
  const page = el.getBoundingClientRect();
  const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
  const first = Array.from(doc.querySelectorAll('p[id]')).find(
    (p) => frame.x + p.getBoundingClientRect().x >= page.x,
  )!;
  return { first: first.id, height: doc.querySelector('textarea')!.offsetHeight };
};

test('a book with a long answer opens again on the page it was left on', async () => {
  const doc = new DOMParser().parseFromString(html, 'application/xhtml+xml');
  const cfi = CFI.joinIndir(
    CFI.fake.fromIndex(0),
    CFI.fromElements([doc.querySelector('textarea')!])[0]!,
  );
  seed(withFormValue([], cfi, 'row\n'.repeat(15), 1));

  const left = await openAt('p30');
  expect(left.height).toBeGreaterThan(300);
  close();
  const again = await openAt(left.first);
  expect(again.first).toBe(left.first);
});
