// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { getBookWithUpdatedMetadata, isBookLanguageSet } from '@/utils/book';
import { Book } from '@/types/book';
import { BookMetadata } from '@/libs/document';

const makeBook = (): Book =>
  ({
    hash: 'abc123',
    format: 'EPUB',
    title: 'Old Title',
    author: 'Old Author',
    coverImageUrl: 'old-cover-url',
    updatedAt: 1000,
    primaryLanguage: 'en',
    metadata: {
      title: 'Old Title',
      author: 'Old Author',
      language: 'en',
      coverImageUrl: 'old-cover-url',
    },
  }) as Book;

describe('getBookWithUpdatedMetadata', () => {
  it('returns a new book object without mutating the input', () => {
    const book = makeBook();
    const editedMeta: BookMetadata = {
      title: 'New Title',
      author: 'New Author',
      language: 'fr',
      coverImageUrl: 'new-cover-url',
    };

    const updated = getBookWithUpdatedMetadata(book, editedMeta);

    // A fresh reference is required so React.memo'd <BookCover> detects the
    // change. The original cover-refresh bug mutated `book` in place, so the
    // memo's previous snapshot pointed to the same object and skipped re-render.
    expect(updated).not.toBe(book);
    expect(updated.metadata).not.toBe(book.metadata);

    // Input must be left untouched.
    expect(book.title).toBe('Old Title');
    expect(book.author).toBe('Old Author');
    expect(book.coverImageUrl).toBe('old-cover-url');
    expect(book.updatedAt).toBe(1000);
    expect(book.metadata?.coverImageUrl).toBe('old-cover-url');
  });

  it('applies the edited cover, title, author and language on the metadata clock', () => {
    const book = makeBook();
    const editedMeta: BookMetadata = {
      title: 'New Title',
      author: 'New Author',
      language: 'fr',
      coverImageUrl: 'new-cover-url',
    };

    const updated = getBookWithUpdatedMetadata(book, editedMeta);

    expect(updated.coverImageUrl).toBe('new-cover-url');
    expect(updated.title).toBe('New Title');
    expect(updated.author).toBe('New Author');
    expect(updated.primaryLanguage).toBe('fr');
    expect(updated.metadataUpdatedAt).toBeGreaterThan(book.updatedAt);
    // updatedAt is the Date Read sort key; editing metadata is not reading (#6414).
    expect(updated.updatedAt).toBe(book.updatedAt);
  });

  it('prefers a blob cover URL over the plain cover URL', () => {
    const book = makeBook();
    const editedMeta: BookMetadata = {
      title: 'Old Title',
      author: 'Old Author',
      language: 'en',
      coverImageBlobUrl: 'blob:new-cover',
      coverImageUrl: 'http-cover-url',
    };

    const updated = getBookWithUpdatedMetadata(book, editedMeta);

    expect(updated.coverImageUrl).toBe('blob:new-cover');
  });

  it('keeps the existing cover when the edit does not change it', () => {
    const book = makeBook();
    const editedMeta: BookMetadata = {
      title: 'New Title',
      author: 'Old Author',
      language: 'en',
    };

    const updated = getBookWithUpdatedMetadata(book, editedMeta);

    expect(updated.coverImageUrl).toBe('old-cover-url');
  });

  it('immutably applies and clears user tags', () => {
    const book = { ...makeBook(), tags: ['Old'] };
    const tags = ['Favorite', 'Reference'];

    const updated = getBookWithUpdatedMetadata(book, book.metadata!, tags);
    const cleared = getBookWithUpdatedMetadata(book, book.metadata!, []);

    expect(updated.tags).toEqual(tags);
    expect(updated.tags).not.toBe(tags);
    expect(cleared.tags).toEqual([]);
    expect(book.tags).toEqual(['Old']);
  });
});

describe('isBookLanguageSet', () => {
  const bookIn = (language?: string | string[]) =>
    ({ metadata: { ...makeBook().metadata!, language } }) as Book;

  it('is true for a language the file does not declare', () => {
    expect(isBookLanguageSet(bookIn('en'), undefined)).toBe(true);
    expect(isBookLanguageSet(bookIn('tr'), 'en-US')).toBe(true);
  });

  it('is false for the language read from the file', () => {
    expect(isBookLanguageSet(bookIn('en-US'), 'en-US')).toBe(false);
    expect(isBookLanguageSet(bookIn(['en', 'fr']), ['en', 'fr'])).toBe(false);
  });

  it('is false without a usable language', () => {
    expect(isBookLanguageSet(bookIn(undefined), undefined)).toBe(false);
    expect(isBookLanguageSet(bookIn(''), 'de')).toBe(false);
    // The reader rewrites the file's `English` to `en`; the book keeps the name.
    expect(isBookLanguageSet(bookIn('English'), 'en')).toBe(false);
    expect(isBookLanguageSet({}, 'en')).toBe(false);
  });
});
