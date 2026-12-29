import type { AppService } from '@/types/system';
import type { DatabaseService, DatabaseRow } from '@/types/database';
import { DEFAULT_STATS_TRACKING_CONFIG, MAX_READING_SPEED_SAMPLE_MS } from '@/types/statistics';
import type {
  BookStats,
  PageSpeed,
  PageStatEvent,
  ReadingSpeed,
  ReadingSpeedSample,
  StatBook,
} from '@/types/statistics';
import { eventDispatcher } from '@/utils/event';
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

type CursorKey = 'push' | 'old-speed-push' | 'pull' | 'bookorbit-push' | `grimmory-push:${string}`;

// Readest caps one page visit at this, so a longer event spans several pages
// (a CrossPoint session recorded in whole percents) and says nothing about pace.
const MAX_PAGE_SECONDS = DEFAULT_STATS_TRACKING_CONFIG.maxEventSeconds;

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

  async insertPageEvent(idBook: number, e: Omit<PageStatEvent, 'bookMd5' | 'speed'>) {
    await this.insertEvents([{ ...e, idBook, bookMd5: '' }]);
  }

  /** Each statement is a native call, so rows share one up to SQLite's 999 parameters. */
  private async insertRows(insert: string, rows: unknown[][], conflict: string) {
    const size = Math.floor(999 / (rows[0]?.length ?? 1));
    for (let i = 0; i < rows.length; i += size) {
      const batch = rows.slice(i, i + size);
      const values = batch.map((row) => `(${row.map(() => '?').join(', ')})`).join(', ');
      await this.db.execute(`${insert} VALUES ${values} ${conflict}`, batch.flat());
    }
  }

  async recomputeBookTotals(idBook: number): Promise<void> {
    await this.db.execute(
      `UPDATE book SET
         total_read_time  = COALESCE((SELECT SUM(duration) FROM page_stat_data WHERE id_book = ?), 0),
         total_read_pages = COALESCE((SELECT COUNT(DISTINCT page) FROM page_stat_data WHERE id_book = ?), 0),
         last_open        = COALESCE((SELECT MAX(start_time + duration) FROM page_stat_data WHERE id_book = ?), last_open),
         pages            = COALESCE((SELECT total_pages FROM page_stat_data WHERE id_book = ? ORDER BY start_time DESC LIMIT 1), pages)
       WHERE id = ?`,
      [idBook, idBook, idBook, idBook, idBook],
    );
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
  private async insertEvents(events: (PageStatEvent & { idBook: number })[]): Promise<void> {
    await this.insertRows(
      'INSERT INTO page_stat_data (id_book, page, start_time, duration, total_pages)',
      events.map((e) => [e.idBook, e.page, e.startTime, e.duration, e.totalPages]),
      `ON CONFLICT(id_book, page, start_time)
       DO UPDATE SET duration = max(duration, excluded.duration), total_pages = excluded.total_pages`,
    );
    const timed = events.filter((e) => e.speed?.length);
    await this.insertRows(
      'INSERT INTO readest_page_ext (book_hash, page, start_time, ext)',
      timed.map((e) => [e.bookMd5, e.page, e.startTime, JSON.stringify({ speed: e.speed })]),
      'ON CONFLICT DO NOTHING',
    );
    await this.insertRows(
      'INSERT INTO readest_reading_speed (start_time_ms, book_md5, unit, count, duration_ms, lang)',
      timed.flatMap((e) =>
        e.speed!.map((s) => [s.startTimeMs, e.bookMd5, s.unit, s.count, s.durationMs, s.lang]),
      ),
      'ON CONFLICT DO NOTHING',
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

  /**
   * The speed v0.12.26 saved, which no page event carries (#9395), each sample
   * on the event it was read in: its book's latest to have started by then, or
   * else its first. The server never replaces speed, so only events without any
   * can take it. A sample has its own start, so its date doesn't change.
   */
  async getOldSpeedEvents(): Promise<PageStatEvent[]> {
    // Under one lock: a merge between the reads would move a book's events.
    return this.exclusive(async () => {
      const books = await this.db.select<{ md5: string }>(
        'SELECT DISTINCT book_md5 AS md5 FROM readest_reading_speed ORDER BY book_md5',
      );
      const old: PageStatEvent[] = [];
      for (const { md5 } of books) {
        const samples = await this.db.select<PageSpeed>(
          `SELECT lang, unit, count, duration_ms AS durationMs, start_time_ms AS startTimeMs
           FROM readest_reading_speed WHERE book_md5 = ? ORDER BY start_time_ms`,
          [md5],
        );
        const events = await this.selectBookEvents(md5);
        const keyOf = (s: PageSpeed) => `${s.startTimeMs}:${s.unit}`;
        const carried = new Set(events.flatMap((e) => e.speed?.map(keyOf) ?? []));
        const free = events.filter((e) => !e.speed);
        let i = 0;
        for (const sample of samples) {
          if (!free.length || carried.has(keyOf(sample))) continue;
          while (i + 1 < free.length && free[i + 1]!.startTime * 1000 <= sample.startTimeMs) i++;
          (free[i]!.speed ??= []).push(sample);
        }
        old.push(...free.filter((e) => e.speed));
      }
      return old;
    });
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
      await this.insertEvents(events.map((e) => ({ ...e, idBook: id, bookMd5: book.bookMd5 })));
      await this.recomputeBookTotals(id);
    });
    void eventDispatcher.dispatch('book-stats-changed');
  }

  async mergeBook(source: string, target: StatBook): Promise<void> {
    await this.exclusive(async () => {
      await this.db.execute('BEGIN');
      try {
        const events = await this.selectBookEvents(source);
        const id = await this.upsertBook(target);
        await this.insertEvents(events.map((e) => ({ ...e, idBook: id, bookMd5: target.bookMd5 })));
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

  async applyRemoteEvents(books: StatBook[], events: PageStatEvent[]): Promise<void> {
    if (books.length === 0 && events.length === 0) return;
    await this.exclusive(async () => {
      // One transaction for the whole pulled batch: a single commit instead of
      // O(rows) fsyncs, and the apply is atomic (a failed pull leaves no partial
      // state). Critical when a fresh device backfills tens of thousands of rows.
      await this.db.execute('BEGIN');
      try {
        const idByMd5 = new Map<string, number>();
        for (const b of books) idByMd5.set(b.bookMd5, await this.upsertBook(b));
        // A paged pull can deliver an event before its book record. Its placeholder
        // row is named by the hash and never replaces a real title.
        for (const { bookMd5 } of events) {
          if (idByMd5.has(bookMd5)) continue;
          const [row] = await this.db.select<BookRow>('SELECT id FROM book WHERE md5 = ? LIMIT 1', [
            bookMd5,
          ]);
          idByMd5.set(
            bookMd5,
            row?.id ?? (await this.upsertBook({ bookMd5, title: bookMd5, authors: '' })),
          );
        }
        // From another device or a backup: keep only the speed this version can read.
        const rows = events.map((e) => ({
          ...e,
          idBook: idByMd5.get(e.bookMd5)!,
          speed: readPageSpeed(e),
        }));
        await this.insertEvents(rows);
        for (const id of new Set(rows.map((e) => e.idBook))) await this.recomputeBookTotals(id);
        // A book whose statistics were deleted on another device (#7494).
        for (const b of books) {
          if (b.deletedAt !== undefined) await this.deleteEventsBefore(b.bookMd5, b.deletedAt);
        }
        await this.db.execute('COMMIT');
      } catch (err) {
        await this.db.execute('ROLLBACK');
        throw err;
      }
    });
  }

  async getCursor(key: CursorKey): Promise<number> {
    const rows = await this.db.select<{ value: number }>(
      `SELECT value FROM readest_stat_sync_state WHERE key = ?`,
      [key],
    );
    return rows[0]?.value ?? 0;
  }

  async setCursor(key: CursorKey, value: number): Promise<void> {
    await this.db.execute(
      `INSERT INTO readest_stat_sync_state (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [key, value],
    );
  }
}
