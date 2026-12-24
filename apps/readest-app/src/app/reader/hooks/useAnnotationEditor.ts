import { useCallback, useEffect, useRef, useState } from 'react';
import { BookNote } from '@/types/book';
import { FoliateView, NOTE_PREFIX } from '@/types/view';
import { getPdfCfiRange } from '@/utils/pdfText';
import { TextSelection } from '@/utils/sel';
import { useEnv } from '@/context/EnvContext';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { eventDispatcher } from '@/utils/event';
import { nextBooknoteStamp } from '@/utils/booknoteStamp';
import {
  getHandlePositionsFromRange as getHandlePositionsForBook,
  HandlePositions,
  removeBookNoteOverlays,
} from '../utils/annotatorUtil';
import { expandAllRenderedSections } from '../utils/globalAnnotations';

const drawAnnotation = (view: FoliateView | null, note: BookNote) => {
  if (note.style) view?.addAnnotation(note);
  if (note.note?.trim()) view?.addAnnotation({ ...note, value: `${NOTE_PREFIX}${note.cfi}` });
};

interface UseAnnotationEditorProps {
  bookKey: string;
  annotation: BookNote;
  selection: TextSelection;
  getAnnotationText: (range: Range) => Promise<string>;
  setSelection: React.Dispatch<React.SetStateAction<TextSelection | null>>;
}

export const useAnnotationEditor = ({
  bookKey,
  annotation,
  selection,
  getAnnotationText,
  setSelection,
}: UseAnnotationEditorProps) => {
  const { envConfig } = useEnv();
  const { settings } = useSettingsStore();
  const getConfig = useBookDataStore((s) => s.getConfig);
  const saveConfig = useBookDataStore((s) => s.saveConfig);
  const updateBooknotes = useBookDataStore((s) => s.updateBooknotes);
  const { getView, getProgress, getViewsById } = useReaderStore();

  const view = getView(bookKey);
  const editingAnnotationRef = useRef(annotation);
  const previewRef = useRef<{ note: BookNote; popup?: boolean } | null>(null);
  const rangeRequestRef = useRef(0);
  const [handlePositions, setHandlePositions] = useState<HandlePositions | null>(null);

  useEffect(() => {
    return () => {
      // A dismiss can unmount the editor before pointer-up commits the range.
      rangeRequestRef.current++;
      const preview = previewRef.current;
      previewRef.current = null;
      if (!preview) return;

      const saved = getConfig(bookKey)?.booknotes?.find(
        (note) => note.id === preview.note.id && !note.deletedAt,
      );
      const views = getViewsById(bookKey.split('-')[0]!);
      for (const view of views) {
        removeBookNoteOverlays(view, preview.note);
        if (!saved) continue;
        drawAnnotation(view, saved);
        // Nothing was saved, so the reader won't fan a global highlight out again.
        expandAllRenderedSections(view, saved);
      }
      if (preview.popup && saved) {
        void eventDispatcher.dispatch('footnote-annotation-preview', { key: bookKey, note: saved });
      }
    };
  }, [bookKey, getConfig, getViewsById]);

  const getHandlePositionsFromRange = useCallback(
    (range: Range, isVertical: boolean): HandlePositions | null =>
      getHandlePositionsForBook(bookKey, range, isVertical),
    [bookKey],
  );

  // Apply an already-built range (anchored at the non-dragged end in the editor
  // component so it survives a corner auto page-turn) to the edited annotation.
  const applyAnnotationRange = useCallback(
    async (newRange: Range, targetIndex: number, isVertical: boolean, isDragging: boolean) => {
      if (!editingAnnotationRef.current || !view) return;
      const request = ++rangeRequestRef.current;

      const newPositions = getHandlePositionsFromRange(newRange, isVertical);
      if (newPositions) {
        setHandlePositions(newPositions);
      }

      // A footnote popup range lives in the popup's own document, which only
      // the popup can map back into the section.
      const newCfi = selection.popup
        ? selection.getPopupCfi?.(newRange)
        : view.getCFI(targetIndex, getPdfCfiRange(newRange));
      const newText = await getAnnotationText(newRange);
      // A later drag or pointer-up commit owns the range. Applying a late
      // preview could otherwise paint a CFI that no longer matches the saved
      // record, leaving an orphaned highlight when that record is deleted.
      if (request !== rangeRequestRef.current) return;

      if (newCfi && newText) {
        const config = getConfig(bookKey)!;
        const progress = getProgress(bookKey)!;
        const { booknotes: annotations = [] } = config;
        const existingIndex = annotations.findIndex(
          (a) => a.id === editingAnnotationRef.current.id && !a.deletedAt,
        );

        if (existingIndex !== -1) {
          const existingAnnotation = annotations[existingIndex]!;
          const updatedAnnotation: BookNote = {
            ...existingAnnotation,
            cfi: newCfi,
            text: newText,
            // Anchors of the old range: the next push sets them for this one.
            // Null, not undefined, which the push would drop: the server must
            // forget the old range even if the new one can't be anchored.
            xpointer0: null,
            xpointer1: null,
            crosspoint: null,
            updatedAt: nextBooknoteStamp(existingAnnotation),
          };

          // Both overlays of a unified record are keyed by its cfi, so a moved
          // range must tear down *both* — dropping only the highlight left the
          // note bubble stranded at the old anchor while a new one was drawn at
          // the new one, so one highlight showed several note markers (#5538).
          // Mid-drag the saved record still holds the pre-drag range, and the
          // reader repaints saved records on every relocate (a corner auto-turn,
          // a resize). Tear that range down too, or it outlives the record as an
          // untappable ghost once the highlight is deleted (#6141).
          const views = getViewsById(bookKey.split('-')[0]!);
          const previous = editingAnnotationRef.current;
          views.forEach((v) => {
            removeBookNoteOverlays(v, previous);
            if (existingAnnotation.cfi !== previous.cfi) {
              removeBookNoteOverlays(v, existingAnnotation);
            }
          });
          views.forEach((v) => drawAnnotation(v, updatedAnnotation));
          // The footnote popup draws its overlays in its own view.
          if (selection.popup) {
            eventDispatcher.dispatch('footnote-annotation-preview', {
              key: bookKey,
              note: updatedAnnotation,
            });
          }
          editingAnnotationRef.current = updatedAnnotation;
          previewRef.current = isDragging
            ? { note: updatedAnnotation, popup: selection.popup }
            : null;

          if (!isDragging) {
            annotations[existingIndex] = updatedAnnotation;
            const updatedConfig = updateBooknotes(bookKey, annotations);
            if (updatedConfig) {
              saveConfig(envConfig, bookKey, updatedConfig, settings);
            }

            setSelection({
              key: bookKey,
              annotated: true,
              text: newText,
              cfi: newCfi,
              index: targetIndex,
              range: newRange,
              page: existingAnnotation.page || progress.page,
              ...(selection.popup && {
                popup: true,
                href: selection.href,
                getPopupCfi: selection.getPopupCfi,
              }),
            });
          }
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bookKey, selection, getHandlePositionsFromRange, getAnnotationText, setSelection],
  );

  return {
    handlePositions,
    setHandlePositions,
    getHandlePositionsFromRange,
    applyAnnotationRange,
  };
};
