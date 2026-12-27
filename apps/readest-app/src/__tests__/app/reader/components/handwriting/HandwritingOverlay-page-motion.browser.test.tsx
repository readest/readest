import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import '@/styles/globals.css';
import HandwritingOverlay from '@/app/reader/components/handwriting/HandwritingOverlay';
import { createInkAnchoring } from '@/app/reader/utils/inkAnchoring';
import { eventDispatcher } from '@/utils/event';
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
  HandwritingTools: () => null,
  HandwritingActions: () => null,
  insideDrawingBars: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

const CELL = { left: 0, top: 0, width: 400, height: 600 };
/** Pages 100 px wide plus their 48 px margins, beside an outer margin this wide. */
const MARGIN = (CELL.width - 196) / 2;
const NARROW = { 'max-inline-size': '100px', 'max-column-count': '1', gap: '0%' };
const NARROW_VERTICAL = { 'max-block-size': '100px', 'max-column-count': '1', gap: '0%' };
type Beside = 'right edge' | 'right margin' | 'left margin';
/** Where the drawn circle starts, right of the start of its paragraph: on screen through a drag. */
const DRAWN_AT = 200;
const INSETS = { top: 0, right: 0, bottom: 0, left: 0 };

// Without a doctype, as a MOBI without KF8 loads, a section is in quirks mode.
const paragraphs = (chapter: number, count = 40, vertical = false, quirks = false) =>
  `${quirks ? '' : '<!DOCTYPE html>'}<html><head><style>p{margin:0 0 1em}${vertical ? 'html{writing-mode:vertical-rl}' : ''}</style></head><body>` +
  Array.from(
    { length: count },
    (_, i) =>
      `<p id="p${i}">Chapter ${chapter}, paragraph ${i}. ${'lorem ipsum dolor '.repeat(12)}</p>`,
  ).join('') +
  '</body></html>';

const makeBook = ({ count = 40, chunked = false, vertical = false, quirks = false } = {}) => ({
  dir: vertical ? 'rtl' : 'ltr',
  sections: [0, 1, 2].map((chapter) => {
    const html = paragraphs(chapter, count, vertical, quirks);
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

/**
 * Every canvas in the reader, the ones in the paginator's shadow root included,
 * but the one in its outer layer: that shows only beside the pages, so its
 * bitmap holds ink that isn't on screen (see `inkBeside`).
 */
const canvases = (root: ParentNode = document): HTMLCanvasElement[] =>
  [...root.querySelectorAll('*')].flatMap((el) => [
    ...(el instanceof HTMLCanvasElement ? [el] : []),
    ...(el.shadowRoot
      ? canvases(el.shadowRoot).filter((c) => !(el as Partial<Renderer>).outerLayer?.contains(c))
      : []),
  ]);

/** The canvases that paint ink outside the pages: over the reader, and beside the pages. */
const marginCanvases = (renderer: Renderer) => [
  ...document.querySelectorAll('canvas'),
  ...(renderer.outerLayer?.querySelectorAll('canvas') ?? []),
];

/**
 * The left, right and top of the red ink on screen, in window coordinates;
 * with `beside`, only what is left or right of that box; with `within`, only
 * what is inside it.
 */
const inkOnScreen = (from = canvases(), beside?: DOMRect, within?: DOMRect) => {
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  for (const canvas of from) {
    const { width, height } = canvas;
    const box = canvas.getBoundingClientRect();
    if (!width || !height || !box.width) continue;
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, width, height);
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3]! < 128 || data[i]! < 200) continue;
      const x = box.left + (((i / 4) % width) * box.width) / width;
      const y = box.top + (Math.floor(i / 4 / width) * box.height) / height;
      if (x < CELL.left || x > CELL.width || y < CELL.top || y > CELL.height) continue;
      if (beside && x >= beside.left && x < beside.right) continue;
      if (within && (x < within.left || x >= within.right)) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
    }
  }
  return { left, right, top };
};

