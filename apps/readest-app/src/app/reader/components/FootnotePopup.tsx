import clsx from 'clsx';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MdArrowBack, MdOutlineArrowOutward } from 'react-icons/md';

import { BookDoc, getDirection } from '@/libs/document';
import { BookNote } from '@/types/book';
import { useEnv } from '@/context/EnvContext';
import { useReaderStore } from '@/store/readerStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useThemeStore } from '@/store/themeStore';
import { useVocabularyStore } from '@/store/vocabularyStore';
import { vocabularyLang } from '@/services/vocabulary/entry';
import { useFoliateEvents } from '../hooks/useFoliateEvents';
import { useXRayNames } from '../hooks/useXRayNames';
import { useCustomFontStore } from '@/store/customFontStore';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { useTranslation } from '@/hooks/useTranslation';
import {
  applyLinkHitArea,
  getBaseFontFamily,
  getBaseFontSize,
  getFootnoteStyles,
  getStyles,
  getTextStrokeWidth,
  getThemeCode,
  keepTextAlignment,
} from '@/utils/style';
import { getPopupPosition, getPosition, Position } from '@/utils/sel';
import { getPopupBounds, offsetPosition, PopupBounds } from '@/utils/insets';
import { Insets } from '@/types/misc';
import { FootnoteHandler } from 'foliate-js/footnotes.js';
import { mountAdditionalFonts, mountCustomFont } from '@/styles/fonts';
import { mountDarkMonochromeFilter, mountWhiteTransparencyFilter } from '@/utils/imageBackground';
import { eventDispatcher } from '@/utils/event';
import { getCfiSpinePrefix } from '@/utils/cfi';
import {
  isLinkTargetVisible,
  linksToDeclaredNote,
  shouldCheckAsFootnote,
} from '../utils/footnoteHeuristics';
import { showTransientHighlight } from '../utils/transientHighlight';
import { drawAnnotationOverlay } from '../utils/annotatorUtil';
import { refreshSectionGlosses } from '../utils/wordlensSection';
import { glossWordRange } from '../utils/wordlensRuby';
import { xrayNameAt } from '../utils/xrayNames';
import {
  FootnoteExtractMapping,
  getFootnoteLocalCfi,
  getFootnoteSelectionCfi,
} from '../utils/footnoteCfi';
import { FoliateView, NOTE_PREFIX } from '@/types/view';
import { isCJKLang } from '@/utils/lang';
import { getLocale } from '@/utils/misc';
import { Overlay } from '@/components/Overlay';
import Popup from '@/components/Popup';
import { suppressSystemSelectionMenu } from '@/hooks/useSystemSelectionMenu';

// What foliate's overlayer hit-tests a tap with: the drawn value hit, if any.
type HitTestOverlayer = { hitTest: (point: { x: number; y: number }) => unknown[] };

interface FootnotePopupProps {
  bookKey: string;
  bookDoc: BookDoc;
  gridInsets?: Insets;
}

const ZERO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

// The popup's paginator lays a note out by its own document's writing mode,
// which need not match the book's setting (a horizontal endnotes file in a
// vertical book). Measured along the other axis, `viewSize` went into the
// wrong side of the box and the note reflowed between one line and one column
// every frame (#7586).
const noteDocVertical = (doc?: Document | null) =>
  doc?.body && doc.defaultView ? getDirection(doc).vertical : null;

const popupWidth = 360;
const popupHeight = 88;
// `#popup-container` sizes itself as a border box and draws a 1px border, so
// the content it holds gets `2 * popupBorder` less than the popup size handed
// to it. Sizing the content to the popup size instead overflowed the box by
// those two pixels on both axes, and `overflow-y-auto` promotes `overflow-x`
// to `auto` too, so the popup wrapped its document in a spurious vertical and
// horizontal scrollbar (#5999).
const popupBorder = 1;
// `getPopupPosition` leaves this gap between the anchor point and the box on
// the right/down sides (sel.ts: `position.point.x + 6` / `+ 6`). The max size
// must reserve it: sizing the box to the whole room up to the anchor made the
// clamp pull its edge back onto the anchor, where the box covered the triangle
// and the arrow disappeared (#8031).
const popupAnchorGap = 6;
// Every size the popup computes comes from measuring content — the paginator's
// `viewSize`, the height of the synthesized paragraph — but the number handed
// to `Popup` is the outer box. Grow the measurement by the border, or the
// content ends up 2px short of the room it asked for and scrolls for it.
const popupSizeForContent = (contentSize: number) => contentSize + 2 * popupBorder;

// Some EPUBs mark a noteref with an inline `<a><img></a>` (e.g. the 脂評
// edition of 紅樓夢). In vertical writing the anchor's client rect includes an
// inline-box pad, ~13px wider than the visible image here, so `getPosition`
// aimed the triangle past the marker and into the popup; `Popup` then hid it
// as `triangleHidden`. Select the image's own rect instead (#8031). Text-only
// links keep their element rect so their existing placement is unchanged.
const getNoterefTarget = (element: Element): Element | Range => {
  const image = element.querySelector('img');
  if (!image || (element.textContent ?? '').trim()) return element;
  const range = element.ownerDocument.createRange();
  range.selectNode(image);
  return range;
};

const chromeButtonClassName = clsx(
  'btn btn-ghost btn-circle eink-bordered text-base-content bg-base-200/80 hover:bg-base-200',
  'h-8 min-h-8 w-8 p-0 shadow-xs',
);

