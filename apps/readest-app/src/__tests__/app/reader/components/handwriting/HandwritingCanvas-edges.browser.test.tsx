import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';

import '@/styles/globals.css';
import HandwritingCanvas from '@/app/reader/components/handwriting/HandwritingCanvas';
import { toRect, type InkLayer } from '@/app/reader/utils/inkSheets';

// Ink on a fixed-layout page is painted in the page, on sheets that start at
// its first whole device pixel; the layer over the reader paints the ink past
// the page. Where the page starts mid-pixel the two have to meet (#8641).

const CELL = { left: 0, top: 0, width: 200, height: 200 };

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

/** Whether any canvas paints the device pixel at `x`, `y`. */
const painted = (x: number, y: number) =>
  [...document.querySelectorAll('canvas')].some((canvas) => {
    const box = canvas.getBoundingClientRect();
    const px = Math.floor(((x + 0.5) / devicePixelRatio - box.left) * (canvas.width / box.width));
    const py = Math.floor(((y + 0.5) / devicePixelRatio - box.top) * (canvas.height / box.height));
    if (px < 0 || py < 0 || px >= canvas.width || py >= canvas.height) return false;
    return canvas.getContext('2d')!.getImageData(px, py, 1, 1).data[3]! > 0;
  });

it('leaves no gap where a page starts mid-pixel', async () => {
  const page = document.createElement('div');
  // A fifth of the way into device pixel 10.
  const start = (10 + 0.2) / devicePixelRatio;
  Object.assign(page.style, {
    position: 'absolute',
    left: `${start}px`,
    top: '0',
    width: '100px',
    height: '200px',
  });
  document.body.append(page);
  const rect = toRect(page.getBoundingClientRect());
  const layers: InkLayer[] = [
    {
      // A line from the margin into the page.
      strokes: [
        {
          id: 's',
          color: '#ff0000',
          width: 0.05,
          points: [
            [0, 0.5],
            [0.25, 0.5],
          ],
        },
      ],
      rect: CELL,
      hosts: [{ element: page, rect, visible: rect, clips: false }],
    },
  ];
  render(
    <HandwritingCanvas
      layers={layers}
      cellRect={CELL}
      interactive={false}
      overlayRef={() => {}}
      attach={() => {}}
      detach={() => {}}
    />,
  );
  await new Promise((resolve) => requestAnimationFrame(resolve));
  const y = Math.round(100 * devicePixelRatio);
  // Device pixels before, at, just after and well into the page's start.
  for (const x of [5, 10, 11, 30]) expect(painted(x, y), `ink at device pixel ${x}`).toBe(true);
});
