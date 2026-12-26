// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';
import { pageMargins } from '@/app/reader/utils/pageMargins';

// Sections 1 and 2 form the second spread, after a cover shown alone.
const sections = [{ id: 'cover' }, { id: 'a' }, { id: 'b' }];
const book = { sections, dir: 'ltr' } as unknown as BookDoc;
const sides = ['center', 'left', 'right'] as const;
const renderer = (width: number, height: number) =>
  ({
    scrolled: false,
    getAttribute: (name: string) => (name === 'spread' ? 'auto' : null),
    getSpreadOf: (section: (typeof sections)[number]) => {
      const i = sections.indexOf(section);
      return { index: i ? 1 : 0, side: sides[i]! };
    },
    getBoundingClientRect: () => new DOMRect(0, 0, width, height),
  }) as unknown as Renderer;
const edges = { top: 10, bottom: 50, left: 30, right: 40 };

it('keeps the inside edge and evens out top and bottom on a page shown in a spread', () => {
  expect(pageMargins(book, renderer(1200, 800), 1, edges)).toEqual({
    top: 10,
    bottom: 10,
    left: 30,
    right: 0,
  });
});

// Fixed layout shows one page at a time when the box is more than 1.2 times
// taller than wide, even with spreads on Auto.
it('trims every side of a page shown alone in a portrait box', () => {
  expect(pageMargins(book, renderer(400, 800), 1, edges)).toEqual(edges);
  expect(pageMargins(book, renderer(400, 800), 2, edges)).toEqual(edges);
});
