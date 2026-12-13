// @vitest-environment node
import { describe, expect, test, vi } from 'vitest';
import { isRectBeyondPage, pageBreakFraction } from '@/utils/ttsPageFollow';

// Where a page stops being able to show a sentence is a property of the layout,
// not of the text: the same sentence breaks at a different word on a phone, at a
// larger font size, or in a narrower column. So the break is *found* in the live
// layout and then expressed as a fraction of the sentence's text, which is the
// unit that tracks how long the narrator spends on it.
describe('pageBreakFraction', () => {
  // A sentence's characters are laid out in reading order, so "is this character
  // past the page edge?" flips exactly once — which is what lets the break be
  // bisected instead of scanned.
  const breaksAt = (k: number) => (offset: number) => offset >= k;

  test('a sentence that fits on the page has no break', () => {
    expect(pageBreakFraction(120, () => false)).toBeNull();
  });

  test('reports the break as a fraction of the sentence text', () => {
    expect(pageBreakFraction(200, breaksAt(50))).toBeCloseTo(0.25, 5);
  });

  test('a sentence entirely past the page edge breaks at its start', () => {
    // Nothing of it is readable here, so the page should follow at once.
    expect(pageBreakFraction(200, breaksAt(0))).toBe(0);
  });

  test('a break in the final character is still a break', () => {
    expect(pageBreakFraction(100, breaksAt(99))).toBeCloseTo(0.99, 5);
  });

  test('an empty sentence has no break', () => {
    expect(pageBreakFraction(0, () => true)).toBeNull();
  });

  // Each probe measures the live layout, which forces a reflow, so the search
  // must bisect rather than walk the sentence.
  test('bisects instead of scanning', () => {
    const probe = vi.fn(breaksAt(700));
    expect(pageBreakFraction(1000, probe)).toBeCloseTo(0.7, 5);
    expect(probe.mock.calls.length).toBeLessThanOrEqual(12);
  });

  test('never probes outside the sentence', () => {
    const seen: number[] = [];
    pageBreakFraction(300, (offset) => {
      seen.push(offset);
      return offset >= 123;
    });
    expect(Math.min(...seen)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...seen)).toBeLessThanOrEqual(299);
  });

  test('treats an unmeasurable character as not yet past the page', () => {
    // getTextSubRange can fail to map an offset (inert gloss text, detached
    // node). Reporting it as "past the page" would turn the page early.
    expect(pageBreakFraction(100, () => false)).toBeNull();
  });
});

