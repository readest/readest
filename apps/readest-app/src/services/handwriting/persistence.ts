import * as CFI from 'foliate-js/epubcfi.js';
import type { BookNote } from '@/types/book';
import type { BookDoc } from '@/libs/document';
import { getSectionIndex } from '@/utils/cfi';
import { nextBooknoteStamp } from '@/utils/booknoteStamp';
import { drawingOf, HandwritingEditor } from './editor';
import { sameData } from './inkMerge';
import type { InkPage, InkStroke } from './model';
import { fixedPageKey, parsePageKey, sectionPageKey } from './pageKey';

/**
 * Handwriting is stored as `ink` booknotes: a drawing is one annotation,
 * listed in the sidebar like any other. Each stroke keeps its own place: its
 * text anchor in a reflowable book, its page in a fixed-layout one. The editor
 * works on page keys in memory; these convert between the two.
 */

/** The spine index a CFI points into. */
export const sectionOf = (cfi: string): number | null => {
  try {
    const parts = CFI.parse(cfi);
    const index = CFI.fake.toIndex((parts.parent ?? parts).shift());
    return Number.isInteger(index) && index >= 0 ? index : null;
  } catch {
    return null;
  }
};

/** The stored form of each stroke in an editor, so that only a changed one is made again. */
const stored = new WeakMap<InkStroke, InkStroke>();

export const loadInkEditor = (
  notes: BookNote[],
  fixedLayout: boolean,
  book?: BookDoc,
): HandwritingEditor => {
  // Ink in a feed article that isn't here keeps its slot: no section shows it,
  // and it isn't taken for erased.
  const placeOf = (cfi: string) => {
    const index = getSectionIndex(book, cfi);
    return index !== null && index >= 0 ? index : sectionOf(cfi);
  };
  const pages: Record<string, InkPage> = {};
  for (const note of notes) {
    if (note.type !== 'ink' || note.deletedAt || !note.ink?.length) continue;
    for (const stroke of note.ink) {
      const index = fixedLayout
        ? (stroke.page ?? sectionOf(note.cfi))
        : placeOf(stroke.anchor ?? note.cfi);
      if (index === null) continue;
      const key = fixedLayout ? fixedPageKey(index) : sectionPageKey(index);
      const drawn = { ...stroke, session: note.id };
      stored.set(drawn, stroke);
      (pages[key] ??= { strokes: [] }).strokes.push(drawn);
    }
  }
  return new HandwritingEditor(pages);
};

export interface InkNoteContext {
  /** The CFI of a section, for page-level (fixed layout or unanchored) ink. */
  cfiOf: (sectionIndex: number) => string;
  /** The text a drawing marks, shown in the sidebar. */
  describe: (cfi: string) => string;
  /** Fixed layout: a page's height over its width, when it is on screen. */
  ratioOf: (sectionIndex: number) => number | undefined;
  now?: number;
}

/**
 * The booknotes with the `edited` drawings written in from the editor: one
 * `ink` note each, placed at its first stroke, and tombstoned once its ink is
 * gone so the deletion syncs. Each stroke says when it was drawn or changed,
 * and the note which strokes were erased, for merging (see inkMerge.ts).
 */
export const withInkNotes = (
  notes: BookNote[],
  editor: HandwritingEditor,
  edited: ReadonlySet<string>,
  { cfiOf, describe, ratioOf, now = Date.now() }: InkNoteContext,
): BookNote[] => {
  const result = [...notes];
  for (const id of edited) {
    const at = notes.findIndex((note) => note.id === id);
    const prev = notes[at];
    const left = new Map((prev?.ink ?? []).map((stroke) => [stroke.id, stroke]));
    const erased = { ...prev?.inkMeta?.erased };
    const cleared = prev?.deletedAt && left.size ? prev.deletedAt : (prev?.inkMeta?.cleared ?? 0);

    const ink: InkStroke[] = [];
    let cfi: string | undefined;
    let page: number | undefined;
    for (const key of editor.pageKeys()) {
      const parsed = parsePageKey(key);
      if (!parsed) continue;
      const fixed = parsed.kind === 'page';
      for (const drawn of editor.strokes(key)) {
        if (drawingOf(drawn) !== id) continue;
        cfi ??= (!fixed && drawn.anchor) || cfiOf(parsed.index);
        if (fixed) page ??= parsed.index;
        const before = left.get(drawn.id);
        left.delete(drawn.id);
        let stroke = stored.get(drawn);
        if (!stroke || !before || !sameData(stroke, before)) {
          // Drawn, changed or brought back by an undo: newer than what it was
          // before, by a clock that may be ahead of this device's.
          const last = Math.max(before?.t ?? 0, erased[drawn.id] ?? 0, cleared);
          const { session: _session, page: _page, t: _t, ...rest } = drawn;
          stroke = { ...rest, ...(fixed && { page: parsed.index }), t: Math.max(now, last + 1) };
          stored.set(drawn, stroke);
          delete erased[drawn.id];
        }
        ink.push(stroke);
      }
    }
    for (const [gone, { t = 0 }] of left) erased[gone] = Math.max(now, t + 1);

    const { erased: _erased, ...kept } = prev?.inkMeta ?? {};
    const ratio = page === undefined ? undefined : ratioOf(page);
    const inkMeta = {
      ...kept,
      ...(cleared ? { cleared } : {}),
      ...(Object.keys(erased).length ? { erased } : {}),
      ...(ratio ? { ratio } : {}),
    };
    const updatedAt = prev ? nextBooknoteStamp(prev, now) : now;
    if (!cfi) {
      if (prev) result[at] = { ...prev, ink, inkMeta, updatedAt, deletedAt: updatedAt };
      continue;
    }
    const note: BookNote = {
      ...prev,
      id,
      type: 'ink',
      cfi,
      ...(page === undefined ? {} : { page: page + 1 }),
      text: (prev?.cfi === cfi && prev.text) || describe(cfi),
      note: prev?.note ?? '',
      ink,
      inkMeta,
      createdAt: prev?.createdAt ?? now,
      updatedAt,
      ...(prev ? { deletedAt: null } : {}),
    };
    if (prev) result[at] = note;
    else result.push(note);
  }
  return result;
};

const sameInk = (a: InkStroke[] = [], b: InkStroke[] = []) => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  const byId = new Map(b.map((stroke) => [stroke.id, stroke]));
  return a.every((stroke) => sameData(stroke, byId.get(stroke.id)));
};

/**
 * Whether two lists of booknotes hold the same ink, to tell outside edits from
 * our own. Stamps are left out: sync restamps a drawing it pushed without
 * changing its strokes, and reloading for that would drop the stroke being
 * drawn and the undo history.
 */
export const sameInkNotes = (a: BookNote[] = [], b: BookNote[] = []) => {
  if (a === b) return true;
  const drawings = (notes: BookNote[]) => notes.filter((note) => note.type === 'ink');
  const [x, y] = [drawings(a), new Map(drawings(b).map((note) => [note.id, note]))];
  return (
    x.length === y.size &&
    x.every((note) => {
      const other = y.get(note.id);
      return !!other && !note.deletedAt === !other.deletedAt && sameInk(note.ink, other.ink);
    })
  );
};
