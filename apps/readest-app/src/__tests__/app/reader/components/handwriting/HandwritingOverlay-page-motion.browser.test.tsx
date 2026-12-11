import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import '@/styles/globals.css';
import HandwritingOverlay from '@/app/reader/components/handwriting/HandwritingOverlay';
import { createInkAnchoring } from '@/app/reader/utils/inkAnchoring';
import type { InkPoint } from '@/services/handwriting/model';
import { clearBookProgress, setBookProgress } from '@/store/readerProgressStore';
import type { BookNote, BookProgress } from '@/types/book';
import type { FoliateView, Renderer } from '@/types/view';

// readest/readest#8635: ink sat on a layer of its own above the book and was
// placed again after each move, a few frames late, so a slow swipe showed the
// drawing trailing the words. While the page settled after the finger lifted it
// did not move at all.

const h = vi.hoisted(() => {
  const viewSettings = { scrolled: false };
  const readerState = {
    viewStates: { 'book-1': { drawingEnabled: false } },
    setDrawingEnabled: () => {},
    setHoveredBookKey: () => {},
    getView: (): unknown => null,
    getViewSettings: () => viewSettings,
  };
  const settingsState = {
    settings: {
      globalReadSettings: {
        handwritingTool: 'pen',
        handwritingColor: '#ff0000',
        handwritingWidth: 0.01,
        handwritingMarkerColor: '#ffeb3b',
        handwritingMarkerWidth: 0.02,
      },
    },
  };
  const book = { isFixedLayout: false, config: { booknotes: [] as unknown[] } };
  return { viewSettings, readerState, settingsState, book };
});

vi.mock('@/store/readerStore', () => ({
  useReaderStore: Object.assign(
    (selector?: (state: typeof h.readerState) => unknown) =>
      selector ? selector(h.readerState) : h.readerState,
    { getState: () => h.readerState },
  ),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: Object.assign(() => h.settingsState, { getState: () => h.settingsState }),
}));
vi.mock('@/store/bookDataStore', async () => {
  const { bookDataStoreHooks } = await import('@/__tests__/helpers/book-data-store-mock');
  return bookDataStoreHooks(() => ({
    getBookData: () => h.book,
    getConfig: () => h.book.config,
    setConfig: () => {},
    saveConfig: () => {},
  }));
});
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/app/reader/components/handwriting/HandwritingBars', () => ({
  HandwritingDock: () => null,
}));

const CELL = { left: 0, top: 0, width: 400, height: 600 };
/** Where the drawn circle starts, right of the start of its paragraph: on screen through a drag. */
const DRAWN_AT = 200;
const INSETS = { top: 0, right: 0, bottom: 0, left: 0 };

const paragraphs = (chapter: number, count = 40) =>
  `<html><head><style>p{margin:0 0 1em}</style></head><body>` +
  Array.from(
    { length: count },
    (_, i) =>
      `<p id="p${i}">Chapter ${chapter}, paragraph ${i}. ${'lorem ipsum dolor '.repeat(12)}</p>`,
  ).join('') +
  '</body></html>';

const makeBook = ({ count = 40, chunked = false } = {}) => ({
  dir: 'ltr',
  sections: [0, 1, 2].map((chapter) => {
    const html = paragraphs(chapter, count);
    return {
      id: `ch${chapter}`,
      linear: 'yes',
      // Past the paginator's 512 KB threshold it renders the section as chunks,
      // each in a frame of its own.
      size: chunked && chapter === 0 ? 600 * 1024 : 1000,
      ...(chunked && chapter === 0 ? { loadContent: async () => html } : {}),
      load: async () => URL.createObjectURL(new Blob([html], { type: 'text/html' })),
      unload: () => {},
      createDocument: async () => new DOMParser().parseFromString(html, 'text/html'),
    };
  }),
});

const frames = (n: number) =>
  new Promise<void>((resolve) => {
    const tick = () => (n-- > 0 ? requestAnimationFrame(tick) : resolve());
    tick();
  });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Every canvas in the reader, the ones in the paginator's shadow root included. */
