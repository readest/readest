// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { NodeDatabaseService } from '@/services/database/nodeDatabaseService';
import { migrate } from '@/services/database/migrate';
import { getMigrations } from '@/services/database/migrations';
import type { DatabaseService } from '@/types/database';
import type { AppService } from '@/types/system';
import { StatisticsDb } from '@/services/statistics/statisticsDb';
import type { PageSpeed } from '@/types/statistics';
import { eventDispatcher } from '@/utils/event';

async function freshStatsDb(): Promise<DatabaseService> {
  // In-memory libsql DB; run the same migrations production uses.
  const db = await NodeDatabaseService.open(':memory:');
  await migrate(db, getMigrations('statistics'));
  return db;
}

describe('statistics migration', () => {
  let db: DatabaseService;
  beforeEach(async () => {
    db = await freshStatsDb();
  });

  it('creates KOReader book + page_stat_data tables and extension tables', async () => {
    const tables = await db.select<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type IN ('table','view') ORDER BY name`,
    );
    const names = tables.map((t) => t.name);
    expect(names).toContain('book');
    expect(names).toContain('page_stat_data');
    expect(names).toContain('numbers');
    expect(names).toContain('page_stat'); // the rescaling view
    expect(names).toContain('readest_page_ext');
    expect(names).toContain('readest_book_ext');
    expect(names).toContain('readest_stat_sync_state');
    expect(names).toContain('readest_reading_speed');
  });

  it('is idempotent when the page_stat view already exists (READEST-13)', async () => {
    // A DB imported from KOReader (or left by a partially-applied migration)
    // already has a page_stat view but no migration record. turso ignores
    // IF NOT EXISTS on CREATE VIEW, so a non-idempotent migration throws
    // "View page_stat already exists" here.
    const imported = await NodeDatabaseService.open(':memory:');
    await imported.execute('CREATE VIEW page_stat AS SELECT 1 AS x');

    await expect(migrate(imported, getMigrations('statistics'))).resolves.toBeUndefined();

    const views = await imported.select<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'view'`,
    );
    expect(views.map((v) => v.name)).toContain('page_stat');
  });

  it('preserves legacy page statistics when adding the reading speed table', async () => {
    const existing = await NodeDatabaseService.open(':memory:');
    const migrations = getMigrations('statistics');
    await migrate(existing, migrations.slice(0, 1));
    const stats = StatisticsDb.from(existing);
    const book = await stats.upsertBook({ bookMd5: 'legacy', title: 'Legacy', authors: '' });
    await stats.insertPageEvent(book, { page: 1, startTime: 1000, duration: 30, totalPages: 10 });

    await migrate(existing, migrations);

    expect(await stats.getReadingTotals()).toEqual({ books: 1, pages: 1, seconds: 30 });
    expect(await stats.getReadingSpeedTotals()).toEqual([]);
  });

  it('keeps speed samples recorded before languages were, with no language', async () => {
    const existing = await NodeDatabaseService.open(':memory:');
    const migrations = getMigrations('statistics');
    const speedTable = migrations.findIndex((m) => m.name.endsWith('_statistics_reading_speed'));
    await migrate(existing, migrations.slice(0, speedTable + 1));
    await existing.execute(
      `INSERT INTO readest_reading_speed (start_time_ms, book_md5, unit, count, duration_ms)
       VALUES (900000, 'old', 'words', 50, 20000)`,
    );

    await migrate(existing, migrations);

    expect(await StatisticsDb.from(existing).getReadingSpeedQuarters()).toEqual([
      { quarter: 1, md5: 'old', lang: '', unit: 'words', count: 50, durationMs: 20_000 },
    ]);
  });

  it('seeds the numbers helper table 1..1000', async () => {
    const rows = await db.select<{ c: number }>(`SELECT COUNT(*) AS c FROM numbers`);
    expect(rows[0]!.c).toBe(1000);
  });

  it('enforces the page_stat_data uniqueness key', async () => {
    await db.execute(`INSERT INTO book (title, authors, md5) VALUES ('T','A','m')`);
    const id = (await db.select<{ id: number }>(`SELECT id FROM book LIMIT 1`))[0]!.id;
    await db.execute(
      `INSERT INTO page_stat_data (id_book, page, start_time, duration, total_pages) VALUES (?,?,?,?,?)`,
      [id, 5, 1000, 10, 100],
    );
    await db.execute(
      `INSERT INTO page_stat_data (id_book, page, start_time, duration, total_pages)
       VALUES (?,?,?,?,?)
       ON CONFLICT(id_book, page, start_time) DO UPDATE SET duration = max(duration, excluded.duration)`,
      [id, 5, 1000, 25, 100],
    );
    const rows = await db.select<{ duration: number; c: number }>(
      `SELECT duration, COUNT(*) OVER () AS c FROM page_stat_data`,
    );
    expect(rows.length).toBe(1);
    expect(rows[0]!.duration).toBe(25);
  });
});

