import React, { useEffect, useState } from 'react';
import { MdOutlineAutoMode } from 'react-icons/md';
import { MdOutlineTextRotationNone, MdTextRotateVertical } from 'react-icons/md';
import { TbTextDirectionRtl } from 'react-icons/tb';

import { useEnv } from '@/context/EnvContext';
import { useReaderStore } from '@/store/readerStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useThemeStore } from '@/store/themeStore';
import { useTranslation } from '@/hooks/useTranslation';
import { useResetViewSettings } from '@/hooks/useResetSettings';
import { getUserLang, isCJKEnv } from '@/utils/misc';
import { applyViewportUnits, getStyles } from '@/utils/style';
import { getDirection } from '@/libs/document';
import { getMaxInlineSize } from '@/utils/config';
import { saveViewSettings } from '@/helpers/settings';
import { getBookDirFromWritingMode, getBookLangCode } from '@/utils/book';
import { MIGHT_BE_RTL_LANGS } from '@/services/constants';
import { isHexColor } from '@/app/reader/utils/headerFooterStyle';
import { SettingsPanelPanelProp } from './SettingsDialog';
import {
  BoxedList,
  SettingLabel,
  SettingsRow,
  SettingsSelect,
  SettingsSwitchRow,
} from './primitives';
import NumberInput from './NumberInput';
import ColorInput from './theme/ColorInput';
import { Toggle } from '../primitives/toggle';

