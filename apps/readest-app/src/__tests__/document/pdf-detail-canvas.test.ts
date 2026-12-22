// Regression test for readest/readest issue #7100.
//
// On mobile WebViews the full-page bitmap is held to a memory budget (#5118):
// at most 2x, and at most ~3.1 Mpx. A 3x iPhone therefore draws PDF text at 2x,
// and an iPad page (dpr 2) already exceeds the pixel budget when fitted to the
// screen, so its bitmap is upscaled into the page box. Zooming in lowers the
// render dpr further, so text got softer the further the reader zoomed.
//
// render() now adds a second canvas over the part of the page that is on
// screen, drawn at the full device pixel ratio. Its size is bounded by the
// screen, not by the page or the zoom, so the memory budget still holds.

import { afterEach, describe, expect, it, vi } from 'vitest';

// US Letter, the size used by the test fixture PDFs.
const PAGE_W = 612;
const PAGE_H = 792;

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 16; 2211133C; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36';
const DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';

type Viewport = { width: number; height: number; scale: number; offsetX: number; offsetY: number };
const renders: Viewport[] = [];
let nextRender: { promise: Promise<void>; cancel: () => void } | null = null;

vi.mock('@pdfjs/pdf.min.mjs', () => {
  class PDFDataRangeTransport {
    requestDataRange!: (begin: number, end: number) => void;
    onDataRange = vi.fn();
    constructor(
      public length: number,
      public initialData: unknown,
    ) {}
  }
  const makePage = () => ({
    getViewport: ({ scale, offsetX = 0, offsetY = 0 }: Partial<Viewport>) => ({
      width: PAGE_W * scale!,
      height: PAGE_H * scale!,
      scale,
      offsetX,
      offsetY,
    }),
    render: ({ viewport }: { viewport: Viewport }) => {
      renders.push(viewport);
      if (renders.length > 50) throw new Error('drawn over and over');
      if (nextRender) {
        const task = nextRender;
        nextRender = null;
        return task;
      }
      return { promise: Promise.resolve(), cancel: () => {} };
    },
    streamTextContent: () => new ReadableStream(),
    getTextContent: async () => ({ items: [] }),
    getAnnotations: async () => [],
    cleanup: () => {},
  });
  const fakePdf = {
    numPages: 3,
    getPage: vi.fn(async () => makePage()),
    getMetadata: vi.fn(async () => ({ metadata: undefined, info: {} })),
    getViewerPreferences: vi.fn(async () => null),
    getOutline: vi.fn(async () => null),
    getPageLabels: vi.fn(async () => null),
    getDestination: vi.fn(),
    getPageIndex: vi.fn(),
    destroy: vi.fn(),
  };
  class TextLayer {
    render = async () => {};
    update = () => {};
  }
  class AnnotationLayer {
    render = async () => {};
  }
  (globalThis as unknown as { pdfjsLib: unknown }).pdfjsLib = {
    GlobalWorkerOptions: {},
    PDFDataRangeTransport,
    getDocument: vi.fn(() => ({ promise: Promise.resolve(fakePdf) })),
    TextLayer,
    AnnotationLayer,
  };
  return {};
});

// A 430x932 phone screen showing a page zoomed to 2.4x, scrolled 300 px right
// and 500 px down, inside a scrolling host (the fixed-layout element).
const SCREEN = { width: 430, height: 932 };
const ZOOM = 2.4;
const SCROLL = { x: 300, y: 500 };

