import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useLibraryStore } from '@/store/libraryStore';

// A press that moves this far is no longer a tap (useLongPress's moveThreshold),
// so the box never appears for a press that also toggles the item under it.
const DRAG_THRESHOLD = 10;
// The pointer this close to the shelf's top or bottom edge, or past it, scrolls the shelf.
const SCROLL_EDGE = 32;
const MAX_SCROLL_STEP = 24;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * Box selection for select mode (#6632): a mouse drag on the shelf draws a box,
 * and every cell it touches adds its books to the selection made before the
 * drag. Cells are the `[data-bookshelf-drag-id]` elements; `booksOf` names the
 * books behind one. Rows the shelf unmounts while scrolling keep their state.
 */
export const useBookshelfSelectionBox = (
  enabled: boolean,
  scroller: HTMLElement | null,
  booksOf: (cellId: string) => string[],
) => {
  const boxRef = useRef<HTMLDivElement>(null);
  const booksOfRef = useRef(booksOf);
  useLayoutEffect(() => {
    booksOfRef.current = booksOf;
  });
  // Leaving select mode or unmounting ends a drag in progress.
  const stopRef = useRef<(() => void) | null>(null);
  useEffect(() => () => stopRef.current?.(), [enabled]);

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (!enabled || !scroller || event.pointerType !== 'mouse' || event.button !== 0) return;
      const target = event.target as Element;
      if (target.closest('button, a, input, select, textarea, [contenteditable], .os-scrollbar'))
        return;
      stopRef.current?.();
      const container = event.currentTarget;
      const { pointerId } = event;
      const start = { x: event.clientX, y: event.clientY + scroller.scrollTop };
      let pointer = { x: event.clientX, y: event.clientY };
      // The selection when the box appeared; null until the press becomes a drag.
      let base: Set<string> | null = null;
      const hits = new Set<string>();

      const update = () => {
        const bounds = scroller.getBoundingClientRect();
        const offset = scroller.scrollTop;
        const x = clamp(pointer.x, bounds.left, bounds.right);
        const y = clamp(pointer.y, bounds.top, bounds.bottom) + offset;
        if (!base) {
          if (Math.max(Math.abs(x - start.x), Math.abs(y - start.y)) <= DRAG_THRESHOLD) return;
          base = new Set(useLibraryStore.getState().selectedBooks);
        }
        const left = Math.min(start.x, x);
        const right = Math.max(start.x, x);
        const top = Math.min(start.y, y);
        const bottom = Math.max(start.y, y);
        for (const cell of container.querySelectorAll<HTMLElement>('[data-bookshelf-drag-id]')) {
          // The item's own tile, not the cell's padding around it, cut to what a
          // carousel shows: it mounts tiles past its clipped edges.
          const rect = (cell.querySelector('[role="button"]') ?? cell).getBoundingClientRect();
          const clip = cell.closest('[data-shelf-viewport]')?.getBoundingClientRect();
          const tileLeft = clip ? Math.max(rect.left, clip.left) : rect.left;
          const tileRight = clip ? Math.min(rect.right, clip.right) : rect.right;
          const id = cell.dataset['bookshelfDragId']!;
          if (
            tileLeft < tileRight &&
            tileLeft < right &&
            tileRight > left &&
            rect.top + offset < bottom &&
            rect.bottom + offset > top
          )
            hits.add(id);
          else hits.delete(id);
        }
        const next = new Set(base);
        for (const id of hits) for (const hash of booksOfRef.current(id)) next.add(hash);
        const { selectedBooks, setSelectedBooks } = useLibraryStore.getState();
        if (next.size !== selectedBooks.size || [...next].some((hash) => !selectedBooks.has(hash)))
          setSelectedBooks([...next]);
        // Drawn without React: a shelf re-render per pointer move is too slow.
        const box = boxRef.current;
        if (!box) return;
        const origin = container.getBoundingClientRect();
        const visibleTop = Math.max(top - offset, bounds.top);
        const visibleBottom = Math.min(bottom - offset, bounds.bottom);
        Object.assign(box.style, {
          left: `${left - origin.left}px`,
          top: `${visibleTop - origin.top}px`,
          width: `${right - left}px`,
          height: `${Math.max(0, visibleBottom - visibleTop)}px`,
        });
        box.hidden = false;
      };
      let frame = requestAnimationFrame(function autoScroll() {
        const bounds = scroller.getBoundingClientRect();
        const past =
          pointer.y < bounds.top + SCROLL_EDGE
            ? pointer.y - bounds.top - SCROLL_EDGE
            : pointer.y > bounds.bottom - SCROLL_EDGE
              ? pointer.y - bounds.bottom + SCROLL_EDGE
              : 0;
        if (base && past)
          scroller.scrollTop += Math.sign(past) * clamp(Math.abs(past) / 2, 2, MAX_SCROLL_STEP);
        frame = requestAnimationFrame(autoScroll);
      });
      const onMove = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== pointerId) return;
        pointer = { x: moveEvent.clientX, y: moveEvent.clientY };
        update();
      };
      const stop = (endEvent?: PointerEvent) => {
        if (endEvent && endEvent.pointerId !== pointerId) return;
        cancelAnimationFrame(frame);
        window.removeEventListener('pointermove', onMove, true);
        window.removeEventListener('pointerup', stop, true);
        window.removeEventListener('pointercancel', stop, true);
        scroller.removeEventListener('scroll', update);
        if (boxRef.current) boxRef.current.hidden = true;
        stopRef.current = null;
      };
      // Capture: some controls (the list view's group scroll arrows) stop
      // pointer events from bubbling, which would leave the drag running.
      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('pointerup', stop, true);
      window.addEventListener('pointercancel', stop, true);
      scroller.addEventListener('scroll', update);
      stopRef.current = stop;
    },
    [enabled, scroller],
  );

  return { boxRef, onPointerDown };
};
