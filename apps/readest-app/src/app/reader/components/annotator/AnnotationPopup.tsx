import clsx from 'clsx';
import React from 'react';
import { Position, Rect } from '@/utils/sel';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { BookNote, HighlightColor, HighlightStyle, NoteImageAttachment } from '@/types/book';
import Popup from '@/components/Popup';
import AnnotationToolButton from './AnnotationToolButton';
import AnnotationNoteEditor from './AnnotationNoteEditor';
import AnnotationNotes from './AnnotationNotes';
import HighlightOptions from './HighlightOptions';
import MoreTools from './MoreTools';

export interface AnnotationNoteEditorTarget {
  value: string;
  attachments?: NoteImageAttachment[];
  onSave: (
    note: string,
    attachments?: NoteImageAttachment[],
  ) => Promise<boolean | void> | boolean | void;
  onSaveStart?: () => void;
  onCancel: () => void;
}

interface ToolbarButton {
  tooltipText: string;
  Icon: React.ElementType;
  onClick: () => void;
  disabled?: boolean;
  visible?: boolean;
  /** Drawn with a separator before it, opening a group of tools. */
  separatorBefore?: boolean;
  /** Set on the More button: whether its panel is open. */
  expanded?: boolean;
}

interface AnnotationPopupProps {
  bookKey: string;
  isVertical: boolean;
  buttons: ToolbarButton[];
  /** Set while the More panel is open. It takes the style/color strip's place. */
  moreTools?: {
    buttons: ToolbarButton[];
    /** The book cell's safe region, in the coordinates of `position`. */
    bounds: Rect;
    onClose: () => void;
  } | null;
  notes: BookNote[];
  /**
   * Set while the Annotate action is collecting a note for the selection. It
   * takes over the popup body: the toolbar's job is done, and the note the
   * user is typing is the only thing they care about (#5987).
   */
  noteEditor?: AnnotationNoteEditorTarget | null;
  /** Opens `noteEditor` on an existing note (the bubble's pencil). */
  onEditNote?: (note: BookNote) => void;
  position: Position;
  trianglePosition: Position;
  highlightOptionsVisible: boolean;
  selectedStyle: HighlightStyle;
  selectedColor: HighlightColor;
  popupWidth: number;
  popupHeight: number;
  /** Set when the tools wrap onto more than one row: how many go in a row. */
  toolbarColumns?: number;
  globalToggleAvailable?: boolean;
  globalToggleActive?: boolean;
  onToggleGlobal?: () => void;
  onHighlight: (update?: boolean) => void;
  onDismiss: () => void;
}

