// Read narrow strips at native resolution. Downsampling can hide a single
// punctuation mark, and a second full-size bitmap is costly on long pages.
const STRIP = 32;
const STROKE = 4;

const hasTone = (pixels: Uint8ClampedArray, k: number) =>
  pixels[k]! + pixels[k + 1]! + pixels[k + 2]! < 3 * 240;

// Follow touching pixels, including diagonals, until we reach dark ink or
// span four pixels. Counting pixels alone would preserve a 2×2 JPEG speck.
const isJpegStroke = (pixels: Uint8ClampedArray, w: number, h: number, start: number) => {
  const group = [start];
  let left = w;
  let right = 0;
  let top = h;
  let bottom = 0;
  for (const index of group) {
    const k = 4 * index;
    if (Math.min(pixels[k]!, pixels[k + 1]!, pixels[k + 2]!) < 208) return true;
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
        if (hasTone(pixels, 4 * next) && !group.includes(next)) group.push(next);
      }
    }
  }
  return false;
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
    // Include enough of the next strip to recognize a stroke at the boundary.
    const extent = jpeg ? STRIP + STROKE - 1 : STRIP;
    canvas.width = columns ? extent : width;
    canvas.height = columns ? height : extent;
    ctx.globalCompositeOperation = 'copy';
    for (let offset = 0; offset < length; offset += STRIP) {
      const size = Math.min(extent, length - offset);
      const start = reverse ? length - offset - size : offset;
      const w = columns ? size : width;
      const h = columns ? height : size;
      ctx.drawImage(image, columns ? start : 0, columns ? 0 : start, w, h, 0, 0, w, h);
      const pixels = ctx.getImageData(0, 0, w, h).data;
      for (let i = 0; i < Math.min(size, STRIP); i++) {
        const line = reverse ? size - 1 - i : i;
        for (let j = 0; j < span; j++) {
          const index = columns ? j * w + line : line * w + j;
          const k = 4 * index;
          const ink = jpeg
            ? hasTone(pixels, k) && isJpegStroke(pixels, w, h, index)
            : Math.min(pixels[k]!, pixels[k + 1]!, pixels[k + 2]!) < 255;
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
