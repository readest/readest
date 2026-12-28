import clsx from 'clsx';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { IoAdd, IoClose, IoRemove } from 'react-icons/io5';
import { usePopupBox } from '@/app/reader/hooks/usePopupBox';
import { useTranslation } from '@/hooks/useTranslation';
import { useThemeStore } from '@/store/themeStore';
import type { Insets } from '@/types/misc';
import { eventDispatcher } from '@/utils/event';
import ResizeGrip from './ResizeGrip';

export interface PinnedImageData {
  src: string;
  alt: string;
  /** Width divided by height. */
  ratio: number;
  /** The filter and background it has on the page, as in the image viewer. */
  style: React.CSSProperties;
}

interface PinnedImageProps {
  bookKey: string;
  image: PinnedImageData;
  gridInsets: Insets;
  onClose: () => void;
}

const PADDING = 10;
const MIN_SIZE = 160;
const ZOOM_STEP = 1.5;
const MAX_ZOOM = ZOOM_STEP ** 5;
// Below the header, which shows over the page.
const TOP = 52;

/** An image of the book kept over the page while reading on (#9843). */
const PinnedImage: React.FC<PinnedImageProps> = ({ bookKey, image, gridInsets, onClose }) => {
  const _ = useTranslation();
  const { systemUIVisible, statusBarHeight } = useThemeStore();
  const topInset = systemUIVisible ? Math.max(gridInsets.top, statusBarHeight) : gridInsets.top;
  const edges = {
    top: topInset + PADDING,
    right: gridInsets.right + PADDING,
    bottom: gridInsets.bottom + PADDING,
    left: gridInsets.left + PADDING,
  };
  const { box, gripProps, moveProps } = usePopupBox(edges, MIN_SIZE);
  const [zoom, setZoom] = useState(1);
  const areaRef = useRef<HTMLDivElement>(null);
  const panRef = useRef({ x: 0, y: 0 });

  // Animated page turns keep pictures of the pages nearby, with this on them.
  const announceChange = useCallback(() => {
    eventDispatcher.dispatch('pinned-image-changed', { bookKey });
  }, [bookKey]);
  useEffect(announceChange, [announceChange, box, zoom]);
  // Closing it counts too.
  useEffect(() => announceChange, [announceChange]);

  const zoomTo = (next: number) => {
    const area = areaRef.current!;
    const x = (area.scrollLeft + area.clientWidth / 2) / area.scrollWidth;
    const y = (area.scrollTop + area.clientHeight / 2) / area.scrollHeight;
    flushSync(() => setZoom(next));
    area.scrollLeft = x * area.scrollWidth - area.clientWidth / 2;
    area.scrollTop = y * area.scrollHeight - area.clientHeight / 2;
  };

  // A finger scrolls the zoomed image by itself; a mouse drags it here.
  const handlePan = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse') return;
    if (e.type === 'pointerdown') e.currentTarget.setPointerCapture(e.pointerId);
    else if (e.buttons === 1)
      e.currentTarget.scrollBy(panRef.current.x - e.clientX, panRef.current.y - e.clientY);
    panRef.current = { x: e.clientX, y: e.clientY };
  };

  const buttonClassName =
    'btn btn-ghost btn-square btn-sm text-base-content/60 hover:text-base-content not-eink:hover:bg-base-200/60';
  return (
    <div
      role='group'
      aria-label={image.alt || _('Pinned Image')}
      className='popup-container not-eink:border-base-content/10 bg-base-100 absolute z-[9] flex flex-col rounded-lg border shadow-lg'
      style={{
        // Stays still while an animated page turn moves the page.
        viewTransitionName: `pinned-image-${bookKey}`,
        maxWidth: `calc(100% - ${edges.left + edges.right}px)`,
        ...(box
          ? {
              // Stays in view when the window or the split changes.
              left: `clamp(${edges.left}px, ${box.x}px, calc(100% - ${box.w + edges.right}px))`,
              top: `clamp(${edges.top}px, ${box.y}px, calc(100% - ${box.h + edges.bottom}px))`,
              width: box.w,
              height: box.h,
              maxHeight: `calc(100% - ${edges.top + edges.bottom}px)`,
            }
          : {
              right: edges.right,
              top: topInset + TOP,
              width: `max(${MIN_SIZE}px, min(45%, 22rem))`,
              maxHeight: '45%',
            }),
      }}
    >
      <div
        {...moveProps}
        className='flex h-9 shrink-0 cursor-move touch-none select-none items-center justify-end px-0.5'
      >
        <button
          type='button'
          aria-label={_('Zoom Out')}
          title={_('Zoom Out')}
          disabled={zoom <= 1}
          onClick={() => zoomTo(zoom / ZOOM_STEP)}
          className={buttonClassName}
        >
          <IoRemove size={18} />
        </button>
        <button
          type='button'
          aria-label={_('Zoom In')}
          title={_('Zoom In')}
          disabled={zoom >= MAX_ZOOM}
          onClick={() => zoomTo(zoom * ZOOM_STEP)}
          className={buttonClassName}
        >
          <IoAdd size={18} />
        </button>
        <button
          type='button'
          aria-label={_('Close')}
          title={_('Close')}
          onClick={onClose}
          className={buttonClassName}
        >
          <IoClose size={18} />
        </button>
      </div>
      <div
        ref={areaRef}
        // The scroll position counts from the left, also in a right-to-left UI.
        dir='ltr'
        onScroll={announceChange}
        onPointerDown={handlePan}
        onPointerMove={handlePan}
        className={clsx(
          'no-context-menu min-h-0 grow overscroll-contain rounded-b-lg',
          zoom > 1 ? 'cursor-grab overflow-auto active:cursor-grabbing' : 'overflow-hidden',
        )}
        style={box ? undefined : { aspectRatio: image.ratio }}
      >
        <div style={{ width: `${zoom * 100}%`, height: `${zoom * 100}%` }}>
          <img
            src={image.src}
            alt={image.alt}
            draggable={false}
            className='h-full w-full select-none object-contain'
            style={image.style}
          />
        </div>
      </div>
      {/* The grip lies on the image, which can be any color. */}
      <div
        aria-hidden
        className='bg-base-100 pointer-events-none absolute bottom-0 end-0 h-6 w-6 rounded-ee-lg rounded-ss-lg'
      />
      <ResizeGrip {...gripProps} />
    </div>
  );
};

export default PinnedImage;
