import clsx from 'clsx';
import React, { useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { FiMinus, FiPlus } from 'react-icons/fi';
import { PiGear } from 'react-icons/pi';

import {
  CJK_SANS_SERIF_FONTS,
  CJK_SERIF_FONTS,
  SANS_SERIF_FONTS,
  SERIF_FONTS,
} from '@/services/constants';
import { useEnv } from '@/context/EnvContext';
import { useThemeStore } from '@/store/themeStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useBookData } from '@/store/bookDataStore';
import { useCustomFontStore } from '@/store/customFontStore';
import { useBookViewState } from '@/app/reader/hooks/useBookViewState';
import { useTranslation } from '@/hooks/useTranslation';
import { customThemeToTheme, themes } from '@/styles/themes';
import { saveViewSettings } from '@/helpers/settings';
import { filterNonFreeFonts } from '@/utils/nonFreeFonts';
import { SettingLabel, SettingsSelect } from '@/components/settings/primitives';
import ThemeModeSelector from '@/components/settings/theme/ThemeModeSelector';

interface StepSliderProps {
  label: string;
  value: number;
  valueLabel: string;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  onChange: (value: number) => void;
}

const StepSlider: React.FC<StepSliderProps> = ({
  label,
  value,
  valueLabel,
  min,
  max: rangeMax,
  step = 1,
  disabled,
  onChange,
}) => {
  const _ = useTranslation();
  // Settings allows larger values: one of those must not snap back to the range.
  const max = Math.max(rangeMax, value);

  const stepButton = (direction: -1 | 1) => {
    const isDisabled = disabled || (direction < 0 ? value <= min : value >= max);
    return (
      <button
        type='button'
        aria-label={direction < 0 ? _('Decrease') : _('Increase')}
        // `disabled` would drop the focus, and the next Space would turn the page.
        aria-disabled={isDisabled}
        className='touch-target btn btn-circle btn-sm eink-bordered shrink-0 aria-disabled:opacity-40'
        onClick={() => {
          if (isDisabled) return;
          const next = Number((value + direction * step).toFixed(1));
          onChange(Math.min(max, Math.max(min, next)));
        }}
      >
        {direction < 0 ? <FiMinus className='h-4 w-4' /> : <FiPlus className='h-4 w-4' />}
      </button>
    );
  };

  return (
    <div role='group' aria-label={label} className='flex flex-col gap-1.5 px-4'>
      <div className='flex items-center justify-between'>
        <SettingLabel>{label}</SettingLabel>
        <span dir='ltr' className='tabular-nums'>
          {valueLabel}
        </span>
      </div>
      <div className='flex items-center gap-3'>
        {stepButton(-1)}
        <input
          type='range'
          aria-label={label}
          aria-valuetext={valueLabel}
          className='range range-xs eink-bordered eink:border-solid min-w-0 flex-1'
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.valueAsNumber)}
        />
        {stepButton(1)}
      </div>
    </div>
  );
};

interface AppearancePanelProps {
  bookKey: string;
  onClose: () => void;
}

