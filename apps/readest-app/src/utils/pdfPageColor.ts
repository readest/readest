import { liftInvertedText } from './imageBackground';

type Box = { left: number; top: number; right: number; bottom: number };
type Pixels = { data: Uint8ClampedArray; width: number; height: number };
export type PDFPageColors = {
  // Changes with the styles that change how the page's colors show.
  key: string;
  // The page's color around a box, as shown on screen.
  colorAt: (box: Box) => string | null;
};

// Enough to find the paper between lines of small print.
const MAX_SAMPLE_SIZE = 800;

// A small copy of each page's bitmap, so a page is read back from the GPU once
// and not on every word. A page drawn again gets a new canvas.
const samples = new WeakMap<HTMLCanvasElement, Pixels>();
const getPixels = (canvas: HTMLCanvasElement): Pixels | null => {
  const sampled = samples.get(canvas);
  if (sampled) return sampled;
  if (!canvas.width || !canvas.height) return null;
  const scale = Math.min(1, MAX_SAMPLE_SIZE / Math.max(canvas.width, canvas.height));
  const copy = document.createElement('canvas');
  copy.width = Math.max(1, Math.round(canvas.width * scale));
  copy.height = Math.max(1, Math.round(canvas.height * scale));
  const ctx = copy.getContext('2d');
  if (!ctx) return null;
  // Smoothing would mix the ink into the paper.
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(canvas, 0, 0, copy.width, copy.height);
  const { data, width, height } = ctx.getImageData(0, 0, copy.width, copy.height);
  copy.width = copy.height = 0;
  const pixels = { data, width, height };
  samples.set(canvas, pixels);
  return pixels;
};

// The most common color in a box. Paper fills most of a line's box, while ink,
// and a table rule along its edge, are thin and smoothed into many shades.
const getPaperColor = ({ data, width, height }: Pixels, box: Box): number[] => {
  // The page can cover its outermost pixels only in part, so stay inside them.
  const clamp = (v: number, size: number) => Math.max(1, Math.min(size - 2, Math.round(v)));
  const x0 = clamp(box.left * width, width);
  const y0 = clamp(box.top * height, height);
  // A box narrower than a pixel here still reads one.
  const x1 = Math.max(x0, clamp(box.right * width - 1, width));
  const y1 = Math.max(y0, clamp(box.bottom * height - 1, height));
  // A few thousand pixels are enough, even for a whole page.
  const step = Math.max(1, Math.round(Math.sqrt(((x1 - x0 + 1) * (y1 - y0 + 1)) / 4000)));
  const bins = new Map<number, number[]>();
  let top = [0, 255, 255, 255];
  for (let y = y0; y <= y1; y += step)
    for (let x = x0; x <= x1; x += step) {
      // One pixel from each cell, at a spot of its own, so rules that repeat
      // with the cells can't take every sample.
      const spot = Math.imul(x * 65537 + y, 0x9e3779b1) >>> 0;
      const sx = Math.min(x1, x + ((spot >>> 24) % step));
      const sy = Math.min(y1, y + (((spot >>> 16) & 255) % step));
      const at = (sy * width + sx) * 4;
      const rgb = [data[at]!, data[at + 1]!, data[at + 2]!];
      const key = rgb.reduce((k, v) => (k << 4) | (v >> 4), 0);
      const bin = bins.get(key) ?? [0, 0, 0, 0];
      bin[0]!++;
      rgb.forEach((v, i) => (bin[i + 1]! += v));
      bins.set(key, bin);
      if (bin[0]! > top[0]!) top = bin;
    }
  return top[0] ? top.slice(1).map((v) => v / top[0]!) : top.slice(1);
};

// The reader styles the page canvas with CSS filters and a blend mode (see
// applyFixedlayoutStyles). WebKit's 2D context has no `filter`, so they are
// worked out here for the one color.
const applyFilter = (color: number[], filter: string): number[] => {
  let shown = color;
  if (filter.includes('invert(')) {
    // invert(100%) hue-rotate(180deg), then the lift of inverted text
    const [r, g, b] = color as [number, number, number];
    const luma = 0.213 * r + 0.715 * g + 0.072 * b;
    shown = shown.map((v) => {
      const inverted = Math.max(0, Math.min(255, v + 255 - 2 * luma));
      return filter.includes('url(') ? liftInvertedText(inverted / 255) * 255 : inverted;
    });
  }
  const contrast = Number(filter.match(/contrast\(([\d.]+)\)/)?.[1] ?? 1);
  return shown.map((v) => Math.max(0, Math.min(255, (v - 127.5) * contrast + 127.5)));
};

const toCSS = (color: ArrayLike<number>) =>
  `rgb(${[0, 1, 2].map((i) => Math.round(color[i]!)).join(', ')})`;

const blend = (color: string, mode: string, backdrop: string): string => {
  if (mode === 'normal') return color;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return color;
  ctx.fillStyle = backdrop;
  ctx.fillRect(0, 0, 1, 1);
  ctx.globalCompositeOperation = mode as GlobalCompositeOperation;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  return toCSS(ctx.getImageData(0, 0, 1, 1).data);
};

/**
 * The colors a PDF page shows, or null when the document is not a drawn PDF
 * page. A PDF page is a bitmap, and a book can print text on any color, so only
 * the bitmap tells what is behind a line.
 */
export const readPDFPageColors = (doc: Document): PDFPageColors | null => {
  const findCanvas = () => doc.querySelector<HTMLCanvasElement>('#canvas > canvas');
  const canvas = findCanvas();
  const view = doc.defaultView;
  // pdf.js marks its text layer; a book can have a #canvas of its own.
  if (!doc.querySelector('.textLayer[data-main-rotation]')) return null;
  if (!canvas?.parentElement || !view) return null;
  const { filter, mixBlendMode } = view.getComputedStyle(canvas);
  const backdrop = view.getComputedStyle(canvas.parentElement).backgroundColor;
  const blended = new Map<string, string>();
  return {
    key: [filter, mixBlendMode, backdrop].join('|'),
    // A zoom draws the page on a new canvas, and the cover is drawn again.
    colorAt: (box) => {
      const canvas = findCanvas();
      const pixels = canvas && getPixels(canvas);
      const page = canvas?.getBoundingClientRect();
      if (!pixels || !page?.width || !page.height) return null;
      const color = toCSS(
        applyFilter(
          getPaperColor(pixels, {
            left: (box.left - page.left) / page.width,
            top: (box.top - page.top) / page.height,
            right: (box.right - page.left) / page.width,
            bottom: (box.bottom - page.top) / page.height,
          }),
          filter,
        ),
      );
      const shown = blended.get(color) ?? blend(color, mixBlendMode, backdrop);
      blended.set(color, shown);
      return shown;
    },
  };
};
