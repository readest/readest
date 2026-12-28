// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  growFeedBookDoc,
  lacksArticle,
  openFeedBookDoc,
  trackNewArticles,
  updatedFeedBookDoc,
  updateFeedAgain,
} from '@/services/rss/feedReader';
import { slotForArticleId } from '@/services/rss/feedManifest';
import { CFI, type BookDoc } from '@/libs/document';
import type { BookDataDestination } from '@/services/sync/bookData/types';
import type { AppService } from '@/types/system';
import type { ParsedFeed } from '@/types/rss';

const HASH = 'feedhash';
const URL = 'https://example.org/feed.xml';

const makeDevice = () => {
  const files = new Map<string, string>();
  const text = (body: string | ArrayBuffer) =>
    typeof body === 'string' ? body : new TextDecoder().decode(body);
  const appService = {
    exists: async (path: string) => files.has(path),
    readFile: async (path: string, _base: string, mode: string) => {
      const body = files.get(path);
      if (body === undefined) throw new Error('ENOENT');
      return mode === 'binary' ? new TextEncoder().encode(body).buffer : body;
    },
    writeFile: async (path: string, _base: string, body: string | ArrayBuffer) => {
      // Real file systems cap a name at 255 bytes.
      if (path.split('/').some((part) => part.length > 255)) throw new Error('ENAMETOOLONG');
      files.set(path, text(body));
    },
    deleteFile: async (path: string) => void files.delete(path),
    readDirectory: async (dir: string) =>
      [...files.keys()]
        .filter((path) => path.startsWith(`${dir}/`))
        .map((path) => ({ path: path.slice(dir.length + 1), size: 1 })),
  } as unknown as AppService;
  return { files, appService };
};

const makeCloud = () => {
  const files = new Map<string, ArrayBuffer>();
  const destination: BookDataDestination = {
    id: 'cloud',
    list: async () => new Set(files.keys()),
    read: async (_hash, _kind, name) => files.get(name) ?? null,
    write: async (_hash, _kind, name, body) => void files.set(name, body as ArrayBuffer),
  };
  return { files, destination };
};

type Post = { id: string; day?: number; text?: string; title?: string };
const post = (n: number): Post => ({ id: `post-${n}`, day: n });
const feedOf = (posts: Post[]): ParsedFeed => ({
  title: 'Weekly',
  items: posts.map(({ id, day, text, title }) => ({
    id,
    title: title ?? `T ${id}`,
    link: `https://example.org/${id}`,
    read: false,
    publishedAt: day ? new Date(Date.UTC(2026, 0, day)).toISOString() : undefined,
    contentHtml: `<p>${text ?? `body of ${id}`} ${'x '.repeat(120)}</p>`,
  })),
});

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => post(from + i));

const open = async (
  device: ReturnType<typeof makeDevice>,
  posts: Post[],
  destinations: BookDataDestination[],
  deps: Partial<Parameters<typeof openFeedBookDoc>[4]> = {},
) => {
  const doc = await openFeedBookDoc(device.appService, HASH, URL, 'Weekly', {
    fetchAndParse: async () => feedOf(posts),
    getDestinations: async () => destinations,
    ...deps,
  });
  return doc;
};
// The push runs behind the open.
const settle = async (cloud: ReturnType<typeof makeCloud>, count: number) => {
  await vi.waitFor(() => expect(cloud.files.size).toBe(count));
};
const idsOf = (doc: BookDoc) => doc.sections.map((s) => s.id);
const slotsOf = (posts: Post[]) => posts.map(({ id }) => String(slotForArticleId(id)));
const textOf = async (doc: BookDoc, id: string) => {
  const section = doc.sections.find((s) => s.id === String(slotForArticleId(id)))!;
  return (await section.createDocument()).body.textContent!;
};

