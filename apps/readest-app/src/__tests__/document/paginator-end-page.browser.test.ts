import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';

// The page after the book's last one, where the reader finishes the book
// (#9643). It is a page of its own when paginated and follows the text when
// scrolled, and the reading position stays on the last page of the text.

const makeSection = (name: string, columns: number, writingMode = 'horizontal-tb') => {
  const blocks = Array.from(
    { length: columns },
    (_, i) =>
      `<div id="${name}-${i}"${i ? ' style="break-before: column"' : ''}>${name} column ${i}</div>`,
  ).join('\n');
  const html = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><style>html { writing-mode: ${writingMode}; } body { font: 16px/1.5 serif; }</style></head>
  <body>${blocks}</body>
</html>`;
  const src = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
  return { load: () => src, unload: () => {}, size: html.length };
};

type Book = { dir?: string; sections: ReturnType<typeof makeSection>[] };
type Relocation = { reason: string; index: number; fraction: number; range: Range };

const frames = (n = 2) =>
  new Promise<void>((resolve) => {
    const step = (left: number) => (left ? requestAnimationFrame(() => step(left - 1)) : resolve());
    step(n);
  });
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let paginator: Renderer | null = null;
let finish: HTMLButtonElement;
let relocations: Relocation[] = [];

beforeAll(async () => {
  await import('foliate-js/paginator.js');
}, 30000);

afterEach(async () => {
  await frames();
  paginator?.destroy();
  paginator?.remove();
  paginator = null;
});

const open = async (
  book: Book,
  { width = 600, attributes = {}, endPage = true, index = 0 } = {} as {
    width?: number;
    attributes?: Record<string, string>;
    endPage?: boolean;
    index?: number;
  },
) => {
  const el = document.createElement('foliate-paginator') as Renderer;
  el.style.cssText = `position: absolute; left: 0; top: 0; width: ${width}px; height: 600px`;
  const page = document.createElement('div');
  page.slot = 'end-page';
  finish = document.createElement('button');
  finish.textContent = 'Finish';
  finish.style.cssText = 'display: block; margin: 100px auto; height: 40px';
  page.append(finish);
  el.append(page);
  document.body.append(el);
  paginator = el;
  relocations = [];
  el.addEventListener('relocate', ((event: CustomEvent) => {
    relocations.push(event.detail);
  }) as EventListener);
  if (endPage) el.setAttribute('end-page', '');
  for (const [name, value] of Object.entries({ 'max-inline-size': '720px', ...attributes }))
    el.setAttribute(name, value);
  el.open(book as unknown as BookDoc);
  await el.goTo({ index });
  await pause(100);
  return el;
};

const container = (el: Renderer) => el.shadowRoot!.querySelector('#container') as HTMLElement;

/** Whether an element is wholly within the reader's view. */
const isShown = (el: Renderer, element: Element, frame?: Element | null) => {
  const view = container(el).getBoundingClientRect();
  const at = frame?.getBoundingClientRect() ?? { left: 0, top: 0 };
  const rect = element.getBoundingClientRect();
  if (!rect.width) return false;
  const left = at.left + rect.left;
  const top = at.top + rect.top;
  return (
    left >= view.left - 1 &&
    left + Math.min(rect.width, 1) <= view.right + 1 &&
    top >= view.top - 1 &&
    top + rect.height <= view.bottom + 1
  );
};
const isTextShown = (el: Renderer, id: string) =>
  el.getContents().some(({ doc }) => {
    const node = doc.getElementById(id);
    return !!node && isShown(el, node, doc.defaultView!.frameElement);
  });

const turn = async (el: Renderer, forward = true) => {
  await (forward ? el.next() : el.prev());
  await pause(60);
};

const layouts: [string, Book, Parameters<typeof open>[1]][] = [
  ['one column', { sections: [makeSection('a', 2), makeSection('b', 2)] }, {}],
  [
    'one column, animated',
    { sections: [makeSection('a', 2), makeSection('b', 2)] },
    { attributes: { animated: '' } },
  ],
  [
    'two columns ending on the left one',
    { sections: [makeSection('a', 2), makeSection('b', 2)] },
    { width: 1000, attributes: { 'max-column-count': '2' } },
  ],
  ['right to left', { dir: 'rtl', sections: [makeSection('a', 2), makeSection('b', 2)] }, {}],
  [
    'vertical',
    {
      dir: 'rtl',
      sections: [makeSection('a', 2, 'vertical-rl'), makeSection('b', 2, 'vertical-rl')],
    },
    {},
  ],
];

describe('paginator end page (browser)', () => {
  it.each(layouts)('follows the last page of the book: %s', async (_name, book, options) => {
    const el = await open(book, options);
    for (let turns = 0; turns < 10 && !isTextShown(el, 'b-1'); turns++) await turn(el);
    expect(isTextShown(el, 'b-1')).toBe(true);
    expect(isShown(el, finish)).toBe(false);
    expect(el.atEnd).toBe(false);
    expect(el.atLastPage).toBe(true);
    const page = el.page;
    const last = relocations.at(-1)!;

    await turn(el);
    await pause(400);
    expect(isShown(el, finish)).toBe(true);
    expect(isTextShown(el, 'b-1')).toBe(false);
    expect(el.atEnd).toBe(true);
    expect(el.atLastPage).toBe(true);
    // The reading position is still that of the last page.
    expect(el.page).toBe(page);
    expect(relocations.at(-1)).toMatchObject({ index: last.index, fraction: last.fraction });
    expect(relocations.at(-1)!.range).toBe(last.range);

    // Nothing comes after it, and a turn back is the last page again.
    await turn(el);
    expect(isShown(el, finish)).toBe(true);
    await turn(el, false);
    await pause(400);
    expect(isTextShown(el, 'b-1')).toBe(true);
    expect(isShown(el, finish)).toBe(false);
  });

  it('takes focus and taps only while it is on screen', async () => {
    const el = await open({ sections: [makeSection('a', 1)] });
    finish.focus();
    expect(document.activeElement).not.toBe(finish);
    await turn(el);
    finish.focus();
    expect(document.activeElement).toBe(finish);
    const { left, top } = finish.getBoundingClientRect();
    expect(document.elementFromPoint(left + 5, top + 5)).toBe(finish);
    expect(container(el).scrollLeft).toBe(600);
  });

  it('stays on screen when the reader changes size', async () => {
    const el = await open({ sections: [makeSection('a', 3)] });
    for (let i = 0; i < 3; i++) await turn(el);
    expect(isShown(el, finish)).toBe(true);
    el.style.width = '500px';
    await pause(400);
    expect(isShown(el, finish)).toBe(true);
    await turn(el, false);
    expect(isTextShown(el, 'a-2')).toBe(true);
  });

  it('comes only after the last section, and only when asked for', async () => {
    const sections = Array.from({ length: 12 }, (_, i) => makeSection(`s${i}`, 2));
    const el = await open({ sections });
    expect(finish.getBoundingClientRect().width).toBe(0);
    await el.goTo({ index: 11, anchor: 1 });
    await pause(100);
    await turn(el);
    expect(isShown(el, finish)).toBe(true);
    await el.goTo({ index: 0 });
    await pause(300);
    expect(finish.getBoundingClientRect().width).toBe(0);
  });

  it('is left out without the attribute', async () => {
    const el = await open({ sections: [makeSection('a', 1)] }, { endPage: false });
    expect(el.atEnd).toBe(true);
    await turn(el);
    expect(container(el).scrollLeft).toBe(0);
    expect(finish.getBoundingClientRect().width).toBe(0);
  });

  it.each([
    ['scrolled', {}],
    ['scrolled one section at a time', { 'no-continuous-scroll': '' }],
  ])('follows the text: %s', async (_name, attributes) => {
    const tall = makeSection('b', 1);
    const el = await open(
      { sections: [makeSection('a', 1), tall] },
      { index: 1, attributes: { flow: 'scrolled', ...attributes } },
    );
    const text = el.getContents().at(-1)!.doc;
    text.body.style.height = '1500px';
    await pause(300);
    const strip = container(el);
    const frame = text.defaultView!.frameElement!;
    // It takes the room it needs, right below the text.
    const gap = finish.getBoundingClientRect().top - frame.getBoundingClientRect().bottom;
    expect(gap).toBeGreaterThan(90);
    expect(gap).toBeLessThan(200);
    expect(el.atEnd).toBe(false);
    for (let turns = 0; turns < 10 && !el.atEnd; turns++) await turn(el);
    await pause(400);
    expect(isShown(el, finish)).toBe(true);
    expect(strip.scrollTop + strip.clientHeight).toBeGreaterThan(strip.scrollHeight - 3);
    expect(relocations.at(-1)!.index).toBe(1);
  });
});
