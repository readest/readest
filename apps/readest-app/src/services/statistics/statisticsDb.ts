import type { AppService } from '@/types/system';
import type { DatabaseService, DatabaseRow } from '@/types/database';
import { insertRows, MAX_PARAMETERS } from '@/services/database/insertRows';
import { DEFAULT_STATS_TRACKING_CONFIG, MAX_READING_SPEED_SAMPLE_MS } from '@/types/statistics';
import type {
  BookStats,
  PageSpeed,
  PageStatEvent,
  ReadingSpeed,
  ReadingSpeedSample,
  StatBook,
} from '@/types/statistics';
import type { BookQuarterHourDuration } from './readingStats';
import type { BookReadingSpeed, ReadingSpeedQuarter } from './readingSpeedStats';

interface BookRow extends DatabaseRow {
  id: number;
  title: string;
  authors: string;
  md5: string;
  total_read_time: number;
  total_read_pages: number;
  last_open: number;
  pages: number;
}

type CursorKey = 'push' | 'pull' | 'bookorbit-push' | `grimmory-push:${string}`;

// Set while pulled events wait for their books' totals to be refreshed.
const TOTALS_PENDING = 'totals-pending';

// Readest caps one page visit at this, so a longer event spans several pages
// (a CrossPoint session recorded in whole percents) and says nothing about pace.
const MAX_PAGE_SECONDS = DEFAULT_STATS_TRACKING_CONFIG.maxEventSeconds;

const BOOKS = [
  'book (title, authors, md5, notes, last_open, highlights, pages, total_read_time, total_read_pages)',
  'ON CONFLICT(title, authors, md5) DO NOTHING',
] as const;
const PAGE_EVENTS = [
  'page_stat_data (id_book, page, start_time, duration, total_pages)',
  `ON CONFLICT(id_book, page, start_time)
   DO UPDATE SET duration = max(duration, excluded.duration), total_pages = excluded.total_pages`,
] as const;
const PAGE_EXT = [
  'readest_page_ext (book_hash, page, start_time, ext)',
  'ON CONFLICT DO NOTHING',
] as const;
const READING_SPEED = [
  'readest_reading_speed (start_time_ms, book_md5, unit, count, duration_ms, lang)',
  'ON CONFLICT DO NOTHING',
] as const;

type PageEvent = Pick<PageStatEvent, 'page' | 'startTime' | 'duration' | 'totalPages'>;
const pageValues = (id: number, event: PageEvent) => [
  id,
  event.page,
  event.startTime,
  event.duration,
  event.totalPages,
];
const speedValues = (md5: string, speed: PageSpeed) => [
  speed.startTimeMs,
  md5,
  speed.unit,
  speed.count,
  speed.durationMs,
  speed.lang,
];
const extValues = (md5: string, page: number, startTime: number, speed: PageSpeed[]) => [
  md5,
  page,
  startTime,
  JSON.stringify({ speed }),
];

const isPositiveInt = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;

const isPageSpeed = (s: unknown): s is PageSpeed => {
  const { lang, unit, count, durationMs, startTimeMs } = (s ?? {}) as Partial<PageSpeed>;
  return (
    typeof lang === 'string' &&
    (unit === 'words' || unit === 'characters') &&
    isPositiveInt(count) &&
    isPositiveInt(durationMs) &&
    isPositiveInt(startTimeMs)
  );
};

/**
 * The speed in a page event's `ext` (#8023). Other devices and clients write
 * it, so an entry this can't read is dropped.
 */
export const readPageSpeed = (ext: unknown): PageSpeed[] | undefined => {
  const speed = (ext as { speed?: unknown } | null)?.speed;
  if (!Array.isArray(speed)) return undefined;
  const valid = speed.filter(isPageSpeed).map(({ lang, unit, count, durationMs, startTimeMs }) => ({
    lang,
    unit,
    count,
    durationMs,
    startTimeMs,
  }));
  return valid.length ? valid : undefined;
};

const speedOf = (ext: unknown) =>
  typeof ext === 'string' ? readPageSpeed(JSON.parse(ext)) : undefined;

/**
 * Per-tab singleton open promise. OPFS permits only ONE access handle per file
 * across the whole origin, so a second `connect()` to statistics.db throws
 * `NoModificationAllowedError`. Every ReadingStatsTracker instance (and split-
 * view books) must therefore share a single connection — we memoise the open
 * and never thrash it.
 */
