// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { NodeDatabaseService } from '@/services/database/nodeDatabaseService';
import { migrate } from '@/services/database/migrate';
import { getMigrations } from '@/services/database/migrations';
import { ReedyDb } from '@/services/reedy/db/ReedyDb';

// reedy.db as a desktop build on Turso 0.6 leaves it: the app's Reedy
// migrations, then three indexed chunks. Turso 0.8 refuses a full-text index
// written in 0.6's storage format until it is rebuilt.
const FIXTURE = path.join(__dirname, '../fixtures/data/reedy-turso-0.6.db');

let dir: string | undefined;

afterEach(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

async function openFixture(): Promise<NodeDatabaseService> {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reedy-fts-'));
  const file = path.join(dir, 'reedy.db');
  fs.copyFileSync(FIXTURE, file);
  return NodeDatabaseService.open(file, { experimental: ['index_method'] });
}

test('a reedy.db written by Turso 0.6 can still index and search chunks', async () => {
  const svc = await openFixture();
  try {
    await migrate(svc, getMigrations('reedy'));
    const indexing = new ReedyDb(svc).insertChunks([
      {
        id: 'c3',
        bookHash: 'book-a',
        sectionIndex: 3,
        chapterTitle: null,
        startCfi: 'epubcfi(/6/8!/4)',
        endCfi: 'epubcfi(/6/8!/6)',
        positionIndex: 3,
        text: 'The Hatter asks why a raven is like a writing desk',
        tokenCount: 11,
      },
    ]);
    await expect(indexing).resolves.toBeUndefined();
    const match = async (term: string) =>
      (
        await svc.select<{ id: string }>(
          'SELECT id FROM reedy_book_chunks WHERE fts_match(text, ?) ORDER BY id',
          [term],
        )
      ).map((r) => r.id);

    expect(await match('cheshire')).toEqual(['c1']);
    expect(await match('raven')).toEqual(['c3']);
  } finally {
    await svc.close();
  }
});

test('batch rejects with the failing statement when the engine has already ended the transaction', async () => {
  const svc = await openFixture();
  try {
    // Without the rebuild migration, Turso 0.8 refuses the write to the old
    // index and ends the transaction itself, so batch's ROLLBACK finds none.
    await expect(
      svc.batch([
        `INSERT INTO reedy_book_chunks (id, book_hash, section_index, chapter_title, start_cfi, end_cfi, position_index, text, token_count)
         VALUES ('c3', 'book-a', 3, NULL, 'a', 'b', 3, 'raven', 1)`,
      ]),
    ).rejects.toThrow(/created by an older version of Turso/);
  } finally {
    await svc.close();
  }
});
