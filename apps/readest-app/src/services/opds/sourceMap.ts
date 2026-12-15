import { normalizeOPDSSourceUrl } from './virtualBook';
import type { Book } from '@/types/book';
import type { DatabaseService } from '@/types/database';
import type { AppService } from '@/types/system';

// One connection at a time. On web opds.db is a single OPFS file with one
// exclusive access handle, and auto-download looks up and records sources for
// several books at once, so overlapping opens failed with "database is
// locked" or raced a fresh file into "short read on page 1" (#7489).
let queue: Promise<unknown> = Promise.resolve();

export const withOPDSDb = <T>(
  appService: AppService,
  fn: (db: DatabaseService) => Promise<T>,
): Promise<T> => {
  const run = queue.then(async () => {
    const db = await appService.openDatabase('opds', 'opds.db', 'Data');
    try {
      return await fn(db);
    } finally {
      try {
        await db.close();
      } catch (closeError) {
        console.warn('[OPDS] failed to close opds.db:', closeError);
      }
    }
  });
  queue = run.catch(() => {});
  return run;
};

export const upsertOPDSSourceMapping = async (
  appService: AppService,
  input: { catalogId: string; sourceUrl: string; bookHash: string },
): Promise<void> => {
  const normalizedUrl = normalizeOPDSSourceUrl(input.sourceUrl);
  if (!input.catalogId || !normalizedUrl || !input.bookHash) return;

  await withOPDSDb(appService, (db) =>
    db.execute(
      `
        INSERT INTO opds_source_mappings (catalog_id, source_url, book_hash)
        VALUES (?, ?, ?)
        ON CONFLICT(catalog_id, source_url)
        DO UPDATE SET book_hash = excluded.book_hash
      `,
      [input.catalogId, normalizedUrl, input.bookHash],
    ),
  );
};

export const findBookByOPDSSources = async (
  appService: AppService,
  input: { catalogId: string; sourceUrls: string[]; library: Book[] },
): Promise<Book | null> => {
  const sourceUrls = Array.from(
    new Set(
      input.sourceUrls.flatMap((url) => {
        if (!url) return [];
        const normalized = normalizeOPDSSourceUrl(url);
        return normalized && normalized !== url
          ? [normalized, url]
          : normalized
            ? [normalized]
            : [];
      }),
    ),
  );
  if (!input.catalogId || sourceUrls.length === 0 || input.library.length === 0) return null;

  const rows = await withOPDSDb(appService, (db) =>
    db.select<{ book_hash: string }>(
      `
        SELECT book_hash
        FROM opds_source_mappings
        WHERE catalog_id = ?
          AND source_url IN (${sourceUrls.map(() => '?').join(', ')})
      `,
      [input.catalogId, ...sourceUrls],
    ),
  );
  return (
    rows
      .map((row) => input.library.find((book) => book.hash === row.book_hash && !book.deletedAt))
      .find(Boolean) ?? null
  );
};

export const upsertOPDSEntryMapping = async (
  appService: AppService,
  input: { catalogId: string; entryId: string; bookHash: string },
): Promise<void> => {
  if (!input.catalogId || !input.entryId || !input.bookHash) return;

  await withOPDSDb(appService, (db) =>
    db.execute(
      `
        INSERT INTO opds_entry_mappings (catalog_id, entry_id, book_hash)
        VALUES (?, ?, ?)
        ON CONFLICT(catalog_id, entry_id)
        DO UPDATE SET book_hash = excluded.book_hash
      `,
      [input.catalogId, input.entryId, input.bookHash],
    ),
  );
};

export const listOPDSEntryMappings = async (
  appService: AppService,
  catalogIds: string[],
): Promise<Record<string, Record<string, string>>> => {
  const uniqueCatalogIds = Array.from(new Set(catalogIds.filter(Boolean)));
  if (uniqueCatalogIds.length === 0) return {};

  const rows = await withOPDSDb(appService, (db) =>
    db.select<{ catalog_id: string; entry_id: string; book_hash: string }>(
      `
        SELECT catalog_id, entry_id, book_hash
        FROM opds_entry_mappings
        WHERE catalog_id IN (${uniqueCatalogIds.map(() => '?').join(', ')})
      `,
      uniqueCatalogIds,
    ),
  );

  const mappings: Record<string, Record<string, string>> = {};
  for (const row of rows) {
    if (!mappings[row.catalog_id]) {
      mappings[row.catalog_id] = {};
    }
    mappings[row.catalog_id]![row.entry_id] = row.book_hash;
  }
  return mappings;
};

