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

type Place = { node: number; offset: number };
type Relocate = { reason: string; range: Range };
let relocates: Relocate[];

const open = async (anchor: unknown) => {
  const text = 'It was a bright cold day in April, and the clocks were striking thirteen. ';
  const lines = Array.from({ length: 12 }, () => `<p>${text.repeat(6)}</p>`).join('');
  // The last page holds the same line in either font, so the section keeps its size.
  const end = '<p style="break-before: column; font-family: monospace">The end.</p>';
  const css = 'p { font: 16px/24px Late, monospace; margin: 0; orphans: 1; widows: 1 }';
  const html = `<!doctype html><style>${css}</style>${lines}${end}`;
  url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  paginator = document.createElement('foliate-paginator') as Renderer;
  Object.assign(paginator.style, { width: '500px', height: '600px', display: 'block' });
  document.body.append(paginator);
  relocates = [];
  paginator.addEventListener('relocate', (e) => relocates.push((e as CustomEvent).detail));
  paginator.setAttribute('max-column-count', '1');
  paginator.open({
    dir: 'ltr',
    sections: [{ id: '0', linear: 'yes', size: 1, load: () => url }],
  } as unknown as Parameters<Renderer['open']>[0]);
  await paginator.goTo({ index: 0, anchor } as Parameters<Renderer['goTo']>[0]);
  await frames(6);
};

const fontComesIn = async () => {
  const doc = sectionDoc();
  const { FontFace } = doc.defaultView as Window & typeof globalThis;
  const wider = { sizeAdjust: '150%' } as FontFaceDescriptors;
  const size = () => doc.body.getBoundingClientRect().toJSON();
  const before = size();
  const font = new FontFace('Late', `url(${fontUrl})`, wider);
  doc.fonts.add(font);
  await font.load();
  await doc.fonts.ready;
  await frames(6);
  return { before, after: size() };
};

const texts = () => [...sectionDoc().querySelectorAll('p')].map((p) => p.firstChild!);
const startOfPage = (): Place => {
  const { startContainer, startOffset } = relocates.at(-1)!.range;
  return { node: texts().indexOf(startContainer as ChildNode), offset: startOffset };
};
const pageOf = ({ node, offset }: Place) => {
  const range = sectionDoc().createRange();
  range.setStart(texts()[node]!, offset);
  range.setEnd(texts()[node]!, offset + 1);
  const frame = sectionDoc().defaultView!.frameElement!.getBoundingClientRect();
  const x = frame.left + range.getBoundingClientRect().left;
  return Math.floor((x - paginator.getBoundingClientRect().left) / 500);
};
const rangeAt = (place: Place) => (doc: Document) => {
  const range = doc.createRange();
  const node = doc.querySelectorAll('p')[place.node]!.firstChild!;
  range.setStart(node, place.offset);
  range.setEnd(node, node.nodeValue!.length);
  return range;
};

/** Where a page starts, mid-paragraph, once the font is in. */
const savedPlace = async () => {
  await open(0);
  await fontComesIn();
  await paginator.next();
  await frames(6);
  await paginator.next();
  await frames(6);
  const place = startOfPage();
  expect(place.offset).toBeGreaterThan(0);
  close();
  return place;
};

it('goes to the page of its place when a late font moves it there', async () => {
  const place = await savedPlace();
  await open(rangeAt(place));
  expect(pageOf(place)).toBe(0);

  const { before, after } = await fontComesIn();
  expect(after).toEqual(before);
  expect(pageOf(place)).toBe(0);
  expect(startOfPage()).toEqual(place);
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
