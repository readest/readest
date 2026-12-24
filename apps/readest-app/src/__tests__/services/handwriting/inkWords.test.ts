// @vitest-environment node
import { describe, expect, it } from 'vitest';

import samples from '@/__tests__/fixtures/data/handwriting.json';
import { boundsOf } from '@/services/handwriting/anchor';
import { findWords, wrapInk, type WrappedInk } from '@/services/handwriting/inkWords';
import type { InkPoint } from '@/services/handwriting/model';

// Written with the Hershey single-line fonts, slanted and shaken: 330 px wide.
const written = samples.map(({ text, strokes }) => ({
  text,
  strokes: strokes.map((flat) =>
    flat.flatMap((x, i): InkPoint[] => (i % 2 ? [] : [[x, flat[i + 1]!]])),
  ),
}));

const placed = (strokes: InkPoint[][], { moves, scale }: WrappedInk) =>
  strokes.map((points, i) =>
    points.map(([x, y]): InkPoint => [(x + moves[i]![0]) * scale, (y + moves[i]![1]) * scale]),
  );
const box = (points: InkPoint[]) => {
  const { left, top, width, height } = boundsOf(points);
  return { left, top, right: left + width, bottom: top + height };
};

describe('words in handwriting', () => {
  it.each(written)('finds every word of “$text”', ({ text, strokes }) => {
    const words = findWords(strokes).lines.flatMap((line) => line.words);
    expect(words).toHaveLength(text.split(' ').length);
    // In reading order, which is the order they were written in.
    const first = words.map(({ strokes: ids }) => Math.min(...ids));
    expect(first).toEqual([...first].sort((a, b) => a - b));
  });

  it('puts a dot written after the word on the word', () => {
    const [{ strokes }] = written as [(typeof written)[0]];
    const { lines } = findWords(strokes);
    const word = lines[0]!.words[1]!;
    const at = box(word.strokes.flatMap((i) => strokes[i]!));
    const dot: InkPoint[] = [[(at.left + at.right) / 2, at.top - 3]];
    const again = findWords([...strokes, dot]).lines[0]!.words[1]!;
    expect(new Set(again.strokes)).toEqual(new Set([...word.strokes, strokes.length]));
  });
});

describe('a margin note at another width', () => {
  const { text, strokes } = written[1]!;

  it('stays as written while it fits', () => {
    const wrapped = wrapInk(strokes, 400);
    expect(wrapped.scale).toBe(1);
    expect(wrapped.moves.every(([x, y]) => !x && !y)).toBe(true);
  });

  it('re-wraps by whole words into a narrower one, unscaled', () => {
    const wrapped = wrapInk(strokes, 170);
    const ink = placed(strokes, wrapped);
    const all = box(ink.flat());
    expect(wrapped.scale).toBe(1);
    expect(all.right - all.left).toBeLessThanOrEqual(171);
    expect(wrapped.width).toBeCloseTo(all.right - all.left, 5);
    expect(wrapped.height).toBeCloseTo(all.bottom - all.top, 5);

    // Each word is moved as one piece, and none lands on another.
    const words = findWords(strokes).lines.flatMap((line) => line.words);
    expect(words).toHaveLength(text.split(' ').length);
    for (const { strokes: ids } of words) {
      expect(new Set(ids.map((i) => wrapped.moves[i]!.join())).size).toBe(1);
    }
    const again = findWords(ink).lines.flatMap((line) => line.words);
    expect(again).toHaveLength(words.length);
  });

  it('is wrapped wider again when asked to', () => {
    const lines = (width: number, always: boolean) =>
      findWords(placed(strokes, wrapInk(strokes, width, { always }))).lines.length;
    const asWritten = findWords(strokes).lines.length;
    expect(lines(660, false)).toBe(asWritten);
    expect(lines(660, true)).toBeLessThan(asWritten);
  });

  it('shrinks when its widest word is wider than the margin', () => {
    const wrapped = wrapInk(strokes, 50);
    const all = box(placed(strokes, wrapped).flat());
    expect(wrapped.scale).toBeLessThan(1);
    expect(all.right - all.left).toBeLessThanOrEqual(51);
  });

  it('shrinks a sketch whole, and handwriting whose words it cannot tell', () => {
    const circle = Array.from({ length: 30 }, (_, i): InkPoint => {
      const a = (i / 29) * 2 * Math.PI;
      return [100 + 90 * Math.cos(a), 100 + 90 * Math.sin(a)];
    });
    const sketch = wrapInk([...strokes, circle], 170);
    expect(sketch.scale).toBeLessThan(1);
    expect(sketch.moves.every(([x, y]) => !x && !y)).toBe(true);
    expect(wrapInk(strokes, 170, { byWords: false }).scale).toBeLessThan(1);
  });
});
