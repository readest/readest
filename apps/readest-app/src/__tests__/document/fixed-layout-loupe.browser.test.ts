import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { ViewSettings } from '@/types/book';
import type { Renderer } from '@/types/view';
import { applyFixedlayoutStyles } from '@/utils/style';

import 'foliate-js/fixed-layout.js';
import { Overlayer } from 'foliate-js/overlayer.js';

// Dragging a selection handle in a reflowable book shows a magnifier over the
// text under the finger. A PDF had none, though the reader replaces Android's
// handles there, and their magnifier with them (readest#9730).

const WIDTH = 300;
const HEIGHT = 400;
const CELL = 20;
const options = {
  isVertical: false,
  color: 'red',
  gap: 22,
  margin: 8,
  radius: 28,
  magnification: 1.1,
};

// Every cell of a page has its own color, and so has every page
const cellColor = (page: number, x: number, y: number) => [
  Math.floor(x / CELL) * 12,
  Math.floor(y / CELL) * 10,
  page * 60,
];

const paint = (doc: Document, page: number, scale: number, left = 0, top = 0, blue = 0) => {
  const canvas = doc.createElement('canvas');
  canvas.width = left ? 100 : WIDTH * scale;
  canvas.height = left ? 100 : HEIGHT * scale;
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(scale, 0, 0, scale, -left, -top);
  for (let x = 0; x < WIDTH; x += CELL)
    for (let y = 0; y < HEIGHT; y += CELL) {
      const [r, g, b] = cellColor(page, x, y);
      ctx.fillStyle = `rgb(${r} ${g} ${b! + blue})`;
      ctx.fillRect(x, y, CELL, CELL);
    }
  return canvas;
};

const pdfSection = (page: number) => ({
  linear: 'yes',
  load: async () => ({
    src: 'srcdoc',
    data: `<!doctype html><meta name="viewport" content="width=${WIDTH}, height=${HEIGHT}">
      <style>html, body { margin: 0 } canvas { display: block }</style><div id="canvas"></div>`,
    onZoom: async ({ doc, scale }: { doc: Document; scale: number }) =>
      doc.querySelector('#canvas')!.replaceChildren(paint(doc, page, scale)),
  }),
});

const epubSection = () => ({
  linear: 'yes',
  load: async () => ({
    src: 'srcdoc',
    data: `<!doctype html><meta name="viewport" content="width=${WIDTH * 2}, height=${HEIGHT * 2}">
      <style>html, body { margin: 0 } #word { position: absolute; left: 240px; top: 500px }</style>
      <span id="word">Rabbit</span>`,
  }),
});

const frames = (n = 4) =>
  new Promise<void>((resolve) => {
    const step = (left: number) => (left ? requestAnimationFrame(() => step(left - 1)) : resolve());
    step(n);
  });

let renderer: (Renderer & HTMLElement) | null = null;

afterEach(() => {
  renderer?.destroy();
  renderer?.remove();
  renderer = null;
});

const open = async (
  sections: unknown[],
  attrs: Record<string, string> = {},
  width = WIDTH,
  onCreateOverlayer?: (event: Event) => void,
) => {
  renderer = document.createElement('foliate-fxl') as Renderer & HTMLElement;
  Object.assign(renderer.style, {
    position: 'absolute',
    left: '10px',
    top: '20px',
    width: `${width}px`,
    height: `${HEIGHT}px`,
  });
  for (const [name, value] of Object.entries(attrs)) renderer.setAttribute(name, value);
  if (onCreateOverlayer) renderer.addEventListener('create-overlayer', onCreateOverlayer);
  document.body.append(renderer);
  renderer.open({
    dir: 'ltr',
    rendition: { spread: 'none' },
    sections,
  } as unknown as Parameters<Renderer['open']>[0]);
  await renderer.goTo({ index: 0 });
  await frames();
  return renderer;
};

const docOf = async (index: number) => {
  let doc: Document | undefined;
  await expect
    .poll(() => {
      doc = renderer!.getContents().find((c) => c.index === index)?.doc;
      return !!doc?.querySelector('#canvas canvas, #word');
    })
    .toBe(true);
  await frames();
  return doc!;
};