const LayoutPanel: React.FC<SettingsPanelPanelProp> = ({ bookKey, onRegisterReset }) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const { settings } = useSettingsStore();
  const { getView, getViewSettings, getGridInsets } = useReaderStore();
  const { setViewSettings, recreateViewer } = useReaderStore();
  const { getBookData } = useBookDataStore();
  const viewSettings = getViewSettings(bookKey) || settings.globalViewSettings;

  const view = getView(bookKey);
  const bookData = getBookData(bookKey);
  const gridInsets = getGridInsets(bookKey) || { top: 0, bottom: 0, left: 0, right: 0 };
  const screenInsets = useThemeStore((state) => state.safeAreaInsets);

  const [paragraphMargin, setParagraphMargin] = useState(viewSettings.paragraphMargin);
  const [lineHeight, setLineHeight] = useState(viewSettings.lineHeight);
  const [wordSpacing, setWordSpacing] = useState(viewSettings.wordSpacing);
  const [letterSpacing, setLetterSpacing] = useState(viewSettings.letterSpacing);
  const [textIndent, setTextIndent] = useState(viewSettings.textIndent!);
  const [fullJustification, setFullJustification] = useState(viewSettings.fullJustification);
  const [hyphenation, setHyphenation] = useState(viewSettings.hyphenation);
  const [removeBlankLines, setRemoveBlankLines] = useState(viewSettings.removeBlankLines);
  const [marginTopPx, setMarginTopPx] = useState(viewSettings.marginPx || viewSettings.marginTopPx);
  const [marginBottomPx, setMarginBottomPx] = useState(viewSettings.marginBottomPx);
  const [marginLeftPx, setMarginLeftPx] = useState(viewSettings.marginLeftPx);
  const [marginRightPx, setMarginRightPx] = useState(viewSettings.marginRightPx);
  const [compactMarginTopPx, setCompactMarginTopPx] = useState(
    viewSettings.compactMarginPx || viewSettings.compactMarginTopPx,
  );
  const [compactMarginBottomPx, setCompactMarginBottomPx] = useState(
    viewSettings.compactMarginBottomPx,
  );
  const [gapPercent, setGapPercent] = useState(viewSettings.gapPercent);
  const [columnGapPx, setColumnGapPx] = useState(viewSettings.columnGapPx);
  const [compactMarginLeftPx, setCompactMarginLeftPx] = useState(viewSettings.compactMarginLeftPx);
  const [compactMarginRightPx, setCompactMarginRightPx] = useState(
    viewSettings.compactMarginRightPx,
  );
  const [maxColumnCount, setMaxColumnCount] = useState(viewSettings.maxColumnCount);
  const [maxInlineSize, setMaxInlineSize] = useState(viewSettings.maxInlineSize);
  const [maxBlockSize, setMaxBlockSize] = useState(viewSettings.maxBlockSize);
  const [writingMode, setWritingMode] = useState(viewSettings.writingMode);
  const [overrideLayout, setOverrideLayout] = useState(viewSettings.overrideLayout);
  const [useBookLayout, setUseBookLayout] = useState(viewSettings.useBookLayout);
  const [doubleBorder, setDoubleBorder] = useState(viewSettings.doubleBorder);
  const [borderColor, setBorderColor] = useState(viewSettings.borderColor);
  const [showHeader, setShowHeader] = useState(viewSettings.showHeader);
  const [showFooter, setShowFooter] = useState(viewSettings.showFooter);
  const [showRemainingTime, setShowRemainingTime] = useState(viewSettings.showRemainingTime);
  const [showRemainingPages, setShowRemainingPages] = useState(viewSettings.showRemainingPages);
  const [showProgressInfo, setShowProgressInfo] = useState(viewSettings.showProgressInfo);
  const [showStickyProgressBar, setShowStickyProgressBar] = useState(
    viewSettings.showStickyProgressBar,
  );
  const [solidScrolledFooter, setSolidScrolledFooter] = useState(viewSettings.solidScrolledFooter);
  const [showCurrentTime, setShowCurrentTime] = useState(viewSettings.showCurrentTime);
  const [use24HourClock, setUse24HourClock] = useState(viewSettings.use24HourClock);
  const [showCurrentBatteryStatus, setShowCurrentBatteryStatus] = useState(
    viewSettings.showCurrentBatteryStatus,
  );
  const [showBatteryPercentage, setShowBatteryPercentage] = useState(
    viewSettings.showBatteryPercentage,
  );
  const [progressStyle, setProgressStyle] = useState(viewSettings.progressStyle);
  const [referencePageCount, setReferencePageCount] = useState(viewSettings.referencePageCount);
  const [chineseNumerals, setChineseNumerals] = useState(viewSettings.chineseNumerals);
  const [headerFooterFontSize, setHeaderFooterFontSize] = useState(
    viewSettings.headerFooterFontSize,
  );
  const [headerFooterTextColor, setHeaderFooterTextColor] = useState(
    viewSettings.headerFooterTextColor,
  );
  const [headerFooterBackground, setHeaderFooterBackground] = useState(
    viewSettings.headerFooterBackground,
  );
  const [headerFooterBgOpacity, setHeaderFooterBgOpacity] = useState(
    viewSettings.headerFooterBgOpacity,
  );
  // The stored fields carry both the mode and the color, so the last hex the
  // reader picked has to survive a trip through Auto/None to come back on the
  // next Custom without resetting to gray.
  const [lastTextColor, setLastTextColor] = useState(
    isHexColor(viewSettings.headerFooterTextColor) ? viewSettings.headerFooterTextColor : '#808080',
  );
  const [lastBgColor, setLastBgColor] = useState(
    isHexColor(viewSettings.headerFooterBackground)
      ? viewSettings.headerFooterBackground
      : '#808080',
  );

  const resetToDefaults = useResetViewSettings();

  const handleReset = () => {
    resetToDefaults({
      paragraphMargin: setParagraphMargin,
      lineHeight: setLineHeight,
      wordSpacing: setWordSpacing,
      letterSpacing: setLetterSpacing,
      textIndent: setTextIndent,
      fullJustification: setFullJustification,
      hyphenation: setHyphenation,
      removeBlankLines: setRemoveBlankLines,
      marginTopPx: setMarginTopPx,
      marginBottomPx: setMarginBottomPx,
      marginLeftPx: setMarginLeftPx,
      marginRightPx: setMarginRightPx,
      compactMarginTopPx: setCompactMarginTopPx,
      compactMarginBottomPx: setCompactMarginBottomPx,
      compactMarginLeftPx: setCompactMarginLeftPx,
      compactMarginRightPx: setCompactMarginRightPx,
      gapPercent: setGapPercent,
      columnGapPx: setColumnGapPx,
      maxColumnCount: setMaxColumnCount,
      maxInlineSize: setMaxInlineSize,
      maxBlockSize: setMaxBlockSize,
      overrideLayout: setOverrideLayout,
      useBookLayout: setUseBookLayout,
      doubleBorder: setDoubleBorder,
      borderColor: setBorderColor,
      showHeader: setShowHeader,
      showFooter: setShowFooter,
      showRemainingTime: setShowRemainingTime,
      showRemainingPages: setShowRemainingPages,
      showProgressInfo: setShowProgressInfo,
      chineseNumerals: setChineseNumerals,
      showStickyProgressBar: setShowStickyProgressBar,
      solidScrolledFooter: setSolidScrolledFooter,
      showCurrentTime: setShowCurrentTime,
      use24HourClock: setUse24HourClock,
      showCurrentBatteryStatus: setShowCurrentBatteryStatus,
      showBatteryPercentage: setShowBatteryPercentage,
      headerFooterFontSize: setHeaderFooterFontSize,
      headerFooterTextColor: setHeaderFooterTextColor,
      headerFooterBackground: setHeaderFooterBackground,
      headerFooterBgOpacity: setHeaderFooterBgOpacity,
    });
  };

  useEffect(() => {
    onRegisterReset(handleReset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (paragraphMargin === viewSettings.paragraphMargin) return;
    saveViewSettings(envConfig, bookKey, 'paragraphMargin', paragraphMargin);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paragraphMargin]);

  useEffect(() => {
    if (lineHeight === viewSettings.lineHeight) return;
    saveViewSettings(envConfig, bookKey, 'lineHeight', lineHeight);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lineHeight]);

  useEffect(() => {
    if (wordSpacing === viewSettings.wordSpacing) return;
    saveViewSettings(envConfig, bookKey, 'wordSpacing', wordSpacing);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wordSpacing]);

  useEffect(() => {
    if (letterSpacing === viewSettings.letterSpacing) return;
    saveViewSettings(envConfig, bookKey, 'letterSpacing', letterSpacing);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [letterSpacing]);

  useEffect(() => {
    if (textIndent === viewSettings.textIndent) return;
    saveViewSettings(envConfig, bookKey, 'textIndent', textIndent);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [textIndent]);

  useEffect(() => {
    if (fullJustification === viewSettings.fullJustification) return;
    saveViewSettings(envConfig, bookKey, 'fullJustification', fullJustification);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fullJustification]);

  useEffect(() => {
    if (hyphenation === viewSettings.hyphenation) return;
    saveViewSettings(envConfig, bookKey, 'hyphenation', hyphenation);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hyphenation]);

  // Per book: the global write is skipped. The book reloads because the
  // option rewrites its sections as they load.
  useEffect(() => {
    if (removeBlankLines === viewSettings.removeBlankLines) return;
    saveViewSettings(envConfig, bookKey, 'removeBlankLines', removeBlankLines, true, false).then(
      () => recreateViewer(envConfig, bookKey),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [removeBlankLines]);

  useEffect(() => {
    if (marginTopPx === viewSettings.marginTopPx) return;
    if (viewSettings.marginPx !== undefined) {
      saveViewSettings(envConfig, bookKey, 'marginPx', undefined, false, false);
    }
    saveViewSettings(envConfig, bookKey, 'marginTopPx', marginTopPx, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marginTopPx]);

  useEffect(() => {
    if (marginBottomPx === viewSettings.marginBottomPx) return;
    if (viewSettings.marginPx !== undefined) {
      saveViewSettings(envConfig, bookKey, 'marginPx', undefined, false, false);
    }
    saveViewSettings(envConfig, bookKey, 'marginBottomPx', marginBottomPx, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marginBottomPx]);

  useEffect(() => {
    if (marginRightPx === viewSettings.marginRightPx) return;
    if (viewSettings.marginPx !== undefined) {
      saveViewSettings(envConfig, bookKey, 'marginPx', undefined, false, false);
    }
    saveViewSettings(envConfig, bookKey, 'marginRightPx', marginRightPx, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marginRightPx]);

  useEffect(() => {
    if (marginLeftPx === viewSettings.marginLeftPx) return;
    if (viewSettings.marginPx !== undefined) {
      saveViewSettings(envConfig, bookKey, 'marginPx', undefined, false, false);
    }
    saveViewSettings(envConfig, bookKey, 'marginLeftPx', marginLeftPx, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marginLeftPx]);

  useEffect(() => {
    if (compactMarginTopPx === viewSettings.compactMarginTopPx) return;
    if (viewSettings.compactMarginPx !== undefined) {
      saveViewSettings(envConfig, bookKey, 'compactMarginPx', undefined, false, false);
    }
    saveViewSettings(envConfig, bookKey, 'compactMarginTopPx', compactMarginTopPx, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compactMarginTopPx]);

  useEffect(() => {
    if (compactMarginBottomPx === viewSettings.compactMarginBottomPx) return;
    if (viewSettings.compactMarginPx !== undefined) {
      saveViewSettings(envConfig, bookKey, 'compactMarginPx', undefined, false, false);
    }
    saveViewSettings(
      envConfig,
      bookKey,
      'compactMarginBottomPx',
      compactMarginBottomPx,
      false,
      false,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compactMarginBottomPx]);

  useEffect(() => {
    if (compactMarginRightPx === viewSettings.compactMarginRightPx) return;
    if (viewSettings.compactMarginPx !== undefined) {
      saveViewSettings(envConfig, bookKey, 'compactMarginPx', undefined, false, false);
    }
    saveViewSettings(
      envConfig,
      bookKey,
      'compactMarginRightPx',
      compactMarginRightPx,
      false,
      false,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compactMarginRightPx]);

  useEffect(() => {
    if (compactMarginLeftPx === viewSettings.compactMarginLeftPx) return;
    if (viewSettings.compactMarginPx !== undefined) {
      saveViewSettings(envConfig, bookKey, 'compactMarginPx', undefined, false, false);
    }
    saveViewSettings(envConfig, bookKey, 'compactMarginLeftPx', compactMarginLeftPx, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compactMarginLeftPx]);

  useEffect(() => {
    if (gapPercent === viewSettings.gapPercent) return;
    saveViewSettings(envConfig, bookKey, 'gapPercent', gapPercent, false, false);
    view?.renderer.setAttribute('gap', `${gapPercent}%`);
    if (viewSettings.scrolled) {
      view?.renderer.setAttribute('flow', 'scrolled');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gapPercent]);

  useEffect(() => {
    if (columnGapPx === viewSettings.columnGapPx) return;
    saveViewSettings(envConfig, bookKey, 'columnGapPx', columnGapPx, false, false);
    if (columnGapPx > 0) {
      view?.renderer.setAttribute('column-gap', `${columnGapPx}px`);
    } else {
      view?.renderer.removeAttribute('column-gap');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columnGapPx]);

  useEffect(() => {
    if (maxColumnCount === viewSettings.maxColumnCount) return;
    saveViewSettings(envConfig, bookKey, 'maxColumnCount', maxColumnCount, false, false);
    const newViewSettings = getViewSettings(bookKey)!;
    view?.renderer.setAttribute('max-column-count', maxColumnCount);
    view?.renderer.setAttribute('max-inline-size', `${getMaxInlineSize(newViewSettings)}px`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [maxColumnCount]);

  useEffect(() => {
    if (maxInlineSize === viewSettings.maxInlineSize) return;
    saveViewSettings(envConfig, bookKey, 'maxInlineSize', maxInlineSize, false, false);
    const newViewSettings = getViewSettings(bookKey)!;
    view?.renderer.setAttribute('max-inline-size', `${getMaxInlineSize(newViewSettings)}px`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [maxInlineSize]);

  useEffect(() => {
    if (maxBlockSize === viewSettings.maxBlockSize) return;
    saveViewSettings(envConfig, bookKey, 'maxBlockSize', maxBlockSize, false, false);
    view?.renderer.setAttribute('max-block-size', `${maxBlockSize}px`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [maxBlockSize]);

  useEffect(() => {
    if (writingMode === viewSettings.writingMode) return;
    // global settings are not supported for writing mode
    const prevWritingMode = viewSettings.writingMode;
    // The renderer reads the direction only as the book opens, and only the
    // file says which one Default is.
    const turnsAround = view?.book.dir === 'rtl' || writingMode === 'auto';
    if (writingMode.includes('vertical')) {
      viewSettings.vertical = true;
    } else {
      viewSettings.vertical = false;
    }
    saveViewSettings(envConfig, bookKey, 'writingMode', writingMode, true).then(() => {
      if (view) {
        const newViewSettings = getViewSettings(bookKey)!;
        view.renderer.setStyles?.(getStyles(newViewSettings));
        view.book.dir = getBookDirFromWritingMode(writingMode);
        // The open sections turn without reloading, so their vh basis
        // follows the new direction here (#8734).
        for (const { doc } of view.renderer.getContents()) {
          const vertical = !!doc.body && getDirection(doc).vertical;
          applyViewportUnits(doc, view.clientWidth, view.clientHeight, vertical);
        }
      }
      if (
        prevWritingMode !== writingMode &&
        (turnsAround ||
          ['horizontal-rl', 'vertical-rl'].includes(writingMode) ||
          ['horizontal-rl', 'vertical-rl'].includes(prevWritingMode))
      ) {
        recreateViewer(envConfig, bookKey);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [writingMode]);

  useEffect(() => {
    if (overrideLayout === viewSettings.overrideLayout) return;
    saveViewSettings(envConfig, bookKey, 'overrideLayout', overrideLayout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overrideLayout]);

  useEffect(() => {
    if (useBookLayout === viewSettings.useBookLayout) return;
    saveViewSettings(envConfig, bookKey, 'useBookLayout', useBookLayout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useBookLayout]);

  useEffect(() => {
    if (doubleBorder === viewSettings.doubleBorder) return;
    saveViewSettings(envConfig, bookKey, 'doubleBorder', doubleBorder, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doubleBorder]);

  useEffect(() => {
    if (borderColor === viewSettings.borderColor) return;
    saveViewSettings(envConfig, bookKey, 'borderColor', borderColor, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [borderColor]);

  useEffect(() => {
    if (showRemainingTime === viewSettings.showRemainingTime) return;
    saveViewSettings(envConfig, bookKey, 'showRemainingTime', showRemainingTime, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showRemainingTime]);

  useEffect(() => {
    if (showRemainingPages === viewSettings.showRemainingPages) return;
    saveViewSettings(envConfig, bookKey, 'showRemainingPages', showRemainingPages, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showRemainingPages]);

  useEffect(() => {
    if (showProgressInfo === viewSettings.showProgressInfo) return;
    saveViewSettings(envConfig, bookKey, 'showProgressInfo', showProgressInfo, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showProgressInfo]);

  useEffect(() => {
    if (showStickyProgressBar === viewSettings.showStickyProgressBar) return;
    saveViewSettings(
      envConfig,
      bookKey,
      'showStickyProgressBar',
      showStickyProgressBar,
      false,
      false,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showStickyProgressBar]);

  useEffect(() => {
    if (solidScrolledFooter === viewSettings.solidScrolledFooter) return;
    saveViewSettings(envConfig, bookKey, 'solidScrolledFooter', solidScrolledFooter, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [solidScrolledFooter]);

  useEffect(() => {
    if (showCurrentTime === viewSettings.showCurrentTime) return;
    saveViewSettings(envConfig, bookKey, 'showCurrentTime', showCurrentTime, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showCurrentTime]);

  useEffect(() => {
    if (use24HourClock === viewSettings.use24HourClock) return;
    saveViewSettings(envConfig, bookKey, 'use24HourClock', use24HourClock, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [use24HourClock]);

  useEffect(() => {
    if (showCurrentBatteryStatus === viewSettings.showCurrentBatteryStatus) return;
    saveViewSettings(
      envConfig,
      bookKey,
      'showCurrentBatteryStatus',
      showCurrentBatteryStatus,
      false,
      false,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showCurrentBatteryStatus]);

  useEffect(() => {
    if (showBatteryPercentage === viewSettings.showBatteryPercentage) return;
    saveViewSettings(
      envConfig,
      bookKey,
      'showBatteryPercentage',
      showBatteryPercentage,
      false,
      false,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showBatteryPercentage]);

  useEffect(() => {
    if (progressStyle === viewSettings.progressStyle) return;
    saveViewSettings(envConfig, bookKey, 'progressStyle', progressStyle, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progressStyle]);

  useEffect(() => {
    if (referencePageCount === viewSettings.referencePageCount) return;
    saveViewSettings(envConfig, bookKey, 'referencePageCount', referencePageCount, true, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [referencePageCount]);

  useEffect(() => {
    if (chineseNumerals === viewSettings.chineseNumerals) return;
    saveViewSettings(envConfig, bookKey, 'chineseNumerals', chineseNumerals, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chineseNumerals]);

  useEffect(() => {
    if (headerFooterFontSize === viewSettings.headerFooterFontSize) return;
    saveViewSettings(
      envConfig,
      bookKey,
      'headerFooterFontSize',
      headerFooterFontSize,
      false,
      false,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [headerFooterFontSize]);

  useEffect(() => {
    if (headerFooterTextColor === viewSettings.headerFooterTextColor) return;
    saveViewSettings(
      envConfig,
      bookKey,
      'headerFooterTextColor',
      headerFooterTextColor,
      false,
      false,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [headerFooterTextColor]);

  useEffect(() => {
    if (headerFooterBackground === viewSettings.headerFooterBackground) return;
    saveViewSettings(
      envConfig,
      bookKey,
      'headerFooterBackground',
      headerFooterBackground,
      false,
      false,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [headerFooterBackground]);

  useEffect(() => {
    if (headerFooterBgOpacity === viewSettings.headerFooterBgOpacity) return;
    saveViewSettings(
      envConfig,
      bookKey,
      'headerFooterBgOpacity',
      headerFooterBgOpacity,
      false,
      false,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [headerFooterBgOpacity]);

  useEffect(() => {
    if (showHeader === viewSettings.showHeader) return;
    if (showHeader && !viewSettings.vertical) {
      const minMarginTop = Math.max(0, Math.round((44 - gridInsets.top) / 4) * 4);
      viewSettings.marginTopPx = Math.max(viewSettings.marginTopPx, minMarginTop);
      setMarginTopPx(viewSettings.marginTopPx);
      setViewSettings(bookKey, viewSettings);
    } else if (!showHeader && !viewSettings.vertical) {
      // Without the header the margin counts from the edge of the screen, so the
      // page starts below a Dynamic Island. It can be made smaller again.
      const topInset = bookKey ? gridInsets.top : (screenInsets?.top ?? 0);
      setCompactMarginTopPx(Math.max(compactMarginTopPx, Math.ceil(topInset / 4) * 4));
    }
    saveViewSettings(envConfig, bookKey, 'showHeader', showHeader, false, false);
    // Margin and gap settings will be applied in FoliateViewer
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showHeader]);

  useEffect(() => {
    if (showFooter === viewSettings.showFooter) return;
    if (showFooter && !viewSettings.vertical) {
      const minMarginBottom = Math.max(0, Math.round((44 - gridInsets.bottom) / 4) * 4);
      viewSettings.marginBottomPx = Math.max(viewSettings.marginBottomPx, minMarginBottom);
      setMarginBottomPx(viewSettings.marginBottomPx);
      setViewSettings(bookKey, viewSettings);
    }
    saveViewSettings(envConfig, bookKey, 'showFooter', showFooter, false, false);
    // Margin and gap settings will be applied in FoliateViewer
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showFooter]);

  const langCode = getBookLangCode(bookData?.bookDoc?.metadata?.language);
  const mightBeRTLBook = MIGHT_BE_RTL_LANGS.includes(langCode) || isCJKEnv();
  const isVertical = viewSettings.vertical || writingMode.includes('vertical');

  return (
    <div className='my-4 w-full space-y-6'>
      <div
        data-setting-id='settings.layout.overrideBookLayout'
        className='flex items-center justify-between px-4'
      >
        <SettingLabel>{_('Override Book Layout')}</SettingLabel>
        <Toggle checked={overrideLayout} onChange={() => setOverrideLayout(!overrideLayout)} />
      </div>
      {mightBeRTLBook && (
        <div
          data-setting-id='settings.layout.writingMode'
          className='flex items-center justify-between px-4'
        >
          <SettingLabel>{_('Writing Mode')}</SettingLabel>
          <div className='flex gap-4'>
            <button
              title={_('Default')}
              className={`btn btn-ghost btn-circle btn-sm ${writingMode === 'auto' ? 'btn-active bg-base-300 eink-bordered' : ''}`}
              onClick={() => setWritingMode('auto')}
            >
              <MdOutlineAutoMode />
            </button>

            <button
              title={_('Horizontal Direction')}
              className={`btn btn-ghost btn-circle btn-sm ${writingMode === 'horizontal-tb' ? 'btn-active bg-base-300 eink-bordered' : ''}`}
              onClick={() => setWritingMode('horizontal-tb')}
            >
              <MdOutlineTextRotationNone />
            </button>

            <button
              title={_('Vertical Direction')}
              className={`btn btn-ghost btn-circle btn-sm ${writingMode === 'vertical-rl' ? 'btn-active bg-base-300 eink-bordered' : ''}`}
              onClick={() => setWritingMode('vertical-rl')}
            >
              <MdTextRotateVertical />
            </button>

            <button
              title={_('RTL Direction')}
              className={`btn btn-ghost btn-circle btn-sm ${writingMode === 'horizontal-rl' ? 'btn-active bg-base-300 eink-bordered' : ''}`}
              onClick={() => setWritingMode('horizontal-rl')}
            >
              <TbTextDirectionRtl />
            </button>
          </div>
        </div>
      )}

      {viewSettings.vertical && (
        <BoxedList title={_('Border Frame')} data-setting-id='settings.layout.borderFrame'>
          <SettingsSwitchRow
            label={_('Double Border')}
            checked={doubleBorder}
            onChange={() => setDoubleBorder(!doubleBorder)}
          />
          <SettingsRow label={_('Border Color')}>
            <div className='flex gap-4'>
              <button
                className={`btn btn-circle btn-sm bg-red-300 hover:bg-red-500 ${borderColor === 'red' ? 'btn-active bg-red-500!' : ''}`}
                onClick={() => setBorderColor('red')}
              ></button>
              <button
                className={`btn btn-circle btn-sm bg-black/50 hover:bg-black ${borderColor === 'black' ? 'btn-active bg-black!' : ''}`}
                onClick={() => setBorderColor('black')}
              ></button>
            </div>
          </SettingsRow>
        </BoxedList>
      )}

      <BoxedList title={_('Paragraph')}>
        <SettingsSwitchRow
          label={_('Use Book Layout')}
          checked={useBookLayout}
          onChange={() => setUseBookLayout(!useBookLayout)}
          data-setting-id='settings.layout.useBookLayout'
        />
        <NumberInput
          label={_('Paragraph Margin')}
          value={paragraphMargin}
          onChange={setParagraphMargin}
          disabled={useBookLayout}
          min={0}
          max={4}
          step={0.1}
          data-setting-id='settings.layout.paragraphMargin'
        />
        <NumberInput
          label={_('Line Spacing')}
          value={lineHeight}
          onChange={setLineHeight}
          disabled={useBookLayout}
          min={1.0}
          max={3.0}
          step={0.1}
          data-setting-id='settings.layout.lineSpacing'
        />
        {langCode !== 'zh' && (
          <NumberInput
            label={_('Word Spacing')}
            value={wordSpacing}
            onChange={setWordSpacing}
            disabled={useBookLayout}
            min={-4}
            max={8}
            step={0.5}
            data-setting-id='settings.layout.wordSpacing'
          />
        )}
        <NumberInput
          label={_('Letter Spacing')}
          value={letterSpacing}
          onChange={setLetterSpacing}
          disabled={useBookLayout}
          min={-2}
          max={4}
          step={0.5}
          data-setting-id='settings.layout.letterSpacing'
        />
        <NumberInput
          label={_('Text Indent')}
          value={textIndent}
          onChange={setTextIndent}
          disabled={useBookLayout}
          min={-2}
          max={4}
          step={1}
          data-setting-id='settings.layout.paragraphIndent'
        />
        <SettingsSwitchRow
          label={_('Full Justification')}
          checked={fullJustification}
          disabled={useBookLayout}
          onChange={() => setFullJustification(!fullJustification)}
          data-setting-id='settings.layout.fullJustification'
        />
        <SettingsSwitchRow
          label={_('Hyphenation')}
          checked={hyphenation}
          disabled={useBookLayout}
          onChange={() => setHyphenation(!hyphenation)}
          data-setting-id='settings.layout.hyphenation'
        />
        <SettingsSwitchRow
          label={_('Remove Blank Lines')}
          description={_('Hide empty lines between paragraphs in this book.')}
          checked={removeBlankLines}
          disabled={!bookData?.book || bookData.isFixedLayout}
          onChange={() => setRemoveBlankLines(!removeBlankLines)}
          data-setting-id='settings.layout.removeBlankLines'
        />
      </BoxedList>

      <BoxedList title={_('Page')} data-setting-id='settings.layout.pageMargins'>
        <NumberInput
          label={_('Top Margin (px)')}
          value={showHeader && !isVertical ? marginTopPx : compactMarginTopPx}
          onChange={showHeader && !isVertical ? setMarginTopPx : setCompactMarginTopPx}
          min={
            showHeader && !isVertical
              ? Math.max(0, Math.round((16 - gridInsets.top) / 4) * 4) - gridInsets.top
              : 0
          }
          max={144}
          step={4}
        />
        <NumberInput
          label={_('Bottom Margin (px)')}
          value={showFooter && !isVertical ? marginBottomPx : compactMarginBottomPx}
          onChange={showFooter && !isVertical ? setMarginBottomPx : setCompactMarginBottomPx}
          min={
            showFooter && !isVertical
              ? Math.max(0, Math.round((16 - gridInsets.bottom) / 4) * 4) - gridInsets.bottom
              : 0
          }
          max={144}
          step={4}
        />
        <NumberInput
          label={_('Left Margin (px)')}
          value={showFooter && isVertical ? marginLeftPx : compactMarginLeftPx}
          onChange={showFooter && isVertical ? setMarginLeftPx : setCompactMarginLeftPx}
          min={0}
          max={144}
          step={4}
        />
        <NumberInput
          label={_('Right Margin (px)')}
          value={showHeader && isVertical ? marginRightPx : compactMarginRightPx}
          onChange={showHeader && isVertical ? setMarginRightPx : setCompactMarginRightPx}
          min={0}
          max={144}
          step={4}
        />
        <NumberInput
          label={_('Additional Margin (%)')}
          value={gapPercent}
          onChange={setGapPercent}
          min={0}
          max={30}
          data-setting-id='settings.layout.pageGap'
        />
        <NumberInput
          label={_('Column Gap (px)')}
          value={columnGapPx}
          onChange={setColumnGapPx}
          min={0}
          max={200}
          step={4}
          disabled={isVertical}
          data-setting-id='settings.layout.columnGap'
        />
        <NumberInput
          label={_('Maximum Number of Columns')}
          value={maxColumnCount}
          onChange={setMaxColumnCount}
          min={1}
          max={4}
          data-setting-id='settings.layout.maxColumnCount'
        />
        <NumberInput
          label={viewSettings.vertical ? _('Maximum Column Height') : _('Maximum Column Width')}
          value={maxInlineSize}
          onChange={setMaxInlineSize}
          disabled={false}
          min={200}
          max={9999}
          step={50}
          data-setting-id='settings.layout.maxInlineSize'
        />
        <NumberInput
          label={viewSettings.vertical ? _('Maximum Column Width') : _('Maximum Column Height')}
          value={maxBlockSize}
          onChange={setMaxBlockSize}
          disabled={false}
          min={400}
          max={9999}
          step={50}
          data-setting-id='settings.layout.maxBlockSize'
        />
      </BoxedList>

      <BoxedList title={_('Header & Footer')} data-setting-id='settings.layout.showHeader'>
        <SettingsSwitchRow
          label={_('Show Header')}
          checked={showHeader}
          onChange={() => setShowHeader(!showHeader)}
        />
        <SettingsSwitchRow
          label={_('Show Footer')}
          checked={showFooter}
          onChange={() => setShowFooter(!showFooter)}
          data-setting-id='settings.layout.showFooter'
        />
        <SettingsSwitchRow
          label={_('Remaining Time')}
          checked={showRemainingTime}
          disabled={!showFooter}
          onChange={() => setShowRemainingTime(!showRemainingTime)}
        />
        <SettingsSwitchRow
          label={_('Remaining Pages')}
          checked={showRemainingPages}
          disabled={!showFooter}
          onChange={() => setShowRemainingPages(!showRemainingPages)}
        />
        <SettingsSwitchRow
          label={_('Reading Progress')}
          checked={showProgressInfo}
          disabled={!showFooter}
          onChange={() => setShowProgressInfo(!showProgressInfo)}
        />
        <SettingsRow
          label={_('Reading Progress Style')}
          data-setting-id='settings.layout.progressDisplay'
        >
          <SettingsSelect
            value={progressStyle}
            onChange={(e) => setProgressStyle(e.target.value as 'percentage' | 'fraction')}
            ariaLabel={_('Reading Progress Style')}
            options={[
              { value: 'fraction', label: _('Page Number') },
              { value: 'percentage', label: _('Percentage') },
              { value: 'reference', label: _('Reference Pages') },
            ]}
            disabled={!showProgressInfo}
          />
        </SettingsRow>
        {progressStyle === 'reference' && !bookData?.bookDoc?.pageList?.length && (
          <NumberInput
            label={_('Reference Page Count')}
            value={referencePageCount}
            onChange={setReferencePageCount}
            disabled={!showProgressInfo}
            min={0}
            max={10000}
            data-setting-id='settings.layout.referencePageCount'
          />
        )}
        {isVertical && getUserLang() === 'zh' && (
          <SettingsSwitchRow
            label={_('Chinese Numerals')}
            checked={chineseNumerals}
            disabled={!showFooter}
            onChange={() => setChineseNumerals(!chineseNumerals)}
          />
        )}
        <SettingsSwitchRow
          label={_('Progress Bar')}
          checked={showStickyProgressBar}
          disabled={!showFooter}
          onChange={() => setShowStickyProgressBar(!showStickyProgressBar)}
          data-setting-id='settings.layout.showStickyProgressBar'
        />
        <SettingsSwitchRow
          label={_('Solid Footer in Scrolled Mode')}
          checked={solidScrolledFooter}
          disabled={!showFooter}
          onChange={() => setSolidScrolledFooter(!solidScrolledFooter)}
          data-setting-id='settings.layout.solidScrolledFooter'
        />
        <SettingsSwitchRow
          label={_('Current Time')}
          checked={showCurrentTime}
          disabled={!showFooter}
          onChange={() => setShowCurrentTime(!showCurrentTime)}
        />
        {showCurrentTime && (
          <SettingsSwitchRow
            label={_('Use 24 Hour Clock')}
            checked={use24HourClock}
            disabled={!showFooter}
            onChange={() => setUse24HourClock(!use24HourClock)}
          />
        )}
        <SettingsSwitchRow
          label={_('Battery Status')}
          checked={showCurrentBatteryStatus}
          disabled={!showFooter}
          onChange={() => setShowCurrentBatteryStatus(!showCurrentBatteryStatus)}
        />
        <SettingsSwitchRow
          label={_('Battery Percentage')}
          checked={showBatteryPercentage}
          disabled={!showFooter || !showCurrentBatteryStatus}
          onChange={() => setShowBatteryPercentage(!showBatteryPercentage)}
        />
        <NumberInput
          label={_('Font Size')}
          value={headerFooterFontSize}
          onChange={setHeaderFooterFontSize}
          min={8}
          max={24}
          data-setting-id='settings.layout.headerFooterFontSize'
        />
        {/* Swatch and select are siblings, not nested together in a wrapper:
            the select's own `max-w-[60%]` resolves against its containing
            block, so a shared wrapper shrinks it until the labels truncate.
            `ms-auto` collapses the free space the row's `justify-between`
            would otherwise put in front of the swatch, so swatches line up
            across rows instead of following each label's width. */}
        <SettingsRow label={_('Text Color')}>
          {isHexColor(headerFooterTextColor) && (
            <div className='ms-auto'>
              <ColorInput
                label={_('Text Color')}
                value={headerFooterTextColor}
                onChange={(color) => {
                  setLastTextColor(color);
                  setHeaderFooterTextColor(color);
                }}
                pickerPosition='right'
              />
            </div>
          )}
          <SettingsSelect
            value={isHexColor(headerFooterTextColor) ? 'custom' : 'auto'}
            onChange={(e) =>
              setHeaderFooterTextColor(e.target.value === 'custom' ? lastTextColor : '')
            }
            ariaLabel={_('Text Color')}
            options={[
              { value: 'auto', label: _('Auto') },
              { value: 'custom', label: _('Custom') },
            ]}
          />
        </SettingsRow>
        <SettingsRow
          label={_('Background Color')}
          data-setting-id='settings.layout.headerFooterBackground'
        >
          {isHexColor(headerFooterBackground) && (
            <div className='ms-auto'>
              <ColorInput
                label={_('Background Color')}
                value={headerFooterBackground}
                onChange={(color) => {
                  setLastBgColor(color);
                  setHeaderFooterBackground(color);
                }}
                pickerPosition='right'
              />
            </div>
          )}
          <SettingsSelect
            value={isHexColor(headerFooterBackground) ? 'custom' : headerFooterBackground}
            onChange={(e) =>
              setHeaderFooterBackground(e.target.value === 'custom' ? lastBgColor : e.target.value)
            }
            ariaLabel={_('Background Color')}
            options={[
              { value: 'auto', label: _('Auto') },
              { value: 'none', label: _('None') },
              { value: 'custom', label: _('Custom') },
            ]}
          />
        </SettingsRow>
        {isHexColor(headerFooterBackground) && (
          <NumberInput
            label={_('Opacity')}
            value={headerFooterBgOpacity}
            onChange={setHeaderFooterBgOpacity}
            min={0.1}
            max={1}
            step={0.05}
          />
        )}
      </BoxedList>
    </div>
  );
};

export default LayoutPanel;
