import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';
import { NativePageTurn } from '@/app/reader/utils/nativePageTurn';

// Slide, Flip and Curl on phones and tablets: a native sheet turns, and the page under it
// moves once that has ended. The page can change size in between: a panel opens or closes,
// or the device rotates.

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const makeSection = (name: string, words: number, style: string) => {
  const text = Array.from({ length: words }, (_, i) => `${name}${i}`).join(' ');
  const html = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><style>html, body { font: 16px/1.5 serif; ${style} }</style></head>
  <body><p>${text}</p></body>
</html>`;
  const src = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
  return { load: () => src, unload: () => {}, size: html.length };
};

type Case = {
  from: number;
  to: number;
  style?: string;
  columns?: number;
  turn?: 'next' | 'prev';
  // The page of the second section to turn from; -1 is the last one of the first section
  start?: number;
};

describe('a native page turn while the page changes size (browser)', () => {
  const open: { el: Renderer; controller: NativePageTurn }[] = [];
  // Both are the turn's animation: when it has begun, and what ends it
  let animating: Promise<void>;
  let settle: () => void;

  beforeAll(async () => {
    await import('foliate-js/paginator.js');
  }, 30000);

  afterEach(() => {
    for (const { el, controller } of open.splice(0)) {
      controller.dispose();
      el.destroy();
      el.remove();
    }
  });

  const openAt = async ({ from, style = '', columns = 1, start = 0 }: Case) => {
    const el = document.createElement('foliate-paginator') as Renderer;
    Object.assign(el.style, { width: `${from}px`, height: '600px', display: 'block' });
    document.body.append(el);
    el.open({
      sections: ['a', 'b'].map((name) => makeSection(name, 1500, style)),
    } as unknown as BookDoc);
    el.setAttribute('max-column-count', String(columns));
    let begin: () => void;
    animating = new Promise((resolve) => {
      begin = resolve;
    });
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const controller = new NativePageTurn(
      {
        getHostElement: () => el,
        getContentRect: () => el.getBoundingClientRect(),
        capture: vi.fn(),
        navigate: (forward) => (forward ? el.next() : el.prev()),
      },
      {
        renderer: el,
        enabled: () => true,
        call: async ({ op }) => {
          if (op === 'animate') {
            begin();
            await settled;
          }
          return { touchTracked: true };
        },
      },
    );
    open.push({ el, controller });
    await el.goTo({ index: 1 });
    await vi.waitFor(() => expect(el.getContents()).toHaveLength(2));
    for (let i = 0; i < start; i++) await el.next();
    if (start < 0) await el.prev();
    await sleep(300);
    return { el, controller };
  };

  // The words that start on the page
  const shown = (el: Renderer) => {
    const page = el.shadowRoot!.querySelector('#container')!.getBoundingClientRect();
    return el.getContents().flatMap(({ doc }) => {
      const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
      const text = doc.querySelector('p')!.firstChild as Text;
      const range = doc.createRange();
      return [...text.data.matchAll(/\S+/g)]
        .filter(({ index }) => {
          range.setStart(text, index);
          range.setEnd(text, index + 1);
          const x = range.getBoundingClientRect().left + frame.left;
          return x >= page.left - 1 && x < page.right;
        })
        .map(([word]) => word);
    });
  };
  const off = (el: Renderer) => {
    const pages = Math.abs(el.containerPosition) / el.size;
    return Math.abs(pages - Math.round(pages));
  };
  // The word the page to turn to starts with
  const firstWordAfter = async (el: Renderer, turn: 'next' | 'prev') => {
    await el[turn]();
    const [word] = shown(el);
    await el[turn === 'next' ? 'prev' : 'next']();
    await sleep(200);
    return word;
  };

  it.each<[string, Case]>([
    ['wider', { from: 500, to: 800 }],
    ['narrower', { from: 800, to: 500 }],
    ['wider, further on', { from: 500, to: 800, start: 2 }],
    ['wider, backwards', { from: 500, to: 800, start: 2, turn: 'prev' }],
    ['wider, back into the chapter before', { from: 500, to: 800, turn: 'prev' }],
    ['wider, on into the next chapter', { from: 500, to: 800, start: -1 }],
    ['right to left', { from: 500, to: 800, style: 'direction: rtl;' }],
    ['in 2 columns', { from: 800, to: 1300, columns: 2 }],
  ])('shows the text the turn goes to: %s', async (_, test) => {
    const { turn = 'next', to } = test;
    const { el, controller } = await openAt(test);
    const goal = await firstWordAfter(el, turn);
    const turned = controller.turn(turn === 'next', false, 'slide');
    await animating;
    el.style.width = `${to}px`;
    await sleep(100);
    settle();
    await turned;
    await sleep(500);
    expect(shown(el)).toContain(goal);
    expect(off(el)).toBeLessThan(0.01);
  });

  // Which pages of a spread pair up depends on the page the reader is on
  it.each([
    ['back into the chapter before', 'prev', 0],
    ['on into the next chapter', 'next', -1],
  ] as const)('ends where a size change after the turn does: %s', async (_, turn, start) => {
    const wordsAt = async (when: 'during' | 'after') => {
      const { el, controller } = await openAt({ from: 1000, to: 1100, columns: 2, start });
      if (when === 'after') settle();
      const turned = controller.turn(turn === 'next', false, 'slide');
      await animating;
      if (when === 'after') await turned;
      el.style.width = '1100px';
      await sleep(100);
      settle();
      await turned;
      await sleep(400);
      return shown(el);
    };
    expect(await wordsAt('during')).toEqual(await wordsAt('after'));
  });

  // As when hiding the toolbar changes the margins, or the first font size of a new book
  it.each([
    ['the margins change', 'margin-top', '90px'],
    ['the gap changes', 'gap', '12%'],
    ['nothing changes', 'margin-top', '48px'],
  ])('turns one page when %s under a released finger', async (_, name, value) => {
    const { el, controller } = await openAt({ from: 500, to: 500, start: 2 });
    const goal = await firstWordAfter(el, 'next');
    await controller.beginDrag(true, false, 'slide');
    const ended = controller.endDrag(true);
    await animating;
    el.setAttribute(name, value);
    await sleep(100);
    settle();
    await ended;
    await sleep(500);
    expect(shown(el)).toContain(goal);
    expect(off(el)).toBeLessThan(0.01);
  });

  it('turns one page when the size stays the same', async () => {
    const { el, controller } = await openAt({ from: 500, to: 500 });
    const goal = await firstWordAfter(el, 'next');
    settle();
    await controller.turn(true, false, 'slide');
    await sleep(300);
    expect(shown(el)[0]).toBe(goal);
    // The next size change has no turn to make
    el.style.width = '800px';
    await sleep(500);
    expect(shown(el)).toContain(goal);
  });

  it('keeps its page when the size changes under the finger', async () => {
    const { el, controller } = await openAt({ from: 500, to: 800, start: 2 });
    const [word] = shown(el);
    await controller.beginDrag(true, false, 'slide');
    el.style.width = '800px';
    await sleep(100);
    settle();
    await controller.endDrag(true);
    await sleep(500);
    expect(shown(el)).toContain(word);
  });

  // As when hiding the toolbar gives the page more room
  it('still turns when only the height changes under the finger', async () => {
    const { el, controller } = await openAt({ from: 500, to: 500, start: 2 });
    const goal = await firstWordAfter(el, 'next');
    await controller.beginDrag(true, false, 'slide');
    el.style.height = '570px';
    await sleep(100);
    settle();
    await controller.endDrag(true);
    await sleep(500);
    expect(shown(el)).toContain(goal);
  });

  it('keeps its page when the size changes while the finger takes the turn back', async () => {
    const { el, controller } = await openAt({ from: 800, to: 500, start: 2 });
    const [word] = shown(el);
    await controller.beginDrag(true, false, 'slide');
    const ended = controller.endDrag(false);
    await animating;
    el.style.width = '500px';
    await sleep(100);
    settle();
    await ended;
    await sleep(500);
    expect(shown(el)).toContain(word);
  });
});
