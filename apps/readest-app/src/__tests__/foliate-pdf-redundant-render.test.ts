// readest/readest issue #6071: a redundant PDF re-render detaches the live TTS ranges.
//
// Every PDF render tears the text layer down (`container.replaceChildren()`) and
// builds it again. fixed-layout's `#observer = new ResizeObserver(() => this.#render())`
// re-renders on any layout change -- including the one a page turn itself causes --
// and discards the render promises, so a second render lands ~130ms after the first
// with nothing about the output changed.
//
// By then TTSController has already built its `TTS` over the first render's text
// layer and materialised the sentence `Range`s. The second `replaceChildren()`
// detaches every node those ranges point at, so the blocks yield empty text: TTS
// skips paragraphs, nothing highlights, and a page whose blocks are all empty makes
// the controller advance -- the reported "one paragraph per page" loop.
//
// Traced on a Xiaomi 2211133C (Android 16, Readest 0.12.6): every page was wiped
// exactly twice, ~130ms apart, at an identical scale and host box.
//
// `render` must therefore skip the rebuild when nothing that affects its output
// (the page, the zoom, the page colours, the OS font scale) has changed. A
// render that does change it -- a resize, rotation, sidebar toggle or zoom --
// rescales the text layer it built instead: rebuilt, TTS skipped the rest of
// the page.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Text of the page the fake pdf.js text layer builds, one span per entry.
const PAGE_TEXT = ['Magnus Pym got out of his elderly country taxicab. ', 'No one to flap about.'];

// Counts how many times a text layer was actually built.
let textLayerBuilds = 0;
// The viewport widths a built text layer was rescaled to.
let textLayerUpdates: number[] = [];
// Holds a text layer's stream back until it resolves.
let textStream = Promise.resolve();
let bitmapRender = Promise.resolve();

