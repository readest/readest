import clsx from 'clsx';
import dynamic from 'next/dynamic';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { Insets } from '@/types/misc';
import type { OcrPageCache } from '../services/ocr/ocrSession';
import { useEnv } from '@/context/EnvContext';
import { useThemeStore } from '@/store/themeStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useReaderStore } from '@/store/readerStore';
import { useReaderProgressStore } from '@/store/readerProgressStore';
import { useSidebarStore } from '@/store/sidebarStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useTranslation } from '@/hooks/useTranslation';
import { useDrag } from '@/hooks/useDrag';
import { getGridTemplate, getInsetEdges } from '@/utils/grid';
import { getDirFromUILanguage } from '@/utils/rtl';
import { getRendererLayout, isRendererSpread } from '@/utils/duo';
import { useDuoPose } from '@/hooks/useDuoPose';
import {
  getPageAreaInsets,
  getReadingScreenInsets,
  getRecordedScreenInsets,
  getSpreadColumnGap,
} from '@/utils/insets';
import { tauriSetWindowTitle } from '@/utils/window';
import { eventDispatcher } from '@/utils/event';
import { useContentInsets } from '../hooks/useContentInsets';
import { useFirstPageShown } from '../hooks/useFirstPageShown';
import { usePageOverflow } from '../hooks/usePageOverflow';
import {
  type CornerRadii,
  footerReservesBand,
  getCellCornerRadii,
  NO_CORNERS,
} from '../utils/footerBand';
import { isForcedMobileLayout } from '../utils/mobileLayout';
import { cropKey } from '../utils/pdfCrop';
import FoliateViewer from './FoliateViewer';
import PinnedImage, { type PinnedImageData } from './PinnedImage';
import SectionInfo from './SectionInfo';
import HeaderBar from './HeaderBar';
import FooterBar from './footerbar/FooterBar';
import { getFooterBarPosition } from './footerbar/position';
import ProgressBar from './ProgressBar';
import ReadingRuler from './ReadingRuler';
import DoubleBorder from './DoubleBorder';

// Built only once the first page is shown (useFirstPageShown), so their code loads then too:
// evaluating it with the reader's own on an e-ink reader running QuickJS (Readest Lite) delayed
// the book's first page.
const SearchResultsNav = dynamic(() => import('./sidebar/SearchResultsNav'), { ssr: false });
const VimCommandLine = dynamic(() => import('./VimCommandLine'), { ssr: false });
const BooknotesNav = dynamic(() => import('./sidebar/BooknotesNav'), { ssr: false });
const HandwritingOverlay = dynamic(() => import('./handwriting/HandwritingOverlay'), {
  ssr: false,
});
const PageNavigationButtons = dynamic(() => import('./PageNavigationButtons'), { ssr: false });
const JumpReturn = dynamic(() => import('./JumpReturn'), { ssr: false });
const WholePageButton = dynamic(() => import('./WholePageButton'), { ssr: false });
const NextBookCard = dynamic(() => import('./NextBookCard'), { ssr: false });
const BookmarkPullDown = dynamic(() => import('./BookmarkPullDown'), { ssr: false });
const Annotator = dynamic(() => import('./annotator/Annotator'), { ssr: false });
const FootnotePopup = dynamic(() => import('./FootnotePopup'), { ssr: false });
const HintInfo = dynamic(() => import('./HintInfo'), { ssr: false });
const ReadingStatsTracker = dynamic(() => import('./ReadingStatsTracker'), { ssr: false });
const PDFCropOverlay = dynamic(() => import('./PDFCropOverlay'), { ssr: false });

interface BooksGridProps {
  bookKeys: string[];
  onCloseBook: (bookKey: string) => void;
  onGoToLibrary: () => void;
}

