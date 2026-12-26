import { afterEach, expect, it } from 'vitest';

import { InkSheets, toRect } from '@/app/reader/utils/inkSheets';
import type { InkPoint } from '@/services/handwriting/model';

// A relayout can move the middle of a stroke and leave its ends where they
// were, like a line along text whose letter spacing changed (#8641).

const CELL = { left: 0, top: 0, width: 200, height: 200 };

afterEach(() => {
  document.body.innerHTML = '';
});

it('repaints a stroke whose middle moved', () => {
  const page = document.createElement('div');
  Object.assign(page.style, {
    position: 'absolute',
    left: '0',
    top: '0',
    width: '200px',
    height: '200px',
    overflow: 'hidden',
  });
  document.body.append(page);
  const rect = toRect(page.getBoundingClientRect());
  const hosts = [{ element: page, rect, visible: rect, clips: true }];
  // The same ends and bounds either way: only the middle point moves.
  const stroke = (middle: number) => ({
    id: 's',
    color: '#ff0000',
    width: 0.03,
    points: [
      [0.1, 0.4],
      [0.2, 0.6],
      [0.3, middle],
      [0.5, 0.5],
    ] as InkPoint[],
  });
  /** What the page's sheets show. */
  const painted = () =>
    [...page.querySelectorAll('canvas')].map((canvas) => canvas.toDataURL()).join();
  const sheets = new InkSheets();

  sheets.paint([{ strokes: [stroke(0.45)], rect: CELL, hosts }], CELL, devicePixelRatio);
  const before = painted();
  sheets.paint([{ strokes: [stroke(0.45)], rect: CELL, hosts }], CELL, devicePixelRatio);
  expect(painted(), 'the same ink').toBe(before);

  sheets.paint([{ strokes: [stroke(0.55)], rect: CELL, hosts }], CELL, devicePixelRatio);
  expect(painted(), 'the ink where its middle moved').not.toBe(before);
});

// A wide page split in two has a layer for each half, on the one page element (#2611).
it('paints the ink of both layers on one page', () => {
  const page = document.createElement('div');
  Object.assign(page.style, {
    position: 'absolute',
    left: '0',
    top: '0',
    width: '200px',
    height: '200px',
  });
  document.body.append(page);
  const rect = toRect(page.getBoundingClientRect());
  const hosts = [{ element: page, rect, visible: rect, clips: false }];
  const line = (id: string, color: string, x: number) => ({
    id,
    color,
    width: 0.03,
    points: [
      [x, 0.5],
      [x + 0.1, 0.5],
      [x + 0.2, 0.5],
    ] as InkPoint[],
  });
  /** The colour in the middle of each half: red, blue or none. */
  const shown = () =>
    [50, 150].map((y) => {
      const canvas = [...page.querySelectorAll('canvas')].find((sheet) => {
        const { top, bottom } = sheet.getBoundingClientRect();
        return top <= y && bottom > y;
      });
      if (!canvas) return 'none';
      const { left, top } = canvas.getBoundingClientRect();
      const at = [(100 - left) * devicePixelRatio, (y - top) * devicePixelRatio] as const;
      const [r, , b, a] = canvas.getContext('2d')!.getImageData(...at, 1, 1).data;
      return !a ? 'none' : r! > b! ? 'red' : 'blue';
    });
  // A sheet 400 px wide and 100 px high: its left half above its right one.
  const first = { left: 0, top: 0, width: 400, height: 100 };
  const second = { ...first, left: -200, top: 100 };
  const red = { strokes: [line('a', '#ff0000', 0.15)], rect: first, hosts };
  const blue = { strokes: [line('b', '#0000ff', 0.65)], rect: second, hosts };
  const sheets = new InkSheets();

  sheets.paint([red, { ...blue, strokes: [] }], CELL, devicePixelRatio);
  expect(shown()).toEqual(['red', 'none']);
  sheets.paint([red, blue], CELL, devicePixelRatio);
  expect(shown()).toEqual(['red', 'blue']);
  sheets.paint([{ ...red, strokes: [] }, blue], CELL, devicePixelRatio);
  expect(shown()).toEqual(['none', 'blue']);
});
