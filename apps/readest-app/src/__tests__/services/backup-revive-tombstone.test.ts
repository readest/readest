// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StatisticsDb } from '@/services/statistics/statisticsDb';
import { createBackupZip, restoreFromBackupZip } from '@/services/backupService';
import { markBookDeleted } from '@/utils/book';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';

vi.mock('@/utils/zip', async () => {
  const { configure } = await import('@zip.js/zip.js');
  return {
    configureZip: async () => configure({ useWebWorkers: false, useCompressionStream: false }),
  };
});

const makeBook = (hash: string, updatedAt: number, deletedAt: number | null = null) =>
  ({ hash, title: hash, format: 'EPUB', createdAt: 1, updatedAt, deletedAt }) as Book;

const makeAppService = (books: Book[]) =>
  ({
    loadLibraryBooks: vi.fn(async () => structuredClone(books)),
    saveLibraryBooks: vi.fn(async () => {}),
    loadSettings: vi.fn(async () => ({})),
    saveSettings: vi.fn(async () => {}),
    resolveFilePath: async () => '/data/Books',
    readDirectory: async () => [],
    exists: async () => true,
    createDir: async () => {},
  }) as unknown as AppService & { saveLibraryBooks: ReturnType<typeof vi.fn> };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('restoring books deleted since the backup', () => {
  // Removing an Audiobookshelf server tombstones its books without touching
  // updatedAt. The library save keeps a tombstone over a row last changed
  // before the delete (#8531), so a restored row must land above it.
  it('lifts each revived book above the tombstone it replaces', async () => {
    vi.spyOn(StatisticsDb, 'open').mockRejectedValue(new Error('no statistics.db'));
    const t = Date.now();
    const zip = await createBackupZip(
      makeAppService([makeBook('a', t - 9_000_000), makeBook('b', t - 3_000_000)]),
      { includeSettings: false },
    );
    const target = makeAppService([
      makeBook('a', t - 9_000_000, t - 1_000_000),
      makeBook('b', t - 2_000_000, t - 2_000_000),
    ]);

    await restoreFromBackupZip(target, new Blob([zip]));

    const saved: Book[] = target.saveLibraryBooks.mock.calls[0]![0];
    const a = saved.find((b) => b.hash === 'a')!;
    const b = saved.find((b) => b.hash === 'b')!;
    expect(a.deletedAt).toBeNull();
    expect(a.updatedAt).toBeGreaterThan(t - 1_000_000);
    expect(b.deletedAt).toBeNull();
    expect(b.updatedAt).toBeGreaterThan(t - 2_000_000);
    // Lifting one book doesn't push the others into the future.
    expect(Math.max(a.updatedAt, b.updatedAt)).toBeLessThanOrEqual(Date.now());
  });

  const restoreOver = async (backup: Book, current: Book) => {
    vi.spyOn(StatisticsDb, 'open').mockRejectedValue(new Error('no statistics.db'));
    const zip = await createBackupZip(makeAppService([backup]), { includeSettings: false });
    const target = makeAppService([current]);
    await restoreFromBackupZip(target, new Blob([zip]));
    return (target.saveLibraryBooks.mock.calls[0]![0] as Book[])[0]!;
  };

  it('brings back the reading status a purge cleared, ahead of the purge', async () => {
    const t = Date.now();
    const backup: Book = {
      ...makeBook('a', t - 9_000_000),
      progress: [10, 10],
      readingStatus: 'finished',
      readingStatusUpdatedAt: t - 9_000_000,
    };
    const purged = { ...backup };
    markBookDeleted(purged, t - 1_000, true);

    const restored = await restoreOver(backup, purged);

    expect(restored.deletedAt).toBeNull();
    expect(restored.readingStatus).toBe('finished');
    // Peers and the cloud row hold the purge's stamp and would clear it again.
    expect(restored.readingStatusUpdatedAt).toBeGreaterThan(purged.readingStatusUpdatedAt!);
  });

  it('keeps a status cleared by hand before a plain delete', async () => {
    const t = Date.now();
    const backup: Book = {
      ...makeBook('a', t - 9_000_000),
      progress: [10, 10],
      readingStatus: 'finished',
      readingStatusUpdatedAt: t - 9_000_000,
    };
    const deleted: Book = {
      ...backup,
      readingStatus: undefined,
      readingStatusUpdatedAt: t - 5_000_000,
    };
    markBookDeleted(deleted, t - 1_000, false);

    const restored = await restoreOver(backup, deleted);

    expect(restored.deletedAt).toBeNull();
    expect(restored.readingStatus).toBeUndefined();
  });
});
