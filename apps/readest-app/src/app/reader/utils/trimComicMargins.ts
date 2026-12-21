// Read narrow strips at native resolution. Downsampling can hide a single
// punctuation mark, and a second full-size bitmap is costly on long pages.
const STRIP = 32;
const STROKE = 4;

const hasTone = (pixels: Uint8ClampedArray, w: number, h: number, index: number) => {
  const k = 4 * index;
  const sum = pixels[k]! + pixels[k + 1]! + pixels[k + 2]!;
  if (sum < 3 * 240) return true;
  if (sum > 3 * 245) return false;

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

// Follow touching pixels, including diagonals.
const isJpegStroke = (pixels: Uint8ClampedArray, w: number, h: number, start: number) => {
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
        if (hasTone(pixels, w, h, next) && !group.includes(next)) group.push(next);
      }
    }
  }

  // A period can be only 2×2. Require three similarly dark pixels so
  // a speck and its much lighter JPEG halo don't stop the crop.
  if (darkest > 224 || group.length < 3) return false;
  let core = 0;
  for (const index of group) {
    if (darkestChannel(pixels, index) - darkest < 16) core++;
  }
  return core >= 3;
};

export const trimComicMargins = (doc: Document, filename = '') => {
  const image = doc.images[0];
  if (!image?.naturalWidth || !image.naturalHeight) return;
  const jpeg = /\.jpe?g$/i.test(filename);
  const { naturalWidth: width, naturalHeight: height } = image;
  const canvas = doc.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;

  const margin = (columns: boolean, reverse: boolean) => {
    const length = columns ? width : height;
    const span = columns ? height : width;
    // Allow one neighbour on either side of a stroke crossing the boundary.
    const extent = jpeg ? STRIP + STROKE + 1 : STRIP;
    canvas.width = columns ? extent : width;
    canvas.height = columns ? height : extent;
    ctx.globalCompositeOperation = 'copy';
    for (let offset = 0; offset < length; offset += STRIP) {
      const inset = jpeg && offset > 0 ? 1 : 0;
      const size = Math.min(extent, length - offset + inset);
      const start = reverse ? length - offset + inset - size : offset - inset;
      const w = columns ? size : width;
      const h = columns ? height : size;
      ctx.drawImage(image, columns ? start : 0, columns ? 0 : start, w, h, 0, 0, w, h);
      const pixels = ctx.getImageData(0, 0, w, h).data;
      for (let i = 0; i < Math.min(size - inset, STRIP); i++) {
        const line = reverse ? size - 1 - inset - i : inset + i;
        for (let j = 0; j < span; j++) {
          const index = columns ? j * w + line : line * w + j;
          const k = 4 * index;
          const ink = jpeg
            ? hasTone(pixels, w, h, index) && isJpegStroke(pixels, w, h, index)
            : darkestChannel(pixels, index) < 255;
          // Leave one pixel for antialiasing.
          if (ink || pixels[k + 3] !== 255) return Math.max(0, offset + i - 1);
        }
      }
    }
    return length;
  };

  try {
    const top = margin(false, false);
    if (top === height) return;
    const bottom = margin(false, true);
    const left = margin(true, false);
    if (left === width) return;
    const right = margin(true, true);
    if (!top && !bottom && !left && !right) return;

    // Foliate reads the viewport immediately after load. Move the whole page
    // so overlays keep the image's original coordinate system.
    const viewport = doc.createElement('meta');
    viewport.name = 'viewport';
    viewport.content = `width=${width - left - right},height=${height - top - bottom}`;
    doc.head.append(viewport);
    doc.documentElement.style.overflow = 'clip';
    Object.assign(doc.body.style, {
      width: `${width}px`,
      height: `${height}px`,
      left: `-${left}px`,
      top: `-${top}px`,
    });
  } catch {
    // A WebView may deny pixel reads or reject a canvas larger than its limit.
  } finally {
    canvas.width = 0;
  }
};
