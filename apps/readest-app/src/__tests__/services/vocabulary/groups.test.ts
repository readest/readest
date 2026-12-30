// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { relatedWord } from '@/services/vocabulary/groups';
import type { VocabularyEntry } from '@/services/vocabulary/types';

const entry = (key: string, patch: Partial<VocabularyEntry> = {}): VocabularyEntry => ({
  id: `${patch.lang ?? 'en'}:${key}`,
  lang: 'en',
  key,
  word: key,
  state: 'none',
  occurrences: [],
  createdAt: 1,
  modifiedAt: 0,
  deletedAt: null,
  ...patch,
});

/** The saved word suggested for `word`. */
const related = (word: VocabularyEntry, ...saved: VocabularyEntry[]) =>
  relatedWord(Object.fromEntries([word, ...saved].map((e) => [e.id, e])), word)?.key;

describe('relatedWord (#8089)', () => {
  it('finds the base form before another form', () => {
    expect(related(entry('running'), entry('ran'), entry('run'))).toBe('run');
    expect(related(entry('analyses'), entry('analysis'))).toBe('analysis');
  });

  it('finds a form of a base word, and one that shares a base not saved', () => {
    expect(related(entry('run'), entry('ran'))).toBe('ran');
    expect(related(entry('went'), entry('gone'))).toBe('gone');
  });

  it('finds nothing for words that only start alike', () => {
    expect(related(entry('catastrophe'), entry('catalogue'))).toBeUndefined();
  });

  it('skips deleted words and other languages', () => {
    expect(related(entry('ran'), entry('run', { deletedAt: 5 }))).toBeUndefined();
    expect(related(entry('gone'), entry('went', { deletedAt: 5 }))).toBeUndefined();
    expect(related(entry('gone'), entry('went', { lang: 'de' }))).toBeUndefined();
    expect(related(entry('runs', { lang: 'nl' }), entry('run', { lang: 'nl' }))).toBeUndefined();
  });
});
