export type { DatabaseOpts } from '@readest/turso-database-common';

export interface DatabaseExecResult {
  rowsAffected: number;
  lastInsertId: number;
}

export type DatabaseRow = Record<string, unknown>;

// One piece of a file the database writes itself: the BLOB a query returns
// (first column of the first row), or a byte range of a file beside the
// database. Paths are relative to the database's directory.
export type DatabaseBlobPart =
  | { kind: 'query'; query: string; values: unknown[] }
  | { kind: 'range'; path: string; offset: number; length: number };

export interface DatabaseService {
  execute(sql: string, params?: unknown[]): Promise<DatabaseExecResult>;
  select<T extends DatabaseRow = DatabaseRow>(sql: string, params?: unknown[]): Promise<T[]>;
  batch(statements: string[]): Promise<void>;
  close(): Promise<void>;
  // Native only: writes `parts` in order to `path` (relative to the
  // database's directory) without moving the bytes through JS, and resolves
  // to each part's length.
  writeBlobFile?(path: string, parts: DatabaseBlobPart[]): Promise<number[]>;
}
