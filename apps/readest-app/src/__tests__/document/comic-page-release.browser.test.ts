import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BlobReader, BlobWriter, ZipWriter } from '@zip.js/zip.js';

import { makeComicBook } from 'foliate-js/comic-book.js';
import 'foliate-js/fixed-layout.js';
import { type BookDoc, DocumentLoader } from '@/libs/document';
import type { Renderer } from '@/types/view';
import { trackWidePages } from '@/utils/spread';
import { configureZip } from '@/utils/zip';

// readest#9236: each comic page read kept its image until the app closed. A
// page's image goes once no frame shows it and a dozen others were left since,
// and is read again when the page is opened again.

type FixedLayout = Renderer & {
  destroy(): void;
  goTo(target: { index: number }): Promise<void>;
  goToSpread(index: number, side: string, reason?: string): Promise<void>;
};

const PAGES = 40;
const KEPT = 12;
let live: Set<string>; // The object URLs of page images.
let read: number;
let most: number;
let renderers: FixedLayout[] = [];

beforeEach(() => {
  live = new Set();
  read = most = 0;
  const create = URL.createObjectURL.bind(URL);
  const revoke = URL.revokeObjectURL.bind(URL);
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    const url = create(blob);
    // An image read from the archive has no type; a page's HTML does.
    if (!(blob as Blob).type) {
      live.add(url);
      read++;
      most = Math.max(most, live.size);
    }
    return url;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => {
    live.delete(url);
    revoke(url);
  });
});

const close = (renderer: FixedLayout) => {
  renderer.destroy();
  renderer.remove();
  renderers = renderers.filter((r) => r !== renderer);
};

afterEach(() => {
  for (const renderer of [...renderers]) close(renderer);
  vi.restoreAllMocks();
});

