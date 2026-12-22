// Regression test for readest/readest issues #5118 and #5251.
//
// On iOS the WKWebView content process is killed by Jetsam when it exceeds its
// per-process memory high-water limit (~2 GB). A device crash log for #5118
// shows the foreground WebContent process reaching 2.10 GB with reason
// `highwater` right before the PDF "closed". macOS WebKit has no such per-process
// ceiling, which is why the same PDF reads fine in the desktop app; the iOS web
// build hits the same limit and crashes too.
//
// render() over-samples the page *bitmap* (for a crisp raster) but lays the DOM
// out at the true display size, and lets the <canvas> element downscale its
// bitmap to its CSS box. The document is NOT scaled with `transform` (which
// promotes the whole page to one over-sized GPU IOSurface that OOM-kills the iOS
// WebContent process when zooming past ~150%) nor with `zoom` (which throws off
// getBoundingClientRect and misplaces text selection / the annotation toolbar).
//
// On mobile WebViews the bitmap resolution is clamped:
//   * to MAX_RENDER_DPR (a 3x phone rasterises at 2x, still retina)
//   * further, so the bitmap area stays within MAX_CANVAS_PIXELS (large tablet
//     pages don't blow the budget)
// Desktop browsers have no per-process ceiling, so that budget is not for them: it
// only cost sharpness, and a page filling a desktop window exceeds the mobile
// pixel budget immediately, so its raster was upscaled to the screen and PDF text
// came out visibly blurry (#5251). They are held to three screens instead, which
// only a page zoomed in on exceeds.
//
// The CSS box is always the un-scaled display size, so text and annotation
// layers stay in real display coordinates.

import { afterEach, describe, expect, it, vi } from 'vitest';

// US Letter, the size used by the test fixture PDFs.
const PAGE_W = 612;
const PAGE_H = 792;

// Must mirror the constants in foliate-js/pdf.js.
const MAX_RENDER_DPR = 2;
const MAX_CANVAS_PIXELS = 2048 * 1536; // 3,145,728

const DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
// iPadOS reports a desktop ("Macintosh") user agent, so only the touch points
// give it away.
const IPAD_UA = DESKTOP_UA;

const stubPlatform = (userAgent: string, maxTouchPoints: number) => {
  for (const [key, value] of Object.entries({ userAgent, maxTouchPoints })) {
    Object.defineProperty(navigator, key, { value, configurable: true });
  }
};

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
    getViewport: ({ scale }: { scale: number }) => ({
      width: PAGE_W * scale,
      height: PAGE_H * scale,
      scale,
    }),
    render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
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

const renderPageCanvas = async (
  dpr: number,
  zoom: number,
  platform: { userAgent: string; maxTouchPoints: number } = {
    userAgent: DESKTOP_UA,
    maxTouchPoints: 0,
  },
) => {
  stubPlatform(platform.userAgent, platform.maxTouchPoints);
  vi.stubGlobal('devicePixelRatio', dpr);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ text: async () => '' })),
  );
  URL.createObjectURL = vi.fn(() => 'blob:mock');
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);

  const { makePDF } = await import('foliate-js/pdf.js');
  const file = { size: 1024, slice: () => ({ arrayBuffer: async () => new ArrayBuffer(0) }) };
  const book = (await makePDF(file as unknown as File)) as unknown as {
    sections: { load: () => Promise<{ onZoom: (arg: unknown) => Promise<void> }> }[];
  };
  const { onZoom } = await book.sections[0]!.load();

  const iframe = document.createElement('iframe');
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument!;
  doc.body.innerHTML =
    '<div id="canvas"></div><div class="textLayer"></div><div class="annotationLayer"></div>';

  await onZoom({ doc, scale: zoom, pageColors: null });
  const canvas = doc.querySelector('#canvas canvas') as HTMLCanvasElement;
  // The DOM is laid out at the display size; only the canvas bitmap is
  // over-sampled. renderDpr = bitmap width / CSS (display) width.
  const displayW = parseFloat(canvas.style.width);
  const renderDpr = canvas.width / displayW;
  return { canvas, renderDpr, displayW };
};