describe('a feed on two devices', () => {
  it('holds the same articles on both after refreshing at different times', async () => {
    const cloud = makeCloud();
    const [a, b] = [makeDevice(), makeDevice()];
    // The feed has dropped 1-7 by the time B subscribes.
    await open(a, range(1, 10), [cloud.destination]);
    await settle(cloud, 1);
    const onB = await open(b, range(8, 14), [cloud.destination]);
    expect(idsOf(onB)).toEqual(slotsOf(range(1, 14)));
    expect(await textOf(onB, 'post-5')).toContain('body of post-5');
    await settle(cloud, 2);

    // A picks up B's on its next open.
    await open(a, range(12, 16), [cloud.destination]);
    await settle(cloud, 3);
    expect(idsOf(await open(a, range(12, 16), []))).toEqual(slotsOf(range(1, 16)));
  });

  it('shows one text for an article both captured before they synced', async () => {
    const cloud = makeCloud();
    const [a, b] = [makeDevice(), makeDevice()];
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(1000);
    await updatedFeedBookDoc(await open(a, [{ ...post(1), text: 'first version' }], []));
    now.mockReturnValue(2000);
    await updatedFeedBookDoc(await open(b, [{ ...post(1), text: 'edited version' }], []));
    now.mockRestore();

    // B syncs first, so A's earlier capture is the late one.
    await open(b, [post(1)], [cloud.destination]);
    await settle(cloud, 1);
    await open(a, [post(1)], [cloud.destination]);
    await settle(cloud, 2);
    await updatedFeedBookDoc(await open(b, [post(1)], [cloud.destination]));
    for (const device of [a, b]) {
      const doc = await open(device, [post(1)], []);
      expect(await textOf(doc, 'post-1')).toContain('first version');
      await updatedFeedBookDoc(doc);
    }
  });

  it('orders undated articles the same on both', async () => {
    const cloud = makeCloud();
    const [a, b] = [makeDevice(), makeDevice()];
    const undated = (...ids: string[]) => ids.map((id) => ({ id }));
    // Captured in the same millisecond, the two would sort by file name.
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(1000);
    await open(a, undated('m', 'c', 'x'), [cloud.destination]);
    await settle(cloud, 1);
    now.mockReturnValue(2000);
    const onB = await open(b, undated('n', 'x', 'c'), [cloud.destination]);
    now.mockRestore();
    expect(idsOf(onB)).toEqual(slotsOf(undated('m', 'c', 'x', 'n')));
  });

  it('syncs the articles an earlier version kept one file each', async () => {
    const cloud = makeCloud();
    const a = makeDevice();
    const slot = slotForArticleId('post-1');
    a.files.set(
      `${HASH}/feed-manifest.json`,
      JSON.stringify({
        feedUrl: URL,
        title: 'Weekly',
        entries: [{ id: 'post-1', slot, title: 'T', link: 'https://example.org/1', read: false }],
      }),
    );
    a.files.set(`${HASH}/articles/post-1.html`, '<p>kept text</p>');
    // Before the update, and on a device that is offline.
    expect(await textOf(await open(a, range(1, 1), [cloud.destination]), 'post-1')).toContain(
      'kept',
    );
    await settle(cloud, 1);
    expect(a.files.has(`${HASH}/articles/post-1.html`)).toBe(false);
    expect(new TextDecoder().decode([...cloud.files.values()][0]!)).toContain('kept text');
    expect(await textOf(await open(a, [], []), 'post-1')).toContain('kept text');
  });

  it('keeps an article whose id is too long for a file name', async () => {
    const a = makeDevice();
    const id = `https://news.example.org/${'a'.repeat(300)}`;
    const doc = await open(a, [{ id, text: 'long id' }], []);
    expect(await textOf(doc, id)).toContain('long id');
  });

  it('opens from the feed when the cloud does not answer', async () => {
    vi.useFakeTimers();
    try {
      const hung = { ...makeCloud().destination, list: () => new Promise<never>(() => {}) };
      const opening = open(makeDevice(), range(1, 2), [hung]);
      await vi.advanceTimersByTimeAsync(6000);
      expect(idsOf(await opening)).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  // Cut off halfway, it would be there for good: nothing fetches it again.
  it('writes a batch whole or not at all, its own and one from another device', async () => {
    const cloud = makeCloud();
    await open(makeDevice(), [post(1)], [cloud.destination]);
    await settle(cloud, 1);
    const device = makeDevice();
    const write = vi.spyOn(device.appService, 'writeFile');
    await open(device, [post(2)], [cloud.destination]);
    await settle(cloud, 2);
    const batches = write.mock.calls.filter(([path]) => /articles\/[0-9a-f]{32}\.json$/.test(path));
    expect(batches).toHaveLength(2);
    // Only text can be written that way.
    for (const batch of batches) {
      expect(batch).toEqual([expect.any(String), 'Books', expect.any(String), { atomic: true }]);
    }
  });

  it('a bad batch is left out', async () => {
    const cloud = makeCloud();
    const name = `${'0'.repeat(32)}.json`;
    cloud.files.set(
      name,
      new TextEncoder().encode('{"articles":[{"id":1}]}').buffer as ArrayBuffer,
    );
    const b = makeDevice();
    expect(idsOf(await open(b, range(1, 2), [cloud.destination]))).toEqual(slotsOf(range(1, 2)));
    expect(b.files.has(`${HASH}/articles/${name}`)).toBe(false);
  });
});

describe('an article that arrives while the book is open', () => {
  const placeOf = (doc: BookDoc, n: number) => doc.resolveCFI!(cfiOf(n))!.index;
  const cfiOf = (n: number) => CFI.fake.fromIndex(slotForArticleId(`post-${n}`));
  const deviceWith = async (posts: Post[]) => {
    const device = makeDevice();
    await updatedFeedBookDoc(await open(device, posts, []));
    return device;
  };

  it('goes in behind the others, from the feed and from another device', async () => {
    const cloud = makeCloud();
    await open(makeDevice(), range(1, 5), [cloud.destination]);
    await settle(cloud, 1);

    // The feed itself has moved on to 6 and no longer lists 4 and 5.
    const doc = await open(await deviceWith(range(1, 3)), [post(6)], [cloud.destination]);
    expect(idsOf(doc)).toEqual(slotsOf(range(1, 3)));
    expect(placeOf(doc, 5)).toBe(-1);

    expect(await growFeedBookDoc(doc, (await updatedFeedBookDoc(doc))!)).toBe(true);
    expect(idsOf(doc)).toEqual(slotsOf(range(1, 6)));
    expect(doc.toc).toHaveLength(6);
    expect(placeOf(doc, 5)).toBe(4);
    expect(placeOf(doc, 6)).toBe(5);
    expect(await updatedFeedBookDoc(doc)).toBeNull();
  });

  it('is not built again when the update brings nothing in', async () => {
    const doc = await open(await deviceWith(range(1, 3)), range(1, 3), []);
    expect(await updatedFeedBookDoc(doc)).toBeNull();
  });

  it('cannot go in behind the others when it belongs between them', async () => {
    const doc = await open(await deviceWith([post(1), post(3)]), range(1, 3), []);
    expect(await growFeedBookDoc(doc, (await updatedFeedBookDoc(doc))!)).toBe(false);
    expect(idsOf(doc)).toEqual(slotsOf([post(1), post(3)]));
  });

  it('is loaded again when only its text was missing', async () => {
    const thin = async () => ({
      ...feedOf([]),
      items: feedOf([post(1)]).items.map((item) => ({ ...item, contentHtml: undefined })),
    });
    const device = makeDevice();
    const offline = {
      fetchAndParse: thin,
      extractFor: async () => Promise.reject(new Error('offline')),
    };
    await updatedFeedBookDoc(await open(device, [], [], offline));
    const doc = await open(device, [post(1)], []);
    // Another device's place in it stays until it can be shown.
    expect(lacksArticle(doc, cfiOf(1))).toBe(true);
    const updated = (await updatedFeedBookDoc(doc))!;
    expect(await growFeedBookDoc(doc, updated)).toBe(false);
    expect(lacksArticle(updated, cfiOf(1))).toBe(false);
  });

  it.each([
    ['alone', 1],
    ['with a new one', 2],
  ])('is loaded again for an earlier text from another device, %s', async (_name, last) => {
    const cloud = makeCloud();
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(1000);
    await open(makeDevice(), [{ ...post(1), text: 'teh words' }], [cloud.destination]);
    await settle(cloud, 1);
    now.mockReturnValue(2000);
    const device = makeDevice();
    await updatedFeedBookDoc(await open(device, [{ ...post(1), text: 'the words' }], []));
    now.mockRestore();
    const doc = await open(device, range(1, last), [cloud.destination]);
    expect(await textOf(doc, 'post-1')).toContain('the words');
    // As long as the one it replaces.
    const updated = await updatedFeedBookDoc(doc);
    expect(updated).not.toBeNull();
    expect(await textOf(updated!, 'post-1')).toContain('teh words');
    expect(await growFeedBookDoc(doc, updated!)).toBe(false);
  });

  it('is loaded again when only its title was another one', async () => {
    const cloud = makeCloud();
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(1000);
    await open(makeDevice(), [{ ...post(1), title: 'Early' }], [cloud.destination]);
    await settle(cloud, 1);
    now.mockReturnValue(2000);
    const device = makeDevice();
    await updatedFeedBookDoc(await open(device, [{ ...post(1), title: 'Later' }], []));
    now.mockRestore();
    const doc = await open(device, [post(1)], [cloud.destination]);
    expect(doc.toc![0]!.label).toBe('Later');
    const updated = await updatedFeedBookDoc(doc);
    expect(updated?.toc?.[0]?.label).toBe('Early');
    expect(await growFeedBookDoc(doc, updated!)).toBe(false);
  });

  it('is loaded again when another device’s text replaces one an earlier version kept', async () => {
    const page = (text: string) => `<p>${text} ${'x '.repeat(120)}</p>`;
    const cloud = makeCloud();
    await open(makeDevice(), [{ ...post(1), text: 'new text' }], [cloud.destination]);
    await settle(cloud, 1);
    const device = makeDevice();
    const slot = slotForArticleId('post-1');
    const entry = { ...feedOf([post(1)]).items[0]!, slot, contentHtml: undefined };
    const manifest = { feedUrl: URL, title: 'Weekly', entries: [entry], lastFetchedAt: 1 };
    device.files.set(`${HASH}/feed-manifest.json`, JSON.stringify(manifest));
    const kept = `${HASH}/articles/post-1.html`;
    device.files.set(kept, page('old text'));
    // The update can move it as soon as the book has read it.
    const { readFile } = device.appService;
    device.appService.readFile = async (path, ...rest) => {
      const text = await readFile(path, ...rest);
      if (path === kept) device.files.delete(path);
      return text;
    };
    const doc = await open(device, [], [cloud.destination]);
    expect(await textOf(doc, 'post-1')).toContain('old text');
    expect(lacksArticle(doc, cfiOf(1))).toBe(false);
    const updated = await updatedFeedBookDoc(doc);
    expect(await textOf(updated!, 'post-1')).toContain('new text');
    expect(await growFeedBookDoc(doc, updated!)).toBe(false);
  });

  it('is fetched for a position another device read on to, once', async () => {
    const posts = range(1, 3);
    const doc = await open(await deviceWith(posts), posts, []);
    await updatedFeedBookDoc(doc);
    // It was updated just now: nobody has the article.
    expect(updateFeedAgain(doc)).toBe(false);

    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    try {
      posts.push(post(4));
      expect(lacksArticle(doc, cfiOf(4))).toBe(true);
      expect(updateFeedAgain(doc)).toBe(true);
      // Still running, it may bring the article yet.
      expect(updateFeedAgain(doc)).toBe(true);
      await growFeedBookDoc(doc, (await updatedFeedBookDoc(doc))!);
      expect(lacksArticle(doc, cfiOf(4))).toBe(false);
    } finally {
      now.mockRestore();
    }
  });

  it('holds up an open at a position in it', async () => {
    const cloud = makeCloud();
    await open(makeDevice(), range(1, 5), [cloud.destination]);
    await settle(cloud, 1);
    const device = await deviceWith(range(1, 3));
    const doc = await open(device, range(1, 3), [cloud.destination], { location: cfiOf(5) });
    expect(idsOf(doc)).toEqual(slotsOf(range(1, 5)));
  });

  it('holds up that open for the article, not for a silent feed', async () => {
    const cloud = makeCloud();
    const silent = {
      fetchAndParse: () => new Promise<never>(() => {}),
      getDestinations: async () => [cloud.destination],
      location: cfiOf(5),
    };
    const openIn = (hash: string, deps: Partial<Parameters<typeof openFeedBookDoc>[4]>) =>
      openFeedBookDoc(makeDevice().appService, hash, URL, 'Weekly', { ...silent, ...deps });
    await openIn('silent-2', { fetchAndParse: async () => feedOf(range(1, 5)) });
    await settle(cloud, 1);
    const isOpen = vi.fn();
    void openIn('silent-2', {}).then((doc) => isOpen(idsOf(doc)));
    await vi.waitFor(() => expect(isOpen).toHaveBeenCalledWith(slotsOf(range(1, 5))));
  });

  it('does not hold up that open once the feed brought the article', async () => {
    const device = await deviceWith(range(1, 3));
    vi.useFakeTimers();
    try {
      const silent = { ...makeCloud().destination, list: () => new Promise<never>(() => {}) };
      const isOpen = vi.fn();
      const opened = open(device, range(1, 5), [silent], { location: cfiOf(5) });
      void opened.then((doc) => isOpen(idsOf(doc)));
      await vi.advanceTimersByTimeAsync(6000);
      expect(isOpen).toHaveBeenCalledWith(slotsOf(range(1, 5)));
      // The update ends, so that it doesn't run into the next test.
      await vi.advanceTimersByTimeAsync(30_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('holds up that open for no longer than half a minute when the feed is silent', async () => {
    const device = await deviceWith(range(1, 3));
    vi.useFakeTimers();
    try {
      const silent = { fetchAndParse: () => new Promise<never>(() => {}), location: cfiOf(5) };
      const opened = openFeedBookDoc(device.appService, 'silent', URL, 'Weekly', {
        getDestinations: async () => [],
        ...silent,
      });
      const isOpen = vi.fn();
      void opened.then(isOpen);
      await vi.advanceTimersByTimeAsync(31_000);
      expect(isOpen).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('holds up that open for as long as the others take to get here', async () => {
    const cloud = makeCloud();
    await open(makeDevice(), range(1, 5), [cloud.destination]);
    await settle(cloud, 1);
    const device = await deviceWith(range(1, 3));
    vi.useFakeTimers();
    try {
      const list = () =>
        new Promise<Set<string>>((r) => setTimeout(() => r(new Set(cloud.files.keys())), 12_000));
      const slow = { ...cloud.destination, list };
      const opened = open(device, range(1, 3), [slow], { location: cfiOf(5) });
      await vi.advanceTimersByTimeAsync(12_000);
      expect(idsOf(await opened)).toEqual(slotsOf(range(1, 5)));
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['waits for those of another device when the feed is down', false, 12_000, range(1, 5)],
    ['opens with those of the feed without waiting for more', true, 5000, range(4, 6)],
  ])('is all a first open has: %s', async (_name, isUp, wait, posts) => {
    const cloud = makeCloud();
    await open(makeDevice(), range(1, 5), [cloud.destination]);
    await settle(cloud, 1);
    vi.useFakeTimers();
    try {
      const list = () =>
        new Promise<Set<string>>((r) => setTimeout(() => r(new Set(cloud.files.keys())), 12_000));
      const fetchAndParse = async () => {
        if (!isUp) throw new Error('down');
        return feedOf(range(4, 6));
      };
      const isOpen = vi.fn();
      const slow = { ...cloud.destination, list };
      const opened = open(makeDevice(), [], [slow], { fetchAndParse });
      void opened.then((doc) => isOpen(idsOf(doc)));
      await vi.advanceTimersByTimeAsync(wait);
      expect(isOpen).toHaveBeenCalledWith(slotsOf(posts));
      // The update ends, so that it doesn't run into the next test.
      await vi.advanceTimersByTimeAsync(30_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is in a book that is loaded again, without another update', async () => {
    const device = await deviceWith(range(1, 3));
    const fetchAndParse = vi.fn(async () => feedOf([]));
    const doc = await open(device, [], [], { reload: true, fetchAndParse });
    expect(idsOf(doc)).toEqual(slotsOf(range(1, 3)));
    expect(fetchAndParse).not.toHaveBeenCalled();
  });
});

describe('articles that came in after a feed was finished', () => {
  afterEach(() => void vi.restoreAllMocks());
  // Opens at `at`, and asks once the update is over.
  const openAt = async (at: number, ...args: Parameters<typeof open>) => {
    vi.spyOn(Date, 'now').mockReturnValue(at);
    const doc = await open(...args);
    const isNewSince = trackNewArticles(doc);
    await updatedFeedBookDoc(doc);
    return isNewSince;
  };

  it('are the ones captured since', async () => {
    const device = makeDevice();
    await openAt(1000, device, range(1, 3), []);
    expect(await (await openAt(3000, device, range(1, 3), []))(2000)).toBe(false);
    expect(await (await openAt(4000, device, range(1, 4), []))(2000)).toBe(true);
    // Finished again with that one, and also when the tag got here late.
    expect(await (await openAt(6000, device, range(1, 4), []))(5000)).toBe(false);
    expect(await (await openAt(6000, device, range(1, 4), []))(2000)).toBe(true);
  });

  it('are not the ones another device had when it finished', async () => {
    const cloud = makeCloud();
    const [a, b] = [makeDevice(), makeDevice()];
    await openAt(1000, b, range(1, 3), []);
    await openAt(2000, a, range(1, 5), [cloud.destination]);
    await settle(cloud, 1);
    const isNewSince = await openAt(4000, b, range(1, 5), [cloud.destination]);
    expect(await isNewSince(3000)).toBe(false);
    // Its old last page counted as the end here, just before they came in.
    expect(await isNewSince(4001)).toBe(true);
  });

  it('are not the ones an earlier version kept', async () => {
    const device = makeDevice();
    const entry = { id: 'post-1', slot: slotForArticleId('post-1'), title: 'T', link: '' };
    const manifest = { feedUrl: URL, title: 'Weekly', entries: [entry], lastFetchedAt: 3000 };
    device.files.set(`${HASH}/feed-manifest.json`, JSON.stringify(manifest));
    device.files.set(`${HASH}/articles/post-1.html`, '<p>kept text</p>');
    const files = new Map(device.files);
    expect(await (await openAt(4000, device, range(1, 1), []))(2000)).toBe(false);
    expect(await (await openAt(4000, { ...device, files }, range(1, 2), []))(2000)).toBe(true);
  });
});
