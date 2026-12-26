// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { bookshelfColumns } from '@/app/library/components/BookshelfStream';

describe('bookshelfColumns', () => {
  it.each([
    // The Xteink S4 is 480 px wide at 219 dpi: three covers there are ~95 px each.
    [350, 2],
    [320, 2],
    // The narrowest common phone width keeps three.
    [360, 3],
    [393, 3],
    [640, 4],
    [768, 6],
    [1280, 8],
    [1536, 12],
  ])('fits %i px with %i columns when automatic', (width, columns) => {
    expect(bookshelfColumns(width, true, 6)).toBe(columns);
  });

  it('keeps the chosen number of columns on a small screen', () => {
    expect(bookshelfColumns(350, false, 3)).toBe(3);
  });
});
