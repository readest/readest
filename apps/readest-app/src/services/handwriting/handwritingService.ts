import { detectPenBackend, type PenBackend } from './capabilities';
import { drawingOf, HandwritingEditor } from './editor';
import {
  DEFAULT_HANDWRITING_COLOR,
  DEFAULT_HANDWRITING_WIDTH,
  PEN_MAX_SCALING_WIDTH,
  simplifyPoints,
  roundPoints,
  type InkPoint,
  type InkStroke,
  type InkTool,
} from './model';
import { screenToPage, type PageRect } from './coords';
import { isNoteShape, type InkAnchoring, type PinnedInk } from './anchor';

/** The page or section a stroke is drawn over, and where that is. */
export interface InkTarget {
  page: string;
  /** The rect the page's ink is normalized to, in viewport coordinates. */
  rect: PageRect;
  /** Binds reflowable strokes to their text. */
  anchoring?: InkAnchoring | null;
  /** Fixed layout: the drawing all new ink on the page goes in. */
  drawing?: string;
}
import {
  PointerHandwritingBackend,
  type InkGesture,
  type PointerBatchKind,
} from './pointerBackend';
import { BooxHandwritingBackend, queryPenCapabilities, type BooxPen } from './booxBackend';
import { isTauriAppPlatform } from '@/services/environment';
import { getOSPlatform } from '@/utils/misc';

export interface HandwritingOptions {
  tool: InkTool;
  color: string;
  widthFraction: number; // pen width as a fraction of page width
  eraseRadiusFraction: number;
}

const DEFAULT_OPTIONS: HandwritingOptions = {
  tool: 'pen',
  color: DEFAULT_HANDWRITING_COLOR,
  widthFraction: DEFAULT_HANDWRITING_WIDTH,
  eraseRadiusFraction: 0.012,
};

/**
 * Eraser radius as a multiple of the pen width, so the eraser covers roughly
 * the stroke it is removing instead of a fixed 1.2% of page width that stays
 * the same size whatever pen is selected.
 */
const ERASER_WIDTH_RATIO = 3;

/**
 * Strokes written in one burst, close together, are one drawing and share an
 * anchor, so a handwritten word stays in one piece when its text reflows.
 */
const BURST_MS = 4000;
const BURST_GAP = 0.05;
/** How many of a burst's last strokes a new one can make a figure with. */
const BURST_SIZE = 8;
/** How near (CSS px) a mark on text comes to an older one to join its drawing. */
const JOIN_REACH = 2;

type Bounds = [number, number, number, number];

const boundsOf = (points: InkPoint[]): Bounds => {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};

const boundsGap = (a: Bounds, b: Bounds) =>
  Math.max(0, a[0] - b[2], b[0] - a[2], a[1] - b[3], b[1] - a[3]);

let strokeCounter = 0;
const nextStrokeId = () => `s${Date.now().toString(36)}${(strokeCounter++).toString(36)}`;

const nextDrawingId = () => `ink-${Date.now().toString(36)}${(strokeCounter++).toString(36)}`;

/** Sessions reading the pen now. The native layer serves one page, so only a lone session uses it. */
const attached = new Set<HandwritingService>();

/**
 * Owns one page's live drawing session: picks BOOX raw drawing or the
 * generic pointer backend per detectPenBackend, and turns whichever
 * backend's point batches into InkStroke edits on the given editor. React
 * components never talk to a backend directly.
 */
export class HandwritingService {
  private editor: HandwritingEditor;
  private page: string;
  /** The page being read; `page` can be another one on screen, drawn on last. */
  private pageRead: string;
  /** Other pages whose selected ink was changed since the last page turn; undo reaches them too. */
  private changedPages = new Set<string>();
  /** The last stroke stored: a burst goes on from it. */
  private last:
    | (Pick<PinnedInk, 'shape'> & {
        page: string;
        drawing: string;
        /** The strokes of its burst. */
        ids: string[];
        at: number;
        bounds: Bounds;
      })
    | null = null;
  /** Several pages or sections can show at once: which one a stroke is over. */
  private router: ((points: InkPoint[]) => InkTarget | null) | null = null;
  /** The strokes shown within `reach` px of a path. */
  private inkAt: (path: InkPoint[], reach: number) => string[] = () => [];
  private options: HandwritingOptions;
  private backend: PenBackend | null = null;
  /** Counts attaches and detaches, so a detach ends an attach still under way. */
  private attachment = 0;
  private pointer = new PointerHandwritingBackend();
  private boox = new BooxHandwritingBackend();
  private live: InkPoint[] = [];
  private liveErase = false;
  /** Select mode: the pen drags a box, whose two corners are the live points. */
  private selecting = false;
  private selectListener: ((box: PageRect) => void) | null = null;
  /** Last eraser sample, so consecutive batches erase along a connected path. */
  private eraseTail: InkPoint | null = null;
  private rect: PageRect;
  private onRender: (() => void) | null = null;
  private obstructions: () => PageRect[] = () => [];

