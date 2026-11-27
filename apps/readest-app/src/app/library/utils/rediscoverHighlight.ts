import type { Book, BookNote } from '@/types/book';

export function getQuoteHighlights(notes: BookNote[]): BookNote[] {
  return notes.filter(
    (note) =>
      note.type === 'annotation' &&
      !note.deletedAt &&
      Boolean(note.text?.trim()) &&
      Boolean(note.cfi.trim()),
  );
}
export function pickQuoteHighlight(
  highlights: BookNote[],
  previousId?: string,
  random: () => number = Math.random,
): BookNote | undefined {
  const alternatives = highlights.filter((highlight) => highlight.id !== previousId);

  const candidates = alternatives.length > 0 ? alternatives : highlights;

  if (candidates.length === 0) return undefined;

  const index = Math.floor(random() * candidates.length);
  return candidates[index];
}
export interface QuoteHighlight {
  book: Book;
  highlight: BookNote;
}

export async function loadQuoteHighlights(
  books: Book[],
  loadNotes: (book: Book) => Promise<BookNote[]>,
): Promise<QuoteHighlight[]> {
  const quotes: QuoteHighlight[] = [];

  for (const book of books) {
    if (book.deletedAt) continue;

    const notes = await loadNotes(book);

    for (const highlight of getQuoteHighlights(notes)) {
      quotes.push({ book, highlight });
    }
  }

  return quotes;
}
