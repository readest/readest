import { afterEach, describe, expect, it, vi } from 'vitest';

import 'foliate-js/fixed-layout.js';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';

// Sheet music: a song on pages 3-4 is split by a view that pairs 2-3 and 4-5.
// Turning one page moves the page on the far side to the near side.

type FixedLayout = Renderer & { destroy(): void; turnOnePage(forward: boolean): Promise<void> };

let renderer: FixedLayout | null = null;

afterEach(() => {
  renderer?.destroy();
  renderer?.remove();
  renderer = null;
});

const PAGE = { src: 'srcdoc', data: '<!doctype html><html><body></body></html>' };

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Options {
  dir?: string;
  spread?: string;
  width?: number;
  marks?: Record<number, string>;
  delay?: number;
  /** How long a page takes to draw once it has loaded, as a PDF page does. */
  drawing?: number;
  /** Pages that turn out to be wide as they load. */
  wide?: number[];
}

const mount = async (count: number, page: number, options: Options = {}) => {
  const { dir = 'ltr', spread = 'auto', width = 900, marks = {}, delay = 0 } = options;
  const { drawing = 0, wide = [] } = options;
  const r = document.createElement('foliate-fxl') as unknown as FixedLayout;
  renderer = r;
  r.style.cssText = `width: ${width}px; height: 500px`;
  document.body.append(r);
  const onZoom = async ({ doc }: { doc: Document }) => {
    if (doc.body.dataset['drawn']) return;
    await wait(drawing);
    doc.body.dataset['drawn'] = 'true';
  };
  const sections = Array.from({ length: count }, (_, i) => {
    const section = {
      load: async () => {
        if (delay) await wait(delay);
        if (wide.includes(i + 1)) section.pageSpread = 'center';
        return drawing ? { ...PAGE, onZoom } : PAGE;
      },
      linear: 'yes',
      pageSpread: marks[i + 1],
    };
    return section;
  });
  const rendition = { viewport: { width: 600, height: 1000 }, spread };
  await r.open({ dir, rendition, sections } as unknown as BookDoc);
  await r.goTo({ index: page - 1 });
  return r;
};

/** The pages on screen, from left to right, by number. */
const shown = (r: FixedLayout) =>
  r
    .getContents()
    .filter(({ index }) => index != null)
    .map(({ index, doc }) => ({
      page: index! + 1,
      left: doc.defaultView!.frameElement!.getBoundingClientRect().left,
    }))
    .sort((a, b) => a.left - b.left)
    .map(({ page }) => page);

/** The documents of the pages the reader can see, whatever the renderer says is shown. */
const visibleDocs = (r: FixedLayout) =>
  [...r.shadowRoot!.querySelectorAll('iframe')]
    .filter(
      (frame) =>
        frame.dataset['sectionIndex'] && frame.checkVisibility({ visibilityProperty: true }),
    )
    .map((frame) => frame.contentDocument!);

const addOverlayers = (r: FixedLayout) =>
  r.addEventListener('create-overlayer', (e) => {
    const element = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    (e as CustomEvent).detail.attach({ element, redraw: () => {} });
  });

