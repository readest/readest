// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { NodeDatabaseService } from '@/services/database/nodeDatabaseService';
import { migrate } from '@/services/database/migrate';
import { getMigrations } from '@/services/database/migrations';
import { StatisticsDb } from '@/services/statistics/statisticsDb';
import { mergeBookStats, pullSpeeds, pushSpeeds } from '@/services/statistics/statsSync';
import type { StatSpeedRecord } from '@/libs/sync';

// Reading speed sync (#8023): each device pushes one row per book, language
// and unit for every quarter hour it read in, keyed by its first sample there,
// and keeps the rows it pulls apart from its own samples.

async function db() {
  const d = await NodeDatabaseService.open(':memory:');
  await migrate(d, getMigrations('statistics'));
  return StatisticsDb.from(d);
}

const Q = 1_800_000_000_000; // a quarter hour boundary (Unix ms)
const QUARTER = 900_000;
const words = (startTimeMs: number, count = 100, lang = 'en') => ({
  unit: 'words' as const,
  count,
  durationMs: 30_000,
  startTimeMs,
  lang,
});
const row = (patch: Partial<StatSpeedRecord> = {}): StatSpeedRecord => ({
  book_hash: 'a',
  start_time_ms: Q + 60_000,
  lang: 'en',
  unit: 'words',
  count: 100,
  duration_ms: 30_000,
  updated_at: '2026-11-28T10:00:00.000000+00:00',
  ...patch,
});
/** A row as this device keeps it once pulled. */
const pulled = (r: StatSpeedRecord) => ({
  bookMd5: r.book_hash,
  startTimeMs: r.start_time_ms,
  lang: r.lang,
  unit: r.unit,
  count: r.count,
  durationMs: r.duration_ms,
});
const speedClient = () => ({
  pushSpeeds: vi.fn().mockResolvedValue(true),
  pullSpeeds: vi.fn().mockResolvedValue([]),
});

describe('pushSpeeds', () => {
  it('pushes each quarter hour once, and again only when it grows', async () => {
    const stats = await db();
    await stats.insertReadingSpeed('a', words(Q + 1_000));
    await stats.insertReadingSpeed('a', words(Q + 40_000, 80));
    await stats.insertReadingSpeed('a', { ...words(Q + 70_000, 300, 'zh'), unit: 'characters' });
    await stats.insertReadingSpeed('a', words(Q + QUARTER + 5_000, 90));
    // pulled from another device: never pushed back
    await stats.applyRemoteSpeeds([pulled(row({ start_time_ms: Q + 2_000, count: 999 }))]);
    const client = speedClient();

    await pushSpeeds(stats, client as never);
    expect(client.pushSpeeds).toHaveBeenCalledTimes(1);
    expect(client.pushSpeeds.mock.calls[0]![0]).toEqual([
      {
        book_hash: 'a',
        start_time_ms: Q + 1_000,
        lang: 'en',
        unit: 'words',
        count: 180,
        duration_ms: 60_000,
      },
      {
        book_hash: 'a',
        start_time_ms: Q + 70_000,
        lang: 'zh',
        unit: 'characters',
        count: 300,
        duration_ms: 30_000,
      },
      {
        book_hash: 'a',
        start_time_ms: Q + QUARTER + 5_000,
        lang: 'en',
        unit: 'words',
        count: 90,
        duration_ms: 30_000,
      },
    ]);
    expect(await stats.getCursor('speed-push')).toBe(Q + QUARTER + 5_000);

    await pushSpeeds(stats, client as never);
    expect(client.pushSpeeds).toHaveBeenCalledTimes(1);

    // Reading on in the same quarter hour resends that row, grown, under its key.
    await stats.insertReadingSpeed('a', words(Q + QUARTER + 50_000, 110));
    await pushSpeeds(stats, client as never);
    expect(client.pushSpeeds.mock.calls[1]![0]).toEqual([
      {
        book_hash: 'a',
        start_time_ms: Q + QUARTER + 5_000,
        lang: 'en',
        unit: 'words',
        count: 200,
        duration_ms: 60_000,
      },
    ]);
  });
});

describe('pushSpeeds on a server without speed sync', () => {
  it('stops quietly and keeps the cursor, to push everything once it has', async () => {
    const stats = await db();
    await stats.insertReadingSpeed('a', words(Q + 1_000));
    const client = speedClient();
    client.pushSpeeds.mockResolvedValue(false);
    await pushSpeeds(stats, client as never);
    expect(await stats.getCursor('speed-push')).toBe(0);
  });
});

