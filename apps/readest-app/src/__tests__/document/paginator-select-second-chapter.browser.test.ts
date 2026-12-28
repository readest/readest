import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';

let paginator: Renderer | null = null;

beforeAll(async () => {
  await import('foliate-js/paginator.js');
}, 30000);

afterEach(() => {
  paginator?.destroy();
  paginator?.remove();
  paginator = null;
});

const makeSection = (name: string, pages: number) => {
  const body = Array.from(
    { length: pages },
    (_, i) =>
      `<p id="${name}-${i}"${i ? ' style="break-before: column"' : ''}>${name} page ${i}</p>`,
  );
  const html = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><style>body { font: 16px/1.5 serif; }</style></head>
  <body>${body.join('')}</body>
</html>`;
  const src = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
  return { load: () => src, unload: () => {}, size: html.length };
};

const drag = async (doc: Document, dx: number) => {
  const target = doc.body;
  const fire = (type: string, x: number) => {
    const touch = new Touch({ identifier: 1, target, screenX: x, screenY: 300 });
    const touches = type === 'touchend' ? [] : [touch];
    const event = new TouchEvent(type, {
      bubbles: true,
      cancelable: true,
      touches,
      changedTouches: [touch],
    });
    target.dispatchEvent(event);
  };
  fire('touchstart', 600);
  for (let i = 1; i <= 10; i++) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    fire('touchmove', 600 + (dx * i) / 10);
  }
  fire('touchend', 600 + dx);
  await new Promise((resolve) => setTimeout(resolve, 600));
};

// #9817: a chapter ends in the left column and the next one starts in the right one. Each
// has a document and a selection of its own, and only the first one's was looked at.
it.each([
  ['back', 300],
  ['on', -300],
])('stays on the page when a drag that would turn it %s selects text', async (_, dx) => {
  const el = document.createElement('foliate-paginator') as Renderer;
  paginator = el;
  Object.assign(el.style, { width: '1000px', height: '600px', display: 'block' });
  document.body.append(el);
  el.open({ sections: [makeSection('a', 5), makeSection('b', 6)] } as unknown as BookDoc);
  // Its last page is the left one of a spread, with b's first page beside it.
  await el.goTo({ index: 0, anchor: 0.9 });
  expect(el.columnCount).toBe(2);
  const contents = () => el.getContents().find((content) => content.index === 1);
  await vi.waitFor(() => expect(contents()?.doc.getElementById('b-0')).toBeTruthy());
  await new Promise((resolve) => setTimeout(resolve, 500));
  const { doc } = contents()!;
  const word = doc.getElementById('b-0')!;
  const left = () =>
    doc.defaultView!.frameElement!.getBoundingClientRect().left + word.getBoundingClientRect().left;
  const start = left();
  expect(el.primaryIndex).toBe(0);
  expect(start).toBeGreaterThan(500);
  expect(start).toBeLessThan(1000);

  doc.getSelection()!.selectAllChildren(word);
  await drag(doc, dx);
  expect(left()).toBeCloseTo(start, 0);

  // With nothing selected the same drag turns the page.
  doc.getSelection()!.removeAllRanges();
  await drag(doc, dx);
  expect(Math.abs(left() - start)).toBeGreaterThan(400);
});
