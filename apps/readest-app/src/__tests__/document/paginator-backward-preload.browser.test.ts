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

  const fireTouch = (el: Renderer, type: string) => {
    const touch = new Touch({ identifier: 1, target: el, screenX: 400, screenY: 300 });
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

  it('turns back onto the section before once it renders', async () => {
    const a = makeSection(pages('a', 6));
    const aSrc = a.load();
    // Hold a's iframe load: its view stays blank until released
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
          if (this.src === aSrc) void gate.then(() => onLoad.call(this, e));
          else onLoad.call(this, e);
        };
      }
      if (listener) add.call(this, type, listener, options);
    } as typeof add;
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
      release();
      await turn;
      await sleep(300);
      expect(el.primaryIndex).toBe(0);
      expect(el.page).toBe(el.pages - 1);
      expect(reasons).not.toContain('navigation');
    } finally {
      HTMLIFrameElement.prototype.addEventListener = add;
      release();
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
});
