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

const turn = async (side: 'down' | 'up', mode: string, overlapLines = 0) => {
  const view = {
    book: {},
    renderer: paginator,
    next: (...args: Parameters<Renderer['next']>) => paginator.next(...args),
    prev: (...args: Parameters<Renderer['prev']>) => paginator.prev(...args),
  } as unknown as FoliateView;
  const vertical = mode !== 'horizontal-tb';
  const settings = { vertical, rtl: mode === 'vertical-rl', overlapLines } as ViewSettings;
  await viewPagination(view, settings, side);
  await pause(400);
};

/** Turns to the end of the book, one way, and returns what never showed whole. */
const turnThrough = async (side: 'down' | 'up', mode: string) => {
  const seen = new Set(wholeLines());
  for (let turns = 0; turns < 30; turns++) {
    const from = `${paginator.primaryIndex} ${paginator.start}`;
    await turn(side, mode);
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

// #10188: Overlap Lines shows the last lines of a screen again on the next one.
describe('turning a scrolled book with lines repeated', () => {
  const LINES = (count: number, line = (k: number) => `${k}`) => [
    Array.from({ length: count }, (_, k) => `<p>${line(k)}</p>`).join(''),
  ];
  /** The lines whole on both screens of each of a few turns, on and then back. */
  const repeated = async (mode: string, overlapLines: number) => {
    const counts: number[] = [];
    for (const side of ['down', 'down', 'down', 'up', 'up'] as const) {
      const before = wholeLines();
      await turn(side, mode, overlapLines);
      const after = wholeLines();
      const both = after.filter((line) => before.includes(line));
      const edge = side === 'down' ? after.slice(0, both.length) : after.slice(-both.length);
      expect(both.length ? edge : [], `${side}: at the edge`).toEqual(both);
      counts.push(both.length);
    }
    return counts;
  };

  it.each([
    'horizontal-tb',
    'vertical-rl',
  ])('repeats as many as are set, both ways, in %s', async (mode) => {
    await open(mode, LINES(90));
    expect(await repeated(mode, 0)).toEqual([0, 0, 0, 0, 0]);
    await paginator.goTo({ index: 0, anchor: 0 });
    await pause(300);
    expect(await repeated(mode, 1)).toEqual([1, 1, 1, 1, 1]);
    await paginator.goTo({ index: 0, anchor: 0 });
    await pause(300);
    expect(await repeated(mode, 3)).toEqual([3, 3, 3, 3, 3]);
  }, 40000);

  // A heading and a small picture are rows too: with one line, only the last row comes back.
  it.each([
    ['a heading', 15, '<h1>last</h1>'],
    ['a picture', 14, picture('last', 130)],
  ])('repeats %s at the end of a screen alone', async (_, count, last) => {
    const lines = (from: number, n: number) =>
      Array.from({ length: n }, (_, k) => `<p>${from + k}</p>`).join('');
    await open('horizontal-tb', [`${lines(0, count)}${last}${lines(count, 60)}`]);
    const before = wholeLines();
    expect(before.at(-1)).toBe('last');
    await turn('down', 'horizontal-tb', 1);
    const after = wholeLines();
    expect(after.slice(0, 2)).toEqual(['last', `${count}`]);
    // Back: it is the first row, so it ends the screen before.
    await turn('up', 'horizontal-tb', 1);
    expect(wholeLines().at(-1)).toBe('last');
  });

  it('counts a line of several pieces once', async () => {
    const pieces = (k: number) =>
      `<b>${k}</b> a<sup>2</sup> <ruby>漢<rt>かん</rt></ruby> <i>b</i><small>c</small>`;
    // In a wrapper only the pieces of text are measured, not the paragraphs.
    await open('horizontal-tb', [`<div>${LINES(90, pieces)[0]}</div>`]);
    expect(await repeated('horizontal-tb', 2)).toEqual([2, 2, 2, 2, 2]);
  }, 40000);

  it('turns by half a screen at least where few lines fit', async () => {
    await open(
      'horizontal-tb',
      LINES(20, (k) => `<span style="font-size:120px;line-height:200px">${k}</span>`),
    );
    const from = paginator.start;
    await turn('down', 'horizontal-tb', 3);
    expect(paginator.start - from).toBeGreaterThanOrEqual(paginator.size / 2);
  }, 40000);
});
