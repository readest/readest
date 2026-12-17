import { afterEach, describe, expect, it } from 'vitest';
import { Overlayer } from 'foliate-js/overlayer.js';

// readest/readest#8218: the squiggly mark was a dense zigzag of straight
// strokes. It is now a smooth wave, one crest and one trough every 18px (with
// the default 2px stroke), in the same 3px band under the text.

type Rect = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
};

let svg: SVGSVGElement | null = null;

afterEach(() => {
  svg?.remove();
  svg = null;
});

const draw = (rects: Rect[], options: Record<string, unknown>) => {
  svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  Object.assign(svg.style, {
    position: 'absolute',
    left: '0',
    top: '0',
    width: '400px',
    height: '400px',
  });
  document.body.append(svg);
  svg.append(Overlayer.squiggly(rects, options));
  return [...svg.querySelectorAll('path')];
};

// Points along a path, as [along, across] the line of text.
const sample = (path: SVGPathElement, vertical: boolean) => {
  const length = path.getTotalLength();
  const steps = Math.ceil(length / 0.25);
  const points: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const { x, y } = path.getPointAtLength(steps ? (length * i) / steps : 0);
    points.push(vertical ? [y, x] : [x, y]);
  }
  return points;
};

const extremaCount = (points: [number, number][]) => {
  let count = 0;
  let direction = 0;
  for (let i = 1; i < points.length; i++) {
    const d = points[i]![1] - points[i - 1]![1];
    if (Math.abs(d) < 1e-3) continue;
    if (direction && Math.sign(d) !== direction) count++;
    direction = Math.sign(d);
  }
  return count;
};

const maxTurnDegrees = (points: [number, number][]) => {
  let max = 0;
  for (let i = 2; i < points.length; i++) {
    const a = Math.atan2(
      points[i - 1]![1] - points[i - 2]![1],
      points[i - 1]![0] - points[i - 2]![0],
    );
    const b = Math.atan2(points[i]![1] - points[i - 1]![1], points[i]![0] - points[i - 1]![0]);
    max = Math.max(max, Math.abs(((b - a) * 180) / Math.PI));
  }
  return max;
};

const horizontal = (left: number, right: number): Rect => ({
  left,
  right,
  top: 20,
  bottom: 50,
  width: right - left,
  height: 30,
});
const vertical = (top: number, bottom: number): Rect => ({
  left: 20,
  right: 50,
  top,
  bottom,
  width: 30,
  height: bottom - top,
});

describe('Overlayer.squiggly', () => {
  it.each([
    ['horizontal-tb', horizontal(10, 190)],
    ['vertical-rl', vertical(10, 190)],
  ] as const)('%s: a smooth wave every 18px in the 3px band', (writingMode, rect) => {
    const isVertical = writingMode !== 'horizontal-tb';
    const padding = 2;
    const [path] = draw([rect], { writingMode, padding });
    const points = sample(path!, isVertical);
    const along = points.map((p) => p[0]);
    const across = points.map((p) => p[1]);

    expect(Math.min(...along)).toBeCloseTo(10, 1);
    expect(Math.max(...along)).toBeCloseTo(190, 1);
    // The band the zigzag drew in, unchanged: 3px up from 1px below the rect
    // in horizontal text, 3px right from 1px inside it in vertical text.
    const [low, high] = isVertical
      ? [rect.right - 1 + padding, rect.right + 2 + padding]
      : [rect.bottom - 2 + padding, rect.bottom + 1 + padding];
    expect(Math.min(...across)).toBeCloseTo(low, 1);
    expect(Math.max(...across)).toBeCloseTo(high, 1);
    // 180px at one crest and one trough every 18px.
    expect(extremaCount(points)).toBe(20);
    expect(maxTurnDegrees(points)).toBeLessThan(15);
  });

  it('joins the pieces of one line without a step', () => {
    const [a, b] = draw([horizontal(10, 60), horizontal(60, 100)], {});
    const end = sample(a!, false).at(-1)!;
    const start = sample(b!, false)[0]!;
    expect(start[0]).toBeCloseTo(end[0], 1);
    expect(start[1]).toBeCloseTo(end[1], 1);
  });

  it('draws nothing for an empty rect', () => {
    const [path] = draw([horizontal(10, 10)], {});
    expect(path!.getTotalLength()).toBe(0);
  });
});
