import type { FoliateView } from '@/types/view';
import type { SharedGroupNote } from '@/types/readingGroup';
import { getIndexFromCfi } from '@/utils/cfi';

/**
 * Overlay key of a highlight another group member made. Not a CFI, so these
 * are drawn on the section's overlayer directly, the way global annotation
 * copies are: foliate's `addAnnotation` would try to resolve the key as one.
 * A click on one maps back to its note through `parseGroupNoteValue`.
 */
export const GROUP_NOTE_PREFIX = 'group-note:';

export const groupNoteValue = (note: SharedGroupNote) =>
  `${GROUP_NOTE_PREFIX}${note.userId}:${note.id}`;

export const parseGroupNoteValue = (
  value: string | undefined,
): { userId: string; noteId: string } | null => {
  if (!value?.startsWith(GROUP_NOTE_PREFIX)) return null;
  const rest = value.slice(GROUP_NOTE_PREFIX.length);
  const sep = rest.indexOf(':');
  if (sep <= 0) return null;
  return { userId: rest.slice(0, sep), noteId: rest.slice(sep + 1) };
};

interface OverlayerLike {
  add: (value: string, range: Range, draw: unknown, opts?: unknown) => void;
  remove: (value: string) => void;
}

const liveSections = (view: FoliateView) =>
  (view.renderer?.getContents?.() ?? []) as Array<{
    index?: number;
    doc?: Document;
    overlayer?: OverlayerLike;
  }>;

/**
 * Draws the group's highlights anchored in one rendered section, through the
 * same `draw-annotation` event as the reader's own, so they take its styling.
 * Returns the overlay keys it drew.
 */
export function drawGroupNotesInSection(
  view: FoliateView,
  notes: SharedGroupNote[],
  index: number,
): string[] {
  const section = liveSections(view).find((c) => c.index === index && c.overlayer && c.doc);
  if (!section) return [];
  const { overlayer, doc } = section as { overlayer: OverlayerLike; doc: Document };

  const drawn: string[] = [];
  for (const note of notes) {
    if (getIndexFromCfi(note.cfi) !== index) continue;
    let range: Range | null = null;
    try {
      range = view.resolveCFI(note.cfi).anchor(doc);
    } catch {
      // A CFI from a member's copy that no longer resolves here.
    }
    if (!range) continue;
    const value = groupNoteValue(note);
    overlayer.remove(value);
    const draw = (func: unknown, opts?: unknown) => overlayer.add(value, range!, func, opts);
    (view as unknown as EventTarget).dispatchEvent(
      new CustomEvent('draw-annotation', {
        detail: { draw, annotation: { ...note, value }, doc, range },
      }),
    );
    drawn.push(value);
  }
  return drawn;
}

export function drawGroupNotes(view: FoliateView, notes: SharedGroupNote[]): string[] {
  return liveSections(view)
    .filter((c) => c.index !== undefined)
    .flatMap((c) => drawGroupNotesInSection(view, notes, c.index!));
}

export function clearGroupNotes(view: FoliateView, values: Iterable<string>): void {
  const keys = [...values];
  for (const section of liveSections(view)) {
    for (const value of keys) section.overlayer?.remove(value);
  }
}