export const listOPDSSourceMappings = async (
  appService: AppService,
  catalogIds: string[],
): Promise<Record<string, Record<string, string>>> => {
  const uniqueCatalogIds = Array.from(new Set(catalogIds.filter(Boolean)));
  if (uniqueCatalogIds.length === 0) return {};

  const rows = await withOPDSDb(appService, (db) =>
    db.select<{ catalog_id: string; source_url: string; book_hash: string }>(
      `
        SELECT catalog_id, source_url, book_hash
        FROM opds_source_mappings
        WHERE catalog_id IN (${uniqueCatalogIds.map(() => '?').join(', ')})
      `,
      uniqueCatalogIds,
    ),
  );

  const mappings: Record<string, Record<string, string>> = {};
  for (const row of rows) {
    if (!mappings[row.catalog_id]) {
      mappings[row.catalog_id] = {};
    }
    mappings[row.catalog_id]![row.source_url] = row.book_hash;
  }
  return mappings;
};

/**
 * Delete all OPDS entry and source mapping rows belonging to a catalog.
 */
export const deleteOPDSCatalogMappings = async (
  appService: AppService,
  catalogId: string,
): Promise<void> => {
  if (!catalogId) return;

  await withOPDSDb(appService, async (db) => {
    await db.execute('BEGIN');
    try {
      await db.execute(`DELETE FROM opds_entry_mappings WHERE catalog_id = ?`, [catalogId]);
      await db.execute(`DELETE FROM opds_source_mappings WHERE catalog_id = ?`, [catalogId]);
      await db.execute('COMMIT');
    } catch (error) {
      try {
        await db.execute('ROLLBACK');
      } catch {
        // Preserve primary error
      }
      throw error;
    }
  });
};

/**
 * Delete all OPDS entry and source mapping rows referencing a book hash.
 */
export const deleteOPDSMappingsByBookHash = async (
  appService: AppService,
  bookHash: string,
): Promise<void> => {
  if (!bookHash) return;

  await withOPDSDb(appService, async (db) => {
    await db.execute('BEGIN');
    try {
      await db.execute(`DELETE FROM opds_entry_mappings WHERE book_hash = ?`, [bookHash]);
      await db.execute(`DELETE FROM opds_source_mappings WHERE book_hash = ?`, [bookHash]);
      await db.execute('COMMIT');
    } catch (error) {
      try {
        await db.execute('ROLLBACK');
      } catch {
        // Preserve primary error
      }
      throw error;
    }
  });
};

/**
 * Migrate all OPDS mapping and virtual feed cache rows from `oldCatalogId` to
 * `newCatalogId` (e.g., when a local catalog adopts its cross-device `contentId`).
 */
export const migrateOPDSCatalogMappings = async (
  appService: AppService,
  oldCatalogId: string,
  newCatalogId: string,
): Promise<void> => {
  if (!oldCatalogId || !newCatalogId || oldCatalogId === newCatalogId) return;

  await withOPDSDb(appService, async (db) => {
    await db.execute('BEGIN');
    try {
      await db.execute(
        `
          INSERT INTO opds_entry_mappings (catalog_id, entry_id, book_hash)
          SELECT ?, entry_id, book_hash
          FROM opds_entry_mappings
          WHERE catalog_id = ?
          ON CONFLICT(catalog_id, entry_id)
          DO UPDATE SET book_hash = excluded.book_hash
        `,
        [newCatalogId, oldCatalogId],
      );
      await db.execute(`DELETE FROM opds_entry_mappings WHERE catalog_id = ?`, [oldCatalogId]);

      await db.execute(
        `
          INSERT INTO opds_source_mappings (catalog_id, source_url, book_hash)
          SELECT ?, source_url, book_hash
          FROM opds_source_mappings
          WHERE catalog_id = ?
          ON CONFLICT(catalog_id, source_url)
          DO UPDATE SET book_hash = excluded.book_hash
        `,
        [newCatalogId, oldCatalogId],
      );
      await db.execute(`DELETE FROM opds_source_mappings WHERE catalog_id = ?`, [oldCatalogId]);

      const feedRes = await db.execute(
        `
          INSERT OR IGNORE INTO opds_virtual_feeds (catalog_id, feed_url, next_page_url, fetched_at)
          SELECT ?, feed_url, next_page_url, fetched_at
          FROM opds_virtual_feeds
          WHERE catalog_id = ?
        `,
        [newCatalogId, oldCatalogId],
      );
      await db.execute(`DELETE FROM opds_virtual_feeds WHERE catalog_id = ?`, [oldCatalogId]);

      if (feedRes.rowsAffected > 0) {
        await db.execute(
          `
            INSERT OR IGNORE INTO opds_virtual_entries (
              catalog_id, entry_id, position, title, author,
              acquisition_url, mime_type, cover_url, updated, metadata_json
            )
            SELECT
              ?, entry_id, position, title, author,
              acquisition_url, mime_type, cover_url, updated, metadata_json
            FROM opds_virtual_entries
            WHERE catalog_id = ?
          `,
          [newCatalogId, oldCatalogId],
        );
      }
      await db.execute(`DELETE FROM opds_virtual_entries WHERE catalog_id = ?`, [oldCatalogId]);

      await db.execute('COMMIT');
    } catch (error) {
      try {
        await db.execute('ROLLBACK');
      } catch {
        // Preserve primary error
      }
      throw error;
    }
  });
};
