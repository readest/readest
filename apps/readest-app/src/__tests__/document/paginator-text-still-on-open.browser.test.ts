import { afterEach, describe, expect, it, vi } from 'vitest';

import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';

// The browser scrolls to whole pixels only. On a page a fraction of a pixel wider, the text
// moved sideways each time a section was added before it while the book opened (#10199).

const TEXT = 'A line of plain words that says nothing much at all. ';

const makeSection = (paragraphs: number, writingMode: string) => {
  const html = `<!DOCTYPE html><html><head><style>html { writing-mode: ${writingMode} } body { font: 16px/1.5 serif }</style></head><body>${`<p>${TEXT.repeat(4)}</p>`.repeat(paragraphs)}</body></html>`;
  const src = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  return { load: async () => src, unload: () => {}, size: html.length };
};

let paginator: Renderer | undefined;

afterEach(() => {
  paginator?.destroy();
  paginator?.remove();
  paginator = undefined;
});

const PRIMARY = 7;

const open = async (
  [width, height]: [number, number],
  columns: number,
  { dir, writingMode = 'horizontal-tb' }: { dir?: string; writingMode?: string } = {},
) => {
  await import('foliate-js/paginator.js');
  const el = document.createElement('foliate-paginator') as Renderer;
  paginator = el;
  Object.assign(el.style, { position: 'absolute', left: '0', top: '0' });
  Object.assign(el.style, { width: `${width}px`, height: `${height}px` });
  el.setAttribute('max-column-count', String(columns));
  el.setAttribute('max-inline-size', '360px');
  document.body.append(el);
  // Short sections before the one the book opens in, each loaded after it
  const sections = [...Array(PRIMARY).fill(3), 40, 3, 3].map((n) => makeSection(n, writingMode));
  el.open({ dir, sections } as unknown as BookDoc);
  return el;
};

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/** Where the opened section's text is on screen, on each frame until those before it are in. */
const watchText = async (el: Renderer, side: 'left' | 'top' = 'left') => {
  const isIn = (index: number) => el.getContents().some((c) => c.index === index);
  let filled = false;
  await el.goTo({ index: PRIMARY });
  expect(isIn(PRIMARY - 1)).toBe(false);
  el.addEventListener('stabilized', () => {
    filled = isIn(PRIMARY - 1);
  });
  const doc = el.getContents().find((c) => c.index === PRIMARY)!.doc;
  const frame = doc.defaultView!.frameElement!;
  const places: number[] = [];
  for (let after = 0; after < 5; ) {
    await nextFrame();
    const text = doc.querySelector('p')!.getBoundingClientRect();
    places.push(frame.getBoundingClientRect()[side] + text[side]);
    if (filled) after++;
  }
  return places;
};

describe('text on a page of a fractional width, while a book opens', () => {
  for (const columns of [1, 2, 3])
    for (const dir of ['ltr', 'rtl'])
      it(`stays where it is (${columns} columns, ${dir})`, async () => {
        const el = await open([columns * 360 + 0.4, 600], columns, { dir });
        const places = await watchText(el);
        expect(Math.max(...places) - Math.min(...places)).toBeLessThan(0.1);
      });

  it('stays where it is (vertical text)', async () => {
    const el = await open([500, 600.4], 1, { writingMode: 'vertical-rl' });
    const places = await watchText(el, 'top');
    expect(Math.max(...places) - Math.min(...places)).toBeLessThan(0.1);
  });

  for (const [side, writingMode, columns] of [
    ['width', 'horizontal-tb', 2],
    ['height', 'horizontal-tb', 2],
    ['width', 'vertical-rl', 1],
    ['height', 'vertical-rl', 1],
  ] as const)
    it(`is laid out once for a new ${side} (${writingMode})`, async () => {
      const el = await open([500.4, 600.4], columns, { writingMode });
      await watchText(el);
      const render = vi.spyOn(el as unknown as { render: () => void }, 'render');
      el.style[side] = '480.4px';
      for (let i = 0; i < 10; i++) await nextFrame();
      expect(render).toHaveBeenCalledTimes(1);
    });
});