  constructor(
    editor: HandwritingEditor,
    page: string,
    rect: PageRect,
    options?: Partial<HandwritingOptions>,
  ) {
    this.editor = editor;
    this.page = page;
    this.pageRead = page;
    this.rect = rect;
    this.options = { ...DEFAULT_OPTIONS, ...options };
  }

  /** The in-progress stroke; committed ink is painted in the pages it is on. */
  liveStrokes(): InkStroke[] {
    if (this.live.length === 0 || this.liveErase || this.selecting) return [];
    if (this.paintedNatively()) return [];
    return [this.liveStroke()];
  }

  /** The stroke under the pen shows in the app's own layer, over the page. */
  private paintedNatively() {
    return this.backend === 'native-ink' && this.pointer.penDown;
  }

  /** Whether a finger's swipe turns the page, now that a pen draws. */
  turnsBySwipe() {
    return this.backend !== 'boox' && this.pointer.penSeen;
  }

  /** Both take points in viewport coordinates. */
  setPages(
    router: (points: InkPoint[]) => InkTarget | null,
    inkAt: (path: InkPoint[], reach: number) => string[],
  ) {
    this.router = router;
    this.inkAt = inkAt;
  }

  /** The ink width as a fraction of this session's rect. A marker band follows the page. */
  private strokeWidth() {
    const { tool, widthFraction } = this.options;
    const { width } = this.rect;
    if (tool === 'marker' || width <= PEN_MAX_SCALING_WIDTH) return widthFraction;
    return (widthFraction * PEN_MAX_SCALING_WIDTH) / width;
  }

  private liveStroke(): InkStroke {
    return {
      id: '__live__',
      color: this.options.color,
      width: this.strokeWidth(),
      ...this.toolField(),
      points: this.live,
    };
  }

  /** Marker ink says so; pen ink stays as it always was stored. */
  private toolField() {
    return this.options.tool === 'marker' ? { tool: 'marker' as const } : {};
  }

  onNeedsRender(fn: () => void) {
    this.onRender = fn;
  }

  updateRect(rect: PageRect) {
    this.rect = rect;
    this.restartBoox();
  }

  /**
   * Change the pen mid-session. Only affects strokes started afterwards —
   * committed ink keeps the color and width it was drawn with.
   *
   * The BOOX pen reads its color and width from native start-time arguments,
   * so it has to be re-issued; the pointer backend reads this.options per
   * stroke and needs nothing.
   */
  setOptions(options: Partial<HandwritingOptions>) {
    // The eraser tracks the tool: a few pen widths, or one marker band.
    const width = options.widthFraction ?? this.options.widthFraction;
    const tool = options.tool ?? this.options.tool;
    this.options = {
      ...this.options,
      ...options,
      eraseRadiusFraction: Math.max(
        width * (tool === 'marker' ? 1 : ERASER_WIDTH_RATIO),
        DEFAULT_OPTIONS.eraseRadiusFraction,
      ),
    };
    this.restartBoox();
    this.onRender?.();
  }

  /** What lies over the page and takes taps, in viewport CSS px: the drawing bars. */
  setObstructions(obstructions: () => PageRect[]) {
    this.obstructions = obstructions;
    this.restartBoox();
  }

  /** The bars over the page changed size or number. */
  refreshObstructions() {
    this.restartBoox();
  }

  private booxPen(): BooxPen {
    return {
      strokeWidth: this.strokeWidth() * this.rect.width,
      strokeColor: this.options.color,
      marker: this.options.tool === 'marker',
      // The box isn't ink: the native pen reports its path and paints nothing.
      erasing: this.liveErase || this.selecting,
      excludes: this.obstructions(),
    };
  }

  /** The BOOX pen takes its region and pen at start time only. */
  private restartBoox() {
    if (this.backend !== 'boox' && this.backend !== 'native-ink') return;
    void this.boox
      .update(this.rect, this.booxPen())
      .catch((err) => console.warn('Failed to update BOOX pen:', err));
  }

