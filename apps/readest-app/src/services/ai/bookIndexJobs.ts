type IndexJob = { controller: AbortController; done: Promise<unknown> };

const jobs = new Map<string, Set<IndexJob>>();
const purges = new Map<string, number>();

export async function runBookIndex<T>(
  bookHash: string,
  run: (signal: AbortSignal) => Promise<T>,
  callerSignal?: AbortSignal,
): Promise<T> {
  if (purges.has(bookHash)) throw new DOMException('Book is being purged', 'AbortError');
  const controller = new AbortController();
  const signal = callerSignal
    ? AbortSignal.any([callerSignal, controller.signal])
    : controller.signal;
  const active = jobs.get(bookHash) ?? new Set<IndexJob>();
  jobs.set(bookHash, active);
  const done = Promise.resolve().then(() => {
    signal.throwIfAborted();
    return run(signal);
  });
  const job = { controller, done };
  active.add(job);
  try {
    return await done;
  } finally {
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