// The options the last makePDF() passed to pdf.js' getDocument().
const getDocumentOptions = () => {
  const { pdfjsLib } = globalThis as unknown as {
    pdfjsLib: { getDocument: { mock: { calls: [Record<string, unknown>][] } } };
  };
  const { calls } = pdfjsLib.getDocument.mock;
  return calls[calls.length - 1]![0];
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'userAgent');
  Reflect.deleteProperty(navigator, 'maxTouchPoints');
});

describe('PDF canvas memory cap (#5118)', () => {
  it('does not scale the DOM (no transform / zoom on the page)', async () => {
    const { canvas } = await renderPageCanvas(3, 0.64, { userAgent: IPHONE_UA, maxTouchPoints: 5 });
    const docEl = canvas.ownerDocument.documentElement;
    expect(docEl.style.transform).toBe('');
    expect(docEl.style.zoom).toBe('');
  });

  it('clamps the bitmap to MAX_RENDER_DPR on a high-dpr phone, CSS box stays display size', async () => {
    // iPhone: devicePixelRatio 3, page fit to a phone-width box.
    const dpr = 3;
    const zoom = 0.64;
    const { canvas, renderDpr, displayW } = await renderPageCanvas(dpr, zoom, {
      userAgent: IPHONE_UA,
      maxTouchPoints: 5,
    });
    expect(canvas).toBeTruthy();

    // Bitmap is over-sampled at the clamped dpr, not the full device dpr.
    expect(renderDpr).toBeCloseTo(MAX_RENDER_DPR, 2);
    expect(renderDpr).toBeLessThan(dpr);
    expect(canvas.width).toBeCloseTo(PAGE_W * zoom * MAX_RENDER_DPR, 0);
    const fullDprArea = PAGE_W * zoom * dpr * (PAGE_H * zoom * dpr);
    expect(canvas.width * canvas.height).toBeLessThan(fullDprArea);

    // CSS box is the true (un-scaled) display size, so overlays stay aligned.
    expect(displayW).toBeCloseTo(PAGE_W * zoom, 0);
    expect(parseFloat(canvas.style.height)).toBeCloseTo(PAGE_H * zoom, 0);
  });

  it('clamps the bitmap area to MAX_CANVAS_PIXELS on a large page', async () => {
    // iPad: devicePixelRatio 2, page fit to a wide box -> would exceed budget.
    const dpr = 2;
    const zoom = 1.6;
    const { canvas, renderDpr, displayW } = await renderPageCanvas(dpr, zoom, {
      userAgent: IPAD_UA,
      maxTouchPoints: 5,
    });
    expect(canvas).toBeTruthy();

    // Even at dpr 2 this page is over budget, so the render dpr drops below 2.
    expect(renderDpr).toBeLessThan(MAX_RENDER_DPR);
    expect(canvas.width * canvas.height).toBeLessThanOrEqual(MAX_CANVAS_PIXELS + 8192);
    // Aspect ratio and display box are preserved.
    expect(canvas.width / canvas.height).toBeCloseTo(PAGE_W / PAGE_H, 2);
    expect(displayW).toBeCloseTo(PAGE_W * zoom, 0);
  });

  it('over-samples at exactly the device dpr when already within budget (desktop dpr 2)', async () => {
    // Desktop retina: dpr 2, modest zoom -> under budget, no extra clamp.
    const dpr = 2;
    const zoom = 1.0;
    const { canvas, renderDpr } = await renderPageCanvas(dpr, zoom);
    expect(canvas).toBeTruthy();

    expect(renderDpr).toBeCloseTo(dpr, 2);
    expect(canvas.width).toBeCloseTo(PAGE_W * zoom * dpr, 0);
    expect(canvas.height).toBeCloseTo(PAGE_H * zoom * dpr, 0);
  });
});

