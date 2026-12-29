import { DEFAULT_STATS_TRACKING_CONFIG, type PageStatEvent } from '@/types/statistics';
import type { ReadingSpeed, ReadingSpeedSample } from '@/types/statistics';

/** Minimum reading in a day for it to count toward a streak. */
const MIN_STREAK_SECONDS = 60;

export type ReadingRange = 'week' | 'month' | 'year';

export interface ReadingBar {
  /** Local day or month this bar covers. */
  date: Date;
  seconds: number;
}

/** 'YYYY-MM-DD' for a local date. */
export const toDateKey = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

const addDays = (date: Date, days: number) => {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
};

/** Split intervals at local midnight and sum counts and time by language and unit. */
export const getDailyReadingSpeeds = (
  samples: ReadingSpeedSample[],
  startMs: number,
  endMs: number,
): Map<string, ReadingSpeed[]> => {
  const days = new Map<string, Map<string, ReadingSpeed>>();
  for (const sample of samples) {
    const end = Math.min(endMs, sample.startTimeMs + sample.durationMs);
    let start = Math.max(startMs, sample.startTimeMs);
    while (start < end) {
      const date = new Date(start);
      const key = toDateKey(date);
      const midnight = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
      const until = Math.min(end, midnight);
      const durationMs = until - start;
      const speeds = days.get(key) ?? new Map<string, ReadingSpeed>();
      const speedKey = `${sample.lang ?? ''}:${sample.unit}`;
      const entry = speeds.get(speedKey) ?? {
        unit: sample.unit,
        ...(sample.lang ? { lang: sample.lang } : {}),
        count: 0,
        durationMs: 0,
      };
      entry.count += (sample.count * durationMs) / sample.durationMs;
      entry.durationMs += durationMs;
      speeds.set(speedKey, entry);
      days.set(key, speeds);
      start = until;
    }
  }
  return new Map([...days].map(([key, units]) => [key, [...units.values()]]));
};

/** Folds quarter-hour totals into seconds read on each local day. */
export const getDailySeconds = (
  quarters: { quarter: number; seconds: number }[],
): Map<string, number> => {
  const daily = new Map<string, number>();
  for (const { quarter, seconds } of quarters) {
    const key = toDateKey(new Date(quarter * 900 * 1000));
    daily.set(key, (daily.get(key) ?? 0) + seconds);
  }
  return daily;
};

export type BookReading = {
  bookMd5: string;
  title: string;
  authors: string;
  seconds: number;
};

export type BookQuarterHourDuration = BookReading & { quarter: number };

/** Keep book identity while folding the same quarter-hour buckets as the charts. */
export const getDailyBookReadings = (
  quarters: BookQuarterHourDuration[],
): Map<string, BookReading[]> => {
  const days = new Map<string, Map<string, BookReading>>();
  for (const { quarter, ...reading } of quarters) {
    if (reading.seconds <= 0) continue;
    const key = toDateKey(new Date(quarter * 900 * 1000));
    const books = days.get(key) ?? new Map<string, BookReading>();
    const previous = books.get(reading.bookMd5);
    books.set(reading.bookMd5, {
      ...reading,
      seconds: (previous?.seconds ?? 0) + reading.seconds,
    });
    days.set(key, books);
  }
  return new Map(
    [...days].map(([key, books]) => [
      key,
      [...books.values()].sort(
        (a, b) => b.seconds - a.seconds || a.bookMd5.localeCompare(b.bookMd5),
      ),
    ]),
  );
};

/** Sunday-first month like the heatmap, padded to complete weeks; dates stay in local time. */
export const getCalendarDays = (month: Date): (Date | null)[] => {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const offset = first.getDay();
  const length = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  return Array.from({ length: Math.ceil((offset + length) / 7) * 7 }, (_, index) =>
    index < offset || index >= offset + length
      ? null
      : new Date(month.getFullYear(), month.getMonth(), index - offset + 1),
  );
};

/** The current streak runs to today, or to yesterday until today counts. */
export const getStreaks = (daily: Map<string, number>, today = new Date()) => {
  const isReadingDay = (date: Date) => (daily.get(toDateKey(date)) ?? 0) >= MIN_STREAK_SECONDS;
  let current = 0;
  for (let day = isReadingDay(today) ? today : addDays(today, -1); isReadingDay(day); ) {
    current++;
    day = addDays(day, -1);
  }

  let longest = 0;
  let run = 0;
  let previous = '';
  const days = [...daily.keys()].filter((key) => daily.get(key)! >= MIN_STREAK_SECONDS).sort();
  for (const key of days) {
    run = previous && toDateKey(addDays(new Date(`${previous}T00:00:00`), 1)) === key ? run + 1 : 1;
    longest = Math.max(longest, run);
    previous = key;
  }
  return { current, longest };
};

