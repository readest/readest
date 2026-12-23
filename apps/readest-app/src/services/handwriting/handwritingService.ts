import { detectPenBackend, type PenBackend } from './capabilities';
import { HandwritingEditor } from './editor';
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
import type { InkAnchoring } from './anchor';

/** Where a stroke drawn over a scrolled view belongs. */
export interface InkTarget {
  page: string;
  /** The rect the page's ink is normalized to. */
  rect: PageRect;
  anchoring: InkAnchoring | null;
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

/** How close (CSS px) a tap must land to a stroke to count as on it. */
const HIT_SLOP_PX = 12;

/**
 * Strokes written in one burst, close together, share an anchor so a
 * handwritten word or note stays in one piece when its text reflows.
 */
const BURST_MS = 4000;
const BURST_GAP = 0.05;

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

/** A new drawing session id; it becomes the ink annotation's id. */
export const nextInkSession = () =>
  `ink-${Date.now().toString(36)}${(strokeCounter++).toString(36)}`;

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
  /** Binds reflowable strokes to their text; null for fixed layout. */
  private anchoring: InkAnchoring | null = null;
  private lastPin: { anchor: string; at: number; bounds: Bounds } | null = null;
  /** Scrolled views show many pages: routes each stroke to the one it is over. */
  private router: ((windowPoints: InkPoint[]) => InkTarget | null) | null = null;
  /** The drawing session new strokes belong to: one ink annotation each. */
  private session: string | undefined;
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

  setRouter(router: ((windowPoints: InkPoint[]) => InkTarget | null) | null) {
    this.router = router;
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

  /** Start a drawing session: strokes drawn from now on form one annotation. */
  setSession(session: string) {
    this.session = session;
  }

  /**
   * Finish the current drawing: strokes drawn after this form a new
   * annotation. True when the finished drawing has any ink.
   */
  endSession(): boolean {
    const session = this.session;
    const hasInk =
      !!session &&
      this.editor
        .pageKeys()
        .some((key) => this.editor.strokes(key).some((stroke) => stroke.session === session));
    this.session = nextInkSession();
    return hasInk;
  }

  /** Swap in the anchoring for the current layout: new strokes and taps go by it. */
  setAnchoring(anchoring: InkAnchoring | null) {
    this.anchoring = anchoring;
  }

  /**
   * Where a stored stroke is drawn now, page-normalized; null when hidden, as
   * on a screen of pages not shown, whose margin ink lies over this one (#8971).
   */
  private placeWith =
    (anchoring: InkAnchoring | null) =>
    (stroke: InkStroke): InkPoint[][] | null =>
      !stroke.anchor
        ? [stroke.points]
        : anchoring?.screenOf(stroke)?.shown === false
          ? null
          : (anchoring?.place(stroke) ?? null);

  private place = (stroke: InkStroke) => this.placeWith(this.anchoring)(stroke);

  /**
   * Where points (normalized to this session's rect) belong: the page the
   * router picks, re-normalized to it, or the current page.
   */
  private targetOf(points: InkPoint[]) {
    const here = { page: this.page, points, anchoring: this.anchoring, scale: 1 };
    if (!this.router) return here;
    const { left, top, width, height } = this.rect;
    const inWindow = points.map(([x, y, p]): InkPoint => {
      const w: InkPoint = [left + x * width, top + y * height];
      return p === undefined ? w : [w[0], w[1], p];
    });
    const target = this.router(inWindow);
    if (!target) return here;
    const r = target.rect;
    return {
      page: target.page,
      anchoring: target.anchoring,
      scale: width / r.width,
      points: inWindow.map(([x, y, p]): InkPoint => {
        const n: InkPoint = [(x - r.left) / r.width, (y - r.top) / r.height];
        return p === undefined ? n : [n[0], n[1], p];
      }),
    };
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

  clear() {
    this.editor.clear(this.page);
    this.onRender?.();
  }

  /** Whether the current page has any committed ink. */
  /** Whether the page shows any committed ink. */
  hasInk() {
    return this.editor.strokes(this.page).some((stroke) => this.place(stroke));
  }

  /** Whether a screen point (CSS px) lands on ink shown on this page. */
  hitTest(x: number, y: number): boolean {
    const p = screenToPage({ x, y }, this.rect);
    if (p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1) return false;
    return this.editor.hits(this.page, [p.x, p.y], HIT_SLOP_PX / this.rect.width, this.place);
  }

  /** Bind a finished stroke to the content under it, reusing the burst's anchor. */
  private pin(points: InkPoint[], anchoring: InkAnchoring | null) {
    if (!anchoring) return null;
    const bounds = boundsOf(points);
    const now = Date.now();
    const last = this.lastPin;
    const reuse =
      last && now - last.at < BURST_MS && boundsGap(bounds, last.bounds) < BURST_GAP
        ? last.anchor
        : undefined;
    const pinned = anchoring.pin(points, reuse);
    if (pinned) this.lastPin = { anchor: pinned.anchor, at: now, bounds };
    return pinned;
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
      if (path.length) {
        const target = this.targetOf(path);
        this.editor.erase(
          target.page,
          target.points,
          this.options.eraseRadiusFraction * target.scale,
          this.placeWith(target.anchoring),
        );
      }
      this.eraseTail = kind === 'end' ? null : (path[path.length - 1] ?? null);
      this.live = [];
      this.onRender?.();
      return;
    }
    if (this.selecting) {
      this.onSelectBatch(points, kind);
      return;
    }
    this.live.push(...points);
    if (kind === 'end' && this.live.length) {
      const target = this.targetOf(simplifyPoints(this.live));
      // Undo and redo follow the page last drawn on.
      this.page = target.page;
      const pinned = this.pin(target.points, target.anchoring);
      this.editor.addStroke(target.page, {
        id: nextStrokeId(),
        color: this.options.color,
        width: this.strokeWidth() * target.scale,
        ...this.toolField(),
        ...(this.session ? { session: this.session } : {}),
        ...pinned,
        points: roundPoints(pinned?.points ?? target.points),
      });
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
