import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';

// Paginated, the section before the page in view is loaded ahead of a turn
// back into it (readest#8748). It goes in without moving the page: blank pages
// before it end it on the side of a spread the text after it starts on.

type Section = { load: () => unknown; unload: () => void; size: number; pageSpread?: string };

const makeSection = (body: string): Section => {
  const html = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><style>body { font: 16px/1.5 serif; }</style></head>
  <body>${body}</body>
</html>`;
  const src = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
  return { load: () => src, unload: () => {}, size: html.length };
};

// `n` pages, each block after the first on a page of its own
const pages = (name: string, n: number) =>
  Array.from(
    { length: n },
    (_, i) =>
      `<div id="${name}-${i}"${i ? ' style="break-before: column"' : ''}>${name} page ${i}</div>`,
  ).join('');

const FILLER = 'In the beginning was the Word, and the Word was with God. '.repeat(2);
const text = (name: string, n: number) =>
  Array.from({ length: n }, (_, i) => `<p>${name} ${i}. ${FILLER}</p>`).join('');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('paginator loads the section before the page (browser)', () => {
  let paginator: Renderer | null = null;

  beforeAll(async () => {
    await import('foliate-js/paginator.js');
  }, 30000);

  afterEach(() => {
    paginator?.destroy();
    paginator?.remove();
    paginator = null;
  });

  const open = (sections: Section[]) => {
    const el = document.createElement('foliate-paginator') as Renderer;
    Object.assign(el.style, { width: '800px', height: '600px', display: 'block' });
    document.body.append(el);
    paginator = el;
    const reasons: string[] = [];
    el.addEventListener('relocate', (e) => reasons.push((e as CustomEvent).detail.reason));
    el.open({ sections } as unknown as BookDoc);
    return { el, reasons };
  };

  const loaded = (el: Renderer) => el.getContents().map((c) => c.index as number);

  const fireTouch = (el: Renderer, type: string, screenX = 400) => {
    const touch = new Touch({ identifier: 1, target: el, screenX, screenY: 300 });
    el.dispatchEvent(
      new TouchEvent(type, {
        bubbles: true,
        cancelable: true,
        touches: type === 'touchend' ? [] : [touch],
        changedTouches: [touch],
      }),
    );
  };

  it('keeps the page through restyles with sections loaded before it', async () => {
    // b and c are short: both go in before the page
    const { el } = open(
      [text('a', 40), text('b', 40), text('c', 40), text('d', 200)].map(makeSection),
    );
    await el.goTo({ index: 3 });
    expect(el.columnCount).toBe(2);
    await vi.waitFor(() => expect(loaded(el)).toEqual(expect.arrayContaining([1, 2, 3])));
    await sleep(300);
    // A zoom reflows b and c too, and can change which side of a spread each
    // of them ends on: the page stays d's first
    for (const size of [13, 14, 15, 16, 17, 18, 19, 20]) {
      el.setStyles!(`html, body { font-size: ${size}px !important; }`);
      await sleep(400);
      expect(el.primaryIndex, `${size}px`).toBe(3);
      expect(el.start, `${size}px`).toBe(0);
    }
  }, 30000);

  // readest#9795: a font that loads late reaches a chapter that was read through
  it.each([
    ['1', 'ltr', 'larger'],
    ['1', 'ltr', 'smaller'],
    ['1', 'rtl', 'larger'],
    ['2', 'ltr', 'larger'],
  ])('keeps the page as the chapter read before it reflows (%s columns, %s, %s)', async (columns, dir, change) => {
    const direction = `<style>body { direction: ${dir}; }</style>`;
    const { el } = open(
      [text('a', 40), pages('b', 6), pages('c', 6)].map((body) => makeSection(direction + body)),
    );
    el.setAttribute('max-column-count', columns);
    await el.goTo({ index: 0 });
    for (let i = 0; i < 30 && el.primaryIndex === 0; i++) await el.next();
    await el.next();
    await sleep(500);
    const shown = () => {
      const view = el.getBoundingClientRect();
      return el.getContents().flatMap(({ doc }) => {
        const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
        return [...doc.querySelectorAll('div, p')]
          .filter((node) => {
            const left = frame.left + node.getBoundingClientRect().left;
            return left >= view.left && left < view.right;
          })
          .map((node) => node.textContent!.slice(0, 8));
      });
    };
    const before = shown();
    expect(before[0]).toMatch(/^b page/);
    const a = el.getContents().find(({ index }) => index === 0)!.doc;
    const font = a.createElement('style');
    font.textContent = `p { font-size: ${change === 'larger' ? 24 : 10}px; }`;
    a.head.append(font);
    await sleep(500);
    expect(shown()).toEqual(before);
    expect(el.primaryIndex).toBe(1);
  });

  it.each([
    ['its own side of a spread', { ...makeSection(pages('a', 2)), pageSpread: 'right' }],
    ['page breaks', makeSection(pages('a', 3))],
  ])('keeps the page in view when the section before has %s', async (_, a) => {
    const { el, reasons } = open([a, makeSection(pages('b', 6))]);
    await el.goTo({ index: 1 });
    expect(el.columnCount).toBe(2);
    await vi.waitFor(() => expect(loaded(el)).toContain(0));
    await sleep(300);
    expect(el.primaryIndex).toBe(1);
    expect(el.start).toBe(0);
    reasons.length = 0;
    await el.prev();
    expect(el.primaryIndex).toBe(0);
    expect(reasons).not.toContain('navigation');
  });

  // readest#8887: a turn into another section starts the preload of the
  // sections after the page, and the turn then didn't load the one before.
  // With sections a page long, every turn back changes the section, so the
  // one before never loaded and each turn past those loaded was a jump.
  it('loads the section before when every turn back changes the section', async () => {
    const { el, reasons } = open(
      Array.from({ length: 16 }, (_, i) => makeSection(pages(`s${i}`, 1))),
    );
    el.setAttribute('max-column-count', '1');
    await el.goTo({ index: 12 });
    await vi.waitFor(() => expect(loaded(el)).toContain(8), { timeout: 5000 });
    await sleep(300);
    reasons.length = 0;
    for (let i = 0; i < 20 && el.primaryIndex > 0; i++) await el.prev();
    expect(el.primaryIndex).toBe(0);
    expect(reasons).not.toContain('navigation');
  });

  // One-page sections, opened at the 13th with the five before it loaded,
  // one at a time: on a slow runner that takes more than a second (#9008).
  // `delay` slows each load from then on.
  const openOnePageSections = async () => {
    const sections = Array.from({ length: 16 }, (_, i) => makeSection(pages(`s${i}`, 1)));
    const loads: number[] = [];
    const slow = { delay: 0, gate: Promise.resolve() };
    sections.forEach((section, i) => {
      const load = section.load;
      section.load = async () => {
        loads.push(i);
        await sleep(slow.delay);
        await slow.gate;
        return load();
      };
    });
    const { el } = open(sections);
    el.setAttribute('max-column-count', '1');
    await el.goTo({ index: 12 });
    await vi.waitFor(() => expect(loaded(el)).toContain(7), { timeout: 5000 });
    await sleep(300);
    loads.length = 0;
    return { el, loads, slow };
  };

  it('loads each section before the page once when the turns outrun its load', async () => {
    const { el, loads, slow } = await openOnePageSections();
    slow.delay = 400;
    for (let i = 0; i < 4; i++) await el.prev();
    await vi.waitFor(() => expect(loaded(el)).toContain(3), { timeout: 5000 });
    expect(loads.filter((index, i) => loads.indexOf(index) !== i)).toEqual([]);
  });

  // Readest lays out the sections a preload adds on 'stabilized'
  it('sends stabilized for a turn into another section while the one before loads', async () => {
    const { el, slow } = await openOnePageSections();
    let release!: () => void;
    slow.gate = new Promise<void>((r) => (release = r));
    let stabilized = 0;
    el.addEventListener('stabilized', () => stabilized++);
    try {
      await el.prev();
      await vi.waitFor(() => expect(stabilized).toBeGreaterThan(0), { timeout: 2000 });
    } finally {
      release();
    }
  });

  it('lays out the section before the page again only once a finger lifts', async () => {
    const { el } = open([makeSection(text('a', 40)), makeSection(text('b', 200))]);
    await el.goTo({ index: 1 });
    await vi.waitFor(() => expect(loaded(el)).toContain(0));
    await sleep(300);
    const doc = el.getContents().find((c) => c.index === 0)!.doc;
    const frame = doc.defaultView!.frameElement as HTMLIFrameElement;
    const before = frame.style.width;
    const transform = doc.documentElement.style.transform;
    fireTouch(el, 'touchstart');
    // a restyle reflows a, as a font that loads late does
    el.setStyles!('html, body { font-size: 13px !important; }');
    await sleep(300);
    // The view and its content keep their layout, not a new one in the old box
    expect(frame.style.width).toBe(before);
    expect(doc.documentElement.style.transform).toBe(transform);
    fireTouch(el, 'touchend');
    await vi.waitFor(() => expect(frame.style.width).not.toBe(before));
    expect(frame.style.width).toBe(frame.parentElement!.style.width);
    expect(el.primaryIndex).toBe(1);
    expect(el.start).toBe(0);
  });

  // An iPad tells the end of a touch that dragged a selection handle only once
  // the next one starts. The section before kept its old width until then, a
  // broken number of pages, and the page stood between two.
  it.each([
    ['1', 'ltr', 800, 500],
    ['1', 'ltr', 500, 800],
    ['1', 'rtl', 500, 800],
    ['2', 'ltr', 1000, 1300],
  ])('stays on a page when the reader is resized under a finger (%s columns, %s, %i to %i px)', async (count, dir, from, to) => {
    const direction = `<style>body { direction: ${dir}; }</style>`;
    const { el } = open(
      [text('a', 40), pages('b', 8)].map((body) => makeSection(direction + body)),
    );
    el.setAttribute('max-column-count', count);
    el.style.width = `${from}px`;
    await el.goTo({ index: 1 });
    await vi.waitFor(() => expect(loaded(el)).toContain(0));
    await el.next();
    await el.next();
    await sleep(500);
    const columns = () => {
      const { left, right, width } = el
        .shadowRoot!.querySelector('#container')!
        .getBoundingClientRect();
      const column = width / el.columnCount!;
      return { column, start: dir === 'rtl' ? right - column : left };
    };
    // How far each section starts from the page, in columns: whole ones
    const offsets = () => {
      const { column, start } = columns();
      return el.getContents().map(({ doc }) => {
        const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
        return (frame.left - start) / column;
      });
    };
    // Each block of b has a page of its own, or in two columns a spread
    const shown = () => {
      const { column, start } = columns();
      const { doc } = el.getContents().find(({ index }) => index === 1)!;
      const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
      return [...doc.querySelectorAll('div')]
        .filter((node) => {
          const x = frame.left + node.getBoundingClientRect().left;
          return x >= start && x < start + column;
        })
        .map((node) => node.textContent);
    };
    expect(shown()).toEqual(['b page 2']);

    fireTouch(el, 'touchstart');
    el.style.width = `${to}px`;
    await sleep(500);
    for (const offset of offsets()) expect(offset).toBeCloseTo(Math.round(offset), 1);
    expect(shown()).toEqual(['b page 2']);

    fireTouch(el, 'touchend');
    await sleep(300);
    for (const offset of offsets()) expect(offset).toBeCloseTo(Math.round(offset), 1);
    expect(shown()).toEqual(['b page 2']);
  });

  // Such a touch can last until the reader taps again: waiting for its end with
  // every frame costs power.
  it.each([
    ['a new size', false],
    ['a new size and the same margins again', true],
  ])('asks for no frames under a finger after %s', async (_, margins) => {
    const { el } = open([text('a', 40), text('b', 200)].map(makeSection));
    el.setAttribute('margin-top', '40px');
    await el.goTo({ index: 1 });
    await vi.waitFor(() => expect(loaded(el)).toContain(0));
    await sleep(500);
    fireTouch(el, 'touchstart');
    el.style.width = '500px';
    await sleep(300);
    if (margins) el.setAttribute('margin-top', '40px');
    await sleep(300);
    const frames = vi.spyOn(window, 'requestAnimationFrame');
    try {
      await sleep(300);
      expect(frames.mock.calls.length).toBeLessThan(3);
    } finally {
      frames.mockRestore();
      fireTouch(el, 'touchend');
    }
  });

  // Counted with the root still at the old page's width, a section came out a
  // page or two off, and was corrected a few frames later.
  it.each([
    ['1', 'ltr', 800, 500],
    ['1', 'ltr', 500, 800],
    ['1', 'rtl', 500, 800],
    ['2', 'ltr', 800, 1300],
    ['2', 'ltr', 1300, 800],
  ])('counts the pages of a new size right the first time (%s columns, %s, %i to %i px)', async (count, dir, from, to) => {
    const direction = `<style>body { direction: ${dir}; }</style>`;
    const { el } = open(
      [text('a', 150), text('b', 150)].map((body) => makeSection(direction + body)),
    );
    el.setAttribute('max-column-count', count);
    el.style.width = `${from}px`;
    await el.goTo({ index: 1 });
    await vi.waitFor(() => expect(loaded(el)).toContain(0));
    await el.next();
    await el.next();
    await sleep(500);
    const layout = () => ({
      position: Math.round(Math.abs(el.containerPosition) / el.size),
      sizes: el
        .getContents()
        .map(({ doc }) => (doc.defaultView!.frameElement as HTMLElement).style.width),
    });
    let first: ReturnType<typeof layout> | undefined;
    el.addEventListener('stabilized', () => (first ??= layout()));
    el.style.width = `${to}px`;
    await sleep(500);
    expect(first).toEqual(layout());
  });

  it('tries a section before the page that fails to load once', async () => {
    let loads = 0;
    const broken: Section = {
      load: () => {
        loads++;
        return Promise.reject(new Error('missing'));
      },
      unload: () => {},
      size: 100,
    };
    const { el } = open([broken, makeSection(pages('b', 12))]);
    await el.goTo({ index: 1 });
    await vi.waitFor(() => expect(loads).toBe(1));
    for (let i = 0; i < 3; i++) await el.next();
    for (let i = 0; i < 3; i++) await el.prev();
    await sleep(300);
    expect(loads).toBe(1);
  });

  it('turns with a key while a finger rests on the page', async () => {
    const { el } = open([makeSection(pages('a', 6)), makeSection(pages('b', 14))]);
    await el.goTo({ index: 1, anchor: 0.9 });
    await sleep(300);
    expect(loaded(el)).not.toContain(0);
    fireTouch(el, 'touchstart');
    try {
      // Back to b's first page: on the way, a's load waits for the finger
      while (el.primaryIndex === 1 && !el.atStart && el.start > 0) await el.prev();
      expect(el.primaryIndex).toBe(1);
      expect(el.start).toBe(0);
      const turned = await Promise.race([el.prev().then(() => 'turned'), sleep(3000)]);
      expect(turned).toBe('turned');
      // onto a's last page
      expect(el.primaryIndex).toBe(0);
      expect(el.page).toBe(el.pages - 1);
    } finally {
      fireTouch(el, 'touchend');
    }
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

  it('turns back onto the section before once it renders', async () => {
    const a = makeSection(pages('a', 6));
    const held = holdRender(a);
    try {
      const { el, reasons } = open([a, makeSection(pages('b', 6))]);
      await el.goTo({ index: 1 });
      await vi.waitFor(() => expect(loaded(el)).toContain(0));
      await sleep(300);
      reasons.length = 0;
      const turn = el.prev();
      await sleep(300);
      // not onto a's blank view
      expect(el.primaryIndex).toBe(1);
      expect(el.start).toBe(0);
      held.release();
      await turn;
      await sleep(300);
      expect(el.primaryIndex).toBe(0);
      expect(el.page).toBe(el.pages - 1);
      expect(reasons).not.toContain('navigation');
    } finally {
      held.restore();
    }
  });

  // readest#9008: rendered during a turn, its layout waits for the turn to
  // land, and until then it holds only its first page. A turn back made
  // meanwhile goes onto its last page, not that first one.
  it('turns back onto the section before rendered during the turn before', async () => {
    const a = makeSection(pages('a', 6));
    const held = holdRender(a);
    try {
      const { el, reasons } = open([a, makeSection(pages('b', 6))]);
      el.setAttribute('animated', '');
      await el.goTo({ index: 1 });
      await vi.waitFor(() => expect(loaded(el)).toContain(0));
      await sleep(300);
      await el.next();
      await sleep(300);
      reasons.length = 0;
      const turn = el.prev();
      held.release();
      await turn;
      expect({ index: el.primaryIndex, page: el.page }).toEqual({ index: 1, page: 0 });
      await el.prev();
      await sleep(500);
      expect(el.primaryIndex).toBe(0);
      expect(el.page, "a's last page").toBe(el.pages - 1);
      expect(reasons).not.toContain('navigation');
    } finally {
      held.restore();
    }
  });

  // A key turn moves the page under a finger resting on it, so that finger
  // doesn't hold back the layout the turn waits for
  it('turns with a key onto the section before rendered under a resting finger', async () => {
    const a = makeSection(pages('a', 6));
    const held = holdRender(a);
    try {
      const { el, reasons } = open([a, makeSection(pages('b', 6))]);
      await el.goTo({ index: 1 });
      await vi.waitFor(() => expect(loaded(el)).toContain(0));
      await sleep(300);
      reasons.length = 0;
      fireTouch(el, 'touchstart');
      try {
        held.release();
        await sleep(300);
        const turned = await Promise.race([el.prev().then(() => 'turned'), sleep(3000)]);
        expect(turned).toBe('turned');
        expect(el.primaryIndex).toBe(0);
        expect(el.page, "a's last page").toBe(el.pages - 1);
      } finally {
        fireTouch(el, 'touchend');
      }
      await sleep(500);
      expect(el.primaryIndex).toBe(0);
      expect(el.page, "a's last page once the finger lifts").toBe(el.pages - 1);
      expect(reasons).not.toContain('navigation');
    } finally {
      held.restore();
    }
  });

  // The backgrounds of a gesture are measured as the finger goes down, before
  // that layout makes the section longer
  it('paints the section a key turns onto under a resting finger', async () => {
    const color = 'rgb(200, 30, 30)';
    const a = makeSection(`<style>body { background: ${color}; }</style>${pages('a', 6)}`);
    const held = holdRender(a);
    try {
      const { el } = open([a, makeSection(pages('b', 6))]);
      el.setAttribute('max-column-count', '1');
      await el.goTo({ index: 1 });
      await vi.waitFor(() => expect(loaded(el)).toContain(0));
      await sleep(300);
      fireTouch(el, 'touchstart');
      held.release();
      await sleep(300);
      await Promise.race([el.prev(), sleep(3000)]);
      fireTouch(el, 'touchend');
      await sleep(500);
      expect(el.primaryIndex).toBe(0);
      const background = el.shadowRoot!.getElementById('background')!;
      const page = background.getBoundingClientRect();
      const shown = [...background.children].filter((segment) => {
        const { left, right } = segment.getBoundingClientRect();
        return left < page.right - 1 && right > page.left + 1;
      });
      expect(shown.map((segment) => getComputedStyle(segment).backgroundColor)).toEqual([color]);
    } finally {
      held.restore();
    }
  });

  it('loads the section before a jump made while a turn loads another', async () => {
    const sections = [
      pages('a', 6),
      pages('b', 6),
      pages('c', 14),
      ...['d', 'e', 'f'].map((name) => pages(name, 6)),
      pages('g', 14),
    ].map(makeSection);
    const bSrc = sections[1]!.load();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let fetches = 0;
    sections[1]!.load = () => {
      fetches++;
      return gate.then(() => bSrc);
    };
    const { el } = open(sections);
    await el.goTo({ index: 2, anchor: 0.9 });
    await vi.waitFor(() => expect(loaded(el)).toContain(3));
    await sleep(300);
    // Turned back near c's start, b's load starts
    while (fetches === 0 && el.start > 0) await el.prev();
    expect(fetches).toBe(1);
    await el.goTo({ index: 6 });
    // past the scroll that settles the jump, which could start a load too
    await sleep(500);
    release();
    await vi.waitFor(() => expect(loaded(el)).toContain(5), { timeout: 3000 });
  });

  // readest#8798: a swipe into a section still loading, past the pages loaded
  // or onto its blank view before the page, waits for it and turns onto its
  // page, as a key turn does, rather than jump there or land on the wrong page
  describe('a swipe while the section it heads into loads', () => {
    // A section whose content comes only once released
    const hold = (section: Section) => {
      const src = section.load();
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let loads = 0;
      section.load = () => {
        loads++;
        return gate.then(() => src);
      };
      return { release, loads: () => loads };
    };

    // Back moves the finger right. `moved(i)` runs after the i-th move.
    const swipe = async (el: Renderer, dir: number, moved?: (i: number) => void) => {
      const xs = [400, 420, 460, 520, 600].map((x) => (dir < 0 ? x : 800 - x));
      fireTouch(el, 'touchstart', xs[0]);
      for (const [i, x] of xs.slice(1).entries()) {
        await sleep(16);
        fireTouch(el, 'touchmove', x);
        moved?.(i);
      }
      fireTouch(el, 'touchend', xs.at(-1));
    };

    // b's first page, with a, the section before it, still loading
    const openOnB = async () => {
      const sections = [makeSection(pages('a', 6)), makeSection(pages('b', 6))];
      const a = hold(sections[0]!);
      const { el, reasons } = open(sections);
      el.setAttribute('animated', '');
      await el.goTo({ index: 1 });
      await vi.waitFor(() => expect(a.loads()).toBe(1));
      reasons.length = 0;
      return { el, reasons, a };
    };

    it('turns back onto the section before once it loads', async () => {
      const { el, reasons, a } = await openOnB();
      await swipe(el, -1);
      await sleep(300);
      expect(a.loads(), 'a jump loads a again').toBe(1);
      a.release();
      await vi.waitFor(() => expect(el.primaryIndex).toBe(0), { timeout: 3000 });
      await sleep(500);
      expect(el.page).toBe(el.pages - 1);
      expect(reasons).not.toContain('navigation');
    });

    // Its view goes in before the page, blank until it renders, and the
    // swipe drags that blank page in
    it.each([
      ['after', 400],
      ['while', 0],
    ])('turns back onto the section before rendering %s the drag settles', async (_, delay) => {
      const a = makeSection(pages('a', 6));
      const held = holdRender(a);
      try {
        const { el, reasons } = open([a, makeSection(pages('b', 6))]);
        el.setAttribute('animated', '');
        await el.goTo({ index: 1 });
        await vi.waitFor(() => expect(loaded(el)).toContain(0));
        await sleep(300);
        reasons.length = 0;
        await swipe(el, -1);
        await sleep(delay);
        // back on b's first page, not on a's blank one
        if (delay)
          expect({ index: el.primaryIndex, start: el.start }).toEqual({ index: 1, start: 0 });
        held.release();
        await vi.waitFor(() => expect(el.primaryIndex).toBe(0), { timeout: 3000 });
        await sleep(500);
        expect(el.page).toBe(el.pages - 1);
        expect(reasons).not.toContain('navigation');
      } finally {
        held.restore();
      }
    });

    // readest#9008: rendered under the finger, its layout waits for the drag
    // to settle, and until then it holds only its first page
    it('turns back onto the section before rendering before the drag settles', async () => {
      const a = makeSection(pages('a', 6));
      const held = holdRender(a);
      try {
        const { el, reasons } = open([a, makeSection(pages('b', 6))]);
        el.setAttribute('animated', '');
        await el.goTo({ index: 1 });
        await vi.waitFor(() => expect(loaded(el)).toContain(0));
        await sleep(300);
        reasons.length = 0;
        await swipe(el, -1, (i) => i === 1 && held.release());
        await vi.waitFor(() => expect(el.primaryIndex).toBe(0), { timeout: 3000 });
        await sleep(500);
        expect(el.page, "a's last page").toBe(el.pages - 1);
        expect(reasons).not.toContain('navigation');
      } finally {
        held.restore();
      }
    });

    // A font that loads late lays the section out again: it has all its pages
    // already, so the swipe doesn't go back to the page to wait for that
    it('turns straight onto a section laid out again under the finger', async () => {
      const { el } = open([makeSection(pages('a', 6)), makeSection(pages('b', 6))]);
      el.setAttribute('animated', '');
      await el.goTo({ index: 1 });
      await vi.waitFor(() => expect(loaded(el)).toContain(0));
      await sleep(300);
      const left = () => {
        const doc = el.getContents().find((c) => c.index === 1)!.doc;
        return doc.defaultView!.frameElement!.getBoundingClientRect().left;
      };
      await swipe(el, -1, (i) => i === 1 && el.setStyles!('html { color: black; }'));
      let furthest = left();
      let back = 0;
      const start = performance.now();
      while (performance.now() - start < 700) {
        await new Promise(requestAnimationFrame);
        furthest = Math.max(furthest, left());
        back = Math.max(back, furthest - left());
      }
      expect(el.primaryIndex).toBe(0);
      expect(el.page).toBe(el.pages - 1);
      expect(back, 'how far b slid back first').toBeLessThan(1);
    });

    // readest#9394: the check that follows a scroll came mid-swipe and took the
    // section before for the one being read, so laying it out again moved the
    // page under the finger, and the swipe turned one page too many
    it('turns onto the last page of a section laid out again under a resting finger', async () => {
      const { el } = open([makeSection(pages('a', 6)), makeSection(pages('b', 6))]);
      el.setAttribute('animated', '');
      await el.goTo({ index: 1 });
      await vi.waitFor(() => expect(loaded(el)).toContain(0));
      await sleep(300);
      fireTouch(el, 'touchstart', 400);
      for (const x of [420, 460]) {
        await sleep(16);
        fireTouch(el, 'touchmove', x);
      }
      await sleep(400);
      el.setStyles!('html { color: black; }');
      await sleep(100);
      for (const x of [520, 600]) {
        fireTouch(el, 'touchmove', x);
        await sleep(16);
      }
      fireTouch(el, 'touchend', 600);
      await vi.waitFor(() => expect(el.primaryIndex).toBe(0), { timeout: 3000 });
      await sleep(700);
      expect(el.page, "a's last page").toBe(el.pages - 1);
    });

    it('turns onto the last page of a section laid out again before the swipe settles', async () => {
      const { el } = open([makeSection(pages('a', 6)), makeSection(pages('b', 6))]);
      el.setAttribute('animated', '');
      await el.goTo({ index: 1 });
      await vi.waitFor(() => expect(loaded(el)).toContain(0));
      await sleep(300);
      // The frame that settles the swipe comes late
      const raf = window.requestAnimationFrame;
      const late = vi.spyOn(window, 'requestAnimationFrame');
      late.mockImplementation((f) => raf(f));
      await swipe(el, -1, (i) => {
        if (i === 3) late.mockImplementation((f) => window.setTimeout(() => raf(f), 500));
      });
      late.mockRestore();
      await sleep(350);
      el.setStyles!('html { color: black; }');
      await vi.waitFor(() => expect(el.primaryIndex).toBe(0), { timeout: 3000 });
      await sleep(700);
      expect(el.page, "a's last page").toBe(el.pages - 1);
    });

    it('turns on from the text on the page when it reflows under the finger', async () => {
      // The page after the one that shows b's text once it is laid out again
      const turn = async (go: (el: Renderer, restyle: () => void) => Promise<void>) => {
        const { el } = open([text('a', 40), text('b', 200)].map(makeSection));
        el.setAttribute('animated', '');
        await el.goTo({ index: 1 });
        await sleep(300);
        for (let i = 0; i < 4; i++) await el.next();
        await sleep(400);
        const from = el.page;
        await go(el, () => el.setStyles!('html, body { font-size: 24px !important; }'));
        await sleep(900);
        const page = el.page;
        el.destroy();
        el.remove();
        return { from, page };
      };
      const still = await turn(async (el, restyle) => {
        restyle();
        await sleep(500);
        await el.next();
      });
      const swiped = await turn((el, restyle) => swipe(el, 1, (i) => i === 1 && restyle()));
      paginator = null;
      expect(still.page, 'the reflow moves the text').toBeGreaterThan(still.from + 1);
      expect(swiped).toEqual(still);
    });

    // A font that comes in late for the section before makes that one longer
    // mid-swipe. Its text reflows at once and its pages are counted after the
    // swipe, so look for its last line, not only at the page numbers.
    it.each([
      ['loaded before the page', 2, 1, false],
      ['loaded before the page', 2, 2, false],
      ['read through before it', 1, 1, false],
      ['read through before it', 1, 2, false],
      ['read through before it', 1, 2, true],
    ])('turns back to the end of a section that gets longer mid-swipe (%s, opened at %i, %i columns, others loading: %s)', async (_, from, columns, loading) => {
      const sections = ['z', 'a', 'b', 'c'].map((name) => makeSection(text(name, 40)));
      const others = loading ? [hold(sections[0]!), hold(sections[3]!)] : [];
      const { el } = open(sections);
      el.setAttribute('animated', '');
      el.setAttribute('max-column-count', `${columns}`);
      await el.goTo({ index: from });
      for (let i = 0; i < 20 && el.primaryIndex < 2; i++)
        await Promise.race([el.next(), sleep(700)]);
      await vi.waitFor(() => expect(loaded(el)).toEqual(expect.arrayContaining([1, 2])));
      await sleep(400);
      expect({ index: el.primaryIndex, page: el.page }).toEqual({ index: 2, page: 0 });
      const { doc } = el.getContents().find((c) => c.index === 1)!;
      const frame = doc.defaultView!.frameElement!;
      const width = frame.getBoundingClientRect().width;
      const style = doc.createElement('style');
      style.textContent = 'p { font-size: 24px; }';
      await swipe(el, -1, (i) => i === 1 && doc.head.append(style));
      await vi.waitFor(() => expect(frame.getBoundingClientRect().width).toBeGreaterThan(width));
      await sleep(400);
      expect({ index: el.primaryIndex, page: el.page }).toEqual({ index: 1, page: el.pages - 1 });
      const lines = [...doc.querySelectorAll('p')].at(-1)!.getClientRects();
      const left = frame.getBoundingClientRect().left + lines[lines.length - 1]!.left;
      const view = el.getBoundingClientRect();
      expect(left, "a's last line").toBeGreaterThanOrEqual(view.left);
      expect(left, "a's last line").toBeLessThan(view.right);
      others.forEach((other) => other.release());
    });

    it('takes the section at the start of the page for the one read once a finger lifts', async () => {
      const { el } = open([makeSection(pages('a', 3)), makeSection(pages('b', 6))]);
      await el.goTo({ index: 0 });
      await vi.waitFor(() => expect(loaded(el)).toContain(1));
      await sleep(500);
      // b starts beside a's last page
      await el.goTo({ index: 1 });
      expect(el.primaryIndex).toBe(1);
      fireTouch(el, 'touchstart');
      await sleep(400);
      fireTouch(el, 'touchend');
      await vi.waitFor(() => expect(el.primaryIndex).toBe(0), { timeout: 2000 });
    });

    // readest#8857: only the section a turn heads into holds it. A slow load
    // of the section after, ahead of the preload of the one before, doesn't.
    it.each([
      ['swipe', (el: Renderer) => swipe(el, -1)],
      ['key turn', (el: Renderer) => void el.prev()],
    ])('turns back by %s past a slow load of the section after', async (_, turn) => {
      const sections = ['a', 'b', 'c', 'd'].map((name) => makeSection(pages(name, 6)));
      const c = hold(sections[2]!);
      const { el } = open(sections);
      el.setAttribute('animated', '');
      await el.goTo({ index: 1 });
      await vi.waitFor(() => expect(c.loads()).toBe(1));
      await sleep(300);
      expect({ index: el.primaryIndex, page: el.page }).toEqual({ index: 1, page: 0 });
      await turn(el);
      await vi.waitFor(() => expect(el.primaryIndex, 'still on b').toBe(0), { timeout: 3000 });
      await sleep(500);
      expect(el.page).toBe(el.pages - 1);
      // c joining the strip later leaves the page
      c.release();
      await vi.waitFor(() => expect(loaded(el)).toContain(2), { timeout: 3000 });
      await sleep(500);
      expect({ index: el.primaryIndex, page: el.page }).toEqual({ index: 0, page: el.pages - 1 });
      expect(c.loads()).toBe(1);
    });

    // Each turn into another section runs a preload of its own: one that ends
    // while the section before still loads doesn't end the wait for it
    it('waits for the section before after turns into other sections meanwhile', async () => {
      const sections = Array.from({ length: 16 }, (_, i) => makeSection(pages(`s${i}`, 1)));
      const s6 = hold(sections[6]!);
      const { el, reasons } = open(sections);
      el.setAttribute('max-column-count', '1');
      el.setAttribute('animated', '');
      await el.goTo({ index: 12 });
      await vi.waitFor(() => expect(loaded(el)).toContain(7), { timeout: 5000 });
      await sleep(300);
      reasons.length = 0;
      // Back to the first loaded page while 6, the section before it, loads
      for (let i = 0; i < 10 && el.primaryIndex > 7; i++) await el.prev();
      expect(el.primaryIndex).toBe(7);
      expect(s6.loads()).toBe(1);
      await sleep(300);
      await swipe(el, -1);
      await sleep(300);
      s6.release();
      await vi.waitFor(() => expect(el.primaryIndex).toBe(6), { timeout: 3000 });
      expect(reasons).not.toContain('navigation');
    });

    it('lands a turn it catches before it waits', async () => {
      const { el, a } = await openOnB();
      await el.next();
      await sleep(400);
      // The swipe catches the turn back to b's first page as it starts, and
      // leaves it most of a page short
      void el.prev();
      await swipe(el, -1);
      await sleep(300);
      a.release();
      await vi.waitFor(() => expect(el.primaryIndex).toBe(0), { timeout: 3000 });
      await sleep(500);
      expect(el.page).toBe(el.pages - 1);
    });

    it('turns on onto the section after once it loads', async () => {
      const sections = [makeSection(pages('a', 2)), makeSection(pages('b', 6))];
      const b = hold(sections[1]!);
      const { el, reasons } = open(sections);
      el.setAttribute('animated', '');
      await el.goTo({ index: 0, anchor: 1 });
      await vi.waitFor(() => expect(b.loads()).toBe(1));
      reasons.length = 0;
      const from = el.containerPosition;
      await swipe(el, 1);
      await sleep(300);
      expect(b.loads(), 'a jump loads b again').toBe(1);
      b.release();
      await vi.waitFor(() => expect(el.primaryIndex).toBe(1), { timeout: 3000 });
      await sleep(500);
      // b starts beside a's end: one page on from there, as a key turn goes
      expect(el.containerPosition).toBe(from + el.size);
      expect(reasons).not.toContain('navigation');
    });

    it.each([
      // a tap leaves the page where it is
      [
        'touch',
        (el: Renderer) => {
          fireTouch(el, 'touchstart');
          fireTouch(el, 'touchend');
          return () => ({ index: 1, page: 0 });
        },
      ],
      // one page back, not two
      [
        'turn',
        (el: Renderer) => {
          void el.prev();
          return () => ({ index: 0, page: el.pages - 1 });
        },
      ],
      // where the jump went
      [
        'jump',
        async (el: Renderer) => {
          await el.goTo({ index: 1, anchor: 0.6 });
          const page = el.page;
          expect(page).toBeGreaterThan(0);
          return () => ({ index: 1, page });
        },
      ],
    ])('drops the swipe for a %s made while it waits', async (_, act) => {
      const { el, a } = await openOnB();
      await swipe(el, -1);
      await sleep(100);
      const expected = await act(el);
      await sleep(100);
      a.release();
      // past a's load, then a late turn and its slide
      await vi.waitFor(() => expect(loaded(el)).toContain(0), { timeout: 3000 });
      await sleep(1000);
      expect({ index: el.primaryIndex, page: el.page }).toEqual(expected());
    });
  });
});
