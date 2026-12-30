import { unzipSync, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { cdp } from 'vitest/browser';
import { bindComicPanels, closePanel, openPanel } from '@/app/reader/utils/comicPanels';
import { isRendered } from '@/app/reader/utils/followRange';
import { type Crop, originalPageRect, originalPageRects } from '@/app/reader/utils/pageMargins';
import {
  bindSplitPages,
  splitWidePage,
  withWidePagesAlone,
} from '@/app/reader/utils/splitWidePages';
import { cropPDFPage, getPDFPage, withTrimmedPDFMargins } from '@/app/reader/utils/trimPDFMargins';
import { DocumentLoader } from '@/libs/document';
import type { FoliateView } from '@/types/view';
import { delayStops } from './delay-stops';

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

/** Pages 200 or 400 wide. A wide one is a scan of two in blue and red, with a line and a link on each. */
const makePDF = (widths = [200, 400, 200]) => {
  const half = (x: number, color: string, side: string) =>
    `${color} rg ${x} 0 200 300 re f 0 g BT /F1 12 Tf ${x + 20} 200 Td (Text ${side}) Tj ET`;
  const spread = `${half(0, '0 0 1', 'left')} ${half(200, '1 0 0', 'right')}`;
  const page = (width: number, rest: string) =>
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} 300] /Resources << /Font << /F1 3 0 R >> >> ${rest} >>`;
  const link = (x: number) =>
    `<< /Type /Annot /Subtype /Link /Rect [${x} 100 ${x + 60} 120] /Border [0 0 0] /Dest [${4 + widths.length} 0 R /Fit] >>`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${widths.map((_, i) => `${5 + i} 0 R`).join(' ')}] /Count ${widths.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${spread.length} >>\nstream\n${spread}\nendstream`,
    ...widths.map((width) =>
      page(width, width > 300 ? `/Contents 4 0 R /Annots [${link(20)} ${link(220)}]` : ''),
    ),
  ];
  let pdf = '%PDF-1.7\n';
  const offsets = objects.map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new File([pdf], 'spread.pdf', { type: 'application/pdf' });
};

const openBook = async (
  file: File,
  dir: string,
  flow = 'paginated',
  crop?: Crop | 'auto',
  spread = 'none',
) => {
  await import('foliate-js/view.js');
  const { book } = await new DocumentLoader(file).open();
  book.dir = dir;
  const v = document.createElement('foliate-view') as FoliateView;
  view = v;
  v.style.cssText = 'display:block;width:390px;height:720px';
  document.body.append(v);
  if (spread !== 'none') Object.assign(v.style, { width: '1280px', height: '800px' });
  const shownBook = crop === 'auto' ? withTrimmedPDFMargins(book, v) : book;
  await v.open(file.type === 'application/pdf' ? withWidePagesAlone(shownBook) : shownBook);
  v.renderer.setAttribute('spread', spread);
  v.renderer.setAttribute('flow', flow);
  v.addEventListener('load', (event) => {
    const { doc, index } = (event as CustomEvent).detail;
    const area = crop === 'auto' ? getPDFPage(doc)?.crop : index === 1 ? crop : undefined;
    if (area && crop !== 'auto') cropPDFPage(doc, area);
    splitWidePage(doc, book, v.renderer, index, area);
  });
  bindSplitPages(v, HASH);
  return v.renderer;
};
const openComic = async (dir: string, flow?: string) => openBook(await makeComic(), dir, flow);
const openPDF = (dir: string, flow?: string) => openBook(makePDF(), dir, flow);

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

/** The part of a stacked page at the top of the view. */
const atTop = (r: FoliateView['renderer']) => {
  const doc = r.getContents().find(({ index }) => index === r.primaryIndex)?.doc;
  if (doc?.images.length !== 2) return '';
  const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
  const y = r.getBoundingClientRect().top + 1 - frame.top;
  return `${r.primaryIndex + 1} ${y < frame.height / 2 - 1 ? 'left' : 'right'}`;
};

