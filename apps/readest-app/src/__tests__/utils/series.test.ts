// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';

import type { Book, BookFormat } from '@/types/book';
import { missingBetween, nextInSeries, otherEdition, seriesProgress } from '@/utils/series';

let clock = 0;
const book = (seriesIndex: number | undefined, overrides: Partial<Book> = {}): Book => ({
  hash: `${seriesIndex}-${++clock}`,
  format: 'EPUB',
  title: `#${seriesIndex}`,
  author: '',
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
  metadata: {
    title: '',
    author: '',
    language: 'en',
    series: 'Harbour Stories',
    seriesIndex,
    ...overrides.metadata,
  },
});
const comic = (name: string, overrides: Partial<Book> = {}) => {
  const volume = name.match(/v(\d+)/)?.[1];
  const position = name.match(/c(\d+\w?)/)?.[1] ?? volume!;
  return book(parseFloat(position), {
    format: 'CBZ',
    title: name,
    originalFilename: `Harbour Stories ${name}.cbz`,
    ...overrides,
    metadata: {
      title: '',
      author: '',
      language: 'en',
      belongsTo: {
        series: { name: 'Harbour Stories', position, ...(volume && { volume }) },
      },
      ...overrides.metadata,
    },
  });
};
const inLanguage = (language: string) => ({ metadata: { title: '', author: '', language } });
const finished = (updatedAt: number) => ({
  readingStatus: 'finished' as const,
  updatedAt,
  readingStatusUpdatedAt: updatedAt,
});
const reading = (updatedAt: number) => ({ progress: [5, 10] as [number, number], updatedAt });

const continueWith = (books: Book[]) => seriesProgress(books).upcoming[0]?.title;

