import { afterEach, describe, expect, it, vi } from 'vitest';

import { createInkAnchoring } from '@/app/reader/utils/inkAnchoring';
import { InkNotes, type MarginNote } from '@/app/reader/utils/inkNotes';
import { boundsOf, isNoteShape } from '@/services/handwriting/anchor';
import type { InkPoint, InkStroke } from '@/services/handwriting/model';
import type { FoliateView } from '@/types/view';

// Text is laid out again for another font size, margin or screen. What a
// drawing says about the text has to survive that: a box is still a box around
// its words, an arrow still goes from one word to the other.

let frame: HTMLIFrameElement | null = null;

afterEach(() => {
  frame?.remove();
  frame = null;
});

const PAGE = { left: 0, top: 0, width: 600, height: 700 };
const TEXT =
  'So she was considering in her own mind, as well as she could, for the hot day made her feel ' +
  'very sleepy and stupid, whether the pleasure of making a daisy-chain would be worth the ' +
  'trouble of getting up and picking the daisies, when suddenly a White Rabbit with pink eyes ' +
  'ran close by her. There was nothing so very remarkable in that.';

type Point = [number, number];

const setup = async (content = TEXT, dir = 'ltr') => {
  frame = document.createElement('iframe');
  frame.setAttribute(
    'style',
    `position:absolute;left:0;top:0;width:${PAGE.width}px;height:${PAGE.height}px;border:0`,
  );
  frame.srcdoc = `<html dir="${dir}"><body><p style="margin:0">${content}</p></body></html>`;
  const loaded = new Promise((resolve) => frame!.addEventListener('load', resolve, { once: true }));
  document.body.append(frame);
  await loaded;
  const doc = frame.contentDocument!;
  const text = doc.querySelector('p')!.firstChild as Text;
  const layOut = (font: number, margin: number) =>
    doc.body.setAttribute(
      'style',
      `margin:0;padding:20px ${margin}px;font:${font}px/1.6 serif;text-align:justify`,
    );
  layOut(18, 90);

  const ranges: Range[] = [];
  const view = {
    renderer: { getContents: () => [{ index: 0, doc }], scrolled: true },
    // The same for the same range, as a CFI is.
    getCFI: (_index: number, range: Range) => {
      const known = ranges.findIndex(
        (other) =>
          !other.compareBoundaryPoints(Range.START_TO_START, range) &&
          !other.compareBoundaryPoints(Range.END_TO_END, range),
      );
      return `range:${known < 0 ? ranges.push(range.cloneRange()) - 1 : known}`;
    },
    resolveCFI: (cfi: string) => ({
      index: 0,
      anchor: () => ranges[Number(cfi.slice('range:'.length))]!,
    }),
  } as unknown as FoliateView;

  const linesOf = (words: string) => {
    const range = doc.createRange();
    const start = content.indexOf(words);
    range.setStart(text, start);
    range.setEnd(text, start + words.length);
    return [...range.getClientRects()].filter(({ width }) => width > 0);
  };
  const boxOf = (words: string) => linesOf(words)[0]!;

  let strokes: InkStroke[] = [];
  const notes = new InkNotes();
  /** Lays out the margin notes, as the reader does before the lines that lead to them. */
  const placeNotes = (drawing: boolean) => {
    const anchoring = createInkAnchoring(view, 0, PAGE)!;
    const byId = new Map<string, MarginNote>();
    for (const stroke of strokes.filter(({ shape }) => isNoteShape(shape))) {
      const id = stroke.session!;
      const note = byId.get(id) ?? { id, strokes: [], frame: anchoring.noteFrameOf(stroke)! };
      byId.set(id, { ...note, strokes: [...note.strokes, stroke] });
    }
    return notes.place([...byId.values()], drawing, true);
  };
  /** Draws strokes right after one another, as the pen does. */
  const draw = (...drawn: Point[][]) => {
    for (const points of drawn) {
      placeNotes(true);
      const anchoring = createInkAnchoring(view, 0, PAGE, doc, notes)!;
      const {
        changes = [],
        joins,
        ...pinned
      } = anchoring.pin(
        points.map(([x, y]): InkPoint => [x / PAGE.width, y / PAGE.height]),
        strokes,
        new Set(strokes.map(({ id }) => id)),
      )!;
      const changed = new Map(changes.map((stroke) => [stroke.id, stroke]));
      strokes = strokes.map((stroke) => changed.get(stroke.id) ?? stroke);
      const id = `s${strokes.length}`;
      const session = joins?.drawing ?? id;
      strokes.push({ id, session, color: '#000', width: 0.004, ...pinned });
    }
  };
  /** Each stroke's pieces where they show now, in CSS px. */
  const shown = () => {
    const anchoring = createInkAnchoring(view, 0, PAGE, doc, notes)!;
    return strokes.map((stroke) =>
      anchoring
        .place(stroke)!
        .map((piece) => piece.map(([x, y]): Point => [x * PAGE.width, y * PAGE.height])),
    );
  };
  return { doc, layOut, linesOf, boxOf, draw, shown, placeNotes };
};

