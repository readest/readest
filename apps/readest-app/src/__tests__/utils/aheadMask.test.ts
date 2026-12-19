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
  keepPageBg,
  readBoxColors,
  readDocBg,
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
    expect(dims).toEqual(['9,91,21', '4,12,22']);
    const skip = drawAheadMask([r(0, 0, 50, 20)], { skipRangeRects: true });
    expect(skip.querySelectorAll('rect')).toHaveLength(0);
  });

  test.each([
    ['rgb(18, 34, 51)', '#abcdef', 'rgb(18, 34, 51)'],
    ['rgba(0, 0, 0, 0)', '#abcdef', '#abcdef'],
    ['rgb(10 20 30 / 50%)', '#123456', '#123456'],
  ])('readDocBg %s', (bg, fallback, expected) => {
    document.body.style.backgroundColor = bg;
    expect(readDocBg(document, fallback)).toBe(expected);
  });

  test.each([
    ['the book page color in a light theme', 'color-scheme: light', 'rgb(26, 28, 36)'],
    ['the theme in a dark theme', 'color-scheme: dark', '#222222'],
    ['the theme with Override Book Color', '--override-color: true', '#222222'],
    [
      'the book page color over a texture',
      'color-scheme: dark; --bg-texture-id: paper',
      'rgb(26, 28, 36)',
    ],
  ])('readDocBg gives %s once the paginator clears the body', (_, css, expected) => {
    document.documentElement.style.cssText = `--theme-bg-color: #222222; ${css}`;
    document.body.style.background = 'rgb(26, 28, 36)';
    keepPageBg(document);
    document.body.style.background = 'none';
    expect(readDocBg(document)).toBe(expected);
  });

  test('readDocBg gives white for a fixed-layout page without a background', () => {
    document.documentElement.style.cssText = '--theme-bg-color: #222222; color-scheme: light';
    document.body.innerHTML = '<style id="fixed-layout-styles"></style>';
    expect(readDocBg(document, '#222222')).toBe('#ffffff');
  });

  test('readBoxColors skips elements that only repeat the color behind them', () => {
    document.body.innerHTML =
      '<p style="background: rgb(34, 34, 34)">Plain</p><pre style="background: rgb(9, 9, 9)"><span style="background: rgb(9, 9, 9)">Code</span></pre>';
    const measured: string[] = [];
    vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
      measured.push(this.localName);
      return [r(0, 0, 100, 20)] as never;
    });
    const patchesOf = readBoxColors(document, '#222222').getPatches();
    expect(measured).toEqual(['pre']);
    // Only the part of the box under the cover.
    expect(patchesOf(r(60, 10, 80, 20))).toEqual([
      { left: 60, top: 10, right: 100, bottom: 20, color: 'rgb(9, 9, 9)' },
    ]);
    expect(patchesOf(r(0, 30, 80, 20))).toEqual([]);
    // A box taller than the page's bands is found far down it.
    vi.mocked(Element.prototype.getClientRects).mockReturnValue([r(0, 0, 100, 1000)] as never);
    const tallPatchesOf = readBoxColors(document, '#222222').getPatches();
    expect(tallPatchesOf(r(0, 900, 50, 20))).toEqual([
      { left: 0, top: 900, right: 50, bottom: 920, color: 'rgb(9, 9, 9)' },
    ]);
  });

  test('readBoxColors finds a box restyled after it was read', () => {
    document.body.innerHTML = '<pre style="background: rgb(9, 9, 9)">Code</pre>';
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([r(0, 0, 100, 20)] as never);
    const colors = () =>
      readBoxColors(document, '#222222')
        .getPatches()(r(0, 0, 100, 20))
        .map((patch) => patch.color);
    expect(colors()).toEqual(['rgb(9, 9, 9)']);
    // As syntax highlighting does when it is turned off or on.
    document.querySelector('pre')!.style.background = 'rgb(40, 50, 60)';
    expect(colors()).toEqual(['rgb(40, 50, 60)']);
    document.querySelector('pre')!.removeAttribute('style');
    expect(colors()).toEqual([]);
    // A cover the overlayer redraws by itself, with the colors read before.
    const redraw = readBoxColors(document, '#222222').getPatches;
    document.querySelector('pre')!.style.background = 'rgb(70, 80, 90)';
    expect(redraw()(r(0, 0, 100, 20)).map((patch) => patch.color)).toEqual(['rgb(70, 80, 90)']);
  });

  test('readBoxColors gives a new key when a section is restyled', () => {
    document.body.innerHTML = '<pre>Code</pre>';
    const key = readBoxColors(document, '#222222').key;
    expect(readBoxColors(document, '#222222').key).toBe(key);
    document.querySelector('pre')!.className = 'hljs';
    expect(readBoxColors(document, '#222222').key).not.toBe(key);
  });

  test('buildAheadRange handles mid-text, an end range, media tail, and end', () => {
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
    expect(ol0.add).toHaveBeenCalledTimes(1);
    expect(ol1.add).toHaveBeenCalledTimes(1);
    applyAheadMask(view, mk(t, 0, t, 6), 0, '#101010');
    expect(ol1.add).toHaveBeenCalledTimes(2);
    clearAheadMask(view);
    expect(ol0.remove).toHaveBeenCalledWith(AHEAD_MASK_KEY);
    expect(ol1.remove).toHaveBeenCalledWith(AHEAD_MASK_KEY);
  });

  test('grows each rect toward the unread text after it, so descenders and hyphens stay hidden', () => {
    const dims = (g: SVGElement) =>
      Array.from(g.querySelectorAll('rect')).map((e) =>
        ['x', 'y', 'width', 'height'].map((a) => e.getAttribute(a)).join(','),
      );
    // Horizontal lines continue to the right and below.
    const across = drawAheadMask([r(10.4, 20.6, 100, 20)], {
      grow: { block: 'bottom', inline: 'right' },
    });
    expect(dims(across)).toEqual(['9,19,112,28']);
    // Vertical-rl lines continue downward and to the left.
    const down = drawAheadMask([r(100, 10, 20, 100)], {
      grow: { block: 'left', inline: 'bottom' },
    });
    expect(dims(down)).toEqual(['94,9,27,111']);
  });

  test('masks the rest of the section once per sentence and only the sentence per word', () => {
    document.body.innerHTML = '<p>One two three. Four five.</p><p>Six seven.</p>';
    const t = document.querySelector('p')!.firstChild!;
    const sentence = mk(t, 0, t, 14);
    const ol = { add: vi.fn(), remove: vi.fn() };
    const view: AheadMaskView = {
      renderer: {
        getContents: () => [
          { doc: document, index: 0, overlayer: ol as unknown as AheadMaskOverlayer },
        ],
      },
    };
    applyAheadMask(view, mk(t, 0, t, 3), 0, '#fff', { sentenceRange: sentence });
    applyAheadMask(view, mk(t, 4, t, 7), 0, '#fff', { sentenceRange: sentence });
    expect(ol.add.mock.calls.map((c) => [c[0], String(c[1])])).toEqual([
      ['ahead-mask', ' Four five.Six seven.'],
      ['ahead-mask-head', ' two three.'],
      ['ahead-mask-head', ' three.'],
    ]);
    expect(ol.add.mock.calls[0]![3].grow).toEqual({ block: 'bottom', inline: 'right' });
    // The sentence's last word leaves nothing of it to hide.
    ol.add.mockClear();
    applyAheadMask(view, mk(t, 8, t, 14), 0, '#fff', { sentenceRange: sentence });
    expect(ol.add).not.toHaveBeenCalled();
    expect(ol.remove).toHaveBeenLastCalledWith('ahead-mask-head');
    clearAheadMask(view);
    expect(ol.remove).toHaveBeenCalledWith('ahead-mask');
  });

  test('masks an unread iframe, which the overlayer does not split out', () => {
    document.body.innerHTML = '<p>Spoken.</p>\n<iframe></iframe>';
    document.querySelector('iframe')!.getClientRects = () => [r(0, 50, 300, 150)] as never;
    const t = document.querySelector('p')!.firstChild!;
    const ol = { add: vi.fn(), remove: vi.fn() };
    const view: AheadMaskView = {
      renderer: {
        getContents: () => [
          { doc: document, index: 0, overlayer: ol as unknown as AheadMaskOverlayer },
        ],
      },
    };
    applyAheadMask(view, mk(t, 0, t, 7), 0, '#fff');
    const opts = ol.add.mock.calls[0]![3] as { getExtraRects: () => AheadMaskRect[] };
    expect(opts.getExtraRects().map((x) => x.top)).toEqual([50]);
  });
});
