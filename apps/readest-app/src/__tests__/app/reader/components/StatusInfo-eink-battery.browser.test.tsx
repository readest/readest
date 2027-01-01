/**
 * On e-ink the battery is an outline with level lines, drawn from plain boxes
 * laid out in whole device pixels and left untransformed: the raster path
 * pixel-snaps untransformed geometry onto the device grid, so no edge falls
 * between two pixels and nothing is anti-aliased -- a grey edge smears on a
 * 1-bit panel (measured on the Hanvon, where the lines render as two clean
 * solid rows). This suite's screenshots are rasterized at CSS scale, so what
 * is asserted here is the layout engine's own geometry, in Chromium.
 */

import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import StatusInfo from '@/app/reader/components/StatusInfo';
import '@/styles/globals.css';

const h = vi.hoisted(() => ({ level: 100 }));
vi.mock('@/app/reader/hooks/useCurrentBattery', () => ({
  useCurrentBatteryStatus: () => h.level,
}));
vi.mock('@/app/reader/hooks/useCurrentTime', () => ({ useCurrentTime: () => '09:32' }));

afterEach(cleanup);

// Every edge of every piece, in device px and relative to the glyph's box.
const edges = (glyph: Element, dpr: number) => {
  const box = glyph.getBoundingClientRect();
  return [...glyph.querySelectorAll('i')].map((piece) => {
    const rect = piece.getBoundingClientRect();
    return [
      (rect.left - box.left) * dpr,
      (rect.top - box.top) * dpr,
      (rect.right - box.left) * dpr,
      (rect.bottom - box.top) * dpr,
    ];
  });
};

it('stacks the glyph above the digits in a vertical-rl column', () => {
  const { container } = render(
    <div style={{ writingMode: 'vertical-rl', height: 300, color: '#000', background: '#fff' }}>
      <StatusInfo
        showTime={false}
        showBattery
        showBatteryPercentage
        isEink
        isVertical
        fontSize={14}
      />
    </div>,
  );
  const glyph = container.querySelector('.eink-battery')!;
  const digits = glyph.nextElementSibling!;
  const glyphBox = glyph.getBoundingClientRect();
  const digitsBox = digits.getBoundingClientRect();
  // In vertical-rl an uncorrected flex column resolves to the HORIZONTAL
  // axis and lays the pair out side by side; the wrapper pins a horizontal
  // writing mode, so the glyph really sits above the digits.
  expect(glyphBox.bottom).toBeLessThanOrEqual(digitsBox.top + 1);
});

it.each([
  [100, 4],
  [12, 0],
])('lays a %i%% battery out on the device grid, %i lines lit', (level, lit) => {
  h.level = level;
  const { container } = render(
    <div style={{ padding: 8.3, background: '#fff', color: '#000' }}>
      <StatusInfo showTime={false} showBattery showBatteryPercentage={false} isEink fontSize={14} />
    </div>,
  );
  const glyph = container.querySelector('.eink-battery')!;

  // However dense the display, the glyph is eighteen device px wide and
  // twenty-nine high; at this suite's DPR 2 that is 9 x 14.5 CSS px.
  const dpr = window.devicePixelRatio;
  const box = glyph.getBoundingClientRect();
  expect(box.width * dpr).toBeCloseTo(18, 2);
  expect(box.height * dpr).toBeCloseTo(29, 2);
  for (const piece of glyph.querySelectorAll<HTMLElement>('i')) {
    // Untransformed: a fractional transform would defeat the raster path's snap.
    expect(piece.style.transform).toBe('');
  }

  // Nub, top, bottom, left, right, then the lit lines from the bottom up.
  const [nub, top, bottom, left, right, ...lines] = edges(glyph, dpr);
  for (const edge of [nub!, top!, bottom!, left!, right!, ...lines].flat()) {
    expect(edge).toBeCloseTo(Math.round(edge), 2);
  }
  // The frame closes on itself: no seam and no overlap between the walls.
  expect(nub![3]).toBeCloseTo(top![1]!, 2);
  expect(nub![0]).toBeCloseTo(18 - nub![2]!, 2);
  expect(left![1]).toBeCloseTo(top![3]!, 2);
  expect(left![3]).toBeCloseTo(bottom![1]!, 2);
  expect(right![1]).toBeCloseTo(left![1]!, 2);
  expect(right![3]).toBeCloseTo(left![3]!, 2);
  expect(left![2]).toBeCloseTo(right![0]! - 14, 2);
  // The lines bridge the side walls, five device px apart, the lowest one
  // three device px above the bottom wall.
  expect(lines).toHaveLength(lit);
  for (const [i, line] of lines.entries()) {
    expect(line![0]).toBeCloseTo(left![2]!, 2);
    expect(line![2]).toBeCloseTo(right![0]!, 2);
    expect(line![3]).toBeCloseTo(24 - 5 * i, 2);
    expect(line![1]).toBeCloseTo(line![3]! - 2, 2);
  }
});