const line = (x0: number, y0: number, x1: number, y1: number): Point[] =>
  Array.from({ length: 13 }, (_, i) => [x0 + ((x1 - x0) * i) / 12, y0 + ((y1 - y0) * i) / 12]);

const circle = ({ left, top, width, height }: DOMRect): Point[] =>
  Array.from({ length: 33 }, (_, i) => {
    const a = (i / 32) * 2 * Math.PI;
    return [
      left + width / 2 + (width / 2 + 7) * Math.cos(a),
      top + height / 2 + (height / 2 + 5) * Math.sin(a),
    ];
  });

const box = ({ left, top, right, bottom }: DOMRect) => [
  line(left - 5, top - 3, right + 5, top - 3),
  line(right + 5, top - 3, right + 5, bottom + 3),
  line(left - 5, bottom + 3, right + 5, bottom + 3),
  line(left - 5, top - 3, left - 5, bottom + 3),
];

const arrow = (from: Point, to: Point) => {
  const back = Math.atan2(from[1] - to[1], from[0] - to[0]);
  const barb = (turn: number) =>
    line(to[0] + 11 * Math.cos(back + turn), to[1] + 11 * Math.sin(back + turn), ...to);
  return [line(...from, ...to), barb(0.5), barb(-0.5)];
};

/** A line bowed to one side by a third of its length. */
const bowed = (from: Point, to: Point) => {
  const [across, down] = [to[0] - from[0], to[1] - from[1]];
  return Array.from({ length: 25 }, (_, i): Point => {
    const [t, bow] = [i / 24, (4 / 3) * (i / 24) * (1 - i / 24)];
    return [from[0] + across * t - down * bow, from[1] + down * t + across * bow];
  });
};

/** How far each side of an arrow's head is turned from its line, in radians. */
const turnsOf = (shaft: Point[], head: Point[][]) => {
  const tip = shaft.at(-1)!;
  const way = ([x, y]: Point) => Math.atan2(y - tip[1], x - tip[0]);
  const back = way(shaft.findLast((point) => far(point, tip) > 8)!);
  return head.map((barb) => {
    const turn = way(barb[0]!) - back;
    return Math.atan2(Math.sin(turn), Math.cos(turn));
  });
};

const chordLength = (ink: Point[]) => far(ink[0]!, ink.at(-1)!);
const far = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const middleOf = ({ left, top, width, height }: DOMRect): Point => [
  left + width / 2,
  top + height / 2,
];

/** How far ink lies outside a box, in px. */
const outside = (ink: Point[], { left, top, right, bottom }: DOMRect) => {
  const drawn = boundsOf(ink);
  return Math.max(
    left - drawn.left,
    top - drawn.top,
    drawn.left + drawn.width - right,
    drawn.top + drawn.height - bottom,
  );
};

const LAYOUTS = [
  ['a larger font', 25, 90],
  ['a smaller font', 14, 90],
  ['narrow margins', 18, 20],
  ['a narrow column', 18, 190],
] as const;

