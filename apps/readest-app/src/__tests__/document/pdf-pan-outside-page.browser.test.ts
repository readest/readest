/**
 * A mouse drag on a blank part of a zoomed PDF page pans it: the text layer's
 * pointer handler scrolls the renderer by hand (foliate-js/pdf.js). The page is
 * drawn a frame behind the pointer, so a quick drag that starts near the page's
 * edge can put the pointer past it for a moment. Leaving the text layer ended
 * the pan mid-drag (#7009). And the scroll offset was worked out from where the
 * drag started, so a drag past the top of the document had to come all the way
 * back before the page moved again.
 *
 * Real mouse input (CDP) is needed: the browser decides which element a moving
 * pointer is over, and a pointer can only be captured while a button is down.
 */

/// <reference types="@vitest/browser-playwright" />
import { describe, it, expect, afterEach } from 'vitest';
import { cdp } from 'vitest/browser';
import { setupPanningEvents } from 'foliate-js/pdf.js';

let scroller: HTMLElement | null = null;

const PAGE = `<!doctype html><html style="touch-action:none"><body style="margin:0">
  <div class="textLayer" style="width:600px;height:600px"></div>
</body></html>`;

// A 200px view onto a 600px page with a 100px gap above it, like the gap
// between pages in scrolled mode.
const mountPage = async (size = '200px') => {
  scroller = document.createElement('div');
  Object.assign(scroller.style, {
    position: 'fixed',
    left: '100px',
    top: '300px',
    overflow: 'auto',
    width: size,
    height: size,
  });
  const iframe = document.createElement('iframe');
  Object.assign(iframe.style, {
    display: 'block',
    width: '600px',
    height: '600px',
    border: '0',
    marginTop: '100px',
  });
  const loaded = new Promise((resolve) => iframe.addEventListener('load', resolve, { once: true }));
  iframe.srcdoc = PAGE;
  scroller.append(iframe);
  document.body.append(scroller);
  await loaded;
  setupPanningEvents(iframe.contentDocument!);
  return iframe;
};

// CDP takes coordinates in the top-level page, and the test runs in a frame.
const toTop = (x: number, y: number) => {
  let left = x;
  let top = y;
  for (let w: Window = window; w !== w.parent; w = w.parent) {
    const rect = w.frameElement!.getBoundingClientRect();
    const scale = rect.width / (w.frameElement as HTMLElement).offsetWidth || 1;
    left = rect.left + left * scale;
    top = rect.top + top * scale;
  }
  return { x: left, y: top };
};

const mouse = async (
  type: 'mouseMoved' | 'mousePressed' | 'mouseReleased',
  x: number,
  y: number,
  buttons = 1,
  button: 'left' | 'middle' | 'right' = 'left',
) => {
  const at = toTop(x, y);
  await cdp().send('Input.dispatchMouseEvent', {
    type,
    x: at.x,
    y: at.y,
    button,
    buttons,
    clickCount: type === 'mouseMoved' ? 0 : 1,
  });
};

const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...points: [number, number][]) =>
  cdp().send('Input.dispatchTouchEvent', {
    type,
    touchPoints: points.map(([x, y], id) => ({ ...toTop(x, y), id })),
  });

afterEach(() => {
  scroller?.remove();
  scroller = null;
});

describe('pdf page panning past the page edge (#7009)', () => {
  it('keeps panning when the pointer runs past the edge of the page', async () => {
    await mountPage();
    scroller!.scrollTop = 100;
    // The page's top edge is at the top of the view; press just below it and
    // move up past it in one step, as a quick drag does.
    await mouse('mouseMoved', 200, 310, 0);
    await mouse('mousePressed', 200, 310);
    await mouse('mouseMoved', 200, 280);
    await mouse('mouseMoved', 200, 240);
    await mouse('mouseReleased', 200, 240, 0);
    expect(scroller!.scrollTop).toBe(170);
  });

  it('pans back as soon as a drag past the top of the document turns', async () => {
    await mountPage();
    await mouse('mouseMoved', 200, 450, 0);
    await mouse('mousePressed', 200, 450);
    await mouse('mouseMoved', 200, 490);
    await mouse('mouseMoved', 200, 470);
    await mouse('mouseReleased', 200, 470, 0);
    expect(scroller!.scrollTop).toBe(20);
  });
});

