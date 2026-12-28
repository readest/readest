import { afterEach, describe, expect, it } from 'vitest';

import { createInkAnchoring } from '@/app/reader/utils/inkAnchoring';
import type { InkPoint } from '@/services/handwriting/model';
import type { FoliateView } from '@/types/view';

// readest/readest#8027: a paragraph whose text ends in a space
// (`…by her. </p>`). Chromium lays that space out with no size along the
// line: 0 px wide in horizontal text, 0 px tall in vertical text. Ink just
// after the paragraph lands on it, and fitting the stroke to its box divided
// by zero: the NaN points crashed the pen renderer. WebKit gives the space in
// vertical text no box at all, so it runs here too (vitest.browser.webkit).

let frame: HTMLIFrameElement | null = null;

afterEach(() => {
  frame?.remove();
  frame = null;
});

const PAGE = { left: 0, top: 0, width: 600, height: 400 };

type Setup = { body: string; style: string; root?: string; quirks?: boolean };

const setup = async ({ body, style, root = '', quirks = false }: Setup) => {
  frame = document.createElement('iframe');
  Object.assign(frame.style, {
    position: 'absolute',
    left: '0',
    top: '0',
    width: `${PAGE.width}px`,
    height: `${PAGE.height}px`,
    border: '0',
  });
  const html = `<html style="${root}"><body style="margin:0;font:20px/30px sans-serif;${style}">${body}</body></html>`;
  // A srcdoc document is never in quirks mode; a section loaded from a blob,
  // as the reader loads them, is when it has no doctype.
  if (quirks) frame.src = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  else frame.srcdoc = html;
  const loaded = new Promise((resolve) => frame!.addEventListener('load', resolve, { once: true }));
  document.body.append(frame);
  await loaded;
  const doc = frame.contentDocument!;
  // A stand-in for the CFI round trip: the anchor names a range it keeps.
  const ranges: Range[] = [];
  const view = {
    // The frame is the page: no screens of pages beside it, as when scrolled.
    renderer: { getContents: () => [{ index: 0, doc }], scrolled: true },
    getCFI: (_index: number, range: Range) => `range:${ranges.push(range.cloneRange()) - 1}`,
    resolveCFI: (cfi: string) => ({
      index: 0,
      anchor: () => ranges[Number(cfi.slice('range:'.length))]!,
    }),
  } as unknown as FoliateView;
  const text = doc.querySelector('p')!.firstChild as Text;
  return { doc, view, text, anchoring: createInkAnchoring(view, 0, PAGE)! };
};

const HORIZONTAL = { body: '<p>A White Rabbit ran close by her. </p>', style: '' };
const VERTICAL = {
  body: '<p>吾輩は猫である。名前はまだ無い。 </p><p>どこで生れたかとんと見当がつかぬ。 </p>',
  style: 'writing-mode:vertical-rl',
};

/** The trailing space, and the box of the character before it. */
const endOf = (text: Text) => {
  const space = text.ownerDocument.createRange();
  space.setStart(text, text.length - 1);
  space.setEnd(text, text.length);
  const last = text.ownerDocument.createRange();
  last.setStart(text, text.length - 2);
  last.setEnd(text, text.length - 1);
  return { space, last: last.getBoundingClientRect() };
};

const toPage = (points: [number, number][]): InkPoint[] =>
  points.map(([x, y]): InkPoint => [x / PAGE.width, y / PAGE.height, 0.5]);

const STEPS = [0, 6, 12, 18, 24, 30];

/** A small zigzag just after the paragraph's last character. */
const squiggleAfter = (last: DOMRect) => {
  const y = last.top + last.height / 2;
  return toPage(STEPS.map((d, i) => [last.right + 6 + d, y + (i % 2 ? -8 : 8)]));
};

/** A flat line just after the paragraph's last character. */
const lineAfter = (last: DOMRect) =>
  toPage(STEPS.map((d) => [last.right + 6 + 2 * d, last.top + last.height / 2 + 4]));

/** The same strokes below the last character of a vertical line. */
const squiggleBelow = (last: DOMRect) => {
  const x = last.left + last.width / 2;
  return toPage(STEPS.map((d, i) => [x + (i % 2 ? -8 : 8), last.bottom + 6 + d]));
};
const lineBelow = (last: DOMRect) =>
  toPage(STEPS.map((d) => [last.left + last.width / 2 + 4, last.bottom + 6 + 2 * d]));

