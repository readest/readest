import { createSerialRunner } from '@/utils/concurrency';
import { openOPDSArchive } from './archivePreview';

export type OPDSArchiveThumbnailLoader = (
  url: string,
  version?: string,
) => { result: Promise<Blob | null>; release: () => void };

export const createOPDSArchiveThumbnailLoader = (
  load: (url: string, signal: AbortSignal) => Promise<Blob | null>,
): OPDSArchiveThumbnailLoader => {
  const enqueue = createSerialRunner();
  const jobs = new Map<
    string,
    { controller: AbortController; result: Promise<Blob | null>; consumers: number }
  >();

  return (url, version) => {
    const key = JSON.stringify([url, version]);
    let job = jobs.get(key);
    if (!job) {
      const controller = new AbortController();
      const result = enqueue(() => {
        controller.signal.throwIfAborted();
        return load(url, controller.signal);
      }).catch(() => null);
      job = { controller, result, consumers: 0 };
      jobs.set(key, job);
    }
    const current = job;
    current.consumers++;
    let released = false;
    return {
      result: current.result,
      release: () => {
        if (released) return;
        released = true;
        if (--current.consumers === 0) {
          jobs.delete(key);
          current.controller.abort();
        }
      },
    };
  };
};

export const readOPDSArchiveThumbnail = async (
  url: string,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<Blob | null> => {
  const { doc, file } = await openOPDSArchive(url, fetcher, signal);
  try {
    return await doc.getCover();
  } finally {
    await file.close();
    await doc.destroy?.();
  }
};
