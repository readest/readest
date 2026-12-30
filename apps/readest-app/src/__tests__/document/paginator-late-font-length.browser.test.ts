import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { Renderer } from '@/types/view';

// The reader's own fonts can come in after a section is laid out. Firefox doesn't tell a
// ResizeObserver when that gives the text more columns (bugzilla 1832939), so the section kept
// the pages counted with the stand-in font, and its last lines were on none of them.

const fontUrl = new URL('../../../public/fonts/InterVariable.woff2', import.meta.url).href;
const PAGE = 500;

let paginator: Renderer;
let urls: string[] = [];
let shown: Range;

beforeAll(async () => {
  await import('foliate-js/paginator.js');
});

afterEach(() => {
  paginator.destroy();
  paginator.remove();
  for (const url of urls) URL.revokeObjectURL(url);
  urls = [];
  vi.unstubAllGlobals();
});

const frames = async (count: number) => {
  for (let i = 0; i < count; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
};

/** Tests run in Chromium and WebKit: no notice about a section's text there either. */
const asInFirefox = () => {
  const RealObserver = window.ResizeObserver;
  vi.stubGlobal(
    'ResizeObserver',
    class extends RealObserver {
      override observe(target: Element, options?: ResizeObserverOptions) {
        if (target.ownerDocument === document) super.observe(target, options);
      }
    },
  );
};

const sectionUrl = (name: string) => {
  const text = 'It was a bright cold day in April, and the clocks were striking thirteen. ';
  const css = 'p { font: 16px/24px Late, monospace; margin: 0; orphans: 1; widows: 1 }';
  const html = `<!doctype html><title>${name}</title><style>${css}</style><p>${text.repeat(60)}</p>`;
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  urls.push(url);
  return url;
};

const open = async (at: number) => {
  paginator = document.createElement('foliate-paginator') as Renderer;
  Object.assign(paginator.style, { width: `${PAGE}px`, height: '600px', display: 'block' });
  document.body.append(paginator);
  paginator.addEventListener('relocate', (e) => {
    shown = (e as CustomEvent<{ range: Range }>).detail.range;
  });
  paginator.setAttribute('max-column-count', '1');
  const first = sectionUrl('first');
  paginator.open({
    dir: 'ltr',
    sections: [{ id: '0', linear: 'yes', size: 1, load: () => first }],
  } as unknown as Parameters<Renderer['open']>[0]);
  await paginator.goTo({
    index: 0,
    anchor: (doc: Document) => {
      const range = doc.createRange();
      const node = doc.querySelector('p')!.firstChild!;
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      return range;
    },
  } as Parameters<Renderer['goTo']>[0]);
  await frames(6);
};

const sectionDoc = () => paginator.getContents()[0]!.doc;

/** As the reader does it: a stylesheet put into the section once that is laid out. */
const fontComesIn = async () => {
  const doc = sectionDoc();
  const style = doc.createElement('style');
  style.textContent = `@font-face { font-family: Late; src: url(${fontUrl}); size-adjust: 200% }`;
  doc.head.append(style);
  await doc.fonts.load('16px Late');
  await doc.fonts.ready;
  await frames(6);
};

/** The page, from the section's first, that a character is on. */
const pageOf = (offset: number) => {
  const doc = sectionDoc();
  const range = doc.createRange();
  const text = doc.querySelector('p')!.firstChild!;
  range.setStart(text, offset);
  range.setEnd(text, offset + 1);
  return Math.floor(range.getBoundingClientRect().left / PAGE);
};

const frame = () => sectionDoc().defaultView!.frameElement!.getBoundingClientRect();
const pages = () => frame().width / PAGE;
const pageOnScreen = () => (paginator.getBoundingClientRect().left - frame().left) / PAGE;
const lastCharacter = () => sectionDoc().querySelector('p')!.textContent!.trimEnd().length - 1;

it.each([
  ['a size notice', () => {}],
  ['no size notice, as in Firefox', asInFirefox],
])('has a page for all of its text once a late font is in, with %s', async (_, setUp) => {
  setUp();
  await open(0);
  const before = pages();
  expect(pageOf(lastCharacter())).toBe(before - 1);

  await fontComesIn();
  expect(pageOf(lastCharacter())).toBeGreaterThan(before);
  expect(pages(), 'pages of the section').toBe(pageOf(lastCharacter()) + 1);
});

it('keeps its place when a late font gives it more pages, as in Firefox', async () => {
  asInFirefox();
  const place = 2000;
  await open(place);
  const page = pageOf(place);
  expect(pageOnScreen()).toBeCloseTo(page);

  await fontComesIn();
  expect(pageOf(place)).toBeGreaterThan(page);
  expect(pageOnScreen()).toBeCloseTo(pageOf(place));
  expect(shown.startOffset).toBeLessThanOrEqual(place);
  expect(shown.endOffset).toBeGreaterThan(place);
});
