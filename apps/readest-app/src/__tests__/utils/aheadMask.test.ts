// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  AHEAD_MASK_KEY,
  applyAheadMask,
  buildAheadRange,
  clearAheadMask,
  collectRubyAnnotationRects,
  drawAheadMask,
  resolvePageMaskColor,
} from '@/utils/aheadMask';

afterEach(() => {
  document.body.innerHTML = '';
  document.documentElement.removeAttribute('style');
  document.body.removeAttribute('style');
  vi.restoreAllMocks();
});

describe('drawAheadMask', () => {
  test('draws square-cornered rects matching the supplied color and clips to page bounds', () => {
    const g = drawAheadMask(
      [
        {
          left: 10,
          top: 20,
          right: 110,
          bottom: 40,
          width: 100,
          height: 20,
          page: { left: 15, top: 20, right: 90, bottom: 35 },
        },
        // Completely outside the page: should be skipped.
        {
          left: 200,
          top: 20,
          right: 250,
          bottom: 40,
          width: 50,
          height: 20,
          page: { left: 15, top: 20, right: 90, bottom: 35 },
        },
        // Zero-width unclipped rect: should be skipped.
        {
          left: 10,
          top: 10,
          right: 10,
          bottom: 20,
          width: 0,
          height: 10,
        },
      ],
      {
        color: '#112233',
        opacity: 0.9,
        extraRects: [{ left: 5, top: 6, right: 25, bottom: 16, width: 20, height: 10 }],
      },
    );

    expect(g.tagName.toLowerCase()).toBe('g');
    expect(g.getAttribute('fill')).toBe('#112233');
    expect(g.style.opacity).toBe('0.9');

    const rects = Array.from(g.querySelectorAll('rect'));
    expect(rects).toHaveLength(2);
    expect(rects[0]!.getAttribute('x')).toBe('15');
    expect(rects[0]!.getAttribute('y')).toBe('20');
    expect(rects[0]!.getAttribute('width')).toBe('75');
    expect(rects[0]!.getAttribute('height')).toBe('15');
    expect(rects[0]!.getAttribute('rx')).toBeNull();
    expect(rects[1]!.getAttribute('x')).toBe('5');
    expect(rects[1]!.getAttribute('width')).toBe('20');
  });

  test('uses #ffffff and opacity 1 by default', () => {
    const g = drawAheadMask([{ left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 }]);
    expect(g.getAttribute('fill')).toBe('#ffffff');
    expect(g.style.opacity).toBe('1');
    expect(g.querySelectorAll('rect')).toHaveLength(1);
  });
});

describe('resolvePageMaskColor', () => {
  test('prefers opaque body background, then documentElement, then --theme-bg-color, then fallbackBg, then #ffffff', () => {
    document.documentElement.style.setProperty('--theme-bg-color', '#faf4e6');
    document.body.style.backgroundColor = 'rgb(20, 30, 40)';
    expect(resolvePageMaskColor(document, '#123456')).toBe('rgb(20, 30, 40)');

    document.body.style.backgroundColor = 'rgba(0, 0, 0, 0)';
    expect(resolvePageMaskColor(document, '#123456')).toBe('#faf4e6');

    document.documentElement.style.removeProperty('--theme-bg-color');
    expect(resolvePageMaskColor(document, '#123456')).toBe('#123456');

    expect(resolvePageMaskColor(null, undefined)).toBe('#ffffff');
  });

  test('rejects transparent, semi-transparent, and unresolved var() colors', () => {
    document.body.style.backgroundColor = 'rgba(255, 255, 255, 0.5)';
    document.documentElement.style.setProperty('--theme-bg-color', 'var(--other-bg)');
    expect(resolvePageMaskColor(document, '#00000080')).toBe('#ffffff');
    expect(resolvePageMaskColor(document, '#0000')).toBe('#ffffff');
    expect(resolvePageMaskColor(document, 'rgb(0 0 0 / 0)')).toBe('#ffffff');
    expect(resolvePageMaskColor(document, 'hsla(0, 0%, 100%, 0.2)')).toBe('#ffffff');
    expect(resolvePageMaskColor(document, '#112233ff')).toBe('#112233ff');
  });

  test('falls back safely when getComputedStyle throws', () => {
    const fakeDoc = {
      documentElement: document.documentElement,
      body: document.body,
      defaultView: {
        getComputedStyle: () => {
          throw new Error('blocked');
        },
      },
    } as unknown as Document;
    expect(resolvePageMaskColor(fakeDoc, '#abcdef')).toBe('#abcdef');
  });
});

describe('buildAheadRange', () => {
  test('builds a range from activeRange.end to visibleRange.end when visibleRange is ahead', () => {
    const text = document.createTextNode('Alpha Beta Gamma Delta');
    document.body.append(text);

    const active = document.createRange();
    active.setStart(text, 0);
    active.setEnd(text, 5); // "Alpha"

    const visible = document.createRange();
    visible.setStart(text, 0);
    visible.setEnd(text, 16); // "Alpha Beta Gamma"

    const ahead = buildAheadRange(document, active, visible);
    expect(ahead?.toString()).toBe(' Beta Gamma');
  });

  test('returns null when visibleRange ends at or before activeRange.end', () => {
    const text = document.createTextNode('Alpha Beta Gamma');
    document.body.append(text);

    const active = document.createRange();
    active.setStart(text, 6);
    active.setEnd(text, 10); // "Beta"

    const visible = document.createRange();
    visible.setStart(text, 0);
    visible.setEnd(text, 10); // ends at active.end

    expect(buildAheadRange(document, active, visible)).toBeNull();
  });

  test('extends to root end when visibleRange is omitted and returns null when at end', () => {
    const text = document.createTextNode('Alpha Beta');
    document.body.append(text);

    const active = document.createRange();
    active.setStart(text, 0);
    active.setEnd(text, 5);

    expect(buildAheadRange(document, active)?.toString()).toBe(' Beta');

    const atEnd = document.createRange();
    atEnd.setStart(text, 6);
    atEnd.setEnd(text, 10);
    expect(buildAheadRange(document, atEnd)).toBeNull();
  });

  test('keeps range when only non-text media (img/svg) follows activeRange', () => {
    document.body.innerHTML = '<p>Done</p><img src="a.png" />';
    const pText = document.body.querySelector('p')!.firstChild!;
    const active = document.createRange();
    active.setStart(pText, 0);
    active.setEnd(pText, 4);

    const ahead = buildAheadRange(document, active);
    expect(ahead).not.toBeNull();
  });

  test('returns null when activeRange is detached from document', () => {
    const detached = document.createTextNode('detached');
    const active = document.createRange();
    active.setStart(detached, 0);
    active.setEnd(detached, 3);
    expect(buildAheadRange(document, active)).toBeNull();
  });
});

