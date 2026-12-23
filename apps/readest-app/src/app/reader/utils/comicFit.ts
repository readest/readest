import type { Book, ViewSettings } from '@/types/book';
import type { Renderer } from '@/types/view';

export type Corner = 'left' | 'right' | 'center';
type Fit = { zoom: ViewSettings['zoomMode']; corner: Corner };
export const fitKey = (book: Book) => 'page-fit:' + book.hash;
export const seriesKey = ({ metadata }: Book) =>
  metadata?.series?.trim() &&
  'series-fit:' + JSON.stringify([metadata.series.trim(), metadata.language, metadata.publisher]);

export const savedFit = (book?: Book | null): Fit | undefined => {
  if (!book || book.format !== 'CBZ') return;
  const series = seriesKey(book);
  const stored = localStorage.getItem(fitKey(book)) || (series && localStorage.getItem(series));
  if (!stored) return;
  try {
    const fit = JSON.parse(stored);
    if (
      ['fit-width', 'fit-height', 'fit-page'].includes(fit.zoom) &&
      ['left', 'right', 'center'].includes(fit.corner)
    )
      return fit;
  } catch {
    /* Ignore an incomplete preference. */
  }
  return undefined;
};

// Keep a pan for this visit to the book. A fresh page starts at the chosen edge.
export function bindComicPan(renderer: Renderer, book: Book) {
  const positions = new Map<number, number>();
  let page = -1;
  const moved = () => {
    if (renderer.scrolled || page !== renderer.primaryIndex || page < 0) return;
    const x = renderer.panX;
    if (x != null) positions.set(page, x);
  };
  const enter = () => {
    if (renderer.scrolled || page === renderer.primaryIndex) return;
    page = renderer.primaryIndex;
    if (renderer.hasAttribute('lock-pan-x')) return;
    const position = positions.get(page);
    if (position != null) {
      renderer.panX = position;
      return;
    }
    const side = savedFit(book)?.corner;
    if (side && side !== 'center') renderer.panX = side === 'right' ? 1 : 0;
  };
  renderer.addEventListener('scroll', moved, { passive: true });
  renderer.addEventListener('relocate', enter);
  return () => {
    renderer.removeEventListener('scroll', moved);
    renderer.removeEventListener('relocate', enter);
  };
}
