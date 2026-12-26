// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { findContainsMatches } from '@/utils/containsSearch';

describe('findContainsMatches', () => {
  it('maps offsets only for hits and folds repeated letters once', ({ onTestFinished }) => {
    const text = 'धनिया के दोनों हाथ गोबर से भरे थे।';
    const options = { matchCase: false, matchDiacritics: false };
    const lower = vi.spyOn(String.prototype, 'toLocaleLowerCase');
    onTestFinished(() => lower.mockRestore());

    expect([...findContainsMatches(text, 'होरी', options, 'hi')]).toEqual([]);
    expect(lower).toHaveBeenCalledTimes(2); // query and text

    lower.mockClear();
    expect([...findContainsMatches(text, 'गोबर', options, 'hi')]).toEqual([{ start: 19, end: 23 }]);
    expect(lower.mock.calls.length).toBeLessThanOrEqual(2 + new Set(text).size);
  });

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

  it.each([
    // Turkish drops the dot of a decomposed İ.
    ['tr', 'I\u0307stanbul bir liman.', 'LİMAN', 'liman'],
    ['tr', 'Gezimiz I\u0307stanbul içinde.', 'istanbul', 'I\u0307stanbul'],
    // Lithuanian adds one to an accented I, J or Į.
    ['lt', 'I\u0301rašas yra uostas.', 'UOSTAS', 'uostas'],
    ['lt', 'J\u0303 ir I\u0328\u0301 yra uostas.', 'uostas', 'uostas'],
  ])('keeps source offsets after a capital its mark lowercases differently (%s: %j)', (locale, text, query, expected) => {
    for (const matchDiacritics of [true, false]) {
      const matches = [
        ...findContainsMatches(text, query, { matchCase: false, matchDiacritics }, locale),
      ];
      expect(matches.map(({ start, end }) => text.slice(start, end))).toEqual([expected]);
    }
  });

  it('still tells an accented capital from the plain letter with matchDiacritics', () => {
    for (const locale of ['en', 'lt']) {
      expect([
        ...findContainsMatches(
          'I\u0301 i',
          'i',
          { matchCase: false, matchDiacritics: true },
          locale,
        ),
      ]).toEqual([{ start: 3, end: 4 }]);
    }
  });
});
