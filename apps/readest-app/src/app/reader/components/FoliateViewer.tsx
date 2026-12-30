import clsx from 'clsx';
import React, { useEffect, useRef, useState, useCallback } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  convertBlobUrlToDataUrl,
  BookDoc,
  getDirection,
  getPageProgressionRTL,
} from '@/libs/document';
import { BOOK_IDS_SEPARATOR, MAX_ZOOM_LEVEL, MIN_ZOOM_LEVEL } from '@/services/constants';
import { BookConfig, FIXED_LAYOUT_FORMATS, PageInfo, ViewSettings } from '@/types/book';
import { FoliateView, wrappedFoliateView } from '@/types/view';
import { Insets } from '@/types/misc';
import { useEnv } from '@/context/EnvContext';
import { useThemeStore } from '@/store/themeStore';
import { useReaderStore } from '@/store/readerStore';
import { getBookProgress, setPagePreview } from '@/store/readerProgressStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useCustomFontStore } from '@/store/customFontStore';
import { useParallelViewStore } from '@/store/parallelViewStore';
import { useMouseEvent, useTouchEvent, useOpenMediaEvent } from '../hooks/useIframeEvents';
import { useCapturedTurn, applyPageTurnAttributes } from '../hooks/useCapturedTurn';
import { useBrightnessGesture } from '../hooks/useBrightnessGesture';
import { registerBookmarkPullDoc } from '../utils/bookmarkPullGesture';
import { claimScrolledBook } from '../utils/scrolledSwipe';
import { captureImageRenderStyle, type ImageRenderStyle } from '../utils/imageRenderStyle';
import BookEndPage from './BookEndPage';
import BrightnessOverlay from './BrightnessOverlay';
import { usePagination, viewPagination } from '../hooks/usePagination';
import { useFoliateEvents } from '../hooks/useFoliateEvents';
import { useFormFields } from '../hooks/useFormFields';
import { useProgressSync } from '../hooks/useProgressSync';
import { useABSProgressSync } from '../hooks/useABSProgressSync';
import { useProgressAutoSave } from '../hooks/useProgressAutoSave';
import {
  CHUNKED_SECTION_THRESHOLD,
  clearChapterScreens,
  getMeasuredChapterScreens,
  growChapterScreens,
  harvestLoadedChapterScreens,
  recordChapterScreens,
  snapshotChapterScreens,
} from '@/utils/chapterScreens';
import { useBackgroundTexture } from '@/hooks/useBackgroundTexture';
import { useAutoFocus } from '@/hooks/useAutoFocus';
import { useTranslation } from '@/hooks/useTranslation';
import { useEinkMode } from '@/hooks/useEinkMode';
import { bookOrbitProgressProvider } from '../hooks/bookOrbitProgressProvider';
import { grimmoryProgressProvider } from '../hooks/grimmoryProgressProvider';
import { useKOSync } from '../hooks/useKOSync';
import { useFileSync } from '../hooks/useFileSync';
import {
  addFallbackFonts,
  applyEinkModeAttribute,
  applyOrientationMedia,
  applyViewportUnits,
  applyFixedlayoutStyles,
  applyImageStyle,
  applyMainTextMark,
  applyNamespacedAttributes,
  applyLinkHitArea,
  applyScrollbarStyle,
  applyScrollModeClass,
  applyThemeModeClass,
  applyTranslationStyle,
  getOverlayerBlendMode,
  getOverlayerOpacity,
  getPDFPageColors,
  getStyles,
  getThemeCode,
  ignoreTableCellPercentInsets,
  keepTextAlignment,
  transformStylesheet,
} from '@/utils/style';
import { attachPdfSelection } from '@/utils/pdfSelection';
import { applyScrollableStyle, applyTableTouchScroll } from '@/utils/scrollable';
import { type ClaimSwipe, watchSwipes } from '@/utils/swipePaging';
import { bindInlineEventHandlers } from '@/utils/inlineEventHandlers';
import { classifyAndTagStandaloneDiagrams } from '@/utils/imageClassifier';
import { mountAdditionalFonts, mountCustomFont, mountCustomFonts } from '@/styles/fonts';
import { mountDarkMonochromeFilter, mountWhiteTransparencyFilter } from '@/utils/imageBackground';
import { bindComicPanels } from '@/app/reader/utils/comicPanels';
import {
  bindSplitPages,
  splitWidePage,
  withWidePagesAlone,
} from '@/app/reader/utils/splitWidePages';
import { trimComicMargins } from '@/app/reader/utils/trimComicMargins';
import {
  getPDFPage,
  withCustomPDFCrop,
  withTrimmedPDFMargins,
} from '@/app/reader/utils/trimPDFMargins';
import { layoutWarichu, relayoutWarichu } from '@/utils/warichu';
import { refreshSectionGlosses, whenSelectionClears } from '@/app/reader/utils/wordlensSection';
import { keepScrolledPosition } from '@/app/reader/utils/keepScrolledPosition';
import { getFixedLayoutDocs } from '@/app/reader/utils/fixedLayoutDocs';
import { useVocabularyStore } from '@/store/vocabularyStore';
import { vocabularyLang } from '@/services/vocabulary/entry';
import { initVocabularySync } from '@/services/vocabulary/vocabularySync';
import { getBookDirFromLanguage, getBookDirFromWritingMode } from '@/utils/book';
import { getSectionIndex } from '@/utils/cfi';
import { isFeedBook } from '@/services/rss/feedBookUrl';
import { useUICSS } from '@/hooks/useUICSS';
import {
  handleKeydown,
  handleKeyup,
  handleMousedown,
  handleMouseup,
  handleMousemove,
  handleAuxclick,
  handleClick,
  handleClickCapture,
  handleWheel,
  preventBrowserZoom,
  handleTouchStart,
  handleTouchMove,
  handleTouchEnd,
  handleTouchCancel,
  resolveImageViewerGesture,
  setImageViewerGesture,
} from '../utils/iframeEventHandlers';
import { getCurrentRendererLayout, useDuoPose } from '@/hooks/useDuoPose';
import { getMinColumnRatio } from '@/utils/config';
import { applyRendererLayout } from '@/utils/duo';
import { getLockedPanX } from '../utils/lockedPan';
import { getDirFromUILanguage } from '@/utils/rtl';
import { isTauriAppPlatform } from '@/services/environment';
import { TransformContext } from '@/services/transformers/types';
import { applyVerticalQuotationMarks } from '@/services/transformers/punctuation';
import { readerTransformers, transformContent } from '@/services/transformService';
import { createPageCache } from '@/services/pageCache';
import { createResourceCache } from '@/services/resourceCache';
import {
  getSectionDocumentType,
  normalizeMediaType,
  sanitizeSvg,
} from '@/services/transformers/sanitizer';
import { lockScreenOrientation, setSelectionSuppressed } from '@/utils/bridge';
import { useTextTranslation } from '../hooks/useTextTranslation';
import { useBookCoverAutoSave } from '../hooks/useAutoSaveBookCover';
import { useDiscordPresence } from '@/hooks/useDiscordPresence';
import { isDialogueHighlightActive, manageDialogueHighlight } from '@/utils/dialogueHighlight';
import { getViewInsets } from '@/utils/insets';
import { collectDocumentImages, DocumentImage } from '../utils/documentImages';
import { footerReservesBand } from '../utils/footerBand';
import { showTransientHighlight } from '../utils/transientHighlight';
import { keepPageBg } from '@/utils/aheadMask';
import { handleA11yNavigation } from '@/utils/a11y';
import { isCJKLang } from '@/utils/lang';
import { getLocale } from '@/utils/misc';
import { isMetered } from '@/utils/network';
import { eventDispatcher } from '@/utils/event';
import { releaseScreen } from '@/utils/holdScreen';
import { isFontType } from '@/utils/font';
import { getScrollGapAttr } from '@/utils/webtoon';
import { observeDynamicResources } from '@/utils/dynamicResources';
import { setCoverSpread } from '@/utils/spread';
import { useMiddleClickAutoscroll } from '../hooks/useMiddleClickAutoscroll';
import { useAutoScroll } from '../hooks/useAutoScroll';
import { useAutoScrollSpeedGesture } from '../hooks/useAutoScrollSpeedGesture';
import { useOcrSession } from '../hooks/useOcrSession';
import type { OcrPageCache } from '../services/ocr/ocrSession';
import { useOcrProgress } from '../hooks/useOcrProgress';
import { prioritizeCurrentDocument } from '../utils/ocrDocumentPriority';
import { ParagraphControl } from './paragraph';
import AutoscrollIndicator from './AutoscrollIndicator';
import AutoScrollControl from './AutoScrollControl';
import AutoScrollSpeedOverlay from './AutoScrollSpeedOverlay';
import Spinner from '@/components/Spinner';
import KOSyncConflictResolver from './KOSyncResolver';
import ImageViewer from './ImageViewer';
import type { PinnedImageData } from './PinnedImage';
import ImageContextMenu from './ImageContextMenu';
import TableViewer from './TableViewer';
import ExternalLinkConfirm from './ExternalLinkConfirm';
import { getTTSMiniPlayerClearance } from '../utils/ttsMiniPlayerPosition';

declare global {
  interface Window {
    eval(script: string): void;
  }
}

// The reading area is the foliate-view box: the sidebars overlay it, and the
// section iframes inside it are sized to their content.
const isLandscapeBox = (el: Element) => {
  const { width, height } = el.getBoundingClientRect();
  return width > height;
};

// The hooks that follow the reading position (progress sync and save, KOSync, file sync, the
// translation of the shown page) subscribe to the progress, which every page turn writes. Here they
// re-render on a turn without the viewer and everything it holds.
const PositionFollowers: React.FC<{
  bookKey: string;
  viewRef: React.RefObject<FoliateView | null>;
}> = ({ bookKey, viewRef }) => {
  useProgressSync(bookKey);
  useABSProgressSync(bookKey);
  useProgressAutoSave(bookKey);
  const syncs = [
    useKOSync(bookKey),
    useKOSync(bookKey, bookOrbitProgressProvider),
    useKOSync(bookKey, grimmoryProgressProvider),
  ];
  useFileSync(bookKey);
  useTextTranslation(bookKey, viewRef.current);

  return syncs.map((sync, i) =>
    sync.syncState === 'conflict' && sync.conflictDetails ? (
      <KOSyncConflictResolver
        key={i}
        details={sync.conflictDetails}
        onResolveWithLocal={sync.resolveWithLocal}
        onResolveWithRemote={sync.resolveWithRemote}
        onClose={sync.resolveWithLocal}
      />
    ) : null,
  );
};

// Foliate rounds a location down, so the book's last page reads total / total.
const pageInfoAt = ({ current, next, total }: PageInfo, atLastPage: boolean): PageInfo => ({
  current: atLastPage && total > 0 ? total - 1 : current,
  next,
  total,
});

