import type { PageInsets, PDFCrop } from '@/types/book';
import { getImageMargins } from './imageMargins';
import type { Crop } from './pageMargins';

/** As with trimming: a lone page number must not need an enormous canvas when zoomed. */
const MIN_KEPT = 0.25;

/** The insets of the page at `index`: those stored, mirrored on odd pages when asked.
 *  Swapping is its own inverse, so it also turns what a page shows back into what is stored. */
export const insetsForPage = (crop: PDFCrop, index: number): PageInsets => {
  const { top, right, bottom, left } = crop;
  return crop.mirror && index % 2 === 1
    ? { top, right: left, bottom, left: right }
    : { top, right, bottom, left };
};

export const clampInsets = (insets: PageInsets): PageInsets => {
  const clamp = (value: number) => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);
  const clampAxis = (start: number, end: number) => {
    const total = clamp(start) + clamp(end);
    const ratio = total > 1 - MIN_KEPT ? (1 - MIN_KEPT) / total : 1;
    return [clamp(start) * ratio, clamp(end) * ratio] as const;
  };
  const [top, bottom] = clampAxis(insets.top, insets.bottom);
  const [left, right] = clampAxis(insets.left, insets.right);
  return { top, right, bottom, left };
};

export const toCrop = (width: number, height: number, insets: PageInsets): Crop => {
  const { top, right, bottom, left } = clampInsets(insets);
  return {
    left: left * width,
    top: top * height,
    width: (1 - left - right) * width,
    height: (1 - top - bottom) * height,
  };
};

/** Changes whenever the pages would be cropped differently. */
export const cropKey = (crop: PDFCrop | undefined) =>
  crop?.enabled
    ? [crop.top, crop.right, crop.bottom, crop.left].map((v) => v.toFixed(4)).join(',') +
      (crop.mirror ? ',m' : '')
    : '';

/** Where the content of a page preview is, as Trim White Margins finds it, to start the
 *  crop from. A blank page, or one the WebView won't read, gives none. */
export const measurePreviewInsets = (image: ImageBitmap): PageInsets | null => {
  const margins = getImageMargins(image, 'preview');
  if (!margins) return null;
  // The preview rounds up to whole pixels. Leave one more at each edge.
  const inset = (pixels: number, size: number) => Math.max(0, pixels - 1) / size;
  const { width, height } = image;
  return clampInsets({
    top: inset(margins.top, height),
    right: inset(margins.right, width),
    bottom: inset(margins.bottom, height),
    left: inset(margins.left, width),
  });
};
