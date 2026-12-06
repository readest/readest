import { afterEach, describe, expect, it } from 'vitest';
import { Overlayer } from 'foliate-js/overlayer.js';

// readest/readest#8117: with line spacing tighter than the font's box, the
// text boxes of consecutive lines overlap. A selection over two lines whose
// end on the second line sits just before (or just past) its start on the
// first looked like one line to the highlight's line merge, so it painted
// both lines in full, text outside the selection included. How much the
// lines overlap depends on the font: about 10% for a serif at line spacing
// 1, over half for Noto Sans Arabic, Myanmar or Nastaliq at 1.2. The cases
// set the line height from the font's measured box, so each gets its
// overlap whatever fonts the machine has.

type Box = { left: number; top: number; right: number; bottom: number };

const TEXT =
  'The Epicureans and their chief rivals, the Stoics, call this a Cradle Argument, ' +
  'according to which we can read the fundamental motivation of a human being.';

const frames: HTMLElement[] = [];

const mount = async (vertical: boolean, overlap: number) => {
  const wrap = document.createElement('div');
  wrap.style.cssText = 'position:relative;width:560px;height:320px';
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'border:0;width:560px;height:320px;display:block';
  wrap.append(iframe);
  document.body.append(wrap);
  frames.push(wrap);
  const doc = iframe.contentDocument!;
  doc.open();
  doc.write(`<!doctype html><html><head><meta charset="utf-8"><style>
    html { font-size: 20px; }
    body { margin: 20px; width: 500px; }
    p { margin: 0; }
    ${vertical ? 'html { writing-mode: vertical-rl; } body { height: 240px; width: auto; }' : ''}
    </style></head><body><p>${TEXT}</p></body></html>`);
  doc.close();
  await doc.fonts.ready;
  const node = doc.querySelector('p')!.firstChild as Text;
  const range = doc.createRange();
  range.setStart(node, 0);
  range.setEnd(node, 1);
  const { width, height } = range.getBoundingClientRect();
  const box = vertical ? width : height;
  doc.documentElement.style.lineHeight = `${box * (1 - overlap)}px`;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return { wrap, doc, node };
};

// The box of every character, with the line it sits on. WebKit gives the
// space ending a vertical line no box; it sits on no line.
const charBoxes = (node: Text, vertical: boolean) => {
  const range = node.ownerDocument.createRange();
  const lineKeys: number[] = [];
  return Array.from(node.data, (char, i) => {
    range.setStart(node, i);
    range.setEnd(node, i + 1);
    const { left, top, right, bottom, width, height } = range.getBoundingClientRect();
    if (!width && !height) return { char, i, line: -1, box: { left, top, right, bottom } };
    const key = Math.round(vertical ? left : top);
    if (!lineKeys.includes(key)) lineKeys.push(key);
    return { char, i, line: lineKeys.indexOf(key), box: { left, top, right, bottom } };
  });
};

const paint = (doc: Document, wrap: HTMLElement, range: Range, vertical: boolean) => {
  const overlayer = new Overlayer(doc);
  wrap.append(overlayer.element);
  overlayer.add('selection', range, Overlayer.highlight, { color: 'blue', vertical });
  return Array.from(overlayer.element.querySelectorAll('g > *'), (el) => {
    const { x, y, width, height } = (el as SVGGraphicsElement).getBBox();
    return { left: x, top: y, right: x + width, bottom: y + height };
  });
};

const covered = (shapes: Box[], x: number, y: number) =>
  shapes.some((s) => x >= s.left && x <= s.right && y >= s.top && y <= s.bottom);

const cases = [
  { name: 'lines overlap 10%, ends just before its start', overlap: 0.1, end: 'before' },
  { name: 'lines overlap 10%, ends just past its start', overlap: 0.1, end: 'past' },
  { name: 'lines overlap 55%, ends just before its start', overlap: 0.55, end: 'before' },
  { name: 'lines overlap 55%, ends just past its start', overlap: 0.55, end: 'past' },
  {
    name: 'vertical-rl, lines overlap 10%, ends just before its start',
    overlap: 0.1,
    end: 'before',
    vertical: true,
  },
  {
    name: 'vertical-rl, lines overlap 55%, ends just before its start',
    overlap: 0.55,
    end: 'before',
    vertical: true,
  },
] as const;

describe('Overlayer highlight over two tightly spaced lines (#8117)', () => {
  afterEach(() => {
    for (const el of frames.splice(0)) el.remove();
  });

  it.each(cases)('paints only the selected text: $name', async (c) => {
    const vertical = 'vertical' in c && c.vertical;
    const { wrap, doc, node } = await mount(vertical, c.overlap);
    const [alongStart, alongEnd, crossStart, crossEnd] = vertical
      ? (['top', 'bottom', 'left', 'right'] as const)
      : (['left', 'right', 'top', 'bottom'] as const);
    const chars = charBoxes(node, vertical);
    const line1 = chars.filter((ch) => ch.line === 0 && ch.char.trim());
    const line2 = chars.filter((ch) => ch.line === 1 && ch.char.trim());

    // The trigger: consecutive lines whose boxes overlap across the line.
    const [first1, first2] = [line1[0]!.box, line2[0]!.box];
    const [lo, hi] = vertical ? [first2, first1] : [first1, first2];
    const box = first1[crossEnd] - first1[crossStart];
    expect((lo[crossEnd] - hi[crossStart]) / box, 'lines overlap across').toBeCloseTo(c.overlap, 1);

    // Start at a word in the middle of the first line, and end at the
    // character of the second line right before or past it.
    const startChar = line1.find((ch, k) => k > line1.length / 2 && chars[ch.i - 1]?.char === ' ')!;
    const startAt = startChar.box[alongStart];
    const endChar =
      c.end === 'before'
        ? line2.filter((ch) => ch.box[alongEnd] <= startAt).at(-1)!
        : line2.find((ch) => ch.box[alongEnd] > startAt)!;
    const range = doc.createRange();
    range.setStart(node, startChar.i);
    range.setEnd(node, endChar.i + 1);

    // Probe each character near the side of its box away from the other
    // line, which the other line's box doesn't reach.
    const shapes = paint(doc, wrap, range, vertical);
    for (const ch of [...line1, ...line2]) {
      const along = (ch.box[alongStart] + ch.box[alongEnd]) / 2;
      const outerStart = (ch.line === 0) !== vertical;
      const cross = outerStart ? ch.box[crossStart] + box / 5 : ch.box[crossEnd] - box / 5;
      const [x, y] = vertical ? [cross, along] : [along, cross];
      const inside = ch.i >= startChar.i && ch.i <= endChar.i;
      expect(
        covered(shapes, x, y),
        `"${ch.char}" at ${ch.i} (range ${startChar.i}–${endChar.i}) ${inside ? 'unpainted' : 'painted'}`,
      ).toBe(inside);
    }
  });
});
