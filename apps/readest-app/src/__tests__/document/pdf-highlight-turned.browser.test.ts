/**
 * Marks on a turned PDF page, one with a /Rotate or with turned text on it. The
 * lines of its text are side by side, so a highlight from a word of one to a
 * word of another took them for one line and filled the first and the last from
 * end to end, and an underline crossed the end of its line.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { makePDF } from 'foliate-js/pdf.js';
import { Overlayer } from 'foliate-js/overlayer.js';
import { getSentences } from 'foliate-js/tts.js';
import { textWalker } from 'foliate-js/text-walker.js';
import type { ViewSettings } from '@/types/book';
import { applyAheadMask } from '@/utils/aheadMask';
import { applyFixedlayoutStyles } from '@/utils/style';

type PDFBook = {
  sections: {
    load: () => Promise<{
      src: string;
      onZoom: (options: { doc: Document; scale: number; pageColors: undefined }) => Promise<void>;
    }>;
  }[];
  destroy: () => void;
};
type Box = { left: number; top: number; right: number; bottom: number };

let iframe: HTMLIFrameElement | undefined;
let book: PDFBook | undefined;
afterEach(() => {
  iframe?.remove();
  book?.destroy();
  book = undefined;
});

// Degrees clockwise: of the page by its /Rotate, and of what is drawn on it.
type Turn = { page: number; text: number };
const TEXT_TURNS: Record<number, string> = {
  0: '1 0 0 1 0 0',
  // As files have it: the cosine of 90 degrees is not quite 0 in single precision
  90: '-0.0000000437 -1 1 -0.0000000437 0 600',
  180: '-1 0 0 -1 600 400',
  270: '-0.0000000437 1 -1 -0.0000000437 400 0',
};
const LINES = [
  'The first line of a paragraph is',
  'as long as those that come after',
  'it, but its last one ends early.',
];
const makeFixture = (turn: Turn) => {
  const lines = LINES.map(
    (text, i) => `BT /F1 14 Tf 1 0 0 1 60 ${300 - i * 17} Tm (${text}) Tj ET`,
  ).join('\n');
  const body = `${TEXT_TURNS[turn.text]} cm\n${lines}`;
  const box = turn.text % 180 ? '400 600' : '600 400';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${box}] /Rotate ${turn.page} /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new File([pdf], 'turned.pdf', { type: 'application/pdf' });
};

const open = async (turn: Turn = { page: 0, text: 0 }) => {
  iframe?.remove();
  book?.destroy();
  book = (await makePDF(makeFixture(turn))) as unknown as PDFBook;
  const section = await book.sections[0]!.load();
  iframe = document.createElement('iframe');
  const [width, height] = (turn.page + turn.text) % 180 ? [400, 600] : [600, 400];
  iframe.style.cssText = `width:${width}px;height:${height}px;border:0`;
  const loaded = new Promise((resolve) =>
    iframe!.addEventListener('load', resolve, { once: true }),
  );
  iframe.src = section.src;
  document.body.append(iframe);
  await loaded;
  const doc = iframe.contentDocument!;
  applyFixedlayoutStyles(doc, {} as ViewSettings, undefined, 'PDF');
  const zoom = (scale: number) => section.onZoom({ doc, scale, pageColors: undefined });
  await zoom(1);
  const overlayer = new Overlayer(doc);
  doc.body.append(overlayer.element);
  // From a word of one line to a word of another. foliate-js can set each word
  // of a line in a node of its own, depending on the fonts of the system.
  const rangeOf = (from: string, to: string) => {
    const find = (text: string) => {
      const run = [...doc.querySelectorAll('.textLayer > span')].find((el) =>
        el.textContent!.includes(text),
      )!;
      const letters: [node: Node, at: number][] = [];
      const walker = doc.createTreeWalker(run, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode())
        for (let at = 0; at < node.textContent!.length; at++) letters.push([node, at]);
      const start = run.textContent!.indexOf(text);
      return { first: letters[start]!, last: letters[start + text.length - 1]! };
    };
    const range = doc.createRange();
    range.setStart(...find(from).first);
    const [node, at] = find(to).last;
    range.setEnd(node, at + 1);
    return range;
  };
  return { doc, zoom, overlayer, rangeOf };
};
type Page = Awaited<ReturnType<typeof open>>;

/** The boxes of what is drawn for a mark. */
const getMarks = (overlayer: Overlayer): Box[] =>
  [...overlayer.element.querySelectorAll('rect, path, line')].map((el) => {
    const { left, top, right, bottom } = el.getBoundingClientRect();
    return { left, top, right, bottom };
  });

const DRAW = {
  highlight: Overlayer.highlight,
  underline: Overlayer.underline,
  squiggly: Overlayer.squiggly,
  dashedUnderline: Overlayer.dashedUnderline,
  strikethrough: Overlayer.strikethrough,
};

