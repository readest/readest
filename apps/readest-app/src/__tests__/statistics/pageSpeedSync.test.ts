// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { NodeDatabaseService } from '@/services/database/nodeDatabaseService';
import { migrate } from '@/services/database/migrate';
import { getMigrations } from '@/services/database/migrations';
import { StatisticsDb } from '@/services/statistics/statisticsDb';
import { mergeBookStats, pullStats, pushStats } from '@/services/statistics/statsSync';
import type { StatBookRecord, StatPageRecord, SyncData } from '@/libs/sync';
import type { PageSpeed, PageStatEvent } from '@/types/statistics';

// Reading speed syncs with the page events (#8023): each event carries the
// speed read while it was open in `ext`, and every device works speed out
// from the events it holds.

async function device() {
  const d = await NodeDatabaseService.open(':memory:');
  await migrate(d, getMigrations('statistics'));
  return StatisticsDb.from(d);
}

// One account on /api/sync: a page event it already holds is replaced only by
// a longer copy, or one with an `ext` it lacks (upsert_stat_pages), and `ext`
// goes through as JSON.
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
        if (!held || p.duration > held.duration || (p.ext && !held.ext)) {
          const duration = Math.max(p.duration, held?.duration ?? 0);
          pages.set(key, {
            ...p,
            duration,
            ext: p.ext ?? held?.ext ?? null,
            updated_at_ms: ++clock,
          });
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

// v0.12.26 saved speed only on the device that read it, on no page event (#9395).
describe('reading speed saved by v0.12.26', () => {
  const OTHER = { bookMd5: 'm2', title: 'Other', authors: 'B' };
  const page = (startTime: number) => ({ page: startTime, startTime, duration: 60, totalPages: 9 });

  async function oldDatabase(samples: [startMs: number, md5: string, count: number][]) {
    const d = await NodeDatabaseService.open(':memory:');
    await migrate(d, getMigrations('statistics'));
    for (const sample of samples) {
      await d.execute(
        `INSERT INTO readest_reading_speed (start_time_ms, book_md5, unit, count, duration_ms)
         VALUES (?, ?, 'words', ?, 60000)`,
        sample,
      );
    }
    return StatisticsDb.from(d);
  }

  async function oldDevice(cloud: ReturnType<typeof server>) {
    const stats = await oldDatabase([
      [100_400, 'm1', 200],
      [160_400, 'm1', 210],
      [170_400, 'm2', 220],
      [190_000, 'm1', 230], // after an idle pause, on the page still open
    ]);
    await stats.recordEvents(BOOK, [page(100), page(160), page(220)]);
    await stats.recordEvents(OTHER, [page(170)]);
    // its events were already pushed, without speed
    const speedless = await stats.getEventsForPush(0);
    await cloud.pushChanges({
      statPages: speedless.events.map((e) => ({
        book_hash: e.bookMd5,
        page: e.page,
        start_time: e.startTime,
        duration: e.duration,
        total_pages: e.totalPages,
      })),
    });
    await stats.setCursor('push', 220);
    return stats;
  }
  const total = [{ unit: 'words', count: 860, durationMs: 240_000 }];

  it('reaches other devices with the page events it was read in', async () => {
    const cloud = server();
    const a = await oldDevice(cloud);
    const b = await device();
    await pullStats(b, cloud);
    expect(await b.getReadingSpeedTotals()).toEqual([]);
    const seconds = (await b.getReadingTotals()).seconds;

    await pushStats(a, cloud);
    const counts = (key: string) =>
      (cloud.pages.get(key)!.ext as { speed: PageSpeed[] } | null)?.speed.map((s) => s.count);
    expect(counts('m1:100:100')).toEqual([200]);
    expect(counts('m1:160:160')).toEqual([210, 230]);
    expect(counts('m1:220:220')).toBeUndefined();
    expect(counts('m2:170:170')).toEqual([220]);

    // both hold the same speed, and its own events coming back add nothing
    for (const d of [a, b]) {
      await pullStats(d, cloud);
      expect(await d.getReadingSpeedTotals()).toEqual(total);
    }
    expect((await b.getReadingTotals()).seconds).toBe(seconds);
  });

  it('is sent once, and again if sending it failed', async () => {
    const cloud = server();
    const a = await oldDevice(cloud);
    const offline = { pushChanges: vi.fn().mockRejectedValue(new Error('offline')) };
    await expect(pushStats(a, offline)).rejects.toThrow('offline');

    const push = vi.spyOn(cloud, 'pushChanges');
    await pushStats(a, cloud);
    await pushStats(a, cloud);
    expect(push).toHaveBeenCalledTimes(1);
    const b = await device();
    await pullStats(b, cloud);
    expect(await b.getReadingSpeedTotals()).toEqual(total);
  });

  it('leaves alone speed that page events already carry', async () => {
    const cloud = server();
    const a = await device();
    await a.recordEvents(BOOK, [{ ...page(100), speed: [en] }, page(160)]);
    const push = vi.spyOn(cloud, 'pushChanges');
    await pushStats(a, cloud);
    expect(push).toHaveBeenCalledTimes(1);
    expect(push.mock.calls[0]![0].statPages).toHaveLength(2);
  });

  const placed = (events: PageStatEvent[]) =>
    events.map((e) => [e.bookMd5, e.startTime, e.speed?.map((s) => s.count)]);

  it('goes on an event without speed, which is the only kind that can take it', async () => {
    // another device was reading the book when this one came back to its page
    const stats = await oldDatabase([[190_000, 'm1', 230]]);
    await stats.recordEvents(BOOK, [page(100), { ...page(180), speed: [en] }, page(250)]);
    expect(placed(await stats.getOldSpeedEvents())).toEqual([['m1', 100, [230]]]);
  });

  it('goes on an event that started long before any speed was measured', async () => {
    const stats = await oldDatabase([
      [1_000_000, 'm1', 200],
      [5_000_000, 'm2', 220],
    ]);
    await stats.recordEvents(BOOK, [page(1000)]);
    await stats.recordEvents(OTHER, [page(100)]);
    expect(placed(await stats.getOldSpeedEvents())).toEqual([
      ['m1', 1000, [200]],
      ['m2', 100, [220]],
    ]);
  });

  it('is all found while books are being merged', async () => {
    const stats = await oldDatabase([
      [100_400, 'm1', 200],
      [170_400, 'm2', 220],
    ]);
    await stats.recordEvents(BOOK, [page(100)]);
    await stats.recordEvents(OTHER, [page(170)]);
    const [events] = await Promise.all([stats.getOldSpeedEvents(), stats.mergeBook('m2', BOOK)]);
    expect(events.flatMap((e) => e.speed!.map((s) => s.count))).toEqual([200, 220]);
  });
});
