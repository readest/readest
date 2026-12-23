// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { createBookSorter, createWithinGroupSorter } from '@/app/library/utils/libraryUtils';
import type { Book } from '@/types/book';
import { LibraryGroupByType, LibrarySortByType } from '@/types/settings';
import { parseSeriesPosition, seriesLabel } from '@/utils/book';
import { parseComicFilename } from '@/utils/comicFilename';
import { comicEditions, seriesProgress } from '@/utils/comicSeries';

const chapter = (position: string, volume?: string): Book => ({
  hash: `${volume}-${position}`,
  format: 'CBZ',
  title: `${volume ? `v${volume} ` : ''}#${position}`,
  author: '',
  createdAt: 1,
  updatedAt: 1,
  metadata: {
    title: '',
    author: '',
    language: 'en',
    series: 'Ink Harbor',
    seriesIndex: parseSeriesPosition(position),
    belongsTo: { series: { name: 'Ink Harbor', position, volume } },
  },
});

const sorters = {
  'inside a series group': createWithinGroupSorter(
    LibraryGroupByType.Series,
    LibrarySortByType.Title,
    'en',
  ),
  'sorted by series': createBookSorter(LibrarySortByType.Series, 'en'),
};

describe.each(Object.entries(sorters))('comic chapters %s (#9239)', (_name, sorter) => {
  const order = (...books: Book[]) => books.sort(sorter).map((book) => book.title);

  it('keeps suffixed chapters between the whole numbers', () => {
    expect(
      order(
        chapter('13'),
        chapter('12b'),
        chapter('12.5'),
        chapter('12a'),
        chapter('12'),
        chapter('0'),
      ),
    ).toEqual(['#0', '#12', '#12a', '#12b', '#12.5', '#13']);
  });

  it('orders chapters by volume when the numbers start again', () => {
    expect(
      order(chapter('1', '10'), chapter('1', '2'), chapter('2', '1'), chapter('1', '1')),
    ).toEqual(['v1 #1', 'v1 #2', 'v2 #1', 'v10 #1']);
  });

  it('puts chapters not collected in a volume yet after the volumes', () => {
    expect(order(chapter('21'), chapter('20'), chapter('19', '2'), chapter('1', '1'))).toEqual([
      'v1 #1',
      'v2 #19',
      '#20',
      '#21',
    ]);
  });

  it('puts a whole volume before the chapters of the next one', () => {
    const files = ['Saga v02 c01.cbz', 'Saga c030.cbz', 'Saga v01.cbz'].map((filename) => {
      const { position, volume } = parseComicFilename(filename)!;
      return chapter(position!, volume);
    });
    expect(order(...files)).toEqual(['v01 #01', 'v02 #01', '#030']);
  });

  it('puts issue -1 before issue 0', () => {
    expect(order(chapter('1'), chapter('0'), chapter('-1'))).toEqual(['#-1', '#0', '#1']);
  });
});

describe('comics without a number (#9239)', () => {
  it('go last inside a series group', () => {
    const books = [chapter('Extra'), chapter('1')].sort(sorters['inside a series group']);
    expect(books.map((book) => book.title)).toEqual(['#1', '#Extra']);
  });

  it('sort by series the same way as a book of another format without one', () => {
    const epub = (position: string): Book => ({ ...chapter(position), format: 'EPUB' });
    const [unnumbered, first, comic] = [epub('Extra'), epub('1'), chapter('2')];
    const sorter = sorters['sorted by series'];
    expect(sorter(unnumbered, first)).toBeLessThan(0);
    expect(sorter(first, comic)).toBeLessThan(0);
    expect(sorter(unnumbered, comic)).toBeLessThan(0);
  });
});

describe('seriesLabel (#9239)', () => {
  it('shows the number printed on a comic', () => {
    expect(seriesLabel(chapter('12a'))).toBe('12a');
    expect(seriesLabel(chapter('Extra'))).toBe('Extra');
    expect(seriesLabel(chapter('0'))).toBe('0');
  });

  it('shows the series index once it is edited', () => {
    const edited = (position: string, seriesIndex?: number) => {
      const book = chapter(position);
      return seriesLabel({ ...book, metadata: { ...book.metadata!, seriesIndex } });
    };
    expect(edited('12a', 5)).toBe(5);
    expect(edited('Extra', 14)).toBe(14);
    expect(edited('12a', undefined)).toBeUndefined();
  });

  it('keeps the numeric index for other formats', () => {
    expect(seriesLabel({ ...chapter('12.0'), format: 'EPUB' })).toBe(12);
  });
});

it('distinguishes translations without turning one missing credit into an edition', () => {
  const first = chapter('1');
  const second = chapter('2');
  const uncredited = chapter('3');
  first.metadata!.translator = 'Stephen Paul';
  expect(new Set(comicEditions([first, uncredited]).values()).size).toBe(1);
  second.metadata!.translator = 'Andy Nakatani';
  expect(
    [...comicEditions([first, second, uncredited]).values()].map((edition) => edition.details[0]),
  ).toEqual(['Stephen Paul', 'Andy Nakatani', '']);
});

it('keeps volume chapters and their languages separate without publisher credits', () => {
  const books = ['en', 'ja', 'en', 'ja'].map((language, i) => {
    const book = chapter(String(i + 1), '01');
    book.originalFilename = i === 0 ? 'Vinland Saga.v01.cbz' : 'Vinland Saga.v01.c001.cbz';
    book.metadata!.language = language;
    book.metadata!.publisher = ['Kodansha Comics', '講談社'][i];
    return book;
  });
  const editions = [...comicEditions(books).values()];
  expect(editions.map((edition) => edition.kind)).toEqual([
    'Books',
    'Chapters',
    'Chapters',
    'Chapters',
  ]);
  expect(editions[2]).not.toBe(editions[3]);
});

it('resumes the last comic read even after an older chapter is uploaded', () => {
  const first = {
    ...chapter('1'),
    title: 'Normanni',
    comicReadAt: 1,
    updatedAt: 3,
    progress: [2, 8] as [number, number],
  };
  const next = { ...first, hash: '2', title: 'Somewhere Not Here', comicReadAt: 2, updatedAt: 2 };
  expect(seriesProgress([first, next]).resume).toBe(next);
  expect(seriesProgress([{ ...first, readingStatus: 'abandoned' }])).toMatchObject({
    resume: undefined,
    onHold: true,
  });
});