/** A mouse zigzag, in whole pixels, through the top of the space below a vertical line. */
const zigzagThrough = (last: DOMRect) => {
  const [x, y] = [Math.round(last.left + last.width / 2), Math.round(last.bottom)];
  return toPage([-4, 0, 4, 0, -4].map((dx, i) => [x + dx, y - 8 + 8 * i]));
};

const finite = (points: InkPoint[]) =>
  points.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y));

/** Placed as one piece, each point within half a pixel of where it was drawn, moved by (dx, dy). */
const asDrawn = (placed: InkPoint[][], drawn: InkPoint[], dx = 0, dy = 0, within = 0.5) =>
  placed.length === 1 &&
  placed[0]!.length === drawn.length &&
  placed[0]!.every(
    ([x, y], i) =>
      Math.abs((x - drawn[i]![0]) * PAGE.width - dx) < within &&
      Math.abs((y - drawn[i]![1]) * PAGE.height - dy) < within,
  );

describe('ink after a paragraph that ends in a space (#8027)', () => {
  it.each([
    ['a squiggle just after it', HORIZONTAL, squiggleAfter, 'width'],
    ['an underline just after it', HORIZONTAL, lineAfter, 'width'],
    ['a squiggle below it in vertical text', VERTICAL, squiggleBelow, 'height'],
    ['a line below it in vertical text', VERTICAL, lineBelow, 'height'],
    ['a zigzag through the top of its space in vertical text', VERTICAL, zigzagThrough, 'height'],
  ] as const)('keeps %s with the paragraph', async (_, page, draw, axis) => {
    const { doc, view, text, anchoring } = await setup(page);
    const { space, last } = endOf(text);
    // The trigger: the space has no size along the line.
    expect(space.getBoundingClientRect()[axis], `the trailing space has no ${axis}`).toBe(0);
    const drawn = draw(last);

    const pinned = anchoring.pin(drawn);

    expect(pinned, 'the stroke is pinned').not.toBeNull();
    expect(finite(pinned!.points), 'pinned points are finite').toBe(true);
    const placed = anchoring.place(pinned!);
    expect(placed, 'the stroke is placed').not.toBeNull();
    expect(asDrawn(placed!, drawn), 'the stroke is placed where it was drawn').toBe(true);

    // Lines spread apart: the ink moves with the end of its paragraph.
    doc.body.style.lineHeight = '50px';
    const moved = endOf(text).last;
    const relaid = createInkAnchoring(view, 0, PAGE)!.place(pinned!);
    const [dx, dy] = [moved.left - last.left, moved.top - last.top];
    expect(dx || dy, 'the paragraph moved').not.toBe(0);
    expect(asDrawn(relaid!, drawn, dx, dy), 'the stroke moved with the paragraph').toBe(true);
  });

  // Margin ink beside such a paragraph has always been pinned to the space
  // as a note, which only needs the box's height. Notes saved like that must
  // keep showing.
  it('still places a note pinned to the trailing space', async () => {
    const { view, text, anchoring } = await setup(HORIZONTAL);
    const note = {
      anchor: view.getCFI(0, endOf(text).space),
      points: [[0.5, 0.1, 0.5] as InkPoint],
    };

    const placed = anchoring.place(note);

    expect(placed, 'the saved note is placed').not.toBeNull();
    expect(placed!.every(finite), 'placed points are finite').toBe(true);
  });
});

