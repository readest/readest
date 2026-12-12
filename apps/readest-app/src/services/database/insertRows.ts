import type { DatabaseService } from '@/types/database';

// SQLite binds at most 999 parameters in one statement.
export const MAX_PARAMETERS = 999;

/**
 * Insert rows with as few statements as the parameter limit allows: each
 * statement is one call into the database, which on native is an IPC round trip.
 */
export async function insertRows(
  db: DatabaseService,
  target: string,
  rows: unknown[][],
  conflict = '',
  verb: 'INSERT' | 'INSERT OR REPLACE' = 'INSERT',
): Promise<void> {
  const size = Math.floor(MAX_PARAMETERS / (rows[0]?.length || 1));
  for (let start = 0; start < rows.length; start += size) {
    const batch = rows.slice(start, start + size);
    const tuple = `(${batch[0]!.map(() => '?').join(', ')})`;
    await db.execute(
      `${verb} INTO ${target} VALUES ${batch.map(() => tuple).join(', ')} ${conflict}`.trimEnd(),
      batch.flat(),
    );
  }
}
