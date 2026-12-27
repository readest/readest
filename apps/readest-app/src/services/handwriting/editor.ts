import type { InkPage, InkPoint, InkStroke } from './model';

/** A page's strokes before or after an edit; an edit over several pages is one step. */
interface Snapshot {
  strokes: InkStroke[];
  step: number;
}

interface PageState {
  strokes: InkStroke[];
  undo: Snapshot[];
  redo: Snapshot[];
}

export type Seg = [number, number, number, number];

const ccw = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) =>
  (cy - ay) * (bx - ax) > (by - ay) * (cx - ax);

const intersects = (a: Seg, b: Seg) =>
  ccw(a[0], a[1], b[0], b[1], b[2], b[3]) !== ccw(a[2], a[3], b[0], b[1], b[2], b[3]) &&
  ccw(a[0], a[1], a[2], a[3], b[0], b[1]) !== ccw(a[0], a[1], a[2], a[3], b[2], b[3]);

const pointSegDist = (px: number, py: number, s: Seg) => {
  const dx = s[2] - s[0];
  const dy = s[3] - s[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - s[0]) * dx + (py - s[1]) * dy) / len2));
  return Math.hypot(px - (s[0] + t * dx), py - (s[1] + t * dy));
};

const segDist = (a: Seg, b: Seg) =>
  intersects(a, b)
    ? 0
    : Math.min(
        pointSegDist(a[0], a[1], b),
        pointSegDist(a[2], a[3], b),
        pointSegDist(b[0], b[1], a),
        pointSegDist(b[2], b[3], a),
      );

export const segments = (pts: ArrayLike<InkPoint>): Seg[] => {
  if (pts.length === 1) return [[pts[0]![0], pts[0]![1], pts[0]![0], pts[0]![1]]];
  const out: Seg[] = [];
  for (let i = 1; i < pts.length; i++) {
    out.push([pts[i - 1]![0], pts[i - 1]![1], pts[i]![0], pts[i]![1]]);
  }
  return out;
};

/** The ink annotation a stroke belongs to. */
export const drawingOf = ({ session, id }: InkStroke) => session ?? `ink-${id}`;

/** Whether a path (eraser sweep, box or tap) comes within `radius` of a stroke. */
export const touches = (
  { points, width }: Pick<InkStroke, 'points' | 'width'>,
  path: Seg[],
  radius: number,
) => {
  const reach = radius + width / 2;
  const strokeSegs = segments(points);
  return path.some((e) => strokeSegs.some((s) => segDist(e, s) <= reach));
};

/**
 * Pure in-memory ink store with per-page undo/redo. Every mutation snapshots
 * the page's stroke list, so all of them undo the same way.
 * Strokes are treated as immutable.
 */
export class HandwritingEditor {
  private pages = new Map<string, PageState>();
  private listeners = new Set<() => void>();
  private step = 0;
  /** The drawings changed since they were last taken to be saved. */
  private edited = new Set<string>();

  constructor(pages?: Record<string, InkPage>) {
    for (const [key, page] of Object.entries(pages ?? {})) {
      this.pages.set(key, { strokes: page.strokes, undo: [], redo: [] });
    }
  }

  strokes(page: string): readonly InkStroke[] {
    return this.pages.get(page)?.strokes ?? [];
  }

  /** Keys of the pages that currently hold ink. */
  pageKeys(): string[] {
    return [...this.pages].filter(([, state]) => state.strokes.length).map(([key]) => key);
  }

