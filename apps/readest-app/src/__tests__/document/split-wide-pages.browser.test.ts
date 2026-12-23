import { unzipSync, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { bindComicPan } from '@/app/reader/utils/comicFit';
import type { Book } from '@/types/book';
import { originalPageRect } from '@/app/reader/utils/pageMargins';
import { bindSplitPages, splitWidePage } from '@/app/reader/utils/splitWidePages';
import { DocumentLoader } from '@/libs/document';
import type { FoliateView } from '@/types/view';

const HASH = 'spread';
let view: FoliateView | null = null;

afterEach(() => {
  view?.close();
  view?.remove();
  view = null;
  localStorage.clear();
});

const makeComic = async () => {
  const url = new URL('../fixtures/data/sample-metadata.cbz', import.meta.url);
  const pages = unzipSync(new Uint8Array(await (await fetch(url)).arrayBuffer()));
  // Join two facing pages of the sample comic as a single scan.
  const spread = new OffscreenCanvas(1168, 754);
  for (const i of [0, 1]) {
    const page = await createImageBitmap(new Blob([new Uint8Array(pages[`${i}_0.png`]!)]));
    spread.getContext('2d')!.drawImage(page, 584 * i, 0);
    page.close();
  }
  const wide = new Uint8Array(await (await spread.convertToBlob()).arrayBuffer());
  const tall = pages['2_0.png']!;
  const files = { '01.png': tall, '02.png': wide, '03.png': tall, '04.png': wide };
  return new File([new Uint8Array(zipSync(files))], 'spread.cbz');
};

const openComic = async (dir: string) => {
  await import('foliate-js/view.js');
  const { book } = await new DocumentLoader(await makeComic()).open();
  book.dir = dir;
  const v = document.createElement('foliate-view') as FoliateView;
  view = v;
  v.style.cssText = 'display:block;width:390px;height:720px';
  document.body.append(v);
  await v.open(book);
  v.renderer.setAttribute('spread', 'none');
  v.addEventListener('load', (event) => {
    const { doc, index } = (event as CustomEvent).detail;
    splitWidePage(doc, book, v.renderer, index);
  });
  bindSplitPages(v, HASH);
  return v.renderer;
};

const shownPage = (r: FoliateView['renderer']) =>
  r.getContents().find(({ index }) => index === r.primaryIndex)!.doc;

/** The page on screen and the part of its image shown, as in "2 left". */
const shown = (r: FoliateView['renderer']) => {
  const image = shownPage(r).images[0]!.getBoundingClientRect();
  const width = shownPage(r).defaultView!.innerWidth;
  const page = r.primaryIndex + 1;
  if (width === image.width) return `${page}`;
  expect(width).toBe(image.width / 2);
  return `${page} ${image.left === 0 ? 'left' : image.right === width ? 'right' : image.left}`;
};

it('keeps a manual pan when returning to a centered comic page', async () => {
  const r = await openComic('ltr');
  const unbind = bindComicPan(r, { format: 'CBZ', hash: HASH } as Book);
  try {
    await r.goTo({ index: 0 });
    r.setAttribute('zoom', 'fit-height');
    const moved = new Promise<void>((resolve) =>
      r.addEventListener('scroll', () => resolve(), { once: true }),
    );
    r.panX = 0.8;
    await moved;
    expect(r.panX).toBeCloseTo(0.8, 1);
    await r.goTo({ index: 2 });
    await r.goTo({ index: 0 });
    expect(r.panX).toBeCloseTo(0.8, 1);
  } finally {
    unbind();
  }
});

describe('Split Wide Pages (#9233)', () => {
  it.each([
    ['ltr', 'left', 'right'],
    ['rtl', 'right', 'left'],
  ])('turns through both halves in reading order and back (%s)', async (dir, first, second) => {
    const r = await openComic(dir);
    await r.goTo({ index: 0 });
    const read = [shown(r)];
    while (!r.atEnd) {
      await r.next();
      read.push(shown(r));
    }
    const pages = ['1', `2 ${first}`, `2 ${second}`, '3', `4 ${first}`, `4 ${second}`];
    expect(read).toEqual(pages);
    const back = [shown(r)];
    while (!r.atStart) {
      await r.prev();
      back.push(shown(r));
    }
    expect(back).toEqual(pages.toReversed());
  });

  it('reopens on the half it was left on', async () => {
    let r = await openComic('ltr');
    await r.goTo({ index: 1 });
    await r.next();
    expect(shown(r)).toBe('2 right');
    view!.close();
    view!.remove();
    // As the app does: bound before the saved page has loaded.
    r = await openComic('ltr');
    await r.goTo({ index: 1 });
    expect(shown(r)).toBe('2 right');
  });

  it('starts at the first half after a jump back', async () => {
    const r = await openComic('ltr');
    await r.goTo({ index: 3 });
    await r.goTo({ index: 1 });
    expect(shown(r)).toBe('2 left');
  });

  it('zooms the half and keeps handwriting on the whole page', async () => {
    const r = await openComic('ltr');
    await r.goTo({ index: 1 });
    const frame = shownPage(r).defaultView!.frameElement!;
    const fit = frame.getBoundingClientRect();
    expect(fit.width).toBeCloseTo(390);
    expect(originalPageRect(frame).width).toBeCloseTo(fit.width * 2);
    expect(originalPageRect(frame).left).toBeCloseTo(fit.left);
    await r.next();
    expect(originalPageRect(frame).left).toBeCloseTo(fit.left - fit.width);
    r.setAttribute('scale-factor', 200);
    expect(frame.getBoundingClientRect().width).toBeCloseTo(fit.width * 2);
    expect(r.scrollWidth).toBe(780);
  });

  it('shows whole pages in scrolled mode and the same half after it', async () => {
    const r = await openComic('ltr');
    await r.goTo({ index: 1 });
    await r.next();
    r.setAttribute('flow', 'scrolled');
    await expect.poll(() => r.getContents().some(({ index }) => index === 1)).toBe(true);
    expect(shown(r)).toBe('2');
    r.setAttribute('flow', 'paginated');
    await expect.poll(() => shown(r)).toBe('2 right');
  });

  // The native page curl keeps pages by this key, and a retained turn moves a whole page.
  it('names each half and turns it without a retained page turn', async () => {
    const r = await openComic('ltr');
    await r.goTo({ index: 0 });
    expect(r.beginPageTurn).toBeDefined();
    await r.next();
    expect(r.beginPageTurn).toBeUndefined();
    const first = r.getPageTurnKey!();
    const second = r.getPageTurnKey!(1);
    expect(second).not.toBe(first);
    await r.next();
    expect(r.getPageTurnKey!()).toBe(second);
    expect(r.getPageTurnKey!(-1)).toBe(first);
    await r.next();
    expect(shown(r)).toBe('3');
    expect(r.beginPageTurn).toBeDefined();
  });
});