/** The document holding a paragraph: in a huge section, its chunk. */
const docOf = (renderer: Renderer, index: number, id: string) =>
  renderer.getContents().find((c) => c.index === index && c.doc.getElementById(id))!.doc;

/** The pages' box: outside it, on a screen wider than the pages, is the outer margin. */
const pagesOf = (renderer: Renderer) =>
  renderer
    .getContents()[0]!
    .doc.defaultView!.frameElement!.parentElement!.parentElement!.getBoundingClientRect();

/** Where a paragraph is on screen now. */
const wordsOf = (renderer: Renderer, index: number, id: string) => {
  const doc = docOf(renderer, index, id);
  const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
  const range = doc.createRange();
  range.selectNodeContents(doc.getElementById(id)!);
  const box = range.getClientRects()[0]!;
  return { left: frame.left + box.left, top: frame.top + box.top };
};

/** A page-normalized circle over a first line of words at `left`, `top`, `x` px right of its start. */
const circleAt = (left: number, top: number, x: number) =>
  Array.from({ length: 25 }, (_, k): InkPoint => {
    const angle = (k / 24) * 2 * Math.PI;
    return [
      (left + x + 36 + 36 * Math.cos(angle)) / CELL.width,
      (top + 12 + 18 * Math.sin(angle)) / CELL.height,
    ];
  });