vi.mock('@pdfjs/pdf.min.mjs', () => {
  class PDFDataRangeTransport {
    requestDataRange!: (begin: number, end: number) => void;
    onDataRange = vi.fn();
    constructor(
      public length: number,
      public initialData: unknown,
    ) {}
  }

  // Stands in for pdfjsLib.TextLayer: fills the container the way the real one
  // does, so the test can hold a node from it and check it stays connected.
  class TextLayer {
    #container: HTMLElement;
    #cancelled = false;
    #reject?: (reason: Error) => void;
    constructor({ container }: { container: HTMLElement }) {
      this.#container = container;
    }
    render() {
      textLayerBuilds++;
      const stream = textStream;
      return new Promise<void>((resolve, reject) => {
        this.#reject = reject;
        void stream.then(() => {
          if (this.#cancelled) return;
          for (const str of PAGE_TEXT) {
            const span = this.#container.ownerDocument.createElement('span');
            span.textContent = str;
            // pdf.js ends each printed line with a <br>.
            this.#container.append(span, this.#container.ownerDocument.createElement('br'));
          }
          resolve();
        });
      });
    }
    cancel() {
      this.#cancelled = true;
      this.#reject?.(new Error('TextLayer task cancelled.'));
    }
    update({ viewport }: { viewport: { width: number } }) {
      textLayerUpdates.push(viewport.width);
    }
  }

  class AnnotationLayer {
    async render() {}
  }

  const makePage = () => ({
    getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
    render: () => ({ promise: bitmapRender, cancel: vi.fn() }),
    streamTextContent: vi.fn(async () => new ReadableStream()),
    getTextContent: vi.fn(async () => ({ items: [] })),
    getAnnotations: vi.fn(async () => []),
    cleanup: vi.fn(),
  });

  const getDocument = vi.fn(() => ({
    promise: Promise.resolve({
      numPages: 3,
      getPage: vi.fn(async () => makePage()),
      getMetadata: vi.fn(async () => ({ metadata: undefined, info: {} })),
      getViewerPreferences: vi.fn(async () => null),
      getOutline: vi.fn(async () => null),
      getPageLabels: vi.fn(async () => null),
      getDestination: vi.fn(),
      getPageIndex: vi.fn(),
      destroy: vi.fn(),
    }),
    destroy: vi.fn(),
  }));

  (globalThis as unknown as { pdfjsLib: unknown }).pdfjsLib = {
    GlobalWorkerOptions: {},
    PDFDataRangeTransport,
    getDocument,
    TextLayer,
    AnnotationLayer,
  };
  return {};
});

const fakeFile = {
  size: 1,
  slice: () => ({ arrayBuffer: async () => new ArrayBuffer(0) }),
} as unknown as File;

type OnZoom = (opts: {
  doc: Document;
  scale: number;
  pageColors?: { background: string; foreground: string };
}) => Promise<void> | void;

interface PdfBook {
  sections: { load: () => Promise<{ onZoom: OnZoom }> }[];
}

// The DOM `renderPage`'s blob document gives each page's iframe. It has to be a
// real iframe document: `render` bails on a document with no `defaultView`.
const frames: HTMLIFrameElement[] = [];
const makePageDocument = () => {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  frames.push(frame);
  const doc = frame.contentDocument!;
  for (const [tag, attr, value] of [
    ['div', 'id', 'canvas'],
    ['div', 'class', 'textLayer'],
    ['div', 'class', 'annotationLayer'],
  ] as const) {
    const el = doc.createElement(tag);
    el.setAttribute(attr, value);
    doc.body.append(el);
  }
  return doc;
};

const openFirstPage = async () => {
  const { makePDF } = await import('foliate-js/pdf.js');
  const book = (await makePDF(fakeFile)) as unknown as PdfBook;
  const { onZoom } = await book.sections[0]!.load();
  return { onZoom, doc: makePageDocument() };
};

beforeEach(() => {
  textLayerBuilds = 0;
  textLayerUpdates = [];
  textStream = Promise.resolve();
  bitmapRender = Promise.resolve();
  // jsdom has no 2d context; `render` hands it to page.render(), which the fake
  // pdf.js ignores, and recolors through it for page colours. Stub it so the run
  // stays free of jsdom "Not implemented".
  const noop = () => {};
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    save: noop,
    restore: noop,
    setTransform: noop,
    drawImage: noop,
  } as unknown as CanvasRenderingContext2D);
  // renderPage fetches the pdf.js viewer stylesheets before building the blob.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ text: async () => '' })),
  );
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:page');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
});

