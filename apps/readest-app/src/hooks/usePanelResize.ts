import type React from 'react';
import { useRef } from 'react';
import { DragKey, useDrag } from '@/hooks/useDrag';

interface PanelResizeOptions {
  side: 'start' | 'end';
  minWidth: number;
  maxWidth: number;
  getWidth: () => string;
  onResize: (width: string) => void;
  /** After a drag let go of, or an arrow-key step: the time to save the width. */
  onResizeEnd?: () => void;
}

export const usePanelResize = ({
  side,
  minWidth,
  maxWidth,
  getWidth,
  onResize,
  onResizeEnd,
}: PanelResizeOptions) => {
  const toPercent = (fraction: number) => `${Math.round(fraction * 10000) / 100}%`;

  const isPhysicallyLeft = () => {
    const isRtl = getComputedStyle(document.documentElement).direction === 'rtl';
    return side === 'start' ? !isRtl : isRtl;
  };

  const handleDragMove = (data: { clientX: number }) => {
    const fraction = isPhysicallyLeft()
      ? data.clientX / window.innerWidth
      : 1 - data.clientX / window.innerWidth;
    const newWidth = Math.max(minWidth, Math.min(maxWidth, fraction));
    onResize(toPercent(newWidth));
  };

  const handleDragKeyDown = (data: { key: DragKey; step: number }) => {
    const currentWidth = parseFloat(getWidth()) / 100;
    let newWidth = currentWidth;

    const left = isPhysicallyLeft();
    const growKey: DragKey = left ? 'ArrowRight' : 'ArrowLeft';
    const shrinkKey: DragKey = left ? 'ArrowLeft' : 'ArrowRight';

    if (data.key === growKey) {
      newWidth = Math.min(maxWidth, currentWidth + data.step);
    } else if (data.key === shrinkKey) {
      newWidth = Math.max(minWidth, currentWidth - data.step);
    }
    onResize(toPercent(newWidth));
    onResizeEnd?.();
  };

  // A drag the system cancels (an edge swipe, a call) decides nothing: back to where it began.
  const startWidth = useRef('');
  const handleDragEnd = ({ canceled }: { canceled: boolean }) => {
    if (canceled) onResize(startWidth.current);
    else onResizeEnd?.();
  };

  const { handleDragStart, handleDragKeyDown: handleResizeKeyDown } = useDrag(
    handleDragMove,
    handleDragKeyDown,
    handleDragEnd,
  );
  const handleResizeStart = (e: React.MouseEvent | React.TouchEvent) => {
    startWidth.current = getWidth();
    handleDragStart(e);
  };

  return { handleResizeStart, handleResizeKeyDown };
};
