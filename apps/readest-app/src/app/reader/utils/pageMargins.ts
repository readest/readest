import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';
import type { getImageMargins } from './imageMargins';

export type Margins = ReturnType<typeof getImageMargins>;

type Size = { width: number; height: number };

/** The part of a page to show, in the page's own units. */
export type Crop = Size & { left: number; top: number };

/** A part of a page and how far down its frame it goes. */
export type PagePart = Crop & { y: number };

// Handwriting is saved relative to the original sheet. Ratios also track
// the live CSS transform during a pinch, before PDF.js renders again.
const sheets = new WeakMap<Element, PagePart[]>();

/** Where the original sheet would be for each part of it the frame shows. */
export const originalPageRects = (frame: Element, rect = frame.getBoundingClientRect()) => {
  const parts = sheets.get(frame);
  if (!parts || !rect.width || !rect.height) return [rect];
  return parts.map(
    (sheet) =>
      new DOMRect(
        rect.left - sheet.left * rect.width,
        rect.top - sheet.top * rect.height,
        sheet.width * rect.width,
        sheet.height * rect.height,
      ),
  );
};

/** The one of the first part, or of the part shown at `y` on screen. */
export const originalPageRect = (
  frame: Element,
  rect = frame.getBoundingClientRect(),
  y = rect.top,
) => {
  const rects = originalPageRects(frame, rect);
  const second = sheets.get(frame)?.[1];
  return rects[second && y >= rect.top + second.y * rect.height ? 1 : 0]!;
};

// A spread shares one ink rectangle. Keep the inside edges together
// and both pages vertically centred, even when their margins differ.
export const pageMargins = (book: BookDoc, renderer: Renderer, index: number, edges: Margins) => {
  if (!edges || renderer.scrolled || renderer.getAttribute('spread') !== 'auto') return edges;
  // Fixed layout shows a portrait box one page at a time.
  const { width, height } = renderer.getBoundingClientRect();
  if (height > width * 1.2) return edges;
  const spread = renderer.getSpreadOf?.(book.sections[index]!);
  if (!spread || spread.side === 'center') return edges;
  const next = (spread.side === 'left') !== (book.dir === 'rtl');
  const other = book.sections[index + (next ? 1 : -1)];
  if (!other || renderer.getSpreadOf?.(other)?.index !== spread.index) return edges;
  const inset = Math.min(edges.top, edges.bottom);
  return { ...edges, [spread.side === 'left' ? 'right' : 'left']: 0, top: inset, bottom: inset };
};

export const setPageSize = (doc: Document, { width, height }: Size, parts: PagePart[]) => {
  const w = parts[0]!.width;
  const h = Math.max(...parts.map((part) => part.y + part.height));
  let viewport = doc.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (!viewport) {
    viewport = doc.createElement('meta');
    viewport.name = 'viewport';
    doc.head.append(viewport);
  }
  viewport.content = `width=${w},height=${h}`;
  const frame = doc.defaultView?.frameElement;
  if (frame)
    sheets.set(
      frame,
      parts.map(({ left, top, y }) => ({
        left: left / w,
        top: (top - y) / h,
        width: width / w,
        height: height / h,
        y: y / h,
      })),
    );

  doc.documentElement.style.overflow = 'clip';
  // Offset the page from the left edge in a right-to-left book too: in the flow,
  // a page wider than its frame lines up with the right edge there.
  doc.body.style.position = 'absolute';
};