describe('a drawing keeps its meaning when the text is laid out again', () => {
  it.each(LAYOUTS)('a circled phrase in %s', async (_, font, margin) => {
    const { layOut, linesOf, boxOf, draw, shown } = await setup();
    const phrase = 'the hot day made her feel';
    expect(linesOf(phrase), 'it is on one line').toHaveLength(1);
    draw(circle(boxOf(phrase)));

    layOut(font, margin);

    const lines = linesOf(phrase);
    expect(lines, 'and wraps now').toHaveLength(2);
    const pieces = shown()[0]!;
    for (const piece of pieces) {
      const over = lines.map((rect) => outside(piece, rect));
      expect(Math.min(...over), 'each piece is around its words only').toBeLessThan(font);
    }
    for (const rect of lines) {
      const marked = pieces.some((piece) => outside(piece, rect) < font);
      expect(marked, 'the words on each line are marked').toBe(true);
    }
  });

  // The first part of a phrase is at the left end of its line there, and the
  // rest at the right of the next.
  it('a circled phrase that wraps in right to left text', async () => {
    const words = 'אבג דהו זחט יכל מנס עפצ קרש תאב גדה וזח'.split(' ');
    const { layOut, linesOf, boxOf, draw, shown } = await setup(words.join(' ').repeat(4), 'rtl');
    const phrase = words.slice(1, 9).join(' ');
    expect(linesOf(phrase), 'it is on one line').toHaveLength(1);
    draw(circle(boxOf(phrase)));

    layOut(18, 190);

    const [first, second] = linesOf(phrase);
    expect(second, 'and wraps now').toBeDefined();
    const xs = (rect: DOMRect) =>
      shown()[0]!
        .filter((piece) => outside(piece, rect) < 18)
        .flat()
        .map(([x]) => x);
    expect(Math.max(...xs(first!)), 'closed where it starts').toBeGreaterThan(first!.right + 4);
    expect(Math.min(...xs(first!)), 'open at the end of its line').toBeCloseTo(first!.left, 0);
    expect(Math.max(...xs(second!)), 'going on from the next').toBeCloseTo(second!.right, 0);
    expect(Math.min(...xs(second!)), 'closed where it ends').toBeLessThan(second!.left - 4);
  });

  it.each(LAYOUTS)('a box in four strokes in %s', async (_, font, margin) => {
    const { layOut, linesOf, boxOf, draw, shown } = await setup();
    const words = 'hot day made her';
    draw(...box(boxOf(words)));

    layOut(font, margin);

    const lines = linesOf(words);
    for (const piece of shown().flat()) {
      const over = lines.map((rect) => outside(piece, rect));
      expect(Math.min(...over), 'each side is around the words').toBeLessThan(font);
    }
  });

  it.each(LAYOUTS)('a box around the last words of a line in %s', async (_, font, margin) => {
    const { layOut, linesOf, boxOf, draw, shown } = await setup();
    const words = 'sleepy and';
    expect(boxOf(words).right, 'its side is in the margin').toBeCloseTo(PAGE.width - 90, 0);
    draw(...box(boxOf(words)));

    layOut(font, margin);

    const lines = linesOf(words);
    for (const piece of shown().flat()) {
      const over = lines.map((rect) => outside(piece, rect));
      expect(Math.min(...over), 'each side is around the words').toBeLessThan(font);
    }
  });

  // Too short to be told from a letter until it has a head.
  it.each(LAYOUTS)('an arrow from one line to the next in %s', async (_, font, margin) => {
    const { layOut, boxOf, draw, shown } = await setup();
    const words = ['mind', 'sleepy'] as const;
    const [above, below] = words.map(boxOf);
    const ends = (a: DOMRect, b: DOMRect): [Point, Point] => [
      [middleOf(a)[0], a.bottom],
      [middleOf(b)[0], b.top],
    ];
    draw(...arrow(...ends(above!, below!)));

    layOut(font, margin);

    const [from, to] = ends(...(words.map(boxOf) as [DOMRect, DOMRect]));
    const [shaft] = shown().map(([piece]) => piece!);
    expect(far(shaft!.at(0)!, from), 'it starts at its word').toBeLessThan(font);
    expect(far(shaft!.at(-1)!, to), 'it ends at the other').toBeLessThan(font);
  });

  it.each(LAYOUTS)('an arrow from word to word in %s', async (_, font, margin) => {
    const { layOut, boxOf, draw, shown } = await setup();
    const from = middleOf(boxOf('considering'));
    const to = middleOf(boxOf('trouble'));
    draw(...arrow(from, to));

    layOut(font, margin);

    const [start, end] = [middleOf(boxOf('considering')), middleOf(boxOf('trouble'))];
    const [shaft, ...barbs] = shown().map(([piece]) => piece!);
    expect(far(shaft!.at(0)!, start), 'it starts at its word').toBeLessThan(font);
    expect(far(shaft!.at(-1)!, end), 'it ends at the other').toBeLessThan(font);
    for (const ink of barbs) {
      expect(far(ink.at(-1)!, shaft!.at(-1)!), 'the head is at its tip').toBeLessThan(2);
      expect(far(ink[0]!, start), 'and points away from the start').toBeLessThan(far(start, end));
    }
  });

  it.each(LAYOUTS)('letters written over a caret in %s', async (_, font, margin) => {
    const { layOut, boxOf, draw, shown } = await setup();
    const { right: x, top, bottom } = boxOf('hot');
    const letters = [0, 1, 2, 3].map((i) => line(x - 14 + i * 8, top - 9, x - 10 + i * 8, top - 1));
    draw([...line(x - 6, bottom + 5, x, bottom - 6), ...line(x, bottom - 6, x + 6, bottom + 5)]);
    draw(...letters);

    layOut(font, margin);

    const ink = shown().flat(2);
    const { width, height } = boundsOf(ink);
    const scale = font / 18;
    expect(width, 'they stay together').toBeLessThan(40 * scale);
    expect(height).toBeLessThan(50 * scale);
    expect(far(shown()[0]![0]![12]!, [boxOf('hot').right, boxOf('hot').bottom])).toBeLessThan(font);
  });

  it.each(LAYOUTS)('two lines crossing out a passage in %s', async (_, font, margin) => {
    const { layOut, linesOf, boxOf, draw, shown } = await setup();
    const passage = 'considering in her own mind, as well as she could, for the hot day made her';
    const [first, last] = [boxOf('considering'), boxOf('made her')];
    const [left, right] = [Math.min(first.left, last.left), Math.max(first.right, last.right)];
    draw(line(left, first.top, right, last.bottom), line(right, first.top, left, last.bottom));

    layOut(font, margin);

    const [a, b] = shown().map(([piece]) => boundsOf(piece!));
    expect(a!.top, 'both still start level').toBeCloseTo(b!.top, -1);
    expect(a!.top + a!.height, 'and end level').toBeCloseTo(b!.top + b!.height, -1);
    const lines = linesOf(passage);
    expect(a!.top, 'over the passage').toBeLessThan(lines[0]!.bottom);
    expect(a!.top + a!.height).toBeGreaterThan(lines.at(-1)!.top);
  });

  it.each(LAYOUTS)('letters written across the text in %s', async (_, font, margin) => {
    const { layOut, boxOf, draw, shown } = await setup();
    const { left: x, top: y } = boxOf('stupid');
    // NO, two and a half lines tall.
    draw(
      line(x, y + 56, x, y),
      line(x, y, x + 34, y + 56),
      line(x + 34, y + 56, x + 34, y),
      circle(new DOMRect(x + 52, y + 5, 26, 46)),
    );
    const was = boundsOf(shown().flat(2));

    layOut(font, margin);

    const now = boundsOf(shown().flat(2));
    const scale = now.height / was.height;
    expect(scale, 'they grow with the font').toBeCloseTo(font / 18, 0.5);
    expect(now.width / was.width, 'and stay as written').toBeCloseTo(scale, 1);
  });

  it.each(LAYOUTS)('a word that goes on into the margin in %s', async (_, font, margin) => {
    const { layOut, boxOf, draw, shown } = await setup();
    const { right, top } = boxOf('sleepy and');
    const [x, y] = [right - 42, top - 6];
    draw(
      ...[0, 1, 2].map((i) => line(x + i * 16, y, x + 8 + i * 16, y + 34)),
      line(right + 8, y, right + 12, y + 24),
      line(right + 12, y + 32, right + 13, y + 33),
    );
    const was = boundsOf(shown().flat(2));

    layOut(font, margin);

    const now = boundsOf(shown().flat(2));
    expect(now.width / was.width, 'it stays in one piece').toBeCloseTo(font / 18, 0.5);
  });

  it.each(LAYOUTS)('an arrow from the end of a line to a note in %s', async (_, font, margin) => {
    const { layOut, linesOf, boxOf, draw, shown, placeNotes } = await setup();
    const word = boxOf('sleepy and');
    const tip: Point = [word.right + 18, word.top - 12];
    draw(...arrow([word.right - 1, word.top + 8], tip));
    const at = tip[0] + 8;
    draw(...[0, 1, 2].map((i) => line(at + i * 9, tip[1] - 6, at + 4 + i * 9, tip[1] + 6)));

    layOut(font, margin);

    const [note] = placeNotes(false);
    const [shaft, ...barbs] = shown().map(([piece]) => piece!);
    const [from] = linesOf('and stupid');
    expect(outside([shaft!.at(0)!], from!), 'from its word').toBeLessThan(font / 2);
    const { left, top, width, height } = note!.rect;
    const mark = new DOMRect(left, top, width, height);
    expect(outside([shaft!.at(-1)!], mark), 'to the note, or its mark').toBeLessThan(font * 1.5);
    for (const barb of barbs.slice(0, 2)) {
      expect(far(barb.at(-1)!, shaft!.at(-1)!), 'the head is at its tip').toBeLessThan(2);
      expect(chordLength(barb), 'and is no larger').toBeLessThan((11 * font) / 18 + 1);
    }
  });

  it.each(LAYOUTS)('a word written over a crossed out one in %s', async (_, font, margin) => {
    const { layOut, boxOf, draw, shown } = await setup();
    const { left, right, top, bottom } = boxOf('pleasure');
    draw(line(left, bottom, right, top), line(left, top, right, bottom));
    draw(...[0, 1, 2].map((i) => line(left + 5 + i * 9, top - 12, left + 9 + i * 9, top - 2)));

    layOut(font, margin);

    const word = boxOf('pleasure');
    for (const letter of shown().slice(2).flat()) {
      expect(outside(letter, word), 'it is over that word').toBeLessThan(font);
    }
  });

  it.each(LAYOUTS)('a bracket beside a passage in %s', async (_, font, margin) => {
    const { layOut, boxOf, draw, shown } = await setup();
    const x = PAGE.width - 90 + 8;
    const [first, last] = [boxOf('So she'), boxOf('worth')];
    draw([
      ...line(x, first.top, x + 6, first.top),
      ...line(x + 6, first.top, x + 6, last.bottom),
      ...line(x + 6, last.bottom, x, last.bottom),
    ]);

    layOut(font, margin);

    const { top, height } = boundsOf(shown()[0]![0]!);
    expect(Math.abs(top - boxOf('So she').top), 'from its first line').toBeLessThan(font / 2);
    const end = boxOf('the daisies').bottom;
    expect(Math.abs(top + height - end), 'to its last').toBeLessThan(font / 2);
  });

  it.each(LAYOUTS)('an arrow from a word to a note in %s', async (_, font, margin) => {
    const { layOut, boxOf, draw, shown, placeNotes } = await setup();
    const word = boxOf('sleepy');
    const tip: Point = [PAGE.width - 90 + 16, word.top - 20];
    draw(line(word.right, word.top + 4, ...tip));
    const at = tip[0] + 10;
    draw(...[0, 1, 2].map((i) => line(at + i * 9, tip[1] - 6, at + 4 + i * 9, tip[1] + 6)));

    layOut(font, margin);

    const [note] = placeNotes(false);
    const [arrow] = shown()[0]!;
    const from = boxOf('sleepy');
    expect(far(arrow!.at(0)!, [from.right, from.top]), 'from the word').toBeLessThan(font);
    const { left, top, width, height } = note!.rect;
    const mark = new DOMRect(left, top, width, height);
    expect(outside([arrow!.at(-1)!], mark), 'to the note, or its mark').toBeLessThan(font * 1.5);
  });

  it('keeps every one of them where it was drawn until then', async () => {
    const { boxOf, draw, shown } = await setup();
    const drawn = [
      circle(boxOf('making a daisy')),
      ...box(boxOf('White Rabbit')),
      line(...middleOf(boxOf('considering')), ...middleOf(boxOf('trouble'))),
    ];
    draw(...drawn);

    shown().forEach((pieces, i) => {
      expect(pieces, 'in one piece').toHaveLength(1);
      const [now, was] = [boundsOf(pieces[0]!), boundsOf(drawn[i]!)];
      for (const key of ['left', 'top', 'width', 'height'] as const) {
        expect(Math.abs(now[key] - was[key]), `stroke ${i}, ${key}`).toBeLessThan(0.5);
      }
    });
  });

  it('leaves an underline and a circle drawn after it to their own words', async () => {
    const { layOut, boxOf, draw, shown } = await setup();
    const under = boxOf('very sleepy');
    draw(line(under.left, under.bottom + 1, under.right, under.bottom + 1));
    draw(circle(boxOf('pleasure')));

    layOut(14, 90);

    const [underline, ring] = shown().map(([piece]) => piece!);
    expect(outside(underline!, boxOf('very sleepy'))).toBeLessThan(8);
    expect(outside(ring!, boxOf('pleasure'))).toBeLessThan(14);
  });

  it('an arrow between words of one line that wraps', async () => {
    const { layOut, boxOf, draw, shown } = await setup();
    const words = ['hot', 'feel'] as const;
    const above = (word: string): Point => [middleOf(boxOf(word))[0], boxOf(word).top + 3];
    const [from, to] = words.map(above) as [Point, Point];
    expect(from[1], 'they are on one line').toBe(to[1]);
    draw(...arrow(from, to));

    layOut(25, 90);

    const [start, end] = words.map(above) as [Point, Point];
    expect(end[1], 'and on two now').toBeGreaterThan(start[1]);
    const [shaft] = shown()[0]!;
    expect(far(shaft!.at(0)!, start), 'it starts at its word').toBeLessThan(25);
    expect(far(shaft!.at(-1)!, end), 'it ends at the other').toBeLessThan(25);
  });

  it('a head drawn after the text moved', async () => {
    const { layOut, boxOf, draw, shown } = await setup();
    draw(line(...middleOf(boxOf('considering')), ...middleOf(boxOf('trouble'))));
    layOut(14, 90);
    const [shaft] = shown()[0]!;
    const [, ...barbs] = arrow(shaft!.at(0)!, shaft!.at(-1)!);
    draw(...barbs);

    for (const [font, margin] of [
      [14, 90],
      [18, 190],
    ] as const) {
      layOut(font, margin);
      const [line, ...head] = shown().map(([piece]) => piece!);
      for (const barb of head) {
        expect(far(barb.at(-1)!, line!.at(-1)!), 'it stays at the tip').toBeLessThan(2);
      }
    }
  });

  it('a line to one of two notes beside the same character', async () => {
    const { layOut, boxOf, draw, shown, placeNotes } = await setup('W');
    const { left, right, top, bottom } = boxOf('W');
    const letters = (x: number) =>
      [0, 1, 2].map((i) => line(x + i * 9, top + 4, x + 4 + i * 9, bottom - 4));
    draw(...letters(left - 60));
    draw(...letters(PAGE.width - 60));
    const [x, y] = [PAGE.width / 2, top + 50];
    draw([...line(right - 2, top + 8, x, y), ...line(x, y, PAGE.width - 64, top + 8)]);

    layOut(18, 20);

    const placed = placeNotes(false);
    expect(placed, 'two notes').toHaveLength(2);
    const [shaft] = shown().at(-1)!;
    expect(shaft!.at(-1)![0], 'it leads to the one on the right').toBeGreaterThan(PAGE.width / 2);
  });

  it('the head of a curved arrow that gets much longer', async () => {
    const { layOut, boxOf, draw, shown } = await setup();
    layOut(14, 20);
    const [from, to] = [middleOf(boxOf('considering')), middleOf(boxOf('daisies'))];
    const curve = bowed(from, to);
    draw(curve, ...arrow(curve.at(-4)!, to).slice(1));
    const turns = () => {
      const [shaft, ...head] = shown().map(([piece]) => piece!);
      return turnsOf(shaft!, head);
    };
    const drawn = turns();
    const length = chordLength(shown()[0]![0]!);

    layOut(25, 190);

    expect(chordLength(shown()[0]![0]!), 'it is longer').toBeGreaterThan(length * 2);
    turns().forEach((turn, i) =>
      expect(Math.abs(turn - drawn[i]!), 'a side of the head turned').toBeLessThan(0.12),
    );
  });

  it('the head of a curved arrow that a note is then written at', async () => {
    const { layOut, boxOf, draw, shown, placeNotes } = await setup();
    const word = boxOf('sleepy');
    const tip: Point = [PAGE.width - 90 + 16, word.top - 20];
    const curve = bowed([word.right, word.top + 4], tip);
    const [, first, second] = arrow(curve.at(-4)!, tip);
    const at = tip[0] + 10;
    draw(curve, first!, line(at, tip[1] - 6, at + 4, tip[1] + 6), second!);
    const turns = () => {
      const [shaft, one, , other] = shown().map(([piece]) => piece!);
      return turnsOf(shaft!, [one!, other!]);
    };
    const drawn = turns();

    layOut(14, 90);
    placeNotes(false);

    turns().forEach((turn, i) =>
      expect(Math.abs(turn - drawn[i]!), 'a side of the head turned').toBeLessThan(0.12),
    );
  });

  it('looks up no more text for a mark that almost closes', async () => {
    const { doc, boxOf, draw } = await setup();
    const { left, top } = boxOf('stupid');
    const oval = circle(new DOMRect(left + 80, top, 6, 90));
    oval[oval.length - 1]![1] += 1e-4;
    const lookUp = vi.spyOn(doc, 'elementFromPoint');
    draw(oval);
    expect(lookUp.mock.calls.length).toBeLessThan(2000);
  });
});
