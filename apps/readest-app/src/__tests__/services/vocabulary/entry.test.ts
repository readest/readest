// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  MAX_OCCURRENCES,
  MAX_SENTENCE_LEN,
  addOccurrence,
  entryId,
  extractSentence,
  mergeEntries,
  normalizeWordKey,
  vocabularyLang,
} from '@/services/vocabulary/entry';
import type { VocabularyEntry, VocabularyOccurrence } from '@/services/vocabulary/types';

const occ = (sentence: string, at: number, extra: Partial<VocabularyOccurrence> = {}) => ({
  sentence,
  at,
  bookHash: 'h1',
  cfi: `epubcfi(/6/2!/4/${at})`,
  ...extra,
});

const entry = (patch: Partial<VocabularyEntry> = {}): VocabularyEntry => ({
  id: 'en:serendipity',
  lang: 'en',
  key: 'serendipity',
  word: 'serendipity',
  state: 'none',
  occurrences: [],
  createdAt: 1,
  modifiedAt: 1,
  deletedAt: null,
  ...patch,
});

describe('normalizeWordKey', () => {
  it('strips edge punctuation and lowercases', () => {
    expect(normalizeWordKey('“Running,”')).toBe('running');
    expect(normalizeWordKey('  Serendipity. ')).toBe('serendipity');
  });
  it('folds curly apostrophes to straight ones', () => {
    expect(normalizeWordKey('Don’t')).toBe("don't");
  });
  it('keeps CJK text and inner hyphens', () => {
    expect(normalizeWordKey('「斟酌」')).toBe('斟酌');
    expect(normalizeWordKey('well-known')).toBe('well-known');
  });
});

describe('entryId', () => {
  it('joins language and key', () => {
    expect(entryId('und', 'run')).toBe('und:run');
  });
});

describe('extractSentence', () => {
  it('caps the context when the selection leaves no room for it', () => {
    const before = `Start. ${'a '.repeat(200)}`;
    const after = ` ${'b '.repeat(200)}end.`;
    for (const len of [MAX_SENTENCE_LEN - 1, MAX_SENTENCE_LEN - 2]) {
      const s = extractSentence(before, 'x'.repeat(len), after);
      expect(s.length).toBeLessThanOrEqual(MAX_SENTENCE_LEN + 2);
    }
  });

  it('caps a selection longer than the limit', () => {
    const long = 'word '.repeat(80).trim();
    const s = extractSentence('Before. Some context ', long, ' after it. Next.');
    expect(s.length).toBeLessThanOrEqual(MAX_SENTENCE_LEN + 2);
    expect(s.startsWith('word word')).toBe(true);
  });

  it('cuts the surrounding text to the sentence holding the word', () => {
    expect(extractSentence('He paused. It was pure ', 'serendipity', ' that we met. Then')).toBe(
      'It was pure serendipity that we met.',
    );
  });
  it('handles CJK terminators', () => {
    expect(extractSentence('他走了。我们必须', '斟酌', '这件事！然后')).toBe(
      '我们必须斟酌这件事！',
    );
  });
  it('falls back to the word when there is no context', () => {
    expect(extractSentence('', 'word', '')).toBe('word');
  });
  it('keeps a long sentence to a window around the word', () => {
    const filler = 'word '.repeat(200);
    const s = extractSentence(filler, 'serendipity', ` ${filler}.`);
    expect(s.length).toBeLessThanOrEqual(MAX_SENTENCE_LEN + 2);
    expect(s).toContain('serendipity');
    expect(s.startsWith('…')).toBe(true);
    expect(s.endsWith('…')).toBe(true);
  });

  it('collapses whitespace and newlines', () => {
    expect(extractSentence('Line one.\n\nThe  ', 'cat', '\n sat.')).toBe('The cat sat.');
  });
});

describe('addOccurrence', () => {
  it('puts the newest first and ignores an identical occurrence', () => {
    let e = addOccurrence(entry(), occ('A cat.', 1));
    e = addOccurrence(e, occ('B cat.', 2));
    e = addOccurrence(e, occ('B cat.', 3, { bookHash: 'h2' }));
    expect(e.occurrences.map((o) => o.sentence)).toEqual(['B cat.', 'B cat.', 'A cat.']);
    // The same sentence in the same book is one occurrence, even at a new CFI
    // (hint markup changes the CFI of a word looked up again).
    const again = addOccurrence(e, occ('A cat.', 4, { cfi: 'epubcfi(/6/2!/4/77)' }));
    expect(again.occurrences.map((o) => [o.sentence, o.at])).toEqual([
      ['A cat.', 4],
      ['B cat.', 3],
      ['B cat.', 2],
    ]);
  });
  it(`keeps at most ${MAX_OCCURRENCES}`, () => {
    let e = entry();
    for (let i = 0; i < MAX_OCCURRENCES + 5; i++) e = addOccurrence(e, occ(`S${i}.`, i));
    expect(e.occurrences).toHaveLength(MAX_OCCURRENCES);
    expect(e.occurrences[0]!.sentence).toBe(`S${MAX_OCCURRENCES + 4}.`);
  });
});

