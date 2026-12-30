import type { BookDoc, SectionItem } from '@/libs/document';
import type { PageInsets, PDFCrop } from '@/types/book';
import type { FoliateView, Renderer } from '@/types/view';
import { paintPdfSelection } from '@/utils/pdfSelection';
import { getImageMargins } from './imageMargins';
import { pageMargins, setPageSize, type Crop, type Margins } from './pageMargins';
import { insetsForPage, MIN_KEPT, toCrop } from './pdfCrop';

export const LONG_EDGE = 1536;
type PDFSection = SectionItem & { load: () => Promise<unknown> };

// A section outlives a viewer but not the book. Share pending renders and
// remember blank pages too. A failed preview can be tried on the next load.
// Margins hold for the part of the page they were measured in.
const previews = new WeakMap<SectionItem, { area: string; margins: Promise<Margins> }>();

const measurePage = async (book: BookDoc, index: number, insets?: PageInsets) => {
  // The PDF frame is still empty at load. Use an unthemed preview, then
  // let the reader draw the original page at its final zoom.
  const blob = await book.getPageThumbnail?.(index, LONG_EDGE);
  if (!blob) return;
  const image = await createImageBitmap(blob);
  let part = image;
  try {
    if (insets) {
      // Whole pixels inside the area: one from beyond it may be a scanner's dark edge.
      const area = toCrop(image.width, image.height, insets);
      const x = Math.ceil(area.left);
      const y = Math.ceil(area.top);
      const w = Math.floor(area.left + area.width) - x;
      const h = Math.floor(area.top + area.height) - y;
      part = await createImageBitmap(image, x, y, w, h);
    }
    return getImageMargins(part, 'preview');
  } finally {
    image.close();
    part.close();
  }
};

// The size of a page and the part of it left after trimming, in points. The page's
// viewport has the size until the page is cropped.
type PDFPage = { width: number; height: number; crop?: Crop };
const pages = new WeakMap<Document, PDFPage>();

export const getPDFPage = (doc: Document): PDFPage | undefined => {
  const known = pages.get(doc);
  if (known) return known;
  const viewport = doc.querySelector<HTMLMetaElement>('meta[name="viewport"]')?.content;
  const width = Number(viewport?.match(/width=([\d.]+)/)?.[1]);
  const height = Number(viewport?.match(/height=([\d.]+)/)?.[1]);
  if (!width || !height) return;
  const page: PDFPage = { width, height };
  pages.set(doc, page);
  return page;
};

export const scaled = (points: number) => `calc(${points}px * var(--total-scale-factor, 1))`;

// The body holds only what is shown. A page running past its frame would let
// Find and Speed Reading scroll the frame, bringing the margins back.
export const setPDFBodySize = (doc: Document, width: number, height: number) =>
  Object.assign(doc.body.style, {
    width: scaled(width),
    height: scaled(height),
    left: '0',
    top: '0',
    overflow: 'clip',
  });

export const cropPDFPage = (doc: Document, crop: Crop) => {
  const { left, top, width, height } = crop;
  setPageSize(doc, getPDFPage(doc)!, [{ ...crop, y: 0 }]);
  setPDFBodySize(doc, width, height);
  // Move the canvas, selectable text and links together at every zoom.
  // Placed from the left, as a layer wider than the body lines up with its right
  // edge in a right-to-left book.
  for (const layer of doc.body.children)
    Object.assign((layer as HTMLElement).style, {
      position: 'absolute',
      inset: `${scaled(-top)} auto auto ${scaled(-left)}`,
    });
  paintPdfSelection(doc);
};

const trimPage = (doc: Document, margins: Margins, insets?: PageInsets) => {
  const page = (margins || insets) && getPDFPage(doc);
  if (!page) return;
  const { width, height } = page;
  const area = insets ? toCrop(width, height, insets) : { left: 0, top: 0, width, height };

  // The preview rounds up to whole pixels. Leave one more at each edge.
  const unit = Math.max(width, height) / LONG_EDGE;
  const inset = (pixels = 0) => Math.max(0, pixels - 1) * unit;
  // Either dimension can drive zoom in scrolled mode. Keep at least a
  // quarter of each so a lone page number does not need an enormous canvas.
  const trim = (size: number, start: number, shown: number, before: number, after: number) => {
    const total = before + after;
    const most = Math.max(0, shown - size * MIN_KEPT);
    const ratio = total > most ? most / total : 1;
    return [start + before * ratio, shown - total * ratio] as const;
  };
  const [left, w] = trim(width, area.left, area.width, inset(margins?.left), inset(margins?.right));
  const [top, h] = trim(height, area.top, area.height, inset(margins?.top), inset(margins?.bottom));
  page.crop = { left, top, width: w, height: h };
  cropPDFPage(doc, page.crop);
};

/** Trim the white margins of each page, or those left inside the area the reader chose. */
export const withTrimmedPDFMargins = (
  book: BookDoc,
  view: FoliateView | Renderer,
  crop?: PDFCrop,
) => {
  const sections = book.sections.map((section, index) => ({
    ...section,
    margins: undefined as Margins,
    async load() {
      const page = await (section as PDFSection).load();
      const insets = crop && insetsForPage(crop, index);
      const area = JSON.stringify(insets ?? null);
      let preview = previews.get(section);
      if (preview?.area !== area) {
        preview = { area, margins: measurePage(book, index, insets).catch(() => undefined) };
        previews.set(section, preview);
      }
      this.margins = await preview.margins;
      if (this.margins === undefined && previews.get(section) === preview) previews.delete(section);
      return page;
    },
  }));
  const trimmed = { ...book, sections };
  view.addEventListener('load', (event) => {
    const { doc, index } = (event as CustomEvent).detail;
    // The renderer finds a page by its section in the book it opened, which can have been
    // made from this one (withWidePagesAlone).
    const [renderer, shown] = 'renderer' in view ? [view.renderer, view.book] : [view, trimmed];
    trimPage(
      doc,
      pageMargins(shown, renderer, index, sections[index]?.margins),
      crop && insetsForPage(crop, index),
    );
  });
  return trimmed;
};

/** Show the same area of every page, the one the reader chose (#4021). Unlike trimming,
 *  pages in a spread keep it as it is: mirroring is what lines their insides up. */
export const withCustomPDFCrop = (view: FoliateView | Renderer, crop: PDFCrop) => {
  view.addEventListener('load', (event) => {
    const { doc, index } = (event as CustomEvent).detail;
    const page = getPDFPage(doc);
    if (!page) return;
    page.crop = toCrop(page.width, page.height, insetsForPage(crop, index));
    cropPDFPage(doc, page.crop);
  });
};
