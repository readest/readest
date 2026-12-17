// @vitest-environment node
// Translate To's "Book Language" choice (#8262): each book's AI output and
// translation target is the language the book declares.
import { describe, it, expect } from 'vitest';
import {
  BOOK_LANGUAGE,
  isTranslationAvailable,
  resolveTargetLang,
} from '@/services/translators/utils';
import { getPrimaryLanguage } from '@/utils/book';
import type { Book } from '@/types/book';

const book = (language?: string | string[]) =>
  ({
    format: 'EPUB',
    primaryLanguage: getPrimaryLanguage(language),
    metadata: { language },
  }) as unknown as Book;

describe('resolveTargetLang', () => {
  it('keeps a chosen language, and System Language as empty', () => {
    expect(resolveTargetLang('de', book('fr'))).toBe('de');
    expect(resolveTargetLang('', book('fr'))).toBe('');
    expect(resolveTargetLang(undefined, book('fr'))).toBe('');
  });

  it.each([
    ['fr', 'fr'],
    ['fr-FR', 'fr'],
    ['fra', 'fr'],
    [['ja', 'en'], 'ja'],
    ['zh-TW', 'zh-Hant'],
    ['zh-Hant-TW', 'zh-Hant'],
    ['zh-CN', 'zh-Hans'],
    ['zh', 'zh-Hans'],
  ])('reads Book Language for a book in %j as %s', (language, expected) => {
    expect(resolveTargetLang(BOOK_LANGUAGE, book(language))).toBe(expected);
  });

  // The caller then falls back to the system language.
  it.each([
    [undefined],
    ['und'],
    ['xx-invalid'],
    [[]],
  ])('is empty for Book Language when the book declares %j', (language) => {
    expect(resolveTargetLang(BOOK_LANGUAGE, book(language))).toBe('');
  });

  it('is empty for Book Language without a book', () => {
    expect(resolveTargetLang(BOOK_LANGUAGE, undefined)).toBe('');
  });
});

describe('isTranslationAvailable with Book Language', () => {
  it('is off for a book that is already in its own language', () => {
    expect(isTranslationAvailable(book('fr'), BOOK_LANGUAGE)).toBe(false);
    expect(isTranslationAvailable(book('fr'), 'de')).toBe(true);
  });
});