const canvases = (root: ParentNode = document): HTMLCanvasElement[] =>
  [...root.querySelectorAll('*')].flatMap((el) => [
    ...(el instanceof HTMLCanvasElement ? [el] : []),
    ...(el.shadowRoot ? canvases(el.shadowRoot) : []),
  ]);

/** The left and top of the red ink on screen, in window coordinates. */
const inkOnScreen = (inPages = true) => {
  let left = Infinity;
  let top = Infinity;
  for (const canvas of inPages ? canvases() : [...document.querySelectorAll('canvas')]) {
    const { width, height } = canvas;
    const box = canvas.getBoundingClientRect();
    if (!width || !height || !box.width) continue;
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, width, height);
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3]! < 128 || data[i]! < 200) continue;
      const x = box.left + (((i / 4) % width) * box.width) / width;
      const y = box.top + (Math.floor(i / 4 / width) * box.height) / height;
      if (x < CELL.left || x > CELL.width || y < CELL.top || y > CELL.height) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
    }
  }
  return { left, top };
};

const contentOf = (renderer: Renderer, index: number) =>
  renderer.getContents().find((c) => c.index === index)!;

/** The document holding a paragraph: in a huge section, its chunk. */
const docOf = (renderer: Renderer, index: number, id: string) =>
  renderer.getContents().find((c) => c.index === index && c.doc.getElementById(id))!.doc;

/** Where a paragraph is on screen now. */
const wordsOf = (renderer: Renderer, index: number, id: string) => {
  const doc = docOf(renderer, index, id);
  const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
  const range = doc.createRange();
  range.selectNodeContents(doc.getElementById(id)!);
  const box = range.getClientRects()[0]!;
  return { left: frame.left + box.left, top: frame.top + box.top };
};