const setup = async ({
  dpr,
  userAgent,
  zoom = ZOOM,
  screen = SCREEN,
  scroll: initialScroll = SCROLL,
  visualViewport,
}: {
  dpr: number;
  userAgent: string;
  zoom?: number;
  screen?: { width: number; height: number };
  scroll?: { x: number; y: number };
  visualViewport?: { width: number; height: number };
}) => {
  Object.defineProperty(navigator, 'userAgent', { value: userAgent, configurable: true });
  const maxTouchPoints = userAgent === DESKTOP_UA ? 0 : 5;
  Object.defineProperty(navigator, 'maxTouchPoints', { value: maxTouchPoints, configurable: true });
  vi.stubGlobal('devicePixelRatio', dpr);
  vi.stubGlobal('innerWidth', Math.floor(screen.width));
  vi.stubGlobal('innerHeight', Math.floor(screen.height));
  if (visualViewport) vi.stubGlobal('visualViewport', visualViewport);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ text: async () => '' })),
  );
  URL.createObjectURL = vi.fn(() => 'blob:mock');
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  renders.length = 0;

  const { makePDF } = await import('foliate-js/pdf.js');
  const file = { size: 1024, slice: () => ({ arrayBuffer: async () => new ArrayBuffer(0) }) };
  const book = (await makePDF(file as unknown as File)) as unknown as {
    sections: { load: () => Promise<{ onZoom: (arg: unknown) => Promise<void> }> }[];
  };
  const { onZoom } = await book.sections[0]!.load();

  const host = document.createElement('div');
  host.style.overflowX = host.style.overflowY = 'auto';
  host.getBoundingClientRect = () => new DOMRect(0, 0, screen.width, screen.height);
  const iframe = document.createElement('iframe');
  host.append(iframe);
  document.body.append(host);
  const pageW = PAGE_W * zoom;
  const pageH = PAGE_H * zoom;
  const scrollTo = ({ x, y }: { x: number; y: number }) => {
    iframe.getBoundingClientRect = () => new DOMRect(-x, -y, pageW, pageH);
  };
  scrollTo(initialScroll);
  Object.defineProperty(iframe, 'offsetWidth', { value: pageW });
  const doc = iframe.contentDocument!;
  doc.body.innerHTML =
    '<div id="canvas"></div><div class="textLayer"></div><div class="annotationLayer"></div>';

  await onZoom({ doc, scale: zoom, pageColors: null });
  await vi.advanceTimersByTimeAsync(1000);
  const scroll = async (to: { x: number; y: number }) => {
    scrollTo(to);
    host.dispatchEvent(new Event('scroll'));
    await vi.advanceTimersByTimeAsync(1000);
  };
  return { doc, host, iframe, scrollTo, scroll, onZoom };
};

const canvases = (doc: Document) => [...doc.querySelectorAll<HTMLCanvasElement>('#canvas canvas')];
const boxOf = (canvas: HTMLCanvasElement) => canvas.parentElement!.style;

afterEach(() => {
  nextRender = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'userAgent');
  Reflect.deleteProperty(navigator, 'maxTouchPoints');
  document.body.replaceChildren();
});

