import type { FoliateView } from '@/types/view';
import type { Point } from '@/utils/sel';
import { findContentAtPoint, toDocPoint, toWindowPoint } from './crossDocSelection';

type Overlayer = { hitTest: (point: Point) => [value?: string] };

// Finer than the overlayer's hit tolerance, so a fast stroke, whose samples lie
// far apart, can't jump over a highlight.
const STROKE_STEP_PX = 4;

const GESTURE_EVENTS = [
  'pointerdown',
  'pointermove',
  'pointerup',
  'pointercancel',
  'touchstart',
  'touchmove',
  'touchend',
  'touchcancel',
  'mousedown',
  'mousemove',
  'mouseup',
  'click',
  'contextmenu',
];

// An eraser tip. On Android also a contact that starts with the side button
// held, which MainActivity hands over as one (StylusBarrelEraser).
const isEraserContact = (ev: PointerEvent) =>
  ev.pointerType === 'pen' && (ev.button === 5 || (ev.buttons & 32) !== 0);

// Whether the pen can't be on the page any more. The page may have missed the
// lift itself, and must not stay blocked by a stroke that never ends.
const isPenUp = (ev: PointerEvent & Partial<TouchEvent>) =>
  (ev.type === 'pointerdown' && ev.pointerType !== 'touch') ||
  (ev.type === 'pointermove' && ev.pointerType === 'pen' && ev.buttons === 0) ||
  ((ev.type === 'touchend' || ev.type === 'touchcancel') && ev.touches?.length === 0);

/**
 * Reports the overlays that a stroke of the pen's eraser crossed on a page, once
 * the pen lifts. The page sees nothing of such a stroke, so it can't also select
 * text, turn the page or open what it touches.
 */
export const watchPenEraser = (
  doc: Document,
  {
    isEnabled,
    getContents,
    onErase,
  }: {
    isEnabled: () => boolean;
    getContents: () => ReturnType<FoliateView['renderer']['getContents']>;
    onErase: (values: string[]) => void;
  },
) => {
  let stroke: { pointerId: number; last: Point; values: Set<string> } | null = null;
  // Outlasts the stroke: the browser still sends its touchend and click.
  let isErasing = false;

  const collectAt = (point: Point, values: Set<string>) => {
    // The stroke may go on over the page of another section.
    const windowPoint = toWindowPoint(doc, point);
    const contents = getContents();
    const target = windowPoint && findContentAtPoint(contents, windowPoint);
    const targetPoint = target && toDocPoint(target.doc, windowPoint);
    if (!targetPoint) return;
    const overlayer = contents.find((c) => c.doc === target.doc)?.overlayer as
      | Overlayer
      | undefined;
    const [value] = overlayer?.hitTest(targetPoint) ?? [];
    if (value) values.add(value);
  };

  const extendStroke = ({ clientX: x, clientY: y }: PointerEvent) => {
    if (!stroke) return;
    const { last, values } = stroke;
    const steps = Math.max(1, Math.ceil(Math.hypot(x - last.x, y - last.y) / STROKE_STEP_PX));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      collectAt({ x: last.x + (x - last.x) * t, y: last.y + (y - last.y) * t }, values);
    }
    stroke.last = { x, y };
  };

  const handleEvent = (event: Event) => {
    const ev = event as PointerEvent;
    if (stroke && isPenUp(ev)) stroke = null;
    if (!stroke && (ev.type === 'pointerdown' || ev.type === 'pointermove')) {
      isErasing = ev.type === 'pointerdown' && isEraserContact(ev) && isEnabled();
      if (isErasing) {
        const last = { x: ev.clientX, y: ev.clientY };
        stroke = { pointerId: ev.pointerId, last, values: new Set() };
      }
    }
    if (!isErasing) return;
    ev.stopImmediatePropagation();
    if (ev.cancelable) ev.preventDefault();
    if (ev.pointerId !== stroke?.pointerId) return;

    if (ev.type === 'pointercancel') {
      stroke = null;
    } else if (ev.type === 'pointerdown' || ev.type === 'pointermove') {
      extendStroke(ev);
    } else if (ev.type === 'pointerup') {
      extendStroke(ev);
      const values = [...stroke.values];
      stroke = null;
      if (values.length > 0) onErase(values);
    }
  };

  // On the window, ahead of every listener on the page itself.
  for (const type of GESTURE_EVENTS) {
    doc.defaultView?.addEventListener(type, handleEvent, { capture: true, passive: false });
  }
};
