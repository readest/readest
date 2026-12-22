import type { BookDoc, SectionItem } from '@/libs/document';
import { getJpegMargins } from './jpegMargins';

const LONG_EDGE = 1536;
type Margins = ReturnType<typeof getJpegMargins>;
type PDFSection = SectionItem & { load: () => Promise<unknown> };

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

export const withTrimmedPDFMargins = (book: BookDoc, view: EventTarget): BookDoc => {
  const margins = new Map<number, Margins>();
  // Foliate reads the viewport synchronously after load, including for
  // preloaded neighbours. Keep this view's measurements off the shared book.
  view.addEventListener('load', (event) => {
    const { doc, index } = (event as CustomEvent).detail;
    cropPage(doc, margins.get(index));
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