describe('isRectBeyondPage', () => {
  test('LTR horizontal pagination checks rect.x against end', () => {
    const bounds = { sideProp: 'width' as const, end: 800, viewSize: 2400, rtl: false };
    expect(isRectBeyondPage({ x: 0, y: 100, width: 10, height: 20 }, bounds)).toBe(false);
    expect(isRectBeyondPage({ x: 790, y: 100, width: 10, height: 20 }, bounds)).toBe(false);
    expect(isRectBeyondPage({ x: 800, y: 100, width: 10, height: 20 }, bounds)).toBe(true);
    expect(isRectBeyondPage({ x: 1650, y: 100, width: 10, height: 20 }, bounds)).toBe(true);
  });

  test('RTL horizontal pagination mirrors rect across viewSize from the right edge', () => {
    // 3-page chapter: page 0 is [1600, 2400], page 1 is [800, 1600], page 2 is [0, 800].
    const page0 = { sideProp: 'width' as const, end: 800, viewSize: 2400, rtl: true };
    // First char on page 0 (near right edge) and last char on page 0.
    expect(isRectBeyondPage({ x: 2350, y: 100, width: 10, height: 20 }, page0)).toBe(false);
    expect(isRectBeyondPage({ x: 1600, y: 100, width: 10, height: 20 }, page0)).toBe(false);
    // Exact boundary: first char on page 1 has right edge at 1600 => viewSize - 1600 === 800.
    expect(isRectBeyondPage({ x: 1590, y: 100, width: 10, height: 20 }, page0)).toBe(true);
    // Further into page 1 and page 2.
    expect(isRectBeyondPage({ x: 1200, y: 100, width: 10, height: 20 }, page0)).toBe(true);
    expect(isRectBeyondPage({ x: 400, y: 100, width: 10, height: 20 }, page0)).toBe(true);

    // After turning to page 1 (end = 1600): page 0 and page 1 are not beyond; page 2 is.
    const page1 = { sideProp: 'width' as const, end: 1600, viewSize: 2400, rtl: true };
    expect(isRectBeyondPage({ x: 2000, y: 100, width: 10, height: 20 }, page1)).toBe(false);
    expect(isRectBeyondPage({ x: 800, y: 100, width: 10, height: 20 }, page1)).toBe(false);
    expect(isRectBeyondPage({ x: 790, y: 100, width: 10, height: 20 }, page1)).toBe(true);
  });

  test('vertical pagination (sideProp === height) checks rect.y regardless of rtl', () => {
    // Portrait vertical-rl has rtl = true in viewSettings, but foliate pages
    // down scrollTop (sideProp === 'height'), which never mirrors.
    for (const rtl of [false, true]) {
      const bounds = { sideProp: 'height' as const, end: 800, viewSize: 2400, rtl };
      expect(isRectBeyondPage({ x: 100, y: 790, width: 20, height: 10 }, bounds)).toBe(false);
      expect(isRectBeyondPage({ x: 100, y: 800, width: 20, height: 10 }, bounds)).toBe(true);
    }
  });

  test('returns false when end <= 0 during unmeasured or relayout states', () => {
    const rect = { x: 100, y: 100, width: 10, height: 20 };
    for (const end of [0, -100, Number.NaN]) {
      expect(isRectBeyondPage(rect, { sideProp: 'width', end, viewSize: 2400, rtl: false })).toBe(
        false,
      );
      expect(isRectBeyondPage(rect, { sideProp: 'width', end, viewSize: 2400, rtl: true })).toBe(
        false,
      );
      expect(isRectBeyondPage(rect, { sideProp: 'height', end, viewSize: 2400, rtl: false })).toBe(
        false,
      );
    }
  });

  test('returns false for missing, zero-sized, or unmeasured/non-finite RTL views', () => {
    const rtlBounds = { sideProp: 'width' as const, end: 800, viewSize: 2400, rtl: true };
    expect(isRectBeyondPage(null, rtlBounds)).toBe(false);
    expect(isRectBeyondPage(undefined, rtlBounds)).toBe(false);
    expect(isRectBeyondPage({ x: 100, y: 100, width: 0, height: 0 }, rtlBounds)).toBe(false);
    // Negative rect.x with viewSize <= 0 would satisfy `0 - (-20) - 10 >= 5` without the guard.
    expect(
      isRectBeyondPage(
        { x: -20, y: 100, width: 10, height: 20 },
        { sideProp: 'width', end: 5, viewSize: 0, rtl: true },
      ),
    ).toBe(false);
    expect(
      isRectBeyondPage(
        { x: 100, y: 100, width: 10, height: 20 },
        { sideProp: 'width', end: 800, viewSize: Number.POSITIVE_INFINITY, rtl: true },
      ),
    ).toBe(false);
  });

  test('pageBreakFraction bisects an RTL sentence spanning a page break', () => {
    // 100 chars laid out right-to-left across the break between page 0 [1600, 2400]
    // and page 1 [800, 1600]: offsets 0..74 sit on page 0, offsets 75..99 on page 1.
    const bounds = { sideProp: 'width' as const, end: 800, viewSize: 2400, rtl: true };
    const rectForOffset = (offset: number) => ({
      x: 2340 - offset * 10,
      y: 100,
      width: 10,
      height: 20,
    });
    expect(
      pageBreakFraction(100, (offset) => isRectBeyondPage(rectForOffset(offset), bounds)),
    ).toBeCloseTo(0.75, 5);
  });
});
