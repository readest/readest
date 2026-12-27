import { DatabaseService, DatabaseExecResult, DatabaseRow, DatabaseOpts } from '@/types/database';

interface WasmRunResult {
  changes: number;
  lastInsertRowid: number;
}

interface WasmStatement {
  run(...params: unknown[]): Promise<WasmRunResult>;
  all(...params: unknown[]): Promise<Record<string, unknown>[]>;
}

interface WasmDatabase {
  // Turso's `Database.prepare()` was made async in @readest/turso-database-common
  // (commit a30b6ded4). It still resolves synchronously today, but the package
  // notes the underlying impl may become truly async — accept either shape and
  // always `await` at the call site so we're forward-compatible.
  prepare(sql: string): WasmStatement | Promise<WasmStatement>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
  readonly inTransaction: boolean;
}

const TURN_TIMEOUT_MS = 10_000;

/**
 * The browser lets only one tab have a database file open, so tabs take turns.
 * The one that needs the file queues for its lock and asks for it on a channel;
 * the one that has it closes it as soon as it is not in use, and queues again
 * for its own next statement.
 */
export class WebDatabaseService implements DatabaseService {
  private db?: WasmDatabase;
  private opening?: Promise<WasmDatabase>;
  private closing = Promise.resolve();
  private unlock = () => {};
  private wanted = false;
  private readOnly = false;
  private running = new Set<Promise<unknown>>();
  private closed = false;
  private readonly turns = new BroadcastChannel('readest-database-turns');

  private constructor(
    private readonly path: string,
    private readonly opts?: DatabaseOpts,
  ) {
    this.turns.onmessage = ({ data }) => {
      if (data !== this.path || !this.opening) return;
      this.wanted = true;
      this.yieldFile();
    };
  }

  static async open(path: string, opts?: DatabaseOpts): Promise<WebDatabaseService> {
    const service = new WebDatabaseService(path, opts);
    try {
      await service.track(async () => {});
    } catch (error) {
      service.turns.close();
      throw error;
    }
    return service;
  }

  private lockFile(): Promise<() => void> {
    return new Promise((resolve, reject) => {
      navigator.locks
        .request(
          `database:${this.path}`,
          { signal: AbortSignal.timeout(TURN_TIMEOUT_MS) },
          () => new Promise<void>((unlock) => resolve(unlock)),
        )
        .catch(reject);
      this.turns.postMessage(this.path);
    });
  }

  private async openFile(): Promise<WasmDatabase> {
    let unlock = () => {};
    try {
      unlock = await this.lockFile();
      const mod = await import('@readest/turso-database-wasm/webpack');
      const db = (await mod.connect(this.path, this.opts)) as unknown as WasmDatabase;
      if (this.readOnly) await db.exec('PRAGMA query_only = 1');
      this.unlock = unlock;
      this.db = db;
      return db;
    } catch (error) {
      this.opening = undefined;
      unlock();
      throw error;
    }
  }

  private closeFile(): Promise<void> {
    const { db } = this;
    if (db) {
      this.db = undefined;
      this.opening = undefined;
      this.wanted = false;
      this.closing = (async () => db.close())().finally(this.unlock);
    }
    return this.closing;
  }

  private yieldFile() {
    if (!this.wanted || this.running.size || this.db?.inTransaction) return;
    void this.closeFile().catch(() => {});
  }

  // Every use of the database goes through here, for close() to wait for.
  private async track<T>(use: (db: WasmDatabase) => Promise<T>): Promise<T> {
    if (this.closed) throw new TypeError('The database connection is not open');
    this.opening ??= this.openFile();
    const running = this.opening.then(use);
    this.running.add(running);
    try {
      return await running;
    } finally {
      this.running.delete(running);
      this.yieldFile();
    }
  }

  async execute(sql: string, params: unknown[] = []): Promise<DatabaseExecResult> {
    return this.track(async (db) => {
      const stmt = await db.prepare(sql);
      const result = await stmt.run(...params);
      // Set on the connection, not in the file, so the next one needs it too.
      if (sql === 'PRAGMA query_only = 1') this.readOnly = true;
      return {
        rowsAffected: result.changes,
        lastInsertId: Number(result.lastInsertRowid),
      };
    });
  }

  async select<T extends DatabaseRow = DatabaseRow>(
    sql: string,
    params: unknown[] = [],
  ): Promise<T[]> {
    return this.track(async (db) => {
      const stmt = await db.prepare(sql);
      const rows = await stmt.all(...params);
      return rows as T[];
    });
  }

  async batch(statements: string[]): Promise<void> {
    return this.track(async (db) => {
      await db.exec('BEGIN');
      try {
        for (const sql of statements) {
          await db.exec(sql);
        }
        await db.exec('COMMIT');
      } catch (error: unknown) {
        await db.exec('ROLLBACK');
        throw error;
      }
    });
  }

  async close(): Promise<void> {
    do {
      // Closing under a statement whose file I/O is in flight hangs the page:
      // Turso waits for that I/O in a loop, on the thread it completes on.
      await Promise.allSettled(this.running);
      // Turso is WAL-only with no auto-checkpoint and does not fold the WAL on
      // close by itself; without this the main file never grows past its header
      // and every written byte sits in the -wal sidecar, which file-level copy
      // or sync of the containing directory can miss.
      if (this.db) await this.execute('PRAGMA wal_checkpoint(TRUNCATE)').catch(() => {});
    } while (this.running.size);
    this.closed = true;
    this.turns.close();
    await this.closeFile();
  }
}
