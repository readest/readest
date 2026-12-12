import { LOCAL_BOOKS_SUBDIR } from './constants';

const prefix = 'readest-cover:';
interface CoverEntry {
  url?: string;
  request: Promise<string | null>;
}

const covers = new Map<string, CoverEntry>();
const changes = new EventTarget();

export const webBookCoverSource = (hash: string) => prefix + hash;

// Covers asked for together, such as those of a shelf just shown, are read in
// one transaction and arrive together, so the shelf redraws once.
let queued: { hash: string; resolve: (url: string) => void; reject: (error: unknown) => void }[] =
  [];

const readQueued = async () => {
  const batch = queued;
  queued = [];
  try {
    const { readWebBookCovers } = await import('./webAppService');
    const urls = await readWebBookCovers(batch.map(({ hash }) => hash));
    batch.forEach(({ resolve }, index) => resolve(urls[index]!));
  } catch (error) {
    for (const { reject } of batch) reject(error);
  }
};

const readCover = (hash: string) =>
  new Promise<string>((resolve, reject) => {
    if (queued.push({ hash, resolve, reject }) === 1) queueMicrotask(readQueued);
  });
const coverHash = (source?: string | null) =>
  source?.startsWith(prefix) ? source.slice(prefix.length) : undefined;

export function getBookCoverUrl(source?: string | null): string | null {
  const hash = coverHash(source);
  return (hash ? covers.get(hash)?.url : source) || null;
}

export async function resolveBookCoverUrl(source?: string | null): Promise<string | null> {
  const hash = coverHash(source);
  if (!hash) return source || null;

  const cached = covers.get(hash);
  if (cached) return cached.request;

  const request = readCover(hash)
    .then((url) => {
      if (covers.get(hash) !== entry) {
        if (url.startsWith('blob:')) URL.revokeObjectURL(url);
        return null;
      }
      // A storage miss returns the file path. A later mount can retry the read.
      if (!url.startsWith('blob:')) {
        covers.delete(hash);
        return null;
      }
      entry.url = url;
      return url;
    })
    .catch(() => {
      // Forget a failed read, so the next request for this cover tries again.
      if (covers.get(hash) === entry) covers.delete(hash);
      return null;
    });
  const entry: CoverEntry = { request };
  covers.set(hash, entry);
  return request;
}

export function subscribeBookCover(source: string | null | undefined, notify: () => void) {
  const hash = coverHash(source);
  if (!hash) return () => {};
  const reload = () => {
    notify();
    void resolveBookCoverUrl(source).then(notify);
  };
  changes.addEventListener(hash, reload);
  void resolveBookCoverUrl(source).then(notify);
  return () => changes.removeEventListener(hash, reload);
}

export function evictWebBookCover(hash: string): boolean {
  const entry = covers.get(hash);
  if (!entry) return false;
  covers.delete(hash);
  if (entry.url?.startsWith('blob:')) URL.revokeObjectURL(entry.url);
  return true;
}

function invalidateCover(hash: string) {
  // A mounted card may still be waiting for a cover that failed to load.
  evictWebBookCover(hash);
  changes.dispatchEvent(new Event(hash));
}

export function invalidateWebBookCoverPath(path: string, recursive = false) {
  const booksPath = `${LOCAL_BOOKS_SUBDIR}/`;
  if (recursive) {
    if (!path.startsWith(booksPath) && !booksPath.startsWith(path)) return;
    for (const hash of [...covers.keys()]) {
      if (`${booksPath}${hash}/cover.png`.startsWith(path)) invalidateCover(hash);
    }
  } else if (path.startsWith(booksPath)) {
    const match = /^([^/]+)\/cover\.png$/.exec(path.slice(booksPath.length));
    if (match?.[1]) invalidateCover(match[1]);
  }
}