let sharedDb: Promise<StatisticsDb> | null = null;
let lifecycleBound = false;

function bindLifecycle(): void {
  if (lifecycleBound || typeof document === 'undefined') return;
  lifecycleBound = true;
  // Fold the WAL into the main db when the tab is backgrounded/closed — the
  // most reliable point for best-effort async OPFS work before teardown.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && sharedDb) {
      void sharedDb.then((s) => s.checkpoint()).catch(() => {});
    }
  });
}

/**
 * Typed wrapper over the KOReader-compatible `statistics.db`. All identity is
 * keyed on `book_hash` (= Book.hash); the local autoincrement `id_book` never
 * leaves this class.
 */
export class StatisticsDb {
  // Serializes pulls and deletions so two can't nest BEGINs or interleave.
  private writeLock: Promise<void> = Promise.resolve();
  // Books with pulled events whose totals are not refreshed yet.
  private pendingTotals = new Set<number>();

  private constructor(private readonly db: DatabaseService) {}

  /** Production entry point — opens + migrates statistics.db (per-tab singleton). */
  static async open(appService: AppService): Promise<StatisticsDb> {
    bindLifecycle();
    if (!sharedDb) {
      const opening = (async () => {
        const db = await appService.openDatabase('statistics', 'statistics.db', 'Data');
        return new StatisticsDb(db);
      })();
      sharedDb = opening;
      void opening.catch(() => {
        if (sharedDb === opening) sharedDb = null;
      });
    }
    return sharedDb;
  }

  /** Test/advanced entry point — wrap an already-migrated DatabaseService. */
  static from(db: DatabaseService): StatisticsDb {
    return new StatisticsDb(db);
  }

  /**
   * Fold the WAL into the main db file and truncate it. The Turso engine does
   * NOT implement `PRAGMA wal_autocheckpoint` (so there's no auto threshold to
   * rely on), but `wal_checkpoint(TRUNCATE)` works — verified folding a 688 KB
   * WAL back to 0 B. We call this when the tab is hidden so the WAL stays bounded.
   */
  async checkpoint(): Promise<void> {
    await this.db.execute('PRAGMA wal_checkpoint(TRUNCATE)');
  }

  /** Checkpoint, close the underlying connection, and reset the singleton. */
  async close(): Promise<void> {
    try {
      await this.checkpoint();
    } catch {
      // best-effort — a checkpoint failure must not block close
    }
    await this.db.close();
    sharedDb = null;
  }

  async upsertBook(book: StatBook): Promise<number> {
    const existing = await this.db.select<BookRow>(`SELECT id FROM book WHERE md5 = ? LIMIT 1`, [
      book.bookMd5,
    ]);
    if (existing[0]) {
      // md5 is the identity; keep the latest title/authors (LWW, matches server stat_books).
      await this.db.execute(`UPDATE book SET title = ?, authors = ? WHERE id = ?`, [
        book.title,
        book.authors,
        existing[0].id,
      ]);
      return existing[0].id;
    }
    await this.db.execute(
      `INSERT INTO book (title, authors, md5, notes, last_open, highlights, pages, total_read_time, total_read_pages)
       VALUES (?, ?, ?, 0, 0, 0, 0, 0, 0)
       ON CONFLICT(title, authors, md5) DO NOTHING`,
      [book.title, book.authors, book.bookMd5],
    );
    const rows = await this.db.select<BookRow>(`SELECT id FROM book WHERE md5 = ? LIMIT 1`, [
      book.bookMd5,
    ]);
    return rows[0]!.id;
  }

  private insertRows([target, conflict]: readonly [string, string], rows: unknown[][]) {
    return insertRows(this.db, target, rows, conflict);
  }

  async insertPageEvent(idBook: number, e: PageEvent): Promise<void> {
    await this.insertRows(PAGE_EVENTS, [pageValues(idBook, e)]);
  }

  async recomputeBookTotals(idBook: number): Promise<void> {
    await this.recomputeTotals([idBook]);
  }

