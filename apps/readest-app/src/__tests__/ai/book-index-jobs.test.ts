import { expect, test, vi } from 'vitest';
import { checkBookIndexAbort, runBookIndex, stopBookIndexes } from '@/services/ai/bookIndexJobs';

test('purge aborts and drains both backends and rejects new indexing until cleanup ends', async () => {
  const writes: string[] = [];
  let finish!: () => void;
  const provider = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const run = (backend: 'legacy' | 'reedy') =>
    runBookIndex(
      'book',
      async (signal) => {
        await provider;
        checkBookIndexAbort(signal);
        writes.push(backend);
      },
      undefined,
      backend,
    ).catch((error: Error) => error.name);
  const legacy = run('legacy');
  const reedy = run('reedy');
  await Promise.resolve();
  const cleanup = stopBookIndexes('book');
  const blocked = vi.fn();
  const newRun = runBookIndex('book', blocked).catch((error: Error) => error.name);
  finish();
  await Promise.all([cleanup.legacy, cleanup.reedy]);
  expect(await Promise.all([legacy, reedy, newRun])).toEqual([
    'AbortError',
    'AbortError',
    'AbortError',
  ]);
  expect(writes).toEqual([]);
  expect(blocked).not.toHaveBeenCalled();
  cleanup.release();
  await runBookIndex('book', async () => {
    writes.push('new');
  });
  expect(writes).toEqual(['new']);
});

test('relays caller abort without requiring newer AbortSignal methods', async () => {
  const any = vi.spyOn(AbortSignal, 'any').mockImplementation(() => {
    throw new TypeError('unavailable');
  });
  const newer = vi.spyOn(AbortSignal.prototype, 'throwIfAborted').mockImplementation(() => {
    throw new TypeError('unavailable');
  });
  try {
    const caller = new AbortController();
    caller.abort();
    const run = vi.fn(async () => true);
    await expect(runBookIndex('book', run, caller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(run).not.toHaveBeenCalled();
  } finally {
    any.mockRestore();
    newer.mockRestore();
  }
});