/** The theme and text settings a reader changes with the page in view (#5296). */
const AppearancePanel: React.FC<AppearancePanelProps> = ({ bookKey, onClose }) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { themeMode, themeColor, isDarkMode, setThemeMode, setThemeColor } = useThemeStore();
  const { settings, setSettingsDialogBookKey, setSettingsDialogOpen, setRequestedPanel } =
    useSettingsStore();
  const getView = useReaderStore((s) => s.getView);
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  const getFontFamilies = useCustomFontStore((s) => s.getFontFamilies);
  useBookViewState(bookKey);
  const isFixedLayout = !!useBookData(bookKey)?.isFixedLayout;
  const view = getView(bookKey);
  const viewSettings = getViewSettings(bookKey)!;

  const selectedThemeRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    selectedThemeRef.current?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, []);

  const allThemes = themes.concat(
    (settings.globalReadSettings.customThemes ?? []).map(customThemeToTheme),
  );

  const isCJK = !!view?.language.isCJK;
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
  const fonts = [...new Set([...getFontFamilies(), ...builtInFonts, selectedFont])];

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

  const handleOpenSettings = () => {
    // The Aa button has the focus back before Settings remembers where to return it.
    flushSync(onClose);
    setSettingsDialogBookKey(bookKey);
    setRequestedPanel(isFixedLayout ? 'Theme' : 'Font');
    setSettingsDialogOpen(true);
  };

  return (
    <div className='flex flex-col gap-3 py-3'>
      <ThemeModeSelector
        themeMode={themeMode}
        onThemeModeChange={setThemeMode}
        hasAmbientLightSensor={!!appService?.hasAmbientLightSensor}
      />
      <div
        role='radiogroup'
        aria-label={_('Theme Color')}
        className='no-scrollbar -my-0.5 flex gap-2 overflow-x-auto px-4 py-0.5 sm:grid sm:grid-cols-4'
      >
        {allThemes.map(({ name, label, colors }) => {
          const palette = isDarkMode ? colors.dark : colors.light;
          const selected = themeColor === name;
          return (
            <label
              key={name}
              className={clsx(
                // A share of the row, so that a phone's edge cuts the fifth card.
                'relative flex h-14 w-[22%] shrink-0 flex-col items-center justify-center rounded-lg px-1 sm:w-auto',
                'has-focus-visible:ring-base-content/15 has-focus-visible:ring-2',
                selected
                  ? 'border-2 border-current'
                  : 'border-base-300 eink:border-base-content border',
              )}
              style={{ backgroundColor: palette['base-100'], color: palette['base-content'] }}
            >
              {/* Over the whole card, so that focus scrolls all of it into view.
                  On iOS 18 the insets alone leave it at 16px. */}
              <input
                ref={selected ? selectedThemeRef : undefined}
                type='radio'
                name='appearance-theme-color'
                checked={selected}
                onChange={() => setThemeColor(name)}
                className='absolute inset-0 size-full cursor-pointer appearance-none opacity-0'
              />
              <span aria-hidden='true' className='font-serif text-lg leading-6'>
                Aa
              </span>
              <span dir='auto' className='max-w-full truncate text-xs'>
                {_(label)}
              </span>
            </label>
          );
        })}
      </div>
      {!isFixedLayout && (
        <>
          <div className='flex items-center justify-between px-4'>
            <SettingLabel>{_('Font')}</SettingLabel>
            <SettingsSelect
              ariaLabel={_('Font')}
              value={selectedFont}
              options={fonts.map((font) => ({ value: font, label: _(font) }))}
              onChange={(e) => handleFontChange(e.target.value)}
            />
          </div>
          <StepSlider
            label={_('Font Size')}
            value={viewSettings.defaultFontSize}
            valueLabel={`${viewSettings.defaultFontSize} px`}
            min={viewSettings.minimumFontSize}
            max={30}
            onChange={(value) => saveViewSettings(envConfig, bookKey, 'defaultFontSize', value)}
          />
          <StepSlider
            label={_('Line Spacing')}
            value={viewSettings.lineHeight}
            valueLabel={viewSettings.lineHeight.toFixed(1)}
            min={1}
            max={3}
            step={0.1}
            disabled={viewSettings.useBookLayout}
            onChange={(value) => saveViewSettings(envConfig, bookKey, 'lineHeight', value)}
          />
          <StepSlider
            label={_('Page Margin')}
            value={viewSettings.gapPercent}
            valueLabel={`${viewSettings.gapPercent}%`}
            min={0}
            max={30}
            onChange={(value) =>
              saveViewSettings(envConfig, bookKey, 'gapPercent', value, false, false)
            }
          />
        </>
      )}
      <hr aria-hidden='true' className='border-base-300 mx-4 my-0' />
      <button
        type='button'
        className='btn btn-ghost btn-sm mx-2 h-8 min-h-8 gap-1.5 self-end px-2 font-normal'
        onClick={handleOpenSettings}
      >
        <PiGear size={16} />
        {_('More Settings')}
      </button>
    </div>
  );
};

export default AppearancePanel;
