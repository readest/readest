// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  AHEAD_MASK_KEY,
  type AheadMaskContent,
  type AheadMaskDrawOptions,
  type AheadMaskPageBounds,
  type AheadMaskRect,
  applyAheadMask,
  buildAheadRange,
  clearAheadMask,
  collectRubyAnnotationRects,
  drawAheadMask,
  resolvePageMaskColor,
} from '@/utils/aheadMask';

afterEach(() => {
  document.body.innerHTML = '';
  document.body.removeAttribute('style');
  document.documentElement.removeAttribute('style');
  vi.restoreAllMocks();
});

type B = AheadMaskPageBounds;
const p = (left: number, top: number, right: number, bottom: number): B => ({
  left,
  top,
  right,
  bottom,
});
const r = (l: number, t: number, w: number, h: number, page?: B | null): AheadMaskRect => ({
  left: l,
  top: t,
  right: l + w,
  bottom: t + h,
  width: w,
  height: h,
  ...(page !== undefined ? { page } : {}),
});
const setRoot = (w = 1000, h = 200) =>
  vi
    .spyOn(document.documentElement, 'getBoundingClientRect')
    .mockReturnValue(r(0, 0, w, h) as unknown as DOMRect);
const mkRange = (s: Node, so: number, e: Node = s, eo: number = so) => {
  const rng = document.createRange();
  rng.setStart(s, so);
  rng.setEnd(e, eo);
  return rng;
};
const mockRects = (
  els: [Element, AheadMaskRect[]][] = [],
  rngs: [Node, AheadMaskRect[]][] = [],
) => {
  for (const [el, list] of els)
    vi.spyOn(el, 'getClientRects').mockReturnValue(list as unknown as DOMRectList);
  if (rngs.length > 0) {
    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
      const hit = rngs.find(
        ([n]) =>
          n.contains(this.commonAncestorContainer) ||
          (this.intersectsNode(n) && this.comparePoint(n, 0) === 0),
      );
      return (hit ? hit[1] : []) as unknown as DOMRectList;
    });
  }
};
const mkDoc = (html: string, frame?: Element) => {
  const d = document.implementation.createHTMLDocument('');
  d.body.innerHTML = html;
  d.createRange = () => document.createRange();
  if (frame)
    Object.defineProperty(d, 'defaultView', { value: { frameElement: frame }, configurable: true });
  return d;
};
const mkOl = () => ({ add: vi.fn(), remove: vi.fn() });
const mkView = (contents: AheadMaskContent[]) => ({ renderer: { getContents: () => contents } });
const lefts = (ahead: Range, active?: Range) =>
  collectRubyAnnotationRects(document, ahead, active).map((x) => x.left);

describe('drawAheadMask', () => {
  test.each([
    ['LTR paginated', r(10, 20, 100, 20, p(15, 0, 90, 35)), [['15', '20', '75', '15']]],
    ['RTL negative-X', r(-420, 20, 100, 20, p(-400, 0, 0, 600)), [['-400', '20', '80', '20']]],
    ['vertical-rl', r(-120, -10, 12, 80, p(-400, 0, 0, 600)), [['-120', '0', '12', '70']]],
    ['scrolled unclipped', r(12, 34, 80, 18, null), [['12', '34', '80', '18']]],
    ['outside page', r(500, 20, 40, 20, p(0, 0, 400, 600)), []],
    ['zero-dimension', r(10, 20, 0, 20), []],
  ])('%s', (_, rect, expected) => {
    const g = drawAheadMask([rect], { color: '#112233' });
    const out = Array.from(g.querySelectorAll('rect')).map((el) =>
      ['x', 'y', 'width', 'height'].map((a) => el.getAttribute(a)),
    );
    expect(out).toEqual(expected);
  });

  test('defaults, hit-test bypass, extraRects, and skipRangeRects', () => {
    const input = [r(0, 0, 50, 20)];
    const g = drawAheadMask(input, { getExtraRects: () => [r(60, 0, 30, 10)] });
    expect([g.getAttribute('fill'), g.style.opacity, g.style.pointerEvents]).toEqual([
      '#ffffff',
      '1',
      'none',
    ]);
    expect(input).toHaveLength(0);
    expect(g.querySelectorAll('rect')).toHaveLength(2);
    expect(g.querySelector('rect')?.getAttribute('rx')).toBeNull();
    const sk = drawAheadMask([r(0, 0, 50, 20)], {
      skipRangeRects: true,
      extraRects: [r(10, 5, 20, 10)],
    });
    expect([
      sk.querySelectorAll('rect').length,
      sk.querySelector('rect')?.getAttribute('x'),
    ]).toEqual([1, '10']);
  });
});