/**
 * Per-book cell rendered inside the parent grid.
 *
 * Why this is its own component:
 *   - Previously BooksGrid subscribed to the *entire* `progresses` map
 *     and rendered every book inline. The map changes on every page
 *     turn, so the whole `bookKeys.map(...)` body re-ran for every
 *     swipe and every grandchild had to be re-reconciled.
 *   - On top of that, inset-related objects (`gridInsets`,
 *     `contentInsets`) were rebuilt every render and threaded into
 *     7+ children as props. React saw a fresh reference every time,
 *     so even unchanged children couldn't bail out — the commit
 *     traversal (the `up` / `ud` / `iv` recursion in the React
 *     reconciler) ran through the entire BooksGrid subtree per turn
 *     and accounted for 27% main-thread time in the Bottom-Up profile
 *     ("Animation Frame Fired" 2.6 s / 27 %).
 *
 * What this fixes:
 *   - Each BookCell subscribes only to what it renders from its own
 *     book's progress (the section label, and the column count after a
 *     re-layout). A turn within a section re-renders no BookCell; a turn
 *     into a new section re-renders one, not the entire grid.
 *   - `gridInsets` and `contentInsets` are memoized off their numeric
 *     inputs so children get stable prop references across renders.
 *   - The dropdown handler is built via useCallback so HeaderBar's
 *     props object stays stable.
 *   - The component is wrapped in React.memo at export so the parent
 *     can re-render (e.g. when bookKeys changes) without forcing this
 *     cell to.
 */
interface BookCellProps {
  bookKey: string;
  gridInsets: Insets;
  // The cell's insets for the toolbar chrome that shows with the status bar:
  // on iPhone Duo those recorded with the status bar shown, elsewhere the live
  // ones. gridInsets are the reading page's (see getReadingScreenInsets). The
  // same as gridInsets except on iPhone Duo, and beside Android's navigation
  // buttons.
  chromeInsets: Insets;
  // What Android's navigation buttons cover of this cell, if the device has any.
  buttonInsets?: Insets;
  // Both of the cell's side edges are screen edges (a full-width cell).
  spansWidth: boolean;
  screenInsets: Insets;
  // Rounded screen corners this cell's top and bottom edges meet.
  topCornerRadii: CornerRadii;
  bottomCornerRadii: CornerRadii;
  isTopLeft: boolean;
  appServiceHasRoundedWindow: boolean;
  isHoveredAnim: boolean;
  hoveredBookKey: string | null;
  isDropdownOpen: boolean;
  setDropdownOpenForBook: (bookKey: string, isOpen: boolean) => void;
  onCloseBook: (bookKey: string) => void;
  onGoToLibrary: () => void;
}

