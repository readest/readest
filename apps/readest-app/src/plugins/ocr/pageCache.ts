import type { OcrPage } from '@/services/plugins/ocr';
import { isOcrCanvas } from './canvas';

// A new name when a model or the way a page is read changes, so that no page
// keeps the text an older version read. The pages of the old name are deleted.
const CACHE = 'readest-ocr-pages-1';
const CACHE_PREFIX = 'readest-ocr-pages-';
/** Pages kept, about 5 KB each; the oldest go first. */
const LIMIT = 2000;

let stored = 0;
let cleared: Promise<void> | undefined;

const openCache = () => {
  cleared ??= caches
    .keys()
    .then((names) =>
      Promise.all(
        names
          .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE)
          .map((name) => caches.delete(name)),
      ),
    )
    .then(() => undefined);
  return cleared.then(() => caches.open(CACHE));
};

const readBytes = async (image: unknown): Promise<BufferSource | null> => {
  if (typeof image === 'string') return (await fetch(image)).arrayBuffer();
  if (image instanceof Blob) return image.arrayBuffer();
  if (!isOcrCanvas(image)) return null;
  const context = image.getContext('2d', { willReadFrequently: true });
  return context?.getImageData(0, 0, image.width, image.height).data ?? null;
};

/** Where the text of a page is kept: what the page shows, read with `options`. */
export const pageCacheKey = async (
  image: unknown,
  { width, height }: { width: number; height: number },
  options: string,
): Promise<string | null> => {
  if (!globalThis.caches || !globalThis.crypto?.subtle) return null;
  try {
    const bytes = await readBytes(image);
    if (!bytes) return null;
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const hash = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
    const query = new URLSearchParams({ width: String(width), height: String(height), options });
    return `https://ocr.readest.invalid/${hash}?${query}`;
  } catch {
    return null;
  }
};

export const readCachedPage = async (key: string): Promise<OcrPage | null> => {
  try {
    const response = await (await openCache()).match(key);
    return response ? ((await response.json()) as OcrPage) : null;
  } catch {
    return null;
  }
};

export const storePage = async (key: string, page: OcrPage): Promise<void> => {
  try {
    const cache = await openCache();
    await cache.put(key, new Response(JSON.stringify(page)));
    if (stored++ % 100 > 0) return;
    const keys = await cache.keys();
    await Promise.all(
      keys.slice(0, Math.max(0, keys.length - LIMIT)).map((request) => cache.delete(request)),
    );
  } catch {
    // A full or missing store leaves the page to be read again.
  }
};
