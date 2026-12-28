import { afterEach, describe, expect, it } from 'vitest';
import { getHandlePositionsFromRange } from '@/app/reader/utils/annotatorUtil';

// The handles sit at the first and the last character of the selection, also in
// text that runs from right to left (#9768).

const AR = 'كان يا ما كان في قديم الزمان رجل يحب الكتب كثيرا.';
const EN = 'Once upon a time there was someone who loved books.';

let grid: HTMLElement | null = null;
afterEach(() => {
  grid?.remove();
  grid = null;
});

const select = (html: string, dir: string, from: string, to: string) => {
  grid = document.createElement('div');
  grid.id = 'gridcell-rtl';
  grid.dir = dir;
  grid.style.cssText = 'width: 200px; font: 20px/30px serif';
  grid.innerHTML = html;
  document.body.append(grid);
  const text = grid.firstChild as Text;
  const range = document.createRange();
  range.setStart(text, text.data.indexOf(from));
  range.setEnd(text, text.data.indexOf(to) + to.length);
  const charAt = (offset: number) => {
    const char = document.createRange();
    char.setStart(text, offset);
    char.setEnd(text, offset + 1);
    return char.getBoundingClientRect();
  };
  return {
    handles: getHandlePositionsFromRange('rtl', range, false)!,
    first: charAt(range.startOffset),
    last: charAt(range.endOffset - 1),
  };
};

describe('getHandlePositionsFromRange', () => {
  it.each([
    ['an Arabic paragraph', AR, 'rtl', 'يا', 'يحب'],
    ['an Arabic paragraph with its full stop', AR, 'rtl', 'كان', 'كثيرا.'],
    ['an Arabic word in an English line', `The word كتاب is a book.`, 'ltr', 'كتاب', 'كتاب'],
  ])('starts at the right and ends at the left in %s', (_, html, dir, from, to) => {
    const { handles, first, last } = select(html, dir, from, to);
    expect(handles.start.x).toBeCloseTo(first.right, 0);
    expect(handles.end.x).toBeCloseTo(last.left, 0);
  });

  it.each([
    ['an English paragraph', EN, 'ltr', 'upon', 'loved'],
    ['an English word in an Arabic line', `قرأ Readest اليوم`, 'rtl', 'Readest', 'Readest'],
  ])('starts at the left and ends at the right in %s', (_, html, dir, from, to) => {
    const { handles, first, last } = select(html, dir, from, to);
    expect(handles.start.x).toBeCloseTo(first.left, 0);
    expect(handles.end.x).toBeCloseTo(last.right, 0);
  });
});
