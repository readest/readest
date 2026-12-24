import { boundsOf } from './anchor';
import type { InkPoint } from './model';

/**
 * Handwriting as words. Finds the lines and words of a note from where its
 * strokes are and the order they were drawn in, with no text recognition, so
 * a margin note can be wrapped to another width the way typed text is.
 * Coordinates are CSS px.
 */

interface Word {
  /** Its strokes, by their place in the list. */
  strokes: number[];
  left: number;
  right: number;
}

interface Line {
  words: Word[];
  /** Where its letters stand. */
  base: number;
}

const median = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / (values.length || 1);

const boxOf = (points: InkPoint[]) => {
  const { left, top, width, height } = boundsOf(points);
  return { left, top, right: left + width, bottom: top + height, height };
};

/** Lines and words in reading order, and the height of a letter. */
export const findWords = (strokes: InkPoint[][]): { lines: Line[]; letter: number } => {
  const boxes = strokes.map(boxOf);
  const letter = median(boxes.map((b) => b.height).filter((height) => height > 2)) || 10;
  // Dots, crossbars and underlines go to a line once the letters have made them.
  const isSmall = (b: (typeof boxes)[0]) => b.height < letter * 0.45;

  const lines: { strokes: number[]; tops: number[]; bases: number[] }[] = [];
  const lineOf: (typeof lines)[0][] = [];
  let now: (typeof lines)[0] | undefined;
  let last: (typeof boxes)[0] | undefined;
  boxes.forEach((b, i) => {
    if (isSmall(b)) return;
    // The order settles what position alone can't: letters stay on the line
    // being written until the pen goes back to the start, down or far away.
    const back = !!last && b.left < last.left - letter * 1.5;
    const down = !!now && b.bottom > median(now.bases) + letter * 0.9;
    const away = !last || b.left > last.right + letter * 6;
    if (!now || back || away || b.top > median(now.bases)) {
      let best: typeof now;
      let most = 0.4;
      for (const line of lines) {
        if (back && down && line === now) continue;
        const [top, base] = [median(line.tops), median(line.bases)];
        const shared = Math.min(b.bottom, base) - Math.max(b.top, top);
        const share = shared / Math.min(b.height, base - top);
        if (share > most) [most, best] = [share, line];
      }
      if (!best) lines.push((best = { strokes: [], tops: [], bases: [] }));
      now = best;
    }
    now.strokes.push(i);
    now.tops.push(b.top);
    now.bases.push(b.bottom);
    lineOf[i] = now;
    last = b;
  });
  let written: typeof now;
  boxes.forEach((b, i) => {
    written = lineOf[i] ?? written;
    if (lineOf[i]) return;
    const y = (b.top + b.bottom) / 2;
    const reach = letter * 0.8;
    const off = (line: (typeof lines)[0]) =>
      Math.max(median(line.tops) - reach - y, y - median(line.bases) - reach, 0);
    let best = written && !off(written) ? written : undefined;
    if (!best) for (const line of lines) if (!best || off(line) < off(best)) best = line;
    if (!best || off(best) > letter) {
      lines.push((best = { strokes: [], tops: [b.top], bases: [b.bottom] }));
    }
    best.strokes.push(i);
  });

  const rows = lines.map((line) => {
    let right = -Infinity;
    return [...line.strokes]
      .sort((a, b) => boxes[a]!.left - boxes[b]!.left)
      .map((stroke) => {
        const { left, right: end } = boxes[stroke]!;
        const gap = left - right;
        right = Math.max(right, end);
        return { stroke, left, right: end, gap };
      });
  });
  // Gaps come in two sizes, inside words and between them: split where they part.
  const gaps = rows.flatMap((row) => row.slice(1).map(({ gap }) => Math.max(0, gap)));
  let split = letter * 0.6;
  if (gaps.some((gap) => gap > split)) {
    for (let i = 0; i < 8; i++) {
      const inside = mean(gaps.filter((gap) => gap <= split));
      const between = mean(gaps.filter((gap) => gap > split));
      split = Math.min(letter * 1.2, Math.max(letter * 0.4, (inside + between) / 2));
    }
  }
  const found = lines.map((line, i): Line => {
    const words: Word[] = [];
    for (const { stroke, left, right, gap } of rows[i]!) {
      const word = words.at(-1);
      if (word && gap < split) {
        word.strokes.push(stroke);
        word.right = Math.max(word.right, right);
      } else words.push({ strokes: [stroke], left, right });
    }
    return { words, base: median(line.bases) };
  });
  return { lines: found.sort((a, b) => a.base - b.base), letter };
};

/** Where a note's strokes go: each is moved, then all are scaled. */
export interface WrappedInk {
  moves: [number, number][];
  scale: number;
  /** What it covers once moved, before scaling. */
  left: number;
  top: number;
  /** Its size once moved and scaled. */
  width: number;
  height: number;
}

/**
 * Lays a note out in `width`. As written while it fits, unless `always` says
 * that the width is one the reader set. A drawing, or writing whose words can't
 * be told (`byWords` false), shrinks; words move, and shrink only when the
 * widest one doesn't fit.
 */
export const wrapInk = (
  strokes: InkPoint[][],
  width: number,
  { always = false, byWords = true } = {},
): WrappedInk => {
  const all = boxOf(strokes.flat());
  const placed = (moves: [number, number][], fits: number): WrappedInk => {
    const box = boxOf(
      strokes.flatMap((points, i) =>
        points.map(([x, y]): InkPoint => [x + moves[i]![0], y + moves[i]![1]]),
      ),
    );
    const scale = Math.min(1, width / fits);
    return {
      moves,
      scale,
      left: box.left,
      top: box.top,
      width: (box.right - box.left) * scale,
      height: box.height * scale,
    };
  };
  const natural = all.right - all.left;
  const moves = strokes.map((): [number, number] => [0, 0]);
  if (natural <= width && !always) return placed(moves, width);

  const { lines, letter } = findWords(strokes);
  const words = lines.flatMap((line) =>
    line.words.map((word, i) => ({
      ...word,
      base: line.base,
      gap: i ? word.left - line.words[i - 1]!.right : null,
    })),
  );
  const isSketch = words.length < 3 || strokes.some((p) => boxOf(p).height > letter * 5);
  if (!byWords || isSketch) return placed(moves, Math.max(width, natural));

  const gap = median(words.flatMap((word) => word.gap ?? [])) || letter;
  const pitch = median(lines.slice(1).map((line, i) => line.base - lines[i]!.base)) || letter * 2.4;
  const room = Math.max(width, ...words.map(({ left, right }) => right - left));
  let x = 0;
  let row = 0;
  for (const { strokes: ids, left, right, base, gap: before } of words) {
    const space = x ? (before ?? gap) : 0;
    if (x && x + space + right - left > room) {
      x = 0;
      row++;
    } else x += space;
    for (const i of ids) moves[i] = [all.left + x - left, lines[0]!.base + row * pitch - base];
    x += right - left;
  }
  return placed(moves, room);
};
