import { md5 } from 'js-md5';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';

/** A prepared section or stylesheet, as foliate's EPUB loader keeps it. */
export interface ResourceCacheEntry {
  type: string;
  mediaType: string;
  data: string;
  children: string[];
}

export interface ResourceCache {
  get(href: string): Promise<ResourceCacheEntry | null>;
  put(href: string, entry: ResourceCacheEntry): Promise<void>;
}

/**
 * Keeps an EPUB's prepared sections and stylesheets for its next open (foliate's
 * `Loader.resourceCache`). An entry is used only while `getInputs()`, everything the transforms
 * read, is what it was as the entry was prepared.
 */
export const createResourceCache = (
  appService: Pick<AppService, 'loadBookCache' | 'saveBookCache'>,
  book: Book,
  fileStamp: string,
  getInputs: () => unknown,
): ResourceCache => {
  const name = (href: string) => `res-${md5(href)}.json`;
  // compared whole: hashing it costs more than the comparison on a slow device
  const key = () => JSON.stringify(getInputs());
  // The inputs as each resource not kept yet began to be prepared. A change since then can have
  // come before or after its transforms read them, so what they made fits neither key.
  const started = new Map<string, string>();
  return {
    get: async (href) => {
      const kept = await appService.loadBookCache(book, name(href), fileStamp);
      const current = key();
      try {
        const parsed = JSON.parse(kept ?? 'null');
        if (parsed?.href === href && parsed.key === current) return parsed.entry;
      } catch {}
      if (!started.has(href)) started.set(href, current);
      return null;
    },
    put: async (href, entry) => {
      const current = key();
      const unchanged = started.get(href) === current;
      started.delete(href);
      if (!unchanged) return;
      await appService.saveBookCache(
        book,
        name(href),
        JSON.stringify({ href, key: current, entry }),
        fileStamp,
      );
    },
  };
};
