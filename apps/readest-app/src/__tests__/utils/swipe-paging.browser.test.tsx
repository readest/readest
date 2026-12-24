// With real touches and layout: in e-ink mode a swipe turns a page of what it would scroll.
import { cleanup, render } from '@testing-library/react';
import { Virtuoso } from 'react-virtuoso';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cdp, page } from 'vitest/browser';
import { setSwipePaging } from '@/utils/swipePaging';

type Point = { x: number; y: number };

// The page runs in a frame of the test runner's, which may be scaled.
const toTop = ({ x, y }: Point) => {
  for (let w: Window = window; w !== w.parent; w = w.parent) {
    const rect = w.frameElement!.getBoundingClientRect();
    const scale = rect.width / (w.frameElement as HTMLElement).offsetWidth || 1;
    x = rect.left + x * scale;
    y = rect.top + y * scale;
  }
  return { x, y };
};
const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: Point) =>
  cdp().send('Input.dispatchTouchEvent', { type, touchPoints: at ? [toTop(at)] : [] });
const settle = () => new Promise((r) => setTimeout(r, 60));

/** Swipes from the middle of `el`, and calls `beforeLift` with the finger still down. */
const swipe = async (
  el: Element,
  { dx = 0, dy = 0, onDown = async () => {} },
  beforeLift: () => void = () => {},
) => {
  const box = el.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  await touch('touchStart', { x, y });
  await onDown();
  for (let i = 1; i <= 5; i++)
    await touch('touchMove', { x: x + (dx * i) / 5, y: y + (dy * i) / 5 });
  await settle();
  beforeLift();
  await touch('touchEnd');
  await settle();
};

const show = (html: string) => {
  document.body.innerHTML = html;
  return document.querySelector<HTMLElement>('#scroller')!;
};
const rows = (count: number, height = 50) =>
  Array.from({ length: count }, (_, i) => `<div style="height:${height}px">${i}</div>`).join('');
const list = (content = rows(40), style = '') =>
  show(`<div id="scroller" style="height:330px;overflow-y:auto;${style}">${content}</div>`);

beforeEach(async () => {
  await page.viewport(500, 700);
  document.body.style.margin = '0';
  setSwipePaging(true);
});
afterEach(() => {
  cleanup();
  setSwipePaging(false);
  document.body.innerHTML = '';
});

