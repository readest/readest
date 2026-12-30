import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Renderer } from '@/types/view';

// A place reopens as the start of a two-page spread, where it was saved from. The reader's own
// fonts can come in after that. One that moved the place by a column left it on the second page
// of its spread, and the start of the first was saved as the new place: the book went back a
// page each time it was opened.

const fontUrl = new URL('../../../public/fonts/InterVariable.woff2', import.meta.url).href;
const PAGE = 500;

let paginator: Renderer;
let urls: string[] = [];
let shown: { index: number; range: Range };

beforeAll(async () => {
  await import('foliate-js/paginator.js');
});

const close = () => {
  paginator.destroy();
  paginator.remove();
  for (const url of urls) URL.revokeObjectURL(url);
  urls = [];
};
afterEach(close);

const frames = async (count: number) => {
  for (let i = 0; i < count; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
};

const TEXT = 'It was a bright cold day in April, and the clocks were striking thirteen. ';

const makeSection = (repeats: number, dir: string) => {
  const css = 'p { font: 16px/24px Late, monospace; margin: 0; orphans: 1; widows: 1 }';
  const html = `<!doctype html><html dir="${dir}"><style>${css}</style><p>${TEXT.repeat(repeats)}</p>`;
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  urls.push(url);
  return { linear: 'yes', size: repeats, load: () => url as string | Promise<string> };
};

const textOf = (doc: Document) => doc.querySelector('p')!.firstChild!;

/** Opens the second section at a place in its text; `before` holds back the first one. */
const open = async (dir: string, at: number, before?: Promise<void>) => {
  paginator = document.createElement('foliate-paginator') as Renderer;
  Object.assign(paginator.style, { width: `${2 * PAGE}px`, height: '600px', display: 'block' });
  document.body.append(paginator);
  paginator.addEventListener('relocate', (e) => {
    shown = (e as CustomEvent<typeof shown>).detail;
  });
  paginator.setAttribute('max-inline-size', '720px');
  paginator.setAttribute('max-column-count', '2');
  const sections = [makeSection(20, dir), makeSection(120, dir)];
  const first = sections[0]!.load();
  if (before) sections[0]!.load = () => before.then(() => first);
  paginator.open({ dir, sections } as unknown as Parameters<Renderer['open']>[0]);
  await paginator.goTo({
    index: 1,
    anchor: (doc: Document) => {
      const range = doc.createRange();
      range.setStart(textOf(doc), at);
      range.setEnd(textOf(doc), at + 400);
      return range;
    },
  } as Parameters<Renderer['goTo']>[0]);
  await frames(6);
  expect(paginator.columnCount).toBe(2);
};

const docs = () => paginator.getContents().map(({ doc }) => doc);
// Its frame is blank at first, and a font asked for there never comes
const firstIsIn = () =>
  vi.waitFor(() => expect(docs().filter((doc) => doc.querySelector('p'))).toHaveLength(2), {
    timeout: 5000,
  });

/** As the reader does it: a stylesheet put into each section once that is laid out. */
const fontComesIn = async () => {
  await Promise.all(
    docs().map(async (doc) => {
      if (doc.querySelector('style.late')) return;
      const style = doc.createElement('style');
      style.className = 'late';
      style.textContent = `@font-face { font-family: Late; src: url(${fontUrl}); size-adjust: 160% }`;
      doc.head.append(style);
      await doc.fonts.load('16px Late');
      await doc.fonts.ready;
    }),
  );
  await frames(10);
};

/** Where the pages of the section start with the font in, as places in its text. */
const pageStarts = async (dir: string) => {
  await open(dir, 0);
  await firstIsIn();
  await fontComesIn();
  const doc = docs().at(-1)!;
  const range = doc.createRange();
  const text = textOf(doc).textContent!;
  const pageAt = (at: number) => {
    range.setStart(textOf(doc), at);
    range.setEnd(textOf(doc), at + 1);
    const { left, right } = range.getBoundingClientRect();
    const width = doc.defaultView!.innerWidth;
    return Math.floor((dir === 'rtl' ? width - right : left) / PAGE);
  };
  const first = pageAt(0);
  const starts = [0];
  // A space can hang past the end of its line: only words start a page
  for (let i = 1; i < text.length; i++)
    if (text[i - 1] === ' ' && text[i] !== ' ' && pageAt(i) - first === starts.length)
      starts.push(i);
  close();
  return starts;
};

describe.each(['ltr', 'rtl'])('a font that comes in after a place is reopened (%s)', (dir) => {
  it.each([
    ['after the section before', false],
    ['before the section before', true],
  ])('leaves the spread starting at the place, %s', async (_, held) => {
    const starts = await pageStarts(dir);
    expect(starts.length).toBeGreaterThan(8);
    // How far from the place its spread starts, in characters: a page has some 780, and a
    // line fewer than 40
    const off: number[] = [];
    for (const place of starts.slice(1, 6)) {
      let release = () => {};
      await open(dir, place, held ? new Promise((resolve) => (release = resolve)) : undefined);
      if (!held) await firstIsIn();
      await fontComesIn();
      release();
      await firstIsIn();
      await fontComesIn();
      expect(shown.index).toBe(1);
      off.push(Math.abs(shown.range.startOffset - place));
      close();
    }
    expect(Math.max(...off), `characters off: ${off}`).toBeLessThan(40);
  });

  it('leaves a page turned to since where it is', async () => {
    const place = (await pageStarts(dir))[3]!;
    await open(dir, place);
    await firstIsIn();
    await paginator.next();
    await frames(6);
    const { startOffset } = shown.range;
    expect(startOffset).toBeGreaterThan(place);
    await fontComesIn();
    expect(shown.range.startOffset).toBeLessThanOrEqual(startOffset);
    expect(shown.range.endOffset).toBeGreaterThan(startOffset);
  });
});
