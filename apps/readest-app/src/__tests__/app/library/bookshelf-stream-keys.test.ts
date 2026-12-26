// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { bookshelfStreamKeys } from '@/app/library/utils/libraryUtils';

describe('bookshelfStreamKeys', () => {
  it('treats the transient empty group as All', () => {
    expect(bookshelfStreamKeys('group=')).toEqual(bookshelfStreamKeys(''));
    expect(bookshelfStreamKeys('group=&sort=title')).toEqual(bookshelfStreamKeys('sort=title'));
  });

  it('changes the navigation key only when the group, shelf or grouping changes', () => {
    const all = bookshelfStreamKeys('').navigationKey;
    const group = bookshelfStreamKeys('group=abc1234&shelf=reading').navigationKey;
    expect(group).not.toBe(all);
    expect(bookshelfStreamKeys('group=abc1234').navigationKey).not.toBe(group);
    expect(bookshelfStreamKeys('groupBy=author').navigationKey).not.toBe(all);
  });

  it('keeps the navigation key across sort, view, search and dialog params', () => {
    const base = bookshelfStreamKeys('group=abc1234').navigationKey;
    for (const search of [
      'group=abc1234&sort=title&order=desc&thenSort=author&thenOrder=asc',
      'group=abc1234&view=list',
      'group=abc1234&q=dune&search=title&mode=fuzzy&matchCase=true&matchDiacritics=true&nearby=1',
      'group=abc1234&editBookshelf=reading&t=1764460800000',
    ]) {
      expect(bookshelfStreamKeys(search).navigationKey, search).toBe(base);
    }
  });

  it('keeps every param but the empty group in the scroll key', () => {
    expect(bookshelfStreamKeys('group=&q=dune&sort=title').scrollKey).toBe('q=dune&sort=title');
    expect(bookshelfStreamKeys('q=dune').scrollKey).not.toBe(
      bookshelfStreamKeys('q=dun').scrollKey,
    );
  });
});
