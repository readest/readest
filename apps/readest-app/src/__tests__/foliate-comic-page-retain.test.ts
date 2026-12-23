// @vitest-environment node
// readest#9236: a comic page's image outlives the last frame that showed it by
// a dozen pages, so a turn back doesn't read or download it again, and all of
// them go with the last frame of the book.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { makeComicBook } from 'foliate-js/comic-book.js';

type Page = { id: string; retain(): () => void; load(): Promise<string | null> };

let live: Set<string>;

beforeEach(() => {
  live = new Set();
  let made = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
    const url = `blob:${++made}`;
    live.add(url);
    return url;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => void live.delete(url));
});

afterEach(() => vi.restoreAllMocks());

const openComic = async (names: string[]) => {
  const loadBlob = vi.fn(async (_name: string) => new Blob(['x']));
  const book = await makeComicBook(
    {
      entries: names.map((filename) => ({ filename })),
      loadBlob,
      getSize: () => 1,
      getComment: async () => '',
    },
    new File([], 'test.cbz'),
  );
  return { book, pages: book.sections as Page[], loadBlob };
};

const names = Array.from({ length: 40 }, (_, i) => `${String(i).padStart(3, '0')}.jpg`);

const show = async (page: Page) => {
  const release = page.retain();
  return { url: (await page.load())!, release };
};

describe('comic page images', () => {
  it('keeps the last dozen pages left, for a turn back', async () => {
    const { pages, loadBlob } = await openComic(names);
    const shown = await show(pages[39]!);
    const urls: string[] = [];
    for (const page of pages.slice(0, 20)) {
      const { url, release } = await show(page);
      urls.push(url);
      release();
    }
    expect(urls.map((url) => live.has(url))).toEqual(urls.map((_, i) => i >= 8));
    expect(live.has(shown.url)).toBe(true);

    loadBlob.mockClear();
    expect((await show(pages[8]!)).url).toBe(urls[8]);
    expect(loadBlob).not.toHaveBeenCalled();
    await show(pages[7]!);
    expect(loadBlob).toHaveBeenCalledOnce();
  });

  it('lets go of every page once no frame shows the book', async () => {
    const { pages } = await openComic(names);
    const first = await show(pages[0]!);
    const second = await show(pages[1]!);
    first.release();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(live.has(first.url)).toBe(true);

    second.release();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(live.size).toBe(0);
  });

  it('keeps the image two pages of the same name share', async () => {
    const { pages } = await openComic(['001.jpg', '001.jpg', ...names.slice(2)]);
    const twin = await show(pages[0]!);
    const shown = await show(pages[1]!);
    twin.release();
    for (const page of pages.slice(2, 20)) (await show(page)).release();
    expect(live.has(shown.url)).toBe(true);
  });

  it('makes no image for a page that arrives after the book is closed', async () => {
    const { book, pages } = await openComic(names);
    const loading = show(pages[0]!);
    book.destroy();
    expect((await loading).url).toBeNull();
    expect(live.size).toBe(0);
  });
});
