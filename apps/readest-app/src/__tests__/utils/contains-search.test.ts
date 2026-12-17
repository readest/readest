// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { findContainsMatches } from '@/utils/containsSearch';

describe('findContainsMatches', () => {
  it('preserves UTF-16 source offsets while applying case and diacritic options independently', () => {
    const text = 'Cafe\u0301 cafe CAFÉ';

    expect([
      ...findContainsMatches(text, 'cafe', { matchCase: false, matchDiacritics: false }, 'en'),
    ]).toEqual([
      { start: 0, end: 5 },
      { start: 6, end: 10 },
      { start: 11, end: 15 },
    ]);
    expect([
      ...findContainsMatches(text, 'cafe', { matchCase: false, matchDiacritics: true }, 'en'),
    ]).toEqual([{ start: 6, end: 10 }]);
    expect([
      ...findContainsMatches(text, 'Cafe', { matchCase: true, matchDiacritics: false }, 'en'),
    ]).toEqual([{ start: 0, end: 5 }]);
    expect([
      ...findContainsMatches(text, 'Cafe', { matchCase: true, matchDiacritics: true }, 'en'),
    ]).toEqual([]);
    expect([
      ...findContainsMatches(text, 'Cafe\u0301', { matchCase: true, matchDiacritics: true }, 'en'),
    ]).toEqual([{ start: 0, end: 5 }]);
  });

  it('keeps source offsets when a dropped soft hyphen offsets a lengthening fold', () => {
    // U+00AD is removed while İ lowercases to i + U+0307: same total length.
    expect([
      ...findContainsMatches(
        '\u00ADİ',
        '\u0130',
        { matchCase: false, matchDiacritics: true },
        'en',
      ),
    ]).toEqual([{ start: 1, end: 2 }]);
  });

  it('ignores soft hyphens when both matchCase and matchDiacritics are enabled', () => {
    expect([
      ...findContainsMatches(
        'pro\u00ADgram',
        'program',
        { matchCase: true, matchDiacritics: true },
        'en',
      ),
    ]).toEqual([{ start: 0, end: 8 }]);
    expect([
      ...findContainsMatches(
        'program',
        'pro\u00ADgram',
        { matchCase: true, matchDiacritics: true },
        'en',
      ),
    ]).toEqual([{ start: 0, end: 7 }]);
  });

  it('keeps source offsets when NFD expansion cancels a stripped combining mark', () => {
    // 가 expands to 2 Jamo under NFD while e\u0301 loses its combining mark: same total length.
    expect([
      ...findContainsMatches('가e\u0301x', 'e', { matchCase: false, matchDiacritics: false }, 'en'),
    ]).toEqual([{ start: 1, end: 3 }]);
    // U+2F800 (two code units) folds to U+4E3D (one) under NFD.
    expect([
      ...findContainsMatches(
        '가e\u{2F800}',
        'e',
        { matchCase: false, matchDiacritics: false },
        'en',
      ),
    ]).toEqual([{ start: 1, end: 2 }]);
  });
});
