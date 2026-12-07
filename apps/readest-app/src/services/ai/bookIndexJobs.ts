type IndexBackend = 'legacy' | 'reedy';
type IndexJob = { backend: IndexBackend; controller: AbortController; done: Promise<unknown> };

const jobs = new Map<string, Set<IndexJob>>();
const purges = new Map<string, number>();

export const checkBookIndexAbort = (signal?: AbortSignal): void => {
  if (signal?.aborted) throw new DOMException('Book indexing was cancelled', 'AbortError');
};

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
