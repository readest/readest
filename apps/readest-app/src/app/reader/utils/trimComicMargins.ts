// Read narrow strips at native resolution. Downsampling can hide a single
// punctuation mark, and a second full-size bitmap is costly on long pages.
const STRIP = 32;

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
    // Three extra lines let a four-pixel stroke cross a strip boundary.
    const extent = jpeg ? STRIP + 3 : STRIP;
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
      const step = (reverse ? -4 : 4) * (columns ? 1 : w);
      const faint = (k: number) => pixels[k]! + pixels[k + 1]! + pixels[k + 2]! < 3 * 240;
      for (let i = 0; i < Math.min(size, STRIP); i++) {
        const line = reverse ? size - 1 - i : i;
        let run = 0;
        for (let j = 0; j < span; j++) {
          const k = 4 * (columns ? j * w + line : line * w + j);
          const r = pixels[k]!;
          const g = pixels[k + 1]!;
          const b = pixels[k + 2]!;
          // JPEG edges can have a colour cast and near-white speckles. Keep
          // a faint stroke or a single darker dot, plus one pixel for antialiasing.
          if (pixels[k + 3] !== 255 || Math.min(r, g, b) < (jpeg ? 208 : 255)) {
            return Math.max(0, offset + i - 1);
          }
          run = jpeg && faint(k) ? run + 1 : 0;
          if (
            run >= 4 ||
            (run && i + 3 < size && faint(k + step) && faint(k + 2 * step) && faint(k + 3 * step))
          ) {
            return Math.max(0, offset + i - 1);
          }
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
