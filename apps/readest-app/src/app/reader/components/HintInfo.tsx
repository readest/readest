import clsx from 'clsx';
import React, { useEffect, useRef } from 'react';
import { Insets } from '@/types/misc';
import { useEnv } from '@/context/EnvContext';
import { useThemeStore } from '@/store/themeStore';
import { eventDispatcher } from '@/utils/event';
import { getDirFromUILanguage } from '@/utils/rtl';
import { type CornerRadii, getCornerClearance, NO_CORNERS } from '@/app/reader/utils/footerBand';
import {
  getHeaderBandGeometry,
  getMarginalInlinePadding,
  getVerticalChromeBand,
} from '@/utils/insets';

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
  // Rounded screen corners the hint runs into when it is lifted.
  cornerRadii?: CornerRadii;
}

const HintInfo: React.FC<SectionInfoProps> = ({
  bookKey,
  showDoubleBorder,
  isScrolled,
  isVertical,
  isEink,
  horizontalGap,
  contentInsets,
  gridInsets,
  columnGap = 0,
  cornerRadii = NO_CORNERS,
}) => {
  const { appService } = useEnv();
  const { systemUIVisible, statusBarHeight, isIPhoneDuo } = useThemeStore();
  const topInset = Math.max(
    gridInsets.top,
    appService?.isAndroidApp && systemUIVisible ? statusBarHeight / 2 : 0,
  );
  // The hint sits opposite the section title in the same header band, so it
  // follows the top margin exactly as SectionInfo does — a fixed 44px strip
  // dropped it below the title on any smaller margin.
  const band = getHeaderBandGeometry(topInset, contentInsets.top - gridInsets.top);
  const sideBand = getVerticalChromeBand(gridInsets.right, contentInsets.right - gridInsets.right);

  // Clear of the rounded corner on the hint's side, like the title.
  const cornerClearance = getCornerClearance(
    getDirFromUILanguage() === 'rtl' ? cornerRadii.left : cornerRadii.right,
    band.top + (band.height - (isEink ? 14 : 12)) / 2,
  );

  const [hintMessage, setHintMessage] = React.useState<string | null>(null);
  const hintTimeout = useRef(2000);
  const dismissTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleShowHint = (event: CustomEvent) => {
    const { message, bookKey: hintBookKey, timeout = 2000 } = event.detail;
    if (hintBookKey !== bookKey) return;
    setHintMessage(message);
    hintTimeout.current = timeout;
  };

  useEffect(() => {
    eventDispatcher.on('hint', handleShowHint);
    return () => {
      eventDispatcher.off('hint', handleShowHint);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (dismissTimeout.current) clearTimeout(dismissTimeout.current);
    dismissTimeout.current = setTimeout(() => setHintMessage(''), hintTimeout.current);
    return () => {
      if (dismissTimeout.current) clearTimeout(dismissTimeout.current);
    };
  }, [hintMessage]);

  return (
    <>
      {/* Display-only: without pointer-events-none the invisible inset strip
          swallows presses on text rendered inside the safe area (#5429). */}
      <div
        className={clsx(
          'pointer-events-none absolute left-0 right-0 top-0 z-10',
          hintMessage ? '' : 'bg-transparent',
        )}
        style={{
          height: `${topInset}px`,
        }}
      />
      <div
        className={clsx(
          'hintinfo pointer-events-none absolute flex items-center justify-end overflow-hidden ps-2',
          hintMessage ? '' : 'bg-transparent',
          isVertical ? 'writing-vertical-rl' : 'top-0',
          isScrolled
            ? isVertical
              ? 'h-full'
              : 'w-full'
            : isVertical
              ? 'max-h-[50%]'
              : 'max-w-[50%]',
        )}
        style={
          isVertical
            ? {
                bottom: `${gridInsets.bottom + (contentInsets.bottom - gridInsets.bottom) * 1.5}px`,
                right: showDoubleBorder
                  ? `calc(${contentInsets.right}px)`
                  : `calc(${sideBand.offset}px)`,
                width: showDoubleBorder ? '30px' : `${sideBand.width}px`,
              }
            : {
                top: `${band.top}px`,
                height: `${band.height}px`,
                insetInlineEnd: isIPhoneDuo
                  ? // The page area is inset by the grid inset on the Duo
                    // (#6307), like SectionInfo's and ProgressBar's padding.
                    getMarginalInlinePadding(
                      horizontalGap,
                      contentInsets.right + gridInsets.right,
                      columnGap,
                      gridInsets.right,
                      cornerClearance,
                    )
                  : getMarginalInlinePadding(
                      horizontalGap,
                      contentInsets.right,
                      columnGap,
                      0,
                      cornerClearance,
                    ),
              }
        }
      >
        <h2
          className={clsx(
            'text-center font-sans line-clamp-1',
            isEink ? 'text-sm font-normal' : 'text-base-content text-xs font-light',
          )}
        >
          {hintMessage || ''}
        </h2>
      </div>
    </>
  );
};

export default HintInfo;
