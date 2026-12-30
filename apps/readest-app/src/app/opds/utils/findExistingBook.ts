import type { Book } from '@/types/book';
import type { OPDSPublication } from '@/types/opds';

export const normalizeTitle = (title: string | undefined): string =>
  title?.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase() ?? '';

export const getNormalizedTitle = (book: Book): string =>
  normalizeTitle(typeof book.metadata?.title === 'string' ? book.metadata.title : book.title);

export const findExistingBookForPublication = (
  publication: OPDSPublication | null | undefined,
  library: Book[] | null | undefined,
): Book | null => {
  const title = publication?.metadata?.title;
  if (!title || !library?.length) return null;

  if (typeof title === 'string') {
    const normalized = normalizeTitle(title);
    return normalized
      ? (library.find((book) => !book.deletedAt && getNormalizedTitle(book) === normalized) ?? null)
      : null;
  }

  const titles = new Set(
    Object.values(title)
      .filter((value) => typeof value === 'string')
      .map(normalizeTitle)
      .filter(Boolean),
  );
  let match: Book | null = null;
  let matchedTitle = '';
  for (const book of library) {
    const candidateTitle = getNormalizedTitle(book);
    if (book.deletedAt || !titles.has(candidateTitle)) continue;
    if (match) {
      if (matchedTitle !== candidateTitle && match.hash !== book.hash) return null;
      continue;
    }
    match = book;
    matchedTitle = candidateTitle;
  }
  return match;
};