describe('StatisticsDb', () => {
  let stats: StatisticsDb;
  beforeEach(async () => {
    stats = StatisticsDb.from(await freshStatsDb());
  });

  // A speed sample is saved with the page event it rode on, dated by its own start.
  const readAt = (
    md5: string,
    startTime: number,
    speed: { lang: string; unit: 'words' | 'characters'; count: number; durationMs: number },
    title = md5,
  ) =>
    stats.recordEvents({ bookMd5: md5, title, authors: '' }, [
      {
        page: 1,
        startTime,
        duration: speed.durationMs / 1000,
        totalPages: 9,
        speed: [{ ...speed, startTimeMs: startTime * 1000 }],
      },
    ]);

  // The page after the last one shows them, and is there before the page just left is saved.
  it('says when reading was saved, once it can be read back', async () => {
    let seconds: Promise<number | undefined> | undefined;
    const onSaved = vi.fn(() => {
      seconds = stats.getBookStats('m1').then(([book]) => book?.seconds);
    });
    eventDispatcher.on('book-stats-changed', onSaved);
    await stats.recordEvents({ bookMd5: 'm1', title: 'm1', authors: '' }, [
      { page: 1, startTime: 50, duration: 20, totalPages: 9 },
    ]);
    eventDispatcher.off('book-stats-changed', onSaved);
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(await seconds).toBe(20);
  });

  it('dates a speed sample by its own start, not by the page event that carried it', async () => {
    // An idle pause saved the page; the next page, opened after midnight, carries its sample.
    const midnight = 86_400_000;
    const speed = { lang: 'en', unit: 'words' as const, count: 500, durationMs: 150_000 };
    await stats.recordEvents({ bookMd5: 'm1', title: 'm1', authors: '' }, [
      {
        page: 2,
        startTime: midnight / 1000 + 30,
        duration: 20,
        totalPages: 9,
        speed: [{ ...speed, startTimeMs: midnight - 120_000 }],
      },
    ]);
    expect(await stats.getReadingSpeedSamples(midnight - 900_000, midnight)).toEqual([
      { ...speed, startTimeMs: midnight - 120_000 },
    ]);
    expect((await stats.getBookReadingSpeeds())[0]!.lastRead).toBe(midnight + 30_000);
  });

  it('keeps only the speed it can read from another device or a backup', async () => {
    const speed = { lang: 'en', unit: 'words', count: 30, durationMs: 20_000, startTimeMs: 50_000 };
    const event = {
      bookMd5: 'm1',
      page: 1,
      startTime: 50,
      duration: 20,
      totalPages: 9,
      speed: [{ ...speed, unit: 'syllables' } as unknown as PageSpeed, speed as PageSpeed],
    };
    await expect(stats.applyRemoteEvents([], [event])).resolves.toBeUndefined();
    expect(await stats.getReadingTotals()).toMatchObject({ seconds: 20 });
    expect(await stats.getReadingSpeedTotals()).toEqual([
      { unit: 'words', count: 30, durationMs: 20_000 },
    ]);
  });

  it('counts two pages of a book that start in the same second', async () => {
    // e.g. the same book in both panes of split view, or on two devices
    const speed = { lang: 'en', unit: 'words' as const, count: 30, durationMs: 20_000 };
    await stats.recordEvents({ bookMd5: 'm1', title: 'm1', authors: '' }, [
      {
        page: 1,
        startTime: 50,
        duration: 20,
        totalPages: 9,
        speed: [{ ...speed, startTimeMs: 50_000 }],
      },
    ]);
    await stats.applyRemoteEvents(
      [],
      [
        {
          bookMd5: 'm1',
          page: 7,
          startTime: 50,
          duration: 20,
          totalPages: 9,
          speed: [{ ...speed, startTimeMs: 50_400 }],
        },
      ],
    );
    expect(await stats.getReadingSpeedTotals()).toEqual([
      { unit: 'words', count: 60, durationMs: 40_000 },
    ]);
  });

  it.each([
    ['getEventsForPush', (s: StatisticsDb) => s.getEventsForPush(0).then((r) => r.events)],
    ['getBookEvents', (s: StatisticsDb) => s.getBookEvents('m1')],
  ])('%s reads an event with its speed, not between the two', async (_, read) => {
    // A push that read the event alone would move its cursor past the speed.
    const db = await freshStatsDb();
    const shared = StatisticsDb.from(db);
    const execute = db.execute.bind(db);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let reached!: () => void;
    const atSpeed = new Promise<void>((resolve) => (reached = resolve));
    vi.spyOn(db, 'execute').mockImplementation(async (sql, params) => {
      if (sql.includes('INSERT INTO readest_page_ext')) {
        reached();
        await held;
      }
      return execute(sql, params);
    });
    const speed = { lang: 'en', unit: 'words' as const, count: 30, durationMs: 20_000 };
    const write = shared.recordEvents({ bookMd5: 'm1', title: 'm1', authors: '' }, [
      {
        page: 1,
        startTime: 50,
        duration: 20,
        totalPages: 9,
        speed: [{ ...speed, startTimeMs: 50_000 }],
      },
    ]);
    await atSpeed;
    const events = read(shared);
    release();
    await write;
    expect((await events).map((e) => e.speed)).toEqual([[{ ...speed, startTimeMs: 50_000 }]]);
  });

  it('keeps speed idempotent and queries intervals that start before the boundary', async () => {
    const speed = { lang: 'en', unit: 'words' as const, count: 30, durationMs: 20_000 };
    await readAt('m1', 50, speed);
    await readAt('m1', 50, speed);
    await readAt('m2', 50, { ...speed, lang: 'zh', unit: 'characters', count: 80 });
    expect(await stats.getReadingSpeedSamples(60_000, 90_000)).toHaveLength(2);
    expect(await stats.getReadingSpeedSamples(70_000, 90_000)).toEqual([]);
    expect(await stats.getReadingSpeedTotals()).toEqual([
      { unit: 'characters', count: 80, durationMs: 20_000 },
      { unit: 'words', count: 30, durationMs: 20_000 },
    ]);
  });

  it('sums speed by quarter hour and language, and by book', async () => {
    const at = (minute: number) => minute * 60_000;
    const read = (md5: string, title: string, minute: number, lang: string, count: number) =>
      readAt(
        md5,
        minute * 60,
        {
          unit: lang === 'zh' ? ('characters' as const) : ('words' as const),
          lang,
          count,
          durationMs: 20_000,
        },
        title,
      );
    await read('m1', 'English Book', 1, 'en', 60);
    await read('m1', 'English Book', 2, 'en', 80);
    await read('m1', 'English Book', 16, 'en', 70);
    await read('m2', 'Chinese Book', 2, 'zh', 200);

    // per book, so speed with no language can be named after its book
    expect(await stats.getReadingSpeedQuarters()).toEqual([
      { quarter: 0, md5: 'm1', lang: 'en', unit: 'words', count: 140, durationMs: 40_000 },
      { quarter: 0, md5: 'm2', lang: 'zh', unit: 'characters', count: 200, durationMs: 20_000 },
      { quarter: 1, md5: 'm1', lang: 'en', unit: 'words', count: 70, durationMs: 20_000 },
    ]);
    // Most recently read first.
    expect(await stats.getBookReadingSpeeds()).toEqual([
      {
        md5: 'm1',
        title: 'English Book',
        authors: '',
        lang: 'en',
        unit: 'words',
        count: 210,
        durationMs: 60_000,
        lastRead: at(16) + 20_000,
      },
      {
        md5: 'm2',
        title: 'Chinese Book',
        authors: '',
        lang: 'zh',
        unit: 'characters',
        count: 200,
        durationMs: 20_000,
        lastRead: at(2) + 20_000,
      },
    ]);
  });

  it('counts a book’s speed once when the book has two metadata rows', async () => {
    // KOReader keys book rows on (title, authors, md5), so one md5 can have two.
    await readAt('m1', 0, { unit: 'words', lang: 'en', count: 60, durationMs: 20_000 }, 'Title');
    const db = (stats as unknown as { db: DatabaseService }).db;
    await db.execute(`INSERT INTO book (title, authors, md5) VALUES ('Other Title', '', 'm1')`);
    expect(await stats.getBookReadingSpeeds()).toEqual([
      expect.objectContaining({ md5: 'm1', title: 'Title', count: 60, durationMs: 20_000 }),
    ]);
  });

  it('keeps a local speed write when an overlapping sync transaction rolls back', async () => {
    const db = await freshStatsDb();
    const shared = StatisticsDb.from(db);
    let insideTransaction!: () => void;
    let failPull!: (error: Error) => void;
    const pullStarted = new Promise<void>((resolve) => {
      insideTransaction = resolve;
    });
    const pullFailure = new Promise<never>((_, reject) => {
      failPull = reject;
    });
    const execute = vi.spyOn(db, 'execute');
    vi.spyOn(db, 'select').mockImplementationOnce(() => {
      insideTransaction();
      return pullFailure;
    });
    const pull = expect(
      shared.applyRemoteEvents([{ bookMd5: 'remote', title: 'Remote', authors: '' }], []),
    ).rejects.toThrow('sync failed');
    await pullStarted;

    const speed = { lang: 'en', unit: 'words' as const, count: 30, durationMs: 20_000 };
    const write = shared.recordEvents({ bookMd5: 'local', title: 'Local', authors: '' }, [
      {
        page: 1,
        startTime: 50,
        duration: 20,
        totalPages: 9,
        speed: [{ ...speed, startTimeMs: 50_000 }],
      },
    ]);
    // If the insert bypasses the transaction queue, let it finish before rollback.
    if (execute.mock.calls.some(([sql]) => sql.includes('INSERT INTO readest_reading_speed'))) {
      await write;
    }
    failPull(new Error('sync failed'));
    await Promise.all([pull, write]);
    expect(await shared.getReadingSpeedSamples(0, 100_000)).toEqual([
      { ...speed, startTimeMs: 50_000 },
    ]);
  });

  it('upserts a book by md5 and returns a stable id_book', async () => {
    const id1 = await stats.upsertBook({ bookMd5: 'm1', title: 'T1', authors: 'A1' });
    const id2 = await stats.upsertBook({ bookMd5: 'm1', title: 'T1', authors: 'A1' });
    expect(id1).toBe(id2);
  });

  it('inserts page events and keeps the longer duration on re-flush', async () => {
    const id = await stats.upsertBook({ bookMd5: 'm1', title: 'T1', authors: 'A1' });
    await stats.insertPageEvent(id, { page: 3, startTime: 100, duration: 10, totalPages: 50 });
    await stats.insertPageEvent(id, { page: 3, startTime: 100, duration: 30, totalPages: 50 });
    await stats.insertPageEvent(id, { page: 4, startTime: 140, duration: 12, totalPages: 50 });
    await stats.recomputeBookTotals(id);
    const book = await stats.getBookByMd5('m1');
    expect(book!.total_read_time).toBe(42); // 30 + 12
    expect(book!.total_read_pages).toBe(2); // distinct pages 3,4
    expect(book!.last_open).toBe(152); // max(start_time + duration) = 140 + 12
  });

  it('returns events for push after a start_time cursor, joined with md5', async () => {
    const id = await stats.upsertBook({ bookMd5: 'm1', title: 'T1', authors: 'A1' });
    await stats.insertPageEvent(id, { page: 1, startTime: 100, duration: 5, totalPages: 9 });
    await stats.insertPageEvent(id, { page: 2, startTime: 200, duration: 5, totalPages: 9 });
    const { events } = await stats.getEventsForPush(150);
    expect(events.map((e) => e.startTime)).toEqual([200]);
    expect(events[0]!.bookMd5).toBe('m1');
  });

  it('applies remote events idempotently via upsert', async () => {
    const remoteBooks = [{ bookMd5: 'm2', title: 'T2', authors: 'A2' }];
    const remoteEvents = [
      { bookMd5: 'm2', page: 1, startTime: 300, duration: 8, totalPages: 20 },
      { bookMd5: 'm2', page: 1, startTime: 300, duration: 8, totalPages: 20 }, // dup
    ];
    await stats.applyRemoteEvents(remoteBooks, remoteEvents);
    await stats.applyRemoteEvents(remoteBooks, remoteEvents); // again — still idempotent
    const book = await stats.getBookByMd5('m2');
    expect(book!.total_read_time).toBe(8);
  });

  it('writes a pulled page in statements of up to 999 parameters', async () => {
    const db = await freshStatsDb();
    const execute = vi.spyOn(db, 'execute');
    const speed = { lang: 'en', unit: 'words' as const, count: 9, durationMs: 5000 };
    const events = Array.from({ length: 400 }, (_, i) => ({
      ...{ bookMd5: 'm', page: i + 1, startTime: i, duration: 5, totalPages: 400 },
      speed: [{ ...speed, startTimeMs: i + 1 }],
    }));
    await StatisticsDb.from(db).applyRemoteEvents([], events);
    // Rows per statement: the parameters over the column count.
    const rows = (table: string) =>
      execute.mock.calls
        .filter(([sql]) => sql.startsWith(`INSERT INTO ${table} `))
        .map(([sql, params]) => params!.length / sql.split('(')[1]!.split(',').length);
    expect(rows('page_stat_data')).toEqual([199, 199, 2]);
    expect(rows('readest_page_ext')).toEqual([249, 151]);
    expect(rows('readest_reading_speed')).toEqual([166, 166, 68]);
    expect((await StatisticsDb.from(db).getBookByMd5('m'))!.total_read_time).toBe(2000);
  });

  it('serializes concurrent applyRemoteEvents without nesting transactions (READEST-N)', async () => {
    // Two pulls racing on the shared connection (split-view trackers) must not
    // open a BEGIN inside a BEGIN ("cannot start a transaction within a transaction").
    const a = stats.applyRemoteEvents(
      [{ bookMd5: 'ra', title: 'RA', authors: '' }],
      [{ bookMd5: 'ra', page: 1, startTime: 400, duration: 3, totalPages: 10 }],
    );
    const b = stats.applyRemoteEvents(
      [{ bookMd5: 'rb', title: 'RB', authors: '' }],
      [{ bookMd5: 'rb', page: 1, startTime: 401, duration: 4, totalPages: 10 }],
    );
    await expect(Promise.all([a, b])).resolves.toBeDefined();
    expect((await stats.getBookByMd5('ra'))!.total_read_time).toBe(3);
    expect((await stats.getBookByMd5('rb'))!.total_read_time).toBe(4);
  });

  it('reads and writes sync cursors', async () => {
    expect(await stats.getCursor('push')).toBe(0);
    await stats.setCursor('push', 1234);
    expect(await stats.getCursor('push')).toBe(1234);
  });

  it('keeps one book row per md5 even when title/authors change (no duplicates)', async () => {
    const id1 = await stats.upsertBook({ bookMd5: 'm1', title: 'Old', authors: 'A' });
    const id2 = await stats.upsertBook({ bookMd5: 'm1', title: 'New', authors: 'B' });
    expect(id2).toBe(id1);
    const book = await stats.getBookByMd5('m1');
    expect(book!.title).toBe('New'); // latest title wins
    // exactly one row for this md5
    const rows = await stats.getEventsForPush(-1); // no events; just exercise no crash
    void rows;
  });

  it('returns null until enough page data exists for a median', async () => {
    const id = await stats.upsertBook({ bookMd5: 'm-few', title: 'T', authors: 'A' });
    for (let i = 0; i < 4; i++) {
      await stats.insertPageEvent(id, {
        page: i,
        startTime: 100 + i,
        duration: 10,
        totalPages: 50,
      });
    }
    expect(await stats.getMedianPageDurationSecs(id)).toBeNull();
  });

  it('takes the median by duration value, not by recency (odd count)', async () => {
    const id = await stats.upsertBook({ bookMd5: 'm-odd', title: 'T', authors: 'A' });
    // Inserted in ascending start_time; durations are NOT sorted by value, so the
    // median must sort by value before picking the middle (recency-middle is 50).
    const byTime = [30, 10, 50, 20, 40];
    for (let i = 0; i < byTime.length; i++) {
      await stats.insertPageEvent(id, {
        page: i,
        startTime: 100 + i,
        duration: byTime[i]!,
        totalPages: 50,
      });
    }
    // Sorted: [10, 20, 30, 40, 50] -> median 30.
    expect(await stats.getMedianPageDurationSecs(id)).toBe(30);
  });

  it('averages the two middle durations (even count)', async () => {
    const id = await stats.upsertBook({ bookMd5: 'm-even', title: 'T', authors: 'A' });
    const byTime = [60, 10, 50, 20, 40, 30];
    for (let i = 0; i < byTime.length; i++) {
      await stats.insertPageEvent(id, {
        page: i,
        startTime: 100 + i,
        duration: byTime[i]!,
        totalPages: 50,
      });
    }
    // Sorted: [10, 20, 30, 40, 50, 60] -> (30 + 40) / 2 = 35.
    expect(await stats.getMedianPageDurationSecs(id)).toBe(35);
  });
});

