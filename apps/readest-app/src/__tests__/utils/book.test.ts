// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  formatSeries,
  getBookDataAttributes,
  getBookDocPageCount,
  getBookPageCount,
  isLastNameFirst,
  markBookDeleted,
  parseSeriesPosition,
} from '@/utils/book';
import { pickFresherReadingStatus } from '@/app/library/utils/libraryUtils';
import { buildFeedBookUrl } from '@/services/rss/feedBookUrl';
import type { Book } from '@/types/book';
import type { BookDoc } from '@/libs/document';

describe('formatSeries', () => {
  it('returns an empty string when there is no series name', () => {
    expect(formatSeries(undefined)).toBe('');
    expect(formatSeries('')).toBe('');
    expect(formatSeries('   ')).toBe('');
  });

  it('returns an empty string when only an index is present', () => {
    expect(formatSeries(undefined, 3)).toBe('');
  });

  it('returns the trimmed series name when no index is present', () => {
    expect(formatSeries('Harry Potter')).toBe('Harry Potter');
    expect(formatSeries('  The Expanse  ')).toBe('The Expanse');
  });

  it('appends the series number when an index is present', () => {
    expect(formatSeries('Harry Potter', 3)).toBe('Harry Potter #3');
    expect(formatSeries('Star Wars', 0)).toBe('Star Wars #0');
    expect(formatSeries('  The Expanse  ', 2)).toBe('The Expanse #2');
  });

  it('supports fractional series indices', () => {
    expect(formatSeries('The Expanse', 1.5)).toBe('The Expanse #1.5');
  });

  it('omits the number when the index is negative or not a finite number', () => {
    expect(formatSeries('Harry Potter', -1)).toBe('Harry Potter');
    expect(formatSeries('Harry Potter', Number.NaN)).toBe('Harry Potter');
  });

  it('accepts an index persisted as a string by the metadata edit form', () => {
    // Libraries edited before the form coerced numbers hold "2", synced across
    // devices; the badge must not drop the index for those books.
    expect(formatSeries('Harry Potter', '2' as unknown as number)).toBe('Harry Potter #2');
    expect(formatSeries('Harry Potter', 'abc' as unknown as number)).toBe('Harry Potter');
  });
});

// #7863: one name written last name first, the way stores and calibre fill dc:creator.
describe('isLastNameFirst', () => {
  it('matches a name written last name first', () => {
    for (const name of [
      'Hale, Tessa',
      'Le Guin, Ursula K.',
      'Tolkien, J. R. R.',
      'Doyle, Arthur Conan',
      'García Márquez, Gabriel',
    ]) {
      expect(isLastNameFirst(name), name).toBe(true);
      expect(isLastNameFirst(name, 'de'), name).toBe(true);
    }
  });

  it('rejects two people joined by a comma', () => {
    expect(isLastNameFirst('John Smith, Jane Doe')).toBe(false);
    expect(isLastNameFirst('J.K. Rowling, Stephen King')).toBe(false);
    expect(isLastNameFirst('Stephen King, J.K. Rowling')).toBe(false);
    expect(isLastNameFirst('村上春树, 林少华')).toBe(false);
  });

  it("rejects the joins Readest writes in the book's language", () => {
    // Malayalam, Mongolian and Maori join two authors with a bare comma.
    expect(isLastNameFirst('ബഷീർ, തകഴി', 'ml')).toBe(false);
    expect(isLastNameFirst('Hale, Tessa', 'mn')).toBe(false);
    expect(isLastNameFirst('Hale, Tessa', 'mi')).toBe(false);
    // Three authors: one comma and the language's conjunction.
    expect(isLastNameFirst('Platon, Homer und Vergil', 'de')).toBe(false);
    expect(isLastNameFirst('Platón, Homero y Virgilio', 'es')).toBe(false);
    // Spanish "y" turns "e" before an i sound.
    expect(isLastNameFirst('Platón, Homero e Isabel', 'es')).toBe(false);
    expect(isLastNameFirst('Hale, Tessa and Plato', 'en')).toBe(false);
    expect(isLastNameFirst('Hale, Tessa & Plato')).toBe(false);
  });
});

describe('parseSeriesPosition', () => {
  it('parses a numeric position, including zero', () => {
    expect(parseSeriesPosition('2')).toBe(2);
    expect(parseSeriesPosition('1.5')).toBe(1.5);
    expect(parseSeriesPosition('0')).toBe(0);
    expect(parseSeriesPosition(0)).toBe(0);
  });

  it('returns undefined for a missing or unparsable position', () => {
    expect(parseSeriesPosition(undefined)).toBeUndefined();
    expect(parseSeriesPosition('')).toBeUndefined();
    expect(parseSeriesPosition(Number.NaN)).toBeUndefined();
  });
});