  /**
   * Swap in a different ink store (an import just merged one into the book
   * config) and repaint. The in-progress stroke belongs to the store being
   * discarded, so it goes too.
   */
  setEditor(editor: HandwritingEditor) {
    this.editor = editor;
    this.live = [];
    this.onRender?.();
  }

  /** Points of this session's rect in viewport coordinates. */
  private toViewport(points: InkPoint[]) {
    const { left, top, width, height } = this.rect;
    return points.map(([x, y, p]): InkPoint => {
      const at: InkPoint = [left + x * width, top + y * height];
      return p === undefined ? at : [at[0], at[1], p];
    });
  }

  /** Retarget the session at a new page (page turn / section change). */
  setPage(page: string) {
    if (page !== this.pageRead) this.changedPages.clear();
    this.pageRead = page;
    if (page === this.page) return;
    // With no ink on either page and no stroke in progress the canvas stays
    // empty: no repaint (every turn of a PDF is a page change).
    const repaint =
      this.live.length > 0 ||
      this.editor.strokes(this.page).length > 0 ||
      this.editor.strokes(page).length > 0;
    this.page = page;
    // An in-progress stroke belongs to the page it started on; drop it rather
    // than committing it to the page the reader just turned to.
    this.live = [];
    if (repaint) this.onRender?.();
  }

  onGesture(listener: (gesture: InkGesture) => void) {
    this.pointer.onGesture((gesture) => {
      if (gesture.action === 'undo') this.undo();
      else if (gesture.action === 'redo') this.redo();
      else listener(gesture);
    });
  }

  async attach(el: HTMLElement) {
    const attachment = ++this.attachment;
    attached.add(this);
    const backend = await detectPenBackend({
      queryNative:
        isTauriAppPlatform() && getOSPlatform() === 'android' ? () => queryPenCapabilities() : null,
      hasPointerEvents: typeof window !== 'undefined' && 'PointerEvent' in window,
      isEink: typeof window !== 'undefined' && !!window.__READEST_IS_EINK,
    });
    if (attachment !== this.attachment) return;
    this.backend = backend;

    const toPage = (x: number, y: number): InkPoint => {
      const p = screenToPage({ x, y }, this.rect, { clamp: true });
      return [p.x, p.y];
    };

    if (this.backend === 'boox') {
      this.boox.onBatch((points, kind, erase) => this.onBatch(points, kind, erase));
      await this.boox.start(this.rect, toPage, this.booxPen());
    } else if (this.backend !== 'none') {
      this.pointer.onBatch((points, kind, erase) => this.onBatch(points, kind, erase));
      this.pointer.attach(el, toPage);
      if (this.backend !== 'native-ink') return;
      if (attached.size > 1) {
        for (const session of attached) await session.dropNativeInk();
        return;
      }
      try {
        await this.boox.start(this.rect, toPage, this.booxPen());
      } catch (err) {
        console.warn('Failed to start native ink:', err);
        await this.dropNativeInk();
      }
    }
  }

  /** Paint the pen's stroke in the page from now on. */
  private async dropNativeInk() {
    if (this.backend !== 'native-ink') return;
    this.backend = 'pointer';
    await this.boox.stop().catch(() => {});
  }

  async detach() {
    this.attachment++;
    attached.delete(this);
    this.pointer.detach();
    if (this.backend === 'boox' || this.backend === 'native-ink') await this.boox.stop();
  }

  setEraseMode(erase: boolean) {
    if (erase === this.liveErase) return;
    this.liveErase = erase;
    this.restartBoox();
  }

  /** Turn the box select on or off. */
  setSelectMode(selecting: boolean) {
    if (selecting === this.selecting) return;
    this.selecting = selecting;
    this.live = [];
    this.restartBoox();
    this.onRender?.();
  }

  /** The box being dragged, in viewport coordinates. */
  selectBox(): PageRect | null {
    if (!this.selecting || !this.live.length) return null;
    const [left, top, right, bottom] = boundsOf(this.live);
    const { rect } = this;
    return {
      left: rect.left + left * rect.width,
      top: rect.top + top * rect.height,
      width: (right - left) * rect.width,
      height: (bottom - top) * rect.height,
    };
  }

  /** Called with the box, in viewport coordinates, when its drag ends; a tap's has no size. */
  onSelect(listener: (box: PageRect) => void) {
    this.selectListener = listener;
  }

  recolor(ids: readonly string[], color: string) {
    this.edited(this.editor.recolor(ids, color));
  }

  remove(ids: readonly string[]) {
    this.edited(this.editor.remove(ids));
  }

