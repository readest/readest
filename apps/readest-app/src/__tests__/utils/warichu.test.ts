// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { sliceHtml } from '@/utils/warichu';

describe('sliceHtml', () => {
  it('returns the slice of plain text by visible-char positions', () => {
    expect(sliceHtml('Hello', 0, 3)).toBe('Hel');
    expect(sliceHtml('Hello', 2, 5)).toBe('llo');
  });

  it('keeps a fully-enclosing tag intact when the slice covers all visible chars', () => {
    expect(sliceHtml('<b>Hello</b>', 0, 5)).toBe('<b>Hello</b>');
  });

  it('keeps a fully-enclosing tag intact when slicing the prefix', () => {
    expect(sliceHtml('<b>Hello</b>', 0, 2)).toBe('<b>He</b>');
  });

  it('re-emits tags that were open before the slice start', () => {
    // Bug: previously returned "lo</b>" — orphan close tag.
    expect(sliceHtml('<b>Hello</b>', 3, 5)).toBe('<b>lo</b>');
    expect(sliceHtml('<b>Hello</b>', 2, 4)).toBe('<b>ll</b>');
  });

  it('handles nested tags open before the slice', () => {
    expect(sliceHtml('<b><i>Hello</i></b>', 2, 4)).toBe('<b><i>ll</i></b>');
  });

  it('treats HTML entities as one visible character', () => {
    // "A&amp;B" has 3 visible chars: A, &, B
    expect(sliceHtml('A&amp;B', 0, 1)).toBe('A');
    expect(sliceHtml('A&amp;B', 1, 2)).toBe('&amp;');
    expect(sliceHtml('A&amp;B', 0, 2)).toBe('A&amp;');
    expect(sliceHtml('A&amp;B', 2, 3)).toBe('B');
  });

  it('treats a rare kanji of two code units as one visible character', () => {
    expect(sliceHtml('甲<b>𠮷乙</b>', 1, 2)).toBe('<b>𠮷</b>');
    expect(sliceHtml('甲<b>𠮷乙</b>', 2, 3)).toBe('<b>乙</b>');
  });

  it('returns empty string when slice range is empty', () => {
    expect(sliceHtml('Hello', 2, 2)).toBe('');
  });
});
