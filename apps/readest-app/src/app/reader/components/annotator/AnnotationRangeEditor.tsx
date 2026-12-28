import clsx from 'clsx';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import { BookNote, HighlightColor } from '@/types/book';
import type { PdfDrag } from '@/utils/pdfText';
import { Point, rangeFromAnchorToPoint, TextSelection } from '@/utils/sel';
import { useEnv } from '@/context/EnvContext';
import { useThemeStore } from '@/store/themeStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { useAnnotationEditor } from '../../hooks/useAnnotationEditor';
import { getExternalDragHandle, getHighlightColorHex } from '../../utils/annotatorUtil';
import { type DocPosition, toDocPoint } from '../../utils/crossDocSelection';
import MagnifierLoupe from './MagnifierLoupe';

interface HandleProps {
  hidden?: boolean;
  position: Point;
  isVertical: boolean;
  type: 'start' | 'end';
  color: string;
  onDragStart: (pointerType: string) => void;
  onDrag: (point: Point) => void;
  onDragEnd: () => void;
}

export const Handle: React.FC<HandleProps> = ({
  hidden,
  position,
  isVertical,
  type,
  color,
  onDragStart,
  onDrag,
  onDragEnd,
}) => {
  const isDragging = useRef(false);
  const dragOffsetRef = useRef<Point>({ x: 0, y: 0 });
  const size = useResponsiveSize(24);
  const circleRadius = useResponsiveSize(8);
  const stemHeight = useResponsiveSize(12);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      isDragging.current = true;
      // Record offset between pointer position and text boundary position to avoid bulb jumping:
      dragOffsetRef.current = {
        x: e.clientX - position.x,
        y: e.clientY - position.y,
      };
      onDragStart(e.pointerType);
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
    },
    [onDragStart, position.x, position.y],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (!isDragging.current) return;
      e.preventDefault();
      e.stopPropagation();
      onDrag({
        x: e.clientX - dragOffsetRef.current.x,
        y: e.clientY - dragOffsetRef.current.y,
      });
    },
    [onDrag],
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent) => {
      if (!isDragging.current) return;
      e.preventDefault();
      e.stopPropagation();
      isDragging.current = false;
      (e.target as HTMLElement).releasePointerCapture(e.pointerId);
      onDragEnd();
    },
    [onDragEnd],
  );

  return (
    <div
      data-testid='selection-handle'
      className={clsx(
        'pointer-events-auto absolute z-50 cursor-grab touch-none active:cursor-grabbing',
        hidden && 'hidden',
      )}
      style={{
        left: isVertical
          ? type === 'start'
            ? position.x - size / 2 + stemHeight / 4
            : position.x - size / 2
          : position.x - size / 2,
        top: isVertical
          ? type === 'start'
            ? position.y - size + stemHeight / 2
            : position.y - size / 2 - stemHeight / 2
          : type === 'start'
            ? position.y - size
            : position.y - size / 2 - stemHeight / 8,
        width: size,
        height: size + stemHeight,
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      <svg
        width={size}
        height={size + stemHeight}
        viewBox={`0 0 ${size} ${size + stemHeight}`}
        // NOTE: no `rotate-*` utility here. Tailwind v4 emits those as the
        // standalone `rotate` property, which COMPOSES with `transform`
        // instead of being overridden by it (v3 folded it into `transform`
        // via --tw-rotate). A `rotate-180` alongside this transform added a
        // half turn to every start handle: 180+180 = 0 horizontally and
        // 180+270 = 90 vertically, both leaving the start ball on the same
        // side as the end ball instead of mirroring it.
        style={{
          transform: isVertical
            ? type === 'start'
              ? 'rotate(270deg)'
              : 'rotate(90deg)'
            : type === 'start'
              ? 'rotate(180deg)'
              : undefined,
        }}
      >
        {/* Stem/line */}
        <line
          x1={size / 2}
          y1={0}
          x2={size / 2}
          y2={stemHeight}
          stroke={color}
          strokeWidth={2}
          strokeLinecap='round'
        />
        {/* Circle handle */}
        <circle cx={size / 2} cy={stemHeight + circleRadius} r={circleRadius} fill={color} />
      </svg>
    </div>
  );
};

interface AnnotationRangeEditorProps {
  bookKey: string;
  isVertical: boolean;
  annotation: BookNote;
  selection: TextSelection;
  handleColor: HighlightColor;
  externalDragPoint?: Point | null;
  isHandleDragged: React.RefObject<boolean>;
  getAnnotationText: (range: Range) => Promise<string>;
  setSelection: React.Dispatch<React.SetStateAction<TextSelection | null>>;
  onStartEdit: () => void;
  noteAutoTurnPoint: (point: Point | null) => void;
  cancelAutoTurn: () => void;
  onAutoTurn: (cb: () => void) => () => void;
}

const AnnotationRangeEditor: React.FC<AnnotationRangeEditorProps> = ({
  bookKey,
  isVertical,
  annotation,
  selection,
  handleColor,
  externalDragPoint,
  isHandleDragged,
  getAnnotationText,
  setSelection,
  onStartEdit,
  noteAutoTurnPoint,
  cancelAutoTurn,
  onAutoTurn,
}) => {
  const { appService } = useEnv();
  const { settings } = useSettingsStore();
  const { isDarkMode } = useThemeStore();
  const { getViewSettings } = useReaderStore();
  const viewSettings = getViewSettings(bookKey);
  const isEink = settings.globalViewSettings.isEink;
  const einkFgColor = isDarkMode ? '#ffffff' : '#000000';
  const { handlePositions, getHandlePositionsFromRange, applyAnnotationRange } =
    useAnnotationEditor({ bookKey, annotation, selection, getAnnotationText, setSelection });

  const handleColorHex = getHighlightColorHex(settings, handleColor) ?? '#FFFF00';
  const draggingRef = useRef<'start' | 'end' | null>(null);
  const dragPointerTypeRef = useRef<string>('');
  const startRef = useRef<Point>({ x: 0, y: 0 });
  const endRef = useRef<Point>({ x: 0, y: 0 });
  // The non-dragged end captured as a DOM position at drag start so the range
  // survives a corner auto page-turn (a window coordinate would re-target to
  // whatever scrolls under it, losing the previous page's part).
  const fixedAnchorRef = useRef<(DocPosition & PdfDrag) | null>(null);
  const lastBuiltRef = useRef<{ range: Range; index: number } | null>(null);
  // Unsubscribe for the after-turn re-emit while a handle is being dragged.
  const autoTurnUnsubRef = useRef<(() => void) | null>(null);
  const [draggingHandle, setDraggingHandle] = useState<'start' | 'end' | null>(null);
  const [currentStart, setCurrentStart] = useState<Point>({ x: 0, y: 0 });
  const [currentEnd, setCurrentEnd] = useState<Point>({ x: 0, y: 0 });
  const [loupePoint, setLoupePoint] = useState<Point | null>(null);

  useEffect(() => {
    const range = selection.range;
    const positions = getHandlePositionsFromRange(range, isVertical);
    if (positions) {
      setTimeout(() => {
        setCurrentStart(positions.start);
        setCurrentEnd(positions.end);
      }, 0);
      startRef.current = positions.start;
      endRef.current = positions.end;
    }
    // Keep the anchor base in sync with the current annotation range so a fresh
    // drag anchors against this annotation, not a previously edited one.
    if (!draggingRef.current) {
      lastBuiltRef.current = { range: selection.range, index: selection.index };
    }
  }, [annotation, selection, isVertical, getHandlePositionsFromRange]);

  useEffect(() => {
    if (!handlePositions || draggingRef.current) return;
    setTimeout(() => {
      setCurrentStart(handlePositions.start);
      setCurrentEnd(handlePositions.end);
    }, 0);
    startRef.current = handlePositions.start;
    endRef.current = handlePositions.end;
  }, [handlePositions]);

  // Build the edited range from the DOM-anchored non-dragged end to the dragged
  // handle position, apply it, and feed the dragged point into the corner
  // auto-turn so the page can turn mid-edit.
  const updateFromDraggedPoint = useCallback(
    (point: Point) => {
      const anchor = fixedAnchorRef.current;
      if (!anchor) return;
      const doc = anchor.node.ownerDocument;
      const win = doc?.defaultView;
      if (!doc || !win) return;
      const localPoint = win.frameElement ? toDocPoint(doc, point) : point;
      if (!localPoint) return;
      const yBias = isVertical ? 0 : draggingRef.current === 'start' ? 2 : -2;
      const built = rangeFromAnchorToPoint(
        doc,
        anchor.node,
        anchor.offset,
        localPoint.x,
        localPoint.y + yBias,
        anchor,
      );
      if (!built) return;
      lastBuiltRef.current = { range: built, index: selection.index };
      noteAutoTurnPoint(viewSettings?.scrolled ? null : point);
      applyAnnotationRange(built, selection.index, isVertical, true);
    },
    [selection.index, isVertical, applyAnnotationRange, noteAutoTurnPoint, viewSettings?.scrolled],
  );

  // Rebuild from the held handle position after an auto page-turn so the edited
  // range extends onto the new page without waiting for the next move.
  const subscribeAutoTurnReemit = useCallback(() => {
    autoTurnUnsubRef.current?.();
    autoTurnUnsubRef.current = onAutoTurn(() => {
      const point = draggingRef.current === 'start' ? startRef.current : endRef.current;
      updateFromDraggedPoint(point);
    });
  }, [onAutoTurn, updateFromDraggedPoint]);

  const handleStartDragStart = useCallback(
    (pointerType: string) => {
      const base = lastBuiltRef.current?.range ?? selection.range;
      fixedAnchorRef.current = {
        node: base.endContainer,
        offset: base.endOffset,
        last: base.startContainer,
      };
      draggingRef.current = 'start';
      isHandleDragged.current = true;
      dragPointerTypeRef.current = pointerType;
      setDraggingHandle('start');
      setLoupePoint({ ...startRef.current });
      subscribeAutoTurnReemit();
      onStartEdit();
    },
    [selection, isHandleDragged, onStartEdit, subscribeAutoTurnReemit],
  );

  const handleEndDragStart = useCallback(
    (pointerType: string) => {
      const base = lastBuiltRef.current?.range ?? selection.range;
      fixedAnchorRef.current = {
        node: base.startContainer,
        offset: base.startOffset,
        last: base.endContainer,
      };
      draggingRef.current = 'end';
      isHandleDragged.current = true;
      dragPointerTypeRef.current = pointerType;
      setDraggingHandle('end');
      setLoupePoint({ ...endRef.current });
      subscribeAutoTurnReemit();
      onStartEdit();
    },
    [selection, isHandleDragged, onStartEdit, subscribeAutoTurnReemit],
  );

  const handleStartDrag = useCallback(
    (point: Point) => {
      setCurrentStart(point);
      setLoupePoint(point);
      startRef.current = point;
      updateFromDraggedPoint(point);
    },
    [updateFromDraggedPoint],
  );

  const handleEndDrag = useCallback(
    (point: Point) => {
      setCurrentEnd(point);
      setLoupePoint(point);
      endRef.current = point;
      updateFromDraggedPoint(point);
    },
    [updateFromDraggedPoint],
  );

  const handleDragEnd = useCallback(() => {
    draggingRef.current = null;
    isHandleDragged.current = false;
    setDraggingHandle(null);
    setLoupePoint(null);
    cancelAutoTurn();
    autoTurnUnsubRef.current?.();
    autoTurnUnsubRef.current = null;
    const last = lastBuiltRef.current;
    if (last) {
      applyAnnotationRange(last.range, last.index, isVertical, false);
    }
  }, [isVertical, isHandleDragged, applyAnnotationRange, cancelAutoTurn]);

  // Closed during the drag, say with Escape, it gets no pointerup.
  useEffect(
    () => () => {
      isHandleDragged.current = false;
    },
    [isHandleDragged],
  );

  if (currentStart.x === 0 && currentStart.y === 0) {
    return null;
  }

  const loupeDragPoint = externalDragPoint;
  const effectiveLoupePoint = loupePoint ?? loupeDragPoint;
  const activeHandle =
    draggingHandle ?? getExternalDragHandle(currentStart, currentEnd, loupeDragPoint);

  const showLoupe = appService?.isMobile && !viewSettings?.isEink && !viewSettings?.vertical;

  return (
    // The handle layer sits BELOW the popup/sheet layer. Both used to be z-50
    // in the same stacking context, so the tie broke on DOM order — and the
    // range editors are rendered after the popups, which put their handles on
    // top of the dictionary, the translator and the note editor sheet. z-[44]
    // keeps them over the book and the paragraph/TTS chrome (z-40) while
    // leaving the popups (z-50), dialogs (z-50) and the side panels' overlay
    // (z-[45]) above them.
    <div className='pointer-events-none fixed inset-0 z-[44]'>
      <Handle
        hidden={activeHandle === 'end' || loupeDragPoint !== null}
        position={currentStart}
        isVertical={isVertical}
        type='start'
        color={isEink ? einkFgColor : handleColorHex}
        onDragStart={handleStartDragStart}
        onDrag={handleStartDrag}
        onDragEnd={handleDragEnd}
      />
      <Handle
        hidden={activeHandle === 'start' || loupeDragPoint !== null}
        position={currentEnd}
        isVertical={isVertical}
        type='end'
        color={isEink ? einkFgColor : handleColorHex}
        onDragStart={handleEndDragStart}
        onDrag={handleEndDrag}
        onDragEnd={handleDragEnd}
      />
      {showLoupe && effectiveLoupePoint && (
        <MagnifierLoupe
          bookKey={bookKey}
          dragPoint={effectiveLoupePoint}
          isVertical={isVertical}
          color={handleColorHex}
        />
      )}
    </div>
  );
};

export default AnnotationRangeEditor;
