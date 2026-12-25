import type { BookNote } from '@/types/book';
import { incomingNoteWins, latestChangeAt } from '@/utils/booknoteStamp';
import type { InkMeta, InkStroke } from './model';

/**
 * Merges two copies of a drawing stroke by stroke. A stroke says when it last
 * changed and the drawing says when a stroke was erased, so in whatever order
 * copies meet, on the server or on a device, they end up the same. A copy
 * without `inkMeta` was saved by an app that replaces a drawing whole: when it
 * is the newer one, what it doesn't have counts as erased, as it always did.
 */

/** Whether two values hold the same data; the server's jsonb reorders object keys. */
export const sameData = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((v, i) => sameData(v, b[i]));
  }
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => sameData(x[k], y[k]));
};

const sortedJson = (stroke: InkStroke) =>
  JSON.stringify(Object.entries(stroke).sort(([a], [b]) => (a < b ? -1 : 1)));

const isLater = (a: InkStroke, b: InkStroke) => {
  const [at, bt] = [a.t ?? 0, b.t ?? 0];
  if (at !== bt) return at > bt;
  // Converting old ink to its own page (see spreadInk.ts) is no change of it.
  if (!a.space !== !b.space) return !!a.space;
  // Two changes in one millisecond: any rule does, as long as it's the same everywhere.
  return !sameData(a, b) && sortedJson(a) > sortedJson(b);
};

const isLaterWrap = (a: InkMeta['wrap'], b: InkMeta['wrap']) =>
  !!a && (!b || a.t > b.t || (a.t === b.t && a.width > b.width));

interface InkState {
  ink: InkStroke[];
  meta: InkMeta;
}

const merge = (...copies: InkState[]): InkState => {
  const strokes = new Map<string, InkStroke>();
  const erased = new Map<string, number>();
  let cleared = 0;
  const kept: Pick<InkMeta, 'wrap' | 'ratio'> = {};
  for (const { ink, meta } of copies) {
    for (const stroke of ink) {
      const other = strokes.get(stroke.id);
      if (!other || isLater(stroke, other)) strokes.set(stroke.id, stroke);
    }
    for (const [id, at] of Object.entries(meta.erased ?? {})) {
      erased.set(id, Math.max(at, erased.get(id) ?? 0));
    }
    cleared = Math.max(cleared, meta.cleared ?? 0);
    if (isLaterWrap(meta.wrap, kept.wrap)) kept.wrap = meta.wrap;
    if (meta.ratio) kept.ratio ??= meta.ratio;
  }
  const ink = [...strokes.values()]
    .filter(({ id, t = 0 }) => t > Math.max(erased.get(id) ?? -1, cleared || -1))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  // An erase the drawing's deletion covers, or that a later change undid, says nothing more.
  for (const { id } of ink) erased.delete(id);
  for (const [id, at] of erased) if (at <= cleared) erased.delete(id);
  return {
    ink,
    meta: {
      ...kept,
      ...(erased.size ? { erased: Object.fromEntries(erased) } : {}),
      ...(cleared ? { cleared } : {}),
    },
  };
};

/** A copy as stroke edits. Deleting a drawing from a list leaves its strokes in the tombstone. */
const stateOf = ({ ink = [], inkMeta, deletedAt }: BookNote): InkState => {
  const meta = inkMeta ?? {};
  if (!deletedAt || (inkMeta && !ink.length)) return { ink, meta };
  return { ink, meta: { ...meta, cleared: Math.max(deletedAt, meta.cleared ?? 0) } };
};

/** The newer copy of an app that saves a drawing whole, as what it changed in `known`. */
const editsOf = (note: BookNote, known: InkState): InkState => {
  if (note.deletedAt) return stateOf(note);
  const at = latestChangeAt(note);
  const left = new Map(known.ink.map((stroke) => [stroke.id, stroke]));
  const gone = known.meta;
  const ink = (note.ink ?? known.ink).map((stroke) => {
    const same = left.get(stroke.id);
    left.delete(stroke.id);
    if (same) return sameData(same, stroke) ? stroke : { ...stroke, t: at };
    const goneAt = Math.max(gone.erased?.[stroke.id] ?? -1, gone.cleared ?? -1);
    return (stroke.t ?? -1) > goneAt ? stroke : { ...stroke, t: at };
  });
  const erased = [...left].map(([id, { t = 0 }]) => [id, Math.max(at, t)]);
  return { ink, meta: erased.length ? { erased: Object.fromEntries(erased) } : {} };
};

/**
 * One drawing out of two copies of it. It keeps the stamp of a copy that
 * already had all of it, and gets a new one when neither did, so that sync
 * passes it on.
 */
export const mergeInkNotes = (a: BookNote, b: BookNote): BookNote => {
  const [winner, loser] = incomingNoteWins(a, b) ? [b, a] : [a, b];
  const at = latestChangeAt(winner);
  // Pin the winner's deletedAt: a live copy may not carry the key at all.
  if (!winner.inkMeta && !loser.inkMeta) {
    return { ...loser, ...winner, deletedAt: winner.deletedAt };
  }
  const older = merge(stateOf(loser));
  const newer =
    winner.inkMeta || at === latestChangeAt(loser) ? stateOf(winner) : editsOf(winner, older);
  const { ink, meta } = merge(newer, older);

  const complete = [
    { note: winner, state: newer },
    { note: loser, state: older },
  ].find(({ note, state }) => {
    const own = merge(state);
    return (
      latestChangeAt(note) === at &&
      !note.deletedAt === !!ink.length &&
      sameData([own.ink, own.meta], [ink, meta])
    );
  })?.note;
  const stamp = Math.max(Date.now(), at + 1);
  return {
    ...loser,
    ...winner,
    ink,
    inkMeta: meta,
    updatedAt: complete?.updatedAt ?? stamp,
    deletedAt: ink.length ? null : (complete?.deletedAt ?? winner.deletedAt ?? stamp),
  };
};