describe('collectRubyAnnotationRects', () => {
  test('collects rects for <rt>, <rtc>, and [cfi-inert] intersecting aheadRange, skipping zero-sized rects', () => {
    document.body.innerHTML =
      '<p><ruby>漢<rt id="rt1">かん</rt></ruby><ruby>字<rt id="rt2">じ</rt></ruby><span id="inert" cfi-inert="">note</span></p>';
    const rt1 = document.getElementById('rt1')!;
    const rt2 = document.getElementById('rt2')!;
    const inert = document.getElementById('inert')!;

    vi.spyOn(document.documentElement, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 400,
      bottom: 600,
      width: 400,
      height: 600,
    } as DOMRect);

    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
      if (rt1.contains(this.commonAncestorContainer)) {
        return [
          { left: 1, top: 1, right: 11, bottom: 9, width: 10, height: 8 } as DOMRect,
        ] as unknown as DOMRectList;
      }
      if (rt2.contains(this.commonAncestorContainer)) {
        return [
          { left: 20, top: 1, right: 30, bottom: 9, width: 10, height: 8 } as DOMRect,
          { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 } as DOMRect,
        ] as unknown as DOMRectList;
      }
      if (inert.contains(this.commonAncestorContainer)) {
        return [
          { left: 40, top: 1, right: 60, bottom: 9, width: 20, height: 8 } as DOMRect,
        ] as unknown as DOMRectList;
      }
      return [] as unknown as DOMRectList;
    });

    const ahead = document.createRange();
    ahead.setStartBefore(rt2.parentElement!);
    ahead.setEndAfter(inert);

    const rects = collectRubyAnnotationRects(document, ahead);
    expect(rects).toHaveLength(2);
    expect(rects[0]!.left).toBe(20);
    expect(rects[0]!.page).toEqual({ left: 0, top: 0, right: 400, bottom: 600 });
    expect(rects[1]!.left).toBe(40);
  });

  test('handles aheadRange whose commonAncestorContainer is inside an <rt>', () => {
    document.body.innerHTML = '<p><ruby>漢<rt id="rt1">かん</rt></ruby></p>';
    const rt1 = document.getElementById('rt1')!;
    vi.spyOn(Range.prototype, 'getClientRects').mockReturnValue([
      { left: 12, top: 2, right: 22, bottom: 10, width: 10, height: 8 } as DOMRect,
    ] as unknown as DOMRectList);

    const ahead = document.createRange();
    ahead.setStart(rt1.firstChild!, 1);
    ahead.setEnd(rt1.firstChild!, 2);

    const rects = collectRubyAnnotationRects(document, ahead);
    expect(rects).toHaveLength(1);
    expect(rects[0]!.left).toBe(12);
  });
});