const AnnotationPopup: React.FC<AnnotationPopupProps> = ({
  bookKey,
  isVertical,
  buttons,
  moreTools,
  notes,
  noteEditor,
  onEditNote,
  position,
  trianglePosition,
  highlightOptionsVisible,
  selectedStyle,
  selectedColor,
  popupWidth,
  popupHeight,
  toolbarColumns,
  globalToggleAvailable,
  globalToggleActive,
  onToggleGlobal,
  onHighlight,
  onDismiss,
}) => {
  // Tall enough for a few lines plus the Cancel/Save row, so the editor opens
  // at a usable size instead of the 44px toolbar height it replaces.
  const noteEditorSize = useResponsiveSize(180);
  // The popup's own box, with the vertical-writing swap already applied — the
  // same values AnnotationNotes and HighlightOptions are handed.
  const boxWidth = isVertical ? popupHeight : popupWidth;
  const boxHeight = isVertical ? popupWidth : popupHeight;
  return (
    // The toolbar opens against the selection, which is where the range
    // editors' handles hang: the two overlap by design, and whichever layer
    // wins owns those pixels. The handles are grab targets, so they take it —
    // under the toolbar their covered part stops dragging and fires whichever
    // tool button it landed on instead. Hence z-[43], below the handle layer
    // (z-[44]) but still above the paragraph/TTS chrome (z-40) and the
    // footnote popup (z-[42]), whose text this toolbar also opens against
    // (#6145). Every popup opened *from* the toolbar stays at z-50 and above
    // the handles, so the wrapper is only here to put this one at 43.
    //
    // `absolute`, never `fixed`: `position` is in the book cell's coordinate
    // space (Annotator subtracts `#gridcell-<bookKey>`'s rect), and the cell
    // is the popup's `relative` ancestor. A fixed wrapper re-anchors the popup
    // to the viewport, which drops it `cell.left` px to the left of the
    // selection the moment the cell leaves the viewport origin — sidebar open,
    // or any book past the first in a split view. Inset to the cell, this
    // still makes the stacking context without moving anything.
    // `pointer-events-none` keeps the cell-covering wrapper from swallowing
    // the taps outside the popup that dismiss it.
    <div className='pointer-events-none absolute inset-0 z-[43]'>
      <Popup
        width={boxWidth}
        height={boxHeight}
        minHeight={boxHeight}
        position={position}
        trianglePosition={trianglePosition}
        className={clsx(
          'selection-popup pointer-events-auto',
          (notes.length > 0 || noteEditor) && 'bg-transparent',
        )}
        // Escape and Back close the More panel first.
        onDismiss={moreTools?.onClose ?? onDismiss}
      >
        <div className={clsx('flex h-full gap-4', isVertical ? 'flex-row' : 'flex-col')}>
          <div
            className={clsx(
              'selection-buttons h-full w-full p-2',
              toolbarColumns
                ? 'grid place-content-evenly place-items-center'
                : [
                    'flex items-center justify-between',
                    isVertical
                      ? 'flex-col overflow-y-auto'
                      : 'flex-row overflow-x-auto overflow-y-hidden',
                  ],
              (notes.length > 0 || noteEditor) && 'hidden',
            )}
            style={
              toolbarColumns
                ? isVertical
                  ? {
                      gridAutoFlow: 'column',
                      gridTemplateRows: `repeat(${toolbarColumns}, minmax(0, 1fr))`,
                    }
                  : { gridTemplateColumns: `repeat(${toolbarColumns}, minmax(0, 1fr))` }
                : { scrollbarWidth: 'none', msOverflowStyle: 'none' }
            }
          >
            {buttons
              .filter((button) => button.visible !== false)
              .map((button, index) => {
                const tool = (
                  <AnnotationToolButton
                    key={index}
                    showTooltip={!highlightOptionsVisible}
                    tooltipText={button.tooltipText}
                    Icon={button.Icon}
                    onClick={button.onClick}
                    disabled={button.disabled}
                    expanded={button.expanded}
                  />
                );
                if (!button.separatorBefore) return tool;
                // In one row the separator is a flex item of no size, which
                // justify-between sets midway between its two tools.
                if (!toolbarColumns) {
                  return (
                    <React.Fragment key={index}>
                      <span
                        aria-hidden='true'
                        className={clsx(
                          'toolbar-separator bg-base-content/25 shrink-0',
                          isVertical ? '-mb-px h-px w-5' : '-me-px h-5 w-px',
                        )}
                      />
                      {tool}
                    </React.Fragment>
                  );
                }
                // In wrapped rows it draws on the grid line before its tool,
                // which sits centred in its cell; a row's first tool has none.
                if (index % toolbarColumns === 0) return tool;
                return (
                  <div
                    key={index}
                    className='relative flex items-center justify-center place-self-stretch'
                  >
                    <span
                      aria-hidden='true'
                      className={clsx(
                        'toolbar-separator bg-base-content/25 absolute',
                        isVertical
                          ? 'left-1/2 top-0 h-px w-5 -translate-x-1/2'
                          : 'start-0 top-1/2 h-5 w-px -translate-y-1/2',
                      )}
                    />
                    {tool}
                  </div>
                );
              })}
          </div>
          {noteEditor ? (
            <AnnotationNoteEditor
              value={noteEditor.value}
              attachments={noteEditor.attachments}
              isVertical={isVertical}
              // Same chrome recipe as Popup's own container, so the editor
              // reads as a panel over the page rather than a shadowless block
              // in the page's own colour.
              className={clsx(
                'annotation-note-editor popup-container text-base-content absolute rounded-lg border',
                'not-eink:border-base-content/20 not-eink:shadow-2xl',
                'bg-base-300 theme-dark:bg-base-100',
              )}
              // Anchored to the popup's triangle edge and grown away from it,
              // exactly like AnnotationNotes, so the editor covers the toolbar
              // instead of drifting off the selection. -1px steps over the
              // popup box's border so the two edges coincide.
              style={
                isVertical
                  ? {
                      right: trianglePosition.dir === 'left' ? '-1px' : undefined,
                      left: trianglePosition.dir === 'right' ? '-1px' : undefined,
                      top: '-1px',
                      height: `${boxHeight}px`,
                      width: `${noteEditorSize}px`,
                    }
                  : {
                      top: trianglePosition.dir === 'down' ? '-1px' : undefined,
                      bottom: trianglePosition.dir === 'up' ? '-1px' : undefined,
                      left: '-1px',
                      width: `${boxWidth}px`,
                      height: `${noteEditorSize}px`,
                    }
              }
              onSave={noteEditor.onSave}
              onSaveStart={noteEditor.onSaveStart}
              onCancel={noteEditor.onCancel}
            />
          ) : notes.length > 0 ? (
            <AnnotationNotes
              bookKey={bookKey}
              isVertical={isVertical}
              notes={notes}
              onEditNote={onEditNote}
              toolsVisible={false}
              triangleDir={trianglePosition.dir!}
              popupWidth={boxWidth}
              popupHeight={boxHeight}
              onDismiss={onDismiss}
            />
          ) : moreTools ? (
            <MoreTools
              buttons={moreTools.buttons}
              toolbar={{
                left: position.point.x,
                top: position.point.y,
                right: position.point.x + boxWidth,
                bottom: position.point.y + boxHeight,
              }}
              bounds={moreTools.bounds}
              dir={trianglePosition.dir!}
              onClose={moreTools.onClose}
            />
          ) : (
            highlightOptionsVisible && (
              <HighlightOptions
                compact={buttons.filter((button) => button.visible !== false).length <= 4}
                isVertical={isVertical}
                triangleDir={trianglePosition.dir!}
                popupWidth={boxWidth}
                popupHeight={boxHeight}
                selectedStyle={selectedStyle}
                selectedColor={selectedColor}
                globalToggleAvailable={globalToggleAvailable}
                globalToggleActive={globalToggleActive}
                onToggleGlobal={onToggleGlobal}
                onHandleHighlight={onHighlight}
                onDismiss={onDismiss}
              />
            )
          )}
        </div>
      </Popup>
    </div>
  );
};

export default AnnotationPopup;
