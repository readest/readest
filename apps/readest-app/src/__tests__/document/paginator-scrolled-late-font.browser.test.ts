import { afterEach, beforeAll, expect, it } from 'vitest';
import type { Renderer } from '@/types/view';

// The reader adds web fonts to each section as it loads, and they can come in
// after a jump has landed. In Scrolled Mode the text then reflowed under the
// page, and the place went out of view.

const fontUrl = new URL('../../../public/fonts/InterVariable.woff2', import.meta.url).href;

let paginator: Renderer;
let url: string;

beforeAll(async () => {
  await import('foliate-js/paginator.js');
});

afterEach(() => {
  paginator.destroy();
  paginator.remove();
  URL.revokeObjectURL(url);
});

const frames = async (count: number) => {
  for (let i = 0; i < count; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
};

const container = () => paginator.shadowRoot!.getElementById('container')!;
const sectionDoc = () => paginator.getContents()[0]!.doc;

const open = async (writingMode: string, anchor: unknown) => {
  const text = 'It was a bright cold day in April, and the clocks were striking thirteen. ';
  const lines = Array.from({ length: 80 }, (_, i) => `<p id="p${i}">${i} ${text.repeat(6)}</p>`);
  const css = `html { writing-mode: ${writingMode} } p { font: 16px/1.5 Late, monospace }`;
  const html = `<!doctype html><style>${css}</style>${lines.join('')}`;
  url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  paginator = document.createElement('foliate-paginator') as Renderer;
  Object.assign(paginator.style, { width: '800px', height: '600px', display: 'block' });
  document.body.append(paginator);
  paginator.setAttribute('flow', 'scrolled');
  paginator.open({
    dir: writingMode === 'vertical-rl' ? 'rtl' : 'ltr',
    sections: [{ id: '0', linear: 'yes', size: 1, load: () => url }],
  } as unknown as Parameters<Renderer['open']>[0]);
  await paginator.goTo({ index: 0, anchor } as Parameters<Renderer['goTo']>[0]);
  await frames(4);
};

/** The text comes out narrower in this font, so the section gets shorter. */
const fontComesIn = async (justBefore = () => {}) => {
  const doc = sectionDoc();
  const { FontFace } = doc.defaultView as Window & typeof globalThis;
  const smaller = { sizeAdjust: '70%' } as FontFaceDescriptors;
  const font = await new FontFace('Late', `url(${fontUrl})`, smaller).load();
  const before = doc.documentElement.getBoundingClientRect();
  justBefore();
  doc.fonts.add(font);
  await frames(6);
  const after = doc.documentElement.getBoundingClientRect();
  expect(before.height + before.width - after.height - after.width).toBeGreaterThan(300);
};

/** The first paragraph to start on the page, and how far down it does. */
const firstOnPage = (vertical: boolean) => {
  const view = paginator.getBoundingClientRect();
  const doc = sectionDoc();
  const down = (p: Element) => {
    const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
    const rect = p.getBoundingClientRect();
    return vertical ? view.right - (frame.left + rect.right) : frame.top + rect.top - view.top;
  };
  const p = [...doc.querySelectorAll('p')].find((el) => down(el) > -1)!;
  return { p, down: () => down(p) };
};

const rangeOf = (id: string) => (doc: Document) => {
  const range = doc.createRange();
  range.selectNodeContents(doc.getElementById(id)!);
  return range;
};
const range = rangeOf('p40');

it.each([
  ['horizontal-tb', 'a range', range],
  ['horizontal-tb', 'an element', (doc: Document) => doc.getElementById('p40')!],
  ['horizontal-tb', 'a fraction', 0.5],
  ['vertical-rl', 'a range', range],
  ['vertical-rl', 'an element', (doc: Document) => doc.getElementById('p40')!],
  ['vertical-rl', 'a fraction', 0.5],
])('keeps the place a jump went to when a font comes in (%s, %s)', async (mode, _name, anchor) => {
  await open(mode, anchor);
  const { p, down } = firstOnPage(mode === 'vertical-rl');
  const place = down();
  expect(p.id).not.toBe('p0');

  await fontComesIn();
  // Smaller letters sit a little lower in their line. For a fraction, the text
  // held is in the paragraph before, which loses lines.
  expect(Math.abs(down() - place)).toBeLessThan(typeof anchor === 'number' ? 200 : 5);
});

// There the shorter section ends before the page does, and the browser scrolls
// back to its end. That is not the reader scrolling on.
it.each([
  'horizontal-tb',
  'vertical-rl',
])('keeps a place near the end of a section that gets shorter (%s)', async (mode) => {
  const vertical = mode === 'vertical-rl';
  await open(mode, rangeOf('p70'));
  const { p, down } = firstOnPage(vertical);
  const place = down();
  const scrolled = Math.abs(vertical ? container().scrollLeft : container().scrollTop);
  expect(p.id).toBe('p70');

  await fontComesIn();
  const { scrollWidth, clientWidth, scrollHeight, clientHeight } = container();
  const furthest = vertical ? scrollWidth - clientWidth : scrollHeight - clientHeight;
  expect(scrolled, 'the page was past the new end').toBeGreaterThan(furthest);
  expect(Math.abs(down() - place)).toBeLessThan(5);
});

it('keeps the text the reader has scrolled to', async () => {
  await open('horizontal-tb', range);
  container().scrollTop += 700;
  await new Promise((resolve) => setTimeout(resolve, 400));
  const { down } = firstOnPage(false);
  const place = down();
  await fontComesIn();
  expect(Math.abs(down() - place)).toBeLessThan(200);
});

it('does not move the page while the reader scrolls', async () => {
  await open('horizontal-tb', range);
  let scrolledTo = 0;
  // In one go: 250 ms after a scroll, the text then in view is held.
  await fontComesIn(() => {
    container().scrollTop += 150;
    scrolledTo = container().scrollTop;
  });
  expect(container().scrollTop).toBe(scrolledTo);
});