describe('PDF raster sharpness on desktop (#5251)', () => {
  // A page fitted to the width of a desktop window is far bigger than the mobile
  // pixel budget: at dpr 2 this one wants a 10.9 Mpx bitmap, 3.5x the budget.
  // Clamping it made the raster coarser than the screen, so the browser upscaled
  // it to the CSS box and PDF glyph edges came out blurry.
  const dpr = 2;
  const zoom = 2.37;

  it('rasterises a page fitted to the window at the full device pixel ratio', async () => {
    vi.stubGlobal('screen', { width: 1512, height: 982 });
    const { canvas, renderDpr, displayW } = await renderPageCanvas(dpr, zoom);
    expect(canvas).toBeTruthy();

    // The bitmap size is an integer, so the full-dpr viewport is rounded up to
    // whole device pixels (#6928).
    expect(renderDpr).toBeCloseTo(dpr, 2);
    expect(canvas.width).toBe(Math.ceil(PAGE_W * zoom * dpr));
    expect(canvas.height).toBe(Math.ceil(PAGE_H * zoom * dpr));
    expect(canvas.width * canvas.height).toBeGreaterThan(MAX_CANVAS_PIXELS);

    // Still no document scaling: the CSS box stays the display size.
    expect(displayW).toBeCloseTo(PAGE_W * zoom, 0);
    expect(canvas.ownerDocument.documentElement.style.transform).toBe('');
  });

  it('holds a page zoomed in on to three screens', async () => {
    vi.stubGlobal('screen', { width: 1512, height: 982 });
    const { canvas, displayW } = await renderPageCanvas(dpr, 7);
    const screens = (canvas.width * canvas.height) / (1512 * dpr * 982 * dpr);
    expect(screens).toBeLessThanOrEqual(3);
    expect(screens).toBeGreaterThan(2.9);
    expect(displayW).toBeCloseTo(PAGE_W * 7, 0);
  });

  it('keeps the memory budget on a mobile WebView at the same size', async () => {
    const { renderDpr } = await renderPageCanvas(dpr, zoom, {
      userAgent: IPHONE_UA,
      maxTouchPoints: 5,
    });
    expect(renderDpr).toBeLessThan(dpr);
  });
});

describe('PDF raster maps 1:1 onto device pixels (#6928)', () => {
  // Windows display scale 150%, a zoom whose page box is a fractional number of
  // device pixels (612 * 0.8523 * 1.5 = 782.41). A bitmap truncated to 782 px
  // drawn into a 782.41 device-px box is resampled by the browser, which blurs
  // every glyph edge. The bitmap and its CSS box must cover the same whole
  // number of device pixels.
  const dpr = 1.5;
  const zoom = 0.8523;

  it('sizes the CSS box to the bitmap at the full device pixel ratio', async () => {
    const { canvas } = await renderPageCanvas(dpr, zoom);
    const cssW = parseFloat(canvas.style.width);
    const cssH = parseFloat(canvas.style.height);
    expect(cssW * dpr).toBeCloseTo(canvas.width, 6);
    expect(cssH * dpr).toBeCloseTo(canvas.height, 6);
    // The box still covers the whole page (no seam at a spread's spine, #4587)
    // and overshoots it by less than one device pixel.
    for (const [css, page] of [
      [cssW, PAGE_W * zoom],
      [cssH, PAGE_H * zoom],
    ] as const) {
      expect(css).toBeGreaterThanOrEqual(page);
      expect(css - page).toBeLessThan(1 / dpr);
    }
  });

  it('keeps the CSS box at the display size when a phone clamps the render dpr', async () => {
    // Android at dpr 2.625 renders at MAX_RENDER_DPR, so the bitmap can't map
    // 1:1 onto the screen anyway; the box stays the page box.
    const { canvas, displayW, renderDpr } = await renderPageCanvas(2.625, zoom, {
      userAgent: 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Mobile Safari/537.36',
      maxTouchPoints: 5,
    });
    expect(renderDpr).toBeCloseTo(MAX_RENDER_DPR, 2);
    expect(canvas.width).toBe(Math.floor(PAGE_W * zoom * MAX_RENDER_DPR));
    expect(canvas.height).toBe(Math.floor(PAGE_H * zoom * MAX_RENDER_DPR));
    expect(displayW).toBeCloseTo(PAGE_W * zoom, 6);
    expect(parseFloat(canvas.style.height)).toBeCloseTo(PAGE_H * zoom, 6);
  });
});

