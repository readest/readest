import { expandRangeOverRuby } from '@/utils/ruby';
import { FoliateView } from '@/types/view';

export const PACER_HIGHLIGHT_KEY = 'pacer-highlight';

export type PacerHighlightDraw = (rects: DOMRectList, options: Record<string, unknown>) => unknown;

interface PacerOverlayer {
  remove: (key: string) => void;
  add: (key: string, range: Range, draw: PacerHighlightDraw, options: { color: string }) => void;
}

interface PacerContent {
  doc?: Document;
  index?: number;
  overlayer?: PacerOverlayer;
}

const contentsOf = (view: FoliateView) => view.renderer.getContents() as PacerContent[];

/**
 * Paint `range` in the section it belongs to and drop the previous pacer
 * highlight. The range is re-anchored through a CFI first, the same way
 * text-to-speech does, so a stale range cannot be painted. Returns the range
 * that was painted, or null when there is nothing to draw.
 */
export const showPacerHighlight = (
  view: FoliateView,
  range: Range,
  docIndex: number,
  draw: PacerHighlightDraw,
): Range | null => {
  const contents = contentsOf(view);
  const content = contents.find((c) => c.index === docIndex);
  if (!content?.doc || content.index === undefined || !content.overlayer) return null;
  try {
    const cfi = view.getCFI(content.index, expandRangeOverRuby(range));
    const visibleRange = view.resolveCFI(cfi).anchor(content.doc);
    if (!visibleRange) return null;
    for (const item of contents) item.overlayer?.remove(PACER_HIGHLIGHT_KEY);
    content.overlayer.add(PACER_HIGHLIGHT_KEY, visibleRange, draw, { color: 'gray' });
    return visibleRange;
  } catch (e) {
    console.error('Failed to highlight pacer range', e);
    return null;
  }
};

export const clearPacerHighlight = (view: FoliateView): void => {
  for (const { overlayer } of contentsOf(view)) {
    overlayer?.remove(PACER_HIGHLIGHT_KEY);
  }
};