const rectOf = (doc: Document) => doc.defaultView!.frameElement!.getBoundingClientRect();
const loupeOf = (doc: Document) => doc.querySelector<HTMLElement>('html > div');

/** The color in the middle of the magnifier, next to its cursor. */
const shownColor = (doc: Document) => {
  const canvas = loupeOf(doc)!.querySelector('canvas')!;
  const { width, height } = canvas;
  const data = canvas.getContext('2d')!.getImageData(width / 2, height / 2, 1, 1).data;
  return Array.from(data).slice(0, 3);
};

/** The colors on screen at some points in window coordinates. */
const colorsAt = async (points: { x: number; y: number }[]) => {
  const base64 = await page.screenshot({ element: renderer!, save: false });
  const bitmap = await createImageBitmap(
    await (await fetch(`data:image/png;base64,${base64}`)).blob(),
  );
  const canvas = document.createElement('canvas');
  Object.assign(canvas, { width: bitmap.width, height: bitmap.height });
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0);
  const { left, top, width } = renderer!.getBoundingClientRect();
  const ratio = bitmap.width / width;
  return points.map(({ x, y }) =>
    Array.from(ctx.getImageData((x - left) * ratio, (y - top) * ratio, 1, 1).data.slice(0, 3)),
  );
};

describe('magnifier over a fixed-layout page (readest#9730)', () => {
  it.each([
    [{}, 0],
    [{ zoom: '2' }, 0],
    [{ flow: 'scrolled' }, 0],
  ])('shows the part of a PDF page under the handle (%o)', async (attrs, index) => {
    const view = await open([pdfSection(0), pdfSection(1)], attrs as Record<string, string>);
    const doc = await docOf(index);
    const frame = rectOf(doc);
    const zoom = frame.width / WIDTH;
    for (const [x, y] of [
      [130, 170],
      [90, 130],
    ] as const) {
      view.showLoupe?.(frame.left + x * zoom, frame.top + y * zoom, options);
      expect(loupeOf(doc), 'a magnifier').toBeTruthy();
      expect(shownColor(doc)).toEqual(cellColor(index, x, y));
    }
    expect(doc.querySelectorAll('html > div')).toHaveLength(1);
    view.hideLoupe?.();
    expect(loupeOf(doc)).toBeNull();
  });

  it('shows the sharper copy of what is on screen', async () => {
    const view = await open([pdfSection(0)]);
    const doc = await docOf(0);
    const detail = doc.createElement('div');
    detail.style.cssText = 'position: absolute; left: 100px; top: 100px';
    detail.append(paint(doc, 0, 1, 100, 100, 50));
    doc.querySelector('#canvas')!.append(detail);
    const frame = rectOf(doc);
    view.showLoupe?.(frame.left + 150, frame.top + 150, options);
    const [r, g] = cellColor(0, 150, 150);
    expect(shownColor(doc)).toEqual([r, g, 50]);
  });

  // The highlights lie over the page's document, and the magnifier in it
  it.each([
    ['a PDF page', pdfSection(0), {}],
    ['a PDF page zoomed in on', pdfSection(0), { zoom: '2' }],
    ['a scaled EPUB page', epubSection(), {}],
  ])('has no highlight over it, and keeps those around it (%s)', async (_, section, attrs) => {
    const green = [0, 255, 0];
    let overlayer: Overlayer | undefined;
    const view = await open([section], attrs as Record<string, string>, WIDTH, (event) => {
      const { doc, attach } = (event as CustomEvent).detail;
      overlayer = new Overlayer(doc);
      attach(overlayer);
      const highlight = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      for (const [name, value] of [
        ['width', '100%'],
        ['height', '100%'],
        ['fill', 'rgb(0 255 0)'],
      ] as const)
        highlight.setAttribute(name, value);
      overlayer.element.append(highlight);
    });
    const doc = await docOf(0);
    const host = view.getBoundingClientRect();
    for (const y of [300, 200]) {
      view.showLoupe?.(host.left + 150, host.top + y, options);
      await frames();
      const frame = rectOf(doc);
      const scale = frame.width / doc.defaultView!.innerWidth;
      const rect = loupeOf(doc)!.getBoundingClientRect();
      const left = frame.left + rect.left * scale;
      const right = frame.left + rect.right * scale;
      const middle = frame.top + ((rect.top + rect.bottom) / 2) * scale;
      const [before, first, last, after] = await colorsAt(
        [left - 6, left + 6, right - 6, right + 6].map((x) => ({ x, y: middle })),
      );
      expect([before, after], 'the highlight beside the magnifier').toEqual([green, green]);
      expect(first, 'the left end of the magnifier').not.toEqual(green);
      expect(last, 'the right end of the magnifier').not.toEqual(green);
      // A reference to an SVG clip path has all highlights drawn again on every
      // move: 40 frames a second on an iPhone, in a PDF at 200%
      expect(getComputedStyle(overlayer!.element).clipPath).toMatch(/^path\(/);
    }
    view.hideLoupe?.();
    expect(getComputedStyle(overlayer!.element).clipPath).toBe('none');
  });

  it('moves to the page the handle is dragged to', async () => {
    const view = await open([pdfSection(0), pdfSection(1)], { flow: 'scrolled' });
    const first = await docOf(0);
    const second = await docOf(1);
    view.showLoupe?.(rectOf(first).left + 130, rectOf(first).top + 170, options);
    view.showLoupe?.(rectOf(second).left + 130, rectOf(second).top + 70, options);
    expect(loupeOf(first)).toBeNull();
    expect(shownColor(second)).toEqual(cellColor(1, 130, 70));
  });

  it('stays on screen on a page wider than the screen', async () => {
    const view = await open([pdfSection(0)], { zoom: '2' });
    const doc = await docOf(0);
    const host = view.getBoundingClientRect();
    view.showLoupe?.(host.left + 5, host.top + 200, options);
    const left = rectOf(doc).left + loupeOf(doc)!.getBoundingClientRect().left;
    expect(left).toBeGreaterThanOrEqual(host.left + options.margin - 1);
  });

  it('takes the page colors of a theme', async () => {
    const view = await open([pdfSection(0)]);
    const doc = await docOf(0);
    applyFixedlayoutStyles(
      doc,
      { overrideColor: true, contrast: 120 } as ViewSettings,
      undefined,
      'PDF',
    );
    view.showLoupe?.(rectOf(doc).left + 150, rectOf(doc).top + 200, options);
    const look = (el: Element) => {
      const { filter, mixBlendMode } = getComputedStyle(el);
      const { backgroundColor } = getComputedStyle(el.parentElement!);
      return { filter, mixBlendMode, backgroundColor };
    };
    const page = look(doc.querySelector('#canvas canvas')!);
    expect(page.mixBlendMode).toBe('multiply');
    expect(look(loupeOf(doc)!.querySelector('canvas')!)).toEqual(page);
  });

  // The page of a fixed-layout EPUB is laid out at its own size and scaled
  it('shows the text of a scaled EPUB page at the size of a PDF', async () => {
    const view = await open([epubSection()]);
    const doc = await docOf(0);
    const frame = rectOf(doc);
    const scale = frame.width / (WIDTH * 2);
    expect(scale).toBeCloseTo(0.5);
    const middle = (el: Element) => {
      const { left, top, width, height } = el.getBoundingClientRect();
      return { x: left + width / 2, y: top + height / 2 };
    };
    const word = middle(doc.body.querySelector('#word')!);
    view.showLoupe?.(frame.left + word.x * scale, frame.top + word.y * scale, options);
    const loupe = loupeOf(doc)!;
    expect(loupe.getBoundingClientRect().height * scale).toBeCloseTo(options.radius * 2, 0);
    const shown = middle(loupe.querySelector('#word')!);
    const off = Math.hypot(shown.x - middle(loupe).x, shown.y - middle(loupe).y) * scale;
    expect(off, 'px between the word and the middle of the magnifier').toBeLessThan(5);
    const size = (el: Element) => el.getBoundingClientRect().width;
    expect(
      size(loupe.querySelector('#word')!) / size(doc.body.querySelector('#word')!),
    ).toBeCloseTo(options.magnification, 1);
  });
});