describe('mergeEntries', () => {
  it('merges three copies to one group and hint in any order', () => {
    const copy = (parent: string, at: number, modifiedAt: number, hint: string) =>
      entry({ hint, modifiedAt, group: { parent, at } });
    const a = copy('en:go', 2, 2, 'other');
    const b = copy('en:run', 3, 1, 'old');
    const c = copy('en:run', 1, 4, 'late');
    for (const [x, y, z] of [
      [a, b, c],
      [a, c, b],
      [b, a, c],
      [b, c, a],
      [c, a, b],
      [c, b, a],
    ] as const) {
      expect(mergeEntries(mergeEntries(x, y), z)).toMatchObject({
        hint: 'late',
        group: { parent: 'en:run', at: 3 },
      });
    }
  });

  it('keeps the same display word whatever the argument order', () => {
    const a = entry({ word: 'Serendipity', modifiedAt: 0 });
    const b = entry({ word: 'serendipity', modifiedAt: 0 });
    expect(mergeEntries(a, b).word).toBe(mergeEntries(b, a).word);
  });

  it('takes state and hint from the newer side and unions occurrences', () => {
    const a = entry({
      state: 'learning',
      hint: '意外',
      modifiedAt: 10,
      occurrences: [occ('A.', 5)],
    });
    const b = entry({ state: 'none', modifiedAt: 8, occurrences: [occ('B.', 7)] });
    const m = mergeEntries(a, b);
    expect(m.state).toBe('learning');
    expect(m.hint).toBe('意外');
    expect(m.modifiedAt).toBe(10);
    expect(m.occurrences.map((o) => o.sentence)).toEqual(['B.', 'A.']);
    expect(mergeEntries(b, a)).toEqual(m);
  });
  // A CrossPoint lookup from a book that isn't in the library has no hash, and
  // its word stands in for the sentence.
  it('keeps the same word from two books without a hash apart', () => {
    const fromBook = (title: string, at: number) =>
      occ('Curiouser', at, { bookHash: undefined, bookTitle: title, cfi: undefined });
    const a = entry({ occurrences: [fromBook('Alice', 5)] });
    const b = entry({ occurrences: [fromBook('Looking-Glass', 7), fromBook('Alice', 6)] });
    expect(mergeEntries(a, b).occurrences.map((o) => [o.bookTitle, o.at])).toEqual([
      ['Looking-Glass', 7],
      ['Alice', 6],
    ]);
  });

  it('keeps a delete that is newer than every occurrence', () => {
    const deleted = entry({ deletedAt: 20, modifiedAt: 20, occurrences: [] });
    const old = entry({ state: 'learning', modifiedAt: 10, occurrences: [occ('A.', 5)] });
    const m = mergeEntries(deleted, old);
    expect(m.deletedAt).toBe(20);
    expect(m.occurrences).toEqual([]);
  });
  it('revives a deleted word looked up again after the delete', () => {
    const deleted = entry({ deletedAt: 20, modifiedAt: 20, occurrences: [] });
    // A device that missed the delete still holds the old sentence.
    const relooked = entry({
      state: 'learning',
      modifiedAt: 30,
      occurrences: [occ('New.', 30), occ('Old.', 5)],
    });
    const m = mergeEntries(deleted, relooked);
    expect(m.deletedAt).toBeNull();
    expect(m.occurrences.map((o) => o.sentence)).toEqual(['New.']);
    expect(mergeEntries(relooked, deleted)).toEqual(m);
  });
  it('revives a word looked up after the delete on a device that missed it', () => {
    // Lookups don't move modifiedAt, so the stale copy is older than the delete.
    const deleted = entry({ deletedAt: 20, modifiedAt: 20, occurrences: [] });
    const stale = entry({
      state: 'learning',
      hint: '旧',
      modifiedAt: 15,
      occurrences: [occ('New.', 30), occ('Old.', 5)],
    });
    const m = mergeEntries(deleted, stale);
    expect(m.deletedAt).toBeNull();
    expect(m.state).toBe('none');
    expect(m.hint).toBeUndefined();
    expect(m.occurrences.map((o) => o.sentence)).toEqual(['New.']);
    expect(mergeEntries(stale, deleted)).toEqual(m);
  });
});

describe('vocabularyLang', () => {
  it('uses the base code and falls back to und', () => {
    expect(vocabularyLang('en-US')).toBe('en');
    expect(vocabularyLang('ZH')).toBe('zh');
    expect(vocabularyLang(undefined)).toBe('und');
    expect(vocabularyLang('')).toBe('und');
  });
});

describe('mergeEntries tie-break', () => {
  it('picks the same winner whatever the order when modifiedAt ties', () => {
    const a = entry({ state: 'learning', modifiedAt: 10 });
    const b = entry({ state: 'mastered', modifiedAt: 10 });
    expect(mergeEntries(a, b).state).toBe(mergeEntries(b, a).state);
    const h1 = entry({ state: 'learning', hint: 'x', modifiedAt: 10 });
    const h2 = entry({ state: 'learning', hint: 'y', modifiedAt: 10 });
    expect(mergeEntries(h1, h2).hint).toBe(mergeEntries(h2, h1).hint);
  });
});
