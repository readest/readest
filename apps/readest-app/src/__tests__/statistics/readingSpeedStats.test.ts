// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  getDailySpeeds,
  getMonthlySpeeds,
  getSpeedChange,
  getSpeedLanguages,
  getSpeedPoints,
  nameSpeedLanguages,
  sumSpeeds,
  toPace,
  type BookReadingSpeed,
  type ReadingSpeedQuarter,
} from '@/services/statistics/readingSpeedStats';
import type { ReadingSpeedUnit } from '@/types/statistics';

const quarter = (
  date: Date,
  lang: string,
  unit: ReadingSpeedUnit,
  count: number,
  minutes: number,
): ReadingSpeedQuarter => ({
  quarter: date.getTime() / 900_000,
  md5: 'm1',
  lang,
  unit,
  count,
  durationMs: minutes * 60_000,
});

// Local times. 2026-11-01 is a Sunday, so the week of 11-04 starts on it.
const quarters = [
  quarter(new Date(2026, 9, 20, 21), 'en', 'words', 2000, 10),
  quarter(new Date(2026, 10, 2, 8), 'en', 'words', 1000, 5),
  quarter(new Date(2026, 10, 2, 23, 45), 'en', 'words', 1500, 5),
  quarter(new Date(2026, 10, 4, 9), 'en', 'words', 3000, 10),
  quarter(new Date(2026, 10, 3, 9), 'zh', 'characters', 16_000, 40),
  quarter(new Date(2026, 10, 3, 10), '', 'words', 200, 1),
];

describe('reading speed by language', () => {
  it('lists each language read, most measured reading first', () => {
    expect(getSpeedLanguages(quarters)).toEqual([
      {
        key: 'zh:characters',
        lang: 'zh',
        unit: 'characters',
        total: { unit: 'characters', count: 16_000, durationMs: 2_400_000 },
      },
      {
        key: 'en:words',
        lang: 'en',
        unit: 'words',
        total: { unit: 'words', count: 7500, durationMs: 1_800_000 },
      },
      {
        key: ':words',
        lang: '',
        unit: 'words',
        total: { unit: 'words', count: 200, durationMs: 60_000 },
      },
    ]);
  });

  it('folds one language’s quarter hours into local days', () => {
    const daily = getDailySpeeds(quarters, 'en:words');
    expect([...daily.keys()]).toEqual(['2026-10-20', '2026-11-02', '2026-11-04']);
    expect(daily.get('2026-11-02')).toEqual({ unit: 'words', count: 2500, durationMs: 600_000 });
  });

  it('averages a week by day and a year by month, weighted by measured time', () => {
    const daily = getDailySpeeds(quarters, 'en:words');
    const week = getSpeedPoints(daily, 'week', new Date(2026, 10, 4));
    expect(week.map(({ date }) => date.getDate())).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(week.map(({ speed }) => toPace(speed))).toEqual([
      null,
      250,
      null,
      300,
      null,
      null,
      null,
    ]);
    const year = getSpeedPoints(daily, 'year', new Date(2026, 10, 4));
    expect(year).toHaveLength(12);
    expect(toPace(year[9]!.speed)).toBe(200);
    // 5,500 words over 20 minutes.
    expect(toPace(year[10]!.speed)).toBe(275);
    expect(year[11]!.speed).toBeNull();
  });

  it('sums a period, compares it with the one before, and finds the best month', () => {
    const daily = getDailySpeeds(quarters, 'en:words');
    const november = sumSpeeds(daily, new Date(2026, 10, 1), new Date(2026, 11, 1));
    const october = sumSpeeds(daily, new Date(2026, 9, 1), new Date(2026, 10, 1));
    expect(toPace(november)).toBe(275);
    expect(getSpeedChange(november, october)).toBeCloseTo(0.375);
    expect(getSpeedChange(november, null)).toBeNull();
    expect(sumSpeeds(daily, new Date(2026, 11, 1), new Date(2027, 0, 1))).toBeNull();
    expect([...getMonthlySpeeds(daily)].map(([month, speed]) => [month, toPace(speed)])).toEqual([
      ['2026-10', 200],
      ['2026-11', 275],
    ]);
  });
});

describe('nameSpeedLanguages', () => {
  it('names speed with no language after its book, only for showing', () => {
    const languageOf = (md5: string, unit: ReadingSpeedUnit) =>
      md5 === 'm1' ? 'fr' : unit === 'words' ? 'de' : '';
    const q = (md5: string, lang: string, unit: ReadingSpeedUnit, count: number) => ({
      quarter: 7,
      md5,
      lang,
      unit,
      count,
      durationMs: 60_000,
    });
    const book = (md5: string, lang: string, count: number, lastRead: number) => ({
      md5,
      title: md5,
      authors: '',
      lang,
      unit: 'words' as const,
      count,
      durationMs: 60_000,
      lastRead,
    });
    const quarters = [
      q('m1', '', 'words', 300),
      q('m1', 'it', 'words', 50),
      q('m2', '', 'characters', 400),
    ];
    const books: BookReadingSpeed[] = [book('m1', 'fr', 100, 9_000), book('m1', '', 300, 5_000)];

    const named = nameSpeedLanguages(quarters, books, languageOf);
    expect(named.speedQuarters.map((s) => [s.md5, s.lang, s.unit])).toEqual([
      ['m1', 'fr', 'words'],
      ['m1', 'it', 'words'],
      ['m2', '', 'characters'],
    ]);
    // a book's rows that now share a language become one
    expect(named.bookSpeeds).toEqual([{ ...book('m1', 'fr', 400, 9_000), durationMs: 120_000 }]);
    // nothing given is changed
    expect(quarters[0]!.lang).toBe('');
    expect(books[1]!.lang).toBe('');
  });
});