describe('getBookDataAttributes (#5776)', () => {
  // Custom Reader UI CSS reads these with attr() to surface "Series #2 - Title"
  // in the running header / header bar. Series attributes must be absent (not
  // empty) for standalone books so `[data-book-series]` presence checks work.
  it('exposes the title and omits series attributes for a standalone book', () => {
    expect(getBookDataAttributes('Dune', {})).toEqual({
      'data-book-title': 'Dune',
      'data-book-series': undefined,
      'data-book-series-index': undefined,
    });
    expect(getBookDataAttributes('Dune', undefined)['data-book-series']).toBeUndefined();
  });

  it('exposes the trimmed series name and its index', () => {
    expect(
      getBookDataAttributes('Leviathan Wakes', { series: ' The Expanse ', seriesIndex: 1 }),
    ).toEqual({
      'data-book-title': 'Leviathan Wakes',
      'data-book-series': 'The Expanse',
      'data-book-series-index': 1,
    });
  });

  it('keeps fractional indices', () => {
    expect(
      getBookDataAttributes('Novella', { series: 'The Expanse', seriesIndex: 1.5 })[
        'data-book-series-index'
      ],
    ).toBe(1.5);
  });

  it('keeps a zero index (a prequel numbered #0)', () => {
    expect(
      getBookDataAttributes('T', { series: 'S', seriesIndex: 0 })['data-book-series-index'],
    ).toBe(0);
  });

  it('omits the index when it is missing or not finite', () => {
    expect(getBookDataAttributes('T', { series: 'S' })['data-book-series-index']).toBeUndefined();
    expect(
      getBookDataAttributes('T', { series: 'S', seriesIndex: Number.NaN })[
        'data-book-series-index'
      ],
    ).toBeUndefined();
  });

  it('omits the index when there is no series to index into', () => {
    expect(getBookDataAttributes('T', { seriesIndex: 3 })).toEqual({
      'data-book-title': 'T',
      'data-book-series': undefined,
      'data-book-series-index': undefined,
    });
  });

  it('omits the title attribute when the book has no title yet', () => {
    // SectionInfo renders before bookData resolves; no attribute beats an empty one.
    expect(
      getBookDataAttributes(undefined, { series: 'S', seriesIndex: 1 })['data-book-title'],
    ).toBeUndefined();
    expect(getBookDataAttributes('', { series: 'S' })['data-book-title']).toBeUndefined();
  });

  it('drops a whitespace-only series along with its index', () => {
    expect(getBookDataAttributes('T', { series: '   ', seriesIndex: 2 })).toEqual({
      'data-book-title': 'T',
      'data-book-series': undefined,
      'data-book-series-index': undefined,
    });
  });

  it('omits negative and infinite indices', () => {
    expect(
      getBookDataAttributes('T', { series: 'S', seriesIndex: -1 })['data-book-series-index'],
    ).toBeUndefined();
    expect(
      getBookDataAttributes('T', { series: 'S', seriesIndex: Number.POSITIVE_INFINITY })[
        'data-book-series-index'
      ],
    ).toBeUndefined();
  });

  it('accepts an index persisted as a string by the metadata edit form', () => {
    expect(
      getBookDataAttributes('T', { series: 'S', seriesIndex: '2' as unknown as number })[
        'data-book-series-index'
      ],
    ).toBe(2);
    expect(
      getBookDataAttributes('T', { series: 'S', seriesIndex: 'abc' as unknown as number })[
        'data-book-series-index'
      ],
    ).toBeUndefined();
  });

  it('does not throw on a non-string series from a corrupt or foreign metadata row', () => {
    // Persisted metadata is not runtime-validated (backup restore, sync index);
    // a bad row must not make the reader header unrenderable.
    expect(getBookDataAttributes('T', { series: 42 as unknown as string, seriesIndex: 1 })).toEqual(
      {
        'data-book-title': 'T',
        'data-book-series': undefined,
        'data-book-series-index': undefined,
      },
    );
  });
});

