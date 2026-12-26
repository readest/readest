import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Renderer } from '@/types/view';

// A page turn scrolls the container and relocates right away (#scrollTo ->
// #afterScroll). The container's scroll event then reached the debounced
// listener, which ran #afterScroll('container-scroll') again 250 ms later at
// the same position: a second visible-range walk, CFI and relocate per turn,
// and a second progress commit in the host. A scroll the paginator didn't
// make (native scrolling, a clamp after reflow) must still relocate, and so
// must a turn whose page reflowed before that listener ran.

const makeHtml = (writingMode: string) => `<!doctype html><html><head><style>
  html { writing-mode: ${writingMode}; } html, body { margin: 0; }
  p { margin: 0 0 24px; line-height: 24px; }
</style></head><body>${Array.from(
  { length: 200 },
  (_, i) => `<p>Paragraph ${i + 1} of the only chapter, long enough to fill a line.</p>`,
).join('')}</body></html>`;

const makeBook = (dir: string, writingMode: string) => {
  const html = makeHtml(writingMode);
  const src = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  return {
    dir,
    sections: [{ id: 'ch1', linear: 'yes', size: html.length, load: async () => src }],
  };
};

// A section of `columns` columns, one block each. Each block fills a column:
// a forced break in a two-column spread would start the next spread.
const makeColumns = (name: string, columns: number) => {
  const html = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><style>body { font: 16px/1.5 serif; }
div { height: calc(var(--available-height) * 1px); }</style></head>
<body>${Array.from({ length: columns }, (_, i) => `<div>${name} column ${i}</div>`).join('')}</body></html>`;
  const src = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
  return { id: name, linear: 'yes', size: html.length, load: async () => src };
};

type Book = ReturnType<typeof makeBook>;
type RelocateDetail = { reason: string; fraction: number; index: number; range: Range };
type Paginator = Renderer & { scrollProp: 'scrollLeft' | 'scrollTop' };

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const cases = [
  { name: 'left to right', dir: 'ltr', writingMode: 'horizontal-tb', step: 1 },
  { name: 'right to left', dir: 'rtl', writingMode: 'horizontal-tb', step: -1 },
  // one column: a landscape spread lays vertical pages side by side instead
  { name: 'vertical', dir: 'ltr', writingMode: 'vertical-rl', step: 1, columns: 1 },
];

describe('Paginator page turn', () => {
  let paginator: Paginator;
  let relocates: RelocateDetail[];

  beforeAll(async () => {
    await import('foliate-js/paginator.js');
  }, 30000);

  const open = async (book: Book, columns = 2) => {
    paginator = document.createElement('foliate-paginator') as Paginator;
    paginator.setAttribute('max-column-count', String(columns));
    Object.assign(paginator.style, {
      width: '800px',
      height: '600px',
      position: 'absolute',
      left: '0',
      top: '0',
    });
    document.body.appendChild(paginator);
    paginator.open(book as unknown as Parameters<Renderer['open']>[0]);
    await paginator.goTo({ index: 0, anchor: 0 });
    // past the debounced scroll of the opening navigation
    await wait(600);
    relocates = [];
    paginator.addEventListener('relocate', (e) => {
      relocates.push((e as CustomEvent<RelocateDetail>).detail);
    });
  };

  afterEach(() => {
    vi.useRealTimers();
    paginator?.destroy();
    paginator?.remove();
  });

  it.each(cases)('relocates once per turn ($name)', async ({ dir, writingMode, columns }) => {
    await open(makeBook(dir, writingMode), columns);
    await paginator.next();
    await wait(600);
    expect(relocates.map((d) => d.reason)).toEqual(['page']);

    await paginator.next();
    await wait(600);
    expect(relocates.map((d) => d.reason)).toEqual(['page', 'page']);
  });

  // The visible range, its CFI and the host's relocate handlers change nothing
  // on the turned page: it is shown first, and next() resolves once it relocated.
  it.each(cases)('shows the turned page before relocating ($name)', async ({
    dir,
    writingMode,
    step,
  }) => {
    await open(makeBook(dir, writingMode));
    const before = paginator.containerPosition;
    const turned = paginator.next();
    expect(paginator.containerPosition).toBe(before + step * paginator.size);
    expect(relocates).toEqual([]);
    await turned;
    expect(relocates.map((d) => d.reason)).toEqual(['page']);
  });

  it.each(cases)('still relocates on a scroll the paginator did not make ($name)', async ({
    dir,
    writingMode,
    step,
    columns,
  }) => {
    await open(makeBook(dir, writingMode), columns);
    await paginator.next();
    await wait(600);
    const container = paginator.shadowRoot!.getElementById('container')!;
    const turned = relocates[0]!.fraction;
    container[paginator.scrollProp] += step * paginator.size;
    await wait(600);
    expect(relocates.map((d) => d.reason)).toEqual(['page', 'container-scroll']);
    expect(relocates[1]!.fraction).toBeGreaterThan(turned);
  });

  it.each([
    { grown: 'the turned section', index: 1 },
    { grown: 'the section before it', index: 0 },
  ])('relocates again when $grown grows while the next section loads', async ({ index }) => {
    // Two columns a page: ch1 is 2 pages, ch2 4. Entering ch2 starts preloading
    // ch3, whose load never finishes, so the preload is still running when
    // the next turn's page reflows. A view that grows while sections preload
    // is not re-anchored, nor is a view before the turned one.
    await open({
      dir: 'ltr',
      sections: [
        makeColumns('ch1', 4),
        makeColumns('ch2', 8),
        { id: 'ch3', linear: 'yes', size: 100, load: () => new Promise<string>(() => {}) },
      ],
    } as unknown as Book);
    expect(paginator.columnCount).toBe(2);
    await paginator.next();
    await paginator.next();
    await wait(600);
    expect(relocates.at(-1)!.index).toBe(1);
    relocates = [];

    // The clock stands still until the page is laid out again: on a busy machine
    // the listener could run before that. A turn still yields with setTimeout(0).
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const until = async (done: () => boolean) => {
      while (!done()) {
        await new Promise(requestAnimationFrame);
        vi.advanceTimersByTime(0);
      }
    };
    let shown = false;
    void paginator.next().then(() => (shown = true));
    await until(() => shown);
    const turned = relocates[0]!.range.startContainer.textContent;
    const doc = paginator.getContents().find((c) => c.index === index)!.doc;
    const frame = doc.defaultView!.frameElement!;
    const width = frame.clientWidth;
    const extra = doc.createElement('div');
    extra.textContent = 'inserted column';
    doc.body.prepend(extra);
    doc.body.children[1]!.setAttribute('style', 'break-before: column');
    await until(() => frame.clientWidth !== width);
    vi.advanceTimersByTime(250);
    vi.useRealTimers();
    await expect.poll(() => relocates.map((d) => d.reason)).toEqual(['page', 'container-scroll']);
    expect(relocates[1]!.range.startContainer.textContent).not.toBe(turned);
  });
});