const BookCellInner: React.FC<BookCellProps> = ({
  bookKey,
  gridInsets: cellInsets,
  chromeInsets: chromeCellInsets,
  buttonInsets,
  spansWidth,
  screenInsets,
  topCornerRadii,
  bottomCornerRadii,
  isTopLeft,
  appServiceHasRoundedWindow,
  isHoveredAnim,
  hoveredBookKey,
  isDropdownOpen,
  setDropdownOpenForBook,
  onCloseBook,
  onGoToLibrary,
}) => {
  // Per-field selectors — see store/readerProgressStore.ts header for the
  // "destructure-subscribes-the-whole-store" rationale.
  const getConfig = useBookDataStore((s) => s.getConfig);
  const getBookData = useBookDataStore((s) => s.getBookData);

  // Per-cell reactive subscriptions. viewState carries `viewSettings` and
  // `ribbonVisible`, which gate the chrome this cell mounts (Show Header / Show
  // Footer, Double Border, bookmark Ribbon). Those settings save with
  // applyStyles=false and the ribbon toggle writes no progress, so the cell
  // subscribes to them itself. `viewStates[key]` only bumps on low-frequency
  // events (settings toggles, ribbon, init, sync), never on a page turn.
  const viewState = useReaderStore((s) => s.viewStates[bookKey]);
  const firstPageShown = useFirstPageShown(bookKey);
  const getView = useReaderStore((s) => s.getView);
  // Of the reading position, the cell renders only the column count and window
  // width that the relocate after a re-layout brings. A turn changes neither, so
  // it re-renders neither the cell nor the chrome it holds: SectionInfo,
  // FooterBar, ProgressBar, ReadingRuler and the rest subscribe to the progress
  // they show.
  const columnCount = useReaderProgressStore(() => getView(bookKey)?.renderer?.columnCount ?? 1);
  const windowWidth = useReaderProgressStore(() => window.innerWidth);
  const viewSettings = viewState?.viewSettings ?? null;

  // On iPhone Duo a two-column spread is centred on the display (spine on the
  // fold) by making the cell's horizontal insets symmetric; everything in the
  // cell lays out against these (#6307). Cells that share the screen have an
  // inset on their outer edge only, so a symmetric pad would leave a dead band
  // against their neighbour. Off the Duo the cell's insets are used as they are.
  const isIPhoneDuo = useThemeStore((s) => s.isIPhoneDuo);
  const duoFold = useThemeStore((s) => s.duoFold);
  const duoPose = useDuoPose();
  const isFixedLayout = !!getBookData(bookKey)?.isFixedLayout;
  const pageWidth = windowWidth - cellInsets.left - cellInsets.right;
  const rendererLayout = viewSettings
    ? getRendererLayout(viewSettings, duoPose, pageWidth, duoFold)
    : null;
  const isSpread =
    isIPhoneDuo &&
    spansWidth &&
    !!viewSettings &&
    !!rendererLayout &&
    isRendererSpread(viewSettings, rendererLayout, duoPose, isFixedLayout, pageWidth);
  const gridInsets = useMemo(() => getPageAreaInsets(cellInsets, isSpread), [cellInsets, isSpread]);
  // A popup can open while the toolbars show the navigation buttons.
  const popupInsets = useMemo(
    () =>
      buttonInsets && hoveredBookKey
        ? {
            top: gridInsets.top,
            right: Math.max(gridInsets.right, buttonInsets.right),
            bottom: Math.max(gridInsets.bottom, buttonInsets.bottom),
            left: Math.max(gridInsets.left, buttonInsets.left),
          }
        : gridInsets,
    [gridInsets, buttonInsets, hoveredBookKey],
  );
  // Another book's toolbar shows the buttons over this book's drawing bar too
  // (#9294). A toolbar that spans the screen covers the bar as well: raised, the
  // bar would lie over its icons.
  const { appService } = useEnv();
  const isSideBarPinned = useSidebarStore((s) => s.isSideBarPinned);
  const hasMobileToolbar =
    isForcedMobileLayout(appService?.isMobile, isIPhoneDuo) || window.innerWidth < 640;
  const toolbarPosition = getFooterBarPosition(hasMobileToolbar, isSideBarPinned);
  const liftDrawingBar = !!hoveredBookKey && toolbarPosition === 'absolute';
  // It lies over whatever this book has at its bottom edge, which would take the
  // taps meant for the toolbar (#9300): `in-data-under-toolbar:` puts it below.
  const isUnderToolbar =
    !!hoveredBookKey && hoveredBookKey !== bookKey && toolbarPosition === 'fixed';
  const chromeGridInsets = useMemo(
    () => getPageAreaInsets(chromeCellInsets, isSpread),
    [chromeCellInsets, isSpread],
  );

  // config / bookData are read imperatively. FoliateViewer reads the config
  // only when it opens the book (a recreated viewer re-renders the cell through
  // viewerKey, and reads the latest location then).
  const bookData = getBookData(bookKey);
  const config = getConfig(bookKey);
  const { book, bookDoc } = bookData || {};
  // A layout change can replace the viewer without closing the book. A themed
  // PDF can also change the pixels the next viewer reads at the same size.
  const shareOcrPages =
    book?.format === 'CBZ' || (book?.format === 'PDF' && !viewSettings?.applyThemeToPDF);
  const ocrPages = useMemo<OcrPageCache | undefined>(
    () => (shareOcrPages ? new Map() : undefined),
    [shareOcrPages, bookDoc, bookDoc?.dir, viewState?.ocrLanguage || bookDoc?.metadata?.language],
  );

  // viewInsets/contentInsets stay stable while the user is just turning pages
  // (margins are unchanged) but update when a margin setting changes — even
  // though saveViewSettings mutates viewSettings in place (#4898).
  const { viewInsets, contentInsets } = useContentInsets(viewSettings, gridInsets);
  // A fixed-layout page fills the screen in fit-page mode; zoomed in or
  // scrolled, its header and footer would cover its content, so they hide
  // (#6596), the footer only where it has no band of its own.
  const pageOverflowing = usePageOverflow(
    getView(bookKey)?.renderer,
    !!bookData?.isFixedLayout && !viewSettings?.vertical,
  );

  // The page content (viewer + its header/footer chrome) that the pull-down
  // bookmark gesture slides as one block.
  const slideRef = useRef<HTMLDivElement | null>(null);
  const [cropOpen, setCropOpen] = useState(false);
  const closeCrop = useCallback(() => setCropOpen(false), []);
  const [pinnedImage, setPinnedImage] = useState<PinnedImageData | null>(null);
  const closePinnedImage = useCallback(() => setPinnedImage(null), []);

  useEffect(() => {
    const handleOpenCrop = (event: CustomEvent) => {
      if (event.detail?.bookKey === bookKey) setCropOpen(true);
    };
    eventDispatcher.on('open-pdf-crop', handleOpenCrop);
    return () => eventDispatcher.off('open-pdf-crop', handleOpenCrop);
  }, [bookKey]);

  // Stable callback so HeaderBar doesn't see a new prop reference per
  // BooksGrid render.
  const onDropdownOpenChange = useCallback(
    (isOpen: boolean) => setDropdownOpenForBook(bookKey, isOpen),
    [bookKey, setDropdownOpenForBook],
  );

  if (!book || !config || !bookDoc || !viewSettings || !viewState) return null;

  const viewerKey = viewState.viewerKey;
  const horizontalGapPercent = viewSettings.gapPercent;
  // The gap the renderer was given, widened over the fold on iPhone Duo.
  const columnGap = getSpreadColumnGap(
    { ...viewSettings, columnGapPx: rendererLayout?.columnGapPx ?? viewSettings.columnGapPx },
    columnCount,
  );
  const showHeader = viewSettings.showHeader;
  const showFooter = viewSettings.showFooter;
  // Vertical scrolled mode: the side strips stop where the text does, so they
  // leave the horizontal scrollbar's ends (and the thumb there) visible (#7912).
  const sideStripHeight =
    viewSettings.vertical && viewSettings.scrolled && !viewSettings.hideScrollbar
      ? `calc(100% - ${gridInsets.bottom + viewInsets.bottom * 1.5}px)`
      : 'calc(100%)';

  return (
    <div
      id={`gridcell-${bookKey}`}
      // Layered page turns (slide/curl) snapshot this element, so the page
      // header and footer rendered as siblings of the viewer turn with the
      // page in both layers.
      data-view-transition-root=''
      data-under-toolbar={isUnderToolbar || undefined}
      className={clsx(
        'relative h-full w-full overflow-hidden',
        appServiceHasRoundedWindow && 'rounded-window',
      )}
      // For what shows with the toolbars at an edge of this book (#9231).
      style={
        buttonInsets &&
        ({
          '--cell-navigation-bar-right': `${buttonInsets.right}px`,
          '--cell-navigation-bar-bottom': `${buttonInsets.bottom}px`,
          '--cell-navigation-bar-left': `${buttonInsets.left}px`,
        } as React.CSSProperties)
      }
    >
      <HeaderBar
        bookKey={bookKey}
        gridInsets={chromeGridInsets}
        screenInsets={screenInsets}
        bookTitle={book.title}
        isTopLeft={isTopLeft}
        isHoveredAnim={isHoveredAnim}
        onCloseBook={onCloseBook}
        onGoToLibrary={onGoToLibrary}
        onDropdownOpenChange={onDropdownOpenChange}
      />
      {/*
        bg-base-100: while the pull-down bookmark gesture translates this
        wrapper, the transform makes it a stacking context, which isolates the
        texture's mix-blend-mode (.foliate-viewer::before) from any backdrop
        outside it — the page visibly brightens for the duration of the drag.
        An opaque background inside the wrapper keeps the blend backdrop with
        the transformed group, so the drag is luminance-invariant.
      */}
      <div ref={slideRef} className='bg-base-100 absolute inset-0'>
        <FoliateViewer
          key={
            (viewSettings.trimComicMargins || viewSettings.trimPDFMargins
              ? `${viewerKey}-trim-${viewSettings.keepCoverSpread}`
              : viewerKey) +
            (viewSettings.panelView ? '-panels' : '') +
            (viewSettings.splitWidePages ? `-split-${!!viewSettings.webtoonMode}` : '') +
            (cropKey(viewSettings.pdfCrop) ? `-crop-${cropKey(viewSettings.pdfCrop)}` : '')
          }
          bookKey={bookKey}
          ocrPages={ocrPages}
          bookDoc={bookDoc}
          config={config}
          gridInsets={gridInsets}
          contentInsets={contentInsets}
          onPinImage={setPinnedImage}
        />
        {viewSettings.vertical && viewSettings.scrolled && (
          <>
            {(showFooter || viewSettings.doubleBorder) && (
              <div
                className='bg-base-100 absolute left-0 top-0 h-full'
                style={{
                  width: `calc(${Math.max(footerReservesBand(viewSettings) ? 16 : 0, contentInsets.left) + (viewSettings.doubleBorder ? 32 : 0)}px)`,
                  height: sideStripHeight,
                }}
              />
            )}
            {(showHeader || viewSettings.doubleBorder) && (
              <div
                className='bg-base-100 absolute right-0 top-0 h-full'
                style={{
                  width: `calc(${Math.max(showHeader ? 16 : 0, contentInsets.right) + (viewSettings.doubleBorder ? 32 : 0)}px)`,
                  height: sideStripHeight,
                }}
              />
            )}
          </>
        )}
        {viewSettings.vertical && viewSettings.doubleBorder && (
          <DoubleBorder
            showHeader={showHeader}
            showFooter={showFooter}
            borderColor={viewSettings.borderColor}
            horizontalGap={horizontalGapPercent}
            insets={{
              ...viewInsets,
              top: gridInsets.top + viewInsets.top,
              bottom: gridInsets.bottom + viewInsets.bottom,
            }}
          />
        )}
        {showHeader && (
          <SectionInfo
            bookKey={bookKey}
            showDoubleBorder={viewSettings.vertical && viewSettings.doubleBorder}
            isScrolled={viewSettings.scrolled}
            isVertical={viewSettings.vertical}
            isEink={viewSettings.isEink}
            horizontalGap={horizontalGapPercent}
            contentInsets={contentInsets}
            gridInsets={gridInsets}
            columnGap={columnGap}
            cornerRadii={topCornerRadii}
            hidden={pageOverflowing}
          />
        )}
        {firstPageShown && (
          <HintInfo
            bookKey={bookKey}
            showDoubleBorder={viewSettings.vertical && viewSettings.doubleBorder}
            isScrolled={viewSettings.scrolled}
            isVertical={viewSettings.vertical}
            isEink={viewSettings.isEink}
            horizontalGap={horizontalGapPercent}
            contentInsets={contentInsets}
            gridInsets={gridInsets}
            columnGap={columnGap}
            cornerRadii={topCornerRadii}
          />
        )}
        {viewSettings.readingRulerEnabled && viewState?.inited && (
          <ReadingRuler
            bookKey={bookKey}
            isVertical={viewSettings.vertical}
            rtl={viewSettings.rtl}
            lines={viewSettings.readingRulerLines}
            position={viewSettings.readingRulerPosition}
            opacity={viewSettings.readingRulerOpacity}
            color={viewSettings.readingRulerColor}
            bookFormat={book.format}
            viewSettings={viewSettings}
            gridInsets={gridInsets}
          />
        )}
        {showFooter && (
          <ProgressBar
            bookKey={bookKey}
            horizontalGap={horizontalGapPercent}
            contentInsets={contentInsets}
            gridInsets={gridInsets}
            columnGap={columnGap}
            cornerRadii={bottomCornerRadii}
            hidden={pageOverflowing}
          />
        )}
      </div>
      {pinnedImage && (
        <PinnedImage
          bookKey={bookKey}
          image={pinnedImage}
          gridInsets={gridInsets}
          onClose={closePinnedImage}
        />
      )}
      {firstPageShown && (
        <>
          {/* After the page chrome so it can't paint over ink near the edges. */}
          <HandwritingOverlay
            bookKey={bookKey}
            gridInsets={liftDrawingBar ? popupInsets : gridInsets}
          />
          <BookmarkPullDown bookKey={bookKey} ribbonHidden={!!hoveredBookKey} slideRef={slideRef} />
          <PageNavigationButtons bookKey={bookKey} isDropdownOpen={isDropdownOpen} />
          <JumpReturn bookKey={bookKey} gridInsets={gridInsets} />
          <WholePageButton bookKey={bookKey} gridInsets={gridInsets} />
          <NextBookCard bookKey={bookKey} gridInsets={gridInsets} />
          <SearchResultsNav bookKey={bookKey} gridInsets={gridInsets} />
          <VimCommandLine bookKey={bookKey} gridInsets={gridInsets} />
          <BooknotesNav bookKey={bookKey} gridInsets={gridInsets} toc={bookDoc.toc || []} />
          <FootnotePopup bookKey={bookKey} bookDoc={bookDoc} gridInsets={popupInsets} />
          {/* After FootnotePopup so the lookup popups stack above the footnote
          popup (and its dismiss overlay) when the user selects text inside it.
          The selection toolbar no longer rides on this order — it has its own
          z-[43] band, above the footnote popup's z-[42] (#6145). */}
          <Annotator bookKey={bookKey} contentInsets={contentInsets} gridInsets={popupInsets} />
        </>
      )}
      <FooterBar
        bookKey={bookKey}
        bookFormat={book.format}
        isHoveredAnim={false}
        gridInsets={chromeGridInsets}
        overlayInsets={isIPhoneDuo ? chromeGridInsets : gridInsets}
      />
      {firstPageShown && <ReadingStatsTracker bookKey={bookKey} />}
      {cropOpen && book.format === 'PDF' && (
        <PDFCropOverlay
          bookKey={bookKey}
          bookDoc={bookDoc}
          gridInsets={chromeGridInsets}
          onClose={closeCrop}
        />
      )}
    </div>
  );
};