describe('Panel View', () => {
  it.each([
    'rtl',
    'ltr',
  ])('turns within one page and reopens at the same panel (%s)', async (dir) => {
    // The first two panels share a bottom edge but start at different heights.
    const sample = unzipSync(new Uint8Array(await (await makeComic()).arrayBuffer()));
    const sheet = new OffscreenCanvas(1184, 1524);
    const ctx = sheet.getContext('2d')!;
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, sheet.width, sheet.height);
    for (let i = 0; i < 4; i++) {
      const x = (i % 2) * 600;
      const inset = i === 0 ? 120 : 0;
      const y = Math.floor(i / 2) * 770 + inset;
      const image = await createImageBitmap(new Blob([new Uint8Array(sample['01.png']!)]));
      ctx.save();
      // The lower frames share a diagonal gutter. Their rectangles overlap.
      if (i >= 2) ctx.transform(0.965, 0, -0.05, 1, 76.5, 0);
      ctx.drawImage(image, x, y, 584, 754 - inset);
      image.close();
      ctx.lineWidth = 4;
      ctx.strokeRect(x + 2, y + 2, 580, 750 - inset);
      ctx.restore();
    }
    const first = new Uint8Array(await (await sheet.convertToBlob()).arrayBuffer());
    const file = new File(
      [new Uint8Array(zipSync({ '01.png': first, '02.png': sample['02.png']! }))],
      'panels.cbz',
    );
    const r = await openBook(file, dir);
    const start = () => bindComicPanels(view!, HASH, (key) => key, true);
    let stop = start();
    try {
      await r.goTo({ index: 0 });
      const panel = () => {
        const frame = shownPage(r).defaultView!.frameElement!.getBoundingClientRect();
        const area = r.getBoundingClientRect();
        const x = area.left + area.width / 2 - (frame.left + frame.width / 2);
        const y = area.top + area.height / 2 - (frame.top + frame.height / 2);
        if (Math.abs(x) < 5 && Math.abs(y) < 5) return 'whole';
        return `${y < 0 ? 'top' : 'bottom'} ${x < 0 ? 'left' : 'right'}`;
      };
      const firstSide = dir === 'rtl' ? 'right' : 'left';
      const secondSide = dir === 'rtl' ? 'left' : 'right';
      await expect.poll(panel).toBe(`top ${firstSide}`);
      await r.next();
      expect(panel()).toBe(`top ${secondSide}`);
      await r.next();
      expect(panel()).toBe(`bottom ${firstSide}`);
      stop();
      stop = start();
      await expect.poll(panel).toBe(`bottom ${firstSide}`);
      await r.prev();
      expect(panel()).toBe(`top ${secondSide}`);
      await r.next();
      expect(panel()).toBe(`bottom ${firstSide}`);
      await r.next();
      expect(r.primaryIndex).toBe(0);
      expect(panel()).toBe(`bottom ${secondSide}`);
      await r.next();
      expect(shown(r)).toBe('2 ' + firstSide);
      await r.prev();
      await expect.poll(panel).toBe(`bottom ${secondSide}`);
      // The same x coordinate is on opposite sides of the slanted gutter.
      const doc = shownPage(r);
      closePanel(doc);
      expect(panel()).toBe('whole');
      const image = doc.images[0]!;
      const rect = image.getBoundingClientRect();
      image.addEventListener('click', openPanel, { once: true });
      image.dispatchEvent(
        new MouseEvent('click', {
          clientX: rect.left + rect.width * 0.5,
          clientY: rect.top + rect.height * (dir === 'rtl' ? 0.54 : 0.96),
        }),
      );
      expect(panel()).toBe(`bottom ${secondSide}`);
      closePanel(doc);
      expect(panel()).toBe('whole');
      await r.next();
      expect(shown(r)).toBe('2 ' + firstSide);
    } finally {
      stop();
    }
  });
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

  it('stacks the halves in scrolled mode and stays on the half it was on', async () => {
    const r = await openComic('ltr');
    await r.goTo({ index: 1 });
    await r.next();
    r.setAttribute('flow', 'scrolled');
    await expect.poll(() => atTop(r)).toBe('2 right');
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

const frameRect = (r: FoliateView['renderer']) =>
  shownPage(r).defaultView!.frameElement!.getBoundingClientRect();

const loaded = async (r: FoliateView['renderer'], index: number) => {
  await expect
    .poll(() => r.getContents().find((page) => page.index === index)?.doc.readyState)
    .toBe('complete');
};

/** The color of the page canvas at a point of the page document, as "r,g,b". */
const colorAt = (doc: Document, x: number, y: number) => {
  const canvas = doc.querySelector<HTMLCanvasElement>('#canvas canvas')!;
  const box = canvas.getBoundingClientRect();
  const at = [(x - box.left) / box.width, (y - box.top) / box.height];
  if (at.some((n) => n < 0 || n >= 1)) return 'none';
  const pixel = canvas
    .getContext('2d')!
    .getImageData(at[0]! * canvas.width, at[1]! * canvas.height, 1, 1).data;
  return pixel.slice(0, 3).join();
};
const BLUE = '0,0,255';
const RED = '255,0,0';

const spanOf = (doc: Document, side: string) =>
  [...doc.querySelectorAll('.textLayer span')].find((s) => s.textContent === `Text ${side}`)!;
const linkOf = (doc: Document, i: number) =>
  doc.querySelectorAll('.annotationLayer .linkAnnotation')[i]!;

const pdfPage = async (r: FoliateView['renderer']) => {
  await expect.poll(() => spanOf(shownPage(r), 'right')).toBeTruthy();
  await expect.poll(() => linkOf(shownPage(r), 1)).toBeTruthy();
  await expect.poll(() => colorAt(shownPage(r), 5, 5)).not.toBe('none');
  return shownPage(r);
};

describe('Split Wide Pages in vertical scrolling (#2611)', () => {
  it.each([
    ['ltr', 0, -584],
    ['rtl', -584, 0],
  ])('stacks the halves of a comic page in reading order (%s)', async (dir, first, second) => {
    const r = await openComic(dir, 'scrolled');
    await r.goTo({ index: 1 });
    await loaded(r, 1);
    const doc = shownPage(r);
    const images = [...doc.images].map((image) => image.getBoundingClientRect());
    expect(images.map(({ left }) => left)).toEqual([first, second]);
    // As wide as the view, with the space between two pages between them.
    const { width, height } = frameRect(r);
    expect(width).toBe(390);
    const scale = 390 / 584;
    expect(height).toBeCloseTo(2 * 754 * scale + 8, 0);
    expect((images[1]!.top - images[0]!.bottom) * scale).toBeCloseTo(8, 0);
    expect(r.getContents().filter(({ index }) => index === 1)).toHaveLength(1);
  });

  describe('with Fit Page', () => {
    // On a narrow view the halves fill the width, on a wide one the height.
    const cases = [
      ['comic', 390],
      ['comic', 700],
      ['pdf', 390],
      ['pdf', 700],
    ] as const;

    const openAt = async (kind: string, width: number, index: number) => {
      const r = await (kind === 'pdf' ? openPDF : openComic)('ltr', 'scrolled');
      r.setAttribute('scroll-zoom', 'fit-page');
      view!.style.width = `${width}px`;
      await r.goTo({ index });
      await settle(r);
      return r;
    };
    /** Waits until the strip stands still, and for a page that has yet to load. */
    const settle = async (r: FoliateView['renderer']) => {
      // A swipe is over once the browser no longer stops it at the pages.
      const rest = () => (r.style.scrollSnapType ? NaN : r.scrollTop);
      let last = -1;
      for (let tries = 0; tries < 15 && (last !== rest() || !whole(r)); tries++) {
        last = rest();
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    };
    /** The pages and halves shown whole, and as large as they fit. */
    const whole = (r: FoliateView['renderer']) => {
      const view = r.getBoundingClientRect();
      return r
        .getContents()
        .flatMap(({ doc, index }) => {
          const frame = doc.defaultView!.frameElement!;
          const { width } = frame.getBoundingClientRect();
          return originalPageRects(frame).map(({ top, height }, i, { length }) => {
            const isWhole = top > view.top - 1 && top + height < view.bottom + 1;
            const fits = Math.abs(width - view.width) < 1 || Math.abs(height - view.height) < 1;
            return isWhole && fits ? `${index! + 1}${length > 1 ? 'ab'[i] : ''}` : '';
          });
        })
        .join('');
    };

    it.each(cases)('fits and stops at one half at a time (%s, %i px wide)', async (kind, width) => {
      const r = await openAt(kind, width, 0);
      const read = [whole(r)];
      for (const turn of ['next', 'next', 'next', 'prev', 'prev'] as const) {
        await r[turn]();
        await settle(r);
        read.push(whole(r));
      }
      expect(read).toEqual(['1', '2a', '2b', '3', '2b', '2a']);

      r.dispatchEvent(new WheelEvent('wheel', { deltaY: 80, bubbles: true, cancelable: true }));
      await settle(r);
      expect(whole(r)).toBe('2b');
      r.scrollTop -= 20;
      await settle(r);
      expect(whole(r)).toBe('2b');
    });

    it.each([
      ...cases.map(([kind, width]) => [kind, width, 'an idle'] as const),
      ['pdf', 700, 'a busy'] as const,
    ])(
      'swipes to the next half, near or far (%s, %i px wide) on %s machine',
      async (kind, width, machine) => {
        const r = await openAt(kind, width, 1);
        if (machine === 'a busy') delayStops(r);
        const swipe = async (from: number, to: number) => {
          let [x, y] = [width / 2, 0];
          for (let w: Window = window; w !== w.parent; w = w.parent) {
            const rect = w.frameElement!.getBoundingClientRect();
            const scale = rect.width / (w.frameElement as HTMLElement).offsetWidth || 1;
            [x, y] = [rect.left + x * scale, rect.top + y * scale];
          }
          // Timed, so that a flick is one on a busy machine too.
          let timestamp = Date.now() / 1000;
          const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: number) =>
            cdp().send('Input.dispatchTouchEvent', {
              type,
              touchPoints: at === undefined ? [] : [{ x, y: y + at }],
              timestamp: (timestamp += 0.012),
            });
          await touch('touchStart', from);
          for (let i = 1; i <= 8; i++) await touch('touchMove', from + ((to - from) * i) / 8);
          await touch('touchEnd');
          await settle(r);
          return whole(r);
        };
        const read = [];
        for (const [bottom, top] of [
          [600, 100],
          [450, 250],
        ] as const) {
          read.push(await swipe(bottom, top), await swipe(bottom, top));
          read.push(await swipe(top, bottom), await swipe(top, bottom));
        }
        expect(read).toEqual(['2b', '3', '2b', '2a', '2b', '3', '2b', '2a']);
      },
      30000,
    );
  });

  it('leaves tall pages and horizontal scrolling alone', async () => {
    const r = await openComic('ltr', 'scrolled');
    await r.goTo({ index: 2 });
    await loaded(r, 2);
    expect(shownPage(r).images).toHaveLength(1);
    expect(frameRect(r).height).toBeCloseTo((754 * 390) / 584, 0);
    view!.close();
    view!.remove();
    const across = await openComic('ltr');
    across.setAttribute('scroll-direction', 'horizontal');
    across.setAttribute('flow', 'scrolled');
    await across.goTo({ index: 1 });
    await loaded(across, 1);
    expect(shownPage(across).images).toHaveLength(1);
    expect(shownPage(across).defaultView!.innerWidth).toBe(1168);
  });

  it('reopens on the half it was left on', async () => {
    let r = await openComic('ltr', 'scrolled');
    await r.goTo({ index: 1 });
    await loaded(r, 1);
    r.scrollTop += frameRect(r).height / 2 + 10;
    await expect.poll(() => localStorage.getItem(`comic-half:${HASH}`)).toBe('1');
    view!.close();
    view!.remove();
    r = await openComic('ltr', 'scrolled');
    await r.goTo({ index: 1 });
    await expect.poll(() => atTop(r)).toBe('2 right');
  });

  it('keeps handwriting of each half on that half', async () => {
    const r = await openComic('ltr', 'scrolled');
    await r.goTo({ index: 1 });
    await loaded(r, 1);
    const frame = shownPage(r).defaultView!.frameElement!;
    const { left, top, width, height } = frame.getBoundingClientRect();
    const [first, second] = originalPageRects(frame);
    expect(first!.left).toBeCloseTo(left);
    expect(first!.top).toBeCloseTo(top);
    expect(first!.width).toBeCloseTo(width * 2);
    expect(second!.left).toBeCloseTo(left - width);
    expect(second!.bottom).toBeCloseTo(top + height);
    expect(originalPageRect(frame, undefined, top + 10).left).toBeCloseTo(first!.left);
    expect(originalPageRect(frame, undefined, top + height - 10).left).toBeCloseTo(second!.left);
  });

  it.each([
    ['ltr', 'left', BLUE, RED],
    ['rtl', 'right', RED, BLUE],
  ])('stacks the halves of a PDF page with their text and links (%s)', async (dir, first, a, b) => {
    const r = await openPDF(dir, 'scrolled');
    await r.goTo({ index: 1 });
    await loaded(r, 1);
    const doc = await pdfPage(r);
    const { innerWidth: w, innerHeight: h } = doc.defaultView!;
    expect(h / w).toBeGreaterThan(3);
    expect([colorAt(doc, w / 2, h * 0.1), colorAt(doc, w / 2, h * 0.9)]).toEqual([a, b]);
    // Nothing is drawn on the space between them.
    expect(getComputedStyle(doc.body).clipPath).toContain('polygon');

    const other = first === 'left' ? 'right' : 'left';
    const place = (el: Element) => {
      const { left, top, height } = el.getBoundingClientRect();
      return { x: left / w, half: top + height / 2 < h / 2 ? 'top' : 'bottom' };
    };
    for (const [side, half] of [
      [first, 'top'],
      [other, 'bottom'],
    ] as const) {
      expect(place(spanOf(doc, side))).toEqual({ x: expect.closeTo(0.1, 1), half });
      expect(place(linkOf(doc, side === 'left' ? 0 : 1))).toEqual({
        x: expect.closeTo(0.1, 1),
        half,
      });
    }
    // The text keeps its order, so highlights made on the whole page stay on their words.
    expect(doc.querySelector('.textLayer')!.textContent).toMatch(/Text left\s*Text right/);
  });

  // Text left is 20 pt from the left and its line 100 pt from the top, Text right 20 pt
  // from the middle: with the margins off, each is as far from the edge of its half.
  it('places the halves of a page with its margins trimmed', async () => {
    const crop = { left: 10, top: 40, width: 380, height: 240 };
    const r = await openBook(makePDF(), 'ltr', 'scrolled', crop);
    await r.goTo({ index: 1 });
    await loaded(r, 1);
    const doc = await pdfPage(r);
    const { innerWidth, innerHeight } = doc.defaultView!;
    const canvas = doc.querySelector('canvas')!.getBoundingClientRect();
    expect([canvas.left, canvas.top]).toEqual([0, 0]);
    // The bitmap has whole device pixels.
    expect(Math.abs(canvas.width - innerWidth)).toBeLessThan(1);
    expect(Math.abs(canvas.height - innerHeight)).toBeLessThan(1);
    const scale = innerWidth / 190;
    const [left, right] = ['left', 'right'].map((side) =>
      spanOf(doc, side)!.getBoundingClientRect(),
    );
    expect(left!.left / scale).toBeCloseTo(10, 0);
    expect(right!.left / scale).toBeCloseTo(20, 0);
    expect(left!.bottom / scale).toBeGreaterThan(55);
    expect(left!.bottom / scale).toBeLessThan(70);
    const second = innerHeight / scale - 240;
    expect(right!.bottom / scale - second).toBeCloseTo(left!.bottom / scale, 0);
  });

  it('draws a split PDF page with no more pixels than the whole page at that size', async () => {
    const r = await openPDF('ltr', 'scrolled');
    await r.goTo({ index: 1 });
    await loaded(r, 1);
    const { width, height } = (await pdfPage(r)).querySelector('canvas')!;
    // Twice as wide as a half, and 3:4.
    const page = 2 * frameRect(r).width * devicePixelRatio;
    expect((width * height) / (page * page * 0.75)).toBeLessThan(1.05);
    expect(shownPage(r).querySelectorAll('canvas')).toHaveLength(1);
  });
});

describe('Split Wide Pages of a PDF in paged reading (#2611)', () => {
  it('keeps a tall page whole when trimming leaves a wide strip of text', async () => {
    const url = new URL('../fixtures/data/sample-alice.pdf', import.meta.url);
    const file = new File([await (await fetch(url)).blob()], 'alice.pdf');
    const r = await openBook(file, 'ltr', 'paginated', 'auto');
    await r.goTo({ index: view!.book.sections.length - 1 });
    const crop = getPDFPage(shownPage(r))!.crop!;
    expect(crop.width).toBeGreaterThan(crop.height);
    expect(r.atEnd).toBe(true);
  });

  it.each([
    ['ltr', 'left', 'right', BLUE, RED],
    ['rtl', 'right', 'left', RED, BLUE],
  ])('turns through both halves with their text and links (%s)', async (dir, first, second, a, b) => {
    const r = await openPDF(dir);
    await r.goTo({ index: 0 });
    await r.next();
    expect(r.primaryIndex).toBe(1);
    const doc = await pdfPage(r);
    const { innerWidth: w, innerHeight: h } = doc.defaultView!;
    expect(w / h).toBeCloseTo(200 / 300);
    const isShown = (el: Element) => {
      const { left, right } = el.getBoundingClientRect();
      return left >= 0 && right <= w;
    };
    const check = (side: string, other: string, color: string) => {
      expect(colorAt(doc, w / 2, h / 2)).toBe(color);
      expect([isShown(spanOf(doc, side)), isShown(spanOf(doc, other))]).toEqual([true, false]);
      expect(isShown(linkOf(doc, side === 'left' ? 0 : 1))).toBe(true);
    };
    check(first, second, a);
    await r.next();
    expect(r.primaryIndex).toBe(1);
    check(second, first, b);
    await r.next();
    expect(r.primaryIndex).toBe(2);
    await r.prev();
    expect(r.primaryIndex).toBe(1);
    check(second, first, b);
  });

  // Two of these pages fit side by side in this window.
  describe('with two pages in view', () => {
    /** The pages in view and the half shown of a wide one, as in "2 left" or "4|5". */
    const inView = (r: FoliateView['renderer']) =>
      r
        .getContents()
        .map(({ doc, index }) => ({ frame: doc.defaultView!.frameElement!, page: index! + 1 }))
        .filter(({ frame }) => frame.checkVisibility({ visibilityProperty: true }))
        .map(({ frame, page }) => {
          const { left, width } = frame.getBoundingClientRect();
          const whole = originalPageRect(frame);
          if (whole.width < width * 1.5) return { left, name: `${page}` };
          return { left, name: `${page} ${whole.left > left - width / 2 ? 'left' : 'right'}` };
        })
        .sort((a, b) => a.left - b.left)
        .map(({ name }) => name)
        .join('|');
    const readThrough = async (r: FoliateView['renderer']) => {
      const pages = [inView(r)];
      while (!r.atEnd && pages.length < 20) {
        await r.next();
        pages.push(inView(r));
      }
      const back = [inView(r)];
      while (!r.atStart && back.length < 20) {
        await r.prev();
        back.push(inView(r));
      }
      return { pages, back: back.toReversed() };
    };

    it.each([
      ['ltr', 'left', 'right', '4|5'],
      ['rtl', 'right', 'left', '5|4'],
    ])('shows a wide page alone and turns through its halves (%s)', async (dir, a, b, tall) => {
      const file = makePDF([200, 400, 400, 200, 200, 400]);
      const r = await openBook(file, dir, 'paginated', undefined, 'auto');
      await r.goTo({ index: 0 });
      const { pages, back } = await readThrough(r);
      const wide = (page: number) => [`${page} ${a}`, `${page} ${b}`];
      expect(pages).toEqual(['1', ...wide(2), ...wide(3), tall, ...wide(6)]);
      expect(back).toEqual(pages);
    });

    it('misses no half of a book of wide pages, wherever it opens', async () => {
      const file = makePDF([400, 400, 400, 400, 400]);
      const r = await openBook(file, 'ltr', 'paginated', undefined, 'auto');
      await r.goTo({ index: 2 });
      expect(inView(r)).toBe('3 left');
      await r.goTo({ index: 0 });
      const { pages, back } = await readThrough(r);
      expect(pages).toEqual([1, 2, 3, 4, 5].flatMap((page) => [`${page} left`, `${page} right`]));
      expect(back).toEqual(pages);
    });

    it('keeps two tall pages together at the spine when their margins are trimmed', async () => {
      const url = new URL('../fixtures/data/sample-alice.pdf', import.meta.url);
      const file = new File([await (await fetch(url)).blob()], 'a.pdf', {
        type: 'application/pdf',
      });
      const r = await openBook(file, 'ltr', 'paginated', 'auto', 'auto');
      await r.goTo({ index: 4 });
      const [left, right] = r
        .getContents()
        .map(({ doc }) => doc.defaultView!.frameElement!)
        .filter((frame) => frame.checkVisibility({ visibilityProperty: true }))
        .map((frame) => originalPageRect(frame))
        .sort((a, b) => a.left - b.left);
      expect(Math.abs(left!.right - right!.left), 'gap at the spine').toBeLessThan(3);
      expect(Math.abs(left!.top - right!.top), 'one page lower').toBeLessThan(1);
    });

    it('leaves the book as it was, for when the pages are not split', async () => {
      const { book } = await new DocumentLoader(makePDF([200, 400])).open();
      const { sections } = withWidePagesAlone(book);
      for (const section of sections) await (section as { load?: () => unknown }).load!();
      expect(sections.map(({ pageSpread }) => pageSpread)).toEqual([undefined, 'center']);
      expect(book.sections.map(({ pageSpread }) => pageSpread)).toEqual([undefined, undefined]);
      // Separate Cover Page is switched on the book itself.
      book.sections[0]!.pageSpread = 'left';
      expect(sections[0]!.pageSpread).toBe('left');
    });
  });

  it.each(['paginated', 'scrolled'])('goes to the half that has the text (%s)', async (flow) => {
    const r = await openPDF('ltr', flow);
    await r.goTo({ index: 0 });
    const anchor = (doc: Document) => {
      const range = doc.createRange();
      const span = spanOf(doc, 'right');
      if (span) range.selectNodeContents(span);
      return range;
    };
    await r.goTo({ index: 1, anchor });
    const inView = () => {
      const { left, top } = spanOf(shownPage(r), 'right').getBoundingClientRect();
      const frame = frameRect(r);
      const y = frame.top + top - r.getBoundingClientRect().top;
      return left > 0 && left < frame.width && y > 0 && y < r.clientHeight;
    };
    expect(r.primaryIndex).toBe(1);
    expect(inView()).toBe(true);
  });

  it.each([
    ['ltr', 'left', 'right'],
    ['rtl', 'right', 'left'],
  ])('follows Read Aloud to the other half and back (%s)', async (dir, first, second) => {
    const r = await openPDF(dir);
    await r.goTo({ index: 1 });
    const doc = await pdfPage(r);
    for (const side of [second, first]) {
      const range = doc.createRange();
      range.selectNodeContents(spanOf(doc, side));
      // Read Aloud holds still for text the page hides.
      expect(isRendered(range)).toBe(true);
      r.scrollToAnchor!(range);
      const { left, right } = range.getBoundingClientRect();
      expect([left >= 0, right <= doc.defaultView!.innerWidth]).toEqual([true, true]);
    }
  });
});