const FootnotePopup: React.FC<FootnotePopupProps> = ({
  bookKey,
  bookDoc,
  gridInsets = ZERO_INSETS,
}) => {
  const footnoteRef = useRef<HTMLDivElement>(null);
  const footnoteViewRef = useRef<FoliateView | null>(null);
  // The same view, for the names the X-Ray underlines in the note (#8227).
  const [popupView, setPopupView] = useState<FoliateView | null>(null);
  const trianglePositionRef = useRef<Position | null>(null);
  // The link and footnote-popup handlers are bound once per view, so they read
  // the cell's insets through a ref: iPhone Duo's side strip can change edge
  // after the view opens (#6307).
  const gridInsetsRef = useRef(gridInsets);
  gridInsetsRef.current = gridInsets;
  const [trianglePosition, setTrianglePosition] = useState<Position | null>();
  // The highlight toolbar, when it had to open on this popup's side of the
  // tapped word for lack of room on the other (#6390): open beyond it. Kept
  // until the popup closes, so the popup never moves under the reader.
  const [toolbarBlock, setToolbarBlock] = useState<{ dir: Position['dir']; size: number } | null>(
    null,
  );
  const anchor = useMemo(() => {
    if (!trianglePosition || !toolbarBlock || toolbarBlock.dir !== trianglePosition.dir) {
      return trianglePosition;
    }
    const { point, dir } = trianglePosition;
    const shift = dir === 'up' || dir === 'left' ? -toolbarBlock.size : toolbarBlock.size;
    return dir === 'up' || dir === 'down'
      ? { dir, point: { x: point.x, y: point.y + shift } }
      : { dir, point: { x: point.x + shift, y: point.y } };
  }, [trianglePosition, toolbarBlock]);
  const [showPopup, setShowPopup] = useState(false);
  // The note document's writing mode once the popup has read it; until then
  // the book's setting decides. Mirrored in a ref for the handlers bound once.
  const [popupVertical, setPopupVerticalState] = useState<boolean | null>(null);
  const popupVerticalRef = useRef<boolean | null>(null);
  const setPopupVertical = (vertical: boolean | null) => {
    popupVerticalRef.current = vertical;
    setPopupVerticalState(vertical);
  };

  const _ = useTranslation();
  const { appService, envConfig } = useEnv();
  const getBookData = useBookDataStore((s) => s.getBookData);
  const { getView, getViewSettings } = useReaderStore();
  const { getLoadedFonts, loadUsedFonts } = useCustomFontStore();
  const view = getView(bookKey);
  const viewSettings = getViewSettings(bookKey)!;
  const isVertical = popupVertical ?? !!viewSettings.vertical;
  const [footnoteHandler] = useState(() => new FootnoteHandler());
  const containerRef = useRef<HTMLDivElement>(null);
  const footnoteHrefRef = useRef<string | null>(null);
  // How the current popup document maps back onto the pristine section (from
  // the footnote handler's render event), plus the popup document itself once
  // loaded. Null while no mappable popup is open.
  const popupMapRef = useRef<{
    index: number;
    extract: FootnoteExtractMapping | null;
    doc?: Document;
  } | null>(null);
  // Annotation overlays currently drawn in the popup document, keyed by
  // booknote id, so the sync effect below can restyle/remove them.
  const drawnNotesRef = useRef(new Map<string, { value: string; updatedAt: number }>());
  const [popupContentEpoch, setPopupContentEpoch] = useState(0);
  useXRayNames(bookKey, popupView, undefined, popupContentEpoch);
  // Redraw the open popup's Word Lens hints when this language's Learning /
  // Mastered marks change, as the main view does: a word looked up from the
  // popup can be marked while the popup stays open.
  const bookLang = useBookDataStore(
    (s) => s.booksData[bookKey.split('-')[0]!]?.book?.primaryLanguage,
  );
  const vocabularyMarksSignature = useVocabularyStore((s) => {
    if (!viewSettings?.wordLensEnabled) return;
    const { learning, mastered, grouped } = s.getLearningAndMastered(vocabularyLang(bookLang));
    return JSON.stringify([[...learning], [...mastered], [...(grouped ?? [])]]);
  });
  const booknotes = useBookDataStore((s) => s.booksData[bookKey.split('-')[0]!]?.config?.booknotes);

  // Point the popup at a new (or no) source document: drop the CFI mapping and
  // the drawn-overlay bookkeeping, and tell the Annotator that any selection
  // made in the previous popup document is gone. `closed` says the popup
  // itself went, which also closes a lookup opened on its text (#7727).
  const resetPopupAnnotationState = (
    map: { index: number; extract: FootnoteExtractMapping | null; doc?: Document } | null = null,
    closed = false,
  ) => {
    popupMapRef.current = map;
    drawnNotesRef.current.clear();
    eventDispatcher.dispatch('footnote-selection', { key: bookKey, closed });
  };
  const historyRef = useRef<{ items: Record<string, unknown>[]; index: number }>({
    items: [],
    index: -1,
  });
  const [canGoBack, setCanGoBack] = useState(false);
  // The book location the popup is currently showing, when that location is
  // somewhere the reader can actually be taken. Null for a popup with no book
  // document behind it, and for a target the stylesheet hides, so this doubles
  // as the gate for the jump button.
  const [sourceHref, setSourceHref] = useState<string | null>(null);

  // Inline footnote bodies are hidden by the reader's own stylesheet, so a
  // link pointing at one has nowhere to take the reader and earns no button.
  const getJumpHref = (href: string | undefined | null) => {
    const mainView = getView(bookKey);
    return href && mainView && isLinkTargetVisible(mainView, href) ? href : null;
  };
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // A link that jumps in-page instead of opening a popup (undetected or
  // unextractable footnotes, note backlinks) lands without any visual cue;
  // briefly highlight the target like a library search hit does (#5647).
  const flashLinkTarget = async (href: string) => {
    const view = getView(bookKey);
    if (!view) return;
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    flashTimerRef.current = await showTransientHighlight(view, href, getViewSettings(bookKey));
  };

  const [popupBounds, setPopupBounds] = useState<PopupBounds | null>(null);
  // The width of the bounds the anchor was measured in.
  const anchorWidthRef = useRef(0);
  const [responsiveWidth, setResponsiveWidth] = useState(popupWidth);
  const [responsiveHeight, setResponsiveHeight] = useState(popupHeight);
  const sizeAdjustCountRef = useRef(0);
  const maxSizeAdjustCount = 3;
  const contentSizeObserverRef = useRef<ResizeObserver | null>(null);
  const linkRequestRef = useRef(0);
  const contentSizeFrameRef = useRef<number | null>(null);
  const size18 = useResponsiveSize(18);
  const popupPadding = useResponsiveSize(10);

  // A pinned panel resizes the book cell without resizing the window. Only a
  // width change refits: the soft keyboard shortens the cell, and the popup
  // stays put over a note being typed in it (#6390).
  useEffect(() => {
    if (!showPopup) return;
    const cell = containerRef.current?.closest(`#gridcell-${bookKey}`);
    if (!cell) return;
    let { width } = cell.getBoundingClientRect();
    const observer = new ResizeObserver(() => {
      const rect = cell.getBoundingClientRect();
      if (rect.width === width) return;
      width = rect.width;
      setPopupBounds(getPopupBounds(rect, gridInsetsRef.current));
    });
    observer.observe(cell);
    return () => observer.disconnect();
  }, [bookKey, showPopup]);

  const width = popupBounds
    ? Math.min(
        responsiveWidth,
        Math.max(0, popupBounds.rect.right - popupBounds.rect.left - 2 * popupPadding),
      )
    : responsiveWidth;
  const height = popupBounds
    ? Math.min(
        responsiveHeight,
        Math.max(0, popupBounds.rect.bottom - popupBounds.rect.top - 2 * popupPadding),
      )
    : responsiveHeight;

  // The cell less its safe-area insets, so the popup stays clear of the
  // Dynamic Island, a camera cutout and the home indicator (#7389). In cell
  // coordinates, like the triangle point: measured from the window, a pinned
  // sidebar or the book beside this one counted as room, and the popup slid
  // back over its noteref to fit the cell (#7637).
  const getSafeArea = () => {
    const { top, right, bottom, left } = gridInsetsRef.current;
    const cell = document.querySelector(`#gridcell-${bookKey}`)?.getBoundingClientRect();
    const cellWidth = cell?.width ?? window.innerWidth;
    const cellHeight = cell?.height ?? window.innerHeight;
    return {
      top,
      left,
      right: cellWidth - right,
      bottom: cellHeight - bottom,
      width: cellWidth - left - right,
      height: cellHeight - top - bottom,
    };
  };

  // Derived, never stored: the box moves in the same commit that resizes it.
  // Kept as state, the popup painted one frame at the size the content had
  // measured and at the position the 88px seed had placed it at -- in a
  // vertical book, where a long note measures 300-600px, that frame hung off
  // the right edge of the screen before snapping back a frame later.
  const popupPlacement = useMemo(() => {
    if (!anchor || !popupBounds) return null;
    // The anchor is in cell coordinates; getPopupPosition works relative to the
    // bounds' origin, so shift there and back (a no-op off the Duo).
    const { rect, origin } = popupBounds;
    const localAnchor = offsetPosition(anchor, { x: -origin.x, y: -origin.y });
    const position = getPopupPosition(localAnchor, rect, width, height, popupPadding);
    return {
      position: offsetPosition(position, origin),
      // At another width the page has reflowed and the noteref is no longer
      // where the arrow was measured; it is again once a panel gives the space back.
      triangle: rect.right - rect.left === anchorWidthRef.current ? anchor : undefined,
    };
  }, [anchor, popupBounds, width, height, popupPadding]);

  const getMaxHeight = useCallback(() => {
    const safe = getSafeArea();
    let availableHeight = safe.height - 2 * popupPadding;
    if (trianglePositionRef.current?.dir === 'up') {
      availableHeight = trianglePositionRef.current.point.y - safe.top - popupPadding;
    } else if (trianglePositionRef.current?.dir === 'down') {
      availableHeight =
        safe.bottom - trianglePositionRef.current.point.y - popupPadding - popupAnchorGap;
    }
    return availableHeight;
  }, [popupPadding]);

  const getMaxWidth = useCallback(() => {
    const safe = getSafeArea();
    let availableWidth = Math.min(safe.width - 2 * popupPadding, 720);
    if (trianglePositionRef.current?.dir === 'left') {
      availableWidth = trianglePositionRef.current.point.x - safe.left - popupPadding;
    } else if (trianglePositionRef.current?.dir === 'right') {
      availableWidth =
        safe.right - trianglePositionRef.current.point.x - popupPadding - popupAnchorGap;
    }
    return availableWidth;
  }, [popupPadding]);

  const getResponsivePopupSize = (size: number, isVertical: boolean) => {
    const safe = getSafeArea();
    const maxSize = isVertical ? safe.width : safe.height;
    return Math.min(size, maxSize - popupPadding - 12);
  };

  const clipPopupWith = (size: number) => {
    return Math.min(size, getSafeArea().width - popupPadding - 12);
  };

  const clipPopupHeight = (size: number) => {
    return Math.min(size, getSafeArea().height - popupPadding - 12);
  };

  // Imperative, not an effect keyed on the trigger position: that effect ran
  // after the commit and overwrote the size just measured from the content.
  const seedPopupSize = (isVertical: boolean) => {
    const size = isVertical
      ? {
          width: clipPopupWith(popupHeight),
          height: clipPopupHeight(Math.max(popupWidth, window.innerHeight / 4)),
        }
      : {
          width: clipPopupWith(Math.max(popupWidth, window.innerWidth / 4)),
          height: clipPopupHeight(popupHeight),
        };
    setResponsiveWidth(size.width);
    setResponsiveHeight(size.height);
    return size;
  };

  // Fits the box along the reading axis and returns the size it applied.
  const fitPopupToContent = (view: FoliateView) => {
    const { renderer } = view;
    if (!renderer) return 0;
    // A note running the other way from the seeded box needs that direction's
    // cross axis too, not a one-line strip.
    const seeded = popupVerticalRef.current ?? !!getViewSettings(bookKey)!.vertical;
    const vertical = noteDocVertical(renderer.getContents?.()[0]?.doc) ?? seeded;
    if (vertical !== seeded) seedPopupSize(vertical);
    if (vertical !== popupVerticalRef.current) setPopupVertical(vertical);
    const box = popupSizeForContent(renderer.viewSize);
    const size = vertical
      ? clipPopupWith(Math.min(getResponsivePopupSize(box, true), getMaxWidth()))
      : clipPopupHeight(Math.min(getResponsivePopupSize(box, false), getMaxHeight()));
    if (vertical) setResponsiveWidth(size);
    else setResponsiveHeight(size);
    return size;
  };

  // The document keeps growing after the first `relocate` — the section may
  // still be parsing, fonts and images arrive later — so measuring once left
  // the popup cut to whatever it held at that instant.
  const trackPopupContentSize = (view: FoliateView, doc: Document) => {
    stopTrackingPopupContentSize();
    const observer = new ResizeObserver(() => {
      if (contentSizeFrameRef.current) cancelAnimationFrame(contentSizeFrameRef.current);
      contentSizeFrameRef.current = requestAnimationFrame(() => {
        // Showing the popup only from `relocate` left one whose visible content
        // is elements alone — an image, a bare figure — parked off-screen for
        // good: an element-only visible range collapses, so foliate's paginator
        // returns before it ever dispatches `relocate`. A measured content size
        // is the same promise that event was standing in for.
        if (fitPopupToContent(view) > 0) setShowPopup(true);
      });
    });
    observer.observe(doc.documentElement);
    contentSizeObserverRef.current = observer;
  };

  const stopTrackingPopupContentSize = () => {
    if (contentSizeFrameRef.current) cancelAnimationFrame(contentSizeFrameRef.current);
    contentSizeFrameRef.current = null;
    contentSizeObserverRef.current?.disconnect();
    contentSizeObserverRef.current = null;
  };

  // Draw the Word Lens hints the main view would, from cached packs only:
  // opening a footnote never starts a pack download.
  const refreshPopupGlosses = (doc: Document) => {
    const viewSettings = getViewSettings(bookKey);
    if (!appService || !viewSettings?.wordLensEnabled) return;
    if (bookDoc.rendition?.layout === 'pre-paginated') return;
    const bookLang = getBookData(bookKey)?.book?.primaryLanguage;
    void refreshSectionGlosses(doc, viewSettings, {
      appService,
      bookLang,
      appLang: getLocale(),
      allowDownload: false,
      vocabulary: useVocabularyStore.getState().getLearningAndMastered(vocabularyLang(bookLang)),
      // Hints drawn or removed move the text under the highlights mirrored
      // here. Forget what was drawn so the next pass draws every one again.
      onGlossesChanged: () => {
        drawnNotesRef.current.clear();
        setPopupContentEpoch((epoch) => epoch + 1);
      },
    });
  };

  useEffect(() => {
    const doc = footnoteViewRef.current?.renderer.getContents?.()[0]?.doc;
    if (doc) refreshPopupGlosses(doc);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vocabularyMarksSignature]);

  useEffect(() => {
    const getHashFromHref = (href: string | null) => {
      if (!href) return null;
      const hashIndex = href.indexOf('#');
      if (hashIndex !== -1) {
        return href.substring(hashIndex + 1);
      }
      return null;
    };
    const handleBeforeRender = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      const { view: popupView } = detail;
      // Whether the Annotator is showing a text selection reported from this
      // view, as opposed to nothing or a highlight's toolbar opened by a tap.
      let selectionReported = false;
      // Maps a range in this view's document into the pristine section, when
      // the extraction mapping allows it.
      const getPopupCfiMapper = (index: number) => {
        const info = popupMapRef.current;
        const extract = info && info.index === index ? info.extract : null;
        if (!extract) return undefined;
        return (range: Range) =>
          getFootnoteSelectionCfi(range, extract, popupView.getCFI(index)) ?? undefined;
      };
      popupView.addEventListener('link', (e: Event) => {
        e.preventDefault();
        const { detail: popupLinkDetail } = e as CustomEvent;
        const footnoteAnchorId = getHashFromHref(footnoteHrefRef.current);
        const linkAnchor = popupLinkDetail.a as HTMLAnchorElement;
        if (linkAnchor && linkAnchor.getAttribute('id') === footnoteAnchorId) return;

        popupLinkDetail['follow'] = true;
        const history = historyRef.current;
        const items = [...history.items.slice(0, history.index + 1), popupLinkDetail];
        historyRef.current = { items, index: items.length - 1 };
        setCanGoBack(true);
        footnoteHandler.handle(bookDoc, e)?.catch((err) => {
          console.warn(err);
          getView(bookKey)?.goTo(popupLinkDetail.href, { focus: true });
          flashLinkTarget(popupLinkDetail.href);
          setShowPopup(false);
        });
      });
      // Hand external links to the main view so they get its confirmation.
      popupView.addEventListener('external-link', (e: Event) => {
        e.preventDefault();
        const { detail } = e as CustomEvent;
        getView(bookKey)?.dispatchEvent(new CustomEvent('external-link', { detail }));
      });
      popupView.addEventListener('load', (e: CustomEvent) => {
        const { doc, index } = e.detail as { doc: Document; index: number };
        const bookData = getBookData(bookKey)!;
        keepTextAlignment(doc);
        mountWhiteTransparencyFilter(doc);
        mountDarkMonochromeFilter(doc, getThemeCode().fg);
        mountAdditionalFonts(
          doc,
          isCJKLang(bookData.book?.primaryLanguage),
          getViewSettings(bookKey)!,
        );
        const mountFonts = () => getLoadedFonts().forEach((font) => mountCustomFont(doc, font));
        mountFonts();
        void loadUsedFonts(envConfig, viewSettings, doc).then(mountFonts);

        // Surface text selections made inside the popup document to the
        // Annotator. The CFI is mapped into the pristine section when the
        // extraction mapping allows it; without one the toolbar still shows,
        // with the CFI-dependent tools disabled.
        // A tap reports an empty selection so it dismisses the toolbar; a mere
        // caret only clears a selection reported before. On touch devices the
        // caret a tap on a highlight drops lands after the click that opened
        // its toolbar, and used to close it again (#6395).
        // A selection is settled — ready for the Annotator's quick action —
        // once no pointer is down: on release, or for a touch selection, after
        // the system long-press took over the gesture (#6804).
        let pointerDown = false;
        const report = (tap: boolean) => {
          if (!doc.defaultView) return; // popup already torn down
          const sel = doc.getSelection();
          if (!sel || sel.isCollapsed || !sel.toString().trim()) {
            if (tap || selectionReported) {
              eventDispatcher.dispatch('footnote-selection', { key: bookKey });
            }
            selectionReported = false;
            return;
          }
          selectionReported = true;
          const range = sel.getRangeAt(0);
          const getPopupCfi = getPopupCfiMapper(index);
          eventDispatcher.dispatch('footnote-selection', {
            key: bookKey,
            range,
            index,
            cfi: getPopupCfi?.(range),
            href: footnoteHrefRef.current?.split('#')[0],
            getPopupCfi,
            quickAction: tap || !pointerDown,
          });
        };
        let selectionTimer: ReturnType<typeof setTimeout> | null = null;
        doc.addEventListener('selectionchange', () => {
          // iOS (#8045): as in the book, the toolbar is Readest's, not the system's.
          if (appService?.isIOSApp && !doc.getSelection()?.isCollapsed) {
            suppressSystemSelectionMenu(true);
          }
          if (selectionTimer) clearTimeout(selectionTimer);
          selectionTimer = setTimeout(() => report(false), 250);
        });
        doc.addEventListener('pointerdown', (ev: PointerEvent) => {
          pointerDown = true;
          // A new gesture re-arms the Annotator's quick action, as a pointerdown
          // in the book does; without it only the first popup selection ran it.
          eventDispatcher.dispatch('footnote-pointerdown', {
            key: bookKey,
            pointerType: ev.pointerType,
          });
        });
        doc.addEventListener('pointercancel', () => {
          pointerDown = false;
        });
        doc.addEventListener('pointerup', () => {
          pointerDown = false;
          if (selectionTimer) clearTimeout(selectionTimer);
          report(true);
        });
        // Word Lens: a tap on a hinted word looks it up, as it does in the
        // book (#7691). A hint inside a link stays a link, and the reported
        // range isn't selected here, so no later caret clears it. A tap on a
        // name the X-Ray underlines opens its X-Ray, as in the book (#8227),
        // unless it lands on a highlight, which opens the highlight's toolbar.
        doc.addEventListener('click', (ev: MouseEvent) => {
          if (doc.getSelection()?.isCollapsed === false) return;
          const ruby = (ev.target as Element | null)?.closest?.('ruby.wl-gloss');
          const overlayer = (popupView as FoliateView).renderer
            .getContents()
            .find((content) => content.doc === doc)?.overlayer as HitTestOverlayer | undefined;
          const range = ruby
            ? !ruby.closest('a') && glossWordRange(ruby)
            : !overlayer?.hitTest(ev).length && xrayNameAt(doc, ev.clientX, ev.clientY);
          if (!range) return;
          selectionReported = false;
          const getPopupCfi = getPopupCfiMapper(index);
          eventDispatcher.dispatch('footnote-selection', {
            key: bookKey,
            range,
            index,
            cfi: getPopupCfi?.(range),
            href: footnoteHrefRef.current?.split('#')[0],
            getPopupCfi,
            ...(ruby ? { wordLens: true } : { xray: true }),
          });
        });
        // A click in the note leaves focus in its frame, out of the popup's reach.
        doc.addEventListener('keydown', (ev: KeyboardEvent) => {
          if (ev.key === 'Escape') handleDismissPopup();
        });
        if (appService?.isMobile) {
          // Same as the main view: the selection handles suffice on mobile.
          doc.addEventListener('contextmenu', (ev: Event) => ev.preventDefault());
        }

        // Each request builds its own view; a superseded one still loads, and
        // must not resize or repaint the popup the newer request now owns.
        if (popupView !== footnoteViewRef.current) return;
        const info = popupMapRef.current;
        if (info && info.index === index) {
          popupMapRef.current = { ...info, doc };
        }
        trackPopupContentSize(popupView, doc);
        refreshPopupGlosses(doc);
        setPopupContentEpoch((epoch) => epoch + 1);
      });
      // Style callback for annotation overlays drawn in the popup document
      // (the annotation-sync effect below adds them with mapped local CFIs).
      popupView.addEventListener('draw-annotation', (e: Event) => {
        const viewSettings = getViewSettings(bookKey)!;
        drawAnnotationOverlay((e as CustomEvent).detail, {
          settings: useSettingsStore.getState().settings,
          viewSettings,
          isDarkMode: useThemeStore.getState().isDarkMode,
          isMobile: !!appService?.isMobile,
        });
      });
      // A click on a drawn overlay reports the popup-local value; map it back
      // to its booknote and open the toolbar in the annotated state so the
      // highlight can be restyled or deleted, like in the main view.
      popupView.addEventListener('show-annotation', (e: Event) => {
        const detail = (e as CustomEvent).detail as {
          value: string;
          index: number;
          range: Range;
          rect?: { left: number; right: number; top: number; bottom: number };
        };
        let noteId: string | null = null;
        for (const [key, drawn] of drawnNotesRef.current) {
          if (drawn.value === detail.value) {
            noteId = key.split('#')[0]!;
            break;
          }
        }
        if (!noteId) return;
        const shard = bookKey.split('-')[0]!;
        const note = (useBookDataStore.getState().booksData[shard]?.config?.booknotes ?? []).find(
          (n) => n.id === noteId && !n.deletedAt,
        );
        if (!note) return;
        selectionReported = false;
        const isNote = detail.value.startsWith(NOTE_PREFIX);
        eventDispatcher.dispatch('footnote-selection', {
          key: bookKey,
          range: detail.range,
          index: detail.index,
          cfi: note.cfi,
          href: footnoteHrefRef.current?.split('#')[0],
          annotated: true,
          isNote,
          rect: isNote ? detail.rect : undefined,
          getPopupCfi: getPopupCfiMapper(detail.index),
        });
      });
      footnoteViewRef.current = popupView;
      setPopupView(popupView);
      footnoteRef.current?.replaceChildren(popupView);
      const { renderer } = popupView;
      const viewSettings = getViewSettings(bookKey)!;
      renderer.setAttribute('flow', 'scrolled');
      renderer.setAttribute('no-preload', '');
      // Foliate moves authored body backgrounds onto its view surface. Let it
      // paint those above the texture instead of discarding them with the fill.
      if (!viewSettings.backgroundTextureId || viewSettings.backgroundTextureId === 'none') {
        renderer.setAttribute('no-background', '');
      }
      renderer.setAttribute('margin-top', '0px');
      renderer.setAttribute('margin-right', '0px');
      renderer.setAttribute('margin-bottom', '0px');
      renderer.setAttribute('margin-left', '0px');
      renderer.setAttribute('gap', '0%');
      const themeCode = getThemeCode();
      const popupTheme = { ...themeCode };
      const popupContainer = document.getElementById('popup-container');
      if (popupContainer) {
        const backgroundColor = getComputedStyle(popupContainer).backgroundColor;
        popupTheme.bg = backgroundColor;
      }
      const mainStyles = getStyles(viewSettings, popupTheme, getLoadedFonts(), true);
      const footnoteStyles = getFootnoteStyles();
      renderer.setStyles?.(`${mainStyles}\n${footnoteStyles}`);
    };

    const handleRender = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      // console.log('render footnote', detail);
      const { view, href, index, extract } = detail;
      const popupDoc = (view as FoliateView).renderer.getContents?.()[0]?.doc;
      if (popupDoc) applyLinkHitArea(popupDoc);
      footnoteHrefRef.current = href;
      setSourceHref(getJumpHref(href));
      resetPopupAnnotationState({ index: index ?? -1, extract: extract ?? null });
      sizeAdjustCountRef.current = 0;
      view.addEventListener('relocate', () => {
        const readingAxisSize = fitPopupToContent(view as FoliateView);
        // The cross-axis widening reflows the document, so keep it capped.
        if (readingAxisSize > 0 && sizeAdjustCountRef.current < maxSizeAdjustCount) {
          sizeAdjustCountRef.current += 1;
          const { renderer } = view as FoliateView;
          const viewSettings = getViewSettings(bookKey)!;
          const scrollRatio = renderer.viewSize / readingAxisSize;
          if (scrollRatio > 1.5) {
            if (popupVerticalRef.current ?? viewSettings.vertical) {
              setResponsiveHeight(
                clipPopupHeight(Math.min(popupWidth * scrollRatio, getMaxHeight())),
              );
            } else {
              setResponsiveWidth(clipPopupWith(Math.min(popupWidth * scrollRatio, getMaxWidth())));
            }
          }
        }
        setShowPopup(true);
      });
    };

    footnoteHandler.addEventListener('before-render', handleBeforeRender);
    footnoteHandler.addEventListener('render', handleRender);
    return () => {
      footnoteHandler.removeEventListener('before-render', handleBeforeRender);
      footnoteHandler.removeEventListener('render', handleRender);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  useEffect(() => {
    if (showPopup) {
      containerRef.current?.focus();
    }
  }, [showPopup]);

  // FoliateViewer lifts the iOS instant-highlight selection suppression while
  // the popup is up, so its text can be selected.
  useEffect(() => {
    eventDispatcher.dispatch('footnote-popup-shown', { key: bookKey, shown: showPopup });
  }, [bookKey, showPopup]);
  useEffect(
    () => () => {
      eventDispatcher.dispatch('footnote-popup-shown', { key: bookKey, shown: false });
    },
    [bookKey],
  );

  // A tap on a highlighted link opens the highlight's toolbar at the same word
  // as this popup; tell it which side is taken so the two don't stack (#6390).
  const anchorDir = showPopup ? (trianglePosition?.dir ?? null) : null;
  useEffect(() => {
    eventDispatcher.dispatch('footnote-popup-anchor', { key: bookKey, dir: anchorDir });
  }, [bookKey, anchorDir]);

  useEffect(() => {
    if (!showPopup) seedPopupSize(viewSettings.vertical);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewSettings, showPopup]);

  useEffect(() => {
    const onToolbarBlock = (event: CustomEvent) => {
      const { key, block } = event.detail as {
        key: string;
        block: { dir: Position['dir']; size: number } | null;
      };
      if (key === bookKey && block) setToolbarBlock(block);
    };
    eventDispatcher.on('annotation-toolbar-block', onToolbarBlock);
    return () => eventDispatcher.off('annotation-toolbar-block', onToolbarBlock);
  }, [bookKey]);

  // The room the popup measured itself against moves with the anchor.
  useEffect(() => {
    if (!anchor) return;
    trianglePositionRef.current = anchor;
    const view = footnoteViewRef.current;
    if (showPopup && view) fitPopupToContent(view);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor]);

  const docLinkHandler = async (event: Event) => {
    const detail = (event as CustomEvent).detail;
    // console.log('doc link click', detail);
    const gridFrame = document.querySelector(`#gridcell-${bookKey}`);
    if (!gridFrame) return;
    // Clamp to the cell's safe region, not the physical cell: the Dynamic
    // Island, a cutout or iPhone Duo's status strip can otherwise sit under
    // the popup (#6307, #7389).
    const bounds = getPopupBounds(gridFrame.getBoundingClientRect(), gridInsetsRef.current);
    const viewSettings = getViewSettings(bookKey)!;
    const triangPos = offsetPosition(
      getPosition(getNoterefTarget(detail.a), bounds.rect, popupPadding, viewSettings.vertical),
      bounds.origin,
    );
    stopTrackingPopupContentSize();
    setPopupVertical(null);
    seedPopupSize(viewSettings.vertical);
    setPopupBounds(bounds);
    anchorWidthRef.current = bounds.rect.right - bounds.rect.left;
    setTrianglePosition(triangPos);
    trianglePositionRef.current = triangPos;

    const { a: anchor } = detail as { a: HTMLAnchorElement };
    const footnoteClasses = [
      'duokan-footnote',
      'footnote-link',
      'footnote',
      'footnote-ref',
      'noteref',
    ];
    if (
      footnoteClasses.some((cls) => anchor.classList.contains(cls)) ||
      linksToDeclaredNote(anchor)
    ) {
      detail['follow'] = true;
    }
    if (shouldCheckAsFootnote(anchor)) {
      detail['check'] = true;
    }
    historyRef.current = { items: [detail], index: 0 };
    setCanGoBack(false);
    setToolbarBlock(null);
    const request = ++linkRequestRef.current;
    const popupPromise = footnoteHandler.handle(bookDoc, event);
    if (popupPromise) {
      popupPromise.catch((err: unknown) => {
        console.warn(err);
        // The rejected view loaded the whole section and started sizing the
        // popup to it; keep it hidden (#7537). A newer link owns the popup.
        if (request === linkRequestRef.current) {
          stopTrackingPopupContentSize();
          setShowPopup(false);
        }
        const detail = (event as CustomEvent).detail;
        view?.goTo(detail.href, { focus: true });
        flashLinkTarget(detail.href);
      });
    } else if (!event.defaultPrevented) {
      // Not handled as a footnote: foliate's default link handling will
      // navigate in-page.
      flashLinkTarget(detail.href);
    }
  };

  const handleBack = () => {
    const history = historyRef.current;
    if (history.index <= 0) return;
    const newIndex = history.index - 1;
    historyRef.current = { ...history, index: newIndex };
    setCanGoBack(newIndex > 0);
    const detail = history.items[newIndex]!;
    const syntheticEvent = new CustomEvent('link', {
      detail: { ...detail, follow: true },
      cancelable: true,
    });
    footnoteHandler.handle(bookDoc, syntheticEvent);
  };

  // Leave the popup for the real page it stands in for: a link to an appendix
  // or a long section only ever extracts as its heading, and a note's backlink
  // is worth following to its surrounding context (#5766).
  const handleGoToSource = () => {
    const href = sourceHref;
    handleDismissPopup();
    if (!href) return;
    view?.goTo(href, { focus: true });
    flashLinkTarget(href);
  };

  const closePopup = () => {
    const view = footnoteRef.current?.querySelector('foliate-view') as FoliateView;
    view?.close();
    view?.remove();
  };

  const handleDismissPopup = () => {
    closePopup();
    setPopupView(null);
    stopTrackingPopupContentSize();
    resetPopupAnnotationState(null, true);
    historyRef.current = { items: [], index: -1 };
    sizeAdjustCountRef.current = 0;
    trianglePositionRef.current = null;
    setCanGoBack(false);
    setPopupBounds(null);
    setTrianglePosition(null);
    setToolbarBlock(null);
    setResponsiveWidth(popupWidth);
    setResponsiveHeight(popupHeight);
    setShowPopup(false);
    setSourceHref(null);
  };

  useEffect(() => {
    if (!showPopup) return;
    // Paragraph navigation moves the anchor out from under this popup.
    const onParagraphFocus = (event: CustomEvent) => {
      if (event.detail?.bookKey === bookKey) handleDismissPopup();
    };
    eventDispatcher.on('paragraph-focus', onParagraphFocus);
    return () => eventDispatcher.off('paragraph-focus', onParagraphFocus);
  }, [bookKey, showPopup, handleDismissPopup]);

  useEffect(() => {
    const renderer = view?.renderer;
    if (!showPopup || !renderer) return;
    // A TOC entry, a booknote or a search result in a panel beside the cell
    // takes the book away from the noteref. A reflow ('anchor') keeps it.
    const onRelocate = (event: Event) => {
      const { reason } = (event as CustomEvent<{ reason?: string }>).detail ?? {};
      if (reason === 'navigation' || reason === 'selection') handleDismissPopup();
    };
    renderer.addEventListener('relocate', onRelocate);
    return () => renderer.removeEventListener('relocate', onRelocate);
  }, [view, showPopup, handleDismissPopup]);

  // Handle custom footnote popup event from iframe event
  const handleFootnotePopupEvent = (event: CustomEvent) => {
    const { element, footnote } = event.detail;
    const gridFrame = document.querySelector(`#gridcell-${bookKey}`);
    if (!gridFrame) return;
    // This popup shows text synthesized from a data/alt attribute in the host
    // document: there is no book document behind it, so no CFI mapping.
    footnoteViewRef.current = null;
    setPopupView(null);
    // This popup now owns the box: a pending link request must not close it.
    linkRequestRef.current += 1;
    setSourceHref(null);
    stopTrackingPopupContentSize();
    resetPopupAnnotationState();
    const bounds = getPopupBounds(gridFrame.getBoundingClientRect(), gridInsetsRef.current);
    const viewSettings = getViewSettings(bookKey)!;
    setPopupVertical(null);
    const triangPos = offsetPosition(
      getPosition(element, bounds.rect, popupPadding, viewSettings.vertical),
      bounds.origin,
    );
    const seed = seedPopupSize(viewSettings.vertical);
    if (footnoteRef.current) {
      const elem = document.createElement('p');
      elem.textContent = footnote;
      elem.setAttribute('style', `padding: 1em; hanging-punctuation: allow-end last;`);
      // The note sits in the host document, outside the book iframe, so it
      // takes the reader's typography rather than the app's (#3602).
      elem.style.fontFamily = getBaseFontFamily(viewSettings);
      elem.style.fontSize = `${getBaseFontSize(viewSettings)}px`;
      elem.style.lineHeight = `${viewSettings.lineHeight}`;
      elem.style.fontWeight = `${viewSettings.fontWeight}`;
      elem.style.webkitTextStrokeWidth = getTextStrokeWidth(viewSettings.textThickness);
      elem.style.paintOrder = 'stroke';
      // Measure the text in the room the popup actually gives it — the seed
      // less the container border — so the paragraph wraps identically once
      // mounted (#5999).
      const fitToNote = () => {
        const probe = elem.cloneNode(true) as HTMLElement;
        probe.style.visibility = 'hidden';
        if (viewSettings.vertical) {
          probe.style.height = `${seed.height - 2 * popupBorder}px`;
        } else {
          probe.style.width = `${seed.width - 2 * popupBorder}px`;
        }
        document.body.appendChild(probe);
        const popupSize = probe.getBoundingClientRect();
        probe.remove();
        if (viewSettings.vertical) {
          setResponsiveWidth(getResponsivePopupSize(popupSizeForContent(popupSize.width), true));
        } else {
          setResponsiveHeight(getResponsivePopupSize(popupSizeForContent(popupSize.height), false));
        }
      };
      fitToNote();
      // Laying the note out starts loading the reader font in this document,
      // and the fallback face it was measured in wraps it differently.
      if (document.fonts?.status === 'loading') {
        document.fonts.ready.then(() => {
          if (elem.isConnected) fitToNote();
        });
      }

      footnoteRef.current.replaceChildren(elem);
      setPopupBounds(bounds);
      anchorWidthRef.current = bounds.rect.right - bounds.rect.left;
      setTrianglePosition(triangPos);
      trianglePositionRef.current = triangPos;
      setShowPopup(true);
    }
  };

  useFoliateEvents(view, {
    onLinkClick: docLinkHandler,
  });

  useEffect(() => {
    // Android fires a resize when the soft keyboard comes up without the
    // window changing width, which closed the popup under the note editor a
    // highlight in it had opened (#6390). Only a width change (rotation, a
    // window resize) moves the anchor out from under the popup.
    let windowWidth = window.innerWidth;
    const handleResize = () => {
      if (window.innerWidth === windowWidth) return;
      windowWidth = window.innerWidth;
      handleDismissPopup();
    };
    window.addEventListener('resize', handleResize);
    eventDispatcher.on('footnote-popup', handleFootnotePopupEvent);
    return () => {
      window.removeEventListener('resize', handleResize);
      eventDispatcher.off('footnote-popup', handleFootnotePopupEvent);
      stopTrackingPopupContentSize();
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (footnoteViewRef.current) {
      footnoteRef.current?.replaceChildren(footnoteViewRef.current);
    }
  }, [footnoteRef]);

  // Draws a booknote's overlays in the popup document when its CFI maps into
  // the extracted fragment, restyling or moving the ones already drawn. A
  // unified record draws two overlays like in the main view: the highlight
  // (value = local cfi, keyed by id) and the note bubble (value = NOTE_PREFIX +
  // local cfi, keyed by `id#note`). Returns the keys it drew.
  const drawPopupNote = (note: BookNote): string[] => {
    const view = footnoteViewRef.current;
    const info = popupMapRef.current;
    const doc = info?.doc;
    if (!view || !doc || !info.extract) return [];
    const value = getFootnoteLocalCfi(note.cfi, info.extract, doc);
    if (!value) return [];
    const drawn = drawnNotesRef.current;
    const upsert = (key: string, value: string) => {
      const prev = drawn.get(key);
      if (prev && prev.updatedAt === note.updatedAt && prev.value === value) return;
      if (prev && prev.value !== value) {
        view.addAnnotation({ ...note, value: prev.value }, true);
      }
      view.addAnnotation({ ...note, value });
      drawn.set(key, { value, updatedAt: note.updatedAt });
    };
    const keys: string[] = [];
    if (note.style) {
      upsert(note.id, value);
      keys.push(note.id);
    }
    if (note.note) {
      upsert(`${note.id}#note`, `${NOTE_PREFIX}${value}`);
      keys.push(`${note.id}#note`);
    }
    return keys;
  };

  // Only notes anchored in the popup's own section can map into it. Compare
  // spine prefixes (id assertions stripped, since a foreign/imported CFI may
  // spell them differently) as a pure string check, which also spares a heavy
  // library the parse and DOM work inside getFootnoteLocalCfi.
  const stripAssertions = (prefix: string | null) => prefix?.replace(/\[[^\]]*\]/g, '') ?? null;
  const getPopupSectionPrefix = () => {
    const view = footnoteViewRef.current;
    const info = popupMapRef.current;
    return view && info ? stripAssertions(getCfiSpinePrefix(view.getCFI(info.index))) : null;
  };
  const isInPopupSection = (note: BookNote, sectionPrefix: string | null) =>
    !sectionPrefix || stripAssertions(getCfiSpinePrefix(note.cfi)) === sectionPrefix;

  // Mirror the book's highlight annotations into the popup document: draw the
  // ones whose CFIs map into the extracted fragment, keep them in sync as the
  // user highlights/restyles/deletes via the selection toolbar, and remove
  // overlays whose records are gone. The popup view resolves the mapped local
  // CFI itself and calls the draw-annotation listener registered above.
  useEffect(() => {
    const view = footnoteViewRef.current;
    const info = popupMapRef.current;
    if (!showPopup || !view || !info?.doc || !info.extract) return;
    const drawn = drawnNotesRef.current;
    const seen = new Set<string>();
    const sectionPrefix = getPopupSectionPrefix();
    for (const note of booknotes ?? []) {
      if (note.type !== 'annotation' || note.deletedAt || (!note.style && !note.note)) continue;
      if (!isInPopupSection(note, sectionPrefix)) continue;
      drawPopupNote(note).forEach((key) => seen.add(key));
    }
    for (const [key, prev] of drawn) {
      if (seen.has(key)) continue;
      view.addAnnotation({ value: prev.value } as BookNote & { value: string }, true);
      drawn.delete(key);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booknotes, showPopup, popupContentEpoch]);

  // A highlight whose range handles are being dragged in the popup is only
  // saved on release; follow the drag here meanwhile (#6390). A preview is
  // sent after an await, so it can land once the popup shows another section.
  useEffect(() => {
    const onPreview = (event: CustomEvent) => {
      const { key, note } = event.detail as { key: string; note: BookNote };
      if (key !== bookKey || !isInPopupSection(note, getPopupSectionPrefix())) return;
      drawPopupNote(note);
    };
    eventDispatcher.on('footnote-annotation-preview', onPreview);
    return () => eventDispatcher.off('footnote-annotation-preview', onPreview);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey]);

  // Data-attribute footnotes render a plain <p> in the host document; watch
  // the host selection while such a popup is open and surface it to the
  // Annotator (without a CFI — synthesized text has no anchor in the book).
  useEffect(() => {
    if (!showPopup) return undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let hadSelection = false;
    const report = () => {
      if (footnoteViewRef.current) return; // a real footnote popup owns its own doc
      const container = footnoteRef.current;
      const sel = document.getSelection();
      if (!container || !sel) return;
      const range = sel.isCollapsed || !sel.toString().trim() ? null : sel.getRangeAt(0);
      if (range && container.contains(range.commonAncestorContainer)) {
        hadSelection = true;
        eventDispatcher.dispatch('footnote-selection', { key: bookKey, range, index: -1 });
      } else if (hadSelection) {
        hadSelection = false;
        eventDispatcher.dispatch('footnote-selection', { key: bookKey });
      }
    };
    const onSelectionChange = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(report, 250);
    };
    // Report the finished drag immediately instead of waiting out the debounce,
    // matching the popup-document path.
    const onPointerUp = () => {
      if (timer) clearTimeout(timer);
      report();
    };
    document.addEventListener('selectionchange', onSelectionChange);
    document.addEventListener('pointerup', onPointerUp);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener('selectionchange', onSelectionChange);
      document.removeEventListener('pointerup', onPointerUp);
    };
  }, [showPopup, bookKey]);

  return (
    <div ref={containerRef} role='toolbar' tabIndex={-1}>
      {/* Keep the dismiss layer above Paragraph mode but inside the book cell,
          so a pinned panel beside the cell stays interactive. */}
      {showPopup && <Overlay className='absolute! z-[41]' onDismiss={handleDismissPopup} />}
      {/* The note's text is selectable, so the selection toolbar and the range
          handles open against a selection that lives inside this popup — they
          have to draw over it, exactly as they do over the book page. That used
          to fall out of DOM order (BooksGrid mounts Annotator after this) while
          both surfaces were z-50, until #6036 moved the toolbar into its own
          `z-[43]` band and this popup's z-50 buried it along with the
          dictionary button (#6145). So this popup gets a band of its own:
          below the toolbar (z-[43]) and the handles (z-[44]), above the
          paragraph overlay and the TTS mini player (z-40). The lookup popups
          opened from the toolbar stay at z-50 and still cover the note.

          `absolute`, never `fixed`: the popup's coordinates are book-cell
          relative, and the cell is its `relative` ancestor, so insetting the
          wrapper to the cell makes the stacking context without moving
          anything. `pointer-events-none` keeps the cell-covering wrapper from
          swallowing the outside taps the Overlay above dismisses on.

          While closed the band is `invisible`: the note still loads and
          measures off-screen, but a painted cell-wide band kept Chromium from
          seeing the pointer over scrolled mode's overlay scrollbar, which
          faded mid-drag and lost the drag (#7796). */}
      <div
        className={clsx('pointer-events-none absolute inset-0 z-[42]', !showPopup && 'invisible')}
      >
        <Popup
          isOpen={showPopup}
          width={width}
          height={height}
          position={showPopup ? popupPlacement?.position : undefined}
          trianglePosition={showPopup ? popupPlacement?.triangle : undefined}
          safeAreaInsets={gridInsets}
          // Keep the texture surface stationary while the note scrolls inside it.
          className='footnote-popup select-text pointer-events-auto overflow-clip'
          onDismiss={handleDismissPopup}
        >
          {canGoBack && (
            // The chrome floats over the text rather than pushing it down, so
            // the strip must not swallow taps meant for the words beneath it.
            <div
              className={clsx(
                'pointer-events-none absolute z-10 flex gap-1',
                isVertical
                  ? 'bottom-2 end-2 top-2 w-8 flex-col items-end'
                  : 'end-2 start-2 top-2 h-8 flex-row items-start',
              )}
            >
              <button
                type='button'
                onClick={handleBack}
                aria-label={_('Back')}
                title={_('Back')}
                className={clsx(chromeButtonClassName, 'pointer-events-auto')}
              >
                <MdArrowBack size={size18} className='rtl:-scale-x-100' />
              </button>
            </div>
          )}
          {sourceHref && (
            // Park it where the note's last line runs out instead of over its
            // opening words (#5998). Physical sides, not logical ones: the corner
            // follows the book's own direction, which the popup's `dir` (the UI
            // language) does not track.
            <button
              type='button'
              onClick={handleGoToSource}
              aria-label={_('Jump to Location')}
              title={_('Jump to Location')}
              className={clsx(
                chromeButtonClassName,
                'absolute bottom-2 z-10',
                viewSettings.vertical || viewSettings.rtl ? 'left-2' : 'right-2',
              )}
            >
              <MdOutlineArrowOutward size={size18} />
            </button>
          )}
          {/* Fill the popup's content box rather than restating its border-box
              size, which overflowed it by the border on both axes (#5999). */}
          <div
            className={clsx(
              'footnote-content h-full w-full',
              // Clip the cross axis so it cannot gain a second scrollbar (#5999).
              isVertical
                ? 'overflow-x-auto overflow-y-hidden'
                : 'overflow-y-auto overflow-x-hidden',
            )}
            ref={footnoteRef}
          ></div>
        </Popup>
      </div>
    </div>
  );
};

export default FootnotePopup;
