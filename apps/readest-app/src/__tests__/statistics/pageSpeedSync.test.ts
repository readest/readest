// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { NodeDatabaseService } from '@/services/database/nodeDatabaseService';
import { migrate } from '@/services/database/migrate';
import { getMigrations } from '@/services/database/migrations';
import { StatisticsDb } from '@/services/statistics/statisticsDb';
import { mergeBookStats, pullStats, pushStats } from '@/services/statistics/statsSync';
import type { StatBookRecord, StatPageRecord, SyncData } from '@/libs/sync';
import type { PageSpeed } from '@/types/statistics';

// Reading speed syncs with the page events (#8023): each event carries the
// speed read while it was open in `ext`, and every device works speed out
// from the events it holds.

async function device() {
  const d = await NodeDatabaseService.open(':memory:');
  await migrate(d, getMigrations('statistics'));
  return StatisticsDb.from(d);
}

// One account on /api/sync: a page event it already holds is replaced only by
// a longer copy (upsert_stat_pages), and `ext` goes through as JSON.
function server() {
  const books = new Map<string, StatBookRecord>();
  const pages = new Map<string, StatPageRecord>();
  let clock = 0;
  return {
    pages,
    pushChanges: async ({ statBooks = [], statPages = [] }: SyncData) => {
      for (const b of statBooks) books.set(b.book_hash, { ...b, updated_at_ms: ++clock });
      for (const p of JSON.parse(JSON.stringify(statPages)) as StatPageRecord[]) {
        const key = `${p.book_hash}:${p.page}:${p.start_time}`;
        const held = pages.get(key);
        if (!held || p.duration > held.duration) {
          pages.set(key, { ...p, ext: p.ext ?? null, updated_at_ms: ++clock });
        }
      }
      return { books: null, notes: null, configs: null };
    },
    pullChanges: async (since: number) => ({
      books: null,
      notes: null,
      configs: null,
      statBooks: [...books.values()].filter((b) => b.updated_at_ms! > since),
      statPages: [...pages.values()].filter((p) => p.updated_at_ms! > since),
    }),
  };
}

const BOOK = { bookMd5: 'm1', title: 'Book', authors: 'A' };
const en: PageSpeed = {
  lang: 'en',
  unit: 'words',
  count: 250,
  durationMs: 60_000,
  startTimeMs: 100_000,
};
const fr: PageSpeed = { ...en, lang: 'fr', count: 40, durationMs: 15_000, startTimeMs: 160_400 };

describe('reading speed in page events', () => {
  it('counts on another device, and once when a device pulls its own events', async () => {
    const cloud = server();
    const a = await device();
    await a.recordEvents(BOOK, [
      { page: 1, startTime: 100, duration: 75, totalPages: 9, speed: [en, fr] },
      { page: 2, startTime: 175, duration: 30, totalPages: 9 },
    ]);
    await pushStats(a, cloud);
    expect(cloud.pages.get('m1:1:100')!.ext).toEqual({ speed: [en, fr] });
    expect(cloud.pages.get('m1:2:175')!.ext).toBeNull();

    const b = await device();
    await pullStats(b, cloud);
    await pullStats(a, cloud);
    for (const d of [a, b]) {
      expect(await d.getReadingSpeedTotals()).toEqual([
        { unit: 'words', count: 290, durationMs: 75_000 },
      ]);
      expect(
        (await d.getBookReadingSpeeds()).map((s) => [s.title, s.lang, s.count, s.durationMs]),
      ).toEqual(
        expect.arrayContaining([
          ['Book', 'en', 250, 60_000],
          ['Book', 'fr', 40, 15_000],
        ]),
      );
    }
  });

  it('keeps the speed on events a merge moves, on the server too', async () => {
    const cloud = server();
    const a = await device();
    await a.recordEvents(BOOK, [
      { page: 1, startTime: 100, duration: 60, totalPages: 9, speed: [en] },
    ]);
    await pushStats(a, cloud);

    const target = { bookMd5: 'm2', title: 'Book', authors: 'A' };
    await mergeBookStats(a, cloud, [BOOK], target);
    expect(cloud.pages.get('m2:1:100')!.ext).toEqual({ speed: [en] });
    expect(await a.getBookReadingSpeeds()).toEqual([
      expect.objectContaining({ md5: 'm2', count: 250, durationMs: 60_000 }),
    ]);
    // the merged book's speed goes with it when its statistics are deleted
    await a.deleteBook('m2');
    expect(await a.getReadingSpeedTotals()).toEqual([]);
  });

  it('ignores speed it cannot read and still applies the event', async () => {
    const b = await device();
    const page = (start_time: number, ext: unknown): StatPageRecord => ({
      book_hash: 'm1',
      page: 1,
      start_time,
      duration: 60,
      total_pages: 9,
      ext,
      updated_at_ms: start_time,
    });
    let served = false;
    await pullStats(b, {
      pullChanges: async () => {
        const statPages = served
          ? []
          : [
              page(100, 'speed'),
              page(200, { speed: { ...en } }),
              page(300, {
                speed: [
                  { ...en, unit: 'pages' },
                  { ...en, count: -1 },
                  { ...en, durationMs: 1.5 },
                  { ...en, lang: 7 },
                  { ...en, startTimeMs: undefined },
                  null,
                  en,
                ],
              }),
            ];
        served = true;
        return { books: null, notes: null, configs: null, statBooks: [], statPages };
      },
    });
    expect((await b.getBookStats('m1'))[0]).toMatchObject({ seconds: 180 });
    expect(await b.getReadingSpeedTotals()).toEqual([
      { unit: 'words', count: 250, durationMs: 60_000 },
    ]);
  });
});
