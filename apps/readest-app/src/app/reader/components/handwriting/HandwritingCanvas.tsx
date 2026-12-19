import React, { useEffect, useRef } from 'react';

import { renderStrokes } from '@/services/handwriting/renderer';
import type { PageRect } from '@/services/handwriting/coords';
import { InkSheets, sheetEdges, type InkLayer } from '../../utils/inkSheets';

interface HandwritingCanvasProps {
  /** Ink to draw, each layer normalized to its own rect in viewport coordinates. */
  layers: InkLayer[];
  /** The renderer's layer that moves with the pages, where it was when the ink was placed. */
  outer?: { element: HTMLElement; rect: PageRect } | null;
  /** The overlay's own bounds; the canvas covers it. */
  cellRect: PageRect;
  interactive: boolean;
  overlayRef: (el: HTMLDivElement | null) => void;
  attach: (el: HTMLElement | null) => void;
  detach: () => void;
}

/**
 * Renders the in-progress stroke on a canvas positioned over the reader
 * viewport, and committed ink on sheets inside the page it belongs to. What
 * reaches past the page, into an outer margin, shows from a canvas in the
 * renderer's layer that moves with the pages (or, in a renderer without one,
 * on the overlay canvas). Purely a rendering + input-capture surface: all state
 * lives in useHandwriting/HandwritingService, so this re-renders on prop
 * changes only, never on its own timers.
 */
const HandwritingCanvas: React.FC<HandwritingCanvasProps> = ({
  layers,
  outer,
  cellRect,
  interactive,
  overlayRef,
  attach,
  detach,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sheetsRef = useRef(new InkSheets());
  const besideRef = useRef<HTMLCanvasElement | null>(null);
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;

  useEffect(() => {
    const sheets = sheetsRef.current;
    return () => {
      sheets.clear();
      besideRef.current?.remove();
    };
  }, []);

  useEffect(() => {
    sheetsRef.current.paint(layers, cellRect, dpr);
    /** A canvas's context, cleared, sized to the cell in CSS px. */
    const cover = (canvas: HTMLCanvasElement | null) => {
      const ctx = canvas?.getContext('2d');
      if (!canvas || !ctx) return null;
      canvas.width = Math.max(1, Math.round(cellRect.width * dpr));
      canvas.height = Math.max(1, Math.round(cellRect.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cellRect.width, cellRect.height);
      return ctx;
    };
    const overlay = cover(canvasRef.current);
    if (!overlay) return;
    // A page off screen keeps its ink: none of it goes in the margins
    // beside the page on screen.
    const shown = layers.filter(
      ({ hosts }) => !hosts || hosts.some(({ visible }) => visible.width && visible.height),
    );
    // Committed ink goes over the cell in the renderer's layer that moves with
    // the pages too, so a drag or a turn moves what shows beside them with its
    // page (#8644). The layer shows only beside the pages: all of it goes there,
    // for what a turn carries out of the pages.
    let beside: HTMLCanvasElement | null = null;
    if (outer && shown.some(({ hosts, strokes }) => hosts && strokes.length)) {
      beside = besideRef.current ??= document.createElement('canvas');
      if (beside.parentElement !== outer.element) outer.element.append(beside);
      Object.assign(beside.style, {
        position: 'absolute',
        left: `${cellRect.left - outer.rect.left}px`,
        top: `${cellRect.top - outer.rect.top}px`,
        width: `${cellRect.width}px`,
        height: `${cellRect.height}px`,
      });
    } else {
      besideRef.current?.remove();
    }
    const besideCtx = cover(beside);
    for (const { strokes, rect, hosts } of shown) {
      const ctx = (hosts && besideCtx) || overlay;
      ctx.save();
      // On the overlay, leave out what the sheets in the page paint, to the
      // device pixel; the layer leaves it out itself.
      for (const { visible, clips } of ctx === overlay ? (hosts ?? []) : []) {
        const edges = sheetEdges(clips, dpr);
        const [left, right] = edges(visible.left, visible.left + visible.width);
        const [top, bottom] = edges(visible.top, visible.top + visible.height);
        ctx.beginPath();
        ctx.rect(0, 0, cellRect.width, cellRect.height);
        ctx.rect(left! - cellRect.left, top! - cellRect.top, right! - left!, bottom! - top!);
        ctx.clip('evenodd');
      }
      renderStrokes(
        ctx,
        // Ink of a screen of pages not shown isn't beside the pages shown (#8971).
        strokes.filter(({ screen }) => screen?.shown !== false),
        {
          left: rect.left - cellRect.left,
          top: rect.top - cellRect.top,
          width: rect.width,
          height: rect.height,
        },
        false,
      );
      ctx.restore();
    }
  }, [layers, outer, cellRect, dpr]);

  useEffect(() => {
    if (!interactive) return;
    const el = canvasRef.current;
    void attach(el);
    return () => {
      void detach();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [interactive]);

  // With no ink on the page and the pen off there is nothing to show. Painted
  // anyway, this cell-wide layer kept Chromium from seeing the pointer over
  // scrolled mode's overlay scrollbar, which faded mid-drag and lost the drag
  // (#7796). `visibility` keeps the box laid out, so `cellRect` still measures.
  const idle = !interactive && layers.every((layer) => layer.strokes.length === 0);

  return (
    <div
      ref={overlayRef}
      className='pointer-events-none absolute inset-0'
      style={{
        touchAction: interactive ? 'none' : undefined,
        visibility: idle ? 'hidden' : undefined,
      }}
    >
      <canvas
        ref={canvasRef}
        className={interactive ? 'pointer-events-auto absolute inset-0' : 'absolute inset-0'}
        style={{
          width: cellRect.width,
          height: cellRect.height,
          touchAction: 'none',
          // Nothing to select here; keeps iOS selection gestures off the Pencil.
          userSelect: 'none',
          WebkitUserSelect: 'none',
          WebkitTouchCallout: 'none',
        }}
      />
    </div>
  );
};

export default HandwritingCanvas;