describe('PDF detail canvas (#7100)', () => {
  it('draws the visible part of a zoomed page at the full device pixel ratio', async () => {
    vi.useFakeTimers();
    const dpr = 3;
    const { doc } = await setup({ dpr, userAgent: IPHONE_UA });
    const [base, detail] = canvases(doc);

    // The full page stays within the memory budget, well under the screen's 3x.
    expect(base!.width / parseFloat(base!.style.width)).toBeLessThan(2);

    // The detail canvas covers exactly the screen, at 3 bitmap px per CSS px.
    expect(detail).toBeTruthy();
    expect(detail!.width).toBe(SCREEN.width * dpr);
    expect(detail!.height).toBe(SCREEN.height * dpr);
    expect(parseFloat(detail!.style.width)).toBe(SCREEN.width);
    expect(parseFloat(detail!.style.height)).toBe(SCREEN.height);
    expect(parseFloat(boxOf(detail!).left)).toBe(SCROLL.x);
    expect(parseFloat(boxOf(detail!).top)).toBe(SCROLL.y);
    expect(boxOf(detail!).pointerEvents).toBe('none');

    // It is rendered at zoom x dpr, shifted to the visible region.
    const viewport = renders[renders.length - 1]!;
    expect(viewport.scale).toBeCloseTo(ZOOM * dpr, 6);
    expect(viewport.offsetX).toBeCloseTo(-SCROLL.x * dpr, 6);
    expect(viewport.offsetY).toBeCloseTo(-SCROLL.y * dpr, 6);
  });

  it('waits for the page to be drawn at a new zoom', async () => {
    vi.useFakeTimers();
    const { doc, scroll, onZoom } = await setup({ dpr: 3, userAgent: IPHONE_UA });
    let finish!: () => void;
    nextRender = {
      promise: new Promise<void>((resolve) => {
        finish = resolve;
      }),
      cancel: () => {},
    };
    const drawn = onZoom({ doc, scale: ZOOM * 2, pageColors: null });
    await scroll({ x: 600, y: 1000 });
    expect(canvases(doc), 'a detail of the old size over the stretched page').toHaveLength(1);

    finish();
    await drawn;
    await vi.advanceTimersByTimeAsync(1000);
    expect(canvases(doc)).toHaveLength(2);
    expect(renders[renders.length - 1]!.scale).toBeCloseTo(ZOOM * 2 * 3, 6);
  });

  it('keeps the coarse page from showing through the detail canvas', async () => {
    // Readest blends PDF canvases into the theme with mix-blend-mode, so the
    // page under the detail would otherwise show through as a blurry halo.
    vi.useFakeTimers();
    const { doc } = await setup({ dpr: 3, userAgent: IPHONE_UA });
    const [base, detail] = canvases(doc);
    expect(boxOf(detail!).isolation).toBe('isolate');
    expect(boxOf(detail!).backgroundColor).toBe('inherit');
    // A clipped page went missing in squares while zooming on Android.
    expect(base!.style.clipPath).toBe('');
  });

  it('follows the reader panning the zoomed page', async () => {
    vi.useFakeTimers();
    const dpr = 3;
    const { doc, scroll } = await setup({ dpr, userAgent: IPHONE_UA });
    await scroll({ x: 100, y: 1200 });
    const [, detail, extra] = canvases(doc);
    expect(extra).toBeUndefined();
    expect(parseFloat(boxOf(detail!).left)).toBe(100);
    expect(parseFloat(boxOf(detail!).top)).toBe(1200);
    expect(detail!.width).toBe(SCREEN.width * dpr);
  });

  it('covers the screen on a page with its margins cropped (#4021)', async () => {
    vi.useFakeTimers();
    const dpr = 3;
    const { doc, scroll } = await setup({ dpr, userAgent: IPHONE_UA });
    // The crop shifts the page 120 px left and 90 px up in its frame.
    doc.querySelector('#canvas')!.getBoundingClientRect = () => new DOMRect(-120, -90, 0, 0);
    await scroll({ x: 100, y: 400 });
    const [, detail] = canvases(doc);
    expect(parseFloat(boxOf(detail!).left)).toBe(220);
    expect(parseFloat(boxOf(detail!).top)).toBe(490);
    expect(detail!.width).toBe(SCREEN.width * dpr);
    expect(detail!.height).toBe(SCREEN.height * dpr);
    const viewport = renders[renders.length - 1]!;
    expect(viewport.offsetX).toBeCloseTo(-220 * dpr, 6);
    expect(viewport.offsetY).toBeCloseTo(-490 * dpr, 6);
  });

  it('keeps the last detail until the next one is drawn', async () => {
    vi.useFakeTimers();
    const { doc, scroll } = await setup({ dpr: 3, userAgent: IPHONE_UA });
    const [, detail] = canvases(doc);
    let finish!: () => void;
    nextRender = {
      promise: new Promise<void>((resolve) => {
        finish = resolve;
      }),
      cancel: () => {},
    };
    await scroll({ x: 100, y: 1200 });
    expect(canvases(doc).slice(1), 'the page must not turn coarse in between').toEqual([detail]);
    finish();
    await vi.advanceTimersByTimeAsync(1);
    expect(canvases(doc)).toHaveLength(2);
    expect(parseFloat(boxOf(canvases(doc)[1]!).left)).toBe(100);
  });

  it('keeps the page sharp during a pinch, and follows it afterwards', async () => {
    vi.useFakeTimers();
    const { doc, iframe, scroll } = await setup({ dpr: 3, userAgent: IPHONE_UA });
    const [, detail] = canvases(doc);
    const renderer = document.createElement('div');
    const root = renderer.attachShadow({ mode: 'open' });
    iframe.getRootNode = () => root;
    renderer.toggleAttribute('pinching', true);
    await scroll({ x: 100, y: 1200 });
    expect(canvases(doc)[1]).toBe(detail);
    renderer.toggleAttribute('pinching', false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(canvases(doc)).toHaveLength(2);
    expect(parseFloat(boxOf(canvases(doc)[1]!).left)).toBe(100);
  });

  it('keeps the detail a pinch began with when the next one is drawn meanwhile', async () => {
    vi.useFakeTimers();
    const { doc, iframe, scroll } = await setup({ dpr: 3, userAgent: IPHONE_UA });
    const [, detail] = canvases(doc);
    const renderer = document.createElement('div');
    const root = renderer.attachShadow({ mode: 'open' });
    iframe.getRootNode = () => root;
    let finish!: () => void;
    nextRender = {
      promise: new Promise<void>((resolve) => {
        finish = resolve;
      }),
      cancel: () => {},
    };
    await scroll({ x: 100, y: 1200 });
    renderer.toggleAttribute('pinching', true);
    finish();
    await vi.advanceTimersByTimeAsync(1);
    expect(canvases(doc).slice(1)).toEqual([detail]);
    renderer.toggleAttribute('pinching', false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(canvases(doc)).toHaveLength(2);
    expect(parseFloat(boxOf(canvases(doc)[1]!).left)).toBe(100);
  });

  it('draws the detail again on a screen of another pixel density', async () => {
    vi.useFakeTimers();
    const { doc, scroll } = await setup({ dpr: 3, userAgent: IPHONE_UA });
    vi.stubGlobal('devicePixelRatio', 4);
    await scroll(SCROLL);
    const [, detail, extra] = canvases(doc);
    expect(extra).toBeUndefined();
    expect(detail!.width).toBe(SCREEN.width * 4);
  });

  it('drops the detail canvas when the page is hidden', async () => {
    vi.useFakeTimers();
    const { doc, iframe, scroll } = await setup({ dpr: 3, userAgent: IPHONE_UA });
    iframe.style.visibility = 'hidden';
    await scroll(SCROLL);
    expect(canvases(doc)).toHaveLength(1);
  });

  it('drops the detail canvas when its page scrolls off the screen', async () => {
    vi.useFakeTimers();
    const { doc, scroll } = await setup({ dpr: 3, userAgent: IPHONE_UA });
    expect(canvases(doc)).toHaveLength(2);
    // The 1900.8 px page now ends about 99 px above the screen.
    await scroll({ x: 0, y: 2000 });
    expect(canvases(doc)).toHaveLength(1);
  });

  it('reaches the screen edge when the viewport is a fraction of a CSS pixel wide', async () => {
    // A 1080 px Android screen at dpr 2.75 is 392.727 CSS px wide, but
    // innerWidth rounds it to 392. A fit-width page (393 px) then kept a 2 px
    // strip of the coarse page at its right edge; while a push turn moved the
    // page by fractional pixels, that strip's seam showed as a grey line.
    vi.useFakeTimers();
    const dpr = 2.75;
    const screen = { width: 1080 / dpr, height: 2400 / dpr };
    const { doc } = await setup({
      dpr,
      userAgent: ANDROID_UA,
      zoom: 393 / PAGE_W,
      screen,
      scroll: { x: 0, y: 0 },
      visualViewport: screen,
    });
    const [, detail] = canvases(doc);
    expect(detail!.width, 'the detail must cover every device pixel column on screen').toBe(1080);
  });

  it('covers a desktop page too large to draw whole at the full device pixel ratio', async () => {
    vi.useFakeTimers();
    const screen = { width: 1512, height: 982 };
    vi.stubGlobal('screen', screen);
    const { doc } = await setup({ dpr: 2, userAgent: DESKTOP_UA, zoom: 7, screen });
    expect(canvases(doc)).toHaveLength(2);
    expect(canvases(doc)[1]!.width).toBe(screen.width * 2);
    expect(renders[renders.length - 1]!.scale).toBeCloseTo(7 * 2, 6);
  });

  it('draws a desktop page sharp ahead of the reader scrolling', async () => {
    vi.useFakeTimers();
    const screen = { width: 1512, height: 982 };
    vi.stubGlobal('screen', screen);
    const { doc, host, scrollTo } = await setup({ dpr: 2, userAgent: DESKTOP_UA, zoom: 7, screen });
    const scroll = async (y: number) => {
      scrollTo({ x: 300, y });
      host.dispatchEvent(new Event('scroll'));
      await vi.advanceTimersByTimeAsync(0);
      const detail = canvases(doc)[1]!;
      const top = parseFloat(boxOf(detail).top);
      return { detail, above: y - top, below: top + detail.height / 2 - (y + screen.height) };
    };

    const first = await scroll(1500);
    expect(first.above).toBeGreaterThan(300);
    expect(first.below).toBeGreaterThan(300);
    expect(first.detail.width * first.detail.height).toBeLessThan(
      3.01 * screen.width * 2 * screen.height * 2,
    );

    expect((await scroll(1600)).detail, 'enough is left below').toBe(first.detail);
    const next = await scroll(1700);
    expect(next.detail).not.toBe(first.detail);
    expect(next.below).toBeGreaterThan(300);
  });

  it('draws a desktop page sharp before it scrolls in', async () => {
    vi.useFakeTimers();
    const screen = { width: 1512, height: 982 };
    vi.stubGlobal('screen', screen);
    const { doc, scroll } = await setup({ dpr: 2, userAgent: DESKTOP_UA, zoom: 7, screen });
    await scroll({ x: 300, y: -screen.height - 100 });
    expect(canvases(doc)).toHaveLength(2);
    await scroll({ x: 300, y: -screen.height * 2 });
    expect(canvases(doc)).toHaveLength(1);
  });

  it('lets a desktop detail finish while it still covers the screen', async () => {
    vi.useFakeTimers();
    const screen = { width: 1512, height: 982 };
    vi.stubGlobal('screen', screen);
    const { doc, host, scrollTo } = await setup({ dpr: 2, userAgent: DESKTOP_UA, zoom: 7, screen });
    const scroll = async (y: number) => {
      scrollTo({ x: 300, y });
      host.dispatchEvent(new Event('scroll'));
      await vi.advanceTimersByTimeAsync(0);
    };
    let finish!: () => void;
    const cancel = vi.fn();
    nextRender = {
      promise: new Promise<void>((resolve) => {
        finish = resolve;
      }),
      cancel,
    };
    await scroll(1500);
    await scroll(1750);
    expect(cancel).not.toHaveBeenCalled();
    finish();
    await vi.advanceTimersByTimeAsync(0);
    const detail = canvases(doc)[1]!;
    const below =
      parseFloat(boxOf(detail).top) + parseFloat(detail.style.height) - (1750 + screen.height);
    expect(below, 'and draws the next one right after').toBeGreaterThan(300);
  });

  it('draws a desktop detail once where its edge is rounded at a fractional dpr', async () => {
    vi.useFakeTimers();
    const screen = { width: 1536, height: 864 };
    vi.stubGlobal('screen', screen);
    const zoom = 1796.8 / PAGE_W;
    const { scroll } = await setup({ dpr: 1.25, userAgent: DESKTOP_UA, zoom, screen });
    const count = renders.length;
    await scroll({ x: 258.4, y: 320 });
    expect(renders.length - count).toBe(1);
  });

  it('leaves the detail of a book beside the scrolled one alone', async () => {
    vi.useFakeTimers();
    const screen = { width: 1512, height: 982 };
    vi.stubGlobal('screen', screen);
    const beside = await setup({ dpr: 2, userAgent: DESKTOP_UA, zoom: 7, screen });
    const [, detail] = canvases(beside.doc);
    const { doc, scroll } = await setup({ dpr: 2, userAgent: DESKTOP_UA, zoom: 7, screen });
    await scroll({ x: 300, y: 1500 });
    expect(canvases(doc)[1]!.width).toBeGreaterThan(screen.width * 2);
    expect(canvases(beside.doc)[1]).toBe(detail);
  });

  it('adds nothing where the page bitmap already matches the screen', async () => {
    vi.useFakeTimers();
    const { doc } = await setup({ dpr: 2, userAgent: DESKTOP_UA });
    expect(canvases(doc)).toHaveLength(1);
  });

  it('keeps the outgoing detail fixed while a page turns', async () => {
    vi.useFakeTimers();
    const { doc, host, scroll } = await setup({ dpr: 3, userAgent: IPHONE_UA });
    const [, detail] = canvases(doc);
    const count = renders.length;
    host.dataset['pageTurnView'] = 'outgoing';
    await scroll({ x: 420, y: 600 });
    expect(canvases(doc)[1], 'a swipe must not replace the sharp detail with a moving crop').toBe(
      detail,
    );
    expect(renders).toHaveLength(count);
    // Cancellation returns the page to its original pan; no new raster is needed.
    await scroll(SCROLL);
    delete host.dataset['pageTurnView'];
    await vi.advanceTimersByTimeAsync(200);
    expect(canvases(doc)[1]).toBe(detail);
    expect(renders).toHaveLength(count);
  });

  it('waits for a fitted incoming page to land before adding its detail canvas', async () => {
    vi.useFakeTimers();
    const { doc, host, iframe, scroll } = await setup({
      dpr: 3,
      userAgent: IPHONE_UA,
      zoom: SCREEN.width / PAGE_W,
    });
    iframe.style.visibility = 'hidden';
    await scroll({ x: 0, y: 0 });
    expect(canvases(doc)).toHaveLength(1);
    host.dataset['pageTurnView'] = 'incoming';
    iframe.style.visibility = 'visible';
    await scroll({ x: -250, y: 0 });
    expect(canvases(doc), '100% swipes must not draw a partial crop over the page').toHaveLength(1);
    // Landing itself must resume detail rendering, without requiring another scroll.
    iframe.getBoundingClientRect = () =>
      new DOMRect(0, 0, SCREEN.width, (PAGE_H * SCREEN.width) / PAGE_W);
    delete host.dataset['pageTurnView'];
    await vi.advanceTimersByTimeAsync(200);
    expect(canvases(doc)).toHaveLength(2);
    expect(parseFloat(boxOf(canvases(doc)[1]!).left)).toBe(0);
    expect(canvases(doc)[1]!.width).toBe(SCREEN.width * 3);
  });

  it('cancels a pending detail crop when the page starts moving', async () => {
    vi.useFakeTimers();
    const { doc, host, scroll } = await setup({ dpr: 3, userAgent: IPHONE_UA });
    const [, detail] = canvases(doc);
    let finish!: () => void;
    const cancel = vi.fn();
    nextRender = {
      promise: new Promise<void>((resolve) => {
        finish = resolve;
      }),
      cancel,
    };
    await scroll({ x: 420, y: 600 });
    host.dataset['pageTurnView'] = 'outgoing';
    await vi.advanceTimersByTimeAsync(1);
    expect(
      cancel,
      'an in-flight detail must not paint a new crop during the swipe',
    ).toHaveBeenCalledOnce();
    finish();
    await vi.advanceTimersByTimeAsync(200);
    expect(canvases(doc).slice(1)).toEqual([detail]);
    delete host.dataset['pageTurnView'];
    await vi.advanceTimersByTimeAsync(200);
    expect(canvases(doc)).toHaveLength(2);
    expect(parseFloat(boxOf(canvases(doc)[1]!).left)).toBe(420);
  });
});
