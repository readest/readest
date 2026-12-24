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
}

export class WebDatabaseService implements DatabaseService {
  private db: WasmDatabase;
  private running = new Set<Promise<unknown>>();
  private closed = false;

  private constructor(db: WasmDatabase) {
    this.db = db;
  }

  static async open(path: string, opts?: DatabaseOpts): Promise<WebDatabaseService> {
    const mod = await import('@readest/turso-database-wasm/webpack');
    const db = (await mod.connect(path, opts)) as unknown as WasmDatabase;
    return new WebDatabaseService(db);
  }

  // Every use of the database goes through here, for close() to wait for.
  private async track<T>(use: () => Promise<T>): Promise<T> {
    if (this.closed) throw new TypeError('The database connection is not open');
    const running = use();
    this.running.add(running);
    try {
      return await running;
    } finally {
      this.running.delete(running);
    }
  }

  async execute(sql: string, params: unknown[] = []): Promise<DatabaseExecResult> {
    return this.track(async () => {
      const stmt = await this.db.prepare(sql);
      const result = await stmt.run(...params);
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
    return this.track(async () => {
      const stmt = await this.db.prepare(sql);
      const rows = await stmt.all(...params);
      return rows as T[];
    });
  }

  async batch(statements: string[]): Promise<void> {
    return this.track(async () => {
      await this.db.exec('BEGIN');
      try {
        for (const sql of statements) {
          await this.db.exec(sql);
        }
        await this.db.exec('COMMIT');
      } catch (error: unknown) {
        await this.db.exec('ROLLBACK');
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
      await this.execute('PRAGMA wal_checkpoint(TRUNCATE)').catch(() => {});
    } while (this.running.size);
    this.closed = true;
    await this.db.close();
  }
}
