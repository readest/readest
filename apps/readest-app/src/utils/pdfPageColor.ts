import { liftInvertedText } from './imageBackground';

export type Box = { left: number; top: number; right: number; bottom: number };
type Pixels = { data: Uint8ClampedArray; width: number; height: number };
export type PageColors = {
  // Changes with the styles that change how the page's colors show.
  key: string;
  // Called once per drawing, for a function that gives the colors to paint over
  // the page's own one to make a cover look like what is behind it, in order.
  getPatches: () => (cover: Box) => (Box & { color: string })[];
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

// The median color along a box's edge. Glyphs cross the edge of their line only
// here and there, so it is what they are printed on.
const getEdgeColor = ({ data, width, height }: Pixels, box: Box): number[] => {
  // The page can cover its outermost pixels only in part, so stay inside them.
  const clamp = (v: number, size: number) => Math.max(1, Math.min(size - 2, Math.round(v)));
  const x0 = clamp(box.left * width, width);
  const x1 = clamp(box.right * width - 1, width);
  const y0 = clamp(box.top * height, height);
  const y1 = clamp(box.bottom * height - 1, height);
  const channels: number[][] = [[], [], []];
  const read = (x: number, y: number) => {
    const at = (y * width + x) * 4;
    channels.forEach((values, i) => values.push(data[at + i]!));
  };
  for (let x = x0; x <= x1; x++) [y0, y1].forEach((y) => read(x, y));
  for (let y = y0; y <= y1; y++) [x0, x1].forEach((x) => read(x, y));
  return channels.map((values) => values.sort((a, b) => a - b)[values.length >> 1]!);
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
export const readPDFPageColors = (doc: Document): PageColors | null => {
  const findCanvas = () => doc.querySelector<HTMLCanvasElement>('#canvas > canvas');
  const canvas = findCanvas();
  const view = doc.defaultView;
  if (!canvas?.parentElement || !view) return null;
  const { filter, mixBlendMode } = view.getComputedStyle(canvas);
  const backdrop = view.getComputedStyle(canvas.parentElement).backgroundColor;
  const blended = new Map<string, string>();
  return {
    key: [filter, mixBlendMode, backdrop].join('|'),
    // A zoom draws the page on a new canvas, and the cover is drawn again.
    getPatches: () => (box) => {
      const canvas = findCanvas();
      const pixels = canvas && getPixels(canvas);
      const page = canvas?.getBoundingClientRect();
      if (!pixels || !page?.width || !page.height) return [];
      const color = toCSS(
        applyFilter(
          getEdgeColor(pixels, {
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
      return [{ ...box, color: shown }];
    },
  };
};