// A finger is the browser's to scroll, and more of them the renderer's. Moving
// the page here too took it twice as far, or along with each finger of a pinch
// in turn.
describe('pdf page panning by touch', () => {
  it.each([1, 2])('leaves the page to the browser and the renderer, fingers: %i', async (n) => {
    await mountPage();
    scroller!.scrollTop = 200;
    const at = (y: number) => [180, 220].slice(0, n).map((x): [number, number] => [x, y]);
    await touch('touchStart', ...at(440));
    await touch('touchMove', ...at(410));
    await touch('touchMove', ...at(390));
    await touch('touchEnd');
    expect(scroller!.scrollTop).toBe(200);
  });
});

// The reader turns the page on a click near its side. A drag let go within half
// a second was one, so panning a zoomed page quickly could turn it as well.
describe('pdf page panning and clicks', () => {
  const countClicks = (doc: Document) => {
    const clicks = { count: 0 };
    doc.addEventListener('click', () => clicks.count++);
    return clicks;
  };
  const drag = async (...ys: number[]) => {
    await mouse('mouseMoved', 200, ys[0]!, 0);
    await mouse('mousePressed', 200, ys[0]!);
    for (const y of ys.slice(1)) await mouse('mouseMoved', 200, y);
    await mouse('mouseReleased', 200, ys.at(-1)!, 0);
  };

  it.each([
    ['ends away from where it began', [450, 430, 410]],
    ['comes back to where it began', [450, 410, 450]],
  ])('takes no click from a pan that %s', async (_, ys) => {
    const clicks = countClicks((await mountPage()).contentDocument!);
    await drag(...ys);
    expect(clicks.count).toBe(0);
    // The next press is a click again.
    await drag(450);
    expect(clicks.count).toBe(1);
  });

  // Only the left button sends a click, and links are in a layer of their own.
  describe.each([
    ['left', 1],
    ['right', 2],
    ['middle', 4],
  ] as const)('after a pan with the %s button', (name, held) => {
    const pan = async () => {
      const doc = (await mountPage()).contentDocument!;
      const clicks = countClicks(doc);
      await mouse('mouseMoved', 200, 450, 0);
      await mouse('mousePressed', 200, 450, held, name);
      await mouse('mouseMoved', 200, 430, held, name);
      await mouse('mouseMoved', 200, 410, held, name);
      await mouse('mouseReleased', 200, 410, 0, name);
      expect(scroller!.scrollTop).toBe(40);
      const link = doc.createElement('a');
      link.href = '#elsewhere';
      link.style.cssText = 'position:absolute;inset:0';
      doc.body.append(link);
      return { link, clicks };
    };

    it('leaves a click on a link alone', async () => {
      const { clicks } = await pan();
      await drag(410);
      expect(clicks.count).toBe(1);
    });

    it('leaves a link opened by key alone', async () => {
      const { link, clicks } = await pan();
      // What a browser sends for Enter on a link: a click without a press
      link.click();
      expect(clicks.count).toBe(1);
    });
  });

  it('still takes a click from a press that barely moves', async () => {
    const clicks = countClicks((await mountPage()).contentDocument!);
    await drag(450, 448, 447);
    expect(clicks.count).toBe(1);
  });

  it('leaves the click of a page with nothing to pan', async () => {
    const clicks = countClicks((await mountPage('700px')).contentDocument!);
    await drag(450, 430, 410);
    expect(clicks.count).toBe(1);
  });
});