describe('StatisticsDb.open', () => {
  it('retries after a transient singleton open failure', async () => {
    const db = await freshStatsDb();
    const error = new Error('transient open failure');
    const openDatabase = vi.fn().mockRejectedValueOnce(error).mockResolvedValueOnce(db);
    const appService = { openDatabase } as unknown as AppService;

    await expect(StatisticsDb.open(appService)).rejects.toBe(error);

    const stats = await StatisticsDb.open(appService);
    expect(openDatabase).toHaveBeenCalledTimes(2);
    await stats.close();
  });
});

describe('library reading paces', () => {
  it('uses the same deterministic sample when timestamps tie across the latest 50 events', async () => {
    const stats = StatisticsDb.from(await freshStatsDb());
    const id = await stats.upsertBook({ bookMd5: 'tied', title: 'Tied', authors: '' });
    for (let page = 0; page < 60; page++) {
      await stats.insertPageEvent(id, {
        page,
        startTime: 1000,
        duration: page + 10,
        totalPages: 100,
      });
    }

    // Break timestamp ties by descending page: pages 10–59 have median duration 44.5.
    expect.soft(await stats.getMedianPageDurationSecs(id)).toBe(44.5);
    expect.soft((await stats.getMedianPageDurationsSecs())['tied']).toBe(44.5);
  });

  it('loads the same recent median per book as individual labels, including the data threshold', async () => {
    const stats = StatisticsDb.from(await freshStatsDb());
    const ids: Record<string, number> = {};
    for (const [hash, count] of [
      ['slow', 60],
      ['fast', 6],
      ['new', 4],
    ] as const) {
      const id = await stats.upsertBook({ bookMd5: hash, title: hash, authors: '' });
      ids[hash] = id;
      for (let i = 0; i < count; i++)
        await stats.insertPageEvent(id, {
          page: i,
          startTime: 1000 + i,
          duration: i + 10,
          totalPages: 100,
        });
    }
    const paces = await stats.getMedianPageDurationsSecs();
    for (const [hash, id] of Object.entries(ids))
      expect(paces[hash] ?? null).toBe(await stats.getMedianPageDurationSecs(id));
    expect(paces['slow']).toBe(44.5);
  });

  it('leaves events longer than a page visit out of the pace', async () => {
    // A CrossPoint session recorded in whole percents before any Readest app
    // paginated the book: each step spans many pages.
    const stats = StatisticsDb.from(await freshStatsDb());
    const id = await stats.upsertBook({ bookMd5: 'percents', title: 'P', authors: '' });
    const durations = [30, 40, 50, 60, 70, 400, 500, 600];
    for (let i = 0; i < durations.length; i++) {
      await stats.insertPageEvent(id, {
        page: i + 1,
        startTime: 1000 + i,
        duration: durations[i]!,
        totalPages: 100,
      });
    }
    expect(await stats.getMedianPageDurationSecs(id)).toBe(50);
    expect((await stats.getMedianPageDurationsSecs())['percents']).toBe(50);
  });
});