describe.each([
  { page: 90, text: 0 },
  { page: 180, text: 0 },
  { page: 270, text: 0 },
  { page: 0, text: 90 },
  { page: 0, text: 180 },
  { page: 0, text: 270 },
  // A landscape page: turned back by its /Rotate, its text is upright
  { page: 90, text: 270 },
])('on a PDF page turned by $page degrees with text turned by $text', (turn) => {
  // Where a box of the upright page is on the turned one
  const toTurned = ({ left, top, right, bottom }: Box): Box => {
    const degrees = (turn.page + turn.text) % 360;
    if (degrees === 90) return { left: 400 - bottom, top: left, right: 400 - top, bottom: right };
    if (degrees === 180)
      return { left: 600 - right, top: 400 - bottom, right: 600 - left, bottom: 400 - top };
    if (degrees === 270) return { left: top, top: 600 - right, right: bottom, bottom: 600 - left };
    return { left, top, right, bottom };
  };
  const expectMarks = (marks: Box[], expected: Box[], within = 0.5) => {
    expect(marks, 'one for each line').toHaveLength(expected.length);
    marks.forEach((mark, i) => {
      for (const side of ['left', 'top', 'right', 'bottom'] as const)
        expect(
          Math.abs(mark[side] - expected[i]![side]),
          `${side} of line ${i + 1}, ${mark[side]} for ${expected[i]![side]}`,
        ).toBeLessThan(within);
    });
  };

  it.each(Object.entries(DRAW))('draws a %s where it is on an upright page', async (_, draw) => {
    const mark = ({ overlayer, rangeOf }: Page) => {
      overlayer.add('mark', rangeOf('of a paragraph', 'its last'), draw);
      return getMarks(overlayer);
    };
    const upright = mark(await open());
    expect(upright).toHaveLength(3);
    expectMarks(mark(await open(turn)), upright.map(toTurned));
  });

  it('keeps it there when the page is zoomed', async () => {
    const { overlayer, rangeOf, zoom } = await open(turn);
    overlayer.add('mark', rangeOf('of a paragraph', 'its last'), Overlayer.highlight, {
      radiusPadding: 0,
    });
    const before = getMarks(overlayer);
    await zoom(2);
    overlayer.redraw();
    const zoomed = getMarks(overlayer).map(({ left, top, right, bottom }) => ({
      left: left / 2,
      top: top / 2,
      right: right / 2,
      bottom: bottom / 2,
    }));
    expectMarks(zoomed, before);
  });

  it('draws the sentence that is read aloud once for each line', async () => {
    const { doc, overlayer } = await open(turn);
    const [sentence] = getSentences(doc, textWalker);
    overlayer.add('tts', sentence!.range, Overlayer.highlight, { radiusPadding: 0 });
    const marks = getMarks(overlayer);
    expect(marks).toHaveLength(3);
    const lines = [...doc.querySelectorAll('.textLayer > span')].filter((el) =>
      LINES.some((line) => el.textContent!.includes(line)),
    );
    expectMarks(
      marks,
      lines.map((el) => el.getBoundingClientRect()),
    );
  });

  it('covers the unread text up to the line that is read aloud', async () => {
    const cover = ({ doc, overlayer, rangeOf }: Page) => {
      const view = { renderer: { getContents: () => [{ doc, index: 0, overlayer }] } };
      // Out of the page, as in the reader, or it is covered as a picture on it
      overlayer.element.remove();
      applyAheadMask(view, rangeOf('The first', 'of a paragraph is'), 0);
      doc.body.append(overlayer.element);
      return getMarks(overlayer);
    };
    const upright = cover(await open());
    expect(upright).toHaveLength(2);
    // A cover is set on whole pixels
    expectMarks(cover(await open(turn)), upright.map(toTurned), 1.1);
  });

  it('is hit where it is drawn', async () => {
    const { overlayer, rangeOf } = await open(turn);
    overlayer.add('mark', rangeOf('of a paragraph', 'its last'), Overlayer.highlight);
    const first = rangeOf('of a paragraph', 'of a paragraph').getBoundingClientRect();
    const middle = { x: (first.left + first.right) / 2, y: (first.top + first.bottom) / 2 };
    expect(overlayer.hitTest(middle)[0]).toBe('mark');
    const before = rangeOf('The first', 'The first').getBoundingClientRect();
    const beside = { x: (before.left + before.right) / 2, y: (before.top + before.bottom) / 2 };
    expect(overlayer.hitTest(beside)[0]).toBeUndefined();
  });
});

it('draws the marks of a stamp down the side of a page and of its text apart', async () => {
  const { overlayer, rangeOf } = await open();
  // As if the first line was the stamp
  const stamp = rangeOf('The first', 'The first').startContainer.parentElement!;
  stamp.closest<HTMLElement>('.textLayer > span')!.style.setProperty('--rotate', '-90deg');
  overlayer.add('mark', rangeOf('of a paragraph', 'its last'), Overlayer.highlight, {
    radiusPadding: 0,
  });
  const marks = getMarks(overlayer);
  expect(marks).toHaveLength(3);
  const boxOf = (text: string) => rangeOf(text, text).getBoundingClientRect();
  const [side, second, third] = marks as [Box, Box, Box];
  expect(side.right - side.left).toBeLessThan(20);
  expect(side.bottom - side.top).toBeGreaterThan(60);
  expect(second.left).toBeCloseTo(boxOf('as long').left, 0);
  expect(third.right).toBeCloseTo(boxOf('its last').right, 0);
});
