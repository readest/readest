// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { inkPreviewOf } from '@/services/handwriting/inkPreview';
import type { InkPoint, InkStroke } from '@/services/handwriting/model';

const stroke = (id: string, points: InkPoint[], more: Partial<InkStroke> = {}): InkStroke => ({
  id,
  points,
  color: '#1a1a1a',
  width: 0.01,
  ...more,
});
const LINE: InkPoint[] = [
  [0.1, 0.1],
  [0.2, 0.1],
];

describe('inkPreviewOf', () => {
  it('shows the ink of a page in the shape of that page', () => {
    const square: InkPoint[] = [
      [0.1, 0.1],
      [0.2, 0.1],
      [0.2, 0.2],
    ];
    const tall = inkPreviewOf({
      ink: [stroke('a', square, { page: 3 })],
      inkMeta: { ratio: 2 },
    } as Parameters<typeof inkPreviewOf>[0])!;
    // A tenth of 600 px across, and of 1200 px down, with room for the pen.
    expect([tall.width, tall.height]).toEqual([68, 128]);
    expect(tall.viewBox).toBe('56 116 68 128');
    expect(tall.strokes[0]!.d).toBe('M60 120L120 120L120 240');
  });

  it('shows only the first page of ink that is on several', () => {
    const ink = [stroke('a', LINE, { page: 1 }), stroke('b', LINE, { page: 2 })];
    expect(inkPreviewOf({ ink })!.strokes).toHaveLength(1);
  });

  it('shows a margin note as it was written, in line heights', () => {
    const note = { anchor: 'epubcfi(/6/4!/4/2/1:5)', shape: 'noteR' as const };
    const ink = [
      stroke(
        'a',
        [
          [2, 0],
          [4, 1],
        ],
        note,
      ),
      stroke('b', [[5, 0]], note),
    ];
    const { strokes, width } = inkPreviewOf({ ink })!;
    expect(strokes.map(({ d }) => d)).toEqual(['M40 0L80 20', 'M100 0L100 0']);
    expect(width).toBeGreaterThan(60);
  });

  it('shows nothing for marks on text, which say nothing without it', () => {
    const mark = { anchor: 'epubcfi(/6/4!/4/2/1:5)', shape: 'flow' as const };
    expect(inkPreviewOf({ ink: [stroke('a', LINE, mark)] })).toBeNull();
    expect(inkPreviewOf({ ink: [stroke('a', LINE)] })).toBeNull();
    expect(inkPreviewOf({ ink: [] })).toBeNull();
  });
});