  /** Refresh the totals of many books in one statement per 999 ids. */
  private async recomputeTotals(ids: number[]): Promise<void> {
    for (let start = 0; start < ids.length; start += MAX_PARAMETERS) {
      const batch = ids.slice(start, start + MAX_PARAMETERS);
      await this.db.execute(
        `UPDATE book SET
           total_read_time  = COALESCE((SELECT SUM(duration) FROM page_stat_data WHERE id_book = book.id), 0),
           total_read_pages = COALESCE((SELECT COUNT(DISTINCT page) FROM page_stat_data WHERE id_book = book.id), 0),
           last_open        = COALESCE((SELECT MAX(start_time + duration) FROM page_stat_data WHERE id_book = book.id), last_open),
           pages            = COALESCE((SELECT total_pages FROM page_stat_data WHERE id_book = book.id ORDER BY start_time DESC LIMIT 1), pages)
         WHERE id IN (${batch.map(() => '?').join(', ')})`,
        batch,
      );
    }
  }

  /**
   * The first book row of each md5. md5 has no index of its own, so one
   * lookup per book would scan the table once per book.
   */
  private async selectBooksByMd5(md5s: string[]): Promise<Map<string, BookRow>> {
    const found = new Map<string, BookRow>();
    for (let start = 0; start < md5s.length; start += MAX_PARAMETERS) {
      const batch = md5s.slice(start, start + MAX_PARAMETERS);
      const rows = await this.db.select<BookRow>(
        `SELECT id, title, authors, md5 FROM book
         WHERE md5 IN (${batch.map(() => '?').join(', ')}) ORDER BY id`,
        batch,
      );
      for (const row of rows) if (!found.has(row.md5)) found.set(row.md5, row);
    }
    return found;
  }

  /**
   * Book ids for a pulled batch: a book record updates the title and authors
   * (latest wins), and a book known only from its events gets a row named by
   * its hash, which never replaces a real title.
   */
  private async resolveBookIds(
    books: StatBook[],
    events: PageStatEvent[],
  ): Promise<Map<string, number>> {
    const records = new Map(books.map((b) => [b.bookMd5, b]));
    const md5s = [...new Set([...records.keys(), ...events.map((e) => e.bookMd5)])];
    const existing = await this.selectBooksByMd5(md5s);
    for (const [md5, book] of records) {
      const row = existing.get(md5);
      if (row && (row.title !== book.title || row.authors !== book.authors)) {
        await this.db.execute(`UPDATE book SET title = ?, authors = ? WHERE id = ?`, [
          book.title,
          book.authors,
          row.id,
        ]);
      }
    }
    const missing = md5s.filter((md5) => !existing.has(md5));
    await this.insertRows(
      BOOKS,
      missing.map((md5) => {
        const { title, authors } = records.get(md5) ?? { title: md5, authors: '' };
        return [title, authors, md5, 0, 0, 0, 0, 0, 0];
      }),
    );
    const added = await this.selectBooksByMd5(missing);
    return new Map(md5s.map((md5) => [md5, (existing.get(md5) ?? added.get(md5))!.id]));
  }

  /**
   * Returns the median duration of time spent on each page in seconds. Returns
   * `null` if sufficient data is not available.
   *
   * Use the median since reading times are skewed; thus the median must be
   * used to get the middle value.
   */
  async getMedianPageDurationSecs(idBook: number): Promise<number | null> {
    const PAGE_THRESHOLD = 5;
    const rows = await this.db.select<{ duration: number }>(
      `SELECT duration
         FROM page_stat_data
         WHERE id_book = ? AND duration <= ?
         ORDER BY start_time DESC, page DESC
         LIMIT 50`,
      [idBook, MAX_PAGE_SECONDS],
    );
    if (rows.length < PAGE_THRESHOLD) return null;
    // The query orders by recency; sort by value so the middle is the true median.
    const pageDurations = rows.map((d) => d['duration']).sort((a, b) => a - b);
    const mid = Math.floor(pageDurations.length / 2);
    return pageDurations.length % 2 !== 0
      ? (pageDurations[mid] ?? 0)
      : ((pageDurations[mid - 1] ?? 0) + (pageDurations[mid] ?? 0)) / 2;
  }