afterEach(() => {
  for (const frame of frames.splice(0)) frame.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('PDF re-render (#6071)', () => {
  it('leaves the text layer alone when nothing affecting the render changed', async () => {
    const { onZoom, doc } = await openFirstPage();

    await onZoom({ doc, scale: 0.9424859427009213 });
    const spoken = doc.querySelector('.textLayer')!.firstChild!;
    expect(spoken.textContent).toBe(PAGE_TEXT[0]);

    // The ResizeObserver's second render, same page, same scale, same colours.
    await onZoom({ doc, scale: 0.9424859427009213 });

    // A TTS Range anchored in the first render must survive: a detached node
    // yields empty text, which is what makes TTS skip the paragraph.
    expect(spoken.isConnected).toBe(true);
    expect(textLayerBuilds).toBe(1);
  });

  it('waits for the current PDF bitmap when the same zoom is requested again', async () => {
    const { onZoom, doc } = await openFirstPage();
    let draw!: () => void;
    bitmapRender = new Promise<void>((resolve) => {
      draw = resolve;
    });
    const first = onZoom({ doc, scale: 2 });
    const ready = vi.fn();
    const second = Promise.resolve(onZoom({ doc, scale: 2 })).then(ready);
    await new Promise((resolve) => setTimeout(resolve, 0));
    try {
      expect(ready).not.toHaveBeenCalled();
    } finally {
      draw();
      await Promise.all([first, second]);
    }
    expect(textLayerBuilds).toBe(1);
    expect(doc.querySelector('#canvas canvas')).not.toBeNull();
  });

  it('rescales the text layer it built when the zoom changes', async () => {
    const { onZoom, doc } = await openFirstPage();

    await onZoom({ doc, scale: 1 });
    const spoken = doc.querySelector('.textLayer')!.firstChild!;
    // A resize, rotation or zoom draws the page again at a new scale.
    await onZoom({ doc, scale: 2 });

    expect(spoken.isConnected).toBe(true);
    expect(textLayerBuilds).toBe(1);
    expect(textLayerUpdates).toEqual([1200]);
  });

  it('adds no text from a render a newer one took over', async () => {
    const { onZoom, doc } = await openFirstPage();
    let streamIn!: () => void;
    textStream = new Promise<void>((resolve) => {
      streamIn = resolve;
    });
    const first = onZoom({ doc, scale: 1 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // The layout settles at a new width while the first text is streaming in.
    textStream = Promise.resolve();
    const second = onZoom({ doc, scale: 2 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    streamIn();
    await Promise.all([first, second]);

    // Kept from now on, a layer with the text twice would read it twice.
    expect(doc.querySelector('.textLayer')!.textContent).toBe(PAGE_TEXT.join(''));
    expect(textLayerBuilds).toBe(2);
  });

  it('places the line breaks of a layer first drawn while hidden once it has a size', async () => {
    const { onZoom, doc } = await openFirstPage();
    // jsdom lays nothing out, as for the hidden page of a spread: no size yet.
    await onZoom({ doc, scale: 1 });
    const layer = doc.querySelector<HTMLElement>('.textLayer')!;
    expect(layer.querySelector('.endOfLine')).toBeNull();

    // Text is selected to the end of the first line, which moves the selection
    // end marker in before that line's break.
    const firstLine = layer.querySelector('span')!;
    firstLine.getBoundingClientRect = () => new DOMRect(0, 0, 500, 20);
    firstLine.after(layer.querySelector('.endOfContent')!);

    // Shown, the page is drawn again at a new scale.
    layer.getBoundingClientRect = () => new DOMRect(0, 0, 1200, 1600);
    // Chromium gives a <br> a box; without one, as in WebKit, it is left alone.
    for (const br of layer.querySelectorAll('br'))
      br.getBoundingClientRect = () => new DOMRect(0, 0, 0, 18);
    await onZoom({ doc, scale: 2 });
    await onZoom({ doc, scale: 1.5 });

    const breaks = [...layer.querySelectorAll('br')];
    expect(breaks).toHaveLength(PAGE_TEXT.length);
    expect(breaks.map((br) => br.parentElement!.className)).toEqual(['endOfLine', 'endOfLine']);
    // At the end of the line's text, not of the marker.
    expect(breaks[0]!.parentElement!.style.left).toBe(`${(500 / 1200) * 100}%`);
    // Placed once: a later render doesn't wrap them again.
    for (const br of breaks) expect(br.parentElement!.parentElement).toBe(layer);
  });

  // iOS selects an element without children as one thing: with an end of the
  // selection in the page-sized gap cover, it highlighted the whole page (#10300).
  it('never leaves the gap cover without a child, and gives it no text', async () => {
    const { onZoom, doc } = await openFirstPage();
    await onZoom({ doc, scale: 1 });

    const cover = doc.querySelector('.textLayer > .endOfContent')!;
    expect(cover.childNodes).toHaveLength(1);
    expect(cover.textContent).toBe('');
  });

  it('keeps the text layer when the page colours change', async () => {
    const { onZoom, doc } = await openFirstPage();

    await onZoom({ doc, scale: 1, pageColors: { background: '#fff', foreground: '#000' } });
    const spoken = doc.querySelector('.textLayer')!.firstChild!;
    await onZoom({ doc, scale: 1, pageColors: { background: '#000', foreground: '#fff' } });

    expect(spoken.isConnected).toBe(true);
    expect(textLayerBuilds).toBe(1);
  });
});