const FoliateViewer: React.FC<{
  bookKey: string;
  bookDoc: BookDoc;
  ocrPages?: OcrPageCache;
  config: BookConfig;
  gridInsets: Insets;
  contentInsets: Insets;
  onPinImage?: (image: PinnedImageData) => void;
}> = ({ bookKey, bookDoc, ocrPages, config, gridInsets, contentInsets: insets, onPinImage }) => {
  const _ = useTranslation();
  const searchParams = useSearchParams();
  const { appService, envConfig } = useEnv();
  const { themeCode, isDarkMode, isIPhoneDuo, duoFold, safeAreaInsets, statusBarHiddenInsets } =
    useThemeStore();
  const duoPose = useDuoPose();
  const { settings } = useSettingsStore();
  const {
    fonts,
    folderFonts,
    loadFont,
    loadFolderFonts,
    loadUsedFonts,
    letGoOfUnusedFonts,
    loadCustomFonts,
    getLoadedFonts,
    getAvailableFonts,
  } = useCustomFontStore();
  // Per-field selectors — see store/readerProgressStore.ts header for the
  // "destructure-subscribes-the-whole-store" rationale.
  const getView = useReaderStore((s) => s.getView);
  const setFoliateView = useReaderStore((s) => s.setView);
  const setViewInited = useReaderStore((s) => s.setViewInited);
  const setProgress = useReaderStore((s) => s.setProgress);
  const setPreviewMode = useReaderStore((s) => s.setPreviewMode);
  const getViewState = useReaderStore((s) => s.getViewState);
  const getProgress = useReaderStore((s) => s.getProgress);
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  const setViewSettings = useReaderStore((s) => s.setViewSettings);
  const ocrEnabled = useReaderStore((s) => s.viewStates[bookKey]?.ocrEnabled ?? false);
  const ocrEnabledRef = useRef(ocrEnabled);
  ocrEnabledRef.current = ocrEnabled;
  const ocrLanguage = useReaderStore((s) => s.viewStates[bookKey]?.ocrLanguage ?? '');
  const getParallels = useParallelViewStore((s) => s.getParallels);
  const getSectionOffset = useParallelViewStore((s) => s.getSectionOffset);
  const getBookData = useBookDataStore((s) => s.getBookData);
  const getConfig = useBookDataStore((s) => s.getConfig);
  const setConfig = useBookDataStore((s) => s.setConfig);
  const { applyBackgroundTexture } = useBackgroundTexture();
  const { applyEinkMode } = useEinkMode();
  const bookData = getBookData(bookKey);
  const bookFormat = bookData?.book?.format;
  const viewState = getViewState(bookKey);
  const viewSettings = getViewSettings(bookKey);
  // PDF theme colors reach the canvas through CanvasRenderingContext2D.filter,
  // which WebKit lacks, so a setting synced from another device can't apply here.
  const getPageViewSettings = (vs: ViewSettings): ViewSettings =>
    appService?.supportsCanvasContext2DFilter ? vs : { ...vs, applyThemeToPDF: false };

  const viewRef = useRef<FoliateView | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const doubleClickDisabled = useRef(!!viewSettings?.disableDoubleClick);
  const [toastMessage, setToastMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const [navigating, setNavigating] = useState(false);
  const navSpinnerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const librarySearchHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ocrProgress = useOcrProgress(ocrEnabled, ocrLanguage);
  const onOcrPageShown = ocrProgress.onPageShown;
  const ocrErrorPageRef = useRef<number | null>(null);
  const [scrollMargins, setScrollMargins] = useState({ top: 0, bottom: 0 });
  const docLoaded = useRef(false);
  const getOnDeviceTextDocuments = useCallback(() => {
    const renderer = viewRef.current?.renderer;
    if (!renderer) return [];
    return prioritizeCurrentDocument(renderer);
  }, []);

  // Commits the relocation an Auto Scroll wipe held back (see commitRelocate).
  const wipeCommitRef = useRef<(() => void) | null>(null);
  const autoScroll = useAutoScroll(bookKey, viewRef, wipeCommitRef);
  const { registerSpeedListeners, overlayVisible: speedOverlayVisible } =
    useAutoScrollSpeedGesture(autoScroll);
  // The page copy of an Auto Scroll wipe takes the page's touches while up.
  const { registerBrightnessListeners, overlayVisible, overlayLevel } = useBrightnessGesture(
    bookKey,
    autoScroll.wipeCopyRef,
  );

  const processOcrDocument = useOcrSession({
    ocrPages,
    enabled: (bookFormat === 'CBZ' || bookFormat === 'PDF') && ocrEnabled,
    language: ocrLanguage || bookDoc.metadata.language,
    mangaFallback: bookFormat === 'CBZ' || (bookFormat === 'PDF' && bookDoc.dir === 'rtl'),
    mangaMode: bookFormat === 'CBZ',
    pageCount: bookDoc.sections?.length,
    renderPdfPage: bookFormat === 'PDF' ? bookDoc.getPageThumbnail : undefined,
    getDocuments: getOnDeviceTextDocuments,
    onProgress: ocrProgress.onProgress,
    onError: (error, pageIndex) => {
      console.error(`Failed to recognize text on page ${pageIndex}`, error);
      if (
        ocrErrorPageRef.current === pageIndex ||
        (pageIndex >= 0 && getOnDeviceTextDocuments()[0]?.index !== pageIndex)
      ) {
        return;
      }
      ocrErrorPageRef.current = pageIndex;
      ocrProgress.dismiss();
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message:
          pageIndex >= 0
            ? _('Text recognition failed on page {{page}}', { page: pageIndex + 1 })
            : _('Text recognition failed'),
        timeout: 5000,
      });
    },
    onPageRecognized: ocrProgress.dismiss,
  });

  useEffect(() => {
    ocrErrorPageRef.current = null;
  }, [ocrEnabled, ocrLanguage]);

  useAutoFocus<HTMLDivElement>({ ref: containerRef });

  useDiscordPresence(
    bookData?.book || null,
    !!viewState?.isPrimary,
    settings.discordRichPresenceEnabled,
  );

  useEffect(() => {
    const timer = setTimeout(() => setToastMessage(''), 2000);
    return () => clearTimeout(timer);
  }, [toastMessage]);

  useUICSS(bookKey);
  useBookCoverAutoSave(bookKey);

  // Coalesce setProgress writes within a single animation frame.
  //
  // Why: foliate fires `relocate` multiple times during a swipe burst
  // (one per snap step / intermediate stabilize). Each call ends up in
  // `setProgress`, which writes to readerProgressStore + bookDataStore.
  // Even after we split progress into its own store, running the writes
  // back-to-back on the same frame is still wasted work — only the
  // last detail in the burst is what the user sees on screen.
  //
  // Earlier this used requestIdleCallback to defer the commit further,
  // but profiling on Android showed Fire Idle Callback ballooning to
  // 2.0+ seconds of total time per ~28 s session: rIC backed up under
  // sustained pressure and dumped the whole queue into the post-swipe
  // pause, producing exactly the "feels sluggish right after I let go"
  // jank we were trying to fix. rAF runs once per frame, gets scheduled
  // by the browser's normal vsync loop, and doesn't accumulate when
  // the page is busy — which is the behaviour we want here.
  const pendingRelocateRef = useRef<CustomEvent | null>(null);
  // A linked book's move an Auto Scroll wipe held back (see docRelocateHandler).
  const heldParallelRelocateRef = useRef<{ index: number; fraction: number } | null>(null);
  const relocateRafRef = useRef<number | null>(null);
  const relocateTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSampledSpineRef = useRef<number | null>(null);
  const appliedLayoutSignatureRef = useRef('');
  const cancelRelocateScheduled = useCallback(() => {
    if (relocateTimeoutRef.current != null) {
      clearTimeout(relocateTimeoutRef.current);
      relocateTimeoutRef.current = null;
    }
    const id = relocateRafRef.current;
    if (id == null) return;
    relocateRafRef.current = null;
    cancelAnimationFrame(id);
  }, []);
  const sampleChapterScreens = useCallback(
    (sampledSpine: number | undefined) => {
      // Sample the section's measured spread count as it becomes primary: the
      // session map calibrates the book-level page pair (chapterScreens.ts).
      // Chunked sections report chunk-local counts, so they stay byte-estimated.
      // getBookData is re-read here, not captured: this callback is memoized
      // without bookData, and the book document loads after the first render.
      const spineChanged = sampledSpine != null && sampledSpine !== lastSampledSpineRef.current;
      if (spineChanged) {
        lastSampledSpineRef.current = sampledSpine;
        const sectionSize = getBookData(bookKey)?.bookDoc?.sections?.[sampledSpine]?.size;
        if (
          (sectionSize ?? 0) <= CHUNKED_SECTION_THRESHOLD &&
          !getMeasuredChapterScreens(bookKey)?.has(sampledSpine)
        ) {
          const measuredPages = viewRef.current?.renderer?.pages;
          if (measuredPages && measuredPages > 0) {
            recordChapterScreens(bookKey, sampledSpine, measuredPages);
          }
        }
      }
      // Harvest every loaded section's measured count (primary, preloaded
      // neighbors, rendered chunks): with readest/foliate-js#133 the whole
      // preloaded window is exact, not just the current chapter. No-op on
      // foliate builds without the exposed contentPages. contentPages counts
      // columns; the paginator exposes its real column count as a public
      // property, so convert per section to spreads with ceil for the partial
      // final screen. Deriving the ratio from renderer.pages instead would be
      // wrong — that getter rounds, so e.g. 3 columns / 2 per screen reads 1.5.
      const loadedContents = viewRef.current?.renderer?.getContents?.();
      const columnCount = viewRef.current?.renderer?.columnCount ?? 0;
      if (loadedContents?.length && columnCount > 0) {
        // Chunked sections stay out of the harvest: getContents() lists one
        // entry per rendered chunk, so a spine sum is only a partial count that
        // grows as later chunks render - freezing it as the chapter's measured
        // weight would understate it. They keep the byte estimate (the primary
        // item above still contributes its column ratio even when chunked).
        const sectionSizes = getBookData(bookKey)?.bookDoc?.sections;
        harvestLoadedChapterScreens(
          bookKey,
          loadedContents
            .filter(
              (c) =>
                (c.index == null ? 0 : (sectionSizes?.[c.index]?.size ?? 0)) <=
                CHUNKED_SECTION_THRESHOLD,
            )
            .map((c) => ({
              index: c.index,
              contentPages: Math.ceil((c.contentPages ?? 0) / columnCount),
            })),
        );
      }
      if (spineChanged) {
        // Freeze the readout weights at chapter entry: the snapshot adopts this
        // chapter's fresh measurement plus everything harvested since the last
        // entry, so estimate corrections land at chapter boundaries - never
        // mid-chapter, where they would break the one-page-per-turn cadence.
        snapshotChapterScreens(bookKey);
      }
      const page = viewRef.current?.renderer?.page;
      if (sampledSpine != null && page != null) growChapterScreens(bookKey, sampledSpine, page);
    },
    [bookKey],
  );
  const { isWipeAhead } = autoScroll;
  const commitRelocate = useCallback(() => {
    cancelRelocateScheduled();
    // An Auto Scroll wipe turns to the next page while the reader is still on
    // the page above it (#7575). That page is held back, also on close, until
    // the wipe brings it in, or is replaced when the wipe turns back.
    if (isWipeAhead()) return;
    const event = pendingRelocateRef.current;
    pendingRelocateRef.current = null;
    if (!event) return;
    const detail = event.detail;
    if (ocrEnabledRef.current) {
      const current = getOnDeviceTextDocuments()[0];
      if (current?.doc && typeof current.index === 'number') {
        onOcrPageShown(current.index);
        void processOcrDocument(current.doc, current.index);
      }
    }
    const atLastPage = viewRef.current?.renderer.atLastPage || false;
    const pageInfo = pageInfoAt(detail.location, atLastPage);
    setProgress(
      bookKey,
      detail.cfi,
      detail.tocItem,
      detail.pageItem,
      detail.section,
      pageInfo,
      detail.time,
      detail.range,
      detail.fraction,
    );
    // Only the primary view keeps its pan, as only it keeps its location.
    const panX = getViewState(bookKey)?.isPrimary
      ? getLockedPanX(viewRef.current, getViewSettings(bookKey))
      : undefined;
    if (panX !== undefined && panX !== getConfig(bookKey)?.panX) setConfig(bookKey, { panX });
    // Stable page numbers (the default) keep the byte-grid pair and need no
    // measurements; only the screen-counted readout samples chapters.
    if (getViewSettings(bookKey)?.stablePageNumbers !== false) return;
    sampleChapterScreens(detail.section?.current);
  }, [
    bookKey,
    getOnDeviceTextDocuments,
    onOcrPageShown,
    processOcrDocument,
    setProgress,
    cancelRelocateScheduled,
    isWipeAhead,
    sampleChapterScreens,
  ]);

  const progressRelocateHandler = (event: Event) => {
    // Foliate can emit a late relocation after close() clears its progress
    // resolver. Keep any valid pending position instead of replacing it.
    if (!(event as CustomEvent).detail.location) return;

    // Always stash the latest detail; if another rAF is already pending
    // it'll pick this up and the intermediate states are skipped.
    pendingRelocateRef.current = event as CustomEvent;
    // requestAnimationFrame is paused while the WebView is backgrounded, so the
    // rAF-coalesced commit below would never run during background TTS - which
    // freezes book.progress (and readerProgressStore, and the home-screen
    // widget that reads them). Commit synchronously when hidden so progress
    // stays current. The page-follow relocate still fires; only the commit was
    // being deferred.
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      commitRelocate();
      return;
    }
    if (relocateRafRef.current != null) return;
    relocateRafRef.current = requestAnimationFrame(commitRelocate);
    // A CarPlay-only WebView can report "visible" without a phone scene
    // driving animation frames. TTS still needs its reading position.
    relocateTimeoutRef.current = setTimeout(commitRelocate, 100);
  };

  // A native page turn paints the next or previous page under its cover to
  // capture it, header and footer included (#8068). Foliate names that page,
  // then null once the reading position is back on screen.
  const pagePreviewHandler = (event: Event) => {
    const detail = (event as CustomEvent).detail;
    const progress = getBookProgress(bookKey);
    if (!detail?.location || !progress) {
      setPagePreview(bookKey, null);
      return;
    }
    const pageinfo = pageInfoAt(detail.location, detail.atEnd);
    // What setProgress would store for a relocation to that page.
    setPagePreview(bookKey, {
      progress: {
        ...progress,
        location: detail.cfi,
        sectionHref: detail.tocItem?.href,
        sectionLabel: detail.tocItem?.label,
        pageItem: detail.pageItem,
        section: detail.section,
        pageinfo,
        timeinfo: detail.time,
        fraction: detail.fraction,
        index: detail.section.current,
        range: detail.range,
        page: pageinfo.current + 1,
      },
      page: detail.page,
      pages: detail.pages,
      atEnd: detail.atEnd,
    });
  };

  useEffect(() => {
    // On unmount: flush any pending commit synchronously before tearing
    // down — otherwise the last page-turn before the user closes the
    // book could be lost. Then cancel the scheduled handle to be safe
    // against double-fire.
    return () => {
      if (pendingRelocateRef.current) {
        try {
          commitRelocate();
        } catch {
          // Tearing down — last-effort save shouldn't crash the unmount
        }
      }
      cancelRelocateScheduled();
      pendingRelocateRef.current = null;
      // A wipe ending after close must not move linked books to the page it
      // held back, which was never reached.
      heldParallelRelocateRef.current = null;
      // The sampled screen counts describe one open's layout; a reopen starts
      // a fresh map so settings or viewport changes can never leak stale
      // weights across sessions.
      clearChapterScreens(bookKey);
    };
  }, [bookKey, cancelRelocateScheduled, commitRelocate]);

  // A style change re-renders every loaded view (paginator render()), so the
  // sampled screen counts describe a layout that no longer exists: drop them.
  // The next relocate re-harvests everything loaded in the new layout and the
  // pair re-calibrates to it - page numbers must change when the font does.
  // Dropping the measurements must also drop the entry marker: otherwise the
  // next relocate in the same chapter would skip the re-sample and the
  // re-snapshot, and the readout would compute from the jittering live map -
  // exactly what the entry snapshot exists to prevent.
  const invalidateChapterScreens = useCallback(() => {
    clearChapterScreens(bookKey);
    lastSampledSpineRef.current = null;
  }, [bookKey]);
  // Keyed on the serialized view settings plus the loaded-font list: any
  // setting change re-renders every loaded view (paginator render()) and
  // invalidates every measured count, so drop them wholesale — including
  // settings added later, without enumerating layout-relevant fields.
  // Non-layout settings trigger a harmless re-harvest of the same values.
  // A custom font finishing its async load re-layouts too (fontReady ->
  // expand()) without touching the settings value, so the loaded fonts are
  // part of the key.
  const settingsFingerprint = viewSettings
    ? JSON.stringify(viewSettings) + '|' + JSON.stringify(getLoadedFonts())
    : '';
  const stablePageNumbers = viewSettings?.stablePageNumbers;
  useEffect(() => {
    invalidateChapterScreens();
    // With Stable Page Numbers off the readouts and jumps read these counts.
    // A setting that lays nothing out again (turning this one off, too) has
    // no relocate to measure them, so measure what is loaded now, or the
    // readouts keep the old numbers until the next page turn (#7445). The
    // entry marker stays dropped: a setting that does lay the book out again
    // relocates in this chapter afterwards and re-takes the snapshot.
    if (stablePageNumbers !== false) return;
    sampleChapterScreens(viewRef.current?.renderer?.primaryIndex);
    lastSampledSpineRef.current = null;
  }, [
    bookKey,
    invalidateChapterScreens,
    settingsFingerprint,
    stablePageNumbers,
    sampleChapterScreens,
  ]);

  // Same for container resizes (window, sidebar, orientation): the paginator
  // re-renders on resize, invalidating every measured count. The view element
  // appears asynchronously, so attach through a rAF retry.
  useEffect(() => {
    let observer: ResizeObserver | undefined;
    let raf = 0;
    const attach = () => {
      // jsdom (unit tests) has no ResizeObserver; without it the calibration
      // simply keeps stale counts, which tests that never resize are fine with.
      if (typeof ResizeObserver === 'undefined') return;
      const el = viewRef.current;
      if (el) {
        // The same resize can turn the reading area, which the book's
        // `(orientation: ...)` rules follow (see applyOrientationMedia), and
        // changes what the book's vw/vh lengths resolve to.
        let landscape = isLandscapeBox(el);
        observer = new ResizeObserver(([entry]) => {
          invalidateChapterScreens();
          if (entry && !getBookData(bookKey)?.isFixedLayout) {
            const { width, height } = entry.contentRect;
            for (const { doc } of el.renderer.getContents()) {
              const vertical = !!doc.body && getDirection(doc).vertical;
              applyViewportUnits(doc, width, height, vertical);
            }
          }
          if (isLandscapeBox(el) === landscape) return;
          landscape = !landscape;
          for (const { doc } of el.renderer.getContents()) applyOrientationMedia(doc, landscape);
        });
        observer.observe(el);
        return;
      }
      raf = requestAnimationFrame(attach);
    };
    attach();
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
    };
  }, [bookKey, invalidateChapterScreens]);

  const getDocTransformHandler = ({ width, height }: { width: number; height: number }) => {
    return (event: Event) => {
      const { detail } = event as CustomEvent;
      detail.data = Promise.resolve(detail.data)
        .then((data) => {
          const viewSettings = getViewSettings(bookKey);
          const bookData = getBookData(bookKey);
          const section = bookData?.bookDoc?.sections?.find((s) => s.id === detail.name);
          const type = normalizeMediaType(detail.type);
          // the loader reads the type after the data resolves
          detail.type = section ? getSectionDocumentType(type) : type;
          if (viewSettings && detail.type === 'text/css') {
            const { vertical } = viewSettings;
            const isFixedLayout = bookData?.isFixedLayout;
            const css = transformStylesheet(data, width, height, vertical, isFixedLayout);
            return isFixedLayout ? css : addFallbackFonts(css, viewSettings);
          }
          if (detail.type === 'image/svg+xml' && !viewSettings?.allowScript) {
            return sanitizeSvg(data);
          }
          const isHtml = detail.type === 'application/xhtml+xml' || detail.type === 'text/html';
          if (viewSettings && bookData && isHtml) {
            const ctx: TransformContext = {
              bookKey,
              viewSettings,
              width,
              height,
              isFixedLayout: bookData.isFixedLayout,
              primaryLanguage: bookData.book?.primaryLanguage,
              userLocale: getLocale(),
              content: data,
              sectionHref: detail.name,
              sectionCfi: section?.cfi,
              transformers: readerTransformers,
            };
            return Promise.resolve(transformContent(ctx));
          }
          return data;
        })
        .catch((e) => {
          console.error(new Error(`Failed to load ${detail.name}`, { cause: e }));
          return '';
        });
    };
  };

  const skipToReadingPosition = useCallback(() => {
    const view = getView(bookKey);
    const progress = getProgress(bookKey);
    if (view && progress) {
      view.renderer.scrollToAnchor?.(progress.range);
    }
  }, [getView, getProgress, bookKey]);

  const skipToNextSection = useCallback(() => {
    const view = getView(bookKey);
    const viewSettings = getViewSettings(bookKey);
    viewPagination(view, viewSettings, 'down', 'section');
  }, [bookKey]);

  const claimSwipe: ClaimSwipe = (target, dx, dy) =>
    claimScrolledBook(viewRef.current, getViewSettings(bookKey), target, dx, dy);
  const docLoadHandler = (event: Event) => {
    docLoaded.current = true;
    if (bookDoc.rendition?.layout === 'pre-paginated') {
      setLoading(false); // Fixed layout doesn't emit 'stabilized' event
    }
    const detail = (event as CustomEvent).detail;
    console.log('doc index loaded:', detail.index);
    if (detail.doc) {
      // Repair the parsed DOM before anything reads it: the renderer and the
      // fix-ups below both resolve styles off this document.
      applyNamespacedAttributes(detail.doc);
      applyLinkHitArea(detail.doc);
      const renderer = viewRef.current?.renderer;
      const writingDir = renderer?.setStyles && getDirection(detail.doc);
      const viewSettings = getViewSettings(bookKey)!;
      const bookData = getBookData(bookKey)!;

      const newVertical =
        writingDir?.vertical || viewSettings.writingMode.includes('vertical') || false;
      // Fixed-layout books carry no writing mode; their direction may come
      // from the document itself (PDF ViewerPreferences /Direction /R2L). The
      // UI language is the last resort, for a book that says nothing at all:
      // a book that names its language (an English book) is not paged RTL.
      const uiRtl = !bookDoc.metadata?.language?.length && getDirFromUILanguage() === 'rtl';
      const documentRtl = writingDir?.rtl || uiRtl;
      const newRtl = getPageProgressionRTL(viewSettings.writingMode, bookDoc.dir, documentRtl);
      // Continuous scrolling keeps the neighbouring sections mounted, and they
      // finish loading *after* the one being read. A horizontal front matter
      // landing last therefore used to rewrite a vertical book's writing mode
      // to horizontal, and persist it: page turns, the scrollbar, the reading
      // ruler and every overlay then disagreed with the text on screen (the
      // footnote popup sized its box along the wrong axis for exactly this
      // reason). Only the section the reader is actually on speaks for the
      // book; a neighbour keeps its own direction locally, which is all the
      // scrollbar position below needs from it.
      const primaryDoc = renderer
        ?.getContents?.()
        .find((content) => content.index === renderer?.primaryIndex)?.doc;
      const speaksForBook = !primaryDoc || primaryDoc === detail.doc;
      if (speaksForBook && (viewSettings.vertical !== newVertical || viewSettings.rtl !== newRtl)) {
        const turned = viewSettings.vertical !== newVertical;
        viewSettings.vertical = newVertical;
        viewSettings.rtl = newRtl;
        setViewSettings(bookKey, { ...viewSettings });
        // The renderer styled this section for the other direction (#9436).
        if (turned) renderer?.setStyles?.(getStyles(viewSettings, undefined, getLoadedFonts()));
      }

      if (!bookData?.isFixedLayout) {
        if (newVertical && viewSettings.replaceQuotationMarks) {
          applyVerticalQuotationMarks(detail.doc, {
            primaryLanguage: bookData.book?.primaryLanguage,
            userLocale: getLocale(),
          });
        }
        const view = viewRef.current;
        if (view) applyViewportUnits(detail.doc, view.clientWidth, view.clientHeight, newVertical);
        mountAdditionalFonts(detail.doc, isCJKLang(bookData.book?.primaryLanguage), viewSettings);
      }

      getLoadedFonts().forEach((font) => {
        mountCustomFont(detail.doc, font);
      });
      void loadUsedFonts(envConfig, viewSettings, detail.doc);

      if (bookDoc.rendition?.layout === 'pre-paginated') {
        const format = bookData.book?.format;
        if (renderer && (format === 'CBZ' || format === 'PDF')) {
          const crop =
            format === 'PDF'
              ? getPDFPage(detail.doc)?.crop
              : viewSettings.trimComicMargins
                ? trimComicMargins(detail.doc, bookDoc, renderer, detail.index)
                : undefined;
          if (viewSettings.splitWidePages) {
            splitWidePage(detail.doc, bookDoc, renderer, detail.index, crop);
          }
        }
        const pageSettings = getPageViewSettings(viewSettings);
        applyFixedlayoutStyles(detail.doc, pageSettings, undefined, bookData.book?.format);
        if (bookData.book?.format === 'CBZ' || bookData.book?.format === 'PDF') {
          void processOcrDocument(detail.doc, detail.index);
        }
        if (bookData.book?.format === 'PDF' && renderer) {
          // foliate-js fixed-layout reads `this.#pageColors.background` directly
          // when re-rendering; pass `{}` rather than `undefined` to clear (#8137).
          renderer.pageColors = getPDFPageColors(pageSettings, getThemeCode()) ?? {};
        }
        if (bookData.book?.format === 'PDF') attachPdfSelection(detail.doc);
      }

      mountWhiteTransparencyFilter(detail.doc);
      mountDarkMonochromeFilter(detail.doc, getThemeCode().fg);
      applyImageStyle(detail.doc, useThemeStore.getState().isDarkMode, bookData?.isFixedLayout);
      applyMainTextMark(detail.doc);
      applyScrollableStyle(detail.doc);
      applyTableTouchScroll(detail.doc);
      // Read the theme live: `useFoliateEvents` binds this handler once, so the
      // closed-over `isDarkMode` is the theme the reader mounted in.
      applyThemeModeClass(detail.doc, useThemeStore.getState().isDarkMode);
      applyScrollModeClass(detail.doc, viewSettings.scrolled || false);
      applyEinkModeAttribute(detail.doc, viewSettings.isEink || false);
      if (viewRef.current) applyOrientationMedia(detail.doc, isLandscapeBox(viewRef.current));
      if (!bookData?.isFixedLayout) ignoreTableCellPercentInsets(detail.doc);
      applyScrollbarStyle(document, viewSettings.hideScrollbar || false);
      keepTextAlignment(detail.doc);
      handleA11yNavigation(viewRef.current, detail.doc, {
        skipToLastPosCallback: skipToReadingPosition,
        skipToLastPosLabel: _('Skip to last reading position'),
        skipToNextSectionCallback: skipToNextSection,
        skipToNextSectionLabel: _('End of this section. Continue to the next.'),
      });

      if (viewSettings.allowScript) {
        // Book scripts may add media, or a background image, with a path
        // relative to the section long after foliate's load-time URL rewrite.
        const section = bookDoc.sections?.[detail.index];
        if (section?.loadHref) observeDynamicResources(detail.doc, section.loadHref);
      }

      // Inline scripts and event handlers in tauri platforms are not executed by default
      if (viewSettings.allowScript && isTauriAppPlatform()) {
        evalInlineScripts(detail.doc);
      }
      // After what those scripts do in a promise, before the paginator takes the color.
      queueMicrotask(() => keepPageBg(detail.doc));

      // only call on load if we have highlighting turned on.
      if (viewSettings.codeHighlighting) {
        // highlight.js loads with the first section that highlights code
        void import('@/utils/highlightjs').then(({ manageSyntaxHighlighting }) =>
          manageSyntaxHighlighting(detail.doc, viewSettings),
        );
      }

      if (isDialogueHighlightActive(viewSettings)) {
        manageDialogueHighlight(detail.doc, viewSettings);
      }

      setTimeout(() => {
        const sectionIndex = detail.index;
        // Read here, not captured: a sync can have deleted some since the book opened.
        const booknotes = getBookData(bookKey)?.config?.booknotes || [];
        booknotes
          .filter(
            (item) =>
              !item.deletedAt &&
              item.type === 'annotation' &&
              item.style &&
              getSectionIndex(bookDoc, item.cfi) === sectionIndex,
          )
          .map((annotation) => {
            try {
              viewRef.current?.addAnnotation(annotation);
            } catch (err) {
              console.warn('Failed to add annotation', { annotation, error: err });
            }
          });
      }, 100);

      if (!detail.doc.isEventListenersAdded) {
        // listened events in iframes are posted to the main window
        // and then used by useMouseEvent and useTouchEvent
        // and more gesture events can be detected in the iframeEventHandlers
        detail.doc.isEventListenersAdded = true;
        detail.doc.addEventListener('keydown', handleKeydown.bind(null, bookKey));
        detail.doc.addEventListener('keyup', handleKeyup.bind(null, bookKey));
        detail.doc.addEventListener('mousedown', handleMousedown.bind(null, bookKey));
        detail.doc.addEventListener('mouseup', handleMouseup.bind(null, bookKey));
        detail.doc.addEventListener('mousemove', handleMousemove.bind(null, bookKey));
        detail.doc.addEventListener('auxclick', handleAuxclick.bind(null, bookKey));
        detail.doc.addEventListener(
          'click',
          (event: MouseEvent) => handleClickCapture(bookKey, event, !!bookData?.isFixedLayout),
          { capture: true },
        );
        detail.doc.addEventListener(
          'click',
          handleClick.bind(
            null,
            bookKey,
            doubleClickDisabled,
            !!bookData?.isFixedLayout,
            bookData?.book?.format === 'CBZ',
          ),
        );
        detail.doc.addEventListener('wheel', handleWheel.bind(null, bookKey));
        if (bookData?.isFixedLayout) {
          detail.doc.addEventListener('wheel', preventBrowserZoom, { passive: false });
        }
        detail.doc.addEventListener('touchstart', handleTouchStart.bind(null, bookKey));
        detail.doc.addEventListener('touchmove', handleTouchMove.bind(null, bookKey), {
          passive: false,
        });
        detail.doc.addEventListener('touchend', handleTouchEnd.bind(null, bookKey), {
          passive: false,
        });
        detail.doc.addEventListener('touchcancel', handleTouchCancel.bind(null, bookKey));
        if (detail.doc.defaultView) watchSwipes(detail.doc.defaultView, claimSwipe);
        registerBrightnessListeners(detail.doc);
        registerSpeedListeners(detail.doc);
        registerBookmarkPullDoc(bookKey, detail.doc);
      }
    }
  };

  const pdfPageRenderedHandler = (event: Event) => {
    if (bookFormat !== 'PDF') return;
    const { doc, index } = (event as CustomEvent<{ doc?: Document; index?: number }>).detail;
    if (doc && typeof index === 'number') void processOcrDocument(doc, index);
  };

  const evalInlineScripts = (doc: Document) => {
    if (doc.defaultView && doc.defaultView.frameElement) {
      const iframe = doc.defaultView.frameElement as HTMLIFrameElement;
      const scripts = doc.querySelectorAll('script:not([src])');
      scripts.forEach((script, index) => {
        const scriptContent = script.textContent || script.innerHTML;
        try {
          console.warn('Evaluating inline scripts in iframe');
          iframe.contentWindow?.eval(scriptContent);
        } catch (error) {
          console.error(`Error executing iframe script ${index + 1}:`, error);
        }
      });
      bindInlineEventHandlers(doc);
    }
  };

  // Build the Word Lens refresh context: gate silent auto-download on the global
  // toggle AND a best-effort metered-connection check, and show a single
  // "Downloading…" toast on the first progress tick (the per-percent progress
  // lives in the Word Lens settings panel). `wordLensToastShownRef` de-dupes the
  // toast across the multiple section docs a refresh pass touches.
  const wordLensToastShownRef = useRef(false);
  // Re-render hints when this language's Learning / Mastered marks change, not
  // on every lookup the vocabulary records.
  const vocabularyMarksSignature = useVocabularyStore((s) => {
    if (!viewSettings?.wordLensEnabled) return;
    const { learning, mastered } = s.getLearningAndMastered(
      vocabularyLang(getBookData(bookKey)?.book?.primaryLanguage),
    );
    return JSON.stringify([[...learning], [...mastered]]);
  });
  useEffect(() => {
    if (!appService) return;
    void useVocabularyStore
      .getState()
      .load(appService)
      .then(() => initVocabularySync());
  }, [appService]);
  const buildWordLensCtx = (settings: ViewSettings, bookLang?: string | null) => {
    // Read the live setting (not the first-render `settings` snapshot closed over
    // by the empty-deps `stabilizedHandler`) so toggling Auto-download mid-session
    // takes effect on the next section refresh.
    const liveSettings = useSettingsStore.getState().settings;
    const allowDownload =
      (liveSettings.globalReadSettings.wordLensAutoDownload ?? true) && !isMetered();
    return {
      appService: appService!,
      bookLang,
      appLang: getLocale(),
      allowDownload,
      vocabulary: settings.wordLensEnabled
        ? useVocabularyStore.getState().getLearningAndMastered(vocabularyLang(bookLang))
        : undefined,
      onGlossesChanged: () => eventDispatcher.dispatch('wordlens-glosses-changed', { bookKey }),
      keepPosition: (doc: Document, change: () => void) => {
        const renderer = viewRef.current?.renderer;
        if (renderer) keepScrolledPosition(renderer, doc, change);
        else change();
      },
      onProgress: () => {
        if (wordLensToastShownRef.current) return;
        wordLensToastShownRef.current = true;
        eventDispatcher.dispatch('toast', {
          type: 'info',
          message: _('Downloading Word Lens data…'),
        });
      },
    };
  };

  const navigateStartHandler = useCallback(() => {
    if (navSpinnerTimerRef.current) clearTimeout(navSpinnerTimerRef.current);
    // Delay so instant same-section jumps don't flash the spinner.
    navSpinnerTimerRef.current = setTimeout(() => setNavigating(true), 200);
  }, []);

  const navigateEndHandler = useCallback(() => {
    if (navSpinnerTimerRef.current) {
      clearTimeout(navSpinnerTimerRef.current);
      navSpinnerTimerRef.current = null;
    }
    setNavigating(false);
  }, []);

  const stabilizedHandler = useCallback(() => {
    setLoading(false);
    // Layout/relayout warichu after paginator has set column-width via columnize()
    const contents = viewRef.current?.renderer?.getContents?.() || [];
    const vs = getViewSettings(bookKey);
    const bookLang = getBookData(bookKey)?.book?.primaryLanguage;
    // Fixed-layout (pre-paginated) books have no reflow room; injecting ruby
    // would overflow their fixed boxes, so skip Word Lens glosses there.
    const isFixedLayout = bookDoc.rendition?.layout === 'pre-paginated';
    for (const { doc } of contents) {
      if (doc) {
        const hasPending = doc.querySelectorAll('.warichu-pending').length > 0;
        const hasExisting = doc.querySelectorAll('.warichu-head').length > 0;
        if (hasPending) {
          layoutWarichu(doc);
        } else if (hasExisting) {
          relayoutWarichu(doc);
        }
        if (vs && appService && !isFixedLayout) {
          void refreshSectionGlosses(doc, vs, buildWordLensCtx(vs, bookLang));
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const docRelocateHandler = (event: Event) => {
    const detail = (event as CustomEvent).detail;
    if (detail.reason !== 'scroll' && detail.reason !== 'page') return;

    // First user-initiated navigation after a deep-link landing — promote
    // the preview into the real reading position. Subsequent progress writes
    // can flow normally.
    setPreviewMode(bookKey, false);

    // Linked books follow an Auto Scroll wipe's turn once the page is wiped
    // in, like the reading position (#7575).
    if (isWipeAhead()) {
      heldParallelRelocateRef.current = detail;
      return;
    }
    heldParallelRelocateRef.current = null;
    syncParallelViews(detail);
  };

  const syncParallelViews = (detail: { index: number; fraction: number }) => {
    const parallelViews = getParallels(bookKey);
    if (parallelViews && parallelViews.size > 0) {
      parallelViews.forEach((key) => {
        if (key !== bookKey) {
          const target = getView(key)?.renderer;
          if (target) {
            const index = detail.index + getSectionOffset(bookKey, key);
            target.goTo?.({ index, anchor: detail.fraction });
          }
        }
      });
    }
  };

  // The page an Auto Scroll wipe brought in is the reading position now.
  wipeCommitRef.current = () => {
    commitRelocate();
    const held = heldParallelRelocateRef.current;
    heldParallelRelocateRef.current = null;
    if (held) syncParallelViews(held);
  };

  const { handlePageFlip } = usePagination(bookKey, viewRef, containerRef);
  const mouseHandlers = useMouseEvent(bookKey, handlePageFlip);
  const touchHandlers = useTouchEvent(bookKey);
  const autoscrollAnchor = useMiddleClickAutoscroll(bookKey, viewRef, containerRef);

  // Fit Page in vertical scrolling stops at every page (#9247), but not while
  // something else than the reader's hand moves the strip.
  const freeScroll = autoScroll.active || !!autoscrollAnchor || !!viewState?.ttsEnabled;
  useEffect(() => {
    viewRef.current?.renderer.toggleAttribute('free-scroll', freeScroll);
  }, [freeScroll]);

  const [selectedImage, setSelectedImage] = useState<string | null>(null);
  // How the page drew that image (its filter and the plate behind its
  // transparent area), so the viewer can match the page instead of showing the
  // bare bitmap on a dark backdrop.
  const [selectedImageRenderStyle, setSelectedImageRenderStyle] = useState<ImageRenderStyle | null>(
    null,
  );
  // The description of the image on screen, kept next to `selectedImage` so the
  // two can never drift apart (the pressed image may be missing from the list).
  const [selectedImageAlt, setSelectedImageAlt] = useState<string>('');
  const [selectedTableHtml, setSelectedTableHtml] = useState<string | null>(null);
  const [imageList, setImageList] = useState<DocumentImage[]>([]);
  const [currentImageIndex, setCurrentImageIndex] = useState<number>(0);
  // Bumped whenever the viewer shows another image or closes, so a jump that
  // lands late does not apply its image's rendering to the one now on screen.
  const imageSelectionRef = useRef(0);

  const handleImagePress = useCallback(async (src: string) => {
    imageSelectionRef.current += 1;
    try {
      // Get all images from the current document
      const allImages = collectDocumentImages(
        viewRef.current?.renderer.getContents() ?? [],
        (index, range) => viewRef.current?.getCFI(index, range) || null,
      );

      // Find the index of the pressed image
      const index = allImages.findIndex((img) => img.src === src);

      setImageList(allImages);
      setCurrentImageIndex(index >= 0 ? index : 0);
      setSelectedImageAlt(index >= 0 ? allImages[index]!.alt : '');
      setSelectedImageRenderStyle(captureImageRenderStyle(viewRef.current, src));

      const dataUrl = await convertBlobUrlToDataUrl(src);
      setSelectedImage(dataUrl);
    } catch (error) {
      console.error('Failed to load image:', error);
    }
  }, []);

  const handleTablePress = useCallback((html: string) => {
    setSelectedTableHtml(html);
  }, []);

  const handlePreviousImage = useCallback(async () => {
    if (currentImageIndex > 0 && imageList.length > 0) {
      const newIndex = currentImageIndex - 1;
      setCurrentImageIndex(newIndex);
      try {
        const { src, cfi, alt } = imageList[newIndex]!;
        const selection = ++imageSelectionRef.current;
        const dataUrl = await convertBlobUrlToDataUrl(src);
        setSelectedImage(dataUrl);
        setSelectedImageAlt(alt);
        // Read the page's rendering before the jump, so the new image never
        // shows the previous one's, and again after it: a section that was not
        // in the renderer yet is not in `getContents()` either.
        setSelectedImageRenderStyle(captureImageRenderStyle(viewRef.current, src));
        if (cfi && viewRef.current) {
          await viewRef.current.goTo(cfi);
          if (selection === imageSelectionRef.current) {
            setSelectedImageRenderStyle(captureImageRenderStyle(viewRef.current, src));
          }
        }
      } catch (error) {
        console.error('Failed to load previous image:', error);
      }
    }
  }, [currentImageIndex, imageList]);

  const handleNextImage = useCallback(async () => {
    if (currentImageIndex < imageList.length - 1 && imageList.length > 0) {
      const newIndex = currentImageIndex + 1;
      setCurrentImageIndex(newIndex);
      try {
        const { src, cfi, alt } = imageList[newIndex]!;
        const selection = ++imageSelectionRef.current;
        const dataUrl = await convertBlobUrlToDataUrl(src);
        setSelectedImage(dataUrl);
        setSelectedImageAlt(alt);
        // Read the page's rendering before the jump, so the new image never
        // shows the previous one's, and again after it: a section that was not
        // in the renderer yet is not in `getContents()` either.
        setSelectedImageRenderStyle(captureImageRenderStyle(viewRef.current, src));
        if (cfi && viewRef.current) {
          await viewRef.current.goTo(cfi);
          if (selection === imageSelectionRef.current) {
            setSelectedImageRenderStyle(captureImageRenderStyle(viewRef.current, src));
          }
        }
      } catch (error) {
        console.error('Failed to load next image:', error);
      }
    }
  }, [currentImageIndex, imageList]);

  const handleCloseImage = useCallback(() => {
    imageSelectionRef.current += 1;
    setSelectedImage(null);
    setSelectedImageAlt('');
    setSelectedImageRenderStyle(null);
    setImageList([]);
    setCurrentImageIndex(0);
  }, []);

  useOpenMediaEvent(bookKey, handleImagePress, handleTablePress);

  useCapturedTurn(bookKey, viewRef);

  useFormFields(bookKey, viewRef.current);

  useFoliateEvents(viewRef.current, {
    onLoad: docLoadHandler,
    onStabilized: stabilizedHandler,
    onRelocate: progressRelocateHandler,
    onPreview: pagePreviewHandler,
    onRendererRelocate: docRelocateHandler,
    onRendererCreateOverlayer: pdfPageRenderedHandler,
    onNavigateStart: navigateStartHandler,
    onNavigateEnd: navigateEndHandler,
  });

  const canTrim = bookData?.book && FIXED_LAYOUT_FORMATS.has(bookData.book.format);
  // Read it before the previous fixed layout viewer clears lastLocation.
  const currentCfi =
    canTrim && viewState?.view
      ? (viewState.view.lastLocation?.cfi ?? getProgress(bookKey)?.location)
      : undefined;

  useEffect(() => {
    let cancelled = false;
    let removePanels: (() => void) | undefined;
    let removeTransformListeners: (() => void) | undefined;
    let settling: ReturnType<typeof setTimeout> | undefined;
    const loadingTimer = setTimeout(() => setLoading(true), 200);

    const openBook = async () => {
      console.log('Opening book', bookKey);
      await import('foliate-js/view.js');
      if (cancelled) return;
      const view = wrappedFoliateView(document.createElement('foliate-view') as FoliateView);
      view.id = `foliate-view-${bookKey}`;
      containerRef.current?.appendChild(view);

      const viewSettings = getViewSettings(bookKey)!;
      const writingMode = viewSettings.writingMode;
      if (writingMode) {
        const settingsDir = getBookDirFromWritingMode(writingMode);
        const languageDir = getBookDirFromLanguage(bookDoc.metadata.language);
        if (settingsDir !== 'auto') {
          bookDoc.dir = settingsDir;
        } else if (languageDir !== 'auto') {
          bookDoc.dir = languageDir;
        }
      }

      if (bookDoc.rendition?.layout === 'pre-paginated' && bookDoc.sections) {
        // iPhone Duo's book pose picks the spread (see utils/duo).
        bookDoc.rendition.spread = getCurrentRendererLayout(viewSettings).spreadMode;
        setCoverSpread(bookDoc, viewSettings.keepCoverSpread);
      }

      const isPDF = bookData?.book?.format === 'PDF';
      const crop = isPDF && viewSettings.pdfCrop?.enabled ? viewSettings.pdfCrop : undefined;
      const trimPDF = isPDF && viewSettings.trimPDFMargins;
      if (crop && !trimPDF) withCustomPDFCrop(view, crop);
      const { sections } = bookDoc;
      const shownBook = trimPDF ? withTrimmedPDFMargins(bookDoc, view, crop) : bookDoc;
      await view.open(
        isPDF && viewSettings.splitWidePages ? withWidePagesAlone(shownBook) : shownBook,
      );
      // make sure we can listen renderer events after opening book
      if (cancelled) {
        view.close();
        return;
      }
      viewRef.current = view;
      const { format, hash } = bookData?.book ?? {};
      if (hash && (format === 'CBZ' || format === 'PDF') && viewSettings.splitWidePages) {
        bindSplitPages(view, hash);
      }
      if (format === 'CBZ' && hash && viewSettings.panelView) {
        removePanels = bindComicPanels(view, hash, _, viewSettings.splitWidePages);
      }
      setFoliateView(bookKey, view);
      // Another pane of this feed took in new articles meanwhile.
      if (bookDoc.sections !== sections) await view.extend();

      const { book } = view;

      const handleTransformLoad = async (event: Event) => {
        const { detail } = event as CustomEvent<{
          isScript: boolean;
          type: string;
          href: string;
          url?: Promise<string | undefined>;
          allow?: boolean;
        }>;
        if (detail.isScript) {
          detail.allow = viewSettings.allowScript ?? false;
        }
        if (isFontType(detail.type) && detail.href?.startsWith('fonts/')) {
          const fontFileName = detail.href.split('/').pop()?.toLowerCase();
          // A cloud-only font has no file on disk yet; prefer one already loaded.
          const fonts = getAvailableFonts().filter(
            (font) =>
              !font.unavailable && font.path.split('/').pop()?.toLowerCase() === fontFileName,
          );
          const font = fonts.find((font) => font.loaded) ?? fonts[0];
          // foliate reads `detail.url` as soon as this handler returns, then
          // returns it from its async loadItem, so it waits for the promise.
          if (font) {
            detail.url = loadFont(envConfig, font.id, true).then(
              (font) => font.blobUrl,
              () => undefined,
            );
          }
        }
      };
      const viewWidth = appService?.isMobile ? screen.width : window.innerWidth;
      const viewHeight = appService?.isMobile ? screen.height : window.innerHeight;
      const width = viewWidth - insets.left - insets.right;
      const height = viewHeight - insets.top - insets.bottom;
      const handleTransformData = getDocTransformHandler({ width, height });
      book.transformTarget?.addEventListener('load', handleTransformLoad);
      book.transformTarget?.addEventListener('data', handleTransformData);
      // Keep what handleTransformData prepares for the next open of the book (not for an
      // Audiobookshelf ebook, format ABS: the server can replace its file).
      const { book: bookRecord, fileStamp } = getBookData(bookKey) ?? {};
      if (appService && bookRecord?.format === 'EPUB' && fileStamp) {
        // everything handleTransformData's transforms read
        const getTransformInputs = () => {
          const bookData = getBookData(bookKey);
          return [
            getViewSettings(bookKey),
            useSettingsStore.getState().settings?.globalViewSettings?.proofreadRules,
            width,
            height,
            bookData?.isFixedLayout,
            bookData?.book?.primaryLanguage,
            getLocale(),
          ];
        };
        book.setResourceCache?.(
          createResourceCache(appService, bookRecord, fileStamp, getTransformInputs),
        );
        view.renderer.setPageCache?.(createPageCache(appService, bookRecord, fileStamp));
      }
      // The book document outlives this view (#6710).
      removeTransformListeners = () => {
        book.transformTarget?.removeEventListener('load', handleTransformLoad);
        book.transformTarget?.removeEventListener('data', handleTransformData);
        book.setResourceCache?.(null);
      };
      view.renderer.setStyles?.(getStyles(viewSettings, undefined, getLoadedFonts()));
      applyTranslationStyle(viewSettings);

      doubleClickDisabled.current = viewSettings.disableDoubleClick!;
      const animated = viewSettings.animated!;
      const eink = viewSettings.isEink!;
      const maxBlockSize = viewSettings.maxBlockSize!;
      const screenOrientation = viewSettings.screenOrientation!;
      if (appService?.isMobileApp) {
        await lockScreenOrientation({ orientation: screenOrientation });
        if (cancelled) return;
      }
      view.renderer.toggleAttribute('animated', animated && !eink);
      // Arms the foliate CursorAutohider — goes on the view element itself,
      // not the renderer, and is re-checked on every mousemove so the
      // ControlPanel toggle takes effect without recreating the view.
      view.toggleAttribute(
        'autohide-cursor',
        !appService?.isMobile && !!useSettingsStore.getState().settings.autohideCursor,
      );
      applyPageTurnAttributes(view, viewSettings, bookDoc.rendition?.layout === 'pre-paginated');
      // iOS WebKit composites large/persistent page layers without the Android
      // high-DPR Blink freeze, so opt this renderer into the GPU-accelerated
      // page-turn path (persistent compositor layers + no main-thread
      // rafAnimateScroll fallback) to keep 120Hz ProMotion turns smooth
      // (readest#4768).
      if (appService?.isIOSApp) {
        view.renderer.setAttribute('gpu-composite', '');
      }
      if (eink) {
        view.renderer.setAttribute('eink', '');
      } else {
        view.renderer.removeAttribute('eink');
      }
      applyEinkMode(eink);
      // Resolved after the awaits above: the Duo's pose can arrive while the
      // book opens, before the re-layout effect has a renderer to apply it to.
      const rendererLayout = getCurrentRendererLayout(viewSettings);
      const { maxColumnCount, maxInlineSize } = rendererLayout;
      if (bookDoc?.rendition?.layout === 'pre-paginated') {
        bookDoc.rendition.spread = rendererLayout.spreadMode;
        // A manual zoom keeps its glyph size when the view changes size, so
        // the zoom level, relative to the fit, changes instead (#8379). Save
        // it with the view box it applies to once the view settles: a window
        // drag resizes it every frame. Listening before the zoom is restored:
        // a live layout holds it from the saved box at once.
        view.renderer.addEventListener('zoom-box', () => {
          if (cancelled) return;
          clearTimeout(settling);
          settling = setTimeout(() => {
            const { zoomBox, scaleFactor } = view.renderer;
            if (!zoomBox || scaleFactor === undefined) return;
            // Only the primary view keeps its box, as with panX.
            if (getViewState(bookKey)?.isPrimary) setConfig(bookKey, { zoomBox });
            // Zoom In, Zoom Out and pinches stop at the zoom limits, so a
            // zoom held past one comes back to it.
            const zoomLevel = Math.min(Math.max(scaleFactor, MIN_ZOOM_LEVEL), MAX_ZOOM_LEVEL);
            if (zoomLevel !== scaleFactor) view.renderer.setAttribute('scale-factor', zoomLevel);
            const settings = getViewSettings(bookKey);
            // The renderer keeps a fraction: 110% reads back as 110.00000000000001.
            if (!settings || Math.abs(settings.zoomLevel - zoomLevel) < 1e-6) return;
            settings.zoomLevel = zoomLevel;
            setViewSettings(bookKey, settings);
          }, 200);
        });
        // Zoom beside the pages too, and over scrolled pages that take no input
        // while they move.
        view.addEventListener(
          'wheel',
          (event) => {
            preventBrowserZoom(event);
            if (event.ctrlKey) handleWheel(bookKey, event);
          },
          { passive: false },
        );
        // The edge swipes work over those pages too (#9042).
        registerBrightnessListeners(view.renderer);
        registerSpeedListeners(view.renderer);
        view.renderer.setAttribute('zoom', viewSettings.zoomMode);
        view.renderer.setAttribute('scroll-zoom', viewSettings.scrolledZoomMode);
        // Read Aloud goes on in a view that replaces the last one.
        view.renderer.toggleAttribute('free-scroll', !!getViewState(bookKey)?.ttsEnabled);
        view.renderer.setAttribute('spread', rendererLayout.spreadMode);
        // The saved zoom holds its glyph size from the box it was saved in.
        // Handed over after the zoom mode and spread and right before the
        // zoom level: a scrolled layout can already be live here (a margin
        // update during the orientation lock turns it on), and each attribute
        // re-lays it out.
        if (config.zoomBox) view.renderer.zoomBox = config.zoomBox;
        view.renderer.setAttribute('scale-factor', viewSettings.zoomLevel);
        view.renderer.setAttribute('scroll-gap', getScrollGapAttr(viewSettings.webtoonMode));
        view.renderer.toggleAttribute('lock-pan-x', !!viewSettings.lockHorizontalPan);
        if (viewSettings.lockHorizontalPan && config.panX !== undefined) {
          view.renderer.panX = config.panX;
        }
      } else {
        view.renderer.setAttribute('min-column-ratio', `${getMinColumnRatio()}`);
        view.renderer.setAttribute('max-column-count', `${maxColumnCount}`);
        view.renderer.setAttribute('max-inline-size', `${maxInlineSize}px`);
        view.renderer.setAttribute('max-block-size', `${maxBlockSize}px`);
      }
      applyMarginAndGapRef.current();

      // If the URL carries ?cfi=... (e.g. opened from a deep link / annotation
      // export link), use it as the initial location instead of the saved one.
      // Only applies to the primary book — first id in the route's `ids` —
      // so parallel views don't all jump to the same CFI.
      const cfiParam = searchParams?.get('cfi');
      const idsParam =
        searchParams?.get('ids') ?? window.location.pathname.split('/reader/')[1] ?? '';
      const primaryId = idsParam.split(BOOK_IDS_SEPARATOR).filter(Boolean)[0];
      const thisId = bookKey.split('-')[0];
      const overrideLocation = !currentCfi && cfiParam && primaryId === thisId ? cfiParam : null;

      let lastLocation = currentCfi ?? overrideLocation ?? config.location;
      // A feed's position can be in an article this device can't get. Then it
      // opens at the page last read here; loaded again, it stays at its page.
      const isHere = (cfi?: string) => !!cfi && bookDoc.resolveCFI?.(cfi)?.index !== -1;
      if (lastLocation && isFeedBook(getBookData(bookKey)?.book ?? {}) && !isHere(lastLocation)) {
        const own = [getBookProgress(bookKey)?.location, config.positionTime?.location];
        lastLocation = own.find(isHere);
      }
      if (lastLocation) {
        await view.init({ lastLocation });
      } else {
        await view.goToFraction(0);
      }
      if (cancelled) return;
      // The reader is showing a deep-link target, not the user's actual reading
      // position. Mark the view as a preview so progress writers (auto-save,
      // cloud sync, kosync) skip until the user takes a reading action. The
      // flag clears on the first user-initiated relocate (page / scroll) in
      // docRelocateHandler below. Set before `inited` so everything that starts
      // reading on init (e.g. Auto Scroll resume) already sees the preview.
      if (overrideLocation) {
        setPreviewMode(bookKey, true);
      }
      setViewInited(bookKey, true);
      releaseScreen();
      if (overrideLocation && searchParams?.get('highlight') === 'search') {
        const timer = await showTransientHighlight(
          view,
          overrideLocation,
          getViewSettings(bookKey),
        );
        if (cancelled && timer) clearTimeout(timer);
        else librarySearchHighlightTimerRef.current = timer;
      }
    };

    openBook();
    return () => {
      cancelled = true;
      clearTimeout(loadingTimer);
      clearTimeout(settling);
      if (navSpinnerTimerRef.current) clearTimeout(navSpinnerTimerRef.current);
      if (librarySearchHighlightTimerRef.current)
        clearTimeout(librarySearchHighlightTimerRef.current);
      removePanels?.();
      removeTransformListeners?.();
      // ReaderContent closes and removes the view on exit. A trim toggle
      // replaces just the renderer, leaving its book open. Until the new view
      // opens, the store holds none, as on a first open.
      const view = viewRef.current;
      if (canTrim && view?.parentElement) {
        if (getViewState(bookKey)?.view === view) {
          setFoliateView(bookKey, null);
          setViewInited(bookKey, false);
        }
        view.close?.();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyMarginAndGap = () => {
    // Invoked from effects/observers that can fire after the book is torn down,
    // when getViewSettings(bookKey) returns null. The `!` assertion hid that, so
    // the reads below (getViewInsets, viewSettings.showHeader) crashed on null
    // (READEST-2V). Bail: there is no view left to lay out.
    const viewSettings = getViewSettings(bookKey);
    if (!viewSettings) return;
    const viewState = getViewState(bookKey);
    const bookData = getBookData(bookKey);
    const viewInsets = getViewInsets(viewSettings);
    const showDoubleBorder = viewSettings.vertical && viewSettings.doubleBorder;
    const showDoubleBorderHeader = showDoubleBorder && viewSettings.showHeader;
    const showDoubleBorderFooter = showDoubleBorder && viewSettings.showFooter;
    const showTopHeader = viewSettings.showHeader && !viewSettings.vertical;
    const showRightHeader = viewSettings.showHeader && viewSettings.vertical;
    // The bottom band is reserved only while the footer displays something
    // there (and in scrolled mode only with Solid Footer on; otherwise the
    // info floats in pills) — see footerReservesBand. Otherwise the empty
    // reservation shows as a full-width blank bar that steals space from the
    // book text.
    const showBottomFooter = footerReservesBand(viewSettings) && !viewSettings.vertical;
    const showLeftFooter = footerReservesBand(viewSettings) && viewSettings.vertical;
    const moreTopInset = showTopHeader ? Math.max(0, 16 - insets.top) : 0;
    // Only the persistent 'minimal' card reserves a band; the 'full' one
    // auto-hides with the toolbar and overlaps instead (#5310).
    const miniPlayerClearance = viewState?.ttsEnabled
      ? getTTSMiniPlayerClearance(viewSettings, gridInsets.bottom * 0.33)
      : 0;
    const moreBottomInset = showBottomFooter
      ? Math.max(0, Math.max(miniPlayerClearance, 16) - insets.bottom)
      : Math.max(0, miniPlayerClearance);
    const baseRightInset = isIPhoneDuo ? viewInsets.right : insets.right;
    const baseLeftInset = isIPhoneDuo ? viewInsets.left : insets.left;
    const moreRightInset = showDoubleBorderHeader
      ? 32
      : showRightHeader
        ? Math.max(0, 16 - baseRightInset)
        : 0;
    const moreLeftInset = showDoubleBorderFooter
      ? 32
      : showLeftFooter
        ? Math.max(0, 16 - baseLeftInset)
        : 0;
    // Vertical mode cannot scroll lines vertically out from under top/bottom
    // safe-area insets (Dynamic Island/notch, home indicator/rounded corners).
    // Preserve gridInsets.top and gridInsets.bottom while dividing out
    // foliate-js's 1.5x vertical margin multiplier so effective padding is
    // gridInsets + viewInsets * 1.5, leaving horizontal mode unchanged.
    const topMargin = viewSettings.vertical
      ? gridInsets.top / 1.5 + viewInsets.top
      : (showTopHeader ? insets.top : viewInsets.top) + moreTopInset;
    // On iPhone Duo the horizontal safe-area insets are applied to the viewer
    // container itself (see the render below), not folded into these margins:
    // the paginator treats a horizontal margin as a gutter and puts only half
    // of it (a quarter in two-column mode) on the outer edge, which left text
    // under the side status strip (#6307). Elsewhere they stay in the margins.
    const rightMargin = baseRightInset + moreRightInset;
    const bottomMargin =
      (viewSettings.vertical
        ? gridInsets.bottom / 1.5 + viewInsets.bottom
        : showBottomFooter
          ? insets.bottom
          : viewInsets.bottom) + moreBottomInset;
    const leftMargin = baseLeftInset + moreLeftInset;
    viewRef.current?.renderer.setAttribute('margin-top', `${topMargin}px`);
    viewRef.current?.renderer.setAttribute('margin-right', `${rightMargin}px`);
    viewRef.current?.renderer.setAttribute('margin-bottom', `${bottomMargin}px`);
    viewRef.current?.renderer.setAttribute('margin-left', `${leftMargin}px`);
    // These attributes re-render every loaded view, so a change invalidates
    // the measured screen counts. Margin changes can come from state outside
    // viewSettings (the TTS mini player's bottom clearance lives in
    // viewState), so neither the settings fingerprint nor the
    // ResizeObserver sees them - margins don't resize the observed element.
    // Keyed on the applied signature so re-applying the same values (this
    // runs on many triggers) keeps the current snapshot intact.
    const { columnGapPx } = getCurrentRendererLayout(viewSettings);
    const layoutSignature = `${topMargin}|${rightMargin}|${bottomMargin}|${leftMargin}|${viewSettings.gapPercent}|${columnGapPx}`;
    if (layoutSignature !== appliedLayoutSignatureRef.current) {
      appliedLayoutSignatureRef.current = layoutSignature;
      invalidateChapterScreens();
    }

    if (viewSettings.scrolled) {
      const headerVisible = showTopHeader;
      const footerVisible = showBottomFooter;
      const safeBottomPadding = appService?.hasSafeAreaInset ? gridInsets.bottom * 0.33 : 0;
      const footerBarHeight = safeBottomPadding + viewSettings.marginBottomPx;
      // topMargin, not the raw margin sum: it carries the 16px moreTopInset
      // floor, so a negative top margin keeps the scroll viewport glued to the
      // lifted header band instead of running under it (#5303).
      const scrollTop = headerVisible ? topMargin : 0;
      const scrollBottom = footerVisible
        ? Math.max(footerBarHeight, miniPlayerClearance)
        : miniPlayerClearance;
      setScrollMargins({ top: bookData?.isFixedLayout ? 0 : scrollTop, bottom: scrollBottom });
    } else {
      setScrollMargins({ top: 0, bottom: 0 });
    }
    viewRef.current?.renderer.setAttribute('gap', `${viewSettings.gapPercent}%`);
    if (columnGapPx > 0) {
      viewRef.current?.renderer.setAttribute('column-gap', `${columnGapPx}px`);
    } else {
      viewRef.current?.renderer.removeAttribute('column-gap');
    }
    viewRef.current?.renderer.setAttribute(
      'scroll-direction',
      viewSettings.scrolledDirection === 'horizontal' ? 'horizontal' : 'vertical',
    );
    if (viewSettings.scrolled) {
      viewRef.current?.renderer.setAttribute('flow', 'scrolled');
      if (viewSettings.noContinuousScroll) {
        viewRef.current?.renderer.setAttribute('no-continuous-scroll', '');
      } else {
        viewRef.current?.renderer.removeAttribute('no-continuous-scroll');
      }
    }
  };
  // openBook runs once from the mount effect and applies the margins after
  // its awaits; through this ref it uses the insets current by then, not the
  // ones from the first render (the status bar can hide while a book opens).
  const applyMarginAndGapRef = useRef(applyMarginAndGap);
  applyMarginAndGapRef.current = applyMarginAndGap;

  // The suppression below covers the whole web view, footnote popup included,
  // where instant highlighting has no hold gesture: a popup selection is made
  // with the system long-press and highlighted by the quick action (#6804).
  // The popup's overlay keeps touches off the book while it is open.
  const [footnotePopupShown, setFootnotePopupShown] = useState(false);
  useEffect(() => {
    const onFootnotePopupShown = (event: CustomEvent) => {
      const detail = event.detail as { key: string; shown: boolean };
      if (detail.key === bookKey) setFootnotePopupShown(detail.shown);
    };
    eventDispatcher.on('footnote-popup-shown', onFootnotePopupShown);
    return () => eventDispatcher.off('footnote-popup-shown', onFootnotePopupShown);
  }, [bookKey]);

  // iOS: the system long-press selection would race the instant-highlight
  // hold — WebKit consults selectability before any touch handler runs, so
  // JS-level suppression cannot win. Suppress it natively while the highlight
  // quick action owns the gesture; restore when the mode turns off, a footnote
  // popup opens, or the reader closes.
  useEffect(() => {
    if (!appService?.isIOSApp) return;
    const suppressed =
      !!viewSettings?.enableAnnotationQuickActions &&
      viewSettings?.annotationQuickAction === 'highlight' &&
      !footnotePopupShown;
    setSelectionSuppressed({ target: 'gesture', suppressed }).catch(() => {});
    return () => {
      if (suppressed) {
        setSelectionSuppressed({ target: 'gesture', suppressed: false }).catch(() => {});
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    appService?.isIOSApp,
    viewSettings?.enableAnnotationQuickActions,
    viewSettings?.annotationQuickAction,
    footnotePopupShown,
  ]);

  const getOpenDocs = () => {
    const renderer = viewRef.current?.renderer;
    if (!renderer) return [];
    return bookDoc.rendition?.layout === 'pre-paginated'
      ? getFixedLayoutDocs(renderer)
      : renderer.getContents().map(({ doc }) => doc);
  };

  useEffect(() => {
    if (viewRef.current && viewRef.current.renderer) {
      const renderer = viewRef.current.renderer;
      const viewSettings = getViewSettings(bookKey)!;
      const pageSettings = getPageViewSettings(viewSettings);
      viewRef.current.renderer.setStyles?.(getStyles(viewSettings, undefined, getLoadedFonts()));
      const isFixedLayout = bookDoc.rendition?.layout === 'pre-paginated';
      // A section still loading has no body yet; its load handler stamps it.
      getOpenDocs().forEach((doc) => {
        if (!doc.body) return;
        if (isFixedLayout) {
          applyFixedlayoutStyles(doc, pageSettings, undefined, bookData?.book?.format);
        }
        applyThemeModeClass(doc, isDarkMode);
        mountDarkMonochromeFilter(doc, getThemeCode().fg);
        classifyAndTagStandaloneDiagrams(doc, isDarkMode, bookData?.isFixedLayout);
        applyScrollModeClass(doc, viewSettings.scrolled || false);
        applyEinkModeAttribute(doc, viewSettings.isEink || false);
        applyScrollbarStyle(document, viewSettings.hideScrollbar || false);
      });

      if (bookData?.book?.format === 'PDF' && themeCode && renderer) {
        renderer.pageColors = getPDFPageColors(pageSettings, themeCode) ?? {};
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    themeCode,
    isDarkMode,
    viewSettings?.scrolled,
    viewSettings?.overrideColor,
    viewSettings?.transparentImageBackground,
    viewSettings?.invertImgColorInDark,
    viewSettings?.applyThemeToPDF,
    viewSettings?.contrast,
    viewSettings?.hideScrollbar,
    viewSettings?.isEink,
    viewSettings?.userStylesheet,
  ]);

  // A finger on the margins around the pages scrolls the book too.
  useEffect(() => {
    if (!containerRef.current || !viewSettings?.isEink) return;
    return watchSwipes(containerRef.current, claimSwipe);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey, viewSettings?.isEink]);

  // The annotation overlay lives outside the content iframe, so its blend mode
  // has to follow the page the highlight sits on rather than the app theme: a
  // PDF keeps its own white bitmap in a dark theme unless the reader asked us
  // to darken it (#5790, #5930, #5943). Scoped to this view so the library and
  // reflowable books keep the global default from useTheme. E-ink can be on for
  // this book only, so its opacity is set with it.
  const highlightOpacity = settings.globalViewSettings?.highlightOpacity ?? 0.4;
  useEffect(() => {
    if (!containerRef.current || !viewSettings) return;
    const isBwEink = !!viewSettings.isEink && !viewSettings.isColorEink;
    containerRef.current.style.setProperty(
      '--overlayer-highlight-opacity',
      String(getOverlayerOpacity({ isBwEink, highlightOpacity })),
    );
    containerRef.current.style.setProperty(
      '--overlayer-highlight-blend-mode',
      getOverlayerBlendMode({
        isDarkMode,
        isBwEink,
        isFixedLayout: bookDoc.rendition?.layout === 'pre-paginated',
        invertImgColorInDark: !!viewSettings.invertImgColorInDark,
        applyThemeToPDF: !!getPageViewSettings(viewSettings).applyThemeToPDF,
        format: bookData?.book?.format,
      }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isDarkMode,
    highlightOpacity,
    viewSettings?.isEink,
    viewSettings?.isColorEink,
    viewSettings?.invertImgColorInDark,
    viewSettings?.applyThemeToPDF,
  ]);

  useEffect(() => {
    const contents = viewRef.current?.renderer?.getContents?.() || [];
    const vs = getViewSettings(bookKey);
    if (!vs || !appService) return;
    const bookLang = getBookData(bookKey)?.book?.primaryLanguage;
    const isFixedLayout = bookDoc.rendition?.layout === 'pre-paginated';
    if (isFixedLayout) return;
    // A settings change is the moment a fresh download may start; let the
    // one-time "Downloading…" toast fire again for it.
    wordLensToastShownRef.current = false;
    for (const { doc } of contents) {
      if (!doc) continue;
      whenSelectionClears(doc, () => {
        const latest = getViewSettings(bookKey);
        if (latest) void refreshSectionGlosses(doc, latest, buildWordLensCtx(latest, bookLang));
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    viewSettings?.wordLensEnabled,
    viewSettings?.wordLensLevel,
    viewSettings?.wordLensHintLang,
    vocabularyMarksSignature,
  ]);

  // A font picked in Settings, or named in the CSS there, has to reach the
  // chapters that are already open.
  useEffect(() => {
    if (!viewSettings) return;
    mountAdditionalFonts(document, false, viewSettings);
    if (bookDoc.rendition?.layout === 'pre-paginated') return;
    const isCJK = isCJKLang(bookData?.book?.primaryLanguage);
    viewRef.current?.renderer
      .getContents()
      .forEach(({ doc }) => mountAdditionalFonts(doc, isCJK, viewSettings));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    viewSettings?.serifFont,
    viewSettings?.sansSerifFont,
    viewSettings?.defaultCJKFont,
    viewSettings?.fallbackFonts,
    viewSettings?.userStylesheet,
    viewSettings?.userUIStylesheet,
  ]);

  useEffect(() => {
    if (!appService || !viewSettings) return;
    const { serifFont, sansSerifFont, monospaceFont, defaultCJKFont } = viewSettings;
    const { fallbackFonts = [] } = viewSettings;
    void Promise.all([
      loadFolderFonts(appService, [
        serifFont,
        sansSerifFont,
        monospaceFont,
        defaultCJKFont,
        ...fallbackFonts,
      ]),
      loadUsedFonts(envConfig, viewSettings, ...getOpenDocs()),
    ]).then(() => {
      const openBooks = Object.values(useReaderStore.getState().viewStates);
      letGoOfUnusedFonts(...openBooks.map((book) => book.viewSettings));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    appService,
    fonts,
    folderFonts,
    viewSettings?.serifFont,
    viewSettings?.sansSerifFont,
    viewSettings?.monospaceFont,
    viewSettings?.defaultCJKFont,
    viewSettings?.fallbackFonts,
    viewSettings?.userStylesheet,
    viewSettings?.userUIStylesheet,
  ]);

  // They are read after the open chapters have loaded. Mounted there, they
  // stay when a change in Settings sets the book's styles again.
  const loadedFonts = getLoadedFonts();
  const loadedFontUrls = loadedFonts.map((font) => font.blobUrl).join();
  useEffect(() => {
    for (const doc of [document, ...getOpenDocs()]) mountCustomFonts(doc, loadedFonts);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedFontUrls]);

  useEffect(() => {
    if (settings.customFonts) void loadCustomFonts(envConfig);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.customFonts, envConfig]);

  useEffect(() => {
    if (!viewSettings) return;
    applyBackgroundTexture(envConfig, viewSettings);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    viewSettings?.backgroundTextureId,
    viewSettings?.backgroundOpacity,
    viewSettings?.backgroundSize,
    applyBackgroundTexture,
  ]);

  useEffect(() => {
    if (viewRef.current && viewRef.current.renderer) {
      doubleClickDisabled.current = !!viewSettings?.disableDoubleClick;
    }
  }, [viewSettings?.disableDoubleClick]);

  useEffect(() => {
    if (!viewSettings) return;
    setImageViewerGesture(
      bookKey,
      resolveImageViewerGesture(viewSettings, !!bookData?.isFixedLayout),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey, viewSettings?.imageViewerGesture, bookData?.isFixedLayout]);

  // A section can flip the writing axis mid-book — a vertical chapter inside an
  // otherwise horizontal one. `getMaxInlineSize` measures the other screen axis
  // for vertical writing, so the ceiling the renderer was opened with is the
  // wrong one from that section on.
  useEffect(() => {
    const renderer = viewRef.current?.renderer;
    if (!renderer || !viewSettings || bookDoc.rendition?.layout === 'pre-paginated') return;
    renderer.setAttribute(
      'max-inline-size',
      `${getCurrentRendererLayout(viewSettings).maxInlineSize}px`,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewSettings?.vertical]);

  // The max inline size depends on the window (a near-square window trims it
  // on touch devices, and vertical writing measures the longer screen axis),
  // so a resize re-resolves it; otherwise a maximized window keeps the ceiling
  // the book opened with and leaves a band on each side (#7510). Only a changed
  // value is written, since each write re-lays out the page, and a drag is
  // resolved once it settles. Settings are read when it fires, not captured.
  useEffect(() => {
    if (bookDoc.rendition?.layout === 'pre-paginated') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const handleResize = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const renderer = viewRef.current?.renderer;
        const viewSettings = getViewSettings(bookKey);
        if (!renderer || !viewSettings) return;
        applyRendererLayout(renderer, getCurrentRendererLayout(viewSettings), bookDoc.rendition);
      }, 150);
    };
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey, bookDoc]);

  // iPhone Duo: folding, unfolding, turning the device or flipping book mode
  // changes how many pages the display shows. The paginator keeps the
  // reading position across the re-layout. The layout is resolved here from
  // the current window and insets, and only attributes that change are
  // written: each write re-lays out the page, and showing the toolbar must
  // not. Turning the device passes through a square viewport for a moment,
  // so the layout is resolved once the window has settled. Other devices
  // never get here, so their layout stays exactly the settings' (#6307).
  useEffect(() => {
    if (!isIPhoneDuo) return;
    const timer = setTimeout(() => {
      const renderer = viewRef.current?.renderer;
      if (!renderer || !viewSettings) return;
      const layout = getCurrentRendererLayout(viewSettings);
      applyRendererLayout(renderer, layout, bookDoc.rendition);
      const columnGap = layout.columnGapPx > 0 ? `${layout.columnGapPx}px` : null;
      if (renderer.getAttribute('column-gap') !== columnGap) applyMarginAndGapRef.current();
    }, 150);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isIPhoneDuo,
    duoPose,
    duoFold,
    // The page width the layout is sized to; insets land after the resize.
    safeAreaInsets,
    statusBarHiddenInsets,
    // Switching these writes the reader's own max inline size (ViewMenu,
    // ControlPanel), so the book pose's values are re-applied after them.
    viewSettings?.scrolled,
    viewSettings?.vertical,
    viewSettings?.duoBookMode,
    viewSettings?.maxColumnCount,
    viewSettings?.maxInlineSize,
    viewSettings?.spreadMode,
    viewSettings?.columnGapPx,
  ]);

  useEffect(() => {
    if (viewRef.current && viewRef.current.renderer && viewSettings) {
      applyMarginAndGap();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    insets.top,
    insets.right,
    insets.bottom,
    insets.left,
    isIPhoneDuo,
    // getViewInsets swaps the full top/bottom bands for the compact ones once
    // the page turns sideways, so the margins follow the axis too.
    viewSettings?.vertical,
    viewSettings?.doubleBorder,
    viewSettings?.showHeader,
    viewSettings?.showFooter,
    viewSettings?.scrolled,
    viewSettings?.noContinuousScroll,
    viewState?.ttsEnabled,
    // Switching Player Style changes whether a band is reserved at all.
    viewSettings?.ttsPlayerStyle,
    // footerReservesBand inputs: the band must collapse/return live when the
    // user flips these settings.
    viewSettings?.showStickyProgressBar,
    viewSettings?.solidScrolledFooter,
    viewSettings?.showRemainingTime,
    viewSettings?.showRemainingPages,
    viewSettings?.showProgressInfo,
    viewSettings?.showCurrentTime,
    viewSettings?.showCurrentBatteryStatus,
  ]);

  // Page Margin can be set for all open books from the settings of one. Apart
  // from the effect above, where each attribute lays the page out again.
  useEffect(() => {
    const renderer = viewRef.current?.renderer;
    const gap = `${viewSettings?.gapPercent}%`;
    if (!renderer || !viewSettings || renderer.getAttribute('gap') === gap) return;
    renderer.setAttribute('gap', gap);
    if (viewSettings.scrolled) renderer.setAttribute('flow', 'scrolled');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewSettings?.gapPercent]);

  return (
    <>
      <ImageContextMenu bookKey={bookKey} />
      {selectedImage && (
        <ImageViewer
          gridInsets={gridInsets}
          src={selectedImage}
          caption={selectedImageAlt}
          renderStyle={selectedImageRenderStyle}
          onClose={handleCloseImage}
          onPrevious={currentImageIndex > 0 ? handlePreviousImage : undefined}
          onNext={currentImageIndex < imageList.length - 1 ? handleNextImage : undefined}
          onPin={
            onPinImage &&
            ((image) => {
              onPinImage(image);
              handleCloseImage();
            })
          }
        />
      )}
      {selectedTableHtml && (
        <TableViewer
          gridInsets={gridInsets}
          html={selectedTableHtml}
          isDarkMode={isDarkMode}
          onClose={() => setSelectedTableHtml(null)}
        />
      )}
      <ExternalLinkConfirm view={viewRef.current} />
      <div
        ref={containerRef}
        role='main'
        aria-label={_('Book Content')}
        className={clsx(
          'foliate-viewer absolute h-[100%] w-[100%] focus:outline-hidden',
          viewState?.loading && 'bg-base-100',
        )}
        style={{
          paddingTop: scrollMargins.top,
          paddingBottom: scrollMargins.bottom,
          // Keep the whole page area inside the horizontal safe area (#6307).
          ...(isIPhoneDuo
            ? {
                left: `${gridInsets.left}px`,
                width: `calc(100% - ${gridInsets.left + gridInsets.right}px)`,
              }
            : {}),
        }}
        {...mouseHandlers}
        {...touchHandlers}
      >
        <BookEndPage
          bookKey={bookKey}
          view={viewRef.current}
          hasTexture={(viewSettings?.backgroundTextureId ?? 'none') !== 'none'}
        />
      </div>
      {autoscrollAnchor && <AutoscrollIndicator anchor={autoscrollAnchor} />}
      {/* The copy of the page being read during a page wipe (revealPageWipe):
          over the page, under its header, footer and the controls. Kept
          after a session ends, until the turn back under the copy lands.
          Hidden itself: the copy shows itself while it is up. Painted while
          empty, the host covered the scrolled-mode overlay scrollbar, so
          Chromium never saw the pointer over it and a paused thumb drag was
          lost (#7796). */}
      <div
        ref={autoScroll.wipeCopyRef}
        className='pointer-events-none invisible absolute inset-0'
      />
      {autoScroll.active && autoScroll.wipe && (
        <>
          {/* The edge of a page wipe, moved by useAutoScroll every frame: the
              next page is pulled over the page being read like a blind, down
              horizontal lines and across vertical ones in reading order, and
              its edge casts a short shadow onto that page, with a lit rim on
              dark themes. E-ink gets a plain 1px line (the global rule drops
              `shadow-`). */}
          <div aria-hidden className='pointer-events-none absolute inset-0 z-10 overflow-hidden'>
            <div
              ref={autoScroll.wipeLineRef}
              className={clsx(
                'absolute left-0 top-0',
                'theme-dark:from-black/55 eink:border-base-content from-black/30 to-transparent',
                'data-[axis=h]:not-eink:bg-linear-to-b data-[axis=h]:theme-dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.4)] data-[axis=h]:eink:border-t data-[axis=h]:h-2',
                'data-[axis=rtl]:not-eink:bg-linear-to-l data-[axis=rtl]:theme-dark:shadow-[inset_-1px_0_0_rgb(255_255_255/0.4)] data-[axis=rtl]:eink:border-r data-[axis=rtl]:w-2 data-[axis=rtl]:-translate-x-full',
                'data-[axis=ltr]:not-eink:bg-linear-to-r data-[axis=ltr]:theme-dark:shadow-[inset_1px_0_0_rgb(255_255_255/0.4)] data-[axis=ltr]:eink:border-l data-[axis=ltr]:w-2',
              )}
            />
          </div>
        </>
      )}
      {autoScroll.active && (
        <AutoScrollControl
          bookKey={bookKey}
          paused={autoScroll.paused}
          speed={autoScroll.speed}
          onTogglePause={autoScroll.togglePause}
          onAdjustSpeed={autoScroll.adjustSpeed}
          onStop={autoScroll.stop}
          gridInsets={gridInsets}
        />
      )}
      <BrightnessOverlay visible={overlayVisible} level={overlayLevel} />
      {autoScroll.active && (
        <AutoScrollSpeedOverlay visible={speedOverlayVisible} speed={autoScroll.speed} />
      )}
      <ParagraphControl bookKey={bookKey} viewRef={viewRef} gridInsets={gridInsets} />
      {((!docLoaded.current && loading) || navigating || viewState?.loading) && (
        <div className='absolute left-0 top-0 z-10 flex h-full w-full items-center justify-center'>
          <Spinner loading={true} />
        </div>
      )}
      <PositionFollowers bookKey={bookKey} viewRef={viewRef} />
    </>
  );
};

export default FoliateViewer;