// On a busy machine a frame can be many seconds away, and each test waits for several.
describe('ink while the page moves (#8635)', { timeout: 30000 }, () => {
  let renderer: Renderer;
  /** How many times ink was resolved against its text. */
  let resolved = 0;

  beforeAll(async () => {
    await import('foliate-js/paginator.js');
  }, 30000);

  afterEach(async () => {
    vi.useRealTimers();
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

  /** Ink painted outside the pages, where it is on screen. */
  const inkBeside = () => inkOnScreen(marginCanvases(renderer), pagesOf(renderer));
  /** Ink painted on the pages, where it shows: the views clip what they hold to them. */
  const inkOnPages = () => inkOnScreen(canvases(), undefined, pagesOf(renderer));

  /**
   * Waits until the ink stays where it is. The overlay places it again a frame
   * after a change, and on a busy machine that frame can be seconds away.
   */
  const inkSettled = async () => {
    let before: number;
    do {
      before = resolved;
      await frames(3);
    } while (resolved !== before);
  };

  /** What the paginator does for each touchmove of a swipe. */
  const dragBy = (dx: number) =>
    (renderer as unknown as { scrollBy: (dx: number, dy: number) => void }).scrollBy(dx, 0);

  /**
   * Opens the book and draws a circle over the first line of each `drawnOn`
   * paragraph, `at` px right of its start (DRAWN_AT by default), or centred
   * on the edge of the pages' box or in the outer margin beside it.
   */
  const open = async ({
    scrolled = false,
    drawnOn,
    book = makeBook(),
    attributes = {},
    at = { index: 0, anchor: 0 },
    turns = 0,
    unanchored = false,
  }: {
    scrolled?: boolean;
    drawnOn: [section: number, id: string, at?: number | Beside][];
    book?: ReturnType<typeof makeBook>;
    attributes?: Record<string, string>;
    at?: { index: number; anchor: number };
    /** Pages turned forward from `at` before drawing. */
    turns?: number;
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
    for (let i = 0; i < turns; i++) await renderer.next();
    if (turns) await sleep(300);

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
    const ink = drawnOn.map(([index, id, at = DRAWN_AT], i) => {
      const { left, top } = wordsOf(renderer, index, id);
      const pages = pagesOf(renderer);
      const centre = {
        'right edge': pages.right,
        'right margin': pages.right + MARGIN / 2,
        'left margin': pages.left - MARGIN / 2,
      };
      const circle = circleAt(left, top, typeof at === 'number' ? at : centre[at] - left - 36);
      const stroke = { id: `s${i}`, color: '#ff0000', width: 0.01 };
      if (unanchored) return { ...stroke, points: circle, cfi: `epubcfi(/6/${2 * index + 2}!)` };
      // Paginated, ink binds only to words on the pages shown. Ink for a page
      // not shown is bound as if drawn there: as a scrolled view, which shows
      // every page, binds it.
      const shown = pages.left <= left && left < pages.right;
      const pinner = shown ? view : ({ ...view, renderer: { scrolled: true } } as FoliateView);
      const pinned = createInkAnchoring(pinner, index, CELL, docOf(renderer, index, id))!.pin(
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
    await inkSettled();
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
    const ink = inkOnScreen();

    // The turn also lands on a timer, which pausing it doesn't stop.
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const { moved, release } = hold(() => renderer.next(), 60, 'p1');
    vi.useRealTimers();
    expect(moved, 'the turn is under way').toBeLessThan(-20);
    expect(moved, 'the ink is still on screen').toBeGreaterThan(-DRAWN_AT);
    const trailing = () => Math.abs(inkOnScreen().left - ink.left - moved);
    expect(trailing(), 'how far the ink trails the words').toBeLessThan(2);
    await inkSettled();
    expect(trailing(), 'painted again during the turn').toBeLessThan(2);
    await release();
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
    expect(inkBeside().left, 'ink painted again over the reader').toBe(Infinity);
    // To the last page before the next chunk.
    await renderer.next();
    await inkSettled();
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
    const page = pagesOf(renderer);
    const next = wordsOf(renderer, 1, 'p0');
    expect(next.left, 'the next section starts past the page').toBeGreaterThanOrEqual(page.right);
    expect(next.left, 'in the margin').toBeLessThan(CELL.width);
    expect(inkBeside().left, 'its ink painted in the margin').toBe(Infinity);
  });

  // readest/readest#8644: on a screen wider than the pages, ink drawn beside
  // them in the outer margin stayed on the overlay, outside the pages that
  // move: it trailed a drag, stood still through a turn, and a stroke across
  // the page's edge came apart.
  it('moves ink in the outer margin in the same frame as the finger', async () => {
    await open({ attributes: NARROW, drawnOn: [[0, 'p0', 'right edge']] });
    const pages = pagesOf(renderer);
    expect(pages.right, 'the margin beside the pages').toBeCloseTo(CELL.width - MARGIN, 0);
    const words = wordsOf(renderer, 0, 'p0');
    const inPage = inkOnScreen();
    const beside = inkBeside();
    expect(beside.left, 'the stroke reaches the margin').toBeLessThan(pages.right + 2);

    dragBy(20);

    expect(wordsOf(renderer, 0, 'p0').left - words.left).toBeCloseTo(-20, 0);
    expect(inkOnScreen().left - inPage.left, 'the part on the page').toBeCloseTo(-20, 0);
    expect(inkBeside().right - beside.right, 'the part in the margin').toBeCloseTo(-20, 0);
  });

  /** Starts the page's animation and holds it `at` ms in; returns how far the words moved. */
  const hold = (start: () => Promise<unknown>, at: number, id: string) => {
    const words = wordsOf(renderer, 0, id);
    const turned = start();
    // Held without a frame running, so the ink isn't painted again meanwhile.
    const animations = renderer.shadowRoot!.getAnimations();
    expect(animations.length, 'the turn is animated').toBeGreaterThan(0);
    for (const animation of animations) {
      animation.pause();
      animation.currentTime = at;
    }
    const moved = wordsOf(renderer, 0, id).left - words.left;
    const release = async () => {
      for (const animation of animations) animation.play();
      await turned;
    };
    return { moved, release };
  };

  it('slides ink in the outer margin with the page as it turns', async () => {
    await open({ attributes: NARROW, drawnOn: [[0, 'p0', 'right margin']] });
    const ink = inkBeside();
    expect(ink.left, 'the ink is in the margin').toBeGreaterThan(pagesOf(renderer).right);

    const { moved, release } = hold(() => renderer.next(), 60, 'p0');
    expect(moved, 'the turn is under way').toBeLessThan(-20);
    const trailing = Math.abs(inkBeside().right - ink.right - moved);
    expect(trailing, 'how far the ink trails the page').toBeLessThan(2);
    await release();
  });

  it('brings ink back into the outer margin as a drag settles', async () => {
    await open({ attributes: NARROW, drawnOn: [[0, 'p0', 'right edge']] });
    const ink = inkBeside();
    // Dragged until the drawing is all on the page, and painted again there.
    dragBy(70);
    await inkSettled();
    expect(inkBeside().right, 'nothing in the margin').toBe(-Infinity);

    const snap = (renderer as unknown as { snap: (...args: number[]) => Promise<void> }).snap;
    const { moved, release } = hold(() => snap.call(renderer, 0, 0, 0, 0, 300), 100, 'p0');
    expect(moved, 'the page is settling back').toBeGreaterThan(20);
    const trailing = Math.abs(inkBeside().right - (ink.right - 70 + moved));
    expect(trailing, 'how far the ink trails the page').toBeLessThan(2);
    await release();
  });

  it('slides ink in the outer margin with a vertical page as it turns', async () => {
    await open({
      // Short: past 20000 px of pages the paginator swaps them unanimated.
      book: makeBook({ vertical: true, count: 8 }),
      attributes: NARROW_VERTICAL,
      drawnOn: [[0, 'p0', 'left margin']],
    });
    const ink = inkBeside();
    expect(ink.left, 'the ink is in the margin').toBeLessThan(pagesOf(renderer).left);

    // A vertical-rl page turns forward by sliding off to the right.
    const { moved, release } = hold(() => renderer.next(), 100, 'p0');
    expect(moved, 'the turn is under way').toBeGreaterThan(20);
    const trailing = Math.abs(inkBeside().left - ink.left - moved);
    expect(trailing, 'how far the ink trails the page').toBeLessThan(2);
    await release();
  });

  // readest/readest#8971: in the section's own coordinates, the outer margin
  // beside a page is where the next page (or the one before) lies, so after a
  // turn ink drawn there showed over that page's first words, and the part of
  // it on its own page showed in the margin beside the new page.
  // A section in quirks mode measures one page as its root, not the frame
  // holding them all (#8982).
  it.each([
    ['', false],
    [' in a section in quirks mode (#8982)', true],
  ])('leaves ink drawn beside a page off the next page%s', async (_, quirks) => {
    await open({
      attributes: NARROW,
      book: makeBook({ quirks }),
      drawnOn: [[0, 'p0', 'right edge']],
    });
    const doc = docOf(renderer, 0, 'p0');
    expect(doc.compatMode, 'the section mode').toBe(quirks ? 'BackCompat' : 'CSS1Compat');
    const pages = pagesOf(renderer);
    const onPage = inkOnPages();
    const beside = inkBeside();
    expect(onPage.right, 'the stroke is on the page').toBeGreaterThan(pages.right - 10);
    expect(beside.left, 'and beside it').toBeLessThan(pages.right + 2);

    await renderer.next();
    await inkSettled();
    expect(inkOnPages().left, 'ink on the next page').toBe(Infinity);
    expect(inkBeside().left, 'ink beside the next page').toBe(Infinity);
    const tap = { bookKey: 'book-1', windowX: pages.left + 20, windowY: onPage.top + 10 };
    expect(eventDispatcher.dispatchSync('iframe-single-click', tap), 'a tap there').toBe(false);

    await renderer.prev();
    await inkSettled();
    expect(inkOnPages().right, 'back on its page').toBeCloseTo(onPage.right, 0);
    expect(inkBeside().right, 'back beside it').toBeCloseTo(beside.right, 0);
  });

  it('leaves ink drawn beside a page off the page before', async () => {
    await open({ attributes: NARROW, turns: 1, drawnOn: [[0, 'p2', 'left margin']] });
    const pages = pagesOf(renderer);
    const words = wordsOf(renderer, 0, 'p2');
    expect(words.left, 'the drawing is on this page').toBeGreaterThan(pages.left);
    expect(words.left).toBeLessThan(pages.right);
    const beside = inkBeside();
    expect(beside.right, 'ink shown').toBeGreaterThan(0);
    expect(beside.right, 'in the margin').toBeLessThan(pages.left);

    await renderer.prev();
    await inkSettled();
    expect(inkOnPages().left, 'ink on the page before').toBe(Infinity);
    expect(inkBeside().left, 'ink beside it').toBe(Infinity);
  });

  it("doesn't join a stroke to a burst's anchor on the page before", async () => {
    await open({ attributes: NARROW, drawnOn: [[0, 'p0', 0]] });
    const burst = (h.book.config.booknotes[0] as BookNote).ink!;
    // A note in the margin, written within the burst after a turn.
    await renderer.next();
    await inkSettled();
    const { left, top } = wordsOf(renderer, 0, 'p2');
    const beside = pagesOf(renderer).right + MARGIN / 2 - left - 36;
    const anchoring = createInkAnchoring(
      h.readerState.getView() as FoliateView,
      0,
      CELL,
      docOf(renderer, 0, 'p2'),
    )!;
    const pinned = anchoring.pin(circleAt(left, top, beside), burst, new Set(['s0']))!;
    expect(anchoring.screenOf(pinned)?.shown, 'bound to the page it is on').toBe(true);
  });

  it('keeps a stroke across the gutter of two pages whole', async () => {
    await open({
      attributes: { 'max-inline-size': '60px', 'max-column-count': '2', gap: '0%' },
      // Over the end of the first line on the left page, and past the gutter.
      drawnOn: [[0, 'p0', 50]],
    });
    const pages = pagesOf(renderer);
    const gutter = pages.left + pages.width / 2;
    expect(wordsOf(renderer, 0, 'p0').left, 'the drawing is on the left page').toBeLessThan(gutter);
    const ink = inkOnPages();
    expect(ink.left, 'on the left page').toBeLessThan(gutter - 20);
    expect(ink.right, 'and the right one').toBeGreaterThan(gutter + 10);
  });

  // The text is laid out again and a page now ends inside what was marked.
  it.each([
    ['an underline', 'flow'],
    ['an arrow', 'link'],
    ['a bracket', 'spanL'],
    ['a bracket on the right', 'spanR'],
  ] as const)('shows %s that goes on over the page on both pages', async (_, shape) => {
    const { rerender } = await open({ attributes: NARROW, drawnOn: [] });
    const view = h.readerState.getView() as FoliateView;
    const doc = docOf(renderer, 0, 'p0');
    const text = (id: string) => doc.getElementById(id)!.firstChild!;
    const pages = pagesOf(renderer);
    const next = ['p1', 'p2', 'p3'].find((id) => wordsOf(renderer, 0, id).left > pages.right)!;
    const from = wordsOf(renderer, 0, 'p0');
    const to = wordsOf(renderer, 0, next);
    const [start, end] = [doc.createRange(), doc.createRange()];
    start.setStart(text('p0'), 0);
    start.setEnd(text('p0'), 1);
    end.setStart(text(next), 0);
    end.setEnd(text(next), 1);
    const all = start.cloneRange();
    all.setEnd(text(next), 7);
    const { height } = start.getBoundingClientRect();
    const across: [InkPoint, InkPoint] = [
      [0.5, 0.5],
      [0.5 + (to.left - from.left) / height, 0.5 + (to.top - from.top) / height],
    ];
    const stroke =
      shape !== 'link'
        ? {
            anchor: view.getCFI(0, all),
            points: {
              flow: Array.from({ length: 400 }, (_, i) => [i / 399, 1]),
              spanL: [0.5, -0.4, -0.4, 0.5].map((x, i) => [x, i < 2 ? 0 : 1]),
              spanR: [-0.5, 0.4, 0.4, -0.5].map((x, i) => [x, i < 2 ? 0 : 1]),
            }[shape],
          }
        : {
            anchor: view.getCFI(0, start),
            to: { anchor: view.getCFI(0, end), at: [0.5, 0.5], ends: across },
            points: across,
          };
    h.book.config = {
      booknotes: [
        {
          id: 'ink-0',
          type: 'ink',
          cfi: stroke.anchor,
          ink: [{ id: 's0', color: '#ff0000', width: 0.01, shape, ...stroke }],
          updatedAt: 1,
        },
      ] as unknown as BookNote[],
    };
    rerender(<HandwritingOverlay bookKey='book-1' gridInsets={INSETS} />);
    await inkSettled();
    // The text is 148 px wide, and the last line on the next page much shorter.
    const right = shape === 'spanR' ? 148 : 0;
    const before = inkOnPages();
    expect(before.left, 'on the page it starts on').toBeLessThan(from.left + right + 12);
    expect(before.top, 'from its first line').toBeLessThan(from.top + height);

    await renderer.next();
    await inkSettled();
    const { left } = wordsOf(renderer, 0, next);
    expect(left, 'its other end is on this page').toBeLessThan(pages.right);
    const ink = inkOnPages();
    expect(ink.left, 'and on this one').toBeLessThan(left + right + 12);
    expect(ink.right, 'up to where it ends').toBeGreaterThan(left + right);
  });

  it('keeps a bracket clear of the longer lines on the next page', async () => {
    const { rerender } = await open({ attributes: NARROW, drawnOn: [] });
    const view = h.readerState.getView() as FoliateView;
    const doc = docOf(renderer, 0, 'p0');
    const pages = pagesOf(renderer);
    const range = doc.createRange();
    const linesOf = (from: Text, start: number, to: Text, end: number) => {
      range.setStart(from, start);
      range.setEnd(to, end);
      const { left } = doc.defaultView!.frameElement!.getBoundingClientRect();
      return [...range.getClientRects()].map((box) => ({
        left: left + box.left,
        width: box.width,
        top: box.top,
      }));
    };
    // The page ends with a paragraph, whose last line is now one word.
    const [last, next] = ['p1', 'p2'].map((id) => doc.getElementById(id)!.firstChild as Text);
    const topAt = (i: number) => linesOf(last!, i, last!, i + 1)[0]!.top;
    let start = last!.data.trimEnd().length - 1;
    while (topAt(start - 1) === topAt(start)) start--;
    last!.data = last!.data.slice(0, last!.data.indexOf(' ', start));

    const [first, ...others] = linesOf(last!, start, next!, 70);
    expect(first!.left, 'it starts on this page').toBeLessThan(pages.right);
    others.forEach(({ left }) => expect(left, 'and goes on').toBeGreaterThan(pages.right));
    const longest = Math.max(...others.map(({ width }) => width));
    expect(first!.width, 'after a short line').toBeLessThan(longest / 2);
    h.book.config = {
      booknotes: [
        {
          id: 'ink-0',
          type: 'ink',
          cfi: view.getCFI(0, range),
          ink: [
            {
              id: 's0',
              color: '#ff0000',
              width: 0.01,
              shape: 'spanR',
              anchor: view.getCFI(0, range),
              points: [-0.5, 0.4, 0.4, -0.5].map((x, i) => [x, i < 2 ? 0 : 1]),
            },
          ],
          updatedAt: 1,
        },
      ] as unknown as BookNote[],
    };
    rerender(<HandwritingOverlay bookKey='book-1' gridInsets={INSETS} />);
    await inkSettled();
    const here = inkOnPages().right - first!.left;

    await renderer.next();
    await inkSettled();
    const there = inkOnPages().right - wordsOf(renderer, 0, 'p2').left;
    expect(there, 'beside the longest line').toBeGreaterThan(longest);
    expect(there, 'and close to it').toBeLessThan(longest + 16);
    expect(Math.abs(here - there), 'as far out on the page before').toBeLessThan(1);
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
    await inkSettled();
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
    expect(inkOnScreen(marginCanvases(renderer)).left, 'the stroke being drawn').toBeLessThan(60);
    expect(resolved - before, 'ink placed again while drawing').toBe(0);
    pen('pointerup', 200);
    await frames(2);
  });
});
