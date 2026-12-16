import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  AHEAD_MASK_KEY,
  type AheadMaskOverlayer,
  type AheadMaskRect,
  type AheadMaskView,
  applyAheadMask,
  buildAheadRange,
  clearAheadMask,
  collectRubyAnnotationRects,
  drawAheadMask,
  resolvePageMaskColor,
} from '@/utils/aheadMask';

const r = (left: number, top: number, width: number, height: number): DOMRect =>
  ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;
const mk = (sc: Node, so: number, ec: Node, eo: number, d = document) => {
  const rng = d.createRange();
  rng.setStart(sc, so);
  rng.setEnd(ec, eo);
  return rng;
};
const origRects = Range.prototype.getClientRects;

beforeEach(() => {
  document.body.innerHTML = '';
  document.body.style.cssText = '';
  document.documentElement.style.cssText = '';
});
afterEach(() => {
  Range.prototype.getClientRects = origRects;
  vi.restoreAllMocks();
});

describe('aheadMask', () => {
  test('drawAheadMask clips to page bounds, supports extra/skip rects, and clears rects', () => {
    const rects: AheadMaskRect[] = [
      { ...r(10, 20, 110, 30), page: { left: 0, top: 0, right: 100, bottom: 40 } },
    ];
    const g = drawAheadMask(rects, { color: '#112233', getExtraRects: () => [r(5, 5, 10, 20)] });
    expect(g.style.pointerEvents).toBe('none');
    expect(rects).toHaveLength(0);
    const dims = Array.from(g.querySelectorAll('rect')).map(
      (e) => `${e.getAttribute('x')},${e.getAttribute('width')},${e.getAttribute('height')}`,
    );
    expect(dims).toEqual(['10,90,20', '5,10,20']);
    const skip = drawAheadMask([r(0, 0, 50, 20)], { skipRangeRects: true });
    expect(skip.querySelectorAll('rect')).toHaveLength(0);
  });

  test.each([
    ['rgb(18, 34, 51)', false, '#abcdef', 0, 'rgb(18, 34, 51)'],
    ['rgba(0, 0, 0, 0)', false, '#abcdef', 0, '#abcdef'],
    ['rgb(10 20 30 / 50%)', false, '#123456', 0, '#123456'],
    ['', true, 'rgb(30, 30, 30)', 1, '#ffffff'],
    ['', true, 'rgb(30, 30, 30)', 2, '#000000'],
    ['', true, 'rgb(30, 30, 30)', 3, '#3c3c3c'],
  ])('resolvePageMaskColor %s pdf=%s mode=%i', (bg, pdf, fb, mode, exp) => {
    if (pdf) document.body.innerHTML = '<div class="textLayer" data-main-rotation="0"></div>';
    if (bg) document.body.style.backgroundColor = bg;
    expect(resolvePageMaskColor(document, fb, mode === 1, mode === 2, mode === 3)).toBe(exp);
  });

  test('buildAheadRange handles mid-text, visibleRange capping, media tail, and end', () => {
    document.body.innerHTML = '<p>Alpha Beta Gamma</p>';
    const t = document.querySelector('p')!.firstChild!;
    expect(buildAheadRange(document, mk(t, 0, t, 5), mk(t, 0, t, 10))?.toString()).toBe(' Beta');
    expect(buildAheadRange(document, mk(t, 0, t, 5))?.toString()).toBe(' Beta Gamma');
    expect(buildAheadRange(document, mk(t, 0, t, 16))).toBeNull();
    document.body.innerHTML = '<p>Done</p><img src="x.png" />';
    const d = document.querySelector('p')!.firstChild!;
    expect(buildAheadRange(document, mk(d, 0, d, 4))).not.toBeNull();
  });

  test('collectRubyAnnotationRects handles active/nested ruby, inert, media, and RTL page', () => {
    vi.spyOn(document.documentElement, 'getBoundingClientRect').mockReturnValue(r(0, 0, 400, 600));
    document.body.innerHTML =
      '<p><ruby>漢<rt id="r1">かん</rt>字<rt id="r2">じ</rt></ruby>' +
      '<ruby><ruby id="ni">漢<rt id="nr1">かん</rt></ruby><rt id="no1">Kan</rt></ruby>' +
      '<ruby><ruby id="ni2">漢<rt id="nr2">かん</rt></ruby>字<rt id="no2">Kanji</rt></ruby>' +
      '<span cfi-inert id="in1">skip</span><canvas id="cv"></canvas></p>';
    const ids = ['r1', 'r2', 'nr1', 'no1', 'nr2', 'no2', 'in1'].map(
      (id) => document.getElementById(id)!,
    );
    document.getElementById('cv')!.getClientRects = () => [r(-280, 10, 40, 20)] as never;
    Range.prototype.getClientRects = function (this: Range) {
      const i = ids.findIndex((el) => el.contains(this.startContainer));
      return (i >= 0 ? [r(10 + i * 20, 0, 20, 10)] : []) as never;
    };
    const run = (n: Node) => {
      const a = mk(n, 0, n, 1);
      return collectRubyAnnotationRects(document, buildAheadRange(document, a)!, a);
    };
    const xOf = (n: Node) => run(n).map((x) => x.left);
    expect(xOf(document.querySelector('ruby')!.firstChild!)).toEqual([
      30, 50, 70, 90, 110, 130, -280,
    ]);
    expect(xOf(document.getElementById('ni')!.firstChild!)).toEqual([90, 110, 130, -280]);
    const res = run(document.getElementById('ni2')!.firstChild!);
    expect(res.map((x) => x.left)).toEqual([110, 130, -280]);
    expect(res.at(-1)?.page?.left).toBe(-400);
  });

  test('applyAheadMask masks active/ahead sections with caching and clearAheadMask clears all', () => {
    document.body.innerHTML = '<p>Active tail</p>';
    const nextDoc = document.implementation.createHTMLDocument('');
    nextDoc.body.innerHTML = '<p>Next</p>';
    nextDoc.createRange = () => document.createRange();
    const ol0 = { add: vi.fn(), remove: vi.fn() };
    const ol1 = { add: vi.fn(), remove: vi.fn() };
    const view: AheadMaskView = {
      renderer: {
        getContents: () => [
          { doc: document, index: 0, overlayer: ol0 as unknown as AheadMaskOverlayer },
          { doc: nextDoc, index: 1, overlayer: ol1 as unknown as AheadMaskOverlayer },
        ],
      },
    };
    const t = document.querySelector('p')!.firstChild!;
    applyAheadMask(view, mk(t, 0, t, 6), 0, '#fafafa');
    applyAheadMask(view, mk(t, 0, t, 6), 0, '#fafafa');
    expect(ol0.add).toHaveBeenCalledTimes(2);
    expect(ol1.add).toHaveBeenCalledTimes(1);
    applyAheadMask(view, mk(t, 0, t, 6), 0, '#101010');
    expect(ol1.add).toHaveBeenCalledTimes(2);
    clearAheadMask(view);
    expect(ol0.remove).toHaveBeenCalledWith(AHEAD_MASK_KEY);
    expect(ol1.remove).toHaveBeenCalledWith(AHEAD_MASK_KEY);
  });
});
