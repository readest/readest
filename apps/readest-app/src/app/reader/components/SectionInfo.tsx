import clsx from 'clsx';
import React from 'react';
import { Insets } from '@/types/misc';
import { useEnv } from '@/context/EnvContext';
import { useThemeStore } from '@/store/themeStore';
import { useReaderStore } from '@/store/readerStore';
import { useBookProgressValue, usePagePreview } from '@/store/readerProgressStore';
import { useTranslation } from '@/hooks/useTranslation';
import { eventDispatcher } from '@/utils/event';
import {
  getHeaderBandGeometry,
  getMarginalInlinePadding,
  getVerticalChromeBand,
} from '@/utils/insets';
import { getBookDataAttributes } from '@/utils/book';
import {
  getChromeChip,
  getChromeFontSize,
  getChromeTextColor,
  isChromeStyled,
} from '../utils/headerFooterStyle';
import { useBookDataStore } from '@/store/bookDataStore';

interface SectionInfoProps {
  bookKey: string;
  showDoubleBorder: boolean;
  isScrolled: boolean;
  isVertical: boolean;
  isEink: boolean;
  horizontalGap: number;
  contentInsets: Insets;
  gridInsets: Insets;
  // The spread's Column Gap (px) in effect, 0 when none (getSpreadColumnGap).
  columnGap?: number;
  // A fixed-layout page that runs past the viewport (usePageOverflow).
  hidden?: boolean;
}

