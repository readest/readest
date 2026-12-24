/**
 * Between the words of a PDF page there is no text to hit: line gaps, the space
 * beside a short line, the gutter. The browser holds a selection still there, so
 * a drag down a column stalled whenever the pointer left the letters. The caret
 * for such a point is the one in the line level with it, in the column the drag
 * is in, until the pointer reaches the text of another column.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { makePDF } from 'foliate-js/pdf.js';
import { getCaretPositionInText } from '@/app/reader/utils/crossDocSelection';
import { getPdfCaretPosition } from '@/utils/pdfText';
import { rangeFromAnchorToPoint } from '@/utils/sel';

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
  iframe?.remove();
  book?.destroy();
  book = undefined;
});

// Text runs as [x, baseline from the top, size, text] on a 600x400 page.
type Run = [number, number, number, string];
const makeFixture = (runs: Run[]) => {
  const body = runs
    .map(([x, y, size, text]) => `BT /F1 ${size} Tf 1 0 0 1 ${x} ${400 - y} Tm (${text}) Tj ET`)
    .join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 400] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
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
  return new File([pdf], 'columns.pdf', { type: 'application/pdf' });
};

const open = async (runs: Run[]) => {
  book = (await makePDF(makeFixture(runs))) as unknown as PDFBook;
  const section = await book.sections[0]!.load();
  iframe = document.createElement('iframe');
  iframe.style.cssText = 'width:600px;height:400px;border:0';
  const loaded = new Promise((resolve) =>
    iframe!.addEventListener('load', resolve, { once: true }),
  );
  iframe.src = section.src;
  document.body.append(iframe);
  await loaded;
  const doc = iframe.contentDocument!;
  await section.onZoom({ doc, scale: 1, pageColors: undefined });
  const span = (text: string) =>
    [...doc.querySelectorAll('.textLayer span')].find((el) => el.textContent?.startsWith(text))!;
  // The text of the caret's run up to the caret. foliate-js can set each word of
  // a run in a node of its own, depending on the fonts of the system.
  const textUpTo = (caret: { node: Node; offset: number }) => {
    const range = doc.createRange();
    range.selectNodeContents(caret.node.parentElement!.closest('.textLayer > span')!);
    range.setEnd(caret.node, caret.offset);
    return `${range}|`;
  };
  const caretAt = (x: number, y: number, from?: string) =>
    textUpTo(getPdfCaretPosition(doc, x, y, from ? { node: span(from) } : undefined)!);
  return { span, caretAt, textUpTo, doc };
};

const TITLE: Run = [60, 40, 18, 'A title that runs across the two columns of this page'];
const LEFT = [
  'Left one is a full line',
  'Left two is a full line',
  'Left three',
  'Left four is a line',
];
const RIGHT = [
  'Right one is a full line',
  'Right two is a full line',
  'Right three full line',
  'Right four is a line',
];
const COLUMNS: Run[] = [
  TITLE,
  ...LEFT.map((text, i): Run => [60, 100 + i * 24, 14, text]),
  ...RIGHT.map((text, i): Run => [300, 112 + i * 24, 14, text]),
];

describe('PDF caret beside the text (drag selection)', () => {
  it('ends at the short line the pointer is beside, not at the longer one above', async () => {
    const { span, caretAt } = await open(COLUMNS);
    const { bottom, top } = span('Left three').getBoundingClientRect();
    for (const x of [190, 230, 280])
      expect(caretAt(x, (top + bottom) / 2, 'Left two')).toBe('Left three|');
  });

  it('follows every line down the gutter and stays in the column', async () => {
    const { span, caretAt } = await open(COLUMNS);
    let from = LEFT[0]!;
    for (const text of LEFT) {
      const { bottom, top } = span(text).getBoundingClientRect();
      expect(caretAt(290, (top + bottom) / 2, from)).toBe(`${text}|`);
      from = text;
    }
    from = RIGHT[0]!;
    for (const text of RIGHT) {
      const { bottom, top } = span(text).getBoundingClientRect();
      expect(caretAt(290, (top + bottom) / 2, from)).toBe('|');
      from = text;
    }
  });

  it('changes column once the pointer reaches the text of the other one', async () => {
    const { span, caretAt } = await open(COLUMNS);
    const { left, bottom } = span('Right two').getBoundingClientRect();
    // In the gap below the line, so nothing is hit
    expect(caretAt(left + 1, bottom + 2, 'Left two')).toBe('|');
    expect(caretAt(left - 6, bottom + 2, 'Left two')).toBe('Left three|');
  });

  it('stays in the column a drag has reached, whatever is dragged', async () => {
    const { span, textUpTo, doc } = await open(COLUMNS);
    const start = { node: span('Left one').firstChild!, offset: 0 };
    const over = span('Right two').getBoundingClientRect();
    const next = span('Right three').getBoundingClientRect();
    // Over the letters of the other column, then beside its next line
    const path = [
      [over.left + 40, (over.top + over.bottom) / 2],
      [next.left - 10, (next.top + next.bottom) / 2],
    ] as const;
    const endOf = (range: Range) => textUpTo({ node: range.endContainer, offset: range.endOffset });
    const drags: Record<string, (x: number, y: number, drag: typeof start) => string> = {
      mouse: (x, y, drag) => textUpTo(getPdfCaretPosition(doc, x, y, drag)!),
      'selection handle': (x, y, drag) => textUpTo(getCaretPositionInText(doc, x, y, drag)!),
      'highlight handle': (x, y, drag) =>
        endOf(rangeFromAnchorToPoint(doc, drag.node, drag.offset, x, y, drag)!),
    };
    for (const [name, find] of Object.entries(drags)) {
      const drag = { ...start };
      const [, beside] = path.map(([x, y]) => find(x, y, drag));
      // The start of "Right three", or the end of the line before it by the word
      expect(['|', 'Right two is a full line|'], name).toContain(beside);
    }
  });

  it('goes to the nearest line in a line gap', async () => {
    const { span, caretAt } = await open(COLUMNS);
    const one = span('Left one').getBoundingClientRect();
    const two = span('Left two').getBoundingClientRect();
    const x = one.right + 10;
    expect(caretAt(x, one.bottom + 1, 'Left one')).toBe('Left one is a full line|');
    expect(caretAt(x, two.top - 1, 'Left one')).toBe('Left two is a full line|');
  });

  it('keeps to the page when the pointer leaves it', async () => {
    const { caretAt } = await open(COLUMNS);
    expect(caretAt(-200, 124, 'Left two')).toBe('|');
    expect(caretAt(250, 900, 'Left two')).toBe('Left four is a line|');
  });

  it('is not drawn to a watermark set across the lines', async () => {
    const { doc, span, caretAt } = await open([...COLUMNS, [80, 200, 14, 'A sloping watermark']]);
    span('A sloping').setAttribute(
      'style',
      `${span('A sloping').getAttribute('style')};transform:rotate(-45deg) scale(2)`,
    );
    const { bottom, top } = span('Left three').getBoundingClientRect();
    const watermark = span('A sloping').getBoundingClientRect();
    const x = watermark.right - 5;
    expect(doc.elementFromPoint(x, (top + bottom) / 2)).not.toBe(span('A sloping'));
    expect(watermark.top).toBeLessThan(top);
    expect(watermark.bottom).toBeGreaterThan(bottom);
    expect(caretAt(x, (top + bottom) / 2, 'Left two')).toBe('Left three|');
  });

  it('reads a subscript as part of its line', async () => {
    const { span, caretAt } = await open([
      [60, 100, 14, 'The weight w'],
      [142, 104, 9, 'ij'],
      [152, 100, 14, 'of every token'],
      [60, 124, 14, 'and the next line of it'],
    ]);
    const { bottom } = span('ij').getBoundingClientRect();
    expect(caretAt(320, bottom - 1, 'The weight')).toBe('of every token|');
  });
});
