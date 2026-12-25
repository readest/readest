import React, { useEffect } from 'react';

import { Insets } from '@/types/misc';
import { eventDispatcher } from '@/utils/event';
import { useReaderStore } from '@/store/readerStore';
import { useHandwriting } from '../../hooks/useHandwriting';
import HandwritingCanvas from './HandwritingCanvas';
import { HandwritingActions, HandwritingTools } from './HandwritingBars';
import HandwritingSelection from './HandwritingSelection';
import InkNotePopup from './InkNotePopup';

interface HandwritingOverlayProps {
  bookKey: string;
  /** Android's navigation buttons included, while they show. */
  gridInsets: Insets;
}

/**
 * Ink layer for one open book. Always paints the page's ink; while drawing
 * (started from the header's pen button, or by tapping existing ink) it takes
 * pen input and floats its own bars over the page.
 */
const HandwritingOverlay: React.FC<HandwritingOverlayProps> = ({ bookKey, gridInsets }) => {
  const hw = useHandwriting(bookKey);
  const { visible, editable, enabled, setEnabled, setErasing, tapInk } = hw;
  const { setHoveredBookKey } = useReaderStore();

  // Drawing is started from the header's instant annotation tools, which
  // leaves the reader's header and footer up; the bars take their place, and
  // the canvas takes the tap that would hide them. Drawing starts with the pen:
  // an eraser left on last time would silently wipe ink instead of drawing.
  useEffect(() => {
    if (!enabled) return;
    setHoveredBookKey(null);
    setErasing(false);
  }, [enabled, setHoveredBookKey, setErasing]);

  useEffect(() => {
    const onHandwritingEvent = (event: CustomEvent) => {
      const { action, bookKey: target } = event.detail as { action: string; bookKey: string };
      if (target !== bookKey) return;
      if (action === 'toggle') setEnabled(!enabled);
    };
    eventDispatcher.on('handwriting', onHandwritingEvent);
    return () => {
      eventDispatcher.off('handwriting', onHandwritingEvent);
    };
  }, [bookKey, enabled, setEnabled]);

  // A tap on existing ink opens it instead of turning the page.
  useEffect(() => {
    if (!editable || enabled) return;
    const onTap = (event: CustomEvent) => {
      const {
        bookKey: target,
        windowX,
        windowY,
      } = (event.detail ?? {}) as {
        bookKey?: string;
        windowX?: number;
        windowY?: number;
      };
      if (target !== bookKey || windowX === undefined || windowY === undefined) return false;
      return tapInk(windowX, windowY);
    };
    eventDispatcher.onSync('iframe-single-click', onTap);
    return () => {
      eventDispatcher.offSync('iframe-single-click', onTap);
    };
  }, [bookKey, editable, enabled, tapInk]);

  if (!visible) return null;

  return (
    <>
      <HandwritingCanvas
        layers={hw.layers}
        outer={hw.outer}
        cellRect={hw.cellRect}
        interactive={hw.enabled}
        overlayRef={hw.containerRef}
        attach={hw.attach}
        detach={hw.detach}
      />
      {hw.enabled && (
        <HandwritingTools
          cell={hw.cellRect}
          insets={gridInsets}
          tool={hw.tool}
          onSelectTool={hw.selectTool}
          erasing={hw.erasing}
          onToggleErase={() => hw.setErasing(!hw.erasing)}
          selecting={hw.selecting}
          onToggleSelect={() => hw.setSelecting(!hw.selecting)}
          penColor={hw.penColor}
          penWidth={hw.penWidth}
          onSelectColor={hw.selectPenColor}
          onSelectWidth={hw.selectPenWidth}
          places={hw.toolsPlaces}
          onPlace={hw.placeTools}
          onLayoutChange={hw.refreshObstructions}
        />
      )}
      {/* After the tools, which can be dragged to where its bar goes. */}
      {hw.enabled && (
        <HandwritingSelection
          cellRect={hw.cellRect}
          gridInsets={gridInsets}
          box={hw.selectBox}
          selection={hw.selection}
          noteWidth={hw.noteWidth}
          onSetNoteWidth={hw.setNoteWidth}
          onSelectColor={hw.recolorSelected}
          onDelete={hw.deleteSelected}
          onLayoutChange={hw.refreshObstructions}
        />
      )}
      {hw.enabled && (
        <HandwritingActions
          insets={gridInsets}
          canUndo={hw.canUndo}
          canRedo={hw.canRedo}
          onUndo={hw.undo}
          onRedo={hw.redo}
          turnsBySwipe={hw.turnsBySwipe}
          rtl={hw.rtl}
          onTurnLeft={() => hw.turnPage('left')}
          onTurnRight={() => hw.turnPage('right')}
          onDone={() => setEnabled(false)}
          onLayoutChange={hw.refreshObstructions}
        />
      )}
      {hw.openNote && (
        <InkNotePopup
          note={hw.openNote}
          cellRect={hw.cellRect}
          gridInsets={gridInsets}
          onClose={hw.closeNote}
        />
      )}
    </>
  );
};

export default HandwritingOverlay;
