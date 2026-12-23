// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { comicReleaseKind, parseComicFilename } from '@/utils/comicFilename';

const parse = (filename: string) => {
  const series = parseComicFilename(filename);
  return series && [series.name, series.volume, series.position];
};

describe('parseComicFilename (#9239)', () => {
  it.each([
    // A volume or a chapter alone numbers the book.
    ['Berserk v01 (2003) (Digital).cbz', 'Berserk', '01', '01'],
    ['Attack on Titan, Vol. 3.cbz', 'Attack on Titan', '3', '3'],
    ['Berserk v. 1.cbz', 'Berserk', '1', '1'],
    ['Berserk c. 12.cbz', 'Berserk', undefined, '12'],
    ['One Piece - Chapter 1045.cbz', 'One Piece', undefined, '1045'],
    ['Naruto_ch012a.cbz', 'Naruto', undefined, '012a'],
    ['Saga #12 (2013).cbz', 'Saga', undefined, '12'],
    ['よつばと！第3巻.cbz', 'よつばと！', '3', '3'],
    ['よつばと！ 第1巻 第5話.cbz', 'よつばと！', '1', '5'],
    // With both, the chapter numbers the book and the volume orders it.
    ['Night Rail Vol. 1 Ch. 5.cbz', 'Night Rail', '1', '5'],
    ['Series Vol.2 Ch.12a.cbz', 'Series', '2', '12a'],
    ['Berserk v01 c005.5 [Group].cbz', 'Berserk', '01', '005.5'],
    ['Spider-Man v2 012 (2000).cbz', 'Spider-Man', '2', '012'],
    ['Batman v2016 #012 (2018).cbz', 'Batman', '2016', '012'],
    // A plain number runs on past 99 and past 999.
    ['Paper Moon 099.cbz', 'Paper Moon', undefined, '099'],
    ['Paper Moon 100.cbz', 'Paper Moon', undefined, '100'],
    ['Paper Moon 1045.cbz', 'Paper Moon', undefined, '1045'],
    ['Foo 012a.cbz', 'Foo', undefined, '012a'],
    ['Foo 012.5.cbz', 'Foo', undefined, '012.5'],
    ['Batman 012 (1942) (c2c).cbz', 'Batman', undefined, '012'],
    ['[Group] Foo - 012.cbz (1)', 'Foo', undefined, '012'],
  ])('reads %s', (filename, name, volume, position) => {
    expect(parse(filename)).toEqual([name, volume, position]);
  });

  it.each([
    'Watchmen.cbz',
    'Watchmen (2019) (c2c).cbz',
    'Blade Runner 2049.cbz',
    'Catch-22.cbz',
    'Henry V 2.cbz',
    '012.cbz',
    'Vol.01 Ch.003 - Title.cbz',
  ])('finds no series in %s', (filename) => {
    expect(parse(filename)).toBeUndefined();
  });
});

describe('comicReleaseKind (#9241)', () => {
  it.each([
    ['Harbour v01 (2003).cbz', 'volume'],
    ['よつばと！第3巻.cbz', 'volume'],
    ['[Team c001] Harbour v01.cbz', 'volume'],
    ['Harbour v02 c009.cbz', 'chapter'],
    ['Harbour 001.cbz', 'chapter'],
    ['Harbour #12.cbz', 'chapter'],
    ['Blade Runner 2049.cbz', undefined],
  ])('reads %s', (filename, kind) => {
    expect(comicReleaseKind(filename)).toBe(kind);
  });
});