describe('swipe paging', () => {
  it('turns the page when the finger lifts, the row the edge cut whole on the next', async () => {
    const scroller = list();
    await swipe(scroller, { dy: -100 }, () => expect(scroller.scrollTop).toBe(0));
    expect(scroller.scrollTop).toBe(300);
    await swipe(scroller, { dy: -100 });
    expect(scroller.scrollTop).toBe(600);
    await swipe(scroller, { dy: 100 }, () => expect(scroller.scrollTop).toBe(600));
    expect(scroller.scrollTop).toBe(270);
    await swipe(scroller, { dy: 100 });
    expect(scroller.scrollTop).toBe(0);
  });

  /** Sends what the browser does of a finger on `el`, and returns whether it was cancelled. */
  const send = (el: Element, type: string, screenY: number, fingers = 1) => {
    const touches = Array.from(
      { length: fingers },
      (_, identifier) => new Touch({ identifier, target: el, screenX: 50, screenY }),
    );
    const event = new TouchEvent(type, {
      bubbles: true,
      cancelable: true,
      touches: type === 'touchend' ? [] : touches,
      changedTouches: touches,
    });
    el.dispatchEvent(event);
    return event.defaultPrevented;
  };

  it('takes the first move Android sends, 8px on', () => {
    const scroller = list();
    send(scroller, 'touchstart', 200);
    // else it scrolls, and no later move can stop that
    expect(send(scroller, 'touchmove', 192)).toBe(true);
    send(scroller, 'touchend', 100);
    expect(scroller.scrollTop).toBe(300);
  });

  it('turns only the part of a list that its panel shows', async () => {
    list(`<div id="inner" style="height:500px;overflow-y:auto">${rows(40)}</div>${rows(4)}`);
    const inner = document.querySelector('#inner')!;
    const outer = inner.parentElement!;
    await swipe(outer, { dy: -100 });
    // the row that the panel, 330px high, cut
    expect([inner.scrollTop, outer.scrollTop]).toEqual([300, 0]);
    await swipe(outer, { dy: 100 });
    expect([inner.scrollTop, outer.scrollTop]).toEqual([0, 0]);
  });

  it('turns a whole page of a dialog, which no panel around it cuts off', async () => {
    const dialog = `<div id="scroller" style="position:fixed;inset:0;height:330px;overflow-y:auto">${rows(40)}</div>`;
    const scroller = show(`<div style="height:100px;overflow:hidden">${dialog}</div>`);
    await swipe(scroller, { dy: -100 });
    expect(scroller.scrollTop).toBe(300);
  });

  it('leaves a pinch alone whose second finger, on another page, shows in a move', () => {
    const scroller = list();
    send(scroller, 'touchstart', 200);
    send(scroller, 'touchmove', 180);
    send(scroller, 'touchmove', 150, 2);
    send(scroller, 'touchend', 100);
    expect(scroller.scrollTop).toBe(0);
  });

  it('stays when the finger comes back', async () => {
    const scroller = list();
    const { left, top } = scroller.getBoundingClientRect();
    await touch('touchStart', { x: left + 50, y: top + 200 });
    for (const y of [150, 100, 150, 198]) await touch('touchMove', { x: left + 50, y: top + y });
    await touch('touchEnd');
    await settle();
    expect(scroller.scrollTop).toBe(0);
  });

  it('keeps rows out from under a sticky header and footer', async () => {
    const bar = (edge: string) =>
      `<div style="position:sticky;${edge}:0;height:40px;background:#fff"></div>`;
    const scroller = list(
      `<div style="height:30px"></div>${bar('top')}${rows(40)}${bar('bottom')}`,
    );
    await swipe(scroller, { dy: -100 });
    // the footer cut the row at 270px, which now starts below the header
    const row = scroller.children[2 + 4]!;
    expect(row.textContent).toBe('4');
    expect(row.getBoundingClientRect().top - scroller.getBoundingClientRect().top).toBe(40);
  });

  it('reaches the end though a header sticks on the way', async () => {
    const header = `<div style="position:sticky;top:0;height:40px;background:#fff"></div>`;
    const scroller = list(`<div style="height:30px"></div>${header}${rows(9)}`);
    await swipe(scroller, { dy: -100 });
    expect(scroller.scrollTop).toBe(scroller.scrollHeight - scroller.clientHeight);
  });

  it('turns a virtual list by whole rows', async () => {
    const { container } = render(
      <Virtuoso
        style={{ height: 330 }}
        totalCount={200}
        itemContent={(i) => <div style={{ height: 50 }}>{i}</div>}
      />,
    );
    const scroller = container.querySelector('[data-virtuoso-scroller]')!;
    await settle();
    await swipe(scroller, { dy: -100 });
    expect(scroller.scrollTop).toBe(300);
    await swipe(scroller, { dy: -100 });
    expect(scroller.scrollTop).toBe(600);
  });

  it('repeats a line of a long text', async () => {
    const scroller = list(`<p style="margin:0;height:3000px;line-height:24px">text</p>`);
    await swipe(scroller, { dy: -100 });
    expect(scroller.scrollTop).toBe(330 - 32);
    await swipe(scroller, { dy: 100 });
    expect(scroller.scrollTop).toBe(0);
  });

  it('turns the page of the scroller around one that is at its end', async () => {
    const inner = `<div id="inner" style="height:200px;overflow-y:auto">${rows(8)}</div>`;
    const scroller = list(inner + rows(40));
    const el = document.querySelector('#inner')!;
    await swipe(el, { dy: -100 });
    expect([el.scrollTop, scroller.scrollTop]).toEqual([200, 0]);
    await swipe(el, { dy: -100 });
    expect([el.scrollTop, scroller.scrollTop]).toEqual([200, 300]);
  });

  it('leaves alone a sideways swipe and what takes over the touch', async () => {
    const scroller = list(
      `<div id="row" style="height:100px;overflow-x:auto"><div style="width:2000px">row</div></div>
       <div id="handle" style="height:100px;touch-action:none">handle</div>
       <div id="drag" style="height:100px">drag</div>${rows(40)}`,
    );
    const row = document.querySelector('#row')!;
    await swipe(row, { dx: -100 });
    expect(row.scrollLeft).toBeGreaterThan(50);
    await swipe(document.querySelector('#handle')!, { dy: -60 });
    const drag = document.querySelector('#drag')!;
    drag.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
    await swipe(drag, { dy: -60 });
    expect(scroller.scrollTop).toBe(0);
  });

  it('leaves alone what a long press started, but not a finger slow to move', async () => {
    const scroller = list();
    const rest = async () => void (await new Promise((r) => setTimeout(r, 600)));
    await swipe(scroller, { dy: -100, onDown: rest });
    expect(scroller.scrollTop).toBe(300);
    const cancelled: boolean[] = [];
    const log = (e: Event) => cancelled.push(e.defaultPrevented);
    window.addEventListener('touchmove', log);
    // As Android and Lite do; the test's browser has no long press.
    const hold = async () =>
      void scroller.dispatchEvent(new PointerEvent('contextmenu', { bubbles: true }));
    await swipe(scroller, { dy: -100, onDown: hold });
    window.removeEventListener('touchmove', log);
    expect(cancelled).toContain(false);
    expect(cancelled).not.toContain(true);
  });

  it('follows the finger again once off', async () => {
    const scroller = list();
    setSwipePaging(false);
    await swipe(scroller, { dy: -100 }, () => expect(scroller.scrollTop).toBeGreaterThan(50));
  });
});