/** Start of the calendar week (Sunday-first, like the heatmap), month or year `delta` periods from the one holding `date`. */
export const shiftPeriod = (range: ReadingRange, date: Date, delta: number): Date => {
  const year = date.getFullYear();
  if (range === 'year') return new Date(year + delta, 0, 1);
  if (range === 'month') return new Date(year, date.getMonth() + delta, 1);
  return new Date(year, date.getMonth(), date.getDate() - date.getDay() + 7 * delta);
};

/** Bars for each day of the calendar week or month holding `date`, or for each month of its year. */
export const getReadingBars = (
  daily: Map<string, number>,
  range: ReadingRange,
  date = new Date(),
): ReadingBar[] => {
  const start = shiftPeriod(range, date, 0);
  if (range === 'year') {
    return Array.from({ length: 12 }, (_, i) => {
      const month = new Date(start.getFullYear(), i, 1);
      const prefix = toDateKey(month).slice(0, 8);
      let seconds = 0;
      for (const [key, value] of daily) {
        if (key.startsWith(prefix)) seconds += value;
      }
      return { date: month, seconds };
    });
  }
  const end = shiftPeriod(range, start, 1);
  const bars: ReadingBar[] = [];
  for (let day = start; day < end; day = addDays(day, 1)) {
    bars.push({ date: day, seconds: daily.get(toDateKey(day)) ?? 0 });
  }
  return bars;
};

/** A page glanced at would read as thousands of pages per hour. */
const MIN_PACE_SECONDS = 60;

/** One book's visits in time order. Keep only the totals once the page has loaded. */
export const getReadingCard = (events: PageStatEvent[]) => {
  const limit = Date.now() / 1000;
  let last: PageStatEvent | undefined;
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!;
    if (event.duration > 0 && event.startTime < limit) {
      last = event;
      break;
    }
  }
  if (!last) return null;
  const date = new Date(last.startTime * 1000);
  const monday = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() - ((date.getDay() + 6) % 7),
  );
  const days = Array.from({ length: 7 }, (_, i) => ({ date: addDays(monday, i), seconds: 0 }));
  const week = new Set<number>();
  const session = new Set<number>();
  let seconds = 0;
  let sessionSeconds = 0;
  let weekPace = true,
    sessionPace = true;
  let latest = last;
  let weekEnd = 0;
  let end = 0;
  for (const event of events) {
    if (event.startTime > last.startTime) break;
    if (event.duration <= 0) continue;
    if (event.startTime - end > DEFAULT_STATS_TRACKING_CONFIG.idleTimeoutSeconds) {
      session.clear();
      sessionSeconds = 0;
      sessionPace = true;
    }
    const elapsed = Math.max(0, event.startTime + event.duration - Math.max(end, event.startTime));
    if (event.startTime + event.duration >= end) {
      latest = event;
      end = event.startTime + event.duration;
    }
    const singlePage = event.duration <= DEFAULT_STATS_TRACKING_CONFIG.maxEventSeconds;
    sessionPace &&= singlePage;
    session.add(event.page);
    sessionSeconds += elapsed;
    if (event.startTime < monday.getTime() / 1000) continue;
    week.add(event.page);
    weekPace &&= singlePage;
    const weekElapsed = Math.max(
      0,
      event.startTime + event.duration - Math.max(weekEnd, event.startTime),
    );
    weekEnd = Math.max(weekEnd, event.startTime + event.duration);
    seconds += weekElapsed;
    days[(new Date(event.startTime * 1000).getDay() + 6) % 7]!.seconds += weekElapsed;
  }
  return {
    date,
    days,
    session: {
      seconds: sessionSeconds,
      pages: session.size,
      showPace: sessionPace && sessionSeconds >= MIN_PACE_SECONDS,
    },
    week: { seconds, pages: week.size, showPace: weekPace && seconds >= MIN_PACE_SECONDS },
    progress:
      latest.totalPages > 0 ? Math.min(1, Math.max(0, latest.page / latest.totalPages)) : null,
  };
};

export type ReadingCard = NonNullable<ReturnType<typeof getReadingCard>>;
