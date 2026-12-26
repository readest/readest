// @vitest-environment node
import { describe, expect, test, vi } from 'vitest';
import { pageAxisOffset, pageBreakFraction } from '@/utils/ttsPageFollow';

// Measured in an Arabic EPUB on dev-web (1280×800, paginated, two columns): the
// renderer's page runs from 0 to 1006 along the reading direction, and the
// section document's right edge is at x = 4527.
describe('pageAxisOffset', () => {
  const end = 1006;
  const docRect = { right: 4527 };
  const char = (x: number) => ({ x, y: 40, right: x + 8 });

  test('a right-to-left page is measured from the right edge', () => {
    // The page being read sits at the right of the section; the last page at its left.
    expect(pageAxisOffset(char(4503), docRect, 'x', true)).toBeLessThan(end);
    expect(pageAxisOffset(char(4000), docRect, 'x', true)).toBeLessThan(end);
    expect(pageAxisOffset(char(3497), docRect, 'x', true)).toBeGreaterThanOrEqual(end);
    expect(pageAxisOffset(char(479), docRect, 'x', true)).toBeGreaterThanOrEqual(end);
  });

  test('a left-to-right page is measured from the left edge', () => {
    expect(pageAxisOffset(char(500), docRect, 'x', false)).toBe(500);
  });

  test('pages that stack down are measured from the top', () => {
    expect(pageAxisOffset(char(4503), docRect, 'y', true)).toBe(40);
  });
});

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