describe('a stroke stays where it was drawn until the text moves', () => {
  const LINES = {
    body: '<p style="margin:0">A White Rabbit with pink eyes<br>ran close by her and away</p>',
    style: 'line-height:24px',
  };

  // An H: the first upright is drawn over two lines, the crossbar clear of the
  // text. Strokes written together share an anchor.
  it('keeps a crossbar next to the upright it is drawn with', async () => {
    const { text, anchoring } = await setup(LINES);
    const word = text.ownerDocument.createRange();
    word.setStart(text, 2);
    word.setEnd(text, 7);
    const box = word.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const upright = toPage([0, 10, 20, 30, 40].map((d) => [x, box.top + d]));
    const pinned = anchoring.pin(upright)!;
    expect(pinned.shape, 'the upright is fitted to the words').toBe('box');
    const bar = toPage([0, 5, 10, 15].map((d) => [560 + d, 300]));

    const joined = anchoring.pin(
      bar,
      [{ id: 'a', color: '#000', width: 0.01, ...pinned }],
      new Set(['a']),
    )!;

    const [first] = joined.changes!;
    expect(joined.anchor, 'the bar joins the upright').toBe(first!.anchor);
    expect(asDrawn(anchoring.place(joined)!, bar), 'the bar is where it was drawn').toBe(true);
    expect(asDrawn(anchoring.place(first!)!, upright), 'and so is the upright').toBe(true);
  });

  // Halfway between the lines a hand's wobble is nearer now to one, now to the other.
  it('does not stretch a wobbly line between two lines of text along them', async () => {
    const { doc, anchoring } = await setup(LINES);
    const range = doc.createRange();
    range.selectNodeContents(doc.querySelector('p')!);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0);
    const top = rects[0]!;
    const bottom = rects[rects.length - 1]!;
    const middle = (top.top + top.height / 2 + bottom.top + bottom.height / 2) / 2;
    const drawn = toPage(
      [0, 10, 20, 30, 40, 50, 60].map((d, i) => [80 + d, middle + (i % 2 ? 4 : -4)]),
    );

    const placed = anchoring.place(anchoring.pin(drawn)!)!;

    expect(placed, 'in one piece').toHaveLength(1);
    const xs = placed[0]!.map(([x]) => x * PAGE.width);
    expect(Math.min(...xs)).toBeCloseTo(80, 0);
    expect(Math.max(...xs)).toBeCloseTo(140, 0);
  });

  // The mark's word goes on on the next line, and the pen runs past the first one's end.
  it('keeps an underline past the end of a line whose word breaks', async () => {
    const { text, anchoring } = await setup({
      body: '<p style="margin:0;width:100px;word-break:break-all">Extraordinarily</p>',
      style: 'line-height:24px',
    });
    const range = text.ownerDocument.createRange();
    range.selectNodeContents(text);
    const [first, second] = [...range.getClientRects()];
    expect(second, 'the word breaks across two lines').toBeDefined();
    const y = first!.bottom - 2;
    const drawn = toPage([20, 40, 60, 80, first!.right + 6].map((x) => [x, y]));

    const placed = anchoring.place(anchoring.pin(drawn)!)!;

    expect(placed, 'in one piece').toHaveLength(1);
    const last = placed[0]!.at(-1)!;
    expect(last[0] * PAGE.width).toBeCloseTo(first!.right + 6, 0);
    expect(last[1] * PAGE.height).toBeCloseTo(y, 0);
  });

  // An inline image twice the text's height sits on the same line; its middle
  // is further from the text's than the text is tall.
  it('keeps a strike-through across a tall inline image on the words beside it', async () => {
    const { text, view, anchoring } = await setup({
      body: '<p style="margin:0">see ab <svg width="200" height="40"></svg> cd here</p>',
      style: '',
    });
    const ab = text.ownerDocument.createRange();
    ab.setStart(text, 4);
    ab.setEnd(text, 6);
    const box = ab.getBoundingClientRect();
    const svg = text.ownerDocument.querySelector('svg')!.getBoundingClientRect();
    const y = box.top + box.height / 2;
    const drawn = toPage(
      Array.from({ length: 30 }, (_, i) => [box.left + ((svg.right + 20 - box.left) * i) / 29, y]),
    );

    const pinned = anchoring.pin(drawn)!;

    const marked = (view.resolveCFI(pinned.anchor!).anchor as () => Range)();
    expect(marked.toString().replace(/\s+/g, ' ').trim(), 'the words on both sides').toBe('ab cd');
  });
});

