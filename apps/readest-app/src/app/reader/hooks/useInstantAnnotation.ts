import { useCallback, useRef } from 'react';
import { BookNote } from '@/types/book';
import {
  Point,
  TextSelection,
  getWordRangeFromPoint,
  isOcrNode,
  snapDragToWords,
} from '@/utils/sel';
import { getPdfCaretPosition, getPdfCfiRange, type PdfDrag } from '@/utils/pdfText';
import { useEnv } from '@/context/EnvContext';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { mergeRestyledAnnotation, toParentViewportPoint } from '../utils/annotatorUtil';
import { nextBooknoteStamp } from '@/utils/booknoteStamp';
import { uniqueId } from '@/utils/misc';

interface UseInstantAnnotationProps {
  bookKey: string;
  getAnnotationText: (range: Range) => Promise<string>;
  setSelection: React.Dispatch<React.SetStateAction<TextSelection | null>>;
  setEditingAnnotation: React.Dispatch<React.SetStateAction<BookNote | null>>;
  setExternalDragPoint: React.Dispatch<React.SetStateAction<Point | null>>;
}

export const useInstantAnnotation = ({
  bookKey,
  getAnnotationText,
  setSelection,
  setEditingAnnotation,
  setExternalDragPoint,
}: UseInstantAnnotationProps) => {
  const { envConfig } = useEnv();
  const getConfig = useBookDataStore((s) => s.getConfig);
  const getBookData = useBookDataStore((s) => s.getBookData);
  const saveConfig = useBookDataStore((s) => s.saveConfig);
  const updateBooknotes = useBookDataStore((s) => s.updateBooknotes);
  const { getView, getViewsById, getViewSettings, getProgress } = useReaderStore();

  const startPointRef = useRef<Point | null>(null);
  // The DOM position the drag started at, captured once at pointer-down. The
  // range is rebuilt from this anchor each move so it survives a page scroll —
  // the start *coordinates* would otherwise resolve to whatever content scrolls
  // under them after a corner auto page-turn, losing the previous page's part.
  const startPosRef = useRef<{ node: Node; offset: number } | null>(null);
  const startDocRef = useRef<Document | null>(null);
  const startIndexRef = useRef<number>(0);
  // Latest drag end-point (iframe coords), so the preview can be rebuilt from the
  // held position after an auto page-turn without waiting for the next move.
  const lastEndPointRef = useRef<Point | null>(null);
  const previewAnnotationRef = useRef<BookNote | null>(null);
  // The range the preview last drew, with its cfi and a copy of what it covered:
  // what a release after a drag commits (see handleInstantAnnotationPointerUp).
  // A PDF re-renders the page's text layer on a page turn, which collapses the
  // live range, so the cfi and the text are taken from these instead.
  const previewRangeRef = useRef<{
    range: Range;
    cfi: string;
    contents: DocumentFragment;
  } | null>(null);
  const annotationIdRef = useRef<string>(uniqueId());
  // The word previewed when the still hold engaged: a release without a drag
  // commits exactly this range. Cleared once any drag repaints the preview.
  const engageRangeRef = useRef<Range | null>(null);
  // Whether a move (or an after-turn re-emit) has repainted the preview since
  // pointer-down — distinguishes a pure still hold from a drag that happened
  // to land back near its start (the cross-page case keeps the anchor range).
  const dragPaintedRef = useRef(false);

  const isInstantAnnotationEnabled = useCallback(() => {
    const viewSettings = getViewSettings(bookKey);
    return (
      viewSettings?.enableAnnotationQuickActions &&
      viewSettings?.annotationQuickAction === 'highlight'
    );
  }, [bookKey, getViewSettings]);

  const clearPreviewAnnotation = useCallback(() => {
    if (previewAnnotationRef.current) {
      const views = getViewsById(bookKey.split('-')[0]!);
      views.forEach((v) => v?.addAnnotation(previewAnnotationRef.current!, true));
      previewAnnotationRef.current = null;
    }
  }, [bookKey, getViewsById]);

  const clearInstantAnnotationState = useCallback(() => {
    clearPreviewAnnotation();
    setEditingAnnotation(null);
    setSelection(null);
    setExternalDragPoint(null);
  }, [clearPreviewAnnotation, setEditingAnnotation, setSelection, setExternalDragPoint]);

  const findPositionAtPoint = useCallback((doc: Document, x: number, y: number, drag?: PdfDrag) => {
    const pdfCaret = getPdfCaretPosition(doc, x, y, drag);
    if (pdfCaret) return pdfCaret;
    if (doc.caretPositionFromPoint) {
      const pos = doc.caretPositionFromPoint(x, y);
      if (pos) return { node: pos.offsetNode, offset: pos.offset };
    }
    if (doc.caretRangeFromPoint) {
      const range = doc.caretRangeFromPoint(x, y);
      if (range) return { node: range.startContainer, offset: range.startOffset };
    }
    return null;
  }, []);

  const isSelectableContent = useCallback(
    (doc: Document, x: number, y: number): boolean => {
      const pos = findPositionAtPoint(doc, x, y);
      if (!pos) return false;
      if (isOcrNode(pos.node)) return false;

      // Must be a text node
      if (pos.node.nodeType !== Node.TEXT_NODE) return false;

      const textNode = pos.node as Text;
      const textLength = textNode.length;
      if (textLength === 0) return false;

      // Create a range around the caret position to get the character bounds
      const range = doc.createRange();
      try {
        // Get bounds of character at or after the caret position
        const startOffset = Math.min(pos.offset, textLength - 1);
        const endOffset = Math.min(pos.offset + 1, textLength);
        range.setStart(textNode, startOffset);
        range.setEnd(textNode, endOffset);

        const rects = range.getClientRects();
        for (const rect of rects) {
          const tolerance = 20;
          if (
            x >= rect.left - tolerance &&
            x <= rect.right + tolerance &&
            y >= rect.top - tolerance &&
            y <= rect.bottom + tolerance
          ) {
            return true;
          }
        }
      } catch {
        return false;
      }

      return false;
    },
    [findPositionAtPoint],
  );

  const rangeFromPositions = useCallback(
    (
      doc: Document,
      startPos: { node: Node; offset: number },
      endPos: { node: Node; offset: number },
    ) => {
      const newRange = doc.createRange();
      try {
        // Order the ends by boundary point, not by node: a node comparison
        // ranks an element before the text inside it, so an end point on the
        // text's container (a PDF text layer past its last line) flipped the
        // range.
        newRange.setStart(startPos.node, startPos.offset);
        const forward = newRange.comparePoint(endPos.node, endPos.offset) >= 0;
        if (forward) newRange.setEnd(endPos.node, endPos.offset);
        else newRange.setStart(endPos.node, endPos.offset);

        if (newRange.collapsed) {
          return null;
        }

        snapDragToWords(newRange, forward);
        return newRange;
      } catch (e) {
        console.warn('Failed to create range:', e);
        return null;
      }
    },
    [],
  );

  // Build the range from the DOM-anchored start (captured at pointer-down) to the
  // current end-point. Anchoring the start to the DOM — not its coordinates — is
  // what lets the highlight continue across a corner auto page-turn. Falls back to
  // resolving the start coords when the down point did not land on a text node.
  const buildRangeFromAnchor = useCallback(
    (doc: Document, endPoint: Point) => {
      // A drag keeps reporting to the page it started on once the pointer is
      // over another page, and the browser clamps such a point back onto this
      // page's text. Resolve nothing there, so the preview stays where the
      // pointer left the page instead of jumping to unrelated lines. Only a
      // fixed-layout page is its own document: a reflowable section spans
      // every page, and the clamped point is how a drag reaches its corner.
      const win = doc.defaultView;
      if (
        getBookData(bookKey)?.isFixedLayout &&
        win &&
        (endPoint.x < 0 ||
          endPoint.y < 0 ||
          endPoint.x > win.innerWidth ||
          endPoint.y > win.innerHeight)
      ) {
        return null;
      }
      const startPos =
        startPosRef.current ??
        (startPointRef.current
          ? findPositionAtPoint(doc, startPointRef.current.x, startPointRef.current.y)
          : null);
      const endPos = findPositionAtPoint(doc, endPoint.x, endPoint.y, startPos ?? undefined);
      // Both ends must lie in this page's content: a page hidden by a turn
      // resolves any point to its document node, and a turn re-renders a PDF
      // page's text layer, detaching the start; neither can extend the range.
      if (!endPos || !startPos || !doc.body?.contains(endPos.node)) return null;
      if (!doc.body.contains(startPos.node)) return null;
      return rangeFromPositions(doc, startPos, endPos);
    },
    [bookKey, getBookData, findPositionAtPoint, rangeFromPositions],
  );

  // Read settings from the store when used: these callbacks are memoized for
  // as long as the book is open, and most settings edits (highlight opacity or
  // colors in the Theme panel, any global view setting) store a new settings
  // object (#7842).
  const createAnnotation = useCallback((cfi: string, text?: string) => {
    const { globalReadSettings } = useSettingsStore.getState().settings;
    const style = globalReadSettings.highlightStyle;
    const color = globalReadSettings.highlightStyles[style];
    const annotation: BookNote = {
      id: annotationIdRef.current,
      type: 'annotation',
      cfi,
      style,
      color,
      text: text ?? '',
      note: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    return annotation;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Store a finished annotation in the booknotes (restyling an existing record
  // with the same cfi in place, keeping its id and note) and save. Returns the record
  // as stored, so callers that keep referring to it (the range editor) hold
  // the persisted identity.
  const persistAnnotation = useCallback(
    (annotation: BookNote): BookNote => {
      const config = getConfig(bookKey)!;
      const progress = getProgress(bookKey)!;
      const { booknotes: annotations = [] } = config;
      const existingIndex = annotations.findIndex(
        (a) => a.cfi === annotation.cfi && a.type === 'annotation' && a.style && !a.deletedAt,
      );

      let stored: BookNote;
      if (existingIndex !== -1) {
        const existing = annotations[existingIndex]!;
        stored = {
          ...mergeRestyledAnnotation(existing, annotation),
          page: progress.page,
          updatedAt: nextBooknoteStamp(existing),
        };
        annotations[existingIndex] = stored;
      } else {
        stored = { ...annotation, page: progress.page };
        annotations.push(stored);
      }

      const updatedConfig = updateBooknotes(bookKey, annotations);
      if (updatedConfig) {
        saveConfig(envConfig, bookKey, updatedConfig, useSettingsStore.getState().settings);
      }
      return stored;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bookKey],
  );

  // Draw (or redraw) the live preview highlight for a range and reposition the
  // loupe. Shared by the pointer-move handler and the after-turn re-emit.
  const drawPreview = useCallback(
    (doc: Document, index: number, newRange: Range, dragPoint: Point): boolean => {
      const view = getView(bookKey);
      if (!view) return false;
      const covered = getPdfCfiRange(newRange);
      const cfi = view.getCFI(index, covered);
      if (!cfi) return false;

      clearPreviewAnnotation();
      const annotation = createAnnotation(cfi);
      const views = getViewsById(bookKey.split('-')[0]!);
      views.forEach((v) => v?.addAnnotation(annotation));
      previewAnnotationRef.current = annotation;
      previewRangeRef.current = { range: newRange, cfi, contents: covered.cloneContents() };

      const progress = getProgress(bookKey);
      setEditingAnnotation(annotation);
      setSelection({
        key: bookKey,
        text: '',
        cfi,
        page: progress?.page || 0,
        range: newRange,
        index,
        annotated: true,
      });

      // Convert iframe pointer coords to parent viewport coords for the loupe
      setExternalDragPoint(toParentViewportPoint(doc, dragPoint.x, dragPoint.y));
      return true;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bookKey, clearPreviewAnnotation, createAnnotation, getViewsById],
  );

  const handleInstantAnnotationPointerDown = useCallback(
    (doc: Document, index: number, ev: PointerEvent) => {
      if (!isInstantAnnotationEnabled()) return false;

      // Only handle primary button (left click / touch / stylus)
      if (ev.button !== 0) return false;

      if (!isSelectableContent(doc, ev.clientX, ev.clientY)) return false;

      startPointRef.current = { x: ev.clientX, y: ev.clientY };
      // Anchor the start to the DOM so the range survives a page scroll.
      startPosRef.current = findPositionAtPoint(doc, ev.clientX, ev.clientY);
      lastEndPointRef.current = null;
      startDocRef.current = doc;
      startIndexRef.current = index;
      previewAnnotationRef.current = null;
      previewRangeRef.current = null;
      annotationIdRef.current = uniqueId();
      engageRangeRef.current = null;
      dragPaintedRef.current = false;
      return true;
    },
    [isInstantAnnotationEnabled, isSelectableContent, findPositionAtPoint],
  );

  // The still hold engaged (touch/pen): preview the word under the finger —
  // the anchored feedback the suppressed system long-press selection used to
  // provide. A release without a drag commits exactly this word.
  const handleInstantAnnotationEngage = useCallback(
    (doc: Document, index: number) => {
      if (!isInstantAnnotationEnabled()) return;
      const start = startPointRef.current;
      if (!start) return;
      const lang = getBookData(bookKey)?.book?.primaryLanguage;
      const wordRange = getWordRangeFromPoint(doc, start.x, start.y, lang);
      if (!wordRange) return;
      engageRangeRef.current = wordRange;
      drawPreview(doc, index, wordRange, start);
    },
    [bookKey, getBookData, isInstantAnnotationEnabled, drawPreview],
  );

  const handleInstantAnnotationPointerMove = useCallback(
    (doc: Document, index: number, ev: PointerEvent) => {
      if (!isInstantAnnotationEnabled()) return false;

      const view = getView(bookKey);
      if (!startPointRef.current || !startDocRef.current || !view) {
        return false;
      }

      const endPoint: Point = { x: ev.clientX, y: ev.clientY };
      const startPoint = startPointRef.current;

      const deltaX = Math.abs(endPoint.x - startPoint.x);
      const deltaY = Math.abs(endPoint.y - startPoint.y);
      const distance = Math.sqrt(Math.pow(deltaX, 2) + Math.pow(deltaY, 2));
      // need a longer horizontal or vertical drag to avoid accidental selections
      if (distance < 20 || (deltaX / deltaY < 5 && deltaY / deltaX < 5 && distance < 30)) {
        return false;
      }

      const newRange = buildRangeFromAnchor(doc, endPoint);
      if (!newRange) return false;

      lastEndPointRef.current = endPoint;
      const drawn = drawPreview(doc, index, newRange, endPoint);
      if (drawn) dragPaintedRef.current = true;
      return drawn;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isInstantAnnotationEnabled, buildRangeFromAnchor, drawPreview],
  );

  // Rebuild the preview from the held position after a corner auto page-turn: the
  // start stays DOM-anchored on the previous page while the end-point coordinates
  // now resolve to content on the page just turned to.
  const reapplyInstantAnnotation = useCallback(() => {
    const doc = startDocRef.current;
    const endPoint = lastEndPointRef.current;
    if (!doc || !endPoint) return;
    const newRange = buildRangeFromAnchor(doc, endPoint);
    if (newRange && drawPreview(doc, startIndexRef.current, newRange, endPoint)) {
      dragPaintedRef.current = true;
    }
  }, [buildRangeFromAnchor, drawPreview]);

  const handleInstantAnnotationPointerCancel = useCallback(() => {
    if (!isInstantAnnotationEnabled()) return false;

    startPointRef.current = null;
    startPosRef.current = null;
    lastEndPointRef.current = null;
    startDocRef.current = null;
    engageRangeRef.current = null;
    clearInstantAnnotationState();
    return true;
  }, [isInstantAnnotationEnabled, clearInstantAnnotationState]);

  const handleInstantAnnotationPointerUp = useCallback(
    async (doc: Document, index: number, ev: PointerEvent): Promise<boolean | 'editor'> => {
      if (!isInstantAnnotationEnabled()) return false;

      const view = getView(bookKey);
      if (!startPointRef.current || !view) {
        startPointRef.current = null;
        startPosRef.current = null;
        lastEndPointRef.current = null;
        startDocRef.current = null;
        engageRangeRef.current = null;
        clearInstantAnnotationState();
        return false;
      }

      const endPoint: Point = { x: ev.clientX, y: ev.clientY };
      const startPoint = startPointRef.current;
      const heldWordRange = engageRangeRef.current;

      // After a drag, commit what the preview showed instead of resolving the
      // release point again. The release lands where the last move did, but a
      // PDF text layer drops its `.selecting` state first, so that point then
      // resolves to the bare layer and the range ran from the page top; and a
      // release over another page's document can't resolve against the start
      // page at all, which dropped the whole highlight. Build the fallback
      // before clearing the anchor (it reads startPosRef).
      const previewed = dragPaintedRef.current ? previewRangeRef.current : null;
      let newRange = previewed?.range ?? buildRangeFromAnchor(doc, endPoint);
      if (previewed?.range.collapsed) {
        newRange = doc.createRange();
        newRange.selectNodeContents(previewed.contents);
      }

      startPointRef.current = null;
      startPosRef.current = null;
      lastEndPointRef.current = null;
      startDocRef.current = null;
      engageRangeRef.current = null;

      const distance = Math.sqrt(
        Math.pow(endPoint.x - startPoint.x, 2) + Math.pow(endPoint.y - startPoint.y, 2),
      );

      // A pure still hold (engaged on a word, never dragged): commit the
      // previewed word as a real highlight and leave the annotation range
      // editor open on it. The state mirrors tapping an existing highlight —
      // a selection carrying the real text with `isTextSelected` left false —
      // so the Annotator's selection effect shows the options row and the
      // editor instead of running the instant quick action.
      if (distance < 10 && heldWordRange && !dragPaintedRef.current) {
        const text = await getAnnotationText(heldWordRange);
        const cfi = view.getCFI(index, heldWordRange);
        if (text && cfi && text.trim().length > 0) {
          clearPreviewAnnotation();
          const annotation = createAnnotation(cfi, text);
          const views = getViewsById(bookKey.split('-')[0]!);
          views.forEach((v) => v?.addAnnotation(annotation));
          const stored = persistAnnotation(annotation);
          const progress = getProgress(bookKey);
          setEditingAnnotation(stored);
          setSelection({
            key: bookKey,
            text,
            cfi,
            page: progress?.page || 0,
            range: heldWordRange,
            index,
            annotated: true,
          });
          setExternalDragPoint(null);
          return 'editor';
        }
      }

      // A barely-moved gesture is a tap, not a highlight — unless a preview was
      // actually drawn during the drag (after a cross-page turn the finger can
      // land near its start screen-position while the range spans pages).
      if (distance < 10 && !dragPaintedRef.current) {
        clearInstantAnnotationState();
        return false;
      }

      if (!newRange) {
        clearInstantAnnotationState();
        return false;
      }

      const text = await getAnnotationText(newRange);
      const cfi = previewed?.cfi ?? view.getCFI(index, getPdfCfiRange(newRange));

      if (!text || !cfi || text.trim().length === 0) {
        clearInstantAnnotationState();
        return false;
      }

      clearInstantAnnotationState();
      const annotation = createAnnotation(cfi, text);
      const views = getViewsById(bookKey.split('-')[0]!);
      views.forEach((v) => v?.addAnnotation(annotation));
      persistAnnotation(annotation);

      return true;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      isInstantAnnotationEnabled,
      buildRangeFromAnchor,
      getAnnotationText,
      clearInstantAnnotationState,
      persistAnnotation,
    ],
  );

  const cancelInstantAnnotation = useCallback(() => {
    startPointRef.current = null;
    startPosRef.current = null;
    lastEndPointRef.current = null;
    startDocRef.current = null;
    engageRangeRef.current = null;
    clearInstantAnnotationState();
  }, [clearInstantAnnotationState]);

  return {
    isInstantAnnotationEnabled,
    handleInstantAnnotationPointerDown,
    handleInstantAnnotationEngage,
    handleInstantAnnotationPointerMove,
    handleInstantAnnotationPointerCancel,
    handleInstantAnnotationPointerUp,
    reapplyInstantAnnotation,
    cancelInstantAnnotation,
  };
};