const BookCell = React.memo(BookCellInner);

const getPerBookInsets = (
  bookKeys: string[],
  insets: Insets | null,
  aspectRatio: number,
  rtl: boolean,
) => {
  if (!insets) return [];
  return bookKeys.map((_bookKey, index) => {
    const { top, right, bottom, left } = getInsetEdges(index, bookKeys.length, aspectRatio, rtl);
    return {
      top: top ? insets.top : 0,
      right: right ? insets.right : 0,
      bottom: bottom ? insets.bottom : 0,
      left: left ? insets.left : 0,
    };
  });
};

const cellSpansWidth = (index: number, count: number, aspectRatio: number) => {
  const { left, right } = getInsetEdges(index, count, aspectRatio);
  return left && right;
};

// The cell at the screen's top left, where macOS draws the traffic lights.
const cellIsTopLeft = (index: number, count: number, aspectRatio: number, rtl: boolean) => {
  const { top, left } = getInsetEdges(index, count, aspectRatio, rtl);
  return top && left;
};

// Each of two books keeps at least this share of the screen, in percent.
const MIN_SPLIT = 20;
const clampSplit = (percent: number) =>
  Math.round(Math.min(100 - MIN_SPLIT, Math.max(MIN_SPLIT, percent)));

const BooksGrid: React.FC<BooksGridProps> = ({ bookKeys, onCloseBook, onGoToLibrary }) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  // Per-field selectors — see store/readerProgressStore.ts header. The grid
  // only re-renders on hoveredBookKey changes (header/footer toggle);
  // setGridInsets is a stable action ref.
  const hoveredBookKey = useReaderStore((s) => s.hoveredBookKey);
  const setGridInsets = useReaderStore((s) => s.setGridInsets);
  const getBookData = useBookDataStore((s) => s.getBookData);
  const sideBarBookKey = useSidebarStore((s) => s.sideBarBookKey);
  const [dropdownOpenBook, setDropdownOpenBook] = useState<string>('');

  const {
    safeAreaInsets: screenInsets,
    navigationBarInsets,
    statusBarHiddenInsets,
    statusBarShownInsets,
    isIPhoneDuo,
    screenCornerRadius,
  } = useThemeStore();
  const alwaysShowStatusBar = useSettingsStore((s) => s.settings.alwaysShowStatusBar);
  const aspectRatio = window.innerWidth / window.innerHeight;
  // An RTL UI lays the books out from the right.
  const uiRtl = getDirFromUILanguage() === 'rtl';
  // Two books share the screen at the split the reader drags the divider to
  // (#4991); side by side, or stacked on a portrait screen.
  const [split, setSplit] = useState<number | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const isStacked = aspectRatio < 1;
  const gridTemplate = getGridTemplate(bookKeys.length, aspectRatio, split);
  const isRtl = () => !!gridRef.current && getComputedStyle(gridRef.current).direction === 'rtl';
  // Where the divider was grabbed: it moves with the pointer from there, so a
  // press off the seam doesn't make it jump.
  const splitDragStartRef = useRef({ x: 0, y: 0, split: 50 });
  const { handleDragStart, handleDragKeyDown: handleSplitKeyDown } = useDrag(
    ({ clientX, clientY }) => {
      const rect = gridRef.current?.getBoundingClientRect();
      if (!rect) return;
      const start = splitDragStartRef.current;
      const moved = isStacked
        ? (clientY - start.y) / rect.height
        : (isRtl() ? start.x - clientX : clientX - start.x) / rect.width;
      setSplit(clampSplit(start.split + moved * 100));
    },
    ({ key, step }) => {
      const forward = isStacked ? 'ArrowDown' : isRtl() ? 'ArrowLeft' : 'ArrowRight';
      const back = isStacked ? 'ArrowUp' : isRtl() ? 'ArrowRight' : 'ArrowLeft';
      const delta = key === forward ? step : key === back ? -step : 0;
      setSplit((prev) => clampSplit((prev ?? 50) + delta * 100));
    },
    undefined,
    isStacked ? 'row-resize' : 'col-resize',
  );
  const handleSplitDragStart = (e: React.MouseEvent | React.TouchEvent) => {
    const point = 'touches' in e ? e.touches[0]! : e;
    splitDragStartRef.current = { x: point.clientX, y: point.clientY, split: split ?? 50 };
    handleDragStart(e);
  };

  useEffect(() => {
    if (!sideBarBookKey) return;
    const bookData = getBookData(sideBarBookKey);
    if (!bookData || !bookData.book) return;
    document.title = bookData.book.title;
    // The OS window title is invisible but is what Alt+Tab and screen readers
    // announce, so name the book there too — otherwise every window is just
    // "Readest" and blind users cannot tell them apart.
    if (appService?.hasWindow) {
      tauriSetWindowTitle(bookData.book.title);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sideBarBookKey, appService?.hasWindow]);

  // Memoize the per-book grid insets array — its identity is the input
  // to BookCell.gridInsets, and BookCell is React.memo'd. As long as
  // bookKeys / screenInsets / aspectRatio don't change, the cells'
  // gridInsets props stay reference-equal across renders.
  // On iPhone Duo the toolbars keep the insets seen with the status bar shown:
  // the strip shows and hides with them, and its live inset lands a moment
  // after each, which would move them on every toggle. On Android their sides
  // clear the navigation buttons, which a phone in landscape has at one side.
  const chromeScreenInsets = useMemo(
    () =>
      isIPhoneDuo && !alwaysShowStatusBar && screenInsets
        ? getReadingScreenInsets(
            screenInsets,
            getRecordedScreenInsets(statusBarShownInsets, window.innerWidth, window.innerHeight),
            window.innerWidth,
            window.innerHeight,
          )
        : screenInsets && navigationBarInsets
          ? { ...screenInsets, left: navigationBarInsets.left, right: navigationBarInsets.right }
          : screenInsets,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      screenInsets,
      navigationBarInsets,
      statusBarShownInsets,
      isIPhoneDuo,
      alwaysShowStatusBar,
      aspectRatio,
    ],
  );
  const perBookChromeInsets = useMemo<Insets[]>(
    () => getPerBookInsets(bookKeys, chromeScreenInsets, aspectRatio, uiRtl),
    // aspectRatio is recomputed every render but its value is window-derived
    // and won't change between resizes; including it explicitly so an
    // orientation change still busts the cache.
    [bookKeys, chromeScreenInsets, aspectRatio, uiRtl],
  );
  const perBookButtonInsets = useMemo<Insets[]>(
    () => getPerBookInsets(bookKeys, navigationBarInsets, aspectRatio, uiRtl),
    [bookKeys, navigationBarInsets, aspectRatio, uiRtl],
  );
  // On iPhone Duo the reading page keeps the top and side insets seen with the
  // status bar hidden, so showing the toolbar (and with it the status strip) does not
  // re-paginate. Elsewhere there is no record to apply: the page and the chrome
  // share the live insets.
  const perBookGridInsets = useMemo<Insets[]>(() => {
    const readingInsets =
      screenInsets &&
      getReadingScreenInsets(
        screenInsets,
        isIPhoneDuo && !alwaysShowStatusBar
          ? getRecordedScreenInsets(statusBarHiddenInsets, window.innerWidth, window.innerHeight)
          : null,
        window.innerWidth,
        window.innerHeight,
      );
    return getPerBookInsets(bookKeys, readingInsets, aspectRatio, uiRtl);
  }, [
    bookKeys,
    screenInsets,
    statusBarHiddenInsets,
    isIPhoneDuo,
    alwaysShowStatusBar,
    aspectRatio,
    uiRtl,
  ]);

  // Memoized like perBookGridInsets so the React.memo'd cells keep stable props.
  // Phones round all four corners alike; only the bottom radius is reported.
  const perBookCornerRadii = useMemo(
    () =>
      bookKeys.map((_bookKey, index) => {
        const radii = (edge: 'top' | 'bottom') =>
          getCellCornerRadii(index, bookKeys.length, aspectRatio, screenCornerRadius, uiRtl, edge);
        return { top: radii('top'), bottom: radii('bottom') };
      }),
    [bookKeys, screenCornerRadius, aspectRatio, uiRtl],
  );

  useEffect(() => {
    if (!screenInsets) return;
    bookKeys.forEach((bookKey, index) => {
      const insets = perBookGridInsets[index];
      if (insets) setGridInsets(bookKey, insets);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKeys, screenInsets, perBookGridInsets]);

  // Stable cross-cell setter for the dropdown bookkeeping — used by the
  // memoized onDropdownOpenChange callback inside each BookCell.
  const setDropdownOpenForBook = useCallback((bookKey: string, isOpen: boolean) => {
    setDropdownOpenBook(isOpen ? bookKey : '');
  }, []);

  if (!screenInsets) return null;

  const gridStyle = {
    gridTemplateColumns: gridTemplate.columns,
    gridTemplateRows: gridTemplate.rows,
  };
  const isHoveredAnim = bookKeys.length > 2;
  const barsShown = !!hoveredBookKey || !!dropdownOpenBook;
  // Stacked, a shown header starts its buttons 6px below the seam: while a
  // book's bars are shown, the divider keeps to the 12px between them.
  const barsAtSeam = isStacked && barsShown;
  // Side by side, a bar's buttons can reach the seam: the divider goes below the
  // bars (z-10) and stays as wide between them (#9306).
  const isUnderBars = bookKeys.length === 2 && !isStacked && barsShown;
  const appServiceHasRoundedWindow = !!appService?.hasRoundedWindow;

  return (
    <div
      ref={gridRef}
      data-divider-under-bars={isUnderBars || undefined}
      className={clsx('books-grid bg-base-100 relative grid h-full grow')}
      style={gridStyle}
      role='main'
      aria-label={_('Books Content')}
    >
      {bookKeys.map((bookKey, index) => (
        <BookCell
          key={bookKey}
          bookKey={bookKey}
          gridInsets={perBookGridInsets[index]!}
          chromeInsets={perBookChromeInsets[index]!}
          buttonInsets={perBookButtonInsets[index]}
          spansWidth={cellSpansWidth(index, bookKeys.length, aspectRatio)}
          screenInsets={chromeScreenInsets ?? screenInsets}
          topCornerRadii={perBookCornerRadii[index]?.top ?? NO_CORNERS}
          bottomCornerRadii={perBookCornerRadii[index]?.bottom ?? NO_CORNERS}
          isTopLeft={cellIsTopLeft(index, bookKeys.length, aspectRatio, uiRtl)}
          appServiceHasRoundedWindow={appServiceHasRoundedWindow}
          isHoveredAnim={isHoveredAnim}
          hoveredBookKey={hoveredBookKey}
          isDropdownOpen={dropdownOpenBook === bookKey}
          setDropdownOpenForBook={setDropdownOpenForBook}
          onCloseBook={onCloseBook}
          onGoToLibrary={onGoToLibrary}
        />
      ))}
      {bookKeys.length === 2 && (
        <div
          role='slider'
          tabIndex={0}
          aria-label={_('Resize Books')}
          aria-orientation={isStacked ? 'vertical' : 'horizontal'}
          aria-valuenow={split ?? 50}
          aria-valuemin={MIN_SPLIT}
          aria-valuemax={100 - MIN_SPLIT}
          className={clsx(
            'drag-handle absolute flex items-center justify-center',
            isUnderBars ? 'z-[9]' : 'z-10',
            isStacked
              ? ['inset-x-0 cursor-row-resize', barsAtSeam ? '-mt-1.5 h-3' : '-mt-4 h-8']
              : 'inset-y-0 -ms-4 w-8 cursor-col-resize',
          )}
          style={isStacked ? { top: `${split ?? 50}%` } : { insetInlineStart: `${split ?? 50}%` }}
          onMouseDown={handleSplitDragStart}
          onTouchStart={handleSplitDragStart}
          onKeyDown={handleSplitKeyDown}
        >
          <div
            className={clsx('bg-base-content/50 rounded-full', isStacked ? 'h-1 w-10' : 'h-10 w-1')}
          />
        </div>
      )}
    </div>
  );
};

export default BooksGrid;
