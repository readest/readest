import * as CFI from 'foliate-js/epubcfi.js';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';

// readest#9125: in scrolled mode, a book closed at its very start reopened with
// its first line cut off. The paginator counts text within the top margin as
// scrolled past, so at the start of a section it saved the place of a later
// line, and reopening there scrolled the lines before it away.

// Readest's default top and bottom margins (marginTopPx, marginBottomPx).
const MARGIN = 44;
const LONG = '排版锚点验证行首内容'.repeat(80);
const FILL = '<p>More of the text goes on here.</p>'.repeat(60);
const HIDDEN = '<div style="display:none"><p>HIDDEN</p></div>';

const page = (body: string) =>
  `<!doctype html><html><head><style>html,body{margin:0}h1,p{margin:0;font-size:16px;line-height:24px}h1+p{margin-top:40px}</style></head><body>${body}</body></html>`;
// A one-line title ends within the margin and the text after it starts below.
const titled = (n: number) => page(`<h1 id="first">Chapter ${n}</h1><p>${LONG}</p>${FILL}`);

type Relocate = { range: Range; index: number };

let paginator: Renderer;
let relocated: Relocate;
const urls: string[] = [];
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const container = () => paginator.shadowRoot!.getElementById('container')!;
const docOf = (index: number) => paginator.getContents().find((c) => c.index === index)!.doc!;

const close = () => {
  paginator?.destroy();
  paginator?.remove();
  for (const url of urls.splice(0)) URL.revokeObjectURL(url);
};

const open = (chapters: string[], continuous = true) => {
  paginator = document.createElement('foliate-paginator') as Renderer;
  Object.assign(paginator.style, {
    width: '800px',
    height: '600px',
    position: 'absolute',
    top: '0',
    left: '0',
  });
  for (const side of ['top', 'right', 'bottom', 'left'])
    paginator.setAttribute(`margin-${side}`, `${MARGIN}px`);
  paginator.setAttribute('flow', 'scrolled');
  if (!continuous) paginator.setAttribute('no-continuous-scroll', '');
  paginator.addEventListener('relocate', (e) => {
    relocated = (e as CustomEvent<Relocate>).detail;
  });
  document.body.append(paginator);
  const sections = chapters.map((html, i) => {
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    urls.push(url);
    return { id: `c${i}`, linear: 'yes', size: html.length, load: async () => url };
  });
  paginator.open({ dir: 'ltr', sections } as unknown as BookDoc);
};

// Let the fill finish: the loaded sections and the scroll offset stop changing.
const settle = async () => {
  let last = '';
  for (let stable = 0, start = Date.now(); stable < 4; await pause(80)) {
    if (Date.now() - start > 10000) throw new Error(`never settled: ${last}`);
    const loaded = paginator.getContents().map((c) => c.index);
    const now = `${loaded.join()}@${container().scrollTop}`;
    stable = now === last ? stable + 1 : 0;
    last = now;
  }
};

// Scroll as a reader does and wait for the place reported there: the paginator
// reports it a while after the scrolling stops.
const scrollTo = (top: number) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no relocate at ${top}`)), 5000);
    paginator.addEventListener(
      'relocate',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    container().scrollTop = top;
  });

// How far the section's first line is below the top of the viewport.
const firstLineTop = (index: number) => {
  const first = docOf(index).getElementById('first')!;
  const frame = first.ownerDocument.defaultView!.frameElement!;
  return (
    frame.getBoundingClientRect().top +
    first.getBoundingClientRect().top -
    container().getBoundingClientRect().top
  );
};

// Close the book and open it again at the place it saved, as Readest does.
const reopen = async (chapters: string[], continuous = true) => {
  const { range, index } = relocated;
  const cfi = CFI.fromRange(range);
  close();
  open(chapters, continuous);
  await paginator.goTo({ index, anchor: (doc) => CFI.toRange(doc, CFI.parse(cfi)) });
  await settle();
};

describe('Scrolled mode: the place saved at the start of a section', () => {
  beforeAll(async () => {
    await import('foliate-js/paginator.js');
  });
  afterEach(close);

  it.each([
    ['a one-line title', titled(1)],
    ['a long paragraph', page(`<p id="first">${LONG}</p>${FILL}`)],
    ['a hidden element', page(`${HIDDEN}<h1 id="first">Title</h1><p>${LONG}</p>${FILL}${HIDDEN}`)],
  ])('reopens a book that starts with %s at its very start', async (_, html) => {
    open([html]);
    await paginator.goTo({ index: 0 });
    await settle();
    // Read on and scroll back up to the start.
    await scrollTo(900);
    await scrollTo(0);

    const first = docOf(0).getElementById('first')!;
    expect(first.contains(relocated.range.startContainer), 'saved on the first line').toBe(true);
    expect(relocated.range.startOffset).toBe(0);
    expect(relocated.range.toString()).not.toContain('HIDDEN');

    await reopen([html]);
    expect(firstLineTop(0), 'the first line is not cut off').toBeGreaterThanOrEqual(0);
    expect(container().scrollTop).toBe(0);
  });

  it.each([
    ['continuous', true],
    ['one chapter at a time', false],
  ])('reopens a chapter opened at its start with the title in view (%s)', async (_, continuous) => {
    const chapters = [titled(1), titled(2), titled(3)];
    open(chapters, continuous);
    await paginator.goTo({ index: 1 });
    await settle();
    expect(Math.abs(firstLineTop(1))).toBeLessThan(1);

    await reopen(chapters, continuous);
    expect(relocated.index).toBe(1);
    expect(firstLineTop(1), 'the title is not cut off').toBeGreaterThanOrEqual(0);
  });

  it('focuses the title of a chapter opened at its start', async () => {
    open([titled(1), titled(2), titled(3)]);
    await paginator.goTo({ index: 1, focus: true });
    await settle();
    expect(docOf(1).activeElement?.id).toBe('first');
  });

  it('still saves the first line below the margin further into a section', async () => {
    open([titled(1)]);
    await paginator.goTo({ index: 0 });
    await settle();
    await scrollTo(500);
    const { startContainer, startOffset } = relocated.range;
    const line = startContainer.ownerDocument!.createRange();
    line.setStart(startContainer, startOffset);
    line.setEnd(startContainer, startOffset + 1);
    const below = line.getBoundingClientRect().top - 500 - MARGIN;
    expect(below).toBeGreaterThan(0);
    expect(below).toBeLessThanOrEqual(24);
  });
});