describe('resolvePageMaskColor', () => {
  test('precedence cascade, opaque filtering, and error resilience', () => {
    document.body.style.backgroundColor = 'rgb(245, 240, 230)';
    expect(resolvePageMaskColor(document, '#111111')).toBe('rgb(245, 240, 230)');
    document.body.style.backgroundColor = 'transparent';
    document.documentElement.style.backgroundColor = 'rgb(10, 20, 30)';
    expect(resolvePageMaskColor(document, '#111111')).toBe('rgb(10, 20, 30)');
    document.documentElement.style.backgroundColor = 'rgba(0, 0, 0, 0)';
    document.documentElement.style.setProperty('--theme-bg-color', '#222222');
    expect(resolvePageMaskColor(document, '#111111')).toBe('#222222');
    document.documentElement.style.removeProperty('--theme-bg-color');
    expect(resolvePageMaskColor(document, '#111111')).toBe('#111111');
    for (const c of ['#112233ff', 'rgb(10 20 30 / 100%)', 'rgb(20, 30, 40)']) {
      expect(resolvePageMaskColor(null, c)).toBe(c);
    }
    const rejected =
      'transparent|rgba(0, 0, 0, 0)|rgba(255, 255, 255, 0.5)|#0000|#00000080|rgb(0 0 0 / 0)|' +
      'hsl(0 0% 100% / 50%)|rgb(0, 0, 0, 0.5)|currentcolor|var(--bg)|rgb(calc(1 + 2), 0, 0)|' +
      'color-mix(in srgb, red 50%, blue)|light-dark(#fff, #000)|rgb(from red r g b / 0.5)|rgba(0, 0, 0, 1px)';
    for (const c of rejected.split('|')) expect(resolvePageMaskColor(null, c)).toBe('#ffffff');
    vi.spyOn(window, 'getComputedStyle').mockImplementation(() => {
      throw new Error('x-origin');
    });
    expect(resolvePageMaskColor(document, '#abcdef')).toBe('#abcdef');
  });

  test.each([
    [false, true, false, false, 'rgb(30, 30, 30)', 'rgb(30, 30, 30)'],
    [true, true, false, false, 'rgb(30, 30, 30)', '#ffffff'],
    [true, false, true, false, 'rgb(30, 30, 30)', '#000000'],
    [true, false, false, true, 'rgb(30, 30, 30)', '#3c3c3c'],
    [true, false, false, true, '#123f', '#224466'],
    [true, false, false, true, '#102030ff', '#204060'],
    [true, false, false, true, 'rgb(10% 20% 30%)', '#34669a'],
    [true, false, false, true, 'rgb(-10, +20, .5)', '#002802'],
    [true, false, false, true, 'rgb(200, 100, 50)', '#ffc864'],
  ])('PDF layer=%s u=%s inv=%s ov=%s bg=%s', (pdf, u, inv, ov, bg, expected) => {
    if (pdf) document.body.innerHTML = '<div class="textLayer" data-main-rotation="0"></div>';
    expect(resolvePageMaskColor(document, bg, u, inv, ov)).toBe(expected);
  });
});

describe('buildAheadRange', () => {
  test('mid-text, visibleRange capping, cross-element, media tail, and invalid/end cases', () => {
    document.body.innerHTML = '<p>Alpha Beta Gamma</p>';
    const text = document.querySelector('p')!.firstChild!;
    const active = mkRange(text, 0, text, 5);
    expect(buildAheadRange(document, active, mkRange(text, 0, text, 10))?.toString()).toBe(' Beta');
    expect(buildAheadRange(document, active, mkRange(text, 0, text, 5))).toBeNull();
    expect(buildAheadRange(document, active)?.toString()).toBe(' Beta Gamma');
    expect(buildAheadRange(document, mkRange(text, 0, text, 16))).toBeNull();
    document.body.innerHTML = '<p>First</p><p>Second</p>';
    const p1 = document.querySelector('p')!.firstChild!;
    expect(buildAheadRange(document, mkRange(p1, 0, p1, 5))?.toString()).toBe('Second');
    document.body.innerHTML = '<p>Done</p><img src="x.png" />';
    const done = document.querySelector('p')!.firstChild!;
    expect(buildAheadRange(document, mkRange(done, 0, done, 4))).not.toBeNull();
    const orphan = document.createTextNode('orphan');
    expect(buildAheadRange(document, mkRange(orphan, 0, orphan, 3))).toBeNull();
  });
});

