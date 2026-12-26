import { renderStrokes } from '@/services/handwriting/renderer';
import type { PageRect } from '@/services/handwriting/coords';
import type { InkStroke } from '@/services/handwriting/model';

/** The element a page or section is laid out in, and where it was when its ink was placed. */
export interface InkHost {
  element: HTMLElement;
  rect: PageRect;
  /** The part of it on screen; ink past this (in an outer margin) isn't painted in it. */
  visible: PageRect;
  /** Whether it clips what it holds: a section does, a fixed-layout page doesn't. */
  clips: boolean;
}

/** Paginated: the screen of pages a stroke's content is on, in window coordinates. */
export interface InkScreen {
  rect: PageRect;
  /** Whether it is the screen shown, or one before or after it. */
  shown: boolean;
}

/** A stroke where it shows now; paginated, with the screen of pages its content is on. */
export type PlacedStroke = InkStroke & {
  screen?: InkScreen;
  /** The mark of a folded margin note; `id` is the note's. */
  folded?: true;
};

/** Strokes normalized to one rect, in viewport coordinates. */
export interface InkLayer {
  strokes: PlacedStroke[];
  rect: PageRect;
  /** The page elements under committed ink; the stroke being drawn has none. */
  hosts?: InkHost[];
}

/** Whether a page the layer is on is on screen. */
export const isOnScreen = ({ hosts }: InkLayer) =>
  !hosts || hosts.some(({ visible }) => visible.width && visible.height);

interface Sheet {
  canvas: HTMLCanvasElement;
  painted: string;
}

/** The sheets in one host, on a grid that starts at `x`, `y` in it. */
interface SheetGrid {
  layout: string;
  x: number;
  y: number;
  sheets: Map<string, Sheet>;
}

/** How much of the next screen is painted ahead, for a swipe or scroll to bring in. */
const AHEAD = 0.5;

export const toRect = (r: DOMRect): PageRect => ({
  left: r.left,
  top: r.top,
  width: r.width,
  height: r.height,
});

const intersect = (a: PageRect, b: PageRect): PageRect => {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  return {
    left,
    top,
    width: Math.max(0, Math.min(a.left + a.width, b.left + b.width) - left),
    height: Math.max(0, Math.min(a.top + a.height, b.top + b.height) - top),
  };
};

const overlaps = (a: PageRect, b: PageRect) =>
  a.left < b.left + b.width &&
  a.left + a.width > b.left &&
  a.top < b.top + b.height &&
  a.top + a.height > b.top;

/** The host of the ink over a section's or page's frame. */
export const inkHostOf = (frame: Element): InkHost[] => {
  const element = frame.parentElement;
  if (!element) return [];
  const rect = toRect(element.getBoundingClientRect());
  const clip = element.parentElement?.getBoundingClientRect();
  const visible = clip ? intersect(rect, toRect(clip)) : rect;
  return [{ element, rect, visible, clips: getComputedStyle(element).overflow === 'hidden' }];
};

/**
 * The whole device pixels a host's sheets cover inside `start`..`end`. A
 * section's clip lands on the nearest ones, and its sheets reach past it; a
 * page doesn't clip, and its sheets stop at the last whole pixel inside it.
 */
export const sheetEdges = (clips: boolean, dpr: number) => {
  const [toStart, toEnd] = clips ? [Math.round, Math.round] : [Math.ceil, Math.floor];
  return (start: number, end: number) => [toStart(start * dpr) / dpr, toEnd(end * dpr) / dpr];
};

/**
 * Committed ink, painted inside the page elements it belongs to. The paginator
 * moves those for a drag, a page turn animation, a scroll or a zoomed page's
 * pan, some of it on the compositor, where no script can follow: ink on a
 * layer of its own trails the text (#8635).
 *
 * A section can be hundreds of screens long, so its ink goes on screen-sized
 * sheets, kept only around the part on screen and repainted only when the ink
 * on them changed.
 */
export class InkSheets {
  private grids = new Map<HTMLElement, SheetGrid>();

  paint(layers: InkLayer[], cell: PageRect, dpr: number) {
    // A wide page split in two has a layer for each half.
    const hosts = new Map<HTMLElement, { host: InkHost; layers: InkLayer[] }>();
    for (const layer of layers) {
      for (const host of layer.hosts ?? []) {
        const own = hosts.get(host.element);
        if (own) own.layers.push(layer);
        else hosts.set(host.element, { host, layers: [layer] });
      }
    }
    for (const { host, layers } of hosts.values()) this.paintHost(host, layers, cell, dpr);
    for (const element of this.grids.keys()) if (!hosts.has(element)) this.drop(element);
  }

  clear() {
    for (const element of this.grids.keys()) this.drop(element);
  }

  private drop(element: HTMLElement) {
    for (const { canvas } of this.grids.get(element)?.sheets.values() ?? []) canvas.remove();
    this.grids.delete(element);
  }

  private gridOf(
    element: HTMLElement,
    layout: string,
    host: PageRect,
    dpr: number,
    toStart: (n: number) => number,
  ) {
    const current = this.grids.get(element);
    if (current?.layout === layout) return current;
    this.drop(element);
    // A page can start at a fraction of a device pixel; sheets that did too
    // would be painted up to half a pixel off their ink's place.
    const toPixel = (n: number) => toStart(n * dpr) / dpr - n;
    const grid = { layout, x: toPixel(host.left), y: toPixel(host.top), sheets: new Map() };
    this.grids.set(element, grid);
    return grid;
  }

