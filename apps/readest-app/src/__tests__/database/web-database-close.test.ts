// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { WebDatabaseService } from '@/services/database/webDatabaseService';

const { log, pending } = vi.hoisted(() => ({
  log: [] as string[],
  pending: [] as (() => void)[],
}));

// Statements finish when the test says so; the checkpoint and transaction
// control finish at once.
vi.mock('@readest/turso-database-wasm/webpack', () => {
  const step = (sql: string) =>
    new Promise<void>((resolve) => {
      const done = () => {
        log.push(sql);
        resolve();
      };
      if (/^(?:PRAGMA|BEGIN|COMMIT)/.test(sql)) done();
      else pending.push(done);
    });
  return {
    connect: async () => ({
      prepare: (sql: string) => ({
        run: async () => {
          await step(sql);
          return { changes: 1, lastInsertRowid: 1 };
        },
        all: async () => {
          await step(sql);
          return [];
        },
      }),
      exec: step,
      close: () => {
        log.push('close');
        return new Promise<void>((resolve) => pending.push(resolve));
      },
    }),
  };
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('WebDatabaseService.close', () => {
  beforeEach(() => {
    log.length = 0;
    pending.length = 0;
  });

  // Turso waits for the file I/O of a statement it drops in a loop, and in the
  // browser that I/O can't finish until the loop ends: the page hangs.
  test.each([
    ['execute', (db: WebDatabaseService) => db.execute('INSERT')],
    ['select', (db: WebDatabaseService) => db.select('SELECT')],
    ['batch', (db: WebDatabaseService) => db.batch(['UPDATE'])],
  ])('waits for a running %s before closing the database', async (_name, run) => {
    const db = await WebDatabaseService.open('close-test.db');
    const running = run(db);
    await settle();
    const closing = db.close();
    await settle();
    expect(log).not.toContain('close');

    pending.shift()!();
    await running;
    await settle();
    expect(log.at(-1)).toBe('close');
    pending.shift()!();
    await closing;
  });

  test('waits for a statement started while it closes, and starts none after', async () => {
    const db = await WebDatabaseService.open('close-test.db');
    const first = db.execute('INSERT');
    await settle();
    const closing = db.close();
    const second = db.select('SELECT');
    await settle();
    pending.shift()!();
    await first;
    await settle();
    expect(log).not.toContain('close');

    pending.shift()!();
    await second;
    await settle();
    expect(log.at(-1)).toBe('close');
    await expect(db.select('SELECT')).rejects.toThrow('not open');

    pending.shift()!();
    await closing;
  });
});

describe('WebDatabaseService in several tabs', () => {
  beforeEach(() => {
    log.length = 0;
    pending.length = 0;
  });

  const askForFile = async () => {
    const channel = new BroadcastChannel('readest-database-turns');
    channel.postMessage('close-test.db');
    await vi.waitFor(() => expect(log.at(-1)).toBe('close'));
    channel.close();
  };

  test('gives up after a while when another tab keeps the database, and tries again next time', async () => {
    const db = await WebDatabaseService.open('close-test.db');
    await askForFile();
    let letGo = () => {};
    const held = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    const other = navigator.locks.request('database:close-test.db', () => held);
    pending.shift()!();

    vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(AbortSignal.abort(new Error('timeout')));
    await expect(db.execute('PRAGMA first')).rejects.toThrow('timeout');
    letGo();
    await other;
    await expect(db.execute('PRAGMA second')).resolves.toMatchObject({ rowsAffected: 1 });

    const closing = db.close();
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    pending.shift()!();
    await closing;
  });

  test('is closed only once the file it was handing over is', async () => {
    const db = await WebDatabaseService.open('close-test.db');
    await askForFile();
    let closed = false;
    const closing = db.close().then(() => {
      closed = true;
    });
    await settle();
    expect(closed).toBe(false);
    pending.shift()!();
    await closing;
  });
});
