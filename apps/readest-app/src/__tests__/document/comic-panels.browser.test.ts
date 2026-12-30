import { act, renderHook } from '@testing-library/react';
import { zipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hasVerticalPanning } from '@/app/reader/hooks/usePagination';
import { usePanelShown } from '@/app/reader/hooks/usePanelShown';
import { bindComicPanels, closePanel, openPanel } from '@/app/reader/utils/comicPanels';
import { handleWheel } from '@/app/reader/utils/iframeEventHandlers';
import { getLockedPanX } from '@/app/reader/utils/lockedPan';
import { originalPageRect } from '@/app/reader/utils/pageMargins';
import { isPageOverflowing } from '@/app/reader/utils/pageOverflow';
import { DocumentLoader } from '@/libs/document';
import type { ViewSettings } from '@/types/book';
import type { FoliateView } from '@/types/view';

type Point = [x: number, y: number];
type Sheet = { panels: Point[][]; paper?: string[]; draw?: (ctx: Context) => void };
type Context = OffscreenCanvasRenderingContext2D;
type Renderer = FoliateView['renderer'];

const WIDTH = 800;
const HEIGHT = 1200;
const HASH = 'panels';
let view: FoliateView | null = null;
let unbind: (() => void) | undefined;

afterEach(() => {
  unbind?.();
  view?.close();
  view?.remove();
  view = null;
  localStorage.clear();
  vi.restoreAllMocks();
});

const box = (left: number, top: number, right: number, bottom: number): Point[] => [
  [left, top],
  [left, bottom],
  [right, bottom],
  [right, top],
];

/** Panels full of strokes on paper, which gets the tones given from left to right. */
const drawSheet = async ({ panels, paper = ['#fff'], draw }: Sheet) => {
  const canvas = new OffscreenCanvas(WIDTH, HEIGHT);
  const ctx = canvas.getContext('2d')!;
  const tones = ctx.createLinearGradient(0, 0, WIDTH, 0);
  paper.forEach((tone, i) => tones.addColorStop(i / Math.max(1, paper.length - 1), tone));
  ctx.fillStyle = tones;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  let seed = 1;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const points of panels) {
    ctx.save();
    ctx.beginPath();
    for (const [x, y] of points) ctx.lineTo(x, y);
    ctx.closePath();
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.clip();
    ctx.fillStyle = 'rgb(0 0 0 / 0.3)';
    ctx.fill();
    for (let i = 0; i < 250; i++) {
      const [x, y] = [random() * WIDTH, random() * HEIGHT];
      ctx.lineWidth = 2 + random() * 6;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + random() * 160 - 80, y + random() * 160 - 80);
      ctx.stroke();
    }
    ctx.restore();
  }
  draw?.(ctx);
  return new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
};

const openSheets = async (sheets: Sheet[], dir = 'ltr') => {
  const pages = await Promise.all(sheets.map(drawSheet));
  const zip = zipSync(Object.fromEntries(pages.map((page, i) => [`${i + 1}.png`, page])));
  await import('foliate-js/view.js');
  const { book } = await new DocumentLoader(new File([new Uint8Array(zip)], 'comic.cbz')).open();
  book.dir = dir;
  view = document.createElement('foliate-view') as FoliateView;
  view.style.cssText = 'display:block;width:390px;height:720px';
  document.body.append(view);
  await view.open(book);
  view.renderer.setAttribute('spread', 'none');
  unbind = bindComicPanels(view, HASH, (key) => key);
  await view.renderer.goTo({ index: 0 });
  return view.renderer;
};

const shownDoc = (r: Renderer) =>
  r.getContents().find(({ index }) => index === r.primaryIndex)!.doc;

/** The point of the page in the middle of the view, and how many times it is enlarged. */
const shown = (r: Renderer) => {
  const area = r.getBoundingClientRect();
  const page = originalPageRect(shownDoc(r).defaultView!.frameElement!);
  return {
    page: r.primaryIndex + 1,
    x: (area.left + area.width / 2 - page.left) / page.width,
    y: (area.top + area.height / 2 - page.top) / page.height,
    zoom: page.width / Math.min(area.width, (area.height * WIDTH) / HEIGHT),
  };
};
const isWhole = (r: Renderer) => shown(r).zoom < 1.01;
const expectNoWholePage = (r: Renderer) =>
  expect.poll(() => isWhole(r), { message: 'the whole page shows instead of a panel' }).toBe(false);