describe('markBookDeleted', () => {
  const makeBook = (over: Partial<Book> = {}): Book =>
    ({
      hash: 'hash-1',
      format: 'EPUB',
      title: 'Book',
      updatedAt: 100,
      progress: [3, 10],
      downloadedAt: 50,
      coverDownloadedAt: 50,
      ...over,
    }) as Book;

  it('stamps the delete on updatedAt so the whole-row sync merge keeps the tombstone', () => {
    // The cloud merge is last-write-wins on `updatedAt`. A delete used to leave
    // it alone, so the row's own older page-turn progress won the merge, the
    // tombstone was cleared, and the book (with its progress) came back — the
    // purge looked like it did nothing (#6663).
    const book = makeBook();
    markBookDeleted(book, 200, true);
    expect(book.deletedAt).toBe(200);
    expect(book.fileSyncDeletionRequestedAt).toBe(200);
    expect(book.downloadedAt).toBeNull();
    expect(book.coverDownloadedAt).toBeNull();
    expect(book.updatedAt).toBe(200);
    expect(book.progress).toBeNull();
  });

  it.each([
    [true, null, 200],
    [false, 'custom', 150],
  ])('a feed keeps its custom cover unless purged (purge %s, #9348)', (purge, coverHash, stamp) => {
    // The cloud merges the cover on its own clock: without a newer stamp the
    // old cover came back once the feed was subscribed to again.
    const url = buildFeedBookUrl('https://example.org/feed.xml');
    const feed = makeBook({ url, coverHash: 'custom', coverUpdatedAt: 150 });
    markBookDeleted(feed, 200, purge);
    expect(feed.coverHash).toBe(coverHash);
    expect(feed.coverUpdatedAt).toBe(stamp);
  });

  it('a purged book file keeps its cover, which its file brings back', () => {
    const book = makeBook({ coverHash: 'custom', coverUpdatedAt: 150 });
    markBookDeleted(book, 200, true);
    expect(book.coverHash).toBe('custom');
  });

  it('never lowers a future-dated updatedAt, so the tombstone still outranks the cloud row', () => {
    // A peer with a fast clock can leave `updatedAt` ahead of this device's
    // now. Lowering it would let that cloud row win the merge (ties go to the
    // cloud), clearing `deletedAt` again.
    const book = makeBook({ updatedAt: 500 });
    markBookDeleted(book, 200, false);
    expect(book.deletedAt).toBe(200);
    expect(book.updatedAt).toBeGreaterThan(500);
  });

  it('clears the reading status on a purge, ahead of any stamp a peer left', () => {
    // Re-importing the book brings this row back, "Finished" badge included.
    const book = makeBook({ readingStatus: 'finished', readingStatusUpdatedAt: 500 });
    const peer = { ...book };
    markBookDeleted(book, 200, true);
    expect(book.readingStatus).toBeUndefined();
    expect(pickFresherReadingStatus(peer, book).readingStatus).toBeUndefined();
  });

  it('keeps the reading progress and status on a plain delete', () => {
    const book = makeBook({ readingStatus: 'finished', readingStatusUpdatedAt: 100 });
    markBookDeleted(book, 200, false);
    expect(book.deletedAt).toBe(200);
    expect(book.progress).toEqual([3, 10]);
    expect(book.readingStatus).toBe('finished');
    expect(book.readingStatusUpdatedAt).toBe(100);
  });
});

describe('getBookDocPageCount (#6662)', () => {
  const doc = (sections: { size: number; linear?: string }[], layout?: string) =>
    ({ sections, rendition: { layout } }) as unknown as BookDoc;

  it('counts reflowable pages the way the reader does: 1500 bytes of linear text a page', () => {
    expect(getBookDocPageCount(doc([{ size: 2000 }, { size: 1100 }]), 'EPUB')).toBe(3);
  });

  it('leaves non-linear sections out of a reflowable count', () => {
    expect(getBookDocPageCount(doc([{ size: 1500 }, { size: 9000, linear: 'no' }]), 'EPUB')).toBe(
      1,
    );
  });

  it('counts one page per section for fixed-layout books', () => {
    const sections = [{ size: 10 }, { size: 10 }, { size: 10, linear: 'no' }];
    expect(getBookDocPageCount(doc(sections, 'pre-paginated'), 'EPUB')).toBe(3);
    expect(getBookDocPageCount(doc(sections), 'PDF')).toBe(3);
    expect(getBookDocPageCount(doc(sections), 'CBZ')).toBe(3);
  });

  it('is unknown when the document exposes no sections', () => {
    expect(getBookDocPageCount(doc([]), 'EPUB')).toBeUndefined();
    expect(getBookDocPageCount(doc([{ size: 0 }]), 'EPUB')).toBeUndefined();
  });
});

describe('getBookPageCount (#6662)', () => {
  const book = (overrides: Partial<Book>) =>
    ({
      hash: 'h',
      format: 'EPUB',
      title: '',
      author: '',
      createdAt: 0,
      updatedAt: 0,
      ...overrides,
    }) as Book;

  it('prefers the total the reader laid out', () => {
    expect(getBookPageCount(book({ progress: [3, 120], pageCount: 118 }))).toBe(120);
  });

  it('falls back to the count recorded at import for an unopened book', () => {
    expect(getBookPageCount(book({ pageCount: 118 }))).toBe(118);
  });

  it('is unknown when neither is set', () => {
    expect(getBookPageCount(book({}))).toBeUndefined();
  });
});