const SectionInfo: React.FC<SectionInfoProps> = ({
  bookKey,
  showDoubleBorder,
  isScrolled,
  isVertical,
  isEink,
  horizontalGap,
  contentInsets,
  gridInsets,
  columnGap = 0,
  hidden = false,
}) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  // Subscribed here, not in the cell: a turn into the next section re-renders the title alone.
  const liveSection = useBookProgressValue(bookKey, (p) => p.sectionLabel);
  // The page a native turn is capturing under its cover, as in ProgressBar.
  const preview = usePagePreview(bookKey);
  const section = preview ? preview.progress.sectionLabel : liveSection;
  const { hoveredBookKey, getView, getViewSettings, setHoveredBookKey } = useReaderStore();
  const { systemUIVisible, statusBarHeight, isIPhoneDuo } = useThemeStore();
  const getBookData = useBookDataStore((s) => s.getBookData);
  const viewSettings = getViewSettings(bookKey)!;
  const bookData = getBookData(bookKey);
  const topInset = Math.max(
    gridInsets.top,
    appService?.isAndroidApp && systemUIVisible ? statusBarHeight / 2 : 0,
  );
  // Negative top margins lift the band (and the scrolled-mode notch mask)
  // into the notch instead of collapsing it (#5303).
  const band = getHeaderBandGeometry(topInset, viewSettings.marginTopPx);
  const maskHeight = Math.min(topInset, band.bottom);
  const sideBand = getVerticalChromeBand(gridInsets.right, contentInsets.right - gridInsets.right);

  // The header band is reserved margin except for a fixed-layout book in
  // scrolled mode, where FoliateViewer pins scrollTop to 0 and the pages run
  // underneath it. `auto` never gives the header a chip either way; a color
  // the reader chose (#5938) paints one in both flow modes.
  const chip = getChromeChip(viewSettings, 'header', {
    isEink,
    isScrolled,
    isVertical,
    bandReserved: !isScrolled || !bookData?.isFixedLayout,
  });
  const textColor = getChromeTextColor(viewSettings, isEink);
  const fontSize = getChromeFontSize(viewSettings, isEink);
  // Once the reader styles the chrome themselves the blend has to stand down:
  // it inverts their text color, and differencing a child that carries its own
  // background paints it solid black (#5342).
  const blended = !!bookData?.isFixedLayout && !isEink && !isChromeStyled(viewSettings);

  const handleNotchClick = () => {
    if (eventDispatcher.dispatchSync('iframe-single-click')) return;
    if (isScrolled) {
      getView(bookKey)?.renderer.scrollToAnchor?.(0, 'anchor', true);
    }
  };

  const handleSectionClick = () => {
    if (eventDispatcher.dispatchSync('iframe-single-click')) return;
    setHoveredBookKey(bookKey);
  };

  return (
    <>
      <div
        className={clsx(
          // Spans the grid cell and clips down to the top inset strip so the
          // texture ::before (.notch-masked, see styles/textures.ts) shares
          // .foliate-viewer::before's paint box — background-size cover/contain
          // resolves against the element box, so a strip-sized box would
          // mis-tile at the seam (#4486). clip-path also clips hit-testing,
          // keeping the click target the inset strip only.
          'notch-area absolute inset-0 z-10',
          // Fixed-layout pages fill the screen edge to edge and their chrome
          // overlays the page (mix-blend-difference title, #4901); the opaque
          // mask would clip the document at the camera hole / status bar.
          isScrolled && !isVertical && !bookData?.isFixedLayout && 'notch-masked bg-base-100',
        )}
        role='none'
        tabIndex={-1}
        onClick={handleNotchClick}
        style={{
          clipPath: `inset(0 0 calc(100% - ${maskHeight}px) 0)`,
        }}
      />
      <div
        className={clsx(
          'sectioninfo absolute flex items-center overflow-hidden font-sans',
          // A lifted band overlaps the notch mask (z-10) and must win as the
          // later sibling — z-auto would lose to any positive z. Only when
          // lifted: an unconditional z-10 also covers the desktop HeaderBar
          // (z-auto wrapper, so even its z-20 button groups stay below) and
          // makes the toolbar unclickable.
          !isVertical && band.top < topInset && 'z-10',
          isEink
            ? 'font-normal'
            : blended
              ? 'text-white/75 mix-blend-difference font-light'
              : 'text-base-content font-light',
          isVertical ? 'writing-vertical-rl max-h-[85%] leading-tight' : 'top-0',
          hidden && 'invisible',
        )}
        role='none'
        tabIndex={-1}
        onClick={handleSectionClick}
        {...getBookDataAttributes(bookData?.book?.title, bookData?.book?.metadata)}
        style={{
          fontSize: `${fontSize}px`,
          ...(textColor ? { color: textColor } : {}),
          ...(isVertical
            ? {
                top: `${gridInsets.top + (contentInsets.top - gridInsets.top) * 1.5}px`,
                bottom: `${gridInsets.bottom + (contentInsets.bottom - gridInsets.bottom) * 1.5}px`,
                right: showDoubleBorder
                  ? `calc(${contentInsets.right}px)`
                  : `calc(${sideBand.offset}px)`,
                width: showDoubleBorder ? '32px' : `${sideBand.width}px`,
              }
            : {
                top: `${band.top}px`,
                ...(isIPhoneDuo
                  ? {
                      // Per side: a Duo status strip widens only one inset
                      // (#6307). Half the page margin past the safe-area inset,
                      // matching the paginator's gutter, or the text's edge
                      // under a Column Gap.
                      paddingLeft: getMarginalInlinePadding(
                        horizontalGap,
                        contentInsets.left + gridInsets.left,
                        columnGap,
                        gridInsets.left,
                      ),
                      paddingRight: getMarginalInlinePadding(
                        horizontalGap,
                        contentInsets.right + gridInsets.right,
                        columnGap,
                        gridInsets.right,
                      ),
                    }
                  : {
                      paddingInline: getMarginalInlinePadding(
                        horizontalGap,
                        contentInsets.left,
                        columnGap,
                      ),
                    }),
                width: '100%',
                height: `${band.height}px`,
              }),
        }}
      >
        <span
          aria-label={section ? _('Section Title') + `: ${section}` : ''}
          className={clsx(
            // With the reading ruler on, the title paints above its dim panels
            // and band (z-[5]), like the footer, while the band keeps its
            // z-auto hit-testing: a ruler handle reaching into it and the
            // handwriting canvas (a later z-auto sibling) still take their
            // input there. A blended title stays under the ruler: differenced
            // against the dimmed page it would turn gray on gray.
            'pointer-events-none text-center',
            viewSettings.readingRulerEnabled && !blended && 'z-[6]',
            isVertical ? '' : 'line-clamp-1',
            // Shrink-wraps around the title (the span is a flex item), so the
            // header never becomes the full-width opaque bar of #4157.
            chip && section && 'section-pill eink-bordered rounded-md px-1.5',
            chip?.kind === 'theme' && section && 'bg-base-100/85',
            !isVertical &&
              (hoveredBookKey == bookKey || (hoveredBookKey && appService?.isMobile)) &&
              'hidden',
          )}
          style={chip?.kind === 'custom' && section ? { backgroundColor: chip.color } : undefined}
        >
          {section || ''}
        </span>
      </div>
    </>
  );
};

export default SectionInfo;
