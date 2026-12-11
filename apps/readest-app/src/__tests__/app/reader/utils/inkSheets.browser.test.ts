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