  /** Load shelf paces in one query, using the same last-50 sample as book labels. */
  async getMedianPageDurationsSecs(): Promise<Record<string, number>> {
    const rows = await this.db.select<{ md5: string; duration: number }>(
      `SELECT md5, duration FROM (
         SELECT b.md5, p.duration,
           ROW_NUMBER() OVER (PARTITION BY p.id_book ORDER BY p.start_time DESC, p.page DESC) AS recency
         FROM page_stat_data p JOIN book b ON b.id = p.id_book
         WHERE p.duration <= ?
       ) WHERE recency <= 50 ORDER BY md5, duration`,
      [MAX_PAGE_SECONDS],
    );
    const samples = new Map<string, number[]>();
    for (const { md5, duration } of rows) {
      const durations = samples.get(md5) ?? [];
      durations.push(duration);
      samples.set(md5, durations);
    }
    const medians: Record<string, number> = {};
    for (const [md5, durations] of samples) {
      if (durations.length < 5) continue;
      const mid = Math.floor(durations.length / 2);
      medians[md5] =
        durations.length % 2 ? durations[mid]! : (durations[mid - 1]! + durations[mid]!) / 2;
    }
    return medians;
  }

  /**
   * Seconds read in each quarter hour (`start_time / 900`). Every UTC offset is
   * a multiple of 15 minutes, so callers can fold these into local days in JS
   * instead of trusting SQL `localtime` to know the host's time zone.
   */
  async getQuarterHourDurations(): Promise<{ quarter: number; seconds: number }[]> {
    return this.db.select<{ quarter: number; seconds: number }>(
      `SELECT start_time / 900 AS quarter, SUM(duration) AS seconds
       FROM page_stat_data GROUP BY quarter ORDER BY quarter`,
    );
  }

  /** Bounded month query shared by native Turso and browser WASM databases. */
  async getBookQuarterHourDurations(
    startTime: number,
    endTime: number,
  ): Promise<BookQuarterHourDuration[]> {
    return this.db.select<BookQuarterHourDuration>(
      `SELECT b.md5 AS bookMd5, b.title, b.authors,
              p.start_time / 900 AS quarter, SUM(p.duration) AS seconds
       FROM page_stat_data p JOIN book b ON b.id = p.id_book
       WHERE p.start_time >= ? AND p.start_time < ? AND p.duration > 0
       GROUP BY b.md5, b.title, b.authors, quarter ORDER BY quarter, b.md5`,
      [startTime, endTime],
    );
  }

  async getReadingTotals(): Promise<{ seconds: number; books: number; pages: number }> {
    const rows = await this.db.select<{ seconds: number; books: number; pages: number }>(
      `SELECT COALESCE(SUM(duration), 0) AS seconds,
              COUNT(DISTINCT id_book) AS books,
              COUNT(DISTINCT id_book || '-' || page) AS pages
       FROM page_stat_data`,
    );
    return rows[0] ?? { seconds: 0, books: 0, pages: 0 };
  }

  /**
   * Keep the speed samples a page event carries: as the event's ext, and as
   * rows for the speed queries, each dated by its own start (a page can carry
   * one that started before it). Every device does this for every event it
   * holds, so one it already has, such as its own coming back from the
   * server, meets the same keys and changes nothing.
   */
  private async insertPageSpeed(
    md5: string,
    e: { page: number; startTime: number; speed?: PageSpeed[] },
  ): Promise<void> {
    if (!e.speed?.length) return;
    await this.insertRows(PAGE_EXT, [extValues(md5, e.page, e.startTime, e.speed)]);
    await this.insertRows(
      READING_SPEED,
      e.speed.map((speed) => speedValues(md5, speed)),
    );
  }

  async getReadingSpeedSamples(startMs: number, endMs: number): Promise<ReadingSpeedSample[]> {
    return this.db.select<ReadingSpeedSample>(
      `SELECT start_time_ms AS startTimeMs, lang, unit, count, duration_ms AS durationMs
       FROM readest_reading_speed
       WHERE start_time_ms >= ? AND start_time_ms < ? AND start_time_ms + duration_ms > ?`,
      [startMs - MAX_READING_SPEED_SAMPLE_MS, endMs, startMs],
    );
  }

  async getReadingSpeedTotals(): Promise<ReadingSpeed[]> {
    return this.db.select<ReadingSpeed>(
      `SELECT unit, SUM(count) AS count, SUM(duration_ms) AS durationMs
       FROM readest_reading_speed GROUP BY unit ORDER BY unit`,
    );
  }

  /**
   * Speed in each quarter hour (`start_time_ms / 900000`), book and language,
   * folded into local days in JS. Per book, so speed with no language can be
   * shown as its book's.
   */
  async getReadingSpeedQuarters(): Promise<ReadingSpeedQuarter[]> {
    return this.db.select<ReadingSpeedQuarter>(
      `SELECT start_time_ms / 900000 AS quarter, book_md5 AS md5, lang, unit,
              SUM(count) AS count, SUM(duration_ms) AS durationMs
       FROM readest_reading_speed GROUP BY quarter, book_md5, lang, unit
       ORDER BY quarter, lang, unit, book_md5`,
    );
  }