  private edited(pages: string[]) {
    for (const page of pages) this.changedPages.add(page);
    this.onRender?.();
  }

  undo() {
    this.editor.undo(this.page, ...this.changedPages);
    this.onRender?.();
  }

  redo() {
    this.editor.redo(this.page, ...this.changedPages);
    this.onRender?.();
  }

  /** Whether there is an edit to take back, or to make again, on this page. */
  canUndo() {
    return this.editor.canUndo(this.page, ...this.changedPages);
  }

  canRedo() {
    return this.editor.canRedo(this.page, ...this.changedPages);
  }

  /** The drawing of a mark on text that this one touches. */
  private drawingAt(page: string, points: InkPoint[]) {
    const touched = new Set(this.inkAt(points, JOIN_REACH));
    const mark = this.editor
      .strokes(page)
      .findLast(({ id, shape }) => touched.has(id) && !isNoteShape(shape));
    return mark && drawingOf(mark);
  }

  /** Stores a finished stroke on the page it is over, in the drawing it belongs to. */
  private commit(live: InkPoint[]) {
    const points = this.toViewport(live);
    const { page, rect, anchoring, drawing } = this.router?.(points) ?? {
      page: this.page,
      rect: this.rect,
    };
    const onPage = points.map(([x, y, p]): InkPoint => {
      const at: InkPoint = [(x - rect.left) / rect.width, (y - rect.top) / rect.height];
      return p === undefined ? at : [at[0], at[1], p];
    });
    const bounds = boundsOf(onPage);
    const now = Date.now();
    const last = this.last;
    const burst =
      last?.page === page && now - last.at < BURST_MS && boundsGap(bounds, last.bounds) < BURST_GAP
        ? last
        : null;
    const recent = new Set(burst?.ids);
    const near = new Set([...recent, ...this.inkAt(points, BURST_GAP * rect.width)]);
    const { joins, changes, ...pinned }: Omit<PinnedInk, 'anchor'> & { anchor?: string } =
      anchoring?.pin(
        onPage,
        this.editor.strokes(page).filter((stroke) => near.has(stroke.id)),
        recent,
      ) ?? { points: onPage };
    const session =
      drawing ??
      joins?.drawing ??
      (isNoteShape(pinned.shape)
        ? null
        : (!isNoteShape(burst?.shape) && burst?.drawing) || this.drawingAt(page, points)) ??
      nextDrawingId();
    const id = nextStrokeId();
    this.last = {
      page,
      shape: pinned.shape,
      drawing: session,
      ids: [...recent, id].slice(-BURST_SIZE),
      at: now,
      bounds,
    };

    // Undo and redo reach every page drawn on since the last page turn.
    this.page = page;
    this.changedPages.add(page);
    this.editor.addStroke(
      page,
      {
        id,
        color: this.options.color,
        width: (this.strokeWidth() * this.rect.width) / rect.width / (joins?.scale ?? 1),
        ...this.toolField(),
        ...(drawing ? { space: 'page' as const } : {}),
        session,
        ...pinned,
        points: roundPoints(pinned.points),
      },
      changes?.map((stroke) => ({ ...stroke, points: roundPoints(stroke.points) })),
    );
  }

  private onBatch(points: InkPoint[], kind: PointerBatchKind, erase: boolean) {
    if (kind === 'cancel') {
      this.live = [];
      this.eraseTail = null;
      this.onRender?.();
      return;
    }
    if (erase || this.liveErase) {
      const path = this.eraseTail ? [this.eraseTail, ...points] : points;
      this.eraseTail = kind === 'end' ? null : (path[path.length - 1] ?? null);
      this.live = [];
      const radius = this.options.eraseRadiusFraction * this.rect.width;
      this.remove(path.length ? this.inkAt(this.toViewport(path), radius) : []);
      return;
    }
    if (this.selecting) {
      this.onSelectBatch(points, kind);
      return;
    }
    this.live.push(...points);
    if (kind === 'end' && this.live.length) {
      this.commit(simplifyPoints(this.live));
      this.live = [];
    } else if (this.paintedNatively()) return;
    this.onRender?.();
  }

  /** The box runs from where the pen came down to where it is. */
  private onSelectBatch(points: InkPoint[], kind: PointerBatchKind) {
    const path = [...this.live, ...points];
    this.live = path.length ? [path[0]!, path[path.length - 1]!] : [];
    if (kind === 'end') {
      const box = this.selectBox();
      this.live = [];
      if (box) this.selectListener?.(box);
    }
    this.onRender?.();
  }
}