describe('collectRubyAnnotationRects', () => {
  test('Japanese ruby/rt/rtc: active annotations visible, ahead annotations and inert masked', () => {
    setRoot(1000, 200);
    document.body.innerHTML =
      '<p><ruby>漢<rt id="r1">かん</rt>字<rt id="r2">じ</rt></ruby>' +
      '<ruby><rb>東</rb><rb>京</rb><rt id="g1">とう</rt><rt id="g2">きょう</rt>' +
      '<rtc><rt id="c1">T</rt><rt id="c2">K</rt></rtc></ruby>' +
      '<span cfi-inert id="in1"><span cfi-inert id="in2">skip</span></span></p>';
    const ids = ['r1', 'r2', 'g1', 'g2', 'c1', 'c2', 'in1'].map(
      (id) => document.getElementById(id)!,
    );
    mockRects(
      [],
      ids.map((el, i) => [
        el,
        i === 6 ? [r(130, 0, 20, 10), r(150, 0, 0, 10)] : [r(10 + i * 20, 0, 20, 10)],
      ]),
    );
    const b1 = document.querySelector('ruby')!.firstChild!;
    const a1 = mkRange(b1, 0, b1, 1);
    expect(lefts(buildAheadRange(document, a1)!, a1)).toEqual([30, 50, 70, 90, 110, 130]);
    const rb1 = document.querySelector('rb')!.firstChild!;
    const a2 = mkRange(rb1, 0, rb1, 1);
    expect(lefts(buildAheadRange(document, a2)!, a2)).toEqual([70, 110, 130]);
  });

  test('nested ruby: read outer annotation stays visible while unread outer base stays masked', () => {
    setRoot(1000, 200);
    document.body.innerHTML =
      '<p><ruby><ruby id="i1">漢<rt id="r1">かん</rt></ruby><rt id="o1">Kan</rt></ruby></p>' +
      '<p><ruby><ruby id="i2">漢<rt id="r2">かん</rt></ruby>字<rt id="o2">Kanji</rt></ruby></p>';
    mockRects(
      [],
      ['r1', 'o1', 'r2', 'o2'].map((id, i) => [
        document.getElementById(id)!,
        [r(10 + i * 20, 0, 20, 10)],
      ]),
    );
    const b1 = document.getElementById('i1')!.firstChild!;
    const a1 = mkRange(b1, 0, b1, 1);
    expect(lefts(buildAheadRange(document, a1)!, a1)).toEqual([50, 70]);
    const b2 = document.getElementById('i2')!.firstChild!;
    const a2 = mkRange(b2, 0, b2, 1);
    expect(lefts(buildAheadRange(document, a2)!, a2)).toEqual([70]);
  });

  test('media elements: ahead canvas/video/math masked, partial svg masks only unread leaves', () => {
    setRoot(1000, 200);
    document.body.innerHTML =
      '<p>Lead</p><canvas id="cv"></canvas><video id="vd"><source src="a.mp4"/></video>' +
      '<math id="mt"><!-- c --></math><svg id="sv"><text id="st">Read</text><rect id="sr"/></svg>';
    const byId = (id: string) => document.getElementById(id)!;
    const [cv, st] = [byId('cv'), byId('st')];
    mockRects([
      [cv, [r(10, 10, 40, 20)]],
      [byId('vd'), [r(60, 10, 40, 20)]],
      [byId('mt'), [r(110, 10, 40, 20)]],
      [byId('sr'), [r(200, 10, 30, 20)]],
    ]);
    const lead = document.querySelector('p')!.firstChild!;
    expect(lefts(buildAheadRange(document, mkRange(lead, 0, lead, 4))!)).toEqual([10, 60, 110]);
    const activeSvg = mkRange(st!.firstChild!, 0, st!.firstChild!, 4);
    expect(lefts(buildAheadRange(document, activeSvg)!, activeSvg)).toEqual([200]);
    expect(collectRubyAnnotationRects(document, mkRange(lead, 4, cv!, 0))).toEqual([]);
  });

  test.each([
    ['LTR positive-X', 400, 600, 420, 400],
    ['RTL/vertical-rl negative-X', 400, 600, -280, -400],
    ['zero-sized root', 0, 0, 50, null],
  ])('pageOfRect: %s', (_, rw, rh, x, expectedPageLeft) => {
    setRoot(rw, rh);
    document.body.innerHTML = '<canvas id="c"></canvas>';
    mockRects([[document.getElementById('c')!, [r(x, 10, 40, 20)]]]);
    const ahead = mkRange(document.body, 0, document.body, 1);
    expect(collectRubyAnnotationRects(document, ahead)[0]?.page?.left ?? null).toBe(
      expectedPageLeft,
    );
  });

  test('WebKit zoom scales rects on Safari UA and leaves non-WebKit UA unscaled', () => {
    setRoot(1000, 600);
    document.body.style.zoom = '2';
    document.body.innerHTML = '<canvas id="c"></canvas>';
    mockRects([[document.getElementById('c')!, [r(10, 20, 30, 40)]]]);
    const ahead = mkRange(document.body, 0, document.body, 1);
    const orig = navigator.userAgent;
    const setUA = (value: string) =>
      Object.defineProperty(navigator, 'userAgent', { value, configurable: true });
    try {
      setUA('Mozilla/5.0 AppleWebKit/605.1.15 Safari/605.1.15');
      const [s] = collectRubyAnnotationRects(document, ahead);
      expect([s?.left, s?.top, s?.width, s?.height]).toEqual([20, 40, 60, 80]);
      setUA('Mozilla/5.0 Gecko/20100101 Firefox/126.0');
      const [f] = collectRubyAnnotationRects(document, ahead);
      expect([f?.left, f?.top, f?.width, f?.height]).toEqual([10, 20, 30, 40]);
    } finally {
      setUA(orig);
    }
  });
});

