import clsx from 'clsx';
import React, { useState, useRef, useEffect, useMemo } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { useKeyDownActions } from '@/hooks/useKeyDownActions';
import { Insets } from '@/types/misc';
import { sanitizeBookFragment } from '@/services/transformers/sanitizer';
import ZoomControls from './ZoomControls';

interface TableViewerProps {
  gridInsets: Insets;
  html: string | null;
  isDarkMode: boolean;
  onClose: () => void;
}

const MIN_SCALE = 0.5;
const MAX_SCALE = 4;
const ZOOM_SPEED = 0.1;

const TableViewer: React.FC<TableViewerProps> = ({ gridInsets, html, isDarkMode, onClose }) => {
  const _ = useTranslation();
  const [scale, setScale] = useState(1);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  // The scale and position last set, ahead of the render: a phone sends more
  // than one touch move per frame, and each must start from where the last one
  // left the table.
  const scaleRef = useRef(1);
  const positionRef = useRef({ x: 0, y: 0 });
  const updateScale = (newScale: number) => {
    scaleRef.current = newScale;
    setScale(newScale);
  };
  const updatePosition = (newPosition: { x: number; y: number }) => {
    positionRef.current = newPosition;
    setPosition(newPosition);
  };
  const [isDragging, setIsDragging] = useState(false);
  const [showZoomLabel, setShowZoomLabel] = useState(true);
  const dragStart = useRef({ x: 0, y: 0 });
  const wasDragging = useRef(false);
  const lastTouch = useRef({ x: 0, y: 0 });
  // Where a finger has scrolled the table within its box, before the browser
  // rounds it to whole pixels, so that slow moves add up.
  const touchScroll = useRef({ left: 0, top: 0 });
  const lastTouchDistance = useRef(0);
  const lastTouchMidpoint = useRef({ x: 0, y: 0 });
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const zoomLabelTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const safeHtml = useMemo(() => (html ? sanitizeBookFragment(html) : ''), [html]);
  // The same object on every render, or React would set the table again and a
  // touch on one of its cells would lose its target.
  const tableHtml = useMemo(() => ({ __html: safeHtml }), [safeHtml]);

  // Escape (desktop) and Android Back key → close the viewer.
  useKeyDownActions({ onCancel: onClose });

  const hideZoomLabelAfterDelay = () => {
    if (zoomLabelTimeoutRef.current) {
      clearTimeout(zoomLabelTimeoutRef.current);
    }
    setShowZoomLabel(true);
    zoomLabelTimeoutRef.current = setTimeout(() => {
      setShowZoomLabel(false);
    }, 2000);
  };

  const handleZoomIn = () => {
    const newScale = Math.min(scale + ZOOM_SPEED, MAX_SCALE);
    updateScale(newScale);
    hideZoomLabelAfterDelay();
  };

  const handleZoomOut = () => {
    const newScale = Math.max(scale - ZOOM_SPEED, MIN_SCALE);
    if (newScale <= 1) {
      updatePosition({ x: 0, y: 0 });
      updateScale(newScale);
    } else {
      updateScale(newScale);
    }
    hideZoomLabelAfterDelay();
  };

  const handleResetZoom = () => {
    updateScale(1);
    updatePosition({ x: 0, y: 0 });
    hideZoomLabelAfterDelay();
  };

  // Zooms in or out so that the part of the table at `from` on screen ends up
  // at `to`: under the pointer, or under the fingers as they move, as in the
  // image viewer.
  const zoomAt = (newScale: number, to: { x: number; y: number }, from = to) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (newScale <= 1 || !rect) {
      updatePosition({ x: 0, y: 0 });
    } else {
      // From the container's centre, where the table's transform starts.
      const [cx, cy] = [rect.left + rect.width / 2, rect.top + rect.height / 2];
      const change = newScale / scaleRef.current;
      const { x, y } = positionRef.current;
      updatePosition({
        x: to.x - cx - (from.x - cx - x) * change,
        y: to.y - cy - (from.y - cy - y) * change,
      });
    }
    updateScale(newScale);
    hideZoomLabelAfterDelay();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation();

    // Escape is handled by useKeyDownActions (also covers Android Back key).

    const isCtrlOrCmd = e.ctrlKey || e.metaKey;

    if (isCtrlOrCmd) {
      e.preventDefault();

      if (e.key === '=' || e.key === '+') {
        handleZoomIn();
      } else if (e.key === '-' || e.key === '_') {
        handleZoomOut();
      } else if (e.key === '0') {
        handleResetZoom();
      }
    }
  };

  useEffect(() => {
    containerRef.current?.focus();
    setTimeout(() => {
      hideZoomLabelAfterDelay();
    }, 0);

    return () => {
      if (zoomLabelTimeoutRef.current) {
        clearTimeout(zoomLabelTimeoutRef.current);
      }
    };
  }, []);

  const handleWheel = (e: React.WheelEvent) => {
    const isCtrlOrCmd = e.ctrlKey || e.metaKey;
    if (!isCtrlOrCmd) {
      return;
    }

    e.preventDefault();

    // A touchpad pinch comes as many steps of a few pixels, a wheel notch as one
    // of 100 pixels, or of some lines or a page.
    const steps = e.deltaMode ? e.deltaY : e.deltaY / 10;
    const delta = -ZOOM_SPEED * Math.max(-1, Math.min(1, steps));
    const newScale = Math.min(Math.max(scaleRef.current + delta, MIN_SCALE), MAX_SCALE);
    zoomAt(newScale, { x: e.clientX, y: e.clientY });
  };

  const midpoint = (a: React.Touch, b: React.Touch) => ({
    x: (a.clientX + b.clientX) / 2,
    y: (a.clientY + b.clientY) / 2,
  });

  const distanceBetween = (a: React.Touch, b: React.Touch) =>
    Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);

  const onTouchStart = (e: React.TouchEvent) => {
    const [touch1, touch2] = Array.from(e.touches);
    wasDragging.current = false;
    if (touch1 && touch2) {
      setIsDragging(true);
      lastTouchDistance.current = distanceBetween(touch1, touch2);
      lastTouchMidpoint.current = midpoint(touch1, touch2);
      hideZoomLabelAfterDelay();
    } else if (touch1 && scaleRef.current > 1) {
      setIsDragging(true);
      startPan(touch1);
    }
  };

  const startPan = (touch: React.Touch) => {
    lastTouch.current = { x: touch.clientX, y: touch.clientY };
    const { scrollLeft = 0, scrollTop = 0 } = contentRef.current ?? {};
    touchScroll.current = { left: scrollLeft, top: scrollTop };
  };

  // A finger scrolls the table within its box first, then moves the box, so
  // the cells a wide table clips stay within reach once zoomed.
  const panBy = (dx: number, dy: number) => {
    const content = contentRef.current;
    const scale = scaleRef.current;
    let [x, y] = [dx, dy];
    if (content) {
      const clamp = (value: number, min: number, max: number) =>
        Math.min(Math.max(value, min), max);
      // A right-to-left box scrolls to the left of 0.
      const width = content.scrollWidth - content.clientWidth;
      const rtl = getComputedStyle(content).direction === 'rtl';
      const from = touchScroll.current;
      const to = {
        left: clamp(from.left - dx / scale, rtl ? -width : 0, rtl ? 0 : width),
        top: clamp(from.top - dy / scale, 0, content.scrollHeight - content.clientHeight),
      };
      content.scrollLeft = to.left;
      content.scrollTop = to.top;
      touchScroll.current = to;
      x -= (from.left - to.left) * scale;
      y -= (from.top - to.top) * scale;
    }
    updatePosition({ x: positionRef.current.x + x, y: positionRef.current.y + y });
  };

  const onTouchMove = (e: React.TouchEvent) => {
    const [touch1, touch2] = Array.from(e.touches);
    if (!isDragging || !touch1) return;
    wasDragging.current = true;
    if (touch2) {
      const distance = distanceBetween(touch1, touch2);
      // Fingers on one spot have no distance to zoom by yet.
      const change = lastTouchDistance.current ? distance / lastTouchDistance.current : 1;
      const newScale = Math.min(Math.max(scaleRef.current * change, MIN_SCALE), MAX_SCALE);
      const mid = midpoint(touch1, touch2);
      zoomAt(newScale, mid, lastTouchMidpoint.current);
      lastTouchDistance.current = distance;
      lastTouchMidpoint.current = mid;
    } else if (scaleRef.current > 1) {
      panBy(touch1.clientX - lastTouch.current.x, touch1.clientY - lastTouch.current.y);
      lastTouch.current = { x: touch1.clientX, y: touch1.clientY };
    }
  };

  // A finger left on the table after a pinch carries on as a pan from where it
  // is, and two left after a third lifts carry on the pinch from where they are.
  const onTouchEnd = (e: React.TouchEvent) => {
    const [touch, touch2] = Array.from(e.touches);
    if (touch && touch2) {
      lastTouchDistance.current = distanceBetween(touch, touch2);
      lastTouchMidpoint.current = midpoint(touch, touch2);
    } else if (touch) {
      startPan(touch);
    } else {
      setIsDragging(false);
    }
  };

  const handleContentMouseDown = (e: React.MouseEvent) => {
    if (isDragging || scale <= 1) return;
    e.stopPropagation();
    e.preventDefault();

    setIsDragging(true);
    wasDragging.current = false;
    dragStart.current = {
      x: e.clientX - positionRef.current.x,
      y: e.clientY - positionRef.current.y,
    };
  };

  const handleContentMouseMove = (e: React.MouseEvent) => {
    if (!isDragging || scale <= 1) return;
    e.preventDefault();

    wasDragging.current = true;
    const newX = e.clientX - dragStart.current.x;
    const newY = e.clientY - dragStart.current.y;

    updatePosition({ x: newX, y: newY });
  };

  const handleContentMouseUp = (e: React.MouseEvent) => {
    if (isDragging) {
      e.stopPropagation();
    }
    setIsDragging(false);
  };

  const handleContainerClick = () => {
    if (wasDragging.current) {
      wasDragging.current = false;
      return;
    }
    onClose();
  };

  const handleContentClick = (e: React.MouseEvent) => {
    e.stopPropagation();

    if (wasDragging.current) {
      wasDragging.current = false;
      return;
    }

    setShowZoomLabel((prev) => !prev);
  };

  const cursorStyle = scale > 1 ? (isDragging ? 'grabbing' : 'grab') : 'default';

  if (!html) return null;

  return (
    <div
      ref={containerRef}
      data-capture-blocking-overlay='true'
      tabIndex={-1}
      role='button'
      aria-label={_('Table viewer')}
      className='table-viewer fixed inset-0 z-50 flex items-center justify-center outline-hidden'
      // Two fingers zoom the table, not the window.
      style={{ touchAction: 'pan-x pan-y' }}
      onKeyDown={handleKeyDown}
      onWheel={handleWheel}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchEnd}
    >
      <div
        role='button'
        tabIndex={0}
        className='table-viewer-overlay absolute inset-0 not-eink:bg-black/50 eink:bg-base-100 not-eink:backdrop-blur-md'
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            onClose();
          }
        }}
      />
      <ZoomControls
        gridInsets={gridInsets}
        onClose={onClose}
        onZoomIn={handleZoomIn}
        onZoomOut={handleZoomOut}
        onReset={handleResetZoom}
      />

      <div
        role='presentation'
        className={clsx('relative flex h-full w-full items-center justify-center overflow-hidden')}
        onClick={handleContainerClick}
      >
        <div
          role='presentation'
          ref={contentRef}
          className='table-viewer-content max-h-full max-w-full transform-gpu select-none overflow-auto rounded-lg shadow-2xl'
          onClick={handleContentClick}
          onMouseDown={handleContentMouseDown}
          onMouseMove={handleContentMouseMove}
          onMouseUp={handleContentMouseUp}
          onMouseLeave={handleContentMouseUp}
          style={{
            transform: `scale(${scale}) translate(${position.x / scale}px, ${position.y / scale}px)`,
            transition: 'transform 0.05s ease-out',
            cursor: cursorStyle,
            // Once zoomed, a finger is followed here, see panBy.
            touchAction: scale > 1 ? 'none' : undefined,
            backgroundColor: isDarkMode ? '#1e1e1e' : '#ffffff',
            color: isDarkMode ? '#ffffff' : '#000000',
            padding: '24px',
          }}
          dangerouslySetInnerHTML={tableHtml}
        />
      </div>

      {showZoomLabel && (
        <div
          aria-label={_('Zoom level')}
          className='zoom-level-label eink-bordered not-eink:bg-black/50 not-eink:text-white pointer-events-none absolute left-1/2 top-12 -translate-x-1/2 rounded-full px-3 py-1 text-sm transition-opacity duration-300'
        >
          {Math.round((scale * 100) / 5) * 5}%
        </div>
      )}

      <style jsx>{`
        .table-viewer-content :global(table) {
          border-collapse: collapse;
          border: 1px solid ${isDarkMode ? '#444444' : '#cccccc'};
        }
        .table-viewer-content :global(td),
        .table-viewer-content :global(th) {
          border: 1px solid ${isDarkMode ? '#444444' : '#cccccc'};
          padding: 8px 12px;
        }
        .table-viewer-content :global(th) {
          background-color: ${isDarkMode ? '#2a2a2a' : '#f5f5f5'};
          font-weight: 600;
        }
      `}</style>
    </div>
  );
};

export default TableViewer;