describe('seriesProgress', () => {
  it('starts an unread series at its first book', () => {
    const progress = seriesProgress([book(2), book(1), book(3)]);
    expect(progress.upcoming.map((b) => b.title)).toEqual(['#1', '#2', '#3']);
    expect(progress).toMatchObject({ finished: 0, total: 3, started: false });
  });

  it('continues the book being read, and counts the finished ones', () => {
    const progress = seriesProgress([book(1, finished(1)), book(2, reading(2)), book(3)]);
    expect(progress.upcoming.map((b) => b.title)).toEqual(['#2', '#3']);
    expect(progress).toMatchObject({ finished: 1, total: 3, started: true });
  });

  it('goes to the book after the last finished one, not back to one left half read', () => {
    expect(
      continueWith([book(1, reading(1)), book(2, finished(2)), book(3, finished(3)), book(4)]),
    ).toBe('#4');
  });

  it('is not moved back by an old book that syncs or uploads later', () => {
    expect(continueWith([book(1, finished(9)), book(2, finished(2)), book(3, reading(3))])).toBe(
      '#3',
    );
  });

  it('is not moved back when a finished book is uploaded later', () => {
    const uploaded = { ...finished(9), readingStatusUpdatedAt: 1 };
    expect(continueWith([book(1, uploaded), book(2), book(3, reading(3))])).toBe('#3');
  });

  it('puts a finished book without a date before what was read since', () => {
    const undated = { ...finished(9), readingStatusUpdatedAt: undefined };
    expect(continueWith([book(1, undated), book(2), book(3, reading(3))])).toBe('#3');
    expect(continueWith([book(1, undated), book(2, undated), book(3)])).toBe('#3');
  });

  it('continues after the last of several books marked as finished together', () => {
    expect(
      continueWith([book(3), book(2, finished(5)), book(1, finished(5)), book(0, reading(1))]),
    ).toBe('#3');
  });

  it('goes back to a skipped book once the rest is finished, and has nothing after that', () => {
    expect(continueWith([book(1), book(2, finished(1))])).toBe('#1');
    expect(continueWith([book(1, finished(1)), book(2, finished(2))])).toBeUndefined();
  });

  it('passes over books on hold', () => {
    expect(
      continueWith([book(1, finished(1)), book(2, { readingStatus: 'abandoned' }), book(3)]),
    ).toBe('#3');
  });

  it('stays in the language read last, and counts only that release', () => {
    const progress = seriesProgress([
      book(1, inLanguage('de')),
      book(2, inLanguage('de')),
      book(1, finished(1)),
      book(2, { title: 'two' }),
    ]);
    expect(progress.upcoming.map((b) => b.title)).toEqual(['two']);
    expect(progress).toMatchObject({ finished: 1, total: 2 });
  });

  it('counts two copies of one number once, and keeps to the kind of file read last', () => {
    const pdf = { format: 'PDF' as BookFormat, title: 'pdf' };
    const progress = seriesProgress([
      book(1, pdf),
      book(1, finished(1)),
      book(2, pdf),
      book(2, { title: 'epub' }),
    ]);
    expect(progress.upcoming.map((b) => b.title)).toEqual(['epub']);
    expect(progress).toMatchObject({ finished: 1, total: 2 });
    // A finished copy stays finished when the other copy was opened last.
    expect(
      continueWith([book(1, pdf), book(1, finished(1)), book(2, { ...pdf, ...finished(2) })]),
    ).toBe(undefined);
  });

  it('counts a book without a number, and only continues it when it is being read', () => {
    const progress = seriesProgress([book(undefined), book(1, finished(1))]);
    expect(progress.upcoming).toEqual([]);
    expect(progress).toMatchObject({ finished: 1, total: 2 });
    expect(continueWith([book(undefined, reading(1)), book(1)])).toBe('#undefined');
  });

  it('keeps volumes apart from chapters that cover them', () => {
    const books = [comic('v01', finished(1)), comic('v02'), comic('c001'), comic('c002')];
    expect(continueWith(books)).toBe('v02');
    expect(seriesProgress(books).total).toBe(2);
  });

  it('goes on from whole volumes to the chapters of the next one', () => {
    expect(continueWith([comic('v01', finished(1)), comic('v02c003'), comic('v02c004')])).toBe(
      'v02c003',
    );
    expect(continueWith([comic('v01', finished(1)), comic('v01c001'), comic('v02')])).toBe('v02');
  });

  it('goes on from the volumes to later chapters, also when it has the ones inside them', () => {
    const books = [
      ...[comic('v01', finished(1)), comic('v02', finished(2))],
      ...[comic('v01 c001'), comic('v02 c009'), comic('v03 c015')],
    ];
    expect(seriesProgress(books).upcoming.map((b) => b.title)).toEqual(['v03 c015']);
    expect(seriesProgress(books)).toMatchObject({ finished: 2, total: 3 });
    // The same release is counted while that chapter is read, and after it.
    const later = [...books.slice(0, 4), comic('v03 c015', reading(3))];
    expect(seriesProgress(later)).toMatchObject({ finished: 2, total: 3 });
    expect(continueWith([...books.slice(0, 4), comic('v03 c015', finished(3))])).toBeUndefined();
    // Someone who read the chapters stays with them.
    const chapters = [comic('v01 c001', finished(1)), comic('v01 c002', finished(2))];
    const byChapter = [comic('v01'), ...chapters, comic('v02 c009', reading(3))];
    expect(seriesProgress(byChapter)).toMatchObject({ finished: 2, total: 3 });
  });

  it('keeps the chapters of a volume that is not there', () => {
    const books = [comic('v01', finished(1)), comic('v02 c009'), comic('v03')];
    expect(continueWith(books)).toBe('v02 c009');
    expect(seriesProgress(books).total).toBe(3);
  });

  it('keeps a comic apart from the novel of the same name and numbers', () => {
    const novels = [book(1, finished(1)), book(2), book(3)];
    const comics = [comic('c001', finished(2)), comic('c002'), comic('c003'), comic('c004')];
    expect(seriesProgress([...novels, ...comics])).toMatchObject({ finished: 1, total: 4 });
    expect(continueWith([...novels, ...comics])).toBe('c002');
    expect(continueWith([book(1, finished(3)), ...novels.slice(1), ...comics])).toBe('#2');
    // One series kept partly in each format is still one series.
    expect(continueWith([book(1), book(2, finished(1)), comic('c003')])).toBe('c003');
  });

  it('goes by number where one series is part comic files, part other books', () => {
    const [one, two, three, four] = [book(1), book(2), comic('v03'), book(4)];
    expect(continueWith([one, two, three, four])).toBe('#1');
    expect(nextInSeries(two, [one, two, three, four])).toBe(three);
    expect(nextInSeries(three, [one, two, three, four])).toBe(four);

    const [first, second, after] = [comic('c012a'), comic('c012b'), book(13)];
    expect(nextInSeries(first, [first, second, after])).toBe(second);
    expect(nextInSeries(second, [first, second, after])).toBe(after);
  });

  it('keeps chapters in their volumes, also next to other books', () => {
    const names = ['v01c001', 'v01c002', 'v02c001'];
    const [one, two, three] = names.map((name) => comic(name)) as [Book, Book, Book];
    const library = [book(5), three, two, one];
    expect(nextInSeries(one, library)).toBe(two);
    expect(nextInSeries(two, library)).toBe(three);

    const [text, volume, chapter] = [book(2), comic('v03'), comic('v04 c010')];
    expect(nextInSeries(text, [chapter, volume, text])).toBe(volume);
    expect(nextInSeries(volume, [chapter, volume, text])).toBe(chapter);
  });

  it('goes on from the volumes to the chapters after them', () => {
    const books = [comic('v01'), comic('v02', finished(1)), comic('c015'), comic('c016')];
    expect(continueWith(books)).toBe('c015');
    expect(seriesProgress(books).total).toBe(4);
  });
});