describe('pullSpeeds', () => {
  it('counts other devices’ speed once, skips deleted books’ and its own rows', async () => {
    const stats = await db();
    await stats.insertReadingSpeed('a', words(Q + 1_000, 50));
    await stats.insertReadingSpeed('a', words(Q + 40_000, 70));
    const client = speedClient();
    client.pullSpeeds.mockResolvedValueOnce([
      // this device's own row coming back: its samples already count
      row({ start_time_ms: Q + 1_000, count: 120, duration_ms: 60_000 }),
      row({ book_hash: 'b', start_time_ms: Q + 5_000, count: 120 }),
      row({ book_hash: 'gone', start_time_ms: Q + 9_000, deleted: true }),
      row({ book_hash: 'b', start_time_ms: Q + 5_000, count: 150, duration_ms: 45_000 }),
    ]);

    await pullSpeeds(stats, client as never);
    expect(await stats.getReadingSpeedTotals()).toEqual([
      { unit: 'words', count: 270, durationMs: 105_000 },
    ]);
    expect(await stats.getCursor('speed-pull')).toBe(Date.parse('2026-11-28T10:00:00Z'));

    // A shorter copy of a row already held changes nothing.
    client.pullSpeeds.mockResolvedValueOnce([
      row({ book_hash: 'b', start_time_ms: Q + 5_000, count: 10, duration_ms: 1_000 }),
    ]);
    await pullSpeeds(stats, client as never);
    expect(await stats.getReadingSpeedTotals()).toEqual([
      { unit: 'words', count: 270, durationMs: 105_000 },
    ]);
  });

  it('pages on the last row it got, and resumes a minute before its cursor', async () => {
    const stats = await db();
    const client = speedClient();
    const page = Array.from({ length: 1000 }, (_, i) =>
      row({ book_hash: 'b', start_time_ms: Q + i * 1_000 }),
    );
    client.pullSpeeds.mockResolvedValueOnce(page).mockResolvedValueOnce([]);
    await pullSpeeds(stats, client as never);
    expect(client.pullSpeeds.mock.calls.map((c) => c[0])).toEqual([
      null,
      { ts: '2026-11-28T10:00:00.000000+00:00', book: 'b', start: Q + 999_000 },
    ]);

    await pullSpeeds(stats, client as never);
    expect(client.pullSpeeds.mock.calls[2]![0]).toEqual({
      ts: '2026-11-28T09:59:00.000Z',
      book: '',
      start: 0,
    });
  });
});

describe('mergeBookStats', () => {
  const pages = () => ({
    pushChanges: vi.fn().mockResolvedValue({}),
    pullChanges: vi.fn().mockResolvedValue({}),
  });

  it('pushes the source’s speed, its own and pulled, under the target', async () => {
    const stats = await db();
    const id = await stats.upsertBook({ bookMd5: 'old', title: 'OLD', authors: '' });
    await stats.insertPageEvent(id, { page: 1, startTime: 100, duration: 30, totalPages: 9 });
    await stats.insertReadingSpeed('old', words(Q + 1_000));
    await stats.insertReadingSpeed('old', words(Q + 2_000));
    await stats.applyRemoteSpeeds([pulled(row({ book_hash: 'old', start_time_ms: Q + 3_000 }))]);
    const client = { ...pages(), ...speedClient() };

    await mergeBookStats(stats, client as never, [{ bookMd5: 'old', title: 'OLD', authors: '' }], {
      bookMd5: 'new',
      title: 'NEW',
      authors: '',
    });
    expect(client.pushSpeeds).toHaveBeenCalledWith([
      {
        book_hash: 'new',
        start_time_ms: Q + 1_000,
        lang: 'en',
        unit: 'words',
        count: 200,
        duration_ms: 60_000,
      },
      {
        book_hash: 'new',
        start_time_ms: Q + 3_000,
        lang: 'en',
        unit: 'words',
        count: 100,
        duration_ms: 30_000,
      },
    ]);
  });

  it('still merges when the server has no speed sync', async () => {
    const stats = await db();
    const id = await stats.upsertBook({ bookMd5: 'old', title: 'OLD', authors: '' });
    await stats.insertPageEvent(id, { page: 1, startTime: 100, duration: 30, totalPages: 9 });
    await stats.insertReadingSpeed('old', words(Q + 1_000));
    const client = { ...pages(), ...speedClient() };
    client.pullSpeeds.mockResolvedValue(null);

    await mergeBookStats(stats, client as never, [{ bookMd5: 'old', title: 'OLD', authors: '' }], {
      bookMd5: 'new',
      title: 'NEW',
      authors: '',
    });
    expect((await stats.getBookStats()).map((b) => b.md5)).toEqual(['new']);
    expect(client.pushSpeeds).not.toHaveBeenCalled();
  });

  it('changes nothing when moving the speed fails, so the merge can be retried', async () => {
    const stats = await db();
    const id = await stats.upsertBook({ bookMd5: 'old', title: 'OLD', authors: '' });
    await stats.insertPageEvent(id, { page: 1, startTime: 100, duration: 30, totalPages: 9 });
    await stats.insertReadingSpeed('old', words(Q + 1_000));
    const client = { ...pages(), ...speedClient() };
    client.pushSpeeds.mockRejectedValue(new TypeError('Failed to fetch'));

    await expect(
      mergeBookStats(stats, client as never, [{ bookMd5: 'old', title: 'OLD', authors: '' }], {
        bookMd5: 'new',
        title: 'NEW',
        authors: '',
      }),
    ).rejects.toThrow('Failed to fetch');
    expect(client.pushChanges).not.toHaveBeenCalled();
    expect((await stats.getBookStats()).map((b) => b.md5)).toEqual(['old']);
  });
});
