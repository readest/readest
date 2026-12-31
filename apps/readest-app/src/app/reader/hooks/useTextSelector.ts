import { useEffect, useRef } from 'react';
import { BookNote } from '@/types/book';
import { Insets } from '@/types/misc';
import { Renderer } from '@/types/view';
import { useEnv } from '@/context/EnvContext';
import { useReaderStore } from '@/store/readerStore';
import { useBookData } from '@/store/bookDataStore';
import { getOSPlatform } from '@/utils/misc';
import { eventDispatcher } from '@/utils/event';
import { LONG_HOLD_THRESHOLD } from '@/services/constants';
import {
  holdSystemSelectionMenuOff,
  suppressSystemSelectionMenu,
} from '@/hooks/useSystemSelectionMenu';
import { initJieba } from '@/utils/jieba';
import { LINK_TOUCH_HOLD_CLASS, TEXT_SELECTED_CLASS } from '@/utils/style';
import {
  caretWindowPos,
  getCaretPointFromPoint,
  getWordRangeFromPoint,
  isBackwardSelection,
  isHyphenHandleBugProneRange,
  isPointerInsideSelection,
  isSteppedSelection,
  Point,
  rangeFromAnchorToPoint,
  repairJumpedSelectionRange,
  reselectRange,
  splitsChineseByCharacter,
  trimSelectionToPage,
  TextSelection,
  trimNoteMarkersFromWordRange,
  trimRangeWhitespaceAroundPoint,
  widenToChineseWord,
} from '@/utils/sel';
import { paintPdfSelection } from '@/utils/pdfSelection';
import { getPdfCaretPosition, getPdfCfiRange } from '@/utils/pdfText';
import { asTextField } from '@/utils/textField';
import { useAutoPageTurn } from './useAutoPageTurn';
import { useInstantAnnotation } from './useInstantAnnotation';
import {
  applyCrossDocSegments,
  buildCrossDocSegments,
  CrossDocSegment,
  DocPosition,
  findContentAtPoint,
  getCaretPosition,
  getCaretPositionInText,
  isTextAtPoint,
  rangeBetweenPositions,
  SectionAnchor,
  SelectionBounds,
  setNativeDragFrozen,
  toDocPoint,
  toWindowPoint,
} from '../utils/crossDocSelection';
import { toParentViewportPoint } from '../utils/annotatorUtil';
import {
  detectMediaTarget,
  getContextMenuImage,
  getImageViewerGesture,
  releaseImageHoldClick,
  setImageHoldClick,
  markSelectionDismissClick,
} from '../utils/iframeEventHandlers';

// Instant-highlight quick action: on touch a plain tap and a swipe are both
// page-turn gestures, so the highlight must not engage on pointer-down or it
// swallows the tap/swipe (an Android tap-to-paginate regression). It only engages
// after the finger has held still on the text for this long; a tap releases first
// and a swipe moves first, so both fall through to pagination. Mouse input is not
// gated — a click vs. a press-drag is already unambiguous.
const INSTANT_HOLD_MS = 300;
// Movement past this many CSS px during the hold means the user is swiping, not
// settling in to highlight, so the pending engagement is cancelled.
const INSTANT_HOLD_MOVE_PX = 10;
// How far a pointer must travel before it counts as dragging a selection rather
// than resting on it. A long press drifts a pixel or two, and taking that drift
// for a drag let the long-press selection arm the corner turn by itself.
const SELECTION_DRAG_SLOP_PX = 10;
// The farthest a finger on a selection handle is from the end it holds.
const HANDLE_REACH_PX = 60;
// Ignore tiny pointer jitter, but preserve a deliberate double-click-drag even
// when it only extends the selection into adjacent whitespace.
const DOUBLE_CLICK_DRAG_MOVE_PX = 3;

const LOOKUP_PREVIEW = 'readest-lookup-preview';

// Window coordinates of a pointer event in a section document. A fixed-layout
// page can be shown at a CSS scale, so undo it as well as the frame's offset
// (the inverse of toDocPoint).
const windowPointOf = (doc: Document, ev: PointerEvent): Point =>
  toWindowPoint(doc, { x: ev.clientX, y: ev.clientY }) ?? { x: ev.clientX, y: ev.clientY };

const isOnScreen = (range: Range, renderer: Renderer) => {
  const word = range.getBoundingClientRect();
  const page = range.startContainer.ownerDocument!.defaultView!.frameElement!;
  const { left, top } = page.getBoundingClientRect();
  const book = renderer.getBoundingClientRect();
  return (
    left + word.left >= book.left &&
    left + word.right <= book.right &&
    top + word.top >= book.top &&
    top + word.bottom <= book.bottom
  );
};

