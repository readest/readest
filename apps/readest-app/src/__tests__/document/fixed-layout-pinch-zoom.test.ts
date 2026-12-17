// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';

import { computePinchStart } from 'foliate-js/fixed-layout.js';

describe('computePinchStart', () => {
  // A 1000px page in a 400px view, scrolled 300px in, with a finger at 100:
  // that is 400px into the page.
  const page = { start: -300, size: 1000, view: 400, from: 100 };

  it('keeps what was under the fingers under them', () => {
    expect(computePinchStart({ ...page, ratio: 2, to: 100 })).toBe(100 - 400 * 2);
    expect(computePinchStart({ ...page, ratio: 2, to: 160 })).toBe(160 - 400 * 2);
  });

  it('stops at the edges the committed layout can scroll to', () => {
    expect(computePinchStart({ ...page, ratio: 0.5, to: 350 })).toBe(0);
    expect(computePinchStart({ ...page, ratio: 0.5, to: 50 })).toBe(400 - 500);
  });

  it('rests pages that fit the view where the layout puts them', () => {
    const small = { ...page, ratio: 0.2, to: 100 };
    expect(computePinchStart(small)).toBe(100);
    expect(computePinchStart({ ...small, rest: 0 })).toBe(0);
    expect(computePinchStart({ ...small, rest: 1 })).toBe(200);
  });
});