// readest/readest#8982: a MOBI without KF8 is loaded as HTML with no doctype,
// so its sections are in quirks mode. There the root's clientWidth is the
// root's own box: the paginator sizes it to one page and lets the columns run
// past it, across a frame as wide as all the pages.
describe('a section in quirks mode, its frame wider than its root (#8982)', () => {
  const WORDS = Array.from({ length: 160 }, (_, i) => `w${i}`);
  const PAGES = {
    body: `<p style="margin:0">${WORDS.join(' ')}</p>`,
    style: '',
    root: `width:${PAGE.width / 2}px;height:${PAGE.height}px;column-width:${PAGE.width / 2}px;column-gap:0;column-fill:auto;overflow:hidden`,
    quirks: true,
  };

  /** The box of a word on the second page. */
  const wordOnSecondPage = (text: Text) => {
    const range = text.ownerDocument.createRange();
    let start = 0;
    for (const word of WORDS) {
      start = text.data.indexOf(word, start);
      range.setStart(text, start);
      range.setEnd(text, start + word.length);
      const box = range.getBoundingClientRect();
      if (box.left > PAGE.width / 2 + 40) return { word, box };
      start += word.length;
    }
    throw new Error('no word on the second page');
  };

  it('binds a circle around a word on the second page to that word', async () => {
    const { doc, view, text, anchoring } = await setup(PAGES);
    // The trigger: the root measures one page, the frame two.
    expect(doc.compatMode, 'the section is in quirks mode').toBe('BackCompat');
    expect(doc.documentElement.clientWidth, 'the root measures one page').toBe(PAGE.width / 2);
    const { word, box } = wordOnSecondPage(text);
    const [cx, cy] = [box.left + box.width / 2, box.top + box.height / 2];
    const [rx, ry] = [box.width / 2 + 6, box.height / 2 + 4];
    const drawn = toPage(
      Array.from({ length: 25 }, (_, i) => {
        const a = (i / 24) * 2 * Math.PI;
        return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)];
      }),
    );

    const pinned = anchoring.pin(drawn);

    expect(pinned, 'the circle is pinned').not.toBeNull();
    const marked = (view.resolveCFI(pinned!.anchor!).anchor as () => Range)();
    expect(marked.toString(), 'the circle marks the word it surrounds').toBe(word);
    expect(asDrawn(anchoring.place(pinned!)!, drawn), 'the circle is where it was drawn').toBe(
      true,
    );
  });
});

// Chromium gives the first letter after a hyphen at a line's end two rects, the
// hyphen's on the line above and its own; WebKit only its own. A note measured
// by both was written on a letter two lines tall, and shrank once the word was on
// one line.
describe('a margin note beside a line that ends in a hyphen', () => {
  const words =
    'All this has nothing to do with what is dig\u00ADnified by a long name in any town.';
  const style = (right: number) =>
    `margin:0;padding:0 ${right}px 0 20px;font:20px/30px sans-serif;text-align:justify`;

  /** The letters before and after the hyphen's place, each on its own line. */
  const lettersOf = (text: Text) =>
    [-1, 1].map((step) => {
      const at = text.data.indexOf('\u00AD') + step;
      const letter = text.ownerDocument.createRange();
      letter.setStart(text, at);
      letter.setEnd(text, at + 1);
      return [...letter.getClientRects()].at(-1)!;
    }) as [DOMRect, DOMRect];

  it('keeps its size when the word is on one line again', async () => {
    const { doc, view, text } = await setup({ body: `<p>${words}</p>`, style: '' });
    let right = 150;
    let [before, after] = lettersOf(text);
    // The widest column that breaks the word at the hyphen.
    for (; right < 400 && after.top <= before.top; right++) {
      doc.body.setAttribute('style', style(right));
      [before, after] = lettersOf(text);
    }
    expect(after.top, 'the word breaks at its hyphen').toBeGreaterThan(before.top);
    const x = PAGE.width - right + 20;
    const y = before.top + before.height / 2;
    const drawn = toPage(STEPS.map((d, i) => [x + d, y + (i % 2 ? -8 : 8)]));

    const pinned = createInkAnchoring(view, 0, PAGE)!.pin(drawn)!;

    expect(pinned.shape).toBe('noteR');
    const stroke = { ...pinned, id: 'a', color: '#000', width: 0.01 };
    const written = createInkAnchoring(view, 0, PAGE)!.noteFrameOf(stroke)!;
    expect(written.unit, 'it is measured by one line').toBeCloseTo(before.height, 1);
    expect(written.top, 'it goes with the line it is beside').toBeCloseTo(before.top, 0);

    doc.body.setAttribute('style', style(60));
    [before, after] = lettersOf(text);
    expect(after.top, 'the word is on one line').toBe(before.top);
    const relaid = createInkAnchoring(view, 0, PAGE)!.noteFrameOf(stroke)!;
    expect(relaid.unit, 'it keeps its size').toBeCloseTo(written.unit, 1);
  });
});

