import type { BookDoc, SectionItem } from '@/libs/document';
import type { FoliateView, Renderer } from '@/types/view';
import { getJpegMargins } from './jpegMargins';

const LONG_EDGE = 1536;
type Margins = ReturnType<typeof getJpegMargins>;
type PDFSection = SectionItem & { load: () => Promise<unknown> };

// Handwriting is saved relative to the original sheet. Ratios also track
// the live CSS transform during a pinch, before PDF.js renders again.
const sheets = new WeakMap<Element, { left: number; top: number; width: number; height: number }>();

export const originalPageRect = (frame: Element, rect = frame.getBoundingClientRect()) => {
  const sheet = sheets.get(frame);
  if (!sheet || !rect.width || !rect.height) return rect;
  return new DOMRect(
    rect.left - sheet.left * rect.width,
    rect.top - sheet.top * rect.height,
    sheet.width * rect.width,
    sheet.height * rect.height,
  );
};

const measurePage = async (book: BookDoc, index: number) => {
  // The PDF frame is still empty at load. Use an unthemed preview, then
  // let the reader draw the original page at its final zoom.
  const blob = await book.getPageThumbnail?.(index, LONG_EDGE);
  if (!blob) return;
  const image = await createImageBitmap(blob);
  try {
    return getJpegMargins(image);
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
  viewport.content = `width=${w},height=${h}`;
  const frame = doc.defaultView?.frameElement;
  if (frame)
    sheets.set(frame, { left: left / w, top: top / h, width: width / w, height: height / h });

  // Move the canvas, selectable text and links together at every zoom.
  const scaled = (points: number) => `calc(${points}px * var(--total-scale-factor, 1))`;
  doc.documentElement.style.overflow = 'clip';
  Object.assign(doc.body.style, {
    position: 'relative',
    width: scaled(width),
    height: scaled(height),
    left: scaled(-left),
    top: scaled(-top),
  });
};

export const withTrimmedPDFMargins = (book: BookDoc, view: FoliateView | Renderer): BookDoc => {
  const margins = new Map<number, Margins>();
  // Foliate reads the viewport synchronously after load, including for
  // preloaded neighbours. Keep this view's measurements off the shared book.
  view.addEventListener('load', (event) => {
    const { doc, index } = (event as CustomEvent).detail;
    const edges = margins.get(index);
    if (!edges) return;
    const renderer = 'renderer' in view ? view.renderer : view;
    // Both pages of a spread share one ink coordinate system. Trim the
    // outside of the pair, keeping the spine and both vertical centres.
    if (!renderer.scrolled && renderer.getAttribute('spread') !== 'none') {
      const spread = renderer.getSpreadOf?.(sections[index]!);
      if (spread && spread.side !== 'center') {
        const next = (spread.side === 'left') !== (book.dir === 'rtl');
        const other = sections[index + (next ? 1 : -1)];
        if (other && renderer.getSpreadOf?.(other)?.index === spread.index) {
          const inset = Math.min(edges.top, edges.bottom);
          const inside = spread.side === 'left' ? 'right' : 'left';
          return cropPage(doc, { ...edges, [inside]: 0, top: inset, bottom: inset });
        }
      }
    }
    cropPage(doc, edges);
  });
  const sections = book.sections.map((section, index) => {
    let measured: Promise<Margins> | undefined;
    return {
      ...section,
      load: async () => {
        const page = await (section as PDFSection).load();
        measured ??= measurePage(book, index).catch(() => undefined);
        margins.set(index, await measured);
        return page;
      },
    };
  });
  return { ...book, sections };
};
