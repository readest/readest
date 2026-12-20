import type { BookDoc } from '@/libs/document';
import type { FoliateView } from '@/types/view';

/**
 * Jump helpers shared by the Analysis views.
 *
 * Quotes are verbatim, so a section-scoped text search lands on the exact
 * passage. Model-written text may not exist word for word, so callers pass
 * whatever they have and fall back to the start of the chapter.
 */

export function jumpToSection(
  view: FoliateView | null,
  bookDoc: BookDoc | null,
  sectionIndex: number,
): void {
  const cfi = bookDoc?.sections?.[sectionIndex]?.cfi;
  if (!cfi) return;
  view?.goTo(cfi, { focus: true });
}

export async function jumpToText(
  view: FoliateView | null,
  bookDoc: BookDoc | null,
  sectionIndex: number,
  text: string,
): Promise<void> {
  const query = text.trim().slice(0, 120);
  if (view && query) {
    try {
      for await (const item of view.search({
        scope: 'section',
        index: sectionIndex,
        mode: 'contains',
        matchCase: false,
        matchDiacritics: false,
        query,
      })) {
        if (typeof item === 'string') continue;
        const cfi = item.subitems[0]?.cfi;
        if (cfi) {
          view.goTo(cfi, { focus: true });
          return;
        }
      }
    } catch {
      // Fall through to the chapter start.
    }
  }
  jumpToSection(view, bookDoc, sectionIndex);
}