// The space beside a word can go on the line before it. A mark bound to the
// space too then left a part of itself there, or was squeezed.
describe('a mark that reaches the spaces beside its word', () => {
  const style = (width: number) =>
    `margin:0;width:${width}px;font:20px/30px sans-serif;word-spacing:10px`;
  const circle = ({ left, top, width, height }: DOMRect) =>
    toPage(
      Array.from({ length: 25 }, (_, i) => {
        const a = (i / 24) * 2 * Math.PI;
        const [rx, ry] = [width / 2 + 12, height / 2 + 4];
        return [left + width / 2 + rx * Math.cos(a), top + height / 2 + ry * Math.sin(a)];
      }),
    );
  const underline = ({ left, bottom, width }: DOMRect) =>
    toPage(Array.from({ length: 13 }, (_, i) => [left - 5 + ((width + 10) * i) / 12, bottom - 1]));

  it.each([
    ['a circle', circle],
    ['an underline', underline],
  ])('keeps %s on the word when the word starts a line', async (_, draw) => {
    const body = '<p style="margin:0">All of the words here fit on one line</p>';
    const { doc, view, text } = await setup({ body, style: '' });
    const boxOf = (word: string) => {
      const range = doc.createRange();
      range.setStart(text, text.data.indexOf(word));
      range.setEnd(text, text.data.indexOf(word) + word.length);
      return range.getBoundingClientRect();
    };
    doc.body.setAttribute('style', style(PAGE.width));
    const drawnOn = boxOf('here');
    const drawn = draw(drawnOn);

    const pinned = createInkAnchoring(view, 0, PAGE)!.pin(drawn)!;

    const marked = (view.resolveCFI(pinned.anchor!).anchor as () => Range)();
    expect(marked.toString(), 'it marks the word alone').toBe('here');

    for (let width = PAGE.width; boxOf('here').top === drawnOn.top && width > 0; width--)
      doc.body.setAttribute('style', style(width));
    const now = boxOf('here');
    expect(boxOf('words').top, 'the word before stays on its line').toBe(drawnOn.top);
    const placed = createInkAnchoring(view, 0, PAGE)!.place(pinned)!;
    const [dx, dy] = [now.left - drawnOn.left, now.top - drawnOn.top];
    // WebKit's width for a word changes by up to a pixel with where it is.
    expect(asDrawn(placed, drawn, dx, dy, 2), 'the mark moved with the word').toBe(true);
  });
});

describe('ink that starts on the text and ends in the margin', () => {
  const style = 'margin:0;padding:0 200px 0 20px;font:20px/30px sans-serif;text-align:justify';
  const EDGE = PAGE.width - 200;
  const page = {
    body: `<p style="margin:0">${'All the words of a line reach its end. '.repeat(6)}</p>`,
    style,
  };

  /** From `on` px inside the text to `out` px past its edge, along the first line. */
  const arrow = (on: number, out: number) =>
    toPage(STEPS.map((_, i) => [EDGE - on + ((on + out) * i) / 5, 12 + (i % 2 ? 6 : 0)]));

  it('stays with the words it is drawn from', async () => {
    const { anchoring } = await setup(page);
    expect(anchoring.pin(arrow(30, 120))!.shape).not.toMatch(/^note/);
    // A straight one is stored as its two ends.
    const ends = arrow(30, 120).filter((_, i) => i % 5 === 0);
    expect(anchoring.pin(ends)!.shape).not.toMatch(/^note/);
  });

  it('is a note when it only brushes them, or misses them', async () => {
    const { anchoring } = await setup(page);
    expect(anchoring.pin(arrow(3, 40))!.shape).toBe('noteR');
    expect(anchoring.pin(arrow(-8, 40))!.shape).toBe('noteR');
  });
});
