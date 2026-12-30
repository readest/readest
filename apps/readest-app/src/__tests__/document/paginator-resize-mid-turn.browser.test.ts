import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';

// The page can change size while a turn animates: a panel opens or closes, or
// the device rotates, right after the turn.

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// `n` blocks, each on a page of its own, or on a spread
const makeSection = (name: string, n: number, style: string) => {
  const blocks = Array.from(
    { length: n },
    (_, i) => `<div${i ? ' style="break-before: column"' : ''}>${name}${i}</div>`,
  );
  const html = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><style>html, body { font: 16px/1.5 serif; ${style} }</style></head>
  <body>${blocks.join('')}</body>
</html>`;
  const src = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
  return { load: () => src, unload: () => {}, size: html.length };
};

type Case = {
  from: [number, number];
  to: [number, number];
  style?: string;
  attributes?: Record<string, string>;
  pages?: number;
  start?: number;
};

describe('paginator resized while a page turns (browser)', () => {
  const open: Renderer[] = [];

  beforeAll(async () => {
    await import('foliate-js/paginator.js');
  }, 30000);

  afterEach(() => {
    for (const el of open.splice(0)) {
      el.destroy();
      el.remove();
    }
  });

  const openAt = async ({ from, style = '', attributes = {}, pages = 8, start = 2 }: Case) => {
    const el = document.createElement('foliate-paginator') as Renderer;
    const [width, height] = from;
    Object.assign(el.style, { width: `${width}px`, height: `${height}px`, display: 'block' });
    document.body.append(el);
    open.push(el);
    el.open({
      sections: [makeSection('a', 3, style), makeSection('b', pages, style)],
    } as unknown as BookDoc);
    el.setAttribute('max-column-count', '1');
    for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
    await el.goTo({ index: 1 });
    await vi.waitFor(() => expect(el.getContents()).toHaveLength(2));
    for (let i = 0; i < start; i++) await el.next();
    await sleep(300);
    el.setAttribute('animated', '');
    return el;
  };

  const box = (el: Renderer) => el.shadowRoot!.querySelector('#container')!.getBoundingClientRect();
  // The blocks that start on the page
  const shown = (el: Renderer) => {
    const page = box(el);
    return el.getContents().flatMap(({ doc }) => {
      const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
      return [...doc.querySelectorAll('div')]
        .filter((node) => {
          const rect = node.getBoundingClientRect();
          const [x, y] = [frame.left + rect.left, frame.top + rect.top];
          return x >= page.left && x < page.right && y >= page.top && y < page.bottom;
        })
        .map((node) => node.textContent);
    });
  };
  // How far the page is from where one starts, in pages
  const off = (el: Renderer) => {
    const pages = Math.abs(el.containerPosition) / el.size;
    return Math.abs(pages - Math.round(pages));
  };

  // Turns, and changes the size `at` ms into the turn
  const turnAndResize = async (test: Case, turn: 'next' | 'prev', at: number) => {
    const el = await openAt(test);
    const start = test.start ?? 2;
    expect(shown(el)).toEqual([`b${start}`]);
    const reasons: string[] = [];
    el.addEventListener('relocate', (e) => reasons.push((e as CustomEvent).detail.reason));
    const turned = el[turn]();
    await sleep(at);
    const [width, height] = test.to;
    Object.assign(el.style, { width: `${width}px`, height: `${height}px` });
    await turned;
    await sleep(500);
    const name = `${turn}, ${at} ms`;
    expect.soft(shown(el), name).toEqual([`b${start + (turn === 'next' ? 1 : -1)}`]);
    expect.soft(off(el), name).toBeLessThan(0.01);
    // The host saves a place on a turn, not on a resize
    expect.soft(reasons, name).toContain('page');
  };

  it.each<[string, Case]>([
    ['narrower', { from: [800, 600], to: [500, 600] }],
    ['wider', { from: [500, 600], to: [800, 600] }],
    ['right to left', { from: [500, 600], to: [800, 600], style: 'direction: rtl;' }],
    [
      'in 2 columns',
      { from: [800, 600], to: [1300, 600], attributes: { 'max-column-count': '2' } },
    ],
    ['vertical', { from: [600, 800], to: [800, 600], style: 'writing-mode: vertical-rl;' }],
    ['in a long section', { from: [800, 600], to: [500, 600], pages: 40 }],
  ])('lands on the page it turns to: %s', async (_, test) => {
    await Promise.all(
      (['next', 'prev'] as const).flatMap((turn) =>
        [20, 120, 250].map((at) => turnAndResize(test, turn, at)),
      ),
    );
  });

  it('lands on the last page of the book when it gets wider', async () => {
    await turnAndResize({ from: [500, 600], to: [800, 600], start: 6 }, 'next', 120);
  });

  // One at a time: the snapshots are the document's
  it.each(['next', 'prev'] as const)('lands a slide on the page it turns to: %s', async (turn) => {
    const attributes = { 'turn-style': 'slide' };
    await turnAndResize({ from: [800, 600], to: [500, 600], attributes }, turn, 120);
    await turnAndResize({ from: [500, 600], to: [800, 600], attributes }, turn, 20);
  });

  const fireTouch = (el: Renderer, type: string, screenX: number) => {
    const touch = new Touch({ identifier: 1, target: el, screenX, clientX: screenX, screenY: 300 });
    el.dispatchEvent(
      new TouchEvent(type, {
        bubbles: true,
        cancelable: true,
        touches: type === 'touchend' ? [] : [touch],
        changedTouches: [touch],
      }),
    );
  };

  it.each([
    ['takes back a slide under the finger', 'dragged', 'b2'],
    ['lands a slide the finger let go of', 'released', 'b3'],
  ])('%s', async (_, when, page) => {
    const attributes = { 'turn-style': 'slide' };
    const el = await openAt({ from: [800, 600], to: [500, 600], attributes });
    const phases: string[] = [];
    el.addEventListener('layered-turn-state', (e) => phases.push((e as CustomEvent).detail.phase));
    fireTouch(el, 'touchstart', 780);
    for (let x = 740; x >= 180; x -= 40) {
      fireTouch(el, 'touchmove', x);
      await sleep(16);
    }
    expect(phases).toContain('covered');
    if (when === 'released') {
      fireTouch(el, 'touchend', 180);
      await sleep(30);
    }
    el.style.width = '500px';
    await sleep(700);
    if (when === 'dragged') fireTouch(el, 'touchend', 180);
    await sleep(700);
    expect(shown(el)).toEqual([page]);
    expect(off(el)).toBeLessThan(0.01);
    expect(phases.at(-1)).toBe('finished');
  });

  it('lets a turn go on when nothing changes', async () => {
    const el = await openAt({ from: [800, 600], to: [800, 600] });
    const turned = el.next();
    await sleep(60);
    el.setAttribute('margin-top', el.getAttribute('margin-top') ?? '48px');
    const view = el.shadowRoot!.querySelector('#container')!.children[0] as HTMLElement;
    expect(view.style.transform).not.toBe('');
    await turned;
    expect(shown(el)).toEqual(['b3']);
  });
});