const waitFor = async (condition: () => boolean, what: string, timeout = 5000) => {
  const start = performance.now();
  while (!condition()) {
    if (performance.now() - start > timeout) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
};

// Until the loads and preloads in flight have settled.
const settle = async () => {
  let last = -1;
  let since = performance.now();
  await waitFor(() => {
    if (live.size !== last) {
      last = live.size;
      since = performance.now();
    }
    return performance.now() - since > 200;
  }, 'page loads to settle');
};

const makeComic = async () => {
  // zip.js's own worker may never answer; the app doesn't use it either (#9321).
  await configureZip();
  const canvas = new OffscreenCanvas(60, 90);
  const context = canvas.getContext('2d')!;
  const writer = new ZipWriter(new BlobWriter());
  for (let i = 0; i < PAGES; i++) {
    context.fillStyle = `hsl(${i * 9} 80% 50%)`;
    context.fillRect(0, 0, 60, 90);
    const page = await canvas.convertToBlob({ type: 'image/png' });
    await writer.add(`${String(i).padStart(3, '0')}.png`, new BlobReader(page));
  }
  const { book } = await new DocumentLoader(new File([await writer.close()], 'comic.cbz')).open();
  book.rendition = { ...book.rendition, spread: 'none' };
  return book;
};

const open = async (book: BookDoc, { flow = 'paginated' } = {}) => {
  const renderer = document.createElement('foliate-fxl') as unknown as FixedLayout;
  renderer.style.cssText = 'display: block; width: 300px; height: 450px; overflow: auto';
  if (flow === 'scrolled') renderer.setAttribute('flow', 'scrolled');
  document.body.append(renderer as unknown as Node);
  renderers.push(renderer);
  await renderer.open(book);
  return renderer;
};

const imageOf = (renderer: FixedLayout, index: number) =>
  renderer.getContents().find((content) => content.index === index)?.doc?.images[0];

it('keeps only nearby pages through a long read in pages', async () => {
  const renderer = await open(await makeComic());
  for (let index = 0; index < PAGES; index++) {
    await renderer.goTo({ index });
    await waitFor(() => !!imageOf(renderer, index), `page ${index}`);
  }
  await settle();
  expect(read).toBeGreaterThanOrEqual(PAGES);
  // Three spreads stay ready, and the two beside a new one load before a trim.
  expect(most).toBeLessThanOrEqual(5 + KEPT);

  await renderer.goTo({ index: 0 });
  const image = imageOf(renderer, 0)!;
  await image.decode();
  expect(image.naturalWidth).toBe(60);

  close(renderer);
  await settle();
  expect(live.size).toBe(0);
});

it('keeps only nearby pages through a long read in scrolled mode', async () => {
  const renderer = await open(await makeComic(), { flow: 'scrolled' });
  for (let index = 0; index < PAGES; index += 2) {
    await renderer.goTo({ index });
    await waitFor(() => !!imageOf(renderer, index), `page ${index}`);
  }
  await settle();
  expect(read).toBeGreaterThanOrEqual(PAGES);
  expect(most).toBeLessThanOrEqual(2 * KEPT + 3);

  await renderer.goTo({ index: 0 });
  await waitFor(() => !!imageOf(renderer, 0), 'page 0 again');
  expect(imageOf(renderer, 0)!.naturalWidth).toBe(60);
  await settle();

  close(renderer);
  await settle();
  expect(live.size).toBe(0);
});

it('keeps a page another view of the book still shows', async () => {
  const book = await makeComic();
  const first = await open(book);
  const second = await open(book);
  await first.goTo({ index: 5 });
  await second.goTo({ index: 5 });
  await settle();
  const page = imageOf(second, 5)!.src;

  close(first);

  expect(live.has(page)).toBe(true);
  for (let index = 6; index < 25; index++) await second.goTo({ index });
  await settle();
  expect(live.has(page)).toBe(false);
});

it('releases the pages still loading when the book closes', async () => {
  for (const flow of ['paginated', 'scrolled']) {
    const renderer = await open(await makeComic(), { flow });
    void renderer.goTo({ index: 10 }).catch(() => {});
    // Its URL is made, and its frame hasn't loaded yet.
    await waitFor(() => live.size > 0, 'a page to start loading', 3000);
    close(renderer);
    await settle();
    expect(live.size, flow).toBe(0);
  }
});

it('releases the pages still loading when scrolled mode ends', async () => {
  const renderer = await open(await makeComic(), { flow: 'scrolled' });
  await renderer.goTo({ index: 20 });
  await settle();
  const before = new Set(live);
  await renderer.goTo({ index: 35 });
  await waitFor(() => [...live].some((url) => !before.has(url)), 'a page to start loading');
  renderer.setAttribute('flow', 'paginated');
  await settle();
  for (let index = 0; index < 25; index++) await renderer.goTo({ index });
  await settle();
  expect(live.size).toBeLessThanOrEqual(3 + KEPT);
  close(renderer);
  await settle();
  expect(live.size).toBe(0);
});

// A streamed comic finds a wide page as it loads, and regroups the spreads.
it('downloads a streamed page once when a wide page regroups the spreads', async () => {
  const draw = (width: number, height: number) => {
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext('2d')!.fillRect(0, 0, width, height);
    return canvas.convertToBlob({ type: 'image/png' });
  };
  const page = await draw(60, 90);
  const wide = await draw(120, 90);
  const downloads: string[] = [];
  const tracked = trackWidePages({
    entries: Array.from({ length: 14 }, (_, i) => ({
      filename: `${String(i).padStart(3, '0')}.png`,
    })),
    loadBlob: async (name: string) => {
      downloads.push(name);
      return ['000.png', '004.png', '009.png'].includes(name) ? wide : page;
    },
    getSize: () => 0,
    getComment: async () => null,
  });
  const comic = await makeComicBook(tracked.loader, { name: 'streamed' });
  const book = { ...comic, dir: 'ltr' } as BookDoc;
  tracked.attach(book.sections!, []);
  const renderer = await open(book);
  for (let index = 0; index < 14; index++) {
    await renderer.goTo({ index });
    await waitFor(() => !!imageOf(renderer, index), `page ${index}`);
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  expect([...downloads].sort()).toEqual([...new Set(downloads)].sort());
  expect(downloads.length).toBe(14);
});

it('keeps the page on screen when its draw ahead of the turn fails', async () => {
  let failDraw: (error: Error) => void = () => {};
  const draws = [0, 0, 0];
  const renderer = await open({
    dir: 'ltr',
    rendition: { viewport: { width: 60, height: 90 }, spread: 'none' },
    sections: draws.map((_, index) => ({
      linear: 'yes',
      load: async () => ({
        src: 'srcdoc',
        data: '<!doctype html><html><body>Page</body></html>',
        // The page ahead is still being drawn when the reader turns to it.
        onZoom: () =>
          index === 1 && draws[index]!++ === 0
            ? new Promise((_, reject) => {
                failDraw = reject;
              })
            : Promise.resolve(),
      }),
    })),
  } as unknown as BookDoc);
  await renderer.goTo({ index: 0 });
  await waitFor(() => draws[1] === 1, 'the page ahead to be drawn');
  await renderer.goTo({ index: 1 });
  expect(renderer.getContents().map(({ index }) => index)).toEqual([1]);

  failDraw(new Error('text layer'));
  await new Promise((resolve) => setTimeout(resolve, 50));

  expect(renderer.getContents().map(({ index }) => index)).toEqual([1]);
});
