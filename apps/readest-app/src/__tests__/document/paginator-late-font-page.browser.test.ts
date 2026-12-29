import { afterEach, beforeAll, expect, it } from 'vitest';
import type { Renderer } from '@/types/view';

// The reader's own fonts are asked for once a section is laid out, and can come in after a
// book reopened at its place. One that moved the start of the page into the column before,
// and left the section as many pages, kept the book a page early, and saved that page.

const fontUrl = new URL('../../../public/fonts/InterVariable.woff2', import.meta.url).href;

let paginator: Renderer;
let url: string;

beforeAll(async () => {
  await import('foliate-js/paginator.js');
});

const close = () => {
  paginator.destroy();
  paginator.remove();
  URL.revokeObjectURL(url);
};
afterEach(close);

const frames = async (count: number) => {
  for (let i = 0; i < count; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
};

const sectionDoc = () => paginator.getContents()[0]!.doc;

/** The text a page shows, as offsets in the section's one paragraph. */
type Place = { start: number; end: number };
let shown: Place;

const rangeAt =
  ({ start, end }: Place) =>
  (doc: Document) => {
    const range = doc.createRange();
    const text = doc.querySelector('p')!.firstChild!;
    range.setStart(text, start);
    range.setEnd(text, end);
    return range;
  };

const open = async (anchor: unknown) => {
  const text = 'It was a bright cold day in April, and the clocks were striking thirteen. ';
  const css = 'p { font: 16px/24px Late, monospace; margin: 0; orphans: 1; widows: 1 }';
  // Higher than the text in either font, so the section keeps its size.
  const body = `<div style="height: 6000px"><p>${text.repeat(50)}</p></div>`;
  const html = `<!doctype html><style>${css}</style>${body}`;
  url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  paginator = document.createElement('foliate-paginator') as Renderer;
  Object.assign(paginator.style, { width: '500px', height: '600px', display: 'block' });
  document.body.append(paginator);
  paginator.addEventListener('relocate', (e) => {
    const { range } = (e as CustomEvent<{ range: Range }>).detail;
    shown = { start: range.startOffset, end: range.endOffset };
  });
  paginator.setAttribute('max-column-count', '1');
  paginator.open({
    dir: 'ltr',
    sections: [{ id: '0', linear: 'yes', size: 1, load: () => url }],
  } as unknown as Parameters<Renderer['open']>[0]);
  await paginator.goTo({ index: 0, anchor } as Parameters<Renderer['goTo']>[0]);
  await frames(6);
};

/** As the reader does it: a stylesheet put into the section once that is laid out. */
const fontComesIn = async () => {
  const doc = sectionDoc();
  const size = () => doc.body.getBoundingClientRect().toJSON();
  const before = size();
  const style = doc.createElement('style');
  style.textContent = `@font-face { font-family: Late; src: url(${fontUrl}); size-adjust: 200% }`;
  doc.head.append(style);
  await doc.fonts.load('16px Late');
  await doc.fonts.ready;
  await frames(6);
  expect(size()).toEqual(before);
};

/** How many pages after the one on screen the middle of the place is. */
const pagesTo = ({ start, end }: Place) => {
  const middle = Math.round((start + end) / 2);
  const range = rangeAt({ start: middle, end: middle + 1 })(sectionDoc());
  const frame = sectionDoc().defaultView!.frameElement!.getBoundingClientRect();
  const x = frame.left + range.getBoundingClientRect().left;
  return Math.floor((x - paginator.getBoundingClientRect().left) / 500);
};

/** What the third page shows once the font is in. */
const savedPlace = async () => {
  await open(0);
  await fontComesIn();
  await paginator.next();
  await frames(6);
  await paginator.next();
  await frames(6);
  const place = shown;
  expect(pagesTo(place)).toBe(0);
  close();
  return place;
};

it('goes to the page of its place when a late font moves it there', async () => {
  const place = await savedPlace();
  await open(rangeAt(place));

  await fontComesIn();
  expect(pagesTo(place)).toBe(0);
  expect(shown).toEqual(place);
});

it('stays on a page turned to since', async () => {
  const place = await savedPlace();
  await open(rangeAt(place));
  const reopenedAt = paginator.containerPosition;
  await paginator.next();
  await frames(6);
  const position = paginator.containerPosition;
  expect(position).toBe(reopenedAt + 500);

  await fontComesIn();
  expect(paginator.containerPosition).toBe(position);
});