describe('PDF image decode cap (#6521)', () => {
  // Scanned scores ship 1-bit pages of ~9000x12000 px. pdf.js turns each into a
  // full-size RGBA bitmap (~430 MB) that iOS keeps in the WebKit GPU process,
  // which jetsam kills past ~300 MB; after three kills WebKit tears the page down
  // and the reader reloads to the library. pdf.js downscales images above
  // `canvasMaxAreaInBytes`, so mobile WebViews must pass a cap.
  it('caps decoded image area on a mobile WebView', async () => {
    await renderPageCanvas(2, 1, { userAgent: IPAD_UA, maxTouchPoints: 5 });
    const { canvasMaxAreaInBytes, useWorkerFetch } = getDocumentOptions();
    expect(canvasMaxAreaInBytes).toBeGreaterThan(0);
    // Well under one 9000x12000 page decoded to RGBA.
    expect(canvasMaxAreaInBytes).toBeLessThan(9000 * 12000 * 4);
    // The page fetches decoder data: a blob: worker can't reach tauri:// on iOS.
    expect(useWorkerFetch).toBe(false);
  });

  it('leaves pdf.js defaults alone on desktop', async () => {
    await renderPageCanvas(2, 1);
    const { canvasMaxAreaInBytes, useWorkerFetch } = getDocumentOptions();
    expect(canvasMaxAreaInBytes).toBeUndefined();
    expect(useWorkerFetch).toBeUndefined();
  });

  it('passes absolute decoder URLs, which a blob: worker can still resolve', async () => {
    await renderPageCanvas(2, 1, { userAgent: IPAD_UA, maxTouchPoints: 5 });
    const { wasmUrl, cMapUrl, standardFontDataUrl } = getDocumentOptions();
    for (const url of [wasmUrl, cMapUrl, standardFontDataUrl]) {
      expect(String(url)).toMatch(/^[a-z]+:\/\/[^/]+\/vendor\/pdfjs\//);
    }
  });
});

describe('PDF fonts the book does not embed (#8356)', () => {
  // A PDF that names Times New Roman without embedding it is drawn with pdf.js'
  // system-font stand-in for Times. Android ships none of the fonts it tries,
  // so the text fell back to Noto Serif, which is wider: each glyph was squeezed
  // into a Times-sized slot and the lines looked cramped. pdf.js' own viewer
  // turns system fonts off on Android for this (pdf.js #18210) and draws the
  // standard 14 fonts from its bundled metric-compatible files.
  const ANDROID_UA =
    'Mozilla/5.0 (Linux; Android 14; SM-P610) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.8127.92 Safari/537.36';

  it('draws them from the bundled fonts on Android', async () => {
    await renderPageCanvas(2, 1, { userAgent: ANDROID_UA, maxTouchPoints: 5 });
    const { useSystemFonts } = getDocumentOptions();
    expect(useSystemFonts).toBe(false);
  });

  it('keeps system fonts on iOS, iPadOS and desktop, which have Times', async () => {
    for (const platform of [
      { userAgent: IPHONE_UA, maxTouchPoints: 5 },
      { userAgent: IPAD_UA, maxTouchPoints: 5 },
      { userAgent: DESKTOP_UA, maxTouchPoints: 0 },
    ]) {
      await renderPageCanvas(2, 1, platform);
      const { useSystemFonts } = getDocumentOptions();
      expect(useSystemFonts).toBeUndefined();
    }
  });
});