describe('applyAheadMask & clearAheadMask', () => {
  test('removes mask on earlier sections, masks active section ahead range and full later sections', () => {
    const doc1 = document.implementation.createHTMLDocument('s1');
    doc1.body.textContent = 'Earlier section';
    const doc2 = document;
    const t2 = doc2.createTextNode('Read Unread');
    doc2.body.append(t2);
    const doc3 = document.implementation.createHTMLDocument('s3');
    doc3.body.textContent = 'Next section';
    doc3.createRange = () => document.createRange();
    const doc4 = document.implementation.createHTMLDocument('s4');
    doc4.createRange = () => document.createRange();

    const active = doc2.createRange();
    active.setStart(t2, 0);
    active.setEnd(t2, 4); // "Read"

    const ol1 = { add: vi.fn(), remove: vi.fn() };
    const ol2 = { add: vi.fn(), remove: vi.fn() };
    const ol3 = { add: vi.fn(), remove: vi.fn() };
    const ol4 = { add: vi.fn(), remove: vi.fn() };
    const view = {
      renderer: {
        getContents: () => [
          { doc: undefined, index: -1, overlayer: ol1 },
          { doc: doc1, index: 0, overlayer: ol1 },
          { doc: doc2, index: 1, overlayer: ol2 },
          { doc: doc3, index: 2, overlayer: ol3 },
          { doc: doc4, index: 3, overlayer: ol4 },
        ],
      },
    };

    applyAheadMask(view, active, 1, '#fefefe');

    expect(ol1.remove).toHaveBeenCalledWith(AHEAD_MASK_KEY);
    expect(ol1.add).not.toHaveBeenCalled();

    expect(ol2.add).toHaveBeenCalledTimes(1);
    expect((ol2.add.mock.calls[0]![1] as Range).toString()).toBe(' Unread');
    expect(ol2.add.mock.calls[0]![3]).toEqual({
      color: '#fefefe',
      getExtraRects: expect.any(Function),
    });

    expect(ol3.add).toHaveBeenCalledTimes(1);
    expect((ol3.add.mock.calls[0]![1] as Range).toString()).toBe('Next section');
    expect(ol3.add.mock.calls[0]![3]).toEqual({
      color: '#fefefe',
      getExtraRects: expect.any(Function),
    });

    // Empty subsequent section removes any stale mask rather than adding an empty one.
    expect(ol4.remove).toHaveBeenCalledWith(AHEAD_MASK_KEY);
    expect(ol4.add).not.toHaveBeenCalled();

    // When activeRange is at the end of the active section, active mask is removed.
    const atEnd = doc2.createRange();
    atEnd.setStart(t2, 5);
    atEnd.setEnd(t2, 11);
    applyAheadMask(view, atEnd, 1, '#fefefe');
    expect(ol2.remove).toHaveBeenCalledWith(AHEAD_MASK_KEY);

    ol1.remove.mockClear();
    ol2.remove.mockClear();
    ol3.remove.mockClear();
    ol4.remove.mockClear();
    clearAheadMask(view);
    expect(ol1.remove).toHaveBeenCalledWith(AHEAD_MASK_KEY);
    expect(ol2.remove).toHaveBeenCalledWith(AHEAD_MASK_KEY);
    expect(ol3.remove).toHaveBeenCalledWith(AHEAD_MASK_KEY);
    expect(ol4.remove).toHaveBeenCalledWith(AHEAD_MASK_KEY);
  });

  test('resolves documentElement bg, rejects CSS Color 4 alpha/keywords, and forces #ffffff on unstyledPdf', () => {
    document.documentElement.style.backgroundColor = 'rgb(10, 20, 30)';
    expect(resolvePageMaskColor(document, '#ffffff')).toBe('rgb(10, 20, 30)');

    document.documentElement.removeAttribute('style');
    expect(resolvePageMaskColor(document, 'rgb(0, 0, 0, 0.5)')).toBe('#ffffff');
    expect(resolvePageMaskColor(document, 'hsl(0, 0%, 100%, 0.4)')).toBe('#ffffff');
    expect(resolvePageMaskColor(document, 'hsl(0 0% 100% / 50%)')).toBe('#ffffff');
    expect(resolvePageMaskColor(document, 'rgb(10 20 30 / 100%)')).toBe('rgb(10 20 30 / 100%)');
    expect(resolvePageMaskColor(document, 'none')).toBe('#ffffff');
    expect(resolvePageMaskColor(document, 'currentcolor')).toBe('#ffffff');

    const textLayer = document.createElement('div');
    textLayer.className = 'textLayer';
    textLayer.setAttribute('data-main-rotation', '0');
    document.body.append(textLayer);
    document.body.style.backgroundColor = '#121212';
    expect(resolvePageMaskColor(document, '#121212', true)).toBe('#ffffff');
    expect(resolvePageMaskColor(document, '#121212', false)).toBe('#121212');
  });

  test('getExtraRects computes dynamic rects, includes void [cfi-inert], and excludes active <ruby>', () => {
    const p = document.createElement('p');
    const activeRuby = document.createElement('ruby');
    activeRuby.append(document.createTextNode('漢'));
    const activeRt = document.createElement('rt');
    activeRt.textContent = 'かん';
    activeRuby.append(activeRt);

    const aheadText = document.createTextNode(' ahead ');
    const voidInert = document.createElement('img');
    voidInert.setAttribute('cfi-inert', '');
    const futureRuby = document.createElement('ruby');
    futureRuby.append(document.createTextNode('字'));
    const futureRt = document.createElement('rt');
    futureRt.textContent = 'じ';
    futureRuby.append(futureRt);

    p.append(activeRuby, aheadText, voidInert, futureRuby);
    document.body.append(p);

    vi.spyOn(voidInert, 'getClientRects').mockReturnValue([
      { left: 10, top: 10, right: 30, bottom: 30, width: 20, height: 20 } as DOMRect,
    ] as unknown as DOMRectList);
    vi.spyOn(Range.prototype, 'getClientRects').mockReturnValue([
      { left: 40, top: 10, right: 60, bottom: 20, width: 20, height: 10 } as DOMRect,
    ] as unknown as DOMRectList);

    const activeRange = document.createRange();
    activeRange.setStart(activeRuby.firstChild!, 0);
    activeRange.setEnd(activeRuby.firstChild!, 1);

    const aheadRange = buildAheadRange(document, activeRange)!;
    const rects = collectRubyAnnotationRects(document, aheadRange, activeRange);
    // voidInert (10,10) + futureRt (40,10), activeRt is excluded
    expect(rects).toHaveLength(2);
    expect(rects[0]).toMatchObject({ left: 10, top: 10, width: 20, height: 20 });
    expect(rects[1]).toMatchObject({ left: 40, top: 10, width: 20, height: 10 });

    const g = drawAheadMask([], {
      color: '#fefefe',
      getExtraRects: () => collectRubyAnnotationRects(document, aheadRange, activeRange),
    });
    expect(g.querySelectorAll('rect')).toHaveLength(2);
  });

  test('buildAheadRange masks from activeRange.end to visibleRange.end when activeRange is inside visibleRange', () => {
    const p = document.createElement('p');
    const text = document.createTextNode('Read this ahead part');
    p.append(text);
    document.body.append(p);

    const activeRange = document.createRange();
    activeRange.setStart(text, 0);
    activeRange.setEnd(text, 4); // "Read"

    const visibleRange = document.createRange();
    visibleRange.setStart(text, 0); // starts at same offset as activeRange!
    visibleRange.setEnd(text, 14); // "Read this ahea"

    const ahead = buildAheadRange(document, activeRange, visibleRange);
    expect(ahead).not.toBeNull();
    expect(ahead!.toString()).toBe(' this ahea');
  });

  test('rejects CSS Color 4 calc(), color-mix(), light-dark(), and relative color syntax', () => {
    expect(resolvePageMaskColor(document, 'rgb(255 255 255 / calc(0.5))')).toBe('#ffffff');
    expect(resolvePageMaskColor(document, 'rgba(255, 255, 255, calc(1 - 0.5))')).toBe('#ffffff');
    expect(resolvePageMaskColor(document, 'color-mix(in srgb, red 50%, transparent)')).toBe(
      '#ffffff',
    );
    expect(resolvePageMaskColor(document, 'light-dark(transparent, #000)')).toBe('#ffffff');
    expect(resolvePageMaskColor(document, 'rgb(from rgba(0, 0, 0, 0.2) r g b)')).toBe('#ffffff');
  });

  test('collectRubyAnnotationRects includes childful non-text inert elements (svg with path) and applies WebKit zoom', () => {
    const p = document.createElement('p');
    const activeText = document.createTextNode('Read ');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('cfi-inert', '');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    svg.append(path);
    p.append(activeText, svg);
    document.body.append(p);

    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
      if (svg.contains(this.commonAncestorContainer)) {
        return [] as unknown as DOMRectList;
      }
      return [
        { left: 99, top: 99, right: 100, bottom: 100, width: 1, height: 1 } as DOMRect,
      ] as unknown as DOMRectList;
    });
    vi.spyOn(svg, 'getClientRects').mockReturnValue([
      { left: 10, top: 20, right: 30, bottom: 40, width: 20, height: 20 } as DOMRect,
    ] as unknown as DOMRectList);

    const activeRange = document.createRange();
    activeRange.setStart(activeText, 0);
    activeRange.setEnd(activeText, 4);
    const aheadRange = buildAheadRange(document, activeRange)!;

    const rects = collectRubyAnnotationRects(document, aheadRange, activeRange);
    expect(rects).toHaveLength(1);
    expect(rects[0]).toMatchObject({ left: 10, top: 20, width: 20, height: 20 });

    // WebKit zoom scaling
    const origUA = navigator.userAgent;
    Object.defineProperty(navigator, 'userAgent', {
      value:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15',
      configurable: true,
    });
    document.body.style.zoom = '2';
    try {
      const zoomed = collectRubyAnnotationRects(document, aheadRange, activeRange);
      expect(zoomed[0]).toMatchObject({ left: 20, top: 40, width: 40, height: 40 });
    } finally {
      Object.defineProperty(navigator, 'userAgent', { value: origUA, configurable: true });
    }
  });

  test('applyAheadMask handles chunked documents sharing activeSectionIndex and empty {} options', () => {
    const chunk0 = document.implementation.createHTMLDocument('c0');
    chunk0.body.textContent = 'Before';
    chunk0.createRange = () => document.createRange();

    const chunk1 = document;
    const t = chunk1.createTextNode('Read Unread');
    chunk1.body.append(t);

    const chunk2 = document.implementation.createHTMLDocument('c2');
    chunk2.body.textContent = 'After chunk';
    chunk2.createRange = () => document.createRange();

    const active = chunk1.createRange();
    active.setStart(t, 0);
    active.setEnd(t, 4);

    const ol0 = { add: vi.fn(), remove: vi.fn() };
    const ol1 = { add: vi.fn(), remove: vi.fn() };
    const ol2 = { add: vi.fn(), remove: vi.fn() };
    const view = {
      renderer: {
        getContents: () => [
          { doc: chunk0, index: 1, overlayer: ol0 },
          { doc: chunk1, index: 1, overlayer: ol1 },
          { doc: chunk2, index: 1, overlayer: ol2 },
        ],
      },
    };

    applyAheadMask(view, active, 1, '#fefefe', {});
    expect(ol0.remove).toHaveBeenCalledWith(AHEAD_MASK_KEY);
    expect(ol1.add).toHaveBeenCalledTimes(1);
    expect((ol1.add.mock.calls[0]![1] as Range).toString()).toBe(' Unread');
    expect(ol2.add).toHaveBeenCalledTimes(1);
    expect((ol2.add.mock.calls[0]![1] as Range).toString()).toBe('After chunk');
  });

  test('drawAheadMask clears rects array for hitTest bypass, skips boundary-only inert spans, and supports Range 5th arg & multi-page pageOfRect', () => {
    const rects = [{ left: 5, top: 5, right: 25, bottom: 15, width: 20, height: 10 }];
    const g = drawAheadMask(rects, { color: '#ffffff' });
    expect(g.style.pointerEvents).toBe('none');
    expect(rects).toHaveLength(0);

    // Boundary-touching [cfi-inert] span with activeRange ending at its end must not be masked
    const p = document.createElement('p');
    const inertSpan = document.createElement('span');
    inertSpan.setAttribute('cfi-inert', '');
    const inertText = document.createTextNode('1');
    inertSpan.append(inertText);
    const afterText = document.createTextNode(' next');
    p.append(inertSpan, afterText);
    document.body.append(p);

    const origRangeRects = Range.prototype.getClientRects;
    const inertRangeSpy = vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (
      this: Range,
    ) {
      if (inertSpan.contains(this.commonAncestorContainer)) {
        return [
          { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 } as DOMRect,
        ] as unknown as DOMRectList;
      }
      return origRangeRects.call(this);
    });
    vi.spyOn(document.documentElement, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 100,
      bottom: 200,
      width: 100,
      height: 200,
    } as DOMRect);

    const activeAtInertEnd = document.createRange();
    activeAtInertEnd.setStart(inertText, 0);
    activeAtInertEnd.setEnd(inertText, 1);
    const ahead = buildAheadRange(document, activeAtInertEnd)!;
    expect(collectRubyAnnotationRects(document, ahead, activeAtInertEnd)).toEqual([]);
    inertRangeSpy.mockRestore();

    // Range passed directly as 5th argument to applyAheadMask
    const ol = { add: vi.fn(), remove: vi.fn() };
    const vis = document.createRange();
    vis.setStart(inertText, 0);
    vis.setEnd(afterText, 3); // " ne"
    applyAheadMask(
      { renderer: { getContents: () => [{ doc: document, index: 0, overlayer: ol }] } },
      activeAtInertEnd,
      0,
      '#ffffff',
      vis,
    );
    expect((ol.add.mock.calls[0]![1] as Range).toString()).toBe(' ne');

    // Multi-page pageOfRect snapping & non-WebKit zoom=1.0
    const origUA = navigator.userAgent;
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 Chrome/120.0.0.0 Safari/537.36',
      configurable: true,
    });
    document.body.style.zoom = '2';
    const rt = document.createElement('rt');
    rt.textContent = 'furigana';
    p.append(rt);
    vi.spyOn(Range.prototype, 'getClientRects').mockReturnValue([
      { left: 120, top: 10, right: 160, bottom: 20, width: 40, height: 10 } as DOMRect,
    ] as unknown as DOMRectList);
    try {
      const fullAhead = buildAheadRange(document, activeAtInertEnd)!;
      const rtRects = collectRubyAnnotationRects(document, fullAhead, activeAtInertEnd);
      expect(rtRects[0]).toMatchObject({
        left: 120,
        width: 40,
        page: { left: 100, top: 0, right: 200, bottom: 200 },
      });
    } finally {
      Object.defineProperty(navigator, 'userAgent', { value: origUA, configurable: true });
    }
  });

  test('applyAheadMask uses DOM frameElement order when primary chunk is spliced to front of getContents()', () => {
    const parentDoc = document.implementation.createHTMLDocument('parent');
    const earlierFrame = parentDoc.createElement('div');
    const primaryFrame = parentDoc.createElement('div');
    const laterFrame = parentDoc.createElement('div');
    parentDoc.body.append(earlierFrame, primaryFrame, laterFrame);

    const makeChunkDoc = (title: string, frame: HTMLElement) => {
      const d = document.implementation.createHTMLDocument(title);
      d.createRange = () => document.createRange();
      Object.defineProperty(d, 'defaultView', {
        value: { frameElement: frame },
        configurable: true,
      });
      return d;
    };

    const earlierDoc = makeChunkDoc('earlier', earlierFrame);
    earlierDoc.body.textContent = 'Earlier chunk';
    const primaryDoc = document;
    const origDefaultView = Object.getOwnPropertyDescriptor(primaryDoc, 'defaultView');
    Object.defineProperty(primaryDoc, 'defaultView', {
      value: { frameElement: primaryFrame },
      configurable: true,
    });
    const t = primaryDoc.createTextNode('Read Unread');
    primaryDoc.body.append(t);
    const laterDoc = makeChunkDoc('later', laterFrame);
    laterDoc.body.textContent = 'Later chunk';

    try {
      const active = primaryDoc.createRange();
      active.setStart(t, 0);
      active.setEnd(t, 4);

      const olEarlier = { add: vi.fn(), remove: vi.fn() };
      const olPrimary = { add: vi.fn(), remove: vi.fn() };
      const olLater = { add: vi.fn(), remove: vi.fn() };

      // Simulate paginator.getContents() splicing primaryChunk ahead of earlierChunk
      applyAheadMask(
        {
          renderer: {
            getContents: () => [
              { doc: primaryDoc, index: 1, overlayer: olPrimary },
              { doc: earlierDoc, index: 1, overlayer: olEarlier },
              { doc: laterDoc, index: 1, overlayer: olLater },
            ],
          },
        },
        active,
        1,
        '#ffffff',
      );

      expect(olEarlier.remove).toHaveBeenCalledWith(AHEAD_MASK_KEY);
      expect(olEarlier.add).not.toHaveBeenCalled();
      expect(olPrimary.add).toHaveBeenCalledTimes(1);
      expect(olLater.add).toHaveBeenCalledTimes(1);
    } finally {
      if (origDefaultView) {
        Object.defineProperty(primaryDoc, 'defaultView', origDefaultView);
      } else {
        delete (primaryDoc as { defaultView?: unknown }).defaultView;
      }
    }
  });
});

