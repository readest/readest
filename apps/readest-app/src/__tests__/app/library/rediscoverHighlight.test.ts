import { describe, expect, it } from 'vitest';
import type { Book, BookNote } from '@/types/book';
import {
  getQuoteHighlights,
  pickQuoteHighlight,
  loadQuoteHighlights,
} from '@/app/library/utils/rediscoverHighlight';
function makeNote(overrides: Partial<BookNote> = {}): BookNote {
  return {
    id: 'highlight-1',
    type: 'annotation',
    cfi: 'epubcfi(/6/2!/4/2/1:0)',
    text: 'A passage worth reading again.',
    note: '',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe('getQuoteHighlights', () => {
  it('includes saved highlights with text and a location', () => {
    const highlight = makeNote();

    expect(getQuoteHighlights([highlight])).toEqual([highlight]);
  });

  it('excludes deleted notes, other note types, and missing text or locations', () => {
    const notes = [
      makeNote({ id: 'deleted', deletedAt: 2 }),
      makeNote({ id: 'bookmark', type: 'bookmark' }),
      makeNote({ id: 'excerpt', type: 'excerpt' }),
      makeNote({ id: 'notebook', type: 'notebook' }),
      makeNote({ id: 'ink', type: 'ink' }),
      makeNote({ id: 'empty', text: '' }),
      makeNote({ id: 'whitespace', text: '   ' }),
      makeNote({ id: 'missing-text', text: undefined }),
      makeNote({ id: 'missing-location', cfi: '' }),
      makeNote({ id: 'blank-location', cfi: '   ' }),
    ];

    expect(getQuoteHighlights(notes)).toEqual([]);
  });
});
describe('pickQuoteHighlight', () => {
  it('returns undefined when there are no highlights', () => {
    expect(pickQuoteHighlight([])).toBeUndefined();
  });

  it('returns the only highlight even if it was shown before', () => {
    const highlight = makeNote();

    expect(pickQuoteHighlight([highlight], highlight.id)).toEqual(highlight);
  });

  it('selects a highlight using the supplied random value', () => {
    const first = makeNote({ id: 'first' });
    const second = makeNote({ id: 'second' });

    expect(pickQuoteHighlight([first, second], undefined, () => 0)).toEqual(first);

    expect(pickQuoteHighlight([first, second], undefined, () => 0.99)).toEqual(second);
  });

  it('avoids showing the previous highlight when another is available', () => {
    const first = makeNote({ id: 'first' });
    const second = makeNote({ id: 'second' });

    expect(pickQuoteHighlight([first, second], first.id, () => 0)).toEqual(second);
  });
});

describe('loadQuoteHighlights', () => {
  it('loads highlights with their source books and skips deleted books', async () => {
    const first: Book = {
      hash: 'book-1',
      format: 'EPUB',
      title: 'First book',
      author: 'First author',
      createdAt: 1,
      updatedAt: 1,
    };

    const second: Book = {
      ...first,
      hash: 'book-2',
      title: 'Second book',
    };

    const deleted: Book = {
      ...first,
      hash: 'deleted-book',
      deletedAt: 2,
    };

    const firstNote = makeNote({ id: 'first-note' });
    const secondNote = makeNote({ id: 'second-note' });
    const loadedBooks: string[] = [];

    const result = await loadQuoteHighlights([first, deleted, second], async (book) => {
      loadedBooks.push(book.hash);
      return book.hash === first.hash
        ? [firstNote, makeNote({ id: 'removed', deletedAt: 2 })]
        : [secondNote];
    });

    expect(result).toEqual([
      { book: first, highlight: firstNote },
      { book: second, highlight: secondNote },
    ]);
    expect(loadedBooks).toEqual(['book-1', 'book-2']);
  });
});
