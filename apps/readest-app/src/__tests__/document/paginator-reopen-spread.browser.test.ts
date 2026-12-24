import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';

// In a two-page spread a section starts beside the end of the one before, so
// which pages pair up depends on the sections laid out before it. A section
// after one with an odd number of pages starts on a second page when the book
// is read into it, and on a first page when it is opened there alone. A place
// saved on one spread then reopened one page over, with another page number
// (readest#9160).

const LAYOUTS = {
  ltr: { dir: 'ltr', writingMode: 'horizontal-tb', size: 'height' },
  rtl: { dir: 'rtl', writingMode: 'horizontal-tb', size: 'height' },
  // in a landscape spread, pages run right to left as in a right-to-left book
  'vertical-rl': { dir: 'rtl', writingMode: 'vertical-rl', size: 'width' },
} as const;
type Layout = (typeof LAYOUTS)[keyof typeof LAYOUTS];

const makeSection = (body: string, layout: Layout, pageSpread = '') => {
  const html = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" dir="${layout.dir}">
  <head><style>html { writing-mode: ${layout.writingMode}; } body { font: 16px/1.5 serif; }</style></head>
  <body>${body}</body>
</html>`;
  const src = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
  return { load: () => src, unload: () => {}, size: html.length, pageSpread };
};

// `n` pages without breaks: each block fills a page.
const fill = (name: string, n: number, layout: Layout) =>
  Array.from(
    { length: n },
    (_, i) =>
      `<div id="${name}-${i}" style="${layout.size}: calc(var(--available-${layout.size}) * 1px)">${name} page ${i}</div>`,
  ).join('');

type Section = ReturnType<typeof makeSection>;
type Relocate = { index: number; fraction: number };

const waitForStabilized = (el: HTMLElement) =>
  new Promise<void>((resolve) =>
    el.addEventListener('stabilized', () => resolve(), { once: true }),
  );

const frames = (n = 2) =>
  new Promise<void>((resolve) => {
    const step = (left: number) => (left ? requestAnimationFrame(() => step(left - 1)) : resolve());
    step(n);
  });

describe('paginator reopens a place on the spread it was saved from (browser)', () => {
  let paginator: Renderer | null = null;

  beforeAll(async () => {
    await import('foliate-js/paginator.js');
  }, 30000);

  afterEach(async () => {
    await frames();
    paginator?.destroy();
    paginator?.remove();
    paginator = null;
  });

  const open = (sections: Section[], layout: Layout = LAYOUTS.ltr) => {
    const el = document.createElement('foliate-paginator') as Renderer;
    Object.assign(el.style, {
      width: '1000px',
      height: '600px',
      position: 'absolute',
      left: '0',
      top: '0',
    });
    document.body.appendChild(el);
    paginator = el;
    el.setAttribute('max-inline-size', '720px');
    el.setAttribute('max-column-count', '2');
    const relocates: Relocate[] = [];
    el.addEventListener('relocate', (e) => relocates.push((e as CustomEvent).detail));
    el.open({ dir: layout.dir, sections } as unknown as BookDoc);
    return { el, relocates };
  };

  const close = () => {
    paginator?.destroy();
    paginator?.remove();
    paginator = null;
  };

  // Go to a section and wait for the jump to settle
  const goTo = async (el: Renderer, target: Parameters<Renderer['goTo']>[0]) => {
    const stabilized = waitForStabilized(el as unknown as HTMLElement);
    await el.goTo(target);
    await stabilized;
    await frames(4);
  };

  const container = (el: Renderer) =>
    (el as unknown as HTMLElement).shadowRoot!.querySelector('#container') as HTMLElement;

  // Where an element starts, in pages in reading order from the start of the
  // strip, or from the spread on screen (0 its first page, 1 its second)
  const pageOf = (el: Renderer, id: string, onScreen = false) => {
    const box = container(el);
    const c = box.getBoundingClientRect();
    const rtl = getComputedStyle(box).direction === 'rtl';
    for (const { doc } of el.getContents()) {
      const node = doc.getElementById(id);
      if (!node) continue;
      const frame = (doc.defaultView!.frameElement as HTMLElement).getBoundingClientRect();
      const r = node.getBoundingClientRect();
      const offset = rtl ? c.right - (frame.left + r.right) : frame.left + r.left - c.left;
      const scrolled = onScreen ? 0 : rtl ? -box.scrollLeft : box.scrollLeft;
      return Math.floor((offset + scrolled) / (c.width / 2) + 0.01);
    }
    return NaN;
  };
  const sideOf = (el: Renderer, id: string) => pageOf(el, id, true);

  // a has one page, so b starts on the second page of the first spread
  const book = (layout: Layout) => [
    makeSection(fill('a', 1, layout), layout),
    makeSection(fill('b', 6, layout), layout),
  ];
  // A saved place: a range from the start of the page, as a CFI resolves to
  const rangeOf = (id: string) => (doc: Document) => {
    const range = doc.createRange();
    range.selectNodeContents(doc.getElementById(id)!);
    return range;
  };
  const toB1 = { index: 1, anchor: rangeOf('b-1') };

  describe.each(Object.entries(LAYOUTS))('%s', (_, layout) => {
    it('reopens a page on the same spread with the same fraction', async () => {
      const reading = open(book(layout), layout);
      await goTo(reading.el, { index: 0 });
      expect(reading.el.columnCount).toBe(2);
      await vi.waitFor(() => expect(pageOf(reading.el, 'b-0')).toBe(1), { timeout: 5000 });
      // On to b's second page, in the strip as laid out from the start
      await goTo(reading.el, toB1);
      // b-1 is on the first page of the second spread
      expect(sideOf(reading.el, 'b-1')).toBe(0);
      const saved = reading.relocates.at(-1)!;
      expect(saved.index).toBe(1);
      expect(saved.fraction).toBeCloseTo(1 / 6, 5);
      close();

      const reopened = open(book(layout), layout);
      await goTo(reopened.el, toB1);
      expect(sideOf(reopened.el, 'b-1')).toBe(0);
      expect(sideOf(reopened.el, 'b-2')).toBe(1);
      const restored = reopened.relocates.at(-1)!;
      expect(restored.index).toBe(1);
      expect(restored.fraction).toBeCloseTo(1 / 6, 5);
    });

    it('pairs the pages again as read from the start when the section before loads', async () => {
      const { el } = open(book(layout), layout);
      await goTo(el, toB1);
      await vi.waitFor(() => expect(pageOf(el, 'a-0')).not.toBeNaN(), { timeout: 5000 });
      await frames(4);
      expect(sideOf(el, 'b-1')).toBe(0);
      expect(pageOf(el, 'a-0')).toBe(0);
      expect(pageOf(el, 'b-0')).toBe(1);
      expect(pageOf(el, 'b-1')).toBe(2);
    });

    it('goes to a fraction of a section that starts on the second page of a spread', async () => {
      const { el } = open(book(layout), layout);
      await goTo(el, { index: 0 });
      await vi.waitFor(() => expect(pageOf(el, 'b-0')).toBe(1), { timeout: 5000 });
      // b's second page of six
      await goTo(el, { index: 1, anchor: 1 / 5 });
      expect(sideOf(el, 'b-1')).toBe(0);
    });
  });

  it.each(
    Object.entries(LAYOUTS),
  )('reopens a one-page section on the same spread (%s)', async (_, layout) => {
    // Title, copyright and dedication pages: read from the start, c starts
    // the second spread, with d beside it.
    const pages = () => ['a', 'b', 'c', 'd'].map((n) => makeSection(fill(n, 1, layout), layout));
    const pairs = (el: Renderer) => ['a-0', 'b-0', 'c-0', 'd-0'].map((id) => sideOf(el, id));
    const reading = open(pages(), layout);
    await goTo(reading.el, { index: 0 });
    await vi.waitFor(() => expect(pageOf(reading.el, 'd-0')).toBe(3), { timeout: 5000 });
    await reading.el.next();
    await vi.waitFor(() => expect(reading.relocates.at(-1)!.index).toBe(2));
    expect(pairs(reading.el)).toEqual([-2, -1, 0, 1]);
    const saved = reading.relocates.at(-1)!;
    close();

    const { el, relocates } = open(pages(), layout);
    await goTo(el, { index: saved.index, anchor: rangeOf('c-0') });
    // a, two sections back, loads last
    await vi.waitFor(() => expect(pageOf(el, 'a-0')).not.toBeNaN(), { timeout: 5000 });
    await frames(4);
    expect(pairs(el)).toEqual([-2, -1, 0, 1]);
    expect(relocates.at(-1)).toMatchObject({ index: saved.index, fraction: saved.fraction });
  });

  describe.each(
    Object.entries(LAYOUTS),
  )('turning back before the section before loads (%s)', (_, layout) => {
    const sections = (pages: Record<string, number>) =>
      Object.entries(pages).map(([name, n]) => makeSection(fill(name, n, layout), layout));

    it('goes back a whole spread onto one-page sections, and saves where it starts', async () => {
      const { el, relocates } = open(
        sections({ a: 1, b: 1, c: 1, d: 1, e: 1, f: 1, g: 6 }),
        layout,
      );
      await el.goTo({ index: 4, anchor: rangeOf('e-0') });
      expect(['e-0', 'd-0'].map((id) => sideOf(el, id))).toEqual([0, NaN]);
      await el.prev();
      await frames(4);
      expect(['c-0', 'd-0', 'e-0'].map((id) => sideOf(el, id))).toEqual([0, 1, 2]);
      await vi.waitFor(() => expect(pageOf(el, 'a-0')).not.toBeNaN(), { timeout: 5000 });
      await frames(4);
      expect(['b-0', 'c-0', 'd-0', 'e-0'].map((id) => sideOf(el, id))).toEqual([-1, 0, 1, 2]);
      expect(relocates.at(-1)!.index).toBe(2);
    });

    it('goes back a whole spread onto a section with an odd number of pages', async () => {
      const { el } = open(sections({ a: 1, b: 3, c: 4, d: 6 }), layout);
      await el.goTo({ index: 2, anchor: rangeOf('c-0') });
      expect(sideOf(el, 'b-0')).toBeNaN();
      await el.prev();
      await frames(4);
      expect(['b-1', 'b-2', 'c-0'].map((id) => sideOf(el, id))).toEqual([0, 1, 2]);
    });
  });

  // A section whose content comes only once released, or fails to
  const hold = (section: Section) => {
    const src = section.load();
    let settle!: { resolve: (src: string) => void; reject: (error: Error) => void };
    const gate = new Promise<string>((resolve, reject) => (settle = { resolve, reject }));
    const held = {
      asked: 0,
      release: () => settle.resolve(src),
      fail: () => settle.reject(new Error('held')),
    };
    section.load = (() => {
      held.asked++;
      return gate;
    }) as unknown as typeof section.load;
    return held;
  };

  const swipeBack = async (el: Renderer) => {
    const touch = (type: string, screenX: number) => {
      const at = new Touch({ identifier: 1, target: el, screenX, screenY: 300 });
      const touches = type === 'touchend' ? [] : [at];
      el.dispatchEvent(
        new TouchEvent(type, { bubbles: true, cancelable: true, touches, changedTouches: [at] }),
      );
    };
    touch('touchstart', 300);
    for (const x of [340, 420, 540, 700]) {
      await frames(1);
      touch('touchmove', x);
    }
    touch('touchend', 700);
  };

  it('swipes back a whole spread past a slow load of the section after', async () => {
    const ltr = LAYOUTS.ltr;
    const sections = ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => makeSection(fill(n, 1, ltr), ltr));
    // More pages after the target, so that only the section after them is slow
    sections[4] = makeSection(fill('e', 4, ltr), ltr);
    const slow = hold(sections[5]!);
    const { el } = open(sections);
    el.setAttribute('animated', '');
    await el.goTo({ index: 4, anchor: rangeOf('e-0') });
    await vi.waitFor(() => expect(slow.asked).toBe(1));
    await swipeBack(el);
    await vi.waitFor(() => expect(sideOf(el, 'e-0')).toBe(2), { timeout: 3000 });
    expect(['c-0', 'd-0', 'e-0'].map((id) => sideOf(el, id))).toEqual([0, 1, 2]);
    slow.release();
  });

  // Hold a section's iframe load: its view stays blank until released
  const holdRender = (section: Section) => {
    const src = section.load();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const add = HTMLIFrameElement.prototype.addEventListener;
    HTMLIFrameElement.prototype.addEventListener = function (
      this: HTMLIFrameElement,
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions,
    ) {
      if (type === 'load' && typeof listener === 'function') {
        const onLoad = listener;
        listener = (e: Event) => {
          if (this.src === src) void gate.then(() => onLoad.call(this, e));
          else onLoad.call(this, e);
        };
      }
      if (listener) add.call(this, type, listener, options);
    } as typeof add;
    return {
      release,
      restore: () => {
        HTMLIFrameElement.prototype.addEventListener = add;
        release();
      },
    };
  };

  // The section before is in, on the second page of the spread before, and the
  // one that fills its first page still loads
  describe.each([
    ['key', (el: Renderer) => void el.prev()],
    ['swipe', (el: Renderer) => void swipeBack(el)],
  ])('turning back by %s onto a spread whose first page still loads', (_, turn) => {
    const openOnE = async () => {
      const ltr = LAYOUTS.ltr;
      const sections = ['a', 'b', 'c', 'd', 'e'].map((n) => makeSection(fill(n, 1, ltr), ltr));
      sections.push(makeSection(fill('f', 12, ltr), ltr));
      const c = hold(sections[2]!);
      const { el, relocates } = open(sections);
      el.setAttribute('animated', '');
      await el.goTo({ index: 4, anchor: rangeOf('e-0') });
      await vi.waitFor(() => expect(c.asked).toBeGreaterThan(0), { timeout: 3000 });
      expect(['d-0', 'e-0'].map((id) => sideOf(el, id))).toEqual([-1, 0]);
      relocates.length = 0;
      return { el, relocates, c };
    };

    it('saves where the spread starts', async () => {
      const { el, relocates, c } = await openOnE();
      turn(el);
      await frames(30);
      c.release();
      await vi.waitFor(() => expect(sideOf(el, 'c-0')).toBe(0), { timeout: 3000 });
      await frames(30);
      expect(['c-0', 'd-0', 'e-0'].map((id) => sideOf(el, id))).toEqual([0, 1, 2]);
      expect(relocates.at(-1)!.index).toBe(2);
      expect(c.asked, 'loaded again for the turn').toBe(1);
    });

    it('saves where the spread starts once that section is in but not drawn', async () => {
      const ltr = LAYOUTS.ltr;
      const sections = ['a', 'b', 'c', 'd', 'e'].map((n) => makeSection(fill(n, 1, ltr), ltr));
      sections.push(makeSection(fill('f', 12, ltr), ltr));
      const held = holdRender(sections[2]!);
      try {
        const { el, relocates } = open(sections);
        el.setAttribute('animated', '');
        await el.goTo({ index: 4, anchor: rangeOf('e-0') });
        await vi.waitFor(() => expect(el.getContents().map((c) => c.index)).toContain(2), {
          timeout: 3000,
        });
        await frames(5);
        relocates.length = 0;
        turn(el);
        await frames(30);
        held.release();
        await vi.waitFor(() => expect(sideOf(el, 'c-0')).toBe(0), { timeout: 3000 });
        await frames(30);
        expect(['c-0', 'd-0', 'e-0'].map((id) => sideOf(el, id))).toEqual([0, 1, 2]);
        expect(relocates.at(-1)!.index).toBe(2);
      } finally {
        held.restore();
      }
    });

    it('saves where the spread starts when that section goes in during the wait', async () => {
      const ltr = LAYOUTS.ltr;
      const sections = ['a', 'b', 'c', 'd', 'e'].map((n) => makeSection(fill(n, 1, ltr), ltr));
      sections.push(makeSection(fill('f', 12, ltr), ltr));
      const c = holdRender(sections[2]!);
      const d = holdRender(sections[3]!);
      try {
        const { el, relocates } = open(sections);
        el.setAttribute('animated', '');
        await el.goTo({ index: 4, anchor: rangeOf('e-0') });
        const loaded = () => el.getContents().map((content) => content.index);
        await vi.waitFor(() => expect(loaded()).toContain(3), { timeout: 3000 });
        await frames(5);
        relocates.length = 0;
        turn(el);
        await frames(10);
        // d draws, and c goes in before the turn: it waits for c too
        d.release();
        await vi.waitFor(() => expect(loaded()).toContain(2), { timeout: 3000 });
        await frames(40);
        expect(sideOf(el, 'e-0'), 'turned onto a blank page').toBe(0);
        c.release();
        await vi.waitFor(() => expect(sideOf(el, 'c-0')).toBe(0), { timeout: 3000 });
        await frames(30);
        expect(['c-0', 'd-0', 'e-0'].map((id) => sideOf(el, id))).toEqual([0, 1, 2]);
        expect(relocates.at(-1)!.index).toBe(2);
      } finally {
        d.restore();
        c.restore();
      }
    });

    it('pairs the pages again when the fill loads the section before that one too', async () => {
      const ltr = LAYOUTS.ltr;
      const sections = ['a', 'b', 'c', 'd', 'e'].map((n) => makeSection(fill(n, 1, ltr), ltr));
      sections.push(makeSection(fill('f', 12, ltr), ltr));
      const f = hold(sections[5]!);
      const d = holdRender(sections[3]!);
      try {
        const { el, relocates } = open(sections);
        el.setAttribute('animated', '');
        await el.goTo({ index: 4, anchor: rangeOf('e-0') });
        await vi.waitFor(() => expect(f.asked).toBeGreaterThan(0), { timeout: 3000 });
        relocates.length = 0;
        // The turn loads d while the fill loads f, and the fill then loads c
        turn(el);
        await vi.waitFor(() => expect(el.getContents().map((c) => c.index)).toContain(3), {
          timeout: 3000,
        });
        f.release();
        await frames(30);
        d.release();
        await vi.waitFor(() => expect(sideOf(el, 'c-0')).toBe(0), { timeout: 3000 });
        await frames(30);
        expect(['c-0', 'd-0', 'e-0'].map((id) => sideOf(el, id))).toEqual([0, 1, 2]);
        expect(relocates.at(-1)!.index).toBe(2);
      } finally {
        d.restore();
      }
    });

    it('still turns when that section fails to load', async () => {
      const { el, relocates, c } = await openOnE();
      turn(el);
      await frames(5);
      c.fail();
      await vi.waitFor(() => expect(sideOf(el, 'd-0')).toBe(1), { timeout: 3000 });
      await frames(30);
      expect(['d-0', 'e-0'].map((id) => sideOf(el, id))).toEqual([1, 2]);
      expect(relocates.at(-1)!.index).toBe(3);
    });
  });

  it('turns past a section with no page to show while a finger holds back its removal', async () => {
    const ltr = LAYOUTS.ltr;
    const sections = ['a', 'b', 'c', 'd', 'e'].map((n) => makeSection(fill(n, 1, ltr), ltr));
    sections.push(makeSection(fill('f', 12, ltr), ltr));
    const src = URL.createObjectURL(new Blob(['<x/>'], { type: 'application/xml' }));
    sections[2]!.load = () => src;
    const c = holdRender(sections[2]!);
    try {
      const { el } = open(sections);
      await el.goTo({ index: 4, anchor: rangeOf('e-0') });
      const loaded = () => el.getContents().map((content) => content.index);
      await vi.waitFor(() => expect(loaded()).toContain(2), { timeout: 3000 });
      await frames(5);
      const at = new Touch({ identifier: 1, target: el, screenX: 300, screenY: 300 });
      el.dispatchEvent(new TouchEvent('touchstart', { touches: [at], changedTouches: [at] }));
      c.release();
      await frames(10);
      expect(loaded(), 'removed under the finger').toContain(2);
      void el.prev();
      await vi.waitFor(() => expect([0, 1]).toContain(sideOf(el, 'd-0')), { timeout: 3000 });
      el.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: [at] }));
    } finally {
      c.restore();
    }
  });

  it('keeps a one-page section where it is on a second jump to it', async () => {
    const ltr = LAYOUTS.ltr;
    const { el } = open(['a', 'b', 'c', 'd'].map((n) => makeSection(fill(n, 1, ltr), ltr)));
    const toC = { index: 2, anchor: rangeOf('c-0') };
    await el.goTo(toC);
    expect(sideOf(el, 'b-0')).toBeNaN();
    await goTo(el, toC);
    await vi.waitFor(() => expect(pageOf(el, 'a-0')).not.toBeNaN(), { timeout: 5000 });
    await frames(4);
    expect(['b-0', 'c-0', 'd-0'].map((id) => sideOf(el, id))).toEqual([-1, 0, 1]);
  });

  it('keeps the fraction when a page break needs a blank page in only one pairing', async () => {
    // b's header breaks after itself, so b-0 starts a spread: read from the
    // start, the header is on the second page of the first spread; reopened
    // at b-0, b starts a spread and a blank page follows its header.
    const ltr = LAYOUTS.ltr;
    const breaking = () => [
      makeSection(fill('a', 1, ltr), ltr),
      makeSection(`<div id="b-h" style="break-after: column">b</div>${fill('b', 6, ltr)}`, ltr),
    ];
    const toB0 = { index: 1, anchor: rangeOf('b-0') };
    const reading = open(breaking());
    await goTo(reading.el, { index: 0 });
    await vi.waitFor(() => expect(pageOf(reading.el, 'b-h')).toBe(1), { timeout: 5000 });
    await goTo(reading.el, toB0);
    expect(pageOf(reading.el, 'b-0') - pageOf(reading.el, 'b-h')).toBe(1);
    expect(sideOf(reading.el, 'b-0')).toBe(0);
    // b-0 is the second of b's seven pages of text
    expect(reading.relocates.at(-1)!.fraction).toBeCloseTo(1 / 7, 5);
    close();

    const reopened = open(breaking());
    await goTo(reopened.el, toB0);
    // a blank page between the header and b-0
    expect(pageOf(reopened.el, 'b-0') - pageOf(reopened.el, 'b-h')).toBe(2);
    expect(sideOf(reopened.el, 'b-0')).toBe(0);
    expect(reopened.relocates.at(-1)!.fraction).toBeCloseTo(1 / 7, 5);
  });

  it("leaves the book's first section starting a spread", async () => {
    const { el } = open([
      makeSection(fill('a', 6, LAYOUTS.ltr), LAYOUTS.ltr),
      makeSection(fill('b', 1, LAYOUTS.ltr), LAYOUTS.ltr),
    ]);
    await goTo(el, { index: 0, anchor: rangeOf('a-3') });
    expect(pageOf(el, 'a-0')).toBe(0);
    expect(sideOf(el, 'a-3')).toBe(1);
  });

  it('leaves a section after a centred cover starting a spread', async () => {
    const { el } = open([
      makeSection(fill('c', 1, LAYOUTS.ltr), LAYOUTS.ltr, 'center'),
      makeSection(fill('b', 6, LAYOUTS.ltr), LAYOUTS.ltr),
    ]);
    await goTo(el, toB1);
    expect(sideOf(el, 'b-1')).toBe(1);
    await vi.waitFor(() => expect(pageOf(el, 'c-0')).not.toBeNaN(), { timeout: 5000 });
    await frames(4);
    expect(pageOf(el, 'b-0')).toBe(2);
  });
});
