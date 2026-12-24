// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  FLIP_FRAME_SIZE,
  FLIP_MIN_PRESSED_EDGE_X,
  FLIP_POINTS,
  PageFlipModel,
} from '@/utils/pageFlipModel';

const tick = 1 / 120;
const out = new Float32Array(FLIP_FRAME_SIZE);

/** Projected x of every profile point. */
const xs = (model: PageFlipModel, backward: boolean) => {
  model.frame(out, backward);
  return Array.from({ length: FLIP_POINTS }, (_, i) => out[i * 4]!);
};
const maxJump = (a: number[], b: number[]) => Math.max(...a.map((x, i) => Math.abs(x - b[i]!)));
/** The paper's angle from the page at the spine and at the free edge, from a forward frame. */
const angles = (model: PageFlipModel) => {
  model.frame(out, false);
  const angle = (i: number) => Math.atan2(-out[i * 4 + 2]!, out[i * 4 + 3]!);
  return { spine: angle(1), edge: angle(FLIP_POINTS - 1) };
};

describe('PageFlipModel', () => {
  it('lifts the free edge ahead of a tapped turn, trails it behind the fall, then whips it over', () => {
    const model = new PageFlipModel();
    model.release(true, 0);
    let lead = 0;
    let trail = 0;
    let whip = 0;
    for (let frames = 0; model.advance(tick); frames++) {
      const { spine, edge } = angles(model);
      if (spine < Math.PI / 2) lead = Math.max(lead, edge - spine);
      else trail = Math.max(trail, spine - edge);
      if (trail > 0.1 && spine > 2.5) whip = Math.max(whip, edge - spine);
      expect(frames).toBeLessThan(600);
    }
    expect(lead).toBeGreaterThan(0.2);
    expect(trail).toBeGreaterThan(0.1);
    expect(whip).toBeGreaterThan(0.1);
  });

  it('keeps the point held under the finger as a forward drag swings the sheet', () => {
    const model = new PageFlipModel();
    model.beginDrag(0.9, 0.5, 0);
    for (const finger of [0.7, 0.5, 0.3, 0.1]) {
      model.moveDrag(finger, 0.5, 1 - finger);
      model.frame(out, false);
      expect(out[Math.round(0.9 * 64) * 4], `finger at ${finger}`).toBeCloseTo(finger, 2);
    }
  });

  it('keeps a sheet taken near the spine flat while it drags, then turns it like a tap', () => {
    const flat = xs(new PageFlipModel(), false);
    for (const grab of [0, 0.1]) {
      const model = new PageFlipModel();
      model.beginDrag(grab, 0.5, 0);
      for (const finger of [grab - 0.05, grab - 0.2, -0.5]) {
        model.moveDrag(finger, 0.5, 0.1);
        expect(maxJump(xs(model, false), flat), `grab ${grab}, finger at ${finger}`).toBe(0);
      }
      model.release(true, 0.2);
      const tap = new PageFlipModel();
      tap.release(true, 0);
      for (let frames = 0; tap.advance(tick); frames++) {
        expect(model.advance(tick)).toBe(true);
        expect(maxJump(xs(model, false), xs(tap, false)), `grab ${grab}, frame ${frames}`).toBe(0);
      }
    }
  });

  it('turns the same sheet however its frames are cut', () => {
    // A long frame of 0.05 s is three steps of 1/60 s, and a stall is cut to 0.25 s, fifteen of them.
    for (const [frame, steps] of [
      [0.05, 3],
      [0.25, 15],
    ] as const) {
      const whole = new PageFlipModel();
      const cut = new PageFlipModel();
      whole.release(true, 0);
      cut.release(true, 0);
      for (let frames = 0; whole.advance(frame); frames++) {
        for (let k = 0; k < steps; k++) cut.advance(1 / 60);
        expect(
          maxJump(xs(whole, false), xs(cut, false)),
          `${frame} s frame ${frames}`,
        ).toBeLessThan(1e-4);
      }
    }
  });

  it('lands the free edge after the sheet when a drag falls back', () => {
    const model = new PageFlipModel();
    model.beginDrag(0.9, 0.5, 0);
    model.moveDrag(0.3, 0.5, 0.2);
    model.release(false, 0.2);
    let edgeWhenLanded = -1;
    for (let frames = 0; model.advance(tick); frames++) {
      const { spine, edge } = angles(model);
      if (edgeWhenLanded < 0 && spine < 0.02) edgeWhenLanded = edge;
      expect(frames).toBeLessThan(600);
    }
    // The edge still trails above the page when the sheet reaches it, then slaps down flat.
    expect(edgeWhenLanded).toBeGreaterThan(0.1);
    xs(model, false).forEach((x, i) => expect(x).toBeCloseTo(i / 64, 3));
  });

  it('rests flat on its own side of the spine', () => {
    const model = new PageFlipModel();
    expect(model.frame(out, false)).toBe(true);
    xs(model, false).forEach((x, i) => expect(x).toBeCloseTo(i / 64, 4));
    // Mirrored, the previous page waits off the page.
    expect(model.frame(out, true)).toBe(false);
  });

  it('leaves the page well before a tapped turn lands', () => {
    const model = new PageFlipModel();
    model.release(true, 0);
    let frames = 0;
    let leftAt = -1;
    while (model.advance(tick)) {
      frames++;
      if (leftAt < 0 && !model.frame(out, false)) leftAt = frames;
      expect(frames).toBeLessThan(600);
    }
    expect(leftAt).toBeGreaterThan(0);
    // The rest lands over the spine, off the page: the controller stops there.
    expect(leftAt).toBeLessThan(frames * 0.8);
    expect(model.frame(out, false)).toBe(false);
  });

  it('shows a backward sheet from the first move of its drag', () => {
    const model = new PageFlipModel();
    model.beginDrag(1, 0.5, 0);
    expect(model.frame(out, true)).toBe(false);
    model.moveDrag(FLIP_MIN_PRESSED_EDGE_X - (1 + FLIP_MIN_PRESSED_EDGE_X) * 0.05, 0.5, 0.016);
    expect(model.frame(out, true)).toBe(true);
  });

  it('lands a backward turn flat over the page', () => {
    const model = new PageFlipModel();
    model.release(true, 0);
    let frames = 0;
    while (model.advance(tick)) expect(++frames).toBeLessThan(600);
    xs(model, true).forEach((x, i) => expect(x).toBeCloseTo(i / 64, 2));
  });

  it('unwinds a drag cancelled past the fold without a jump', () => {
    for (const backward of [false, true]) {
      const model = new PageFlipModel();
      const edge = FLIP_MIN_PRESSED_EDGE_X;
      const start = backward ? 1 : 0.9;
      model.beginDrag(start, 0.5, 0);
      model.moveDrag(backward ? edge - (1 + edge) * 0.4 : start - 0.95, 0.5, 0.2);
      let previous = xs(model, backward);
      model.release(false, 0.2);
      let frames = 0;
      let largest = 0;
      while (model.advance(tick)) {
        const next = xs(model, backward);
        largest = Math.max(largest, maxJump(previous, next));
        previous = next;
        expect(++frames).toBeLessThan(600);
      }
      expect(largest, `backward=${backward}`).toBeLessThan(0.12);
      // Cancelled, the sheet rests flat on its own side again.
      xs(model, false).forEach((x, i) => expect(x).toBeCloseTo(i / 64, 3));
    }
  });
});
