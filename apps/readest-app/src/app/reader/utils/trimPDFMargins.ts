import type { BookDoc, SectionItem } from '@/libs/document';
import type { FoliateView, Renderer } from '@/types/view';
import { getImageMargins } from './imageMargins';
import { pageMargins, setPageSize, type Margins } from './pageMargins';

const LONG_EDGE = 1536;
type PDFSection = SectionItem & { load: () => Promise<unknown> };

// A section outlives a viewer but not the book. Share pending renders and
// remember blank pages too. A failed preview can be tried on the next load.
const previews = new WeakMap<SectionItem, Promise<Margins>>();

const measurePage = async (book: BookDoc, index: number) => {
  // The PDF frame is still empty at load. Use an unthemed preview, then
  // let the reader draw the original page at its final zoom.
  const blob = await book.getPageThumbnail?.(index, LONG_EDGE);
  if (!blob) return;
  const image = await createImageBitmap(blob);
  try {
    return getImageMargins(image, 'preview');
  } finally {
    image.close();
  }
};

const cropPage = (doc: Document, margins: Margins) => {
  const viewport = doc.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (!viewport || !margins) return;
  const width = Number(viewport.content.match(/width=([\d.]+)/)?.[1]);
  const height = Number(viewport.content.match(/height=([\d.]+)/)?.[1]);
  if (!width || !height) return;

  // The preview rounds up to whole pixels. Leave one more at each edge.
  const unit = Math.max(width, height) / LONG_EDGE;
  const inset = (pixels: number) => Math.max(0, pixels - 1) * unit;
  // Either dimension can drive zoom in scrolled mode. Keep at least a
  // quarter of each so a lone page number does not need an enormous canvas.
  const crop = (size: number, start: number, end: number) => {
    const before = inset(start);
    const total = before + inset(end);
    const ratio = total > size * 0.75 ? (size * 0.75) / total : 1;
    return [before * ratio, size - total * ratio] as const;
  };
  const [left, w] = crop(width, margins.left, margins.right);
  const [top, h] = crop(height, margins.top, margins.bottom);
  setPageSize(doc, width, height, left, top, w, h);
  const scaled = (points: number) => `calc(${points}px * var(--total-scale-factor, 1))`;
  // The body holds only what is shown. A page running past its frame would let
  // Find and Speed Reading scroll the frame, bringing the margins back.
  Object.assign(doc.body.style, {
    width: scaled(w),
    height: scaled(h),
    left: '0',
    top: '0',
    overflow: 'clip',
  });
  // Move the canvas, selectable text and links together at every zoom.
  // Placed from the left, as a layer wider than the body lines up with its right
  // edge in a right-to-left book.
  for (const layer of doc.body.children)
    Object.assign((layer as HTMLElement).style, {
      position: 'absolute',
      inset: `${scaled(-top)} auto auto ${scaled(-left)}`,
    });
};

export const withTrimmedPDFMargins = (book: BookDoc, view: FoliateView | Renderer) => {
  const sections = book.sections.map((section, index) => ({
    ...section,
    margins: undefined as Margins,
    async load() {
      const page = await (section as PDFSection).load();
      let preview = previews.get(section);
      if (!preview) {
        preview = measurePage(book, index).catch(() => undefined);
        previews.set(section, preview);
      }
      this.margins = await preview;
      if (this.margins === undefined && previews.get(section) === preview) previews.delete(section);
      return page;
    },
  }));
  const trimmed = { ...book, sections };
  view.addEventListener('load', (event) => {
    const { doc, index } = (event as CustomEvent).detail;
    const renderer = 'renderer' in view ? view.renderer : view;
    cropPage(doc, pageMargins(trimmed, renderer, index, sections[index]?.margins));
  });
  return trimmed;
};
