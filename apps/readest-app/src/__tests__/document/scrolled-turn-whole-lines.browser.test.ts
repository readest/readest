// In Scrolled Mode the page keys turn a screen at a time. Each line, heading and small picture must
// be whole on some screen, also with text beside the picture, where several short chapters share one,
// and in vertical text.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { viewPagination } from '@/app/reader/hooks/usePagination';
import type { ViewSettings } from '@/types/book';
import type { FoliateView, Renderer } from '@/types/view';

let paginator: Renderer;
const urls: string[] = [];
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const STYLE =
  'body{margin:0}p{margin:0;font-size:20px;line-height:33px}h1{margin:0;font-size:60px;line-height:90px}' +
  'img{display:block}img[alt$=float]{float:right}div{display:flow-root}';

const picture = (name: string, height = 150) =>
  `<img alt="${name}" src="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='150' height='${height}'/>">`;

const CHAPTERS = [9, 14, 11, 17, 8, 40, 12, 10].map((count, i) => {
  const lines = Array.from({ length: count }, (_, k) => `<p>${i}.${k}</p>`);
  lines.splice(count / 2, 0, picture(`${i}.img`));
  lines.splice(count / 4, 0, picture(`${i}.float`));
  const chapter = `<h1>${i}.h</h1>${lines.join('')}`;
  return i % 2 ? `<div>${chapter}</div>` : chapter;
});

// Pictures taller than half a screen with a line at their foot. Most boxes in it are pictures.
const TALL_PICTURES = Array.from(
  { length: 8 },
  (_, i) =>
    `<div style="margin-top:180px">${picture('float', 440)}<p style="padding-top:407px">${i}.p</p></div>`,
).join('');

let chapters: string[];

const open = async (mode: string, book: string[]) => {
  chapters = book;
  paginator = document.createElement('foliate-paginator') as Renderer;
  Object.assign(paginator.style, { position: 'absolute', inset: '0', width: '700px' });
  paginator.style.height = '610px';
  paginator.setAttribute('flow', 'scrolled');
  document.body.append(paginator);
  const sections = chapters.map((chapter, i) => {
    const html = `<!doctype html><style>html{writing-mode:${mode}}${STYLE}</style>${chapter}`;
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    urls.push(url);
    return { id: `${i}`, linear: 'yes', size: html.length, load: async () => url };
  });
  const dir = mode === 'vertical-rl' ? 'rtl' : 'ltr';
  paginator.open({ dir, sections } as unknown as Parameters<Renderer['open']>[0]);
  await paginator.goTo({ index: 0, anchor: 0 });
  await pause(800);
};

// In a `ruby` over many lines, a `span` is one character, with its `rt` next.
const LINES = 'h1,p,img,ruby>span';
const nameOf = (el: Element) => el.textContent || el.getAttribute('alt')!;

/** What shows whole now. */
const wholeLines = () => {
  const view = paginator.shadowRoot!.getElementById('container')!.getBoundingClientRect();
  return paginator.getContents().flatMap(({ doc }) => {
    const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
    return Array.from(doc.querySelectorAll(LINES)).flatMap((el) => {
      const range = doc.createRange();
      if (el instanceof doc.defaultView!.HTMLImageElement) range.selectNode(el);
      else range.selectNodeContents(el);
      if (el.matches('ruby>span')) range.setEndAfter(el.nextElementSibling!);
      const r = range.getBoundingClientRect();
      const isWhole =
        frame.top + r.top >= view.top - 1 &&
        frame.top + r.bottom <= view.bottom + 1 &&
        frame.left + r.left >= view.left - 1 &&
        frame.left + r.right <= view.right + 1;
      return isWhole ? [nameOf(el)] : [];
    });
  });
};

/** Turns to the end of the book, one way, and returns what never showed whole. */
const turnThrough = async (side: 'down' | 'up', mode: string) => {
  const view = {
    book: {},
    renderer: paginator,
    next: (...args: Parameters<Renderer['next']>) => paginator.next(...args),
    prev: (...args: Parameters<Renderer['prev']>) => paginator.prev(...args),
  } as unknown as FoliateView;
  const vertical = mode !== 'horizontal-tb';
  const settings = { vertical, rtl: mode === 'vertical-rl' } as ViewSettings;
  const seen = new Set(wholeLines());
  for (let turn = 0; turn < 30; turn++) {
    const from = `${paginator.primaryIndex} ${paginator.start}`;
    await viewPagination(view, settings, side);
    await pause(400);
    wholeLines().forEach((line) => seen.add(line));
    if (`${paginator.primaryIndex} ${paginator.start}` === from) break;
  }
  const book = new DOMParser().parseFromString(chapters.join(''), 'text/html');
  return Array.from(book.querySelectorAll(LINES), nameOf).filter(
    (name) => name !== 'float' && !seen.has(name),
  );
};

beforeAll(async () => {
  await import('foliate-js/paginator.js');
});

afterEach(() => {
  paginator.destroy();
  paginator.remove();
  urls.splice(0).forEach((url) => URL.revokeObjectURL(url));
});

describe('turning a scrolled book a screen at a time', () => {
  it.each([
    'horizontal-tb',
    'vertical-rl',
    'vertical-lr',
  ])('shows all of it whole both ways in %s', async (mode) => {
    await open(mode, CHAPTERS);
    expect(await turnThrough('down', mode), 'on').toEqual([]);
    expect(await turnThrough('up', mode), 'back').toEqual([]);
  }, 40000);

  it('keeps lines whole beside pictures taller than half a screen', async () => {
    await open('horizontal-tb', [TALL_PICTURES]);
    expect(await turnThrough('down', 'horizontal-tb'), 'on').toEqual([]);
    expect(await turnThrough('up', 'horizontal-tb'), 'back').toEqual([]);
  }, 40000);

  // The ruby could be left on one screen and its text on the next.
  it.each([
    ['horizontal-tb', 'over'],
    ['vertical-rl', 'over'],
    ['horizontal-tb', 'under'],
  ])(
    'keeps ruby with its text in %s, %s it',
    async (mode, position) => {
      const lines = Array.from(
        { length: 90 },
        (_, k) => `<p>${k} <ruby>漢<rt>かん</rt>字<rt>じ</rt></ruby>です</p>`,
      );
      await open(mode, [`<div style="ruby-position:${position}">${lines.join('')}</div>`]);
      expect(await turnThrough('down', mode), 'on').toEqual([]);
      expect(await turnThrough('up', mode), 'back').toEqual([]);
    },
    40000,
  );

  it.each([
    'horizontal-tb',
    'vertical-rl',
  ])('keeps ruby with its text where one ruby goes over many lines in %s', async (mode) => {
    const text = Array.from(
      { length: 3000 },
      (_, k) => `<span>${String.fromCodePoint(0x4e00 + k)}</span><rt>か</rt>`,
    );
    await open(mode, [`<div><ruby>${text.join('')}</ruby></div>`]);
    expect(await turnThrough('down', mode), 'on').toEqual([]);
    expect(await turnThrough('up', mode), 'back').toEqual([]);
  }, 40000);
});
