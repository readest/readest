import { emit, listen } from '@tauri-apps/api/event';
import environmentConfig, { isTauriAppPlatform } from '@/services/environment';
import type { AppService } from '@/types/system';
import { withTimeout } from './utils/retry';

type IndexBackend = 'legacy' | 'reedy';
type IndexJob = { backend: IndexBackend; controller: AbortController; done: Promise<unknown> };

const jobs = new Map<string, Set<IndexJob>>();
const purges = new Map<string, number>();
const BOOK_PURGED_EVENT = 'book-index-purged';

export const checkBookIndexAbort = (signal?: AbortSignal): void => {
  if (signal?.aborted) throw new DOMException('Book indexing was cancelled', 'AbortError');
};

/**
 * Runs one embedding request on a signal of its own, linked to the run's only
 * while the request is out. tauriFetch cancels from the signal's abort
 * listener and never removes it, so aborting the run's signal after a request
 * came back would raise "The resource id … is invalid" for each one.
 */
export async function withRequestSignal<T>(
  signal: AbortSignal | undefined,
  request: (signal: AbortSignal) => Promise<T>,
  timeoutMs?: number,
): Promise<T> {
  const controller = new AbortController();
  const relayAbort = () => controller.abort();
  if (signal?.aborted) relayAbort();
  else signal?.addEventListener('abort', relayAbort, { once: true });
  try {
    const pending = request(controller.signal);
    if (timeoutMs === undefined) return await pending;
    return await withTimeout(pending, timeoutMs, undefined, relayAbort);
  } finally {
    signal?.removeEventListener('abort', relayAbort);
  }
}

export async function runBookIndex<T>(
  bookHash: string,
  run: (signal: AbortSignal) => Promise<T>,
  callerSignal?: AbortSignal,
  backend: IndexBackend = 'legacy',
): Promise<T> {
  if (purges.has(bookHash)) throw new DOMException('Book is being purged', 'AbortError');
  const controller = new AbortController();
  const signal = controller.signal;
  const relayAbort = () => controller.abort();
  if (callerSignal?.aborted) relayAbort();
  else callerSignal?.addEventListener('abort', relayAbort, { once: true });
  const active = jobs.get(bookHash) ?? new Set<IndexJob>();
  jobs.set(bookHash, active);
  const done = Promise.resolve().then(() => {
    checkBookIndexAbort(signal);
    return run(signal);
  });
  const job = { backend, controller, done };
  active.add(job);
  try {
    return await done;
  } finally {
    callerSignal?.removeEventListener('abort', relayAbort);
    active.delete(job);
    if (!active.size) jobs.delete(bookHash);
  }
}

export function stopBookIndexes(bookHash: string) {
  purges.set(bookHash, (purges.get(bookHash) ?? 0) + 1);
  const pending = [...(jobs.get(bookHash) ?? [])];
  for (const job of pending) job.controller.abort();
  const settle = (backend: IndexBackend) =>
    Promise.allSettled(pending.filter((job) => job.backend === backend).map((job) => job.done));
  return {
    legacy: settle('legacy'),
    reedy: settle('reedy'),
    release: () => {
      const count = purges.get(bookHash) ?? 0;
      if (count > 1) purges.set(bookHash, count - 1);
      else purges.delete(bookHash);
    },
  };
}

/**
 * Stops the book's runs in this window and drops what they wrote: the legacy
 * store once its runs have stopped, Reedy in the background, as its runs can
 * wait behind another book's queued write. New runs stay refused until both
 * are clear.
 */
async function clearBookIndexes(appService: AppService, bookHash: string): Promise<void> {
  const stopped = stopBookIndexes(bookHash);
  const reedyCleanup = stopped.reedy
    .then(() => import('@/services/reedy/db/ReedyDb'))
    .then(({ deleteReedyBookData }) => deleteReedyBookData(appService, bookHash))
    .catch((err) => console.warn('Failed to delete Reedy AI data for a purged book', err));
  try {
    await stopped.legacy;
    const { aiStore } = await import('@/services/ai/storage/aiStore');
    await aiStore.clearBook(bookHash);
  } finally {
    void reedyCleanup.finally(stopped.release);
  }
}

/**
 * Purges the book's indexes. On desktop the book may be indexing in its own
 * reader window, which has its own copy of this module, so every other window
 * is told to stop and clear its runs too.
 */
export async function purgeBookIndexes(appService: AppService, bookHash: string): Promise<void> {
  const cleared = clearBookIndexes(appService, bookHash);
  if (appService.hasWindow) {
    void emit(BOOK_PURGED_EVENT, bookHash).catch((err) =>
      console.warn('Failed to send a book purge to other windows', err),
    );
  }
  await cleared;
}

// The window that sent the purge is already clearing the book. The Tauri
// static export also loads this module in Node, where there is no window.
if (isTauriAppPlatform() && typeof window !== 'undefined') {
  void listen<string>(BOOK_PURGED_EVENT, ({ payload: bookHash }) => {
    if (!jobs.has(bookHash) || purges.has(bookHash)) return;
    void environmentConfig
      .getAppService()
      .then((appService) => clearBookIndexes(appService, bookHash))
      .catch((err) => console.warn('Failed to clear a book purged in another window', err));
  });
}
