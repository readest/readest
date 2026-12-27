// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { inkInBox, inkOnPath, inkSelectionOf } from '@/app/reader/utils/inkSelection';
import type { InkLayer, PlacedStroke } from '@/app/reader/utils/inkSheets';
import type { InkPoint } from '@/services/handwriting/model';

const cell = { left: 0, top: 0, width: 400, height: 1600 };
const first = { left: 0, top: 0, width: 400, height: 800 };
const second = { left: 0, top: 800, width: 400, height: 800 };
const stroke = (id: string, points: InkPoint[], more: Partial<PlacedStroke> = {}) => ({
  id,
  color: '#1a1a1a',
  width: 0.01,
  points,
  ...more,
});
const line = (id: string, y: number, more?: Partial<PlacedStroke>) =>
  stroke(
    id,
    [
      [0.25, y],
      [0.5, y],
    ],
    more,
  );
const box = (left: number, top: number, right: number, bottom: number) => ({
  left,
  top,
  width: right - left,
  height: bottom - top,
});

describe('inkOnPath', () => {
  // 'mid' runs across x 100..200 at y 400, 4 px wide.
  const layers: InkLayer[] = [
    { rect: first, strokes: [line('mid', 0.5)] },
    { rect: second, strokes: [line('next', 0.05)] },
  ];

  it('takes the strokes the eraser crosses or comes near, on any page', () => {
    const down = (x: number): InkPoint[] => [
      [x, 300],
      [x, 900],
    ];
    expect(inkOnPath(layers, down(150), 5)).toEqual(['mid', 'next']);
    expect(inkOnPath(layers, down(206), 5)).toEqual(['mid', 'next']);
    expect(inkOnPath(layers, down(208), 5)).toEqual([]);
    expect(inkOnPath(layers, [[150, 408]], 5)).toEqual([]);
    expect(inkOnPath(layers, [[150, 406]], 5)).toEqual(['mid']);
  });

  it('leaves out ink that is not shown, and the mark of a folded note', () => {
    const strokes = [
      line('hidden', 0.5, { screen: { rect: first, shown: false } }),
      line('mark', 0.5, { folded: true }),
    ];
    const folded: InkLayer[] = [{ rect: first, strokes }];
    expect(inkOnPath(folded, [[150, 400]], 5)).toEqual([]);
    // A tap opens the note; a box around its mark selects nothing.
    expect(inkInBox(folded, box(150, 400, 150, 400))).toEqual(['mark']);
    expect(inkInBox(folded, box(50, 300, 300, 500))).toEqual([]);
  });
});

describe('inkInBox', () => {
  it('takes the mark of a folded note before the bracket it lies on', () => {
    const strokes = [line('bracket', 0.5), line('note', 0.5, { folded: true }), line('last', 0.5)];
    expect(inkInBox([{ rect: first, strokes }], box(150, 400, 150, 400))).toEqual(['note']);
  });

  const layers: InkLayer[] = [
    {
      rect: first,
      strokes: [
        line('mid', 0.5),
        line('end', 0.95),
        stroke('frame', [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
          [0, 0],
        ]),
      ],
    },
    { rect: second, strokes: [line('next', 0.05)] },
  ];

  it('takes the strokes it holds or crosses, not one that runs around it', () => {
    expect(inkInBox(layers, box(80, 380, 300, 420))).toEqual(['mid']);
    // Across the middle of the line, with none of its points inside.
    expect(inkInBox(layers, box(140, 380, 160, 420))).toEqual(['mid']);
    expect(inkInBox(layers, box(80, 500, 300, 600))).toEqual([]);
  });

  it('reaches over a page break', () => {
    expect(inkInBox(layers, box(80, 700, 300, 900))).toEqual(['end', 'frame', 'next']);
  });

  it('takes the stroke under a tap, and nothing beside it', () => {
    expect(inkInBox(layers, box(150, 408, 150, 408))).toEqual(['mid']);
    expect(inkInBox(layers, box(150, 440, 150, 440))).toEqual([]);
  });

  it('leaves out ink on a screen of pages not shown', () => {
    const hidden = line('hidden', 0.5, { screen: { rect: first, shown: false } });
    expect(inkInBox([{ rect: first, strokes: [hidden] }], box(0, 0, 400, 800))).toEqual([]);
  });
});

describe('ink of a page off screen', () => {
  // Ink with no text to pin it to is placed over the page being read.
  const host = (width: number) => ({
    element: {} as HTMLElement,
    rect: first,
    visible: { ...first, width },
    clips: true,
  });
  const layers: InkLayer[] = [
    { rect: first, strokes: [line('read', 0.5)], hosts: [host(400)] },
    { rect: first, strokes: [line('next', 0.5)], hosts: [host(0)] },
  ];

  it('is left out of a box, and of the selection', () => {
    expect(inkInBox(layers, box(80, 380, 300, 420))).toEqual(['read']);
    expect(inkSelectionOf(layers, ['next'], cell)).toBeNull();
    expect(inkSelectionOf(layers, ['read', 'next'], cell)!.ids).toEqual(['read']);
  });
});

describe('inkSelectionOf', () => {
  const layers: InkLayer[] = [
    {
      rect: first,
      strokes: [line('a', 0.5), line('m', 0.6, { tool: 'marker', color: '#facc15' })],
    },
    { rect: second, strokes: [line('b', 0.25)] },
  ];

  it('bounds the ink over all its pages, line widths included', () => {
    expect(inkSelectionOf(layers, ['a', 'b'], cell)).toEqual({
      ids: ['a', 'b'],
      rect: { left: 98, top: 398, width: 104, height: 604 },
      color: '#1a1a1a',
      marker: false,
    });
  });

  it('names only the ink it bounds, not what moved to another screen', () => {
    const moved = line('moved', 0.7, { screen: { rect: first, shown: false } });
    const reflowed = [{ rect: first, strokes: [line('a', 0.5), moved] }];
    expect(inkSelectionOf(reflowed, ['a', 'moved'], cell)!.ids).toEqual(['a']);
  });

  it('leaves out a stroke scrolled off the page', () => {
    expect(inkSelectionOf(layers, ['a', 'b'], first)).toEqual({
      ids: ['a'],
      rect: { left: 98, top: 398, width: 104, height: 4 },
      color: '#1a1a1a',
      marker: false,
    });
  });

  it('goes by the ink itself, not the space around it', () => {
    const view = { left: 100, top: 300, width: 200, height: 200 };
    const around = stroke('around', [
      [0.1, 0.2],
      [0.9, 0.2],
      [0.9, 0.8],
      [0.1, 0.8],
      [0.1, 0.2],
    ]);
    // Its center is 1px out of view, the edge of its 4px disc 1px in.
    const dot = stroke('dot', [[0.2475, 0.5]]);
    const shown = [{ rect: first, strokes: [around, dot] }];
    expect(inkSelectionOf(shown, ['around', 'dot'], view)!.ids).toEqual(['dot']);
  });

  it('tells marker ink, and names no color when there are several', () => {
    expect(inkSelectionOf(layers, ['m'], cell)).toMatchObject({ marker: true, color: '#facc15' });
    const mixed = inkSelectionOf(layers, ['a', 'm'], cell);
    expect(mixed!.marker).toBe(false);
    expect(mixed).not.toHaveProperty('color');
  });

  it('is nothing once the ink is gone or scrolled away', () => {
    expect(inkSelectionOf(layers, ['gone'], cell)).toBeNull();
    expect(inkSelectionOf(layers, ['b'], first)).toBeNull();
  });
});
