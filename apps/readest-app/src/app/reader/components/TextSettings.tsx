import clsx from 'clsx';
import React from 'react';
import { RxLineHeight } from 'react-icons/rx';
import { TbBoxMargin } from 'react-icons/tb';
import { useShallow } from 'zustand/react/shallow';

import {
  CJK_SANS_SERIF_FONTS,
  CJK_SERIF_FONTS,
  SANS_SERIF_FONTS,
  SERIF_FONTS,
} from '@/services/constants';
import { useEnv } from '@/context/EnvContext';
import { useReaderStore } from '@/store/readerStore';
import { useCustomFontStore } from '@/store/customFontStore';
import { useBookViewState } from '@/app/reader/hooks/useBookViewState';
import { useTranslation } from '@/hooks/useTranslation';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { saveViewSettings } from '@/helpers/settings';
import { filterNonFreeFonts } from '@/utils/nonFreeFonts';
import { SettingLabel, SettingsSelect } from '@/components/settings/primitives';
import Slider from '@/components/Slider';

/**
 * The font, its size, the line spacing and the page margin of a book. Shared by
 * the toolbar's Appearance menu and the phone footer's Font & Layout panel, so
 * that both offer the same settings (#5296).
 */
const TextSettings: React.FC<{ bookKey: string; fontRowClassName?: string }> = ({
  bookKey,
  fontRowClassName,
}) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const getView = useReaderStore((s) => s.getView);
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  const customFonts = useCustomFontStore(useShallow((s) => s.getFontFamilies()));
  const iconSize = useResponsiveSize(20);
  useBookViewState(bookKey);
  const viewSettings = getViewSettings(bookKey);
  if (!viewSettings) return null;

  const { minimumFontSize, lineHeight, gapPercent } = viewSettings;
  // The page never goes under the minimum.
  const fontSize = Math.max(viewSettings.defaultFontSize, minimumFontSize);

  const isCJK = !!getView(bookKey)?.language.isCJK;
  const isSerif = viewSettings.defaultFont === 'Serif';
  const selectedFont = isCJK
    ? viewSettings.defaultCJKFont
    : isSerif
      ? viewSettings.serifFont
      : viewSettings.sansSerifFont;
  const builtInFonts = isCJK
    ? [...CJK_SERIF_FONTS, ...CJK_SANS_SERIF_FONTS]
    : [...SERIF_FONTS.filter(filterNonFreeFonts), ...SANS_SERIF_FONTS];
  // A system font is chosen in Settings, and is listed here while it is in use.
  const fonts = [...new Set([...customFonts, ...builtInFonts, selectedFont])];

  const handleFontChange = (font: string) => {
    if (isCJK) {
      saveViewSettings(envConfig, bookKey, 'defaultCJKFont', font);
      return;
    }
    // A custom font has no category of its own and takes the current one.
    const toSerif = SERIF_FONTS.includes(font) || (isSerif && !SANS_SERIF_FONTS.includes(font));
    // Not awaited: after a slow save, the category would undo a font picked meanwhile.
    saveViewSettings(envConfig, bookKey, toSerif ? 'serifFont' : 'sansSerifFont', font);
    if (toSerif !== isSerif) {
      saveViewSettings(envConfig, bookKey, 'defaultFont', toSerif ? 'Serif' : 'Sans-serif');
    }
  };

  return (
    <>
      <div className={clsx('flex items-center justify-between', fontRowClassName)}>
        <SettingLabel>{_('Font')}</SettingLabel>
        <SettingsSelect
          ariaLabel={_('Font')}
          value={selectedFont}
          options={fonts.map((font) => ({ value: font, label: _(font) }))}
          onChange={(e) => handleFontChange(e.target.value)}
        />
      </div>
      <Slider
        stepEnds
        label={_('Font Size')}
        initialValue={fontSize}
        bubbleLabel={`${fontSize}`}
        minLabel='A'
        maxLabel='A'
        minClassName='text-xs'
        maxClassName='text-base'
        min={minimumFontSize}
        max={Math.max(30, fontSize, minimumFontSize + 1)}
        onChange={(value) => saveViewSettings(envConfig, bookKey, 'defaultFontSize', value)}
      />
      {/* Side by side where the words at their ends have room, or each on its own row. */}
      <div className='flex flex-wrap gap-x-6 gap-y-4'>
        <Slider
          stepEnds
          className='min-w-36 flex-1'
          label={_('Page Margin')}
          initialValue={gapPercent}
          bubbleElement={<TbBoxMargin size={iconSize} />}
          bubbleLabel={`${gapPercent}%`}
          minLabel={_('Small')}
          maxLabel={_('Large')}
          max={Math.max(10, gapPercent)}
          onChange={(value) =>
            saveViewSettings(envConfig, bookKey, 'gapPercent', value, false, false)
          }
        />
        {/* In tenths: the slider works in whole steps. */}
        <Slider
          stepEnds
          className='min-w-36 flex-1'
          label={_('Line Spacing')}
          initialValue={Math.round(lineHeight * 10)}
          bubbleElement={<RxLineHeight size={iconSize} />}
          bubbleLabel={lineHeight.toFixed(1)}
          minLabel={_('Small')}
          maxLabel={_('Large')}
          min={8}
          max={Math.max(24, Math.round(lineHeight * 10))}
          disabled={viewSettings.useBookLayout}
          onChange={(value) => saveViewSettings(envConfig, bookKey, 'lineHeight', value / 10)}
        />
      </div>
    </>
  );
};

export default TextSettings;
