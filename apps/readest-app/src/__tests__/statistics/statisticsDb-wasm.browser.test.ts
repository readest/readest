import { afterEach, expect, test } from 'vitest';
import { WebDatabaseService } from '@/services/database/webDatabaseService';
import { StatisticsDb } from '@/services/statistics/statisticsDb';

// A statistics.db (synthetic history of public-domain books) in which adding
// a Jane Eyre page 248 event splits a full index leaf whose neighbours are
// full too. Turso's WASM build before 0.8.0-pre.6 yields there with no I/O in
// flight and waits forever for an I/O completion, so Restore from Backup hung.
const FIXTURE_URL = new URL('../fixtures/data/repro-stats-leaf-split.db', import.meta.url).href;
const JANE_EYRE = {
  bookMd5: '749c60692514273e71dc3ba8d1197063',
  title: 'Jane Eyre',
  authors: 'Charlotte Brontë',
};

let cleanup: (() => Promise<void>) | undefined;

afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

test('applies a page event that splits a full index leaf', async () => {
  const name = `stats-leaf-split-${crypto.randomUUID().slice(0, 8)}.db`;
  const bytes = await (await fetch(FIXTURE_URL)).arrayBuffer();
  const root = await navigator.storage.getDirectory();
  const file = await (await root.getFileHandle(name, { create: true })).createWritable();
  await file.write(bytes);
  await file.close();
  const db = await WebDatabaseService.open(name);
  cleanup = async () => {
    await db.close();
    for (const f of [name, `${name}-wal`]) await root.removeEntry(f).catch(() => undefined);
  };
  const stats = StatisticsDb.from(db);
  const event = { ...JANE_EYRE, page: 248, startTime: 1794967698, duration: 50, totalPages: 790 };

  const outcome = await Promise.race([
    stats.applyRemoteEvents([JANE_EYRE], [event]).then(() => 'applied'),
    new Promise((resolve) => setTimeout(() => resolve('timed out'), 10_000)),
  ]);

  expect(outcome).toBe('applied');
  const events = await stats.getBookEvents(JANE_EYRE.bookMd5);
  expect(events.find((e) => e.page === 248)).toMatchObject({ startTime: 1794967698, duration: 50 });
}, 30_000);