export const useTextSelector = (
  bookKey: string,
  contentInsets: Insets,
  setSelection: React.Dispatch<React.SetStateAction<TextSelection | null>>,
  setEditingAnnotation: React.Dispatch<React.SetStateAction<BookNote | null>>,
  setExternalDragPoint: React.Dispatch<React.SetStateAction<Point | null>>,
  getAnnotationText: (range: Range) => Promise<string>,
  handleDismissPopup: () => void,
) => {
  const { appService } = useEnv();
  const { getView, getViewSettings, getProgress } = useReaderStore();
  const view = getView(bookKey);
  const bookData = useBookData(bookKey);
  const bookLang = bookData?.book?.primaryLanguage;
  const osPlatform = getOSPlatform();

  // A word selection in a Chinese book widens through jieba where the platform
  // splits Chinese by character (#8018); load it before the first one.
  useEffect(() => {
    if (bookLang?.startsWith('zh') && splitsChineseByCharacter()) initJieba().catch(() => {});
  }, [bookLang]);

  // Corner-dwell auto page-turn (#1354), driven by every selection gesture
  // through the point it drags — see useAutoPageTurn.
  const {
    isAutoTurning,
    turnHint,
    noteAutoTurnPoint,
    cancel: cancelAutoTurn,
    onAfterTurn,
  } = useAutoPageTurn(bookKey, contentInsets);

  const isPopuped = useRef(false);
  const isUpToPopup = useRef(false);
  const isTextSelected = useRef(false);
  // A touch or pen tap while the selection toolbar is up is there to dismiss
  // it. The webview clears the selection only after the release (WebView2 with
  // the tap's compatibility mousedown), so the toolbar is already closed when
  // the tap's single click arrives, and that click must not also turn the page.
  // A mouse release marks its click instead (markSelectionDismissClick).
  const isTapDismissingPopup = useRef(false);
  const isTouchStarted = useRef(false);
  // A drag of the WebView's own selection handles (Android), which sends no touch.
  const isHandleDragging = useRef(false);
  // A touch selectionchange deferred until the gesture ends, with the page it
  // came from: the toolbar opens once the finger lifts instead of following
  // (and covering) the text being selected (#8220). Processed in handleTouchEnd.
  const pendingTouchSelection = useRef<{ doc: Document; index: number } | null>(null);
  const selectionPosition = useRef<number | null>(null);
  const lastPointerType = useRef<string>('mouse');
  // Not `lastPointerType`: the touchstart of a pen makes that 'touch'.
  const pressedPointerType = useRef<string>('mouse');
  // Whether a pointer drag (mouse/touch selection) is currently in progress.
  // Desktop selections defer to pointerup, but a keyboard selection adjustment
  // (#4728) has no pointer drag — handleSelectionchange uses this to refresh the
  // popup/range for keyboard-driven changes while still deferring mid-drag.
  const isPointerDown = useRef(false);
  // A mouse release can land outside the selected text after scrolling. Keep
  // the selection's endpoints from the press so only a new/extended selection
  // opens the toolbar there, not an unchanged selection from an earlier drag.
  const mouseSelectionAtPointerDown = useRef<{
    doc: Document;
    anchorNode: Node | null;
    anchorOffset: number;
    focusNode: Node | null;
    focusOffset: number;
  } | null>(null);
  // Tracked from the moves themselves rather than from pointerdown, because a
  // WebKit selection handle drag delivers moves without a matching down.
  const pointerDragActive = useRef(false);
  const selectionDragging = useRef(false);
  // Whether that drag feeds the page turn (see noteSelectionDrag).
  const selectionFeedsTurn = useRef(false);
  // Where this gesture's pointer travel is measured from — the first move of the
  // gesture, for the same reason.
  const dragOriginRef = useRef<Point | null>(null);
  // How far the finger holding a selection handle is off the line it drags.
  const grabOffset = useRef<Point>({ x: 0, y: 0 });
  const isInstantAnnotating = useRef(false);
  const isInstantAnnotated = useRef(false);
  const annotationStartPoint = useRef<Point | null>(null);
  // The element instant annotating set `user-select: none` on, so the exact same
  // element is restored on release (the pointerup target may differ once the
  // finger has moved across nodes).
  const instantAnnotationTarget = useRef<HTMLElement | null>(null);
  // Cleanup for the listeners an instant-annotating gesture holds: the
  // after-turn re-emit (a corner auto-turn rebuilds the preview from the held
  // position onto the new page) and the release outside every page.
  const instantGestureCleanup = useRef<(() => void) | null>(null);
  // Pending instant-highlight still-hold (touch/pen). While a hold is in flight
  // these remember the press so the timer can engage at the same spot; the gate
  // is armed in handlePointerDown and dropped by a release or a swipe.
  const instantHoldTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const instantHoldTarget = useRef<HTMLElement | null>(null);
  const instantHoldStartClient = useRef<Point | null>(null);
  const instantHoldStartWindow = useRef<{ x: number; y: number } | null>(null);
  // Pending image long press on iOS (#6574): where the touch went down and the
  // timer that opens the image menu if it stays there.
  const imageHold = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(
    null,
  );
  // Latest pointer position in window coords (from pointermove or, on Android,
  // native touchmove): what the auto page-turn follows, and the finger position
  // the Android hyphen repair rebuilds from.
  const pointerPos = useRef<{ x: number; y: number } | null>(null);
  const mouseDoubleClickRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  // A touch gesture that starts with nothing selected and whose selection
  // appears in one step made the browser's word selection (long-press or
  // double-tap). A handle drag starts from a selection; a long-press that goes
  // on to drag changes the range again. `range` is the first selection seen.
  const touchWordGestureRef = useRef<{ range: Range | null; changed: boolean } | null>(null);
  // The live range a word gesture normalized. Re-applying it fires a
  // selectionchange that must publish the same normalized selection.
  const wordGestureRef = useRef<{
    range: Range;
    trimPoint?: { node: Node; offset: number } | null;
    // A Chinese word widened from one character (#8018), on the app's handles.
    widened?: boolean;
  } | null>(null);

  // Android hyphen selection-bounds bug (#1553): the selection anchor captured
  // at the first selectionchange of a touch gesture, plus whether that initial
  // range is prone to the bug (starts at the first word of a hyphenated
  // paragraph). Evaluated once per gesture.
  const gestureInitialRef = useRef<{ node: Node; offset: number; prone: boolean } | null>(null);
  // While we mutate the DOM selection ourselves (handle suppression, custom
  // handle drags), selectionchange events are echoes of our own writes —
  // handleSelectionchange must ignore them. Cleared on a delay because
  // selectionchange dispatches a task after the mutation.
  const programmaticSelectionRef = useRef(false);
  // Text extraction may finish out of order; only the newest selection may publish.
  const selectionPublicationId = useRef(0);
  const programmaticClearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // `view.select()` (vim find, #7281) selects its target from the relocate it
  // fires, before that selection's selectionchange. A selection made by
  // navigation, and the keyboard extending it, is not a long-press: it opens
  // the toolbar, never the instant quick action. Ends at the next pointer press
  // or when the selection is cleared.
  const navigatedSelectionRef = useRef(false);

  // Cross-page selection (#5809). Fixed-layout pages are separate iframes, so a
  // selection dragged onto the next page is kept as one native selection per
  // page and published as a single TextSelection with `segments`.
  // The DOM-anchored start of a mouse selection drag, captured at pointer-down.
  const dragAnchorRef = useRef<SectionAnchor | null>(null);
  // The mouse drag selecting on a PDF page: where it started and where it is.
  const pdfDragRef = useRef<{
    doc: Document;
    anchor: DocPosition;
    caret: DocPosition;
    hasMoved?: boolean;
  } | null>(null);
  // Live state while the pointer/finger is over a page other than the anchor's.
  // `frozen`: the anchor page's native drag has been frozen (mouse path).
  const crossDocRef = useRef<{
    anchor: SectionAnchor;
    segments: CrossDocSegment[];
    frozen: boolean;
  } | null>(null);

  // #5427: Chromium can (re)show the floating selection ActionMode through
  // paths that never fire a cancelable contextmenu event (handle-drag release,
  // window focus regain, TextClassifier callbacks), so handleContextmenu's
  // preventDefault alone cannot keep it off Readest's own toolbar. The page
  // holds the native gate exactly while its text is selected — with no
  // selection anywhere the flag is off, so system Cut/Copy/Paste menus in
  // editable fields keep working.
  const selectionMenuHolder = useRef({}).current;

  const guardProgrammaticSelection = () => {
    if (programmaticClearTimer.current) clearTimeout(programmaticClearTimer.current);
    programmaticSelectionRef.current = true;
  };

  const releaseProgrammaticSelection = () => {
    if (programmaticClearTimer.current) clearTimeout(programmaticClearTimer.current);
    programmaticClearTimer.current = setTimeout(() => {
      programmaticSelectionRef.current = false;
    }, 150);
  };

  const getContents = () => getView(bookKey)?.renderer?.getContents?.() ?? [];

  // The cross-page selection (#5809) exists only for fixed-layout pages in
  // scroll mode, where the next page is on screen to continue onto. Reflowable
  // books and paginated fixed layout keep the single-document behaviour.
  const crossPageEnabled = () => !!bookData?.isFixedLayout && !!getViewSettings(bookKey)?.scrolled;

  // Extend the selection anchored at `anchor` to the page under `point`
  // (window coords): the anchor page to its edge, pages between in full, the
  // target page up to the caret under the point. Returns whether a cross-page
  // state is active afterwards; over the anchor page itself the state is left
  // (the native drag takes over again).
  const extendCrossDocTo = (anchor: SectionAnchor, point: Point): boolean => {
    const contents = getContents();
    const target = findContentAtPoint(contents, point);
    if (!target) return !!crossDocRef.current;
    if (target.doc === anchor.doc) {
      clearCrossDoc();
      return false;
    }
    const local = toDocPoint(target.doc, point);
    const caret = local && getCaretPositionInText(target.doc, local.x, local.y);
    if (!caret) return !!crossDocRef.current;
    const segments = buildCrossDocSegments(anchor, { ...target, pos: caret }, contents);
    if (segments.length === 0) return !!crossDocRef.current;
    // Our own writes: their selectionchange echoes are not user input.
    guardProgrammaticSelection();
    applyCrossDocSegments(segments, contents, anchor);
    crossDocRef.current = { anchor, segments, frozen: crossDocRef.current?.frozen ?? false };
    return true;
  };

  // Leave the cross-page state. Unless `keepSelections` (committing), the
  // other pages' parts are cleared so only the anchor page's selection remains.
  const clearCrossDoc = (keepSelections = false) => {
    const state = crossDocRef.current;
    if (!state) return;
    crossDocRef.current = null;
    if (state.frozen) setNativeDragFrozen(state.anchor.doc, false);
    if (!keepSelections) {
      for (const { doc } of state.segments) {
        if (doc !== state.anchor.doc) doc.getSelection()?.removeAllRanges();
      }
    }
    releaseProgrammaticSelection();
  };

  // Publish the per-page parts as one selection: all their text joined, the
  // range/cfi/index anchored on the first part (#5809).
  const makeCrossDocSelection = async (segments: CrossDocSegment[], handlesSuppressed = false) => {
    const publication = ++selectionPublicationId.current;
    const parts: { range: Range; index: number; text: string }[] = [];
    for (const segment of segments) {
      const range = rangeBetweenPositions(segment.doc, segment.start, segment.end);
      if (!range) continue;
      const text = await getAnnotationText(range);
      if (!text.trim()) continue;
      parts.push({ range, index: segment.index, text });
    }
    const first = parts[0];
    if (!first || publication !== selectionPublicationId.current) return false;
    isTextSelected.current = true;
    const progress = getProgress(bookKey);
    setSelection({
      key: bookKey,
      text: parts.map((part) => part.text).join(' '),
      cfi: view?.getCFI(first.index, getPdfCfiRange(first.range)),
      page: bookData?.isFixedLayout ? first.index + 1 : progress?.page || 0,
      range: first.range,
      index: first.index,
      segments: parts.length > 1 ? parts : undefined,
      handlesSuppressed,
    });
    return true;
  };

  // Drive a selection from the app's own handles (SelectionRangeEditor): the
  // dragged end follows `point` (window coords) while `anchor` stays put. Over
  // the anchor's page the selection is rebuilt there; over another page it
  // continues across pages (#5809). Resolves to the selection's new outer
  // bounds, or null when the point is over no page.
  const dragSelectionTo = async (
    anchor: SectionAnchor,
    point: Point,
    commit: boolean,
  ): Promise<SelectionBounds | null> => {
    const rangeBounds = (doc: Document, index: number, range: Range): SelectionBounds => ({
      start: { doc, index, pos: { node: range.startContainer, offset: range.startOffset } },
      end: { doc, index, pos: { node: range.endContainer, offset: range.endOffset } },
    });
    const segmentBounds = (segments: CrossDocSegment[]): SelectionBounds | null => {
      const first = segments[0];
      const last = segments.at(-1);
      if (!first || !last) return null;
      return {
        start: { doc: first.doc, index: first.index, pos: first.start },
        end: { doc: last.doc, index: last.index, pos: last.end },
      };
    };
    // A release that resolves to no new range (off any page, or collapsed on the
    // anchor) still commits what the drag has built so far.
    const commitLive = async (): Promise<SelectionBounds | null> => {
      const segments = crossDocRef.current?.segments ?? [];
      if (segments.length > 0) {
        clearCrossDoc(true);
        await makeCrossDocSelection(segments, true);
        return segmentBounds(segments);
      }
      // The drag's writes held the programmatic guard; the drag is over, so let
      // later selectionchange events through again.
      releaseProgrammaticSelection();
      const sel = anchor.doc.getSelection();
      if (!sel || !isValidSelection(sel)) return null;
      await makeSelection(sel, anchor.index, false, true);
      return rangeBounds(anchor.doc, anchor.index, sel.getRangeAt(0));
    };

    if (!crossPageEnabled()) {
      // Single-document drag (reflowable books, paginated fixed layout): the
      // range runs from the anchor to the caret under the point in the anchor's
      // own document, exactly as the handles always worked.
      const localPoint = toDocPoint(anchor.doc, point);
      const range = localPoint
        ? rangeFromAnchorToPoint(
            anchor.doc,
            anchor.pos.node,
            anchor.pos.offset,
            localPoint.x,
            localPoint.y,
            anchor.pos,
          )
        : null;
      if (!range) return commit ? commitLive() : null;
      await applyProgrammaticSelection(range, anchor.index, commit);
      return rangeBounds(anchor.doc, anchor.index, range);
    }
    const target = findContentAtPoint(getContents(), point);
    if (!target) return commit ? commitLive() : null;
    if (target.doc === anchor.doc) {
      clearCrossDoc();
      const local = toDocPoint(anchor.doc, point);
      const caret = local && getCaretPositionInText(anchor.doc, local.x, local.y, anchor.pos);
      const range = caret && rangeBetweenPositions(anchor.doc, anchor.pos, caret);
      if (!range) return commit ? commitLive() : null;
      await applyProgrammaticSelection(range, anchor.index, commit);
      return rangeBounds(anchor.doc, anchor.index, range);
    }
    if (!extendCrossDocTo(anchor, point)) return commit ? commitLive() : null;
    const segments = crossDocRef.current?.segments ?? [];
    if (commit) {
      clearCrossDoc(true);
      await makeCrossDocSelection(segments, true);
    }
    return segmentBounds(segments);
  };

  // Android, fixed-layout pages in scroll mode (#5809): the native selection
  // handles can't leave their page iframe (their touches never reach the page),
  // so once a touch gesture has made a selection swap them for the app's own
  // handles, which drag across pages. A selection that goes empty for one
  // painted frame drops its native handles; `handlesSuppressed` then brings up
  // the SelectionRangeEditor.
  const suppressNativeHandlesForPages = async () => {
    if (sanitizedGestureRef.current || !gestureInitialRef.current) return;
    if (!crossPageEnabled()) return;
    const content = getContents().find(
      (c) => c.doc && c.index != null && isValidSelection(c.doc.getSelection()!),
    );
    if (!content || content.index == null) return;
    const { doc, index } = content;
    const win = doc.defaultView;
    const sel = doc.getSelection();
    if (!win || !sel) return;
    sanitizedGestureRef.current = true;
    const range = sel.getRangeAt(0).cloneRange();
    const backward = isBackwardSelection(sel);
    guardProgrammaticSelection();
    sel.removeAllRanges();
    await new Promise<void>((resolve) =>
      win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve())),
    );
    // Bail if a competing gesture touched the selection while we waited.
    if (sel.rangeCount > 0 || range.collapsed) {
      releaseProgrammaticSelection();
      return;
    }
    reselectRange(sel, range, backward);
    releaseProgrammaticSelection();
    await makeSelection(sel, index, false, true);
  };

  // A lookup popup opening over a live selection can never stack above the
  // platform's own selection grabbers: iOS draws them (and the callout bar) as
  // UIKit views over the whole web layer, so they are outside the DOM and no
  // z-index reaches them. #5213 rules out just deselecting — the selection has
  // to survive the lookup so its dismiss lands back on the toolbar — so take
  // the grabbers away instead and leave the selection.
  //
  // Same trick as suppressNativeHandlesForPages: a selection that goes empty
  // for one painted frame drops its native handles, and re-adding the range
  // programmatically doesn't bring them back (Android only draws them for a
  // user-initiated selection, iOS only with the focus in the book).
  // `handlesSuppressed` then hands the job to the app's own handles, which do
  // stack below the popup.
  const suppressNativeSelectionHandles = async (publishIndex?: number) => {
    // Desktop has no grabbers to take away, and the dance would only churn the
    // selection the popup is anchored to.
    if (!appService?.isMobile) return;
    // A republish takes the page it is published for: the other page of a
    // spread can still hold an older selection.
    const content = getContents().find(
      (c) =>
        c.doc &&
        (publishIndex === undefined ? c.index != null : c.index === publishIndex) &&
        isValidSelection(c.doc.getSelection()!),
    );
    if (!content) return;
    const doc = content.doc;
    const win = doc.defaultView;
    const sel = doc.getSelection();
    if (!win || !sel) return;
    const range = sel.getRangeAt(0).cloneRange();
    const backward = isBackwardSelection(sel);
    guardProgrammaticSelection();
    sel.removeAllRanges();
    await new Promise<void>((resolve) =>
      win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve())),
    );
    // Bail if a competing gesture touched the selection while we waited: the
    // range we cloned is no longer the one on screen.
    if (sel.rangeCount > 0 || range.collapsed) {
      releaseProgrammaticSelection();
      return;
    }
    reselectRange(sel, range, backward);
    releaseProgrammaticSelection();
    if (publishIndex !== undefined) {
      await makeSelection(sel, publishIndex, false, true);
    } else {
      setSelection((prev) => (prev ? { ...prev, handlesSuppressed: true } : prev));
    }
  };

  // iOS draws neither highlight nor handles for a range put back while the focus is
  // outside the book, where the tap on the toolbar took it. Once the lookup is
  // closed, give the focus back: iOS draws both again and the app's handles can go.
  const restoreNativeSelectionHandles = ({ range, segments }: TextSelection) => {
    // Over several pages only the app's handles reach from one to the next.
    if (segments || !(appService?.isIOSApp || osPlatform === 'ios')) return;
    range.startContainer.ownerDocument?.defaultView?.focus();
    setSelection((prev) => prev && { ...prev, handlesSuppressed: false, quickActionHandled: true });
  };

  // Pin to Notebook narrows the book, and the paginator keeps the page's first text
  // in view: the word looked up can end up pages further on. Go to the word once the
  // pages are laid out again; scrolled, only if it is off screen.
  const followLookupThroughPin = ({ range, backward, popup }: TextSelection) => {
    const renderer = getView(bookKey)?.renderer;
    if (!renderer || popup || bookData?.isFixedLayout) return;
    const goToWord = () => {
      if (renderer.scrolled && isOnScreen(range, renderer)) return;
      const selected = isTextSelected.current;
      guardProgrammaticSelection();
      renderer.scrollToAnchor?.(range, selected ? 'selection' : undefined);
      releaseProgrammaticSelection();
      if (selected) restoreSelectionRange(range, backward);
    };
    renderer.addEventListener('stabilized', goToWord, { once: true });
  };

  // Put back a selection the app dropped itself (#6213). The instant dictionary
  // quick action deselects as it opens so no platform selection UI paints over
  // the popup; when the lookup closes the word has to be selectable again, or
  // there is no route left to highlighting or copying it (re-selecting with a
  // quick action armed just opens the dictionary again).
  //
  // The re-add is programmatic, so the native grabbers stay away — the engine
  // only draws them for a user-initiated selection — and the selectionchange
  // echo is ignored. The published TextSelection is deliberately left untouched:
  // a new object there would read as a fresh selection in the Annotator and run
  // the quick action a second time.
  const restoreSelectionRange = (range: Range, backward = false) => {
    const doc = range.startContainer.ownerDocument;
    const sel = doc?.getSelection();
    if (!sel || range.collapsed) return false;
    guardProgrammaticSelection();
    reselectRange(sel, range, backward);
    releaseProgrammaticSelection();
    if (sel.rangeCount === 0) return false;
    isTextSelected.current = true;
    return true;
  };

  const {
    isInstantAnnotationEnabled,
    handleInstantAnnotationPointerDown,
    handleInstantAnnotationEngage,
    handleInstantAnnotationPointerMove,
    handleInstantAnnotationPointerCancel,
    handleInstantAnnotationPointerUp,
    reapplyInstantAnnotation,
  } = useInstantAnnotation({
    bookKey,
    getAnnotationText,
    setSelection,
    setEditingAnnotation,
    setExternalDragPoint,
  });

  // Chromium gives the text selected inside a text field as the page's selection
  // too, but a collapsed one. It is the field's, not book text (#10221).
  const isValidSelection = (sel: Selection) => {
    return sel && !sel.isCollapsed && sel.toString().trim().length > 0 && sel.rangeCount > 0;
  };

  const isSameRange = (a: Range, b: Range) =>
    a.startContainer === b.startContainer &&
    a.startOffset === b.startOffset &&
    a.endContainer === b.endContainer &&
    a.endOffset === b.endOffset;

  // Feed the current selection to the touch word-gesture check and report
  // whether it is still the one-step word selection.
  const isTouchWordSelection = (sel: Selection) => {
    const gesture = touchWordGestureRef.current;
    if (!gesture || !isValidSelection(sel)) return false;
    const range = sel.getRangeAt(0);
    if (!gesture.range) gesture.range = range.cloneRange();
    else if (!isSameRange(range, gesture.range)) gesture.changed = true;
    return !gesture.changed;
  };

  const makeSelection = async (
    sel: Selection,
    index: number,
    rebuildRange = false,
    handlesSuppressed = false,
    trimPoint?: { node: Node; offset: number } | null,
    wordGesture = false,
  ) => {
    const publication = ++selectionPublicationId.current;
    isTextSelected.current = true;
    const navigated = navigatedSelectionRef.current;
    let liveRange = sel.getRangeAt(0);
    const lastGesture = wordGestureRef.current;
    const sameAsLast = !!lastGesture && isSameRange(liveRange, lastGesture.range);
    // A long-press on Chinese in Android's WebView selects one character
    // (#8018): publish its word. The page selection takes the word only once
    // the finger lifts: set from script, it stops the press from dragging the
    // selection on, and it has no WebView handles, so the app's own take over.
    let word =
      wordGesture && appService?.isAndroidApp ? widenToChineseWord(liveRange, bookLang) : null;
    let widened = sameAsLast && !!lastGesture?.widened;
    if (word && !isTouchStarted.current) {
      guardProgrammaticSelection();
      sel.removeAllRanges();
      sel.addRange(word);
      releaseProgrammaticSelection();
      liveRange = sel.getRangeAt(0);
      if (touchWordGestureRef.current) touchWordGestureRef.current.range = liveRange.cloneRange();
      word = null;
      widened = true;
    }
    if (widened) handlesSuppressed = true;
    if (wordGesture) {
      wordGestureRef.current = { range: liveRange.cloneRange(), trimPoint, widened };
    } else if (lastGesture && sameAsLast) {
      trimPoint = lastGesture.trimPoint;
      wordGesture = true;
    } else {
      wordGestureRef.current = null;
    }
    const backward = isBackwardSelection(sel);
    if (rebuildRange) {
      reselectRange(sel, liveRange, backward);
      liveRange = sel.getRangeAt(0);
    }
    // One page holds the live selection: drop a stale one left on another page
    // (the far part of an earlier cross-page selection, or the last vim find
    // match), guarded so its selectionchange doesn't dismiss the popup this
    // selection is opening.
    const ownerDoc = liveRange.startContainer?.ownerDocument;
    const stale =
      crossPageEnabled() || navigated
        ? getContents().filter(
            (c) => c.doc && c.doc !== ownerDoc && c.doc.getSelection()?.rangeCount,
          )
        : [];
    if (stale.length > 0) {
      guardProgrammaticSelection();
      stale.forEach((c) => c.doc.getSelection()?.removeAllRanges());
      releaseProgrammaticSelection();
    }
    // Selection.getRangeAt() returns the live, associated Range by reference.
    // Clone only for double-click normalization so native touch paths retain
    // their established Range behavior and browser handles stay untouched.
    const range = word ?? (trimPoint || wordGesture ? liveRange.cloneRange() : liveRange);
    if (trimPoint) trimRangeWhitespaceAroundPoint(range, trimPoint.node, trimPoint.offset);
    if (wordGesture) trimNoteMarkersFromWordRange(range);
    const text = await getAnnotationText(range);
    if (publication !== selectionPublicationId.current) return;
    const progress = getProgress(bookKey);
    // A touch selection on Windows and Linux takes the app's own handles. The
    // webview draws touch handles only for a selection the user made, so they
    // go when the release re-adds the range (`rebuildRange`), and nothing was
    // left to extend the word a long press selects (#7820).
    const desktopTouch =
      lastPointerType.current === 'touch' && (osPlatform === 'windows' || osPlatform === 'linux');
    setSelection({
      key: bookKey,
      text,
      cfi: view?.getCFI(index, getPdfCfiRange(range)),
      page: bookData?.isFixedLayout ? index + 1 : progress?.page || 0,
      range,
      index,
      handlesSuppressed: handlesSuppressed || desktopTouch,
      ...(backward && { backward }),
      ...(navigated && { quickActionHandled: true }),
    });
  };

  const handleRendererRelocate = (event: Event) => {
    const reason = (event as CustomEvent).detail?.reason;
    if (reason === 'selection') navigatedSelectionRef.current = true;
    // The paginator re-anchored after a re-layout, such as the Notebook pinning
    // beside the page: keep the Android selection pin (handleScroll) on the
    // page it chose, not on an offset from the old layout (#7789).
    // It then goes to the word looked up (followLookupThroughPin): 'selection'.
    if ((reason === 'anchor' || reason === 'selection') && selectionPosition.current !== null) {
      selectionPosition.current = getView(bookKey)?.renderer?.containerPosition ?? null;
    }
  };

  const startInstantAnnotating = (
    doc: Document,
    index: number,
    pointerId: number,
    target: HTMLElement,
    startPoint: Point,
  ) => {
    isInstantAnnotating.current = true;
    isInstantAnnotated.current = false;
    annotationStartPoint.current = startPoint;
    instantAnnotationTarget.current = target;
    if (view) view.renderer.scrollLocked = true;
    target.style.userSelect = 'none';
    instantGestureCleanup.current?.();
    const unsubscribeTurn = onAfterTurn(() => reapplyInstantAnnotation());
    // A turn that hides the page the drag started on (a PDF portrait spread
    // shows one page at a time) sends the release to the reader window rather
    // than to any page, so finish the highlight from there too.
    const releaseOutsidePages = (ev: PointerEvent) => {
      if (ev.pointerId === pointerId) handlePointerUp(doc, index, ev);
    };
    window.addEventListener('pointerup', releaseOutsidePages);
    instantGestureCleanup.current = () => {
      unsubscribeTurn();
      window.removeEventListener('pointerup', releaseOutsidePages);
    };
  };

  const stopInstantAnnotating = () => {
    isInstantAnnotating.current = false;
    isInstantAnnotated.current = false;
    annotationStartPoint.current = null;
    if (view) view.renderer.scrollLocked = false;
    instantGestureCleanup.current?.();
    instantGestureCleanup.current = null;
    if (instantAnnotationTarget.current) {
      instantAnnotationTarget.current.style.userSelect = '';
      instantAnnotationTarget.current = null;
    }
  };

  // Drop a pending still-hold without engaging (tap released early, finger
  // swiped, or the gesture was cancelled).
  const cancelInstantHold = () => {
    if (instantHoldTimer.current) {
      clearTimeout(instantHoldTimer.current);
      instantHoldTimer.current = null;
    }
    instantHoldTarget.current = null;
    instantHoldStartClient.current = null;
    instantHoldStartWindow.current = null;
  };

  // Begin the touch still-hold: engage the instant annotation only once the
  // finger has stayed put on the text for INSTANT_HOLD_MS. preventDefault is NOT
  // called here, so a tap or swipe that bows out keeps its native page-turn.
  // The native long-press selection needs no suppression here: instant mode
  // makes the content non-selectable at the stylesheet level (getStyles) —
  // JS-applied user-select at pointer-down proved too late for iOS WebKit's
  // long-press recognizer.
  const armInstantHold = (doc: Document, index: number, ev: PointerEvent) => {
    instantHoldTarget.current = ev.target as HTMLElement;
    instantHoldStartClient.current = { x: ev.clientX, y: ev.clientY };
    instantHoldStartWindow.current = windowPointOf(doc, ev);
    if (instantHoldTimer.current) clearTimeout(instantHoldTimer.current);
    instantHoldTimer.current = setTimeout(() => {
      instantHoldTimer.current = null;
      const target = instantHoldTarget.current;
      const startClient = instantHoldStartClient.current;
      const start = instantHoldStartWindow.current;
      const now = pointerPos.current;
      cancelInstantHold();
      if (!target || !startClient) return;
      // Backstop the move-driven cancel: if the finger drifted during the hold,
      // treat it as a swipe and bow out.
      if (start && now && Math.hypot(now.x - start.x, now.y - start.y) > INSTANT_HOLD_MOVE_PX) {
        handleInstantAnnotationPointerCancel();
        return;
      }
      startInstantAnnotating(doc, index, ev.pointerId, target, startClient);
      // Preview the word under the finger right away (the feedback the
      // suppressed system long-press selection used to give); a release
      // without a drag commits it and opens the range editor.
      handleInstantAnnotationEngage(doc, index);
    }, INSTANT_HOLD_MS);
  };

  // While a still-hold is pending, a move past the threshold means the user is
  // swiping to turn the page — cancel so the swipe isn't swallowed.
  const maybeCancelInstantHoldOnMove = () => {
    const start = instantHoldStartWindow.current;
    const now = pointerPos.current;
    if (!instantHoldTimer.current || !start || !now) return;
    if (Math.hypot(now.x - start.x, now.y - start.y) > INSTANT_HOLD_MOVE_PX) {
      cancelInstantHold();
      handleInstantAnnotationPointerCancel();
    }
  };

  // A selection handle hangs off its line, so the finger holding one is past the
  // text it selects: in the page corner, while the selection ends at the last
  // character. The gap is measured where the drag starts, across the lines only.
  const handleGrabOffset = (doc: Document, finger: Point): Point => {
    const none = { x: 0, y: 0 };
    const sel = doc.getSelection();
    if (lastPointerType.current === 'mouse' || !sel || !isValidSelection(sel)) return none;
    const reach = (end: Point | null) =>
      end ? Math.hypot(finger.x - end.x, finger.y - end.y) : Infinity;
    const anchor = caretWindowPos(doc, sel.anchorNode, sel.anchorOffset);
    const focus = caretWindowPos(doc, sel.focusNode, sel.focusOffset);
    const end = reach(anchor) < reach(focus) ? anchor : focus;
    if (!end || reach(end) > HANDLE_REACH_PX) return none;
    return getViewSettings(bookKey)?.vertical
      ? { x: finger.x - end.x, y: 0 }
      : { x: 0, y: finger.y - end.y };
  };

  // Whether the pointer has actually travelled since this gesture began. A
  // pointermove arriving is not a drag: on touch every move looks like one, so
  // without this a long press that drifted a pixel marked its own selection as
  // dragged, and a finger then resting at the page edge flipped the page.
  const noteDragTravel = (doc: Document): boolean => {
    const now = pointerPos.current;
    if (!now) return false;
    const origin = dragOriginRef.current;
    if (!origin) {
      dragOriginRef.current = now;
      grabOffset.current = handleGrabOffset(doc, now);
      return false;
    }
    return Math.hypot(now.x - origin.x, now.y - origin.y) > SELECTION_DRAG_SLOP_PX;
  };

  // What the last drag had selected before its release cut it to the page.
  const cutSelectionText = useRef<string | null>(null);

  // A new gesture: nothing is a drag yet.
  const beginSelectionDrag = () => {
    cutSelectionText.current = null;
    pointerDragActive.current = false;
    selectionDragging.current = false;
    dragOriginRef.current = null;
  };

  // The gesture is over: drop the per-gesture drag latches and any pending
  // corner turn (with the edge mark it drew). Leaving the latches set let a
  // later move with no drag of its own inherit them and turn the page.
  const endSelectionDrag = () => {
    pointerDragActive.current = false;
    selectionDragging.current = false;
    selectionFeedsTurn.current = false;
    dragOriginRef.current = null;
    cancelAutoTurn();
  };

  // The release of a drag: text on a page that isn't shown must not stay selected
  // unseen. Returns whether the selection was cut.
  const endDragOnShownPage = (doc: Document): boolean => {
    if (!selectionDragging.current && !isHandleDragging.current) return false;
    const sel = doc.getSelection();
    if (isAutoTurning.current || !sel || !isValidSelection(sel)) return false;
    const dragged = sel.toString();
    if (!trimSelectionToPage(sel)) return false;
    cutSelectionText.current = dragged;
    guardProgrammaticSelection();
    releaseProgrammaticSelection();
    return true;
  };

  // iOS puts the end of the drag back some 40 ms after the lift. A cut made once
  // it has done so stays. Returns whether the change was that.
  const recutRestoredSelection = (sel: Selection): boolean => {
    if (cutSelectionText.current === null || sel.toString() !== cutSelectionText.current) {
      return false;
    }
    cutSelectionText.current = null;
    guardProgrammaticSelection();
    setTimeout(() => {
      trimSelectionToPage(sel);
      releaseProgrammaticSelection();
    });
    return true;
  };

  // Opens Readest's image menu for the image at the event's point, if any.
  const openImageMenu = (
    event: Pick<MouseEvent, 'target' | 'clientX' | 'clientY'>,
    isTouch: boolean,
  ): boolean => {
    const { clientX, clientY } = event;
    const doc = (event.target as Node).ownerDocument!;
    const onText = isTextAtPoint(doc, clientX, clientY);
    // A long press on text selects it, PDF text over a scanned page included.
    if (isTouch && onText) return false;
    // A PDF page's image can lie under all of its text. Once some is selected, a
    // right-click on text or a hold, as on a selection handle, is for the text.
    if ('getImageAt' in doc && (isTouch || onText) && doc.getSelection()?.isCollapsed === false)
      return false;
    // A book whose images and tables open on a long press opens the viewer
    // instead (#7145, #6872). PDF images have no file of their own to show, so
    // they keep the menu.
    const media = isTouch ? detectMediaTarget(event.target as HTMLElement) : null;
    // A table held while text is selected is left to the selection.
    const selecting = media?.elementType === 'table' && doc.getSelection()?.isCollapsed === false;
    if (media && !selecting && getImageViewerGesture(bookKey) === 'longPress') {
      setImageHoldClick(bookKey, event.target);
      window.postMessage({ type: 'iframe-open-media', bookKey, ...media }, '*');
      return true;
    }
    const getImage = getContextMenuImage(event);
    if (!getImage) return false;
    const { x, y } = toParentViewportPoint(doc, clientX, clientY);
    eventDispatcher.dispatch('image-context-menu', { bookKey, getImage, x, y });
    return true;
  };

  const cancelImageHold = () => {
    if (imageHold.current) clearTimeout(imageHold.current.timer);
    imageHold.current = null;
  };

  // iOS WebKit fires no contextmenu for a long press, so a touch held still on
  // an image opens the image menu here. A release, a move past the slop or a
  // pointercancel (WebKit taking the touch to scroll) drops it.
  const armImageHold = (ev: PointerEvent) => {
    cancelImageHold();
    const { target, clientX, clientY } = ev;
    const timer = setTimeout(() => {
      imageHold.current = null;
      openImageMenu({ target, clientX, clientY }, true);
    }, LONG_HOLD_THRESHOLD);
    imageHold.current = { timer, x: clientX, y: clientY };
  };

  const isLongPressOff = (pointerType: string) =>
    pointerType === 'touch' &&
    !!appService?.isMobileApp &&
    !!getViewSettings(bookKey)?.disableLongPressSelect;

  // Chromium asks before a long press selects the word under it. iOS doesn't:
  // FoliateViewer turns the gesture off natively there (#10174).
  const handleSelectStart = (ev: Event) => {
    if (isPointerDown.current && isLongPressOff(pressedPointerType.current)) ev.preventDefault();
  };

  const handlePointerDown = (doc: Document, index: number, ev: PointerEvent) => {
    navigatedSelectionRef.current = false;
    beginSelectionDrag();
    setImageHoldClick(bookKey, null);
    lastPointerType.current = ev.pointerType;
    pressedPointerType.current = ev.pointerType;
    isTapDismissingPopup.current =
      ev.pointerType !== 'mouse' && (isTextSelected.current || isPopuped.current);
    const selection = ev.pointerType === 'mouse' ? doc.getSelection() : null;
    mouseSelectionAtPointerDown.current = selection
      ? {
          doc,
          anchorNode: selection.anchorNode,
          anchorOffset: selection.anchorOffset,
          focusNode: selection.focusNode,
          focusOffset: selection.focusOffset,
        }
      : null;
    const isTouchPress = ev.pointerType === 'touch' || ev.pointerType === 'pen';
    touchWordGestureRef.current =
      isTouchPress && !isValidSelection(doc.getSelection() as Selection)
        ? { range: null, changed: false }
        : null;
    if (appService?.isAndroidApp && ev.pointerType === 'touch') {
      doc.documentElement.classList.add(LINK_TOUCH_HOLD_CLASS);
    }
    if ((appService?.isIOSApp || osPlatform === 'ios') && ev.pointerType === 'touch')
      armImageHold(ev);
    isPointerDown.current = true;
    clearCrossDoc();
    dragAnchorRef.current = null;
    pdfDragRef.current = null;

    if (isInstantAnnotationEnabled() && !isLongPressOff(ev.pointerType)) {
      const eligible = handleInstantAnnotationPointerDown(doc, index, ev);
      if (!eligible) return;
      const isTouch = ev.pointerType === 'touch' || ev.pointerType === 'pen';
      if (isTouch) {
        // Touch: gate behind a still hold so a tap or swipe still turns the page.
        armInstantHold(doc, index, ev);
      } else {
        // Mouse: a press-drag is an unambiguous highlight intent; engage at once.
        ev.preventDefault();
        startInstantAnnotating(doc, index, ev.pointerId, ev.target as HTMLElement, {
          x: ev.clientX,
          y: ev.clientY,
        });
      }
    }

    // Remember where a mouse selection drag starts, for extendPdfDrag and so it
    // can continue onto an adjacent page iframe (#5809).
    if (
      !isInstantAnnotating.current &&
      ev.pointerType === 'mouse' &&
      ev.button === 0 &&
      bookData?.isFixedLayout &&
      isTextAtPoint(doc, ev.clientX, ev.clientY)
    ) {
      const pdfCaret = getPdfCaretPosition(doc, ev.clientX, ev.clientY);
      const pos = pdfCaret ?? getCaretPosition(doc, ev.clientX, ev.clientY);
      if (pos && crossPageEnabled()) dragAnchorRef.current = { doc, index, pos };
      // A press on selected text drags that text.
      const sel = doc.getSelection()!;
      if (pdfCaret && !(isValidSelection(sel) && isPointerInsideSelection(sel, ev, 0)))
        pdfDragRef.current = { doc, anchor: pdfCaret, caret: pdfCaret };
    }
  };

  // UI Events exposes the current click count on mousedown (`detail`). Record
  // the second primary-button press before pointerup publishes the native word
  // selection, so any browser-added separator can be removed exactly once.
  const handleMouseDown = (ev: MouseEvent) => {
    const doubleClickEnabled = !getViewSettings(bookKey)?.disableDoubleClick;
    mouseDoubleClickRef.current =
      doubleClickEnabled && ev.button === 0 && ev.detail === 2
        ? { x: ev.clientX, y: ev.clientY, moved: false }
        : null;
    // The browser extends these by the word or from the old selection.
    if (ev.detail > 1 || ev.shiftKey) pdfDragRef.current = null;
  };

  // The browser extends a mouse drag on a PDF page only while the pointer is
  // over letters: it stalls in every gap, and past the page's edge it runs back
  // to the page start. Select up to the caret level with the pointer instead.
  // The browser can't be kept from extending the selection (Chromium does so
  // even when the move is cancelled) and scrolls the view as it does, so correct
  // what it selected in every frame, before it is painted.
  const extendPdfDrag = () => {
    const drag = pdfDragRef.current;
    if (!drag || !pointerPos.current || crossDocRef.current) return;
    const { doc, anchor } = drag;
    const point = toDocPoint(doc, pointerPos.current);
    const sel = doc.getSelection();
    if (!point || !sel) return;
    // Also with the pointer held still, as the page can be zoomed under it
    const caret = getPdfCaretPosition(doc, point.x, point.y, anchor) ?? drag.caret;
    drag.caret = caret;
    if (
      sel.anchorNode !== anchor.node ||
      sel.anchorOffset !== anchor.offset ||
      sel.focusNode !== caret.node ||
      sel.focusOffset !== caret.offset
    )
      sel.setBaseAndExtent(anchor.node, anchor.offset, caret.node, caret.offset);
    paintPdfSelection(doc);
  };

  const runPdfDrag = () => {
    const drag = pdfDragRef.current;
    if (!drag || drag.hasMoved) return;
    const tick = () => {
      if (pdfDragRef.current !== drag) return;
      extendPdfDrag();
      requestAnimationFrame(tick);
    };
    drag.hasMoved = true;
    requestAnimationFrame(tick);
  };

  const handlePointerMove = (doc: Document, index: number, ev: PointerEvent) => {
    // foliate-js pans the page with this drag
    if (ev.defaultPrevented) pdfDragRef.current = null;
    const doubleClick = mouseDoubleClickRef.current;
    if (
      doubleClick &&
      ev.pointerType === 'mouse' &&
      Math.hypot(ev.clientX - doubleClick.x, ev.clientY - doubleClick.y) >=
        DOUBLE_CLICK_DRAG_MOVE_PX
    ) {
      doubleClick.moved = true;
    }
    const hold = imageHold.current;
    if (hold && Math.hypot(ev.clientX - hold.x, ev.clientY - hold.y) > INSTANT_HOLD_MOVE_PX) {
      cancelImageHold();
    }
    // The listener lives on the book iframe's document, so ev.clientX/Y are in
    // the (very wide, multi-column) iframe viewport. Map to window coordinates
    // via the iframe element's on-screen rect and scale, like the selection caret.
    pointerPos.current = windowPointOf(doc, ev);
    maybeCancelInstantHoldOnMove();
    if (isInstantAnnotating.current) {
      // In scroll mode, detect gesture direction before committing to annotation.
      // Cancel if the gesture is along the scroll axis (vertical for normal, horizontal
      // for vertical writing mode) since the user likely intends to scroll.
      if (!isInstantAnnotated.current && annotationStartPoint.current) {
        const dx = Math.abs(ev.clientX - annotationStartPoint.current.x);
        const dy = Math.abs(ev.clientY - annotationStartPoint.current.y);
        const distance = Math.sqrt(dx * dx + dy * dy);
        const viewSettings = getViewSettings(bookKey);
        const isScrollGesture = viewSettings?.vertical ? dy < 3 * dx : dx < 3 * dy;
        if (distance >= 10 && isScrollGesture) {
          stopInstantAnnotating();
          handleInstantAnnotationPointerCancel();
          return;
        }
      }
      ev.preventDefault();
      // Sticky once a preview is drawn: a later move that can't resolve (the
      // pointer has left the start page) must not re-arm the scroll-gesture
      // check above, which would cancel the highlight mid-drag.
      isInstantAnnotated.current =
        handleInstantAnnotationPointerMove(doc, index, ev) || isInstantAnnotated.current;
      // Cross-page instant highlight: feed the finger corner into the same dwell
      // machine native selection uses, so the page turns and the highlight
      // continues across the boundary (the start is DOM-anchored in
      // useInstantAnnotation so it survives the scroll).
      noteAutoTurnPoint(getViewSettings(bookKey)?.scrolled ? null : pointerPos.current);
      return;
    }

    // Cross-page drag (#5809): the browser keeps delivering a mouse drag to the
    // iframe it started in, even once the pointer is over another page iframe.
    // Over another page, extend the selection into it and freeze the origin
    // page's native drag (which would otherwise chase the out-of-frame pointer);
    // back over the origin page the native drag resumes.
    const dragAnchor = dragAnchorRef.current;
    if (dragAnchor && ev.pointerType === 'mouse' && ev.buttons & 1 && pointerPos.current) {
      if (extendCrossDocTo(dragAnchor, pointerPos.current)) {
        const state = crossDocRef.current;
        if (state && !state.frozen) {
          setNativeDragFrozen(dragAnchor.doc, true);
          state.frozen = true;
        }
      }
    }
    if (ev.buttons & 1) runPdfDrag();
    // Released where the page didn't see it, as in a menu
    else pdfDragRef.current = null;

    // Pointer-driven auto page-turn (#1354) for web/desktop/iOS. Android uses
    // native touchmove (handleNativeTouchMove) — the iframe pointermove doesn't
    // fire there during a native selection drag.
    const isAndroid = osPlatform === 'android' && appService?.isAndroidApp;
    if (isAndroid) return;
    // Only an active drag arms the turn: a mouse merely resting in the corner with
    // a selection on screen would otherwise turn the page on its own. For a mouse
    // that means a held button; for any pointer it means the finger has actually
    // travelled, not just twitched.
    pointerDragActive.current =
      noteDragTravel(doc) && (ev.pointerType === 'mouse' ? (ev.buttons & 1) !== 0 : true);
    noteSelectionDrag(doc);
  };

  // Native touchmove — the pointer engagement signal during a native
  // selection drag when the webview withholds DOM moves. The native x/y
  // are physical device pixels relative to the window; convert to CSS px.
  const handleNativeTouchMove = (x: number, y: number, doc: Document) => {
    const dpr = window.devicePixelRatio || 1;
    pointerPos.current = { x: x / dpr, y: y / dpr };
    pointerDragActive.current = noteDragTravel(doc);
    maybeCancelInstantHoldOnMove();
    // Instant highlight has no DOM selection (user-select is off); feed the
    // finger directly so the drag can turn the page across boundaries.
    if (isInstantAnnotating.current) {
      noteAutoTurnPoint(getViewSettings(bookKey)?.scrolled ? null : pointerPos.current);
      return;
    }
    return noteSelectionDrag(doc);
  };

  const handlePointerCancel = (doc: Document, _index: number, _ev: PointerEvent) => {
    isPointerDown.current = false;
    // A cancelled press never clicks, so it has no single click to consume.
    isTapDismissingPopup.current = false;
    mouseSelectionAtPointerDown.current = null;
    cancelImageHold();
    doc.documentElement.classList.remove(LINK_TOUCH_HOLD_CLASS);
    mouseDoubleClickRef.current = null;
    clearCrossDoc();
    dragAnchorRef.current = null;
    pdfDragRef.current = null;
    // A pending still-hold that never engaged: drop it so a swipe-takeover
    // (Android fires pointercancel when the browser starts scrolling) keeps its
    // native page-turn instead of being swallowed.
    cancelInstantHold();
    // In the mobile apps the native-touch bridge reports the real release,
    // even when the webview cancels DOM pointer events during a selection
    // handle drag. Keep the dwell and drag latches until that native release.
    // Everywhere else pointercancel IS the end: no pointerup or touchend
    // follows it, so this is the only chance to drop the turn and the edge mark.
    if (!appService?.isAndroidApp && !appService?.isIOSApp) endSelectionDrag();
    if (isInstantAnnotating.current) {
      stopInstantAnnotating();
      handleInstantAnnotationPointerCancel();
    }
  };

  // Android (#1553): when a touch selection starts on the first word of a
  // hyphenated paragraph, Blink paints the start handle on the paragraph's
  // last hyphen and drag gestures re-anchor the selection base there. At
  // gesture end: restore the intended range if the anchor jumped, then clear
  // and re-add the selection through the Selection API — a selection that goes
  // empty for one painted frame loses its touch-handle visibility, so the
  // broken native handles disappear (the app's own handles take over) while
  // the highlight stays.
  const sanitizedGestureRef = useRef(false);
  const sanitizeAndroidHyphenSelection = async (doc: Document, index: number) => {
    if (sanitizedGestureRef.current) return;
    const sel = doc.getSelection();
    const win = doc.defaultView;
    if (!sel || !win || !isValidSelection(sel)) return;
    // Only act when THIS gesture produced a selection — a tap that merely
    // dismisses an existing selection must not re-assert it here.
    const initial = gestureInitialRef.current;
    if (!initial) return;
    const viewSettings = getViewSettings(bookKey);
    // The initial range is prone (long-press on the first word), or the
    // gesture dragged the selection start back onto a hyphenated paragraph
    // start (upward selection) — either way the painted start bound is bogus.
    const prone =
      initial.prone || isHyphenHandleBugProneRange(sel.getRangeAt(0), viewSettings?.vertical);
    if (!prone) return;
    sanitizedGestureRef.current = true;
    let finalRange = sel.getRangeAt(0);
    if (initial.prone) {
      // The corrupted drag can leave EITHER selection end at the bogus bound
      // (base re-anchor or extent overshoot). The trustworthy facts are the
      // gesture-initial anchor and the finger position (pointerPos, reset at
      // touchstart and fed by native touchmove): rebuild between those when
      // the gesture moved; otherwise fall back to the anchor-jump repair.
      const p = pointerPos.current;
      const localPoint = p ? toDocPoint(doc, p) : null;
      const clamped = localPoint
        ? rangeFromAnchorToPoint(doc, initial.node, initial.offset, localPoint.x, localPoint.y)
        : null;
      const repaired = clamped ?? repairJumpedSelectionRange(sel, initial.node, initial.offset);
      if (repaired) finalRange = repaired;
    }
    guardProgrammaticSelection();
    sel.removeAllRanges();
    await new Promise<void>((resolve) =>
      win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve())),
    );
    // A competing gesture may have touched the selection while we waited —
    // e.g. a tap collapses the old selection to a caret at the tapped point,
    // which can also mutate `finalRange` in place. Re-asserting then would
    // resurrect a stale (or collapsed) selection, so bail out instead.
    if (sel.rangeCount > 0 || finalRange.collapsed) {
      releaseProgrammaticSelection();
      return;
    }
    sel.addRange(finalRange);
    releaseProgrammaticSelection();
    await makeSelection(sel, index, false, true);
  };

  // Replace the live DOM selection from the custom selection handles. Guarded
  // so the resulting selectionchange echoes are ignored; a commit refreshes
  // the selection state (and thus the popup) once the drag ends.
  const applyProgrammaticSelection = async (range: Range, index: number, commit: boolean) => {
    const doc = range.startContainer.ownerDocument;
    const sel = doc?.getSelection();
    if (!doc || !sel) return;
    guardProgrammaticSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    if (commit) {
      releaseProgrammaticSelection();
      await makeSelection(sel, index, false, true);
    }
  };

  // A double-click / touch double-tap on a word: select the word (like a
  // long-press selection) and route it through the same selection state that
  // drives the quick action / annotation toolbar. Desktop native selection is
  // finalized in handlePointerUp; touch double-tap still needs this synthesized
  // range when the platform has no native word-select gesture.
  const handleDoubleClick = async (doc: Document, index: number, x: number, y: number) => {
    if (isInstantAnnotating.current) return;
    const sel = doc.getSelection();
    if (!sel || isValidSelection(sel)) return;
    const range = getWordRangeFromPoint(doc, x, y, bookLang);
    if (!range) return;
    guardProgrammaticSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    releaseProgrammaticSelection();
    // With the instant-highlight stylesheet suppression active, WebKit may
    // refuse the programmatic selection on non-selectable content.
    if (sel.rangeCount === 0) return;
    // No isUpToPopup latch here: a double-tap is two taps both consumed by the
    // double-click detection, so no trailing single-click follows that would
    // dismiss the popup — the next deliberate tap should dismiss it normally.
    await makeSelection(sel, index, false);
  };

  const handlePointerUp = async (doc: Document, index: number, ev?: PointerEvent) => {
    // A held finger can outlast the window started when the viewer opened.
    releaseImageHoldClick(bookKey);
    isPointerDown.current = false;
    const mouseSelectionAtDown = mouseSelectionAtPointerDown.current;
    mouseSelectionAtPointerDown.current = null;
    cancelImageHold();
    doc.documentElement.classList.remove(LINK_TOUCH_HOLD_CLASS);
    if (!crossDocRef.current) endDragOnShownPage(doc);
    endSelectionDrag();
    const mouseDoubleClick = mouseDoubleClickRef.current;
    mouseDoubleClickRef.current = null;
    dragAnchorRef.current = null;
    if (pdfDragRef.current?.hasMoved) extendPdfDrag();
    pdfDragRef.current = null;

    // Cross-page drag (#5809): the release ends the drag; commit the per-page
    // parts as one selection (re-applied, so a native drag that fought the
    // anchor page's part mid-gesture can't leave it stale).
    if (crossDocRef.current) {
      const { anchor } = crossDocRef.current;
      if (ev) {
        extendCrossDocTo(anchor, windowPointOf(doc, ev));
      }
      const segments = crossDocRef.current?.segments ?? [];
      if (segments.length > 0) {
        guardProgrammaticSelection();
        applyCrossDocSegments(segments, getContents(), anchor);
        clearCrossDoc(true);
        isUpToPopup.current = true;
        await makeCrossDocSelection(segments);
        return;
      }
    }
    // A tap (or a long-press shorter than the hold) that never engaged: drop the
    // pending still-hold so the tap falls through to a page turn.
    if (instantHoldTimer.current) cancelInstantHold();
    if (isInstantAnnotating.current && ev) {
      stopInstantAnnotating();
      const handled = await handleInstantAnnotationPointerUp(doc, index, ev);
      if (handled === 'editor') {
        // The hold committed a word highlight and left the range editor open.
        // Consume the trailing click with the "this release leads to a popup"
        // latch (same as the selection popup flow) — the 200ms isTextSelected
        // latch below would let the click dismiss the fresh editor instead.
        isUpToPopup.current = true;
        return;
      }
      if (handled) {
        isTextSelected.current = true;
        setTimeout(() => {
          isTextSelected.current = false;
        }, 200);
        return;
      } else {
        // If instant annotation was not created, we let the event propagate
        // as an iframe click event which relies on a mousedown event
        (ev.target as Element)?.dispatchEvent(
          new MouseEvent('mousedown', {
            ...ev,
            bubbles: true,
            cancelable: true,
          }),
        );
      }
    }

    // Available on iOS and Desktop, fired at touchend or mouseup
    // Note that on Android, we mock pointer events with native touch events
    const sel = doc.getSelection() as Selection;
    if (isValidSelection(sel)) {
      const isPointerInside = ev && isPointerInsideSelection(sel, ev);
      const changedMouseSelection =
        ev?.pointerType === 'mouse' &&
        mouseSelectionAtDown?.doc === doc &&
        (sel.anchorNode !== mouseSelectionAtDown.anchorNode ||
          sel.anchorOffset !== mouseSelectionAtDown.anchorOffset ||
          sel.focusNode !== mouseSelectionAtDown.focusNode ||
          sel.focusOffset !== mouseSelectionAtDown.focusOffset);
      let trimPoint: { node: Node; offset: number } | null = null;
      if (
        isPointerInside &&
        ev.pointerType === 'mouse' &&
        mouseDoubleClick &&
        !mouseDoubleClick.moved
      ) {
        trimPoint = getCaretPointFromPoint(doc, mouseDoubleClick.x, mouseDoubleClick.y);
      }

      // iOS no longer needs a special path: the native plugin
      // (ContextMenuSuppressor) suppresses the system selection menu, so
      // iOS selections go through the same path as desktop.
      if (isPointerInside || changedMouseSelection) {
        isUpToPopup.current = true;
        makeSelection(sel, index, true, false, trimPoint, !!trimPoint || isTouchWordSelection(sel));
      } else if (appService?.isAndroidApp) {
        isUpToPopup.current = false;
      }
    } else if (ev?.pointerType === 'mouse' && (isTextSelected.current || isPopuped.current)) {
      // The press cleared the selection and its selectionchange was deferred
      // to this release. On a blank PDF page, pdf.js can move `.endOfContent`
      // under the pointer and Chromium sends no click (#6958). When a click
      // does follow, it must not also turn the page.
      // Text extraction from the last release may still be pending; drop it.
      selectionPublicationId.current++;
      handleDismissPopup();
      isTextSelected.current = false;
      isUpToPopup.current = false;
      if (ev.button === 0) markSelectionDismissClick(doc);
    }

    if (osPlatform === 'android' && appService?.isAndroidApp) {
      // The WebView keeps a long-press's release to itself (the page got a
      // pointercancel), so a Chinese word published mid-press takes the
      // selection here, at the native release (#8018).
      if (
        isValidSelection(sel) &&
        isTouchWordSelection(sel) &&
        widenToChineseWord(sel.getRangeAt(0), bookLang)
      ) {
        await makeSelection(sel, index, false, false, null, true);
      }
      await sanitizeAndroidHyphenSelection(doc, index);
      await suppressNativeHandlesForPages();

      // The native selection handles are windows of their own: no touch on them
      // reaches the page, so holding one at the edge can't turn it (#9768), and
      // on some WebViews they jump between the text runs of a PDF. After the
      // initial selection, use Readest's own SelectionRangeEditor handles for
      // subsequent endpoint adjustments. Cross-page mode already replaces them;
      // do not interfere with it or with a plain tap. An armed quick action has
      // already run on this selection, and republishing it would run the action
      // again, so those keep the native handles.
      const viewSettings = getViewSettings(bookKey);
      const quickActionArmed =
        !!viewSettings?.enableAnnotationQuickActions && !!viewSettings.annotationQuickAction;
      if (
        !crossPageEnabled() &&
        !quickActionArmed &&
        gestureInitialRef.current &&
        !sanitizedGestureRef.current
      ) {
        await suppressNativeSelectionHandles(index);
      }
    }
  };
  // Publishes a page's selection after a selectionchange, or dismisses the
  // toolbar once the selection is gone.
  const publishSelectionChange = (
    sel: Selection,
    index: number,
    wordGesture: boolean,
    handlesSuppressed = false,
  ) => {
    if (isValidSelection(sel)) {
      if (selectionPosition.current === null) {
        // Save the absolute container scroll, not `renderer.start` — the
        // latter is section-relative, so restoring it as `containerPosition`
        // snaps multi-section paginated views back to the first rendered
        // section (#873-related Android regression).
        selectionPosition.current = view?.renderer?.containerPosition ?? null;
      }
      makeSelection(sel, index, false, handlesSuppressed, null, wordGesture);
    } else {
      // Selection cleared (e.g. clicking outside the selection).
      // Dismiss immediately on all platforms; invalidate pending text extraction.
      selectionPublicationId.current++;
      // The keys can take it over a lone space on their way: not cleared.
      if (sel?.isCollapsed !== false) navigatedSelectionRef.current = false;
      if (isTextSelected.current) {
        handleDismissPopup();
        isTextSelected.current = false;
      }
      selectionPosition.current = null;
    }
  };
  const lookupPreview = useRef<HighlightRegistry | null>(null);
  const clearLookupPreview = () => {
    lookupPreview.current?.delete(LOOKUP_PREVIEW);
    lookupPreview.current = null;
  };

  // The release selects the whole Chinese word (#8018): paint the characters
  // it adds while the finger is down, keeping the native range so the press
  // can still drag (#8138).
  const previewLookupWord = (doc: Document, selected: Range, isEink: boolean) => {
    const word = widenToChineseWord(selected, bookLang);
    const win = doc.defaultView as (Window & typeof globalThis) | null;
    const registry = win?.CSS?.highlights;
    if (!word || !win?.Highlight || !registry || !doc.head) return;
    const ranges: Range[] = [];
    if (word.startOffset < selected.startOffset) {
      const before = word.cloneRange();
      before.setEnd(selected.startContainer, selected.startOffset);
      ranges.push(before);
    }
    if (word.endOffset > selected.endOffset) {
      const after = word.cloneRange();
      after.setStart(selected.endContainer, selected.endOffset);
      ranges.push(after);
    }
    let style = doc.getElementById(LOOKUP_PREVIEW);
    if (!style) {
      style = doc.createElement('style');
      style.id = LOOKUP_PREVIEW;
      doc.head.append(style);
    }
    style.textContent = isEink
      ? `::highlight(${LOOKUP_PREVIEW}) { color: var(--theme-bg-color); background: var(--theme-fg-color); }`
      : `::highlight(${LOOKUP_PREVIEW}) { background: Highlight; color: HighlightText; }
          body.theme-dark::highlight(${LOOKUP_PREVIEW}),
          body.theme-dark ::highlight(${LOOKUP_PREVIEW}) {
            background: color-mix(in srgb, var(--theme-primary-color) 40%, transparent);
            color: currentColor;
          }`;
    registry.set(LOOKUP_PREVIEW, new win.Highlight(...ranges));
    lookupPreview.current = registry;
  };

  const handleTouchStart = () => {
    clearLookupPreview();
    lastPointerType.current = 'touch';
    isTouchStarted.current = true;
    beginSelectionDrag();
    pendingTouchSelection.current = null;
    gestureInitialRef.current = null;
    sanitizedGestureRef.current = false;
    // Pointer positions are per-gesture: a stale point from a previous touch
    // must not steer this gesture's selection repair. Touch moves re-feed it.
    pointerPos.current = null;
  };
  const handleTouchMove = (ev: TouchEvent) => {
    if (isInstantAnnotating.current) {
      ev.preventDefault();
    }
  };
  // Ends the touch gesture and processes a selectionchange that was deferred
  // while the finger was down (see handleSelectionchange): the selection state
  // updates once, so the annotation popup appears once, at the release.
  const handleTouchEnd = () => {
    clearLookupPreview();
    isTouchStarted.current = false;
    isPointerDown.current = false;
    cancelInstantHold();
    const pending = pendingTouchSelection.current;
    const cut = !!pending && endDragOnShownPage(pending.doc);
    endSelectionDrag();
    pendingTouchSelection.current = null;
    if (!pending) return;
    const sel = pending.doc.getSelection() as Selection;
    // Android shows no handles of its own on a selection set from script.
    const handlesSuppressed = cut && !!appService?.isAndroidApp;
    publishSelectionChange(sel, pending.index, isTouchWordSelection(sel), handlesSuppressed);
  };

  // Android sends no touch for a drag of the WebView's own selection handles
  // (windows of their own); the native bridge passes on the cue Chromium gives
  // its own menu, hidden from the drag's start to its release. A touch on the
  // page reports its own release, so a cue during one is left to it.
  const handleSelectionHandleDrag = (dragging: boolean) => {
    if (dragging && !isTouchStarted.current) {
      isHandleDragging.current = true;
      handleTouchStart();
    } else if (!dragging && isHandleDragging.current) {
      handleTouchEnd();
      isHandleDragging.current = false;
    }
  };

  const handleTouchCancel = () => {
    clearLookupPreview();
    isTouchStarted.current = false;
    isTapDismissingPopup.current = false;
    isPointerDown.current = false;
    pendingTouchSelection.current = null;
    endSelectionDrag();
    cancelInstantHold();
  };

  // Feed the page turn while a pointer drags the selection. It follows the
  // pointer and never the selection's end, which rests at the last character of
  // the page whenever a selection stops there (#9750). Returns whether such a
  // drag is under way.
  const noteSelectionDrag = (doc: Document): boolean => {
    const sel = doc.getSelection();
    const dragging =
      !!sel && isValidSelection(sel) && pointerDragActive.current && selectionDragging.current;
    // Readest's own handles feed the turn themselves, and their moves arrive here
    // too: leave the turn alone unless this drag is the one that feeds it.
    if (!dragging && !selectionFeedsTurn.current) return false;
    selectionFeedsTurn.current = dragging;
    const finger = pointerPos.current;
    const { x, y } = grabOffset.current;
    noteAutoTurnPoint(
      dragging && finger && !getViewSettings(bookKey)?.scrolled
        ? { x: finger.x - x, y: finger.y - y }
        : null,
    );
    return dragging;
  };

  // Returns whether the change waits for the finger to lift: the selection is
  // moving under it, so the toolbar is put away until the release.
  const handleSelectionchange = (doc: Document, index: number): boolean => {
    const sel = doc.getSelection() as Selection;
    doc.documentElement.classList.toggle(TEXT_SELECTED_CLASS, sel?.isCollapsed === false);

    if (recutRestoredSelection(sel)) return false;
    // Echo of our own programmatic selection writes (handle suppression or a
    // custom-handle drag) — not user input.
    if (programmaticSelectionRef.current) return false;
    // Each page has its own registry: another page's change keeps this preview.
    if (lookupPreview.current === doc.defaultView?.CSS?.highlights) clearLookupPreview();
    // Every step counts, including ones deferred or skipped below.
    const touchWordGesture = isTouchWordSelection(sel);

    // Available on iOS, Android and Desktop, fired when the selection is changed.
    // On Android native app, this is the primary way to detect text selection.
    // On web with touch/pen in scroll mode, pointerup never fires (pointercancel
    // fires instead when browser takes over for scrolling), so we also handle
    // selectionchange for touch/pen input to pick up native text selections.
    const isAndroid = osPlatform === 'android' && appService?.isAndroidApp;
    const isTouchInput = lastPointerType.current === 'touch' || lastPointerType.current === 'pen';
    const viewSettings = getViewSettings(bookKey);

    // Only a selection that moves while a pointer is dragging arms the turn: the
    // long-press that creates one must not, or a finger that then rests at the
    // page edge would flip pages.
    if (isValidSelection(sel) && pointerDragActive.current) selectionDragging.current = true;

    if (isAndroid) holdSystemSelectionMenuOff(selectionMenuHolder, isValidSelection(sel));
    // iOS (#8045): app text selected before may have let the system menu
    // through; book text shows Readest's toolbar instead. Echoes of our own
    // writes returned above: they never bring the menu up, so leave it be.
    if (appService?.isIOSApp && isValidSelection(sel)) suppressSystemSelectionMenu(true);

    // First selection of an Android touch gesture: remember the anchor and
    // whether it is prone to the hyphen bounds bug (#1553), before any
    // drag-extension can corrupt it.
    if (isAndroid && !gestureInitialRef.current && isValidSelection(sel) && sel.anchorNode) {
      gestureInitialRef.current = {
        node: sel.anchorNode,
        offset: sel.anchorOffset,
        prone: isHyphenHandleBugProneRange(sel.getRangeAt(0), viewSettings?.vertical),
      };
    }

    // Auto page-turn (#1354): the pointer may already rest in the corner when the
    // selection follows it there.
    if (!noteSelectionDrag(doc)) cancelAutoTurn();

    // Desktop mouse selections defer to pointerup, but a keyboard selection
    // adjustment (#4728) has no pointerup — process it as long as a pointer drag
    // isn't in progress (mid-drag still defers to pointerup).
    if (!isAndroid && !isTouchInput && isPointerDown.current) return false;
    // A touch selection waits for the finger to lift (handleTouchEnd), as a
    // mouse selection waits for pointerup: published per change, the toolbar
    // followed the drag and covered the text being selected (#8220). The apps'
    // native-touch bridge reports every release; on the web a scroll-mode
    // gesture can end in pointercancel with no release, so it stays immediate.
    const releaseReported = appService?.isAndroidApp || appService?.isIOSApp;
    if (isTouchInput && isTouchStarted.current && (releaseReported || !viewSettings?.scrolled)) {
      if (isAndroid && touchWordGesture) {
        previewLookupWord(doc, sel.getRangeAt(0), !!viewSettings?.isEink);
      }
      // Text extraction from the last release may still be pending; drop it.
      selectionPublicationId.current++;
      // A later change on another page (one page's selection cleared as
      // another's begins) must not take the place of the one being made.
      if (!pendingTouchSelection.current || isValidSelection(sel)) {
        pendingTouchSelection.current = { doc, index };
      }
      // Android's page pin (handleScroll) holds the page from the first change.
      if (isValidSelection(sel) && selectionPosition.current === null) {
        selectionPosition.current = view?.renderer?.containerPosition ?? null;
      }
      return true;
    }
    // Android draws no handles for a selection set from script, and takes away the
    // ones it had, so the app's take over once a key moves the selection.
    const handlesSuppressed = osPlatform === 'android' && isSteppedSelection(sel);
    publishSelectionChange(sel, index, touchWordGesture, handlesSuppressed);
    return false;
  };
  const handleScroll = () => {
    // Prevent the container from scrolling when text is selected in paginated mode
    // FIXME: this is a workaround for issue #873
    if (osPlatform !== 'android' || !appService?.isAndroidApp) return;

    const viewSettings = getViewSettings(bookKey);
    if (viewSettings?.scrolled) return;

    // Don't fight a deliberate auto page-turn (#1354): without this the pin
    // below snaps the container straight back to the selection-start page and
    // the turn never sticks (the Android-only failure mode).
    if (isAutoTurning.current) return;

    const selecting = isTextSelected.current || !!pendingTouchSelection.current;
    if (selecting && view?.renderer && selectionPosition.current !== null) {
      view.renderer.containerPosition = selectionPosition.current;
    }
  };

  const handleShowPopup = (showPopup: boolean) => {
    if (showPopup && !isPopuped.current) {
      setTimeout(() => {
        isUpToPopup.current = false;
      }, 500);
    }
    isPopuped.current = showPopup;
  };

  const handleUpToPopup = () => {
    isUpToPopup.current = true;
  };

  const handleContextmenu = (event: Event) => {
    // Cut, Copy, Paste and Select All are in the system's menu (#10221).
    if (asTextField(event.target)) return;
    const pointerType = (event as PointerEvent).pointerType || lastPointerType.current;
    const isTouch = pointerType === 'touch' || pointerType === 'pen';
    // Images get Readest's own menu, from a right-click or, on Android, a long
    // press (#6574): the webview's differs per engine and offers "Copy image
    // address" for a blob URL nobody can use (#6558).
    if (openImageMenu(event as MouseEvent, isTouch)) event.preventDefault();
    // The desktop webview's own menu (Back / Refresh / Print...) has no place in
    // the reading area (#6668); the web build keeps the browser's for extensions.
    if (appService?.isDesktopApp) event.preventDefault();
    if (isTouch) {
      event.preventDefault();
      event.stopPropagation();
      return false;
    }
    return;
  };

  useEffect(() => {
    const handleSingleClick = (): boolean => {
      const tapDismissedPopup = isTapDismissingPopup.current;
      isTapDismissingPopup.current = false;
      if (isUpToPopup.current) {
        isUpToPopup.current = false;
        return true;
      }
      if (isTextSelected.current) {
        handleDismissPopup();
        isTextSelected.current = false;
        // Look the view up now: the one captured at mount can be undefined (#6583).
        getView(bookKey)?.deselect();
        return true;
      }
      if (isPopuped.current) {
        handleDismissPopup();
        return true;
      }
      return tapDismissedPopup;
    };

    eventDispatcher.onSync('iframe-single-click', handleSingleClick);
    // Another iframe-single-click listener (auto-scroll, handwriting) can take a
    // dismissing tap before handleSingleClick sees it. Presses on the page never
    // reach this window, so a press here starts a click outside the page (the
    // header, beside the page): the tap's mark must not swallow it.
    const clearTapDismiss = () => {
      isTapDismissingPopup.current = false;
    };
    window.addEventListener('pointerdown', clearTapDismiss, true);
    // After any auto page-turn, re-anchor the Android selection scroll-pin to the
    // page we landed on (the #873 pin in handleScroll). Harmless when nothing is
    // pinned (instant highlight / range editors carry no DOM selection).
    const unsubAfterTurn = onAfterTurn(() => {
      selectionPosition.current =
        getView(bookKey)?.renderer?.containerPosition ?? selectionPosition.current;
    });
    return () => {
      // Closing the reader over a selection fires no selectionchange.
      holdSystemSelectionMenuOff(selectionMenuHolder, false);
      clearLookupPreview();
      eventDispatcher.offSync('iframe-single-click', handleSingleClick);
      window.removeEventListener('pointerdown', clearTapDismiss, true);
      unsubAfterTurn();
      instantGestureCleanup.current?.();
      if (instantHoldTimer.current) clearTimeout(instantHoldTimer.current);
      cancelImageHold();
      setImageHoldClick(bookKey, null);
      pdfDragRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    isTextSelected,
    isInstantAnnotating,
    handleScroll,
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
    handleTouchCancel,
    handleMouseDown,
    handlePointerDown,
    handlePointerMove,
    handleNativeTouchMove,
    handlePointerCancel,
    handlePointerUp,
    handleDoubleClick,
    handleSelectionchange,
    handleSelectionHandleDrag,
    handleRendererRelocate,
    handleShowPopup,
    handleUpToPopup,
    handleContextmenu,
    handleSelectStart,
    dragSelectionTo,
    suppressNativeSelectionHandles,
    restoreSelectionRange,
    restoreNativeSelectionHandles,
    followLookupThroughPin,
    // The shared corner auto-turn feed/cancel/subscribe, re-exposed so the range
    // editors can drive the same machine from their overlay handle drags.
    noteAutoTurnPoint,
    cancelAutoTurn,
    onAutoTurn: onAfterTurn,
    turnHint,
  };
};