describe('fixed-layout turnOnePage', () => {
  it('moves the right page to the left, one page at a time', async () => {
    const r = await mount(8, 2);
    expect(shown(r)).toEqual([2, 3]);
    await r.turnOnePage(true);
    expect(shown(r)).toEqual([3, 4]);
    expect(r.primaryIndex).toBe(2);
    await r.turnOnePage(true);
    expect(shown(r)).toEqual([4, 5]);
    await r.turnOnePage(false);
    expect(shown(r)).toEqual([3, 4]);
    await r.turnOnePage(false);
    await r.turnOnePage(false);
    expect(shown(r)).toEqual([1, 2]);
    await r.turnOnePage(false);
    expect(shown(r)).toEqual([1, 2]);
  });

  it('keeps the new pairs for ordinary turns and jumps', async () => {
    const r = await mount(9, 4);
    await r.turnOnePage(true);
    expect(shown(r)).toEqual([5, 6]);
    await r.next();
    expect(shown(r)).toEqual([7, 8]);
    await r.prev();
    await r.prev();
    expect(shown(r)).toEqual([3, 4]);
    await r.goTo({ index: 7 });
    expect(shown(r)).toEqual([7, 8]);
  });

  it('follows each of several quick presses, made while pages load', async () => {
    const r = await mount(12, 2, { delay: 40 });
    const turns: Promise<void>[] = [];
    for (let press = 0; press < 6; press++) {
      turns.push(r.turnOnePage(true));
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    await Promise.all(turns);
    await vi.waitFor(() => expect(shown(r)).toEqual([8, 9]));
  });

  it('stops at the end with both pages on screen', async () => {
    const r = await mount(5, 2);
    await r.turnOnePage(true);
    await r.turnOnePage(true);
    expect(shown(r)).toEqual([4, 5]);
    await r.turnOnePage(true);
    expect(shown(r)).toEqual([4, 5]);
  });

  it('puts the page on the right first in a right-to-left book', async () => {
    const r = await mount(8, 2, { dir: 'rtl' });
    expect(shown(r)).toEqual([3, 2]);
    await r.turnOnePage(true);
    expect(shown(r)).toEqual([4, 3]);
    await r.turnOnePage(false);
    expect(shown(r)).toEqual([3, 2]);
  });

  it('overrides the sides the book gives its pages', async () => {
    const marks = { 2: 'left', 3: 'right', 4: 'left', 5: 'right', 6: 'left', 7: 'right' };
    const r = await mount(7, 2, { marks });
    await r.turnOnePage(true);
    expect(shown(r)).toEqual([3, 4]);
    await r.next();
    expect(shown(r)).toEqual([5, 6]);
  });

  it('leaves a wide page on its own', async () => {
    const r = await mount(9, 2, { marks: { 5: 'center' } });
    await r.turnOnePage(true);
    expect(shown(r)).toEqual([3, 4]);
    await r.turnOnePage(true);
    expect(shown(r)).toEqual([5]);
    await r.turnOnePage(true);
    expect(shown(r)).toEqual([6, 7]);
    await r.turnOnePage(true);
    expect(shown(r)).toEqual([7, 8]);
    await r.turnOnePage(false);
    await r.turnOnePage(false);
    expect(shown(r)).toEqual([5]);
  });

  it('turns as usual when one page is shown at a time', async () => {
    const r = await mount(6, 2, { spread: 'none' });
    await r.turnOnePage(true);
    expect(shown(r)).toEqual([3]);
    renderer!.destroy();
    renderer!.remove();
    const portrait = await mount(6, 2, { width: 300 });
    await portrait.turnOnePage(true);
    expect(portrait.primaryIndex).toBe(2);
    await portrait.turnOnePage(true);
    expect(portrait.primaryIndex).toBe(3);
  });

  it('goes back to the default pairs when the spread is set', async () => {
    const r = await mount(8, 2);
    await r.turnOnePage(true);
    r.setAttribute('spread', 'auto');
    await vi.waitFor(() => expect(shown(r)).toEqual([2, 3]));
  });

  it('gives the shifted pairs turn keys of their own', async () => {
    const r = await mount(8, 4);
    const keys = [r.getPageTurnKey!(1)];
    await r.turnOnePage(true);
    keys.push(r.getPageTurnKey!(), r.getPageTurnKey!(1));
    expect(new Set(keys).size).toBe(3);
    const next = r.getPageTurnKey!(1);
    expect(await r.beginPageTurn!(true)).toBe(true);
    await r.endPageTurn!(true, 0);
    expect(shown(r)).toEqual([7, 8]);
    expect(r.getPageTurnKey!()).toBe(next);
  });

  it('keeps an overlayer on every page it shows', async () => {
    const r = await mount(12, 2);
    addOverlayers(r);
    for (let turn = 0; turn < 8; turn++) {
      await r.turnOnePage(true);
      // Let the preloads trim the spreads left behind.
      await new Promise((resolve) => setTimeout(resolve, 60));
      for (const { doc, overlayer } of r.getContents().filter(({ index }) => index != null)) {
        const element = (overlayer as unknown as { element: Element } | undefined)?.element;
        expect(element?.parentElement).toBe(doc.defaultView!.frameElement!.parentElement);
      }
    }
  });

  it('starts from a cover on its own by bringing the next page in beside it', async () => {
    const r = await mount(8, 1);
    expect(shown(r)).toEqual([1]);
    await r.turnOnePage(true);
    expect(shown(r)).toEqual([1, 2]);
    await r.turnOnePage(true);
    expect(shown(r)).toEqual([2, 3]);
  });

  it('keeps the pages on screen until the new ones are drawn', async () => {
    const r = await mount(12, 4, { drawing: 60 });
    await wait(200);
    for (const forward of [true, true, false]) {
      let done = false;
      const turn = r.turnOnePage(forward).then(() => {
        done = true;
      });
      while (!done) {
        const docs = visibleDocs(r);
        expect(docs).toHaveLength(2);
        expect(docs.map((doc) => doc.body.dataset['drawn'])).toEqual(['true', 'true']);
        await new Promise(requestAnimationFrame);
      }
      await turn;
    }
    expect(shown(r)).toEqual([5, 6]);
  });

  it('keeps the pages on screen when a preload ends while the new ones are drawn', async () => {
    const r = await mount(20, 6, { drawing: 150 });
    // Both neighbours are cached, and the second one is still being drawn.
    await vi.waitFor(() => expect(r.shadowRoot!.querySelectorAll('iframe')).toHaveLength(6), {
      interval: 5,
    });
    await wait(40);
    let done = false;
    const turn = r.turnOnePage(true).then(() => {
      done = true;
    });
    while (!done) {
      expect(visibleDocs(r)).toHaveLength(2);
      await new Promise(requestAnimationFrame);
    }
    await turn;
    expect(shown(r)).toEqual([7, 8]);
  });

  it('keeps the highlights of the pages on screen while the new ones load', async () => {
    const r = await mount(12, 2, { delay: 60 });
    addOverlayers(r);
    await r.goTo({ index: 5 });
    const before = visibleDocs(r);
    const turn = r.turnOnePage(true);
    await wait(20);
    expect(visibleDocs(r)).toEqual(before);
    for (const doc of before)
      expect(doc.defaultView!.frameElement!.parentElement!.querySelector('svg')).toBeTruthy();
    await turn;
    expect(shown(r)).toEqual([7, 8]);
  });

  it('follows quick presses made while pages are drawn, and a page turn after them', async () => {
    const r = await mount(16, 2, { drawing: 40 });
    const turns: Promise<void>[] = [];
    for (let press = 0; press < 5; press++) {
      turns.push(r.turnOnePage(true));
      await wait(15);
    }
    turns.push(r.next());
    await Promise.all(turns);
    await wait(150);
    expect(shown(r)).toEqual([9, 10]);
    expect(visibleDocs(r)).toHaveLength(2);
  });

  it('gets to a page asked for twice while it loads and regroups the pages', async () => {
    const r = await mount(9, 2, { delay: 60, wide: [5] });
    const first = r.goTo({ index: 3 });
    await wait(20);
    await r.goTo({ index: 3 });
    await first;
    await vi.waitFor(() => expect(shown(r)).toEqual([4]));
  });
});