  private paintHost(
    { element, rect: host, clips }: InkHost,
    layers: InkLayer[],
    cell: PageRect,
    dpr: number,
  ) {
    const width = parseFloat(getComputedStyle(element).width);
    if (!width || !host.width || !cell.width || !cell.height) return;
    // A pinch scales the page, and the sheets in it, until the zoom commits.
    const scale = host.width / width;
    if (Math.abs(scale - 1) > 0.001 && this.grids.has(element)) return;
    const toLocal = (r: PageRect): PageRect => ({
      left: (r.left - host.left) / scale,
      top: (r.top - host.top) / scale,
      width: r.width / scale,
      height: r.height / scale,
    });
    const size = toLocal(host);
    const screen = toLocal(cell);

    // Whole device pixels, as the pages clip on.
    const snap = (n: number) => Math.round(n * dpr) / dpr;
    const place = (stroke: PlacedStroke, page: PageRect) => {
      const xs = stroke.points.map((p) => page.left + p[0] * page.width);
      const ys = stroke.points.map((p) => page.top + p[1] * page.height);
      // Every point, so a relayout that moves only some of them repaints.
      const at = xs.reduce(
        (hash, x, i) =>
          (Math.imul(hash, 31) + Math.round(x * 10) * 7 + Math.round(ys[i]! * 10)) | 0,
        0,
      );
      const pen = stroke.width * page.width;
      // Ink past its own screen of pages was drawn in the margin beside them,
      // and shows there only (#8971). Cut where the pages clip.
      const own = stroke.screen?.rect;
      const clip =
        own &&
        toLocal({
          left: snap(own.left),
          top: snap(own.top),
          width: snap(own.left + own.width) - snap(own.left),
          height: snap(own.top + own.height) - snap(own.top),
        });
      const inked = {
        left: Math.min(...xs) - pen,
        top: Math.min(...ys) - pen,
        width: Math.max(...xs) - Math.min(...xs) + 2 * pen,
        height: Math.max(...ys) - Math.min(...ys) + 2 * pen,
      };
      const bounds = clip ? intersect(inked, clip) : inked;
      const { left, top, width, height } = bounds;
      const key = [left, top, width, height, pen].map((n) => n.toFixed(1));
      return {
        stroke,
        page,
        bounds,
        clip,
        key: [stroke.id, stroke.color, stroke.points.length, at, ...key].join(),
      };
    };
    const placed = layers.flatMap(({ strokes, rect }) => {
      const page = toLocal(rect);
      return strokes.map((stroke) => place(stroke, page));
    });

    const layout = [size.width, size.height, screen.width, screen.height].map((n) => n.toFixed(2));
    // Sheets lie on whole device pixels, so neighbours share an edge. A section
    // clips them to itself, so they cover its edges; a fixed-layout page doesn't
    // and would scroll to what stuck out, so there they stay within.
    const [toStart, toEnd] = clips ? [Math.floor, Math.ceil] : [Math.ceil, Math.floor];
    const grid = this.gridOf(element, [...layout, dpr].join(), host, dpr, toStart);
    const edge = (i: number, step: number, start: number, end: number) =>
      start + Math.min(Math.round(i * step * dpr), toEnd((end - start) * dpr)) / dpr;
    const range = (start: number, step: number, end: number) => {
      const first = Math.max(0, Math.floor(start / step - AHEAD));
      const last = Math.min(Math.ceil(end / step), Math.ceil(start / step + 1 + AHEAD));
      return Array.from({ length: Math.max(0, last - first) }, (_, i) => first + i);
    };
    const old = grid.sheets;
    grid.sheets = new Map();
    for (const row of range(screen.top, screen.height, size.height)) {
      for (const column of range(screen.left, screen.width, size.width)) {
        const left = edge(column, screen.width, grid.x, size.width);
        const top = edge(row, screen.height, grid.y, size.height);
        const area = {
          left,
          top,
          width: edge(column + 1, screen.width, grid.x, size.width) - left,
          height: edge(row + 1, screen.height, grid.y, size.height) - top,
        };
        const ink = placed.filter(({ bounds }) => overlaps(bounds, area));
        if (!ink.length) continue;
        const at = `${column},${row}`;
        const painted = ink.map(({ key }) => key).join(';');
        const sheet = old.get(at) ?? { canvas: this.addSheet(element, area, dpr), painted: '' };
        old.delete(at);
        grid.sheets.set(at, sheet);
        if (sheet.painted === painted) continue;
        sheet.painted = painted;
        const ctx = sheet.canvas.getContext('2d');
        if (!ctx) continue;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, area.width, area.height);
        for (const { stroke, page, clip } of ink) {
          ctx.save();
          if (clip) {
            ctx.beginPath();
            ctx.rect(clip.left - left, clip.top - top, clip.width, clip.height);
            ctx.clip();
          }
          renderStrokes(
            ctx,
            [stroke],
            { ...page, left: page.left - left, top: page.top - top },
            false,
          );
          ctx.restore();
        }
      }
    }
    for (const { canvas } of old.values()) canvas.remove();
  }

  private addSheet(element: HTMLElement, area: PageRect, dpr: number) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(area.width * dpr);
    canvas.height = Math.round(area.height * dpr);
    Object.assign(canvas.style, {
      position: 'absolute',
      left: `${area.left}px`,
      top: `${area.top}px`,
      width: `${area.width}px`,
      height: `${area.height}px`,
      pointerEvents: 'none',
    });
    element.append(canvas);
    return canvas;
  }
}
