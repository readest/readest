import React from 'react';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { useBookDataStore } from '@/store/bookDataStore';
import { useThemeStore } from '@/store/themeStore';
import { getHorizontalInsetStyle } from '@/utils/insets';
import { FooterBarChildProps } from './types';
import { NavigationPanel } from './NavigationPanel';
import { FontLayoutPanel } from './FontLayoutPanel';
import { ColorPanel } from './ColorPanel';
import { NavigationBar } from './NavigationBar';

const MobileFooterBar: React.FC<FooterBarChildProps> = ({
  bookKey,
  gridInsets,
  actionTab,
  progressValid,
  progressFraction,
  navigationHandlers,
  forceMobileLayout,
  onSetActionTab,
}) => {
  const isMobile = forceMobileLayout || window.innerWidth < 640 || window.innerHeight < 640;
  // A fixed layout follows none of the text settings.
  const hasFontPanel = useBookDataStore((s) => !s.getBookData(bookKey)?.isFixedLayout);
  const sliderHeight = useResponsiveSize(28);
  const hasSideInset = useThemeStore((s) => s.isIPhoneDuo || !!s.navigationBarInsets);
  // iPhone Duo's status-bar strip reports as a large left/right inset (#6307),
  // as do Android's navigation buttons on a phone in landscape;
  // the bases match the panels' px-4 and the bar's px-8.
  const panelInsetStyle = getHorizontalInsetStyle(gridInsets, hasSideInset, 16);
  const barInsetStyle = getHorizontalInsetStyle(gridInsets, hasSideInset, 32);
  const bottomOffset = isMobile ? `${gridInsets.bottom * 0.33 + 64}px` : '64px';

  return (
    <>
      <ColorPanel
        bookKey={bookKey}
        actionTab={actionTab}
        bottomOffset={bottomOffset}
        forceMobileLayout={forceMobileLayout}
        insetStyle={panelInsetStyle}
      />
      <NavigationPanel
        bookKey={bookKey}
        actionTab={actionTab}
        progressFraction={progressFraction}
        progressValid={progressValid}
        navigationHandlers={navigationHandlers}
        bottomOffset={bottomOffset}
        sliderHeight={sliderHeight}
        forceMobileLayout={forceMobileLayout}
        insetStyle={panelInsetStyle}
      />
      {hasFontPanel && (
        <FontLayoutPanel
          bookKey={bookKey}
          actionTab={actionTab}
          bottomOffset={bottomOffset}
          forceMobileLayout={forceMobileLayout}
          insetStyle={panelInsetStyle}
        />
      )}
      <NavigationBar
        bookKey={bookKey}
        actionTab={actionTab}
        gridInsets={gridInsets}
        forceMobileLayout={forceMobileLayout}
        hasFontPanel={hasFontPanel}
        insetStyle={barInsetStyle}
        onSetActionTab={onSetActionTab!}
      />
    </>
  );
};

// Memoized so a footer that keeps its props (hidden, between page turns) skips
// its panels and buttons.
export default React.memo(MobileFooterBar);