describe('nextInSeries', () => {
  it('finds the following book of the same series only', () => {
    const first = book(1);
    const other = book(2, { title: 'other' });
    other.metadata!.series = 'Another Series';
    expect(nextInSeries(first, [other, book(3), book(2), first])?.title).toBe('#2');
  });

  it('offers a book already finished, so a series can be read again', () => {
    const first = book(1);
    expect(nextInSeries(first, [first, book(2, finished(1))])?.title).toBe('#2');
  });

  it('offers nothing after the last book, without a number, or outside a series', () => {
    const last = book(2);
    const plain = book(undefined);
    const alone = book(1);
    alone.metadata!.series = undefined;
    expect(nextInSeries(last, [book(1), last, plain])).toBeUndefined();
    expect(nextInSeries(plain, [book(1), plain])).toBeUndefined();
    expect(nextInSeries(alone, [alone, book(2)])).toBeUndefined();
  });

  it('works for a book opened without being in the library', () => {
    expect(nextInSeries(book(1), [book(1), book(2), book(3)])?.title).toBe('#2');
  });

  it('does not take an unknown language for another one', () => {
    const first = book(1, inLanguage('und'));
    expect(nextInSeries(first, [first, book(2, inLanguage('ja'))])?.title).toBe('#2');
  });

  it('never goes from a book to an audiobook', () => {
    const first = book(1);
    expect(nextInSeries(first, [first, book(2, { format: 'M4B' })])).toBeUndefined();
  });

  it('prefers the same translator and publisher, and still goes on without them', () => {
    const by = (translator: string) => ({
      title: translator,
      metadata: { title: '', author: '', language: 'en', translator },
    });
    const first = book(1, by('Ann'));
    expect(nextInSeries(first, [first, book(2, by('Bob')), book(2, by('Ann'))])?.title).toBe('Ann');
    expect(nextInSeries(first, [first, book(2, by('Bob'))])?.title).toBe('Bob');
  });

  it('knows a translator by name when the file gives more than that', () => {
    const by = (name: string) => ({
      title: name,
      metadata: {
        title: '',
        author: '',
        language: 'en',
        translator: { name, sortAs: name } as unknown as string,
      },
    });
    const first = book(1, by('Ann'));
    const [ann, bob] = [book(2, by('Ann')), book(2, by('Bob'))];
    expect(nextInSeries(first, [first, ann, bob])?.title).toBe('Ann');
    expect(nextInSeries(first, [first, bob, ann])?.title).toBe('Ann');
  });
});

describe('otherEdition', () => {
  const by = (translator?: unknown, publisher?: string) =>
    book(1, {
      metadata: { title: '', author: '', language: 'en', translator, publisher } as never,
    });

  it('names the translator when that is another one', () => {
    expect(otherEdition(by('Ann', 'Quay'), by('Bob', 'Pier'))).toEqual({ translator: 'Bob' });
    expect(otherEdition(by({ name: 'Ann' }), by([{ name: 'Bob' }, { name: 'Cid' }]))).toEqual({
      translator: 'Bob, Cid',
    });
  });

  it('names the publisher when only that is another one', () => {
    expect(otherEdition(by('Ann', 'Quay'), by('Ann', 'Pier'))).toEqual({ publisher: 'Pier' });
    expect(otherEdition(by('Ann', 'Quay'), by(undefined, 'Pier'))).toEqual({ publisher: 'Pier' });
  });

  it('says nothing for the same edition, or when one of them is not known', () => {
    expect(otherEdition(by('Ann', 'Quay'), by({ name: 'Ann' }, 'Quay'))).toEqual({});
    expect(otherEdition(by('Ann', 'Quay'), by())).toEqual({});
    expect(otherEdition(by(), by('Bob', 'Pier'))).toEqual({});
  });
});

describe('missingBetween', () => {
  it('names the whole numbers that are not there', () => {
    expect(missingBetween(book(8), book(10))).toEqual([9, 9]);
    expect(missingBetween(book(8.5), book(12))).toEqual([9, 11]);
    expect(missingBetween(book(8), book(9))).toBeUndefined();
    expect(missingBetween(book(8), book(8.5))).toBeUndefined();
    expect(missingBetween(comic('c012a'), comic('c013'))).toBeUndefined();
  });

  it('counts volumes, but not chapter numbers from one volume to the next', () => {
    expect(missingBetween(comic('v01'), comic('v03'))).toEqual([2, 2]);
    expect(missingBetween(comic('v01c005'), comic('v02c009'))).toBeUndefined();
    expect(missingBetween(comic('v02'), comic('c015'))).toBeUndefined();
    expect(missingBetween(comic('v03c001'), comic('v04'))).toBeUndefined();
    expect(missingBetween(comic('v03c001'), comic('v05'))).toEqual([4, 4]);
    expect(missingBetween(comic('v00c005'), comic('v02'))).toEqual([1, 1]);
    const edited = comic('v03');
    edited.metadata!.seriesIndex = 8;
    expect(missingBetween(edited, comic('v10'))).toEqual([9, 9]);
  });

  it('counts from a comic file to another kind of book, but not from inside a volume', () => {
    expect(missingBetween(comic('v03'), book(5))).toEqual([4, 4]);
    expect(missingBetween(book(1), comic('v03'))).toEqual([2, 2]);
    expect(missingBetween(comic('v01c002'), book(5))).toBeUndefined();
  });
});
