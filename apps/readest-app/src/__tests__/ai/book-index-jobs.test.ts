// @vitest-environment happy-dom
import { expect, test, vi } from 'vitest';
import { checkBookIndexAbort, runBookIndex, stopBookIndexes } from '@/services/ai/bookIndexJobs';
import type { AppService } from '@/types/system';

// Tauri's window events as one in-process bus, and the stores a purge clears.
const { bus, cleared } = vi.hoisted(() => ({
  bus: [] as ((event: { payload: string }) => void)[],
  cleared: [] as string[],
}));
vi.mock('@tauri-apps/api/event', () => ({
  emit: async (_event: string, payload: string) => bus.forEach((handler) => handler({ payload })),
  listen: async (_event: string, handler: (event: { payload: string }) => void) => {
    bus.push(handler);
    return () => {};
  },
}));
vi.mock('@/services/environment', () => ({
  default: { getAppService: async () => ({ hasWindow: true }) },
  isTauriAppPlatform: () => true,
}));
vi.mock('@/services/reedy/db/ReedyDb', () => ({
  deleteReedyBookData: async (_appService: unknown, bookHash: string) => {
    cleared.push(`reedy ${bookHash}`);
  },
}));
vi.mock('@/services/ai/storage/aiStore', () => ({
  aiStore: {
    clearBook: async (bookHash: string) => {
      cleared.push(`legacy ${bookHash}`);
    },
  },
}));

// On desktop a book opens in a reader window of its own, which has its own
// copy of this module, so a purge from the library has to reach its run.
test("a purge in one window stops the book's run in another, then clears it", async () => {
  vi.resetModules();
  const library = await import('@/services/ai/bookIndexJobs');
  vi.resetModules();
  const reader = await import('@/services/ai/bookIndexJobs');
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  let runSignal!: AbortSignal;
  const writes: string[] = [];
  const run = reader
    .runBookIndex(
      'windowed-book',
      async (signal) => {
        runSignal = signal;
        await answered;
        reader.checkBookIndexAbort(signal);
        writes.push('vectors');
      },
      undefined,
      'reedy',
    )
    .catch((error: Error) => error.name);
  await Promise.resolve();
  const reedyClears = () => cleared.filter((c) => c === 'reedy windowed-book').length;

  await library.purgeBookIndexes({ hasWindow: true } as unknown as AppService, 'windowed-book');
  await vi.waitFor(() => expect(runSignal.aborted).toBe(true));
  // The library window cleared what it could see; the reader's run is still out.
  await vi.waitFor(() => expect(reedyClears()).toBe(1));
  answer();
  expect(await run).toBe('AbortError');
  expect(writes).toEqual([]);
  await vi.waitFor(() => expect(reedyClears()).toBe(2));
});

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
