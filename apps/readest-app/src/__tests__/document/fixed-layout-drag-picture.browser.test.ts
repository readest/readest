/**
 * A mouse drag moves a zoomed PDF page, but did nothing on a comic page: the
 * browser dragged the picture itself (reported on Discord). Real mouse input
 * (CDP) is needed, as a pointer can only be captured while a button is down.
 */

/// <reference types="@vitest/browser-playwright" />
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cdp } from 'vitest/browser';

import 'foliate-js/fixed-layout.js';

type Renderer = HTMLElement & {
  open(book: unknown): void;
  goToSpread(index: number, side: string): Promise<void>;
  destroy(): void;
};

const PICTURE = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="1000"><rect width="600" height="1000" fill="teal"/></svg>',
)}`;
const TEXT = '<p style="position:absolute;left:200px;top:180px;margin:0;font-size:200px">Text</p>';
const DRAWING =
  '<svg style="position:absolute;left:0;top:0" width="600" height="1000"><rect width="600" height="1000" fill="teal"/></svg>';

let renderer: Renderer | null = null;

afterEach(() => {
  renderer?.destroy();
  renderer?.remove();
  renderer = null;
});

// A strip that scrolls, or is on its way to a page, takes no press. That can last
// longer on a busy machine.
const takesPresses = (minTop = 0) =>
  vi.waitFor(
    () => {
      expect(renderer!.scrollTop).toBeGreaterThanOrEqual(minTop);
      const page = renderer!.shadowRoot!.querySelector('iframe')!;
      expect(getComputedStyle(page).pointerEvents).toBe('auto');
    },
    { timeout: 4000 },
  );

const mount = async (attributes: Record<string, string>, extra = '') => {
  renderer = document.createElement('foliate-fxl') as Renderer;
  Object.assign(renderer.style, {
    position: 'fixed',
    left: '40px',
    top: '30px',
    width: '300px',
    height: '500px',
  });
  for (const [name, value] of Object.entries(attributes)) renderer.setAttribute(name, value);
  document.body.append(renderer);
  // The page foliate-js makes of a comic's picture
  const data = `<!DOCTYPE html><html><head></head><body style="margin: 0"><img src='${PICTURE}'>${extra}</body></html>`;
  renderer.open({
    dir: 'ltr',
    rendition: { viewport: { width: 600, height: 1000 }, spread: 'none' },
    sections: Array.from({ length: 3 }, () => ({
      load: async () => ({ src: 'srcdoc', data }),
      linear: 'yes',
    })),
  });
  if (!attributes['flow']) await renderer.goToSpread(0, 'left');
  await new Promise((resolve) => setTimeout(resolve, 300));
  const doc = renderer.shadowRoot!.querySelector('iframe')!.contentDocument!;
  const clicks: Event[] = [];
  doc.addEventListener('click', (e) => clicks.push(e));
  renderer.scrollTo(100, 200);
  await new Promise((resolve) => setTimeout(resolve, 300));
  await takesPresses();
  return { doc, clicks };
};

// CDP takes coordinates in the top-level page, and the test runs in a frame.
const mouse = (type: string, x: number, y: number, buttons = 1) => {
  for (let w: Window = window; w !== w.parent; w = w.parent) {
    const frame = w.frameElement as HTMLElement;
    const rect = frame.getBoundingClientRect();
    const scale = rect.width / frame.offsetWidth || 1;
    x = rect.left + x * scale;
    y = rect.top + y * scale;
  }
  const clickCount = type === 'mouseMoved' ? 0 : 1;
  return cdp().send(
    'Input.dispatchMouseEvent' as never,
    {
      ...{ type, x, y, button: 'left', buttons, clickCount },
    } as never,
  );
};

const drag = async (...points: [number, number][]) => {
  await mouse('mouseMoved', ...points[0]!, 0);
  await mouse('mousePressed', ...points[0]!);
  for (const point of points.slice(1)) await mouse('mouseMoved', ...point);
  await mouse('mouseReleased', ...points.at(-1)!, 0);
};

const position = () => [renderer!.scrollLeft, renderer!.scrollTop].map(Math.round);

const ZOOMED = { 'scale-factor': '200' };

describe('dragging a zoomed picture with the mouse', () => {
  it.each([
    ['a paginated page', {}],
    ['a scrolled page', { flow: 'scrolled' }],
  ])('moves %s along, and takes no click', async (_, flow) => {
    const { clicks } = await mount({ ...ZOOMED, ...flow });
    expect(position()).toEqual([100, 200]);
    await drag([200, 300], [190, 280], [170, 230]);
    expect(position()).toEqual([130, 270]);
    expect(clicks).toHaveLength(0);
  });

  it('still takes a click from a press that barely moves', async () => {
    const { clicks } = await mount(ZOOMED);
    await drag([200, 300], [198, 299]);
    expect(clicks).toHaveLength(1);
  });

  it('follows no link the drag began on', async () => {
    const { doc, clicks } = await mount(ZOOMED);
    const link = doc.createElement('a');
    link.href = '#elsewhere';
    doc.body.append(link);
    link.append(doc.querySelector('img')!);
    await drag([200, 300], [170, 230]);
    expect(position()).toEqual([130, 270]);
    expect(clicks).toHaveLength(0);
    expect(doc.location.hash).toBe('');
  });

  it('keeps to the vertical while horizontal panning is locked', async () => {
    await mount({ ...ZOOMED, 'lock-pan-x': '' });
    await drag([200, 300], [170, 230]);
    expect(position()).toEqual([100, 270]);
  });

  it('leaves text on the page to select', async () => {
    const { doc } = await mount(ZOOMED, TEXT);
    await drag([200, 100], [170, 60]);
    expect(doc.getSelection()!.toString()).not.toBe('');
    expect(position()).toEqual([100, 200]);
  });

  it('neither moves a fitted page nor takes a click there', async () => {
    const { clicks } = await mount({});
    await drag([200, 300], [170, 230]);
    expect(position()).toEqual([0, 0]);
    expect(clicks).toHaveLength(0);
  });

  // Once WebKit has dragged a picture itself, it sends no `pointerdown` for the
  // next press, so a drag before zooming in would stop those after it.
  it.each([
    ['zoomed', '200'],
    ['fitted', '100'],
  ])('keeps the browser from dragging the picture of a %s page', async (_, zoom) => {
    const { doc } = await mount({ 'scale-factor': zoom });
    await mouse('mouseMoved', 200, 300, 0);
    await mouse('mousePressed', 200, 300);
    const start = new DragEvent('dragstart', { bubbles: true, cancelable: true });
    doc.querySelector('img')!.dispatchEvent(start);
    await mouse('mouseReleased', 200, 300, 0);
    expect(start.defaultPrevented).toBe(true);
  });

  // A menu can take the release, as one opened by Ctrl and a click does on macOS.
  // Chromium then ends the drag itself, so the move after it is made up here.
  it('lets go once the button is up, though the page saw no release', async () => {
    const { doc } = await mount(ZOOMED);
    let pointerId = 0;
    doc.addEventListener('pointerdown', (e) => (pointerId = e.pointerId));
    await mouse('mouseMoved', 200, 300, 0);
    await mouse('mousePressed', 200, 300);
    await mouse('mouseMoved', 190, 280);
    expect(position()).toEqual([110, 220]);
    const at = { screenX: 0, screenY: 0, buttons: 0, pointerId, pointerType: 'mouse' };
    doc
      .querySelector('img')!
      .dispatchEvent(new PointerEvent('pointermove', { ...at, bubbles: true }));
    expect(position()).toEqual([110, 220]);
    await mouse('mouseMoved', 170, 230);
    expect(position()).toEqual([110, 220]);
    await mouse('mouseReleased', 170, 230, 0);
  });

  it('clears the selected text on a click on a drawing', async () => {
    const { doc } = await mount(ZOOMED, `${DRAWING}${TEXT}`);
    doc.getSelection()!.selectAllChildren(doc.querySelector('p')!);
    expect(doc.getSelection()!.toString()).toBe('Text');
    await drag([200, 400]);
    expect(doc.getSelection()!.toString()).toBe('');
  });

  it('leaves a picture that can be dragged by itself to the book', async () => {
    const { doc } = await mount(ZOOMED);
    const img = doc.querySelector('img')!;
    img.draggable = true;
    await mouse('mouseMoved', 200, 300, 0);
    await mouse('mousePressed', 200, 300);
    const start = new DragEvent('dragstart', { bubbles: true, cancelable: true });
    img.dispatchEvent(start);
    await mouse('mouseReleased', 200, 300, 0);
    expect(start.defaultPrevented).toBe(false);
  });

  it('leaves a picture whose press the book has taken to the book', async () => {
    const { doc } = await mount(ZOOMED);
    const img = doc.querySelector('img')!;
    for (const type of ['pointerdown', 'dragstart'])
      img.addEventListener(type, (e) => e.preventDefault());
    await drag([200, 300], [190, 280], [170, 230]);
    expect(position()).toEqual([100, 200]);
  });

  it('settles on a page of Fit Page once let go, not while it is held', async () => {
    await mount({ flow: 'scrolled', 'scroll-zoom': 'fit-page' });
    const rest = () => new Promise((resolve) => setTimeout(resolve, 700));
    // The page rests a little below the start of the strip
    renderer!.scrollTo(0, 0);
    await takesPresses(1);
    const [, start] = position();
    await mouse('mouseMoved', 180, 300, 0);
    await mouse('mousePressed', 180, 300);
    await mouse('mouseMoved', 180, 250);
    await mouse('mouseMoved', 180, 200);
    await rest();
    expect(position()[1]).toBe(start! + 100);
    await mouse('mouseReleased', 180, 200, 0);
    await rest();
    expect(position()[1]).toBe(start);
  });
});