const expectPanel = (r: Renderer, points: Point[], message: string) => {
  const [xs, ys] = [0, 1].map((i) => points.map((point) => point[i]!)) as [number[], number[]];
  const { x, y, zoom } = shown(r);
  expect(zoom, message).toBeGreaterThan(1.01);
  expect(x, message).toBeCloseTo((Math.min(...xs) + Math.max(...xs)) / 2 / WIDTH, 1);
  expect(y, message).toBeCloseTo((Math.min(...ys) + Math.max(...ys)) / 2 / HEIGHT, 1);
};

const grid = (columns: number, rows: number) =>
  Array.from({ length: columns * rows }, (_, i) => {
    const [width, height] = [(WIDTH - 80) / columns, (HEIGHT - 80) / rows];
    const [left, top] = [40 + (i % columns) * width, 40 + Math.floor(i / columns) * height];
    return box(left + 7, top + 7, left + width - 7, top + height - 7);
  });

const twoRows = [box(40, 40, 760, 590), box(40, 610, 760, 1160)];

describe('finding the panels of a page', () => {
  // Black Jack, right to left: a tall panel beside two, over a slanted gutter.
  const slanted: Point[][] = [
    [
      [420, 40],
      [400, 700],
      [760, 760],
      [760, 40],
    ],
    box(40, 40, 400, 330),
    [
      [40, 350],
      [40, 640],
      [384, 697],
      [394, 350],
    ],
    [
      [40, 660],
      [40, 1160],
      [760, 1160],
      [760, 780],
    ],
  ];
  const banner = box(40, 40, 760, 330);
  const leftStack = [box(40, 350, 390, 552), box(40, 568, 390, 832), box(40, 848, 390, 1160)];
  const rightStack = [box(410, 350, 760, 782), box(410, 798, 760, 1160)];
  // Under a slanted gutter, the white between two figures is no gutter.
  const wide: Point[] = [
    [40, 40],
    [40, 540],
    [760, 630],
    [760, 40],
  ];
  const figures = (ctx: Context) => {
    ctx.fillStyle = 'white';
    ctx.fillRect(30, 30, 740, 510);
    ctx.beginPath();
    for (const [x, y] of [
      [30, 530],
      [30, 545],
      [770, 638],
      [770, 530],
    ] as Point[])
      ctx.lineTo(x, y);
    ctx.fill();
    ctx.fillStyle = '#333';
    for (const [left, right] of [
      [40, 375],
      [425, 760],
    ] as Point[]) {
      ctx.beginPath();
      for (const [x, y] of box(left, 40, right, 540)) ctx.lineTo(x, y > 40 ? y + (x - 40) / 8 : y);
      ctx.fill();
    }
  };
  const balloonAndFigure = (ctx: Context) => {
    ctx.fillStyle = 'black';
    ctx.fillRect(550, 500, 80, 200);
    ctx.fillStyle = 'white';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.ellipse(300, 600, 70, 60, 0, 0, 7);
    ctx.fill();
    ctx.stroke();
  };
  // Some of the space between two lines is as even as a gutter.
  const text = (ctx: Context) => {
    ctx.fillStyle = 'black';
    let seed = 1;
    const isOneIn = (n: number) => (seed = (seed * 16807) % 2147483647) < 2147483647 / n;
    for (let y = 160; y < 1040; y += 32)
      for (let x = 150; x < 650; x += 10) {
        if (isOneIn(8)) continue;
        const [up, down] = [isOneIn(6) ? 6 : 0, isOneIn(7) ? 5 : 0];
        ctx.fillRect(x, y - up, 7, 10 + up + down);
      }
  };

  it.each<[string, string, Sheet]>([
    [
      'a yellowed scan, darker toward the spine',
      'ltr',
      { panels: grid(3, 4), paper: ['#e8d3ac', '#b0966f', '#a68c66'] },
    ],
    [
      'staggered columns, right to left',
      'rtl',
      {
        panels: [
          box(458, 40, 760, 852),
          box(458, 868, 760, 1160),
          box(40, 40, 410, 240),
          box(40, 258, 410, 480),
          box(40, 508, 410, 800),
          box(40, 816, 410, 950),
          box(40, 966, 410, 1160),
        ],
      },
    ],
    [
      'staggered columns under a panel across the page, right to left',
      'rtl',
      { panels: [banner, ...rightStack, ...leftStack] },
    ],
    [
      'staggered columns under a panel across the page, left to right',
      'ltr',
      { panels: [banner, ...leftStack, ...rightStack] },
    ],
    [
      'a slanted row across two columns',
      'rtl',
      {
        panels: [
          [
            [410, 40],
            [410, 693],
            [760, 742],
            [760, 40],
          ],
          box(40, 40, 390, 330),
          [
            [40, 350],
            [40, 640],
            [390, 690],
            [390, 350],
          ],
          [
            [410, 713],
            [410, 1160],
            [760, 1160],
            [760, 762],
          ],
          [
            [40, 660],
            [40, 1160],
            [390, 1160],
            [390, 710],
          ],
        ],
      },
    ],
    [
      'staggered columns with a sloping line through their gutters, under a panel',
      'rtl',
      {
        panels: [
          box(40, 40, 760, 280),
          box(545, 311, 760, 947),
          box(545, 978, 760, 1160),
          box(40, 311, 527, 571),
          box(40, 602, 527, 791),
          box(40, 822, 527, 1160),
        ],
      },
    ],
    [
      'three staggered columns',
      'rtl',
      {
        panels: [
          box(530, 40, 760, 588),
          box(530, 612, 760, 1160),
          box(290, 40, 510, 640),
          box(290, 664, 510, 1160),
          box(40, 40, 270, 588),
          box(40, 612, 270, 1160),
        ],
      },
    ],
    [
      'staggered columns far apart',
      'rtl',
      {
        panels: [
          box(448, 40, 760, 530),
          box(448, 546, 760, 1160),
          box(40, 40, 352, 360),
          box(40, 376, 352, 700),
          box(40, 716, 352, 1160),
        ],
      },
    ],
    [
      'a narrow column between two, all staggered',
      'rtl',
      {
        panels: [
          box(316, 40, 760, 588),
          box(316, 604, 760, 1160),
          box(240, 40, 298, 400),
          box(240, 416, 298, 780),
          box(240, 796, 298, 1160),
          box(40, 40, 218, 530),
          box(40, 546, 218, 1160),
        ],
      },
    ],
    [
      'a wide drawing without a border over two panels',
      'rtl',
      {
        panels: [
          wide,
          [
            [410, 606],
            [410, 1160],
            [760, 1160],
            [760, 650],
          ],
          [
            [40, 560],
            [40, 1160],
            [390, 1160],
            [390, 604],
          ],
        ],
        draw: figures,
      },
    ],
    [
      'a row that bends between its panels',
      'rtl',
      {
        panels: [
          [
            [232, 40],
            [300, 594],
            [760, 676],
            [760, 40],
          ],
          [
            [40, 40],
            [40, 638],
            [284, 594],
            [216, 40],
          ],
          [
            [302, 610],
            [368, 1160],
            [760, 1160],
            [760, 692],
          ],
          [
            [40, 654],
            [40, 1160],
            [352, 1160],
            [286, 610],
          ],
        ],
      },
    ],
    [
      'five panels with wide white margins',
      'ltr',
      {
        panels: [
          box(130, 150, 385, 430),
          box(415, 150, 670, 430),
          box(130, 460, 670, 740),
          box(130, 770, 385, 1050),
          box(415, 770, 670, 1050),
        ],
      },
    ],
    ['slanted gutters, right to left', 'rtl', { panels: slanted }],
    ['a balloon and a figure across a gutter', 'ltr', { panels: twoRows, draw: balloonAndFigure }],
  ])('turns through %s', async (_name, dir, sheet) => {
    const r = await openSheets([sheet], dir);
    await expectNoWholePage(r);
    for (const [i, panel] of sheet.panels.entries()) {
      expectPanel(r, panel, `panel ${i + 1}`);
      if (i < sheet.panels.length - 1) await r.next();
    }
    expect(r.primaryIndex).toBe(0);
    expect(r.atEnd).toBe(true);
  });

  it.each<[string, string, Sheet]>([
    ['one drawing', 'ltr', { panels: [box(40, 40, 760, 1160)] }],
    // Two four-panel strips are read one after the other, other pages row by row.
    ['two columns of four, right to left', 'rtl', { panels: grid(2, 4) }],
    ['two small drawings', 'ltr', { panels: [box(40, 400, 760, 600), box(40, 614, 760, 800)] }],
    [
      'two drawings with wide white margins',
      'ltr',
      { panels: [box(150, 170, 650, 590), box(150, 614, 650, 1030)] },
    ],
    [
      'three small drawings',
      'ltr',
      { panels: [box(100, 500, 290, 760), box(305, 500, 495, 760), box(510, 500, 700, 760)] },
    ],
    ['a page of text with wide white margins', 'ltr', { panels: [], draw: text }],
  ])('leaves %s whole', async (_name, dir, sheet) => {
    // The page after it shows when the first one has been looked at.
    const r = await openSheets([sheet, { panels: twoRows }], dir);
    await r.next();
    expect(r.primaryIndex).toBe(1);
    await expectNoWholePage(r);
    await r.prev();
    expect(r.primaryIndex).toBe(0);
    expect(isWhole(r)).toBe(true);
  });
});

