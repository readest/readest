import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';
import type { getImageMargins } from './imageMargins';

export type Margins = ReturnType<typeof getImageMargins>;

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

// Fixed layout shows Auto spreads one page at a time in a tall box.
const singlePage = ({ width, height }: { width: number; height: number }) => height > width * 1.2;

// Neighbours can finish loading during a resize. Crop them for the same
// layout as the other cached frames until the renderer is replaced.
const layouts = new WeakMap<Renderer, boolean>();
const singlePageLayout = (renderer: Renderer) => {
  const cached = layouts.get(renderer);
  if (cached !== undefined) return cached;
  const single = singlePage(renderer.getBoundingClientRect());
  layouts.set(renderer, single);
  return single;
};

// Refit only if the settled size changes which edges meet at the spine.
export const onTrimmedSpreadChange = (renderer: Renderer, reopen: () => void) => {
  const single = singlePageLayout(renderer);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const resize = () => {
    clearTimeout(timer);
    if (renderer.scrolled || !renderer.zoomBox || singlePage(renderer.zoomBox) === single) return;
    timer = setTimeout(() => {
      if (!renderer.scrolled && renderer.getAttribute('spread') === 'auto') reopen();
    }, 200);
  };
  renderer.addEventListener('zoom-box', resize);
  // Returning from a resized scroll strip restores the old frames at the same zoom box.
  renderer.addEventListener('relocate', resize);
  resize(); // A page may already have loaded before the listener attached.
  return () => {
    clearTimeout(timer);
    layouts.delete(renderer);
    renderer.removeEventListener('zoom-box', resize);
    renderer.removeEventListener('relocate', resize);
  };
};

// A spread shares one ink rectangle. Keep the inside edges together
// and both pages vertically centred, even when their margins differ.
export const pageMargins = (book: BookDoc, renderer: Renderer, index: number, edges: Margins) => {
  if (!edges || renderer.scrolled || renderer.getAttribute('spread') !== 'auto') return edges;
  if (singlePageLayout(renderer)) return edges;
  const spread = renderer.getSpreadOf?.(book.sections[index]!);
  if (!spread || spread.side === 'center') return edges;
  const next = (spread.side === 'left') !== (book.dir === 'rtl');
  const other = book.sections[index + (next ? 1 : -1)];
  if (!other || renderer.getSpreadOf?.(other)?.index !== spread.index) return edges;
  const inset = Math.min(edges.top, edges.bottom);
  return { ...edges, [spread.side === 'left' ? 'right' : 'left']: 0, top: inset, bottom: inset };
};

export const setPageSize = (
  doc: Document,
  width: number,
  height: number,
  left: number,
  top: number,
  w: number,
  h: number,
) => {
  let viewport = doc.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (!viewport) {
    viewport = doc.createElement('meta');
    viewport.name = 'viewport';
    doc.head.append(viewport);
  }
  viewport.content = `width=${w},height=${h}`;
  const frame = doc.defaultView?.frameElement;
  if (frame)
    sheets.set(frame, { left: left / w, top: top / h, width: width / w, height: height / h });

  doc.documentElement.style.overflow = 'clip';
};