  /** The drawings changed since the last call, by the id their strokes carry. */
  takeEdited(): Set<string> {
    const { edited } = this;
    this.edited = new Set();
    return edited;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Adds a stroke, and in the same step puts in the `changes` it makes to others on its page. */
  addStroke(page: string, stroke: InkStroke, changes: InkStroke[] = []) {
    if (stroke.points.length === 0) return;
    const changed = new Map(changes.map((change) => [change.id, change]));
    const strokes = this.strokes(page).map((other) => changed.get(other.id) ?? other);
    this.commit(new Map([[page, [...strokes, stroke]]]));
  }

  /** Gives strokes a color, on whichever pages they are; returns the pages changed. */
  recolor(ids: readonly string[], color: string): string[] {
    return this.edit((stroke) =>
      ids.includes(stroke.id) && stroke.color !== color ? { ...stroke, color } : stroke,
    );
  }

  /** Removes strokes, on whichever pages they are; returns the pages changed. */
  remove(ids: readonly string[]): string[] {
    return this.edit((stroke) => (ids.includes(stroke.id) ? null : stroke));
  }

  /** One undo step over every page it changes; null removes a stroke. */
  private edit(change: (stroke: InkStroke) => InkStroke | null): string[] {
    const edits = new Map<string, InkStroke[]>();
    for (const page of this.pageKeys()) {
      const strokes = this.strokes(page);
      const next = strokes.flatMap((stroke) => change(stroke) ?? []);
      if (next.length !== strokes.length || next.some((stroke, i) => stroke !== strokes[i])) {
        edits.set(page, next);
      }
    }
    if (edits.size) this.commit(edits);
    return [...edits.keys()];
  }

  /** Takes back the last edit of these pages, and what the same edit did on others. */
  undo(...pages: string[]) {
    this.revert(this.lastEdit(pages), 'undo', 'redo');
  }

  redo(...pages: string[]) {
    if (this.canRedo(...pages)) {
      this.revert(Math.min(...this.steps(pages, 'redo')), 'redo', 'undo');
    }
  }

  canUndo(...pages: string[]) {
    return this.steps(pages, 'undo').length > 0;
  }

  /** What was undone before a newer edit is gone. */
  canRedo(...pages: string[]) {
    const steps = this.steps(pages, 'redo');
    return steps.length > 0 && Math.min(...steps) > this.lastEdit(pages);
  }

  /** The step each page would take back, or make again, next. */
  private steps(pages: string[], stack: 'undo' | 'redo') {
    return pages.flatMap((page) => this.pages.get(page)?.[stack].at(-1)?.step ?? []);
  }

  private lastEdit(pages: string[]) {
    return Math.max(...this.steps(pages, 'undo'));
  }

  private revert(step: number, from: 'undo' | 'redo', to: 'undo' | 'redo') {
    const states = [...this.pages.values()].filter((state) => state[from].at(-1)?.step === step);
    if (!states.length) return;
    for (const state of states) {
      const { strokes } = state[from].pop()!;
      state[to].push({ strokes: state.strokes, step });
      this.replace(state, strokes);
    }
    this.notify();
  }

  private commit(edits: Map<string, InkStroke[]>) {
    const step = ++this.step;
    for (const [page, strokes] of edits) {
      const state = this.pages.get(page) ?? { strokes: [], undo: [], redo: [] };
      state.undo.push({ strokes: state.strokes, step });
      this.dropRedo(state);
      this.replace(state, strokes);
      this.pages.set(page, state);
    }
    this.notify();
  }

  private replace(state: PageState, strokes: InkStroke[]) {
    const [before, after] = [new Set(state.strokes), new Set(strokes)];
    for (const stroke of before) if (!after.has(stroke)) this.edited.add(drawingOf(stroke));
    for (const stroke of after) if (!before.has(stroke)) this.edited.add(drawingOf(stroke));
    state.strokes = strokes;
  }

  /** Forgets what a page could redo from an edit on, also where other pages shared it. */
  private dropRedo(state: PageState, from = 0) {
    const dropped = state.redo.map(({ step }) => step).filter((step) => step >= from);
    state.redo = state.redo.filter(({ step }) => step < from);
    for (const other of this.pages.values()) {
      const shared = other.redo.map(({ step }) => step).filter((step) => dropped.includes(step));
      if (shared.length) this.dropRedo(other, Math.min(...shared));
    }
  }

  private notify() {
    for (const fn of this.listeners) fn();
  }
}
