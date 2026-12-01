// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { BookMetadata } from '@/libs/document';
import type { OPDSPublication } from '@/types/opds';
import { findExistingBookForPublication } from '@/app/opds/utils/findExistingBook';

const book = (title: string, overrides: Partial<Book> = {}): Book => ({
  hash: overrides.hash ?? title,
  format: 'EPUB',
  title,
  author: '',
  metadata: { title, author: '', language: '' } as BookMetadata,
  createdAt: 0,
  updatedAt: 0,
  ...overrides,
});

const publication = (
  title?: OPDSPublication['metadata']['title'],
  author = 'Author',
): OPDSPublication => ({
  metadata: {
    ...(title ? { title } : {}),
    author: [{ name: author, links: [] }],
  },
  links: [],
  images: [],
});

describe('findExistingBookForPublication', () => {
  it('matches by normalized title', () => {
    expect(
      findExistingBookForPublication(publication('  Some   Title  '), [book('some title')])?.hash,
    ).toBe('some title');
  });

  it('does not require matching authors', () => {
    expect(
      findExistingBookForPublication(publication('Shared Title', 'Author A'), [
        book('Shared Title', { author: 'Author B' }),
      ])?.hash,
    ).toBe('Shared Title');
  });

  it('skips soft-deleted books', () => {
    expect(
      findExistingBookForPublication(publication('Deleted'), [
        book('Deleted', { deletedAt: Date.now() }),
      ]),
    ).toBeNull();
  });

  it('matches a book imported before the interface locale changed', () => {
    vi.stubGlobal('localStorage', { getItem: () => 'ja-JP' });
    try {
      const localized = publication({ en: 'Original title', ja: '巻の題名' });
      const imported = book('ORIGINAL   TITLE', { hash: 'downloaded' });

      expect(findExistingBookForPublication(localized, [imported])).toBe(imported);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not choose between books that match different translations', () => {
    vi.stubGlobal('localStorage', { getItem: () => 'ja-JP' });
    try {
      const localized = publication({ en: 'Original title', ja: '巻の題名' });
      expect(
        findExistingBookForPublication(localized, [book('Original title'), book('巻の題名')]),
      ).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('preserves the first match for an ordinary title', () => {
    const first = book('Shared title', { hash: 'first' });
    expect(
      findExistingBookForPublication(publication('Shared title'), [
        first,
        book('Shared title', { hash: 'second' }),
      ]),
    ).toBe(first);
  });

  it('preserves the first match when only one localized title matches', () => {
    const localized = publication({ en: 'Shared title', ja: '巻の題名' });
    const first = book('Shared title', { hash: 'first' });
    const second = book('Shared title', { hash: 'second' });
    expect(findExistingBookForPublication(localized, [first, second])).toBe(first);
  });

  it('returns null without a title match', () => {
    expect(findExistingBookForPublication(publication(), [book('Untitled')])).toBeNull();
    expect(findExistingBookForPublication(publication('A'), [book('B')])).toBeNull();
  });
});
