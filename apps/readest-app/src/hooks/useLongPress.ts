import { useCallback, useEffect, useRef, useState } from 'react';

interface UseLongPressOptions {
  onTap?: (e: React.PointerEvent | React.MouseEvent) => void;
  onLongPress?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  onCancel?: () => void;
  suppressTouchContextMenu?: boolean;
  threshold?: number;
  moveThreshold?: number;
  touchLongPressMoveThreshold?: number;
}

interface UseLongPressResult {
  pressing: boolean;
  handlers: {
    onPointerDown: (e: React.PointerEvent) => void;
    onPointerUp: (e: React.PointerEvent) => void;
    onPointerMove: (e: React.PointerEvent) => void;
    onPointerCancel: (e: React.PointerEvent) => void;
    onPointerLeave: (e: React.PointerEvent) => void;
    onClick: (e: React.MouseEvent) => void;
    onContextMenu: (e: React.MouseEvent) => void;
  };
}

export const useLongPress = ({
  onTap,
  onLongPress,
  onContextMenu,
  onCancel,
  suppressTouchContextMenu = false,
  threshold = 500,
  moveThreshold = 10,
  touchLongPressMoveThreshold = moveThreshold,
}: UseLongPressOptions): UseLongPressResult => {
  const [pressing, setPressing] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(null);
  const pressDelayRef = useRef<ReturnType<typeof setTimeout>>(null);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);
  const pointerId = useRef<number | null>(null);
  const hasPointerEventsRef = useRef(false);
  const pointerEventTimeoutRef = useRef<ReturnType<typeof setTimeout>>(null);
  const isLongPressTriggered = useRef(false);
  const tapCancelled = useRef(false);
  // The caller can re-render with new callbacks while a press is held (the
  // library does on any update), so the timer calls the latest onLongPress.
  const onLongPressRef = useRef(onLongPress);
  onLongPressRef.current = onLongPress;

  const reset = useCallback(() => {
    setPressing(false);
    isLongPressTriggered.current = false;
    startPosRef.current = null;
    pointerId.current = null;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
    }
    if (pressDelayRef.current) {
      clearTimeout(pressDelayRef.current);
      pressDelayRef.current = null;
    }
  }, []);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (e.pointerType === 'mouse' && e.button !== 0) {
        return;
      }

      hasPointerEventsRef.current = true;
      if (pointerEventTimeoutRef.current) {
        clearTimeout(pointerEventTimeoutRef.current);
      }

      pointerId.current = e.pointerId;
      startPosRef.current = { x: e.clientX, y: e.clientY };
      isLongPressTriggered.current = false;
      tapCancelled.current = false;

      // A second finger on the item starts the press over: two pending timers
      // would toggle it twice.
      if (timerRef.current) clearTimeout(timerRef.current);
      if (pressDelayRef.current) clearTimeout(pressDelayRef.current);
      pressDelayRef.current = setTimeout(() => {
        setPressing(true);
      }, 100);

      timerRef.current = setTimeout(() => {
        if (startPosRef.current) {
          isLongPressTriggered.current = true;
          onLongPressRef.current?.();
          setPressing(false);
        }
      }, threshold);
    },
    [threshold],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (e.pointerId !== pointerId.current || !startPosRef.current) return;

      const deltaX = Math.abs(e.clientX - startPosRef.current.x);
      const deltaY = Math.abs(e.clientY - startPosRef.current.y);

      const distance = Math.max(deltaX, deltaY);
      if (distance > moveThreshold) tapCancelled.current = true;

      const longPressMoveThreshold =
        e.pointerType === 'touch' ? touchLongPressMoveThreshold : moveThreshold;
      if (distance > longPressMoveThreshold) {
        onCancel?.();
        reset();
      }
    },
    [moveThreshold, touchLongPressMoveThreshold, onCancel, reset],
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent) => {
      if (e.pointerId !== pointerId.current) return;

      if (!isLongPressTriggered.current && !tapCancelled.current && startPosRef.current) {
        const deltaX = Math.abs(e.clientX - startPosRef.current.x);
        const deltaY = Math.abs(e.clientY - startPosRef.current.y);

        if (deltaX <= moveThreshold && deltaY <= moveThreshold) {
          onTap?.(e);
        }
      }

      reset();

      pointerEventTimeoutRef.current = setTimeout(() => {
        hasPointerEventsRef.current = false;
      }, 200);
    },
    [onTap, moveThreshold, reset],
  );

  const handleCancel = useCallback(
    (e: React.PointerEvent) => {
      if (e.pointerId !== pointerId.current) return;
      onCancel?.();
      reset();

      pointerEventTimeoutRef.current = setTimeout(() => {
        hasPointerEventsRef.current = false;
      }, 200);
    },
    [onCancel, reset],
  );

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      // This is only for aria activation, if the user has used pointer events, we ignore the click event
      if (!hasPointerEventsRef.current) {
        onTap?.(e);
      }
    },
    [onTap],
  );

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      if (suppressTouchContextMenu && (e.nativeEvent as PointerEvent).pointerType === 'touch') {
        e.preventDefault();
        e.stopPropagation();
        return;
      }

      // A touch long press produces two independent signals: our own timer and
      // the WebView's native `contextmenu`. Callers wire both to the same
      // action, so only the first one to arrive may run it. `contextmenu`
      // arriving first cancels the timer through reset() below; when the timer
      // won the race it has already fired for this press, and running
      // onContextMenu too would toggle the item twice (issue #5596).
      const handledByTimer = isLongPressTriggered.current;
      if (onContextMenu) {
        e.preventDefault();
        e.stopPropagation();
        if (!handledByTimer) {
          setTimeout(() => {
            onContextMenu(e);
          }, 100);
        }
      }
      reset();
    },
    [onContextMenu, reset, suppressTouchContextMenu],
  );

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  return {
    pressing,
    handlers: {
      onPointerDown: handlePointerDown,
      onPointerUp: handlePointerUp,
      onPointerMove: handlePointerMove,
      onPointerCancel: handleCancel,
      onPointerLeave: handleCancel,
      onClick: handleClick,
      onContextMenu: handleContextMenu,
    },
  };
};
