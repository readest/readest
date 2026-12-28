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

// The section waits for this image, and then for the finger to lift, before it is laid out.
const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

const makeSection = (name: string, pages: number, background = '') => {
  const page = (i: number) =>
    `<p${i ? ' style="break-before: column"' : ''}>${name} ${i}. ${'Lorem ipsum '.repeat(30)}</p>`;
  const html = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><style>body { font: 16px/1.5 serif; ${background} }</style></head>
  <body>${Array.from({ length: pages }, (_, i) => page(i)).join('')}</body>
</html>`;
  const src = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
  return { load: () => src, unload: () => {}, size: html.length };
};

const touch = (el: Renderer, type: string) => {
  const point = new Touch({ identifier: 1, target: el, screenX: 300, screenY: 300 });
  const touches = type === 'touchend' ? [] : [point];
  el.dispatchEvent(
    new TouchEvent(type, { bubbles: true, cancelable: true, touches, changedTouches: [point] }),
  );
};

const frames = async (n: number) => {
  for (let i = 0; i < n; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
};

// #9816: closing the sidebar while the next chapter still loaded left that chapter in
// columns for the narrower page, or here in one column on a page of two.
it.each([
  ['wider', 640, 1000, 4],
  ['narrower', 1000, 640, 5],
])('lays out a chapter that loads while the page gets %s', async (_, before, after, pages) => {
  const el = document.createElement('foliate-paginator') as Renderer;
  paginator = el;
  Object.assign(el.style, { width: `${before}px`, height: '600px', display: 'block' });
  document.body.append(el);
  // Far enough ahead to wait for the finger, and near enough to be loaded.
  let nextLoaded = false;
  el.addEventListener('load', (e) => {
    if ((e as CustomEvent).detail.index !== 1) return;
    nextLoaded = true;
    touch(el, 'touchstart');
  });
  el.open({
    sections: [makeSection('a', pages), makeSection('b', 4, `background: url(${PIXEL})`)],
  } as unknown as BookDoc);
  await el.goTo({ index: 0 });
  expect(el.columnCount).toBe(before > 720 ? 2 : 1);
  await vi.waitFor(() => expect(nextLoaded).toBe(true), { timeout: 5000 });
  await frames(3);
  el.style.width = `${after}px`;
  await frames(5);
  expect(el.columnCount).toBe(after > 720 ? 2 : 1);
  touch(el, 'touchend');
  await vi.waitFor(() => {
    const width = (index: number) => {
      const { doc } = el.getContents().find((content) => content.index === index)!;
      return doc.documentElement.style.columnWidth;
    };
    expect(width(0)).toMatch(/px$/);
    expect(width(1)).toMatch(/px$/);
    expect(width(1)).toBe(width(0));
  });
});