describe('turning through panels', () => {
  const sheets = [{ panels: twoRows }, { panels: twoRows }];

  const openReadAhead = async (pages = sheets) => {
    const asked = vi.spyOn(Worker.prototype, 'postMessage');
    const r = await openSheets(pages);
    await expect
      .poll(() => asked.mock.calls.length, { message: 'pages looked at' })
      .toBeGreaterThan(1);
    // The worker takes one page after the other, so this answer comes last.
    const { port1, port2 } = new MessageChannel();
    const answer = new Promise((resolve) => (port1.onmessage = resolve));
    const worker = asked.mock.contexts[1] as Worker;
    worker.postMessage({ image: new ImageData(8, 8), rtl: false, port: port2 }, [port2]);
    await answer;
    return r;
  };

  it('lands on a panel, without the whole page before it', async () => {
    const r = await openReadAhead();
    await r.next();
    await r.next();
    expect(r.primaryIndex).toBe(1);
    expectPanel(r, twoRows[0]!, 'first panel of the next page');
    await r.prev();
    expect(r.primaryIndex).toBe(0);
    expectPanel(r, twoRows[1]!, 'last panel of the page before');
  });

  it('turns past a page it could not read, and reads it on the way back', async () => {
    // As when the page is unloaded before its picture has been shrunk.
    const shrink = vi.spyOn(window, 'createImageBitmap').mockRejectedValue(new Error('unloaded'));
    const r = await openSheets(sheets);
    await r.next();
    expect(r.primaryIndex).toBe(1);
    shrink.mockRestore();
    await r.prev();
    expect(r.primaryIndex).toBe(0);
    await expectNoWholePage(r);
  });

  it('tells the reader of every step, as of a page turn', async () => {
    const r = await openSheets(sheets);
    await expectNoWholePage(r);
    const reasons: string[] = [];
    r.addEventListener('relocate', (e) => reasons.push((e as CustomEvent).detail.reason));
    const key = r.getPageTurnKey!(1);
    await r.next();
    expect(reasons).toEqual(['page']);
    expect(r.getPageTurnKey!()).toBe(key);
  });

  it('fills the view from a zoomed page too, and zooming shows the whole page', async () => {
    const r = await openReadAhead();
    const zoomed = { zoomLevel: 200 } as ViewSettings;
    r.setAttribute('scale-factor', 200);
    await expect.poll(() => shown(r).zoom).toBeCloseTo(2);
    expect(hasVerticalPanning(view, zoomed)).toBe(true);
    await r.next();
    expect(r.primaryIndex).toBe(1);
    expectPanel(r, twoRows[0]!, 'first panel');
    expect(shown(r).zoom).toBeLessThan(1.2);
    // The keys pan a page that overflows, and a drag scrolls it.
    expect(hasVerticalPanning(view, zoomed)).toBe(false);
    r.scrollLeft = r.scrollTop = 100;
    expectPanel(r, twoRows[0]!, 'after a drag');
    r.pinchZoom!(1.1);
    expect(shown(r).zoom).toBeCloseTo(2.2);
    r.pinchEnd!(false);
  });

  const wholeSheet = { panels: [box(40, 40, 760, 1160)] };

  it('swipes to a panel from a whole page', async () => {
    const r = await openReadAhead([wholeSheet, ...sheets.slice(1)]);
    await expect.poll(() => r.beginPageTurn).toBeDefined();
    expect(await r.beginPageTurn!(true)).toBe(true);
    await r.endPageTurn!(true, 0);
    expect(r.primaryIndex).toBe(1);
    // The turn ends by setting the zoom again, which its observers hear of later.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expectPanel(r, twoRows[0]!, 'first panel of the next page');
  });

  it('keeps the page when it goes from a panel to scrolled mode', async () => {
    const r = await openReadAhead([wholeSheet, ...sheets.slice(1), wholeSheet]);
    await r.next();
    expectPanel(r, twoRows[0]!, 'first panel');
    r.setAttribute('flow', 'scrolled');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(r.primaryIndex).toBe(1);
    expect(r.scrollTop).toBeGreaterThan(300);
    r.scrollTop -= 100;
    r.scrollTop += 100;
    expect(r.scrollTop).toBeGreaterThan(300);
  });

  it('hides the title on every panel, and keeps where a zoomed page is panned to', async () => {
    const r = await openReadAhead([wholeSheet, ...sheets.slice(1), wholeSheet]);
    r.setAttribute('scale-factor', 200);
    r.toggleAttribute('lock-pan-x', true);
    await expect.poll(() => shown(r).zoom).toBeCloseTo(2);
    r.panX = 0.5;
    const saved = () => getLockedPanX(view, { lockHorizontalPan: true } as ViewSettings);
    expect(saved()).toBeCloseTo(0.5, 1);
    for (const panel of twoRows) {
      await r.next();
      expectPanel(r, panel, 'panel');
      expect(isPageOverflowing(r), 'the title would cover the panel').toBe(true);
      expect(saved(), 'the pan saved from a panel').toBeUndefined();
    }
    await r.next();
    expect(r.primaryIndex).toBe(2);
    expect(shown(r).zoom).toBeCloseTo(2);
    expect(saved(), 'the next whole page').toBeCloseTo(0.5, 1);
  });

  describe('a page still being read', () => {
    const openUnread = async () => {
      const shrink = window.createImageBitmap.bind(window) as (
        image: ImageBitmapSource,
      ) => Promise<ImageBitmap>;
      let read = () => {};
      const held = new Promise<void>((resolve) => (read = resolve));
      vi.spyOn(window, 'createImageBitmap').mockImplementation(async (image: ImageBitmapSource) => {
        await held;
        return shrink(image);
      });
      return { r: await openSheets([...sheets, wholeSheet]), read };
    };

    it('reopens at the last panel after turning back and closing before detection finishes', async () => {
      const { r, read } = await openUnread();
      await r.goTo({ index: 1 });
      await r.prev();
      expect(r.primaryIndex).toBe(0);
      unbind!();
      view!.close();
      view!.remove();
      read();

      const reopened = await openSheets([...sheets, wholeSheet]);
      await expectNoWholePage(reopened);
      expectPanel(reopened, twoRows[1]!, 'last panel');
    });

    it('shows its first panel before the next turn', async () => {
      const { r, read } = await openUnread();
      expect(r.beginPageTurn, 'a swipe would move the page').toBeUndefined();
      const turned = r.next();
      read();
      await turned;
      expect(r.primaryIndex).toBe(0);
      expectPanel(r, twoRows[0]!, 'first panel');
      await r.next();
      expectPanel(r, twoRows[1]!, 'second panel');
    });

    it.each<[string, (r: Renderer) => void]>([
      ['pinched', (r) => r.pinchZoom!(1.5)],
      ['zoomed', (r) => r.setAttribute('scale-factor', 150)],
    ])('stays whole when it is %s meanwhile', async (_name, zoom) => {
      const { r, read } = await openUnread();
      // The renderer lays its first page out once more.
      await new Promise((resolve) => setTimeout(resolve, 100));
      zoom(r);
      await expect.poll(() => shown(r).zoom).toBeCloseTo(1.5);
      read();
      // Panels were found when a tap on one opens it.
      const image = shownDoc(r).images[0]!;
      const { width, height } = image.getBoundingClientRect();
      const [clientX, clientY] = [width / 2, height / 4];
      const isOpened = new Promise((resolve) => {
        const tap = (event: MouseEvent) => {
          expect(shown(r).zoom, 'a panel over the zoomed page').toBeCloseTo(1.5);
          if (openPanel(event)) resolve(true);
          else
            setTimeout(
              () => image.dispatchEvent(new MouseEvent('click', { clientX, clientY })),
              20,
            );
        };
        image.addEventListener('click', tap);
      });
      image.dispatchEvent(new MouseEvent('click', { clientX, clientY }));
      expect(await isOpened).toBe(true);
    });

    it('cancels queued turns when Panel View closes during detection', async () => {
      const { r, read } = await openUnread();
      const turns = [r.next(), r.next()];
      await Promise.resolve();
      unbind!();
      unbind = undefined;
      try {
        const settled = await Promise.race([
          Promise.all(turns).then(() => true),
          new Promise((resolve) => setTimeout(() => resolve(false), 0)),
        ]);
        expect(settled).toBe(true);
        expect(r.primaryIndex).toBe(0);
      } finally {
        read();
      }
    });

    it('does not turn after the reader has gone elsewhere', async () => {
      const { r, read } = await openUnread();
      const turned = r.next();
      await r.goTo({ index: 1 });
      read();
      await turned;
      expect(r.primaryIndex).toBe(1);
      await expectNoWholePage(r);
      expectPanel(r, twoRows[0]!, 'first panel');
    });

    it('turns without waiting for panels after a pinch', async () => {
      const { r, read } = await openUnread();
      r.pinchZoom!(1.5);
      const start = performance.now();
      await r.next();
      read();
      expect(r.primaryIndex).toBe(1);
      expect(performance.now() - start).toBeLessThan(600);
    });

    it('turns at once when no page can be read', async () => {
      vi.spyOn(Worker.prototype, 'postMessage').mockImplementation(function (this: Worker) {
        this.dispatchEvent(new ErrorEvent('error'));
      });
      const r = await openSheets(sheets);
      const start = performance.now();
      await r.next();
      expect(r.primaryIndex).toBe(1);
      expect(performance.now() - start).toBeLessThan(600);
    });
  });

  it('leaves the wheel to turn a panel, and to scroll a zoomed page', async () => {
    const r = await openSheets(sheets);
    await expectNoWholePage(r);
    const doc = shownDoc(r);
    doc.addEventListener('wheel', (event) => handleWheel('book', event));
    const isScrolled = async () => {
      const sent = new Promise<MessageEvent>((resolve) =>
        window.addEventListener('message', resolve, { once: true }),
      );
      doc.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 }));
      return (await sent).data.nativeScrollY;
    };
    expect(await isScrolled(), 'a panel scrolls').toBe(false);
    r.setAttribute('scale-factor', 200);
    await expect.poll(() => shown(r).zoom).toBeCloseTo(2);
    expect(await isScrolled(), 'a zoomed page scrolls').toBe(true);
  });

  it('opens the panel tapped and goes back to the page', async () => {
    const r = await openSheets(sheets);
    await expectNoWholePage(r);
    const doc = shownDoc(r);
    expect(closePanel(doc)).toBe(true);
    expect(isWhole(r)).toBe(true);
    expect(closePanel(doc)).toBe(false);
    const image = doc.images[0]!;
    const { width, height } = image.getBoundingClientRect();
    const tap = (x: number, y: number) => {
      let isOpened = false;
      image.addEventListener('click', (event) => (isOpened = openPanel(event)), { once: true });
      image.dispatchEvent(
        new MouseEvent('click', { clientX: width * x, clientY: height * y, bubbles: true }),
      );
      return isOpened;
    };
    expect(tap(0.5, 0.01)).toBe(false);
    expect(tap(0.5, 0.8)).toBe(true);
    expectPanel(r, twoRows[1]!, 'tapped');
    // Taps on a panel turn the page.
    expect(tap(0.5, 0.6)).toBe(false);
    unbind!();
    unbind = undefined;
    expect(tap(0.5, 0.8), 'Panel View turned off').toBe(false);
  });

  it('tells the reader when a panel shows and when the whole page does', async () => {
    const r = await openSheets(sheets);
    const seen: boolean[] = [];
    const { result, unmount } = renderHook(() => {
      const isShown = usePanelShown(r);
      seen.push(isShown);
      return isShown;
    });
    const expectShown = (isPanel: boolean, message: string) =>
      expect.poll(() => result.current, { message }).toBe(isPanel);
    // The panels are found after the page is on screen.
    await expectShown(true, 'opened');
    seen.length = 0;
    await r.next();
    await new Promise((resolve) => setTimeout(resolve));
    expect(shown(r).page, 'next panel').toBe(1);
    expect(seen, 'hidden between two panels').not.toContain(false);
    act(() => void closePanel(shownDoc(r)));
    expect(result.current, 'closed').toBe(false);
    await act(() => r.next());
    await expectShown(true, 'next page');
    act(() => r.setAttribute('scale-factor', '200'));
    await expectShown(false, 'zoomed');
    r.setAttribute('scale-factor', '100');
    await act(() => r.prev());
    await expectShown(true, 'previous page');
    act(() => unbind!());
    unbind = undefined;
    expect(result.current, 'Panel View turned off').toBe(false);
    unmount();
  });
});
