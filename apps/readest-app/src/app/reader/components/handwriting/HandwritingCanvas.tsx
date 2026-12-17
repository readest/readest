import React, { useEffect, useRef } from 'react';

import { renderStrokes } from '@/services/handwriting/renderer';
import type { PageRect } from '@/services/handwriting/coords';
import { InkSheets, sheetEdges, type InkLayer } from '../../utils/inkSheets';

interface HandwritingCanvasProps {
  /** Ink to draw, each layer normalized to its own rect in viewport coordinates. */
  layers: InkLayer[];
  /** The overlay's own bounds; the canvas covers it. */
  cellRect: PageRect;
  interactive: boolean;
  overlayRef: (el: HTMLDivElement | null) => void;
  attach: (el: HTMLElement | null) => void;
  detach: () => void;
}

/**
 * Renders the in-progress stroke on a canvas positioned over the reader
 * viewport, and committed ink on sheets inside the page it belongs to; the
 * canvas takes only what reaches past the page, into an outer margin. Purely
 * a rendering + input-capture surface: all state lives in
 * useHandwriting/HandwritingService, so this re-renders on prop changes only,
 * never on its own timers.
 */
const HandwritingCanvas: React.FC<HandwritingCanvasProps> = ({
  layers,
  cellRect,
  interactive,
  overlayRef,
  attach,
  detach,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sheetsRef = useRef(new InkSheets());
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;

  useEffect(() => {
    const sheets = sheetsRef.current;
    return () => sheets.clear();
  }, []);

  useEffect(() => {
    sheetsRef.current.paint(layers, cellRect, dpr);
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    canvas.width = Math.max(1, Math.round(cellRect.width * dpr));
    canvas.height = Math.max(1, Math.round(cellRect.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cellRect.width, cellRect.height);
    for (const { strokes, rect, hosts } of layers) {
      // A page off screen keeps its ink: none of it goes in the margins
      // beside the page on screen.
      if (hosts && !hosts.some(({ visible }) => visible.width && visible.height)) continue;
      ctx.save();
      for (const { visible, clips } of hosts ?? []) {
        // Leave out what the sheets in the page paint, to the device pixel.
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
        strokes,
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
  }, [layers, cellRect, dpr]);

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
