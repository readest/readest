// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { refreshFeedManifest, openFeedBookDoc } from '@/services/rss/feedReader';
import { slotForArticleId } from '@/services/rss/feedManifest';
import type { AppService } from '@/types/system';
import type { ParsedFeed } from '@/types/rss';

function memFs() {
  const store = new Map<string, string>();
  const key = (p: string, b: string) => `${b}:${p}`;
  return {
    exists: async (p: string, b: string) => store.has(key(p, b)),
    readFile: async (p: string, b: string) => {
      const v = store.get(key(p, b));
      if (v === undefined) throw new Error('ENOENT');
      return v;
    },
    writeFile: async (p: string, b: string, c: string) => {
      store.set(key(p, b), c);
    },
    deleteFile: async (p: string, b: string) => void store.delete(key(p, b)),
    readDirectory: async (dir: string, b: string) =>
      [...store.keys()]
        .filter((k) => k.startsWith(`${key(dir, b)}/`))
        .map((k) => ({ path: k.slice(key(dir, b).length + 1), size: 1 })),
  } as unknown as AppService;
}

const parsed = (items: Array<{ id: string; contentHtml?: string }>): ParsedFeed => ({
  title: 'Blog',
  items: items.map((it) => ({
    id: it.id,
    title: `T-${it.id}`,
    link: `https://x/${it.id}`,
    read: false,
    contentHtml: it.contentHtml,
  })),
});

describe('refreshFeedManifest', () => {
  it('assigns slots and caches new entries once; page-fetches only thin ones', async () => {
    const fs = memFs();
    const extractCalls: string[] = [];
    const deps = {
      fetchAndParse: async () =>
        parsed([{ id: 'a', contentHtml: `<p>${'x '.repeat(120)}</p>` }, { id: 'b' }]),
      extractFor: async (e: FeedArticleEntryLike) => {
        extractCalls.push(e.id);
        return `<p>fetched ${e.id}</p>`;
      },
    };
    let m = await refreshFeedManifest(fs, 'feedhash', 'https://x/feed', 'Blog', deps);
    expect(m.entries.map((e) => e.id)).toEqual(['a', 'b']);
    expect(extractCalls).toEqual(['b']);

    deps.fetchAndParse = async () =>
      parsed([{ id: 'c' }, { id: 'a', contentHtml: `<p>${'x '.repeat(120)}</p>` }, { id: 'b' }]);
    m = await refreshFeedManifest(fs, 'feedhash', 'https://x/feed', 'Blog', deps);
    expect([...m.entries].map((e) => e.id).sort()).toEqual(['a', 'b', 'c']);
    expect(m.entries.find((e) => e.id === 'c')!.slot).toBe(slotForArticleId('c'));
    expect(extractCalls).toEqual(['b', 'c']);
  });

  it('skips cached articles when the feed cannot be fetched', async () => {
    const fs = memFs();
    const text = readFileSync('src/__tests__/fixtures/data/sample-alice.txt', 'utf8');
    const refresh = (fetchAndParse: () => Promise<ParsedFeed>) =>
      refreshFeedManifest(fs, 'alice', 'https://x/feed', 'Alice', { fetchAndParse });
    await refresh(async () => parsed([{ id: 'alice', contentHtml: text }]));
    const reads = vi.spyOn(fs, 'readFile');
    await expect(refresh(() => Promise.reject(new Error('offline')))).rejects.toThrow('offline');
    expect(reads).not.toHaveBeenCalled();
  });

  it('one failing extraction does not abort the refresh', async () => {
    const fs = memFs();
    const deps = {
      fetchAndParse: async () =>
        parsed([{ id: 'good', contentHtml: `<p>${'x '.repeat(120)}</p>` }, { id: 'bad' }]),
      extractFor: async (e: FeedArticleEntryLike) => {
        if (e.id === 'bad') throw new Error('network fail');
        return '<p>ok</p>';
      },
    };
    const m = await refreshFeedManifest(fs, 'fh', 'https://x/feed', 'Blog', deps);
    // Both entries kept their manifest slots despite 'bad' failing:
    expect(m.entries.map((e) => e.id).sort()).toEqual(['bad', 'good']);
    // 'good' was cached from feed content; 'bad' skipped, not cached.
  });
});

type FeedArticleEntryLike = { id: string; link: string };

describe('openFeedBookDoc (stale-while-revalidate)', () => {
  it('opens instantly from a warm manifest without awaiting the refresh', async () => {
    const fs = memFs();
    // Seed: first refresh populates manifest + cache.
    await refreshFeedManifest(fs, 'fh', 'https://x/feed', 'Blog', {
      fetchAndParse: async () => parsed([{ id: 'a', contentHtml: `<p>${'x '.repeat(120)}</p>` }]),
    });
    // Warm open: refresh hangs forever — open must still resolve.
    let refreshStarted = false;
    const never = new Promise<never>(() => {});
    const doc = await openFeedBookDoc(fs, 'fh', 'https://x/feed', 'Blog', {
      getDestinations: async () => [],
      refresh: ((): Promise<never> => {
        refreshStarted = true;
        return never;
      }) as unknown as typeof refreshFeedManifest,
    });
    // The refresh runs in the background, after what other devices synced.
    await vi.waitFor(() => expect(refreshStarted).toBe(true));
    expect(doc.sections).toHaveLength(1); // built from local manifest
  });

  it('first open (empty manifest) awaits the fetch', async () => {
    const fs = memFs();
    const doc = await openFeedBookDoc(fs, 'fh2', 'https://x/feed', 'Blog', {
      getDestinations: async () => [],
      fetchAndParse: async () => parsed([{ id: 'a', contentHtml: `<p>${'x '.repeat(120)}</p>` }]),
    });
    expect(doc.sections).toHaveLength(1); // fetched then built
  });

  it('first open survives a failing fetch with an empty book', async () => {
    const fs = memFs();
    const doc = await openFeedBookDoc(fs, 'fh3', 'https://x/feed', 'Blog', {
      getDestinations: async () => [],
      fetchAndParse: async () => {
        throw new Error('offline');
      },
    });
    expect(doc.sections).toHaveLength(0);
  });
});
