type IndexJob = { controller: AbortController; done: Promise<unknown> };

const jobs = new Map<string, Set<IndexJob>>();
const purges = new Map<string, number>();

export const checkBookIndexAbort = (signal?: AbortSignal): void => {
  if (signal?.aborted) throw new DOMException('Book indexing was cancelled', 'AbortError');
};

export async function runBookIndex<T>(
  bookHash: string,
  run: (signal: AbortSignal) => Promise<T>,
  callerSignal?: AbortSignal,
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
  const job = { controller, done };
  active.add(job);
  try {
    return await done;
  } finally {
    callerSignal?.removeEventListener('abort', relayAbort);
    active.delete(job);
    if (!active.size) jobs.delete(bookHash);
  }
}

export async function stopBookIndexes(bookHash: string): Promise<() => void> {
  purges.set(bookHash, (purges.get(bookHash) ?? 0) + 1);
  const pending = [...(jobs.get(bookHash) ?? [])];
  for (const job of pending) job.controller.abort();
  await Promise.allSettled(pending.map((job) => job.done));
  return () => {
    const count = purges.get(bookHash) ?? 0;
    if (count > 1) purges.set(bookHash, count - 1);
    else purges.delete(bookHash);
  };
}