  /** Each book's speed in each language, most recently read first. */
  async getBookReadingSpeeds(): Promise<BookReadingSpeed[]> {
    return this.db.select<BookReadingSpeed>(
      // KOReader keys book rows on (title, authors, md5): join the first row of
      // each md5 only, so a book with two rows isn't counted twice.
      `SELECT r.book_md5 AS md5, COALESCE(b.title, r.book_md5) AS title,
              COALESCE(b.authors, '') AS authors, r.lang AS lang, r.unit AS unit,
              SUM(r.count) AS count, SUM(r.duration_ms) AS durationMs,
              MAX(r.start_time_ms + r.duration_ms) AS lastRead
       FROM readest_reading_speed r
       LEFT JOIN (SELECT md5, MIN(id) AS id FROM book GROUP BY md5) f ON f.md5 = r.book_md5
       LEFT JOIN book b ON b.id = f.id
       GROUP BY r.book_md5, r.lang, r.unit ORDER BY lastRead DESC`,
    );
  }

  async getBookByMd5(md5: string): Promise<BookRow | null> {
    const rows = await this.db.select<BookRow>(`SELECT * FROM book WHERE md5 = ? LIMIT 1`, [md5]);
    return rows[0] ?? null;
  }

  /** Events with start_time > cursor, joined to their md5, for pushing. */
  async getEventsForPush(
    sinceStartTime: number,
  ): Promise<{ events: PageStatEvent[]; books: StatBook[] }> {
    // Under the write lock: an event and its speed are saved in two statements,
    // and a push that read the event alone would move its cursor past the speed.
    const rows = await this.exclusive(() =>
      this.db.select<DatabaseRow>(
        `SELECT b.md5 AS bookMd5, b.title AS title, b.authors AS authors,
              p.page AS page, p.start_time AS startTime, p.duration AS duration,
              p.total_pages AS totalPages, x.ext AS ext
       FROM page_stat_data p JOIN book b ON b.id = p.id_book
       LEFT JOIN readest_page_ext x
         ON x.book_hash = b.md5 AND x.page = p.page AND x.start_time = p.start_time
       WHERE p.start_time > ?
       ORDER BY p.start_time ASC`,
        [sinceStartTime],
      ),
    );
    const events: PageStatEvent[] = rows.map((r) => ({
      bookMd5: String(r['bookMd5']),
      page: Number(r['page']),
      startTime: Number(r['startTime']),
      duration: Number(r['duration']),
      totalPages: Number(r['totalPages']),
      speed: speedOf(r['ext']),
    }));
    const bookMap = new Map<string, StatBook>();
    for (const r of rows) {
      const md5 = String(r['bookMd5']);
      if (!bookMap.has(md5)) {
        bookMap.set(md5, {
          bookMd5: md5,
          title: String(r['title']),
          authors: String(r['authors']),
        });
      }
    }
    return { events, books: [...bookMap.values()] };
  }

  // The statistics connection is shared across ReadingStatsTracker instances
  // (split view), and a second concurrent pull would open a BEGIN inside this
  // one's still-open BEGIN ("cannot start a transaction within a transaction",
  // Sentry READEST-N). The per-op native lock can't make a multi-statement
  // transaction atomic on its own, so pulls and deletions run one at a time.
  private async exclusive<T>(work: () => Promise<T>): Promise<T> {
    const prev = this.writeLock;
    let release!: () => void;
    this.writeLock = new Promise<void>((resolve) => (release = resolve));
    await prev;
    try {
      return await work();
    } finally {
      release();
    }
  }

  /** Per-book totals, most recently read first; only `md5` when given. */
  async getBookStats(md5?: string): Promise<BookStats[]> {
    return this.db.select<BookStats>(
      `SELECT b.md5 AS md5, b.title AS title, b.authors AS authors,
              SUM(p.duration) AS seconds, COUNT(DISTINCT p.page) AS pages,
              MAX(p.start_time + p.duration) AS lastRead
       FROM page_stat_data p JOIN book b ON b.id = p.id_book
       ${md5 ? 'WHERE b.md5 = ?' : ''}
       GROUP BY b.md5 ORDER BY lastRead DESC`,
      md5 ? [md5] : [],
    );
  }

