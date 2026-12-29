import React, { useRef, useState } from 'react';
import type { Insets } from '@/types/misc';

type Box = { x: number; y: number; w: number; h: number };

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

// Corner-grip resizing (#7344) and title-row moving (#7713), like the full
// Read Aloud player's grip. The box lives in this component only, so the next
// lookup opens at the default size. A resized or moved popup lets go of the
// word: it drops its triangle, stays inside the book's cell, grows from its
// top-start corner and never gets smaller than the size it opened at, or than
// `minSize` when given. `insets` is the space it leaves at the cell's edges.
// The pinned image (#9843) moves the same way.
export const usePopupBox = (insets: Insets, minSize?: number) => {
  const [box, setBox] = useState<Box | null>(null);
  const openedRef = useRef<Box | null>(null);
  const dragRef = useRef<{
    move: boolean;
    x: number;
    y: number;
    start: Box;
    rtl: boolean;
    cellW: number;
    cellH: number;
  } | null>(null);

  const startDrag = (e: React.PointerEvent<HTMLDivElement>, move: boolean) => {
    const el = e.currentTarget.closest<HTMLElement>('.popup-container');
    const cell = el?.offsetParent;
    if (e.button !== 0 || !el || !cell) return;
    const start = { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight };
    openedRef.current ??= start;
    dragRef.current = {
      move,
      x: e.clientX,
      y: e.clientY,
      start,
      rtl: getComputedStyle(el).direction === 'rtl',
      cellW: cell.clientWidth,
      cellH: cell.clientHeight,
    };
    e.currentTarget.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  };

  const clampToCell = (box: Box, cellW: number, cellH: number) => ({
    ...box,
    x: clamp(box.x, insets.left, cellW - insets.right - box.w),
    y: clamp(box.y, insets.top, cellH - insets.bottom - box.h),
  });

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    const opened = openedRef.current;
    if (!drag || !opened) return;
    const { start, rtl, cellW, cellH } = drag;
    if (drag.move) {
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      // A tap, or a click's jitter, on the title row keeps the popup on its word.
      if (!box && Math.hypot(dx, dy) < 4) return;
      setBox(clampToCell({ ...start, x: start.x + dx, y: start.y + dy }, cellW, cellH));
      return;
    }
    const dx = (e.clientX - drag.x) * (rtl ? -1 : 1);
    const w = clamp(start.w + dx, minSize ?? opened.w, cellW - insets.left - insets.right);
    const dy = e.clientY - drag.y;
    const h = clamp(start.h + dy, minSize ?? opened.h, cellH - insets.top - insets.bottom);
    // The corner opposite the grip stays put until the cell's edge pushes it in.
    const x = rtl ? start.x + start.w - w : start.x;
    setBox(clampToCell({ x, y: start.y, w, h }, cellW, cellH));
  };

  const onPointerUp = () => {
    dragRef.current = null;
  };

  const dragProps = { onPointerMove, onPointerUp, onPointerCancel: onPointerUp };
  return {
    box,
    gripProps: {
      ...dragProps,
      onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => startDrag(e, false),
    },
    moveProps: {
      ...dragProps,
      // The title row's buttons and search field keep their clicks.
      onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
        if (!(e.target as Element).closest('button, label')) startDrag(e, true);
      },
    },
  };
};