describe('resolvePageMaskColor — CSS Color 4 math & invertedPdf', () => {
  test('rejects min(), clamp(), and malformed alpha tokens', () => {
    document.body.style.backgroundColor = 'rgb(255 255 255 / min(0.5, 1))';
    expect(resolvePageMaskColor(document, '#123456')).toBe('#123456');
    document.body.style.backgroundColor = 'rgba(0, 0, 0, clamp(0, 0.5, 1))';
    expect(resolvePageMaskColor(document, '#123456')).toBe('#123456');
    document.body.style.backgroundColor = 'rgba(0, 0, 0, 1px)';
    expect(resolvePageMaskColor(document, '#123456')).toBe('#123456');
    document.body.style.backgroundColor = '';
  });

  test('returns #000000 on inverted dark PDFs', () => {
    const textLayer = document.createElement('div');
    textLayer.className = 'textLayer';
    textLayer.setAttribute('data-main-rotation', '0');
    document.body.append(textLayer);
    document.body.style.backgroundColor = 'rgb(34, 34, 34)';
    expect(resolvePageMaskColor(document, '#222222', false, true)).toBe('#000000');
    document.body.style.backgroundColor = '';
  });
});

describe('collectRubyAnnotationRects — compound ruby, nested inert, and media elements', () => {
  test('handles compound ruby, nested [cfi-inert], boundary-only svg, first-child seeking, and childless boundary', () => {
    const ruby = document.createElement('ruby');
    const base1 = document.createTextNode('漢');
    const rt1 = document.createElement('rt');
    rt1.textContent = 'かん';
    const base2 = document.createTextNode('字');
    const rt2 = document.createElement('rt');
    rt2.textContent = 'じ';
    ruby.append(base1, rt1, base2, rt2);

    const outerInert = document.createElement('span');
    outerInert.setAttribute('cfi-inert', '');
    const innerInert = document.createElement('span');
    innerInert.setAttribute('cfi-inert', '');
    innerInert.textContent = 'note';
    outerInert.append(innerInert);

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('cfi-inert', '');
    const svgText = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    const svgNode = document.createTextNode('1');
    svgText.append(svgNode);
    svg.append(svgText);

    document.body.append(svg, ruby, outerInert);

    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
      const node = this.commonAncestorContainer;
      if (rt1.contains(node)) {
        return [
          { left: 10, top: 10, right: 20, bottom: 20, width: 10, height: 10 } as DOMRect,
        ] as unknown as DOMRectList;
      }
      if (rt2.contains(node)) {
        return [
          { left: 20, top: 10, right: 30, bottom: 20, width: 10, height: 10 } as DOMRect,
        ] as unknown as DOMRectList;
      }
      if (innerInert.contains(node)) {
        return [
          { left: 40, top: 10, right: 50, bottom: 20, width: 10, height: 10 } as DOMRect,
        ] as unknown as DOMRectList;
      }
      if (outerInert.contains(node)) {
        return [
          { left: 30, top: 10, right: 50, bottom: 20, width: 20, height: 10 } as DOMRect,
        ] as unknown as DOMRectList;
      }
      return [] as unknown as DOMRectList;
    });
    vi.spyOn(svg, 'getClientRects').mockReturnValue([
      { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 } as DOMRect,
    ] as unknown as DOMRectList);
    vi.spyOn(document.documentElement, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 100,
      bottom: 200,
      width: 100,
      height: 200,
    } as DOMRect);

    const active = document.createRange();
    active.setStart(svgNode, 1);
    active.setEnd(base1, 1);
    const aheadFromSvg = document.createRange();
    aheadFromSvg.setStart(svgNode, 1);
    aheadFromSvg.setEnd(svg, 1);
    expect(collectRubyAnnotationRects(document, aheadFromSvg, active)).toEqual([]);

    const ahead = buildAheadRange(document, active)!;
    const rects = collectRubyAnnotationRects(document, ahead, active);
    expect(rects.map((r) => r.left)).toEqual([20, 30]);

    document.body.prepend(outerInert);
    const fullBody = document.createRange();
    fullBody.selectNodeContents(document.body);
    expect(collectRubyAnnotationRects(document, fullBody).some((r) => r.left === 30)).toBe(true);

    const img = document.createElement('img');
    img.setAttribute('cfi-inert', '');
    vi.spyOn(img, 'getClientRects').mockReturnValue([
      { left: 60, top: 10, right: 80, bottom: 20, width: 20, height: 10 } as DOMRect,
    ] as unknown as DOMRectList);
    document.body.prepend(img);
    const toImgStart = document.createRange();
    toImgStart.setStart(outerInert.firstChild!, 0);
    toImgStart.setEnd(img, 0);
    expect(collectRubyAnnotationRects(document, toImgStart).some((r) => r.left === 60)).toBe(false);
  });

  test('masks <video><source/></video>, <canvas>, comment-only <math>, and mixed-content <svg cfi-inert> via element rects', () => {
    const video = document.createElement('video');
    video.setAttribute('cfi-inert', '');
    video.append(document.createElement('source'));
    const canvas = document.createElement('canvas');
    const mathComment = document.createElement('math');
    mathComment.append(document.createComment('comment'));
    const mixedSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    mixedSvg.setAttribute('cfi-inert', '');
    const svgRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    const svgText = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    svgText.textContent = 'Label';
    mixedSvg.append(svgRect, svgText);
    document.body.append(video, canvas, mathComment, mixedSvg);

    vi.spyOn(Range.prototype, 'getClientRects').mockReturnValue([
      { left: 999, top: 0, right: 1005, bottom: 10, width: 6, height: 10 } as DOMRect,
    ] as unknown as DOMRectList);
    vi.spyOn(video, 'getClientRects').mockReturnValue([
      { left: 70, top: 10, right: 90, bottom: 20, width: 20, height: 10 } as DOMRect,
    ] as unknown as DOMRectList);
    vi.spyOn(canvas, 'getClientRects').mockReturnValue([
      { left: 75, top: 10, right: 95, bottom: 20, width: 20, height: 10 } as DOMRect,
    ] as unknown as DOMRectList);
    vi.spyOn(mathComment, 'getClientRects').mockReturnValue([
      { left: 80, top: 10, right: 98, bottom: 20, width: 18, height: 10 } as DOMRect,
    ] as unknown as DOMRectList);
    vi.spyOn(mixedSvg, 'getClientRects').mockReturnValue([
      { left: 85, top: 10, right: 185, bottom: 110, width: 100, height: 100 } as DOMRect,
    ] as unknown as DOMRectList);

    const mediaRange = document.createRange();
    mediaRange.setStartBefore(video);
    mediaRange.setEndAfter(mixedSvg);
    const mediaRects = collectRubyAnnotationRects(document, mediaRange);
    expect(mediaRects.map((r) => r.left)).toEqual([70, 75, 80, 85]);
  });
});