  /** Delete every page event of a book, and its book row. */
  async deleteBook(md5: string): Promise<void> {
    await this.exclusive(() => this.deleteEventsBefore(md5, Number.MAX_SAFE_INTEGER));
  }

  /** Every page event of a book with its speed, oldest first. */
  async getBookEvents(md5: string): Promise<PageStatEvent[]> {
    return this.exclusive(() => this.selectBookEvents(md5));
  }

  private async selectBookEvents(md5: string): Promise<PageStatEvent[]> {
    const rows = await this.db.select<{
      page: number;
      startTime: number;
      duration: number;
      totalPages: number;
      ext: string | null;
    }>(
      `SELECT p.page AS page, p.start_time AS startTime, p.duration AS duration,
              p.total_pages AS totalPages, x.ext AS ext
       FROM page_stat_data p JOIN book b ON b.id = p.id_book
       LEFT JOIN readest_page_ext x
         ON x.book_hash = b.md5 AND x.page = p.page AND x.start_time = p.start_time
       WHERE b.md5 = ? ORDER BY p.start_time, p.page`,
      [md5],
    );
    return rows.map(({ ext, ...r }) => ({ bookMd5: md5, ...r, speed: speedOf(ext) }));
  }

  /**
   * Move every event of `source` onto `target` (a key both hold keeps the
   * longer duration), then delete `source`.
   */
  /**
   * Record a book's page events and refresh its totals, after any merge,
   * deletion or pull in progress: run between them, the events could go to a
   * row that is then deleted, or be deleted without being merged.
   */
  async recordEvents(book: StatBook, events: Omit<PageStatEvent, 'bookMd5'>[]): Promise<void> {
    await this.exclusive(async () => {
      const id = await this.upsertBook(book);
      for (const e of events) {
        await this.insertPageEvent(id, e);
        await this.insertPageSpeed(book.bookMd5, e);
      }
      await this.recomputeBookTotals(id);
    });
  }

  async mergeBook(source: string, target: StatBook): Promise<void> {
    await this.exclusive(async () => {
      await this.db.execute('BEGIN');
      try {
        const events = await this.selectBookEvents(source);
        const id = await this.upsertBook(target);
        for (const e of events) {
          await this.insertPageEvent(id, e);
          await this.insertPageSpeed(target.bookMd5, e);
        }
        await this.recomputeBookTotals(id);
        // Speed saved before it rode on page events (#8023), and a sample both
        // hold at the same moment stays once, like a page event.
        await this.db.execute(
          `INSERT INTO readest_reading_speed (start_time_ms, book_md5, unit, count, duration_ms, lang)
           SELECT start_time_ms, ?, unit, count, duration_ms, lang FROM readest_reading_speed
           WHERE book_md5 = ? ON CONFLICT DO NOTHING`,
          [target.bookMd5, source],
        );
        await this.deleteEventsBefore(source, Number.MAX_SAFE_INTEGER);
        await this.db.execute('COMMIT');
      } catch (err) {
        await this.db.execute('ROLLBACK');
        throw err;
      }
    });
  }

  /**
   * Delete a book's events and speed samples that started before `before`;
   * drop its row once no events are left.
   */
  private async deleteEventsBefore(md5: string, before: number): Promise<void> {
    await this.db.execute(
      `DELETE FROM readest_reading_speed WHERE book_md5 = ? AND start_time_ms < ?`,
      [md5, Math.min(before * 1000, Number.MAX_SAFE_INTEGER)],
    );
    await this.db.execute(`DELETE FROM readest_page_ext WHERE book_hash = ? AND start_time < ?`, [
      md5,
      before,
    ]);
    const rows = await this.db.select<BookRow>(`SELECT id FROM book WHERE md5 = ?`, [md5]);
    for (const { id } of rows) {
      await this.db.execute(`DELETE FROM page_stat_data WHERE id_book = ? AND start_time < ?`, [
        id,
        before,
      ]);
      const left = await this.db.select<{ n: number }>(
        `SELECT COUNT(*) AS n FROM page_stat_data WHERE id_book = ?`,
        [id],
      );
      if (left[0]?.n) await this.recomputeBookTotals(id);
      else await this.db.execute(`DELETE FROM book WHERE id = ?`, [id]);
    }
  }