describe('ink while the page moves (#8635)', () => {
  let renderer: Renderer;
  /** How many times ink was resolved against its text. */
  let resolved = 0;

  beforeAll(async () => {
    await import('foliate-js/paginator.js');
  }, 30000);

  afterEach(async () => {
    cleanup();
    clearBookProgress('book-1');
    h.book.config = { booknotes: [] };
    h.viewSettings.scrolled = false;
    h.readerState.viewStates['book-1'].drawingEnabled = false;
    await frames(2);
    renderer.destroy();
    renderer.remove();
    document.body.innerHTML = '';
  });

  /** What the paginator does for each touchmove of a swipe. */
  const dragBy = (dx: number) =>
    (renderer as unknown as { scrollBy: (dx: number, dy: number) => void }).scrollBy(dx, 0);

  /**
   * Opens the book and draws a circle over the first line of each `drawnOn`
   * paragraph, `at` px right of its start (DRAWN_AT by default).
   */
  const open = async ({
    scrolled = false,
    drawnOn,
    book = makeBook(),
    attributes = {},
    at = { index: 0, anchor: 0 },
    unanchored = false,
  }: {
    scrolled?: boolean;
    drawnOn: [section: number, id: string, at?: number][];
    book?: ReturnType<typeof makeBook>;
    attributes?: Record<string, string>;
    at?: { index: number; anchor: number };
    /** Store the ink as if there were no text to pin it to. */
    unanchored?: boolean;
  }) => {
    h.viewSettings.scrolled = scrolled;
    const cell = document.createElement('div');
    Object.assign(cell.style, {
      position: 'absolute',
      overflow: 'hidden',
      left: '0',
      top: '0',
      width: `${CELL.width}px`,
      height: `${CELL.height}px`,
    });
    document.body.append(cell);
    const view = document.createElement('div') as unknown as FoliateView;
    renderer = document.createElement('foliate-paginator') as Renderer;
    Object.assign(renderer.style, { width: '100%', height: '100%', display: 'block' });
    view.append(renderer);
    Object.assign(view.style, { position: 'absolute', inset: '0' });
    cell.append(view);
    renderer.setAttribute('animated', '');
    if (scrolled) renderer.setAttribute('flow', 'scrolled');
    for (const [name, value] of Object.entries(attributes)) renderer.setAttribute(name, value);
    renderer.open(book as unknown as Parameters<Renderer['open']>[0]);
    await renderer.goTo(at);
    await sleep(600);

    // A CFI stand-in: the anchor names its section and paragraph text.
    const ranges: { index: number; range: Range }[] = [];
    Object.assign(view, {
      renderer,
      getCFI: (index: number, range: Range) => {
        ranges.push({ index, range: range.cloneRange() });
        return `epubcfi(/6/${2 * index + 2}!/4/${ranges.length})`;
      },
      resolveCFI: (cfi: string) => {
        resolved++;
        const { index, range } = ranges[Number(/(\d+)\)$/.exec(cfi)![1]) - 1]!;
        return { index, anchor: () => range };
      },
    });
    const ink = drawnOn.map(([index, id, x = DRAWN_AT], i) => {
      const { left, top } = wordsOf(renderer, index, id);
      const circle = Array.from({ length: 25 }, (_, k): InkPoint => {
        const angle = (k / 24) * 2 * Math.PI;
        return [
          (left + x + 36 + 36 * Math.cos(angle)) / CELL.width,
          (top + 12 + 18 * Math.sin(angle)) / CELL.height,
        ];
      });
      const stroke = { id: `s${i}`, color: '#ff0000', width: 0.01 };
      if (unanchored) return { ...stroke, points: circle, cfi: `epubcfi(/6/${2 * index + 2}!)` };
      const pinned = createInkAnchoring(view, index, CELL, docOf(renderer, index, id))!.pin(
        circle,
      )!;
      return { ...stroke, ...pinned, cfi: pinned.anchor };
    });
    h.book.config = {
      booknotes: ink.map(({ cfi, ...stroke }, i) => ({
        id: `ink-${i}`,
        type: 'ink',
        cfi,
        ink: [stroke],
        updatedAt: 1,
      })) as unknown as BookNote[],
    };
    h.readerState.getView = () => view;
    setBookProgress('book-1', {
      location: 'here',
      section: { current: 0, total: 3 },
    } as unknown as BookProgress);
    const rendered = render(<HandwritingOverlay bookKey='book-1' gridInsets={INSETS} />, {
      container: cell.appendChild(document.createElement('div')),
    });
    await sleep(200);
    return rendered;
  };

  it('moves with the words in the same frame as the finger', async () => {
    await open({ drawnOn: [[0, 'p1']] });
    const words = wordsOf(renderer, 0, 'p1');
    const ink = inkOnScreen();
    expect(Math.abs(ink.left - words.left - DRAWN_AT), 'ink off its words').toBeLessThan(3);

    dragBy(60);

    // No frame has run since: this is what the drag's own frame paints.
    expect(wordsOf(renderer, 0, 'p1').left - words.left).toBeCloseTo(-60, 0);
    expect(inkOnScreen().left - ink.left, 'how far the ink moved').toBeCloseTo(-60, 0);
  });

  it('slides with the words while the turn settles', async () => {
    await open({ drawnOn: [[0, 'p1']] });
    const words = wordsOf(renderer, 0, 'p1');
    const ink = inkOnScreen();

    const turned = renderer.next();
    await frames(4);
    // Held still to measure: reading the canvases back takes a while.
    const animations = renderer.shadowRoot!.getAnimations();
    animations.forEach((animation) => animation.pause());
    const moved = wordsOf(renderer, 0, 'p1').left - words.left;
    expect(moved, 'the turn is under way').toBeLessThan(-5);
    expect(moved, 'the ink is still on screen').toBeGreaterThan(-DRAWN_AT);
    const trailing = Math.abs(inkOnScreen().left - ink.left - moved);
    expect(trailing, 'how far the ink trails the words').toBeLessThan(2);
    animations.forEach((animation) => animation.play());
    await turned;
  });

  it('brings in the next page with its ink on it', async () => {
    await open({ drawnOn: [[0, 'p4']] });
    const words = wordsOf(renderer, 0, 'p4');
    expect(words.left, 'the drawing is on the next page').toBeGreaterThan(CELL.width);
    expect(inkOnScreen().left).toBe(Infinity);

    dragBy(340);

    const { left } = wordsOf(renderer, 0, 'p4');
    expect(Math.abs(inkOnScreen().left - left - DRAWN_AT), 'ink off its words').toBeLessThan(3);
  });

  it('scrolls with the words in scrolled mode', async () => {
    await open({ scrolled: true, drawnOn: [[0, 'p1']] });
    const ink = inkOnScreen();
    const words = wordsOf(renderer, 0, 'p1');

    renderer.containerPosition += 40;

    expect(wordsOf(renderer, 0, 'p1').top - words.top).toBeCloseTo(-40, 0);
    expect(inkOnScreen().top - ink.top, 'how far the ink moved').toBeCloseTo(-40, 0);
  });

  it('keeps ink with no text to pin it to where it was drawn', async () => {
    await open({ drawnOn: [[0, 'p1']], unanchored: true });
    const words = wordsOf(renderer, 0, 'p1');
    expect(Math.abs(inkOnScreen().left - words.left - DRAWN_AT), 'ink off its place').toBeLessThan(
      3,
    );
  });

  it('brings in the next chunk of a huge section with its ink on it', async () => {
    await open({
      book: makeBook({ count: 12, chunked: true }),
      drawnOn: [
        [0, 'p1'],
        [0, 'p5'],
      ],
    });
    const chunks = renderer.getContents().filter(({ index }) => index === 0);
    expect(chunks.length, 'chunks of the section rendered').toBeGreaterThan(1);
    expect(inkOnScreen(false).left, 'ink painted again over the reader').toBe(Infinity);
    // To the last page before the next chunk.
    await renderer.next();
    await sleep(300);
    const words = wordsOf(renderer, 0, 'p5');
    expect(words.left, 'the drawing is on the next chunk, the next page').toBeGreaterThan(
      CELL.width,
    );
    expect(words.left).toBeLessThan(2 * CELL.width);

    dragBy(words.left - 40);

    const { left } = wordsOf(renderer, 0, 'p5');
    expect(Math.abs(inkOnScreen().left - left - DRAWN_AT), 'ink off its words').toBeLessThan(3);
  });

  it("keeps the next section's ink out of the margin beside the page", async () => {
    await open({
      book: makeBook({ count: 4 }),
      attributes: { 'max-inline-size': '240px', 'max-column-count': '1', gap: '0%' },
      at: { index: 0, anchor: 1 },
      drawnOn: [[1, 'p0', 0]],
    });
    const page = contentOf(
      renderer,
      0,
    ).doc.defaultView!.frameElement!.parentElement!.parentElement!.getBoundingClientRect();
    const next = wordsOf(renderer, 1, 'p0');
    expect(next.left, 'the next section starts past the page').toBeGreaterThanOrEqual(page.right);
    expect(next.left, 'in the margin').toBeLessThan(CELL.width);
    expect(inkOnScreen(false).left, 'its ink painted in the margin').toBe(Infinity);
  });

  it('leaves the ink where it is while a stroke is drawn', async () => {
    const { rerender } = await open({
      drawnOn: [
        [0, 'p1'],
        [0, 'p2'],
      ],
    });
    // Drawing turns on in a reader already open.
    h.readerState.viewStates['book-1'].drawingEnabled = true;
    rerender(<HandwritingOverlay bookKey='book-1' gridInsets={INSETS} />);
    await sleep(100);
    const canvas = document.querySelector('canvas')!;
    canvas.setPointerCapture = () => {};
    const pen = (type: string, x: number) =>
      canvas.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          pointerId: 7,
          pointerType: 'pen',
          clientX: x,
          clientY: 400,
          pressure: 0.5,
          buttons: type === 'pointerup' ? 0 : 1,
        }),
      );
    pen('pointerdown', 40);
    await frames(2);
    const before = resolved;
    for (let x = 50; x < 200; x += 10) {
      pen('pointermove', x);
      await frames(1);
    }
    expect(inkOnScreen(false).left, 'the stroke being drawn').toBeLessThan(60);
    expect(resolved - before, 'ink placed again while drawing').toBe(0);
    pen('pointerup', 200);
    await frames(2);
  });
});
