import { expect, test, vi } from 'vitest';
import { runBookIndex, stopBookIndexes } from '@/services/ai/bookIndexJobs';

test('purge aborts and drains both backends and rejects new indexing until cleanup ends', async () => {
  const writes: string[] = [];
  let finish!: () => void;
  const provider = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const run = (backend: string) =>
    runBookIndex('book', async (signal) => {
      await provider;
      signal.throwIfAborted();
      writes.push(backend);
    }).catch((error: Error) => error.name);
  const legacy = run('legacy');
  const reedy = run('reedy');
  await Promise.resolve();
  const cleanup = stopBookIndexes('book');
  const blocked = vi.fn();
  const newRun = runBookIndex('book', blocked).catch((error: Error) => error.name);
  finish();
  const resume = await cleanup;
  expect(await Promise.all([legacy, reedy, newRun])).toEqual([
    'AbortError',
    'AbortError',
    'AbortError',
  ]);
  expect(writes).toEqual([]);
  expect(blocked).not.toHaveBeenCalled();
  resume();
  await runBookIndex('book', async () => {
    writes.push('new');
  });
  expect(writes).toEqual(['new']);
});
