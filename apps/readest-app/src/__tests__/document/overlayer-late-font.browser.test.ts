import { afterEach, expect, it } from 'vitest';
import 'foliate-js/view.js';
import type { Overlayer } from 'foliate-js/overlayer.js';

// readest/readest#9765: web fonts reach a chapter after it is shown. One that
// moves a line break and leaves the page its size redrew nothing, so the
// highlight kept the old lines: a character short on one, too long on the next.

const fontUrl = new URL('../../../public/fonts/InterVariable.woff2', import.meta.url).href;

type Rect = { left: number; right: number; top: number };
type View = HTMLElement & {
  open(book: unknown): Promise<void>;
  goTo(target: number): Promise<unknown>;
  renderer: HTMLElement & { getContents(): { doc: Document; overlayer: Overlayer }[] };
};

let view: View | null = null;
afterEach(() => {
  view?.remove();
  view = null;
});

const edges = (rects: Iterable<Rect>) =>
  Array.from(rects, ({ left, right, top }) => [left, right, top].map(Math.round));

it('redraws the highlights when a late font moves the text under them (#9765)', async () => {
  view = document.createElement('foliate-view') as View;
  Object.assign(view.style, { display: 'block', width: '600px', height: '600px' });
  document.body.append(view);
  // Two lines in either font, broken at another word.
  const text = 'A late font moves the end of a line and with it the start of the next one';
  const html = `<!doctype html><body><p style="font: 20px/30px Late, monospace">${text}</p></body>`;
  const src = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  await view.open({ dir: 'ltr', sections: [{ linear: 'yes', load: async () => src }] });
  await view.goTo(0);
  const { doc, overlayer } = view.renderer.getContents()[0]!;
  await doc.fonts.ready;

  const range = doc.createRange();
  range.selectNodeContents(doc.querySelector('p')!.firstChild!);
  let painted: Rect[] = [];
  overlayer.add('h', range, (rects: Rect[]) => {
    painted = rects;
    return document.createElementNS('http://www.w3.org/2000/svg', 'g');
  });
  const before = edges(range.getClientRects());
  expect(edges(painted)).toEqual(before);
  const size = () => doc.body.getBoundingClientRect().toJSON();
  const sizeBefore = size();

  // The stylesheet with the font arrives.
  const loaded = new Promise((resolve) =>
    doc.fonts.addEventListener('loadingdone', resolve, { once: true }),
  );
  const sheet = doc.createElement('style');
  sheet.textContent = `@font-face { font-family: Late; src: url("${fontUrl}"); }`;
  doc.head.append(sheet);
  await loaded;
  await new Promise((resolve) => setTimeout(resolve, 100));

  expect(edges(range.getClientRects())).not.toEqual(before);
  expect(size()).toEqual(sizeBefore);
  expect(edges(painted)).toEqual(edges(range.getClientRects()));
});
