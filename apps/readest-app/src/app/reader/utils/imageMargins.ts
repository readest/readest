// Read narrow strips at native resolution. Downsampling can hide a single
// punctuation mark, and a second full-size bitmap is costly on long pages.
const STRIP = 32;
const STROKE = 4;

const hasTone = (strip: ImageData, index: number, preview: boolean) => {
  const { data: pixels, width: w, height: h } = strip;
  const k = 4 * index;
  const sum = pixels[k]! + pixels[k + 1]! + pixels[k + 2]!;
  if (sum < 3 * 240) return true;
  if (preview ? sum === 765 : sum > 3 * 245) return false;

  // Very pale strokes stand out against white paper. A scanner shadow
  // along the edge can run for hundreds of pixels without that contrast.
  const x = index % w;
  const y = Math.floor(index / w);
  let white = 0;
  for (let row = Math.max(0, y - 1); row <= Math.min(h - 1, y + 1); row++) {
    for (let col = Math.max(0, x - 1); col <= Math.min(w - 1, x + 1); col++) {
      const p = 4 * (row * w + col);
      if (pixels[p]! + pixels[p + 1]! + pixels[p + 2]! === 3 * 255 && ++white >= 3) return true;
    }
  }
  return false;
};

const darkestChannel = (pixels: Uint8ClampedArray, index: number) => {
  const k = 4 * index;
  return Math.min(pixels[k]!, pixels[k + 1]!, pixels[k + 2]!);
};

// JPEG compression can fade half a period into the paper. Check the
// contrast of the whole 2×2 dot against each bordering pair of pixels.
const isPaleDot = (strip: ImageData, x: number, y: number, preview: boolean) => {
  const { data: pixels, width: w, height: h } = strip;
  if (x < 0 || y < 0 || x + 1 >= w || y + 1 >= h) return false;
  const tone = (col: number, row: number) => darkestChannel(pixels, row * w + col);
  const tl = tone(x, y);
  const tr = tone(x + 1, y);
  const bl = tone(x, y + 1);
  const br = tone(x + 1, y + 1);
  if (Math.max(tl, tr, bl, br) > (preview ? 254 : 245)) return false;

  const edge = (a: number, b: number, inside: number) => {
    const paper = (a + b) / 2;
    return paper > 245 && (preview ? paper > inside : paper - inside >= 8);
  };
  return (
    (x === 0 || edge(tone(x - 1, y), tone(x - 1, y + 1), (tl + bl) / 2)) &&
    (x + 2 === w || edge(tone(x + 2, y), tone(x + 2, y + 1), (tr + br) / 2)) &&
    (y === 0 || edge(tone(x, y - 1), tone(x + 1, y - 1), (tl + tr) / 2)) &&
    (y + 2 === h || edge(tone(x, y + 2), tone(x + 1, y + 2), (bl + br) / 2))
  );
};

// Follow touching pixels, including diagonals.
const isJpegStroke = (strip: ImageData, start: number, preview: boolean) => {
  const { data: pixels, width: w, height: h } = strip;
  const group = [start];
  let darkest = 255;
  let left = w;
  let right = 0;
  let top = h;
  let bottom = 0;
  for (const index of group) {
    darkest = Math.min(darkest, darkestChannel(pixels, index));
    if (darkest < 208) return true;
    const x = index % w;
    const y = Math.floor(index / w);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
    if (right - left + 1 >= STROKE || bottom - top + 1 >= STROKE) return true;
    for (let row = Math.max(0, y - 1); row <= Math.min(h - 1, y + 1); row++) {
      for (let col = Math.max(0, x - 1); col <= Math.min(w - 1, x + 1); col++) {
        const next = row * w + col;
        if (hasTone(strip, next, preview) && !group.includes(next)) group.push(next);
      }
    }
  }

  if (group.length < 2) return false;
  if (darkest > 224) {
    // Try only 2×2 squares containing the entire group.
    for (let y = bottom - 1; y <= top; y++) {
      for (let x = right - 1; x <= left; x++) {
        if (isPaleDot(strip, x, y, preview)) return true;
      }
    }
    return false;
  }

  // Ignore the lighter halo around a dark JPEG speck.
  let core = 0;
  for (const index of group) {
    if (darkestChannel(pixels, index) - darkest < 16) core++;
  }
  return core >= 3;
};

// A preview may contain very pale type on clean paper. Native JPEG scans
// need stronger contrast to separate punctuation from compression speckles.
export const getImageMargins = (
  image: ImageBitmap | HTMLImageElement,
  mode: 'exact' | 'jpeg' | 'preview',
) => {
  const width = 'naturalWidth' in image ? image.naturalWidth : image.width;
  const height = 'naturalHeight' in image ? image.naturalHeight : image.height;
  const jpeg = mode !== 'exact';
  const preview = mode === 'preview';
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;

  const margin = (columns: boolean, reverse: boolean) => {
    const length = columns ? width : height;
    const span = columns ? height : width;
    // Keep a dot and the paper beside it when a strip cuts through it.
    const extent = jpeg ? STRIP + STROKE + 2 : STRIP;
    canvas.width = columns ? extent : width;
    canvas.height = columns ? height : extent;
    ctx.globalCompositeOperation = 'copy';
    for (let offset = 0; offset < length; offset += STRIP) {
      const inset = jpeg && offset > 0 ? 2 : 0;
      const size = Math.min(extent, length - offset + inset);
      const start = reverse ? length - offset + inset - size : offset - inset;
      const w = columns ? size : width;
      const h = columns ? height : size;
      ctx.drawImage(image, columns ? start : 0, columns ? 0 : start, w, h, 0, 0, w, h);
      const strip = ctx.getImageData(0, 0, w, h);
      const rgba = new Uint32Array(strip.data.buffer);
      for (let i = 0; i < Math.min(size - inset, STRIP); i++) {
        const line = reverse ? size - 1 - inset - i : inset + i;
        for (let j = 0; j < span; j++) {
          const index = columns ? j * w + line : line * w + j;
          // Opaque white is all ones in either byte order.
          if (rgba[index] === 0xffffffff) continue;
          if (
            !jpeg ||
            strip.data[index * 4 + 3] !== 255 ||
            (hasTone(strip, index, preview) && isJpegStroke(strip, index, preview))
          )
            return Math.max(0, offset + i - 1);
        }
      }
    }
    return length;
  };

  try {
    const top = margin(false, false);
    if (top === height) return null;
    const bottom = margin(false, true);
    const left = margin(true, false);
    if (left === width || top + bottom >= height) return null;
    const right = margin(true, true);
    if (left + right >= width || !(top || bottom || left || right)) return null;

    return { top, bottom, left, right };
  } catch {
    // A WebView may deny pixel reads or reject a canvas larger than its limit.
    return;
  } finally {
    canvas.width = 0;
  }
};
