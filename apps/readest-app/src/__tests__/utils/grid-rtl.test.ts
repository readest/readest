// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { getInsetEdges } from '@/utils/grid';

// In an RTL UI the books grid lays its columns out from the right, so the
// first book of a side-by-side pair meets the screen's right edge, not its
// left: safe-area insets, rounded corners and the macOS traffic lights (top
// left) follow the column's screen edge.
describe('getInsetEdges in an RTL UI', () => {
  const landscape = 16 / 9;

  it('puts the first of two side-by-side books on the right', () => {
    expect(getInsetEdges(0, 2, landscape, true)).toEqual({
      top: true,
      right: true,
      bottom: true,
      left: false,
    });
    expect(getInsetEdges(1, 2, landscape, true)).toEqual({
      top: true,
      right: false,
      bottom: true,
      left: true,
    });
  });

  it('puts the second book of a 2x2 grid at the top left', () => {
    expect(getInsetEdges(1, 4, landscape, true)).toMatchObject({ top: true, left: true });
    expect(getInsetEdges(0, 4, landscape, true)).toMatchObject({ top: true, left: false });
  });
});