describe('applyAheadMask & clearAheadMask', () => {
  test('multi-section spine, full-doc cache idempotency, custom key, and clearAheadMask', () => {
    document.body.innerHTML = '<p>Active Ahead</p>';
    const [d0, d2, d3] = ['<p>Prev</p>', '<p>Next</p>', ''].map((h) => mkDoc(h));
    const [o0, o1, o2, o3] = [0, 1, 2, 3].map(() => mkOl());
    const view = mkView([
      { doc: d0, index: 0, overlayer: o0 },
      { doc: document, index: 1, overlayer: o1 },
      { doc: d2, index: 2, overlayer: o2 },
      { doc: d3, index: 3, overlayer: o3 },
    ]);
    const t = document.querySelector('p')!.firstChild!;
    const active = mkRange(t, 0, t, 6);

    applyAheadMask(view, active, 1, '#fefefe');
    expect(o0!.remove).toHaveBeenCalledWith(AHEAD_MASK_KEY);
    expect((o1!.add.mock.calls[0]![1] as Range).toString()).toBe(' Ahead');
    expect(o2!.add).toHaveBeenCalledTimes(1);
    expect(o3!.remove).toHaveBeenCalledWith(AHEAD_MASK_KEY);

    applyAheadMask(view, active, 1, '#fefefe');
    expect(o2!.add).toHaveBeenCalledTimes(1);
    applyAheadMask(view, active, 1, '#eeeeee');
    expect(o2!.add).toHaveBeenCalledTimes(2);
    applyAheadMask(view, active, 1, '#eeeeee', { key: 'rsvp-ahead-mask' });
    expect(o2!.add.mock.calls[2]![0]).toBe('rsvp-ahead-mask');
    clearAheadMask(view, 'rsvp-ahead-mask');
    expect(o2!.remove).toHaveBeenCalledWith('rsvp-ahead-mask');

    clearAheadMask(view);
    expect(o1!.remove).toHaveBeenCalledWith(AHEAD_MASK_KEY);
    applyAheadMask(view, active, 1, '#eeeeee');
    expect(o2!.add).toHaveBeenCalledTimes(4);
  });

  test('chunked same-spine DOM frame order & one-shot getExtraRects recomputation', () => {
    const [f0, f1, f2] = [0, 1, 2].map(() => document.createElement('div'));
    document.body.innerHTML = '<p><ruby>漢<rt>かん</rt></ruby><span cfi-inert>x</span></p>';
    document.body.append(f0!, f1!, f2!);
    Object.defineProperty(window, 'frameElement', { value: f1, configurable: true });
    try {
      const [o0, o1, o2] = [0, 1, 2].map(() => mkOl());
      const view = mkView([
        { doc: document, index: 0, overlayer: o1 },
        { doc: mkDoc('<p>Earlier</p>', f0), index: 0, overlayer: o0 },
        { doc: mkDoc('<p>Later</p>', f2), index: 0, overlayer: o2 },
      ]);
      setRoot(1000, 200);
      let shift = 0;
      vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(
        () => [r(50 + shift, 10, 20, 10)] as unknown as DOMRectList,
      );
      const base = document.querySelector('ruby')!.firstChild!;
      applyAheadMask(view, mkRange(base, 0, base, 1), 0, '#ffffff');
      expect(o0!.remove).toHaveBeenCalledWith(AHEAD_MASK_KEY);
      expect(o2!.add).toHaveBeenCalledTimes(1);
      const opts = o1!.add.mock.calls[0]![3] as AheadMaskDrawOptions;
      expect([opts.skipRangeRects, opts.getExtraRects?.()[0]?.left]).toEqual([true, 50]);
      shift = 40;
      expect(opts.getExtraRects?.()[0]?.left).toBe(90);
    } finally {
      Object.defineProperty(window, 'frameElement', { value: null, configurable: true });
    }
  });
});
