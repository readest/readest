import { afterEach, expect, test } from 'vitest';
import type * as AppModule from '@/services/webAppService';
import { WebAppService } from '@/services/webAppService';
import type * as DatabaseModule from '@/services/database/webDatabaseService';
import { WebDatabaseService } from '@/services/database/webDatabaseService';
import type { DatabaseService } from '@/types/database';

// The browser lets only one tab have a database file open. A frame stands in for
// the second tab: it loads the module, and the database's worker, on its own.
type Tab = { Database: typeof WebDatabaseService; App: typeof WebAppService };
const SERVICES = import.meta.url.replace(/__tests__.*/, 'services');
const here: Tab = { Database: WebDatabaseService, App: WebAppService };

const name = `tabs-${crypto.randomUUID().slice(0, 8)}.db`;
const opened: DatabaseService[] = [];

const openTab = async (): Promise<Tab> => {
  const frame = document.body.appendChild(document.createElement('iframe'));
  const tab = frame.contentWindow as unknown as {
    eval: (code: string) => Promise<[typeof DatabaseModule, typeof AppModule]>;
  };
  // What Vitest gives a page: the environment, and a hook for dynamic imports.
  Object.assign(tab, {
    process: { env: process.env },
    __vitest_browser_runner__: { wrapDynamicImport: (load: () => unknown) => load() },
  });
  const [database, app] = await tab.eval(`Promise.all([
    import('${SERVICES}/database/webDatabaseService.ts'),
    import('${SERVICES}/webAppService.ts'),
  ])`);
  return { Database: database.WebDatabaseService, App: app.WebAppService };
};

const open = async ({ Database }: Tab) => {
  const db = await Database.open(name);
  opened.push(db);
  return db;
};

const pages = async (db: WebDatabaseService) =>
  (await db.select<{ page: number }>('SELECT page FROM pages ORDER BY page')).map((r) => r.page);

afterEach(async () => {
  for (const db of opened.splice(0)) await db.close();
  for (const frame of document.querySelectorAll('iframe')) frame.remove();
  const root = await navigator.storage.getDirectory();
  for await (const file of root.keys()) if (file.includes(name)) await root.removeEntry(file);
});

test('two tabs read and write one database in turn', async () => {
  const first = await open(here);
  await first.execute('CREATE TABLE pages (page INTEGER)');
  const second = await open(await openTab());
  for (let page = 1; page <= 6; page++) {
    await (page % 2 ? first : second).execute('INSERT INTO pages VALUES (?)', [page]);
  }
  expect(await pages(first)).toEqual([1, 2, 3, 4, 5, 6]);
  expect(await pages(second)).toEqual([1, 2, 3, 4, 5, 6]);
}, 30_000);

test('a tab keeps the database until its transaction ends', async () => {
  const first = await open(here);
  await first.execute('CREATE TABLE pages (page INTEGER)');
  const tab = await openTab();
  await first.execute('BEGIN');
  await first.execute('INSERT INTO pages VALUES (1)');
  const second = open(tab);
  await expect
    .poll(async () => (await navigator.locks.query()).pending?.map((lock) => lock.name))
    .toContain(`database:${name}`);
  await first.select('SELECT 1');
  await first.execute('INSERT INTO pages VALUES (2)');
  await first.execute('COMMIT');
  expect(await pages(await second)).toEqual([1, 2]);
}, 30_000);

test('statements from two tabs at the same time all arrive', async () => {
  const first = await open(here);
  await first.execute('CREATE TABLE pages (page INTEGER)');
  const second = await open(await openTab());
  const all = Array.from({ length: 20 }, (_, i) => i);
  await Promise.all(
    all.map((page) => (page % 2 ? first : second).execute('INSERT INTO pages VALUES (?)', [page])),
  );
  expect(await pages(first)).toEqual(all);
}, 30_000);

test('a read-only connection is still read-only after another tab had its turn', async () => {
  const first = await open(here);
  await first.execute('CREATE TABLE pages (page INTEGER)');
  await first.execute('PRAGMA query_only = 1');
  const second = await open(await openTab());
  await second.execute('INSERT INTO pages VALUES (1)');
  expect(await pages(first)).toEqual([1]);
  await expect(first.execute('INSERT INTO pages VALUES (2)')).rejects.toThrow();
  expect(await pages(second)).toEqual([1]);
}, 30_000);

test('two tabs open a new database at the same time', async () => {
  const tab = await openTab();
  const apps = [here, tab, here, tab].map(({ App }) => new App());
  const dbs = await Promise.all(apps.map((app) => app.openDatabase('statistics', name, 'Data')));
  opened.push(...dbs);
  for (const db of dbs) {
    expect(await db.select('SELECT name FROM __migrations')).not.toHaveLength(0);
  }
}, 30_000);