describe('applyAheadMask — PDF options', () => {
  test('forwards unstyledPdf and invertedPdf options to resolvePageMaskColor', () => {
    const textLayer = document.createElement('div');
    textLayer.className = 'textLayer';
    textLayer.setAttribute('data-main-rotation', '0');
    const t = document.createTextNode('Read Unread');
    document.body.append(textLayer, t);
    document.body.style.backgroundColor = 'rgb(34, 34, 34)';

    const active = document.createRange();
    active.setStart(t, 0);
    active.setEnd(t, 4);
    const ol = { add: vi.fn(), remove: vi.fn() };
    const view = { renderer: { getContents: () => [{ doc: document, index: 0, overlayer: ol }] } };

    applyAheadMask(view, active, 0, '#222222', { unstyledPdf: true });
    expect(ol.add.mock.calls[0]![3].color).toBe('#ffffff');

    ol.add.mockClear();
    applyAheadMask(view, active, 0, '#222222', { invertedPdf: true });
    expect(ol.add.mock.calls[0]![3].color).toBe('#000000');
    document.body.style.backgroundColor = '';
  });

  test('handles mixed <svg cfi-inert>, boundary whitespace/empty <mi>, and grouped <rb>/<rt>', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('cfi-inert', '');
    const svgText = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    const helloNode = document.createTextNode('Hello');
    svgText.append(helloNode);
    const svgRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    svg.append(svgText, svgRect);

    const trailingSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    trailingSvg.setAttribute('cfi-inert', '');
    const trailingTextEl = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    const trailingWord = document.createTextNode('End');
    trailingTextEl.append(trailingWord);
    trailingSvg.append(
      document.createTextNode('\n  '),
      trailingTextEl,
      document.createTextNode('\n'),
    );

    const math = document.createElement('math');
    math.setAttribute('cfi-inert', '');
    const mi = document.createElement('mi');
    const miText = document.createTextNode('x');
    mi.append(miText);
    math.append(mi);

    const groupedRuby = document.createElement('ruby');
    const rb1 = document.createElement('rb');
    const rb1Text = document.createTextNode('漢');
    rb1.append(rb1Text);
    const rb2 = document.createElement('rb');
    rb2.textContent = '字';
    const rt1 = document.createElement('rt');
    rt1.textContent = 'かん';
    const rt2 = document.createElement('rt');
    rt2.textContent = 'じ';
    groupedRuby.append(rb1, rb2, rt1, rt2);

    document.body.append(svg, trailingSvg, math, groupedRuby);

    vi.spyOn(svg, 'getClientRects').mockReturnValue([
      { left: 500, top: 0, right: 600, bottom: 20, width: 100, height: 20 } as DOMRect,
    ] as unknown as DOMRectList);
    vi.spyOn(svgRect, 'getClientRects').mockReturnValue([
      { left: 15, top: 0, right: 25, bottom: 10, width: 10, height: 10 } as DOMRect,
    ] as unknown as DOMRectList);
    vi.spyOn(trailingSvg, 'getClientRects').mockReturnValue([
      { left: 600, top: 0, right: 700, bottom: 20, width: 100, height: 20 } as DOMRect,
    ] as unknown as DOMRectList);
    vi.spyOn(math, 'getClientRects').mockReturnValue([
      { left: 700, top: 0, right: 750, bottom: 20, width: 50, height: 20 } as DOMRect,
    ] as unknown as DOMRectList);
    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
      const node = this.commonAncestorContainer;
      if (rt1.contains(node)) {
        return [
          { left: 30, top: 0, right: 40, bottom: 10, width: 10, height: 10 } as DOMRect,
        ] as unknown as DOMRectList;
      }
      if (rt2.contains(node)) {
        return [
          { left: 40, top: 0, right: 50, bottom: 10, width: 10, height: 10 } as DOMRect,
        ] as unknown as DOMRectList;
      }
      return [] as unknown as DOMRectList;
    });
    vi.spyOn(document.documentElement, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 200,
      width: 1000,
      height: 200,
    } as DOMRect);

    // 1. Mixed <svg cfi-inert>: active ends after "Hello", only unread <rect> is masked (not whole svg 500)
    const activeSvg = document.createRange();
    activeSvg.setStart(helloNode, 0);
    activeSvg.setEnd(helloNode, 5);
    const aheadSvg = document.createRange();
    aheadSvg.setStart(helloNode, 5);
    aheadSvg.setEndAfter(svg);
    expect(collectRubyAnnotationRects(document, aheadSvg, activeSvg).map((r) => r.left)).toEqual([
      15,
    ]);

    // 2. Trailing whitespace after </text> in <svg cfi-inert>: 0 unread content -> skipped
    const aheadTrailing = document.createRange();
    aheadTrailing.setStart(trailingWord, 3);
    aheadTrailing.setEnd(trailingSvg, trailingSvg.childNodes.length);
    expect(collectRubyAnnotationRects(document, aheadTrailing)).toEqual([]);

    // 3. Empty cloned <mi></mi> shell in <math cfi-inert>: 0 unread content -> skipped
    const aheadMath = document.createRange();
    aheadMath.setStart(miText, 1);
    aheadMath.setEnd(math, math.childNodes.length);
    expect(collectRubyAnnotationRects(document, aheadMath)).toEqual([]);

    // 4. Grouped <rb>/<rt>: finishing <rb>漢</rb> leaves <rt>かん</rt> unmasked and masks <rt>じ</rt>
    const activeRuby = document.createRange();
    activeRuby.setStart(rb1Text, 0);
    activeRuby.setEnd(rb1Text, 1);
    const aheadRuby = buildAheadRange(document, activeRuby)!;
    expect(collectRubyAnnotationRects(document, aheadRuby, activeRuby).map((r) => r.left)).toEqual([
      40,
    ]);
  });

  test('computes mix-blend-mode: overlay color when overlayDarkPdf is true', () => {
    const textLayer = document.createElement('div');
    textLayer.className = 'textLayer';
    textLayer.setAttribute('data-main-rotation', '0');
    const t = document.createTextNode('Read Unread');
    document.body.append(textLayer, t);
    document.body.style.backgroundColor = 'rgb(30, 30, 30)';

    const active = document.createRange();
    active.setStart(t, 0);
    active.setEnd(t, 4);
    const ol = { add: vi.fn(), remove: vi.fn() };
    const view = { renderer: { getContents: () => [{ doc: document, index: 0, overlayer: ol }] } };

    applyAheadMask(view, active, 0, '#1e1e1e', { overlayDarkPdf: true });
    expect(ol.add.mock.calls[0]![3].color).toBe('#3c3c3c');
    document.body.style.backgroundColor = '';
  });

  test('handles text-free partial svg, leaf boundary touching, grouped <rtc><rt>, skipRangeRects, and hex/pct overlay colors', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('cfi-inert', '');
    const rect1 = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    const rect2 = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    svg.append(rect1, rect2);

    const rtcRuby = document.createElement('ruby');
    const rb1 = document.createElement('rb');
    const rb1Text = document.createTextNode('漢');
    rb1.append(rb1Text);
    const rb2 = document.createElement('rb');
    const rb2Text = document.createTextNode('字');
    rb2.append(rb2Text);
    const rtc = document.createElement('rtc');
    const rt1 = document.createElement('rt');
    rt1.textContent = 'かん';
    const rt2 = document.createElement('rt');
    rt2.textContent = 'じ';
    rtc.append(rt1, rt2);
    rtcRuby.append(rb1, rb2, rtc);

    const endBase = document.createTextNode('前');
    const endRuby = document.createElement('ruby');
    const endRt = document.createElement('rt');
    endRt.textContent = 'ほん';
    endRuby.append(endRt);

    document.body.append(svg, rtcRuby, endBase, endRuby);

    vi.spyOn(svg, 'getClientRects').mockReturnValue([
      { left: 0, top: 0, right: 500, bottom: 50, width: 500, height: 50 } as DOMRect,
    ] as unknown as DOMRectList);
    vi.spyOn(rect1, 'getClientRects').mockReturnValue([
      { left: 10, top: 0, right: 20, bottom: 10, width: 10, height: 10 } as DOMRect,
    ] as unknown as DOMRectList);
    vi.spyOn(rect2, 'getClientRects').mockReturnValue([
      { left: 30, top: 0, right: 40, bottom: 10, width: 10, height: 10 } as DOMRect,
    ] as unknown as DOMRectList);
    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
      if (this.intersectsNode(rt1) && this.comparePoint(rt1, 0) === 0) {
        return [
          { left: 100, top: 0, right: 120, bottom: 10, width: 20, height: 10 } as DOMRect,
        ] as unknown as DOMRectList;
      }
      if (this.intersectsNode(rt2) && this.comparePoint(rt2, 0) === 0) {
        return [
          { left: 130, top: 0, right: 150, bottom: 10, width: 20, height: 10 } as DOMRect,
        ] as unknown as DOMRectList;
      }
      if (this.intersectsNode(endRt) && this.comparePoint(endRt, 0) === 0) {
        return [
          { left: 200, top: 0, right: 220, bottom: 10, width: 20, height: 10 } as DOMRect,
        ] as unknown as DOMRectList;
      }
      return [] as unknown as DOMRectList;
    });
    vi.spyOn(document.documentElement, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 200,
      width: 1000,
      height: 200,
    } as DOMRect);

    // 1. Text-free partial <svg cfi-inert>: rect1 read, ahead starts at rect2 -> only rect2 (30) masked
    const aheadSvg = document.createRange();
    aheadSvg.setStartBefore(rect2);
    aheadSvg.setEndAfter(rect2);
    expect(collectRubyAnnotationRects(document, aheadSvg).map((r) => r.left)).toEqual([30]);

    // 2. Boundary touching at (rect2, 0): ahead ends at (rect2, 0) -> rect2 NOT masked
    const aheadTouchLeaf = document.createRange();
    aheadTouchLeaf.setStartBefore(rect1);
    aheadTouchLeaf.setEnd(rect2, 0);
    expect(collectRubyAnnotationRects(document, aheadTouchLeaf).map((r) => r.left)).toEqual([10]);

    // 3. Grouped <ruby><rb>..<rb><rtc><rt>..</rt></rtc></ruby>: <rtc> skipped, rt2 (130) masked
    const activeRtc = document.createRange();
    activeRtc.setStart(rb1Text, 0);
    activeRtc.setEnd(rb1Text, 1);
    const aheadRtc = document.createRange();
    aheadRtc.setStart(rb1Text, 1);
    aheadRtc.setEndAfter(rtcRuby);
    expect(collectRubyAnnotationRects(document, aheadRtc, activeRtc).map((r) => r.left)).toEqual([
      130,
    ]);

    // 4. Range containing only <rt> sets skipRangeRects: true in applyAheadMask
    const activeEndBase = document.createRange();
    activeEndBase.setStart(endBase, 0);
    activeEndBase.setEnd(endBase, 1);
    const visEnd = document.createRange();
    visEnd.setStart(endBase, 0);
    visEnd.setEndAfter(endRuby);
    const ol = { add: vi.fn(), remove: vi.fn() };
    applyAheadMask(
      { renderer: { getContents: () => [{ doc: document, index: 0, overlayer: ol }] } },
      activeEndBase,
      0,
      '#ffffff',
      { visibleRange: visEnd },
    );
    expect(ol.add).toHaveBeenCalledTimes(1);
    expect(ol.add.mock.calls[0]![3].skipRangeRects).toBe(true);
    const fallbackRects = [{ left: 999, top: 0, right: 1010, bottom: 10, width: 11, height: 10 }];
    const g = drawAheadMask(fallbackRects, ol.add.mock.calls[0]![3]);
    const drawnRects = Array.from(g.querySelectorAll('rect'));
    expect(drawnRects).toHaveLength(1);
    expect(drawnRects[0]!.getAttribute('x')).toBe('200');
    expect(fallbackRects).toHaveLength(0);

    // 5. overlayDarkPdf supports #rgba, #rrggbbaa, and percentage rgb(r%, g%, b%)
    const textLayer = document.createElement('div');
    textLayer.className = 'textLayer';
    textLayer.setAttribute('data-main-rotation', '0');
    document.body.append(textLayer);
    expect(resolvePageMaskColor(document, '#123f', false, false, true)).toBe('#224466');
    expect(resolvePageMaskColor(document, '#102030ff', false, false, true)).toBe('#204060');
    expect(resolvePageMaskColor(document, 'rgb(10% 20% 30%)', false, false, true)).toBe('#34669a');
  });

  test('masks whitespace-only <video> with skipRangeRects and parses signed/leading-dot rgb()', () => {
    const prev = document.createTextNode('Prev');
    const video = document.createElement('video');
    video.textContent = '\n  ';
    document.body.append(prev, video);

    vi.spyOn(video, 'getClientRects').mockReturnValue([
      { left: 50, top: 10, right: 150, bottom: 90, width: 100, height: 80 } as DOMRect,
    ] as unknown as DOMRectList);
    vi.spyOn(document.documentElement, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 200,
      width: 1000,
      height: 200,
    } as DOMRect);

    const active = document.createRange();
    active.setStart(prev, 0);
    active.setEnd(prev, 4);
    const ol = { add: vi.fn(), remove: vi.fn() };
    applyAheadMask(
      { renderer: { getContents: () => [{ doc: document, index: 0, overlayer: ol }] } },
      active,
      0,
      '#ffffff',
    );
    expect(ol.add).toHaveBeenCalledTimes(1);
    expect(ol.add.mock.calls[0]![3].skipRangeRects).toBe(true);
    expect(ol.add.mock.calls[0]![3].getExtraRects().map((r: { left: number }) => r.left)).toEqual([
      50,
    ]);

    const textLayer = document.createElement('div');
    textLayer.className = 'textLayer';
    textLayer.setAttribute('data-main-rotation', '0');
    document.body.append(textLayer);
    expect(resolvePageMaskColor(document, 'rgb(.5%, 20%, 30%)', false, false, true)).toBe(
      '#02669a',
    );
    expect(resolvePageMaskColor(document, 'rgb(-10, +20, .5)', false, false, true)).toBe('#002802');
    expect(resolvePageMaskColor(document, 'rgb(200, 100, 50)', false, false, true)).toBe('#ffc864');
  });

  test('masks partial non-inert <svg> leaves and multi-track <rtc> ruby annotations', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const textEl = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    const textNode = document.createTextNode('Hello');
    textEl.append(textNode);
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    svg.append(textEl, rect);

    const ruby = document.createElement('ruby');
    const rb1 = document.createElement('rb');
    const rb1Text = document.createTextNode('漢');
    rb1.append(rb1Text);
    const rb2 = document.createElement('rb');
    const rb2Text = document.createTextNode('字');
    rb2.append(rb2Text);
    const rtc1 = document.createElement('rtc');
    const rt1a = document.createElement('rt');
    rt1a.textContent = 'かん';
    const rt1b = document.createElement('rt');
    rt1b.textContent = 'じ';
    rtc1.append(rt1a, rt1b);
    const rtc2 = document.createElement('rtc');
    const rt2a = document.createElement('rt');
    rt2a.textContent = 'kan';
    const rt2b = document.createElement('rt');
    rt2b.textContent = 'ji';
    rtc2.append(rt2a, rt2b);
    ruby.append(rb1, rb2, rtc1, rtc2);

    document.body.append(svg, ruby);

    vi.spyOn(rect, 'getClientRects').mockReturnValue([
      { left: 45, top: 0, right: 65, bottom: 10, width: 20, height: 10 } as DOMRect,
    ] as unknown as DOMRectList);
    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
      if (this.intersectsNode(rt1b) && this.comparePoint(rt1b, 0) === 0) {
        return [
          { left: 100, top: 0, right: 120, bottom: 10, width: 20, height: 10 } as DOMRect,
        ] as unknown as DOMRectList;
      }
      if (this.intersectsNode(rt2b) && this.comparePoint(rt2b, 0) === 0) {
        return [
          { left: 200, top: 0, right: 220, bottom: 10, width: 20, height: 10 } as DOMRect,
        ] as unknown as DOMRectList;
      }
      return [] as unknown as DOMRectList;
    });
    vi.spyOn(document.documentElement, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 200,
      width: 1000,
      height: 200,
    } as DOMRect);

    // 1. Partial non-inert <svg>: active ends after "Hello", visibleRange ends inside <svg> after rect
    const activeSvg = document.createRange();
    activeSvg.setStart(textNode, 0);
    activeSvg.setEnd(textNode, 5);
    const visSvg = document.createRange();
    visSvg.setStart(textNode, 0);
    visSvg.setEndAfter(rect);
    const ol = { add: vi.fn(), remove: vi.fn() };
    applyAheadMask(
      { renderer: { getContents: () => [{ doc: document, index: 0, overlayer: ol }] } },
      activeSvg,
      0,
      '#ffffff',
      { visibleRange: visSvg },
    );
    expect(ol.add).toHaveBeenCalledTimes(1);
    expect(ol.add.mock.calls[0]![3].skipRangeRects).toBe(true);
    expect(ol.add.mock.calls[0]![3].getExtraRects().map((r: { left: number }) => r.left)).toEqual([
      45,
    ]);

    // 2. Multi-track <rtc>: finishing rb1 leaves both rt1a & rt2a unmasked, masks rt1b (100) & rt2b (200)
    const activeRuby = document.createRange();
    activeRuby.setStart(rb1Text, 0);
    activeRuby.setEnd(rb1Text, 1);
    const aheadRuby = document.createRange();
    aheadRuby.setStart(rb1Text, 1);
    aheadRuby.setEndAfter(ruby);
    expect(collectRubyAnnotationRects(document, aheadRuby, activeRuby).map((r) => r.left)).toEqual([
      100, 200,
    ]);
  });

  test('masks unread <svg> leaves even when aheadRange extends outside the <svg>', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const textEl = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    const textNode = document.createTextNode('Hello');
    textEl.append(textNode);
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    svg.append(textEl, rect);
    const after = document.createTextNode(' after');
    document.body.append(svg, after);

    vi.spyOn(rect, 'getClientRects').mockReturnValue([
      { left: 55, top: 0, right: 75, bottom: 10, width: 20, height: 10 } as DOMRect,
    ] as unknown as DOMRectList);
    vi.spyOn(document.documentElement, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 200,
      width: 1000,
      height: 200,
    } as DOMRect);

    const active = document.createRange();
    active.setStart(textNode, 0);
    active.setEnd(textNode, 5);
    const ahead = buildAheadRange(document, active)!;
    expect(collectRubyAnnotationRects(document, ahead, active).map((r) => r.left)).toEqual([55]);
  });

  test('ignores PDF mask overrides when .textLayer[data-main-rotation] is absent', () => {
    expect(resolvePageMaskColor(document, '#faf4e6', true, true, true)).toBe('#faf4e6');
  });

  test('does not mask bare <rt> of active <rb> when <ruby> also has <rtc><rt>', () => {
    const ruby = document.createElement('ruby');
    const rb1 = document.createElement('rb');
    const rb1Text = document.createTextNode('漢');
    rb1.append(rb1Text);
    const rb2 = document.createElement('rb');
    const rb2Text = document.createTextNode('字');
    rb2.append(rb2Text);
    const rt1 = document.createElement('rt');
    rt1.textContent = 'かん';
    const rt2 = document.createElement('rt');
    rt2.textContent = 'じ';
    const rtc = document.createElement('rtc');
    const rtcRt1 = document.createElement('rt');
    rtcRt1.textContent = 'kan';
    const rtcRt2 = document.createElement('rt');
    rtcRt2.textContent = 'ji';
    rtc.append(rtcRt1, rtcRt2);
    ruby.append(rb1, rb2, rt1, rt2, rtc);
    document.body.append(ruby);

    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
      if (this.intersectsNode(rt1) && this.comparePoint(rt1, 0) === 0) {
        return [
          { left: 10, top: 0, right: 30, bottom: 10, width: 20, height: 10 } as DOMRect,
        ] as unknown as DOMRectList;
      }
      if (this.intersectsNode(rt2) && this.comparePoint(rt2, 0) === 0) {
        return [
          { left: 40, top: 0, right: 60, bottom: 10, width: 20, height: 10 } as DOMRect,
        ] as unknown as DOMRectList;
      }
      if (this.intersectsNode(rtcRt1) && this.comparePoint(rtcRt1, 0) === 0) {
        return [
          { left: 110, top: 0, right: 130, bottom: 10, width: 20, height: 10 } as DOMRect,
        ] as unknown as DOMRectList;
      }
      if (this.intersectsNode(rtcRt2) && this.comparePoint(rtcRt2, 0) === 0) {
        return [
          { left: 140, top: 0, right: 160, bottom: 10, width: 20, height: 10 } as DOMRect,
        ] as unknown as DOMRectList;
      }
      return [] as unknown as DOMRectList;
    });
    vi.spyOn(document.documentElement, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 200,
      width: 1000,
      height: 200,
    } as DOMRect);

    const active = document.createRange();
    active.setStart(rb1Text, 0);
    active.setEnd(rb1Text, 1);
    const ahead = buildAheadRange(document, active)!;
    // Only the second base's annotations (rt2=40, rtcRt2=140) should be masked; rt1=10 and rtcRt1=110 stay visible.
    expect(collectRubyAnnotationRects(document, ahead, active).map((r) => r.left)).toEqual([
      40, 140,
    ]);
  });

  test('getExtraRects consumes cached ruby rects once and recomputes fresh rects on subsequent redraws', () => {
    const ruby = document.createElement('ruby');
    const rb1 = document.createTextNode('漢');
    const rt1 = document.createElement('rt');
    rt1.textContent = 'かん';
    const rb2 = document.createTextNode('字');
    const rt2 = document.createElement('rt');
    rt2.textContent = 'じ';
    ruby.append(rb1, rt1, rb2, rt2);
    document.body.append(ruby);

    let currentLeft = 40;
    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
      if (this.intersectsNode(rt2) && this.comparePoint(rt2, 0) === 0) {
        return [
          {
            left: currentLeft,
            top: 0,
            right: currentLeft + 20,
            bottom: 10,
            width: 20,
            height: 10,
          } as DOMRect,
        ] as unknown as DOMRectList;
      }
      return [] as unknown as DOMRectList;
    });
    vi.spyOn(document.documentElement, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 200,
      width: 1000,
      height: 200,
    } as DOMRect);

    const overlayer = { add: vi.fn(), remove: vi.fn() };
    const view = {
      renderer: {
        getContents: () => [{ index: 0, doc: document, overlayer }],
      },
    };
    const active = document.createRange();
    active.setStart(rb1, 0);
    active.setEnd(rb1, 1);

    applyAheadMask(view, active, 0, '#ffffff');
    const addCall = overlayer.add.mock.calls.find((c) => c[0] === AHEAD_MASK_KEY);
    expect(addCall).toBeTruthy();
    const getExtraRects = addCall![3].getExtraRects as () => { left: number }[];
    expect(getExtraRects().map((r) => r.left)).toEqual([40]);

    // Simulate a layout/resize shift and redraw: cached rects must not be stale.
    currentLeft = 95;
    expect(getExtraRects().map((r) => r.left)).toEqual([95]);
  });

  test('supports custom overlay keys so TTS and RSVP masks do not clobber each other', () => {
    const p = document.createElement('p');
    const text = document.createTextNode('Hello world');
    p.append(text);
    document.body.append(p);

    const overlayer = { add: vi.fn(), remove: vi.fn() };
    const view = {
      renderer: {
        getContents: () => [{ index: 0, doc: document, overlayer }],
      },
    };
    const active = document.createRange();
    active.setStart(text, 0);
    active.setEnd(text, 5);

    applyAheadMask(view, active, 0, '#ffffff');
    applyAheadMask(view, active, 0, '#ffffff', { key: 'rsvp-ahead-mask' });
    expect(overlayer.add.mock.calls.map((c) => c[0])).toEqual([AHEAD_MASK_KEY, 'rsvp-ahead-mask']);

    clearAheadMask(view, 'rsvp-ahead-mask');
    expect(overlayer.remove).toHaveBeenCalledWith('rsvp-ahead-mask');
    expect(overlayer.remove).not.toHaveBeenCalledWith(AHEAD_MASK_KEY);
  });
});
