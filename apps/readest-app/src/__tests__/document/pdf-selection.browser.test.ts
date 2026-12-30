/**
 * The selection of a PDF page is drawn as one shape around its text. The
 * browser's own boxes, one for each run, left the spaces of justified lines
 * empty, overlapped in formulas and sat above tall brackets, and formulas that
 * a file has after its text were left out.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makePDF } from 'foliate-js/pdf.js';
import * as CFI from 'foliate-js/epubcfi.js';
import type { ViewSettings } from '@/types/book';
import { attachPdfSelection, getPdfSelectionPath } from '@/utils/pdfSelection';
import { getPdfCaretPosition, getPdfCfiRange, getPdfTextFromRange } from '@/utils/pdfText';
import { snapRangeToWords } from '@/utils/sel';
import {
  buildCrossDocSegments,
  getCaretPositionInText,
  getDocTextBounds,
} from '@/app/reader/utils/crossDocSelection';
import { cropPDFPage } from '@/app/reader/utils/trimPDFMargins';
import { applyFixedlayoutStyles } from '@/utils/style';
import { handleA11yNavigation } from '@/utils/a11y';
import type { FoliateView } from '@/types/view';

type Page = {
  load: () => Promise<{
    src: string;
    onZoom: (options: { doc: Document; scale: number; pageColors: undefined }) => Promise<void>;
  }>;
};
type PDFBook = { sections: Page[]; destroy: () => void };

let iframe: HTMLIFrameElement | undefined;
let book: PDFBook | undefined;
afterEach(() => {
  vi.restoreAllMocks();
  iframe?.remove();
  book?.destroy();
  book = undefined;
});

// A font like TeX's cmex10: its one letter, "(", hangs from the baseline, from
// 0 to 1.8 font sizes below it.
const TALL_FONT =
  'AAEAAAAKAIAAAwAgT1MvMkFIOlgAAAEoAAAAYGNtYXAADAB7AAABkAAAADRnbHlmT/xpEAAAAcwAAAAcaGVhZC+v4cAAAACsAAAANmhoZWECHftSAAAA5AAAACRobXR4AlgAAAAAAYgAAAAGbG9jYQAOAAAAAAHEAAAABm1heHAABAAGAAABCAAAACBuYW1lTkRyZgAAAegAAABXcG9zdAADAAAAAAJAAAAAIAABAAAAAQAAffi2LF8PPPUAAwPoAAAAAOdSU/QAAAAA51JT9ABk+PgBkAAAAAAAAwACAAAAAAAAAAEAAAAo+PgAAAH0AGQAZAGQAAEAAAAAAAAAAAAAAAAAAAABAAEAAAACAAQAAQAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAwH0AZAABQAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAPz8/PwAAACgAKAAo+PgAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAB9AAAAGQAAAAAAAIAAAADAAAAFAADAAEAAAAUAAQAIAAAAAQABAABAAAAKP//AAAAKP///9kAAQAAAAAAAAAAAA4AAAABAGT4+AGQAAAAAwAAExEhEWQBLPj4Bwj4+AAAAAAEADYAAQAAAAAAAQAEAAAAAQAAAAAAAgAHAAQAAwABBAkAAQAIAAsAAwABBAkAAgAOABNUYWxsUmVndWxhcgBUAGEAbABsAFIAZQBnAHUAbABhAHIAAAMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

// Text runs as [x, baseline from the top, size, text, font] on a 600x400 page.
type Run = [number, number, number, string, 'F2'?];
// Degrees clockwise: of the page by its /Rotate, and of what is drawn on it.
type Turn = { page: number; text: number };
const TEXT_TURNS: Record<number, string> = {
  0: '1 0 0 1 0 0',
  // As files have it: the cosine of 90 degrees is not quite 0 in single precision
  90: '-0.0000000437 -1 1 -0.0000000437 0 600',
  180: '-1 0 0 -1 600 400',
  270: '-0.0000000437 1 -1 -0.0000000437 400 0',
};
const makeFixture = (runs: Run[], turn: Turn) => {
  const text = runs
    .map(
      ([x, y, size, text, font = 'F1']) =>
        `BT /${font} ${size} Tf 1 0 0 1 ${x} ${400 - y} Tm (${text.replace(/[\\()]/g, '\\$&')}) Tj ET`,
    )
    .join('\n');
  const body = `${TEXT_TURNS[turn.text]} cm\n${text}`;
  const box = turn.text % 180 ? '400 600' : '600 400';
  const font = [...atob(TALL_FONT)].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0'));
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${box}] /Rotate ${turn.page} /Resources << /Font << /F1 4 0 R /F2 6 0 R >> >> /Contents 5 0 R >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
    '<< /Type /Font /Subtype /TrueType /BaseFont /Tall /FirstChar 40 /LastChar 40 /Widths [500] /Encoding /WinAnsiEncoding /FontDescriptor 7 0 R >>',
    '<< /Type /FontDescriptor /FontName /Tall /Flags 32 /FontBBox [100 -1800 400 0] /ItalicAngle 0 /Ascent 40 /Descent -1800 /CapHeight 40 /StemV 80 /FontFile2 8 0 R >>',
    `<< /Length ${font.length * 2 + 1} /Length1 ${font.length} /Filter /ASCIIHexDecode >>\nstream\n${font.join('')}>\nendstream`,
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
  return new File([pdf], 'selection.pdf', { type: 'application/pdf' });
};

const open = async (runs: Run[], turn: Turn = { page: 0, text: 0 }) => {
  iframe?.remove();
  book?.destroy();
  book = (await makePDF(makeFixture(runs, turn))) as unknown as PDFBook;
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
  const layer = doc.querySelector('.textLayer')!;
  // The first and the last letter of a text. foliate-js can set each word of a
  // run in a node of its own, depending on the fonts of the system.
  const find = (text: string) => {
    const runs = [...layer.querySelectorAll('span')];
    const run = runs.find((el) => el.textContent!.includes(text));
    if (!run) throw new Error(`"${text}" is not in one run`);
    const letters: [node: Node, at: number][] = [];
    const walker = doc.createTreeWalker(run, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode())
      for (let at = 0; at < node.textContent!.length; at++) letters.push([node, at]);
    const start = run.textContent!.indexOf(text);
    return { first: letters[start]!, last: letters[start + text.length - 1]! };
  };
  const rangeOf = (from: string, to: string) => {
    const range = doc.createRange();
    range.setStart(...find(from).first);
    const [node, at] = find(to).last;
    range.setEnd(node, at + 1);
    return range;
  };
  const ctx = document.createElement('canvas').getContext('2d')!;
  const isIn = (path: string, x: number, y: number) => ctx.isPointInPath(new Path2D(path), x, y);
  // Whether a point of the page is in the shape of the selection between two texts
  const select = (from: string, to: string) => {
    const path = getPdfSelectionPath(layer, rangeOf(from, to), { left: 0, top: 0 });
    return (x: number, y: number) => isIn(path, x, y);
  };
  return { doc, layer, zoom, rangeOf, select, isIn };
};

describe('the shape of a PDF selection', () => {
  const PARAGRAPH: Run[] = [
    [60, 100, 14, 'Words'],
    [120, 100, 14, 'spread'],
    [186, 100, 14, 'over the line'],
    [60, 117, 14, 'by a justified paragraph'],
    [60, 134, 14, 'and its end'],
  ];

  it('fills the spaces between the words and the lines it holds', async () => {
    const { select } = await open(PARAGRAPH);
    const isSelected = select('Words', 'paragraph');
    for (const x of [62, 108, 175, 200]) expect(isSelected(x, 95)).toBe(true);
    for (const y of [90, 100, 104, 108, 112]) expect(isSelected(100, y)).toBe(true);
  });

  it('fills the space between two paragraphs as wide as both are', async () => {
    const { select } = await open([
      [60, 100, 14, 'The end of a paragraph'],
      [60, 134, 14, 'Another'],
    ]);
    const isSelected = select('The end', 'Another');
    for (const y of [95, 105, 112, 119, 130]) expect(isSelected(80, y)).toBe(true);
    expect(isSelected(150, 112)).toBe(false);
  });

  it('leaves out a word the file has after the selected ones around it', async () => {
    const { select } = await open([
      [60, 100, 14, 'one'],
      [130, 100, 14, 'three'],
      [96, 100, 14, 'two'],
    ]);
    const isSelected = select('one', 'three');
    expect(isSelected(70, 95)).toBe(true);
    expect(isSelected(107, 95)).toBe(false);
    expect(isSelected(145, 95)).toBe(true);
  });

  it('leaves out the text that is not selected', async () => {
    const { select } = await open(PARAGRAPH);
    const isSelected = select('spread', 'by a');
    expect(isSelected(125, 95)).toBe(true);
    expect(isSelected(65, 112)).toBe(true);
    // Before and after it on its lines, and the line below
    expect(isSelected(90, 95)).toBe(false);
    expect(isSelected(150, 112)).toBe(false);
    expect(isSelected(65, 130)).toBe(false);
  });

  it('keeps the columns apart', async () => {
    const lines = ['Text of a column that', 'is set beside another', 'one of the same page'];
    const { select } = await open([
      ...lines.map((text, i): Run => [60, 100 + i * 18, 14, `${text} left`]),
      ...lines.map((text, i): Run => [260, 100 + i * 18, 14, `${text} ${i < 2 ? 'right' : 'end'}`]),
    ]);
    const isSelected = select('Text', 'end');
    for (const y of [95, 113, 131]) {
      expect(isSelected(100, y)).toBe(true);
      expect(isSelected(248, y)).toBe(false);
      expect(isSelected(300, y)).toBe(true);
    }
  });

  it('covers a tall bracket and the rows beside it as one', async () => {
    const { select } = await open([
      [60, 60, 14, 'The weights of one head form a grid'],
      [100, 114, 14, 'A ='],
      [130, 90, 25, '(', 'F2'],
      [150, 104, 14, 'one'],
      [200, 104, 14, 'two'],
      [150, 128, 14, 'three'],
      [200, 128, 14, 'four'],
    ]);
    const isSelected = select('The weights', 'four');
    // The bracket is drawn from 90 to 135
    for (const y of [92, 110, 133]) expect(isSelected(136, y)).toBe(true);
    for (const x of [105, 140, 185, 215]) expect(isSelected(x, 115)).toBe(true);
    // and not above, where its text is
    expect(isSelected(240, 80)).toBe(false);
  });
});

describe('formulas a file has after its text', () => {
  // As Chrome prints a page: "w" and "L(w)" come last
  const EXPORTED: Run[] = [
    [60, 100, 14, 'We want the weights'],
    [208, 100, 14, 'that make the loss'],
    [360, 100, 14, 'small.'],
    [60, 120, 14, 'The gradient points uphill, so we step the other way'],
    [60, 140, 14, 'with a learning rate.'],
    [193, 100, 14, 'w'],
    [328, 100, 14, 'L(w)'],
  ];
  const text = async (runs: Run[], from: string, to: string) => {
    const { layer, rangeOf } = await open(runs);
    return getPdfTextFromRange(rangeOf(from, to), layer);
  };

  it('are selected with the line they are printed in', async () => {
    const { select } = await open(EXPORTED);
    const isSelected = select('We want', 'The gradient');
    expect(isSelected(198, 95)).toBe(true);
    expect(isSelected(340, 95)).toBe(true);
  });

  it('are in the selected text where they are read', async () => {
    expect(await text(EXPORTED, 'We want', 'The gradient')).toBe(
      'We want the weights w that make the loss L(w) small. The gradient',
    );
  });

  it('end or start a selection where they are printed', async () => {
    expect(await text(EXPORTED, 'We want', 'L(w)')).toBe(
      'We want the weights w that make the loss L(w)',
    );
    // From after the formula to before "uphill", which is first in the file
    expect(await text(EXPORTED, 'uphill', 'L(w)')).toBe('small. The gradient points ');
  });

  it('are not where the text of the page ends', async () => {
    const { doc, layer, rangeOf } = await open(EXPORTED);
    const { start, end } = getDocTextBounds(doc)!;
    expect(start.node.textContent).toMatch(/^We/);
    expect(end.node.textContent).toMatch(/rate\.$/);
    // A selection that goes on onto the next page has the rest of this one
    const { startContainer: node, startOffset: offset } = rangeOf('uphill', 'uphill');
    const next = { doc: document, index: 1, pos: { node: document.body, offset: 0 } };
    const contents = [{ doc, index: 0 }];
    const textFrom = (pos: { node: Node; offset: number }) => {
      const [part] = buildCrossDocSegments({ doc, index: 0, pos }, next, contents);
      const range = doc.createRange();
      range.setStart(part!.start.node, part!.start.offset);
      if (range.comparePoint(part!.end.node, part!.end.offset) < 0)
        range.setStart(part!.end.node, part!.end.offset);
      else range.setEnd(part!.end.node, part!.end.offset);
      return getPdfTextFromRange(range, layer);
    };
    expect(textFrom({ node, offset })).toBe(
      'uphill, so we step the other way with a learning rate.',
    );
    const formula = rangeOf('L(w)', 'L(w)');
    expect(textFrom({ node: formula.startContainer, offset: 0 })).toMatch(/^L\(w\) small\. The/);
  });

  it('do not make a highlight cover text that is not selected', async () => {
    const { rangeOf } = await open(EXPORTED);
    // A CFI is one range of the file, and between these two it has all the text
    const { startContainer, startOffset } = rangeOf('We want', 'We want');
    const { endContainer, endOffset } = rangeOf('L(w)', 'L(w)');
    const range = startContainer.ownerDocument!.createRange();
    range.setStart(startContainer, startOffset);
    range.setEnd(endContainer, endOffset);
    expect(`${getPdfCfiRange(range)}`).toBe('We want the weights that make the loss');
    // From the formula to the next line
    expect(`${getPdfCfiRange(rangeOf('uphill', 'L(w)'))}`).toBe('small.The gradient points ');
    // What needs no change
    expect(`${getPdfCfiRange(rangeOf('gradient', 'step the'))}`).toBe(
      'gradient points uphill, so we step the',
    );
    expect(`${getPdfCfiRange(rangeOf('L(w)', 'L(w)'))}`).toBe('L(w)');
  });

  it('do not make a highlight cover the rest of two runs selected in part', async () => {
    const { rangeOf } = await open([
      [60, 100, 14, 'We want the loss'],
      [205, 100, 14, 'to be as small'],
      [60, 120, 14, 'as it can be made here'],
      [172, 100, 14, 'L(w)'],
    ]);
    // From inside the formula, which follows the next line in the file
    const covered = `${getPdfCfiRange(rangeOf('be made', 'L('))}`;
    expect(covered).toMatch(/^to be as small\s*as it can $/);
  });

  it('are read with their line when all of them end one', async () => {
    const runs: Run[] = [
      [60, 100, 14, 'We want the weights'],
      [193, 100, 14, 'that make the loss'],
      [60, 120, 14, 'The gradient points uphill, so we step'],
      [313, 100, 14, 'L(w)'],
    ];
    expect(await text(runs, 'We want', 'The gradient')).toBe(
      'We want the weights that make the loss L(w) The gradient',
    );
  });

  it('take in the words at both ends as they are read', async () => {
    const { layer, rangeOf } = await open(EXPORTED);
    // From the formula to the middle of "uphill", which the file has before it
    const range = rangeOf('hill', 'L(w)');
    range.setEnd(range.endContainer, 0);
    snapRangeToWords(range);
    expect(getPdfTextFromRange(range, layer)).toBe('L(w) small. The gradient points uphill');
  });

  it('do not join two paragraphs of which little is selected', async () => {
    const long = (text: string) => `${text} and goes on to the edge of the column`;
    expect(
      await text(
        [...EXPORTED, [60, 160, 14, long('Its last line')], [60, 200, 14, long('The next one')]],
        'Its last',
        'The next',
      ),
    ).toBe('Its last line and goes on to the edge of the column\nThe next');
  });

  it('are not seen in two columns close to each other', async () => {
    const column = (x: number, texts: string[]) =>
      texts.map((text, i): Run => [x, 100 + i * 18, 14, text]);
    const { layer, rangeOf } = await open([
      ...column(60, ['Text of a column that', 'is set beside another', 'one of the same page']),
      ...column(204, ['with a gutter that is', 'less than a letter of', 'its text is high here']),
    ]);
    const { right } = rangeOf('one of', 'page').getBoundingClientRect();
    expect(rangeOf('its', 'its').getBoundingClientRect().left - right).toBeLessThan(10);
    expect(getPdfTextFromRange(rangeOf('Text', 'same'), layer)).toBe(
      'Text of a column that is set beside another one of the same',
    );
  });

  it('leave a line set from right to left in the order of its file', async () => {
    const { layer, rangeOf } = await open([
      ...EXPORTED,
      [240, 180, 14, 'first words'],
      [60, 180, 14, 'and the words after them'],
      [60, 200, 14, 'Another line of the text'],
      [222, 180, 14, 'v'],
    ]);
    for (const text of ['first', 'and the', 'v'])
      rangeOf(text, text).startContainer.parentElement!.closest('span')!.dir = 'rtl';
    expect(getPdfTextFromRange(rangeOf('first', 'v'), layer)).toBe(
      'first words and the words after them v',
    );
  });

  it('are where they are read when all is selected', async () => {
    const { layer, doc } = await open(EXPORTED);
    const range = doc.createRange();
    range.selectNodeContents(layer);
    expect(getPdfTextFromRange(range, layer)).toBe(
      'We want the weights w that make the loss L(w) small. The gradient points uphill, so we step the other way with a learning rate.',
    );
  });
});

describe.each([
  { page: 90, text: 0 },
  { page: 180, text: 0 },
  { page: 270, text: 0 },
  { page: 0, text: 90 },
  { page: 0, text: 180 },
  { page: 0, text: 270 },
  // A landscape page: turned back by its /Rotate, its text is upright
  { page: 90, text: 270 },
])('on a page turned by $page degrees with text turned by $text', (turn) => {
  const TEXT: Run[] = [
    [60, 60, 14, 'A heading of its own'],
    [60, 100, 14, 'The first line of a paragraph is'],
    [60, 117, 14, 'as long as those that come after'],
    [60, 134, 14, 'it, but its last one ends early.'],
    [60, 151, 14, 'This one is short.'],
    [330, 100, 14, 'The other column has'],
    [330, 117, 14, 'lines of its own next to'],
    [330, 134, 14, 'those of the first one.'],
    [60, 185, 14, 'Another paragraph starts here'],
  ];
  // Where a point of the upright page is on the turned one
  const toTurned = (x: number, y: number): [x: number, y: number] => {
    const degrees = (turn.page + turn.text) % 360;
    if (degrees === 90) return [400 - y, x];
    if (degrees === 180) return [600 - x, 400 - y];
    return degrees === 270 ? [y, 600 - x] : [x, y];
  };

  const compareShapes = async (runs: Run[], from: string, to: string) => {
    const isSelected = (await open(runs)).select(from, to);
    const isSelectedTurned = (await open(runs, turn)).select(from, to);
    const counts = { both: 0, extra: 0, missing: 0 };
    for (let x = 0.4; x < 600; x += 3)
      for (let y = 0.4; y < 400; y += 3) {
        const [upright, turned] = [isSelected(x, y), isSelectedTurned(...toTurned(x, y))];
        if (upright && turned) counts.both++;
        else if (upright) counts.missing++;
        else if (turned) counts.extra++;
      }
    return counts;
  };

  it('covers the words it covers on an upright page', async () => {
    const { both, extra, missing } = await compareShapes(TEXT, 'line of', 'its last');
    expect(both).toBeGreaterThan(500);
    expect(extra, 'points covered beside the words').toBeLessThan(both / 100);
    expect(missing, 'points of the words left out').toBeLessThan(both / 100);
  });

  it('ends a drag beside the text at the line level with the pointer', async () => {
    const caretsOf = async (page: Awaited<ReturnType<typeof open>>, isTurned: boolean) => {
      const { doc, rangeOf } = page;
      const node = rangeOf('The first', 'The first').startContainer;
      const textUpTo = (caret: { node: Node; offset: number } | null) => {
        const range = doc.createRange();
        range.selectNodeContents(caret!.node.parentElement!.closest('.textLayer > span')!);
        range.setEnd(caret!.node, caret!.offset);
        return `${range}|`;
      };
      return [
        // Right of a short line, left of a line, in the gap to the other column
        [250, 146],
        [40, 129],
        [310, 112],
      ].flatMap(([x, y]) => {
        const point = isTurned ? toTurned(x!, y!) : ([x!, y!] as const);
        return [
          textUpTo(getPdfCaretPosition(doc, ...point, { node })),
          textUpTo(getCaretPositionInText(doc, ...point, { node })),
        ];
      });
    };
    const upright = await caretsOf(await open(TEXT), false);
    expect(new Set(upright)).toEqual(
      new Set(['This one is short.|', '|', 'as long as those that come after|']),
    );
    expect(await caretsOf(await open(TEXT, turn), true)).toEqual(upright);
  });

  it('copies its paragraphs as paragraphs', async () => {
    const { layer, rangeOf } = await open(TEXT, turn);
    expect(getPdfTextFromRange(rangeOf('A heading', 'is short.'), layer)).toBe(
      'A heading of its own\nThe first line of a paragraph is as long as those that come after it, but its last one ends early. This one is short.',
    );
  });

  it('keeps all of the selected lines in a highlight', async () => {
    // The marks of a scale: most of the page's texts are a letter long
    const marks = Array.from({ length: 12 }, (_, i): Run => [60 + 40 * i, 350, 14, 'l']);
    const { rangeOf } = await open([...TEXT, ...marks], turn);
    const range = rangeOf('line of', 'its last');
    expect(getPdfCfiRange(range).toString()).toBe(range.toString());
  });
});

describe('a PDF page with its selection drawn', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

  it('draws it for as long as there is one, also when zoomed', async () => {
    const { doc, zoom, rangeOf, isIn } = await open([[60, 100, 14, 'A line of text']]);
    attachPdfSelection(doc);
    const shape = doc.querySelector<HTMLElement>('.pdf-selection')!;
    const isSelected = (x: number, y: number) =>
      isIn(shape.style.clipPath.match(/"(.*)"/)![1]!, x, y);
    expect(shape.checkVisibility()).toBe(false);

    const selection = doc.getSelection()!;
    selection.addRange(rangeOf('A line', 'text'));
    await settle();
    expect(shape.checkVisibility()).toBe(true);
    expect(isSelected(70, 95)).toBe(true);
    expect(isSelected(140, 190)).toBe(false);

    await zoom(2);
    await settle();
    expect(isSelected(140, 190)).toBe(true);
    expect(isSelected(70, 95)).toBe(false);

    selection.removeAllRanges();
    await settle();
    expect(shape.checkVisibility()).toBe(false);
  });

  it('draws it on both halves of a page shown one half at a time', async () => {
    const { doc, rangeOf } = await open([
      [60, 100, 14, 'left half'],
      [360, 100, 14, 'right half'],
    ]);
    const half = { top: 0, width: 300, height: 400 };
    cropPDFPage(doc, { ...half, left: 0 });
    attachPdfSelection(doc);
    const shape = doc.querySelector<HTMLElement>('.pdf-selection')!;
    // Whether the shape is at a point of the half that is shown
    const isDrawn = (x: number, y: number) => {
      const { left, top, right, bottom } = shape.getBoundingClientRect();
      const path = shape.style.clipPath.match(/"(.*)"/)?.[1] ?? '';
      const ctx = document.createElement('canvas').getContext('2d')!;
      const isInBox = x > left && x < right && y > top && y < bottom;
      return isInBox && ctx.isPointInPath(new Path2D(path), x - left, y - top);
    };
    cropPDFPage(doc, { ...half, left: 300 });
    doc.getSelection()!.addRange(rangeOf('right half', 'right half'));
    await settle();
    expect(isDrawn(75, 95)).toBe(true);
    // Turned back, the text goes out of view and the shape with it
    cropPDFPage(doc, { ...half, left: 0 });
    expect(isDrawn(75, 95)).toBe(false);
  });

  it('draws nothing for a selection without letters', async () => {
    const { doc, rangeOf } = await open([[60, 100, 14, 'A line of text']]);
    attachPdfSelection(doc);
    const range = rangeOf('line', 'line');
    range.collapse(false);
    range.setEnd(range.endContainer, range.endOffset + 1);
    expect(range.toString()).toBe(' ');
    doc.getSelection()!.addRange(range);
    await settle();
    expect(doc.querySelector('.pdf-selection')!.checkVisibility()).toBe(false);
  });

  it('leaves it to iOS and iPadOS, which draw their own anyway', async () => {
    const { doc } = await open([[60, 100, 14, 'A line of text']]);
    const userAgent = vi.spyOn(navigator, 'userAgent', 'get');
    userAgent.mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)');
    attachPdfSelection(doc);
    userAgent.mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
    const touchPoints = vi.spyOn(navigator, 'maxTouchPoints', 'get').mockReturnValue(5);
    attachPdfSelection(doc);
    expect(doc.querySelector('.pdf-selection')).toBeNull();
    touchPoints.mockReturnValue(0);
    attachPdfSelection(doc);
    expect(doc.querySelector('.pdf-selection')).not.toBeNull();
  });

  it('leaves the link to the next section where a screen reader finds it', async () => {
    const { doc } = await open([[60, 100, 14, 'A line of text']]);
    attachPdfSelection(doc);
    handleA11yNavigation({} as FoliateView, doc);
    expect(doc.querySelector('#readest-skip-link-next-section')!.checkVisibility()).toBe(true);
  });

  it('keeps the CFIs of its text', async () => {
    const { doc, rangeOf } = await open([[60, 100, 14, 'A line of text']]);
    const range = rangeOf('line', 'line');
    const cfi = CFI.fromRange(range);
    attachPdfSelection(doc);
    expect(CFI.fromRange(range)).toBe(cfi);
    expect(CFI.toRange(doc, CFI.parse(cfi))!.toString()).toBe('line');
  });
});