  /**
   * Apply pulled books and events in one transaction. With `deferTotals` the
   * books' totals are refreshed by `refreshPendingTotals` instead, once for a
   * pull of many pages; the database records that they wait, so a pull cut
   * short leaves them to the next one.
   */
  async applyRemoteEvents(
    books: StatBook[],
    events: PageStatEvent[],
    { deferTotals = false, pullCursor }: { deferTotals?: boolean; pullCursor?: number } = {},
  ): Promise<void> {
    if (books.length === 0 && events.length === 0) {
      if (pullCursor !== undefined) await this.exclusive(() => this.advancePullCursor(pullCursor));
      return;
    }
    await this.exclusive(async () => {
      // One transaction for the whole pulled batch: a single commit instead of
      // O(rows) fsyncs, and the apply is atomic (a failed pull leaves no partial
      // state). Critical when a fresh device backfills tens of thousands of rows.
      await this.db.execute('BEGIN');
      try {
        const idByMd5 = await this.resolveBookIds(books, events);
        const touched = new Set<number>();
        const pages: ReturnType<typeof pageValues>[] = [];
        const extensions: ReturnType<typeof extValues>[] = [];
        const speeds: ReturnType<typeof speedValues>[] = [];
        for (const e of events) {
          const id = idByMd5.get(e.bookMd5)!;
          pages.push(pageValues(id, e));
          const speed = readPageSpeed(e);
          if (speed) {
            extensions.push(extValues(e.bookMd5, e.page, e.startTime, speed));
            for (const sample of speed) speeds.push(speedValues(e.bookMd5, sample));
          }
          touched.add(id);
        }
        // Full statements: as many rows as the parameter limit allows.
        await this.insertRows(PAGE_EVENTS, pages);
        await this.insertRows(PAGE_EXT, extensions);
        await this.insertRows(READING_SPEED, speeds);
        if (deferTotals && touched.size) {
          await this.setState(TOTALS_PENDING, 1);
          for (const id of touched) this.pendingTotals.add(id);
        } else {
          await this.recomputeTotals([...touched]);
        }
        // A book whose statistics were deleted on another device (#7494).
        for (const b of books) {
          if (b.deletedAt !== undefined) await this.deleteEventsBefore(b.bookMd5, b.deletedAt);
        }
        // The cursor commits with the page it covers.
        if (pullCursor !== undefined) await this.advancePullCursor(pullCursor);
        await this.db.execute('COMMIT');
      } catch (err) {
        await this.db.execute('ROLLBACK');
        throw err;
      }
    });
  }

  /**
   * Refresh the totals that pulled events left waiting: those of this
   * session's pull, or every book's when an earlier pull was cut short.
   */
  async refreshPendingTotals(): Promise<void> {
    await this.exclusive(async () => {
      const pending = await this.getState(TOTALS_PENDING);
      if (!pending && this.pendingTotals.size === 0) return;
      const ids = this.pendingTotals.size
        ? [...this.pendingTotals]
        : (await this.db.select<BookRow>('SELECT id FROM book')).map((row) => row.id);
      await this.db.execute('BEGIN');
      try {
        await this.recomputeTotals(ids);
        await this.setState(TOTALS_PENDING, 0);
        await this.db.execute('COMMIT');
      } catch (err) {
        await this.db.execute('ROLLBACK');
        throw err;
      }
      this.pendingTotals.clear();
    });
  }

  private async getState(key: string): Promise<number> {
    const rows = await this.db.select<{ value: number }>(
      `SELECT value FROM readest_stat_sync_state WHERE key = ?`,
      [key],
    );
    return rows[0]?.value ?? 0;
  }

  private async setState(key: string, value: number): Promise<void> {
    await this.db.execute(
      `INSERT INTO readest_stat_sync_state (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [key, value],
    );
  }

  getCursor(key: CursorKey): Promise<number> {
    return this.getState(key);
  }

  setCursor(key: CursorKey, value: number): Promise<void> {
    return this.setState(key, value);
  }

  /** Move the pull cursor forward only: overlapping pulls never move it back. */
  private async advancePullCursor(value: number): Promise<void> {
    await this.db.execute(
      `INSERT INTO readest_stat_sync_state (key, value) VALUES ('pull', ?)
       ON CONFLICT(key) DO UPDATE SET value = max(value, excluded.value)`,
      [value],
    );
  }
}
